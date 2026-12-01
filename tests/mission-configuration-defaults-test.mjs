import assert from 'node:assert/strict';
import { createMissionDraft, missionFieldRow } from '../tools/local-c500-tester/mission-form.mjs';
import { deriveMissionConfiguration, editMissionConfiguration, missionConfigurationFields } from '../tools/local-c500-tester/mission-configuration.mjs';
import { missionSpecificationFromForm } from '../tools/local-c500-tester/mission-spec.mjs';

const legacy = { ...createMissionDraft({ recommendedTests: false }), seed: '42', requestedCases: '48',
  warmup: '75', repeats: 'not-a-number', dtypeTolerance: { float32: '1e-6' } };
const original = structuredClone(legacy);
const presentation = { advancedGroups: ['tests'] };
const fields = missionConfigurationFields(legacy, null, presentation);
const fieldIndex = fields.indexOf('testRecommendations');
assert.ok(fieldIndex >= 0);
const filled = editMissionConfiguration({ draft: legacy, fieldIndex, presentation, key: { return: true } }).draft;
assert.deepEqual(legacy, original, 'Explicit recommendation does not mutate a retained draft object.');
assert.equal(filled.seed, '42');
assert.equal(filled.requestedCases, '48');
assert.equal(filled.warmup, '75');
assert.equal(filled.repeats, 'not-a-number', 'Invalid user input remains visible for correction.');
assert.equal(missionFieldRow(filled, 'repeats').state, 'error');
assert.equal(filled.dtypeTolerance.float32, '1e-6');
assert.equal(filled.settleTolerance, '0.02');
assert.equal(filled.measurementTier, 'custom');
assert.deepEqual(filled.benchmarkShapes, []);
assert.equal(filled.primaryProfile, '');
assert.equal(filled.semanticMath, '');

const draft = { ...createMissionDraft(), operator: 'affine', goal: '降低延迟并保持语义',
  language: 'pytorch-python', target: 'nvidia-gpu', execution: 'generate-only',
  semanticInputs: 'x:float32[N]@contiguous', semanticOutputs: 'y:float32[N]@contiguous',
  semanticMath: 'y = x + 1', semanticConstraints: '不修改输入', semanticBoundaries: 'N=0 返回空张量',
  benchmarkShapes: [{ name: 'primary', dims: { N: '1024' }, primary: true }], primaryProfile: 'primary' };
const spec = missionSpecificationFromForm(draft);
assert.equal(spec.testMatrix.testSpec.correctness.requestedCases, 24);
assert.deepEqual(spec.testMatrix.testSpec.correctness.requiredCategories, ['minimal', 'representative', 'boundary', 'ragged']);
assert.deepEqual(spec.testMatrix.testSpec.correctness.dtypeTolerance, { float32: { atol: 1e-4, rtol: 1e-4 } });
assert.deepEqual(Object.fromEntries(['warmup', 'repeats', 'settleTolerance', 'maxSettlements']
  .map(name => [name, spec.testMatrix.testSpec.benchmark[name]])), { warmup: 50, repeats: 200, settleTolerance: 0.02, maxSettlements: 8 });
const review = deriveMissionConfiguration(draft, 0, { rows: 100, columns: 120 }, 'review');
assert.equal(review.ready, true);
const text = review.rows.map(row => row.value).join('\n');
assert.match(text, /24 例/u);
assert.match(text, /预热 50 · 测量 200/u);
assert.equal(review.rows.filter(row => / 容差$/u.test(row.label)).length, 1, 'Review lists only actual output dtype tolerances.');
assert.doesNotMatch(text, /float16 容差|bfloat16 容差/u);
console.log('Mission configuration defaults: explicit blank fill, retained invalid/custom values, exact frozen testSpec and truthful review passed.');
