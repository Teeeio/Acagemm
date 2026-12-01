import assert from 'node:assert/strict';
import { createRuntimeMaintenanceService } from '../client-runtime/application/runtime-maintenance-service.mjs';
import { refreshReferenceAgent, refreshReferenceBenchmark } from '../client-runtime/state-reference-runtime.mjs';
import { createRuntimeStatePipelineService } from '../client-runtime/application/runtime-state-pipeline-service.mjs';
import { createBenchmarkProjectionService } from '../client-runtime/application/benchmark-projection-service.mjs';
import { createRoundExperienceService } from '../client-runtime/application/round-experience-service.mjs';
import { ensureRoundBudgetStarted, completeRoundBudget } from '../client-runtime/round-budget-contract.mjs';

const calls = [];
let processError = null;
let allowWork = true;
const service = createRuntimeStatePipelineService({
  maintenance: { advance: ({ state }) => { calls.push('maintenance'); return { state, changed: false }; } },
  processTests: async ({ allowStart = true } = {}) => { calls.push(allowStart ? 'process-tests' : 'poll-only'); if (processError) throw processError; },
  migrateState: (state) => { calls.push('migration'); state.step = 1; return { changed: true, recovery: {} }; },
  recordMigration: () => calls.push('record'),
  projectBaselineFailure: () => { calls.push('baseline'); return false; },
  runtimeProjection: { project: async ({ state }) => { calls.push('runtime'); state.step = 2; return { state, changed: false }; } },
  benchmarkProjection: { project: async ({ state }) => { calls.push('benchmark'); state.step = 3; return { state, changed: false }; } },
  repositoryAdoption: { adopt: async ({ state }) => { calls.push('adoption'); state.step = 4; return { state, changed: false }; } },
  runtimeAdvance: { canStartNewWork: () => allowWork, advance: async ({ state }) => { calls.push('advance'); state.step = 5; return { state, changed: false }; } },
});

const result = await service.advance({ state: {}, runtime: { mode: 'mock' } });
assert.deepEqual(calls, ['maintenance', 'migration', 'record', 'baseline', 'runtime', 'process-tests', 'benchmark', 'adoption', 'advance']);
assert.equal(result.state.step, 5);
assert.equal(result.changed, true);
processError = Object.assign(new Error('busy'), { code: 'OPERATOR_TEST_QUEUE_BUSY' });
await service.advance({ state: {}, runtime: { mode: 'mock' } });
assert.equal(calls.at(-1), 'advance', 'queue contention still allows persisted snapshot projection');
processError = new Error('storage unavailable');
await assert.rejects(service.advance({ state: {}, runtime: { mode: 'mock' } }), /storage unavailable/);
processError = null;
calls.length = 0;
allowWork = false;
await service.advance({ state: {}, runtime: { mode: 'mock' } });
assert.deepEqual(calls, ['migration', 'record', 'baseline', 'runtime', 'poll-only', 'benchmark', 'advance'], 'barrier must prevent maintenance adoption, new test dispatch and repository writes while still observing existing work');
calls.length = 0;
await service.advance({ state: { missionPaused: true, benchmark: { status: 'running', testTaskId: 'queue_existing' } }, runtime: { mode: 'mock' } });
assert.equal(calls.includes('process-tests'), true, 'a committed benchmark remains dispatchable while Mission workflow is paused');
assert.equal(calls.includes('adoption'), false, 'paused committed benchmark must not trigger adoption');

