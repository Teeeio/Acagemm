import { buildBaselineEvidence } from '../client-runtime/accept-gate.mjs';
import assert from 'node:assert/strict';
import { createRuntimeLifecycleService } from '../client-runtime/application/runtime-lifecycle-service.mjs';
import { createRuntimeAdvanceRoutes } from '../client-runtime/server/runtime-advance-routes.mjs';
import { createStateRepository } from '../client-runtime/state-repository.mjs';
import { createMissionRuntimeScope } from '../client-runtime/mission-runtime-scope.mjs';
import { createMissionProjectState } from '../client-runtime/mission-project-state.mjs';
import { createRuntimeStatePipelineService } from '../client-runtime/application/runtime-state-pipeline-service.mjs';
import { createRuntimeAdvanceService } from '../client-runtime/application/runtime-advance-service.mjs';
import { createAutopilotService } from '../client-runtime/application/autopilot-service.mjs';
import { createAutopilotContextService } from '../client-runtime/application/autopilot-context-service.mjs';
import { ensureRoundBudgetStarted, completeRoundBudget } from '../client-runtime/round-budget-contract.mjs';
import { detectLoopGuard, advanceIteration } from '../client-runtime/iteration-loop.mjs';


let stored = { stateVersion: 1, count: 0 };
const calls = [];
const repository = createStateRepository({
  load: async (options) => { calls.push(options.recover ? 'recover' : 'read'); return stored; },
  save: async (state) => { calls.push('persist'); stored = { ...state, stateVersion: stored.stateVersion + 1 }; return stored; },
});
let allowed = true;
const service = createRuntimeLifecycleService({
  readState: repository.read,
  persistState: repository.persist,
  describeRuntime: async () => ({ mode: 'fixture' }),
  canAdvance: () => allowed,
  pipeline: { advance: async ({ state }) => {
    calls.push('advance');
    await new Promise((resolve) => setTimeout(resolve, 5));
    state.count += 1;
    return { state, changed: true };
  } },
});
const read = () => repository.runExclusive(service.read);
const advance = () => repository.runExclusive(service.advance);
const first = await read();
first.count = 100;
assert.equal((await read()).count, 0, 'queries must be isolated snapshots');
assert.deepEqual(calls, ['read', 'read']);
assert.equal(stored.stateVersion, 1);
calls.length = 0;

const snapshots = await Promise.all([advance(), read(), advance(), advance(), read()]);
assert.deepEqual(snapshots.map((state) => state.count), [1, 1, 2, 3, 3]);
assert.equal(stored.stateVersion, 4);
assert.equal(calls.filter((call) => call === 'advance').length, 3);
assert.equal(calls.filter((call) => call === 'persist').length, 3);
assert.equal(repository.pending(), 0);

stored.workflowRecovery = { commandRecovery: { status: 'blocked' } };
calls.length = 0;
await advance();
assert.deepEqual(calls, ['recover'], 'blocked recovery must not process tests or advance workflow');
delete stored.workflowRecovery;
allowed = false;
await assert.rejects(advance(), { code: 'RUNTIME_OWNER_UNAVAILABLE' });
assert.equal((await read()).count, 3, 'owner loss does not prevent inspection');
allowed = true;

let response;
const route = createRuntimeAdvanceRoutes({ json: (_response, status, body) => { response = { status, body }; }, advanceRuntime: advance });
assert.equal(await route({ request: { method: 'GET' }, response: {}, url: new URL('http://local/api/runtime/advance') }), false);
assert.equal(await route({ request: { method: 'POST' }, response: {}, url: new URL('http://local/api/state') }), false);
assert.equal(await route({ request: { method: 'POST' }, response: {}, url: new URL('http://local/api/runtime/advance') }), true);
assert.equal(response.status, 200);
assert.equal(response.body.state.count, 4);

let persisted = false;
const idle = createRuntimeLifecycleService({
  readState: async () => ({ stateVersion: 9 }),
  describeRuntime: async () => ({ mode: 'fixture' }),
  persistState: async () => { persisted = true; },
  pipeline: { advance: async ({ state }) => ({ state, changed: false }) },
});
assert.equal((await idle.advance()).stateVersion, 9);
assert.equal(persisted, false, 'an unchanged tick must not bump the version');
console.log('[runtime-lifecycle] isolated reads, explicit advancement, serialization and owner guard passed');


// Actual Lifecycle + Mission view/merge scope + Runtime Pipeline/Advance +
// Autopilot decision table. Only the queue execution port is a deterministic CPU
// single-slot fixture. Its claims are not correctness/performance evidence.
{
  const ids = ['A', 'B', 'C', 'D']; const claims = []; const events = []; const counts = Object.fromEntries(ids.map(id => [id, 0]));
  let slot = { owner: null, taskId: 'foreign-preexisting' }; let tick = 0; let saves = 0;
  const began = Date.parse('2026-10-13T12:00:00Z');
  const domain = createMissionProjectState({ rootDir: 'CPU-fixture', workspaceDir: 'CPU-fixture',
    workspaceDirForMission: id => 'CPU-fixture/' + id, missionSourceDirFor: id => 'CPU-fixture/' + id + '/sources' });
  const owners = ids.map(id => {
    const mission = { ...domain.createMissionDomainState(id), id, projectId: 'project-' + id, executionMode: 'iterate', status: 'running',
      missionPaused: false, missionBudgetMs: 2400000, missionBudgetStartedAt: new Date(began).toISOString(),
      stage: 'validation', patchApplied: true, baseline: { status: 'complete' }, benchmark: { status: 'idle' },
      candidateEvaluations: [{ id: 'candidate-' + id + '-1', patchDigest: 'admitted-' + id + '-1' }],
      iterationStats: { round: 1, loopStatus: 'running' },
      agent: { runId: 'agent-' + id, status: 'completed', resourceRelease: { confirmed: true }, currentAction: { type: 'test.plan' }, messages: [] } };
    const view = { ...mission, activeMissionId: id }; ensureRoundBudgetStarted(view, { nowMs: began }); mission.iterationStats = view.iterationStats;
    return mission;
  });
  let store = { ...structuredClone(owners[3]), stateVersion: 1, activeMissionId: 'D', activeProjectId: 'project-D', missions: owners };
  domain.projectActiveMission(store);
  const clocks = Object.fromEntries(owners.map(m => [m.id, { startedAt: m.missionBudgetStartedAt, budgetMs: m.missionBudgetMs, roundBudget: structuredClone(m.iterationStats.roundBudget) }]));
  const assertSelectionAndClocks = state => {
    assert.equal(state.activeMissionId, 'D'); assert.equal(state.activeProjectId, 'project-D'); assert.equal(state.agent.runId, 'agent-D');
    for (const owner of state.missions) {
      assert.equal(owner.missionBudgetStartedAt, clocks[owner.id].startedAt); assert.equal(owner.missionBudgetMs, clocks[owner.id].budgetMs);
      assert.deepEqual(owner.iterationStats.roundBudget, clocks[owner.id].roundBudget, 'effect scheduling cannot alter an original owner clock');
    }
  };
  const persist = async state => { const projected = domain.projectActiveMission(state); assertSelectionAndClocks(projected); saves++; store = structuredClone({ ...projected, stateVersion: state.stateVersion + 1 }); return structuredClone(store); };
  const scope = createMissionRuntimeScope({ missionState: domain, persistState: persist });
  const unexpected = () => assert.fail('fair queue fixture invoked a provider, baseline or candidate write');
  const pilot = createAutopilotService({
    contextService: createAutopilotContextService({ isFixedOperatorMission: () => false, selectCandidate: state => state.candidateEvaluations[0] }),
    isFixedOperatorMission: () => false, isStrictZeroSourceMission: () => false, runtimeMode: () => 'CPU-fixture',
    candidateActionService: { applyCandidate: unexpected, resumeCandidate: unexpected }, candidateBaselineService: { advance: unexpected },
    validationService: { startCandidateTest: async ({ state, mission }) => {
      assert.equal(slot, null, 'no owner may claim over a held test slot');
      for (const owner of store.missions) assert.ok(owner.agent.messages.some(message => message.text === 'observed-' + tick), 'all owner observations must commit before a claim');
      const label = mission.id + (++counts[mission.id]); slot = { owner: mission.id, taskId: label }; claims.push(label); events.push('claim:' + label);
      state.benchmark = { status: 'running', testTaskId: label, resourceRelease: { confirmed: false, status: 'active' } };
      state.agent.currentAction = null; return state;
    } }, iteration: { startBaseline: unexpected, startMainRound: unexpected, startResearch: unexpected },
  });
  const advancement = createRuntimeAdvanceService({ autopilot: pilot, detectGuard: () => null,
    advanceIteration: async state => ({ state, action: 'none' }), iteration: {}, reconcileWorkflowState: state => ({ state, changed: false }) });
  const pipeline = createRuntimeStatePipelineService({
    maintenance: { advance: ({ state }) => ({ state, changed: false }) }, migrateState: () => ({ changed: false }), projectBaselineFailure: () => false,
    runtimeProjection: { project: async ({ state }) => {
      events.push('observe:' + state.activeMissionId);
      state.agent = { ...state.agent, messages: [...state.agent.messages, { role: 'fixture', text: 'observed-' + tick }] };
      return { state, changed: true };
    } },
    benchmarkProjection: { project: async ({ state, allowCollection }) => {
      if (slot) assert.equal(allowCollection, false, 'busy owner observation cannot collect/adopt/probe');
      return { state, changed: false };
    } },
    processTests: async () => { events.push('poll:' + (slot?.taskId || 'idle')); }, canUseTestResources: async () => slot === null,
    repositoryAdoption: { adopt: async ({ state }) => { assert.equal(slot, null); return { state, changed: false }; } }, runtimeAdvance: advancement,
  });
  const lifecycle = createRuntimeLifecycleService({ readState: async () => structuredClone(store), persistState: persist,
    describeRuntime: async () => ({ mode: 'CPU-fixture' }), pipeline, missionScope: scope });
  const step = async () => {
    tick++; const before = events.length, priorClaims = claims.length; const state = await lifecycle.advance(); assertSelectionAndClocks(state);
    assert.deepEqual(events.slice(before, before + 4), ids.map(id => 'observe:' + id), 'all owner observations precede shared queue backend I/O');
    assert.equal(events.slice(before).filter(event => event.startsWith('poll:')).length, 1 + claims.length - priorClaims, 'ordinary refresh plus exactly one kick per new committed admission');
    return state;
  };
  // Busy observations before any new owned claim must not advance the effect hint.
  await step(); await step(); assert.deepEqual(claims, []); assert.equal(slot.taskId, 'foreign-preexisting');
  slot = null;
  const expected = ['A1', 'B1', 'C1', 'D1', 'A2', 'B2', 'C2', 'D2'];
  for (const label of expected) {
    await step(); assert.equal(claims.at(-1), label, 'new queue claims must rotate fairly across all already-started owners');
    const count = claims.length; const held = structuredClone(slot); const savedBeforeRead = saves;
    assertSelectionAndClocks(await lifecycle.read()); assert.equal(saves, savedBeforeRead, 'read cannot move a cursor or commit effects');
    await step(); await step(); assert.deepEqual(slot, held); assert.equal(claims.length, count, 'busy ticks cannot take another slot or rotate without a new claim');
    // The trusted backend port settles through the same owner view/merge API;
    // mutating only a Mission record would be overwritten by selected D's view.
    const ownerId = slot.owner;
    const terminal = await scope.run({ state: store, missionId: ownerId }, async view => {
      view.benchmark = { ...view.benchmark, status: 'complete', resourceRelease: { confirmed: true } };
      view.agent.currentAction = { type: 'test.plan' };
      view.candidateEvaluations = [{ id: 'candidate-' + ownerId + '-' + (counts[ownerId] + 1), patchDigest: 'admitted-' + ownerId + '-' + (counts[ownerId] + 1) }];
      return { state: view, changed: true };
    });
    slot = null; await persist(terminal.state);
  }
  assert.deepEqual(claims, expected, 'four owners receive consecutive fair rounds, not A1 then A2');
  console.log('[runtime-lifecycle] four-owner A1/B1/C1/D1/A2/B2/C2/D2 fairness, busy slot retention, all-owner observation and immutable clocks passed');
}

