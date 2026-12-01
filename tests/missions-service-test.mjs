import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createMissionsService } from '../client-runtime/application/missions-service.mjs';
import { createMissionRoutes } from '../client-runtime/server/mission-routes.mjs';
import { createJsonResponder, readJson } from '../client-runtime/server/http.mjs';
import { createMissionProjectState } from '../client-runtime/mission-project-state.mjs';

const state = {
  activeMissionId: 'MIS_1',
  missions: [{ id: 'MIS_1', goal: 'existing' }],
};
let persisted = null;
let workspaceCall = null;
const missions = createMissionsService({
  loadState: async () => structuredClone(state),
  persistState: async (next) => { persisted = structuredClone(next); return next; },
  ensureMissionWorkspace: async (...args) => { workspaceCall = args; },
  validateMissionBudgetInput: (input) => ({ ok: input.missionBudgetMs == null || input.missionBudgetMs === 0 || input.missionBudgetMs > 0 }),
  missionState: {
    createMission(current, input) {
      const mission = { id: 'MIS_2', ...input };
      current.missions.unshift(mission);
      current.activeMissionId = mission.id;
      return current;
    },
  },
});

assert.deepEqual(await missions.list(), { missions: state.missions, activeMissionId: 'MIS_1' });
await assert.rejects(missions.create({ title: 'Missing goal' }), (error) => error.code === 'MISSION_GOAL_REQUIRED' && error.status === 400);
await assert.rejects(missions.create({ goal: 'bad budget', missionBudgetMs: -1 }), (error) => error.code === 'INVALID_MISSION_BUDGET');
const created = await missions.create({ goal: 'optimize kernel', repository: 'repo', missionBudgetMs: 1000 });
assert.equal(created.state.activeMissionId, 'MIS_2');
assert.equal(persisted.activeMissionId, 'MIS_2');
assert.deepEqual(workspaceCall, ['MIS_2', 'repo', { projectRoot: undefined, sourceRoot: undefined }]);

const responseRecorder = () => ({
  status: null, headers: null, body: '',
  writeHead(status, headers) { this.status = status; this.headers = headers; },
  end(chunk = '') { this.body += String(chunk); this.writableEnded = true; },
});
const request = (method, body = '') => Object.assign(Readable.from(body ? [Buffer.from(body)] : []), { method });
const calls = [];
const routes = createMissionRoutes({
  json: createJsonResponder({ pid: 1, port: 2 }),
  readJson,
  missions: {
    async list() { calls.push(['list']); return { missions: [] }; },
    async create(input) { calls.push(['create', input]); return { state: {} }; },
  },
});
assert.equal(await routes({ request: request('GET'), response: responseRecorder(), url: new URL('http://local/api/missions') }), true);
const createResponse = responseRecorder();
assert.equal(await routes({ request: request('POST', '{"goal":"route goal"}'), response: createResponse, url: new URL('http://local/api/missions') }), true);
assert.equal(createResponse.status, 201);
assert.deepEqual(calls, [['list'], ['create', { goal: 'route goal' }]]);
assert.equal(await routes({ request: request('GET'), response: responseRecorder(), url: new URL('http://local/api/missions/MIS_1') }), false);

