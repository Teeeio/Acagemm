import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createTargetStartAdmission, createTargetQualificationService, isTargetAdmissionFailure } from '../client-runtime/application/target-start-admission.mjs';
import { createRunService } from '../client-runtime/application/run-service.mjs';
import { createRunRoutes } from '../client-runtime/server/run-routes.mjs';
import { createRuntimeStateService } from '../client-runtime/application/runtime-state-service.mjs';
import { createRuntimeAdvanceService } from '../client-runtime/application/runtime-advance-service.mjs';
import { advanceIteration } from '../client-runtime/iteration-loop.mjs';
import { ensureRoundBudgetStarted } from '../client-runtime/round-budget-contract.mjs';
import { createMissionProjectState } from '../client-runtime/mission-project-state.mjs';
import { probeAcceleratorRuntime } from '../client-runtime/accelerator-package-adapter.mjs';
import { verifyAcceleratorExecutionFailure } from '../client-runtime/local-c500-service-client.mjs';
import { isInfrastructureTestFailure, createExperimentBrief, applyOperatorTestSnapshot } from '../client-runtime/operator-test-evidence.mjs';
import { createTestResourceGuard } from '../client-runtime/test-resource-guard.mjs';
import { createWorkflowCommandPolicy } from '../client-runtime/application/workflow-command-policy.mjs';
import { normalizeMissionBudgetMs } from '../client-runtime/mission-state-shapes.mjs';
import { doctorFeedbackLines } from '../tools/local-c500-tester/operation-feedback.mjs';

// Exact production route/application/iteration/CLI entries with explicit CPU
// device and provider ports. No actual device, model or management-tool call.
const unavailable = () => Object.assign(Error('drv87 / 507899: enumeration failed; errno unknown'), { code: 'ASCEND_PROBE_FAILED' });
const makeState = () => ({ activeMissionId: 'm', missions: [{ id: 'm', goal: 'optimize', hardware: ['Ascend910B'], sourcePolicy: { webResearchEnabled: false } }],
  missionPaused: false, missionBudgetMs: 60000, missionBudgetStartedAt: null, stage: 'diagnosis',
  iterationStats: { round: 0, lastCountedRunId: 'generation-1', loopStatus: 'running' },
  agent: { status: 'completed', runId: 'generation-1', resourceRelease: { confirmed: true } },
  researchAgent: { status: 'idle' }, baseline: { status: 'complete' }, benchmark: { status: 'idle' },
  candidateEvaluations: [], runHistory: [], failureRecords: [], runtimeEvents: [], auditEvents: [] });

test('actual POST runs blocks before guard, journal, model and first budget', async () => {
  const state = makeState(); state.agent = { status: 'idle' };
  const before = structuredClone(state), calls = { budget: 0, models: 0, journal: 0 };
  const admission = createTargetStartAdmission({ qualify: async () => { throw unavailable(); } });
  const runs = createRunService({ loadState: async () => state, persistState: async value => value,
    executeCommand: async () => { calls.journal++; calls.models++; }, journal: {}, registry: {},
    agentRuntime: { describe: async () => ({ mode: 'fixture' }) }, buildRuntimePreflight: async () => ({ ready: true }),
    assertTargetReady: admission, guardMutation: value => { calls.budget++; value.missionBudgetStartedAt = 'new'; },
    assertMissionIntent() {}, isStrictZeroSourceMission: () => false, isFixedOperatorMission: () => false,
    missionState: { selectMission() {} }, nowMs: () => 1000 });
  const route = createRunRoutes({ runs, readJson: async () => ({}), json() { throw Error('must not acknowledge a blocked run'); } });
  await assert.rejects(route({ request: { method: 'POST' }, response: {}, url: new URL('http://fixture/api/missions/m/runs') }), error => error.code === 'ASCEND_PROBE_FAILED');
  assert.deepEqual(calls, { budget: 0, models: 0, journal: 0 }); assert.deepEqual(state, before);
});

