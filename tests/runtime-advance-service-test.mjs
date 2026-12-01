import assert from 'node:assert/strict';
import { createRuntimeStatePipelineService } from '../client-runtime/application/runtime-state-pipeline-service.mjs';
import { createRuntimeAdvanceService } from '../client-runtime/application/runtime-advance-service.mjs';
import { advanceIteration, detectLoopGuard } from '../client-runtime/iteration-loop.mjs';
import { ensureRoundBudgetStarted } from '../client-runtime/round-budget-contract.mjs';
import { reconcileResourceRelease, resourceReleaseBarrier } from '../client-runtime/cancellation-contract.mjs';
import { evaluateMissionStopReceipt } from '../scripts/shared-gpu-acceptance.mjs';
import { createAgentRoundService } from '../client-runtime/application/agent-round-service.mjs';
import { createRoundExperienceService } from '../client-runtime/application/round-experience-service.mjs';
import { createRuntimeLifecycleService } from '../client-runtime/application/runtime-lifecycle-service.mjs';
import { createBenchmarkProjectionService } from '../client-runtime/application/benchmark-projection-service.mjs';
import { createExperienceService } from '../client-runtime/application/experience-service.mjs';
import { emptyExperienceStore, retrieveExperienceContext } from '../client-runtime/experience-contract.mjs';
import { canonicalJson, contentDigest } from '../client-runtime/execution-package-contract.mjs';
import { createSemanticSnapshot, freezeSemanticSnapshot } from '../client-runtime/semantic-snapshot.mjs';
import { normalizeMissionTestMatrix } from '../client-runtime/test-spec.mjs';
// The busy-only allowance is narrower than an ordinary iteration turn. The
// frozen ports make any baseline/provider/test/adoption effect an immediate fail.
{
  const effects = [];
  const forbidden = () => assert.fail('busy CPU application entered ordinary automatic/iteration work');
  const cpuAdvance = createRuntimeAdvanceService({ detectGuard: () => null,
    autopilot: { advance: forbidden, applyReadyCandidate: async state => {
      effects.push('cpu-apply'); return { state: { ...state, stage: 'validation', patchApplied: true }, action: 'candidate_applied' };
    } }, advanceIteration: forbidden, iteration: {},
    reconcileWorkflowState: state => { effects.push('reconcile'); return { state, changed: false }; },
  });
  const ready = { activeMissionId: 'cpu-ready', missions: [{ id: 'cpu-ready', executionMode: 'iterate' }],
    missionPaused: false, stage: 'candidate', baseline: { status: 'complete' }, iterationStats: { round: 1, loopStatus: 'running' } };
  const noAllowance = await cpuAdvance.advance({ state: structuredClone(ready), allowNewWork: false });
  assert.deepEqual(effects, []); assert.equal(noAllowance.changed, false);
  const applied = await cpuAdvance.advance({ state: structuredClone(ready), allowNewWork: false, allowCandidateApply: true });
  assert.deepEqual(effects, ['cpu-apply', 'reconcile'], 'CPU allowance must call only the narrow method and reconciliation');
  assert.equal(applied.state.patchApplied, true); assert.equal(applied.state.stage, 'validation'); assert.equal(applied.changed, true);

  effects.length = 0;
  const pipelineCalls = [];
  const heldSlot = 'foreign-existing-task';
  const pipeline = createRuntimeStatePipelineService({
    maintenance: { advance: forbidden }, migrateState: () => ({ changed: false }), projectBaselineFailure: () => false,
    runtimeProjection: { project: async ({ state }) => ({ state, changed: false }) },
    benchmarkProjection: { project: async ({ state, allowCollection }) => { assert.equal(allowCollection, false); return { state, changed: false }; } },
    processTests: async () => pipelineCalls.push('poll:' + heldSlot), canUseTestResources: async () => false,
    repositoryAdoption: { adopt: forbidden }, pendingTests: { advance: forbidden },
    runtimeAdvance: { canStartNewWork: cpuAdvance.canStartNewWork, advance: async input => {
      assert.equal(input.allowNewWork, false); assert.equal(input.allowCandidateApply, true, 'pipeline must explicitly opt into the CPU allowance');
      return cpuAdvance.advance(input);
    } },
  });
  const busy = await pipeline.advance({ state: structuredClone(ready), runtime: { mode: 'CPU-port-fixture' } });
  assert.deepEqual(pipelineCalls, ['poll:' + heldSlot]); assert.deepEqual(effects, ['cpu-apply', 'reconcile']);
  assert.equal(busy.state.patchApplied, true); assert.equal(heldSlot, 'foreign-existing-task', 'busy observation/application cannot take an existing test slot');
}
// All existing guards precede the new CPU-only allowance. In particular an
// expired original total/round clock must settle instead of applying a patch.
{
  const began = Date.parse('2026-10-13T12:00:00Z'); const now = began + 2400001;
  let cpuCalls = 0;
  const guarded = createRuntimeAdvanceService({
    autopilot: { advance: () => assert.fail('guard started ordinary work'), applyReadyCandidate: () => { cpuCalls++; assert.fail('guard applied a candidate'); } },
    advanceIteration, iteration: { now: () => now }, detectGuard: state => detectLoopGuard(state, { nowMs: now }),
    reconcileWorkflowState: reconcileResourceRelease,
  });
  const ready = () => ({ activeMissionId: 'budget-cpu', missions: [{ id: 'budget-cpu', status: 'running', executionMode: 'iterate' }],
    missionPaused: false, stage: 'candidate', baseline: { status: 'complete' }, benchmark: { status: 'idle' },
    agent: { runId: 'released-cpu', status: 'completed', resourceRelease: { confirmed: true }, currentAction: { type: 'candidate.plan' } },
    candidateEvaluations: [{ id: 'ready', patchDigest: 'verified' }], iterationStats: { round: 1, loopStatus: 'running' },
    missionBudgetMs: 2400000, missionBudgetStartedAt: new Date(began).toISOString() });
  for (const reason of ['total', 'round']) {
    const state = ready();
    if (reason === 'round') { state.missionBudgetMs = 3600000; ensureRoundBudgetStarted(state, { nowMs: began }); }
    const originalClock = { missionBudgetStartedAt: state.missionBudgetStartedAt, roundBudget: structuredClone(state.iterationStats.roundBudget) };
    await guarded.advance({ state, allowNewWork: false, allowCandidateApply: true });
    assert.equal(cpuCalls, 0); assert.equal(state.patchApplied, undefined);
    assert.equal(state.iterationStats.loopStatusReason, reason === 'total' ? 'total_budget' : 'round_budget');
    assert.equal(state.missionBudgetStartedAt, originalClock.missionBudgetStartedAt);
    if (originalClock.roundBudget) {
      for (const key of ['roundId', 'roundNumber', 'startedAt', 'deadlineAt', 'budgetMs']) assert.equal(state.iterationStats.roundBudget[key], originalClock.roundBudget[key], 'CPU admission cannot renew expired ' + key);
      assert.equal(state.iterationStats.roundBudget.status, 'expired', 'expiry observation is retained while clock identity is immutable');
    } else assert.equal(state.iterationStats.roundBudget, undefined);
  }
  for (const mutate of [
    state => { state.missionPaused = true; state.missionBudgetStartedAt = new Date(now).toISOString(); },
    state => { state.iterationStats.loopStatus = 'stopped'; },
    state => { state.workflowRecovery = { resourceRelease: { confirmed: false, status: 'pending', resources: [] } }; },
  ]) {
    const state = ready(); mutate(state); const before = structuredClone(state);
    await guarded.advance({ state, allowNewWork: false, allowCandidateApply: true });
    assert.equal(cpuCalls, 0); assert.deepEqual(state, before);
  }
}

const calls = [];
const service = createRuntimeAdvanceService({ autopilot: { advance: async (state) => { calls.push('autopilot'); return { state, action: 'none' }; } }, advanceIteration: async (state) => { calls.push('iteration'); return { state, action: 'round_counted' }; }, iteration: {}, reconcileWorkflowState: (state) => { calls.push('reconcile'); return { state, changed: false }; } });
const result = await service.advance({ state: {} });
assert.deepEqual(calls, ['autopilot', 'iteration', 'reconcile']);
assert.equal(result.changed, true);
assert.equal(service.canStartNewWork({ missionPaused: false, iterationStats: { pendingValidation: { status: 'awaiting_backend' } } }), false,
  'a stale unpaused flag cannot admit new work for a frozen candidate');

