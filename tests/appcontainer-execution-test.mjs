import test from 'node:test';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { APPCONTAINER_PLAN_SCHEMA, normalizeAppContainerPlan, resolveAppContainerPlan, assertAppContainerEvidence,
  requireBoundarySupervisor } from '../client-runtime/appcontainer-execution.mjs';
import { spawnJobObjectProcess } from '../client-runtime/windows-job-object.mjs';
import { createClaudeClient } from '../client-runtime/claude-client.mjs';
import { createCodexClient } from '../client-runtime/codex-client.mjs';
import { createAgentRuntime } from '../client-runtime/agent-runtime.mjs';
import { createClaudeProcessIdentity, inspectClaudeProcess } from '../client-runtime/claude-process-supervisor.mjs';
import { RESOURCE_RECEIPT_SCHEMA, evaluateResourceReadiness } from '../client-runtime/appcontainer-resource-preflight.mjs';

const packageSid = 'S-1-15-2-2010447189-1737582907-4221268748-1834941490-2917072997-3232573489-2954469481';
const capabilitySid = 'S-1-15-3-1024-761961-360428251-1167248722-2881199380-2339047179-1330658689-2458051153-1526267137';
const mode = { OPERATOR_PROCESS_BOUNDARY: 'appcontainer' };
const fixture = async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'acagemm-boundary-contract-'));
  const cwd = path.join(root, 'workspace');
  await mkdir(cwd);
  const boundaryModule = path.join(root, 'fake-boundary.py');
  const content = '# software fixture only; never executed\n';
  await writeFile(boundaryModule, content);
  const plan = { schemaVersion: APPCONTAINER_PLAN_SCHEMA, approvalRef: 'fixture-operator-receipt', cwd,
    profileName: 'acagemm-fixture', packageSid, capabilitySids: [capabilitySid], boundaryModule,
    boundaryModuleSha256: createHash('sha256').update(content).digest('hex'), pythonExecutable: process.execPath };
  const scope = { cwd, filePath: process.execPath, argv: [process.execPath, '--version'], platform: 'win32' };
  const planFile = path.join(root, 'plan.json');
  const receipt = { schemaVersion: RESOURCE_RECEIPT_SCHEMA, state: 'ready', leaseId: 'fixture-lease', approvalRef: plan.approvalRef,
    cwd, profileName: plan.profileName, packageSid, capabilitySids: plan.capabilitySids, commandPath: process.execPath,
    expiresAt: new Date(Date.now()+60_000).toISOString(), process: { terminated: true, waitResult: 0, exitCode: 0, pid: 43, processCreatedAt: 'fixture-helper' },
    readProbe: { packageSid, capabilitySids: plan.capabilitySids, isAppContainer: true, pid: 42,
      processCreatedAt: 'fixture-created', checkedAt: new Date().toISOString(), release: { confirmed: true, activeProcessCount: 0 } },
    resources: [{ resourceId: 'fixture-python', path: process.execPath, identity: { device: 1, fileId: 2 },
      rights: 'read_execute', aclFingerprint: 'a'.repeat(64), probePassed: true }] };
  plan.resourceReceiptFile = path.join(root,'resources.json');
  await writeFile(plan.resourceReceiptFile,JSON.stringify(receipt));
  plan.resourceReceiptSha256 = createHash('sha256').update(JSON.stringify(receipt)).digest('hex');
  plan.resourceLeaseId = receipt.leaseId;
  const observation = { profileMatches: true, resources: [{ resourceId:'fixture-python',identity:{device:1,fileId:2},
    fingerprint:'a'.repeat(64),hasWriteDac:false,aces:[{type:0,sid:capabilitySid,mask:0x1200a9}] }] };
  scope.inspectResources = async () => observation;
  await writeFile(planFile, JSON.stringify(plan));
  return { root, cwd, plan, scope, planFile, receipt, observation, environment: { ...mode, OPERATOR_APPCONTAINER_PLAN_FILE: planFile } };
};
const evidence = (plan, pid = 42) => {
  const state = { pid, is_appcontainer: true, package_sid: plan.packageSid, capabilities_enabled: plan.capabilitySids };
  return { kind: 'appcontainer', approvalRef: plan.approvalRef, suspendedToken: structuredClone(state), afterResumeToken: structuredClone(state) };
};

