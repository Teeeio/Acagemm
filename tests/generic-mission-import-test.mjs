import assert from 'node:assert/strict';
import { genericMissionSpecExample, missionSpecificationFromForm, normalizeGenericMissionSpecification } from '../tools/local-c500-tester/mission-spec.mjs';

const valid = structuredClone(genericMissionSpecExample);
valid.repository = 'F:/operators/custom';
const normalized = normalizeGenericMissionSpecification(valid);
assert.equal(normalized.schemaVersion, 'operator-studio.generic-mission/v1');
assert.equal(normalized.implementation.language, 'python');
assert.equal(normalized.sourceFiles[0].role, 'entrypoint');
assert.equal(normalized.testMatrix.testSpec.schemaVersion, 'operator-studio.test-spec/v1');
assert.equal(normalized.start, false);

for (const [name, mutate] of [
  ['missing schema', (item) => { delete item.schemaVersion; }],
  ['missing test spec', (item) => { delete item.testMatrix.testSpec; }],
  ['path escape', (item) => { item.sourceFiles[0].path = '../run.py'; }],
  ['relative repository', (item) => { item.repository = 'relative/repo'; }],
  ['drive escape', (item) => { item.sourceFiles[0].path = 'C:/run.py'; }],
  ['invalid budget', (item) => { item.missionBudgetMs = -1; }],
  ['undeclared seed', (item) => { delete item.testMatrix.testSpec.generation; }],
  ['negative tolerance', (item) => { item.testMatrix.testSpec.correctness.atol = -1; }],
  ['unnamed category', (item) => { item.testMatrix.testSpec.correctness.requiredCategories = ['']; }],
  ['missing entrypoint', (item) => { item.sourceFiles = [{ path: 'oracle.py', role: 'oracle' }]; }],
]) {
  const candidate = structuredClone(valid);
  mutate(candidate);
  assert.throws(() => normalizeGenericMissionSpecification(candidate), { code: 'GENERIC_MISSION_SPEC_INVALID' }, name);
}

// T01 at the specification entry: the language alias table has exactly one owner,
// so an alias resolves to the same canonical id the adapter registry uses, and an
// unrecognized language is refused here instead of being rewritten into another
// language's file contract.
for (const [alias, expected] of [['python', 'pytorch-python'], ['pytorch', 'pytorch-python'], ['cuda', 'cuda-cpp-extension'], ['triton', 'triton']]) {
  const candidate = structuredClone(valid);
  candidate.implementation = { ...candidate.implementation, language: alias };
  delete candidate.implementation.id;
  const spec = normalizeGenericMissionSpecification(candidate);
  assert.equal(spec.implementation.id, expected, `${alias} must resolve to ${expected}`);
  assert.equal(spec.implementation.language, alias);
}
const unsupported = structuredClone(valid);
unsupported.implementation = { language: 'rust', entrypoints: ['run'] };
assert.throws(
  () => normalizeGenericMissionSpecification(unsupported),
  (error) => error.code === 'GENERIC_MISSION_LANGUAGE_UNSUPPORTED' && error.status === 400,
  'an unrecognized implementation.language must be refused at the spec entry',
);
// An empty declaration is not an alias miss: it names no language at all.
const noLanguage = structuredClone(valid);
noLanguage.implementation = { entrypoints: ['run'] };
assert.throws(() => normalizeGenericMissionSpecification(noLanguage), { code: 'GENERIC_MISSION_SPEC_INVALID' });

console.log('generic mission import contract passed');

const form = {
  repository: 'F:/operators/custom', operator: 'affine', goal: 'Preserve affine semantics', language: 'cuda-cpp-extension', target: 'ascend-npu',
  dependencyFiles: 'operator.cu, deps/helper.py', baselineFile: 'reference.py',
  semanticInputs: 'x:float32[N,K]@contiguous; scale:float32[]@scalar', semanticOutputs: 'y:float32[N,K]@contiguous',
  semanticMath: 'y = x * scale', semanticConstraints: 'preserve dtype; do not mutate inputs', semanticBoundaries: 'N=0 returns empty',
  seed: '0', requestedCases: '24', requiredCategories: 'minimal,representative,boundary,ragged', atol: '1e-3', rtol: '0',
  requiredProfiles: 'primary,small,boundary', primaryProfile: 'primary', warmup: '50', repeats: '200', settleTolerance: '0.02', maxSettlements: '8',
  execution: 'generate-only', timeBudget: '60000',
};
const fromForm = missionSpecificationFromForm(form);
assert.equal(fromForm.start, true);
assert.equal(fromForm.executionMode, 'generate-only');
assert.equal(fromForm.testMatrix.testSpec.generation.seed, 0);
assert.equal(fromForm.testMatrix.testSpec.benchmark.warmup, 50);
assert.equal(fromForm.testMatrix.testSpec.benchmark.repeats, 200);
assert.equal(fromForm.baselineFile, 'reference.py');
assert.equal(fromForm.baseline, null, 'form parsing never marks a file ready or tested');
assert.deepEqual(fromForm.sourceFiles, [{ path: 'run.py', role: 'entrypoint' }, { path: 'operator.cu', role: 'dependency' }, { path: 'deps/helper.py', role: 'dependency' }, { path: 'reference.py', role: 'oracle' }]);
assert.deepEqual(fromForm.semanticDraft.inputs, [{ name: 'x', dtype: 'float32', shape: ['N', 'K'], layout: 'contiguous' }, { name: 'scale', dtype: 'float32', shape: [], layout: 'scalar' }]);
assert.deepEqual(normalizeGenericMissionSpecification(fromForm).semanticDraft, fromForm.semanticDraft);
assert.equal(normalizeGenericMissionSpecification(valid).executionMode, 'iterate');
for (const [field, value] of [
  ['seed', '-1'], ['seed', '1.5'], ['seed', '9007199254740992'], ['requestedCases', '24junk'], ['atol', ''], ['atol', 'Infinity'], ['atol', '0x10'],
  ['warmup', '0'], ['repeats', '2.8'], ['settleTolerance', '1'], ['maxSettlements', '0'],
  ['primaryProfile', 'absent'], ['requiredProfiles', 'primary,primary'], ['requiredCategories', 'minimal,'],
  ['semanticInputs', 'x:float32[N,K]'], ['semanticOutputs', 'y:float32[1.5]@contiguous'], ['semanticMath', ''],
  ['semanticConstraints', ''], ['baselineFile', '../reference.py'], ['dependencyFiles', 'deps/../helper.py'],
  ['baselineFile', 'run.py'], ['dependencyFiles', 'reference.py'], ['execution', 'cloud'],
]) assert.throws(() => missionSpecificationFromForm({ ...form, [field]: value }), undefined, `${field}=${value}`);
for (const execution of ['save', 'start']) {
  const output = missionSpecificationFromForm({ ...form, execution });
  assert.equal(output.start, execution === 'start');
  assert.equal(output.executionMode, 'iterate');
}
assert.throws(() => normalizeGenericMissionSpecification({ ...valid, semanticDraft: 'silently ignored?' }), { code: 'GENERIC_MISSION_SPEC_INVALID' });
assert.throws(() => normalizeGenericMissionSpecification({ ...valid, executionMode: 'unknown' }), { code: 'GENERIC_MISSION_SPEC_INVALID' });
assert.throws(() => normalizeGenericMissionSpecification({ ...valid, testMatrix: { ...valid.testMatrix, repeats: 1 } }), { code: 'GENERIC_MISSION_SPEC_INVALID' });
console.log('W2 form DTO: explicit semantics/source/test contract, strict numeric parsing, seed 0 and three actions passed');