const quarantinedCalls = [];
const quarantinedService = createRuntimeAdvanceService({
  autopilot: { advance: async () => { quarantinedCalls.push('autopilot'); throw new Error('must not start new work'); } },
  advanceIteration: async (state) => { quarantinedCalls.push('iteration'); state.markedNeedsHuman = true; return { state, action: 'needs_human', changed: true }; },
  iteration: {},
  reconcileWorkflowState: (state) => { quarantinedCalls.push('reconcile'); return { state, changed: false }; },
});
const quarantined = await quarantinedService.advance({ state: {
  agent: { runId: 'codex_ORPHAN', status: 'cancel_requested', resourceRelease: { confirmed: false, status: 'unconfirmed', quarantined: true } },
} });
assert.deepEqual(quarantinedCalls, ['iteration', 'reconcile']);
assert.equal(quarantined.actions.iteration, 'needs_human');
assert.equal(quarantined.state.markedNeedsHuman, true);

const start = Date.parse('2026-09-23T07:10:03.094Z');
let nowMs = start + 719_000;
const effectCalls = [];
const realService = createRuntimeAdvanceService({
  autopilot: { advance: async () => { throw new Error('must not dispatch or adopt while paused/stopped'); } },
  advanceIteration, iteration: { now: () => nowMs },
  detectGuard: (state) => detectLoopGuard(state, { nowMs }),
  reconcileWorkflowState: reconcileResourceRelease,
  releaseResources: async (state, { reason }) => {
    effectCalls.push(reason);
    state.agent.status = 'cancel_requested';
    state.agent.resourceRelease = { confirmed: false, status: 'pending' };
    state.workflowRecovery = { resourceRelease: { confirmed: false, status: 'pending',
      resources: [{ kind: 'agent', id: state.agent.runId, confirmed: false, status: 'pending' }] } };
  },
});
const stoppedState = () => ({
  activeMissionId: 'MIS', missionPaused: true, stage: 'diagnosis',
  missions: [{ id: 'MIS', status: 'stopped' }],
  missionBudgetMs: 720_000, missionBudgetStartedAt: new Date(start).toISOString(),
  iterationStats: { loopStatus: 'stopped', loopStatusReason: 'stopped_by_tester', stoppedAt: new Date(nowMs).toISOString() },
  agent: { runId: 'run-stop', missionId: 'MIS', status: 'running', resourceRelease: { confirmed: false, status: 'active' } },
});
for (const budgetKind of ['total', 'round', 'invalid-round']) {
  nowMs = start + 719_000;
  const state = stoppedState();
  if (budgetKind !== 'total') {
    state.missionBudgetMs = 3_600_000;
    ensureRoundBudgetStarted(state, { nowMs: start });
    if (budgetKind === 'invalid-round') state.iterationStats.roundBudget.deadlineAt = 'invalid';
  }
  assert.equal(realService.canStartNewWork(state), false);
  // Even if a stale pause flag is cleared, stopped is still a no-new-work barrier.
  assert.equal(realService.canStartNewWork({ ...state, missionPaused: false }), false);
  const first = await realService.advance({ state });
  assert.equal(first.actions.iteration, 'resource_release_pending');
  assert.equal(first.changed, true);
  const pending = structuredClone(state);
  nowMs = start + 901_000;
  const stillPending = await realService.advance({ state });
  assert.equal(stillPending.changed, false);
  assert.deepEqual(state, pending);
  assert.equal(evaluateMissionStopReceipt({ missionId: 'MIS', receipt: { state } }).confirmed, false);
  state.agent.resourceRelease = { confirmed: false, status: 'unconfirmed', quarantined: true };
  state.workflowRecovery.resourceRelease.resources[0] = { ...state.workflowRecovery.resourceRelease.resources[0], ...state.agent.resourceRelease };
  reconcileResourceRelease(state);
  const quarantinedSnapshot = structuredClone(state);
  const blocked = await realService.advance({ state });
  assert.equal(blocked.actions.iteration, 'needs_human');
  assert.deepEqual(state, quarantinedSnapshot);
  assert.ok(resourceReleaseBarrier(state));
  assert.equal(state.iterationStats.loopStatus, 'stopped');
  // A later real owner projection releases resources; the elapsed budget must
  // neither overwrite stopped nor issue another cancellation or produce work.
  state.agent.status = 'cancelled';
  state.agent.resourceRelease = { confirmed: true, status: 'confirmed', quarantined: false, blocked: false };
  reconcileResourceRelease(state);
  const released = structuredClone(state);
  for (let tick = 0; tick < 3; tick += 1) {
    const final = await realService.advance({ state });
    assert.equal(final.actions.iteration, 'stopped');
    assert.equal(final.changed, false);
    assert.deepEqual(state, released);
    const receipt = evaluateMissionStopReceipt({ missionId: 'MIS', receipt: final });
    assert.equal(receipt.confirmed, true, JSON.stringify(receipt.reasons));
  }
}
assert.deepEqual(effectCalls, ['mission_stop', 'mission_stop', 'mission_stop']);
// Ordinary pause is not a stop: it must still release active work on expiry.
for (const budgetKind of ['total', 'round']) {
  const state = stoppedState();
  state.iterationStats.loopStatus = 'paused';
  state.iterationStats.loopStatusReason = 'user_pause';
  state.missions[0].status = 'paused';
  if (budgetKind === 'round') {
    state.missionBudgetMs = 3_600_000;
    ensureRoundBudgetStarted(state, { nowMs: start });
  }
  const first = await realService.advance({ state });
  assert.equal(first.actions.iteration, 'resource_release_pending');
  assert.equal(effectCalls.at(-1), budgetKind === 'round' ? 'round_budget' : 'total_budget');
  state.agent.status = 'cancelled';
  state.agent.resourceRelease = { confirmed: true, status: 'confirmed' };
  reconcileResourceRelease(state);
  const final = await realService.advance({ state });
  assert.equal(final.state.iterationStats.loopStatus, 'needs_human');
  assert.equal(final.state.iterationStats.loopStatusReason, budgetKind === 'round' ? 'round_budget' : 'total_budget');
}
console.log('[runtime-advance-service] ordered progression contract passed');

// Actual automatic round + retrieval + lifecycle persistence, injected repository
// read and Provider ports. No model or hardware process is used.
for (const entry of ['autopilot', 'iteration']) {
  const owner = { id: 'mission-read', projectId: 'project-read', operator: 'add', hardware: ['nvidia-gpu'] };
  let stored = { activeMissionId: owner.id, missions: [owner], missionPaused: false,
    missionBudgetMs: 1200000, missionBudgetStartedAt: new Date(start).toISOString(),
    agent: { status: 'idle' }, iterationStats: { round: 0 }, benchmark: { status: 'idle' } };
  let broken = true, readCount = 0, effects = 0, saves = 0;
  const roundExperience = createRoundExperienceService({ timers: { setTimeout, clearTimeout }, nowMs: () => start + 1000,
    resolveAccess: () => ({ projectId: owner.projectId, allowedProjectIds: [] }), verifyObservationEvidence: async () => ({ verified: false }),
    experienceService: { recordObservation: async () => assert.fail('no observation'), retrieve: async query => {
      readCount++;
      if (broken) throw Object.assign(new Error('broken store'), { code: 'EXPERIENCE_STORE_CORRUPT' });
      return retrieveExperienceContext(emptyExperienceStore(), query, { now: new Date(start + 1000).toISOString() });
    } } });
  const agentRound = createAgentRoundService({ roundExperience, nowMs: () => start + 1000,
    resetMissionRunState: () => {}, resetMissionWorkspace: () => assert.fail('no workspace reset'),
    createWorkspaceCheckpoint: () => assert.fail('no checkpoint'), startAgentRun: () => assert.fail('no fallback'),
    isManagedWorkspaceRuntimeMode: () => false,
    appendRuntimeEvent: (state, type, payload) => { (state.events ||= []).push({ type, payload }); },
    agentRuntime: { startRun: async ({ state }) => { effects++; state.agent = { status: 'running', runId: 'fixture-retry' }; return { handled: true, state }; } },
  });
  const round = async state => ({ state: await agentRound.startRound({ state, mission: owner, goal: 'add', runtimeMode: 'test-provider' }), action: 'resumed_agent' });
  const advance = createRuntimeAdvanceService({ detectGuard: () => null,
    autopilot: { advance: entry === 'autopilot' ? round : async state => ({ state, action: 'none' }) },
    advanceIteration: entry === 'iteration' ? round : async state => ({ state, action: 'none' }), iteration: {},
    reconcileWorkflowState: state => ({ state, changed: false }) });
  const lifecycle = createRuntimeLifecycleService({ describeRuntime: async () => ({ mode: 'test-provider' }),
    readState: async () => structuredClone(stored), persistState: async state => { saves++; stored = structuredClone(state); return state; }, pipeline: advance });
  await lifecycle.advance();
  const reopened = await lifecycle.read();
  assert.equal(reopened.missionPaused, true);
  assert.equal(reopened.iterationStats.roundExperienceStatus.error.code, 'EXPERIENCE_STORE_CORRUPT');
  assert.equal(reopened.events[0].type, 'generation.experience_read_failed');
  assert.equal(effects, 0);
  assert.equal(saves, 1);
  await lifecycle.advance();
  assert.equal(readCount, 1, 'paused read failure cannot spin automatic retries');
  assert.equal(saves, 1);
  broken = false;
  stored.missionPaused = false; // Explicit user resume fixture.
  await lifecycle.advance();
  assert.equal(effects, 1);
  assert.deepEqual(stored.iterationStats.roundBudget, reopened.iterationStats.roundBudget);
  assert.equal(stored.missionBudgetStartedAt, reopened.missionBudgetStartedAt);
  const stale = createRuntimeAdvanceService({ detectGuard: () => null,
    autopilot: { advance: async () => { throw Object.assign(new Error('unknown effect'), { code: 'EXPERIENCE_STORE_CORRUPT' }); } },
    advanceIteration: () => assert.fail('must throw'), iteration: {}, reconcileWorkflowState: () => assert.fail('must throw') });
  const prior = structuredClone(reopened); prior.missionPaused = false;
  await assert.rejects(stale.advance({ state: prior }), /unknown effect/);
}
console.log('[runtime-advance-service] real automatic read failure commits, pauses, retries once and preserves clocks; stale errors propagate');

