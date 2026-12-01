import { createAutopilotService } from '../client-runtime/application/autopilot-service.mjs';
import assert from 'node:assert/strict';
// In-memory application/route integration; Provider and workspace ports are doubles.
import { createRunService } from '../client-runtime/application/run-service.mjs';
import { createRunRoutes } from '../client-runtime/server/run-routes.mjs';
import { createAutopilotFixedProfileService } from '../client-runtime/application/autopilot-fixed-profile-service.mjs';
import { createAgentRoundService } from '../client-runtime/application/agent-round-service.mjs';
import { fixedOperatorProfiles, fixedOperatorTestMatrix, isFixedOperatorMission } from '../client-runtime/fixed-operator-profiles.mjs';
import { ensureRoundBudgetStarted, completeRoundBudget, ROUND_BUDGET_MS } from '../client-runtime/round-budget-contract.mjs';
import { emptyExperienceStore, retrieveExperienceContext } from '../client-runtime/experience-contract.mjs';
import { MAX_ROUNDS } from '../client-runtime/iteration-loop.mjs';
import { createMissionProjectState } from '../client-runtime/mission-project-state.mjs';
import { normalizeMissionBudgetMs } from '../client-runtime/mission-state-shapes.mjs';
import { createWorkflowCommandPolicy } from '../client-runtime/application/workflow-command-policy.mjs';
import { createAgentCommands } from '../client-runtime/application/agent-commands.mjs';
import { executeCommand, inspectCommandJournal, reconcileCommandJournal, hashKey } from '../client-runtime/command-journal.mjs';
import { isStrictZeroSourceMission, selectResearchBaselineSource } from '../client-runtime/baseline-resolver.mjs';
import { assertMissionIntent as assertRealMissionIntent } from '../client-runtime/mission-intent.mjs';
import { freezeSemanticSnapshot } from '../client-runtime/semantic-snapshot.mjs';
import { createMissionDraft } from '../tools/local-c500-tester/mission-form.mjs';
import { missionSpecificationFromForm } from '../tools/local-c500-tester/mission-spec.mjs';

const base = { activeMissionId: 'MIS_1', missions: [{ id: 'MIS_1', goal: 'optimize' }, { id: 'MIS_2', goal: 'second goal' }], iterationStats: {}, baseline: { status: 'complete' } };
const selections = [];
const make = (overrides = {}) => ({ missionState: { selectMission(state, id) { selections.push(id); state.activeMissionId = id; return state; } }, loadState: async () => structuredClone({ ...base, ...overrides.state }), persistState: async (state) => state, executeCommand: async ({ type, state }) => ({ status: 'applied', state, result: { runId: `RUN_${type}` } }), journal: {}, registry: {}, agentRuntime: { async describe() { return { mode: 'fixture' }; } }, buildRuntimePreflight: async () => ({ ready: true, workspace: '/tmp/workspace' }), nowMs: () => Date.parse('2026-09-07T00:00:00.000Z'), assertMissionIntent() {}, isStrictZeroSourceMission: () => false, isFixedOperatorMission: () => false, ...overrides });
const service = createRunService(make());
assert.equal((await service.start('MIS_1', {})).result.result.runId, 'RUN_runs');
const activeService = createRunService(make({ state: { agent: { runId: 'RUN_ACTIVE', status: 'running' } } }));
await assert.rejects(activeService.start('MIS_1', {}), error => error.code === 'AGENT_RUN_ALREADY_ACTIVE' && error.status === 409);
const selected = await service.start('MIS_2', {});
assert.equal(selected.result.state.activeMissionId, 'MIS_2');
assert.deepEqual(selections, ['MIS_2']);
let resumeFailureSaved;
const resumeFailure = createRunService(make({
  state: { agent: { missionId: 'MIS_1', runId: 'prior-run', status: 'completed', threadId: 'same-session' } },
  executeCommand: async () => { throw Object.assign(new Error('Original session cannot be resumed'), { code: 'AGENT_SESSION_RESUME_FAILED' }); },
  persistState: async state => { resumeFailureSaved = structuredClone(state); return state; },
}));
await assert.rejects(resumeFailure.start('MIS_1', {}), { code: 'AGENT_SESSION_RESUME_FAILED' });
assert.equal(resumeFailureSaved.missionPaused, true);
assert.equal(resumeFailureSaved.missions[0].missionPaused, true);
assert.equal(resumeFailureSaved.iterationStats.loopStatusReason, 'agent_session_resume_failed');
assert.equal(resumeFailureSaved.agent.threadId, 'same-session', 'failure retains the original session instead of starting a replacement');
assert.equal(resumeFailureSaved.agent.error.code, 'AGENT_SESSION_RESUME_FAILED');
assert.throws(() => createRunService(make({ missionState: undefined })), TypeError);
await assert.rejects(service.start('missing', {}), (error) => error.code === 'MISSION_NOT_FOUND');
const fixed = createRunService(make({ isFixedOperatorMission: () => true }));
const firstFixed = await fixed.start('MIS_1', {});
assert.equal(firstFixed.kind, 'armed');
assert.equal(firstFixed.payload.state.iterationStats.roundBudget.status, 'active');
assert.equal(firstFixed.payload.state.iterationStats.roundBudget.roundId, 'MIS_1:round:1', 'first fixed arming freezes its initial clock before 202');
const strict = createRunService(make({ state: { baseline: { status: 'idle' } }, isStrictZeroSourceMission: () => true, selectResearchBaselineSource: () => null }));
assert.equal((await strict.start('MIS_1', {})).kind, 'research');
const epoch = Date.parse('2026-09-07T00:00:00.000Z');
const profile = fixedOperatorProfiles.find(item => item.iterationPolicy);
const fixedMission = { id: 'MIS_1', projectId: 'PROJECT_1', goal: 'optimize the frozen operator', operatorProfile: structuredClone(profile), sourcePolicy: { webResearchEnabled: false }, hardware: ['C550'] };
const fixedState = () => {
  const state = { activeMissionId: fixedMission.id, missions: [structuredClone(fixedMission)],
    stage: 'published', knowledgeMaintenance: { status: 'completed' },
    agent: { runId: 'old-published-run', status: 'completed', resourceRelease: { confirmed: true } },
    baseline: { status: 'complete' }, benchmark: { status: 'idle' }, researchAgent: { status: 'idle' },
    missionBudgetStartedAt: new Date(epoch).toISOString(), missionBudgetMs: 3600000,
    testMatrix: fixedOperatorTestMatrix(profile), runHistory: [],
    iterationStats: { round: 0, performanceRounds: 1, currentRoundCorrectnessAttempts: 0, currentRoundGenerationAttempts: 0, loopStatus: 'completed' } };
  ensureRoundBudgetStarted(state, { nowMs: epoch });
  completeRoundBudget(state, { nowMs: epoch + 1000 });
  return state;
};
const fixedHarness = (initial, options = {}) => {
  let persisted = structuredClone(initial);
  let clock = options.nowMs ?? epoch + ROUND_BUDGET_MS + 1000;
  const calls = { saves: 0, commands: 0, preflights: 0, responses: 0 };
  const runs = createRunService(make({ isFixedOperatorMission,
    loadState: async () => structuredClone(persisted),
    persistState: async state => { calls.saves++; persisted = structuredClone(state); return state; },
    executeCommand: async () => { calls.commands++; throw new Error('Fixed arming must not invoke the normal runs journal plan.'); },
    registry: { runs: { plan: () => { throw new Error('Fixed API bypasses normal runs.plan.'); } } },
    agentRuntime: { describe: async () => ({ mode: options.runtimeMode || 'fixture' }) },
    nowMs: () => clock,
    buildRuntimePreflight: async () => { calls.preflights++; if (options.preflightClock != null) clock = options.preflightClock; return { ready: true, workspace: 'test-workspace' }; },
  }));
  const route = createRunRoutes({ runs, readJson: async request => request.body,
    json: (response, status, payload) => { calls.responses++; Object.assign(response, { status, payload }); } });
  const request = async (body = {}) => {
    const response = {};
    await route({ request: { method: 'POST', body }, response, url: new URL('http://test.local/api/missions/MIS_1/runs') });
    return response;
  };
  return { request, calls, snapshot: () => structuredClone(persisted), nowMs: () => clock, setClock: value => { clock = value; } };
};

