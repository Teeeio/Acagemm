import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { agentSettingsDisabledReason, agentSettingsFromEnvironment, applyAgentSettingsEnvironment, normalizeAgentSettings } from '../client-runtime/agent-settings.mjs';
import { createAgentSettingsStore, resolveAgentSettingsLaunch } from '../client-runtime/agent-settings-store.mjs';
import { createAgentSettingsService } from '../client-runtime/application/agent-settings-service.mjs';
import { createAgentSettingsRoutes } from '../client-runtime/server/agent-settings-routes.mjs';

const initial = Object.freeze({ mode: 'claude-code', claudeModel: '', codexModel: '', codexReasoningEffort: '' });
const selected = Object.freeze({ mode: 'codex-cli', claudeModel: 'claude-example', codexModel: 'codex-example', codexReasoningEffort: 'high' });
const fixture = async run => {
  const parent = path.resolve(tmpdir());
  const directory = await mkdtemp(path.join(parent, 'operator-agent-settings-'));
  try { await run({ directory, file: path.join(directory, 'settings.json') }); }
  finally {
    assert.equal(path.dirname(path.resolve(directory)), parent);
    assert.ok(path.basename(directory).startsWith('operator-agent-settings-'));
    await rm(directory, { recursive: true, force: true });
  }
};
const expectCode = (code, status) => error => {
  assert.equal(error.code, code);
  if (status !== undefined) assert.equal(error.status, status);
  return true;
};

test('closed settings contract rejects unknown fields and malformed input without echoing values', () => {
  const marker = 'not-for-error-output';
  const cases = [null, [], {}, { ...initial, mode: 'codex' }, { ...initial, model: marker },
    { ...initial, claudeModel: `bad ${marker}` }, { ...initial, codexModel: 7 },
    { ...initial, codexModel: 'a'.repeat(129) }, { ...initial, codexReasoningEffort: marker },
    { ...initial, mode: 'reference-fixture' }];
  for (const input of cases) assert.throws(() => normalizeAgentSettings(input), error => {
    expectCode('AGENT_SETTINGS_INVALID', 400)(error);
    assert.ok(!error.message.includes(marker));
    return true;
  });
  assert.deepEqual(normalizeAgentSettings(initial), initial);
  assert.deepEqual(normalizeAgentSettings(selected), selected);
  assert.equal(normalizeAgentSettings({ ...initial, claudeModel: 'provider/model', connectionId: 'connection-1' }).connectionId, 'connection-1');
  assert.throws(() => normalizeAgentSettings({ ...selected, connectionId: 'connection-1' }), expectCode('AGENT_SETTINGS_INVALID', 400));
});

test('environment projection is nonsecret, alias-aware and clearing removes both Codex model variables', () => {
  const environment = { OPERATOR_RUNTIME_MODE: 'codex', ANTHROPIC_MODEL: 'claude-env',
    OPERATOR_CODEX_MODEL: 'preferred', CODEX_MODEL: 'fallback', OPERATOR_CODEX_REASONING_EFFORT: 'high',
    ANTHROPIC_API_KEY: 'fixture-only', OPERATOR_CODEX_SANDBOX: 'workspace-write' };
  assert.deepEqual(agentSettingsFromEnvironment(environment), { ...selected, claudeModel: 'claude-env', codexModel: 'preferred' });
  assert.equal(agentSettingsFromEnvironment({ CODEX_MODEL: 'fallback' }).codexModel, 'fallback');
  const cleared = applyAgentSettingsEnvironment(environment, initial);
  assert.equal(cleared.OPERATOR_RUNTIME_MODE, 'claude-code');
  for (const key of ['ANTHROPIC_MODEL', 'OPERATOR_CODEX_MODEL', 'CODEX_MODEL', 'OPERATOR_CODEX_REASONING_EFFORT']) {
    assert.equal(Object.hasOwn(cleared, key), false);
  }
  assert.equal(cleared.ANTHROPIC_API_KEY, environment.ANTHROPIC_API_KEY);
  assert.equal(cleared.OPERATOR_CODEX_SANDBOX, environment.OPERATOR_CODEX_SANDBOX);
  assert.equal(environment.OPERATOR_CODEX_MODEL, 'preferred');
  assert.ok(!Object.hasOwn(agentSettingsFromEnvironment(environment), 'ANTHROPIC_API_KEY'));
});

