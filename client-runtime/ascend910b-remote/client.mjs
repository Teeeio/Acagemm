import { createRemotePorts } from './ports.mjs';
import { randomUUID } from 'node:crypto';
import { contentDigest } from '../execution-package-contract.mjs';
import { ASCEND, PROTOCOL, RPC_PATH, MAX_BYTES, assertIdentities, fail, object, methodSpec, jsonBytes } from './protocol.mjs';

// No default endpoint, network discovery, reconnect/replay or import-time effects.
// An independently authorized SSH tunnel must already exist.
export const createAscend910bRemoteClient = ({ baseUrl, workerId, controllerId, fetchImpl = globalThis.fetch,
  timeoutMs = 30000, maxBytes = MAX_BYTES } = {}) => {
  assertIdentities({ workerId, controllerId });
  const url = new URL(baseUrl);
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname) || !url.port
    || url.username || url.password || url.pathname !== '/' || url.search || url.hash) {
    throw new TypeError('Worker URL must be an explicit numeric loopback HTTP port for an approved SSH tunnel.');
  }
  if (typeof fetchImpl !== 'function' || !Number.isSafeInteger(maxBytes) || maxBytes < 1024 || maxBytes > MAX_BYTES) throw new TypeError('Invalid worker transport limits.');
  const duration = value => {
    if (!Number.isFinite(value) || value <= 0 || value > 120000) throw new TypeError('Worker I/O timeout must be positive and at most 120 seconds.');
    return value;
  };
  duration(timeoutMs);
  const invoke = async (method, args, options = {}) => {
    const spec = methodSpec(method), limit = duration(options.timeoutMs ?? timeoutMs), callId = randomUUID();
    const body = jsonBytes({ protocol: PROTOCOL, workerId, controllerId, callId, method, args });
    if (body.length > maxBytes) throw fail('ASCEND_REMOTE_REQUEST_TOO_LARGE', 'Package/RPC exceeds the transport byte limit.', { maxBytes }, 413);
    const aborter = new AbortController();
    let attempted = false, timer, reader;
    const aborted = () => fail('ASCEND_REMOTE_ABORTED', 'Worker I/O was interrupted; it does not prove remote resource release.');
    const timeout = () => fail('ASCEND_REMOTE_TIMEOUT', 'Worker I/O deadline expired; reconcile the original request or task before further execution.');
    const cancelled = () => aborter.abort(aborted());
    const started = performance.now();
    try {
      if (options.signal?.aborted) throw aborted();
      options.signal?.addEventListener('abort', cancelled, { once: true });
      const abortPromise = new Promise((_, reject) => aborter.signal.addEventListener('abort', () => reject(aborter.signal.reason), { once: true }));
      timer = setTimeout(() => aborter.abort(timeout()), limit);
      const exchange = async () => {
        attempted = true;
        const response = await fetchImpl(new URL(RPC_PATH, url), {
          method: 'POST', redirect: 'error', credentials: 'omit', cache: 'no-store', signal: aborter.signal,
          headers: { 'content-type': 'application/json', accept: 'application/json', 'x-acagemm-worker-protocol': PROTOCOL }, body,
        });
        if (aborter.signal.aborted) { response.body?.cancel().catch(() => {}); throw aborter.signal.reason; }
        if (!response.headers?.get('content-type')?.toLowerCase().startsWith('application/json') || !response.body?.getReader) {
          response.body?.cancel().catch(() => {});
          throw fail('ASCEND_REMOTE_ENVELOPE_INVALID', 'Worker must return a bounded JSON byte stream.');
        }
        reader = response.body.getReader();
        const chunks = [];
        let size = 0;
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          size += chunk.value.byteLength;
          if (size > maxBytes) throw fail('ASCEND_REMOTE_RESPONSE_TOO_LARGE', 'Worker response exceeds the byte limit.', { maxBytes });
          chunks.push(Buffer.from(chunk.value));
        }
        let value;
        try { value = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw fail('ASCEND_REMOTE_ENVELOPE_INVALID', 'Worker returned malformed JSON.'); }
        if (!object(value) || value.protocol !== PROTOCOL || value.workerId !== workerId || value.controllerId !== controllerId
          || value.callId !== callId || value.method !== method || typeof value.ok !== 'boolean') throw fail('ASCEND_REMOTE_IDENTITY_MISMATCH', 'Worker response does not match the pinned channel and request.');
        if (!value.ok) {
          if (!object(value.error) || typeof value.error.code !== 'string' || typeof value.error.message !== 'string') throw fail('ASCEND_REMOTE_ENVELOPE_INVALID', 'Worker error envelope is invalid.');
          throw fail(value.error.code, value.error.message, object(value.error.details) ? value.error.details : {}, response.status);
        }
        if (!response.ok || !Object.hasOwn(value, 'result')) throw fail('ASCEND_REMOTE_ENVELOPE_INVALID', 'Worker HTTP status and result disagree.');
        return value.result;
      };
      const result = await Promise.race([exchange(), abortPromise]);
      if (aborter.signal.aborted || performance.now() - started >= limit) throw timeout();
      return result;
    } catch (error) {
      const result = error?.code?.startsWith?.('ASCEND_') || error?.retryable === false ? error
        : fail('ASCEND_REMOTE_TRANSPORT_FAILED', 'Worker transport failed; reconcile original identities before retry.');
      result.retryable = false;
      result.effectUnknown = attempted && spec.effect;
      result.details = { ...result.details, method, workerId, effectUnknown: result.effectUnknown };
      throw result;
    } finally {
      clearTimeout(timer);
      options.signal?.removeEventListener('abort', cancelled);
      reader?.cancel().catch(() => {});
      if (!aborter.signal.aborted) aborter.abort(aborted());
    }
  };
  return createRemotePorts(invoke);
};
