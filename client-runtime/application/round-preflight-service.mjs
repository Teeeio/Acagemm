import { isCollectedEvidenceRound } from '../iteration-loop.mjs';
import { metadataRepairMatchesContext } from '../candidate-generation/index.mjs';

export const createRoundPreflightService = ({ settleGenerationAttemptBeforeStart, buildRuntimePreflight, assertTargetReady = async () => {}, assertCpuGenerationReady = null }) => {
  if (typeof settleGenerationAttemptBeforeStart !== 'function' || typeof buildRuntimePreflight !== 'function') throw new TypeError('Round preflight service dependencies are required.');
  const prepare = async ({ state, goal, retryMode = 'generation', metadataRepair = null, candidateGenerationOnly = false }) => {
    const mission = state.missions.find((item) => item.id === state.activeMissionId) || {};
    const repair = metadataRepair ?? state.agent?.candidateValidation?.metadataRepair ?? null;
    if (repair && !metadataRepairMatchesContext({ metadataRepair: repair, mission,
      roundBudget: state.iterationStats?.roundBudget, planningContext: state.agent?.planningContext ?? null })) {
      throw Object.assign(new Error('Candidate metadata repair does not match this Mission and active round.'),
        { code: 'CANDIDATE_METADATA_REPAIR_CONTEXT_MISMATCH', status: 409, retryable: false });
    }
    if (candidateGenerationOnly && !isCollectedEvidenceRound(state)) {
      if (typeof assertCpuGenerationReady !== 'function') throw Object.assign(
        new Error('CPU generation requires a resolved round with terminal experience collection.'),
        { code: 'CANDIDATE_GENERATION_COLLECTION_REQUIRED', status: 409, retryable: false });
      await assertCpuGenerationReady({ state, mission });
    }
    if (!repair && !candidateGenerationOnly) await assertTargetReady({ state, mission, refresh: false });
    const settlement = settleGenerationAttemptBeforeStart(state, mission, { retryMode });
    if (settlement.blocked) return { blocked: true, state, mission, preflight: null };
    const preflight = await buildRuntimePreflight(mission, { candidateGenerationOnly });
    if (!preflight.ready) return { blocked: true, state, mission, preflight };
    return { blocked: false, state, mission, preflight };
  };
  return Object.freeze({ prepare });
};
