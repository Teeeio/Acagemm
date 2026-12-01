import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { render } from 'ink';
import { App } from '../tools/local-c500-tester/app.mjs';
import { api, createMissionContinuation } from '../tools/local-c500-tester/production-api.mjs';
import { deriveTuiViewModel, resolveDashboardCommand } from '../tools/local-c500-tester/tui-state.mjs';
import { displayWidth } from '../tools/local-c500-tester/components/chrome.mjs';

// Real keyboard and Ink output, with CPU service fixtures only. No HTTP server,
// persisted user data, actual Runtime, provider, or device execution is needed.
const startedAt = Date.now();
const semanticDigest = `sha256:${'a'.repeat(64)}`;
const manifestDigest = `sha256:${'b'.repeat(64)}`;
const originalGoal = '在保持 layer_norm 语义的前提下，延迟相对基线至少提升20%';
const nextGoal = '在保持 layer_norm 语义的前提下，延迟相对基线至少提升30%';
const parent = { id: 'MIS_GOAL_PARENT', title: '原冻结任务', goal: originalGoal, status: 'completed',
  projectId: 'PROJECT_GOAL', operator: 'layer_norm', executionMode: 'iterate', missionBudgetMs: 3_600_000,
  semanticSnapshot: { digest: semanticDigest },
  currentBest: { candidateId: 'frozen-best', frozenCandidate: { reference: { missionId: 'MIS_GOAL_PARENT', manifestDigest } } } };
const snapshotFor = (patch = {}) => {
  const mission = { ...structuredClone(parent), ...(patch.mission || {}) };
  return { mission, health: {}, tasks: [], state: {
    stateVersion: 1, activeMissionId: mission.id, activeProjectId: mission.projectId, missions: [mission],
    stage: 'published', missionPaused: true, semanticSnapshot: structuredClone(mission.semanticSnapshot),
    currentBest: structuredClone(mission.currentBest),
    agent: { runId: 'released-generation', status: 'completed', resourceRelease: { confirmed: true } },
    researchAgent: { status: 'completed' }, baseline: { status: 'complete', materializer: { status: 'completed' } },
    iterationStats: { round: 2, loopStatus: 'completed' }, runtimeEvents: [], ...(patch.state || {}),
  } };
};
const pause = milliseconds => new Promise(resolve => setTimeout(resolve, milliseconds));
const waitFor = async (condition, label, details = () => '') => {
  const deadline = Date.now() + 2400;
  while (!condition() && Date.now() < deadline) await pause(20);
  assert.ok(condition(), `${label}${details() ? `\n${details()}` : ''}`);
};
const deferred = () => { let resolve; return { promise: new Promise(done => { resolve = done; }), resolve: value => resolve(value) }; };

// Probe the actual client method through its existing transport object. This
// replacement cannot start Runtime or make network requests, and is restored
// before the App fixture tests run.
const savedPost = api.post;
const clientRequest = { missionId: parent.id, requestId: '8d68508b-8f1c-4b83-abf5-13e1db029f19',
  goal: nextGoal, expectedSemanticDigest: semanticDigest, manifestDigest };
const clientChild = { ...structuredClone(parent), id: 'MIS_GOAL_CLIENT_CHILD', goal: nextGoal,
  continuationOrigin: { missionId: parent.id, manifestDigest, requestId: clientRequest.requestId } };
const clientReceipt = { state: { activeMissionId: clientChild.id, missions: [parent, clientChild] },
  missionId: clientChild.id, origin: { missionId: parent.id, manifestDigest }, started: false };
let returnedReceipt = clientReceipt, posts = 0;
try {
  api.post = async (pathname, body) => {
    posts += 1;
    assert.equal(pathname, `/api/missions/${encodeURIComponent(parent.id)}/continuations`, 'actual client uses the parent-specific continuation route');
    assert.deepEqual(body, { requestId: clientRequest.requestId, goal: nextGoal, expectedSemanticDigest: semanticDigest, manifestDigest },
      'actual client sends exactly the four frozen continuation body fields');
    return structuredClone(returnedReceipt);
  };
  assert.deepEqual(await createMissionContinuation(clientRequest), clientReceipt, 'actual client accepts a bound, unstarted child continuation receipt');
  for (const [label, mutate] of [
    ['wrong parent', receipt => { receipt.state.missions[1].continuationOrigin.missionId = 'MIS_WRONG_PARENT'; }],
    ['wrong manifest', receipt => { receipt.state.missions[1].continuationOrigin.manifestDigest = `sha256:${'c'.repeat(64)}`; }],
    ['wrong goal', receipt => { receipt.state.missions[1].goal = originalGoal; }],
    ['wrong active Mission', receipt => { receipt.state.activeMissionId = parent.id; }],
    ['already started', receipt => { receipt.started = true; }],
  ]) {
    returnedReceipt = structuredClone(clientReceipt); mutate(returnedReceipt);
    await assert.rejects(() => createMissionContinuation(clientRequest), { code: 'MISSION_CONTINUATION_RECEIPT_INVALID' },
      `actual client rejects a ${label} receipt`);
  }
  assert.equal(posts, 6, 'one valid and five invalid receipts use only the isolated POST substitute');
} finally { api.post = savedPost; }

