import { assertSemanticSnapshot, createSemanticSnapshot, freezeSemanticSnapshot } from '../semantic-snapshot.mjs';
import { assertMissionExecutionNotRetired, assertResourcesReleased } from '../cancellation-contract.mjs';
import { createIdleAgent, createIterationStats, createResearchAgentState } from '../mission-state-shapes.mjs';
import { createBaselineRequirementState, createDecisionReviewState } from '../evidence-state.mjs';
import { createKnowledgeMaintenanceState } from '../knowledge-state.mjs';
import { emptyTokenUsage } from '../token-usage.mjs';
import { assertFreshPausedDraft, assertDraftTestSpec } from './run-service.mjs';
import { buildDeclaredIndependentArtifact } from './baseline-service.mjs';
import { isStrictZeroSourceMission } from '../baseline-resolver.mjs';
import { isFixedOperatorMission } from '../fixed-operator-profiles.mjs';

const owns = (value, key) => Boolean(value && Object.hasOwn(value, key));
// Compare initial plain data without a runtime adapter or JSON serialization.
// Missing keys, undefined, sparse slots and non-finite scalars stay distinct.
const sameInitialData = (left, right, leftPath = new Set(), rightPath = new Set()) => {
  if (typeof left !== typeof right) return false;
  if (left === null || right === null || typeof left !== 'object') {
    return !['function', 'symbol', 'bigint'].includes(typeof left) && Object.is(left, right);
  }
  const prototype = Object.getPrototypeOf(left);
  if (Array.isArray(left) !== Array.isArray(right) || prototype !== Object.getPrototypeOf(right)
    || !(prototype === Object.prototype || prototype === null || Array.isArray(left) && prototype === Array.prototype)
    || leftPath.has(left) || rightPath.has(right)) return false;
  const leftKeys = Reflect.ownKeys(left), rightKeys = Reflect.ownKeys(right);
  if (leftKeys.length !== rightKeys.length) return false;
  leftPath.add(left); rightPath.add(right);
  try {
    return leftKeys.every(key => {
      if (typeof key !== 'string' || !Object.hasOwn(right, key)) return false;
      const a = Object.getOwnPropertyDescriptor(left, key), b = Object.getOwnPropertyDescriptor(right, key);
      return owns(a, 'value') && owns(b, 'value') && a.enumerable === b.enumerable
        && sameInitialData(a.value, b.value, leftPath, rightPath);
    });
  } finally { leftPath.delete(left); rightPath.delete(right); }
};
const initialValue = (view, key, value) => owns(view, key) && sameInitialData(view[key], value);
const emptyArrays = ['candidateEvaluations', 'runHistory', 'researchNotes', 'knowledgeDrafts',
  'failureRecords', 'publishedAssets', 'knowledgeReferences', 'runtimeEvents'];
const executionMarkers = ['attemptOrigin', 'reviewedCandidate', 'reviewedFeedback', 'pendingValidation',
  'pendingTest', 'pendingFeedback', 'roundExperience', 'roundExperienceSelection', 'experienceCollection',
  'generationOrigin', 'generationPreparation', 'generationPreparationFailure', 'targetAdmission', 'sourceOrigin', 'roundFacts'];

// These are the existing createMission/initial-domain facts, not an inference
// that a missing run means "never executed". Extra lifecycle fields fail closed.
const initialRuntimeView = (view, mission) => {
  const baseline = view?.baseline, recovery = view?.workflowRecovery;
  if (!baseline || !recovery || typeof recovery.worktree?.path !== 'string' || !recovery.worktree.path) return false;
  const initialBaseline = createBaselineRequirementState({ required: baseline.required, kind: baseline.kind,
    description: baseline.description, sourcePolicy: baseline.sourcePolicy });
  const initialRecovery = { worktree: { id: `workspace.${mission.id}`, candidateId: null,
    path: recovery.worktree.path, status: 'clean' }, checkpoints: [], lastRecovery: null, invalidatedArtifacts: [] };
  return emptyArrays.every(key => initialValue(view, key, []))
    && executionMarkers.every(key => !owns(view, key))
    && initialValue(view, 'agent', createIdleAgent(mission.id, mission.goal))
    && initialValue(view, 'researchAgent', createResearchAgentState())
    && initialValue(view, 'baseline', initialBaseline)
    && initialValue(view, 'benchmark', { status: 'idle', progress: 0, runId: null, startedAt: null, durationMs: 2600, logs: [] })
    && initialValue(view, 'iterationStats', createIterationStats())
    && initialValue(view, 'tokenUsage', emptyTokenUsage())
    && initialValue(view, 'currentBest', { candidateId: null, version: null, value: '--', improvement: '--', status: 'empty' })
    && initialValue(view, 'patchApplied', false) && initialValue(view, 'appliedCandidateId', null)
    && initialValue(view, 'workflowFailure', null) && initialValue(view, 'workflowRecovery', initialRecovery)
    && initialValue(view, 'decisionReview', createDecisionReviewState())
    && initialValue(view, 'knowledgeMaintenance', createKnowledgeMaintenanceState('idle'))
    && Array.isArray(view.auditEvents) && view.auditEvents.length === 1
    && view.auditEvents[0]?.title === 'Mission 已切换'
    && view.auditEvents[0]?.detail === `${mission.id} · ${mission.title}`;
};

