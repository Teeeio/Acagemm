import assert from 'node:assert/strict';
import { createBenchmarkProjectionService } from '../client-runtime/application/benchmark-projection-service.mjs';
const state = { benchmark: { status: 'running', testTaskId: 't' }, missions: [], activeMissionId: 'm' };
const service = createBenchmarkProjectionService({ operatorTestQueue: { get: async () => ({ taskId: 't', status: 'complete', completedAt: 'now' }) }, testServiceClient: {}, applyOperatorTestSnapshot: (s) => { s.benchmark.status = 'complete'; s.benchmark.result = {}; }, artifactDirForMission: () => '/tmp/a', mkdir: async () => {}, writeFile: async () => {}, path: { join: (...x) => x.join('/') } });
assert.equal((await service.project({ state })).changed, true);
assert.equal(state.benchmark.status, 'complete');
for (const status of ['complete', 'failed', 'cancelled']) {
  let collections = 0;
  const value = { benchmark: { status: 'running', testTaskId: 't' }, missions: [{ id: 'm', projectId: 'p' }], activeMissionId: 'm' };
  const projection = createBenchmarkProjectionService({
    operatorTestQueue: { get: async () => ({ taskId: 't', status }) }, testServiceClient: {},
    applyOperatorTestSnapshot: (next) => { next.benchmark.status = status; },
    collectExperience: async ({ state, mission }) => {
      collections++;
      assert.equal(mission.projectId, 'p');
      assert.equal(state.benchmark.status, status);
      throw Object.assign(new Error('Experience store unavailable'), { code: 'ROUND_EXPERIENCE_TIMEOUT', effectUnknown: true });
    },
  });
  assert.equal((await projection.project({ state: value })).changed, true);
  assert.equal(value.benchmark.status, status, 'experience failure cannot alter the test outcome');
  assert.equal(value.iterationStats.experienceCollection.error.code, 'ROUND_EXPERIENCE_TIMEOUT');
  assert.equal(value.iterationStats.experienceCollection.error.effectUnknown, true);
  assert.equal(collections, 1);
  await projection.project({ state: value });
  assert.equal(collections, 1, 'reading an already-terminal task does not blindly repeat an uncertain write');
}
// Focused preflight regression: order, shared identity, skipped, thrown, gates and absent ports.
const makeTerminalState = (status = 'running') => ({ benchmark: { status, testTaskId: 't' }, missions: [{ id: 'm', projectId: 'p' }], activeMissionId: 'm' });
const makePorts = (status, overrides = {}) => ({
  operatorTestQueue: { get: async () => ({ taskId: 't', status, completedAt: 'now' }) }, testServiceClient: {},
  applyOperatorTestSnapshot: (next) => { next.benchmark.status = status; },
  artifactDirForMission: () => '/tmp/a', mkdir: async () => {}, writeFile: async () => {}, path: { join: (...x) => x.join('/') },
  ...overrides,
});
for (const status of ['complete', 'failed', 'cancelled']) {
  const calls = [];
  const value = makeTerminalState();
  const projection = createBenchmarkProjectionService(makePorts(status, {
    preflightExperience: async ({ state, mission }) => { calls.push(['preflight', state, mission]); return { status: 'ready' }; },
    collectExperience: async ({ state, mission }) => { calls.push(['collect', state, mission]); },
  }));
  assert.equal((await projection.project({ state: value })).changed, true);
  assert.deepEqual(calls.map((call) => call[0]), ['preflight', 'collect'], `preflight awaits before collect for ${status}`);
  for (const [, hookState, hookMission] of calls) {
    assert.equal(hookState, value, 'both hooks receive the same state object');
    assert.equal(hookMission, value.missions[0], 'both hooks receive the same mission');
  }
  assert.equal((await projection.project({ state: value })).changed, false);
  assert.equal(calls.length, 2, `already-terminal ${status} starts neither hook again`);
}
for (const status of ['failed', 'cancelled']) {
  let collections = 0;
  const skippedState = makeTerminalState();
  const skipped = createBenchmarkProjectionService(makePorts(status, {
    preflightExperience: async () => ({ status: 'skipped', code: 'ROUND_EXPERIENCE_PREFLIGHT_SKIPPED' }),
    collectExperience: async () => { collections++; },
  }));
  await skipped.project({ state: skippedState });
  assert.equal(collections, 1, `skipped preflight still collects for ${status}`);
}
for (const status of ['complete', 'failed', 'cancelled']) {
  let collections = 0;
  const thrownState = makeTerminalState();
  const thrown = createBenchmarkProjectionService(makePorts(status, {
    preflightExperience: async () => { throw Object.assign(new Error('Environment drift'), { code: 'ROUND_EXPERIENCE_TIMEOUT', effectUnknown: true }); },
    collectExperience: async () => { collections++; },
  }));
  await thrown.project({ state: thrownState });
  assert.equal(collections, 0, `thrown preflight blocks collection for ${status}`);
  assert.equal(thrownState.benchmark.status, status, 'preflight failure cannot alter the test outcome');
  assert.deepEqual(thrownState.iterationStats.experienceCollection, {
    status: 'failed', error: { code: 'ROUND_EXPERIENCE_TIMEOUT', message: 'Environment drift', effectUnknown: true },
  });
}
{
  let collections = 0;
  const legacyState = makeTerminalState();
  const legacy = createBenchmarkProjectionService(makePorts('failed', { collectExperience: async () => { collections++; } }));
  await legacy.project({ state: legacyState });
  assert.equal(collections, 1, 'absent preflight port keeps legacy collection behavior');
}
{
  let preflights = 0;
  const noCollectState = makeTerminalState();
  const noCollect = createBenchmarkProjectionService(makePorts('failed', { preflightExperience: async () => { preflights++; return { status: 'ready' }; } }));
  await noCollect.project({ state: noCollectState });
  assert.equal(preflights, 0, 'without a collect port the preflight does not run');
}
for (const initial of ['idle', 'queued', 'complete', 'failed', 'cancelled']) {
  let preflights = 0;
  let collections = 0;
  const idleState = makeTerminalState(initial);
  const projection = createBenchmarkProjectionService(makePorts(initial, {
    preflightExperience: async () => { preflights++; return { status: 'ready' }; },
    collectExperience: async () => { collections++; },
  }));
  assert.equal((await projection.project({ state: idleState })).changed, false, `no projection for ${initial}`);
  assert.equal(preflights, 0, `no preflight for ${initial}`);
  assert.equal(collections, 0, `no collect for ${initial}`);
}
{
  const writes = [];
  const artifactState = { benchmark: { status: 'running', testTaskId: 't', candidate: { id: 'c' } }, missions: [{ id: 'm', projectId: 'p' }], activeMissionId: 'm' };
  const artifactProjection = createBenchmarkProjectionService({
    operatorTestQueue: { get: async () => ({ taskId: 't', status: 'complete', completedAt: 'now' }) }, testServiceClient: {},
    applyOperatorTestSnapshot: (next) => { next.benchmark.status = 'complete'; next.benchmark.result = { benchmark: [{ name: 'b' }], tracer: {}, profiler: {} }; },
    artifactDirForMission: () => '/tmp/art', mkdir: async () => {}, writeFile: async (target) => { writes.push(target); }, path: { join: (...x) => x.join('/') },
    preflightExperience: async () => { throw Object.assign(new Error('preflight down'), { code: 'ROUND_EXPERIENCE_TIMEOUT' }); },
    collectExperience: async () => { throw Object.assign(new Error('collect must not run'), { code: 'ROUND_EXPERIENCE_UNEXPECTED_COLLECT' }); },
  });
  await artifactProjection.project({ state: artifactState });
  assert.equal(artifactState.iterationStats.experienceCollection.error.code, 'ROUND_EXPERIENCE_TIMEOUT');
  assert.equal(artifactState.iterationStats.experienceCollection.error.effectUnknown, false);
  assert.deepEqual(writes, ['/tmp/art/benchmark.json', '/tmp/art/tracer.json', '/tmp/art/profiler.json', '/tmp/art/test-result.json'], 'successful test artifacts are still written after experience failure');
  assert.equal(artifactState.benchmark.artifacts.root, '/tmp/art');
}
{
  // Manually deferred preflight: collection must not start until the preflight settles.
  let enterPreflight;
  const preflightStarted = new Promise((resolve) => { enterPreflight = resolve; });
  let resolvePreflight;
  let collections = 0;
  const deferredState = makeTerminalState();
  const deferred = createBenchmarkProjectionService(makePorts('complete', {
    preflightExperience: () => { enterPreflight(); return new Promise((resolve) => { resolvePreflight = resolve; }); },
    collectExperience: async () => { collections++; },
  }));
  const pending = deferred.project({ state: deferredState });
  await preflightStarted;
  assert.equal(collections, 0, 'collection waits while the preflight is unresolved');
  resolvePreflight({ status: 'ready' });
  const settled = await pending;
  assert.equal(collections, 1, 'collection runs exactly once after the preflight resolves');
  assert.equal(deferredState.benchmark.status, 'complete');
  assert.equal(settled.changed, true);
}
{
  // Manually deferred rejecting preflight: blocks collection and preserves the failure fields.
  let enterReject;
  const rejectStarted = new Promise((resolve) => { enterReject = resolve; });
  let rejectPreflight;
  let collections = 0;
  const rejectState = makeTerminalState();
  const rejecting = createBenchmarkProjectionService(makePorts('failed', {
    preflightExperience: () => { enterReject(); return new Promise((resolve, reject) => { rejectPreflight = reject; }); },
    collectExperience: async () => { collections++; },
  }));
  const pending = rejecting.project({ state: rejectState });
  await rejectStarted;
  assert.equal(collections, 0, 'collection waits while the rejecting preflight is unresolved');
  rejectPreflight(Object.assign(new Error('Deferred preflight rejection'), { code: 'ROUND_EXPERIENCE_TIMEOUT', effectUnknown: true }));
  await pending;
  assert.equal(collections, 0, 'a delayed rejecting preflight blocks collection');
  assert.equal(rejectState.benchmark.status, 'failed', 'preflight rejection cannot alter the test outcome');
  assert.deepEqual(rejectState.iterationStats.experienceCollection, {
    status: 'failed', error: { code: 'ROUND_EXPERIENCE_TIMEOUT', message: 'Deferred preflight rejection', effectUnknown: true },
  });
}
{
  // running -> running: the snapshot never becomes terminal, so neither hook runs.
  let preflights = 0;
  let collections = 0;
  const runningState = makeTerminalState();
  const runningProjection = createBenchmarkProjectionService(makePorts('running', {
    preflightExperience: async () => { preflights++; return { status: 'ready' }; },
    collectExperience: async () => { collections++; },
  }));
  assert.equal((await runningProjection.project({ state: runningState })).changed, false, 'running snapshot produces no projection');
  assert.equal(preflights, 0, 'running snapshot runs no preflight');
  assert.equal(collections, 0, 'running snapshot runs no collect');
  assert.equal(runningState.benchmark.status, 'running');
}
console.log('[benchmark-projection-service] queue projection, terminal preflight ordering and visible experience failures passed');

