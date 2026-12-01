// Bounded form/client/Ink checks. All Runtime and model effects are injected;
// Git is used only for the existing disposable managed-source intake.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { render } from 'ink';
import { semanticTestSpecDigest } from '../client-runtime/semantic-snapshot.mjs';

const temporary = await mkdtemp(path.join(os.tmpdir(), 'acagemm-reference-tui-'));
process.env.LOCAL_C500_TESTER_HOME = temporary;
process.env.OPERATOR_RUNTIME_MODE = 'claude-code';
process.env.OPERATOR_TEST_BACKEND = 'disabled';
process.env.OPERATOR_TUI_REFRESH_MS = '80';
delete process.env.OPERATOR_LOCAL_C500_MOCK;
delete process.env.OPERATOR_LOCAL_C500_SIMULATION;
delete process.env.OPERATOR_SIMULATION;
const [{ createMissionDraft, missionFormFields, editMissionForm, missionFieldOptions },
  { missionReferenceMode, missionSpecificationFromForm },
  { deriveTuiViewModel, resolveDashboardCommand, referencePreparationLines }, client, { App }, { deriveWorkflowActivity }] = await Promise.all([
  import('../tools/local-c500-tester/mission-form.mjs'),
  import('../tools/local-c500-tester/mission-spec.mjs'),
  import('../tools/local-c500-tester/tui-state.mjs'),
  import('../tools/local-c500-tester/production-api.mjs'),
  import('../tools/local-c500-tester/app.mjs'),
  import('../tools/local-c500-tester/components/WorkflowActivityIndicator.mjs'),
]);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const valid = {
  ...createMissionDraft(), operator: 'affine', goal: 'preserve affine semantics',
  language: 'pytorch-python', target: 'nvidia-gpu',
  semanticInputs: 'x:float32[N]@contiguous', semanticOutputs: 'y:float32[N]@contiguous',
  semanticMath: 'y = x + 1', semanticConstraints: 'preserve dtype', semanticBoundaries: 'N=0 returns empty',
  seed: '0', requestedCases: '24', requiredCategories: 'minimal,boundary', atol: '1e-3', rtol: '0',
  requiredProfiles: 'primary,boundary', primaryProfile: 'primary', warmup: '50', repeats: '200', settleTolerance: '0.02', maxSettlements: '8',
};
const snapshotDigest = `sha256:${'1'.repeat(64)}`;
const semanticSnapshot = { schemaVersion: 'operator-studio.semantic-snapshot/v1', status: 'frozen', version: 1, digest: snapshotDigest };
let state = { stateVersion: 1, activeMissionId: null, missions: [] };
let calls = [];
let admittedRunCalls = 0;
const copy = value => structuredClone(value);
const currentMission = () => state.missions.find(mission => mission.id === state.activeMissionId);
const health = { service: 'operator-studio-client-runtime', runtime: { mode: client.resolveAgentRuntimeMode() }, testBackend: { kind: client.resolveLocalC500LaunchMode().acceleratorBackendId || 'local-c500', mock: client.resolveLocalC500LaunchMode().mock },
  __bridge: { pid: process.pid, ownerPid: process.pid, port: client.apiPort, runtimeContractVersion: 9, runtimeDir: path.join(client.testerHome, 'runtime') } };
