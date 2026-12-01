"""Real temporary task files; no Linux isolation or NPU claim."""
import copy, importlib.util, json, tempfile
from pathlib import Path
root = Path(__file__).resolve().parents[2]
spec = importlib.util.spec_from_file_location("launcher", root / "tools/ascend910b/file_boundary_launcher.py")
launcher = importlib.util.module_from_spec(spec)
spec.loader.exec_module(launcher)
work = Path(tempfile.mkdtemp(prefix="reviewed-native-"))
run, oracle = b"# fixture candidate\n", b"# independent fixture oracle\n"
a = dict(missionId="MIS_TARGET", candidateId="candidate-01", sourceRunId="codex_fixture", patchDigest=launcher.sha(b"diff"), runDigest=launcher.sha(run), oracleDigest=launcher.sha(oracle), envelopeDigest=launcher.sha(b"envelope"))
payload = dict(purpose="candidate", missionId=a["missionId"], candidate=dict(id=a["candidateId"], sourceRunId=a["sourceRunId"], digest=a["patchDigest"]), matrix=dict(testSpec={"complete": True}), implementationFiles={}, packageDigest=launcher.sha(b"package"), admissionId="admission", runPy=run.decode(), oracleRunPy=oracle.decode())
plan = dict(work=str(work), purpose="candidate", runDigest=a["runDigest"], oracleDigest=a["oracleDigest"], reviewedCandidate=a, testSpec=payload["matrix"]["testSpec"], binding=dict(taskId="task", packageDigest=payload["packageDigest"], admissionId="admission"))
(work/"run.py").write_bytes(run); (work/"oracle.py").write_bytes(oracle)
def save(p): (work/"task.json").write_text(json.dumps(dict(taskId="task",payload=p)),encoding="utf8")
save(payload); launcher.verify_task_sources(plan)
count=1
for field in ("mission", "generation", "candidate", "matrix", "oracle", "run", "package", "dependencies"):
    p=copy.deepcopy(payload)
    if field=="mission": p["missionId"]="foreign"
    if field=="generation": p["candidate"]["sourceRunId"]="foreign"
    if field=="candidate": p["candidate"]["digest"]=launcher.sha(b"foreign")
    if field=="matrix": p["matrix"]["testSpec"]={}
    if field=="oracle": p["oracleRunPy"]+="drift"
    if field=="run": p["runPy"]+="drift"
    if field=="package": p["packageDigest"]=launcher.sha(b"foreign")
    if field=="dependencies": p["implementationFiles"]={"x.py":"x"}
    save(p)
    try: launcher.verify_task_sources(plan)
    except ValueError: count+=1
    else: raise AssertionError(field+" was admitted")
save(payload)
for filename in ("run.py","oracle.py"):
    prior=(work/filename).read_bytes(); (work/filename).write_bytes(prior+b"drift")
    try: launcher.verify_task_sources(plan)
    except ValueError: count+=1
    else: raise AssertionError("source drift admitted")
    (work/filename).write_bytes(prior)
try: launcher.verify_task_sources({k:v for k,v in plan.items() if k!="reviewedCandidate"})
except ValueError: count+=1
else: raise AssertionError("missing approval admitted")
print(json.dumps(dict(passed=count,nativeIsolationExecuted=False,hardwareExecuted=False,workspace=str(work))))
