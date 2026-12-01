// I/O-free diagnostic qualification and versioned evidence-decision helpers.
//
// This module is a shared domain contract. It consumes only pure contracts: for
// the checked pure-domain graph (tests/state-domain-boundary-test.mjs) it may
// not import storage, providers, application orchestration or Node effect
// builtins. It never mutates its inputs.
//
// Three independent predicates are reported for every diagnostic:
//   schemaValid     - the envelope has the documented format/fields
//   available       - a real collection actually completed (not mock/simulated)
//   evidenceEligible - the bound, real content satisfies the measurement rule
// schemaValid alone proves neither of the other two.

import { canonicalJson, contentDigest, validateExecutionManifest, assertPackagePath, sourceFilesForRole,
  EXECUTION_ADMISSION_FORMAT, EXECUTION_VALIDATOR_VERSION } from './execution-package-contract.mjs';

export const EVIDENCE_DECISION_SCHEMA_VERSION = 'operator-studio.evidence-decision/v1';
export const EVIDENCE_DECISION_POLICY_VERSION = 'operator-studio.evidence-policy/2026-10-19';

// These are only two ordered observations, never a confidence interval or a
// cross-run stability claim. Missing/malformed direction does not erase an
// otherwise qualified settled measurement or its original final-batch scalar.
const positiveRatio = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
const BASELINE_NULL_STOPPING_RULE = 'baseline-null-consistent-first-window/v1';
const nativeMeasurementMatches = value => value && typeof value === 'object' && !Array.isArray(value)
  && Object.keys(value).sort().join(',') === 'backend,schemaVersion,statistic,timeScope,unit'
  && value.schemaVersion === 'operator-studio.benchmark-measurement/v1'
  && value.timeScope === 'kernel-duration-sum-per-invocation' && value.statistic === 'arithmetic-mean'
  && value.unit === 'us' && value.backend === 'mcpti';
const nativeMeasurementFor = (row, context) => {
  const candidate = row?.measurementEvidence, reference = row?.referenceMeasurement?.measurementEvidence;
  const frozen = context.semanticSnapshot?.testSpec?.benchmark;
  const expected = context.expectedMatrix?.testSpec?.benchmark;
  const native = row?.metric === 'kernel_sum_mean_us' || frozen?.measurement !== undefined || expected?.measurement !== undefined
    || [candidate, reference].some(evidence => evidence?.schemaVersion === 'operator-studio.measurement-evidence/v2'
      || evidence?.measurement !== undefined || evidence?.method === 'consecutive-settlement-arithmetic-mean'
      || (Array.isArray(evidence?.settlements) && evidence.settlements.some(batch => batch?.timing?.kind === 'maca-mcpti-kernel-mean-v1')))
    || row?.valueUs !== undefined || row?.referenceMeasurement?.valueUs !== undefined;
  if (!native) return [candidate, reference].some(evidence =>
    evidence?.schemaVersion !== undefined && evidence.schemaVersion !== 'operator-studio.measurement-evidence/v1'
    || evidence?.method !== undefined && evidence.method !== 'consecutive-settlement-p50') ? false : null;
  if (row?.metric !== 'kernel_sum_mean_us' || !nativeMeasurementMatches(frozen?.measurement)
    || (context.expectedMatrix && !nativeMeasurementMatches(expected?.measurement))
    || ![candidate, reference].every(evidence => evidence?.schemaVersion === 'operator-studio.measurement-evidence/v2'
      && evidence.method === 'consecutive-settlement-arithmetic-mean' && nativeMeasurementMatches(evidence.measurement))) return false;
  const tolerance = context.expectedMatrix?.settleTolerance ?? frozen.settleTolerance ?? 0.02;
  const limit = context.expectedMatrix?.maxSettlements ?? frozen.maxSettlements ?? 8;
  if (![candidate, reference].every(evidence => evidence.tolerance === tolerance && evidence.maxSettlements === limit)
    || candidate.pairing?.tolerance !== tolerance || candidate.pairing?.maxSettlementsPerSide !== limit
    || (Array.isArray(candidate.pairing?.sequence) && candidate.pairing.sequence.some(entry => Object.hasOwn(entry || {}, 'p50Us')))) return false;
  const batches = [...(Array.isArray(candidate.settlements) ? candidate.settlements : []),
    ...(Array.isArray(reference.settlements) ? reference.settlements : [])];
  if (!Number.isSafeInteger(frozen.repeats) || !Number.isSafeInteger(frozen.warmup)
    || !batches.length || !batches.every(batch => batch?.samples === frozen.repeats && batch?.warmup === frozen.warmup
      && batch?.timing?.kind === 'maca-mcpti-kernel-mean-v1'
      && batch.timing.statistic === 'arithmetic-mean' && batch.timing.timeScope === 'kernel-duration-sum-per-invocation')) return false;
  return frozen.measurement;
};
const orderObservationsFor = (row, { requireNullComparison = false, scalarKey = 'p50Us' } = {}) => {
  const unavailable = reason => ({ status: 'unknown', reason, settlements: null,
    forwardCandidateOverReference: null, reverseCandidateOverReference: null });
  const candidate = row?.measurementEvidence, reference = row?.referenceMeasurement?.measurementEvidence;
  const pairing = candidate?.pairing, cb = candidate?.settlements, rb = reference?.settlements;
  if (!Array.isArray(cb) || !Array.isArray(rb) || !Array.isArray(pairing?.sequence)
    || !Array.isArray(pairing?.blocks)) return unavailable('ordered_window_missing');
  const count = cb.length, tolerance = pairing.tolerance, limit = pairing.maxSettlementsPerSide;
  if (pairing.method !== 'interleaved-abba' || pairing.windowing !== 'rolling-consecutive-pairs'
    || count < 2 || rb.length !== count || !Number.isSafeInteger(limit) || count > limit
    || !Number.isFinite(tolerance) || tolerance < 0
    || candidate.tolerance !== tolerance || reference.tolerance !== tolerance
    || candidate.maxSettlements !== limit || reference.maxSettlements !== limit
    || candidate.scoredSettlement !== count || reference.scoredSettlement !== count
    || candidate.withinRunAgreement !== true || reference.withinRunAgreement !== true
    || pairing.withinPairAgreement !== true || pairing.failureReason !== null
    || pairing.sequence.length !== count * 2 || pairing.blocks.length !== count - 1
    || ![...cb, ...rb].every(batch => positiveRatio(batch?.[scalarKey]))
    || row.value !== cb[count - 1][scalarKey] || row.referenceMeasurement?.[scalarKey] !== rb[count - 1][scalarKey])
    return unavailable('ordered_window_conflicting');
  for (let index = 0; index < pairing.sequence.length; index += 1) {
    const settlement = Math.floor(index / 2) + 1;
    const forward = settlement % 2 === 1;
    const side = (index % 2 === 0) === forward ? 'reference' : 'candidate';
    const entry = pairing.sequence[index], batches = side === 'candidate' ? cb : rb;
    if (entry?.ordinal !== index + 1 || entry.side !== side || entry.settlement !== settlement
      || entry[scalarKey] !== batches[settlement - 1][scalarKey]) return unavailable('ordered_sequence_conflicting');
  }
  const difference = (left, right) => Math.abs(left - right) / Math.min(left, right);
  // Check the original stopping rule; do not select a favorable earlier window.
  for (let index = 0; index < pairing.blocks.length; index += 1) {
    const block = pairing.blocks[index], first = index + 1, last = index + 2;
    const r1 = rb[index][scalarKey], r2 = rb[index + 1][scalarKey];
    const c1 = cb[index][scalarKey], c2 = cb[index + 1][scalarKey];
    const forward = first % 2 === 1 ? r1 / c1 : r2 / c2;
    const reverse = first % 2 === 1 ? r2 / c2 : r1 / c1;
    const rd = difference(r1, r2), cd = difference(c1, c2), sd = difference(forward, reverse);
    const nullAgreed = !requireNullComparison || [c1 / r1, c2 / r2]
      .every(value => difference(value, 1) <= tolerance);
    const agreed = rd <= tolerance && cd <= tolerance && sd <= tolerance && nullAgreed;
    if (!Array.isArray(block?.settlements) || block.settlements.length !== 2
      || block.settlements[0] !== first || block.settlements[1] !== last
      || block.referenceRelativeDrift !== rd || block.candidateRelativeDrift !== cd
      || block.forwardSpeedup !== forward || block.reverseSpeedup !== reverse
      || block.speedupRelativeDrift !== sd || block.comparisonUsable !== agreed
      || agreed !== (index === pairing.blocks.length - 1)) return unavailable('ordered_block_conflicting');
  }
  const forwardIndex = count % 2 === 1 ? count - 1 : count - 2;
  const reverseIndex = count % 2 === 1 ? count - 2 : count - 1;
  return { status: 'observed', reason: null, settlements: [count - 1, count],
    forwardCandidateOverReference: cb[forwardIndex][scalarKey] / rb[forwardIndex][scalarKey],
    reverseCandidateOverReference: cb[reverseIndex][scalarKey] / rb[reverseIndex][scalarKey] };
};