const continuedFixedState = fixedState();
Object.assign(continuedFixedState.agent, { missionId: fixedMission.id, runtimeKind: 'codex-cli',
  workspace: 'test-workspace', threadId: 'fixed-mission-session' });
const continuedFixed = fixedHarness(continuedFixedState, { runtimeMode: 'codex-cli' });
const continuedArming = await continuedFixed.request();
assert.equal(continuedArming.payload.state.agent.runId, null, 'arming keeps its original initial-generation gate');
assert.equal(continuedArming.payload.state.agent.resumeThreadId, 'fixed-mission-session');
assert.equal(continuedArming.payload.state.agent.resumeSourceRunId, 'old-published-run', 'arming retains the source run before clearing its active run ID');
assert.equal(continuedArming.payload.state.agent.workspace, 'test-workspace');

for (const [field, limit, reason] of [
  ['performanceRounds', profile.iterationPolicy.performanceRounds, 'fixed_rounds_complete'],
  ['currentRoundCorrectnessAttempts', profile.iterationPolicy.maxCorrectnessAttempts, 'correctness_failed'],
  ['currentRoundGenerationAttempts', profile.iterationPolicy.maxGenerationAttempts, 'candidate_generation_failed'],
]) {
  const exhausted = fixedState();
  exhausted.iterationStats[field] = limit;
  const harness = fixedHarness(exhausted);
  await assert.rejects(harness.request(), error => error.status === 409 && error.code === 'FIXED_OPERATOR_RUN_BLOCKED'
    && error.details?.reason === reason && typeof error.details.nextAction === 'string',
  'the actual fixed POST route must reject ' + reason + ' before acknowledging armed');
  assert.equal(harness.calls.saves, 0);
  assert.equal(harness.calls.commands, 0);
  assert.equal(harness.calls.responses, 0, 'a failed fixed admission must not send 202');
  assert.deepEqual(harness.snapshot(), exhausted, 'fixed rejection must not clear limits or completed state');
}
assert.throws(() => createRunService(make({ nowMs: undefined })), TypeError);

const totalExpired = fixedState();
const totalHarness = fixedHarness(totalExpired, { nowMs: epoch + totalExpired.missionBudgetMs });
await assert.rejects(totalHarness.request(), error => error.code === 'FIXED_OPERATOR_RUN_BLOCKED' && error.details.reason === 'total_budget');
assert.equal(totalHarness.calls.saves, 0);
const maxRounds = fixedState();
maxRounds.missionBudgetMs = null;
maxRounds.iterationStats.round = MAX_ROUNDS;
const maxHarness = fixedHarness(maxRounds);
await assert.rejects(maxHarness.request(), error => error.code === 'FIXED_OPERATOR_RUN_BLOCKED' && error.details.reason === 'max_rounds');
assert.equal(maxHarness.calls.saves, 0);
const unsettled = fixedState();
unsettled.stage = 'evidence';
unsettled.knowledgeMaintenance.status = 'idle';
const unsettledHarness = fixedHarness(unsettled);
await assert.rejects(unsettledHarness.request(), error => error.code === 'ROUND_BUDGET_ALREADY_COMPLETED'
  && error.status === 409 && typeof error.details?.nextAction === 'string');
assert.equal(unsettledHarness.calls.responses, 0, 'manual fixed API cannot invent automatic evidence settlement permission');
assert.deepEqual(unsettledHarness.snapshot(), unsettled);
const expired = fixedState();
expired.stage = 'diagnosis';
expired.iterationStats.roundBudget.status = 'active';
const expiredHarness = fixedHarness(expired);
await assert.rejects(expiredHarness.request({ resume: true, allowSettledRestart: true, completedRoundId: expired.iterationStats.roundBudget.roundId, roundBudget: { status: 'completed' } }),
  error => error.code === 'FIXED_OPERATOR_RUN_BLOCKED' && error.details.reason === 'round_budget',
  'body fields cannot forge admission permission or replace the persisted expired budget');
assert.equal(expiredHarness.calls.saves, 0);
const preflightStart = epoch + ROUND_BUDGET_MS + 1000;
const lateHarness = fixedHarness(fixedState(), { nowMs: preflightStart, preflightClock: preflightStart + ROUND_BUDGET_MS });
await assert.rejects(lateHarness.request(), error => error.code === 'ROUND_BUDGET_EXCEEDED'
  && error.status === 409 && typeof error.details?.nextAction === 'string',
'a manual budget frozen before preflight must expire even while the old snapshot remains published');
assert.equal(lateHarness.calls.preflights, 1);
assert.equal(lateHarness.calls.saves, 0);
assert.equal(lateHarness.calls.responses, 0);

