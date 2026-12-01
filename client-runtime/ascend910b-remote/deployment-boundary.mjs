import { readFile, lstat, realpath, readlink, readdir } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { assertIdentities, fail, object } from './protocol.mjs';
import { validateOwner, readOwner } from './owner-state.mjs';
import { FRAMING } from './framing.mjs';
import { validateApprovedInstance } from './approved-instance.mjs';
import { validateFixedBaselineSelection, verifyFixedBaselinePolicy } from './fixed-baseline-boundary.mjs';

export const DEPLOYMENT_CONFIG = 'operator-studio.ascend-deployment/v1';
export const DEPLOYMENT_INSPECTION = 'operator-studio.ascend-inspection/v1';
const posix = path.posix, guards = new WeakSet();
const digest = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const required = (ok, code, message) => { if (!ok) throw fail(code, message); };
const within = (value, root) => value === root || value.startsWith(root + '/');
const absolute = value => typeof value === 'string' && /^\/[A-Za-z0-9_./-]+$/.test(value)
  && value !== '/' && posix.normalize(value) === value && !value.endsWith('/');
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const exactKeys = (value, keys, label) => required(object(value) && Object.keys(value).every(key => keys.includes(key)),
  'ASCEND_DEPLOYMENT_CONFIG_INVALID', 'Unknown or invalid fields in ' + label + '. Host commands are never accepted.');
const zeroCaps = value => typeof value === 'string' && /^0+$/.test(value);
const namespace = value => typeof value === 'string' && /^(mnt|pid|net):\[\d+\]$/.test(value);

export const deploymentPaths = config => Object.freeze(Object.fromEntries([
  ['work', 'work'], ['worker', 'worker'], ['packages', 'packages'], ['tasks', 'tasks'],
  ['logs', 'logs'], ['tmp', 'tmp'], ['home', 'home'], ['cache', 'cache'],
  ['source', 'source'], ['control', 'control'],
].map(([key, name]) => [key, posix.join(config.projectRoot, name)])));

export const validateDeploymentConfig = input => {
  const config = structuredClone(input);
  exactKeys(config, ['schema', 'workerId', 'controllerId', 'container', 'approvedHostRoot', 'hostProjectRoot', 'projectRoot', 'uid', 'readOnlyBinds', 'transport', 'policy'], 'deployment');
  assertIdentities(config);
  required(config.schema === DEPLOYMENT_CONFIG, 'ASCEND_DEPLOYMENT_CONFIG_INVALID', 'Unsupported deployment config schema.');
  exactKeys(config.container, ['id', 'name', 'image'], 'container');
  required(/^[a-f0-9]{64}$/.test(config.container.id || '') && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(config.container.name || '')
    && /^sha256:[a-f0-9]{64}$/.test(config.container.image || ''), 'ASCEND_DEPLOYMENT_CONTAINER_INVALID', 'Pin a full container ID, exact name and image ID.');
  for (const key of ['approvedHostRoot', 'hostProjectRoot', 'projectRoot']) required(absolute(config[key]), 'ASCEND_DEPLOYMENT_PATH_INVALID', 'Deployment roots must be canonical absolute ASCII Linux paths.');
  required(config.hostProjectRoot !== config.approvedHostRoot && within(config.hostProjectRoot, config.approvedHostRoot)
    && config.projectRoot === config.hostProjectRoot, 'ASCEND_DEPLOYMENT_PATH_INVALID', 'Use one fresh project root strictly inside the explicitly approved host root, at the same container path.');
  required(Number.isSafeInteger(config.uid) && config.uid >= 0, 'ASCEND_DEPLOYMENT_CONFIG_INVALID', 'Pin the actual container Unix UID.');
  required(Array.isArray(config.readOnlyBinds), 'ASCEND_DEPLOYMENT_CONFIG_INVALID', 'Explicit read-only bind allowlist required.');
  const destinations = new Set();
  for (const bind of config.readOnlyBinds) {
    exactKeys(bind, ['source', 'destination'], 'readOnlyBinds');
    required(absolute(bind.source) && absolute(bind.destination) && bind.destination !== config.projectRoot
      && !destinations.has(bind.destination) && !/docker\.sock$/.test(bind.source + bind.destination),
    'ASCEND_DEPLOYMENT_MOUNTS_INVALID', 'Read-only binds must be unique exact paths; Docker sockets are forbidden.');
    destinations.add(bind.destination);
  }
  if (config.policy !== undefined) {
    exactKeys(config.policy, ['kind','snapshotDigest','candidateExecution','fixedBaseline'], 'policy');
    required(config.policy.kind === 'approved-existing-instance' && /^sha256:[a-f0-9]{64}$/.test(config.policy.snapshotDigest || '') && config.policy.candidateExecution === 'blocked',
      'ASCEND_DEPLOYMENT_POLICY_INVALID', 'Approved-instance policy needs an independently pinned snapshot and must block candidate execution.');
  }
  if (config.policy?.fixedBaseline) validateFixedBaselineSelection(config.policy.fixedBaseline,config);
  const paths = deploymentPaths(config);
  if (!config.policy) required(destinations.has(paths.source) && destinations.has(paths.control), 'ASCEND_DEPLOYMENT_MOUNTS_INVALID', 'Worker source and pinned control evidence need dedicated read-only binds.');
  exactKeys(config.transport, ['kind', 'state'], 'transport');
  required(['unselected', 'ssh-streamlocal', 'ssh-exec-stdio'].includes(config.transport.kind) && ['unconfirmed', 'confirmed'].includes(config.transport.state),
    'ASCEND_REMOTE_TRANSPORT_UNVERIFIED', 'Transport selection must be explicit; no TCP or arbitrary command transport is accepted.');
  required(Buffer.byteLength(posix.join(paths.worker, 'worker.sock')) <= 100, 'ASCEND_REMOTE_SOCKET_PATH_TOO_LONG', 'Use a shorter approved project root for the Unix socket.');
  return config;
};

