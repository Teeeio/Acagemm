// CPU regression: reference identity, pre-queue rejection and truthful feedback.
// Queue and source-reader ports are doubles; no provider or hardware runs.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import path from 'node:path';
import os from 'node:os';
import { createSemanticSnapshot, freezeSemanticSnapshot, createSemanticTaskBinding, semanticSnapshotDigest } from '../client-runtime/semantic-snapshot.mjs';
import { buildBaselineEvidence, evaluateAcceptGate } from '../client-runtime/accept-gate.mjs';
import { applyOperatorTestSnapshot } from '../client-runtime/operator-test-evidence.mjs';
import { completeCorrectness } from '../client-runtime/correctness-coverage.mjs';
import { createBenchmarkCommands } from '../client-runtime/application/benchmark-command.mjs';
import { createMissionProjectState } from '../client-runtime/mission-project-state.mjs';
import { buildCandidateGenerationPrompt } from '../client-runtime/candidate-generation/index.mjs';

const reference = 'def run(x): return x\n';
const digest = `sha256:${createHash('sha256').update(reference).digest('hex')}`;
const matrix = { environments: ['CPU'], correctnessCases: 24, stages: ['correctness', 'benchmark'],
  testSpec: { schemaVersion: 'operator-studio.test-spec/v1', correctness: { requestedCases: 24, requiredCategories: ['minimal'] },
    benchmark: { requiredProfiles: ['primary'], primaryProfile: 'primary' } } };
const mission = { id: 'reference-test', title: 'identity', goal: 'reduce latency', hardware: ['CPU'], metric: 'latency p50',
  testMatrix: matrix, baseline: { oracleRunPy: reference } };
const frozen = freezeSemanticSnapshot(createSemanticSnapshot({ mission }));
assert.equal(frozen.correctnessContract.oracleDigest, digest);
assert.equal(frozen.benchmarkContract.baselineDigest, digest);
assert.throws(() => createSemanticTaskBinding(frozen, { testSpec: matrix.testSpec }), { code: 'SEMANTIC_SNAPSHOT_MISMATCH' });
assert.throws(() => createSemanticTaskBinding(frozen, { testSpec: matrix.testSpec, oracleDigest: digest, baselineDigest: 'sha256:drift' }), { code: 'SEMANTIC_SNAPSHOT_MISMATCH' });
const binding = createSemanticTaskBinding(frozen, { testSpec: matrix.testSpec, oracleDigest: digest, baselineDigest: digest });
const old = freezeSemanticSnapshot(createSemanticSnapshot({ mission: { ...mission, baseline: undefined } }));
const reloaded = createSemanticSnapshot({ mission, snapshot: old });
assert.equal(reloaded.digest, old.digest, 'later reference import cannot backfill a frozen snapshot');
assert.equal(semanticSnapshotDigest(reloaded), old.digest);
assert.equal(reloaded.correctnessContract.oracleDigest, undefined);
assert.equal(reloaded.benchmarkContract.baselineDigest, undefined);

const gateState = { activeMissionId: mission.id, missions: [{ ...mission, semanticSnapshot: frozen }], testMatrix: matrix,
  baseline: { required: false }, benchmark: { purpose: 'candidate', matrix, semanticBinding: binding }, currentBest: {} };
const result = { semanticBinding: binding,
  benchmark: [{ environment: 'CPU', profile: 'primary', metric: 'latency p50', value: 8, unit: 'us', correctness: completeCorrectness(24) }],
  tracer: { format: 'operator-trace/v1', events: [{ name: 'kernel' }] },
  profiler: { format: 'operator-profile/v1', metrics: { kernelDurationUs: 8 } }, environment: { liveHardware: false } };
const semanticRule = outcome => outcome.rules.find(rule => rule.id === 'semantic.snapshot_binding');
assert.equal(semanticRule(evaluateAcceptGate(gateState, result)).passed, true);
assert.ok(semanticRule(evaluateAcceptGate(gateState, result)).actual.includes(digest));
for (const field of ['oracleDigest', 'baselineDigest']) {
  const drift = { ...binding, [field]: 'sha256:drift' };
  assert.equal(semanticRule(evaluateAcceptGate({ ...gateState, benchmark: { ...gateState.benchmark, semanticBinding: drift } },
    { ...result, semanticBinding: drift })).passed, false, `${field}: agreeing state/result cannot override the frozen reference`);
}

