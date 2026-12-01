import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createAgentRuntime } from '../client-runtime/agent-runtime.mjs';
import { createCommandJournal, executeCommand } from '../client-runtime/command-journal.mjs';
import { createMissionProjectState } from '../client-runtime/mission-project-state.mjs';
import { normalizeMissionBudgetMs } from '../client-runtime/mission-state-shapes.mjs';
import { createWorkflowCommandPolicy } from '../client-runtime/application/workflow-command-policy.mjs';
import { createReferencePreparationCommands } from '../client-runtime/application/reference-preparation-command.mjs';
import { createReferencePreparationService } from '../client-runtime/application/reference-preparation-service.mjs';
import { createReferencePreparationRoutes } from '../client-runtime/server/reference-preparation-routes.mjs';
import { createRunService } from '../client-runtime/application/run-service.mjs';
import { createRunRoutes } from '../client-runtime/server/run-routes.mjs';
import { readJson } from '../client-runtime/server/http.mjs';
import { freezeSemanticSnapshot, semanticSourceDigest, semanticTestSpecDigest } from '../client-runtime/semantic-snapshot.mjs';
import { fixedOperatorProfiles, isFixedOperatorMission } from '../client-runtime/fixed-operator-profiles.mjs';
import { PERFORMANCE_BASELINE_POLICY, renderPerformanceBaselineEntrypoints } from '../client-runtime/performance-baseline.mjs';

// Real loopback HTTP, journal, domain creation, Agent Runtime and projection.
// The injected Provider only writes a declared CPU fixture. No Python code,
// model, hardware backend or remote network request is executed.
const home = await mkdtemp(path.join(os.tmpdir(), 'reference-preparation-integration-'));
const missionId = 'MIS_REFERENCE_PREPARATION';
const at = new Date().toISOString();
const baselineEnvironment = { backendId: 'cpu', packages: { torch: '2.6.0' } };
const performanceBaseline = { kind: 'framework', providerId: 'pytorch', library: 'PyTorch', entrypoint: 'torch.add',
  repository: 'https://github.com/pytorch/pytorch', revision: null, version: '2.6.0', implementationLanguage: 'pytorch-python',
  reason: 'The public add operator implements the frozen elementwise y[i] = x[i] + 1 contract.' };
const baselineProvider = { id: 'pytorch', library: 'PyTorch', module: 'torch', repository: performanceBaseline.repository,
  distribution: 'torch', version: '2.6.0', target: 'cpu', entrypoints: ['torch.add'], implementationLanguage: 'pytorch-python', adapter: 'tensor' };
const runPy = [
  '# Independent reference fixture; never executed by this test.',
  'import torch', '',
  'def get_inputs():', '    return {"x": [1.0, 2.0]}', '',
  'def reference(inputs):', '    return [value + 1.0 for value in inputs["x"]]', '',
  'def _baseline_arguments(inputs):', '    return ((inputs["x"], 1), {})', '',
  'def _baseline_output(output, inputs, args, kwargs):', '    return output', '',
  renderPerformanceBaselineEntrypoints(performanceBaseline, baselineProvider), '',
  'def get_test_cases():', '    return [{"name": "minimal", "inputs": get_inputs()}]', '',
  'def get_benchmark_inputs(profile="primary"):', '    return get_inputs()', '',
].join('\n');
const semanticDraft = { operator: 'fixture_add_one',
  inputs: [{ name: 'x', dtype: 'float32', shape: ['N'], layout: 'contiguous' }],
  outputs: [{ name: 'y', dtype: 'float32', shape: ['N'], layout: 'contiguous' }],
  math: { formula: 'y[i] = x[i] + 1' }, invariants: ['Preserve shape and dtype.'] };