// Describes whether both ordered observations satisfy an existing condition.
// It adds no noise threshold, statistical confidence, measurements or Gate.
export const benchmarkDirectionFor = (comparison = {}, reference = 1,
  { minimizesMetric = true, inclusive = false, epsilon = 0 } = {}) => {
  const result = (status, reason, candidateRange = null, referenceRange = null) =>
    ({ status, reason, candidateRange, referenceRange });
  if (comparison?.method === 'legacy') return result('legacy', 'legacy_without_order_observations');
  const range = item => {
    const observations = item?.orderObservations;
    if (item?.method !== 'interleaved-abba' || item.usable !== true || observations?.status !== 'observed'
      || !Array.isArray(observations.settlements) || observations.settlements.length !== 2
      || !Number.isSafeInteger(observations.settlements[0]) || observations.settlements[0] < 1
      || observations.settlements[1] !== observations.settlements[0] + 1
      || !positiveRatio(observations.forwardCandidateOverReference)
      || !positiveRatio(observations.reverseCandidateOverReference)) return null;
    const values = [observations.forwardCandidateOverReference, observations.reverseCandidateOverReference];
    return [Math.min(...values), Math.max(...values)];
  };
  const candidateRange = range(comparison);
  const numeric = typeof reference === 'number';
  const referenceRange = numeric ? positiveRatio(reference) ? [reference, reference] : null : range(reference);
  if (!candidateRange || !referenceRange || !Number.isFinite(epsilon) || epsilon < 0
    || (!numeric && epsilon !== 0)) return result('unknown', 'ordered_comparison_unavailable', candidateRange, referenceRange);
  if (numeric) {
    const threshold = reference * (minimizesMetric ? 1 + epsilon : 1 - epsilon);
    const satisfied = value => minimizesMetric ? inclusive ? value <= threshold : value < threshold
      : inclusive ? value >= threshold : value > threshold;
    const outcomes = candidateRange.map(satisfied);
    return result(outcomes.every(Boolean) ? 'satisfied' : outcomes.every(value => !value) ? 'not_satisfied' : 'unknown',
      outcomes[0] === outcomes[1] ? 'both_orders_same_side' : 'orders_cross_condition', candidateRange, referenceRange);
  }
  const worst = minimizesMetric ? candidateRange[1] : candidateRange[0];
  const bestReference = minimizesMetric ? referenceRange[0] : referenceRange[1];
  const satisfied = minimizesMetric ? inclusive ? worst <= bestReference : worst < bestReference
    : inclusive ? worst >= bestReference : worst > bestReference;
  const worse = minimizesMetric ? candidateRange[0] > referenceRange[1] : candidateRange[1] < referenceRange[0];
  return result(satisfied ? 'satisfied' : worse ? 'not_satisfied' : 'unknown',
    satisfied || worse ? 'ordered_ranges_separated' : 'ordered_ranges_overlap', candidateRange, referenceRange);
};

