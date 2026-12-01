"""Opt-in fixed Softmax file boundary. Called only by the existing task supervisor."""
import ctypes
import hashlib
import importlib.util
import json
import os
import runpy
import select
import signal
import stat
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

KIND = "ascend-softmax-file-boundary/v1"
V3_SHA = "17e2ea9f0145bd7154b57103f378e0072859fb658f3a56aa1f165e3e8d934271"
HERE = Path(__file__).resolve().parent

def local_module(name):
    spec = importlib.util.spec_from_file_location(name, HERE / (name + ".py"))
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module

s = local_module("file_boundary_support")
policy = local_module("file_policy")

def sha(data):
    return "sha256:" + hashlib.sha256(data).hexdigest()

def read_plan(filename, expected_digest):
    raw = Path(filename).read_bytes()
    if len(raw) > 262144 or sha(raw) != expected_digest:
        raise ValueError("Pinned task launch plan changed")
    plan = json.loads(raw)
    if (plan["schema"] != KIND or plan["binding"]["kind"] != KIND
        or Path(filename) != Path(plan["control"], "ascend-launch-plan.json")
        or Path(plan["control"]) != Path(plan["projectRoot"], "tasks", "control", plan["binding"]["taskId"])
        or Path(plan["work"]) != Path(plan["projectRoot"], "tasks", plan["binding"]["taskId"])
        or not plan["projectRoot"].startswith("/public-flash/wzp/")):
        raise ValueError("Task control/work identity is invalid")
    return plan

def verify_sources(plan):
    root = Path(plan["sourceRoot"])
    raw = (root / "tools/ascend910b/fixed-baseline-sources.json").read_bytes()
    if sha(raw) != plan["binding"]["sourcesDigest"]:
        raise ValueError("Source manifest digest drift")
    manifest = json.loads(raw)
    for item in manifest["files"]:
        name = Path(item["path"])
        if name.is_absolute() or ".." in name.parts:
            raise ValueError("Invalid source manifest path")
        source = root / name
        s.require_trusted_directory_chain(str(source.parent))
        meta = source.lstat()
        if (not stat.S_ISREG(meta.st_mode) or meta.st_uid != 0 or meta.st_mode & 0o022
            or sha(source.read_bytes()) != item["digest"]):
            raise ValueError("Source bytes or ownership drift: " + str(name))
    raw = Path(plan["v3Receipt"]).read_bytes()
    if len(raw) != 267690 or hashlib.sha256(raw).hexdigest() != V3_SHA:
        raise ValueError("Reviewed native v3 result identity missing")
    if plan["runner"] != str(root / "tools/ascend910b/runner.py"):
        raise ValueError("Only the existing Ascend runner may be launched")
    verify_task_sources(plan)

def verify_task_sources(plan):
    task = json.loads(Path(plan["work"], "task.json").read_bytes())
    payload = task["payload"]
    if task["taskId"] != plan["binding"]["taskId"] or payload["purpose"] != plan.get("purpose", "baseline"):
        raise ValueError("Fixed baseline task mismatch")
    if payload["matrix"]["testSpec"] != plan["testSpec"] or payload.get("implementationFiles"):
        raise ValueError("Fixed baseline matrix/dependencies changed")
    purpose = payload["purpose"]
    run_digest = plan.get("runDigest", plan["oracleDigest"])
    if purpose == "candidate":
        approved = plan.get("reviewedCandidate", {})
        candidate = payload.get("candidate", {})
        if (set(approved) != {"missionId", "candidateId", "sourceRunId", "patchDigest", "runDigest", "oracleDigest", "envelopeDigest"}
            or payload.get("missionId") != approved.get("missionId")
            or candidate.get("id") != approved.get("candidateId")
            or candidate.get("digest") != approved.get("patchDigest")
            or candidate.get("sourceRunId") != approved.get("sourceRunId")
            or run_digest != approved.get("runDigest")
            or plan["oracleDigest"] != approved.get("oracleDigest")
            or run_digest == plan["oracleDigest"]):
            raise ValueError("Reviewed candidate generation binding changed")
    elif purpose != "baseline" or run_digest != plan["oracleDigest"]:
        raise ValueError("Unreviewed candidate refused")
    for filename, expected in (("run.py", run_digest), ("oracle.py", plan["oracleDigest"])):
        actual = Path(plan["work"], filename).read_bytes()
        if sha(actual) != expected or sha(payload["runPy" if filename == "run.py" else "oracleRunPy"].encode("utf8")) != expected:
            raise ValueError("Reviewed candidate/oracle source bytes changed")
    if payload["packageDigest"] != plan["binding"]["packageDigest"] or payload["admissionId"] != plan["binding"]["admissionId"]:
        raise ValueError("Package admission identity changed")

