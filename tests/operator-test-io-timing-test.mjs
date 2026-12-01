// CPU filesystem integration: no worker, Runtime, model or device is started.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createOperatorTestQueue } from '../client-runtime/operator-test-queue.mjs';
import { createOperatorTestTool } from '../client-runtime/operator-test-tool.mjs';
import { createTestResourceGuard } from '../client-runtime/test-resource-guard.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'operator-io-stage-proof-'));
let queue;
try {
  const signal = new AbortController().signal;
  const options = { signal, deadline: new Date(Date.now() + 5000).toISOString(), retainIoSettlement: true, ioTiming: () => {} };
  let reads = 0, advances = 0, started = false;
  const guard = createTestResourceGuard({ readTasks: async () => [{ remoteTaskId: 'exact', status: 'running',
    payload: { requestId: 'request', missionId: 'mission' }, ...(started ? { executionStartedAt: new Date().toISOString() } : {}) }] });
  const wrapped = guard.wrapBackend({ get: async (id, received) => {
    reads++; assert.equal(id, 'exact'); assert.equal(received, options);
    return { status: 'queued', resourceRelease: { confirmed: true } };
  }, advance: async (id, received) => { advances++; assert.equal(id, 'exact'); assert.equal(received, options); } });
  await wrapped.advance('exact', options);
  started = true;
  await wrapped.advance('exact', options);
  assert.equal(reads, 1, 'Observed execution still skips the extra GET');
  assert.equal(advances, 2);

  process.env.OPERATOR_LOCAL_C500_DIR = path.join(root, 'tasks');
  process.env.OPERATOR_RUNTIME_DIR = root;
  process.env.OPERATOR_HARDWARE_DISABLED = '1';
  process.env.OPERATOR_LOCAL_CPU = '1';
  process.env.OPERATOR_LOCAL_C500_COMMAND = 'unused-no-worker-started';
  const { createLocalC500ServiceClient } = await import('../client-runtime/local-c500-service-client.mjs');
  const adapter = createLocalC500ServiceClient();
  const taskId = 'local_c500_timing', dir = path.join(root, 'tasks', taskId);
  await mkdir(dir, { recursive: true });
  const timestamp = new Date().toISOString(), deadline = new Date(Date.now() + 10000).toISOString();
  const payload = { requestId: 'original-request', missionId: 'original-mission', operator: 'identity' };
  const task = { taskId, payload, status: 'running', progress: 0, submittedAt: timestamp, startedAt: timestamp,
    deadlineAt: deadline, logs: [], resourceRelease: { confirmed: false } };
  for (const [name, value] of Object.entries({
    'task.json': task,
    'execution-claim.json': { ownerId: 'original-owner', pid: process.pid, supervisorPid: process.pid },
    'execution-exit.json': { ownerId: 'original-owner', exitCode: 0, completedAt: timestamp, resourceRelease: { confirmed: true } },
    'result.json': { benchmark: [{ profile: 'primary', value: 7.5, unit: 'us' }], environment: { source: 'cpu-fixture', liveHardware: false } },
  })) await writeFile(path.join(dir, name), JSON.stringify(value));
  const lock = path.join(dir, 'metadata.lock');
  await writeFile(lock, process.pid + ' controlled-cpu-lock');
  const filePath = path.join(root, 'queue.jsonl');
  await writeFile(filePath, JSON.stringify({ ...task, taskId: 'original-queue', remoteTaskId: taskId,
    backendId: 'cpu', attempts: {}, failures: {} }) + '\n');
  const events = [];
  const tool = createOperatorTestTool({ backend: { ...adapter, capabilities: async () => ({}) },
    packages: { verifyAdmission: async () => {}, prepare: async () => {} } });
  const liveGuard = createTestResourceGuard({ readTasks: () => queue.readTasks() });
  queue = createOperatorTestQueue({ filePath, backendId: 'cpu', serviceClient: liveGuard.wrapBackend(tool),
    ioTimeoutMs: 150, onIoTiming: event => { events.push(event); throw Error('ignored logging sink failure'); } });
  const timedOut = await queue.process();
  assert.equal(timedOut.error.code, 'OPERATOR_TEST_IO_DEADLINE');
  assert.equal(timedOut.error.details.stage, 'adapter.metadata-lock');
  assert.equal(timedOut.resourceRelease.confirmed, false);
  assert.equal((await queue.readBackends())[0].inFlight, 1);
  const claim = timedOut.error.details.claimId;
  assert.ok(events.some(event => event.stage === 'adapter.result-read'));
  assert.ok(events.some(event => event.stage === 'queue.claim-persist'));
  await rm(lock);
  const until = Date.now() + 2000;
  while ((await queue.readBackends())[0].inFlight && Date.now() < until) await new Promise(resolve => setTimeout(resolve, 10));
  assert.equal((await queue.readBackends())[0].inFlight, 0);
  const completed = await queue.readTask('original-queue');
  assert.equal(completed.status, 'completed');
  assert.equal(completed.resourceRelease.confirmed, true);
  assert.equal(completed.result.benchmark[0].value, 7.5);
  assert.equal(completed.deadlineAt, deadline);
  assert.equal(completed.attempts.poll, 1, 'Late settlement did not issue a replacement poll');
  assert.ok(events.some(event => event.event === 'raw-settled' && event.late && event.claimId === claim));
  assert.ok(events.every(event => event.requestId === payload.requestId && event.missionId === payload.missionId && event.claimId === claim));
  console.log('[operator-test-io-timing] exact options, original metadata-lock deadline stage, late raw receipt, same claim and unchanged result passed; CPU only');
} finally {
  await queue?.dispose();
  assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
  assert.ok(path.basename(root).startsWith('operator-io-stage-proof-'));
  await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
}
