// Dev-tool client automation. Server/TUI contracts own eligibility and verdicts.
import { bindModelObservation } from '../../client-runtime/model-observation.mjs';
import { pendingMissionResources, resourceReleaseBarrier } from '../../client-runtime/cancellation-contract.mjs';
import { isInfrastructureTestFailure } from '../../client-runtime/operator-test-evidence.mjs';

const fail = (code, message, details = null) => Object.assign(new Error(message), { code, details });
const terminal = status => ['completed', 'failed', 'cancelled'].includes(status);
// A clean driver exit is not a usable model outcome. Stop a batch after a
// provider-only failure instead of spending the same failed request on every task.
export const batchOutcomeCanContinue = result => Boolean(result?.releaseConfirmed && result.runtimeStopped
  && result.leaseReleased && result.sourceUnchanged && result.status === 'stopped'
  && result.queueAudit?.consistent === true
  && result.execution?.attentionRequired === false && result.execution.feedbackCount > 0
  && typeof result.execution?.observedModel === 'string' && result.execution.observedModel.trim()
  && !result.error && !isInfrastructureTestFailure(result.execution.stopFailure || {}));
const binding = (state, mission, expected) => {
  const experiment = mission?.experiment;
  if (state.activeMissionId !== expected.missionId || mission?.id !== expected.missionId
    || experiment?.id !== expected.experimentId || experiment?.batchId !== expected.batchId
    || experiment?.manifestDigest !== `sha256:${expected.manifestDigest}`
    || experiment?.memory?.storageExperimentId !== expected.experimentId
    || experiment?.condition !== expected.condition || mission.executionMode !== 'generate-only') {
    throw fail('HARNESS_MISSION_CONFLICT', 'The active Mission does not belong to this frozen experiment.');
  }
};

// Production snapshot.tasks comes from the read-only operator-test API. Include
// submissions whose effect succeeded before their journal/state projection did.
export async function stopExperimentResources({ client, expected, journal, timeoutMs = 30000,
  now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)) }) {
  const deadline = now() + timeoutMs, observed = new Map(), cancellationRequests = new Set();
  const inspect = async () => {
    const snapshot = await client.loadProductionState();
    binding(snapshot.state, snapshot.mission, expected);
    if (!Array.isArray(snapshot.tasks)) throw fail('HARNESS_QUEUE_UNAVAILABLE', 'Queue inspection is unavailable.');
    const tasks = snapshot.tasks.filter(task => task.payload?.missionId === expected.missionId);
    const ids = new Set();
    for (const task of tasks) {
      if (!task.taskId || !task.payload.requestId || ids.has(task.taskId)) throw fail('HARNESS_QUEUE_CONFLICT', 'Queue identity is missing or duplicated.');
      ids.add(task.taskId);
      const prior = observed.get(task.taskId);
      if (prior && prior.requestId !== task.payload.requestId) throw fail('HARNESS_QUEUE_CONFLICT', 'Observed task request identity changed.');
      observed.set(task.taskId, { taskId: task.taskId, requestId: task.payload.requestId,
        missionId: task.payload.missionId, status: task.status, resourceRelease: task.resourceRelease || null });
    }
    if ([...observed.keys()].some(id => !ids.has(id))) throw fail('HARNESS_QUEUE_CONFLICT', 'An observed task disappeared during cleanup.');
    return { snapshot, tasks };
  };
  await inspect();
  await client.stopMission();
  while (true) {
    const { snapshot, tasks } = await inspect();
    const unresolved = tasks.filter(task => !terminal(task.status) || task.resourceRelease?.confirmed !== true);
    if (!unresolved.length && !pendingMissionResources(snapshot.state).length && !resourceReleaseBarrier(snapshot.state)) {
      return { releaseConfirmed: true, tasks: [...observed.values()] };
    }
    if (now() >= deadline) return { releaseConfirmed: false, tasks: [...observed.values()] };
    for (const task of unresolved) {
      if (task.cancelRequested || task.status === 'cancel_requested' || cancellationRequests.has(task.taskId)) continue;
      cancellationRequests.add(task.taskId);
      await journal.append({ type: 'cleanup-cancel-request', missionId: expected.missionId, taskId: task.taskId, requestId: task.payload.requestId });
      const response = await client.api.post(`/api/operator-tests/${encodeURIComponent(task.taskId)}/cancel`, {});
      if (response.task?.taskId !== task.taskId || response.task.payload?.missionId !== expected.missionId
        || response.task.payload?.requestId !== task.payload.requestId) throw fail('HARNESS_QUEUE_CONFLICT', 'Cancellation response identity mismatch.');
      await journal.append({ type: 'cleanup-cancel-receipt', taskId: task.taskId,
        status: response.task.status, resourceRelease: response.task.resourceRelease || null });
    }
    await sleep(Math.min(500, Math.max(1, deadline - now())));
  }
}