// A baseline-ready generation gets its normal admission turn before the next
// test claim. Actual autopilot + shared guard; this hint grants no permission.
for (const blocked of [false, true]) {
  const events = []; let held = true;
  const domain = createMissionProjectState({ rootDir: 'CPU-fixture', workspaceDir: 'CPU-fixture',
    workspaceDirForMission: id => 'CPU-fixture/' + id, missionSourceDirFor: id => 'CPU-fixture/' + id + '/sources' });
  const began = Date.parse('2026-10-14T12:00:00Z');
  const owners = ['test', 'generate'].map(id => {
    const generation = id === 'generate';
    const mission = { ...domain.createMissionDomainState(id), id, projectId: 'p-' + id, executionMode: 'iterate',
      missionBudgetStartedAt: new Date(began).toISOString(), missionBudgetMs: 2400000,
      missionPaused: generation && blocked, stage: generation ? 'baseline' : 'validation', patchApplied: !generation,
      baseline: { status: 'complete' }, benchmark: { status: 'idle' },
      iterationStats: { round: 0, loopStatus: 'running', baselineFirstGeneration: generation },
      candidateEvaluations: generation ? [] : [{ id: 'candidate', patchDigest: 'admitted' }],
      agent: generation ? { runId: null, status: 'idle', messages: [] }
        : { runId: 'existing', status: 'completed', resourceRelease: { confirmed: true }, currentAction: { type: 'test.plan' }, messages: [] } };
    const view = { ...mission, activeMissionId: id }; ensureRoundBudgetStarted(view, { nowMs: began }); mission.iterationStats = view.iterationStats;
    return mission;
  });
  let store = { ...structuredClone(owners[0]), activeMissionId: 'test', activeProjectId: 'p-test', missions: owners };
  const originalClocks = owners.map(m => structuredClone(m.iterationStats.roundBudget));
  const persist = async state => { store = structuredClone(domain.projectActiveMission(state)); return structuredClone(store); };
  const scope = createMissionRuntimeScope({ missionState: domain, persistState: persist });
  const unexpected = () => assert.fail('priority test reached an unrelated effect');
  const iteration = { startBaseline: unexpected, startResearch: unexpected, startMainRound: async ({ state }) => {
    assert.equal(held, false, 'generation preflight cannot run while a test owns the device');
    assert.equal(state.missionPaused, false);
    events.push('generate:' + state.activeMissionId);
    state.agent = { ...state.agent, runId: 'new-agent', status: 'running' };
    return state;
  } };
  const autopilot = createAutopilotService({
    contextService: createAutopilotContextService({ isFixedOperatorMission: () => false, selectCandidate: state => state.candidateEvaluations[0] }),
    isFixedOperatorMission: () => false, isStrictZeroSourceMission: () => false, runtimeMode: () => 'CPU-fixture',
    candidateActionService: { applyCandidate: unexpected, resumeCandidate: unexpected }, candidateBaselineService: { advance: unexpected },
    validationService: { startCandidateTest: async ({ state }) => {
      assert.equal(held, false); events.push('test:' + state.activeMissionId); held = true;
      state.benchmark = { status: 'running', testTaskId: 'claimed', resourceRelease: { confirmed: false } };
      return state;
    } }, iteration,
  });
  const runtimeAdvance = createRuntimeAdvanceService({ autopilot, iteration, detectGuard: () => null,
    advanceIteration: async state => ({ state, action: 'none' }), reconcileWorkflowState: state => ({ state, changed: false }) });
  const same = ({ state }) => ({ state, changed: false });
  const pipeline = createRuntimeStatePipelineService({ maintenance: { advance: same },
    migrateState: () => ({ changed: false }), projectBaselineFailure: () => false, runtimeProjection: { project: same },
    benchmarkProjection: { project: same }, processTests: async () => {}, canUseTestResources: async () => !held,
    repositoryAdoption: { adopt: same }, runtimeAdvance });
  const lifecycle = createRuntimeLifecycleService({ readState: async () => structuredClone(store), persistState: persist,
    describeRuntime: async () => ({ mode: 'CPU-fixture' }), pipeline, missionScope: scope });
  await lifecycle.advance(); assert.deepEqual(events, [], 'busy queue still blocks every device preflight and new test');
  held = false;
  const result = await lifecycle.advance();
  assert.deepEqual(events, blocked ? ['test:test'] : ['generate:generate', 'test:test']);
  assert.equal(result.activeMissionId, 'test', 'generation priority must not change UI selection');
  assert.deepEqual(result.missions.map(m => m.iterationStats.roundBudget), originalClocks);
  await lifecycle.advance();
  assert.equal(events.length, blocked ? 1 : 2, 'a started generation is not repeatedly launched');
}
console.log('[runtime-lifecycle] baseline-ready generation precedes a new test claim; busy, pause, one launch and original clocks preserved');

