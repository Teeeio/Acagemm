import { bindAutomaticBestCandidate } from '../best-candidate-export.mjs';

export const createRuntimeMaintenanceService = ({ isManagedWorkspaceRuntimeMode, runKnowledgeMaintenance, runAutomaticAdoption, isMaximizeMission, refreshReferenceBenchmark, refreshReferenceAgent }) => {
  const usesReferenceRuntime = (state, runtimeMode) => runtimeMode === 'reference-fixture' && !state.agent?.runId?.startsWith('cli_');
  const project = ({ state, runtimeMode }) => {
    if (!usesReferenceRuntime(state, runtimeMode)) return { state, changed: false };
    const benchmarkBefore = JSON.stringify(state.benchmark);
    if (!state.benchmark?.testTaskId) state = refreshReferenceBenchmark(state);
    const refreshedAgent = refreshReferenceAgent(state);
    return { state: refreshedAgent.state, changed: refreshedAgent.changed || benchmarkBefore !== JSON.stringify(state.benchmark) };
  };
  const advance = ({ state, runtimeMode, projected = false }) => {
    const effectiveRuntimeMode = runtimeMode || 'unavailable';
    const referenceRuntime = usesReferenceRuntime(state, effectiveRuntimeMode);
    const usesVerifiedCodexRuntime = isManagedWorkspaceRuntimeMode(effectiveRuntimeMode) && state.agent?.runtimeKind === effectiveRuntimeMode;
    // The observation pass may commit a terminal result before its guarded
    // experience preflight/collection. Do not adopt or curate that result first.
    const collectionPending = state.benchmark?.experienceCollectionPending === true;
    const staleMockPublication = state.benchmark?.result?.environment?.liveHardware === false
      && state.knowledgeMaintenance?.status === 'completed'
      && state.publishedAssets?.some((asset) => asset.status === 'published');
    const knowledgeChanged = !collectionPending && (referenceRuntime || usesVerifiedCodexRuntime)
      && ((state.stage === 'curation' && state.knowledgeMaintenance.status === 'ready') || staleMockPublication);
    if (knowledgeChanged) state = runKnowledgeMaintenance(state);
    const referenceAutoAdoption = !collectionPending && referenceRuntime && state.stage === 'evidence' && state.benchmark?.status === 'complete' && state.decisionReview?.status !== 'awaiting_review';
    const activeMissionForAdoption = state.missions?.find((mission) => mission.id === state.activeMissionId);
    // Three-layer projects must commit the verified patch to the Iteration
    // Repository in the client runtime before policy adoption is recorded.
    const codexAutoAdoption = !collectionPending && usesVerifiedCodexRuntime
      && !activeMissionForAdoption?.projectRoot
      && state.stage === 'evidence'
      && state.benchmark?.status === 'complete'
      && state.decisionReview?.status === 'auto_ready'
      && state.decisionReview?.recommendation === 'adopt'
      && state.decisionReview?.gate?.passed === true
      && state.decisionReview?.status !== 'awaiting_review';
    const policyAutoAdopted = referenceAutoAdoption || codexAutoAdoption;
    if (policyAutoAdopted) {
      state = runAutomaticAdoption(state);
      const adoptedMission = state.missions?.find((mission) => mission.id === state.activeMissionId) || {};
      const adoptedMaximize = isMaximizeMission({ ...adoptedMission, objective: state.objective || adoptedMission.objective, goal: adoptedMission.goal });
      if (adoptedMaximize && state.knowledgeMaintenance?.status === 'ready') state = runKnowledgeMaintenance(state);
    }
    const bestSourceBound = bindAutomaticBestCandidate(state);
    const projection = projected ? { state, changed: false } : project({ state, runtimeMode: effectiveRuntimeMode });
    return { state: projection.state, changed: bestSourceBound || policyAutoAdopted || knowledgeChanged || projection.changed };
  };
  return Object.freeze({ advance, project });
};
