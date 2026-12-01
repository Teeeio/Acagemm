import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createExecutionPackageStore } from '../client-runtime/execution-package-store.mjs';
import { canonicalJson, contentDigest } from '../client-runtime/execution-package-contract.mjs';
import { createSupervisedPreparationExecutor } from '../client-runtime/local-c500-service-client.mjs';
import { createMetaxC500PackageAdapter } from '../client-runtime/metax-c500/package-adapter.mjs';
import { METAX_C500_PACKAGE_ADAPTER } from '../client-runtime/metax-c500/runtime.mjs';
import { resolvePythonExecutable } from '../client-runtime/platform-runtime.mjs';
import { createTestResourceGuard } from '../client-runtime/test-resource-guard.mjs';

// PREPARED ONLY: root must review the final product interface before execution.
// Real executor, C500 adapter, package store and guard; only the supervisor is an
// injected protocol fixture. Python is used solely for the existing AST check.
// This reproduces a lifecycle contract, not the cause of the original live miss.
// Run alone: reservation is intentionally process-wide, and the baseline leaks it.
const project = fileURLToPath(new URL('../../../../', import.meta.url));
const parent = path.dirname(fileURLToPath(import.meta.url));
const cpuPython = process.env.OPERATOR_C500_TEST_PYTHON || resolvePythonExecutable({ rootDir: project });
const policy = { python: 'CPU fixture', torch: 'CPU metax fixture', maca: 'CPU fixture', driver: 'CPU fixture' };
const environment = {
  id: 'metax-c500', digest: contentDigest('late-release CPU environment fixture'),
  target: { platform: 'metax-maca', device: 'gpu' },
  observed: { vendor: 'metax', deviceName: 'MetaX C500', deviceIndex: 0, versions: policy,
    timer: { kind: 'maca-torch-event', validated: true }, pythonExecutable: cpuPython,
    mxSmiExecutable: '/CPU/fixture/mx-smi', testDouble: true },
  versionPolicy: policy, isolation: { kind: 'shared-host-gpu', enforced: false },
  policy: { allowSharedHostGpu: true, packageBoundary: 'adapter-enforced' },
};

