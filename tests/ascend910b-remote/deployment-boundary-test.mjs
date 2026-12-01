import test from 'node:test';
import assert from 'node:assert/strict';
import { createDeploymentGuard, assertDeploymentGuard, validateDeploymentConfig, validateDeploymentObservation, parseMountInfo, workerEnvironment } from '../../client-runtime/ascend910b-remote/deployment-boundary.mjs';
import { createAscend910bWorker } from '../../client-runtime/ascend910b-remote/worker.mjs';
import { createAscend910bWorkerComposition } from '../../client-runtime/ascend910b-remote/composition.mjs';
import { deploymentFixture, guardFromFixture, sha } from './deployment-fixture.mjs';
import { ASCEND, PROTOCOL } from '../../client-runtime/ascend910b-remote/protocol.mjs';

const check = fixture => validateDeploymentObservation(fixture);
const reject = (fn, code) => assert.throws(fn, e => e.code === code);
const cases = [
  ['other container ID', f => { f.inspection.inspect.Id = 'a'.repeat(64); }, 'ASCEND_DEPLOYMENT_CONTAINER_MISMATCH'],
  ['other container name', f => { f.inspection.inspect.Name = '/foreign'; }, 'ASCEND_DEPLOYMENT_CONTAINER_MISMATCH'],
  ['other image', f => { f.inspection.inspect.Image = 'sha256:' + 'c'.repeat(64); }, 'ASCEND_DEPLOYMENT_CONTAINER_MISMATCH'],
  ['stopped container', f => { f.inspection.inspect.State.Running = false; }, 'ASCEND_DEPLOYMENT_CONTAINER_MISMATCH'],
  ['host mount namespace', f => { f.observation.namespaces.mnt = f.inspection.host.namespaces.mnt; }, 'ASCEND_DEPLOYMENT_NAMESPACE_MISMATCH'],
  ['other PID namespace', f => { f.observation.namespaces.pid = 'pid:[500]'; }, 'ASCEND_DEPLOYMENT_NAMESPACE_MISMATCH'],
  ['host receipt mistaken for container', f => { f.inspection.namespaces.net = f.inspection.host.namespaces.net; f.observation.namespaces.net = f.inspection.namespaces.net; }, 'ASCEND_DEPLOYMENT_NAMESPACE_MISMATCH'],
  ['host reboot', f => { f.observation.bootId = 'another-boot'; }, 'ASCEND_DEPLOYMENT_PROCESS_MISMATCH'],
  ['PID reuse', f => { f.observation.initStartTicks = '99999'; }, 'ASCEND_DEPLOYMENT_PROCESS_MISMATCH'],
  ['wrong UID', f => { f.observation.uid = 0; }, 'ASCEND_DEPLOYMENT_PROCESS_MISMATCH'],
  ['effective/saved UID differs', f => { f.observation.status.Uid = '1000 0 0 0'; }, 'ASCEND_DEPLOYMENT_PROCESS_MISMATCH'],
  ['privileged container', f => { f.inspection.inspect.HostConfig.Privileged = true; }, 'ASCEND_DEPLOYMENT_ISOLATION_INVALID'],
  ['host network', f => { f.inspection.inspect.HostConfig.NetworkMode = 'host'; }, 'ASCEND_DEPLOYMENT_ISOLATION_INVALID'],
  ['host PID mode', f => { f.inspection.inspect.HostConfig.PidMode = 'host'; }, 'ASCEND_DEPLOYMENT_ISOLATION_INVALID'],
  ['capability present', f => { f.observation.status.CapEff = '0000000000000001'; }, 'ASCEND_DEPLOYMENT_PROCESS_UNCONFINED'],
  ['missing NNP', f => { f.observation.status.NoNewPrivs = '0'; }, 'ASCEND_DEPLOYMENT_PROCESS_UNCONFINED'],
  ['unfiltered seccomp', f => { f.observation.status.Seccomp = '0'; }, 'ASCEND_DEPLOYMENT_PROCESS_UNCONFINED'],
  ['writable rootfs live drift', f => { f.observation.mountinfo = f.observation.mountinfo.replace('/ / ro,', '/ / rw,'); }, 'ASCEND_DEPLOYMENT_MOUNT_DRIFT'],
  ['broader writable parent bind', f => { f.inspection.inspect.Mounts[0].Source = '/public-flash/wzp'; }, 'ASCEND_DEPLOYMENT_MOUNTS_INVALID'],
  ['shared propagation', f => { f.inspection.inspect.Mounts[0].Propagation = 'rshared'; }, 'ASCEND_DEPLOYMENT_MOUNTS_INVALID'],
  ['anonymous volume', f => { f.inspection.inspect.Mounts.push({ Type: 'volume', Destination: '/foreign', RW: true }); }, 'ASCEND_DEPLOYMENT_MOUNTS_INVALID'],
  ['extra writable shm', f => { f.observation.mountinfo += '\n20 3 0:20 / /dev/shm rw,nosuid - tmpfs shm rw'; }, 'ASCEND_DEPLOYMENT_WRITABLE_ESCAPE'],
  ['extra writable /tmp', f => { f.observation.mountinfo += '\n20 1 0:20 / /tmp rw,nosuid - tmpfs tmpfs rw'; }, 'ASCEND_DEPLOYMENT_WRITABLE_ESCAPE'],
  ['writable etc file', f => { f.observation.mountinfo += '\n20 1 8:2 /containers/hosts /etc/hosts rw - ext4 /dev/sda2 rw'; }, 'ASCEND_DEPLOYMENT_WRITABLE_ESCAPE'],
  ['physical NFS export substitution', f => { f.observation.mountinfo = f.observation.mountinfo.replace('10 1 0:45 /export/', '10 1 0:45 /other/'); }, 'ASCEND_DEPLOYMENT_PHYSICAL_ROOT_MISMATCH'],
  ['same path different physical device', f => { f.observation.mountinfo = f.observation.mountinfo.replace('10 1 0:45 ', '10 1 0:99 '); }, 'ASCEND_DEPLOYMENT_PHYSICAL_ROOT_MISMATCH'],
  ['host source symlink', f => { f.inspection.host.project.realPath = '/other/root'; }, 'ASCEND_DEPLOYMENT_PHYSICAL_ROOT_INVALID'],
  ['writable control evidence', f => { f.observation.mountinfo = f.observation.mountinfo.replace(f.paths.control + ' ro,', f.paths.control + ' rw,'); }, 'ASCEND_DEPLOYMENT_WRITABLE_ESCAPE'],
  ['symlinked task ancestor', f => { f.observation.paths[f.paths.tasks].noSymlinks = false; }, 'ASCEND_DEPLOYMENT_PATH_ESCAPE'],
  ['logs realpath escape', f => { f.observation.paths[f.paths.logs].realPath = '/tmp'; }, 'ASCEND_DEPLOYMENT_PATH_ESCAPE'],
  ['temporary directory device drift', f => { f.observation.paths[f.paths.tmp].statDevice = '99'; }, 'ASCEND_DEPLOYMENT_PHYSICAL_ROOT_MISMATCH'],
  ['foreign-owned package root', f => { f.observation.paths[f.paths.packages].uid = 0; }, 'ASCEND_DEPLOYMENT_PATH_ESCAPE'],
  ['non-private root', f => { f.observation.paths[f.config.projectRoot].mode = 0o40777; }, 'ASCEND_DEPLOYMENT_ROOT_UNSAFE'],
];
test('exact configured container and physical NFS subtree pass CPU validation only', async () => {
  const f = deploymentFixture();
  assert.deepEqual(check(f).paths, f.paths);
  const guard = await guardFromFixture(f);
  assertDeploymentGuard(guard);
  await guard.assert({ execution: true });
});
for (const [name, mutate, code] of cases) test('refuses ' + name, () => {
  const f = deploymentFixture(); mutate(f); reject(() => check(f), code);
});
test('product validator is configurable; another explicitly pinned container is not globally hardcoded', () => {
  const f = deploymentFixture();
  f.config.container.id = f.inspection.inspect.Id = '2'.repeat(64);
  f.config.container.name = 'explicit-second-fixture'; f.inspection.inspect.Name = '/explicit-second-fixture';
  assert.doesNotThrow(() => validateDeploymentConfig(f.config)); assert.doesNotThrow(() => check(f));
});
test('config refuses root traversal, sibling prefix, Docker socket and arbitrary host commands', () => {
  for (const mutate of [
    c => { c.projectRoot += '/../escape'; }, c => { c.hostProjectRoot = '/public-flash/wzp-foreign/run'; },
    c => { c.hostCommand = 'docker exec foreign sh'; }, c => { c.container.command = 'sh'; },
    c => { c.readOnlyBinds.push({ source: '/var/run/docker.sock', destination: '/docker.sock' }); },
  ]) { const f = deploymentFixture(); mutate(f.config); assert.throws(() => validateDeploymentConfig(f.config)); }
});
test('hash drift, stale inspection and forged boolean guard are rejected', async () => {
  const f = deploymentFixture(), configBytes = Buffer.from(JSON.stringify(f.config)), inspectionBytes = Buffer.from(JSON.stringify(f.inspection));
  await assert.rejects(() => createDeploymentGuard({ configBytes, configDigest: sha('wrong'), inspectionBytes, inspectionDigest: sha(inspectionBytes) }), e => e.code === 'ASCEND_DEPLOYMENT_EVIDENCE_CHANGED');
  f.inspection.inspectedAt = new Date(f.nowMs - 300001).toISOString();
  await assert.rejects(() => guardFromFixture(f), e => e.code === 'ASCEND_DEPLOYMENT_INSPECTION_STALE');
  reject(() => assertDeploymentGuard({ verified: true }), 'ASCEND_DEPLOYMENT_GUARD_REQUIRED');
  await assert.rejects(() => createAscend910bWorkerComposition({ deploymentGuard: { verified: true } }), e => e.code === 'ASCEND_DEPLOYMENT_GUARD_REQUIRED');
});
test('unconfirmed transport remains explicitly blocked; no config switch opens TCP', async () => {
  const f = deploymentFixture(); f.config.transport.state = 'unconfirmed';
  const guard = await guardFromFixture(f);
  await guard.assert();
  await assert.rejects(() => guard.assert({ execution: true }), e => e.code === 'ASCEND_REMOTE_TRANSPORT_UNVERIFIED');
  f.config.transport = { kind: 'tcp', state: 'confirmed', host: '0.0.0.0', port: 4189 };
  assert.throws(() => validateDeploymentConfig(f.config));
});
test('boundary is checked on every operation; expired evidence still permits reconciliation and cancellation', async () => {
  const f = deploymentFixture(), deploymentGuard = await guardFromFixture(f);
  let submissions = 0, cancellations = 0;
  const packages = Object.fromEntries(['assemble', 'prepare', 'validate', 'verifyAdmission', 'reconcilePreparation', 'readBlob'].map(k => [k, async () => ({})]));
  const backend = {
    capabilities: async () => ({ backendId: ASCEND.id, queryIsReadOnly: true, idempotentSubmission: true, targets: [ASCEND.target], adapters: [ASCEND.adapter] }),
    submit: async () => { submissions++; }, advance: async () => { submissions++; },
    get: async taskId => ({ taskId, status: 'quarantined', resourceRelease: { confirmed: false } }),
    findByRequestId: async () => ({ taskId: 'original', status: 'quarantined', resourceRelease: { confirmed: false } }),
    cancel: async () => { cancellations++; return { taskId: 'original', status: 'quarantined', resourceRelease: { confirmed: false } }; },
  };
  const worker = createAscend910bWorker({ workerId: f.config.workerId, controllerId: f.config.controllerId, deploymentGuard, packages, backend, environments: { resolve: async () => ({}) } });
  const invoke = (method, args) => worker.dispatch({ protocol: PROTOCOL, workerId: f.config.workerId, controllerId: f.config.controllerId, callId: 'cpu', method, args });
  f.nowMs += 700000;
  for (const [method, args] of [['get', ['original']], ['findByRequestId', ['request', 'mission', null]], ['cancel', ['original', { reason: 'user_cancel' }]]]) {
    const result = await invoke(method, args); assert.equal(result.result.resourceRelease.confirmed, false);
  }
  assert.equal(cancellations, 1);
  await assert.rejects(() => invoke('advance', ['original']), e => e.code === 'ASCEND_DEPLOYMENT_INSPECTION_EXPIRED');
  assert.equal(submissions, 0);
  f.observation.namespaces.mnt = 'mnt:[999]';
  await assert.rejects(() => invoke('get', ['original']), e => e.code === 'ASCEND_DEPLOYMENT_NAMESPACE_MISMATCH');
});
test('all framework environment paths are bound to the project; no host command field or PATH mutation', () => {
  const f = deploymentFixture(), env = workerEnvironment(f.config);
  for (const [key, value] of Object.entries(env)) {
    if (['PYTHONDONTWRITEBYTECODE', 'OPERATOR_TEST_BACKEND'].includes(key)) continue;
    assert.ok(value.startsWith(f.config.projectRoot + '/'), key);
  }
  assert.equal(env.OPERATOR_LOCAL_C500_DIR, f.paths.tasks);
  assert.equal(env.HOME, f.paths.home); assert.equal(env.TMPDIR, f.paths.tmp);
  assert.equal(env.PATH, undefined); assert.equal(env.OPERATOR_LOCAL_C500_COMMAND, undefined);
});
test('mount parser rejects ambiguous stacked mounts and malformed rows', () => {
  const f = deploymentFixture();
  assert.throws(() => parseMountInfo(f.observation.mountinfo + '\n99 1 0:6 / /tmp rw - tmpfs tmpfs rw\n100 1 0:7 / /tmp ro - tmpfs tmpfs ro'));
  assert.throws(() => parseMountInfo('not a mount table'));
});

