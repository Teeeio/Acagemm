import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createOperatorTestQueue } from '../client-runtime/operator-test-queue.mjs';

const payload = (requestId) => ({
  requestId, missionId: 'MIS_BACKEND_HOTPLUG', operator: 'identity',
  candidate: { digest: 'sha256:' + 'a'.repeat(64) },
  matrix: { environments: ['CPU'] }, deadline: new Date(Date.now() + 60_000).toISOString(),
});
const snapshot = (taskId, status = 'running') => ({ taskId, status,
  ...(status === 'running' ? {} : { resourceRelease: { confirmed: true }, result: { fixture: taskId } }),
});
const wait = (ms) => new Promise(resolve => setTimeout(resolve, ms));
const until = async (read, ready) => {
  const deadline = Date.now() + 2_000;
  let value;
  do { value = await read(); if (ready(value)) return value; await wait(5); } while (Date.now() < deadline);
  throw new Error('Fixture observation expired: ' + JSON.stringify(value));
};
const busy = backendId => error => error.code === 'OPERATOR_TEST_BACKEND_BUSY'
  && error.status === 409 && error.details?.backendId === backendId;
const unavailable = error => error.code === 'OPERATOR_TEST_BACKEND_UNAVAILABLE';
const port = (name) => {
  const calls = [];
  let state = 'running';
  let pollError = null;
  const client = {
    submit: async (content, options) => { calls.push({ lane: 'submit', content, deadline: options.deadline }); return snapshot(name); },
    get: async (taskId, options) => {
      calls.push({ lane: 'get', taskId, deadline: options.deadline });
      if (pollError) throw pollError;
      return snapshot(name, state);
    },
    cancel: async (taskId, options) => {
      calls.push({ lane: 'cancel', taskId, reason: options.reason, deadline: options.deadline });
      return snapshot(name, 'cancelled');
    },
    findByRequestId: async (requestId, missionId, content, options) => {
      calls.push({ lane: 'reconcile', requestId, missionId, content, deadline: options.deadline });
      return snapshot(name, state);
    },
  };
  return { client, calls, complete: () => { state = 'completed'; }, failPoll: () => { pollError = new Error('fixture poll unavailable'); } };
};

