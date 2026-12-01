import { canonicalJson } from './execution-package-contract.mjs';

const fail = (code, message, details = {}) => Object.assign(new Error(message), { code, status: 409, retryable: false, details });
// One port over a local or remote queue, never a second scheduler. Methods return
// task identities/snapshots; they do not await whole correctness/benchmark runs.
export const createOperatorTestTool = ({ backend, packages, requestTimeoutMs = 5000 } = {}) => {
  for (const method of ['capabilities', 'submit', 'get', 'cancel', 'findByRequestId']) {
    if (typeof backend?.[method] !== 'function') throw new TypeError('Test backend requires ' + method + '().');
  }
  if (typeof packages?.verifyAdmission !== 'function' || typeof packages?.prepare !== 'function') throw new TypeError('Test tool requires a trusted package admission port.');
  if (!Number.isFinite(requestTimeoutMs) || requestTimeoutMs <= 0) throw new TypeError('Test tool request timeout must be positive and finite.');
  const assertSubmitAvailable = ({ deadline, signal }) => {
    if (signal?.aborted) throw fail('TEST_TOOL_REQUEST_ABORTED', 'Submission was aborted; reconcile its stable request identity before retry.', { operation: 'submit', executionUncertain: true });
    if (deadline !== undefined && Date.parse(deadline) <= Date.now()) throw fail('TEST_TOOL_REQUEST_TIMEOUT', 'Original submission deadline expired before a new backend effect.', { operation: 'submit', executionUncertain: true, deadline, timeoutMs: 0 });
  };
  const call = async (method, args, { reason, deadline, signal, retainIoSettlement = false, ioTiming } = {}) => {
    if (retainIoSettlement) {
      const timeoutMs = Date.parse(deadline) - Date.now();
      if (!signal || !Number.isFinite(timeoutMs)) throw fail('TEST_TOOL_IO_OWNER_INVALID', 'Queue-owned I/O requires its original deadline and AbortSignal.');
      if (signal.aborted) throw fail('TEST_TOOL_REQUEST_ABORTED', 'Original queue claim was aborted before backend I/O.', { operation: method });
      if (timeoutMs <= 0) throw fail('TEST_TOOL_REQUEST_TIMEOUT', 'Original queue claim expired before backend I/O.', { operation: method, deadline, timeoutMs: 0 });
      // The queue owns the bounded response and abort. Return the true backend
      // settlement so its raw-flight barrier and late receipts remain intact.
      return backend[method](...args, { reason, deadline, signal, timeoutMs, ...(ioTiming ? { ioTiming } : {}) });
    }
    const controller = new AbortController();
    // Package-aware submit owns the original queue allowance. Other operations
    // keep the short request limit, including cleanup after task expiry.
    const timeoutMs = method === 'submit' && deadline !== undefined
      ? Math.max(0, Date.parse(deadline) - Date.now()) : requestTimeoutMs;
    let timer, onAbort;
    const callerAbort = method === 'submit' && signal ? new Promise((_, reject) => {
      onAbort = () => {
        controller.abort(signal.reason);
        reject(fail('TEST_TOOL_REQUEST_ABORTED', 'Submission was aborted; its backend outcome remains uncertain.', { operation: method, executionUncertain: true }));
      };
      signal.addEventListener('abort', onAbort, { once: true });
      if (signal.aborted) onAbort();
    }) : null;
    try {
      return await Promise.race([
        Promise.resolve().then(() => {
          if (method === 'submit') assertSubmitAvailable({ deadline, signal });
          return backend[method](...args, { reason, deadline, signal: controller.signal, timeoutMs });
        }),
        new Promise((_, reject) => {
          timer = setTimeout(() => {
            const error = fail('TEST_TOOL_REQUEST_TIMEOUT', 'Test backend request exceeded its deadline; reconcile by stable task/request identity before retry.', { operation: method, executionUncertain: ['submit', 'cancel'].includes(method), timeoutMs });
            controller.abort(error);
            reject(error);
          }, timeoutMs);
        }),
        ...(callerAbort ? [callerAbort] : []),
      ]);
    } finally { clearTimeout(timer); if (onAbort) signal.removeEventListener('abort', onAbort); }
  };
  const capabilities = async () => {
    const value = await call('capabilities', []);
    if (!value?.backendId || value.queryIsReadOnly !== true || value.idempotentSubmission !== true
      || !Array.isArray(value.targets) || !Array.isArray(value.adapters)) throw fail('TEST_BACKEND_CONTRACT_INVALID', 'Backend must declare read-only queries, idempotent submissions, targets and language adapters.');
    return structuredClone(value);
  };
  const submit = async (request, options = {}) => {
    const requestId = request.requestId;
    let context, preparedRequest;
    try {
      let deadline;
      if (options.deadline !== undefined) {
        const callerMs = typeof options.deadline === 'string' ? Date.parse(options.deadline) : NaN;
        const requestMs = request.deadline == null ? Infinity
          : typeof request.deadline === 'string' ? Date.parse(request.deadline) : NaN;
        if (!Number.isFinite(callerMs) || Number.isNaN(requestMs)) throw fail('TEST_TOOL_SUBMIT_DEADLINE_INVALID', 'Submission requires a valid original absolute deadline.');
        deadline = new Date(Math.min(callerMs, requestMs)).toISOString();
      }
      context = { deadline, signal: options.signal, retainIoSettlement: options.retainIoSettlement === true,
        ...(options.ioTiming ? { ioTiming: options.ioTiming } : {}) };
      assertSubmitAvailable(context);
      const { manifest, admission } = await packages.verifyAdmission(request);
      assertSubmitAvailable(context);
      const caps = await capabilities();
      assertSubmitAvailable(context);
      if (!caps.targets.some((target) => canonicalJson(target) === canonicalJson(manifest.target))
        || !caps.adapters.some((adapter) => canonicalJson(adapter) === canonicalJson(manifest.adapter))) throw fail('TEST_BACKEND_TARGET_UNSUPPORTED', 'Backend does not support the admitted target and adapter.');
      preparedRequest = { ...structuredClone(request), preparedArtifactDigest: admission.preparedArtifactDigest };
    } catch (error) {
      // Only this pre-submit region proves no backend submission occurred.
      // Preserve an explicit unresolved resource owned by a failed precheck.
      if (typeof requestId === 'string' && requestId && error.resourceRelease?.confirmed !== false) {
        error.submission = { status: 'not_started', confirmed: true, requestId };
        error.resourceRelease = { confirmed: true, status: 'not_started', reason: 'Test tool rejected this request before calling backend submit.' };
      }
      throw error;
    }
    const snapshot = await call('submit', [preparedRequest], context);
    if (!snapshot?.taskId || !['waiting', 'queued', 'running', 'completed', 'failed', 'cancelled'].includes(snapshot.status)) throw fail('TEST_BACKEND_RESULT_INVALID', 'Backend returned an invalid task identity; reconcile the request before resubmission.', { requestId: request.requestId, executionUncertain: true });
    return snapshot;
  };
  return Object.freeze({
    capabilities, submit,
    prepare: (...args) => packages.prepare(...args),
    ...(typeof backend.advance === 'function' ? { advance: (taskId, options) => call('advance', [taskId], options) } : {}),
    get: (taskId, options) => call('get', [taskId], options),
    cancel: (taskId, options) => call('cancel', [taskId], options),
    findByRequestId: (requestId, missionId, expectedPayload, options) => call('findByRequestId', [requestId, missionId, expectedPayload], options),
  });
};
