import assert from 'node:assert/strict';
import { buildIterationEvaluation, renderIterationEvaluationMarkdown } from '../client-runtime/iteration-evaluation.mjs';
import { traceRecord } from '../client-runtime/iteration-trace.mjs';
import { completeCorrectness } from '../client-runtime/correctness-coverage.mjs';
import { generationTimings, testTimings } from '../client-runtime/generation-origin.mjs';
import { createIterationTraceService } from '../client-runtime/application/iteration-trace-service.mjs';
import { createBenchmarkCommands } from '../client-runtime/application/benchmark-command.mjs';
import { createSemanticSnapshot, freezeSemanticSnapshot, createSemanticTaskBinding, semanticSourceDigest, semanticTestSpecDigest } from '../client-runtime/semantic-snapshot.mjs';

// Descriptive software fixtures. No model, measured GPU result or live verdict.
const mission = { id: 'm1', projectId: 'p1', experiment: { id: 'exp1' } };
const record = (kind, id, data) => traceRecord(kind, mission, id, data);
const binding = { admissionId: 'admitted', packageDigest: 'package', environmentDigest: 'environment', acceptanceDigest: 'acceptance', workspaceId: 'm1' };
const measurements = (primary = 5) => ['primary', 'small'].map(profile => ({ profile, environment: 'fixture', metric: 'latency p50', unit: 'us',
  value: primary, p95: primary * 1.1, min: primary * 0.9, max: primary * 1.3, samples: 10, settled: true, correctness: completeCorrectness(4) }));
const baseline = { runId: 'base-1', purpose: 'baseline', status: 'complete', baselineKind: 'naive_v0',
  executionPackage: binding, result: { executionPackage: binding, benchmark: measurements(10) },
  stageTimings: testTimings({}) };
const candidate = { runId: 'test-1', purpose: 'candidate', status: 'complete', candidate: { id: 'c1', digest: 'patch-1', sourceRunId: 'gen-1' },
  comparisonBaseline: { runId: 'base-1', kind: 'naive_v0' }, executionPackage: binding,
  result: { executionPackage: binding, benchmark: measurements(), environment: { source: 'fixture', liveHardware: false, publishable: false } },
  stageTimings: testTimings({ submittedAt: '2026-10-04T12:00:00Z', submissionStartedAt: '2026-10-04T12:00:01Z', executionStartedAt: '2026-10-04T12:00:02Z', completedAt: '2026-10-04T12:00:03Z' }),
  evidenceDecision: { binding: { missionId: 'm1', candidateId: 'c1', candidateDigest: 'patch-1', runId: 'test-1' },
    correctness: { passed: true }, benchmark: { valid: true }, progress: { status: 'improved_current_best', retainable: true },
    adoption: { status: 'blocked', reasons: ['target_not_met'] }, publication: { status: 'blocked' } },
};
const generation = { runId: 'gen-1', stageTimings: generationTimings({ startedAt: '2026-10-04T12:00:00Z', generationCompletedAt: '2026-10-04T12:00:05Z' }),
  generationOrigin: { capturedAt: '2026-10-04T12:00:00Z', workspace: { digest: 'initial-observed' } } };
const records = [record('mission', mission.id, { ...mission, tokenUsage: { runs: { 'gen-1': { completeness: 'unavailable', totalTokens: 0 } } } }),
  record('agent-run', 'gen-1', generation), record('round', 'gen-1', generation),
  record('test', baseline.runId, baseline), record('test', candidate.runId, candidate),
  record('runtime-event', 'budget-1', { type: 'loop.round_budget_exceeded', payload: { roundId: 'round-1' } }),
  record('runtime-event', 'feedback-1', { type: 'mission.human_feedback_added', payload: { note: 'try smaller tile' } }),
  record('decision', 'review-1', { status: 'resolved', resolution: { source: 'human_review', outcome: 'supplement' } }),
  record('test', 'test-failed', { runId: 'test-failed', purpose: 'candidate', status: 'failed', lastServiceError: { code: 'CUDA_FAILURE' } }),
  record('test', 'test-cancel', { runId: 'test-cancel', purpose: 'candidate', status: 'cancelled' }),
];
const source = { traceHead: 'head', stateVersion: 1, coverage: { status: 'recording', priorHistory: 'available-snapshot-only' } };
const build = input => buildIterationEvaluation({ missionId: 'm1', records: input, source });
const before = structuredClone(records);
const report = build([...records, records[4]]);
assert.deepEqual(records, before, 'reporting never mutates source facts');
assert.deepEqual(build([...records].reverse()), report, 'order/replay cannot change counts, digest or output');
const performance = report.performance.find(item => item.runId === 'test-1');
assert.equal(performance.profiles[0].speedup, 2);
assert.equal(performance.profiles[0].variation.p95, 5.5);
assert.equal(performance.profiles[0].variation.standardDeviation, null);
assert.equal(report.reliability.generationRuns, 1, 'archive and current Agent are the same generation');
assert.equal(report.reliability.tests.total, 4);
assert.equal(report.reliability.failures[0].failureClass, 'unclassified', 'unknown infrastructure/candidate classification is not guessed');
assert.equal(report.reliability.tests.byStatus.cancelled, 1);
assert.equal(report.reliability.budgetExhaustions.length, 1);
assert.equal(report.reliability.humanResolutions.length, 1);
assert.equal(report.efficiency.adoptionEligibility.blocked, 1);
assert.equal(report.efficiency.observedGateProgress.improved_current_best, 1);
assert.equal(report.efficiency.timing.generation.sumObservedMs, 5000);
assert.equal(report.efficiency.timing.test.unknown, 3);
assert.equal(report.efficiency.tokenUsage.totalTokens, null, 'legacy zero placeholder is unknown');
assert.equal(report.efficiency.tokenUsage.observedSubtotalTokens, null);
assert.equal(report.efficiency.wallClockMs, null);
assert.equal(report.publication.grantedByReport, false);
assert.equal(report.references.initialImplementation.measuredRunId, null);
assert.equal(report.references.competitiveBaseline.status, 'not_identified');
assert.match(renderIterationEvaluationMarkdown(report), /费用：未知/);

