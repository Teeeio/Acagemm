import { createMetaxC500PackageAdapter, probeMetaxC500Runtime } from './metax-c500/index.mjs';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { canonicalJson } from './execution-package-contract.mjs';
import { createSharedGpuPackageAdapter } from './local-shared-gpu-package-adapter.mjs';
import { findAcceleratorBackend } from './accelerator-backends.mjs';
import { resolvePythonExecutable } from './platform-runtime.mjs';
import { acceleratorProbeTimeoutMs, boundedAcceleratorProbeTimeoutMs, acceleratorProbeFailureDetails } from './accelerator-probe-policy.mjs';
const runDefault = promisify(execFile);
const targetNextAction = '目标设备初始化未通过；保留任务和候选，核对受控设备/驱动环境后显式重试。管理工具健康不代表可计算；驱动错误码不等同系统 errno。';
const fail = (code, message, details = {}) => Object.assign(new Error(message), { code, status: 503, retryable: false, details: { ...details, nextAction: targetNextAction } });
const digest = value => 'sha256:' + createHash('sha256').update(canonicalJson(value)).digest('hex');
const byteDigest = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
const versionPolicies = {
  'local-metax-c500': { setting: 'OPERATOR_METAX_C500_VERSIONS_JSON', required: ['python', 'torch', 'maca', 'driver'],
    optional: ['compiler', 'triton'], packages: ['torch'] },
  'local-ascend910b': { setting: 'OPERATOR_ASCEND910B_VERSIONS_JSON', required: ['python', 'torch', 'torch_npu', 'cann', 'driver'],
    optional: ['compiler', 'triton'], packages: ['torch', 'torch-npu'] },
  'local-musa': { setting: 'OPERATOR_MUSA_VERSIONS_JSON', required: ['python', 'torch', 'torch_musa', 'musa', 'driver'],
    optional: [], packages: ['torch', 'torch-musa'] },
};
const pins = (id, environment) => {
  const { setting, required, optional } = versionPolicies[id];
  let value;
  try { value = JSON.parse(environment[setting] || 'null'); } catch { throw fail('ACCELERATOR_VERSION_POLICY_INVALID', 'Target version pins must be a JSON object.'); }
  if (!value || typeof value !== 'object' || Array.isArray(value) || required.some(key => typeof value[key] !== 'string' || !value[key].trim())
    || Object.keys(value).some(key => !required.includes(key) && !optional.includes(key))) throw fail('ACCELERATOR_VERSION_POLICY_REQUIRED', 'Pin the actual target image versions before device qualification.', { backendId: id, required });
  return value;
};
export const probeAcceleratorRuntime = async ({ backendId, rootDir, python = resolvePythonExecutable({ rootDir }), probeDevice = false,
  environment = process.env, run = runDefault, timeoutMs, signal, deadline } = {}) => {
  const backend = findAcceleratorBackend(backendId);
  if (!backend) throw fail('ACCELERATOR_BACKEND_UNKNOWN', 'Unregistered accelerator backend.');
  const configuredTimeoutMs = acceleratorProbeTimeoutMs({ environment: probeDevice ? environment : {}, timeoutMs });
  timeoutMs = boundedAcceleratorProbeTimeoutMs({ timeoutMs: configuredTimeoutMs, signal, deadline });
  const runner = path.join(rootDir, ...backend.runner.split('/'));
  let args;
  if (!probeDevice) {
    // -I metadata inspection never imports torch or initializes an accelerator.
    const script = "import json,platform,importlib.metadata as m,shutil\np={}\nfor n in ('torch','torch-npu','torch-musa','triton','ninja','flash-attn','flashinfer-python','liger-kernel','nvidia-cutlass','nvidia-cutlass-dsl','triton-ascend'):\n try: p[n]=m.version(n)\n except m.PackageNotFoundError: p[n]=None\nprint(json.dumps({'status':'metadata_only','platform':platform.system(),'machine':platform.machine(),'pythonVersion':platform.python_version(),'packages':p,'tools':{n:shutil.which(n) for n in ('mx-smi','npu-smi','mthreads-gmi','c++','bisheng')},'deviceProbed':False,'liveHardware':False,'publishable':False}))";
    args = ['-I', '-B', '-c', script];
  } else {
    if (environment.OPERATOR_HARDWARE_DISABLED === '1') throw fail('ACCELERATOR_HARDWARE_DISABLED', 'Hardware is disabled; no device probe is started.');
    if (environment.OPERATOR_ALLOW_SHARED_ACCELERATOR !== '1') throw fail('EXECUTION_ISOLATION_UNAVAILABLE', 'The target requires explicit shared development execution policy or a registered host boundary.');
    const policy = pins(backendId, environment);
    args = backendId === 'local-metax-c500' ? ['-I', '-B', runner, '--stage', 'probe', '--versions-json', JSON.stringify(policy)]
      : ['-I', '-B', runner, '--preflight', '--probe-device'];
    if (backendId === 'local-metax-c500' && environment.OPERATOR_METAX_C500_COMPILER) args.push('--compiler', environment.OPERATOR_METAX_C500_COMPILER);
  }
  let result;
  const startedAtMs = Date.now();
  try { result = await run(python, args, { cwd: rootDir, env: environment, windowsHide: true, encoding: 'utf8', timeout: timeoutMs, signal, maxBuffer: 1024 * 1024 }); }
  catch (error) {
    // This child runs the pinned adapter's probe mode, before any candidate load.
    // Preserve its bounded diagnostics; stdout fields never classify task failures.
    let cause = null;
    const stdout = String(error.stdout || '');
    if (Buffer.byteLength(stdout) <= 32768) {
      try {
        const record = JSON.parse(stdout.trim());
        if (['blocked', 'failed'].includes(record.status) && record.error && typeof record.error.message === 'string') {
          cause = { code: String(record.error.code || 'ACCELERATOR_PROBE_FAILED').slice(0,128),
            message: record.error.message.slice(0,2000), phase: String(record.error.phase || 'probe').slice(0,64),
            role: String(record.error.role || 'backend').slice(0,64) };
        }
      } catch { /* invalid/oversized reports remain unavailable */ }
    }
    throw fail('ACCELERATOR_PROBE_FAILED', cause?.message || 'Target probe failed; no replacement device or cached environment is admitted.',
      { backendId, ...acceleratorProbeFailureDetails(error, { timeoutMs, startedAtMs, signal }), cause });
  }
  boundedAcceleratorProbeTimeoutMs({ timeoutMs: configuredTimeoutMs, signal, deadline });
  let report; try { report = JSON.parse(String(result.stdout || '').trim()); } catch { throw fail('ACCELERATOR_PROBE_INVALID', 'Target probe returned invalid JSON.'); }
  if (!probeDevice) {
    const required = versionPolicies[backendId].packages;
    const missingDependencies = required.filter(name => !report.packages?.[name]);
    return { ...report, backendId, status: report.platform !== 'Linux' || missingDependencies.length ? 'blocked' : 'metadata_only', missingDependencies, ready: false, deviceProbed: false, liveHardware: false, publishable: false };
  }
  const observed = backendId === 'local-metax-c500' ? report.observed : report.targetProbe;
  let valid, versions;
  if (backendId === 'local-metax-c500') {
    valid = report.status === 'ready' && observed?.vendor === 'metax' && /\bC500\b/i.test(observed.deviceName || '') && observed.timer?.validated === true;
    versions = observed?.versions;
  } else if (backendId === 'local-musa') {
    valid = report.status === 'ready' && report.ready === true && report.deviceProbed === true && report.liveHardware === true
      && report.publishable === false && observed?.vendor === backend.vendor && observed.deviceName === backend.hardware
      && Number.isSafeInteger(observed.deviceIndex) && observed.deviceIndex >= 0 && observed.timer === 'musa-event';
    versions = { python: observed?.pythonVersion, torch: observed?.torchVersion, torch_musa: observed?.torchMusaVersion,
      musa: observed?.musaVersion, driver: observed?.driverVersion };
  } else {
    valid = report.status === 'device_probed' && report.deviceProbed === true && report.liveHardware === true
      && /Ascend\s*910B/i.test(observed?.deviceName || '');
    versions = { python: report.pythonVersion, torch: observed?.torchVersion, torch_npu: observed?.torchNpuVersion,
      cann: observed?.versions?.cann, driver: observed?.driverVersion, compiler: observed?.versions?.compiler ?? null };
  }
  if (!valid) throw fail('ACCELERATOR_DEVICE_UNQUALIFIED', 'The exact target device/API was not observed.', { backendId, report });
  const policy = pins(backendId, environment);
  for (const [key, expected] of Object.entries(policy)) if (versions?.[key] !== expected) throw fail('ACCELERATOR_VERSION_MISMATCH', 'Observed target version differs from its configured pin.', { backendId, key, expected, actual: versions?.[key] ?? null });
  const capabilities = { backendId, target: backend.target, observed, versions, python, runnerDigest: byteDigest(await readFile(runner)),
    engineDigest: byteDigest(await readFile(path.join(rootDir, 'tools', 'local-c500-runner.py'))), publishable: false,
    isolation: { kind: 'shared-host-accelerator', enforced: false }, policy: { allowSharedHostAccelerator: true, packageBoundary: 'adapter-enforced', publishable: false } };
  if (backendId === 'local-metax-c500') {
    const qualified = await probeMetaxC500Runtime({ python, versionPolicy: policy, timeoutMs, signal, deadline, run: async () => result });
    return { backendId, status: 'device_qualified', ready: true, deviceProbed: true, liveHardware: true, publishable: false, ...qualified };
  }
  return { backendId, status: 'device_qualified', ready: true, deviceProbed: true, liveHardware: true, publishable: false, capabilities,
    environment: { id: backend.packagePort.environmentId, digest: digest(capabilities), target: backend.target, isolation: capabilities.isolation, policy: capabilities.policy } };
};
export const createAcceleratorEnvironmentResolver = ({ backendId, probeOptions = {}, probe = probeAcceleratorRuntime, cacheTtlMs = 30000, beforeProbe, fingerprintQualificationInputs } = {}) => {
  const backend = findAcceleratorBackend(backendId);
  if (!backend) throw new TypeError('Registered accelerator backend required.');
  if (beforeProbe !== undefined && typeof beforeProbe !== 'function') throw new TypeError('beforeProbe must be a trusted composition port.');
  if (fingerprintQualificationInputs !== undefined && typeof fingerprintQualificationInputs !== 'function') throw new TypeError('Qualification fingerprint must be a trusted CPU port.');
  let cached = null, cachedAt = 0, pending = null, generation = 0, qualificationFingerprint = null;
  const defaultQualificationInputs = async () => {
    if (backendId !== 'local-metax-c500' || !probeOptions.rootDir) return null;
    const root = path.resolve(probeOptions.rootDir), configuration = probeOptions.environment || process.env;
    const configured = () => ({ rootDir: root, backendId,
      python: probeOptions.python || resolvePythonExecutable({ rootDir: root }), versionPolicy: pins(backendId, configuration),
      compiler: configuration.OPERATOR_METAX_C500_COMPILER || null,
      allowSharedAccelerator: configuration.OPERATOR_ALLOW_SHARED_ACCELERATOR === '1', hardwareDisabled: configuration.OPERATOR_HARDWARE_DISABLED === '1' });
    const before = configured();
    const [runner, engine] = await Promise.all([readFile(path.join(root, ...backend.runner.split('/'))), readFile(path.join(root, 'tools', 'local-c500-runner.py'))]);
    // Configuration reads surround asynchronous source reads. No device is probed.
    if (canonicalJson(before) !== canonicalJson(configured())) return null;
    return { ...before, runnerDigest: byteDigest(runner), fixedEngineDigest: byteDigest(engine) };
  };
  const readQualificationFingerprint = async () => {
    try {
      const value = await (fingerprintQualificationInputs || defaultQualificationInputs)();
      return value == null ? null : digest(value);
    } catch { return null; } // unavailable host evidence disables observation reuse
  };
  const contexts = new WeakMap();
  const invalidate = () => { cached = null; cachedAt = 0; qualificationFingerprint = null; generation += 1; };
  const observationIdentity = observed => {
    if (!observed || typeof observed !== 'object' || Array.isArray(observed)) return null;
    const { rawMxSmi, ...identity } = observed;
    return identity;
  };
  return Object.freeze({
    // CPU identity only. An expired observation can constrain a new preparation,
    // but never satisfies resolve(), renews its TTL or authorizes target work.
    async readPreparationEnvironment(environmentId, { signal, deadline, forPreparation = false } = {}) {
      if (environmentId !== backend.packagePort.environmentId) throw fail('PACKAGE_ENVIRONMENT_UNKNOWN', 'This resolver never substitutes another target.', { environmentId, backendId });
      const timeoutMs = boundedAcceleratorProbeTimeoutMs({ environment: probeOptions.environment, timeoutMs: probeOptions.timeoutMs, signal, deadline });
      if (backendId !== 'local-metax-c500' || pending || !cached || !qualificationFingerprint) return null;
      const expectedGeneration = generation, expectedFingerprint = qualificationFingerprint;
      const currentFingerprint = await readQualificationFingerprint();
      boundedAcceleratorProbeTimeoutMs({ timeoutMs, signal, deadline });
      if (generation !== expectedGeneration || pending || !cached || qualificationFingerprint !== expectedFingerprint) return null;
      if (!currentFingerprint || currentFingerprint !== expectedFingerprint) { invalidate(); return null; }
      if (forPreparation === true) {
        // This is the same shared-resource guard used by a real probe. Keep its
        // error identity so known busy work is deferred before preparation intent.
        // It is only a read guard; the existing supervisor owns final admission.
        await beforeProbe?.({ backendId, environmentId, signal, deadline, timeoutMs });
        boundedAcceleratorProbeTimeoutMs({ timeoutMs, signal, deadline });
        const afterGuardFingerprint = await readQualificationFingerprint();
        boundedAcceleratorProbeTimeoutMs({ timeoutMs, signal, deadline });
        if (generation !== expectedGeneration || pending || !cached || qualificationFingerprint !== expectedFingerprint) return null;
        if (!afterGuardFingerprint || afterGuardFingerprint !== expectedFingerprint) { invalidate(); return null; }
      }
      return structuredClone(cached);
    },
    async resolve(environmentId, { refresh = false, signal, deadline } = {}) {
      if (environmentId !== backend.packagePort.environmentId) throw fail('PACKAGE_ENVIRONMENT_UNKNOWN', 'This resolver never substitutes another target.', { environmentId, backendId });
      const timeoutMs = boundedAcceleratorProbeTimeoutMs({ environment: probeOptions.environment, timeoutMs: probeOptions.timeoutMs, signal, deadline });
      if (!refresh && !pending && cached && Date.now() - cachedAt < cacheTtlMs) {
        const cacheGeneration = generation, expectedFingerprint = qualificationFingerprint;
        const currentFingerprint = expectedFingerprint ? await readQualificationFingerprint() : null;
        boundedAcceleratorProbeTimeoutMs({ timeoutMs, signal, deadline });
        // A source read can outlive its deadline, TTL, clear or concurrent refresh.
        // Backends without a trusted fingerprint retain their existing TTL contract.
        if (cacheGeneration === generation && !pending && cached) {
          if (expectedFingerprint && currentFingerprint !== expectedFingerprint) invalidate();
          else if (Date.now() - cachedAt < cacheTtlMs) return structuredClone(cached);
        }
      }
      if (!pending) {
        // A busy resource guard starts no probe and must not revoke another
        // owner's cached qualification or captured preparation observation.
        try { await beforeProbe?.({ backendId, environmentId, signal, deadline, timeoutMs }); }
        catch (error) { if (error.code !== 'OPERATOR_TEST_QUEUE_BUSY') invalidate(); throw error; }
        boundedAcceleratorProbeTimeoutMs({ timeoutMs, signal, deadline });
      }
      // Another caller may have started the shared probe while the guard read
      // the queue. Refresh joins that probe instead of invalidating its owner.
      if (!pending) {
        invalidate();
        pending = { generation, promise: Promise.resolve().then(async () => {
          boundedAcceleratorProbeTimeoutMs({ timeoutMs, signal, deadline });
          const before = await readQualificationFingerprint();
          const result = await probe({ ...probeOptions, backendId, probeDevice: true, timeoutMs, signal, deadline });
          const after = await readQualificationFingerprint();
          return { result, qualificationFingerprint: before && before === after ? before : null };
        }) };
      }
      const current = pending;
      let result;
      try {
        const qualified = await current.promise;
        result = qualified.result;
        boundedAcceleratorProbeTimeoutMs({ timeoutMs, signal, deadline });
        if (current.generation !== generation || result?.ready !== true || result.deviceProbed !== true || result.publishable !== false
          || result.environment?.id !== backend.packagePort.environmentId || canonicalJson(result.environment.target) !== canonicalJson(backend.target)
          || (backendId !== 'local-metax-c500' && (result.environment.policy?.allowSharedHostAccelerator !== true || result.environment.policy?.publishable !== false)))
          throw fail('PACKAGE_ENVIRONMENT_UNVERIFIED', 'Only a fresh exact-device qualification may prepare development packages.');
        cached = structuredClone(result.environment); cachedAt = Date.now(); qualificationFingerprint = qualified.qualificationFingerprint; return structuredClone(cached);
      } catch (error) { invalidate(); throw error; }
      finally { if (pending === current) pending = null; }
    },
    // An in-memory token never reaches a runner, artifact or request payload.
    capturePreparationObservationContext(binding) {
      if (backendId !== 'local-metax-c500' || pending || !cached || !qualificationFingerprint || cached.digest !== binding?.environmentDigest
        || typeof binding.preparationId !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(binding.packageDigest || '')
        || !Number.isFinite(Date.parse(binding.deadline)) || Date.parse(binding.deadline) <= Date.now()) return null;
      const token = Object.freeze(Object.create(null));
      contexts.set(token, { generation, binding: structuredClone(binding), environment: structuredClone(cached), qualificationFingerprint });
      return token;
    },
    // Receives only the adapter's reverified, content-bound supervisor witness.
    // Acceptance refreshes observation cache; it grants no package admission.
    async acceptPreparedObservation(token, witness) {
      const context = token && contexts.get(token);
      if (token) contexts.delete(token);
      if (!context || context.generation !== generation || pending || !cached
        || cached.digest !== context.environment.digest || witness?.format !== 'operator-preparation-observation/v1') return false;
      const bound = context.binding, frame = witness.frame, owner = witness.supervisor;
      if (!frame || !owner || frame.format !== witness.format
        || Object.entries(bound).some(([key, value]) => frame[key] !== value || owner[key] !== value)
        || witness.resourceRelease?.confirmed !== true || typeof witness.resourceRelease.evidenceRef !== 'string'
        || !/^sha256:[a-f0-9]{64}$/.test(witness.resourceRelease.receiptDigest || '')
        || typeof owner.ownerId !== 'string' || !owner.ownerId || ![owner.pid, owner.supervisorPid].every(v => Number.isInteger(v) && v > 0)) return false;
      const claimedAt = Date.parse(owner.claimedAt), spawnedAt = Date.parse(owner.spawnedAt), observedAt = Date.parse(frame.observedAt), completedAt = Date.parse(owner.completedAt);
      const deadlineAt = Date.parse(bound.deadline), nowMs = Date.now();
      if (![claimedAt, spawnedAt, observedAt, completedAt, deadlineAt].every(Number.isFinite)
        || claimedAt > spawnedAt || spawnedAt > observedAt || observedAt > completedAt || completedAt > deadlineAt
        || observedAt > nowMs || nowMs - observedAt >= cacheTtlMs || nowMs >= deadlineAt
        || canonicalJson(observationIdentity(frame.targetProbe)) !== canonicalJson(context.environment.observed)) return false;
      const currentFingerprint = await readQualificationFingerprint();
      if (context.generation !== generation || pending || !cached || cached.digest !== context.environment.digest) return false;
      if (!currentFingerprint || currentFingerprint !== context.qualificationFingerprint || qualificationFingerprint !== context.qualificationFingerprint) {
        invalidate(); return false;
      }
      // Source/configuration reads also consume the original clock and TTL.
      const acceptedAt = Date.now();
      if (acceptedAt >= deadlineAt || acceptedAt - observedAt >= cacheTtlMs) return false;
      cached = structuredClone(context.environment); cachedAt = observedAt; return true;
    },
    async inspectFailure() {
      try { await this.resolve(backend.packagePort.environmentId, { refresh: true }); return null; }
      catch (error) {
        if (error.code === 'OPERATOR_TEST_QUEUE_BUSY') return null;
        return { code: error.code || 'ACCELERATOR_PROBE_FAILED', message: error.message,
          phase: 'probe', role: 'backend', category: 'environment', retryable: false,
          infrastructureVerified: true, source: 'accelerator-environment-resolver', details: error.details || { nextAction: targetNextAction } };
      }
    },
    clear() { invalidate(); },
  });
};
// Reuse immutable staging, AST/local-import validation, content digests and
// released preparation receipts. C500 additionally requires supervised build/load.
export const createAcceleratorPackageAdapter = ({ backendId, rootDir, execFileImpl, prepareLoad, inspectPrepareLoad } = {}) => {
  const backend = findAcceleratorBackend(backendId);
  if (!backend) throw new TypeError('Registered accelerator backend required.');
  if (backendId === 'local-metax-c500') return createMetaxC500PackageAdapter({ rootDir, execFileImpl, prepareLoad, inspectPrepareLoad });
  const shared = createSharedGpuPackageAdapter({ rootDir, ...(execFileImpl ? { execFileImpl } : {}) });
  return Object.freeze({ ...shared, ...backend.adapter });
};
