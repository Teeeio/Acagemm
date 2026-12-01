import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { applyExecutionSettingsEnvironment, executionSettingsDisabledReason } from '../client-runtime/execution-settings.mjs';
import { resolvePythonExecutable } from '../client-runtime/platform-runtime.mjs';

// Execute the real client entry and identity/Python readers with CPU ports. No
// Runtime, CLI, provider or device process can start in this isolated context.
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = await readFile(path.join(rootDir, 'tools/local-c500-tester/production-api.mjs'), 'utf8');
const saveStart = source.indexOf('export const saveExecutionSettings = async');
const saveEnd = source.indexOf('export const inspectExecutionSettings', saveStart);
assert.ok(saveStart >= 0 && saveEnd > saveStart);
const saveSource = source.slice(saveStart, saveEnd).replace('export const', 'const');
const identitySource = source.match(/export const executionRuntimeIdentityMatches = [\s\S]*?;\r?\n/u)?.[0].replace('export const', 'const');
const selectedSource = source.match(/const matchesSelectedExecutionRuntime = [\s\S]*?\r?\n\}\);/u)?.[0];
const doctorSource = source.match(/const doctorPython = [^\r\n]+/u)?.[0];
const referenceSource = source.match(/const assertReferenceExecutionReady = async [\s\S]*?\r?\n\};/u)?.[0];
const ensureSource = source.match(/export const ensureProductionRuntime = async [\s\S]*?\r?\n\};/u)?.[0].replace('export const', 'const');
const healthStart = source.indexOf('  let current = await health();', source.indexOf('const ensureProductionRuntimeInternal'));
const healthEnd = source.indexOf('  if (!current) {', healthStart);
const healthSource = source.slice(healthStart, healthEnd);
assert.ok(identitySource && selectedSource && doctorSource && referenceSource && ensureSource && healthStart > 0 && healthEnd > healthStart);
assert.doesNotMatch(saveSource, /stopProductionRuntime|refreshAgentLaunchEnvironment|spawn|process\.env/u);

const oldPython = path.join(rootDir, 'cpu-fixture', 'old-python.exe');
const newPython = path.join(rootDir, 'cpu-fixture', 'new-python.exe');
const initialEnvironment = { OPERATOR_TEST_BACKEND: 'local-shared-gpu', OPERATOR_EXECUTION_BACKEND: 'generate-only',
  OPERATOR_GPU_PYTHON: oldPython, OPERATOR_EXECUTION_CONFIG_DIGEST: 'sha256:old', OPERATOR_HARDWARE_DISABLED: '0',
  OPERATOR_RUNTIME_MODE: 'claude-code', CLAUDE_COMMAND: 'fixture-claude', ANTHROPIC_MODEL: 'fixture-model' };
const globalEnvironment = { ...process.env };