// Real route -> service -> domain; only filesystem/storage ports are in-memory.
const draftCalls = [];
const domain = createMissionProjectState({ rootDir: '', workspaceDir: '', workspaceDirForMission: (id) => `memory/${id}`, missionSourceDirFor: (id) => `memory/${id}/sources` });
const drafts = createMissionsService({
  loadState: async () => ({ missions: [], projects: [], activeMissionId: null }),
  persistState: async (next) => {
    assert.equal(next.missionPaused, true);
    assert.equal(next.missions[0].missionPaused, true);
    assert.equal(next.agent.runId, null);
    assert.equal(next.benchmark.testTaskId, undefined);
    draftCalls.push('persist-paused');
    return next;
  },
  ensureMissionWorkspace: async () => { draftCalls.push('workspace'); },
  validateMissionBudgetInput: () => ({ ok: true }),
  missionState: { createMission(current, input) { draftCalls.push('domain'); return domain.createMission(current, input); } },
});
for (const invalid of ['true', 'false', 1, 0, null, {}, []]) {
  await assert.rejects(drafts.create({ goal: 'Save a draft', missionPaused: invalid }),
    (error) => error.code === 'INVALID_MISSION_PAUSED' && error.status === 400);
  assert.deepEqual(draftCalls, [], 'invalid pause intent cannot mutate domain/workspace/storage');
}
const draftRoutes = createMissionRoutes({ json: createJsonResponder({ pid: 1, port: 2 }), readJson, missions: drafts });
const draftResponse = responseRecorder();
await draftRoutes({
  request: request('POST', JSON.stringify({ goal: 'Save a draft', repository: 'memory-repo', missionPaused: true, start: false })),
  response: draftResponse, url: new URL('http://local/api/missions'),
});
assert.equal(draftResponse.status, 201);
const saved = JSON.parse(draftResponse.body).state;
assert.equal(saved.missionPaused, true);
assert.equal(saved.missions[0].missionPaused, true);
assert.equal(saved.baseline.status, 'missing');
assert.equal(saved.missionBudgetStartedAt, null);
assert.equal(saved.iterationStats.roundBudget, null);
assert.deepEqual(draftCalls, ['domain', 'workspace', 'persist-paused']);

// Incomplete preparation is persisted separately and never invokes the domain
// or workspace. Promotion consumes the exact revision only after success.
let configurationState = { missions: [{ id: 'active' }], activeMissionId: 'active', activeProjectId: 'project', agent: { runId: 'busy' } };
let workspaceFails = false;
let workspaceCount = 0;
const configurations = createMissionsService({
  loadState: async () => configurationState,
  persistState: async (next) => { configurationState = structuredClone(next); return next; },
  ensureMissionWorkspace: async () => { workspaceCount++; if (workspaceFails) throw new Error('workspace failed'); },
  validateMissionBudgetInput: () => ({ ok: true }),
  missionState: { createMission(current, input) { current.missions.unshift({ id: 'promoted', ...input }); current.activeMissionId = 'promoted'; return current; } },
});
const partial = { mode: 'generic', inputMode: 'form', sourceMode: 'managed', operator: 'matmul', goal: 'lower latency', language: '', target: '' };
const preparation = await configurations.saveDraft({ form: partial });
assert.equal(workspaceCount, 0);
assert.equal(preparation.state.activeMissionId, 'active');
assert.equal(preparation.state.activeProjectId, 'project');
assert.equal(preparation.state.agent.runId, 'busy');
assert.equal(preparation.state.missions.length, 1);
assert.deepEqual((await configurations.getDraft(preparation.draft.id)).draft.form, partial);
const revision2 = await configurations.saveDraft({ id: preparation.draft.id, revision: 1, form: { ...partial, language: 'triton' } });
assert.equal(revision2.draft.revision, 2);
for (const revision of [undefined, 1]) {
  await assert.rejects(configurations.saveDraft({ id: preparation.draft.id, revision, form: partial }), { code: 'MISSION_DRAFT_CONFLICT' });
  await assert.rejects(configurations.create({ goal: partial.goal, draftId: preparation.draft.id, draftRevision: revision }), { code: 'MISSION_DRAFT_CONFLICT' });
}
workspaceFails = true;
await assert.rejects(configurations.create({ goal: partial.goal, draftId: preparation.draft.id, draftRevision: 2 }), /workspace failed/);
assert.equal(configurationState.activeMissionId, 'active');
assert.equal((await configurations.getDraft(preparation.draft.id)).draft.revision, 2);
workspaceFails = false;
await configurations.create({ goal: partial.goal, draftId: preparation.draft.id, draftRevision: 2 });
assert.equal(configurationState.missionDrafts.length, 0);
assert.equal(configurationState.activeMissionId, 'promoted');
await assert.rejects(configurations.getDraft(preparation.draft.id), { code: 'MISSION_DRAFT_NOT_FOUND' });
await assert.rejects(configurations.saveDraft({ form: { ...partial, goal: '' } }), { code: 'MISSION_DRAFT_INVALID' });

console.log('[missions-service] Mission list/create contracts, validation, workspace initialization, and route mapping passed');