test('selected AppContainer refuses missing plan and ordinary supervisor before effects', async () => {
  assert.throws(() => requireBoundarySupervisor({ environment: mode, platform: 'win32', supervised: false }), { code: 'APPCONTAINER_SUPERVISOR_REQUIRED' });
  assert.throws(() => requireBoundarySupervisor({ environment: mode, platform: 'linux', supervised: true }), { code: 'APPCONTAINER_SUPERVISOR_REQUIRED' });
  assert.throws(() => requireBoundarySupervisor({ environment: { OPERATOR_PROCESS_BOUNDARY: 'optional' }, supervised: true }), { code: 'PROCESS_BOUNDARY_CONFIG_INVALID' });
  await assert.rejects(resolveAppContainerPlan({ environment: mode }), { code: 'APPCONTAINER_PLAN_MISSING' });
  if (process.platform === 'win32') {
    const f = await fixture();
    try {
      await assert.rejects(spawnJobObjectProcess({ ...f.scope, stdoutPath: path.join(f.cwd,'out'), stderrPath: path.join(f.cwd,'err'), env: mode }), { code: 'APPCONTAINER_PLAN_MISSING' });
      await assert.rejects(readFile(path.join(f.cwd,'out')), { code: 'ENOENT' });
    } finally { await rm(f.root,{recursive:true,force:true}); }
  }
});

test('plan scope, source hash, native argv and enabled-token evidence are mandatory', async () => {
  const f = await fixture();
  try {
    const plan = normalizeAppContainerPlan(f.plan, f.scope);
    assert.equal(assertAppContainerEvidence(evidence(plan),plan,42).kind,'appcontainer');
    for (const change of [value => { value.afterResumeToken.is_appcontainer = null; }, value => { value.suspendedToken.package_sid = 'foreign'; },
      value => { value.afterResumeToken.capabilities_enabled = []; }, value => { value.afterResumeToken.pid = 41; }, value => { value.approvalRef = 'foreign'; }]) {
      const bad = evidence(plan); change(bad);
      assert.throws(() => assertAppContainerEvidence(bad,plan,42), { code: 'APPCONTAINER_EVIDENCE_INVALID' });
    }
    assert.throws(() => normalizeAppContainerPlan({ ...f.plan, cwd: path.join(f.root,'foreign') },f.scope), { code: 'APPCONTAINER_PLAN_SCOPE_CONFLICT' });
    assert.throws(() => normalizeAppContainerPlan(f.plan,{ ...f.scope, argv: undefined }), { code: 'APPCONTAINER_ARGV_REQUIRED' });
    assert.throws(() => normalizeAppContainerPlan({ ...f.plan, capabilitySids: [capabilitySid,capabilitySid] },f.scope), { code: 'APPCONTAINER_PLAN_IDENTITY_INVALID' });
    assert.throws(() => normalizeAppContainerPlan({ ...f.plan, boundaryModule: path.join(f.cwd,'attack.py') },f.scope), { code: 'APPCONTAINER_IMPLEMENTATION_INVALID' });
    if (process.platform === 'win32') {
      assert.equal((await resolveAppContainerPlan({ ...f.scope, environment: f.environment })).packageSid, packageSid);
      await writeFile(f.plan.boundaryModule,'# changed\n');
      await assert.rejects(resolveAppContainerPlan({ ...f.scope, environment: f.environment }), { code: 'APPCONTAINER_IMPLEMENTATION_DRIFT' });
      await writeFile(f.planFile,JSON.stringify({plans:[f.plan,f.plan]}));
      await assert.rejects(resolveAppContainerPlan({ ...f.scope, environment: f.environment }), { code: 'APPCONTAINER_PLAN_SCOPE_CONFLICT' });
      const inside = path.join(f.cwd,'plan.json'); await writeFile(inside,JSON.stringify(f.plan));
      await assert.rejects(resolveAppContainerPlan({ ...f.scope, environment: { ...mode, OPERATOR_APPCONTAINER_PLAN_FILE: inside } }), { code: 'APPCONTAINER_PLAN_SCOPE_CONFLICT' });
    }
  } finally { await rm(f.root,{recursive:true,force:true}); }
});