// Read-only terminal projection must not start the device preflight. The later
// guarded effect resumes collection once from the persisted owner receipt.
for (const status of ['complete', 'failed', 'cancelled']) {
  const calls = [], observed = makeTerminalState();
  const projection = createBenchmarkProjectionService(makePorts(status, {
    preflightExperience: async ({ state }) => { calls.push('probe'); assert.equal(state.benchmark.status, status); },
    collectExperience: async () => { calls.push('collect'); },
  }));
  assert.equal((await projection.project({ state: observed, allowCollection: false })).changed, true);
  assert.equal(observed.benchmark.status, status);
  assert.equal(observed.benchmark.experienceCollectionPending, true);
  assert.deepEqual(calls, []);
  const disk = JSON.parse(JSON.stringify(observed));
  assert.equal((await projection.project({ state: disk, allowCollection: false })).changed, false);
  assert.deepEqual(calls, [], 'busy/unknown resources keep collection dormant across reload');
  assert.equal((await projection.project({ state: disk })).changed, true);
  assert.equal(disk.benchmark.experienceCollectionPending, false);
  assert.deepEqual(calls, ['probe', 'collect']);
  await projection.project({ state: disk });
  assert.deepEqual(calls, ['probe', 'collect'], 'an acknowledged collection is not repeated');
}
console.log('[benchmark-projection-service] deferred terminal observations, reload and guarded once-only collection passed');
