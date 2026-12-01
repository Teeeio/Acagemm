import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { createPendingCandidateStore } from '../client-runtime/pending-candidate-store.mjs';
import { createCommandJournal, executeCommand, reconcileCommandJournal, inspectCommandJournal, hashKey } from '../client-runtime/command-journal.mjs';
import { createOperatorTestQueue } from '../client-runtime/operator-test-queue.mjs';
import { createBenchmarkCommands } from '../client-runtime/application/benchmark-command.mjs';
import { createCandidateValidationService } from '../client-runtime/application/candidate-validation-service.mjs';
import { createCandidateValidationRoutes } from '../client-runtime/server/candidate-validation-routes.mjs';
import { createSemanticSnapshot, freezeSemanticSnapshot, createSemanticTaskBinding, semanticTestSpecDigest } from '../client-runtime/semantic-snapshot.mjs';
import { captureCandidateRun, reuseCandidateBaseline } from '../client-runtime/agent-directed-iteration.mjs';
import { normalizeMissionTestMatrix } from '../client-runtime/test-spec.mjs';
import { ensureRoundBudgetStarted, ROUND_BUDGET_MS } from '../client-runtime/round-budget-contract.mjs';
import { baselineMatchesMatrix, missionShapeKeyFor, normalizeBaselineKind, normalizeBaselineSource, resolveBaselineRunPlan } from '../client-runtime/baseline-resolver.mjs';
import { contentDigest } from '../client-runtime/execution-package-contract.mjs';
import { applyOperatorTestSnapshot } from '../client-runtime/operator-test-evidence.mjs';
import { assertPendingTestAdmission, pendingTestInputs } from '../client-runtime/pending-test-contract.mjs';
import { createPendingTestProgressService } from '../client-runtime/application/pending-test-progress-service.mjs';
import { createRuntimeStatePipelineService } from '../client-runtime/application/runtime-state-pipeline-service.mjs';
import { createBenchmarkProjectionService } from '../client-runtime/application/benchmark-projection-service.mjs';
import { createMissionProjectState } from '../client-runtime/mission-project-state.mjs';
import { normalizeMissionBudgetMs } from '../client-runtime/mission-state-shapes.mjs';
import { createWorkflowCommandPolicy } from '../client-runtime/application/workflow-command-policy.mjs';
import { createMissionControlService } from '../client-runtime/application/mission-control-service.mjs';
import { createMissionControlRoutes } from '../client-runtime/server/mission-control-routes.mjs';
import { resourceReleaseBarrier, reconcileResourceRelease } from '../client-runtime/cancellation-contract.mjs';
import { createExecutionPackageStore } from '../client-runtime/execution-package-store.mjs';
import { createBenchmarkPackagePreparer } from '../client-runtime/application/benchmark-package-preparation-service.mjs';
import { SHARED_GPU_PACKAGE_ADAPTER, SHARED_GPU_PACKAGE_PORT } from '../client-runtime/local-shared-gpu-package-adapter.mjs';

// Real immutable files, durable command journal, serialized queue and state
// restart; backend receipts are fixtures, never claimed as hardware evidence.
const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'pending-test-submission-')));
const queues = [];
let sequence = 0;
const unexpected = () => { throw new Error('must not read mutable sources or start generation'); };
const baselineCode = 'def get_inputs(): return 1\ndef run(inputs): return inputs\ndef reference(inputs): return inputs\ndef get_test_cases(): return []\ndef get_benchmark_inputs(): return []\n';
const candidateCode = baselineCode + '# frozen optimization\n';
const nativeMeasurement = { schemaVersion: 'operator-studio.benchmark-measurement/v1',
  timeScope: 'kernel-duration-sum-per-invocation', statistic: 'arithmetic-mean', unit: 'us', backend: 'mcpti' };
