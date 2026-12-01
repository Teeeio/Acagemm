import assert from 'node:assert/strict';
import { createSharedGpuEnvironmentResolver } from '../client-runtime/local-shared-gpu-package-adapter.mjs';
import { probeSharedGpuRuntime, parseNvidiaSmi, parseNvcc, parsePythonRuntime, SHARED_GPU_ENVIRONMENT_ID, qualifySharedGpuImplementation } from '../client-runtime/shared-gpu-runtime.mjs';
import { capabilityImplementsLanguage, capabilitySupportsLanguage } from '../client-runtime/target-capability-registry.mjs';

assert.equal(capabilityImplementsLanguage('local-shared-gpu', 'triton'), true, 'software implementation is distinct from target-machine qualification');
assert.equal(capabilitySupportsLanguage('local-shared-gpu', 'triton'), false, 'the static catalog must not promote installed Triton to verified machine support');
await assert.rejects(() => qualifySharedGpuImplementation({ implementationLanguage: 'triton', environment: { OPERATOR_HARDWARE_DISABLED: '1' } }), { code: 'GPU_QUALIFICATION_HARDWARE_DISABLED' });
await assert.rejects(() => qualifySharedGpuImplementation({ implementationLanguage: 'triton', environment: {} }), { code: 'GPU_QUALIFICATION_SUPERVISOR_REQUIRED' });

assert.deepEqual(parseNvidiaSmi('NVIDIA GeForce RTX 3060 Laptop GPU, 551.78, 6144\n'), {
  name: 'NVIDIA GeForce RTX 3060 Laptop GPU', driver: '551.78', memoryMiB: 6144,
});
assert.equal(parseNvcc('Cuda compilation tools, release 12.4, V12.4.131'), '12.4');
assert.equal(parsePythonRuntime('{"framework":"torch","cudaAvailable":false}').cudaAvailable, false);
assert.throws(() => parseNvcc('unknown'), (error) => error.code === 'GPU_TOOLCHAIN_UNAVAILABLE');

const calls = [];
const run = async (command, args) => {
  calls.push([command, args]);
  if (command === 'nvidia-smi') return { stdout: 'RTX test, 1.2.3, 4096\n' };
  if (command === 'nvcc') return { stdout: 'Cuda compilation tools, release 12.4, V12.4.131' };
  return { stdout: JSON.stringify({ executable: 'python', framework: 'torch', frameworkVersion: 'cpu', cudaAvailable: false }) };
};
const result = await probeSharedGpuRuntime({ run, timeoutMs: 1000 });
assert.equal(result.environment.id, SHARED_GPU_ENVIRONMENT_ID);
assert.equal(result.environment.target.device, 'gpu');
assert.equal(result.environment.isolation.enforced, false);
assert.equal(result.environment.policy.allowSharedHostGpu, true);
assert.equal(result.capabilities.pythonRuntime.cudaAvailable, false);
assert.equal(calls.length, 3);

const pythonOnly = await probeSharedGpuRuntime({
  run: async (command) => {
    if (command === 'nvidia-smi') return { stdout: 'RTX test, 1.2.3, 4096\n' };
    if (command === 'nvcc') throw Object.assign(new Error('nvcc absent'), { code: 'ENOENT' });
    return { stdout: JSON.stringify({ executable: 'python', framework: 'torch', frameworkVersion: 'cuda', cudaAvailable: true, deviceName: 'RTX test' }) };
  }, requireCudaToolkit: false, timeoutMs: 1000,
});
assert.equal(pythonOnly.capabilities.cudaToolkit, null);
assert.equal(pythonOnly.capabilities.cudaCompiler.available, false);
assert.equal(pythonOnly.capabilities.pythonRuntime.cudaAvailable, true);

