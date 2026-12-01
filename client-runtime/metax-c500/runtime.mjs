import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { canonicalJson } from '../execution-package-contract.mjs';
import { resolvePythonExecutable } from '../platform-runtime.mjs';
import { boundedAcceleratorProbeTimeoutMs, acceleratorProbeFailureDetails } from '../accelerator-probe-policy.mjs';

export const METAX_C500_ENVIRONMENT_ID = 'metax-c500';
export const METAX_C500_TARGET = Object.freeze({ platform: 'metax-maca', device: 'gpu' });
export const METAX_C500_RUNNER = fileURLToPath(new URL('../../tools/metax-c500/runner.py', import.meta.url));
export const METAX_C500_PACKAGE_ADAPTER = Object.freeze({ id: 'python-metax-c500', version: '1', languages: ['python'] });
export const METAX_C500_PACKAGE_PORT = Object.freeze({
  adapterId: METAX_C500_PACKAGE_ADAPTER.id, language: 'python',
  environmentId: METAX_C500_ENVIRONMENT_ID, candidateEntrypoint: 'run.py',
  acceptanceEntrypoint: 'oracle.py', checks: Object.freeze(['correctness', 'benchmark']),
});
export const isMetaxC500Timer = timer => timer?.validated === true && (timer.kind === 'maca-torch-event'
  || (timer.kind === 'maca-mcpti-kernel-mean-v1' && timer.reportedUnit === 'us'
    && timer.repeatsUnit === 'count' && timer.warmupUnit === 'count'
    && timer.statistic === 'arithmetic-mean' && timer.timeScope === 'kernel-duration-sum-per-invocation'));
const hash = (value) => 'sha256:' + createHash('sha256').update(canonicalJson(value)).digest('hex');
const fail = (code, message, details = {}) => Object.assign(new Error(message), { code, status: 422, retryable: false, details });
const exec = promisify(execFile);
const defaultRun = (command, args, options) => exec(command, args, { windowsHide: true, maxBuffer: 1024 * 1024, ...options });

// Pins come from the actual vendor image, never from a C550 whitelist or MUSA.
export const assertMetaxC500VersionPolicy = (policy) => {
  if (!policy || typeof policy !== 'object' || Array.isArray(policy)) throw fail('METAX_C500_VERSION_POLICY_REQUIRED', 'Pin actual C500 vendor-image versions before probing.');
  for (const key of ['python', 'torch', 'maca', 'driver']) {
    if (typeof policy[key] !== 'string' || !policy[key].trim()) throw fail('METAX_C500_VERSION_POLICY_REQUIRED', 'C500 policy requires python, torch, maca and driver.', { missing: key });
  }
  for (const [key, value] of Object.entries(policy)) {
    if (!['python', 'torch', 'maca', 'driver', 'triton', 'compiler'].includes(key) || typeof value !== 'string' || !value.trim()) throw fail('METAX_C500_VERSION_POLICY_INVALID', 'Unknown or empty pinned version.', { key });
  }
  return structuredClone(policy);
};

