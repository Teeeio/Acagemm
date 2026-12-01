import assert from 'node:assert/strict';
import { PassThrough, Writable } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { render } from 'ink';
import { App } from '../tools/local-c500-tester/app.mjs';
import { api, revalidateMissionReference } from '../tools/local-c500-tester/production-api.mjs';
import { deriveTuiViewModel, operationalDetailLines, resolveDashboardCommand } from '../tools/local-c500-tester/tui-state.mjs';
import { formatOperationResultMessage } from '../tools/local-c500-tester/tui-refresh.mjs';
import { semanticTestSpecDigest } from '../client-runtime/semantic-snapshot.mjs';

const copy = value => structuredClone(value);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (predicate, label) => {
  const end = Date.now() + 2800;
  while (!predicate() && Date.now() < end) await delay(30);
  assert.ok(predicate(), label);
};
const missionId = 'MIS_REFERENCE_REVALIDATE', runId = 'RUN_ORIGINAL_REFERENCE';
const digest = `sha256:${'a'.repeat(64)}`;
const testSpec = { schemaVersion: 'operator-studio.test-spec/v1', correctness: { requestedCases: 24 }, benchmark: { primaryProfile: 'primary' } };
const semanticSnapshot = { schemaVersion: 'operator-studio.semantic-snapshot/v1', status: 'frozen', version: 1, digest };
const binding = { missionId, runId, requestId: 'ORIGINAL_REQUEST', expectedSemanticDigest: digest, expectedSnapshotVersion: 1,
  expectedTestSpecDigest: semanticTestSpecDigest(testSpec), deadlineAt: '2026-10-26T17:00:00.000Z' };
const failure = { code: 'BASELINE_MATERIALIZER_VALIDATION_FAILED', message: 'Materialized baseline run.py 未通过结构校验：missing=- banned=undeclared-import',
  details: { banned: ['undeclared-import'], missing: [] } };
const materializer = { runId, status: 'failed', phase: 'Baseline materializer 结果校验失败', startedAt: '2026-10-26T16:52:00.000Z',
  resourceRelease: { confirmed: true, status: 'confirmed' }, preparation: { binding }, error: failure, result: null };
const mission = { id: missionId, title: 'layer_norm', status: 'ready', stage: 'diagnosis', executionMode: 'generate-only', missionBudgetStartedAt: null,
  missionPaused: true, sourcePolicy: { referencePreparation: 'agent-semantic-v1', allowSemanticFallback: true }, semanticSnapshot,
  testMatrix: { testSpec }, baseline: { status: 'missing', evidence: null, materializer }, iterationStats: { round: 0, loopStatus: 'idle' } };
let state = { stateVersion: 1, activeMissionId: missionId, missions: [copy(mission)], missionPaused: true, missionBudgetStartedAt: null,
  baseline: copy(mission.baseline), semanticSnapshot: copy(semanticSnapshot), iterationStats: { round: 0, loopStatus: 'idle' }, agent: {},
  tokenUsage: { totalTokens: 54410, coverage: '1/1 runs exact' } };
