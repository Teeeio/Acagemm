import { findAcceleratorBackend } from '../accelerator-backends.mjs';

export const PROTOCOL = 'operator-studio.ascend910b-worker/v1';
export const RPC_PATH = '/v1/ascend910b-worker';
export const MAX_BYTES = 16 * 1024 * 1024;
export const ASCEND = findAcceleratorBackend('local-ascend910b');
// Fixed port operations, never arbitrary property invocation or shell commands.
export const METHODS = Object.freeze({
  describe: { arity: 0, effect: false }, capabilities: { arity: 0, effect: false },
  qualify: { arity: 1, effect: true }, assemble: { arity: 1, effect: true },
  prepare: { arity: 2, effect: true }, validate: { arity: 1, effect: true },
  verifyAdmission: { arity: 1, effect: true }, reconcilePreparation: { arity: 1, effect: true },
  readBlob: { arity: 1, effect: false }, submit: { arity: 1, effect: true },
  get: { arity: 1, effect: false }, advance: { arity: 1, effect: true },
  cancel: { arity: 2, effect: true }, findByRequestId: { arity: 3, effect: false },
});
export const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
export const fail = (code, message, details = {}, status = 409) => Object.assign(new Error(message), { code, status, details, retryable: false });
export const identity = value => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.-]{0,127}$/.test(value);
export const methodSpec = name => Object.hasOwn(METHODS, name) ? METHODS[name] : null;
export const assertIdentities = ({ workerId, controllerId }) => {
  if (!identity(workerId) || !identity(controllerId)) throw new TypeError('Explicit workerId and owning Runtime controllerId required; identities are not credentials.');
};
export const jsonBytes = value => Buffer.from(JSON.stringify(value), 'utf8');