// The actual reference projection must settle even while another task owns the device.
const guardedCalls = [];
const guardedMaintenance = createRuntimeMaintenanceService({
  isManagedWorkspaceRuntimeMode: () => false,
  runKnowledgeMaintenance: () => assert.fail('busy observation invoked Knowledge maintenance'),
  runAutomaticAdoption: () => assert.fail('busy observation invoked policy adoption'),
  isMaximizeMission: () => false,
  refreshReferenceBenchmark, refreshReferenceAgent,
});
const guarded = createRuntimeStatePipelineService({
  maintenance: guardedMaintenance,
  migrateState: () => ({ changed: false }), recordMigration: () => {}, projectBaselineFailure: () => false,
  runtimeProjection: { project: async ({ state }) => ({ state, changed: false }) },
  benchmarkProjection: { project: async ({ state, allowCollection }) => {
    assert.equal(allowCollection, false, 'a busy turn may only observe terminal Benchmark evidence');
    guardedCalls.push('benchmark-observed'); return { state, changed: false };
  } },
  processTests: async () => guardedCalls.push('queue-observed'),
  pendingTests: { advance: async () => assert.fail('busy observation prepared a pending test') },
  repositoryAdoption: { adopt: async () => assert.fail('busy observation invoked repository adoption') },
  runtimeAdvance: {
    canStartNewWork: state => !state.missionPaused,
    advance: async ({ state, allowNewWork }) => {
      assert.equal(allowNewWork, false, 'busy resources must keep automatic effects disabled');
      guardedCalls.push('budget-release'); return { state, changed: false };
    },
  },
  canUseTestResources: async () => false,
});
const referenceState = missionPaused => ({
  activeMissionId: 'fixture-owner', missions: [{ id: 'fixture-owner', title: 'CPU fixture' }],
  missionPaused, stage: 'evidence', auditEvents: [], runtimeEvents: [],
  agent: { status: 'running', runId: 'reference_run', startedAt: '2000-01-01T00:00:00.000Z', durationMs: 1 },
  benchmark: { status: 'complete', testTaskId: 'foreign_queue_task' },
  decisionReview: { status: 'auto_ready', recommendation: 'adopt' }, knowledgeMaintenance: { status: 'ready' },
});
for (const missionPaused of [false, true]) {
  guardedCalls.length = 0;
  const observed = await guarded.project({ state: referenceState(missionPaused), runtime: { mode: 'reference-fixture' }, observeBenchmarks: true });
  assert.equal(observed.state.agent.status, 'awaiting_action');
  assert.equal(observed.changed, true);
  assert.equal(observed.state.benchmark.testTaskId, 'foreign_queue_task');
  const advanced = await guarded.advance({ state: observed.state, runtime: { mode: 'reference-fixture' }, projected: true });
  assert.equal(advanced.state.agent.status, 'awaiting_action');
  assert.deepEqual(guardedCalls, ['benchmark-observed', 'queue-observed', 'budget-release']);
}
guardedCalls.length = 0;
const legacyBusy = await guarded.advance({ state: referenceState(false), runtime: { mode: 'reference-fixture' } });
assert.equal(legacyBusy.state.agent.status, 'awaiting_action', 'legacy combined entry also observes reference progress while the device is busy');
assert.deepEqual(guardedCalls, ['queue-observed', 'budget-release']);


// Queue observations precede policy effects. The completed evidence stage must
// survive until guarded collection settles, then remain eligible for adoption.
const terminalCalls = [];
const terminalMaintenance = createRuntimeMaintenanceService({
  isManagedWorkspaceRuntimeMode: mode => mode === 'managed',
  runKnowledgeMaintenance: () => assert.fail('terminal collection ordering invoked Knowledge unexpectedly'),
  runAutomaticAdoption: state => {
    assert.equal(state.benchmark.experienceCollectionPending, false);
    terminalCalls.push('adopt'); return { ...state, stage: 'published' };
  },
  isMaximizeMission: () => false, refreshReferenceAgent, refreshReferenceBenchmark,
});
const terminalPipeline = createRuntimeStatePipelineService({
  maintenance: terminalMaintenance,
  migrateState: () => ({ changed: false }), recordMigration: () => {}, projectBaselineFailure: () => false,
  runtimeProjection: { project: async ({ state }) => ({ state, changed: false }) },
  benchmarkProjection: { project: async ({ state, allowCollection = true }) => {
    if (state.benchmark.status === 'running') {
      assert.equal(allowCollection, false);
      state.stage = 'evidence'; state.benchmark.status = 'complete';
      state.benchmark.experienceCollectionPending = true;
      terminalCalls.push('observe'); return { state, changed: true };
    }
    if (state.benchmark.experienceCollectionPending) {
      assert.equal(allowCollection, true);
      assert.equal(state.stage, 'evidence', 'collection must happen before adoption');
      state.benchmark.experienceCollectionPending = false;
      terminalCalls.push('collect'); return { state, changed: true };
    }
    return { state, changed: false };
  } },
  processTests: async () => {},
  repositoryAdoption: { adopt: async ({ state }) => ({ state, changed: false }) },
  runtimeAdvance: { canStartNewWork: () => true, advance: async ({ state }) => ({ state, changed: false }) },
});
const queueTerminalState = {
  activeMissionId: 'terminal-owner', missions: [{ id: 'terminal-owner' }],
  stage: 'validation', agent: { status: 'completed', runtimeKind: 'managed', runId: 'cli_live' },
  benchmark: { status: 'running', testTaskId: 'terminal-task' },
  decisionReview: { status: 'auto_ready', recommendation: 'adopt', gate: { passed: true } },
  knowledgeMaintenance: { status: 'idle' },
};
const terminalObserved = await terminalPipeline.project({ state: queueTerminalState, runtime: { mode: 'managed' }, observeBenchmarks: true });
const collected = await terminalPipeline.advance({ state: terminalObserved.state, runtime: { mode: 'managed' }, projected: true });
assert.equal(collected.state.stage, 'evidence');
assert.deepEqual(terminalCalls, ['observe', 'collect']);
const adopted = await terminalPipeline.advance({ state: collected.state, runtime: { mode: 'managed' }, projected: true });
assert.equal(adopted.state.stage, 'published');
assert.deepEqual(terminalCalls, ['observe', 'collect', 'adopt']);

