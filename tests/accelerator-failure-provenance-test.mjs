// Actual frozen runner on CPU tensors; injected NPU and supervisor ports only.
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
const root = await mkdtemp(path.join(process.cwd(), '.tmp-accelerator-provenance-'));
const python = process.env.OPERATOR_CPU_TEST_PYTHON || process.env.PYTHON || 'python';
process.env.OPERATOR_TEST_BACKEND = 'local-ascend910b'; process.env.OPERATOR_LOCAL_C500_DIR = root;
process.env.OPERATOR_GPU_PYTHON = python; process.env.OPERATOR_HARDWARE_DISABLED = '1';
for (const key of ['OPERATOR_LOCAL_C500_COMMAND', 'OPERATOR_LOCAL_C500_MOCK', 'OPERATOR_LOCAL_C500_SIMULATION']) delete process.env[key];
const { createLocalC500ServiceClient, localC500Config, verifyAcceleratorExecutionFailure } = await import('../client-runtime/local-c500-service-client.mjs');
const { applyOperatorTestSnapshot, isInfrastructureTestFailure } = await import('../client-runtime/operator-test-evidence.mjs');
const oracle = `import torch
def get_test_cases():
    return [{'name':name,'category':category,'inputs':{'x':torch.tensor([n,n+1.])}} for n,name,category in [(1.,'small','minimal'),(2.,'normal','representative'),(3.,'edge','boundary')]]
def reference(inputs): return inputs['x'] * 2
def get_benchmark_inputs(): return [{'name':'primary','inputs':{'x':torch.tensor([1.,2.])}}]
`;
const mismatch = "def run(inputs):\n    x = inputs['x']\n    return x * (2 if x[0].item() == 1 else 9)\n";
const exception = "def run(inputs):\n    raise RuntimeError('socket disconnected')\n";
const cpuProgram = `import importlib.util,json,sys,types
from pathlib import Path
from unittest.mock import patch
root,project=Path(sys.argv[1]),Path(sys.argv[2])
spec=importlib.util.spec_from_file_location('cpu_ports',project/'tools/ascend910b/test_runner.py')
ports=importlib.util.module_from_spec(spec);spec.loader.exec_module(ports)
import torch
guards=[patch.object(torch.cuda,name,side_effect=AssertionError('CPU fixture forbids CUDA '+name)) for name in ('is_available','device_count','current_device','set_device','synchronize','init','_lazy_init')]
for guard in guards:guard.start()
extension=types.ModuleType('torch.utils.cpp_extension')
def forbidden(*args,**kwargs):raise AssertionError('CPU fixture forbids compilation')
extension.load=extension.load_inline=forbidden
with patch.dict(sys.modules,{'torch.utils.cpp_extension':extension}):
    runtime=ports.adapter.NpuRuntime(torch,ports.Events(),{'deviceIndex':0,'deviceName':'CPU SIMULATION'},device_type='cpu')
    code=ports.adapter.execute(root,root/'run.py',root/'oracle.py',root/'result.json',runtime_factory=lambda:runtime)
    result=json.loads((root/'result.json').read_text(encoding='utf-8'))
    print(json.dumps({'runnerExitCode':code,'code':result['error']['code'],'executedCases':result['correctness']['executedCases'],'liveHardware':result['environment']['liveHardware']}))
`;
let probes = 0, sequence = 0;
const client = createLocalC500ServiceClient({ root, packageResolver: async payload => ({ runPy: payload.fixtureSource, oracleRunPy: oracle }),
  inspectEnvironmentFailure: async () => { probes++; return null; } });