// A foreign preparation must not keep a resolved owner's clock active after
// all terminal observations have committed. These are CPU fixtures, not GPU evidence.
{
  const began = Date.parse('2026-10-15T19:26:49.714Z'); let clock = began + 879966;
  const domain = createMissionProjectState({ rootDir: 'CPU-fixture', workspaceDir: 'CPU-fixture',
    workspaceDirForMission: id => 'CPU-fixture/' + id, missionSourceDirFor: id => 'CPU-fixture/' + id + '/sources' });
  const owners = ['preparing', 'resolved'].map(id => {
    const owner = { ...domain.createMissionDomainState(id), id, projectId: 'p-' + id, executionMode: 'iterate',
      status: 'running', missionPaused: false, missionBudgetMs: 2400000, missionBudgetStartedAt: new Date(began).toISOString(),
      stage: 'validation', baseline: { status: 'complete' }, researchAgent: { status: 'idle' },
      iterationStats: { round: 0, performanceRounds: 0, loopStatus: 'running' },
      agent: { status: 'completed', runId: 'agent-' + id, resourceRelease: { confirmed: true } },
      benchmark: { status: id === 'resolved' ? 'running' : 'idle', ...(id === 'resolved' ? { testTaskId: 'released-test' } : {}) } };
    if (id === 'preparing') {
      owner.patchApplied = true; owner.appliedCandidateId = 'ready-preparing';
      owner.candidateEvaluations = [{ id: 'ready-preparing', patchDigest: 'sha256:ready-preparing', sourceRunId: owner.agent.runId }];
      owner.agent.currentAction = { type: 'test.plan' }; owner.agent.generationCompletedAt = new Date(began + 1000).toISOString();
    }
    const view = { ...owner, activeMissionId: id }; ensureRoundBudgetStarted(view, { nowMs: began }); owner.iterationStats = view.iterationStats;
    return owner;
  });
  let store = { ...structuredClone(owners[1]), activeMissionId: 'resolved', activeProjectId: 'p-resolved', missions: owners };
  const original = structuredClone(owners[1].iterationStats.roundBudget); const events = [];
  const persist = async state => { events.push('persist'); store = structuredClone(domain.projectActiveMission(state)); return structuredClone(store); };
  const scope = createMissionRuntimeScope({ missionState: domain, persistState: persist });
  const forbidden = () => assert.fail('terminal observation dispatched an execution or accounting effect');
  const runtimeAdvance = createRuntimeAdvanceService({ autopilot: { advance: forbidden }, advanceIteration: forbidden,
    iteration: { now: () => clock }, detectGuard: state => detectLoopGuard(state, { nowMs: clock }), reconcileWorkflowState: forbidden });
  const pipeline = createRuntimeStatePipelineService({ maintenance: { advance: forbidden },
    migrateState: () => ({ changed: false }), projectBaselineFailure: () => false,
    runtimeProjection: { project: async ({ state }) => ({ state, changed: false }) },
    benchmarkProjection: { project: async ({ state, allowCollection }) => {
      assert.equal(allowCollection, false); events.push('observe:' + state.activeMissionId);
      if (state.activeMissionId !== 'resolved') return { state, changed: false };
      state.stage = 'evidence'; state.benchmark = { ...state.benchmark, status: 'complete', experienceCollectionPending: true,
        resourceRelease: { confirmed: true }, result: { benchmark: ['primary', 'small', 'boundary'].map(profile => ({ profile, correctness: { passed: true } })) } };
      state.decisionReview = { status: 'resolved', recommendation: 'reference', resolution: { outcome: 'reference', source: 'accept_gate' } };
      return { state, changed: true };
    } }, runtimeAdvance, canUseTestResources: forbidden, processTests: forbidden, repositoryAdoption: { adopt: forbidden } });
  const details = { preparationId: 'unknown-effect', runtimeMissionId: 'spoofed', runtimePhase: 'spoofed' };
  const sourceError = Object.assign(new Error('Original preparation deadline expired.'), { code: 'PACKAGE_PREPARE_TIMEOUT', status: 409, effectUnknown: true, details });
  const lifecycle = createRuntimeLifecycleService({ readState: async () => structuredClone(store), persistState: persist,
    describeRuntime: async () => ({ mode: 'CPU-fixture' }), missionScope: scope,
    pipeline: { project: pipeline.project, advance: async ({ state }) => {
      events.push('prepare:' + state.activeMissionId);
      if (state.activeMissionId === 'resolved') return { state, changed: false };
      clock = began + 914073; throw sourceError;
    } } });
  await assert.rejects(lifecycle.advance(), error => {
    assert.equal(error.code, sourceError.code); assert.equal(error.message, sourceError.message);
    assert.equal(error.status, 409); assert.equal(error.effectUnknown, true);
    assert.deepEqual(error.details, { ...details, runtimeMissionId: 'preparing', runtimePhase: 'advance' }); return true;
  });
  assert.deepEqual(events, ['observe:preparing', 'observe:resolved', 'persist', 'prepare:resolved', 'prepare:preparing']);
  assert.equal(store.activeMissionId, 'resolved');
  const retained = store.missions.find(m => m.id === 'resolved');
  assert.equal(retained.iterationStats.roundBudget.status, 'completed');
  assert.equal(retained.iterationStats.roundBudget.completedAt, new Date(began + 879966).toISOString());
  for (const key of ['roundId', 'roundNumber', 'startedAt', 'deadlineAt', 'budgetMs']) assert.equal(retained.iterationStats.roundBudget[key], original[key]);
  assert.equal(retained.iterationStats.round, 0); assert.equal(retained.iterationStats.performanceRounds, 0);
  assert.equal(retained.benchmark.experienceCollectionPending, true);
  assert.equal(retained.missionPaused, false); assert.equal(store.missions[0].iterationStats.roundBudget.status, 'active');
  assert.equal(detectLoopGuard({ ...retained, activeMissionId: retained.id, missions: store.missions }, { nowMs: clock }), null);
  const failure = createRuntimeLifecycleService({ readState: async () => structuredClone(store), persistState: forbidden,
    describeRuntime: async () => ({ mode: 'CPU-fixture' }), missionScope: scope,
    pipeline: { project: async () => { throw Object.freeze(Object.assign(new Error('observation unknown'), {
      code: 'OBSERVATION_UNKNOWN', details: { original: 7, runtimeMissionId: 'resolved', runtimePhase: 'advance' },
    })); }, advance: forbidden } });
  await assert.rejects(failure.advance(), error => {
    assert.equal(error.code, 'OBSERVATION_UNKNOWN'); assert.equal(error.message, 'observation unknown');
    assert.deepEqual(error.details, { original: 7, runtimeMissionId: 'preparing', runtimePhase: 'project' }); return true;
  });
}
console.log('[runtime-lifecycle] terminal clock commits before foreign timeout; actual project/advance error owners override caller claims');

// Released stopped owners are immutable even when selected and still carrying
// deferred collection. A stopped owner with unknown release must remain eligible.
for (const selected of ['old-active', 'new']) {
  const domain = createMissionProjectState({ rootDir: 'CPU-fixture', workspaceDir: 'CPU-fixture',
    workspaceDirForMission: id => 'CPU-fixture/' + id, missionSourceDirFor: id => 'CPU-fixture/' + id + '/sources' });
  const owners = ['old-active', 'old-inactive', 'releasing', 'unknown-release', 'new'].map(id => ({
    ...domain.createMissionDomainState(id), id, projectId: 'p-' + id,
    missionBudgetStartedAt: '2026-10-15T19:26:49.714Z', missionPaused: id !== 'new',
    iterationStats: { round: 0, loopStatus: id === 'new' ? 'running' : 'stopped',
      roundBudget: { status: 'completed', completedAt: '2026-10-15T19:38:27.241Z' } },
    agent: { runId: 'agent-' + id, status: 'completed', resourceRelease: { confirmed: true } },
    benchmark: { testTaskId: 'test-' + id, status: 'complete', experienceCollectionPending: true,
      resourceRelease: { confirmed: id !== 'releasing', status: id === 'releasing' ? 'active' : 'confirmed' } },
    ...(id === 'unknown-release' ? { workflowRecovery: { resourceRelease: { confirmed: false, status: 'unconfirmed', resources: [] } } } : {}),
  }));
  let store = { ...structuredClone(owners.find(m => m.id === selected)), activeMissionId: selected, activeProjectId: 'p-' + selected, missions: owners };
  // Eligibility must consult the selected top-level view, not its stale record.
  if (selected === 'old-active') store.missions[0].iterationStats.loopStatus = 'running';
  const original = structuredClone(store), events = [], releases = [];
  const persist = async state => { store = structuredClone(state); return structuredClone(store); };
  const scope = createMissionRuntimeScope({ missionState: domain, persistState: persist });
  const forbidden = () => assert.fail('stopped Mission entered generation, accounting or collection');
  const releaseAdvance = createRuntimeAdvanceService({ autopilot: { advance: forbidden }, advanceIteration: forbidden,
    iteration: {}, detectGuard: () => null, reconcileWorkflowState: forbidden,
    releaseResources: async (state, { reason }) => {
      assert.equal(reason, 'mission_stop'); releases.push(state.activeMissionId);
      state.benchmark.resourceRelease = { confirmed: true, status: 'confirmed' };
    } });
  const lifecycle = createRuntimeLifecycleService({ readState: async () => structuredClone(store), persistState: persist,
    describeRuntime: async () => ({ mode: 'CPU-fixture' }), missionScope: scope,
    pipeline: { project: async ({ state }) => { events.push('project:' + state.activeMissionId); return { state, changed: false }; },
      advance: async ({ state }) => {
        events.push('advance:' + state.activeMissionId);
        return state.activeMissionId === 'new' ? { state, changed: false } : releaseAdvance.advance({ state });
      } } });
  await lifecycle.advance();
  assert.deepEqual(events, ['project:releasing', 'project:unknown-release', 'project:new', 'advance:releasing', 'advance:unknown-release', 'advance:new']);
  assert.deepEqual(releases, ['releasing'], 'the existing stopped-owner path still releases an active resource');
  for (const id of ['old-active', 'old-inactive']) {
    assert.deepEqual(store.missions.find(m => m.id === id), original.missions.find(m => m.id === id),
      'released old owners retain full canonical bytes');
  }
  const unknown = store.missions.find(m => m.id === 'unknown-release');
  assert.deepEqual(unknown.workflowRecovery, original.missions.find(m => m.id === 'unknown-release').workflowRecovery);
  assert.deepEqual(unknown.iterationStats.roundBudget, original.missions.find(m => m.id === 'unknown-release').iterationStats.roundBudget);
  assert.equal(store.missions.find(m => m.id === 'releasing').benchmark.resourceRelease.confirmed, true);
  assert.deepEqual(store.iterationStats.roundBudget, original.iterationStats.roundBudget);
  assert.equal(store.activeMissionId, selected);
}
console.log('[runtime-lifecycle] selected and inactive released stopped owners remain unchanged; unconfirmed release retains its ordinary turn');