const contextFor = (roundId, clock) => retrieveExperienceContext(emptyExperienceStore(), {
  projectId: fixedMission.projectId, missionId: fixedMission.id, roundId,
  scope: { operator: profile.operator, hardware: fixedMission.hardware }, allowedProjectIds: [],
}, { now: new Date(clock).toISOString() });
const runThroughActualServices = async (harness, armedState, expectedBudget, expectedRetryMode) => {
  let launches = 0;
  let preparedContexts = 0;
  const seenRetries = [];
  const agentRound = createAgentRoundService({
    nowMs: harness.nowMs,
    resetMissionRunState: state => { state.stage = 'diagnosis'; state.agent = { status: 'idle' }; state.benchmark = { status: 'idle' }; },
    resetMissionWorkspace: async () => { throw new Error('No reference workspace effect is expected.'); },
    createWorkspaceCheckpoint: async () => { throw new Error('No managed workspace effect is expected.'); },
    startAgentRun: () => { throw new Error('No simulation fallback is expected.'); },
    appendRuntimeEvent() {}, isManagedWorkspaceRuntimeMode: () => false,
    roundExperience: {
      collect: async () => ({ status: 'skipped' }),
      prepare: async ({ state, roundId }) => {
        preparedContexts++;
        const context = state.iterationStats.roundExperience?.roundId === roundId
          ? state.iterationStats.roundExperience : contextFor(roundId, harness.nowMs());
        state.iterationStats.roundExperience = context;
        return context;
      },
    },
    agentRuntime: { startRun: async ({ state, roundId, experienceContext }) => {
      launches++;
      assert.deepEqual(state.iterationStats.roundBudget, expectedBudget, 'actual AgentRound consumes the API-frozen budget without restarting it');
      assert.equal(roundId, expectedBudget.roundId);
      assert.equal(experienceContext.roundId, expectedBudget.roundId);
      state.agent = { runId: 'injected-provider-' + launches, status: 'running', resourceRelease: { confirmed: false } };
      return { handled: true, state };
    } },
  });
  const autopilot = createAutopilotFixedProfileService({
    isResearchAgentActive: agent => agent.status === 'running',
    startResearch: async () => { throw new Error('Research is explicitly disabled for this integration.'); },
    researchDirForMission: () => 'unused', appendRuntimeEvent() {},
    startMainRound: async ({ state, goal, retryMode }) => {
      seenRetries.push(retryMode);
      return agentRound.startRound({ state, mission: fixedMission, goal, workspace: 'injected-workspace', runtimeMode: 'test-provider' });
    },
  });
  const started = await autopilot.advance({ state: armedState, mission: fixedMission });
  assert.equal(started.action, 'candidate_agent_started');
  assert.equal(launches, 1);
  assert.equal(preparedContexts, 1);
  assert.deepEqual(seenRetries, [expectedRetryMode]);
  assert.equal(started.state.iterationStats.roundExperience.roundId, expectedBudget.roundId);
  assert.equal((await autopilot.advance({ state: started.state, mission: fixedMission })).action, 'none');
  assert.equal(launches, 1, 'repeated Autopilot observation cannot start a second Agent');
  return started.state;
};

const publishedRemaining = fixedState();
publishedRemaining.iterationStats.roundExperience = contextFor(publishedRemaining.iterationStats.roundBudget.roundId, epoch);
const remainingHarness = fixedHarness(publishedRemaining);
const admitted = await remainingHarness.request();
assert.equal(admitted.status, 202);
assert.equal(admitted.payload.armed, true);
const admittedBudget = structuredClone(admitted.payload.state.iterationStats.roundBudget);
assert.equal(admittedBudget.roundNumber, 2, 'real fixed manual API receives a new monotonic identity when settled and under the fixed limits');
assert.equal(admittedBudget.status, 'active');
assert.equal(admittedBudget.startedAt, new Date(remainingHarness.nowMs()).toISOString());
assert.equal(admitted.payload.state.stage, 'candidate');
assert.deepEqual(admitted.payload.state.testMatrix, publishedRemaining.testMatrix);
assert.deepEqual(admitted.payload.state.missions[0].operatorProfile, profile);
assert.equal(admitted.payload.state.iterationStats.round, 0);
assert.equal(admitted.payload.state.iterationStats.performanceRounds, 1);
assert.equal(admitted.payload.state.missionBudgetStartedAt, publishedRemaining.missionBudgetStartedAt);
remainingHarness.setClock(remainingHarness.nowMs() + 1000);
const duplicateArming = await remainingHarness.request();
assert.deepEqual(duplicateArming.payload.state.iterationStats.roundBudget, admittedBudget, 'repeated manual arming cannot refresh active time');
const running = await runThroughActualServices(remainingHarness, duplicateArming.payload.state, admittedBudget, 'generation');
assert.equal(running.iterationStats.round, 0);
assert.equal(running.iterationStats.performanceRounds, 1);
assert.notEqual(running.iterationStats.roundExperience.roundId, publishedRemaining.iterationStats.roundExperience.roundId);
assert.equal(remainingHarness.calls.commands, 0, 'this tests the real fixed branch, not normal journal runs.plan');

const repair = fixedState();
repair.stage = 'diagnosis';
repair.knowledgeMaintenance.status = 'idle';
repair.iterationStats.roundBudget.status = 'active';
repair.iterationStats.performanceRounds = 0;
repair.iterationStats.currentRoundCorrectnessAttempts = 1;
repair.iterationStats.correctnessEstablished = false;
repair.iterationStats.roundExperience = contextFor(repair.iterationStats.roundBudget.roundId, epoch);
const repairHarness = fixedHarness(repair, { nowMs: epoch + 5000 });
const armedRepair = await repairHarness.request();
assert.deepEqual(armedRepair.payload.state.iterationStats.roundBudget, repair.iterationStats.roundBudget);
const repaired = await runThroughActualServices(repairHarness, armedRepair.payload.state, repair.iterationStats.roundBudget, 'correctness');
assert.equal(repaired.iterationStats.currentRoundCorrectnessAttempts, 1, 'manual arming and AgentRound cannot reset fixed correctness attempts');
assert.equal(repaired.iterationStats.currentRoundGenerationAttempts, 0);
assert.deepEqual(repaired.iterationStats.roundExperience, repair.iterationStats.roundExperience);
console.log('[run-service] route/service integration passed: fixed synchronous rejection, frozen arming, actual Autopilot/AgentRound with injected effects, and ordinary starts');

// Explicit draft admission uses the real domain-created shape, mutation policy,
// Agent command and journal. Only persistence, Provider and workspace effects are
// in-memory ports; loading deliberately returns the shared object, not a clone.
const missionDomain = createMissionProjectState({ rootDir: '', workspaceDir: '',
  workspaceDirForMission: id => `memory/${id}`, missionSourceDirFor: id => `memory/${id}/sources` });
