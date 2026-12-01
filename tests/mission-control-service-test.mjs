import assert from 'node:assert/strict';
import { createMissionControlService } from '../client-runtime/application/mission-control-service.mjs';
import { createMissionControlRoutes } from '../client-runtime/server/mission-control-routes.mjs';
import { createMissionProjectState } from '../client-runtime/mission-project-state.mjs';
import { pendingMissionResources, resourceReleaseBarrier } from '../client-runtime/cancellation-contract.mjs';

let state = { activeMissionId: 'mission-1', missionPaused: true, missions: [{ id: 'mission-1', status: 'ready' }], iterationStats: {}, benchmark: { status: 'running', testTaskId: 'task-1' }, agent: { runId: 'run-1', status: 'running' } };
const cancellations = [];
const events = [];
const service = createMissionControlService({
  loadState: async () => structuredClone(state), persistState: async (next) => next,
  agentRuntime: { cancelRun: async ({ state: next, runId }) => { cancellations.push(['agent', runId]); return { state: next, result: { status: 'cancel_requested' } }; } },
  operatorTestQueue: { cancel: async (taskId) => cancellations.push(['test', taskId]) },
  appendRuntimeEvent: (_state, type) => events.push(type), addAuditEvent: () => {},
  now: () => new Date('2026-09-02T00:00:00.000Z'), createId: () => 'fixed',
});
await assert.rejects(() => service.cancelRun('other', 'run-1'), (error) => error.code === 'AGENT_MISSION_MISMATCH');
assert.equal((await service.cancelRun('mission-1', 'run-1')).result.status, 'cancel_requested');
assert.equal((await service.addHumanFeedback({ note: 'x' })).payload.code, 'HUMAN_FEEDBACK_REQUIRED');
const feedback = await service.addHumanFeedback({ note: ' try another tile ' });
assert.equal(feedback.feedback.id, 'feedback_fixed');
assert.equal(feedback.state.iterationStats.pendingInjection.direction, 'human_feedback');
const stopped = await service.stopMission();
assert.equal(stopped.state.missionPaused, true);
assert.equal(stopped.state.missions[0].status, 'stopped');
assert.equal(stopped.statusCode, 202, 'pending cancellation is not a confirmed stop');
assert.deepEqual(cancellations, [['agent', 'run-1'], ['agent', 'run-1'], ['test', 'task-1']]);
assert.deepEqual(events, ['mission.human_feedback_added', 'mission.stopped']);

const responses = [];
const routes = createMissionControlRoutes({ json: (_response, status, body) => responses.push({ status, body }), readJson: async () => ({ note: 'go' }), missionControl: service });
await routes({ request: { method: 'POST' }, response: {}, url: { pathname: '/api/actions/human-feedback' } });
assert.equal(responses[0].status, 202);
state = { ...state, missions: [{ id: 'mission-1', executionMode: 'generate-only' }], agent: { status: 'completed' }, benchmark: { status: 'idle' }, iterationStats: { pendingValidation: { candidateId: 'frozen' } } };
const beforeFeedback = structuredClone(state);
await assert.rejects(() => service.addHumanFeedback({ note: 'resume please' }), { code: 'GENERATION_ONLY_PENDING_VALIDATION' });
assert.deepEqual(state, beforeFeedback);


// Use the real domain view/merge contract: A cannot be selected away from while
// isolated, but stopping B must still persist and address only B's own resources.
const domain = createMissionProjectState({ rootDir: '', workspaceDir: '',
  workspaceDirForMission: id => `memory/${id}`, missionSourceDirFor: id => `memory/${id}/sources` });
const visibleKeys = ['activeMissionId', 'activeProjectId', 'missionPaused', 'agent', 'researchAgent', 'baseline',
  'benchmark', 'workflowRecovery', 'iterationStats', 'missionBudgetMs', 'missionBudgetStartedAt', 'currentBest', 'runtimeEvents', 'auditEvents'];
