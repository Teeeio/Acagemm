import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createOperatorTestTool } from '../client-runtime/operator-test-tool.mjs';
import { createOperatorTestQueue } from '../client-runtime/operator-test-queue.mjs';
import { createAcceleratorEnvironmentResolver } from '../client-runtime/accelerator-package-adapter.mjs';

const target = { platform: 'fixture-cpu', device: 'fixture-cpu' };
const adapter = { id: 'fixture-cpu', version: '1', languages: ['python'] };
const admission = { manifest: { target, adapter }, admission: { preparedArtifactDigest: 'sha256:' + 'a'.repeat(64) } };
const capabilities = { backendId: 'fixture-cpu', queryIsReadOnly: true, idempotentSubmission: true, targets: [target], adapters: [adapter] };
const payload = requestId => ({ requestId, missionId: 'fixture-mission', operator: 'identity',
  candidate: { id: 'fixture-candidate', digest: 'sha256:' + 'b'.repeat(64) },
  matrix: { environments: ['fixture-cpu'] }, limits: { timeoutSeconds: 30 },
  deadline: new Date(Date.now() + 30_000).toISOString() });

async function fixture(t, { verify = async () => admission, caps = async () => capabilities,
  submit = async () => { throw new Error('Backend submit must not run in this fixture.'); },
  submitTimeoutMs = 1_000 } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'test-tool-submission-'));
  const calls = { submit: 0, get: 0, cancel: 0, lookup: 0 };
  const tool = createOperatorTestTool({ packages: { prepare: async () => {}, verifyAdmission: verify },
    backend: { capabilities: caps,
      submit: (...args) => { calls.submit++; return submit(...args); },
      get: async () => { calls.get++; return null; },
      cancel: async () => { calls.cancel++; return null; },
      findByRequestId: async () => { calls.lookup++; return null; } } });
  const queue = createOperatorTestQueue({ filePath: path.join(root, 'queue.jsonl'), serviceClient: tool,
    ioTimeoutMs: 1_000, submitTimeoutMs, maxAttempts: 2 });
  t.after(async () => { await queue.dispose(); await rm(root, { recursive: true, force: true }); });
  return { tool, queue, calls };
}

test('real qualification refusal becomes a released failed queue task without backend submission', async t => {
  // The production resolver produces the error; only its device probe is a CPU double.
  const resolver = createAcceleratorEnvironmentResolver({ backendId: 'local-metax-c500',
    probeOptions: { environment: {} }, probe: async () => ({ ready: false }) });
  let originalError;
  const { queue, calls } = await fixture(t, { verify: async () => {
    try { return await resolver.resolve('metax-c500'); }
    catch (error) { originalError = error; throw error; }
  } });
  const first = await queue.submit(payload('qualification-refused'));
  const second = await queue.submit(payload('next-request'));
  const failed = await queue.process();
  assert.equal(failed.taskId, first.taskId);
  assert.equal(failed.status, 'failed');
  assert.equal(failed.error.code, originalError.code);
  assert.equal(failed.error.message, originalError.message);
  assert.deepEqual(failed.error.details, originalError.details);
  assert.equal(failed.error.retryable, false);
  assert.equal(failed.resourceRelease.confirmed, true);
  assert.deepEqual(failed.submissionResolution, { status: 'not_started', confirmed: true,
    requestId: first.payload.requestId, observedAt: failed.submissionResolution.observedAt });
  assert.deepEqual(failed.payload, first.payload);
  assert.equal(failed.deadlineAt, first.deadlineAt);
  assert.equal(failed.remoteTaskId, null);
  assert.equal(failed.result, null);
  assert.equal((await queue.process()).taskId, second.taskId, 'a refused request no longer strands the queue');
  assert.deepEqual(calls, { submit: 0, get: 0, cancel: 0, lookup: 0 });
});

test('retryable pre-submit refusal retains the original payload, deadline and bounded retry policy', async t => {
  const { queue, calls } = await fixture(t, { verify: async () => {
    throw Object.assign(new Error('CPU admission temporarily unavailable'), { code: 'FIXTURE_ADMISSION_BUSY', retryable: true });
  } });
  const first = await queue.submit(payload('bounded-refusal'));
  const waiting = await queue.process();
  assert.equal(waiting.status, 'waiting');
  assert.equal(waiting.attempts.submit, 1);
  assert.equal(waiting.resourceRelease.confirmed, true);
  const failed = await queue.process();
  assert.equal(failed.status, 'failed');
  assert.equal(failed.attempts.submit, 2);
  assert.deepEqual(failed.payload, first.payload);
  assert.equal(failed.deadlineAt, first.deadlineAt);
  assert.equal(calls.submit, 0);
});

