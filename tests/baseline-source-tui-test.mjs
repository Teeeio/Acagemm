import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { render } from 'ink';
import { Dashboard } from '../tools/local-c500-tester/components/Dashboard.mjs';
import { displayWidth } from '../tools/local-c500-tester/components/chrome.mjs';
import { baselineSourceLabel, deriveTuiViewModel, operationalDetailLines, renderDashboardSnapshot } from '../tools/local-c500-tester/tui-state.mjs';
import { createMissionDraft, missionFormHint } from '../tools/local-c500-tester/mission-form.mjs';
import { deriveMissionConfiguration, missionConfigurationFields } from '../tools/local-c500-tester/mission-configuration.mjs';

process.env.OPERATOR_TUI_ANIMATE = '0';
const framework = { status: 'missing', source: { authority: 'agent-semantic' },
  materializer: { status: 'completed', result: { report: { performanceBaseline: {
    kind: 'framework', library: 'torch', entrypoint: 'torch.nn.functional.scaled_dot_product_attention', version: '2.6.0',
    repository: 'https://github.com/pytorch/pytorch', revision: null,
  } } } } };
assert.equal(baselineSourceLabel(framework), 'PyTorch · scaled_dot_product_attention');
assert.equal(baselineSourceLabel({ source: { performanceBaseline: framework.materializer.result.report.performanceBaseline } }),
  'PyTorch · scaled_dot_product_attention', 'Frozen provider metadata remains visible without a new Materializer report.');
assert.equal(baselineSourceLabel({ materializer: { result: { report: { performanceBaseline: {
  kind: 'upstream', library: 'FlashAttention', entrypoint: 'flash_attn.flash_attn_func',
} } } } }), 'FlashAttention · flash_attn_func');
assert.equal(baselineSourceLabel({ materializer: { result: { report: { performanceBaseline: { kind: 'semantic-reference' } } } } }), '朴素语义参考');
assert.equal(baselineSourceLabel({ source: { authority: 'user-provided', repository: 'local-project' } }), '用户提供文件');
assert.equal(baselineSourceLabel({ source: { authority: 'embedded-operator-profile' } }), '内置 Profile 参考');
assert.equal(baselineSourceLabel({ source: { authority: 'agent-semantic' } }), 'Agent 语义参考');
assert.equal(baselineSourceLabel({ source: { authority: 'upstream', repository: 'pytorch/pytorch', commit: 'original', path: 'attention.py' } }), '上游语义参考', 'A semantic source never claims that its library was executed.');
assert.equal(baselineSourceLabel({}), '未记录');

const draft = createMissionDraft();
assert.match(missionFormHint(draft, 'baselineMode'), /算子语义、后端和可用依赖匹配开源实现/u);
assert.doesNotMatch(missionFormHint(draft, 'baselineMode'), /PyTorch/u, 'Automatic source selection is not tied to the candidate language or one library.');
const review = missionConfigurationFields(draft, 'review').flatMap((_, index) => deriveMissionConfiguration(draft, index, { rows: 12 }, 'review').rows);
assert.match(review.find(row => row.label === '参考实现').value, /算子语义、后端和可用依赖匹配开源实现/u);

const snapshot = { mission: { id: 'MIS_BASELINE_SOURCE', title: '基线来源', goal: '保持语义并降低延迟', status: 'ready' },
  state: { stage: 'baseline', missionPaused: true, baseline: framework, agent: { status: 'idle' }, iterationStats: { round: 0 } }, tasks: [] };
const original = structuredClone(snapshot);
const view = deriveTuiViewModel(snapshot);
assert.equal(view.baselineSource, 'PyTorch · scaled_dot_product_attention');
assert.ok(operationalDetailLines(view).includes('基线来源：PyTorch · scaled_dot_product_attention'));
assert.ok(operationalDetailLines(view).includes('  调用入口：torch.nn.functional.scaled_dot_product_attention'));
assert.ok(operationalDetailLines(view).includes('  库版本：2.6.0'));
assert.match(renderDashboardSnapshot(snapshot), /来源\s+PyTorch · scaled_dot_product_attention/u);
assert.equal(view.evidence.executionKind, 'unknown', 'A source declaration supplies no execution verdict.');

