// CPU-only qualification receipts; never calls a device, subprocess or model.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createAcceleratorEnvironmentResolver } from '../client-runtime/accelerator-package-adapter.mjs';
import { createTestResourceGuard } from '../client-runtime/test-resource-guard.mjs';

const qualification = () => ({ ready: true, deviceProbed: true, publishable: false,
  environment: { id: 'metax-c500', target: { platform: 'metax-maca', device: 'gpu' }, digest: 'cpu-fixture' } });
const deferred = () => { let resolve; const promise = new Promise(done => { resolve = done; }); return { promise, resolve }; };

test('foreign refresh rejected as busy preserves valid cache and the original preparation context', async t => {
  let clock = 100000, calls = 0, tasks = []; t.mock.method(Date, 'now', () => clock);
  const guard = createTestResourceGuard({ readTasks: async () => tasks });
  const environment = { ...qualification().environment, observed: { cpuFixture: 'original observation' } };
  const resolver = createAcceleratorEnvironmentResolver({ backendId: 'local-metax-c500', beforeProbe: guard.beforeProbe,
    fingerprintQualificationInputs: async () => ({ source: 'frozen' }),
    probe: async () => { calls++; return { ...qualification(), environment }; } });
  await resolver.resolve(environment.id);
  const bound = { preparationId: 'original-preparation', packageDigest: 'sha256:' + 'a'.repeat(64),
    environmentDigest: environment.digest, deadline: new Date(clock + 60000).toISOString() };
  const token = resolver.capturePreparationObservationContext(bound); assert.ok(token);
  tasks = [{ status: 'running', resourceRelease: { confirmed: false }, payload: { missionId: 'other-mission', requestId: 'other-request' } }];
  await assert.rejects(resolver.resolve(environment.id, { refresh: true }), error => guard.isBusyError(error));
  const cached = await resolver.readPreparationEnvironment(environment.id);
  clock += 2;
  const accepted = await resolver.acceptPreparedObservation(token, { format: 'operator-preparation-observation/v1',
    frame: { format: 'operator-preparation-observation/v1', ...bound, observedAt: new Date(clock - 1).toISOString(), targetProbe: environment.observed },
    supervisor: { ...bound, ownerId: 'original-cpu-owner', pid: 2, supervisorPid: 1,
      claimedAt: new Date(clock - 2).toISOString(), spawnedAt: new Date(clock - 1).toISOString(), completedAt: new Date(clock).toISOString() },
    resourceRelease: { confirmed: true, evidenceRef: 'cpu-original-release', receiptDigest: 'sha256:' + 'b'.repeat(64) } });
  t.diagnostic(JSON.stringify({ cachePreserved: cached !== null, contextAccepted: accepted, deviceCalls: calls }));
  assert.deepEqual({ cachePreserved: cached !== null, contextAccepted: accepted, deviceCalls: calls },
    { cachePreserved: true, contextAccepted: true, deviceCalls: 1 });
  assert.deepEqual(await resolver.resolve(environment.id), environment, 'fresh original qualification remains reusable without a new probe');
  assert.equal(calls, 1);
});

test('refresh joins a queue-owned pending probe without invalidating its owner or starting a second probe', async () => {
  const queue = [{ status: 'submitting', submissionStartedAt: new Date().toISOString(), resourceRelease: { confirmed: false },
    payload: { requestId: 'original-request', missionId: 'original-mission' } }];
  const guard = createTestResourceGuard({ readTasks: async () => queue });
  const entered = deferred(), release = deferred(); let calls = 0, guardCalls = 0;
  const resolver = createAcceleratorEnvironmentResolver({ backendId: 'local-metax-c500',
    fingerprintQualificationInputs: async () => ({ source: 'frozen' }),
    beforeProbe: async () => { guardCalls++; await guard.beforeProbe(); },
    probe: async () => { calls++; entered.resolve(); await release.promise; return qualification(); } });
  const backend = guard.wrapBackend({ submit: () => resolver.resolve('metax-c500', { refresh: false }) });
  const owner = backend.submit(queue[0].payload);
  await entered.promise;
  const waiters = [owner, resolver.resolve('metax-c500', { refresh: true }), resolver.resolve('metax-c500', { refresh: true })];
  const outcomes = Promise.allSettled(waiters); release.resolve();
  const results = await outcomes;
  assert.deepEqual(results.map(result => result.status), ['fulfilled', 'fulfilled', 'fulfilled']);
  for (const result of results) assert.deepEqual(result.value, qualification().environment);
  assert.equal(calls, 1); assert.equal(guardCalls, 1);
  // A later refresh has no pending owner to share and must obey the live guard.
  await assert.rejects(resolver.resolve('metax-c500', { refresh: true }), error => guard.isBusyError(error));
  assert.equal(calls, 1);
});

