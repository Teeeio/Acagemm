import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rename, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createIterationTraceStore, createTraceStateWriter } from '../client-runtime/iteration-trace-store.mjs';
import { appendRuntimeEvent, addAuditEvent } from '../client-runtime/runtime-events.mjs';
import { createIterationTraceService } from '../client-runtime/application/iteration-trace-service.mjs';
import { createIterationTraceRoutes } from '../client-runtime/server/iteration-trace-routes.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'operator-traces-'));
Object.assign(process.env, { OPERATOR_DATA_DIR: path.join(root, 'data'), OPERATOR_RUNTIME_DIR: path.join(root, 'runtime'), OPERATOR_RUNTIME_MODE: 'unavailable' });
const { createProductState, createMission, createProject, saveState, readState, resetMissionRunState, selectMission, iterationTraceStore: store } = await import('../client-runtime/state-store.mjs');
const snapshotPath = path.join(root, 'data', 'mock-db.json');
const directory = path.join(root, 'data', 'iteration-traces');
const all = async (trace, options, reader = store) => {
  const records = [];
  let cursor = options.cursor || null;
  do {
    const page = await reader.query(trace, { limit: 73, ...options, cursor });
    records.push(...page.records);
    cursor = page.nextCursor;
  } while (cursor);
  return records;
};
try {
  let state = createProductState();
  createMission(state, { goal: 'trace fixture', repository: 'trace-fixture', hardware: ['nvidia-gpu'] });
  const missionId = state.activeMissionId;
  state.runtimeEvents = [];
  state.auditEvents = [];
  delete state.tracePending;
  for (let i = 0; i < 530; i++) appendRuntimeEvent(state, 'trace.fixture', { index: i });
  for (let i = 0; i < 35; i++) addAuditEvent(state, 'audit', String(i));
  assert.equal(state.runtimeEvents.length, 500);
  assert.equal(state.auditEvents.length, 30);
  for (let i = 0; i < 25; i++) {
    state.agent = { ...state.agent, runId: `run-${i}`, roundId: `round-${i}`, status: 'completed',
      startedAt: '2026-10-04T12:00:00.000Z', generationCompletedAt: '2026-10-04T12:00:01.000Z',
      generationOrigin: { experiment: { id: 'exp-history' }, parent: { candidateId: `parent-${i}` }, conditionsDigest: `conditions-${i}` } };
    state.benchmark = { runId: `test-${i}`, status: 'complete', evidenceDecision: { fixture: i } };
    state.candidateEvaluations = [{ id: `c-${i}`, sourceRunId: `run-${i}`, patchDigest: `patch-${i}` }];
    state.decisionReview = { status: 'resolved', resolution: { outcome: 'retain', fixture: i } };
    resetMissionRunState(state, 'trace fixture');
  }
  assert.equal(state.runHistory.length, 20);
  state = await saveState(state);
  assert.equal(Object.hasOwn(state, 'tracePending'), false);
  const restartedStore = createIterationTraceStore({ directory });
  const restartedState = await readState();
  const events = await all(restartedState.iterationTrace, { missionId, kind: 'runtime-event' }, restartedStore);
  assert.equal(events.length, 530, 'display truncation cannot discard events before the first save');
  assert.equal(events.filter((item) => item.data.payload.index === 0).length, 1);
  assert.equal((await all(state.iterationTrace, { missionId, kind: 'audit-event' })).length, 35);
  assert.equal((await all(state.iterationTrace, { missionId, kind: 'round' })).length, 25, 'archive outbox survives multiple resets before save');
  const oldest = (await all(restartedState.iterationTrace, { missionId, kind: 'round' }, restartedStore)).find(item => item.id === 'run-0');
  assert.equal(oldest.experimentId, 'exp-history');
  assert.equal(oldest.data.generationOrigin.parent.candidateId, 'parent-0');
  assert.equal(oldest.data.stageTimings.generation.durationMs, 1000);
  for (const kind of ['agent-run', 'candidate', 'test', 'decision']) {
    assert.equal((await all(restartedState.iterationTrace, { missionId, kind }, restartedStore)).length, 25, `${kind} survives transition before first commit`);
  }
  assert.deepEqual((await all(restartedState.iterationTrace, { missionId, kind: 'test' }, restartedStore)).find(item => item.id === 'test-0').data.evidenceDecision, { fixture: 0 });

  // Existing legacy normalization fills the semantic implementation on the
  // second save. That is a real observed change, not a trace duplicate.
  state = await saveState(state);
  const firstHead = state.iterationTrace.head;
  state = await saveState(state);
  assert.equal(state.iterationTrace.head, firstHead, 'unchanged facts do not create trace revisions');
  const pageOne = await store.query(state.iterationTrace, { missionId, kind: 'runtime-event', limit: 200 });
  appendRuntimeEvent(state, 'trace.fixture', { index: 530 });
  state = await saveState(state);
  const pinnedRest = await all(state.iterationTrace, { missionId, kind: 'runtime-event', cursor: pageOne.nextCursor });
  assert.equal(pinnedRest.length, 330, 'pagination remains pinned across concurrent commits');
  assert.equal(new Set([...pageOne.records, ...pinnedRest].map((record) => record.key)).size, 530);
  const pinnedPage = await store.query(state.iterationTrace, { missionId, kind: 'runtime-event', limit: 200, cursor: pageOne.nextCursor });
  assert.equal(pinnedPage.records[0].data.payload.index, 329);
  assert.ok(pinnedPage.records.every((record) => record.data.payload.index < 530));

  state.runHistory[0].stage = 'trace-updated';
  state = await saveState(state);
  const rounds = await all(state.iterationTrace, { missionId, kind: 'round' });
  assert.equal(rounds.length, 25, 'updated rounds count once in latest view');
  assert.equal(rounds.find((record) => record.id === 'run-24').data.stage, 'trace-updated');
  const revisions = await all(state.iterationTrace, { missionId, kind: 'round', view: 'revisions' });
  assert.equal(revisions.filter((record) => record.id === 'run-24').length, 2);

  const other = structuredClone(state.missions.find((mission) => mission.id === missionId));
  const otherProject = createProject(state, { repository: path.join(root, 'other-repository') });
  Object.assign(other, { id: 'other-mission', projectId: otherProject.id, repository: otherProject.repository, runtimeEvents: [], auditEvents: [], runHistory: [], agent: { status: 'idle' } });
  state.missions.push(other);
  selectMission(state, other.id);
  appendRuntimeEvent(state, 'other-project-event');
  selectMission(state, missionId);
  state = await saveState(state);
  const scoped = await all(state.iterationTrace, { missionId: other.id, kind: 'runtime-event' });
  assert.equal(scoped.length, 1, 'outbox retains inactive Mission events across selection');
  assert.equal(scoped[0].projectId, otherProject.id);
  assert.equal((await all(state.iterationTrace, { missionId, kind: 'runtime-event' })).length, 531);

  const before = await readFile(snapshotPath, 'utf8');
  const filesBefore = await readdir(directory);
  const queries = createIterationTraceService({ readState, traceStore: store });
  assert.equal((await queries.query(missionId, { kind: 'round' })).records.length, 25);
  await assert.rejects(queries.query('missing'), (error) => error.code === 'MISSION_NOT_FOUND');
  for (const options of [{ limit: 0 }, { limit: 201 }, { limit: NaN }, { kind: '../escape' }, { cursor: 'bad' }, { view: 'scored' }]) {
    await assert.rejects(queries.query(missionId, options), (error) => error.code === 'TRACE_QUERY_INVALID');
  }
  await assert.rejects(store.query(state.iterationTrace, { missionId: 'foreign', kind: 'runtime-event', cursor: pageOne.nextCursor }), (error) => error.code === 'TRACE_QUERY_INVALID');
  assert.equal((await store.query(state.iterationTrace, { missionId: 'foreign' })).records.length, 0);
  assert.deepEqual(await store.query(undefined, { missionId }), { missionId, records: [], nextCursor: null, coverage: { status: 'not_started', priorHistory: 'unknown' } });
  assert.deepEqual(await readdir(directory), filesBefore, 'queries never repair/create files');
  assert.equal(await readFile(snapshotPath, 'utf8'), before, 'queries do not save state');

  const badStore = createIterationTraceStore({ directory, filesystem: {
    mkdir, readFile, rename, writeFile: async () => { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }); },
  } });
  appendRuntimeEvent(state, 'not-committed', { index: 999 });
  let writes = 0;
  const writer = createTraceStateWriter({ traceStore: badStore, writeSnapshot: async () => { writes++; } });
  await assert.rejects(writer(state), (error) => error.code === 'TRACE_WRITE_FAILED');
  assert.equal(writes, 0, 'trace failure prevents snapshot commit');
  assert.equal(await readFile(snapshotPath, 'utf8'), before);
  assert.ok(state.tracePending.length, 'failure preserves pending facts for retry');
  let prepared;
  const interrupted = createTraceStateWriter({ traceStore: { prepare: async (input) => { prepared = await store.prepare(input); return prepared; } }, writeSnapshot: async () => { throw new Error('snapshot rename failed'); } });
  await assert.rejects(interrupted(state), /snapshot rename failed/);
  assert.equal(await readFile(snapshotPath, 'utf8'), before);
  const committed = JSON.parse(before);
  assert.equal((await all(committed.iterationTrace, { missionId, kind: 'runtime-event' })).length, 531, 'orphan preparation never becomes committed evidence');
  const orphanCursor = Buffer.from(JSON.stringify({ head: prepared.iterationTrace.head, offset: 0, missionId, kind: 'runtime-event', view: 'latest' })).toString('base64url');
  await assert.rejects(store.query(committed.iterationTrace, { missionId, kind: 'runtime-event', cursor: orphanCursor }), (error) => error.code === 'TRACE_QUERY_INVALID');
  state = await saveState(state);
  assert.equal((await all(state.iterationTrace, { missionId, kind: 'runtime-event' })).length, 532, 'retry commits a fact exactly once');

  // Verify a real transport adapter delegates its decoded scope and query only.
  let responseBody;
  const route = createIterationTraceRoutes({ json: (_res, status, body) => { assert.equal(status, 200); responseBody = body; }, traces: queries });
  assert.equal(await route({ request: { method: 'GET' }, response: {}, url: new URL(`http://local/api/missions/${missionId}/traces?kind=round&limit=2`) }), true);
  assert.equal(responseBody.records.length, 2);
  assert.equal(await route({ request: { method: 'POST' }, response: {}, url: new URL(`http://local/api/missions/${missionId}/traces`) }), false);

  const headPath = path.join(directory, `${state.iterationTrace.head}.json`);
  const validBytes = await readFile(headPath, 'utf8');
  await writeFile(headPath, validBytes.replace('not-committed', 'forged-outcome'));
  await assert.rejects(queries.query(missionId), (error) => error.code === 'TRACE_CORRUPT');
  await assert.rejects(saveState(state), (error) => error.code === 'TRACE_CORRUPT');
  assert.notEqual(await readFile(headPath, 'utf8'), validBytes, 'queries never repair corrupt facts');
  await writeFile(headPath, validBytes);
  const legacy = await queries.query(missionId);
  assert.equal(legacy.coverage.priorHistory, 'available-snapshot-only');
  console.log('[iteration-trace] real snapshot/restart, 530 events, 35 audits, 25 rounds, dedup/revisions, pinned pages, write/commit failures and corruption passed');
} finally {
  // root is a mkdtemp-created directory under the OS temporary directory.
  assert.equal(path.dirname(root), os.tmpdir());
  await rm(root, { recursive: true, force: true });
}
