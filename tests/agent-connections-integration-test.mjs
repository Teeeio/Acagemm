import assert from 'node:assert/strict';
import childProcess, { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdtemp, open, readFile, realpath, rm } from 'node:fs/promises';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Real TUI service -> HTTP Runtime -> credential storage and owned Runtime
// restart. The only provider is a loopback catalog fixture; no model, Agent,
// operator or device command may execute.
const self = fileURLToPath(import.meta.url);
const repository = path.resolve(path.dirname(self), '..');
const providerId = 'anthropic-compatible';
const selectedModel = 'fixture-claude-fast';
const initialModel = 'environment-claude-default';
const models = [
  { id: selectedModel, name: 'Fixture Fast' },
  { id: 'fixture-claude-strong', name: 'Fixture Strong' },
];

const jsonRequest = async (baseUrl, route, { method = 'GET', body, status = 200 } = {}) => {
  const response = await fetch(`${baseUrl}${route}`, {
    method, signal: AbortSignal.timeout(5000),
    ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const payload = await response.json();
  assert.equal(response.status, status, `${method} ${route}: unexpected HTTP status`);
  return payload;
};

const assertNoKey = (value, ...keys) => {
  const text = JSON.stringify(value);
  for (const key of keys) assert.equal(text.includes(key), false, 'public responses must not expose an API Key');
  assert.equal(/"apiKey"\s*:/u.test(text), false, 'public responses must not include a credential field');
};

const assertIdle = async baseUrl => {
  const { state } = await jsonRequest(baseUrl, '/api/state');
  assert.deepEqual(state.missions, [], 'connection setup must not create a Mission');
  assert.deepEqual(state.projects, [], 'connection setup must not create a project');
  assert.equal(state.activeMissionId, null);
  assert.equal(state.agent.runId, null, 'connection setup must not start an Agent');
  assert.deepEqual(state.runHistory || [], []);
  assert.deepEqual((await jsonRequest(baseUrl, '/api/operator-tests')).tasks, [],
    'connection setup must not enqueue an operator test');
};

const createCatalogFixture = async () => {
  const requests = [];
  let status = 200;
  const server = http.createServer((request, response) => {
    requests.push({ method: request.method, url: request.url,
      apiKey: request.headers['x-api-key'], version: request.headers['anthropic-version'] });
    response.writeHead(status, { 'content-type': 'application/json' });
    response.end(JSON.stringify(status === 200
      ? { data: models.map(model => ({ id: model.id, display_name: model.name })), has_more: false }
      // Hostile provider bodies must never be reflected through Runtime errors.
      : { error: { message: `invalid key ${request.headers['x-api-key']}` } }));
  });
  await new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', resolve);
  });
  return {
    baseUrl: `http://127.0.0.1:${server.address().port}`,
    requests,
    setStatus: value => { status = value; },
    close: () => new Promise((resolve, reject) => {
      server.closeAllConnections();
      server.close(error => error ? reject(error) : resolve());
    }),
  };
};

