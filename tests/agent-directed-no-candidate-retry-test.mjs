// Independent regression contract for the completed/no-candidate dispatch gap.
// Provider and queue effect ports below are CPU fixtures, never hardware evidence.
import assert from 'node:assert/strict';
import { createPendingTestProgressService } from '../client-runtime/application/pending-test-progress-service.mjs';
import { assertGenerationOnlyAction } from '../client-runtime/application/workflow-command-policy.mjs';
import { captureCandidateRun, inspectCandidateCapacity, prepareAgentDirectedRound } from '../client-runtime/agent-directed-iteration.mjs';
import { ROUND_BUDGET_MS } from '../client-runtime/round-budget-contract.mjs';

const originalNow = Date.now;
const now = Date.parse('2030-01-01T12:00:00.000Z');
const jsonClone = value => JSON.parse(JSON.stringify(value));
const noCandidate = runId => ({ runId, roundId: 'no-candidate-m:round:1', status: 'completed',
  runtimeKind: 'claude-code', resourceRelease: { confirmed: true, status: 'confirmed' },
  currentAction: null, result: { format: 'text-fallback', candidates: [], patch: null,
    summary: 'No new implementation was proposed.', candidateGeneration: { rawCandidateCount: null } },
  candidateValidation: { passed: null, code: 'CLAUDE_CANDIDATE_NOT_PROPOSED',
    classification: 'task_contract_unmet', declaredCandidateCount: 0, patchProvided: false } });
const emptyEvent = runId => ({ eventId: `empty-${runId}`, type: 'candidate.not_proposed',
  payload: { runId, classification: 'task_contract_unmet', format: 'text-fallback' } });

function makeState({ starts = 1, remainingMs = ROUND_BUDGET_MS, mode = 'async', maxInFlight = 2 } = {}) {
  const startedAt = new Date(now - ROUND_BUDGET_MS + remainingMs).toISOString();
  const mission = { id: 'no-candidate-m', projectId: 'no-candidate-p', status: 'running',
    goal: 'Optimize the original fixed operator without changing its oracle or test specification.',
    executionMode: 'generate-only', iterationPolicy: { kind: 'agent-directed-v1', scheduling: mode, maxInFlight },
    testScenario: { fixedRounds: 18 } };
  const runId = `generation-${starts}`;
  return { stateVersion: 1, activeMissionId: mission.id, activeProjectId: mission.projectId,
    missions: [mission], stage: 'diagnosis', missionPaused: false,
    missionBudgetStartedAt: new Date(now - 1000).toISOString(), missionBudgetMs: 9000000,
    agent: noCandidate(runId), researchAgent: { status: 'idle' }, baseline: { status: 'complete' },
    benchmark: { status: 'idle' }, candidateEvaluations: [], runHistory: [], failureRecords: [],
    currentBest: { candidateId: 'retained-parent', candidateDigest: `sha256:${'a'.repeat(64)}`, value: null },
    runtimeEvents: [emptyEvent(runId)], auditEvents: [], workflowRecovery: {},
    iterationStats: { round: 0, loopStatus: 'running', candidateRuns: [],
      generationStartRunIds: Array.from({ length: starts }, (_, i) => `generation-${i + 1}`),
      roundBudget: { roundId: `${mission.id}:round:1`, roundNumber: 1, startedAt,
        deadlineAt: new Date(now + remainingMs).toISOString(), budgetMs: ROUND_BUDGET_MS, status: 'active' } } };
}