const decodeMount = value => value.replace(/\\(040|011|012|134)/g, (_, code) => String.fromCharCode(parseInt(code, 8)));
export const parseMountInfo = text => {
  required(typeof text === 'string' && text.length <= 2 * 1024 * 1024, 'ASCEND_DEPLOYMENT_MOUNTINFO_INVALID', 'Bounded Linux mountinfo required.');
  const mounts = [];
  for (const line of text.trim().split('\n')) {
    const [left, right, extra] = line.split(' - ');
    const a = left?.split(' '), b = right?.split(' ');
    required(!extra && a?.length >= 6 && b?.length >= 3 && /^\d+:\d+$/.test(a[2]),
      'ASCEND_DEPLOYMENT_MOUNTINFO_INVALID', 'Malformed Linux mountinfo entry.');
    const mount = { id: a[0], device: a[2], root: decodeMount(a[3]), mountPoint: decodeMount(a[4]),
      options: a[5].split(','), fsType: b[0], source: decodeMount(b[1]) };
    required(mount.root.startsWith('/') && mount.mountPoint.startsWith('/')
      && !mounts.some(old => old.mountPoint === mount.mountPoint), 'ASCEND_DEPLOYMENT_MOUNTINFO_INVALID', 'Ambiguous stacked or invalid mount path.');
    mounts.push(mount);
  }
  return mounts;
};
const covering = (mounts, pathname) => mounts.filter(m => m.mountPoint === '/' || within(pathname, m.mountPoint))
  .sort((a, b) => b.mountPoint.length - a.mountPoint.length)[0];
const writable = mount => mount.options.includes('rw') && !mount.options.includes('ro');

