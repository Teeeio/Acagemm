import { assertFreshPausedDraft, assertDraftTestSpec } from './run-service.mjs';
import { assertMissionExecutionNotRetired, assertResourcesReleased } from '../cancellation-contract.mjs';
import { assertReferencePreparationAdmission, buildReferencePreparationSource, REFERENCE_PREPARATION_SCHEMA,
  REFERENCE_PREPARATION_BUDGET_MS } from '../reference-preparation.mjs';
import { canonicalSemanticJson } from '../semantic-snapshot.mjs';
import { appendRuntimeEvent } from '../runtime-events.mjs';
import { buildPerformanceBaselineSelection, PERFORMANCE_BASELINE_POLICY } from '../performance-baseline.mjs';

const error = (code, message) => Object.assign(new Error(message), { code, status: 409, retryable: false });
const active = state => state.missions?.find(item => item.id === state.activeMissionId);
const same = (left, right) => canonicalSemanticJson(left) === canonicalSemanticJson(right);
const assertAdmission = (state, body) => {
  const mission = active(state);
  assertMissionExecutionNotRetired(state);
  assertResourcesReleased(state);
  assertFreshPausedDraft(state, mission, { allowPreparationRetry: false });
  assertDraftTestSpec(state, mission);
  return { mission, ...assertReferencePreparationAdmission(state, mission, body) };
};

