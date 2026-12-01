import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { render } from 'ink';
import { createMissionDraft, missionFieldOptions, missionSubmitLabel } from '../tools/local-c500-tester/mission-form.mjs';
import { deriveMissionConfiguration, editMissionConfiguration, missionConfigurationFields, missionConfigurationIssue } from '../tools/local-c500-tester/mission-configuration.mjs';
import { missionSpecificationFromForm, normalizeGenericMissionSpecification } from '../tools/local-c500-tester/mission-spec.mjs';
import { CreateMissionForm } from '../tools/local-c500-tester/components/CreateMissionForm.mjs';
import { displayWidth } from '../tools/local-c500-tester/components/chrome.mjs';

const draft = { ...createMissionDraft(), operator: 'affine', goalPreset: 'custom', goal: '降低延迟并保持语义',
  target: 'nvidia-gpu', language: 'pytorch-python', execution: 'generate-only',
  semanticInputs: 'x:float32[N]@contiguous', semanticOutputs: 'y:float32[N]@contiguous',
  semanticMath: 'y = x + 1', semanticConstraints: '不修改输入', semanticBoundaries: 'N=0 返回空张量',
  benchmarkShapes: [{ name: 'primary', dims: { N: '1024' } }], primaryProfile: 'primary' };
const presentation = { advancedGroups: ['tests', 'submit'] };
const choose = (form, field, key = { rightArrow: true }) => editMissionConfiguration({
  draft: form, fieldIndex: missionConfigurationFields(form, null, presentation).indexOf(field), presentation, key,
});
const legacy = structuredClone(draft);
for (const field of ['iterationMode', 'maxInFlight', 'fixedRounds', 'funnelEnabled', 'funnelPrefix', 'funnelProfiles', 'funnelWarmup', 'funnelRepeats', 'funnelMaxRatio']) delete legacy[field];
const unchanged = structuredClone(legacy), oldSpec = missionSpecificationFromForm(legacy);
deriveMissionConfiguration(legacy);
assert.deepEqual(legacy, unchanged, 'Old draft presentation and conversion are pure.');
assert.equal(oldSpec.iterationPolicy, undefined);
assert.equal(oldSpec.testMatrix.testSpec.funnel, undefined);
assert.equal(oldSpec.executionMode, 'generate-only');
assert.equal(oldSpec.start, true);

const synchronous = choose(legacy, 'iterationMode').draft;
assert.equal(synchronous.iterationMode, 'lean-sync');
assert.equal(synchronous.execution, 'save', 'Changing mode does not turn legacy generate-only into automatic iteration.');
assert.equal(synchronous.maxInFlight, '1');
assert.deepEqual(missionFieldOptions(synchronous, 'maxInFlight').map(item => item.value), ['1']);
assert.deepEqual(missionFieldOptions(synchronous, 'execution').map(item => item.value), ['save', 'start']);
const capIssue = missionConfigurationIssue(synchronous);
assert.ok(capIssue, 'An explicit generation cap is required.');
assert.ok(capIssue.advancedGroups.includes('submit'));
assert.equal(missionConfigurationFields(synchronous, capIssue.editor, { advancedGroups: capIssue.advancedGroups })[capIssue.fieldIndex], 'fixedRounds');
const syncSpec = missionSpecificationFromForm({ ...synchronous, fixedRounds: '24' });
assert.deepEqual(syncSpec.iterationPolicy, { kind: 'agent-directed-v1', scheduling: 'sync', maxInFlight: 1 });
assert.equal(syncSpec.testScenario.fixedRounds, 24);
assert.equal(syncSpec.start, false);
assert.equal(syncSpec.executionMode, 'generate-only', 'New runtime keeps the frozen-candidate path; iterationPolicy selects continuation.');

let asynchronous = choose({ ...synchronous, fixedRounds: '24' }, 'iterationMode').draft;
assert.equal(asynchronous.iterationMode, 'lean-async');
assert.equal(asynchronous.maxInFlight, '2');
assert.deepEqual(missionFieldOptions(asynchronous, 'maxInFlight').map(item => item.value), ['2', '3']);
asynchronous = choose(asynchronous, 'maxInFlight').draft;
assert.equal(asynchronous.maxInFlight, '3');
assert.equal(choose(asynchronous, 'maxInFlight').draft.maxInFlight, '2', 'Async controls never offer window 1.');
assert.equal(choose(asynchronous, 'iterationMode', { leftArrow: true }).draft.maxInFlight, '1');
const started = choose(asynchronous, 'execution').draft;
const asyncSpec = missionSpecificationFromForm(started);
assert.deepEqual(asyncSpec.iterationPolicy, { kind: 'agent-directed-v1', scheduling: 'async', maxInFlight: 3 });
assert.equal(asyncSpec.start, true);
assert.throws(() => missionSpecificationFromForm({ ...started, maxInFlight: '1' }), /异步在途候选上限只能为 2 或 3/u);
assert.throws(() => normalizeGenericMissionSpecification({ ...asyncSpec, iterationPolicy: {
  kind: 'agent-directed-v1', scheduling: 'async', maxInFlight: 1,
} }), { code: 'INVALID_ITERATION_POLICY' }, 'Imported specs also use the actual core policy boundary.');
assert.match(missionSubmitLabel(started), /启动精简迭代/u);
assert.throws(() => missionSpecificationFromForm({ ...started, execution: 'generate-only' }), /保存或启动/u);
for (const fixedRounds of ['', '0', '1.5']) assert.throws(() => missionSpecificationFromForm({ ...started, fixedRounds }));
assert.throws(() => missionSpecificationFromForm({ ...synchronous, fixedRounds: '24', maxInFlight: '2' }), /同步固定/u);
assert.throws(() => normalizeGenericMissionSpecification({ ...asyncSpec, testScenario: { id: 'generic-operator-v1' } }), /fixedRounds/u);

