import assert from 'node:assert/strict';
import {
  advanceIteration,
  detectStagnation,
  decideResearchTrigger,
  detectPlateau,
  selectResearchDirection,
  buildResearchBriefing,
  evaluateResearchValue,
  detectLoopGuard,
  fixedIterationRoundsComplete,
  detectTunnelVision,
  isResearchExhausted,
  isResolvedEvidenceRound,
  isRoundAdopted,
  isRoundProgress,
  settleGenerationAttemptBeforeStart,
  PLATEAU_NO_IMPROVE_ROUNDS,
  STAGNATION_WINDOW,
  MAX_ROUNDS,
  MAX_RESEARCH_ESCALATIONS,
  TOTAL_BUDGET_MS,
} from '../client-runtime/iteration-loop.mjs';
import { createSourceRegistryIntegrityService } from '../client-runtime/application/source-registry-integrity-service.mjs';
import { appendRuntimeEvent } from '../client-runtime/runtime-events.mjs';
import { createMission, createSeedState, resumeMissionState } from '../client-runtime/state-store.mjs';
import { ensureRoundBudgetStarted } from '../client-runtime/round-budget-contract.mjs';
import { RESEARCH_ADVISORY_BUDGET_MS, RESEARCH_TRIGGERS } from '../client-runtime/research-policy.mjs';

const resumableState = createSeedState();
const resumableMission = resumableState.missions.find((item) => item.id === resumableState.activeMissionId);
resumableState.missionPaused = true;
resumableState.iterationStats = { ...resumableState.iterationStats, loopStatus: 'needs_human', loopStatusReason: 'transient_runtime_failure' };
resumableMission.status = 'needs_human';
const resumedLifecycle = resumeMissionState(resumableState, { source: 'test' });
assert.equal(resumedLifecycle.resumed, true);
assert.equal(resumableState.missionPaused, false);
assert.equal(resumableState.iterationStats.loopStatus, 'running');
assert.equal(resumableState.iterationStats.loopStatusReason, null);
assert.equal(resumableMission.status, 'running');
assert.equal(resumableState.runtimeEvents.at(-1).type, 'mission.resumed');
assert.equal(resumableState.runtimeEvents.at(-1).payload.previousLoopStatus, 'needs_human');

const pausedState = createSeedState();
const pausedMissionId = pausedState.activeMissionId;
pausedState.missionPaused = true;
pausedState.iterationStats = { ...pausedState.iterationStats, loopStatus: 'needs_human', loopStatusReason: 'workflow_invariant:WORKFLOW_SIMULATION_PUBLISH_FORBIDDEN' };
const newMissionState = createMission(pausedState, { goal: 'Run an independent fixed operator profile', title: 'Fresh Mission', repository: 'fresh-mission-repository' });
assert.notEqual(newMissionState.activeMissionId, pausedMissionId);
assert.equal(newMissionState.missionPaused, false, 'a new Mission must not inherit the previous Mission pause flag');
assert.equal(newMissionState.iterationStats.loopStatus, 'running', 'a new Mission must start with its own lifecycle state');

// ---- 纯函数：停滞判定（尺子 B 采纳尺） ----
assert.equal(STAGNATION_WINDOW, 3);
assert.deepEqual(detectStagnation({ iterationStats: { consecutiveNoAdopt: 2, lastCountedRunId: 'run_1' } }).stagnated, false);
assert.deepEqual(detectStagnation({ iterationStats: { consecutiveNoAdopt: 3, lastCountedRunId: 'run_1' } }).stagnated, true);
// 未计过数时从 runHistory 兜底推导
assert.deepEqual(detectStagnation({ iterationStats: {}, runHistory: [{ runId: 'a', stage: 'diagnosis' }, { runId: 'b', stage: 'diagnosis' }, { runId: 'c', stage: 'candidate' }] }).consecutiveNoAdopt, 3);
// adopted（decisionReview.resolution.outcome === 'adopt'）不计为停滞
assert.deepEqual(detectStagnation({ iterationStats: {}, runHistory: [{ runId: 'a', stage: 'evidence', decisionReview: { resolution: { outcome: 'adopt' } } }, { runId: 'b', stage: 'diagnosis' }, { runId: 'c', stage: 'diagnosis' }] }).consecutiveNoAdopt, 2);
assert.equal(detectStagnation({ iterationStats: {}, runHistory: [
  { runId: 'r1', stage: 'evidence', candidateDigest: 'sha256:same', decisionReview: { resolution: { outcome: 'reference' } } },
  { runId: 'r2', stage: 'evidence', candidateDigest: 'sha256:same', decisionReview: { resolution: { outcome: 'reference' } } },
  { runId: 'r3', stage: 'evidence', candidateDigest: 'sha256:same', decisionReview: { resolution: { outcome: 'reference' } } },
] }).stagnated, true);
assert.equal(detectStagnation({ iterationStats: { consecutiveNoAdopt: 2, lastCountedRunId: 'r2' }, runHistory: [
  { runId: 'r1', stage: 'evidence', candidateDigest: 'sha256:same', decisionReview: { resolution: { outcome: 'reference' } } },
  { runId: 'r2', stage: 'evidence', candidateDigest: 'sha256:same', decisionReview: { resolution: { outcome: 'reference' } } },
  { runId: 'r3', stage: 'evidence', candidateDigest: 'sha256:other', decisionReview: { resolution: { outcome: 'reference' } } },
] }).stagnated, false);

// Continuous retention is progress without target adoption (newest first).
const retainedRound = (runId, value) => ({
  runId, stage: 'evidence', candidateDigest: `digest-${runId}`,
  benchmark: { status: 'complete', result: { benchmark: [{ profile: 'primary', value, unit: 'us', correctness: { passed: true } }] } },
  decisionReview: { status: 'resolved', recommendation: 'reference', resolution: { outcome: 'retain' },
    gate: { progress: { status: 'improved_current_best', retainable: true } } },
});
const improvingHistory = [retainedRound('r3', 100), retainedRound('r2', 110), retainedRound('r1', 120)];
assert.deepEqual(improvingHistory.map(isRoundAdopted), [false, false, false]);
assert.deepEqual(improvingHistory.map(isRoundProgress), [true, true, true]);
assert.equal(detectStagnation({ iterationStats: {}, runHistory: improvingHistory }).stagnated, false);
const legacyImprovement = { iterationStats: { lastCountedRunId: 'r3', consecutiveNoAdopt: 8 }, runHistory: improvingHistory };
assert.equal(detectStagnation(legacyImprovement).consecutiveNoProgress, 0, 'legacy retention corrects no-progress');
assert.equal(legacyImprovement.iterationStats.consecutiveNoAdopt, 8, 'read-only projection preserves adoption history');
for (const alter of [
  (round) => { round.decisionReview.status = 'awaiting_review'; },
  (round) => { round.decisionReview.resolution.outcome = 'reference'; },
  (round) => { round.decisionReview.gate.progress.retainable = false; },
  (round) => { round.benchmark.result.benchmark[0].correctness.passed = false; },
  (round) => { round.benchmark.status = 'running'; },
]) {
  const round = retainedRound('not-progress', 90); alter(round);
  assert.equal(isRoundProgress(round), false, 'unresolved, unretained or incorrect observations are not progress');
}
const noGain = (id) => ({ runId: id, candidateDigest: 'same', stage: 'evidence', decisionReview: { resolution: { outcome: 'reference' } } });
const interruptedStreak = { iterationStats: {}, runHistory: [noGain('f1'), retainedRound('gain', 100), noGain('f2'), noGain('f3')] };
assert.equal(detectStagnation(interruptedStreak).consecutiveNoProgress, 1);
assert.equal(detectStagnation(interruptedStreak).stagnated, false, 'duplicates cannot skip an improvement');
assert.equal(detectStagnation({ iterationStats: {}, runHistory: [noGain('f1'), noGain('f2'), noGain('f3')] }).stagnated, true);

// ---- 纯函数：升级决策 ----
const trigger = decideResearchTrigger({ iterationStats: { consecutiveNoAdopt: 3, lastCountedRunId: 'run_1' }, missions: [{ id: 'MIS', goal: 'optimize latency' }], activeMissionId: 'MIS' });
assert.equal(trigger.trigger, true);
assert.match(trigger.reason, /3 轮/);
assert.match(trigger.direction, /optimize latency/);

// ---- 纯函数：调研方向包含卡点 ----
const direction = selectResearchDirection({
  activeMissionId: 'MIS', missions: [{ id: 'MIS', goal: '降低 C500 延迟', hardware: ['C500'], metric: 'latency_p50' }],
  currentBest: { value: '47.0 μs' },
  candidateEvaluations: [{ id: 'c1', acceptGate: { failedRules: ['performance.target.c500'] } }],
  failureRecords: [{ id: 'fail.1', title: 'Adaptive tile 边界失败', failure: { code: 'CORRECTNESS_BOUNDARY_MISMATCH' } }],
});
assert.match(direction, /C500/);
assert.match(direction, /performance.target.c500/);
assert.match(direction, /CORRECTNESS_BOUNDARY_MISMATCH/);

// ---- 纯函数：调研简报 ----
const briefing = buildResearchBriefing({
  mission: { id: 'MIS' },
  researchNotes: [{ direction: '调研 async dispatch', summary: 'async 可降固定开销', findings: ['f1'], suggestedDirections: ['尝试 async cache'], sources: [{ title: 'Paper X', url: 'https://x.invalid' }] }],
  failureRecords: [{ id: 'fail.1', title: 'Adaptive tile 边界失败' }],
  currentBest: { value: '47.0 μs' },
});
assert.match(briefing, /自动注入/);
assert.match(briefing, /async dispatch/);
assert.match(briefing, /Adaptive tile/);

// ---- 纯函数：价值闸 ----
const novelNote = { summary: 'a novel kernel fusion direction with measurements', findings: ['fusion reduces launch overhead'], suggestedDirections: ['try fusion'] };
assert.equal(evaluateResearchValue({ research: novelNote, knowledge: {} }).inject, true);
assert.equal(evaluateResearchValue({ research: novelNote, knowledge: {} }).value, 'medium');

const addressesFailure = evaluateResearchValue({
  research: { summary: 'async dispatch caused correctness boundary mismatch', findings: [] },
  knowledge: { failureRecords: [{ id: 'fail.1', title: 'async dispatch', failure: { code: 'CORRECTNESS_BOUNDARY_MISMATCH' }, decisionReason: '数值偏差' }] },
});
assert.equal(addressesFailure.inject, true);
assert.equal(addressesFailure.value, 'high');
assert.ok(addressesFailure.matches.some((match) => match.kind === 'addresses_failure'));

const duplicate = evaluateResearchValue({
  research: { summary: 'async plan descriptor cache validated approach', findings: [] },
  knowledge: { publishedAssets: [{ id: 'exp.1', title: 'async plan descriptor cache validated approach', conclusion: '有效', trigger: 'small batch' }] },
});
assert.equal(duplicate.inject, false);
assert.equal(duplicate.value, 'low');

// ---- 纯函数：已决策 evidence 终态识别 ----
const resolvedReferenceEvidence = {
  stage: 'evidence',
  agent: { status: 'completed', runId: 'codex_done' },
  benchmark: { status: 'complete' },
  decisionReview: { status: 'resolved', recommendation: 'reference' },
};
assert.equal(isResolvedEvidenceRound(resolvedReferenceEvidence), true);
assert.equal(isResolvedEvidenceRound({ ...resolvedReferenceEvidence, decisionReview: { status: 'pending', recommendation: 'reference' } }), false);
assert.equal(isResolvedEvidenceRound({ ...resolvedReferenceEvidence, agent: { status: 'awaiting_action', runId: 'codex_done' } }), false);

// ---- advanceIteration：短路与编排 ----
const makeState = (overrides = {}) => {
  const base = {
    activeMissionId: 'MIS',
    // 本文件测的是升级/停滞的编排机制，不是开关本身：默认 Mission 显式开启自动联网研究。
    // 开关自身的语义（默认关闭、硬改名）由 research-policy-test 覆盖，那里显式构造各档取值。
    missions: [{ id: 'MIS', goal: '优化 C500 延迟', hardware: ['C500'], metric: 'latency_p50', sourcePolicy: { webResearchEnabled: true } }],
    stage: 'diagnosis',
    agent: { status: 'idle' },
    researchAgent: { status: 'idle', runId: null },
    researchNotes: [],
    iterationStats: { round: 0, consecutiveNoAdopt: 0, lastCountedRunId: null, lastResearchRunId: null, researchRounds: 0, pendingInjection: null, loopStatus: 'running', loopStatusReason: null, loopStartedAt: null },
    runHistory: [],
    benchmark: { status: 'idle' },
    failureRecords: [], publishedAssets: [], knowledgeDrafts: [], knowledgeReferences: [],
    currentBest: { value: '47.0 μs' },
    missionPaused: false,
    knowledgeMaintenance: { status: 'idle' },
    auditEvents: [],
    runtimeEvents: [],
    candidateEvaluations: [],
    patchApplied: false,
  };
  return { ...base, ...overrides };
};

