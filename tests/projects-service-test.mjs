import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import path from 'node:path';
import { createProjectsService } from '../client-runtime/application/projects-service.mjs';
import { createWorkflowCommandPolicy } from '../client-runtime/application/workflow-command-policy.mjs';
import { normalizeMissionBudgetMs } from '../client-runtime/mission-state-shapes.mjs';
import { createJsonResponder, readJson } from '../client-runtime/server/http.mjs';
import { createProjectRoutes } from '../client-runtime/server/project-routes.mjs';

const root = path.resolve('runtime', 'projects-service-contract');
const baseState = {
  activeProjectId: 'PRJ_1',
  activeMissionId: 'MIS_1',
  projects: [{
    id: 'PRJ_1',
    name: 'Kernel',
    root,
    repository: path.join(root, 'repository'),
    sourceRoot: path.join(root, 'sources'),
    runtimeRoot: path.join(root, '.operator-studio'),
    layout: 'three-layer',
    status: 'active',
  }],
  missions: [
    { id: 'MIS_1', projectId: 'PRJ_1', repository: path.join(root, 'repository'), projectRoot: root, status: 'running' },
    { id: 'MIS_2', projectId: 'PRJ_1', repository: path.join(root, 'repository'), projectRoot: root, status: 'ready' },
  ],
};

let persisted = null;
const started = performance.now();
const layoutCalls = [];
const workspacePathCalls = [];
const gitCalls = [];
const importCalls = [];
let importRollbacks = 0;
const workspace = {
  async inspect(repository) { return { ready: true, gitRoot: repository, baselineEmpty: false }; },
  async inspectSources(sourceRoot) { return { ready: true, sources: [{ path: sourceRoot }] }; },
  async git(args, cwd) { gitCalls.push({ args, cwd }); },
  async bootstrapRepository() { throw new Error('not expected'); },
  async importSourceRepository(input) {
    importCalls.push(input);
    return {
      root: input.root, repository: path.join(input.root, 'repository'), sourceRoot: path.join(input.root, 'sources'),
      runtimeRoot: path.join(input.root, '.operator-studio'),
      sourceImport: { repository: input.sourceRepository, head: 'real-port-head', snapshotDigest: 'real-port-digest' },
      async rollback() { importRollbacks += 1; },
    };
  },
};
const filesystem = {
  async directoryExists() { return true; },
  async mkdir() {},
  async readFile() { return JSON.stringify({ schemaVersion: 1, sources: [{ id: 'SRC_1' }] }); },
};
const projectState = {
  createProject(state, input) {
    const project = { id: 'PRJ_2', name: input.name, ...input };
    state.projects.push(project);
    return project;
  },
  selectProject(state, projectId) {
    state.activeProjectId = projectId;
    return { project: state.projects.find((item) => item.id === projectId), selectedMission: state.missions[0] };
  },
  updateProject(state, projectId, input) {
    return Object.assign(state.projects.find((item) => item.id === projectId), input);
  },
  deleteProject(state, projectId) {
    const project = state.projects.find((item) => item.id === projectId);
    state.projects = state.projects.filter((item) => item.id !== projectId);
    return project;
  },
};
const projects = createProjectsService({
  loadState: async () => structuredClone(baseState),
  persistState: async (state) => { persisted = structuredClone(state); return state; },
  ensureProjectLayout: async (input) => {
    layoutCalls.push(input);
    return { runtimeRoot: path.join(input.root, '.operator-studio') };
  },
  workspaceDirForMission: (...args) => {
    workspacePathCalls.push(args);
    return path.join(root, '.operator-studio', 'injected', args[0]);
  },
  workspace,
  filesystem,
  projectState,
});

const listed = await projects.list();
assert.equal(listed.activeProjectId, 'PRJ_1');
assert.equal(listed.projects[0].missionCount, 2);
assert.equal(listed.projects[0].runningMissionCount, 1);

await assert.rejects(
  projects.create({ root: 'relative/project' }),
  (error) => error.status === 400 && error.code === 'PROJECT_ROOT_NOT_ABSOLUTE',
);
const created = await projects.create({ root, name: 'New Project' });
assert.equal(created.project.id, 'PRJ_2');
assert.equal(created.project.layout, 'three-layer');
assert.equal(layoutCalls.length, 2);
assert.equal(gitCalls.length, 0);
assert.equal(persisted.projects.some((project) => project.id === 'PRJ_2'), true);