const fixture = async ({ roundRemainingMs = null, oraclePath = 'oracle.py', bindReferences = false,
  ordinary = false, sourceFilesAt = 'policy', prepareExecutionPackage = null, native = false } = {}) => {
  const directory = path.join(root, String(++sequence));
  const workspace = path.join(directory, 'workspace');
  const artifacts = path.join(directory, 'artifacts');
  const snapshotFile = path.join(directory, 'state.json');
  await mkdir(workspace, { recursive: true });
  await writeFile(path.join(workspace, 'run.py'), candidateCode);
  await writeFile(path.join(workspace, 'helper.py'), '# original helper\n');
  await writeFile(path.join(workspace, oraclePath), baselineCode);
  const matrix = normalizeMissionTestMatrix({ environments: ['CPU'], stages: ['correctness', 'benchmark'], correctnessCases: 4, warmup: 3, repeats: 10, seed: 0,
    ...(native ? { benchmark: { measurement: nativeMeasurement, warmup: 50, repeats: 200, requiredProfiles: ['small', 'primary', 'large'] } } : {}) });
  const source = { authority: ordinary ? 'user-provided' : 'upstream', kind: 'pytorch_reference', repository: 'fixture-reference', commit: 'fixture-commit', path: ordinary ? oraclePath : 'reference.py', expandedSingleFile: true };
  const sourceFiles = [{ path: 'run.py', role: 'entrypoint' }, { path: 'helper.py', role: 'dependency' }, { path: oraclePath, role: 'oracle' }];
  const mission = { id: `m${sequence}`, title: 'identity', goal: 'reduce latency', operator: 'identity', repository: workspace, projectRoot: directory,
    executionMode: ordinary ? 'iterate' : 'generate-only', hardware: ['CPU'], metric: native ? 'kernel_sum_mean_us' : 'latency_p50', implementation: { id: 'pytorch-python' }, testMatrix: matrix,
    sourcePolicy: ordinary ? { mode: 'existing-source-project', strictZeroSource: false, webResearchEnabled: false } : {} };
  if (sourceFilesAt === 'mission') mission.sourceFiles = sourceFiles;
  else mission.sourcePolicy.sourceFiles = sourceFiles;
  if (bindReferences) mission.baseline = { oracleRunPy: baselineCode };
  mission.semanticSnapshot = freezeSemanticSnapshot(createSemanticSnapshot({ mission, semanticDraft: { operator: 'identity',
    inputs: [{ name: 'x', dtype: 'float32', shape: [1] }], outputs: [{ name: 'y', dtype: 'float32', shape: [1] }], math: { formula: 'y=x' } } }));
  const candidate = { id: 'candidate-1', sourceRunId: 'generation-1', patchDigest: contentDigest('patch'), files: 'run.py' };
  const state = { stateVersion: 0, activeMissionId: mission.id, missions: [mission], stage: 'validation', testMatrix: matrix, patchApplied: true, appliedCandidateId: candidate.id,
    missionPaused: !ordinary, missionBudgetMs: null, missionBudgetStartedAt: null, iterationStats: { round: 0 },
    agent: { runId: 'generation-1', status: 'completed', runtimeKind: 'claude-code', resourceRelease: { confirmed: true }, messages: [] },
    baseline: { required: true, status: 'missing', kind: 'pytorch_reference', source, oracleRunPy: baselineCode,
      sourcePolicy: { requireAuthority: !ordinary, requireSingleFileExpansion: true },
      ...(ordinary ? { materializer: { status: 'completed', mode: 'user-provided-file', runId: null,
        source, result: { runPy: baselineCode, source } } } : {}) },
    benchmark: { status: 'idle' }, currentBest: { candidateId: null, status: 'active' }, decisionReview: { status: 'idle' },
    candidateEvaluations: [candidate], runtimeEvents: [], auditEvents: [], failureRecords: [] };
  ensureRoundBudgetStarted(state, roundRemainingMs === null ? {} : { nowMs: Date.now() - ROUND_BUDGET_MS + roundRemainingMs });
  const store = createPendingCandidateStore({ artifactDirForMission: () => artifacts });
  const freezeCandidateSource = ({ state, mission, candidate }) => store.freeze({ state, mission, candidate, workspace,
    diff: { workspace, changedFiles: ['run.py'], diff: 'patch', digest: candidate.patchDigest, dirty: true } });
  if (!ordinary) state.iterationStats.pendingValidation = await freezeCandidateSource({ state, mission, candidate });
  let failSave = false;
  const persistState = async value => {
    if (failSave) { failSave = false; throw new Error('injected state-save crash'); }
    const next = { ...value, stateVersion: (value.stateVersion || 0) + 1 };
    await writeFile(snapshotFile, JSON.stringify(next)); return next;
  };
  const loadState = async () => JSON.parse(await readFile(snapshotFile, 'utf8'));
  await persistState(state);
  const requests = [];
  let terminal = null;
  let cancelReply = { status: 'cancelled', resourceRelease: { confirmed: true } };
  const cancellationStates = [];
  const queue = createOperatorTestQueue({ filePath: path.join(directory, 'queue.jsonl'), serviceClient: {
    submit: async payload => { requests.push(structuredClone(payload)); return { taskId: `remote-${requests.length}`, status: 'running' }; },
    get: async taskId => ({ taskId, status: 'running', ...(terminal || {}) }),
    cancel: async () => { cancellationStates.push(await loadState()); return structuredClone(cancelReply); },
  } });
  queues.push(queue);
  const journal = createCommandJournal({ filePath: path.join(directory, 'journal.jsonl') });
  let submissionFailure = null;
  let queueSubmitCalls = 0;
  const submissionPort = {
    findByRequestId: (...args) => queue.findByRequestId(...args),
    submit: async request => {
      queueSubmitCalls++;
      const failure = submissionFailure; submissionFailure = null;
      if (failure === 'before') throw new Error('injected queue submission interruption');
      const task = await queue.submit(request);
      if (failure === 'after') throw new Error('injected queue response loss');
      return task;
    },
  };
  const registry = createBenchmarkCommands({ addAuditEvent: () => {}, appendRuntimeEvent: () => {}, baselineMatchesMatrix,
    createSemanticTaskBinding, hashKey, isFixedOperatorMission: () => false, localC500Config: { executionMode: 'cpu', enabled: true, mock: false },
    missionShapeKeyFor, normalizeBaselineKind, operatorTestQueue: submissionPort, readPendingCandidate: store.read,
    readMissionRunPy: unexpected, resolveBaselineRunPlan, freezeCandidateSource, prepareExecutionPackage });
  const policy = createWorkflowCommandPolicy({ normalizeMissionBudgetMs });
  const service = createCandidateValidationService({ loadState, persistState, executeCommand, journal, registry,
    guardSupportedRuntimeAction: unexpected, guardMutation: ordinary ? policy.guardMutation : unexpected,
    guardWorkflowTransition: ordinary ? policy.guardWorkflowTransition : unexpected, readPendingCandidate: store.read });
  const body = ordinary ? null : { manifestDigest: state.iterationStats.pendingValidation.manifestDigest };
  const submit = () => service.submitPendingCandidate(mission.id, body);
  const finish = async (overrides = {}) => {
    const value = await loadState();
    terminal = { status: 'completed', progress: 100, completedAt: new Date().toISOString(), resourceRelease: { confirmed: true },
      result: { environment: { liveHardware: false, requested: ['CPU'] }, benchmark: [{ environment: 'CPU', value: 10, unit: 'us', metric: 'latency_p50',
        correctness: { passed: true, total: 4, executedCases: 4, coverage: { complete: true } } }] }, ...overrides };
    let snapshot;
    for (let attempt = 0; attempt < 20; attempt++) {
      snapshot = await queue.get(value.benchmark.testTaskId);
      if (snapshot.status === terminal.status) break;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(snapshot.status, terminal.status);
    applyOperatorTestSnapshot(value, snapshot);
    await persistState(value);
    terminal = null;
    return { state: value, snapshot };
  };
  return { state, mission, store, queue, journal, registry, service, body, submit, finish, requests, workspace, loadState, persistState,
    failNextSubmission: failure => { submissionFailure = failure; }, queueSubmitCalls: () => queueSubmitCalls,
    failNextSave: () => { failSave = true; }, setTerminal: value => { terminal = value; },
    cancellationStates, setCancelReply: value => { cancelReply = value; } };
};

try {
  const namedOracle = await fixture({ oraclePath: 'reference_impl.py' });
  const namedState = await namedOracle.loadState();
  const namedBundle = await namedOracle.store.read(namedState.iterationStats.pendingValidation);
  namedState.missions[0].sourcePolicy.sourceFiles = [{ path: 'run.py', role: 'entrypoint' }, { path: 'reference_impl.py', role: 'dependency' }];
  const namedInputs = pendingTestInputs(namedState, namedBundle, { ...namedOracle.body, missionId: namedOracle.mission.id });
  assert.ok(namedBundle.files.some(file => file.path === 'reference_impl.py'), 'Oracle provenance stays in the frozen bundle');
  assert.deepEqual(Object.keys(namedInputs.missionRunPy.implementationFiles), ['helper.py'], 'Frozen roles, not filenames or current Mission roles, own dependency selection');
  assert.equal(namedInputs.baseline.oracleRunPy, baselineCode);
  const f = await fixture();
  const original = await f.loadState();
  const pending = original.iterationStats.pendingValidation;
  await writeFile(path.join(f.workspace, 'run.py'), '# edited before submission');
  await writeFile(path.join(f.workspace, 'helper.py'), '# edited helper');
  original.baseline.oracleRunPy = '# mutable baseline';
  original.baseline.source = { authority: 'wrong-later-source' };
  await f.persistState(original);
  const first = await f.submit();
  assert.equal(first.state.iterationStats.pendingTest.status, 'baseline_running');
  assert.equal(first.state.missionPaused, true);
  assert.equal(first.state.agent.status, 'completed');
  assert.deepEqual(first.state.iterationStats.pendingValidation, pending, 'frozen DTO remains readable');
  assert.equal(first.state.benchmark.automaticFrozenCandidate, undefined, 'independent reference does not acquire optimization source identity');
  const queued = await f.queue.readTask(first.result.taskId);
  assert.equal(queued.payload.runPy, baselineCode);
  assert.equal(queued.payload.oracleRunPy, baselineCode);
  assert.equal(queued.payload.baselineSource.repository, 'fixture-reference');
  assert.equal((await f.submit()).status, 'skipped_idempotent');
  assert.equal((await f.queue.readTasks()).length, 1);
  const baseline = await f.finish();
  assert.equal(baseline.state.iterationStats.pendingTest.status, 'baseline_complete');
  assert.equal(baseline.state.baseline.evidence.runId, first.result.runId);
  const second = await f.submit();
  assert.equal(second.state.iterationStats.pendingTest.status, 'candidate_running');
  assert.deepEqual(second.state.benchmark.automaticFrozenCandidate, pending,
    'explicit pending submission retains the verified immutable source reference for measured-parent history');
  const candidateTask = await f.queue.readTask(second.result.taskId);
  assert.equal(candidateTask.payload.runPy, candidateCode);
  assert.equal(candidateTask.payload.implementationFiles['helper.py'], '# original helper\n');
  assert.equal(Object.hasOwn(candidateTask.payload.implementationFiles, 'oracle.py'), false);
  assert.equal(candidateTask.payload.oracleRunPy, baselineCode);
  // Real frozen-input -> command -> package-store composition caught a gap that
  // the prior fixture (run.py + helper.py, no declared oracle) could not exercise.
  // Environment/adapter effects remain doubles; no hardware result is claimed.
  const environment = { id: SHARED_GPU_PACKAGE_PORT.environmentId, digest: contentDigest('pending-package-environment'),
    target: { platform: 'test-x64', device: 'gpu' }, isolation: { kind: 'container', enforced: true } };
  const packageStore = createExecutionPackageStore({ rootDir: path.join(root, 'frozen-input-package'),
    environments: { resolve: async () => environment }, adapters: { [SHARED_GPU_PACKAGE_ADAPTER.id]: {
      ...SHARED_GPU_PACKAGE_ADAPTER, prepare: async ({ packageDigest }) => ({ status: 'ready', packageDigest,
        environmentDigest: environment.digest, preparedArtifactDigest: contentDigest('pending-package-prepared'), resourceRelease: { confirmed: true } }),
      verifyPreparedArtifact: async () => ({ valid: true }),
    } } });
  const preparePackage = createBenchmarkPackagePreparer({ executionPackageStore: packageStore,
    packageAdapter: SHARED_GPU_PACKAGE_ADAPTER, packagePort: SHARED_GPU_PACKAGE_PORT });
  const packageInput = { request: candidateTask.payload, mission: f.mission, matrix: f.mission.testMatrix,
    missionRunPy: { content: candidateTask.payload.runPy, implementationFiles: candidateTask.payload.implementationFiles } };
  const preparedPackage = await preparePackage(packageInput);
  const packaged = (await packageStore.validate(preparedPackage.packageDigest)).manifest;
  assert.deepEqual(packaged.layers.find(layer => layer.role === 'dependency').files.map(file => file.path), ['helper.py']);
  assert.equal(packaged.layers.find(layer => layer.role === 'acceptance').files[0].digest, contentDigest(baselineCode));
  await assert.rejects(preparePackage({ ...packageInput, missionRunPy: { ...packageInput.missionRunPy,
    implementationFiles: { ...packageInput.missionRunPy.implementationFiles, 'oracle.py': '# conflicting dependency' } } }), { code: 'PACKAGE_PATH_CONFLICT' });

  // An ordinary existing-source Mission freezes again inside start-benchmark;
  // it has no persisted pendingValidation and declares roles at Mission level.
  // Exercise the real route/service/journal/immutable-store/preparer/queue path
  // with both the adapter's acceptance name and a nonstandard oracle name.
  for (const oraclePath of ['oracle.py', 'reference_impl.py']) {
    const ordinary = await fixture({ ordinary: true, sourceFilesAt: 'mission', oraclePath,
      bindReferences: true, prepareExecutionPackage: preparePackage });
    const responses = [];
    let requestBody;
    const route = createCandidateValidationRoutes({ json: (_res, status, body) => responses.push({ status, body }),
      readJson: async () => requestBody, workflow: ordinary.service });
    const start = async purpose => {
      requestBody = { purpose };
      assert.equal(await route({ request: { method: 'POST' }, response: {},
        url: new URL('http://localhost/api/actions/start-benchmark') }), true);
      const response = responses.at(-1);
      assert.equal(response.status, 202);
      return response.body;
    };
    const before = await ordinary.loadState();
    assert.equal(before.missions[0].executionMode, 'iterate');
    assert.equal(before.missions[0].sourcePolicy.mode, 'existing-source-project');
    assert.equal(before.missions[0].sourcePolicy.sourceFiles, undefined);
    assert.equal(before.iterationStats.pendingValidation, undefined);
    await start('baseline');
    await ordinary.finish();
    const submitted = await start('candidate');
    const task = await ordinary.queue.readTask(submitted.taskId);
    assert.equal(task.payload.purpose, 'candidate');
    assert.equal(task.payload.candidate.sourceRunId, 'generation-1');
    assert.equal(task.payload.runPy, candidateCode);
    assert.equal(task.payload.oracleRunPy, baselineCode);
    assert.deepEqual(Object.keys(task.payload.implementationFiles), ['helper.py']);
    assert.equal(task.payload.implementationFiles['helper.py'], '# original helper\n');
    const manifest = (await packageStore.validate(task.payload.packageDigest)).manifest;
    assert.deepEqual(manifest.layers.find(layer => layer.role === 'dependency').files.map(file => file.path), ['helper.py']);
    assert.equal(manifest.layers.find(layer => layer.role === 'acceptance').files[0].digest, contentDigest(baselineCode));
    const after = await ordinary.loadState();
    const retained = await ordinary.store.read(after.benchmark.automaticFrozenCandidate);
    assert.ok(retained.files.some(file => file.path === oraclePath), 'frozen oracle provenance is retained');
    assert.equal(after.iterationStats.pendingValidation, undefined);
    assert.equal(after.appliedCandidateId, before.appliedCandidateId);
    assert.deepEqual(after.iterationStats.roundBudget, before.iterationStats.roundBudget);
    assert.equal((await ordinary.queue.readTasks()).length, 2);
  }
  console.log('PASS ordinary existing-source benchmark route uses top-level frozen oracle roles for standard/nonstandard names and preserves implementation dependencies');

  assert.equal(candidateTask.payload.candidate.digest, pending.patchDigest);
  assert.equal(second.state.benchmark.comparisonBaseline.runId, first.result.runId);
  await writeFile(path.join(f.workspace, 'run.py'), '# edit after submission');
  const result = await f.finish();
  assert.equal(result.state.iterationStats.pendingTest.status, 'results_ready');
  assert.deepEqual(result.state.benchmark.automaticFrozenCandidate, pending, 'terminal projection retains the original source reference');
  assert.equal(result.state.benchmark.decisionDeferred.manifestDigest, pending.manifestDigest);
  assert.equal(result.state.currentBest.candidateId, null);
  assert.equal(result.state.candidateEvaluations[0].evidenceDecision, undefined);
  assert.notEqual(result.state.stage, 'published');
  assert.equal(result.state.missionPaused, true);
  assert.equal(result.state.iterationStats.roundBudget.deadlineAt, original.iterationStats.roundBudget.deadlineAt);
  assert.equal((await f.submit()).status, 'skipped_idempotent');
  const replay = structuredClone(result.state);
  applyOperatorTestSnapshot(replay, result.snapshot);
  assert.deepEqual(replay, result.state, 'terminal projection does not duplicate facts');
  assert.equal((await f.queue.readTasks()).length, 2);
  assert.equal(f.requests[1].runPy, candidateCode, 'backend receives frozen bytes despite later edits');
  console.log('PASS frozen baseline/candidate bytes, queue idempotency, original clock, deferred decisions');

  const crash = await fixture();
  crash.failNextSave();
  await assert.rejects(crash.submit(), /injected state-save/);
  const beforeRecovery = await crash.loadState();
  const recovered = await reconcileCommandJournal(beforeRecovery, { journal: createCommandJournal({ filePath: crash.journal.filePath }), registry: crash.registry });
  assert.deepEqual(recovered.blocked, []);
  await crash.persistState(recovered.state);
  assert.equal((await crash.submit()).status, 'skipped_idempotent');
  assert.equal((await crash.queue.readTasks()).length, 1, 'prepared replay never queues duplicate work');
  console.log('PASS real journal prepared replay after snapshot failure');

  const candidateCrash = await fixture();
  await candidateCrash.submit(); await candidateCrash.finish();
  const candidateBefore = await candidateCrash.loadState();
  const candidateReference = structuredClone(candidateBefore.iterationStats.pendingValidation);
  candidateCrash.failNextSave();
  await assert.rejects(candidateCrash.submit(), /injected state-save/);
  const candidateRecovery = await reconcileCommandJournal(await candidateCrash.loadState(),
    { journal: createCommandJournal({ filePath: candidateCrash.journal.filePath }), registry: candidateCrash.registry });
  assert.deepEqual(candidateRecovery.blocked, []);
  assert.deepEqual(candidateRecovery.state.benchmark.automaticFrozenCandidate, candidateReference,
    'candidate prepared replay preserves the exact verified reference without rereading or fabricating source');
  assert.deepEqual(candidateRecovery.state.iterationStats.roundBudget, candidateBefore.iterationStats.roundBudget);
  await candidateCrash.persistState(candidateRecovery.state);
  assert.equal((await candidateCrash.submit()).status, 'skipped_idempotent');
  assert.equal((await candidateCrash.queue.readTasks()).length, 2);
  console.log('PASS explicit candidate source reference survives journal replay without duplicate tests or renewed clocks');

  const expiredRecovery = await fixture({ roundRemainingMs: 4000 });
  expiredRecovery.failNextSubmission('before');
  await assert.rejects(expiredRecovery.submit(), /submission interruption/);
  const expiredBefore = await expiredRecovery.loadState();
  const frozenIntent = (await expiredRecovery.journal.readAll()).at(-1).intent;
  await new Promise(resolve => setTimeout(resolve, Math.max(0, Date.parse(frozenIntent.request.deadline) - Date.now()) + 20));
  const recoveredExpiry = await reconcileCommandJournal(expiredBefore, { journal: expiredRecovery.journal, registry: expiredRecovery.registry });
  assert.deepEqual(recoveredExpiry.blocked, []);
  const expiredTask = await expiredRecovery.queue.readTask(recoveredExpiry.state.benchmark.testTaskId);
  assert.equal(expiredTask.status, 'failed');
  assert.equal(expiredTask.error.code, 'OPERATOR_TEST_TASK_DEADLINE');
  assert.equal(expiredTask.deadlineAt, frozenIntent.request.deadline);
  assert.equal(expiredTask.resourceRelease.confirmed, true);
  applyOperatorTestSnapshot(recoveredExpiry.state, expiredTask);
  await expiredRecovery.persistState(recoveredExpiry.state);
  assert.equal(recoveredExpiry.state.iterationStats.pendingTest.status, 'failed');
  assert.equal(recoveredExpiry.state.iterationStats.roundBudget.deadlineAt, expiredBefore.iterationStats.roundBudget.deadlineAt);
  assert.equal((await expiredRecovery.submit()).status, 'skipped_idempotent');
  assert.equal(expiredRecovery.requests.length, 0, 'expired durable intent never reaches the backend');
  assert.equal((await expiredRecovery.queue.readTasks()).length, 1);
  console.log('PASS expired unknown submission becomes one released timeout record without restarting its clock or backend');

  const denied = await fixture();
  const id = { missionId: denied.mission.id, manifestDigest: denied.body.manifestDigest };
  await assert.rejects(denied.service.submitPendingCandidate('foreign', denied.body), { code: 'PENDING_TEST_IDENTITY_MISMATCH' });
  await assert.rejects(denied.service.submitPendingCandidate(denied.mission.id, { ...denied.body, runPy: 'injection' }), { code: 'PENDING_TEST_REQUEST_INVALID' });
  await assert.rejects(denied.service.submitPendingCandidate(denied.mission.id,
    { ...denied.body, automaticFrozenCandidate: pending }), { code: 'PENDING_TEST_REQUEST_INVALID' });
  await assert.rejects(denied.service.startBenchmark({ pendingManifestDigest: denied.body.manifestDigest }), { code: 'PENDING_TEST_EXPLICIT_ENTRY_REQUIRED' });
  const value = await denied.loadState();
  assert.throws(() => assertPendingTestAdmission(value, id, { nowMs: Date.parse(value.iterationStats.roundBudget.startedAt) + ROUND_BUDGET_MS }), { code: 'ROUND_BUDGET_EXCEEDED' });
  const busy = structuredClone(value); busy.agent.status = 'running'; busy.agent.resourceRelease = { confirmed: false, status: 'active' };
  assert.throws(() => assertPendingTestAdmission(busy, id), { code: 'PENDING_TEST_RESOURCE_BUSY' });
  busy.agent.status = 'cancel_requested';
  assert.throws(() => assertPendingTestAdmission(busy, id), { code: 'MISSION_RESOURCE_RELEASE_PENDING' });
  const oldBundle = await denied.store.read(value.iterationStats.pendingValidation);
  delete oldBundle.manifest.baseline.metadata;
  assert.throws(() => pendingTestInputs(value, oldBundle, id), { code: 'PENDING_TEST_BASELINE_PROVENANCE_MISSING' });
  assert.equal((await denied.queue.readTasks()).length, 0);
  console.log('PASS identity, override, expired budget, busy/release barrier and missing provenance rejection');

  const failed = await fixture(); await failed.submit();
  const failResult = await failed.finish({ status: 'failed', result: null, error: { code: 'FIXTURE_FAILURE', message: 'backend unavailable' } });
  assert.equal(failResult.state.iterationStats.pendingTest.status, 'failed');
  assert.equal((await failed.submit()).status, 'skipped_idempotent');
  assert.equal((await failed.queue.readTasks()).length, 1, 'baseline failure never admits the candidate');

  const detachedFailure = await fixture(); await detachedFailure.submit(); await detachedFailure.finish(); await detachedFailure.submit();
  const failure = await detachedFailure.finish({ status: 'failed', result: null, error: { code: 'WRONG_RESULT', message: 'fixture mismatch' } });
  assert.equal(failure.state.iterationStats.pendingTest.status, 'failed');
  assert.equal(failure.state.failureRecords.length, 0, 'detached failures await feedback settlement too');
  assert.equal(failure.state.candidateEvaluations[0].decision, undefined);
  console.log('PASS baseline and detached candidate failure preserve provenance without automatic decisions');

  const routeFixture = await fixture(); const responses = [];
  const routes = createCandidateValidationRoutes({ json: (_res, status, body) => responses.push({ status, body }), readJson: async () => routeFixture.body, workflow: routeFixture.service });
  assert.equal(await routes({ request: { method: 'POST' }, response: {}, url: new URL(`http://localhost/api/missions/${routeFixture.mission.id}/pending-candidate/submit`) }), true);
  assert.equal(responses[0].status, 202); assert.ok(responses[0].body.taskId);
  console.log('PASS thin submit route uses the real application/journal/queue');

  const background = await fixture(); await background.submit();
  const domain = createMissionProjectState({ rootDir: root, workspaceDir: root,
    workspaceDirForMission: id => path.join(root, id, 'workspace'), missionSourceDirFor: id => path.join(root, id, 'sources') });
  // Real frozen files, progress, journal, preparation boundary and queue. The
  // previous qualified reading and environment inspection below are CPU fixtures.
  const qualifiedEnvironment = contentDigest('CPU fixture environment');
  for (const actualEnvironment of [qualifiedEnvironment, contentDigest('changed environment'), undefined]) {
    let preparations = 0;
    const item = await fixture({ native: true, prepareExecutionPackage: async ({ purpose }) => {
      preparations++; assert.equal(purpose, 'candidate');
      return { environmentDigest: actualEnvironment };
    } });
    const saved = await item.loadState(), current = saved.iterationStats.pendingValidation;
    saved.missions[0].iterationPolicy = { kind: 'agent-directed-v1', scheduling: 'async', maxInFlight: 2 };
    saved.missionPaused = false;
    const next = captureCandidateRun(saved, current);
    const qualified = { ...structuredClone(next), manifestDigest: 'earlier-fixture-manifest',
      sourceRunId: 'earlier-fixture-generation', pendingFeedback: { status: 'ready' },
      benchmark: { status: 'complete', resourceRelease: { confirmed: true } } };
    qualified.baseline.status = 'complete';
    qualified.baseline.evidence = { kind: saved.baseline.kind, source: normalizeBaselineSource(saved.baseline.source),
      environment: 'CPU', shapeKey: missionShapeKeyFor(saved.missions[0], saved.testMatrix),
      runId: 'earlier-fixture-baseline-run', testTaskId: 'earlier-fixture-baseline-task',
      metric: 'kernel_sum_mean_us', measurement: nativeMeasurement, environmentDigest: qualifiedEnvironment,
      testSpecDigest: semanticTestSpecDigest(saved.testMatrix.testSpec), comparisonUsable: true,
      measurements: saved.testMatrix.testSpec.benchmark.requiredProfiles.map(profile => ({ profile,
        environment: 'CPU', metric: 'kernel_sum_mean_us', measurementEvidence: {
          schemaVersion: 'operator-studio.measurement-evidence/v2', method: 'consecutive-settlement-arithmetic-mean', measurement: nativeMeasurement } })),
      qualification: { missionId: saved.activeMissionId, oracleDigest: current.baselineDigest, complete: true,
        resourceRelease: { confirmed: true, evidenceRef: 'earlier-fixture-release' } } };
    saved.iterationStats.candidateRuns.unshift(qualified);
    if (actualEnvironment === qualifiedEnvironment) {
      for (const mutate of [
        s => { delete s.iterationStats.candidateRuns[0].baseline.evidence.qualification; },
        s => { s.iterationStats.candidateRuns[0].baseline.evidence.qualification.complete = false; },
        s => { s.iterationStats.candidateRuns[0].baseline.evidence.qualification.resourceRelease.confirmed = false; },
        s => { s.iterationStats.candidateRuns[0].baseline.evidence.qualification.missionId = 'other'; },
        s => { s.iterationStats.candidateRuns[0].baseline.evidence.qualification.oracleDigest = contentDigest('changed'); },
        s => { s.iterationStats.candidateRuns[0].baseline.evidence.testSpecDigest = contentDigest('changed'); },
        s => { s.iterationStats.candidateRuns[0].baseline.evidence.measurement.statistic = 'median'; },
        s => { delete s.iterationStats.candidateRuns[0].baseline.evidence.environmentDigest; },
        s => { s.iterationStats.candidateRuns[0].baseline.evidence.source.commit = 'other'; },
        s => { s.iterationStats.candidateRuns[0].baseline.evidence.source.path = 'different-oracle.py'; },
        s => { s.iterationStats.candidateRuns[0].baseline.evidence.source.authority = 'other'; },
        s => { s.iterationStats.candidateRuns[0].baseline.evidence.source.repository = 'other'; },
        s => { s.iterationStats.candidateRuns[0].baseline.evidence.comparisonUsable = false; },
        s => { delete s.iterationStats.candidateRuns[0].baseline.evidence.testTaskId; },
      ]) {
        const invalid = structuredClone(saved); mutate(invalid); const before = structuredClone(invalid);
        assert.equal(reuseCandidateBaseline(invalid, current.manifestDigest), false);
        assert.deepEqual(invalid, before, 'unqualified historical evidence leaves the original baseline path unchanged');
      }
    }
    await item.persistState(saved);
    const progress = createPendingTestProgressService({ missionState: domain, benchmarkProjection: { project: unexpected },
      executeCommand, journal: item.journal, registry: item.registry, persistState: item.persistState });
    const advance = () => progress.advance({ state: structuredClone(saved), allowGeneration: false });
    if (actualEnvironment !== qualifiedEnvironment) {
      await assert.rejects(advance, { code: 'BASELINE_QUALIFICATION_ENVIRONMENT_CHANGED' });
      assert.equal((await item.queue.readTasks()).length, 0, 'actual environment mismatch is rejected before queue admission');
    } else {
      const advanced = (await advance()).state, record = advanced.iterationStats.candidateRuns[1];
      assert.equal(record.pendingTest.status, 'candidate_running');
      assert.equal(record.pendingTest.baseline, undefined, 'reuse never claims this candidate ran an independent baseline');
      assert.deepEqual(record.baseline.evidence, qualified.baseline.evidence);
      assert.deepEqual(record.benchmark.comparisonBaseline.qualification, record.baselineQualification);
      const tasks = await item.queue.readTasks(); assert.equal(tasks.length, 1);
      assert.equal(tasks[0].payload.purpose, 'candidate');
      assert.equal(tasks[0].payload.runPy, candidateCode); assert.equal(tasks[0].payload.oracleRunPy, baselineCode);
      assert.deepEqual(tasks[0].payload.matrix, saved.testMatrix, 'full per-candidate paired recipe remains unchanged');
      assert.deepEqual(advanced.agent, saved.agent); assert.deepEqual(record.originalRoundBudget, next.originalRoundBudget);
      const replay = await executeCommand({ journal: item.journal, registry: item.registry, state: advanced,
        type: 'start-benchmark', body: { pendingManifestDigest: current.manifestDigest, purpose: 'candidate' },
        expectedVersion: advanced.stateVersion, saveState: item.persistState });
      assert.equal(replay.status, 'skipped_idempotent'); assert.equal((await item.queue.readTasks()).length, 1);
    }
    assert.equal(preparations, 1);
  }
  console.log('PASS strict same-Mission baseline qualification, actual prepared environment, unchanged candidate matrix and journal replay');
  let global = await background.loadState();
  global.missions.push({ id: 'other', title: 'another saved Mission', repository: 'other', missionPaused: true });
  domain.selectMission(global, 'other');
  await background.persistState(global);
  const visibleAgent = structuredClone(global.agent);
  const visibleBest = structuredClone(global.currentBest);
  background.setTerminal({ status: 'completed', resourceRelease: { confirmed: true }, completedAt: new Date().toISOString(),
    result: { environment: { liveHardware: false, requested: ['CPU'] }, benchmark: [{ environment: 'CPU', value: 10, unit: 'us', metric: 'latency_p50' }] } });
  const projection = createBenchmarkProjectionService({ operatorTestQueue: { get: background.queue.readTask }, testServiceClient: { get: unexpected },
    applyOperatorTestSnapshot, artifactDirForMission: id => path.join(root, `background-${id}`), mkdir, writeFile, path });
  const progress = createPendingTestProgressService({ missionState: domain, benchmarkProjection: projection, executeCommand,
    journal: background.journal, registry: background.registry, persistState: background.persistState });
  const unchanged = async ({ state }) => ({ state, changed: false });
  const pipeline = createRuntimeStatePipelineService({ maintenance: { advance: unexpected }, migrateState: () => ({ changed: false }),
    recordMigration: unexpected, projectBaselineFailure: () => false, runtimeProjection: { project: unchanged },
    processTests: options => background.queue.dispatch(options), benchmarkProjection: projection, pendingTests: progress,
    repositoryAdoption: { adopt: unexpected }, runtimeAdvance: { canStartNewWork: () => false, advance: unchanged } });
  for (let attempt = 0; attempt < 60; attempt++) {
    const advanced = await pipeline.advance({ state: await background.loadState(), runtime: { mode: 'fixture' } });
    global = advanced.changed ? await background.persistState(advanced.state) : advanced.state;
    if (global.missions.find(mission => mission.id === background.mission.id).iterationStats.pendingTest.status === 'results_ready') break;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  const backgroundMission = global.missions.find(mission => mission.id === background.mission.id);
  assert.equal(backgroundMission.iterationStats.pendingTest.status, 'results_ready');
  assert.equal(global.activeMissionId, 'other');
  assert.deepEqual(global.agent, visibleAgent);
  assert.deepEqual(global.currentBest, visibleBest);
  assert.equal(background.requests.length, 2);
  assert.equal(background.requests[1].runPy, candidateCode);
  assert.equal(backgroundMission.benchmark.decisionDeferred.manifestDigest, background.body.manifestDigest);
  const visible = domain.createMissionRuntimeView(global, background.mission.id);
  assert.equal(visible.appliedCandidateId, 'candidate-1');
  assert.equal(global.activeMissionId, 'other', 'view creation never selects the background Mission');
  console.log('PASS real pipeline automatically chains tests while another Mission remains selected and paused');

  // H09: compose the actual Mission stop route, durable queue and frozen progress
  // path. Provider and hardware stay injected, so these are lifecycle proofs only.
  const stopFrozen = async item => {
    const control = createMissionControlService({ loadState: item.loadState, persistState: item.persistState,
      agentRuntime: { cancelRun: unexpected }, operatorTestQueue: item.queue, appendRuntimeEvent: () => {}, addAuditEvent: () => {} });
    let response;
    const route = createMissionControlRoutes({ json: (_r, status, body) => { response = { status, body }; },
      readJson: unexpected, missionControl: control });
    await route({ request: { method: 'POST' }, response: {}, url: new URL('http://localhost/api/actions/stop-mission') });
    return response;
  };
  const frozenProgress = item => createPendingTestProgressService({ missionState: domain,
    benchmarkProjection: { project: unexpected }, executeCommand, journal: item.journal,
    registry: item.registry, persistState: item.persistState });
  const pollQueue = async (item, taskId, predicate, timeoutMs = 4000) => {
    const end = Date.now() + timeoutMs;
    while (Date.now() < end) {
      await item.queue.process();
      const task = await item.queue.readTask(taskId);
      if (predicate(task)) return task;
      await new Promise(resolve => setTimeout(resolve, 10));
    }
    assert.fail(`queue did not reach expected state: ${JSON.stringify(await item.queue.readTask(taskId))}`);
  };
  for (const completedBaseline of [false, true]) {
    const item = await fixture(); const original = await item.loadState();
    const submitted = await item.submit();
    if (completedBaseline) await item.finish();
    const stopped = await stopFrozen(item);
    assert.equal(stopped.status, 200);
    const stoppedState = await item.loadState();
    const terminal = await item.queue.readTask(submitted.result.taskId);
    assert.equal(terminal.status, completedBaseline ? 'completed' : 'cancelled');
    assert.equal(terminal.resourceRelease.confirmed, true);
    applyOperatorTestSnapshot(stoppedState, terminal);
    const advanced = await frozenProgress(item).advance({ state: stoppedState });
    assert.equal(advanced.state.iterationStats.loopStatus, 'stopped');
    assert.deepEqual(advanced.state.iterationStats.pendingValidation, original.iterationStats.pendingValidation);
    assert.equal(advanced.state.iterationStats.roundBudget.deadlineAt, original.iterationStats.roundBudget.deadlineAt);
    assert.equal((await item.queue.readTasks()).length, 1, 'stop between baseline and candidate prevents chaining');
    if (completedBaseline) assert.equal(advanced.state.iterationStats.pendingTest.error.code, 'MISSION_STOPPED');
    else assert.equal(item.requests.length, 0, 'waiting cancellation never reaches the backend');
  }
  console.log('PASS frozen stop route cancels waiting work and prevents baseline-completion race from admitting a candidate');

  const stopping = await fixture(); await stopping.submit(); await stopping.finish();
  const liveCandidate = await stopping.submit(); await stopping.queue.process();
  const beforeStop = await stopping.loadState();
  stopping.setCancelReply({ status: 'cancel_requested', resourceRelease: { confirmed: false, status: 'pending' } });
  const nextTask = await stopping.queue.submit({ ...(await stopping.queue.readTask(liveCandidate.result.taskId)).payload,
    missionId: 'other-waiting-mission', requestId: 'after-cancelled-candidate' });
  const stopReceipt = await stopFrozen(stopping);
  assert.equal(stopReceipt.status, 202);
  assert.ok(resourceReleaseBarrier(stopReceipt.body.state));
  await stopping.queue.process();
  assert.equal(stopping.requests.length, 2, 'unconfirmed cancellation retains the execution slot');
  assert.equal((await stopping.queue.readTask(nextTask.taskId)).status, 'waiting');
  assert.equal(stopping.cancellationStates[0].iterationStats.loopStatus, 'stopped', 'stop intent precedes backend cancellation');
  assert.throws(() => assertPendingTestAdmission(stopReceipt.body.state, {
    missionId: stopping.mission.id, ...stopping.body }), { code: 'MISSION_RESOURCE_RELEASE_PENDING' });
  // Cancellation is a request, not proof of termination. A backend that already
  // completed retains that fact; the Mission still cannot advance or adopt.
  stopping.setTerminal({ status: 'completed', resourceRelease: { confirmed: true }, result: { late: true } });
  const cancelled = await pollQueue(stopping, liveCandidate.result.taskId, task => task.status === 'completed');
  assert.equal(cancelled.cancelRequested, true);
  assert.equal(cancelled.resourceRelease.confirmed, true);
  const stoppedState = await stopping.loadState(); applyOperatorTestSnapshot(stoppedState, cancelled);
  reconcileResourceRelease(stoppedState);
  await stopping.persistState(stoppedState);
  assert.equal(resourceReleaseBarrier(stoppedState), null);
  assert.equal(stoppedState.iterationStats.loopStatus, 'stopped');
  assert.equal(stoppedState.iterationStats.pendingTest.status, 'results_ready');
  assert.equal(stoppedState.currentBest.candidateId, null);
  assert.equal(stoppedState.failureRecords.length, 0);
  assert.equal(stoppedState.iterationStats.roundBudget.deadlineAt, beforeStop.iterationStats.roundBudget.deadlineAt);
  assert.equal((await stopping.queue.readTask(nextTask.taskId)).status, 'waiting');
  await stopping.queue.process();
  assert.equal(stopping.requests.length, 3, 'confirmed release admits the next serialized task');
  assert.equal((await stopping.queue.readTask(liveCandidate.result.taskId)).status, 'completed');
  console.log('PASS frozen running cancellation keeps its slot until release; late completion retains backend truth and cannot resume the stopped Mission');

  const expiring = await fixture({ roundRemainingMs: 2200 });
  await expiring.submit(); await expiring.finish(); const timed = await expiring.submit();
  const originalDeadline = (await expiring.loadState()).iterationStats.roundBudget.deadlineAt;
  await expiring.queue.process();
  const timedOut = await pollQueue(expiring, timed.result.taskId, task => task.status === 'failed');
  const timeoutState = await expiring.loadState(); applyOperatorTestSnapshot(timeoutState, timedOut);
  assert.equal(timedOut.error.code, 'OPERATOR_TEST_TASK_DEADLINE');
  assert.equal(timedOut.error.category, 'timeout');
  assert.equal(timedOut.resourceRelease.confirmed, true);
  assert.equal(timeoutState.iterationStats.pendingTest.status, 'failed');
  assert.equal(timeoutState.benchmark.lastServiceError.code, timedOut.error.code);
  assert.equal(timeoutState.failureRecords.length, 0, 'unsettled detached timeout is not an invented correctness verdict');
  assert.equal(timeoutState.iterationStats.roundBudget.deadlineAt, originalDeadline);
  assert.equal(expiring.requests.length, 2);
  console.log('PASS frozen candidate absolute deadline reaches released timeout with the original error and no correctness verdict');

  // Each failure crosses a different durable boundary. The baseline is terminal
  // in the queue, but has not yet been projected when the background step starts.
  for (const failurePoint of ['before', 'after', 'state-save']) {
    const item = await fixture();
    const submitted = await item.submit();
    item.setTerminal({ status: 'completed', resourceRelease: { confirmed: true }, completedAt: new Date().toISOString(),
      result: { environment: { liveHardware: false, requested: ['CPU'] }, benchmark: [{ environment: 'CPU', value: 10, unit: 'us', metric: 'latency_p50' }] } });
    let terminalBaseline;
    for (let attempt = 0; attempt < 60; attempt++) {
      terminalBaseline = await item.queue.get(submitted.result.taskId);
      if (terminalBaseline.status === 'completed') break;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(terminalBaseline.status, 'completed');
    item.setTerminal(null);
    const selected = await item.loadState();
    selected.missions.push({ id: 'visible', title: 'keep this Mission selected', repository: 'visible', missionPaused: true });
    domain.selectMission(selected, 'visible');
    await item.persistState(selected);
    const visibleBefore = structuredClone(selected);
    const itemProjection = createBenchmarkProjectionService({ operatorTestQueue: { get: item.queue.readTask }, testServiceClient: { get: unexpected },
      applyOperatorTestSnapshot, artifactDirForMission: id => path.join(root, `recovery-${id}`), mkdir, writeFile, path });
    if (failurePoint !== 'state-save') item.failNextSubmission(failurePoint);
    const itemProgress = createPendingTestProgressService({ missionState: domain, benchmarkProjection: itemProjection, executeCommand,
      journal: item.journal, registry: item.registry, persistState: async next => {
        const owner = next.missions.find(m => m.id === item.mission.id);
        if (failurePoint === 'state-save' && owner.iterationStats.pendingTest.status === 'candidate_running') throw new Error('injected candidate state-save crash');
        return item.persistState(next);
      } });
    await assert.rejects(itemProgress.advance({ state: await item.loadState() }), /injected/);
    const committed = await item.loadState();
    const ownerBefore = committed.missions.find(m => m.id === item.mission.id);
    assert.equal(ownerBefore.iterationStats.pendingTest.status, 'baseline_complete', 'baseline precondition committed before intent/effect');
    assert.equal(ownerBefore.baseline.evidence.runId, submitted.result.runId);
    const candidateEntry = (await item.journal.readAll()).at(-1);
    assert.equal(candidateEntry.scope, 'mission-runtime');
    assert.equal(candidateEntry.stateVersionBefore, committed.stateVersion);
    const originalDeadline = candidateEntry.intent.request.deadline;
    const restartedJournal = createCommandJournal({ filePath: item.journal.filePath });
    const journalBefore = await readFile(item.journal.filePath, 'utf8');
    const queueBefore = await item.queue.readTasks();
    const inspected = await inspectCommandJournal(committed, { journal: restartedJournal, registry: item.registry, missionState: domain });
    assert.equal(inspected.blocked[0].code, 'COMMAND_PENDING_RECOVERY');
    assert.equal(inspected.blocked[0].details.missionId, item.mission.id);
    assert.equal(await readFile(item.journal.filePath, 'utf8'), journalBefore, 'inspection never acknowledges journal');
    assert.deepEqual(await item.queue.readTasks(), queueBefore);
    const noPorts = await reconcileCommandJournal(structuredClone(committed), { journal: restartedJournal, registry: item.registry });
    assert.equal(noPorts.blocked[0].code, 'COMMAND_RECOVERY_SCOPE_UNAVAILABLE');
    const wrongVersion = await reconcileCommandJournal({ ...structuredClone(committed), stateVersion: committed.stateVersion + 1 },
      { journal: restartedJournal, registry: item.registry, missionState: domain });
    assert.equal(wrongVersion.blocked[0].code, 'COMMAND_RECOVERY_STATE_CHANGED');
    const missing = structuredClone(committed); missing.missions = missing.missions.filter(m => m.id !== item.mission.id);
    const missingResult = await reconcileCommandJournal(missing, { journal: restartedJournal, registry: item.registry, missionState: domain });
    assert.equal(missingResult.blocked[0].code, 'COMMAND_RECOVERY_MISSION_MISSING');
    const recovered = await reconcileCommandJournal(committed, { journal: restartedJournal, registry: item.registry, missionState: domain });
    assert.deepEqual(recovered.blocked, []);
    assert.equal(recovered.state.activeMissionId, 'visible');
    for (const key of ['agent', 'benchmark', 'currentBest', 'iterationStats', 'missionPaused', 'runtimeEvents']) {
      assert.deepEqual(recovered.state[key], visibleBefore[key], `recovery preserves visible ${key}`);
    }
    const owner = recovered.state.missions.find(m => m.id === item.mission.id);
    assert.equal(owner.iterationStats.pendingTest.status, 'candidate_running');
    assert.equal(owner.baseline.evidence.runId, submitted.result.runId);
    assert.equal(owner.benchmark.comparisonBaseline.runId, submitted.result.runId);
    assert.equal(owner.iterationStats.roundBudget.deadlineAt, ownerBefore.iterationStats.roundBudget.deadlineAt);
    const tasks = await item.queue.readTasks();
    assert.equal(tasks.length, 2);
    assert.equal(tasks.find(task => task.taskId === owner.benchmark.testTaskId).payload.deadline, originalDeadline);
    assert.ok(Date.parse(tasks.find(task => task.taskId === owner.benchmark.testTaskId).deadlineAt) <= Date.parse(originalDeadline));
    assert.equal(item.queueSubmitCalls(), failurePoint === 'before' ? 3 : 2, 'only proven absence permits another queue submission');
    await item.persistState(recovered.state);
    const replayAgain = await reconcileCommandJournal(await item.loadState(), { journal: restartedJournal, registry: item.registry, missionState: domain });
    assert.deepEqual(replayAgain.replayed, []);
    assert.equal((await item.queue.readTasks()).length, 2);
    console.log(`PASS background recovery at ${failurePoint}: durable baseline, original identity/clock, one candidate, visible Mission preserved`);
  }

  // The actual composition root must expose the same command, frozen-store port,
  // writer lock and persisted state. No automatic tick or hardware is enabled.
  const httpFixture = await fixture({ bindReferences: true });
  const git = args => execFileSync('git', args, { cwd: httpFixture.workspace, windowsHide: true, encoding: 'utf8' });
  git(['init', '-q']); git(['add', '.']);
  git(['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'fixture sources']);
  const dataDir = path.join(root, 'http-data');
  const runtimeDir = path.join(root, 'http-runtime');
  Object.assign(process.env, { OPERATOR_DATA_DIR: dataDir, OPERATOR_RUNTIME_DIR: runtimeDir, OPERATOR_RUNTIME_MODE: 'reference-fixture' });
  const storage = await import('../client-runtime/state-store.mjs');
  let httpState = { ...storage.createProductState(), ...structuredClone(httpFixture.state) };
  const productionStore = createPendingCandidateStore({ artifactDirForMission: id => storage.artifactDirForMission(id, httpFixture.mission.repository, httpFixture.mission.projectRoot) });
  httpState.iterationStats.pendingValidation = await productionStore.freeze({ state: httpState, mission: httpFixture.mission,
    candidate: httpState.candidateEvaluations[0], workspace: httpFixture.workspace,
    diff: { workspace: httpFixture.workspace, changedFiles: ['run.py'], diff: 'patch', digest: contentDigest('patch'), dirty: true } });
  httpState = await storage.saveState(httpState);
  const socket = createServer(); await new Promise(resolve => socket.listen(0, '127.0.0.1', resolve));
  const port = socket.address().port; await new Promise(resolve => socket.close(resolve));
  const url = `http://127.0.0.1:${port}`;
  const child = spawn(process.execPath, ['client-runtime/local-server.mjs'], { cwd: path.resolve(import.meta.dirname, '..'), windowsHide: true,
    stdio: ['ignore', 'ignore', 'pipe'], env: { ...process.env, API_PORT: String(port), SERVE_WEB: 'false', OPERATOR_AUTO_TICK: '0',
      OPERATOR_RUNTIME_OWNER_PID: String(process.pid), OPERATOR_HARDWARE_DISABLED: '1', OPERATOR_TEST_BACKEND: 'local-c500',
      OPERATOR_LOCAL_C500_MOCK: '1', OPERATOR_LOCAL_C500_SIMULATION: '1', OPERATOR_LOCAL_C500_DIR: path.join(root, 'http-tasks') } });
  let stderr = ''; child.stderr.on('data', chunk => { stderr += chunk; });
  try {
    let ready = false;
    for (let attempt = 0; attempt < 100; attempt++) {
      assert.equal(child.exitCode, null, stderr);
      try { const response = await fetch(url + '/api/health'); if (response.ok) { ready = true; break; } } catch {}
      await new Promise(resolve => setTimeout(resolve, 50));
    }
    assert.equal(ready, true, stderr);
    const frozenResponse = await fetch(url + '/api/state');
    const frozenReadBack = await frozenResponse.json();
    assert.equal(frozenResponse.status, 200, JSON.stringify(frozenReadBack));
    const frozenReceipt = { snapshot: frozenReadBack.state.missions.find(item => item.id === httpFixture.mission.id).semanticSnapshot };
    assert.equal(frozenReceipt.snapshot.correctnessContract.oracleDigest, contentDigest(baselineCode));
    assert.equal(frozenReceipt.snapshot.benchmarkContract.baselineDigest, contentDigest(baselineCode));
    assert.equal((await storage.readState()).missions[0].semanticSnapshot.digest, frozenReceipt.snapshot.digest);
    await writeFile(path.join(httpFixture.workspace, 'run.py'), '# HTTP must not read these edited bytes');
    const endpoint = `/api/missions/${httpFixture.mission.id}/pending-candidate/submit`;
    const response = await fetch(url + endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ manifestDigest: httpState.iterationStats.pendingValidation.manifestDigest }) });
    const receipt = await response.json(); assert.equal(response.status, 202, JSON.stringify(receipt));
    assert.equal(receipt.state.iterationStats.pendingTest.status, 'baseline_running');
    assert.equal(receipt.state.missionPaused, true);
    const repeat = await fetch(url + endpoint, { method: 'POST', headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ manifestDigest: httpState.iterationStats.pendingValidation.manifestDigest }) });
    assert.equal((await repeat.json()).taskId, receipt.taskId);
    const diskQueue = (await readFile(path.join(runtimeDir, 'operator-test-queue.jsonl'), 'utf8')).trim().split(/\r?\n/).map(JSON.parse);
    assert.equal(diskQueue.length, 1);
    assert.equal(diskQueue[0].payload.runPy, baselineCode);
    assert.equal(diskQueue[0].payload.oracleRunPy, baselineCode);
    assert.equal(diskQueue[0].payload.semanticBinding.oracleDigest, contentDigest(baselineCode));
    assert.equal(diskQueue[0].payload.semanticBinding.baselineDigest, contentDigest(baselineCode));
    assert.equal(diskQueue[0].payload.semanticBinding.semanticDigest, frozenReceipt.snapshot.digest);
    assert.equal(diskQueue[0].status, 'waiting', 'HTTP submission does not synchronously execute the backend');
    assert.equal((await storage.readState()).iterationStats.pendingTest.baseline.taskId, receipt.taskId);
    console.log('PASS real production HTTP root persists one frozen queue request and returns before execution');
  } finally {
    if (child.exitCode == null) {
      const exited = new Promise(resolve => child.once('exit', resolve)); child.kill('SIGTERM');
      await exited;
    }
  }

  // Exercise the production storage facade, not just its underlying journal.
  const storageCase = await fixture();
  let storageState = { ...storage.createProductState(), ...structuredClone(storageCase.state) };
  storageState.missions.push({ id: 'storage-visible', title: 'selected draft', repository: 'selected-draft', missionPaused: false });
  domain.selectMission(storageState, 'storage-visible');
  storageState.missionPaused = false;
  storageState = await storage.saveState(storageState);
  storageCase.failNextSubmission('after');
  await assert.rejects(executeCommand({ journal: storageCase.journal, registry: storageCase.registry,
    state: domain.createMissionRuntimeView(storageState, storageCase.mission.id), type: 'start-benchmark',
    body: { purpose: 'baseline', pendingManifestDigest: storageCase.body.manifestDigest }, saveState: unexpected }), /response loss/);
  const durableBytes = await readFile(path.join(dataDir, 'mock-db.json'), 'utf8');
  const storageOptions = { commandJournal: storageCase.journal, applyRegistry: storageCase.registry };
  const overlay = await storage.readState(storageOptions);
  assert.equal(overlay.activeMissionId, 'storage-visible');
  assert.equal(overlay.workflowRecovery.commandRecovery.missionId, storageCase.mission.id);
  assert.equal(overlay.workflowRecovery.commandRecovery.failure.code, 'COMMAND_PENDING_RECOVERY');
  assert.equal(overlay.missionPaused, false, 'background recovery must not pause the selected Mission');
  assert.deepEqual(overlay.iterationStats, storageState.iterationStats);
  assert.deepEqual(overlay.workflowFailure, storageState.workflowFailure);
  assert.equal(overlay.missions.find(m => m.id === storageCase.mission.id).iterationStats.loopStatus, 'needs_human');
  assert.equal(overlay.missions.find(m => m.id === 'storage-visible').workflowRecovery.commandRecovery, undefined);
  assert.equal(await readFile(path.join(dataDir, 'mock-db.json'), 'utf8'), durableBytes, 'inspection overlays are transient');
  const unavailableRegistry = { ...storageCase.registry, 'start-benchmark': { ...storageCase.registry['start-benchmark'],
    recover: async () => { throw Object.assign(new Error('queue lookup unavailable'), { code: 'QUEUE_LOOKUP_UNAVAILABLE' }); } } };
  const blocked = await storage.loadState({ ...storageOptions, applyRegistry: unavailableRegistry, ensureWorkspace: false });
  assert.equal(blocked.workflowRecovery.commandRecovery.failure.code, 'COMMAND_RECOVERY_QUERY_FAILED');
  assert.equal(blocked.workflowRecovery.commandRecovery.missionId, storageCase.mission.id);
  assert.equal(blocked.missionPaused, false);
  assert.equal((await storageCase.queue.readTasks()).length, 1);
  assert.equal(storageCase.queueSubmitCalls(), 1, 'lookup failure never permits another submit');
  assert.equal(await readFile(path.join(dataDir, 'mock-db.json'), 'utf8'), durableBytes);
  const storageRecovered = await storage.loadState({ ...storageOptions, ensureWorkspace: false });
  assert.equal(storageRecovered.activeMissionId, 'storage-visible');
  assert.equal(storageRecovered.missionPaused, false);
  assert.equal(storageRecovered.workflowRecovery.commandRecovery, undefined);
  assert.equal(storageRecovered.missions.find(m => m.id === storageCase.mission.id).iterationStats.pendingTest.status, 'baseline_running');
  assert.equal(storageCase.queueSubmitCalls(), 1);
  await storage.loadState({ ...storageOptions, ensureWorkspace: false });
  assert.equal((await storageCase.journal.readAll()).at(-1).status, 'applied');
  assert.equal((await storageCase.queue.readTasks()).length, 1);
  console.log('PASS production storage recovery: owner-only failure, global barrier, read-only inspection and no blind resubmit');
} finally {
  for (const queue of queues) await queue.dispose();
  await rm(root, { recursive: true, force: true });
}
