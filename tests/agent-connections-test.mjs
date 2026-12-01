import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createServer } from 'node:http';
import { test } from 'node:test';
import { agentConnectionProviders, normalizeAgentConnectionRequest, normalizeAgentConnectionModel,
  normalizeAgentConnectionsDocument, publicAgentConnection } from '../client-runtime/agent-connections.mjs';
import { createAgentConnectionsStore, resolveAgentConnectionEnvironment } from '../client-runtime/agent-connections-store.mjs';
import { createAgentProviderCatalog } from '../client-runtime/agent-provider-catalog.mjs';
import { createAgentConnectionsService } from '../client-runtime/application/agent-connections-service.mjs';
import { createAgentConnectionsRoutes } from '../client-runtime/server/agent-connections-routes.mjs';

// All credentials here are disposable test strings; no local auth is read.
const key = 'fixture-only-private-credential';
const models = [{ id: 'vendor/model-v1', name: 'Fixture model' }];
const instant = '2026-10-26T12:00:00.000Z';
const request = { providerId: 'anthropic-compatible', apiKey: key, baseUrl: 'http://127.0.0.1:4099/v1' };
const connection = (overrides = {}) => ({ id: 'fixture-connection', ...request,
  name: '自定义 Anthropic 兼容服务', models, lastCheckedAt: instant, ...overrides });
const document = (overrides = {}) => ({ schemaVersion: 1, revision: 1, connections: [connection()], ...overrides });
const expectCode = (code, status) => error => {
  assert.equal(error.code, code);
  if (status !== undefined) assert.equal(error.status, status);
  assert.ok(!JSON.stringify({ message: error.message, code: error.code, ...error }).includes(key));
  return true;
};
const fixture = async run => {
  const parent = path.resolve(tmpdir()), directory = await mkdtemp(path.join(parent, 'acagemm-connections-'));
  try { await run({ directory, file: path.join(directory, 'agent-connections.json') }); }
  finally {
    assert.equal(path.dirname(path.resolve(directory)), parent);
    assert.ok(path.basename(directory).startsWith('acagemm-connections-'));
    await rm(directory, { recursive: true, force: true });
  }
};
const serverFixture = async (handler, run) => {
  const server = createServer(handler);
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try { await run(`http://127.0.0.1:${server.address().port}`); }
  finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
};
const catalogResponse = data => new Response(JSON.stringify({ data }), { headers: { 'Content-Type': 'application/json' } });
const service = (store, options = {}) => createAgentConnectionsService({ store,
  catalog: { discover: async () => models }, newId: () => 'generated-connection', now: () => instant, ...options });

test('closed provider contracts permit fixed routes and loopback custom endpoints without exposing credentials', () => {
  assert.deepEqual(agentConnectionProviders.map(item => [item.id, item.customBaseUrl]),
    [['deepseek', false], ['anthropic', false], ['anthropic-compatible', true]]);
  assert.equal(normalizeAgentConnectionRequest({ providerId: 'deepseek', apiKey: key }).baseUrl, 'https://api.deepseek.com/anthropic');
  assert.equal(normalizeAgentConnectionRequest({ providerId: 'anthropic', apiKey: key }).baseUrl, 'https://api.anthropic.com');
  assert.equal(normalizeAgentConnectionRequest({ ...request, baseUrl: 'http://[::1]:4099/v1/' }).baseUrl, 'http://[::1]:4099/v1');
  assert.deepEqual(normalizeAgentConnectionModel(models[0]), models[0]);
  const bad = [null, [], {}, { ...request, extra: key }, { ...request, apiKey: '' },
    { ...request, apiKey: `${key}\n` }, { ...request, providerId: 'codex' },
    ...['http://example.com', 'file:///private', 'https://user:password@example.com', 'https://example.com?secret=value',
      'https://example.com#part', `https://example.com/${key}`, 'https://example.com\\path'].map(baseUrl => ({ ...request, baseUrl })),
    { providerId: 'deepseek', apiKey: key, baseUrl: 'https://other.example' }];
  for (const value of bad) assert.throws(() => normalizeAgentConnectionRequest(value), expectCode('AGENT_CONNECTION_INVALID', 400));
  for (const id of ['', 'model id', 'a'.repeat(129), 'model\u001b']) {
    assert.throws(() => normalizeAgentConnectionModel({ id, name: 'Model' }), expectCode('AGENT_CONNECTION_MODEL_INVALID', 400));
  }
  const dto = publicAgentConnection(connection());
  assert.equal(dto.hasApiKey, true);
  assert.ok(!Object.hasOwn(dto, 'apiKey'));
  assert.ok(!JSON.stringify(dto).includes(key));
  assert.throws(() => publicAgentConnection(connection({ models: [{ id: key, name: 'Echo' }] })), expectCode('AGENT_CONNECTION_INVALID', 400));
});

