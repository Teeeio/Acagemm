"""Fixed, opt-in Linux CPU mount/drop probe; never a candidate launcher.
No native execution occurs on import or without --execute-cpu-probe.
"""
import argparse
import errno
import hashlib
import json
import os
from pathlib import Path, PurePosixPath
import stat
import subprocess
import sys

SCHEMA = "operator-studio.ascend-attempt-cpu-probe/v1"
DELIVERY_REVISION = "r2"
PYTHON = "/usr/local/python3.11.15/bin/python3"
UNSHARE = "/usr/bin/unshare"
SETPRIV = "/usr/bin/setpriv"
MOUNT = "/usr/bin/mount"
KINDS = ("mnt", "pid", "ipc", "net", "uts")
CAPS = ("CapInh", "CapPrm", "CapEff", "CapBnd", "CapAmb")
UID = 65534  # Probe-only numeric identity; NOT the eventual NPU user.
# Exact destination supplied for this separately reviewed delivery. No other root.
APPROVED_PROJECT_ROOT = "/public-flash/wzp/acagemm-ascend910b-20261010-1146/tilelang-replica-20261011-0713"
DEPLOYMENT_ROOT = APPROVED_PROJECT_ROOT + "/attempt-isolation-probe-20261011-01"
PROBE_ROOT = DEPLOYMENT_ROOT + "/attempt-cpu-probe-run-01"
ENV = {"PATH": "/usr/bin:/bin", "LANG": "C", "HOME": "/work", "TMPDIR": "/work"}

def validate_root(value):
    if value != PROBE_ROOT:
        raise ValueError("probe root must equal the explicitly approved delivery's fresh run directory")
    return value

def snapshot():
    keys = ("Uid", "Gid", "Groups", *CAPS, "NoNewPrivs", "Seccomp")
    status = {}
    for line in Path("/proc/self/status").read_text().splitlines():
        key, sep, value = line.partition(":")
        if sep and key in keys:
            status[key] = value.strip()
    return {"status": status, "namespaces": {k: os.readlink("/proc/self/ns/" + k) for k in KINDS},
            "mountDigest": hashlib.sha256(Path("/proc/self/mountinfo").read_bytes()).hexdigest()}

def unshare_argv(root):
    return [UNSHARE, "--mount", "--pid", "--fork", "--kill-child=KILL",
            "--ipc", "--net", "--uts", "--propagation", "private", "--",
            PYTHON, "-I", "-S", "-B", root + "/setup.py", "--_stage", root]

def setpriv_argv():
    return [SETPRIV, "--reuid=65534", "--regid=65534", "--clear-groups",
            "--inh-caps=-all", "--ambient-caps=-all", "--bounding-set=-all",
            "--no-new-privs", "--pdeathsig", "KILL", "--",
            PYTHON, "-I", "-S", "-B", "/probe/check.py"]

def plan(root):
    root = validate_root(root)
    return {"schema": SCHEMA, "deliveryRevision": DELIVERY_REVISION, "probeRoot": root, "ready": False, "publishable": False,
            "candidateExecutionAllowed": False, "hardwareProbed": False,
            "nativeExecuted": False, "unshareArgv": unshare_argv(root),
            "dropArgv": setpriv_argv(), "timeoutSeconds": 45,
            "persistentWrites": [root], "deviceMounts": [],
            "readOnlySystemRoots": ["/usr", "/bin", "/sbin", "/lib", "/lib64"],
            "readOnlyOptionalFiles": ["/etc/ld.so.cache"],
            "ancestorPolicy": "Every directory from / through deployment root must be UID 0, nonsymlink and have no group/other write bits; sticky is not an exception",
            "note": "Fixed CPU checks only; no candidate, compiler, NPU, installation or existing file edits."}

