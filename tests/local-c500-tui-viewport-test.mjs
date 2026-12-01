import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import React from 'react';
import { render } from 'ink';
import { Dashboard, dashboardKeyItems } from '../tools/local-c500-tester/components/Dashboard.mjs';
import { MissionEntry } from '../tools/local-c500-tester/components/MissionEntry.mjs';
import { deriveDashboardLayout } from '../tools/local-c500-tester/tui-layout.mjs';
import { semanticTestSpecDigest } from '../client-runtime/semantic-snapshot.mjs';

const clearTerminal = '\u001b[2J\u001b[3J\u001b[H';

const renderAt = async (rows, columns = 120, tasks = [], patch = {}) => {
  const output = new PassThrough();
  output.columns = columns;
  output.rows = rows;
  output.isTTY = true;
  const input = new PassThrough();
  input.isTTY = true;
  input.setRawMode = () => {};
  const writes = [];
  output.on('data', (chunk) => writes.push(chunk.toString()));
  const snapshot = {
    mission: { id: 'MIS_VIEWPORT', title: 'Viewport test', goal: 'optimize', status: 'running', ...(patch.mission || {}) },
    state: {
      stage: 'candidate',
      agent: { status: 'running', phase: 'generating run.py', progress: 45 },
      researchAgent: { status: 'completed', progress: 100 },
      baseline: { status: 'complete', source: { repository: 'repo', commit: 'commit', path: 'run.py' }, materializer: { status: 'completed' }, evidence: { value: 100 } },
      iterationStats: { loopStatus: 'running', round: 2 },
      runtimeEvents: [],
      ...(patch.state || {}),
    },
    tasks,
  };
  const instance = render(React.createElement(Dashboard, { snapshot, message: patch.message || '', viewport: { rows, columns } }), {
    stdout: output,
    stderr: output,
    stdin: input,
    exitOnCtrlC: false,
    patchConsole: false,
  });
  await new Promise((resolve) => setTimeout(resolve, 420));
  const exitPromise = instance.waitUntilExit();
  instance.unmount();
  await exitPromise;
  return writes;
};

assert.equal(deriveDashboardLayout({ rows: 40 }).density, 'compact');
assert.equal(deriveDashboardLayout({ rows: 40 }).height, 38);
assert.equal(deriveDashboardLayout({ rows: 30 }).density, 'tight');

for (const rows of [40, 30, 24]) {
  const writes = await renderAt(rows);
  assert.ok(writes.length >= 2, `expected initial and activity writes at ${rows} rows`);
  assert.equal(writes.some((write) => write.includes(clearTerminal)), false, `render at ${rows} rows must not enter Ink's scrolling full-screen repaint path`);
}

const duplicateCandidateTasks = [
  { taskId: 'retry-1', submittedAt: '2026-08-26T01:00:00Z', status: 'failed', payload: { purpose: 'candidate', candidate: { id: 'candidate-02', digest: 'sha256:same' } } },
  { taskId: 'retry-2', submittedAt: '2026-08-26T01:01:00Z', status: 'completed', payload: { purpose: 'candidate', candidate: { id: 'candidate-02', digest: 'sha256:same' } }, result: { benchmark: [{ value: 84, unit: 'us' }] } },
];
const originalConsoleError = console.error;
const reactWarnings = [];
console.error = (...args) => reactWarnings.push(args.map(String).join(' '));
try {
  await renderAt(40, 120, duplicateCandidateTasks);
} finally {
  console.error = originalConsoleError;
}
assert.equal(reactWarnings.some((warning) => warning.includes('same key')), false, reactWarnings.join('\n'));

