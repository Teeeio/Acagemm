// Production submit/recovery and runner/coordinator entrypoints; device and
// subprocess ports are explicit CPU doubles. No hardware/model is invoked.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';

const root = await mkdtemp(path.join(process.cwd(), '.tmp-c500-screening-'));
const python = process.env.OPERATOR_CPU_TEST_PYTHON || process.env.PYTHON || 'python';
Object.assign(process.env, { OPERATOR_TEST_BACKEND: 'local-metax-c500', OPERATOR_LOCAL_C500_DIR: root,
  OPERATOR_GPU_PYTHON: python, OPERATOR_HARDWARE_DISABLED: '1' });
for (const key of ['OPERATOR_LOCAL_C500_COMMAND', 'OPERATOR_LOCAL_C500_MOCK', 'OPERATOR_LOCAL_C500_SIMULATION', 'OPERATOR_LOCAL_CPU']) delete process.env[key];
const { createLocalC500ServiceClient, localC500Config } = await import('../client-runtime/local-c500-service-client.mjs');
const candidate = "def run(x): return x['x'] + 1\n";
const oracle = `import torch
def run(x): return x['x'] + 1
reference = run
def get_test_cases(): return [{'name':f'c{i}','category':'representative','inputs':{'x':i,'gpu':torch.Tensor()}} for i in range(24)]
def get_benchmark_inputs(): return [{'name':name,'inputs':{'x':1000+i,'gpu':torch.Tensor()}} for i,name in enumerate(['large','small'])]
`;
let probes = 0;
const client = createLocalC500ServiceClient({ root, packageResolver: async () => ({ runPy: candidate, oracleRunPy: oracle }),
  inspectEnvironmentFailure: async () => { probes++; return null; } });
const cases = ['bound', 'source-drift', 'recipe-drift', 'partial-is-not-pass', 'benchmark-is-not-screening',
  'package-drift', 'wrong-task', 'missing-summary', 'private-drift', 'child-release-drift',
  'missing-child-receipt', 'unreleased-owner', 'wrong-owner', 'not-candidate'];
