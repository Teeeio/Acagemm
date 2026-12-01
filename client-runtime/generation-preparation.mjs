import { ROUND_BUDGET_MS, inspectRoundBudget, remainingMissionBudgetMs } from './round-budget-contract.mjs';
import { canonicalJson, contentDigest } from './execution-package-contract.mjs';
import { normalizeMissionTargetProfile } from './mission-target-profile.mjs';
import { generationTimings } from './generation-origin.mjs';
import { semanticTestSpecDigest } from './semantic-snapshot.mjs';
import { runnerMatches } from './runner-aliases.mjs';

// Only the live Runtime's closed, synchronous pre-Provider boundary can mark
// the original Error. A JSON/code/providerStarted claim is not this authority.
const preProviderStartupFailures = new WeakMap();
const startupBindingKeys = ['commandId', 'effectId', 'missionId', 'projectId', 'roundId',
  'semanticDigest', 'sourceRunId', 'missionBudgetStartedAt', 'workspace'];
const startupIdentityKeys = ['commandId', 'effectId', 'missionId', 'roundId', 'workspace',
  'attemptId', 'workspaceDigest', 'sourceSetDigest'];
const startupObservationValid = value => value && typeof value === 'object'
  && value.schemaVersion === 'operator-studio.pre-provider-startup-failure/v1'
  && ['planning-context', 'prompt-render', 'budget-admission'].includes(value.phase) && value.providerStarted === false
  && startupIdentityKeys.every(key => typeof value[key] === 'string' && value[key].length > 0)
  && Number.isFinite(Date.parse(value.missionBudgetStartedAt));

export const markPreProviderStartupFailure = (error, observation) => {
  if (!(error instanceof Error) || !startupObservationValid(observation)
    || !startupBindingKeys.every(key => Object.hasOwn(observation, key))) return error;
  preProviderStartupFailures.set(error, structuredClone(observation));
  return error;
};

export const inspectPreProviderStartupFailure = (error, expected = {}) => {
  const observation = preProviderStartupFailures.get(error);
  if (!observation || !expected || typeof expected !== 'object' || !startupBindingKeys.every(key => Object.hasOwn(expected, key)
    && Object.hasOwn(observation, key) && observation[key] === expected[key])) return null;
  return structuredClone(observation);
};

const isClosedStartupFailure = failure => {
  const settlement = failure.startupSettlement;
  if (failure.phase !== 'agent-startup' || failure.effectsStarted !== true || failure.providerStarted !== false
    || settlement?.schemaVersion !== 'operator-studio.agent-startup-failure-settlement/v1'
    || settlement.providerStarted !== false || settlement.preparationEffects !== 'completed'
    || !startupObservationValid(settlement.observation)) return false;
  const { digest, ...original } = settlement;
  try { if (digest !== contentDigest(canonicalJson(original))) return false; }
  catch { return false; }
  const observation = settlement.observation;
  return ['missionId', 'projectId', 'roundId', 'semanticDigest', 'sourceRunId', 'missionBudgetStartedAt']
    .every(key => settlement[key] === (key === 'roundId' ? failure.roundBudget?.roundId : failure[key]))
    && startupBindingKeys.every(key => Object.hasOwn(settlement, key) && settlement[key] === observation[key])
    && settlement.checkpoint?.missionId === failure.missionId
    && settlement.checkpoint?.stage === 'agent-run-baseline'
    && settlement.checkpoint?.stableDigest === observation.workspaceDigest;
};

// A failed context read is a committed diagnostic, never an Agent execution.
// Keep its admitted clock separately so pending evidence retains its own round.
export const generationPreparationFailureFor = (snapshot = {}) => {
  const failure = snapshot.iterationStats?.generationPreparationFailure;
  const missionId = snapshot.activeMissionId || snapshot.id;
  const mission = snapshot.missions?.find(item => item.id === missionId) || snapshot;
  if (failure?.schemaVersion !== 1 || !((failure.phase === 'experience-read' && failure.effectsStarted === false)
      || isClosedStartupFailure(failure))
    || failure.missionId !== missionId
    || failure.projectId !== (failure.phase === 'agent-startup' ? mission.projectId || null : mission.projectId)
    || failure.sourceRunId !== (snapshot.agent?.runId || null)
    || failure.missionBudgetStartedAt !== snapshot.missionBudgetStartedAt
    || failure.semanticDigest !== (mission.semanticSnapshot?.digest || null)
    || failure.pendingManifestDigest !== (snapshot.iterationStats?.pendingFeedback?.manifestDigest || null)
    || !failure.roundBudget?.roundId || failure.roundBudget.status !== 'active'
    || !Number.isFinite(Date.parse(failure.roundBudget.deadlineAt))) return null;
  return failure;
};

