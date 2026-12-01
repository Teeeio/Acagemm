import { assertDeploymentGuard } from './deployment-boundary.mjs';
import { canonicalJson } from '../execution-package-contract.mjs';
import { createOperatorTestTool } from '../operator-test-tool.mjs';
import { ASCEND, PROTOCOL, RPC_PATH, MAX_BYTES, assertIdentities, fail, object, identity, methodSpec, jsonBytes } from './protocol.mjs';

// No listener, model, workflow, queue, background tick or device probe at construction.
export const createAscend910bWorker = ({ workerId, controllerId, packages, backend, environments, deploymentGuard } = {}) => {
  assertIdentities({ workerId, controllerId });
  assertDeploymentGuard(deploymentGuard);
  if (deploymentGuard.config.workerId !== workerId || deploymentGuard.config.controllerId !== controllerId) throw fail('ASCEND_DEPLOYMENT_OWNER_MISMATCH', 'Worker identities must match the pinned deployment.');
  for (const method of ['assemble', 'prepare', 'validate', 'verifyAdmission', 'reconcilePreparation', 'readBlob']) {
    if (typeof packages?.[method] !== 'function') throw new TypeError('Worker requires package store port: ' + method);
  }
  if (typeof environments?.resolve !== 'function' || typeof backend?.advance !== 'function') throw new TypeError('Worker requires qualification and explicit backend advance ports.');
  const tool = createOperatorTestTool({ backend, packages, requestTimeoutMs: 30000 });
  const capabilities = async () => {
    const value = await tool.capabilities();
    if (value.backendId !== ASCEND.id || canonicalJson(value.targets) !== canonicalJson([ASCEND.target])
      || canonicalJson(value.adapters) !== canonicalJson([ASCEND.adapter])) throw fail('ASCEND_REMOTE_BACKEND_MISMATCH', 'Worker must use the dedicated Ascend910B backend and adapter.');
    return value;
  };
  const methods = {
    capabilities,
    describe: async () => {
      const checked = await deploymentGuard.assert({ allowExpired:true, purpose:'describe' });
      return { protocol: PROTOCOL, workerId, controllerId, capabilities: await capabilities(),
        isolation:checked.isolation, ...(checked.fixedBaselineBoundary ? {fixedBaselineBoundary:checked.fixedBaselineBoundary} : {}),
        packageAdapter:ASCEND.adapter,packagePort:ASCEND.packagePort,qualificationRequired:true,publishable:false };
    },
    qualify: options => environments.resolve(ASCEND.packagePort.environmentId, { refresh: options?.refresh === true }),
    assemble: input => {
      if (!object(input) || input.environmentId !== ASCEND.packagePort.environmentId || canonicalJson(input.adapter) !== canonicalJson(ASCEND.adapter)
        || input.language !== ASCEND.packagePort.language) throw fail('ASCEND_REMOTE_PACKAGE_TARGET_MISMATCH', 'Package must use the dedicated Ascend910B port.');
      return packages.assemble(input);
    },
    prepare: (digest, options) => packages.prepare(digest, options),
    validate: digest => packages.validate(digest),
    verifyAdmission: request => packages.verifyAdmission(request),
    reconcilePreparation: digest => packages.reconcilePreparation(digest),
    readBlob: async digest => ({ base64: (await packages.readBlob(digest)).toString('base64') }),
    submit: async request => { await capabilities(); return tool.submit(request); },
    get: id => tool.get(id), advance: id => tool.advance(id), cancel: (id, options) => tool.cancel(id, options),
    findByRequestId: (requestId, missionId, expectedPayload) => tool.findByRequestId(requestId, missionId, expectedPayload),
  };
  const admit = async envelope => {
    if (!object(envelope) || envelope.protocol !== PROTOCOL || envelope.workerId !== workerId || envelope.controllerId !== controllerId
      || !identity(envelope.callId)) throw fail('ASCEND_REMOTE_IDENTITY_MISMATCH', 'Wrong protocol, worker or owning Runtime identity.');
    const spec = methodSpec(envelope.method);
    if (!spec || !Array.isArray(envelope.args) || envelope.args.length !== spec.arity) throw fail('ASCEND_REMOTE_OPERATION_INVALID', 'Unknown operation or argument count.', {}, 400);
    const recovery = ['describe', 'capabilities', 'get', 'findByRequestId', 'cancel', 'readBlob', 'reconcilePreparation'].includes(envelope.method);
    await deploymentGuard.assert({ execution: !recovery, allowExpired: recovery, purpose: envelope.method === 'qualify' ? 'qualification' : envelope.method === 'assemble' ? 'package-ingestion' : 'candidate' });
  };
  return Object.freeze({
    admit,
    async dispatch(envelope) {
      await admit(envelope);
      const result = await methods[envelope.method](...envelope.args);
      return { protocol: PROTOCOL, workerId, controllerId, callId: envelope.callId, method: envelope.method, ok: true, result: result ?? null };
    },
  });
};

// Mount only on serve.mjs's private Unix socket, never a public HTTP listener.
// Identities prevent cross-wiring; SSH and filesystem permissions own authentication.
export const createAscend910bWorkerHandler = ({ worker, maxBytes = MAX_BYTES } = {}) => {
  if (typeof worker?.dispatch !== 'function' || !Number.isSafeInteger(maxBytes) || maxBytes < 1024 || maxBytes > MAX_BYTES) throw new TypeError('Invalid worker handler configuration.');
  return async (request, response) => {
    let envelope;
    const replyIdentity = () => ({ protocol: PROTOCOL, workerId: envelope?.workerId, controllerId: envelope?.controllerId, callId: envelope?.callId, method: envelope?.method });
    const send = (status, value) => {
      if (response.destroyed) return;
      let body = jsonBytes(value);
      if (body.length > maxBytes) { status = 413; body = jsonBytes({ ...replyIdentity(), ok: false, error: { code: 'ASCEND_REMOTE_RESPONSE_TOO_LARGE', message: 'Worker result exceeds the transport byte limit.' } }); }
      response.writeHead(status, { 'content-type': 'application/json', 'content-length': body.length, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff' });
      response.end(body);
    };
    try {
      if (request.method !== 'POST' || request.url !== RPC_PATH || request.headers.origin || request.headers['sec-fetch-site']
        || request.headers['x-acagemm-worker-protocol'] !== PROTOCOL || request.headers['content-type']?.split(';')[0].trim() !== 'application/json') {
        throw fail('ASCEND_REMOTE_HTTP_REJECTED', 'Only the pinned JSON worker protocol is accepted; browser requests are refused.', {}, 400);
      }
      const chunks = [];
      let size = 0;
      for await (const chunk of request) {
        size += chunk.length;
        if (size > maxBytes) throw fail('ASCEND_REMOTE_REQUEST_TOO_LARGE', 'Request exceeds the byte limit.', {}, 413);
        chunks.push(chunk);
      }
      try { envelope = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw fail('ASCEND_REMOTE_ENVELOPE_INVALID', 'Malformed worker request JSON.', {}, 400); }
      send(200, await worker.dispatch(envelope));
    } catch (error) {
      const details = object(error.details) && jsonBytes(error.details).length <= 32768 ? error.details : {};
      send(Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 ? error.status : 500, {
        ...replyIdentity(), ok: false, error: { code: String(error.code || 'ASCEND_REMOTE_WORKER_FAILED').slice(0, 128), message: String(error.message || 'Worker request failed.').slice(0, 2048), details },
      });
    }
  };
};
