"""Read-only prerequisite inventory. Never runs NPU code, unshare, mount, or tools.
Run with the container's already observed interpreter and -I -S -B.
This is NOT a namespace/capability/write-boundary acceptance test.
"""
import argparse
import hashlib
import json
import os
import platform
import posixpath
import re
import stat
import sys

SCHEMA = "operator-studio.ascend-attempt-inventory/v1"
APPROVED_PARENT = "/public-flash/wzp"
STATUS_KEYS = ("Uid", "Gid", "Groups", "CapInh", "CapPrm", "CapEff", "CapBnd", "CapAmb", "NoNewPrivs", "Seccomp")
TOOL_PATHS = ("/usr/bin/bwrap", "/bin/bwrap", "/usr/bin/unshare", "/bin/unshare",
              "/usr/bin/setpriv", "/bin/setpriv", "/usr/sbin/capsh", "/sbin/capsh")
LIMIT_PATHS = ("/proc/sys/user/max_user_namespaces", "/proc/sys/user/max_mnt_namespaces",
               "/proc/sys/user/max_pid_namespaces", "/proc/sys/kernel/unprivileged_userns_clone",
               "/proc/sys/kernel/apparmor_restrict_unprivileged_userns")
DEVICE_NAME = re.compile(r"^(davinci[0-9]+|davinci_manager|devmm_svm|hisi_hdc)$")


def bounded_read(filename, limit=65536):
    with open(filename, "rb") as handle:
        data = handle.read(limit + 1)
    if len(data) > limit:
        raise ValueError("inventory input exceeds its byte limit")
    return data.decode("utf-8", errors="strict")


def parse_status(text):
    result = {}
    for line in text.splitlines():
        key, sep, value = line.partition(":")
        if sep and key in STATUS_KEYS:
            result[key] = value.strip()
    return result


def checked_project(value):
    if not isinstance(value, str) or not value.startswith(APPROVED_PARENT + "/"):
        raise ValueError("project must be an explicitly selected child of " + APPROVED_PARENT)
    if not re.fullmatch(r"/[A-Za-z0-9_./-]+", value) or posixpath.normpath(value) != value or value.endswith("/"):
        raise ValueError("project path must be canonical absolute ASCII")
    return value


def metadata(filename, hash_regular=False):
    result = {"path": filename}
    try:
        info = os.lstat(filename)
        result.update(exists=True, realPath=os.path.realpath(filename), symlink=stat.S_ISLNK(info.st_mode),
                      mode=oct(stat.S_IMODE(info.st_mode)), uid=info.st_uid, gid=info.st_gid,
                      directory=stat.S_ISDIR(info.st_mode), characterDevice=stat.S_ISCHR(info.st_mode))
        if stat.S_ISCHR(info.st_mode):
            result["device"] = {"major": os.major(info.st_rdev), "minor": os.minor(info.st_rdev)}
        if hash_regular and stat.S_ISREG(info.st_mode) and info.st_size <= 32 * 1024 * 1024:
            with open(filename, "rb") as handle:
                data = handle.read(32 * 1024 * 1024 + 1)
            if len(data) <= 32 * 1024 * 1024:
                result["sha256"] = hashlib.sha256(data).hexdigest()
    except OSError as error:
        result.update(exists=False, error=type(error).__name__, errno=error.errno)
    return result


def try_text(filename, limit=65536):
    try:
        return {"value": bounded_read(filename, limit)}
    except (OSError, ValueError, UnicodeError) as error:
        return {"unknown": True, "error": type(error).__name__}


def writable_mounts(text):
    result = []
    for line in text.splitlines():
        left, sep, right = line.partition(" - ")
        fields, tail = left.split(), right.split()
        if not sep or len(fields) < 6 or len(tail) < 3:
            raise ValueError("invalid mountinfo")
        if "rw" in fields[5].split(","):
            result.append({"path": fields[4], "root": fields[3], "device": fields[2],
                           "flags": fields[5], "fsType": tail[0]})
    return result


def collect(project_root):
    project_root = checked_project(project_root)
    result = {"schema": SCHEMA, "projectRoot": project_root, "platform": sys.platform,
              "ready": False, "hardwareProbed": False, "isolationProven": False,
              "writesPerformed": False, "commandsExecuted": [],
              "note": "Metadata only. Tool presence/sysctl values do not prove namespace or NPU usability."}
    if sys.platform != "linux":
        return dict(result, code="ASCEND_ATTEMPT_LINUX_INVENTORY_REQUIRED")
    result["kernel"] = {"release": platform.release(), "machine": platform.machine()}
    result["process"] = parse_status(bounded_read("/proc/self/status"))
    result["namespaces"] = {}
    for kind in ("user", "mnt", "pid", "net", "ipc"):
        try:
            result["namespaces"][kind] = os.readlink("/proc/self/ns/" + kind)
        except OSError as error:
            result["namespaces"][kind] = {"unknown": True, "errno": error.errno}
    result["namespaceLimits"] = {name: try_text(name, 1024) for name in LIMIT_PATHS}
    result["securityLabel"] = try_text("/proc/self/attr/current", 4096)
    mountinfo = bounded_read("/proc/self/mountinfo", 2097152)
    result["mountinfoDigest"] = "sha256:" + hashlib.sha256(mountinfo.encode()).hexdigest()
    result["writableMounts"] = writable_mounts(mountinfo)
    result["tools"] = [metadata(name, hash_regular=True) for name in TOOL_PATHS]
    result["devices"] = [metadata("/dev/" + name) for name in sorted(os.listdir("/dev")) if DEVICE_NAME.fullmatch(name)]
    result["localDriverUsers"] = []
    for line in bounded_read("/etc/passwd").splitlines():
        fields = line.split(":")
        if len(fields) == 7 and fields[0] == "HwHiAiUser":
            result["localDriverUsers"].append({"name": fields[0], "uid": int(fields[2]), "gid": int(fields[3])})
    result["interpreter"] = {"executable": sys.executable, "prefix": sys.prefix, "basePrefix": sys.base_prefix,
                             "version": platform.python_version(), "siteDisabled": bool(sys.flags.no_site)}
    roots = [project_root, sys.executable, sys.prefix, "/usr/local/Ascend/driver/lib64",
             "/usr/local/Ascend/driver/include", "/usr/local/Ascend/ascend-toolkit", "/usr/local/Ascend/opp",
             "/usr/local/dcmi", "/etc/ascend_install.info", "/etc/ld.so.cache", "/etc/ld.so.conf.d",
             "/usr/lib64", "/lib64", "/usr/lib/aarch64-linux-gnu", "/lib/aarch64-linux-gnu"]
    result["resourceMetadata"] = [metadata(name) for name in dict.fromkeys(roots)]
    result["selectors"] = {key: os.environ[key] for key in ("ASCEND_VISIBLE_DEVICES", "ASCEND_RT_VISIBLE_DEVICES", "NPU_VISIBLE_DEVICES") if key in os.environ}
    return result


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--project-root", required=True, help="already selected child of /public-flash/wzp; no directory is created")
    args = parser.parse_args()
    print(json.dumps(collect(args.project_root), sort_keys=True))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, UnicodeError) as error:
        print(json.dumps({"schema": SCHEMA, "ready": False, "hardwareProbed": False, "isolationProven": False,
                          "code": "ASCEND_ATTEMPT_INVENTORY_INCOMPLETE", "error": type(error).__name__}))
        sys.exit(1)
