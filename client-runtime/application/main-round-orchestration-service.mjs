import { metadataRepairMatchesContext } from '../candidate-generation/index.mjs';

export const createMainRoundOrchestrationService = ({ agentRuntime, preflight, recovery, artifactGuard, agentRound, appendRuntimeEvent, addAuditEvent }) => {
  // advisory：本轮要交付的研究建议材料（已通过价值筛选、已绑定身份与 digest）。
  // injection：该材料的交付身份；preflight 阻止启动或启动抛错时原样保留在 state，
  // 由迭代循环裁决为 deferred/uncertain，绝不在这里静默消费掉材料。
  const start = async ({ state, goal, retryMode = 'generation', advisory = null, injection = null, candidateGenerationOnly = false }) => {
    const missionBeforePreflight = state.missions?.find(item => item.id === state.activeMissionId) || {};
    const repair = state.agent?.candidateValidation?.metadataRepair ?? null;
    if (repair && !metadataRepairMatchesContext({ metadataRepair: repair, mission: missionBeforePreflight,
      roundBudget: state.iterationStats?.roundBudget, planningContext: state.agent?.planningContext ?? null })) {
      throw Object.assign(new Error('Candidate metadata repair does not match this Mission and active round.'),
        { code: 'CANDIDATE_METADATA_REPAIR_CONTEXT_MISMATCH', status: 409, retryable: false });
    }
    const metadataRepair = repair ? structuredClone(repair) : null;
    const runtimeDescriptor = await agentRuntime.describe();
    const prepared = await preflight.prepare({ state, goal, retryMode, candidateGenerationOnly, ...(metadataRepair ? { metadataRepair } : {}) });
    if (prepared.blocked) {
      if (injection) {
        appendRuntimeEvent(state, 'research.advisory_preflight_blocked', {
          noteId: injection.noteId, digest: injection.digest, reason: 'preflight_blocked',
        }, { kind: 'research', mode: 'policy' });
      }
      return state;
    }
    const { mission, preflight: runtimePreflight } = prepared;
    const workspace = runtimePreflight.workspace;
    const rollback = await recovery.restoreRejectedRound({ state, mission, workspace, runtimeMode: runtimeDescriptor.mode,
      ...(metadataRepair ? { metadataRepair } : {}) });
    const referenceStart = typeof recovery.restoreReferenceStart === 'function'
      ? await recovery.restoreReferenceStart({ state, mission, workspace, runtimeMode: runtimeDescriptor.mode, metadataRepair }) : null;
    artifactGuard.assertReady({ mission, state });
    if (rollback) {
      state.workflowRecovery = { ...(state.workflowRecovery || {}), lastRecovery: { type: 'round_rollback', ...rollback } };
      appendRuntimeEvent(state, 'workflow.round_rolled_back', rollback, { kind: 'recovery', mode: 'client' });
      addAuditEvent(state, '未采纳候选已回退', `${rollback.candidateId || 'candidate'} · ${rollback.checkpointId} · workspace clean`, 'warning', 'History');
    }
    return agentRound.startRound({ state, mission, goal, workspace, runtimeMode: runtimeDescriptor.mode, agentBudgetMs: runtimeDescriptor.mainAgentBudgetMs, referenceStart, advisory, candidateGenerationOnly,
      ...(metadataRepair ? { metadataRepair } : {}) });
  };

  return Object.freeze({ start });
};
