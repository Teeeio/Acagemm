import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { render } from 'ink';
import { App } from '../tools/local-c500-tester/app.mjs';
import { ExecutionSettings } from '../tools/local-c500-tester/components/ExecutionSettings.mjs';
import { createExecutionSettingsState, editExecutionSettings, executionBackendOptions, executionPythonOptions } from '../tools/local-c500-tester/execution-settings-form.mjs';

const copy = structuredClone, delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const cpu = 'C:/env/cpu/python.exe', cuda = 'C:/env/cuda/python.exe';
const metadata = executable => ({ pythonExecutable: executable, pythonVersion: '3.12.8', metadataOnly: true,
  torch: { installed: true, version: executable === cuda ? '2.6.0+cu124' : '2.6.0+cpu', cudaBuild: executable === cuda, cudaVersion: executable === cuda ? '12.4' : null },
  triton: { installed: false }, compiler: { available: false } });
const catalog = { schemaVersion: 1, checkedAt: new Date().toISOString(), metadataOnly: true, truncated: false,
  backends: [{ backendId: 'generate-only', label: '仅生成候选', available: true, pythonExecutable: '', reason: null },
    { backendId: 'local-shared-gpu', label: '本机 NVIDIA GPU', available: true, pythonExecutable: cuda, reason: null }],
  environments: [cpu, cuda].map(pythonExecutable => ({ label: 'Fixture Python', pythonExecutable, inspection: metadata(pythonExecutable), available: pythonExecutable === cuda, reason: pythonExecutable === cuda ? null : 'CPU-only PyTorch' })),
  device: { available: true, devices: [{ name: 'Fixture NVIDIA', driverVersion: '000.00' }], reason: null, metadataOnly: true } };
let document = { settings: { backendId: 'generate-only', pythonExecutable: '' }, revision: 1, editable: true,
  effective: { backendId: 'generate-only', pythonExecutable: '', hardwareDisabled: false },
  candidates: [{ label: 'CPU', pythonExecutable: cpu }, { label: 'CUDA', pythonExecutable: cuda }],
  capabilities: { hardwareDisabled: false } };
