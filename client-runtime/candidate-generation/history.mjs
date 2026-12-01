import { sourceObservationMatches } from './source-observation.mjs';
import { selectBoundDiagnosticSamples, syncDiagnosticEventCoverage } from '../diagnostic-feedback.mjs';

export const ITERATION_HISTORY_SCHEMA = 'operator-studio.bound-iteration-history/v1';
const MAX_ROUNDS = 12, MAX_BYTES = 96 * 1024;
const text = value => typeof value === 'string' && value ? value.slice(0, 1000) : null;
const clone = value => value == null ? null : structuredClone(value);
const digestEqual = (a, b) => typeof a === 'string' && typeof b === 'string' && Boolean(a && b) && a.replace(/^sha256:/, '') === b.replace(/^sha256:/, '');

function diagnosticSummary(facts) {
  const diagnostic = facts?.diagnostics;
  if (!diagnostic) return { status: 'unknown', binding: null };
  const binding = diagnostic.binding;
  if (!binding || binding.candidateDigest !== facts.candidate?.digest
    || binding.sourceRunId !== facts.candidate?.sourceRunId || binding.runId !== facts.benchmark?.runId
    || !facts.benchmark?.backendTaskId || binding.taskId !== facts.benchmark.backendTaskId
    || !facts.benchmark?.semanticDigest || binding.semanticDigest !== facts.benchmark.semanticDigest) {
    return { status: 'unknown', reason: 'diagnostic_binding_missing_or_conflicting', binding: null };
  }
  const summarizeTool = (value, includeBaseline = true) => {
    if (!value) return null;
    const copy = clone(value);
    if (copy.events) copy.events = selectBoundDiagnosticSamples(copy, 'tracer', 2);
    if (copy.kernels) copy.kernels = selectBoundDiagnosticSamples(copy, 'profiler', 2).map(kernel => ({ ...kernel, metrics: kernel.metrics?.slice(0, 4) || [] }));
    if (copy.diagnosticContext?.reportHashes) copy.diagnosticContext.reportHashes = copy.diagnosticContext.reportHashes.slice(0, 2);
    copy.historyDetailBounded = true;
    if (includeBaseline) copy.baseline = summarizeTool(value.baseline, false);
    return syncDiagnosticEventCoverage(copy);
  };
  return { schemaVersion: diagnostic.schemaVersion, purpose: diagnostic.purpose, publishable: false,
    binding: clone(binding), tracer: summarizeTool(diagnostic.tracer), profiler: summarizeTool(diagnostic.profiler),
    measurementAudit: clone(diagnostic.measurementAudit || null),
    ...(diagnostic.executionObservation ? { executionObservation: clone(diagnostic.executionObservation) } : {}),
    historyDetailBounded: true };
}

