import { canonicalJson, contentDigest } from '../execution-package-contract.mjs';
import { sourceObservationMatches } from './source-observation.mjs';
import { ITERATION_PLANNING_VERSION } from './iteration-plan.mjs';
import { semanticTestSpecDigest } from '../semantic-snapshot.mjs';
import { bestBenchmarkComparison, benchmarkDirectionFor } from '../evidence-decision.mjs';

const SCHEMA = 'operator-studio.candidate-search-strategy/v1';
const text = (value, limit = 600) => typeof value === 'string' && value.trim() ? value.slice(0, limit) : null;
const nonnegative = value => typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : null;
const clone = value => structuredClone(value);
const sameDigest = (a, b) => text(a, 160) && text(b, 160) && a.replace(/^sha256:/, '') === b.replace(/^sha256:/, '');

function boundCatalog(context, mission) {
  if (!context || ![ITERATION_PLANNING_VERSION, 'operator-studio.iteration-planning/v1'].includes(context.contractVersion) || context.required !== true
    || context.missionId !== mission.id || context.projectId !== mission.projectId
    || context.semanticDigest !== (mission.semanticSnapshot?.digest || null)
    || !text(context.runId, 160) || !Array.isArray(context.facts) || !Array.isArray(context.priorAttempts)) return false;
  const { catalogDigest, ...catalog } = context;
  return catalogDigest === contentDigest(canonicalJson(catalog));
}

function boundPrevious(facts, mission, roundId) {
  const candidate = facts?.candidate;
  return facts?.schemaVersion === 'operator-studio.round-facts/v1'
    && facts.target?.missionId === mission.id && facts.target?.projectId === mission.projectId
    && facts.target?.roundId === roundId
    && facts.previous?.missionId === mission.id && facts.previous?.projectId === mission.projectId
    && candidate?.digest === facts.previous?.candidateDigest
    && candidate?.sourceRunId === facts.previous?.candidateSourceRunId
    && sourceObservationMatches(candidate?.sourceObservation, {
      mission, candidateDigest: candidate?.digest, sourceRunId: candidate?.sourceRunId,
    });
}

function boundDecision(facts, mission) {
  const decision = facts?.gate?.evidenceDecision, binding = decision?.binding, benchmark = facts?.benchmark;
  return decision?.schemaVersion === 'operator-studio.evidence-decision/v1'
    && binding?.missionId === mission.id && binding?.candidateId === facts.candidate?.id
    && binding?.candidateDigest === facts.candidate?.digest && binding?.sourceRunId === facts.candidate?.sourceRunId
    && binding?.runId === benchmark?.runId && binding?.taskId === benchmark?.backendTaskId
    && text(binding?.semanticDigest, 160) && binding.semanticDigest === mission.semanticSnapshot?.digest
    && binding.semanticDigest === benchmark?.semanticDigest ? decision : null;
}

// The host already evaluated the pairing witness through benchmarkComparisonFor.
// Here we only check that its two projections and their named source/row bindings
// still agree; this does not reconstruct a Gate or infer a pair from raw values.
function boundPairedComparison(profile, decision, facts, frozenSpecDigest) {
  const comparison = profile?.comparison;
  const matches = Array.isArray(decision?.benchmark?.comparisons)
    ? decision.benchmark.comparisons.filter(item => item?.profile === profile?.profile) : [];
  const measured = facts?.benchmark?.sourceBinding, binding = decision?.binding;
  const source = facts?.candidate?.sourceObservation?.files?.find(file => file.path === 'run.py');
  if (comparison?.method !== 'interleaved-abba' || comparison.usable !== true
    || typeof comparison.candidateOverReference !== 'number' || !Number.isFinite(comparison.candidateOverReference)
    || comparison.candidateOverReference <= 0 || profile.settled !== true || profile.comparisonUsable !== true
    || profile.referenceMeasurement?.settled !== true || matches.length !== 1
    || canonicalJson(comparison) !== canonicalJson(matches[0])
    || !['profile', 'metric', 'unit', 'environment'].every(key => text(profile[key], 160) && comparison[key] === profile[key])
    || comparison.referenceValue !== profile.referenceMeasurement?.[profile.metric === 'kernel_sum_mean_us' ? 'valueUs' : 'p50Us']
    || comparison.candidateOverReference !== profile.value / comparison.referenceValue
    || !['candidateDigest', 'sourceRunId', 'runId', 'taskId', 'semanticDigest']
      .every(key => text(binding?.[key], 160) && measured?.binding?.[key] === binding[key])
    || !sameDigest(comparison.candidateSourceDigest, source?.sourceDigest)
    || !sameDigest(comparison.candidateSourceDigest, measured?.candidateSourceDigest)
    || !sameDigest(comparison.referenceDigest, measured?.oracleDigest)
    || !sameDigest(comparison.referenceDigest, facts?.benchmark?.oracleDigest)
    || !sameDigest(comparison.testSpecDigest, frozenSpecDigest)) return null;
  return comparison;
}