CHECKER = r'''
import errno
import json
import os
from pathlib import Path

def denied(path, create=False):
    try:
        flags = os.O_WRONLY | (os.O_CREAT | os.O_EXCL if create else os.O_APPEND)
        fd = os.open(path, flags, 0o600)
    except OSError as error:
        return error.errno
    else:
        os.close(fd)
        return 0

before = json.loads(Path("/probe/before.json").read_text())
status = {}
for line in Path("/proc/self/status").read_text().splitlines():
    key, sep, value = line.partition(":")
    if sep:
        status[key] = value.strip()
namespaces = {k: os.readlink("/proc/self/ns/" + k) for k in ("mnt", "pid", "ipc", "net", "uts")}
mounts = []
for line in Path("/proc/self/mountinfo").read_text().splitlines():
    fields = line.split()
    mounts.append({"path": fields[4], "flags": fields[5].split(",")})
write_errors = {
    "root": denied("/root-write-check", True),
    "readonlySentinel": denied("/probe/readonly-sentinel"),
}
Path("/work/allowed.txt").write_text("cpu probe only\n")
checks = {
    "nonRootUid": status.get("Uid", "").split() == ["65534"] * 4,
    "nonRootGid": status.get("Gid", "").split() == ["65534"] * 4,
    "emptyGroups": status.get("Groups", "") == "",
    "noCapabilities": all(int(status.get(k, "-1"), 16) == 0 for k in ("CapInh", "CapPrm", "CapEff", "CapBnd", "CapAmb")),
    "noNewPrivs": status.get("NoNewPrivs") == "1",
    "privateNamespaces": all(namespaces[k] != before["namespaces"][k] for k in namespaces),
    "pidNamespaceInit": os.getpid() == 1,
    "rootReadonly": any(m["path"] == "/" and "ro" in m["flags"] for m in mounts),
    "onlyPrivateWorkWritable": {m["path"] for m in mounts if "rw" in m["flags"]} == {"/work"},
    "kernelReadonlyErrors": all(value == errno.EROFS for value in write_errors.values()),
    "privateWriteSucceeded": Path("/work/allowed.txt").read_text() == "cpu probe only\n",
    "hostProjectHidden": not Path("/public-flash").exists(),
    "hostControlHidden": not any(Path(p).exists() for p in ("/run", "/root", "/home", "/sys")),
    "noDevicesMounted": Path("/dev").is_dir() and list(Path("/dev").iterdir()) == [],
    "cwdPrivate": os.getcwd() == "/work",
}
print(json.dumps({"checks": checks, "passed": all(checks.values()), "writeErrors": write_errors,
                  "status": {k: status.get(k) for k in ("Uid", "Gid", "Groups", "CapInh", "CapPrm", "CapEff", "CapBnd", "CapAmb", "NoNewPrivs", "Seccomp")},
                  "namespaces": namespaces, "mounts": mounts}, sort_keys=True))
raise SystemExit(0 if all(checks.values()) else 1)
'''

def fixed_mount(*args):
    # No helper, no mtab/utab updates, no external canonicalization.
    subprocess.run([MOUNT, "-i", "-n", "-c", *map(str, args)],
                   check=True, env={"PATH": "/usr/bin:/bin", "LANG": "C"},
                   stdin=subprocess.DEVNULL, close_fds=True, timeout=5)

def bind_readonly(source, target):
    if Path(source).is_dir():
        target.mkdir()
    else:
        target.touch()
    fixed_mount("--bind", source, target)
    fixed_mount("-o", "remount,bind,ro,nosuid,nodev", source, target)

def require_trusted_directory_chain(directory):
    """Validate root first, then each child; no writable/sticky ancestor exception.

    This ordinary-path strategy trusts root/privileged administrators not to
    rename mounts/directories concurrently. It excludes unprivileged ancestor
    replacement; it is not a defense against a hostile privileged process.
    """
    directory = PurePosixPath(directory)
    if not directory.is_absolute() or ".." in directory.parts:
        raise ValueError("trusted directory chain must be absolute and canonical")
    observed = []
    for ancestor in (*reversed(directory.parents), directory):
        name = str(ancestor)
        meta = os.lstat(name)  # Do not follow the next component's symlink.
        if not stat.S_ISDIR(meta.st_mode):
            raise ValueError("symlink/non-directory ancestor refused: " + name)
        if meta.st_uid != 0 or stat.S_IMODE(meta.st_mode) & 0o022:
            raise ValueError("untrusted ancestor (requires UID 0 and no group/other write): " + name)
        observed.append({"path": name, "device": meta.st_dev, "inode": meta.st_ino,
                         "uid": meta.st_uid, "gid": meta.st_gid,
                         "mode": oct(stat.S_IMODE(meta.st_mode))})
    return observed