test('resume blocks before persistence and keeps candidate and existing clock', async () => {
  const state = makeState(); state.missionPaused = true; state.missionBudgetStartedAt = '2026-10-10T00:00:00.000Z';
  state.appliedCandidateId = 'c1'; state.candidateEvaluations = [{ id: 'c1', patchDigest: 'frozen' }];
  const before = structuredClone(state); let saves = 0, resumes = 0;
  const service = createRuntimeStateService({ loadState: async () => state, persistState: async value => { saves++; return value; },
    resumeMissionState: value => { resumes++; value.missionPaused = false; }, normalizeMissionBudgetMs: value => value,
    assertTargetReady: createTargetStartAdmission({ qualify: async () => { throw unavailable(); } }) });
  await assert.rejects(service.patch({ missionPaused: false }), error => error.code === 'ASCEND_PROBE_FAILED');
  assert.equal(saves, 0); assert.equal(resumes, 0); assert.deepEqual(state, before);
});

test('actual automatic iteration pauses before new round budget/provider and does not retry each tick', async () => {
  const state = makeState();
  // Reach target admission with enough time for the unchanged Provider/cleanup bound.
  state.missionBudgetMs = 900000;
  let models = 0, probes = 0;
  const admission = createTargetStartAdmission({ qualify: async () => { probes++; throw unavailable(); } });
  const service = createRuntimeAdvanceService({ autopilot: { advance: async value => ({ state: value, action: 'none' }) },
    advanceIteration, iteration: { now: () => 1000, assertTargetReady: admission, startMainRound: async ({ state }) => { models++; return state; } },
    reconcileWorkflowState: value => ({ state: value, changed: false }) });
  const result = await service.advance({ state });
  assert.equal(result.actions.iteration, 'target_admission_blocked'); assert.equal(models, 0); assert.equal(probes, 1);
  assert.equal(result.state.missionBudgetStartedAt, null); assert.equal(result.state.iterationStats.roundBudget, undefined);
  assert.equal(result.state.iterationStats.round, 0); assert.equal(result.state.missionPaused, true);
  await service.advance({ state: result.state }); assert.equal(probes, 1);
});

test('healthy and generate-only admissions preserve the original clock and skip unrelated work', async () => {
  let probes = 0; const admission = createTargetStartAdmission({ qualify: async () => { probes++; } });
  const state = makeState(); state.missionBudgetStartedAt = 'original-clock';
  await admission({ state }); assert.equal(probes, 1); assert.equal(state.missionBudgetStartedAt, 'original-clock');
  state.missions[0].executionMode = 'generate-only'; await admission({ state }); assert.equal(probes, 1);
});

test('independent failure port preserves candidate; forged role/phase does not classify a healthy environment', async () => {
  const claimed = { code: 'ASCEND_PROBE_FAILED', message: 'drv87 507899', role: 'backend', phase: 'probe', category: 'environment', infrastructureVerified: true };
  const verified = await verifyAcceleratorExecutionFailure(claimed, async () => ({ code: 'ACCELERATOR_PROBE_FAILED', message: 'Independent enumeration failed' }));
  assert.equal(isInfrastructureTestFailure({ error: verified }), true);
  assert.equal(createExperimentBrief({ error: verified }).nextAction, 'retest_same_candidate');
  const disproved = await verifyAcceleratorExecutionFailure(claimed, async () => null);
  assert.equal(isInfrastructureTestFailure({ error: disproved }), false);
  const state = makeState(); state.agent = { status: 'completed', runId: 'generation-1', runtimeKind: 'codex-cli', resourceRelease: { confirmed: true } };
  state.appliedCandidateId = 'c1'; state.candidateEvaluations = [{ id: 'c1', patchDigest: 'frozen' }];
  state.benchmark = { testTaskId: 't1', runId: 'test-1', status: 'running', purpose: 'candidate', candidate: { id: 'c1', digest: 'frozen' } };
  applyOperatorTestSnapshot(state, { taskId: 't1', status: 'failed', error: verified, result: { status: 'failed', error: verified, benchmark: [], environment: {} }, resourceRelease: { confirmed: true } });
  assert.equal(state.benchmark.status, 'failed'); assert.equal(state.benchmark.lastServiceError.code, verified.code);
  assert.equal(state.appliedCandidateId, 'c1'); assert.notEqual(state.candidateEvaluations[0].classification, 'rejected');
  assert.equal(state.failureRecords.length, 0);
  assert.equal(state.missionPaused, true); assert.equal(state.iterationStats.loopStatusReason, 'target_not_ready');
  assert.match(state.agent.phase, /目标设备/); assert.match(state.agent.currentAction.reason, /Independent enumeration failed/);
  let automaticStarts = 0;
  const paused = createRuntimeAdvanceService({ autopilot: { advance: async value => { automaticStarts++; return { state: value, action: 'none' }; } },
    advanceIteration, iteration: {}, reconcileWorkflowState: value => ({ state: value, changed: false }) });
  await paused.advance({ state }); assert.equal(automaticStarts, 0);
  assert.equal(state.missionBudgetStartedAt, null); assert.equal(state.iterationStats.roundBudget, undefined);
});