// Regression for the retained C500 run: a complete, resolved reference result
// waited on another Mission's device slot and expired without being counted.
// These fixtures use the real budget/accounting policies, not a timing verdict.
{
  const began = Date.parse('2026-10-14T00:39:19.800Z');
  let now = Date.parse('2026-10-14T00:51:36.952Z');
  const effects = [];
  const forbidden = () => assert.fail('resolved-round settlement entered a new effect');
  const service = createRuntimeAdvanceService({
    autopilot: { advance: forbidden }, advanceIteration, iteration: { now: () => now },
    detectGuard: state => detectLoopGuard(state, { nowMs: now }),
    reconcileWorkflowState: state => { effects.push('reconcile'); return { state, changed: false }; },
  });
  const make = (round = 0) => {
    const state = { activeMissionId: 'settle-owner', missionPaused: false, stage: 'evidence',
      missions: [{ id: 'settle-owner', status: 'running', executionMode: 'iterate',
        testScenario: { iterationPolicy: { performanceRounds: 3, maxGenerationAttempts: 3, maxCorrectnessAttempts: 3 } } }],
      missionBudgetMs: 2400000, missionBudgetStartedAt: new Date(began).toISOString(),
      agent: { status: 'completed', runId: 'released-evidence-run', resourceRelease: { confirmed: true } },
      baseline: { status: 'complete' }, researchAgent: { status: 'idle' },
      benchmark: { status: 'complete', testTaskId: 'released-test', experienceCollectionPending: true,
        resourceRelease: { confirmed: true }, result: { benchmark: ['primary', 'small', 'boundary'].map(profile => ({ profile, correctness: { passed: true } })) } },
      decisionReview: { status: 'resolved', recommendation: 'reference', resolution: { outcome: 'reference', source: 'accept_gate' } },
      iterationStats: { round, performanceRounds: round, loopStatus: 'running' }, runtimeEvents: [], auditEvents: [], runHistory: [],
    };
    ensureRoundBudgetStarted(state, { nowMs: began });
    return state;
  };
  const state = make(); const originalBudget = structuredClone(state.iterationStats.roundBudget);
  const cpuOnly = make();
  assert.equal(service.closeResolvedRoundBudget({ state: cpuOnly }).changed, true);
  assert.equal(cpuOnly.iterationStats.roundBudget.status, 'completed');
  assert.equal(cpuOnly.iterationStats.round, 0);
  assert.deepEqual(effects, [], 'clock observation cannot invoke reconciliation or execution');
  const verdict = structuredClone(state.decisionReview); const testEvidence = structuredClone(state.benchmark);
  const result = await service.advance({ state, allowNewWork: false });
  assert.equal(result.actions.iteration, 'round_budget_completed'); assert.equal(result.changed, true);
  assert.equal(state.iterationStats.round, 0); assert.equal(state.iterationStats.performanceRounds, 0);
  assert.equal(state.iterationStats.lastCountedRunId, undefined);
  assert.equal(state.iterationStats.roundBudget.status, 'completed');
  for (const key of ['roundId', 'roundNumber', 'startedAt', 'deadlineAt', 'budgetMs']) assert.equal(state.iterationStats.roundBudget[key], originalBudget[key]);
  assert.deepEqual(state.decisionReview, verdict); assert.deepEqual(state.benchmark, testEvidence);
  assert.deepEqual(effects, []);
  const counted = structuredClone(state);
  now = began + 901000;
  assert.equal(detectLoopGuard(state, { nowMs: now }), null, 'a settled round cannot later time out while the device is busy');
  const again = await service.advance({ state, allowNewWork: false });
  assert.equal(again.changed, false); assert.deepEqual(state, counted, 'repeat ticks cannot count or renew a round');
  assert.equal(state.missionBudgetStartedAt, new Date(began).toISOString());
  now = began + 737152;
  // The last round must not reach fixed_rounds_complete until the normal
  // collection/maintenance phase has run. Use the real loop accounting below.
  const finalRound = make(2);
  await service.advance({ state: finalRound, allowNewWork: false });
  assert.equal(finalRound.iterationStats.roundBudget.status, 'completed');
  assert.equal(finalRound.iterationStats.performanceRounds, 2);
  assert.equal(detectLoopGuard(finalRound, { nowMs: now }), null);
  assert.equal(finalRound.benchmark.experienceCollectionPending, true);
  const order = [];
  const normal = createRuntimeAdvanceService({
    autopilot: { advance: async state => { order.push('automatic'); return { state, action: 'none' }; } },
    advanceIteration, iteration: { now: () => now }, detectGuard: state => detectLoopGuard(state, { nowMs: now }),
    reconcileWorkflowState: state => ({ state, changed: false }),
  });
  const releasedPipeline = createRuntimeStatePipelineService({
    maintenance: { advance: ({ state }) => { order.push('maintenance'); return { state, changed: false }; } },
    processTests: async () => { order.push('queue'); }, canUseTestResources: async () => true,
    benchmarkProjection: { project: async ({ state }) => { order.push('collection');
      assert.equal(state.iterationStats.performanceRounds, 2); assert.equal(state.benchmark.experienceCollectionPending, true);
      state.benchmark.experienceCollectionPending = false; return { state, changed: true }; } },
    repositoryAdoption: { adopt: async ({ state }) => { order.push('adoption'); return { state, changed: false }; } },
    runtimeAdvance: normal,
  });
  await releasedPipeline.advance({ state: finalRound, runtime: { mode: 'CPU-fixture' }, projected: true });
  assert.deepEqual(order, ['maintenance', 'queue', 'collection', 'adoption', 'automatic']);
  assert.equal(finalRound.iterationStats.performanceRounds, 3); assert.equal(finalRound.iterationStats.round, 3);
  assert.equal(finalRound.benchmark.experienceCollectionPending, false);
  assert.equal(detectLoopGuard(finalRound, { nowMs: now }), 'fixed_rounds_complete');
  for (const mutate of [
    s => { s.decisionReview.status = 'auto_ready'; },
    s => { s.benchmark.status = 'running'; },
    s => { s.benchmark.result.benchmark[1].correctness.passed = false; },
    s => { s.agent.status = 'running'; },
    s => { s.agent.resourceRelease = { confirmed: false, status: 'pending' }; },
    s => { s.researchAgent = { runId: 'active-research', status: 'running' }; },
    s => { s.missionPaused = true; },
    s => { s.iterationStats.loopStatus = 'stopped'; },
  ]) {
    const blocked = make(); mutate(blocked); const before = structuredClone(blocked);
    assert.equal(service.closeResolvedRoundBudget({ state: blocked }).changed, false);
    assert.deepEqual(blocked, before, 'pure observation must retain every control and release barrier');
    const outcome = await service.advance({ state: blocked, allowNewWork: false });
    assert.equal(outcome.changed, false); assert.deepEqual(blocked, before);
  }
  for (const mutate of [
    s => { s.iterationStats.pendingValidation = { status: 'pending' }; },
    s => { s.workflowRecovery = { resourceRelease: { confirmed: false, status: 'pending', resources: [] } }; },
  ]) {
    const blocked = make(); mutate(blocked); const before = structuredClone(blocked);
    assert.equal(service.closeResolvedRoundBudget({ state: blocked }).changed, false);
    assert.deepEqual(blocked, before, 'pure observation leaves pending validation and unknown release untouched');
  }
  const disabled = make(); const beforeDisabled = structuredClone(disabled);
  const previousDisabled = process.env.NO_AUTO_LOOP;
  try { process.env.NO_AUTO_LOOP = '1'; assert.equal(service.closeResolvedRoundBudget({ state: disabled }).changed, false); await service.advance({ state: disabled, allowNewWork: false }); }
  finally { if (previousDisabled === undefined) delete process.env.NO_AUTO_LOOP; else process.env.NO_AUTO_LOOP = previousDisabled; }
  assert.deepEqual(disabled, beforeDisabled);
  const expired = make(); now = began + 900000;
  const beforeExpired = structuredClone(expired);
  assert.equal(service.closeResolvedRoundBudget({ state: expired }).changed, false);
  assert.deepEqual(expired, beforeExpired, 'observation at the original deadline cannot backdate success');
  await service.advance({ state: expired, allowNewWork: false });
  assert.equal(expired.iterationStats.round, 0); assert.equal(expired.iterationStats.roundBudget.status, 'expired');
  assert.equal(expired.iterationStats.loopStatusReason, 'round_budget', 'late projection cannot reopen an expired clock');
}
console.log('[runtime-advance-service] resolved test clocks close under foreign queue occupancy; final accounting waits for collection');

