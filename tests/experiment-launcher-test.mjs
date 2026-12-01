// Actual TUI startup API + storage/HTTP. No Agent generation or GPU execution.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { createIndependentExperiment, freezeExperienceSnapshot } from '../client-runtime/experiment-storage.mjs';

const repository = path.resolve(import.meta.dirname, '..');
const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'operator-experiment-launcher-')));
const clients = [];
const availablePort = async () => {
  const listener = net.createServer();
  await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise(resolve => listener.close(resolve));
  return port;
};
const client = (experiment, port, overrides = {}) => {
  const source = `
    const api = await import(${JSON.stringify(pathToFileURL(path.join(repository, 'tools/local-c500-tester/production-api.mjs')).href)});
    process.on('message', async ({ id, action, args }) => {
      try {
        const result = action === 'request' ? await api.api[args[0]](...args.slice(1)) : await api[action](...args);
        process.send({ id, result });
      } catch (error) { process.send({ id, error: { code: error.code, message: error.message } }); }
    });
    process.send({ ready: true });
  `;
  const child = spawn(process.execPath, ['--input-type=module', '-e', source], {
    cwd: repository, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe', 'ipc'],
    env: { ...process.env, ...experiment.environment, LOCAL_C500_TESTER_HOME: experiment.rootDir,
      LOCAL_C500_API_PORT: String(port), LOCAL_C500_API_URL: `http://127.0.0.1:${port}`,
      OPERATOR_TEST_BACKEND: 'local-shared-gpu', OPERATOR_HARDWARE_DISABLED: '1',
      OPERATOR_LOCAL_C500_MOCK: '0', OPERATOR_LOCAL_C500_SIMULATION: '0', OPERATOR_SIMULATION: '0', ...overrides },
  });
  let stderr = '';
  let serial = 0;
  child.stderr.on('data', bytes => { stderr += bytes; });
  const ready = new Promise((resolve, reject) => {
    child.once('message', resolve);
    child.once('exit', () => reject(new Error(stderr || 'Launcher client exited')));
  });
  const call = async (action, ...args) => {
    await ready;
    return new Promise((resolve, reject) => {
      const id = ++serial;
      const timer = setTimeout(() => { cleanup(); reject(new Error(`Launcher deadline: ${action}; ${stderr}`)); }, 45000);
      const cleanup = () => { clearTimeout(timer); child.off('message', message); child.off('exit', exited); };
      const exited = () => { cleanup(); reject(new Error(stderr || 'Launcher client exited')); };
      const message = reply => {
        if (reply.id !== id) return;
        cleanup();
        if (reply.error) reject(Object.assign(new Error(reply.error.message), reply.error));
        else resolve(reply.result);
      };
      child.on('message', message); child.once('exit', exited); child.send({ id, action, args });
    });
  };
  const instance = { child, call };
  clients.push(instance);
  return instance;
};