test('both providers refuse unprovisioned AppContainer before authentication or CLI spawn', async () => {
  const f = await fixture();
  let effects = 0;
  const forbidden = () => { effects++; throw new Error('provider effect forbidden'); };
  try {
    const options = { command: process.execPath, platform: 'win32', bridgeDir: path.join(f.root,'bridge'),
      hostConfigDir: path.join(f.root,'host'), jobObject: true, useJobObject: true, execFileImpl: forbidden };
    for (const [runtimeMode, client] of [['claude-code',createClaudeClient(options)],['codex-cli',createCodexClient(options)]]) {
      await assert.rejects(client.start({ runId:'BOUNDARY_MISSING',missionId:'MIS_FIXTURE',goal:'fixture',workspace:f.cwd,environment:mode }), { code: 'APPCONTAINER_PLAN_MISSING' });
      const missingPlan = await client.preflight({ workspace:f.cwd, environment:mode });
      assert.equal(missingPlan.ready,false);
      assert.equal(missingPlan.code,'APPCONTAINER_PLAN_MISSING');
      assert.match(missingPlan.detail,/OPERATOR_APPCONTAINER_PLAN_FILE/);
      const original = { ...f.plan };
      delete original.resourceReceiptFile;
      await writeFile(f.planFile,JSON.stringify(original));
      await assert.rejects(client.start({ runId:'RESOURCE_MISSING',missionId:'MIS_FIXTURE',goal:'fixture',workspace:f.cwd,environment:f.environment }), { code: 'APPCONTAINER_RESOURCE_NOT_REGISTERED' });
      const missingResources = await client.preflight({ workspace:f.cwd, environment:f.environment });
      assert.equal(missingResources.code,'APPCONTAINER_RESOURCE_NOT_REGISTERED');
      assert.equal(missingResources.resourcePreflight.publishable,false);
      assert.match(missingResources.detail,/operator/);
      const runtime = createAgentRuntime({ mode:runtimeMode, claudeClient:client, codexClient:client });
      const runtimeCheck = await runtime.preflight({ workspace:f.cwd, environment:f.environment });
      assert.equal(runtimeCheck.code,'APPCONTAINER_RESOURCE_NOT_REGISTERED');
      assert.equal(runtimeCheck.resourcePreflight.publishable,false);
      assert.match(runtimeCheck.detail,/operator/);
    }
    assert.equal(effects,0);
  } finally { await rm(f.root,{recursive:true,force:true}); }
});

test('resource admission separates host WRITE_DAC from actual child grants and never produces a verdict', async () => {
  const f = await fixture();
  try {
    assert.equal(evaluateResourceReadiness(f.receipt,f.plan,f.observation,{filePath:process.execPath}).ready,true);
    const missing = structuredClone(f.observation); missing.resources[0].aces=[];
    const failure = evaluateResourceReadiness(f.receipt,f.plan,missing,{filePath:process.execPath});
    assert.equal(failure.code,'APPCONTAINER_RESOURCE_PERMISSION_REQUIRED');
    assert.equal(failure.resources[0].reason,'provisioning-permission-required');
    assert.equal(failure.evidenceKind,'admission-observation'); assert.equal(failure.publishable,false);
    const stale = { ...f.receipt,expiresAt:'2000-01-01T00:00:00Z' };
    assert.equal(evaluateResourceReadiness(stale,f.plan,f.observation,{filePath:process.execPath}).code,'APPCONTAINER_RESOURCE_LEASE_EXPIRED');
    assert.equal(evaluateResourceReadiness({...f.receipt,state:'cleanup-required'},f.plan,f.observation,{filePath:process.execPath}).code,'APPCONTAINER_RESOURCE_CLEANUP_REQUIRED');
    const drift = structuredClone(f.observation);drift.resources[0].fingerprint='b'.repeat(64);
    assert.equal(evaluateResourceReadiness(f.receipt,f.plan,drift,{filePath:process.execPath}).ready,false);
    assert.equal(evaluateResourceReadiness(f.receipt,f.plan,{...f.observation,profileMatches:false},{filePath:process.execPath}).ready,false);
  } finally { await rm(f.root,{recursive:true,force:true}); }
});