export const validateDeploymentObservation = ({ config, inspection, observation, nowMs = Date.now(), allowExpired = false }) => {
  required(inspection?.schema === DEPLOYMENT_INSPECTION, 'ASCEND_DEPLOYMENT_INSPECTION_INVALID', 'Pinned host inspection evidence required.');
  const began = Date.parse(inspection.inspectedAt), ends = Date.parse(inspection.expiresAt);
  required(Number.isFinite(began) && Number.isFinite(ends) && began <= nowMs + 5000 && ends > began && ends - began <= 3600000,
    'ASCEND_DEPLOYMENT_INSPECTION_INVALID', 'Inspection must carry a finite lease no longer than one hour.');
  if (!allowExpired) required(nowMs < ends, 'ASCEND_DEPLOYMENT_INSPECTION_EXPIRED', 'Deployment inspection lease expired; observation/cancellation remain available if boundaries still match.');
  const actual = inspection.inspect, expected = config.container;
  required(actual?.Id === expected.id && actual.Name === '/' + expected.name && actual.Image === expected.image
    && actual.State?.Running === true && Number.isInteger(actual.State.Pid) && actual.State.Pid > 1,
  'ASCEND_DEPLOYMENT_CONTAINER_MISMATCH', 'Inspection must identify the exact running authorized container and image.');
  if (config.policy?.kind === 'approved-existing-instance') return validateApprovedInstance({ config, inspection, observation, paths: deploymentPaths(config), mounts: parseMountInfo(observation.mountinfo) });
  const host = actual.HostConfig;
  required(host?.ReadonlyRootfs === true && host.Privileged === false && (!host.PidMode || host.PidMode === 'private')
    && host.IpcMode === 'private' && host.NetworkMode === 'none' && (!host.CapAdd || host.CapAdd.length === 0)
    && Array.isArray(host.CapDrop) && host.CapDrop.includes('ALL')
    && Array.isArray(host.SecurityOpt) && host.SecurityOpt.some(v => /^no-new-privileges(?::true|=true)?$/.test(v))
    && !host.SecurityOpt.some(v => /unconfined/i.test(v)), 'ASCEND_DEPLOYMENT_ISOLATION_INVALID', 'Require read-only rootfs, private namespaces, network none, no privilege/capabilities and no-new-privileges.');
  required(observation?.platform === 'linux' && observation.uid === config.uid
    && typeof observation.status?.Uid === 'string' && observation.status.Uid.trim().split(/\s+/).length === 4
    && observation.status.Uid.trim().split(/\s+/).every(v => /^\d+$/.test(v) && Number(v) === config.uid)
    && /^[a-f0-9-]{36}$/.test(observation.bootId || '') && observation.bootId === inspection.host?.bootId
    && /^\d+$/.test(observation.initStartTicks || '') && observation.initStartTicks === inspection.containerInitStartTicks, 'ASCEND_DEPLOYMENT_PROCESS_MISMATCH', 'Live Linux process/boot/container-init identity does not match inspection.');
  for (const kind of ['mnt', 'pid', 'net']) {
    const pinned = inspection.namespaces?.[kind], hostNs = inspection.host?.namespaces?.[kind];
    required(namespace(pinned) && pinned.startsWith(kind + ':') && namespace(hostNs) && hostNs.startsWith(kind + ':')
      && pinned !== hostNs && observation.namespaces?.[kind] === pinned,
    'ASCEND_DEPLOYMENT_NAMESPACE_MISMATCH', 'Worker must remain in the inspected container namespace, never the target host or another container.');
  }
  required(zeroCaps(observation.status?.CapEff) && zeroCaps(observation.status?.CapPrm) && zeroCaps(observation.status?.CapBnd)
    && observation.status.NoNewPrivs === '1' && observation.status.Seccomp === '2',
  'ASCEND_DEPLOYMENT_PROCESS_UNCONFINED', 'Current process must have zero capabilities, no-new-privileges and seccomp filtering.');
  const paths = deploymentPaths(config), inspectMounts = actual.Mounts;
  required(Array.isArray(inspectMounts), 'ASCEND_DEPLOYMENT_MOUNTS_INVALID', 'Actual Docker mounts required.');
  const project = inspectMounts.filter(m => m.Destination === config.projectRoot);
  required(project.length === 1 && project[0].Type === 'bind' && project[0].RW === true
    && project[0].Source === config.hostProjectRoot && ['rprivate', 'private'].includes(project[0].Propagation),
  'ASCEND_DEPLOYMENT_MOUNTS_INVALID', 'Only the exact approved private project bind may be writable.');
  for (const mount of inspectMounts) {
    if (mount === project[0]) continue;
    required(mount.Type === 'bind' && mount.RW === false && config.readOnlyBinds.some(b => b.source === mount.Source && b.destination === mount.Destination),
      'ASCEND_DEPLOYMENT_MOUNTS_INVALID', 'Unapproved, writable, anonymous or other-container mounts are forbidden.');
  }
  required(inspectMounts.length === config.readOnlyBinds.length + 1 && config.readOnlyBinds.every(b =>
    inspectMounts.some(m => m.Source === b.source && m.Destination === b.destination && m.RW === false)),
  'ASCEND_DEPLOYMENT_MOUNTS_INVALID', 'Inspection must match the complete read-only bind allowlist.');
  const mounts = parseMountInfo(observation.mountinfo);
  const root = mounts.find(m => m.mountPoint === '/'), projectMount = mounts.find(m => m.mountPoint === config.projectRoot);
  const physical = inspection.host?.project;
  required(root?.options.includes('ro') && projectMount && writable(projectMount), 'ASCEND_DEPLOYMENT_MOUNT_DRIFT', 'Live rootfs/project mount flags differ from the admitted boundary.');
  required(typeof physical?.root === 'string' && physical.root.startsWith('/') && posix.normalize(physical.root) === physical.root
    && typeof physical.source === 'string' && typeof physical.fsType === 'string' && /^\d+:\d+$/.test(physical.device || '')
    && physical?.realPath === config.hostProjectRoot && physical.path === config.hostProjectRoot
    && absolute(physical.mountPoint) && within(config.hostProjectRoot, physical.mountPoint)
    && typeof physical.statDevice === 'string' && /^\d+$/.test(physical.statDevice),
  'ASCEND_DEPLOYMENT_PHYSICAL_ROOT_INVALID', 'Trusted host realpath, mount and stat-device observations are required.');
  const expectedRoot = posix.join(physical.root, posix.relative(physical.mountPoint, config.hostProjectRoot));
  required(projectMount.device === physical.device && projectMount.fsType === physical.fsType
    && projectMount.source === physical.source && projectMount.root === expectedRoot,
  'ASCEND_DEPLOYMENT_PHYSICAL_ROOT_MISMATCH', 'Container project bind does not map to the inspected physical host filesystem/subtree.');
  for (const mount of mounts) {
    if (!writable(mount)) continue;
    // proc/devpts expose kernel process/PTY interfaces, not arbitrary regular-file
    // storage. Writable tmpfs, /dev, /dev/shm, host-generated files etc are refused.
    if ((mount.fsType === 'proc' && mount.mountPoint === '/proc') || (mount.fsType === 'devpts' && mount.mountPoint === '/dev/pts')) continue;
    required(mount.mountPoint === config.projectRoot, 'ASCEND_DEPLOYMENT_WRITABLE_ESCAPE', 'Live writable storage exists outside the single project bind: ' + mount.mountPoint);
  }
  for (const [role, pathname] of Object.entries(paths)) {
    const entry = observation.paths?.[pathname], mount = covering(mounts, pathname);
    required(entry?.realPath === pathname && entry.noSymlinks === true && entry.directory === true && entry.uid === config.uid,
      'ASCEND_DEPLOYMENT_PATH_ESCAPE', 'Missing, symlinked, foreign-owned or escaped ' + role + ' directory.');
    if (role === 'source' || role === 'control') {
      required(mount?.mountPoint === pathname && mount.options.includes('ro'), 'ASCEND_DEPLOYMENT_MOUNT_DRIFT', 'Source/control must be mounted read-only at their exact paths.');
    } else {
      required(mount?.id === projectMount.id && entry.statDevice === physical.statDevice,
        'ASCEND_DEPLOYMENT_PHYSICAL_ROOT_MISMATCH', 'Mutable ' + role + ' directory crosses the admitted physical project mount.');
    }
  }
  const base = observation.paths?.[config.projectRoot], privateDir = observation.paths?.[paths.worker];
  required(base?.noSymlinks && base.realPath === config.projectRoot && base.directory && base.uid === config.uid
    && base.statDevice === physical.statDevice && Number.isSafeInteger(base.mode) && Number.isSafeInteger(privateDir.mode)
    && (base.mode & 0o077) === 0 && (privateDir.mode & 0o077) === 0,
  'ASCEND_DEPLOYMENT_ROOT_UNSAFE', 'Project and worker roots must be current-user private directories.');
  return { paths, physical: { device: projectMount.device, root: projectMount.root, source: projectMount.source }, expiresAt: inspection.expiresAt, isolation: { kind: 'restricted-container', enforced: true, candidateExecutionAllowed: true } };
};

