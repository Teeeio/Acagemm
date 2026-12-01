import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { runInNewContext } from 'node:vm';
import { createAcceleratorEnvironmentResolver } from '../client-runtime/accelerator-package-adapter.mjs';
import { findAcceleratorBackend } from '../client-runtime/accelerator-backends.mjs';
import os from 'node:os';
import path from 'node:path';
import { createOperatorTestQueue } from '../client-runtime/operator-test-queue.mjs';
import { createTestResourceGuard } from '../client-runtime/test-resource-guard.mjs';
import { createTargetQualificationService } from '../client-runtime/application/target-start-admission.mjs';
import { createSystemRoutes } from '../client-runtime/server/system-routes.mjs';

const home = await mkdtemp(path.join(os.tmpdir(), 'shared-resource-guard-'));
let queue, barrier = false, physical, probes = 0, gets = 0, triggerLater, delayed;
try {
  const guard = createTestResourceGuard({ readTasks: () => queue.readTasks(), hasPreparationBarrier: async () => barrier });
  const backend = {
    submit: async payload => {
      await guard.beforeProbe(); probes++;
      barrier = true;
      try { await guard.beforePreparation(); } finally { barrier = false; }
      const trigger = new Promise(resolve => { triggerLater = resolve; });
      delayed = trigger.then(() => guard.beforeProbe()).catch(error => error);
      physical = { taskId: 'physical-A', status: 'queued', startedAt: null, resourceRelease: { confirmed: true } };
      return physical;
    },
    get: async () => { gets++; return structuredClone(physical); },
    advance: async () => {
      if (physical.status === 'completed') return physical;
      await guard.beforeProbe(); probes++;
      barrier = true;
      try { await guard.beforePreparation(); } finally { barrier = false; }
      physical = { ...physical, status: 'running', startedAt: new Date().toISOString(), resourceRelease: { confirmed: false } };
      return physical;
    },
    cancel: async () => physical,
  };
  const wrapped = guard.wrapBackend(backend);
  queue = createOperatorTestQueue({ filePath: path.join(home, 'queue.jsonl'), serviceClient: wrapped, ioTimeoutMs: 1000, taskTimeoutMs: 10000 });
  assert.equal(await guard.available(), true);
  await guard.beforeProbe();
  const a = await queue.submit({ requestId: 'request-A', missionId: 'A', operator: 'cpu-fixture', candidate: { digest: 'a'.repeat(64) }, matrix: { environments: ['CPU'] } });
  const b = await queue.submit({ requestId: 'request-B', missionId: 'B', operator: 'cpu-fixture', candidate: { digest: 'b'.repeat(64) }, matrix: { environments: ['CPU'] } });
  assert.equal(await guard.available(), false, 'waiting tasks are reserved work, not free device access');
  await assert.rejects(guard.beforeProbe(), error => guard.isBusyError(error));
  await assert.rejects(guard.beforePreparation({ requestId: 'request-A', missionId: 'A', probePermitted: true }),
    error => guard.isBusyError(error), 'a caller cannot self-report preparation ownership');
  await queue.process();
  assert.equal(probes, 1, 'only the exact queue submission may qualify before launch');
  triggerLater();
  assert.equal(guard.isBusyError(await delayed), true, 'a returned backend call cannot retain device permission');
  await assert.rejects(wrapped.submit({ requestId: 'request-B', missionId: 'B' }), error => guard.isBusyError(error));
  await queue.process();
  assert.equal(probes, 2, 'queued backend with confirmed no-process receipt may qualify before its first advance');
  const getsAfterStart = gets;
  assert.ok((await queue.readTask(a.taskId)).executionStartedAt, 'actual queue recorded the backend start');
  await assert.rejects(wrapped.advance('physical-A'), error => guard.isBusyError(error));
  assert.equal(gets, getsAfterStart, 'known running owner skips duplicate GET but still cannot qualify');
  assert.equal(probes, 2, 'a running backend never requalifies during measurement');
  physical = { ...physical, status: 'queued', startedAt: null, resourceRelease: { confirmed: false } };
  await assert.rejects(wrapped.advance('physical-A'), error => guard.isBusyError(error));
  assert.equal(probes, 2, 'unconfirmed exit does not grant prelaunch permission');
  physical = { ...physical, status: 'completed', resourceRelease: { confirmed: true } };
  await queue.process();
  await queue.cancel(b.taskId);
  assert.equal((await queue.readTask(a.taskId)).resourceRelease.confirmed, true);
  assert.equal(await guard.available(), true);
  barrier = true;
  assert.equal(await guard.available(), false);
  await assert.rejects(guard.beforeProbe(), error => guard.isBusyError(error));
  barrier = false;
  await guard.beforeProbe();

  let qualifications = 0, optionsSeen, response;
  const qualification = createTargetQualificationService({ qualify: async options => { qualifications++; optionsSeen = options; return { ready: true, deviceProbed: true, publishable: false }; } });
  const routes = createSystemRoutes({ json: (_response, status, body) => { response = { status, body }; }, describeRuntime: async () => ({}),
    readJson: async request => request.body, targetQualification: qualification });
  const url = new URL('http://local/api/runtime/target/preflight');
  assert.equal(await routes({ request: { method: 'GET' }, response: {}, url }), false);
  assert.equal(qualifications, 0, 'read-only routes never qualify a target');
  await routes({ request: { method: 'POST', body: {} }, response: {}, url });
  assert.deepEqual(optionsSeen, { refresh: false });
  assert.equal(response.status, 200); assert.equal(response.body.targetQualification.ready, true);
  await routes({ request: { method: 'POST', body: { refresh: true } }, response: {}, url });
  assert.deepEqual(optionsSeen, { refresh: true });
  for (const body of [null, [], { refresh: 'yes' }, { candidate: 'forged' }]) await assert.rejects(qualification.qualify(body), { code: 'TARGET_QUALIFICATION_BODY_INVALID' });
  assert.equal(qualifications, 2, 'invalid callers cannot supply target or qualification evidence');
  // Execute the composition root's actual Doctor wiring. Previous isolated
  // guard and fake-qualification tests missed its extra gate before the cache.
  const serverSource = await readFile(new URL('../client-runtime/local-server.mjs', import.meta.url), 'utf8');
  assert.match(serverSource, /isBlocked:\s*testResourceGuard\.beforePreparation\b/, 'supervision reuses the same trusted queue owner rather than rejecting its own pending task');
  const composition = serverSource.match(/targetQualification: (\(acceleratorBackend \|\| localC500Config\.kind === 'local-shared-gpu'\) && !remoteExecution \? createTargetQualificationService\(\{ qualify: async options => \{[\s\S]*?\}\s*\}\) : null),/);
  assert.ok(composition, 'Doctor qualification composition must remain explicit');
  const acceleratorBackend = findAcceleratorBackend('local-metax-c500');
  let deviceProbes = 0, fingerprint = 'source-and-pins-1';
  const environment = { id: acceleratorBackend.packagePort.environmentId,
    digest: 'sha256:' + 'a'.repeat(64), target: acceleratorBackend.target };
  const resolver = createAcceleratorEnvironmentResolver({ backendId: acceleratorBackend.id, beforeProbe: guard.beforeProbe,
    fingerprintQualificationInputs: async () => ({ explicitCpuFixture: fingerprint }),
    probe: async () => { deviceProbes++; return { ready: true, deviceProbed: true, publishable: false, environment }; } });
  const composed = (resolverPort = resolver, delegated = null) => runInNewContext(composition[1], {
    acceleratorBackend, remoteExecution: null, inContainerExecution: delegated,
    createTargetQualificationService, testResourceGuard: guard,
    sharedGpuEnvironmentResolver: resolverPort, packagePort: acceleratorBackend.packagePort,
  });
  const doctor = composed();
  await doctor.qualify({});
  const c = await queue.submit({ requestId: 'request-C', missionId: 'C', operator: 'cpu-fixture', candidate: { digest: 'c'.repeat(64) }, matrix: { environments: ['CPU'] } });
  assert.equal(await guard.available(), false, 'another Mission reserved the shared queue after the caller observed idle');
  assert.equal((await doctor.qualify({})).ready, true, 'fresh bound qualification is reusable while another Mission owns the queue');
  assert.equal(deviceProbes, 1, 'cache reuse performs no new device qualification');
  await assert.rejects(doctor.qualify({ refresh: true }), error => guard.isBusyError(error));
  assert.equal((await doctor.qualify({})).ready, true, 'pre-probe busy preserves the original fresh qualification');
  await queue.cancel(c.taskId);
  await doctor.qualify({});
  const d = await queue.submit({ requestId: 'request-D', missionId: 'D', operator: 'cpu-fixture', candidate: { digest: 'd'.repeat(64) }, matrix: { environments: ['CPU'] } });
  fingerprint = 'source-and-pins-2';
  await assert.rejects(doctor.qualify({}), error => guard.isBusyError(error), 'changed source/configuration cannot reuse the cache');
  assert.equal(deviceProbes, 1, 'busy neither clears the old valid cache nor reaches the device port; source drift still blocks reuse');
  let delegatedCalls = 0;
  const delegated = composed({ resolve: async () => { delegatedCalls++; return environment; } }, {});
  await assert.rejects(delegated.qualify({}), error => guard.isBusyError(error), 'delegated resolver retains the existing outer guard');
  assert.equal(delegatedCalls, 0);
  await queue.cancel(d.taskId);
  assert.equal((await delegated.qualify({})).ready, true);
  assert.equal(delegatedCalls, 1);

  // Match the retained run's timing: old qualification is 36.002 s old after
  // a 33 s preparation/lock hold; its independently observed released frame is
  // only 10.055 s old. A new token-bound witness, never TTL extension, permits reuse.
  const realNow = Date.now;
  let clock = realNow();
  Date.now = () => clock;
  try {
    for (const witnessMode of ['valid', 'missing', 'stale']) {
      const began = clock, observedAt = began + 25947;
      let calls = 0;
      const capturedEnvironment = { ...environment, observed: { CPUOnly: 'bound observation fixture' } };
      const capturedResolver = createAcceleratorEnvironmentResolver({ backendId: acceleratorBackend.id, beforeProbe: guard.beforeProbe,
        fingerprintQualificationInputs: async () => ({ CPUOnly: 'same source and configured pins' }),
        probe: async () => { calls++; return { ready: true, deviceProbed: true, publishable: false, environment: capturedEnvironment }; } });
      await capturedResolver.resolve(environment.id);
      const binding = { preparationId: 'prepare-' + witnessMode, packageDigest: 'sha256:' + 'b'.repeat(64),
        environmentDigest: environment.digest, deadline: new Date(began + 90000).toISOString() };
      const token = capturedResolver.capturePreparationObservationContext(binding);
      assert.ok(token, 'actual resolver creates the one-use preparation ownership token');
      clock = began + 36002;
      assert.ok(clock - began > 30000, 'the earlier qualification has expired');
      const witness = { format: 'operator-preparation-observation/v1',
        frame: { format: 'operator-preparation-observation/v1', ...binding,
          observedAt: new Date(witnessMode === 'stale' ? clock - 30000 : observedAt).toISOString(), targetProbe: capturedEnvironment.observed },
        supervisor: { ...binding, ownerId: 'CPU-owned-' + witnessMode, pid: 2, supervisorPid: 1,
          claimedAt: new Date(began + 2271).toISOString(), spawnedAt: new Date(began + 2309).toISOString(), completedAt: new Date(began + 35573).toISOString() },
        resourceRelease: { confirmed: true, evidenceRef: 'CPU-only-original-exit', receiptDigest: 'sha256:' + 'c'.repeat(64) } };
      const accepted = await capturedResolver.acceptPreparedObservation(token, witnessMode === 'missing' ? undefined : witness);
      assert.equal(accepted, witnessMode === 'valid');
      assert.equal(await capturedResolver.acceptPreparedObservation(token, witness), false, 'captured ownership is one-use');
      const holder = await queue.submit({ requestId: 'request-' + witnessMode, missionId: 'holder-' + witnessMode,
        operator: 'cpu-fixture', candidate: { digest: 'e'.repeat(64) }, matrix: { environments: ['CPU'] } });
      const qualified = composed(capturedResolver);
      if (accepted) {
        assert.equal(clock - observedAt, 10055);
        assert.equal((await qualified.qualify({})).ready, true, 'a fresh bound preparation observation survives the long preceding lock hold');
        clock = observedAt + 30000;
        await assert.rejects(qualified.qualify({}), error => guard.isBusyError(error), 'original observedAt TTL still expires');
      } else {
        await assert.rejects(qualified.qualify({}), error => guard.isBusyError(error), witnessMode + ' frame never authorizes reuse');
      }
      assert.equal(calls, 1, 'busy calls never issue a second device probe');
      await queue.cancel(holder.taskId);
    }
  } finally { Date.now = realNow; }

  console.log('[test-resource-guard] real shared queue, exact prelaunch ownership, running/unknown barriers, closed permission and Doctor route passed; CPU fixtures only');
} finally {
  queue?.dispose();
  assert.ok(path.resolve(home).startsWith(path.resolve(os.tmpdir()) + path.sep));
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