// Real terminal collection must not allocate a new clock when a released round
// waited beyond its old deadline. Only the original iteration start admits R2.
for (const postCollectionSlotAvailable of [false, true]) {
  const began = Date.parse('2026-10-14T12:00:00Z');
  let clock = began + 700000, queueAvailable = false, providerStarts = 0;
  const owner = { id: 'terminal-real-owner', projectId: 'terminal-project', operator: 'reduce_sum',
    hardware: ['nvidia-gpu'], status: 'running', executionMode: 'iterate',
    testScenario: { iterationPolicy: { performanceRounds: 3, maxGenerationAttempts: 3, maxCorrectnessAttempts: 3 } } };
  // Original synthetic task contract also supplies the next round's frozen lookup scope.
  owner.testMatrix = normalizeMissionTestMatrix({ correctness: { tensors: {
    inputs: [{ name: 'x', dtype: 'float32', shape: ['N'] }], outputs: [{ name: 'out', dtype: 'float32', shape: [] }],
  } }, benchmark: { shapes: ['primary', 'small', 'boundary'].map(name => ({ name, dims: { N: 1 }, inputShapes: { x: [1] } })) } });
  owner.semanticSnapshot = freezeSemanticSnapshot(createSemanticSnapshot({ mission: owner }), { now: new Date(began).toISOString() });
  const evidence = { missionId: owner.id, candidateId: 'terminal-candidate', runId: 'terminal-test-run',
    patchDigest: 'a'.repeat(64), packageDigest: 'b'.repeat(64), environmentDigest: 'c'.repeat(64),
    acceptanceDigest: 'd'.repeat(64), hardware: 'nvidia-gpu', executionMode: 'gpu', liveHardware: true, outcome: 'passed', operation: 'correctness' };
  const state = { activeMissionId: owner.id, missions: [owner], missionPaused: false, stage: 'evidence',
    missionBudgetMs: 2400000, missionBudgetStartedAt: new Date(began).toISOString(),
    agent: { status: 'completed', runId: 'terminal-generation-run', resourceRelease: { confirmed: true } },
    researchAgent: { status: 'idle' }, baseline: { status: 'complete' },
    benchmark: { status: 'complete', testTaskId: 'terminal-test', experienceCollectionPending: true,
      resourceRelease: { confirmed: true }, result: { experienceEvidence: evidence,
        benchmark: ['primary', 'small', 'boundary'].map(profile => ({ profile, correctness: { passed: true } })) } },
    decisionReview: { status: 'resolved', recommendation: 'reference', resolution: { outcome: 'reference', source: 'accept_gate' } },
    iterationStats: { round: 0, performanceRounds: 0, loopStatus: 'running' }, runtimeEvents: [], auditEvents: [], runHistory: [] };
  ensureRoundBudgetStarted(state, { nowMs: began });
  const activeClock = structuredClone(state.iterationStats.roundBudget), effects = [];
  let store = emptyExperienceStore(), serial = 0;
  const experienceApi = createExperienceService({ now: () => new Date(clock).toISOString(), createId: () => `terminal-experience-${++serial}`,
    repository: { read: async () => structuredClone(store), transact: async operation => {
      const draft = structuredClone(store), output = operation(draft);
      if (output.changed) { draft.revision++; store = draft; }
      return structuredClone(output.result);
    } } });
  const roundExperience = createRoundExperienceService({ experienceService: experienceApi, timers: { setTimeout, clearTimeout },
    nowMs: () => clock, preflightTimeoutMs: 100, timeoutMs: 100,
    resolveAccess: ({ mission }) => ({ projectId: mission.projectId, allowedProjectIds: [] }),
    prepareObservationEvidence: async ({ state: current, mission, observation, signal, deadline }) => {
      assert.equal(queueAvailable, true, 'terminal preflight cannot use a foreign device slot');
      assert.equal(mission.id, owner.id); assert.deepEqual(observation, evidence);
      assert.equal(signal.aborted, false); assert.equal(Date.parse(deadline), clock + 100);
      effects.push(`preflight:${current.iterationStats.roundBudget.roundId}`);
    },
    verifyObservationEvidence: async ({ observation, signal }) => {
      assert.equal(signal.aborted, false); assert.deepEqual(observation.evidence, evidence);
      effects.push('verify'); return { verified: true, evidence: observation.evidence, summary: 'Bound CPU verifier fixture.',
        scopeSource: { evidence: structuredClone(observation.evidence), packageDigest: `sha256:${observation.evidence.packageDigest}`,
          acceptance: { digest: `sha256:${observation.evidence.acceptanceDigest}`, semanticDigest: owner.semanticSnapshot.digest,
            testSpecDigest: contentDigest(canonicalJson(owner.semanticSnapshot.testSpec)) },
          testSpec: structuredClone(owner.semanticSnapshot.testSpec) } };
    } });
  const projection = createBenchmarkProjectionService({
    preflightExperience: roundExperience.preflightCollection, collectExperience: roundExperience.collect,
    operatorTestQueue: { get: async () => assert.fail('already terminal result cannot rerun queue work') },
  });
  const agentRound = createAgentRoundService({ roundExperience, nowMs: () => clock,
    assertTargetReady: async () => { effects.push('agent-target-admission'); },
    resetMissionRunState: () => {}, resetMissionWorkspace: () => assert.fail('no fixture workspace reset'),
    createWorkspaceCheckpoint: () => assert.fail('no managed checkpoint'), startAgentRun: () => assert.fail('no fallback Provider'),
    appendRuntimeEvent: () => {}, isManagedWorkspaceRuntimeMode: () => false,
    agentRuntime: { startRun: async ({ state: current, roundId, experienceContext }) => {
      assert.equal(roundId, `${owner.id}:round:2`); assert.equal(experienceContext.roundId, roundId);
      assert.equal(current.iterationStats.round, 1); assert.equal(current.iterationStats.performanceRounds, 1);
      assert.equal(experienceContext.items.length, 1, 'the real recorded observation is retrieved for the new round');
      providerStarts++; effects.push('provider'); current.agent = { status: 'running', runId: 'next-round-fixture' };
      return { handled: true, state: current };
    } } });
  const advance = createRuntimeAdvanceService({
    autopilot: { advance: async current => ({ state: current, action: 'none' }) }, advanceIteration,
    iteration: { now: () => clock, assertTargetReady: async () => { effects.push('iteration-target-admission'); },
      startMainRound: input => agentRound.startRound({ ...input, mission: owner, runtimeMode: 'CPU-provider-fixture' }) },
    detectGuard: current => detectLoopGuard(current, { nowMs: clock }), reconcileWorkflowState: current => ({ state: current, changed: false }) });
  const pipeline = createRuntimeStatePipelineService({
    maintenance: { advance: ({ state: current }) => ({ state: current, changed: false }) }, processTests: async () => {},
    benchmarkProjection: projection, canUseTestResources: async () => queueAvailable,
    repositoryAdoption: { adopt: async ({ state: current }) => ({ state: current, changed: false }) }, runtimeAdvance: advance,
  });
  const busy = await pipeline.advance({ state, runtime: { mode: 'CPU-provider-fixture' }, projected: true });
  assert.equal(busy.state.iterationStats.roundBudget.status, 'completed');
  for (const key of ['roundId', 'roundNumber', 'startedAt', 'deadlineAt', 'budgetMs']) assert.equal(state.iterationStats.roundBudget[key], activeClock[key]);
  const completedClock = structuredClone(state.iterationStats.roundBudget);
  assert.deepEqual(effects, []); assert.equal(store.records.length, 0); assert.equal(providerStarts, 0);
  assert.equal(state.iterationStats.round, 0); assert.equal(state.benchmark.experienceCollectionPending, true);
  clock = began + 901000;
  await pipeline.advance({ state, runtime: { mode: 'CPU-provider-fixture' }, projected: true });
  assert.deepEqual(state.iterationStats.roundBudget, completedClock); assert.equal(state.iterationStats.round, 0);
  queueAvailable = true;
  await pipeline.advance({ state, runtime: { mode: 'CPU-provider-fixture' }, projected: true });
  assert.deepEqual(effects, [`preflight:${owner.id}:round:1`, 'verify']);
  assert.equal(state.iterationStats.experienceCollection.status, 'recorded'); assert.equal(store.records.length, 1);
  assert.equal(store.records[0].verification.publishable, false);
  assert.equal(state.benchmark.experienceCollectionPending, false);
  assert.equal(state.iterationStats.round, 1); assert.equal(state.iterationStats.performanceRounds, 1);
  assert.equal(state.iterationStats.lastCountedRunId, 'terminal-generation-run');
  assert.deepEqual(state.iterationStats.roundBudget, completedClock, 'preflight, collection and accounting preserve the entire completed clock');
  assert.equal(providerStarts, 0, 'collection/counting cannot launch the next Agent');
  const collectedUncounted = structuredClone(state); collectedUncounted.iterationStats.round = 0;
  collectedUncounted.iterationStats.performanceRounds = 0; collectedUncounted.iterationStats.lastCountedRunId = null;
  const effectCount = effects.length;
  assert.equal((await advance.advance({state:collectedUncounted,allowNewWork:false})).actions.iteration, 'round_counted');
  assert.equal(collectedUncounted.iterationStats.round, 1); assert.equal(effects.length, effectCount, 'busy accounting runs no device/provider effects');
  clock += 1000;
  queueAvailable = postCollectionSlotAvailable; // Idle and held slots reuse collected CPU preparation.
  await pipeline.advance({ state, runtime: { mode: 'CPU-provider-fixture' }, projected: true });
  assert.equal(providerStarts, 1); assert.equal(store.records.length, 1, 'Agent startup collection is idempotent');
  assert.equal(state.iterationStats.round, 1); assert.equal(state.iterationStats.performanceRounds, 1);
  assert.equal(state.iterationStats.roundBudget.roundId, `${owner.id}:round:2`);
  assert.equal(state.iterationStats.roundBudget.startedAt, new Date(clock).toISOString());
  assert.equal(state.iterationStats.roundBudget.deadlineAt, new Date(clock + 900000).toISOString());
  assert.equal(state.iterationStats.roundBudget.status, 'active');
  assert.equal(state.missionBudgetStartedAt, new Date(began).toISOString());
  assert.equal(state.missionBudgetMs, 2400000);
  assert.equal(effects.filter(effect => effect === 'iteration-target-admission').length, 0, 'collected CPU generation cannot requalify either idle or busy device');
  assert.equal(effects.filter(effect => effect === 'agent-target-admission').length, 0);
  assert.deepEqual(effects, [`preflight:${owner.id}:round:1`, 'verify', 'provider'], 'new generation does not repeat old hardware collection');
}
console.log('[runtime-advance-service] real terminal experience collection preserves completed clock, counts once and admits only the next round clock');

