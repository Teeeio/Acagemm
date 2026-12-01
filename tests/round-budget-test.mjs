import assert from 'node:assert/strict';
import { detectLoopGuard, advanceIteration, ROUND_BUDGET_MS } from '../client-runtime/iteration-loop.mjs';
import { createRuntimeAdvanceService } from '../client-runtime/application/runtime-advance-service.mjs';
import { resourceReleaseBarrier } from '../client-runtime/cancellation-contract.mjs';
import { fixedOperatorProfiles } from '../client-runtime/fixed-operator-profiles.mjs';

const start = Date.parse('2026-01-01T00:00:00.000Z');
const makeState = () => ({
  activeMissionId: 'round-budget-mission', missions: [{ id: 'round-budget-mission', status: 'running', goal: 'bounded operator round' }],
  stage: 'diagnosis', missionPaused: false,
  agent: { status: 'idle', budgetMs: 600000 },
  researchAgent: { status: 'idle' }, baseline: { status: 'complete' }, benchmark: { status: 'idle' },
  iterationStats: { round: 0, loopStatus: 'running', roundBudget: {
    roundId: 'round-budget-mission:round:1', roundNumber: 1, startedAt: new Date(start).toISOString(),
    deadlineAt: new Date(start + ROUND_BUDGET_MS).toISOString(), budgetMs: ROUND_BUDGET_MS, status: 'active',
  } },
  runHistory: [], candidateEvaluations: [], runtimeEvents: [], auditEvents: [],
});
assert.equal(detectLoopGuard(makeState(), { nowMs: start + ROUND_BUDGET_MS }), 'round_budget',
  'the existing 15-minute round budget must apply at its exact deadline');
const { ensureRoundBudgetStarted, inspectRoundBudget, completeRoundBudget } = await import('../client-runtime/round-budget-contract.mjs');

const fresh = makeState();
fresh.iterationStats.roundBudget = null;
const began = ensureRoundBudgetStarted(fresh, { nowMs: start });
assert.equal(began.changed, true);
assert.equal(began.roundBudget.roundId, 'round-budget-mission:round:1');
assert.equal(began.roundBudget.deadlineAt, new Date(start + ROUND_BUDGET_MS).toISOString());
assert.equal(fresh.agent.budgetMs, 600000, 'the single Agent budget is unchanged');
const original = structuredClone(began.roundBudget);
fresh.iterationStats.currentRoundCorrectnessAttempts = 2;
fresh.iterationStats.currentRoundGenerationAttempts = 3;
fresh.agent.runId = 'correctness-retry-agent';
assert.equal(ensureRoundBudgetStarted(fresh, { nowMs: start + 400000 }).changed, false);
assert.deepEqual(fresh.iterationStats.roundBudget, original, 'same-round repairs/generation retries preserve the original clock');
assert.deepEqual(ensureRoundBudgetStarted(fresh, { nowMs: start + 400001, completedRoundId: original.roundId }).roundBudget, original,
  'even an exact completed-round token cannot renew a still-active clock');
assert.equal(fresh.iterationStats.currentRoundCorrectnessAttempts, 2);
assert.equal(fresh.iterationStats.currentRoundGenerationAttempts, 3);
assert.equal(inspectRoundBudget(fresh, { nowMs: start - 1000 }).elapsedMs, 0, 'a backward clock never creates negative duration');
assert.equal(detectLoopGuard(fresh, { nowMs: start + ROUND_BUDGET_MS - 1 }), null);
assert.equal(detectLoopGuard(fresh, { nowMs: start + ROUND_BUDGET_MS }), 'round_budget');
const queryBytes = JSON.stringify(fresh);
inspectRoundBudget(fresh, { nowMs: start + ROUND_BUDGET_MS + 1 });
assert.equal(JSON.stringify(fresh), queryBytes, 'budget inspection and guard are pure');
assert.throws(() => ensureRoundBudgetStarted(fresh, { nowMs: start + ROUND_BUDGET_MS }), error => error.code === 'ROUND_BUDGET_EXCEEDED');

for (const startedAt of [null, undefined]) {
  const legacy = makeState();
  legacy.iterationStats.roundBudget = startedAt;
  legacy.agent.startedAt = '2000-01-01T00:00:00.000Z';
  legacy.benchmark.startedAt = legacy.agent.startedAt;
  assert.equal(detectLoopGuard(legacy, { nowMs: start }), null, 'old Agent/test timestamps do not invent a round start');
  assert.equal(inspectRoundBudget(legacy, { nowMs: start }).status, 'untracked');
}
const paused = makeState();
paused.missionPaused = true;
assert.equal(inspectRoundBudget(paused, { nowMs: start + ROUND_BUDGET_MS }).expired, true, 'pause does not stop wall-clock accounting');
const pausedBytes = JSON.stringify(paused.iterationStats.roundBudget);
paused.missionPaused = false;
assert.equal(JSON.stringify(paused.iterationStats.roundBudget), pausedBytes);
assert.equal(detectLoopGuard(paused, { nowMs: start + ROUND_BUDGET_MS }), 'round_budget', 'resume cannot reset an expired round');

const settled = makeState();
assert.equal(completeRoundBudget(settled, { nowMs: start + 5000 }).changed, true);
assert.equal(completeRoundBudget(settled, { nowMs: start + 6000 }).changed, false);
settled.iterationStats.round = 1;
assert.throws(() => ensureRoundBudgetStarted(settled, { nowMs: start + 10000 }), { code: 'ROUND_BUDGET_ALREADY_COMPLETED' },
  'legacy counter advancement alone cannot grant a new clock to default ensure/replay');
assert.throws(() => ensureRoundBudgetStarted(settled, { nowMs: start + 10000, completedRoundId: 'wrong-round' }),
  { code: 'ROUND_BUDGET_ALREADY_COMPLETED' }, 'automatic new-round admission is bound to the exact settled budget');
const next = ensureRoundBudgetStarted(settled, { nowMs: start + 10000, completedRoundId: settled.iterationStats.roundBudget.roundId });
assert.equal(next.roundBudget.roundNumber, 2);
assert.equal(next.roundBudget.startedAt, new Date(start + 10000).toISOString());
assert.notEqual(next.roundBudget.roundId, original.roundId);

const manual = makeState();
manual.stage = 'published';
manual.knowledgeMaintenance = { status: 'completed' };
manual.missionBudgetStartedAt = new Date(start).toISOString();
manual.missionBudgetMs = 3600000;
manual.iterationStats.performanceRounds = 2;
manual.iterationStats.currentRoundCorrectnessAttempts = 3;
completeRoundBudget(manual, { nowMs: start + 5000 });
const manualStart = start + ROUND_BUDGET_MS + 1;
assert.throws(() => ensureRoundBudgetStarted(manual, { nowMs: manualStart }), { code: 'ROUND_BUDGET_ALREADY_COMPLETED' },
  'a completed budget is not general permission to create a new identity');
