import assert from 'node:assert/strict';
import childProcess, { spawn } from 'node:child_process';
import { mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Exercise the real TUI client -> HTTP Runtime -> disk path in fresh processes.
// A blank product Home and metadata-only fixture entry make this a software
// configuration check; it does not execute a model, an operator or a GPU probe.
const initialSettings = {
  mode: 'claude-code', claudeModel: 'env-claude-default',
  codexModel: 'env-codex-default', codexReasoningEffort: 'medium',
};
const savedSettings = {
  mode: 'codex-cli', claudeModel: 'saved-claude-model',
  codexModel: 'saved-codex-model', codexReasoningEffort: 'high',
};
const clearedSettings = {
  mode: 'codex-cli', claudeModel: '', codexModel: '', codexReasoningEffort: '',
};
const self = fileURLToPath(import.meta.url);
const repository = path.resolve(path.dirname(self), '..');

const jsonRequest = async (baseUrl, route, { method = 'GET', body, status = 200 } = {}) => {
  const response = await fetch(`${baseUrl}${route}`, {
    method, signal: AbortSignal.timeout(5000),
    ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
  });
  const payload = await response.json();
  assert.equal(response.status, status, `${method} ${route}: ${JSON.stringify(payload)}`);
  return payload;
};

const assertIdle = async (baseUrl) => {
  const { state } = await jsonRequest(baseUrl, '/api/state');
  assert.deepEqual(state.missions, [], 'configuration must not create a Mission');
  assert.deepEqual(state.projects, [], 'configuration must not create a project');
  assert.equal(state.activeMissionId, null);
  assert.equal(state.agent.runId, null, 'configuration must not launch an Agent');
  assert.deepEqual(state.runHistory || [], []);
  assert.deepEqual((await jsonRequest(baseUrl, '/api/operator-tests')).tasks, [],
    'configuration must not enqueue an operator test');
};

const childMain = async (phase, home) => {
  if (phase === 'attach-only') {
    assert.equal(process.env.OPERATOR_RUNTIME_CONNECTION_MODE, 'attach-only');
    const file = path.join(home, 'data', 'agent-settings.json');
    const persisted = await readFile(file);
    const originalFetch = globalThis.fetch;
    const originalSpawn = childProcess.spawn;
    const originalSpawnSync = childProcess.spawnSync;
    let fetchCalls = 0, spawnCalls = 0;
    globalThis.fetch = async () => { fetchCalls++; throw new Error('attach-only save must be refused before HTTP'); };
    childProcess.spawn = childProcess.spawnSync = () => {
      spawnCalls++;
      throw new Error('attach-only save must not launch a Runtime, Agent or hardware command');
    };
    syncBuiltinESMExports();
    try {
      const client = await import('../tools/local-c500-tester/production-api.mjs');
      await assert.rejects(() => client.saveAgentSettings({ settings: savedSettings, expectedRevision: null }),
        error => error.status === 403, 'the client must reject attach-only writes before consulting its Runtime');
      assert.equal(fetchCalls, 0);
      assert.equal(spawnCalls, 0);
      assert.deepEqual(await readFile(file), persisted);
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
  // Parent-side deadline asks the owner to stop its own detached Runtime first.
  const onMessage = async (message) => {
    if (message?.type !== 'shutdown') return;
    try { await stop(); } finally { process.exit(1); }
  };
  process.on('message', onMessage);
  try {
    const health = await client.ensureProductionRuntime();
    assert.equal(Number(health.__bridge.ownerPid), process.pid);
    assert.equal(path.resolve(health.__bridge.dataDir), path.join(await realpath(home), 'data'));
    process.send?.({ type: 'runtime', pid: Number(health.__bridge.pid) });
    const getSettings = async () => (await jsonRequest(client.apiBaseUrl, '/api/agent-settings')).agentSettings;
    const file = path.join(home, 'data', 'agent-settings.json');
    const before = await getSettings();
    assert.equal(before.editable, true);
    assert.equal(before.restartRequired, false);
    assert.ok(Object.hasOwn(before, 'revision'));
    await assertIdle(client.apiBaseUrl);

    if (phase === 'save') {
      assert.equal(health.runtime.mode, 'claude-code');
      assert.deepEqual(before.settings, initialSettings);
      assert.deepEqual(before.effective, initialSettings);
      const { agentSettings: saved } = await jsonRequest(client.apiBaseUrl, '/api/agent-settings', {
        method: 'PATCH', body: { settings: savedSettings, expectedRevision: before.revision },
      });
      assert.deepEqual(saved.settings, savedSettings);
      assert.notDeepEqual(saved.revision, before.revision);
      assert.deepEqual(saved.effective, initialSettings, 'saving must not hot-switch the Agent');
      assert.equal(saved.restartRequired, true);
      assert.equal((await jsonRequest(client.apiBaseUrl, '/api/health')).runtime.mode, 'claude-code');
      const persisted = await readFile(file);
      assert.ok(persisted.length > 0, 'the HTTP command must persist a settings file');
      const rejectedWrites = [
        { status: 409, body: { settings: clearedSettings, expectedRevision: before.revision } },
        { status: 400, body: { settings: { ...clearedSettings, apiKey: 'not-a-credential' }, expectedRevision: saved.revision } },
        { status: 400, body: { settings: clearedSettings, expectedRevision: saved.revision, unexpected: true } },
      ];
      for (const rejected of rejectedWrites) {
        await jsonRequest(client.apiBaseUrl, '/api/agent-settings', { method: 'PATCH', ...rejected });
        assert.deepEqual(await readFile(file), persisted, 'a rejected update must preserve exact saved bytes');
        const retained = await getSettings();
        assert.equal(retained.revision, saved.revision);
        assert.deepEqual(retained.settings, savedSettings);
        assert.deepEqual(retained.effective, initialSettings);
        assert.equal(retained.restartRequired, true);
      }
    } else if (phase === 'restart-and-clear') {
      assert.equal(process.env.OPERATOR_RUNTIME_MODE, 'claude-code', 'the original launcher default remains unchanged');
      assert.equal(health.runtime.mode, 'codex-cli', 'persisted selection overrides the launcher default');
      assert.deepEqual(before.settings, savedSettings);
      assert.deepEqual(before.effective, savedSettings, 'a new process applies the saved model and reasoning effort');
      const persisted = await readFile(file);
      assert.ok(persisted.length > 0);
      const { agentSettings: cleared } = await jsonRequest(client.apiBaseUrl, '/api/agent-settings', {
        method: 'PATCH', body: { settings: clearedSettings, expectedRevision: before.revision },
      });
      assert.deepEqual(cleared.settings, clearedSettings);
      assert.deepEqual(cleared.effective, savedSettings, 'clearing also takes effect only after restart');
      assert.equal(cleared.restartRequired, true);
      assert.notDeepEqual(await readFile(file), persisted);
    } else {
      assert.equal(phase, 'restart-cleared');
      assert.equal(health.runtime.mode, 'codex-cli');
      assert.deepEqual(before.settings, clearedSettings);
      assert.deepEqual(before.effective, clearedSettings,
        'explicit empty models/effort must not resurrect the original environment defaults');
      const persisted = await readFile(file);
      assert.deepEqual(await getSettings(), before, 'reading configuration is stable and read-only');
      assert.deepEqual(await readFile(file), persisted);
    }
    await assertIdle(client.apiBaseUrl);
    process.send?.({ type: 'passed', phase });
  } finally {
    await stop();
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
  // Do not inherit model credentials, experiment pins, alternate API URLs or
  // other user runtime switches into this isolated integration process.
  const environment = Object.fromEntries(Object.entries(process.env)
    .filter(([name]) => /^(?:PATH|SYSTEMROOT|WINDIR|TEMP|TMP|PATHEXT)$/i.test(name)));
  const baseUrl = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, [self, '--child', phase, home], {
    cwd: repository, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe', 'ipc'],
    env: {
      ...environment, HOME: home, USERPROFILE: home,
      APPDATA: path.join(home, 'appdata'), LOCALAPPDATA: path.join(home, 'localappdata'),
      LOCAL_C500_TESTER_HOME: home, LOCAL_C500_API_PORT: String(port),
      OPERATOR_TEST_BACKEND: 'local-shared-gpu', OPERATOR_RUNTIME_MODE: initialSettings.mode,
      ANTHROPIC_MODEL: initialSettings.claudeModel, OPERATOR_CODEX_MODEL: initialSettings.codexModel,
      OPERATOR_CODEX_REASONING_EFFORT: initialSettings.codexReasoningEffort,
      OPERATOR_HARDWARE_DISABLED: '1', OPERATOR_AUTO_TICK: '0',
      OPERATOR_LOCAL_C500_SIMULATION: '0', OPERATOR_SIMULATION: '0', OPERATOR_LOCAL_C500_MOCK: '0',
      ...(phase === 'attach-only' ? { OPERATOR_RUNTIME_CONNECTION_MODE: 'attach-only' } : {}),
      CLAUDE_COMMAND: path.join(home, 'missing-claude-command'),
      // Discovery checks this existing executable without starting it.
      CODEX_COMMAND: process.execPath,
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
  }, 65000);
  try {
    const { code, signal } = await new Promise((resolve, reject) => {
      child.once('error', reject);
      child.once('exit', (code, signal) => resolve({ code, signal }));
    });
    assert.equal(timedOut, false, `${phase} exceeded its deadline\n${output}`);
    assert.equal(code, 0, `${phase} failed (${signal || 'no signal'})\n${output}`);
    assert.equal(passed, true, `${phase} exited without its completed assertions\n${output}`);
  } finally {
    clearTimeout(deadline);
    clearTimeout(forceTimer);
    // Emergency cleanup is limited to this child's exact Runtime identity.
    // Never terminate another service merely because it occupies our old port.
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
  const home = await mkdtemp(path.join(os.tmpdir(), 'operator-agent-settings-http-'));
  try {
    const port = await freePort();
    for (const phase of ['save', 'restart-and-clear', 'restart-cleared', 'attach-only']) await runChild(phase, home, port);
    console.log('Agent settings: real HTTP persistence, stale/unknown-field refusal, cold process restart, saved mode/model/effort, explicit clearing and client-side attach-only refusal passed; no Mission, Agent or operator test ran.');
  } finally {
    assert.ok(path.resolve(home).startsWith(`${path.resolve(os.tmpdir())}${path.sep}`));
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}