const draftState = (input = {}) => {
  const state = { missions: [], projects: [], activeMissionId: null, stateVersion: 1, commandJournalSeq: 0 };
  missionDomain.createMission(state, {
    goal: 'Optimize the declared generic operator', repository: 'memory-repo', hardware: ['nvidia-gpu'],
    implementation: { language: 'python' }, missionPaused: true, missionBudgetMs: 600000,
    baseline: { status: 'missing', materializer: { status: 'completed', result: {
      runPy: 'def reference(inputs):\n    return inputs\ndef get_test_cases():\n    return []\n',
    } } }, ...input,
  });
  // A saved JSON snapshot has separate active/record objects even where domain
  // construction temporarily shares nested baseline values.
  return JSON.parse(JSON.stringify(state));
};
const draftHarness = (initial = draftState(), options = {}) => {
  let persisted = structuredClone(initial);
  const loaded = persisted;
  let clock = epoch;
  const calls = { saves: 0, selections: 0, preflights: 0, effects: 0, responses: 0, intents: 0 };
  const entries = [];
  const journal = {
    findByKey: async key => structuredClone(entries.findLast(entry => entry.idempotencyKey === key) || null),
    entriesAfter: async seq => structuredClone(entries.filter(entry => entry.seq > seq)),
    nextSeq: async () => entries.length + 1,
    append: async entry => { entries.push(structuredClone(entry)); },
    patch: async (seq, fields) => { Object.assign(entries.find(entry => entry.seq === seq), structuredClone(fields)); },
  };
  const agentRuntime = {
    // This immediate CPU mock has no Provider call; expose its own cap to real admission.
    describe: async () => ({ mode: 'test-provider', mainAgentBudgetMs: 60_000 }),
    startRun: async ({ state, goal }) => {
      calls.effects++;
      assert.equal(state.missionPaused, false, 'only the working clone is admitted before launch');
      assert.deepEqual(loaded, initial, 'starting an external effect must not have changed the loaded draft');
      const active = state.missions.find(item => item.id === state.activeMissionId);
      if (active.executionMode === 'generate-only') {
        assert.equal(active.semanticSnapshot.status, 'frozen', 'the Agent prompt receives the actual frozen semantics');
        assert.deepEqual(active.semanticSnapshot, entries[0].intent.generationAdmission.semanticSnapshot);
      }
      if (active.sourcePolicy?.mode === 'existing-source-project') {
        assert.equal(active.semanticSnapshot.status, 'frozen', 'ordinary source iteration freezes semantics before Provider effects');
        assert.deepEqual(state.semanticSnapshot, active.semanticSnapshot);
      }
      if (options.effectFailure) throw Object.assign(new Error('Provider outcome unknown'), { code: 'FIXTURE_EFFECT_FAILED' });
      state.agent = { ...state.agent, runId: 'fixture-draft-run', status: 'running', goal };
      return { handled: true, state };
    },
  };
  const unexpectedEffect = () => { throw new Error('Draft start must not fall back to research, simulation, or filesystem effects.'); };
  const registry = createAgentCommands({ agentRuntime, hashKey, now: () => new Date(clock),
    resetMissionRunState: missionDomain.resetMissionRunState, isManagedWorkspaceRuntimeMode: () => false,
    resetMissionWorkspace: unexpectedEffect, createWorkspaceCheckpoint: unexpectedEffect,
    startAgentRun: unexpectedEffect, mkdir: unexpectedEffect, researchDirForMission: unexpectedEffect,
    appendRuntimeEvent() {},
    roundExperience: options.roundExperience || (options.prepareFailure ? { preflightCollection: async () => {
      throw Object.assign(new Error('Read-only collection preflight refused'), { code: 'FIXTURE_PREPARE_FAILED' });
    } } : undefined),
  });
  const { guardMutation } = createWorkflowCommandPolicy({ normalizeMissionBudgetMs, now: () => new Date(clock) });
  const runs = createRunService({
    loadState: async () => persisted,
    persistState: async state => {
      calls.saves++;
      if (options.saveFailure) throw Object.assign(new Error('Injected persistence failure'), { code: 'FIXTURE_SAVE_FAILED' });
      missionDomain.projectActiveMission(state);
      state.stateVersion++;
      persisted = structuredClone(state);
      return persisted;
    },
    missionState: { selectMission: (...args) => { calls.selections++; return missionDomain.selectMission(...args); } },
    executeCommand, journal, registry, guardMutation, agentRuntime,
    nowMs: () => clock, isStrictZeroSourceMission, isFixedOperatorMission, selectResearchBaselineSource,
    assertMissionIntent: (...args) => {
      calls.intents++;
      if (options.intentFailure) throw Object.assign(new Error('Invalid Mission intent'), { code: 'FIXTURE_INTENT_FAILED' });
      if (options.realIntent) return assertRealMissionIntent(...args);
    },
    buildRuntimePreflight: async () => {
      calls.preflights++;
      if (options.preflightClock != null) clock = options.preflightClock;
      if (options.preflightFailure) return { ready: false, workspaceCheck: { ready: true },
        agentCheck: { ready: false, code: 'AGENT_CLI_UNAVAILABLE', detail: 'Fixture CLI unavailable' } };
      return { ready: true, workspace: 'memory/workspace' };
    },
  });
  const route = createRunRoutes({ runs, readJson: async request => request.body,
    json: (response, status, payload) => { calls.responses++; Object.assign(response, { status, payload }); } });
  return { calls, entries, loaded, snapshot: () => structuredClone(persisted), setClock: value => { clock = value; },
    recover: () => reconcileCommandJournal(structuredClone(persisted), { journal, registry }),
    inspect: () => inspectCommandJournal(structuredClone(persisted), { journal, registry }),
    request: async (body = { startDraft: true }, missionId = initial.activeMissionId) => {
      const response = {};
      assert.equal(await route({ request: { method: 'POST', body }, response,
        url: new URL(`http://test.local/api/missions/${missionId}/runs`) }), true);
      return response;
    },
  };
};

const savedDraft = draftState();
const draftRun = draftHarness(savedDraft);
const draftResponse = await draftRun.request({ startDraft: true, goal: 'Use the frozen independent oracle' });
assert.equal(draftResponse.status, 202);
assert.equal(draftResponse.payload.runId, 'fixture-draft-run');
assert.equal(draftResponse.payload.state.agent.goal, 'Use the frozen independent oracle');
assert.equal(draftRun.snapshot().missionPaused, false);
assert.equal(draftRun.snapshot().missions[0].missionPaused, false);
assert.equal(draftRun.snapshot().missionBudgetStartedAt, new Date(epoch).toISOString());
assert.equal(draftRun.snapshot().iterationStats.roundBudget.status, 'active');
assert.equal(draftRun.snapshot().iterationStats.round, 0);
assert.deepEqual(draftRun.snapshot().testMatrix, savedDraft.testMatrix);
assert.deepEqual(draftRun.snapshot().baseline, savedDraft.baseline, 'declared artifact is not upgraded into measured baseline evidence');
assert.deepEqual(draftRun.loaded, savedDraft);
assert.equal(draftRun.calls.saves, 1, 'unpause and run state share one persistence');
assert.equal(draftRun.calls.effects, 1);
assert.equal(draftRun.entries[0].type, 'runs');
assert.equal(draftRun.entries[0].status, 'applied');
await assert.rejects(draftRun.request(), error => error.code === 'MISSION_DRAFT_START_INVALID');
assert.equal(draftRun.calls.effects, 1, 'a second explicit draft start cannot launch again');

