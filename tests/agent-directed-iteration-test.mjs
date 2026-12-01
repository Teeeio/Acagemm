import assert from 'node:assert/strict';
import { normalizeIterationPolicy, captureCandidateRun, createCandidateEvidenceView, mergeCandidateEvidenceView,
  inspectCandidateCapacity, prepareAgentDirectedRound, wrapCandidateCommand, generationSnapshot } from '../client-runtime/agent-directed-iteration.mjs';
import { ensureRoundBudgetStarted } from '../client-runtime/round-budget-contract.mjs';
import { assertGenerationOnlyAction } from '../client-runtime/application/workflow-command-policy.mjs';
import { createPendingTestProgressService } from '../client-runtime/application/pending-test-progress-service.mjs';
import { createBenchmarkProjectionService } from '../client-runtime/application/benchmark-projection-service.mjs';
import { settlePendingFeedback } from '../client-runtime/pending-feedback.mjs';
import { canonicalJson } from '../client-runtime/execution-package-contract.mjs';
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const now = Date.now();
const mission = { id: 'same-operator', iterationPolicy: normalizeIterationPolicy({ kind: 'agent-directed-v1', scheduling: 'async', maxInFlight: 2 }) };
const state = { activeMissionId: mission.id, missions: [mission], iterationStats: { round: 0 },
  agent: { runId: 'generation-1', status: 'completed', resourceRelease: { confirmed: true } },
  baseline: { status: 'complete' }, benchmark: { status: 'idle' }, candidateEvaluations: [{ id: 'v1', patchDigest: 'v1-sha' }],
  appliedCandidateId: 'v1', currentBest: { candidateId: 'verified-parent' }, runtimeEvents: [], missionPaused: false };
ensureRoundBudgetStarted(state, { nowMs: now });
const originalClock = structuredClone(state.iterationStats.roundBudget);
{
  const original = { iterationStats: { candidateRuns: [{ sourceRunId: 'failed-original',
    pendingFeedback: { sourceRunId: 'failed-original', taskId: 'failed-task', outcome: 'reject', status: 'ready',
      settledAt: new Date(now).toISOString(), experienceCollection: { records: ['audit-only'] } },
    benchmark: { status: 'failed', result: { error: { code: 'OPERATOR_CORRECTNESS_MISMATCH', message: 'absolute difference exceeds tolerance' },
      correctness: { passed: false, failedCaseName: 'representative-pattern-4', failure: { maxDiff: 0.5 },
        caseResults: [{ case: 'representative-pattern-4', passed: false }],
        coverage: { requiredCases: 24, executedCases: 13, passedCases: 12, skippedCases: 11, complete: false } } } },
    decisionReview: { status: 'resolved', recommendation: 'reject', gate: { rules: ['audit-only'] } } }] } };
  const before = canonicalJson(original), snapshot = generationSnapshot(original), feedback = snapshot.knownFeedback[0];
  assert.equal(feedback.experienceCollection, undefined); assert.equal(feedback.decisionReview, undefined);
  assert.equal(feedback.testObservation.correctness.caseResults, undefined);
  assert.equal(feedback.testObservation.correctness.failedCaseName, 'representative-pattern-4');
  assert.deepEqual(feedback.testObservation.correctness.failure, { maxDiff: 0.5 });
  assert.equal(feedback.testObservation.correctness.coverage.complete, false);
  assert.equal(feedback.performance, undefined, 'failed correctness without measurements has no performance curve value');
  assert.equal(snapshot.projection.originals, 'iterationStats.candidateRuns');
  assert.ok(snapshot.projection.omitted.some(value => value.includes('case rows')));
  feedback.testObservation.error.message = 'later changed snapshot';
  assert.equal(canonicalJson(original), before, 'projection and later consumers never rewrite original candidate evidence');
  const incomplete = [{ profile: 'primary', metric: 'kernel_sum_mean_us', unit: 'us', value: null, comparisonUsable: false },
    { profile: 'small', metric: 'kernel_sum_mean_us', unit: 'us' }];
  original.iterationStats.candidateRuns[0].benchmark.result.benchmark = incomplete;
  assert.deepEqual(generationSnapshot(original).knownFeedback[0].performance,
    { metric: 'kernel_sum_mean_us', unit: 'us', profiles: [{ profile: 'primary', value: null, comparisonUsable: false }, { profile: 'small' }] },
    'null, unusable and absent measurements stay distinct; a curve point is never invented');
  incomplete[1].unit = 'ms';
  assert.deepEqual(generationSnapshot(original).knownFeedback[0].performance, { profiles: incomplete },
    'different original units remain per profile and are never silently combined');
  const preparation = original.iterationStats.candidateRuns[0];
  preparation.pendingFeedback = { ...preparation.pendingFeedback, taskId: null, source: 'preparation', advisoryOnly: true, outcome: null };
  preparation.benchmark.purpose = 'baseline';
  assert.equal(generationSnapshot(original).knownFeedback[0].performance, undefined,
    'a preparation-only candidate cannot inherit the previous standalone baseline curve');
}
const frozen = { missionId: mission.id, sourceRunId: 'generation-1', candidateId: 'v1', patchDigest: 'v1-sha',
  manifestDigest: 'manifest-1', roundId: originalClock.roundId, files: [] };
