import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { render } from 'ink';
import { App } from '../tools/local-c500-tester/app.mjs';
import { ExecutionSettings } from '../tools/local-c500-tester/components/ExecutionSettings.mjs';
import { createExecutionSettingsState } from '../tools/local-c500-tester/execution-settings-form.mjs';
import { createMissionDraft } from '../tools/local-c500-tester/mission-form.mjs';
import { missionSpecificationFromForm } from '../tools/local-c500-tester/mission-spec.mjs';

const copy = value => structuredClone(value), delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const cpu = 'C:/env/cpu/python.exe', cuda = 'C:/env/cuda/python.exe';
let document = { settings: { backendId: 'generate-only', pythonExecutable: '' }, revision: 4,
  effective: { backendId: 'generate-only', pythonExecutable: '', hardwareDisabled: true, configurationDigest: null },
  editable: true, disabledReason: null, restartRequired: false, candidates: [{ label: 'CPU Python', pythonExecutable: cpu }, { label: 'CUDA Python', pythonExecutable: cuda }],
  capabilities: { hardwareDisabled: true, disabledReason: '当前试用入口禁用硬件执行', implementedLanguages: ['pytorch-python', 'cuda-cpp-extension', 'triton'], qualificationLanguages: ['triton'] } };
const mission = { id: 'MIS_EXECUTION_SETTINGS', title: 'Existing task', executionMode: 'iterate', status: 'ready' };
const snapshot = { state: { activeMissionId: mission.id, missions: [mission], missionPaused: true }, mission, health: {}, tasks: [] };
const saves = [], inspections = [];
let fault = null, stopped = 0, published = 0;
const inspect = pythonExecutable => ({ pythonExecutable: pythonExecutable || cpu, pythonVersion: '3.11.9',
  torch: { installed: true, version: pythonExecutable === cuda ? '2.6.0+cu124' : '2.6.0+cpu', cudaVersion: pythonExecutable === cuda ? '12.4' : null, cudaBuild: pythonExecutable === cuda },
  triton: { installed: false, version: null }, compiler: { available: false, path: null }, metadataOnly: true });
