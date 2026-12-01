// Shared adapter timing policy. It does not grant target readiness or renew clocks.
export const DEFAULT_ACCELERATOR_PROBE_TIMEOUT_MS = 30000;
export const MAX_ACCELERATOR_PROBE_TIMEOUT_MS = 120000;
const fail = (code, message, details = {}) => Object.assign(new Error(message), { code, status: 503, retryable: false, details });
export const acceleratorProbeTimeoutMs = ({ environment = process.env, timeoutMs } = {}) => {
  const raw = timeoutMs ?? environment.OPERATOR_ACCELERATOR_PROBE_TIMEOUT_MS ?? DEFAULT_ACCELERATOR_PROBE_TIMEOUT_MS;
  const value = typeof raw === 'number' ? raw : typeof raw === 'string' && raw.trim() ? Number(raw) : NaN;
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_ACCELERATOR_PROBE_TIMEOUT_MS)
    throw fail('ACCELERATOR_PROBE_LIMIT_INVALID', 'Accelerator probe timeout must be an integer between 1 and 120000 ms.');
  return value;
};
export const boundedAcceleratorProbeTimeoutMs = ({ environment, timeoutMs, deadline, signal, nowMs = Date.now() } = {}) => {
  const configured = acceleratorProbeTimeoutMs({ environment, timeoutMs });
  if (signal?.aborted) throw fail('ACCELERATOR_PROBE_CANCELLED', 'Accelerator probe was cancelled before qualification.');
  if (deadline == null) return configured;
  const remaining = Date.parse(deadline) - nowMs;
  if (!Number.isFinite(remaining)) throw fail('ACCELERATOR_PROBE_DEADLINE_INVALID', 'Accelerator probe requires a valid original deadline.');
  if (remaining < 1) throw fail('ACCELERATOR_PROBE_TIMEOUT', 'The original accelerator inspection or Mission deadline expired.');
  return Math.min(configured, Math.floor(remaining));
};
export const acceleratorProbeFailureDetails = (error, { timeoutMs, startedAtMs, signal, nowMs = Date.now() } = {}) => {
  const elapsedMs = Math.max(0, nowMs - startedAtMs);
  return { exitCode: error.code ?? null, killed: error.killed === true, signal: error.signal || null,
    timedOut: error.code === 'ETIMEDOUT' || (error.killed === true && !signal?.aborted && elapsedMs >= timeoutMs),
    cancelled: signal?.aborted === true || error.code === 'ABORT_ERR', timeoutMs, elapsedMs,
    transportMessage: String(error.message || '').slice(0, 2000), stderr: String(error.stderr || '').slice(0, 2000) };
};
