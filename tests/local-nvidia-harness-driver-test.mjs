// Client automation uses actual TUI eligibility and model DTOs; HTTP effects are fixtures.
import assert from 'node:assert/strict';
import { batchOutcomeCanContinue } from '../scripts/local-nvidia-harness/drive-experiment.mjs';

const batchOutcome = { status: 'stopped', releaseConfirmed: true, runtimeStopped: true, leaseReleased: true,
  sourceUnchanged: true, queueAudit: { consistent: true }, execution: { observedModel: 'response-model', attentionRequired: false, feedbackCount: 1 } };
assert.equal(batchOutcomeCanContinue(batchOutcome), true);
assert.equal(batchOutcomeCanContinue({ ...batchOutcome, execution: { observedModel: 'response-model', attentionRequired: true,
  stopReason: 'OPERATOR_REFERENCE_CACHE_FAILURE', stopFailure: { code: 'OPERATOR_REFERENCE_CACHE_FAILURE', role: 'backend' } } }), false,
  'a clean process exit with known infrastructure failure cannot advance to another operator');
assert.equal(batchOutcomeCanContinue({ ...batchOutcome, execution: { observedModel: 'response-model' } }), false,
  'legacy outcomes without a stop assessment must be reviewed, never assumed safe');
assert.equal(batchOutcomeCanContinue({ ...batchOutcome, error: { code: 'UNEXPECTED_ERROR' } }), false);
assert.equal(batchOutcomeCanContinue({ ...batchOutcome, queueAudit: { consistent: false } }), false);
assert.equal(batchOutcomeCanContinue({ ...batchOutcome, queueAudit: undefined }), false);
assert.equal(batchOutcomeCanContinue({ ...batchOutcome, execution: { observedModel: null, stopReason: 'mission_terminal' } }), false,
  'A provider timeout with no response must stop the batch despite a clean driver exit');
for (const key of ['releaseConfirmed', 'runtimeStopped', 'leaseReleased', 'sourceUnchanged']) {
  assert.equal(batchOutcomeCanContinue({ ...batchOutcome, [key]: false }), false);
}
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createServer } from 'node:http';
import { driveExperiment, stopExperimentResources, auditExperimentQueue } from '../scripts/local-nvidia-harness/drive-experiment.mjs';
import { createExecutionRecords, ensureExecutionClock } from '../scripts/local-nvidia-harness/execution-records.mjs';
import { observeClaudeModel } from '../client-runtime/model-observation.mjs';
import { deriveTuiViewModel } from '../tools/local-c500-tester/tui-state.mjs';
import { acquireExecutionLease } from '../scripts/local-nvidia-harness/execution-lease.mjs';
import { createOperatorTestQueue } from '../client-runtime/operator-test-queue.mjs';
import { createOperatorTestService } from '../client-runtime/application/operator-test-service.mjs';
import { createOperatorTestRoutes } from '../client-runtime/server/operator-test-routes.mjs';