const fixedRoundMission = { id: 'MIS', goal: '三轮后保留最快候选', hardware: ['C550'], metric: 'latency p50', objective: { mode: 'maximize' }, testScenario: { fixedRounds: 3 } };
const humanBlocked = makeState({
  missions: [fixedRoundMission],
  iterationStats: { ...makeState().iterationStats, loopStatus: 'needs_human', loopStatusReason: 'operator_intervention_required' },
  benchmark: { status: 'idle' },
});
assert.equal(detectLoopGuard(humanBlocked), 'operator_intervention_required', 'an idle needs_human Mission must remain stopped');
const staleBlockWithRunningTest = makeState({
  missions: [fixedRoundMission],
  iterationStats: { ...makeState().iterationStats, loopStatus: 'needs_human', loopStatusReason: 'stale_failure' },
  benchmark: { status: 'running', runId: 'run_active', testTaskId: 'task_active' },
});
assert.equal(detectLoopGuard(staleBlockWithRunningTest), null, 'an active operator test is authoritative over a stale needs_human marker');
const fixedRoundTwo = makeState({ missions: [fixedRoundMission], objective: { mode: 'maximize' }, iterationStats: { ...makeState().iterationStats, round: 2 } });
assert.equal(detectLoopGuard(fixedRoundTwo), null, 'fixed-profile mission must continue after two completed rounds');
const fixedRoundThree = makeState({ missions: [fixedRoundMission], objective: { mode: 'maximize' }, iterationStats: { ...makeState().iterationStats, round: 3 }, currentBest: { candidateId: 'candidate-01', value: '16428 us', verified: true, evidenceSource: 'live' } });
assert.equal(detectLoopGuard(fixedRoundThree), 'fixed_rounds_complete');
const fixedRoundComplete = await advanceIteration(fixedRoundThree, {});
assert.equal(fixedRoundComplete.action, 'completed_fixed_rounds');
assert.equal(fixedRoundComplete.state.iterationStats.loopStatus, 'completed');
assert.equal(fixedRoundComplete.state.agent.phase, '固定 3 轮完成，保留 current best');
const sixRoundNoGain = makeState({
  missions: [{ ...fixedRoundMission, testScenario: { fixedRounds: 6 } }],
  objective: { mode: 'maximize' },
  iterationStats: { ...makeState().iterationStats, round: 6 },
  currentBest: null,
});
const sixRoundComplete = await advanceIteration(sixRoundNoGain, {});
assert.equal(sixRoundComplete.action, 'completed_fixed_rounds');
assert.equal(sixRoundComplete.state.agent.phase, '固定 6 轮完成，尚无 current best');
assert.equal(sixRoundComplete.state.currentBest, null);
assert.equal(sixRoundComplete.state.iterationStats.round, 6);
assert.equal(sixRoundComplete.state.iterationStats.loopStatusReason, 'fixed_rounds_complete');

const phasedMission = {
  ...fixedRoundMission,
  testScenario: { iterationPolicy: { maxGenerationAttempts: 2, maxCorrectnessAttempts: 4, performanceRounds: 3 } },
};
const phasedGenerationRetry = makeState({
  missions: [phasedMission],
  baseline: { status: 'complete' },
  agent: { status: 'completed', runId: 'generation_attempt_1' },
  iterationStats: { ...makeState().iterationStats, currentRoundGenerationAttempts: 1, lastGenerationAttemptRunId: 'generation_attempt_1' },
});
assert.equal(detectLoopGuard(phasedGenerationRetry), null, 'one failed generation attempt remains retryable');
const phasedGenerationExhausted = makeState({
  missions: [phasedMission],
  baseline: { status: 'complete' },
  agent: { status: 'completed', runId: 'generation_attempt_2' },
  iterationStats: { ...makeState().iterationStats, currentRoundGenerationAttempts: 2, lastGenerationAttemptRunId: 'generation_attempt_2' },
});
assert.equal(detectLoopGuard(phasedGenerationExhausted), 'candidate_generation_failed');
const phasedGenerationStopped = await advanceIteration(phasedGenerationExhausted, {});
assert.equal(phasedGenerationStopped.action, 'needs_human');
assert.equal(phasedGenerationStopped.state.iterationStats.loopStatus, 'needs_human');
assert.equal(phasedGenerationStopped.state.iterationStats.loopStatusReason, 'candidate_generation_failed');
// A cancelled main run used to match no branch at all: it is neither `completed`
// nor `failed`, so every tick fell through to `{action:'none'}` and no
// `loopStatus`/`loopStatusReason` was ever written. The Mission then spun with no
// terminal reason and no visible cause. A cancel is a deliberate human action and a
// finite outcome, so the round stops for a human — and it is never restarted, since
// auto-resuming would override the person who issued the cancel.
const cancelledRound = makeState({
  missions: [phasedMission],
  baseline: { status: 'complete' },
  agent: { status: 'cancelled', runId: 'cancel_attempt_1' },
});
const startedAfterCancel = [];
const startMainRoundSpy = async ({ state, goal }) => { startedAfterCancel.push(goal); return state; };
const cancelledResult = await advanceIteration(cancelledRound, { startMainRound: startMainRoundSpy });
assert.equal(cancelledResult.action, 'needs_human');
assert.equal(startedAfterCancel.length, 0, 'a cancelled round must never be restarted automatically');
assert.equal(cancelledResult.state.iterationStats.loopStatus, 'needs_human');
assert.equal(cancelledResult.state.iterationStats.loopStatusReason, 'candidate_generation_cancelled');
assert.equal(Number(cancelledResult.state.iterationStats.currentRoundGenerationAttempts || 0), 0,
  'a cancel is not a generation failure and must not consume the generation budget');
assert.equal(cancelledResult.state.missions[0].status, 'needs_human');
assert.deepEqual(
  cancelledResult.state.runtimeEvents.filter((event) => event.type === 'loop.needs_human').map((event) => event.payload.reason),
  ['candidate_generation_cancelled'],
  'the terminal record must name the cancel, not a generation failure that never happened',
);
// Repeating the tick must stay idempotent: same reason, no second event, still no Agent.
const cancelledAgain = await advanceIteration(cancelledResult.state, { startMainRound: startMainRoundSpy });
assert.equal(cancelledAgain.action, 'needs_human');
assert.equal(startedAfterCancel.length, 0);
assert.equal(cancelledAgain.state.runtimeEvents.filter((event) => event.type === 'loop.needs_human').length, 1,
  'the terminal reason must not be re-announced on every tick');
// A cancelled run that already produced candidates is not an empty generation round:
// the cancel terminal is scoped to a round with nothing to evaluate.
const cancelledWithCandidates = makeState({
  missions: [phasedMission],
  baseline: { status: 'complete' },
  agent: { status: 'cancelled', runId: 'cancel_with_candidate' },
  candidateEvaluations: [{ id: 'candidate-01' }],
});
const cancelledWithCandidatesRound = await advanceIteration(cancelledWithCandidates, {});
assert.notEqual(cancelledWithCandidatesRound.action, 'needs_human');
assert.notEqual(cancelledWithCandidatesRound.action, 'generation_attempt_counted');
assert.equal(Number(cancelledWithCandidatesRound.state.iterationStats.currentRoundGenerationAttempts || 0), 0);

const generationRaceState = makeState({
  missions: [phasedMission],
  baseline: { status: 'complete' },
  agent: { status: 'completed', runId: 'race_attempt_1' },
});
const firstRaceSettlement = settleGenerationAttemptBeforeStart(generationRaceState, phasedMission);
assert.equal(firstRaceSettlement.blocked, false);
assert.equal(firstRaceSettlement.attempt, 1);
assert.equal(firstRaceSettlement.counted, true);
const duplicateRaceSettlement = settleGenerationAttemptBeforeStart(generationRaceState, phasedMission);
assert.equal(duplicateRaceSettlement.attempt, 1);
assert.equal(duplicateRaceSettlement.counted, false);
generationRaceState.agent.runId = 'race_attempt_2';
const finalRaceSettlement = settleGenerationAttemptBeforeStart(generationRaceState, phasedMission);
assert.equal(finalRaceSettlement.blocked, true);
assert.equal(finalRaceSettlement.attempt, 2);
assert.equal(generationRaceState.iterationStats.loopStatus, 'needs_human');
assert.equal(generationRaceState.runtimeEvents.filter((event) => event.type === 'candidate.generation_attempt_failed').length, 2);
assert.equal(generationRaceState.runtimeEvents.filter((event) => event.type === 'loop.needs_human').length, 1);
const phasedCorrectnessFailed = makeState({ missions: [phasedMission], objective: { mode: 'maximize' }, iterationStats: { ...makeState().iterationStats, currentRoundCorrectnessAttempts: 4, totalCorrectnessAttempts: 4, correctnessEstablished: false } });
assert.equal(detectLoopGuard(phasedCorrectnessFailed), 'correctness_failed');
const phasedFailureResult = await advanceIteration(phasedCorrectnessFailed, {});
assert.equal(phasedFailureResult.action, 'failed_correctness');
assert.equal(phasedFailureResult.state.iterationStats.loopStatus, 'failed');
assert.equal(phasedFailureResult.state.agent.phase, 'Correctness Failed');
const phasedPerformanceComplete = makeState({ missions: [phasedMission], objective: { mode: 'maximize' }, iterationStats: { ...makeState().iterationStats, correctnessAttempts: 1, correctnessEstablished: true, performanceRounds: 3 }, currentBest: { candidateId: 'candidate-02', value: '50 us' } });
assert.equal(detectLoopGuard(phasedPerformanceComplete), 'fixed_rounds_complete');
const phasedCompleteResult = await advanceIteration(phasedPerformanceComplete, {});
assert.equal(phasedCompleteResult.action, 'completed_fixed_rounds');
assert.equal(phasedCompleteResult.state.agent.phase, '性能测试 3 轮完成，保留 current best');

const phasedInitialCorrect = makeState({
  missions: [phasedMission],
  stage: 'evidence',
  baseline: { status: 'complete' },
  agent: { status: 'completed', runId: 'suite_initial' },
  benchmark: { status: 'complete', result: { benchmark: [{ correctness: { passed: true } }] } },
  decisionReview: { status: 'resolved', recommendation: 'adopt', resolution: { outcome: 'adopt' } },
});
const phasedInitialCounted = await advanceIteration(phasedInitialCorrect, {});
assert.equal(phasedInitialCounted.action, 'round_counted');
assert.equal(phasedInitialCounted.state.iterationStats.correctnessEstablished, true);
assert.equal(phasedInitialCounted.state.iterationStats.round, 1);
assert.equal(phasedInitialCounted.state.iterationStats.performanceRounds, 1, 'the first correctness-passed benchmark is performance round 1');
const phasedCorrectnessRetry = {
  ...phasedInitialCounted.state,
  stage: 'diagnosis',
  agent: { status: 'completed', runId: 'suite_retry_1' },
  // The fixed runner only writes these two fields when candidate correctness actually
  // ran and failed; the retry narrative keys its claim on them.
  benchmark: { status: 'failed', lastServiceError: { code: 'LOCAL_C500_RUNNER_FAILED', message: 'correctness failed on case mqa_s2', phase: 'correctness', role: 'candidate' } },
  decisionReview: { status: 'resolved', recommendation: 'reject', resolution: { outcome: 'reject' } },
};
const repairRoundBudget = structuredClone(ensureRoundBudgetStarted(phasedCorrectnessRetry, { nowMs: Date.now() - 5000 }).roundBudget);
const phasedRetryCounted = await advanceIteration(phasedCorrectnessRetry, {});
assert.deepEqual(phasedRetryCounted.state.iterationStats.roundBudget, repairRoundBudget, 'counting a Correctness failure preserves the original round clock');
assert.equal(phasedRetryCounted.action, 'correctness_attempt_counted');
assert.equal(phasedRetryCounted.state.iterationStats.round, 1, 'correctness failure stays inside active round 2');
assert.equal(phasedRetryCounted.state.iterationStats.performanceRounds, 1, 'correctness failure cannot consume a performance round');
assert.equal(phasedRetryCounted.state.iterationStats.currentRoundCorrectnessAttempts, 1);
let repairGoal = '';
const phasedRetryResumed = await advanceIteration(structuredClone(phasedRetryCounted.state), {
  runtimeMode: 'reference-fixture', // Injected non-provider launch; budget policy has its own bound-evidence tests.
  startMainRound: async ({ state, goal }) => {
    repairGoal = goal;
    state.agent = { status: 'running', runId: 'suite_retry_2' };
    return state;
  },
});
assert.equal(phasedRetryResumed.action, 'resumed_agent');
assert.equal(phasedRetryResumed.state.iterationStats.round, 1, 'starting a repair Agent must not increment the completed round count');
assert.match(repairGoal, /Candidate 2 第 1 次 correctness 未通过/);
assert.match(repairGoal, /仍属于 Round 2/);
assert.deepEqual(phasedRetryResumed.state.iterationStats.roundBudget, repairRoundBudget, 'starting a repair Agent cannot refresh the complete-round deadline');

// A failure that never reached candidate correctness (compile/load/runner/execution)
// consumes the same bounded attempt but must not be described as a correctness verdict:
// telling the model "correctness 未通过" sends it to fix code that was never judged.
const phasedStageFailure = {
  ...structuredClone(phasedInitialCounted.state),
  stage: 'diagnosis',
  agent: { status: 'completed', runId: 'suite_stage_1' },
  benchmark: { status: 'failed', lastServiceError: { code: 'SHARED_GPU_RUNNER_FAILED', message: 'Shared-GPU runner terminated without a result record.', phase: 'runner', role: 'backend' } },
  decisionReview: { status: 'resolved', recommendation: 'reject', resolution: { outcome: 'reject' } },
};
const stageFailureCounted = await advanceIteration(phasedStageFailure, {});
assert.equal(stageFailureCounted.action, 'correctness_attempt_counted', 'the bounded repair budget is unchanged by this honesty fix');
let stageFailureGoal = '';
await advanceIteration(structuredClone(stageFailureCounted.state), {
  runtimeMode: 'reference-fixture', // Injected non-provider launch; budget policy has its own bound-evidence tests.
  startMainRound: async ({ state, goal }) => { stageFailureGoal = goal; state.agent = { status: 'running', runId: 'suite_stage_2' }; return state; },
});
assert.doesNotMatch(stageFailureGoal, /correctness 未通过/, 'a pre-correctness failure must not be reported as a correctness verdict');
assert.match(stageFailureGoal, /未得出 correctness 结论/);
assert.match(stageFailureGoal, /仍属于 Round 2/);