function projectRound(facts, mission) {
  const previous = facts?.previous, candidate = facts?.candidate;
  if (facts?.schemaVersion !== 'operator-studio.round-facts/v1' || !mission.id || !mission.projectId
    || previous?.missionId !== mission.id || facts.target?.missionId !== mission.id
    || previous?.projectId !== mission.projectId || facts.target?.projectId !== mission.projectId
    || !previous.runId) return null;
  const candidateBound = Boolean(candidate?.digest && candidate?.sourceRunId)
    && candidate.digest === previous.candidateDigest && candidate.sourceRunId === previous.candidateSourceRunId;
  const observation = candidateBound && sourceObservationMatches(candidate.sourceObservation,
    { mission, candidateDigest: candidate.digest, sourceRunId: candidate.sourceRunId })
    ? clone(candidate.sourceObservation) : { status: 'unknown', reason: 'source_not_recorded_or_binding_conflict' };
  const measurement = facts.benchmark?.sourceBinding;
  const measuredSource = observation.files?.find(file => file.path === 'run.py');
  const measuredBinding = Boolean(candidateBound && facts.benchmark?.status === 'observed' && observation.files?.length === 1 && measuredSource
    && measurement?.binding?.runId === facts.benchmark?.runId
    && measurement.binding.candidateDigest === candidate.digest && measurement.binding.sourceRunId === candidate.sourceRunId
    && Boolean(facts.benchmark.backendTaskId) && measurement.binding.taskId === facts.benchmark.backendTaskId
    && Boolean(facts.benchmark.semanticDigest) && measurement.binding.semanticDigest === facts.benchmark.semanticDigest
    && digestEqual(measurement.oracleDigest, facts.benchmark.oracleDigest)
    && digestEqual(measurement.candidateSourceDigest, measuredSource?.sourceDigest));
  return {
    recordedAt: text(facts.recordedAt), previous: { missionId: previous.missionId, projectId: previous.projectId,
      runId: previous.runId, roundId: previous.roundId || null, roundIdSource: previous.roundIdSource || 'unknown' },
    candidate: { id: candidate?.id || null, digest: candidate?.digest || null, sourceRunId: candidate?.sourceRunId || null,
      identityStatus: candidateBound ? 'bound' : 'unknown', sourceObservation: observation,
      hypothesis: text(candidate?.hypothesis), change: text(candidate?.change || candidate?.direction),
      iterationPlan: candidateBound ? clone(candidate?.iterationPlan || null) : null,
      iterationPlanning: candidateBound ? clone(candidate?.iterationPlanning || null) : null },
    sourceMeasurementBinding: { status: measuredBinding ? 'bound' : 'unknown',
      reason: measuredBinding ? null : 'source_to_measurement_binding_not_recorded_or_conflicting' },
    benchmark: candidateBound ? clone(facts.benchmark) : { status: 'not_observed', profiles: [], reason: 'candidate_identity_unknown' },
    correctness: { status: facts.correctness?.status || 'not_observed', total: facts.correctness?.total ?? null,
      failedCase: facts.correctness?.failedCase ?? null, error: text(facts.correctness?.error) },
    failure: clone(facts.failure), gate: facts.gate ? { passed: facts.gate.passed ?? null, result: text(facts.gate.result),
      failedRules: clone(facts.gate.failedRules || []) } : null,
    decision: clone(facts.decision), rollback: clone(facts.rollback), diagnostics: diagnosticSummary(facts),
  };
}

// Projection only. Frozen archives are never amended from current workspace,
// goal text or model claims. Existing runHistory is already capped at 20 rounds.
export function buildBoundIterationHistory(state, mission, currentFacts) {
  const seen = new Set(), rounds = []; let excluded = 0, omitted = 0, bytes = 0;
  const facts = [currentFacts, ...(Array.isArray(state?.runHistory) ? state.runHistory.slice(0, 20).map(item => item?.roundFacts) : [])];
  for (const value of facts) {
    const round = projectRound(value, mission);
    if (!round) { excluded += 1; continue; }
    if (seen.has(round.previous.runId)) continue;
    seen.add(round.previous.runId);
    const size = Buffer.byteLength(JSON.stringify(round));
    if (rounds.length >= MAX_ROUNDS || bytes + size > MAX_BYTES - 1024) { omitted += 1; continue; }
    rounds.push(round); bytes += size;
  }
  return { schemaVersion: ITERATION_HISTORY_SCHEMA, missionId: mission.id || null, projectId: mission.projectId || null,
    targetRoundId: currentFacts.target?.roundId || null, order: 'newest_first', maxRounds: MAX_ROUNDS,
    byteLimit: MAX_BYTES, omittedRounds: omitted, excludedUnboundRecords: excluded, rounds,
    authority: 'archived_observations_only', limitation: 'Source excerpts are not evaluated configuration. Missing identities remain unknown. Goal/model narrative is not measurement evidence.' };
}
import { canonicalJson, contentDigest } from '../execution-package-contract.mjs';
import { semanticTestSpecDigest } from '../semantic-snapshot.mjs';
import { benchmarkComparisonFor } from '../evidence-decision.mjs';
import { assertRetainedBestEvidence } from '../best-candidate-export.mjs';