test('real store persists only the versioned DTO and leaves no temporary file after replacement', async () => fixture(async ({ file, directory }) => {
  const store = createAgentSettingsStore({ file });
  assert.equal(await store.read(), null);
  const document = { schemaVersion: 1, revision: 1, settings: selected };
  await store.write(document);
  assert.deepEqual(await store.read(), document);
  await store.write({ schemaVersion: 1, revision: 2, settings: initial });
  assert.deepEqual(JSON.parse(await readFile(file, 'utf8')), { schemaVersion: 1, revision: 2, settings: initial });
  assert.deepEqual(await readdir(directory), ['settings.json']);
}));

test('corrupt persisted settings fail closed and are never replaced by a save', async () => fixture(async ({ file }) => {
  const store = createAgentSettingsStore({ file });
  const service = createAgentSettingsService({ store, effective: initial });
  for (const bytes of ['{broken', JSON.stringify({ schemaVersion: 2, revision: 0, settings: initial }),
    JSON.stringify({ schemaVersion: 1, revision: -1, settings: initial }),
    JSON.stringify({ schemaVersion: 1, revision: 0, settings: { ...initial, unknown: true } }), ' '.repeat(16385)]) {
    await writeFile(file, bytes);
    await assert.rejects(store.read(), expectCode('AGENT_SETTINGS_STORAGE_INVALID', 500));
    await assert.rejects(service.save({ settings: selected, expectedRevision: 0 }), expectCode('AGENT_SETTINGS_STORAGE_INVALID', 500));
    await assert.rejects(store.write({ schemaVersion: 1, revision: 1, settings: selected }), expectCode('AGENT_SETTINGS_STORAGE_INVALID', 500));
    assert.equal(await readFile(file, 'utf8'), bytes);
  }
}));

test('saved choices remain pending until a new launch and never alter the current effective configuration', async () => fixture(async ({ file }) => {
  const effective = { ...initial };
  const store = createAgentSettingsStore({ file });
  const service = createAgentSettingsService({ store, effective });
  effective.mode = 'codex-cli';
  assert.deepEqual(await service.read(), { settings: initial, revision: 0, effective: initial,
    restartRequired: false, editable: true, disabledReason: null });
  const saved = await service.save({ settings: selected, expectedRevision: 0 });
  assert.deepEqual(saved.effective, initial);
  assert.deepEqual(saved.settings, selected);
  assert.equal(saved.restartRequired, true);
  saved.effective.mode = 'changed-in-caller';
  saved.settings.mode = 'changed-in-caller';
  assert.deepEqual((await service.read()).effective, initial);
  const launch = await resolveAgentSettingsLaunch({ file, environment: { OPERATOR_RUNTIME_MODE: 'claude-code' } });
  assert.equal(launch.revision, 1);
  assert.deepEqual(agentSettingsFromEnvironment(launch.environment), selected);
  const restarted = createAgentSettingsService({ store, effective: agentSettingsFromEnvironment(launch.environment) });
  assert.equal((await restarted.read()).restartRequired, false);
}));

test('simultaneous stale saves cannot overwrite one another and a conflict does not poison later saves', async () => fixture(async ({ file }) => {
  const service = createAgentSettingsService({ store: createAgentSettingsStore({ file }), effective: initial });
  const outcomes = await Promise.allSettled([
    service.save({ settings: selected, expectedRevision: 0 }),
    service.save({ settings: initial, expectedRevision: 0 }),
  ]);
  assert.equal(outcomes[0].status, 'fulfilled');
  assert.equal(outcomes[1].status, 'rejected');
  expectCode('AGENT_SETTINGS_REVISION_CONFLICT', 409)(outcomes[1].reason);
  assert.deepEqual((await service.read()).settings, selected);
  const result = await service.save({ settings: initial, expectedRevision: 1 });
  assert.equal(result.revision, 2);
  assert.equal(result.restartRequired, false);
}));