const initialMetadataFreeze = (state, mission, missionId, input) => {
  if (!mission || state.activeMissionId !== missionId || mission.id !== missionId
    || mission.status !== 'ready' || mission.stage !== 'diagnosis' || state.stage !== 'diagnosis'
    || !['iterate', 'generate-only'].includes(mission.executionMode)
    || (owns(state, 'status') && state.status !== mission.status)
    || (owns(state, 'executionMode') && state.executionMode !== mission.executionMode)
    || !initialValue(state, 'missionBudgetStartedAt', null) || !initialValue(mission, 'missionBudgetStartedAt', null)
    || !owns(mission, 'missionBudgetMs') || !initialValue(state, 'missionBudgetMs', mission.missionBudgetMs)
    || !(mission.missionBudgetMs === null || Number.isSafeInteger(mission.missionBudgetMs) && mission.missionBudgetMs > 0)
    || typeof mission.missionPaused !== 'boolean' || !initialValue(state, 'missionPaused', mission.missionPaused)
    || !mission.testMatrix?.testSpec || !initialValue(state, 'testMatrix', mission.testMatrix)
    || !input || typeof input !== 'object' || Array.isArray(input)
    || (input.snapshot != null && !sameInitialData(input.snapshot, mission.semanticSnapshot))) return false;
  const draft = mission.semanticSnapshot;
  if (draft?.schemaVersion !== 'operator-studio.semantic-snapshot/v1' || draft.status !== 'draft'
    || draft.version !== 1 || draft.missionId !== missionId || !draft.snapshotId || !draft.digest
    || !sameInitialData(draft.testSpec, mission.testMatrix.testSpec)
    || !sameInitialData(draft.correctnessContract?.testSpec, mission.testMatrix.testSpec)
    || !sameInitialData(draft.benchmarkContract?.testSpec, mission.testMatrix.testSpec.benchmark)) return false;
  try { assertSemanticSnapshot(draft); } catch { return false; }
  // selectMission historically leaves this UI mirror untouched. Accept only an
  // exact registered owner's mirror; it cannot become this Mission's semantics.
  if (state.semanticSnapshot != null && !sameInitialData(state.semanticSnapshot, draft)) {
    const owner = state.missions.find(item => item.id === state.semanticSnapshot.missionId && item.id !== missionId);
    if (!owner || !sameInitialData(owner.semanticSnapshot, state.semanticSnapshot)) return false;
  }
  if (owns(state, 'executionRetirements') && (!Array.isArray(state.executionRetirements)
    || state.executionRetirements.some(item => item?.missionId === missionId))) return false;
  if (owns(mission, 'executionRetirements')) return false;
  if (!initialRuntimeView(state, mission) || !initialRuntimeView(mission, mission)) return false;
  return ['agent', 'researchAgent', 'baseline', 'benchmark', 'iterationStats', 'tokenUsage', 'currentBest',
    'workflowRecovery', 'decisionReview', 'knowledgeMaintenance', 'auditEvents'].every(key => sameInitialData(state[key], mission[key]));
};

const notFound = () => {
  const error = new Error('Mission 不存在。');
  error.status = 404;
  error.code = 'MISSION_NOT_FOUND';
  return error;
};