// A correctness repair Agent that returns no candidate must stay in the
// correctness budget. Starting that repair must not consume generation quota.
const repairNoCandidateState = {
  ...structuredClone(phasedRetryCounted.state),
  stage: 'diagnosis',
  baseline: { status: 'complete' },
  agent: { status: 'completed', runId: 'suite_repair_no_candidate' },
  benchmark: { status: 'idle' },
  decisionReview: { status: 'idle' },
  candidateEvaluations: [],
  iterationStats: {
    ...phasedRetryCounted.state.iterationStats,
    correctnessEstablished: false,
    currentRoundCorrectnessAttempts: 1,
    currentRoundGenerationAttempts: 0,
    lastCorrectnessAttemptRunId: 'suite_retry_1',
    lastGenerationAttemptRunId: null,
  },
};
const repairNoCandidateCounted = await advanceIteration(repairNoCandidateState, {});
assert.equal(repairNoCandidateCounted.action, 'correctness_attempt_counted');
assert.equal(repairNoCandidateCounted.state.iterationStats.currentRoundCorrectnessAttempts, 2);
assert.equal(repairNoCandidateCounted.state.iterationStats.currentRoundGenerationAttempts, 0);
let repairRetryMode = null;
const repairNoCandidateResumed = await advanceIteration(repairNoCandidateCounted.state, {
  runtimeMode: 'reference-fixture', // Injected non-provider launch; budget policy has its own bound-evidence tests.
  startMainRound: async ({ state, retryMode }) => {
    repairRetryMode = retryMode;
    state.agent = { status: 'running', runId: 'suite_repair_no_candidate_next' };
    return state;
  },
});
assert.equal(repairNoCandidateResumed.action, 'resumed_agent');
assert.equal(repairRetryMode, 'correctness');
assert.deepEqual(repairNoCandidateResumed.state.iterationStats.roundBudget, repairRoundBudget, 'a repair producing no Candidate also retains the same clock');
assert.equal(repairNoCandidateResumed.state.iterationStats.currentRoundGenerationAttempts, 0);

const generationSkipForRepair = settleGenerationAttemptBeforeStart(
  {
    ...structuredClone(repairNoCandidateState),
    agent: { status: 'completed', runId: 'suite_repair_start' },
  },
  phasedMission,
  { retryMode: 'correctness' },
);
assert.equal(generationSkipForRepair.counted, false);
assert.equal(generationSkipForRepair.blocked, false);

const phasedOptimization = {
  ...phasedRetryCounted.state,
  stage: 'evidence',
  agent: { status: 'completed', runId: 'suite_opt_1' },
  benchmark: { status: 'complete', result: { benchmark: [{ correctness: { passed: true } }] } },
  decisionReview: { status: 'resolved', recommendation: 'reference', resolution: { outcome: 'reject' } },
};
const phasedOptimizationCounted = await advanceIteration(phasedOptimization, {});
assert.equal(phasedOptimizationCounted.action, 'round_counted');
assert.equal(phasedOptimizationCounted.state.iterationStats.round, 2);
assert.equal(phasedOptimizationCounted.state.iterationStats.performanceRounds, 2, 'a correctness-passed completed benchmark consumes round 2 even when discarded');
assert.equal(phasedOptimizationCounted.state.iterationStats.currentRoundCorrectnessAttempts, 0);
assert.equal(phasedOptimizationCounted.state.iterationStats.roundBudget.status, 'completed');
assert.equal(phasedOptimizationCounted.state.iterationStats.roundBudget.roundId, repairRoundBudget.roundId);

let startResearchCalls = 0;
let startMainRoundCalls = 0;
let cancelResearchCalls = 0;
let startBaselineCalls = 0;
let lastResearchSynchronous = null;
let lastResearchRunPhase = null;
let lastResearchBudgetMs = null;
let lastResearchTrigger = null;
let sourceCount = 0;
// 来源获取端口按「本次 researchRun 实际获取并验证的来源」返回，不再用注册表历史目录数。
let acquireSourcesResult = [];
let acquireFailures = [];
let acquireReasonCode = null;
const resetCounters = () => { startResearchCalls = 0; startMainRoundCalls = 0; cancelResearchCalls = 0; startBaselineCalls = 0; lastResearchSynchronous = null; lastResearchRunPhase = null; lastResearchBudgetMs = null; lastResearchTrigger = null; sourceCount = 0; };
const deps = {
  startResearch: async ({ state, mission, direction, workspace, synchronous, runPhase, budgetMs = null, trigger = null }) => { startResearchCalls += 1; lastResearchSynchronous = synchronous; lastResearchRunPhase = runPhase; lastResearchBudgetMs = budgetMs; lastResearchTrigger = trigger; state.researchAgent = { ...state.researchAgent, status: 'running', runId: runPhase === 'synthesize' ? 'codex_research_syn' : 'codex_research_1', runtimeKind: 'codex-cli', direction, researchDir: workspace, startedAt: new Date().toISOString(), budgetMs: runPhase === 'synthesize' ? 4 * 60 * 1000 : 30 * 60 * 1000, notes: [], synchronous: Boolean(synchronous), runPhase, acquireRunId: runPhase === 'synthesize' ? (state.researchAgent?.acquireRunId || 'codex_research_1') : 'codex_research_1', synthesizeRunId: runPhase === 'synthesize' ? 'codex_research_syn' : null, sourceRoot: state.researchAgent?.sourceRoot || null }; return state; },
  cancelResearch: async ({ state, runId }) => { cancelResearchCalls += 1; state.researchAgent = { ...state.researchAgent, status: 'cancel_requested' }; return { state }; },
  runtimeMode: 'reference-fixture', // Injected non-provider launch; budget policy has its own bound-evidence tests.
  startMainRound: async ({ state, goal }) => { startMainRoundCalls += 1; state.agent = { status: 'running', runId: 'codex_MAIN' }; state.iterationStats = { ...state.iterationStats, round: (state.iterationStats.round || 0) + 1 }; return state; },
  startBaseline: async ({ state }) => { startBaselineCalls += 1; state.baseline = { ...(state.baseline || {}), required: true, status: 'running' }; state.benchmark = { ...(state.benchmark || {}), status: 'running', purpose: 'baseline' }; return state; },
  researchDirForMission: () => '/tmp/research',
  countRunSources: async () => ({ count: sourceCount }),
  acquireSources: async () => ({ sources: acquireSourcesResult, failures: acquireFailures, reasonCode: acquireReasonCode }),
};

// paused / completed 短路
assert.equal((await advanceIteration(makeState({ missionPaused: true }), deps)).action, 'paused');

// A durable stop wins over elapsed total/round budgets, including release that
// finishes after the deadline. Exercise the real policy, not a stopped-state double.
for (const budgetKind of ['total', 'round', 'invalid-round']) {
  for (const releaseStatus of ['pending', 'confirmed', 'quarantined']) {
    resetCounters();
    const start = Date.parse('2026-09-23T07:10:03.094Z');
    const stopped = makeState({
      missionPaused: true,
      missionBudgetMs: budgetKind === 'total' ? 720_000 : 3_600_000,
      missionBudgetStartedAt: new Date(start).toISOString(),
      iterationStats: { ...makeState().iterationStats, loopStatus: 'stopped', loopStatusReason: 'stopped_by_tester', stoppedAt: new Date(start + 719_000).toISOString() },
    });
    if (budgetKind !== 'total') ensureRoundBudgetStarted(stopped, { nowMs: start });
    if (budgetKind === 'invalid-round') stopped.iterationStats.roundBudget.deadlineAt = 'invalid';
    const confirmed = releaseStatus === 'confirmed';
    const release = { confirmed, status: confirmed ? 'confirmed' : 'pending',
      ...(releaseStatus === 'quarantined' ? { status: 'unconfirmed', quarantined: true, blocked: true } : {}) };
    stopped.missions[0].status = 'stopped';
    stopped.agent = { runId: 'run-stopped', missionId: 'MIS', status: confirmed ? 'cancelled' : 'cancel_requested', resourceRelease: release };
    stopped.workflowRecovery = { resourceRelease: { ...release, resources: [{ ...release, kind: 'agent', id: 'run-stopped' }] } };
    const before = structuredClone(stopped);
    for (const elapsed of [719_000, 901_000, 3_601_000]) {
      const result = await advanceIteration(stopped, { ...deps, now: () => start + elapsed });
      assert.equal(result.action, confirmed ? 'stopped' : releaseStatus === 'quarantined' ? 'needs_human' : 'resource_release_pending');
      assert.deepEqual(result.state, before, `${budgetKind}/${releaseStatus}: automatic advancement must not reinterpret or renew a stop`);
    }
    assert.equal(startMainRoundCalls, 0);
    assert.equal(startResearchCalls, 0);
  }
}
// PREPARED, NOT RUN. Insert into tests/loop-test.mjs after the durable-stop
// release loop and before the published/completed assertion (observed line 505).
// Reuses makeState/advanceIteration/assert. No Provider, queue or device starts.
{
  const { isExecutionReleased, pendingMissionResources, resourceReleaseBarrier } =
    await import('../client-runtime/cancellation-contract.mjs');
  const { inspectLeanRun } = await import('../scripts/run-lean-iteration.mjs');
  const noEffects = {
    startMainRound: async () => assert.fail('A release barrier cannot start an Agent'),
    startResearch: async () => assert.fail('A release barrier cannot start research'),
    startBaseline: async () => assert.fail('A release barrier cannot start a test'),
  };
  const blockedRelease = { confirmed: false, status: 'quarantined', quarantined: true,
    reason: 'Original test release remains unconfirmed' };

  for (const terminalStatus of ['completed', 'failed', 'cancelled']) {
    const input = makeState({
      agent: { runId: 'original-released-agent', status: terminalStatus, phase: 'original terminal phase',
        currentAction: null, completedAt: '2026-11-01T00:25:55.000Z',
        resourceRelease: { confirmed: true, status: 'confirmed', confirmedAt: '2026-11-01T00:25:55.000Z' },
        process: { pid: 101, startTicks: '10001' } },
      benchmark: { testTaskId: 'original-quarantined-test', status: 'failed',
        resourceRelease: structuredClone(blockedRelease) },
      workflowRecovery: { resourceRelease: { ...blockedRelease,
        resources: [{ ...blockedRelease, kind: 'test', id: 'original-quarantined-test' }] } },
    });
    input.missionBudgetStartedAt = '2026-11-01T00:00:00.000Z';
    input.missionBudgetMs = 3600000;
    input.iterationStats.generationStartRunIds = ['original-released-agent'];
    const originalAgent = structuredClone(input.agent);
    const result = await advanceIteration(input, noEffects);
    assert.equal(result.action, 'needs_human');
    assert.equal(result.state.missions[0].status, 'needs_human');
    assert.equal(result.state.iterationStats.loopStatusReason, 'resource_release_unconfirmed');
    assert.deepEqual(result.state.agent, originalAgent, 'Test quarantine must not overwrite independent terminal Agent evidence');
    assert.equal(isExecutionReleased(result.state.agent), true);
    assert.deepEqual(pendingMissionResources(result.state).map(item => ({ kind: item.kind, id: item.id })),
      [{ kind: 'test', id: 'original-quarantined-test' }]);
    assert.ok(resourceReleaseBarrier(result.state));
    const eventCount = result.state.runtimeEvents.length;
    const repeated = await advanceIteration(result.state, noEffects);
    assert.equal(repeated.changed, false);
    assert.equal(repeated.state.runtimeEvents.length, eventCount);
    assert.deepEqual(repeated.state.agent, originalAgent);

    // Simulate the existing trusted projection receiving the same task's later
    // original release. This fixture is not an OS release proof or a repair API.
    repeated.state.benchmark.resourceRelease = { confirmed: true, status: 'confirmed' };
    const assessment = inspectLeanRun({ state: repeated.state, tasks: [{ id: 'original-quarantined-test',
      missionId: 'MIS', status: 'failed', resourceRelease: { confirmed: true, status: 'confirmed' } }] }, 'MIS', 1);
    assert.equal(assessment.resourcesReleased, true, 'All independently released owners permit harness cleanup');
    assert.equal(assessment.blocked, true, 'Original Mission failure remains visible');
    assert.equal(assessment.completed, false, 'Physical release does not turn this failure into successful experiment completion');
    assert.equal(repeated.state.missionBudgetStartedAt, '2026-11-01T00:00:00.000Z');
    assert.deepEqual(repeated.state.agent, originalAgent);
  }

  const unknown = makeState({
    agent: { runId: 'original-unknown-agent', status: 'failed',
      resourceRelease: { confirmed: false, status: 'quarantined', quarantined: true },
      primaryFailure: { code: 'ORIGINAL_PROVIDER_RELEASE_UNKNOWN' } },
    benchmark: { status: 'complete', testTaskId: 'released-test', resourceRelease: { confirmed: true } },
    workflowRecovery: { resourceRelease: { confirmed: false, status: 'quarantined', quarantined: true,
      resources: [{ kind: 'agent', id: 'original-unknown-agent', confirmed: false, status: 'quarantined' }] } },
  });
  unknown.iterationStats.generationStartRunIds = ['original-unknown-agent'];
  const originalUnknownRelease = structuredClone(unknown.agent.resourceRelease);
  const blocked = await advanceIteration(unknown, noEffects);
  assert.equal(blocked.action, 'needs_human');
  assert.equal(blocked.state.agent.status, 'needs_human', 'The Agent itself remains quarantined when its own release is unknown');
  assert.equal(blocked.state.agent.runId, 'original-unknown-agent');
  assert.deepEqual(blocked.state.agent.resourceRelease, originalUnknownRelease);
  assert.equal(blocked.state.agent.primaryFailure.code, 'ORIGINAL_PROVIDER_RELEASE_UNKNOWN');
  assert.equal(isExecutionReleased(blocked.state.agent), false);
  assert.ok(resourceReleaseBarrier(blocked.state));
  assert.equal(inspectLeanRun({ state: blocked.state, tasks: [{ id: 'released-test', missionId: 'MIS',
    status: 'completed', resourceRelease: { confirmed: true } }] }, 'MIS', 1).resourcesReleased, false);
}

