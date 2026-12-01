// Public 03 module surface. Provider and filesystem effects stay behind the
// application-injected ports; only pure prompt/admission/classification
// functions are exported.
export { buildCandidateGenerationPrompt } from './prompt.mjs';
export {
  candidateWorkspaceRequirements,
  finalizeCandidateAdmission,
  inspectCandidateDiff,
} from './admission.mjs';
export {
  CANDIDATE_GENERATION_PATH,
  CANDIDATE_OUTCOME,
  CANDIDATE_PARSE_CLASSIFICATION,
  classifyEmptyCandidateOutcome,
  classifyParsedCandidateGeneration,
  describeGenerationPath,
  editToolSignal,
} from './classification.mjs';

export { buildCandidateMetadataRepair, metadataRepairMatchesContext } from './iteration-plan.mjs';

export { ITERATION_PLAN_CONSTRAINTS, AGENT_DIRECTED_CANDIDATE_SCHEMA, AGENT_DIRECTED_CANDIDATE_CONSTRAINTS,
  normalizeIterationPlan, validateIterationPlan } from './iteration-plan.mjs';
export { observeCandidateSource, observeWorkspaceDiff, sourceObservationMatches } from './source-observation.mjs';

export { selectReferenceCandidateStart, selectMeasuredCandidateParent } from './history.mjs';