await assert.rejects(
  () => probeSharedGpuRuntime({ run: async () => { throw new Error('missing'); } }),
  (error) => error.code === 'GPU_DEVICE_UNAVAILABLE',
);
await assert.rejects(() => probeSharedGpuRuntime({ run, timeoutMs: 0 }), (error) => error.code === 'GPU_PROBE_TIMEOUT_INVALID');
// A still-valid cache must not bypass an explicit refresh. Concurrent
// admission reads join the refresh, including its failure, with no fallback.
let probeCalls = 0;
let query;
const resolver = createSharedGpuEnvironmentResolver({ probe: async () => {
  probeCalls++;
  if (probeCalls === 1) return result;
  return new Promise((resolve, reject) => { query = { resolve, reject }; });
} });
const environmentId = SHARED_GPU_ENVIRONMENT_ID;
await resolver.resolve(environmentId);
await resolver.resolve(environmentId);
assert.equal(probeCalls, 1, 'ordinary reads reuse the unexpired cache');
const refreshing = resolver.resolve(environmentId, { refresh: true });
const concurrent = resolver.resolve(environmentId);
await Promise.resolve();
assert.equal(probeCalls, 2, 'explicit refresh probes even an unexpired cache');
query.resolve(pythonOnly);
const refreshed = await Promise.all([refreshing, concurrent]);
assert.deepEqual(refreshed, [pythonOnly.environment, pythonOnly.environment]);
refreshed[0].id = 'caller mutation';
assert.equal((await resolver.resolve(environmentId)).id, environmentId);
const failedRefresh = resolver.resolve(environmentId, { refresh: true });
const failedReader = resolver.resolve(environmentId);
const rejection = Promise.all([
  assert.rejects(failedRefresh, /probe unavailable/),
  assert.rejects(failedReader, /probe unavailable/),
]);
await Promise.resolve();
query.reject(Error('probe unavailable'));
await rejection;
const recovering = resolver.resolve(environmentId);
await Promise.resolve();
assert.equal(probeCalls, 4, 'failed refresh invalidates the older cached value');
query.resolve(result);
await recovering;

// Caller deadlines/signals apply to warm cache reads and the actual probe port.
const cancelled = new AbortController(); cancelled.abort();
await assert.rejects(() => resolver.resolve(environmentId, { signal: cancelled.signal }), { code: 'PACKAGE_PREPARE_CANCELLED' });
await assert.rejects(() => resolver.resolve(environmentId, { deadline: new Date(Date.now() - 1).toISOString() }), { code: 'PACKAGE_PREPARE_TIMEOUT' });
await assert.rejects(() => resolver.resolve(environmentId, { deadline: 'invalid' }), { code: 'PACKAGE_PREPARE_TIMEOUT' });
assert.equal(probeCalls, 4, 'cancelled/expired/invalid cache reads cannot start probes');
for (const mode of ['abort', 'deadline', 'clear', 'failure']) {
  let calls = 0, pendingResolve, pendingReject, options;
  const controller = new AbortController();
  const originalNow = Date.now; let now = originalNow();
  Date.now = () => now;
  try {
    const bounded = createSharedGpuEnvironmentResolver({ probeOptions: { timeoutMs: 7000 }, probe: async supplied => {
      options = supplied; calls++;
      if (calls === 1 || calls === 3) return result;
      return new Promise((resolve, reject) => { pendingResolve = resolve; pendingReject = reject; });
    } });
    await bounded.resolve(environmentId);
    const deadline = new Date(now + 1000).toISOString();
    const work = bounded.resolve(environmentId, { refresh: true, signal: controller.signal, deadline });
    await Promise.resolve();
    assert.equal(options.signal, controller.signal);
    assert.equal(options.deadline, deadline);
    assert.ok(options.timeoutMs > 0 && options.timeoutMs <= 1000 && options.timeoutMs <= 7000);
    const expectedCode = mode === 'abort' ? 'PACKAGE_PREPARE_CANCELLED' : mode === 'deadline' ? 'PACKAGE_PREPARE_TIMEOUT' : mode === 'clear' ? 'PACKAGE_ENVIRONMENT_INVALID' : 'OFFLINE';
    const rejected = assert.rejects(work, { code: expectedCode });
    if (mode === 'abort') controller.abort();
    if (mode === 'deadline') now += 1000;
    if (mode === 'clear') bounded.clear();
    if (mode === 'failure') pendingReject(Object.assign(Error('offline'), { code: 'OFFLINE' }));
    else pendingResolve(pythonOnly);
    await rejected;
    assert.equal((await bounded.resolve(environmentId)).digest, result.environment.digest);
    assert.equal(calls, 3, 'late/failed/cleared probe result is never cached and cannot restore older cache');
  } finally { Date.now = originalNow; }
}

