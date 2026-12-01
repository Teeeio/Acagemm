import { canonicalJson } from '../execution-package-contract.mjs';
import { assertPendingFeedbackContract } from '../pending-feedback.mjs';
import { assertMissionContinuationOwner, prepareMissionContinuation, applyMissionContinuation } from '../mission-continuation.mjs';

const fail = (code, message) => Object.assign(new Error(message), { code, status: 409 });
const resultFor = intent => ({ missionId: intent.mission.id, origin: intent.origin, started: false });

export const createMissionContinuationCommands = ({ missionState, readPendingCandidate, readBestCandidate, readTask, workspace,
  assertCreationAllowed = () => {}, bindExperiment, now = () => new Date() }) => ({
  'mission-goal-continuation': {
    tracksEffects: true,
    keyFor: (_state, body) => `mission-continuation:${body.missionId}:${body.requestId}`,
    isApplied: (state, payload) => state.missions.some(item => item.id === payload?.mission?.id
      && canonicalJson(item.continuationOrigin) === canonicalJson(payload.origin)),
    plan: async ({ state, body, effectId }) => {
      const parent = assertMissionContinuationOwner(state, body.missionId, body.expectedSemanticDigest);
      await assertCreationAllowed({ state, mission: parent });
      let bundle, reference, initialSource;
      if (state.currentBest?.frozenCandidate?.reference) {
        reference = state.currentBest.frozenCandidate.reference;
        if (reference.manifestDigest !== body.manifestDigest) throw fail('MISSION_CONTINUATION_SOURCE_CHANGED', '最佳候选已变化，请重新打开目标编辑。');
        const document = await readBestCandidate(state, parent.id);
        bundle = document.bundle; initialSource = 'current-best';
      } else {
        reference = state.iterationStats?.pendingValidation;
        if (parent.executionMode !== 'generate-only' || reference?.manifestDigest !== body.manifestDigest) throw fail('MISSION_CONTINUATION_SOURCE_UNAVAILABLE', '原任务没有可核验的最佳候选或冻结候选，不能自动续接。');
        bundle = await readPendingCandidate(reference);
        assertPendingFeedbackContract(state, bundle); initialSource = 'frozen-candidate';
      }
      for (const receipt of [state.iterationStats?.pendingTest?.baseline, state.iterationStats?.pendingTest?.candidate]) {
        if (!receipt?.taskId) continue;
        const task = await readTask(receipt.taskId);
        if (task?.payload?.missionId !== parent.id || task.payload.requestId !== receipt.runId
          || !['completed', 'failed', 'cancelled'].includes(task.status) || task.resourceRelease?.confirmed !== true
          || task.dispatchClaim || task.cancelClaim) throw fail('MISSION_CONTINUATION_RESOURCE_ACTIVE', '原候选的测试回执尚未结束或未确认释放资源。');
      }
      const intent = prepareMissionContinuation(state, bundle, reference, body, { missionState,
        missionId: `MIS_CONT_${effectId.slice(7).toUpperCase()}`, initialSource, now: now().toISOString() });
      if (bindExperiment) intent.mission.experiment = await bindExperiment({ state, mission: intent.mission });
      return intent;
    },
    prepare: async ({ intent, runEffect }) => ({ payload: { ...intent, workspaceReceipt: await runEffect(() => workspace.prepare(intent)) }, result: resultFor(intent) }),
    recover: async ({ intent }) => {
      const receipt = await workspace.inspect(intent);
      return receipt ? { status: 'prepared', prepared: { payload: { ...intent, workspaceReceipt: receipt }, result: resultFor(intent) } }
        : { status: 'not_started' };
    },
    validateApply: async ({ payload }) => {
      const receipt = await workspace.inspect(payload);
      if (!receipt || receipt.head !== payload.workspaceReceipt.head) throw fail('MISSION_CONTINUATION_WORKSPACE_CHANGED', '续接工作区已变化，原任务和双方文件均已保留。');
    },
    apply: (state, payload) => applyMissionContinuation(state, payload, missionState),
  },
});