// Reads the producer's formal comparison witness; it does not run a Gate or
// infer cross-run comparability from same-run settling. Legacy absence is not
// a successful interleaved witness. New pairs defend against source/run/contract
// swaps using the frozen submission and the actual measurement receipt.
export const benchmarkComparisonFor = (row = {}, context = {}) => {
  const measurement = nativeMeasurementFor(row, context);
  const scalarKey = measurement ? 'valueUs' : 'p50Us';
  const pairing = row?.measurementEvidence?.pairing;
  const declared = context.requirePairing === true || (row?.measurementEvidence != null
    && Object.hasOwn(row.measurementEvidence, 'pairing'));
  const positive = value => typeof value === 'number' && Number.isFinite(value) && value > 0;
  const digest = value => typeof value === 'string' && /^(?:sha256:)?[a-f0-9]{64}$/.test(value)
    ? 'sha256:' + value.replace(/^sha256:/, '') : null;
  const fact = { method: declared ? 'interleaved-abba' : 'legacy', usable: false,
    reason: null, profile: row?.profile || null, environment: row?.environment || null,
    metric: row?.metric || null, unit: row?.unit || null, candidateOverReference: null,
    referenceValue: positive(row?.referenceMeasurement?.[scalarKey]) ? row.referenceMeasurement[scalarKey] : null,
    ...(measurement ? { measurement: structuredClone(measurement) } : {}),
    referenceDigest: null, environmentDigest: null, acceptanceDigest: null, testSpecDigest: null, candidateSourceDigest: null,
    orderObservations: declared ? orderObservationsFor(row, { scalarKey,
      requireNullComparison: context.purpose === 'baseline' && pairing?.stoppingRule === BASELINE_NULL_STOPPING_RULE }) : { status: 'not_applicable', reason: 'legacy_without_order_observations',
      settlements: null, forwardCandidateOverReference: null, reverseCandidateOverReference: null } };
  const reject = reason => ({ ...fact, reason });
  if (measurement === false) return reject('paired_measurement_contract_conflict');
  if (measurement && (!declared || fact.orderObservations.status !== 'observed')) return reject('paired_measurement_witness_unavailable');
  if (row?.comparisonUsable === false) return reject('comparison_reported_unusable');
  if (!declared) return { ...fact, usable: true };
  if (pairing?.method !== 'interleaved-abba' || pairing.withinPairAgreement !== true || row.comparisonUsable !== true
    || row.settled !== true || row.referenceMeasurement?.settled !== true
    || !positive(row.value) || !positive(row.referenceMeasurement?.[scalarKey]) || row.unit !== 'us') return reject('paired_witness_unavailable');
  const semantic = context.semanticBinding, frozen = context.semanticSnapshot, measured = context.measurementBinding;
  const reference = digest(measured?.oracleDigest);
  const actualSemantic = context.actualSemanticBinding;
  const expectedBinding = context.expectedBinding, actualBinding = measured?.binding;
  const sourceDigest = digest(measured?.candidateSourceDigest);
  if (!expectedBinding || expectedBinding.conflict === true
    || !['candidateDigest', 'runId', 'taskId', 'semanticDigest'].every(key => typeof expectedBinding[key] === 'string' && expectedBinding[key])
    || (context.purpose !== 'baseline' && !expectedBinding.sourceRunId
      && !(expectedBinding.sourceIdentity?.kind === 'reference-reuse'
        && actualBinding?.sourceRunId === null
        && sourceDigest && digest(expectedBinding.sourceIdentity.candidateSourceDigest) === sourceDigest))
    || !actualBinding || !['candidateDigest', 'runId', 'taskId', 'sourceRunId', 'semanticDigest']
      .every(key => Object.hasOwn(actualBinding, key) && actualBinding[key] === expectedBinding[key])
    || !sourceDigest || (context.candidateSourceDigest && sourceDigest !== digest(context.candidateSourceDigest))
    || (context.purpose === 'baseline' && digest(expectedBinding.candidateDigest) === reference
      && sourceDigest !== reference)) return reject('paired_candidate_binding_unavailable');
  if (!reference || frozen?.status !== 'frozen'
    || ![semantic?.oracleDigest, semantic?.baselineDigest, frozen.correctnessContract?.oracleDigest,
      frozen.benchmarkContract?.baselineDigest].every(value => digest(value) === reference)
    || !semantic?.semanticDigest || semantic.semanticDigest !== frozen.digest
    || semantic.semanticSnapshotId !== frozen.snapshotId
    || measured?.binding?.semanticDigest !== semantic.semanticDigest
    || !context.runId || measured?.binding?.runId !== context.runId
    || !context.testSpecDigest || semantic.testSpecDigest !== context.testSpecDigest
    || !context.frozenTestSpecDigest || semantic.testSpecDigest !== context.frozenTestSpecDigest
    || (actualSemantic && ['semanticSnapshotId', 'semanticDigest', 'testSpecDigest', 'oracleDigest', 'baselineDigest']
      .some(key => actualSemantic[key] !== semantic[key]))) return reject('paired_reference_binding_unavailable');
  const expected = context.executionPackage, actual = context.actualExecutionPackage;
  if (!['packageDigest', 'environmentDigest', 'acceptanceDigest'].every(key => digest(expected?.[key])
    && digest(expected[key]) === digest(actual?.[key]))
    || !expected?.workspaceId || expected.workspaceId !== actual?.workspaceId) return reject('paired_environment_binding_unavailable');
  if (!expectedBinding.sourceRunId && expectedBinding.sourceIdentity?.kind === 'reference-reuse') {
    if (!['admissionId', 'preparedArtifactDigest'].every(key => digest(expected[key])
      && digest(expected[key]) === digest(actual?.[key]))) return reject('paired_environment_binding_unavailable');
    try {
      if (!['target', 'build', 'adapter'].every(key => canonicalJson(expected[key]) === canonicalJson(actual?.[key])))
        return reject('paired_environment_binding_unavailable');
    } catch { return reject('paired_environment_binding_unavailable'); }
  }
  const ratio = row.value / row.referenceMeasurement[scalarKey];
  if (!positive(ratio)) return reject('paired_ratio_invalid');
  const nullStopping = pairing.stoppingRule === BASELINE_NULL_STOPPING_RULE;
  if (Object.hasOwn(pairing, 'stoppingRule')
    && (!nullStopping || context.purpose !== 'baseline' || sourceDigest !== reference))
    return reject('paired_witness_unavailable');
  // Identical bytes alone do not identify the timed callable: adapters may time
  // oracle.reference instead of oracle.run. Only the producer owns this fact.
  if (context.purpose === 'baseline' && sourceDigest === reference) {
    const entrypoints = measured.benchmarkEntrypoints;
    if (!entrypoints || typeof entrypoints !== 'object' || Array.isArray(entrypoints)
      || Object.keys(entrypoints).sort().join(',') !== 'candidate,reference,sharedInputs'
      || entrypoints.candidate !== 'run' || !['run', 'reference', 'benchmark_reference'].includes(entrypoints.reference)
      || entrypoints.sharedInputs !== true) return reject('paired_baseline_entrypoints_unavailable');
    if (nullStopping && entrypoints.candidate !== entrypoints.reference)
      return reject('paired_baseline_entrypoints_unavailable');
    if (entrypoints.candidate === entrypoints.reference) {
      // Match the sampler's submitted matrix-root/default tolerance, never a
      // wider result-supplied threshold, including null-aware stopping below.
      const declaredTolerance = context.expectedMatrix?.settleTolerance;
      const tolerance = typeof declaredTolerance === 'number' && Number.isFinite(declaredTolerance)
        && declaredTolerance > 0 && declaredTolerance < 1 ? declaredTolerance : 0.02;
      if (pairing.tolerance !== tolerance || row.measurementEvidence.tolerance !== tolerance
        || row.referenceMeasurement.measurementEvidence?.tolerance !== tolerance)
        return reject('paired_baseline_tolerance_conflict');
      // Only the already-bound same-source/run baseline may use the new first
      // fully-qualified window. Unmarked historical rows keep their old rule.
      if (nullStopping) fact.orderObservations = orderObservationsFor(row, { requireNullComparison: true, scalarKey });
      const ordered = fact.orderObservations;
      if (ordered.status !== 'observed') return reject('paired_baseline_null_witness_unavailable');
      if (![ordered.forwardCandidateOverReference, ordered.reverseCandidateOverReference]
        .every(value => Math.abs(value - 1) / Math.min(value, 1) <= tolerance))
        return reject('paired_baseline_null_inconsistent');
    }
  }
  return { ...fact, usable: true, referenceDigest: reference, candidateSourceDigest: sourceDigest,
    environmentDigest: digest(expected.environmentDigest), acceptanceDigest: digest(expected.acceptanceDigest),
    testSpecDigest: context.testSpecDigest, candidateOverReference: ratio };
};

// currentBest already retains the host's complete decision. Read that bound
// decision instead of falling back to its cross-run raw latency display.
export const bestBenchmarkComparison = (currentBest = {}, comparison = {}) => {
  const decision = currentBest.evidenceDecision, binding = decision?.binding;
  if (comparison.method !== 'interleaved-abba' || !comparison.usable
    || !currentBest.candidateId || binding?.candidateId !== currentBest.candidateId
    || !currentBest.candidateDigest || binding.candidateDigest !== currentBest.candidateDigest
    || !currentBest.evidenceRunId || binding.runId !== currentBest.evidenceRunId) return null;
  const matches = (decision.benchmark?.comparisons || []).filter(item => item?.method === 'interleaved-abba'
    && item.usable === true && typeof item.candidateOverReference === 'number' && Number.isFinite(item.candidateOverReference)
    && item.candidateOverReference > 0 && ['referenceDigest', 'environmentDigest', 'acceptanceDigest', 'testSpecDigest',
      'profile', 'environment', 'unit', 'metric'].every(key => comparison[key] && item[key] === comparison[key]));
  return matches.length === 1 ? matches[0] : null;
};

export const DIAGNOSTIC_KINDS = Object.freeze(['tracer', 'profiler']);

export const DIAGNOSTIC_REASONS = Object.freeze({
  UNKNOWN_KIND: 'diagnostic.kind.unknown',
  SCHEMA_MISSING: 'diagnostic.schema.missing',
  SCHEMA_INVALID: 'diagnostic.schema.invalid',
  STATUS_MISSING: 'diagnostic.status.missing',
  STATUS_NOT_COMPLETED: 'diagnostic.status.not_completed',
  SOURCE_MISSING: 'diagnostic.source.missing',
  SOURCE_INVALID: 'diagnostic.source.invalid',
  SIMULATED: 'diagnostic.simulated',
  BINDING_EXPECTED_MISSING: 'diagnostic.binding.expected_missing',
  BINDING_CANDIDATE_MISSING: 'diagnostic.binding.candidate_missing',
  BINDING_CANDIDATE_MISMATCH: 'diagnostic.binding.candidate_mismatch',
  BINDING_RUN_MISSING: 'diagnostic.binding.run_missing',
  BINDING_RUN_MISMATCH: 'diagnostic.binding.run_mismatch',
  BINDING_SOURCE_RUN_MISMATCH: 'diagnostic.binding.source_run_mismatch',
  BINDING_TASK_MISMATCH: 'diagnostic.binding.task_mismatch',
  BINDING_SEMANTIC_MISSING: 'diagnostic.binding.semantic_missing',
  BINDING_SEMANTIC_MISMATCH: 'diagnostic.binding.semantic_mismatch',
  BINDING_CONFLICT: 'diagnostic.binding.conflict',
  TRACER_NO_EVENT: 'diagnostic.tracer.no_kernel_event',
  TRACER_NO_MEASUREMENT: 'diagnostic.tracer.no_kernel_measurement',
  TRACER_INVALID_EVENT: 'diagnostic.tracer.invalid_kernel_event',
  PROFILER_DURATION_INVALID: 'diagnostic.profiler.kernel_duration_invalid',
  PROFILER_DURATION_MISSING: 'diagnostic.profiler.kernel_duration_missing',
  PROFILER_BENCHMARK_VALUE: 'diagnostic.profiler.benchmark_value_misuse',
  METRIC_OCCUPANCY_INVALID: 'diagnostic.metric.occupancy_invalid',
  METRIC_BANDWIDTH_INVALID: 'diagnostic.metric.bandwidth_invalid',
});

