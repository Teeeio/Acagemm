import { assertGenerationStartBudget } from '../generation-preparation.mjs';
import { ensureRoundBudgetStarted } from '../round-budget-contract.mjs';
import { remainingMissionBudgetMs, isCollectedEvidenceRound } from '../iteration-loop.mjs';
import { validateExperienceContext } from '../experience-contract.mjs';
import { captureGenerationOrigin } from '../generation-origin.mjs';
import { metadataRepairMatchesContext } from '../candidate-generation/index.mjs';
import { selectIterationResume } from '../agent-session.mjs';

export const createAgentRoundService = ({ resetMissionRunState, resetMissionWorkspace, createWorkspaceCheckpoint, startAgentRun, appendRuntimeEvent, isManagedWorkspaceRuntimeMode, agentRuntime, roundExperience, nowMs, assertTargetReady = async () => {}, assertCpuGenerationReady = null }) => {
  if (!resetMissionRunState || !resetMissionWorkspace || !createWorkspaceCheckpoint || !startAgentRun || !appendRuntimeEvent || typeof isManagedWorkspaceRuntimeMode !== 'function' || !agentRuntime) throw new TypeError('Agent round service dependencies are required.');
  if (typeof roundExperience?.prepare !== 'function' || typeof roundExperience?.collect !== 'function') throw new TypeError('roundExperience.prepare and collect are required.');
  if (typeof nowMs !== 'function') throw new TypeError('nowMs must be an injected millisecond clock.');
  const startRound = async ({ state, mission, goal, workspace, runtimeMode, advisory = null, metadataRepair = null, candidateGenerationOnly = false, agentBudgetMs = null, referenceStart = null }) => {
    const suppliedRepair = metadataRepair ?? state.agent?.candidateValidation?.metadataRepair ?? null;
    if (suppliedRepair && (state.activeMissionId !== mission.id || !metadataRepairMatchesContext({
      metadataRepair: suppliedRepair, mission, roundBudget: state.iterationStats?.roundBudget,
      planningContext: state.agent?.planningContext ?? null,
    }))) throw Object.assign(new Error('Candidate metadata repair does not match this Mission and active round.'),
      { code: 'CANDIDATE_METADATA_REPAIR_CONTEXT_MISMATCH', status: 409, retryable: false });
    // Freeze before reset clears admission state. This advisory grants only
    // read-only metadata recovery; runtime rechecks the original source bytes.
    const repair = suppliedRepair ? structuredClone(suppliedRepair) : null;
    const repairCheckpoints = repair ? structuredClone(state.workflowRecovery?.checkpoints || []) : null;
    const repairGenerationOrigin = repair ? structuredClone(state.agent?.generationOrigin || null) : null;
    const resume = selectIterationResume({ state, mission, runtimeMode, workspace });
    const initialCpuGeneration = candidateGenerationOnly && !isCollectedEvidenceRound(state);
    if (initialCpuGeneration) {
      if (typeof assertCpuGenerationReady !== 'function') throw Object.assign(
        new Error('CPU generation requires a resolved round with terminal experience collection.'),
        { code: 'CANDIDATE_GENERATION_COLLECTION_REQUIRED', status: 409, retryable: false });
      await assertCpuGenerationReady({ state, mission });
    }
    const preparationStartedAt = new Date(nowMs()).toISOString();
    const budgetInput = () => ({ state, mission, nowMs: nowMs(), runtimeMode,
      metadataOnly: Boolean(repair), preparationStartedAt, agentBudgetMs });
    ensureRoundBudgetStarted(structuredClone(state), { nowMs: nowMs() });
    assertGenerationStartBudget(budgetInput());
    if (!repair && !candidateGenerationOnly) await assertTargetReady({ state, mission, refresh: false });
    const ensureBudget = () => {
      const budget = ensureRoundBudgetStarted(state, { nowMs: nowMs() }).roundBudget;
      const remaining = remainingMissionBudgetMs(state, { nowMs: nowMs() });
      if (!Number.isFinite(remaining) || remaining <= 0) throw Object.assign(new Error('Mission budget exhausted before Agent start'), { code: 'ROUND_EXPERIENCE_BUDGET_EXCEEDED', status: 409 });
      return budget;
    };
    const roundBudget = ensureBudget();
    const remaining = () => Math.min(3000, Date.parse(ensureBudget().deadlineAt) - nowMs(), remainingMissionBudgetMs(state, { nowMs: nowMs() }));
    let experienceContext;
    if (repair) {
      experienceContext = structuredClone(state.iterationStats?.roundExperience ?? null);
    } else {
      if (!candidateGenerationOnly) {
        if (roundExperience.preflightCollection) await roundExperience.preflightCollection({ state, mission });
        ensureBudget();
        await roundExperience.collect({ state, mission, timeoutMs: remaining() });
        ensureBudget();
      }
    }
    // A resolved prior round must enter retrieval as the latest committed facts.
    // Initial CPU generation has no prior test and retains its post-read source check.
    if (!initialCpuGeneration && !repair) resetMissionRunState(state, goal, { referenceFixture: runtimeMode === 'reference-fixture' });
    let roundFacts = structuredClone(state.iterationStats?.roundFacts || null);
    if (!repair) {
      try {
        experienceContext = await roundExperience.prepare({ state, mission, roundId: roundBudget.roundId, timeoutMs: remaining() });
      } catch (error) {
        const status = state.iterationStats?.roundExperienceStatus;
        if (status?.status === 'failed' && status.missionId === mission.id && status.roundId === roundBudget.roundId) {
          appendRuntimeEvent(state, 'generation.experience_read_failed', structuredClone(status), { kind: 'policy', mode: 'client' });
        }
        throw error;
      }
    }
    // 本轮 prepare 后立即深拷贝选择清单 sidecar，避免后续 Agent effect 改动状态或 runtime 返回
    // 另一个 state 对象时丢失；返回时与本轮 context 一起透传，且不与状态共享可变引用。
    const roundExperienceSelection = structuredClone(state.iterationStats?.roundExperienceSelection ?? null);
    ensureBudget();
    validateExperienceContext(experienceContext, { projectId: mission.projectId, missionId: mission.id, roundId: roundBudget.roundId });
    if (initialCpuGeneration || repair) {
      if (initialCpuGeneration) await assertCpuGenerationReady({ state, mission });
      resetMissionRunState(state, goal, { referenceFixture: runtimeMode === 'reference-fixture' });
      roundFacts = structuredClone(state.iterationStats?.roundFacts || null);
    }
    if (!repair && runtimeMode === 'reference-fixture') await resetMissionWorkspace(state.activeMissionId);
    let checkpoint = null;
    if (repair) {
      // A checkpoint taken now would include the candidate Diff and make its
      // unchanged source appear empty during metadata-only re-admission.
      state.workflowRecovery = { ...(state.workflowRecovery || {}), checkpoints: repairCheckpoints };
      checkpoint = repairCheckpoints.at(-1) || null;
    } else if (isManagedWorkspaceRuntimeMode(runtimeMode)) {
      checkpoint = await createWorkspaceCheckpoint(state.activeMissionId, 'agent-run-baseline');
      state.workflowRecovery = { ...(state.workflowRecovery || {}), checkpoints: [...(state.workflowRecovery?.checkpoints || []), checkpoint].slice(-5) };
    }
    ensureBudget();
    const preparationCompletedAt = new Date(nowMs()).toISOString();
    const generationOrigin = repair ? repairGenerationOrigin : captureGenerationOrigin({ state, mission, checkpoint, goal, capturedAt: preparationCompletedAt });
    assertGenerationStartBudget(budgetInput());
    const runtimeRun = await agentRuntime.startRun({
      state, mission, preparationStartedAt, referenceStart, goal, ...resume, workspace, roundId: roundBudget.roundId, experienceContext,
      ...(repair ? { metadataRepair: repair } : {}),
      // 研究建议经既有不可信上下文边界进入本轮 prompt；身份校验失败会抛错并中止本次启动。
      advisory,
    });
    if (!runtimeRun.handled) {
      startAgentRun(state, goal, { reset: false });
      appendRuntimeEvent(state, 'mission.run_started', { runId: state.agent.runId, goal }, { kind: 'adapter', mode: 'reference-fixture' });
    }
    const result = runtimeRun.state || state;
    if (result.agent?.runId) result.agent = { ...result.agent, generationOrigin, preparationStartedAt, preparationCompletedAt };
    if (repair) result.workflowRecovery = { ...(state.workflowRecovery || {}), ...(result.workflowRecovery || {}), checkpoints: structuredClone(repairCheckpoints) };
    result.iterationStats = { ...(result.iterationStats || {}), ...(repair ? state.iterationStats : {}), roundBudget: state.iterationStats.roundBudget, roundExperience: experienceContext, roundExperienceSelection: structuredClone(roundExperienceSelection), roundFacts };
    return result;
  };
  return Object.freeze({ startRound });
};