// Late observation is not late completion. Only strict, already qualified live
// evidence may close the original active clock; these are synthetic CPU objects.
{
  const { semanticTestSpecDigest } = await import('../client-runtime/semantic-snapshot.mjs');
  const began = Date.parse('2026-10-15T12:00:00Z'); let now = began + 901000;
  const digest = letter => `sha256:${letter.repeat(64)}`;
  const testSpec = { schemaVersion: 'operator-studio.test-spec/v1', benchmark: { warmup: 50 } };
  const make = () => {
    const mission = { id: 'late-owner', projectId: 'late-project', executionMode: 'iterate',
      semanticSnapshot: { digest: digest('a'), implementation: { entry: 'kernel.py' }, testSpec } };
    const binding = { missionId: mission.id, candidateId: 'candidate', candidateDigest: digest('b'),
      sourceRunId: 'generation', taskId: 'backend-task', runId: 'test-run', semanticDigest: digest('a') };
    const sourceObservation = { status: 'observed', authority: 'workspace_source_observation',
      binding: { ...binding, projectId: mission.projectId }, files: [{ path: 'kernel.py', sourceDigest: digest('c') }] };
    const state = { activeMissionId: mission.id, missions: [mission], stage: 'evidence', missionPaused: false,
      missionBudgetMs: 2400000, missionBudgetStartedAt: new Date(began).toISOString(),
      agent: { status: 'completed', runId: 'generation', roundId: 'late-owner:round:1', resourceRelease: { confirmed: true } },
      researchAgent: { status: 'idle' }, baseline: { status: 'complete' },
      candidateEvaluations: [{ id: 'candidate', patchDigest: digest('b'), sourceRunId: 'generation', sourceObservation }],
      benchmark: { status: 'complete', completedAt: new Date(began + 896216).toISOString(),
        testTaskId: 'queue-task', remoteTaskId: 'backend-task', runId: 'test-run', experienceCollectionPending: true,
        resourceRelease: { confirmed: true }, candidate: { id: 'candidate', digest: digest('b'), sourceRunId: 'generation' },
        semanticBinding: { semanticDigest: digest('a'), testSpecDigest: semanticTestSpecDigest(testSpec), oracleDigest: digest('d') },
        result: { status: 'completed', benchmark: [{ correctness: { passed: true } }],
          measurementBinding: { binding: { ...binding }, candidateSourceDigest: digest('c'), oracleDigest: digest('d') } } },
      decisionReview: { status: 'resolved', recommendation: 'reference', resolution: { outcome: 'reference' }, gate: {
        decision: { binding, execution: { kind: 'live', liveHardware: true }, correctness: { passed: true }, benchmark: { valid: true } } } },
      iterationStats: { round: 0, performanceRounds: 0, loopStatus: 'running' }, runtimeEvents: [], auditEvents: [], runHistory: [] };
    ensureRoundBudgetStarted(state, { nowMs: began }); return state;
  };
  const forbidden = () => assert.fail('late closure invoked an execution effect');
  const runtime = createRuntimeAdvanceService({ autopilot: { advance: forbidden }, advanceIteration, iteration: { now: () => now },
    detectGuard: state => detectLoopGuard(state, { nowMs: now }), reconcileWorkflowState: state => ({ state, changed: false }) });
  const state = make(); const original = structuredClone(state.iterationStats.roundBudget);
  assert.equal(runtime.closeResolvedRoundBudget({ state }).changed, true);
  const closed = state.iterationStats.roundBudget;
  for (const key of ['roundId','roundNumber','startedAt','deadlineAt','budgetMs']) assert.equal(closed[key], original[key]);
  assert.equal(closed.completedAt, state.benchmark.completedAt);
  assert.equal(closed.observedAt, new Date(now).toISOString()); assert.equal(closed.observationDelayMs, 4784);
  assert.equal(closed.completionBinding.queueTaskId, 'queue-task'); assert.equal(closed.completionBinding.taskId, 'backend-task');
  assert.equal(state.iterationStats.round, 0); assert.equal(state.benchmark.experienceCollectionPending, true);
  const closedSnapshot = structuredClone(state); assert.equal(runtime.closeResolvedRoundBudget({ state }).changed, false); assert.deepEqual(state, closedSnapshot);
  for (const corrupt of [
    s => { s.benchmark.completedAt = new Date(began + 900000).toISOString(); },
    s => { s.benchmark.completedAt = new Date(began + 900001).toISOString(); },
    s => { s.benchmark.completedAt = null; },
    s => { s.benchmark.completedAt = new Date(began - 1).toISOString(); },
    s => { s.iterationStats.roundBudget.status = 'expired'; },
    s => { s.iterationStats.loopStatus = 'stopped'; },
    s => { s.missionPaused = true; },
    s => { s.agent.roundId = 'foreign:round:1'; },
    s => { s.benchmark.resourceRelease.confirmed = false; },
    s => { s.agent.resourceRelease.confirmed = false; },
    s => { s.researchAgent = { status: 'running', runId: 'other' }; },
    s => { s.decisionReview.gate.decision.execution.liveHardware = false; },
    s => { s.decisionReview.gate.decision.benchmark.valid = false; },
    s => { s.decisionReview.gate.decision.binding.missionId = 'foreign'; },
    s => { s.benchmark.result.measurementBinding.binding.sourceRunId = 'foreign'; },
    s => { s.benchmark.result.measurementBinding.binding.taskId = 'foreign'; },
    s => { s.benchmark.remoteTaskId = 'foreign'; },
    s => { s.candidateEvaluations[0].patchDigest = digest('f'); },
    s => { s.candidateEvaluations[0].sourceObservation.files[0].sourceDigest = digest('f'); },
    s => { s.benchmark.semanticBinding.testSpecDigest = digest('f'); },
    s => { s.missions[0].semanticSnapshot.digest = digest('f'); },
    s => { s.benchmark.result.measurementBinding.oracleDigest = digest('f'); },
  ]) {
    const invalid = make(); corrupt(invalid); const before = structuredClone(invalid);
    assert.equal(runtime.closeResolvedRoundBudget({ state: invalid }).changed, false); assert.deepEqual(invalid, before);
  }
  assert.equal((await runtime.advance({ state: make(), allowNewWork: false })).actions.iteration, 'round_budget_completed');
  const eligible = make(); eligible.decisionReview.status = 'auto_ready'; eligible.decisionReview.requiresApproval = false;
  eligible.decisionReview.resolution = null; eligible.decisionReview.gate.passed = true; eligible.decisionReview.gate.result = 'eligible';
  eligible.decisionReview.gate.decision.adoption = {status:'allowed'};
  eligible.agent.status = 'awaiting_action'; eligible.agent.currentAction = {type:'adoption.decision',approvalRequired:false};
  const originalDecision = structuredClone(eligible.decisionReview);
  assert.equal(runtime.closeResolvedRoundBudget({ state: eligible }).changed, true);
  assert.deepEqual(eligible.decisionReview, originalDecision, 'clock closure is not policy adoption or a review verdict');
  assert.equal(eligible.iterationStats.round, 0);
  for (const change of [s => { s.decisionReview.requiresApproval = true; }, s => { s.decisionReview.gate.passed = false; },
    s => { s.decisionReview.gate.result = 'reference'; }, s => { s.decisionReview.gate.decision = null; },
    s => { s.decisionReview.gate.decision.adoption.status = 'blocked'; },
    s => { s.researchAgent = {runId:'other',status:'running'}; }, s => { s.baseline.materializer = {runId:'other',status:'running'}; },
    s => { s.agent.currentAction.type = 'test.plan'; }, s => { s.agent.currentAction.approvalRequired = true; },
    s => { s.benchmark.result.measurementBinding.binding.taskId = 'foreign'; }]) {
    const bad = structuredClone(eligible); bad.iterationStats.roundBudget = structuredClone(original); change(bad);
    const before = structuredClone(bad); assert.equal(runtime.closeResolvedRoundBudget({ state: bad }).changed, false); assert.deepEqual(bad, before);
  }
  const nextRound = make(); nextRound.agent.roundId = 'late-owner:round:0'; now = began + 1000;
  assert.equal(runtime.closeResolvedRoundBudget({ state: nextRound }).changed, false, 'prior evidence cannot close a new active clock');
}
console.log('[runtime-advance-service] strictly bound on-time live result may close an active clock after observation delay; late/missing/foreign/expired/stopped inputs stay closed to admission');