try {
  const frozen = await freezeExperienceSnapshot({ snapshotPath: path.join(root, 'snapshot.json') });
  const create = name => createIndependentExperiment({ ...frozen, rootDir: path.join(root, name), experimentId: name,
    files: { 'run.py': '# task input\n' }, configuration: { task: 'launch-admission' } });
  const a = await create('A'); const b = await create('B');
  const port = await availablePort();
  const owner = client(a, port);
  const first = await owner.call('ensureProductionRuntime');
  assert.equal(first.__bridge.experimentIsolation.experimentId, 'A');
  assert.equal((await owner.call('ensureProductionRuntime')).__bridge.pid, first.__bridge.pid);
  await assert.rejects(fs.stat(path.join(a.rootDir, 'local-c500-tasks')), { code: 'ENOENT' });
  const project = (await owner.call('request', 'post', '/api/projects', {
    name: 'A', root: path.join(a.rootDir, 'project'), initializeGit: true,
  })).project;
  await owner.call('request', 'post', `/api/projects/${project.id}/experiences`, {
    title: 'Learned in A', content: 'Retain this on restart', author: 'test', scope: { operator: 'affine' },
  });
  // Mutable record counts must not prevent reuse after learning.
  assert.equal((await owner.call('ensureProductionRuntime')).__bridge.pid, first.__bridge.pid);
  const contender = client(b, port);
  for (const policy of ['reuse', 'replace']) {
    await assert.rejects(contender.call('ensureProductionRuntime', { existingRuntimePolicy: policy }), { code: 'EXPERIMENT_RUNTIME_CONFLICT' });
    assert.equal((await owner.call('request', 'get', '/api/health')).__bridge.pid, first.__bridge.pid);
  }
  const wrongHome = client(a, port, { LOCAL_C500_TESTER_HOME: path.join(root, 'wrong-home') });
  await assert.rejects(wrongHome.call('ensureProductionRuntime'), { code: 'EXPERIMENT_RUNTIME_CONFLICT' });
  await assert.rejects(fs.stat(path.join(root, 'wrong-home')), { code: 'ENOENT' });
  const wrongQueue = client(a, port, { OPERATOR_LOCAL_C500_DIR: path.join(b.rootDir, 'runtime/local-c500') });
  await assert.rejects(wrongQueue.call('ensureProductionRuntime'), { code: 'EXPERIMENT_ISOLATION_INVALID' });
  const mock = client(a, port, { OPERATOR_LOCAL_C500_MOCK: '1' });
  await assert.rejects(mock.call('ensureProductionRuntime'), { code: 'EXPERIMENT_RUNTIME_CONFLICT' });
  // An ordinary client may not replace a controlled service either.
  const ordinary = client({ rootDir: path.join(root, 'ordinary'), environment: {} }, port);
  await assert.rejects(ordinary.call('ensureProductionRuntime', { existingRuntimePolicy: 'replace' }), { code: 'EXPERIMENT_RUNTIME_CONFLICT' });
  assert.equal(await owner.call('stopProductionRuntime'), true);
  const restarted = await owner.call('ensureProductionRuntime');
  assert.notEqual(restarted.__bridge.pid, first.__bridge.pid);
  assert.equal(restarted.__bridge.experimentIsolation.currentExperienceRecords, 1);
  assert.equal((await owner.call('request', 'get', `/api/projects/${project.id}/experiences`)).experiences[0].content, 'Retain this on restart');
  const independent = client(b, await availablePort());
  const healthB = await independent.call('ensureProductionRuntime');
  assert.equal(healthB.__bridge.experimentIsolation.experimentId, 'B');
  assert.equal(healthB.__bridge.experimentIsolation.currentExperienceRecords, 0);
  assert.ok(!(await independent.call('request', 'get', '/api/projects')).projects.some(item => item.id === project.id));
  const silent = await create('silent');
  const silentClient = client(silent, await availablePort());
  // A real live PID with no health endpoint must not allow a second writer.
  await fs.writeFile(path.join(silent.runtimeDir, 'operator-studio.pid'), String(process.pid));
  await assert.rejects(silentClient.call('ensureProductionRuntime'), { code: 'LOCAL_C500_RUNTIME_UNRESPONSIVE' });
  await assert.rejects(fs.stat(path.join(silent.rootDir, 'logs')), { code: 'ENOENT' });
  console.log('PASS official launch/reuse/restart, learned-history retention, wrong root/queue/mode refusal and foreign-experiment protection');
} finally {
  for (const { child, call } of clients) {
    if (child.exitCode !== null || child.signalCode !== null) continue;
    // This API only stops the caller-owned runtime; conflicting clients cannot stop A.
    await call('stopProductionRuntime').catch(() => {});
    const exited = new Promise(resolve => child.once('exit', resolve));
    child.disconnect(); child.kill('SIGTERM'); await exited;
  }
  assert.ok(root.startsWith(path.join(await fs.realpath(os.tmpdir()), 'operator-experiment-launcher-')));
  await fs.rm(root, { recursive: true, force: true });
}
