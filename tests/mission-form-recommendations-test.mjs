import assert from 'node:assert/strict';
import { createMissionDraft, applyMissionTestRecommendations, missionFieldRow, missionFieldStatus, missionFormFields } from '../tools/local-c500-tester/mission-form.mjs';
import { missionSpecificationFromForm } from '../tools/local-c500-tester/mission-spec.mjs';
import { fixedOperatorTestMatrix, tuiOperatorProfiles } from '../client-runtime/fixed-operator-profiles.mjs';

const recommended = createMissionDraft();
const blank = createMissionDraft({ recommendedTests: false });
for (const [field, value] of Object.entries({ target: 'nvidia-gpu', language: 'pytorch-python', execution: 'generate-only',
  goal: '在保持语义的前提下持续优化延迟，越低越好', timeBudget: '3600000' })) {
  assert.equal(recommended[field], value, `${field}: editable new-Mission recommendation`);
  assert.equal(missionFieldRow(recommended, field).recommended, true, `${field}: recommendation is visible`);
}
assert.equal(recommended.goalPreset, 'maximize');
assert.equal(missionFieldStatus(recommended, 'protectedProfiles').state, 'empty', 'default all waits for the required scene matrix');
assert.match(missionFieldStatus(recommended, 'protectedProfiles').problem, /请先配置性能场景/u);
assert.throws(() => missionSpecificationFromForm(recommended), 'missing semantics and scenes still refuse serialization');
for (const field of ['target', 'language', 'goal', 'timeBudget']) assert.equal(blank[field], '', `${field}: legacy blanks stay blank`);
assert.equal(blank.execution, 'save', 'legacy save-only drafts are not converted to generation');
assert.equal(createMissionDraft({ recommendedDefaults: false }).target, '', 'explicitly blank starting point remains available');
assert.deepEqual(missionFieldRow(recommended, 'timeBudget').options.map(option => option.label), ['15 分钟', '30 分钟', '60 分钟']);
const numeric = { seed: '0', requestedCases: '24', atol: '1e-3', rtol: '1e-3', cosineTolerance: '1e-5',
  warmup: '50', repeats: '200', settleTolerance: '0.02', maxSettlements: '8' };
for (const [field, value] of Object.entries(numeric)) {
  assert.equal(recommended[field], value, field);
  assert.equal(missionFieldRow(recommended, field).recommended, true, `${field}: recommended metadata`);
  assert.equal(missionFieldRow(recommended, field).required, true, `${field}: filled required metadata`);
  assert.equal(missionFieldStatus(recommended, field).state, 'ok', `${field}: original validation passes`);
}
assert.equal(recommended.requiredCategories, 'minimal,representative,boundary,ragged');
assert.equal(recommended.measurementTier, 'standard');
assert.equal(missionFieldRow(recommended, 'measurementTier').recommended, true);
assert.equal(missionFieldRow(recommended, 'measurementTier').required, false);
assert.equal(missionFormFields(recommended).includes('warmup'), false, 'standard tier summarizes all four concrete measurement values');
assert.deepEqual(recommended.dtypeTolerance, { float32: '1e-4', float16: '1e-3', bfloat16: '1e-2', float64: '1e-7', int32: '0', int64: '0', int8: '0', bool: '0' });
assert.equal(recommended.requiredProfiles, '');
assert.equal(recommended.primaryProfile, '');
assert.deepEqual(recommended.benchmarkShapes, []);
assert.equal(recommended.semanticInputs, '');
assert.equal(recommended.semanticOutputs, '');
assert.equal(recommended.semanticMath, '');
for (const field of ['seed', 'requestedCases', 'requiredCategories', 'atol', 'rtol', 'warmup', 'repeats', 'settleTolerance', 'maxSettlements', 'measurementTier']) {
  assert.equal(blank[field], '', `${field}: old blank draft remains available`);
}
assert.equal(blank.cosineTolerance, '1e-5');
assert.deepEqual(blank.dtypeTolerance, {});

const original = { ...blank, semanticInputs: 'x:float32[N]@contiguous', semanticOutputs: 'y:float16[N]@contiguous',
  seed: 'bad seed', requestedCases: '7', warmup: '99', measurementTier: 'custom', dtypeTolerance: { float16: '3e-4/7e-4', float32: '', strange: 'not-a-tolerance' },
  benchmarkShapes: [{ name: 'my-shape', dims: { N: '17' } }], primaryProfile: 'my-shape',
  requiredProfiles: 'my-shape', semanticMath: 'y = x + 1', semanticConstraints: 'keep dtype', semanticBoundaries: 'empty stays empty' };
