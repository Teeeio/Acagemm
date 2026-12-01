import assert from 'node:assert/strict';
import childProcess from 'node:child_process';
import { createHash } from 'node:crypto';
import { EventEmitter } from 'node:events';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import { createSharedGpuPackageAdapter, SHARED_GPU_PACKAGE_ADAPTER } from '../client-runtime/local-shared-gpu-package-adapter.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'gpu-execution-context-'));
const savedEnvironment = { ...process.env };
const originalSpawn = childProcess.spawn;
const hash = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
try {
  const validations = [];
  const execFileImpl = (command, args, options, callback) => {
    validations.push({ command, args, options });
    const child = new EventEmitter();
    queueMicrotask(() => { callback(null, '', ''); child.emit('close', 0, null); });
    return child;
  };
  const pythonA = path.join(root, 'python-a.exe'), pythonB = path.join(root, 'python-b.exe');
  process.env.OPERATOR_GPU_PYTHON = pythonA;
  const defaultAdapter = createSharedGpuPackageAdapter({ rootDir: path.join(root, 'default'), execFileImpl });
  const adapterA = createSharedGpuPackageAdapter({ rootDir: path.join(root, 'a'), python: pythonA, execFileImpl });
  const adapterB = createSharedGpuPackageAdapter({ rootDir: path.join(root, 'b'), python: pythonB, execFileImpl });
  process.env.OPERATOR_GPU_PYTHON = path.join(root, 'unrelated-python.exe');
  const bytes = Buffer.from('raise RuntimeError("must never execute")\n');
  const sourceDigest = hash(bytes);
  const manifest = { adapter: SHARED_GPU_PACKAGE_ADAPTER, environment: { digest: hash('environment') },
    target: { platform: 'nvidia-cuda', device: 'gpu' }, entrypoints: { candidate: 'run.py' },
    layers: [{ role: 'candidate', files: [{ path: 'run.py', digest: sourceDigest, size: bytes.length }] }] };
  for (const [index, adapter] of [adapterA, adapterB, adapterA, defaultAdapter].entries()) {
    const prepared = await adapter.prepare({ preparationId: 'prep-' + index,
      packageDigest: hash('package-' + index), manifest, readBlob: async () => bytes,
      deadline: new Date(Date.now() + 10000).toISOString() });
    assert.equal(prepared.status, 'ready');
  }
  assert.deepEqual(validations.map(call => call.command), [pythonA, pythonB, pythonA, pythonA]);
  assert.ok(validations.every(call => call.args[0] === '-I' && call.args[1] === '-c'));

  const launches = [];
  childProcess.spawn = (command, args, options) => {
    launches.push({ command, args, options });
    const child = new EventEmitter();
    child.unref = () => {};
    return child;
  };
  syncBuiltinESMExports();
  process.env.OPERATOR_TEST_BACKEND = 'local-shared-gpu';
  process.env.OPERATOR_RUNTIME_DIR = root;
  process.env.OPERATOR_LOCAL_C500_DIR = path.join(root, 'tasks');
  for (const key of ['OPERATOR_LOCAL_C500_COMMAND', 'OPERATOR_LOCAL_C500_MOCK', 'OPERATOR_LOCAL_C500_SIMULATION']) delete process.env[key];
  const { createLocalC500ServiceClient } = await import('../client-runtime/local-c500-service-client.mjs?execution-context-test');
  const environmentA = { PATH: 'backend-a-path', CONTEXT_MARKER: 'a', OPERATOR_GPU_PYTHON: 'conflicting-old-python' };
  const clientA = createLocalC500ServiceClient({ executionEnvironment: { python: pythonA, environment: environmentA } });
  const clientB = createLocalC500ServiceClient({ executionEnvironment: { python: pythonB, environment: { PATH: 'backend-b-path', CONTEXT_MARKER: 'b' } } });
  environmentA.PATH = 'mutated-after-construction';
  environmentA.CONTEXT_MARKER = 'mutated';
  process.env.OPERATOR_GPU_PYTHON = 'global-python-must-not-override';
  process.env.PYTHON = 'global-python-must-not-override';
  process.env.OPERATOR_LOCAL_C500_COMMAND = 'global-command-must-not-override';
  const contexts = [[clientA, pythonA, 'a', 'backend-a-path'], [clientB, pythonB, 'b', 'backend-b-path'], [clientA, pythonA, 'a', 'backend-a-path']];
  for (const [index, [client, python, marker, expectedPath]] of contexts.entries()) {
    const task = await client.submit({ requestId: 'context-' + index, missionId: 'mission-' + index,
      purpose: 'candidate', operator: 'context-cpu-fixture', candidate: { digest: hash('candidate-' + index) },
      hardware: ['NVIDIA GPU'], metric: 'latency_p50', matrix: { environments: ['local-shared-gpu'] },
      limits: { timeoutSeconds: 10 }, runPy: 'raise RuntimeError("must never execute")\n' });
    await client.advance(task.taskId);
    const config = JSON.parse(await readFile(path.join(root, 'tasks', task.taskId, 'execution-config.json'), 'utf8'));
    assert.equal(config.argv[0], python);
    assert.match(config.argv[1], /local-shared-gpu-runner\.py$/);
    assert.ok(config.command.includes(python));
    assert.ok(!config.command.includes('global-command'));
    const launch = launches[index];
    assert.equal(launch.options.env.OPERATOR_GPU_PYTHON, python);
    assert.equal(launch.options.env.PYTHON, python);
    assert.equal(launch.options.env.CONTEXT_MARKER, marker);
    assert.equal(launch.options.env.PATH, expectedPath);
    assert.equal(launch.options.env.OPERATOR_LOCAL_C500_TASK_ID, task.taskId);
  }
  assert.equal(launches.length, 3, 'only the intercepted supervisor port is called');
  assert.throws(() => createLocalC500ServiceClient({ executionEnvironment: { python: pythonA, environment: {} } }),
    error => error.code === 'LOCAL_GPU_EXECUTION_CONTEXT_INVALID', 'custom-command mode cannot become a fixed shared-GPU context');
  delete process.env.OPERATOR_LOCAL_C500_COMMAND;
  process.env.OPERATOR_TEST_BACKEND = 'local-c500';
  const cpuModule = await import('../client-runtime/local-c500-service-client.mjs?execution-context-cpu-test');
  assert.throws(() => cpuModule.createLocalC500ServiceClient({ executionEnvironment: { python: pythonA, environment: {} } }),
    error => error.code === 'LOCAL_GPU_EXECUTION_CONTEXT_INVALID');
  console.log('[gpu-execution-context] independent Python validators and immutable supervisor command/argv/env snapshots passed; no worker/model/GPU started');
} finally {
  childProcess.spawn = originalSpawn;
  syncBuiltinESMExports();
  for (const key of Object.keys(process.env)) if (!(key in savedEnvironment)) delete process.env[key];
  Object.assign(process.env, savedEnvironment);
  await rm(root, { recursive: true, force: true });
}