captureCandidateRun(state, frozen);
assert.equal(inspectCandidateCapacity(state).active, 1);
assert.doesNotThrow(() => assertGenerationOnlyAction(state, 'run'));
const nextClock = prepareAgentDirectedRound(state, now + 500);
assert.equal(nextClock.roundNumber, 2);
assert.deepEqual(state.iterationStats.candidateRuns[0].originalRoundBudget, originalClock);
state.agent = { runId: 'generation-2', status: 'running', resourceRelease: { confirmed: false, status: 'active' } };
state.appliedCandidateId = 'v2'; state.iterationStats.roundBudget = nextClock;
assert.equal(inspectCandidateCapacity(state).active, 2);
assert.throws(() => assertGenerationOnlyAction(state, 'run'), { code: 'CANDIDATE_CAPACITY_FULL' });
const newerAgent = structuredClone(state.agent);
const view = createCandidateEvidenceView(state, frozen.manifestDigest);
assert.equal(view.agent.runId, 'generation-1');
assert.deepEqual(view.iterationStats.roundBudget, originalClock);
view.agent.status = 'completed'; view.missionPaused = true; view.appliedCandidateId = 'v1';
view.iterationStats.pendingFeedback = { status: 'ready', settledAt: new Date(now + 600).toISOString(), manifestDigest: frozen.manifestDigest };
view.benchmark = { status: 'complete', resourceRelease: { confirmed: true } };
view.currentBest = { candidateId: 'v1', value: 2 };
view.runtimeEvents.push({ eventId: 'original-feedback', type: 'candidate.result' });
mergeCandidateEvidenceView(state, view, frozen.manifestDigest);
assert.deepEqual(state.agent, newerAgent);
assert.equal(state.appliedCandidateId, 'v2'); assert.equal(state.missionPaused, false);
assert.deepEqual(state.iterationStats.roundBudget, nextClock);
assert.equal(state.currentBest.candidateId, 'v1');
assert.equal(inspectCandidateCapacity(state).active, 1);
mergeCandidateEvidenceView(state, view, frozen.manifestDigest);
assert.equal(state.runtimeEvents.length, 1); assert.equal(state.runHistory.length, 1);
state.iterationStats.candidateRuns[0].benchmark.resourceRelease = { confirmed: false, status: 'unconfirmed' };
assert.equal(inspectCandidateCapacity(state).active, 2, 'unknown release retains capacity even with terminal feedback');