export const DECISION_REASONS = Object.freeze({
  CORRECTNESS_FAILED: 'adoption.correctness_failed',
  PROFILES_INCOMPLETE: 'adoption.profiles_incomplete',
  BENCHMARK_INVALID: 'adoption.benchmark_invalid',
  EVIDENCE_INCOMPLETE: 'adoption.evidence_incomplete',
  BASELINE_UNAVAILABLE: 'adoption.baseline_unavailable',
  SEMANTIC_BINDING_FAILED: 'adoption.semantic_binding_failed',
  BINDING_CONFLICT: 'adoption.binding_conflict',
  PERFORMANCE_NOT_MET: 'adoption.performance_not_met',
  MEASUREMENT_DIRECTION_UNKNOWN: 'adoption.measurement_direction_unknown',
  PROGRESS_DIRECTION_UNKNOWN: 'progress.measurement_direction_unknown',
  // The scored reading never settled, so there is no performance verdict to give.
  // Distinct from PERFORMANCE_NOT_MET on purpose: "we could not decide" must never
  // be recorded as "there was no improvement".
  MEASUREMENT_UNSETTLED: 'adoption.measurement_unsettled',
  MEASUREMENT_INCOMPARABLE: 'adoption.measurement_not_comparable',
  CURRENT_BEST_INCOMPARABLE: 'adoption.current_best_not_comparable',
  DIAGNOSTICS_UNAVAILABLE: 'adoption.diagnostics_unavailable',
  DIAGNOSTICS_INELIGIBLE: 'adoption.diagnostics_ineligible',
  ADOPTION_NOT_ALLOWED: 'publication.adoption_not_allowed',
  EXECUTION_NOT_LIVE: 'publication.execution_not_live',
  RESTRICTED_ENVIRONMENT: 'publication.restricted_environment',
  PUBLICATION_DIAGNOSTICS_UNAVAILABLE: 'publication.diagnostics_unavailable',
  PUBLICATION_DIAGNOSTICS_INELIGIBLE: 'publication.diagnostics_ineligible',
  // Progress is a third question, separate from adoption (the mission target) and
  // from publication. These codes explain why a candidate that did improve on
  // current best is nevertheless not retained as the new one.
  PROGRESS_NOT_RETAINED: 'progress.not_retained',
  PROGRESS_NO_GAIN: 'progress.no_gain_over_current_best',
});

// A recoverable reason means the real diagnostic capability is missing or
// unfinished, so external verification can still supply it. A blocking reason
// means the evidence itself is malformed, fabricated or bound to the wrong
// observation; collecting more of the same cannot repair it.
export const RECOVERABLE_DIAGNOSTIC_REASONS = Object.freeze([
  DIAGNOSTIC_REASONS.SCHEMA_MISSING,
  DIAGNOSTIC_REASONS.STATUS_MISSING,
  DIAGNOSTIC_REASONS.STATUS_NOT_COMPLETED,
  DIAGNOSTIC_REASONS.SOURCE_MISSING,
  DIAGNOSTIC_REASONS.SIMULATED,
  DIAGNOSTIC_REASONS.BINDING_EXPECTED_MISSING,
  DIAGNOSTIC_REASONS.TRACER_NO_EVENT,
  DIAGNOSTIC_REASONS.TRACER_NO_MEASUREMENT,
  DIAGNOSTIC_REASONS.PROFILER_DURATION_MISSING,
]);

export const BLOCKING_DIAGNOSTIC_REASONS = Object.freeze([
  DIAGNOSTIC_REASONS.UNKNOWN_KIND,
  DIAGNOSTIC_REASONS.SCHEMA_INVALID,
  DIAGNOSTIC_REASONS.SOURCE_INVALID,
  DIAGNOSTIC_REASONS.PROFILER_DURATION_INVALID,
  DIAGNOSTIC_REASONS.BINDING_CANDIDATE_MISSING,
  DIAGNOSTIC_REASONS.BINDING_CANDIDATE_MISMATCH,
  DIAGNOSTIC_REASONS.BINDING_RUN_MISSING,
  DIAGNOSTIC_REASONS.BINDING_RUN_MISMATCH,
  DIAGNOSTIC_REASONS.BINDING_SOURCE_RUN_MISMATCH,
  DIAGNOSTIC_REASONS.BINDING_TASK_MISMATCH,
  DIAGNOSTIC_REASONS.BINDING_SEMANTIC_MISSING,
  DIAGNOSTIC_REASONS.BINDING_SEMANTIC_MISMATCH,
  DIAGNOSTIC_REASONS.BINDING_CONFLICT,
  DIAGNOSTIC_REASONS.TRACER_INVALID_EVENT,
  DIAGNOSTIC_REASONS.PROFILER_BENCHMARK_VALUE,
  DIAGNOSTIC_REASONS.METRIC_OCCUPANCY_INVALID,
  DIAGNOSTIC_REASONS.METRIC_BANDWIDTH_INVALID,
]);

// Only an explicit `completed` status proves a real collection finished. Names
// such as `ok`, `success` or `succeeded` are not real completion markers.
const COMPLETED_STATUSES = new Set(['completed']);
const NON_REAL_STATUSES = new Set(['mock', 'mocked', 'simulation', 'simulated', 'fixture', 'stub', 'scripted', 'synthetic']);
// Substrings that mark non-real provenance. A backend/service name is not a
// publication whitelist; these are provenance signals only.
const NON_REAL_SOURCE_PATTERNS = Object.freeze(['mock', 'simulat', 'fixture', 'scripted', 'synthetic', 'stub', 'fake']);
// A source that is explicitly unknown/unavailable never proves a real
// collection; it may not be backfilled from `tool` or artifact paths.
const UNKNOWN_SOURCE_TOKENS = new Set(['unknown', 'unavailable', 'none', 'null', 'n/a', 'na', 'undefined', 'not_available', 'not-applicable']);
const BENCHMARK_SOURCE_PATTERNS = Object.freeze(['benchmark', 'latency']);

// Declared provenance containers. Explicit simulation metadata inside them is
// honoured whether the container is an object or an array, at any nesting
// depth; an array wrapper may not hide a simulated/mock source.
const PROVENANCE_CONTAINER_KEYS = Object.freeze(['source', 'artifacts', 'metadata', 'provenance', 'metrics', 'metricsSource', 'metricsProvenance']);
// Explicit non-real boolean markers. Only a strict `true` creates a signal.
const NON_REAL_MARKER_KEYS = Object.freeze(['simulated', 'mock', 'synthetic', 'fixture', 'scripted', 'stub', 'fake']);
// Declared provenance-kind fields whose string value may name a source. Raw
// artifact `path`/`name` values are deliberately excluded: a filename that
// merely contains "mock" proves nothing and never flips eligibility.
const PROVENANCE_SIGNAL_KEYS = Object.freeze(['kind', 'type', 'authority', 'source', 'metricsSource', 'provenance', 'tool', 'mode']);
// Bounded recursion: a visited set makes shared/cyclic objects safe and the
// depth cap keeps pathological input from exhausting the stack. Recursion only
// enters declared provenance containers (or nested objects already inside one)
// and never infers a source from arbitrary path/name values.
const MAX_PROVENANCE_DEPTH = 8;

const isPlainObject = (value) => Boolean(value) && typeof value === 'object' && !Array.isArray(value);
const hasOwn = (value, key) => Object.prototype.hasOwnProperty.call(value, key);
const nonEmpty = (value) => (typeof value === 'string' && value.trim() ? value.trim() : null);
const normalizeToken = (value) => nonEmpty(value)?.toLowerCase() ?? null;
const isNonRealToken = (token) => NON_REAL_SOURCE_PATTERNS.some((pattern) => token.includes(pattern));

const hasExplicitSimulationMarker = (record) => NON_REAL_MARKER_KEYS.some((key) => record[key] === true);