test('atomic credential store rejects retained corruption and creates owner-only temporary replacement files', async () => fixture(async ({ directory, file }) => {
  const store = createAgentConnectionsStore({ file });
  assert.equal(await store.read(), null);
  await store.write(document());
  assert.deepEqual(await store.read(), document());
  if (process.platform !== 'win32') assert.equal((await stat(file)).mode & 0o777, 0o600);
  await store.write(document({ revision: 2 }));
  assert.deepEqual(await readdir(directory), ['agent-connections.json']);
  const corrupt = ['{broken', JSON.stringify(document({ schemaVersion: 2 })),
    JSON.stringify(document({ connections: [connection(), connection()] })),
    JSON.stringify(document({ revision: -1 }))];
  for (const bytes of corrupt) {
    await writeFile(file, bytes);
    await assert.rejects(store.read(), expectCode('AGENT_CONNECTION_STORAGE_INVALID', 500));
    await assert.rejects(store.write(document()), expectCode('AGENT_CONNECTION_STORAGE_INVALID', 500));
    assert.equal(await readFile(file, 'utf8'), bytes);
  }
}));

test('catalog uses fixed DeepSeek and Anthropic endpoints and protocol-specific authentication', async () => {
  const seen = [];
  const catalog = createAgentProviderCatalog({ fetchImpl: async (url, options) => {
    seen.push({ url, options });
    return catalogResponse([{ id: 'deepseek-test', name: 'Current catalog name', display_name: 'Other name',
      api_capabilities: { anthropic_messages: { system_prompt_update: 'in-history' } } }]);
  } });
  const found = await catalog.discover({ providerId: 'deepseek', apiKey: key });
  assert.deepEqual(found, [{ id: 'deepseek-test', name: 'Current catalog name' }]);
  assert.equal(seen[0].url, 'https://api.deepseek.com/models');
  assert.equal(seen[0].options.headers.Authorization, `Bearer ${key}`);
  assert.equal(seen[0].options.redirect, 'error');
  assert.equal(seen[0].options.method, 'GET');
  await catalog.discover({ providerId: 'anthropic', apiKey: key });
  assert.equal(seen[1].url, 'https://api.anthropic.com/v1/models');
  assert.equal(seen[1].options.headers['x-api-key'], key);
  assert.equal(seen[1].options.headers['anthropic-version'], '2023-06-01');
  assert.equal(seen[1].options.headers.Authorization, undefined);
});

test('real loopback catalog reads custom /v1 once and does not follow credential-bearing redirects', async () => {
  let calls = 0;
  await serverFixture((incoming, outgoing) => {
    calls += 1;
    assert.equal(incoming.headers['x-api-key'], key);
    if (incoming.url === '/redirect/v1/models') { outgoing.writeHead(302, { Location: '/v1/models' }); outgoing.end(); return; }
    assert.equal(incoming.url, '/v1/models');
    outgoing.writeHead(200, { 'Content-Type': 'application/json' });
    outgoing.end(JSON.stringify({ data: [{ id: 'custom/model', display_name: 'Custom model' }] }));
  }, async baseUrl => {
    const catalog = createAgentProviderCatalog();
    assert.deepEqual(await catalog.discover({ ...request, baseUrl: `${baseUrl}/v1/` }), [{ id: 'custom/model', name: 'Custom model' }]);
    await assert.rejects(catalog.discover({ ...request, baseUrl: `${baseUrl}/redirect` }), expectCode('AGENT_PROVIDER_CATALOG_FAILED', 502));
    assert.equal(calls, 2);
  });
});

test('catalog enforces body byte/model bounds, validates IDs and suppresses all upstream error text', async () => {
  const cases = [
    [() => new Response(key, { status: 401 }), 'AGENT_PROVIDER_AUTH_FAILED'],
    [() => new Response(key, { status: 500 }), 'AGENT_PROVIDER_CATALOG_FAILED'],
    [() => new Response('{broken'), 'AGENT_PROVIDER_CATALOG_INVALID'],
    [() => catalogResponse([]), 'AGENT_PROVIDER_CATALOG_INVALID'],
    [() => catalogResponse([{ id: 'bad model', name: key }]), 'AGENT_PROVIDER_CATALOG_INVALID'],
    [() => catalogResponse([{ id: 'safe', name: key }]), 'AGENT_PROVIDER_CATALOG_INVALID'],
    [() => catalogResponse(Array.from({ length: 201 }, (_, index) => ({ id: `model-${index}` }))), 'AGENT_PROVIDER_CATALOG_INVALID'],
    [() => catalogResponse([{ id: 'duplicate' }, { id: 'duplicate' }]), 'AGENT_PROVIDER_CATALOG_INVALID'],
    [() => new Response(' '.repeat(256 * 1024 + 1)), 'AGENT_PROVIDER_CATALOG_TOO_LARGE'],
    [() => new Response('{}', { headers: { 'Content-Length': String(256 * 1024 + 1) } }), 'AGENT_PROVIDER_CATALOG_TOO_LARGE'],
    [() => { throw Object.assign(Error(key), { code: 'AGENT_PROVIDER_AUTH_FAILED' }); }, 'AGENT_PROVIDER_AUTH_FAILED'],
  ];
  for (const [response, code] of cases) {
    await assert.rejects(createAgentProviderCatalog({ fetchImpl: async () => response() }).discover(request), expectCode(code, 502));
  }
});