test('expired and altered resource receipts stop both providers before native inspection, auth or spawn', async () => {
  const f = await fixture();let effects=0;
  const forbidden=()=>{effects++;throw new Error('effect forbidden');};
  try {
    const expired = { ...f.receipt,expiresAt:'2000-01-01T00:00:00Z' };
    await writeFile(f.plan.resourceReceiptFile,JSON.stringify(expired));
    f.plan.resourceReceiptSha256=createHash('sha256').update(JSON.stringify(expired)).digest('hex');
    await writeFile(f.planFile,JSON.stringify(f.plan));
    for (const client of [createClaudeClient({command:process.execPath,platform:'win32',jobObject:true,execFileImpl:forbidden,resourceInspectorImpl:forbidden}),
      createCodexClient({command:process.execPath,platform:'win32',useJobObject:true,execFileImpl:forbidden,resourceInspectorImpl:forbidden})]) {
      await assert.rejects(client.start({runId:'EXPIRED_RESOURCE',missionId:'FIXTURE',workspace:f.cwd,goal:'fixture',environment:f.environment}),{code:'APPCONTAINER_RESOURCE_LEASE_EXPIRED'});
    }
    await writeFile(f.plan.resourceReceiptFile,'{}');
    await assert.rejects(resolveAppContainerPlan({...f.scope,environment:f.environment}),{code:'APPCONTAINER_RESOURCE_RECEIPT_DRIFT'});
    assert.equal(effects,0);
  } finally { await rm(f.root,{recursive:true,force:true}); }
});

test('recovery rejects a drifted boundary even with a matching successful Job receipt', async () => {
  const f = await fixture();
  try {
    const identity = createClaudeProcessIdentity({ runsDir:f.root,runId:'BOUNDARY_RECOVERY',missionId:'MIS_FIXTURE' });
    await mkdir(identity.jobDir,{recursive:true});
    const boundary = evidence(f.plan,42);
    const ready = { jobName:identity.jobName,pid:42,processCreatedAt:'2026-10-09T00:00:00Z',startedAt:'2026-10-09T00:00:01Z',executionBoundary:boundary };
    await writeFile(identity.readyPath,JSON.stringify(ready));
    await writeFile(identity.receiptPath,JSON.stringify({ ...ready,completedAt:'2026-10-09T00:00:02Z',exitCode:0,release:'confirmed',
      executionBoundary:{...boundary,approvalRef:'foreign'},releaseProof:{confirmed:true,activeProcessCount:0,checkedAt:'2026-10-09T00:00:02Z'} }));
    const observation = await inspectClaudeProcess({record:{runId:'BOUNDARY_RECOVERY',missionId:'MIS_FIXTURE',process:{...identity,executionBoundary:boundary}},runsDir:f.root});
    assert.equal(observation.confirmed,false);
    assert.equal(observation.code,'CLAUDE_PROCESS_RECEIPT_CONFLICT');
  } finally { await rm(f.root,{recursive:true,force:true}); }
});


