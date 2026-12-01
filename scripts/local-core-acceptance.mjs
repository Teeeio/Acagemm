// Pure verdict helpers for the G-LOCAL-CORE gate
// (`.dev_plan/Acagemm_Iteration_Plan_v1.md` §15.2).
//
// These answer the gate's own questions and nothing else. They do not decide
// adoption — the production accept gate does that, and its decision is only read
// here. They do not re-measure, re-classify or upgrade anything: every input is
// a value the production workflow already settled, and a missing value stays
// missing (which the caller must treat as unproven, never as zero or as a pass).
//
// The default shared-GPU regression contract in `scripts/shared-gpu-acceptance.mjs`
// is untouched by this file. That contract is a two-round fixture whose
// `full_success` requires a clean rollback and therefore requires that no
// candidate is ever adopted; a gate that also has to observe adoption cannot
// reuse it, and reusing it with an unreachable target is exactly what this batch
// exists to move past.

import { G_LOCAL_CORE_NOISE_RULE, isBeyondNoise, relativeImprovement } from './g-local-core-missions.mjs';

export const LOCAL_CORE_ACCEPTANCE_SCHEMA_VERSION = 'operator-studio.g-local-core-acceptance/v1';

// `delivered`  — a fully-correct new candidate was adopted by the production Gate.
// `improved_not_adopted` — real, beyond-noise improvement that the Gate kept as a
//                reference instead of adopting (mission target not reached).
// `retained_no_gain` — the correct answer was "the old version stays": every
//                correct candidate landed inside the frozen noise rule.
// `failure`   — the Mission did not settle a fully-correct new candidate, or the
//                release/binding facts are not clean. Never merged into a pass.
export const LOCAL_CORE_OUTCOMES = Object.freeze([
  'delivered', 'improved_not_adopted', 'retained_no_gain', 'failure',
]);

// A missing measurement is `null`/`undefined`/empty, never 0: `Number(null)` is a
// finite 0 and would silently read as a measured zero microsecond latency.
const finite = (value) => value !== null && value !== undefined && value !== ''
  && Number.isFinite(Number(value));

// A candidate counts only on the production facts that made it one: the task
// completed on real hardware, EVERY benchmark profile reported correctness passed
// with the requested number of cases actually executed, and the benchmark carries
// the primary profile. A partial run reads as incomplete here, never as a pass.
const candidateFacts = (task) => {
  const result = task?.result || {};
  const benchmark = Array.isArray(result.benchmark) ? result.benchmark : [];
  const correctnessOf = (row) => row?.correctness || {};
  const coverageComplete = (row) => {
    const correctness = correctnessOf(row);
    const passedCases = Number(correctness.passedCases);
    const total = Number(correctness.total);
    return correctness.passed === true && finite(passedCases) && finite(total)
      && total > 0 && passedCases === total;
  };
  const primary = benchmark.find((row) => row?.profile === 'primary') || null;
  return {
    taskId: task?.taskId || null,
    candidateDigest: task?.payload?.candidate?.digest || null,
    sourceRunId: task?.payload?.candidate?.sourceRunId || null,
    complete: benchmark.length > 0 && benchmark.every(coverageComplete),
    passedCases: primary && finite(correctnessOf(primary).passedCases) ? Number(correctnessOf(primary).passedCases) : null,
    total: primary && finite(correctnessOf(primary).total) ? Number(correctnessOf(primary).total) : null,
    profiles: benchmark.map((row) => row?.profile).filter(Boolean),
    primaryValue: primary && finite(primary.value) ? Number(primary.value) : null,
    primaryUnit: primary?.unit || null,
    // The runner reports whether the scored reading reached a settled value. A reading
    // that did not is not a measurement of this candidate: it can be neither a gain nor
    // the absence of one. Absence of the field means the record predates the rule.
    settled: primary?.settled !== false,
    settlements: finite(primary?.settlements) ? Number(primary.settlements) : null,
    environment: primary?.environment || result.environment?.source || null,
    publishable: result.environment?.publishable ?? null,
  };
};