function fixtureService({ failStart = false, failPersist = false } = {}) {
  const calls = [], projected = [], persisted = [];
  let drain = false;
  const service = createPendingTestProgressService({
    missionState: { mergeMissionRuntimeView: (_state, view) => view }, journal: {}, registry: {},
    persistState: async state => {
      persisted.push(jsonClone(state));
      if (failPersist) throw new Error('Injected crash after state persistence but before journal append.');
      return state;
    },
    benchmarkProjection: { project: async ({ state }) => {
      projected.push(state.benchmark.testTaskId);
      if (!drain) return { state, changed: false };
      state.benchmark.status = 'complete'; state.benchmark.resourceRelease = { confirmed: true, status: 'confirmed' };
      state.iterationStats.pendingTest.status = 'results_ready';
      return { state, changed: true };
    } },
    executeCommand: async ({ state, type, body, saveState }) => {
      calls.push({ type, body: jsonClone(body), sourceRunId: state.agent?.runId,
        budget: jsonClone(state.iterationStats.roundBudget) });
      if (type === 'settle-pending-candidate') {
        const record = state.iterationStats.candidateRuns.find(row => row.manifestDigest === body.manifestDigest);
        assert.ok(record, 'Settlement must name the original immutable candidate.');
        record.pendingFeedback = { status: 'ready', sourceRunId: record.sourceRunId,
          manifestDigest: record.manifestDigest, taskId: record.benchmark.testTaskId,
          settledAt: new Date(now).toISOString(), outcome: null };
        record.status = 'settled';
        return { status: 'applied', state };
      }
      assert.equal(type, 'runs', 'No replacement test, relay or alternate workflow is allowed.');
      assertGenerationOnlyAction(state, 'run');
      if (failStart) throw Object.assign(new Error('Original provider effect is unknown.'), { code: 'COMMAND_RECOVERY_PENDING' });
      const budget = prepareAgentDirectedRound(state, now);
      const runId = `fixture-actual-start-${calls.filter(row => row.type === 'runs').length}`;
      state.iterationStats.roundBudget = budget;
      state.iterationStats.generationStartRunIds.push(runId);
      state.agent = { ...state.agent, runId, roundId: budget.roundId, status: 'running',
        resourceRelease: { confirmed: false, status: 'active' }, candidateValidation: null, result: null };
      return { status: 'applied', state: await saveState(state) };
    },
  });
  return { service, calls, persisted, projected, completeOriginalTask: () => { drain = true; } };
}
const startsIn = fixture => fixture.calls.filter(row => row.type === 'runs').length;
const stopReason = state => `${state.iterationStats.loopStatusReason || ''} ${state.iterationStats.generationStopReason || ''}`;
const assertExplicitEmptyStop = state => {
  assert.equal(state.iterationStats.loopStatus, 'needs_human');
  assert.match(stopReason(state), /no_candidate/);
  assert.notEqual(state.iterationStats.loopStatusReason, 'generation_limit_reached');
};