const containsSimulationMetadata = (value, depth = 0, seen = new WeakSet(), insideProvenance = false) => {
  if (!value || typeof value !== 'object') return false;
  if (depth > MAX_PROVENANCE_DEPTH) throw new RangeError('Diagnostic provenance depth exceeded');
  if (seen.has(value)) return false;
  seen.add(value);
  if (Array.isArray(value)) {
    return value.some((item) => containsSimulationMetadata(item, depth + 1, seen, insideProvenance));
  }
  if (!isPlainObject(value)) return false;
  if (hasExplicitSimulationMarker(value)) return true;
  for (const key of Object.keys(value)) {
    if (key === 'path' || key === 'name') continue;
    const child = value[key];
    if (typeof child === 'string') {
      if (PROVENANCE_SIGNAL_KEYS.includes(key) && isNonRealToken(child.trim().toLowerCase())) return true;
      continue;
    }
    if (child && typeof child === 'object' && (insideProvenance || PROVENANCE_CONTAINER_KEYS.includes(key))
      && containsSimulationMetadata(child, depth + 1, seen, true)) {
      return true;
    }
  }
  return false;
};

const pushReason = (reasons, code) => {
  if (!reasons.includes(code)) reasons.push(code);
};

// Explicit provenance only. Top-level `tool` and `artifacts` are deliberately
// excluded: a missing source cannot be backfilled by a tool name or an artifact
// path. An explicit source/metricsSource/provenance record may name its tool.
const collectExplicitSourceTokens = (envelope) => {
  const tokens = [];
  const visited = new WeakSet();
  const add = (value) => {
    if (typeof value === 'string') {
      const token = value.trim().toLowerCase();
      if (token) tokens.push(token);
      return;
    }
    if (isPlainObject(value)) {
      if (visited.has(value)) return;
      visited.add(value);
      for (const key of ['kind', 'type', 'authority', 'name', 'source', 'tool']) add(value[key]);
    }
  };
  add(envelope.source);
  add(envelope.metricsSource);
  add(envelope.provenance);
  return tokens;
};

const collectMetricSourceTokens = (envelope, metrics) => {
  const tokens = [];
  const visited = new WeakSet();
  const add = (value) => {
    if (typeof value === 'string') {
      const token = value.trim().toLowerCase();
      if (token) tokens.push(token);
      return;
    }
    if (isPlainObject(value)) {
      if (visited.has(value)) return;
      visited.add(value);
      for (const key of ['kind', 'type', 'authority', 'name', 'source']) add(value[key]);
    }
  };
  add(envelope.source);
  add(envelope.metricsSource);
  add(envelope.provenance);
  add(metrics.metricsSource);
  add(metrics.source);
  add(metrics.provenance);
  add(envelope.metricsProvenance);
  return tokens;
};

// Extract the identity a diagnostic envelope claims to describe. Queue task
// identities are intentionally never read here: the backend taskId is a
// separate observation and must be projected explicitly.
export const projectDiagnosticBinding = (evidence = {}) => {
  const envelope = isPlainObject(evidence) ? evidence : {};
  const binding = isPlainObject(envelope.binding) ? envelope.binding : {};
  const artifacts = isPlainObject(envelope.artifacts) ? envelope.artifacts : {};
  const candidate = isPlainObject(envelope.candidate) ? envelope.candidate : {};
  const pick = (...values) => {
    for (const value of values) {
      const token = nonEmpty(value);
      if (token) return token;
    }
    return null;
  };
  return {
    candidateDigest: pick(binding.candidateDigest, envelope.candidateDigest, candidate.digest, artifacts.candidateDigest),
    runId: pick(binding.runId, envelope.runId, envelope.requestId, artifacts.runId),
    taskId: pick(binding.backendTaskId, binding.taskId, envelope.backendTaskId, envelope.taskId, artifacts.backendTaskId),
    sourceRunId: pick(binding.sourceRunId, envelope.sourceRunId, artifacts.sourceRunId),
    semanticDigest: pick(binding.semanticDigest, envelope.semanticDigest, artifacts.semanticDigest),
  };
};

// Hardware-free projection of the candidate/run/semantic identity a diagnostic
// must match. Unknown observations stay null; callers never stamp a mismatched
// observation with current state. When the benchmark candidate and the applied
// candidate disagree the projection is marked as a conflict instead of silently
// preferring one of them. An independent baseline measures its own frozen source,
// so its identity never falls back to the applied optimization candidate.
export const buildExpectedDiagnosticBinding = (state = {}) => {
  const benchmark = isPlainObject(state.benchmark) ? state.benchmark : {};
  const independentBaseline = benchmark.purpose === 'baseline';
  const benchmarkCandidate = isPlainObject(benchmark.candidate) ? benchmark.candidate : {};
  const missions = Array.isArray(state.missions) ? state.missions : [];
  const mission = missions.find((item) => item.id === state.activeMissionId) || {};
  const benchmarkCandidateId = nonEmpty(benchmarkCandidate.id);
  const appliedCandidateId = independentBaseline ? null : nonEmpty(state.appliedCandidateId);
  const candidateId = benchmarkCandidateId || appliedCandidateId;
  const appliedCandidate = independentBaseline ? {} : (Array.isArray(state.candidateEvaluations) ? state.candidateEvaluations : [])
    .find((item) => item.id === candidateId) || {};
  const snapshot = isPlainObject(mission.semanticSnapshot) && mission.semanticSnapshot.status === 'frozen'
    ? mission.semanticSnapshot
    : null;
  const semanticBinding = isPlainObject(benchmark.semanticBinding) ? benchmark.semanticBinding : {};

  const benchmarkDigest = nonEmpty(benchmarkCandidate.digest);
  const appliedDigest = nonEmpty(appliedCandidate.patchDigest);
  const benchmarkSourceRun = nonEmpty(benchmarkCandidate.sourceRunId);
  const appliedSourceRun = nonEmpty(appliedCandidate.sourceRunId);

  const conflictReasons = [];
  if (benchmarkCandidateId && appliedCandidateId && benchmarkCandidateId !== appliedCandidateId) {
    conflictReasons.push('candidate_id_mismatch');
  }
  if (benchmarkDigest && appliedDigest && benchmarkDigest !== appliedDigest) {
    conflictReasons.push('candidate_digest_mismatch');
  }
  if (benchmarkSourceRun && appliedSourceRun && benchmarkSourceRun !== appliedSourceRun) {
    conflictReasons.push('source_run_id_mismatch');
  }

  const sourceIdentity = independentBaseline ? null : referenceSourceIdentity(state, benchmark, benchmarkCandidate, appliedCandidate, mission, snapshot);
  return {
    missionId: nonEmpty(state.activeMissionId),
    candidateId,
    candidateDigest: benchmarkDigest || appliedDigest,
    runId: nonEmpty(benchmark.runId),
    // Backend task identity, retained at projection as benchmark.remoteTaskId.
    // The queue testTaskId is deliberately not a substitute.
    taskId: nonEmpty(benchmark.remoteTaskId) || nonEmpty(benchmark.backendTaskId),
    // The benchmark candidate's recorded source run falls back to the applied
    // candidate record; a contradiction between the two is a conflict. Independent
    // baselines keep only their own recorded source run, including exact null.
    sourceRunId: benchmarkSourceRun || appliedSourceRun,
    semanticDigest: snapshot ? nonEmpty(snapshot.digest) : nonEmpty(semanticBinding.semanticDigest),
    conflict: conflictReasons.length > 0,
    conflictReasons,
    ...(sourceIdentity ? { sourceIdentity } : {}),
  };
};