const exact = (a, b) => canonicalJson(a ?? null) === canonicalJson(b ?? null);
const validDigest = value => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value);
const present = value => typeof value === 'string' && value.length > 0;
const referenceResult = (status, reason, data = {}) => {
  const result = { status, authority: 'reference_start_only', reason, binding: null,
    frozenCandidate: null, comparisons: [], ...data };
  return { ...result, selectionDigest: contentDigest(canonicalJson(result)) };
};

// Complete persisted receipts, never bounded prompt excerpts. Selection grants
// a generation starting source, not Gate acceptance or current-best authority.
function selectMeasuredCandidate({ state = {}, mission = {}, binding: requiredBinding = null } = {}) {
  const spec = mission.semanticSnapshot?.testSpec, matrix = state.testMatrix || mission.testMatrix;
  const count = spec?.correctness?.requestedCases;
  const profiles = spec?.benchmark?.requiredProfiles, primaryProfile = spec?.benchmark?.primaryProfile;
  const environments = matrix?.environments, specDigest = semanticTestSpecDigest(spec);
  if (!present(mission.id) || !present(mission.projectId) || (state.activeMissionId && state.activeMissionId !== mission.id)
    || mission.semanticSnapshot?.status !== 'frozen' || !validDigest(mission.semanticSnapshot.digest)
    || !Number.isSafeInteger(count) || count < 1 || matrix?.correctnessCases !== count
    || !Array.isArray(profiles) || !profiles.length || new Set(profiles).size !== profiles.length || !profiles.includes(primaryProfile)
    || !Array.isArray(environments) || environments.length !== 1 || !present(environments[0])
    || semanticTestSpecDigest(matrix.testSpec) !== specDigest
    || state.baseline?.status !== 'complete' || state.baseline.evidence?.liveHardware !== true
    || !present(state.baseline.evidence.runId) || state.baseline.evidence.testSpecDigest !== specDigest)
    return referenceResult('unavailable', 'frozen_mission_contract_or_baseline_unavailable');
  // Only an exact retained-best lookup can use that best's original reference
  // receipt after a newer candidate measured the same oracle again. Keep the
  // current baseline untouched; arbitrary history still uses its original rule.
  let retainedParent = null;
  if (requiredBinding && state.currentBest?.candidateId === requiredBinding.candidateId && state.currentBest.frozenCandidate) {
    try {
      retainedParent = assertRetainedBestEvidence(state.currentBest, { historicalSourceOnly: true });
      const { identity, acceptance } = retainedParent;
      const expected = { ...acceptance.evidenceDecision.binding, missionId: identity.missionId, projectId: mission.projectId,
        candidateId: identity.candidateId, candidateDigest: identity.patchDigest,
        sourceRunId: identity.sourceRunId, manifestDigest: identity.manifestDigest,
        runId: identity.testRunId, taskId: acceptance.evidenceDecision.binding.taskId, queueTaskId: identity.taskId,
        roundId: identity.roundId, roundNumber: Number(identity.roundId.slice((mission.id + ':round:').length)) };
      if (state.currentBest.status !== 'active' || state.currentBest.liveHardware !== true
        || (acceptance.evidenceDecision.adoption?.status !== 'allowed'
          && !(acceptance.evidenceDecision.progress?.status === 'improved_current_best' && acceptance.evidenceDecision.progress.retainable === true))
        || !Object.entries(requiredBinding).every(([key, value]) => exact(expected[key], value))
        || identity.missionId !== mission.id || identity.semanticDigest !== mission.semanticSnapshot.digest
        || identity.testSpecDigest !== specDigest
        || !digestEqual(identity.baselineDigest, mission.semanticSnapshot.correctnessContract?.oracleDigest)
        || contentDigest(state.baseline.oracleRunPy || state.baseline.materializer?.result?.runPy || '') !== identity.baselineDigest
        || acceptance.baselineEvidence?.liveHardware !== true || acceptance.baselineEvidence.testSpecDigest !== specDigest)
        return referenceResult('unavailable', 'retained_parent_baseline_binding_unavailable');
    } catch {
      return referenceResult('unavailable', 'retained_parent_evidence_unavailable');
    }
  }
  const current = state.benchmark?.candidate?.sourceRunId ? {
    runId: state.agent?.runId, roundId: state.agent?.roundId,
    candidateId: state.benchmark.candidate.id, candidateDigest: state.benchmark.candidate.digest,
    candidateSourceRunId: state.benchmark.candidate.sourceRunId,
    benchmark: state.benchmark, decisionReview: state.decisionReview,
  } : null;
  const history = Array.isArray(state.runHistory) ? state.runHistory : [];
  const entries = [current, ...(requiredBinding ? history : history.slice(0, 20))].filter(Boolean);
  const valid = [], excluded = [], seen = new Map(), subjects = new Map();
  const reject = (entry, reason) => excluded.push({ sourceRunId: entry?.runId || null, reason });
  for (const entry of entries) {
    const b = entry.benchmark, c = b?.candidate, f = b?.automaticFrozenCandidate;
    const subject = { roundId: entry.roundId || null, candidate: b?.candidate || null,
      frozenCandidate: b?.automaticFrozenCandidate || null, semanticBinding: b?.semanticBinding || null,
      measurementBinding: b?.result?.measurementBinding || null, executionPackage: b?.executionPackage || null };
    if (present(entry.runId)) {
      if (subjects.has(entry.runId) && !exact(subjects.get(entry.runId), subject))
        return referenceResult('unavailable', 'conflicting_duplicate_source_run', { excluded });
      subjects.set(entry.runId, subject);
    }
    const decision = entry.decisionReview?.gate?.decision, binding = decision?.binding;
    const isRetainedParent = retainedParent && c?.sourceRunId === retainedParent.identity.sourceRunId;
    const comparisonRunId = isRetainedParent ? retainedParent.acceptance.baselineEvidence.runId : state.baseline.evidence.runId;
    if (isRetainedParent && (!exact(f, retainedParent.reference)
      || !Object.entries(retainedParent.acceptance.benchmark).every(([key, value]) => exact(b?.[key], value))
      || !exact(decision, retainedParent.acceptance.evidenceDecision))) {
      reject(entry, 'retained_parent_history_conflict'); continue;
    }
    const source = Array.isArray(f?.files) ? f.files.filter(file => ['run.py', 'operator/run.py'].includes(file?.path)) : [];
    const roundNumber = typeof f?.roundId === 'string' && f.roundId.startsWith(mission.id + ':round:')
      ? Number(f.roundId.slice((mission.id + ':round:').length)) : NaN;
    if (b?.purpose !== 'candidate' || !['complete', 'completed'].includes(b.status) || b.resourceRelease?.confirmed !== true
      || entry.decisionReview?.status !== 'resolved' || !c || !present(c.id) || !validDigest(c.digest) || !present(c.sourceRunId)
      || entry.runId !== c.sourceRunId || entry.candidateId !== c.id || entry.candidateDigest !== c.digest
      || entry.candidateSourceRunId !== c.sourceRunId || entry.decisionReview.candidateId !== c.id
      || f?.schemaVersion !== 'operator-studio.pending-candidate/v1' || f.missionId !== mission.id
      || f.candidateId !== c.id || f.patchDigest !== c.digest || f.sourceRunId !== c.sourceRunId
      || !validDigest(f.manifestDigest) || !present(f.artifactPath) || source.length !== 1 || !validDigest(source[0].digest)
      || f.semanticDigest !== mission.semanticSnapshot.digest || f.testSpecDigest !== specDigest
      || !digestEqual(f.baselineDigest, mission.semanticSnapshot.correctnessContract?.oracleDigest)
      || !Number.isSafeInteger(roundNumber) || roundNumber < 1 || entry.roundId !== f.roundId
      || !present(b.runId) || !present(b.testTaskId) || !present(b.remoteTaskId)
      || b.comparisonBaseline?.runId !== comparisonRunId
      || !exact(b.matrix, matrix) || decision?.schemaVersion !== 'operator-studio.evidence-decision/v1'
      || !exact(decision, b.evidenceDecision) || decision.execution?.liveHardware !== true
      || decision.correctness?.passed !== true || decision.benchmark?.valid !== true
      || decision.benchmark?.comparisonUsable !== true || b.result?.environment?.liveHardware !== true
      || binding?.missionId !== mission.id || binding.candidateId !== c.id || binding.candidateDigest !== c.digest
      || binding.sourceRunId !== c.sourceRunId || binding.runId !== b.runId || binding.taskId !== b.remoteTaskId
      || binding.semanticDigest !== mission.semanticSnapshot.digest) {
      reject(entry, 'candidate_source_or_decision_binding_unavailable'); continue;
    }
    const correctness = b.result.correctness, coverage = correctness?.coverage, cases = correctness?.caseResults;
    const names = Array.isArray(cases) ? cases.map(item => item?.case) : [];
    if (correctness?.status !== 'passed' || correctness.passed !== true || correctness.total !== count
      || correctness.passedCases !== count || correctness.executedCases !== count
      || coverage?.complete !== true || !['requiredCases', 'plannedCases', 'executedCases', 'passedCases'].every(key => coverage[key] === count)
      || coverage.skippedCases !== 0 || !Array.isArray(cases) || cases.length !== count
      || !cases.every(item => item?.passed === true && present(item.case)) || new Set(names).size !== count
      || !Array.isArray(correctness.caseNames) || !exact([...correctness.caseNames].sort(), [...names].sort())
      || !(spec.correctness.requiredCategories || []).every(category => correctness.categories?.includes(category))) {
      reject(entry, 'complete_correctness_unavailable'); continue;
    }
    const rows = b.result.benchmark, storedComparisons = decision.benchmark.comparisons;
    if (!Array.isArray(rows) || rows.length !== profiles.length || !Array.isArray(storedComparisons)
      || storedComparisons.length !== profiles.length || !profiles.every(profile => rows.filter(row => row?.profile === profile).length === 1)) {
      reject(entry, 'complete_profile_set_unavailable'); continue;
    }
    const comparisons = rows.map(row => benchmarkComparisonFor(row, { requirePairing: true, purpose: 'candidate',
      expectedBinding: binding, candidateSourceDigest: source[0].digest, semanticSnapshot: mission.semanticSnapshot,
      semanticBinding: b.semanticBinding, actualSemanticBinding: b.result.semanticBinding,
      measurementBinding: b.result.measurementBinding, runId: b.runId, executionPackage: b.executionPackage,
      actualExecutionPackage: b.result.executionPackage, testSpecDigest: semanticTestSpecDigest(b.matrix.testSpec),
      frozenTestSpecDigest: specDigest }));
    // Only this known old policy omitted ordered observations. Preserve the
    // exact old comparison for reference_start_only; never backfill a direction
    // into its decision or relax any original source/coverage/condition check.
    const sameStoredComparison = (comparison, stored) => {
      if (exact(comparison, stored)) return true;
      if (decision.policyVersion !== 'operator-studio.evidence-policy/2026-09-12'
        || !stored || Object.hasOwn(stored, 'orderObservations')) return false;
      const { orderObservations: _ordered, ...originalFields } = comparison;
      return exact(originalFields, stored);
    };
    if (!comparisons.every((comparison, index) => comparison.usable === true && comparison.method === 'interleaved-abba'
      && rows[index].environment === environments[0]
      && (/^latency(?:[_\s]|$)/.test(rows[index].metric) || rows[index].metric === 'kernel_sum_mean_us')
      && storedComparisons.filter(item => item?.profile === comparison.profile).length === 1
      && sameStoredComparison(comparison, storedComparisons.find(item => item?.profile === comparison.profile)))) {
      reject(entry, 'paired_profiles_unsettled_legacy_or_conflicting'); continue;
    }
    const previous = entry.roundFacts?.previous, factsCandidate = entry.roundFacts?.candidate;
    if (entry.roundFacts && (previous?.missionId !== mission.id || previous.projectId !== mission.projectId
      || factsCandidate?.digest !== c.digest || factsCandidate.sourceRunId !== c.sourceRunId)) {
      reject(entry, 'archived_round_identity_conflict'); continue;
    }
    const item = { binding: { ...clone(binding), projectId: mission.projectId, queueTaskId: b.testTaskId,
      roundId: f.roundId, roundNumber, manifestDigest: f.manifestDigest }, frozenCandidate: clone(f),
      comparisons: clone(comparisons.map(comparison => storedComparisons.find(item => item.profile === comparison.profile))), primaryRatio: comparisons.find(row => row.profile === primaryProfile).candidateOverReference };
    if (seen.has(c.sourceRunId)) {
      if (!exact(seen.get(c.sourceRunId), item)) return referenceResult('unavailable', 'conflicting_duplicate_source_run', { excluded });
      continue;
    }
    seen.set(c.sourceRunId, item);valid.push(item);
  }
  if (!valid.length) return referenceResult('unavailable', 'no_complete_bound_reference_candidate', { excluded });
  const currentPackage = state.benchmark?.executionPackage, actualPackage = state.benchmark?.result?.executionPackage;
  let anchor;
  if (currentPackage || actualPackage) {
    if (!['environmentDigest', 'acceptanceDigest'].every(key => validDigest(currentPackage?.[key])
      && currentPackage[key] === actualPackage?.[key])) return referenceResult('unavailable', 'current_environment_binding_conflict', { excluded });
    anchor = currentPackage;
  } else {
    // History cannot establish fresh target qualification. Anchor the newest
    // complete condition cohort, never the cohort with the fastest result.
    anchor = [...valid].sort((a, b) => b.binding.roundNumber - a.binding.roundNumber
      || a.binding.sourceRunId.localeCompare(b.binding.sourceRunId))[0].comparisons[0];
  }
  const compatible = valid.filter(item => item.comparisons.every(row => row.environmentDigest === anchor.environmentDigest
    && row.acceptanceDigest === anchor.acceptanceDigest)
    && (!requiredBinding || Object.entries(requiredBinding).every(([key, value]) => exact(item.binding[key], value))));
  if (!compatible.length) return referenceResult('unavailable', 'no_reference_in_current_environment', { excluded });
  compatible.sort((a, b) => a.primaryRatio - b.primaryRatio || a.binding.roundNumber - b.binding.roundNumber
    || a.binding.sourceRunId.localeCompare(b.binding.sourceRunId));
  return referenceResult('selected', requiredBinding ? 'exact_bound_measured_parent' : 'lowest_bound_primary_candidate_over_reference', {
    ...compatible[0], excluded, primaryProfile, eligibleCandidates: compatible.length,
    limitation: 'Historical same-condition paired ratios choose a generation starting source only; no accepted best, new verdict, fresh hardware qualification or cross-run stability is implied.',
  });
}

export function selectReferenceCandidateStart({ state = {}, mission = {} } = {}) {
  if (state.currentBest?.candidateId) return referenceResult('current_best_preserved', 'accepted_best_policy_unchanged');
  return selectMeasuredCandidate({ state, mission });
}

// Exact identity lookup for generation controls, through the same full
// correctness/profile/environment/source validation as reference selection.
// This does not select, restore, adopt or replace the retained best.
export function selectMeasuredCandidateParent({ state = {}, mission = {}, binding = null } = {}) {
  const required = ['missionId', 'projectId', 'candidateId', 'candidateDigest', 'sourceRunId',
    'manifestDigest', 'runId', 'taskId', 'queueTaskId'];
  if (!binding || required.some(key => !present(binding[key]))
    || !validDigest(binding.candidateDigest) || !validDigest(binding.manifestDigest))
    return referenceResult('unavailable', 'measured_parent_identity_unavailable');
  return selectMeasuredCandidate({ state, mission, binding });
}
