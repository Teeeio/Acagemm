import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { render } from 'ink';
import { App } from '../tools/local-c500-tester/app.mjs';
import { agentSettingsModes, editAgentSettings } from '../tools/local-c500-tester/agent-settings-form.mjs';
import { createExecutionSettingsState, editExecutionSettings } from '../tools/local-c500-tester/execution-settings-form.mjs';
import { createMissionDraft, missionFormHint } from '../tools/local-c500-tester/mission-form.mjs';
import { operationErrorMessage, operationErrorLines } from '../tools/local-c500-tester/operation-feedback.mjs';
import { promptExistingRuntime } from '../tools/local-c500-tester/existing-runtime-prompt.mjs';
import { renderDashboardSnapshot, renderPublishSnapshot } from '../tools/local-c500-tester/tui-state.mjs';
import { renderWorkflowSummary } from '../tools/local-c500-tester/workflow-summary.mjs';

assert.deepEqual(agentSettingsModes.map(item => item.value), ['claude-code', 'codex-cli']);
let agent = { mode: 'claude-code', claudeModel: '', codexModel: '', codexReasoningEffort: '' };
const agentChoices = [];
for (let index = 0; index < 4; index++) {
  agent = editAgentSettings({ settings: agent, fieldIndex: 0, key: { rightArrow: true } }).settings;
  agentChoices.push(agent.mode);
}
assert.deepEqual(agentChoices, ['codex-cli', 'claude-code', 'codex-cli', 'claude-code']);
let execution = createExecutionSettingsState();
const executionChoices = [];
for (let index = 0; index < 4; index++) {
  execution = editExecutionSettings(execution, '', { rightArrow: true }).state;
  executionChoices.push(execution.settings.backendId);
}
assert.deepEqual(executionChoices, ['local-shared-gpu', 'generate-only', 'local-shared-gpu', 'generate-only']);
const draft = createMissionDraft();
assert.match(missionFormHint({ ...draft, target: 'nvidia-gpu' }, 'language'), /NVIDIA.*PyTorch.*CUDA C\+\+.*Triton/u);
assert.doesNotMatch(missionFormHint({ ...draft, target: 'nvidia-gpu' }, 'language'), /C500|C550|910B|MXMACA|Ascend/u);
assert.match(missionFormHint({ ...draft, target: 'C500' }, 'language'), /沐曦.*MXMACA/u);
assert.match(missionFormHint({ ...draft, target: 'Ascend910B' }, 'language'), /昇腾.*Ascend C\+\+/u);
assert.match(missionFormHint({ ...draft, target: '' }, 'language'), /先选择目标硬件/u);
assert.match(missionFormHint({ ...draft, mode: 'fixed-example' }, 'language'), /C550/u);
assert.match(renderPublishSnapshot(draft), /^Acagemm ·/u);
assert.doesNotMatch(renderWorkflowSummary(), /C500|C550/u, 'missing data must not invent a C550 Mission');

const historical = { mission: { id: 'MIS_HISTORICAL', title: 'C500 legacy simulation', hardware: ['C500'], status: 'completed' },
  state: { activeMissionId: 'MIS_HISTORICAL', missionPaused: false, benchmark: { status: 'completed', result: { environment: { source: 'simulation', liveHardware: false } } } },
  health: { testBackend: { kind: 'local-c500', mock: true } }, tasks: [] };
historical.state.missions = [historical.mission];
const originalHistorical = JSON.stringify(historical);
const historyText = renderDashboardSnapshot(historical);
assert.match(historyText, /^Acagemm\n/u);
assert.match(historyText, /C500 legacy simulation/u);
assert.match(historyText, /local-c500 \(simulation\)/u);
assert.match(historyText, /simulation only/u);
assert.match(renderWorkflowSummary(historical), /Mission: C500 legacy simulation/u);
assert.equal(JSON.stringify(historical), originalHistorical, 'presentation must not rewrite historical records');