// Advice uses the retained source/evidence identities, never the display value.
function compareRetainedBest({ currentBest, mission, roundFacts, planningContext, roundId,
  primaryProfile, primary, pairedComparison, frozenSpecDigest }) {
  const unknown = reason => ({ status: 'unknown', reason });
  if (!currentBest?.candidateId) return { status: 'absent', reason: 'no_retained_candidate' };
  const frozen = currentBest.frozenCandidate, identity = frozen?.identity, reference = frozen?.reference;
  const acceptance = frozen?.acceptance, decision = currentBest.evidenceDecision, binding = decision?.binding;
  const referenceKeys = ['missionId', 'candidateId', 'patchDigest', 'manifestDigest', 'sourceRunId',
    'roundId', 'baselineDigest', 'semanticDigest', 'testSpecDigest'];
  const { frozenCandidate: _frozen, ...bestSnapshot } = currentBest;
  if (currentBest.status !== 'active' || currentBest.liveHardware !== true
    || frozen?.schemaVersion !== 'operator-studio.best-candidate-source/v1'
    || !identity || !reference || !acceptance
    || referenceKeys.some(key => !text(identity[key], 240) || identity[key] !== reference[key])
    || identity.missionId !== mission.id || identity.candidateId !== currentBest.candidateId
    || identity.patchDigest !== currentBest.candidateDigest || identity.testRunId !== currentBest.evidenceRunId
    || identity.semanticDigest !== mission.semanticSnapshot?.digest
    || !frozenSpecDigest || !sameDigest(identity.testSpecDigest, frozenSpecDigest)
    || contentDigest(canonicalJson({ identity, acceptance })) !== frozen.evidenceDigest
    || canonicalJson(bestSnapshot) !== canonicalJson(acceptance.best)
    || canonicalJson(decision) !== canonicalJson(acceptance.evidenceDecision))
    return unknown('retained_source_or_evidence_identity_unavailable_or_conflicting');
  if (decision?.schemaVersion !== 'operator-studio.evidence-decision/v1'
    || binding?.missionId !== mission.id || binding.candidateId !== identity.candidateId
    || binding.candidateDigest !== identity.patchDigest || binding.sourceRunId !== identity.sourceRunId
    || binding.runId !== identity.testRunId || !text(binding.taskId, 160)
    || binding.semanticDigest !== identity.semanticDigest || decision.execution?.liveHardware !== true
    || decision.correctness?.passed !== true || decision.benchmark?.valid !== true
    || !(decision.adoption?.status === 'allowed'
      || (decision.progress?.status === 'improved_current_best' && decision.progress?.retainable === true)))
    return unknown('retained_decision_not_bound_or_not_retainable');
  // Frozen identity/acceptance own the queue ID; the accepted measurement and
  // decision own the backend ID. Bound history must join those exact namespaces.
  const acceptedBenchmark = acceptance.benchmark;
  const acceptedSourceBinding = acceptedBenchmark?.result?.measurementBinding;
  if (!text(identity.taskId, 160) || acceptedBenchmark?.testTaskId !== identity.taskId
    || acceptedBenchmark.runId !== identity.testRunId
    || acceptedSourceBinding?.binding?.taskId !== binding.taskId)
    return unknown('retained_task_namespace_binding_unavailable_or_conflicting');
  const history = roundFacts?.history;
  if (history?.schemaVersion !== 'operator-studio.bound-iteration-history/v1'
    || history.missionId !== mission.id || history.projectId !== mission.projectId
    || history.targetRoundId !== roundId || !Array.isArray(history.rounds))
    return unknown('retained_source_bound_history_unavailable');
  const matches = history.rounds.filter(row => row.previous?.missionId === mission.id
    && row.previous?.projectId === mission.projectId && row.candidate?.id === identity.candidateId
    && row.candidate?.digest === identity.patchDigest && row.candidate?.sourceRunId === identity.sourceRunId
    && row.benchmark?.runId === identity.testRunId && row.benchmark?.taskId === identity.taskId
    && row.benchmark?.backendTaskId === binding.taskId);
  if (matches.length !== 1 || !planningContext.priorAttempts.some(row =>
    row.candidateDigest === identity.patchDigest && row.sourceRunId === identity.sourceRunId))
    return unknown('retained_current_catalog_record_unavailable_or_ambiguous');
  const row = matches[0], observation = row.candidate.sourceObservation, measured = row.benchmark;
  const source = observation?.files?.find(file => file.path === 'run.py'), sourceBinding = measured?.sourceBinding;
  if (!sourceObservationMatches(observation, { mission, candidateDigest: identity.patchDigest, sourceRunId: identity.sourceRunId })
    || observation.files.length !== 1 || !source || row.correctness?.status !== 'passed'
    || measured.status !== 'observed' || measured.semanticDigest !== identity.semanticDigest
    || sourceBinding?.binding?.runId !== identity.testRunId || sourceBinding.binding.taskId !== binding.taskId
    || canonicalJson(sourceBinding) !== canonicalJson(acceptedSourceBinding)
    || sourceBinding.binding.candidateDigest !== identity.patchDigest
    || sourceBinding.binding.sourceRunId !== identity.sourceRunId
    || sourceBinding.binding.semanticDigest !== identity.semanticDigest
    || !sameDigest(sourceBinding.candidateSourceDigest, source.sourceDigest)
    || !sameDigest(sourceBinding.oracleDigest, identity.baselineDigest)
    || !sameDigest(measured.oracleDigest, identity.baselineDigest)
    || measured.comparisonBaselineRunId !== identity.baselineRunId
    || !sameDigest(roundFacts.benchmark?.oracleDigest, identity.baselineDigest))
    return unknown('retained_source_to_measurement_binding_unavailable_or_conflicting');
  const rows = measured.profiles?.filter(item => item.profile === primaryProfile) || [];
  const bestRows = currentBest.measurements?.filter(item => item.profile === primaryProfile) || [];
  const profile = rows[0], bestProfile = bestRows[0];
  if (rows.length !== 1 || bestRows.length !== 1 || profile?.settled !== true || bestProfile?.settled !== true
    || typeof profile.value !== 'number' || !Number.isFinite(profile.value) || profile.value <= 0
    || profile.value !== bestProfile.value || profile.unit !== bestProfile.unit
    || profile.environment !== bestProfile.environment || profile.unit !== primary?.unit
    || profile.metric !== primary?.metric || profile.environment !== primary?.environment
    || !(profile.metric === 'kernel_sum_mean_us' || /^latency(?:[_\s]|$)/.test(profile.metric || '')))
    return unknown('retained_primary_profile_unsettled_incompatible_or_direction_unknown');
  const bestComparison = bestBenchmarkComparison(currentBest, pairedComparison);
  const retainedPaired = boundPairedComparison(profile, decision, row, frozenSpecDigest);
  if (!bestComparison || !retainedPaired || canonicalJson(retainedPaired) !== canonicalJson(bestComparison)
    || !sameDigest(bestComparison.candidateSourceDigest, source.sourceDigest))
    return unknown('retained_paired_comparison_unavailable_or_conflicting');
  const direction = benchmarkDirectionFor(pairedComparison, bestComparison);
  return { status: 'bound', direction, profile: primaryProfile, metric: primary.metric, unit: primary.unit,
    environment: primary.environment, candidateValue: primary.value, bestValue: profile.value,
    method: pairedComparison.method, candidateOverReference: pairedComparison.candidateOverReference,
    bestCandidateOverReference: bestComparison.candidateOverReference,
    improvesBest: direction.status === 'unknown' ? null : direction.status === 'satisfied',
    sameCandidate: roundFacts.candidate.digest === identity.patchDigest && roundFacts.candidate.sourceRunId === identity.sourceRunId,
    binding: { missionId: mission.id, projectId: mission.projectId, candidateId: identity.candidateId,
      candidateDigest: identity.patchDigest, sourceRunId: identity.sourceRunId, runId: identity.testRunId,
      taskId: identity.taskId, semanticDigest: identity.semanticDigest, sourceSetDigest: observation.sourceSetDigest },
    limitation: 'Direction compares the two ordered observation ranges with matching reference/environment/acceptance/test-spec identities; overlap is unknown, never a confidence interval. Raw values are display only. Not a new Gate, source export verification or cross-run stability claim.' };
}