test('native directory walker stops on symlink ancestors before following them', async () => {
  const { inspectDeploymentDirectory } = await import('../../client-runtime/ascend910b-remote/deployment-boundary.mjs');
  const calls = [];
  await assert.rejects(() => inspectDeploymentDirectory('/public-flash/wzp/new/tasks', {
    lstatImpl: async p => { calls.push(p); return { isSymbolicLink: () => p === '/public-flash/wzp/new', isDirectory: () => true }; },
    realpathImpl: async () => { throw Error('Must not follow symlink'); },
    readdirImpl: async () => [],
  }), e => e.code === 'ASCEND_DEPLOYMENT_PATH_ESCAPE');
  assert.equal(calls.includes('/public-flash/wzp/new/tasks'), false);
});
test('directory walker rejects canonical-path races; complete ordinary directory metadata passes CPU port', async () => {
  const { inspectDeploymentDirectory } = await import('../../client-runtime/ascend910b-remote/deployment-boundary.mjs');
  const lstatImpl = async () => ({ isSymbolicLink: () => false, isDirectory: () => true, uid: 1000n, mode: 0o40700n, dev: 45n });
  await assert.rejects(() => inspectDeploymentDirectory('/public-flash/wzp/new', { lstatImpl,
    realpathImpl: async () => '/escape', readdirImpl: async () => [] }), e => e.code === 'ASCEND_DEPLOYMENT_PATH_ESCAPE');
  const actual = await inspectDeploymentDirectory('/public-flash/wzp/new', { lstatImpl,
    realpathImpl: async p => p, readdirImpl: async () => [] });
  assert.equal(actual.statDevice, '45'); assert.equal(actual.noSymlinks, true); assert.equal(actual.empty, true);
});
test('a previously used project is refused without deleting or resetting any directory', async () => {
  const f = deploymentFixture(); f.observation.paths[f.paths.tasks].empty = false;
  await assert.rejects(() => guardFromFixture(f), e => e.code === 'ASCEND_DEPLOYMENT_ROOT_NOT_FRESH');
});
test('stdio route requires explicit verified channel receipt and never becomes a socket fallback', async () => {
  const f = deploymentFixture(); f.config.transport = { kind: 'ssh-exec-stdio', state: 'unconfirmed' };
  const guard = await guardFromFixture(f);
  await assert.rejects(() => guard.assert({ execution: true }), e => e.code === 'ASCEND_REMOTE_TRANSPORT_UNVERIFIED');
  f.config.transport.state = 'confirmed'; f.inspection.transport.kind = 'ssh-exec-stdio';
  const selected = await guardFromFixture(f);
  await assert.rejects(() => selected.assert({ execution: true }), e => e.code === 'ASCEND_REMOTE_TRANSPORT_UNVERIFIED');
  Object.assign(f.inspection.transport, { containerId: f.config.container.id, framing: 'length-prefixed-json/v1', stdinRoundTrip: true, stderrSeparate: true, nonzeroExit: true, twoChannels: true, shareOnly: true });
  await (await guardFromFixture(f)).assert({ execution: true });
});
test('missing permission modes and malformed physical evidence fail closed', () => {
  const f = deploymentFixture(); delete f.observation.paths[f.paths.worker].mode;
  reject(() => check(f), 'ASCEND_DEPLOYMENT_ROOT_UNSAFE');
  const g = deploymentFixture(); delete g.inspection.host.project.root;
  reject(() => check(g), 'ASCEND_DEPLOYMENT_PHYSICAL_ROOT_INVALID');
});