// Preserve the original workspace panels and cards. Small terminals must still
// retain current action, evidence and navigation without scrolling the screen.
const { stripVTControlCharacters } = await import('node:util');
const lastFrame = (writes) => stripVTControlCharacters([...writes].reverse().find((write) => write.includes('Acagemm')) || '').trimEnd().split('\n');
for (const [rows, columns] of [[24, 80], [30, 100], [40, 120], [50, 200], [18, 64], [12, 80]]) {
  const frame = lastFrame(await renderAt(rows, columns, duplicateCandidateTasks));
  assert.ok(frame.length <= rows - 2, `frame fits ${rows} rows`);
  const text = frame.join('\n');
  assert.match(text, /当前步骤[\s\S]*智能体执行/);
  assert.match(text, /证据|基线/);
  for (const key of ['Space', 'H', 'M', 'Q']) assert.ok(text.includes(`[${key}]`), `${key} remains visible at ${columns}x${rows}`);
  assert.doesNotMatch(text, /云端未部署/);
  if (rows >= 40) assert.match(text, /╭|╰/, 'roomy workspaces preserve their original panel frames');
  if (columns >= 200) {
    assert.ok(frame.some(line => line.includes('当前步骤') && line.includes('任务')), 'wide workspace retains its main column and task sidebar');
    for (const title of ['当前最优', '证据', '语义', '用量']) assert.ok(text.includes(title), `${title} sidebar remains visible`);
  }
  if (rows >= 22) assert.match(text, /最近候选[\s\S]*candidate-02/, `real candidate history remains visible at ${columns}x${rows}`);
  if (rows >= 18) {
    assert.match(text, /(?:工作流|流程)[\s\S]*✓ 准备/, `finished preparation is collapsed at ${columns}x${rows}`);
    assert.doesNotMatch(text, /源码调研|4\/4/, `preparation steps are not listed during iteration at ${columns}x${rows}`);
  }
  if (rows >= 30) assert.match(text, /候选方案[\s\S]*↺ 下一轮/, `iteration steps show the loop at ${columns}x${rows}`);
}

// Regression (real paused screenshot): a published but paused Mission must say
// it is paused and how to resume, never "Publish a Mission to start", never a
// running loop, never "第 -- 轮", and no raw English reason leaks into the frame.
const pausedFrame = lastFrame(await renderAt(40, 120, [], {
  mission: { id: 'MIS_PAUSED', title: 'Paused test', hardware: ['C550'], status: 'running' },
  state: {
    stage: 'baseline',
    missionPaused: true,
    agent: { status: 'idle', progress: 0 },
    baseline: { status: 'missing', kind: 'pytorch_reference' },
    iterationStats: { loopStatus: 'running', round: 0 },
  },
})).join('\n');
assert.match(pausedFrame, /已暂停/);
assert.match(pausedFrame, /\[Space\] 恢复/);
assert.doesNotMatch(pausedFrame, /Publish a Mission to start|第 -- 轮|operator pause|循环\s+运行中/);
// Preparation stage: the stage bar marks preparation as current (and paused),
// iteration as not yet started, and lists the preparation steps only.
assert.match(pausedFrame, /准备 · 已暂停[\s\S]*○ 迭代/);
assert.match(pausedFrame, /源码调研/);
assert.doesNotMatch(pausedFrame, /↺ 下一轮|准备完成/);
assert.match(pausedFrame, /目标(?:硬件)?\s+C550/);
assert.match(pausedFrame, /基线\s+(?:结果)?缺失/);

const referenceFrame = lastFrame(await renderAt(12, 80, [], {
  mission: { sourcePolicy: { referencePreparation: 'agent-semantic-v1' } },
  state: { missionPaused: true, iterationStats: { round: 0 }, agent: { status: 'idle' },
    baseline: { status: 'missing', materializer: { status: 'failed', runId: 'REFERENCE_VIEWPORT',
      preparation: { binding: { missionId: 'MIS_VIEWPORT', runId: 'REFERENCE_VIEWPORT' } },
      resourceRelease: { confirmed: true }, error: { code: 'BASELINE_MATERIALIZER_VALIDATION_FAILED', message: 'five functions required' } } } },
})).join('\n');
assert.match(referenceFrame, /参考准备失败/);
assert.match(referenceFrame, /BASELINE_MATERIALIZER_VALIDATION_FAILED.*five functions required/);
assert.match(referenceFrame, /时钟尚未启动/);
assert.match(referenceFrame, /基线\s+缺失/);
assert.match(referenceFrame, /\[G\] 复核参考.*\[H\].*\[Q\]/);
assert.ok(referenceFrame.split('\n').length <= 10);

