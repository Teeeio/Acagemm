import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { createSupervisedPreparationExecutor } from '../client-runtime/local-c500-service-client.mjs';

// Explicit supervisor protocol fixtures. No target/model/GPU runs.
const hash = value => 'sha256:' + createHash('sha256').update(value).digest('hex');
const binding = { preparationId: 'prepare-fixture', packageDigest: hash('package'), environmentDigest: hash('environment') };
const directoryFor = root => path.join(root, 'prepare_' + createHash('sha256').update(JSON.stringify(binding)).digest('hex').slice(0, 32));
const originals = () => {
  const claim = { schemaVersion: 1, ...binding, ownerId: 'fixture-owner', ownerPid: 12345,
    pid: 987654, supervisorPid: 987653, platform: 'linux', claimedAt: '2026-10-12T04:08:00.000Z',
    spawnedAt: '2026-10-12T04:08:01.000Z', processGroupId: 987654, sessionId: 987654, processGroupSignal: 'negative-pid' };
  const receipt = { ownerId: claim.ownerId, pid: claim.pid, supervisorPid: claim.supervisorPid, platform: claim.platform,
    processGroupId: claim.processGroupId, sessionId: claim.sessionId, closed: true, completedAt: '2026-10-12T04:09:14.043Z',
    exitCode: 0, signal: null, cancelled: false, resourceRelease: { confirmed: true }, stdout: 'private worker output', stderr: 'private diagnostics' };
  return { claim, receipt };
};
const homeFor = async t => {
  const prefix = path.resolve('.tmp-preparation-inspection-'), home = await mkdtemp(prefix);
  t.after(async () => {
    assert.equal(path.dirname(home), path.dirname(prefix));
    assert.ok(path.basename(home).startsWith(path.basename(prefix)));
    await rm(home, { recursive: true, force: true });
  });
  return home;
};
const fixture = async (t, mutate = () => {}) => {
  const root = await homeFor(t), directory = directoryFor(root), values = originals(); mutate(values); await mkdir(directory);
  for (const [name, value] of [['execution-claim.json', values.claim], ['execution-exit.json', values.receipt]])
    if (value !== undefined) await writeFile(path.join(directory, name), JSON.stringify(value));
  let spawns = 0, barrierCalls = 0;
  const executor = createSupervisedPreparationExecutor({ root, environment: {},
    spawnImpl: () => { spawns++; throw new Error('inspection must not spawn'); }, isBlocked: async () => { barrierCalls++; return false; } });
  return { root, directory, values, executor, calls: () => ({ spawns, barrierCalls }) };
};
const snapshot = async directory => Object.fromEntries(await Promise.all((await readdir(directory)).sort().map(async name => [name, await readFile(path.join(directory, name), 'utf8')])));
const rejectsRelease = async (t, mutate) => {
  const f = await fixture(t, mutate), before = await snapshot(f.directory), result = await f.executor.inspect(binding);
  assert.equal(result.status, 'unknown'); assert.equal(result.resourceRelease.confirmed, false); assert.equal(result.resourceRelease.receiptDigest, undefined);
  assert.deepEqual(await snapshot(f.directory), before); assert.deepEqual(f.calls(), { spawns: 0, barrierCalls: 0 });
};

test('inspection returns exact terminal binding and digest without side effects or raw output', async t => {
  const f = await fixture(t), before = await snapshot(f.directory), result = await f.executor.inspect(binding);
  assert.deepEqual({ preparationId: result.preparationId, packageDigest: result.packageDigest, environmentDigest: result.environmentDigest }, binding);
  assert.equal(result.status, 'completed'); assert.equal(result.completedAt, f.values.receipt.completedAt);
  assert.deepEqual(result.resourceRelease, { confirmed: true, evidenceRef: path.join(f.directory, 'execution-exit.json'), receiptDigest: hash(JSON.stringify(f.values.receipt)) });
  assert.equal(result.stdout, undefined); assert.equal(result.stderr, undefined); assert.equal(result.buildLoad, undefined);
  assert.deepEqual(await snapshot(f.directory), before); assert.deepEqual(f.calls(), { spawns: 0, barrierCalls: 0 });
});