// Completed, fully settled owners retain their records and need no scope clones.
// Contradictory or pending terminal state keeps its ordinary observation turn.
for (const selected of ['done-selected', 'running']) {
  for (const observeOnly of [false, true]) {
    const domain = createMissionProjectState({ rootDir: 'CPU-completed', workspaceDir: 'CPU-completed',
      workspaceDirForMission: id => 'CPU-completed/' + id, missionSourceDirFor: id => 'CPU-completed/' + id + '/sources' });
    const ids = ['done-selected', 'done-inactive', 'collection', 'action', 'unknown-release', 'unpublished', 'open-clock', 'malformed-clock', 'pending-test', 'validation', 'running'];
    const owners = ids.map(id => ({ ...domain.createMissionDomainState(id), id, projectId: 'p-' + id,
      missionBudgetStartedAt: '2026-10-18T17:15:31.845Z', missionPaused: false, stage: 'published',
      knowledgeMaintenance: { status: 'completed' },
      iterationStats: { round: 5, loopStatus: 'completed', roundBudget: { status: 'completed', roundNumber: 5, roundId: id + ':round:5',
        startedAt: '2026-10-18T17:40:00.000Z', deadlineAt: '2026-10-18T17:55:00.000Z', budgetMs: 900000 } },
      agent: { runId: 'agent-' + id, status: 'completed', resourceRelease: { confirmed: true }, currentAction: null },
      benchmark: { status: 'complete', testTaskId: 'task-' + id, resourceRelease: { confirmed: true } },
    }));
    const byId = id => owners.find(m => m.id === id);
    byId('collection').benchmark.experienceCollectionPending = true;
    byId('action').agent.currentAction = { type: 'candidate.plan' };
    byId('unknown-release').workflowRecovery = { resourceRelease: { confirmed: false, status: 'unconfirmed', resources: [] } };
    byId('unpublished').stage = 'evidence';
    byId('open-clock').iterationStats.roundBudget.status = 'active';
    byId('malformed-clock').iterationStats.roundBudget.deadlineAt = 'invalid';
    byId('pending-test').iterationStats.pendingTest = { taskId: 'pending' };
    byId('validation').iterationStats.pendingValidation = { candidateId: 'pending' };
    byId('running').stage = 'diagnosis'; byId('running').iterationStats.loopStatus = 'running';
    const initial = { ...structuredClone(byId(selected)), activeMissionId: selected, activeProjectId: 'p-' + selected, missions: owners };
    if (selected === 'done-selected') initial.missions[0].iterationStats.loopStatus = 'running';
    const before = structuredClone(initial), events = []; let scopes = 0, queues = 0;
    const persist = async () => assert.fail('unchanged completed-owner check must not persist');
    const real = createMissionRuntimeScope({ missionState: domain, persistState: persist });
    const lifecycle = createRuntimeLifecycleService({ readState: async () => structuredClone(initial), persistState: persist,
      describeRuntime: async () => ({ mode: 'CPU-completed' }),
      missionScope: { run: (...args) => { scopes++; return real.run(...args); } },
      pipeline: {
        project: async ({ state }) => { events.push('project:' + state.activeMissionId); return { state, changed: false }; },
        canStartCpuGeneration: () => false,
        advanceQueue: async () => { queues++; return { resourceAvailable: false }; },
        advance: async ({ state }) => { events.push('advance:' + state.activeMissionId); return { state, changed: false }; },
      },
    });
    const result = await lifecycle.advance({ observeOnly });
    const eligible = ids.filter(id => !id.startsWith('done-'));
    assert.deepEqual(events, [...eligible.map(id => 'project:' + id), ...(observeOnly ? [] : eligible.map(id => 'advance:' + id))]);
    assert.equal(scopes, eligible.length * (observeOnly ? 1 : 2), 'settled owners and false CPU hints never construct an otherwise unused Mission view');
    assert.equal(queues, 1, 'the shared queue refreshes once; observation cannot start tasks');
    assert.equal(result.activeMissionId, selected); assert.deepEqual(initial, before, 'input and retained old records stay untouched');
  }
}
console.log('[runtime-lifecycle] released settled completion skips scope construction; pending action, collection, clock, validation and release remain eligible');


// Observation is an explicit restricted POST, never a disguised ordinary turn.
{
  const calls = [];
  const initial = { activeMissionId: 'owner', missions: [{ id: 'owner' }], count: 0 };
  for (const scoped of [false, true]) {
    calls.length = 0;
    const life = createRuntimeLifecycleService({ readState: async options => { assert.equal(options.recover, false); return structuredClone(initial); },
      describeRuntime: async () => ({ mode: 'CPU-observation-fixture' }), persistState: async state => { calls.push('persist'); return state; },
      processIndependentTasks: async () => assert.fail('observation cannot dispatch independent tasks'),
      ...(scoped ? { missionScope: { run: async ({ state }, operation) => operation(state) } } : {}),
      pipeline: { advanceQueue: async ({ state, allowStart, alreadyAdvanced }) => {
          assert.equal(allowStart, false); assert.equal(alreadyAdvanced, false); assert.equal(state.count, 0);
          calls.push('queue-observe'); return { resourceAvailable: false };
        },
        canStartCpuGeneration: () => assert.fail('observation cannot enter CPU generation admission'),
        project: async ({ state, observeBenchmarks }) => { assert.deepEqual(calls, ['queue-observe']); assert.equal(observeBenchmarks, true); calls.push('project'); state.count++; return { state, changed: true }; },
        advance: async () => assert.fail('observation-only cannot enter effects') } });
    assert.equal((await life.advance({ observeOnly: true })).count, 1); assert.deepEqual(calls, ['queue-observe','project','persist']);
  }
  let body = { observeOnly: true }, invoked = 0, response;
  const route = createRuntimeAdvanceRoutes({ readJson: async () => body, json: (_res, status, value) => { response = { status, value }; },
    advanceRuntime: async options => { invoked++; assert.deepEqual(options, { observeOnly: true }); return { observed: true }; } });
  const context = { request: { method: 'POST' }, response: {}, url: new URL('http://local/api/runtime/advance') };
  assert.equal(await route(context), true); assert.equal(response.status, 200); assert.equal(invoked, 1);
  for (body of [{ observeOnly: 'true' }, { observeOnly: 1 }, { candidateGenerationOnly: true }, null, []]) {
    assert.equal(await route(context), true); assert.equal(response.status, 400); assert.equal(invoked, 1);
  }
}
console.log('[runtime-lifecycle] observeOnly projects and commits without recovery/effects; HTTP validates restriction and rejects internal flags');


// Ready-candidate admission uses the real Lifecycle -> scoped Pipeline ->
// RuntimeAdvance -> Autopilot path. CPU ports model one shared device and an
// already validated patch; no fixture result is hardware evidence.
const readyAdmissionFixture = (mode = 'normal') => {
  const began = Date.parse('2026-10-15T22:43:08.752Z'); let clock = began + 660000;
  const domain = createMissionProjectState({ rootDir: 'CPU-ready', workspaceDir: 'CPU-ready',
    workspaceDirForMission: id => 'CPU-ready/' + id, missionSourceDirFor: id => 'CPU-ready/' + id + '/sources' });
  const ids = ['new', 'unknown-a', 'generate', 'old', 'unknown-b'];
  const owners = ids.map(id => {
    const generation = id === 'generate', applying = id === 'old' && !mode.startsWith('release-mid-pass');
    const owner = { ...domain.createMissionDomainState(id), id, projectId: 'p-' + id, executionMode: 'iterate',
      missionBudgetStartedAt: new Date(began).toISOString(), missionBudgetMs: 2400000, missionPaused: false,
      stage: generation ? 'baseline' : applying ? 'candidate' : 'validation', patchApplied: !generation && !applying,
      appliedCandidateId: !generation && !applying ? 'candidate-' + id : null, baseline: { status: 'complete' }, benchmark: { status: 'idle' },
      iterationStats: { round: 0, loopStatus: 'running', baselineFirstGeneration: generation },
      candidateEvaluations: generation ? [] : [{ id: 'candidate-' + id, patchDigest: 'sha256:' + id, sourceRunId: 'agent-' + id }],
      agent: generation ? { runId: null, status: 'idle', messages: [] } : { runId: 'agent-' + id, status: 'completed',
        resourceRelease: { confirmed: true }, currentAction: { type: applying ? 'candidate.plan' : 'test.plan' }, messages: [],
        generationCompletedAt: id === 'old' ? '2026-10-15T22:50:29.309Z' : id === 'new' ? '2026-10-15T22:53:54.390Z' : null } };
    const view = { ...owner, activeMissionId: id }; ensureRoundBudgetStarted(view, { nowMs: began }); owner.iterationStats = view.iterationStats;
    return owner;
  });
  let store = { ...structuredClone(owners[0]), activeMissionId: 'new', activeProjectId: 'p-new', missions: owners };
  const clocks = owners.map(owner => structuredClone(owner.iterationStats.roundBudget));
  let held = mode.startsWith('release-mid-pass'), applyCommitted = mode.startsWith('release-mid-pass'), queueCalls = 0; const events = [], claims = [], visits = [];
  const persist = async state => {
    store = structuredClone(domain.projectActiveMission(state));
    const old = store.missions.find(owner => owner.id === 'old');
    if (old.stage === 'validation' && old.patchApplied) { applyCommitted = true; events.push('commit:old'); }
    return structuredClone(store);
  };
  const scope = createMissionRuntimeScope({ missionState: domain, persistState: persist });
  const unexpected = () => assert.fail('ready admission reached baseline/research/unrelated provider effect');
  const iteration = { now: () => clock, startBaseline: unexpected, startResearch: unexpected,
    startMainRound: async ({ state }) => { assert.equal(held, false); events.push('generate'); state.agent = { ...state.agent, runId: 'fresh-generation', status: 'running' }; return state; } };
  const autopilot = createAutopilotService({
    contextService: createAutopilotContextService({ isFixedOperatorMission: () => false, selectCandidate: state => state.candidateEvaluations[0] }),
    isFixedOperatorMission: () => false, isStrictZeroSourceMission: () => false, runtimeMode: () => 'CPU-ready',
    candidateBaselineService: { advance: unexpected },
    candidateActionService: { resumeCandidate: unexpected, applyCandidate: async ({ state, candidateId }) => {
      assert.equal(state.activeMissionId, 'old'); events.push('apply:old');
      if (mode === 'throw') throw Object.assign(Error('CPU apply failed'), { code: 'PATCH_FAILED' });
      state.stage = 'validation'; state.patchApplied = true; state.appliedCandidateId = candidateId;
      state.agent.currentAction = { type: 'test.plan' };
      if (mode === 'paused') state.missionPaused = true;
      if (mode === 'expired') clock = began + 900001;
      if (mode === 'foreign-slot') held = true;
      if (mode === 'source-changed') state.candidateEvaluations[0].patchDigest = 'different-digest';
      if (mode === 'round-changed') state.iterationStats.roundBudget = { ...state.iterationStats.roundBudget, roundId: 'different-round' };
      if (mode === 'release-changed') state.agent.resourceRelease = { confirmed: false, status: 'pending' };
      if (mode === 'policy-rejected') { state.missionPaused = true; state.iterationStats.loopStatusReason = 'patch_policy_rejected'; state.agent.currentAction = null; }
      if (mode === 'new-task') { state.benchmark = { status: 'running', testTaskId: 'already-committed', resourceRelease: { confirmed: false, status: 'active' } }; held = true; }
      return state;
    } },
    validationService: { startCandidateTest: async ({ state }) => {
      assert.equal(held, false, 'the shared slot must be rechecked after CPU apply');
      if (state.activeMissionId === 'old') assert.equal(applyCommitted, true, 'first apply must persist before follow-on admission');
      held = true; claims.push(state.activeMissionId); events.push('test:' + state.activeMissionId);
      state.benchmark = { status: 'running', testTaskId: 'task-' + state.activeMissionId, resourceRelease: { confirmed: false, status: 'active' } };
      state.agent.currentAction = null; return state;
    } }, iteration,
  });
  const advance = createRuntimeAdvanceService({ autopilot, iteration, detectGuard: state => detectLoopGuard(state, { nowMs: clock }),
    advanceIteration: async state => { const guard = detectLoopGuard(state, { nowMs: clock }); if (guard) state.iterationStats.loopStatus = 'stopped'; return { state, changed: Boolean(guard), action: guard || 'none' }; },
    reconcileWorkflowState: state => ({ state, changed: false }) });
  const same = ({ state }) => ({ state, changed: false });
  const actualPipeline = createRuntimeStatePipelineService({ maintenance: { advance: same }, processTests: async () => {
      queueCalls++; events.push('queue:' + queueCalls);
      if (mode === 'release-mid-pass-dispatch' && queueCalls === 2) held = false;
    },
    migrateState: () => ({ changed: false }), projectBaselineFailure: () => false, runtimeProjection: { project: same }, benchmarkProjection: { project: same },
    repositoryAdoption: { adopt: same }, canUseTestResources: async () => !held, runtimeAdvance: advance });
  const lifecycle = createRuntimeLifecycleService({ readState: async () => structuredClone(store), persistState: persist,
    describeRuntime: async () => ({ mode: 'CPU-ready' }), missionScope: scope,
    pipeline: { project: actualPipeline.project, advanceQueue: actualPipeline.advanceQueue, canAdvanceQueue: actualPipeline.canAdvanceQueue, canStartCpuGeneration: actualPipeline.canStartCpuGeneration, advance: async input => {
      visits.push(input.state.activeMissionId); const result = await actualPipeline.advance(input);
      // The real queue can commit an asynchronous release between owner turns.
      if (mode === 'release-mid-pass-async' && visits.length === 1) held = false;
      return result;
    } } });
  const release = async id => {
    held = false;
    const result = await scope.run({ state: store, missionId: id }, async state => {
      state.benchmark = { ...state.benchmark, status: 'completed', resourceRelease: { confirmed: true } }; return { state, changed: true };
    });
    await persist(result.state);
  };
  return { lifecycle, events, claims, visits, clocks, release, state: () => store, queueCalls: () => queueCalls };
};
for (const mode of ['release-mid-pass-dispatch', 'release-mid-pass-async']) {
  const fixture = readyAdmissionFixture(mode);
  await fixture.lifecycle.advance();
  assert.deepEqual(fixture.claims, [], mode + ': a busy pass must not let a later owner take the just-released slot');
  assert.equal(fixture.queueCalls(), 1, 'one shared queue advancement per all-owner pass');
  await fixture.lifecycle.advance();
  assert.deepEqual(fixture.claims, ['old'], mode + ': the next pass gives the oldest ready candidate first admission');
  assert.equal(fixture.queueCalls(), 3, 'next pass refresh plus one post-commit admission kick');
  assert.deepEqual(fixture.state().missions.map(m => m.iterationStats.roundBudget), fixture.clocks);
}
console.log('[runtime-lifecycle] release during a pass cannot bypass the oldest ready candidate');
{
  const fixture = readyAdmissionFixture();
  await fixture.lifecycle.advance();
  assert.deepEqual(fixture.claims, ['old'], 'earlier ready candidate must admit before newer test and first generation');
  assert.equal(fixture.visits.filter(id => id === 'old').length, 2, 'one apply followed by at most one ordinary admission turn');
  assert.ok(fixture.events.indexOf('commit:old') < fixture.events.indexOf('test:old'));
  await fixture.lifecycle.advance(); assert.deepEqual(fixture.claims, ['old'], 'busy/repeated advance cannot submit the same candidate twice');
  for (const [previous, next] of [['old', 'new'], ['new', 'unknown-a'], ['unknown-a', 'unknown-b']]) {
    await fixture.release(previous); await fixture.lifecycle.advance(); assert.equal(fixture.claims.at(-1), next);
  }
  assert.deepEqual(fixture.claims, ['old', 'new', 'unknown-a', 'unknown-b'], 'unknown completion times retain stable rotation after known ones');
  assert.equal(fixture.state().activeMissionId, 'new');
  assert.deepEqual(fixture.state().missions.map(m => m.iterationStats.roundBudget), fixture.clocks);
}
for (const mode of ['paused', 'expired', 'foreign-slot', 'source-changed', 'round-changed', 'release-changed', 'policy-rejected', 'new-task']) {
  const fixture = readyAdmissionFixture(mode); await fixture.lifecycle.advance();
  assert.ok(!fixture.claims.includes('old'), mode + ' cannot gain an unsafe same-pass test');
  if (!['expired', 'foreign-slot'].includes(mode)) assert.equal(fixture.visits.filter(id => id === 'old').length, 1, mode + ' disallows continuation itself');
  if (mode !== 'round-changed') assert.deepEqual(fixture.state().missions.map(m => m.iterationStats.roundBudget), fixture.clocks);
}
{
  const fixture = readyAdmissionFixture('throw');
  await assert.rejects(() => fixture.lifecycle.advance(), error => error.code === 'PATCH_FAILED' && error.details.runtimeMissionId === 'old' && error.details.runtimePhase === 'advance');
  assert.deepEqual(fixture.claims, []); assert.equal(fixture.visits.filter(id => id === 'old').length, 1);
}
console.log('[runtime-lifecycle] source-bound ready FIFO, committed same-owner apply/admission, stale identity/pause/budget/release and single-slot guards passed');