export function auditExperimentQueue(tasks, evaluation) {
  const recorded = new Set(evaluation.records.filter(record => record.kind === 'test')
    .map(record => record.data.testTaskId).filter(Boolean));
  const queueIds = new Set(tasks.map(task => task.taskId));
  const unprojectedTaskIds = [...queueIds].filter(id => !recorded.has(id));
  const missingQueueTaskIds = [...recorded].filter(id => !queueIds.has(id));
  return { tasks, unprojectedTaskIds, missingQueueTaskIds,
    consistent: unprojectedTaskIds.length === 0 && missingQueueTaskIds.length === 0 };
}

export function boundResponseModel(state, missionId) {
  const agent = state.agent || {};
  return bindModelObservation(agent.modelObservation, { provider: 'claude-code',
    runId: agent.runId, missionId, sessionId: agent.threadId });
}

const receiptVisible = (intent, state) => {
  const stats = state.iterationStats || {};
  if (intent.action === 'resumeMission') return Boolean(state.agent?.runId && state.missionBudgetStartedAt);
  if (intent.action === 'submitPendingCandidate') return stats.pendingTest?.manifestDigest === intent.manifestDigest
    && [stats.pendingTest.baseline, stats.pendingTest.candidate].some(value => value?.taskId && value?.runId);
  if (intent.action === 'settlePendingCandidate') return stats.pendingFeedback?.manifestDigest === intent.manifestDigest;
  if (intent.action === 'continuePendingCandidate') return stats.lastPendingContinuation?.manifestDigest === intent.manifestDigest
    && stats.lastPendingContinuation?.sourceRunId === intent.sourceRunId
    && stats.lastPendingContinuation?.nextRunId === state.agent?.runId
    && state.agent?.runId !== intent.sourceRunId;
  return false;
};

/** Ports are ordinary Production API methods, read-only TUI projection, and a
 * harness-only durable journal. No state snapshots are written by this driver. */