const importedRoot = path.resolve('runtime', 'imported-project');
const importInput = { root: importedRoot, sourceRepository: path.resolve('source-repository'), name: 'Imported' };
const imported = await projects.importSource(importInput);
assert.deepEqual(importCalls.at(-1), { root: importedRoot, sourceRepository: importInput.sourceRepository, registeredRoots: [root] });
assert.equal(imported.project.sourceImport.snapshotDigest, 'real-port-digest');
assert.equal(imported.project.repository, path.join(importedRoot, 'repository'));
assert.equal(persisted.projects.at(-1).sourceImport.repository, importInput.sourceRepository);
assert.equal(baseState.projects.length, 1, 'Import must not mutate the loaded state object');
assert.equal(importRollbacks, 0);
await assert.rejects(projects.importSource({ ...importInput, name: {} }), { code: 'PROJECT_IMPORT_INPUT_INVALID' });
const failingImport = createProjectsService({
  loadState: async () => baseState,
  persistState: async () => { throw new Error('atomic persistence failed'); },
  ensureProjectLayout: async () => ({}), workspaceDirForMission: () => '', workspace, filesystem, projectState,
});
await assert.rejects(failingImport.importSource(importInput), /atomic persistence failed/);
assert.equal(importRollbacks, 1);
assert.equal(baseState.projects.length, 1);

// Use the production guard: a no-op injection previously concealed that import
// inherited the active Mission's pause/budget admission and mutated its clock.
const { guardMutation: realGuardMutation } = createWorkflowCommandPolicy({
  normalizeMissionBudgetMs, now: () => new Date('2026-09-27T12:00:00.000Z'),
});
const importHarness = (overrides = {}) => {
  const state = {
    ...structuredClone(baseState), missionPaused: true,
    missionBudgetMs: 180_000, missionBudgetStartedAt: null,
    iterationStats: { loopStatus: 'paused', performanceRounds: 2 },
    agent: { status: 'idle', runId: null },
    ...structuredClone(overrides),
  };
  Object.assign(state.missions[0], {
    status: 'ready', missionPaused: state.missionPaused,
    missionBudgetMs: state.missionBudgetMs, missionBudgetStartedAt: state.missionBudgetStartedAt,
    iterationStats: structuredClone(state.iterationStats), agent: structuredClone(state.agent),
  });
  const before = structuredClone(state);
  const effects = [];
  let saved = null;
  const service = createProjectsService({
    loadState: async () => state,
    persistState: async (next) => { effects.push('persist'); saved = structuredClone(next); return next; },
    ensureProjectLayout: async () => { effects.push('layout'); return {}; },
    workspaceDirForMission: () => '', filesystem: {}, projectState, guardMutation: realGuardMutation,
    workspace: {
      async importSourceRepository(input) {
        effects.push('import');
        if (input.sourceRepository === path.resolve('not-a-git-repository')) {
          throw Object.assign(new Error('请选择普通 Git 仓库。'), { code: 'PROJECT_SOURCE_NOT_GIT', status: 400 });
        }
        return {
          root: input.root, repository: path.join(input.root, 'repository'),
          sourceRoot: path.join(input.root, 'sources'), runtimeRoot: path.join(input.root, '.operator-studio'),
          sourceImport: { repository: input.sourceRepository, snapshotDigest: 'verified-source' },
          async rollback() { effects.push('rollback'); },
        };
      },
    },
  });
  return { state, before, effects, service, saved: () => saved };
};
const pausedGuardProbe = importHarness();
assert.throws(() => realGuardMutation(structuredClone(pausedGuardProbe.state)), { status: 409, message: 'Mission 已暂停，请先恢复任务。' });
for (const missionPaused of [true, false]) {
  for (const missionBudgetStartedAt of [null, '2026-09-26T00:00:00.000Z']) {
    const harness = importHarness({ missionPaused, missionBudgetStartedAt });
    const result = await harness.service.importSource(importInput);
    assert.equal(result.project.sourceImport.snapshotDigest, 'verified-source');
    assert.deepEqual(harness.effects, ['import', 'layout', 'persist']);
    assert.deepEqual(harness.state, harness.before, 'Import must not mutate the loaded Mission');
    const saved = harness.saved();
    assert.equal(saved.projects.length, harness.before.projects.length + 1);
    assert.deepEqual({ ...saved, projects: harness.before.projects }, harness.before,
      'Import must not resume/stop a Mission, start/reset its budget, or change its iteration state');

    const invalid = importHarness({ missionPaused, missionBudgetStartedAt });
    await assert.rejects(invalid.service.importSource({ ...importInput, sourceRepository: path.resolve('not-a-git-repository') }),
      { code: 'PROJECT_SOURCE_NOT_GIT', status: 400 });
    assert.deepEqual(invalid.effects, ['import']);
    assert.equal(invalid.saved(), null);
    assert.deepEqual(invalid.state, invalid.before);
  }
}
for (const resourceState of [
  { workflowRecovery: { resourceRelease: { confirmed: false, status: 'unconfirmed', resources: [] } } },
  { agent: { runId: 'pending-agent', status: 'cancel_requested', resourceRelease: { confirmed: false, status: 'pending' } } },
  { agent: { runId: 'quarantined-agent', status: 'failed', resourceRelease: { confirmed: false, status: 'quarantined', quarantined: true } } },
  { benchmark: { testTaskId: 'blocked-test', status: 'failed', resourceRelease: { confirmed: false, status: 'blocked', blocked: true } } },
]) {
  const harness = importHarness(resourceState);
  await assert.rejects(harness.service.importSource(importInput), { code: 'MISSION_RESOURCE_RELEASE_PENDING', status: 409 });
  assert.deepEqual(harness.effects, [], 'Resource barrier must reject before any Workspace/filesystem port or persistence');
  assert.equal(harness.saved(), null);
  assert.deepEqual(harness.state, harness.before);
}
for (const command of ['bootstrap', 'reinitialize']) {
  const harness = importHarness();
  await assert.rejects(harness.service[command]('PRJ_1'), { status: 409, message: 'Mission 已暂停，请先恢复任务。' });
  assert.deepEqual(harness.effects, [], `${command} must retain its existing workflow guard`);
  assert.deepEqual(harness.state, harness.before);
}