let submitted = 0, recorded = 0;
const command = prepareExecutionPackage => createBenchmarkCommands({
  createSemanticTaskBinding, baselineMatchesMatrix: () => true, hashKey: value => value,
  isFixedOperatorMission: () => false, localC500Config: { executionMode: 'cpu' },
  readMissionRunPy: async () => ({ content: '# independent candidate\n' }), prepareExecutionPackage,
  operatorTestQueue: { submit: async request => { submitted++; return { taskId: 'queue-test', submittedAt: '2026-10-09T00:00:00Z' }; } },
})['start-benchmark'];
const submissionState = { ...gateState, appliedCandidateId: 'candidate', candidateEvaluations: [{ id: 'candidate', patchDigest: 'sha256:patch' }],
  baseline: { oracleRunPy: reference, status: 'complete', evidence: { runId: 'baseline' } } };
const prepare = (state, adapter) => command(adapter).prepare({ state, body: {}, intent: { runId: 'run-test' },
  recordIntent: async () => { recorded++; }, runEffect: action => action() });
for (const changed of ['', reference + '# drift\n']) {
  await assert.rejects(prepare({ ...submissionState, baseline: { ...submissionState.baseline, oracleRunPy: changed } }), { code: 'SEMANTIC_SNAPSHOT_MISMATCH' });
}
await assert.rejects(prepare(submissionState, async () => ({ oracleRunPy: reference + '# adapter drift\n' })), { code: 'SEMANTIC_REFERENCE_SOURCE_CHANGED' });
await assert.rejects(prepare(submissionState, async () => ({ semanticBinding: { ...binding, oracleDigest: 'sha256:drift' } })), { code: 'SEMANTIC_SNAPSHOT_MISMATCH' });
assert.equal(submitted, 0); assert.equal(recorded, 0, 'no rejected source can create a submission intent');
const submittedResult = await prepare(submissionState);
assert.equal(submittedResult.payload.semanticBinding.oracleDigest, digest);
assert.equal(submitted, 1);

const project = createMissionProjectState({ rootDir: path.join(os.tmpdir(), 'reference-feedback-domain'), workspaceDir: path.join(os.tmpdir(), 'reference-feedback-domain/workspaces'),
  workspaceDirForMission: id => path.join(os.tmpdir(), 'reference-feedback-domain/workspaces', id),
  missionSourceDirFor: id => path.join(os.tmpdir(), 'reference-feedback-domain/sources', id) });
const state = { missions: [], projects: [], runtimeEvents: [], auditEvents: [], iterationStats: {} };
project.createMission(state, { title: 'feedback', goal: 'reduce latency', hardware: ['CPU'], metric: 'latency p50', testMatrix: matrix });
state.agent = { runId: 'generation', missionId: state.activeMissionId, roundId: 'round-1', status: 'completed', resourceRelease: { confirmed: true } };
state.candidateEvaluations = [{ id: 'candidate', patchDigest: 'sha256:patch', sourceRunId: 'generation' }];
state.appliedCandidateId = 'candidate';
state.baseline = { evidence: { runId: 'baseline', measurements: [{ environment: 'CPU', profile: 'primary', metric: 'latency p50', value: 100, unit: 'us' }] } };
state.benchmark = { status: 'complete', runId: 'candidate-test', testTaskId: 'candidate-task', purpose: 'candidate',
  candidate: { id: 'candidate', digest: 'sha256:patch' }, comparisonBaseline: { runId: 'baseline' }, resourceRelease: { confirmed: true },
  result: { benchmark: [{ environment: 'CPU', profile: 'primary', metric: 'latency p50', value: 110, unit: 'us', p95: 120, samples: 200, warmup: 50, settled: true, referenceValue: 110, speedup: 1 }] } };