test('capability refusal is witnessed before submit through the real queue', async t => {
  for (const [name, caps] of [
    ['invalid-contract', async () => ({ ...capabilities, queryIsReadOnly: false })],
    ['target-mismatch', async () => ({ ...capabilities, targets: [] })],
  ]) await t.test(name, async t => {
    const { queue, calls } = await fixture(t, { caps });
    const first = await queue.submit(payload(name));
    const failed = await queue.process();
    assert.equal(failed.status, 'failed');
    assert.equal(failed.submissionResolution.requestId, first.payload.requestId);
    assert.equal(failed.resourceRelease.confirmed, true);
    assert.equal(calls.submit, 0);
  });
});

test('pre-submit deadline and abort receipts bind the request without altering the original errors', async t => {
  const { tool, calls } = await fixture(t);
  const controller = new AbortController(); controller.abort();
  for (const [name, options, code] of [
    ['expired', { deadline: new Date(Date.now() - 1).toISOString() }, 'TEST_TOOL_REQUEST_TIMEOUT'],
    ['invalid', { deadline: 'invalid' }, 'TEST_TOOL_SUBMIT_DEADLINE_INVALID'],
    ['aborted', { signal: controller.signal }, 'TEST_TOOL_REQUEST_ABORTED'],
  ]) {
    await assert.rejects(tool.submit(payload(name), options), error => {
      assert.equal(error.code, code);
      assert.deepEqual(error.submission, { status: 'not_started', confirmed: true, requestId: name });
      assert.equal(error.resourceRelease.confirmed, true);
      return true;
    });
  }
  assert.equal(calls.submit, 0);
});

test('an explicitly unreleased precheck resource cannot become a released queue task', async t => {
  const refusal = Object.assign(new Error('Precheck resource remains unresolved'), {
    code: 'FIXTURE_PRECHECK_UNRELEASED', resourceRelease: { confirmed: false, reason: 'Original resource owner is unresolved.' } });
  const { queue, calls } = await fixture(t, { verify: async () => { throw refusal; } });
  await queue.submit(payload('unreleased-precheck'));
  const result = await queue.process();
  assert.equal(result.status, 'quarantined');
  assert.equal(result.resourceRelease.confirmed, false);
  assert.equal(result.submissionResolution, undefined);
  assert.equal(refusal.submission, undefined);
  assert.equal(refusal.resourceRelease.confirmed, false);
  assert.equal(calls.submit, 0);
});

test('backend rejection, timeout and invalid response remain unknown after submit is called', async t => {
  for (const [name, submit] of [
    ['rejected', async () => { throw Object.assign(new Error('Backend outcome unknown'), { code: 'FIXTURE_SUBMIT_UNKNOWN' }); }],
    ['timeout', () => new Promise(() => {})],
    ['invalid-response', async () => ({})],
  ]) await t.test(name, async t => {
    const { queue, calls } = await fixture(t, { submit, submitTimeoutMs: 100 });
    const first = await queue.submit(payload(name));
    const next = await queue.submit(payload(name + '-next'));
    const result = await queue.process();
    assert.equal(result.status, 'quarantined');
    assert.equal(result.resourceRelease.confirmed, false);
    assert.equal(result.submissionResolution, undefined);
    assert.equal(calls.submit, 1);
    const reconciled = await queue.process();
    assert.equal(reconciled.taskId, first.taskId);
    assert.equal(reconciled.status, 'quarantined', 'null lookup must not release an uncertain submission');
    assert.equal((await queue.readTask(next.taskId)).status, 'waiting');
    assert.equal(calls.submit, 1);
  });
});