const calls = [];
const command = wrapCandidateCommand({
  prepare: async ({ state: v }) => { calls.push(v.agent.runId); return { payload: { manifestDigest: frozen.manifestDigest } }; },
  recover: async ({ state: v }) => { calls.push(v.agent.runId); return { status: 'unknown' }; },
  validateApply: async ({ state: v }) => { calls.push(v.agent.runId); },
  isApplied: v => v.iterationStats.pendingFeedback?.status === 'ready',
  apply: v => { v.agent = {}; v.missionPaused = true; },
});
await command.prepare({ state, body: { pendingManifestDigest: frozen.manifestDigest } });
await command.recover({ state, intent: { feedbackPayload: { manifestDigest: frozen.manifestDigest } } });
await command.validateApply({ state, payload: { manifestDigest: frozen.manifestDigest } });
assert.deepEqual(calls, ['generation-1', 'generation-1', 'generation-1']);
assert.equal(command.isApplied(state, { manifestDigest: frozen.manifestDigest }), true);
command.apply(state, { manifestDigest: frozen.manifestDigest });
assert.deepEqual(state.agent, newerAgent); assert.equal(state.missionPaused, false);

assert.equal(normalizeIterationPolicy(null), null);
assert.deepEqual(normalizeIterationPolicy({ kind: 'agent-directed-v1', scheduling: 'sync', maxInFlight: 1 }).maxInFlight, 1);
for (const raw of [{ kind: 'agent-directed-v1', scheduling: 'sync', maxInFlight: 2 }, { kind: 'agent-directed-v1', scheduling: 'async', maxInFlight: 1 }, {}])
  assert.throws(() => normalizeIterationPolicy(raw), { code: 'INVALID_ITERATION_POLICY', status: 400 });

const automatic = structuredClone(state);
automatic.agent = structuredClone(automatic.iterationStats.candidateRuns[0].originalAgent);
automatic.iterationStats.candidateRuns[0].benchmark.resourceRelease = { confirmed: true };
automatic.iterationStats.generationStartRunIds = ['generation-1'];
automatic.missions[0].testScenario = { fixedRounds: 2 };
automatic.iterationStats.loopStatus = 'running';
let starts = 0;
const progress = createPendingTestProgressService({
  missionState: { mergeMissionRuntimeView: (_current, view) => view },
  benchmarkProjection: { project: async () => { throw new Error('settled candidate must not be reprojected'); } },
  journal: {}, registry: {}, persistState: async value => value,
  executeCommand: async ({ state: current, type, saveState }) => {
    assert.equal(type, 'runs'); starts++;
    current.agent = { runId: 'generation-2', status: 'running', resourceRelease: { confirmed: false, status: 'active' } };
    current.iterationStats.generationStartRunIds.push('generation-2');
    return { state: await saveState(current), status: 'applied' };
  },
});
const advanced = await progress.advance({ state: automatic, allowStart: false });
assert.equal(starts, 1, 'busy GPU can admit the next CPU generation through the existing Run command');
await progress.advance({ state: advanced.state, allowStart: false });
assert.equal(starts, 1, 'an active Agent is never restarted by another timer tick');
assert.throws(() => assertGenerationOnlyAction(advanced.state, 'run'), { code: 'GENERATION_LIMIT_REACHED' });
const finalScope = structuredClone(advanced.state);
finalScope.agent = { ...finalScope.agent, status: 'failed', resourceRelease: { confirmed: true } };
finalScope.iterationStats.candidateRuns[0].benchmark.resourceRelease = { confirmed: false, status: 'pending' };
const heldScope = await progress.advance({ state: finalScope, allowStart: false });
assert.notEqual(heldScope.state.iterationStats.loopStatus, 'completed', 'generation limit does not release an original device owner');
heldScope.state.iterationStats.candidateRuns[0].benchmark.resourceRelease = { confirmed: true };
const closedScope = await progress.advance({ state: heldScope.state, allowStart: false });
assert.equal(closedScope.state.iterationStats.loopStatus, 'completed');
assert.equal(closedScope.state.iterationStats.loopStatusReason, 'generation_limit_reached');
assert.equal(closedScope.state.runtimeEvents.at(-1).payload.goalAchieved, null);
await progress.advance({ state: closedScope.state, allowStart: false });
assert.equal(starts, 1, 'failed actual generation consumes its cap and cannot be repeated');