const expected = { missionId: 'm1', experimentId: 'OP01-local-only-1', batchId: 'foundation', manifestDigest: 'a'.repeat(64), condition: 'local-only' };
function fixture({ unknownModel = false, mutate = () => {}, responseLost = null } = {}) {
  const calls = [], events = [], exports = [];
  let ticks = 0, round = 0, time = Date.now();
  const mission = { id: expected.missionId, status: 'paused', executionMode: 'generate-only',
    experiment: { id: expected.experimentId, batchId: expected.batchId, manifestDigest: `sha256:${expected.manifestDigest}`,
      condition: expected.condition, memory: { storageExperimentId: expected.experimentId } } };
  const state = { activeMissionId: mission.id, missions: [mission], missionPaused: true,
    missionBudgetMs: 1200000, iterationStats: {}, agent: {}, benchmark: {} };
  const generate = () => {
    round++; mission.status = 'running'; state.missionPaused = false;
    state.missionBudgetStartedAt ||= new Date(time).toISOString();
    const runId = `run-${round}`, threadId = `session-${round}`;
    state.agent = { runId, threadId, status: 'running', modelObservation: observeClaudeModel({
      runId, missionId: mission.id, sessionId: threadId,
      events: unknownModel ? [] : [{ type: 'assistant', session_id: threadId, message: { model: 'fixture-model' } }],
    }) };
    state.iterationStats.loopStatus = 'running';
  };
  const snapshot = () => {
    if (++ticks > 100) throw new Error('Fixture did not terminate');
    if (state.agent.status === 'running') {
      state.agent.status = 'completed'; state.agent.resourceRelease = { confirmed: true };
      state.missionPaused = true;
      state.iterationStats.pendingValidation = { missionId: mission.id, manifestDigest: `candidate-${round}`, status: 'awaiting_backend' };
    }
    const pt = state.iterationStats.pendingTest;
    if (pt?.status === 'baseline_running') pt.status = 'candidate_running';
    else if (pt?.status === 'candidate_running') { pt.status = 'results_ready'; pt.candidate = { taskId: `task-${round}` }; }
    mutate(state);
    return structuredClone({ state, mission, tasks: [] });
  };
  const effect = async (action, fn) => {
    assert.equal(events.at(-1)?.type, 'request', 'durable client intent precedes each effect');
    calls.push(action); fn();
    if (responseLost === action) throw new Error('Simulated lost HTTP response');
    return structuredClone({ state, runId: state.agent.runId, taskId: `task-${round}` });
  };
  const client = {
    loadProductionState: async () => snapshot(),
    resumeMission: () => effect('resumeMission', generate),
    submitPendingCandidate: () => effect('submitPendingCandidate', () => {
      state.iterationStats.pendingTest = { manifestDigest: state.iterationStats.pendingValidation.manifestDigest,
        baseline: { taskId: `baseline-task-${round}`, runId: `baseline-run-${round}` }, status: 'baseline_running' };
    }),
    settlePendingCandidate: () => effect('settlePendingCandidate', () => {
      state.iterationStats.pendingTest.status = 'settled';
      state.iterationStats.pendingFeedback = { ...state.iterationStats.pendingValidation, sourceRunId: state.agent.runId, status: 'ready' };
    }),
    continuePendingCandidate: () => effect('continuePendingCandidate', () => {
      const prior = state.iterationStats.pendingFeedback; generate();
      state.iterationStats.lastPendingContinuation = { ...prior, nextRunId: state.agent.runId };
      state.iterationStats.pendingValidation = state.iterationStats.pendingTest = state.iterationStats.pendingFeedback = null;
    }),
    readEvaluation: async () => ({ report: { missionId: mission.id, experiment: mission.experiment }, records: [] }),
  };
  const journal = { read: async () => structuredClone(events), append: async event => { events.push(structuredClone(event)); },
    exportEvaluation: async value => { exports.push(value); } };
  const drive = (options = {}) => driveExperiment({ client, viewModel: deriveTuiViewModel, expected,
    budget: { deadlineMs: time + 100000, maxEvidenceRounds: 2 }, journal, now: () => time,
    sleep: async ms => { time += ms; }, ...options });
  return { drive, state, calls, events, exports, client, journal, generate, snapshot };
}

const main = fixture();
const done = await main.drive();
assert.equal(done.stopReason, 'evidence_limit'); assert.equal(done.feedbackCount, 2);
assert.equal(batchOutcomeCanContinue({ ...batchOutcome, execution: { ...done,
  stopFailure: { role: 'candidate', code: 'OPERATOR_CORRECTNESS_MISMATCH', phase: 'correctness' } } }), true,
  'ordinary recorded candidate failures do not become an infrastructure batch stop');
assert.deepEqual(main.calls, ['resumeMission', 'submitPendingCandidate', 'settlePendingCandidate', 'continuePendingCandidate', 'submitPendingCandidate', 'settlePendingCandidate']);
assert.equal(main.exports.length, 2);
const start = main.state.missionBudgetStartedAt;
assert.equal((await main.drive()).feedbackCount, 2);
assert.equal(main.calls.length, 6, 'restart with completed feedback does not repeat commands');
assert.equal(main.state.missionBudgetStartedAt, start);

const lost = fixture({ responseLost: 'submitPendingCandidate' });
await assert.rejects(lost.drive(), /lost HTTP response/);
lost.client.submitPendingCandidate = async () => { throw new Error('Duplicate submission'); };
// Stop after recovering and consuming exactly the already-issued test.
const recovered = await lost.drive({ budget: { deadlineMs: Date.now() + 100000, maxEvidenceRounds: 1 } });
assert.equal(recovered.feedbackCount, 1);
assert.equal(lost.events.filter(item => item.type === 'receipt' && item.recovered).length, 1);