test('one deadline covers stalled headers and a stalled body even if a transport ignores abort', async () => {
  let cancelled = false;
  const stalled = [() => new Promise(() => {}), () => new Response(new ReadableStream({
    start(controller) { controller.enqueue(new TextEncoder().encode('{"data":[')); },
    cancel() { cancelled = true; },
  }))];
  for (const fetchImpl of stalled) {
    const started = Date.now();
    await assert.rejects(createAgentProviderCatalog({ fetchImpl, timeoutMs: 30 }).discover(request), expectCode('AGENT_PROVIDER_CATALOG_TIMEOUT', 504));
    assert.ok(Date.now() - started < 1000);
  }
  assert.equal(cancelled, true);
});

test('connection success persists only after directory read, and reconnect/refresh failures preserve old bytes', async () => fixture(async ({ file }) => {
  const store = createAgentConnectionsStore({ file });
  let fail = false, nextModels = models;
  const app = service(store, { catalog: { discover: async () => {
    if (fail) throw Error(key);
    return nextModels;
  } } });
  const before = await app.read();
  assert.equal(before.editable, true);
  assert.deepEqual(before.connections, []);
  const first = await app.connect(request);
  assert.equal(first.id, 'generated-connection');
  assert.ok(!JSON.stringify(first).includes(key));
  const retained = await readFile(file, 'utf8');
  fail = true;
  await assert.rejects(app.connect({ ...request, apiKey: 'replacement-fixture-key' }), expectCode('AGENT_PROVIDER_CATALOG_FAILED', 502));
  await assert.rejects(app.refresh(first.id, {}), expectCode('AGENT_PROVIDER_CATALOG_FAILED', 502));
  assert.equal(await readFile(file, 'utf8'), retained);
  fail = false;
  nextModels = [{ id: 'new/model', name: 'New model' }];
  const refreshed = await app.refresh(first.id, {});
  assert.deepEqual(refreshed.models, nextModels);
  assert.equal(refreshed.id, first.id);
  assert.equal((await store.read()).revision, 2);
  const reconnected = await app.connect({ ...request, apiKey: 'replacement-fixture-key' });
  assert.equal(reconnected.id, first.id);
  assert.equal((await store.read()).connections.length, 1);
  assert.equal((await store.read()).connections[0].apiKey, 'replacement-fixture-key');
  assert.ok(!JSON.stringify(await app.read()).includes('replacement-fixture-key'));
}));

test('readonly connection service performs no storage or network work, including malformed writes', async () => {
  let calls = 0;
  const forbidden = async () => { calls += 1; throw Error('Read-only service must not call this port.'); };
  const app = service({ read: forbidden, write: forbidden }, { catalog: { discover: forbidden }, disabledReason: '固定运行' });
  const dto = await app.read();
  assert.equal(dto.editable, false);
  assert.deepEqual(dto.connections, []);
  await assert.rejects(app.connect(null), expectCode('AGENT_CONNECTIONS_READ_ONLY', 403));
  await assert.rejects(app.refresh(null, null), expectCode('AGENT_CONNECTIONS_READ_ONLY', 403));
  assert.equal(calls, 0);
});

test('serialized connection commands do not lose successful earlier connections', async () => fixture(async ({ file }) => {
  let index = 0;
  const store = createAgentConnectionsStore({ file });
  const app = service(store, { newId: () => `connection-${++index}` });
  await Promise.all([app.connect(request), app.connect({ providerId: 'anthropic', apiKey: key })]);
  assert.equal((await store.read()).connections.length, 2);
  assert.equal((await store.read()).revision, 2);
  const retained = await readFile(file, 'utf8');
  await assert.rejects(app.refresh('missing', {}), expectCode('AGENT_CONNECTION_NOT_FOUND', 404));
  await assert.rejects(app.refresh('connection-1', { apiKey: key }), expectCode('AGENT_CONNECTION_INVALID', 400));
  assert.equal(await readFile(file, 'utf8'), retained);
}));

