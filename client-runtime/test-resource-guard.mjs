import { AsyncLocalStorage } from 'node:async_hooks';

// One guard over the existing durable queue. It neither dispatches nor grants
// release. Only that queue's backend invocation may qualify its own submission.
export const createTestResourceGuard = ({ readTasks, hasPreparationBarrier = async () => false }) => {
  if (typeof readTasks !== 'function') throw new TypeError('Test resource guard requires the shared queue reader.');
  const storage = new AsyncLocalStorage(), busyErrors = new WeakSet();
  const pending = task => !['completed', 'failed', 'cancelled'].includes(task.status) || task.resourceRelease?.confirmed !== true;
  const available = async () => !(await readTasks()).some(pending) && !await hasPreparationBarrier();
  const assertQueueAvailable = async (includePreparationBarrier) => {
    const tasks = (await readTasks()).filter(pending), owner = storage.getStore();
    const running = tasks.filter(task => task.status !== 'waiting' || task.submissionStartedAt);
    const ownSubmission = owner?.probePermitted && !owner.closed && running.length === 1 && ['submitting', 'running'].includes(running[0].status)
      && running[0].submissionStartedAt && !running[0].cancelRequested
      && running[0].payload?.requestId === owner.requestId && running[0].payload?.missionId === owner.missionId;
    if ((!tasks.length || ownSubmission) && (!includePreparationBarrier || !await hasPreparationBarrier())) return;
    const error = Object.assign(new Error('The shared test resource is occupied; device qualification must wait for its original owner.'), { code: 'OPERATOR_TEST_QUEUE_BUSY', status: 409, retryable: true });
    busyErrors.add(error); throw error;
  };
  const beforeProbe = () => assertQueueAvailable(true);
  // Only the trusted supervised executor uses this queue half of the guard;
  // it separately checks its durable barrier and its own reservation token.
  // The same AsyncLocalStorage identity applies, with no caller owner input.
  const beforePreparation = () => assertQueueAvailable(false);
  const ownedCall = async (identity, operation) => {
    const owner = { ...identity, closed: false };
    try { return await storage.run(owner, operation); }
    finally { owner.closed = true; }
  };
  const wrapBackend = backend => ({ ...backend,
    submit: (payload, ...options) => ownedCall({ requestId: payload.requestId, missionId: payload.missionId, probePermitted: true }, () => backend.submit(payload, ...options)),
    ...(typeof backend.advance === 'function' ? { advance: async (taskId, ...options) => {
      options[0]?.ioTiming?.('guard.queue-read');
      const task = (await readTasks()).find(item => item.remoteTaskId === taskId && pending(item));
      // A recorded execution start can only deny qualification. Once this
      // queue has seen a worker start, advance needs no extra backend GET to
      // establish that denial; it still obtains the real execution snapshot.
      const observedStart = typeof task?.executionStartedAt === 'string'
        && Number.isFinite(Date.parse(task.executionStartedAt));
      if (!observedStart) options[0]?.ioTiming?.('guard.prelaunch-get');
      const physical = observedStart ? null : await backend.get(taskId, ...options);
      // The owner can requalify before its first process starts. A running or
      // unknown backend receipt never grants this exception to the queue gate.
      const probePermitted = ['waiting', 'queued'].includes(physical?.status)
        && physical.resourceRelease?.confirmed === true && !physical.startedAt;
      options[0]?.ioTiming?.('guard.advance');
      return ownedCall({ requestId: task?.payload?.requestId, missionId: task?.payload?.missionId, probePermitted }, () => backend.advance(taskId, ...options));
    } } : {}),
  });
  return Object.freeze({ available, beforeProbe, beforePreparation, wrapBackend, isBusyError: error => Boolean(error && busyErrors.has(error)) });
};