const boundedFile = async file => {
  const stat = await lstat(file);
  required(stat.isFile() && !stat.isSymbolicLink() && stat.size <= 2 * 1024 * 1024 && stat.nlink === 1,
    'ASCEND_DEPLOYMENT_EVIDENCE_INVALID', 'Deployment input must be one bounded regular file, not a link.');
  return readFile(file);
};
export const inspectDeploymentDirectory = async (pathname, { lstatImpl = lstat, realpathImpl = realpath, readdirImpl = readdir } = {}) => {
  let current = '/';
  for (const part of pathname.split('/').filter(Boolean)) {
    current = posix.join(current, part);
    const stat = await lstatImpl(current);
    required(!stat.isSymbolicLink() && stat.isDirectory(), 'ASCEND_DEPLOYMENT_PATH_ESCAPE', 'No symlink or non-directory component is allowed: ' + current);
  }
  const stat = await lstatImpl(pathname, { bigint: true });
  const actualPath = await realpathImpl(pathname);
  required(actualPath === pathname, 'ASCEND_DEPLOYMENT_PATH_ESCAPE', 'Directory realpath escaped its pinned path.');
  return { realPath: actualPath, noSymlinks: true, directory: stat.isDirectory(), uid: Number(stat.uid), mode: Number(stat.mode), statDevice: String(stat.dev), empty: (await readdirImpl(pathname)).length === 0 };
};
export const readLiveDeploymentObservation = async (config, inspection = null) => {
  required(process.platform === 'linux', 'ASCEND_DEPLOYMENT_PROCESS_MISMATCH', 'Native deployment checks require Linux.');
  const initPid = inspection?.namespaces?.pid === inspection?.host?.namespaces?.pid && Number.isSafeInteger(inspection?.inspect?.State?.Pid) && inspection.inspect.State.Pid > 1 ? inspection.inspect.State.Pid : 1;
  const [mountinfo, statusText, initStat, bootId, ...ns] = await Promise.all([
    readFile('/proc/self/mountinfo', 'utf8'), readFile('/proc/self/status', 'utf8'), readFile('/proc/' + initPid + '/stat', 'utf8'),
    readFile('/proc/sys/kernel/random/boot_id', 'utf8'), ...['mnt', 'pid', 'net'].map(kind => readlink('/proc/self/ns/' + kind)),
  ]);
  const fields = initStat.slice(initStat.lastIndexOf(')') + 2).trim().split(/\s+/);
  const paths = {};
  for (const pathname of [config.projectRoot, ...Object.values(deploymentPaths(config))]) paths[pathname] = await inspectDeploymentDirectory(pathname);
  const status = Object.fromEntries(statusText.split('\n').map(line => line.split(/:\s*/)).filter(pair => pair.length === 2));
  return { platform: process.platform, uid: process.getuid(), bootId: bootId.trim(), initStartTicks: fields[19],
    namespaces: Object.fromEntries(['mnt', 'pid', 'net'].map((kind, i) => [kind, ns[i]])), mountinfo, status, paths };
};