export const probeMetaxC500Runtime = async ({ run = defaultRun, python = resolvePythonExecutable(),
  versionPolicy, timeoutMs, signal, deadline, environment: probeEnvironment = process.env, mxSmi, compiler } = {}) => {
  const policy = assertMetaxC500VersionPolicy(versionPolicy);
  const selection = probeEnvironment.OPERATOR_METAX_C500_TIMER || '';
  if (!['', 'mcpti-kernel-mean-v1'].includes(selection)) throw fail('METAX_C500_TIMER_INVALID', 'Unsupported protected C500 timer selection.');
  const timerKind = selection ? 'maca-mcpti-kernel-mean-v1' : 'maca-torch-event';
  timeoutMs = boundedAcceleratorProbeTimeoutMs({ environment: probeEnvironment, timeoutMs, signal, deadline });
  const args = ['-I', '-B', METAX_C500_RUNNER, '--stage', 'probe', '--versions-json', JSON.stringify(policy)];
  if (mxSmi) args.push('--mx-smi', mxSmi);
  if (compiler) args.push('--compiler', compiler);
  let output;
  const startedAtMs = Date.now();
  try { output = await run(python, args, { timeout: timeoutMs, signal, env: probeEnvironment }); }
  catch (error) {
    let record;
    try { record = JSON.parse(String(error.stdout || '').trim()); } catch { /* retain transport failure */ }
    const diagnostics = acceleratorProbeFailureDetails(error, { timeoutMs, startedAtMs, signal });
    if (record?.error?.code) throw fail(record.error.code, record.error.message, { ...(record.error.details || {}), ...diagnostics });
    throw fail('METAX_C500_PROBE_FAILED', 'C500 probe returned no successful receipt.', diagnostics);
  }
  boundedAcceleratorProbeTimeoutMs({ timeoutMs, signal, deadline });
  let probe;
  try { probe = JSON.parse(String(output.stdout || '').trim()); }
  catch { throw fail('METAX_C500_PROBE_INVALID', 'C500 probe must return one JSON receipt.'); }
  if (probe?.status !== 'ready') throw fail(probe?.error?.code || 'METAX_C500_PROBE_INVALID', probe?.error?.message || 'C500 probe failed.', probe?.error?.details || {});
  const observed = probe.observed;
  if (observed?.vendor !== 'metax' || !/\bC500\b/i.test(observed.deviceName || '')
    || observed.timer?.kind !== timerKind || !isMetaxC500Timer(observed.timer)) throw fail('METAX_C500_PROBE_INVALID', 'Actual MetaX C500 and the selected validated timer interface required.');
  for (const [key, expected] of Object.entries(policy)) if (observed.versions?.[key] !== expected) throw fail('METAX_C500_VERSION_MISMATCH', 'Observed runtime differs from the pin.', { key, expected, actual: observed.versions?.[key] ?? null });
  const { rawMxSmi, ...identity } = observed;
  const isolation = { kind: 'shared-host-gpu', enforced: false };
  const boundaryPolicy = { allowSharedHostGpu: true, packageBoundary: 'adapter-enforced' };
  const environment = { id: METAX_C500_ENVIRONMENT_ID, target: METAX_C500_TARGET,
    digest: hash({ observed: identity, versionPolicy: policy, target: METAX_C500_TARGET, isolation, policy: boundaryPolicy }),
    isolation, policy: boundaryPolicy, observed: identity, versionPolicy: policy };
  return { environment, capabilities: { ...observed, target: METAX_C500_TARGET, publishable: false } };
};

export const createMetaxC500EnvironmentResolver = ({ probe = probeMetaxC500Runtime, probeOptions = {}, cacheTtlMs = 30000 } = {}) => {
  let cached = null, cachedAt = 0, inFlight = null;
  return Object.freeze({
    async resolve(id, { refresh = false, signal, deadline } = {}) {
      if (id !== METAX_C500_ENVIRONMENT_ID) throw fail('PACKAGE_ENVIRONMENT_UNKNOWN', 'This resolver only probes metax-c500.', { id });
      if (refresh) { cached = null; cachedAt = 0; }
      const timeoutMs = boundedAcceleratorProbeTimeoutMs({ environment: probeOptions.environment, timeoutMs: probeOptions.timeoutMs, signal, deadline });
      if (!inFlight && cached && Date.now() - cachedAt < cacheTtlMs) return structuredClone(cached);
      inFlight ||= Promise.resolve().then(() => probe({ ...probeOptions, signal, deadline, timeoutMs }));
      let result;
      try { result = await inFlight; } finally { inFlight = null; }
      boundedAcceleratorProbeTimeoutMs({ timeoutMs, signal, deadline });
      if (result?.environment?.id !== id || canonicalJson(result.environment.target) !== canonicalJson(METAX_C500_TARGET)
        || result.environment.observed?.vendor !== 'metax' || !/\bC500\b/i.test(result.environment.observed.deviceName || '')) throw fail('PACKAGE_ENVIRONMENT_INVALID', 'Resolver received another target.');
      cached = structuredClone(result.environment); cachedAt = Date.now();
      return structuredClone(cached);
    },
    clear() { cached = null; cachedAt = 0; },
  });
};
