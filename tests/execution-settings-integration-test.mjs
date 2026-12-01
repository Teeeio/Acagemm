import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createExecutionSettingsStore, resolveExecutionSettingsLaunch } from '../client-runtime/execution-settings-store.mjs';
import { createExecutionSettingsService } from '../client-runtime/application/execution-settings-service.mjs';
import { createExecutionSettingsRoutes } from '../client-runtime/server/execution-settings-routes.mjs';
import { createReferencePreparationService } from '../client-runtime/application/reference-preparation-service.mjs';
import { createReferencePreparationRoutes } from '../client-runtime/server/reference-preparation-routes.mjs';
import { createMissionProjectState } from '../client-runtime/mission-project-state.mjs';
import { freezeSemanticSnapshot, semanticTestSpecDigest } from '../client-runtime/semantic-snapshot.mjs';
import { buildReferencePreparationSource, REFERENCE_PREPARATION_SCHEMA, REFERENCE_PREPARATION_BUDGET_MS } from '../client-runtime/reference-preparation.mjs';
import { readJson } from '../client-runtime/server/http.mjs';

// Real settings storage, HTTP and reference orchestration. CPU metadata ports
// are explicit fixtures: they do not import Torch, probe a GPU, install packages,
// start/restart a Runtime, or call a model/Provider.
const root = await mkdtemp(path.join(os.tmpdir(), 'execution-settings-integration-'));
const initial = { backendId: 'generate-only', pythonExecutable: '' };
const cpuPython = path.join(root, 'cpu-only', 'python.exe');
const cudaPython = path.join(root, 'cuda-build', 'python.exe');
const capabilities = { hardwareDisabled: false, disabledReason: null,
  implementedLanguages: ['pytorch-python'], qualificationLanguages: ['pytorch-python'] };
const candidates = [{ label: 'CPU metadata fixture', pythonExecutable: cpuPython }, { label: 'CUDA-build metadata fixture', pythonExecutable: cudaPython }];
const inspection = (pythonExecutable = cudaPython, cudaBuild = true, error = null) => ({ pythonExecutable, pythonVersion: '3.12.fixture',
  torch: { installed: true, version: 'fixture', cudaVersion: cudaBuild ? 'fixture-CUDA' : null, cudaBuild },
  triton: { installed: false, version: null }, compiler: { available: false, path: null }, metadataOnly: true, error });
const readBytes = async file => readFile(file).catch(error => { if (error.code === 'ENOENT') return null; throw error; });
const currentMissionBytes = JSON.stringify({ stateVersion: 37, activeMissionId: 'MIS_RETAINED',
  missions: [{ id: 'MIS_RETAINED', missionBudgetStartedAt: '2026-10-25T10:00:00.000Z',
    iterationStats: { roundBudget: { startedAt: '2026-10-25T10:00:00.000Z', deadlineAt: '2026-10-25T10:08:00.000Z' } } }],
  agent: { runId: 'retained-agent-run', status: 'running' } });

