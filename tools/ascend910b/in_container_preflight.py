"""Read-only native identity/resource collector for the fixed in-container product."""
import hashlib, importlib.util, json, os, sys
from pathlib import Path
HERE = Path(__file__).resolve().parent
spec = importlib.util.spec_from_file_location("file_boundary_support", HERE/"file_boundary_support.py")
s = importlib.util.module_from_spec(spec)
sys.modules[spec.name] = s
spec.loader.exec_module(s)
V3 = "17e2ea9f0145bd7154b57103f378e0072859fb658f3a56aa1f165e3e8d934271"
CONTAINER = "8e134b328e21945c0fedd0bf92350ee9d07c1d791485b596fb40da031d90ae88"
def collect(root):
    root = Path(root)
    if (sys.platform != "linux" or os.uname().machine != "aarch64"
        or os.uname().release != "5.15.0-25-generic" or os.geteuid() != 0
        or sys.executable != "/usr/local/python3.11.15/bin/python3"
        or str(Path(sys.executable).resolve(strict=True)) != "/usr/local/python3.11.15/bin/python3.11"
        or HERE.parents[1] != root/"source" or not str(root).startswith("/public-flash/wzp/")):
        raise ValueError("Exact original container source/Linux/root/AArch64/Python required")
    raw = (root/"control/v3-result.json").read_bytes()
    if len(raw) != 267690 or hashlib.sha256(raw).hexdigest() != V3:
        raise ValueError("Actual reviewed v3 result bytes required")
    original = json.loads(raw)
    now = s.snapshot()
    boot = Path("/proc/sys/kernel/random/boot_id").read_text().strip()
    if (original.get("jointFixedPassed") is not True or original.get("parentAndSentinelsUnchanged") is not True
        or now != original.get("parentBefore") or boot != original.get("ownerIdentity",{}).get("bootId")
        or now["namespaces"]["mnt"] != "mnt:[4026548028]"):
        raise ValueError("Original v3 boot/credentials/caps/all namespaces/mount identity changed")
    mountinfo = Path("/proc/self/mountinfo").read_text()
    for name in ("", "source", "control", "work", "worker", "packages", "tasks",
                 "logs", "tmp", "home", "cache", "data", "runtime"):
        directory = root/name
        s.require_trusted_directory_chain(str(directory))
        mount = s.covering_mount(mountinfo, str(directory))
        if (mount["filesystem"],mount["mountPoint"],mount["root"]) != ("overlay","/","/"):
            raise ValueError("All product directories must stay on original root overlay")
    if root.stat().st_mode & 0o077 or (root/"worker").stat().st_mode & 0o077:
        raise ValueError("New product and worker roots must be private")
    resources = json.loads((HERE/"file-boundary-resources.json").read_bytes())
    if resources["containerId"] != CONTAINER:
        raise ValueError("Registered container changed")
    inventory = s.registered_resources(resources)
    devices = [x for x in inventory if not x.get("absent") and x["rights"].startswith("device_")]
    writes = [x for x in devices if x["rights"] == "device_read_write"]
    if len(inventory) != 32 or len(devices) != 13 or len(writes) != 12:
        raise ValueError("Complete32 resources /13 devices /12 write grants required")
    python = s.tool_identity(sys.executable)
    if python["sha256"] != "c5f3bf1e21f36e79fd939b4fa8d453cc7839d7d90d22ac277f6254c5d738f344":
        raise ValueError("Reviewed original Python executable digest changed")
    return dict(schema="operator-studio.ascend-in-container-observation/v1", containerId=CONTAINER,
                bootId=boot, kernelSnapshot=now, python=python, resources=inventory,
                deviceProbed=False, publishable=False)
if __name__ == "__main__":
    try:
        if len(sys.argv) != 2: raise ValueError("One exact product root required")
        print(json.dumps(collect(sys.argv[1]),sort_keys=True))
    except Exception as error:
        print(json.dumps(dict(code="ASCEND_IN_CONTAINER_NATIVE_CHECK_FAILED",message=str(error))),file=sys.stderr)
        raise SystemExit(1)