test('malformed save bodies do not write settings', async () => fixture(async ({ file }) => {
  const store = createAgentSettingsStore({ file });
  const service = createAgentSettingsService({ store, effective: initial });
  for (const body of [null, [], {}, { settings: selected }, { settings: selected, expectedRevision: '0' },
    { settings: selected, expectedRevision: -1 }, { settings: selected, expectedRevision: 0, extra: true }]) {
    await assert.rejects(service.save(body), expectCode('AGENT_SETTINGS_INVALID', 400));
  }
  assert.equal(await store.read(), null);
}));

test('all read-only modes ignore launch files and reject saves without mutating effective mode', async () => fixture(async ({ file }) => {
  await writeFile(file, 'unreadable-as-settings');
  const cases = [{ OPERATOR_LOCAL_C500_MOCK: '1' }, { OPERATOR_LOCAL_C500_SIMULATION: '1' },
    { OPERATOR_SIMULATION: '1' }, { OPERATOR_RUNTIME_MODE: 'reference-fixture' },
    { OPERATOR_RUNTIME_CONNECTION_MODE: 'attach-only' }, { OPERATOR_EXPERIMENT_ROOT: '/fixture' },
    { OPERATOR_EXPERIMENT_MANIFEST_SHA256: 'fixture-digest' },
    { OPERATOR_ASCEND_IN_CONTAINER_CONFIG: '/fixture.json' }, { OPERATOR_RETIREMENT_ONLY_CONFIG: '/fixture.json' },
    { OPERATOR_RUNTIME_MODE: 'opencode-server' }];
  for (const environment of cases) {
    const reason = agentSettingsDisabledReason(environment);
    assert.equal(typeof reason, 'string');
    const launch = await resolveAgentSettingsLaunch({ file, environment });
    assert.equal(launch.environment, environment);
    assert.equal(launch.revision, 0);
    let reads = 0, writes = 0;
    const service = createAgentSettingsService({ store: { read: async () => { reads += 1; throw new Error('Fixed settings must not read the file.'); }, write: async () => { writes += 1; } },
      effective: agentSettingsFromEnvironment(environment), disabledReason: reason });
    const current = await service.read();
    assert.equal(current.editable, false);
    assert.equal(current.restartRequired, false);
    assert.equal(current.effective.mode, environment.OPERATOR_RUNTIME_MODE || 'claude-code');
    await assert.rejects(service.save({ settings: selected, expectedRevision: 0 }), expectCode('AGENT_SETTINGS_READ_ONLY', 403));
    assert.equal(reads, 0);
    assert.equal(writes, 0);
  }
  const actualStore = createAgentSettingsStore({ file });
  const fixedService = createAgentSettingsService({ store: actualStore, effective: { ...initial, mode: 'reference-fixture' },
    disabledReason: agentSettingsDisabledReason({ OPERATOR_RUNTIME_MODE: 'reference-fixture' }) });
  const corruptRead = await fixedService.read();
  assert.deepEqual(corruptRead.settings, initial);
  assert.equal(corruptRead.effective.mode, 'reference-fixture');
  await writeFile(file, JSON.stringify({ schemaVersion: 1, revision: 12, settings: selected }));
  const retainedRead = await fixedService.read();
  assert.deepEqual(retainedRead.settings, initial);
  assert.equal(retainedRead.revision, 0);
  assert.equal(agentSettingsDisabledReason({}), null);
  assert.equal(agentSettingsDisabledReason({ OPERATOR_RUNTIME_MODE: 'codex' }), null);
}));