test('original failed, cancelled and deadline outcomes retain their terminal process status', async t => {
  for (const [patch, expected] of [[{ exitCode: 1 }, 'failed'], [{ exitCode: null, signal: 'SIGTERM', cancelled: true, cancelReason: 'preparation_cancelled' }, 'cancelled'],
    [{ exitCode: null, signal: 'SIGTERM', cancelled: true, cancelReason: 'task_deadline' }, 'failed']]) {
    const f = await fixture(t, values => Object.assign(values.receipt, patch)), result = await f.executor.inspect(binding);
    assert.equal(result.status, expected); assert.equal(result.resourceRelease.confirmed, true);
  }
});

test('absent, malformed or incomplete originals cannot release', async t => {
  for (const mutate of [v => { v.claim = undefined; }, v => { v.receipt = undefined; }, v => { v.receipt.completedAt = null; },
    v => { v.receipt.closed = false; }, v => { v.receipt.resourceRelease.confirmed = false; }, v => { v.claim.pid = v.receipt.pid = null; }]) await rejectsRelease(t, mutate);
  const f = await fixture(t); await writeFile(path.join(f.directory, 'execution-exit.json'), '{truncated');
  assert.equal((await f.executor.inspect(binding)).error.code, 'PACKAGE_PREPARATION_RECEIPT_UNREADABLE');
  assert.equal((await f.executor.inspect({ ...binding, environmentDigest: '' })).error.code, 'PACKAGE_PREPARATION_BINDING_INVALID');
});

test('foreign binding, owner, process, group or boundary cannot release', async t => {
  for (const mutate of [v => { v.claim.preparationId = 'foreign'; }, v => { v.claim.packageDigest = hash('foreign'); },
    v => { v.claim.environmentDigest = hash('foreign'); }, v => { v.receipt.environmentDigest = hash('foreign'); },
    v => { v.receipt.ownerId = 'foreign'; }, v => { v.receipt.pid++; }, v => { v.receipt.supervisorPid++; },
    v => { v.receipt.platform = 'win32'; }, v => { v.receipt.processGroupId++; }, v => { v.receipt.sessionId++; },
    v => { v.claim.executionBoundary = { digest: 'original' }; v.receipt.executionBoundary = { digest: 'foreign' }; }]) await rejectsRelease(t, mutate);
});

test('no-target receipt only proves release for the unstarted original claim', async t => {
  const noTarget = v => {
    v.claim.pid = null; v.claim.supervisorPid = null; delete v.claim.spawnedAt;
    v.receipt = { ownerId: v.claim.ownerId, pid: null, supervisorPid: null, noTargetStarted: true,
      closed: true, completedAt: '2026-10-12T04:09:14.043Z', resourceRelease: { confirmed: true } };
  };
  const valid = await fixture(t, noTarget), result = await valid.executor.inspect(binding);
  assert.equal(result.status, 'failed'); assert.equal(result.resourceRelease.confirmed, true);
  for (const mutate of [v => { v.claim.spawnedAt = '2026-10-12T04:08:01.000Z'; }, v => { v.claim.pid = v.receipt.pid = 987654; },
    v => { v.claim.supervisorPid = v.receipt.supervisorPid = 987653; }]) await rejectsRelease(t, v => { noTarget(v); mutate(v); });
});