const childMain = async (phase, home) => {
  const connectionsFile = path.join(home, 'data', 'agent-connections.json');
  const settingsFile = path.join(home, 'data', 'agent-settings.json');
  if (phase === 'attach-only') {
    const connectionsBytes = await readFile(connectionsFile);
    const settingsBytes = await readFile(settingsFile);
    const { connections } = JSON.parse(connectionsBytes);
    const connectionId = connections[0].id;
    const originalFetch = globalThis.fetch;
    const originalSpawn = childProcess.spawn;
    const originalSpawnSync = childProcess.spawnSync;
    let fetchCalls = 0, spawnCalls = 0;
    globalThis.fetch = async () => { fetchCalls++; throw new Error('read-only setup must refuse before HTTP'); };
    childProcess.spawn = childProcess.spawnSync = () => {
      spawnCalls++;
      throw new Error('read-only setup must not launch or stop processes');
    };
    syncBuiltinESMExports();
    try {
      const client = await import('../tools/local-c500-tester/production-api.mjs');
      for (const write of [
        () => client.connectAgentProvider({ providerId, apiKey: 'temporary-unused-fixture-key', baseUrl: 'http://127.0.0.1:1' }),
        () => client.refreshAgentConnectionModels(connectionId),
        () => client.useAgentConnectionModel({ connectionId, modelId: selectedModel }),
      ]) await assert.rejects(write, error => error.status === 403,
        'attach-only writes must be rejected by the client before contacting or replacing a Runtime');
      assert.equal(fetchCalls, 0);
      assert.equal(spawnCalls, 0);
      assert.deepEqual(await readFile(connectionsFile), connectionsBytes);
      assert.deepEqual(await readFile(settingsFile), settingsBytes);
      process.send?.({ type: 'passed', phase });
    } finally {
      globalThis.fetch = originalFetch;
      childProcess.spawn = originalSpawn;
      childProcess.spawnSync = originalSpawnSync;
      syncBuiltinESMExports();
    }
    return;
  }

  const client = await import('../tools/local-c500-tester/production-api.mjs');
  let stopped = false;
  const stop = async () => {
    if (stopped) return;
    stopped = true;
    await client.stopProductionRuntime();
  };
  const onMessage = async message => {
    if (message?.type !== 'shutdown') return;
    try { await stop(); } finally { process.exit(1); }
  };
  process.on('message', onMessage);
  let fixture;
  try {
    const health = await client.ensureProductionRuntime();
    assert.equal(Number(health.__bridge.ownerPid), process.pid);
    assert.equal(path.resolve(health.__bridge.dataDir), path.join(await realpath(home), 'data'));
    process.send?.({ type: 'runtime', pid: Number(health.__bridge.pid) });
    await assertIdle(client.apiBaseUrl);

    if (phase === 'connect-and-use') {
      assert.equal(health.runtime.mode, 'claude-code');
      const beforeSettings = await client.loadAgentSettings();
      assert.equal(beforeSettings.effective.claudeModel, initialModel);
      const initial = await client.loadAgentConnections();
      assert.equal(initial.editable, true);
      assert.deepEqual(initial.connections, []);
      assert.ok(initial.providers.some(provider => provider.id === providerId));
      assert.deepEqual((await jsonRequest(client.apiBaseUrl, '/api/agent-connections')).agentConnections, initial);
      fixture = await createCatalogFixture();
      const apiKey = `fixture-local-key-${randomUUID()}`;
      const badKey = `fixture-rejected-key-${randomUUID()}`;
      const request = { providerId, apiKey, baseUrl: fixture.baseUrl };

      fixture.setStatus(401);
      const firstFailure = await jsonRequest(client.apiBaseUrl, '/api/agent-connections/connect', {
        method: 'POST', body: { ...request, apiKey: badKey }, status: 502,
      });
      assertNoKey(firstFailure, apiKey, badKey);
      await assert.rejects(() => readFile(connectionsFile), error => error.code === 'ENOENT',
        'failed first connection must not persist credentials');

      fixture.setStatus(200);
      const { connection } = await jsonRequest(client.apiBaseUrl, '/api/agent-connections/connect', {
        method: 'POST', body: request,
      });
      assert.equal(connection.providerId, providerId);
      assert.equal(connection.baseUrl, fixture.baseUrl);
      assert.equal(connection.hasApiKey, true);
      assert.deepEqual(connection.models, models);
      assert.ok(Number.isFinite(Date.parse(connection.lastCheckedAt)));
      assertNoKey(connection, apiKey, badKey);
      const stored = JSON.parse(await readFile(connectionsFile, 'utf8'));
      assert.equal(stored.connections.length, 1);
      assert.equal(stored.connections[0].apiKey, apiKey, 'only the local credential store receives the submitted Key');
      const listed = await client.loadAgentConnections();
      assert.deepEqual(listed.connections, [connection]);
      assertNoKey(listed, apiKey, badKey);

      const refreshed = await client.refreshAgentConnectionModels(connection.id);
      assert.deepEqual(refreshed.models, models);
      assertNoKey(refreshed, apiKey, badKey);
      const retainedBytes = await readFile(connectionsFile);
      fixture.setStatus(401);
      for (const [route, body] of [
        [`/api/agent-connections/${encodeURIComponent(connection.id)}/models`, {}],
        ['/api/agent-connections/connect', { ...request, apiKey: badKey }],
      ]) {
        const error = await jsonRequest(client.apiBaseUrl, route, { method: 'POST', body, status: 502 });
        assertNoKey(error, apiKey, badKey);
        assert.deepEqual(await readFile(connectionsFile), retainedBytes,
          'failed refresh/reconnect must preserve the previous credential file byte for byte');
      }
      assert.deepEqual((await client.loadAgentConnections()).connections, [refreshed]);
      assert.equal(fixture.requests.length, 5);
      assert.deepEqual(fixture.requests.map(request => request.apiKey), [badKey, apiKey, apiKey, apiKey, badKey]);
      for (const observed of fixture.requests) {
        assert.equal(observed.method, 'GET');
        assert.equal(observed.url, '/v1/models', 'connection setup may read only the provider catalog');
        assert.equal(observed.version, '2023-06-01');
      }

      const result = await client.useAgentConnectionModel({ connectionId: connection.id, modelId: selectedModel });
      assert.equal(result.applied, true, 'an owned empty Runtime applies the selected connection without user restart');
      assert.equal(result.agentSettings.restartRequired, false);
      for (const settings of [result.agentSettings.settings, result.agentSettings.effective]) {
        assert.equal(settings.mode, 'claude-code');
        assert.equal(settings.claudeModel, selectedModel);
        assert.equal(settings.connectionId, connection.id);
      }
      const appliedHealth = await client.ensureProductionRuntime();
      process.send?.({ type: 'runtime', pid: Number(appliedHealth.__bridge.pid) });
      assert.equal(Number(appliedHealth.__bridge.ownerPid), process.pid);
      assert.notEqual(Number(appliedHealth.__bridge.pid), Number(health.__bridge.pid),
        'selection replaces this client-owned empty Runtime');
      assert.equal(appliedHealth.runtime.mode, 'claude-code');
      const settingsBytes = await readFile(settingsFile, 'utf8');
      assert.equal(settingsBytes.includes(apiKey), false, 'ordinary Agent settings must not store the API Key');
      assert.equal(settingsBytes.includes(badKey), false);
      assert.equal(JSON.parse(settingsBytes).settings.connectionId, connection.id);
      assertNoKey(await client.loadAgentSettings(), apiKey, badKey);
      assertNoKey(appliedHealth, apiKey, badKey);
      assert.equal(fixture.requests.length, 5, 'model selection and Runtime startup must not probe the provider or invoke a model');
    } else if (phase === 'cold-restart') {
      const stored = JSON.parse(await readFile(connectionsFile, 'utf8'));
      const connection = stored.connections[0];
      const settings = await client.loadAgentSettings();
      assert.equal(health.runtime.mode, 'claude-code');
      assert.equal(settings.restartRequired, false);
      for (const configured of [settings.settings, settings.effective]) {
        assert.equal(configured.mode, 'claude-code');
        assert.equal(configured.claudeModel, selectedModel);
        assert.equal(configured.connectionId, connection.id);
      }
      assertNoKey(health, connection.apiKey);
      assertNoKey(settings, connection.apiKey);
      const listed = await client.loadAgentConnections();
      assert.equal(listed.connections.length, 1);
      assert.equal(listed.connections[0].id, connection.id);
      assert.deepEqual(listed.connections[0].models, models);
      assertNoKey(listed, connection.apiKey);
      const retained = await readFile(connectionsFile);
      await client.loadAgentConnections();
      assert.deepEqual(await readFile(connectionsFile), retained, 'listing saved models remains read-only when the fixture service is gone');
    } else {
      assert.equal(phase, 'existing-mission-pending');
      const stored = JSON.parse(await readFile(connectionsFile, 'utf8'));
      const connection = stored.connections[0];
      const { project } = await jsonRequest(client.apiBaseUrl, '/api/projects', {
        method: 'POST', status: 201, body: { name: 'Connection switch pending fixture',
          root: path.join(home, 'pending-project'), initializeGit: true },
      });
      const { state: created } = await jsonRequest(client.apiBaseUrl, '/api/missions', {
        method: 'POST', status: 201, body: { title: 'Unstarted connection switch fixture',
          goal: 'Keep this configuration fixture paused without executing any work.',
          projectId: project.id, hardware: ['cpu'], missionPaused: true,
          implementation: { id: 'pytorch-python', language: 'pytorch-python' } },
      });
      assert.equal(created.missions.length, 1);
      assert.equal(created.missionPaused, true);
      assert.equal(created.agent.runId, null);
      const missionId = created.activeMissionId;
      const pendingModel = models[1].id;
      const result = await client.useAgentConnectionModel({ connectionId: connection.id, modelId: pendingModel });
      assert.equal(result.applied, false, 'an existing Mission prevents automatic Runtime replacement');
      assert.ok(result.pendingReason, 'the UI receives a reason for pending application');
      assert.equal(result.agentSettings.restartRequired, true);
      assert.equal(result.agentSettings.settings.claudeModel, pendingModel);
      assert.equal(result.agentSettings.effective.claudeModel, selectedModel);
      assert.equal(result.agentSettings.settings.connectionId, connection.id);
      assert.equal(result.agentSettings.effective.connectionId, connection.id);
      const retainedHealth = await client.ensureProductionRuntime();
      assert.equal(Number(retainedHealth.__bridge.pid), Number(health.__bridge.pid),
        'selecting a model must preserve the Runtime that owns Mission history');
      const { state: retainedState } = await jsonRequest(client.apiBaseUrl, '/api/state');
      assert.equal(retainedState.missions.length, 1);
      assert.equal(retainedState.activeMissionId, missionId);
      assert.equal(retainedState.missionPaused, true);
      assert.equal(retainedState.agent.runId, null);
      assert.deepEqual(retainedState.runHistory || [], []);
      assert.deepEqual((await jsonRequest(client.apiBaseUrl, '/api/operator-tests')).tasks, []);
      assert.equal(JSON.parse(await readFile(settingsFile, 'utf8')).settings.claudeModel, pendingModel);
      assertNoKey(result, connection.apiKey);
    }
    if (phase !== 'existing-mission-pending') await assertIdle(client.apiBaseUrl);
    process.send?.({ type: 'passed', phase });
  } finally {
    await stop();
    await fixture?.close();
    process.off('message', onMessage);
  }
};

