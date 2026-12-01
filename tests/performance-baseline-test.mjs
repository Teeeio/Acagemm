import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { assertPerformanceBaseline, performanceBaselineInstruction, PERFORMANCE_BASELINE_POLICY,
  LEGACY_PERFORMANCE_BASELINE_POLICY, isPerformanceBaselinePolicy, buildPerformanceBaselineSelection,
  renderPerformanceBaselineEntrypoints, performanceBaselineImportRoots } from '../client-runtime/performance-baseline.mjs';
import { resolvePythonExecutable } from '../client-runtime/platform-runtime.mjs';

const source = { performanceBaselinePolicy: LEGACY_PERFORMANCE_BASELINE_POLICY };
const metadata = { kind: 'framework', library: 'PyTorch', entrypoint: 'torch.nn.functional.scaled_dot_product_attention',
  repository: 'https://github.com/pytorch/pytorch', revision: null, version: null, reason: 'Frozen dense attention has no mask or dropout.' };
const report = { performanceBaseline: metadata };
const runPy = `import torch

def _baseline_arguments(inputs):
    return (inputs['q'], inputs['k'], inputs['v']), {'dropout_p': 0.0, 'is_causal': False}

def run(inputs):
    args, kwargs = _baseline_arguments(inputs)
    return torch.nn.functional.scaled_dot_product_attention(*args, **kwargs)

def reference(inputs):
    # This fixture's scalar oracle intentionally does not use the framework API.
    return inputs['q'] + inputs['k'] + inputs['v']
`;
const rejected = (changedSource = source, changedRunPy = runPy, changedReport = report) =>
  assert.throws(() => assertPerformanceBaseline({ source: changedSource, runPy: changedRunPy, report: changedReport }),
    error => error.code === 'BASELINE_PERFORMANCE_SOURCE_INVALID' && error.status === 422);

assert.equal(performanceBaselineInstruction({}), '');
assert.equal(assertPerformanceBaseline({ source: {}, runPy: 'old immutable source', report: {} }), null);
assert.equal(assertPerformanceBaseline({ source: null, report: null }), null);
assert.match(performanceBaselineInstruction(source), /independent, clear mathematical oracle/u);
assert.match(performanceBaselineInstruction(source), /semantic-reference/u);
assert.deepEqual(assertPerformanceBaseline({ source, runPy, report }), metadata);
assert.notEqual(assertPerformanceBaseline({ source, runPy, report }), metadata);
assert.deepEqual(assertPerformanceBaseline({ source, runPy: runPy.replaceAll('\n', '\r\n'), report }), metadata);
const contiguousRunPy = runPy.replace('    args, kwargs = _baseline_arguments(inputs)',
  '    # Preserve the frozen contiguous output layout.\n    args, kwargs = _baseline_arguments(inputs)')
  .replace('return torch.nn.functional.scaled_dot_product_attention(*args, **kwargs)',
    'return torch.nn.functional.scaled_dot_product_attention(*args, **kwargs).contiguous()');
assert.deepEqual(assertPerformanceBaseline({ source, runPy: contiguousRunPy, report }), metadata);
assert.match(performanceBaselineInstruction(source), /Only when the frozen output contract explicitly requires contiguous layout/u);

// The actual accepted Python bytes, not a report label, dispatch to the selected
// API. A stub keeps this test independent of PyTorch installation, CUDA or models.
const python = resolvePythonExecutable();
const probe = spawnSync(python, ['-I', '-B', '-c', `
import json, sys, types
calls = []
contiguous_calls = []
class Result(int):
    def contiguous(self):
        contiguous_calls.append(True)
        return self
def sdpa(*args, **kwargs):
    calls.append({'args': list(args), 'kwargs': kwargs})
    return Result(sum(args))
torch = types.ModuleType('torch')
torch.nn = types.SimpleNamespace(functional=types.SimpleNamespace(scaled_dot_product_attention=sdpa))
sys.modules['torch'] = torch
namespace = {}
exec(${JSON.stringify(runPy)}, namespace)
inputs = {'q': 2, 'k': 3, 'v': 5}
assert namespace['run'](inputs) == 10
assert len(calls) == 1
assert namespace['reference'](inputs) == 10
assert len(calls) == 1, 'oracle reused the selected framework API'
contiguous_namespace = {}
exec(${JSON.stringify(contiguousRunPy)}, contiguous_namespace)
assert contiguous_namespace['run'](inputs) == 10
assert len(calls) == 2 and len(contiguous_calls) == 1
assert contiguous_namespace['reference'](inputs) == 10
assert len(calls) == 2, 'contiguous oracle reused the selected framework API'
print(json.dumps(calls[0]))
`], { encoding: 'utf8', timeout: 10000, windowsHide: true });
assert.equal(probe.status, 0, probe.error?.message || probe.stderr);
assert.deepEqual(JSON.parse(probe.stdout), { args: [2, 3, 5], kwargs: { dropout_p: 0, is_causal: false } });

