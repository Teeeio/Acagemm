import assert from 'node:assert/strict';
import { materializeBaselineSource, validateBaselineRunPy } from '../client-runtime/baseline-materializer.mjs';
import { buildPerformanceBaselineSelection, renderPerformanceBaselineEntrypoints, PERFORMANCE_BASELINE_POLICY } from '../client-runtime/performance-baseline.mjs';

const source = {
  authority: 'upstream',
  repository: 'https://github.com/flashinfer-ai/flashinfer.git',
  commit: 'ee3fda10',
  path: 'flashinfer/decode.py',
  operator: 'paged_attention',
};

const materialized = materializeBaselineSource({
  mission: { id: 'MIS_MAT', title: 'FlashInfer paged_attention', hardware: ['gpu-iluvatar-mainstream'] },
  source,
  matrix: { shape: { batch: 1, num_heads: 2, seq_len: 16, head_dim: 32 } },
});

assert.equal(materialized.kind, 'pytorch_reference');
assert.equal(materialized.source.expandedSingleFile, true);
assert.equal(materialized.report.mode, 'template_flashinfer_paged_attention');
assert.match(materialized.runPy, /def get_inputs\(\):/);
assert.match(materialized.runPy, /def run\(inputs\):/);
assert.match(materialized.runPy, /def reference\(inputs\):/);
assert.doesNotMatch(materialized.runPy, /import flashinfer/);
assert.equal(validateBaselineRunPy(materialized.runPy).ok, true);

const invalid = validateBaselineRunPy('import flashinfer\n\ndef run(inputs): pass\n');
assert.equal(invalid.ok, false);
assert.ok(invalid.missing.includes('get_inputs'));
assert.ok(invalid.banned.includes('flashinfer'));

assert.throws(
  () => materializeBaselineSource({ mission: { title: 'unknown op' }, source: { ...source, repository: 'https://example.invalid/repo.git', path: 'unknown/op.py', operator: 'unknown' } }),
  (error) => error.code === 'BASELINE_MATERIALIZER_UNSUPPORTED',
);

assert.throws(
  () => materializeBaselineSource({ mission: { title: 'FlashInfer paged_attention' }, source, body: { materializerResult: { runPy: '', report: { summary: 'unsupported' } } } }),
  (error) => error.code === 'BASELINE_MATERIALIZER_EMPTY',
);

// Reproduce the observed preparation failure: a complete reference with this
// ordinary Python header was incorrectly rejected as an undeclared dependency.
const annotationsHeader = 'from __future__ import annotations\n\nimport math\nfrom typing import Any, Dict, List, Tuple\nimport torch\n\n';
const completeReference = [
  'def get_inputs():', '    return {"x": [1.0]}', '',
  'def get_test_cases():', '    return [{"name": "minimal", "inputs": get_inputs()}]', '',
  'def get_benchmark_inputs(profile="primary"):', '    return get_inputs()', '',
  'def run(inputs):', '    return inputs["x"]', '',
  'def reference(inputs):', '    return inputs["x"]', '',
].join('\n');
const withAnnotations = annotationsHeader + completeReference;
assert.deepEqual(validateBaselineRunPy(withAnnotations, { requireGeneratedTests: true }), { ok: true, missing: [], banned: [] });
assert.deepEqual(validateBaselineRunPy('from __future__ import annotations  # deferred annotations\r\n' + completeReference.replaceAll('\n', '\r\n'),
  { requireGeneratedTests: true }), { ok: true, missing: [], banned: [] });
const admitted = materializeBaselineSource({ mission: { id: 'MIS_ANNOTATIONS', title: 'Explicit identity reference' }, source,
  matrix: { testSpec: { schemaVersion: 'operator-studio.test-spec/v1' } },
  body: { materializerResult: { runPy: withAnnotations, report: { summary: 'Retained complete reference with deferred annotations.' } } } });
assert.equal(admitted.runPy, withAnnotations, 'Admission must preserve the generated reference bytes instead of removing its directive.');
assert.deepEqual(admitted.report.validation, { ok: true, missing: [], banned: [] });

for (const header of [
  'from __future__ import generator_stop\n',
  'from __future__ import annotations, generator_stop\n',
  'from __future__ import annotations as renamed\n',
  'from __future__ import *\n',
  'from __future__ import (annotations)\n',
  'import __future__\n',
  'import __future__ as runtime_module\n',
  'from __future__ import annotations; import numpy\n',
  'from __future__ import annotations\nimport numpy\n',
  'from __future__ import annotations\nfrom requests import get\n',
]) {
  const rejected = validateBaselineRunPy(header + completeReference, { requireGeneratedTests: true });
  assert.equal(rejected.ok, false, 'Only the exact annotations directive is exempt: ' + header);
  assert.ok(rejected.banned.includes('undeclared-import'), header);
}
for (const forbidden of ['import flashinfer\n', 'from flashinfer import decode\n', '# optimized_candidate\n', '# candidate_patch\n', '# apply_candidate\n']) {
  const rejected = validateBaselineRunPy(annotationsHeader + forbidden + completeReference, { requireGeneratedTests: true });
  assert.equal(rejected.ok, false);
  assert.ok(rejected.banned.includes(forbidden.includes('flashinfer') ? 'flashinfer' : 'candidate'));
}
const missingGenerated = validateBaselineRunPy(annotationsHeader + completeReference.replace('def get_test_cases(', 'def renamed_get_test_cases('), { requireGeneratedTests: true });
assert.equal(missingGenerated.ok, false);
assert.deepEqual(missingGenerated.missing, ['get_test_cases']);

