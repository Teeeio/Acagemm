// Actual App/Ink keyboard behavior with CPU DTO ports. This file never starts a
// Runtime, reads user configuration, calls a Provider, or probes hardware.
import assert from 'node:assert/strict';
import path from 'node:path';
import { PassThrough, Writable } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { render } from 'ink';
import { App } from '../tools/local-c500-tester/app.mjs';
import { createMissionDraft, validateMissionDraft } from '../tools/local-c500-tester/mission-form.mjs';
import { missionConfigurationFields } from '../tools/local-c500-tester/mission-configuration.mjs';
import { missionSpecificationFromForm } from '../tools/local-c500-tester/mission-spec.mjs';
import { displayWidth } from '../tools/local-c500-tester/components/chrome.mjs';

process.env.NO_COLOR = '1';
process.env.OPERATOR_TUI_REFRESH_MS = '1000';
const started = performance.now();
const copy = value => structuredClone(value), pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const keys = { tab: '\t', enter: '\r', esc: '\u001b', clear: '\u0015', save: '\u0013', right: '\u001b[C', left: '\u001b[D', pageDown: '\u001b[6~', pageUp: '\u001b[5~' };
const until = async (predicate, label, frame = () => '') => {
  const limit = Date.now() + 3000;
  while (Date.now() < limit) { if (await predicate()) return; await pause(15); }
  assert.fail(`${label}\n${frame()}`);
};
const mount = async (services, { columns = 100, rows = 30 } = {}) => {
  let frame = ''; const frames = [];
  const output = new Writable({ write(bytes, _encoding, done) {
    const text = stripVTControlCharacters(String(bytes));
    if (text.includes('Acagemm')) { frame = text.trimEnd(); frames.push(frame); }
    done();
  } });
  Object.assign(output, { columns, rows, isTTY: false });
  const input = new PassThrough(); Object.assign(input, { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
  const instance = render(React.createElement(App, { services }),
    { stdout: output, stderr: output, stdin: input, patchConsole: false, exitOnCtrlC: false });
  await pause(80);
  return { frames, frame: () => frame, async press(value) { input.write(keys[value] || value); await pause(45); },
    async close() { const exited = instance.waitUntilExit(); instance.unmount(); await exited; instance.cleanup(); input.destroy(); output.destroy(); } };
};

const fixture = (initialDraft = null) => {
  const state = { missions: [], missionDrafts: initialDraft ? [{ id: 'DRAFT_OLD', revision: 7, title: 'Old draft fixture', form: copy(initialDraft) }] : [],
    projects: [], activeMissionId: null, activeProjectId: null, missionPaused: true };
  const retainedState = JSON.stringify(state), savedDrafts = [], executionSaves = [], agentSaves = [], forbidden = [];
  let execution = { settings: { backendId: 'generate-only', pythonExecutable: '' }, revision: 4,
    effective: { backendId: 'generate-only', pythonExecutable: '', hardwareDisabled: false, configurationDigest: null },
    editable: true, disabledReason: null, restartRequired: false, candidates: [],
    capabilities: { hardwareDisabled: false, disabledReason: null, implementedLanguages: ['pytorch-python'], qualificationLanguages: ['pytorch-python'] } };
  let agent = { settings: { mode: 'claude-code', claudeModel: '', codexModel: '', codexReasoningEffort: '' }, revision: 2,
    effective: { mode: 'claude-code', claudeModel: '', codexModel: '', codexReasoningEffort: '' }, editable: true, disabledReason: null, restartRequired: false };
  const reject = name => async () => { forbidden.push(name); throw new Error(`Forbidden effect in Mission form test: ${name}`); };
  const services = {
    loadTuiState: async () => ({ state: copy(state), health: {}, tasks: [] }),
    loadExecutionSettings: async () => copy(execution), loadAgentSettings: async () => copy(agent),
    saveExecutionSettings: async body => {
      assert.equal(body.expectedRevision, execution.revision); executionSaves.push(copy(body));
      execution = { ...execution, settings: copy(body.settings), revision: execution.revision + 1, restartRequired: true }; return copy(execution);
    },
    saveAgentSettings: async body => {
      assert.equal(body.expectedRevision, agent.revision); agentSaves.push(copy(body));
      agent = { ...agent, settings: copy(body.settings), revision: agent.revision + 1, restartRequired: true }; return copy(agent);
    },
    loadMissionConfigurationDraft: async id => ({ draft: copy(state.missionDrafts.find(draft => draft.id === id)) }),
    saveMissionConfigurationDraft: async form => {
      savedDrafts.push(copy(form)); const record = { id: form.draftId || 'DRAFT_NEW', revision: (form.draftRevision || 0) + 1, title: 'Saved fixture', form: copy(form) };
      state.missionDrafts = [record]; return { state: copy(state), draft: copy(record) };
    },
    publishMissionDraft: reject('publish'), resumeMission: reject('resume'), stopMission: reject('stop'),
    selectMission: reject('select-runtime-Mission'), runDoctor: reject('doctor'), prepareMissionReference: reject('prepare-reference'),
    inspectExecutionSettings: reject('inspect'), stopProductionRuntime: reject('stop-Runtime'),
  };
  return { services, state, retainedState, savedDrafts, executionSaves, agentSaves, forbidden };
};

// Navigate only by the public field identity list. Do not run the product editor
// as a second state machine: actual typed values are checked at the App's save
// boundary, and the real selected line is checked at important landings.
const navigation = (ui, initial = createMissionDraft()) => {
  let draft = copy(initial), editor = null, index = 0, advancedGroups = [];
  const fields = () => missionConfigurationFields(draft, editor, { advancedGroups });
  const selected = () => ui.frame().split('\n').find(line => line.includes('▌')) || '';
  const go = async (field, visibleLabel) => {
    const list = fields(); assert.ok(list.includes(field), `public field is reachable: ${field} (${editor || 'overview'})`);
    for (let count = 0; list[index] !== field; count++) { assert.ok(count < list.length); await ui.press('tab'); index = (index + 1) % list.length; }
    if (visibleLabel) assert.match(selected(), visibleLabel, `actual selected row is ${field}`);
  };
  return {
    go, fields, selected, get draft() { return draft; },
    async group(field, label, key = 'pageDown') { await ui.press(key); index = fields().indexOf(field); assert.match(selected(), label, 'actual group key focuses its first row'); },
    async text(field, value, visibleLabel) { await go(field, visibleLabel); await ui.press('clear'); await ui.press(value); draft[field] = value; },
    async toggle(group) {
      const field = `configurationAdvanced:${group}`;
      await go(field, /高级/u); await ui.press('enter');
      advancedGroups = advancedGroups.includes(group) ? advancedGroups.filter(value => value !== group) : [...advancedGroups, group];
      index = fields().indexOf(field); assert.ok(index >= 0);
    },
    async open(field, nextEditor, visibleLabel) { await go(field, visibleLabel); await ui.press('enter'); editor = nextEditor; index = 0; },
    async closeTo(field) { await ui.press('esc'); editor = null; index = fields().indexOf(field); assert.ok(index >= 0); },
    async goalRelative(value) {
      await go('goal', /目标/u); await ui.press('right'); await ui.press(value);
      draft.goalPreset = 'relative'; draft.goalValue = value; draft.goal = `在保持语义的前提下，延迟相对基线至少提升 ${value}%`;
    },
  };
};

const initial = createMissionDraft();
assert.deepEqual({ target: initial.target, language: initial.language, goalPreset: initial.goalPreset, execution: initial.execution, timeBudget: initial.timeBudget },
  { target: 'nvidia-gpu', language: 'pytorch-python', goalPreset: 'maximize', execution: 'generate-only', timeBudget: '3600000' });
assert.match(initial.goal, /保持语义.*持续优化延迟/u);
assert.deepEqual({ seed: initial.seed, cases: initial.requestedCases, warmup: initial.warmup, repeats: initial.repeats },
  { seed: '0', cases: '24', warmup: '50', repeats: '200' });
for (const key of ['operator', 'semanticInputs', 'semanticOutputs', 'semanticMath', 'semanticConstraints', 'semanticBoundaries', 'requiredProfiles', 'primaryProfile']) assert.equal(initial[key], '', `no invented semantic/profile default: ${key}`);
assert.deepEqual(initial.benchmarkShapes, []); assert.ok(validateMissionDraft(initial));
const firstFields = missionConfigurationFields(initial);
assert.deepEqual(firstFields.slice(0, 2), ['configurationBackend', 'configurationAgent']);
for (const field of ['mode', 'profileId', 'inputMode', 'specPath', 'seed', 'atol', 'warmup', 'targetArchitecture']) assert.ok(!firstFields.includes(field), `ordinary overview hides ${field}`);
for (const field of ['configurationAdvanced:materials', 'configurationAdvanced:tests', 'configurationAdvanced:submit', 'configurationSemantics', 'configurationShapes']) assert.ok(firstFields.includes(field));

for (const viewport of [{ columns: 80, rows: 24 }, { columns: 100, rows: 30 }]) {
  const f = fixture(), ui = await mount(f.services, viewport), nav = navigation(ui);
  try {
    await ui.press('n'); await until(() => ui.frame().includes('创建任务'), 'new Mission opens', ui.frame);
    await until(() => ui.frame().includes('仅生成'), 'execution settings summary loads', ui.frame);
    assert.match(nav.selected(), /执行后端/u); assert.match(ui.frame(), /仅生成/u);
    for (const title of ['任务与素材', '张量与语义', '测试与性能', '确认提交']) assert.match(ui.frame(), new RegExp(title, 'u'));
    assert.doesNotMatch(ui.frame(), /C500|C550|固定示例|任务类型|Mode|输入方式|Spec file|reference-fixture|模拟/u);
    assert.match(ui.frame(), /高级.*(?:展开|收起)|(?:展开|收起).*高级/u);
    assert.ok(ui.frame().split('\n').length <= viewport.rows, 'ordinary frame fits viewport height');
    for (const line of ui.frame().split('\n')) assert.ok(displayWidth(line) <= viewport.columns, 'ordinary frame fits viewport width');
    await nav.group('configurationSemantics', /语义/u); await nav.group('testRecommendationSummary', /测试|测量/u);
    await nav.group('execution', /提交/u); await nav.group('configurationBackend', /执行后端/u);
    await nav.group('execution', /提交/u, 'pageUp'); await nav.group('configurationBackend', /执行后端/u);

    await nav.go('baselineMode', /自动选择开源基线/u);
    assert.match(ui.frame(), /按算子语义、后端和可用依赖匹配开源实现；无匹配时注明朴素参考/u, 'existing reference choice explains the open-source baseline priority');
    await nav.text('operator', 'softmax_user_requested', /算子/u);
    await nav.go('configurationBackend', /执行后端/u); await ui.press('enter');
    await until(() => ui.frame().includes('执行环境 / 本地后端'), 'Mission opens existing execution settings', ui.frame);
    await ui.press('right'); await ui.press(viewport.columns === 80 ? 'enter' : 'save');
    await until(() => f.executionSaves.length === 1, 'settings save uses original service', ui.frame);
    assert.equal(f.executionSaves[0].settings.backendId, 'local-shared-gpu');
    await ui.press('esc'); await until(() => ui.frame().includes('softmax_user_requested'), 'return from execution settings keeps form', ui.frame);
    assert.match(nav.selected(), /执行后端/u); assert.match(ui.frame(), /仅生成/u, 'pending setting must not change current Mission execution');

    await nav.go('configurationAgent', /Agent/u); await ui.press('enter');
    await until(() => ui.frame().includes('Agent 设置'), 'Mission opens original Agent settings', ui.frame);
    await ui.press('right'); await ui.press('\u0013'); await until(() => f.agentSaves.length === 1, 'Agent setting saves', ui.frame);
    await ui.press('esc'); await until(() => ui.frame().includes('softmax_user_requested'), 'Agent settings return keeps form', ui.frame);
    assert.match(nav.selected(), /Agent/u);

    await nav.open('configurationSemantics', 'semantics', /语义/u);
    assert.ok(nav.fields().includes('semanticMath')); assert.match(ui.frame(), /语义/u);
    await nav.closeTo('configurationSemantics'); assert.match(nav.selected(), /语义/u);
    await nav.open('configurationShapes', 'shapes', /shape|性能场景/iu);
    assert.ok(nav.fields().includes('shapeAdd')); await nav.closeTo('configurationShapes');

    await nav.toggle('tests'); assert.ok(nav.fields().includes('seed'));
    assert.ok(!nav.fields().includes('sourceFiles')); assert.ok(!nav.fields().includes('timeBudget'), 'test details do not expand other groups');
    assert.ok(!nav.fields().some(field => ['mode', 'profileId'].includes(field)), 'expanded advanced fields still contain no example selector');
    await nav.text('seed', '91', /种子/u); await nav.toggle('submit'); await nav.text('timeBudget', '1800000', /预算/u); await nav.goalRelative('25');
    await nav.go('language', /语言/u); await ui.press('right'); assert.match(nav.selected(), /CUDA|cuda/u); await ui.press('left');
    await nav.go('target', /硬件/u); await ui.press('right'); assert.match(nav.selected(), /C500/u); await ui.press('left');
    await nav.toggle('tests'); assert.ok(!nav.fields().includes('seed')); assert.ok(nav.fields().includes('timeBudget'), 'other group remains expanded');
    await nav.toggle('tests'); await nav.go('seed', /种子/u); assert.match(nav.selected(), /91/u, 'advanced collapse keeps typed value');
    await nav.go('configurationBackend', /执行后端/u); await ui.press('enter'); await until(() => ui.frame().includes('执行环境 / 本地后端'), 'settings remains reachable while advanced is open', ui.frame);
    await ui.press('esc'); await nav.go('seed', /种子/u); assert.match(nav.selected(), /91/u, 'settings return keeps advanced expansion and focus navigation');
    await nav.toggle('tests'); await nav.toggle('submit');

    await nav.open('configurationReview', 'review', /检查|提交/u); await nav.go('reviewSubmit', /确认提交/u); await ui.press('enter');
    assert.deepEqual(f.forbidden, [], 'operator and optimization defaults do not authorize a semantic-free Mission');
    assert.match(ui.frame(), /必填|待处理|输入|语义/u);
    await ui.press('save'); await until(() => f.savedDrafts.length === 1, 'incomplete form can save as editable draft', ui.frame);
    const saved = f.savedDrafts[0];
    assert.equal(saved.operator, 'softmax_user_requested'); assert.equal(saved.execution, 'generate-only');
    assert.equal(saved.seed, '91'); assert.equal(saved.timeBudget, '1800000'); assert.equal(saved.goalPreset, 'relative');
    assert.equal(saved.goalValue, '25'); assert.match(saved.goal, /25%/u);
    assert.equal(saved.target, 'nvidia-gpu'); assert.equal(saved.language, 'pytorch-python');
    for (const key of ['semanticInputs', 'semanticOutputs', 'semanticMath', 'semanticConstraints', 'semanticBoundaries']) assert.equal(saved[key], '', `UI did not invent ${key}`);
    assert.deepEqual(saved.benchmarkShapes, []);
    assert.ok(!Object.hasOwn(saved, 'advancedGroups'), 'presentation state is not persisted as Mission content');
    assert.deepEqual(f.forbidden, []);

    // Independent explicit semantics make a valid serialization fixture. Defaults
    // are checked as real numeric Mission/testSpec values, never as UI strings.
    const spec = missionSpecificationFromForm({ ...saved, sourceMode: 'repository', repository: path.resolve('fixture-source'), baselineMode: 'file', baselineFile: 'oracle.py',
      semanticInputs: 'x:float32[N]@contiguous', semanticOutputs: 'y:float32[N]@contiguous', semanticMath: 'y=x',
      semanticConstraints: 'preserve dtype', semanticBoundaries: 'N=0 returns empty',
      benchmarkShapes: [{ name: 'primary', dims: { N: '1024' } }], primaryProfile: 'primary' });
    assert.deepEqual(spec.hardware, ['nvidia-gpu']); assert.equal(spec.implementation.language, 'pytorch-python');
    assert.equal(spec.missionBudgetMs, 1800000); assert.equal(spec.objective.mode, 'threshold'); assert.equal(spec.objective.targetRelativeImprovement, 0.25);
    assert.equal(spec.testMatrix.testSpec.generation.seed, 91); assert.equal(spec.testMatrix.testSpec.correctness.requestedCases, 24);
    assert.deepEqual(spec.testMatrix.testSpec.correctness.requiredCategories, ['minimal', 'representative', 'boundary', 'ragged']);
    assert.deepEqual({ warmup: spec.testMatrix.testSpec.benchmark.warmup, repeats: spec.testMatrix.testSpec.benchmark.repeats,
      settleTolerance: spec.testMatrix.testSpec.benchmark.settleTolerance, maxSettlements: spec.testMatrix.testSpec.benchmark.maxSettlements },
    { warmup: 50, repeats: 200, settleTolerance: 0.02, maxSettlements: 8 });
  } finally { await ui.close(); }
}

const oldBlank = createMissionDraft({ recommendedTests: false });
for (const field of ['target', 'language', 'goal', 'timeBudget', 'seed', 'requestedCases', 'warmup', 'repeats']) assert.equal(oldBlank[field], '', `legacy blank remains blank: ${field}`);
const oldCustom = { ...oldBlank, operator: 'old_custom', target: 'C500', language: 'mxmaca-cpp-extension', execution: 'start',
  goal: 'keep original custom goal', goalPreset: 'custom', goalCustom: 'keep original custom goal', timeBudget: '7200000', seed: '83', requestedCases: '73',
  warmup: '7', repeats: '19', settleTolerance: '0.1', maxSettlements: '3', measurementTier: 'custom', targetArchitecture: 'vendor_arch_original' };
for (const old of [oldBlank, oldCustom]) {
  const f = fixture(old), ui = await mount(f.services); const original = copy(old);
  try {
    await ui.press('1'); await ui.press('enter'); await until(() => ui.frame().includes('继续配置任务'), 'retained draft opens', ui.frame);
    assert.equal(JSON.stringify(f.state), f.retainedState, 'opening retained draft writes no state');
    await ui.press('enter'); await until(() => ui.frame().includes('执行环境 / 本地后端'), 'old draft can visit settings', ui.frame);
    await ui.press('esc'); await ui.press('save'); await until(() => f.savedDrafts.length === 1, 'retained draft saves', ui.frame);
    const saved = f.savedDrafts[0];
    for (const [key, value] of Object.entries(original)) assert.deepEqual(saved[key], value, `old draft field is not overwritten: ${key}`);
    assert.equal(saved.draftId, 'DRAFT_OLD'); assert.equal(saved.draftRevision, 7); assert.deepEqual(f.forbidden, []);
  } finally { await ui.close(); }
}

console.log(`[mission-simple-flow-tui] real App: backend/Agent first, production-only simple creation, settings return preservation, explicit advanced collapse, editable defaults with numeric serialization, semantic-free refusal, and old-draft preservation passed (${Math.round(performance.now() - started)}ms); no Runtime/model/GPU`);