rejected({ performanceBaselinePolicy: 'unknown' });
rejected(source, runPy, {});
rejected(source, runPy.replace('return torch.nn.functional.scaled_dot_product_attention(*args, **kwargs)', 'return reference(inputs)'));
rejected(source, contiguousRunPy.replace('.contiguous()', '.clone()'));
rejected(source, contiguousRunPy.replace('.contiguous()', '.contiguous().float()'));
rejected(source, runPy, { performanceBaseline: { ...metadata, entrypoint: 'torch.nn.functional.layer_norm' } });
rejected(source, runPy, { performanceBaseline: { ...metadata, repository: 'https://example.test/fake' } });
rejected(source, runPy, { performanceBaseline: { ...metadata, entrypoint: 'torch.load' } });
rejected(source, runPy, { performanceBaseline: { ...metadata, entrypoint: 'torch.nn.functional._private' } });
rejected(source, runPy.replace('def _baseline_arguments', 'def prepare_inputs'));
rejected(source, runPy.replace("return inputs['q'] + inputs['k'] + inputs['v']", 'return run(inputs)'));
rejected(source, runPy.replace("return inputs['q'] + inputs['k'] + inputs['v']", 'return _baseline_arguments(inputs)'));
rejected(source, runPy.replace("return inputs['q'] + inputs['k'] + inputs['v']", 'return torch.nn.functional.scaled_dot_product_attention(2, 3, 5)'));
rejected(source, runPy.replace('import torch', 'import torch\nimport torch.nn.functional as F')
  .replace("return inputs['q'] + inputs['k'] + inputs['v']", 'return F.scaled_dot_product_attention(2, 3, 5)'));
rejected(source, runPy.replace('import torch', 'import torch\nfrom torch.nn.functional import scaled_dot_product_attention as attention')
  .replace("return inputs['q'] + inputs['k'] + inputs['v']", 'return attention(2, 3, 5)'));
const fallback = { kind: 'semantic-reference', library: null, entrypoint: null, repository: null,
  revision: null, version: null, reason: 'The frozen operation includes a custom mask unsupported by available public APIs.' };
assert.deepEqual(assertPerformanceBaseline({ source, runPy: 'old-style mathematical source', report: { performanceBaseline: fallback } }), fallback);
rejected(source, runPy, { performanceBaseline: { ...fallback, reason: '' } });
rejected(source, runPy, { performanceBaseline: { ...fallback, library: 'PyTorch' } });
rejected(source, runPy, { performanceBaseline: { ...fallback, entrypoint: 'torch.matmul' } });
const noVersion = { ...fallback }; delete noVersion.version;
rejected(source, runPy, { performanceBaseline: noVersion });
for (const entrypoint of ['torch.matmul', 'torch.nn.functional.layer_norm', 'torch.linalg.vector_norm']) {
  assert.equal(assertPerformanceBaseline({ source, runPy: runPy.replace(metadata.entrypoint, entrypoint),
    report: { performanceBaseline: { ...metadata, entrypoint } } }).entrypoint, entrypoint);
}
console.log('[performance-baseline] real Python framework dispatch, independent oracle, provenance admission and legacy compatibility passed');

