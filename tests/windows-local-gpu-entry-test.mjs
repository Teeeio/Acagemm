import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { readFile, readdir } from 'node:fs/promises';
import { parseArguments, createTrialEnvironment, withBundledNodePath } from '../scripts/windows-trial/trial.mjs';
import { applyExecutionSettingsEnvironment } from '../client-runtime/execution-settings.mjs';
import { applyAgentSettingsEnvironment } from '../client-runtime/agent-settings.mjs';

test('one default start mode and maintenance check reject old modes and unsupported shell arguments', () => {
  assert.deepEqual(parseArguments(['start']), { mode: 'start', snapshot: false });
  assert.deepEqual(parseArguments(['start', '--snapshot']), { mode: 'start', snapshot: true });
  assert.deepEqual(parseArguments(['check']), { mode: 'check', snapshot: false });
  assert.deepEqual(parseArguments([]), { mode: 'start', snapshot: false });
  assert.deepEqual(parseArguments(['--snapshot']), { mode: 'start', snapshot: true });
  for (const args of [['local-gpu'], ['local-gpu', '--snapshot'], ['codex'], ['demo'], ['start', '--model', 'anything'],
    ['start', '--snapshot', '--snapshot'], ['start', ';'], ['start&payload'], ['check', '--snapshot'], ['--gpu'], ['start', '--hardware-enabled']])
    assert.throws(() => parseArguments(args), /用法/u);
});

test('unified start defaults to generate-only without freezing hardware and preserves the original home, port and interpreter', () => {
  const root = path.resolve('entry fixture & quoted ! name');
  const environment = { ACAGEMM_TRIAL_HOME: path.resolve('persistent home & !'), ACAGEMM_TRIAL_PORT: '4298',
    OPERATOR_HARDWARE_DISABLED: '0', OPERATOR_EXECUTION_BACKEND: 'local-shared-gpu', OPERATOR_RUNTIME_CONNECTION_MODE: 'attach-only',
    Path: 'C:\\Existing Tools;C:\\NODE', PATH: 'C:\\existing tools;D:\\Other', OPERATOR_GPU_PYTHON: 'F:\\CUDA venv\\python.exe' };
  const before = { ...environment };
  const start = createTrialEnvironment({ mode: 'start', environment, root });
  for (const mode of ['start', 'check']) {
    const trial = createTrialEnvironment({ mode, environment, root });
    assert.equal(trial.environment.OPERATOR_HARDWARE_DISABLED, mode === 'check' ? '1' : '0', mode);
    assert.equal(trial.environment.OPERATOR_EXECUTION_BACKEND, 'generate-only', mode);
    assert.equal(Object.hasOwn(trial.environment, 'OPERATOR_RUNTIME_CONNECTION_MODE'), false);
    assert.equal(trial.home, start.home);
  }
  const gpu = createTrialEnvironment({ mode: 'start', environment: { ...environment, OPERATOR_HARDWARE_DISABLED: '1', OPERATOR_EXECUTION_BACKEND: 'generate-only' }, root });
  assert.equal(gpu.environment.OPERATOR_HARDWARE_DISABLED, '0');
  assert.equal(gpu.environment.OPERATOR_EXECUTION_BACKEND, 'generate-only');
  assert.equal(gpu.environment.OPERATOR_TEST_BACKEND, 'local-shared-gpu');
  assert.equal(gpu.home, start.home);
  for (const key of ['LOCAL_C500_API_PORT', 'LOCAL_C500_TESTER_HOME', 'OPERATOR_STORAGE_ROOT', 'OPERATOR_DATA_DIR', 'OPERATOR_RUNTIME_DIR', 'OPERATOR_TEST_QUEUE_FILE'])
    assert.equal(gpu.environment[key], start.environment[key], key);
  assert.equal(gpu.environment.OPERATOR_GPU_PYTHON, environment.OPERATOR_GPU_PYTHON, 'Startup does not silently choose a different interpreter.');
  const ordinary = createTrialEnvironment({ mode: 'start', environment: { ...environment, OPERATOR_HARDWARE_DISABLED: '1' }, root });
  assert.equal(ordinary.environment.OPERATOR_HARDWARE_DISABLED, '0', 'The unified entry permits explicit TUI GPU configuration.');
  assert.equal(ordinary.environment.OPERATOR_EXECUTION_BACKEND, 'generate-only', 'A new user still starts without live testing.');
  const savedExecution = applyExecutionSettingsEnvironment(ordinary.environment, { backendId: 'local-shared-gpu', pythonExecutable: environment.OPERATOR_GPU_PYTHON });
  assert.equal(savedExecution.OPERATOR_EXECUTION_BACKEND, 'local-shared-gpu');
  assert.equal(savedExecution.OPERATOR_HARDWARE_DISABLED, '0', 'Saved GPU preferences can take effect without switching the entry.');
  const savedAgent = applyAgentSettingsEnvironment(savedExecution, { mode: 'codex-cli', claudeModel: '', codexModel: 'example-model', codexReasoningEffort: '' });
  assert.equal(savedAgent.OPERATOR_RUNTIME_MODE, 'codex-cli');
  assert.equal(savedAgent.LOCAL_C500_TESTER_HOME, start.home);
  assert.equal(savedAgent.LOCAL_C500_API_PORT, start.environment.LOCAL_C500_API_PORT);
  assert.deepEqual(environment, before);
  assert.throws(() => createTrialEnvironment({ mode: 'start', environment: { ACAGEMM_TRIAL_PORT: '4298 & payload' }, root }), /端口/u);
  for (const mode of ['local-gpu', 'codex', 'demo', 'start;payload']) assert.throws(() => createTrialEnvironment({ mode, environment, root }), /不支持/u);
});

test('only start.cmd is distributed and calls quoted bundled Node with no arbitrary forwarding', async () => {
  const templates = await readdir(new URL('../scripts/windows-trial/', import.meta.url));
  assert.deepEqual(templates.filter(name => name.endsWith('.cmd')), ['start.cmd']);
  const cmd = await readFile(new URL('../scripts/windows-trial/start.cmd', import.meta.url), 'utf8');
  assert.match(cmd, /setlocal DisableDelayedExpansion/u);
  assert.match(cmd, /^"%~dp0runtime\\node\.exe" "%~dp0trial\.mjs" start$/mu);
  assert.doesNotMatch(cmd, /%\*|powershell|cmd\s+\/c/iu);
  assert.match(cmd, /exit \/b %trial_exit%/u);
  const builder = await readFile(new URL('../scripts/package-windows-trial.mjs', import.meta.url), 'utf8');
  assert.match(builder, /for \(const name of \['trial\.mjs', 'start\.cmd', '使用说明\.txt'\]\)/u);
  assert.doesNotMatch(builder, /'(?:local-gpu|start-codex|demo|check)\.cmd'/u);
  const projected = withBundledNodePath({ Path: 'C:\\Tools;C:\\Node', PATH: 'c:\\tools;D:\\Other' }, 'C:\\Node');
  assert.equal(Object.keys(projected).filter(key => key.toLowerCase() === 'path').length, 1);
  assert.deepEqual(projected.PATH.split(';'), ['C:\\Node', 'C:\\Tools', 'D:\\Other']);
});