const createFixture = () => {
  const calls = [];
  let response, failure, replyDelay, healthDelay, healthCount = 0;
  const runtime = { __bridge: { pid: 13579, executionConfigurationDigest: 'sha256:old' },
    testBackend: { kind: 'local-shared-gpu', hardwareDisabled: false } };
  let subject;
  const context = vm.createContext({ rootDir, resolvePythonExecutable, executionSettingsDisabledReason,
    // The real module and its contract share one realm. Recreate that plain
    // input here when crossing from the isolated VM to the actual helper.
    applyExecutionSettingsEnvironment: (environment, input) => applyExecutionSettingsEnvironment(environment, JSON.parse(JSON.stringify(input))),
    initialEnvironment: { ...initialEnvironment }, oldPython,
    inputError: (message, code) => Object.assign(new Error(message), { code }),
    validateRuntime: current => {
      calls.push('ensure');
      assert.equal(subject.matchesRuntime(current), true, 'next ensure accepts the current effective digest');
      return current;
    },
    health: async () => {
      healthCount++;
      const snapshot = { ...runtime, __bridge: { ...runtime.__bridge } };
      const delayed = healthDelay; healthDelay = null;
      if (delayed) { delayed.enter(); await delayed.wait; }
      return snapshot;
    },
    api: { patch: async (route, body) => {
      calls.push({ route, body });
      if (failure) throw failure;
      if (response.hotApplySupported && response.application.status === 'applied') {
        runtime.__bridge.executionConfigurationDigest = response.effective.configurationDigest;
      }
      if (replyDelay) { replyDelay.enter(); await replyDelay.wait; }
      return { executionSettings: response };
    } },
  });
  vm.runInContext(`let agentLaunchEnvironment = initialEnvironment;
    let executionLaunchSettings = {backendId: 'generate-only', pythonExecutable: oldPython};
    let executionConfigurationDigest = 'sha256:old';
    let executionConfigurationApplication = null, agentConfigurationApplication = null;
    ${identitySource}\n${selectedSource}\n${doctorSource}\n${referenceSource}\n${saveSource}\n${ensureSource}
    const ensureProductionRuntimeInternal = async () => { ${healthSource}\nreturn validateRuntime(current); };
    globalThis.subject = {saveExecutionSettings, ensureProductionRuntime, matchesRuntime: matchesSelectedExecutionRuntime, doctorPython,
      assertReferenceExecutionReady, read: () => ({environment: agentLaunchEnvironment, settings: executionLaunchSettings,
        digest: executionConfigurationDigest, applicationPending: Boolean(executionConfigurationApplication)})};`, context);
  subject = context.subject;
  const delay = () => {
    let enter, release;
    const entered = new Promise(resolve => { enter = resolve; });
    const wait = new Promise(resolve => { release = resolve; });
    return { entered, wait, enter, release };
  };
  return { subject, calls, runtime, reply: value => { response = value; failure = null; }, reject: error => { failure = error; },
    delayReply: () => (replyDelay = delay()), delayNextHealth: () => (healthDelay = delay()), healthCount: () => healthCount };
};

{
  const fixture = createFixture();
  const body = { settings: { backendId: 'local-shared-gpu', pythonExecutable: oldPython }, expectedRevision: 2 };
  const reply = { settings: body.settings, revision: 3, hotApplySupported: true, application: { status: 'applied' },
    effective: { backendId: 'local-shared-gpu', pythonExecutable: newPython, hardwareDisabled: false, configurationDigest: 'sha256:new' } };
  fixture.reply(reply);
  assert.equal(await fixture.subject.saveExecutionSettings(body), reply);
  const current = fixture.subject.read();
  assert.equal(current.settings.backendId, 'local-shared-gpu');
  assert.equal(current.settings.pythonExecutable, newPython, 'the applied effective Python wins over the requested spelling');
  assert.equal(current.digest, 'sha256:new');
  assert.equal(current.environment.OPERATOR_EXECUTION_CONFIG_DIGEST, 'sha256:new');
  assert.equal(fixture.subject.doctorPython(), newPython, 'Doctor immediately uses the applied Python');
  for (const name of ['OPERATOR_RUNTIME_MODE', 'CLAUDE_COMMAND', 'ANTHROPIC_MODEL', 'OPERATOR_HARDWARE_DISABLED']) {
    assert.equal(current.environment[name], initialEnvironment[name], `${name} stays unchanged`);
  }
  await fixture.subject.saveExecutionSettings(body);
  assert.equal(fixture.runtime.__bridge.pid, 13579);
  assert.deepEqual(fixture.calls.map(call => typeof call === 'string' ? call : call.route),
    ['ensure', '/api/execution-settings', 'ensure', '/api/execution-settings']);
}

for (const reply of [
  { hotApplySupported: true, application: { status: 'pending', reason: 'Backend A is occupied.' } },
  { restartRequired: true },
]) {
  const fixture = createFixture();
  const settings = { backendId: 'local-shared-gpu', pythonExecutable: newPython };
  fixture.reply({ ...reply, settings, effective: { ...settings, configurationDigest: 'sha256:pending' } });
  await fixture.subject.saveExecutionSettings({ settings, expectedRevision: 2 });
  assert.equal(fixture.subject.read().digest, 'sha256:old', 'pending/legacy preferences do not change the live cache');
  assert.equal(fixture.subject.doctorPython(), oldPython);
  assert.equal(fixture.subject.matchesRuntime(fixture.runtime), true);
}