const windowsFixture = v => {
  Object.assign(v.claim, { platform: 'win32', jobObject: true, jobName: 'Local\\PreparationProtocolFixture', runnerPid: 1001, runnerCreatedAt: '2026-10-12T04:08:01.000Z' });
  Object.assign(v.receipt, { platform: 'win32', jobObject: true, jobName: v.claim.jobName,
    jobTerminalReceipt: { jobName: v.claim.jobName, helperPid: v.claim.pid, pid: v.claim.runnerPid, processCreatedAt: v.claim.runnerCreatedAt,
      release: 'confirmed', releaseProof: { confirmed: true, activeProcessCount: 0 } } });
};
test('Windows requires original Job/helper identity and zero-member terminal proof', async t => {
  const valid = await fixture(t, windowsFixture); assert.equal((await valid.executor.inspect(binding)).resourceRelease.confirmed, true);
  for (const mutate of [v => { v.claim.jobObject = false; v.receipt.jobObject = false; }, v => { v.receipt.jobName = 'foreign'; },
    v => { v.receipt.jobTerminalReceipt.jobName = 'foreign'; }, v => { v.receipt.jobTerminalReceipt.helperPid++; },
    v => { v.receipt.jobTerminalReceipt.pid++; }, v => { v.receipt.jobTerminalReceipt.processCreatedAt = 'foreign'; },
    v => { v.receipt.jobTerminalReceipt.releaseProof.confirmed = false; }, v => { v.receipt.jobTerminalReceipt.releaseProof.activeProcessCount = 1; },
    v => { delete v.receipt.jobTerminalReceipt; }]) await rejectsRelease(t, v => { windowsFixture(v); mutate(v); });
});

test('inspect uses the exact execute directory and preserves original execution', async t => {
  const root = await homeFor(t);
  const spawnImpl = (_, args) => {
    const child = new EventEmitter(); child.pid = 987653; child.unref = () => {};
    setImmediate(async () => {
      try {
        const directory = args[1], persisted = JSON.parse(await readFile(path.join(directory, 'execution-claim.json'), 'utf8'));
        const v = originals(); Object.assign(v.claim, persisted, { pid: 987654, supervisorPid: child.pid, platform: 'linux' }); v.receipt.ownerId = v.claim.ownerId;
        await writeFile(path.join(directory, 'execution-claim.json'), JSON.stringify(v.claim));
        await writeFile(path.join(directory, 'runner.stdout.log'), JSON.stringify(JSON.stringify({ status: 'ready', buildLoad: { status: 'passed', fixture: true } })));
        await writeFile(path.join(directory, 'execution-exit.json'), JSON.stringify(v.receipt)); child.emit('close', 0);
      } catch (error) { child.emit('error', error); }
    }); return child;
  };
  const executor = createSupervisedPreparationExecutor({ root, spawnImpl, environment: {} });
  const executed = await executor.execute({ ...binding, root, deadline: new Date(Date.now() + 10000).toISOString(), command: { executable: process.execPath, argv: ['fixture-only'] } });
  assert.equal(executed.resourceRelease.confirmed, true);
  const before = await snapshot(directoryFor(root)), inspected = await executor.inspect(binding);
  assert.equal(inspected.status, 'completed'); assert.equal(inspected.resourceRelease.evidenceRef, executed.resourceRelease.evidenceRef);
  assert.equal(inspected.resourceRelease.receiptDigest, executed.resourceRelease.receiptDigest);
  assert.deepEqual(await snapshot(directoryFor(root)), before); assert.equal(await executor.hasBarrier(), false);
});