// Reads only host-frozen source/package facts. A worker's result never supplies
// this expectation. Missing historical facts remain unavailable, without I/O.
const referenceSourceIdentity = (state, benchmark, candidate, applied, mission, snapshot) => {
  try {
    const proof = benchmark.sourceIdentity, origin = benchmark.sourceOrigin;
    const source = proof?.sourceManifest, manifest = proof?.executionManifest, admission = proof?.executionAdmission;
    const expected = benchmark.executionPackage, semantic = benchmark.semanticBinding;
    const sha = value => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value);
    const same = (left, right) => canonicalJson(left) === canonicalJson(right);
    const receipt = proof?.sourceReceipt;
    const frozenSource = origin?.from === 'frozen-candidate';
    const importedSource = origin?.from === 'project-import';
    const project = state.projects?.find(item => item.id === mission?.projectId);
    const projectReceiptValid = importedSource && isPlainObject(receipt)
      && Object.keys(receipt).sort().join(',') === 'entrypoint,files,projectId,repository,schemaVersion,sourceImport'
      && receipt.schemaVersion === 'operator-studio.project-import-source-receipt/v1'
      && isPlainObject(origin) && Object.keys(origin).sort().join(',')
        === 'from,importedHead,kind,manifestDigest,snapshotDigest,sourceDigest,sourceProjectId,sourceReceiptDigest'
      && origin.sourceProjectId === mission?.projectId && project?.id === origin.sourceProjectId
      && project.repository === mission.repository && receipt.repository === project.repository
      && receipt.projectId === project.id && same(receipt.sourceImport, project.sourceImport)
      && receipt.sourceImport?.mode === 'working-tree-snapshot' && receipt.sourceImport.schemaVersion === 1
      && /^[a-f0-9]{40,64}$/.test(origin.importedHead || '') && origin.importedHead === receipt.sourceImport.importedHead
      && sha(origin.snapshotDigest) && origin.snapshotDigest === receipt.sourceImport.snapshotDigest
      && sha(origin.sourceReceiptDigest) && contentDigest(canonicalJson(receipt)) === origin.sourceReceiptDigest
      && receipt.entrypoint === source?.entrypoint && same(receipt.files, source?.files);
    const sourceReceiptValid = frozenSource && isPlainObject(receipt)
      && Object.keys(receipt).sort().join(',') === ['schemaVersion', 'taskId', 'requestId', 'missionId', 'purpose',
        'candidateId', 'patchDigest', 'sourceRunId', 'status', 'submittedAt', 'completedAt',
        'resourceReleaseConfirmed', 'requestDigest'].sort().join(',')
      && receipt.schemaVersion === 'operator-studio.frozen-candidate-source-receipt/v1'
      && nonEmpty(receipt.taskId) && nonEmpty(receipt.requestId) && receipt.purpose === 'candidate'
      && receipt.missionId === origin.sourceMissionId && receipt.candidateId === origin.sourceCandidateId
      && receipt.patchDigest === origin.patchDigest && receipt.sourceRunId === origin.sourceRunId
      && ['completed', 'failed', 'cancelled'].includes(receipt.status) && receipt.resourceReleaseConfirmed === true
      && receipt.status === origin.sourceReceiptStatus && sha(receipt.requestDigest) && sha(origin.sourceReceiptDigest)
      && contentDigest(canonicalJson(receipt)) === origin.sourceReceiptDigest
      && Number.isFinite(Date.parse(receipt.submittedAt)) && Number.isFinite(Date.parse(receipt.completedAt))
      && Date.parse(receipt.completedAt) >= Date.parse(receipt.submittedAt)
      && !Object.hasOwn(origin, 'evidenceDigest') && !Object.hasOwn(origin, 'historicalDecisionDigest')
      && !Object.hasOwn(origin, 'historicalDecisionVersion');
    if (!isPlainObject(proof) || Object.keys(proof).sort().join(',') !== (frozenSource || importedSource
      ? 'executionAdmission,executionManifest,sourceManifest,sourceReceipt' : 'executionAdmission,executionManifest,sourceManifest')
      || !isPlainObject(source) || Object.keys(source).sort().join(',') !== 'baselineDigest,entrypoint,files'
      || origin?.kind !== 'reference-reuse' || !(projectReceiptValid || sourceReceiptValid || origin.from === 'current-best'
        && ['evidenceDigest', 'historicalDecisionDigest'].every(key => sha(origin[key])))
      || (!importedSource && (!origin.sourceMissionId || origin.sourceMissionId === state.activeMissionId
        || !origin.sourceCandidateId || !origin.sourceRunId || !sha(origin.patchDigest)))
      || !['manifestDigest', 'sourceDigest'].every(key => sha(origin[key]))
      || candidate.sourceRunId !== null || candidate.digestKind !== 'source-content'
      || candidate.digest !== origin.sourceDigest || !same(candidate.sourceOrigin, origin)
      || candidate.workspaceSource?.sourceDigest !== candidate.digest || !sha(candidate.workspaceSource?.diffDigest)
      || typeof candidate.workspaceSource?.dirty !== 'boolean' || state.agent?.runId
      || (applied.id && (applied.sourceRunId !== null || applied.digestKind !== candidate.digestKind
        || applied.patchDigest !== candidate.digest || !same(applied.sourceOrigin, origin)
        || !same(applied.workspaceSource, candidate.workspaceSource)))
      || !['run.py', 'operator/run.py'].includes(source.entrypoint) || !sha(source.baselineDigest)
      || !Array.isArray(source.files) || !source.files.length || source.files.length > 256
      || new Set(source.files.map(file => file?.path)).size !== source.files.length
      || source.files.some(file => !isPlainObject(file) || Object.keys(file).sort().join(',') !== 'digest,path,size'
        || !sha(file.digest) || !Number.isSafeInteger(file.size) || file.size < 0)) return null;
    for (const file of source.files) assertPackagePath(file.path);
    if (contentDigest(canonicalJson({ entrypoint: source.entrypoint, files: source.files })) !== candidate.digest) return null;
    validateExecutionManifest(manifest);
    if (!isPlainObject(admission)) return null;
    const { admissionId, ...admissionReceipt } = admission;
    if (!['packageDigest', 'admissionId', 'preparedArtifactDigest', 'environmentDigest', 'acceptanceDigest'].every(key => sha(expected?.[key]))
      || contentDigest(canonicalJson(manifest)) !== expected.packageDigest
      || admissionId !== expected.admissionId || contentDigest(canonicalJson(admissionReceipt)) !== admissionId
      || admission.format !== EXECUTION_ADMISSION_FORMAT || admission.validatorVersion !== EXECUTION_VALIDATOR_VERSION
      || admission.status !== 'ready' || !admission.preparationId
      || !['packageDigest', 'environmentDigest', 'acceptanceDigest', 'preparedArtifactDigest'].every(key => admission[key] === expected[key])
      || !['target', 'build', 'adapter'].every(key => same(admission[key], expected[key]))
      || admission.environmentSnapshot?.digest !== expected.environmentDigest
      || admission.environmentSnapshot.id !== manifest.environment.id
      || !Number.isFinite(Date.parse(admission.issuedAt)) || !Number.isFinite(Date.parse(admission.expiresAt))
      || Date.parse(admission.expiresAt) <= Date.parse(admission.issuedAt)
      || manifest.binding.missionId !== state.activeMissionId || manifest.binding.workspaceId !== expected.workspaceId
      || expected.workspaceId !== (mission.workspaceId || mission.id) || manifest.binding.candidateId !== candidate.id
      || manifest.binding.candidateDigest !== candidate.digest || manifest.environment.digest !== expected.environmentDigest
      || manifest.acceptance.digest !== expected.acceptanceDigest
      || !['target', 'build', 'adapter'].every(key => same(manifest[key], expected[key]))
      || snapshot?.status !== 'frozen' || semantic?.semanticDigest !== snapshot.digest
      || semantic.semanticSnapshotId !== snapshot.snapshotId || manifest.acceptance.semanticDigest !== snapshot.digest
      || manifest.acceptance.testSpecDigest !== semantic.testSpecDigest
      || contentDigest(canonicalJson(snapshot.testSpec)) !== semantic.testSpecDigest
      || contentDigest(canonicalJson(benchmark.matrix?.testSpec)) !== semantic.testSpecDigest
      || semantic.oracleDigest !== source.baselineDigest || semantic.baselineDigest !== source.baselineDigest) return null;
    const oraclePaths = new Set(sourceFilesForRole(mission, 'oracle', applied).map(file => file.path));
    const expectedFiles = source.files.filter(file => !oraclePaths.has(file.path)).map(file => ({
      path: file.path === source.entrypoint ? manifest.entrypoints.candidate : file.path, digest: file.digest, size: file.size,
    })).sort((a, b) => a.path.localeCompare(b.path));
    const actualFiles = manifest.layers.filter(layer => layer.role !== 'acceptance').flatMap(layer => layer.files)
      .map(({ path, digest, size }) => ({ path, digest, size })).sort((a, b) => a.path.localeCompare(b.path));
    const accepted = manifest.layers.find(layer => layer.role === 'acceptance').files;
    if (!same(expectedFiles, actualFiles) || accepted.length !== 1
      || accepted[0].path !== manifest.entrypoints.acceptance || accepted[0].digest !== source.baselineDigest
      || source.files.filter(file => oraclePaths.has(file.path)).some(file => file.digest !== source.baselineDigest)) return null;
    const entry = manifest.layers.flatMap(layer => layer.files).find(file => file.path === manifest.entrypoints.candidate);
    return entry ? { kind: 'reference-reuse', candidateSourceDigest: entry.digest } : null;
  } catch { return null; }
};