const twoFrozen = structuredClone(state);
twoFrozen.agent = structuredClone(twoFrozen.iterationStats.candidateRuns[0].originalAgent);
twoFrozen.iterationStats.candidateRuns[0] = { ...twoFrozen.iterationStats.candidateRuns[0],
  benchmark: { status: 'idle' }, pendingTest: null, pendingFeedback: null };
const secondFrozen = structuredClone(twoFrozen.iterationStats.candidateRuns[0]);
secondFrozen.manifestDigest = secondFrozen.frozenCandidate.manifestDigest = 'manifest-2';
secondFrozen.sourceRunId = secondFrozen.originalAgent.runId = secondFrozen.frozenCandidate.sourceRunId = 'generation-2';
twoFrozen.iterationStats.candidateRuns.push(secondFrozen);
let submitted = 0;
const oneSubmission = createPendingTestProgressService({
  missionState: { mergeMissionRuntimeView: (_current, view) => view }, benchmarkProjection: {},
  journal: {}, registry: {}, persistState: async value => value,
  executeCommand: async ({ state: current, type }) => { assert.equal(type, 'start-benchmark'); submitted++; return { state: current, status: 'applied' }; },
});
await oneSubmission.advance({ state: twoFrozen, allowGeneration: false });
assert.equal(submitted, 1, 'one advance admits at most one new test; other frozen candidates retain their original slot');
// PREPARED, NOT RUN. Insert in tests/agent-directed-iteration-test.mjs immediately
// after the oneSubmission assertion (observed line 161). Reuses twoFrozen.
// Only existing in-memory service ports are stubbed; no model/device executes.
{
  const input = structuredClone(twoFrozen);
  input.iterationStats.loopStatus = 'running';
  const [rejected, running] = input.iterationStats.candidateRuns;
  running.benchmark = { status: 'running', testTaskId: 'already-submitted-task',
    resourceRelease: { confirmed: false, status: 'active' } };
  running.pendingTest = { manifestDigest: running.manifestDigest, status: 'candidate_running' };
  let finishExisting = false, testStarts = 0, projections = 0, settlements = 0;
  const service = createPendingTestProgressService({
    missionState: { mergeMissionRuntimeView: (_current, view) => view },
    persistState: async value => value, journal: {}, registry: {},
    benchmarkProjection: { project: async ({ state: evidence }) => {
      assert.equal(evidence.benchmark.testTaskId, 'already-submitted-task'); projections++;
      if (!finishExisting) return { state: evidence, changed: false };
      evidence.benchmark.status = 'complete'; evidence.benchmark.resourceRelease = { confirmed: true };
      evidence.iterationStats.pendingTest.status = 'results_ready';
      return { state: evidence, changed: true };
    } },
    executeCommand: async ({ state: current, type, body }) => {
      if (type === 'start-benchmark') {
        assert.equal(body.pendingManifestDigest, rejected.manifestDigest); testStarts++;
        throw Object.assign(new Error('Original preparation failure, not a new execution'), {
          code: 'PACKAGE_PREPARATION_REJECTED', resourceRelease: { confirmed: true, status: 'released' },
          details: { preparationId: 'original-preparation', candidateSourceRunId: rejected.sourceRunId } });
      }
      assert.equal(type, 'settle-pending-candidate');
      assert.equal(body.manifestDigest, running.manifestDigest); settlements++;
      const record = current.iterationStats.candidateRuns.find(item => item.manifestDigest === body.manifestDigest);
      record.pendingFeedback = { status: 'ready', manifestDigest: record.manifestDigest,
        sourceRunId: record.sourceRunId, taskId: record.benchmark.testTaskId, outcome: null };
      return { state: current, status: 'applied' };
    },
  });
  const first = await service.advance({ state: input, allowGeneration: false });
  assert.equal(testStarts, 1); assert.equal(projections, 1); assert.equal(settlements, 0);
  const rejectedAfter = first.state.iterationStats.candidateRuns.find(item => item.manifestDigest === rejected.manifestDigest);
  assert.equal(rejectedAfter.pendingTest.status, 'blocked');
  assert.equal(rejectedAfter.pendingTest.error.candidateSourceRunId, rejected.sourceRunId);
  assert.equal(first.state.iterationStats.loopStatus, 'needs_human');
  const failureEvents = first.state.runtimeEvents.filter(event => event.type === 'loop.candidate_preparation_failed').length;
  assert.equal(failureEvents, 1);
  finishExisting = true;
  const second = await service.advance({ state: first.state, allowGeneration: false });
  assert.equal(testStarts, 1, 'A later tick cannot prepare the same released failed candidate again');
  assert.equal(projections, 2); assert.equal(settlements, 1, 'The already submitted task still projects and settles');
  assert.equal(second.state.runtimeEvents.filter(event => event.type === 'loop.candidate_preparation_failed').length, failureEvents);
  await service.advance({ state: second.state, allowGeneration: false });
  assert.equal(testStarts, 1); assert.equal(projections, 2); assert.equal(settlements, 1);
}