for (const unsettled of [
  { stage: 'diagnosis', knowledgeMaintenance: { status: 'completed' } },
  { stage: 'published', knowledgeMaintenance: { status: 'running' } },
]) {
  const notPublished = { ...structuredClone(manual), ...unsettled };
  assert.throws(() => ensureRoundBudgetStarted(notPublished, { nowMs: manualStart, allowSettledRestart: true }),
    { code: 'ROUND_BUDGET_ALREADY_COMPLETED' }, 'manual new-round permission requires completed publication');
}
const second = ensureRoundBudgetStarted(manual, { nowMs: manualStart, allowSettledRestart: true });
assert.equal(second.roundBudget.roundNumber, 2, 'settled manual rerun identity must advance even when evidence round remains zero');
const secondClock = structuredClone(second.roundBudget);
assert.equal(ensureRoundBudgetStarted(manual, { nowMs: manualStart + 100, allowSettledRestart: true }).changed, false,
  'the previous published snapshot cannot complete or replace the new active intent');
manual.missionPaused = true;
assert.deepEqual(ensureRoundBudgetStarted(manual, { nowMs: manualStart + 200, allowSettledRestart: true }).roundBudget, secondClock);
manual.missionPaused = false;
assert.deepEqual(ensureRoundBudgetStarted(manual, { nowMs: manualStart + 300 }).roundBudget, secondClock,
  'resume and prepare preserve a budget identity ahead of legacy evidence accounting');
const lateActive = structuredClone(manual);
for (const status of ['active', 'expired']) {
  lateActive.iterationStats.roundBudget.status = status;
  const lateBytes = JSON.stringify(lateActive);
  assert.throws(() => ensureRoundBudgetStarted(lateActive, { nowMs: manualStart + ROUND_BUDGET_MS, allowSettledRestart: true }),
    { code: 'ROUND_BUDGET_EXCEEDED' }, 'publication projection cannot renew an expired ' + status + ' clock');
  assert.throws(() => ensureRoundBudgetStarted(lateActive, { nowMs: manualStart + ROUND_BUDGET_MS, completedRoundId: secondClock.roundId }),
    { code: 'ROUND_BUDGET_EXCEEDED' }, 'an exact completed-round token cannot renew an expired ' + status + ' clock');
  assert.equal(JSON.stringify(lateActive), lateBytes);
}
completeRoundBudget(manual, { nowMs: manualStart + 400 });
assert.equal(ensureRoundBudgetStarted(manual, { nowMs: manualStart + 500, allowSettledRestart: true }).roundBudget.roundNumber, 3);
assert.equal(manual.iterationStats.round, 0, 'budget identity does not rewrite legacy round accounting');
assert.equal(manual.iterationStats.performanceRounds, 2);
assert.equal(manual.iterationStats.currentRoundCorrectnessAttempts, 3);
assert.equal(manual.missionBudgetStartedAt, new Date(start).toISOString());
assert.equal(manual.missionBudgetMs, 3600000, 'a manual new round never renews the total Mission budget');

for (const fixed of [false, true]) {
  for (const injection of [false, true]) {
    const continuation = makeState();
    if (fixed) continuation.missions[0].operatorProfile = structuredClone(fixedOperatorProfiles.find(profile => profile.iterationPolicy));
    continuation.stage = 'published';
    continuation.knowledgeMaintenance = { status: 'completed' };
    completeRoundBudget(continuation, { nowMs: start + 1000 });
    ensureRoundBudgetStarted(continuation, { nowMs: start + 2000, allowSettledRestart: true });
    continuation.stage = 'evidence';
    continuation.knowledgeMaintenance.status = 'idle';
    continuation.agent = { runId: 'manual-round-2', status: 'completed' };
    continuation.benchmark = { status: 'complete', result: { benchmark: [{ value: 10, unit: 'us', correctness: { passed: true } }] } };
    continuation.decisionReview = { status: 'resolved', recommendation: 'reject', resolution: { outcome: 'reject' } };
    const evidenceCounted = await advanceIteration(continuation, { now: () => start + 3000 });
    assert.equal(evidenceCounted.action, 'round_counted');
    assert.equal(continuation.iterationStats.round, 1);
    assert.equal(continuation.iterationStats.roundBudget.roundNumber, 2);
    assert.equal(continuation.iterationStats.roundBudget.status, 'completed');
    if (fixed) assert.equal(continuation.iterationStats.performanceRounds, 1);
    if (injection) continuation.iterationStats.pendingInjection = { briefing: 'bounded alternative direction' };
    const failedEvidence = structuredClone(continuation);
    failedEvidence.benchmark.result.benchmark[0].correctness.passed = false;
    let forbiddenStarts = 0;
    await assert.rejects(advanceIteration(failedEvidence, {
      now: () => start + 4000,
      runtimeMode: 'reference-fixture', // This test exercises clock admission with an injected, non-provider launch.
    startMainRound: async ({ state }) => { forbiddenStarts++; return state; },
    }), { code: 'ROUND_BUDGET_ALREADY_COMPLETED' }, 'failed correctness cannot authorize a fresh budget even with a stale completed projection');
    assert.equal(forbiddenStarts, 0);
    assert.equal(failedEvidence.iterationStats.roundBudget.roundNumber, 2);
    let automaticStarts = 0;
    const automatic = await advanceIteration(continuation, {
      now: () => start + 4000,
      runtimeMode: 'reference-fixture', // This test exercises clock admission with an injected, non-provider launch.
    startMainRound: async ({ state }) => {
        automaticStarts++;
        assert.equal(ensureRoundBudgetStarted(state, { nowMs: start + 4001 }).changed, false,
          'AgentRound receives an already admitted active identity, not permission to create another one');
        state.agent = { runId: 'automatic-round-3', status: 'running' };
        state.stage = 'diagnosis';
        return state;
      },
    });
    assert.equal(automatic.action, 'resumed_agent', 'settled manual evidence must admit an automatic next round');
    assert.equal(automaticStarts, 1);
    assert.equal(continuation.iterationStats.roundBudget.roundNumber, 3);
    assert.equal(continuation.iterationStats.roundBudget.startedAt, new Date(start + 4000).toISOString());
    assert.equal(continuation.iterationStats.round, 1, 'automatic budget admission must not double count evidence');
    if (fixed) assert.equal(continuation.iterationStats.performanceRounds, 1);
  }
}