const settingsHarness = async (name, options = {}) => {
  const home = path.join(root, name); await mkdir(home);
  const file = path.join(home, 'execution-settings.json'), missionFile = path.join(home, 'runtime-state.json');
  await writeFile(missionFile, currentMissionBytes);
  const store = createExecutionSettingsStore({ file });
  const effective = { ...initial, hardwareDisabled: false, configurationDigest: null, ...(options.effective || {}) };
  const calls = { inspect: 0, discover: 0 }, inspected = [];
  const service = createExecutionSettingsService({ store, effective,
    disabledReason: options.disabledReason ?? null, capabilities: { ...capabilities, ...(options.capabilities || {}) },
    inspect: async body => { calls.inspect++; inspected.push(structuredClone(body));
      return options.inspection ? options.inspection(body) : inspection(body.pythonExecutable || cudaPython); },
    discover: async () => { calls.discover++; return candidates; } });
  const json = (response, status, body) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(body)); };
  const route = createExecutionSettingsRoutes({ json, readJson, executionSettings: service });
  const server = createServer(async (request, response) => {
    try { if (!await route({ request, response, url: new URL(request.url, 'http://127.0.0.1') })) json(response, 404, { code: 'NOT_FOUND' }); }
    catch (error) { json(response, error.status || 500, { code: error.code || null, message: error.message }); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const request = async (method = 'GET', body, suffix = '') => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/execution-settings${suffix}`, {
      method, signal: AbortSignal.timeout(5000), ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) });
    return { status: response.status, body: await response.json() };
  };
  return { home, file, missionFile, service, store, effective, calls, inspected, request,
    assertMissionUnchanged: async () => assert.equal(await readFile(missionFile, 'utf8'), currentMissionBytes),
    close: async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } };
};
const unchangedRefusal = async (fixture, method, body, suffix = '', status = null) => {
  const before = await readBytes(fixture.file), result = await fixture.request(method, body, suffix);
  if (status === null) assert.ok(result.status >= 400, `Expected refusal: ${JSON.stringify(result.body)}`);
  else assert.equal(result.status, status, JSON.stringify(result.body));
  assert.deepEqual(await readBytes(fixture.file), before, 'A rejected operation retains exact settings bytes.');
  await fixture.assertMissionUnchanged();
  return result;
};

try {
  const configured = await settingsHarness('settings-http');
  try {
    const read = await configured.request(); assert.equal(read.status, 200);
    const first = read.body.executionSettings;
    assert.deepEqual(first.settings, initial); assert.equal(first.revision, 0);
    assert.deepEqual(first.effective, configured.effective); assert.equal(first.restartRequired, false); assert.equal(first.editable, true);
    assert.deepEqual(first.candidates, candidates); assert.deepEqual(first.capabilities, capabilities);
    assert.equal(await readBytes(configured.file), null); assert.equal(configured.calls.inspect, 0, 'Reading settings never qualifies or inspects a GPU.');
    await assert.rejects(configured.service.assertForMission({ executionMode: 'iterate', implementation: { language: 'pytorch-python' } }),
      error => error.code === 'EXECUTION_BACKEND_GENERATION_ONLY');
    await configured.service.assertForMission({ executionMode: 'generate-only' });
    assert.equal(configured.calls.inspect, 0, 'Unconfigured and generate-only admission do not inspect Python.');
    const inspected = await configured.request('POST', { pythonExecutable: '' }, '/inspect');
    assert.equal(inspected.status, 200); assert.equal(inspected.body.inspection.metadataOnly, true);
    assert.equal(inspected.body.inspection.torch.cudaBuild, true); assert.equal(inspected.body.inspection.triton.installed, false);
    assert.equal(await readBytes(configured.file), null, 'Inspecting metadata cannot save settings.');
    const saved = await configured.request('PATCH', { settings: { backendId: 'local-shared-gpu', pythonExecutable: '' }, expectedRevision: 0 });
    assert.equal(saved.status, 200, JSON.stringify(saved.body));
    const pending = saved.body.executionSettings;
    assert.deepEqual(pending.settings, { backendId: 'local-shared-gpu', pythonExecutable: cudaPython }, 'Automatic Python selection stores the inspected canonical executable.');
    assert.deepEqual(pending.effective, configured.effective, 'A current Runtime never hot-switches to GPU after save.');
    assert.equal(pending.restartRequired, true); assert.equal(pending.revision, 1);
    assert.deepEqual(JSON.parse(await readFile(configured.file, 'utf8')), { schemaVersion: 1, revision: 1, settings: pending.settings });
    assert.equal(pending.capabilities.qualificationLanguages.includes('pytorch-python'), true);
    assert.equal(pending.capabilities.implementedLanguages.includes('triton'), false, 'Missing Triton remains visible independently of PyTorch GPU settings.');
    await configured.assertMissionUnchanged();
    const inspectionCount = configured.calls.inspect;
    await unchangedRefusal(configured, 'PATCH', { settings: initial, expectedRevision: 0 }, '', 409);
    assert.equal(configured.calls.inspect, inspectionCount, 'Stale revisions are refused before metadata work.');
    for (const body of [null, [], {}, { settings: initial }, { settings: initial, expectedRevision: '1' },
      { settings: { ...initial, unknown: true }, expectedRevision: 1 }, { settings: initial, expectedRevision: 1, applyNow: true },
      { settings: { backendId: 'local-shared-gpu', pythonExecutable: 'relative-python.exe' }, expectedRevision: 1 }])
      await unchangedRefusal(configured, 'PATCH', body, '', 400);
    await unchangedRefusal(configured, 'POST', { pythonExecutable: '', probeGpu: true }, '/inspect', 400);
    await unchangedRefusal(configured, 'POST', {}, '/inspect', 400);
    const missing = await configured.request('POST', {}); assert.equal(missing.status, 404);
    const generic = await configured.request('PATCH', { settings: initial, expectedRevision: 1 });
    assert.equal(generic.status, 200); assert.equal(generic.body.executionSettings.revision, 2);
    assert.equal(generic.body.executionSettings.restartRequired, false);
    assert.equal(configured.calls.inspect, inspectionCount, 'Generate-only configuration needs no Python or metadata inspection.');
    await configured.assertMissionUnchanged();
  } finally { await configured.close(); }

  const cpu = await settingsHarness('cpu-python', { inspection: body => inspection(body.pythonExecutable || cpuPython, false) });
  try {
    const inspected = await cpu.request('POST', { pythonExecutable: cpuPython }, '/inspect');
    assert.equal(inspected.status, 200); assert.equal(inspected.body.inspection.torch.cudaBuild, false);
    await unchangedRefusal(cpu, 'PATCH', { settings: { backendId: 'local-shared-gpu', pythonExecutable: cpuPython }, expectedRevision: 0 });
    assert.equal((await cpu.service.read()).revision, 0); assert.equal(await cpu.store.read(), null);
  } finally { await cpu.close(); }
  const metadataError = await settingsHarness('metadata-error', { inspection: body => inspection(body.pythonExecutable || cudaPython, true,
    { code: 'PYTHON_METADATA_UNAVAILABLE', message: 'Fixture metadata query failed.' }) });
  try { await unchangedRefusal(metadataError, 'PATCH', { settings: { backendId: 'local-shared-gpu', pythonExecutable: cudaPython }, expectedRevision: 0 }); }
  finally { await metadataError.close(); }
  const disabled = await settingsHarness('disabled-hardware', { effective: { hardwareDisabled: true },
    capabilities: { hardwareDisabled: true, disabledReason: 'Host hardware execution is disabled.' },
    inspection: () => { throw new Error('Hardware-disabled GPU save must refuse before inspecting Python metadata.'); } });
  try {
    const onlyGeneration = await disabled.request('PATCH', { settings: initial, expectedRevision: 0 });
    assert.equal(onlyGeneration.status, 200); assert.equal(disabled.calls.inspect, 0);
    await unchangedRefusal(disabled, 'PATCH', { settings: { backendId: 'local-shared-gpu', pythonExecutable: cudaPython }, expectedRevision: 1 });
    assert.equal(disabled.calls.inspect, 0); assert.equal((await disabled.service.read()).effective.hardwareDisabled, true);
  } finally { await disabled.close(); }
  const readOnly = await settingsHarness('read-only', { disabledReason: 'Pinned Runtime configuration.' });
  try {
    const document = (await readOnly.request()).body.executionSettings;
    assert.equal(document.editable, false); assert.equal(document.restartRequired, false);
    await unchangedRefusal(readOnly, 'PATCH', { settings: initial, expectedRevision: 0 }, '', 403);
    assert.equal(readOnly.calls.inspect, 0);
  } finally { await readOnly.close(); }
  const oldRuntime = await settingsHarness('old-gpu-runtime', { effective: { backendId: 'local-shared-gpu', pythonExecutable: cpuPython } });
  try {
    const saved = await oldRuntime.request('PATCH', { settings: { backendId: 'local-shared-gpu', pythonExecutable: cudaPython }, expectedRevision: 0 });
    assert.equal(saved.status, 200); assert.equal(saved.body.executionSettings.restartRequired, true);
    assert.equal(saved.body.executionSettings.effective.pythonExecutable, cpuPython);
    const inspections = oldRuntime.calls.inspect;
    await assert.rejects(oldRuntime.service.assertForMission({ executionMode: 'iterate', implementation: { language: 'pytorch-python' } }),
      error => error.code === 'EXECUTION_CONFIGURATION_PENDING_RESTART');
    assert.equal(oldRuntime.calls.inspect, inspections, 'A saved new environment cannot run through the old Python.');
    await oldRuntime.assertMissionUnchanged();
  } finally { await oldRuntime.close(); }

  const launchHome = path.join(root, 'launch'); await mkdir(launchHome);
  const file = path.join(launchHome, 'execution-settings.json'), store = createExecutionSettingsStore({ file });
  const environment = { OPERATOR_RUNTIME_MODE: 'claude-code', OPERATOR_TEST_BACKEND: 'local-shared-gpu',
    OPERATOR_GPU_PYTHON: cpuPython, OPERATOR_HARDWARE_DISABLED: '1', RETAINED: 'unchanged' };
  const missing = await resolveExecutionSettingsLaunch({ file, environment, rootDir: root });
  assert.equal(missing.environment, environment); assert.equal(missing.configurationDigest, null);
  assert.equal(missing.revision, 0); assert.equal(Object.hasOwn(missing.environment, 'OPERATOR_EXECUTION_CONFIG_DIGEST'), false);
  await store.write({ schemaVersion: 1, revision: 1, settings: { backendId: 'local-shared-gpu', pythonExecutable: cudaPython } });
  const selected = await resolveExecutionSettingsLaunch({ file, environment, rootDir: root });
  assert.equal(selected.environment.OPERATOR_EXECUTION_BACKEND, 'local-shared-gpu');
  assert.equal(selected.environment.OPERATOR_GPU_PYTHON, cudaPython); assert.equal(selected.environment.OPERATOR_HARDWARE_DISABLED, '1');
  assert.equal(selected.environment.RETAINED, 'unchanged'); assert.ok(selected.configurationDigest);
  assert.equal(selected.environment.OPERATOR_EXECUTION_CONFIG_DIGEST, selected.configurationDigest);
  assert.equal(environment.OPERATOR_GPU_PYTHON, cpuPython, 'Launch projection does not mutate the caller environment.');
  await store.write({ schemaVersion: 1, revision: 2, settings: initial });
  const generation = await resolveExecutionSettingsLaunch({ file, environment, rootDir: root });
  assert.equal(generation.environment.OPERATOR_EXECUTION_BACKEND, 'generate-only');
  assert.equal(Object.hasOwn(generation.environment, 'OPERATOR_GPU_PYTHON'), false);
  assert.equal(generation.environment.OPERATOR_HARDWARE_DISABLED, '1');
  const corrupt = '{retained corrupt settings'; await writeFile(file, corrupt);
  await assert.rejects(resolveExecutionSettingsLaunch({ file, environment, rootDir: root }));
  assert.equal(await readFile(file, 'utf8'), corrupt);
  const pinnedEnvironment = { ...environment, OPERATOR_RUNTIME_CONNECTION_MODE: 'attach-only' };
  const pinned = await resolveExecutionSettingsLaunch({ file, environment: pinnedEnvironment, rootDir: root });
  assert.equal(pinned.environment, pinnedEnvironment); assert.equal(pinned.configurationDigest, null);
  assert.equal(await readFile(file, 'utf8'), corrupt, 'A pinned old Runtime ignores preference files without replacing corrupt bytes.');

  // A CUDA-enabled Torch build is metadata, never target qualification. The
  // actual reference service must consult its injected execution-start guard
  // before opening a Provider/command effect for an iterate Mission.
  const makeDraft = executionMode => {
    const domain = createMissionProjectState({ rootDir: root, workspaceDir: path.join(root, 'workspace'),
      workspaceDirForMission: id => path.join(root, id, 'workspace'), missionSourceDirFor: id => path.join(root, id, 'sources') });
    const state = domain.normalizeMissionState({ missions: [], projects: [], activeMissionId: null, activeProjectId: null, stateVersion: 3, commandJournalSeq: 0 });
    domain.createMission(state, { title: 'Execution selection before reference startup', goal: 'Preserve identity semantics.',
      repository: path.join(root, 'repository'), hardware: ['nvidia-gpu'], implementation: { language: 'pytorch-python' }, executionMode,
      missionPaused: true, missionBudgetMs: 2400000, sourceFiles: [{ path: 'run.py', role: 'entrypoint' }],
      sourcePolicy: { mode: 'existing-source-project', referencePreparation: 'agent-semantic-v1', allowSemanticFallback: true },
      semanticDraft: { operator: 'identity', inputs: [{ name: 'x', dtype: 'float32', shape: ['N'], layout: 'contiguous' }],
        outputs: [{ name: 'y', dtype: 'float32', shape: ['N'], layout: 'contiguous' }], math: { formula: 'y=x' } },
      testMatrix: { environments: ['nvidia-gpu'], testSpec: { schemaVersion: 'operator-studio.test-spec/v1', generation: { deterministic: true, seed: 0 },
        correctness: { requestedCases: 24, requiredCategories: ['minimal', 'representative', 'boundary', 'ragged'], atol: 1e-4, rtol: 1e-4 },
        benchmark: { requiredProfiles: ['primary'], primaryProfile: 'primary', warmup: 50, repeats: 200, settleTolerance: 0.02, maxSettlements: 8 } } } }, { missionId: 'MIS_EXECUTION_GUARD' });
    state.missions[0].semanticSnapshot = structuredClone(freezeSemanticSnapshot(state.missions[0].semanticSnapshot));
    state.semanticSnapshot = structuredClone(state.missions[0].semanticSnapshot); domain.projectActiveMission(state);
    return state;
  };
  let qualifiedMetadataInspections = 0;
  const metadataAdmission = createExecutionSettingsService({ store: createExecutionSettingsStore({ file: path.join(root, 'metadata-admission.json') }),
    effective: { backendId: 'local-shared-gpu', pythonExecutable: cudaPython, hardwareDisabled: false }, capabilities,
    discover: async () => candidates, inspect: async () => { qualifiedMetadataInspections++; return inspection(cudaPython); } });
  for (const executionMode of ['iterate', 'generate-only']) for (const attempt of ['first', 'retry']) {
    const state = makeDraft(executionMode), before = structuredClone(state); let guardCalls = 0, commandCalls = 0, persists = 0;
    if (attempt === 'retry') {
      const mission = state.missions[0], at = '2026-10-26T00:00:00.000Z';
      const binding = { schemaVersion: REFERENCE_PREPARATION_SCHEMA, missionId: mission.id, projectId: mission.projectId,
        requestId: 'original_reference_request', runId: 'reference_original', workspace: path.join(root, 'reference_original'),
        commandId: 'cmd_1_prepare-semantic-reference', effectId: 'effect_original_reference', startedAt: at,
        deadlineAt: new Date(Date.parse(at) + REFERENCE_PREPARATION_BUDGET_MS).toISOString(),
        expectedSemanticDigest: state.semanticSnapshot.digest, expectedSnapshotVersion: state.semanticSnapshot.version,
        expectedTestSpecDigest: semanticTestSpecDigest(state.testMatrix.testSpec) };
      const source = buildReferencePreparationSource(mission, binding);
      state.baseline = { ...state.baseline, source, materializer: { status: 'failed', runId: binding.runId, missionId: mission.id,
        materializationDir: binding.workspace, source: structuredClone(source), result: null,
        resourceRelease: { confirmed: true, status: 'confirmed' }, error: { code: 'FIXTURE_REFERENCE_FAILURE' },
        preparation: { schemaVersion: REFERENCE_PREPARATION_SCHEMA, binding, snapshot: structuredClone(state.semanticSnapshot),
          testSpec: structuredClone(state.testMatrix.testSpec), history: [], confirmation: null } } };
      mission.baseline = structuredClone(state.baseline);
      Object.assign(before, structuredClone(state));
    }
    const reference = createReferencePreparationService({ loadState: async () => state, persistState: async next => { persists++; return next; },
      journal: {}, registry: {}, executeCommand: async input => { commandCalls++; return { status: 'applied', state: input.state, result: { runId: 'test-fixture-only' } }; },
      guardExecutionStart: async (loaded, mission) => { guardCalls++; assert.equal(loaded.activeMissionId, mission.id);
        const metadata = await metadataAdmission.assertForMission(mission);
        assert.equal(metadata.metadataOnly, true); assert.equal(metadata.torch.cudaBuild, true);
        assert.equal(Object.hasOwn(metadata, 'ready'), false, 'Python metadata must not claim target qualification.');
        throw Object.assign(new Error('Metadata does not qualify a target.'), { status: 409, code: 'TARGET_QUALIFICATION_REQUIRED' }); } });
    const route = createReferencePreparationRoutes({ referencePreparation: reference, readJson: async request => request.body,
      json: (response, status, payload) => Object.assign(response, { status, payload }) });
    const response = {}, request = { method: 'POST', body: { requestId: 'execution_guard', expectedSemanticDigest: state.semanticSnapshot.digest,
      expectedSnapshotVersion: state.semanticSnapshot.version, expectedTestSpecDigest: semanticTestSpecDigest(state.testMatrix.testSpec) } };
    const operation = () => route({ request, response, url: new URL(`http://memory.local/api/missions/${state.activeMissionId}/reference/prepare`) });
    if (executionMode === 'iterate') {
      await assert.rejects(operation, error => error.code === 'TARGET_QUALIFICATION_REQUIRED');
      assert.equal(guardCalls, 1); assert.equal(commandCalls, 0); assert.equal(persists, 0);
    } else {
      assert.equal(await operation(), true); assert.equal(response.status, 202);
      assert.equal(guardCalls, 0, 'Generation-only reference preparation skips the GPU execution guard.');
      assert.equal(commandCalls, 1);
    }
    assert.deepEqual(state, before, 'Reference startup admission never modifies the loaded Mission or original clocks.');
  }
  assert.equal(qualifiedMetadataInspections, 2, 'Only the two iterate attempts consult metadata before the independent target guard.');
  console.log('[execution-settings-integration] real HTTP/store, metadata-only CUDA-build admission, pending restart, disabled/CPU/refusal integrity, launch identity and reference pre-effect guard passed; no GPU/model/install');
} finally {
  assert.ok(path.resolve(root).startsWith(`${path.resolve(os.tmpdir())}${path.sep}`));
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
