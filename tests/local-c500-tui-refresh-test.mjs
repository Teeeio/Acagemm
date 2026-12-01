import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createLatestRefreshGate, formatOperationResultMessage, reconcileOperationSnapshot, reconcileTuiSnapshot } from '../tools/local-c500-tester/tui-refresh.mjs';

if (process.argv.includes('--retention-child')) {
  const React = await import('react');
  const { render } = await import('ink');
  const { Writable, PassThrough } = await import('node:stream');
  const { App } = await import('../tools/local-c500-tester/app.mjs');
  const nativeTimeout = globalThis.setTimeout;
  const nativeClearTimeout = globalThis.clearTimeout;
  let nextRefresh = null;
  globalThis.setTimeout = (callback, delay, ...args) => {
    if (delay !== 1000) return nativeTimeout(callback, delay, ...args);
    const timer = { callback, refresh: true };
    nextRefresh = timer;
    return timer;
  };
  globalThis.clearTimeout = timer => {
    if (timer?.refresh) { if (nextRefresh === timer) nextRefresh = null; }
    else nativeClearTimeout(timer);
  };
  process.env.OPERATOR_TUI_REFRESH_MS = '1000';
  const bytes = JSON.stringify({ state: { stateVersion: 7, retainedEvidence: 'source bytes\n'.repeat(22000) }, mission: null, health: {}, tasks: [] });
  const references = [];
  let reads = 0;
  let deferredRead = null;
  const services = { loadTuiState: async () => {
    reads += 1;
    if (deferredRead) return deferredRead.promise;
    const snapshot = JSON.parse(bytes);
    references.push(new WeakRef(snapshot));
    return snapshot;
  } };
  const output = new Writable({ write(_chunk, _encoding, done) { done(); } });
  Object.assign(output, { columns: 80, rows: 24, isTTY: false });
  const input = new PassThrough();
  Object.assign(input, { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
  const ui = render(React.createElement(App, { services }), { stdout: output, stderr: output, stdin: input, patchConsole: false, exitOnCtrlC: false });
  await new Promise(resolve => nativeTimeout(resolve, 30));
  global.gc();
  const initialHeap = process.memoryUsage().heapUsed;
  for (let index = 0; index < 60; index += 1) {
    assert.ok(nextRefresh, 'one completed background read schedules one following refresh');
    const timer = nextRefresh;
    nextRefresh = null;
    await timer.callback();
  }
  await new Promise(resolve => setImmediate(resolve));
  global.gc();
  const retainedSnapshots = references.filter(reference => reference.deref()).length;
  const afterRefreshHeap = process.memoryUsage().heapUsed;
  let finishRead;
  deferredRead = { promise: new Promise(resolve => { finishRead = resolve; }) };
  const inFlight = nextRefresh.callback();
  nextRefresh = null;
  ui.unmount();
  await new Promise(resolve => nativeTimeout(resolve, 10));
  finishRead(JSON.parse(bytes));
  await inFlight;
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(nextRefresh, null, 'an unmounted pending read cannot restart the polling timer');
  ui.cleanup();
  let raceReads = 0;
  let releaseOldRead;
  let selectedId = null;
  const missions = [{ id: 'MIS_RACE_A', title: 'Race before selection', status: 'ready' }, { id: 'MIS_RACE_B', title: 'Race selected B', status: 'ready' }];
  const raceSnapshot = (id, stateVersion) => ({ state: { stateVersion, activeMissionId: id, missionPaused: true, missions }, mission: missions.find(mission => mission.id === id), health: {}, tasks: [] });
  const raceInput = new PassThrough();
  Object.assign(raceInput, { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
  let lastFrame = '';
  const raceOutput = new Writable({ write(chunk, _encoding, done) { if (String(chunk).includes('Acagemm')) lastFrame = String(chunk); done(); } });
  Object.assign(raceOutput, { columns: 100, rows: 30, isTTY: false });
  const raceServices = {
    loadTuiState: async () => {
      raceReads += 1;
      if (raceReads === 2) return new Promise(resolve => { releaseOldRead = resolve; });
      return raceSnapshot(raceReads === 1 ? 'MIS_RACE_A' : 'MIS_RACE_B', raceReads === 1 ? 7 : 8);
    },
    selectMission: async id => { selectedId = id; return { state: raceSnapshot(id, 8).state }; },
  };
  const raceUi = render(React.createElement(App, { services: raceServices }), { stdout: raceOutput, stderr: raceOutput, stdin: raceInput, patchConsole: false, exitOnCtrlC: false });
  await new Promise(resolve => nativeTimeout(resolve, 40));
  const oldRead = nextRefresh.callback();
  nextRefresh = null;
  for (const key of ['1', '\u001b[B', '\r']) {
    raceInput.write(key);
    await new Promise(resolve => nativeTimeout(resolve, 50));
  }
  assert.equal(selectedId, 'MIS_RACE_B', 'actual Ink input selects the other Mission');
  assert.match(lastFrame, /Race selected B/);
  releaseOldRead(raceSnapshot('MIS_RACE_A', 7));
  await oldRead;
  await new Promise(resolve => nativeTimeout(resolve, 40));
  assert.match(lastFrame, /Race selected B/, 'late background response cannot undo a successful selection');
  raceUi.unmount();
  await new Promise(resolve => nativeTimeout(resolve, 10));
  raceUi.cleanup();
  globalThis.setTimeout = nativeTimeout;
  globalThis.clearTimeout = nativeClearTimeout;
  process.stdout.write(`${JSON.stringify({ reads, retainedSnapshots, initialHeap, afterRefreshHeap, selectionRacePassed: true, runtimeRequests: 0, models: 0, gpu: 0 })}\n`);
  process.exit(0);
}

const current = {
  state: { stateVersion: 7, stage: 'candidate' },
  mission: { id: 'MIS_REFRESH' },
  health: { status: 'ok', time: '2026-08-26T10:00:00.000Z' },
  tasks: [{ taskId: 'candidate-01', status: 'running', progress: 40 }],
};
const healthOnlyRefresh = structuredClone(current);
healthOnlyRefresh.health.time = '2026-08-26T10:00:01.500Z';
assert.equal(reconcileTuiSnapshot(current, healthOnlyRefresh), current, 'health clock must not redraw the dashboard');

const progressed = structuredClone(healthOnlyRefresh);
progressed.tasks[0].progress = 55;
assert.equal(reconcileTuiSnapshot(current, progressed), progressed, 'visible progress must update the dashboard');

const newMission = {
  state: { stateVersion: 12, activeMissionId: 'MIS_NEW', stage: 'diagnosis', missions: [{ id: 'MIS_NEW', title: 'New mission' }] },
  mission: { id: 'MIS_NEW', title: 'New mission' },
  health: current.health,
  tasks: [],
};
const staleMission = { ...current, state: { ...current.state, stateVersion: 8, activeMissionId: 'MIS_OLD' }, mission: { id: 'MIS_OLD' } };
assert.equal(reconcileTuiSnapshot(newMission, staleMission), newMission, 'older mission responses must not replace a newly published mission');

const operationSnapshot = reconcileOperationSnapshot(current, { state: newMission.state });
assert.equal(operationSnapshot.mission.id, 'MIS_NEW', 'mutation response must select the new active mission');
assert.deepEqual(operationSnapshot.tasks, [], 'publishing a new mission must clear old mission tasks');
assert.equal(formatOperationResultMessage('Resume mission', { state: { iterationStats: { loopStatus: 'running' } } }), 'Resume mission: running');
assert.equal(formatOperationResultMessage('Resume mission', { state: { iterationStats: { loopStatus: 'needs_human', loopStatusReason: 'runner_failed' } } }), 'Resume mission: still blocked (runner_failed)');
assert.equal(formatOperationResultMessage('Resume mission', { state: { stage: 'published', iterationStats: { loopStatus: 'completed' } } }), 'Resume mission: mission already completed');

const gate = createLatestRefreshGate();
const slowRequest = gate.begin();
const fastRequest = gate.begin();
assert.equal(gate.isLatest(slowRequest), false, 'a late stale response must not replace newer state');
assert.equal(gate.isLatest(fastRequest), true);

const retention = spawnSync(process.execPath, ['--expose-gc', fileURLToPath(import.meta.url), '--retention-child'], { encoding: 'utf8', timeout: 30000, windowsHide: true });
assert.equal(retention.status, 0, retention.error?.message || retention.stderr || retention.stdout);
const retained = JSON.parse(retention.stdout.trim().split('\n').at(-1));
assert.ok(retained.retainedSnapshots <= 2, `unchanged full snapshots must not accumulate in React's no-op update queue: ${JSON.stringify(retained)}`);
console.log(`[local-c500-tui-refresh] actual Ink App retained ${retained.retainedSnapshots}/61 snapshots after GC; pending unmount refresh stays stopped`);
console.log('[local-c500-tui-refresh] no-op refresh suppression and response ordering passed');