// Real iteration boundary rejects a next provider cycle before allocating its clock.
{
  const now=Date.parse('2026-10-16T02:21:33.109Z');
  const mission={id:'budget-stop-mission',projectId:'p',goal:'continue bounded optimization',executionMode:'iterate'};
  const clock={roundId:`${mission.id}:round:3`,roundNumber:3,status:'completed',budgetMs:900000,
    startedAt:new Date(now-700000).toISOString(),deadlineAt:new Date(now+200000).toISOString(),completedAt:new Date(now-1000).toISOString()};
  const state={activeMissionId:mission.id,missions:[mission],missionPaused:false,stage:'evidence',
    missionBudgetMs:2400000,missionBudgetStartedAt:new Date(now-2400000+6064).toISOString(),
    agent:{runId:'previous-generation',status:'completed',resourceRelease:{confirmed:true}},researchAgent:{status:'idle'},
    baseline:{status:'complete'},benchmark:{status:'complete',resourceRelease:{confirmed:true},
      result:{benchmark:[{value:10,unit:'us',correctness:{passed:true}}]}},
    decisionReview:{status:'resolved',recommendation:'reject',resolution:{outcome:'reject'}},
    iterationStats:{round:3,lastCountedRunId:'previous-generation',loopStatus:'running',roundBudget:clock},
    currentBest:{candidateId:'retained-best',candidateDigest:'retained-digest'},runHistory:[],runtimeEvents:[],auditEvents:[]};
  const before=structuredClone(state);let providerStarts=0,targetCalls=0;
  const service=createRuntimeAdvanceService({autopilot:{advance:async s=>({state:s,action:'none'})},advanceIteration,
    iteration:{now:()=>now,runtimeMode:'claude-code',assertTargetReady:async()=>{targetCalls++;},
      startMainRound:async({state:s})=>{providerStarts++;return s;}},
    detectGuard:s=>detectLoopGuard(s,{nowMs:now}),reconcileWorkflowState:s=>({state:s,changed:false})});
  const stopped=await service.advance({state});
  assert.equal(stopped.actions.iteration,'generation_start_budget_insufficient');
  assert.equal(providerStarts,0);assert.equal(targetCalls,0);
  assert.deepEqual(state.iterationStats.roundBudget,before.iterationStats.roundBudget);
  assert.equal(state.iterationStats.round,3);assert.deepEqual(state.currentBest,before.currentBest);
  assert.equal(state.stage,'evidence');assert.equal(state.missionPaused,true);assert.equal(state.iterationStats.loopStatus,'needs_human');
  assert.equal(state.iterationStats.generationStartBudget.availableMs,6064);
  const frozen=JSON.stringify(state);
  assert.equal((await service.advance({state})).changed,false);assert.equal(JSON.stringify(state),frozen);
  assert.equal(state.runtimeEvents.filter(event=>event.type==='generation.start_budget_insufficient').length,1);
}
console.log('[runtime-advance-service] insufficient cycle budget pauses once without new round/provider or publication and preserves best');

// The shared scheduling predicate never broadens initial baseline, evidence,
// resource or budget admission. Its read-only answer cannot allocate a clock.
{
  const forbidden = () => assert.fail('a pure CPU eligibility check invoked an effect');
  const service = createRuntimeAdvanceService({ autopilot: { advance: forbidden },
    advanceIteration: forbidden, iteration: {}, detectGuard: state => state.fixtureGuard || null,
    reconcileWorkflowState: forbidden });
  const ready = { stage: 'evidence', missionPaused: false,
    agent: { status: 'completed', runId: 'prior', resourceRelease: { confirmed: true } },
    benchmark: { status: 'complete', testTaskId: 'prior-test', resourceRelease: { confirmed: true }, experienceCollectionPending: false },
    decisionReview: { status: 'resolved', recommendation: 'reference', resolution: { outcome: 'reference' } },
    iterationStats: { loopStatus: 'running', experienceCollection: { status: 'recorded' } } };
  const original = structuredClone(ready);
  assert.equal(service.canStartCpuGeneration(ready), true); assert.deepEqual(ready, original);
  for (const [reason, mutate] of [
    ['pending collection', s => { s.benchmark.experienceCollectionPending = true; }],
    ['failed collection', s => { s.iterationStats.experienceCollection.status = 'failed'; }],
    ['missing collection', s => { delete s.iterationStats.experienceCollection; }],
    ['unresolved adoption', s => { s.decisionReview.status = 'auto_ready'; }],
    ['active benchmark', s => { s.benchmark.status = 'running'; }],
    ['pause', s => { s.missionPaused = true; }],
    ['stop', s => { s.iterationStats.loopStatus = 'stopped'; }],
    ['validation', s => { s.iterationStats.pendingValidation = {}; }],
    ['total budget', s => { s.fixtureGuard = 'total_budget'; }],
    ['round budget', s => { s.fixtureGuard = 'round_budget'; }],
    ['retry limit', s => { s.fixtureGuard = 'max_rounds'; }],
    ['unknown release', s => { s.agent.resourceRelease = { confirmed: false, status: 'unconfirmed' }; }],
    ['active agent', s => { s.agent.status = 'running'; }],
    ['active research', s => { s.researchAgent = { runId: 'research', status: 'running' }; }],
    ['active materializer', s => { s.baseline = { materializer: { runId: 'materializer', status: 'running' } }; }],
    ['baseline first', s => { s.stage = 'candidate'; s.agent = { status: 'idle', runId: null };
      s.baseline = { status: 'complete' }; s.iterationStats.baselineFirstGeneration = true; }],
  ]) {
    const state = structuredClone(ready); mutate(state); const before = structuredClone(state);
    assert.equal(service.canStartCpuGeneration(state), false, reason); assert.deepEqual(state, before, reason + ' must remain read-only');
  }
  const prior = process.env.NO_AUTO_LOOP;
  try { process.env.NO_AUTO_LOOP = '1'; assert.equal(service.canStartCpuGeneration(ready), false); }
  finally { if (prior === undefined) delete process.env.NO_AUTO_LOOP; else process.env.NO_AUTO_LOOP = prior; }
}
console.log('[runtime-advance-service] pure collected CPU eligibility retains initial/evidence/pause/release/budget barriers');

