import { isCpuGenerationAdmissionFailure } from './round-artifact-guard.mjs';
import { isAgentDirectedIteration, inspectCandidateCapacity } from '../agent-directed-iteration.mjs';
import { appendRuntimeEvent } from '../runtime-events.mjs';
import { metadataRepairMatchesContext } from '../candidate-generation/index.mjs';
import { detectLoopGuard, completeResolvedIterationRoundBudget, isCollectedEvidenceRound, isAutomaticEvidenceDecisionReady } from '../iteration-loop.mjs';
import { isTargetAdmissionFailure } from './target-start-admission.mjs';
import { isResourceReleaseQuarantined, pendingMissionResources, resourceReleaseBarrier } from '../cancellation-contract.mjs';

export const createRuntimeAdvanceService = ({ autopilot, advanceIteration, iteration, reconcileWorkflowState, detectGuard = detectLoopGuard, releaseResources, isResourceDeferred = () => false }) => {
  const pauseSessionResume = (state, error) => {
    const mission = state.missions?.find(item => item.id === state.activeMissionId);
    state.missionPaused = true;
    if (mission) mission.missionPaused = true;
    state.iterationStats = { ...state.iterationStats, loopStatus: 'needs_human', loopStatusReason: 'agent_session_resume_failed' };
    state.agent = { ...state.agent, error: { code: error.code, message: error.message }, currentAction: null };
    appendRuntimeEvent(state, 'agent.session_resume_failed', { code: error.code, message: error.message }, { kind: 'agent', mode: 'policy' });
    return { state, changed: true, actions: { autopilot: 'none', iteration: 'agent_session_resume_failed' } };
  };
  const changingActions = new Set(['research_timeout', 'research_injected', 'research_noted', 'research_available', 'research_submitted', 'research_discarded', 'research_delivery_deferred', 'research_delivery_failed', 'research_delivery_uncertain', 'round_counted', 'correctness_attempt_counted', 'generation_attempt_counted', 'resumed_agent', 'research_escalated', 'baseline_started', 'resumed_after_baseline', 'failed_candidate_recorded']);
  const canStartNewWork = (state) => state.iterationStats?.loopStatus !== 'stopped'
    && !state.iterationStats?.pendingValidation && !state.missionPaused && !resourceReleaseBarrier(state) && !detectGuard(state);
  // A collected result needs no device requalification to prepare its next
  // CPU generation. This is scheduling eligibility, never a verdict or clock.
  const canStartCpuGeneration = state => {
    const directed = isAgentDirectedIteration(state);
    const mission = state.missions?.find(item => item.id === state.activeMissionId);
    const limit = Number(mission?.testScenario?.fixedRounds);
    const starts = state.iterationStats?.generationStartRunIds
      || (state.iterationStats?.candidateRuns || []).map(run => run.sourceRunId);
    // Window space alone cannot start another generation after its actual cap.
    // Leave those owners in the ordinary device pass to drain frozen candidates.
    return process.env.NO_AUTO_LOOP !== '1'
      && (directed ? Number.isSafeInteger(limit) && limit > 0 && starts.length < limit && inspectCandidateCapacity(state).available
        : isCollectedEvidenceRound(state) || autopilot.canStartInitialGeneration?.(state) === true) && canStartNewWork(state)
      && pendingMissionResources(state).every(resource => directed && resource.kind === 'test');
  };
  // Pure observation only: close an eligible original clock, never account a
  // round or enter collection, adoption, provider, queue or resource effects.
  const closeResolvedRoundBudget = ({ state }) => {
    const guard = detectGuard(state);
    const pending = pendingMissionResources(state).filter(resource => !(resource.kind === 'agent'
      && isAutomaticEvidenceDecisionReady(state)));
    if (process.env.NO_AUTO_LOOP === '1' || state.iterationStats?.loopStatus === 'stopped'
        || state.iterationStats?.pendingValidation || state.missionPaused || resourceReleaseBarrier(state)
        || (guard && guard !== 'round_budget') || pending.length !== 0) return { state, changed: false };
    return completeResolvedIterationRoundBudget(state, {
      nowMs: typeof iteration?.now === 'function' ? iteration.now() : Date.now(),
    });
  };
  const advance = async ({ state, allowNewWork = true, allowCandidateApply = false }) => {
    const releaseBarrier = resourceReleaseBarrier(state);
    if (releaseBarrier) {
      // Let the policy boundary persist the finite human-intervention state for
      // a quarantined owner. Ordinary pending release remains a read-only
      // barrier and must not be promoted to a terminal failure prematurely.
      if (isResourceReleaseQuarantined(releaseBarrier) || state.agent?.status === 'needs_human') {
        const looped = await advanceIteration(state, iteration);
        const reconciled = reconcileWorkflowState(looped.state);
        return { state: reconciled.state, changed: looped.changed === true || reconciled.changed, actions: { autopilot: 'none', iteration: looped.action } };
      }
      return { state, changed: false, actions: { autopilot: 'none', iteration: 'resource_release_pending' } };
    }
    if (state.iterationStats?.loopStatus === 'stopped') {
      const before = JSON.stringify(state);
      // An incompletely projected stop may still have an active owner. Continue
      // release only; never dispatch, adopt or reinterpret the stop as a budget verdict.
      if (pendingMissionResources(state).length) {
        if (typeof releaseResources !== 'function') throw Object.assign(new Error('Mission stop requires an execution resource release port.'), { code: 'MISSION_SHUTDOWN_UNAVAILABLE' });
        await releaseResources(state, { reason: 'mission_stop' });
      }
      return { state, changed: before !== JSON.stringify(state), actions: { autopilot: 'none',
        iteration: resourceReleaseBarrier(state) ? 'resource_release_pending' : 'stopped' } };
    }
    if (state.missionPaused && state.iterationStats?.loopStatusReason === 'generation_start_budget_insufficient')
      return { state, changed: false, actions: { autopilot: 'none', iteration: 'paused' } };
    if (detectGuard(state) === 'round_budget') {
      const closed = closeResolvedRoundBudget({ state });
      if (closed.changed) return { state: closed.state, changed: true,
        actions: { autopilot: 'none', iteration: 'round_budget_completed' } };
    }
    const guard = detectGuard(state);
    if (state.missionPaused && !['round_budget', 'round_budget_invalid', 'total_budget'].includes(guard)) return { state, changed: false, actions: { autopilot: 'none', iteration: 'paused' } };
    if (guard) {
      const before = JSON.stringify(state);
      if (pendingMissionResources(state).length) {
        if (typeof releaseResources !== 'function') throw Object.assign(new Error('Budget termination requires an execution resource release port.'), { code: 'MISSION_SHUTDOWN_UNAVAILABLE' });
        await releaseResources(state, { reason: guard });
        if (resourceReleaseBarrier(state)) return { state, changed: true, actions: { autopilot: 'none', iteration: 'resource_release_pending' } };
      }
      const looped = await advanceIteration(state, iteration);
      const reconciled = reconcileWorkflowState(looped.state);
      return { state: reconciled.state, changed: before !== JSON.stringify(reconciled.state), actions: { autopilot: 'none', iteration: looped.action } };
    }
    if (isAgentDirectedIteration(state)) {
      const automatic = await autopilot.applyReadyCandidate(state);
      const reconciled = reconcileWorkflowState(automatic.state);
      return { state: reconciled.state, changed: automatic.action !== 'none' || reconciled.changed,
        actions: { autopilot: automatic.action, iteration: 'agent_directed' } };
    }
    const candidateGenerationOnly = canStartCpuGeneration(state);
    if (!allowNewWork) {
      // Close a released, resolved test's clock without counting the round.
      // Normal collection/maintenance must still precede accounting, especially
      // on the final round: early counting could trigger Mission completion
      // before pending experience and candidate source binding are saved.
      const closed = closeResolvedRoundBudget({ state });
      if (closed.changed) return { state: closed.state, changed: true,
        actions: { autopilot: 'none', iteration: 'round_budget_completed' } };
      const repairMission = state.missions?.find(item => item.id === state.activeMissionId) || {};
      if (metadataRepairMatchesContext({ metadataRepair: state.agent?.candidateValidation?.metadataRepair,
        mission: repairMission, roundBudget: state.iterationStats?.roundBudget })) {
        // Same-source metadata repair is CPU/provider work. All original loop
        // accounting and guards still run; hardware/research effects are denied.
        const denyDeviceWork = async () => { throw Object.assign(new Error('Only metadata repair is allowed while the shared test resource is held.'),
          { code: 'OPERATOR_TEST_QUEUE_BUSY', status: 409 }); };
        let looped;
        try { looped = await advanceIteration(state, { ...iteration, startBaseline: denyDeviceWork, startResearch: denyDeviceWork }); }
        catch (error) {
          if (String(error.code || '').startsWith('AGENT_SESSION_RESUME_')) return pauseSessionResume(state, error);
          throw error;
        }
        const reconciled = reconcileWorkflowState(looped.state);
        return { state: reconciled.state, changed: looped.changed === true || looped.action === 'resumed_agent' || reconciled.changed,
          actions: { autopilot: 'none', iteration: looped.action } };
      }
      if (!candidateGenerationOnly) {
        if (!allowCandidateApply || typeof autopilot.applyReadyCandidate !== 'function')
          return { state, changed: false, actions: { autopilot: 'none', iteration: 'shared_test_resources_busy' } };
        // Original stop, pause, release and budget guards above remain decisive.
        // This fallback admits only the existing CPU patch command
        // while another Mission holds the serialized device queue.
        const automatic = await autopilot.applyReadyCandidate(state);
        const reconciled = reconcileWorkflowState(automatic.state);
        return { state: reconciled.state, changed: automatic.action !== 'none' || reconciled.changed,
          actions: { autopilot: automatic.action, iteration: 'shared_test_resources_busy' } };
      }
    }
    const beforeWork = JSON.stringify(state);
    const previousReadStatus = state.iterationStats?.roundExperienceStatus;
    let working = state;
    const deviceDeferred = new Error('Device-dependent preparation waits for the shared test queue.');
    try {
      if (candidateGenerationOnly && autopilot.canStartInitialGeneration?.(state) === true) {
        const automatic = await autopilot.startInitialGeneration(state);
        const reconciled = reconcileWorkflowState(automatic.state);
        return { state: reconciled.state, changed: automatic.action !== 'none' || reconciled.changed,
          actions: { autopilot: automatic.action, iteration: 'none' } };
      }
      if (candidateGenerationOnly) {
        // Only a collected result can enter this CPU turn. Tests, baselines and
        // research retain their ordinary device admission on a later idle turn.
        const denyDeviceWork = async () => { throw deviceDeferred; };
        const looped = await advanceIteration(state, { ...iteration,
          assertTargetReady: async () => {}, startBaseline: denyDeviceWork, startResearch: denyDeviceWork,
          startMainRound: input => iteration.startMainRound({ ...input, candidateGenerationOnly: true }) });
        const reconciled = reconcileWorkflowState(looped.state);
        return { state: reconciled.state, changed: changingActions.has(looped.action) || looped.changed === true || reconciled.changed,
          actions: { autopilot: 'none', iteration: looped.action } };
      }
      const automatic = await autopilot.advance(state);
      working = automatic.state;
      const looped = await advanceIteration(automatic.state, iteration);
      const reconciled = reconcileWorkflowState(looped.state);
      return { state: reconciled.state, changed: automatic.action !== 'none' || changingActions.has(looped.action) || looped.changed === true || reconciled.changed, actions: { autopilot: automatic.action, iteration: looped.action } };
    } catch (error) {
      if (error === deviceDeferred || isResourceDeferred(error)) return { state: working, changed: beforeWork !== JSON.stringify(working), actions: { autopilot: 'none', iteration: 'shared_test_resources_busy' } };
      if (String(error.code || '').startsWith('AGENT_SESSION_RESUME_')) {
        return pauseSessionResume(working, error);
      }
      if (isCpuGenerationAdmissionFailure(error)) {
        // A read-only admission may consume the original clock. Re-enter the
        // existing guard/release path; budget termination is not source drift.
        if (detectGuard(working)) return advance({ state: working, allowNewWork: false });
        if (error.code === 'INITIAL_GENERATION_LOOP_GUARD') throw error;
        const mission = working.missions?.find(item => item.id === working.activeMissionId);
        working.missionPaused = true; if (mission) mission.missionPaused = true;
        working.iterationStats = { ...working.iterationStats, loopStatus: 'needs_human', loopStatusReason: 'initial_baseline_binding_invalid' };
        working.agent = { ...working.agent, error: { code: error.code, message: error.message }, currentAction: null };
        return { state: working, changed: true, actions: { autopilot: 'none', iteration: 'initial_baseline_binding_invalid' } };
      }
      if (error.code === 'GENERATION_START_BUDGET_INSUFFICIENT'
          && error.details?.providerStarted === false && error.details.missionId === working.activeMissionId) {
        const mission = working.missions?.find(item => item.id === working.activeMissionId);
        working.missionPaused = true;
        if (mission) mission.missionPaused = true;
        working.iterationStats = { ...(working.iterationStats || {}), loopStatus: 'needs_human',
          loopStatusReason: 'generation_start_budget_insufficient', generationStartBudget: structuredClone(error.details) };
        working.agent = { ...(working.agent || {}), phase: '剩余原预算不足以完成预计迭代，保留当前结果', currentAction: null };
        appendRuntimeEvent(working, 'generation.start_budget_insufficient', structuredClone(error.details), { kind: 'policy', mode: 'client' });
        return { state: working, changed: true, actions: { autopilot: 'none', iteration: 'generation_start_budget_insufficient' } };
      }
      // Only the composition-owned admission port can mint this identity.
      // Retain the candidate and old clocks; pause rather than re-probe each tick.
      if (isTargetAdmissionFailure(error)) {
        const mission = working.missions?.find(item => item.id === working.activeMissionId);
        working.missionPaused = true;
        if (mission) mission.missionPaused = true;
        working.iterationStats = { ...(working.iterationStats || {}), loopStatus: 'blocked', loopStatusReason: 'target_not_ready',
          targetAdmission: { status: 'blocked', missionId: mission?.id || null, code: error.code || 'TARGET_NOT_READY',
            detail: String(error.message).slice(0,2000), nextAction: error.details?.nextAction || null } };
        working.agent = { ...(working.agent || {}), phase: '目标设备未就绪，保留候选等待环境修复', currentAction: null };
        return { state: working, changed: true, actions: { autopilot: 'none', iteration: 'target_admission_blocked' } };
      }
      const status = working.iterationStats?.roundExperienceStatus;
      const mission = working.missions?.find(item => item.id === working.activeMissionId);
      // Automatic rounds prepare on the actual working state. Retain a newly
      // diagnosed, bound read failure instead of dropping it at the tick boundary.
      // A stale diagnostic must never swallow an unrelated/unknown effect error.
      if (!mission || status === previousReadStatus || status?.status !== 'failed'
        || status.missionId !== mission.id || status.projectId !== mission.projectId
        || status.roundId !== working.iterationStats?.roundBudget?.roundId
        || status.error?.code !== (error.code || 'ROUND_EXPERIENCE_FAILED')) throw error;
      working.missionPaused = mission.missionPaused = true;
      return { state: working, changed: true, actions: { autopilot: 'none', iteration: 'experience_read_failed' } };
    }
  };
  return Object.freeze({ advance, canStartNewWork, canStartCpuGeneration, closeResolvedRoundBudget });
};