// Earlier reports only checked numbers/profile names, so they could borrow a
// later baseline, ignore coverage, or treat an unavailable usage zero as real.
const mutations = [
  test => { delete test.comparisonBaseline; },
  test => { test.evidenceDecision.binding.candidateDigest = 'foreign'; },
  test => { test.evidenceDecision.correctness.passed = false; },
  test => { test.result.executionPackage.packageDigest = 'foreign'; },
  test => { test.executionPackage.acceptanceDigest = 'changed'; test.result.executionPackage.acceptanceDigest = 'changed'; },
  test => { test.status = 'failed'; },
  test => { test.resourceRelease = { confirmed: false }; },
  test => { test.result.benchmark[0].correctness.coverage.executedCases = 1; },
  test => { test.result.benchmark[0].value = true; },
  test => { test.result.benchmark[0].value = 0; },
  test => { test.result.benchmark[0].unit = 'ms'; },
  test => { test.result.benchmark[0].metric = null; },
  test => { test.result.benchmark[0].settled = false; },
  test => { test.result.benchmark.push(structuredClone(test.result.benchmark[0])); },
];
for (const mutate of mutations) {
  // JSON roundtrip intentionally separates expected/actual receipt objects.
  const changed = JSON.parse(JSON.stringify(records));
  mutate(changed.find(item => item.id === 'test-1').data);
  const tested = build(changed).performance.find(item => item.runId === 'test-1');
  assert.equal(tested.profiles.find(item => item.profile === 'primary').speedup, null);
}
const exact = structuredClone(records);
exact[0].data.tokenUsage.runs['gen-1'] = { completeness: 'exact', totalTokens: 123 };
assert.equal(build(exact).efficiency.tokenUsage.totalTokens, 123);
exact.push(record('agent-run', 'gen-2', { runId: 'gen-2' }));
assert.equal(build(exact).efficiency.tokenUsage.totalTokens, null);
assert.equal(build(exact).efficiency.tokenUsage.observedSubtotalTokens, 123);
assert.throws(() => build([...records, { ...records[0], missionId: 'foreign' }]), { code: 'EVALUATION_RECORD_INVALID' });
assert.throws(() => build([...records, { ...records[0], data: {} }]), { code: 'EVALUATION_RECORD_INVALID' });

// Product-wide effect summaries retain failed, cancelled and empty-profile
// attempts. They summarize the canonical decision rather than infer success
// from the 2x fixture measurement or from a workspace rollback/adoption label.
const effects = report.effectiveness;
assert.equal(effects.candidateTests.total, 3);
assert.equal(effects.candidateTests.withoutProfiles, 2);
assert.deepEqual(effects.gateProgress.observedRetainableProgress, { numerator: 1, denominator: 3, fraction: 1 / 3 });
assert.equal(effects.gateProgress.unknown, 2);
assert.deepEqual(effects.gateProgress.retainability, { retainable: 1, unknown: 2 });
assert.equal(effects.adoptionEligibility.byStatus.blocked, 1);
assert.equal(effects.adoptionEligibility.observedAllowed.numerator, 0);
assert.equal(effects.adoptionEligibility.unknown, 2);
assert.equal(effects.comparisonCoverage.allRecordedProfilesComparable, 1);
assert.equal(effects.comparisonCoverage.notFullyComparable, 2);
assert.equal(effects.comparisonCoverage.reasonCounts.profiles_not_recorded, 2);
assert.equal(effects.comparisonCoverage.tests.find(test => test.runId === 'test-cancel').status, 'cancelled');
assert.equal(effects.generationAdmission.unknown, 1);
assert.equal(effects.profileGroups.length, 2);
assert.deepEqual(effects.profileGroups[0].observedSpeedup, { count: 1, min: 2, max: 2, median: 2 });
assert.match(renderIterationEvaluationMarkdown(report), /含失败、取消和无测量/);