const referenceError = (code, message, status = 409) => Object.assign(new Error(message), { code, status, retryable: false });
// Permit only the two existing preparation events. No execution history is
// erased to make an already used Mission look like an initial one.
const referencePreparationView = (view, mission, previous, baseline) => {
  const events = view.runtimeEvents;
  if (!Array.isArray(events) || events.length !== 2) return null;
  const [freezeEvent, declaration] = events;
  if (freezeEvent.type !== 'semantic.snapshot_frozen' || freezeEvent.missionId !== mission.id
    || freezeEvent.payload?.missionId !== mission.id || freezeEvent.payload?.snapshotId !== previous.snapshotId
    || freezeEvent.payload?.semanticDigest !== previous.digest || freezeEvent.payload?.version !== previous.version
    || freezeEvent.source?.kind !== 'semantic' || freezeEvent.source?.mode !== 'client'
    || declaration.type !== 'baseline.independent_artifact_declared' || declaration.missionId !== mission.id
    || declaration.payload?.missionId !== mission.id || declaration.source?.kind !== 'baseline'
    || declaration.source?.mode !== 'user-provided-file'
    || !sameInitialData(declaration.payload?.source, baseline.source)
    || declaration.payload?.contentDigest !== baseline.source.contentDigest
    || declaration.payload?.materializerExecuted !== false || declaration.payload?.baselineMeasured !== false
    || declaration.payload?.hardwareQualified !== false) return null;
  const audits = view.auditEvents;
  if (!Array.isArray(audits) || audits.length !== 2
    || audits[0]?.title !== '语义快照已冻结'
    || audits[0]?.detail !== `${mission.title || mission.id} · ${previous.digest}`) return null;
  return { ...view, runtimeEvents: [], auditEvents: audits.slice(1),
    baseline: createBaselineRequirementState({ required: baseline.required, kind: baseline.kind,
      description: baseline.description, sourcePolicy: baseline.sourcePolicy }) };
};

const rebindIndependentReference = (state, mission, input) => {
  const keys = ['rebindIndependentArtifact', 'expectedSnapshotDigest', 'expectedSnapshotVersion'];
  if (!input || typeof input !== 'object' || Array.isArray(input)
    || Reflect.ownKeys(input).length !== keys.length || !keys.every(key => owns(input, key))
    || input.rebindIndependentArtifact !== true || !/^sha256:[a-f0-9]{64}$/u.test(input.expectedSnapshotDigest)
    || !Number.isSafeInteger(input.expectedSnapshotVersion) || input.expectedSnapshotVersion < 1) {
    throw referenceError('SEMANTIC_REFERENCE_INPUT_INVALID', 'Reference rebinding accepts only an explicit request and the original snapshot identity.', 400);
  }
  assertMissionExecutionNotRetired(state, mission.id);
  assertResourcesReleased(state);
  assertFreshPausedDraft(state, mission, { allowPreparationRetry: false });
  assertDraftTestSpec(state, mission);
  const previous = mission.semanticSnapshot;
  if (!previous?.digest || previous.digest !== input.expectedSnapshotDigest || previous.version !== input.expectedSnapshotVersion
    || !sameInitialData(state.semanticSnapshot, previous)) {
    throw referenceError('SEMANTIC_REFERENCE_STALE', 'Both persisted semantic views must match the expected original snapshot.');
  }
  const original = assertSemanticSnapshot(previous, { requireFrozen: true });
  if (original.missionId !== mission.id || !sameInitialData(original, previous)
    || !sameInitialData(previous.testSpec, mission.testMatrix.testSpec)
    || !sameInitialData(previous.correctnessContract.testSpec, mission.testMatrix.testSpec)
    || !sameInitialData(previous.benchmarkContract.testSpec, mission.testMatrix.testSpec.benchmark)) {
    throw referenceError('SEMANTIC_REFERENCE_STALE', 'The original complete frozen contract and test specifications must agree.');
  }
  if (previous.version !== 1 || previous.correctnessContract.oracleDigest != null || previous.benchmarkContract.baselineDigest != null) {
    throw referenceError('SEMANTIC_REFERENCE_ALREADY_BOUND', 'Only an original unbound version-one reference can be explicitly bound once.');
  }
  if (isStrictZeroSourceMission(mission) || isFixedOperatorMission(mission)) {
    throw referenceError('BASELINE_ARTIFACT_DECLARATION_INVALID', 'This Mission retains its original authoritative semantic preparation path.');
  }
  const source = state.baseline?.source;
  let baseline;
  try {
    baseline = buildDeclaredIndependentArtifact(state, mission, { runPy: state.baseline?.oracleRunPy,
      source: { repository: source?.repository, commit: source?.commit, path: source?.path,
        revisionKind: source?.revisionKind, contentDigest: source?.contentDigest } });
  } catch (error) {
    if (error.code === 'BASELINE_ARTIFACT_INPUT_INVALID') throw referenceError('BASELINE_ARTIFACT_DECLARATION_INVALID', 'The persisted independent artifact is incomplete or invalid.');
    throw error;
  }
  const stateView = referencePreparationView(state, mission, previous, baseline);
  const missionView = referencePreparationView(mission, mission, previous, baseline);
  if (!sameInitialData(state.baseline, baseline) || !sameInitialData(mission.baseline, baseline)
    || !sameInitialData(state.runtimeEvents, mission.runtimeEvents) || !sameInitialData(state.auditEvents, mission.auditEvents)
    || !stateView || !missionView || !initialRuntimeView(stateView, mission) || !initialRuntimeView(missionView, mission)
    || owns(mission, 'executionRetirements') || !owns(mission, 'missionBudgetMs')
    || !initialValue(state, 'missionBudgetMs', mission.missionBudgetMs)
    || !(mission.missionBudgetMs === null || Number.isSafeInteger(mission.missionBudgetMs) && mission.missionBudgetMs > 0)) {
    throw referenceError('BASELINE_ARTIFACT_DECLARATION_INVALID', 'Only the matching initial, unmeasured independent-file declaration can bind a reference.');
  }
  const draft = structuredClone(previous);
  draft.status = 'draft';
  draft.version = previous.version + 1;
  draft.correctnessContract.oracleDigest = baseline.source.contentDigest;
  draft.benchmarkContract.baselineDigest = baseline.source.contentDigest;
  draft.digest = null;
  return { draft, previous: structuredClone(previous) };
};