{
  const input = structuredClone(twoFrozen), mission = input.missions[0];
  mission.executionMode = 'generate-only';
  mission.iterationPolicy = { kind: 'agent-directed-v1', scheduling: 'async', maxInFlight: 3 };
  mission.testScenario = { fixedRounds: 18 };
  input.missionPaused = mission.missionPaused = false;
  input.missionBudgetStartedAt = new Date().toISOString(); input.missionBudgetMs = 240000;
  input.iterationStats.loopStatus = 'running';
  input.iterationStats.generationStartRunIds = ['generation-1', 'generation-2'];
  const [settled, running] = input.iterationStats.candidateRuns;
  settled.pendingFeedback = { status: 'ready', manifestDigest: settled.manifestDigest, outcome: null };
  settled.benchmark = { status: 'complete', resourceRelease: { confirmed: true } };
  running.benchmark = { status: 'running', testTaskId: 'draining-original-task',
    resourceRelease: { confirmed: false, status: 'active' } };
  running.pendingTest = { manifestDigest: running.manifestDigest, status: 'candidate_running' };
  input.agent = structuredClone(running.originalAgent);
  let phase = 'running', commands = 0, projections = 0;
  const actualStarts = structuredClone(input.iterationStats.generationStartRunIds);
  const originalClocks = input.iterationStats.candidateRuns.map(item => structuredClone(item.originalRoundBudget));
  const service = createPendingTestProgressService({
    missionState: { mergeMissionRuntimeView: (_current, view) => view },
    persistState: async value => value, journal: {}, registry: {},
    benchmarkProjection: { project: async ({ state: evidence }) => {
      assert.equal(evidence.benchmark.testTaskId, 'draining-original-task'); projections++;
      if (phase === 'running') return { state: evidence, changed: false };
      evidence.benchmark.status = 'complete';
      evidence.benchmark.resourceRelease = { confirmed: phase === 'released', status: phase };
      evidence.iterationStats.pendingTest.status = 'results_ready';
      return { state: evidence, changed: true };
    } },
    executeCommand: async ({ state: current, type, body }) => {
      assert.equal(type, 'settle-pending-candidate', 'No new generation or test is admitted during budget draining');
      assert.equal(body.manifestDigest, running.manifestDigest); commands++;
      const record = current.iterationStats.candidateRuns.find(item => item.manifestDigest === body.manifestDigest);
      record.pendingFeedback = { status: 'ready', manifestDigest: record.manifestDigest,
        sourceRunId: record.sourceRunId, taskId: record.benchmark.testTaskId, outcome: null };
      return { state: current, status: 'applied' };
    },
  });
  const first = await service.advance({ state: input, allowStart: false });
  assert.equal(first.state.iterationStats.generationStopReason, 'generation_test_reserve_exhausted');
  assert.equal(first.state.iterationStats.loopStatus, 'draining');
  assert.deepEqual(first.state.iterationStats.generationStartRunIds, actualStarts);
  assert.equal(commands, 0);
  phase = 'unconfirmed';
  const held = await service.advance({ state: first.state, allowStart: false });
  assert.equal(held.state.iterationStats.loopStatus, 'draining', 'A terminal-looking task without release cannot close the scope');
  assert.equal(commands, 0);
  phase = 'released';
  const closed = await service.advance({ state: held.state, allowStart: false });
  assert.equal(commands, 1); assert.equal(projections, 3);
  assert.equal(closed.state.iterationStats.loopStatus, 'needs_human');
  assert.equal(closed.state.iterationStats.loopStatusReason, 'generation_test_reserve_exhausted');
  assert.equal(closed.state.iterationStats.generationStopReason, 'generation_test_reserve_exhausted');
  assert.notEqual(closed.state.iterationStats.loopStatusReason, 'generation_limit_reached');
  assert.deepEqual(closed.state.iterationStats.generationStartRunIds, actualStarts);
  assert.equal(closed.state.missions[0].testScenario.fixedRounds, 18, 'Unused attempts are not filled or reallocated');
  assert.deepEqual(closed.state.iterationStats.candidateRuns.map(item => item.originalRoundBudget), originalClocks);
  const events = closed.state.runtimeEvents.length;
  await service.advance({ state: closed.state, allowStart: false });
  assert.equal(commands, 1); assert.equal(closed.state.runtimeEvents.length, events);
}


