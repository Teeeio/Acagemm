import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { benchmarkComparisonFor } from '../client-runtime/evidence-decision.mjs';
import { evaluateBusinessAcceptance, ACCEPTANCE_POLICY_SCHEMA } from '../client-runtime/business-acceptance.mjs';
import { buildBaselineEvidence, evaluateAcceptGate } from '../client-runtime/accept-gate.mjs';
import { normalizeMissionTestMatrix } from '../client-runtime/test-spec.mjs';
import { runAutomaticAdoption } from '../client-runtime/knowledge-state.mjs';
import { completeCorrectness } from '../client-runtime/correctness-coverage.mjs';
import { createSemanticSnapshot, freezeSemanticSnapshot, createSemanticTaskBinding, semanticTestSpecDigest } from '../client-runtime/semantic-snapshot.mjs';
import { createMissionDraft, missionFormFields } from '../tools/local-c500-tester/mission-form.mjs';
import { missionSpecificationFromForm } from '../tools/local-c500-tester/mission-spec.mjs';
import { deriveMissionConfiguration } from '../tools/local-c500-tester/mission-configuration.mjs';

const profiles = ['primary', 'boundary', 'small'];
const measurement = (profile, value) => ({ profile, environment: 'nvidia-gpu', unit: 'us', value, settled: true, correctness: completeCorrectness(4) });
const baselineMeasurements = profiles.map((p) => measurement(p, 100));
const measured = (ratios) => profiles.map((p, i) => measurement(p, 100 / ratios[i]));
const policy = (regression = 0, target = { mode: 'strict-improvement' }) => ({
  schemaVersion: ACCEPTANCE_POLICY_SCHEMA, protectedProfiles: [...profiles], maxRegressionFraction: regression, successTarget: target,
});
const matrix = (acceptancePolicy = policy()) => normalizeMissionTestMatrix({ environments: ['nvidia-gpu'], testSpec: {
  schemaVersion: 'operator-studio.test-spec/v1', generation: { deterministic: true, seed: 0 },
  correctness: { requestedCases: 4, requiredCategories: ['minimal'], atol: 0.001, rtol: 0.001 },
  benchmark: { requiredProfiles: [...profiles], primaryProfile: 'primary', warmup: 2, repeats: 3 }, acceptancePolicy,
} });
const source = { authority: 'upstream', repository: 'local-synthetic-source', commit: 'synthetic-base', path: 'oracle.py', expandedSingleFile: true };
const baseline = { required: true, status: 'complete', kind: 'pytorch_reference', source,
  evidence: { kind: 'pytorch_reference', status: 'complete', environment: 'nvidia-gpu', value: 100, unit: 'us',
    shapeKey: JSON.stringify({ correctnessCases: 4 }), source, measurements: baselineMeasurements } };
const stateFor = (acceptancePolicy = policy()) => {
  const testMatrix = matrix(acceptancePolicy);
  const mission = { id: 'MIS_BUSINESS', title: 'Synthetic operator', goal: 'Optimize latency', hardware: ['nvidia-gpu'], metric: 'latency p50',
    testMatrix, operator: 'synthetic', baseline };
  mission.semanticSnapshot = freezeSemanticSnapshot(createSemanticSnapshot({ mission }));
  const boundBaseline = structuredClone(baseline);
  boundBaseline.evidence.testSpecDigest = semanticTestSpecDigest(testMatrix.testSpec);
  return { activeMissionId: mission.id, missions: [mission], appliedCandidateId: 'candidate-A', baseline: boundBaseline,
    testMatrix, currentBest: { candidateId: null, value: '--' }, benchmark: { matrix: testMatrix,
      semanticBinding: createSemanticTaskBinding(mission.semanticSnapshot, { testSpec: testMatrix.testSpec }),
      candidate: { id: 'candidate-A' } } };
};
const result = (ratios) => ({ benchmark: measured(ratios), tracer: { format: 'operator-trace/v1', events: [] },
  profiler: { format: 'operator-profile/v1', metrics: {} }, environment: { runtime: 'mock-runtime', liveHardware: false } });