test('missing settings keep original launch environment and invalid stored settings block ordinary launch', async () => fixture(async ({ file }) => {
  const environment = { OPERATOR_RUNTIME_MODE: 'claude-code', ANTHROPIC_MODEL: 'from-env' };
  const missing = await resolveAgentSettingsLaunch({ file, environment });
  assert.equal(missing.environment, environment);
  assert.equal(missing.settings.claudeModel, 'from-env');
  await writeFile(file, '{}');
  await assert.rejects(resolveAgentSettingsLaunch({ file, environment }), expectCode('AGENT_SETTINGS_STORAGE_INVALID', 500));
}));

test('real HTTP GET and PATCH expose the settings DTO, reject stale revisions, and do not support POST', async () => fixture(async ({ file }) => {
  const service = createAgentSettingsService({ store: createAgentSettingsStore({ file }), effective: initial });
  const route = createAgentSettingsRoutes({
    json: (response, status, body) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(body)); },
    readJson: async request => { let body = ''; for await (const chunk of request) body += chunk; return JSON.parse(body); },
    agentSettings: service,
  });
  const server = createServer(async (request, response) => {
    try {
      if (!await route({ request, response, url: new URL(request.url, 'http://127.0.0.1') })) {
        response.writeHead(404); response.end();
      }
    } catch (error) {
      response.writeHead(error.status || 500, { 'Content-Type': 'application/json' });
      response.end(JSON.stringify({ code: error.code, error: error.message }));
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${server.address().port}/api/agent-settings`;
    const first = await fetch(base).then(response => response.json());
    assert.equal(first.agentSettings.revision, 0);
    const patch = await fetch(base, { method: 'PATCH', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ settings: selected, expectedRevision: 0 }) });
    assert.equal(patch.status, 200);
    assert.equal((await patch.json()).agentSettings.restartRequired, true);
    const stale = await fetch(base, { method: 'PATCH', body: JSON.stringify({ settings: initial, expectedRevision: 0 }) });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json()).code, 'AGENT_SETTINGS_REVISION_CONFLICT');
    assert.equal((await fetch(base, { method: 'POST', body: '{}' })).status, 404);
    assert.deepEqual((await fetch(base).then(response => response.json())).agentSettings.effective, initial);
  } finally {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
  }
}));


test('automatic application admits only a truly empty Runtime and never releases existing work', async () => {
  let admitted = 0, reads = 0;
  let state = { missions: [], activeMissionId: null, agent: { runId: null }, research: { runId: null }, materializer: { runId: null } };
  let tasks = [];
  const service = createAgentSettingsService({ store: { read: async () => null, write: async () => {} }, effective: initial,
    readRuntime: async () => { reads++; return state; }, readTasks: async () => tasks, beginApplication: async () => { admitted++; } });
  assert.deepEqual(await service.prepareApplication({}), { ready: true });
  assert.equal(admitted, 1);
  for (const blocked of [{ ...state, missions: [{ id: 'paused' }] }, { ...state, agent: { runId: 'active' } },
    { ...state, research: { runId: 'research' } }, { ...state, materializer: { runId: 'materializer' } },
    { ...state, missions: undefined }, { ...state, agent: undefined }]) {
    state = blocked;
    assert.equal((await service.prepareApplication({})).ready, false);
  }
  assert.equal(admitted, 1);
  state = { missions: [], agent: { runId: null } }; tasks = [{ status: 'unknown' }];
  assert.equal((await service.prepareApplication({})).ready, false);
  await assert.rejects(service.prepareApplication({ apiKey: 'fixture-no-echo' }), expectCode('AGENT_SETTINGS_INVALID', 400));
  const before = reads;
  const fixed = createAgentSettingsService({ store: { read: async () => null, write: async () => {} }, effective: initial,
    disabledReason: 'fixed', readRuntime: async () => { reads++; }, readTasks: async () => [], beginApplication: async () => { admitted++; } });
  await assert.rejects(fixed.prepareApplication({}), expectCode('AGENT_SETTINGS_READ_ONLY', 403));
  assert.equal(reads, before); assert.equal(admitted, 1);
});