for (const status of ['completed', 'published', 'stopped']) {
  const view = deriveTuiViewModel(snapshotFor({ mission: { status } }));
  assert.equal(view.actions.continueGoal, true, `${status} retains the bound goal-continuation action`);
  assert.equal(resolveDashboardCommand({ input: 'c', viewModel: view }), 'continueGoal');
  assert.equal(resolveDashboardCommand({ input: 'c', viewModel: view, busy: true }), null);
}
const frozenOnly = snapshotFor({ mission: { status: 'running', executionMode: 'generate-only', currentBest: null },
  state: { currentBest: null, iterationStats: { loopStatus: 'blocked', pendingValidation: {
    missionId: parent.id, candidateId: 'untested-frozen', status: 'awaiting_backend', manifestDigest,
  } } } });
assert.equal(deriveTuiViewModel(frozenOnly).actions.continueGoal, true, 'released generate-only frozen candidate can continue with a changed goal');
for (const [label, patch] of [
  ['active source', { mission: { status: 'running' }, state: { stage: 'candidate', missionPaused: false, iterationStats: { loopStatus: 'running' } } }],
  ['unreleased generation', { state: { agent: { runId: 'active-generation', status: 'completed', resourceRelease: { confirmed: false } } } }],
  ['unconfirmed release barrier', { state: { workflowRecovery: { resourceRelease: { confirmed: false, status: 'unconfirmed', resources: [] } } } }],
  ['unbound source', { state: { currentBest: null }, mission: { currentBest: null } }],
]) {
  const view = deriveTuiViewModel(snapshotFor(patch));
  assert.equal(view.actions.continueGoal, false, `${label} has no continuation entry`);
  assert.equal(resolveDashboardCommand({ input: 'c', viewModel: view }), null, `${label} rejects a hidden shortcut too`);
}