def native_preflight(plan):
    if (sys.platform != "linux" or os.uname().machine != "aarch64"
        or os.uname().release != "5.15.0-25-generic" or os.geteuid() != 0
        or plan["python"] != "/usr/local/python3.11.15/bin/python3"
        or sys.executable != plan["python"]
        or str(Path(sys.executable).resolve(strict=True)) != "/usr/local/python3.11.15/bin/python3.11"
        or os.readlink("/proc/self/ns/mnt") != plan["expectedNamespace"]):
        raise ValueError("Exact original Linux/root/AArch64/Python/mount namespace required")
    for name in ("sourceRoot", "control", "work"):
        s.require_trusted_directory_chain(plan[name])
    raw = Path("/proc/self/mountinfo").read_text()
    for name in ("control", "work"):
        mount = s.covering_mount(raw, plan[name])
        if mount["filesystem"] != "overlay" or mount["mountPoint"] != "/" or mount["root"] != "/":
            raise ValueError("Task control/work must use the original container root overlay")
    if s.tool_identity(plan["python"])["sha256"] != "c5f3bf1e21f36e79fd939b4fa8d453cc7839d7d90d22ac277f6254c5d738f344":
        raise ValueError("Reviewed original Python executable digest changed")
    verify_sources(plan)
    resources = json.loads((HERE / "file-boundary-resources.json").read_bytes())
    return s.registered_resources(resources)

def atomic(control, name, value):
    target = Path(control, name)
    temporary = target.with_name(name + "." + str(os.getpid()) + ".tmp")
    with temporary.open("x", encoding="utf-8") as stream:
        json.dump(value, stream, sort_keys=True)
        stream.write("\n")
        stream.flush()
        os.fsync(stream.fileno())
    os.replace(temporary, target)

def device_write_rules(resources, work):
    devices = [item for item in resources if not item.get("absent") and item["rights"].startswith("device_")]
    rules = [(item["identity"]["realPath"], policy.DEVICE_RW) for item in devices
             if item["rights"] == "device_read_write"]
    if len(devices) != 13 or len(rules) != 12 or any(name == "/dev/urandom" for name, _ in rules):
        raise ValueError("Exact thirteen devices / twelve write grants required; urandom stays read-only")
    return rules + [(work, policy.WORK_FS)]

def send_final_admission(proc, deadline, cancelled):
    # This is called only AFTER atomic ready receipt persistence.
    if cancelled[0] or time.time() >= deadline:
        raise TimeoutError("Original deadline/cancellation after ready receipt; GO refused")
    proc.stdin.write(b"RUN_REVIEWED_SOFTMAX_BASELINE\n")
    proc.stdin.flush()