{
  const fixture = createFixture();
  const settings = { backendId: 'generate-only', pythonExecutable: '' };
  fixture.reply({ settings, hotApplySupported: true, application: { status: 'applied' },
    effective: { ...settings, hardwareDisabled: false, configurationDigest: 'sha256:generate' } });
  await fixture.subject.saveExecutionSettings({ settings, expectedRevision: 2 });
  assert.equal(fixture.subject.read().environment.OPERATOR_GPU_PYTHON, undefined, 'empty Python removes the old override');
  await assert.rejects(fixture.subject.assertReferenceExecutionReady({}), error => {
    assert.equal(error.code, 'EXECUTION_GENERATE_ONLY');
    assert.match(error.message, /选择本机 GPU 并保存应用/u);
    assert.doesNotMatch(error.message, /重开/u);
    return true;
  });
}

{
  const fixture = createFixture();
  fixture.reject(Object.assign(new Error('Backend busy'), { code: 'OPERATOR_TEST_BACKEND_BUSY' }));
  await assert.rejects(fixture.subject.saveExecutionSettings({ settings: { backendId: 'generate-only', pythonExecutable: newPython }, expectedRevision: 2 }),
    { code: 'OPERATOR_TEST_BACKEND_BUSY' });
  assert.equal(fixture.subject.read().digest, 'sha256:old');
  assert.equal(fixture.subject.doctorPython(), oldPython);
  assert.equal(fixture.subject.read().applicationPending, false, 'failed save clears its application barrier');
  await fixture.subject.ensureProductionRuntime();
}

{
  const fixture = createFixture();
  const delayedHealth = fixture.delayNextHealth();
  let earlyRefreshFinished = false, laterRefreshFinished = false;
  const earlyRefresh = fixture.subject.ensureProductionRuntime().then(value => { earlyRefreshFinished = true; return value; });
  await delayedHealth.entered;
  const settings = { backendId: 'local-shared-gpu', pythonExecutable: newPython };
  fixture.reply({ settings, hotApplySupported: true, application: { status: 'applied' },
    effective: { ...settings, configurationDigest: 'sha256:new' } });
  const delayedReply = fixture.delayReply();
  const saving = fixture.subject.saveExecutionSettings({ settings, expectedRevision: 2 });
  await delayedReply.entered;
  assert.equal(fixture.subject.read().digest, 'sha256:old', 'server applied before its HTTP response reaches the client');
  delayedHealth.release();
  const laterRefresh = fixture.subject.ensureProductionRuntime().then(value => { laterRefreshFinished = true; return value; });
  await new Promise(resolve => setImmediate(resolve));
  assert.equal(earlyRefreshFinished, false, 'refresh already inside health waits for the application receipt');
  assert.equal(laterRefreshFinished, false, 'new refresh waits before entering identity comparison');
  delayedReply.release();
  await Promise.all([saving, earlyRefresh, laterRefresh]);
  assert.equal(fixture.subject.read().applicationPending, false);
  assert.equal(fixture.subject.read().digest, 'sha256:new');
  assert.equal(fixture.subject.doctorPython(), newPython);
  assert.equal(fixture.runtime.__bridge.pid, 13579);
  assert.ok(fixture.healthCount() >= 4, 'preexisting refresh rereads health after the application');
}
assert.deepEqual({ ...process.env }, globalEnvironment, 'client hot apply never modifies global process.env');
console.log('[execution-settings-hot-apply-client] applied/pending/legacy/failure caches, concurrent refresh barrier, unchanged Runtime identity, immediate Doctor Python and generate-only guidance passed; CPU ports only');