console.log('[runtime-state-pipeline-service] ordered advancement and queue contention contract passed');

// A failed real terminal preflight retains the original error and completed clock;
// Benchmark projection must not convert it into a renewed execution allowance.
{
  const began = Date.parse('2026-10-14T12:00:00Z'), clock = began + 901000;
  const mission = { id: 'failed-terminal-owner', projectId: 'failed-terminal-project', executionMode: 'iterate' };
  const state = { activeMissionId: mission.id, missions: [mission], stage: 'evidence',
    missionBudgetMs: 2400000, missionBudgetStartedAt: new Date(began).toISOString(), iterationStats: { round: 0 },
    benchmark: { status: 'complete', experienceCollectionPending: true, result: { experienceEvidence: { executionMode: 'gpu' } } } };
  ensureRoundBudgetStarted(state, { nowMs: began }); completeRoundBudget(state, { nowMs: began + 700000 });
  const completed = structuredClone(state.iterationStats.roundBudget);
  let querySignal, queries = 0;
  const roundExperience = createRoundExperienceService({ nowMs: () => clock, preflightTimeoutMs: 20,
    timers: { setTimeout, clearTimeout }, resolveAccess: () => ({ projectId: mission.projectId, allowedProjectIds: [] }),
    experienceService: { retrieve: async () => assert.fail('terminal failure cannot retrieve a new context'),
      recordObservation: async () => assert.fail('failed preflight cannot write experience') },
    verifyObservationEvidence: async () => assert.fail('failed preflight cannot verify or collect'),
    prepareObservationEvidence: async ({ signal, deadline }) => {
      assert.equal(Date.parse(deadline), clock + 20); querySignal = signal; queries++;
      return new Promise(() => {});
    } });
  const projection = createBenchmarkProjectionService({ preflightExperience: roundExperience.preflightCollection, collectExperience: roundExperience.collect });
  const pipeline = createRuntimeStatePipelineService({
    maintenance: { advance: ({ state: current }) => ({ state: current, changed: false }) },
    processTests: async () => {}, benchmarkProjection: projection, canUseTestResources: async () => true,
    repositoryAdoption: { adopt: async ({ state: current }) => ({ state: current, changed: false }) },
    runtimeAdvance: { canStartNewWork: () => true, advance: async ({ state: current }) => ({ state: current, changed: false }) },
  });
  await pipeline.advance({ state, runtime: { mode: 'CPU-fixture' }, projected: true });
  assert.equal(queries, 1); assert.equal(querySignal.aborted, true);
  assert.equal(state.iterationStats.experienceCollection.status, 'failed');
  assert.equal(state.iterationStats.experienceCollection.error.code, 'ROUND_EXPERIENCE_TIMEOUT');
  assert.equal(state.iterationStats.experienceCollection.error.effectUnknown, false);
  assert.deepEqual(state.iterationStats.roundBudget, completed);
  assert.equal(state.missionBudgetStartedAt, new Date(began).toISOString());
  assert.equal(state.iterationStats.round, 0); assert.equal(state.agent, undefined);
}
console.log('[runtime-state-pipeline-service] real terminal preflight timeout remains failed without allocating or rewriting a round clock');

// Same-observation closure cannot touch an effect or resource-probe port.
{
  const order = [], state = { benchmark: { status: 'running' } };
  const forbidden = () => assert.fail('clock observation reached an effect port');
  const pipeline = createRuntimeStatePipelineService({
    maintenance: { advance: forbidden }, migrateState: () => ({ changed: false }),
    projectBaselineFailure: () => false, runtimeProjection: { project: async ({ state }) => ({ state, changed: false }) },
    benchmarkProjection: { project: async ({ state, allowCollection }) => {
      assert.equal(allowCollection, false); order.push('observe'); state.benchmark.status = 'complete';
      return { state, changed: false };
    } },
    canUseTestResources: forbidden, processTests: forbidden, repositoryAdoption: { adopt: forbidden },
    runtimeAdvance: { canStartNewWork: () => true, advance: forbidden,
      closeResolvedRoundBudget: ({ state }) => {
        assert.equal(state.benchmark.status, 'complete'); order.push('close-clock');
        state.clockClosed = true; return { state, changed: true };
      } },
  });
  const projected = await pipeline.project({ state, runtime: { mode: 'CPU-fixture' }, observeBenchmarks: true });
  assert.deepEqual(order, ['observe', 'close-clock']);
  assert.equal(projected.changed, true); assert.equal(projected.state.clockClosed, true);
  order.length = 0;
  await pipeline.project({ state, runtime: { mode: 'CPU-fixture' } });
  assert.deepEqual(order, [], 'an entry without benchmark observation cannot run clock closure');
}
console.log('[runtime-state-pipeline-service] same-observation CPU clock closure precedes every effect port');