const originalFetch = globalThis.fetch;
const originalApi = { ...client.api };
globalThis.fetch = async url => {
  assert.equal(String(url), `${client.apiBaseUrl}/api/health`, 'client must not probe hardware or call a model');
  return { ok: true, json: async () => copy(health) };
};
await mkdir(path.join(temporary, 'runtime'), { recursive: true });
await writeFile(path.join(temporary, 'runtime', 'operator-studio.pid'), String(process.pid));
client.api.get = async pathname => {
  calls.push(['GET', pathname]);
  if (pathname === '/api/projects') return { projects: [], activeProjectId: null };
  if (pathname === '/api/state') return { state: copy(state) };
  throw new Error(`Unexpected GET ${pathname}`);
};
client.api.post = async (pathname, body) => {
  calls.push(['POST', pathname, copy(body)]);
  if (pathname === '/api/projects/import') return { project: { id: 'PROJECT_REFERENCE', root: body.root, repository: body.sourceRepository } };
  if (pathname === '/api/projects/PROJECT_REFERENCE/select') return {};
  if (pathname === '/api/missions') {
    const mission = { ...copy(body), id: 'MISSION_REFERENCE', semanticSnapshot: { ...semanticSnapshot, status: 'draft' }, status: 'ready',
      baseline: { status: 'missing', evidence: null, materializer: { status: 'idle' } }, iterationStats: { round: 0 } };
    state = { stateVersion: state.stateVersion + 1, activeMissionId: mission.id, missions: [mission], missionPaused: true,
      semanticSnapshot: copy(mission.semanticSnapshot), missionBudgetStartedAt: null,
      baseline: copy(mission.baseline), iterationStats: { round: 0, loopStatus: 'idle' }, agent: {} };
    return { state: copy(state) };
  }
  if (pathname.endsWith('/semantic/freeze')) {
    assert.deepEqual(Object.keys(body), ['snapshot'], 'initial metadata freeze must not request reference rebinding');
    assert.deepEqual(body.snapshot, currentMission().semanticSnapshot);
    assert.equal(body.snapshot.status, 'draft');
    assert.equal(body.snapshot.version, 1);
    assert.equal(state.missionPaused, true);
    assert.equal(state.missionBudgetStartedAt, null);
    assert.equal(state.iterationStats.round, 0);
    assert.equal(state.agent.runId, undefined);
    currentMission().semanticSnapshot = copy(semanticSnapshot);
    state.semanticSnapshot = copy(semanticSnapshot);
    state.stateVersion++;
    return { snapshot: copy(semanticSnapshot), state: copy(state) };
  }
  if (pathname.endsWith('/reference/prepare')) {
    assert.equal(currentMission().semanticSnapshot.status, 'frozen', 'reference preparation requires server-frozen semantics');
    assert.equal(body.expectedSemanticDigest, currentMission().semanticSnapshot.digest);
    assert.equal(body.expectedSnapshotVersion, currentMission().semanticSnapshot.version);
    assert.match(body.requestId, /^[0-9a-f-]{36}$/u);
    assert.match(body.expectedTestSpecDigest, /^sha256:[0-9a-f]{64}$/u);
    assert.equal(body.continueOnReady, true, 'ordinary preparation asks Runtime to continue after frozen-contract admission');
    state.baseline.materializer = { status: 'running', runId: 'REFERENCE_RUN', preparation: { continuation: { status: 'pending' },
      binding: { missionId: currentMission().id, runId: 'REFERENCE_RUN', requestId: body.requestId,
        continueOnReady: body.continueOnReady,
        expectedSemanticDigest: body.expectedSemanticDigest, expectedSnapshotVersion: body.expectedSnapshotVersion,
        expectedTestSpecDigest: body.expectedTestSpecDigest } }, resourceRelease: { confirmed: false } };
    currentMission().baseline = copy(state.baseline);
    state.stateVersion++;
    return { state: copy(state), referencePreparationRunId: 'REFERENCE_RUN' };
  }
  if (pathname.endsWith('/reference/confirm')) {
    throw new Error('TUI must not require a separate reference confirmation');
  }
  if (pathname.endsWith('/runs')) {
    assert.equal(body.startDraft, true);
    assert.equal(body.goal, currentMission().goal);
    const materializer = state.baseline.materializer, binding = materializer.preparation?.binding;
    if (materializer.status !== 'completed' || materializer.resourceRelease?.confirmed !== true
      || binding?.missionId !== currentMission().id || binding.runId !== materializer.runId
      || binding.expectedSemanticDigest !== currentMission().semanticSnapshot.digest
      || binding.expectedSnapshotVersion !== currentMission().semanticSnapshot.version
      || binding.expectedTestSpecDigest !== semanticTestSpecDigest(currentMission().testMatrix.testSpec)) {
      throw Object.assign(new Error('原参考未通过冻结身份与资源释放校验'), { code: 'REFERENCE_NOT_READY' });
    }
    assert.equal(materializer.preparation.confirmation, undefined, 'legacy ready reference goes directly to the original RunService admission');
    admittedRunCalls++;
    return { state: copy(state), runId: 'CANDIDATE_RUN' };
  }
  throw new Error(`Unexpected POST ${pathname}`);
};
client.api.patch = async pathname => { throw new Error(`Unexpected PATCH ${pathname}`); };

