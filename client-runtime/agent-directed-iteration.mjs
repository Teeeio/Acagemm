import { generationTimings } from './generation-origin.mjs';
import { ensureRoundBudgetStarted } from './round-budget-contract.mjs';
import { baselineMatchesRun, baselineSourceTrusted } from './accept-gate.mjs';
import { canonicalJson } from './execution-package-contract.mjs';
import { normalizeBaselineSource } from './baseline-resolver.mjs';

const clone = value => value == null ? value : structuredClone(value);
const fail = (code, message, status = 409) => Object.assign(new Error(message), { code, status });
export const normalizeIterationPolicy = raw => {
  if (raw == null) return null;
  if (typeof raw !== 'object' || Array.isArray(raw)
    || Object.keys(raw).some(key => !['kind', 'scheduling', 'maxInFlight'].includes(key))
    || raw.kind !== 'agent-directed-v1'
    || !(raw.scheduling === 'sync' && raw.maxInFlight === 1
      || raw.scheduling === 'async' && [2, 3].includes(raw.maxInFlight)))
    throw fail('INVALID_ITERATION_POLICY', '同步窗口必须为 1，异步窗口必须为 2 或 3。', 400);
  return { kind: raw.kind, scheduling: raw.scheduling, maxInFlight: raw.maxInFlight };
};
export const isAgentDirectedIteration = state => (state?.missions
  ? state.missions.find(m => m.id === state.activeMissionId)?.iterationPolicy
  : state?.iterationPolicy)?.kind === 'agent-directed-v1';
export const candidateRunFor = (state, digest) => state.iterationStats?.candidateRuns?.find(r => r.manifestDigest === digest);
const unsettled = r => !r.pendingFeedback || r.benchmark?.resourceRelease?.confirmed === false;
export const inspectCandidateCapacity = state => {
  const policy = state.missions?.find(m => m.id === state.activeMissionId)?.iterationPolicy;
  const runs = state.iterationStats?.candidateRuns || [];
  const ids = new Set(runs.filter(unsettled).map(r => r.sourceRunId));
  const generating = state.agent?.runId && (['running', 'executing', 'awaiting_action', 'awaiting_approval'].includes(state.agent.status)
    || state.agent.resourceRelease?.confirmed === false);
  if (generating) ids.add(state.agent.runId);
  return { active: ids.size, limit: policy?.maxInFlight || 1, available: ids.size < (policy?.maxInFlight || 1), generating: Boolean(generating) };
};
const summaryFields = (value, keys) => value == null ? null
  : Object.fromEntries(keys.filter(key => Object.hasOwn(value, key)).map(key => [key, clone(value[key])]));