assert.equal((await advanceIteration(makeState({ stage: 'published', knowledgeMaintenance: { status: 'completed' } }), deps)).action, 'completed');

// 综合阶段预算超时 → cancel + research_timeout（projectState 后续收敛产笔记）
resetCounters();
let timeout = await advanceIteration(makeState({ researchAgent: { status: 'running', runPhase: 'synthesize', runId: 'codex_research_1', startedAt: new Date(Date.now() - 21 * 60 * 1000).toISOString(), budgetMs: 20 * 60 * 1000 } }), deps);
assert.equal(timeout.action, 'research_timeout');
assert.equal(cancelResearchCalls, 1);

// 同步研究员（停滞升级）运行中 → 主循环串行等待
resetCounters();
let syncWait = await advanceIteration(makeState({ researchAgent: { status: 'running', synchronous: true, runId: 'codex_research_1', startedAt: new Date().toISOString(), budgetMs: 20 * 60 * 1000 } }), deps);
assert.equal(syncWait.action, 'wait_research');
assert.equal(startResearchCalls, 0);
assert.equal(startMainRoundCalls, 0);

// 异步研究员（操作员触发）运行中 → 主循环不阻塞（放行到 round 计数/停滞检测等）
resetCounters();
let asyncRun = await advanceIteration(makeState({ researchAgent: { status: 'running', synchronous: false, runId: 'codex_research_1', startedAt: new Date().toISOString(), budgetMs: 20 * 60 * 1000 } }), deps);
assert.notEqual(asyncRun.action, 'wait_research');
assert.equal(asyncRun.action, 'none', 'async research must not stall the main loop');

// Agent 识别硬基线缺失 → 自动提交 baseline，而不是停在 diagnosis
resetCounters();
const baselineAuto = await advanceIteration(makeState({
  stage: 'diagnosis',
  agent: {
    status: 'completed',
    result: {
      summary: '缺少同 runner 同 shape baseline',
      nextAction: { title: '先物化并排队测试权威单文件基线', reason: '需要 baseline run.py 和 runner 测量' },
    },
  },
  baseline: { required: true, status: 'missing' },
}), deps);
assert.equal(baselineAuto.action, 'baseline_started');
assert.equal(startBaselineCalls, 1);
assert.equal(baselineAuto.state.baseline.status, 'running');

// 研究员终态 → 价值闸 → research_injected（addresses_failure → inject）
resetCounters();
const gatedState = makeState({
  researchAgent: { status: 'completed', runId: 'codex_research_1', runtimeKind: 'codex-cli' },
  researchNotes: [{ id: 'note_codex_research_1', runId: 'codex_research_1', direction: '调研 async dispatch', summary: 'async dispatch 导致 correctness boundary mismatch', findings: [], suggestedDirections: [], sources: [] }],
  failureRecords: [{ id: 'fail.1', title: 'async dispatch', failure: { code: 'CORRECTNESS_BOUNDARY_MISMATCH' }, decisionReason: '数值偏差' }],
});
let gated = await advanceIteration(gatedState, deps);
// 通过价值筛选 != 已注入：这里只到「材料可用」，researchAgent 绝不提前声称 injected。
assert.equal(gated.action, 'research_available');
assert.equal(gated.state.iterationStats.lastResearchRunId, 'codex_research_1');
assert.ok(gated.state.iterationStats.pendingInjection);
assert.equal(gated.state.iterationStats.pendingInjection.stage, 'available');
assert.notEqual(gated.state.researchAgent.injected, true, 'researchAgent 不得在真正提交前声称 injected');
assert.equal(gated.state.researchAgent.injection.status, 'available');
// 幂等：同态再次调用不再重复价值闸（lastResearchRunId 已记）
gated = await advanceIteration(gated.state, deps);
assert.equal(gated.state.iterationStats.pendingInjection === null || gated.action !== 'research_injected', true);

// 研究者写出的 findings 是散文，长度远超 string() 的 160 字符默认上限。
// 证据条目必须与同级的 problem/hypothesis 共用 2000 的界：247 字符的 finding 是常态，
// 不是越界（2026-09-20 cold-start E2E 的笔记正是 162/247 字符）。
resetCounters();
const longFinding = 'x'.repeat(247);
const proseState = makeState({
  researchAgent: { status: 'completed', runId: 'codex_research_prose', runtimeKind: 'codex-cli' },
  researchNotes: [{ id: 'note_prose', runId: 'codex_research_prose', direction: '调研 async dispatch', summary: 'async dispatch 导致 correctness boundary mismatch', findings: [longFinding], suggestedDirections: ['尝试 async cache'], sources: [] }],
  failureRecords: [{ id: 'fail.1', title: 'async dispatch', failure: { code: 'CORRECTNESS_BOUNDARY_MISMATCH' }, decisionReason: '数值偏差' }],
});
const prose = await advanceIteration(proseState, deps);
assert.equal(prose.action, 'research_available', '常态长度的研究 findings 不得被拒');
assert.equal(prose.state.iterationStats.pendingInjection.advisory.items[0].evidence[0].length, 247);
const proseEvent = [...prose.state.runtimeEvents].reverse().find((event) => event.type === 'research.value_gated');
assert.equal(proseEvent.payload.proseOversize, 0, '软线以内不得被记账为偏长');
assert.equal(proseEvent.payload.proseTruncated, 0);

// 两档口径：软线以上仍原样通过（只是记账），只有超过硬线才截断。
// 2001 字符落在软线之外、硬线之内，必须一字不动地送达——它此前正是被硬拒的那一档。
resetCounters();
const softState = makeState({
  researchAgent: { status: 'completed', runId: 'codex_research_soft', runtimeKind: 'codex-cli' },
  researchNotes: [{ id: 'note_soft', runId: 'codex_research_soft', direction: '调研 async dispatch', summary: 'async dispatch 导致 correctness boundary mismatch', findings: ['y'.repeat(2_001)], suggestedDirections: ['尝试 async cache'], sources: [] }],
  failureRecords: [{ id: 'fail.1', title: 'async dispatch', failure: { code: 'CORRECTNESS_BOUNDARY_MISMATCH' }, decisionReason: '数值偏差' }],
});
const soft = await advanceIteration(softState, deps);
assert.equal(soft.action, 'research_available', '软线以外、硬线以内的散文不得被拒也不得被截');
assert.equal(soft.state.iterationStats.pendingInjection.advisory.items[0].evidence[0].length, 2_001, '硬线以内必须原样送达');
const softEvent = [...soft.state.runtimeEvents].reverse().find((event) => event.type === 'research.value_gated');
assert.equal(softEvent.payload.proseOversize, 1, '越过软线要记账');
assert.equal(softEvent.payload.proseTruncated, 0, '未越硬线就不得声称截断');

// 超过硬线才截断：截到硬线，且必须留下「截了几条、原本多长」的痕迹。
resetCounters();
const hardState = makeState({
  researchAgent: { status: 'completed', runId: 'codex_research_hard', runtimeKind: 'codex-cli' },
  researchNotes: [{ id: 'note_hard', runId: 'codex_research_hard', direction: '调研 async dispatch', summary: 'async dispatch 导致 correctness boundary mismatch', findings: ['z'.repeat(9_001)], suggestedDirections: ['尝试 async cache'], sources: [] }],
  failureRecords: [{ id: 'fail.1', title: 'async dispatch', failure: { code: 'CORRECTNESS_BOUNDARY_MISMATCH' }, decisionReason: '数值偏差' }],
});
const hard = await advanceIteration(hardState, deps);
assert.equal(hard.action, 'research_available', '超过硬线只能截断，不得退回成「无材料」');
assert.equal(hard.state.iterationStats.pendingInjection.advisory.items[0].evidence[0].length, 8_000, '截断到硬线');
const hardEvent = [...hard.state.runtimeEvents].reverse().find((event) => event.type === 'research.value_gated');
assert.equal(hardEvent.payload.proseMaxLength, 9_001, '记账必须记原始长度，不能只记截断后的');
assert.equal(hardEvent.payload.proseTruncated, 1);

// 但封装失败本身仍绝不能让迭代循环停摆：降级为「本轮无材料」，且必须记下 lastResearchRunId，
// 否则同一条笔记每个 tick 重新抛一次，运行时被永久卡死（这是 2026-09-20 E2E 真实故障）。
// 驱动它的是一个承载身份的字段——noteId 超长会被 identifier 硬拒，这条路径永远不走截断。
resetCounters();
const rejectedState = makeState({
  researchAgent: { status: 'completed', runId: 'codex_research_rejected', runtimeKind: 'codex-cli' },
  researchNotes: [{ id: 'note_'.padEnd(200, 'q'), runId: 'codex_research_rejected', direction: '调研 async dispatch', summary: 'async dispatch 导致 correctness boundary mismatch', findings: ['正常长度的finding'], suggestedDirections: ['尝试 async cache'], sources: [] }],
  failureRecords: [{ id: 'fail.1', title: 'async dispatch', failure: { code: 'CORRECTNESS_BOUNDARY_MISMATCH' }, decisionReason: '数值偏差' }],
});
const rejected = await advanceIteration(rejectedState, deps);
assert.equal(rejected.action, 'research_noted', '封装被拒时不得声称材料可用');
assert.equal(rejected.state.iterationStats.pendingInjection, null);
assert.equal(rejected.state.iterationStats.lastResearchRunId, 'codex_research_rejected', '被拒的笔记也必须记账，否则每个 tick 重抛');
assert.equal(rejected.state.researchAgent.injection.status, 'discarded');
const rejectedEvent = [...rejected.state.runtimeEvents].reverse().find((event) => event.type === 'research.value_gated');
assert.equal(rejectedEvent.payload.advisoryRejected, 'EXPERIENCE_INVALID');
// 幂等：被拒的笔记已记账，下一次 tick 不再重新过一遍价值闸。
// 判据是价值闸事件的条数不再增长——只看返回值不够，重抛会在这里再追加一条。
const valueGateCount = (s) => s.runtimeEvents.filter((event) => event.type === 'research.value_gated').length;
const before = valueGateCount(rejected.state);
const afterRejection = await advanceIteration(rejected.state, deps);
assert.notEqual(afterRejection.action, 'research_noted', '同一条笔记不得被反复处理');
assert.equal(valueGateCount(afterRejection.state), before, '被拒的笔记不得在每个 tick 上重新入闸');

// 连续被拒转人工：单轮降级是对的，连续被拒就不是「本轮无材料」而是契约与生产者不匹配。
// 继续静默降级会让它在审计里显示成「研究没产出」，归因整个错掉。
const rejectingNote = (runId) => ({ id: `note_${runId}`.padEnd(200, 'q'), runId, direction: '调研 async dispatch', summary: 'async dispatch 导致 correctness boundary mismatch', findings: ['正常长度的finding'], suggestedDirections: ['尝试 async cache'], sources: [] });
// latestNote 取的是第一条属于该 Mission 的笔记，所以新笔记要放在最前。
const nextResearchState = (state, runId) => ({ ...state, researchAgent: { ...state.researchAgent, status: 'completed', runId }, researchNotes: [rejectingNote(runId), ...(state.researchNotes || [])] });
resetCounters();
let rejectionRun = await advanceIteration(makeState({ researchAgent: { status: 'completed', runId: 'codex_reject_1', runtimeKind: 'codex-cli' }, researchNotes: [rejectingNote('codex_reject_1')], failureRecords: [{ id: 'fail.1', title: 'async dispatch', failure: { code: 'CORRECTNESS_BOUNDARY_MISMATCH' }, decisionReason: '数值偏差' }] }), deps);
assert.equal(rejectionRun.action, 'research_noted', '第一次被拒只降级，不转人工');
assert.equal(rejectionRun.state.iterationStats.consecutiveAdvisoryRejected, 1);
rejectionRun = await advanceIteration(nextResearchState(rejectionRun.state, 'codex_reject_2'), deps);
assert.equal(rejectionRun.action, 'research_noted', '第二次被拒仍只降级');
assert.equal(rejectionRun.state.iterationStats.consecutiveAdvisoryRejected, 2);
rejectionRun = await advanceIteration(nextResearchState(rejectionRun.state, 'codex_reject_3'), deps);
assert.equal(rejectionRun.action, 'needs_human', '连续被拒达到上限必须转人工，而不是继续静默降级');
assert.equal(rejectionRun.state.iterationStats.loopStatus, 'needs_human');
assert.equal(rejectionRun.state.iterationStats.loopStatusReason, 'advisory_contract_mismatch');
assert.equal(rejectionRun.state.iterationStats.consecutiveAdvisoryRejected, 3);
assert.equal(rejectionRun.state.researchAgent.injection.status, 'discarded');
// 转人工的笔记同样已记账：恢复后不得重放这一条。
assert.equal(rejectionRun.state.iterationStats.lastResearchRunId, 'codex_reject_3');