const visible = state => Object.fromEntries(visibleKeys.map(key => [key, structuredClone(state[key])]));
const scopedFixture = ({ released = true, untracked = false, failIntent = false } = {}) => {
  const startedAt = '2026-10-13T00:00:00.000Z';
  const mission = id => ({ ...domain.createMissionDomainState(id), id, projectId: `project-${id}`, stage: 'diagnosis',
    missionPaused: false, missionBudgetMs: 2_400_000, missionBudgetStartedAt: startedAt,
    iterationStats: { loopStatus: 'running', totalRounds: 1, roundBudget: { roundId: `${id}:round:1`,
      roundNumber: 1, startedAt, deadlineAt: '2026-10-13T00:15:00.000Z', budgetMs: 900_000 } },
    agent: { missionId: id, runId: `agent-${id}`, status: 'running', startedAt, budgetMs: 900_000, currentAction: null },
    researchAgent: { runId: `research-${id}`, status: 'running' },
    baseline: { materializer: { runId: `materializer-${id}`, status: 'running' } },
    benchmark: { testTaskId: `test-${id}`, status: 'queued' } });
  const a = mission('A'), b = mission('B');
  a.agent.status = 'failed';
  a.agent.resourceRelease = { confirmed: false, status: 'quarantined' };
  a.workflowRecovery.resourceRelease = { confirmed: false, status: 'unconfirmed', quarantined: true,
    reason: 'preserved A isolation', resources: [{ kind: 'agent', id: 'agent-A', confirmed: false, status: 'unconfirmed' }] };
  if (untracked) b.workflowRecovery.resourceRelease = { confirmed: false, status: 'unconfirmed',
    resources: [{ kind: 'agent', id: 'old-B', confirmed: false, status: 'unconfirmed', deadline: '2026-10-13T00:00:05.000Z' }] };
  let current = { ...structuredClone(a), activeMissionId: 'A', activeProjectId: 'project-A', missions: [a, b],
    stateVersion: 1, commandJournalSeq: 0, tracePending: [] };
  domain.projectActiveMission(current);
  const original = structuredClone(current), saved = [], calls = [];
  const checkIsolation = () => {
    assert.deepEqual(visible(current), visible(original), 'B stop must preserve A runtime and selection');
    assert.deepEqual(current.missions[0], original.missions[0], 'A barrier and persisted Mission stay intact');
  };
  const beforeCancel = () => {
    checkIsolation();
    assert.equal(saved.length, 1, 'durable full-state stop intent must precede each cancellation');
    assert.equal(current.missions[1].missionPaused, true);
    assert.equal(current.missions[1].iterationStats.loopStatus, 'stopped');
    assert.equal(current.missions[1].workflowRecovery.resourceRelease.confirmed, false);
  };
  const result = () => ({ status: released ? 'cancelled' : 'cancel_requested', resourceRelease: {
    confirmed: released, status: released ? 'confirmed' : 'unconfirmed', reason: 'CPU lifecycle fixture' } });
  const control = createMissionControlService({ missionState: domain,
    loadState: async () => structuredClone(current),
    persistState: async next => {
      if (failIntent && !saved.length) throw Object.assign(new Error('durable intent failed'), { code: 'FIXTURE_PERSIST_FAILED' });
      current = structuredClone(domain.projectActiveMission(next));
      saved.push(structuredClone(current)); checkIsolation(); return structuredClone(current);
    },
    agentRuntime: { cancelRun: async ({ state, runId }) => {
      beforeCancel(); assert.equal(state.activeMissionId, 'B'); assert.ok(runId.endsWith('-B'));
      calls.push(runId); return { state, result: result() };
    } },
    operatorTestQueue: { cancel: async id => { beforeCancel(); assert.equal(id, 'test-B'); calls.push(id); return { ...result(), taskId: id }; } },
    appendRuntimeEvent: (state, type, payload) => state.runtimeEvents.push({ type, missionId: state.activeMissionId, payload }),
    addAuditEvent: (state, title) => state.auditEvents.push({ title }),
    now: () => new Date('2026-10-13T00:10:00.000Z'), cancellationTimeoutMs: 50,
  });
  return { control, original, calls, saved, current: () => structuredClone(current), checkIsolation };
};
for (const options of [{ released: true }, { released: false }, { released: true, untracked: true }]) {
  const f = scopedFixture(options);
  assert.throws(() => domain.selectMission(f.current(), 'B'), { code: 'MISSION_RESOURCE_RELEASE_PENDING' });
  const responses = [];
  const route = createMissionControlRoutes({ json: (_r, status, body) => responses.push({ status, body }),
    readJson: async () => ({}), missionControl: f.control });
  assert.equal(await route({ request: { method: 'POST' }, response: {}, url: { pathname: '/api/missions/%42/stop' } }), true);
  const response = responses[0], expectedConfirmed = options.released && !options.untracked;
  assert.equal(response.status, expectedConfirmed ? 200 : 202);
  assert.equal(response.body.state.activeMissionId, 'A');
  assert.deepEqual(new Set(f.calls), new Set(['agent-B', 'research-B', 'materializer-B', 'test-B']));
  assert.equal(f.saved.length, 2, 'both intent and result are full-state commits');
  assert.deepEqual(response.body.state, f.current());
  assert.equal(response.body.resourceRelease.confirmed, expectedConfirmed);
  const b = f.current().missions[1];
  assert.equal(b.missionPaused, true);
  assert.equal(b.iterationStats.loopStatus, 'stopped');
  assert.deepEqual(b.iterationStats.roundBudget, f.original.missions[1].iterationStats.roundBudget);
  assert.equal(b.missionBudgetMs, f.original.missions[1].missionBudgetMs);
  assert.equal(b.missionBudgetStartedAt, f.original.missions[1].missionBudgetStartedAt);
  assert.equal(b.agent.startedAt, f.original.missions[1].agent.startedAt);
  assert.equal(b.agent.budgetMs, f.original.missions[1].agent.budgetMs);
  assert.equal(b.runtimeEvents.at(-1).missionId, 'B');
  assert.equal(b.runtimeEvents.at(-1).type, 'mission.stopped');
  assert.equal(b.benchmark.status, options.released ? 'cancelled' : 'queued');
  assert.equal(pendingMissionResources(b).some(item => item.kind === 'test'), !options.released);
  if (options.untracked) {
    const retained = b.workflowRecovery.resourceRelease.resources.find(item => item.id === 'old-B');
    assert.equal(retained.confirmed, false);
    assert.equal(retained.deadline, '2026-10-13T00:00:05.000Z');
    assert.equal(retained.error.code, 'MISSION_RESOURCE_IDENTITY_UNAVAILABLE');
  }
  f.checkIsolation();
}
{
  const f = scopedFixture();
  for (const invalid of [null, '', ' ', ' B', 'B ', 1, {}, []])
    await assert.rejects(() => f.control.stopMission(invalid), { code: 'MISSION_ID_INVALID', status: 400 });
  assert.equal((await f.control.stopMission('absent')).statusCode, 404);
  assert.deepEqual(f.calls, []); assert.deepEqual(f.saved, []); assert.deepEqual(f.current(), f.original);
  let body = {}, responses = [];
  const route = createMissionControlRoutes({ json: (_r, status, value) => responses.push({ status, value }),
    readJson: async () => body, missionControl: f.control });
  const request = { request: { method: 'POST' }, response: {}, url: { pathname: '/api/missions/B/stop' } };
  for (const invalid of [null, [], '', 0, { missionId: 'A' }, { resourceRelease: { confirmed: true } }]) {
    body = invalid; responses = []; await route(request);
    assert.equal(responses[0].status, 400);
    assert.equal(responses[0].value.code, 'MISSION_STOP_BODY_INVALID');
  }
  body = {}; responses = [];
  await route({ ...request, url: { pathname: '/api/missions/absent/stop' } });
  assert.equal(responses[0].status, 404);
  assert.equal(responses[0].value.code, 'MISSION_NOT_FOUND');
  assert.equal(await route({ ...request, request: { method: 'GET' } }), false);
  assert.deepEqual(f.calls, []); assert.deepEqual(f.saved, []); assert.deepEqual(f.current(), f.original);
}
{
  const f = scopedFixture({ failIntent: true });
  await assert.rejects(() => f.control.stopMission('B'), { code: 'FIXTURE_PERSIST_FAILED' });
  assert.deepEqual(f.calls, []); assert.deepEqual(f.saved, []); assert.deepEqual(f.current(), f.original);
}
await assert.rejects(() => service.stopMission('mission-1'), { code: 'MISSION_STOP_SCOPE_UNAVAILABLE', status: 503 });
{
  const calls = [], replies = [];
  const route = createMissionControlRoutes({ json: (_r, status, body) => replies.push({ status, body }),
    readJson: async () => assert.fail('legacy stop must retain its no-body-read behavior'),
    missionControl: { stopMission: async (...args) => { calls.push(args); return { statusCode: 202, state: { legacy: true } }; } } });
  await route({ request: { method: 'POST' }, response: {}, url: { pathname: '/api/actions/stop-mission' } });
  assert.deepEqual(calls, [[]]); assert.deepEqual(replies, [{ status: 202, body: { state: { legacy: true } } }]);
}
{
  let active = domain.createMissionRuntimeView(scopedFixture().original, 'B');
  const preservedA = structuredClone(active.missions[0]);
  const control = createMissionControlService({ missionState: domain,
    loadState: async () => structuredClone(active), persistState: async next => (active = structuredClone(next)),
    agentRuntime: { cancelRun: async ({ state, runId }) => {
      assert.equal(state.activeMissionId, 'B'); assert.ok(runId.endsWith('-B'));
      return { state, result: { status: 'cancelled', resourceRelease: { confirmed: true } } };
    } },
    operatorTestQueue: { cancel: async id => { assert.equal(id, 'test-B'); return { taskId: id, status: 'cancelled', resourceRelease: { confirmed: true } }; } },
    appendRuntimeEvent: () => {}, addAuditEvent: () => {},
  });
  const stopped = await control.stopMission('B');
  assert.equal(stopped.statusCode, 200);
  assert.equal(stopped.state.activeMissionId, 'B');
  assert.equal(stopped.state.missionPaused, true);
  assert.equal(stopped.state.iterationStats.loopStatus, 'stopped');
  assert.deepEqual(stopped.state.missions[0], preservedA);
}
console.log('[mission-control-service] active compatibility, isolated background stop, durable scoped saves, resource barriers, original budgets, and route input contracts passed');