export const isDraftPreparationRetry = snapshot => {
  const failure = generationPreparationFailureFor(snapshot);
  return Boolean(failure?.phase === 'experience-read' && failure.entryKind === 'draft' && !failure.sourceRunId && !failure.pendingManifestDigest);
};

export const throwPreparationFailure = result => {
  const failure = result?.result?.preparationFailure;
  if (failure) throw Object.assign(new Error(failure.error.message), {
    ...failure.error, details: { missionId: failure.missionId, roundId: failure.roundBudget.roundId,
      phase: failure.phase, effectsStarted: failure.effectsStarted, commandId: result.entry?.commandId,
      ...(failure.phase === 'agent-startup' ? { providerStarted: false } : {}),
      nextAction: failure.phase === 'agent-startup'
        ? '修复启动准备问题后显式重试；原 Mission 和轮次预算不会重置。'
        : '修复经验读取问题后显式重试；原 Mission 和轮次预算不会重置。' },
  });
  return result;
};

// Admission estimates are host observations, not a new clock or a performance verdict.
// The cleanup allowance matches the existing diagnostic process cleanup allowance.
const CLEANUP_ALLOWANCE_MS = 5000;
const DEFAULT_AGENT_BUDGET_MS = 10 * 60 * 1000;
const DIRECTED_TEST_RESERVE_MS = 5 * 60 * 1000;
const timestamp = value => typeof value === 'string' ? Date.parse(value) : NaN;
const same = (a, b) => canonicalJson(a ?? null) === canonicalJson(b ?? null);
const nonempty = value => typeof value === 'string' && value.length > 0;
const observedObject = value => value !== null && typeof value === 'object' && !Array.isArray(value) && Object.keys(value).length > 0;
const observedEnvironments = value => Array.isArray(value) && value.length > 0
  && value.every(item => typeof item === 'string' && item.trim().length > 0);