// 中间成功一次就把连续计数清零：偶发被拒不该累积成人工介入。
resetCounters();
let recovered = await advanceIteration(makeState({ researchAgent: { status: 'completed', runId: 'codex_reject_a', runtimeKind: 'codex-cli' }, researchNotes: [rejectingNote('codex_reject_a')], failureRecords: [{ id: 'fail.1', title: 'async dispatch', failure: { code: 'CORRECTNESS_BOUNDARY_MISMATCH' }, decisionReason: '数值偏差' }] }), deps);
recovered = await advanceIteration(nextResearchState(recovered.state, 'codex_reject_b'), deps);
assert.equal(recovered.state.iterationStats.consecutiveAdvisoryRejected, 2);
const goodState = { ...recovered.state, researchAgent: { ...recovered.state.researchAgent, status: 'completed', runId: 'codex_reject_ok' }, researchNotes: [{ id: 'note_reject_ok', runId: 'codex_reject_ok', direction: '调研 async dispatch', summary: 'async dispatch 导致 correctness boundary mismatch', findings: ['正常长度的finding'], suggestedDirections: ['尝试 async cache'], sources: [] }, ...recovered.state.researchNotes] };
const good = await advanceIteration(goodState, deps);
assert.equal(good.action, 'research_available', '封装成功的一轮不得被判为被拒');
assert.equal(good.state.iterationStats.consecutiveAdvisoryRejected, 0, '一旦封装成功，连续被拒计数必须清零');

// pendingInjection → 自动续跑（startMainRound 一次，交付材料）
resetCounters();
const resumeState = makeState({
  iterationStats: { lastResearchRunId: 'codex_research_1', researchRounds: 1, pendingInjection: { noteId: 'n1', briefing: '研究员简报', value: 'high', stage: 'available' }, consecutiveNoAdopt: 0 },
});
let resumed = await advanceIteration(resumeState, deps);
// 历史材料（无 advisory 封装）以「本轮真实启动了执行端 run」为提交证据：提交后才清除材料。
assert.equal(resumed.action, 'resumed_agent');
assert.equal(startMainRoundCalls, 1);
assert.equal(resumed.state.iterationStats.pendingInjection, null);
assert.equal(resumed.state.iterationStats.researchInjection.status, 'submitted');
assert.equal(resumed.state.iterationStats.researchInjection.evidence, 'legacy-round-started');

// 启动未成功（stub 不产生 run）时不得声称已提交，材料必须保留并可恢复。
resetCounters();
const blockedState = makeState({
  iterationStats: { lastResearchRunId: 'codex_research_2', researchRounds: 1, pendingInjection: { noteId: 'n2', briefing: '研究员简报', value: 'high', stage: 'available' }, consecutiveNoAdopt: 0 },
});
const blockedDeps = { ...deps, runtimeMode: 'reference-fixture', startMainRound: async ({ state: inner }) => inner };
const blocked = await advanceIteration(blockedState, blockedDeps);
assert.equal(blocked.action, 'research_delivery_deferred');
assert.ok(blocked.state.iterationStats.pendingInjection, '未提交的材料不能被提前丢弃');
assert.equal(blocked.state.iterationStats.pendingInjection.stage, 'uncertain');
assert.equal(blocked.state.iterationStats.pendingInjection.delivery.reason, 'preflight_blocked');

// 轮次结算：runHistory[0] 新 → round_counted，计数 increment
resetCounters();
const roundState = makeState({
  runHistory: [{ runId: 'run_1', stage: 'diagnosis', decisionReview: { resolution: null } }],
});
let counted = await advanceIteration(roundState, deps);
assert.equal(counted.action, 'round_counted');
assert.equal(counted.state.iterationStats.consecutiveNoAdopt, 1);
assert.equal(counted.state.iterationStats.consecutiveNoProgress, 1, 'the first archived round is not double-counted');
// 幂等：lastCountedRunId 已记，不再重复计数
counted = await advanceIteration(counted.state, deps);
assert.equal(counted.action !== 'round_counted', true);

// 当前已完成 evidence 轮也要结算；下一次调用自动续跑下一主轮
resetCounters();
const terminalEvidence = makeState({
  stage: 'evidence',
  agent: { status: 'completed', runId: 'codex_done', goal: '优化 C500 延迟' },
  benchmark: { status: 'complete', result: { latencyUs: 55 } },
  decisionReview: { status: 'resolved', recommendation: 'reference', resolution: { outcome: 'reference' }, resolvedAt: new Date().toISOString() },
});
let terminalCounted = await advanceIteration(terminalEvidence, deps);
assert.equal(terminalCounted.action, 'round_counted');
assert.equal(terminalCounted.state.iterationStats.lastCountedRunId, 'codex_done');
assert.equal(terminalCounted.state.iterationStats.consecutiveNoAdopt, 1);
let terminalResumed = await advanceIteration(terminalCounted.state, deps);
assert.equal(terminalResumed.action, 'resumed_agent');
assert.equal(startMainRoundCalls, 1);

// 诊断轮无候选：计入未采纳轮次；下一 tick 自动再开主轮
resetCounters();
const noCandidateRound = makeState({
  stage: 'diagnosis',
  agent: { status: 'completed', runId: 'codex_no_candidate', goal: '优化 paged attention' },
  baseline: { required: true, status: 'complete' },
  candidateEvaluations: [],
});
let noCandidateCounted = await advanceIteration(noCandidateRound, deps);
assert.equal(noCandidateCounted.action, 'round_counted');
assert.equal(noCandidateCounted.state.iterationStats.consecutiveNoAdopt, 1);
let noCandidateResumed = await advanceIteration(noCandidateCounted.state, deps);
assert.equal(noCandidateResumed.action, 'resumed_agent');
assert.equal(startMainRoundCalls, 1);

// 停滞升级：连续 3 轮无采纳 + 主线程空闲 → startResearch
resetCounters();
const stallState = makeState({
  runHistory: [{ runId: 'run_1', stage: 'diagnosis', decisionReview: { resolution: null } }],
  iterationStats: { consecutiveNoAdopt: 3, lastCountedRunId: 'run_1', lastResearchRunId: null, researchRounds: 0, pendingInjection: null },
});
let escalated = await advanceIteration(stallState, deps);
assert.equal(escalated.action, 'research_escalated');
assert.equal(startResearchCalls, 1);
// 停滞升级走的是建议型旁路：没有前置来源解析，主线不该空等它（材料在轮次冻结边界注入）。
assert.equal(lastResearchSynchronous, false, 'an advisory escalation must not block the main line: it has no source resolution to wait for');
assert.match(escalated.state.researchAgent.direction, /C500/);
// 关键回归：已有 baseline 的优化默认走建议型研究，绝不回落到 acquire 重新找仓库。
assert.equal(lastResearchRunPhase, 'advisory', 'stagnation escalation must start the advisory phase, never the default acquire phase');
assert.equal(lastResearchBudgetMs, RESEARCH_ADVISORY_BUDGET_MS, 'the loop passes the policy budget through explicitly');
assert.equal(lastResearchTrigger, RESEARCH_TRIGGERS.STAGNATION);
assert.ok(escalated.state.runtimeEvents.some((event) => event.type === 'research.requested' && event.payload?.phase === 'advisory'));

// 同步研究采集阶段无资料/无笔记：计为一次研究尝试，清空停滞计数，下一 tick 应继续主候选循环
resetCounters();
const noMaterialResearch = makeState({
  stage: 'diagnosis',
  agent: { status: 'completed', runId: 'codex_failed_candidate', goal: '优化 paged attention' },
  baseline: { required: true, status: 'complete' },
  benchmark: { status: 'failed', purpose: 'candidate', logs: [{ message: 'runner timeout' }] },
  decisionReview: { status: 'resolved', recommendation: 'reject', resolution: { outcome: 'reject' } },
  failureRecords: [{ id: 'fail.timeout', title: 'runner timeout', decisionReason: 'runner timeout' }],
  candidateEvaluations: [{ id: 'candidate-01', classification: 'rejected' }],
  researchAgent: { status: 'cancelled', runPhase: 'acquire', acquireHandled: true, runId: 'research_no_material', synchronous: true },
  researchNotes: [],
  iterationStats: { round: 3, consecutiveNoAdopt: 3, lastCountedRunId: 'codex_failed_candidate', lastResearchRunId: null, researchRounds: 0, pendingInjection: null },
});
const noMaterialRecorded = await advanceIteration(noMaterialResearch, deps);
assert.equal(noMaterialRecorded.action, 'research_noted');
assert.equal(noMaterialRecorded.state.iterationStats.consecutiveNoAdopt, 0);
const noMaterialResumed = await advanceIteration(noMaterialRecorded.state, deps);
assert.equal(noMaterialResumed.action, 'resumed_agent');
assert.equal(startMainRoundCalls, 1);

// 主线程活跃 → wait_main（候选/验证/证据期间不自动开新轮）
resetCounters();
const activeState = makeState({ agent: { status: 'running', runId: 'codex_MAIN' } });
assert.equal((await advanceIteration(activeState, deps)).action, 'wait_main');
assert.equal(startMainRoundCalls, 0);

// 取消释放超过有限窗口后必须收敛为可观察的人工阻断，而不是永远
// 返回 resource_release_pending；屏障本身仍保留，禁止任何新写入。
const quarantinedReleaseState = makeState({
  agent: {
    status: 'cancel_requested',
    runId: 'codex_ORPHAN',
    resourceRelease: { confirmed: false, status: 'unconfirmed', blocked: true, quarantined: true },
    primaryFailure: { code: 'CODEX_TLS_TRUST_FAILED' },
  },
  workflowRecovery: {
    resourceRelease: {
      confirmed: false, status: 'unconfirmed', blocked: true, quarantined: true,
      resources: [{ kind: 'agent', id: 'codex_ORPHAN', confirmed: false, status: 'unconfirmed', blocked: true, quarantined: true }],
    },
  },
});
const quarantinedAdvance = await advanceIteration(quarantinedReleaseState, deps);
assert.equal(quarantinedAdvance.action, 'needs_human');
assert.equal(quarantinedAdvance.state.iterationStats.loopStatus, 'needs_human');
assert.equal(quarantinedAdvance.state.iterationStats.loopStatusReason, 'resource_release_unconfirmed');
assert.equal(quarantinedAdvance.state.missions[0].status, 'needs_human');
assert.equal(quarantinedAdvance.state.agent.status, 'needs_human');
assert.ok(quarantinedAdvance.state.runtimeEvents.some((event) => event.type === 'loop.resource_release_quarantined'));

// 研究员不可用（startResearch 不产生 runId，如非 codex-cli 模式）→ 不升级、不发误导审计
resetCounters();
const noopEscalation = await advanceIteration(makeState({
  runHistory: [{ runId: 'run_1', stage: 'diagnosis', decisionReview: { resolution: null } }],
  iterationStats: { consecutiveNoAdopt: 3, lastCountedRunId: 'run_1', lastResearchRunId: null, researchRounds: 0, pendingInjection: null },
}), { ...deps, startResearch: async ({ state }) => state });
assert.equal(noopEscalation.action, 'none');
assert.equal(startResearchCalls, 0);

// ---- 全局兜底：防无休止兜圈 ----
// max_rounds
assert.equal(detectLoopGuard({ iterationStats: { round: MAX_ROUNDS - 1 } }), null);
let guarded = await advanceIteration(makeState({ iterationStats: { round: MAX_ROUNDS, lastCountedRunId: 'run_1', consecutiveNoAdopt: 0 } }), deps);
assert.equal(guarded.action, 'needs_human');
assert.equal(guarded.state.iterationStats.loopStatusReason, 'max_rounds');
// max_research
guarded = await advanceIteration(makeState({ iterationStats: { researchRounds: MAX_RESEARCH_ESCALATIONS, lastResearchRunId: 'n1', consecutiveNoAdopt: 0 } }), deps);
assert.notEqual(guarded.action, 'needs_human', 'max_research no longer stops the main loop');
assert.equal(detectLoopGuard({ iterationStats: { researchRounds: MAX_RESEARCH_ESCALATIONS } }), null);
assert.equal(isResearchExhausted(guarded.state), true);
// explicit mission budget replaces fixed max_research/max_rounds guards
guarded = await advanceIteration(makeState({
  missionBudgetMs: 5 * 60 * 60 * 1000,
  missionBudgetStartedAt: new Date().toISOString(),
  iterationStats: { round: MAX_ROUNDS + 1, researchRounds: MAX_RESEARCH_ESCALATIONS, lastResearchRunId: 'n1', consecutiveNoAdopt: 0 },
}), deps);
assert.notEqual(guarded.action, 'needs_human');
// total_budget（loopStartedAt 在预算时长之前）
guarded = await advanceIteration(makeState({ iterationStats: { round: 1, loopStartedAt: new Date(Date.now() - TOTAL_BUDGET_MS - 1000).toISOString(), lastCountedRunId: 'run_1', consecutiveNoAdopt: 0 } }), deps);
assert.equal(guarded.action, 'needs_human');
assert.equal(guarded.state.iterationStats.loopStatusReason, 'total_budget');
guarded = await advanceIteration(makeState({
  missionBudgetMs: 1,
  missionBudgetStartedAt: new Date(Date.now() - 1000).toISOString(),
  iterationStats: { round: 1, loopStartedAt: new Date().toISOString(), lastCountedRunId: 'run_1', consecutiveNoAdopt: 0 },
}), deps);
assert.equal(guarded.action, 'needs_human');
assert.equal(guarded.state.iterationStats.loopStatusReason, 'total_budget');
guarded = await advanceIteration(makeState({
  objective: { mode: 'maximize' },
  missions: [{ id: 'MIS', goal: '目标不设上限，加速比越高越好', metric: 'latency_p50', objective: { mode: 'maximize' } }],
  missionBudgetMs: 1,
  missionBudgetStartedAt: new Date(Date.now() - 1000).toISOString(),
  iterationStats: { round: 1, loopStartedAt: new Date().toISOString(), lastCountedRunId: 'run_1', consecutiveNoAdopt: 0 },
  currentBest: { candidateId: 'best', value: '42 us' },
}), deps);
assert.equal(guarded.action, 'completed_budget');
assert.equal(guarded.state.stage, 'published');
assert.equal(guarded.state.iterationStats.loopStatus, 'completed');
// needs_human 短路：不再自动升级研究员
resetCounters();
guarded = await advanceIteration(makeState({
  runHistory: [{ runId: 'run_1', stage: 'diagnosis' }],
  iterationStats: { researchRounds: MAX_RESEARCH_ESCALATIONS, lastResearchRunId: 'n1', consecutiveNoAdopt: 3, lastCountedRunId: 'run_1' },
}), deps);
assert.notEqual(guarded.action, 'needs_human');
assert.equal(startResearchCalls, 0);
assert.equal(guarded.state.runtimeEvents.filter((event) => event.type === 'research.exhausted').length, 1);
// 手动接管重置 loopStatus 后循环恢复
guarded = await advanceIteration(makeState({ iterationStats: { loopStatus: 'running', loopStatusReason: null, round: 0, consecutiveNoAdopt: 0 } }), deps);
assert.equal(guarded.action !== 'needs_human', true);