export async function driveExperiment({ client, viewModel, expected, budget, journal,
  now = Date.now, sleep = ms => new Promise(resolve => setTimeout(resolve, ms)), signal, onProgress = () => {} }) {
  if (![budget.deadlineMs, budget.maxEvidenceRounds].every(Number.isFinite) || budget.maxEvidenceRounds < 1) throw fail('HARNESS_BUDGET_INVALID', 'A persisted deadline and evidence limit are required.');
  const events = await journal.read();
  const feedbackSeen = new Set(events.filter(item => item.type === 'feedback-observed').map(item => item.manifestDigest));
  const requested = events.filter(item => item.type === 'request');
  const acknowledged = new Set(events.filter(item => item.type === 'receipt').map(item => item.requestId));
  const unresolved = requested.filter(item => !acknowledged.has(item.requestId));
  if (unresolved.length > 1) throw fail('HARNESS_REQUEST_CONFLICT', 'Multiple unresolved client requests.');
  let unknownRequest = unresolved[0] || null;
  let observedModel = events.find(item => item.type === 'model-observed')?.model || null;
  let lastDisplay = '';
  let lastState;
  const emit = async event => journal.append({ ...event, at: new Date(now()).toISOString() });
  const invoke = async (action, state) => {
    const request = { type: 'request', requestId: `${expected.experimentId}:${events.length + requested.length + acknowledged.size}:${now()}`,
      action, missionId: expected.missionId, manifestDigest: state.iterationStats?.pendingValidation?.manifestDigest || null,
      sourceRunId: state.agent?.runId || null };
    await emit(request); requested.push(request);
    // Transport errors leave an unresolved intent. Do not blindly replay them.
    const result = await client[action]();
    if (!receiptVisible(request, result.state)) throw fail('HARNESS_RECEIPT_CONFLICT', 'Production response does not prove the requested transition.', request);
    await emit({ type: 'receipt', requestId: request.requestId, action, recovered: false,
      runId: result.runId || null, taskId: result.taskId || null });
    acknowledged.add(request.requestId);
  };
  let reason = null, attentionRequired = false, stopFailure = null;
  while (!reason) {
    const snapshot = await client.loadProductionState();
    const { state, mission } = snapshot;
    lastState = state;
    binding(state, mission, expected);
    const view = viewModel(snapshot);
    const display = JSON.stringify({ runId: state.agent?.runId, taskId: state.benchmark?.testTaskId, banner: view.banner });
    if (display !== lastDisplay) { lastDisplay = display; onProgress(JSON.parse(display)); }
    if (unknownRequest) {
      if (!receiptVisible(unknownRequest, state)) throw fail('HARNESS_REQUEST_UNRESOLVED', 'The previous request has no confirmed server transition; preserve it for recovery.', unknownRequest);
      await emit({ type: 'receipt', requestId: unknownRequest.requestId, action: unknownRequest.action, recovered: true });
      acknowledged.add(unknownRequest.requestId); unknownRequest = null;
    }
    if (signal?.aborted) { reason = 'interrupted'; attentionRequired = true; break; }
    if (now() >= budget.deadlineMs) { reason = 'harness_deadline'; break; }
    if (state.workflowRecovery?.commandRecovery?.status === 'blocked') throw fail('HARNESS_COMMAND_RECOVERY', 'The production command journal requires recovery.');
    const released = resourceReleaseBarrier(state);
    if (released?.quarantined || released?.blocked || released?.status === 'unconfirmed') throw fail('HARNESS_RESOURCE_UNCONFIRMED', 'Execution resource release is not confirmed.', released);
    const model = boundResponseModel(state, expected.missionId);
    if (model?.status === 'conflict') throw fail('HARNESS_MODEL_CONFLICT', 'Provider response model metadata conflicts.');
    if (model?.status === 'observed') {
      if (observedModel && observedModel !== model.model) throw fail('HARNESS_MODEL_CHANGED', 'The responding model changed within one experiment.');
      if (!observedModel) { observedModel = model.model; await emit({ type: 'model-observed', model: observedModel, runId: state.agent.runId }); }
    }
    const stats = state.iterationStats || {};
    const feedback = stats.pendingFeedback;
    if (feedback && !feedbackSeen.has(feedback.manifestDigest)) {
      if (feedback.missionId !== expected.missionId || feedback.manifestDigest !== stats.pendingValidation?.manifestDigest
        || feedback.manifestDigest !== stats.pendingTest?.manifestDigest || stats.pendingTest?.status !== 'settled') {
        throw fail('HARNESS_FEEDBACK_CONFLICT', 'Feedback is not bound to the current settled candidate.');
      }
      await emit({ type: 'feedback-observed', ...feedback });
      feedbackSeen.add(feedback.manifestDigest);
      // Snapshot the canonical committed facts at each received result; keep
      // unknown measurements and failed observations exactly as reported.
      const evaluation = await client.readEvaluation(expected.missionId);
      if (evaluation.report?.missionId !== expected.missionId || evaluation.report?.experiment?.manifestDigest !== `sha256:${expected.manifestDigest}`) throw fail('HARNESS_EVALUATION_CONFLICT', 'Evaluation export identity mismatch.');
      await journal.exportEvaluation(evaluation);
    }
    const failure = stats.pendingTest?.error || state.benchmark?.lastServiceError || view.failure || state.workflowFailure;
    stopFailure = failure ? Object.fromEntries(['code', 'role', 'phase', 'category', 'message', 'details', 'stopPolicy']
      .filter(key => failure[key] !== undefined).map(key => [key, structuredClone(failure[key])])) : null;
    if (failure && isInfrastructureTestFailure(failure)) {
      reason = failure.code || 'infrastructure_failure'; attentionRequired = true; break;
    }
    if (feedback?.status === 'blocked' || stats.pendingTest?.status === 'blocked'
      || (['failed', 'cancelled'].includes(stats.pendingTest?.status) && !stats.pendingTest?.candidate)) {
      reason = feedback?.reason || stats.pendingTest?.error?.code || 'test_not_continuable';
      attentionRequired = true; break;
    }
    if (feedbackSeen.size >= budget.maxEvidenceRounds) { reason = 'evidence_limit'; break; }
    if (view.actions.settleTest) {
      await invoke('settlePendingCandidate', state);
    } else if (view.actions.submitTest || view.actions.continueGeneration) {
      if (model?.status !== 'observed') throw fail('HARNESS_MODEL_UNOBSERVED', 'An actual response model is required before testing or continuing.');
      await invoke(view.actions.submitTest ? 'submitPendingCandidate' : 'continuePendingCandidate', state);
    } else if (view.actions.resume && !state.agent?.runId && !state.missionBudgetStartedAt) {
      await invoke('resumeMission', state);
    } else if (view.terminal || view.needsHuman || (terminal(state.agent?.status) && !stats.pendingValidation)) {
      reason = view.needsHuman ? 'human_action_required' : view.failure?.code || stats.loopStatusReason || 'mission_terminal';
      attentionRequired = Boolean(view.needsHuman);
    } else if (stats.loopStatus === 'stopped' || stats.loopStatus === 'paused_budget' || view.actions.newAttempt) {
      reason = stats.loopStatusReason || 'original_budget_or_stop';
    } else {
      await sleep(Math.min(1000, Math.max(1, budget.deadlineMs - now())));
    }
  }
  return { stopReason: reason, stopFailure, attentionRequired, observedModel, feedbackCount: feedbackSeen.size,
    executionResources: pendingMissionResources(lastState).map(({ kind, id, snapshot }) => ({ kind, id, status: snapshot.status, release: snapshot.resourceRelease || null })) };
}