test('AppContainer helper absolute deadline admission and suspended fence use the existing CPU contract', () => {
  // Execute the actual helper functions with CPU ports. No Windows token,
  // profile, ACL or provider is provisioned by this contract test.
  const script = String.raw`
import ast, base64, json, re, tempfile
from pathlib import Path
from datetime import datetime, timezone, timedelta
from types import SimpleNamespace
source = Path('client-runtime/appcontainer-job-helper.py').read_text(encoding='utf-8')
tree = ast.parse(source)
names = {'parse_execution_deadline', 'require_execution_time', 'stop_at_deadline', 'run', 'at'}
nodes = [n for n in tree.body if isinstance(n, ast.FunctionDef) and n.name in names]
assert {n.name for n in nodes} == names, 'absolute-deadline helper functions are absent'
ns = dict(base64=base64, json=json, re=re, Path=Path, datetime=datetime, timezone=timezone)
exec(compile(ast.Module(body=nodes, type_ignores=[]), '<actual-helper-functions>', 'exec'), ns)
with tempfile.TemporaryDirectory() as root:
    config = Path(root)/'config'
    # No appcontainerPlan exists: every refusal must precede plan/profile/Job IO.
    for value, code in [('bad', 'INVALID'), ('2026-02-30T00:00:00Z', 'INVALID'),
                        ('2026-10-18', 'INVALID'), ('2000-01-01T00:00:00Z', 'EXPIRED')]:
        config.write_text('executionDeadlineAt='+base64.b64encode(value.encode()).decode())
        try: ns['run'](config)
        except Exception as error: assert 'AGENT_EXECUTION_DEADLINE_'+code in str(error), str(error)
        else: raise AssertionError('invalid/expired helper request was accepted')
assert ns['parse_execution_deadline'](None) is None
assert ns['parse_execution_deadline']('') is None # absent/null wire encoding
future = datetime.now(timezone.utc)+timedelta(minutes=1)
ns['require_execution_time'](future)
events=[]
ns.update(K=SimpleNamespace(AssignProcessToJobObject=lambda *args: events.append('assign') or True,
                           TerminateJobObject=lambda *args: events.append('deadline-terminate') or True),
          active=lambda job: 1, fail=lambda api: (_ for _ in ()).throw(AssertionError(api)),
          verify=lambda *args, **kwargs: events.append('verify') or 'observed', job=9,
          boundary=SimpleNamespace(_kernel32=SimpleNamespace(
              TerminateProcess=lambda *args: events.append('fence-terminate'),
              WaitForSingleObject=lambda *args: events.append('fence-wait'))))
fence=next(n for n in ast.walk(next(n for n in nodes if n.name=='run')) if isinstance(n,ast.FunctionDef) and n.name=='verify_fenced')
exec(compile(ast.Module(body=[fence],type_ignores=[]),'<actual-suspended-fence>','exec'),ns)
ns['execution_deadline']=datetime.now(timezone.utc)-timedelta(seconds=1)
try: ns['verify_fenced'](SimpleNamespace(hProcess=7))
except RuntimeError as error: assert 'AGENT_EXECUTION_DEADLINE_EXPIRED' in str(error)
else: raise AssertionError('expired suspended process was permitted to resume')
assert events == ['verify','assign','fence-terminate','fence-wait'],events
events.clear(); ns['execution_deadline']=future
assert ns['verify_fenced'](SimpleNamespace(hProcess=7))=='observed'
assert events==['verify','assign'],events
past=datetime.now(timezone.utc)-timedelta(seconds=1)
stop=ns['stop_at_deadline']; events.clear()
assert stop(9,past,True,None) is None # owner cancellation won
assert stop(9,past,False,'already-triggered')=='already-triggered'
assert stop(9,future,False,None) is None
ns['active']=lambda job: 0
assert stop(9,past,False,None) is None # natural/explicitly cancelled tree already exited
assert events==[]
ns['active']=lambda job: 1
triggered=stop(9,past,False,None)
assert datetime.fromisoformat(triggered)>=past
assert events==['deadline-terminate']
print('actual admission, suspended fence and first-cause deadline ports passed; no native AppContainer provisioning')
`;
  const result = spawnSync(process.env.OPERATOR_CPU_TEST_PYTHON || process.env.PYTHON || 'python', ['-B', '-c', script],
    { cwd: path.resolve(import.meta.dirname, '..'), encoding: 'utf8', windowsHide: true, timeout: 15_000 });
  assert.equal(result.error, undefined, String(result.error));
  assert.equal(result.status, 0, result.stderr || result.stdout);
});