const rolledBack = [...structuredClone(records), record('decision', 'rollback-1', {
  status: 'resolved', resolution: { source: 'automatic', outcome: 'rollback' },
})];
assert.deepEqual(build(rolledBack).effectiveness, effects, 'rollback retains all historical attempts and does not rewrite observed Gate facts');
const unretainable = structuredClone(records);
const unretainedDecision = unretainable.find(item => item.id === 'test-1').data.evidenceDecision;
unretainedDecision.progress.retainable = false;
unretainedDecision.adoption.status = 'reference';
const noRetained = build(unretainable).effectiveness;
assert.equal(noRetained.gateProgress.byStatus.improved_current_best, 1);
assert.equal(noRetained.gateProgress.observedRetainableProgress.numerator, 0, 'numeric improvement without retention qualification is not retained progress');
assert.equal(noRetained.adoptionEligibility.byStatus.reference, 1);
delete unretainedDecision.progress.retainable;
assert.equal(build(unretainable).effectiveness.gateProgress.retainability.unknown, 3, 'missing retention qualification is unknown, not false');
unretainedDecision.progress.status = 'unrecognized-future-status';
unretainedDecision.adoption.status = 'unrecognized-future-status';
assert.equal(build(unretainable).effectiveness.gateProgress.unknown, 3);
assert.equal(build(unretainable).effectiveness.adoptionEligibility.unknown, 3);

// Count actual generation attempts, not repeated trace deliveries, test counts,
// or narrative claims. Missing admission codes cannot mean a measured zero.
const generationCases = [
  ['gen-repeat', { passed: false, code: 'CODEX_CANDIDATE_DIFF_REPEATED' }],
  ['gen-admitted', { passed: true, code: 'CLAUDE_CANDIDATE_DIFF_VERIFIED' }],
  ['gen-other', { passed: false, code: 'CANDIDATE_LANGUAGE_CONTRACT_FAILED' }],
  ['gen-missing', null],
  ['gen-partial', { passed: false }],
  ['gen-conflicting', { passed: true, code: 'CODEX_CANDIDATE_DIFF_REPEATED' }],
].map(([runId, candidateValidation]) => record('agent-run', runId, { runId, candidateValidation }));
const admissionFacts = [...records, ...generationCases, generationCases[0], record('round', 'gen-repeat', {
  runId: 'gen-repeat', candidateValidation: { passed: false, code: 'CODEX_CANDIDATE_DIFF_REPEATED' },
})];
const admissionEffects = build(admissionFacts).effectiveness.generationAdmission;
assert.equal(admissionEffects.total, 7);
assert.equal(admissionEffects.byStatus.repeat_rejected, 1);
assert.equal(admissionEffects.byStatus.admitted, 1);
assert.equal(admissionEffects.byStatus.other_rejected, 1);
assert.equal(admissionEffects.unknown, 4);
assert.deepEqual(admissionEffects.observedRepeatRejected, { numerator: 1, denominator: 7, fraction: 1 / 7 });
assert.deepEqual(build([...admissionFacts].reverse()).effectiveness.generationAdmission, admissionEffects);

// The same profile names on another frozen acceptance/environment/baseline
// must remain separate. Shape/dtype contracts are carried by acceptanceDigest;
// this report cannot recover or invent those contracts from display names.
const alternateBaseline = JSON.parse(JSON.stringify(baseline));
alternateBaseline.runId = 'base-other';
const alternateCandidate = JSON.parse(JSON.stringify(candidate));
alternateCandidate.runId = 'test-other';
alternateCandidate.comparisonBaseline.runId = 'base-other';
alternateCandidate.evidenceDecision.binding.runId = 'test-other';
for (const test of [alternateBaseline, alternateCandidate]) {
  test.executionPackage.environmentDigest = 'environment-other-hardware-toolchain';
  test.executionPackage.acceptanceDigest = 'acceptance-other-shape-dtype';
  test.result.executionPackage = structuredClone(test.executionPackage);
}
const separated = build([...records, record('test', alternateBaseline.runId, alternateBaseline),
  record('test', alternateCandidate.runId, alternateCandidate)]).effectiveness;