const makeSnapshot = () => ({ state: copy(state), mission: copy(currentMission()), tasks: [], health: {} });
const mount = async services => {
  const input = new PassThrough(), output = new PassThrough();
  Object.assign(input, { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
  Object.assign(output, { isTTY: true, columns: 120, rows: 30 });
  let text = '', frame = '';
  output.on('data', chunk => { const value = stripVTControlCharacters(String(chunk)); text += value;
    if (value.includes('Acagemm')) frame = value;
    if (/ERROR|TypeError|ReferenceError/u.test(value)) process.stderr.write(value); });
  const instance = render(React.createElement(App, { services }), { stdin: input, stdout: output, stderr: output, exitOnCtrlC: false, patchConsole: false });
  await delay(100);
  return { text: () => text, frame: () => frame, async press(value) { input.write(value); await delay(100); },
    async close() { instance.unmount(); await delay(10); instance.cleanup(); input.destroy(); output.destroy(); } };
};

try {
  assert.equal(missionReferenceMode(valid), 'agent');
  assert.ok(missionFormFields(valid).includes('baselineMode'));
  assert.ok(!missionFormFields(valid).includes('baselineFile'));
  assert.equal(missionFieldOptions(valid, 'baselineMode').filter(option => option.selected)[0].value, 'agent');
  const index = missionFormFields(valid).indexOf('baselineMode');
  const switched = editMissionForm({ draft: valid, fieldIndex: index, key: { rightArrow: true } }).draft;
  assert.equal(missionReferenceMode(switched), 'file');
  assert.ok(missionFormFields(switched).includes('baselineFile'));
  assert.throws(() => missionSpecificationFromForm({ ...switched, execution: 'generate-only' }), /baselineFile/u);
  const imported = { ...valid, baselineFile: 'oracle.py', importedFiles: [{ path: 'oracle.py' }] };
  assert.equal(missionReferenceMode(imported), 'file', 'legacy files retain import behavior');
  assert.ok(missionSpecificationFromForm(imported).sourceFiles.some(file => file.role === 'oracle'));
  const semantic = missionSpecificationFromForm({ ...imported, baselineMode: 'agent', execution: 'generate-only' });
  assert.equal(semantic.baselineFile, undefined);
  assert.ok(!semantic.sourceFiles.some(file => file.role === 'oracle'));
  assert.equal(semantic.sourcePolicy.referencePreparation, 'agent-semantic-v1');
  assert.equal(semantic.sourcePolicy.allowSemanticFallback, true);
  assert.equal(semantic.testMatrix.testSpec.correctness.requestedCases, 24);
  assert.equal(semantic.testMatrix.testSpec.benchmark.repeats, 200);

  calls = [];
  await client.publishMissionDraft({ ...valid, execution: 'save' });
  assert.ok(!calls.some(call => /\/semantic\/freeze$|\/reference\/prepare$|\/runs$/u.test(call[1])), 'save creates no Agent work or automatic freeze');
  // The next isolated creation should not invoke stop against an unrelated live Mission.
  state = { stateVersion: state.stateVersion + 1, activeMissionId: null, missions: [] };
  calls = [];
  const prepared = await client.publishMissionDraft({ ...valid, execution: 'generate-only' });
  assert.equal(prepared.preparingReference, true);
  assert.equal(prepared.started, false);
  assert.equal(prepared.runId, null);
  assert.equal(prepared.referencePreparationRunId, 'REFERENCE_RUN');
  assert.equal(calls.find(call => call[1] === '/api/missions')[2].start, false);
  assert.equal(calls.find(call => call[1] === '/api/missions')[2].executionMode, 'generate-only');
  assert.deepEqual(calls.filter(call => call[0] === 'POST' && /\/missions$|\/semantic\/freeze$|\/reference\/prepare$/u.test(call[1])).map(call => call[1]),
    ['/api/missions', '/api/missions/MISSION_REFERENCE/semantic/freeze', '/api/missions/MISSION_REFERENCE/reference/prepare']);
  assert.ok(!calls.some(call => /\/runs$/u.test(call[1])), 'preparing never starts a candidate');
  const runningPreparation = makeSnapshot();
  assert.equal(runningPreparation.state.missionPaused, true, 'saved draft pause remains unchanged during reference preparation');
  const runningView = deriveTuiViewModel(runningPreparation);
  assert.equal(runningView.paused, false, 'pending preparation is active work rather than a human confirmation pause');
  assert.equal(runningView.statusLabel, 'waiting');
  assert.equal(runningView.actions.pause, true);
  assert.equal(runningView.actions.resume, false);
  assert.deepEqual(deriveWorkflowActivity(runningPreparation), { active: true, color: 'cyan', label: '参考准备中' });
  assert.deepEqual(makeSnapshot(), runningPreparation, 'view projection does not mutate the original pause bit or Mission');
  const beforeIncompleteResume = calls.length;
  await assert.rejects(client.resumeMission(), error => error.code === 'GENERIC_MISSION_BASELINE_NOT_READY');
  assert.ok(!calls.slice(beforeIncompleteResume).some(call => call[0] === 'POST'), 'unfinished reference never submits a candidate');
  const runPy = 'def run(x):\n    return x + 1\n';
  Object.assign(state.baseline.materializer, { status: 'completed', result: { runPy, assumptions: ['N=0 returns an empty tensor'] } });
  await assert.rejects(client.resumeMission(), /参考|资源/u, 'successful reference still requires confirmed resource release');
  state.baseline.materializer.resourceRelease.confirmed = true;
  currentMission().baseline = copy(state.baseline);

  let view = deriveTuiViewModel(makeSnapshot());
  assert.equal(Boolean(view.actions.confirmReference), false);
  assert.equal(view.actions.resume, false);
  assert.equal(resolveDashboardCommand({ input: 'y', viewModel: view }), null);
  assert.equal(view.actions.pause || view.actions.stop, true, 'pending automatic continuation retains an interruption action');
  assert.equal(view.paused, false);
  assert.equal(view.statusLabel, 'waiting');
  assert.deepEqual(deriveWorkflowActivity(makeSnapshot()), { active: true, color: 'cyan', label: '参考校验与续接中' });
  const stopped = makeSnapshot();
  stopped.state.iterationStats.loopStatus = 'stopped';
  const stoppedView = deriveTuiViewModel(stopped);
  assert.equal(stoppedView.referencePreparation.autoPending, false);
  assert.equal(stoppedView.referencePreparation.ready, false);
  assert.equal(stoppedView.actions.resume, false, 'a stopped preparation cannot expose a continuation action');
  const attempted = makeSnapshot();
  attempted.state.baseline.materializer.preparation.continuation.status = 'attempted';
  attempted.mission.baseline = copy(attempted.state.baseline);
  assert.equal(deriveTuiViewModel(attempted).paused, false);
  assert.equal(deriveTuiViewModel(attempted).actions.resume, false, 'submitted continuation cannot be repeated with Space');
  assert.deepEqual(deriveWorkflowActivity(attempted), { active: false, color: 'cyan', label: '参考续接待核对' });
  assert.match(referencePreparationLines(makeSnapshot()).join('\n'), /N=0 returns an empty tensor/u);
  let confirmations = 0, resumptions = 0, pauses = 0;
  const services = { loadTuiState: async () => makeSnapshot(), selectMission: async () => ({ state: copy(state) }),
    pauseMission: async () => {
      pauses++;
      state.baseline.materializer.preparation.continuation.status = 'cancelled';
      currentMission().baseline = copy(state.baseline); state.stateVersion++;
      return { state: copy(state) };
    },
    confirmMissionReference: async () => { confirmations++; throw new Error('Viewing is optional and never confirms a reference'); },
    resumeMission: async () => { resumptions++; return client.resumeMission(); } };
  const beforeAutomaticRefresh = calls.length;
  const ui = await mount(services);
  try {
    await ui.press('1'); await ui.press('\r');
    assert.doesNotMatch(ui.frame(), /\[Y\]|明确确认后继续|参考待确认/u);
    await ui.press(' '); assert.equal(resumptions, 0);
    assert.equal(pauses, 1, 'Space during pending continuation performs the real pause action');
    assert.equal(state.missionPaused, true, 'explicit cancellation retains the original persisted pause bit');
    const cancelledView = deriveTuiViewModel(makeSnapshot());
    assert.equal(cancelledView.referencePreparation.autoPending, false);
    assert.equal(cancelledView.paused, true);
    assert.equal(cancelledView.statusLabel, 'paused');
    assert.equal(deriveWorkflowActivity(makeSnapshot()).active, false);
    assert.match(deriveWorkflowActivity(makeSnapshot()).label, /已暂停/u);
    assert.match(ui.frame(), /已暂停/u, 'active pause remains visible in the actual Ink frame');
    await delay(1100);
    assert.ok(!calls.slice(beforeAutomaticRefresh).some(call => /\/runs$|\/reference\/confirm$/u.test(call[1])), 'App refresh cannot initiate automatic continuation or confirm');
    await ui.press('v'); assert.match(ui.text(), /查看参考与假设/u);
    assert.match(ui.text(), /def run\(x\)/u);
    await ui.press('\u001b');
    await ui.press('y'); assert.equal(confirmations, 0);
    delete state.baseline.materializer.preparation.binding.continueOnReady;
    delete state.baseline.materializer.preparation.continuation;
    currentMission().baseline = copy(state.baseline); state.stateVersion++;
    await delay(1100);
    view = deriveTuiViewModel(makeSnapshot());
    assert.equal(view.actions.resume, true, 'old ready reference remains resumable without manual confirmation');
    assert.equal(resolveDashboardCommand({ input: ' ', viewModel: view }), 'resume');
    assert.match(ui.frame(), /\[Space\]/u);
    assert.doesNotMatch(ui.frame(), /\[Y\]|参考待确认/u);
    const before = calls.length;
    await ui.press(' ');
    assert.equal(resumptions, 1);
    assert.equal(confirmations, 0);
    const effectCalls = calls.slice(before).filter(call => call[0] === 'POST');
    assert.deepEqual(effectCalls.map(call => call[1]), ['/api/missions/MISSION_REFERENCE/runs'], 'Space uses one existing /runs command with no confirmation endpoint');
    assert.equal(admittedRunCalls, 1);
  } finally { await ui.close(); }

  const retained = copy(state.baseline.materializer);
  for (const status of ['running', 'failed', 'missing', 'completed']) {
    const materializer = state.baseline.materializer;
    Object.assign(materializer, { status, preparation: copy(retained.preparation), resourceRelease: { confirmed: status === 'failed' } });
    currentMission().baseline = copy(state.baseline);
    view = deriveTuiViewModel(makeSnapshot());
    assert.equal(Boolean(view.actions.confirmReference), false, `${status} never exposes manual confirmation`);
    assert.equal(view.actions.resume, false, `${status} cannot continue without successful released preparation`);
    assert.equal(resolveDashboardCommand({ input: 'y', viewModel: view }), null);
    if (status === 'failed') assert.equal(resolveDashboardCommand({ input: 'g', viewModel: view }), 'prepareReference');
    const before = admittedRunCalls;
    await assert.rejects(client.resumeMission(), /参考|基线|资源/u);
    assert.equal(admittedRunCalls, before, `${status} cannot be admitted to candidate generation`);
  }
  for (const patch of [{ expectedSemanticDigest: `sha256:${'2'.repeat(64)}` }, { expectedSnapshotVersion: 2 },
    { expectedTestSpecDigest: `sha256:${'3'.repeat(64)}` }, { missionId: 'FOREIGN_MISSION' }, { runId: 'FOREIGN_RUN' }]) {
    state.baseline.materializer = copy(retained);
    Object.assign(state.baseline.materializer.preparation.binding, patch);
    currentMission().baseline = copy(state.baseline);
    view = deriveTuiViewModel(makeSnapshot());
    if (patch.missionId || patch.runId) assert.equal(view.actions.resume, false, 'foreign preparation is not resumable');
    const originalReference = copy(state.baseline.materializer);
    const originalSnapshot = copy(currentMission().semanticSnapshot), originalSpec = copy(currentMission().testMatrix);
    const before = admittedRunCalls;
    await assert.rejects(client.resumeMission(), /参考|冻结|语义|身份/u);
    assert.equal(admittedRunCalls, before, 'frozen identity drift never admits candidate generation');
    assert.deepEqual(state.baseline.materializer, originalReference, 'refused admission preserves original reference bytes/binding');
    assert.deepEqual(currentMission().semanticSnapshot, originalSnapshot);
    assert.deepEqual(currentMission().testMatrix, originalSpec);
  }
  Object.assign(state.baseline.materializer, { status: 'failed', preparation: {}, resourceRelease: { confirmed: true } });
  currentMission().baseline = copy(state.baseline);
  let retries = 0;
  const retryUi = await mount({ ...services, prepareMissionReference: async () => { retries++; return client.prepareMissionReference(); } });
  try {
    await retryUi.press('1'); await retryUi.press('\r');
    await retryUi.press('y'); assert.equal(confirmations, 0, 'failed preparation ignores confirmation keys');
    const beforeRetry = calls.length;
    await retryUi.press('g'); assert.equal(retries, 1, 'explicit G retries a released failure');
    assert.ok(!calls.slice(beforeRetry).some(call => call[1].endsWith('/semantic/freeze')), 'already frozen retries retain their semantic snapshot');
    await retryUi.press('y'); assert.equal(confirmations, 0, 'running retry ignores confirmation keys');
  } finally { await retryUi.close(); }
  console.log('[reference-preparation-tui] no-file/save paths, bound Runtime continuation request, optional V, ignored Y, original ready reference Space-to-runs and frozen-identity/resource refusals passed; no model or hardware calls');
} finally {
  Object.assign(client.api, originalApi);
  globalThis.fetch = originalFetch;
  if (path.dirname(temporary) === os.tmpdir() && path.basename(temporary).startsWith('acagemm-reference-tui-')) await rm(temporary, { recursive: true, force: true });
}