const before = structuredClone(original);
const filled = applyMissionTestRecommendations(original);
assert.notEqual(filled, original);
assert.deepEqual(original, before, 'recommendation application must not mutate its caller');
for (const field of ['seed', 'requestedCases', 'warmup', 'measurementTier', 'semanticInputs', 'semanticOutputs', 'semanticMath', 'semanticConstraints', 'semanticBoundaries', 'primaryProfile', 'requiredProfiles']) {
  assert.equal(filled[field], original[field], `${field}: existing valid and invalid user values are preserved`);
}
assert.deepEqual(filled.benchmarkShapes, original.benchmarkShapes);
assert.equal(filled.dtypeTolerance.float16, '3e-4/7e-4');
assert.equal(filled.dtypeTolerance.float32, '', 'explicit inheritance is not replaced');
assert.equal(filled.dtypeTolerance.strange, 'not-a-tolerance');
assert.equal(filled.dtypeTolerance.bfloat16, '1e-2');
assert.equal(filled.repeats, '200');
assert.equal(missionFieldStatus(filled, 'seed').state, 'error');
assert.equal(missionFieldRow(filled, 'seed').recommended, false);
assert.equal(missionFieldRow(filled, 'requestedCases').recommended, false);
assert.equal(missionFieldRow(filled, 'tol:float16').recommended, false);
assert.deepEqual(applyMissionTestRecommendations({ ...blank, dtypeTolerance: ['invalid'] }).dtypeTolerance, ['invalid']);
assert.equal(applyMissionTestRecommendations({ ...blank, dtypeTolerance: 'invalid' }).dtypeTolerance, 'invalid');
assert.equal(applyMissionTestRecommendations({ ...blank, warmup: 'bad', measurementTier: 'standard' }).measurementTier, 'custom', 'mismatched measurement values cannot claim standard');
assert.equal(applyMissionTestRecommendations({ ...blank, measurementTier: 'custom' }).measurementTier, 'custom', 'explicit custom editor choice is retained');
assert.equal(applyMissionTestRecommendations(blank).measurementTier, 'standard');

for (const overrides of [{ mode: 'fixed-example' }, { inputMode: 'spec-file' }]) {
  const source = { ...blank, ...overrides };
  assert.deepEqual(applyMissionTestRecommendations(source), source, 'fixed and imported specifications receive no recommendations');
  assert.equal(missionFieldRow(source, 'seed').recommended, false);
}
for (const field of ['sourceFiles', 'dependencyFiles', 'timeBudget', 'targetArchitecture', 'tol:float16', 'tensorTemplate:inputs', 'tensor:inputs:0:delete', 'measurementTier']) {
  assert.equal(missionFieldRow({ ...recommended, operator: 'affine', semanticInputs: 'x:float32[N]@contiguous', semanticOutputs: 'y:float32[N]@contiguous' }, field).required, false, `${field}: semantically optional`);
}
for (const field of ['operator', 'goal', 'language', 'target', 'tensorAdd:inputs', 'tensorAdd:outputs', 'shapeAdd', 'semanticMath']) {
  assert.equal(missionFieldRow(recommended, field).required, true, `${field}: missing required`);
}
assert.equal(missionFieldRow({ ...recommended, operator: 'affine' }, 'operator').required, true);
assert.equal(missionFieldRow({ ...recommended, inputMode: 'spec-file' }, 'specPath').required, true);
assert.equal(missionFieldRow({ ...recommended, inputMode: 'spec-file' }, 'operator').required, false);
assert.equal(missionFieldRow({ ...recommended, sourceMode: 'repository' }, 'repository').required, true);
assert.equal(missionFieldRow({ ...recommended, baselineMode: 'file', execution: 'save' }, 'baselineFile').required, false);
assert.equal(missionFieldRow({ ...recommended, baselineMode: 'file', execution: 'generate-only' }, 'baselineFile').required, true);

const profile = tuiOperatorProfiles[0];
const fixedBefore = fixedOperatorTestMatrix(profile.id);
applyMissionTestRecommendations({ ...recommended, mode: 'fixed-example', profileId: profile.id });
assert.deepEqual(fixedOperatorTestMatrix(profile.id), fixedBefore, 'fixed Profile matrices keep canonical values');
const semantic = { ...recommended, operator: 'affine', goal: 'preserve affine semantics', language: 'pytorch-python', target: 'nvidia-gpu',
  semanticInputs: 'x:float32[N]@contiguous', semanticOutputs: 'y:float16[N]@contiguous', semanticMath: 'y = x + 1',
  semanticConstraints: 'preserve dtype', semanticBoundaries: 'empty stays empty',
  requiredProfiles: 'primary,small,boundary', primaryProfile: 'primary' };
const spec = missionSpecificationFromForm(semantic).testMatrix.testSpec;
assert.deepEqual(spec.correctness.requiredCategories, ['minimal', 'representative', 'boundary', 'ragged']);
assert.equal(spec.correctness.requestedCases, 24);
assert.deepEqual(spec.correctness.dtypeTolerance, { float16: { atol: 1e-3, rtol: 1e-3 } }, 'freeze only actual output dtypes');
assert.equal(spec.correctness.requireCosDiffBelow, 1e-5);
assert.deepEqual([spec.benchmark.warmup, spec.benchmark.repeats, spec.benchmark.settleTolerance, spec.benchmark.maxSettlements], [50, 200, 0.02, 8]);
assert.equal(spec.benchmark.primaryProfile, 'primary');
assert.equal(spec.benchmark.shapes, undefined, 'recommendations never invent benchmark shapes');
assert.throws(() => missionSpecificationFromForm({ ...semantic, primaryProfile: '' }), /primaryProfile/u, 'a primary identity remains explicit');
assert.throws(() => missionSpecificationFromForm({ ...semantic, semanticMath: '' }), /semanticMath/u, 'recommendations do not infer semantics');
console.log('[mission-form-recommendations] new-only defaults, exact frozen test values, output-dtype tolerances, nondestructive explicit application, required/recommended metadata, old/import/fixed isolation and unchanged semantic/shape validation passed');
