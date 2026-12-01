import assert from 'node:assert/strict';
import { validateBaselineRunPy } from '../client-runtime/baseline-materializer.mjs';
import { createMissionTestSpec, normalizeMissionTestMatrix, testSpecAgentInstruction } from '../client-runtime/test-spec.mjs';
import { buildCandidateGenerationPrompt } from '../client-runtime/candidate-generation/prompt.mjs';

const spec = createMissionTestSpec({ correctnessCases: 12, warmup: 7, repeats: 31 });
assert.equal(spec.correctness.requestedCases, 12);
assert.deepEqual(spec.correctness.requiredCategories, ['minimal', 'representative', 'boundary', 'ragged']);
assert.deepEqual(spec.benchmark.requiredProfiles, ['primary', 'small', 'boundary']);
assert.equal(spec.benchmark.primaryProfile, 'primary');
assert.deepEqual(normalizeMissionTestMatrix({}).environments, ['C550']);
const zeroSeedSpec = createMissionTestSpec({ seed: 0 });
assert.equal(zeroSeedSpec.generation.seed, 0);
assert.equal(normalizeMissionTestMatrix({ testSpec: zeroSeedSpec }).testSpec.generation.seed, 0);
assert.equal(createMissionTestSpec({ seed: undefined }).generation.seed, 20260826);

const fixedLike = normalizeMissionTestMatrix({
  environments: ['C550'],
  correctnessCases: 2,
  warmup: 1,
  repeats: 2,
  testSpec: {
    schemaVersion: 'operator-studio.test-spec/v1',
    correctness: { requestedCases: 2, requiredCategories: ['fixed-profile'] },
    benchmark: { requiredProfiles: ['DB1', 'DB2'], primaryProfile: 'DB1', warmup: 1, repeats: 2 },
  },
});
assert.deepEqual(fixedLike.testSpec.benchmark.requiredProfiles, ['DB1', 'DB2']);
assert.equal(fixedLike.testSpec.benchmark.primaryProfile, 'DB1');

const matrix = normalizeMissionTestMatrix({ environments: ['C500'], correctnessCases: 12, warmup: 7, repeats: 31 });
assert.equal(matrix.testSpec.schemaVersion, 'operator-studio.test-spec/v1');
assert.equal(matrix.correctnessCases, 12);
assert.match(testSpecAgentInstruction(matrix), /exactly 12 named cases/);

const shapes = [
  { name: 'small', dims: { N: 128 }, inputShapes: { x: [128] } },
  { name: 'large', dims: { N: 4096 }, inputShapes: { x: [4096] } },
];
const shapedSpec = createMissionTestSpec({ requiredProfiles: ['small', 'large'], primaryProfile: 'large', shapes });
assert.equal(shapedSpec.benchmark.shapes, undefined, 'shapes are not a flat input: they belong to benchmark');
const shapedMatrix = normalizeMissionTestMatrix({ testSpec: { ...createMissionTestSpec({}), benchmark: { requiredProfiles: ['small', 'large'], primaryProfile: 'large', warmup: 3, repeats: 9, shapes } } });
assert.deepEqual(shapedMatrix.testSpec.benchmark.shapes, shapes, 'declared benchmark shapes survive normalization');
assert.notEqual(shapedMatrix.testSpec.benchmark.shapes, shapes, 'shapes are copied, not aliased');
assert.match(testSpecAgentInstruction(shapedMatrix), /Benchmark shapes are frozen[^\n]*small -> x\[128\][^\n]*large -> x\[4096\]/u);
assert.doesNotMatch(testSpecAgentInstruction(matrix), /Benchmark shapes are frozen/u);

