import { isResolvedEvidenceRound, isAutomaticEvidenceDecisionReady } from '../iteration-loop.mjs';
import { pendingMissionResources, resourceReleaseBarrier } from '../cancellation-contract.mjs';
import { selectAutopilotCandidate } from './autopilot-candidate-service.mjs';
import { inspectRoundBudget } from '../round-budget-contract.mjs';
import { isAgentDirectedIteration } from '../agent-directed-iteration.mjs';

// Advancement runs inside the caller's exclusive scope; reads use atomic committed snapshots without entering the mutation queue.
// Reads never share an in-flight advance: they observe a committed snapshot.
export const createRuntimeLifecycleService = ({ readState, persistState, describeRuntime, pipeline, missionScope = null, canAdvance = () => true, processIndependentTasks = null }) => {
  // A process-local fairness hint, never evidence or budget authority. UI
  // selection and busy polling do not change whose next admission goes first.
  let nextEffectMissionId = null;
  const load = async (recover) => {
    const runtime = await describeRuntime();
    const state = await readState({ recover, ensureWorkspace: false });
    return { state: { ...state, runtime }, runtime };
  };

  const withMissionFailure = async (missionId, phase, operation) => {
    try { return await operation(); }
    catch (error) {
      const original = error?.details;
      const details = original && typeof original === 'object' && !Array.isArray(original)
        ? { ...original } : original === undefined ? {} : { originalDetails: original };
      // The lifecycle owns this identity; neither the selected UI record nor
      // a nested effect's claimed owner can override the actual execution scope.
      throw Object.assign(new Error(error?.message || String(error), { cause: error }), error, {
        details: { ...details, runtimeMissionId: missionId ?? null, runtimePhase: phase },
      });
    }
  };
  const read = async () => (await load(false)).state;
  const advance = async ({ observeOnly = false } = {}) => {
    if (!canAdvance()) throw Object.assign(new Error('The runtime owner is no longer alive.'), { code: 'RUNTIME_OWNER_UNAVAILABLE', status: 409 });
    const { state, runtime } = await load(!observeOnly);
    if (state.workflowRecovery?.commandRecovery?.status === 'blocked') return state;
    // Refresh original receipts before projection, without dispatching waiting tasks.
    if (observeOnly && typeof pipeline.advanceQueue === 'function')
      await pipeline.advanceQueue({ state, allowStart: false, alreadyAdvanced: false });
    // Already admitted independent analysis belongs to the same global queue,
    // even when every Mission has finished. Reads and observe-only never dispatch.
    const advanceIndependent = async () => typeof processIndependentTasks === 'function'
      && await processIndependentTasks() === true;
    if (!missionScope || !state.missions?.length) {
      const independentAdvanced = !observeOnly && await advanceIndependent();
      const advanced = await withMissionFailure(state.activeMissionId, observeOnly ? 'project' : 'advance', () => observeOnly
        ? pipeline.project({ state, runtime, observeBenchmarks: true })
        : pipeline.advance({ state, runtime, queueAlreadyAdvanced: independentAdvanced }));
      return advanced.changed ? persistState(advanced.state) : advanced.state;
    }
    // Selection is a UI concern. Already-started Missions retain their own
    // views, journals and original clocks in this one product writer scope.
    const ids = state.missions.filter(mission => {
      const owner = mission.id === state.activeMissionId ? state : mission;
      // Released stops retain their complete old record, including deferred
      // collection. Unknown release still receives its ordinary release turn.
      const released = pendingMissionResources(owner).length === 0 && !resourceReleaseBarrier(owner);
      if (owner.iterationStats?.loopStatus === 'stopped' && released) return false;
      if (isAgentDirectedIteration(mission) && owner.iterationStats?.loopStatus === 'completed'
          && owner.iterationStats.loopStatusReason === 'generation_limit_reached' && released
          && owner.iterationStats.candidateRuns?.every(run => run.pendingFeedback)) return false;
      // Settled completion has no remaining observation/effect work. Keep every
      // uncertain release, open clock, action or deferred collection eligible.
      // Checking the retained owner before entering its scope avoids cloning
      // the full global snapshot solely to rediscover an already final result.
      if (owner.iterationStats?.loopStatus === 'completed' && owner.stage === 'published'
          && owner.knowledgeMaintenance?.status === 'completed'
          && owner.iterationStats?.roundBudget?.status === 'completed'
          && inspectRoundBudget({ ...owner, activeMissionId: mission.id }).status === 'completed'
          && !owner.iterationStats?.pendingTest && !owner.iterationStats?.pendingValidation
          && !owner.benchmark?.experienceCollectionPending && !owner.agent?.currentAction && released) return false;
      return mission.id === state.activeMissionId || owner.missionBudgetStartedAt
        || owner.agent?.runId || owner.researchAgent?.runId || owner.baseline?.materializer?.runId
        || owner.benchmark?.testTaskId || owner.iterationStats?.pendingTest;
    }).map(mission => mission.id);
    let current = state, projectedChanged = false, queueMayStart = false;
    const cpuEligibilityHints = new Map();
    for (const missionId of ids) {
      const projected = await withMissionFailure(missionId, 'project', () => missionScope.run(
        { state: current, missionId }, async view => {
          const result = await pipeline.project({ state: view, runtime, observeBenchmarks: true });
          // Budget guards need the real owner view, not a raw inactive record.
          if (!observeOnly && typeof pipeline.canAdvanceQueue === 'function')
            queueMayStart ||= pipeline.canAdvanceQueue(result.state);
          // Reuse this isolated observation only to skip a redundant CPU scope.
          // A true hint still rechecks the actual owner and all original guards.
          if (!observeOnly && typeof pipeline.canStartCpuGeneration === 'function')
            cpuEligibilityHints.set(missionId, pipeline.canStartCpuGeneration(result.state) === true);
          return result;
        }));
      current = projected.state;
      projectedChanged ||= projected.changed;
    }
    // Commit all Agent observations before a device initialization can block.
    if (projectedChanged) current = await persistState(current);
    if (observeOnly) return current;
    // Ready CPU work must not wait behind another owner's device preparation.
    // The ordinary pipeline's false device ceiling skips every device effect.
    // One turn may count OR start; never revisit it in this same effect pass.
    const cpuVisited = new Set();
    if (typeof pipeline.canStartCpuGeneration === 'function') {
      for (const missionId of ids) {
        if (cpuEligibilityHints.get(missionId) !== true) continue;
        const advanced = await withMissionFailure(missionId, 'advance', () => missionScope.run(
          { state: current, missionId }, async view => {
            if (!pipeline.canStartCpuGeneration(view)) return { state: view, changed: false };
            cpuVisited.add(missionId);
            return pipeline.advance({ state: view, runtime, projected: true,
              queueAlreadyAdvanced: true, allowDeviceWork: false });
          }));
        current = advanced.changed ? await persistState(advanced.state) : advanced.state;
      }
    }
    // Commit all owner observations before any backend I/O. Refresh the shared
    // queue once before ranking effects; a busy pass defers mid-pass releases.
    const independentAdvanced = await advanceIndependent();
    const queue = typeof pipeline.advanceQueue === 'function'
      ? await pipeline.advanceQueue({ state: current, ...(typeof pipeline.canAdvanceQueue === 'function' ? { allowStart: queueMayStart } : {}), alreadyAdvanced: independentAdvanced }) : null;
    const queueOptions = { queueAlreadyAdvanced: independentAdvanced || queue !== null,
      allowDeviceWork: queue?.resourceAvailable !== false };
    const startIndex = Math.max(0, ids.indexOf(nextEffectMissionId));
    const effectIds = [...ids.slice(startIndex), ...ids.slice(0, startIndex)].filter(id => !cpuVisited.has(id));
    // Visit order only: terminal settlement, source-bound ready candidates,
    // baseline-ready first generation, then legacy rotation. Every effect still
    // passes the pipeline's resource, pause, release and original budget guards.
    const ownerFor = id => id === current.activeMissionId ? current : current.missions.find(mission => mission.id === id);
    const awaitingCandidate = id => {
      const owner = ownerFor(id);
      const mission = current.missions.find(item => item.id === id);
      const candidate = selectAutopilotCandidate(owner);
      // This is visit-order eligibility, never candidate or test admission. Use
      // the same selected candidate/action/release conditions as Autopilot, and
      // bind the completion timestamp to its actual source Agent.
      if (!owner || mission?.executionMode === 'generate-only' || owner.missionPaused
          || owner.iterationStats?.loopStatus === 'stopped' || owner.iterationStats?.pendingValidation
          || owner.baseline?.status !== 'complete' || !candidate?.patchDigest
          || !owner.agent?.runId || candidate.sourceRunId !== owner.agent.runId
          || !['completed', 'awaiting_action'].includes(owner.agent.status)
          || owner.agent.resourceRelease?.confirmed !== true || resourceReleaseBarrier(owner)
          || pendingMissionResources(owner).some(resource => resource.kind !== 'agent')) return null;
      const applying = owner.stage === 'candidate' && !owner.patchApplied
        && owner.agent.currentAction?.type === 'candidate.plan';
      const testing = owner.stage === 'validation' && owner.patchApplied
        && owner.appliedCandidateId === candidate.id && owner.agent.currentAction?.type === 'test.plan';
      if (!applying && !testing) return null;
      const completedAt = Date.parse(owner.agent.generationCompletedAt);
      return { candidateId: candidate.id, sourceRunId: candidate.sourceRunId, digest: candidate.patchDigest, applying,
        completedAt: Number.isFinite(completedAt) ? completedAt : null,
        roundBudget: JSON.stringify(owner.iterationStats?.roundBudget ?? null) };
    };
    const awaitingGeneration = id => {
      const owner = ownerFor(id);
      return Boolean(owner?.missionBudgetStartedAt && owner.baseline?.status === 'complete'
        && owner.iterationStats?.baselineFirstGeneration && !owner.agent?.runId
        && !owner.missionPaused && owner.iterationStats?.loopStatus !== 'stopped');
    };
    const awaitingSettlement = id => {
      const owner = ownerFor(id);
      return (isResolvedEvidenceRound(owner) || isAutomaticEvidenceDecisionReady(owner)) && !owner.missionPaused
        && owner.iterationStats?.loopStatus !== 'stopped'
        && (owner.benchmark.experienceCollectionPending === true
          || owner.iterationStats?.lastCountedRunId !== owner.agent.runId);
    };
    // A terminal owner's fresh environment/collection turn has first access to
    // an idle slot. Otherwise a later test's preparation can starve accounting.
    const priority = id => awaitingSettlement(id) ? 3 : awaitingCandidate(id) ? 2 : awaitingGeneration(id) ? 1 : 0;
    effectIds.sort((a, b) => {
      const difference = priority(b) - priority(a);
      if (difference || priority(a) !== 2) return difference;
      const first = awaitingCandidate(a).completedAt, second = awaitingCandidate(b).completedAt;
      // Known host completion times order old ready work before newer work.
      // Missing legacy timestamps retain rotation after known completions.
      if (first === null || second === null) return first === second ? 0 : first === null ? 1 : -1;
      return first - second;
    });
    for (const missionId of effectIds) {
      let admittedTest = false, admissionCommitted = false;
      const beforeCandidate = awaitingCandidate(missionId);
      const previousTaskId = ownerFor(missionId)?.benchmark?.testTaskId;
      const advanceOwner = () => withMissionFailure(missionId, 'advance', () => missionScope.run({ state: current, missionId }, async view => {
        const previousTask = view.benchmark?.testTaskId;
        const result = await pipeline.advance({ state: view, runtime, projected: true, ...queueOptions });
        admittedTest ||= result.state.benchmark?.status === 'running'
          && Boolean(result.state.benchmark?.testTaskId)
          && result.state.benchmark.testTaskId !== previousTask;
        return result;
      }));
      const advanced = await advanceOwner();
      current = advanced.changed ? await persistState(advanced.state) : advanced.state;
      admissionCommitted ||= admittedTest && advanced.changed === true;
      const afterCandidate = awaitingCandidate(missionId);
      if (advanced.changed && beforeCandidate?.applying && afterCandidate && !afterCandidate.applying
          && beforeCandidate.candidateId === afterCandidate.candidateId
          && beforeCandidate.sourceRunId === afterCandidate.sourceRunId && beforeCandidate.digest === afterCandidate.digest
          && beforeCandidate.roundBudget === afterCandidate.roundBudget && !admittedTest
          && ownerFor(missionId)?.benchmark?.testTaskId === previousTaskId) {
        // The CPU apply has committed. Give that same ready candidate one ordinary
        // admission turn before younger work; every resource/budget guard runs
        // again. Never loop through a test result or into another generation.
        const continued = await advanceOwner();
        current = continued.changed ? await persistState(continued.state) : continued.state;
        admissionCommitted ||= admittedTest && continued.changed === true;
      }
      if (admittedTest) {
        nextEffectMissionId = ids[(ids.indexOf(missionId) + 1) % ids.length];
        if (admissionCommitted && typeof pipeline.advanceQueue === 'function') {
          // The command and owner state are committed. Kick only the existing
          // FIFO queue, then keep later owners on this pass's busy path even if
          // this execution releases immediately. Never revisit this owner.
          await withMissionFailure(missionId, 'queue', () => pipeline.advanceQueue({ state: current, allowStart: true }));
          queueOptions.allowDeviceWork = false;
        }
      }
    }
    return current;
  };

  return Object.freeze({ read, advance });
};
