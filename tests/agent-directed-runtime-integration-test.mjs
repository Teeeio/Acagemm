import assert from 'node:assert/strict';
import { createRuntimeStatePipelineService } from '../client-runtime/application/runtime-state-pipeline-service.mjs';
import { createRuntimeAdvanceService } from '../client-runtime/application/runtime-advance-service.mjs';
import { createMissionControlService } from '../client-runtime/application/mission-control-service.mjs';
import { createAutopilotService } from '../client-runtime/application/autopilot-service.mjs';
import { pendingMissionResources, resourceReleaseBarrier, reconcileResourceRelease } from '../client-runtime/cancellation-contract.mjs';
import { createMissionTestSpec, normalizeMissionTestMatrix } from '../client-runtime/test-spec.mjs';

const policy = { kind: 'agent-directed-v1', scheduling: 'async', maxInFlight: 2 };
const state = { activeMissionId: 'm', missions: [{ id: 'm', iterationPolicy: policy }],
  agent: { runId: 'new-agent', status: 'running' }, benchmark: { status: 'idle' },
  iterationStats: { candidateRuns: [{ manifestDigest: 'old', benchmark: {
    testTaskId: 'old-test', status: 'running', resourceRelease: { confirmed: false, status: 'active' },
  } }] } };
const calls = [];
const pipeline = createRuntimeStatePipelineService({
  maintenance: { advance: () => assert.fail('new iteration must not run legacy adoption') },
  processTests: async () => calls.push('queue'), migrateState: () => ({ changed: false }), recordMigration() {},
  projectBaselineFailure: () => false, runtimeProjection: { project: async ({ state }) => ({ state, changed: false }) },
  benchmarkProjection: { project: async () => assert.fail('candidate evidence needs its own view') },
  pendingTests: { advance: async ({ state, allowStart, allowGeneration }) => {
    assert.equal(allowStart, false); assert.equal(allowGeneration, true);
    calls.push('candidate-observation'); return { state, changed: true };
  } }, repositoryAdoption: { adopt: () => assert.fail('no mutable workspace adoption') },
  runtimeAdvance: { canStartNewWork: () => true, advance: async ({ state }) => { calls.push('cpu-freeze'); return { state, changed: false }; } },
  canUseTestResources: async () => false,
});
assert.equal(pipeline.canAdvanceQueue({ ...state, missionPaused: true }), true);
assert.equal((await pipeline.advance({ state, runtime: { mode: 'test' }, projected: true })).changed, true);
assert.deepEqual(calls, ['queue', 'candidate-observation', 'cpu-freeze']);

const advance = createRuntimeAdvanceService({
  autopilot: { applyReadyCandidate: async state => ({ state, action: 'candidate_frozen' }) },
  advanceIteration: () => assert.fail('new mode cannot enter legacy iteration loop'), iteration: {},
  reconcileWorkflowState: state => ({ state, changed: false }), detectGuard: () => null,
});
assert.equal((await advance.advance({ state, allowNewWork: false, allowCandidateApply: true })).actions.iteration, 'agent_directed');

// A first candidate must freeze before its baseline exists, and the commit
// signal must come from its immutable run rather than the legacy singleton.
const ready = structuredClone(state);
Object.assign(ready, { stage: 'candidate', baseline: { status: 'idle' }, patchApplied: false,
  agent: { runId: 'new-agent', status: 'completed', resourceRelease: { confirmed: true }, currentAction: { type: 'candidate.plan' } } });
ready.missions[0].executionMode = 'generate-only';
const autopilot = createAutopilotService({ contextService: { prepare: state => ({ enabled: true,
  mission: state.missions[0], candidate: { id: 'new-candidate', patchDigest: 'new-diff' } }) },
  candidateActionService: { applyCandidate: async ({ state }) => {
    state.iterationStats.candidateRuns.push({ sourceRunId: 'new-agent', manifestDigest: 'new' }); return state;
  } }, iteration: {}, runtimeMode: () => 'test' });
assert.equal((await autopilot.applyReadyCandidate(ready)).action, 'candidate_frozen');
assert.equal(ready.iterationStats.pendingValidation, undefined);

const stopped = structuredClone(state); stopped.agent = { status: 'completed' };
let releaseConfirmed = false, cancelCount = 0;
const control = createMissionControlService({ loadState: async () => stopped, persistState: async s => s,
  agentRuntime: { cancelRun: () => assert.fail('no active writer') },
  operatorTestQueue: { cancel: async id => { cancelCount++; assert.equal(id, 'old-test'); return {
    taskId: id, status: releaseConfirmed ? 'cancelled' : 'cancel_requested', resourceRelease: { confirmed: releaseConfirmed, status: releaseConfirmed ? 'confirmed' : 'pending' },
  }; } }, appendRuntimeEvent() {}, addAuditEvent() {},
});
assert.deepEqual(pendingMissionResources(stopped).map(r => r.id), ['old-test']);
await control.releaseResources(stopped);
assert.equal(stopped.benchmark.status, 'idle');
assert.equal(stopped.iterationStats.candidateRuns[0].benchmark.resourceRelease.confirmed, false);
assert.equal(resourceReleaseBarrier(stopped).confirmed, false);
releaseConfirmed = true; await control.releaseResources(stopped);
assert.equal(cancelCount, 2); assert.equal(resourceReleaseBarrier(stopped), null);
assert.equal(stopped.iterationStats.candidateRuns[0].benchmark.status, 'cancelled');
assert.equal(reconcileResourceRelease(stopped).state.workflowRecovery.resourceRelease.confirmed, true);

const funnel = { schemaVersion: 'operator-studio.test-funnel/v1', lightPerformance: {
  profiles: ['primary'], warmup: 5, repeats: 20, maxCandidateOverReference: 1.5,
} };
const spec = createMissionTestSpec({ correctness: { prefix: ['small'] }, funnel });
assert.deepEqual(normalizeMissionTestMatrix({ testSpec: spec }).testSpec.funnel, funnel);
assert.equal(spec.correctness.requestedCases, 24); assert.equal(spec.benchmark.warmup, 50); assert.equal(spec.benchmark.repeats, 200);
for (const input of [{ funnel }, { correctness: { prefix: ['small'] }, funnel: { ...funnel, lightPerformance: { ...funnel.lightPerformance, repeats: 200 } } },
  { correctness: { prefix: ['small'] }, funnel: { ...funnel, lightPerformance: { ...funnel.lightPerformance, profiles: ['unknown'] } } }]) {
  assert.throws(() => createMissionTestSpec(input), { code: 'TEST_FUNNEL_INVALID' });
}
console.log('agent-directed runtime integration: busy progress, original cancellation release, no legacy loop, frozen funnel passed');