{
  const state = { activeMissionId: 'done-analysis', missions: [{ id: 'done-analysis',
    iterationStats: { loopStatus: 'stopped' }, agent: { status: 'completed', resourceRelease: { confirmed: true } } }],
    iterationStats: { loopStatus: 'stopped' }, agent: { status: 'completed', resourceRelease: { confirmed: true } } };
  let dispatches = 0, ownerAdvances = 0;
  const independent = createRuntimeLifecycleService({ readState: async () => structuredClone(state), persistState: async value => value,
    describeRuntime: async () => ({ mode: 'fixture' }),
    missionScope: { run: async () => { ownerAdvances++; throw Error('Stopped Mission must not restart'); } },
    pipeline: createRuntimeStatePipelineService({ runtimeAdvance: { canStartNewWork: () => false },
      processTests: async ({ allowStart }) => assert.equal(allowStart, false, 'only observation refreshes; independent dispatch is not repeated'), canUseTestResources: async () => true }),
    processIndependentTasks: async () => { dispatches++; return true; } });
  await independent.read(); await independent.advance({ observeOnly: true });
  assert.equal(dispatches, 0, 'observation cannot dispatch independent analysis');
  await independent.advance(); assert.equal(dispatches, 1);
  assert.equal(ownerAdvances, 0, 'queue advancement never restarts a stopped Mission');
  const blocked = createRuntimeLifecycleService({ readState: async () => ({ ...state, workflowRecovery: { commandRecovery: { status: 'blocked' } } }),
    persistState: async value => value, describeRuntime: async () => ({}), pipeline: {},
    processIndependentTasks: async () => { throw Error('Recovery barrier must precede effects'); } });
  await blocked.advance();
}
console.log('[runtime-lifecycle] independent shared-queue work advances after Missions stop, without read effects or new Mission work');

// Compatibility without missionScope still advances one queue and dispatches a
// committed task while paused; observation never dispatches or collects.
{
  const calls = [], same = ({ state }) => ({ state, changed: false });
  const state = { activeMissionId: 'paused', missions: [{ id: 'paused' }], missionPaused: true,
    benchmark: { status: 'running', testTaskId: 'committed' } };
  const pipeline = createRuntimeStatePipelineService({
    maintenance: { advance: () => assert.fail('paused workflow must not maintain') },
    processTests: async ({ allowStart }) => { calls.push(allowStart ? 'queue' : 'queue-observe'); },
    migrateState: () => ({ changed: false }), projectBaselineFailure: () => false,
    runtimeProjection: { project: same }, benchmarkProjection: { project: same },
    repositoryAdoption: { adopt: () => assert.fail('paused workflow must not adopt') },
    runtimeAdvance: { canStartNewWork: () => false, advance: async ({ state }) => { calls.push('guard'); return same({ state }); } },
  });
  const life = createRuntimeLifecycleService({ readState: async () => structuredClone(state),
    persistState: async value => value, describeRuntime: async () => ({ mode: 'CPU-compatibility' }), pipeline });
  await life.read(); assert.deepEqual(calls, []);
  await life.advance({ observeOnly: true }); assert.deepEqual(calls, ['queue-observe']);
  await life.advance(); assert.deepEqual(calls, ['queue-observe', 'queue', 'guard']);
}
console.log('[runtime-lifecycle] single-owner compatibility dispatches paused committed work once and leaves reads effect-free');