const diagnosticSchemaValid = (kind, envelope) => {
  if (kind === 'tracer') {
    return envelope.format === 'operator-trace/v1' && Array.isArray(envelope.events);
  }
  if (kind === 'profiler') {
    return envelope.format === 'operator-profile/v1' && isPlainObject(envelope.metrics);
  }
  return false;
};

// Only explicitly categorised kernel events count. Any malformed kernel event
// fails the whole tracer: a later valid event may not mask an invalid one.
const validateTracerContent = (envelope, reasons) => {
  const events = Array.isArray(envelope.events) ? envelope.events : [];
  const kernelEvents = events.filter((event) => isPlainObject(event) && normalizeToken(event.category) === 'kernel');
  if (!kernelEvents.length) {
    pushReason(reasons, events.length ? DIAGNOSTIC_REASONS.TRACER_NO_MEASUREMENT : DIAGNOSTIC_REASONS.TRACER_NO_EVENT);
    return false;
  }
  let invalid = false;
  for (const event of kernelEvents) {
    const name = nonEmpty(event.name);
    const startOk = Number.isFinite(event.startUs) && event.startUs >= 0;
    const durationOk = Number.isFinite(event.durationUs) && event.durationUs > 0;
    if (!name || !startOk || !durationOk) invalid = true;
  }
  if (invalid) {
    pushReason(reasons, DIAGNOSTIC_REASONS.TRACER_INVALID_EVENT);
    return false;
  }
  return true;
};

// Profiler content is judged from explicit provenance, never by guessing that a
// duration "looks like" a benchmark latency (units differ and equality proves
// nothing). A benchmark-only metric source is explicit misuse.
const validateProfilerContent = (envelope, reasons) => {
  const metrics = isPlainObject(envelope.metrics) ? envelope.metrics : {};
  let valid = true;
  const duration = metrics.kernelDurationUs;
  if (!Number.isFinite(duration) || duration <= 0) {
    pushReason(reasons, !hasOwn(metrics, 'kernelDurationUs')
      ? DIAGNOSTIC_REASONS.PROFILER_DURATION_MISSING : DIAGNOSTIC_REASONS.PROFILER_DURATION_INVALID);
    valid = false;
  }
  const metricSourceTokens = collectMetricSourceTokens(envelope, metrics);
  if (metricSourceTokens.some((token) => BENCHMARK_SOURCE_PATTERNS.some((pattern) => token.includes(pattern)))) {
    pushReason(reasons, DIAGNOSTIC_REASONS.PROFILER_BENCHMARK_VALUE);
    valid = false;
  }
  const invalidOccupancy = ['occupancy', 'occupancyRatio', 'achievedOccupancy'].some((key) =>
    hasOwn(metrics, key) && metrics[key] !== undefined
      && (!Number.isFinite(metrics[key]) || metrics[key] < 0 || metrics[key] > 1));
  if (invalidOccupancy) {
    pushReason(reasons, DIAGNOSTIC_REASONS.METRIC_OCCUPANCY_INVALID);
    valid = false;
  }
  const invalidBandwidth = ['bandwidth', 'bandwidthGBps', 'dramBandwidthGbps'].some((key) =>
    hasOwn(metrics, key) && metrics[key] !== undefined
      && (!Number.isFinite(metrics[key]) || metrics[key] < 0));
  if (invalidBandwidth) {
    pushReason(reasons, DIAGNOSTIC_REASONS.METRIC_BANDWIDTH_INVALID);
    valid = false;
  }
  return valid;
};

export const classifyDiagnosticReasons = (reasons = []) => {
  const set = new Set(Array.isArray(reasons) ? reasons : []);
  const blocking = BLOCKING_DIAGNOSTIC_REASONS.some((code) => set.has(code));
  const recoverable = !blocking && RECOVERABLE_DIAGNOSTIC_REASONS.some((code) => set.has(code));
  return { blocking, recoverable };
};

// Strict three-way qualification. Returns fresh objects and never mutates the
// envelope, the expected binding or the supplied state.
export function evaluateDiagnosticEvidence(kind, evidence, expectedBinding = {}) {
  if (!DIAGNOSTIC_KINDS.includes(kind)) {
    return { schemaValid: false, available: false, evidenceEligible: false, reasons: [DIAGNOSTIC_REASONS.UNKNOWN_KIND] };
  }
  const reasons = [];
  const envelope = isPlainObject(evidence) ? evidence : null;
  if (!envelope) {
    return { schemaValid: false, available: false, evidenceEligible: false, reasons: [DIAGNOSTIC_REASONS.SCHEMA_MISSING] };
  }
  const schemaValid = diagnosticSchemaValid(kind, envelope);
  if (!schemaValid) {
    return { schemaValid: false, available: false, evidenceEligible: false, reasons: [DIAGNOSTIC_REASONS.SCHEMA_INVALID] };
  }
  const status = normalizeToken(envelope.status);
  let nestedSimulation;
  try { nestedSimulation = containsSimulationMetadata(envelope); }
  catch {
    return { schemaValid: false, available: false, evidenceEligible: false, reasons: [DIAGNOSTIC_REASONS.SCHEMA_INVALID] };
  }
  const explicitSourceTokens = collectExplicitSourceTokens(envelope);
  const knownSourceTokens = explicitSourceTokens.filter((token) => !UNKNOWN_SOURCE_TOKENS.has(token));
  // Secondary provenance can veto a claim, but never fill missing provenance.
  const secondaryTokens = [
    ...collectExplicitSourceTokens(isPlainObject(envelope.artifacts) ? envelope.artifacts : {}),
    ...collectExplicitSourceTokens(isPlainObject(envelope.metrics) ? envelope.metrics : {}),
  ];
  const simulated = envelope.simulated === true
    || envelope.mock === true
    || envelope.synthetic === true
    || envelope.fixture === true
    || (isPlainObject(envelope.provenance) && (envelope.provenance.simulated === true || envelope.provenance.mock === true))
    || (isPlainObject(envelope.artifacts) && (envelope.artifacts.simulated === true || envelope.artifacts.mock === true))
    || nestedSimulation
    || (status !== null && NON_REAL_STATUSES.has(status))
    || knownSourceTokens.some(isNonRealToken)
    || secondaryTokens.some(isNonRealToken);
  if (simulated) {
    // Mock/simulated provenance always wins over a contradictory completed status.
    pushReason(reasons, DIAGNOSTIC_REASONS.SIMULATED);
    return { schemaValid: true, available: false, evidenceEligible: false, reasons };
  }
  if (!status) {
    pushReason(reasons, DIAGNOSTIC_REASONS.STATUS_MISSING);
    return { schemaValid: true, available: false, evidenceEligible: false, reasons };
  }
  if (!COMPLETED_STATUSES.has(status)) {
    pushReason(reasons, DIAGNOSTIC_REASONS.STATUS_NOT_COMPLETED);
    return { schemaValid: true, available: false, evidenceEligible: false, reasons };
  }
  if (!knownSourceTokens.length || explicitSourceTokens.some((token) => UNKNOWN_SOURCE_TOKENS.has(token))) {
    // Missing or explicitly unknown source never proves a real collection, and
    // a bare tool/artifact identity may not backfill it.
    pushReason(reasons, DIAGNOSTIC_REASONS.SOURCE_MISSING);
    return { schemaValid: true, available: false, evidenceEligible: false, reasons };
  }
  if (knownSourceTokens.some((token) => BENCHMARK_SOURCE_PATTERNS.some((pattern) => token.includes(pattern)))) {
    pushReason(reasons, DIAGNOSTIC_REASONS.SOURCE_INVALID);
    return { schemaValid: true, available: false, evidenceEligible: false, reasons };
  }

  const binding = projectDiagnosticBinding(envelope);
  const expected = isPlainObject(expectedBinding) ? expectedBinding : {};
  if (expected.conflict === true) {
    pushReason(reasons, DIAGNOSTIC_REASONS.BINDING_CONFLICT);
  }
  const expectedCandidate = nonEmpty(expected.candidateDigest);
  const expectedRun = nonEmpty(expected.runId);
  if (!expectedCandidate || !expectedRun) {
    pushReason(reasons, DIAGNOSTIC_REASONS.BINDING_EXPECTED_MISSING);
  } else {
    if (!binding.candidateDigest) pushReason(reasons, DIAGNOSTIC_REASONS.BINDING_CANDIDATE_MISSING);
    else if (binding.candidateDigest !== expectedCandidate) pushReason(reasons, DIAGNOSTIC_REASONS.BINDING_CANDIDATE_MISMATCH);
    if (!binding.runId) pushReason(reasons, DIAGNOSTIC_REASONS.BINDING_RUN_MISSING);
    else if (binding.runId !== expectedRun) pushReason(reasons, DIAGNOSTIC_REASONS.BINDING_RUN_MISMATCH);
  }
  const expectedSourceRun = nonEmpty(expected.sourceRunId);
  if (expectedSourceRun && binding.sourceRunId !== expectedSourceRun) {
    pushReason(reasons, DIAGNOSTIC_REASONS.BINDING_SOURCE_RUN_MISMATCH);
  }
  const expectedTask = nonEmpty(expected.taskId);
  if (expectedTask && binding.taskId !== expectedTask) {
    pushReason(reasons, DIAGNOSTIC_REASONS.BINDING_TASK_MISMATCH);
  }
  const expectedSemantic = nonEmpty(expected.semanticDigest);
  if (expectedSemantic) {
    if (!binding.semanticDigest) pushReason(reasons, DIAGNOSTIC_REASONS.BINDING_SEMANTIC_MISSING);
    else if (binding.semanticDigest !== expectedSemantic) pushReason(reasons, DIAGNOSTIC_REASONS.BINDING_SEMANTIC_MISMATCH);
  }

  const contentValid = kind === 'tracer'
    ? validateTracerContent(envelope, reasons)
    : validateProfilerContent(envelope, reasons);
  return {
    schemaValid: true,
    available: true,
    evidenceEligible: contentValid && reasons.length === 0,
    reasons,
  };
}

