// Real Ink output over the existing form/configuration projection. The fixture
// has no Runtime, HTTP, filesystem effect port, model or hardware operation.
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';

process.env.NO_COLOR = '1';
delete process.env.FORCE_COLOR;
const [{ default: React }, { render }, { createMissionDraft, missionFieldRow },
  { deriveMissionConfiguration, missionConfigurationFields }, { CreateMissionForm }, { displayWidth }] = await Promise.all([
  import('react'), import('ink'), import('../tools/local-c500-tester/mission-form.mjs'),
  import('../tools/local-c500-tester/mission-configuration.mjs'),
  import('../tools/local-c500-tester/components/CreateMissionForm.mjs'),
  import('../tools/local-c500-tester/components/chrome.mjs'),
]);
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const mount = async (draft, field, viewport) => {
  const basic = missionConfigurationFields(draft);
  const presentation = { advancedGroups: basic.includes(field) ? [] : ['materials', 'tests', 'submit'] };
  const fieldIndex = missionConfigurationFields(draft, null, presentation).indexOf(field);
  assert.ok(fieldIndex >= 0, `The actual configuration must expose ${field}.`);
  const view = deriveMissionConfiguration(draft, fieldIndex, viewport, null, presentation);
  const input = new PassThrough(), output = new PassThrough(), writes = [];
  Object.assign(input, { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
  Object.assign(output, { isTTY: true, columns: viewport.columns, rows: viewport.rows });
  output.on('data', chunk => writes.push(String(chunk)));
  const instance = render(React.createElement(CreateMissionForm, { draft, fieldIndex, presentation, viewport }),
    { stdin: input, stdout: output, stderr: output, exitOnCtrlC: false, patchConsole: false });
  await pause(60);
  const raw = [...writes].reverse().find(write => write.includes('Acagemm')) || writes.join('');
  const text = stripVTControlCharacters(raw);
  return { view, raw, text,
    lineFor(fieldName) {
      const row = view.rows.find(item => item.field === fieldName);
      assert.ok(row, `${fieldName} is in the current real derived page.`);
      const line = text.split(/\r?\n/u).find(value => value.includes(row.shortLabel));
      assert.ok(line, `${fieldName} must remain visible in the rendered page.`);
      return line;
    },
    async close() { const exited = instance.waitUntilExit(); instance.unmount(); await exited; instance.cleanup(); input.destroy(); output.destroy(); },
  };
};
const assertFrameFits = (form, { columns, rows }) => {
  const lines = form.text.split(/\r?\n/u);
  assert.ok(lines.length <= rows, `Frame has ${lines.length} lines within ${rows} rows.`);
  for (const line of lines) assert.ok(displayWidth(line) <= columns,
    `Frame line occupies ${displayWidth(line)} cells within ${columns}: ${line}`);
  assert.match(form.text, /Enter/u); assert.match(form.text, /Esc/u);
  assert.doesNotMatch(form.raw, /\u001b\[[\d;]*m/u, 'Clarity cannot depend on ANSI color styling.');
};

const draft = createMissionDraft();
assert.equal(missionFieldRow(draft, 'operator').required, true);
assert.equal(missionFieldRow(draft, 'sourceFiles').required, false);
assert.equal(missionFieldRow(draft, 'seed').recommended, true);
assert.equal(missionFieldRow(draft, 'seed').required, true, 'A filled recommended value remains semantically required.');

for (const viewport of [{ columns: 80, rows: 24 }, { columns: 100, rows: 30 }]) {
  const initial = await mount(createMissionDraft({ recommendedTests: false }), 'configurationBackend', viewport);
  try {
    const row = initial.view.rows.find(item => item.field === 'operator');
    assert.equal(row.selected, false, 'Missing required input is deliberately outside focus.');
    assert.match(initial.lineFor('operator'), /\* 必填/u);
    assert.match(initial.lineFor('operator'), /待填/u);
    assert.match(initial.lineFor('goal'), /\* 必填/u);
    assert.match(initial.lineFor('goal'), /待填/u);
    assertFrameFits(initial, viewport);
  } finally { await initial.close(); }
  const optional = await mount(draft, 'sourceFiles', viewport);
  try {
    assert.match(optional.lineFor('sourceFiles'), /可选/u);
    assert.doesNotMatch(optional.lineFor('sourceFiles'), /\* 必填/u);
    assertFrameFits(optional, viewport);
  } finally { await optional.close(); }

  const recommended = await mount(draft, 'seed', viewport);
  try {
    assert.match(recommended.lineFor('seed'), /\* 必填.*推荐.*0/u);
    assert.match(recommended.text, /推荐 · 可编辑 · 当前 0/u);
    const cases = recommended.view.rows.find(item => item.field === 'requestedCases');
    assert.equal(cases.selected, false);
    assert.equal(cases.required, true); assert.equal(cases.recommended, true);
    assert.match(recommended.lineFor('requestedCases'), /\* 必填.*推荐.*24/u);
    assertFrameFits(recommended, viewport);
  } finally { await recommended.close(); }

  const invalid = await mount({ ...draft, requestedCases: 'invalid-count' }, 'seed', viewport);
  try {
    assert.equal(invalid.view.rows.find(item => item.field === 'requestedCases').state, 'error');
    assert.match(invalid.lineFor('requestedCases'), /\* 必填.*无效.*invalid-count/u);
    assertFrameFits(invalid, viewport);
  } finally { await invalid.close(); }

  const custom = await mount({ ...draft, seed: '123' }, 'seed', viewport);
  try {
    assert.equal(custom.view.rows.find(item => item.field === 'seed').recommended, false);
    assert.match(custom.lineFor('seed'), /\* 必填.*123/u);
    assert.doesNotMatch(custom.lineFor('seed'), /推荐/u, 'A user-defined value cannot be labelled as the default recommendation.');
    assertFrameFits(custom, viewport);
  } finally { await custom.close(); }

  const recommendationAction = await mount(draft, 'testRecommendations', viewport);
  try {
    const row = recommendationAction.view.rows.find(item => item.field === 'testRecommendations');
    assert.equal(row.kind, 'action');
    assert.notEqual(row.required, true);
    assert.doesNotMatch(recommendationAction.lineFor('testRecommendations'), /\* 必填/u);
    assert.match(recommendationAction.text, /仅补齐测试与测量空值/u);
    assert.match(recommendationAction.text.split(/\r?\n/u).find(line => line.includes('[Enter]')), /\[Enter\] 补齐推荐/u);
    assert.doesNotMatch(recommendationAction.text, /Enter 打开选择器/u);
    assertFrameFits(recommendationAction, viewport);
  } finally { await recommendationAction.close(); }

  const recommendationSummary = await mount(draft, 'testRecommendationSummary', viewport);
  try {
    const row = recommendationSummary.view.rows.find(item => item.field === 'testRecommendationSummary');
    assert.equal(row.kind, 'action'); assert.equal(row.required, true, 'The summary exposes mandatory hidden test configuration.');
    assert.match(recommendationSummary.lineFor('testRecommendationSummary'), /\* 必填/u);
    assert.match(recommendationSummary.text, /24 例.*预热 50.*测量 200/u);
    assert.match(recommendationSummary.text, /Enter 展开高级测试/u);
    assert.doesNotMatch(recommendationSummary.text, /只读预览 · Esc 返回修改/u);
    assertFrameFits(recommendationSummary, viewport);
  } finally { await recommendationSummary.close(); }
}

// An old explicit blank configuration receives the required marker rather than
// a recommendation label. This tests rendering only; it never fills that draft.
const blank = createMissionDraft({ recommendedTests: false });
const missing = await mount(blank, 'requestedCases', { columns: 80, rows: 24 });
try {
  assert.match(missing.lineFor('seed'), /\* 必填.*待填/u);
  assert.doesNotMatch(missing.lineFor('seed'), /推荐/u);
  assert.equal(blank.seed, '');
  assertFrameFits(missing, { columns: 80, rows: 24 });
} finally { await missing.close(); }

const narrow = await mount(draft, 'seed', { columns: 48, rows: 24 });
try {
  assert.match(narrow.lineFor('seed'), /\* 必填/u);
  assert.match(narrow.lineFor('seed'), /推荐/u);
  assertFrameFits(narrow, { columns: 48, rows: 24 });
} finally { await narrow.close(); }
console.log('[mission-form-clarity-tui] real form projection and Ink preserve required/optional/recommended markers without ANSI color, off-focus errors, editable defaults and bounded 80x24/100x30/narrow frames; no Runtime/model/hardware');