function completeCycle(row, { state, mission, nowMs }) {
  const origin = row.generationOrigin;
  const conditions = origin?.conditions;
  const benchmark = row.benchmark;
  const binding = benchmark?.result?.measurementBinding?.binding;
  const semantic = mission.semanticSnapshot?.digest;
  const matrix = state.testMatrix || mission.testMatrix;
  // Equal nulls do not prove a shared frozen test specification or environment.
  if (!observedObject(matrix) || !observedObject(matrix.testSpec) || !observedEnvironments(matrix.environments)
      || !observedObject(conditions?.testMatrix) || !observedObject(conditions.testMatrix.testSpec)) return null;
  const specDigest = semanticTestSpecDigest(matrix.testSpec);
  const target = mission.targetProfile == null ? null : normalizeMissionTargetProfile(mission.targetProfile, mission.hardware);
  if (!nonempty(row.runId) || !nonempty(row.candidateId) || !nonempty(row.candidateDigest)
      || !nonempty(row.sourceRoundId) || row.sourceRoundId !== row.roundId
      || origin?.schemaVersion !== 'operator-studio.generation-origin/v1'
      || origin.missionId !== mission.id || origin.projectId !== (mission.projectId || null)
      || origin.roundId !== row.sourceRoundId || !conditions
      || origin.conditionsDigest !== contentDigest(canonicalJson(conditions))
      || !nonempty(semantic) || conditions.semanticDigest !== semantic
      || !same(conditions.testMatrix, state.testMatrix || mission.testMatrix)
      || !same(conditions.implementation, mission.implementation)
      || !same(conditions.targetProfile, target)
      || row.candidateSourceRunId !== row.runId
      || benchmark?.status !== 'complete' || benchmark.purpose !== 'candidate'
      || benchmark.source?.kind !== 'operator-test-service' || benchmark.source.mock !== false
      || benchmark.resourceRelease?.confirmed !== true
      || benchmark.result?.environment?.executionMode !== 'gpu'
      || benchmark.candidate?.id !== row.candidateId || benchmark.candidate.digest !== row.candidateDigest
      || benchmark.candidate.sourceRunId !== row.runId
      || !nonempty(benchmark.testTaskId) || !nonempty(benchmark.remoteTaskId) || !nonempty(benchmark.runId)
      || binding?.sourceRunId !== row.runId || binding.candidateDigest !== row.candidateDigest
      || binding.runId !== benchmark.runId || binding.taskId !== benchmark.remoteTaskId
      || binding.semanticDigest !== semantic || benchmark.semanticBinding?.semanticDigest !== semantic
      || !nonempty(benchmark.semanticBinding.testSpecDigest) || benchmark.semanticBinding.testSpecDigest !== specDigest
      || !nonempty(benchmark.semanticBinding.oracleDigest)
      || benchmark.result.measurementBinding.oracleDigest !== benchmark.semanticBinding.oracleDigest) return null;
  const preparation = row.stageTimings?.preparation;
  const generation = row.stageTimings?.generation;
  const times = [preparation?.startedAt, generation?.startedAt, generation?.completedAt,
    benchmark.submittedAt, benchmark.executionStartedAt, benchmark.completedAt].map(timestamp);
  const prepEnd = timestamp(preparation?.completedAt);
  if (!['observed', 'not_observed'].includes(preparation?.status) || generation?.status !== 'observed'
      || times.some((value, index) => !Number.isFinite(value) || (index > 0 && value < times[index - 1]))
      || (Number.isFinite(prepEnd) && (prepEnd < times[0] || prepEnd > times[1]))
      || times.at(-1) > nowMs || times.at(-1) <= times[0]) return null;
  return { sourceRunId: row.runId, roundId: row.sourceRoundId, candidateId: row.candidateId,
    candidateDigest: row.candidateDigest, taskId: benchmark.testTaskId, backendTaskId: benchmark.remoteTaskId,
    startedAt: preparation.startedAt, completedAt: benchmark.completedAt, durationMs: times.at(-1) - times[0],
    postGenerationDurationMs: times.at(-1) - times[2],
    preparationDurationMs: Number.isFinite(prepEnd) ? prepEnd - times[0] : null };
}

function recentCycles(state, mission, nowMs) {
  const benchmark = state.benchmark;
  const current = state.agent?.resourceRelease?.confirmed === true ? {
    runId: state.agent.runId, sourceRoundId: state.agent.roundId, roundId: state.agent.roundId,
    candidateId: benchmark?.candidate?.id, candidateDigest: benchmark?.candidate?.digest,
    candidateSourceRunId: benchmark?.candidate?.sourceRunId, generationOrigin: state.agent.generationOrigin,
    stageTimings: generationTimings(state.agent), benchmark,
  } : null;
  const rows = [current, ...(state.runHistory || mission.runHistory || [])].filter(Boolean);
  const unique = new Map();
  for (const row of rows) {
    const cycle = completeCycle(row, { state, mission, nowMs });
    if (cycle && !unique.has(cycle.sourceRunId)) unique.set(cycle.sourceRunId, cycle);
  }
  return [...unique.values()].sort((a, b) => timestamp(b.completedAt) - timestamp(a.completedAt)
    || a.sourceRunId.localeCompare(b.sourceRunId)).slice(0, 3);
}

function baselineAllowance(state, mission, nowMs) {
  const baseline = state.baseline || mission.baseline;
  const evidence = baseline?.evidence;
  const materialization = evidence?.materialization;
  const matrix = state.testMatrix || mission.testMatrix;
  const spec = matrix?.testSpec;
  const start = timestamp(materialization?.createdAt), end = timestamp(evidence?.completedAt);
  // materialization.createdAt is stamped by the host before package preparation.
  // Its envelope includes setup, queue and execution, rather than kernel latency.
  if (baseline?.status !== 'complete' || evidence?.status !== 'complete' || evidence.liveHardware !== true
      || evidence.settled !== true || evidence.comparisonUsable !== true
      || !nonempty(evidence.runId) || !nonempty(evidence.testTaskId)
      || typeof evidence.environment !== 'string' || !evidence.environment.trim()
      || !observedEnvironments(matrix?.environments)
      || !matrix.environments.some(environment => runnerMatches(evidence.environment, environment))
      || !observedObject(spec) || evidence.testSpecDigest !== semanticTestSpecDigest(spec)
      || materialization?.schemaVersion !== 'operator-studio.baseline-materialization/v1'
      || materialization.validation?.ok !== true || !same(materialization.testSpec, spec)
      || !same(materialization.source, evidence.source) || !same(evidence.source, baseline.source)
      || !Number.isFinite(start) || !Number.isFinite(end) || end <= start || end > nowMs) return null;
  return { basis: 'host-baseline-materialization-to-completion', startedAt: materialization.createdAt,
    completedAt: evidence.completedAt, durationMs: end - start, runId: evidence.runId, taskId: evidence.testTaskId,
    testSpecDigest: evidence.testSpecDigest, environment: evidence.environment,
    requestedEnvironments: structuredClone(matrix.environments) };
}