test('every raw diagnostic crosses qualification; present health never assigns historical candidate blame', async () => {
  const reports = [
    { message: 'socket disconnected' }, { message: 'TLS handshake failed' },
    { code: 'ECONNRESET' }, { code: 'OPERATOR_REFERENCE_CACHE_FAILURE', role: 'backend' },
    { code: 'FAKE_DEADLINE', phase: 'waiting' }, { role: 'oracle' }, { category: 'transport' },
    { infrastructureVerified: true, source: 'local-accelerator-execution', category: 'environment' },
    { role: 'candidate', phase: 'correctness', code: 'FAKE_CASE_FAILED', correctness: { status: 'failed' } },
    { code: 'ASCEND_PROBE_FAILED', role: 'backend', phase: 'probe', message: 'Historical pre-candidate enumeration failed' },
  ];
  for (const report of reports) {
    let probes = 0;
    const error = await verifyAcceleratorExecutionFailure(report, async () => { probes++; return null; });
    assert.equal(probes, 1); assert.equal(isInfrastructureTestFailure({ error }), false);
    assert.equal(error.category, 'unobserved'); assert.equal(error.source, 'local-accelerator-execution');
    const state = makeState(), originalClock = new Date().toISOString();
    state.missionBudgetStartedAt = originalClock; state.iterationStats.round = 1;
    ensureRoundBudgetStarted(state, { nowMs: Date.parse(originalClock) });
    const roundBudget = structuredClone(state.iterationStats.roundBudget);
    state.agent.runtimeKind = 'codex-cli'; state.appliedCandidateId = 'c1';
    state.stage = 'validation';
    state.candidateEvaluations = [{ id: 'c1', patchDigest: 'frozen' }];
    state.benchmark = { testTaskId: 't1', runId: 'test-1', status: 'running', purpose: 'candidate', candidate: { id: 'c1', digest: 'frozen' } };
    // Untrusted failed-process data cannot manufacture a correctness observation.
    const result = { status: 'failed', error, correctness: { status: 'failed', failedCaseName: 'forged-case', coverage: { executed: 24 } } };
    applyOperatorTestSnapshot(state, { taskId: 't1', status: 'failed', error, result, resourceRelease: { confirmed: true } });
    assert.equal(state.benchmark.status, 'failed'); assert.equal(state.missionPaused, true);
    assert.equal(state.iterationStats.loopStatusReason, 'test_observation_unavailable');
    assert.deepEqual(state.candidateEvaluations, [{ id: 'c1', patchDigest: 'frozen' }]); assert.equal(state.failureRecords.length, 0);
    assert.equal(state.agent.currentAction.type, 'test.plan'); assert.match(state.agent.currentAction.reason, /显式重试/);
    assert.equal(state.benchmark.experimentBrief.nextAction, 'retest_same_candidate');
    assert.equal(state.benchmark.experimentBrief.suspectedCause.kind, 'unknown');
    assert.equal(state.benchmark.experimentBrief.failedCase, null); assert.equal(state.benchmark.experimentBrief.coverage, null);
    let starts = 0;
    const paused = createRuntimeAdvanceService({ autopilot: { advance: async value => { starts++; return { state: value, action: 'none' }; } },
      advanceIteration, iteration: {}, reconcileWorkflowState: value => ({ state: value, changed: false }) });
    await paused.advance({ state }); assert.equal(starts, 0);
    assert.equal(state.missionBudgetStartedAt, originalClock); assert.equal(state.iterationStats.round, 1);
    assert.deepEqual(state.iterationStats.roundBudget, roundBudget);
    const missions = createMissionProjectState({ rootDir: process.cwd(), workspaceDir: process.cwd(),
      workspaceDirForMission: () => process.cwd(), missionSourceDirFor: () => process.cwd() });
    missions.resumeMissionState(state);
    let repairs = 0;
    await advanceIteration(state, { startMainRound: async () => { repairs++; return state; } });
    assert.equal(repairs, 0); assert.equal(state.failureRecords.length, 0); assert.equal(state.agent.currentAction.type, 'test.plan');
    assert.equal(state.missionBudgetStartedAt, originalClock); assert.deepEqual(state.iterationStats.roundBudget, roundBudget);
    const archived = structuredClone(state); missions.resetMissionRunState(archived, 'optimize');
    assert.equal(archived.runHistory[0].roundFacts.failure.classification, 'unobserved');
    assert.equal(archived.runHistory[0].roundFacts.correctness.status, 'not_observed');
  }
  const unknown = await verifyAcceleratorExecutionFailure({ role: 'backend', phase: 'probe' }, async () => { throw Error('qualification unavailable'); });
  assert.equal(unknown.category, 'unobserved'); assert.equal(isInfrastructureTestFailure({ error: unknown }), false);
  assert.equal(unknown.details.qualificationError.message, 'qualification unavailable');
  const verified = await verifyAcceleratorExecutionFailure({ message: 'socket disconnected' }, async () => ({ code: 'QUALIFIED_FAILURE', message: 'Independent target not ready' }));
  assert.equal(isInfrastructureTestFailure({ error: verified }), true); assert.equal(verified.code, 'QUALIFIED_FAILURE');
});