const expiredBase = structuredClone(twoFrozen);
expiredBase.iterationStats.candidateRuns = [expiredBase.iterationStats.candidateRuns[0]];
expiredBase.iterationStats.loopStatus = 'running';
expiredBase.missions[0].testScenario = { fixedRounds: 2 };
expiredBase.iterationStats.generationStartRunIds = ['generation-1'];
const expiredRecord = expiredBase.iterationStats.candidateRuns[0];
const expiredClock = structuredClone(expiredRecord.originalRoundBudget);
expiredClock.startedAt = new Date(now - 16 * 60000).toISOString();
expiredClock.deadlineAt = new Date(Date.parse(expiredClock.startedAt) + expiredClock.budgetMs).toISOString();
expiredRecord.originalRoundBudget = expiredClock;
expiredRecord.frozenCandidate.createdAt = new Date(now - 15 * 60000).toISOString();
const expiryProgress = createPendingTestProgressService({
  missionState: { mergeMissionRuntimeView: (_current, value) => value },
  benchmarkProjection: { project: async ({ state: current }) => ({ state: current, changed: false }) },
  journal: {}, registry: {}, persistState: async value => value,
  executeCommand: async () => { throw new Error('expiry retirement must not submit any task'); },
});
for (const kind of ['no-task', 'released-baseline', 'unreleased-baseline', 'wrong-baseline', 'wrong-round', 'unknown-effect']) {
  const current = structuredClone(expiredBase), run = current.iterationStats.candidateRuns[0];
  if (kind.includes('baseline')) {
    run.pendingTest = { manifestDigest: run.manifestDigest, status: 'baseline_complete', baseline: { taskId: 'baseline-task', runId: 'baseline-run' } };
    run.benchmark = { purpose: 'baseline', pendingManifestDigest: run.manifestDigest, status: 'complete',
      testTaskId: 'baseline-task', runId: 'baseline-run', resourceRelease: { confirmed: true },
      submittedAt: new Date(now - 14 * 60000).toISOString(), executionStartedAt: new Date(now - 13 * 60000).toISOString() };
    run.baseline = { status: 'complete', evidence: { runId: 'baseline-run' } };
    if (kind === 'unreleased-baseline') run.benchmark.resourceRelease = { confirmed: false, status: 'unconfirmed' };
    if (kind === 'wrong-baseline') run.pendingTest.baseline.taskId = 'other-task';
  }
  if (kind === 'wrong-round') run.frozenCandidate.roundId = 'other-round';
  if (kind === 'unknown-effect') current.workflowRecovery = { commandRecovery: { status: 'blocked' } };
  const result = await expiryProgress.advance({ state: current, allowStart: false, allowGeneration: false });
  const actual = result.state.iterationStats.candidateRuns[0];
  assert.deepEqual(actual.originalRoundBudget, expiredClock, 'expiry retirement does not renew or rewrite the original clock');
  if (['no-task', 'released-baseline'].includes(kind)) {
    assert.equal(actual.status, 'expired'); assert.equal(actual.pendingFeedback.status, 'deferred');
    assert.equal(actual.pendingFeedback.outcome, null); assert.equal(actual.pendingFeedback.accounting, null);
    assert.equal(actual.pendingFeedback.deadlineAt, expiredClock.deadlineAt);
    assert.ok(actual.pendingFeedback.waitAfterFreezeMs >= 15 * 60000);
    assert.equal(actual.pendingFeedback.baselineQueueWaitMs, kind === 'released-baseline' ? 60000 : null);
    assert.equal(inspectCandidateCapacity(result.state).active, 0, 'only proved no-task/released original task frees its logical slot');
    assert.notEqual(result.state.iterationStats.loopStatus, 'needs_human');
    const replay = await expiryProgress.advance({ state: result.state, allowStart: false, allowGeneration: false });
    assert.equal(replay.changed, false, 'expired feedback is not recreated by a later timer tick');
  } else {
    assert.equal(actual.pendingFeedback, null, `${kind} cannot invent release or an expiry disposition`);
    assert.equal(inspectCandidateCapacity(result.state).active, 1);
    if (kind !== 'unreleased-baseline') assert.equal(result.state.iterationStats.loopStatus, 'needs_human');
  }
}
const expiryContinues = structuredClone(expiredBase);
const expiryNext = await progress.advance({ state: expiryContinues, allowStart: false });
assert.equal(expiryNext.state.agent.runId, 'generation-2', 'a released expired branch permits the next admitted same-Mission generation');
assert.equal(starts, 2);
const expiryFinal = structuredClone(expiredBase);
expiryFinal.missions[0].testScenario.fixedRounds = 1;
const expiryClosed = await expiryProgress.advance({ state: expiryFinal, allowStart: false, allowGeneration: false });
assert.equal(expiryClosed.state.iterationStats.loopStatus, 'completed', 'an expired never-submitted candidate can close the reached generation cap');