def child(plan):
    resources = native_preflight(plan)
    parent = json.loads(Path(plan["control"], "ascend-parent.json").read_bytes())
    if os.getppid() != parent["identity"]["pid"] or not s.same_process(parent["identity"]):
        raise ValueError("Original trusted launcher is absent")
    libc = ctypes.CDLL(None, use_errno=True)
    if libc.prctl(1, signal.SIGKILL, 0, 0, 0) != 0 or os.getppid() != parent["identity"]["pid"]:
        raise ValueError("Parent-death guard failed")
    if os.getpgid(0) != os.getpid() or not all(stat.S_ISFIFO(os.fstat(fd).st_mode) for fd in range(3)):
        raise ValueError("Private process group and pipe stdio required")
    if libc.prctl(38, 1, 0, 0, 0) != 0:
        raise OSError(ctypes.get_errno(), "no_new_privs")
    original = parent["snapshot"]
    if not all(s.kernel_checks(s.snapshot(), original, policy_installed=False).values()):
        raise ValueError("Original credentials or namespaces changed")
    rules = device_write_rules(resources, plan["work"])
    s.close_external_fds(libc)
    abi = policy.apply_landlock(libc, rules)
    s.close_external_fds(libc)
    policy_digest = policy.apply_seccomp(libc)
    observed = s.snapshot()
    if not all(s.kernel_checks(observed, original).values()) or observed["mountDigest"] != original["mountDigest"]:
        raise ValueError("Installed policy changed original credentials/namespaces/mounts")
    print(json.dumps({"phase":"ASCEND_FIXED_BASELINE_READY","pid":os.getpid(),"abi":abi,
                      "policyDigest":policy_digest,"snapshot":observed}), flush=True)
    if sys.stdin.buffer.readline(64) != b"RUN_REVIEWED_SOFTMAX_BASELINE\n":
        raise ValueError("Fixed baseline admission absent")
    # No control descriptor reaches package code. The runner owns its existing
    # result protocol, matrix, correctness and timing, unchanged.
    os.chdir(plan["work"])
    os.environ["OPERATOR_ASCEND_DEVICE_INDEX"] = "3"
    os.environ["OPERATOR_LOCAL_C500_TASK_DIR"] = plan["work"]
    os.environ["OPERATOR_LOCAL_C500_RUN_PY"] = str(Path(plan["work"], "run.py"))
    os.environ["OPERATOR_LOCAL_C500_ORACLE_RUN_PY"] = str(Path(plan["work"], "oracle.py"))
    os.environ["OPERATOR_LOCAL_C500_RESULT_JSON"] = str(Path(plan["work"], "result.json"))
    # -S suppresses site/.pth startup. Add the exact reviewed package root only
    # after the file policy is installed; do not invoke site or process .pth files.
    sys.path.append("/usr/local/python3.11.15/lib/python3.11/site-packages")
    sys.argv = [plan["runner"]]
    runpy.run_path(plan["runner"], run_name="__main__")