test('warm-cache refresh still starts a new guarded probe and expired cache cannot substitute for it', async t => {
  let clock = 100000, calls = 0, guardCalls = 0;
  t.mock.method(Date, 'now', () => clock);
  const resolver = createAcceleratorEnvironmentResolver({ backendId: 'local-metax-c500', cacheTtlMs: 30000,
    fingerprintQualificationInputs: async () => ({ source: 'frozen' }), beforeProbe: async () => { guardCalls++; },
    probe: async () => { calls++; return qualification(); } });
  await resolver.resolve('metax-c500'); await resolver.resolve('metax-c500'); assert.equal(calls, 1);
  await resolver.resolve('metax-c500', { refresh: true }); assert.equal(calls, 2);
  clock += 30000; await resolver.resolve('metax-c500'); assert.equal(calls, 3); assert.equal(guardCalls, 3);
});

test('concurrent refreshes awaiting the resource guard still share one newly admitted probe', async () => {
  const guardEntered = deferred(), guardRelease = deferred(), probeEntered = deferred(), probeRelease = deferred();
  let guardCalls = 0, calls = 0;
  const resolver = createAcceleratorEnvironmentResolver({ backendId: 'local-metax-c500',
    beforeProbe: async () => { if (++guardCalls === 2) guardEntered.resolve(); await guardRelease.promise; },
    probe: async () => { calls++; probeEntered.resolve(); await probeRelease.promise; return qualification(); } });
  const outcomes = Promise.allSettled([resolver.resolve('metax-c500', { refresh: true }), resolver.resolve('metax-c500', { refresh: true })]);
  await guardEntered.promise; guardRelease.resolve(); await probeEntered.promise; probeRelease.resolve();
  assert.deepEqual((await outcomes).map(result => result.status), ['fulfilled', 'fulfilled']);
  assert.equal(calls, 1);
});

test('explicit clear still invalidates a pending result and requires a subsequent fresh probe', async () => {
  const entered = deferred(), release = deferred(); let calls = 0;
  const resolver = createAcceleratorEnvironmentResolver({ backendId: 'local-metax-c500',
    probe: async () => { calls++; entered.resolve(); await release.promise; return qualification(); } });
  const owner = resolver.resolve('metax-c500'); await entered.promise;
  const joined = resolver.resolve('metax-c500', { refresh: true });
  const outcomes = Promise.allSettled([owner, joined]); resolver.clear(); release.resolve();
  for (const result of await outcomes) { assert.equal(result.status, 'rejected'); assert.equal(result.reason.code, 'PACKAGE_ENVIRONMENT_UNVERIFIED'); }
  await resolver.resolve('metax-c500'); assert.equal(calls, 2);
});

test('joined refresh preserves caller deadline and cancellation instead of admitting late evidence', async t => {
  let clock = 100000; t.mock.method(Date, 'now', () => clock);
  for (const mode of ['deadline', 'cancel']) {
    const entered = deferred(), release = deferred(), controller = new AbortController(); let calls = 0;
    const resolver = createAcceleratorEnvironmentResolver({ backendId: 'local-metax-c500',
      probe: async () => { calls++; entered.resolve(); await release.promise; return qualification(); } });
    const owner = resolver.resolve('metax-c500'); await entered.promise;
    const joined = resolver.resolve('metax-c500', { refresh: true, signal: controller.signal,
      deadline: new Date(clock + 1000).toISOString() });
    const outcomes = Promise.allSettled([owner, joined]);
    if (mode === 'deadline') clock += 1000; else controller.abort();
    release.resolve(); const results = await outcomes;
    assert.equal(results[0].status, 'fulfilled');
    assert.equal(results[1].status, 'rejected');
    assert.equal(results[1].reason.code, mode === 'deadline' ? 'ACCELERATOR_PROBE_TIMEOUT' : 'ACCELERATOR_PROBE_CANCELLED');
    // Existing failure policy invalidates cache; no late/cancelled cache grant.
    await resolver.resolve('metax-c500'); assert.equal(calls, 2);
  }
});

test('coalescing retains exact target validation and source fingerprint invalidation', async () => {
  const entered = deferred(), release = deferred(); let invalid = true, source = 'first', calls = 0;
  const resolver = createAcceleratorEnvironmentResolver({ backendId: 'local-metax-c500',
    fingerprintQualificationInputs: async () => ({ source }),
    probe: async () => { calls++; entered.resolve(); await release.promise;
      const result = qualification(); if (invalid) result.environment.id = 'foreign-target'; return result; } });
  const owner = resolver.resolve('metax-c500'); await entered.promise;
  const outcomes = Promise.allSettled([owner, resolver.resolve('metax-c500', { refresh: true })]); release.resolve();
  for (const result of await outcomes) { assert.equal(result.status, 'rejected'); assert.equal(result.reason.code, 'PACKAGE_ENVIRONMENT_UNVERIFIED'); }
  invalid = false; await resolver.resolve('metax-c500'); assert.equal(calls, 2);
  source = 'changed'; await resolver.resolve('metax-c500'); assert.equal(calls, 3);
});