const p0 = stateFor();
assert.deepEqual(p0.testMatrix.testSpec.acceptancePolicy, policy());
const rejected = evaluateAcceptGate(p0, result([1.477, 0.806, 0.650]));
assert.equal(rejected.businessAcceptance.correctUsable, true);
assert.equal(rejected.businessAcceptance.protectedProfilesPassed, false);
assert.equal(rejected.businessAcceptance.eligibleAsBest, false);
assert.equal(rejected.passed, false);
assert.equal(rejected.progress.retainable, false);
assert.ok(rejected.businessAcceptance.issues.includes('PROFILE_REGRESSION:small'));
assert.deepEqual(evaluateAcceptGate(JSON.parse(JSON.stringify(p0)), result([1.477, 0.806, 0.650])).businessAcceptance, rejected.businessAcceptance);
assert.equal(evaluateAcceptGate(stateFor(policy(0.55)), result([1.477, 0.806, 0.650])).passed, true);
const missing = result([1.477, 1.1, 1.1]); missing.benchmark.pop();
assert.equal(evaluateAcceptGate(p0, missing).businessAcceptance.correctUsable, false);
assert.equal(evaluateAcceptGate(p0, missing).passed, false);
const missingBaseline = stateFor(); missingBaseline.baseline.evidence.measurements.pop();
assert.equal(evaluateAcceptGate(missingBaseline, result([1.477, 1.1, 1.1])).passed, false);
assert.equal(evaluateAcceptGate(missingBaseline, result([1.477, 1.1, 1.1])).progress.retainable, false);
const mismatched = stateFor(); mismatched.baseline.evidence.measurements[1].environment = 'ascend-npu';
assert.equal(evaluateAcceptGate(mismatched, result([1.477, 1.1, 1.1])).passed, false);
const tie = evaluateAcceptGate(p0, result([1, 1, 1]));
assert.equal(tie.businessAcceptance.correctUsable, true); assert.equal(tie.businessAcceptance.targetReached, false);
assert.equal(tie.businessAcceptance.eligibleAsBest, false); assert.equal(tie.passed, false);
const belowTarget = evaluateAcceptGate(stateFor(policy(0, { mode: 'relative-improvement', value: 0.5 })), result([1.477, 1.1, 1.1]));
assert.equal(belowTarget.businessAcceptance.targetReached, false);
assert.equal(belowTarget.progress.retainable, true);
const priorBest = stateFor(policy(0, { mode: 'relative-improvement', value: 0.1 }));
priorBest.currentBest = { candidateId: 'candidate-prior', value: '60us', measurements: measured([1.8, 1.1, 1.1]) };
const worse = evaluateAcceptGate(priorBest, result([1.477, 1.1, 1.1]));
assert.equal(worse.businessAcceptance.targetReached, true); assert.equal(worse.businessAcceptance.eligibleAsBest, false);
assert.equal(worse.passed, false); assert.equal(worse.progress.retainable, false);
const changed = stateFor(); changed.benchmark.matrix = structuredClone(changed.testMatrix);
changed.benchmark.matrix.testSpec.acceptancePolicy.maxRegressionFraction = 0.55;
assert.notEqual(semanticTestSpecDigest(changed.benchmark.matrix.testSpec), changed.benchmark.semanticBinding.testSpecDigest);
assert.equal(evaluateAcceptGate(changed, result([1.477, 1.1, 1.1])).passed, false);
const frozenStillWins = stateFor(); frozenStillWins.missions[0].goal = 'latency <= 999us';
frozenStillWins.missions[0].objective = { targetLatencyUs: 999 };
assert.equal(evaluateAcceptGate(frozenStillWins, result([1, 1, 1])).businessAcceptance.targetReached, false);
const baselineState = stateFor();
const recorded = buildBaselineEvidence(baselineState, result([1, 1, 1]));
assert.deepEqual(recorded.measurements, baselineMeasurements);
assert.equal(recorded.testSpecDigest, semanticTestSpecDigest(baselineState.testMatrix.testSpec));
const staleBaseline = stateFor(); staleBaseline.baseline.evidence.testSpecDigest = 'sha256:different-shapes';
assert.equal(evaluateAcceptGate(staleBaseline, result([1.477, 1.1, 1.1])).passed, false);
assert.ok(evaluateAcceptGate(staleBaseline, result([1.477, 1.1, 1.1])).businessAcceptance.issues.includes('BASELINE_TEST_SPEC_MISMATCH'));
// Actual production adoption projection must retain the comparison provenance.
const adoptedState = stateFor();
adoptedState.agent = { runtimeKind: 'codex-cli', messages: [] };
adoptedState.auditEvents = []; adoptedState.runtimeEvents = [];
adoptedState.candidateEvaluations = [{ id: 'candidate-A', patchDigest: 'sha256:synthetic-A', version: 'A' }];
adoptedState.benchmark.candidate = { id: 'candidate-A', digest: 'sha256:synthetic-A' };
adoptedState.benchmark.runId = 'synthetic-run-A'; adoptedState.benchmark.testTaskId = 'synthetic-task-A';
adoptedState.benchmark.result = result([1.1, 1.1, 1.1]);
adoptedState.decisionReview = { status: 'idle', candidateId: 'candidate-A', gate: evaluateAcceptGate(adoptedState, adoptedState.benchmark.result) };
assert.equal(adoptedState.decisionReview.gate.passed, true);
runAutomaticAdoption(adoptedState);
assert.equal(adoptedState.currentBest.candidateId, 'candidate-A');
assert.equal(adoptedState.currentBest.measurements[0].environment, 'nvidia-gpu');
assert.equal(adoptedState.currentBest.measurements[0].settled, true);
const afterRealAdoption = evaluateBusinessAcceptance({ testSpec: adoptedState.testMatrix.testSpec,
  testSpecDigest: semanticTestSpecDigest(adoptedState.testMatrix.testSpec), measurements: measured([1.2, 1.2, 1.2]),
  baselineEvidence: adoptedState.baseline.evidence, baselineReady: true, currentBest: adoptedState.currentBest });