// maximize 平台期：研究耗尽 + 连续无提升达到窗口 → 完成并保留 current best
const plateauState = makeState({
  objective: { mode: 'maximize' },
  missions: [{ id: 'MIS', goal: '不设上限，加速比越高越好', metric: 'latency_p50', objective: { mode: 'maximize' } }],
  iterationStats: { researchRounds: MAX_RESEARCH_ESCALATIONS, researchExhausted: true, consecutiveNoAdopt: PLATEAU_NO_IMPROVE_ROUNDS, lastCountedRunId: 'run_1' },
  currentBest: { candidateId: 'best', value: '40 us' },
});
assert.equal(detectPlateau(plateauState).plateau, true);
guarded = await advanceIteration(plateauState, deps);
assert.equal(guarded.action, 'completed_plateau');
assert.equal(guarded.state.stage, 'published');

// ---- 方向视野检测：死磕识别（收敛守卫） ----
// Settle a completed gain before an old plateau counter can finish a Mission.
const retainedAtPlateau = retainedRound('retained-at-plateau', 39);
const improvingPlateauState = makeState({
  ...retainedAtPlateau,
  agent: { status: 'completed', runId: retainedAtPlateau.runId },
  objective: { mode: 'maximize' },
  missions: [{ id: 'MIS', goal: 'maximize speedup', objective: { mode: 'maximize' } }],
  iterationStats: { researchRounds: MAX_RESEARCH_ESCALATIONS, researchExhausted: true,
    lastCountedRunId: 'previous', consecutiveNoAdopt: 5, consecutiveNoProgress: 5 },
});
const improvedSettlement = await advanceIteration(improvingPlateauState, {});
assert.equal(improvedSettlement.action, 'round_counted', 'new progress settles before plateau evaluation');
assert.equal(improvedSettlement.state.iterationStats.consecutiveNoAdopt, 6, 'retain is still not adoption');
assert.equal(improvedSettlement.state.iterationStats.consecutiveNoProgress, 0);
assert.equal(improvedSettlement.state.iterationStats.lastRoundOutcome, 'improved_current_best');
assert.equal(improvedSettlement.state.stage, 'evidence', 'no target/publication transition');
const restoredImprovement = JSON.parse(JSON.stringify(improvedSettlement.state));
assert.equal(detectPlateau(restoredImprovement).plateau, false);
assert.equal(detectStagnation(restoredImprovement).stagnated, false);
assert.notEqual((await advanceIteration(restoredImprovement, {})).action, 'round_counted', 'reload does not recount');
const legacyRetainedCurrent = JSON.parse(JSON.stringify(improvedSettlement.state));
delete legacyRetainedCurrent.iterationStats.consecutiveNoProgress;
assert.equal(detectPlateau(legacyRetainedCurrent).plateau, false, 'legacy live retention is visible before archive');
const genuinePlateau = JSON.parse(JSON.stringify(restoredImprovement));
genuinePlateau.iterationStats.consecutiveNoProgress = PLATEAU_NO_IMPROVE_ROUNDS;
genuinePlateau.iterationStats.lastCountedRunId = 'later';
genuinePlateau.agent = { status: 'idle' };
genuinePlateau.stage = 'diagnosis';
assert.equal(detectPlateau(genuinePlateau).plateau, true, 'later non-improvement still terminates');

// 同方向 + 同错误码（重复无进展）→ 死磕
const tunnel = detectTunnelVision({ failureRecords: [
  { id: 'f1', title: 'Adaptive tile shape', failure: { code: 'CORRECTNESS_BOUNDARY_MISMATCH' }, decisionReason: 'tile boundary' },
  { id: 'f2', title: 'Tile shape retry', failure: { code: 'CORRECTNESS_BOUNDARY_MISMATCH' }, decisionReason: 'tile boundary again' },
  { id: 'f3', title: 'Shape tile again', failure: { code: 'CORRECTNESS_BOUNDARY_MISMATCH' }, decisionReason: 'tile boundary persists' },
] });
assert.equal(tunnel.tunnelVision, true);
assert.match(tunnel.reason, /shape 特化/);
// 同方向但错误码在变（有信息地演进）→ 收敛守卫放行，不判死磕（方向值得多试）
const converging = detectTunnelVision({ failureRecords: [
  { id: 'f1', title: 'Async dispatch plan', failure: { code: 'CODEX_AUTH_FAILED' }, decisionReason: 'auth' },
  { id: 'f2', title: 'Async dispatch cache', failure: { code: 'CODEX_RATE_LIMITED' }, decisionReason: 'rate' },
  { id: 'f3', title: 'Async dispatch mirror', failure: { code: 'CODEX_NETWORK_FAILED' }, decisionReason: 'network' },
] });
assert.equal(converging.tunnelVision, false);
// 不同方向 → 不判
const diverse = detectTunnelVision({ failureRecords: [
  { id: 'f1', title: 'Tile optimization', failure: { code: 'X1' } },
  { id: 'f2', title: 'Memory layout', failure: { code: 'X2' } },
  { id: 'f3', title: 'Launch overhead', failure: { code: 'X3' } },
] });
assert.equal(diverse.tunnelVision, false);

// ---- 中文分词（B1）：价值闸与死磕检测对中文有效 ----
const zhNovel = evaluateResearchValue({
  research: { summary: '研究员分析了天数平台的显存带宽与访存模式，发现连续访存可降低 bank conflict', findings: ['连续访存减少 bank 冲突'], suggestedDirections: ['尝试 swizzle 布局'], sources: [{ title: '平台文档', url: 'https://x.invalid' }] },
  knowledge: {},
});
assert.equal(zhNovel.inject, true, '中文研究笔记应被识别为 novel（≥5 token）');
assert.equal(zhNovel.value, 'medium');

const zhAddressesFailure = evaluateResearchValue({
  research: { summary: '迁移到天数平台时发生 shape 边界不一致，需检查 tile 划分', findings: [] },
  knowledge: { failureRecords: [{ id: 'fail.zh', title: '天数平台 shape 边界失败', failure: { code: 'CORRECTNESS_BOUNDARY_MISMATCH' }, decisionReason: 'tile 划分' }] },
});
assert.equal(zhAddressesFailure.inject, true, '中文调研命中已知失败 → 注入');
assert.equal(zhAddressesFailure.value, 'high');

// 中文 + 同错误码重复 → 判死磕
const zhTunnel = detectTunnelVision({ failureRecords: [
  { id: 'zf1', title: '迁移天数 tile 边界失败', failure: { code: 'CORRECTNESS_BOUNDARY_MISMATCH' }, decisionReason: 'tile 划分' },
  { id: 'zf2', title: '天数 tile 边界再失败', failure: { code: 'CORRECTNESS_BOUNDARY_MISMATCH' }, decisionReason: 'tile 划分仍不对' },
  { id: 'zf3', title: 'tile 边界依然失败', failure: { code: 'CORRECTNESS_BOUNDARY_MISMATCH' }, decisionReason: 'tile 划分持续' },
] });
assert.equal(zhTunnel.tunnelVision, true, '中文同错误码 + 同方向族 → 判死磕');

// 中文但错误码在变（有信息地演进）→ 收敛守卫放行，不判死磕
const zhConverging = detectTunnelVision({ failureRecords: [
  { id: 'zc1', title: '迁移天数 认证失败', failure: { code: 'CODEX_AUTH_FAILED' } },
  { id: 'zc2', title: '迁移天数 限流失败', failure: { code: 'CODEX_RATE_LIMITED' } },
  { id: 'zc3', title: '迁移天数 网络失败', failure: { code: 'CODEX_NETWORK_FAILED' } },
] });
assert.equal(zhConverging.tunnelVision, false, '中文但错误码在变（有信息地演进）→ 收敛守卫放行');

// ---- 调研方向简报：已试方向 + 继续/换方向 + ROI 排序 ----
const visionDirection = selectResearchDirection({
  activeMissionId: 'MIS', missions: [{ id: 'MIS', goal: '降低 C500 延迟', hardware: ['C500'], metric: 'latency_p50' }],
  candidateEvaluations: [{ id: 'c1', title: 'Adaptive tile', classification: 'reference', decisionReason: '边界失败' }],
  failureRecords: [{ id: 'fail.1', title: 'Tile 边界失败', failure: { code: 'CORRECTNESS_BOUNDARY_MISMATCH' } }],
});
assert.match(visionDirection, /已尝试方向/);
assert.match(visionDirection, /最容易获取收益/);
assert.match(visionDirection, /继续当前方向，还是换方向/);

// ---- 隧道视野升级：同方向重复失败 + 主线程空闲 → 异步（并行）触发研究员 ----
resetCounters();
const visionState = makeState({
  runHistory: [],
  failureRecords: [
    { id: 'f1', title: 'Adaptive tile shape', failure: { code: 'CORRECTNESS_BOUNDARY_MISMATCH' }, decisionReason: 'tile boundary' },
    { id: 'f2', title: 'Tile shape retry', failure: { code: 'CORRECTNESS_BOUNDARY_MISMATCH' }, decisionReason: 'tile boundary again' },
    { id: 'f3', title: 'Shape tile again', failure: { code: 'CORRECTNESS_BOUNDARY_MISMATCH' }, decisionReason: 'tile boundary persists' },
  ],
  iterationStats: { consecutiveNoAdopt: 0, lastCountedRunId: null, lastResearchRunId: null, researchRounds: 0, pendingInjection: null },
});
const visionEscalated = await advanceIteration(visionState, deps);
assert.equal(visionEscalated.action, 'research_escalated');
assert.equal(lastResearchSynchronous, false, 'tunnel vision escalation should be async (parallel review, main thread continues)');
assert.match(visionEscalated.state.researchAgent.direction, /最容易获取收益/);
assert.equal(lastResearchRunPhase, 'advisory', 'tunnel vision escalation also uses the advisory phase');
assert.equal(lastResearchTrigger, RESEARCH_TRIGGERS.TUNNEL_VISION);

// 关闭自动研究：同一停滞状态不得从升级分支偷偷启动采集，也不放宽任何门禁
resetCounters();
const researchOffState = makeState({
  missions: [{ id: 'MIS', goal: '优化 C500 延迟', hardware: ['C500'], metric: 'latency_p50', sourcePolicy: { webResearchEnabled: false } }],
  iterationStats: { consecutiveNoAdopt: 3, lastCountedRunId: 'run_1', lastResearchRunId: null, researchRounds: 0, pendingInjection: null },
});
const researchOff = await advanceIteration(researchOffState, deps);
assert.equal(startResearchCalls, 0, 'webResearchEnabled:false must cover the stagnation escalation entry too');
assert.notEqual(researchOff.action, 'research_escalated');
assert.ok(researchOff.state.runtimeEvents.some((event) => event.type === 'research.skipped_disabled' && event.payload?.reasonCode === 'RESEARCH_DISABLED_BY_POLICY'));

// 纯运行故障：先修上游，不触发完整领域研究
resetCounters();
const runtimeFaultState = makeState({
  failureRecords: [{ id: 'f.net', title: 'runner 网络失败', failure: { code: 'ECONNREFUSED' }, decisionReason: 'network unreachable' }],
  iterationStats: { consecutiveNoAdopt: 3, lastCountedRunId: 'run_1', lastResearchRunId: null, researchRounds: 0, pendingInjection: null },
});
const runtimeFault = await advanceIteration(runtimeFaultState, deps);
assert.equal(startResearchCalls, 0, 'a pure runtime fault must not spend a full research budget');
assert.equal(runtimeFault.action, 'none');
assert.ok(runtimeFault.state.runtimeEvents.some((event) => event.type === 'research.skipped_runtime_fault' && event.payload?.faultClass === 'runtime_fault'));

// ---- 两阶段研究员：采集终态 → 注册资料 + 启动综合阶段 ----
// 采集完成且 sourceRoot 有资料 → 启动综合阶段（runPhase=synthesize）
resetCounters();
const acquireDoneState = makeState({
  researchAgent: { status: 'completed', runPhase: 'acquire', runId: 'codex_research_1', sourceRoot: '/tmp/sources', acquireRunId: 'codex_research_1', synthesizeRunId: null, acquireHandled: false, researchDir: '/tmp/research' },
});
const depsWithRegister = { ...deps, acquireSources: async () => ({ sources: Array.from({ length: 7 }, (_value, index) => ({ name: 'source-' + index })), failures: [] }) };
let syn = await advanceIteration(acquireDoneState, depsWithRegister);
assert.equal(syn.action, 'research_synthesizing');
assert.equal(lastResearchRunPhase, 'synthesize');
assert.equal(syn.state.researchAgent.synthesizeRunId, 'codex_research_syn');
assert.equal(syn.state.researchAgent.acquireHandled, true);
// 采集完成但无资料 → 不启动综合，研究结束
resetCounters();
const acquireEmptyState = makeState({
  researchAgent: { status: 'completed', runPhase: 'acquire', runId: 'codex_research_1', sourceRoot: '/tmp/sources', acquireRunId: 'codex_research_1', synthesizeRunId: null, acquireHandled: false },
});
let empty = await advanceIteration(acquireEmptyState, { ...deps, acquireSources: async () => ({ sources: [], failures: [] }) });
assert.equal(empty.action, 'research_no_material');
assert.equal(startResearchCalls, 0);