// A collected result is CPU-ready independently of the device slot. Launch or
// account it once before any other owner's asynchronous device preparation.
for (const counted of [false, true]) {
  const began = Date.parse('2026-10-18T12:00:00Z'), clock = began + 100000;
  const domain = createMissionProjectState({ rootDir: 'CPU-prefix', workspaceDir: 'CPU-prefix',
    workspaceDirForMission: id => 'CPU-prefix/' + id, missionSourceDirFor: id => 'CPU-prefix/' + id + '/sources' });
  const owners = ['device', 'cpu'].map(id => {
    const owner = { ...domain.createMissionDomainState(id), id, projectId: 'prefix-' + id,
      operator: 'reduce_sum', hardware: ['nvidia-gpu'], status: 'running', executionMode: 'iterate',
      testScenario: { iterationPolicy: { performanceRounds: 3, maxGenerationAttempts: 3, maxCorrectnessAttempts: 3 } },
      missionPaused: false, stage: 'evidence', missionBudgetMs: 2400000, missionBudgetStartedAt: new Date(began).toISOString(),
      agent: { status: 'completed', runId: id + '-r1', resourceRelease: { confirmed: true }, messages: [] },
      researchAgent: { status: 'idle' }, baseline: { status: 'complete' },
      benchmark: { status: 'complete', testTaskId: id + '-test', experienceCollectionPending: id === 'device',
        resourceRelease: { confirmed: true }, result: { benchmark: ['primary', 'small', 'boundary']
          .map(profile => ({ profile, correctness: { passed: true } })) } },
      decisionReview: { status: 'resolved', recommendation: 'reference', resolution: { outcome: 'reference', source: 'accept_gate' } },
      iterationStats: { round: 0, performanceRounds: 0,
        loopStatus: 'running', lastCountedRunId: id === 'cpu' && counted ? id + '-r1' : null,
        ...(id === 'cpu' ? { experienceCollection: { status: 'recorded' } } : {}) },
      runtimeEvents: [], auditEvents: [], runHistory: [] };
    const view = { ...owner, activeMissionId: id };
    ensureRoundBudgetStarted(view, { nowMs: began }); completeRoundBudget(view, { nowMs: began + 50000 });
    owner.iterationStats = view.iterationStats;
    if (id === 'cpu' && counted) {
      owner.iterationStats.round = 1; owner.iterationStats.performanceRounds = 1;
    }
    return owner;
  });
  let store = { ...structuredClone(owners[0]), activeMissionId: 'device', activeProjectId: 'prefix-device', missions: owners };
  const oldCpuClock = structuredClone(owners[1].iterationStats.roundBudget), events = [], starts = [], visits = [];
  const persist = async state => { store = structuredClone(domain.projectActiveMission(state)); return structuredClone(store); };
  const scope = createMissionRuntimeScope({ missionState: domain, persistState: persist });
  let unblock, entered; const blocked = new Promise(resolve => { unblock = resolve; });
  const atDevice = new Promise(resolve => { entered = resolve; }); let deviceEntered = false;
  const forbidden = () => assert.fail('collected CPU prefix entered a device or broad Autopilot effect');
  const runtimeAdvance = createRuntimeAdvanceService({ advanceIteration,
    detectGuard: state => detectLoopGuard(state, { nowMs: clock }),
    autopilot: { advance: async state => ({ state, action: 'none' }) },
    iteration: { now: () => clock, assertTargetReady: forbidden, startBaseline: forbidden, startResearch: forbidden,
      startMainRound: async ({ state, candidateGenerationOnly }) => {
        assert.equal(candidateGenerationOnly, true); starts.push(state.activeMissionId);
        events.push('provider:' + state.activeMissionId); state.agent = { ...state.agent, status: 'running', runId: state.activeMissionId + '-r2' };
        state.stage = 'candidate'; return state;
      } },
    reconcileWorkflowState: state => ({ state, changed: false }) });
  const same = ({ state }) => ({ state, changed: false });
  const pipeline = createRuntimeStatePipelineService({
    maintenance: { advance: same }, migrateState: () => ({ changed: false }), projectBaselineFailure: () => false,
    runtimeProjection: { project: async ({ state }) => { events.push('observe:' + state.activeMissionId); return same({ state }); } },
    benchmarkProjection: { project: async ({ state, allowCollection }) => {
      if (state.activeMissionId !== 'device' || allowCollection === false || !state.benchmark.experienceCollectionPending) return same({ state });
      events.push('device:enter'); deviceEntered = true; entered(); await blocked;
      events.push('device:exit'); state.benchmark.experienceCollectionPending = false;
      state.iterationStats.experienceCollection = { status: 'recorded' }; return { state, changed: true };
    } },
    processTests: async ({ allowStart }) => { if (allowStart) events.push('queue'); }, canUseTestResources: async () => true,
    repositoryAdoption: { adopt: same }, runtimeAdvance });
  const lifecycle = createRuntimeLifecycleService({ readState: async () => structuredClone(store), persistState: persist,
    describeRuntime: async () => ({ mode: 'CPU-prefix' }), missionScope: scope,
    pipeline: { ...pipeline, advance: async input => { visits.push(input.state.activeMissionId); return pipeline.advance(input); } } });
  await lifecycle.advance({ observeOnly: true });
  assert.deepEqual(starts, []); assert.equal(deviceEntered, false); assert.equal(events.includes('queue'), false);
  events.length = 0;
  const pending = lifecycle.advance();
  await Promise.race([atDevice, pending.then(() => assert.fail('device preparation was never entered'))]);
  try {
    const cpu = store.missions.find(owner => owner.id === 'cpu');
    assert.equal(cpu.iterationStats.round, 1, 'CPU accounting must commit before another owner blocks');
    assert.deepEqual(starts, counted ? ['cpu'] : [], 'only a previously counted result can start the next provider this pass');
    if (counted) {
      assert.ok(events.indexOf('provider:cpu') < events.indexOf('queue'), 'CPU launch precedes the device-capable queue entry');
      assert.equal(cpu.iterationStats.roundBudget.roundId, 'cpu:round:2');
      assert.equal(cpu.iterationStats.roundBudget.startedAt, new Date(clock).toISOString());
      assert.equal(cpu.iterationStats.roundBudget.deadlineAt, new Date(clock + 900000).toISOString());
    } else assert.deepEqual(cpu.iterationStats.roundBudget, oldCpuClock, 'counting alone never opens a new clock');
    assert.equal(cpu.missionBudgetStartedAt, new Date(began).toISOString());
  } finally { unblock(); await pending; }
  assert.equal(visits.filter(id => id === 'cpu').length, 1, 'CPU owner receives no second ordinary turn in the same pass');
  assert.equal(events.filter(event => event === 'queue').length, 1);
  if (!counted) {
    await lifecycle.advance();
    assert.equal(starts.filter(id => id === 'cpu').length, 1, 'only a later tick starts the just-counted owner');
  }
  const cpuClock = structuredClone(store.missions.find(owner => owner.id === 'cpu').iterationStats.roundBudget);
  await lifecycle.advance();
  assert.equal(starts.filter(id => id === 'cpu').length, 1, 'an active generation is never restarted');
  assert.deepEqual(store.missions.find(owner => owner.id === 'cpu').iterationStats.roundBudget, cpuClock);
  assert.equal(store.activeMissionId, 'device', 'CPU scheduling does not select another Mission in the UI');
}
console.log('[runtime-lifecycle] collected CPU accounting/provider precedes asynchronous device work, once per owner/pass with original clocks');

// A deferred/no-change CPU turn still consumes only its one prefix visit.
{
  const state = { activeMissionId: 'cpu-no-change', missions: [{ id: 'cpu-no-change' }] };
  let advances = 0, queues = 0;
  const lifecycle = createRuntimeLifecycleService({ readState: async () => structuredClone(state),
    persistState: () => assert.fail('unchanged prefix cannot persist'), describeRuntime: async () => ({}),
    missionScope: { run: async ({ state }, operation) => operation(state) },
    pipeline: { project: async ({ state }) => ({ state, changed: false }), canStartCpuGeneration: () => true,
      advanceQueue: async () => { queues++; return { resourceAvailable: true }; },
      advance: async ({ state, projected, queueAlreadyAdvanced, allowDeviceWork }) => {
        advances++; assert.equal(projected, true); assert.equal(queueAlreadyAdvanced, true); assert.equal(allowDeviceWork, false);
        return { state, changed: false };
      } } });
  await lifecycle.advance(); assert.equal(advances, 1); assert.equal(queues, 1);
  await lifecycle.advance({ observeOnly: true }); assert.equal(advances, 1); assert.equal(queues, 2);
}
console.log('[runtime-lifecycle] unchanged CPU prefix is not revisited by ordinary effects and observe-only stays effect-free');