def stage(root):
    validate_root(root)
    require_trusted_directory_chain(root)  # Before reading setup or mounting.
    before = json.loads(Path(root, "before.json").read_text())
    current = snapshot()
    # Never mount unless the invoking process already has a distinct mount namespace.
    if os.geteuid() != 0 or any(current["namespaces"][k] == before["namespaces"][k] for k in KINDS):
        raise ValueError("private namespace setup is required before any mount")
    # unshare has made propagation private. Assert all inherited mounts before effect.
    if any("shared:" in line.split(" - ", 1)[0] or "master:" in line.split(" - ", 1)[0]
           for line in Path("/proc/self/mountinfo").read_text().splitlines()):
        raise ValueError("mount propagation is not private")
    jail = Path(root, "rootfs")
    fixed_mount("-t", "tmpfs", "-o", "size=16m,mode=0777,nosuid,nodev", "tmpfs", jail)
    # Bind only a single mount each; never --rbind or the host root.
    for source in ("/usr", "/bin", "/sbin", "/lib", "/lib64"):
        target = jail / source[1:]
        if Path(source).is_symlink():
            target.symlink_to(os.readlink(source))
        elif Path(source).is_dir():
            bind_readonly(source, target)
        elif source == "/usr":
            raise ValueError("required /usr directory unavailable")
    (jail / "etc").mkdir()
    if Path("/etc/ld.so.cache").is_file():
        bind_readonly("/etc/ld.so.cache", jail / "etc/ld.so.cache")
    for name in ("proc", "dev", "probe", "work"):
        (jail / name).mkdir()
    (jail / "tmp").symlink_to("/work")
    (jail / "probe/check.py").write_text(CHECKER)
    (jail / "probe/before.json").write_text(json.dumps(before))
    (jail / "probe/readonly-sentinel").write_text("unchanged")
    (jail / "probe/readonly-sentinel").chmod(0o666)
    # DAC permits the test writes; EROFS must come from the mount boundary.
    (jail / "probe").chmod(0o777)
    fixed_mount("-t", "proc", "-o", "ro,nosuid,nodev,noexec", "proc", jail / "proc")
    fixed_mount("--bind", Path(root, "work"), jail / "work")
    fixed_mount("-o", "remount,bind,rw,nosuid,nodev,noexec", Path(root, "work"), jail / "work")
    fixed_mount("-o", "remount,ro,nosuid,nodev", "tmpfs", jail)
    os.chroot(jail)
    os.chdir("/work")
    import resource
    resource.setrlimit(resource.RLIMIT_CORE, (0, 0))
    resource.setrlimit(resource.RLIMIT_CPU, (20, 20))
    resource.setrlimit(resource.RLIMIT_FSIZE, (8 * 1024 * 1024, 8 * 1024 * 1024))
    resource.setrlimit(resource.RLIMIT_NOFILE, (64, 64))
    # The invoking Popen already has close_fds=True. Close any setup descriptors.
    for item in os.listdir("/proc/self/fd"):
        if item.isdigit() and int(item) > 2:
            try:
                os.close(int(item))
            except OSError:
                pass
    os.execve(SETPRIV, setpriv_argv(), ENV)

def check_native_inputs(root):
    if sys.platform != "linux" or os.geteuid() != 0:
        raise ValueError("Linux root parent required; no fallback")
    if sys.executable != PYTHON or sys.version_info[:3] != (3, 11, 15):
        raise ValueError("use the already inventoried Python 3.11.15 path")
    ancestors = require_trusted_directory_chain(str(PurePosixPath(root).parent))
    if os.path.lexists(root):
        raise ValueError("probe directory already exists; retained evidence is never overwritten")
    for executable in (PYTHON, UNSHARE, SETPRIV, MOUNT):
        meta = os.stat(executable)
        if not stat.S_ISREG(meta.st_mode) or meta.st_uid != 0 or meta.st_mode & 0o022:
            raise ValueError("trusted tool ownership/mode prerequisite failed")
    return ancestors