// Declared tensors, per-dtype tolerances and the cosine bound reach the runner
// verbatim (they were once dropped here, so the runner never enforced them).
const tensors = { inputs: [{ name: 'x', dtype: 'float16', shape: ['N'] }], outputs: [{ name: 'y', dtype: 'float16', shape: ['N'] }] };
const contractSpec = createMissionTestSpec({ correctness: { dtypeTolerance: { float16: { atol: 1e-3, rtol: 1e-3 } }, requireCosDiffBelow: 1e-5, tensors } });
assert.deepEqual(contractSpec.correctness.dtypeTolerance, { float16: { atol: 1e-3, rtol: 1e-3 } });
assert.equal(contractSpec.correctness.requireCosDiffBelow, 1e-5);
assert.deepEqual(contractSpec.correctness.tensors, tensors);
assert.notEqual(contractSpec.correctness.tensors, tensors, 'tensors are copied, not aliased');
const contractMatrix = normalizeMissionTestMatrix({ testSpec: contractSpec });
assert.deepEqual(contractMatrix.testSpec.correctness.tensors, tensors, 'the tensor contract survives normalization');
assert.match(testSpecAgentInstruction(contractMatrix), /float16 0\.001\/0\.001/u);
assert.match(testSpecAgentInstruction(contractMatrix), /\(x:float16\[N\]\)[^\n]*\(y:float16\[N\];/u);
assert.equal(testSpecAgentInstruction(contractMatrix).split('\n').find(line => line.startsWith('Tensor contract is enforced:')),
  "Tensor contract is enforced: every case's inputs must be a mapping with exactly the declared dtype and rank (x:float16[N]), a named dimension taking one value per case; run(inputs) must not modify its inputs; its output must have the declared dtype and shape (y:float16[N]; several outputs are a mapping keyed by name or a tuple in this order). A baseline case that breaks the input contract fails as an oracle contract error; a candidate that mutates inputs or breaks the output contract fails correctness.",
  'The complete input/output contract keeps its original instruction byte for byte');
for (const key of ['dtypeTolerance', 'requireCosDiffBelow', 'tensors']) assert.equal(key in spec.correctness, false, `${key} is absent unless declared`);

// A real generic CPU Mission may declare inputs without an output tensor DTO.
// Exercise the actual prompt composition that failed before provider startup.
const inputOnlyMatrix = normalizeMissionTestMatrix({ environments: ['CPU'],
  testSpec: createMissionTestSpec({ correctnessCases: 4, warmup: 2, repeats: 15,
    correctness: { requestedCases: 4, requiredCategories: ['minimal', 'representative', 'boundary', 'edge'], atol: 1e-9, rtol: 1e-9,
      tensors: { inputs: [{ name: 'x', dtype: 'float64', shape: ['N'] }, { name: 'alpha', dtype: 'float64', shape: [] }] } },
    benchmark: { requiredProfiles: ['primary', 'compact'], primaryProfile: 'primary',
      shapes: [1024, 256].map((n, index) => ({ name: index ? 'compact' : 'primary', dims: { N: n }, inputShapes: { x: [n], alpha: [] } })) },
  }) });
const inputOnlyBefore = structuredClone(inputOnlyMatrix), inputOnlyText = testSpecAgentInstruction(inputOnlyMatrix);
const renderedSpec = JSON.parse(inputOnlyText.split('\n')[0].slice('Executable test specification JSON: '.length));
assert.deepEqual(renderedSpec, inputOnlyMatrix.testSpec, 'Rendering preserves the original normalized specification');
assert.equal(Object.hasOwn(renderedSpec.correctness.tensors, 'outputs'), false);
assert.match(inputOnlyText, /\(x:float64\[N\] alpha:float64\[\]\)/u);
assert.match(inputOnlyText, /primary -> x\[1024\] alpha\[\]; compact -> x\[256\] alpha\[\]/u);
assert.doesNotMatch(inputOnlyText, /its output must have the declared dtype and shape|several outputs are|breaks the output contract/u);
const inputOnlyPrompt = buildCandidateGenerationPrompt({
  mission: { id: 'MIS_INPUT_ONLY_PROMPT', goal: 'Preserve the frozen CPU contract.', hardware: ['CPU'], implementation: { id: 'pytorch-python' } },
  goal: 'Preserve the frozen CPU contract.', workspace: '/fixture/workspace', testMatrix: inputOnlyMatrix,
  workspaceInventory: ['run.py', 'oracle.py'], baseline: { status: 'complete', oracleRunPy: 'def reference(inputs): return inputs' },
});
assert.ok(inputOnlyPrompt.includes(inputOnlyText), 'The real Candidate prompt carries the complete input-only instruction');
assert.deepEqual(inputOnlyMatrix, inputOnlyBefore, 'Neither formatter nor prompt composition changes the frozen DTO');
for (const outputs of [undefined, null, {}, 'not-a-tensor-list']) {
  const malformed = structuredClone(inputOnlyMatrix); malformed.testSpec.correctness.tensors.outputs = outputs;
  assert.throws(() => testSpecAgentInstruction(malformed), TypeError, 'An explicit malformed outputs declaration is not silently omitted');
  assert.throws(() => buildCandidateGenerationPrompt({ mission: { id: 'MIS_INVALID_OUTPUTS', hardware: ['CPU'] },
    goal: 'Preserve validation.', workspace: '/fixture/workspace', testMatrix: malformed }), TypeError);
}

const legacyRunPy = 'def get_inputs(): pass\ndef run(inputs): pass\ndef reference(inputs): pass\n';
assert.equal(validateBaselineRunPy(legacyRunPy).ok, true);
const strictValidation = validateBaselineRunPy(legacyRunPy, { requireGeneratedTests: true });
assert.equal(strictValidation.ok, false);
assert.deepEqual(strictValidation.missing, ['get_test_cases', 'get_benchmark_inputs']);
const generatedRunPy = `${legacyRunPy}def get_test_cases(): pass\ndef get_benchmark_inputs(): pass\n`;
assert.equal(validateBaselineRunPy(generatedRunPy, { requireGeneratedTests: true }).ok, true);

console.log('[test-spec] generated matrix and executable contract passed');

const nativeMeasurement = { schemaVersion: 'operator-studio.benchmark-measurement/v1',
  timeScope: 'kernel-duration-sum-per-invocation', statistic: 'arithmetic-mean', unit: 'us', backend: 'mcpti' };
const nativeSpec = createMissionTestSpec({ benchmark: { measurement: nativeMeasurement } });
assert.deepEqual(normalizeMissionTestMatrix({ testSpec: nativeSpec }).testSpec.benchmark.measurement, nativeMeasurement);
assert.notEqual(nativeSpec.benchmark.measurement, nativeMeasurement);
assert.deepEqual(nativeSpec.benchmark.metrics, ['kernel_sum_mean_us', 'p50_us', 'p95_us', 'min_us', 'max_us']);
assert.match(testSpecAgentInstruction({ testSpec: nativeSpec }), /kernel-duration-sum-per-invocation/);
for (const measurement of [null, {}, { ...nativeMeasurement, statistic: 'median' }, { ...nativeMeasurement, extra: true }]) {
  assert.throws(() => createMissionTestSpec({ benchmark: { measurement } }), { code: 'BENCHMARK_MEASUREMENT_INVALID' });
}
assert.equal(Object.hasOwn(createMissionTestSpec().benchmark, 'measurement'), false);