for (const failure of ['correctness', 'no_candidate', 'completed_correctness_failure']) {
  const retried = makeState();
  retried.agent = { status: 'completed', runId: 'generic-' + failure };
  retried.benchmark = failure === 'correctness'
    ? { status: 'failed', lastServiceError: { code: 'CORRECTNESS_FAILED', message: 'independent correctness check failed' } }
    : { status: 'idle' };
  retried.decisionReview = failure === 'correctness' ? { status: 'resolved', recommendation: 'reject', resolution: { outcome: 'reject' } } : { status: 'idle' };
  if (failure === 'completed_correctness_failure') {
    retried.stage = 'evidence';
    retried.benchmark = { status: 'complete', result: { benchmark: [{ correctness: { passed: false } }] } };
    retried.decisionReview = { status: 'resolved', recommendation: 'reject', resolution: { outcome: 'reject' } };
  }
  const beforeBudget = structuredClone(retried.iterationStats.roundBudget);
  const counted = await advanceIteration(retried, { now: () => start + 1000 });
  assert.equal(counted.action, 'round_counted');
  assert.equal(counted.state.iterationStats.round, 1, 'legacy generic failure accounting and MAX_ROUNDS remain unchanged');
  assert.equal(counted.state.iterationStats.roundBudget.status, 'active', 'a diagnostic retry is not completed correctness/benchmark evidence');
  const restarted = await advanceIteration(counted.state, {
    now: () => start + 600000,
    runtimeMode: 'reference-fixture', // This test exercises clock admission with an injected, non-provider launch.
    startMainRound: async ({ state }) => { state.agent = { status: 'running', runId: 'retry-' + failure }; return state; },
  });
  assert.equal(restarted.action, 'resumed_agent');
  assert.deepEqual(restarted.state.iterationStats.roundBudget, beforeBudget, 'generic ' + failure + ' retry must not refresh the complete-round clock');
  assert.equal(detectLoopGuard(restarted.state, { nowMs: start + ROUND_BUDGET_MS }), 'round_budget');
}

const malformed = makeState();
malformed.iterationStats.roundBudget.deadlineAt = new Date(start + ROUND_BUDGET_MS * 2).toISOString();
assert.equal(detectLoopGuard(malformed, { nowMs: start }), 'round_budget_invalid', 'persisted metadata cannot weaken the fixed wall-clock limit');
assert.throws(() => ensureRoundBudgetStarted(malformed, { nowMs: start }), error => error.code === 'ROUND_BUDGET_STATE_INVALID');
assert.throws(() => inspectRoundBudget(makeState(), { nowMs: NaN }), error => error.code === 'ROUND_BUDGET_CLOCK_INVALID');
const published = makeState();
published.stage = 'published'; published.knowledgeMaintenance = { status: 'completed' };
const publishedResult = await advanceIteration(published, { now: () => start + 1000 });
assert.equal(publishedResult.action, 'completed');
assert.equal(publishedResult.changed, true);
assert.equal(published.iterationStats.roundBudget.status, 'completed');
assert.equal(detectLoopGuard(published, { nowMs: start + ROUND_BUDGET_MS + 1 }), null, 'a finished Mission is not retroactively timed out');

let nowMs = start + ROUND_BUDGET_MS;
let shutdowns = 0;
let autopilotCalls = 0;
const active = makeState();
active.agent = { runId: 'active-agent', status: 'running', resourceRelease: { confirmed: false, status: 'active' } };
active.benchmark = { testTaskId: 'active-test', status: 'running', resourceRelease: { confirmed: false, status: 'active' } };
const advance = createRuntimeAdvanceService({
  detectGuard: state => detectLoopGuard(state, { nowMs }),
  autopilot: { advance: async state => { autopilotCalls++; return { state, action: 'none' }; } },
  advanceIteration: (state, deps) => advanceIteration(state, { ...deps, now: () => nowMs }),
  iteration: {}, reconcileWorkflowState: state => ({ state, changed: false }),
  releaseResources: async (state, { reason }) => {
    shutdowns++;
    assert.equal(reason, 'round_budget');
    state.agent.status = 'cancel_requested';
    state.agent.resourceRelease = { confirmed: false, status: 'unconfirmed', reason: 'test waits for actual exit' };
    state.benchmark.resourceRelease = { confirmed: false, status: 'unconfirmed' };
    state.workflowRecovery = { resourceRelease: { confirmed: false, status: 'unconfirmed', resources: [
      { kind: 'agent', id: 'active-agent', confirmed: false, status: 'unconfirmed' },
      { kind: 'test', id: 'active-test', confirmed: false, status: 'unconfirmed' },
    ] } };
  },
});
assert.equal(advance.canStartNewWork(active), false);
const pending = await advance.advance({ state: active });
assert.equal(pending.actions.iteration, 'resource_release_pending');
assert.equal(shutdowns, 1);
assert.equal(autopilotCalls, 0);
assert.ok(resourceReleaseBarrier(active));
await advance.advance({ state: active });
assert.equal(shutdowns, 1, 'an outstanding barrier cannot repeatedly trigger new work or claim false termination');
active.agent = { ...active.agent, status: 'cancelled', resourceRelease: { confirmed: true, status: 'confirmed' } };
active.benchmark = { ...active.benchmark, status: 'cancelled', resourceRelease: { confirmed: true, status: 'confirmed' } };
const closed = await advance.advance({ state: active });
assert.equal(closed.actions.iteration, 'needs_human');
assert.equal(active.iterationStats.loopStatusReason, 'round_budget');
assert.equal(active.iterationStats.roundBudget.status, 'expired');
assert.equal(active.iterationStats.round, 0, 'timeout must not count an evidence or performance round');
assert.equal(active.runtimeEvents.filter(event => event.type === 'loop.round_budget_exceeded').length, 1);
await advance.advance({ state: active });
assert.equal(active.runtimeEvents.filter(event => event.type === 'loop.round_budget_exceeded').length, 1, 'deadline event is idempotent');
assert.equal(autopilotCalls, 0);