test('a late precheck refusal cannot repair an already timed-out queue claim', async t => {
  let rejectVerification;
  const { queue, calls } = await fixture(t, { submitTimeoutMs: 100,
    verify: () => new Promise((_, reject) => { rejectVerification = reject; }) });
  const first = await queue.submit(payload('late-precheck'));
  const quarantined = await queue.process();
  assert.equal(quarantined.status, 'quarantined');
  rejectVerification(Object.assign(new Error('Late CPU refusal'), { code: 'FIXTURE_LATE_REFUSAL' }));
  await new Promise(resolve => setImmediate(resolve));
  const retained = await queue.readTask(first.taskId);
  assert.deepEqual(retained, quarantined);
  assert.equal(calls.submit, 0);
});

test('queue-owned I/O keeps its original flight and accepts its late terminal receipt', async t => {
  for (const operation of ['advance', 'get', 'cancel', 'findByRequestId', 'submit']) await t.test(operation, async t => {
    const root = await mkdtemp(path.join(os.tmpdir(), 'test-tool-original-flight-'));
    const filePath = path.join(root, 'queue.jsonl'), original = payload('original-' + operation);
    const taskId = 'original-queue-task', remoteTaskId = 'original-backend-task';
    const seed = { taskId, backendId: 'fixture-cpu', payload: original,
      status: operation === 'submit' ? 'waiting' : 'running',
      remoteTaskId: ['submit', 'findByRequestId'].includes(operation) ? null : remoteTaskId,
      submittedAt: new Date().toISOString(), deadlineAt: original.deadline,
      attempts: {}, failures: {}, logs: [], resourceRelease: { confirmed: false, status: 'active' },
      ...(operation === 'cancel' ? { cancelRequested: true, cancelReason: 'task_deadline' } : {}) };
    await writeFile(filePath, JSON.stringify(seed) + '\n');
    let finish, observed, calls = 0;
    const backend = { capabilities: async () => capabilities, submit: async () => { throw Error('unexpected submit'); },
      get: async () => { throw Error('unexpected get'); }, cancel: async () => { throw Error('unexpected cancel'); },
      findByRequestId: async () => { throw Error('unexpected lookup'); },
      [operation]: (...args) => { calls++; observed = args.at(-1); return new Promise(resolve => { finish = resolve; }); } };
    const tool = createOperatorTestTool({ backend, requestTimeoutMs: 25,
      packages: { prepare: async () => {}, verifyAdmission: async () => admission } });
    const queue = createOperatorTestQueue({ serviceClient: tool, backendId: 'fixture-cpu', filePath,
      ioTimeoutMs: 100, submitTimeoutMs: 100 });
    t.after(async () => { await queue.dispose(); await rm(root, { recursive: true, force: true }); });
    const quarantined = await queue.process();
    assert.equal(quarantined.status, 'quarantined');
    assert.equal(quarantined.error.code, 'OPERATOR_TEST_IO_DEADLINE');
    assert.equal(quarantined.error.details.deadline, observed.deadline);
    assert.equal(observed.signal.aborted, true, 'The original queue abort reaches the actual backend operation');
    assert.ok(observed.timeoutMs > 25 && observed.timeoutMs <= 100);
    assert.equal((await queue.readBackends())[0].inFlight, 1, 'A timeout has not completed the original I/O');
    await assert.rejects(queue.unregisterBackend({ backendId: 'fixture-cpu' }), { code: 'OPERATOR_TEST_BACKEND_BUSY' });
    finish({ taskId: remoteTaskId, status: operation === 'cancel' ? 'cancelled' : 'completed',
      resourceRelease: { confirmed: true, status: 'confirmed' }, result: { marker: 'original-late-receipt' } });
    const until = Date.now() + 2000;
    while ((await queue.readBackends())[0].inFlight && Date.now() < until)
      await new Promise(resolve => setTimeout(resolve, 5));
    const settled = await queue.readTask(taskId);
    assert.equal((await queue.readBackends())[0].inFlight, 0);
    assert.equal(settled.status, operation === 'cancel' ? 'failed' : 'completed');
    if (operation === 'cancel') assert.equal(settled.error.code, 'OPERATOR_TEST_TASK_DEADLINE');
    assert.equal(settled.resourceRelease.confirmed, true);
    assert.equal(settled.remoteTaskId, remoteTaskId);
    assert.deepEqual(settled.payload, original);
    assert.equal(settled.deadlineAt, seed.deadlineAt);
    assert.equal(calls, 1, 'No replacement operation is needed to collect the original receipt');
    if (operation === 'cancel') assert.equal(observed.reason, 'task_deadline');
  });
});
