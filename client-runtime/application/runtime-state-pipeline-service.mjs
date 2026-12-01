import { isAgentDirectedIteration } from '../agent-directed-iteration.mjs';

export const createRuntimeStatePipelineService = ({ maintenance, processTests, migrateState, recordMigration, projectBaselineFailure, runtimeProjection, benchmarkProjection, pendingTests = null, referencePreparation = null, repositoryAdoption, runtimeAdvance, canUseTestResources = async () => true }) => {
  if (typeof runtimeAdvance?.canStartNewWork !== 'function') throw new TypeError('Pipeline requires the shared new-work admission policy.');
  const canStart = runtimeAdvance.canStartNewWork;
  const canStartCpuGeneration = state => runtimeAdvance.canStartCpuGeneration?.(state) === true;
  const committed = benchmark => benchmark?.status === 'running' && Boolean(benchmark?.testTaskId);
  const candidateCommitted = stats => stats?.candidateRuns?.some(run => committed(run.benchmark));
  const canAdvanceQueue = state => canStart(state) || committed(state.benchmark) || candidateCommitted(state.iterationStats)
    || (state.missions || []).some(mission => mission.id !== state.activeMissionId
      && (mission.iterationStats?.pendingTest && committed(mission.benchmark) || candidateCommitted(mission.iterationStats)));
  const advanceQueue = async ({ state, allowStart = canAdvanceQueue(state), alreadyAdvanced = false }) => {
    if (!alreadyAdvanced) {
      try { await processTests({ allowStart }); }
      catch (error) { if (error.code !== 'OPERATOR_TEST_QUEUE_BUSY') throw error; }
    }
    // This pass-local ceiling can defer device work, never authorize it. Each
    // owner still rechecks the live guard before its ordinary effects.
    return { resourceAvailable: await canUseTestResources() };
  };
  const projectRuntime = async ({ state, runtime, observeBenchmarks = false }) => {
    const migration = migrateState(state);
    if (migration.changed) recordMigration(state, migration);
    const baselineChanged = projectBaselineFailure(state);
    const projected = await runtimeProjection.project({ state, runtime });
    const benchmark = observeBenchmarks ? await benchmarkProjection.project({ state: projected.state, allowCollection: false }) : projected;
    return { state: benchmark.state, changed: migration.changed || baselineChanged || projected.changed || benchmark.changed };
  };
  const project = async ({ state, runtime, observeBenchmarks = false }) => {
    // Reference fixture progression is in-memory observation, independent of
    // shared-device availability. Legacy injected maintenance ports may omit it.
    const reference = maintenance.project?.({ state, runtimeMode: runtime.mode }) || { state, changed: false };
    const projection = await projectRuntime({ state: reference.state, runtime, observeBenchmarks });
    // Finish the eligible evidence clock in the same all-owner observation
    // pass, before another owner's preparation can block the effect pass.
    const closed = observeBenchmarks && runtimeAdvance.closeResolvedRoundBudget
      ? runtimeAdvance.closeResolvedRoundBudget({ state: projection.state }) : projection;
    return { state: closed.state, changed: reference.changed || projection.changed || closed.changed };
  };
  const advance = async ({ state, runtime, projected = false, queueAlreadyAdvanced = false, allowDeviceWork = true }) => {
    const resourceAvailable = allowDeviceWork && await canUseTestResources();
    const allowMaintenance = !isAgentDirectedIteration(state) && canStart(state) && resourceAvailable;
    const maintained = allowMaintenance ? maintenance.advance({ state, runtimeMode: runtime.mode, projected }) : { state, changed: false };
    state = maintained.state;
    // A combined legacy maintenance turn already projects its reference state.
    // Busy/paused turns still project observations but cannot run policy effects.
    const projection = projected ? { state, changed: false }
      : await (allowMaintenance ? projectRuntime : project)({ state, runtime });
    let changed = maintained.changed || projection.changed;
    if (referencePreparation) {
      const continued = await referencePreparation.advance({ state: projection.state,
        allowStart: resourceAvailable || projection.state.missions?.find(mission => mission.id === projection.state.activeMissionId)?.executionMode === 'generate-only' });
      if (continued.changed) return { state: continued.state, changed: true };
    }
    // Pausing suppresses new Agent/iteration work, but a benchmark command
    // already committed in state owns a queue slot and must still be allowed
    // to submit/poll to reach a terminal outcome. This does not enable
    // adoption or the next round while the Mission remains paused.
    if (!queueAlreadyAdvanced) await advanceQueue({ state: projection.state });
    // Candidate evidence and CPU generation advance while the one GPU queue is
    // busy. Device preparation keeps the same live resource guard.
    if (isAgentDirectedIteration(projection.state)) {
      const pending = pendingTests ? await pendingTests.advance({ state: projection.state,
        ...(projected ? { missionId: projection.state.activeMissionId } : {}),
        allowStart: allowDeviceWork && await canUseTestResources(),
        allowGeneration: process.env.NO_AUTO_LOOP !== '1' && canStart(projection.state) }) : projection;
      const advanced = await runtimeAdvance.advance({ state: pending.state, allowNewWork: false, allowCandidateApply: true });
      return { state: advanced.state, changed: changed || pending.changed || advanced.changed };
    }
    // Queue ownership includes waiting and unknown claims. While it is held,
    // Agent observation, budget/release and resolved-test clock closure, plus an
    // already admitted candidate's CPU patch application may proceed. Collected
    // terminal rounds may count and prepare only the next CPU generation. Terminal
    // collection and every new device/test preparation still defer.
    if (!allowDeviceWork || !await canUseTestResources()) {
      const held = await runtimeAdvance.advance({ state: projection.state, allowNewWork: false, allowCandidateApply: true });
      return { state: held.state, changed: changed || held.changed };
    }
    const benchmark = await benchmarkProjection.project({ state: projection.state });
    changed ||= benchmark.changed;
    const pending = pendingTests ? await pendingTests.advance({ state: benchmark.state, ...(projected ? { missionId: benchmark.state.activeMissionId } : {}) }) : benchmark;
    changed ||= pending.changed;
    const adoption = canStart(pending.state) ? await repositoryAdoption.adopt({ state: pending.state }) : { state: pending.state, changed: false };
    changed ||= adoption.changed;
    const advanced = await runtimeAdvance.advance({ state: adoption.state });
    changed ||= advanced.changed;
    return { state: advanced.state, changed };
  };

  return Object.freeze({ advance, advanceQueue, canAdvanceQueue, canStartCpuGeneration, project });
};