export const createReferencePreparationCommands = ({ agentRuntime, artifactDirForMission, mkdir, path, newId,
  readBaselineEnvironment = async () => null,
  now = () => new Date().toISOString(), appendEvent = appendRuntimeEvent } = {}) => {
  if (typeof agentRuntime?.startBaselineMaterialization !== 'function' || ![artifactDirForMission, mkdir, newId, now, appendEvent].every(value => typeof value === 'function')
    || typeof path?.join !== 'function') throw new TypeError('Reference commands require existing runtime, workspace, ID, clock and event ports.');
  return {
    'prepare-semantic-reference': {
      tracksEffects: true,
      scopeFor: () => 'mission-runtime',
      keyFor: (state, body) => `prepare-semantic-reference:${state.activeMissionId}:${body.requestId}`,
      isApplied: (state, payload) => Boolean(payload?.materializer?.runId
        && state.baseline?.materializer?.runId === payload.materializer.runId
        && same(state.baseline.materializer.preparation?.binding, payload.materializer.preparation?.binding)),
      prepare: async ({ state, body, intent, recordIntent, runEffect, commandId, effectId }) => {
        const { mission, snapshot, testSpec, previousPreparation } = assertAdmission(state, body);
        let frozen = intent;
        if (!frozen) {
          const runId = `reference_${String(newId()).replace(/[^A-Za-z0-9_-]/gu, '')}`;
          if (!/^reference_[A-Za-z0-9_-]{1,118}$/u.test(runId)) throw error('REFERENCE_PREPARATION_ID_INVALID', 'The host supplied an invalid preparation run identity.');
          if ([state.baseline?.materializer?.runId, ...(previousPreparation?.history || []).map(attempt => attempt.runId)].includes(runId))
            throw error('REFERENCE_PREPARATION_ID_INVALID', 'Reference attempts must retain distinct host run identities and directories.');
          const startedAt = new Date(now()).toISOString();
          const workspace = path.join(await artifactDirForMission(mission.id, mission.repository, mission.projectRoot), 'reference-preparation', runId);
          const environment = await readBaselineEnvironment({ state, mission });
          const binding = { schemaVersion: REFERENCE_PREPARATION_SCHEMA, missionId: mission.id, projectId: mission.projectId || null,
            requestId: body.requestId, runId, workspace, commandId, effectId,
            performanceBaselinePolicy: PERFORMANCE_BASELINE_POLICY,
            performanceBaselineSelection: buildPerformanceBaselineSelection({ mission, snapshot, environment }),
            expectedSemanticDigest: snapshot.digest, expectedSnapshotVersion: snapshot.version,
            expectedTestSpecDigest: body.expectedTestSpecDigest, startedAt,
            ...(body.continueOnReady === true ? { continueOnReady: true } : {}),
            deadlineAt: new Date(Date.parse(startedAt) + REFERENCE_PREPARATION_BUDGET_MS).toISOString() };
          const previous = state.baseline?.materializer;
          const history = previousPreparation ? [...(previousPreparation.history || []), { ...structuredClone(previous),
            preparation: { ...structuredClone(previousPreparation), history: [] } }] : [];
          const preparation = { schemaVersion: REFERENCE_PREPARATION_SCHEMA, binding, snapshot: structuredClone(snapshot),
            testSpec: structuredClone(testSpec), history, confirmation: null,
            ...(body.continueOnReady === true ? { continuation: { status: 'pending' } } : {}) };
          frozen = { preparation, source: buildReferencePreparationSource(mission, binding, snapshot, testSpec), matrix: structuredClone(state.testMatrix) };
          await recordIntent(frozen);
        }
        const binding = frozen.preparation?.binding;
        if (binding?.commandId !== commandId || binding.effectId !== effectId || binding.requestId !== body.requestId
          || binding.expectedSemanticDigest !== snapshot.digest || binding.expectedSnapshotVersion !== snapshot.version
          || binding.expectedTestSpecDigest !== body.expectedTestSpecDigest || !same(frozen.matrix, state.testMatrix)
          || (binding.continueOnReady === true) !== (body.continueOnReady === true)
          || !same(frozen.preparation.snapshot, snapshot) || !same(frozen.preparation.testSpec, testSpec)
          || !same(frozen.source, buildReferencePreparationSource(mission, binding, snapshot, testSpec)))
          throw error('REFERENCE_PREPARATION_INTENT_MISMATCH', 'The retained preparation intent does not match its original host contract.');
        const clone = structuredClone(state);
        await runEffect(() => mkdir(binding.workspace, { recursive: true }));
        await runEffect(() => agentRuntime.startBaselineMaterialization({ state: clone, mission: structuredClone(mission),
          source: structuredClone(frozen.source), matrix: structuredClone(frozen.matrix), workspace: binding.workspace,
          requestedRunId: binding.runId, preparationBinding: structuredClone(binding) }));
        const materializer = clone.baseline?.materializer;
        if (!materializer || materializer.runId !== binding.runId || materializer.missionId !== mission.id
          || materializer.materializationDir !== binding.workspace)
          throw error('REFERENCE_PREPARATION_START_MISMATCH', 'Materializer startup did not return the original run and isolated workspace.');
        materializer.preparation = structuredClone(frozen.preparation);
        return { payload: { materializer, source: frozen.source, matrix: frozen.matrix }, result: { runId: binding.runId } };
      },
      validateApply: ({ state, payload, commandId, effectId }) => {
        const binding = payload?.materializer?.preparation?.binding;
        if (!binding || binding.commandId !== commandId || binding.effectId !== effectId)
          throw error('REFERENCE_PREPARATION_PAYLOAD_INVALID', 'Preparation replay requires the original command binding.');
        const admitted = assertAdmission(state, { requestId: binding.requestId, expectedSemanticDigest: binding.expectedSemanticDigest,
          expectedSnapshotVersion: binding.expectedSnapshotVersion, expectedTestSpecDigest: binding.expectedTestSpecDigest,
          ...(binding.continueOnReady === true ? { continueOnReady: true } : {}) });
        if (!same(payload.materializer.preparation.snapshot, admitted.snapshot) || !same(payload.matrix, state.testMatrix)
          || !same(payload.source, buildReferencePreparationSource(admitted.mission, binding, admitted.snapshot, admitted.testSpec)))
          throw error('REFERENCE_PREPARATION_PAYLOAD_INVALID', 'Preparation replay cannot replace the frozen semantics or test specification.');
      },
      apply: (state, payload) => {
        state.baseline = { ...state.baseline, source: structuredClone(payload.source), oracleRunPy: null,
          materializer: structuredClone(payload.materializer),
          sourcePolicy: { ...state.baseline.sourcePolicy, requireAuthority: false, requireSingleFileExpansion: true, allowAgentSemantic: true, allowGeneratedV0: false },
          resolution: { ...state.baseline.resolution, status: 'materializing', strategy: 'semantic_preparation', attemptedAuthority: false,
            skippedAuthority: true, skippedAuthorityReason: 'Explicit preparation from the frozen Mission semantics; no upstream authority is claimed.',
            reason: 'Independent reference preparation is running; the Mission remains paused.', resolvedAt: null } };
        appendEvent(state, 'baseline.semantic_reference_preparation_started', { missionId: state.activeMissionId,
          requestId: payload.materializer.preparation.binding.requestId, runId: payload.materializer.runId,
          binding: structuredClone(payload.materializer.preparation.binding), baselineMeasured: false, hardwareQualified: false },
        { kind: 'baseline', mode: 'agent-semantic' });
      },
      // Once a provider effect starts, missing receipts remain the original
      // journal recovery barrier. Replaying a prepared payload never restarts it.
    },
  };
};
