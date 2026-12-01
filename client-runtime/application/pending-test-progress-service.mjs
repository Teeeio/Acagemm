import { inspectGenerationStartBudget } from '../generation-preparation.mjs';
import { remainingMissionBudgetMs, inspectRoundBudget } from '../round-budget-contract.mjs';
import { pendingMissionResources, resourceReleaseBarrier } from '../cancellation-contract.mjs';
import { appendRuntimeEvent } from '../runtime-events.mjs';
import { isAgentDirectedIteration, createCandidateEvidenceView, mergeCandidateEvidenceView, inspectCandidateCapacity, reuseCandidateBaseline, prepareAgentDirectedRound } from '../agent-directed-iteration.mjs';
import { assertPendingTestAdmission } from '../pending-test-contract.mjs';

// Continue only a previously committed frozen test request. This is a step in
// the production pipeline, not a second scheduler or a generation workflow.
export const createPendingTestProgressService = ({ missionState, benchmarkProjection, executeCommand, journal, registry, persistState }) => {
  const advance = async ({ state, missionId: ownerMissionId = null, allowStart = true, allowGeneration = true }) => {
    let current = state;
    let changed = false;
    let startAvailable = allowStart;
    const ids = state.missions.filter(mission => {
      if (ownerMissionId && mission.id !== ownerMissionId) return false;
      const stats = mission.id === state.activeMissionId ? state.iterationStats : mission.iterationStats;
      const agent = mission.id === state.activeMissionId ? state.agent : mission.agent;
      return isAgentDirectedIteration(mission) ? Boolean(stats?.candidateRuns?.length || agent?.runId) : stats?.pendingTest && stats?.pendingValidation;
    }).map(mission => mission.id);
    for (const missionId of ids) {
      let view = missionId === current.activeMissionId ? current : missionState.createMissionRuntimeView(current, missionId);
      if (isAgentDirectedIteration(view)) {
        for (const original of [...(view.iterationStats.candidateRuns || [])]) {
          if (original.pendingFeedback) continue;
          const manifestDigest = original.manifestDigest;
          changed = reuseCandidateBaseline(view, manifestDigest) || changed;
          let evidence = createCandidateEvidenceView(view, manifestDigest);
          if (evidence.benchmark?.testTaskId) {
            const projected = await benchmarkProjection.project({ state: evidence });
            evidence = projected.state;
            if (projected.changed) { mergeCandidateEvidenceView(view, evidence, manifestDigest); changed = true; }
          }
          const status = evidence.iterationStats.pendingTest?.status;
          const settle = status === 'preparation_rejected' || ['results_ready', 'failed', 'cancelled'].includes(status)
            && evidence.benchmark?.resourceRelease?.confirmed === true;
          if (status && status !== 'baseline_complete' && !settle) continue;
          if (!settle && view.iterationStats.loopStatus === 'needs_human') continue;
          if (!settle) {
            try { assertPendingTestAdmission(evidence, { missionId, manifestDigest }); }
            catch (error) {
              if (['PENDING_TEST_RESOURCE_BUSY', 'MISSION_RESOURCE_RELEASE_PENDING', 'OPERATOR_TEST_QUEUE_BUSY'].includes(error.code)) continue;
              const budget = inspectRoundBudget(evidence);
              const pending = evidence.iterationStats.pendingValidation;
              const test = evidence.iterationStats.pendingTest;
              const benchmark = evidence.benchmark;
              const noTask = !test && benchmark?.status === 'idle' && !benchmark.testTaskId;
              const releasedBaseline = test?.status === 'baseline_complete' && !test.candidate
                && test.manifestDigest === manifestDigest && benchmark?.pendingManifestDigest === manifestDigest
                && benchmark.purpose === 'baseline' && benchmark.status === 'complete'
                && benchmark.resourceRelease?.confirmed === true && test.baseline?.taskId === benchmark.testTaskId
                && test.baseline?.runId === benchmark.runId && evidence.baseline?.status === 'complete'
                && evidence.baseline.evidence?.runId === benchmark.runId;
              if (error.code === 'ROUND_BUDGET_EXCEEDED' && budget.status === 'active' && budget.roundId === pending.roundId) continue;
              if (error.code === 'ROUND_BUDGET_EXCEEDED' && budget.expired && budget.roundId === pending.roundId
                && evidence.workflowRecovery?.commandRecovery?.status !== 'blocked' && (noTask || releasedBaseline)) {
                const settledAt = new Date().toISOString();
                const frozenAt = pending.createdAt || null;
                const frozenMs = Date.parse(frozenAt);
                const submittedMs = Date.parse(benchmark.submittedAt), executionMs = Date.parse(benchmark.executionStartedAt);
                const feedback = { schemaVersion: 'operator-studio.pending-feedback/v1', missionId,
                  manifestDigest, candidateId: pending.candidateId, patchDigest: pending.patchDigest,
                  sourceRunId: pending.sourceRunId, roundId: pending.roundId, status: 'deferred',
                  reason: 'candidate_round_expired', source: 'admission', advisoryOnly: true,
                  outcome: null, accounting: null, taskId: benchmark.testTaskId || null,
                  testRunId: benchmark.runId || null, settledAt, deadlineAt: budget.deadlineAt, frozenAt,
                  waitAfterFreezeMs: Number.isFinite(frozenMs) ? Math.max(0, Date.parse(settledAt) - frozenMs) : null,
                  baselineQueueWaitMs: Number.isFinite(submittedMs) && Number.isFinite(executionMs) ? Math.max(0, executionMs - submittedMs) : null,
                  resourceRelease: noTask ? { confirmed: true, status: 'not_started', reason: 'No test task was submitted.' }
                    : structuredClone(benchmark.resourceRelease) };
                evidence.iterationStats.pendingTest = { ...test, manifestDigest, status: 'expired', expiredAt: budget.deadlineAt, observedAt: settledAt };
                evidence.iterationStats.pendingFeedback = feedback;
                appendRuntimeEvent(evidence, 'pending_candidate.expired', feedback, { kind: 'policy', mode: 'client' });
                mergeCandidateEvidenceView(view, evidence, manifestDigest);
                changed = true; continue;
              }
              evidence.iterationStats.pendingTest = { ...evidence.iterationStats.pendingTest, status: 'blocked',
                error: { code: error.code || 'PENDING_TEST_ADMISSION_FAILED', message: error.message } };
              mergeCandidateEvidenceView(view, evidence, manifestDigest);
              view.missionPaused = true;
              view.iterationStats = { ...view.iterationStats, loopStatus: 'needs_human', loopStatusReason: 'agent_directed_test_admission_failed' };
              changed = true; continue;
            }
          }
          if (!settle && !startAvailable) continue;
          current = await persistState(missionState.mergeMissionRuntimeView(current, view));
          view = missionId === current.activeMissionId ? current : missionState.createMissionRuntimeView(current, missionId);
          let result;
          try { result = await executeCommand({ journal, registry, state: view,
            type: settle ? 'settle-pending-candidate' : 'start-benchmark',
            body: settle ? { manifestDigest } : { pendingManifestDigest: manifestDigest,
              purpose: status === 'baseline_complete' || evidence.agentDirectedEvidence.baselineQualification ? 'candidate' : 'baseline' },
            expectedVersion: view.stateVersion,
            saveState: async nextView => {
              current = await persistState(missionState.mergeMissionRuntimeView(current, nextView));
              return missionId === current.activeMissionId ? current : missionState.createMissionRuntimeView(current, missionId);
            } });
          } catch (error) {
            if (error.code !== 'PACKAGE_PREPARATION_REJECTED' || error.resourceRelease?.confirmed !== true) throw error;
            const record = view.iterationStats.candidateRuns.find(item => item.manifestDigest === manifestDigest);
            record.pendingTest = { ...record.pendingTest, status: 'blocked',
              error: { code: error.code, message: error.message, ...error.details }, resourceRelease: structuredClone(error.resourceRelease) };
            const ownerMission = view.missions.find(item => item.id === missionId);
            view.missionPaused = ownerMission.missionPaused = true;
            view.iterationStats = { ...view.iterationStats, loopStatus: 'needs_human', loopStatusReason: 'candidate_preparation_failed',
              preparationFailure: { manifestDigest, code: error.code, ...error.details, resourceRelease: error.resourceRelease } };
            appendRuntimeEvent(view, 'loop.candidate_preparation_failed', view.iterationStats.preparationFailure, { kind: 'policy', mode: 'client' });
            changed = true; startAvailable = false; continue;
          }
          if (result.status === 'conflict') throw Object.assign(new Error('Pending candidate state changed.'), { code: 'STATE_VERSION_CONFLICT' });
          if (!settle) startAvailable = false;
          view = result.state; changed = true;
          const feedback = view.iterationStats.candidateRuns.find(run => run.manifestDigest === manifestDigest)?.pendingFeedback;
          if (settle && feedback?.source === 'baseline' && feedback.status === 'blocked'
            && feedback.reason === 'baseline_test_failed') {
            view.missionPaused = view.missions.find(mission => mission.id === missionId).missionPaused = true;
            view.iterationStats = { ...view.iterationStats, loopStatus: 'needs_human', loopStatusReason: 'baseline_test_failed' };
            appendRuntimeEvent(view, 'loop.baseline_test_failed', { manifestDigest, taskId: feedback.taskId,
              testRunId: feedback.testRunId, error: feedback.error }, { kind: 'policy', mode: 'client' });
          }
        }
        const mission = view.missions.find(item => item.id === missionId);
        const capacity = inspectCandidateCapacity(view);
        const records = view.iterationStats.candidateRuns || [];
        const captured = records.some(r => r.sourceRunId === view.agent?.runId);
        const generationLimit = Number(mission.testScenario?.fixedRounds);
        const starts = view.iterationStats.generationStartRunIds || records.map(r => r.sourceRunId);
        const noCandidate = !captured && view.agent?.status === 'completed'
          && view.agent.candidateValidation?.code === 'CLAUDE_CANDIDATE_NOT_PROPOSED'
          && view.agent.candidateValidation.classification === 'task_contract_unmet';
        const scopeReleased = records.every(run => run.pendingFeedback
          && (run.benchmark?.resourceRelease?.confirmed === true
            || run.pendingTest?.preparationDiagnostic?.resourceRelease?.confirmed === true
            || run.pendingFeedback.reason === 'candidate_round_expired' && run.pendingFeedback.resourceRelease?.confirmed === true));
        if (!noCandidate && !view.iterationStats.generationStopReason?.startsWith('no_candidate')
          && Number.isSafeInteger(generationLimit) && generationLimit > 0 && starts.length >= generationLimit
          && scopeReleased && ['completed', 'failed'].includes(view.agent?.status)
          && view.agent.resourceRelease?.confirmed === true && !pendingMissionResources(view).length && !resourceReleaseBarrier(view)
          && !['stopped', 'needs_human', 'completed'].includes(view.iterationStats.loopStatus)
          && view.workflowRecovery?.commandRecovery?.status !== 'blocked') {
          const completedAt = new Date().toISOString();
          view.iterationStats = { ...view.iterationStats, loopStatus: 'completed', loopStatusReason: 'generation_limit_reached', completedAt };
          view.missionPaused = mission.missionPaused = true;
          mission.status = 'completed';
          appendRuntimeEvent(view, 'loop.agent_directed_completed', { completedAt, generationStarts: starts.length,
            candidateFeedbacks: records.length, goalAchieved: null }, { kind: 'policy', mode: 'client' });
          changed = true;
        }
        if (view.iterationStats.generationStopReason === 'generation_test_reserve_exhausted' && scopeReleased
          && view.agent?.resourceRelease?.confirmed === true && !pendingMissionResources(view).length && !resourceReleaseBarrier(view)
          && view.iterationStats.loopStatus !== 'needs_human') {
          view.iterationStats = { ...view.iterationStats, loopStatus: 'needs_human',
            loopStatusReason: 'generation_test_reserve_exhausted', budgetStoppedAt: new Date().toISOString() };
          appendRuntimeEvent(view, 'loop.generation_budget_drained', { generationStarts: starts.length,
            generationLimit, reason: 'generation_test_reserve_exhausted', goalAchieved: null }, { kind: 'policy', mode: 'client' });
          changed = true;
        }
        if (!captured && view.agent?.status === 'failed' && view.agent.resourceRelease?.confirmed === true
          && !(Number.isSafeInteger(generationLimit) && generationLimit > 0 && starts.length >= generationLimit)
          && !['stopped', 'needs_human', 'completed'].includes(view.iterationStats.loopStatus)) {
          view.missionPaused = mission.missionPaused = true;
          view.iterationStats = { ...view.iterationStats, loopStatus: 'needs_human', loopStatusReason: 'agent_directed_generation_failed' };
          appendRuntimeEvent(view, 'loop.agent_directed_generation_failed', { runId: view.agent.runId,
            generationStarts: starts.length, error: view.agent.error || null }, { kind: 'policy', mode: 'client' });
          changed = true;
        }
        let retryBody = null;
        if (noCandidate && allowGeneration && !view.missionPaused
          && !['stopped', 'needs_human', 'completed'].includes(view.iterationStats.loopStatus)
          && view.agent.resourceRelease?.confirmed === true
          && view.workflowRecovery?.commandRecovery?.status !== 'blocked'
          && !view.iterationStats.generationStopReason?.startsWith('no_candidate')) {
          const roundId = view.iterationStats.roundBudget?.roundId;
          const previous = view.iterationStats.noCandidateRetry;
          const budget = inspectGenerationStartBudget({ state: view, mission, runtimeMode: view.agent.runtimeKind });
          const reason = previous?.roundId === roundId
            ? view.agent.runId !== previous.sourceRunId && starts.length > previous.generationStartsBefore
              ? 'no_candidate_retry_exhausted' : 'no_candidate_retry_dispatch_unconfirmed'
            : !Number.isSafeInteger(generationLimit) || generationLimit < 1 ? 'no_candidate_generation_limit_missing'
              : starts.length >= generationLimit ? 'no_candidate_generation_limit_reached'
                : !roundId || !budget.allowed || budget.availableMs < Math.max(300000, budget.postGenerationReserveMs) + 1000
                  ? 'no_candidate_test_reserve_exhausted' : null;
          if (reason) {
            view.iterationStats = { ...view.iterationStats, loopStatus: 'draining', loopStatusReason: reason,
              generationStopReason: reason, noCandidateFailure: { runId: view.agent.runId, roundId, reason,
                generationStarts: starts.length, generationLimit, budget, observedAt: new Date().toISOString() } };
            appendRuntimeEvent(view, 'loop.no_candidate_stopped', view.iterationStats.noCandidateFailure, { kind: 'policy', mode: 'client' });
            changed = true;
          } else if (capacity.available && !capacity.generating) {
            // Persist this round's single retry intent before the existing runs
            // command can start a Provider effect. A restart never grants another.
            view.iterationStats.noCandidateRetry = { roundId, sourceRunId: view.agent.runId,
              requestedAt: new Date().toISOString(), maxRetries: 1, generationStartsBefore: starts.length };
            appendRuntimeEvent(view, 'loop.no_candidate_retry_requested', view.iterationStats.noCandidateRetry, { kind: 'policy', mode: 'client' });
            retryBody = { goal: `${mission.goal}\n\nThe previous generation completed without proposing a candidate (task_contract_unmet). This is the single corrective retry in the same original round. Propose one concrete, distinct candidate patch under the original operator and test contract. Preserve the reference, tests and parent binding; an unverified claim that optimization is exhausted does not satisfy the candidate contract.` };
            changed = true;
          }
        }
        if (view.iterationStats.generationStopReason?.startsWith('no_candidate') && scopeReleased
          && view.agent?.resourceRelease?.confirmed === true && !pendingMissionResources(view).length && !resourceReleaseBarrier(view)
          && view.iterationStats.loopStatus === 'draining') {
          view.missionPaused = mission.missionPaused = true;
          view.iterationStats = { ...view.iterationStats, loopStatus: 'needs_human',
            loopStatusReason: view.iterationStats.generationStopReason };
          appendRuntimeEvent(view, 'loop.no_candidate_drained', view.iterationStats.noCandidateFailure, { kind: 'policy', mode: 'client' });
          changed = true;
        }
        if (allowGeneration && (captured || retryBody) && !view.missionPaused
          && !view.iterationStats.generationStopReason?.startsWith('no_candidate')
          && !['stopped', 'needs_human', 'completed'].includes(view.iterationStats.loopStatus)
          && view.agent?.resourceRelease?.confirmed === true && capacity.available && !capacity.generating
          && remainingMissionBudgetMs(view) >= 1000 && !view.workflowRecovery?.commandRecovery?.status?.match(/blocked/)) {
          if (!Number.isSafeInteger(generationLimit) || generationLimit < 1) {
            if (view.iterationStats.loopStatusReason !== 'awaiting_generation_limit') {
              view.iterationStats.loopStatusReason = 'awaiting_generation_limit'; changed = true;
            }
          } else if (starts.length < generationLimit) {
            const nowMs = Date.now();
            const budget = inspectGenerationStartBudget({ state: { ...view, iterationStats: { ...view.iterationStats,
              roundBudget: prepareAgentDirectedRound(view, nowMs) } }, mission, nowMs, runtimeMode: view.agent?.runtimeKind });
            if (!budget.allowed) {
              view.missionPaused = mission.missionPaused = true;
              view.iterationStats = { ...view.iterationStats, loopStatus: 'draining', loopStatusReason: 'generation_test_reserve_exhausted',
                generationStopReason: 'generation_test_reserve_exhausted',
                generationStartBudget: budget };
              appendRuntimeEvent(view, 'loop.generation_test_reserve_exhausted', budget, { kind: 'policy', mode: 'client' });
              current = missionState.mergeMissionRuntimeView(current, view); changed = true; continue;
            }
            current = await persistState(missionState.mergeMissionRuntimeView(current, view));
            view = missionId === current.activeMissionId ? current : missionState.createMissionRuntimeView(current, missionId);
            try {
              const result = await executeCommand({ journal, registry, state: view, type: 'runs', body: retryBody || {}, expectedVersion: view.stateVersion,
                saveState: async nextView => {
                  current = await persistState(missionState.mergeMissionRuntimeView(current, nextView));
                  return missionId === current.activeMissionId ? current : missionState.createMissionRuntimeView(current, missionId);
                } });
              if (result.status === 'conflict') throw Object.assign(new Error('Generation state changed.'), { code: 'STATE_VERSION_CONFLICT' });
              view = result.state; changed = true;
            } catch (error) {
              view.missionPaused = true;
              view.iterationStats = { ...view.iterationStats, loopStatus: 'needs_human', loopStatusReason: 'agent_directed_start_failed',
                generationStartFailure: { code: error.code || 'AGENT_START_FAILED', message: error.message } };
              changed = true;
              // The existing journal retains any unknown effect. Never retry a
              // failed or ambiguous provider start from the next timer tick.
            }
          }
        }
        current = missionState.mergeMissionRuntimeView(current, view);
        continue;
      }
      if (missionId !== current.activeMissionId) {
        const projected = await benchmarkProjection.project({ state: view });
        view = projected.state;
        if (projected.changed) { current = missionState.mergeMissionRuntimeView(current, view); changed = true; }
      }
      if (!allowStart || view.iterationStats?.pendingTest?.status !== 'baseline_complete') continue;
      const manifestDigest = view.iterationStats.pendingValidation.manifestDigest;
      try {
        assertPendingTestAdmission(view, { missionId, manifestDigest });
      } catch (error) {
        view.iterationStats.pendingTest = { ...view.iterationStats.pendingTest, status: 'blocked',
          error: { code: error.code || 'PENDING_TEST_ADMISSION_FAILED', message: error.message } };
        current = missionState.mergeMissionRuntimeView(current, view);
        changed = true;
        continue;
      }
      // The completed baseline is a prerequisite of candidate preparation.
      // Commit it before recording an intent/effect, so restart sees exactly
      // the version and evidence on which this command was admitted.
      current = await persistState(missionState.mergeMissionRuntimeView(current, view));
      view = missionId === current.activeMissionId ? current : missionState.createMissionRuntimeView(current, missionId);
      // Any failure after command preparation is owned by journal recovery;
      // never turn an unknown queue effect into an ordinary blocked submission.
      const result = await executeCommand({ journal, registry, state: view, type: 'start-benchmark',
          body: { purpose: 'candidate', pendingManifestDigest: manifestDigest }, expectedVersion: view.stateVersion,
          saveState: async nextView => {
            current = await persistState(missionState.mergeMissionRuntimeView(current, nextView));
            return missionId === current.activeMissionId ? current : missionState.createMissionRuntimeView(current, missionId);
          } });
      if (result.status === 'conflict') throw Object.assign(new Error('Pending test state changed.'), { code: 'STATE_VERSION_CONFLICT' });
      current = missionState.mergeMissionRuntimeView(current, result.state);
      changed = true;
    }
    return { state: current, changed };
  };
  return Object.freeze({ advance });
};
