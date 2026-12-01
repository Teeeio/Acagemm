import { cpuDeploymentGuard } from './deployment-fixture.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { Readable } from 'node:stream';
import { mkdir, mkdtemp, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { createAscend910bRemoteClient } from '../../client-runtime/ascend910b-remote/client.mjs';
import { createAscend910bWorker, createAscend910bWorkerHandler } from '../../client-runtime/ascend910b-remote/worker.mjs';
import { PROTOCOL, RPC_PATH, ASCEND } from '../../client-runtime/ascend910b-remote/protocol.mjs';
import { inspectWorkerRoot } from '../../client-runtime/ascend910b-remote/serve.mjs';
import { createExecutionPackageStore } from '../../client-runtime/execution-package-store.mjs';
import { createAcceleratorPackageAdapter } from '../../client-runtime/accelerator-package-adapter.mjs';
import { contentDigest } from '../../client-runtime/execution-package-contract.mjs';
import { createBenchmarkPackagePreparer } from '../../client-runtime/application/benchmark-package-preparation-service.mjs';
import { createOperatorTestQueue } from '../../client-runtime/operator-test-queue.mjs';

const identity = { workerId: 'cpu-worker', controllerId: 'cpu-runtime' };
const baseUrl = 'http://127.0.0.1:4189';
const cacheRoot = path.join(path.dirname(fileURLToPath(import.meta.url)), '.cache');
const h = contentDigest('CPU fixture; no hardware or model');
const caps = () => ({ backendId: ASCEND.id, queryIsReadOnly: true, idempotentSubmission: true, targets: [ASCEND.target], adapters: [ASCEND.adapter] });
const rejectCode = (action, code) => assert.rejects(action, error => error.code === code);
const fresh = async () => { await mkdir(cacheRoot, { recursive: true }); return mkdtemp(path.join(cacheRoot, 'run-')); };

// In-memory Node HTTP request/response bridge. No sockets, SSH, subprocess or NPU.
const bridge = handler => async (url, init) => {
  const request = Readable.from([Buffer.from(init.body)]);
  Object.assign(request, { method: init.method, url: new URL(url).pathname, headers: init.headers });
  let status, headers, body;
  const response = { destroyed: false, writeHead(s, h) { status = s; headers = h; }, end(b) { body = b; } };
  await handler(request, response);
  return new Response(body, { status, headers });
};
const fixture = async () => {
  const root = await fresh(), calls = { qualify: 0, submit: 0, advance: 0, cancel: 0 }, tasks = new Map();
  const environment = { id: ASCEND.id, digest: h, target: ASCEND.target,
    isolation: { kind: 'shared-host-accelerator', enforced: false },
    policy: { allowSharedHostAccelerator: true, packageBoundary: 'adapter-enforced', publishable: false } };
  const environments = { resolve: async () => { calls.qualify++; return structuredClone(environment); } };
  const fakeValidator = (_, args, options, callback) => {
    const child = new EventEmitter(); child.kill = () => true;
    queueMicrotask(() => { callback(null, '', ''); child.emit('close', 0, null); }); return child;
  };
  const adapter = createAcceleratorPackageAdapter({ backendId: ASCEND.id, rootDir: path.join(root, 'adapter'), execFileImpl: fakeValidator });
  const packages = createExecutionPackageStore({ rootDir: path.join(root, 'store'), environments, adapters: { [adapter.id]: adapter } });
  let complete = false, released = false;
  const snapshot = task => structuredClone(task);
  const backend = {
    capabilities: async () => caps(),
    submit: async payload => {
      calls.submit++;
      const id = payload.missionId + '-' + payload.requestId;
      const prior = tasks.get(id);
      if (prior && !isDeepStrictEqual(prior.payload, payload)) throw Object.assign(Error('different request'), { code: 'REQUEST_CONFLICT' });
      if (!prior) tasks.set(id, { taskId: id, status: 'queued', payload: structuredClone(payload), resourceRelease: { confirmed: false } });
      return snapshot(tasks.get(id));
    },
    get: async id => snapshot(tasks.get(id)),
    advance: async id => {
      calls.advance++;
      const task = tasks.get(id);
      Object.assign(task, { status: complete ? 'completed' : 'running',
        resourceRelease: { confirmed: released, evidenceRef: 'CPU injected release; no target process' },
        result: complete ? { environment: { source: 'simulation', liveHardware: false, publishable: false },
          correctness: { status: 'passed', totalCases: 3, passedCases: 3 },
          benchmark: [{ profileId: 'CPU fixture only', value: 1, unit: 'us', simulation: true }] } : null });
      return snapshot(task);
    },
    cancel: async (id, options) => {
      calls.cancel++;
      const task = tasks.get(id);
      Object.assign(task, { status: released ? 'cancelled' : 'quarantined', cancelReason: options.reason,
        resourceRelease: { confirmed: released, evidenceRef: 'CPU injected release; no target process' } });
      return snapshot(task);
    },
    findByRequestId: async (requestId, missionId, expected) => {
      const task = tasks.get(missionId + '-' + requestId);
      if (task && expected && !isDeepStrictEqual(task.payload, expected)) throw Object.assign(Error('different request'), { code: 'REQUEST_CONFLICT' });
      return task ? snapshot(task) : null;
    },
  };
  const worker = createAscend910bWorker({ ...identity, packages, backend, environments, deploymentGuard: await cpuDeploymentGuard() });
  const handler = createAscend910bWorkerHandler({ worker });
  const fetchImpl = bridge(handler), client = createAscend910bRemoteClient({ baseUrl, ...identity, fetchImpl });
  return { root, calls, tasks, environment, adapter, packages, worker, handler, fetchImpl, client,
    complete: value => { complete = value; }, released: value => { released = value; } };
};
const prepare = async f => {
  const preparer = createBenchmarkPackagePreparer({ executionPackageStore: f.client.packages, packageAdapter: f.client.packageAdapter, packagePort: f.client.packagePort });
  return preparer({ request: { requestId: 'r1', missionId: 'm1', purpose: 'candidate', operator: 'fixture',
    candidate: { id: 'c1', digest: h }, runPy: 'def run(inputs): return inputs\n', oracleRunPy: 'def reference(inputs): return inputs\n',
    implementationFiles: { 'kernel.cpp': '// CPU fixture source, never compiled\n' }, matrix: { environments: ['Ascend910B'], stages: ['correctness', 'benchmark'] },
    limits: { timeoutSeconds: 60 }, deadline: new Date(Date.now() + 60000).toISOString() },
  mission: { id: 'm1', workspaceId: 'w1', implementation: { language: 'ascend-cpp-extension' } }, matrix: { testSpec: { cases: ['minimal', 'representative', 'boundary'] } } });
};

test('client requires explicit approved loopback and identities; construction has zero network effects', () => {
  let calls = 0;
  for (const url of ['https://127.0.0.1:4189', 'http://localhost:4189', 'http://0.0.0.0:4189', 'http://example.org:4189', 'http://user:secret@127.0.0.1:4189', baseUrl + '/elsewhere']) {
    assert.throws(() => createAscend910bRemoteClient({ ...identity, baseUrl: url }));
  }
  assert.throws(() => createAscend910bRemoteClient({ baseUrl }));
  createAscend910bRemoteClient({ ...identity, baseUrl, fetchImpl: () => { calls++; } });
  assert.equal(calls, 0);
});
test('describe/capabilities are observations; environment resolve is explicit', async () => {
  const f = await fixture();
  const result = await f.client.describe();
  assert.equal(result.qualificationRequired, true); assert.equal(result.publishable, false);
  assert.deepEqual(result.capabilities, caps()); assert.equal(f.calls.qualify, 0); assert.equal(f.calls.advance, 0);
  await f.client.environmentResolver.resolve(ASCEND.id, { refresh: true }); assert.equal(f.calls.qualify, 1);
  assert.throws(() => f.client.environmentResolver.resolve('metax-c500'), e => e.code === 'PACKAGE_ENVIRONMENT_UNKNOWN');
});
test('foreign identity, prototype methods and malformed arguments stop before effects', async () => {
  const f = await fixture(), envelope = { protocol: PROTOCOL, ...identity, callId: 'one', method: 'qualify', args: [{}] };
  await rejectCode(() => f.worker.dispatch({ ...envelope, workerId: 'wrong' }), 'ASCEND_REMOTE_IDENTITY_MISMATCH');
  await rejectCode(() => f.worker.dispatch({ ...envelope, controllerId: 'wrong' }), 'ASCEND_REMOTE_IDENTITY_MISMATCH');
  await rejectCode(() => f.worker.dispatch({ ...envelope, protocol: 'v0' }), 'ASCEND_REMOTE_IDENTITY_MISMATCH');
  for (const method of ['__proto__', 'constructor', 'executeShell']) await rejectCode(() => f.worker.dispatch({ ...envelope, method }), 'ASCEND_REMOTE_OPERATION_INVALID');
  await rejectCode(() => f.worker.dispatch({ ...envelope, args: [] }), 'ASCEND_REMOTE_OPERATION_INVALID');
  assert.equal(f.calls.qualify, 0);
});
test('real package preparer/store through transport bind exact candidate, oracle, native source, deadline and admission', async () => {
  const f = await fixture(), request = await prepare(f), verified = await f.client.packages.verifyAdmission(request);
  assert.equal(verified.manifest.binding.candidateDigest, request.candidate.digest);
  assert.equal(verified.manifest.binding.workspaceId, 'w1');
  assert.ok(verified.manifest.layers.find(l => l.role === 'candidate').files.some(v => v.path === 'kernel.cpp'));
  assert.equal(verified.manifest.entrypoints.acceptance, 'oracle.py');
  const blob = verified.manifest.layers.find(l => l.role === 'acceptance').files[0].digest;
  assert.equal((await f.client.packages.readBlob(blob)).toString(), 'def reference(inputs): return inputs\n');
  assert.equal(request.preparedArtifactDigest, verified.admission.preparedArtifactDigest);
  const task = await f.client.serviceClient.submit(request);
  assert.equal(task.status, 'queued');
  assert.equal(f.tasks.get(task.taskId).payload.deadline, request.deadline);
  await f.client.serviceClient.get(task.taskId);
  assert.equal(f.calls.advance, 0);
  await rejectCode(() => f.client.serviceClient.submit({ ...request, candidate: { ...request.candidate, digest: contentDigest('changed') } }), 'PACKAGE_ADMISSION_CONFLICT');
  const artifact = await f.adapter.verifyPreparedArtifact({ ...verified, preparedArtifactDigest: verified.admission.preparedArtifactDigest });
  await writeFile(path.join(artifact.root, 'run.py'), 'changed');
  await rejectCode(() => f.client.serviceClient.submit(request), 'PACKAGE_PREPARED_ARTIFACT_CHANGED');
  assert.equal(f.calls.submit, 1);
});
test('foreign package target rejected before qualification; absent DSL never inferred from image', async () => {
  const f = await fixture();
  await rejectCode(() => f.client.packages.assemble({ environmentId: 'metax-c500' }), 'ASCEND_REMOTE_PACKAGE_TARGET_MISMATCH');
  const preparer = createBenchmarkPackagePreparer({ executionPackageStore: f.client.packages, packageAdapter: f.client.packageAdapter, packagePort: f.client.packagePort });
  await rejectCode(() => preparer({ request: {}, mission: { implementation: { language: 'triton' } }, matrix: {} }), 'PACKAGE_LANGUAGE_UNSUPPORTED');
  assert.equal(f.calls.qualify, 0);
});
test('lost submit response reconciles unchanged stable identity; transport never repeats submit', async () => {
  const f = await fixture(), request = await prepare(f);
  let lost = false;
  const client = createAscend910bRemoteClient({ ...identity, baseUrl, fetchImpl: async (url, init) => {
    const response = await f.fetchImpl(url, init);
    if (JSON.parse(init.body).method === 'submit') { lost = true; throw Error('lost after remote commit'); }
    return response;
  } });
  await assert.rejects(() => client.serviceClient.submit(request), e => e.code === 'ASCEND_REMOTE_TRANSPORT_FAILED' && e.effectUnknown === true && e.retryable === false);
  assert.equal(lost, true); assert.equal(f.calls.submit, 1);
  const found = await client.serviceClient.findByRequestId(request.requestId, request.missionId, request);
  assert.equal(found.taskId, 'm1-r1'); assert.equal(f.calls.submit, 1);
  await rejectCode(() => client.serviceClient.findByRequestId(request.requestId, request.missionId, { ...request, runPy: 'different' }), 'REQUEST_CONFLICT');
  assert.equal(await client.serviceClient.findByRequestId('unknown', 'm1', request), null);
});
test('full body timeout, non-cooperative fetch, interrupted request and no replay', async () => {
  let calls = 0;
  const client = createAscend910bRemoteClient({ ...identity, baseUrl, timeoutMs: 20, fetchImpl: async () => { calls++; return new Promise(() => {}); } });
  await assert.rejects(() => client.serviceClient.submit({}), e => e.code === 'ASCEND_REMOTE_TIMEOUT' && e.effectUnknown === true);
  await assert.rejects(() => client.serviceClient.get('task'), e => e.code === 'ASCEND_REMOTE_TIMEOUT' && e.effectUnknown === false);
  const controller = new AbortController(); controller.abort();
  await assert.rejects(() => client.serviceClient.submit({}, { signal: controller.signal }), e => e.code === 'ASCEND_REMOTE_ABORTED' && e.effectUnknown === false);
  assert.equal(calls, 2);
  const bodyClient = createAscend910bRemoteClient({ ...identity, baseUrl, timeoutMs: 20, fetchImpl: async () =>
    new Response(new ReadableStream({ start(c) { c.enqueue(new TextEncoder().encode('{')); } }), { headers: { 'content-type': 'application/json' } }) });
  await rejectCode(() => bodyClient.describe(), 'ASCEND_REMOTE_TIMEOUT');
});
test('malformed, wrong-instance, oversized and non-JSON replies fail closed', async () => {
  for (const [body, code] of [['null', 'ASCEND_REMOTE_IDENTITY_MISMATCH'], ['[]', 'ASCEND_REMOTE_IDENTITY_MISMATCH'], ['{', 'ASCEND_REMOTE_ENVELOPE_INVALID']]) {
    const c = createAscend910bRemoteClient({ ...identity, baseUrl, fetchImpl: async () => new Response(body, { headers: { 'content-type': 'application/json' } }) });
    await rejectCode(() => c.describe(), code);
  }
  const f = await fixture();
  const wrong = createAscend910bRemoteClient({ ...identity, baseUrl, fetchImpl: async (u, o) => {
    const result = await (await f.fetchImpl(u, o)).json(); result.workerId = 'other';
    return Response.json(result);
  } });
  await rejectCode(() => wrong.describe(), 'ASCEND_REMOTE_IDENTITY_MISMATCH');
  const large = createAscend910bRemoteClient({ ...identity, baseUrl, maxBytes: 1024, fetchImpl: async () => Response.json('x'.repeat(2048)) });
  await rejectCode(() => large.describe(), 'ASCEND_REMOTE_RESPONSE_TOO_LARGE');
  await rejectCode(() => large.serviceClient.submit({ source: 'x'.repeat(2048) }), 'ASCEND_REMOTE_REQUEST_TOO_LARGE');
  const html = createAscend910bRemoteClient({ ...identity, baseUrl, fetchImpl: async () => new Response('<html>login</html>') });
  await rejectCode(() => html.describe(), 'ASCEND_REMOTE_ENVELOPE_INVALID');
});
test('cancel retains reason and unconfirmed release; no fabricated terminal evidence', async () => {
  const f = await fixture(), request = await prepare(f), task = await f.client.serviceClient.submit(request);
  const cancelled = await f.client.serviceClient.cancel(task.taskId, { reason: 'user_cancel', deadline: request.deadline });
  assert.equal(cancelled.status, 'quarantined'); assert.equal(cancelled.resourceRelease.confirmed, false); assert.equal(cancelled.cancelReason, 'user_cancel');
  f.released(true);
  const settled = await f.client.serviceClient.cancel(task.taskId, { reason: 'user_cancel' });
  assert.equal(settled.status, 'cancelled'); assert.equal(settled.resourceRelease.confirmed, true);
});
test('existing queue holds subsequent task until terminal resource release; simulation stays simulation', async t => {
  const f = await fixture(), request = await prepare(f);
  const queue = createOperatorTestQueue({ serviceClient: f.client.serviceClient, filePath: path.join(f.root, 'queue.jsonl') });
  t.after(() => queue.dispose());
  const first = await queue.submit(request), second = await queue.submit({ ...request, requestId: 'r2' });
  await queue.process(); await queue.process();
  assert.equal(f.calls.submit, 1);
  f.complete(true);
  await queue.process(); await queue.process();
  const blocked = await queue.readTask(first.taskId);
  assert.equal(blocked.status, 'quarantined'); assert.equal(blocked.resourceRelease.confirmed, false);
  assert.equal((await queue.readTask(second.taskId)).status, 'waiting'); assert.equal(f.calls.submit, 1);
  f.released(true);
  await queue.process(); await queue.process(); await queue.process();
  const completed = await queue.readTask(first.taskId);
  assert.equal(completed.status, 'completed'); assert.equal(completed.result.environment.liveHardware, false);
  assert.equal(completed.result.environment.publishable, false); assert.equal(completed.result.environment.source, 'simulation');
  assert.ok(f.calls.submit >= 2);
});
test('HTTP handler rejects browser, malformed, oversized and wrong route requests before dispatch', async () => {
  let calls = 0;
  const handler = createAscend910bWorkerHandler({ worker: { dispatch: async () => { calls++; } }, maxBytes: 1024 });
  const fetch = bridge(handler);
  const headers = { 'content-type': 'application/json', 'x-acagemm-worker-protocol': PROTOCOL };
  for (const patch of [{ headers: { ...headers, origin: 'http://browser' } }, { method: 'GET' }, { body: '{' }, { body: 'x'.repeat(1100) }]) {
    const response = await fetch(baseUrl + RPC_PATH, { method: 'POST', headers, body: '{}', ...patch });
    assert.ok(response.status >= 400);
  }
  assert.equal((await fetch(baseUrl + '/wrong', { method: 'POST', headers, body: '{}' })).status, 400);
  assert.equal(calls, 0);
});
test('Linux private socket launcher refuses non-Linux before filesystem or device effects', async () => {
  await rejectCode(() => inspectWorkerRoot('/not-accessed', { platform: 'win32' }), 'ASCEND_REMOTE_ROOT_INVALID');
});

test('actual durable local execution backend supports remote admission, read-only lookup, idempotency and pre-start cancel without spawning', async () => {
  const f = await fixture(), request = await prepare(f);
  const keys = ['OPERATOR_TEST_BACKEND', 'OPERATOR_LOCAL_C500_DIR', 'OPERATOR_HARDWARE_DISABLED', 'OPERATOR_LOCAL_C500_COMMAND',
    'OPERATOR_LOCAL_C500_MOCK', 'OPERATOR_LOCAL_C500_SIMULATION', 'OPERATOR_LOCAL_CPU'];
  const old = new Map(keys.map(key => [key, process.env[key]]));
  try {
    for (const key of keys) delete process.env[key];
    process.env.OPERATOR_TEST_BACKEND = ASCEND.id;
    process.env.OPERATOR_LOCAL_C500_DIR = path.join(f.root, 'durable-tasks');
    process.env.OPERATOR_HARDWARE_DISABLED = '1';
    const { createLocalC500ServiceClient } = await import('../../client-runtime/local-c500-service-client.mjs');
    const backend = createLocalC500ServiceClient({
      packageResolver: async payload => {
        const { manifest } = await f.packages.verifyAdmission(payload), files = {};
        for (const layer of manifest.layers) for (const file of layer.files) files[file.path] = (await f.packages.readBlob(file.digest)).toString('utf8');
        return { runPy: files['run.py'], oracleRunPy: files['oracle.py'], implementationFiles: { 'kernel.cpp': files['kernel.cpp'] } };
      },
      inspectEnvironmentFailure: async () => { throw Error('Read/submit/pre-start cancel must not probe hardware'); },
    });
    const worker = createAscend910bWorker({ ...identity, packages: f.packages, backend, environments: { resolve: async () => f.environment }, deploymentGuard: await cpuDeploymentGuard() });
    const client = createAscend910bRemoteClient({ ...identity, baseUrl, fetchImpl: bridge(createAscend910bWorkerHandler({ worker })) });
    const task = await client.serviceClient.submit(request);
    assert.equal(task.status, 'queued');
    assert.equal((await client.serviceClient.submit(request)).taskId, task.taskId);
    const file = path.join(process.env.OPERATOR_LOCAL_C500_DIR, task.taskId, 'task.json');
    const before = await readFile(file, 'utf8');
    assert.equal((await client.serviceClient.get(task.taskId)).taskId, task.taskId);
    assert.equal((await client.serviceClient.findByRequestId(request.requestId, request.missionId, request)).taskId, task.taskId);
    assert.equal(await readFile(file, 'utf8'), before);
    const cancelled = await client.serviceClient.cancel(task.taskId, { reason: 'test_complete' });
    assert.equal(cancelled.status, 'cancelled'); assert.equal(cancelled.resourceRelease.confirmed, true);
    assert.equal(cancelled.result, null);
  } finally {
    for (const [key, value] of old) { if (value === undefined) delete process.env[key]; else process.env[key] = value; }
  }
});
