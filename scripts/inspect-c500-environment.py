"""Fixed local read-only C500 inventory; run with Python -I -S -B. No framework imports."""
import importlib.metadata as metadata
import json
import os
from pathlib import Path
import re
import shutil
import stat
import subprocess
import sys
import sysconfig

PACKAGES = ("torch", "torch-musa", "torch-npu", "triton", "mcoplib", "ninja")


def label_version(raw, label):
    # Same label-based observation as tools/metax-c500/runner.py; never infer from a Torch suffix.
    found = re.search(r"\b" + re.escape(label) + r"\s*Version\s*:\s*([^\s|]+)", raw, re.I)
    value = found.group(1) if found else None
    return value if value and re.fullmatch(r"[0-9][A-Za-z0-9_.+!-]{0,127}", value) else None


def package_inventory():
    # Reuse preflight-accelerator.mjs's distribution metadata approach, but -S also skips .pth/sitecustomize.
    # Only this selected interpreter's conventional package directories; no home/user-site or recursive scan.
    roots = {sysconfig.get_path(key) for key in ("purelib", "platlib")}
    executable = Path(sys.executable).absolute()
    venv = executable.parent.parent
    configuration = venv / "pyvenv.cfg"
    if configuration.is_file():
        with configuration.open("r", encoding="utf-8") as handle:
            inherit_base = bool(re.search(r"(?im)^include-system-site-packages\s*=\s*true\s*$", handle.read(16384)))
        venv_roots = {str(venv / lib / ("python%d.%d" % sys.version_info[:2]) / "site-packages")
                      for lib in ("lib", "lib64")}
        roots = roots | venv_roots if inherit_base else venv_roots
    directories = sorted(str(Path(p)) for p in roots if p and Path(p).is_dir())
    versions = {name: [] for name in PACKAGES}
    errors = []
    for directory in directories:
        try:
            for dist in metadata.distributions(path=[directory]):
                name = re.sub(r"[-_.]+", "-", dist.metadata.get("Name", "").lower())
                if name not in versions:
                    continue
                value = dist.version
                if value and re.fullmatch(r"[0-9][A-Za-z0-9_.+!-]{0,127}", value):
                    versions[name].append(value)
                else:
                    errors.append({"package": name, "reason": "unparsed_version"})
        except (OSError, ValueError, UnicodeError):
            errors.append({"reason": "metadata_unreadable", "directory": directory})
    return {"method": "distribution_metadata_only", "directories": directories,
            "packages": {name: sorted(set(values)) for name, values in versions.items()},
            "errors": errors, "userSiteScanned": False, "frameworkImported": False}


def container_hints():
    markers = [p for p in ("/.dockerenv", "/run/.containerenv") if Path(p).exists()]
    try:
        with open("/proc/self/cgroup", "rb") as handle:
            data = handle.read(65536).decode("utf-8", "replace")
        cgroup = sorted(set(re.findall(r"docker|kubepods|containerd|lxc", data)))
    except OSError:
        cgroup = []
    namespaces = {}
    for name in ("mnt", "pid", "user"):
        try:
            namespaces[name] = os.readlink("/proc/self/ns/" + name)
        except OSError:
            namespaces[name] = None
    return {"detected": True if markers or cgroup else None, "markers": markers,
            "cgroupKinds": cgroup, "namespaces": namespaces,
            "note": "Hints only; no Docker daemon or host/container enumeration."}


def summarize_smi(raw):
    # Do not emit process/user rows, arbitrary stdout/stderr, or environment values.
    return {"deviceModels": sorted(set(re.findall(r"\bC[0-9]{3,4}(?:U)?\b", raw, re.I))),
            "macaVersion": label_version(raw, "MACA"), "driverVersion": label_version(raw, "Driver")}


def smi_inventory():
    located = shutil.which("mx-smi")
    if not located:
        return {"status": "not_found", "queried": False}
    try:
        executable = Path(located).resolve(strict=True)
        info = executable.stat()
        with executable.open("rb") as handle:
            native = handle.read(4) == b"\x7fELF"
        if not stat.S_ISREG(info.st_mode) or info.st_uid != 0 or info.st_mode & 0o022 or not native:
            return {"status": "skipped_untrusted_or_non_native_tool", "queried": False}
        # No arbitrary command/arguments. Pass only library lookup settings, never credentials or preload hooks.
        environment = {"PATH": os.defpath, "LC_ALL": "C", "LANG": "C"}
        for name in ("MACA_PATH", "LD_LIBRARY_PATH"):
            if name in os.environ:
                environment[name] = os.environ[name]
        reply = subprocess.run([str(executable)], stdin=subprocess.DEVNULL, stdout=subprocess.PIPE,
                               stderr=subprocess.DEVNULL, env=environment, timeout=8, check=False)
        if reply.returncode != 0:
            return {"status": "query_failed", "queried": True, "exitCode": reply.returncode}
        if len(reply.stdout) > 131072:
            return {"status": "output_too_large", "queried": True}
        raw = reply.stdout.decode("utf-8", "replace")
        return {"status": "observed", "queried": True, **summarize_smi(raw)}
    except subprocess.TimeoutExpired:
        return {"status": "query_timeout", "queried": True}
    except OSError:
        return {"status": "tool_unreadable_or_unexecutable", "queried": False}


def inspect_environment():
    if not (sys.flags.isolated and sys.flags.no_site and sys.dont_write_bytecode):
        return {"schema": "acagemm.c500-readonly/v1", "status": "blocked",
                "reason": "Run with python3 -I -S -B; site hooks and bytecode writes must be disabled.", "ready": False}
    if len(sys.argv) != 1:
        return {"schema": "acagemm.c500-readonly/v1", "status": "blocked", "reason": "No script arguments accepted.", "ready": False}
    if sys.platform != "linux":
        return {"schema": "acagemm.c500-readonly/v1", "status": "blocked", "reason": "Linux required; no management command executed.", "ready": False}
    uname = os.uname()
    return {"schema": "acagemm.c500-readonly/v1", "status": "observation_only", "ready": False,
            "system": {"os": uname.sysname, "kernel": uname.release, "architecture": uname.machine,
                       "hostname": uname.nodename, "uid": os.getuid(), "euid": os.geteuid(),
                       "gid": os.getgid(), "cwd": os.getcwd()},
            "container": container_hints(), "mxSmi": smi_inventory(),
            "python": {"executable": sys.executable, "version": "%d.%d.%d" % sys.version_info[:3],
                       **package_inventory()},
            "unqueried": ["framework_import_and_torch.version.maca", "torch_device_or_event_probe",
                          "compiler_or_native_build", "MCOP_unit_test_or_trace", "other_Python_environments"],
            "workloadExecuted": False, "modelStarted": False, "publishable": False}


if __name__ == "__main__":
    try:
        report = inspect_environment()
    except Exception as error:
        report = {"schema": "acagemm.c500-readonly/v1", "status": "blocked",
                  "reason": "Inspection failed", "errorType": type(error).__name__, "ready": False}
    print(json.dumps(report, ensure_ascii=True, separators=(",", ":")))
    raise SystemExit(0 if report["status"] == "observation_only" else 1)