// Derive the current CPU first-round shape from archived timing/source data through the real
// Lifecycle/Pipeline/Advance/Autopilot composition. No device or model executes.
for (const held of [false, true]) {
  const { readFile } = await import('node:fs/promises');
  const fixture = JSON.parse(await readFile(new URL('./fixtures/initial-baseline-records.json', import.meta.url), 'utf8'))[1];
  // Explicit current CPU-derived entrance receipt. Archived fixture bytes and
  // its recorded timing values remain untouched; this is not historical metadata.
  fixture.task.result.measurementBinding.benchmarkEntrypoints = { candidate: 'run', reference: 'run', sharedInputs: true };
  fixture.state.baseline.evidence = buildBaselineEvidence({ ...fixture.state, benchmark: { ...fixture.task.payload,
    status: 'complete', runId: fixture.task.payload.requestId, testTaskId: fixture.task.taskId,
    remoteTaskId: fixture.task.remoteTaskId, completedAt: fixture.task.completedAt,
    executionPackage: fixture.task.result.executionPackage }, currentBest: {}, appliedCandidateId: null, candidateEvaluations: [] }, fixture.task.result);
  const initial = structuredClone(fixture.state), id = initial.activeMissionId;
  const clock = Date.parse(fixture.observedAt), events = [], starts = [], visits = [];
  const domain = createMissionProjectState({ rootDir: 'initial-prefix', workspaceDir: 'initial-prefix',
    workspaceDirForMission: key => 'initial-prefix/' + key, missionSourceDirFor: key => 'initial-prefix/' + key + '/sources' });
  const device = { ...structuredClone(initial.missions[0]), id: 'device', projectId: 'device-project', stage: 'evidence',
    agent: { status: 'completed', runId: 'device-run', resourceRelease: { confirmed: true } },
    benchmark: { status: 'complete', testTaskId: 'device-task', experienceCollectionPending: true, resourceRelease: { confirmed: true } },
    decisionReview: { status: 'resolved', recommendation: 'reference', resolution: { outcome: 'reference' } },
    iterationStats: { loopStatus: 'running', round: 0 } };
  initial.missions.push(device); let store = initial;
  const persist = async state => { store = structuredClone(domain.projectActiveMission(state)); return structuredClone(store); };
  const scope = createMissionRuntimeScope({ missionState: domain, persistState: persist });
  const oldClock = structuredClone(initial.iterationStats.roundBudget);
  let unblock, entered; const blocked = new Promise(resolve => { unblock = resolve; });
  const atDevice = new Promise(resolve => { entered = resolve; });
  const forbidden = () => assert.fail('initial CPU prefix must not probe/prepare/collect/test');
  const { createRoundArtifactGuard } = await import('../client-runtime/application/round-artifact-guard.mjs');
  const { createRoundPreflightService } = await import('../client-runtime/application/round-preflight-service.mjs');
  const { createAgentRoundService } = await import('../client-runtime/application/agent-round-service.mjs');
  const { createMainRoundOrchestrationService } = await import('../client-runtime/application/main-round-orchestration-service.mjs');
  const { retrieveExperienceContext, emptyExperienceStore } = await import('../client-runtime/experience-contract.mjs');
  const { settleGenerationAttemptBeforeStart } = await import('../client-runtime/iteration-loop.mjs');
  const guard = createRoundArtifactGuard({ isStrictZeroSourceMission: () => false, nowMs: () => clock,
    readBaselineTask: async taskId => { assert.equal(taskId, fixture.task.taskId); return fixture.task; },
    inspectPackageSource: async digest => { assert.equal(digest, fixture.task.payload.packageDigest); return fixture.source; },
    initialGenerationBinding: { environmentId: fixture.source.manifest.environment.id,
      adapter: fixture.source.manifest.adapter, target: fixture.source.manifest.target } });
  const runtime = { describe: async () => ({ mode: 'managed', mainAgentBudgetMs: 300000 }),
    startRun: async ({ state }) => { starts.push(state.activeMissionId); events.push('provider:' + state.activeMissionId);
      state.agent = { ...state.agent, status: 'running', runId: 'new-first-provider' }; return { handled: true, state }; } };
  const preflight = createRoundPreflightService({ assertTargetReady: forbidden, assertCpuGenerationReady: guard.assertCpuGenerationReady,
    settleGenerationAttemptBeforeStart, buildRuntimePreflight: async (_mission, options) => {
      assert.equal(options.candidateGenerationOnly, true); return { ready: true, workspace: '/CPU-replay-workspace' };
    } });
  const agentRound = createAgentRoundService({ resetMissionRunState: domain.resetMissionRunState, resetMissionWorkspace: forbidden,
    createWorkspaceCheckpoint: async () => ({ id: 'CPU-replay-checkpoint', missionId: id }), startAgentRun: forbidden,
    appendRuntimeEvent: () => {}, isManagedWorkspaceRuntimeMode: () => true, agentRuntime: runtime,
    nowMs: () => clock, assertTargetReady: forbidden, assertCpuGenerationReady: guard.assertCpuGenerationReady,
    roundExperience: { collect: forbidden, preflightCollection: forbidden, prepare: async ({ state, mission, roundId }) =>
      retrieveExperienceContext(emptyExperienceStore(), { projectId: mission.projectId, missionId: mission.id,
        roundId, scope: { operator: mission.operator, hardware: mission.hardware } }, { now: new Date(clock).toISOString() }) } });
  const main = createMainRoundOrchestrationService({ agentRuntime: runtime, preflight, artifactGuard: guard, agentRound,
    recovery: { restoreRejectedRound: async () => null, restoreReferenceStart: async () => null }, appendRuntimeEvent: () => {}, addAuditEvent: () => {} });
  const iteration = { now: () => clock, assertTargetReady: forbidden, startBaseline: forbidden, startResearch: forbidden, startMainRound: main.start };
  const autopilot = createAutopilotService({ canStartInitialGeneration: guard.canStartInitialGeneration, contextService: createAutopilotContextService({ isFixedOperatorMission: () => false, selectCandidate: () => null }),
    fixedProfileService: {}, strictSourceService: {}, candidateBaselineService: {}, candidateActionService: {}, validationService: {},
    iteration, isFixedOperatorMission: () => false, isStrictZeroSourceMission: () => false, runtimeMode: () => 'managed' });
  const advance = createRuntimeAdvanceService({ autopilot, iteration, advanceIteration,
    detectGuard: state => detectLoopGuard(state, { nowMs: clock }), reconcileWorkflowState: state => ({ state, changed: false }) });
  const same = ({ state }) => ({ state, changed: false });
  const pipeline = createRuntimeStatePipelineService({ maintenance: { advance: same }, migrateState: () => ({ changed: false }),
    projectBaselineFailure: () => false, runtimeProjection: { project: same }, repositoryAdoption: { adopt: same }, runtimeAdvance: advance,
    processTests: async ({ allowStart }) => { if (allowStart) events.push('queue'); }, canUseTestResources: async () => !held,
    benchmarkProjection: { project: async ({ state, allowCollection }) => {
      if (state.activeMissionId !== 'device' || allowCollection === false || !state.benchmark.experienceCollectionPending) return same({ state });
      events.push('device:enter'); entered(); await blocked; events.push('device:exit');
      state.benchmark.experienceCollectionPending = false; state.missionPaused = true; return { state, changed: true };
    } } });
  const life = createRuntimeLifecycleService({ readState: async () => structuredClone(store), persistState: persist,
    describeRuntime: async () => ({ mode: 'managed' }), missionScope: scope,
    pipeline: { ...pipeline, advance: async input => { visits.push(input.state.activeMissionId); return pipeline.advance(input); } } });
  await life.advance({ observeOnly: true }); assert.deepEqual(starts, []); assert.deepEqual(events, []);
  const pending = life.advance();
  if (held) await pending; else await Promise.race([atDevice, pending.then(() => assert.fail('device turn missing'))]);
  try {
    assert.deepEqual(starts, [id], 'baseline-ready initial provider must start before foreign asynchronous device work');
    assert.ok(events.indexOf('provider:' + id) < events.indexOf('queue'));
    assert.deepEqual(store.missions.find(m => m.id === id).iterationStats.roundBudget, oldClock);
    assert.equal(store.missions.find(m => m.id === id).iterationStats.round, 0);
  } finally { unblock(); await pending.catch(() => {}); }
  assert.equal(visits.filter(key => key === id).length, 1);
  await life.advance(); assert.deepEqual(starts, [id]);
}
console.log('[runtime-lifecycle] current CPU-derived initial baseline starts CPU generation before foreign device work, once, with original clock');

 
// The real isolated projection already knows CPU eligibility. False must not
// construct/merge another complete global graph just to discover false again.
for (const observeOnly of [false, true]) {
  const domain = createMissionProjectState({ rootDir: 'hint', workspaceDir: 'hint',
    workspaceDirForMission: id => 'hint/' + id, missionSourceDirFor: id => 'hint/' + id + '/sources' });
  const owners = ['generating', 'testing'].map(id => ({ ...domain.createMissionDomainState(id), id,
    projectId: 'hint-project', status: 'running', executionMode: 'iterate', missionPaused: false,
    stage: 'candidate', iterationStats: { loopStatus: 'running' },
    agent: id === 'generating' ? { status: 'executing', runId: 'live-provider', resourceRelease: { confirmed: false, status: 'active' } }
      : { status: 'completed', runId: 'released-provider', resourceRelease: { confirmed: true } },
    benchmark: id === 'testing' ? { status: 'running', testTaskId: 'committed-test', resourceRelease: { confirmed: false, status: 'active' } }
      : { status: 'idle' } }));
  const state = { ...structuredClone(owners[0]), activeMissionId: owners[0].id, missions: owners };
  const builds = [], predicates = [], advances = [];
  const scope = createMissionRuntimeScope({ missionState: { ...domain, createMissionRuntimeView: (input, id) => {
    builds.push(id); return domain.createMissionRuntimeView(input, id);
  } }, persistState: () => assert.fail('unchanged busy observation must not persist') });
  const advance = createRuntimeAdvanceService({ autopilot: {}, detectGuard: () => null,
    reconcileWorkflowState: state => ({ state, changed: false }) });
  const same = ({ state }) => ({ state, changed: false });
  const pipeline = createRuntimeStatePipelineService({ maintenance: { advance: same }, migrateState: () => ({ changed: false }),
    projectBaselineFailure: () => false, runtimeProjection: { project: same }, benchmarkProjection: { project: same },
    processTests: async () => {}, canUseTestResources: async () => false, repositoryAdoption: { adopt: same }, runtimeAdvance: advance });
  const life = createRuntimeLifecycleService({ readState: async () => structuredClone(state), persistState: same,
    describeRuntime: async () => ({}), missionScope: scope, pipeline: { ...pipeline,
      canStartCpuGeneration: view => { predicates.push(view.activeMissionId); return pipeline.canStartCpuGeneration(view); },
      advance: input => { advances.push(input.state.activeMissionId); return pipeline.advance(input); } } });
  const result = await life.advance({ observeOnly });
  assert.deepEqual(builds, observeOnly ? ['generating', 'testing'] : ['generating', 'testing', 'generating', 'testing'],
    'false CPU hints omit both redundant full scope constructions; original projection/effects remain');
  assert.deepEqual(predicates, observeOnly ? [] : ['generating', 'testing']);
  assert.deepEqual(advances, observeOnly ? [] : ['generating', 'testing']);
  assert.equal(result.activeMissionId, 'generating');
  assert.equal(result.missions[1].benchmark.testTaskId, 'committed-test');
}
console.log('[runtime-lifecycle] busy owners skip false CPU scopes without changing isolation or observe-only');


