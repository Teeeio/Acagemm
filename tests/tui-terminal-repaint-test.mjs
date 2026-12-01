import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import stringWidth from 'string-width';
import { render } from 'ink';
import { runInteractiveTui } from '../tools/local-c500-tester/app.mjs';

// Exercise the production render entry, not a snapshot renderer. This bounded VT
// surface implements only cursor/erase/text operations emitted by Ink and the
// full-screen presenter. It deliberately counts scrolling and destructive clears.
const output = new PassThrough();
Object.assign(output, { columns: 120, rows: 40, isTTY: true });
const input = new PassThrough();
Object.assign(input, { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
let cells = [], cursorX = 0, cursorY = 0, scrolls = 0, wrapPending = false;
const writes = [];
const segments = new Intl.Segmenter(undefined, { granularity: 'grapheme' });
const resizeSurface = (columns, rows) => {
  Object.assign(output, { columns, rows });
  cells = Array.from({ length: rows }, (_, row) => Array.from({ length: columns }, (_, column) => cells[row]?.[column] || ' '));
  cursorX = Math.min(cursorX, columns - 1);
  cursorY = Math.min(cursorY, rows - 1);
  wrapPending = false;
};
resizeSurface(output.columns, output.rows);
const moveDown = () => {
  cursorY += 1;
  if (cursorY >= output.rows) {
    cells.shift(); cells.push(Array(output.columns).fill(' ')); cursorY = output.rows - 1; scrolls += 1;
  }
};
output.on('data', chunk => {
  const value = String(chunk);
  writes.push({ value, columns: output.columns, rows: output.rows });
  for (let offset = 0; offset < value.length;) {
    const csi = value.slice(offset).match(/^\u001b\[([?\d;]*)([A-Za-z])/u);
    if (csi) {
      const [sequence, argumentsText, command] = csi;
      const numbers = argumentsText.replace(/^\?/, '').split(';').map(Number);
      const first = numbers[0] || 1;
      if ('HfGABCDKJ'.includes(command)) wrapPending = false;
      if (command === 'H' || command === 'f') { cursorY = first - 1; cursorX = (numbers[1] || 1) - 1; }
      if (command === 'G') cursorX = first - 1;
      if (command === 'A') cursorY = Math.max(0, cursorY - first);
      if (command === 'B') cursorY = Math.min(output.rows - 1, cursorY + first);
      if (command === 'C') cursorX = Math.min(output.columns - 1, cursorX + first);
      if (command === 'D') cursorX = Math.max(0, cursorX - first);
      if (command === 'K' && cells[cursorY]) {
        const from = numbers[0] === 1 || numbers[0] === 2 ? 0 : cursorX;
        const to = numbers[0] === 1 ? cursorX + 1 : output.columns;
        cells[cursorY].fill(' ', from, to);
      }
      if (command === 'J' && numbers[0] === 2) cells = cells.map(() => Array(output.columns).fill(' '));
      offset += sequence.length;
      continue;
    }
    if (value[offset] === '\n') { cursorX = 0; wrapPending = false; moveDown(); offset += 1; continue; }
    if (value[offset] === '\r') { cursorX = 0; wrapPending = false; offset += 1; continue; }
    const grapheme = segments.segment(value.slice(offset))[Symbol.iterator]().next().value.segment;
    const width = stringWidth(grapheme);
    // Windows terminals delay wrapping after the final column until another
    // printable grapheme arrives. SGR keeps that pending state; cursor/EL resets it.
    if (width && (wrapPending || cursorX + width > output.columns)) { cursorX = 0; wrapPending = false; moveDown(); }
    if (cells[cursorY] && width) {
      cells[cursorY][cursorX] = grapheme;
      if (width === 2) cells[cursorY][cursorX + 1] = '';
      wrapPending = cursorX + width >= output.columns;
      cursorX = Math.min(output.columns - 1, cursorX + width);
    }
    offset += grapheme.length;
  }
});
output.write(`\u001b[1;1H${'─'.repeat(output.columns - 1)}╮\u001b[0m`);
assert.equal(cursorX, output.columns - 1, 'a full-width line leaves the cursor on its final column');
assert.equal(wrapPending, true, 'SGR does not force or cancel delayed wrap');
output.write('\u001b[2;1H字');
assert.equal(cells[0].at(-1), '╮', 'moving after a full-width line preserves its right border');
assert.equal(wrapPending, false, 'explicit cursor positioning cancels delayed wrap');
output.write(`\u001b[1;1H${'─'.repeat(output.columns - 1)}╮\u001b[K`);
assert.equal(cells[0].at(-1), ' ', 'EL acts at the final column rather than one column beyond the screen');
assert.equal(wrapPending, false, 'EL cancels delayed wrap');
output.write('\u001b[2J\u001b[H');
const visible = () => cells.map(row => row.join('').trimEnd()).join('\n');
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const waitFor = async (condition, label) => {
  const deadline = Date.now() + 2500;
  while (!condition() && Date.now() < deadline) await pause(20);
  assert.ok(condition(), label);
};

const mission = { id: 'MIS_REPAINT', title: '原任务 · layer_norm · 宽字符验证', goal: '优化 layer_norm 延迟', status: 'running' };
let snapshot = {
  mission,
  state: { stateVersion: 1, activeMissionId: mission.id, missions: [mission], stage: 'candidate',
    agent: { status: 'running', phase: 'generating run.py', progress: 45 },
    researchAgent: { status: 'completed', progress: 100 },
    baseline: { status: 'complete', source: { repository: 'repo', commit: 'commit', path: 'run.py' },
      materializer: { status: 'completed' }, evidence: { value: 100 } },
    iterationStats: { loopStatus: 'running', round: 2 }, runtimeEvents: [] },
  health: {}, tasks: [],
};
let ensures = 0, stops = 0, settingsSaves = 0;
const executionDocument = { revision: 1, editable: true, hotApplySupported: true, application: { status: 'applied' },
  settings: { backendId: 'generate-only', pythonExecutable: '' },
  effective: { backendId: 'generate-only', pythonExecutable: '', hardwareDisabled: false }, capabilities: {}, candidates: [] };
const services = {
  ensureProductionRuntime: async () => { ensures += 1; },
  stopProductionRuntime: async () => { stops += 1; },
  loadTuiState: async () => structuredClone(snapshot),
  selectMission: async id => { assert.equal(id, mission.id); return { state: structuredClone(snapshot.state) }; },
  loadAgentConnections: async () => ({ editable: true, providers: [{ id: 'deepseek', name: 'DeepSeek', baseUrl: 'https://fixture.invalid' }], connections: [] }),
  loadExecutionSettings: async () => structuredClone(executionDocument),
  saveExecutionSettings: async ({ settings }) => {
    assert.deepEqual(settings, executionDocument.settings, 'the render check saves only unchanged injected configuration');
    settingsSaves += 1;
    return { ...structuredClone(executionDocument), revision: settingsSaves + 1 };
  },
};
const previousRefresh = process.env.OPERATOR_TUI_REFRESH_MS;
const previousAnimation = process.env.OPERATOR_TUI_ANIMATE;
process.env.OPERATOR_TUI_REFRESH_MS = '1000';
process.env.OPERATOR_TUI_ANIMATE = '1';
const controller = new AbortController();
let rendered;
const running = runInteractiveTui({ services, stdout: output, signal: controller.signal,
  renderApp: (tree, options) => {
    rendered = render(tree, { ...options, stdout: options.stdout || output, stdin: input, stderr: output, exitOnCtrlC: false });
    return rendered;
  } });
try {
  await waitFor(() => visible().includes('进入已有 Mission'), 'real App opens the home screen');
  input.write('1');
  await waitFor(() => visible().includes('选择要进入的任务'), 'real keyboard opens the Mission list');
  input.write('\r');
  await waitFor(() => visible().includes('当前步骤'), 'real keyboard opens the original Mission');
  await pause(80);
  const steadyStart = writes.length;
  await pause(550);
  const steady = writes.slice(steadyStart);
  assert.ok(steady.length >= 2, 'the running activity indicator keeps animating');
  assert.equal(steady.some(({ value }) => /当前步骤|最近候选|队列为空|工作流/u.test(value)), false,
    'a spinner update must not erase and resend the stable dashboard body');
  assert.ok(steady.every(({ value }) => (value.match(/\u001b\[2K/gu) || []).length <= 2),
    'a one-line indicator must not erase the complete terminal frame');
  const resizeStart = writes.length;
  const scrollStart = scrolls;
  for (const [columns, rows] of [[80, 12], [120, 40], [64, 18], [200, 50], [80, 24], [120, 40]]) {
    resizeSurface(columns, rows);
    output.emit('resize');
    await pause(95);
    const text = visible();
    for (const key of ['H', 'M', 'Q']) assert.ok(text.includes(`[${key}]`), `${key} remains visible after live resize to ${columns}x${rows}\n${text}`);
    assert.match(text, /当前步骤/u, `current work remains visible after live resize to ${columns}x${rows}`);
  }
  const resizing = writes.slice(resizeStart);
  assert.equal(resizing.some(({ value }) => /\u001b\[(?:2|3)J/gu.test(value)), false,
    'resizing must not enter Ink full-screen clear/scrollback erase');
  assert.equal(scrolls - scrollStart, 0, 'live resize must not scroll the terminal surface');
  snapshot = { ...snapshot, state: { ...snapshot.state, stateVersion: 2,
    auditEvents: [{ time: '12:34:56', title: '进度更新已接收', detail: '原任务原参考', tone: 'green' }] } };
  await waitFor(() => visible().includes('进度更新已接收'), 'the ordinary snapshot poll still updates iteration facts');
  input.write('\u0013');
  await waitFor(() => visible().includes('搜索：') && visible().includes('DeepSeek'), 'real Ctrl+S opens the provider picker from Dashboard');
  input.write('E');
  await waitFor(() => visible().includes('执行环境 / 本地后端'), 'real keyboard opens execution settings');
  for (const [columns, rows] of [[40, 12], [80, 24]]) {
    resizeSurface(columns, rows);
    output.emit('resize');
    await pause(95);
    const text = visible();
    assert.match(text, /\[Esc\]/u, `settings return remains visible after live resize to ${columns}x${rows}`);
    assert.match(text, columns < 80 ? /Ctrl\+S/u : /\[Ctrl\+S\]/u, `settings save remains visible after live resize to ${columns}x${rows}`);
    assert.match(text, /保存并应用/u, `core save action remains visible after live resize to ${columns}x${rows}`);
  }
  input.write('\u0013');
  await waitFor(() => settingsSaves === 1 && visible().includes('已保存并生效'), 'real Ctrl+S invokes the injected save port');
  input.write('\u001b');
  await waitFor(() => visible().includes('搜索：') && visible().includes('DeepSeek'), 'real Esc returns to the provider picker');
  assert.match(visible(), /\[Esc\]/u, 'settings menu retains its return control');
  input.write('\u001b');
  await waitFor(() => visible().includes('当前步骤'), 'real Esc returns to the original Dashboard');
  assert.match(visible(), /MIS_REPAINT/u, 'settings round trip preserves the selected original Mission');
  input.write('n');
  await waitFor(() => visible().includes('人工反馈'), 'real N opens the feedback editor');
  const noteStart = writes.length;
  const noteScrollStart = scrolls;
  input.write(`${'这是保留完整原值的长中文反馈。'.repeat(50)}末尾AB`);
  await waitFor(() => visible().includes('末尾AB'), 'a long paste keeps its editable tail visible');
  resizeSurface(20, 8);
  output.emit('resize');
  await pause(95);
  assert.match(visible(), /末尾AB/u, 'the input tail remains visible at 20x8');
  for (const key of ['Enter', 'Esc']) assert.ok(visible().includes(`[${key}]`), `${key} remains visible in the 20x8 feedback editor`);
  assert.equal(writes.slice(noteStart).some(({ value }) => /\u001b\[(?:2|3)J/gu.test(value)), false,
    'long feedback input and resize do not clear the terminal');
  assert.equal(scrolls - noteScrollStart, 0, 'long feedback input and resize do not scroll the terminal');
  input.write('\u001b');
  await waitFor(() => !visible().includes('人工反馈'), 'real Esc cancels feedback without a submit port');
  resizeSurface(80, 24);
  output.emit('resize');
  await waitFor(() => visible().includes('当前步骤') && visible().includes('MIS_REPAINT'), 'feedback cancel returns to the original Mission');
  console.log('[tui-terminal-repaint] delayed-wrap VT, live resize, differential animation, iteration updates, settings and long-feedback keyboard round trips passed; injected CPU fixtures only');
} finally {
  controller.abort();
  await running;
  rendered?.cleanup();
  if (previousRefresh === undefined) delete process.env.OPERATOR_TUI_REFRESH_MS;
  else process.env.OPERATOR_TUI_REFRESH_MS = previousRefresh;
  if (previousAnimation === undefined) delete process.env.OPERATOR_TUI_ANIMATE;
  else process.env.OPERATOR_TUI_ANIMATE = previousAnimation;
}
assert.equal(ensures, 1, 'one injected Runtime admission');
assert.equal(stops, 1, 'one injected cleanup; no actual Runtime/model/GPU');