const directPaused = makeState();
directPaused.missionPaused = true;
const pausedTermination = await advanceIteration(directPaused, { now: () => nowMs });
assert.equal(pausedTermination.action, 'needs_human', 'expired safety budgets still settle while Mission advancement is paused');
assert.equal(directPaused.missionPaused, true);
for (const missionPaused of [true, false]) {
  const total = makeState();
  total.missionPaused = missionPaused;
  total.missionBudgetMs = 1000;
  total.missionBudgetStartedAt = new Date(start).toISOString();
  total.iterationStats = { roundBudget: null, round: 3, performanceRounds: 2, totalCorrectnessAttempts: 4, loopStatus: 'needs_human', loopStatusReason: 'total_budget' };
  const once = await advanceIteration(total, { now: () => start + 1000 });
  assert.equal(once.action, 'needs_human');
  const bytes = JSON.stringify(total);
  await advanceIteration(total, { now: () => start + 2000 });
  await advanceIteration(total, { now: () => start + 3000 });
  assert.equal(JSON.stringify(total), bytes, 'no-resource total-budget settlement cannot recount or repeat events while paused/needs_human');
  assert.equal(total.iterationStats.round, 3);
  assert.equal(total.iterationStats.performanceRounds, 2);
  assert.equal(total.iterationStats.totalCorrectnessAttempts, 4);
}
console.log('[round-budget] exact deadline, stable same-round clock, pause/restart compatibility and real-release barriers passed');


// Metadata repair is a same-round use of the existing start path, not a budget
// or device-admission shortcut for ordinary generation.
const { createRoundPreflightService } = await import('../client-runtime/application/round-preflight-service.mjs');
const { buildCandidateMetadataRepair } = await import('../client-runtime/candidate-generation/index.mjs');
const { buildIterationPlanningContext } = await import('../client-runtime/candidate-generation/iteration-plan.mjs');
const { observeCandidateSource } = await import('../client-runtime/candidate-generation/source-observation.mjs');
const metadataState = makeState();
const metadataMission = { ...metadataState.missions[0], projectId: 'repair-project', semanticSnapshot: { digest: `sha256:${'a'.repeat(64)}` } };
metadataState.missions = [metadataMission];
metadataState.iterationStats.currentRoundCorrectnessAttempts = 2;metadataState.iterationStats.currentRoundGenerationAttempts = 3;
const metadataCandidate = { id: 'metadata-candidate', files: 'run.py', patchDigest: `sha256:${'b'.repeat(64)}`, sourceRunId: 'source-generation' };
const metadataPlanning = buildIterationPlanningContext({ mission: metadataMission, runId: metadataCandidate.sourceRunId, roundId: metadataState.iterationStats.roundBudget.roundId, requireValidatedPlan: true });
const metadataSource = observeCandidateSource({ mission: metadataMission, candidate: metadataCandidate, sourceFiles: { 'run.py': 'def run(inputs):\n    return inputs + 1\n' }, requiredFiles: ['run.py'] });
const metadataRepair = buildCandidateMetadataRepair({ mission: metadataMission, candidate: metadataCandidate, planningContext: metadataPlanning, sourceObservation: metadataSource,
  planning: { passed: false, code: 'CANDIDATE_ITERATION_PLAN_REQUIRED', detail: 'Repair metadata only.' } });
assert.ok(metadataRepair);
metadataState.agent = { planningContext: metadataPlanning, candidateValidation: { metadataRepair }, budgetMs: 600000 };
const metadataBudgetBefore = structuredClone(metadataState.iterationStats.roundBudget);
const metadataCalls = [];
let metadataNow = start + 600000;
const metadataPreflight = createRoundPreflightService({
  assertTargetReady: async () => metadataCalls.push('device'),
  settleGenerationAttemptBeforeStart: state => { metadataCalls.push('settlement');ensureRoundBudgetStarted(state, { nowMs: metadataNow });return { blocked: false }; },
  buildRuntimePreflight: async () => { metadataCalls.push('workspace');return { ready: true, workspace: '/w' }; },
});
const metadataPrepared = await metadataPreflight.prepare({ state: metadataState, goal: 'metadata recovery' });
assert.equal(metadataPrepared.blocked, false);assert.deepEqual(metadataCalls, ['settlement','workspace']);
assert.deepEqual(metadataState.iterationStats.roundBudget, metadataBudgetBefore);
assert.equal(metadataState.iterationStats.currentRoundCorrectnessAttempts, 2);assert.equal(metadataState.iterationStats.currentRoundGenerationAttempts, 3);
metadataNow = start + ROUND_BUDGET_MS;metadataCalls.length = 0;
await assert.rejects(metadataPreflight.prepare({ state: metadataState, goal: 'metadata recovery' }), { code: 'ROUND_BUDGET_EXCEEDED' });
assert.deepEqual(metadataCalls, ['settlement']);assert.deepEqual(metadataState.iterationStats.roundBudget, metadataBudgetBefore);
const wrongMetadata = structuredClone(metadataState);wrongMetadata.agent.candidateValidation.metadataRepair.binding.sourceSetDigest = `sha256:${'c'.repeat(64)}`;
metadataCalls.length = 0;
await assert.rejects(metadataPreflight.prepare({ state: wrongMetadata, goal: 'metadata recovery' }), error => error.code === 'CANDIDATE_METADATA_REPAIR_CONTEXT_MISMATCH' && error.retryable === false);
assert.deepEqual(metadataCalls, []);
const ordinaryAgain = structuredClone(metadataState);delete ordinaryAgain.agent.candidateValidation.metadataRepair;
metadataNow = start + 600000;
await metadataPreflight.prepare({ state: ordinaryAgain, goal: 'ordinary generation' });
assert.deepEqual(metadataCalls, ['device','settlement','workspace']);
console.log('[round-budget] metadata-only skips device admission only under full binding; settlement/deadline/attempt counts and ordinary qualification remain');

// Start feasibility uses complete, identity-bound host cycles, never kernel timings.
const { inspectGenerationStartBudget, assertGenerationStartBudget } = await import('../client-runtime/generation-preparation.mjs');
const { captureGenerationOrigin } = await import('../client-runtime/generation-origin.mjs');
const { semanticTestSpecDigest } = await import('../client-runtime/semantic-snapshot.mjs');
const budgetNow = start + 10000000;
const budgetMission = { id:'budget-m',projectId:'budget-p',executionMode:'iterate',
  semanticSnapshot:{digest:`sha256:${'a'.repeat(64)}`}, implementation:{id:'triton'},
  testMatrix:{environments:['test-device'],testSpec:{schemaVersion:'budget-test-spec'}} };
const budgetState = { activeMissionId:budgetMission.id, missions:[budgetMission],
  missionBudgetMs:2000000,missionBudgetStartedAt:new Date(budgetNow-1000).toISOString(),
  iterationStats:{round:3},agent:{},runHistory:[],baseline:{status:'complete'} };