const sourceView = await projects.sources('PRJ_1');
assert.equal(sourceView.layout, 'three-layer');
assert.deepEqual(sourceView.registry.sources, [{ id: 'SRC_1' }]);
assert.equal(sourceView.layers.activeSnapshot, path.join(root, '.operator-studio', 'injected', 'MIS_1'));
assert.deepEqual(workspacePathCalls, [['MIS_1', path.join(root, 'repository'), root]]);
await assert.rejects(projects.sources('missing'), (error) => error.code === 'PROJECT_NOT_FOUND');

assert.equal((await projects.select('PRJ_1')).selectedMissionId, 'MIS_1');
assert.equal((await projects.update('PRJ_1', { name: 'Updated' })).project.name, 'Updated');
assert.equal((await projects.remove('PRJ_1')).project.id, 'PRJ_1');

const responseRecorder = () => ({
  headers: null,
  status: null,
  body: '',
  writeHead(status, headers) { this.status = status; this.headers = headers; },
  end(chunk = '') { this.body += String(chunk); this.writableEnded = true; },
});
const request = (method, body = '') => Object.assign(Readable.from(body ? [Buffer.from(body)] : []), { method });
const json = createJsonResponder({ pid: 1, port: 2 });
const routeCalls = [];
const routes = createProjectRoutes({
  json,
  readJson,
  projects: {
    async list() { routeCalls.push(['list']); return { projects: [], activeProjectId: null }; },
    async create(input) { routeCalls.push(['create', input]); return { state: {}, project: input }; },
    async importSource(input) { routeCalls.push(['importSource', input]); return { state: {}, project: input }; },
    async sources(id) { routeCalls.push(['sources', id]); return { projectId: id }; },
    async select(id) { routeCalls.push(['select', id]); return { project: { id } }; },
    async update(id, input) { routeCalls.push(['update', id, input]); return { project: { id, ...input } }; },
    async remove(id) { routeCalls.push(['remove', id]); return { project: { id } }; },
    async bootstrap(id, input) { routeCalls.push(['bootstrap', id, input]); return { project: { id }, bootstrap: input }; },
    async reinitialize(id) { routeCalls.push(['reinitialize', id]); return { project: { id } }; },
  },
});

const createResponse = responseRecorder();
assert.equal(await routes({
  request: request('POST', '{"name":"Route Project"}'),
  response: createResponse,
  url: new URL('http://local/api/projects'),
}), true);
assert.equal(createResponse.status, 201);
assert.deepEqual(routeCalls.at(-1), ['create', { name: 'Route Project' }]);

const importResponse = responseRecorder();
assert.equal(await routes({ request: request('POST', JSON.stringify(importInput)), response: importResponse,
  url: new URL('http://local/api/projects/import') }), true);
assert.equal(importResponse.status, 201);
assert.deepEqual(routeCalls.at(-1), ['importSource', importInput]);

const selectResponse = responseRecorder();
await routes({
  request: request('POST', '{}'),
  response: selectResponse,
  url: new URL('http://local/api/projects/PRJ%20A/select'),
});
assert.deepEqual(routeCalls.at(-1), ['select', 'PRJ A']);
assert.equal(await routes({
  request: request('POST', '{}'),
  response: responseRecorder(),
  url: new URL('http://local/api/projects/PRJ_1/bootstrap'),
}), true);
assert.deepEqual(routeCalls.at(-1), ['bootstrap', 'PRJ_1', {}]);
assert.equal(await routes({
  request: request('POST', '{}'),
  response: responseRecorder(),
  url: new URL('http://local/api/projects/PRJ_1/reinitialize'),
}), true);
assert.deepEqual(routeCalls.at(-1), ['reinitialize', 'PRJ_1']);

console.log(`[projects-service] PASS use cases, paused/budget-independent import, resource barriers, rollback and route mapping (${(performance.now() - started).toFixed(0)} ms)`);