const services = {
  loadTuiState: async () => copy(snapshot), selectMission: async () => ({ state: copy(snapshot.state) }),
  loadAgentConnections: async () => ({ editable: true, providers: [{ id: 'fixture', name: 'Fixture Provider', baseUrl: 'https://fixture.invalid' }], connections: [] }),
  loadExecutionSettings: async () => copy(document),
  inspectExecutionSettings: async body => { inspections.push(copy(body)); return inspect(body.pythonExecutable); },
  saveExecutionSettings: async body => {
    saves.push(copy(body));
    if (fault) throw Object.assign(new Error(fault.message), fault);
    assert.equal(body.expectedRevision, document.revision);
    if (body.settings.backendId === 'local-shared-gpu' && document.capabilities.hardwareDisabled) throw Object.assign(new Error('硬件执行已禁用'), { code: 'EXECUTION_HARDWARE_DISABLED', status: 409 });
    if (body.settings.backendId === 'local-shared-gpu' && body.settings.pythonExecutable !== cuda) throw Object.assign(new Error('所选解释器为 CPU-only PyTorch'), { code: 'EXECUTION_TORCH_CUDA_REQUIRED', status: 409 });
    document = { ...document, settings: copy(body.settings), revision: document.revision + 1, restartRequired: true };
    return copy(document);
  },
  stopProductionRuntime: async () => { stopped++; },
  publishMissionDraft: async () => { published++; throw new Error('Settings must never publish a Mission'); },
};
const keys = { right: '\u001b[C', left: '\u001b[D', down: '\u001b[B', up: '\u001b[A', tab: '\t', enter: '\r', esc: '\u001b', refresh: '\u0012', clear: '\u0015', page: '\u001b[6~' };
const mount = async (element, columns = 110, rows = 30) => {
  let frame = '';
  const output = new Writable({ write(chunk, _encoding, done) {
    const value = stripVTControlCharacters(String(chunk));
    if (value.includes('Acagemm')) frame = value.trimEnd();
    if (/ERROR|TypeError|ReferenceError/u.test(value)) process.stderr.write(value);
    done();
  } });
  Object.assign(output, { columns, rows, isTTY: false });
  const input = new PassThrough(); Object.assign(input, { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
  const instance = render(element, { stdout: output, stderr: output, stdin: input, patchConsole: false, exitOnCtrlC: false });
  await delay(90);
  return { frame: () => frame, async press(value) { input.write(keys[value] || value); await delay(70); }, async close() { instance.unmount(); await delay(10); instance.cleanup(); } };
};

const ui = await mount(React.createElement(App, { services }));
try {
  await ui.press('s'); assert.match(ui.frame(), /\[Shift\+E\] 执行环境/u);
  await ui.press('E'); assert.match(ui.frame(), /执行环境 \/ 本地后端/u);
  assert.match(ui.frame(), /当前：仅生成候选 · 无需 Python/u);
  assert.match(ui.frame(), /硬件执行已禁用/u);
  await ui.press('right'); await ui.press('down'); await ui.press('right');
  assert.match(ui.frame(), /C:\/env\/cpu\/python.exe/u);
  await ui.press('tab'); await ui.press('I');
  assert.deepEqual(inspections.at(-1), { pythonExecutable: cpu });
  assert.match(ui.frame(), /CPU-only PyTorch 2.6.0\+cpu/u);
  assert.match(ui.frame(), /缺少 Triton/u); assert.match(ui.frame(), /缺少主机编译器/u);
  assert.match(ui.frame(), /尚未完成 GPU 实测准入/u);
  await ui.press('tab'); await ui.press('enter');
  assert.match(ui.frame(), /保存失败.*硬件执行已禁用/u);
  assert.equal(document.revision, 4);
  document = { ...document, capabilities: { ...document.capabilities, hardwareDisabled: false, disabledReason: null },
    effective: { ...document.effective, hardwareDisabled: false } };
  await ui.press('refresh'); await ui.press('enter');
  assert.match(ui.frame(), /保存失败.*CPU-only/u);
  await ui.press('up'); await ui.press('up'); await ui.press('right');
  assert.match(ui.frame(), /C:\/env\/cuda\/python.exe/u);
  await ui.press('tab'); await ui.press('I');
  assert.match(ui.frame(), /PyTorch 2.6.0\+cu124/u);
  await ui.press('tab'); await ui.press('enter');
  assert.match(ui.frame(), /已保存；退出后重开生效/u);
  assert.match(ui.frame(), /当前：仅生成候选/u, 'saved backend must not be shown as effective before restart');
  assert.equal(document.settings.backendId, 'local-shared-gpu');
  assert.equal(document.settings.pythonExecutable, cuda);
  assert.equal(stopped, 0, 'saving settings never restarts an occupied Runtime');
  fault = { code: 'EXECUTION_SETTINGS_REVISION_CONFLICT', status: 409, message: '执行环境已更新' };
  await ui.press('enter'); assert.match(ui.frame(), /输入已保留/u);
  const before = saves.length; await ui.press('enter'); assert.equal(saves.length, before);
  fault = null; await ui.press('refresh');
  assert.match(ui.frame(), /C:\/env\/cuda\/python.exe/u);
  await ui.press('esc'); await ui.press('enter'); await ui.press('E');
  assert.match(ui.frame(), /API Key/u);
  assert.doesNotMatch(ui.frame(), /执行环境 \/ 本地后端/u, 'E remains credential input while connecting');
  await ui.press('esc'); await ui.press('esc'); await ui.press('p');
  for (let index = 0; index < 3; index++) await ui.press('page');
  assert.match(ui.frame(), /仅生成候选/u, 'only a new form picks the effective generate-only default');
  assert.equal(snapshot.mission.executionMode, 'iterate');
  assert.equal(published, 0);
} finally { await ui.close(); }

for (const [columns, rows] of [[80, 12], [100, 16], [110, 30]]) {
  const readonly = { ...document, effective: { ...document.effective, backendId: 'local-shared-gpu', pythonExecutable: '' }, editable: false, disabledReason: '固定运行实例只读' };
  const state = { ...createExecutionSettingsState(readonly), inspection: inspect(cpu) };
  const panel = await mount(React.createElement(ExecutionSettings, { state, viewport: { columns, rows } }), columns, rows);
  try { assert.ok(panel.frame().split('\n').length <= rows - 1); assert.match(panel.frame(), /Esc/u); assert.match(panel.frame(), /只读/u); assert.match(panel.frame(), /自动解析（检查查看实际路径）/u); assert.doesNotMatch(panel.frame(), /无需 Python/u); }
  finally { await panel.close(); }
}

// The paid reference path must fail before intake/project mutation or Agent
// dispatch when the host disables hardware. All API ports here are injected.
const previousHardware = process.env.OPERATOR_HARDWARE_DISABLED;
process.env.OPERATOR_HARDWARE_DISABLED = '1';
const guarded = await import(`../tools/local-c500-tester/production-api.mjs?execution-ui-guard=${Date.now()}`);
const launchIdentity = { configurationDigest: 'execution-digest', hardwareDisabled: false };
const matchingHealth = { __bridge: { executionConfigurationDigest: 'execution-digest' }, testBackend: { hardwareDisabled: false } };
assert.equal(guarded.executionRuntimeIdentityMatches(matchingHealth, launchIdentity), true);
assert.equal(guarded.executionRuntimeIdentityMatches({ ...matchingHealth, __bridge: { executionConfigurationDigest: 'old-digest' } }, launchIdentity), false, 'reuse and child readiness reject the wrong Python/configuration');
assert.equal(guarded.executionRuntimeIdentityMatches({ ...matchingHealth, testBackend: { hardwareDisabled: true } }, launchIdentity), false, 'reuse and child readiness reject another hardware policy');
assert.equal(guarded.executionRuntimeIdentityMatches({ testBackend: {} }, launchIdentity), false, 'saved settings require the configuration receipt');
assert.equal(guarded.executionRuntimeIdentityMatches({ testBackend: {} }, { configurationDigest: null, hardwareDisabled: true }), true, 'legacy health without saved settings stays compatible');
assert.equal(guarded.executionRuntimeIdentityMatches({ testBackend: { hardwareDisabled: false } }, { configurationDigest: null, hardwareDisabled: true }), false, 'explicit legacy hardware policy must still match');
if (previousHardware === undefined) delete process.env.OPERATOR_HARDWARE_DISABLED; else process.env.OPERATOR_HARDWARE_DISABLED = previousHardware;
const form = { ...createMissionDraft(), operator: 'affine', goal: 'preserve affine semantics', language: 'pytorch-python', target: 'nvidia-gpu', execution: 'start',
  semanticInputs: 'x:float32[N]@contiguous', semanticOutputs: 'y:float32[N]@contiguous', semanticMath: 'y = x + 1',
  semanticConstraints: 'preserve dtype', semanticBoundaries: 'empty returns empty', requiredProfiles: 'primary', primaryProfile: 'primary' };
const spec = missionSpecificationFromForm(form);
const existing = { id: 'MIS_GUARDED', executionMode: 'iterate', ...spec,
  semanticSnapshot: { status: 'frozen', version: 1, digest: `sha256:${'a'.repeat(64)}` } };
let guardedPosts = 0;
guarded.api.get = async pathname => { assert.equal(pathname, '/api/state'); return { state: { activeMissionId: existing.id, missions: [existing] } }; };
guarded.api.post = async pathname => { guardedPosts++; assert.ok(pathname.endsWith('/reference/prepare')); return { state: { activeMissionId: existing.id, missions: [existing] }, referencePreparationRunId: 'RUN_ONLY_GENERATE' }; };
await assert.rejects(guarded.publishMissionDraft(form), error => error.code === 'EXECUTION_HARDWARE_DISABLED');
await assert.rejects(guarded.prepareMissionReference(), error => error.code === 'EXECUTION_HARDWARE_DISABLED');
assert.equal(guardedPosts, 0, 'iterate rejects before Agent work');
existing.executionMode = 'generate-only';
await guarded.prepareMissionReference(); assert.equal(guardedPosts, 1, 'generate-only skips Doctor even when hardware is disabled');
console.log('[execution-settings-tui] real S/E keys, Python selection, CPU/CUDA metadata, host guard, failed-save preservation, deferred settings, readonly layouts, credential E and early no-model iterate admission passed');