const iso = value => new Date(value).toISOString();
function cycle(number,duration) {
  const completed=budgetNow-number*1000000, began=completed-duration;
  const runId=`generation-${number}`, candidateId=`candidate-${number}`, digest=`sha256:${String(number).repeat(64)}`;
  const roundId=`budget-m:round:${number}`;
  const origin=captureGenerationOrigin({state:{...budgetState,iterationStats:{roundBudget:{roundId}}},
    mission:budgetMission,capturedAt:iso(began+1000)});
  return {runId,candidateId,candidateDigest:digest,candidateSourceRunId:runId,roundId,sourceRoundId:roundId,generationOrigin:origin,
    stageTimings:{preparation:{status:'observed',startedAt:iso(began),completedAt:iso(began+1000)},
      generation:{status:'observed',startedAt:iso(began+1100),completedAt:iso(began+duration/2)}},
    benchmark:{status:'complete',purpose:'candidate',source:{kind:'operator-test-service',mock:false},
      runId:`test-run-${number}`,testTaskId:`queue-${number}`,remoteTaskId:`backend-${number}`,
      candidate:{id:candidateId,digest,sourceRunId:runId}, resourceRelease:{confirmed:true},
      submittedAt:iso(began+duration/2+1),executionStartedAt:iso(began+duration/2+2),completedAt:iso(completed),
      semanticBinding:{semanticDigest:budgetMission.semanticSnapshot.digest,
        testSpecDigest:semanticTestSpecDigest(budgetMission.testMatrix.testSpec),oracleDigest:`sha256:${'b'.repeat(64)}`},
      result:{environment:{executionMode:'gpu'},measurementBinding:{oracleDigest:`sha256:${'b'.repeat(64)}`,
        binding:{runId:`test-run-${number}`,taskId:`backend-${number}`,sourceRunId:runId,candidateDigest:digest,
          semanticDigest:budgetMission.semanticSnapshot.digest}}}}};
}
budgetState.runHistory=[cycle(1,621383),cycle(2,640700),cycle(3,764460),cycle(4,10000)];
const budgetInput={state:budgetState,mission:budgetMission,nowMs:budgetNow,runtimeMode:'claude-code',startingNewRound:true};
const pristine=JSON.stringify(budgetState);
const estimated=inspectGenerationStartBudget(budgetInput);
assert.equal(estimated.estimateMs,645700);assert.equal(estimated.historicalCycles.length,3);assert.equal(estimated.allowed,true);
assert.equal(JSON.stringify(budgetState),pristine,'the estimate is pure');
assert.equal(estimated.providerStarted,false);assert.equal('effectsStarted' in estimated,false,'checkpoint effects are not denied');
for (const mutate of [row=>row.generationOrigin.missionId='foreign',row=>row.generationOrigin.projectId='foreign',
  row=>row.benchmark.resourceRelease.confirmed=false,row=>row.benchmark.source.mock=true,
  row=>row.benchmark.result.measurementBinding.binding.candidateDigest='wrong',
  row=>row.benchmark.result.measurementBinding.binding.sourceRunId='wrong',
  row=>row.benchmark.result.measurementBinding.binding.taskId='wrong',
  row=>row.benchmark.semanticBinding.testSpecDigest='wrong',row=>row.stageTimings.generation.completedAt=null,
  row=>row.generationOrigin.conditionsDigest='wrong']) {
  const invalid=structuredClone(budgetState);invalid.runHistory=[invalid.runHistory[0]];mutate(invalid.runHistory[0]);
  const result=inspectGenerationStartBudget({...budgetInput,state:invalid});
  assert.equal(result.historicalCycles.length,0);assert.equal(result.basis,'agent-cap-plus-unknown-test-allowance');
  assert.equal(result.estimateMs,605000);assert.equal(result.testAllowanceMs,null);
  assert.equal(result.estimateScope,'partial','unknown evidence is not an observed zero test duration');
}
const duplicate=structuredClone(budgetState);duplicate.runHistory=[duplicate.runHistory[0],duplicate.runHistory[0]];
assert.equal(inspectGenerationStartBudget({...budgetInput,state:duplicate}).historicalCycles.length,1);
const tiny=structuredClone(budgetState);tiny.missionBudgetMs=5602;
const refused=inspectGenerationStartBudget({...budgetInput,state:tiny});
assert.equal(refused.availableMs,4602);assert.equal(refused.allowed,false);
assert.throws(()=>assertGenerationStartBudget({...budgetInput,state:tiny}),{code:'GENERATION_START_BUDGET_INSUFFICIENT'});
for (const extra of [{metadataOnly:true},{mission:{...budgetMission,executionMode:'generate-only'}},{runtimeMode:'reference-fixture'}])
  assert.equal(inspectGenerationStartBudget({...budgetInput,state:tiny,...extra}).allowed,true,'provider-only paths retain their own capped deadlines');