test('target qualification has its own exact binding and cannot borrow a package or incomplete receipt', async t => {
  const root = await homeFor(t);
  const bound = { executionKind: 'target-qualification', qualificationId: 'CPU-qualification',
    qualificationInputDigest: hash('fixed source and runtime'), environmentId: 'local-shared-gpu', implementationLanguage: 'triton' };
  const directory = path.join(root, 'prepare_' + createHash('sha256').update(JSON.stringify(bound)).digest('hex').slice(0, 32));
  let observed;
  const spawnImpl = (_node, args, options) => {
    assert.deepEqual(JSON.parse(options.env.OPERATOR_TARGET_QUALIFICATION_BINDING), bound);
    assert.equal(options.env.OPERATOR_TARGET_QUALIFICATION_DIR, directory);
    const child = new EventEmitter(); child.pid = 987653; child.unref = () => {};
    setImmediate(async () => {
      try {
        const persisted = JSON.parse(await readFile(path.join(args[1], 'execution-claim.json'), 'utf8'));
        const config = JSON.parse(await readFile(path.join(args[1], 'execution-config.json'), 'utf8'));
        assert.deepEqual(config.targetQualification, bound);
        assert.equal(persisted.packageDigest, undefined);
        const values = originals();
        Object.assign(values.claim, persisted, { pid: 987654, supervisorPid: child.pid, platform: 'linux' });
        Object.assign(values.receipt, bound, { ownerId: persisted.ownerId });
        observed = values;
        await writeFile(path.join(directory, 'execution-claim.json'), JSON.stringify(values.claim));
        await writeFile(path.join(directory, 'runner.stdout.log'), JSON.stringify(JSON.stringify({ status: 'ready', probeOnly: true })));
        await writeFile(path.join(directory, 'execution-exit.json'), JSON.stringify(values.receipt));
        child.emit('close', 0);
      } catch (error) { child.emit('error', error); }
    }); return child;
  };
  const executor = createSupervisedPreparationExecutor({ root, spawnImpl, environment: {} });
  const executed = await executor.execute({ ...bound, root, deadline: new Date(Date.now() + 10000).toISOString(),
    command: { executable: process.execPath, argv: ['CPU-port-only'] } });
  assert.equal(executed.status, 'completed'); assert.equal(executed.packageDigest, undefined);
  const original = await executor.inspect(bound);
  assert.equal(original.status, 'completed');
  assert.deepEqual(original.resourceRelease, executed.resourceRelease);
  for (const field of ['executionKind', 'qualificationId', 'qualificationInputDigest', 'environmentId', 'implementationLanguage']) {
    const damaged = structuredClone(observed.receipt); delete damaged[field];
    await writeFile(path.join(directory, 'execution-exit.json'), JSON.stringify(damaged));
    assert.equal((await executor.inspect(bound)).resourceRelease.confirmed, false, `missing ${field} cannot release qualification`);
  }
  await writeFile(path.join(directory, 'execution-exit.json'), JSON.stringify(observed.receipt));
  assert.equal(await executor.hasBarrier(), false);
});

test('a new qualification claim with a known synchronous no-child failure has its own complete release receipt', async t => {
  const root = await homeFor(t);
  const bound = { executionKind: 'target-qualification', qualificationId: 'CPU-no-child',
    qualificationInputDigest: hash('fixed no-child inputs'), environmentId: 'local-shared-gpu', implementationLanguage: 'triton' };
  const directory = path.join(root, 'prepare_' + createHash('sha256').update(JSON.stringify(bound)).digest('hex').slice(0, 32));
  const executor = createSupervisedPreparationExecutor({ root, environment: {},
    spawnImpl: () => { throw Object.assign(Error('CPU fixture: no process created'), { code: 'CPU_NOT_SPAWNED' }); } });
  await assert.rejects(() => executor.execute({ ...bound, root, deadline: new Date(Date.now() + 10000).toISOString(),
    command: { executable: process.execPath, argv: ['CPU-no-child-only'] } }), error => error.code === 'CPU_NOT_SPAWNED' && error.resourceRelease.confirmed === true);
  const receipt = JSON.parse(await readFile(path.join(directory, 'execution-exit.json'), 'utf8'));
  for (const [key, value] of Object.entries(bound)) assert.equal(receipt[key], value);
  assert.equal(receipt.noTargetStarted, true);
  assert.equal((await executor.inspect(bound)).resourceRelease.confirmed, true);
  assert.equal((await executor.inspect(bound)).status, 'failed', 'known no-child exit is not qualification success');
  assert.equal(await executor.hasBarrier(), false);
  const damaged = structuredClone(receipt); delete damaged.qualificationInputDigest;
  await writeFile(path.join(directory, 'execution-exit.json'), JSON.stringify(damaged));
  assert.equal((await executor.inspect(bound)).resourceRelease.confirmed, false, 'an old incomplete receipt is never backfilled');
  assert.equal(await executor.hasBarrier(), true);
  await writeFile(path.join(directory, 'execution-exit.json'), JSON.stringify(receipt));
});
