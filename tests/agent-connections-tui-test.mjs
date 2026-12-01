import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { render } from 'ink';
import { App } from '../tools/local-c500-tester/app.mjs';
import { AgentConnections } from '../tools/local-c500-tester/components/AgentConnections.mjs';
import { agentConnectionInput, agentConnectionMask, createAgentConnectionsState } from '../tools/local-c500-tester/agent-connections-form.mjs';
import { displayWidth } from '../tools/local-c500-tester/components/chrome.mjs';

const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const keys = { enter: '\r', esc: '\u001b', down: '\u001b[B', up: '\u001b[A', pageDown: '\u001b[6~', clear: '\u0015', settings: '\u0013' };
const providers = [
  { id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com', customBaseUrl: false },
  { id: 'anthropic', name: 'Anthropic', baseUrl: 'https://api.anthropic.com', customBaseUrl: false },
  { id: 'anthropic-compatible', name: 'Anthropic 兼容服务', baseUrl: '', customBaseUrl: true },
];
const models = Array.from({ length: 18 }, (_, index) => ({ id: `model-${index}`, name: `Model ${String(index).padStart(2, '0')}` }));
const secret = 'sk-private-tui-key-123456789';
const secret2 = 'sk-private-compatible-key-987654';
let document = { providers, connections: [], editable: true, disabledReason: null };
let connectFault = null, refreshFault = null, selectFault = null, applied = true;
let loads = 0, settingsLoads = 0, connects = [], refreshes = [], selections = [];
const initialSettings = { mode: 'claude-code', claudeModel: '', codexModel: '', codexReasoningEffort: '' };
const mission = { id: 'MIS_CONNECTIONS', title: 'Connection Mission', status: 'ready' };
const snapshot = { state: { activeMissionId: mission.id, missions: [mission], missionPaused: true }, mission, health: {}, tasks: [] };
const services = {
  loadTuiState: async () => structuredClone(snapshot),
  selectMission: async () => ({ state: snapshot.state }),
  loadAgentConnections: async () => { loads += 1; return structuredClone(document); },
  connectAgentProvider: async request => {
    connects.push(structuredClone(request));
    if (connectFault) throw Object.assign(new Error(`${secret} https://bad.invalid/?api_key=${secret}`), { status: connectFault });
    const connection = { id: `CON_${request.providerId}`, providerId: request.providerId,
      name: providers.find(item => item.id === request.providerId).name,
      baseUrl: request.baseUrl || providers.find(item => item.id === request.providerId).baseUrl,
      hasApiKey: true, models, lastCheckedAt: '2026-10-26T10:00:00Z' };
    document = { ...document, connections: [...document.connections.filter(item => item.id !== connection.id), connection] };
    return structuredClone(connection);
  },
  refreshAgentConnectionModels: async id => {
    refreshes.push(id);
    if (refreshFault) throw Object.assign(new Error(secret), { status: refreshFault });
    return structuredClone(document.connections.find(item => item.id === id));
  },
  useAgentConnectionModel: async request => {
    selections.push(structuredClone(request));
    if (selectFault) throw new Error(secret);
    return { agentSettings: { settings: { ...initialSettings, connectionId: request.connectionId, claudeModel: request.modelId } }, applied, pendingReason: applied ? undefined : 'active-mission' };
  },
  loadAgentSettings: async () => {
    settingsLoads += 1;
    return { settings: initialSettings, effective: initialSettings, revision: 'r1', restartRequired: false, editable: true };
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
  return { frame: () => frame, writes, async press(value) { input.write(keys[value] || value); await delay(55); },
    async close() { ui.unmount(); await delay(10); ui.cleanup(); } };
};

assert.equal(agentConnectionInput('', `ab\u001b[31mcd\n\t\u0000ef`, {}, 4096), 'abcdef', 'paste strips ANSI and terminal controls');
assert.equal(agentConnectionInput('', 'a'.repeat(5000), {}, 4096).length, 4096, 'API Key input is bounded');
assert.equal(agentConnectionInput('abc', 'u', { ctrl: true }, 4096), '');
assert.doesNotMatch(agentConnectionMask(secret), /private/);

process.env.OPERATOR_TUI_REFRESH_MS = '1000';
const app = makeUi(React.createElement(App, { services }));
try {
  await delay(90);
  assert.match(app.frame(), /\[S\] 设置/, 'compact home keeps the settings shortcut visible');
  await app.press('s');
  assert.match(app.frame(), /模型与服务/);
  assert.match(app.frame(), /› DeepSeek/, 'first-time selection defaults to DeepSeek');
  await app.press('enter');
  assert.match(app.frame(), /API Key/);
  assert.doesNotMatch(app.frame(), /服务地址/, 'built-in endpoints need no manual URL');
  await app.press(secret);
  assert.match(app.frame(), /••••/);
  assert.doesNotMatch(app.frame(), new RegExp(secret));
  await app.press('enter');
  connectFault = 401;
  await app.press('enter');
  assert.match(app.frame(), /连接失败/);
  assert.match(app.frame(), /输入已保留/);
  assert.match(app.frame(), /••••/);
  assert.equal(connects.length, 1);
  connectFault = null;
  await app.press('enter');
  assert.equal(connects.length, 2, 'Enter explicitly retries after failure');
  assert.deepEqual(connects[1], { providerId: 'deepseek', apiKey: secret });
  assert.match(app.frame(), /模型目录已读取/);
  assert.match(app.frame(), /Model 00/);
  await app.press('pageDown');
  assert.match(app.frame(), /Model 04/, 'model picker pages with physical keyboard input');
  await app.press('Model 12');
  assert.match(app.frame(), /Model 12/);
  assert.doesNotMatch(app.frame(), /Model 00/);
  selectFault = true;
  await app.press('enter');
  assert.match(app.frame(), /选择模型失败/);
  assert.match(app.frame(), /Model 12/, 'failed selection retains search');
  selectFault = null;
  await app.press('enter');
  assert.deepEqual(selections.at(-1), { connectionId: 'CON_deepseek', modelId: 'model-12' });
  assert.match(app.frame(), /已应用/);
  assert.doesNotMatch(app.frame(), /推理成功|生成成功/);
  await app.press('esc');
  await app.press('clear');
  const refreshCount = refreshes.length;
  await delay(1100);
  assert.equal(refreshes.length, refreshCount, 'background runtime snapshots never probe a provider');
  refreshFault = 403;
  await app.press('R');
  assert.match(app.frame(), /刷新模型失败/);
  refreshFault = null;
  await app.press('R');
  assert.match(app.frame(), /模型目录已刷新/);
  assert.equal(refreshes.length, refreshCount + 2);
  await app.press('esc');
  assert.match(app.frame(), /已连接/);
  const beforeCached = connects.length;
  await app.press('enter');
  assert.match(app.frame(), /Model 00/);
  assert.equal(connects.length, beforeCached, 'connected entry opens cached model list');
  applied = false;
  await app.press('enter');
  assert.match(app.frame(), /已保存 · 重开后生效/);
  await app.press('enter');
  await app.press('A');
  assert.match(app.frame(), /Agent 设置/);
  assert.equal(settingsLoads, 1);
  await app.press('esc');
  assert.match(app.frame(), /模型与服务/, 'advanced Esc returns to provider hub');
  await app.press('兼容');
  assert.match(app.frame(), /Anthropic 兼容服务/);
  assert.doesNotMatch(app.frame(), /› DeepSeek/);
  await app.press('enter');
  await app.press(secret2);
  await app.press('enter');
  await app.press('https://models.company.test/v1');
  await app.press('enter');
  await app.press('enter');
  assert.deepEqual(connects.at(-1), { providerId: 'anthropic-compatible', apiKey: secret2, baseUrl: 'https://models.company.test/v1' });
  await app.press('esc');
  await app.press('esc');
  assert.match(app.frame(), /从一个任务开始/);
  document = { ...document, editable: false, disabledReason: '受管运行时' };
  await app.press('s');
  assert.match(app.frame(), /只读：受管运行时/);
  const readOnlyCalls = [connects.length, refreshes.length, selections.length];
  await app.press('Anthropic');
  await app.press('enter');
  assert.doesNotMatch(app.frame(), /粘贴 API Key/);
  await app.press('esc');
  await app.press('clear');
  await app.press('DeepSeek');
  await app.press('enter');
  assert.match(app.frame(), /Model 00/);
  await app.press('enter');
  await app.press('R');
  assert.deepEqual([connects.length, refreshes.length, selections.length], readOnlyCalls, 'readonly blocks connect, refresh with key, and save');
  await app.press('esc');
  await app.press('esc');
  await app.press('1');
  await app.press('s');
  assert.match(app.frame(), /模型与服务/, 'Mission list S opens new hub');
  await app.press('esc');
  await app.press('enter');
  await app.press('settings');
  assert.match(app.frame(), /模型与服务/, 'workspace Ctrl+S opens new hub');
  assert.ok(loads >= 3);
  assert.ok(app.writes.every(frame => !frame.includes(secret) && !frame.includes(secret2)), 'API keys never appear in any rendered frame or error');
} finally { await app.close(); }

for (const [columns, rows] of [[80, 12], [40, 12], [64, 16], [120, 30]]) {
  const base = { ...createAgentConnectionsState(document), connection: document.connections[0], providerId: 'anthropic-compatible',
    apiKey: secret, baseUrl: 'https://内部模型服务.example.test/v1', fieldIndex: 1 };
  for (const step of ['providers', 'connect', 'models', 'result']) {
    const state = { ...base, step, result: { applied: false, modelName: '内部模型目录中的显示名称'.repeat(10) } };
    const ui = makeUi(React.createElement(AgentConnections, { state, viewport: { columns, rows } }), columns, rows);
    await delay(65);
    const lines = ui.frame().split('\n');
    assert.ok(lines.length <= rows - 1, `${step} fits ${columns}x${rows}: ${lines.length} lines`);
    assert.ok(lines.every(line => displayWidth(line) <= columns), `${step} uses CJK-aware width at ${columns}`);
    assert.match(ui.frame(), /Esc/, `${step} keeps cancel visible`);
    assert.match(ui.frame(), /Enter/, `${step} keeps confirm visible`);
    assert.ok(ui.writes.every(frame => !frame.includes(secret)), `${step} never renders secret`);
    await ui.close();
  }
}
console.log('[agent-connections-tui] real Ink keys passed: provider/model search and paging, masked keys, retry, custom URL, cached connections, immediate/pending status, advanced return, readonly and bounded viewports; no network/model/hardware calls');
