import { wrapCandidateCommand } from '../agent-directed-iteration.mjs';
import { pendingTestIdentity } from '../pending-test-contract.mjs';
import { assertPendingFeedbackContract, settlePendingFeedback, preparePendingContinuation } from '../pending-feedback.mjs';
import { appendRuntimeEvent } from '../runtime-events.mjs';

export const createPendingFeedbackCommands = ({ runCommand, readTask, readPendingCandidate,
  verifyWorkspace, workspaceForMission, captureDiff, roundExperience, now = () => new Date() }) => {
  for (const method of ['preparePendingCollection', 'writePendingCollection', 'inspectPendingCollection']) {
    if (typeof roundExperience?.[method] !== 'function') throw new TypeError(`Pending feedback requires roundExperience.${method}.`);
  }
  const identity = (state, body) => ({ missionId: state.activeMissionId, manifestDigest: body.manifestDigest });
  const verify = async (state, body, { originalCandidate = false } = {}) => {
    const pending = pendingTestIdentity(state, identity(state, body));
    const bundle = await readPendingCandidate(pending);
    assertPendingFeedbackContract(state, bundle);
    if (state.agentDirectedEvidence) {
      const workspaceBinding = { missionId: pending.missionId, manifestDigest: pending.manifestDigest,
        candidateId: pending.candidateId, patchDigest: pending.patchDigest, files: structuredClone(pending.files), verifiedAt: now().toISOString() };
      return originalCandidate ? { workspaceBinding, originalCandidate: structuredClone(bundle.manifest.candidate) } : workspaceBinding;
    }
    const workspace = await workspaceForMission(state.activeMissionId);
    const diff = await captureDiff(workspace, { readOnly: true });
    const workspaceBinding=await verifyWorkspace(pending, { workspace, diff });
    return originalCandidate ? {workspaceBinding,originalCandidate:structuredClone(bundle.manifest.candidate)} : workspaceBinding;
  };
  const settlementView = (state, payload) => {
    const clone = structuredClone(state);
    settlePendingFeedback(clone, payload.snapshot, payload.workspaceBinding, { nowMs: Date.parse(payload.settledAt) });
    return { state: clone, mission: clone.missions.find(item => item.id === clone.activeMissionId) };
  };
  const preparedSettlement = (state, payload, collection) => {
    const view = settlementView(state, payload);
    return { payload: { ...payload, experienceCollection: collection },
      result: { feedback: { ...view.state.iterationStats.pendingFeedback, experienceCollection: collection } } };
  };
  return Object.freeze({
    'settle-pending-candidate': wrapCandidateCommand({
      tracksEffects: true,
      scopeFor: () => 'mission-runtime',
      keyFor: (state, body) => `pending-feedback:${state.activeMissionId}:${body.manifestDigest}`,
      isApplied: (state, payload) => state.iterationStats?.pendingFeedback?.manifestDigest === payload?.manifestDigest,
      prepare: async ({ state, body, intent, recordIntent, runEffect }) => {
        const verified = await verify(state, body, {originalCandidate:true});
        const workspaceBinding=verified.workspaceBinding;
        const preparationOnly = state.iterationStats.pendingTest?.status === 'preparation_rejected' || intent?.preparationOnly === true;
        const payload = intent?.feedbackPayload || { manifestDigest: body.manifestDigest,
          snapshot: preparationOnly ? null : await readTask(state.benchmark.testTaskId), workspaceBinding, settledAt: now().toISOString() };
        const view = settlementView(state, payload);
        if (preparationOnly || payload.snapshot?.result?.status === 'screened_out'
          || state.agentDirectedEvidence && state.benchmark?.purpose === 'baseline') {
          await recordIntent({ feedbackPayload: payload, preparationOnly: true });
          return preparedSettlement(state, payload, null);
        }
        const plan = intent?.experiencePlan || await roundExperience.preparePendingCollection({...view,originalCandidate:verified.originalCandidate});
        await recordIntent({ feedbackPayload: payload, experiencePlan: plan });
        const write = () => roundExperience.writePendingCollection({ ...view, plan });
        const collection = plan.status === 'ready' ? await runEffect(write) : await write();
        return preparedSettlement(state, payload, collection);
      },
      recover: async ({ state, body, intent }) => {
        if (intent?.preparationOnly && intent.feedbackPayload) {
          await verify(state, body);
          return { status: 'prepared', prepared: preparedSettlement(state, intent.feedbackPayload, null) };
        }
        if (!intent?.feedbackPayload || !intent.experiencePlan) return { status: 'unknown' };
        await verify(state, body);
        const view = settlementView(state, intent.feedbackPayload);
        const observed = await roundExperience.inspectPendingCollection({ ...view, plan: intent.experiencePlan });
        if (observed.status === 'absent') return { status: 'not_started', ...(observed.progress?{progress:observed.progress}:{}) };
        if (observed.status !== 'recorded') return { status: 'unknown' };
        return { status: 'prepared', prepared: preparedSettlement(state, intent.feedbackPayload, observed.collection) };
      },
      validateApply: async ({ state, payload }) => {
        if (state.iterationStats?.pendingFeedback?.manifestDigest === payload.manifestDigest) return;
        // Recheck after preparation/restart: an old successful read cannot grant
        // ownership over edits made while the command was interrupted.
        await verify(state, payload);
      },
      apply: (state, payload) => {
        if (state.iterationStats?.pendingFeedback?.manifestDigest === payload.manifestDigest) return;
        settlePendingFeedback(state, payload.snapshot, payload.workspaceBinding, { nowMs: Date.parse(payload.settledAt) });
        if (payload.experienceCollection) {
          state.iterationStats.experienceCollection = structuredClone(payload.experienceCollection);
          state.iterationStats.pendingFeedback.experienceCollection = structuredClone(payload.experienceCollection);
          if (payload.experienceCollection.targetMismatch) {
            state.iterationStats.resolvedTargetMismatch = { ...structuredClone(payload.experienceCollection.targetMismatch),
              detectedAt: payload.settledAt };
          }
          appendRuntimeEvent(state, 'pending_candidate.experience_collected', payload.experienceCollection, { kind: 'policy', mode: 'client' });
        }
      },
    }),
    'continue-pending-candidate': {
      tracksEffects: true,
      keyFor: (state, body) => `pending-continue:${state.activeMissionId}:${body.manifestDigest}`,
      isApplied: (state, payload) => Boolean(payload?.runId) && (state.agent?.runId === payload.runId
        || state.runHistory?.some(run => run.runId === payload.runId)),
      plan: async ({ state, body, ...context }) => {
        const clone = preparePendingContinuation(state, identity(state, body), { nowMs: now().getTime() });
        return runCommand.plan({ ...context, state: clone, body: {}, admittedContinuation: true });
      },
      prepare: async ({ state, body, ...context }) => {
        await verify(state, body);
        const clone = preparePendingContinuation(state, identity(state, body), { nowMs: now().getTime() });
        const result = await runCommand.prepare({ ...context, state: clone, body: {}, admittedContinuation: true,
          verifyBeforeEffects: () => verify(state, body) });
        return { ...result, payload: { ...result.payload, continuedManifestDigest: body.manifestDigest,
          previousFeedback: structuredClone(state.iterationStats.pendingFeedback) } };
      },
      apply: (state, payload) => {
        pendingTestIdentity(state, { missionId: state.activeMissionId, manifestDigest: payload.continuedManifestDigest });
        if (!payload.preparationFailure && payload.previousFeedback?.source === 'preparation')
          state.benchmark = { status: 'idle', runId: null, testTaskId: null, result: null };
        runCommand.apply(state, payload);
        if (payload.preparationFailure) return;
        state.iterationStats = { ...state.iterationStats, pendingValidation: null, pendingTest: null, pendingFeedback: null,
          lastPendingContinuation: { ...payload.previousFeedback, nextRunId: payload.runId },
          ...(payload.previousFeedback?.experienceCollection ? { experienceCollection: structuredClone(payload.previousFeedback.experienceCollection) } : {}),
          loopStatus: 'running', loopStatusReason: null };
        appendRuntimeEvent(state, 'pending_candidate.continued', { ...payload.previousFeedback, nextRunId: payload.runId }, { kind: 'policy', mode: 'client' });
      },
    },
  });
};