const switched = choose(started, 'funnelEnabled').draft;
assert.equal(switched.funnelEnabled, true);
assert.deepEqual(missionFieldOptions(switched, 'funnelEnabled').map(item => item.label), ['关闭', '开启筛选']);
assert.equal(switched.warmup, '50');
assert.equal(switched.repeats, '200');
const funnelIssue = missionConfigurationIssue(switched);
assert.ok(funnelIssue.advancedGroups.includes('tests'));
const funnelDraft = { ...switched, funnelPrefix: 'case-0,case-1', funnelProfiles: 'primary',
  funnelWarmup: '5', funnelRepeats: '20', funnelMaxRatio: '1.5' };
const funnelSpec = missionSpecificationFromForm(funnelDraft);
assert.deepEqual(funnelSpec.testMatrix.testSpec.funnel, { schemaVersion: 'operator-studio.test-funnel/v1',
  lightPerformance: { profiles: ['primary'], warmup: 5, repeats: 20, maxCandidateOverReference: 1.5 } });
assert.deepEqual(funnelSpec.testMatrix.testSpec.correctness.prefix, ['case-0', 'case-1']);
assert.equal(funnelSpec.testMatrix.testSpec.correctness.requestedCases, 24);
assert.equal(funnelSpec.testMatrix.testSpec.benchmark.warmup, 50);
assert.equal(funnelSpec.testMatrix.testSpec.benchmark.repeats, 200);
for (const patch of [
  { funnelPrefix: 'case-0,case-0' }, { funnelPrefix: Array.from({ length: 24 }, (_, n) => `case-${n}`).join(',') },
  { funnelProfiles: 'unknown' }, { funnelWarmup: '51' }, { funnelRepeats: '200' }, { funnelMaxRatio: '1' },
  { warmup: '49' }, { repeats: '199' },
]) assert.throws(() => missionSpecificationFromForm({ ...funnelDraft, ...patch }), JSON.stringify(patch));
const disabled = choose(funnelDraft, 'funnelEnabled').draft;
assert.equal(disabled.funnelEnabled, false);
assert.equal(disabled.funnelPrefix, funnelDraft.funnelPrefix, 'Turning off preserves editable user values.');
assert.equal(missionSpecificationFromForm(disabled).testMatrix.testSpec.funnel, undefined);
assert.equal(missionSpecificationFromForm(disabled).testMatrix.testSpec.correctness.prefix, undefined);
const review = deriveMissionConfiguration(funnelDraft, 0, { rows: 100, columns: 120 }, 'review');
assert.equal(review.ready, true);
const reviewText = review.rows.map(row => `${row.label}: ${row.value}`).join('\n');
assert.match(reviewText, /精简异步/u);
assert.match(reviewText, /24 次实际生成；在途 3/u);
assert.match(reviewText, /筛选不计正式成绩/u);
assert.match(reviewText, /预热 50 · 测量 200/u);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
for (const [columns, rows] of [[40, 12], [80, 24], [120, 30]]) {
  for (const field of ['iterationMode', 'maxInFlight', 'fixedRounds', 'funnelEnabled', 'funnelPrefix', 'funnelMaxRatio']) {
    let frame = '';
    const output = new Writable({ write(chunk, _encoding, done) {
      const text = stripVTControlCharacters(String(chunk)); if (text.includes('Acagemm')) frame = text.trimEnd(); done();
    } });
    Object.assign(output, { columns, rows, isTTY: false });
    const input = new PassThrough(); Object.assign(input, { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
    const fieldIndex = missionConfigurationFields(funnelDraft, null, presentation).indexOf(field);
    const ui = render(React.createElement(CreateMissionForm, { draft: funnelDraft, presentation, fieldIndex, viewport: { columns, rows } }),
      { stdout: output, stderr: output, stdin: input, patchConsole: false, exitOnCtrlC: false });
    try {
      await delay(25);
      assert.ok(frame, `actual frame ${field} ${columns}x${rows}`);
      assert.ok(frame.split('\n').length <= rows - 1);
      assert.ok(frame.split('\n').every(line => displayWidth(line) <= columns));
      assert.match(frame, /\[Enter\]/u); assert.match(frame, /\[Esc\]/u);
      if (columns >= 80 && field === 'iterationMode') assert.match(frame, /精简异步/u);
      if (columns >= 80 && field === 'funnelEnabled') assert.match(frame, /开启筛选/u);
    } finally { ui.unmount(); await delay(1); ui.cleanup(); input.destroy(); }
  }
}
console.log('Lean Mission configuration: legacy preservation, real form navigation, save/start, explicit budgets, bounded windows, independent screening recipe and 18 bounded Ink frames passed.');
