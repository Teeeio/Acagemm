import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';

const previous = { ...process.env };
const home = await mkdtemp(path.join(os.tmpdir(), 'acagemm-hot-apply-'));
const listener = net.createServer();
await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
const port = listener.address().port;
await new Promise(resolve => listener.close(resolve));
for (const name of Object.keys(process.env)) if (/^(OPERATOR_|LOCAL_C500_)/u.test(name) || ['API_PORT','SERVE_WEB','NO_AUTO_LOOP'].includes(name)) delete process.env[name];
Object.assign(process.env, { LOCAL_C500_TESTER_HOME: home, LOCAL_C500_API_PORT: String(port), OPERATOR_STORAGE_ROOT: home,
  OPERATOR_TEST_BACKEND: 'local-shared-gpu', OPERATOR_EXECUTION_BACKEND: 'generate-only', OPERATOR_HARDWARE_DISABLED: '1',
  OPERATOR_RUNTIME_MODE: 'claude-code', OPERATOR_AUTO_TICK: '0', CLAUDE_COMMAND: path.join(home, 'missing-agent.exe'), CODEX_COMMAND: path.join(home, 'missing-agent.exe') });
let client;
try {
  client = await import(`../tools/local-c500-tester/production-api.mjs?hot-apply=${Date.now()}`);
  const initial = await client.loadExecutionSettings(), health = await client.api.get('/api/health');
  assert.equal(initial.hotApplySupported, true);
  for (const name of ['python-a.exe','python-b.exe']) {
    const settings = { backendId: 'generate-only', pythonExecutable: path.join(home, name) };
    const document = await client.loadExecutionSettings();
    const saved = await client.saveExecutionSettings({ settings, expectedRevision: document.revision });
    assert.equal(saved.application.status, 'applied'); assert.equal(saved.restartRequired, false);
    assert.equal(saved.effective.pythonExecutable, settings.pythonExecutable);
    assert.match(saved.effective.configurationDigest, /^sha256:[a-f0-9]{64}$/u);
    const observed = await client.ensureProductionRuntime();
    assert.equal(observed.__bridge.pid, health.__bridge.pid, 'applying preserves Runtime PID');
    assert.equal(observed.__bridge.startedAt, health.__bridge.startedAt);
    assert.equal(observed.__bridge.executionConfigurationDigest, saved.effective.configurationDigest);
    assert.equal((await client.loadExecutionSettings()).effective.pythonExecutable, settings.pythonExecutable);
  }
  // Ink refreshes state while settings save is in progress. Delay the response
  // after the server has switched its digest to exercise this actual seam.
  const originalPatch = client.api.patch;
  let responseReceived, releaseResponse;
  const received = new Promise(resolve => { responseReceived = resolve; });
  const held = new Promise(resolve => { releaseResponse = resolve; });
  client.api.patch = async (...args) => {
    const response = await originalPatch(...args);
    responseReceived(); await held; return response;
  };
  try {
    const document = await client.loadExecutionSettings();
    const saving = client.saveExecutionSettings({ settings: { backendId: 'generate-only', pythonExecutable: path.join(home, 'python-c.exe') }, expectedRevision: document.revision });
    await received;
    let refreshFinished = false;
    const refreshing = client.loadExecutionSettings().then(value => { refreshFinished = true; return value; });
    await new Promise(resolve => setTimeout(resolve, 25));
    assert.equal(refreshFinished, false, 'background refresh waits for the hot application receipt');
    releaseResponse();
    const [saved, refreshed] = await Promise.all([saving, refreshing]);
    assert.equal(refreshed.effective.configurationDigest, saved.effective.configurationDigest);
    assert.equal((await client.api.get('/api/health')).__bridge.pid, health.__bridge.pid);
  } finally { releaseResponse(); client.api.patch = originalPatch; }
  const current = await client.loadExecutionSettings();
  await assert.rejects(client.saveExecutionSettings({ settings: { backendId: 'local-shared-gpu', pythonExecutable: path.join(home, 'python-b.exe') }, expectedRevision: current.revision }), { code: 'EXECUTION_HARDWARE_DISABLED' });
  const state = await client.api.get('/api/state'), tasks = await client.api.get('/api/operator-tests');
  assert.equal(state.state.missions.length, 0); assert.equal(tasks.tasks.length, 0);
  assert.equal((await client.api.get('/api/health')).__bridge.pid, health.__bridge.pid);
  console.log('[execution-hot-apply-integration] real TUI Production API -> HTTP -> settings -> backend slot -> same durable queue; two Python changes retain PID, digest/client identity and host policy; no model/GPU');
} finally {
  await client?.stopProductionRuntime();
  for (const name of Object.keys(process.env)) if (!Object.hasOwn(previous, name)) delete process.env[name];
  Object.assign(process.env, previous);
  assert.equal(path.dirname(home), path.resolve(os.tmpdir())); assert.ok(path.basename(home).startsWith('acagemm-hot-apply-'));
  await rm(home, { recursive: true, force: true });
}
