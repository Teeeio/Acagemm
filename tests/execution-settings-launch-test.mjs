import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { createRuntimeAttachmentRecord, runtimeAttachmentEnvironment } from '../tools/local-c500-tester/runtime-attachment.mjs';

// Actual UI Production API -> spawned local-server -> real HTTP, all in a new
// temporary product home. No service/health fixture can mask a launch mismatch.
const previous = { ...process.env };
const parent = path.resolve(os.tmpdir());
const root = await mkdtemp(path.join(parent, 'execution-settings-launch-'));
const reservePort = () => new Promise((resolve, reject) => {
  const server = net.createServer(); server.once('error', reject);
  server.listen(0, '127.0.0.1', () => { const port = server.address().port; server.close(error => error ? reject(error) : resolve(port)); });
});
const resetEnvironment = () => {
  for (const name of Object.keys(process.env)) {
    if (/^(?:OPERATOR_|LOCAL_C500_)/u.test(name) || ['API_PORT', 'SERVE_WEB', 'NO_AUTO_LOOP'].includes(name)) delete process.env[name];
  }
};
const restoreEnvironment = () => {
  for (const name of Object.keys(process.env)) if (!Object.hasOwn(previous, name)) delete process.env[name];
  Object.assign(process.env, previous);
};
const emptySettings = { backendId: 'generate-only', pythonExecutable: '' };
const cases = [
  { name: 'normal-trial', backendId: 'local-shared-gpu', editable: true },
  { name: 'legacy-c550', backendId: 'local-c500', muxi: 'C550', editable: false },
  { name: 'dedicated-c500', backendId: 'local-metax-c500', editable: false },
  { name: 'dedicated-ascend', backendId: 'local-ascend910b', editable: false },
  { name: 'explicit-fixed-parent', backendId: 'local-shared-gpu', muxi: 'C550', editable: false },
];
try {
  for (const testCase of cases) {
    resetEnvironment();
    const home = path.join(root, testCase.name), port = await reservePort();
    Object.assign(process.env, {
      LOCAL_C500_TESTER_HOME: home, LOCAL_C500_API_PORT: String(port),
      OPERATOR_STORAGE_ROOT: home, OPERATOR_TEST_BACKEND: testCase.backendId,
      OPERATOR_RUNTIME_MODE: 'claude-code', OPERATOR_EXECUTION_BACKEND: 'generate-only',
      OPERATOR_HARDWARE_DISABLED: '1', OPERATOR_LOCAL_C500_MOCK: '0',
      OPERATOR_LOCAL_C500_SIMULATION: '0', OPERATOR_SIMULATION: '0', OPERATOR_LOCAL_CPU: '0',
      CLAUDE_COMMAND: path.join(root, 'deliberately-missing-agent.exe'), CODEX_COMMAND: path.join(root, 'deliberately-missing-agent.exe'),
      OPERATOR_GPU_PYTHON: path.join(root, 'deliberately-missing-python.exe'),
      OPERATOR_GPU_NVIDIA_SMI: path.join(root, 'deliberately-missing-nvidia-smi.exe'),
      OPERATOR_GPU_NVCC: path.join(root, 'deliberately-missing-nvcc.exe'),
    });
    if (testCase.muxi) process.env.OPERATOR_MUXI_DEVICE = testCase.muxi;
    const client = await import(`../tools/local-c500-tester/production-api.mjs?execution-launch=${testCase.name}-${Date.now()}`);
    let runtimePid = null;
    try {
      let document = await client.loadExecutionSettings();
      let health = await client.api.get('/api/health'); runtimePid = health.__bridge.pid;
      assert.equal(health.__bridge.ownerPid, process.pid);
      assert.equal(health.testBackend.kind, testCase.backendId);
      assert.equal(document.editable, testCase.editable, `${testCase.name}: actual UI settings service`);
      assert.equal(document.effective.hardwareDisabled, true);
      let wireDocument = (await client.api.get('/api/execution-settings')).executionSettings;
      assert.equal(wireDocument.editable, testCase.backendId === 'local-shared-gpu', `${testCase.name}: actual child settings projection`);
      assert.equal(document.restartRequired, wireDocument.restartRequired, 'readonly projection preserves the server restart state');
      assert.deepEqual(document.effective, wireDocument.effective, 'readonly projection preserves effective settings');
      if (!testCase.editable) {
        assert.ok(document.disabledReason);
        await assert.rejects(client.saveExecutionSettings({ settings: emptySettings, expectedRevision: document.revision }), { code: 'EXECUTION_SETTINGS_READ_ONLY', status: 403 });
      }
      if (testCase.name === 'normal-trial') {
        assert.equal(process.env.OPERATOR_MUXI_DEVICE, undefined, 'normal trial has no explicit fixed parent context');
        assert.equal(wireDocument.disabledReason, null, 'default C550 cannot contaminate the shared-GPU child');
        const availability = await client.discoverExecutionBackends({ pythonExecutable: '' });
        assert.equal(availability.metadataOnly, true);
        assert.equal(availability.backends.find(item => item.backendId === 'generate-only').available, true);
        assert.equal(availability.backends.find(item => item.backendId === 'local-shared-gpu').available, false, 'production discovery retains the host disable policy');
        assert.ok(availability.environments.length <= 8);
        assert.equal((await client.loadExecutionSettings()).revision, document.revision, 'discovery is read-only');
        const agentDocument = await client.loadAgentSettings();
        assert.deepEqual(agentDocument.backends.map(item => [item.id, item.available, item.authenticationChecked]),
          [['claude-code', false, false], ['codex-cli', false, false]], 'composition uses the real metadata inspector and respects explicit missing CLI overrides');
        const selectedPython = path.join(client.testerHome, 'selected-configuration-only', 'python.exe');
        await assert.rejects(client.saveExecutionSettings({
          settings: { backendId: 'local-shared-gpu', pythonExecutable: selectedPython }, expectedRevision: document.revision,
        }), error => {
          assert.equal(error.code, 'EXECUTION_HARDWARE_DISABLED'); assert.equal(error.status, 409);
          assert.equal(error.details?.inspection, undefined, 'host policy refuses before Python metadata');
          return true;
        });
        assert.equal((await client.loadExecutionSettings()).revision, document.revision, 'GPU rejection does not save preferences');
        const saved = await client.saveExecutionSettings({
          settings: { backendId: 'generate-only', pythonExecutable: selectedPython }, expectedRevision: document.revision,
        });
        assert.equal(saved.revision, document.revision + 1); assert.equal(saved.restartRequired, false);
        assert.equal(saved.hotApplySupported, true); assert.equal(saved.application.status, 'applied');
        assert.equal(saved.effective.pythonExecutable, selectedPython, 'idle backend applies Python immediately');
        assert.equal(saved.inspection, null, 'generate-only save does not inspect Python');
        assert.equal((await client.ensureProductionRuntime()).__bridge.pid, runtimePid, 'hot application does not restart a live Runtime');
        assert.equal(await client.stopProductionRuntime(), true, 'same owner stops its Runtime normally');
        assert.throws(() => process.kill(runtimePid, 0), { code: 'ESRCH' });
        health = await client.ensureProductionRuntime(); runtimePid = health.__bridge.pid;
        document = await client.loadExecutionSettings();
        wireDocument = (await client.api.get('/api/execution-settings')).executionSettings;
        assert.equal(health.__bridge.ownerPid, process.pid);
        assert.equal(document.revision, saved.revision); assert.equal(document.editable, true);
        assert.equal(document.restartRequired, false);
        assert.equal(document.effective.backendId, 'generate-only');
        assert.equal(document.effective.pythonExecutable, selectedPython);
        assert.equal(document.effective.hardwareDisabled, true);
        assert.match(document.effective.configurationDigest, /^sha256:[a-f0-9]{64}$/u);
        assert.equal(document.effective.configurationDigest, health.__bridge.executionConfigurationDigest);
        console.log('[execution-settings-launch] normal-trial: real backend discovery/Agent metadata ports; GPU save 409; generate-only/Python applied without restart and persisted across owned restart; hardware remains disabled');
        const attached = runtimeAttachmentEnvironment(createRuntimeAttachmentRecord({ health, testerHome: client.testerHome, supervisorPreflight: null }));
        Object.assign(process.env, attached);
        const attachedClient = await import(`../tools/local-c500-tester/production-api.mjs?execution-attach=${Date.now()}`);
        try {
          const pinned = await attachedClient.loadExecutionSettings();
          assert.equal(pinned.editable, false); assert.match(pinned.disabledReason, /固定运行实例/u);
          assert.equal(pinned.restartRequired, wireDocument.restartRequired);
          assert.deepEqual(pinned.effective, wireDocument.effective);
          await assert.rejects(attachedClient.saveExecutionSettings({ settings: emptySettings, expectedRevision: pinned.revision }), { code: 'EXECUTION_SETTINGS_READ_ONLY', status: 403 });
          assert.equal((await client.api.get('/api/execution-settings')).executionSettings.revision, document.revision, 'attached rejection cannot save preferences');
        } finally {
          for (const name of Object.keys(attached)) {
            if (['OPERATOR_RUNTIME_CONNECTION_MODE', 'OPERATOR_RUNTIME_EXPECTED_PID', 'OPERATOR_RUNTIME_EXPECTED_OWNER_PID', 'OPERATOR_RUNTIME_EXPECTED_STARTED_AT', 'LOCAL_C500_API_URL'].includes(name)) delete process.env[name];
          }
        }
      }
      const { state } = await client.api.get('/api/state'), { tasks } = await client.api.get('/api/operator-tests');
      assert.deepEqual(state.missions, []); assert.deepEqual(tasks, []);
      console.log(`[execution-settings-launch] ${testCase.name}: real cold Runtime/UI editable=${document.editable}; zero Missions/tasks`);
    } catch (error) {
      const log = await readFile(path.join(home, 'logs', 'runtime.log'), 'utf8').catch(() => '');
      if (log) process.stderr.write(log.slice(-3000));
      throw error;
    } finally {
      delete process.env.OPERATOR_RUNTIME_CONNECTION_MODE;
      await client.stopProductionRuntime();
      if (runtimePid) {
        let live = false;
        try { process.kill(runtimePid, 0); live = true; } catch (error) { if (error.code !== 'ESRCH') throw error; }
        assert.equal(live, false, 'owned Runtime must stop before temporary home cleanup');
      }
    }
  }
} finally {
  restoreEnvironment();
  assert.equal(path.dirname(path.resolve(root)), parent);
  assert.ok(path.basename(root).startsWith('execution-settings-launch-'));
  await rm(root, { recursive: true, force: true });
}
  console.log('[execution-settings-launch] normal trial editable with safe save/restart; legacy/dedicated/explicit-fixed/attached readonly; metadata only, no model or GPU workload');