{
  const { readFile } = await import('node:fs/promises');
  const { createRoundArtifactGuard } = await import('../client-runtime/application/round-artifact-guard.mjs');
  const { createAutopilotService } = await import('../client-runtime/application/autopilot-service.mjs');
  const f = JSON.parse(await readFile(new URL('./fixtures/initial-baseline-records.json', import.meta.url), 'utf8'))[0];
  let reads = 0, starts = 0;
  const g = createRoundArtifactGuard({ isStrictZeroSourceMission: () => false, nowMs: () => Date.parse(f.observedAt),
    readBaselineTask: async () => { reads++; return { ...f.task, resourceRelease: { confirmed: false } }; },
    inspectPackageSource: async () => assert.fail('unreleased task cannot inspect package'),
    initialGenerationBinding: { environmentId: f.source.manifest.environment.id, target: f.source.manifest.target, adapter: f.source.manifest.adapter } });
  const iteration = { startMainRound: async ({ state }) => { await g.assertCpuGenerationReady({ state, mission: state.missions[0] }); starts++; return state; } };
  const autopilot = createAutopilotService({ canStartInitialGeneration: g.canStartInitialGeneration,
    contextService: { prepare: state => ({ enabled: true, mission: state.missions[0] }) }, iteration,
    isFixedOperatorMission: () => false, isStrictZeroSourceMission: () => false, runtimeMode: () => 'managed' });
  const a = createRuntimeAdvanceService({ autopilot, iteration, advanceIteration: () => assert.fail('initial CPU start must not enter evidence iteration'),
    detectGuard: state => detectLoopGuard(state, { nowMs: Date.parse(f.observedAt) }), reconcileWorkflowState: state => ({ state, changed: false }) });
  const oldClock = structuredClone(f.state.iterationStats.roundBudget);
  const out = await a.advance({ state: f.state, allowNewWork: false });
  assert.equal(out.actions.iteration, 'initial_baseline_binding_invalid'); assert.equal(f.state.missionPaused, true);
  assert.deepEqual(f.state.iterationStats.roundBudget, oldClock); assert.equal(starts, 0); assert.equal(reads, 1);
  await a.advance({ state: f.state, allowNewWork: false }); assert.equal(reads, 1, 'bound rejection pauses without polling or re-probing');
}
console.log('[runtime-advance-service] invalid first baseline pauses once, no broad workflow/device/provider or clock renewal');

// Real first-generation composition: guard reads may consume the original clock;
// the CPU optimization must neither mislabel expiry nor disable the idle path.
{
  const { readFile } = await import('node:fs/promises');
  const { createRoundArtifactGuard } = await import('../client-runtime/application/round-artifact-guard.mjs');
  const { createAutopilotService } = await import('../client-runtime/application/autopilot-service.mjs');
  const { createAutopilotContextService } = await import('../client-runtime/application/autopilot-context-service.mjs');
  const { createRoundPreflightService } = await import('../client-runtime/application/round-preflight-service.mjs');
  const { createAgentRoundService } = await import('../client-runtime/application/agent-round-service.mjs');
  const { createMainRoundOrchestrationService } = await import('../client-runtime/application/main-round-orchestration-service.mjs');
  const { createMissionProjectState } = await import('../client-runtime/mission-project-state.mjs');
  const { retrieveExperienceContext, emptyExperienceStore } = await import('../client-runtime/experience-contract.mjs');
  const { settleGenerationAttemptBeforeStart } = await import('../client-runtime/iteration-loop.mjs');
  const archived = JSON.parse(await readFile(new URL('./fixtures/initial-baseline-records.json', import.meta.url), 'utf8'))[1];
  for (const scenario of [
    ...['read', 'inspect'].flatMap(port => ['round_budget', 'total_budget', 'round_budget_invalid'].map(reason => ({ port, reason }))),
    { forged: true },
    ...['missing-raw-id', 'pending-injection'].flatMap(ineligible => [false, true].map(held => ({ ineligible, held }))),
  ]) {
    const f = structuredClone(archived), state = f.state, mission = state.missions[0];
    let clock = Date.parse(f.observedAt), providers = 0, targets = 0, collections = 0, reads = 0, inspections = 0;
    const flags = [], forbidden = () => assert.fail('unexpected device or fixture execution');
    if (scenario.reason === 'total_budget') state.missionBudgetMs = clock - Date.parse(state.missionBudgetStartedAt) + 60000;
    if (scenario.ineligible === 'missing-raw-id') delete state.baseline.evidence.testTaskId;
    if (scenario.ineligible === 'pending-injection') state.iterationStats.pendingInjection = { noteId: 'existing-pending-note' };
    const originalClock = structuredClone(state.iterationStats.roundBudget), originalMissionStart = state.missionBudgetStartedAt;
    const consumeBudget = () => {
      if (scenario.reason === 'round_budget_invalid') state.iterationStats.roundBudget.deadlineAt = 'invalid-deadline';
      else clock = scenario.reason === 'total_budget' ? Date.parse(state.missionBudgetStartedAt) + state.missionBudgetMs : Date.parse(originalClock.deadlineAt);
    };
    const guard = createRoundArtifactGuard({ isStrictZeroSourceMission: () => false, nowMs: () => clock,
      initialGenerationBinding: { environmentId: f.source.manifest.environment.id, target: f.source.manifest.target, adapter: f.source.manifest.adapter },
      readBaselineTask: async () => { reads++; await Promise.resolve(); if (scenario.port === 'read') consumeBudget();
        return scenario.forged ? { ...f.task, resourceRelease: { confirmed: false } } : f.task; },
      inspectPackageSource: async () => { inspections++; await Promise.resolve(); if (scenario.port === 'inspect') consumeBudget(); return f.source; } });
    const domain = createMissionProjectState({ rootDir: 'initial-review', workspaceDir: 'initial-review',
      workspaceDirForMission: id => 'initial-review/' + id, missionSourceDirFor: id => 'initial-review/' + id + '/sources' });
    const assertTargetReady = async () => { targets++; };
    const runtime = { describe: async () => ({ mode: 'managed', mainAgentBudgetMs: 300000 }),
      startRun: async ({ state: s }) => { providers++; s.agent = { ...s.agent, runId: 'new-first-provider', status: 'running' }; return { handled: true, state: s }; } };
    const preflight = createRoundPreflightService({ assertTargetReady, assertCpuGenerationReady: guard.assertCpuGenerationReady,
      settleGenerationAttemptBeforeStart, buildRuntimePreflight: async (_mission, options) => {
        flags.push(options.candidateGenerationOnly); return { ready: true, workspace: '/CPU-review-workspace' }; } });
    const agentRound = createAgentRoundService({ resetMissionRunState: domain.resetMissionRunState, resetMissionWorkspace: forbidden,
      createWorkspaceCheckpoint: async () => ({ id: 'CPU-review-checkpoint', missionId: mission.id }), startAgentRun: forbidden,
      appendRuntimeEvent: () => {}, isManagedWorkspaceRuntimeMode: () => true, agentRuntime: runtime, nowMs: () => clock,
      assertTargetReady, assertCpuGenerationReady: guard.assertCpuGenerationReady,
      roundExperience: { collect: async () => { collections++; }, preflightCollection: async () => {},
        prepare: async ({ mission: m, roundId }) => retrieveExperienceContext(emptyExperienceStore(),
          { projectId: m.projectId, missionId: m.id, roundId, scope: { operator: m.operator, hardware: m.hardware } }, { now: new Date(clock).toISOString() }) } });
    const main = createMainRoundOrchestrationService({ agentRuntime: runtime, preflight, artifactGuard: guard, agentRound,
      recovery: { restoreRejectedRound: async () => null, restoreReferenceStart: async () => null }, appendRuntimeEvent: () => {}, addAuditEvent: () => {} });
    const iteration = { now: () => clock, assertTargetReady, startBaseline: forbidden, startResearch: forbidden, startMainRound: main.start };
    const autopilot = createAutopilotService({ canStartInitialGeneration: guard.canStartInitialGeneration,
      contextService: createAutopilotContextService({ isFixedOperatorMission: () => false, selectCandidate: () => null }),
      fixedProfileService: {}, strictSourceService: {}, candidateBaselineService: {}, candidateActionService: {}, validationService: {},
      iteration, isFixedOperatorMission: () => false, isStrictZeroSourceMission: () => false, runtimeMode: () => 'managed' });
    const advance = createRuntimeAdvanceService({ autopilot, iteration, advanceIteration,
      detectGuard: s => detectLoopGuard(s, { nowMs: clock }), reconcileWorkflowState: s => ({ state: s, changed: false }) });
    const out = await advance.advance({ state, allowNewWork: !scenario.held });
    assert.equal(state.missionBudgetStartedAt, originalMissionStart);
    assert.equal(state.iterationStats.roundBudget.startedAt, originalClock.startedAt);
    assert.equal(state.iterationStats.roundBudget.roundId, originalClock.roundId);
    assert.equal(state.iterationStats.round, 0);
    if (scenario.reason) {
      assert.notEqual(out.actions.iteration, 'initial_baseline_binding_invalid', JSON.stringify(scenario));
      assert.equal(state.iterationStats.loopStatusReason, scenario.reason, JSON.stringify(scenario));
      assert.equal(providers, 0); assert.equal(targets, 0); assert.equal(collections, 0); assert.equal(reads, 1);
      assert.equal(inspections, scenario.port === 'read' ? 0 : 1, 'expiry is checked immediately after each awaited port');
      if (scenario.reason !== 'round_budget_invalid') assert.equal(state.iterationStats.roundBudget.deadlineAt, originalClock.deadlineAt);
      assert.ok(['needs_human', 'completed_budget'].includes(out.actions.iteration));
      assert.equal(state.agent?.error?.code === 'INITIAL_GENERATION_BASELINE_MISMATCH', false);
    } else if (scenario.forged) {
      assert.equal(out.actions.iteration, 'initial_baseline_binding_invalid'); assert.equal(providers, 0);
      assert.equal(reads, 1); assert.equal(inspections, 0); assert.equal(targets, 0); assert.equal(collections, 0);
    } else if (scenario.held) {
      assert.equal(out.actions.iteration, 'shared_test_resources_busy'); assert.equal(providers, 0);
      assert.equal(reads, 0); assert.equal(targets, 0); assert.equal(collections, 0); assert.deepEqual(flags, []);
    } else {
      assert.equal(out.actions.autopilot, 'candidate_agent_started'); assert.equal(providers, 1);
      assert.equal(targets, 2); assert.equal(collections, 1); assert.equal(reads, 0); assert.deepEqual(flags, [false]);
      assert.deepEqual(state.iterationStats.roundBudget, originalClock);
    }
  }
}
console.log('[runtime-advance-service] initial CPU read expiry uses original guard; ineligible idle keeps full admission, busy cannot start, forged raw never falls back');