assert.equal(separated.profileGroups.length, 4);
assert.equal(separated.comparisonCoverage.allRecordedProfilesComparable, 2);
assert.equal(separated.candidateTests.total, 4);
const otherGroup = separated.profileGroups.find(group => group.conditions.baselineRunId === 'base-other');
assert.equal(otherGroup.conditions.environmentDigest, 'environment-other-hardware-toolchain');
assert.equal(otherGroup.conditions.acceptanceDigest, 'acceptance-other-shape-dtype');
assert.equal(otherGroup.conditions.metric, 'latency p50');
assert.equal(otherGroup.conditions.unit, 'us');
assert.equal(otherGroup.total, 1);
assert.equal(otherGroup.unknown, 0);
alternateCandidate.executionPackage.acceptanceDigest = 'mismatched-shape-contract';
alternateCandidate.result.executionPackage.acceptanceDigest = 'mismatched-shape-contract';
const mismatched = build([...records, record('test', alternateBaseline.runId, alternateBaseline),
  record('test', alternateCandidate.runId, alternateCandidate)]).effectiveness;
const mismatchGroup = mismatched.profileGroups.find(group => group.conditions.acceptanceDigest === 'mismatched-shape-contract');
assert.equal(mismatchGroup.comparable, 0);
assert.equal(mismatchGroup.unknown, 1);
assert.deepEqual(mismatchGroup.observedSpeedup, { count: 0, min: null, max: null, median: null });
assert.equal(mismatched.comparisonCoverage.reasonCounts.comparison_conditions_mismatch, 1, 'reason counts are per candidate, not per profile');

const slower = JSON.parse(JSON.stringify(candidate));
slower.runId = 'test-slower';
slower.evidenceDecision.binding.runId = slower.runId;
slower.evidenceDecision.progress = { status: 'not_improved', retainable: false };
slower.result.benchmark = measurements(20);
const mixedGroup = build([...records, record('test', slower.runId, slower)]).effectiveness.profileGroups[0];
assert.equal(mixedGroup.total, 2);
assert.deepEqual(mixedGroup.observedSpeedup, { count: 2, min: 0.5, max: 2, median: 1.25 });
const emptyEffects = buildIterationEvaluation({ missionId: 'empty' }).effectiveness;
assert.equal(emptyEffects.candidateTests.total, 0);
assert.equal(emptyEffects.gateProgress.observedRetainableProgress.fraction, null);
assert.equal(emptyEffects.adoptionEligibility.observedAllowed.fraction, null);
assert.equal(emptyEffects.generationAdmission.observedRepeatRejected.fraction, null);
assert.deepEqual(emptyEffects.profileGroups, []);

// Real command prepare/apply/recover must preserve the selected baseline even
// when current baseline changes before apply or replay. No queue effect on apply.
const state = { activeMissionId: 'm1', missions: [{ ...mission, operator: 'affine', hardware: ['fixture'] }],
  baseline: { evidence: { runId: 'base-1', kind: 'naive_v0' } }, appliedCandidateId: 'c1', candidateEvaluations: [{ id: 'c1', patchDigest: 'patch-1' }],
  testMatrix: { environments: ['fixture'], stages: ['Correctness', 'Benchmark'] }, agent: {} };
let frozen, submits = 0;
const task = { taskId: 'queue-1', submittedAt: '2026-10-04T12:00:00Z' };
const command = createBenchmarkCommands({
  addAuditEvent: () => {}, appendRuntimeEvent: () => {}, baselineMatchesMatrix: () => true,
  isFixedOperatorMission: () => false, localC500Config: {},
  readMissionRunPy: async () => ({ content: 'fixture implementation' }),
  operatorTestQueue: { submit: async () => { submits++; return task; }, findByRequestId: async () => task },
})['start-benchmark'];
const prepared = await command.prepare({ state, body: {}, intent: { runId: 'test-1' }, recordIntent: async value => { frozen = structuredClone(value); }, runEffect: effect => effect() });
state.baseline.evidence.runId = 'base-new';
command.apply(state, prepared.payload);
assert.equal(state.benchmark.comparisonBaseline.runId, 'base-1');
const recovered = await command.recover({ state, intent: frozen });
assert.equal(recovered.prepared.payload.comparisonBaseline.runId, 'base-1');
assert.equal(submits, 1);

// Pin one read snapshot across all pages; export is reconstructible without I/O.
let reads = 0, pages = 0;
const pointer = { head: 'pinned' };
const service = createIterationTraceService({ readState: async () => { reads++; return { missions: [mission], iterationTrace: pointer, stateVersion: 7 }; },
  traceStore: { query: async (actual, options) => {
    assert.equal(actual, pointer); pages++;
    return { records: options.cursor ? records.slice(4) : records.slice(0, 4), nextCursor: options.cursor ? null : 'next', coverage: source.coverage };
  } } });
const exported = await service.evaluate('m1', { includeRecords: true });
assert.equal(reads, 1); assert.equal(pages, 2);
assert.deepEqual(buildIterationEvaluation({ missionId: 'm1', records: exported.records, source: exported.report.source }), exported.report);
await assert.rejects(service.evaluate('absent'), { code: 'MISSION_NOT_FOUND' });
const oversized = createIterationTraceService({ readState: async () => ({ missions: [mission] }), traceStore: { query: async () => ({ records: Array(200).fill(records[0]), nextCursor: 'more' }) } });
await assert.rejects(oversized.evaluate('m1'), { code: 'EVALUATION_TOO_LARGE' });

