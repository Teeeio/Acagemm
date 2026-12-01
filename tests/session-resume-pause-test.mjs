import assert from 'node:assert/strict';
import { createRuntimeAdvanceService } from '../client-runtime/application/runtime-advance-service.mjs';
import { buildCandidateMetadataRepair, buildIterationPlanningContext } from '../client-runtime/candidate-generation/iteration-plan.mjs';
import { observeCandidateSource } from '../client-runtime/candidate-generation/source-observation.mjs';

// Injected CPU policy ports only. No provider, queue or device is started.
for (const failureAt of ['autopilot', 'iteration', 'metadata-repair']) {
  for (const code of ['AGENT_SESSION_RESUME_MISSING', 'AGENT_SESSION_RESUME_FAILED']) {
    const mission = { id: 'MIS_RESUME_PAUSE', missionPaused: false,
      semanticSnapshot: { digest: `sha256:${'a'.repeat(64)}` } };
    const state = {
      activeMissionId: mission.id, missions: [mission], missionPaused: false,
      missionBudgetMs: 1_800_000, missionBudgetStartedAt: '2026-10-29T12:00:00.000Z',
      iterationStats: { loopStatus: 'running', round: 2, roundBudget: {
        roundId: 'MIS_RESUME_PAUSE:round:3', roundNumber: 3,
        startedAt: '2026-10-29T12:10:00.000Z', deadlineAt: '2026-10-29T12:25:00.000Z',
        budgetMs: 900_000, status: 'active',
      } },
      currentBest: { candidateId: 'retained-best', candidateDigest: 'sha256:retained', value: 4.2 },
      agent: { status: 'completed', runId: 'old-run', threadId: 'retained-session', currentAction: null,
        resourceRelease: { confirmed: true, status: 'confirmed' } },
      benchmark: { status: 'idle' }, runtimeEvents: [],
    };
    if (failureAt === 'metadata-repair') {
      const candidate = { id: 'repair-candidate', files: 'run.py',
        patchDigest: `sha256:${'b'.repeat(64)}`, sourceRunId: state.agent.runId };
      const planningContext = buildIterationPlanningContext({ mission, runId: candidate.sourceRunId,
        roundId: state.iterationStats.roundBudget.roundId, requireValidatedPlan: true });
      const sourceObservation = observeCandidateSource({ mission, candidate, requiredFiles: ['run.py'],
        sourceFiles: { 'run.py': 'def run(inputs):\n    return inputs + 1\n' } });
      const metadataRepair = buildCandidateMetadataRepair({ mission, candidate, planningContext, sourceObservation,
        planning: { passed: false, code: 'CANDIDATE_ITERATION_PLAN_REQUIRED', detail: 'Missing formal plan metadata.' } });
      assert.ok(metadataRepair, 'the busy repair route must receive a genuine source-bound repair DTO');
      state.agent.candidateValidation = { metadataRepair };
    }
    const originalBudget = structuredClone(state.iterationStats.roundBudget);
    const originalBest = structuredClone(state.currentBest);
    const originalMissionClock = state.missionBudgetStartedAt;
    const calls = { autopilot: 0, iteration: 0, reconciled: 0 };
    const error = Object.assign(new Error('The original session cannot be resumed.'), { code });
    const service = createRuntimeAdvanceService({
      autopilot: {
        advance: async current => {
          calls.autopilot += 1;
          if (failureAt === 'autopilot') throw error;
          return { state: structuredClone(current), action: 'none' };
        },
      },
      advanceIteration: async () => { calls.iteration += 1; throw error; },
      iteration: {}, detectGuard: () => null,
      reconcileWorkflowState: current => { calls.reconciled += 1; return { state: current, changed: false }; },
    });

    const allowNewWork = failureAt !== 'metadata-repair';
    const paused = await service.advance({ state, allowNewWork });
    assert.equal(paused.changed, true);
    assert.equal(paused.actions.iteration, 'agent_session_resume_failed');
    assert.equal(paused.state.missionPaused, true);
    assert.equal(paused.state.missions[0].missionPaused, true);
    assert.equal(paused.state.iterationStats.loopStatus, 'needs_human');
    assert.equal(paused.state.iterationStats.loopStatusReason, 'agent_session_resume_failed');
    assert.equal(paused.state.agent.error.code, code);
    assert.equal(paused.state.agent.threadId, 'retained-session');
    assert.equal(paused.state.agent.currentAction, null);
    assert.equal(service.canStartNewWork(paused.state), false);
    assert.deepEqual(paused.state.iterationStats.roundBudget, originalBudget);
    assert.deepEqual(paused.state.currentBest, originalBest);
    assert.equal(paused.state.missionBudgetStartedAt, originalMissionClock);
    assert.equal(paused.state.missionBudgetMs, 1_800_000);
    const expectedCalls = { autopilot: failureAt === 'metadata-repair' ? 0 : 1,
      iteration: failureAt === 'autopilot' ? 0 : 1, reconciled: 0 };
    assert.deepEqual(calls, expectedCalls);

    // A persisted restart must not silently launch another conversation.
    const restarted = JSON.parse(JSON.stringify(paused.state));
    const snapshot = structuredClone(restarted);
    const held = await service.advance({ state: restarted, allowNewWork });
    assert.equal(held.changed, false);
    assert.equal(held.actions.iteration, 'paused');
    assert.deepEqual(held.state, snapshot);
    assert.deepEqual(calls, expectedCalls);
  }
}

console.log('[session-resume-pause] ordinary and busy metadata-repair continuation failures pause both Mission views once and preserve session, budget and best across restart');