export const createSemanticService = ({ loadState, persistState, guardMutation = () => {}, appendRuntimeEvent = () => {}, addAuditEvent = () => {}, semantic = { createSemanticSnapshot, freezeSemanticSnapshot } } = {}) => {
  if (typeof loadState !== 'function' || typeof persistState !== 'function') throw new TypeError('Semantic service requires state dependencies.');
  const freeze = async (missionId, input = {}) => {
    const referenceRequested = ['rebindIndependentArtifact', 'expectedSnapshotDigest', 'expectedSnapshotVersion'].some(key => owns(input, key));
    const loaded = await loadState();
    const state = referenceRequested ? structuredClone(loaded) : loaded;
    const mission = state.missions.find((item) => item.id === missionId);
    if (!mission) throw notFound();
    if (state.activeMissionId !== missionId) throw Object.assign(new Error('请先选择要冻结语义的 Mission。'), {
      status: 409, code: 'SEMANTIC_MISSION_NOT_ACTIVE',
    });
    const reference = referenceRequested ? rebindIndependentReference(state, mission, input) : null;
    if (reference) {
      // Explicit metadata-only supersession; all execution guards were checked
      // above without resuming the Mission or allocating a budget.
    } else if (initialMetadataFreeze(state, mission, missionId, input)) {
      // Metadata preparation must not resume a paused Mission or arm its clock.
      assertMissionExecutionNotRetired(state, missionId);
      assertResourcesReleased(state);
    } else guardMutation(state);
    const draft = semantic.createSemanticSnapshot({ mission, semanticDraft: input.semanticDraft || {}, snapshot: reference?.draft || input.snapshot || mission.semanticSnapshot || null });
    const frozen = semantic.freezeSemanticSnapshot(draft);
    mission.semanticSnapshot = frozen;
    mission.status = mission.status === 'ready' ? 'ready' : mission.status;
    mission.updatedLabel = '语义已冻结';
    if (state.activeMissionId === missionId) state.semanticSnapshot = structuredClone(frozen);
    appendRuntimeEvent(state, 'semantic.snapshot_frozen', { missionId, snapshotId: frozen.snapshotId, semanticDigest: frozen.digest, version: frozen.version,
      ...(reference ? { rebindIndependentArtifact: true, supersedes: { version: reference.previous.version, digest: reference.previous.digest },
        previousSnapshot: reference.previous } : {}) }, { kind: 'semantic', mode: 'client' });
    addAuditEvent(state, '语义快照已冻结', `${mission.title || missionId} · ${frozen.digest}`, 'green', 'LockKeyhole');
    return { snapshot: frozen, state: await persistState(state) };
  };
  return Object.freeze({ freeze });
};