def supervise(plan, plan_digest):
    proc = None
    owned = None
    direct_wait = False
    cancelled = [False]
    stdout, stderr = b"", b""
    failure = None
    wrapper = s.process_identity(os.getpid())
    release = {"released":False}
    started = False
    deadline = datetime.fromisoformat(plan["deadlineAt"].replace("Z", "+00:00")).timestamp()
    signal.signal(signal.SIGTERM, lambda *_: cancelled.__setitem__(0, True))
    signal.signal(signal.SIGINT, lambda *_: cancelled.__setitem__(0, True))
    try:
        native_preflight(plan)
        if time.time() >= deadline:
            raise TimeoutError("Original task deadline expired before launch")
        s.subreaper(True)
        atomic(plan["control"], "ascend-parent.json", {"identity":wrapper,"snapshot":s.snapshot()})
        proc = subprocess.Popen([plan["python"], "-I", "-S", "-B", str(Path(__file__).resolve()),
                                 "--child", str(Path(plan["control"], "ascend-launch-plan.json")), plan_digest],
                                cwd=plan["work"], stdin=subprocess.PIPE, stdout=subprocess.PIPE,
                                stderr=subprocess.PIPE, start_new_session=True)
        owned = s.process_identity(proc.pid)
        started = True
        ready_line = bytearray()
        while b"\n" not in ready_line:
            if cancelled[0] or time.time() >= deadline:
                raise TimeoutError("Original deadline/cancellation before boundary readiness")
            if proc.poll() is not None:
                raise RuntimeError("Boundary child exited before readiness: " + ready_line.decode(errors="replace"))
            if select.select([proc.stdout], [], [], 0.05)[0]:
                byte = os.read(proc.stdout.fileno(), 1)
                if not byte:
                    raise RuntimeError("Boundary child pipe closed before readiness")
                ready_line.extend(byte)
                if len(ready_line) > 32768:
                    raise ValueError("Oversized boundary readiness frame")
        ready = json.loads(ready_line)
        if (ready.get("phase") != "ASCEND_FIXED_BASELINE_READY" or ready.get("pid") != proc.pid
            or ready.get("abi", 0) < 1 or ready.get("policyDigest") != policy.policy_digest()):
            raise ValueError("Invalid boundary readiness: " + ready_line.decode(errors="replace"))
        atomic(plan["control"], "ascend-boundary-ready.json",
               {"binding":plan["binding"],"planDigest":plan_digest,"child":owned,"observed":ready})
        send_final_admission(proc, deadline, cancelled)
        # communicate closes admission stdin and directly waits/reaps this child.
        while True:
            if cancelled[0] or time.time() >= deadline:
                raise TimeoutError("Original task deadline/cancellation")
            try:
                stdout, stderr = proc.communicate(timeout=min(0.1, max(0.001, deadline-time.time())))
                direct_wait = True
                break
            except subprocess.TimeoutExpired:
                continue
    except BaseException as error:
        failure = {"type":type(error).__name__,"message":str(error)}
    finally:
        cleanup_deadline = time.monotonic() + 5
        if proc is not None:
            if not direct_wait and owned and s.same_process(owned):
                try:
                    os.killpg(owned["pgid"], signal.SIGKILL)
                except ProcessLookupError:
                    pass
            if not direct_wait:
                try:
                    stdout, stderr = proc.communicate(timeout=max(0.001, cleanup_deadline-time.monotonic()))
                    direct_wait = True
                except subprocess.TimeoutExpired:
                    pass
            release = s.reap_owned_group(proc.pid, cleanup_deadline)
            release["ownDescendantsAfterGroupCleanup"] = s.reap_remaining_owned_children(cleanup_deadline)
            release["released"] = bool(release["released"] and direct_wait
                                       and release["ownDescendantsAfterGroupCleanup"]["released"])
        else:
            direct_wait = True
            extra = s.reap_remaining_owned_children(cleanup_deadline)
            release = {"released":extra["released"],"groupScan":{"members":[],"unknown":[]},
                       "ownDescendantsAfterGroupCleanup":extra}
        receipt = {"schema":KIND,"binding":plan["binding"],"planDigest":plan_digest,
                   "wrapper":wrapper,"child":owned,"started":started,"directWaitCompleted":direct_wait,
                   "exitCode":proc.returncode if proc else None,"failure":failure,"release":release,
                   "cancelled":cancelled[0],"completedAt":time.time()}
        atomic(plan["control"], "ascend-boundary-exit.json", receipt)
        if stdout:
            sys.stdout.buffer.write(stdout)
        if stderr:
            sys.stderr.buffer.write(stderr)
        if failure:
            print(json.dumps({"boundaryFailure":failure}), file=sys.stderr, flush=True)
    return 0 if failure is None and proc.returncode == 0 and release["released"] else 1

def main():
    args = sys.argv[1:]
    is_child = args[:1] == ["--child"]
    if is_child:
        args = args[1:]
    if len(args) != 2:
        raise ValueError("Expected pinned plan path and digest; no arbitrary command")
    plan = read_plan(*args)
    if is_child:
        child(plan)
        return 0
    return supervise(plan, args[1])

if __name__ == "__main__":
    try:
        raise SystemExit(main())
    except Exception as error:
        print(json.dumps({"boundaryFailure":{"type":type(error).__name__,"message":str(error)}}), file=sys.stderr)
        raise SystemExit(1)

