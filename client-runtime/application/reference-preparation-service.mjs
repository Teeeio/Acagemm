import { assertMissionExecutionNotRetired, assertResourcesReleased, pendingMissionResources, resourceReleaseBarrier } from '../cancellation-contract.mjs';
import { assertFreshPausedDraft, assertDraftTestSpec } from './run-service.mjs';
import { assertReferencePreparationRequest, assertReferenceConfirmationRequest, assertReferencePreparationAdmission,
  buildConfirmedPreparedReference, hasConfirmedPreparedReference, assertReferenceRevalidationAdmission } from '../reference-preparation.mjs';
import { semanticSourceDigest } from '../semantic-snapshot.mjs';
import { appendRuntimeEvent } from '../runtime-events.mjs';

const error = (code, message, status = 409) => Object.assign(new Error(message), { code, status, retryable: false });
const owner = (state, missionId) => {
  const mission = state.missions?.find(item => item.id === missionId);
  if (!mission) throw error('MISSION_NOT_FOUND', 'Mission does not exist.', 404);
  if (state.activeMissionId !== missionId) throw error('REFERENCE_PREPARATION_MISSION_NOT_ACTIVE', 'Select this Mission before preparing its reference.');
  return mission;
};
const originalRequest = (preparation, body) => preparation?.binding?.requestId === body.requestId
  && preparation.binding.expectedSemanticDigest === body.expectedSemanticDigest
  && preparation.binding.expectedSnapshotVersion === body.expectedSnapshotVersion
  && preparation.binding.expectedTestSpecDigest === body.expectedTestSpecDigest
  && (preparation.binding.continueOnReady === true) === (body.continueOnReady === true);