test('actual dedicated adapter normalizes advance and cancellation-race receipts without launching a worker', () => {
  const script = `import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises'; import path from 'node:path';
const root=await mkdtemp(path.join(process.cwd(),'.tmp-accelerator-failure-receipt-'));
process.env.OPERATOR_LOCAL_C500_DIR=root;
try {
const {createLocalC500ServiceClient}=await import('./client-runtime/local-c500-service-client.mjs');
const {isInfrastructureTestFailure}=await import('./client-runtime/operator-test-evidence.mjs');
let probes=0;const client=createLocalC500ServiceClient({root,packageResolver:async()=>({runPy:'# CPU fixture, never executed',oracleRunPy:'# frozen fixture'}),inspectEnvironmentFailure:async()=>{probes++;return null;}});
for(const operation of ['advance','cancel']) {
const submitted=await client.submit({requestId:'cpu-'+operation,missionId:'m',operator:'fixture',candidate:{id:'c',digest:'frozen'},matrix:{environments:['cpu']},packageDigest:'fixture',admissionId:'fixture'});
const dir=path.join(root,submitted.taskId),error={message:'socket disconnected',role:'oracle',category:'transport',infrastructureVerified:true,source:'local-accelerator-execution'};
await writeFile(path.join(dir,'execution-claim.json'),JSON.stringify({ownerId:'cpu-fixture',ownerPid:process.pid}));
await writeFile(path.join(dir,'execution-exit.json'),JSON.stringify({ownerId:'cpu-fixture',exitCode:1,completedAt:new Date().toISOString(),resourceRelease:{confirmed:true,status:'confirmed'}}));
await writeFile(path.join(dir,'result.json'),JSON.stringify({status:'failed',error}));
if((await client.get(submitted.taskId)).status==='failed')throw Error('GET must not refresh');
const before=probes,snapshot=await client[operation](submitted.taskId);
if(snapshot.status!=='failed'||snapshot.error.category!=='unobserved'||isInfrastructureTestFailure(snapshot)||snapshot.result.error.source!=='local-accelerator-execution')throw Error('raw receipt acquired authority');
if(probes-before!==(operation==='advance'?1:0))throw Error('unexpected probe or cancellation work');
console.log(JSON.stringify({operation,status:snapshot.status,classification:snapshot.error.category,probes:probes-before,workerStarts:0}));
}
} finally {await rm(root,{recursive:true,force:true});}`;
  const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: process.cwd(), encoding: 'utf8', timeout: 10000,
    env: { ...process.env, OPERATOR_TEST_BACKEND: 'local-ascend910b', OPERATOR_HARDWARE_DISABLED: '1' } });
  assert.equal(child.status, 0, child.stderr); const outcomes = child.stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(outcomes.map(({ operation, probes }) => ({ operation, probes })), [{ operation: 'advance', probes: 1 }, { operation: 'cancel', probes: 0 }]);
});