const collectEnvironmentTokens = (environment) => {
  const tokens = [];
  const add = (value) => {
    if (Array.isArray(value)) { value.forEach(add); return; }
    if (typeof value === 'string') {
      const token = value.trim().toLowerCase();
      if (token) tokens.push(token);
      return;
    }
    if (isPlainObject(value)) {
      for (const key of ['kind', 'type', 'mode', 'source', 'service', 'runtime', 'name']) add(value[key]);
    }
  };
  add(environment.executionMode);
  add(environment.mode);
  add(environment.runtime);
  add(environment.source);
  add(environment.service);
  add(environment.hardware);
  add(environment.provider);
  return tokens;
};

const isCpuToken = (token) => token === 'cpu' || token === 'local-cpu' || token === 'cpu-e2e'
  || token === 'cpu-runner' || token.startsWith('cpu-') || token.endsWith('-cpu') || token.includes('cpu-e2e');

// Execution classification is derived from explicit environment facts and is
// fail-closed: explicit simulation/mock/fixture/CPU signals always outrank a
// contradictory liveHardware=true. A truly unmarked result stays `unknown` and
// can never authorize publication.
// Exact local accelerator protocol identities; a service label alone is insufficient.
export const isDevelopmentAcceleratorCoreEvidence = (environment = {}) => {
  const env = isPlainObject(environment) ? environment : {};
  if (env.publishable !== false || env.liveHardware !== true || classifyExecution(env).kind !== 'live') return false;
  const probe = isPlainObject(env.targetProbe) ? env.targetProbe : {};
  if (env.source === 'metax-c500' && env.service === 'python-metax-c500' && env.hardware === 'C500') {
    return probe.vendor === 'metax' && /\bC500\b/i.test(probe.deviceName || '') && probe.timer?.validated === true
      && typeof probe.versions?.driver === 'string' && Boolean(probe.versions.driver.trim());
  }
  if (env.source === 'local-musa' && env.service === 'python-local-musa' && env.hardware === 'MTT S4000') {
    return env.runtime === 'musa-runner/v1' && env.executionMode === 'gpu' && probe.vendor === 'moore-threads'
      && probe.deviceName === 'MTT S4000' && probe.timer === 'musa-event'
      && Number.isSafeInteger(probe.deviceIndex) && probe.deviceIndex >= 0
      && typeof probe.driverVersion === 'string' && Boolean(probe.driverVersion.trim());
  }
  return env.source === 'local-ascend910b' && env.service === 'ascend910b-adapter' && env.hardware === 'Ascend910B'
    && env.executionMode === 'npu' && probe.tool === 'torch_npu.npu' && /Ascend\s*910B/i.test(probe.deviceName || '')
    && typeof probe.driverVersion === 'string' && Boolean(probe.driverVersion.trim());
};

export const classifyExecution = (environment = {}, result = {}) => {
  const env = isPlainObject(environment) ? environment : {};
  const mode = normalizeToken(env.executionMode) || normalizeToken(env.mode) || '';
  const runtime = normalizeToken(env.runtime) || '';
  const source = normalizeToken(env.source)
    || normalizeToken(env.runtime)
    || normalizeToken(env.service)
    || null;
  const tokens = collectEnvironmentTokens(env);
  const cpuSignal = isCpuToken(mode)
    || isCpuToken(source || '')
    || isCpuToken(runtime)
    || tokens.some(isCpuToken)
    || (normalizeToken(env.hardware) === 'cpu')
    || env.cpu === true;
  const simulationSignal = env.simulated === true
    || env.mock === true
    || result.simulated === true
    || mode.includes('simulat')
    || mode.includes('mock')
    || mode.includes('hardware-mock')
    || tokens.some(isNonRealToken);
  const sourceKnown = source !== null && !UNKNOWN_SOURCE_TOKENS.has(source);
  const kind = cpuSignal ? 'cpu' : simulationSignal ? 'simulation' : env.liveHardware === true && sourceKnown ? 'live' : 'unknown';
  return { kind, liveHardware: kind === 'live', source };
};

// Explicit development / shared-host restrictions are never publication
// authority. A backend publishable=true is not authorization and is ignored
// here; publishable=false is a restriction. Mock/fixture/scripted and CPU
// environments are restricted as well.
export const hasPublicationRestriction = (environment = {}) => {
  const env = isPlainObject(environment) ? environment : {};
  const source = normalizeToken(env.source);
  const mode = normalizeToken(env.executionMode) || normalizeToken(env.mode);
  const service = normalizeToken(env.service);
  const runtime = normalizeToken(env.runtime);
  const tokens = collectEnvironmentTokens(env);
  const sharedHost = tokens.some((token) => token === 'local-shared-gpu'
    || token.includes('shared-gpu')
    || token.includes('shared-host'));
  const development = tokens.some((token) => token === 'development'
    || token === 'dev'
    || token.startsWith('dev-')
    || token.endsWith('-development'));
  return tokens.some(token => ['metax-c500', 'local-metax-c500', 'python-metax-c500', 'local-ascend910b', 'ascend910b-adapter', 'local-musa', 'python-local-musa'].includes(token))
    || env.publishable === false
    || env.development === true
    || env.sharedHost === true
    || env.allowSharedHostGpu === true
    || env.simulated === true
    || env.mock === true
    || source === 'simulation'
    || source === 'mock'
    || mode === 'shared-host-gpu'
    || mode === 'full-simulation'
    || mode === 'hardware-mock'
    || mode === 'cpu-e2e'
    || sharedHost
    || development
    || tokens.some(isNonRealToken)
    || (service !== null && isNonRealToken(service))
    || (runtime !== null && isNonRealToken(runtime));
};