export const createReferencePreparationService = ({ loadState, persistState, executeCommand, journal, registry,
  revalidateMaterializer = null, guardExecutionStart = async () => {}, startRun = null, readCurrentState = null,
  now = () => new Date().toISOString(), appendEvent = appendRuntimeEvent } = {}) => {
  if (![loadState, persistState, executeCommand, now, appendEvent].every(value => typeof value === 'function') || !journal || !registry)
    throw new TypeError('Reference preparation requires state, journal, command, event and clock ports.');
  const prepare = async (missionId, body) => {
    assertReferencePreparationRequest(body);
    const loaded = await loadState(), mission = owner(loaded, missionId), preparation = loaded.baseline?.materializer?.preparation;
    assertMissionExecutionNotRetired(loaded, missionId);
    const historical = (preparation?.history || []).find(attempt => attempt.preparation?.binding?.requestId === body.requestId);
    if (historical) {
      if (!originalRequest(historical.preparation, body) || historical.preparation.binding.missionId !== missionId
        || historical.runId !== historical.preparation.binding.runId)
        throw error('REFERENCE_PREPARATION_REQUEST_CONFLICT', 'This retained request belongs to a different original preparation.');
      return { status: 'skipped_idempotent', state: loaded, result: { runId: historical.runId } };
    }
    const repeat = preparation?.binding?.requestId === body.requestId;
    if (repeat && !originalRequest(preparation, body)) throw error('REFERENCE_PREPARATION_REQUEST_CONFLICT', 'This request identity is already bound to a different original contract.');
    if (repeat && preparation.confirmation) {
      if (!hasConfirmedPreparedReference(mission, loaded.baseline?.source)) throw error('REFERENCE_PREPARATION_CONTRACT_MISMATCH', 'The retained reference confirmation is inconsistent.');
      return { status: 'skipped_idempotent', state: loaded, result: { runId: preparation.binding.runId } };
    }
    assertReferencePreparationAdmission(loaded, mission, body, { repeat });
    if (!repeat) {
      assertResourcesReleased(loaded);
      assertFreshPausedDraft(loaded, mission, { allowPreparationRetry: false });
      assertDraftTestSpec(loaded, mission);
      if (mission.executionMode !== 'generate-only') await guardExecutionStart(loaded, mission);
    }
    return executeCommand({ journal, saveState: persistState, registry, state: structuredClone(loaded),
      type: 'prepare-semantic-reference', body: structuredClone(body), expectedVersion: loaded.stateVersion });
  };
  const confirm = async (missionId, body) => {
    assertReferenceConfirmationRequest(body);
    const loaded = await loadState(), mission = owner(loaded, missionId), preparation = loaded.baseline?.materializer?.preparation;
    assertMissionExecutionNotRetired(loaded, missionId);
    assertResourcesReleased(loaded);
    assertFreshPausedDraft(loaded, mission, { allowPreparationRetry: false });
    assertDraftTestSpec(loaded, mission);
    if (preparation?.confirmation && preparation.binding?.runId === body.expectedRunId
      && preparation.binding.expectedSemanticDigest === body.expectedSemanticDigest
      && preparation.binding.expectedSnapshotVersion === body.expectedSnapshotVersion
      && preparation.confirmation.runPyDigest === body.expectedRunPyDigest && hasConfirmedPreparedReference(mission, loaded.baseline.source)) {
      return { status: 'skipped_idempotent', state: loaded, result: { runId: body.expectedRunId }, snapshot: mission.semanticSnapshot };
    }
    const confirmed = buildConfirmedPreparedReference(loaded, mission, body, { now: now() });
    appendEvent(confirmed.state, 'baseline.semantic_reference_confirmed', { missionId,
      confirmation: structuredClone(confirmed.confirmation), previousSnapshot: structuredClone(preparation.snapshot),
      baselineMeasured: false, hardwareQualified: false }, { kind: 'baseline', mode: 'agent-semantic' });
    return { status: 'applied', state: await persistState(confirmed.state), result: { runId: body.expectedRunId }, snapshot: confirmed.snapshot };
  };
  const revalidate = async (missionId, body) => {
    if (typeof revalidateMaterializer !== 'function') throw error('REFERENCE_REVALIDATION_UNAVAILABLE', 'This Runtime has no read-only reference revalidation port.');
    const loaded = await loadState(), mission = owner(loaded, missionId);
    assertMissionExecutionNotRetired(loaded, missionId);
    assertResourcesReleased(loaded);
    assertFreshPausedDraft(loaded, mission, { allowPreparationRetry: false });
    assertDraftTestSpec(loaded, mission);
    assertReferenceRevalidationAdmission(loaded, mission, body);
    const next = structuredClone(loaded), previous = loaded.baseline.materializer;
    let result = null, failure = null;
    try { result = await revalidateMaterializer({ state: structuredClone(loaded), mission: structuredClone(mission) }); }
    catch (cause) { failure = { code: cause.code?.startsWith('REFERENCE_') || cause.code?.startsWith('BASELINE_') ? cause.code : 'REFERENCE_PREPARATION_RESULT_INVALID',
      message: cause.message || '原参考工件复核失败。', details: cause.details || null }; }
    if (!failure && (!result || typeof result.runPy !== 'string' || !result.runPy.trim())) {
      failure = { code: 'REFERENCE_PREPARATION_RESULT_INVALID', message: '原参考复核端口未返回完整工件。', details: null };
    }
    const at = now();
    const record = { at, runId: previous.runId, previous: { status: previous.status, phase: previous.phase,
      error: structuredClone(previous.error || null), completedAt: previous.completedAt || null,
      runPyDigest: previous.result?.runPy ? semanticSourceDigest(previous.result.runPy) : null },
      status: failure ? 'failed' : 'completed', error: structuredClone(failure), modelInvoked: false, providerStarted: false };
    const materializer = { ...structuredClone(previous), status: record.status,
      phase: failure ? '原参考工件复核未通过' : '原参考工件复核通过，可继续冻结语义校验', error: failure, result: failure ? null : result,
      revalidatedAt: at, preparation: { ...structuredClone(previous.preparation),
        revalidations: [...(previous.preparation.revalidations || []), record] } };
    next.baseline = { ...next.baseline, source: failure ? structuredClone(previous.source) : result.source, materializer,
      ...(failure ? {} : { resolution: { ...next.baseline.resolution, status: 'materialized', strategy: 'semantic_preparation',
        reused: true, attemptedAuthority: false, reason: '已复核原参考工件；未调用模型，可继续冻结语义校验，未运行正确性或性能测试。' } }) };
    const savedMission = next.missions.find(item => item.id === missionId);
    savedMission.baseline = structuredClone(next.baseline);
    for (const view of [next, savedMission]) {
      if (view.workflowFailure?.phase === 'baseline.materializer' && view.workflowFailure.details?.runId === previous.runId) view.workflowFailure = null;
    }
    appendEvent(next, failure ? 'baseline.semantic_reference_revalidation_failed' : 'baseline.semantic_reference_revalidated', {
      missionId, runId: previous.runId, revalidation: record, baselineMeasured: false, hardwareQualified: false,
    }, { kind: 'baseline', mode: 'agent-semantic' });
    return { status: 'applied', state: await persistState(next), result: { runId: previous.runId }, revalidated: true };
  };
  const advance = async ({ state, allowStart = true }) => {
    const materializer = state.baseline?.materializer, preparation = materializer?.preparation;
    if (preparation?.binding?.continueOnReady !== true || preparation.continuation?.status !== 'pending'
      || state.iterationStats?.loopStatus === 'stopped' || state.workflowRecovery?.commandRecovery?.status === 'blocked')
      return { state, changed: false };
    if (pendingMissionResources(state).length || resourceReleaseBarrier(state)) return { state, changed: false };
    const failed = ['failed', 'cancelled', 'timed_out'].includes(materializer.status);
    if (!failed && (materializer.status !== 'completed' || !allowStart)) return { state, changed: false };
    const missionId = state.activeMissionId, runId = materializer.runId;
    const saveContinuation = async (current, continuation) => {
      // Use the latest committed owner after a Run command: its journal may have
      // committed a diagnostic or started execution before its response failed.
      const next = structuredClone(current), currentPreparation = next.baseline?.materializer?.preparation;
      if (next.activeMissionId !== missionId || next.baseline?.materializer?.runId !== runId
        || currentPreparation?.binding?.runId !== runId)
        throw error('REFERENCE_CONTINUATION_STALE', 'The reference continuation no longer owns this Mission and original run.');
      currentPreparation.continuation = continuation;
      const mission = owner(next, missionId);
      mission.baseline = structuredClone(next.baseline);
      return persistState(next);
    };
    if (failed) return { state: await saveContinuation(state, { status: 'failed', completedAt: now(),
      error: materializer.error || { code: 'REFERENCE_PREPARATION_FAILED', message: '原参考准备未完成，未继续生成。' } }), changed: true };
    if (typeof startRun !== 'function' || typeof readCurrentState !== 'function')
      throw new TypeError('Automatic reference continuation requires scoped Run and latest-state ports.');
    const attemptedAt = now();
    let current = await saveContinuation(state, { status: 'attempted', attemptedAt });
    try {
      assertMissionExecutionNotRetired(current, missionId);
      const mission = owner(current, missionId), binding = preparation.binding;
      if (binding.missionId !== missionId || binding.runId !== runId)
        throw error('REFERENCE_CONTINUATION_STALE', 'Automatic continuation must retain the original Mission and reference run.');
      if (!hasConfirmedPreparedReference(mission, current.baseline.source))
        assertReferencePreparationAdmission(current, mission, { requestId: binding.requestId,
          expectedSemanticDigest: binding.expectedSemanticDigest, expectedSnapshotVersion: binding.expectedSnapshotVersion,
          expectedTestSpecDigest: binding.expectedTestSpecDigest, continueOnReady: true }, { repeat: true });
      const outcome = await startRun({ state: current, missionId, goal: mission.goal });
      if (outcome?.result?.status === 'conflict') throw error('STATE_VERSION_CONFLICT', 'The original reference start conflicted; refresh before continuing.');
      current = outcome?.result?.state || outcome?.payload?.state;
      if (!current) throw error('REFERENCE_CONTINUATION_RESULT_INVALID', 'Run did not return a committed Mission state.');
      return { state: await saveContinuation(current, { status: 'started', attemptedAt, completedAt: now(),
        runId: current.agent?.runId || null, armed: outcome?.payload?.armed === true }), changed: true };
    } catch (cause) {
      current = await readCurrentState();
      const pending = typeof journal.entriesAfter === 'function'
        && (await journal.entriesAfter(Number(current.commandJournalSeq || 0))).some(entry => entry.missionId === missionId
          && (['preparing', 'prepared'].includes(entry.status)
            || entry.status === 'failed' && entry.failurePhase === 'apply' && entry.effectStarted));
      // Do not advance stateVersion while an uncommitted command still owns its
      // original recovery version. The durable attempted marker already prevents
      // a second automatic start; ordinary journal recovery owns the outcome.
      if (pending) throw cause;
      return { state: await saveContinuation(current, { status: 'failed', attemptedAt, completedAt: now(),
        error: { code: cause.code || 'REFERENCE_CONTINUATION_FAILED', message: cause.message || '原参考校验后的启动未通过。',
          details: cause.details || null } }), changed: true };
    }
  };
  return Object.freeze({ prepare, confirm, revalidate, advance });
};
