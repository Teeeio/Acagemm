import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { render } from 'ink';
import { Dashboard } from '../tools/local-c500-tester/components/Dashboard.mjs';
import { MissionEntry } from '../tools/local-c500-tester/components/MissionEntry.mjs';
import { AgentSettings } from '../tools/local-c500-tester/components/AgentSettings.mjs';
import { ExecutionSettings } from '../tools/local-c500-tester/components/ExecutionSettings.mjs';
import { AgentConnections } from '../tools/local-c500-tester/components/AgentConnections.mjs';
import { OperationDetails, physicalDetailLines } from '../tools/local-c500-tester/components/OperationDetails.mjs';
import { createExecutionSettingsState } from '../tools/local-c500-tester/execution-settings-form.mjs';
import { createAgentConnectionsState } from '../tools/local-c500-tester/agent-connections-form.mjs';
import { displayWidth, singleLine, fitKeyBarItems } from '../tools/local-c500-tester/components/chrome.mjs';

process.env.OPERATOR_TUI_ANIMATE = '0';
const multiline = Array.from({ length: 10 }, (_, index) => `第${index}段`).join('\n');
assert.equal(singleLine('甲\r\n乙\t丙\x1b[2J丁\x07'), '甲 乙 丙丁');
assert.deepEqual(physicalDetailLines(['甲\n乙'], { columns: 20 }), ['甲', '乙'], 'Detail paging preserves original line boundaries.');
assert.ok(fitKeyBarItems([{ key: 'Ctrl+S', label: '保存' }, { key: 'Esc', label: '返回' }], 18).some(item => item.key === 'Esc'));

const snapshot = { mission: { id: 'MIS_SMALL', title: '窗口适配任务', goal: '保持语义并降低延迟', status: 'running' },
  state: { stage: 'candidate', agent: { status: 'running', phase: multiline, progress: 45 }, researchAgent: { status: 'completed' },
    baseline: { status: 'complete' }, iterationStats: { loopStatus: 'running', round: 2 } }, tasks: [] };
const originalSnapshot = structuredClone(snapshot);
const execution = createExecutionSettingsState({ settings: { backendId: 'local-shared-gpu', pythonExecutable: 'C:/' + 'very-long-path/'.repeat(12) + 'python.exe' },
  effective: { backendId: 'generate-only' }, hotApplySupported: true });
const agent = { document: { editable: true, effective: { mode: 'codex-cli' },
  backends: [{ id: 'codex-cli', label: 'Codex CLI', available: true }, { id: 'claude-code', label: 'Claude Code', available: false, reason: '未安装' }] }, settings: { mode: 'codex-cli' } };
const connection = createAgentConnectionsState({ editable: true, providers: [{ id: 'fixture', name: 'Fixture Provider' }], connections: [] });
const cases = [
  ['dashboard', Dashboard, { snapshot, message: multiline }, '[Q]'],
  ['home', MissionEntry, { snapshot, loaded: true }, '[Q]'],
  ['missions', MissionEntry, { snapshot, loaded: true, screen: 'missions' }, '[Esc]'],
  ['execution', ExecutionSettings, { state: execution }, '[Esc]'],
  ['agent', AgentSettings, agent, '[Esc]'],
  ['connections', AgentConnections, { state: connection }, '[Esc]'],
  ['details', OperationDetails, { lines: [multiline, 'C:/' + 'very-long-path/'.repeat(12)] }, '[Esc]'],
];
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
let rendered = 0;
for (const [columns, rows] of [[20, 8], [40, 12], [80, 12], [80, 24], [120, 40]]) {
  const focusedSettings = columns === 20 ? [1, 2, 3].flatMap(fieldIndex => [
    [`execution-field-${fieldIndex}`, ExecutionSettings, { state: { ...execution, fieldIndex } }, '[Esc]'],
    [`agent-field-${fieldIndex}`, AgentSettings, { ...agent, fieldIndex }, '[Esc]'],
  ]) : [];
  for (const [name, Component, props, requiredKey] of [...cases, ...focusedSettings]) {
    let frame = '';
    const writes = [];
    const output = new Writable({ write(chunk, _encoding, done) {
      const raw = String(chunk), text = stripVTControlCharacters(raw);
      writes.push(raw);
      if (text.trim()) frame = text.trimEnd();
      done();
    } });
    Object.assign(output, { columns, rows, isTTY: true });
    const input = new PassThrough();
    Object.assign(input, { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
    const ui = render(React.createElement(Component, { ...props, viewport: { columns, rows } }), {
      stdout: output, stderr: output, stdin: input, exitOnCtrlC: false, patchConsole: false,
    });
    try {
      await delay(40);
      assert.ok(frame, `${name}: actual frame at ${columns}×${rows}`);
      assert.ok(frame.split('\n').length <= rows - 2, `${name}: ${frame.split('\n').length} rows at ${columns}×${rows}\n${frame}`);
      assert.ok(frame.split('\n').every(line => displayWidth(line) <= columns), `${name}: width at ${columns}×${rows}\n${frame}`);
      assert.ok(frame.includes(requiredKey), `${name}: ${requiredKey} visible at ${columns}×${rows}\n${frame}`);
      assert.equal(writes.some(write => write.includes('\x1b[2J')), false, `${name}: no scrolling repaint at ${columns}×${rows}`);
      if (name === 'home') for (const key of ['[1]', '[2]']) assert.ok(frame.includes(key), `${key} retains the original entry`);
      if (name === 'dashboard' && columns >= 80) assert.match(frame, /基线|证据/u);
      rendered++;
    } finally {
      ui.unmount(); await delay(1); ui.cleanup(); input.destroy();
    }
  }
}
assert.deepEqual(snapshot, originalSnapshot, 'Single-line projections never rewrite source state or diagnostic text.');
console.log(`Small viewport components passed: ${rendered} CPU-only frames, original diagnostic data unchanged.`);