assert.equal(afterRealAdoption.eligibleAsBest, true);
adoptedState.appliedCandidateId = 'candidate-B';
adoptedState.candidateEvaluations.push({ id: 'candidate-B', patchDigest: 'sha256:synthetic-B', version: 'B' });
adoptedState.benchmark.candidate = { id: 'candidate-B', digest: 'sha256:synthetic-B' };
adoptedState.benchmark.runId = 'synthetic-run-B'; adoptedState.benchmark.testTaskId = 'synthetic-task-B';
assert.equal(evaluateAcceptGate(adoptedState, result([1.2, 1.2, 1.2])).businessAcceptance.eligibleAsBest, true);
assert.equal(evaluateAcceptGate(adoptedState, result([1.05, 1.05, 1.05])).businessAcceptance.eligibleAsBest, false);
const legacyMatrix = matrix(null); assert.equal('acceptancePolicy' in legacyMatrix.testSpec, false);
assert.equal(evaluateBusinessAcceptance({ testSpec: legacyMatrix.testSpec }).enabled, false);
assert.throws(() => matrix({ ...policy(), protectedProfiles: ['unknown'] }), { code: 'ACCEPTANCE_POLICY_INVALID' });
const draft = { ...createMissionDraft(), sourceMode: 'existing', repository: 'F:/synthetic/operator', operator: 'affine',
  goal: 'latency relative improvement 20%', language: 'pytorch-python', target: 'nvidia-gpu', execution: 'save', baselineFile: 'oracle.py',
  semanticInputs: 'x:float32[N]@contiguous', semanticOutputs: 'y:float32[N]@contiguous',
  semanticMath: 'y = x', semanticConstraints: 'preserve dtype', semanticBoundaries: 'N=0 returns empty', seed: '0',
  requestedCases: '4', requiredCategories: 'minimal', atol: '0.001', rtol: '0.001',
  requiredProfiles: profiles.join(','), primaryProfile: 'primary', warmup: '2', repeats: '3', settleTolerance: '0.02', maxSettlements: '4' };
const created = missionSpecificationFromForm(draft);
assert.equal(created.testMatrix.testSpec.acceptancePolicy.successTarget.mode, 'relative-improvement');
assert.equal(created.testMatrix.testSpec.acceptancePolicy.successTarget.value, 0.2);
assert.deepEqual(created.testMatrix.testSpec.acceptancePolicy.protectedProfiles, profiles);
assert.deepEqual(missionSpecificationFromForm(JSON.parse(JSON.stringify(draft))).testMatrix.testSpec, created.testMatrix.testSpec);
const preview = deriveMissionConfiguration(draft, 0, { rows: 100 }, 'review');
assert.ok(preview.rows.some((row) => row.value.includes('全部已声明场景')));
assert.ok(missionFormFields(draft).includes('protectedProfiles'));
const oldDraft = { ...draft }; delete oldDraft.acceptancePolicyMode; delete oldDraft.protectedProfiles; delete oldDraft.maxRegressionPercent;
assert.equal('acceptancePolicy' in missionSpecificationFromForm(oldDraft).testMatrix.testSpec, false);
console.log(JSON.stringify({ check: 'business-conditions', scenarios: ['fixed three-profile regression', 'explicit tolerance', 'first candidate',
  'missing measurement', 'baseline mismatch', 'tie', 'below target retention', 'worse than best', 'frozen policy drift',
  'serialize/reopen', 'actual production adoption then second candidate', 'form review', 'legacy unchanged'], models: 0, hardware: 0 }));