export const evaluateLocalCoreMission = ({
  missionId,
  headroom = null,
  completedTasks = [],
  decisions = [],
  baselinePrimaryValue = null,
  stopConfirmed = false,
  bindingConflicts = [],
  reasons: extraReasons = [],
} = {}) => {
  const reasons = [...extraReasons];
  const facts = completedTasks.map(candidateFacts);
  const correct = facts.filter((item) => item.complete);
  for (const item of facts) {
    if (!item.complete) reasons.push('candidate_not_fully_correct');
  }

  // The baseline this Mission is judged against: its own settled naive-v0
  // measurement. A missing baseline is "not measured", never a pass.
  const baselineValue = finite(baselinePrimaryValue) ? Number(baselinePrimaryValue) : null;
  if (baselineValue === null) reasons.push('baseline_measurement_missing');

  // A digest is a digest: production records carry the same SHA-256 in two string
  // forms — bare hex in the driver's own normalized fields, prefixed in the state
  // records it reads — so two digests that differ only by an optional `sha256:`
  // prefix and letter case are the same Candidate. Genuinely different digests
  // still never match. (Non-hex fixtures compare as themselves.)
  const digestKey = (value) => (typeof value === 'string'
    ? value.trim().toLowerCase().replace(/^sha256:/u, '') : value);
  const decisionFor = (digest) => decisions.find((item) => item?.candidateDigest
    && digestKey(item.candidateDigest) === digestKey(digest)) || null;
  const evaluated = correct.map((item) => {
    const decision = decisionFor(item.candidateDigest);
    if (!decision) reasons.push('candidate_decision_missing');
    return { ...item, adoptionStatus: decision?.adoptionStatus || null, progressStatus: decision?.progressStatus || null };
  });

  // Only a settled reading is a measurement, so only a settled reading can be a gain.
  // An unsettled one is reported as undecided rather than folded into the noise band:
  // counting it as "inside the noise rule" is the claim this whole change exists to stop.
  const undecided = evaluated.filter((item) => !item.settled);
  for (const item of undecided) reasons.push('candidate_measurement_unsettled');
  const measured = evaluated.filter((item) => item.settled);
  const improvements = measured
    .map((item) => relativeImprovement(item.primaryValue, baselineValue))
    .filter((value) => value !== null);
  const bestImprovement = improvements.length ? Math.max(...improvements) : null;
  const adopted = evaluated.some((item) => item.adoptionStatus === 'allowed');
  const beyondNoise = isBeyondNoise(bestImprovement);

  if (!stopConfirmed) reasons.push('mission_stop_unconfirmed');
  if (bindingConflicts.length) reasons.push(...bindingConflicts);
  if (!evaluated.length) reasons.push('no_fully_correct_new_candidate');
  // A Mission whose every correct candidate came back unmeasurable has not reached a
  // terminal outcome — it is undecided, which `retained_no_gain` would misreport as a
  // decision that the old version stays.
  if (evaluated.length > 0 && measured.length === 0) reasons.push('no_decidable_measurement');

  // A clean, fully-correct candidate is what §15.2 item 4 asks for; adoption and
  // the size of the gain are separate questions answered separately below.
  const delivered = evaluated.length > 0 && measured.length > 0
    && stopConfirmed && bindingConflicts.length === 0;

  let outcome;
  if (!delivered) outcome = 'failure';
  else if (adopted) outcome = 'delivered';
  else if (beyondNoise) outcome = 'improved_not_adopted';
  else outcome = 'retained_no_gain';

  return {
    schemaVersion: LOCAL_CORE_ACCEPTANCE_SCHEMA_VERSION,
    missionId: missionId || null,
    headroom,
    outcome,
    // §15.2 item 4: a fully-correct new candidate without hand-fixing code.
    newCandidateFullyCorrect: evaluated.length > 0,
    correctCandidates: evaluated.length,
    measuredCandidates: measured.length,
    completedCandidates: facts.length,
    // §15.4: official adoption is reported separately from stage-best retention.
    adopted,
    // §15.2 item 6: improvement beyond the frozen noise rule, and whether it was
    // good enough for this Mission's own target.
    bestImprovement,
    noiseRule: G_LOCAL_CORE_NOISE_RULE.relativeImprovement,
    beyondNoise,
    targetReached: adopted,
    baselinePrimaryValue: baselineValue,
    candidates: evaluated.map((item) => ({
      candidateDigest: item.candidateDigest,
      sourceRunId: item.sourceRunId,
      passedCases: item.passedCases,
      total: item.total,
      profiles: item.profiles,
      primaryValue: item.primaryValue,
      primaryUnit: item.primaryUnit,
      settled: item.settled,
      settlements: item.settlements,
      environment: item.environment,
      publishable: item.publishable,
      improvement: relativeImprovement(item.primaryValue, baselineValue),
      adoptionStatus: item.adoptionStatus,
      progressStatus: item.progressStatus,
    })),
    stopConfirmed: stopConfirmed === true,
    bindingConflicts: [...bindingConflicts],
    reasons: [...new Set(reasons)],
  };
};

// The batch-level roll-up. It reports the gate's own thresholds as counts so no
// single number can stand in for the others.
export const summarizeLocalCoreBatch = (missions = []) => {
  const evaluated = missions.filter(Boolean);
  const count = (list, predicate) => list.filter(predicate).length;
  const families = [...new Set(evaluated.map((item) => item.family).filter(Boolean))].sort();
  const perFamily = families.map((family) => {
    const items = evaluated.filter((item) => item.family === family);
    return {
      family,
      missions: items.length,
      fullyCorrect: count(items, (item) => item.newCandidateFullyCorrect),
      adopted: count(items, (item) => item.adopted),
      beyondNoise: count(items, (item) => item.beyondNoise),
    };
  });
  return {
    schemaVersion: LOCAL_CORE_ACCEPTANCE_SCHEMA_VERSION,
    missions: evaluated.length,
    // §15.2 item 1: an explainable terminal outcome per Mission, one way or the other.
    terminal: count(evaluated, (item) => item.outcome !== 'failure'),
    // §15.2 item 4.
    fullyCorrect: count(evaluated, (item) => item.newCandidateFullyCorrect),
    // §15.4: adoption is reported separately from retention.
    adopted: count(evaluated, (item) => item.adopted),
    // §15.2 item 6.
    beyondNoise: count(evaluated, (item) => item.beyondNoise),
    retainedNoGain: count(evaluated, (item) => item.outcome === 'retained_no_gain'),
    failures: count(evaluated, (item) => item.outcome === 'failure'),
    // §15.2 item 1, second half: confirmed resource release per Mission.
    resourceReleased: count(evaluated, (item) => item.stopConfirmed),
    familiesWithFullyCorrectCandidate: perFamily.filter((item) => item.fullyCorrect > 0).map((item) => item.family),
    perFamily,
  };
};
