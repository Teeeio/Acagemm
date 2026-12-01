import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { setTimeout as pause } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createExecutionPackageStore } from '../client-runtime/execution-package-store.mjs';
import { contentDigest } from '../client-runtime/execution-package-contract.mjs';
import { createBenchmarkPackagePreparer } from '../client-runtime/application/benchmark-package-preparation-service.mjs';
import { createTestResourceGuard } from '../client-runtime/test-resource-guard.mjs';

// PREPARED ONLY; not run by its author. Real store/application/guard modules;
// only the trusted adapter/environment ports are explicitly CPU contract doubles.
// No source execution, subprocess, target, model or hardware measurement occurs.
const parent = path.dirname(fileURLToPath(import.meta.url));
const identity = { id: 'cpu-preparation-regression', version: '1', languages: ['python'] };
const port = { adapterId: identity.id, language: 'python', environmentId: 'cpu-preparation-regression',
  candidateEntrypoint: 'run.py', acceptanceEntrypoint: 'oracle.py', checks: ['correctness', 'benchmark'] };
const environment = { id: port.environmentId, digest: contentDigest('CPU preparation regression environment'),
  target: { platform: 'test-x64', device: 'cpu' }, isolation: { kind: 'container', enforced: true } };
const candidate = 'def run(x): return x\n', oracle = 'def run(x): return x\nreference = run\n';
const testSpec = { correctness: { cases: ['CPU-fixture-only'] } };
const ready = input => ({ status: 'ready', packageDigest: input.packageDigest,
  environmentDigest: input.environment.digest, preparedArtifactDigest: contentDigest('CPU artifact:' + input.packageDigest),
  resourceRelease: { confirmed: true, evidenceRef: 'CPU-port-fixture:no-target-started' } });
const homeFor = async t => {
  const home = await mkdtemp(path.join(parent, '.tmp-store-recovery-'));
  t.after(async () => {
    assert.equal(path.dirname(home), parent);
    assert.ok(path.basename(home).startsWith('.tmp-store-recovery-'));
    await rm(home, { recursive: true, force: true });
  });
  return home;
};
const material = { language: 'python', adapter: identity, environmentId: environment.id,
  binding: { missionId: 'cpu-mission', workspaceId: 'cpu-workspace', candidateId: 'cpu-candidate', candidateDigest: contentDigest(candidate) },
  candidateEntrypoint: 'run.py', candidateFiles: { 'run.py': candidate },
  acceptance: { entrypoint: 'oracle.py', files: { 'oracle.py': oracle }, testSpec, semanticDigest: contentDigest('CPU fixture semantics') } };
const recordFile = (home, digest) => path.join(home, 'store/preparations', digest.slice(7) + '.json');

test('automatic real preparer retries a released prelaunch busy deferral after the foreign owner leaves', { timeout: 10000 }, async t => {
  const home = await homeFor(t);
  let occupied = true, prepareCalls = 0, acceptedPreparations = 0, packageDigest;
  const guard = createTestResourceGuard({ readTasks: async () => occupied
    ? [{ taskId: 'CPU-foreign-owner', status: 'running', resourceRelease: { confirmed: false } }] : [] });
  const adapter = { ...identity,
    prepare: async input => {
      prepareCalls++; packageDigest = input.packageDigest;
      try { await guard.beforePreparation(); }
      catch (error) {
        // This trusted fixture has not started anything. The original busy
        // Error/guard identity survives store and application propagation.
        error.resourceRelease = { confirmed: true, reason: 'CPU fixture denied before any preparation effect' };
        throw error;
      }
      acceptedPreparations++;
      return ready(input);
    }, verifyPreparedArtifact: async () => ({ valid: true }) };
  const store = createExecutionPackageStore({ rootDir: path.join(home, 'store'),
    environments: { resolve: async () => environment }, adapters: { [identity.id]: adapter } });
  const optionsSeen = [];
  const preparer = createBenchmarkPackagePreparer({ packageAdapter: identity, packagePort: port, preparationTimeoutMs: 3000,
    executionPackageStore: { ...store, prepare: (digest, options) => { optionsSeen.push(options); return store.prepare(digest, options); } } });
  const input = { request: { missionId: 'cpu-mission', candidate: { id: 'cpu-candidate', digest: contentDigest(candidate) },
    oracleRunPy: oracle, semanticBinding: {}, deadline: new Date(Date.now() + 10000).toISOString(), limits: { timeoutSeconds: 10 } },
  mission: { id: 'cpu-mission', workspaceId: 'cpu-workspace' }, matrix: { testSpec }, missionRunPy: { content: candidate } };
  await assert.rejects(preparer(input), error => error.code === 'OPERATOR_TEST_QUEUE_BUSY'
    && error.resourceRelease?.confirmed === true && guard.isBusyError(error));
  assert.equal(prepareCalls, 1); assert.equal(acceptedPreparations, 0);
  const failed = JSON.parse(await readFile(recordFile(home, packageDigest), 'utf8'));
  assert.equal(failed.status, 'rejected');
  assert.equal(failed.error.code, 'OPERATOR_TEST_QUEUE_BUSY');
  assert.equal(failed.resourceRelease.confirmed, true);

  occupied = false;
  const admitted = await preparer(input);
  assert.equal(admitted.packageDigest, packageDigest, 'busy deferral must not require altered candidate bytes');
  assert.ok(admitted.admissionId);
  assert.equal(prepareCalls, 2); assert.equal(acceptedPreparations, 1);
  assert.equal(optionsSeen.length, 2);
  assert.equal(optionsSeen.every(options => options.retryReleasedFailure === false), true,
    'the actual automatic application caller must opt out of failed-attempt replay');
  assert.equal(JSON.parse(await readFile(recordFile(home, packageDigest), 'utf8')).status, 'ready');
});