test('late original preparation release reconciles the live lane without replay or renewed admission', { timeout: 15000 }, async t => {
  const home = await mkdtemp(path.join(parent, '.tmp-late-release-'));
  let directory, child, originalClaim, originalExit;
  let spawnCount = 0, loadCount = 0, adapterCalls = 0, executorResult;
  let markSpawned, markExecutorSettled, markAdapterSettled;
  const spawned = new Promise(resolve => { markSpawned = resolve; });
  const executorSettled = new Promise(resolve => { markExecutorSettled = resolve; });
  const adapterSettled = new Promise(resolve => { markAdapterSettled = resolve; });
  let executor;
  t.after(async () => {
    // Restore the fixture's authentic protocol before cleanup, even on failure.
    // This is not process-absence evidence or a production reset/clear API.
    if (originalClaim && directory) {
      await writeFile(path.join(directory, 'execution-claim.json'), JSON.stringify(originalClaim));
      await writeFile(path.join(directory, 'execution-exit.json'), JSON.stringify(originalExit));
      await executor.hasBarrier();
    }
    assert.equal(path.dirname(home), parent);
    assert.ok(path.basename(home).startsWith('.tmp-late-release-'));
    await rm(home, { recursive: true, force: true });
  });

  const spawnImpl = (_command, args) => {
    spawnCount++;
    directory = args[1];
    child = new EventEmitter(); child.pid = 987653; child.unref = () => {};
    setImmediate(async () => {
      try {
        const claim = JSON.parse(await readFile(path.join(directory, 'execution-claim.json'), 'utf8'));
        originalClaim = { ...claim, platform: 'linux', pid: 987654, supervisorPid: child.pid,
          spawnedAt: new Date().toISOString(), processGroupId: 987654, sessionId: 987654,
          processGroupSignal: 'negative-pid' };
        originalExit = { ownerId: originalClaim.ownerId, platform: 'linux', pid: originalClaim.pid,
          supervisorPid: child.pid, processGroupId: originalClaim.processGroupId,
          sessionId: originalClaim.sessionId, closed: true, completedAt: null,
          exitCode: null, signal: 'SIGTERM', cancelled: true, cancelReason: 'task_deadline',
          resourceRelease: { confirmed: true } };
        await writeFile(path.join(directory, 'execution-claim.json'), JSON.stringify(originalClaim));
        markSpawned();
      } catch (error) { child.emit('error', error); }
    });
    return child;
  };

  const guard = createTestResourceGuard({ readTasks: async () => [],
    hasPreparationBarrier: () => executor.hasBarrier() });
  executor = createSupervisedPreparationExecutor({ root: path.join(home, 'owned-preparations'),
    isBlocked: async () => { await guard.beforePreparation(); return false; }, spawnImpl, environment: {} });
  const originalAdapter = createMetaxC500PackageAdapter({ rootDir: path.join(home, 'adapter'),
    execFileImpl: (_command, args, options, callback) => execFile(cpuPython, args, options, callback),
    prepareLoad: async input => {
      loadCount++;
      try { executorResult = await executor.execute(input); return executorResult; }
      finally { markExecutorSettled(); }
    }, inspectPrepareLoad: executor.inspect });
  const adapter = { ...originalAdapter, prepare: async input => {
    adapterCalls++;
    try { return await originalAdapter.prepare(input); }
    finally { markAdapterSettled(); }
  } };
  const storeRoot = path.join(home, 'store');
  const store = createExecutionPackageStore({ rootDir: storeRoot,
    environments: { resolve: async () => environment }, adapters: { [METAX_C500_PACKAGE_ADAPTER.id]: adapter } });
  const testSpec = { schemaVersion: 'operator-studio.test-spec/v1', correctness: { requestedCases: 24 },
    benchmark: { repeats: 7, requiredProfiles: ['large', 'small'], primaryProfile: 'large' } };
  const pkg = await store.assemble({ language: 'python', adapter: METAX_C500_PACKAGE_ADAPTER,
    environmentId: environment.id,
    binding: { missionId: 'cpu-mission', workspaceId: 'cpu-workspace', candidateId: 'cpu-candidate',
      candidateDigest: contentDigest('cpu-candidate') },
    candidateEntrypoint: 'run.py', candidateFiles: { 'run.py': 'def run(x): return x\n' },
    acceptance: { entrypoint: 'oracle.py', files: { 'oracle.py': 'def run(x): return x\nreference = run\n' },
      semanticDigest: contentDigest(canonicalJson(testSpec)), testSpec }, build: {} });
  const recordFile = path.join(storeRoot, 'preparations', pkg.packageDigest.slice(7) + '.json');

  // Keep the real store timer: the fixture shortens 90 seconds to 3 seconds,
  // never patches the clock or runs the target command passed to spawnImpl.
  const originalDeadline = new Date(Date.now() + 3000).toISOString();
  const initial = store.prepare(pkg.packageDigest, { timeoutMs: 3000, deadline: originalDeadline,
    retryReleasedFailure: false }).then(() => { throw Error('A timed-out preparation cannot be admitted'); }, error => error);
  await Promise.race([spawned, initial.then(error => { throw Error('Fixture did not reach its original supervised launch: ' + error.code); })]);
  const timeout = await initial;
  assert.equal(timeout.code, 'PACKAGE_PREPARE_TIMEOUT');

  // Force the existing executor to settle unknown while its original exit is
  // unavailable. This explicit transport fixture is not an asserted live cause.
  child.emit('error', Object.assign(Error('CPU fixture: original exit receipt unavailable'), { code: 'CPU_FIXTURE_RECEIPT_UNAVAILABLE' }));
  await executorSettled;
  await adapterSettled;
  assert.equal(executorResult.resourceRelease.confirmed, false);
  assert.equal(spawnCount, 1); assert.equal(loadCount, 1); assert.equal(adapterCalls, 1);
  const failed = JSON.parse(await readFile(recordFile, 'utf8'));
  const adapterFile = path.join(home, 'adapter/c500-preparations', failed.preparationId + '.json');
  const adapterBytes = await readFile(adapterFile, 'utf8');
  assert.equal(JSON.parse(adapterBytes).status, 'unknown');
  assert.equal(failed.status, 'quarantined');
  assert.equal(failed.error.code, 'PACKAGE_PREPARE_TIMEOUT');
  assert.equal(failed.deadline, originalDeadline);
  const configBytes = await readFile(path.join(directory, 'execution-config.json'), 'utf8');
  assert.equal(JSON.parse(configBytes).deadlineAt, originalDeadline);
  assert.equal(await guard.available(), false);

  // Both files agreeing with one another is insufficient: the in-memory
  // reservation still belongs to the ORIGINAL owner, not this foreign pair.
  originalExit.completedAt = new Date().toISOString();
  const foreignClaim = { ...originalClaim, ownerId: 'foreign-owner' };
  const foreignExit = { ...originalExit, ownerId: foreignClaim.ownerId };
  await writeFile(path.join(directory, 'execution-claim.json'), JSON.stringify(foreignClaim));
  await writeFile(path.join(directory, 'execution-exit.json'), JSON.stringify(foreignExit));
  assert.equal(await executor.hasBarrier(), true, 'a foreign owner must not clear the original in-memory reservation');
  assert.equal(await guard.available(), false);
  await assert.rejects(guard.beforeProbe(), { code: 'OPERATOR_TEST_QUEUE_BUSY' });
  assert.equal(spawnCount, 1);

  await writeFile(path.join(directory, 'execution-claim.json'), JSON.stringify(originalClaim));
  await writeFile(path.join(directory, 'execution-exit.json'), JSON.stringify(originalExit));
  const claimBytes = await readFile(path.join(directory, 'execution-claim.json'), 'utf8');
  const exitBytes = await readFile(path.join(directory, 'execution-exit.json'), 'utf8');
  const recovered = await store.reconcilePreparation(pkg.packageDigest);
  assert.equal(recovered.status, 'rejected');
  assert.equal(recovered.resourceRelease.confirmed, true);
  assert.equal(recovered.preparationId, failed.preparationId);
  assert.equal(recovered.startedAt, failed.startedAt);
  assert.equal(recovered.deadline, failed.deadline);
  assert.deepEqual(recovered.error, failed.error, 'release reconciliation must retain the original timeout');
  assert.equal(recovered.admissionId, undefined);
  assert.equal(await executor.hasBarrier(), false);
  assert.equal(await guard.available(), true);
  await guard.beforeProbe();
  assert.equal(await readFile(path.join(directory, 'execution-claim.json'), 'utf8'), claimBytes);
  assert.equal(await readFile(path.join(directory, 'execution-exit.json'), 'utf8'), exitBytes);
  assert.equal(await readFile(path.join(directory, 'execution-config.json'), 'utf8'), configBytes);

  // The automatic caller explicitly denies replay of a released technical
  // failure. The default/explicit-retry API remains a separate product policy.
  await assert.rejects(store.prepare(pkg.packageDigest, { timeoutMs: 3000,
    deadline: new Date(Date.now() + 3000).toISOString(), retryReleasedFailure: false }),
  { code: 'PACKAGE_PREPARATION_REJECTED' });
  assert.equal(spawnCount, 1); assert.equal(loadCount, 1); assert.equal(adapterCalls, 1);
  const retained = JSON.parse(await readFile(recordFile, 'utf8'));
  assert.equal(retained.preparationId, failed.preparationId);
  assert.equal(retained.deadline, failed.deadline);
  assert.deepEqual(retained.error, failed.error);
  assert.equal(retained.status, 'rejected');
  assert.equal(retained.admissionId, undefined);
  assert.equal(await readFile(adapterFile, 'utf8'), adapterBytes, 'original adapter unknown remains historical');
});