// The global queue entry includes inactive committed owners without authorizing
// their workflow effects. An earlier independent dispatch is reused exactly once.
{
  const calls = [], same = ({ state }) => ({ state, changed: false });
  let available = false;
  const pipeline = createRuntimeStatePipelineService({ maintenance: { advance: same },
    processTests: async options => calls.push(options.allowStart), canUseTestResources: async () => available,
    benchmarkProjection: { project: same }, repositoryAdoption: { adopt: same },
    runtimeAdvance: { canStartNewWork: state => !state.missionPaused,
      advance: async ({ state, allowNewWork }) => { calls.push(allowNewWork === false ? 'busy' : 'work'); return same({ state }); } },
  });
  const state = { activeMissionId: 'paused', missionPaused: true, benchmark: { status: 'idle' },
    missions: [{ id: 'paused', missionPaused: true }, { id: 'inactive', missionPaused: true,
      benchmark: { status: 'running', testTaskId: 'committed-inactive' } }] };
  const inactiveView = { ...state, activeMissionId: 'inactive', benchmark: state.missions[1].benchmark };
  const allowStart = pipeline.canAdvanceQueue(state) || pipeline.canAdvanceQueue(inactiveView);
  assert.deepEqual(await pipeline.advanceQueue({ state, allowStart }), { resourceAvailable: false });
  assert.deepEqual(calls, [true], 'inactive committed work retains its queue dispatch while all Missions are paused');
  available = true;
  await pipeline.advance({ state, runtime: {}, projected: true, queueAlreadyAdvanced: true, allowDeviceWork: false });
  assert.deepEqual(calls, [true, 'busy'], 'an asynchronous release cannot raise the pass-local device ceiling');
  await pipeline.advanceQueue({ state, allowStart, alreadyAdvanced: true });
  assert.deepEqual(calls, [true, 'busy'], 'independent queue dispatch is not duplicated');
  available = false;
  await pipeline.advance({ state, runtime: {}, projected: true, queueAlreadyAdvanced: true, allowDeviceWork: true });
  assert.deepEqual(calls, [true, 'busy', 'busy'], 'a formerly idle pass cannot bypass a newly held slot');
}
console.log('[runtime-state-pipeline-service] global committed owners, independent dispatch reuse and restrictive pass-local device ceiling passed');

// The existing false device ceiling is a real no-device prefix, even with an
// otherwise idle slot; no queue dispatch, maintenance or resource query occurs.
{
  const calls = [], forbidden = () => assert.fail('CPU prefix invoked a device-capable pipeline port');
  const owner = { activeMissionId: 'collected-owner' };
  const pipeline = createRuntimeStatePipelineService({
    maintenance: { advance: forbidden }, processTests: forbidden, canUseTestResources: forbidden,
    migrateState: forbidden, projectBaselineFailure: forbidden, runtimeProjection: { project: forbidden },
    benchmarkProjection: { project: forbidden }, pendingTests: { advance: forbidden }, repositoryAdoption: { adopt: forbidden },
    runtimeAdvance: { canStartNewWork: () => true,
      canStartCpuGeneration: state => { assert.equal(state, owner); calls.push('eligibility'); return true; },
      advance: async ({ state, allowNewWork, allowCandidateApply }) => {
        assert.equal(state, owner); assert.equal(allowNewWork, false); assert.equal(allowCandidateApply, true);
        calls.push('guarded-CPU'); return { state, changed: false };
      } },
  });
  assert.equal(pipeline.canStartCpuGeneration(owner), true);
  await pipeline.advance({ state: owner, runtime: {}, projected: true, queueAlreadyAdvanced: true, allowDeviceWork: false });
  assert.deepEqual(calls, ['eligibility', 'guarded-CPU']);
  const legacy = createRuntimeStatePipelineService({ runtimeAdvance: { canStartNewWork: () => true } });
  assert.equal(legacy.canStartCpuGeneration(owner), false, 'legacy ports cannot opt in accidentally');
}
console.log('[runtime-state-pipeline-service] collected CPU prefix forwards eligibility and excludes every device-capable effect');