// A selected non-Torch provider reaches the actual materialization boundary.
// This is source admission only, not a tensor-correctness or performance verdict.
const snapshot = { digest: 'sha256:' + 'b'.repeat(64), projection: { hardware: ['nvidia-gpu'] }, semanticContract: {
  operator: 'rms_norm', inputs: [{ name: 'x', dtype: 'float16', shape: [4, 32] }, { name: 'weight', dtype: 'float16', shape: [32] }],
  outputs: [{ name: 'y', dtype: 'float16', shape: [4, 32] }], math: { formula: 'y = x / sqrt(mean(x*x, axis=-1) + eps) * weight', axis: -1 } } };
const selection = buildPerformanceBaselineSelection({ snapshot, environment: {
  backendId: 'local-shared-gpu', packages: { torch: '2.6.0', 'flashinfer-python': '0.3.0' } } });
const provider = selection.providers.find(item => item.id === 'flashinfer-rms-norm');
const performanceBaseline = { providerId: provider.id, kind: 'upstream', library: provider.library,
  entrypoint: provider.entrypoints[0], repository: provider.repository, revision: null, version: provider.version,
  implementationLanguage: provider.implementationLanguage, reason: 'Installed RMSNorm implementation matches the declared last-axis affine semantics.' };
const selectedSource = { ...source, performanceBaselinePolicy: PERFORMANCE_BASELINE_POLICY, performanceBaselineSelection: selection };
const libraryReference = `import torch
from flashinfer.norm import rmsnorm
def get_inputs():
    return {'x': torch.ones((4, 32), dtype=torch.float16), 'weight': torch.ones((32,), dtype=torch.float16)}
def get_test_cases():
    return [{'name': 'minimal', 'inputs': get_inputs()}]
def get_benchmark_inputs():
    return [{'name': 'primary', 'inputs': get_inputs()}]
def reference(inputs):
    x = inputs['x'].float()
    return (x * torch.rsqrt((x*x).mean(dim=-1, keepdim=True) + 1e-5) * inputs['weight']).to(inputs['x'].dtype)
def _baseline_arguments(inputs):
    return (inputs['x'], inputs['weight']), {'eps': 1e-5}
def _baseline_output(output, inputs, args, kwargs):
    return output
${renderPerformanceBaselineEntrypoints(performanceBaseline, provider)}
`;
const selectedReport = { performanceBaseline, testSpec: { schemaVersion: 'operator-studio.test-spec/v1' } };
assert.equal(validateBaselineRunPy(libraryReference, { source: selectedSource, report: selectedReport, requireGeneratedTests: true }).ok, true);
assert.equal(validateBaselineRunPy(libraryReference).ok, false, 'Legacy artifacts do not gain new imports.');
assert.equal(validateBaselineRunPy('import numpy\n' + libraryReference, { source: selectedSource, report: selectedReport }).ok, false);
const library = materializeBaselineSource({ mission: { id: 'MIS_LIBRARY' }, source: selectedSource,
  body: { materializerResult: { runPy: libraryReference, report: selectedReport } } });
assert.equal(library.runPy, libraryReference);
assert.deepEqual(library.report.performanceBaseline, performanceBaseline);
assert.deepEqual(library.source.performanceBaseline, performanceBaseline, 'Frozen source metadata retains the exact selected provider.');
const inherited = materializeBaselineSource({ mission: { id: 'MIS_INHERITED' }, source: library.source,
  body: { materializerResult: { runPy: libraryReference } } });
assert.equal(inherited.runPy, libraryReference);
assert.deepEqual(inherited.report.performanceBaseline, performanceBaseline, 'Frozen reuse needs no provider call or new selection.');

// Exercise the real materializer boundary with the observed report omission:
// importlib remains standard-library input and source recovery is explicitly recorded.
const omittedReport = { summary: 'Original report without source metadata.', testSpec: selectedReport.testSpec,
  assumptions: ['Keep the original frozen cases.'], unsupported: [] };
assert.deepEqual(validateBaselineRunPy(libraryReference, { source: selectedSource, report: omittedReport, requireGeneratedTests: true }),
  { ok: true, missing: [], banned: [] });
const recovered = materializeBaselineSource({ mission: { id: 'MIS_RECOVERED_LIBRARY' }, source: selectedSource,
  body: { materializerResult: { runPy: libraryReference, report: omittedReport } } });
assert.equal(recovered.runPy, libraryReference, 'Source-field recovery must not regenerate or alter Python.');
assert.deepEqual(recovered.report.performanceBaselineRecovery,
  { source: 'frozen-selection-canonical-block', originalReportPreserved: true });
assert.deepEqual({ ...recovered.report.performanceBaseline, reason: performanceBaseline.reason }, performanceBaseline);
assert.deepEqual(recovered.source.performanceBaseline, recovered.report.performanceBaseline);
assert.deepEqual(recovered.report.validation, { ok: true, missing: [], banned: [] });
assert.deepEqual(recovered.report.testSpec, omittedReport.testSpec);
assert.equal(Object.hasOwn(omittedReport, 'performanceBaseline'), false, 'The input report must remain unchanged.');
assert.equal(Object.hasOwn(library.report, 'performanceBaselineRecovery'), false, 'An explicit declaration is not recovery.');
assert.equal(Object.hasOwn(inherited.report, 'performanceBaselineRecovery'), false, 'Frozen reuse is not recovery.');
assert.throws(() => materializeBaselineSource({ mission: { id: 'MIS_INVALID_RECOVERY' }, source: selectedSource,
  body: { materializerResult: { runPy: libraryReference.replace('return _baseline_performance(inputs)', 'return reference(inputs)'), report: omittedReport } } }),
  error => error.code === 'BASELINE_PERFORMANCE_SOURCE_INVALID');

console.log('[baseline-materializer] legacy admission, selected library imports, exact source retention and frozen provider reuse passed');