// A failed within-process comparison stays descriptive even on legacy rows
// whose historical baseline would otherwise manufacture a numeric speedup.
const legacyUnusable = JSON.parse(JSON.stringify(records));
legacyUnusable.find(item => item.id === candidate.runId).data.result.benchmark[0].comparisonUsable = false;
const legacyUnusableProfile = build(legacyUnusable).performance.find(item => item.runId === candidate.runId)
  .profiles.find(item => item.profile === 'primary');
assert.equal(legacyUnusableProfile.speedup, null, 'explicit legacy comparisonUsable=false cannot borrow the old baseline');
assert.equal(legacyUnusableProfile.baselineValue, 10, 'unusable comparisons retain their recorded raw baseline');

// CPU description of the actual shared producer's _benchmark_pair output.
// Verified against tools/local-c500-runner.py: candidate.measurementEvidence
// owns pairing.method='interleaved-abba'; the reference has its own settlements,
// not a second pairing envelope. These are fixtures, not measured GPU evidence.
const pairedOracleSource = 'def run(inputs): return inputs["x"]\nreference = run\n';
const pairedOracleDigest = semanticSourceDigest(pairedOracleSource);
const pairedCandidateDigest = semanticSourceDigest('def run(inputs): return inputs["x"] + 0\n');
const pairedSpec = { schemaVersion: 'operator-studio.test-spec/v1',
  correctness: { requestedCases: 4, requiredCategories: ['representative'] },
  benchmark: { requiredProfiles: ['primary', 'small'], primaryProfile: 'primary',
    warmup: 50, repeats: 200, settleTolerance: 0.02, maxSettlements: 8 } };
const pairedMission = { ...mission, operator: 'affine', metric: 'latency p50', hardware: ['fixture'],
  testMatrix: { environments: ['fixture'], correctnessCases: 4, testSpec: pairedSpec },
  baseline: { oracleRunPy: pairedOracleSource } };
pairedMission.semanticSnapshot = freezeSemanticSnapshot(createSemanticSnapshot({
  mission: pairedMission, snapshot: { snapshotId: 'SEM_iteration-paired-cpu', missionId: mission.id },
}), { now: '2026-10-15T00:00:00Z' });
const pairedSemanticBinding = createSemanticTaskBinding(pairedMission.semanticSnapshot, {
  testSpec: pairedSpec, oracleDigest: pairedOracleDigest, baselineDigest: pairedOracleDigest,
});
assert.equal(pairedSemanticBinding.testSpecDigest, semanticTestSpecDigest(pairedSpec));
const pairedPackage = { admissionId: 'paired-cpu-admission', workspaceId: mission.id,
  packageDigest: semanticSourceDigest('paired-cpu-package'), environmentDigest: semanticSourceDigest('paired-cpu-environment'),
  acceptanceDigest: semanticSourceDigest('paired-cpu-acceptance') };
const pairedSettlement = value => ({ p50Us: value, p95Us: value * 1.1, minUs: value * 0.9, maxUs: value * 1.3,
  samples: 200, warmup: 50, timing: { kind: 'maca-torch-event', samplesUnit: 'count', warmupUnit: 'count' } });
const pairedEvidence = value => ({ schemaVersion: 'operator-studio.measurement-evidence/v1',
  method: 'consecutive-settlement-p50', tolerance: 0.02, maxSettlements: 8,
  settlements: [pairedSettlement(value), pairedSettlement(value)], scoredSettlement: 2,
  withinRunAgreement: true, crossRunComparability: 'unknown' });