test('launch projects selected credentials only in memory and clears every conflicting provider route', async () => fixture(async ({ file }) => {
  const store = createAgentConnectionsStore({ file });
  await store.write(document());
  const bytes = await readFile(file, 'utf8');
  const environment = { OPERATOR_RUNTIME_MODE: 'codex-cli', ANTHROPIC_AUTH_TOKEN: 'inherited-token',
    ANTHROPIC_API_KEY: 'inherited-key', CLAUDE_CODE_OAUTH_TOKEN: 'inherited-oauth',
    ANTHROPIC_DEFAULT_OPUS_MODEL: 'inherited-model', CLAUDE_CODE_USE_BEDROCK: '1',
    CLAUDE_CODE_USE_VERTEX: '1', CLAUDE_CODE_USE_FOUNDRY: '1' };
  const projected = await resolveAgentConnectionEnvironment({ file, environment, connectionId: connection().id, model: models[0].id });
  assert.equal(projected.OPERATOR_RUNTIME_MODE, 'claude-code');
  assert.equal(projected.OPERATOR_AGENT_CONNECTION_ID, connection().id);
  assert.equal(projected.ANTHROPIC_API_KEY, key);
  assert.equal(projected.ANTHROPIC_AUTH_TOKEN, '');
  assert.equal(projected.CLAUDE_CODE_OAUTH_TOKEN, '');
  assert.equal(projected.ANTHROPIC_BASE_URL, request.baseUrl);
  for (const field of ['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL']) assert.equal(projected[field], models[0].id);
  for (const field of ['CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY']) assert.equal(projected[field], '0');
  assert.equal(environment.ANTHROPIC_API_KEY, 'inherited-key');
  assert.equal(await readFile(file, 'utf8'), bytes);
  await assert.rejects(resolveAgentConnectionEnvironment({ file, environment, connectionId: connection().id, model: 'not-in-catalog' }), expectCode('AGENT_CONNECTION_SELECTION_INVALID', 400));
  assert.equal(await resolveAgentConnectionEnvironment({ file, environment }), environment);
  for (const fixed of [{ OPERATOR_RUNTIME_MODE: 'reference-fixture' }, { OPERATOR_RUNTIME_CONNECTION_MODE: 'attach-only' }, { OPERATOR_EXPERIMENT_ROOT: 'fixed' }]) {
    const result = await resolveAgentConnectionEnvironment({ file: path.join(file, 'missing'), environment: fixed, connectionId: 'selected', model: 'selected' });
    assert.equal(result, fixed);
  }
  await store.write(document({ connections: [connection({ providerId: 'deepseek', name: 'DeepSeek', baseUrl: 'https://api.deepseek.com/anthropic' })] }));
  const deepseek = await resolveAgentConnectionEnvironment({ file, environment: {}, connectionId: connection().id, model: models[0].id });
  assert.equal(deepseek.ANTHROPIC_AUTH_TOKEN, key);
  assert.equal(deepseek.ANTHROPIC_API_KEY, '');
  assert.ok(!Object.hasOwn(deepseek, 'connections'));
}));

test('real HTTP connection routes return only public envelopes and fixed failures', async () => fixture(async ({ file }) => {
  const app = service(createAgentConnectionsStore({ file }));
  const route = createAgentConnectionsRoutes({ agentConnections: app,
    json: (response, status, body) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(body)); },
    readJson: async incoming => { let body = ''; for await (const part of incoming) body += part; return JSON.parse(body); } });
  await serverFixture(async (incoming, outgoing) => {
    try {
      if (!await route({ request: incoming, response: outgoing, url: new URL(incoming.url, 'http://127.0.0.1') })) { outgoing.writeHead(404); outgoing.end(); }
    } catch (error) { outgoing.writeHead(error.status || 500); outgoing.end(JSON.stringify({ code: error.code, error: error.message })); }
  }, async base => {
    const get = await fetch(`${base}/api/agent-connections`).then(response => response.json());
    assert.deepEqual(get.agentConnections.connections, []);
    const post = await fetch(`${base}/api/agent-connections/connect`, { method: 'POST', body: JSON.stringify(request) });
    assert.equal(post.status, 200);
    const body = await post.json();
    assert.equal(body.connection.hasApiKey, true);
    assert.ok(!JSON.stringify(body).includes(key));
    assert.ok(!JSON.stringify(await fetch(`${base}/api/agent-connections`).then(response => response.json())).includes(key));
    const refreshed = await fetch(`${base}/api/agent-connections/${body.connection.id}/models`, { method: 'POST', body: '{}' });
    assert.equal(refreshed.status, 200);
    assert.ok(!JSON.stringify(await refreshed.json()).includes(key));
    const invalid = await fetch(`${base}/api/agent-connections/connect`, { method: 'POST', body: JSON.stringify({ ...request, baseUrl: `https://example.com/${key}` }) });
    assert.equal(invalid.status, 400);
    assert.ok(!(await invalid.text()).includes(key));
  });
}));