const sourceDraft = draftState({ sourcePolicy: { mode: 'existing-source-project' } });
const sourceStart = draftHarness(sourceDraft);
assert.equal(sourceDraft.missions[0].semanticSnapshot.status, 'draft');
assert.equal((await sourceStart.request()).payload.runId, 'fixture-draft-run');
assert.equal(sourceStart.snapshot().missions[0].semanticSnapshot.status, 'frozen');
assert.deepEqual(sourceStart.snapshot().semanticSnapshot, sourceStart.snapshot().missions[0].semanticSnapshot);
assert.deepEqual(sourceStart.snapshot().baseline, sourceDraft.baseline);
assert.deepEqual(sourceStart.snapshot().testMatrix, sourceDraft.testMatrix);
assert.deepEqual(sourceStart.loaded, sourceDraft, 'freezing the admitted clone preserves the original shared draft');
assert.equal(sourceStart.calls.effects, 1);
assert.equal(sourceStart.snapshot().missions[0].executionMode, sourceDraft.missions[0].executionMode);

const assertDraftDenied = async (initial, code, options = {}, body = { startDraft: true }, status = 409) => {
  const harness = draftHarness(initial, options);
  await assert.rejects(harness.request(body), error => error.code === code && error.status === status);
  assert.deepEqual(harness.snapshot(), initial, 'rejection leaves all persisted fields unchanged');
  assert.deepEqual(harness.loaded, initial, 'rejection cannot mutate shared load port data');
  assert.equal(harness.calls.saves, 0);
  assert.equal(harness.calls.effects, 0);
  assert.equal(harness.calls.selections, 0);
  assert.equal(harness.calls.responses, 0);
  assert.equal(harness.entries.length, 0, 'admission/preflight rejection happens before the journal');
  return harness;
};
await assertDraftDenied(draftState(), 'AGENT_CLI_UNAVAILABLE', { preflightFailure: true }, { startDraft: true }, 503);
await assertDraftDenied(draftState(), 'MISSION_BUDGET_EXCEEDED', { preflightClock: epoch + 600000 });
// Intent failure has its own typed error, but still must leave the draft paused.
const intentState = draftState();
const intentHarness = draftHarness(intentState, { intentFailure: true });
await assert.rejects(intentHarness.request(), error => error.code === 'FIXTURE_INTENT_FAILED');
assert.deepEqual(intentHarness.snapshot(), intentState);
assert.equal(intentHarness.entries.length, 0);
assert.equal(intentHarness.calls.effects, 0);

const staleDraftChanges = [
  value => { value.missionPaused = false; },
  value => { value.stage = 'candidate'; },
  value => { value.missionBudgetStartedAt = new Date(epoch).toISOString(); },
  value => { value.agent.status = 'running'; value.agent.runId = 'already-running'; },
  value => { value.agent.runId = 'old-run'; },
  value => { value.researchAgent.status = 'running'; value.researchAgent.runId = 'research-run'; },
  value => { value.baseline.materializer.status = 'running'; value.baseline.materializer.runId = 'materializer-run'; },
  value => { value.benchmark.status = 'queued'; value.benchmark.testTaskId = 'queued-test'; },
  value => { value.benchmark.result = { correctness: { passed: true } }; },
  value => { value.candidateEvaluations.push({ id: 'previous-candidate' }); },
  value => { value.currentBest.candidateId = 'previous-best'; },
  value => { value.runHistory.push({ runId: 'previous-run' }); },
  value => { value.iterationStats.round = 1; },
  value => { value.iterationStats.roundBudget = { status: 'completed' }; },
  value => { value.iterationStats.currentRoundGenerationAttempts = 1; },
  value => { value.iterationStats.loopStatus = 'stopped'; },
  value => { value.iterationStats.loopStatus = 'failed'; },
  value => { value.iterationStats.loopStatusReason = 'manual_stop'; },
];
for (const mutate of staleDraftChanges) {
  for (const recordOnly of [false, true]) {
    const state = draftState();
    mutate(recordOnly ? state.missions[0] : state);
    await assertDraftDenied(state, 'MISSION_DRAFT_START_INVALID');
  }
}
const notReady = draftState();
notReady.missions[0].status = 'completed';
await assertDraftDenied(notReady, 'MISSION_DRAFT_START_INVALID');
const differentOwner = draftState();
differentOwner.activeMissionId = 'other-owner';
const inactiveHarness = draftHarness(differentOwner);
await assert.rejects(inactiveHarness.request({ startDraft: true }, differentOwner.missions[0].id),
  error => error.code === 'MISSION_DRAFT_START_INVALID');
assert.equal(inactiveHarness.calls.selections, 0);
assert.deepEqual(inactiveHarness.snapshot(), differentOwner);

for (const artifact of [null, { status: 'failed' }, { status: 'completed', result: {} },
  ...['', '  ', 12].map(runPy => ({ status: 'completed', result: { runPy } }))]) {
  const state = draftState();
  state.baseline.materializer = artifact;
  await assertDraftDenied(state, 'GENERIC_MISSION_BASELINE_NOT_READY');
}
const mismatchedArtifact = draftState();
mismatchedArtifact.missions[0].baseline.materializer.result.runPy = '# another oracle';
await assertDraftDenied(mismatchedArtifact, 'GENERIC_MISSION_BASELINE_NOT_READY');
const injectedArtifact = draftState();
injectedArtifact.baseline.materializer = null;
await assertDraftDenied(injectedArtifact, 'GENERIC_MISSION_BASELINE_NOT_READY', {}, {
  startDraft: true, baseline: savedDraft.baseline, testMatrix: savedDraft.testMatrix,
});
for (const changeSpec of [
  spec => { spec.schemaVersion = 'unknown'; },
  spec => { spec.correctness.requestedCases = 0; },
  spec => { spec.correctness.requiredCategories = []; },
  spec => { spec.correctness.rtol = -1; },
  spec => { spec.benchmark.requiredProfiles = []; },
  spec => { spec.benchmark.primaryProfile = 'missing'; },
  spec => { spec.benchmark.repeats = 0; },
  spec => { spec.generation.deterministic = false; },
]) {
  const state = draftState();
  changeSpec(state.testMatrix.testSpec);
  state.missions[0].testMatrix.testSpec = structuredClone(state.testMatrix.testSpec);
  await assertDraftDenied(state, 'MISSION_DRAFT_TEST_SPEC_INVALID');
}
const staleSpec = draftState();
staleSpec.missions[0].testMatrix.testSpec.correctness.requestedCases++;
await assertDraftDenied(staleSpec, 'MISSION_DRAFT_TEST_SPEC_INVALID');

for (const recordOnly of [false, true]) {
  const blocked = draftState();
  (recordOnly ? blocked.missions[0] : blocked).workflowRecovery.resourceRelease = { confirmed: false, status: 'unconfirmed', resources: [] };
  await assertDraftDenied(blocked, 'MISSION_RESOURCE_RELEASE_PENDING');
}
const originalOwnerBlocked = structuredClone(differentOwner);
originalOwnerBlocked.workflowRecovery.resourceRelease = { confirmed: false, status: 'quarantined', resources: [] };
const ownerHarness = draftHarness(originalOwnerBlocked);
await assert.rejects(ownerHarness.request({ startDraft: true }, originalOwnerBlocked.missions[0].id),
  error => error.code === 'MISSION_RESOURCE_RELEASE_PENDING', 'original owner release barrier wins over target selection/admission');