const pairedMeasurements = () => measurements(5).map(row => ({
  ...row, samples: 200, warmup: 50, p50Us: 5, settlements: 2, comparisonUsable: true,
  referenceP50Us: 15, referenceValue: 15, speedup: 3,
  referenceMeasurement: { ...pairedSettlement(15), settled: true, settlements: 2, measurementEvidence: pairedEvidence(15) },
  measurementEvidence: { ...pairedEvidence(5), pairing: {
    method: 'interleaved-abba', tolerance: 0.02, maxSettlementsPerSide: 8,
    sequence: [{ ordinal: 1, side: 'reference', settlement: 1, p50Us: 15 },
      { ordinal: 2, side: 'candidate', settlement: 1, p50Us: 5 },
      { ordinal: 3, side: 'candidate', settlement: 2, p50Us: 5 },
      { ordinal: 4, side: 'reference', settlement: 2, p50Us: 15 }],
    blocks: [{ settlements: [1, 2], referenceRelativeDrift: 0, candidateRelativeDrift: 0,
      forwardSpeedup: 3, reverseSpeedup: 3, speedupRelativeDrift: 0, comparisonUsable: true }],
    withinPairAgreement: true, failureReason: null,
  } },
}));
const pairedRecords = () => {
  const facts = JSON.parse(JSON.stringify(records));
  const missionFact = facts.find(item => item.kind === 'mission').data;
  Object.assign(missionFact, structuredClone(pairedMission));
  const test = facts.find(item => item.id === candidate.runId).data;
  const reference = facts.find(item => item.id === baseline.runId).data;
  for (const entry of [reference, test]) {
    entry.executionPackage = structuredClone(pairedPackage);
    entry.result.executionPackage = structuredClone(pairedPackage);
    entry.matrix = structuredClone(pairedMission.testMatrix);
  }
  test.candidate.digest = pairedCandidateDigest;
  test.remoteTaskId = 'paired-cpu-task';
  test.candidate.sourceObservation = {
    binding: { candidateDigest: pairedCandidateDigest, sourceRunId: test.candidate.sourceRunId },
    files: [{ path: 'run.py', sourceDigest: pairedCandidateDigest }],
  };
  test.evidenceDecision.binding.candidateDigest = pairedCandidateDigest;
  test.semanticBinding = structuredClone(pairedSemanticBinding);
  test.result.semanticBinding = structuredClone(pairedSemanticBinding);
  test.result.measurementBinding = { candidateSourceDigest: pairedCandidateDigest, oracleDigest: pairedOracleDigest,
    binding: { missionId: mission.id, runId: test.runId, taskId: 'paired-cpu-task', candidateId: test.candidate.id,
      candidateDigest: pairedCandidateDigest, sourceRunId: test.candidate.sourceRunId,
      semanticDigest: pairedSemanticBinding.semanticDigest } };
  test.result.benchmark = pairedMeasurements();
  return { facts, test, reference, mission: missionFact };
};
const pairedProfile = facts => build(facts).performance.find(item => item.runId === candidate.runId)
  .profiles.find(item => item.profile === 'primary');
const validPair = pairedRecords();
const qualifiedPair = pairedProfile(validPair.facts);
assert.equal(qualifiedPair.comparable, true);
assert.equal(qualifiedPair.speedup, 3, 'paired reference 15 / candidate 5 replaces historical baseline 10 / candidate 5');
assert.equal(qualifiedPair.baselineValue, 10, 'raw historical baseline is retained without becoming the paired denominator');
assert.equal(qualifiedPair.comparisonBasis, 'paired_frozen_reference');
// A source SHA identifies run.py, while candidate.digest identifies its patch.
// The trusted host observation ties those two distinct identities together.
const distinctPatchIdentity = pairedRecords();
const otherPatchDigest = semanticSourceDigest('a patch identity distinct from its run.py source');
distinctPatchIdentity.test.candidate.digest = otherPatchDigest;
distinctPatchIdentity.test.evidenceDecision.binding.candidateDigest = otherPatchDigest;
distinctPatchIdentity.test.result.measurementBinding.binding.candidateDigest = otherPatchDigest;
distinctPatchIdentity.test.candidate.sourceObservation.binding.candidateDigest = otherPatchDigest;
assert.notEqual(distinctPatchIdentity.test.result.measurementBinding.candidateSourceDigest, otherPatchDigest);
assert.equal(pairedProfile(distinctPatchIdentity.facts).speedup, 3, 'bound source identity need not equal the candidate patch digest');
const changedHistoricalLatency = pairedRecords();
changedHistoricalLatency.reference.result.benchmark.forEach(row => { row.value = 100; });
assert.equal(pairedProfile(changedHistoricalLatency.facts).speedup, 3, 'another positive old baseline latency cannot change the paired speedup');
assert.equal(pairedProfile(changedHistoricalLatency.facts).baselineValue, 100);
const missionSpecFallback = pairedRecords();
delete missionSpecFallback.test.matrix.testSpec;
assert.equal(pairedProfile(missionSpecFallback.facts).speedup, 3, 'the Mission owns the testSpec when no run-local copy is present');