assert.equal(inspectGenerationStartBudget({...budgetInput,state:tiny,runtimeMode:undefined}).allowed,false,'unknown runtime is never a fixture');
// PREPARED, NOT RUN. Append inside tests/round-budget-test.mjs after its existing
// budgetInput/cycle fixtures. These are CPU contract observations, never hardware.
{
  const reserveState = remainingMs => {
    const value = structuredClone(budgetState);
    const mission = value.missions[0];
    mission.executionMode = 'generate-only';
    mission.iterationPolicy = { kind: 'agent-directed-v1', scheduling: 'async', maxInFlight: 2 };
    value.runHistory = [];
    delete value.iterationStats.roundBudget;
    ensureRoundBudgetStarted(value, { nowMs: budgetNow - (ROUND_BUDGET_MS - remainingMs) });
    return value;
  };
  const inspect = (state, extra = {}) => inspectGenerationStartBudget({
    state, mission: state.missions[0], nowMs: budgetNow, runtimeMode: 'claude-code',
    agentBudgetMs: 600000, ...extra });
  const nine = reserveState(540000), before = structuredClone(nine);
  const admitted = inspect(nine);
  assert.equal(admitted.allowed, true);
  assert.equal(admitted.postGenerationReserveMs, 300000);
  assert.equal(admitted.agentBudgetMs, 240000);
  assert.equal(admitted.agentDeadlineAt, iso(budgetNow + 240000));
  assert.ok(typeof admitted.reserveBasis === 'string' && admitted.reserveBasis.length > 0);
  assert.deepEqual(nine, before, 'A reserve observation never mutates either original clock');
  assert.equal(inspect(reserveState(240000)).allowed, false, 'Four minutes cannot fit the five-minute reserve');
  assert.equal(inspect(reserveState(300999)).allowed, false, 'Reserve plus less than one second cannot start');
  assert.equal(inspect(reserveState(301000)).agentBudgetMs, 1000);
  assert.equal(inspect(reserveState(301000)).allowed, true);
  const later = inspect(nine, { nowMs: budgetNow + 30000 });
  assert.equal(later.agentDeadlineAt, admitted.agentDeadlineAt, 'Later observation cannot renew the round-bound provider deadline');
  assert.equal(later.agentBudgetMs, 210000);

  const missionLimited = reserveState(900000);
  missionLimited.missionBudgetStartedAt = iso(budgetNow - 1000);
  missionLimited.missionBudgetMs = 541000;
  assert.equal(inspect(missionLimited).agentDeadlineAt, iso(budgetNow + 240000), 'Mission remainder also retains the reserve');

  const metadata = inspect(reserveState(240000), { metadataOnly: true });
  assert.equal(metadata.allowed, true);
  assert.equal(metadata.agentBudgetMs, 240000);
  assert.equal(metadata.postGenerationReserveMs ?? 0, 0, 'Read-only metadata work has no new device reservation');
  const ordinary = reserveState(240000);
  delete ordinary.missions[0].iterationPolicy;
  assert.equal(inspect(ordinary).allowed, true, 'Ordinary generate-only still has its original provider-only contract');
  ordinary.missions[0].executionMode = 'iterate';
  assert.equal(inspect(ordinary).allowed, false, 'Legacy iterate keeps the existing complete-cycle feasibility check');

  const withHistory = reserveState(540000);
  // cycle() binds real-shaped source/spec/task/release identities; half its
  // duration is generation-complete through final test-complete.
  withHistory.runHistory = [cycle(1, 640000), cycle(2, 840000)];
  const historical = inspect(withHistory);
  assert.equal(historical.postGenerationReserveMs, 425000, 'Recent maximum post-generation envelope plus existing 5-second cleanup');
  assert.equal(historical.agentBudgetMs, 115000);
  assert.equal(historical.agentDeadlineAt, iso(budgetNow + 115000));
  assert.deepEqual(historical.historicalCycles.map(row => row.postGenerationDurationMs), [320000, 420000]);
  for (const mutate of [row => { row.generationOrigin.missionId = 'foreign'; },
    row => { row.benchmark.resourceRelease.confirmed = false; },
    row => { row.benchmark.result.measurementBinding.binding.candidateDigest = 'foreign'; },
    row => { row.benchmark.semanticBinding.testSpecDigest = 'foreign'; }]) {
    const wrong = reserveState(540000);
    wrong.runHistory = [cycle(1, 840000)];
    mutate(wrong.runHistory[0]);
    const observation = inspect(wrong);
    assert.equal(observation.historicalCycles.length, 0, 'Conflicting/unreleased history cannot increase or replace the reserve');
    assert.equal(observation.postGenerationReserveMs, 300000);
    assert.equal(observation.agentBudgetMs, 240000);
  }
}

const completed=structuredClone(budgetState);
completed.iterationStats.roundBudget={roundId:'budget-m:round:3',roundNumber:3,startedAt:iso(budgetNow-1000000),
  deadlineAt:iso(budgetNow-1000000+ROUND_BUDGET_MS),budgetMs:ROUND_BUDGET_MS,status:'completed'};
assert.equal(inspectGenerationStartBudget({...budgetInput,state:completed}).allowed,true,'old completed remaining=0 is not the prospective new round');
assert.equal(inspectGenerationStartBudget({...budgetInput,state:completed,startingNewRound:false}).allowed,false);
const preparing=structuredClone(budgetState);
preparing.iterationStats.roundBudget={roundId:'budget-m:round:4',roundNumber:4,startedAt:iso(budgetNow-30000),
  deadlineAt:iso(budgetNow-30000+ROUND_BUDGET_MS),budgetMs:ROUND_BUDGET_MS,status:'active'};
const spent=inspectGenerationStartBudget({...budgetInput,state:preparing,preparationStartedAt:iso(budgetNow-10000)});
assert.equal(spent.preparationElapsedMs,10000);assert.equal(spent.preparationAllowanceMs,1000);assert.equal(spent.preparationDeductionMs,1000);assert.equal(spent.requiredRemainingMs,644700);
assert.equal(inspectGenerationStartBudget({...budgetInput,state:preparing,preparationStartedAt:iso(budgetNow-1000000)}).preparationElapsedMs,0,
  'a previous generation preparation cannot be subtracted from this attempt');
const cold=structuredClone(budgetState);cold.runHistory=[];cold.baseline={status:'missing'};
const missingBaselineEstimate=inspectGenerationStartBudget({...budgetInput,state:cold});
assert.equal(missingBaselineEstimate.basis,'agent-cap-plus-unknown-test-allowance');
assert.equal(missingBaselineEstimate.estimateScope,'partial');
assert.equal(missingBaselineEstimate.testAllowanceMs,null);
assert.equal(missingBaselineEstimate.estimateMs,605000);
const source={kind:'pytorch_reference',path:'oracle.py'};
cold.baseline={status:'complete',source,evidence:{status:'complete',liveHardware:true,comparisonUsable:true,settled:true,
  runId:'baseline-run',testTaskId:'baseline-task',completedAt:iso(budgetNow-1000),source,environment:'test-device',
  testSpecDigest:semanticTestSpecDigest(budgetMission.testMatrix.testSpec),materialization:{
    schemaVersion:'operator-studio.baseline-materialization/v1',createdAt:iso(budgetNow-89089),
    source,testSpec:budgetMission.testMatrix.testSpec,validation:{ok:true}}}};
const coldEstimate=inspectGenerationStartBudget({...budgetInput,state:cold,preparationStartedAt:iso(budgetNow)});
assert.equal(coldEstimate.basis,'agent-cap-plus-bound-baseline-envelope');assert.equal(coldEstimate.estimateMs,693089);
const coldAtEnd=structuredClone(cold);coldAtEnd.missionBudgetMs=5602;
assert.equal(inspectGenerationStartBudget({...budgetInput,state:coldAtEnd,preparationStartedAt:iso(budgetNow)}).allowed,false,
  'elapsed baseline/round time cannot make the last seconds sufficient');
cold.baseline.evidence.materialization.source={path:'other'};
assert.equal(inspectGenerationStartBudget({...budgetInput,state:cold,preparationStartedAt:iso(budgetNow)}).baselineObservation,null);
console.log('[round-budget] median bound cycles, cold baseline envelope, unknown fallback, short-budget refusal and prep accounting passed');