export const createDeploymentGuard = async ({ configBytes, configDigest, inspectionBytes, inspectionDigest,
  observe = readLiveDeploymentObservation, now = () => Date.now(), resumeOwner = null } = {}) => {
  required((Buffer.isBuffer(configBytes) || typeof configBytes === 'string') && Buffer.byteLength(configBytes) <= 2097152
    && (Buffer.isBuffer(inspectionBytes) || typeof inspectionBytes === 'string') && Buffer.byteLength(inspectionBytes) <= 2097152,
  'ASCEND_DEPLOYMENT_EVIDENCE_INVALID', 'Bounded config and inspection bytes are required.');
  required(/^sha256:[a-f0-9]{64}$/.test(configDigest || '') && digest(configBytes) === configDigest
    && /^sha256:[a-f0-9]{64}$/.test(inspectionDigest || '') && digest(inspectionBytes) === inspectionDigest,
  'ASCEND_DEPLOYMENT_EVIDENCE_CHANGED', 'Config and inspection must match independently pinned operator digests.');
  let config, inspection;
  try { config = validateDeploymentConfig(JSON.parse(configBytes)); inspection = JSON.parse(inspectionBytes); }
  catch (error) { if (error.code) throw error; throw fail('ASCEND_DEPLOYMENT_EVIDENCE_INVALID', 'Invalid pinned deployment JSON.'); }
  const age = now() - Date.parse(inspection.inspectedAt);
  required(Number.isFinite(age) && age >= -5000 && age <= 300000, 'ASCEND_DEPLOYMENT_INSPECTION_STALE', 'Startup requires a host inspection from the last five minutes.');
  if (resumeOwner) validateOwner(resumeOwner, config, configDigest);
  let initial = !resumeOwner;
  const assert = async ({ execution = false, allowExpired = false, purpose = 'candidate' } = {}) => {
    const observation = await observe(config, inspection);
    const result = validateDeploymentObservation({ config, inspection, observation, nowMs: now(), allowExpired });
    if (initial) {
      for (const [role, pathname] of Object.entries(result.paths)) if (!['source', 'control'].includes(role)) {
        required(observation.paths[pathname].empty === true, 'ASCEND_DEPLOYMENT_ROOT_NOT_FRESH', 'Initial deployment requires empty mutable directories; retained owners/tasks require separate recovery, never reset.');
      }
      initial = false;
    }
    if (execution) {
      const transport = inspection.transport;
      required(config.transport.state === 'confirmed', 'ASCEND_REMOTE_TRANSPORT_UNVERIFIED', 'Selected transport remains explicitly unconfirmed.');
      const endpointMatches = config.transport.kind === 'ssh-streamlocal'
        ? transport?.socketPath === posix.join(result.paths.worker, 'worker.sock')
        : config.transport.kind === 'ssh-exec-stdio' && transport?.containerId === config.container.id && transport.framing === FRAMING
          && ['stdinRoundTrip', 'stderrSeparate', 'nonzeroExit', 'twoChannels', 'shareOnly'].every(key => transport[key] === true);
      required(config.transport.state === 'confirmed' && transport?.verified === true && transport.kind === config.transport.kind
        && endpointMatches && /^sha256:[a-f0-9]{64}$/.test(transport.receiptDigest || ''),
      'ASCEND_REMOTE_TRANSPORT_UNVERIFIED', 'Transport is explicitly blocked until the authorized route and exact socket have a pinned successful probe receipt.');
    }
    if (purpose === 'describe' && config.policy?.fixedBaseline) result.fixedBaselineBoundary = await verifyFixedBaselinePolicy(config,result.paths);
    if (execution && result.isolation?.candidateExecutionAllowed === false && !['transport','qualification','package-ingestion'].includes(purpose)) {
      if (!config.policy?.fixedBaseline) throw fail(result.isolation.code, 'Candidate execution is blocked: approved instance does not enforce the authorized write boundary.', result.isolation);
      // This admits only the dedicated source-pinned fixed-baseline adapter. It
      // never changes generic candidateExecutionAllowed or claims native readiness.
      result.fixedBaselineBoundary = await verifyFixedBaselinePolicy(config,result.paths);
    }
    return { ...result, config: structuredClone(config), inspectionDigest };
  };
  await assert();
  const guard = Object.freeze({ assert, config: Object.freeze(structuredClone(config)), inspectionDigest, configDigest });
  guards.add(guard);
  return guard;
};
export const assertDeploymentGuard = guard => required(guards.has(guard), 'ASCEND_DEPLOYMENT_GUARD_REQUIRED', 'A verified deployment guard is mandatory; caller booleans/JSON receipts cannot replace it.');
export const loadDeploymentGuard = async ({ configPath, configDigest, inspectionPath, inspectionDigest, allowResume = false } = {}) => {
  required(absolute(configPath) && absolute(inspectionPath), 'ASCEND_DEPLOYMENT_PATH_INVALID', 'Absolute Linux deployment input paths required.');
  const [configBytes, inspectionBytes] = await Promise.all([boundedFile(configPath), boundedFile(inspectionPath)]);
  required(digest(configBytes) === configDigest, 'ASCEND_DEPLOYMENT_EVIDENCE_CHANGED', 'Pinned config bytes changed.');
  const config = validateDeploymentConfig(JSON.parse(configBytes));
  const resumeOwner = allowResume && config.transport.kind === 'ssh-exec-stdio'
    ? await readOwner(posix.join(deploymentPaths(config).worker, 'worker-owner.json'), config, configDigest) : null;
  const guard = await createDeploymentGuard({ configBytes, configDigest, inspectionBytes, inspectionDigest, resumeOwner });
  const control = deploymentPaths(guard.config).control;
  for (const file of [configPath, inspectionPath]) {
    required(within(file, control) && await realpath(file) === file, 'ASCEND_DEPLOYMENT_PATH_ESCAPE', 'Pinned evidence files must reside in the inspected control directory (byte pins do not imply OS isolation).');
    await inspectDeploymentDirectory(posix.dirname(file));
  }
  return guard;
};