const pairedRejections = [
  ['unusable pair', ({ test }) => { test.result.benchmark[0].comparisonUsable = false; }],
  ['missing pair agreement', ({ test }) => { delete test.result.benchmark[0].measurementEvidence.pairing.withinPairAgreement; }],
  ['failed pair agreement', ({ test }) => { test.result.benchmark[0].measurementEvidence.pairing.withinPairAgreement = false; }],
  ['missing reference measurement', ({ test }) => { delete test.result.benchmark[0].referenceMeasurement; }],
  ['unsettled reference measurement', ({ test }) => { test.result.benchmark[0].referenceMeasurement.settled = false; }],
  ['unknown reference settlement', ({ test }) => { delete test.result.benchmark[0].referenceMeasurement.settled; }],
  ['missing measurement binding', ({ test }) => { delete test.result.measurementBinding; }],
  ['missing measurement run binding', ({ test }) => { delete test.result.measurementBinding.binding; }],
  ['missing bound run identity', ({ test }) => { delete test.result.measurementBinding.binding.runId; }],
  ['foreign bound run identity', ({ test }) => { test.result.measurementBinding.binding.runId = baseline.runId; }],
  ['missing bound candidate digest', ({ test }) => { delete test.result.measurementBinding.binding.candidateDigest; }],
  ['foreign bound candidate digest', ({ test }) => { test.result.measurementBinding.binding.candidateDigest = semanticSourceDigest('foreign candidate patch'); }],
  ['missing bound source run identity', ({ test }) => { delete test.result.measurementBinding.binding.sourceRunId; }],
  ['foreign bound source run identity', ({ test }) => { test.result.measurementBinding.binding.sourceRunId = 'foreign-generation-run'; }],
  ['missing bound task identity', ({ test }) => { delete test.result.measurementBinding.binding.taskId; }],
  ['foreign bound task identity', ({ test }) => { test.result.measurementBinding.binding.taskId = 'foreign-backend-task'; }],
  ['missing candidate source digest', ({ test }) => { delete test.result.measurementBinding.candidateSourceDigest; }],
  ['invalid candidate source digest', ({ test }) => { test.result.measurementBinding.candidateSourceDigest = 'not-a-sha256-source'; }],
  ['foreign valid candidate source digest', ({ test }) => { test.result.measurementBinding.candidateSourceDigest = semanticSourceDigest('foreign run.py source'); }],
  ['missing bound semantic identity', ({ test }) => { delete test.result.measurementBinding.binding.semanticDigest; }],
  ['foreign bound semantic identity', ({ test }) => { test.result.measurementBinding.binding.semanticDigest = semanticSourceDigest('foreign semantic'); }],
  ['missing semantic task binding', ({ test }) => { delete test.semanticBinding; }],
  ['foreign semantic task identity', ({ test }) => { test.semanticBinding.semanticDigest = semanticSourceDigest('foreign semantic'); }],
  ['missing measured oracle digest', ({ test }) => { delete test.result.measurementBinding.oracleDigest; }],
  ['foreign measured oracle digest', ({ test }) => { test.result.measurementBinding.oracleDigest = semanticSourceDigest('foreign oracle'); }],
  ['foreign semantic oracle digest', ({ test }) => { test.semanticBinding.oracleDigest = semanticSourceDigest('foreign oracle'); }],
  ['foreign semantic baseline digest', ({ test }) => { test.semanticBinding.baselineDigest = semanticSourceDigest('foreign baseline'); }],
  ['self-consistent foreign reference', ({ test }) => {
    const foreign = semanticSourceDigest('self-consistent foreign reference');
    test.result.measurementBinding.oracleDigest = foreign;
    test.semanticBinding.oracleDigest = foreign; test.semanticBinding.baselineDigest = foreign;
  }],
  ['missing frozen snapshot', ({ mission }) => { delete mission.semanticSnapshot; }],
  ['foreign frozen oracle', ({ mission }) => { mission.semanticSnapshot.correctnessContract.oracleDigest = semanticSourceDigest('foreign frozen oracle'); }],
  ['foreign frozen baseline', ({ mission }) => { mission.semanticSnapshot.benchmarkContract.baselineDigest = semanticSourceDigest('foreign frozen baseline'); }],
  ['foreign testSpec digest', ({ test }) => { test.semanticBinding.testSpecDigest = semanticSourceDigest('foreign testSpec'); }],
  ['frozen testSpec drift with unchanged declared digest', ({ mission }) => { mission.semanticSnapshot.testSpec.correctness.requestedCases = 3; }],
  ['run-local testSpec drift', ({ test }) => { test.matrix.testSpec.correctness.requestedCases = 3; }],
  ['Mission testSpec fallback drift', ({ test, mission }) => {
    delete test.matrix.testSpec; mission.testMatrix.testSpec.correctness.requestedCases = 3;
  }],
  ['actual package digest drift', ({ test }) => { test.result.executionPackage.packageDigest = semanticSourceDigest('foreign prepared package'); }],
  ['actual workspace identity drift', ({ test }) => { test.result.executionPackage.workspaceId = 'foreign-workspace'; }],
  ['actual environment drift', ({ test }) => { test.result.executionPackage.environmentDigest = semanticSourceDigest('foreign environment'); }],
  ['actual acceptance drift', ({ test }) => { test.result.executionPackage.acceptanceDigest = semanticSourceDigest('foreign acceptance'); }],
  ['foreign comparison environment', ({ test }) => {
    test.executionPackage.environmentDigest = semanticSourceDigest('another bound environment');
    test.result.executionPackage.environmentDigest = test.executionPackage.environmentDigest;
  }],
  ['foreign comparison acceptance', ({ test }) => {
    test.executionPackage.acceptanceDigest = semanticSourceDigest('another bound acceptance');
    test.result.executionPackage.acceptanceDigest = test.executionPackage.acceptanceDigest;
  }],
  ['incomplete historical baseline', ({ reference }) => { reference.status = 'failed'; }],
  ['missing historical baseline profile', ({ reference }) => { reference.result.benchmark.shift(); }],
  ['incomplete historical correctness', ({ reference }) => { reference.result.benchmark[0].correctness.coverage.executedCases = 1; }],
  ['nonpositive historical latency', ({ reference }) => { reference.result.benchmark[0].value = 0; }],
];
for (const [name, mutate] of pairedRejections) {
  const fixture = pairedRecords();
  mutate(fixture);
  const rejected = pairedProfile(fixture.facts);
  assert.equal(rejected.speedup, null, name);
  assert.equal(rejected.comparable, false, name);
}
assert.deepEqual(pairedProfile(pairedRecords().facts), qualifiedPair, 'paired evaluation does not mutate or retain fixture state');