test('bounded failed stdout preserves original diagnosis and nextAction without inventing EBUSY', async () => {
  const report = { status: 'blocked', error: { code: 'ASCEND_PROBE_FAILED', message: 'drv87 / 507899; errno unknown', phase: 'probe', role: 'backend' } };
  let failure;
  try { await probeAcceleratorRuntime({ backendId: 'local-ascend910b', rootDir: process.cwd(), python: 'unused-cpu-port', probeDevice: true,
    environment: { OPERATOR_ALLOW_SHARED_ACCELERATOR: '1', OPERATOR_ASCEND910B_VERSIONS_JSON: JSON.stringify({ python: '3.11', torch: '2.9', torch_npu: '2.9', cann: '9', driver: 'observed-pin' }) },
    run: async () => { throw Object.assign(Error('child exited 1'), { code: 1, stdout: JSON.stringify(report), stderr: '' }); } }); } catch (error) { failure = error; }
  assert.equal(failure.details.cause.code, report.error.code); assert.equal(failure.message, report.error.message);
  const lines = doctorFeedbackLines({ checks: { targetQualification: { status: 'blocked', code: failure.code, detail: failure.message, details: failure.details } } }).join('\n');
  assert.match(lines, /507899/); assert.match(lines, /nextAction/); assert.doesNotMatch(lines, /EBUSY/);
});

test('actual Doctor and CLI return blocked exit1 and qualified exit0 with injected CPU ports', () => {
  const script = `import {runDoctor,assertProductionPreflight} from './tools/local-c500-tester/production-api.mjs'; import {main} from './tools/local-c500-tester/tui.mjs';
const blocked=process.env.FIXTURE_BLOCKED==='1', pythonBlocked=process.env.FIXTURE_PYTHON_BLOCKED==='1', agentBlocked=process.env.FIXTURE_AGENT_BLOCKED==='1';
const runtime={runtime:{mode:'codex-cli',connected:true},testBackend:{kind:'local-ascend910b',qualificationRequired:true,publishable:false,mock:false}};
const doctor=await runDoctor({ensureRuntime:async()=>runtime,readPreflight:async()=>({ready:!agentBlocked}),checkPython:()=>({status:pythonBlocked?'blocked':'ok'}),
qualifyTarget:async()=>{if(blocked)throw Object.assign(Error('drv87 / 507899; errno unknown'),{code:'ASCEND_PROBE_FAILED',details:{nextAction:'inspect controlled environment'}});return{backendId:'local-ascend910b',status:'device_qualified',ready:true,deviceProbed:true,publishable:false};}});
if(agentBlocked){let refused=false;try{assertProductionPreflight(doctor);}catch(error){refused=error.code==='LOCAL_C500_PREFLIGHT_FAILED';}if(!refused)throw Error('blocked Agent preflight must reject generation');assertProductionPreflight(doctor,{requireAgent:false});}
await main({args:['doctor','--json'],services:{runDoctor:async()=>doctor,stopProductionRuntime:async()=>true}});`;
  for (const fixture of [{ blocked: true }, {}, { pythonBlocked: true }, { agentBlocked: true }]) {
    const { blocked = false, pythonBlocked = false, agentBlocked = false } = fixture;
    const ready = !blocked && !pythonBlocked && !agentBlocked;
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: process.cwd(), encoding: 'utf8',
      env: { ...process.env, OPERATOR_TEST_BACKEND: 'local-ascend910b', OPERATOR_HARDWARE_DISABLED: '1', FIXTURE_BLOCKED: blocked ? '1' : '0', FIXTURE_PYTHON_BLOCKED: pythonBlocked ? '1' : '0', FIXTURE_AGENT_BLOCKED: agentBlocked ? '1' : '0' }, timeout: 10000 });
    assert.equal(child.status, ready ? 0 : 1, child.stderr); const doctor = JSON.parse(child.stdout);
    assert.equal(doctor.ready, ready); assert.equal(doctor.checks.targetQualification.status, blocked ? 'blocked' : 'ok');
    if (blocked) assert.match(child.stdout, /507899/);
  }
});


test('target admission forwards the earliest original Mission/round deadline without mutating clocks', async () => {
  const nowMs = Date.parse('2026-10-11T10:00:00Z'), state = makeState();
  state.missionBudgetMs = 1200000; state.missionBudgetStartedAt = new Date(nowMs).toISOString();
  ensureRoundBudgetStarted(state, { nowMs });
  const before = structuredClone(state), calls = [], signal = new AbortController().signal;
  const admission = createTargetStartAdmission({ now: () => nowMs + 1000, qualify: async options => calls.push(options) });
  await admission({ state, signal });
  assert.equal(calls[0].deadline, state.iterationStats.roundBudget.deadlineAt); assert.equal(calls[0].signal, signal);
  assert.deepEqual(state, before);
  state.missionBudgetMs = 60000;
  await admission({ state }); assert.equal(calls[1].deadline, new Date(nowMs + 60000).toISOString());
  state.iterationStats.roundBudget.status = 'completed'; state.missionBudgetMs = 1200000;
  await admission({ state }); assert.equal(calls[2].deadline, new Date(nowMs + 1200000).toISOString());
});


