import { contentDigest } from '../execution-package-contract.mjs';
import { ASCEND, object, fail } from './protocol.mjs';
export const createRemotePorts = invoke => {
  const packages = Object.freeze({
    assemble: (input, options) => invoke('assemble', [input], options),
    prepare: (digest, options = {}) => invoke('prepare', [digest, { timeoutMs: options.timeoutMs ?? 30000, deadline: options.deadline ?? null }], { ...options, timeoutMs: 120000 }),
    validate: (digest, options) => invoke('validate', [digest], options),
    verifyAdmission: (request, options) => invoke('verifyAdmission', [request], options),
    reconcilePreparation: (digest, options) => invoke('reconcilePreparation', [digest], options),
    readBlob: async (digest, options) => {
      const encoded = await invoke('readBlob', [digest], options);
      if (!object(encoded) || typeof encoded.base64 !== 'string') throw fail('ASCEND_REMOTE_BLOB_INVALID', 'Worker blob is not base64 encoded.');
      const bytes = Buffer.from(encoded.base64, 'base64');
      if (contentDigest(bytes) !== digest) throw fail('ASCEND_REMOTE_BLOB_INVALID', 'Worker blob content digest does not match.');
      return bytes;
    },
  });
  const serviceClient = Object.freeze({
    capabilities: options => invoke('capabilities', [], options),
    submit: (request, options) => invoke('submit', [request], options),
    get: (taskId, options) => invoke('get', [taskId], options),
    advance: (taskId, options) => invoke('advance', [taskId], options),
    cancel: (taskId, options = {}) => invoke('cancel', [taskId, { reason: options.reason, deadline: options.deadline }], options),
    findByRequestId: (requestId, missionId, expectedPayload = null, options) => invoke('findByRequestId', [requestId, missionId, expectedPayload], options),
  });
  return Object.freeze({ packages, serviceClient, packageAdapter: ASCEND.adapter, packagePort: ASCEND.packagePort,
    describe: options => invoke('describe', [], options),
    environmentResolver: Object.freeze({ resolve: (environmentId, options = {}) => {
      if (environmentId !== ASCEND.packagePort.environmentId) throw fail('PACKAGE_ENVIRONMENT_UNKNOWN', 'Remote worker only qualifies its exact Ascend910B environment.');
      return invoke('qualify', [{ refresh: options.refresh === true }], options);
    } }),
  });
};
