import { isAgentDirectedIteration } from '../agent-directed-iteration.mjs';
import { canonicalJson } from '../execution-package-contract.mjs';
import { assertResourcesReleased, pendingMissionResources } from '../cancellation-contract.mjs';
import { metadataRepairMatchesContext, selectReferenceCandidateStart, selectMeasuredCandidateParent } from '../candidate-generation/index.mjs';

export const createRoundRecoveryService = ({ isManagedWorkspaceRuntimeMode, restoreWorkspaceCheckpoint, captureDiff, createWorkspaceCheckpoint, readPendingCandidate, verifyPendingCandidateWorkspace, replaceWorkspaceDiff }) => {
  if (typeof isManagedWorkspaceRuntimeMode !== 'function' || typeof restoreWorkspaceCheckpoint !== 'function' || typeof captureDiff !== 'function') {
    throw new TypeError('Round recovery service requires runtime and workspace dependencies.');
  }
  const restoreRejectedRound = async ({ state, workspace, runtimeMode, mission = null, metadataRepair = null }) => {
    const repair = metadataRepair ?? state.agent?.candidateValidation?.metadataRepair ?? null;
    if (repair) {
      const activeMission = mission || state.missions?.find(item => item.id === state.activeMissionId) || {};
      if (activeMission.id !== state.activeMissionId || !metadataRepairMatchesContext({ metadataRepair: repair,
        mission: activeMission, roundBudget: state.iterationStats?.roundBudget,
        planningContext: state.agent?.planningContext ?? null })) {
        throw Object.assign(new Error('Candidate metadata repair does not match this Mission and active round.'),
          { code: 'CANDIDATE_METADATA_REPAIR_CONTEXT_MISMATCH', status: 409, retryable: false });
      }
      // A plan-format failure does not reject the frozen source candidate.
      // Runtime verifies its exact Diff and source set before/after read-only work.
      return null;
    }
    const checkpoint = state.workflowRecovery?.checkpoints?.at(-1) || null;
    const gate = state.decisionReview?.gate || null;
    if (!isManagedWorkspaceRuntimeMode(runtimeMode) || !checkpoint || (gate?.passed !== false && state.decisionReview?.resolution?.outcome !== 'reject')) return null;
    const recovery = await restoreWorkspaceCheckpoint(checkpoint, state.activeMissionId);
    const restoredDiff = await captureDiff(workspace);
    if (!checkpoint.stableDigest || restoredDiff.digest !== checkpoint.stableDigest) {
      const error = new Error('上一轮候选恢复后工作区未回到 baseline checkpoint，已阻止下一轮 Agent。');
      error.status = 409;
      error.code = 'ROUND_ROLLBACK_WORKSPACE_DIRTY';
      throw error;
    }
    const candidateId = state.appliedCandidateId || state.decisionReview?.candidateId || state.benchmark?.candidate?.id || null;
    const candidateDigest = state.benchmark?.candidate?.digest || (state.candidateEvaluations || []).find((item) => item.id === candidateId)?.patchDigest || null;
    return { checkpointId: checkpoint.id, candidateId, candidateDigest, workspaceClean: true, restoredAt: recovery.restoredAt };
  };

  const restoreReferenceStart = async ({ state, mission, workspace, runtimeMode, metadataRepair = null, parentBinding = null }) => {
    const repair = metadataRepair ?? state.agent?.candidateValidation?.metadataRepair ?? null;
    // The ordinary entry validates repairs; this method never changes their source.
    if (repair || !isManagedWorkspaceRuntimeMode(runtimeMode)) return null;
    const active = mission || state.missions?.find(item => item.id === state.activeMissionId) || {};
    let selectedState = state, binding = parentBinding;
    if (isAgentDirectedIteration(state)) {
      if (!binding && state.currentBest?.frozenCandidate) {
        const identity = state.currentBest.frozenCandidate.identity;
        binding = { missionId: active.id, projectId: active.projectId, candidateId: identity.candidateId,
          candidateDigest: identity.patchDigest, sourceRunId: identity.sourceRunId, manifestDigest: identity.manifestDigest,
          runId: identity.testRunId, taskId: state.currentBest.evidenceDecision.binding.taskId, queueTaskId: identity.taskId };
      }
      const record = state.iterationStats?.candidateRuns?.find(r => r.manifestDigest === binding?.manifestDigest);
      if (record) selectedState = { ...state, baseline: record.baseline };
    }
    const selection = binding ? selectMeasuredCandidateParent({ state: selectedState, mission: active, binding })
      : selectReferenceCandidateStart({ state: selectedState, mission: active });
    if (binding && selection.status !== 'selected') throw Object.assign(new Error('选择的父版本没有完整正确且已释放的原测试证据。'),
      { code: 'CANDIDATE_EXPERIMENT_PARENT_UNAVAILABLE', status: 409 });
    if (selection.status !== 'selected') {
      const original = isAgentDirectedIteration(state) && state.iterationStats?.candidateRuns?.[0]?.parentCheckpoint;
      if (!original) {
        if (isAgentDirectedIteration(state) && state.iterationStats?.candidateRuns?.length)
          throw Object.assign(new Error('缺少原始分支起点 checkpoint，不能从未测候选继续生成。'), { code: 'REFERENCE_START_CHECKPOINT_UNAVAILABLE', status: 409 });
        return { selection, restored: false, verified: false };
      }
      assertResourcesReleased(state);
      if (pendingMissionResources(state).some(resource => resource.kind !== 'test'))
        throw Object.assign(new Error('原主 Agent 尚未退出。'), { code: 'REFERENCE_START_BLOCKED', status: 409 });
      await restoreWorkspaceCheckpoint(original, active.id);
      const restored = await captureDiff(workspace, { readOnly: true });
      if (restored.digest !== original.stableDigest) throw Object.assign(new Error('原分支起点恢复后源码身份不一致。'),
        { code: 'REFERENCE_START_BINDING_MISMATCH', status: 409 });
      return { selection, restored: true, verified: false, initialCheckpointRestored: true, startingDigest: restored.digest, checkpointId: original.id,
        limitation: 'Original generation start restored; no unmeasured candidate is treated as a measured parent.' };
    }
    if (active.id !== state.activeMissionId || state.missionPaused === true
      || state.iterationStats?.loopStatus === 'stopped' || state.iterationStats?.pendingValidation)
      throw Object.assign(new Error('Reference start cannot change a paused, stopped or pending-validation Mission.'),
        { code: 'REFERENCE_START_BLOCKED', status: 409 });
    assertResourcesReleased(state);
    if (pendingMissionResources(state).some(resource => !isAgentDirectedIteration(state) || resource.kind !== 'test')) throw Object.assign(new Error('Execution resources are still active.'),
      { code: 'REFERENCE_START_BLOCKED', status: 409 });
    if (![createWorkspaceCheckpoint, readPendingCandidate, verifyPendingCandidateWorkspace, replaceWorkspaceDiff].every(port => typeof port === 'function'))
      throw Object.assign(new Error('Reference restoration ports are unavailable.'), { code: 'REFERENCE_START_PORTS_REQUIRED', status: 409 });
    // read() owns immutable-bundle validation and the Mission artifact path.
    const bundle = await readPendingCandidate(selection.frozenCandidate);
    const target = bundle?.manifest;
    if (bundle?.manifestDigest !== selection.frozenCandidate.manifestDigest || target?.missionId !== active.id
      || target?.candidateId !== selection.binding.candidateId || target?.patchDigest !== selection.binding.candidateDigest
      || target?.sourceRunId !== selection.binding.sourceRunId || target?.workspace !== workspace
      || !target.diff || target.diff.digest !== target.patchDigest)
      throw Object.assign(new Error('Frozen reference does not match its source-start selection.'),
        { code: 'REFERENCE_START_BINDING_MISMATCH', status: 409 });
    const original = await captureDiff(workspace, { readOnly: true });
    const checkpoint = await createWorkspaceCheckpoint(active.id, 'reference-start-protection');
    if (checkpoint?.missionId !== active.id || checkpoint.stableDigest !== original.digest)
      throw Object.assign(new Error('Reference protection checkpoint differs from the current Workspace.'),
        { code: 'REFERENCE_START_CHECKPOINT_MISMATCH', status: 409 });
    try {
      const replaced = await replaceWorkspaceDiff({ repository: workspace, currentDiff: original, targetDiff: target.diff });
      const restored = await captureDiff(workspace, { readOnly: true });
      const verification = await verifyPendingCandidateWorkspace(selection.frozenCandidate, { workspace, diff: restored });
      if (verification?.missionId !== active.id || verification.manifestDigest !== selection.frozenCandidate.manifestDigest
        || verification.candidateId !== selection.binding.candidateId || verification.patchDigest !== selection.binding.candidateDigest
        || canonicalJson(verification.files) !== canonicalJson(selection.frozenCandidate.files))
        throw Object.assign(new Error('Reference source verification returned a conflicting identity.'), { code: 'REFERENCE_START_BINDING_MISMATCH', status: 409 });
      return { selection, restored: replaced.changed === true, verified: true, checkpointId: checkpoint.id,
        verification, startingDigest: restored.digest, sourceFiles: structuredClone(verification.files) };
    } catch (error) {
      try {
        await restoreWorkspaceCheckpoint(checkpoint, active.id);
        // Default capture reconstitutes intent-to-add entries for restored new files.
        const recovered = await captureDiff(workspace);
        const checked = await captureDiff(workspace, { readOnly: true });
        if (recovered.digest !== original.digest || recovered.diff !== original.diff
          || checked.head !== original.head || checked.untrackedFiles?.length)
          throw new Error('Protection checkpoint did not restore the original complete Diff.');
      } catch (rollbackError) {
        throw Object.assign(new Error('Reference restoration failed and its protection checkpoint could not be verified.'),
          { code: 'REFERENCE_START_ROLLBACK_FAILED', status: 409, cause: error,
            details: { originalCode: error.code || null, rollbackCode: rollbackError.code || null, checkpointId: checkpoint.id } });
      }
      throw Object.assign(new Error('Reference restoration failed; the original checkpoint was restored and Agent start is blocked.'),
        { code: 'REFERENCE_START_RESTORE_FAILED', status: 409, cause: error,
          details: { originalCode: error.code || null, restoredOriginal: true, checkpointId: checkpoint.id } });
    }
  };

  return Object.freeze({ restoreRejectedRound, restoreReferenceStart });
};