// ---- 来源根完整性闸门：被改动就停自动流转 ----
// 来源是固定引用。改动过（未提交变更，或 HEAD tree 偏离登记的 tree pin）之后，以它为材料基线的
// 自动流转必须停下等人裁决，而不是拿着换过的材料继续跑。上面 `acquireDoneState` 那一组没有注入
// inspectSourceIntegrity 端口，仍照常进入综合阶段——没有端口就没有证据，不臆造结论。
resetCounters();
const integrityService = createSourceRegistryIntegrityService({
  inspectSources: async () => ({
    ready: false,
    sources: [],
    references: [],
    errors: [{ code: 'SOURCE_REPOSITORY_TREE_MISMATCH', source: 'upstream', detail: 'Source tree metadata 与当前 HEAD tree 不一致。', recordedTree: 'tree-before', tree: 'tree-after' }],
  }),
  appendRuntimeEvent,
});
const modifiedSourceState = makeState({
  researchAgent: { status: 'completed', runPhase: 'acquire', runId: 'codex_research_modified', sourceRoot: '/tmp/sources', acquireRunId: 'codex_research_modified', synthesizeRunId: null, acquireHandled: false, researchDir: '/tmp/research' },
});
const modifiedSource = await advanceIteration(modifiedSourceState, { ...deps, inspectSourceIntegrity: integrityService.inspect });
assert.equal(modifiedSource.action, 'needs_human');
assert.equal(startResearchCalls, 0, 'a modified source root must not proceed to the synthesis stage');
assert.equal(modifiedSource.state.iterationStats.loopStatus, 'needs_human');
assert.equal(modifiedSource.state.iterationStats.loopStatusReason, 'source_root_modified');
assert.ok(modifiedSource.state.runtimeEvents.some((event) => event.type === 'source_registry.integrity_failed'
  && event.payload?.reasonCode === 'source_root_modified' && event.payload?.modified?.[0]?.source === 'upstream'));
// 「停了」必须由守卫兑现，而不是只写在状态里：自动流转的停止点就是 detectLoopGuard 的返回值。
assert.equal(detectLoopGuard(modifiedSource.state), 'source_root_modified',
  'the guard must actually halt auto-advance, or "stopped" is only a claim');

// 核验不了（不是独立 Git 根等）同样停，但理由码不同——不可知不得冒充「被改过」。
resetCounters();
const unverifiableService = createSourceRegistryIntegrityService({
  inspectSources: async () => ({ ready: false, sources: [], references: [], errors: [{ code: 'SOURCE_REPOSITORY_INVALID', source: 'broken', detail: '来源目录不是独立 Git 根目录。' }] }),
  appendRuntimeEvent,
});
const unverifiableSource = await advanceIteration(makeState({
  researchAgent: { status: 'completed', runPhase: 'acquire', runId: 'codex_research_broken', sourceRoot: '/tmp/sources', acquireRunId: 'codex_research_broken', synthesizeRunId: null, acquireHandled: false, researchDir: '/tmp/research' },
}), { ...deps, inspectSourceIntegrity: unverifiableService.inspect });
assert.equal(unverifiableSource.action, 'needs_human');
assert.equal(unverifiableSource.state.iterationStats.loopStatusReason, 'source_root_unverifiable');
assert.equal(detectLoopGuard(unverifiableSource.state), 'source_root_unverifiable');

// 来源干净：闸门放行，照常进入综合阶段。
resetCounters();
const cleanIntegrityService = createSourceRegistryIntegrityService({
  inspectSources: async () => ({ ready: true, sources: [{ id: 'upstream' }], references: [], errors: [] }),
  appendRuntimeEvent,
});
const cleanSource = await advanceIteration(makeState({
  researchAgent: { status: 'completed', runPhase: 'acquire', runId: 'codex_research_clean', sourceRoot: '/tmp/sources', acquireRunId: 'codex_research_clean', synthesizeRunId: null, acquireHandled: false, researchDir: '/tmp/research' },
}), { ...deps, acquireSources: async () => ({ sources: [{ name: 'upstream' }], failures: [] }), inspectSourceIntegrity: cleanIntegrityService.inspect });
assert.equal(cleanSource.action, 'research_synthesizing');
assert.equal(cleanSource.state.iterationStats.loopStatus, 'running');

// 端口缺失不得被静默当成「没有材料」：显式标注理由，并退回兼容口径而不是假装 0 收获
resetCounters();
const portMissingState = makeState({
  researchAgent: { status: 'completed', runPhase: 'acquire', runId: 'codex_research_port', sourceRoot: '/tmp/sources', acquireRunId: 'codex_research_port', synthesizeRunId: null, acquireHandled: false, researchDir: '/tmp/research' },
});
const noAcquirePortDeps = { ...deps };
delete noAcquirePortDeps.acquireSources;
noAcquirePortDeps.registerSources = async () => ({ count: 2, references: [] });
const portMissing = await advanceIteration(portMissingState, noAcquirePortDeps);
assert.ok(portMissing.state.runtimeEvents.some((event) => event.type === 'research.acquisition_port_missing' && event.payload?.fallback === 'legacy-registry-count'),
  'a missing acquisition port must be reported, never silently treated as "no material"');
assert.equal(portMissing.state.researchAgent.acquisitionStatus, 'legacy');
assert.equal(portMissing.state.researchAgent.acquisition.reasonCode, 'RESEARCH_ACQUISITION_PORT_MISSING');
// 兼容口径下拿到计数 → 仍然进入综合阶段，而不是被判为无材料
assert.equal(portMissing.action, 'research_synthesizing');

// 完全没有采集端口也没有兼容端口：显式标注 fallback=none，仍按无材料结束
resetCounters();
const noPortAtAllDeps = { ...deps };
delete noPortAtAllDeps.acquireSources;
const noPortAtAll = await advanceIteration(makeState({
  researchAgent: { status: 'completed', runPhase: 'acquire', runId: 'codex_research_noport', sourceRoot: '/tmp/sources', acquireRunId: 'codex_research_noport', synthesizeRunId: null, acquireHandled: false, researchDir: '/tmp/research' },
}), noPortAtAllDeps);
assert.ok(noPortAtAll.state.runtimeEvents.some((event) => event.type === 'research.acquisition_port_missing' && event.payload?.fallback === 'none'));
assert.equal(noPortAtAll.action, 'research_no_material');
// 灵活来源策略：本地和远程均无资料，仍进入综合阶段生成 Mission 语义 baseline
resetCounters();
const flexibleMission = { id: 'MIS', goal: '优化 C500 MLA paged attention', hardware: ['C500'], metric: 'latency_p50', sourcePolicy: { strictZeroSource: true, allowSemanticFallback: true } };
const flexibleEmptyState = makeState({
  missions: [flexibleMission],
  researchAgent: { status: 'failed', runPhase: 'acquire', runId: 'codex_research_fallback', sourceRoot: '/tmp/sources', acquireRunId: 'codex_research_fallback', synthesizeRunId: null, acquireHandled: false, researchDir: '/tmp/research', error: { code: 'NETWORK_FAILED', message: 'remote unavailable' } },
});
const semanticSynthesis = await advanceIteration(flexibleEmptyState, { ...deps, acquireSources: async () => ({ sources: [], failures: [] }) });
assert.equal(semanticSynthesis.action, 'research_synthesizing');
assert.equal(lastResearchRunPhase, 'synthesize');
assert.equal(semanticSynthesis.state.researchAgent.synthesizeRunId, 'codex_research_syn');
// 无 sourceRoot 的 mission（单阶段）：采集终态不触发转移（projectState 已直接产笔记）
resetCounters();
const singlePhaseState = makeState({
  researchAgent: { status: 'completed', runPhase: 'acquire', runId: 'codex_research_1', sourceRoot: null, synthesizeRunId: null, researchDir: '/tmp/research' },
});
let single = await advanceIteration(singlePhaseState, deps);
assert.equal(single.action !== 'research_synthesizing', true);
assert.equal(startResearchCalls, 0);

// 资料停滞：sources/ 不再增长（120s）→ 取消采集，进入转综合路径（事件在涨但资料不涨不算进展）
resetCounters();
sourceCount = 3;
const materialPlateauState = makeState({
  researchAgent: { status: 'running', runPhase: 'acquire', runId: 'codex_research_1', sourceRoot: '/tmp/sources', startedAt: new Date().toISOString(), budgetMs: 30 * 60 * 1000, lastEventAt: Date.now(), eventCount: 30, materialCount: 3, materialLastGrownAt: new Date(Date.now() - 130_000).toISOString() },
});
let materialStalled = await advanceIteration(materialPlateauState, deps);
assert.equal(materialStalled.action, 'research_synthesizing', 'material plateau should transition directly to synthesize');
assert.equal(cancelResearchCalls, 1);
assert.equal(lastResearchRunPhase, 'synthesize');
// 资料还在增长（countSources 变大）→ 不取消，继续采集
resetCounters();
sourceCount = 5;
const materialGrowingState = makeState({
  researchAgent: { status: 'running', runPhase: 'acquire', runId: 'codex_research_1', sourceRoot: '/tmp/sources', startedAt: new Date().toISOString(), budgetMs: 30 * 60 * 1000, lastEventAt: Date.now(), eventCount: 30, materialCount: 3, materialLastGrownAt: new Date(Date.now() - 130_000).toISOString() },
});
let growing = await advanceIteration(materialGrowingState, deps);
assert.equal(growing.action !== 'research_timeout', true, 'material still growing must not cancel');
assert.equal(cancelResearchCalls, 0);

console.log('[loop] researcher iteration loop policy passed');

// Generation-only has no automatic test/research/retry branch. Frozen artifacts
// survive pause, restart and both clocks expiring without evidence publication.
const frozenAt = Date.parse('2026-09-28T00:00:00.000Z');
const pendingOnly = { schemaVersion: 'operator-studio.pending-candidate/v1', status: 'awaiting_backend',
  missionId: 'GEN_ONLY', candidateId: 'candidate-01', artifactPath: 'immutable-fixture', patchDigest: 'sha256:fixture' };
const waitingGeneration = {
  activeMissionId: 'GEN_ONLY', missions: [{ id: 'GEN_ONLY', executionMode: 'generate-only', goal: 'maximize speed', objective: { mode: 'maximize' } }],
  stage: 'validation', missionPaused: true, missionBudgetMs: 3600000, missionBudgetStartedAt: new Date(frozenAt).toISOString(),
  agent: { status: 'completed', runId: 'generation-1', resourceRelease: { confirmed: true } },
  baseline: { status: 'missing' }, benchmark: { status: 'idle' }, candidateEvaluations: [{ id: 'candidate-01' }],
  currentBest: { candidateId: null }, iterationStats: { round: 0, pendingValidation: pendingOnly, loopStatus: 'blocked', loopStatusReason: 'awaiting_backend' },
};
ensureRoundBudgetStarted(waitingGeneration, { nowMs: frozenAt });
const noGenerationEffects = { startBaseline() { assert.fail('generation-only cannot submit baseline'); },
  startMainRound() { assert.fail('generation-only cannot retry an Agent'); }, startResearch() { assert.fail('generation-only cannot start research'); } };
