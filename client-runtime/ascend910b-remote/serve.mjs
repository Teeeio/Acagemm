import { loadDeploymentGuard, workerEnvironment } from './deployment-boundary.mjs';
import { ensureOwner, assertChannelLock } from './owner-state.mjs';
import { serveStdio } from './stdio.mjs';
import { createRpcJournal } from './rpc-journal.mjs';
import { spawn } from 'node:child_process';
import { resolvePythonExecutable } from '../platform-runtime.mjs';
import { createServer } from 'node:http';
import { open, lstat, realpath } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { assertIdentities, fail, PROTOCOL } from './protocol.mjs';
import { createAscend910bWorkerHandler } from './worker.mjs';

// This validation is read-only: it never creates a directory, probes an NPU,
// changes permissions or removes a pre-existing socket/owner reservation.
export const inspectWorkerRoot = async (privateRoot, { platform = process.platform, uid = process.getuid?.() } = {}) => {
  if (platform !== 'linux' || !privateRoot || !path.isAbsolute(privateRoot) || path.resolve(privateRoot) !== privateRoot || privateRoot === path.parse(privateRoot).root) {
    throw fail('ASCEND_REMOTE_ROOT_INVALID', 'Worker needs an existing absolute private Linux directory.');
  }
  const stat = await lstat(privateRoot);
  if (!stat.isDirectory() || stat.isSymbolicLink() || await realpath(privateRoot) !== privateRoot || stat.uid !== uid || (stat.mode & 0o077) !== 0) {
    throw fail('ASCEND_REMOTE_ROOT_UNSAFE', 'Worker root must be a real directory owned by the current user with no group/other permissions.');
  }
  const socketPath = path.join(privateRoot, 'worker.sock');
  if (Buffer.byteLength(socketPath) > 100) throw fail('ASCEND_REMOTE_SOCKET_PATH_TOO_LONG', 'Use a short private root for the Unix socket.');
  return { privateRoot, socketPath, ownerPath: path.join(privateRoot, 'worker-owner.json') };
};