const renderAt = async (columns, rows, inputSnapshot) => {
  let frame = '';
  const writes = [];
  const output = new Writable({ write(chunk, _encoding, done) {
    const text = stripVTControlCharacters(String(chunk));
    writes.push(String(chunk));
    if (text.trim()) frame = text.trimEnd();
    done();
  } });
  Object.assign(output, { columns, rows, isTTY: true });
  const input = new PassThrough();
  Object.assign(input, { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
  const ui = render(React.createElement(Dashboard, { snapshot: inputSnapshot, viewport: { columns, rows } }), {
    stdout: output, stderr: output, stdin: input, exitOnCtrlC: false, patchConsole: false,
  });
  try {
    await new Promise(resolve => setTimeout(resolve, 40));
    assert.ok(frame, `Actual Ink frame at ${columns}x${rows}`);
    assert.ok(frame.split('\n').length <= rows - 2, `Bounded height at ${columns}x${rows}\n${frame}`);
    assert.ok(frame.split('\n').every(line => displayWidth(line) <= columns), `Bounded width at ${columns}x${rows}\n${frame}`);
    assert.ok(frame.includes('[Q]'), `Navigation retained at ${columns}x${rows}`);
    assert.equal(writes.some(write => write.includes('\x1b[2J')), false, 'No scrolling screen repaint.');
    return frame;
  } finally {
    ui.unmount();
    await new Promise(resolve => setTimeout(resolve, 1));
    ui.cleanup(); input.destroy();
  }
};

for (const [columns, rows] of [[200, 50], [120, 40], [80, 24], [80, 12], [40, 12]]) {
  const frame = await renderAt(columns, rows, snapshot);
  assert.match(frame, /来源\s+PyTorch/u, `Source visible at ${columns}x${rows}`);
  if (columns === 200) assert.match(frame, /来源\s+PyTorch · scaled_dot_product_attention/u);
  assert.match(frame, /基线\s+缺失/u, 'Library declaration does not complete an unmeasured baseline.');
}
for (const [library, language, label, entrypoint, revision] of [
  ['FlashAttention', 'cuda-cpp-extension', 'CUDA', 'flash_attn.flash_attn_func', 'v2.7.4'],
  ['Triton', 'triton', 'matmul', 'triton.ops.matmul', 'v3.2.0'],
  ['Ascend', 'ascend-cpp-extension', 'Ascend C', 'torch_npu.npu_fusion_attention', 'v2.6.0'],
]) {
  const generic = structuredClone(snapshot);
  const declaration = generic.state.baseline.materializer.result.report.performanceBaseline;
  Object.assign(declaration, { kind: 'upstream', library, implementationLanguage: language, entrypoint, revision });
  const before = structuredClone(generic);
  const genericView = deriveTuiViewModel(generic);
  assert.equal(genericView.baselineSource, `${library} · ${label}`);
  const details = operationalDetailLines(genericView);
  assert.ok(details.includes(`  调用入口：${entrypoint}`));
  assert.ok(details.includes(`  固定修订：${revision}`));
  assert.equal(genericView.evidence.executionKind, 'unknown');
  for (const [columns, rows] of [[200, 50], [80, 12]]) {
    const frame = await renderAt(columns, rows, generic);
    assert.match(frame, new RegExp(`来源\\s+${library}`, 'u'), `Generic baseline source visible at ${columns}x${rows}`);
    assert.match(frame, /基线\s+缺失/u);
  }
  assert.deepEqual(generic, before, 'Generic provenance display preserves frozen reference and measured state.');
}
const long = structuredClone(snapshot);
long.state.baseline.materializer.result.report.performanceBaseline.library = '开源实现'.repeat(40) + '\nextra';
long.state.baseline.materializer.result.report.performanceBaseline.entrypoint = 'namespace.' + 'implementation_'.repeat(25);
await renderAt(80, 24, long);
assert.deepEqual(snapshot, original, 'Source rendering preserves original Mission, reference and measured state.');
console.log('Baseline source TUI passed: source priority, legacy provenance, H details, real wide/narrow Ink frames; no model, Runtime or GPU.');
