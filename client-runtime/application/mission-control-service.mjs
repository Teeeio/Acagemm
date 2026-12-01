import { isExecutionReleased, pendingMissionResources, assertResourcesReleased, resourceReleaseBarrier } from '../cancellation-contract.mjs';
import { assertGenerationOnlyAction } from './workflow-command-policy.mjs';

const retainUntrackedResources = (state, current, requestedAt, deadline) => {
  const barrier = resourceReleaseBarrier(state);
  if (!barrier) return [];
  const previous = Array.isArray(barrier.resources) ? barrier.resources : [{ kind: 'unknown', id: 'untracked', reason: barrier.reason }];
  return previous.filter(resource => resource.confirmed !== true
    && !current.some(item => item.kind === resource.kind && item.id === resource.id)).map(resource => ({
    ...resource, kind: resource.kind || 'unknown', id: resource.id || 'untracked', confirmed: false, status: 'unconfirmed',
    blocked: true, quarantined: true,
    reason: 'The recorded execution no longer has a matching Mission resource; release cannot be inferred.',
    requestedAt: resource.requestedAt || requestedAt, deadline: resource.deadline || deadline,
    nextAction: 'Inspect the original execution owner and confirm termination; repeating stop cannot discard unknown resources.',
    error: resource.error || { code: 'MISSION_RESOURCE_IDENTITY_UNAVAILABLE', message: 'The original resource identity is absent from the current Mission snapshots.' },
  }));
};