const contract = (operator, formula, names = ['x'], dtype = 'float16', rank = 2, math = {}) => ({
  digest: 'sha256:frozen-semantics', projection: { hardware: ['NVIDIA GPU'] },
  semanticContract: { operator, math: { formula, ...math }, masks: {}, cache: {},
    inputs: names.map(name => ({ name, dtype, shape: Array.from({ length: rank }, (_, index) => index === rank - 1 ? 64 : 2) })),
    outputs: [{ name: 'out', dtype, shape: Array.from({ length: rank }, (_, index) => index === rank - 1 ? 64 : 2) }] },
});
const selectionFor = (snapshot, backendId = 'local-shared-gpu', packages = null) => buildPerformanceBaselineSelection({
  mission: { hardware: snapshot.projection.hardware }, snapshot, environment: { backendId, packages },
});
const attention = contract('attention', 'out = softmax(q @ transpose(k) / sqrt(D)) @ v; no mask', ['q', 'k', 'v'], 'float16', 4);
const attentionSelection = selectionFor(attention, 'local-shared-gpu', { 'flash-attn': '2.8.3', torch: '2.6.0' });
assert.equal(isPerformanceBaselinePolicy(PERFORMANCE_BASELINE_POLICY), true);
assert.equal(isPerformanceBaselinePolicy(LEGACY_PERFORMANCE_BASELINE_POLICY), true);
assert.equal(isPerformanceBaselinePolicy('unknown'), false);
assert.equal(attentionSelection.target, 'nvidia-cuda');
assert.deepEqual(attentionSelection.providers.map(item => item.id), ['flash-attention-2', 'pytorch']);
assert.deepEqual(selectionFor(attention, 'local-shared-gpu', { torch: '2.6.0' }).providers.map(item => item.id), ['pytorch']);
assert.equal(selectionFor(attention).providers[0].version, null);
assert.match(performanceBaselineInstruction({ performanceBaselinePolicy: PERFORMANCE_BASELINE_POLICY,
  performanceBaselineSelection: selectionFor(attention) }), /REPLACE_WITH_OBSERVED_TARGET_VERSION/u);
assert.deepEqual(selectionFor(attention, 'local-ascend910b').providers, []);
assert.equal(selectionFor(attention, 'local-ascend910b').target, 'unknown');
assert.deepEqual(selectionFor({ ...attention, projection: { hardware: ['unrecognized device'] } }, 'unregistered').providers, []);
assert.deepEqual(selectionFor(contract('attention', '', ['q', 'k', 'v'], 'float16', 4)).providers, []);
assert.equal(selectionFor(contract('attention', 'q + k + v', ['q', 'k', 'v'], 'float16', 4)).providers.some(item => item.id === 'flash-attention-2'), false);
assert.equal(selectionFor({ ...attention, semanticContract: { ...attention.semanticContract, masks: { causal: true } } }).providers.some(item => item.id === 'flash-attention-2'), false);
assert.equal(selectionFor({ ...attention, semanticContract: { ...attention.semanticContract, cache: { mode: 'paged' } } }).providers.some(item => item.id === 'flash-attention-2'), false);
assert.equal(selectionFor(contract('attention', attention.semanticContract.math.formula, ['q', 'k', 'v'], 'float32', 4)).providers.some(item => item.id === 'flash-attention-2'), false);
const layerNorm = contract('layer_norm', 'y = (x-mean(x)) / sqrt(var(x)+eps)*w+b', ['x', 'w', 'b'], 'float16', 2, { axis: -1 });
for (const input of layerNorm.semanticContract.inputs.slice(1)) input.shape = [64];
const layerSelection = selectionFor(layerNorm, 'local-shared-gpu', { 'liger-kernel': '0.6.2', torch: '2.6.0' });
assert.equal(layerSelection.providers[0].id, 'liger-kernel');
assert.equal(selectionFor({ ...layerNorm, semanticContract: { ...layerNorm.semanticContract, math: { ...layerNorm.semanticContract.math, axis: 0 } } }).providers.some(item => item.id === 'liger-kernel'), false);
const rmsNorm = contract('rms_norm', 'y = x * rsqrt(mean(x*x)+eps)*w', ['x', 'w'], 'float16', 2, { axes: [-1] });
rmsNorm.semanticContract.inputs[1].shape = [64];
assert.deepEqual(selectionFor(rmsNorm, 'local-shared-gpu', { 'liger-kernel': '0.6.2', 'flashinfer-python': '0.3.1', torch: '2.6.0' }).providers.map(item => item.id),
  ['liger-kernel', 'flashinfer-rms-norm', 'pytorch']);