export const generationSnapshot = state => ({
  projection: { kind: 'candidate-feedback-summary/v1', originals: 'iterationStats.candidateRuns',
    omitted: ['experienceCollection', 'decisionReview (outcome retained)', 'correctness successful case rows/names/cache, prefix and empty failure fields',
      'correctness duplicate passed flag/counts; null skippedReason/test error/experimentBrief',
      'error.correctness duplicated under testObservation.correctness',
      'performance fields other than profile/metric/unit/value/referenceValue/comparisonUsable'] },
  knownFeedback: (state.iterationStats?.candidateRuns || []).filter(r => r.pendingFeedback).map(r => {
    const { experienceCollection, schemaVersion, ...feedback } = r.pendingFeedback;
    const error = clone(r.benchmark?.lastServiceError || r.benchmark?.result?.error || null);
    const originalCorrectness = r.benchmark?.result?.correctness || error?.correctness;
    if (error?.correctness) delete error.correctness;
    const correctness = summaryFields(originalCorrectness, ['status', 'passed', 'total', 'executedCases', 'passedCases',
      'failedCase', 'failedCaseName', 'failedCaseCategory', 'failure', 'error']);
    if (correctness) for (const key of ['failedCase', 'failedCaseName', 'failedCaseCategory', 'failure', 'error'])
      if (correctness[key] == null) delete correctness[key];
    if (originalCorrectness?.coverage) correctness.coverage = summaryFields(originalCorrectness.coverage,
      ['requiredCases', 'executedCases', 'passedCases', 'skippedCases', 'skippedReason', 'complete']);
    if (correctness?.passed === true && correctness.coverage) {
      for (const [key, coverageKey] of [['total', 'requiredCases'], ['executedCases', 'executedCases'], ['passedCases', 'passedCases']])
        if (correctness[key] === correctness.coverage[coverageKey]) delete correctness[key];
    }
    if (correctness?.status === 'passed' && correctness.passed === true) delete correctness.passed;
    if (correctness?.coverage?.skippedReason === null) delete correctness.coverage.skippedReason;
    const failedCases = originalCorrectness?.caseResults?.filter(row => row.passed === false);
    if (failedCases?.length) correctness.failedCases = failedCases.map(row => summaryFields(row,
      ['case', 'dtype', 'maxDiff', 'rmse', 'cosDiff', 'passed', 'error']));
    const profiles = r.benchmark?.result?.benchmark;
    let performance;
    if (r.pendingFeedback.taskId && Array.isArray(profiles) && profiles.length) {
      const commonMetric = profiles.every(row => row.metric === profiles[0].metric && row.unit === profiles[0].unit);
      performance = { ...(commonMetric ? summaryFields(profiles[0], ['metric', 'unit']) : {}),
        profiles: profiles.map(profile => summaryFields(profile,
          ['profile', ...(commonMetric ? [] : ['metric', 'unit']), 'value', 'referenceValue', 'comparisonUsable'])) };
    }
    return { ...clone(feedback),
      ...(r.pendingFeedback.source === 'preparation'
        ? { preparationDiagnostic: clone(r.pendingTest?.preparationDiagnostic || null) } : {}),
      ...(r.pendingFeedback.taskId ? { testObservation: { status: r.benchmark?.status || null,
        ...(error || correctness == null ? { error } : {}),
        correctness,
        ...(r.benchmark?.experimentBrief || correctness == null ? { experimentBrief: clone(r.benchmark?.experimentBrief || null) } : {}) } } : {}),
      ...(performance ? { performance } : {}) };
  }),
  pendingCandidates: (state.iterationStats?.candidateRuns || []).filter(unsettled).map(r => ({
    manifestDigest: r.manifestDigest, candidateId: r.candidateId, sourceRunId: r.sourceRunId, status: r.status })),
});
export const captureCandidateRun = (state, frozenCandidate) => {
  const stats = state.iterationStats;
  const existing = candidateRunFor(state, frozenCandidate.manifestDigest);
  if (existing) return existing;
  if ((stats.candidateRuns || []).some(r => r.sourceRunId === frozenCandidate.sourceRunId))
    throw fail('CANDIDATE_RUN_CONFLICT', '一次生成只能冻结一个不可变候选。');
  const candidate = state.candidateEvaluations.find(c => c.id === frozenCandidate.candidateId);
  const record = { sourceRunId: frozenCandidate.sourceRunId, candidateId: frozenCandidate.candidateId,
    manifestDigest: frozenCandidate.manifestDigest, frozenCandidate: clone(frozenCandidate),
    originalRoundBudget: clone(stats.roundBudget), originalAgent: clone(state.agent),
    parentBinding: clone(state.agent?.planningContext?.experimentStart?.parent?.binding || null),
    feedbackCutoff: clone(state.agent?.planningContext?.generationSnapshot || null),
    parentCheckpoint: clone(state.workflowRecovery?.checkpoints?.findLast(c => c.stage === 'agent-run-baseline') || null),
    candidate: clone(candidate), baseline: clone(state.baseline), benchmark: { status: 'idle' },
    pendingTest: null, pendingFeedback: null, decisionReview: null, roundFacts: clone(stats.roundFacts), status: 'frozen' };
  stats.candidateRuns = [...(stats.candidateRuns || []), record];
  return record;
};

