import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { render } from 'ink';
import { createMissionDraft, missionFormFields } from '../tools/local-c500-tester/mission-form.mjs';
import { missionSpecificationFromForm } from '../tools/local-c500-tester/mission-spec.mjs';
import { deriveMissionConfiguration, editMissionConfiguration, missionConfigurationFields, missionConfigurationIssue } from '../tools/local-c500-tester/mission-configuration.mjs';
import { CreateMissionForm } from '../tools/local-c500-tester/components/CreateMissionForm.mjs';
import { displayWidth } from '../tools/local-c500-tester/components/chrome.mjs';

const draft = { ...createMissionDraft(), operator: 'affine', goalPreset: 'custom', goal: '降低延迟并保持语义',
  target: 'nvidia-gpu', language: 'pytorch-python', execution: 'generate-only',
  semanticInputs: 'x:float32[N]@contiguous', semanticOutputs: 'y:float32[N]@contiguous',
  semanticMath: 'y = x + 1', semanticConstraints: '不修改输入', semanticBoundaries: 'N=0 返回空张量',
  benchmarkShapes: [{ name: 'primary', dims: { N: '1024' } }], primaryProfile: 'primary' };
const original = structuredClone(draft), specification = missionSpecificationFromForm(draft);
const overviewRow = (form, field) => deriveMissionConfiguration(form, missionConfigurationFields(form).indexOf(field), { rows: 30 }).rows.find(row => row.field === field);
assert.equal(overviewRow(createMissionDraft(), 'testRecommendationSummary').state, 'ok', 'Unconfigured performance profiles do not invalidate the recommended test and measurement values.');
for (const incomplete of [
  { ...draft, semanticInputs: '', semanticOutputs: '', semanticMath: '' },
  { ...draft, benchmarkShapes: [], requiredProfiles: '', primaryProfile: '' },
]) {
  assert.equal(overviewRow(incomplete, 'testRecommendationSummary').state, 'ok');
  assert.ok(missionConfigurationIssue(incomplete), 'Empty semantics or performance profiles still block submission.');
  assert.throws(() => missionSpecificationFromForm(incomplete));
}
assert.equal(overviewRow({ ...draft, requestedCases: 'invalid' }, 'testRecommendationSummary').state, 'error', 'Actual invalid test parameters stay invalid.');
const invalidPolicy = { ...draft, maxRegressionPercent: '-1' };
assert.equal(overviewRow(invalidPolicy, 'testRecommendationSummary').state, 'ok', 'Acceptance policy is validated separately from measurement parameters.');
assert.ok(missionConfigurationIssue(invalidPolicy));
assert.throws(() => missionSpecificationFromForm(invalidPolicy));
const fields = missionConfigurationFields(draft);
assert.deepEqual(fields.slice(0, 2), ['configurationBackend', 'configurationAgent']);
for (const hidden of ['mode', 'profileId', 'inputMode', 'sourceFiles', 'targetArchitecture', 'seed', 'atol', 'measurementTier', 'timeBudget']) assert.ok(!fields.includes(hidden), `${hidden} is absent from the simple overview`);
assert.ok(fields.includes('configurationSemantics')); assert.ok(fields.includes('configurationShapes'));
const apply = (field, options = {}) => editMissionConfiguration({ draft, fieldIndex: missionConfigurationFields(draft, options.editor, options.presentation).indexOf(field), key: { return: true }, ...options });
const execution = apply('configurationBackend'), agent = apply('configurationAgent');
assert.equal(execution.openExecutionSettings, true); assert.equal(agent.openAgentSettings, true);
assert.equal(execution.draft, draft); assert.equal(agent.draft, draft);
assert.equal(execution.submit, false); assert.equal(agent.submit, false);
assert.equal(deriveMissionConfiguration(draft).rows[0].value, '沿用运行配置，Enter 查看');
const presentation = { advancedGroups: ['materials', 'tests', 'submit'], executionSettings: { effective: { backendId: 'local-shared-gpu', hardwareDisabled: true }, restartRequired: true },
  agentSettings: { effective: { mode: 'claude-code', claudeModel: 'fixture-model' }, restartRequired: true } };