test('queue backend hotplug preserves unrelated tasks and frozen routing', { timeout: 15_000 }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'queue-backend-hotplug-'));
  const queues = [];
  const create = (name, backendId, serviceClient, options = {}) => {
    const queue = createOperatorTestQueue({ filePath: path.join(root, name + '.jsonl'), backendId,
      serviceClient, ioTimeoutMs: 500, taskTimeoutMs: 60_000, ...options });
    queues.push(queue);
    return queue;
  };
  try {
    await t.test('replacing and unloading idle A leaves active B calls, cancellation and clock intact', async () => {
      const a = port('a-original'), replacement = port('a-replacement'), b = port('b-only');
      const queue = create('unrelated', 'A', a.client);
      await queue.registerBackend({ backendId: 'B', serviceClient: b.client });
      const original = payload('unrelated-b');
      const submitted = await queue.submit(original, { backendId: 'B' });
      assert.equal((await queue.process()).status, 'running');
      await queue.registerBackend({ backendId: 'A', serviceClient: replacement.client });
      assert.equal((await queue.readBackends()).find(row => row.backendId === 'B').busy, true);
      await queue.unregisterBackend({ backendId: 'A' });
      assert.equal((await queue.readBackends()).some(row => row.backendId === 'A'), false);
      assert.equal((await queue.process()).status, 'running');
      const cancelled = await queue.cancel(submitted.taskId, { reason: 'fixture-stop' });
      const final = cancelled.status === 'cancelled' ? cancelled
        : await until(() => queue.readTask(submitted.taskId), row => row.status === 'cancelled');
      assert.equal(final.backendId, 'B');
      assert.equal(final.deadlineAt, submitted.deadlineAt);
      assert.equal(final.submittedAt, submitted.submittedAt);
      assert.deepEqual(final.payload, original);
      assert.equal(final.result.fixture, 'b-only');
      assert.deepEqual(b.calls.map(call => call.lane), ['submit', 'get', 'cancel']);
      assert.deepEqual(b.calls[0].content, original);
      assert.equal(b.calls[0].deadline <= original.deadline, true);
      assert.equal(b.calls[1].taskId, 'b-only');
      assert.equal(b.calls[2].taskId, 'b-only');
      assert.equal(b.calls[2].reason, 'fixture-stop');
      assert.equal(a.calls.length + replacement.calls.length, 0);
      await queue.unregisterBackend({ backendId: 'B' });
      const history = await queue.readTask(submitted.taskId);
      assert.equal(history.status, 'cancelled');
      assert.equal(history.backendId, 'B');
    });

    await t.test('waiting, running and quarantined A each block replacing and unloading A', async () => {
      for (const stage of ['waiting', 'running', 'quarantined']) {
        const a = port('a-' + stage), replacement = port('replacement-' + stage);
        const queue = create('busy-' + stage, 'A', a.client);
        const submitted = await queue.submit(payload('busy-' + stage));
        if (stage !== 'waiting') await queue.process();
        if (stage === 'quarantined') { a.failPoll(); await queue.process(); }
        assert.equal((await queue.readTask(submitted.taskId)).status, stage);
        const before = await readFile(queue.path, 'utf8');
        await assert.rejects(queue.registerBackend({ backendId: 'A', serviceClient: replacement.client }), busy('A'));
        await assert.rejects(queue.unregisterBackend({ backendId: 'A' }), busy('A'));
        const state = (await queue.readBackends()).find(row => row.backendId === 'A');
        assert.equal(state.busy, true);
        assert.deepEqual(state.taskIds, [submitted.taskId]);
        assert.equal(await readFile(queue.path, 'utf8'), before);
        assert.equal(replacement.calls.length, 0);
      }
    });

    await t.test('a timed-out raw response blocks replacement after separate terminal reconciliation', async () => {
      let answer, entered;
      const started = new Promise(resolve => { entered = resolve; });
      const raw = new Promise(resolve => { answer = resolve; });
      const a = port('raw-a'), replacement = port('raw-replacement');
      a.complete();
      a.client.submit = async () => { entered(); return raw; };
      const queue = create('raw-flight', 'A', a.client, { submitTimeoutMs: 200 });
      const submitted = await queue.submit(payload('raw-unsettled'));
      const processing = queue.process();
      await started;
      assert.equal((await processing).status, 'quarantined');
      assert.equal((await queue.process()).status, 'completed');
      const retained = await queue.readTask(submitted.taskId);
      assert.equal(retained.resourceRelease.confirmed, true);
      const backend = (await queue.readBackends()).find(row => row.backendId === 'A');
      assert.equal(backend.busy, true);
      assert.ok(backend.inFlight > 0);
      await assert.rejects(queue.registerBackend({ backendId: 'A', serviceClient: replacement.client }), busy('A'));
      await assert.rejects(queue.unregisterBackend({ backendId: 'A' }), busy('A'));
      const freshOwner = create('raw-flight', 'OTHER', port('other-default').client);
      await assert.rejects(freshOwner.registerBackend({ backendId: 'A', serviceClient: replacement.client }), busy('A'));
      answer(snapshot('raw-a', 'completed'));
      await until(() => queue.readBackends(), rows => rows.find(row => row.backendId === 'A').inFlight === 0);
      await queue.registerBackend({ backendId: 'A', serviceClient: replacement.client });
      await freshOwner.registerBackend({ backendId: 'A', serviceClient: replacement.client });
      assert.equal((await queue.readTask(submitted.taskId)).deadlineAt, submitted.deadlineAt);
      const reconciliations = a.calls.filter(call => call.lane === 'reconcile');
      assert.equal(reconciliations.length, 1);
      assert.equal(reconciliations[0].requestId, submitted.payload.requestId);
      assert.equal(reconciliations[0].missionId, submitted.payload.missionId);
      assert.deepEqual(reconciliations[0].content, submitted.payload);
    });

    await t.test('released A may be replaced and only a new task uses its new port', async () => {
      const a = port('old-a'), replacement = port('new-a');
      a.complete(); replacement.complete();
      const queue = create('released', 'A', a.client);
      const first = await queue.submit(payload('old-request'));
      await queue.process(); await queue.process();
      const history = await queue.readTask(first.taskId);
      assert.equal(history.status, 'completed');
      await queue.registerBackend({ backendId: 'A', serviceClient: replacement.client });
      assert.deepEqual(await queue.readTask(first.taskId), history);
      const next = await queue.submit(payload('new-request'));
      await queue.process(); await queue.process();
      assert.equal((await queue.readTask(next.taskId)).result.fixture, 'new-a');
      assert.equal(a.calls.filter(call => call.lane === 'submit').length, 1);
      assert.equal(replacement.calls.filter(call => call.lane === 'submit').length, 1);
      assert.equal(replacement.calls[0].content.requestId, 'new-request');
    });

    await t.test('restart keeps stored B routing despite default change and refuses missing backends without a write', async () => {
      const a = port('default-a'), b = port('retained-b');
      const queue = create('restart', 'A', a.client);
      await queue.registerBackend({ backendId: 'B', serviceClient: b.client });
      const original = payload('persisted-b');
      const submitted = await queue.submit(original, { backendId: 'B' });
      await assert.rejects(queue.submit(original, { backendId: 'A' }), error => error.code === 'OPERATOR_TEST_REQUEST_CONFLICT');
      await queue.process();
      await queue.dispose();
      const c = port('new-default-c'), resumedB = port('retained-b');
      resumedB.complete();
      const resumed = create('restart', 'C', c.client);
      await resumed.registerBackend({ backendId: 'B', serviceClient: resumedB.client });
      const beforeUnknown = await readFile(resumed.path, 'utf8');
      await assert.rejects(resumed.submit(payload('missing-new'), { backendId: 'NOT_INSTALLED' }), unavailable);
      assert.equal(await readFile(resumed.path, 'utf8'), beforeUnknown);
      const completed = await resumed.process();
      assert.equal(completed.status, 'completed');
      assert.equal(completed.backendId, 'B');
      assert.equal(completed.deadlineAt, submitted.deadlineAt);
      assert.deepEqual(completed.payload, original);
      assert.deepEqual(resumedB.calls.map(call => call.lane), ['get']);
      assert.equal(c.calls.length, 0);
      await resumed.unregisterBackend({ backendId: 'B' });
      assert.equal((await resumed.readTask(submitted.taskId)).status, 'completed');
      const missing = create('missing-stored', 'C', c.client);
      await writeFile(missing.path, beforeUnknown);
      await assert.rejects(missing.process(), unavailable);
      assert.equal(c.calls.length, 0, 'a missing persisted backend never falls back to the new default');
    });

    await t.test('legacy constructor and older rows without backendId use the declared default', async () => {
      const legacy = port('legacy-port'); legacy.complete();
      const queue = create('legacy', undefined, legacy.client);
      const first = await queue.submit(payload('legacy-request'));
      assert.equal(first.backendId, 'legacy');
      await queue.process(); await queue.process();
      assert.equal((await queue.readTask(first.taskId)).status, 'completed');
      const oldPort = port('old-row-default'); oldPort.complete();
      const oldQueue = create('old-row', 'DECLARED_DEFAULT', oldPort.client);
      const old = { ...await queue.readTask(first.taskId), taskId: 'old-row', status: 'waiting',
        remoteTaskId: null, submissionStartedAt: null, dispatchClaim: null, cancelClaim: null,
        payload: payload('pre-backend-row'), result: null, resourceRelease: { confirmed: true } };
      delete old.backendId;
      await writeFile(oldQueue.path, JSON.stringify(old) + '\n');
      assert.equal((await oldQueue.readTask('old-row')).backendId, 'DECLARED_DEFAULT');
      await oldQueue.process(); await oldQueue.process();
      assert.equal((await oldQueue.readTask('old-row')).status, 'completed');
      assert.equal(oldPort.calls.filter(call => call.lane === 'submit').length, 1);
    });

    await t.test('missing A recovery allows only B observation and cancellation, never new execution', async () => {
      const submittedAt = new Date().toISOString();
      const deadlineAt = new Date(Date.now() + 60_000).toISOString();
      // Deliberately persisted recovery records, not concurrent execution starts.
      const rows = [
        ['recovery-a', 'A', 'running', 'remote-a'],
        ['recovery-b', 'B', 'running', 'remote-b'],
        ['recovery-b-waiting', 'B', 'waiting', null],
      ].map(([taskId, backendId, status, remoteTaskId]) => ({
        schemaVersion: 2, taskId, backendId, status, submittedAt, deadlineAt,
        remoteTaskId, payload: payload(taskId), progress: 0, logs: [],
        result: null, error: null, lastError: null,
        attempts: { submit: 0, poll: 0, reconcile: 0, cancel: 0 }, failures: {},
        resourceRelease: { confirmed: status === 'waiting' },
      }));
      await writeFile(path.join(root, 'recovery-isolation.jsonl'), rows.map(row => JSON.stringify(row)).join('\n') + '\n');
      const b = port('remote-b');
      b.client.advance = async taskId => { b.calls.push({ lane: 'advance', taskId }); return snapshot('remote-b'); };
      const queue = create('recovery-isolation', 'B', b.client);
      const originalA = await queue.readTask('recovery-a');
      const observed = await queue.process();
      assert.equal(observed.taskId, 'recovery-b');
      assert.equal(observed.status, 'running');
      assert.equal(observed.deadlineAt, deadlineAt);
      assert.deepEqual(b.calls.map(call => call.lane), ['get']);
      assert.equal(b.calls[0].taskId, 'remote-b');
      const cancellation = await queue.cancel('recovery-b', { reason: 'recovery-stop-b' });
      const ended = cancellation.status === 'cancelled' ? cancellation
        : await until(() => queue.readTask('recovery-b'), row => row.status === 'cancelled');
      assert.equal(ended.deadlineAt, deadlineAt);
      assert.deepEqual(b.calls.map(call => call.lane), ['get', 'cancel']);
      assert.equal(b.calls[1].taskId, 'remote-b');
      assert.equal(b.calls[1].reason, 'recovery-stop-b');
      await assert.rejects(queue.process(), unavailable);
      assert.deepEqual(await queue.readTask('recovery-a'), originalA);
      assert.equal((await queue.readTask('recovery-b-waiting')).status, 'waiting');
      assert.equal((await queue.readTask('recovery-b-waiting')).attempts.submit, 0);
      assert.deepEqual(b.calls.map(call => call.lane), ['get', 'cancel']);
    });
  } finally {
    await Promise.allSettled(queues.map(queue => queue.dispose()));
    await rm(root, { recursive: true, force: true });
  }
});