// Reuse only a recorded qualification; never invent a baseline task for this
// candidate or replace the oracle/source frozen with its original generation.
export const reuseCandidateBaseline = (state, digest) => {
  const record = candidateRunFor(state, digest);
  if (!record || record.pendingTest || record.baselineQualification || record.pendingFeedback) return false;
  const mission = state.missions.find(item => item.id === state.activeMissionId), pending = record.frozenCandidate;
  const source = state.iterationStats.candidateRuns.find(run => {
    const baseline = run.baseline, evidence = baseline?.evidence, qualification = evidence?.qualification;
    return run !== record && baseline?.status === 'complete' && qualification?.complete === true
      && qualification.missionId === pending.missionId && pending.missionId === mission.id
      && qualification.oracleDigest === pending.baselineDigest && evidence.testSpecDigest === pending.testSpecDigest
      && qualification.resourceRelease?.confirmed === true && evidence.runId && evidence.testTaskId
      && evidence.comparisonUsable === true && baselineSourceTrusted(record.baseline, evidence)
      && baseline.kind === record.baseline?.kind
      && canonicalJson(normalizeBaselineSource(evidence.source)) === canonicalJson(normalizeBaselineSource(record.baseline?.source))
      && /^sha256:[a-f0-9]{64}$/.test(evidence.environmentDigest || '')
      && baselineMatchesRun(evidence, mission, state.testMatrix, evidence.measurements?.[0], evidence.environmentDigest);
  });
  if (!source) return false;
  record.baseline = { ...record.baseline, status: 'complete', evidence: clone(source.baseline.evidence) };
  record.baselineQualification = { missionId: mission.id, sourceManifestDigest: source.manifestDigest,
    runId: source.baseline.evidence.runId, taskId: source.baseline.evidence.testTaskId };
  return true;
};

// Legacy commands receive their original candidate/round/Agent evidence, never
// the current editable Workspace. Only mergeCandidateEvidenceView may commit it.
export const createCandidateEvidenceView = (state, digest) => {
  const record = candidateRunFor(state, digest);
  if (!record) throw fail('PENDING_TEST_IDENTITY_MISMATCH', '冻结候选不属于当前 Mission。');
  const view = clone({ ...state, agent: null, baseline: null, benchmark: null, decisionReview: null, candidateEvaluations: [],
    iterationStats: { ...state.iterationStats, candidateRuns: [], pendingValidation: null, pendingTest: null,
      pendingFeedback: null, roundBudget: null, roundFacts: null } });
  view.agentDirectedEvidence = { manifestDigest: digest, baselineQualification: clone(record.baselineQualification), counters: Object.fromEntries(['round', 'performanceRounds', 'generationAttempts', 'correctnessAttempts', 'totalCorrectnessAttempts'].map(key => [key, state.iterationStats[key] || 0])) };
  view.agent = clone(record.originalAgent);
  view.appliedCandidateId = record.candidateId;
  view.patchApplied = true;
  view.baseline = clone(record.baseline);
  view.benchmark = clone(record.benchmark);
  view.decisionReview = clone(record.decisionReview);
  view.candidateEvaluations = [clone(record.candidate)];
  view.iterationStats = { ...view.iterationStats, candidateRuns: [], pendingValidation: clone(record.frozenCandidate),
    pendingTest: clone(record.pendingTest), pendingFeedback: clone(record.pendingFeedback),
    roundBudget: clone(record.originalRoundBudget), roundFacts: clone(record.roundFacts),
    lastCountedRunId: record.accounted ? record.sourceRunId : view.iterationStats.lastCountedRunId };
  return view;
};
export const mergeCandidateEvidenceView = (state, view, digest) => {
  const record = candidateRunFor(state, digest);
  if (!record || view.agentDirectedEvidence?.manifestDigest !== digest)
    throw fail('CANDIDATE_VIEW_MISMATCH', '候选证据视图身份不一致。');
  const firstSettlement = !record.pendingFeedback && Boolean(view.iterationStats.pendingFeedback);
  Object.assign(record, { candidate: clone(view.candidateEvaluations.find(c => c.id === record.candidateId) || record.candidate),
    baseline: clone(view.baseline), benchmark: clone(view.benchmark), decisionReview: clone(view.decisionReview),
    pendingTest: clone(view.iterationStats.pendingTest), pendingFeedback: clone(view.iterationStats.pendingFeedback),
    roundFacts: clone(view.iterationStats.roundFacts) });
  record.status = record.pendingFeedback?.reason === 'candidate_round_expired' ? 'expired'
    : record.pendingFeedback ? 'settled' : record.pendingTest?.status || 'frozen';
  if (firstSettlement) {
    record.accounted = true;
    // Evidence counters are additive; the active generation clock and guards
    // belong to the newer run and must never be copied from an old result.
    for (const key of ['round', 'performanceRounds', 'generationAttempts', 'correctnessAttempts', 'totalCorrectnessAttempts']) {
      const before = Number(view.agentDirectedEvidence.counters[key] || 0), after = Number(view.iterationStats[key] || 0);
      if (after > before) state.iterationStats[key] = Number(state.iterationStats[key] || 0) + after - before;
    }
    state.currentBest = clone(view.currentBest);
    if (record.baseline?.status === 'complete') state.baseline = clone(record.baseline);
    const completed = { runId: record.sourceRunId, roundId: record.frozenCandidate.roundId,
      sourceRoundId: record.originalAgent.roundId, generationOrigin: clone(record.originalAgent.generationOrigin),
      stageTimings: generationTimings(record.originalAgent),
      candidateId: record.candidateId, candidateDigest: record.frozenCandidate.patchDigest, candidateSourceRunId: record.sourceRunId, agent: clone(record.originalAgent),
      candidateEvaluations: [clone(record.candidate)], appliedCandidateId: record.candidateId,
      benchmark: clone(record.benchmark), baseline: clone(record.baseline), decisionReview: clone(record.decisionReview),
      currentBest: clone(view.currentBest), pendingValidation: clone(record.frozenCandidate),
      iterationStats: { pendingValidation: clone(record.frozenCandidate), roundBudget: clone(record.originalRoundBudget) },
      stage: view.stage, completedAt: record.pendingFeedback.settledAt };
    state.runHistory = [completed, ...(state.runHistory || []).filter(r => r.runId !== record.sourceRunId)];
  }
  for (const field of ['runtimeEvents', 'auditEvents', 'failureRecords', 'tracePending']) {
    if (!Array.isArray(view[field])) continue;
    const identity = item => item.eventId || item.id || JSON.stringify(item);
    const ids = new Set((state[field] || []).map(identity));
    const added = view[field].filter(item => !ids.has(identity(item)));
    state[field] = field === 'runtimeEvents' || field === 'tracePending'
      ? [...(state[field] || []), ...added] : [...added, ...(state[field] || [])];
  }
  return state;
};