// A protected side profile cannot be scored from an explicitly unusable pair,
// even when both its raw number and its own settled flag look successful.
const unusableProtected = result([1.2, 1.2, 1.2]); unusableProtected.benchmark[1].comparisonUsable = false;
const protectedGate = evaluateAcceptGate(stateFor(), unusableProtected);
assert.equal(protectedGate.passed, false); assert.equal(protectedGate.progress.retainable, false);
assert.equal(protectedGate.progress.status, 'not_measured');
const protectedDirect = evaluateBusinessAcceptance({ testSpec: p0.testMatrix.testSpec,
  testSpecDigest: semanticTestSpecDigest(p0.testMatrix.testSpec), measurements: unusableProtected.benchmark,
  baselineEvidence: p0.baseline.evidence, baselineReady: true });
assert.equal(protectedDirect.protectedProfilesPassed, false);
assert.equal(protectedDirect.eligibleAsBest, false);

// The shared producer builds all paired windows from injected CPU sampler values.
// These synthetic identities and values are not hardware or model evidence. The
// unchanged business fixture's full warmup/repeat/settlement contract is passed in.
const pairedProducer = spawnSync(process.env.OPERATOR_GPU_PYTHON || process.env.PYTHON || 'python', ['-I', '-B', '-c', `
import importlib.util,json,sys
spec=importlib.util.spec_from_file_location('pair_business_fixture',sys.argv[1]);base=importlib.util.module_from_spec(spec);spec.loader.exec_module(base)
contract=json.loads(sys.argv[2])
def produce(candidate_values):
 candidate=object();reference=object()
 values={candidate:iter(candidate_values),reference:iter([200.]*len(candidate_values))}
 def sample(module,torch,inputs,warmup,repeats,**opts):
  value=next(values[module]);stats={'p50Us':value,'p95Us':value,'minUs':value,'maxUs':value,'samples':repeats,'warmup':warmup}
  stats,settled,count=base._settle_measurements(lambda:stats,opts['settle_tolerance'],opts['max_settlements'])
  return {**stats,'settled':settled,'settlements':count}
 base._benchmark_one=sample
 return base._benchmark_inputs(candidate,None,[{'name':'primary','inputs':None}],contract['warmup'],contract['repeats'],reference,
  settle_tolerance=contract['settleTolerance'],max_settlements=contract['maxSettlements'])[0]
print(json.dumps({key:produce(values) for key,values in {
 'clear':[110.,110.], 'regression':[204.,204.], 'strict-crossing':[199.,201.],
 'relative-crossing':[159.,161.], 'best-slower':[180.,180.], 'best-overlap':[160.,160.]
}.items()}))
`, fileURLToPath(new URL('../tools/local-c500-runner.py', import.meta.url)), JSON.stringify(matrix().testSpec.benchmark)],
{ encoding: 'utf8', windowsHide: true, timeout: 5000 });
assert.equal(pairedProducer.status, 0, pairedProducer.stderr || pairedProducer.error?.message);
const pairedRows = JSON.parse(pairedProducer.stdout);