for (const purpose of ['baseline', 'candidate']) {
  const evidence = createCandidateEvidenceView(state, frozen.manifestDigest);
  const candidate = { id: frozen.candidateId, digest: frozen.patchDigest, sourceRunId: frozen.sourceRunId };
  const snapshot = { taskId: 'original-task', status: purpose === 'baseline' ? 'failed' : 'completed',
    resourceRelease: { confirmed: true },
    payload: { missionId: mission.id, requestId: 'original-test', purpose, candidate },
    ...(purpose === 'baseline' ? { error: { code: 'BASELINE_FAILED', message: 'fixture failure' } }
      : { result: { status: 'screened_out', funnel: { reason: 'quick_performance_screened_out', advisoryOnly: true,
        ratio: 1.7, profile: 'primary', prefix: { correctnessCases: 4, warmup: 2, repeats: 10 } } } }) };
  evidence.benchmark = { purpose, testTaskId: snapshot.taskId, runId: snapshot.payload.requestId,
    pendingManifestDigest: frozen.manifestDigest, candidate, status: purpose === 'baseline' ? 'failed' : 'complete',
    resourceRelease: { confirmed: true }, snapshotFingerprint: canonicalJson(snapshot) };
  evidence.iterationStats.pendingTest = { manifestDigest: frozen.manifestDigest,
    status: purpose === 'baseline' ? 'failed' : 'results_ready',
    [purpose]: { taskId: snapshot.taskId, runId: snapshot.payload.requestId } };
  evidence.iterationStats.pendingFeedback = null;
  const binding = { missionId: mission.id, manifestDigest: frozen.manifestDigest };
  const beforeBest = structuredClone(evidence.currentBest);
  if (purpose === 'baseline') {
    const successfulBaseline = structuredClone(evidence);
    successfulBaseline.iterationStats.pendingTest.status = 'baseline_complete';
    assert.throws(() => settlePendingFeedback(successfulBaseline, snapshot, binding), { code: 'PENDING_TEST_SETTLEMENT_INVALID' });
  } else {
    const wrongReceipt = structuredClone(snapshot);
    wrongReceipt.payload.candidate.id = 'other-candidate';
    assert.throws(() => settlePendingFeedback(structuredClone(evidence), wrongReceipt, binding), { code: 'PENDING_TEST_RECEIPT_MISMATCH' });
  }
  settlePendingFeedback(evidence, snapshot, binding);
  assert.equal(evidence.iterationStats.pendingFeedback.reason, purpose === 'baseline' ? 'baseline_test_failed' : 'screened_out');
  assert.equal(evidence.iterationStats.pendingFeedback.outcome, null);
  assert.equal(evidence.iterationStats.pendingFeedback.accounting, null);
  if (purpose === 'candidate') assert.deepEqual(evidence.iterationStats.pendingFeedback.funnel, snapshot.result.funnel);
  assert.deepEqual(evidence.currentBest, beforeBest, 'failed baseline and weak screen cannot produce a graded best');
}