const uncertain = fixture();
uncertain.events.push({ type: 'request', requestId: 'not-sent', action: 'resumeMission' });
await assert.rejects(uncertain.drive(), { code: 'HARNESS_REQUEST_UNRESOLVED' });
assert.equal(uncertain.calls.length, 0);
const absentModel = fixture({ unknownModel: true });
await assert.rejects(absentModel.drive(), { code: 'HARNESS_MODEL_UNOBSERVED' });
assert.deepEqual(absentModel.calls, ['resumeMission']);
const foreign = fixture({ mutate: state => { state.activeMissionId = 'another'; } });
await assert.rejects(foreign.drive(), { code: 'HARNESS_MISSION_CONFLICT' }); assert.equal(foreign.calls.length, 0);
const expired = fixture();
assert.equal((await expired.drive({ budget: { deadlineMs: Date.now() - 1, maxEvidenceRounds: 2 } })).stopReason, 'harness_deadline');
assert.equal(expired.calls.length, 0);
const cacheError = { code: 'OPERATOR_REFERENCE_CACHE_FAILURE', role: 'backend', phase: 'correctness', message: 'stride byte view failed' };
const cacheBlocked = fixture({ mutate: state => {
  if (state.agent.runId) state.iterationStats.pendingTest = { status: 'failed', error: cacheError };
} });
const cacheStopped = await cacheBlocked.drive();
assert.equal(cacheStopped.attentionRequired, true);
assert.equal(cacheStopped.stopReason, cacheError.code);
assert.equal(cacheStopped.stopFailure.role, 'backend');
assert.deepEqual(cacheBlocked.calls, ['resumeMission'], 'do not retest or regenerate after an infrastructure stop');
assert.equal(batchOutcomeCanContinue({ ...batchOutcome, execution: cacheStopped }), false);
const unknownBlocked = fixture({ mutate: state => {
  if (state.agent.runId) state.iterationStats.pendingTest = { status: 'blocked', error: { code: 'NEW_UNKNOWN_BACKEND_STOP' } };
} });
assert.equal((await unknownBlocked.drive()).attentionRequired, true, 'unknown blocked outcomes fail closed');
assert.equal(done.attentionRequired, false, 'ordinary evidence-limit completion remains continuable');
const release = fixture({ mutate: state => { state.workflowRecovery = { resourceRelease: { confirmed: false, status: 'unconfirmed', resources: [] } }; } });
await assert.rejects(release.drive(), { code: 'HARNESS_RESOURCE_UNCONFIRMED' }); assert.equal(release.calls.length, 0);