// A true hint from projection cannot authorize work after its commit. Existing
// baseline-shaped guards are reused; this does not fabricate a hardware verdict.
for (const barrier of ['budget', 'release', 'paused', 'legacy']) {
  const { readFile } = await import('node:fs/promises');
  const fixture = JSON.parse(await readFile(new URL('./fixtures/initial-baseline-records.json', import.meta.url), 'utf8'))[1];
  let store = structuredClone(fixture.state), clock = Date.parse(store.missionBudgetStartedAt) + 100000;
  const id = store.activeMissionId;
  const domain = createMissionProjectState({ rootDir: 'hint-guard', workspaceDir: 'hint-guard',
    workspaceDirForMission: key => 'hint-guard/' + key, missionSourceDirFor: key => 'hint-guard/' + key + '/sources' });
  store.missions.push({ id: 'legacy', projectId: 'legacy-project', status: 'running', executionMode: 'iterate',
    iterationStats: { loopStatus: 'running' }, missionPaused: false });
  const { isInitialBaselineGenerationState } = await import('../client-runtime/application/round-artifact-guard.mjs');
  const oldClock = structuredClone(store.iterationStats.roundBudget), starts = [], checked = [];
  let committed = false;
  const persist = async state => {
    if (!committed) {
      committed = true;
      if (barrier === 'budget') clock = Date.parse(state.iterationStats.roundBudget.deadlineAt) + 1;
      if (barrier === 'release') state.workflowRecovery = { ...state.workflowRecovery, resourceRelease: { confirmed: false, resources: [] } };
      if (barrier === 'paused') state.missionPaused = true;
      if (barrier === 'legacy') state.iterationStats = { ...state.iterationStats, baselineFirstGeneration: false };
    }
    store = structuredClone(domain.projectActiveMission(state)); return structuredClone(store);
  };
  const scope = createMissionRuntimeScope({ missionState: domain, persistState: persist });
  const runtimeAdvance = createRuntimeAdvanceService({
    autopilot: { canStartInitialGeneration: isInitialBaselineGenerationState, startInitialGeneration: async state => {
      starts.push(state.activeMissionId); return { state, action: 'resumed_agent' };
    } }, detectGuard: state => detectLoopGuard(state, { nowMs: clock }),
    advanceIteration: async state => ({ state, changed: false, action: 'guarded' }),
    reconcileWorkflowState: state => ({ state, changed: false }) });
  const same = ({ state }) => ({ state, changed: false });
  const pipeline = createRuntimeStatePipelineService({ maintenance: { advance: same }, migrateState: () => ({ changed: false }),
    projectBaselineFailure: () => false, runtimeProjection: { project: ({ state }) => ({ state, changed: state.activeMissionId === id }) },
    benchmarkProjection: { project: same }, processTests: async () => {}, canUseTestResources: async () => false,
    repositoryAdoption: { adopt: same }, runtimeAdvance });
  const life = createRuntimeLifecycleService({ readState: async () => structuredClone(store), persistState: persist,
    describeRuntime: async () => ({}), missionScope: scope, pipeline: { ...pipeline, canStartCpuGeneration: state => {
      const eligible = pipeline.canStartCpuGeneration(state); checked.push({ id: state.activeMissionId, eligible });
      if (state.activeMissionId === 'legacy') assert.equal(state.agent?.runId ?? null, null, 'legacy cannot borrow selected owner');
      return eligible;
    } } });
  const result = await life.advance();
  assert.deepEqual(starts, [], barrier + ': stale hint cannot start provider');
  assert.deepEqual(checked.filter(row => row.id === id).map(row => row.eligible), [true, false], barrier + ': recheck scoped owner');
  assert.equal(checked.some(row => row.id === 'legacy' && row.eligible), false);
  assert.deepEqual(result.iterationStats.roundBudget, oldClock, barrier + ': original clock unchanged');
  assert.equal(result.activeMissionId, id);
}
console.log('[runtime-lifecycle] stale CPU hints recheck original budget/release/pause/legacy state without provider effects');



// Real Lifecycle + Pipeline + MissionScope + durable Queue; only the device
// backend and candidate command are CPU doubles. The backend completes quickly
// to prove a new release cannot reopen this pass to another owner's device work.
for (const mode of ['fast', 'no-new', 'paused', 'expired', 'busy', 'observe', 'uncommitted', 'persist-error', 'queue-error']) {
  const { mkdtemp, rm } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const { createOperatorTestQueue } = await import('../client-runtime/operator-test-queue.mjs');
  const root = await mkdtemp(join(tmpdir(), 'lifecycle-admission-kick-'));
  const events = [], submissions = [], commands = []; let queueCalls = 0;
  const queue = createOperatorTestQueue({ filePath: join(root, 'queue.jsonl'), serviceClient: {
    submit: async payload => { submissions.push(payload.missionId); events.push('backend:' + payload.missionId);
      if (payload.missionId !== 'holder') assert.ok(events.includes('persist:' + payload.missionId), 'state commit precedes backend submit');
      return { taskId: 'remote-' + payload.missionId, status: payload.missionId === 'holder' ? 'running' : 'completed',
        resourceRelease: { confirmed: payload.missionId !== 'holder' } };
    },
    advance: async taskId => ({ taskId, status: 'running', resourceRelease: { confirmed: false } }),
    cancel: async taskId => ({ taskId, status: 'cancelled', resourceRelease: { confirmed: true } }),
  } });
  const payload = id => ({ requestId: 'request-' + id, missionId: id, operator: 'reduce_sum',
    candidate: { digest: 'sha256:' + id }, matrix: { environments: ['CPU-port'], stages: ['correctness'] },
    deadline: new Date(Date.now() + 60000).toISOString() });
  try {
    if (mode === 'busy') await queue.submit(payload('holder'));
    const domain = createMissionProjectState({ rootDir: root, workspaceDir: root,
      workspaceDirForMission: id => join(root, id), missionSourceDirFor: id => join(root, id, 'sources') });
    const began = Date.now() - (mode === 'expired' ? 900001 : 1000);
    const owners = ['first', 'second'].map(id => {
      const owner = { ...domain.createMissionDomainState(id), id, projectId: 'kick-project', status: 'running',
        executionMode: 'iterate', missionPaused: mode === 'paused', stage: 'candidate',
        missionBudgetMs: 2400000, missionBudgetStartedAt: new Date(began).toISOString(),
        agent: { status: 'completed', runId: 'agent-' + id, resourceRelease: { confirmed: true } },
        benchmark: { status: 'idle' }, iterationStats: { loopStatus: 'running', round: 0 } };
      const view = { ...owner, activeMissionId: id }; ensureRoundBudgetStarted(view, { nowMs: began });
      owner.iterationStats = view.iterationStats; return owner;
    });
    let store = { ...structuredClone(owners[0]), activeMissionId: 'first', missions: owners };
    const clocks = owners.map(owner => structuredClone(owner.iterationStats.roundBudget));
    const persist = async state => {
      if (mode === 'persist-error') throw Object.assign(Error('CPU persist failure'), { code: 'CPU_PERSIST_FAILED' });
      store = structuredClone(domain.projectActiveMission(state));
      for (const owner of store.missions) if (owner.benchmark?.testTaskId && !events.includes('persist:' + owner.id)) events.push('persist:' + owner.id);
      return structuredClone(store);
    };
    const advance = createRuntimeAdvanceService({ autopilot: { advance: async state => {
      if (mode === 'no-new' || state.benchmark?.testTaskId) return { state, action: 'none' };
      commands.push(state.activeMissionId);
      const task = await queue.submit(payload(state.activeMissionId));
      state.benchmark = { status: 'running', testTaskId: task.taskId, resourceRelease: { confirmed: false, status: 'active' } };
      return { state, action: mode === 'uncommitted' ? 'none' : 'test_started' };
    } }, advanceIteration: async state => ({ state, changed: false, action: 'none' }),
      reconcileWorkflowState: state => ({ state, changed: false }) });
    const same = ({ state }) => ({ state, changed: false });
    const pipeline = createRuntimeStatePipelineService({ maintenance: { advance: same }, migrateState: () => ({ changed: false }),
      projectBaselineFailure: () => false, runtimeProjection: { project: same }, benchmarkProjection: { project: same },
      repositoryAdoption: { adopt: same }, runtimeAdvance: advance,
      canUseTestResources: async () => !(await queue.readTasks()).some(task => !['completed', 'failed', 'cancelled'].includes(task.status) || task.resourceRelease?.confirmed !== true),
      processTests: async options => {
        queueCalls++; events.push('queue:' + queueCalls);
        if (mode === 'queue-error' && queueCalls > 1) throw Object.assign(Error('CPU queue failure'), { code: 'CPU_QUEUE_FAILED' });
        await queue.dispatch(options);
        if (mode === 'fast' && queueCalls > 1) {
          const end = Date.now() + 2000;
          while (Date.now() < end && (await queue.readTasks()).some(task => task.status !== 'completed'))
            await new Promise(resolve => setTimeout(resolve, 5));
          assert.ok((await queue.readTasks()).every(task => task.status === 'completed'), 'CPU backend actually released before later owner');
        }
      } });
    const life = createRuntimeLifecycleService({ readState: async () => structuredClone(store), persistState: persist,
      describeRuntime: async () => ({}), missionScope: createMissionRuntimeScope({ missionState: domain, persistState: persist }), pipeline });
    if (mode === 'persist-error' || mode === 'queue-error') {
      await assert.rejects(life.advance(), error => mode === 'persist-error' ? error.code === 'CPU_PERSIST_FAILED'
        : error.code === 'CPU_QUEUE_FAILED' && error.details.runtimeMissionId === 'first' && error.details.runtimePhase === 'queue');
      assert.equal(submissions.length, 0); assert.equal(queueCalls, mode === 'persist-error' ? 1 : 2);
    } else {
      await life.advance({ observeOnly: mode === 'observe' });
      assert.deepEqual(commands, ['fast', 'uncommitted'].includes(mode) ? ['first'] : [], 'only first new admission gets a device turn');
      if (mode === 'uncommitted') assert.equal(events.some(event => event.startsWith('persist:')), false, 'uncommitted changed-false result cannot grant a queue kick');
      assert.equal(queueCalls, mode === 'fast' ? 2 : 1);
      assert.deepEqual(submissions.filter(id => id !== 'holder'), mode === 'fast' ? ['first'] : [], 'new committed queue task submits in this same pass');
      if (mode === 'fast') {
        assert.ok(events.indexOf('persist:first') < events.indexOf('queue:2'));
        await life.advance();
        assert.deepEqual(commands, ['first', 'second'], 'next pass preserves fairness without repeating first task');
        assert.equal(submissions.filter(id => id === 'first').length, 1);
      }
      assert.deepEqual(store.missions.map(owner => owner.iterationStats.roundBudget), clocks);
    }
  } finally { await queue.dispose(); await rm(root, { recursive: true, force: true }); }
}
console.log('[runtime-lifecycle] committed new admission kicks the real queue once; fast release, no-new, old task, pause/budget, busy, observation and errors stay bounded');

