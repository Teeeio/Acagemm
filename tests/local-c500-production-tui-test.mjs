import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';
import { renderDashboardSnapshot } from '../tools/local-c500-tester/tui-state.mjs';
import { Dashboard } from '../tools/local-c500-tester/components/Dashboard.mjs';
import { reconcileLocalTaskSnapshot } from '../client-runtime/local-c500-service-client.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (relative) => readFile(path.join(root, relative), 'utf8');

const [tui, tuiApp, tuiState, topologyComponent, activityComponent, terminalScreen, productionApi, server, runtimeAdvance, runtimeStatePipeline, candidateActions, validationActions, strictSourceAutopilot, candidateBaselineAutopilot, systemRoutes, backend, runner, hardwareMockE2e, hardwareMockContract, runtimeRegistry, codexClient, packageJson] = await Promise.all([
  read('tools/local-c500-tester/tui.mjs'),
  read('tools/local-c500-tester/app.mjs'),
  read('tools/local-c500-tester/tui-state.mjs'),
  read('tools/local-c500-tester/components/WorkflowTopology.mjs'),
  read('tools/local-c500-tester/components/WorkflowActivityIndicator.mjs'),
  read('tools/local-c500-tester/terminal-screen.mjs'),
  read('tools/local-c500-tester/production-api.mjs'),
  read('client-runtime/local-server.mjs'),
  read('client-runtime/application/runtime-advance-service.mjs'),
  read('client-runtime/application/runtime-state-pipeline-service.mjs'),
  read('client-runtime/application/autopilot-candidate-action-service.mjs'),
  read('client-runtime/application/autopilot-validation-service.mjs'),
  read('client-runtime/application/autopilot-strict-source-service.mjs'),
  read('client-runtime/application/autopilot-candidate-baseline-service.mjs'),
  read('client-runtime/server/system-routes.mjs'),
  read('client-runtime/local-c500-service-client.mjs'),
  read('tools/local-c500-runner.py'),
  read('scripts/e2e-agent-runtime-hardware-mock.mjs'),
  read('scripts/hardware-mock-e2e-contract.mjs'),
  read('client-runtime/agent-runtime/registry.mjs'),
  read('client-runtime/codex-client.mjs'),
  read('package.json').then(JSON.parse),
]);
const profiles = await import('../client-runtime/fixed-operator-profiles.mjs');
assert.deepEqual(profiles.tuiOperatorProfiles.map((profile) => profile.id), ['paged-mqa-logits-triton-v01', 'flash-mla-decode-triton-v01']);
assert.match(tuiApp, /createMissionDraft/);
assert.doesNotMatch(tui, /from ['"](?:react|ink)['"]/);
assert.match(tui, /await import\('\.\/app\.mjs'\)/);
assert.match(productionApi, /示例模式只允许发布两个完整 v0\.1 C550 Profile/);
assert.match(productionApi, /TUI_PROFILE_NOT_PUBLISHABLE/);
assert.match(productionApi, /C550_STACK/);
assert.match(productionApi, /checkC550Smoke/);

for (const source of [tui, tuiApp, tuiState, productionApi]) {
  assert.doesNotMatch(source, /workflow-entry\.mjs|candidate-agent\.mjs|local-c500-adapter\.mjs/);
}
assert.doesNotMatch(tui, /cli\.mjs|runIterationLoop|mission['"]\s*,\s*['"]loop/);
assert.doesNotMatch(tuiApp, /cli\.mjs|runIterationLoop|mission['"]\s*,\s*['"]loop/);
assert.doesNotMatch(tui, /input === 'q' \|\| key\.escape/);
assert.doesNotMatch(tuiApp, /input === 'q' \|\| key\.escape/);
assert.match(tuiApp, /resolveDashboardCommand/);
assert.match(tuiApp, /promptExistingRuntime/);
assert.match(tui, /--reuse-existing/);
assert.match(tui, /--replace-existing/);
assert.match(tuiApp, /reconcileOperationSnapshot/);
assert.match(tuiState, /activeMissionId/);
assert.match(tuiState, /task\.payload\?\.missionId/);
assert.match(tuiState, /deriveWorkflowTopology/);
assert.match(topologyComponent, /CurrentStep/);
assert.doesNotMatch(topologyComponent, /borderStyle/, 'workflow view is borderless');
assert.match(topologyComponent, /最近候选/);
assert.doesNotMatch(topologyComponent, /WORKFLOW_SPINNER_FRAMES|setInterval/);
assert.match(activityComponent, /WORKFLOW_SPINNER_FRAMES/);
assert.match(activityComponent, /WORKFLOW_SPINNER_INTERVAL_MS = 160/);
assert.match(activityComponent, /clearInterval/);
assert.match(activityComponent, /流程运行中/);
assert.match(tuiApp, /createTerminalScreenSession/);
assert.match(tuiApp, /waitUntilExit/);
assert.match(tuiApp, /restoreScreen/);
assert.match(tuiApp, /patchConsole:\s*false/);
assert.match(terminalScreen, /\?1049h/);
assert.match(terminalScreen, /\?1049l/);
assert.match(productionApi, /\/api\/projects/);
assert.match(productionApi, /\/api\/missions/);
assert.match(productionApi, /\/runs/);
assert.match(productionApi, /MISSION\.md/);
assert.match(productionApi, /await stopMission\(\)/);
assert.match(productionApi, /Do not substitute an unrelated operator or a smoke template/);
assert.doesNotMatch(productionApi, /def get_inputs|vector_add/);
// The spawned runtime must be told which backend to be, not assumed to be C550.
// Dedicated accelerator identity takes precedence; the shared GPU and legacy
// C550 fallbacks retain their existing identities.
assert.match(productionApi, /let expectedBackendKind;/);
const refreshLaunchSource = productionApi.match(/const refreshAgentLaunchEnvironment = async \(\) => \{[\s\S]*?\r?\n\};/)?.[0];
assert.ok(refreshLaunchSource, 'saved launch configuration has an identifiable refresh boundary');
assert.match(refreshLaunchSource, /expectedBackendKind = launchMode\.acceleratorBackendId \|\| \(launchMode\.sharedGpu \? 'local-shared-gpu' : 'local-c500'\)/);
const launchOrder = [];
const savedExecutionEnvironment = { OPERATOR_TEST_BACKEND: 'saved-backend' };
const savedAgentEnvironment = { ...savedExecutionEnvironment, OPERATOR_RUNTIME_MODE: 'saved-agent' };
const refreshed = await vm.runInNewContext(`let launchMode, expectedBackendKind, agentLaunchEnvironment, agentRuntimeMode, executionLaunchSettings, executionConfigurationDigest;\n${refreshLaunchSource}\nrefreshAgentLaunchEnvironment().then(() => ({expectedBackendKind, agentRuntimeMode, executionConfigurationDigest}));`, {
  path, testerHome: 'fixture-home', rootDir: 'fixture-root', process: { env: { OPERATOR_TEST_BACKEND: 'inherited-backend' } },
  async resolveExecutionSettingsLaunch(options) {
    launchOrder.push('execution');
    assert.equal(options.file, path.join('fixture-home', 'data', 'execution-settings.json'));
    assert.equal(options.environment.OPERATOR_TEST_BACKEND, 'inherited-backend');
    assert.equal(options.rootDir, 'fixture-root');
    return { settings: {}, configurationDigest: 'saved-execution-digest', environment: savedExecutionEnvironment };
  },
  async resolveAgentSettingsLaunch(options) {
    launchOrder.push('agent');
    assert.equal(options.environment, savedExecutionEnvironment, 'Agent configuration receives saved execution settings');
    return { environment: savedAgentEnvironment };
  },
  resolveAgentRuntimeMode(environment) { assert.equal(environment, savedAgentEnvironment); return environment.OPERATOR_RUNTIME_MODE; },
  resolveLocalC500LaunchMode(environment) {
    launchOrder.push('mode');
    assert.equal(environment, savedAgentEnvironment, 'backend identity derives from the final saved launch environment');
    return { acceleratorBackendId: environment.OPERATOR_TEST_BACKEND };
  },
});
assert.deepEqual(launchOrder, ['execution', 'agent', 'mode']);
assert.equal(refreshed.expectedBackendKind, 'saved-backend');
assert.equal(refreshed.agentRuntimeMode, 'saved-agent');
assert.equal(refreshed.executionConfigurationDigest, 'saved-execution-digest');
const spawnEnvironmentSource = productionApi.match(/const childEnvironment = \{[\s\S]*?\r?\n  else delete childEnvironment\.OPERATOR_MUXI_DEVICE;/)?.[0];
assert.ok(spawnEnvironmentSource, 'the spawned environment has one inspectable construction boundary');
for (const backendId of ['local-shared-gpu', 'local-c500', 'local-metax-c500', 'local-ascend910b']) {
 for (const autoTick of [undefined, '0', '1']) {
  const inherited = { OPERATOR_MUXI_DEVICE: 'stale-C550', OPERATOR_ASCEND_DEVICE: 'Ascend910B',
    ...(autoTick === undefined ? {} : { OPERATOR_AUTO_TICK: autoTick }) };
  const environment = vm.runInNewContext(`${spawnEnvironmentSource}\nchildEnvironment;`, {
    path, agentLaunchEnvironment: inherited, apiPort: 4000, agentRuntimeMode: 'claude-code', muxiDevice: 'C550',
    expectedBackendKind: backendId, launchMode: { mock: false, simulation: false }, experiment: null,
    testerHome: 'fixture-home', process: { pid: 123, env: {} },
  });
  assert.equal(environment.OPERATOR_TEST_BACKEND, backendId);
  assert.equal(environment.OPERATOR_MUXI_DEVICE, backendId === 'local-c500' ? 'C550' : undefined, 'legacy device cannot relabel a nonlegacy child');
  assert.equal(environment.OPERATOR_ASCEND_DEVICE, 'Ascend910B', 'dedicated target variables are preserved');
  assert.equal(inherited.OPERATOR_MUXI_DEVICE, 'stale-C550', 'child construction does not mutate the parent context');
  assert.equal(environment.OPERATOR_AUTO_TICK, autoTick === '0' ? '0' : '1', 'manual measurement stays manual; normal startup keeps automatic progression');
  assert.equal(inherited.OPERATOR_AUTO_TICK, autoTick, 'child construction preserves the caller auto-tick setting');
 }
}
assert.match(productionApi, /await refreshAgentLaunchEnvironment\(\);/);
assert.match(productionApi, /OPERATOR_TEST_BACKEND:\s*expectedBackendKind/);
assert.match(productionApi, /started\?\.testBackend\?\.kind === expectedBackendKind/);
assert.match(productionApi, /OPERATOR_AUTO_TICK_INTERVAL_MS/);
assert.match(productionApi, /OPERATOR_RUNTIME_OWNER_PID:\s*String\(process\.pid\)/);
assert.match(productionApi, /export const stopProductionRuntime/);
assert.match(productionApi, /OPERATOR_EXISTING_RUNTIME_POLICY/);
assert.match(productionApi, /attachedRuntimePid/);
assert.match(productionApi, /LOCAL_C500_UNRECOGNIZED_RUNTIME/);
assert.match(productionApi, /ownerPid > 0 && ownerPid !== process\.pid/);
assert.match(tui, /await services\.stopProductionRuntime\(\)\.catch/);
assert.match(tuiApp, /await services\.stopProductionRuntime\(\)\.catch/);
assert.match(server, /const runtimeOwnerPid = Number\(process\.env\.OPERATOR_RUNTIME_OWNER_PID/);
assert.match(server, /ownerPid: runtimeOwnerPid \|\| null/);
assert.match(server, /runtimeOwnerPid > 0 && !processAlive\(runtimeOwnerPid\)/);
assert.match(server, /process\.exit\(98\)/);
assert.match(server, /autoTickBusy/);
assert.match(server, /autoTickIntervalMs/);
assert.match(server, /OPERATOR_LOCAL_C500_TIMEOUT_SECONDS \|\| 600/);
// Cancellation now belongs to the task-owned supervisor, not a Runtime-local
// helper name. Its real descendant-tree/restart tests must stay in the release gate.
assert.match(backend, /cancel-request\.json/);
assert.match(backend, /execution-exit\.json/);
assert.match(backend, /taskkill\.exe/);
assert.match(backend, /detached: process\.platform !== 'win32'/);
assert.equal(packageJson.scripts['test:local-c500-recovery'], 'node tests/local-c500-recovery-test.mjs');
assert.equal(packageJson.scripts['test:windows-job-object'], 'node tests/windows-job-object-test.mjs');
const releaseGate = await read('scripts/verify-local-c500-release.mjs');
assert.match(releaseGate, /['"]test:local-c500-recovery['"]/);
assert.match(releaseGate, /['"]test:windows-job-object['"]/);
const confirmedTerminal = {
  status: 'completed', progress: 100, result: { benchmark: [] },
  resourceRelease: { confirmed: true, status: 'confirmed' },
};
for (const status of ['running', 'cancel_requested', 'cancelled', 'failed']) {
  assert.deepEqual(reconcileLocalTaskSnapshot(confirmedTerminal, {
    status, progress: 10, cancelRequested: true, resourceRelease: { confirmed: false },
  }), confirmedTerminal, 'stale progress or cancellation cannot overwrite a confirmed terminal outcome');
}
const cancelling = reconcileLocalTaskSnapshot(
  { status: 'cancel_requested', cancelRequested: true, progress: 60 },
  { status: 'running', cancelRequested: false, progress: 10 },
);
assert.equal(cancelling.status, 'cancel_requested');
assert.equal(cancelling.cancelRequested, true);
assert.equal(cancelling.progress, 60);
assert.match(server, /createSystemRoutes/);
assert.match(systemRoutes, /url\.pathname === '\/api\/health'/);
assert.match(tuiApp, /OPERATOR_TUI_REFRESH_MS/);
assert.match(tui, /if \(args\[0\] === '--snapshot'\)[\s\S]*stopProductionRuntime/);
assert.match(tui, /if \(args\[0\] === 'panel' && args\.includes\('--once'\)\)[\s\S]*stopProductionRuntime/);
assert.match(tui, /if \(args\[0\] === 'doctor'\)[\s\S]*stopProductionRuntime/);
assert.match(tui, /finally \{[\s\S]*stopProductionRuntime/);
assert.match(tuiApp, /finally \{[\s\S]*stopProductionRuntime/);
const simulationEntry = await read('tools/local-c500-tester/simulation.mjs');
const existingRuntimePrompt = await read('tools/local-c500-tester/existing-runtime-prompt.mjs');
const launcher = await read('tools/local-c500-tester/launcher.cjs');
assert.match(simulationEntry, /mkdtemp/);
assert.match(existingRuntimePrompt, /连接旧实例/);
assert.match(existingRuntimePrompt, /停止旧实例/);
assert.match(simulationEntry, /rm\(temporaryHome/);
assert.match(launcher, /operator-studio-simulation-/);
assert.match(launcher, /rmSync\(temporarySimulationHome/);
assert.match(productionApi, /OPERATOR_RUNTIME_MODE:\s*agentRuntimeMode/);
assert.match(productionApi, /OPERATOR_CLAUDE_PERMISSION_MODE:\s*'acceptEdits'/);
assert.match(productionApi, /environment\.OPERATOR_RUNTIME_MODE \|\| 'claude-code'/);
assert.match(productionApi, /inspectRuntimeCapabilities/);
assert.match(productionApi, /executionMode/);
assert.match(hardwareMockE2e, /const runtimeId = argument\('--runtime'/);
assert.match(hardwareMockE2e, /OPERATOR_RUNTIME_MODE = runtimeId/);
assert.match(hardwareMockE2e, /OPERATOR_LOCAL_C500_MOCK = '1'/);
assert.match(hardwareMockE2e, /validateHardwareMockSnapshot/);
assert.match(hardwareMockContract, /currentBest\?\.verified, true/);
assert.match(hardwareMockContract, /every provider run must have exact token usage/);
assert.doesNotMatch(hardwareMockE2e, /runtimeId\s*===\s*['"](?:codex-cli|claude-code)['"]/);
assert.match(runtimeRegistry, /productionWorkflowCapabilities/);
assert.match(runtimeRegistry, /inspectRuntimeCapabilities/);
// The win32 sandbox default is read through the injected `platform` alias
// (options.platform || process.platform) like every other Windows branch in
// the adapter, so tests can exercise the Windows path on any host. Production
// behaviour is unchanged: an unset option falls back to process.platform.
assert.match(codexClient, /OPERATOR_CODEX_WINDOWS_SANDBOX[\s\S]*platform === 'win32' \? 'unelevated'/);
assert.match(productionApi, /mxSmi:\s*launchMode\.sharedGpu \? notApplicable : checkCommand\('mx-smi', \[\]\)/);
assert.doesNotMatch(productionApi, /ixsmi/i);
assert.match(productionApi, /resolveLocalC500LaunchMode/);
assert.doesNotMatch(productionApi, /OPERATOR_LOCAL_C500_MOCK:\s*'1'/);
assert.match(server, /createLocalC500ServiceClient/);
// One product queue wraps the one selected backend with the shared resource
// guard. Mission Agent Runs remain isolated; this wiring adds no per-Mission queue.
assert.equal((server.match(/\bcreateOperatorTestQueue\s*\(/g) || []).length, 1, 'the product must construct exactly one shared test queue');
assert.equal((server.match(/\bconst\s+activeTestServiceClient\s*=/g) || []).length, 1, 'the product must select exactly one active test backend');
const queueConstruction = server.match(/const operatorTestQueue = createOperatorTestQueue\([\s\S]*?\);/)?.[0];
assert.ok(queueConstruction, 'the existing shared queue composition must remain identifiable');
for (const packagesEnabled of [false, true]) {
  const backend = {}, guarded = {};
  let received;
  vm.runInNewContext(queueConstruction, {
    activeTestServiceClient: backend, executionPackageStore: packagesEnabled ? {} : null,
    packageInspectionTimeoutMs: 90_000,
    testResourceGuard: { wrapBackend(value) { assert.equal(value, backend); return guarded; } },
    createOperatorTestQueue(options) { received = options; return {}; },
  });
  assert.equal(received.serviceClient, guarded, 'the queue always wraps the one guarded backend');
  assert.deepEqual(Object.keys(received).sort(), packagesEnabled ? ['serviceClient', 'submitTimeoutMs'] : ['serviceClient']);
  if (packagesEnabled) assert.equal(received.submitTimeoutMs, 90_000, 'package submission reuses the configured inspection allowance');
}
assert.match(server, /const testResourceGuard = createTestResourceGuard\(\{ readTasks: \(\) => operatorTestQueue\.readTasks\(\)/);
assert.match(server, /canUseTestResources:\s*testResourceGuard\.available/);
// Wiring assertions complement the real queue/Agent/Git CPU regressions; those
// behavioral checks must remain registered in the release gate.
for (const [name, file] of [
  ['test:test-resource-guard', 'tests/test-resource-guard-test.mjs'],
  ['test:multi-mission-runtime', 'tests/multi-mission-runtime-test.mjs'],
  ['test:runtime-state-pipeline-service', 'tests/runtime-state-pipeline-service-test.mjs'],
]) {
  assert.equal(packageJson.scripts[name], 'node ' + file);
  assert.ok(releaseGate.includes("'" + name + "'"), name + ' must remain in the release gate');
}
assert.match(server, /createRuntimeStatePipelineService/);
assert.match(server, /pipeline: observeRuntimePorts\('pipeline', runtimeStatePipelineService, \['project', 'advance', 'advanceQueue'\]\)/, 'the one existing pipeline is observed through its exact public ports');
const observeRuntimePortsSource = server.match(/const observeRuntimePorts = \(component, port, methods\) => \{[\s\S]*?\r?\n\};/)?.[0];
assert.ok(observeRuntimePortsSource, 'the timing wrapper must remain identifiable');
for (const runtimeTimingEnabled of [false, true]) {
  const input = {}, extra = {}, result = {}, untouched = () => false;
  let calls = 0, timings = 0;
  const pipeline = { canAdvanceQueue: untouched, project(...args) {
    assert.equal(this, pipeline, 'the observed call must retain the original port receiver');
    assert.equal(args[0], input); assert.equal(args[1], extra);
    calls++; return result;
  } };
  const observed = vm.runInNewContext(observeRuntimePortsSource + '\nobserveRuntimePorts("pipeline", pipeline, ["project", "advance", "advanceQueue"]);', {
    runtimeTimingEnabled, pipeline,
    timedRuntime(stage, value, operation) {
      assert.equal(stage, 'pipeline.project'); assert.equal(value, input);
      timings++; return operation();
    },
  });
  if (!runtimeTimingEnabled) assert.equal(observed, pipeline, 'disabled timing must return the exact original pipeline port');
  assert.equal(observed.canAdvanceQueue, untouched, 'unobserved capabilities stay on the existing pipeline');
  assert.equal(observed.project(input, extra), result);
  assert.equal(calls, 1); assert.equal(timings, runtimeTimingEnabled ? 1 : 0);
}
assert.match(server, /runtimeLifecycleService\.read\(\)/);
assert.match(server, /runtimeLifecycleService\.advance\(options\)/);
assert.match(runtimeStatePipeline, /Object\.freeze\(\{ advance, advanceQueue, canAdvanceQueue, canStartCpuGeneration, project \}\)/, 'the shared pipeline exposes separate observation and guarded advancement');
assert.match(runtimeStatePipeline, /runtimeAdvance\.advance/);
assert.match(runtimeAdvance, /advanceIteration\(automatic\.state, iteration\)/);
assert.match(runtimeAdvance, /autopilot\.advance/);
assert.match(candidateActions, /type:\s*'apply-patch'/);
assert.match(validationActions, /type:\s*'start-benchmark'/);
assert.match(`${strictSourceAutopilot}\n${candidateBaselineAutopilot}`, /baseline_research_started/);
assert.match(`${strictSourceAutopilot}\n${candidateBaselineAutopilot}`, /baseline_source_unresolved/);
assert.match(backend, /kind:\s*acceleratorBackend\?\.id \|\| 'local-c500'/);
assert.match(runner, /shutil\.which\("mx-smi"\)/);
assert.doesNotMatch(runner, /ixsmi/i);
assert.equal(packageJson.scripts['tester:c500'], 'node tools/local-c500-tester/launcher.cjs --backend local-metax-c500');
assert.equal(packageJson.scripts['tester:ascend910b'], 'node tools/local-c500-tester/launcher.cjs --backend local-ascend910b');
assert.equal(packageJson.scripts['tester:c550:legacy'], 'node tools/local-c500-tester/launcher.cjs --backend local-c500');
assert.equal(packageJson.scripts['e2e:agent-runtime-hardware-mock'], 'node scripts/e2e-agent-runtime-hardware-mock.mjs');

const rendered = renderDashboardSnapshot({
  mission: { id: 'MIS_PRODUCTION', title: 'C550 operator optimization', goal: 'minimize latency', status: 'running' },
  state: {
    stage: 'validation',
    missionPaused: false,
    agent: { status: 'executing', phase: '异构验证' },
    iterationStats: { loopStatus: 'running', round: 2 },
    baseline: { status: 'complete', kind: 'pytorch_reference' },
    benchmark: { status: 'running', progress: 50, testTaskId: 'local_c500_TASK' },
    currentBest: { candidateId: 'candidate-01', value: '42 us', improvement: '1.2x' },
    runtimeEvents: [{ id: 'event-1', createdAt: 'now', type: 'operator_test.queued' }],
  },
  health: { testBackend: { kind: 'local-c500', mock: false }, __bridge: { apiUrl: 'http://127.0.0.1:4275' } },
  tasks: [{ taskId: 'local_c500_TASK', status: 'running' }],
});
assert.match(rendered, /^Acagemm\n/);
assert.doesNotMatch(tui, /assertProductionPreflight/);
assert.doesNotMatch(tuiApp, /assertProductionPreflight/);
assert.match(rendered, /MIS_PRODUCTION/);
assert.match(rendered, /local_c500_TASK/);
assert.match(rendered, /pytorch_reference/);
assert.match(rendered, /rounds\s+3/);

assert.doesNotThrow(() => Dashboard({
  snapshot: { state: {}, mission: null, health: null, tasks: null },
  message: 'Connecting to production runtime...',
}));

console.log('local-c500 production TUI architecture test passed');