test('late original Promise settlement preserves a previously reconciled timeout record', { timeout: 10000 }, async t => {
  const home = await homeFor(t);
  let clock = Date.now(), original, resolveOriginal, prepareCalls = 0, inspections = 0, verifications = 0;
  const release = { confirmed: true, evidenceRef: 'CPU-port-fixture:original-supervisor-exit',
    receiptDigest: contentDigest('CPU original closed/released receipt') };
  const adapter = { ...identity,
    prepare: async input => {
      prepareCalls++; original = input;
      return new Promise(resolve => { resolveOriginal = resolve; });
    },
    inspectPreparation: async binding => {
      inspections++;
      assert.equal(binding.preparationId, original.preparationId);
      assert.equal(binding.packageDigest, original.packageDigest);
      assert.equal(binding.environmentDigest, original.environment.digest);
      return { preparationId: original.preparationId, packageDigest: original.packageDigest,
        environmentDigest: original.environment.digest, status: 'cancelled', resourceRelease: release };
    },
    verifyPreparedArtifact: async () => { verifications++; return { valid: true }; } };
  const store = createExecutionPackageStore({ rootDir: path.join(home, 'store'), now: () => new Date(clock),
    environments: { resolve: async () => environment }, adapters: { [identity.id]: adapter } });
  const pkg = await store.assemble(material);
  // Freeze only the injected store clock, as in the existing store module test:
  // validation I/O cannot consume this small fixture allowance before launch.
  // The actual timeout timer still fires; no global Date/timer monkeypatching.
  clock = Date.now();
  const originalDeadline = new Date(clock + 25).toISOString();
  await assert.rejects(store.prepare(pkg.packageDigest,
    { timeoutMs: 25, deadline: originalDeadline, retryReleasedFailure: false }), { code: 'PACKAGE_PREPARE_TIMEOUT' });
  assert.equal(prepareCalls, 1); assert.equal(typeof resolveOriginal, 'function');
  const file = recordFile(home, pkg.packageDigest);
  const timedOut = JSON.parse(await readFile(file, 'utf8'));
  assert.equal(timedOut.status, 'quarantined');
  assert.equal(timedOut.error.code, 'PACKAGE_PREPARE_TIMEOUT');
  assert.equal(timedOut.deadline, originalDeadline);

  clock += 40;
  const reconciled = await store.reconcilePreparation(pkg.packageDigest);
  assert.equal(inspections, 1);
  assert.equal(reconciled.status, 'rejected');
  assert.equal(reconciled.resourceRelease.confirmed, true);
  assert.deepEqual(reconciled.error, timedOut.error);
  assert.equal(reconciled.deadline, originalDeadline);
  assert.equal(reconciled.reconciledAt, new Date(clock).toISOString());
  assert.equal(reconciled.admissionId, undefined);

  resolveOriginal({ ...ready(original), resourceRelease: release });
  // Observe a bounded 300ms real-filesystem settlement window. A merge or a
  // legitimate no-op is acceptable; neither may erase the reconciled record.
  const until = Date.now() + 300;
  do {
    await pause(5);
    const retained = JSON.parse(await readFile(file, 'utf8'));
    assert.equal(retained.preparationId, timedOut.preparationId);
    assert.equal(retained.startedAt, timedOut.startedAt);
    assert.equal(retained.deadline, originalDeadline);
    assert.deepEqual(retained.error, timedOut.error);
    assert.equal(retained.reconciledAt, reconciled.reconciledAt);
    assert.equal(retained.status, 'rejected');
    assert.equal(retained.admissionId, undefined);
    assert.deepEqual(retained.resourceRelease, release);
  } while (Date.now() < until);
  assert.equal(prepareCalls, 1);
  assert.equal(verifications, 0, 'late output cannot enter artifact verification or grant admission');
});