const freePort = () => new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const port = server.address().port;
    server.close(error => error ? reject(error) : resolve(port));
  });
});

const runChild = async (phase, home, port) => {
  // Do not inherit host credentials, alternate service addresses, experiment
  // pins or model configuration into this isolated integration process.
  const environment = Object.fromEntries(Object.entries(process.env)
    .filter(([name]) => /^(?:PATH|SYSTEMROOT|WINDIR|TEMP|TMP|PATHEXT)$/i.test(name)));
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [self, '--child', phase, home], {
    cwd: repository, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: {
      ...environment, HOME: home, USERPROFILE: home,
      APPDATA: path.join(home, 'appdata'), LOCALAPPDATA: path.join(home, 'localappdata'),
      LOCAL_C500_TESTER_HOME: home, LOCAL_C500_API_PORT: String(port),
      OPERATOR_TEST_BACKEND: 'local-shared-gpu', OPERATOR_RUNTIME_MODE: 'claude-code',
      ANTHROPIC_MODEL: initialModel, OPERATOR_HARDWARE_DISABLED: '1', OPERATOR_AUTO_TICK: '0',
      OPERATOR_RUNTIME_TIMING: '1',
      OPERATOR_LOCAL_C500_SIMULATION: '0', OPERATOR_SIMULATION: '0', OPERATOR_LOCAL_C500_MOCK: '0',
      ...(phase === 'attach-only' ? { OPERATOR_RUNTIME_CONNECTION_MODE: 'attach-only' } : {}),
      CLAUDE_COMMAND: path.join(home, 'missing-claude-command'),
      CODEX_COMMAND: path.join(home, 'missing-codex-command'),
      OPERATOR_GPU_PYTHON: path.join(home, 'missing-python-command'),
      OPERATOR_GPU_NVIDIA_SMI: path.join(home, 'missing-nvidia-smi-command'),
      OPERATOR_GPU_NVCC: path.join(home, 'missing-nvcc-command'),
    },
  });
  let output = '', passed = false, runtimePid = null, timedOut = false, forceTimer;
  for (const stream of [child.stdout, child.stderr]) stream.on('data', chunk => { output = `${output}${chunk}`.slice(-20000); });
  child.on('message', message => {
    if (message?.type === 'runtime') runtimePid = message.pid;
    if (message?.type === 'passed' && message.phase === phase) passed = true;
  });
  const deadline = setTimeout(() => {
    timedOut = true;
    if (child.connected) child.send({ type: 'shutdown' }, () => {});
    forceTimer = setTimeout(() => child.kill('SIGTERM'), 8000);
  }, 30000);
  try {
    const { code, signal } = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => resolve({ code, signal }));
    });
    assert.equal(timedOut, false, `${phase} exceeded its deadline\n${output}`);
    assert.equal(code, 0, `${phase} failed (${signal || 'no signal'})\n${output}`);
    assert.equal(passed, true, `${phase} exited without completing assertions\n${output}`);
  } catch (error) {
    // Preserve only this isolated Runtime's bounded log in the caller's test
    // output before its temporary home is removed. Observation changes no
    // request deadline, assertion, provider configuration or cleanup behavior.
    let log;
    try {
      log = await open(path.join(home, 'logs', 'runtime.log'), 'r');
      const { size } = await log.stat(), start = Math.max(0, size - 96 * 1024);
      const buffer = Buffer.alloc(size - start);
      const { bytesRead } = await log.read(buffer, 0, buffer.length, start);
      let tail = buffer.subarray(0, bytesRead).toString('utf8');
      if (start > 0) tail = tail.slice(tail.indexOf('\n') + 1);
      tail = tail.replace(/fixture-(?:local|rejected)-key-[a-f0-9-]+/gu, '[redacted-fixture-key]');
      console.error(`[agent-connections-runtime-diagnostic] phase=${phase} bytes=${bytesRead} truncated=${start > 0}\n${tail}`);
    } catch (diagnosticError) {
      console.error(`[agent-connections-runtime-diagnostic] unavailable code=${diagnosticError.code || 'UNKNOWN'}`);
    } finally { if (log) await log.close().catch(() => {}); }
    throw error;
  } finally {
    clearTimeout(deadline);
    clearTimeout(forceTimer);
    // Emergency cleanup must match this exact owner, storage and latest Runtime.
    // A new service occupying a reused port is never a termination target.
    const health = await fetch(`${baseUrl}/api/health`, { signal: AbortSignal.timeout(2000) })
      .then(response => response.ok ? response.json() : null).catch(() => null);
    if (health?.service === 'operator-studio-client-runtime'
      && Number(health.__bridge?.ownerPid) === child.pid
      && Number(health.__bridge?.port) === port
      && path.resolve(health.__bridge?.dataDir || '.') === path.join(await realpath(home), 'data')
      && (runtimePid === null || Number(health.__bridge.pid) === runtimePid)) {
      try { process.kill(Number(health.__bridge.pid), 'SIGTERM'); }
      catch (error) { if (error.code !== 'ESRCH') throw error; }
    }
  }
};

if (process.argv[2] === '--child') {
  try { await childMain(process.argv[3], process.argv[4]); }
  catch (error) { console.error(error); process.exitCode = 1; }
  finally { if (process.connected) process.disconnect(); }
} else {
  const home = await mkdtemp(path.join(os.tmpdir(), 'operator-agent-connections-http-'));
  try {
    const port = await freePort();
    for (const phase of ['connect-and-use', 'cold-restart', 'existing-mission-pending', 'attach-only']) await runChild(phase, home, port);
    console.log('Agent connections: real HTTP catalog authentication, secret-free public responses, failed-write preservation, immediate empty-Runtime selection, cold restart persistence, existing paused Mission deferral and pre-HTTP read-only refusal passed; no model, Agent or operator test ran.');
  } finally {
    assert.ok(path.resolve(home).startsWith(`${path.resolve(os.tmpdir())}${path.sep}`));
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