const missingPrepEnd=structuredClone(budgetState);missingPrepEnd.runHistory=[missingPrepEnd.runHistory[0]];
missingPrepEnd.runHistory[0].stageTimings.preparation.completedAt=null;
missingPrepEnd.runHistory[0].stageTimings.preparation.status='not_observed';
const unknownPrep=inspectGenerationStartBudget({...budgetInput,state:missingPrepEnd,preparationStartedAt:iso(budgetNow-10000)});
assert.equal(unknownPrep.historicalCycles.length,1);assert.equal(unknownPrep.preparationAllowanceMs,null);
assert.equal(unknownPrep.preparationDeductionMs,0);assert.equal(unknownPrep.historicalCycles[0].preparationDurationMs,null);
const longPrep=structuredClone(preparing);longPrep.missionBudgetMs=650000;
const longResult=inspectGenerationStartBudget({...budgetInput,state:longPrep,nowMs:budgetNow+600000,
  preparationStartedAt:iso(budgetNow-10000)});
assert.equal(longResult.availableMs,49000);assert.equal(longResult.preparationDeductionMs,1000);
assert.equal(longResult.allowed,false,'slow preparation cannot erase the expected provider/test cost before the original deadline');
console.log('[round-budget] preparation deduction is bounded by observed historical preparation; unknown and cold starts deduct nothing');

// Unknown identities cannot be promoted to a comparable duration observation.
{
  const {canonicalJson,contentDigest}=await import('../client-runtime/execution-package-contract.mjs');
  for(const matrix of [undefined,null,{}, {environments:['test-device']}, {environments:['test-device'],testSpec:null},
    {environments:['test-device'],testSpec:{}}, {environments:[{id:'test-device'}],testSpec:{schemaVersion:'test'}}]) {
    const state=structuredClone(budgetState), owner=structuredClone(budgetMission);
    state.testMatrix=matrix;owner.testMatrix=matrix;state.missions=[owner];
    state.runHistory=[state.runHistory[0]];
    const row=state.runHistory[0];row.generationOrigin.conditions.testMatrix=matrix??null;
    row.generationOrigin.conditionsDigest=contentDigest(canonicalJson(row.generationOrigin.conditions));
    row.benchmark.semanticBinding.testSpecDigest=semanticTestSpecDigest(matrix?.testSpec);
    const result=inspectGenerationStartBudget({...budgetInput,state,mission:owner});
    assert.equal(result.historicalCycles.length,0);assert.equal(result.basis,'agent-cap-plus-unknown-test-allowance');
    assert.equal(result.baselineObservation,null);assert.equal(result.estimateMs,605000);
    assert.equal(result.testAllowanceMs,null);assert.equal(result.estimateScope,'partial');
  }
  const validCold=structuredClone(cold);validCold.baseline.evidence.materialization.source=structuredClone(source);
  assert.equal(inspectGenerationStartBudget({...budgetInput,state:validCold}).baselineObservation.environment,'test-device');
  for(const environment of ['foreign-device','',null,undefined,['test-device'],{id:'test-device'}]) {
    const state=structuredClone(validCold);state.baseline.evidence.environment=environment;
    const result=inspectGenerationStartBudget({...budgetInput,state});
    assert.equal(result.baselineObservation,null);assert.equal(result.basis,'agent-cap-plus-unknown-test-allowance');
    assert.equal(result.estimateMs,605000);assert.equal(result.testAllowanceMs,null);
    assert.equal(result.estimateScope,'partial','missing/conflicting environment is unknown, not observed zero time');
  }
  for(const environments of [undefined,[],[''],[{id:'test-device'}],'test-device',['foreign-device']]) {
    const state=structuredClone(validCold),owner=structuredClone(budgetMission);
    state.testMatrix={...owner.testMatrix,environments};owner.testMatrix=state.testMatrix;state.missions=[owner];
    const result=inspectGenerationStartBudget({...budgetInput,state,mission:owner});
    assert.equal(result.baselineObservation,null);assert.equal(result.basis,'agent-cap-plus-unknown-test-allowance');
  }
  // Reuse the existing Gate's public alias semantics, not a vendor-specific rule.
  const aliases=structuredClone(validCold),aliasOwner=structuredClone(budgetMission);
  aliases.testMatrix={...aliasOwner.testMatrix,environments:['CUDA']};aliasOwner.testMatrix=aliases.testMatrix;aliases.missions=[aliasOwner];
  aliases.baseline.evidence.environment='NVIDIA';
  assert.equal(inspectGenerationStartBudget({...budgetInput,state:aliases,mission:aliasOwner}).basis,'agent-cap-plus-bound-baseline-envelope');
  const beforeState=JSON.stringify(budgetState);
  for(const owner of [{...budgetMission,id:'foreign-mission'},{...budgetMission,projectId:'foreign-project'}]) {
    for(const extra of [{},{runtimeMode:'reference-fixture'},{metadataOnly:true}]) {
      const result=inspectGenerationStartBudget({...budgetInput,mission:owner,...extra});
      assert.equal(result.allowed,false);assert.equal(result.basis,'mission-identity-conflict');
      assert.equal(result.estimateMs,null);assert.equal(result.requiredRemainingMs,null);
      assert.equal(result.missionId,budgetState.activeMissionId);assert.equal(result.requestedMissionId,owner.id);
      assert.equal(result.historicalCycles.length,0);assert.equal(result.baselineObservation,null);
      assert.throws(()=>assertGenerationStartBudget({...budgetInput,mission:owner,...extra}),error=>
        error.code==='GENERATION_START_BUDGET_INSUFFICIENT' && error.details.providerStarted===false);
    }
  }
  assert.equal(JSON.stringify(budgetState),beforeState,'identity refusal never rewrites the clock or history');
}
console.log('[round-budget] baseline environment uses Gate runner normalization; missing specifications and foreign Mission/project identities fail closed');