// Real probe composition with CPU command ports: cancellation must not be
// swallowed by the optional nvcc/Python capability fallbacks.
for (const mode of ['abort', 'deadline']) for (const targetStage of [1, 2, 3]) {
  let commands = 0;
  const controller = new AbortController();
  const originalNow = Date.now; let now = originalNow();
  Date.now = () => now;
  try {
    const deadline = new Date(now + 1000).toISOString();
    const probing = probeSharedGpuRuntime({ timeoutMs: 7000, signal: controller.signal, deadline, requireCudaToolkit: false,
      run: async (command, args, options) => {
        commands++;
        assert.equal(options.signal, controller.signal);
        assert.ok(options.timeout > 0 && options.timeout <= 1000 && options.timeout <= 7000);
        if (commands === targetStage) {
          if (mode === 'abort') controller.abort(); else now += 1000;
          if (targetStage === 2) throw Error('optional command failed after cancellation');
        }
        return run(command, args);
      } });
    await assert.rejects(probing, { code: mode === 'abort' ? 'GPU_PROBE_CANCELLED' : 'GPU_PROBE_TIMEOUT' });
    assert.equal(commands, targetStage, 'no later child is launched after the caller clock or signal expires');
  } finally { Date.now = originalNow; }
}
for (const options of [{ signal: cancelled.signal }, { deadline: new Date(Date.now() - 1).toISOString() }]) {
  let starts = 0;
  await assert.rejects(() => probeSharedGpuRuntime({ ...options, run: async () => { starts++; return result; } }),
    { code: options.signal ? 'GPU_PROBE_CANCELLED' : 'GPU_PROBE_TIMEOUT' });
  assert.equal(starts, 0);
}
// CPU supervisor/metadata ports exercise the real weak-qualification contract.
const qualifiedInputs = { python: { path: '/cpu/python', sha256: 'sha256:' + 'a'.repeat(64) }, pythonVersion: '3.12.0',
  packages: { torch: { version: 'cuda' }, triton: { version: '3.2.0' } }, compiler: { path: '/cpu/gcc' },
  runnerPath: '/cpu/repository/tools/local-shared-gpu-runner.py', runnerDigest: 'sha256:' + 'b'.repeat(64) };
const releasedFixture = { confirmed: true, evidenceRef: '/cpu/original-exit.json', receiptDigest: 'sha256:' + 'c'.repeat(64) };
const qualificationFixture = async (mutate = () => {}) => {
  let original;
  return qualifySharedGpuImplementation({ implementationLanguage: 'triton', inputs: qualifiedInputs, baseProbe: pythonOnly,
    rootDir: '/cpu/repository', python: '/cpu/python', environment: {},
    execute: async request => {
      assert.deepEqual(request.command, { executable: '/cpu/python', argv: ['-I', '-B', qualifiedInputs.runnerPath, '--qualify-triton'] });
      assert.equal(request.packageDigest, undefined, 'qualification never invents a package identity');
      const binding = Object.fromEntries(['executionKind', 'qualificationId', 'qualificationInputDigest', 'environmentId', 'implementationLanguage'].map(key => [key, request[key]]));
      const report = { schemaVersion: 'operator-studio.shared-gpu-implementation-qualification/v1', status: 'ready', binding,
        implementationLanguage: 'triton', probeOnly: true, publishable: false, deviceProbed: true, synchronized: true, outputChecked: true,
        pythonExecutable: '/cpu/python', compilerExecutable: '/cpu/gcc', versions: { python: '3.12.0', torch: 'cuda', triton: '3.2.0' },
        device: { name: 'RTX test', driver: '1.2.3' }, loads: [{ loadId: 'load-1', function: '41', binarySha256: 'sha256:' + 'd'.repeat(64), binaryBytes: 8 }],
        launches: [{ loadId: 'load-1', function: '41', entered: true, exited: true }] };
      const executed = { ...binding, status: 'completed', qualification: report, resourceRelease: structuredClone(releasedFixture) };
      original = { ...binding, status: 'completed', resourceRelease: structuredClone(releasedFixture) };
      mutate(executed, original);
      return executed;
    }, inspect: async () => original });
};
const qualified = await qualificationFixture();
assert.equal(qualified.probeOnly, true); assert.equal(qualified.publishable, false);
for (const key of ['benchmark', 'verdict', 'gate', 'correctness', 'speedup']) assert.equal(Object.hasOwn(qualified, key), false);
for (const mutate of [
  execution => { execution.status = 'failed'; },
  execution => { execution.qualification.loads = []; },
  execution => { execution.qualification.launches = []; },
  execution => { execution.qualification.launches[0].exited = false; },
  execution => { execution.qualification.outputChecked = false; },
  execution => { execution.qualification.versions.triton = 'other'; },
  execution => { execution.qualification.pythonExecutable = '/other/python'; },
  execution => { execution.qualification.device.driver = 'other'; },
  execution => { execution.resourceRelease.confirmed = false; },
  (execution, original) => { delete execution.resourceRelease.evidenceRef; delete original.resourceRelease.evidenceRef; },
  (execution, original) => { delete execution.resourceRelease.receiptDigest; delete original.resourceRelease.receiptDigest; },
  (_execution, original) => { original.resourceRelease.receiptDigest = 'sha256:' + 'f'.repeat(64); },
  (_execution, original) => { original.qualificationInputDigest = 'sha256:' + 'f'.repeat(64); },
  execution => { execution.qualification.benchmark = []; },
]) await assert.rejects(() => qualificationFixture(mutate), { code: 'GPU_IMPLEMENTATION_UNQUALIFIED' });
for (const mutate of [
  (_execution, original) => { original.resourceRelease.confirmed = false; },
  (_execution, original) => { original.resourceRelease.receiptDigest = 'sha256:' + 'f'.repeat(64); },
]) await assert.rejects(() => qualificationFixture(mutate), error => error.code === 'GPU_IMPLEMENTATION_UNQUALIFIED'
  && error.resourceRelease.confirmed === false, 'unconfirmed or conflicting original release evidence cannot escape as confirmed');