const explicitSpec = {
  schemaVersion: 'operator-studio.test-spec/v1',
  generation: { owner: 'baseline-materializer-agent', source: 'authoritative-semantics', deterministic: true, seed: 7 },
  correctness: { requestedCases: 24, requiredCategories: ['minimal', 'representative', 'boundary', 'ragged'],
    atol: 0.001, rtol: 0.001, requireNamedCases: true, toleranceScope: 'output-dtype',
    tensors: { inputs: semanticDraft.inputs, outputs: semanticDraft.outputs } },
  benchmark: { requiredProfiles: ['primary', 'small', 'boundary'], primaryProfile: 'primary', warmup: 50, repeats: 200,
    settleTolerance: 0.02, maxSettlements: 8, metrics: ['p50_us', 'p95_us', 'min_us', 'max_us'],
    shapes: [['primary', 32], ['small', 8], ['boundary', 33]].map(([name, n]) => ({ name, dims: { N: n }, inputShapes: { x: [n] } })) },
};
const clocks = state => ({ missionBudgetStartedAt: state.missionBudgetStartedAt,
  roundBudget: state.iterationStats.roundBudget, round: state.iterationStats.round,
  agent: state.agent, benchmark: state.benchmark, runHistory: state.runHistory });
const expectedInput = state => ({ requestId: 'request_1', expectedSemanticDigest: state.semanticSnapshot.digest,
  expectedSnapshotVersion: state.semanticSnapshot.version, expectedTestSpecDigest: semanticTestSpecDigest(state.testMatrix.testSpec) });
const confirmationInput = state => ({ expectedRunId: state.baseline.materializer.runId,
  expectedRunPyDigest: semanticSourceDigest(state.baseline.materializer.result.runPy),
  expectedSemanticDigest: state.baseline.materializer.preparation.binding.expectedSemanticDigest,
  expectedSnapshotVersion: state.baseline.materializer.preparation.binding.expectedSnapshotVersion });