const ascendAttention = { ...attention, projection: { hardware: ['Ascend910B'] } };
const ascendSelection = selectionFor(ascendAttention, 'local-ascend910b', { 'torch-npu': '2.6.0', torch: '2.6.0' });
assert.deepEqual(ascendSelection.providers.map(item => item.id), ['ascend-fusion-attention', 'pytorch']);
const cpu = { ...contract('custom_add', 'y=x+1', ['x'], 'float32', 1), projection: { hardware: ['CPU'] } };
assert.deepEqual(selectionFor(cpu, 'cpu', { torch: '2.6.0', 'flash-attn': '2.8.3' }).providers.map(item => item.id), ['pytorch']);
const metax = { ...cpu, projection: { hardware: ['Metax C500'] } };
assert.equal(selectionFor(metax, 'local-metax-c500', { torch: '2.6.0' }).providers[0].library, 'PyTorch MACA');

const newMetadata = (selection, entrypoint = selection.providers[0].entrypoints[0]) => {
  const provider = selection.providers[0];
  return { kind: provider.id === 'pytorch' ? 'framework' : 'upstream', providerId: provider.id, library: provider.library,
    entrypoint, repository: provider.repository, revision: null, version: provider.version,
    implementationLanguage: provider.implementationLanguage, reason: 'Complete frozen formula, layout, dtype and acceptance cases match.' };
};
const newSource = selection => ({ performanceBaselinePolicy: PERFORMANCE_BASELINE_POLICY, performanceBaselineSelection: selection });
const pythonWrapper = (selection, metadata = newMetadata(selection)) => `${renderPerformanceBaselineEntrypoints(metadata, selection.providers[0])}

def _baseline_arguments(inputs):
    return (inputs['q'], inputs['k'], inputs['v']), {'dropout_p': 0.0}

def _baseline_output(output, inputs, args, kwargs):
    return output[0] if isinstance(output, tuple) else output

def _math_oracle(inputs):
    return inputs['q'] + inputs['k'] + inputs['v']

def reference(inputs):
    return _math_oracle(inputs)
`;
for (const selected of [attentionSelection, layerSelection, ascendSelection]) {
  const declared = newMetadata(selected), wrapped = pythonWrapper(selected, declared), src = newSource(selected);
  assert.deepEqual(assertPerformanceBaseline({ source: src, runPy: wrapped, report: { performanceBaseline: declared } }), declared);
  assert.deepEqual(performanceBaselineImportRoots(src, { performanceBaseline: declared }), ['importlib', selected.providers[0].module.split('.')[0]]);
  assert.match(performanceBaselineInstruction(src), /benchmark_reference/u);
  assert.ok(performanceBaselineInstruction(src).includes(renderPerformanceBaselineEntrypoints(declared, selected.providers[0])));
  const actual = spawnSync(python, ['-I', '-B', '-c', `
import json,sys,types,importlib.metadata
calls=[]
def selected_api(*args,**kwargs):
    calls.append({'args':list(args),'kwargs':kwargs})
    result=sum(args)
    return (result,'native stats') if ${JSON.stringify(selected.providers[0].adapter)} == 'tuple-first' else result
module=types.ModuleType(${JSON.stringify(selected.providers[0].module)})
setattr(module,${JSON.stringify(declared.entrypoint.split('.').at(-1))},selected_api)
sys.modules[${JSON.stringify(selected.providers[0].module)}]=module
importlib.metadata.version=lambda distribution: ${JSON.stringify(declared.version)}
namespace={}
exec(${JSON.stringify(wrapped)},namespace)
inputs={'q':2,'k':3,'v':5}
assert namespace['run'](inputs)==10
assert namespace['benchmark_reference'](inputs)==10
assert len(calls)==2
assert namespace['reference'](inputs)==10
assert len(calls)==2,'independent oracle called the performance API'
importlib.metadata.version=lambda distribution:'changed-version'
try:
    exec(${JSON.stringify(wrapped)},{})
    raise AssertionError('version drift was accepted')
except RuntimeError as error:
    assert str(error)=='BASELINE_PACKAGE_VERSION_MISMATCH'
print(json.dumps(calls))
`], { encoding: 'utf8', timeout: 10000, windowsHide: true });
  assert.equal(actual.status, 0, actual.error?.message || actual.stderr);
  assert.equal(JSON.parse(actual.stdout).length, 2);
  rejected(src, wrapped.replace('return _baseline_performance(inputs)', "return reference(inputs)"), { performanceBaseline: declared });
  rejected(src, wrapped + '\n_baseline_operation = reference\n', { performanceBaseline: declared });
  rejected(src, wrapped.replace("return inputs['q'] + inputs['k'] + inputs['v']", 'return _baseline_operation(2,3,5)'), { performanceBaseline: declared });
  rejected(src, wrapped, { performanceBaseline: { ...declared, version: 'changed-version' } });
  rejected(src, wrapped, { performanceBaseline: { ...declared, providerId: 'another-target' } });
  rejected(newSource({ ...selected, target: 'cpu' }), wrapped, { performanceBaseline: declared });
}
const later = attentionSelection.providers[1], laterMetadata = { kind: 'framework', providerId: later.id, library: later.library,
  entrypoint: later.entrypoints[0], repository: later.repository, revision: null, version: later.version,
  implementationLanguage: later.implementationLanguage, reason: 'Installed optimized framework matches.',
  skippedProviders: [{ providerId: 'flash-attention-2', reason: 'Installed extension does not support the target architecture.' }] };
