// Real Ink rendering/input + archived production DTOs; no server or provider.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { PassThrough } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import React from 'react';
import { render } from 'ink';

const repository = process.env.OPERATOR_UX_REVIEW_SOURCE_ROOT || path.resolve('.');
const archiveRoot = path.join(repository, 'docs/development/evidence/acagemm-assessment-20261009');
const moduleRoot = process.argv.includes('--baseline') ? repository : path.resolve('.');
const load = relative => import(pathToFileURL(path.join(moduleRoot, relative)));
const { Dashboard } = await load('tools/local-c500-tester/components/Dashboard.mjs');
const { deriveTuiViewModel, operationalDetailLines, missionAcceptanceSummary } = await load('tools/local-c500-tester/tui-state.mjs');
const { missionHistoryLines } = await load('tools/local-c500-tester/mission-history.mjs');
const archived = JSON.parse(fs.readFileSync(path.join(archiveRoot, 'stable-attention-OP20-2026-10-09T16-08-23-670Z/final-state.json'), 'utf8'));
const archivedBytes = JSON.stringify(archived);
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const waitForFrame = async (ui, predicate) => {
  const deadline = Date.now() + 2000;
  while (!predicate(ui.frame()) && Date.now() < deadline) await delay(20);
};
const mount = async (element, { rows = 24, columns = 80 } = {}) => {
  const stdout = new PassThrough(), stdin = new PassThrough(), writes = [];
  Object.assign(stdout, { rows, columns, isTTY: true });
  Object.assign(stdin, { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
  stdout.on('data', chunk => writes.push(chunk.toString()));
  const instance = render(element, { stdout, stderr: stdout, stdin, exitOnCtrlC: false, patchConsole: false });
  await delay(80);
  return { writes, frame: () => stripVTControlCharacters([...writes].reverse().find(write => write.includes('Acagemm')) || ''),
    send: async input => { stdin.write(input); await delay(60); },
    close: async () => { const exited = instance.waitUntilExit(); instance.unmount(); await exited; instance.cleanup(); stdin.destroy(); stdout.destroy(); } };
};
const captures = [];
for (const rows of [24, 16]) {
  const ui = await mount(React.createElement(Dashboard, { snapshot: archived, viewport: { rows, columns: 80 } }), { rows });
  try {
    const frame = ui.frame(); captures.push({ case: 'archived-no-new-candidate', rows, frame });
    assert.match(frame, /未提出新候选/u, 'normal empty second generation must not look like a paused first Gate');
    assert.match(frame, /生成 2 次.*候选已测 1 次/u, 'baseline is not a second measured candidate');
    assert.ok(frame.split('\n').length <= rows - 1, 'actual Ink frame fits terminal');
  } finally { await ui.close(); }
}
if (process.argv.includes('--baseline')) throw new Error('Baseline unexpectedly passed the reported regression');

const { App } = await load('tools/local-c500-tester/app.mjs');
const { attachSavedMission, operationErrorLines, doctorFeedbackLines } = await load('tools/local-c500-tester/operation-feedback.mjs');
const { OperationDetails, physicalDetailLines, detailCapacity } = await load('tools/local-c500-tester/components/OperationDetails.mjs');
const { createMissionDraft, validateMissionDraft } = await load('tools/local-c500-tester/mission-form.mjs');
const { missionConfigurationFields, deriveMissionConfiguration } = await load('tools/local-c500-tester/mission-configuration.mjs');
const { missionSpecificationFromForm } = await load('tools/local-c500-tester/mission-spec.mjs');
const { CreateMissionForm } = await load('tools/local-c500-tester/components/CreateMissionForm.mjs');
const { assertProductionPreflight, readAgentPreflight } = await load('tools/local-c500-tester/production-api.mjs');
const evaluation = JSON.parse(fs.readFileSync(path.join(archiveRoot, 'stable-attention-OP20-2026-10-09T16-08-23-670Z/execution/evaluation-e303e5d719c2ed82c18af529a38836a6aca0d3bf07d4043a8d2e72cf6c4a802f.json'), 'utf8'));
assert.match(missionHistoryLines(evaluation, 1).join('\n'), /正常结束，未提出新候选/u);
const originalView = deriveTuiViewModel(archived);
assert.equal(originalView.generationOutcome.noCandidate, true);
assert.equal(originalView.generationOutcome.recordedGenerations, 2);
assert.equal(originalView.generationOutcome.measuredCandidates, 1);
assert.match(operationalDetailLines(originalView).join('\n'), /模型解释（未验证/u);
assert.equal(originalView.generationOutcome.latestMeasurement.value, 107.51999914646149);
assert.equal(originalView.generationOutcome.latestMeasurement.baselineValue, 106.36799782514572);
const foreign = structuredClone(archived); foreign.state.activeMissionId = 'OTHER';
assert.equal(deriveTuiViewModel(foreign).generationOutcome.noCandidate, false);
const drifted = structuredClone(archived);
drifted.tasks.find(task => task.payload.purpose === 'candidate').result.environment.candidateDigest = 'different';
assert.equal(deriveTuiViewModel(drifted).generationOutcome.latestMeasurement, null);
const baselineDrift = structuredClone(archived);
baselineDrift.tasks.find(task => task.payload.purpose === 'baseline').result.environment.candidateDigest = 'different';
assert.equal(deriveTuiViewModel(baselineDrift).generationOutcome.latestMeasurement.baselineValue, null);
assert.equal(JSON.stringify(archived), archivedBytes, 'projection must not alter archived evidence');

const legacy = JSON.parse(fs.readFileSync(path.join(archiveRoot, 'stable-attention-OP20-2026-10-09T17-51-43-280Z/final-state.json'), 'utf8'));
const legacyBytes = JSON.stringify(legacy);
assert.equal(legacy.mission.id, 'MIS_MV1CFMBU');
assert.equal(legacy.mission.testMatrix.testSpec.acceptancePolicy, undefined);
assert.equal(legacy.state.currentBest.retainedAs, 'accepted');
const legacySummary = missionAcceptanceSummary(legacy.mission);
assert.equal(legacySummary.mode, 'primary-only');
assert.equal(legacySummary.protectedProfiles, undefined);
assert.deepEqual(legacySummary.requiredProfiles, ['primary', 'small', 'boundary']);
assert.match(operationalDetailLines(deriveTuiViewModel(legacy)).join('\n'), /必测场景不等于保护场景/u);
for (const rows of [24, 16]) {
  const policyUi = await mount(React.createElement(Dashboard, { snapshot: legacy, viewport: { rows, columns: 80 } }), { rows });
  try { const frame = policyUi.frame();
    assert.match(frame, /primary-only/u); assert.match(frame, /未启用回退保护/u);
    assert.ok(frame.split('\n').length <= rows - 1);
    captures.push({ case: 'archived-primary-only-policy', missionId: legacy.mission.id, rows, frame });
  } finally { await policyUi.close(); }
}
const syntheticProtected = structuredClone(legacy.mission);
syntheticProtected.id = 'SYNTHETIC_POLICY_DISPLAY_ONLY';
syntheticProtected.testMatrix.testSpec.acceptancePolicy = { schemaVersion: 'operator-studio.acceptance-policy/v1',
  protectedProfiles: ['primary', 'small', 'boundary'], maxRegressionFraction: 0.03, successTarget: { mode: 'strict-improvement' } };
assert.equal(missionAcceptanceSummary(syntheticProtected).mode, 'protected');
assert.equal(missionAcceptanceSummary(syntheticProtected).maxRegressionPercent, 3);
syntheticProtected.testMatrix.testSpec.acceptancePolicy.schemaVersion = 'unknown';
assert.equal(missionAcceptanceSummary(syntheticProtected).mode, 'unknown');
assert.equal(JSON.stringify(legacy), legacyBytes, 'policy labels must not change archived Gate, adoption or configuration');

const paused = structuredClone(archived);
paused.mission.status = 'running'; paused.mission.executionMode = 'iterate';
paused.state.iterationStats.loopStatus = 'running'; paused.state.iterationStats.loopStatusReason = null;
paused.state.agent.candidateValidation = null; paused.state.agent.status = 'running';
paused.state.agent.resourceRelease = { confirmed: false, status: 'active' };
const started = Date.now() - 1000;
paused.state.iterationStats.roundBudget = { roundId: paused.mission.id + ':round:2', roundNumber: 2,
  startedAt: new Date(started).toISOString(), deadlineAt: new Date(started + 900000).toISOString(), budgetMs: 900000, status: 'active' };
const originalClock = JSON.stringify(paused.state.iterationStats.roundBudget);
assert.match(deriveTuiViewModel(paused).banner, /原时钟仍计时/u);
assert.match(operationalDetailLines(deriveTuiViewModel(paused)).join('\n'), /已经开始的工作未被此操作取消/u);
const quarantine = structuredClone(paused);
quarantine.state.iterationStats.loopStatus = 'needs_human'; quarantine.mission.status = 'needs_human';
quarantine.state.workflowRecovery.resourceRelease = { confirmed: false, status: 'unconfirmed', quarantined: true,
  reason: 'Original owner must confirm release', nextAction: 'Owner action END-RELEASE-DETAIL', resources: [{ kind: 'agent', id: quarantine.state.agent.runId, confirmed: false, status: 'unconfirmed' }] };
assert.equal(deriveTuiViewModel(quarantine).actions.resume, false);
assert.match(operationalDetailLines(deriveTuiViewModel(quarantine)).join('\n'), /END-RELEASE-DETAIL/u);
assert.equal(JSON.stringify(paused.state.iterationStats.roundBudget), originalClock);
for (const [label, snapshot] of [['pause-clock', paused], ['unconfirmed-release', quarantine]]) {
  for (const rows of [24, 16]) {
    const ui = await mount(React.createElement(Dashboard, { snapshot, viewport: { rows, columns: 80 } }), { rows });
    try { const frame = ui.frame(); captures.push({ case: label, rows, frame });
      assert.match(frame, label === 'pause-clock' ? /原时钟仍计时/u : /资源释放未确认/u);
      assert.ok(frame.split('\n').length <= rows - 1);
    } finally { await ui.close(); }
  }
}

const diagnostic = Object.assign(new Error('不能启动。' + '完整原因和资源处置说明。'.repeat(100) + 'END-ERROR-DETAIL'), {
  code: 'APPCONTAINER_PLAN_MISSING', status: 503,
  details: { agentCheck: { ready: false, code: 'APPCONTAINER_PLAN_MISSING', nextAction: '提供原批准 plan END-ACTION' }, apiKey: 'NEVER-SHOW-SECRET' },
});
assert.doesNotMatch(operationErrorLines(diagnostic).join('\n'), /NEVER-SHOW-SECRET/u);
const doctor = { runtime: { runtime: { mode: 'claude-code', connected: false }, testBackend: { kind: 'local-shared-gpu', liveHardware: true, publishable: false } },
  executionMode: 'local-shared-gpu', agentPreflight: { ready: false, agentCheck: { ready: false, code: diagnostic.code, detail: diagnostic.message } },
  checks: { python: { status: 'ok' }, cuda: { status: 'ok' } } };
assert.equal(await readAgentPreflight({ get: async route => {
  assert.equal(route, '/api/runtime/preflight'); return { preflight: doctor.agentPreflight };
} }), doctor.agentPreflight, 'canonical query envelope supplies the readiness record');
assert.equal((await readAgentPreflight({ get: async () => ({}) })).code, 'TUI_PREFLIGHT_RECEIPT_INVALID');
assert.equal((await readAgentPreflight({ get: async () => { throw diagnostic; } })).code, diagnostic.code);
assert.throws(() => assertProductionPreflight(doctor), error => error.code === 'LOCAL_C500_PREFLIGHT_FAILED' && error.message.includes(diagnostic.code));
assert.match(doctorFeedbackLines(doctor).join('\n'), /生成准入：未就绪/u);

const savedForm = { ...createMissionDraft(), ...JSON.parse(fs.readFileSync(path.join(archiveRoot, 'mission-acceptance-driver-result.json'), 'utf8')).savedForm,
  execution: 'generate-only' };
assert.equal(validateMissionDraft(savedForm), null);
const legacyForm = { ...savedForm, acceptancePolicyMode: 'legacy' };
assert.equal(missionSpecificationFromForm(legacyForm).testMatrix.testSpec.acceptancePolicy, undefined, 'summary does not enable a strategy');
for (const rows of [24, 16]) {
  const viewport = { rows, columns: 80 }, fields = missionConfigurationFields(legacyForm, 'review');
  for (const [label, expected] of [['性能判定', /primary-only/u], ['采用与达标', /未启用回退保护/u]]) {
    const at = fields.findIndex((_, index) => deriveMissionConfiguration(legacyForm, index, viewport, 'review').rows.some(row => row.selected && row.shortLabel === label));
    assert.ok(at >= 0);
    const formUi = await mount(React.createElement(CreateMissionForm, { draft: legacyForm, fieldIndex: at, editor: 'review', viewport }), { rows });
    try { const frame = formUi.frame(); assert.match(frame, expected); assert.ok(frame.split('\n').length <= rows - 1);
      captures.push({ case: 'primary-only-save-start-review', label, rows, frame });
    } finally { await formUi.close(); }
  }
}
const record = { id: 'DRAFT_UX', revision: 1, form: savedForm };
let state = { stateVersion: 1, missionDrafts: [record], missions: [], activeMissionId: null }, publishes = 0, resumes = 0;
const ui = await mount(React.createElement(App, { services: {
  loadTuiState: async () => ({ state: structuredClone(state), mission: state.missions[0] || null, health: {}, tasks: [] }),
  loadMissionConfigurationDraft: async () => ({ draft: structuredClone(record) }),
  publishMissionDraft: async () => {
    publishes++;
    state = { stateVersion: 2, activeMissionId: 'MIS_SAVED_UX', missionPaused: true, missionDrafts: [],
      missions: [{ id: 'MIS_SAVED_UX', title: 'Saved configuration', status: 'ready', executionMode: 'generate-only', goal: savedForm.goal }] };
    throw attachSavedMission(diagnostic, { missionId: 'MIS_SAVED_UX', state: structuredClone(state), started: false, imported: true });
  },
  resumeMission: async () => { resumes++; return { state: structuredClone(state) }; },
  runDoctor: async () => doctor,
} }));
try {
  await ui.send('1'); await ui.send('\r');
  for (let index = 0; index < missionConfigurationFields(savedForm).indexOf('configurationReview'); index++) await ui.send('\t');
  await ui.send('\r');
  for (let index = 0; index < missionConfigurationFields(savedForm, 'review').indexOf('reviewSubmit'); index++) await ui.send('\t');
  await ui.send('\r');
  await waitForFrame(ui, frame => frame.includes('MIS_SAVED_UX'));
  assert.match(ui.frame(), /MIS_SAVED_UX/u, 'failed launch opens the already saved Mission');
  assert.match(ui.frame(), /已保存.*启动未确认/u);
  assert.equal(publishes, 1); assert.equal(state.missionDrafts.length, 0); assert.equal(state.missions.length, 1);
  captures.push({ case: 'saved-after-start-rejection', rows: 24, frame: ui.frame() });
  await ui.send('h');
  const readable = [];
  for (let page = 0; page < 9; page++) { readable.push(ui.frame()); await ui.send('\u001b[6~'); }
  assert.ok(readable.join('\n').replaceAll(/\s/gu, '').includes('END-ERROR-DETAIL'), 'long message final characters remain reachable');
  assert.match(readable.join('\n'), /END-ACTION/u);
  assert.doesNotMatch(readable.join('\n'), /NEVER-SHOW-SECRET/u);
  assert.ok(readable.every(frame => frame.includes('[Esc] 返回')));
  captures.push({ case: 'saved-start-error-pages', rows: 24, pages: readable });
  await ui.send('\u001b'); await ui.send('d');
  const doctorPages = [];
  for (let page = 0; page < 6; page++) { doctorPages.push(ui.frame()); await ui.send('\u001b[6~'); }
  assert.match(doctorPages.join('\n'), /APPCONTAINER_PLAN_MISSING/u);
  assert.ok(doctorPages.join('\n').replaceAll(/\s/gu, '').includes('END-ERROR-DETAIL'), 'Doctor final characters remain reachable');
  captures.push({ case: 'doctor-agent-preflight-pages', rows: 24, pages: doctorPages });
  await ui.send('\u001b'); await ui.send(' ');
  assert.equal(resumes, 1, 'explicit retry uses existing resume, never creates again');
  assert.equal(publishes, 1);
} finally { await ui.close(); }

let correctionCalls = 0;
const createError = Object.assign(new Error(diagnostic.message), { code: diagnostic.code, status: diagnostic.status, details: diagnostic.details });
const correctionState = { stateVersion: 1, missionDrafts: [record], missions: [], activeMissionId: null };
const correctionUi = await mount(React.createElement(App, { services: {
  loadTuiState: async () => ({ state: structuredClone(correctionState), mission: null, health: {}, tasks: [] }),
  loadMissionConfigurationDraft: async () => ({ draft: structuredClone(record) }),
  publishMissionDraft: async form => { correctionCalls++; assert.equal(form.goal, savedForm.goal); throw createError; },
} }));
try {
  await correctionUi.send('1'); await correctionUi.send('\r');
  for (let index = 0; index < missionConfigurationFields(savedForm).indexOf('configurationReview'); index++) await correctionUi.send('\t');
  await correctionUi.send('\r');
  for (let index = 0; index < missionConfigurationFields(savedForm, 'review').indexOf('reviewSubmit'); index++) await correctionUi.send('\t');
  // A rejected create has no saved receipt. Retain the review/form, display the
  // entire error, then return to the same explicit confirmation without retry.
  await correctionUi.send('\r'); await waitForFrame(correctionUi, frame => frame.includes('[Ctrl+E]'));
  assert.match(correctionUi.frame(), /提交预览/u); assert.match(correctionUi.frame(), /APPCONTAINER_PLAN_MISSING/u);
  await correctionUi.send('\u0005');
  assert.match(correctionUi.frame(), /状态与错误说明/u);
  const pages = [];
  for (let page = 0; page < 9; page++) { pages.push(correctionUi.frame()); await correctionUi.send('\u001b[6~'); }
  assert.ok(pages.join('\n').replaceAll(/\s/gu, '').includes('END-ERROR-DETAIL'));
  await correctionUi.send('\u001b');
  assert.match(correctionUi.frame(), /提交预览/u);
  assert.equal(correctionCalls, 1); assert.equal(correctionState.missionDrafts.length, 1);
  captures.push({ case: 'create-rejected-form-retained', rows: 24, pages, returnedFrame: correctionUi.frame() });
} finally { await correctionUi.close(); }

for (const rows of [16, 24]) {
  const lines = operationErrorLines(diagnostic), viewport = { rows, columns: 80 }, physical = physicalDetailLines(lines, viewport);
  for (let offset = 0; offset < physical.length; offset += detailCapacity(viewport)) {
    const page = await mount(React.createElement(OperationDetails, { lines, viewport, offset }), { rows });
    try { const frame = page.frame(); assert.ok(frame.split('\n').length <= rows - 1); assert.match(frame, /\[Esc\] 返回/u); }
    finally { await page.close(); }
  }
}
if (process.env.OPERATOR_UX_REVIEW_CAPTURE_FILE) fs.writeFileSync(process.env.OPERATOR_UX_REVIEW_CAPTURE_FILE,
  JSON.stringify({ scope: 'CPU-only actual Ink render/input; services injected; original historical DTO unchanged', captures, publishes, resumes,
    modelRequests: 0, gpuRequests: 0, listenerServices: 0 }, null, 2) + '\n');
console.log('PASS archived no-candidate, frozen primary-only/explicit protected policy, pause/release, complete errors/Doctor and saved-Mission retry through actual Ink');