// Reproduce the actual cap-one/window-two starvation through Lifecycle's CPU
// priority and device pass. Device/provider ports are CPU fixtures only.
{
  const { createMissionRuntimeScope } = await import('../client-runtime/mission-runtime-scope.mjs');
  const { createMissionProjectState } = await import('../client-runtime/mission-project-state.mjs');
  const domain = createMissionProjectState({ rootDir: 'cap-drain', workspaceDir: 'cap-drain',
    workspaceDirForMission: id => 'cap-drain/' + id, missionSourceDirFor: id => 'cap-drain/' + id + '/sources' });
  for (const scenario of [
    { name: 'cap-one', cap: 1, starts: ['first'], cpu: false },
    { name: 'failed-start-counts', cap: 3, starts: ['failed-1', 'failed-2', 'first'], cpu: false },
    { name: 'historical-count', cap: 1, cpu: false },
    { name: 'missing-cap', starts: ['first'], cpu: false },
    { name: 'remaining-generation', cap: 2, starts: ['first'], cpu: true },
  ]) {
    const id = scenario.name;
    const owner = { ...domain.createMissionDomainState(id), id, status: 'running', stage: 'candidate', missionPaused: false,
      iterationPolicy: { kind: 'agent-directed-v1', scheduling: 'async', maxInFlight: 2 },
      testScenario: { fixedRounds: scenario.cap }, missionBudgetStartedAt: '2026-10-30T12:00:00Z', missionBudgetMs: 3600000,
      agent: { runId: 'first', status: 'completed', resourceRelease: { confirmed: true } }, benchmark: { status: 'idle' },
      iterationStats: { loopStatus: 'running', ...(scenario.starts ? { generationStartRunIds: scenario.starts } : {}),
        candidateRuns: [{ sourceRunId: 'first', manifestDigest: 'frozen-first', status: 'frozen', benchmark: { status: 'idle' } }] } };
    let store = { ...structuredClone(owner), activeMissionId: id, missions: [owner] };
    const before = structuredClone(store), turns = [];
    const persist = async state => { store = state; return state; };
    const same = ({ state }) => ({ state, changed: false });
    const runtimeAdvance = createRuntimeAdvanceService({ autopilot: { applyReadyCandidate: state => ({ state, action: 'none' }) },
      advanceIteration: () => assert.fail('directed drain cannot enter legacy iteration'), iteration: {}, detectGuard: () => null,
      reconcileWorkflowState: state => ({ state, changed: false }) });
    assert.equal(runtimeAdvance.canStartCpuGeneration(store), scenario.cpu, id);
    assert.deepEqual(store, before, 'eligibility remains read-only');
    const pipeline = createRuntimeStatePipelineService({ maintenance: { advance: same }, migrateState: () => ({ changed: false }),
      projectBaselineFailure: () => false, runtimeProjection: { project: same }, benchmarkProjection: { project: same },
      processTests: async () => {}, canUseTestResources: async () => true, repositoryAdoption: { adopt: same }, runtimeAdvance,
      pendingTests: { advance: async ({ state, allowStart, allowGeneration }) => {
        turns.push({ allowStart, allowGeneration });
        if (!allowStart) return { state, changed: false };
        const run = state.iterationStats.candidateRuns[0];
        if (run.status === 'frozen') {
          run.status = 'baseline_running';
          run.benchmark = { status: 'running', testTaskId: 'original-baseline', resourceRelease: { confirmed: false, status: 'active' } };
        } else if (run.status === 'baseline_running') {
          run.status = 'candidate_running';
          run.benchmark = { status: 'running', testTaskId: 'original-candidate', resourceRelease: { confirmed: false, status: 'active' } };
        } else {
          run.status = 'settled'; run.pendingFeedback = { status: 'completed' };
          run.benchmark.status = 'complete'; run.benchmark.resourceRelease = { confirmed: true };
        }
        return { state, changed: true };
      } } });
    const lifecycle = createRuntimeLifecycleService({ readState: async () => structuredClone(store), persistState: persist,
      describeRuntime: async () => ({}), missionScope: createMissionRuntimeScope({ missionState: domain, persistState: persist }), pipeline });
    await lifecycle.advance();
    assert.deepEqual(turns, [{ allowStart: !scenario.cpu, allowGeneration: true }], id + ': correct CPU/device pass');
    if (!scenario.cpu) {
      assert.equal(store.iterationStats.candidateRuns[0].status, 'baseline_running', id + ': frozen candidate reaches device pass');
      await lifecycle.advance(); await lifecycle.advance();
      assert.equal(store.iterationStats.candidateRuns[0].status, 'settled', id + ': final candidate drains');
      assert.equal(turns.length, 3); assert.ok(turns.every(turn => turn.allowStart));
    } else assert.equal(store.iterationStats.candidateRuns[0].status, 'frozen', 'available generation retains CPU priority');
    assert.deepEqual(store.iterationStats.generationStartRunIds, before.iterationStats.generationStartRunIds);
    assert.equal(store.missionBudgetStartedAt, before.missionBudgetStartedAt);
    assert.equal(store.missionBudgetMs, before.missionBudgetMs);
  }
}
console.log('[runtime-advance-service] actual generation cap preserves device-pass drain; failed starts count, remaining generation retains CPU priority');