let available = catalog, failure = false;
const discoveries = [], saves = [];
const services = {
  loadTuiState: async () => ({ state: { missions: [] }, mission: null, health: {}, tasks: [] }),
  loadAgentConnections: async () => ({ editable: true, providers: [], connections: [] }),
  loadExecutionSettings: async () => copy(document),
  discoverExecutionBackends: async body => {
    discoveries.push(copy(body));
    if (failure) throw new Error('设备查询失败');
    return copy(available);
  },
  saveExecutionSettings: async body => {
    saves.push(copy(body));
    document = { ...document, settings: copy(body.settings), revision: document.revision + 1, restartRequired: true };
    return copy(document);
  },
};
const keys = { right: '\u001b[C', down: '\u001b[B', enter: '\r', esc: '\u001b', refresh: '\u0012', save: '\u0013', clear: '\u0015' };
const mount = async (element, columns = 120, rows = 30) => {
  let frame = '';
  const output = new Writable({ write(chunk, _encoding, done) {
    const value = stripVTControlCharacters(String(chunk));
    if (value.includes('Acagemm')) frame = value.trimEnd();
    done();
  } });
  Object.assign(output, { columns, rows, isTTY: false });
  const input = new PassThrough(); Object.assign(input, { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
  const instance = render(element, { stdout: output, stderr: output, stdin: input, patchConsole: false, exitOnCtrlC: false });
  await delay(90);
  return { frame: () => frame, async press(value) { input.write(keys[value] || value); await delay(70); },
    async close() { instance.unmount(); await delay(10); instance.cleanup(); } };
};

const ui = await mount(React.createElement(App, { services }));
try {
  await ui.press('s'); await ui.press('E');
  assert.deepEqual(discoveries, [{ pythonExecutable: '' }], 'opening detects automatically');
  assert.match(ui.frame(), /自动检测：仅生成候选、本机 NVIDIA GPU/u);
  assert.match(ui.frame(), /显卡：Fixture NVIDIA/u);
  assert.equal(saves.length, 0, 'detection does not save settings');
  await ui.press('right');
  assert.match(ui.frame(), /Python  C:\/env\/cuda\/python.exe/u, 'GPU choice fills CUDA Python');
  await ui.press('down'); await ui.press('right');
  assert.match(ui.frame(), /Python  C:\/env\/cuda\/python.exe/u, 'CPU-only Python is excluded from GPU choices');
  await ui.press('save');
  assert.deepEqual(saves[0].settings, { backendId: 'local-shared-gpu', pythonExecutable: cuda });
  assert.match(ui.frame(), /已保存；退出后重开生效/u);
  assert.match(ui.frame(), /当前：仅生成候选/u, 'saving never claims live application');

  failure = true;
  await ui.press('clear'); await ui.press('C:/custom/python.exe'); await ui.press('I');
  // I remains text in the Python row; the inspect action is a separate field.
  await ui.press('down'); await ui.press('enter');
  assert.match(ui.frame(), /检查失败：设备查询失败/u);
  assert.match(ui.frame(), /C:\/custom\/python.exeI/u, 'failed discovery preserves edits');
  const previousSaves = saves.length;
  await ui.press('save'); assert.equal(saves.length, previousSaves, 'failed discovery cannot reuse a stale GPU list');

  failure = false;
  available = { ...catalog, backends: [catalog.backends[0], { ...catalog.backends[1], available: false, reason: '没有检测到 NVIDIA 驱动。' }],
    environments: catalog.environments.map(item => ({ ...item, available: false })),
    device: { available: false, devices: [], reason: '没有检测到 NVIDIA 驱动。', metadataOnly: true } };
  await ui.press('esc'); await ui.press('E');
  assert.match(ui.frame(), /执行方式  本机 NVIDIA GPU/u, 'unavailable saved choice is preserved for explicit correction');
  assert.match(ui.frame(), /本机 NVIDIA GPU不可用：没有检测到 NVIDIA 驱动/u);
  assert.equal(document.settings.backendId, 'local-shared-gpu');
  assert.equal(saves.length, previousSaves);
  await ui.press('right'); await ui.press('right');
  assert.match(ui.frame(), /执行方式  仅生成候选/u, 'unavailable GPU is not a selectable option');
} finally { await ui.close(); }

const state = { ...createExecutionSettingsState(document), discoverySupported: true, availability: catalog };
assert.deepEqual(executionPythonOptions(state), [cuda]);
assert.deepEqual(executionBackendOptions({ ...state, availability: available }).map(item => item.backendId), ['generate-only']);
assert.equal(editExecutionSettings({ ...state, availability: available }, '', { rightArrow: true }).state.settings.backendId, 'generate-only');
for (const [columns, rows] of [[80, 12], [100, 16], [120, 30]]) {
  const panel = await mount(React.createElement(ExecutionSettings, { state, viewport: { columns, rows } }), columns, rows);
  try { assert.ok(panel.frame().split('\n').length <= rows - 1); assert.match(panel.frame(), /Esc/u); }
  finally { await panel.close(); }
}

// App must pass discovered Agent choices to its real edit/save handlers too.
let agentDocument = { settings: { mode: 'claude-code', claudeModel: '', codexModel: '', codexReasoningEffort: '' }, revision: 1,
  effective: { mode: 'claude-code', claudeModel: '', codexModel: '', codexReasoningEffort: '' }, editable: true,
  backends: [{ id: 'claude-code', label: 'Claude Code', available: false, reason: '未安装 Claude Code', authenticationChecked: false },
    { id: 'codex-cli', label: 'Codex CLI', available: true, reason: null, authenticationChecked: false }] };
const agentSaves = [];
const agentUi = await mount(React.createElement(App, { services: { ...services,
  loadAgentSettings: async () => copy(agentDocument),
  saveAgentSettings: async body => { agentSaves.push(copy(body)); agentDocument = { ...agentDocument, settings: body.settings, revision: 2 }; return copy(agentDocument); },
} }));
try {
  await agentUi.press('s'); await agentUi.press('A');
  assert.match(agentUi.frame(), /Claude Code（不可用）/u);
  assert.match(agentUi.frame(), /未安装 Claude Code/u);
  assert.equal(agentSaves.length, 0);
  await agentUi.press('right'); await agentUi.press('right'); await agentUi.press('save');
  assert.equal(agentSaves[0].settings.mode, 'codex-cli', 'App cycles only installed Agent backends');
  assert.equal(agentDocument.settings.mode, 'codex-cli');
} finally { await agentUi.close(); }
console.log('[execution-backend-selection-tui] automatic discovery, CUDA recommendation, unavailable execution/Agent choices, failed refresh, saved-value preservation and bounded layouts passed; no model/GPU calls');