const harness = async (name, { losePreparedReceipt = false, losePreparedStateSave = false, claimNaiveAsFramework = false } = {}) => {
  const root = path.join(home, name);
  await mkdir(root, { recursive: true });
  const domain = createMissionProjectState({ rootDir: root, workspaceDir: path.join(root, 'workspace'),
    workspaceDirForMission: id => path.join(root, id, 'workspace'), missionSourceDirFor: id => path.join(root, id, 'sources') });
  const created = domain.normalizeMissionState({ missions: [], projects: [], activeMissionId: null,
    activeProjectId: null, stateVersion: 9, commandJournalSeq: 0 });
  domain.createMission(created, { title: 'Only a computation request', goal: 'Generate an implementation of y[i] = x[i] + 1.',
    operator: 'fixture_add_one', repository: path.join(root, 'repository'), hardware: ['CPU'], executionMode: 'generate-only',
    implementation: { id: 'pytorch-python' }, missionPaused: true, missionBudgetMs: 2400000,
    sourcePolicy: { mode: 'agent-flexible', strictZeroSource: false, webResearchEnabled: false,
      allowSemanticFallback: false, referencePreparation: 'agent-semantic-v1' },
    semanticDraft, testMatrix: { environments: ['CPU'], stages: ['Correctness', 'Full Benchmark'],
      correctnessCases: 24, warmup: 50, repeats: 200, settleTolerance: 0.02, maxSettlements: 8, testSpec: explicitSpec } }, { missionId });
  const owner = created.missions.find(item => item.id === missionId);
  owner.semanticSnapshot = structuredClone(freezeSemanticSnapshot(owner.semanticSnapshot, { now: at }));
  created.semanticSnapshot = structuredClone(owner.semanticSnapshot);
  domain.projectActiveMission(created);
  const file = path.join(root, 'state.json');
  await writeFile(file, JSON.stringify(created));
  const loadState = async () => JSON.parse(await readFile(file, 'utf8'));
  let stateSaveLost = false;
  const persistState = async state => {
    if (losePreparedStateSave && !stateSaveLost) {
      stateSaveLost = true;
      throw new Error('injected lost prepared-state save');
    }
    domain.projectActiveMission(state);
    state.stateVersion = Number(state.stateVersion || 0) + 1;
    await writeFile(file, JSON.stringify(state));
    return structuredClone(state);
  };
  const calls = { provider: 0, candidate: 0, target: 0, preflight: 0, cancel: 0, inventory: 0 };
  let environment = structuredClone(baselineEnvironment);
  let currentRun = null, terminal = false;
  const client = {
    describe: async () => ({ installed: true, loggedIn: true, version: 'CPU fixture' }),
    start: async args => {
      calls.provider++;
      currentRun = args;
      assert.equal(args.missionId, missionId);
      assert.equal(args.additionalDirectories.length, 0);
      assert.equal(args.sandboxMode, 'workspace-write');
      assert.deepEqual(JSON.parse(args.environment.OPERATOR_AGENT_ROOTS), { workspace: path.resolve(args.workspace) });
      assert.match(args.goal, /Do NOT submit tests/);
      assert.match(args.goal, /y\[i\] = x\[i\] \+ 1/);
      assert.match(args.goal, /Performance baseline policy: open-source-first-v2/);
      assert.match(args.goal, /"performanceBaselinePolicy":"open-source-first-v2"/);
      assert.match(args.goal, /Keep reference\(inputs\) as an independent/);
      assert.match(args.goal, /performanceBaseline/);
      const state = await loadState();
      assert.deepEqual(state.testMatrix.testSpec, explicitSpec, 'The Provider receives the original frozen test matrix.');
      const claimedRunPy = claimNaiveAsFramework
        ? runPy.replace('return _baseline_performance(inputs)', 'return reference(inputs)') : runPy;
      if (claimNaiveAsFramework) assert.notEqual(claimedRunPy, runPy, 'The fixture must tamper with the admitted performance wrapper.');
      await writeFile(path.join(args.workspace, 'run.py'), claimedRunPy);
      await writeFile(path.join(args.workspace, 'materializer-report.json'), JSON.stringify({ summary: 'CPU fixture reference',
        testSpec: state.testMatrix.testSpec, assumptions: [], unsupported: [], sourceFiles: [], performanceBaseline }));
      return { runId: args.runId, startedAt: at, threadId: 'fixture_thread' };
    },
    readRun: async () => ({ runId: currentRun.runId, missionId, status: terminal ? 'completed' : 'running',
      completedAt: terminal ? at : null, resourceRelease: { confirmed: terminal, status: terminal ? 'confirmed' : 'active' } }),
    readEvents: async () => [], eventText: event => event.item?.text || '',
    cancel: async () => { calls.cancel++; return { status: 'cancel_requested', resourceRelease: { confirmed: false, status: 'pending' } }; },
  };
  const runtime = createAgentRuntime({ mode: 'codex-cli', codexClient: client, codexWorkspace: root });
  const originalJournal = createCommandJournal({ filePath: path.join(root, 'journal.jsonl') });
  let receiptLost = false;
  const journal = losePreparedReceipt ? { ...originalJournal, patch: async (seq, fields) => {
    if (!receiptLost && fields.status === 'prepared') { receiptLost = true; throw new Error('injected lost preparation receipt'); }
    return originalJournal.patch(seq, fields);
  } } : originalJournal;
  const registry = { ...createReferencePreparationCommands({ agentRuntime: runtime,
    readBaselineEnvironment: async ({ state, mission }) => {
      calls.inventory++;
      assert.equal(state.activeMissionId, missionId);
      assert.equal(mission.id, missionId);
      return structuredClone(environment);
    },
    artifactDirForMission: () => path.join(root, 'artifacts'), mkdir, path, newId: () => `${name}_${calls.provider + 1}`, now: () => at }),
    // This CPU effect proves the original Run Service reaches its existing
    // journal entry only after confirmation. Candidate generation quality is
    // outside this fixture; no alternate product workflow is implemented.
    runs: { tracksEffects: true, keyFor: () => 'candidate_start',
      prepare: async ({ body, runEffect }) => runEffect(async () => {
        calls.candidate++;
        assert.equal(body.startDraft, true);
        return { payload: { runId: 'candidate_fixture' }, result: { runId: 'candidate_fixture' } };
      }),
      apply: (state, payload) => { state.agent = { ...state.agent, runId: payload.runId, status: 'running', startedAt: at }; },
    } };
  const preparation = createReferencePreparationService({ loadState, persistState, executeCommand, journal, registry, now: () => at });
  const policy = createWorkflowCommandPolicy({ normalizeMissionBudgetMs, now: () => new Date(at) });
  const runs = createRunService({ loadState, persistState, executeCommand, journal, registry, agentRuntime: runtime,
    buildRuntimePreflight: async () => { calls.preflight++; return { ready: true, workspace: path.join(root, 'workspace') }; },
    assertTargetReady: async () => { calls.target++; }, guardMutation: policy.guardMutation,
    assertMissionIntent() {}, isStrictZeroSourceMission: () => false, isFixedOperatorMission,
    selectResearchBaselineSource: () => null, missionState: domain, nowMs: () => Date.parse(at) });
  const json = (response, status, body) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(body)); };
  const routes = [createReferencePreparationRoutes({ json, readJson, referencePreparation: preparation }), createRunRoutes({ json, readJson, runs })];
  const server = createServer(async (request, response) => {
    try {
      for (const route of routes) if (await route({ request, response, url: new URL(request.url, 'http://127.0.0.1') })) return;
      json(response, 404, { code: 'NOT_FOUND' });
    } catch (error) { json(response, error.status || 500, { code: error.code || null, message: error.message }); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const request = async (action, body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/missions/${missionId}/${action}`, {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body), signal: AbortSignal.timeout(15000) });
    return { status: response.status, body: await response.json() };
  };
  const project = async () => {
    const state = await loadState();
    const result = await runtime.projectState(state);
    return persistState(result.state);
  };
  return { calls, request, loadState, persistState, originalJournal, runtime,
    setEnvironment: value => { environment = structuredClone(value); },
    release: () => { terminal = true; }, project,
    close: async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); } };
};
const assertRefusedUnchanged = async (fixture, action, body, status = 409, code = null) => {
  const before = await fixture.loadState();
  const result = await fixture.request(action, body);
  assert.equal(result.status, status, result.body.message);
  if (code) assert.equal(result.body.code, code);
  assert.deepEqual(await fixture.loadState(), before, 'A refused request cannot mutate persisted draft state.');
  return result;
};
const complete = async fixture => {
  const before = await fixture.loadState();
  const result = await fixture.request('reference/prepare', expectedInput(before));
  assert.equal(result.status, 202, result.body.message);
  const started = await fixture.loadState();
  assert.equal(started.baseline.materializer.runId, result.body.runId);
  assert.deepEqual(clocks(started), clocks(before), 'Preparation never starts candidate or Mission clocks.');
  fixture.release();
  const completed = await fixture.project();
  assert.equal(completed.baseline.materializer.status, 'completed');
  assert.equal(completed.baseline.materializer.resourceRelease.confirmed, true);
  assert.deepEqual(clocks(completed), clocks(before));
  return completed;
};

try {
  const fixture = await harness('happy');
  try {
    const initial = await fixture.loadState();
    const input = expectedInput(initial);
    await assertRefusedUnchanged(fixture, 'reference/prepare', { ...input, confirmed: true }, 400, 'REFERENCE_PREPARATION_INPUT_INVALID');
    await assertRefusedUnchanged(fixture, 'reference/prepare', { ...input, expectedSemanticDigest: `sha256:${'a'.repeat(64)}` }, 409, 'REFERENCE_PREPARATION_STALE');
    assert.equal(fixture.calls.provider, 0);
    assert.equal(fixture.calls.inventory, 0, 'Rejected external requests do not probe or replace baseline sources.');
    const started = await fixture.request('reference/prepare', input);
    assert.equal(started.status, 202, started.body.message);
    assert.match(started.body.runId, /^reference_/);
    assert.equal(fixture.calls.provider, 1);
    const prepared = await fixture.loadState();
    assert.equal(prepared.baseline.materializer.preparation.binding.performanceBaselinePolicy, PERFORMANCE_BASELINE_POLICY);
    assert.equal(prepared.baseline.source.performanceBaselinePolicy, PERFORMANCE_BASELINE_POLICY);
    assert.equal(fixture.calls.inventory, 1, 'A fresh preparation reads installed packages once before freezing selection.');
    const selection = prepared.baseline.materializer.preparation.binding.performanceBaselineSelection;
    assert.equal(selection.target, 'cpu');
    assert.ok(selection.providers.some(provider => provider.id === 'pytorch' && provider.version === '2.6.0'
      && provider.entrypoints.includes('torch.add')), 'The host freezes an available provider for the original operator semantics.');
    assert.deepEqual(prepared.baseline.source.performanceBaselineSelection, selection);
    const preparationJournal = (await fixture.originalJournal.readAll())[0];
    assert.equal(preparationJournal.intent.preparation.binding.performanceBaselinePolicy, PERFORMANCE_BASELINE_POLICY);
    assert.equal(preparationJournal.intent.source.performanceBaselinePolicy, PERFORMANCE_BASELINE_POLICY);
    assert.equal(preparationJournal.payload.materializer.source.performanceBaselinePolicy, PERFORMANCE_BASELINE_POLICY);
    assert.deepEqual(preparationJournal.intent.preparation.binding.performanceBaselineSelection, selection);
    assert.deepEqual(preparationJournal.intent.source.performanceBaselineSelection, selection);
    assert.deepEqual(preparationJournal.payload.materializer.source.performanceBaselineSelection, selection);
    assert.deepEqual(preparationJournal.intent.preparation.snapshot, initial.semanticSnapshot);
    assert.deepEqual(preparationJournal.intent.preparation.testSpec, initial.testMatrix.testSpec);
    const duplicate = await fixture.request('reference/prepare', input);
    assert.equal(duplicate.status, 202, duplicate.body.message);
    assert.equal(duplicate.body.runId, started.body.runId);
    assert.equal(fixture.calls.provider, 1, 'A repeated request cannot start another materializer.');
    assert.equal(fixture.calls.inventory, 1, 'An idempotent request cannot discover and select another baseline.');
    assert.equal((await fixture.originalJournal.readAll()).length, 1);
    const pending = await fixture.project();
    assert.ok(['running', 'cancel_requested'].includes(pending.baseline.materializer.status));
    assert.equal(pending.baseline.materializer.resourceRelease.confirmed, false);
    assert.equal(pending.baseline.materializer.result, null, 'Files written by an active Provider are not an admitted result.');
    await assertRefusedUnchanged(fixture, 'reference/confirm', { expectedRunId: started.body.runId,
      expectedRunPyDigest: semanticSourceDigest(runPy), expectedSemanticDigest: input.expectedSemanticDigest,
      expectedSnapshotVersion: input.expectedSnapshotVersion });
    fixture.release();
    const completed = await fixture.project();
    assert.equal(completed.baseline.materializer.status, 'completed');
    assert.equal(completed.baseline.materializer.resourceRelease.confirmed, true);
    assert.equal(completed.baseline.materializer.result.runPy, runPy, 'The reported source is admitted without rewriting its bytes.');
    assert.deepEqual(completed.baseline.materializer.result.report.performanceBaseline, performanceBaseline);
    assert.equal(completed.baseline.materializer.result.source.performanceBaselinePolicy, PERFORMANCE_BASELINE_POLICY);
    assert.deepEqual(completed.baseline.materializer.result.source.performanceBaselineSelection, selection);
    assert.deepEqual(clocks(completed), clocks(initial));
    assert.equal(completed.baseline.status, 'missing');
    assert.equal(completed.baseline.evidence, null);
    assert.deepEqual({ candidate: fixture.calls.candidate, target: fixture.calls.target, preflight: fixture.calls.preflight },
      { candidate: 0, target: 0, preflight: 0 }, 'Legacy prepare-only requests do not automatically start main execution.');
    const confirm = confirmationInput(completed);
    await assertRefusedUnchanged(fixture, 'reference/confirm', { ...confirm, expectedRunPyDigest: `sha256:${'f'.repeat(64)}` });
    await assertRefusedUnchanged(fixture, 'reference/confirm', { ...confirm, expectedSnapshotVersion: 99 });
    const accepted = await fixture.request('reference/confirm', confirm);
    assert.equal(accepted.status, 200, accepted.body.message);
    const confirmed = await fixture.loadState();
    assert.deepEqual(accepted.body.semanticSnapshot, confirmed.semanticSnapshot);
    assert.deepEqual(accepted.body.baseline, confirmed.baseline);
    assert.equal(confirmed.baseline.materializer.preparation.confirmation.confirmed, true);
    assert.equal(confirmed.baseline.status, 'missing');
    assert.equal(confirmed.baseline.evidence, null);
    assert.deepEqual(clocks(confirmed), clocks(initial));
    assert.deepEqual(confirmed.testMatrix, initial.testMatrix);
    assert.deepEqual(confirmed.semanticSnapshot.semanticContract, initial.semanticSnapshot.semanticContract);
    assert.deepEqual(confirmed.semanticSnapshot.testSpec, initial.semanticSnapshot.testSpec);
    assert.equal(confirmed.semanticSnapshot.version, initial.semanticSnapshot.version + 1);
    assert.equal(confirmed.semanticSnapshot.correctnessContract.oracleDigest, semanticSourceDigest(runPy));
    assert.equal(confirmed.semanticSnapshot.benchmarkContract.baselineDigest, semanticSourceDigest(runPy));
    assert.equal(confirmed.baseline.oracleRunPy, runPy);
    assert.deepEqual(confirmed.baseline.materializer.result.report.performanceBaseline, performanceBaseline);
    assert.deepEqual(confirmed.baseline.materializer.preparation.snapshot, initial.semanticSnapshot);
    const confirmAgain = await fixture.request('reference/confirm', confirm);
    assert.equal(confirmAgain.status, 200);
    assert.deepEqual(await fixture.loadState(), confirmed, 'An identical confirmation is idempotent.');
    const run = await fixture.request('runs', { startDraft: true });
    assert.equal(run.status, 202, run.body.message);
    assert.equal(run.body.runId, 'candidate_fixture');
    assert.equal(fixture.calls.candidate, 1);
    assert.equal(fixture.calls.provider, 1);
    assert.equal((await fixture.loadState()).missionBudgetStartedAt, at, 'Only the explicit original Run entry starts the main clock.');
  } finally { await fixture.close(); }

  const replay = await harness('frozen_selection_replay', { losePreparedStateSave: true });
  try {
    const initial = await replay.loadState(), input = expectedInput(initial);
    assert.equal((await replay.request('reference/prepare', input)).status, 500);
    assert.deepEqual(await replay.loadState(), initial, 'A failed save retains the original Mission state.');
    const entry = (await replay.originalJournal.readAll())[0];
    assert.equal(entry.status, 'prepared');
    assert.equal(replay.calls.provider, 1);
    assert.equal(replay.calls.inventory, 1);
    const frozenSelection = entry.intent.preparation.binding.performanceBaselineSelection;
    replay.setEnvironment({ backendId: 'local-ascend910b', packages: { torch_npu: '9.0.0', torch: '2.9.0' } });
    const result = await replay.request('reference/prepare', input);
    assert.equal(result.status, 202, result.body.message);
    const restored = await replay.loadState();
    assert.equal(restored.baseline.materializer.runId, entry.payload.materializer.runId);
    assert.deepEqual(restored.baseline.materializer.preparation.binding.performanceBaselineSelection, frozenSelection);
    assert.deepEqual(restored.baseline.source.performanceBaselineSelection, frozenSelection);
    assert.deepEqual(restored.testMatrix, initial.testMatrix);
    assert.deepEqual(restored.semanticSnapshot, initial.semanticSnapshot);
    assert.deepEqual(clocks(restored), clocks(initial));
    assert.equal(replay.calls.inventory, 1, 'Prepared replay never reads the changed environment or selects new sources.');
    assert.equal(replay.calls.provider, 1, 'Prepared replay applies the original receipt without starting another Provider.');
    replay.release();
    const completed = await replay.project();
    assert.equal(completed.baseline.materializer.status, 'completed');
    assert.equal(completed.baseline.materializer.result.runPy, runPy);
    assert.deepEqual(completed.baseline.materializer.result.report.performanceBaseline, performanceBaseline);
  } finally { await replay.close(); }

  const directStart = await harness('ready_reference_direct_start');
  try {
    const completed = await complete(directStart);
    assert.equal(completed.baseline.materializer.preparation.confirmation, null);
    const started = await directStart.request('runs', { startDraft: true });
    assert.equal(started.status, 202, started.body.message);
    const state = await directStart.loadState();
    assert.equal(state.baseline.materializer.runId, completed.baseline.materializer.runId);
    assert.equal(state.baseline.oracleRunPy, runPy);
    assert.deepEqual(state.semanticSnapshot.semanticContract, completed.semanticSnapshot.semanticContract);
    assert.deepEqual(state.testMatrix, completed.testMatrix);
    assert.equal(state.baseline.materializer.preparation.confirmation.confirmed, true);
    assert.equal(directStart.calls.provider, 1, 'The existing ready reference is reused without another materializer.');
    assert.equal(directStart.calls.candidate, 1);
  } finally { await directStart.close(); }

  const falseSource = await harness('framework_source_claim_without_wrapper', { claimNaiveAsFramework: true });
  try {
    const initial = await falseSource.loadState();
    const started = await falseSource.request('reference/prepare', { ...expectedInput(initial), continueOnReady: true });
    assert.equal(started.status, 202, started.body.message);
    falseSource.release();
    const failed = await falseSource.project();
    assert.equal(failed.baseline.materializer.status, 'failed');
    assert.equal(failed.baseline.materializer.error.code, 'BASELINE_PERFORMANCE_SOURCE_INVALID');
    assert.equal(failed.baseline.materializer.result, null, 'A false framework claim does not create a ready reference.');
    assert.equal(failed.baseline.materializer.resourceRelease.confirmed, true);
    assert.equal(failed.baseline.oracleRunPy, null);
    assert.equal(failed.baseline.status, 'missing');
    assert.equal(failed.baseline.evidence, null);
    assert.deepEqual(failed.testMatrix, initial.testMatrix);
    assert.deepEqual(failed.semanticSnapshot, initial.semanticSnapshot);
    assert.deepEqual(clocks(failed), clocks(initial));
    await assertRefusedUnchanged(falseSource, 'reference/confirm', { expectedRunId: started.body.runId,
      expectedRunPyDigest: semanticSourceDigest(runPy), expectedSemanticDigest: initial.semanticSnapshot.digest,
      expectedSnapshotVersion: initial.semanticSnapshot.version });
    await assertRefusedUnchanged(falseSource, 'runs', { startDraft: true }, 400, 'REFERENCE_CONFIRMATION_INPUT_INVALID');
    assert.deepEqual({ provider: falseSource.calls.provider, candidate: falseSource.calls.candidate,
      target: falseSource.calls.target, preflight: falseSource.calls.preflight },
    { provider: 1, candidate: 0, target: 0, preflight: 0 }, 'A rejected materializer result cannot continue into main execution.');
  } finally { await falseSource.close(); }

  for (const mode of ['source', 'spec', 'semantics', 'bytes']) {
    const fixture = await harness(`drift_${mode}`);
    try {
      const completed = await complete(fixture), original = confirmationInput(completed);
      const changed = structuredClone(completed);
      const owner = changed.missions.find(item => item.id === missionId);
      if (mode === 'source') changed.baseline.source.path = owner.baseline.source.path = 'different-source.py';
      if (mode === 'spec') { changed.testMatrix.testSpec.correctness.requestedCases++; owner.testMatrix.testSpec = structuredClone(changed.testMatrix.testSpec); }
      if (mode === 'semantics') {
        const next = structuredClone(changed.semanticSnapshot);
        next.semanticContract.math.formula = 'y[i] = x[i] + 2'; next.digest = null;
        changed.semanticSnapshot = structuredClone(freezeSemanticSnapshot(next));
        owner.semanticSnapshot = structuredClone(changed.semanticSnapshot);
      }
      if (mode === 'bytes') changed.baseline.materializer.result.runPy = owner.baseline.materializer.result.runPy = `${runPy}# changed after review\n`;
      await fixture.persistState(changed);
      await assertRefusedUnchanged(fixture, 'reference/confirm', original);
      assert.equal(fixture.calls.provider, 1);
      assert.equal(fixture.calls.candidate, 0);
    } finally { await fixture.close(); }
  }

  const unknown = await harness('unknown', { losePreparedReceipt: true });
  try {
    const initial = await unknown.loadState(), input = expectedInput(initial);
    assert.equal((await unknown.request('reference/prepare', input)).status, 500);
    assert.equal(unknown.calls.provider, 1);
    assert.deepEqual(await unknown.loadState(), initial);
    const entry = (await unknown.originalJournal.readAll())[0];
    assert.equal(entry.status, 'preparing'); assert.equal(entry.effectStarted, true);
    await assertRefusedUnchanged(unknown, 'reference/prepare', input, 409, 'COMMAND_EFFECT_OUTCOME_UNKNOWN');
    await assertRefusedUnchanged(unknown, 'reference/prepare', { ...input, requestId: 'new_request' }, 409, 'COMMAND_PENDING_RECOVERY');
    assert.equal(unknown.calls.provider, 1, 'A lost receipt never authorizes a blind provider retry.');
  } finally { await unknown.close(); }

  for (const mode of ['existing', 'fixed']) {
    const fixture = await harness(`unavailable_${mode}`);
    try {
      const state = await fixture.loadState(), owner = state.missions.find(item => item.id === missionId);
      if (mode === 'existing') owner.sourceFiles = [{ path: 'oracle.py', role: 'oracle' }];
      else owner.operatorProfile = structuredClone(fixedOperatorProfiles[0]);
      await fixture.persistState(state);
      await assertRefusedUnchanged(fixture, 'reference/prepare', expectedInput(await fixture.loadState()), 409, 'REFERENCE_PREPARATION_UNAVAILABLE');
      assert.equal(fixture.calls.provider, 0);
      assert.equal(fixture.calls.inventory, 0, 'User-provided and fixed references are refused before automatic source discovery.');
      assert.equal((await fixture.originalJournal.readAll()).length, 0);
    } finally { await fixture.close(); }
  }
  console.log('[reference-preparation-integration] loopback HTTP, frozen v2 backend/provider inventory and prepared replay, canonical source admission, false library claim refusal, legacy confirmation, direct Run reference binding, source/spec drift and unknown-effect refusal passed; CPU fixture only');
} finally {
  assert.ok(path.resolve(home).startsWith(`${path.resolve(os.tmpdir())}${path.sep}`));
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