const input = new PassThrough(), promptOutput = new PassThrough();
Object.assign(input, { isTTY: true }); Object.assign(promptOutput, { isTTY: true });
let promptText = ''; promptOutput.on('data', chunk => { promptText += String(chunk); });
const prompt = promptExistingRuntime({ ownerPid: 1, runtimePid: 2, canReuse: true }, { input, output: promptOutput });
input.write('q\n'); assert.equal(await prompt, 'cancel');
assert.match(promptText, /正在运行的 Acagemm 实例/u); assert.doesNotMatch(promptText, /Operator Studio/u);
input.destroy(); promptOutput.destroy();

const error = Object.assign(new Error('所选 Python 只有 CPU PyTorch'), { code: 'LOCAL_C500_PREFLIGHT_FAILED', status: 409,
  details: { code: 'GPU_TORCH_CUDA_REQUIRED', nextAction: '选择 CUDA PyTorch Python' } });
assert.match(operationErrorMessage(error), /^启动检查未通过 ·/u);
assert.doesNotMatch(operationErrorMessage(error), /C500/u);
assert.match(operationErrorLines(error).join('\n'), /LOCAL_C500_PREFLIGHT_FAILED/u);
assert.match(operationErrorMessage({ code: 'LOCAL_C500_RUNNER_FAILED', message: '原 C500 运行错误' }), /LOCAL_C500_RUNNER_FAILED/u, 'target-specific errors remain unchanged');

const mission = { id: 'MIS_PRODUCT', title: 'NVIDIA trial', hardware: ['nvidia-gpu'], status: 'ready', executionMode: 'iterate' };
const snapshot = { mission, state: { activeMissionId: mission.id, missions: [mission], missionPaused: true },
  health: { testBackend: { kind: 'local-shared-gpu', mock: false } }, tasks: [] };
assert.doesNotMatch(renderDashboardSnapshot(snapshot), /C500|C550|Operator Studio/u);
let resumed = 0, exported = 0, frame = '';
const services = { loadTuiState: async () => structuredClone(snapshot), selectMission: async () => ({ state: structuredClone(snapshot.state) }),
  resumeMission: async () => { resumed++; throw error; }, exportMission: async () => { exported++; return 'fixture-export'; } };
const output = new Writable({ write(chunk, _encoding, done) { const value = stripVTControlCharacters(String(chunk)); if (value.includes('Acagemm')) frame = value.trimEnd(); done(); } });
Object.assign(output, { columns: 120, rows: 30, isTTY: false });
const keys = new PassThrough(); Object.assign(keys, { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
const ui = render(React.createElement(App, { services }), { stdout: output, stderr: output, stdin: keys, patchConsole: false, exitOnCtrlC: false });
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const press = async text => { keys.write(text); await delay(65); };
const waitForFrame = async expected => {
  const deadline = performance.now() + 2000;
  while (!expected.test(frame) && performance.now() < deadline) await delay(20);
  assert.match(frame, expected);
};
try {
  await delay(90); assert.match(frame, /Acagemm/u); assert.doesNotMatch(frame, /C500|C550|Operator Studio/u);
  await press('1'); await press('\r'); keys.write(' ');
  await waitForFrame(/启动检查未通过/u);
  assert.equal(resumed, 1); assert.doesNotMatch(frame, /LOCAL_C500_PREFLIGHT_FAILED/u);
  keys.write('\u0005');
  await waitForFrame(/LOCAL_C500_PREFLIGHT_FAILED/u); assert.match(frame, /HTTP 409/u);
  assert.equal(exported, 0, 'Ctrl+E opens diagnostics rather than exporting the Mission');
  await press('\u001b'); await press('e'); assert.equal(exported, 1, 'ordinary E keeps its export action');
} finally { ui.unmount(); await delay(10); ui.cleanup(); keys.destroy(); }
console.log('[product-identity-tui] Acagemm branding, production choices, target language hints, preserved historical identities and summary/full Ctrl+E diagnostics passed; no model or hardware');