// Requalification is fresh execution evidence, not a new environment identity.
const realNow = Date.now; let clock = realNow(), fingerprint = structuredClone(qualifiedInputs), qualifications = 0, probes = 0, busy = false;
Date.now = () => clock;
try {
  const languageResolver = createSharedGpuEnvironmentResolver({ cacheTtlMs: 30, probe: async () => { probes++; return structuredClone(pythonOnly); },
    beforeProbe: async () => { if (busy) throw Object.assign(Error('original shared queue busy'), { code: 'OPERATOR_TEST_QUEUE_BUSY' }); },
    readQualificationInputs: async () => structuredClone(fingerprint), qualifyImplementation: async options => {
      qualifications++;
      const proof = structuredClone(qualified);
      proof.binding.qualificationId = 'CPU-owned-' + qualifications;
      proof.qualificationInputDigest = options.inputs.runnerDigest === qualifiedInputs.runnerDigest ? qualified.qualificationInputDigest
        : (await import('../client-runtime/execution-package-contract.mjs')).contentDigest((await import('../client-runtime/execution-package-contract.mjs')).canonicalJson(options.inputs));
      proof.binding.qualificationInputDigest = proof.qualificationInputDigest;
      return proof;
    } });
  const py = await languageResolver.resolve(environmentId);
  assert.equal(py.implementationQualification, undefined);
  const first = await languageResolver.resolve(environmentId, { implementationLanguage: 'triton' });
  assert.equal(qualifications, 1, 'a warm PyTorch result cannot qualify Triton');
  const same = await languageResolver.resolve(environmentId, { implementationLanguage: 'triton' });
  assert.equal(same.digest, first.digest); assert.equal(qualifications, 1);
  clock += 31;
  const renewed = await languageResolver.resolve(environmentId, { implementationLanguage: 'triton' });
  assert.equal(qualifications, 2); assert.equal(renewed.digest, first.digest);
  assert.notEqual(renewed.implementationQualification.binding.qualificationId, first.implementationQualification.binding.qualificationId);
  fingerprint.runnerDigest = 'sha256:' + 'e'.repeat(64);
  const changed = await languageResolver.resolve(environmentId, { implementationLanguage: 'triton' });
  assert.notEqual(changed.digest, first.digest, 'changed fixed probe source invalidates the locked package environment');
  busy = true; clock += 31; const before = probes;
  await assert.rejects(() => languageResolver.resolve(environmentId, { implementationLanguage: 'triton' }), { code: 'OPERATOR_TEST_QUEUE_BUSY' });
  assert.equal(probes, before, 'an occupied shared queue prevents any fresh device probe');
  await assert.rejects(() => languageResolver.resolve(environmentId, { implementationLanguage: 'python' }), { code: 'PACKAGE_LANGUAGE_UNSUPPORTED' });
} finally { Date.now = realNow; }
console.log('[shared-gpu-runtime] probe, policy, parser, refresh, cancellation, deadlines and exact released language qualification passed (CPU ports only)');