const archive = source => { const copy = structuredClone(source); project.resetMissionRunState(copy, 'next'); return copy.iterationStats.roundFacts; };
const facts = archive(state);
assert.equal(facts.benchmark.profiles[0].baselineValue, 100, 'use the bound independent baseline, not runner self-comparison');
assert.equal(facts.benchmark.profiles[0].baselineOverCandidateRatio, 100 / 110);
assert.equal(facts.benchmark.profiles[0].value, 110);
for (const change of [copy => { copy.baseline.evidence.runId = 'foreign'; }, copy => { delete copy.benchmark.result.benchmark[0].unit; }]) {
  const copy = structuredClone(state); change(copy);
  assert.equal(archive(copy).benchmark.profiles[0].baselineValue, null);
  assert.equal(archive(copy).benchmark.profiles[0].baselineOverCandidateRatio, null);
}
for (const value of [0, -1, NaN, Infinity, '110']) {
  const copy = structuredClone(state); copy.benchmark.result.benchmark[0].value = value;
  assert.equal(archive(copy).benchmark.profiles[0].value, null);
  assert.equal(archive(copy).benchmark.profiles[0].baselineOverCandidateRatio, null);
}
const failed = structuredClone(state); failed.benchmark.status = 'failed';
assert.deepEqual(archive(failed).benchmark.profiles, [], 'failed runs cannot expose stale successful measurements');
const replay = structuredClone(state); replay.iterationStats.roundFacts = { ...facts, benchmark: undefined };
assert.equal(archive(replay).benchmark, undefined, 'frozen legacy facts are never backfilled');
const prompt = buildCandidateGenerationPrompt({ mission: { ...mission, iterationContext: facts }, goal: mission.goal, workspace: 'workspace' });
assert.ok(prompt.includes('"baselineValue": 100') && prompt.includes('"value": 110'));
assert.ok(prompt.includes('Missing values are unknown') && prompt.includes('global performance ceiling'));
console.log('[reference-feedback] prospective reference hashes, legacy preservation, pre-queue drift rejection, frozen Gate comparison and truthful feedback passed');

for (const mutate of [
  row => { row.comparisonUsable = false; },
  row => { row.comparisonUsable = true; row.measurementEvidence = { pairing: { method: 'interleaved-abba', withinPairAgreement: false } }; },
  row => { row.comparisonUsable = true; row.measurementEvidence = { pairing: { method: 'interleaved-abba' } }; },
]) {
  const copy = structuredClone(state); mutate(copy.benchmark.result.benchmark[0]);
  const observed = archive(copy).benchmark.profiles[0];
  assert.equal(observed.value, 110, 'retain the original raw observation');
  assert.equal(observed.baselineValue, 100, 'retain the labelled historical baseline');
  assert.equal(observed.comparisonUsable, copy.benchmark.result.benchmark[0].comparisonUsable);
  assert.equal(observed.baselineOverCandidateRatio, null, 'an unqualified observation cannot become Agent gain feedback');
}