const submit = async (source = mismatch) => {
  const task = await client.submit({ missionId: 'CPU-ONLY', requestId: 'cpu-' + ++sequence, operator: 'fixture', purpose: 'candidate',
    candidate: { id: 'c', digest: 'sha256:' + '1'.repeat(64) }, fixtureSource: source,
    matrix: { environments: ['Ascend910B'], correctnessCases: 3, warmup: 1, repeats: 2,
      testSpec: { correctness: { requiredCategories: ['minimal', 'representative', 'boundary'], atol: 1e-6, rtol: 1e-6 },
        benchmark: { requiredProfiles: ['primary'], primaryProfile: 'primary' } } },
    packageDigest: 'sha256:' + '2'.repeat(64), acceptanceDigest: 'sha256:' + '3'.repeat(64),
    environmentDigest: 'sha256:' + '4'.repeat(64), preparedArtifactDigest: 'sha256:' + '5'.repeat(64), admissionId: 'cpu-admission' });
  return { task, dir: path.join(root, task.taskId) };
};
const json = async (dir, name, value) => writeFile(path.join(dir, name), JSON.stringify(value));
const releasedReceipt = async ({ task, dir }) => {
  await json(dir, 'execution-config.json', { argv: [python, localC500Config.bundledRunner] });
  await json(dir, 'execution-claim.json', { ownerId: 'injected-CPU-supervisor', ownerPid: process.pid });
  await json(dir, 'execution-exit.json', { ownerId: 'injected-CPU-supervisor', exitCode: 1,
    completedAt: new Date().toISOString(), resourceRelease: { confirmed: true, status: 'confirmed' } });
};
const project = snapshot => {
  const state = { activeMissionId: 'CPU-ONLY', missions: [{ id: 'CPU-ONLY' }], missionPaused: false, stage: 'validation',
    iterationStats: { round: 1 }, agent: { status: 'completed', runId: 'gen', runtimeKind: 'codex-cli', resourceRelease: { confirmed: true } },
    appliedCandidateId: 'c', candidateEvaluations: [{ id: 'c', patchDigest: 'frozen' }], baseline: { status: 'complete' },
    benchmark: { testTaskId: snapshot.taskId, purpose: 'candidate', status: 'running', candidate: { id: 'c', digest: 'frozen' } },
    failureRecords: [], runtimeEvents: [], auditEvents: [] };
  applyOperatorTestSnapshot(state, snapshot); return state;
};
try {
  const receipts = [];
  let fixture;
  for (const [name, source, expectedCase] of [['mismatch', mismatch, 'normal'], ['candidate-socket-exception', exception, 'small']]) {
    const item = await submit(source), program = path.join(item.dir, 'cpu-port.py');
    await writeFile(program, cpuProgram);
    const child = spawnSync(python, ['-I', '-B', program, item.dir, process.cwd()], { encoding: 'utf8', timeout: 20000,
      env: { ...process.env, OPERATOR_HARDWARE_DISABLED: '1', PYTHONDONTWRITEBYTECODE: '1' } });
    assert.equal(child.status, 0, child.stderr); const actualRunner = JSON.parse(child.stdout.trim());
    assert.equal(actualRunner.runnerExitCode, 1); assert.equal(actualRunner.liveHardware, false);
    await releasedReceipt(item); const before = probes, snapshot = await client.advance(item.task.taskId), state = project(snapshot);
    assert.equal(snapshot.error.correctnessVerified, true); assert.equal(snapshot.error.role, 'candidate');
    assert.equal(isInfrastructureTestFailure(snapshot), false); assert.equal(probes, before);
    assert.equal(state.missionPaused, false); assert.equal(state.failureRecords.length, 1); assert.equal(state.candidateEvaluations[0].classification, 'rejected');
    assert.equal(state.benchmark.experimentBrief.nextAction, 'fix_failed_case'); assert.equal(state.benchmark.experimentBrief.failedCase, expectedCase);
    assert.equal(state.benchmark.experimentBrief.coverage.executedCases, actualRunner.executedCases);
    receipts.push({ name, actualRunner, classified: snapshot.error.category, failedCase: expectedCase, failureRecords: 1, paused: false });
    if (name === 'mismatch') fixture = Object.fromEntries(await Promise.all(['result.json', 'correctness.json', 'runner-status.json'].map(async name => [name, JSON.parse(await readFile(path.join(item.dir, name), 'utf8'))])));
  }
  for (const name of ['no-sidecar', 'package-drift', 'input-drift', 'command-drift', 'coverage-drift']) {
    const item = await submit(); await releasedReceipt(item);
    for (const [filename, data] of Object.entries(fixture)) await json(item.dir, filename, data);
    if (name === 'no-sidecar') await rm(path.join(item.dir, 'correctness.json'));
    if (name === 'package-drift') { const result = structuredClone(fixture['result.json']); result.executionPackage.acceptanceDigest = 'wrong'; await json(item.dir, 'result.json', result); }
    if (name === 'input-drift') await writeFile(path.join(item.dir, 'oracle.py'), '# changed');
    if (name === 'command-drift') await json(item.dir, 'execution-config.json', { argv: ['candidate-claimed-runner'] });
    if (name === 'coverage-drift') { const result = structuredClone(fixture['result.json']); result.correctness.coverage.executedCases = 24; await json(item.dir, 'correctness.json', result.correctness); await json(item.dir, 'result.json', result); }
    const before = probes, snapshot = await client.advance(item.task.taskId), state = project(snapshot);
    assert.equal(probes, before + 1); assert.equal(snapshot.error.category, 'unobserved'); assert.equal(isInfrastructureTestFailure(snapshot), false);
    assert.equal(state.missionPaused, true); assert.equal(state.failureRecords.length, 0); assert.notEqual(state.candidateEvaluations[0].classification, 'rejected');
    receipts.push({ name, classified: 'unobserved', probes: 1, failureRecords: 0, paused: true });
  }
  const forged = await verifyAcceleratorExecutionFailure({ code: 'ECONNRESET', role: 'oracle' }, async () => null,
    { correctnessVerified: true, role: 'candidate', category: 'validation' });
  assert.equal(forged.category, 'unobserved');
  console.log(JSON.stringify({ realModelCalls: 0, realDeviceCalls: 0, receipts }));
} finally { await rm(root, { recursive: true, force: true }); }
