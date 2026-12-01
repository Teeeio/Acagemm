import { randomUUID } from 'node:crypto';
import { PROTOCOL, MAX_BYTES, assertIdentities, methodSpec, identity, object, fail } from './protocol.mjs';
import { createRemotePorts } from './ports.mjs';
import { createFrameDecoder, encodeFrame, writeFrame, frameLimits } from './framing.mjs';
const limitTime = ms => {
  if (!Number.isFinite(ms) || ms <= 0 || ms > 120000) throw new TypeError('I/O timeout must be positive and <=120 seconds.');
  return ms;
};
const diagnostic = (stream, code) => {
  // Never echo peer bytes, packages, credentials, exception stacks or control sequences.
  stream?.write(JSON.stringify({ code: /^[A-Z0-9_]{1,128}$/.test(code || '') ? code : 'ASCEND_STDIO_FAILED' }) + '\n');
};
export const createAscend910bStdioClient = ({ workerId, controllerId, readable, writable, stderr,
  channel, close = () => {}, timeoutMs = 30000, maxBytes = MAX_BYTES } = {}) => {
  assertIdentities({ workerId, controllerId }); frameLimits(maxBytes); limitTime(timeoutMs);
  if (!readable?.on || !writable?.write) throw new TypeError('Explicit binary readable/writable pipes required.');
  let pending = null, dead = null, stderrBytes = 0;
  const stop = error => {
    if (dead) return;
    dead = error;
    const current = pending; pending = null;
    if (current) current.reject(error);
    try { close(); } catch {} // Closing an SSH channel does not cancel its remote task.
  };
  const decoder = createFrameDecoder({ maxBytes, onFrame: value => {
    if (!pending || !object(value) || value.protocol !== PROTOCOL || value.workerId !== workerId
      || value.controllerId !== controllerId || value.callId !== pending.callId || value.method !== pending.method
      || typeof value.ok !== 'boolean') throw fail('ASCEND_REMOTE_IDENTITY_MISMATCH', 'Unexpected/mismatched stdio response.');
    if (!value.ok && (!object(value.error) || typeof value.error.code !== 'string' || typeof value.error.message !== 'string'))
      throw fail('ASCEND_STDIO_FRAME_INVALID', 'Malformed error response.');
    if (value.ok && !Object.hasOwn(value, 'result')) throw fail('ASCEND_STDIO_FRAME_INVALID', 'Missing RPC result.');
    const current = pending; pending = null;
    if (value.ok) current.resolve(value.result);
    else current.reject(fail(value.error.code, value.error.message, object(value.error.details) ? value.error.details : {}));
  } });
  readable.on('data', bytes => { try { decoder.push(bytes); } catch (e) { stop(e); } });
  readable.on('close', () => stop(fail('ASCEND_STDIO_CLOSED', 'Input channel closed.')));
  readable.on('end', () => { try { decoder.end(); stop(fail('ASCEND_STDIO_CLOSED', 'Channel ended; reconcile original request/task.')); } catch (e) { stop(e); } });
  for (const stream of [readable, writable, stderr]) stream?.on('error', () => stop(fail('ASCEND_STDIO_IO_FAILED', 'Worker pipe failed.')));
  stderr?.on('data', bytes => { stderrBytes += bytes.length; if (stderrBytes > 65536) stop(fail('ASCEND_STDIO_STDERR_LIMIT', 'Channel diagnostics exceeded 64 KiB.')); });
  channel?.on('error', () => stop(fail('ASCEND_STDIO_IO_FAILED', 'Channel launch failed.')));
  channel?.on('close', () => stop(fail('ASCEND_STDIO_CLOSED', 'Process exit, including zero, is not an RPC result or release proof.')));
  const invoke = async (method, args, options = {}) => {
    const spec = methodSpec(method), ms = limitTime(options.timeoutMs ?? timeoutMs);
    if (!spec || args.length !== spec.arity) throw fail('ASCEND_REMOTE_OPERATION_INVALID', 'Invalid RPC.');
    if (dead) throw dead;
    if (pending) throw fail('ASCEND_STDIO_BUSY', 'Only one outstanding RPC per channel; use the existing queue.');
    if (options.signal?.aborted) throw fail('ASCEND_REMOTE_ABORTED', 'RPC aborted before sending.');
    const callId = randomUUID(), frame = encodeFrame({ protocol: PROTOCOL, workerId, controllerId, callId, method, args }, maxBytes);
    let timer, sent = false;
    const abort = () => stop(fail('ASCEND_REMOTE_ABORTED', 'Interrupted channel; remote outcome may be unknown.'));
    try {
      return await new Promise((resolve, reject) => {
        pending = { resolve, reject, method, callId };
        options.signal?.addEventListener('abort', abort, { once: true });
        timer = setTimeout(() => stop(fail('ASCEND_REMOTE_TIMEOUT', 'RPC deadline elapsed; reconcile before further effects.')), ms);
        sent = true;
        writable.write(frame, error => { if (error) stop(fail('ASCEND_STDIO_IO_FAILED', 'Request write failed.')); });
      });
    } catch (error) {
      const result = fail(error.code || 'ASCEND_STDIO_IO_FAILED', error.message || 'Stdio RPC failed.', {
        ...error.details, method, workerId, effectUnknown: sent && spec.effect,
      });
      result.effectUnknown = sent && spec.effect;
      throw result;
    } finally { clearTimeout(timer); options.signal?.removeEventListener('abort', abort); }
  };
  return Object.freeze({ ...createRemotePorts(invoke), get connected() { return !dead; }, close: () => stop(fail('ASCEND_STDIO_CLOSED', 'Channel explicitly closed.')) });
};
// Sequential RPC admission only; this is transport backpressure, not a scheduler.
// A closed input stops new requests but waits for the active durable operation.
export const serveStdio = async ({ worker, input, output, errorOutput, journal,
  maxBytes = MAX_BYTES, frameTimeoutMs = 30000, frameIdleTimeoutMs = 10000, operationTimeoutMs = 120000 } = {}) => {
  if (!worker?.dispatch || !journal?.dispatch) throw new TypeError('Worker and durable RPC journal required.');
  frameLimits(maxBytes); limitTime(frameTimeoutMs); limitTime(frameIdleTimeoutMs); limitTime(operationTimeoutMs);
  let queued = null, partialTimer, totalTimer, frameStartedAt = 0, activeFrame = 0, accepting = true, failure = null;
  const stop = error => { accepting = false; failure ||= error; input.destroy(); };
  const decoder = createFrameDecoder({ maxBytes, onFrame: frame => {
    if (queued) throw fail('ASCEND_STDIO_PIPELINING', 'Only one in-flight RPC is permitted.');
    queued = frame;
  } });
  const arm = () => {
    clearTimeout(partialTimer);
    if (!decoder.partial) { clearTimeout(totalTimer); frameStartedAt = 0; return; }
    if (activeFrame !== decoder.frameNumber) {
      activeFrame = decoder.frameNumber; frameStartedAt = performance.now();
      clearTimeout(totalTimer);
      totalTimer = setTimeout(() => stop(fail('ASCEND_STDIO_FRAME_DEADLINE', 'Total frame deadline elapsed.')), frameTimeoutMs);
    }
    partialTimer = setTimeout(() => stop(fail('ASCEND_STDIO_FRAME_TIMEOUT', 'Frame input became idle.')), frameIdleTimeoutMs);
  };
  output.on('error', () => stop(fail('ASCEND_STDIO_IO_FAILED', 'Protocol output disconnected.')));
  try {
    for await (const chunk of input) {
      if (!accepting) break;
      if (frameStartedAt && performance.now() - frameStartedAt >= frameTimeoutMs) throw fail('ASCEND_STDIO_FRAME_DEADLINE', 'Total frame deadline elapsed before completion.');
      decoder.push(chunk); arm();
      if (!queued) continue;
      if (decoder.partial) throw fail('ASCEND_STDIO_PIPELINING', 'Pipelined request bytes are forbidden.');
      const request = queued; queued = null;
      if (!object(request) || request.protocol !== PROTOCOL || !identity(request.callId)
        || !methodSpec(request.method) || !Array.isArray(request.args)) throw fail('ASCEND_STDIO_FRAME_INVALID', 'Invalid request envelope.');
      await worker.admit?.(request); // Replayed receipts still require current deployment admission.
      let operationTimer, reply;
      try { reply = await Promise.race([journal.dispatch(request, () => worker.dispatch(request)), new Promise((_,reject) => {
        operationTimer=setTimeout(()=>reject(fail('ASCEND_REMOTE_TIMEOUT','RPC operation timed out; durable intent remains unknown.')),operationTimeoutMs);
      })]); } finally { clearTimeout(operationTimer); }
      if (accepting) await writeFrame(output, reply, maxBytes);
    }
    decoder.end();
    if (failure) throw failure;
  } catch (error) {
    diagnostic(errorOutput, (failure || error).code);
    throw failure || error;
  } finally { clearTimeout(partialTimer); clearTimeout(totalTimer); accepting = false; input.destroy(); }
};