assert.equal(ownerHarness.calls.selections, 0);
assert.equal(ownerHarness.calls.preflights, 0);
assert.equal(ownerHarness.entries.length, 0);
assert.deepEqual(ownerHarness.snapshot(), originalOwnerBlocked);

const strictDraft = draftState({ sourcePolicy: { mode: 'agent-research-only', strictZeroSource: true, allowSemanticFallback: true } });
await assertDraftDenied(strictDraft, 'BASELINE_SOURCE_UNRESOLVED');
const source = { repository: 'https://example.invalid/upstream', commit: 'frozen-commit', path: 'reference.py', authority: 'upstream' };
strictDraft.researchNotes = [{ id: 'verified-source-note', baselineSources: [source] }];
strictDraft.missions[0].researchNotes = structuredClone(strictDraft.researchNotes);
strictDraft.baseline.source = structuredClone(source);
strictDraft.missions[0].baseline.source = structuredClone(source);
const strictStart = draftHarness(strictDraft);
assert.equal((await strictStart.request()).payload.runId, 'fixture-draft-run');
assert.equal(strictStart.entries[0].type, 'runs', 'a ready strict draft never silently starts research');
const wrongSource = structuredClone(strictDraft);
wrongSource.missions[0].baseline.source.commit = 'different-required-commit';
await assertDraftDenied(wrongSource, 'BASELINE_SOURCE_UNRESOLVED');
const semanticSource = structuredClone(strictDraft);
semanticSource.researchNotes[0].baselineSources[0].authority = 'agent-semantic';
await assertDraftDenied(semanticSource, 'BASELINE_SOURCE_UNRESOLVED');

const fixedDraft = draftState({ operatorProfile: profile, testMatrix: fixedOperatorTestMatrix(profile) });
const fixedDraftHarness = draftHarness(fixedDraft);
const fixedDraftResponse = await fixedDraftHarness.request();
assert.equal(fixedDraftResponse.status, 202);
assert.equal(fixedDraftResponse.payload.armed, true);
assert.equal(fixedDraftHarness.snapshot().missionPaused, false);
assert.equal(fixedDraftHarness.snapshot().missions[0].missionPaused, false);
assert.equal(fixedDraftHarness.snapshot().iterationStats.roundBudget.status, 'active');
assert.deepEqual(fixedDraftHarness.snapshot().testMatrix, fixedDraft.testMatrix);
assert.equal(fixedDraftHarness.calls.effects, 0, 'fixed branch only arms the existing lifecycle');
assert.equal(fixedDraftHarness.entries.length, 0);
const noFixedArtifact = structuredClone(fixedDraft);
noFixedArtifact.baseline.materializer = null;
await assertDraftDenied(noFixedArtifact, 'GENERIC_MISSION_BASELINE_NOT_READY');
await assertDraftDenied(fixedDraft, 'AGENT_CLI_UNAVAILABLE', { preflightFailure: true }, { startDraft: true }, 503);

for (const body of [{}, { startDraft: false }, { startDraft: 'true' }]) {
  await assertDraftDenied(draftState(), undefined, {}, body);
}
for (const [options, code, journalStatus, effects] of [
  [{ prepareFailure: true }, 'FIXTURE_PREPARE_FAILED', 'failed', 0],
  [{ effectFailure: true }, 'FIXTURE_EFFECT_FAILED', 'preparing', 1],
  [{ saveFailure: true }, 'FIXTURE_SAVE_FAILED', 'prepared', 1],
]) {
  const initial = draftState();
  const harness = draftHarness(initial, options);
  await assert.rejects(harness.request(), error => error.code === code);
  assert.deepEqual(harness.snapshot(), initial);
  assert.deepEqual(harness.loaded, initial);
  assert.equal(harness.calls.responses, 0);
  assert.equal(harness.calls.effects, effects);
  assert.equal(harness.entries[0].status, journalStatus);
  assert.equal(harness.entries[0].effectStarted, effects > 0);
  const inspection = await harness.inspect();
  assert.equal(inspection.blocked.length, effects > 0 ? 1 : 0,
    'uncertain/unfinished external effects remain a journal recovery obligation, never a rolled-back draft');
  assert.equal(inspection.replayed.length, 0, 'inspection cannot replay external work');
  if (effects) {
    await assert.rejects(harness.request(), error => error.code === (options.effectFailure ? 'COMMAND_EFFECT_OUTCOME_UNKNOWN' : 'FIXTURE_SAVE_FAILED'));
    assert.equal(harness.calls.effects, 1, 'a retry cannot duplicate a journaled external effect');
  }
}
console.log('[run-service] explicit draft route passed: atomic admission, unavailable CLI, stale/started/stopped rejection, original-owner barrier, strict authority, fixed arming, and journal failure recovery');

for (const fixedProfile of [null, profile]) {
  const initial = draftState({ executionMode: 'generate-only', ...(fixedProfile ? { operatorProfile: fixedProfile, testMatrix: fixedOperatorTestMatrix(fixedProfile) } : {}) });
  initial.baseline.source = { authority: 'user-provided' };
  initial.missions[0].baseline.source = { authority: 'user-provided' };
  const harness = draftHarness(initial);
  const response = await harness.request();
  assert.equal(response.status, 202);
  assert.equal(response.payload.runId, 'fixture-draft-run', 'fixed generation-only must launch the same journaled Agent instead of baseline-first arming');
  assert.equal(harness.entries[0].intent.executionMode, 'generate-only');
  assert.equal(initial.missions[0].semanticSnapshot.status, 'draft', 'real create->start path must freeze, not depend on a pre-frozen fixture');
  assert.equal(harness.snapshot().missions[0].semanticSnapshot.status, 'frozen');
  assert.deepEqual(harness.entries[0].payload.generationAdmission.semanticSnapshot, harness.snapshot().missions[0].semanticSnapshot);
  assert.deepEqual(harness.snapshot().baseline, initial.baseline);
  assert.deepEqual(harness.snapshot().testMatrix, initial.testMatrix);
  assert.equal(harness.snapshot().missions[0].executionMode, 'generate-only');
  assert.equal(harness.calls.preflights, 1);
  assert.equal(harness.calls.effects, 1);
  await assert.rejects(harness.request(), error => error.code === 'GENERATION_ONLY_RUN_UNAVAILABLE');
  assert.equal(harness.calls.effects, 1);
  await assertDraftDenied(initial, 'AGENT_CLI_UNAVAILABLE', { preflightFailure: true }, { startDraft: true }, 503);
  await assertDraftDenied(initial, 'GENERATION_ONLY_RUN_UNAVAILABLE', {}, {});
  const missingOracle = structuredClone(initial);
  missingOracle.baseline.materializer = null;
  await assertDraftDenied(missingOracle, 'GENERIC_MISSION_BASELINE_NOT_READY');
  const pending = structuredClone(initial);
  pending.iterationStats.pendingValidation = { status: 'awaiting_backend' };
  await assertDraftDenied(pending, 'GENERATION_ONLY_PENDING_VALIDATION');
}
console.log('[run-service] generate-only generic/fixed starts retain oracle, source, matrix, budget and preflight; duplicate/pending starts denied');
const invalidSemantics = draftState({ executionMode: 'generate-only', semanticDraft: { operator: 'vector_add' } });
invalidSemantics.missions[0].semanticSnapshot.conflicts = [{ field: 'shape', severity: 'blocking', resolved: false }];
await assertDraftDenied(invalidSemantics, 'SEMANTIC_FREEZE_BLOCKED');