const { spawnSync: feedbackPython } = await import('node:child_process');
const { fileURLToPath: feedbackPath } = await import('node:url');
const feedbackProducer = feedbackPython(process.env.OPERATOR_GPU_PYTHON || process.env.PYTHON || 'python', ['-I', '-B', '-c', `
import importlib.util,json,sys
spec=importlib.util.spec_from_file_location('feedback_pair_fixture',sys.argv[1]);base=importlib.util.module_from_spec(spec);spec.loader.exec_module(base)
rows=[]
for candidate_values in ([110.,110.],[199.,201.]):
 candidate=object();reference=object();values={candidate:iter(candidate_values),reference:iter([200.,200.])}
 def sample(module,torch,inputs,warmup,repeats,**opts):
  value=next(values[module]);stats={'p50Us':value,'p95Us':value,'minUs':value,'maxUs':value,'samples':repeats,'warmup':warmup}
  stats,settled,count=base._settle_measurements(lambda:stats,opts['settle_tolerance'],opts['max_settlements'])
  return {**stats,'settled':settled,'settlements':count}
 base._benchmark_one=sample
 rows.append(base._benchmark_inputs(candidate,None,[{'name':'primary','inputs':None}],50,200,reference,max_settlements=8)[0])
print(json.dumps(rows))
`, feedbackPath(new URL('../tools/local-c500-runner.py', import.meta.url))], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
assert.equal(feedbackProducer.status, 0, feedbackProducer.stderr || feedbackProducer.error?.message);
const feedbackProducerRows = JSON.parse(feedbackProducer.stdout);

const pairedFeedback = structuredClone(state);
const feedbackMission = pairedFeedback.missions.find(item => item.id === pairedFeedback.activeMissionId);
feedbackMission.baseline = { oracleRunPy: reference };
feedbackMission.semanticSnapshot = freezeSemanticSnapshot(createSemanticSnapshot({ mission: feedbackMission }));
const feedbackBinding = createSemanticTaskBinding(feedbackMission.semanticSnapshot, { testSpec: feedbackMission.semanticSnapshot.testSpec,
  oracleDigest: digest, baselineDigest: digest });
const feedbackPackage = { packageDigest: 'sha256:' + 'f'.repeat(64), workspaceId: pairedFeedback.activeMissionId, environmentDigest: 'sha256:' + 'e'.repeat(64), acceptanceDigest: 'sha256:' + 'a'.repeat(64) };
pairedFeedback.benchmark.matrix = structuredClone(feedbackMission.testMatrix);
pairedFeedback.benchmark.remoteTaskId = 'candidate-backend-task';
pairedFeedback.benchmark.semanticBinding = feedbackBinding;
pairedFeedback.benchmark.executionPackage = feedbackPackage;
pairedFeedback.benchmark.result.executionPackage = structuredClone(feedbackPackage);
pairedFeedback.benchmark.result.measurementBinding = { oracleDigest: digest, candidateSourceDigest: 'f'.repeat(64),
  binding: { runId: pairedFeedback.benchmark.runId, semanticDigest: feedbackBinding.semanticDigest,
    candidateDigest: 'sha256:patch', sourceRunId: 'generation', taskId: 'candidate-backend-task' } };
Object.assign(pairedFeedback.benchmark.result.benchmark[0], structuredClone(feedbackProducerRows[0]), { value: 110 });
const pairedFacts = archive(pairedFeedback).benchmark.profiles[0];
assert.equal(pairedFacts.baselineValue, 100);
assert.equal(pairedFacts.value, 110);
assert.equal(pairedFacts.referenceValue, 200);
assert.equal(pairedFacts.comparisonBasis, 'paired_frozen_reference');
assert.equal(pairedFacts.baselineOverCandidateRatio, 200 / 110, 'Agent feedback uses the qualified current reference, not old baseline100us: ' + JSON.stringify(pairedFacts.comparison));

for (const mutate of [
 copy => { copy.benchmark.result.measurementBinding.binding.candidateDigest = 'foreign'; },
 copy => { copy.benchmark.result.measurementBinding.binding.taskId = 'foreign'; },
 copy => { copy.missions[0].semanticSnapshot.testSpec.correctness.requestedCases = 23; },
]) {
 const copy = structuredClone(pairedFeedback); mutate(copy);
 assert.equal(archive(copy).benchmark.profiles[0].baselineOverCandidateRatio, null, 'feedback must reject foreign candidates/tasks and frozen-spec drift');
}

assert.equal(pairedFacts.comparison.orderObservations.status, 'observed');
assert.equal(pairedFacts.referenceDirection.status, 'satisfied');
const scalarOnlyFeedback = structuredClone(pairedFeedback);
scalarOnlyFeedback.benchmark.result.benchmark[0].measurementEvidence = { pairing: { method: 'interleaved-abba', withinPairAgreement: true } };
scalarOnlyFeedback.benchmark.result.benchmark[0].referenceMeasurement = { settled: true, p50Us: 200 };
const scalarOnlyFacts = archive(scalarOnlyFeedback).benchmark.profiles[0];
assert.equal(scalarOnlyFacts.comparison.usable, true);
assert.equal(scalarOnlyFacts.comparison.candidateOverReference, .55);
assert.equal(scalarOnlyFacts.comparison.orderObservations.status, 'unknown');
assert.equal(scalarOnlyFacts.referenceDirection.status, 'unknown');
assert.equal(scalarOnlyFacts.baselineOverCandidateRatio, null);
assert.equal(scalarOnlyFacts.value, 110); assert.equal(scalarOnlyFacts.referenceValue, 200);
assert.equal(scalarOnlyFacts.ratioInterpretation, 'last_settlement_observation_only');
const crossedFeedback = structuredClone(pairedFeedback);
Object.assign(crossedFeedback.benchmark.result.benchmark[0], structuredClone(feedbackProducerRows[1]), { value: 201 });
const crossedFacts = archive(crossedFeedback).benchmark.profiles[0];
assert.equal(crossedFacts.comparison.orderObservations.status, 'observed');
assert.equal(crossedFacts.referenceDirection.status, 'unknown');
assert.equal(crossedFacts.comparison.candidateOverReference, 1.005);
assert.equal(crossedFacts.baselineOverCandidateRatio, null);
assert.equal(crossedFacts.value, 201); assert.equal(crossedFacts.referenceValue, 200);
assert.equal(crossedFacts.ratioInterpretation, 'last_settlement_observation_only');

// CPU-only producer witnesses: same-source baseline null admission must use its
// remaining original allowance instead of stopping at stable but biased A/A.
const nullProducer = feedbackPython(process.env.OPERATOR_GPU_PYTHON || process.env.PYTHON || 'python', ['-I', '-B', '-c', `
import importlib.util,inspect,json,sys
spec=importlib.util.spec_from_file_location('null_pair_fixture',sys.argv[1]);base=importlib.util.module_from_spec(spec);spec.loader.exec_module(base)
rows={}
for name,reference_values,candidate_values,required,cap in [
 ('recovery',[100.]*4,[104.,104.,100.,100.],True,8),
 ('persistent',[100.]*8,[104.]*8,True,8),
 ('candidate',[100.,100.],[50.,50.],False,8),
 ('ordinary_bias',[100.,100.],[104.,104.],False,8),
 ('one_pair',[100.],[100.],True,1),
]:
 candidate=object();reference=object();values={candidate:iter(candidate_values),reference:iter(reference_values)};calls=[]
 def sample(module,torch,inputs,warmup,repeats,**opts):
  calls.append('candidate' if module is candidate else 'reference')
  value=next(values[module]);stats={'p50Us':value,'p95Us':value,'minUs':value,'maxUs':value,'samples':repeats,'warmup':warmup}
  stats,settled,count=base._settle_measurements(lambda:stats,opts['settle_tolerance'],opts['max_settlements'])
  return {**stats,'settled':settled,'settlements':count}
 base._benchmark_one=sample
 # The old port has no policy argument. Its real early return is retained in
 # the pre-repair regression rather than replaced by a signature-error fixture.
 options={'require_null_comparison':required} if 'require_null_comparison' in inspect.signature(base._benchmark_inputs).parameters else {}
 row=base._benchmark_inputs(candidate,None,[{'name':'primary','inputs':None}],50,200,reference,max_settlements=cap,**options)[0]
 rows[name]={'row':row,'calls':calls}
print(json.dumps(rows))
`, feedbackPath(new URL('../tools/local-c500-runner.py', import.meta.url))], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
assert.equal(nullProducer.status, 0, nullProducer.stderr || nullProducer.error?.message);
const nullRows = JSON.parse(nullProducer.stdout);
assert.equal(nullRows.recovery.row.settlements, 4, 'stable biased A/A must continue inside its original eight-settlement allowance');
assert.deepEqual(nullRows.recovery.calls, ['reference','candidate','candidate','reference','reference','candidate','candidate','reference']);
assert.deepEqual(nullRows.recovery.row.measurementEvidence.pairing.blocks.map(row => row.comparisonUsable), [false,false,true]);
assert.equal(nullRows.recovery.row.p50Us, 100);
assert.equal(nullRows.recovery.row.measurementEvidence.scoredSettlement, 4);
assert.equal(nullRows.persistent.row.settlements, 8);
assert.equal(nullRows.persistent.calls.length, 16);
assert.equal(nullRows.persistent.row.comparisonUsable, false);
assert.equal(nullRows.persistent.row.speedup, null);
assert.equal(nullRows.candidate.row.settlements, 2);
assert.equal(nullRows.candidate.row.speedup, 2);
assert.equal(nullRows.ordinary_bias.row.settlements, 2);
assert.equal(nullRows.ordinary_bias.row.comparisonUsable, true);
assert.equal(nullRows.one_pair.row.comparisonUsable, false);
assert.equal(nullRows.one_pair.calls.length, 2);

const nullFeedback = row => {
  const copy = structuredClone(pairedFeedback), benchmark = copy.benchmark;
  benchmark.purpose = 'baseline'; benchmark.matrix.settleTolerance = .02; benchmark.matrix.maxSettlements = 8;
  benchmark.candidate = { id: 'baseline-pytorch-reference', digest };
  benchmark.result.measurementBinding = { oracleDigest: digest, candidateSourceDigest: digest,
    binding: { runId: benchmark.runId, semanticDigest: benchmark.semanticBinding.semanticDigest,
      candidateDigest: digest, sourceRunId: null, taskId: benchmark.remoteTaskId },
    benchmarkEntrypoints: { candidate: 'run', reference: 'run', sharedInputs: true } };
  benchmark.result.benchmark = [{ ...structuredClone(row), environment: 'CPU', metric: 'latency p50',
    value: row.p50Us, unit: 'us', correctness: completeCorrectness(24) }];
  benchmark.status = 'running';
  return copy;
};
const nullComparison = copy => buildBaselineEvidence(copy, copy.benchmark.result).comparisonUsable;
const recoveredNull = nullFeedback(nullRows.recovery.row);
assert.equal(nullComparison(recoveredNull), true, 'public reader must accept the first fully qualified new-policy window');
applyOperatorTestSnapshot(recoveredNull, { taskId: recoveredNull.benchmark.testTaskId, remoteTaskId: recoveredNull.benchmark.remoteTaskId,
  status: 'completed', resourceRelease: { confirmed: true }, result: recoveredNull.benchmark.result });
assert.equal(recoveredNull.baseline.status, 'complete');
assert.equal(recoveredNull.baseline.evidence.value, 100);
for (const row of [nullRows.persistent.row, nullRows.one_pair.row, nullRows.ordinary_bias.row]) {
  const copy = nullFeedback(row);
  assert.equal(nullComparison(copy), false, 'exhaustion, incomplete pairs and historical biased A/A stay rejected');
}
const forgedHistoricalMarker = nullFeedback(nullRows.ordinary_bias.row);
forgedHistoricalMarker.benchmark.result.benchmark[0].measurementEvidence.pairing.stoppingRule = 'baseline-null-consistent-first-window/v1';
assert.equal(nullComparison(forgedHistoricalMarker), false, 'a result marker cannot qualify an old biased A/A window');
for (const mutate of [
  copy => { copy.benchmark.purpose = 'candidate'; },
  copy => { copy.benchmark.result.measurementBinding.candidateSourceDigest = 'sha256:' + 'f'.repeat(64); },
  copy => { copy.benchmark.result.measurementBinding.benchmarkEntrypoints.reference = 'reference'; },
  copy => { copy.benchmark.result.measurementBinding.benchmarkEntrypoints.sharedInputs = false; },
  copy => { copy.benchmark.result.benchmark[0].measurementEvidence.pairing.stoppingRule = 'untrusted-rule'; },
  copy => { delete copy.benchmark.result.benchmark[0].measurementEvidence.pairing.stoppingRule; },
]) {
  const copy = nullFeedback(nullRows.recovery.row); mutate(copy);
  assert.equal(nullComparison(copy), false, 'new marker cannot bypass host role/source/entrypoint or original stopping evidence');
}
const continuedAfterQualified = nullFeedback(nullRows.recovery.row);
const continuedRow = continuedAfterQualified.benchmark.result.benchmark[0];
for (const evidence of [continuedRow.measurementEvidence, continuedRow.referenceMeasurement.measurementEvidence]) {
  for (const batch of evidence.settlements) Object.assign(batch, { p50Us: 100, p95Us: 100, minUs: 100, maxUs: 100 });
}
for (const batch of continuedRow.measurementEvidence.pairing.sequence) batch.p50Us = 100;
for (const block of continuedRow.measurementEvidence.pairing.blocks) Object.assign(block, {
  referenceRelativeDrift: 0, candidateRelativeDrift: 0, forwardSpeedup: 1, reverseSpeedup: 1,
  speedupRelativeDrift: 0, comparisonUsable: true });
// All sequence and block arithmetic now agrees. It is still inadmissible:
// the already-qualified [1,2] window cannot be skipped to score [3,4].
assert.equal(nullComparison(continuedAfterQualified), false);
assert.equal(evaluateAcceptGate(continuedAfterQualified, continuedAfterQualified.benchmark.result)
  .decision.benchmark.comparisons[0].orderObservations.reason, 'ordered_block_conflicting');
console.log('[reference-feedback] bounded same-source A/A continuation, host-bound stopping marker, exhaustion and unchanged historical/candidate rejection passed');