// Direct policy consumers use the same source-bound paired denominator.
const pairBusiness = (target = { mode: 'strict-improvement' }, { keys = {}, regression = 0, sourceId = 'current' } = {}) => {
  const state = stateFor(policy(regression, target)), mission = state.missions[0];
  mission.baseline = { ...mission.baseline, oracleRunPy: 'def run(x): return x\n' };
  mission.semanticSnapshot = freezeSemanticSnapshot(createSemanticSnapshot({ mission }));
  const semantic = createSemanticTaskBinding(mission.semanticSnapshot, { testSpec: state.testMatrix.testSpec,
    oracleDigest: mission.semanticSnapshot.correctnessContract.oracleDigest,
    baselineDigest: mission.semanticSnapshot.benchmarkContract.baselineDigest });
  const pkg = { packageDigest: 'sha256:' + 'a'.repeat(64), workspaceId: 'business-fixture', environmentDigest: 'sha256:' + 'b'.repeat(64), acceptanceDigest: 'sha256:' + 'c'.repeat(64) };
  const rows = profiles.map(profile => {
    const produced = structuredClone(pairedRows[keys[profile] || 'clear']);
    return { ...produced, ...measurement(profile, produced.p50Us), metric: 'latency p50' };
  });
  const comparisonContext = { semanticSnapshot: mission.semanticSnapshot, semanticBinding: semantic,
    measurementBinding: { oracleDigest: semantic.oracleDigest, candidateSourceDigest: (sourceId === 'current' ? 'f' : 'e').repeat(64),
      binding: { runId: `pair-business-${sourceId}`, semanticDigest: semantic.semanticDigest, taskId: `business-task-${sourceId}`, candidateDigest: `business-patch-${sourceId}`, sourceRunId: `business-agent-${sourceId}` } },
    expectedBinding: { runId: `pair-business-${sourceId}`, semanticDigest: semantic.semanticDigest, taskId: `business-task-${sourceId}`, candidateDigest: `business-patch-${sourceId}`, sourceRunId: `business-agent-${sourceId}` },
    runId: `pair-business-${sourceId}`, executionPackage: pkg, actualExecutionPackage: pkg,
    testSpecDigest: semanticTestSpecDigest(state.testMatrix.testSpec), frozenTestSpecDigest: semanticTestSpecDigest(mission.semanticSnapshot.testSpec) };
  return { testSpec: state.testMatrix.testSpec, testSpecDigest: comparisonContext.testSpecDigest,
    measurements: rows, baselineEvidence: state.baseline.evidence, baselineReady: true, comparisonContext };
};
const pairedPolicy = evaluateBusinessAcceptance(pairBusiness());
assert.equal(pairedPolicy.protectedProfilesPassed, true, '110us / paired200us passes, despite historical baseline100us');
assert.equal(pairedPolicy.targetReached, true); assert.equal(pairedPolicy.eligibleAsBest, true);
assert.equal(pairedPolicy.profileComparisons[0].candidate, 110);
assert.equal(pairedPolicy.profileComparisons[0].baseline, 100);
assert.equal(pairedPolicy.profileComparisons[0].limit, null, 'a ratio limit is not synthetic us');
assert.equal(pairedPolicy.profileComparisons[0].candidateOverReference, 0.55);
const pairedAbsolutePolicy = evaluateBusinessAcceptance(pairBusiness({ mode: 'latency-limit', value: 100 }));
assert.equal(pairedAbsolutePolicy.targetReached, false, 'absolute threshold keeps the actual 110us value');