// Missing baseline is supported by generic Provider entries. It is not evidence
// of a zero-duration test or a reason to reserve a never-fit complete 15 minutes.
{
  const noTest = structuredClone(budgetState);
  noTest.runHistory=[];delete noTest.baseline;
  noTest.iterationStats={round:0,roundBudget:{roundId:'budget-m:round:1',roundNumber:1,
    startedAt:iso(budgetNow-1),deadlineAt:iso(budgetNow-1+ROUND_BUDGET_MS),
    budgetMs:ROUND_BUDGET_MS,status:'active'}};
  const before=JSON.stringify(noTest);
  for(const extra of [{},{preparationStartedAt:iso(budgetNow-1)},{startingNewRound:true}]) {
    const result=inspectGenerationStartBudget({...budgetInput,state:noTest,startingNewRound:false,...extra});
    assert.equal(result.availableMs,ROUND_BUDGET_MS-1);
    assert.equal(result.allowed,true,'one elapsed millisecond cannot make every cold generic start impossible');
    assert.equal(result.estimateMs,605000);assert.equal(result.requiredRemainingMs,605000);
    assert.equal(result.testAllowanceMs,null);assert.equal(result.estimateScope,'partial');
    assert.equal(result.baselineObservation,null);assert.equal(result.historicalCycles.length,0);
    assert.equal(result.preparationAllowanceMs,null);assert.equal(result.preparationDeductionMs,0);
    assert.equal(result.providerStarted,false);
  }
  const configured=inspectGenerationStartBudget({...budgetInput,state:noTest,agentBudgetMs:20000});
  assert.equal(configured.estimateMs,25000);assert.equal(configured.allowed,true);
  const beyondRound=inspectGenerationStartBudget({...budgetInput,state:noTest,agentBudgetMs:ROUND_BUDGET_MS});
  assert.equal(beyondRound.estimateMs,ROUND_BUDGET_MS+5000);
  assert.equal(beyondRound.allowed,false,'do not clip an overlarge required allowance to force admission');
  const nearEnd=inspectGenerationStartBudget({...budgetInput,state:noTest,nowMs:budgetNow+ROUND_BUDGET_MS-6001});
  assert.equal(nearEnd.availableMs,6000);assert.equal(nearEnd.allowed,false);
  const prepared=inspectGenerationStartBudget({...budgetInput,state:noTest,nowMs:budgetNow+300000,
    preparationStartedAt:iso(budgetNow)});
  assert.equal(prepared.availableMs,599999);assert.equal(prepared.preparationElapsedMs,300000);
  assert.equal(prepared.requiredRemainingMs,605000);assert.equal(prepared.preparationDeductionMs,0);
  assert.equal(prepared.allowed,false,'elapsed CPU preparation cannot consume future provider/cleanup cost');
  assert.equal(JSON.stringify(noTest),before,'partial estimates preserve the original clock and missing baseline');
}
console.log('[round-budget] unknown test timing stays null, partial configured-cap admission preserves generic starts and deadlines');

// The persisted clock, not the old workflow display stage, owns closure.
{
  const closed=structuredClone(budgetState);
  closed.runHistory=[];delete closed.baseline;
  closed.iterationStats={round:0,roundBudget:{roundId:'budget-m:round:1',roundNumber:1,
    startedAt:iso(budgetNow-1000),deadlineAt:iso(budgetNow-1000+ROUND_BUDGET_MS),
    budgetMs:ROUND_BUDGET_MS,status:'completed'}};
  const before=JSON.stringify(closed);
  const finalProvider=inspectGenerationStartBudget({...budgetInput,state:closed,startingNewRound:false});
  assert.equal(finalProvider.availableMs,899000);
  assert.equal(finalProvider.allowed,false,'a truly completed raw clock cannot authorize a Provider start');
  assert.equal(finalProvider.code,'GENERATION_START_BUDGET_INSUFFICIENT');
  const newRound=inspectGenerationStartBudget({...budgetInput,state:closed,startingNewRound:true});
  assert.equal(newRound.allowed,true,'completed-to-new-round capacity is admission prediction only');
  assert.equal(newRound.roundRemainingMs,ROUND_BUDGET_MS);
  const activeIntent=structuredClone(closed);
  activeIntent.iterationStats.roundBudget.status='active';
  activeIntent.stage='published';activeIntent.knowledgeMaintenance={status:'completed'};
  const activeBefore=JSON.stringify(activeIntent);
  const projected=inspectGenerationStartBudget({...budgetInput,state:activeIntent,startingNewRound:false});
  assert.equal(projected.allowed,true,'old published display cannot close the new intent raw active clock');
  assert.equal(projected.roundRemainingMs,899000);
  assert.equal(JSON.stringify(closed),before);
  assert.equal(JSON.stringify(activeIntent),activeBefore);
}
console.log('[round-budget] raw closed clock blocks Provider; prospective new-round and raw-active old-published view remain compatible');

// Persisted clock closure must not inherit the published-status display projection.
{
  for (const publishedView of [false, true]) {
    for (const rawStatus of ['active', 'expired', 'completed']) {
      for (const offset of [ROUND_BUDGET_MS - 1, ROUND_BUDGET_MS, ROUND_BUDGET_MS + 1]) {
        const state = makeState();
        if (publishedView) { state.stage = 'published'; state.knowledgeMaintenance = { status: 'completed' }; }
        state.iterationStats.roundBudget.status = rawStatus;
        if (rawStatus === 'completed') Object.assign(state.iterationStats.roundBudget, {
          completedAt: new Date(start + 5000).toISOString(), elapsedMs: 5000,
        });
        const before = structuredClone(state);
        const expectedClosure = rawStatus === 'active' && offset < ROUND_BUDGET_MS;
        if (publishedView) {
          assert.equal(inspectRoundBudget(state, { nowMs: start + offset }).status, 'completed',
            'the published display projection remains compatible without granting raw clock settlement');
          assert.deepEqual(state, before, 'display inspection never settles a raw clock');
        }
        const result = completeRoundBudget(state, { nowMs: start + offset });
        assert.equal(result.changed, expectedClosure,
          `raw ${rawStatus} at offset ${offset}, published=${publishedView}: only an active pre-deadline clock may close`);
        if (expectedClosure) {
          before.iterationStats.roundBudget = { ...before.iterationStats.roundBudget, status: 'completed',
            completedAt: new Date(start + offset).toISOString(), elapsedMs: offset };
        }
        assert.deepEqual(state, before, 'round identity, start, deadline, budget, counters and prior settlement stay exact');
      }
    }
  }
  const oldPublished = makeState();
  oldPublished.stage = 'published'; oldPublished.knowledgeMaintenance = { status: 'completed' };
  oldPublished.iterationStats.round = 3;
  oldPublished.iterationStats.loopStatus = 'completed';
  oldPublished.iterationStats.loopStatusReason = 'total_budget';
  oldPublished.iterationStats.roundBudget.roundNumber = 4;
  oldPublished.iterationStats.roundBudget.roundId = oldPublished.activeMissionId + ':round:4';
  oldPublished.agent = { status: 'completed', resourceRelease: { confirmed: true, status: 'confirmed' } };
  oldPublished.benchmark = { status: 'complete', resourceRelease: { confirmed: true, status: 'confirmed' } };
  const before = structuredClone(oldPublished);
  const advanced = await advanceIteration(oldPublished, { now: () => start + ROUND_BUDGET_MS + 600000 });
  assert.equal(advanced.action, 'completed');
  assert.equal(advanced.changed, false, 'ordinary published-Mission advancement cannot close an expired raw active clock');
  assert.deepEqual(oldPublished, before, 'advancing another campaign must retain the released old Mission clock and counters');
}
console.log('[round-budget] raw pre-deadline settlement only; published projection and released old history remain unchanged');