function baselineSummary(baseline) {
  const source = baseline?.source || baseline?.evidence?.source;
  return { kind: text(baseline?.kind, 80) || 'unknown', status: text(baseline?.status, 80) || 'unknown',
    runId: text(baseline?.evidence?.runId, 160),
    source: source && typeof source === 'object' ? Object.fromEntries(
      ['authority', 'repository', 'commit', 'path', 'operator'].map(key => [key, text(source[key], 240)])) : null,
    limitation: 'Recorded baseline type/source is provenance, not proof that it is globally optimal. External references remain advice until matched and measured.' };
}

/** Advice follows the frozen Mission bounds; it does not set or extend loop limits. */
export function candidateSearchRoundLimit(mission = {}) {
  const policy = mission.testScenario?.iterationPolicy || mission.operatorProfile?.iterationPolicy;
  const limits = [policy ? Number(policy.performanceRounds || 1) : null,
    Number(mission.testScenario?.fixedRounds || 0)]
    .filter(value => Number.isSafeInteger(value) && value > 0);
  return limits.length ? Math.min(5, ...limits) : 3;
}

/** Host-owned advice only: no counters, clocks, Gate, queue or execution effects. */
export function buildCandidateSearchStrategy({ mission = {}, roundBudget, remainingMissionMs = null,
  agentBudgetMs = null, planningContext, roundFacts = null, baseline = {}, currentBest = null, nowMs } = {}) {
  if (mission.executionMode === 'generate-only' || !text(mission.id, 160) || !text(mission.projectId, 160)
    || !Number.isFinite(nowMs) || !Number.isFinite(new Date(nowMs).getTime())
    || roundBudget?.status !== 'active' || !Number.isSafeInteger(roundBudget.roundNumber)
    || roundBudget.roundNumber < 1 || roundBudget.roundNumber > candidateSearchRoundLimit(mission)
    || roundBudget.roundId !== `${mission.id}:round:${roundBudget.roundNumber}`
    || !Number.isFinite(Date.parse(roundBudget.deadlineAt)) || Date.parse(roundBudget.deadlineAt) <= nowMs
    || !boundCatalog(planningContext, mission)) return null;

  const budget = { observedAt: new Date(nowMs).toISOString(), deadlineAt: roundBudget.deadlineAt,
    missionRemainingMs: nonnegative(remainingMissionMs), roundRemainingMs: nonnegative(roundBudget.remainingMs),
    agentBudgetMs: nonnegative(agentBudgetMs) };
  const knownBudgets = [budget.missionRemainingMs, budget.roundRemainingMs, budget.agentBudgetMs].filter(value => value !== null);
  budget.effectiveGenerationBudgetMs = knownBudgets.length ? Math.min(...knownBudgets) : null;
  budget.limitation = 'Unknown budgets are null, never zero. This snapshot grants no time and cannot renew a deadline.';

  const previousBound = boundPrevious(roundFacts, mission, roundBudget.roundId);
  const latest = previousBound ? roundFacts : null;
  const prior = planningContext.priorAttempts.filter(attempt => text(attempt.sourceRunId, 160) && text(attempt.candidateDigest, 160));
  const latestInCatalog = latest && prior.some(attempt => attempt.sourceRunId === latest.candidate.sourceRunId
    && attempt.candidateDigest === latest.candidate.digest);
  const decision = latestInCatalog ? boundDecision(latest, mission) : null;
  const primaryProfile = mission.semanticSnapshot?.testSpec?.benchmark?.primaryProfile
    || mission.testMatrix?.testSpec?.benchmark?.primaryProfile || 'primary';
  const selectedFacts = latestInCatalog ? planningContext.facts.filter(fact => {
    const binding = fact.binding;
    return binding?.candidateDigest === latest.candidate.digest && binding?.sourceRunId === latest.candidate.sourceRunId
      && binding?.runId === latest.benchmark?.runId && binding?.taskId === latest.benchmark?.backendTaskId
      && binding?.semanticDigest === mission.semanticSnapshot?.digest;
  }) : [];
  // Prioritize the formal primary reading, then other profiles, then bound diagnostics.
  const rankedFacts = selectedFacts.map((fact, index) => ({ fact, index,
    priority: fact.kind === 'benchmark_observation' && fact.name === 'benchmark.value'
      ? fact.binding.profile === primaryProfile ? 0 : 1 : fact.kind === 'counter_observation' ? 2
        : fact.kind === 'trace_observation' ? 3 : fact.kind === 'benchmark_observation' ? 4 : 5 }))
    .sort((a, b) => a.priority - b.priority || a.index - b.index);
  const compactFacts = [];
  for (const { fact } of rankedFacts) {
    if (compactFacts.length >= 12) break;
    if (Buffer.byteLength(canonicalJson([...compactFacts, fact])) <= 8192) compactFacts.push(clone(fact));
  }
  const measured = selectedFacts.find(fact => fact.kind === 'benchmark_observation' && fact.name === 'benchmark.value'
    && fact.binding.role === 'candidate' && fact.binding.profile === primaryProfile && fact.scope?.settled === true);
  const formalHardware = decision?.execution?.liveHardware === true && latest?.benchmark?.status === 'observed';
  const primaryRows = latest?.benchmark?.profiles?.filter(profile => profile.profile === primaryProfile) || [];
  const primary = primaryRows.length === 1 ? primaryRows[0] : null;
  const baselinePrimary = baseline?.evidence?.measurements?.find(profile => profile.profile === primaryProfile);
  const recordedBaseline = baseline.evidence || {};
  const frozenSpecDigest = semanticTestSpecDigest(mission.semanticSnapshot?.testSpec || mission.testMatrix?.testSpec);
  const pairedComparison = boundPairedComparison(primary, decision, latest, frozenSpecDigest);
  const baselineIdentityConflict = (recordedBaseline.semanticDigest != null
    && !sameDigest(recordedBaseline.semanticDigest, mission.semanticSnapshot?.digest))
    || (recordedBaseline.oracleDigest != null && !sameDigest(recordedBaseline.oracleDigest, latest?.benchmark?.oracleDigest));
  const testSpecConflict = Boolean(frozenSpecDigest && recordedBaseline.testSpecDigest
    && !sameDigest(recordedBaseline.testSpecDigest, frozenSpecDigest));
  const comparable = Boolean(formalHardware && measured && pairedComparison
    && typeof primary.value === 'number' && Number.isFinite(primary.value) && measured.value === primary.value
    && baseline.status === 'complete' && baseline.evidence?.liveHardware === true
    && baseline.evidence?.runId === latest.benchmark.comparisonBaselineRunId
    && !baselineIdentityConflict && !testSpecConflict);
  const comparisonIssues = [];
  if (!formalHardware) comparisonIssues.push('bound_live_hardware_observation_unavailable');
  if (!measured) comparisonIssues.push('settled_catalog_primary_measurement_unavailable');
  if (!pairedComparison) comparisonIssues.push('paired_comparison_unavailable_legacy_unsettled_or_conflicting');
  if (baseline.status !== 'complete') comparisonIssues.push('baseline_incomplete');
  if (baseline.evidence?.runId !== latest?.benchmark?.comparisonBaselineRunId) comparisonIssues.push('comparison_baseline_run_mismatch');
  if (baselineIdentityConflict) comparisonIssues.push('recorded_baseline_semantic_or_oracle_conflict');
  if (testSpecConflict) comparisonIssues.push('baseline_test_spec_conflict');
  const comparison = comparable ? { ...clone(pairedComparison), candidateValue: primary.value,
    baselineValue: typeof baselinePrimary?.value === 'number' && Number.isFinite(baselinePrimary.value) ? baselinePrimary.value : null,
    testSpecBinding: 'matched', comparisonBaselineRunId: baseline.evidence.runId,
    limitation: 'Direction uses the same-task paired candidate/reference ratio recorded by the public comparison reader and bound Gate decision. Historical baselineValue is display only. Not a new verdict or cross-run stability claim.' } : null;

  const bestComparison = comparable ? compareRetainedBest({ currentBest, mission, roundFacts: latest,
    planningContext, roundId: roundBudget.roundId, primaryProfile, primary, pairedComparison, frozenSpecDigest })
    : { status: currentBest?.candidateId ? 'unknown' : 'absent', reason: 'latest_comparable_measurement_unavailable' };

  const referenceDirection = pairedComparison ? benchmarkDirectionFor(pairedComparison) : null;
  let phase, reason;
  if (latestInCatalog && latest.correctness?.status === 'failed') {
    phase = 'repair_correctness'; reason = 'The source-bound latest candidate failed correctness; repair the implementation before proposing a performance gain.';
  } else if (!latestInCatalog && roundBudget.roundNumber === 1 && !prior.length) {
    phase = 'seed'; reason = 'No source-bound prior experiment exists; choose one defensible algorithm/reference as the initial candidate.';
  } else if (!formalHardware || !measured || !comparable || latest.correctness?.status !== 'passed') {
    phase = 'measure_unknown'; reason = 'A current, settled, comparable live-hardware performance result is absent; missing evidence is unknown, not zero gain or a proven bottleneck.';
  } else if (bestComparison.status === 'absent' && referenceDirection?.status === 'unknown' || bestComparison.direction?.status === 'unknown') {
    phase = 'measure_unknown'; reason = 'The bound ordered observations cross the relevant condition or overlap current best, or ordered proof is missing. Direction is unresolved; preserve raw measurements and best without claiming no gain or a proven bottleneck.';
  } else if (bestComparison.status === 'unknown') {
    phase = 'measure_unknown'; reason = 'A retained candidate exists but its source/run/semantic/profile comparison is unavailable or conflicting. Baseline gain does not establish current-best gain; retain the existing best under product policy.';
  } else if (bestComparison.status === 'bound' && !bestComparison.sameCandidate && !bestComparison.improvesBest) {
    phase = roundBudget.roundNumber === candidateSearchRoundLimit(mission) ? 'converge' : 'change_direction';
    reason = 'The latest correct candidate does not beat the source-bound current best, even if it beats baseline. Preserve that best; choose a distinct defensible mechanism or report no bounded alternative on the final advised round.';
  } else if (decision.progress?.status === 'improved_current_best' && decision.progress.retainable === true) {
    phase = 'refine'; reason = planningContext.experimentStart?.mode === 'optimization'
      ? 'The bound Gate recorded retainable progress; use actual source and feedback to propose one bounded falsifiable change. Only an explicit experiment claims strict source-parameter controls.'
      : 'The bound Gate recorded retainable progress; keep the established mechanism and change one controlled factor.';
  } else if ((primary.metric === 'kernel_sum_mean_us' || /^latency(?:[_\s]|$)/.test(primary.metric)) && referenceDirection?.status === 'not_satisfied') {
    phase = 'change_direction'; reason = 'The latest correct candidate is no faster than its same-task paired frozen reference; choose a distinct mechanism instead of another unsupported launch-parameter guess.';
  } else {
    phase = 'refine'; reason = 'Comparable hardware measurements exist; investigate one bounded mechanism while preserving the existing best under product policy.';
  }

  const context = { schemaVersion: SCHEMA, authority: 'advisory_only',
    binding: { missionId: mission.id, projectId: mission.projectId, roundId: roundBudget.roundId,
      roundNumber: roundBudget.roundNumber, sourceRunId: planningContext.runId,
      semanticDigest: planningContext.semanticDigest, planningCatalogDigest: planningContext.catalogDigest },
    horizon: { advisedRounds: candidateSearchRoundLimit(mission), candidateLimitPerRound: 1, unexecutedAlternativeLimit: 2, hiddenTrialsAllowed: false },
    stage: roundBudget.roundNumber === 1 ? 'reference_and_algorithm'
      : roundBudget.roundNumber === candidateSearchRoundLimit(mission) ? 'measurement_convergence'
        : planningContext.experimentStart?.mode === 'optimization' ? 'bounded_source_optimization' : 'controlled_single_mechanism',
    phase, reason, budget, baseline: baselineSummary(baseline),
    history: { latest: latestInCatalog ? { sourceRunId: latest.candidate.sourceRunId, candidateDigest: latest.candidate.digest,
      correctness: latest.correctness?.status || 'unknown', decision: text(latest.decision?.outcome, 120),
      mechanism: text(latest.candidate.iterationPlan?.hypothesis || latest.candidate.hypothesis),
      change: text(latest.candidate.change), comparison, referenceDirection, comparisonIssues, currentBestComparison: bestComparison } : null,
    priorMechanisms: prior.slice(0, 3).map(attempt => ({ sourceRunId: attempt.sourceRunId, candidateDigest: attempt.candidateDigest,
      hypothesis: text(attempt.hypothesis), change: text(attempt.change), decision: text(attempt.decision, 120) })),
    omittedPriorAttempts: Math.max(0, prior.length - 3) },
    facts: compactFacts, omittedFacts: Math.max(0, selectedFacts.length - compactFacts.length),
    limitations: ['This is bounded search advice within the frozen Mission limit, not a gain guarantee, new stop rule or complete search space.',
      'Original round facts and the full frozen planning catalog remain available; this summary creates no new facts.',
      'Source parameters do not establish measured threads, memory, occupancy or a bottleneck.',
      'One candidate means one existing formal queue submission, never a hidden autotune/sweep or parallel test workflow.'] };
  context.strategyDigest = contentDigest(canonicalJson(context));
  return context;
}