def execute(root):
    report = plan(root)
    ancestors = check_native_inputs(root)
    before = snapshot()
    source = Path(__file__).read_bytes()
    os.mkdir(root, 0o700)
    Path(root, "setup.py").write_bytes(source)
    Path(root, "before.json").write_text(json.dumps(before, sort_keys=True))
    Path(root, "rootfs").mkdir(mode=0o700)
    Path(root, "work").mkdir(mode=0o700)
    os.chown(Path(root, "work"), UID, UID)
    Path(root, "parent-sentinel").write_text("unchanged")
    child = None
    failure = None
    process = subprocess.Popen(unshare_argv(root), stdin=subprocess.DEVNULL,
                               stdout=subprocess.PIPE, stderr=subprocess.PIPE,
                               env=ENV, close_fds=True, start_new_session=True)
    try:
        stdout, stderr = process.communicate(timeout=45)
        child = subprocess.CompletedProcess(process.args, process.returncode, stdout, stderr)
    except subprocess.TimeoutExpired:
        # Only the new, still-owned session/group. No name search or host PID sweep.
        # unshare ignores TERM while waiting; KILL also reaches namespace init.
        import signal
        if os.getpgid(process.pid) != process.pid:
            raise ValueError("probe process group identity changed; release unknown")
        os.killpg(process.pid, signal.SIGKILL)
        try:
            stdout, stderr = process.communicate(timeout=5)
            child = subprocess.CompletedProcess(process.args, process.returncode, stdout, stderr)
        except subprocess.TimeoutExpired:
            pass
        failure = "fixed child exceeded deadline; candidate release is not inferred"
    after = snapshot()
    result = None
    if child is not None:
        Path(root, "child.stdout").write_bytes(child.stdout[:65536])
        Path(root, "child.stderr").write_bytes(child.stderr[:65536])
        if child.returncode == 0 and len(child.stdout) <= 65536:
            try:
                result = json.loads(child.stdout)
            except (ValueError, UnicodeError):
                failure = "invalid fixed checker output"
    unchanged = before == after and Path(root, "parent-sentinel").read_text() == "unchanged"
    passed = bool(child is not None and child.returncode == 0 and isinstance(result, dict)
                  and result.get("passed") is True and unchanged and failure is None)
    report.update(nativeExecuted=True, probePassed=passed, parentUnchanged=unchanged,
                  trustedAncestorChain=ancestors, deliveryRevision=DELIVERY_REVISION,
                  checker=result, childExitCode=None if child is None else child.returncode,
                  failure=failure, parentBefore=before, parentAfter=after,
                  sourceDigest="sha256:" + hashlib.sha256(source).hexdigest(),
                  isolationProven=False, candidateExecutionAllowed=False,
                  note="Only the fixed CPU probe is assessed. No hostile candidate or NPU acceptance.")
    Path(root, "result.json").write_text(json.dumps(report, indent=2, sort_keys=True) + "\n")
    return report

def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--probe-root")
    parser.add_argument("--execute-cpu-probe", action="store_true")
    parser.add_argument("--_stage", help=argparse.SUPPRESS)
    args = parser.parse_args()
    if args._stage:
        if args.probe_root or args.execute_cpu_probe:
            raise ValueError("invalid internal stage arguments")
        stage(args._stage)
        return 2
    report = execute(args.probe_root) if args.execute_cpu_probe else plan(args.probe_root)
    print(json.dumps(report, sort_keys=True))
    return 0 if not args.execute_cpu_probe or report["probePassed"] else 2

if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, subprocess.SubprocessError) as error:
        print(json.dumps({"schema": SCHEMA, "ready": False, "publishable": False,
                          "candidateExecutionAllowed": False, "hardwareProbed": False,
                          "code": "ASCEND_CPU_PROBE_INCOMPLETE", "error": type(error).__name__,
                          "detail": str(error)[:512]}))
        sys.exit(2)