const readyTestSpec = { correctness: { requestedCases: 24 }, benchmark: { primaryProfile: 'primary' } };
const readySemanticSnapshot = { schemaVersion: 'operator-studio.semantic-snapshot/v1', status: 'frozen', version: 1, digest: `sha256:${'a'.repeat(64)}` };
const readyFrame = lastFrame(await renderAt(12, 80, [], {
  mission: { sourcePolicy: { referencePreparation: 'agent-semantic-v1' }, semanticSnapshot: readySemanticSnapshot, testMatrix: { testSpec: readyTestSpec } },
  state: { missionPaused: true, iterationStats: { round: 0 }, agent: { status: 'idle' }, semanticSnapshot: readySemanticSnapshot,
    baseline: { status: 'missing', materializer: { status: 'completed', runId: 'REFERENCE_READY', preparation: {
      binding: { missionId: 'MIS_VIEWPORT', runId: 'REFERENCE_READY', expectedSemanticDigest: readySemanticSnapshot.digest,
        expectedSnapshotVersion: readySemanticSnapshot.version, expectedTestSpecDigest: semanticTestSpecDigest(readyTestSpec) } },
      resourceRelease: { confirmed: true }, result: { runPy: 'def run(x): return x' } } } },
})).join('\n');
assert.match(readyFrame, /参考.*(?:就绪|完成|通过)/);
assert.match(readyFrame, /时钟尚未启动/);
assert.match(readyFrame, /基线\s+缺失/);
assert.match(readyFrame, /\[V\].*\[Space\].*\[H\].*\[Q\]/);
assert.doesNotMatch(readyFrame, /\[Y\]|参考待确认|明确确认后继续/, 'narrow display has no artificial confirmation stop');
assert.ok(readyFrame.split('\n').length <= 10);

const admitted = ['[Space] resume', '[V] view', '[H] details', '[M] Missions', '[Q] Quit'];
const keys = dashboardKeyItems({ hotkeys: admitted, hasMission: true }, 78);
assert.deepEqual(keys.map(item => item.key), ['V', 'Space', 'H', 'M', 'Q']);
assert.ok(keys.every(item => admitted.some(hotkey => hotkey.startsWith(`[${item.key}]`))), 'presentation cannot admit a new action');

const entrySnapshot = { state: { activeMissionId: 'mission-22', missions: Array.from({ length: 23 }, (_, index) => ({ id: `mission-${index}`, title: `Task ${index}`, status: 'ready' })) } };
for (const [rows, columns] of [[12, 80], [24, 80], [30, 100], [40, 120]]) {
  for (const screen of ['home', 'missions']) {
    const output = new PassThrough();
    output.columns = columns; output.rows = rows; output.isTTY = true;
    const input = new PassThrough(); input.isTTY = true; input.setRawMode = () => {};
    const writes = [];
    output.on('data', chunk => writes.push(chunk.toString()));
    const instance = render(React.createElement(MissionEntry, { screen, snapshot: entrySnapshot, selectedId: 'mission-22', loaded: true, viewport: { rows, columns } }),
      { stdout: output, stderr: output, stdin: input, patchConsole: false, exitOnCtrlC: false });
    await new Promise(resolve => setTimeout(resolve, 20));
    const exiting = instance.waitUntilExit(); instance.unmount(); await exiting;
    const frame = lastFrame(writes).join('\n');
    assert.ok(frame.split('\n').length <= rows - 2, `${screen} fits ${columns}x${rows}`);
    assert.match(frame, screen === 'home' ? /进入已有 Mission/ : /› Task 22/);
    assert.match(frame, /\[Enter\]/);
    assert.match(frame, /\[S\]/);
    if (screen === 'home' && rows >= 24) assert.match(frame, /╭|╰/, 'home retains its original cards');
    assert.equal(writes.some(write => write.includes(clearTerminal)), false);
  }
}

console.log('[local-c500-tui-viewport] original workspace panels/cards, bounded spacing, 12-row errors/footer, paged entry/list, paused state and retry history passed; no runtime effects');
