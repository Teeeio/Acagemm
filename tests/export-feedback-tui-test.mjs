// Real Ink navigation and read-only output with CPU DTO ports only.
import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { render } from 'ink';
import { App } from '../tools/local-c500-tester/app.mjs';
import { operationExportLines } from '../tools/local-c500-tester/operation-feedback.mjs';
import { formatOperationResultMessage } from '../tools/local-c500-tester/tui-refresh.mjs';
import { physicalDetailLines, detailCapacity } from '../tools/local-c500-tester/components/OperationDetails.mjs';

const started = performance.now();
const location = 'C:\\Users\\内部试用\\Acagemm\\exports\\MIS_EXPORT.json';
const receipt = Object.freeze({ path: location, status: 'completed', runId: 'ORIGINAL_RUN', state: Object.freeze({ stateVersion: 3 }) });
assert.deepEqual(operationExportLines('导出任务与待测候选', receipt), ['导出任务与待测候选成功', `导出位置：${location}`]);
assert.equal(formatOperationResultMessage('导出任务与待测候选', receipt), `导出任务与待测候选成功 · 导出位置：${location} · [H] 完整路径`);
assert.equal(receipt.state.stateVersion, 3);
assert.equal(receipt.runId, 'ORIGINAL_RUN');
assert.equal(operationExportLines('Resume mission', receipt), null);
assert.equal(formatOperationResultMessage('Resume mission', { state: { iterationStats: { loopStatus: 'running' } } }), 'Resume mission: running');
for (const invalid of [{}, { path: '' }, { path: 'exports/MIS.json' }, { path: { path: location } },
  { path: location, status: 'failed' }, { path: location, status: 'pending' }, { path: location, ok: false }, { path: location, success: false }]) {
  const message = formatOperationResultMessage('导出任务与待测候选', invalid);
  assert.match(message, /未确认/u);
  assert.doesNotMatch(message, /成功|completed|\[object Object\]/u);
}
assert.deepEqual(operationExportLines('导出当前轨迹快照', { path: '/tmp/acagemm/history.json' }), ['导出当前轨迹快照成功', '导出位置：/tmp/acagemm/history.json']);

const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const mission = { id: 'MIS_EXPORT_FEEDBACK', title: '导出位置验证', status: 'completed', executionMode: 'generate-only',
  iterationStats: { loopStatus: 'completed', round: 1 }, goal: '在保持语义的前提下优化延迟' };
const state = { stateVersion: 1, missions: [mission], projects: [], activeMissionId: mission.id, missionPaused: true,
  iterationStats: { loopStatus: 'completed', round: 1 }, runtimeEvents: [], auditEvents: [], candidateEvaluations: [] };
const original = JSON.stringify(state);
let missionExports = 0, bestExports = 0;
const longPath = 'C:\\Users\\内部试用\\Acagemm\\exports\\' + '原参考与冻结候选-'.repeat(35) + 'mission-final.json';
const bestPath = 'C:\\Users\\内部试用\\Acagemm\\exports\\best-MIS_EXPORT_FEEDBACK-original';
const services = {
  loadTuiState: async () => ({ state: structuredClone(state), mission: structuredClone(mission), health: {}, tasks: [] }),
  selectMission: async () => ({ state: structuredClone(state) }),
  exportMission: async () => { missionExports++; return longPath; },
  exportBestCandidate: async () => { bestExports++; return bestPath; },
};

for (const viewport of [{ columns: 120, rows: 30 }, { columns: 80, rows: 12 }]) {
  let frame = '';
  const output = new Writable({ write(bytes, _encoding, done) {
    const value = stripVTControlCharacters(String(bytes));
    if (value.includes('Acagemm')) frame = value.trimEnd();
    if (/ERROR|TypeError|ReferenceError/u.test(value)) process.stderr.write(value);
    done();
  } });
  Object.assign(output, { ...viewport, isTTY: false });
  const input = new PassThrough();
  Object.assign(input, { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
  const instance = render(React.createElement(App, { services }), { stdout: output, stderr: output, stdin: input,
    patchConsole: false, exitOnCtrlC: false });
  const until = async (predicate, label) => {
    const deadline = Date.now() + 3000;
    while (!predicate() && Date.now() < deadline) await pause(15);
    assert.ok(predicate(), `${label}\n${frame}`);
  };
  const send = async key => { input.write(key); await pause(70); };
  try {
    await until(() => frame.includes('1 个任务'), 'the existing Mission remains reachable');
    await send('1'); await send('\r');
    await until(() => frame.includes('当前步骤'), 'open original dashboard');
    await send('e');
    await until(() => frame.includes('导出位置') && frame.includes('只读'), 'ordinary export opens a read-only location detail');
    const lines = operationExportLines('导出任务与待测候选', { path: longPath });
    const physical = physicalDetailLines(lines, viewport), capacity = detailCapacity(viewport), frames = [frame];
    for (let offset = 0; offset < physical.length; offset += capacity) { await send('\u001b[6~'); frames.push(frame); }
    for (const line of physical) assert.ok(frames.some(value => value.includes(line)), `every path character is reachable: ${line}`);
    assert.ok(frames.some(value => value.includes('mission-final.json')), 'the original long path remains complete');
    await send('\u001b');
    await until(() => frame.includes('当前步骤'), 'Esc returns to original dashboard');
    await send('h');
    await until(() => frame.includes('导出位置') && frame.includes('只读'), 'H can read the last export location again');
    await send('\u001b'); await send('b');
    await until(() => frame.includes('导出已验收最佳源码与证据成功') && frame.includes('只读'), 'best-source export opens the same location feedback');
    assert.ok(physicalDetailLines(operationExportLines('导出已验收最佳源码与证据', { path: bestPath }), viewport)
      .every(line => frame.includes(line)), 'best export directory is shown without object stringification');
  } finally {
    instance.unmount(); await pause(10); instance.cleanup(); input.destroy(); output.destroy();
  }
}
assert.equal(missionExports, 2);
assert.equal(bestExports, 2);
assert.equal(JSON.stringify(state), original, 'feedback does not mutate the completed Mission or frozen state');
console.log(JSON.stringify({ check: 'export-location-feedback', viewportChecks: 2, missionExports, bestExports,
  elapsedMs: Math.round(performance.now() - started), modelCalls: 0, hardwareRuns: 0 }));