Date.now = () => now;
try {
  for (const [mode, maxInFlight] of [['sync', 1], ['async', 2], ['async', 3]]) {
    let state = makeState({ mode, maxInFlight });
    const fixture = fixtureService(), clock = jsonClone(state.iterationStats.roundBudget);
    const sourceEvent = jsonClone(state.runtimeEvents[0]), parent = jsonClone(state.currentBest);
    state = (await fixture.service.advance({ state, allowStart: false })).state;
    assert.equal(startsIn(fixture), 1, `${mode}/${maxInFlight}: first empty result admits exactly one CPU retry.`);
    assert.deepEqual(state.iterationStats.roundBudget, clock);
    assert.equal(state.missionBudgetStartedAt, new Date(now - 1000).toISOString());
    assert.equal(state.iterationStats.generationStartRunIds.length, 2, 'A retry consumes an actual generation start.');
    assert.ok(fixture.calls[0].body.goal.includes(state.missions[0].goal), 'Correction retains the full original goal.');
    assert.notEqual(fixture.calls[0].body.goal, state.missions[0].goal, 'Retry must add corrective context.');
    assert.match(fixture.calls[0].body.goal, /candidate|候选/i);
    assert.deepEqual(state.currentBest, parent);
    assert.ok(state.runtimeEvents.some(event => JSON.stringify(event) === JSON.stringify(sourceEvent)));
    state = jsonClone(state);
    await fixture.service.advance({ state, allowStart: false });
    assert.equal(startsIn(fixture), 1, 'JSON restart while the retry runs cannot launch it twice.');
    state.agent = noCandidate(state.agent.runId);
    state.runtimeEvents.push(emptyEvent(state.agent.runId));
    state = (await fixture.service.advance({ state, allowStart: false })).state;
    assertExplicitEmptyStop(state);
    assert.match(stopReason(state), /no_candidate_retry_exhausted/);
    assert.deepEqual(state.iterationStats.roundBudget, clock);
    state = jsonClone(state);
    for (let tick = 0; tick < 3; tick++) state = (await fixture.service.advance({ state })).state;
    assert.equal(startsIn(fixture), 1, 'A second empty result can never create a third actual generation.');
  }

  for (const firstStarts of [17, 18]) {
    let state = makeState({ starts: firstStarts });
    const fixture = fixtureService(), clock = jsonClone(state.iterationStats.roundBudget);
    state = (await fixture.service.advance({ state })).state;
    if (firstStarts === 17) {
      assert.equal(startsIn(fixture), 1); assert.equal(state.iterationStats.generationStartRunIds.length, 18);
      state.agent = noCandidate(state.agent.runId); state.runtimeEvents.push(emptyEvent(state.agent.runId));
      state = (await fixture.service.advance({ state: jsonClone(state) })).state;
    } else assert.equal(startsIn(fixture), 0, 'The eighteenth empty start cannot acquire a nineteenth start.');
    assertExplicitEmptyStop(state);
    assert.deepEqual(state.iterationStats.roundBudget, clock);
    assert.equal(state.iterationStats.generationStartRunIds.length, 18);
    assert.match(JSON.stringify(state.runtimeEvents), /no_candidate/);
  }

  for (const [remainingMs, expectedStarts] of [[301000, 1], [300999, 0], [0, 0], [-1, 0]]) {
    const state = makeState({ remainingMs }), fixture = fixtureService();
    const clock = jsonClone(state.iterationStats.roundBudget);
    const after = (await fixture.service.advance({ state })).state;
    assert.equal(startsIn(fixture), expectedStarts, `Original round remaining=${remainingMs}ms preserves five minutes plus one second.`);
    assert.deepEqual(after.iterationStats.roundBudget, clock);
  }
  for (const missionRemainingMs of [300999, 0, -1]) {
    const state = makeState(), fixture = fixtureService();
    state.missionBudgetMs = 1000000;
    state.missionBudgetStartedAt = new Date(now - state.missionBudgetMs + missionRemainingMs).toISOString();
    const missionStart = state.missionBudgetStartedAt, clock = jsonClone(state.iterationStats.roundBudget);
    const after = (await fixture.service.advance({ state })).state;
    assert.equal(startsIn(fixture), 0, 'Mission remaining time cannot be replenished by an active round.');
    assert.equal(after.missionBudgetStartedAt, missionStart); assert.deepEqual(after.iterationStats.roundBudget, clock);
  }

  for (const block of ['allowGeneration', 'paused', 'stopped', 'unreleased', 'unknown-journal']) {
    const state = makeState(), fixture = fixtureService();
    if (block === 'paused') state.missionPaused = state.missions[0].missionPaused = true;
    if (block === 'stopped') state.iterationStats.loopStatus = 'stopped';
    if (block === 'unreleased') state.agent.resourceRelease = { confirmed: false, status: 'unconfirmed' };
    if (block === 'unknown-journal') state.workflowRecovery.commandRecovery = { status: 'blocked', reason: 'unknown original effect' };
    const after = (await fixture.service.advance({ state, allowGeneration: block !== 'allowGeneration' })).state;
    assert.equal(startsIn(fixture), 0, `${block} cannot admit a retry.`);
    if (block === 'allowGeneration') {
      await fixture.service.advance({ state: after, allowGeneration: true });
      assert.equal(startsIn(fixture), 1, 'Observation alone does not consume the one permitted retry.');
    }
  }

  {
    const state = makeState(), fixture = fixtureService({ failStart: true });
    const first = await fixture.service.advance({ state });
    for (let tick = 0; tick < 3; tick++) await fixture.service.advance({ state: jsonClone(first.state) });
    assert.equal(startsIn(fixture), 1, 'A failed/ambiguous journaled startup is not retried by timer.');
    assert.equal(first.state.iterationStats.generationStartRunIds.length, 1, 'Unknown startup is not reported as a known actual generation.');
  }

  {
    const original = makeState(), interrupted = fixtureService({ failPersist: true });
    const starts = jsonClone(original.iterationStats.generationStartRunIds);
    const clock = jsonClone(original.iterationStats.roundBudget), originalRunId = original.agent.runId;
    await assert.rejects(interrupted.service.advance({ state: original }), /after state persistence but before journal append/);
    assert.equal(interrupted.persisted.length, 1, 'The retry intent was saved before the simulated interruption.');
    assert.equal(interrupted.calls.length, 0, 'No runs command or Provider effect occurred before the interruption.');
    const recovered = fixtureService();
    let state = jsonClone(interrupted.persisted[0]);
    for (let tick = 0; tick < 3; tick++) {
      state = (await recovered.service.advance({ state: jsonClone(state), allowStart: false })).state;
      assert.equal(state.agent.runId, originalRunId);
      assert.deepEqual(state.iterationStats.generationStartRunIds, starts);
      assert.deepEqual(state.iterationStats.roundBudget, clock);
      assert.equal(state.iterationStats.generationStopReason, 'no_candidate_retry_dispatch_unconfirmed');
      assert.notEqual(state.iterationStats.generationStopReason, 'no_candidate_retry_exhausted', 'A saved intent is not a second completed generation.');
    }
    assert.equal(startsIn(recovered), 0, 'Restart cannot blindly dispatch the original unknown retry intent.');
    assert.equal(recovered.calls.length, 0, 'No task cancellation, submission or alternate command is introduced.');
  }

  {
    let state = makeState({ starts: 2 }), fixture = fixtureService();
    const oldClock = jsonClone(state.iterationStats.roundBudget);
    state.iterationStats.round = 1;
    state.iterationStats.roundBudget = { ...oldClock, roundId: 'no-candidate-m:round:2', roundNumber: 2 };
    state.agent.roundId = state.iterationStats.roundBudget.roundId;
    state.iterationStats.generationStartRunIds[0] = 'older-generation';
    const older = { sourceRunId: 'older-generation', candidateId: 'older-candidate', manifestDigest: 'older-manifest',
      originalAgent: { runId: 'older-generation', status: 'completed', resourceRelease: { confirmed: true } },
      originalRoundBudget: oldClock, frozenCandidate: { missionId: state.activeMissionId, sourceRunId: 'older-generation',
        candidateId: 'older-candidate', manifestDigest: 'older-manifest', roundId: oldClock.roundId },
      candidate: { id: 'older-candidate', patchDigest: 'original-digest' }, baseline: { status: 'complete' },
      feedbackCutoff: { originalOnly: true }, status: 'candidate_running',
      benchmark: { status: 'running', testTaskId: 'original-queue-task', resourceRelease: { confirmed: false, status: 'active' } },
      pendingTest: { status: 'candidate_running', manifestDigest: 'older-manifest' }, pendingFeedback: null };
    // The older immutable owner is a different round; its clock never becomes the retry clock.
    state.iterationStats.candidateRuns = [older];
    const originalRecord = jsonClone(older), clock = jsonClone(state.iterationStats.roundBudget);
    state = (await fixture.service.advance({ state, allowStart: false })).state;
    assert.equal(startsIn(fixture), 1); assert.deepEqual(state.iterationStats.candidateRuns[0], originalRecord);
    state.agent = noCandidate(state.agent.runId); state.runtimeEvents.push(emptyEvent(state.agent.runId));
    // Exercise the terminal observation with a full immutable window: one old
    // running queue owner and one old queued owner. Full capacity forbids new
    // generation, but cannot suppress recording the exhausted retry's outcome.
    const queuedOriginal = jsonClone(older);
    queuedOriginal.sourceRunId = queuedOriginal.originalAgent.runId = 'other-original-generation';
    queuedOriginal.candidateId = queuedOriginal.candidate.id = 'other-original-candidate';
    queuedOriginal.manifestDigest = queuedOriginal.pendingTest.manifestDigest = 'other-original-manifest';
    Object.assign(queuedOriginal.frozenCandidate, { sourceRunId: queuedOriginal.sourceRunId,
      candidateId: queuedOriginal.candidateId, manifestDigest: queuedOriginal.manifestDigest });
    queuedOriginal.benchmark.status = 'queued';
    queuedOriginal.benchmark.testTaskId = 'other-original-queue-task';
    queuedOriginal.pendingTest.status = queuedOriginal.status = 'candidate_queued';
    state.iterationStats.candidateRuns.push(queuedOriginal);
    state.iterationStats.generationStartRunIds.push(queuedOriginal.sourceRunId);
    const originalRecords = jsonClone(state.iterationStats.candidateRuns);
    assert.equal(inspectCandidateCapacity(state).available, false, 'Old immutable owners occupy the entire configured window.');
    state = (await fixture.service.advance({ state, allowStart: false })).state;
    assert.equal(startsIn(fixture), 1);
    assert.equal(state.iterationStats.generationStopReason, 'no_candidate_retry_exhausted');
    assert.equal(state.iterationStats.loopStatus, 'draining', 'A full window cannot hide the terminal no-candidate reason or release its original tasks.');
    assert.deepEqual(state.iterationStats.candidateRuns, originalRecords, 'No cancellation, test resubmission or source rewrite while draining.');
    fixture.completeOriginalTask();
    state = (await fixture.service.advance({ state: jsonClone(state), allowStart: false })).state;
    assertExplicitEmptyStop(state);
    assert.equal(startsIn(fixture), 1);
    assert.equal(fixture.calls.filter(row => row.type === 'settle-pending-candidate').length, 2);
    for (const [index, drained] of state.iterationStats.candidateRuns.entries()) {
      const original = originalRecords[index];
      assert.equal(drained.benchmark.testTaskId, original.benchmark.testTaskId);
      assert.deepEqual(drained.originalRoundBudget, original.originalRoundBudget);
      assert.deepEqual(drained.frozenCandidate, original.frozenCandidate);
      assert.deepEqual(drained.feedbackCutoff, original.feedbackCutoff);
    }
    assert.deepEqual(state.iterationStats.roundBudget, clock);
  }

  {
    let state = makeState(), fixture = fixtureService();
    const clock = jsonClone(state.iterationStats.roundBudget);
    state = (await fixture.service.advance({ state })).state;
    state.agent = { ...state.agent, status: 'completed', resourceRelease: { confirmed: true },
      candidateValidation: { passed: true, classification: 'candidate_verified' } };
    state.candidateEvaluations = [{ id: 'retry-candidate', patchDigest: 'verified-diff' }];
    const record = captureCandidateRun(state, { missionId: state.activeMissionId, sourceRunId: state.agent.runId,
      candidateId: 'retry-candidate', patchDigest: 'verified-diff', manifestDigest: 'retry-manifest',
      roundId: clock.roundId, createdAt: new Date(now).toISOString(), files: [] });
    record.pendingFeedback = { status: 'ready', sourceRunId: record.sourceRunId, manifestDigest: record.manifestDigest, outcome: null };
    record.benchmark = { status: 'complete', resourceRelease: { confirmed: true } }; record.status = 'settled';
    state = (await fixture.service.advance({ state, allowStart: false })).state;
    assert.equal(startsIn(fixture), 2, 'A captured, settled successful retry uses the ordinary next-generation path.');
    assert.deepEqual(state.iterationStats.candidateRuns[0].originalRoundBudget, clock);
    assert.notEqual(state.iterationStats.roundBudget.roundId, clock.roundId, 'Only the later ordinary generation may receive a new round.');
  }

  for (const kind of ['legacy', 'actual-failure', 'upstream-classification']) {
    const state = makeState(), fixture = fixtureService();
    if (kind === 'legacy') delete state.missions[0].iterationPolicy;
    if (kind === 'actual-failure') state.agent.status = 'failed';
    if (kind === 'upstream-classification') state.agent.candidateValidation.classification = 'upstream_failure_no_candidate';
    await fixture.service.advance({ state });
    assert.equal(startsIn(fixture), 0, `${kind} is outside the completed/task_contract_unmet retry contract.`);
  }
  console.log('PASS agent-directed no-candidate retry: finite same-round correction, actual cap, budget reserve, JSON restart and original async ownership; CPU effect fixtures only.');
} finally {
  Date.now = originalNow;
}