export const inspectGenerationStartBudget = ({ state = {}, mission = null, nowMs = Date.now(), runtimeMode,
  metadataOnly = false, preparationStartedAt = null, agentBudgetMs = null, startingNewRound = false } = {}) => {
  const activeMission = state.missions?.find(item => item.id === state.activeMissionId);
  mission ||= activeMission || state;
  const missionIdentityMatches = nonempty(state.activeMissionId) && mission.id === state.activeMissionId
    && (!activeMission || (activeMission.projectId || null) === (mission.projectId || null));
  const round = inspectRoundBudget(state, { nowMs });
  // Only a completed clock can be replaced by an admitted next-round capacity.
  // This inspection does not grant ensureRoundBudgetStarted's admission token.
  const prospective = !round.tracked || (startingNewRound && round.status === 'completed');
  const roundRemainingMs = prospective ? ROUND_BUDGET_MS : round.remainingMs;
  const missionRemainingMs = remainingMissionBudgetMs(state, { nowMs });
  const availableMs = Math.min(missionRemainingMs, roundRemainingMs ?? ROUND_BUDGET_MS);
  const cap = Number.isFinite(agentBudgetMs) && agentBudgetMs > 0 ? agentBudgetMs : DEFAULT_AGENT_BUDGET_MS;
  const prepStart = timestamp(preparationStartedAt);
  const prepElapsedMs = Number.isFinite(prepStart) && prepStart <= nowMs
    && (!round.tracked || prepStart >= timestamp(round.startedAt)) ? nowMs - prepStart : 0;
  const cycles = missionIdentityMatches ? recentCycles(state, mission, nowMs) : [];
  const directedTest = !metadataOnly && mission.iterationPolicy?.kind === 'agent-directed-v1';
  const providerOnly = metadataOnly || mission.executionMode === 'generate-only' && !directedTest;
  const postGenerationReserveMs = directedTest && runtimeMode !== 'reference-fixture'
    ? Math.max(DIRECTED_TEST_RESERVE_MS, ...cycles.map(item => item.postGenerationDurationMs + CLEANUP_ALLOWANCE_MS)) : 0;
  const reserveBasis = postGenerationReserveMs > DIRECTED_TEST_RESERVE_MS ? 'recent-released-post-generation-maximum-plus-cleanup'
    : postGenerationReserveMs ? 'configured-five-minute-test-reserve' : null;
  const baseline = missionIdentityMatches ? baselineAllowance(state, mission, nowMs) : null;
  let basis, estimateMs, estimateScope, testAllowanceMs = null, preparationAllowanceMs = null;
  const median = values => {
    const sorted = [...values].sort((a,b) => a-b), middle = Math.floor(sorted.length / 2);
    return sorted.length % 2 ? sorted[middle] : (sorted[middle - 1] + sorted[middle]) / 2;
  };
  if (!missionIdentityMatches) { basis = 'mission-identity-conflict'; estimateMs = null; estimateScope = 'unknown'; }
  else if (runtimeMode === 'reference-fixture') { basis = 'reference-fixture-no-provider'; estimateMs = 0; estimateScope = 'not-applicable'; }
  else if (providerOnly) { basis = 'agent-cap-with-original-deadlines'; estimateMs = 0; estimateScope = 'provider-only'; }
  else if (directedTest) { basis = reserveBasis; estimateMs = postGenerationReserveMs + 1000; estimateScope = 'directed-post-generation-reserve'; }
  else if (cycles.length) {
    estimateMs = median(cycles.map(item => item.durationMs)) + CLEANUP_ALLOWANCE_MS;
    preparationAllowanceMs = cycles.every(item => Number.isFinite(item.preparationDurationMs))
      ? median(cycles.map(item => item.preparationDurationMs)) : null;
    basis = 'recent-released-full-cycle-median'; estimateScope = 'complete-cycle';
  } else if (baseline) {
    testAllowanceMs = baseline.durationMs;
    estimateMs = Math.min(ROUND_BUDGET_MS, cap + testAllowanceMs + CLEANUP_ALLOWANCE_MS);
    basis = 'agent-cap-plus-bound-baseline-envelope'; estimateScope = 'provider-plus-baseline-test';
  } else {
    // Generic workflows can generate before a baseline exists. Neither a missing
    // preparation timestamp nor a prospective round proves a baseline-first phase.
    // Reserve only the known configured Provider cap and cleanup; unknown test
    // cost remains null, not an observed zero or a fabricated full-round estimate.
    estimateMs = cap + CLEANUP_ALLOWANCE_MS;
    basis = 'agent-cap-plus-unknown-test-allowance'; estimateScope = 'partial';
  }
  // Only historical cycles include the generation-preparation phase. A slow
  // current prepare cannot consume the estimate for future provider/test work.
  const preparationDeductionMs = preparationAllowanceMs == null ? 0 : Math.min(prepElapsedMs, preparationAllowanceMs);
  const requiredRemainingMs = estimateMs === null ? null : Math.max(0, estimateMs - preparationDeductionMs);
  // A published display can project completion while a new intent's persisted
  // clock is active. Reject actual closure only; next-round prediction is not
  // Provider permission and does not allocate or renew that clock.
  const rawClosed = state.iterationStats?.roundBudget?.status === 'completed';
  const validClock = round.status !== 'invalid' && !round.expired && (!rawClosed || startingNewRound)
    && Number.isFinite(availableMs) && availableMs > 0;
  const allowed = missionIdentityMatches && validClock && availableMs >= requiredRemainingMs;
  return { schemaVersion: 1, allowed, code: allowed ? null : 'GENERATION_START_BUDGET_INSUFFICIENT',
    missionId: state.activeMissionId || null, requestedMissionId: mission.id || null,
    projectId: activeMission?.projectId || (missionIdentityMatches ? mission.projectId : null) || null, missionIdentityMatches,
    sourceRunId: state.agent?.runId || null, roundId: round.roundId || null, startingNewRound,
    observedAt: new Date(nowMs).toISOString(), missionBudgetStartedAt: state.missionBudgetStartedAt || null,
    roundStartedAt: round.startedAt || null, roundDeadlineAt: round.deadlineAt || null,
    missionRemainingMs, roundRemainingMs, availableMs, basis, estimateMs, estimateScope, testAllowanceMs, preparationElapsedMs: prepElapsedMs,
    requiredRemainingMs, preparationAllowanceMs, preparationDeductionMs,
    preparationDeductionBasis: basis !== 'recent-released-full-cycle-median' ? 'provider-followup-estimate-no-preparation-deduction'
      : preparationAllowanceMs == null ? 'unknown-historical-preparation-no-deduction' : 'bounded-by-historical-preparation-median',
    postGenerationReserveMs, reserveBasis,
    agentBudgetMs: Math.min(cap, Math.max(0, availableMs - postGenerationReserveMs)),
    agentDeadlineAt: Number.isFinite(availableMs) ? new Date(nowMs + Math.min(cap, Math.max(0, availableMs - postGenerationReserveMs))).toISOString() : null,
    cleanupAllowanceMs: providerOnly || runtimeMode === 'reference-fixture' ? 0 : CLEANUP_ALLOWANCE_MS,
    baselineObservation: baseline, historicalCycles: cycles, providerStarted: false,
    limitation: estimateScope === 'partial'
      ? 'Test duration is unknown and excluded from this partial admission lower bound; only the configured Provider cap and cleanup are reserved. Completion is not guaranteed; original deadlines and queue admission remain authoritative.'
      : 'An admission estimate is not a completion guarantee; original deadlines and queue admission remain authoritative.' };
};

export const assertGenerationStartBudget = input => {
  const estimate = inspectGenerationStartBudget(input);
  if (!estimate.allowed) throw Object.assign(new Error('Remaining original budget cannot accommodate the estimated generation and test cycle.'),
    { code: 'GENERATION_START_BUDGET_INSUFFICIENT', status: 409, retryable: false, details: estimate });
  return estimate;
};