const configured = deriveMissionConfiguration(draft, 0, { rows: 30 }, null, presentation);
assert.match(configured.rows[0].value, /NVIDIA GPU.*硬件禁用.*待重开生效/u);
assert.match(configured.rows[1].value, /Claude Code.*fixture-model.*待重开生效/u);
assert.deepEqual(configured.groups.map(group => group.title), ['任务与素材', '张量与语义', '测试与性能', '确认提交']);
const expanded = apply('configurationAdvanced:materials');
assert.deepEqual(expanded.advancedGroups, ['materials']);
const materialsOnly = missionConfigurationFields(draft, null, { advancedGroups: expanded.advancedGroups });
assert.ok(materialsOnly.includes('sourceFiles')); assert.ok(!materialsOnly.includes('seed')); assert.ok(!materialsOnly.includes('timeBudget'));
const advancedFields = missionConfigurationFields(draft, null, presentation);
for (const advanced of ['inputMode', 'sourceFiles', 'targetArchitecture', 'seed', 'atol', 'measurementTier', 'timeBudget']) assert.ok(advancedFields.includes(advanced), `${advanced} remains reachable`);
for (const unused of ['webResearchEnabled', 'requireAuthority']) assert.ok(!advancedFields.includes(unused), 'layout does not add unconnected generic controls');
assert.ok(!advancedFields.includes('mode')); assert.ok(!advancedFields.includes('profileId'));
const collapsed = apply('configurationAdvanced:materials', { presentation });
assert.deepEqual(collapsed.advancedGroups, ['tests', 'submit']); assert.equal(collapsed.draft, draft);
const tests = apply('testRecommendationSummary');
assert.deepEqual(tests.advancedGroups, ['tests']);
assert.equal(missionConfigurationFields(draft, null, { advancedGroups: tests.advancedGroups })[tests.fieldIndex], 'seed');
assert.ok(!missionConfigurationFields(draft, null, { advancedGroups: tests.advancedGroups }).includes('targetArchitecture'));
let groupPosition = 0;
for (const title of ['张量与语义', '测试与性能', '确认提交', '任务与素材']) {
  groupPosition = editMissionConfiguration({ draft, fieldIndex: groupPosition, key: { pageDown: true } }).fieldIndex;
  assert.equal(deriveMissionConfiguration(draft, groupPosition).group, title);
}
const previousGroup = editMissionConfiguration({ draft, fieldIndex: 0, key: { pageUp: true } });
assert.equal(deriveMissionConfiguration(draft, previousGroup.fieldIndex).group, '确认提交');
const semantics = apply('configurationSemantics'); assert.equal(semantics.editor, 'semantics');
assert.ok(missionConfigurationFields(draft, 'semantics').includes('tensorItem:inputs:0'));
const item = apply('tensorItem:inputs:0', { editor: 'semantics' }); assert.equal(item.editor, 'tensor:inputs:0');
const done = apply('item:done', { editor: item.editor });
assert.equal(done.editor, null); assert.equal(fields[done.fieldIndex], 'configurationSemantics');
const shapes = apply('configurationShapes'); assert.equal(shapes.editor, 'shapes');
assert.ok(missionConfigurationFields(draft, 'shapes').includes('shapeItem:0'));
const shapeDone = apply('item:done', { editor: 'shape:0' }); assert.equal(fields[shapeDone.fieldIndex], 'configurationShapes');
assert.equal(apply('reviewSubmit', { editor: 'review' }).submit, true);
const bad = { ...draft, seed: 'invalid' }, issue = missionConfigurationIssue(bad);
assert.deepEqual(issue.advancedGroups, ['tests']); assert.equal(missionConfigurationFields(bad, issue.editor, { advancedGroups: issue.advancedGroups })[issue.fieldIndex], 'seed');
const tensorBad = { ...draft, semanticInputs: 'x:float32[?]@contiguous' }, tensorIssue = missionConfigurationIssue(tensorBad);
assert.equal(tensorIssue.editor, 'tensor:inputs:0');
assert.equal(missionConfigurationFields(tensorBad, tensorIssue.editor)[tensorIssue.fieldIndex], 'tensor:inputs:0:dim:0');
const specFile = { ...draft, inputMode: 'spec-file', specPath: 'C:/fixtures/operator.json' };
assert.deepEqual(missionConfigurationFields(specFile).slice(0, 3), ['configurationBackend', 'configurationAgent', 'specPath']);
assert.ok(!missionConfigurationFields(specFile).includes('mode'));
assert.ok(missionConfigurationFields(specFile, null, presentation).includes('inputMode'));
const legacy = { ...draft, mode: 'fixed-example' };
assert.deepEqual(missionConfigurationFields(legacy), missionFormFields(legacy));
assert.ok(missionConfigurationFields(legacy).includes('profileId'));
assert.deepEqual(draft, original); assert.deepEqual(missionSpecificationFromForm(draft), specification);

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
for (const columns of [40, 80, 100, 120]) for (const rows of columns === 40 ? [12] : [12, 24, 30]) {
  const cases = [ { fieldIndex: 0 },
    { fieldIndex: fields.indexOf('configurationSemantics') }, { fieldIndex: fields.indexOf('configurationShapes') }, { fieldIndex: fields.indexOf('configurationReview') },
    { presentation, fieldIndex: advancedFields.indexOf('seed') },
    { editor: 'semantics', fieldIndex: 0 }, { editor: 'shape:0', fieldIndex: 0 }, { editor: 'review', fieldIndex: 0 } ];
  for (const props of cases) {
    let frame = '';
    const output = new Writable({ write(chunk, _encoding, done) { const text = stripVTControlCharacters(String(chunk)); if (text.includes('Acagemm')) frame = text.trimEnd(); done(); } });
    Object.assign(output, { columns, rows, isTTY: false });
    const input = new PassThrough(); Object.assign(input, { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
    const ui = render(React.createElement(CreateMissionForm, { draft, ...props, viewport: { columns, rows } }), { stdout: output, stderr: output, stdin: input, patchConsole: false, exitOnCtrlC: false });
    try {
      await delay(25);
      assert.ok(frame, `actual Ink frame ${columns}x${rows}`);
      assert.ok(frame.split('\n').length <= rows - 1, `height ${columns}x${rows}`);
      assert.ok(frame.split('\n').every(line => displayWidth(line) <= columns), `width ${columns}x${rows}`);
      assert.match(frame, /\[Enter\]/u); assert.match(frame, /\[Esc\]/u);
      if (!props.editor) {
        const titles = columns < 80 ? [deriveMissionConfiguration(draft, props.fieldIndex, {}, null, props.presentation).group]
          : ['任务与素材', '张量与语义', '测试与性能', '确认提交'];
        for (const title of titles) assert.match(frame, new RegExp(title, 'u'));
        assert.doesNotMatch(frame, /固定示例|C550|任务类型/u);
        if (props.fieldIndex === 0) { assert.match(frame, /执行后端/u); assert.match(frame, /模型与 Agent/u); }
      }
    } finally { ui.unmount(); await delay(1); ui.cleanup(); input.destroy(); }
  }
}
console.log('[mission-configuration-simple] four groups, independent collapsed advanced settings, group navigation, original editors/validation/serialization and 80 bounded Ink frames passed; no model or hardware');