export const runWorker = async args => {
  const [mode, configPath, configDigest, inspectionPath, inspectionDigest, ...extra] = args;
  if (!['--check', '--serve', '--stdio'].includes(mode) || extra.length || !inspectionDigest) throw new TypeError(
    'Usage: node serve.mjs --check|--serve|--stdio CONFIG_PATH CONFIG_SHA256 INSPECTION_PATH INSPECTION_SHA256');
  const deploymentGuard = await loadDeploymentGuard({ configPath, configDigest, inspectionPath, inspectionDigest, allowResume: mode !== '--serve' });
  const checked = await deploymentGuard.assert();
  const { config, paths } = checked;
  const { workerId, controllerId } = config;
  try { await deploymentGuard.assert({ execution: true, purpose: 'transport' }); }
  catch (error) {
    if (mode !== '--check' || error.code !== 'ASCEND_REMOTE_TRANSPORT_UNVERIFIED') throw error;
    return { protocol: PROTOCOL, workerId, controllerId, status: 'blocked', code: error.code,
      boundaryChecked: true, transportVerified: false, ready: false, deviceProbed: false, liveHardware: false, publishable: false };
  }
  if (mode === '--check') return { protocol: PROTOCOL, workerId, controllerId, status: 'boundary_checked',
    boundaryChecked: true, isolation: checked.isolation, transportVerified: true, ready: false, deviceProbed: false, liveHardware: false, publishable: false };
  if (mode === '--stdio') {
    if (config.transport.kind !== 'ssh-exec-stdio') throw fail('ASCEND_REMOTE_TRANSPORT_MISMATCH', 'Select the inspected stdio route explicitly.');
    Object.assign(process.env, workerEnvironment(config));
    process.chdir(paths.work);
    await ensureOwner({ config, configDigest, paths });
    if (!process.env.OPERATOR_ASCEND_STDIO_LOCK_FD) {
      // Fixed Python stdlib helper acquires a crash-released lock and execs Node.
      // No shell interpolation, SSH, Docker access, listener or task cancellation.
      const here = path.dirname(fileURLToPath(import.meta.url));
      const child = spawn(resolvePythonExecutable({ rootDir: paths.source }), ['-I','-B',path.join(here,'stdio-lock.py'),
        paths.worker, process.execPath, fileURLToPath(import.meta.url), configPath, configDigest, inspectionPath, inspectionDigest],
        { cwd: paths.work, env: process.env, stdio:'inherit', shell:false });
      const exit = await new Promise((resolve,reject) => { child.once('error',reject); child.once('close',(code,signal)=>resolve({code,signal})); });
      if (exit.code !== 0 || exit.signal) throw fail('ASCEND_STDIO_CHANNEL_FAILED', 'Stdio process ended; original task state and release evidence are unchanged.');
      return { status:'stdio_closed', ready:false };
    }
    await assertChannelLock(paths, process.env.OPERATOR_ASCEND_STDIO_LOCK_FD);
    const { createAscend910bWorkerComposition } = await import('./composition.mjs');
    const worker = await createAscend910bWorkerComposition({ deploymentGuard });
    const journal = createRpcJournal({ root:path.join(paths.worker,'rpc'),workerId,controllerId });
    const admittedWorker = { admit: async request => { await assertChannelLock(paths, process.env.OPERATOR_ASCEND_STDIO_LOCK_FD); await worker.admit(request); }, dispatch: worker.dispatch };
    await serveStdio({ worker:admittedWorker, journal, input:process.stdin, output:process.stdout, errorOutput:process.stderr });
    return { status:'stdio_closed', ready:false };
  }
  if (config.transport.kind !== 'ssh-streamlocal') throw fail('ASCEND_REMOTE_TRANSPORT_MISMATCH', 'Socket listener requires the inspected socket route.');
  const socketPath = path.join(paths.worker, 'worker.sock');
  // Only pre-existing, physically verified directories; never mkdir/chmod/reset.
  // Reservation survives stop/crash. Disconnect is not a resource-release receipt.
  const owner = await open(path.join(paths.worker, 'worker-owner.json'), 'wx', 0o600);
  try {
    await owner.writeFile(JSON.stringify({ protocol: PROTOCOL, workerId, controllerId, pid: process.pid,
      containerId: config.container.id, inspectionDigest, configDigest,
      nonce: randomUUID(), createdAt: new Date().toISOString(), resourceRelease: { confirmed: false } }) + '\n');
    await owner.sync();
  } finally { await owner.close(); }
  Object.assign(process.env, workerEnvironment(config));
  process.chdir(paths.work);
  const { createAscend910bWorkerComposition } = await import('./composition.mjs');
  const worker = await createAscend910bWorkerComposition({ deploymentGuard });
  const server = createServer({ requestTimeout: 15000, headersTimeout: 10000, keepAliveTimeout: 1000,
    maxHeaderSize: 8192 }, createAscend910bWorkerHandler({ worker }));
  await deploymentGuard.assert({ execution: true, purpose: 'transport' });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    // No host, TCP port or caller-supplied host command is accepted.
    server.listen(socketPath, () => { server.removeListener('error', reject); resolve(); });
  });
  return { protocol: PROTOCOL, workerId, controllerId, socketPath, status: 'listening',
    boundaryChecked: true, isolation: checked.isolation, transportVerified: true, ready: false, deviceProbed: false, liveHardware: false, publishable: false };
};

if (process.argv[1] && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  const stdioMode = process.argv[2] === '--stdio';
  if (stdioMode) for (const method of ['log','info','debug','warn','error']) console[method] = () => {};
  runWorker(process.argv.slice(2)).then(result => {
    if (!stdioMode) console.log(JSON.stringify(result));
    if (result.status === 'blocked') process.exitCode = 1;
  }).catch(error => {
    process.stderr.write(JSON.stringify({ code: error.code || 'ASCEND_REMOTE_START_FAILED', ...(stdioMode ? {} : { message: error.message }), ready: false }) + '\n');
    process.exitCode = 1;
  });
}