console.log('[iteration-evaluation] frozen baseline/recovery, correctness/receipt/metric negative cases, distinct metrics, unknown usage, deduplication and pinned reconstructible export passed');


// Public evaluation compares candidate records; recorded baseline rows are retained
// as references. The extra matrix context is preventive completeness here, not a
// second publicly reachable baseline-null verdict. No old fixture values change.
{
  const { evaluateAcceptGate, buildBaselineEvidence } = await import('../client-runtime/accept-gate.mjs');
  const fixture=pairedRecords(), {test, reference, mission}=fixture;
  test.matrix.settleTolerance=.015625;reference.matrix.settleTolerance=.015625;
  test.result.measurementBinding.candidateSourceDigest=pairedOracleDigest;
  test.result.measurementBinding.benchmarkEntrypoints={candidate:'run',reference:'run',sharedInputs:true};
  test.candidate.sourceObservation.files[0].sourceDigest=pairedOracleDigest;
  test.result.benchmark=test.result.benchmark.map(row=>{
    const evidence=value=>({...pairedEvidence(value),tolerance:.015625});
    return {...row,value:65,p50Us:65,p95:71.5,min:58.5,max:84.5,referenceValue:64,referenceP50Us:64,speedup:64/65,
      referenceMeasurement:{...pairedSettlement(64),settled:true,settlements:2,measurementEvidence:evidence(64)},
      measurementEvidence:{...evidence(65),pairing:{method:'interleaved-abba',windowing:'rolling-consecutive-pairs',tolerance:.015625,maxSettlementsPerSide:8,
        sequence:[{ordinal:1,side:'reference',settlement:1,p50Us:64},{ordinal:2,side:'candidate',settlement:1,p50Us:65},
          {ordinal:3,side:'candidate',settlement:2,p50Us:65},{ordinal:4,side:'reference',settlement:2,p50Us:64}],
        blocks:[{settlements:[1,2],referenceRelativeDrift:0,candidateRelativeDrift:0,forwardSpeedup:64/65,reverseSpeedup:64/65,speedupRelativeDrift:0,comparisonUsable:true}],
        withinPairAgreement:true,failureReason:null}}};
  });
  const gateState={activeMissionId:mission.id,missions:[mission],testMatrix:test.matrix,benchmark:test,
    candidateEvaluations:[{...test.candidate,patchDigest:test.candidate.digest}],baseline:{status:'complete',evidence:{...reference,measurements:reference.result.benchmark}},currentBest:{}};
  const candidateGate=evaluateAcceptGate(gateState,test.result);
  test.evidenceDecision=candidateGate.decision;
  const baselineView={...gateState,benchmark:{...test,purpose:'baseline'}};
  assert.equal(buildBaselineEvidence(baselineView,test.result).comparisonUsable,true);
  assert.ok(evaluateAcceptGate(baselineView,test.result).decision.benchmark.comparisons.every(item=>item.usable));
  const baselineBefore=structuredClone(reference.result.benchmark), snapshot=structuredClone(fixture.facts);
  const evaluated=build(fixture.facts), evaluatedProfile=evaluated.performance.find(item=>item.runId===test.runId).profiles[0];
  assert.deepEqual(evaluatedProfile.comparison,candidateGate.decision.benchmark.comparisons[0]);
  assert.equal(evaluatedProfile.comparable,true);
  assert.equal(evaluatedProfile.speedup,64/65);
  assert.deepEqual(evaluated.references.measuredBaselines.find(item=>item.runId===reference.runId).profiles,baselineBefore);
  assert.deepEqual(fixture.facts,snapshot,'public evaluation cannot rewrite submitted matrices or measured baselines');
}
console.log('[iteration-evaluation] public candidate comparison retains nondefault submitted tolerance and recorded baseline facts consistently with Gate');