test('real queue ownership appearing after idle defers POST before clock or journal; release admits the same Mission', async () => {
  const state = makeState(); state.agent = { status: 'idle' };
  const other = { id: 'original-owner', missionBudgetStartedAt: '2026-10-19T09:00:00.000Z',
    iterationStats: { roundBudget: { roundId: 'original-owner:round:1', startedAt: '2026-10-19T09:00:00.000Z', deadlineAt: '2026-10-19T09:15:00.000Z' } } };
  state.missions.push(structuredClone(other));
  const tasks = [], guard = createTestResourceGuard({ readTasks: async () => tasks });
  assert.equal(await guard.available(), true, 'the pre-start idle observation is not a reservation');
  tasks.push({ taskId: 'owner-task', status: 'running', payload: { missionId: other.id }, resourceRelease: { confirmed: false } });
  let originalBusy, probes = 0, journal = 0, acknowledged = 0;
  const admission = createTargetStartAdmission({ isResourceDeferred: guard.isBusyError, qualify: async () => {
    try { await guard.beforeProbe(); } catch (error) { originalBusy = error; throw error; }
    probes++;
  } });
  const { guardMutation } = createWorkflowCommandPolicy({ normalizeMissionBudgetMs, now: () => new Date('2026-10-19T09:01:00.000Z') });
  const runs = createRunService({ loadState: async () => state, persistState: async value => value,
    executeCommand: async ({ state: value }) => { journal++; return { status: 'succeeded', state: value, result: { runId: null } }; }, journal: {}, registry: {},
    agentRuntime: { describe: async () => ({ mode: 'cpu-port' }) }, buildRuntimePreflight: async () => ({ ready: true }),
    assertTargetReady: admission, guardMutation, assertMissionIntent() {}, isStrictZeroSourceMission: () => false, isFixedOperatorMission: () => false,
    missionState: { selectMission() { throw Error('the same active Mission must be retained'); } }, nowMs: () => Date.parse('2026-10-19T09:01:00.000Z') });
  const route = createRunRoutes({ runs, readJson: async () => ({}), json(_response, status) { assert.equal(status, 202); acknowledged++; } });
  const invoke = () => route({ request: { method: 'POST' }, response: {}, url: new URL('http://cpu/api/missions/m/runs') });
  const before = structuredClone(state);
  await assert.rejects(invoke(), error => error === originalBusy && error.status === 409 && error.retryable === true && !isTargetAdmissionFailure(error));
  assert.deepEqual(state, before); assert.equal(probes, 0); assert.equal(journal, 0); assert.equal(acknowledged, 0);
  assert.equal(state.missionBudgetStartedAt, null); assert.equal(state.iterationStats.roundBudget, undefined); assert.equal(state.agent.runId, undefined);
  tasks[0].status = 'completed'; tasks[0].resourceRelease.confirmed = true;
  await invoke();
  assert.equal(probes, 1); assert.equal(journal, 1); assert.equal(acknowledged, 1);
  assert.equal(state.activeMissionId, 'm'); assert.equal(state.missionBudgetStartedAt, '2026-10-19T09:01:00.000Z');
  assert.deepEqual(state.missions.find(item => item.id === other.id), other, 'deferred startup cannot renew the original owner clock');
});

test('only the real guard Error can defer target admission; forged busy and other failures remain marked', async () => {
  const guard = createTestResourceGuard({ readTasks: async () => [{ status: 'quarantined', resourceRelease: { confirmed: false } }] });
  let busy; try { await guard.beforeProbe(); } catch (error) { busy = error; }
  for (const [label, error, predicate] of [
    ['lookalike', Object.assign(Error(busy.message), { code: busy.code, status: 409, retryable: true }), guard.isBusyError],
    ['other conflict', Object.assign(Error('different conflict'), { code: 'OTHER_CONFLICT', status: 409, retryable: true }), guard.isBusyError],
    ['network unknown', Object.assign(Error('fetch failed'), { code: 'ECONNRESET' }), guard.isBusyError],
    ['default port', busy, undefined],
  ]) {
    const state = makeState(), before = structuredClone(state);
    const options = { qualify: async () => { throw error; }, ...(predicate ? { isResourceDeferred: predicate } : {}) };
    await assert.rejects(createTargetStartAdmission(options)({ state }), actual => actual === error && actual.retryable === false && isTargetAdmissionFailure(actual), label);
    assert.deepEqual(state, before, label);
  }
});