// Missing ordered proof remains usable as a scalar/source observation only.
const scalarOnlyBusiness = pairBusiness();
for (const row of scalarOnlyBusiness.measurements) {
  row.referenceMeasurement = { p50Us: 200, settled: true };
  row.measurementEvidence = { pairing: { method: 'interleaved-abba', withinPairAgreement: true } };
}
const scalarComparison = benchmarkComparisonFor(scalarOnlyBusiness.measurements[0], scalarOnlyBusiness.comparisonContext);
assert.equal(scalarComparison.usable, true); assert.equal(scalarComparison.candidateOverReference, .55);
assert.equal(scalarComparison.orderObservations.status, 'unknown');
const scalarBusiness = evaluateBusinessAcceptance(scalarOnlyBusiness);
assert.equal(scalarBusiness.targetDirection.status, 'unknown'); assert.equal(scalarBusiness.eligibleAsBest, false);
assert.ok(scalarBusiness.issues.includes('PROFILE_DIRECTION_UNKNOWN:primary'));
assert.ok(!scalarBusiness.issues.includes('PROFILE_REGRESSION:primary'));
assert.equal(pairedPolicy.targetDirection.status, 'satisfied');
const strictCrossing = evaluateBusinessAcceptance(pairBusiness(undefined, { keys: { primary: 'strict-crossing' } }));
assert.equal(strictCrossing.targetDirection.status, 'unknown'); assert.equal(strictCrossing.targetReached, false);
assert.equal(strictCrossing.eligibleAsBest, false);
const strictRegression = evaluateBusinessAcceptance(pairBusiness(undefined, { keys: { primary: 'regression' } }));
assert.equal(strictRegression.targetDirection.status, 'not_satisfied');
assert.ok(strictRegression.issues.includes('PROFILE_REGRESSION:primary'));
assert.ok(!strictRegression.issues.includes('PROFILE_DIRECTION_UNKNOWN:primary'));
for (const [key, expected, issue] of [
  ['strict-crossing', 'unknown', 'PROFILE_DIRECTION_UNKNOWN:small'],
  ['regression', 'not_satisfied', 'PROFILE_REGRESSION:small'],
]) {
  const actual = evaluateBusinessAcceptance(pairBusiness(undefined, { keys: { small: key } }));
  assert.equal(actual.profileComparisons.find(row => row.profile === 'small').direction.status, expected);
  assert.equal(actual.protectedProfilesPassed, false); assert.equal(actual.eligibleAsBest, false);
  assert.ok(actual.issues.includes(issue));
}
const relativeTarget = { mode: 'relative-improvement', value: .2 };
assert.equal(evaluateBusinessAcceptance(pairBusiness(relativeTarget)).targetDirection.status, 'satisfied');
assert.equal(evaluateBusinessAcceptance(pairBusiness(relativeTarget, { keys: { primary: 'best-slower' } })).targetDirection.status, 'not_satisfied');
// Distinct synthetic candidate/run/source identities carry actual producer output
// through the public comparison reader. This fixture does not assert adoption.
const pairedBest = input => {
  const binding = input.comparisonContext.expectedBinding;
  return { candidateId: 'business-best', candidateDigest: binding.candidateDigest, evidenceRunId: binding.runId,
    value: `${input.measurements[0].value}us`, measurements: structuredClone(input.measurements),
    evidenceDecision: { binding: { candidateId: 'business-best', candidateDigest: binding.candidateDigest, runId: binding.runId },
      benchmark: { comparisons: input.measurements.map(row => benchmarkComparisonFor(row, input.comparisonContext)) } } };
};
const targetCrossingInput = pairBusiness(relativeTarget, { keys: { primary: 'relative-crossing' } });
targetCrossingInput.currentBest = pairedBest(pairBusiness(relativeTarget, { keys: { primary: 'best-slower' }, sourceId: 'best-slower' }));
const targetCrossing = evaluateBusinessAcceptance(targetCrossingInput);
assert.equal(targetCrossing.targetDirection.status, 'unknown'); assert.equal(targetCrossing.targetReached, false);
assert.equal(targetCrossing.protectedProfilesPassed, true); assert.equal(targetCrossing.bestDirection.status, 'satisfied');
assert.equal(targetCrossing.eligibleAsBest, true, 'uncertain final target does not erase independent current-best improvement');
assert.equal(targetCrossing.progressDirectionUnknown, false); assert.equal(targetCrossing.directionUnknown, true);
const overlapInput = pairBusiness(relativeTarget, { keys: { primary: 'relative-crossing' } });
overlapInput.currentBest = pairedBest(pairBusiness(relativeTarget, { keys: { primary: 'best-overlap' }, sourceId: 'best-overlap' }));
const preservedBest = structuredClone(overlapInput.currentBest), overlapBusiness = evaluateBusinessAcceptance(overlapInput);
assert.equal(overlapBusiness.bestDirection.status, 'unknown'); assert.equal(overlapBusiness.progressDirectionUnknown, true);
assert.equal(overlapBusiness.eligibleAsBest, false); assert.deepEqual(overlapInput.currentBest, preservedBest);
const oldScalarBest = structuredClone(targetCrossingInput);
for (const comparison of oldScalarBest.currentBest.evidenceDecision.benchmark.comparisons) delete comparison.orderObservations;
assert.equal(evaluateBusinessAcceptance(oldScalarBest).bestDirection.status, 'unknown');
assert.equal(evaluateBusinessAcceptance(oldScalarBest).eligibleAsBest, false);
const absolutePassing = evaluateBusinessAcceptance(pairBusiness({ mode: 'latency-limit', value: 120 }));
assert.equal(absolutePassing.targetReached, true); assert.equal(absolutePassing.targetDirection, null);
assert.equal(pairedAbsolutePolicy.targetDirection, null, 'absolute us stays separate from paired directional thresholds');
console.log('[business-conditions] real shared CPU producer: strict/relative direction, protected unknown versus regression, current-best overlap and absolute us');