// A diagnosed read failure is committed before the API reports it. No provider
// work occurs; a fresh request may retry, but neither admitted clock is renewed.
for (const mode of ['iterate', 'generate-only']) {
  let broken = true;
  const options = { roundExperience: { prepare: async ({ state, mission, roundId }) => {
    if (!broken) return null;
    state.iterationStats.roundExperienceStatus = { status: 'failed', missionId: mission.id,
      projectId: mission.projectId, roundId, error: { code: 'EXPERIENCE_STORE_CORRUPT', message: 'read failed' } };
    throw Object.assign(new Error('read failed'), { code: 'EXPERIENCE_STORE_CORRUPT', status: 503 });
  } } };
  const h = draftHarness(draftState({ executionMode: mode, missionBudgetMs: 1200000 }), options);
  await assert.rejects(h.request(), e => e.code === 'EXPERIENCE_STORE_CORRUPT' && e.details.effectsStarted === false);
  const failed = h.snapshot();
  const failure = failed.iterationStats.generationPreparationFailure;
  assert.equal(failed.missionPaused, true);
  assert.equal(h.calls.effects, 0);
  assert.equal(h.entries[0].status, 'applied');
  assert.equal(h.entries[0].effectStarted, false);
  assert.equal(failed.missions[0].iterationStats.roundExperienceStatus.status, 'failed');
  h.setClock(epoch + 5000);
  await assert.rejects(h.request(), e => e.code === 'EXPERIENCE_STORE_CORRUPT');
  assert.deepEqual(h.snapshot().iterationStats.generationPreparationFailure.roundBudget, failure.roundBudget);
  for (const mutate of [s => { s.iterationStats.generationPreparationFailure.missionId = 'foreign'; },
    s => { s.iterationStats.generationPreparationFailure.sourceRunId = 'foreign'; },
    s => { s.iterationStats.generationPreparationFailure.effectsStarted = true; }]) {
    const stale = structuredClone(failed); mutate(stale);
    await assertDraftDenied(stale, 'MISSION_DRAFT_START_INVALID');
  }
  broken = false;
  h.setClock(epoch + 900000);
  await assert.rejects(h.request(), e => e.code === 'ROUND_BUDGET_EXCEEDED');
  assert.equal(h.calls.effects, 0);
  h.setClock(epoch + 1200000);
  await assert.rejects(h.request(), e => e.code === 'MISSION_BUDGET_EXCEEDED');
  h.setClock(epoch + 10000); // Independent deterministic branch from the same persisted snapshot.
  const retried = await h.request();
  assert.equal(retried.status, 202);
  assert.equal(h.calls.effects, 1);
  assert.equal(h.snapshot().missionBudgetStartedAt, failure.missionBudgetStartedAt);
  assert.deepEqual(h.snapshot().iterationStats.roundBudget, failure.roundBudget);
  assert.equal(h.snapshot().iterationStats.generationPreparationFailure, null);

  broken = true;
  const interrupted = draftHarness(draftState({ executionMode: mode }), { ...options, saveFailure: true });
  await assert.rejects(interrupted.request(), e => e.code === 'FIXTURE_SAVE_FAILED');
  assert.equal(interrupted.entries[0].status, 'prepared');
  assert.equal(interrupted.calls.effects, 0);
  broken = false; // Recovery must replay the original diagnostic, not retry the now-repaired read.
  const recovery = await interrupted.recover();
  assert.equal(recovery.blocked.length, 0);
  assert.equal(recovery.replayed.length, 1);
  assert.equal(recovery.state.iterationStats.roundExperienceStatus.status, 'failed');
  assert.equal(interrupted.calls.effects, 0);
}
console.log('[run-service] committed read failure, explicit retry, original budgets, identity refusal and crash replay passed');

// Bounded automatic ordinary drafts use the production baseline-first arming
// path. No provider executes before baseline evidence; the old clock survives.
{
  const fresh = draftState({ testScenario: { fixedRounds: 5 } });
  const harness = draftHarness(fresh);
  const response = await harness.request();
  assert.equal(response.payload.armed, true);
  assert.equal(response.payload.runId, null);
  assert.equal(harness.calls.effects, 0);
  assert.equal(harness.entries.length, 0);
  const armed = harness.snapshot();
  const clock = structuredClone(armed.iterationStats.roundBudget);
  assert.equal(armed.iterationStats.baselineFirstGeneration, true);
  assert.equal(clock.startedAt, new Date(epoch).toISOString());
  const effects = [];
  const pilot = createAutopilotService({
    contextService: { prepare: state => ({ enabled: true, mission: state.missions[0], candidate: null }) },
    isFixedOperatorMission: () => false, isStrictZeroSourceMission: () => false, runtimeMode: () => 'test-provider',
    iteration: { startBaseline: async ({ state }) => { effects.push('baseline'); state.benchmark = { status: 'running' }; return state; },
      startMainRound: async ({ state }) => { effects.push('generation'); assert.deepEqual(state.iterationStats.roundBudget, clock);
        state.agent.runId = 'after-baseline'; return state; } },
  });
  assert.equal((await pilot.advance(armed)).action, 'baseline_started');
  assert.deepEqual(effects, ['baseline']);
  armed.baseline.status = 'complete'; armed.benchmark.status = 'complete';
  assert.equal((await pilot.advance(armed)).action, 'candidate_agent_started');
  assert.deepEqual(effects, ['baseline', 'generation']);
  assert.deepEqual(armed.iterationStats.roundBudget, clock);
  assert.deepEqual(armed.testMatrix, fresh.testMatrix);
  console.log('[run-service] bounded automatic ordinary baseline-first arming preserves clocks (CPU ports)');
}