const json = async (dir, name, value) => writeFile(path.join(dir, name), JSON.stringify(value));
const readJson = async (dir, name) => JSON.parse(await readFile(path.join(dir, name), 'utf8'));
const digest = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const program = `import argparse,importlib.util,json,os,sys,types
from pathlib import Path
from unittest.mock import patch
project,roots=Path(sys.argv[1]),json.loads(Path(sys.argv[2]).read_text('utf-8'))
spec=importlib.util.spec_from_file_location('c500_fixture_ports',project/'tests/metax-c500/runner-test.py')
ports=importlib.util.module_from_spec(spec);spec.loader.exec_module(ports)
runner,base=ports.runner,ports.base
triton=types.ModuleType('triton');triton.__version__='fixture-triton'
receipts=[]
for name,directory in roots:
    task_root=Path(directory)
    env={'OPERATOR_LOCAL_C500_TASK_DIR':str(task_root),'OPERATOR_LOCAL_C500_RUN_PY':str(task_root/'run.py'),
         'OPERATOR_LOCAL_C500_ORACLE_RUN_PY':str(task_root/'oracle.py'),'OPERATOR_LOCAL_C500_RESULT_JSON':str(task_root/'result.json'),
         'OPERATOR_METAX_C500_TIMER':'',base.DIAGNOSTICS_MODE_ENV:'mock'}
    args=argparse.Namespace(run_py=None,result_json=None,versions_json=json.dumps(ports.POLICY),mx_smi=None,compiler=None,atol=1e-3,rtol=1e-3)
    runtime=ports.torch_double();original=runner.benchmark_one
    def sample(module,torch,inputs,warmup,repeats,**opts):
        torch.cuda.elapsed=.004 if module._operator_studio_role=='candidate' else .002
        return original(module,torch,inputs,warmup,repeats,**opts)
    def execute(argv,cwd,stdout,stderr,timeout):
        private=argv[argv.index('--result-json')+1]
        private_args=argparse.Namespace(**{**vars(args),'result_json':private})
        code=runner.run_task(private_args,probe=lambda *a,**kw:{**ports.probe(runtime),'testDouble':True},collect_diagnostics=False)
        return {'exitCode':code,'timedOut':False,'resourceRelease':{'confirmed':True,'pid':101,'startTicks':202}}
    def no_diagnostics(*a,**kw):raise AssertionError('Screening must not launch diagnostics')
    with patch.dict(os.environ,env),patch.dict(sys.modules,{'torch':runtime,'triton':triton}),patch.object(runner,'benchmark_one',sample):
        code=runner.run_coordinated(args,execute=execute,collector_type=no_diagnostics)
    result=json.loads((task_root/'result.json').read_text('utf-8'))
    assert code==0 and result['status']=='screened_out',(name,code,result)
    assert result['environment']['liveHardware'] is False
    receipts.append({'name':name,'runnerStatus':result['status'],'liveHardware':False})
print(json.dumps(receipts))
`;
try {
  const items = [];
  for (const name of cases) {
    const snapshot = await client.submit({ missionId: 'CPU-SCREENING', requestId: name, operator: 'fixture', purpose: 'candidate',
      candidate: { id: 'c', digest: 'sha256:' + '1'.repeat(64), sourceRunId: 'cpu-generation' }, hardware: ['C500'],
      semanticBinding: { semanticDigest: 'sha256:' + '6'.repeat(64) },
      matrix: { environments: ['C500'], correctnessCases: 24, warmup: 2, repeats: 4, settleTolerance: .02, maxSettlements: 8,
        testSpec: { correctness: { prefix: ['c0', 'c2'] }, benchmark: { requiredProfiles: ['large', 'small'], primaryProfile: 'large' },
          funnel: { schemaVersion: 'operator-studio.test-funnel/v1', lightPerformance: {
            profiles: ['small', 'large'], warmup: 0, repeats: 2, maxCandidateOverReference: 1.5 } } } },
      limits: { timeoutSeconds: 300 }, packageDigest: 'sha256:' + '2'.repeat(64), acceptanceDigest: 'sha256:' + '3'.repeat(64),
      environmentDigest: 'sha256:' + '4'.repeat(64), preparedArtifactDigest: 'sha256:' + '5'.repeat(64), admissionId: 'cpu-admission' });
    items.push({ name, taskId: snapshot.taskId, dir: path.join(root, snapshot.taskId) });
  }
  await writeFile(path.join(root, 'cpu-fixture.py'), program);
  await json(root, 'inputs.json', items.map(item => [item.name, item.dir]));
  const execution = spawnSync(python, ['-I', '-B', path.join(root, 'cpu-fixture.py'), process.cwd(), path.join(root, 'inputs.json')],
    { encoding: 'utf8', timeout: 30000, env: { ...process.env, PYTHONDONTWRITEBYTECODE: '1' } });
  assert.equal(execution.status, 0, execution.stderr + execution.stdout);
  assert.equal(JSON.parse(execution.stdout.trim()).length, cases.length);
  const observations = [];
  for (const item of items) {
    const { name, dir, taskId } = item;
    await json(dir, 'execution-config.json', { argv: [python, localC500Config.bundledRunner] });
    await json(dir, 'execution-claim.json', { ownerId: 'cpu-owner', ownerPid: process.pid });
    await json(dir, 'execution-exit.json', { ownerId: name === 'wrong-owner' ? 'other-owner' : 'cpu-owner', exitCode: 0,
      completedAt: new Date().toISOString(), resourceRelease: { confirmed: name !== 'unreleased-owner', status: 'confirmed' } });
    const result = await readJson(dir, 'result.json');
    if (name === 'source-drift') await writeFile(path.join(dir, 'run.py'), '# changed after execution');
    if (name === 'recipe-drift' || name === 'not-candidate') {
      const task = await readJson(dir, 'task.json');
      if (name === 'recipe-drift') task.matrix.testSpec.funnel.lightPerformance.repeats = task.payload.matrix.testSpec.funnel.lightPerformance.repeats = 3;
      else task.purpose = task.payload.purpose = 'baseline';
      await json(dir, 'task.json', task);
    }
    if (name === 'partial-is-not-pass') result.correctness.passed = true;
    if (name === 'benchmark-is-not-screening') result.benchmark = [{ profile: 'large', value: 4 }];
    if (name === 'package-drift') result.executionPackage.acceptanceDigest = 'wrong';
    if (name === 'wrong-task') result.measurementBinding.binding.taskId = 'another-task';
    if (name === 'missing-summary') delete result.screeningSamples;
    if (name === 'private-drift') await writeFile(path.join(dir, 'measurement-phase', 'result.json'), '{}');
    if (name === 'child-release-drift') {
      const child = await readJson(dir, 'measurement-phase/execution.json');
      child.resourceRelease.confirmed = false;
      await json(dir, 'measurement-phase/execution.json', child);
    }
    if (name === 'missing-child-receipt') await rm(path.join(dir, 'measurement-phase', 'execution.json'));
    await json(dir, 'result.json', result);
    const snapshot = await client.advance(taskId);
    if (name === 'bound') {
      assert.equal(snapshot.status, 'completed', JSON.stringify(snapshot.error));
      assert.equal(snapshot.result.status, 'screened_out');
      assert.equal(snapshot.error, null); assert.equal(snapshot.result.correctness.passed, false);
      assert.equal(snapshot.result.correctness.failure, null); assert.deepEqual(snapshot.result.benchmark, []);
      assert.equal(snapshot.result.publishable, false); assert.equal(snapshot.result.experienceEvidence, undefined);
      assert.equal(snapshot.result.screeningSamples.sampleCount, 16);
      assert.equal(snapshot.result.screeningSamples.artifact.sha256, digest(await readFile(path.join(dir, 'measurement-phase', 'result.json'))));
      assert.equal(snapshot.result.screeningSamples.batches, undefined);
      assert.deepEqual(await client.advance(taskId), snapshot, 'Terminal recovery is idempotent');
      assert.deepEqual((await client.get(taskId)).result.funnel, result.funnel, 'Readback preserves full screening evidence');
    } else if (name === 'unreleased-owner' || name === 'wrong-owner') {
      assert.equal(snapshot.status, 'quarantined'); assert.equal(snapshot.resourceRelease.confirmed, false);
    } else {
      assert.equal(snapshot.status, 'failed', name);
      assert.equal(snapshot.error.code, 'LOCAL_C500_SCREENING_RESULT_INVALID', name);
      assert.equal(snapshot.error.correctnessVerified, undefined);
    }
    observations.push({ name, status: snapshot.status, resultStatus: snapshot.result?.status || null, errorCode: snapshot.error?.code || null });
  }
  assert.equal(probes, 0, 'Screening and provenance refusal never trigger a new qualification or correctness verdict');
  console.log(JSON.stringify({ realModelCalls: 0, realDeviceCalls: 0, observations }));
} finally {
  assert.ok(path.resolve(root).startsWith(path.resolve(process.cwd()) + path.sep + '.tmp-c500-screening-'));
  await rm(root, { recursive: true, force: true });
}