export const wrapCandidateCommand = handler => {
  const wrapped = { ...handler };
  const digestFor = ({ body, payload, intent }) => body?.pendingManifestDigest || body?.manifestDigest
    || payload?.pendingValidation?.manifestDigest || payload?.manifestDigest
    || intent?.payload?.pendingValidation?.manifestDigest || intent?.feedbackPayload?.manifestDigest;
  for (const phase of ['prepare', 'recover', 'validateApply', 'plan']) if (handler[phase]) {
    wrapped[phase] = context => {
      const digest = digestFor(context);
      return handler[phase]({ ...context, state: digest && isAgentDirectedIteration(context.state)
        ? createCandidateEvidenceView(context.state, digest) : context.state });
    };
  }
  if (handler.isApplied) wrapped.isApplied = (state, payload) => {
    const digest = digestFor({ payload });
    return handler.isApplied(digest && isAgentDirectedIteration(state) ? createCandidateEvidenceView(state, digest) : state, payload);
  };
  wrapped.apply = (state, payload) => {
    const digest = digestFor({ payload });
    if (!digest || !isAgentDirectedIteration(state)) return handler.apply(state, payload);
    const view = createCandidateEvidenceView(state, digest);
    handler.apply(view, payload);
    return mergeCandidateEvidenceView(state, view, digest);
  };
  return wrapped;
};

// Allocating a new generation does not alter any previously frozen deadline.
export const prepareAgentDirectedRound = (state, nowMs) => {
  const records = state.iterationStats?.candidateRuns || [];
  const view = { activeMissionId: state.activeMissionId, iterationStats: { ...state.iterationStats } };
  if (records.some(r => r.sourceRunId === state.agent?.runId)) {
    view.iterationStats = { ...view.iterationStats, roundBudget: null,
      round: Math.max(Number(view.iterationStats.round || 0), ...records.map(r => r.originalRoundBudget?.roundNumber || 0)),
      pendingValidation: null, pendingTest: null, pendingFeedback: null };
  }
  ensureRoundBudgetStarted(view, { nowMs });
  return view.iterationStats.roundBudget;
};