const previousRefresh = process.env.OPERATOR_TUI_REFRESH_MS;
const previousAnimation = process.env.OPERATOR_TUI_ANIMATE;
process.env.OPERATOR_TUI_REFRESH_MS = '1000';
process.env.OPERATOR_TUI_ANIMATE = '0';
const mount = async (initial, serviceOverrides = {}) => {
  let snapshot = structuredClone(initial), frame = '';
  const output = new PassThrough();
  Object.assign(output, { columns: 80, rows: 12, isTTY: true });
  const input = new PassThrough();
  Object.assign(input, { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
  output.on('data', chunk => { const next = stripVTControlCharacters(String(chunk)); if (next.trim()) frame = next.trimEnd(); });
  const calls = { creates: [], resumes: [] };
  const services = {
    loadTuiState: async () => structuredClone(snapshot),
    selectMission: async missionId => { assert.equal(missionId, snapshot.mission.id); return { state: structuredClone(snapshot.state) }; },
    createMissionContinuation: async body => { calls.creates.push(structuredClone(body)); throw new Error('unexpected fixture create'); },
    resumeMission: async body => { calls.resumes.push(structuredClone(body)); throw new Error('unexpected fixture resume'); },
    ...serviceOverrides,
  };
  const rendered = render(React.createElement(App, { services }), { stdout: output, stderr: output, stdin: input,
    debug: true, patchConsole: false, exitOnCtrlC: false });
  const api = { input, calls, services, visible: () => frame,
    setSnapshot: next => { snapshot = structuredClone(next); },
    close: async () => { const exited = rendered.waitUntilExit(); rendered.unmount(); await exited; rendered.cleanup(); } };
  await waitFor(() => frame.includes('进入已有 Mission'), 'home renders through real Ink', () => frame);
  input.write('1');
  await waitFor(() => frame.includes('选择要进入的任务'), 'keyboard opens Mission selection');
  input.write('\r');
  await waitFor(() => frame.includes('当前步骤'), 'keyboard opens the frozen parent Dashboard');
  return api;
};

try {
  const original = snapshotFor();
  const originalBytes = JSON.stringify(original);
  const ui = await mount(original);
  try {
    assert.match(ui.visible(), /\[C\]/u, '80x12 Dashboard keeps the completed Mission continuation shortcut visible');
    ui.input.write('c');
    await waitFor(() => ui.visible().includes('新目标（计算语义保持不变）'), 'C opens the goal editor');
    assert.ok(ui.visible().includes(originalGoal), `the editor prefills the original goal\n${ui.visible()}`);
    for (const key of ['Enter', 'Esc', 'Ctrl+U']) assert.ok(ui.visible().includes(`[${key}]`), `${key} remains visible at 80x12`);
    const lines = ui.visible().split('\n');
    assert.ok(lines.length <= 10, 'goal editor stays inside the existing 12-row viewport budget');
    assert.ok(lines.every(line => displayWidth(line) <= 80), 'goal editor does not exceed the 80-column viewport');
    ui.input.write('\u0015');
    await waitFor(() => ui.visible().includes('请输入新的优化目标'), 'Ctrl+U clears the original goal before entering replacement text');
    ui.input.write('取消的目标');
    await waitFor(() => ui.visible().includes('取消的目标'), 'cancel fixture accepts editable goal text');
    ui.input.write('\u001b');
    await waitFor(() => ui.visible().includes('当前步骤'), 'Esc returns to the original Dashboard', ui.visible);
    assert.equal(ui.calls.creates.length, 0, 'cancel never creates a continuation');
    assert.equal(ui.calls.resumes.length, 0, 'cancel never starts an execution');

    ui.input.write('c');
    await waitFor(() => ui.visible().includes('新目标（计算语义保持不变）'), 'the original parent can be edited again after cancel');
    ui.input.write('\u0015');
    await waitFor(() => ui.visible().includes('请输入新的优化目标'), 'the reopened editor still supports Ctrl+U');
    ui.input.write(nextGoal);
    await waitFor(() => ui.visible().includes(nextGoal), 'plain goal input replaces the prefilled goal');
    let attempts = 0;
    const admitted = deferred();
    ui.services.createMissionContinuation = async body => {
      ui.calls.creates.push(structuredClone(body));
      attempts += 1;
      if (attempts === 1) throw Object.assign(new Error('续接保存失败 fixture'), { code: 'CONTINUATION_FIXTURE_FAILED' });
      return admitted.promise;
    };
    ui.input.write('\r');
    await waitFor(() => ui.visible().includes('续接保存失败 fixture'), 'create failure is visible in the editor');
    assert.ok(ui.visible().includes(nextGoal), 'create failure preserves the edited goal');
    assert.equal(ui.calls.resumes.length, 0, 'failed creation never resumes anything');
    ui.input.write('\r');
    await waitFor(() => ui.calls.creates.length === 2, 'explicit retry reaches the original API service');
    ui.input.write('\r');
    await pause(60);
    assert.equal(ui.calls.creates.length, 2, 'busy submission rejects duplicate Enter');
    const firstBody = ui.calls.creates[0];
    assert.deepEqual(Object.keys(firstBody).sort(), ['missionId', 'requestId', 'goal', 'expectedSemanticDigest', 'manifestDigest'].sort(), 'only the frozen continuation API input is sent');
    assert.deepEqual({ ...firstBody, requestId: undefined }, { missionId: parent.id, requestId: undefined, goal: nextGoal, expectedSemanticDigest: semanticDigest, manifestDigest });
    assert.match(firstBody.requestId, /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu, 'one edit session has a stable UUID identity');
    assert.deepEqual(ui.calls.creates[1], firstBody, 'retry reuses exactly the same goal, parent, semantic/source bindings and request identity');

    const child = { ...structuredClone(parent), id: 'MIS_GOAL_CHILD', goal: nextGoal, status: 'paused',
      continuationOrigin: { missionId: parent.id, manifestDigest, requestId: firstBody.requestId } };
    const childState = { ...structuredClone(original.state), stateVersion: 2, activeMissionId: child.id,
      missions: [structuredClone(parent), child], stage: 'candidate', missionPaused: true,
      agent: { status: 'idle' }, iterationStats: { loopStatus: 'paused', round: 0 } };
    ui.setSnapshot({ ...original, mission: child, state: childState });
    ui.services.resumeMission = async body => {
      ui.calls.resumes.push(structuredClone(body));
      const started = { ...childState, stateVersion: 3, missionPaused: false, iterationStats: { loopStatus: 'running', round: 1 } };
      ui.setSnapshot({ ...original, mission: child, state: started });
      return { state: started };
    };
    admitted.resolve({ state: childState, missionId: child.id, origin: { missionId: parent.id, manifestDigest }, started: false });
    await waitFor(() => ui.calls.resumes.length === 1 && ui.visible().includes(child.id) && ui.visible().includes('当前步骤'), 'successful create selects the child and continues through the existing resume port');
    assert.deepEqual(ui.calls.resumes, [{ expectedMissionId: child.id }], 'only the newly returned child is resumed');
    assert.equal(JSON.stringify(original), originalBytes, 'the parent snapshot, frozen semantic identity and source reference remain unchanged');
  } finally { await ui.close(); }

  const corrected = await mount(snapshotFor());
  try {
    corrected.input.write('c');
    await waitFor(() => corrected.visible().includes('新目标（计算语义保持不变）'), 'correction fixture opens the goal editor');
    corrected.input.write('\u0015');
    await waitFor(() => corrected.visible().includes('请输入新的优化目标'), 'correction fixture clears its prefilled goal');
    corrected.input.write(nextGoal);
    await waitFor(() => corrected.visible().includes(nextGoal), 'correction fixture enters its first goal');
    corrected.services.createMissionContinuation = async body => {
      corrected.calls.creates.push(structuredClone(body));
      throw Object.assign(new Error('目标修正前的失败 fixture'), { code: 'CONTINUATION_CORRECTION_FIXTURE' });
    };
    corrected.input.write('\r');
    await waitFor(() => corrected.visible().includes('目标修正前的失败 fixture'), 'the rejected request stays editable');
    corrected.input.write('\u0015');
    await waitFor(() => corrected.visible().includes('请输入新的优化目标'), 'the rejected goal can be cleared');
    const correctedGoal = '在保持 layer_norm 语义的前提下，延迟相对基线至少提升35%';
    corrected.input.write(correctedGoal);
    await waitFor(() => corrected.visible().includes(correctedGoal), 'the corrected 35 percent target stays visible');
    corrected.input.write('\r');
    await waitFor(() => corrected.calls.creates.length === 2, 'the corrected goal reaches the continuation port');
    const [rejected, changed] = corrected.calls.creates;
    assert.notEqual(changed.requestId, rejected.requestId, 'changing a failed request body allocates a new journal request identity');
    assert.deepEqual({ ...changed, requestId: rejected.requestId, goal: rejected.goal }, rejected,
      'correcting a goal preserves the original parent, frozen semantic digest and source manifest');
    assert.equal(changed.goal, correctedGoal, 'the new request carries the corrected supported 35 percent goal');
    assert.equal(corrected.calls.resumes.length, 0, 'rejected fixture requests never resume an execution');
  } finally { await corrected.close(); }

  const switched = await mount(snapshotFor());
  try {
    switched.input.write('c');
    await waitFor(() => switched.visible().includes('新目标（计算语义保持不变）'), 'switch fixture opens the goal editor');
    switched.input.write('\u0015');
    await waitFor(() => switched.visible().includes('请输入新的优化目标'), 'switch fixture clears its prefilled goal');
    switched.input.write(nextGoal);
    await waitFor(() => switched.visible().includes(nextGoal), 'switch fixture retains the replacement goal');
    const other = { ...structuredClone(parent), id: 'MIS_OTHER_WORKSPACE', title: '另一个工作区' };
    const next = snapshotFor(); next.mission = other;
    next.state = { ...next.state, stateVersion: 2, activeMissionId: other.id, missions: [parent, other] };
    switched.setSnapshot(next);
    await waitFor(() => switched.visible().includes('选择要进入的任务'), 'a polled workspace switch leaves the stale goal editor');
    switched.input.write('\r');
    await pause(80);
    assert.equal(switched.calls.creates.length, 0, 'Enter after switching the active parent cannot create from the old edit session');
    assert.equal(switched.calls.resumes.length, 0, 'switching workspace cannot resume an unrelated Mission');
  } finally { await switched.close(); }
} finally {
  if (previousRefresh === undefined) delete process.env.OPERATOR_TUI_REFRESH_MS; else process.env.OPERATOR_TUI_REFRESH_MS = previousRefresh;
  if (previousAnimation === undefined) delete process.env.OPERATOR_TUI_ANIMATE; else process.env.OPERATOR_TUI_ANIMATE = previousAnimation;
}
console.log(`[mission-goal-continuation-tui] actual client route/body/receipt validation, admission, 80x12 goal editor, cancel, failed retry/corrected goal identities, busy guard, child-only resume and workspace-switch fence passed (${Date.now() - startedAt} ms); CPU fixtures only`);
