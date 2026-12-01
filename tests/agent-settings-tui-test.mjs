import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { render } from 'ink';
import { App } from '../tools/local-c500-tester/app.mjs';
import { AgentSettings } from '../tools/local-c500-tester/components/AgentSettings.mjs';
import { displayWidth } from '../tools/local-c500-tester/components/chrome.mjs';

const delay = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const keys = { right: '\u001b[C', down: '\u001b[B', up: '\u001b[A', clear: '\u0015', save: '\u0013', refresh: '\u0012', esc: '\u001b', enter: '\r' };
const initial = { mode: 'claude-code', claudeModel: '', codexModel: '', codexReasoningEffort: '' };
let document = { settings: { ...initial }, revision: 'r1', effective: { ...initial, claudeModel: 'host-model' }, restartRequired: false, editable: true, disabledReason: null };
let saves = [], loads = 0, fault = null;
const mission = { id: 'MIS_SETTINGS', title: 'Settings Mission', status: 'ready' };
const snapshot = { state: { activeMissionId: mission.id, missions: [mission], missionPaused: true }, mission, health: {}, tasks: [] };
const services = {
  loadTuiState: async () => structuredClone(snapshot),
  selectMission: async () => ({ state: snapshot.state }),
  loadAgentSettings: async () => { loads += 1; return structuredClone(document); },
  saveAgentSettings: async request => {
    saves.push(structuredClone(request));
    if (fault) throw Object.assign(new Error(fault.message), { status: fault.status });
    assert.equal(request.expectedRevision, document.revision);
    document = { ...document, settings: { ...request.settings }, revision: `r${saves.length + 1}`, restartRequired: true };
    return structuredClone(document);
  },
};
const makeUi = (component, columns = 80, rows = 12) => {
  let frame = '';
  const writes = [];
  const output = new Writable({ write(chunk, _encoding, done) {
    const value = String(chunk); writes.push(value);
    if (value.includes('Acagemm')) frame = stripVTControlCharacters(value).trimEnd();
    done();
  } });
  Object.assign(output, { columns, rows, isTTY: false });
  const input = new PassThrough();
  Object.assign(input, { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
  const ui = render(component, { stdout: output, stderr: output, stdin: input, patchConsole: false, exitOnCtrlC: false });
  return { ui, writes, frame: () => frame, async press(value) { input.write(keys[value] || value); await delay(55); },
    async close() { ui.unmount(); await delay(10); ui.cleanup(); } };
};
process.env.OPERATOR_TUI_REFRESH_MS = '1000';
const app = makeUi(React.createElement(App, { services }));
try {
  await delay(75);
  assert.match(app.frame(), /\[S\] 设置/);
  await app.press('s');
  assert.match(app.frame(), /Agent 设置/);
  assert.match(app.frame(), /当前请求：Claude Code · host-model/);
  await app.press('right');
  assert.match(app.frame(), /Codex CLI/);
  await app.press('down');
  await app.press('temporary-model');
  await app.press('clear');
  assert.match(app.frame(), /空：继承宿主\/CLI 默认/);
  await app.press('requested-q-model');
  await delay(1100);
  assert.match(app.frame(), /requested-q-model/, 'background snapshots cannot replace unsaved input');
  assert.equal(loads, 1, 'background state refresh does not reload settings');
  await app.press('down');
  for (let index = 0; index < 5; index += 1) await app.press('right');
  assert.match(app.frame(), /high/);
  await app.press('save');
  assert.deepEqual(saves[0], { settings: { mode: 'codex-cli', claudeModel: '', codexModel: 'requested-q-model', codexReasoningEffort: 'high' }, expectedRevision: 'r1' });
  assert.match(app.frame(), /已保存。按 Q 退出，再次打开后生效/);
  assert.match(app.frame(), /当前请求：Claude Code · host-model/, 'saved backend must not appear as effective before restart');
  await app.press('esc');
  await app.press('s');
  await app.press('down');
  assert.match(app.frame(), /requested-q-model/, 'reopening reads saved settings');
  await app.press('clear');
  await app.press('retry-model');
  fault = { status: 503, message: 'service unavailable' };
  await app.press('save');
  assert.match(app.frame(), /保存失败/);
  assert.match(app.frame(), /retry-model/, 'failed save keeps edited value');
  fault = { status: 409, message: 'configuration changed' };
  await app.press('save');
  assert.match(app.frame(), /Ctrl\+R 刷新后重试/);
  const conflictCount = saves.length;
  await app.press('save');
  assert.equal(saves.length, conflictCount, '409 requires explicit refresh before another save');
  document = { ...document, revision: 'external-r2', settings: { ...document.settings, claudeModel: 'other-window-model' } };
  await app.press('refresh');
  assert.match(app.frame(), /retry-model/, 'explicit refresh preserves dirty value');
  fault = null;
  await app.press('save');
  assert.equal(saves.at(-1).expectedRevision, 'external-r2');
  assert.equal(saves.at(-1).settings.claudeModel, 'other-window-model', 'refresh incorporates untouched external values');
  await app.press('esc');
  await app.press('s');
  await app.press('down');
  await app.press('clear');
  await app.press('save');
  assert.equal(saves.at(-1).settings.codexModel, '', 'empty model is an explicit persisted default choice');
  await app.press('esc');
  await app.press('s');
  await app.press('down');
  await app.press('discard-me');
  const beforeCancel = saves.length;
  await app.press('esc');
  assert.equal(saves.length, beforeCancel, 'Esc cancels without a write');
  await app.press('s');
  await app.press('down');
  assert.doesNotMatch(app.frame(), /discard-me/);
  await app.press('esc');
  document = { ...document, editable: false, disabledReason: '受管连接为只读' };
  await app.press('s');
  assert.match(app.frame(), /只读：受管连接为只读/);
  await app.press('down');
  await app.press('cannot-edit');
  await app.press('save');
  assert.equal(saves.length, beforeCancel, 'read-only settings reject writes and typing');
  assert.doesNotMatch(app.frame(), /cannot-edit/);
  await app.press('esc');
  await app.press('1');
  await app.press('s');
  assert.match(app.frame(), /Agent 设置/, 'Mission list exposes the settings shortcut');
  await app.press('esc');
  assert.match(app.frame(), /选择要进入的任务/, 'Esc returns to the original list');
  await app.press('enter');
  await app.press('save');
  assert.match(app.frame(), /Agent 设置/, 'workspace Ctrl+S opens settings instead of stop');
  await app.press('esc');
  assert.match(app.frame(), /Settings Mission/);
} finally { await app.close(); }

for (const [columns, rows] of [[80, 12], [40, 12], [64, 16], [120, 30]]) {
  const ui = makeUi(React.createElement(AgentSettings, {
    document, settings: { ...document.settings, codexModel: 'long-model-id-'.repeat(20) }, fieldIndex: 1,
    viewport: { columns, rows }, message: '输入已保留，请核对后保存。',
  }), columns, rows);
  await delay(60);
  const lines = ui.frame().split('\n');
  assert.ok(lines.length <= rows - 1, `settings fit ${columns}x${rows}: ${lines.length} lines`);
  assert.ok(lines.every(line => displayWidth(line) <= columns), `CJK-aware lines fit ${columns} columns`);
  assert.match(ui.frame(), /Ctrl\+S/);
  assert.match(ui.frame(), /Esc/);
  assert.match(ui.frame(), /模型 ID/);
  await ui.close();
}
console.log('[agent-settings-tui] actual Ink keys passed: entry, backend/model/reasoning, empty defaults, save/reopen, conflict refresh, failure retention, cancel, readonly and bounded viewports; no model or hardware calls');