const root = await fs.mkdtemp(path.join(os.tmpdir(), 'operator-harness-records-'));
try {
  // Real queue files + production HTTP routes: an unprojected waiting effect
  // has release=true/not_started but must be cancelled before a lease is freed.
  let backendCalls = 0;
  const forbiddenBackend = async () => { backendCalls++; throw new Error('Cleanup must not execute the queued operator'); };
  const queue = createOperatorTestQueue({ filePath: path.join(root, 'cleanup-queue.jsonl'),
    serviceClient: { submit: forbiddenBackend, get: forbiddenBackend, cancel: forbiddenBackend } });
  const payload = { operator: 'cleanup-fixture', candidate: { digest: 'sha256:fixture' }, matrix: { environments: ['fixture'] } };
  const orphan = await queue.submit({ ...payload, requestId: 'effect-before-journal', missionId: expected.missionId });
  const foreignTask = await queue.submit({ ...payload, requestId: 'other-request', missionId: 'another-mission' });
  const routes = createOperatorTestRoutes({ json: (response, status, value) => {
    response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(value));
  }, operatorTests: createOperatorTestService({ queue: { path: queue.path,
    list: queue.readTasks, get: queue.readTask, cancel: queue.cancel } }) });
  const server = createServer((request, response) => {
    routes({ request, response, url: new URL(request.url, 'http://localhost') }).then(handled => {
      if (!handled) { response.writeHead(404); response.end(); }
    }).catch(error => { response.writeHead(500); response.end(JSON.stringify({ error: error.message })); });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  const request = async (pathname, method = 'GET') => {
    const response = await fetch(base + pathname, { method });
    assert.equal(response.ok, true); return response.json();
  };
  try {
    const cleanupFixture = fixture(), cancelEvents = [], cancels = [];
    let time = Date.now(), stops = 0;
    const client = { loadProductionState: async () => ({ ...cleanupFixture.snapshot(), tasks: (await request('/api/operator-tests')).tasks }),
      stopMission: async () => { stops++; },
      api: { post: async pathname => { cancels.push(pathname); return request(pathname, 'POST'); } } };
    const options = { client, expected, journal: { append: async event => cancelEvents.push(event) },
      now: () => time, sleep: async ms => { time += ms; }, timeoutMs: 1000 };
    const cleanup = await stopExperimentResources(options);
    assert.equal(stops, 1); assert.equal(cleanup.releaseConfirmed, true);
    assert.deepEqual(cancels, [`/api/operator-tests/${orphan.taskId}/cancel`]);
    assert.equal(cleanup.tasks[0].status, 'cancelled');
    assert.equal((await queue.readTask(foreignTask.taskId)).status, 'waiting', 'never cancel a foreign Mission');
    assert.equal(backendCalls, 0, 'read-only HTTP list and cancellation must not dispatch waiting tasks');
    assert.deepEqual(cancelEvents.map(event => event.type), ['cleanup-cancel-request', 'cleanup-cancel-receipt']);
    const missing = auditExperimentQueue(cleanup.tasks, { records: [] });
    assert.equal(missing.consistent, false); assert.deepEqual(missing.unprojectedTaskIds, [orphan.taskId]);
    assert.equal(auditExperimentQueue(cleanup.tasks, { records: [{ kind: 'test', data: { testTaskId: orphan.taskId } }] }).consistent, true);
    assert.deepEqual(auditExperimentQueue([], { records: [{ kind: 'test', data: { testTaskId: 'missing' } }] }).missingQueueTaskIds, ['missing']);
    assert.equal((await stopExperimentResources(options)).releaseConfirmed, true);
    assert.equal(cancels.length, 1, 'reopening cleanup does not repeat confirmed cancellation');

    // Already-requested but unconfirmed cancellation cannot release resources.
    const pending = { ...orphan, status: 'cancel_requested', cancelRequested: true, resourceRelease: { confirmed: false } };
    const snapshot = cleanupFixture.snapshot();
    client.loadProductionState = async () => ({ ...snapshot, tasks: [pending] });
    const unconfirmed = await stopExperimentResources(options);
    assert.equal(unconfirmed.releaseConfirmed, false); assert.equal(cancels.length, 1);
    client.loadProductionState = async () => ({ ...snapshot, mission: { ...snapshot.mission, id: 'foreign' }, tasks: [pending] });
    await assert.rejects(stopExperimentResources(options), { code: 'HARNESS_MISSION_CONFLICT' });
    assert.equal(cancels.length, 1);

    // Lost cancellation responses fail closed and are not blindly resent.
    client.loadProductionState = async () => ({ ...snapshot, tasks: [orphan] });
    let lostResponses = 0;
    client.api.post = async () => { lostResponses++; throw new Error('Cancellation response lost'); };
    await assert.rejects(stopExperimentResources(options), /Cancellation response lost/);
    assert.equal(lostResponses, 1);
  } finally {
    await queue.dispose();
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  }

  const input = { rootDir: root, identity: { batch: 'one' }, wallMs: 10000, nowMs: Date.now() };
  const first = await ensureExecutionClock(input);
  assert.deepEqual(await ensureExecutionClock({ ...input, nowMs: input.nowMs + 9000 }), first);
  await assert.rejects(ensureExecutionClock({ ...input, wallMs: 20000 }), { code: 'HARNESS_ACCOUNTING_CONFLICT' });
  const records = await createExecutionRecords(root);
  await records.append({ type: 'request', requestId: 'one' });
  assert.equal((await (await createExecutionRecords(root)).read())[0].requestId, 'one');
  const report = { report: { missionId: 'm', unknownCost: null }, records: [] };
  assert.deepEqual(await records.exportEvaluation(report), await records.exportEvaluation(report));
  await fs.appendFile(path.join(records.directory, 'events.jsonl'), '{"partial":');
  await assert.rejects(records.read(), { code: 'HARNESS_ACCOUNTING_CONFLICT' });
  const identity = { experiment: 'one' };
  const lease = await acquireExecutionLease({ directory: root, identity });
  await assert.rejects(acquireExecutionLease({ directory: root, identity, recover: true }), { code: 'HARNESS_EXECUTOR_BUSY' });
  assert.equal(await lease.release({ confirmed: false }), false);
  assert.equal(await lease.release({ confirmed: true }), true);
  const deadPid = Number(execFileSync(process.execPath, ['-e', 'console.log(process.pid)'], { encoding: 'utf8', windowsHide: true }).trim());
  await fs.writeFile(path.join(root, 'harness-execution-lease.json'), JSON.stringify({ pid: deadPid, identity, token: 'crashed' }));
  await assert.rejects(acquireExecutionLease({ directory: root, identity }), { code: 'HARNESS_EXECUTOR_BUSY' });
  await assert.rejects(acquireExecutionLease({ directory: root, identity: { experiment: 'other' }, recover: true }), { code: 'HARNESS_EXECUTOR_BUSY' });
  const recoveredLease = await acquireExecutionLease({ directory: root, identity, recover: true });
  assert.equal(recoveredLease.recoveredFrom.pid, deadPid);
  assert.equal(await recoveredLease.release({ confirmed: false }), false);
  assert.equal(await recoveredLease.release({ confirmed: true }), true);
} finally {
  assert.ok(path.resolve(root).startsWith(path.join(path.resolve(os.tmpdir()), 'operator-harness-records-')));
  await fs.rm(root, { recursive: true, force: true });
}
console.log('PASS actual TUI actions, durable intent/recovery without duplicate test, original deadline, observed-model/release/identity barriers and canonical export retention (HTTP fixtures; no model/GPU)');