const held = await advanceIteration(structuredClone(waitingGeneration), { ...noGenerationEffects, now: () => frozenAt + 1000 });
assert.equal(held.action, 'awaiting_backend');
assert.equal(held.state.missionPaused, true);
for (const [elapsed, removeRound, reason] of [[900000, false, 'round_budget'], [3600000, true, 'total_budget']]) {
  const reloaded = JSON.parse(JSON.stringify(waitingGeneration));
  if (removeRound) reloaded.iterationStats.roundBudget = null;
  const before = structuredClone(reloaded);
  const expired = await advanceIteration(reloaded, { ...noGenerationEffects, now: () => frozenAt + elapsed });
  assert.equal(expired.action, 'needs_human');
  assert.equal(expired.state.iterationStats.loopStatusReason, reason);
  assert.equal(expired.state.stage, 'validation');
  assert.equal(expired.state.missionBudgetStartedAt, before.missionBudgetStartedAt);
  assert.deepEqual(expired.state.iterationStats.pendingValidation, pendingOnly);
  assert.deepEqual(expired.state.candidateEvaluations, before.candidateEvaluations);
  assert.deepEqual(expired.state.currentBest, before.currentBest);
  assert.equal(expired.state.baseline.status, 'missing');
  const again = await advanceIteration(expired.state, { ...noGenerationEffects, now: () => frozenAt + elapsed + 1 });
  assert.equal(again.changed, false);
}
const generatingOnly = structuredClone(waitingGeneration);
generatingOnly.iterationStats.pendingValidation = null;
generatingOnly.iterationStats.loopStatus = 'running';
generatingOnly.iterationStats.loopStatusReason = null;
generatingOnly.missionPaused = false;
generatingOnly.stage = 'candidate';
generatingOnly.agent.result = { summary: 'baseline required before testing' };
assert.equal((await advanceIteration(generatingOnly, { ...noGenerationEffects, now: () => frozenAt + 1000 })).action, 'generation_only');
// A real terminal Diff rejection must settle immediately, not wait for the
// Mission deadline. The same path also handles provider failures and cancellation.
for (const status of ['failed', 'cancelled']) {
  for (const fixed of [false, true]) {
    const terminal = structuredClone(generatingOnly);
    terminal.stage = 'diagnosis';
    terminal.candidateEvaluations = [];
    terminal.missionBudgetMs = 180000;
    terminal.iterationStats.loopStartedAt = terminal.missionBudgetStartedAt;
    if (fixed) terminal.missions[0].operatorProfile = { iterationPolicy: { maxGenerationAttempts: 3 } };
    terminal.agent = { ...terminal.agent, status,
      candidateValidation: status === 'failed' ? { passed: false, code: 'CLAUDE_CANDIDATE_DIFF_EMPTY',
        classification: 'patch_admission_failed', detail: 'Mission 工作区没有真实 Git Diff。' } : null,
      primaryFailure: { code: status === 'failed' ? 'PROVIDER_OUTPUT_INVALID' : 'AGENT_CANCELLED', detail: 'Observed terminal cause' },
    };
    const original = structuredClone(terminal);
    for (const confirmed of [false, undefined]) {
      const unreleased = structuredClone(terminal);
      unreleased.agent.resourceRelease = { confirmed, status: confirmed === false ? 'pending' : undefined };
      const waiting = await advanceIteration(unreleased, { ...noGenerationEffects, now: () => frozenAt + 1000 });
      assert.equal(waiting.action, confirmed === false ? 'resource_release_pending' : 'generation_only');
      assert.equal(waiting.state.iterationStats.generationAttempts, undefined, 'only confirmed release permits settlement');
    }
    const settled = await advanceIteration(terminal, { ...noGenerationEffects, now: () => frozenAt + 1000 });
    assert.equal(settled.action, 'needs_human');
    assert.equal(settled.changed, true);
    assert.equal(settled.state.missionPaused, true);
    assert.equal(settled.state.missions[0].status, 'needs_human');
    assert.equal(settled.state.iterationStats.loopStatus, 'needs_human');
    assert.equal(settled.state.iterationStats.loopStatusReason, settled.reason);
    assert.match(settled.reason, /Observed terminal cause/);
    assert.match(settled.reason, status === 'failed' ? /CLAUDE_CANDIDATE_DIFF_EMPTY.*patch_admission_failed/ : /candidate_generation_cancelled.*AGENT_CANCELLED/);
    assert.equal(settled.state.agent.status, status);
    assert.deepEqual(settled.state.agent.candidateValidation, original.agent.candidateValidation);
    assert.deepEqual(settled.state.agent.primaryFailure, original.agent.primaryFailure);
    assert.equal(settled.state.iterationStats.generationAttempts, 1);
    assert.equal(settled.state.iterationStats.currentRoundGenerationAttempts, 1);
    assert.equal(settled.state.iterationStats.lastGenerationAttemptRunId, terminal.agent.runId);
    assert.equal(settled.state.iterationStats.round, 0);
    assert.deepEqual(settled.state.iterationStats.roundBudget, original.iterationStats.roundBudget);
    assert.equal(settled.state.iterationStats.loopStartedAt, original.iterationStats.loopStartedAt);
    assert.equal(settled.state.missionBudgetStartedAt, original.missionBudgetStartedAt);
    assert.deepEqual(settled.state.baseline, original.baseline);
    assert.deepEqual(settled.state.currentBest, original.currentBest);
    const failureEvent = settled.state.runtimeEvents.filter(event => event.type === 'candidate.generation_attempt_failed');
    assert.equal(failureEvent.length, 1);
    assert.equal(failureEvent[0].payload.candidateValidationCode, original.agent.candidateValidation?.code || null);
    assert.deepEqual(failureEvent[0].payload.primaryFailure, original.agent.primaryFailure);
    for (const elapsed of [2000, 180001, 900001]) {
      const reloaded = JSON.parse(JSON.stringify(settled.state));
      const snapshot = structuredClone(reloaded);
      const repeated = await advanceIteration(reloaded, { ...noGenerationEffects, now: () => frozenAt + elapsed });
      assert.equal(repeated.action, 'needs_human');
      assert.equal(repeated.reason, settled.reason);
      assert.equal(repeated.changed, false);
      assert.deepEqual(repeated.state, snapshot, 'reloads and expired clocks must not recount or replace the terminal cause');
    }
  }
}
console.log('[loop] generate-only freeze waiting and budget-expiry retention passed');

// A trusted tool-permission denial is not an ordinary editable Candidate error.
// Stop/release win first, then both modes hold the original run without retrying.
const permissionFailure = { code: 'CLAUDE_TOOL_PERMISSION_DENIED', retryable: false,
  detail: 'Write requires manual approval for the requested path.' };
for (const executionMode of ['iterate', 'generate-only']) {
  for (const fixed of [false, true]) {
    const denied = makeState({
      missions: [{ ...structuredClone(fixed ? phasedMission : makeState().missions[0]), executionMode }],
      baseline: { status: executionMode === 'iterate' ? 'complete' : 'missing', evidence: { id: 'existing-baseline' } },
      agent: { status: 'failed', runId: 'permission-denied-run', resourceRelease: { confirmed: true },
        primaryFailure: permissionFailure,
        candidateValidation: { passed: false, code: 'CLAUDE_CANDIDATE_DIFF_EMPTY', classification: 'patch_admission_failed' } },
      missionBudgetMs: 180000, missionBudgetStartedAt: new Date(frozenAt).toISOString(),
      iterationStats: { ...makeState().iterationStats, loopStartedAt: new Date(frozenAt).toISOString() },
    });
    ensureRoundBudgetStarted(denied, { nowMs: frozenAt });
    const original = structuredClone(denied);
    assert.equal(detectLoopGuard(denied, { nowMs: frozenAt + 1000 }), permissionFailure.code);
    for (const confirmed of [false, undefined]) {
      const pending = structuredClone(denied);
      pending.agent.resourceRelease = { confirmed, status: confirmed === false ? 'pending' : undefined };
      const before = structuredClone(pending);
      const result = await advanceIteration(pending, { ...noGenerationEffects, now: () => frozenAt + 1000 });
      assert.equal(result.action, 'resource_release_pending');
      assert.deepEqual(result.state, before, 'denial cannot claim settlement before resource release');
    }
    const stopped = structuredClone(denied);
    stopped.iterationStats.loopStatus = 'stopped';
    stopped.iterationStats.loopStatusReason = 'stopped_by_user';
    stopped.missions[0].status = 'stopped';
    const stopSnapshot = structuredClone(stopped);
    assert.equal((await advanceIteration(stopped, { ...noGenerationEffects, now: () => frozenAt + 900001 })).action, 'stopped');
    assert.deepEqual(stopped, stopSnapshot);
    const settled = await advanceIteration(denied, { ...noGenerationEffects, now: () => frozenAt + 1000 });
    assert.equal(settled.action, 'needs_human');
    assert.equal(settled.changed, true);
    assert.equal(settled.state.missionPaused, true);
    assert.equal(settled.state.missions[0].status, 'needs_human');
    assert.equal(settled.state.agent.status, 'failed');
    assert.match(settled.reason, /CLAUDE_TOOL_PERMISSION_DENIED/);
    assert.match(settled.reason, /manual approval/);
    assert.deepEqual(settled.state.agent.primaryFailure, permissionFailure);
    assert.deepEqual(settled.state.candidateEvaluations, []);
    assert.deepEqual(settled.state.baseline, original.baseline);
    assert.deepEqual(settled.state.currentBest, original.currentBest);
    assert.deepEqual(settled.state.iterationStats.roundBudget, original.iterationStats.roundBudget);
    assert.equal(settled.state.missionBudgetStartedAt, original.missionBudgetStartedAt);
    assert.equal(settled.state.iterationStats.loopStartedAt, original.iterationStats.loopStartedAt);
    assert.equal(settled.state.iterationStats.generationAttempts, executionMode === 'generate-only' ? 1 : undefined);
    assert.equal(settled.state.iterationStats.currentRoundGenerationAttempts, executionMode === 'generate-only' ? 1 : undefined);
    assert.equal(settled.state.iterationStats.round, 0);
    assert.equal(settled.state.runtimeEvents.filter(event => event.type === 'loop.needs_human').length, 1);
    for (const elapsed of [2000, 180001, 900001]) {
      const reloaded = JSON.parse(JSON.stringify(settled.state));
      const before = structuredClone(reloaded);
      const again = await advanceIteration(reloaded, { ...noGenerationEffects, now: () => frozenAt + elapsed });
      assert.equal(again.action, 'needs_human');
      assert.equal(again.reason, settled.reason);
      assert.equal(again.changed, false);
      assert.deepEqual(again.state, before);
    }
  }
}

// Candidate/model text alone cannot claim a Provider denial. Editable failures
// and other non-retryable-looking codes retain the existing iterate retry policy.
for (const primaryFailure of [null, { code: 'CLAUDE_EDIT_FAILED', retryable: false }]) {
  for (const fixed of [false, true]) {
    const editable = makeState({
      missions: [structuredClone(fixed ? phasedMission : makeState().missions[0])],
      baseline: { status: 'complete' },
      agent: { status: 'failed', runId: 'editable-failure', resourceRelease: { confirmed: true }, primaryFailure,
        candidateValidation: { passed: false, code: 'CLAUDE_TOOL_PERMISSION_DENIED' },
        result: { summary: 'CLAUDE_TOOL_PERMISSION_DENIED' } },
    });
    assert.equal(detectLoopGuard(editable), null);
    const counted = await advanceIteration(editable, {});
    assert.equal(counted.action, fixed ? 'generation_attempt_counted' : 'round_counted');
    let retries = 0;
    const resumed = await advanceIteration(counted.state, { runtimeMode: 'reference-fixture', startMainRound: async ({ state }) => {
      retries++;
      state.agent = { status: 'running', runId: 'normal-edit-retry' };
      return state;
    } });
    assert.equal(resumed.action, 'resumed_agent');
    assert.equal(retries, 1, 'ordinary edit failures must retain their retry');
    assert.equal(resumed.state.missionPaused, false);
  }
}
console.log('[loop] exact Provider permission denial pauses both modes without retry or clock renewal');

// Real automatic retry table: exact source admission cause and successful Gate feedback.
for (const adopted of [false, true]) {
  const input = adopted ? makeState({ stage: 'evidence', baseline: { status: 'complete' }, agent: { status: 'completed', runId: 'accepted-A', resourceRelease: { confirmed: true } }, appliedCandidateId: 'candidate-A', benchmark: { status: 'complete', purpose: 'candidate', result: { benchmark: [{ value: 100, unit: 'us' }] } }, decisionReview: { status: 'resolved', gate: { passed: true }, resolution: { outcome: 'adopt' } } })
    : makeState({ baseline: { status: 'complete' }, agent: { status: 'failed', runId: 'rejected-probe', resourceRelease: { confirmed: true }, candidateValidation: { passed: false, code: 'CLAUDE_CANDIDATE_FILES_MISMATCH', detail: 'Undeclared files: _probe.py', classification: 'workspace_capture_gap' } } });
  const counted = await advanceIteration(input, {});
  let capturedGoal;
  const continued = await advanceIteration(counted.state, { runtimeMode: 'reference-fixture', startMainRound: async ({ state, goal }) => { capturedGoal = goal; state.agent = { status: 'running', runId: 'feedback-next' }; return state; } });
  assert.equal(continued.action, 'resumed_agent');
  if (adopted) { assert.match(capturedGoal, /Accept Gate 已通过/); assert.doesNotMatch(capturedGoal, /Accept Gate 未达到/); }
  else { assert.match(capturedGoal, /CLAUDE_CANDIDATE_FILES_MISMATCH/); assert.match(capturedGoal, /_probe.py/); }
}
console.log('[loop] automatic admission retry cause and adopted-round feedback are preserved');

// Pending correct evidence shares the ordinary fixed completion rule.
{
  const state = { activeMissionId: 'horizon', iterationStats: { round: 4, performanceRounds: 1 },
    missions: [{ id: 'horizon', testScenario: { fixedRounds: 5 } }] };
  const before = structuredClone(state);
  assert.equal(fixedIterationRoundsComplete(state), false);
  assert.equal(fixedIterationRoundsComplete(state, { pendingCorrectEvidenceRound: true }), true);
  assert.deepEqual(state, before, 'horizon reading is pure');
  state.iterationStats.round = 5;
  assert.equal(fixedIterationRoundsComplete(state), true);
  const mission = state.missions[0];
  delete mission.testScenario.fixedRounds;
  mission.testScenario.iterationPolicy = { performanceRounds: 3 };
  mission.operatorProfile = { iterationPolicy: { performanceRounds: 1 } };
  assert.equal(fixedIterationRoundsComplete(state, { pendingCorrectEvidenceRound: true }), false,
    'scenario phased policy wins; repair/ordinary counters are not performance rounds');
  state.iterationStats.performanceRounds = 2;
  assert.equal(fixedIterationRoundsComplete(state, { pendingCorrectEvidenceRound: true }), true);
  mission.testScenario.fixedRounds = 5;
  state.iterationStats.performanceRounds = 0;
  assert.equal(fixedIterationRoundsComplete(state), true, 'existing phased plus fixed guards are retained');
  const unknown = { activeMissionId: 'horizon', missions: [{ id: 'horizon' }], iterationStats: { round: 999 } };
  assert.equal(fixedIterationRoundsComplete(unknown, { pendingCorrectEvidenceRound: true }), false);
  const malformed = structuredClone(before); malformed.iterationStats.round = NaN;
  assert.equal(fixedIterationRoundsComplete(malformed, { pendingCorrectEvidenceRound: true }), false);
}