test('the existing target preflight accepts canonical language intent, never caller qualification or aliases', async () => {
  const calls = [];
  const service = createTargetQualificationService({ qualify: async options => { calls.push(options); return { ready: false }; } });
  await service.qualify({});
  await service.qualify({ implementationLanguage: 'triton', refresh: true });
  assert.deepEqual(calls, [{ refresh: false }, { refresh: true, implementationLanguage: 'triton' }]);
  for (const body of [{ implementationLanguage: 'python' }, { implementationLanguage: 'TRITON' }, { implementationLanguage: '' },
    { implementationLanguage: 'unknown' }, { implementationLanguage: {} }, { implementationLanguage: 'triton', ready: true },
    { implementationLanguage: 'triton', source: 'caller code' }, { implementationLanguage: 'triton', language: 'pytorch-python' }])
    await assert.rejects(() => service.qualify(body), { code: 'TARGET_QUALIFICATION_BODY_INVALID' });
  assert.equal(calls.length, 2);
});

test('target start derives exact language from Mission even after a different Doctor, and generate-only cannot supply qualification', async () => {
  const state = makeState(); state.missions[0].implementation = { id: 'triton', language: 'triton' };
  const calls = [], before = structuredClone(state);
  const admit = createTargetStartAdmission({ qualify: async options => { calls.push(options); throw Object.assign(Error('Triton unavailable'), { code: 'GPU_IMPLEMENTATION_UNQUALIFIED' }); } });
  await assert.rejects(() => admit({ state, implementationLanguage: 'pytorch-python' }), { code: 'GPU_IMPLEMENTATION_UNQUALIFIED' });
  assert.equal(calls[0].implementationLanguage, 'triton'); assert.deepEqual(state, before);
  state.missions[0].executionMode = 'generate-only'; await admit({ state }); assert.equal(calls.length, 1);
});

test('Triton Doctor uses the existing target API port and rejects wrong-language or unconfirmed ready reports', () => {
  const script = `import assert from 'node:assert/strict'; import {runDoctor,assertProductionPreflight} from './tools/local-c500-tester/production-api.mjs';
const variation=process.env.CPU_QUALIFICATION_VARIATION;
const runtime={runtime:{mode:'codex-cli',connected:true},testBackend:{kind:'local-shared-gpu',mock:false,liveHardware:true,publishable:false}};
let requests=0;
const doctor=await runDoctor({implementationLanguage:'triton',ensureRuntime:async()=>runtime,readPreflight:async()=>({ready:true}),checkPython:()=>({status:'ok'}),
qualifyTarget:async options=>{requests++;assert.deepEqual(options,{implementationLanguage:'triton'});return{backendId:'local-shared-gpu',implementationLanguage:variation==='language'?'pytorch-python':'triton',ready:true,deviceProbed:true,publishable:false,
qualification:variation==='stdout-only'?undefined:{resourceRelease:{confirmed:variation!=='release'}}};}});
assert.equal(requests,1);assert.equal(doctor.ready,variation==='valid');
if(variation==='valid')assertProductionPreflight(doctor);else assert.throws(()=>assertProductionPreflight(doctor),{code:'LOCAL_C500_PREFLIGHT_FAILED'});
console.log(JSON.stringify({variation,ready:doctor.ready}));`;
  for (const variation of ['valid', 'language', 'stdout-only', 'release']) {
    const child = spawnSync(process.execPath, ['--input-type=module', '-e', script], { cwd: process.cwd(), encoding: 'utf8', timeout: 10000,
      env: { ...process.env, OPERATOR_TEST_BACKEND: 'local-shared-gpu', OPERATOR_HARDWARE_DISABLED: '1',
        OPERATOR_GPU_PYTHON: '/not-a-real-CPU-fixture-executable', PYTHON: '/not-a-real-CPU-fixture-executable', CPU_QUALIFICATION_VARIATION: variation } });
    assert.equal(child.status, 0, child.stderr || child.stdout);
    assert.deepEqual(JSON.parse(child.stdout), { variation, ready: variation === 'valid' });
  }
});