const laterWrapper = pythonWrapper({ ...attentionSelection, providers: [later] }, laterMetadata);
assert.deepEqual(assertPerformanceBaseline({ source: newSource(attentionSelection), runPy: laterWrapper, report: { performanceBaseline: laterMetadata } }), laterMetadata);
const noSkip = { ...laterMetadata }; delete noSkip.skippedProviders;
rejected(newSource(attentionSelection), laterWrapper, { performanceBaseline: noSkip });

// A missing report field can recover only an exact, version-bound first source.
// This does not authorize guesses, skipped priority, explicit invalid declarations,
// or changes to the original Python bytes.
const omittedReport = { summary: 'Original report omitted its source declaration.' };
const recoverableWrapper = pythonWrapper(attentionSelection);
const recovered = assertPerformanceBaseline({ source: newSource(attentionSelection), runPy: recoverableWrapper, report: omittedReport });
assert.deepEqual({ ...recovered, reason: newMetadata(attentionSelection).reason }, newMetadata(attentionSelection));
assert.match(recovered.reason, /未重新生成代码.*未验证正确性或性能/u);
assert.deepEqual(omittedReport, { summary: 'Original report omitted its source declaration.' }, 'Recovery must not rewrite the original report.');
assert.equal(recoverableWrapper, pythonWrapper(attentionSelection), 'Recovery must preserve original Python bytes.');
assert.deepEqual(performanceBaselineImportRoots(newSource(attentionSelection), omittedReport), ['importlib', 'flash_attn']);
assert.deepEqual(performanceBaselineImportRoots(newSource(attentionSelection), { performanceBaseline: null }), ['importlib']);
rejected(newSource({ ...attentionSelection, providers: attentionSelection.providers.map((item, index) => index === 0 ? { ...item, version: null } : item) }), recoverableWrapper, omittedReport);
rejected(newSource(attentionSelection), laterWrapper, omittedReport);
rejected(newSource(attentionSelection), recoverableWrapper.replace('return _baseline_performance(inputs)', 'return reference(inputs)'), omittedReport);
rejected(newSource(attentionSelection), recoverableWrapper, { performanceBaseline: null });
const newFallback = { ...fallback, providerId: null, implementationLanguage: null,
  skippedProviders: attentionSelection.providers.map(item => ({ providerId: item.id, reason: 'Frozen custom output semantics are unsupported.' })) };
assert.deepEqual(assertPerformanceBaseline({ source: newSource(attentionSelection), runPy: 'math only', report: { performanceBaseline: newFallback } }), newFallback);
rejected(newSource(attentionSelection), 'math only', { performanceBaseline: { ...newFallback, skippedProviders: [] } });
console.log('[performance-baseline v2] target/semantic/package selection, native API loading, both performance entries, independent oracle and version refusal passed');