// Real race shape: the RMS queue finished before its round deadline, while the
// committed Mission still showed running. Stop must project only the exact
// terminal cancellation receipt, without weakening release or creating a Gate.
const rmsTaskId = 'queue_F88EB944E26B4716';
const terminalReceipt = status => ({ taskId: rmsTaskId, status,
  completedAt: '2026-10-15T21:31:34.911Z',
  resourceRelease: { confirmed: true, status: 'confirmed', reason: 'Runner process and owned process tree have exited.' },
  result: { correctness: { status: 'passed', passed: true }, benchmark: [{ speedup: 0.8 }] },
  error: status === 'failed' ? { code: 'RETAINED_TEST_FAILURE', message: 'Original failed task' } : null });
const stopWithTestReceipt = async receipt => {
  let current = domain.createMissionRuntimeView(scopedFixture().original, 'B');
  current.agent = { status: 'completed' }; current.researchAgent = { status: 'completed' };
  current.baseline = { materializer: { status: 'completed' } };
  current.benchmark = { status: 'running', testTaskId: rmsTaskId, runId: 'original-benchmark-run',
    candidate: { id: 'candidate-01', digest: 'original-candidate-digest' },
    resourceRelease: { confirmed: false, status: 'active' },
    error: { code: 'PRIOR_DIAGNOSTIC', message: 'Retain original observation' },
    result: { original: true } };
  current = domain.projectActiveMission(current);
  const before = structuredClone(current), calls = [];
  const control = createMissionControlService({ missionState: domain,
    loadState: async () => structuredClone(current), persistState: async next => (current = structuredClone(next)),
    agentRuntime: { cancelRun: async () => assert.fail('no active Agent is part of this test') },
    operatorTestQueue: { cancel: async id => { assert.equal(id, rmsTaskId); calls.push(id); return structuredClone(receipt); } },
    appendRuntimeEvent: () => {}, addAuditEvent: () => {}, now: () => new Date('2026-10-15T21:31:40.009Z'),
  });
  const stopped = await control.stopMission('B');
  assert.deepEqual(current.missions[0], before.missions[0]);
  assert.deepEqual(current.iterationStats.roundBudget, before.iterationStats.roundBudget);
  assert.equal(current.missionBudgetStartedAt, before.missionBudgetStartedAt);
  assert.equal(current.missionBudgetMs, before.missionBudgetMs);
  assert.equal(current.iterationStats.loopStatus, 'stopped'); assert.equal(current.missionPaused, true);
  assert.deepEqual(current.benchmark.candidate, before.benchmark.candidate);
  assert.equal(current.benchmark.runId, before.benchmark.runId);
  assert.deepEqual(current.review, before.review, 'cancellation must not synthesize a Gate verdict');
  assert.deepEqual(current.currentBest, before.currentBest, 'cancellation must not adopt a result');
  return { stopped, before, calls, control, current: () => current };
};
for (const status of ['completed', 'failed', 'cancelled']) {
  const receipt = terminalReceipt(status), f = await stopWithTestReceipt(receipt), benchmark = f.current().benchmark;
  assert.equal(f.stopped.statusCode, 200); assert.equal(benchmark.status, status === 'completed' ? 'complete' : status);
  assert.equal(benchmark.completedAt, receipt.completedAt);
  assert.deepEqual(benchmark.result, receipt.result);
  assert.deepEqual(benchmark.error, receipt.error || f.before.benchmark.error);
  assert.deepEqual(pendingMissionResources(f.current()), []); assert.equal(resourceReleaseBarrier(f.current()), null);
  await f.control.stopMission('B');
  assert.deepEqual(f.calls, [rmsTaskId], 'repeated stop must not cancel an already released test');
  assert.deepEqual(f.current().benchmark, benchmark, 'repeated stop retains the terminal evidence');
}
const missingId = terminalReceipt('completed'); delete missingId.taskId;
const noRelease = terminalReceipt('completed'); delete noRelease.resourceRelease;
for (const [label, receipt] of [
  ['wrong owner', { ...terminalReceipt('completed'), taskId: 'other-task' }],
  ['missing owner', missingId], ['missing release', noRelease],
  ['false release', { ...terminalReceipt('completed'), resourceRelease: { confirmed: false, status: 'unconfirmed' } }],
  ['nonterminal release', { ...terminalReceipt('completed'), status: 'running' }],
]) {
  const f = await stopWithTestReceipt(receipt);
  assert.equal(f.stopped.statusCode, 202, label); assert.equal(f.current().benchmark.status, 'running', label);
  assert.equal(f.current().benchmark.resourceRelease.confirmed, false, label);
  assert.deepEqual(f.current().benchmark.result, f.before.benchmark.result, label);
  assert.deepEqual(f.current().benchmark.error, f.before.benchmark.error, label);
  assert.equal(pendingMissionResources(f.current()).length, 1, label); assert.ok(resourceReleaseBarrier(f.current()), label);
}
console.log('[mission-control-service] terminal queue stop race, exact owner, explicit release and retained evidence passed');