export const workerEnvironment = config => {
  const p = deploymentPaths(config);
  return {
    HOME: p.home, TMPDIR: p.tmp, TMP: p.tmp, TEMP: p.tmp,
    XDG_CACHE_HOME: p.cache, XDG_CONFIG_HOME: p.home, XDG_DATA_HOME: p.home, XDG_STATE_HOME: p.home,
    npm_config_cache: p.cache, TORCH_HOME: p.cache, TORCH_EXTENSIONS_DIR: p.cache,
    ASCEND_CACHE_PATH: p.cache, ACL_OP_COMPILER_CACHE_DIR: p.cache, ASCEND_WORK_PATH: p.work, ASCEND_PROCESS_LOG_PATH: p.logs,
    PYTHONDONTWRITEBYTECODE: '1', OPERATOR_TEST_BACKEND: 'local-ascend910b',
    ...(config.policy?.fixedBaseline ? {
      OPERATOR_ASCEND_DEVICE_INDEX:'3', OPERATOR_GPU_PYTHON:'/usr/local/python3.11.15/bin/python3',
      OPERATOR_ALLOW_SHARED_ACCELERATOR:'1',
      // Expected pins from the real inventory, never substituted for probe output.
      OPERATOR_ASCEND910B_VERSIONS_JSON:JSON.stringify({python:'3.11.15',torch:'2.9.0+cpu',torch_npu:'2.9.0.post2',cann:'9.0.0',driver:'25.2.0'}),
      LD_LIBRARY_PATH:'/usr/local/Ascend/cann-9.0.0/aarch64-linux/lib64:/usr/local/Ascend/cann-9.0.0/aarch64-linux/lib64/plugin/opskernel:/usr/local/Ascend/cann-9.0.0/aarch64-linux/lib64/plugin/nnengine:/usr/local/Ascend/cann-9.0.0/opp/built-in/op_impl/ai_core/tbe/op_tiling:/usr/local/Ascend/driver/lib64:/usr/local/Ascend/driver/lib64/common:/usr/local/Ascend/driver/lib64/driver:/usr/local/Ascend/nnal/atb/9.0.0/atb/cxx_abi_1/lib:/usr/local/Ascend/cann-9.0.0/tools/aml/lib64:/usr/local/Ascend/cann-9.0.0/tools/aml/lib64/plugin:/usr/local/python3.11.15/lib',
    } : {}),
    OPERATOR_RUNTIME_DIR: p.worker, OPERATOR_EXECUTION_PACKAGE_DIR: p.packages, OPERATOR_LOCAL_C500_DIR: p.tasks,
  };
};