const artifactRoot = await realpath(await mkdtemp(path.join(os.tmpdir(), 'agent-directed-artifacts-')));
try {
  const projection = createBenchmarkProjectionService({
    operatorTestQueue: { get: async taskId => ({ taskId, status: 'completed', result: { benchmark: [{ value: taskId }] } }) },
    applyOperatorTestSnapshot: (current, snapshot) => { current.benchmark = { ...current.benchmark, status: 'complete', result: snapshot.result }; },
    artifactDirForMission: () => artifactRoot, mkdir, writeFile, path,
  });
  for (const taskId of ['original-task', 'next-task']) {
    const evidence = createCandidateEvidenceView(state, frozen.manifestDigest);
    evidence.benchmark = { status: 'running', testTaskId: taskId };
    const projected = await projection.project({ state: evidence });
    assert.equal(projected.changed, true);
    assert.equal(projected.state.benchmark.artifacts.root, path.join(artifactRoot, 'candidate-tests', frozen.manifestDigest, taskId));
  }
  const first = JSON.parse(await readFile(path.join(artifactRoot, 'candidate-tests', frozen.manifestDigest, 'original-task', 'benchmark.json'), 'utf8'));
  assert.equal(first[0].value, 'original-task', 'later result cannot overwrite earlier candidate/test artifacts');
} finally {
  const parent = await realpath(os.tmpdir());
  assert.equal(path.dirname(artifactRoot), parent);
  assert.ok(path.basename(artifactRoot).startsWith('agent-directed-artifacts-'));
  await rm(artifactRoot, { recursive: true, force: true });
}
console.log('PASS agent-directed candidate isolation, original clocks, window ownership, late feedback and recovery view; CPU contracts only');