// A partial user policy is valid input. Imported source identity, not an
// optional policy label, determines whether ordinary draft semantics freeze.
{
  const fresh = draftState({ sourcePolicy: { webResearchEnabled: false },
    sourceFiles: [{ path: 'run.py', role: 'entrypoint' }, { path: 'oracle.py', role: 'oracle' }],
    semanticDraft: { operator: 'user.affine', math: { expression: 'y = x + 1' } },
    testScenario: { fixedRounds: 5 } });
  const harness = draftHarness(fresh);
  const response = await harness.request();
  const armed = harness.snapshot(), active = armed.missions[0];
  assert.equal(response.payload.armed, true);
  assert.equal(response.payload.runId, null);
  assert.equal(active.semanticSnapshot.status, 'frozen', 'partial policy source drafts must freeze before arming');
  assert.deepEqual(armed.semanticSnapshot, active.semanticSnapshot);
  assert.deepEqual(active.sourcePolicy, fresh.missions[0].sourcePolicy, 'never invent a source-policy mode');
  assert.equal(armed.missionBudgetStartedAt, new Date(epoch).toISOString());
  assert.equal(active.missionBudgetStartedAt, armed.missionBudgetStartedAt);
  assert.equal(armed.iterationStats.roundBudget.roundId, `${active.id}:round:1`);
  assert.deepEqual(active.iterationStats.roundBudget, armed.iterationStats.roundBudget);
  assert.deepEqual(armed.testMatrix, fresh.testMatrix);
  assert.deepEqual(active.testMatrix, fresh.missions[0].testMatrix);
  assert.deepEqual(armed.baseline, fresh.baseline);
  assert.equal(harness.calls.effects, 0);
  assert.equal(harness.entries.length, 0);
  const originalClock = structuredClone(armed.iterationStats.roundBudget);
  missionDomain.selectMission(armed, active.id);
  ensureRoundBudgetStarted(armed, { nowMs: epoch + 2000 });
  assert.deepEqual(armed.iterationStats.roundBudget, originalClock);
  assert.equal(armed.missionBudgetStartedAt, active.missionBudgetStartedAt);
  await assert.rejects(harness.request(), { code: 'MISSION_DRAFT_START_INVALID' });
  assert.deepEqual(harness.snapshot(), response.payload.state, 'repeat start cannot renew the saved clock');
  await assertDraftDenied(fresh, 'AGENT_CLI_UNAVAILABLE', { preflightFailure: true }, { startDraft: true }, 503);
  const missing = structuredClone(fresh);
  missing.baseline.materializer = { status: 'idle' };
  missing.missions[0].baseline.materializer = { status: 'idle' };
  await assertDraftDenied(missing, 'GENERIC_MISSION_BASELINE_NOT_READY');
  const stopped = structuredClone(fresh);
  for (const view of [stopped, stopped.missions[0]]) view.iterationStats.loopStatus = 'stopped';
  await assertDraftDenied(stopped, 'MISSION_DRAFT_START_INVALID');
  const strictPartial = structuredClone(fresh);
  strictPartial.missions[0].sourcePolicy.strictZeroSource = true;
  await assertDraftDenied(strictPartial, 'BASELINE_SOURCE_UNRESOLVED');
  const conflict = structuredClone(fresh);
  conflict.missions[0].semanticSnapshot.conflicts = [{ field: 'shape', severity: 'blocking' }];
  await assertDraftDenied(conflict, 'SEMANTIC_FREEZE_BLOCKED');
  console.log('[run-service] partial source policy: frozen ordinary arming, original clocks, strict/failure/duplicate admission (CPU ports)');
}

// The real common form serializes its default target without an operator name.
// Keep advanced numeric defaults and retained reference bytes, then exercise
// the real route, Run Service, intent function and journal with CPU effect ports.
{
  const commonDraft = { ...createMissionDraft(), operator: 'layer_norm', execution: 'start',
    baselineMode: 'file', baselineFile: 'oracle.py', importedFiles: [{ path: 'oracle.py' }],
    semanticInputs: 'x:float32[N]@contiguous', semanticOutputs: 'y:float32[N]@contiguous',
    semanticMath: 'y = layer_norm(x)', semanticConstraints: '保持输入和输出语义', semanticBoundaries: '空输入返回空张量',
    benchmarkShapes: ['primary', 'small', 'large'].map((name, index) => ({ name, dims: { N: String([1024, 32, 8192][index]) } })),
    primaryProfile: 'primary' };
  for (const goal of [commonDraft.goal, '在保持语义的前提下，延迟相对基线至少提升 20%', '在保持语义的前提下，延迟低于 50 us', '保持结果一致并降低延迟']) {
    const specification = missionSpecificationFromForm({ ...commonDraft, goal });
    const fresh = draftState({ ...specification, baseline: { status: 'missing', materializer: { status: 'completed',
      runId: 'retained-reference-run', result: { runPy: 'def reference(inputs):\n    return inputs\ndef get_test_cases():\n    return []\n' } } } });
    const mission = fresh.missions[0];
    const frozen = freezeSemanticSnapshot(mission.semanticSnapshot, { now: new Date(epoch - 5000).toISOString() });
    mission.semanticSnapshot = structuredClone(frozen);
    fresh.semanticSnapshot = structuredClone(frozen);
    const before = structuredClone(fresh);
    const harness = draftHarness(fresh, { realIntent: true });
    const response = await harness.request({ startDraft: true, goal }); // Actual Production API sends goal explicitly.
    const after = harness.snapshot();
    assert.equal(response.status, 202);
    assert.equal(harness.calls.effects, 1, 'only the injected CPU Agent port is invoked');
    assert.equal(after.agent.goal, goal, 'never add an operator prefix to manufacture intent');
    assert.deepEqual(after.baseline, before.baseline, 'retain original reference run and bytes');
    assert.deepEqual(after.testMatrix, before.testMatrix, 'preserve all default test values and thresholds');
    assert.deepEqual(after.semanticSnapshot, before.semanticSnapshot, 'preserve original frozen identity and digest');
    assert.deepEqual(after.missions[0].semanticSnapshot, before.missions[0].semanticSnapshot);
    assert.equal(harness.entries[0].payload.goal, goal);

    for (const [override, expected] of [
      ['优化延迟', 'MISSION_INTENT_NEEDS_CLARIFICATION'],
      ['在保持语义的前提下，延迟低于 99 us', 'MISSION_INTENT_NEEDS_CLARIFICATION'],
      ['优化 layer_norm 并写诗', 'MISSION_INTENT_OUT_OF_SCOPE'],
      ['优化 layer_norm 并删除整个仓库', 'MISSION_INTENT_UNSAFE'],
    ]) await assertDraftDenied(before, expected, { realIntent: true }, { startDraft: true, goal: override }, 422);

    const mismatched = structuredClone(before);
    mismatched.missions[0].operator = 'other_op';
    mismatched.missions[0].operatorProfile.operator = 'other_op';
    await assertDraftDenied(mismatched, 'MISSION_INTENT_NEEDS_CLARIFICATION', { realIntent: true }, { startDraft: true, goal }, 422);
  }
  const withoutAction = draftState({ operator: 'layer_norm', goal: '保持结果一致', sourcePolicy: { mode: 'existing-source-project' } });
  await assertDraftDenied(withoutAction, 'MISSION_INTENT_NEEDS_CLARIFICATION', { realIntent: true }, { startDraft: true, goal: '保持结果一致' }, 422);
  console.log('[run-service] real common-form defaults and intent: unchanged explicit goal, retained frozen semantics/spec/reference, free/unsafe/unrelated override refusal (CPU ports)');
}