const currentMission = () => state.missions.find(item => item.id === state.activeMissionId);
const snapshot = () => ({ state: copy(state), mission: copy(currentMission()), tasks: [], health: {} });
const mirror = () => { currentMission().baseline = copy(state.baseline); state.stateVersion++; };
const originalApi = { ...api };
const posts = [];
let stillInvalid = true, wrongReceipt = false, prepareCalls = 0, confirmations = 0, resumes = 0;
api.get = async pathname => { assert.equal(pathname, '/api/state'); return { state: copy(state) }; };
api.post = async (pathname, body) => {
  posts.push({ pathname, body: copy(body) });
  assert.equal(pathname, `/api/missions/${missionId}/reference/revalidate`, 'reuse must not reach prepare, model, confirmation or candidate start');
  assert.deepEqual(body, { expectedRunId: runId, expectedSemanticDigest: digest, expectedSnapshotVersion: 1, expectedTestSpecDigest: semanticTestSpecDigest(testSpec) });
  const retained = state.baseline.materializer;
  retained.preparation.revalidations = [...(retained.preparation.revalidations || []), { status: stillInvalid ? 'failed' : 'completed' }];
  if (!stillInvalid) Object.assign(retained, { status: 'completed', phase: '原参考复核通过', error: null,
    result: { runPy: 'def run(x):\n    return x\n', report: { assumptions: ['N=0 returns an empty tensor'] } } });
  mirror();
  return { revalidated: true, runId: wrongReceipt ? 'WRONG_RUN' : runId, state: copy(state), materializer: copy(retained) };
};
api.patch = async () => { throw new Error('Reuse must not unpause a Mission'); };
const makeUi = async services => {
  let frame = '';
  const output = new Writable({ write(chunk, _encoding, done) {
    const value = stripVTControlCharacters(String(chunk));
    if (value.includes('Acagemm')) frame = value.trimEnd();
    if (/ERROR|TypeError|ReferenceError/u.test(value)) process.stderr.write(value);
    done();
  } });
  Object.assign(output, { columns: 120, rows: 32, isTTY: false });
  const input = new PassThrough();
  Object.assign(input, { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
  const instance = render(React.createElement(App, { services }), { stdout: output, stderr: output, stdin: input, patchConsole: false, exitOnCtrlC: false });
  await delay(90);
  return { frame: () => frame, async press(value) { input.write(value); await delay(90); }, async close() { instance.unmount(); await delay(10); instance.cleanup(); } };
};

try {
  let view = deriveTuiViewModel(snapshot());
  assert.equal(view.failure.code, failure.code, 'current reference validation errors remain visible while iteration is idle/paused');
  assert.equal(view.clockStarted, false);
  assert.equal(view.actions.revalidateReference, true);
  assert.equal(view.actions.prepareReference, false);
  assert.equal(resolveDashboardCommand({ input: 'g', viewModel: view }), 'revalidateReference');
  assert.match(operationalDetailLines(view).join('\n'), /undeclared-import/u);
  assert.doesNotMatch(operationalDetailLines(view).join('\n'), /原轮次和 Mission 时钟仍继续/u);
  assert.match(formatOperationResultMessage('复核已有参考', { state, revalidatingReference: true }), /未通过.*BASELINE_MATERIALIZER_VALIDATION_FAILED/u);
  assert.doesNotMatch(formatOperationResultMessage('创建并准备参考', { state, preparingReference: true }), /completed/u);

  const failedResult = await revalidateMissionReference();
  assert.equal(failedResult.revalidatingReference, true);
  assert.equal(failedResult.started, false);
  assert.equal(failedResult.runId, null);
  assert.equal(failedResult.state.baseline.materializer.status, 'failed', 'HTTP 200 does not claim reference success');
  assert.deepEqual(failedResult.state.baseline.materializer.preparation.binding, binding);
  wrongReceipt = true;
  await assert.rejects(revalidateMissionReference(), error => error.code === 'REFERENCE_RECEIPT_INVALID');
  wrongReceipt = false;
  for (const patch of [{ error: { code: 'PROVIDER_UNAVAILABLE' } }, { status: 'cancelled' }, { resourceRelease: { confirmed: false } },
    { preparation: { binding: { ...binding, missionId: 'FOREIGN_MISSION' } } }]) {
    const previous = copy(state.baseline.materializer);
    Object.assign(state.baseline.materializer, patch); mirror();
    const before = posts.length;
    await assert.rejects(revalidateMissionReference(), error => error.code === 'REFERENCE_REVALIDATION_NOT_READY');
    assert.equal(posts.length, before, 'invalid/released-owner inputs never submit a revalidation');
    state.baseline.materializer = previous; mirror();
  }

  // Start an injected asynchronous preparation, then observe failure through an
  // ordinary refresh. The original submitted toast must change with real state.
  state.baseline.materializer = { status: 'idle' }; mirror();
  const services = { loadTuiState: async () => snapshot(), selectMission: async () => ({ state: copy(state) }),
    prepareMissionReference: async () => {
      prepareCalls++;
      state.baseline.materializer = { ...copy(materializer), status: 'running', phase: '正在准备参考', error: null, resourceRelease: { confirmed: false } }; mirror();
      return { missionId, state: copy(state), preparingReference: true, referencePreparationRunId: runId, runId: null, started: false };
    },
    revalidateMissionReference,
    confirmMissionReference: async () => { confirmations++; throw new Error('Revalidation never confirms a reference'); },
    resumeMission: async () => { resumes++; return { state: copy(state), runId: 'RESUMED_CANDIDATE', started: true }; } };
  process.env.OPERATOR_TUI_REFRESH_MS = '1000';
  const ui = await makeUi(services);
  try {
    await ui.press('1'); await ui.press('\r'); await ui.press('g');
    assert.equal(prepareCalls, 1);
    assert.match(ui.frame(), /请求已提交/u);
    state.baseline.materializer = copy(materializer); mirror();
    await until(() => ui.frame().includes(failure.code), 'asynchronous failure appears without a new action');
    assert.match(ui.frame(), /参考准备失败/u);
    assert.match(ui.frame(), /参考准备未通过/u);
    assert.match(ui.frame(), /复核已有参考/u);
    assert.doesNotMatch(ui.frame(), /原时钟仍计时|原轮次和 Mission 时钟仍继续|创建并准备参考.*completed/u);
    await ui.press('h');
    assert.match(ui.frame(), /undeclared-import/u, 'H details preserve current materializer validation error');
    await ui.press('\u001b');
    await ui.press('g');
    assert.match(ui.frame(), /已有参考复核未通过/u);
    assert.equal(prepareCalls, 1, 'G on validation failure reuses existing files instead of calling prepare again');
    stillInvalid = false;
    await ui.press('g');
    assert.match(ui.frame(), /\[Space\]/u);
    assert.match(ui.frame(), /\[V\]/u);
    assert.doesNotMatch(ui.frame(), /\[Y\]|参考待确认|明确确认后继续/u);
    assert.equal(state.baseline.materializer.preparation.confirmation, undefined);
    assert.equal(confirmations, 0); assert.equal(resumes, 0);
    assert.equal(state.missionBudgetStartedAt, null);
    assert.equal(state.iterationStats.round, 0);
    assert.deepEqual(state.baseline.materializer.preparation.binding, binding);
    assert.equal(state.baseline.status, 'missing');
    assert.equal(state.baseline.evidence, null);
    await delay(1100);
    assert.equal(resumes, 0, 'revalidation/refresh never auto-starts a generation or prepares a new reference');
    await ui.press('y');
    assert.equal(confirmations, 0, 'Y no longer confirms or starts a reference');
    await ui.press(' ');
    assert.equal(resumes, 1, 'Space resumes the recovered original reference without viewing or confirming it');
    assert.equal(prepareCalls, 1);
    assert.equal(confirmations, 0);
  } finally { await ui.close(); }
  console.log('[reference-revalidation-tui] error/H/live-toast, original-run binding, failed-200 refusal, G reuse without automatic generation and optional V/explicit Space with no Y confirmation passed; no model or hardware');
} finally { Object.assign(api, originalApi); }