{
  const a = { ...domain.createMissionDomainState('analysis-A'), id: 'analysis-A', projectId: 'analysis-P' };
  const b = { ...domain.createMissionDomainState('analysis-B'), id: 'analysis-B', projectId: 'analysis-P',
    agent: { status: 'completed', resourceRelease: { confirmed: true } },
    benchmark: { status: 'complete', testTaskId: 'original-benchmark', result: { original: true }, resourceRelease: { confirmed: true } } };
  let current = { ...structuredClone(a), activeMissionId: a.id, activeProjectId: a.projectId, missions: [a,b] };
  domain.projectActiveMission(current);
  const benchmarkBefore = structuredClone(b.benchmark), calls = [];
  const tasks = [a,b].map(m => ({ taskId: 'queue-' + m.id, status: 'running', payload: { purpose: 'analysis', missionId: m.id }, resourceRelease: { confirmed: false } }));
  const control = createMissionControlService({ missionState: domain,
    loadState: async () => structuredClone(current), persistState: async next => { current = domain.projectActiveMission(next); return current; },
    agentRuntime: { cancelRun: async () => { throw Error('No Agent should be cancelled'); } },
    operatorTestQueue: { readTasks: async () => structuredClone(tasks), cancel: async id => {
      calls.push(id); return { taskId: id, status: 'cancelled', resourceRelease: { confirmed: true } };
    } }, appendRuntimeEvent(){}, addAuditEvent(){} });
  const result = await control.stopMission(b.id);
  assert.deepEqual(calls, ['queue-analysis-B']);
  assert.equal(result.resourceRelease.confirmed, true);
  assert.equal(current.activeMissionId, a.id);
  assert.deepEqual(current.missions.find(m => m.id === b.id).benchmark, benchmarkBefore);
  assert.equal(result.resourceRelease.resources[0].id, 'queue-analysis-B');
}
console.log('[mission-control] independent analysis stop is owner-scoped and preserves Benchmark');