export const createMissionControlService = ({ loadState, persistState, agentRuntime, operatorTestQueue, appendRuntimeEvent, addAuditEvent, prepareJobLossRetirement, missionState, now = () => new Date(), createId = () => Date.now().toString(36), cancellationTimeoutMs = 5_000 } = {}) => {
  if (typeof loadState !== 'function' || typeof persistState !== 'function' || !agentRuntime || !operatorTestQueue || typeof appendRuntimeEvent !== 'function' || typeof addAuditEvent !== 'function') {
    throw new TypeError('Mission control service requires state, Agent, test queue, event, and audit dependencies.');
  }

  if (missionState != null && (typeof missionState.createMissionRuntimeView !== 'function'
    || typeof missionState.mergeMissionRuntimeView !== 'function')) {
    throw new TypeError('Mission-scoped control requires createMissionRuntimeView and mergeMissionRuntimeView ports.');
  }

  const cancelRun = async (missionId, runId) => {
    const state = await loadState();
    if (state.activeMissionId !== missionId) {
      const error = new Error('The requested Agent run does not belong to the active Mission.'); error.status = 409; error.code = 'AGENT_MISSION_MISMATCH'; throw error;
    }
    const cancelled = await agentRuntime.cancelRun({ state, runId });
    return { state: await persistState(cancelled.state), result: cancelled.result };
  };

  const retireExecution = async (missionId, runId, body = {}) => {
    const state = await loadState();
    if (state.activeMissionId !== missionId || state.agent?.runId !== runId || Object.keys(body).length)
      throw Object.assign(new Error('Retirement accepts only the active Mission/run, with an empty body; no caller-supplied proof.'), { code: 'LEGACY_RETIREMENT_INELIGIBLE', status: 409 });
    const other = pendingMissionResources(state).filter(item => item.kind !== 'agent' || item.id !== runId);
    const untracked = (resourceReleaseBarrier(state)?.resources || []).filter(item => item.confirmed !== true && (item.kind !== 'agent' || item.id !== runId));
    const tasks = await operatorTestQueue.readTasks();
    if (other.length || untracked.length || tasks.some(task => !['completed', 'failed', 'cancelled'].includes(task.status) || task.resourceRelease?.confirmed !== true))
      throw Object.assign(new Error('Another execution resource or GPU queue task is unconfirmed; native Claude retirement cannot release it.'), { code: 'MISSION_RESOURCE_RELEASE_PENDING', status: 409 });
    let retirementContext;
    if (prepareJobLossRetirement) {
      retirementContext = await prepareJobLossRetirement({ missionId, runId });
      if (retirementContext?.expectedIdentity?.runId !== runId || retirementContext.expectedIdentity.missionId !== missionId)
        throw Object.assign(new Error('Host retirement configuration does not match the active Mission/run.'), { code: 'JOB_LOSS_AUTHORIZATION_REQUIRED', status: 409 });
      retirementContext = { ...retirementContext, readQueueTasks: () => operatorTestQueue.readTasks(),
        readOtherResources: async () => {
          const current = await loadState();
          if (current.activeMissionId !== missionId || current.agent?.runId !== runId)
            throw Object.assign(new Error('Active Mission/run changed during retirement.'), { code: 'JOB_LOSS_PREVIEW_IDENTITY_CONFLICT', status: 409 });
          return [...pendingMissionResources(current).filter(item => item.kind !== 'agent' || item.id !== runId).map(item => item.snapshot),
            ...(resourceReleaseBarrier(current)?.resources || []).filter(item => item.confirmed !== true && (item.kind !== 'agent' || item.id !== runId))
              .map(() => ({ status: 'unknown', resourceRelease: { confirmed: false } }))];
        } };
    }
    const outcome = await agentRuntime.retireExecution({ state, runId, retirementContext });
    return { statusCode: 200, state: await persistState(outcome.state), result: outcome.result };
  };

  const localHostRecovery = async (missionId, runId, body = {}) => {
    const state = await loadState();
    if (state.activeMissionId !== missionId || state.agent?.runId !== runId || !['capture', 'recover'].includes(body.action)
      || Object.keys(body).some(key => key !== 'action')) throw Object.assign(new Error('Host recovery accepts only the active Mission/run and capture/recover action.'), { code: 'LOCAL_HOST_RECOVERY_INELIGIBLE', status: 409 });
    const otherResources = pendingMissionResources(state).filter(item => item.kind !== 'agent' || item.id !== runId);
    const untracked = (resourceReleaseBarrier(state)?.resources || []).filter(item => item.confirmed !== true && (item.kind !== 'agent' || item.id !== runId));
    if (otherResources.length || untracked.length) throw Object.assign(new Error('Other execution resources remain unconfirmed; host proof cannot release them.'), { code: 'MISSION_RESOURCE_RELEASE_PENDING', status: 409 });
    const outcome = await agentRuntime.localHostRecovery({ state, runId, action: body.action });
    return { statusCode: 200, state: await persistState(outcome.state), result: outcome.result };
  };

  const addHumanFeedback = async (body = {}) => {
    const state = await loadState();
    const note = String(body.note || '').trim();
    if (note.length < 2) return { statusCode: 400, payload: { error: '人工意见至少需要 2 个字符。', code: 'HUMAN_FEEDBACK_REQUIRED' } };
    assertResourcesReleased(state);
    assertGenerationOnlyAction(state, 'feedback');
    const feedback = { id: `feedback_${createId()}`, note, submittedAt: now().toISOString(), source: 'local-c500-tui' };
    state.missionPaused = false;
    state.iterationStats = { ...(state.iterationStats || {}), loopStatus: 'running', loopStatusReason: null, pendingInjection: { noteId: feedback.id, direction: 'human_feedback', briefing: `人工意见：${note}`, value: 'high' } };
    const mission = state.missions?.find((item) => item.id === state.activeMissionId);
    if (mission) mission.status = 'running';
    appendRuntimeEvent(state, 'mission.human_feedback_added', feedback, { kind: 'human-feedback', mode: 'client' });
    addAuditEvent(state, '已添加人工意见', note, 'blue', 'UserRound');
    return { statusCode: 202, state: await persistState(state), feedback };
  };

  const resourcesFor = async state => {
    const resources = pendingMissionResources(state);
    if (typeof operatorTestQueue.readTasks !== 'function') return resources;
    const pending = new Set((state.workflowRecovery?.resourceRelease?.resources || [])
      .filter(item => item.kind === 'test' && item.confirmed !== true).map(item => item.id));
    for (const task of await operatorTestQueue.readTasks()) {
      if (task.payload?.purpose !== 'analysis' || task.payload.missionId !== state.activeMissionId
        || (['completed', 'failed', 'cancelled'].includes(task.status) && task.resourceRelease?.confirmed === true && !pending.has(task.taskId))
        || resources.some(item => item.kind === 'test' && item.id === task.taskId)) continue;
      resources.push({ kind: 'test', id: task.taskId, snapshot: { ...task, independentAnalysis: true } });
    }
    return resources;
  };

  const releaseResources = async (state, { reason = 'mission_stop' } = {}) => {
    const requestedAt = now().toISOString();
    const deadline = new Date(now().getTime() + cancellationTimeoutMs).toISOString();
    const resources = await resourcesFor(state);
    const untracked = retainUntrackedResources(state, resources, requestedAt, deadline);
    const results = await Promise.all(resources.map(async ({ kind, id, snapshot }) => {
      let timer;
      const operation = Promise.resolve().then(() => kind === 'test'
        ? operatorTestQueue.cancel(id)
        : agentRuntime.cancelRun({ state: structuredClone(state), runId: id }));
      // Late provider responses cannot mutate state: each Agent receives an isolated
      // snapshot. Timeout means quarantined/unconfirmed, not cancelled.
      const outcome = await new Promise(resolve => {
        timer = setTimeout(() => resolve({ error: { code: 'MISSION_CANCEL_DEADLINE_EXCEEDED', message: 'Cancellation did not acknowledge before its deadline.' } }), cancellationTimeoutMs);
        operation.then(value => { clearTimeout(timer); resolve({ value }); },
          error => { clearTimeout(timer); resolve({ error: { code: error.code || 'MISSION_CANCEL_FAILED', message: error.message } }); });
      });
      const result = kind === 'test' ? outcome.value : outcome.value?.result;
      // A queue cancellation may race with normal completion. Its owner-bound
      // terminal receipt is release truth; the old Benchmark display is not.
      const testIdentityMismatch = kind === 'test' && !outcome.error && result?.taskId !== id;
      if (testIdentityMismatch) outcome.error = { code: 'MISSION_TEST_CANCEL_IDENTITY_MISMATCH',
        message: 'Test cancellation did not return the original queue task identity.' };
      const confirmed = !outcome.error && isExecutionReleased(result || {})
        && (kind !== 'test' || result.resourceRelease?.confirmed === true);
      // Keep the cause of the operation failure separate from the lifecycle
      // truth of the resource. A timeout/unknown release must not overwrite a
      // provider failure (for example TLS or capacity) and must remain
      // fail-closed even when the caller's cancellation deadline expires.
      const primaryFailure = snapshot.primaryFailure
        || result?.primaryFailure
        || outcome.value?.state?.agent?.primaryFailure
        || outcome.value?.state?.researchAgent?.primaryFailure
        || outcome.value?.state?.baseline?.materializer?.primaryFailure
        || null;
      const releaseUnconfirmed = !confirmed;
      const quarantine = releaseUnconfirmed && (Boolean(outcome.error)
        || ['unconfirmed', 'quarantined', 'blocked'].includes(result?.resourceRelease?.status)
        || result?.resourceRelease?.blocked === true
        || result?.resourceRelease?.quarantined === true);
      const release = {
        kind, id, confirmed, status: confirmed ? 'confirmed' : outcome.error || result?.resourceRelease?.status === 'unconfirmed' ? 'unconfirmed' : 'pending',
        reason: confirmed ? 'Execution has confirmed termination.' : outcome.error?.message || result?.resourceRelease?.reason || 'Cancellation requested; execution resource release is not yet confirmed.',
        requestedAt, deadline,
        // `blocked`/`quarantined` are additive lifecycle markers. `status`
        // remains backward-compatible (`pending`/`unconfirmed`) for existing
        // adapters and fixtures while callers migrate to the explicit fields.
        blocked: quarantine || result?.resourceRelease?.blocked === true,
        quarantined: quarantine || result?.resourceRelease?.quarantined === true,
        primaryFailure,
        nextAction: confirmed ? 'No action required.' : quarantine
          ? 'Resource release is unconfirmed; Mission is quarantined and no retry or workspace mutation is permitted until owner-aware inspection confirms termination.'
          : 'Inspect or retry cancellation. Resume and workspace changes remain blocked until release is confirmed.',
        ...(outcome.error || result?.resourceRelease?.code ? {
          releaseFailure: outcome.error || { code: result.resourceRelease.code, message: result.resourceRelease.reason },
        } : {}),
        ...(outcome.error ? { error: outcome.error } : result?.resourceRelease?.code ? { error: { code: result.resourceRelease.code, message: result.resourceRelease.reason } } : {}),
      };
      const updated = kind === 'agent' ? outcome.value?.state?.agent
        : kind === 'research' ? outcome.value?.state?.researchAgent
          : kind === 'materializer' ? outcome.value?.state?.baseline?.materializer : null;
      const next = { ...snapshot, ...(updated || {}), resourceRelease: release,
        ...(kind !== 'test' ? { status: confirmed ? result.status : 'cancel_requested', currentAction: null } : {
          cancelRequested: true,
          ...(confirmed ? {
            status: result.status === 'completed' ? 'complete' : result.status,
            completedAt: result.completedAt || snapshot.completedAt || null,
            // Retain queue evidence without evaluating a Gate or adoption while
            // stopping. Previously recorded failure data must not disappear.
            result: result.result ? structuredClone(result.result) : snapshot.result || null,
            error: result.error ? structuredClone(result.error) : snapshot.error || null,
            lastServiceError: result.error ? structuredClone(result.error) : snapshot.lastServiceError || null,
          } : {}),
        }) };
      return { kind, next, release, independentAnalysis: snapshot.independentAnalysis === true };
    }));
    for (const { kind, next, independentAnalysis } of results) {
      if (independentAnalysis) continue;
      if (kind === 'agent') state.agent = next;
      else if (kind === 'research') state.researchAgent = next;
      else if (kind === 'materializer') state.baseline = { ...state.baseline, materializer: next };
      else {
        if (state.benchmark?.testTaskId === next.testTaskId) state.benchmark = next;
        for (const run of state.iterationStats?.candidateRuns || []) {
          if (run.benchmark?.testTaskId === next.testTaskId) run.benchmark = structuredClone(next);
        }
      }
    }
    const releases = [...results.map(item => item.release), ...untracked];
    const confirmed = releases.every(resource => resource.confirmed);
    const quarantined = !confirmed && releases.some(resource => resource.quarantined === true || resource.blocked === true);
    const primaryFailure = releases.find(resource => resource.primaryFailure)?.primaryFailure || null;
    const summary = { confirmed, status: confirmed ? 'confirmed' : releases.some(resource => resource.status === 'unconfirmed') ? 'unconfirmed' : 'pending',
      blocked: quarantined, quarantined, primaryFailure,
      reason, requestedAt, deadline, nextAction: confirmed ? 'All active execution resources have been released.' : quarantined
        ? 'Mission is quarantined because resource release is unconfirmed; inspect the original owner before any retry or workspace mutation.'
        : 'Inspect pending resources or retry cancellation before resuming.',
      resources: releases };
    state.workflowRecovery = { ...state.workflowRecovery, resourceRelease: summary };
    return summary;
  };

  const stopMission = async (missionId) => {
    const scoped = missionId !== undefined;
    if (scoped && (typeof missionId !== 'string' || !missionId.trim() || missionId !== missionId.trim())) {
      throw Object.assign(new Error('Mission ID must be a nonempty string without surrounding whitespace.'), { code: 'MISSION_ID_INVALID', status: 400 });
    }
    let current = await loadState();
    const targetId = scoped ? missionId : current.activeMissionId;
    if (!current.missions?.some(item => item.id === targetId)) {
      return { statusCode: 404, payload: { error: '当前没有可停止的 Mission。', code: 'MISSION_NOT_FOUND' } };
    }
    if (scoped && !missionState) {
      throw Object.assign(new Error('Mission-scoped stop requires the injected Mission runtime-view ports.'), { code: 'MISSION_STOP_SCOPE_UNAVAILABLE', status: 503 });
    }
    let state = scoped ? missionState.createMissionRuntimeView(current, targetId) : current;
    const persistStop = async nextView => {
      current = await persistState(scoped ? missionState.mergeMissionRuntimeView(current, nextView) : nextView);
      return scoped ? missionState.createMissionRuntimeView(current, targetId) : current;
    };
    const mission = state.missions.find(item => item.id === targetId);
    state.missionPaused = true;
    state.iterationStats = { ...(state.iterationStats || {}), loopStatus: 'stopped', loopStatusReason: 'stopped_by_tester', stoppedAt: now().toISOString() };
    mission.status = 'stopped';
    const requestedAt = now().toISOString();
    const deadline = new Date(now().getTime() + cancellationTimeoutMs).toISOString();
    const currentResources = await resourcesFor(state);
    const untracked = retainUntrackedResources(state, currentResources, requestedAt, deadline);
    state.workflowRecovery = { ...state.workflowRecovery, resourceRelease: {
      confirmed: false, status: 'pending', reason: 'mission_stop', requestedAt, deadline,
      nextAction: 'Cancellation is being dispatched; resources must confirm release before resume.',
      resources: [...currentResources.map(({ kind, id }) => ({ kind, id, confirmed: false, status: 'pending',
        reason: 'Cancellation is awaiting dispatch.', requestedAt, deadline, nextAction: 'Await cancellation acknowledgement and resource release.' })), ...untracked],
    } };
    // Durable stop intent precedes provider/queue cancellation.
    state = await persistStop(state);
    const resourceRelease = await releaseResources(state, { reason: 'mission_stop' });
    appendRuntimeEvent(state, 'mission.stopped', { missionId: state.activeMissionId, source: 'local-c500-tui', resourceRelease }, { kind: 'mission', mode: 'client' });
    addAuditEvent(state, resourceRelease.confirmed ? 'Mission 已停止' : 'Mission 已停止推进，等待资源释放', state.activeMissionId + ' · ' + resourceRelease.status, 'warning', 'Square');
    await persistStop(state);
    return { statusCode: resourceRelease.confirmed ? 200 : 202, state: current, resourceRelease };
  };

  return Object.freeze({ cancelRun, localHostRecovery, retireExecution, addHumanFeedback, stopMission, releaseResources });
};
