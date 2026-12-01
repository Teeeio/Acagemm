import { buildBaselineEvidence } from '../client-runtime/accept-gate.mjs';
import { createMissionControlService } from '../client-runtime/application/mission-control-service.mjs';
import { workspaceDirForMission } from '../client-runtime/state-workspace.mjs';
import { createCandidateCommands, verifyReferenceReuse } from '../client-runtime/application/candidate-commands.mjs';
import { createCandidateValidationRoutes } from '../client-runtime/server/candidate-validation-routes.mjs';
import { createWorkspaceManager } from '../client-runtime/workspace-manager.mjs';
import { settleIterationEvidenceRound } from '../client-runtime/iteration-loop.mjs';
import { createRuntimeAdvanceService } from '../client-runtime/application/runtime-advance-service.mjs';
import { createCurrentBestSourceReference, createBestCandidateExport } from '../client-runtime/best-candidate-export.mjs';
// Normal automatic workflow: immutable freeze -> durable journal/queue -> real
// receipt/Gate functions -> repository adoption -> original-source export.
// Backend receipts are synthetic. No model or hardware operator is started.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath, readdir, stat } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPendingCandidateStore } from '../client-runtime/pending-candidate-store.mjs';
import { bindAutomaticBestCandidate, assertBestCandidateExport } from '../client-runtime/best-candidate-export.mjs';
import { createBenchmarkCommands } from '../client-runtime/application/benchmark-command.mjs';
import { createRepositoryAdoptionService } from '../client-runtime/application/repository-adoption-service.mjs';
import { createRuntimeMaintenanceService } from '../client-runtime/application/runtime-maintenance-service.mjs';
import { createCandidateValidationService, readCurrentBestSourceReference, readFrozenCandidateSourceReference, readProjectImportSourceReference } from '../client-runtime/application/candidate-validation-service.mjs';
import { createOperatorTestQueue } from '../client-runtime/operator-test-queue.mjs';
import { createCommandJournal, executeCommand, reconcileCommandJournal, hashKey } from '../client-runtime/command-journal.mjs';
import { normalizeMissionTestMatrix } from '../client-runtime/test-spec.mjs';
import { createSemanticSnapshot, freezeSemanticSnapshot, createSemanticTaskBinding } from '../client-runtime/semantic-snapshot.mjs';
import { ensureRoundBudgetStarted } from '../client-runtime/round-budget-contract.mjs';
import { baselineMatchesMatrix, missionShapeKeyFor, normalizeBaselineKind, resolveBaselineRunPlan } from '../client-runtime/baseline-resolver.mjs';
import { applyOperatorTestSnapshot } from '../client-runtime/operator-test-evidence.mjs';
import { runAutomaticAdoption } from '../client-runtime/knowledge-state.mjs';
import { completeCorrectness } from '../client-runtime/correctness-coverage.mjs';
import { contentDigest, canonicalJson } from '../client-runtime/execution-package-contract.mjs';
import { createExecutionPackageStore } from '../client-runtime/execution-package-store.mjs';
import { createBenchmarkPackagePreparer } from '../client-runtime/application/benchmark-package-preparation-service.mjs';
import { benchmarkComparisonFor, buildExpectedDiagnosticBinding } from '../client-runtime/evidence-decision.mjs';
import { evaluateAcceptGate } from '../client-runtime/accept-gate.mjs';
import { createMissionProjectState } from '../client-runtime/mission-project-state.mjs';
import { buildIterationEvaluation } from '../client-runtime/iteration-evaluation.mjs';
import { traceRecord } from '../client-runtime/iteration-trace.mjs';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// The real shared sampler and producer binding/entrypoint/package helpers read
// the real queue payload. Only per-batch timing and backend execution are CPU
// doubles. No candidate module, torch, device, model or network is loaded.
const pairedReceipt = (payload, taskId, value) => {
  const produced = spawnSync(process.env.PYTHON || 'python', ['-I', '-B', '-c', `
import importlib.util,json,sys,hashlib
s=importlib.util.spec_from_file_location('source_pair_fixture',sys.argv[1]);b=importlib.util.module_from_spec(s);s.loader.exec_module(b)
x=json.load(sys.stdin);p=x['payload'];m=p['matrix'];candidate=object();reference=object()
def sample(module,torch,inputs,warmup,repeats,**opts):
 value=x['value'] if module is candidate else 10.
 stats={'p50Us':value,'p95Us':value,'minUs':value,'maxUs':value,'samples':repeats,'warmup':warmup}
 stats,settled,count=b._settle_measurements(lambda:stats,opts['settle_tolerance'],opts['max_settlements'])
 return {**stats,'settled':settled,'settlements':count}
b._benchmark_one=sample
rows=b._benchmark_inputs(candidate,None,[{'name':n,'inputs':None} for n in m['testSpec']['benchmark']['requiredProfiles']],m['warmup'],m['repeats'],reference,settle_tolerance=m['settleTolerance'],max_settlements=m['maxSettlements'])
sha=lambda source:'sha256:'+hashlib.sha256(source.encode('utf-8')).hexdigest()
task={'taskId':x['taskId'],'payload':p,'candidate':p['candidate']}
print(json.dumps({'benchmark':rows,'measurementBinding':{'candidateSourceDigest':sha(p['runPy']),'oracleDigest':sha(p['oracleRunPy']),'binding':b._diagnostics_binding(task),'benchmarkEntrypoints':b._benchmark_entrypoints()},'executionPackage':b._execution_package(p)}))
`, fileURLToPath(new URL('../tools/local-c500-runner.py', import.meta.url))], {
    input: JSON.stringify({ payload, taskId, value }), encoding: 'utf8', windowsHide: true, timeout: 5000,
  });
  assert.equal(produced.status, 0, produced.stderr || produced.error?.message);
  const result = JSON.parse(produced.stdout);
  result.benchmark = result.benchmark.map(row => ({ ...row, value: row.p50Us, environment: 'CPU', unit: 'us',
    metric: payload.metric, correctness: completeCorrectness(payload.matrix.correctnessCases) }));
  result.environment = { executionMode: 'cpu', liveHardware: false, requested: ['CPU'], publishable: false,
    executionPackage: result.executionPackage, source: 'cpu-contract-port' };
  result.semanticBinding = structuredClone(payload.semanticBinding);
  result.correctness = completeCorrectness(payload.matrix.correctnessCases);
  result.tracer = { status: 'completed', format: 'operator-trace/v1', events: [] };
  result.profiler = { status: 'completed', format: 'operator-profile/v1', metrics: {} };
  return result;
};

const started = performance.now(), outcomes = [];
const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'automatic-best-')));
const workspace = path.join(root, 'workspace'), stateFile = path.join(root, 'state.json');
const baselineCode = 'def get_inputs(): return 1\ndef run(inputs): return inputs\ndef reference(inputs): return inputs\ndef get_test_cases(): return []\ndef get_benchmark_inputs(): return []\n';
const codeA = baselineCode + '# accepted original A\n';
const source = { authority: 'upstream', kind: 'pytorch_reference', repository: 'fixture-reference', commit: 'fixture-commit', path: 'reference.py', expandedSingleFile: true };
const matrix = normalizeMissionTestMatrix({ environments: ['CPU'], stages: ['correctness', 'benchmark'], correctnessCases: 24, warmup: 50, repeats: 200, settleTolerance: .02, maxSettlements: 8, seed: 0 });
const mission = { id: 'automatic-best', title: 'identity', goal: 'reduce latency', operator: 'identity', repository: workspace, projectRoot: root,
  hardware: ['CPU'], metric: 'latency_p50', implementation: { id: 'pytorch-python' }, testMatrix: matrix,
  sourcePolicy: { mode: 'existing-source-project' },
  sourceFiles: [{ path: 'run.py', role: 'entrypoint' }, { path: 'helper.py', role: 'dependency' }, { path: 'reference_impl.py', role: 'oracle' }] };
mission.baseline = { required: true, kind: 'pytorch_reference', oracleRunPy: baselineCode, source };
mission.semanticSnapshot = freezeSemanticSnapshot(createSemanticSnapshot({ mission, semanticDraft: { operator: 'identity',
  inputs: [{ name: 'x', dtype: 'float32', shape: [1] }], outputs: [{ name: 'y', dtype: 'float32', shape: [1] }], math: { formula: 'y=x' } } }));
const candidate = id => ({ id, sourceRunId: 'generation-' + id, adoptionBase: { missionId: mission.id, sourceRunId: 'generation-' + id }, patchDigest: contentDigest('patch-' + id), files: 'run.py', artifacts: { patch: path.join(root, id + '.patch') } });
const diff = id => ({ workspace, changedFiles: ['run.py'], untrackedFiles: [], dirty: true, diff: 'patch-' + id, digest: contentDigest('patch-' + id) });
const measure = value => ({ environment: 'CPU', value, unit: 'us', metric: 'latency_p50', correctness: completeCorrectness(24) });
const profileMeasurements = value => matrix.testSpec.benchmark.requiredProfiles.map(profile => ({ ...measure(value), profile }));
let state = { stateVersion: 0, activeMissionId: mission.id, missions: [mission], stage: 'validation', testMatrix: structuredClone(matrix),
  patchApplied: true, appliedCandidateId: 'A', missionPaused: false, iterationStats: { round: 0 }, currentBest: { candidateId: null, status: 'empty' },
  agent: { runId: 'generation-A', status: 'completed', runtimeKind: 'claude-code', resourceRelease: { confirmed: true }, messages: [] },
  baseline: { required: true, status: 'complete', kind: 'pytorch_reference', source, oracleRunPy: baselineCode,
    sourcePolicy: { requireAuthority: true, requireSingleFileExpansion: true },
    evidence: { kind: 'pytorch_reference', status: 'complete', environment: 'CPU', value: 10, unit: 'us', metric: 'latency_p50',
      shapeKey: missionShapeKeyFor(mission, matrix), source, runId: 'baseline-run', testTaskId: 'baseline-task', measurements: profileMeasurements(10) } },
  benchmark: { status: 'idle' }, decisionReview: { status: 'idle' }, candidateEvaluations: [candidate('A')], runtimeEvents: [], auditEvents: [], failureRecords: [], runHistory: [] };
ensureRoundBudgetStarted(state);
const store = createPendingCandidateStore({ artifactDirForMission: () => path.join(root, 'artifacts') });
let terminal = null, freezeCalls = 0, failSave = false;
const requests = [];
const queue = createOperatorTestQueue({ filePath: path.join(root, 'queue.jsonl'), serviceClient: {
  submit: async payload => { requests.push(structuredClone(payload)); return { taskId: 'fixture-' + requests.length, status: 'running' }; },
  get: async taskId => ({ taskId, status: 'running', ...(terminal || {}) }),
  cancel: async () => ({ status: 'cancelled', resourceRelease: { confirmed: true } }),
} });
const unexpected = () => { throw new Error('live workspace/source fallback or generation is forbidden'); };
const persistState = async value => { if (failSave) { failSave = false; throw new Error('injected state-save failure'); }
  const saved = { ...value, stateVersion: (value.stateVersion || 0) + 1 }; await writeFile(stateFile, JSON.stringify(saved)); return saved; };
const loadState = async () => JSON.parse(await readFile(stateFile, 'utf8'));
const journal = createCommandJournal({ filePath: path.join(root, 'journal.jsonl') });
const registry = createBenchmarkCommands({ addAuditEvent: () => {}, appendRuntimeEvent: () => {}, baselineMatchesMatrix, createSemanticTaskBinding,
  hashKey, isFixedOperatorMission: () => false, localC500Config: { executionMode: 'cpu' }, missionShapeKeyFor, normalizeBaselineKind,
  operatorTestQueue: queue, readPendingCandidate: store.read, readMissionRunPy: unexpected, resolveBaselineRunPlan,
  freezeCandidateSource: async input => { freezeCalls++; return store.freeze({ ...input, workspace, diff: diff(input.candidate.id) }); } });
const automaticAdoption = (value, ...args) => { const adopted = runAutomaticAdoption(value, ...args); bindAutomaticBestCandidate(adopted); return adopted; };
const adoption = createRepositoryAdoptionService({ isManagedWorkspaceRuntimeMode: mode => mode === 'claude-code',
  adoptPatch: async ({ candidateId }) => ({ commit: 'fixture-commit-' + candidateId }), runAutomaticAdoption: automaticAdoption,
  runKnowledgeMaintenance: value => value, appendRuntimeEvent: () => {} });
const query = () => createCandidateValidationService({ loadState, persistState: unexpected, executeCommand: unexpected, journal: {}, registry: {},
  guardSupportedRuntimeAction: unexpected, guardMutation: unexpected, guardWorkflowTransition: unexpected, readPendingCandidate: store.read });
const submit = async () => executeCommand({ journal, registry, state, type: 'start-benchmark', body: { purpose: 'candidate', candidate: state.appliedCandidateId }, saveState: persistState });
const finish = async value => {
  terminal = { status: 'completed', progress: 100, completedAt: new Date().toISOString(), resourceRelease: { confirmed: true },
    result: { environment: { executionMode: 'cpu', liveHardware: false, requested: ['CPU'] }, benchmark: profileMeasurements(value),
      tracer: { format: 'operator-trace/v1', status: 'completed', events: [] }, profiler: { format: 'operator-profile/v1', status: 'completed', metrics: {} } } };
  let receipt;
  for (let i = 0; i < 100; i++) { receipt = await queue.get(state.benchmark.testTaskId); if (receipt.status === 'completed') break; await new Promise(r => setTimeout(r, 10)); }
  assert.equal(receipt.status, 'completed');
  applyOperatorTestSnapshot(state, receipt);
  terminal = null;
  assert.equal(state.benchmark.status, 'complete');
  return receipt;
};
try {
  await mkdir(workspace); await writeFile(path.join(workspace, 'run.py'), codeA); await writeFile(path.join(workspace, 'helper.py'), '# original helper\n');
  await writeFile(path.join(workspace, 'reference_impl.py'), baselineCode);
  state = await persistState(state);
  const busy = structuredClone(state); busy.agent.resourceRelease.confirmed = false;
  await assert.rejects(registry['start-benchmark'].prepare({ state: busy, body: { purpose: 'candidate' }, intent: { runId: 'busy' }, recordIntent: unexpected, runEffect: async fn => fn() }),
    error => error.code === 'MISSION_RESOURCE_RELEASE_PENDING');
  assert.equal(freezeCalls, 0); assert.equal(requests.length, 0);
  outcomes.push('unreleased resources refuse source freezing/submission');
  failSave = true;
  await assert.rejects(submit(), /injected state-save failure/);
  assert.equal(freezeCalls, 1);
  const preRecovery = await loadState();
  const record = (await journal.readAll()).at(-1);
  assert.ok(record.intent?.payload?.automaticFrozenCandidate || record.prepared?.payload?.automaticFrozenCandidate);
  await writeFile(path.join(workspace, 'run.py'), '# subsequent untested user edit\n');
  const recovered = await reconcileCommandJournal(preRecovery, { journal: createCommandJournal({ filePath: journal.filePath }), registry });
  assert.deepEqual(recovered.blocked, []);
  state = recovered.state; state = await persistState(state);
  assert.equal(freezeCalls, 1, 'journal replay never re-freezes the edited workspace');
  assert.equal((await queue.readTasks()).length, 1);
  assert.equal(state.iterationStats.pendingValidation, undefined, 'automatic mode is not converted into explicit pending feedback');
  assert.ok(state.benchmark.automaticFrozenCandidate?.manifestDigest);
  const receiptA = await finish(8);
  assert.equal(receiptA.payload.runPy, codeA);
  assert.equal(receiptA.payload.oracleRunPy, baselineCode);
  assert.deepEqual(Object.keys(receiptA.payload.implementationFiles), ['helper.py']);
  assert.equal((await adoption.adopt({ state })).changed, true);
  if (state.currentBest.candidateId !== 'A') console.log(JSON.stringify({ phase: 'original-adoption-fixture', stage: state.stage, gate: state.decisionReview?.gate, decision: state.benchmark?.evidenceDecision }));
  assert.equal(state.currentBest.candidateId, 'A');
  assert.ok(state.currentBest.frozenCandidate);
  assert.equal(state.currentBest.verified, false);
  state = await persistState(state);
  const original = await query().getBestCandidate(mission.id);
  assertBestCandidateExport(original);
  assert.equal(Buffer.from(original.bundle.files.find(f => f.path === 'run.py').content, 'base64').toString(), codeA);
  assert.equal(Buffer.from(original.bundle.files.find(f => f.path === 'reference_impl.py').content, 'base64').toString(), baselineCode);
  outcomes.push('automatic freeze and durable queue/journal replay retain original A before benchmark archive');
  const maintenance = createRuntimeMaintenanceService({ isManagedWorkspaceRuntimeMode: () => false, runAutomaticAdoption: unexpected,
    runKnowledgeMaintenance: unexpected, isMaximizeMission: () => false, refreshReferenceBenchmark: unexpected, refreshReferenceAgent: unexpected });
  const bound = JSON.stringify(state.currentBest);
  assert.equal(maintenance.advance({ state, runtimeMode: 'unavailable' }).changed, false);
  assert.equal(JSON.stringify(state.currentBest), bound, 'pure maintenance binding is idempotent');
  // Same Product route/journal/queue; reused sources have no generating Agent.
  {
    const trustDir = path.join(root, 'source-reuse-trust');
    const manager = createWorkspaceManager({ gitEnvironmentOptions: { configDir: trustDir } }), owners = [], native = [], completed = new Set();
    const trustSnapshot = async () => Promise.all((await readdir(trustDir)).sort().map(async name => ({ name, bytes: contentDigest(await readFile(path.join(trustDir, name))), mtime: (await stat(path.join(trustDir, name))).mtimeMs })));
    let current, clock = Date.now();
    const baselines = new Map(), workspaceObservations = [];
    let active = 0, peak = 0, preparations = 0, mutationPreparations = 0, tamperPrepared = null, failPersist = false, pendingRecovery = null;
    const target = { platform: 'cpu-contract', device: 'cpu' };
    const adapter = { id: 'source-pair-cpu', version: '1', languages: ['python'] };
    const environment = { id: 'source-pair-cpu', digest: contentDigest('source-pair-cpu-environment'), target,
      isolation: { kind: 'container', enforced: true }, fixture: true };
    const packageStore = createExecutionPackageStore({ rootDir: path.join(root, 'source-pair-cas'), now: () => new Date(clock),
      environments: { resolve: async id => { assert.equal(id, environment.id); return structuredClone(environment); } },
      adapters: { [adapter.id]: { ...adapter,
        prepare: async ({ packageDigest }) => ({ status: 'ready', packageDigest, environmentDigest: environment.digest,
          preparedArtifactDigest: contentDigest('cpu-artifact:' + packageDigest), resourceRelease: { confirmed: true } }),
        verifyPreparedArtifact: async ({ preparedArtifactDigest }) => ({ valid: true, preparedArtifactDigest }),
      } } });
    const packagePreparer = createBenchmarkPackagePreparer({ executionPackageStore: packageStore, packageAdapter: adapter,
      packagePort: { adapterId: adapter.id, language: 'python', environmentId: environment.id,
        candidateEntrypoint: 'run.py', acceptanceEntrypoint: 'oracle.py', checks: ['correctness', 'benchmark'] }, now: () => clock });
    const pairedByTask = new Map(), requestByTask = new Map();
    const historicalBest = structuredClone(state.currentBest);
    historicalBest.frozenCandidate.acceptance.benchmark.result.benchmark = original.bundle.manifest.testSpec.benchmark.requiredProfiles.map(profile =>
      ({ ...structuredClone(historicalBest.frozenCandidate.acceptance.benchmark.result.benchmark[0]), profile, settled: true, comparisonUsable: true }));
    historicalBest.frozenCandidate.evidenceDigest = contentDigest(canonicalJson({ identity: historicalBest.frozenCandidate.identity, acceptance: historicalBest.frozenCandidate.acceptance }));
    createCurrentBestSourceReference({ best: historicalBest, bundle: original.bundle });
    const oldPolicy = structuredClone(historicalBest), oldAcceptance = oldPolicy.frozenCandidate.acceptance;
    const oldDecision = { ...structuredClone(oldPolicy.evidenceDecision), policyVersion: 'historical-unrecognized-policy', schemaVersion: 'historical-unrecognized-schema' };
    oldPolicy.evidenceDecision = oldDecision; oldAcceptance.best.evidenceDecision = oldDecision;
    oldAcceptance.evidenceDecision = oldDecision; oldAcceptance.benchmark.evidenceDecision = oldDecision;
    if (oldAcceptance.gate) oldAcceptance.gate.decision = oldDecision;
    oldPolicy.frozenCandidate.evidenceDigest = contentDigest(canonicalJson({ identity: oldPolicy.frozenCandidate.identity, acceptance: oldAcceptance }));
    assert.throws(() => createBestCandidateExport({ best: oldPolicy, bundle: original.bundle }), error => error.code === 'BEST_CANDIDATE_EVIDENCE_MISMATCH');
    const historicalSource = createCurrentBestSourceReference({ best: oldPolicy, bundle: original.bundle });
    assert.equal(historicalSource.currentVerdict, null); assert.equal(historicalSource.acceptance.evidenceDecision.policyVersion, oldDecision.policyVersion);
    for (const mutate of [value => { value.frozenCandidate.acceptance.benchmark.result.benchmark[0].correctness.passed = false; },
      value => { value.frozenCandidate.acceptance.benchmark.result.benchmark = []; },
      value => { value.frozenCandidate.acceptance.benchmark.result.benchmark[0].settled = false; }]) {
      const incomplete = structuredClone(oldPolicy); mutate(incomplete);
      incomplete.frozenCandidate.evidenceDigest = contentDigest(canonicalJson({ identity: incomplete.frozenCandidate.identity, acceptance: incomplete.frozenCandidate.acceptance }));
      assert.throws(() => createCurrentBestSourceReference({ best: incomplete, bundle: original.bundle }), error => error.code === 'REFERENCE_REUSE_SOURCE_INCOMPLETE');
    }
    const tamperedSource = structuredClone(original.bundle); tamperedSource.files[0].content = Buffer.from('wrong bytes').toString('base64');
    assert.throws(() => createCurrentBestSourceReference({ best: historicalBest, bundle: tamperedSource }));
    const frozenReference = structuredClone(state.currentBest.frozenCandidate.reference);
    const cancelledSourceTask = { ...structuredClone(await queue.readTask(state.benchmark.testTaskId)),
      status: 'cancelled', result: null, remoteTaskId: null, startedAt: null,
      completedAt: new Date(clock).toISOString(), resourceRelease: { confirmed: true } };
    const sourceMission = { ...structuredClone(mission), projectId: 'source-reuse-project', currentBest: historicalBest,
      // Adoption leaves its orchestration Agent executing. This separate source
      // fixture models an explicitly terminal, released generating owner.
      agent: { ...structuredClone(state.agent), status: 'completed', currentAction: null }, appliedCandidateId: frozenReference.candidateId,
      candidateEvaluations: [structuredClone(state.candidateEvaluations.find(item => item.id === frozenReference.candidateId))],
      iterationStats: { round: state.iterationStats.round }, testMatrix: structuredClone(matrix),
      benchmark: { ...structuredClone(state.benchmark), status: 'cancelled', result: null,
        automaticFrozenCandidate: frozenReference, resourceRelease: { confirmed: true } }, workflowRecovery: {} };
    const reuseTemplate = path.join(root, 'reuse-template'); await mkdir(reuseTemplate);
    for (const file of original.bundle.files) { await mkdir(path.dirname(path.join(reuseTemplate, file.path)), { recursive: true }); await writeFile(path.join(reuseTemplate, file.path), Buffer.from(file.content, 'base64')); }
    const originalSource = JSON.stringify(sourceMission), sourceSelector = { from: 'current-best', sourceMissionId: mission.id, manifestDigest: original.bundle.manifestDigest };
    const shared = createOperatorTestQueue({ filePath: path.join(root, 'source-reuse-queue.jsonl'), serviceClient: {
      submit: async payload => { await packageStore.verifyAdmission(payload);
        assert.equal(payload.executionManifest, undefined, 'host manifest never travels as worker authority');
        assert.equal(payload.executionAdmission, undefined);
        assert.equal(payload.sourceIdentity, undefined);
        active++; peak = Math.max(peak, active); native.push(structuredClone(payload));
        const taskId = 'cpu-native-' + payload.requestId;
        pairedByTask.set(taskId, pairedReceipt(payload, taskId, native.length === 1 ? 8 : 12));
        requestByTask.set(taskId, payload.requestId);
        return { taskId, status: 'running' }; },
      get: async id => completed.has(requestByTask.get(id)) ? { taskId: id, status: 'completed', progress: 100,
        completedAt: new Date().toISOString(), resourceRelease: { confirmed: true }, result: structuredClone(pairedByTask.get(id)) }
        : { taskId: id, status: 'running' },
      cancel: unexpected,
    } });
    const save = async next => { if (failPersist) { failPersist = false; throw new Error('reuse-save-lost'); }
      current = structuredClone({ ...next, stateVersion: Number(next.stateVersion || 0) + 1 }); return current; };
    const verify = input => verifyReferenceReuse({ ...input, nowMs: clock,
      readBestCandidate: (value, id) => readCurrentBestSourceReference(value, id, store.read),
      readProjectImport: (value, selector) => readProjectImportSourceReference(value, selector, manager.readImportedSource),
      readFrozenCandidate: (value, id, digest) => readFrozenCandidateSourceReference(value, id, digest, store.read,
        async taskId => taskId === cancelledSourceTask.taskId ? structuredClone(cancelledSourceTask) : shared.readTask(taskId)),
      observeWorkspace: async (id, document, value) => {
        const target = value.missions.find(item => item.id === id), directory = workspaceDirForMission(id, target.repository, target.projectRoot);
        const indexPath = path.join(directory, '.git', 'index'), descriptor = path.join(target.projectRoot, 'project.json');
        const before = [await readFile(indexPath), await readFile(descriptor), await trustSnapshot()];
        const observation = await manager.captureCandidateSource({ workspace: directory, requiredFiles: document.bundle.files.map(file => file.path), readOnly: true });
        assert.deepEqual(await readFile(indexPath), before[0]); assert.deepEqual(await readFile(descriptor), before[1]);
        assert.deepEqual(await trustSnapshot(), before[2], 'read-only capture must not rewrite scoped runtime Git trust files');
        workspaceObservations.push({ id, nowMs: clock }); return observation;
      },
      readTask: async id => baselines.has(id) ? structuredClone(baselines.get(id)) : shared.readTask(id),
    });
    const j = createCommandJournal({ filePath: path.join(root, 'source-reuse-journal.jsonl') });
    const reg = { ...createCandidateCommands({ verifySourceReuse: verify, appendRuntimeEvent: () => {} }),
      ...createBenchmarkCommands({ addAuditEvent: () => {}, appendRuntimeEvent: () => {}, baselineMatchesMatrix, createSemanticTaskBinding, hashKey,
        isFixedOperatorMission: () => false, localC500Config: { executionMode: 'cpu' }, missionShapeKeyFor, normalizeBaselineKind,
        operatorTestQueue: shared, verifySourceReuse: verify, freezeCandidateSource: unexpected, readMissionRunPy: unexpected, resolveBaselineRunPlan,
        prepareExecutionPackage: async request => { preparations++; assert.equal(request.request.runPy, codeA); assert.equal(request.request.oracleRunPy, baselineCode);
          assert.deepEqual(Object.keys(request.missionRunPy.implementationFiles), ['helper.py'], 'source reuse excludes the frozen top-level oracle role');
          const prepared = await packagePreparer({ ...request, request: { ...request.request,
            executionManifest: { forged: true }, executionAdmission: { forged: true } } });
          assert.deepEqual(prepared.executionManifest, (await packageStore.inspectSource(prepared.packageDigest)).manifest,
            'the trusted assembly overwrites caller-supplied manifest metadata');
          assert.equal(prepared.executionAdmission.admissionId, prepared.admissionId);
          assert.equal(prepared.executionAdmission.forged, undefined, 'caller admission metadata is overwritten');
          if (tamperPrepared) tamperPrepared(prepared);
          return prepared; }, now: () => new Date(clock) }) };
    const app = createCandidateValidationService({ loadState: async () => structuredClone(current), persistState: save, executeCommand,
      journal: j, registry: reg, guardSupportedRuntimeAction: unexpected, guardMutation: unexpected, guardWorkflowTransition: unexpected,
      readPendingCandidate: store.read, verifySourceReuse: verify });
    const invoke = async (url, body) => { let response; const routes = createCandidateValidationRoutes({ workflow: app, readJson: async () => body,
      json: (_, status, data) => { response = { status, data }; } });
      assert.equal(await routes({ request: { method: 'POST' }, response: {}, url: new URL('http://localhost' + url) }), true); return response; };
    try {
      for (const id of ['validation-one', 'validation-two']) {
        const target = { ...structuredClone(mission), id, projectRoot: path.join(root, id), repository: path.join(root, id, 'repository') };
        const targetWorkspace = workspaceDirForMission(id, target.repository, target.projectRoot);
        await manager.ensure({ missionId: id, target: targetWorkspace, repository: 'fixture', template: reuseTemplate });
        await writeFile(path.join(target.projectRoot, 'project.json'), JSON.stringify({ owner: id, immutable: true }));
        current = { ...structuredClone(state), activeMissionId: id, missions: [target, structuredClone(sourceMission)],
          stateVersion: 0, commandJournalSeq: (await j.readAll()).at(-1)?.seq || 0, missionPaused: true,
          missionBudgetStartedAt: new Date(clock).toISOString(), missionBudgetMs: 180000, iterationStats: { round: 0 },
          agent: { runId: null, status: 'idle', messages: [] }, appliedCandidateId: null, patchApplied: false, candidateEvaluations: [],
          currentBest: { candidateId: null }, runHistory: [], benchmark: { status: 'idle' }, workflowRecovery: {}, decisionReview: { status: 'idle' }, stage: 'candidate',
          baseline: { ...structuredClone(state.baseline), evidence: { ...structuredClone(state.baseline.evidence), runId: 'baseline-' + id, testTaskId: 'baseline-task-' + id } } };
        const baselineRequest = { missionId: id, purpose: 'baseline', requestId: current.baseline.evidence.runId,
          candidate: { id: 'baseline-pytorch-reference', digest: contentDigest(baselineCode) }, metric: target.metric,
          matrix: structuredClone(matrix), baselineKind: current.baseline.kind, baselineSource: source, runPy: baselineCode, oracleRunPy: baselineCode,
          semanticBinding: createSemanticTaskBinding(target.semanticSnapshot, { testSpec: matrix.testSpec, oracleDigest: contentDigest(baselineCode), baselineDigest: contentDigest(baselineCode) }) };
        const baselinePayload = await packagePreparer({ request: baselineRequest, mission: target, matrix,
          missionRunPy: { content: baselineCode } });
        delete baselinePayload.executionManifest;
        delete baselinePayload.executionAdmission;
        const baselineTask = { taskId: current.baseline.evidence.testTaskId, remoteTaskId: 'native-baseline-' + id, status: 'completed',
          completedAt: new Date(clock).toISOString(), resourceRelease: { confirmed: true }, payload: baselinePayload,
          result: pairedReceipt(baselinePayload, 'native-baseline-' + id, 10) };
        current.baseline.evidence = buildBaselineEvidence({ ...current, benchmark: { ...baselinePayload, runId: baselinePayload.requestId,
          testTaskId: baselineTask.taskId, remoteTaskId: baselineTask.remoteTaskId, completedAt: baselineTask.completedAt,
          status: 'complete', resourceRelease: baselineTask.resourceRelease, executionPackage: baselineTask.result.executionPackage } }, baselineTask.result);
        assert.equal(current.baseline.evidence.qualification.complete, true);
        assert.deepEqual(current.baseline.evidence.qualification.resourceRelease, baselineTask.resourceRelease);
        baselines.set(baselineTask.taskId, baselineTask);
        const fresh = structuredClone(current), importUrl = '/api/missions/' + id + '/candidates/import-source';
        const oldRunPy = baselineTask.payload.runPy; baselineTask.payload.runPy = '# foreign oracle';
        await assert.rejects(invoke(importUrl, sourceSelector), error => error.code === 'REFERENCE_REUSE_BASELINE_INVALID'); baselineTask.payload.runPy = oldRunPy;
        await assert.rejects(invoke(importUrl, { ...sourceSelector, sourceOrigin: { kind: 'reference-reuse' } }), error => error.code === 'REFERENCE_REUSE_REQUEST_INVALID');
        current.missionBudgetStartedAt = new Date(clock - 180001).toISOString();
        await assert.rejects(invoke(importUrl, sourceSelector), error => error.code === 'REFERENCE_REUSE_REJECTED'); current = structuredClone(fresh);
        current.agent = { runId: 'foreign', status: 'running', resourceRelease: { confirmed: false } };
        await assert.rejects(invoke(importUrl, sourceSelector), error => error.code === 'MISSION_RESOURCE_RELEASE_PENDING'); current = structuredClone(fresh);
        failPersist = true;
        await assert.rejects(invoke(importUrl, sourceSelector), /reuse-save-lost/);
        const recovered = await reconcileCommandJournal(current, { journal: j, registry: reg }); assert.deepEqual(recovered.blocked, []);
        current = await save(recovered.state);
        const imported = await invoke(importUrl, sourceSelector); assert.equal(imported.data.idempotent, true);
        assert.equal(current.agent.runId, null); assert.equal(current.missionPaused, true); assert.equal(current.iterationStats.pendingValidation, undefined);
        assert.equal(current.candidateEvaluations[0].workspaceSource.dirty, false, 'clean actual diff is not forged into an Agent patch');
        if (id === 'validation-one') {
          for (const [label, mutate] of [
            ['prepared entrypoint', x => { x.runPy = '# foreign run.py'; }],
            ['prepared Oracle', x => { x.oracleRunPy = '# foreign Oracle'; }],
            ['prepared dependency', x => { x.implementationFiles['helper.py'] = '# foreign dependency'; }],
            ['prepared full matrix', x => { x.matrix.warmup = 1; }],
            ['prepared Mission', x => { x.missionId = 'foreign-Mission'; }],
            ['prepared run', x => { x.requestId = 'foreign-run'; }],
            ['prepared source generation', x => { x.candidate.sourceRunId = 'forged-generation'; }],
            ['missing trusted manifest', x => { delete x.executionManifest; }],
            ['missing trusted admission', x => { delete x.executionAdmission; }],
            ['valid wrong admission', x => { x.admissionId = contentDigest('foreign admission'); }],
            ['valid wrong artifact', x => { x.preparedArtifactDigest = contentDigest('foreign artifact'); }],
          ]) {
            tamperPrepared = mutate; mutationPreparations++;
            await assert.rejects(reg['start-benchmark'].prepare({ state: structuredClone(current), body: { purpose: 'candidate' },
              intent: { runId: 'cpu-negative-' + mutationPreparations }, recordIntent: unexpected, runEffect: async fn => fn() }),
            error => ['REFERENCE_REUSE_SOURCE_CHANGED', 'SEMANTIC_REFERENCE_SOURCE_CHANGED'].includes(error.code), label);
          }
          tamperPrepared = null;
          assert.equal(native.length, 0, 'prepared identity mutations cannot create backend work');
          assert.equal((await shared.readTasks()).length, 0);
        }
        await writeFile(path.join(targetWorkspace, 'run.py'), '# tamper');
        await assert.rejects(invoke('/api/actions/start-benchmark', { purpose: 'candidate' }), error => error.code === 'REFERENCE_REUSE_WORKSPACE_CHANGED');
        await writeFile(path.join(targetWorkspace, 'run.py'), codeA);
        await assert.rejects(invoke('/api/actions/start-benchmark', { purpose: 'candidate', matrix: {} }), error => error.code === 'REFERENCE_REUSE_REQUEST_INVALID');
        const beforeClock = current.missionBudgetStartedAt;
        if (id === 'validation-two') {
          const beforeSubmission = structuredClone(current); failPersist = true;
          await assert.rejects(invoke('/api/actions/start-benchmark', { purpose: 'candidate' }), /reuse-save-lost/);
          const prepared = (await j.readAll()).at(-1); assert.equal(prepared.status, 'prepared');
          pendingRecovery = { state: beforeSubmission, prepared };
          const view = await reconcileCommandJournal(current, { journal: j, registry: reg }); assert.deepEqual(view.blocked, []);
          current = view.state; // CPU view for observing the existing task; save is still lost.
        } else {
          const submitted = await invoke('/api/actions/start-benchmark', { purpose: 'candidate' }); assert.equal(submitted.status, 202);
        }
        assert.equal(current.benchmark.purpose, 'candidate'); assert.equal(current.agent.runId, null); assert.equal(current.agent.status, 'idle');
        assert.equal(current.missionBudgetStartedAt, beforeClock); assert.equal(current.missionPaused, true);
        owners.push(structuredClone(current));
      }
      assert.equal((await shared.readTasks()).filter(task => task.status === 'waiting').length, 2, 'both Missions wait in the same real queue before dispatch');
      assert.equal(preparations - mutationPreparations, 2);
      const beforeExpiryProbe = clock; clock += 180001;
      await assert.rejects(reg['start-benchmark'].validateApply({ state: pendingRecovery.state, payload: pendingRecovery.prepared.payload }),
        error => error.code === 'REFERENCE_REUSE_RECOVERY_UNCONFIRMED', 'expired waiting/active task cannot authorize recovery');
      assert.equal(native.length, 0); assert.equal((await shared.readTasks()).length, 2);
      clock = beforeExpiryProbe;

      for (const owner of owners) {
        let receipt;
        for (let i = 0; i < 100; i++) { await shared.process(); receipt = await shared.readTask(owner.benchmark.testTaskId);
          if (receipt.status === 'running') break; await new Promise(resolve => setTimeout(resolve, 5)); }
        assert.equal(receipt.status, 'running'); completed.add(owner.benchmark.runId); active--;
        for (let i = 0; i < 100; i++) { await shared.process(); receipt = await shared.readTask(owner.benchmark.testTaskId);
          if (receipt.status === 'completed') break; await new Promise(resolve => setTimeout(resolve, 5)); }
        assert.equal(receipt.status, 'completed');
        const beforeStats = JSON.stringify(owner.iterationStats); applyOperatorTestSnapshot(owner, receipt); settleIterationEvidenceRound(owner);
        assert.equal(owner.benchmark.status, 'complete'); assert.equal(owner.agent.runId, null); assert.equal(owner.missionPaused, true);
        assert.equal(JSON.stringify(owner.iterationStats), beforeStats, 'source validation is not a generation/performance round');
        const gate = evaluateAcceptGate(owner, receipt.result), comparisons = gate.decision.benchmark.comparisons;
        assert.equal(comparisons.length, 3);
        assert.ok(comparisons.every(item => item.usable && item.candidateSourceDigest === contentDigest(codeA)
          && item.referenceDigest === contentDigest(baselineCode) && item.environmentDigest
          && item.acceptanceDigest && item.testSpecDigest));
        assert.equal(gate.decision.benchmark.comparisonUsable, true);
        assert.equal(gate.passed, owner.activeMissionId === 'validation-one', 'source qualification cannot approve a 20% regression');
        assert.equal(owner.benchmark.result.sourceIdentity, undefined, 'the result is not the authority for source qualification');
        assert.equal(owner.benchmark.candidate.sourceRunId, null);
        assert.equal(owner.candidateEvaluations[0].sourceObservation, undefined, 'generation observation contract stays unchanged');
        assert.ok(receipt.result.benchmark.every(row => row.measurementEvidence.pairing.method === 'interleaved-abba'
          && row.samples === 200 && row.warmup === 50 && row.measurementEvidence.maxSettlements === 8
          && row.measurementEvidence.tolerance === .02));
        const owningMission = owner.missions.find(item => item.id === owner.activeMissionId);
        const historyBinding = buildExpectedDiagnosticBinding({ activeMissionId: owner.activeMissionId,
          missions: [owningMission], benchmark: owner.benchmark });
        assert.deepEqual(historyBinding.sourceIdentity, buildExpectedDiagnosticBinding(owner).sourceIdentity);
        const archived = structuredClone(owner), domain = createMissionProjectState({ rootDir: '', workspaceDir: '',
          workspaceDirForMission: id => 'memory/' + id, missionSourceDirFor: id => 'memory/' + id + '/source' });
        domain.resetMissionRunState(archived, 'archive CPU source qualification');
        assert.equal(archived.iterationStats.roundFacts, undefined,
          'source validation has no Agent round to archive or invent');
        const base = baselines.get(owner.baseline.evidence.testTaskId);
        const report = buildIterationEvaluation({ missionId: owningMission.id, records: [
          traceRecord('mission', owningMission, owningMission.id, owningMission),
          traceRecord('test', owningMission, base.payload.requestId, { ...base.payload, runId: base.payload.requestId,
            purpose: 'baseline', status: 'complete', remoteTaskId: base.remoteTaskId, executionPackage: base.result.executionPackage, result: base.result }),
          traceRecord('test', owningMission, owner.benchmark.runId, owner.benchmark),
        ] });
        assert.deepEqual(report.performance[0].profiles.map(row => row.comparison).sort((a, b) => a.profile.localeCompare(b.profile)),
          [...comparisons].sort((a, b) => a.profile.localeCompare(b.profile)), 'trace evaluation uses the same frozen expectation');
        for (const [label, mutate] of [
          ['old record without host facts', x => { delete x.benchmark.sourceIdentity; }],
          ['worker-only proof', x => { x.benchmark.result.sourceIdentity = x.benchmark.sourceIdentity; delete x.benchmark.sourceIdentity; }],
          ['missing entrypoint SHA', x => { delete x.benchmark.sourceIdentity.executionManifest.layers[0].files[0].digest; }],
          ['different closure', x => { x.benchmark.sourceIdentity.sourceManifest.files[0].digest = contentDigest('foreign dependency bytes'); }],
          ['different actual entrypoint', x => { x.benchmark.result.measurementBinding.candidateSourceDigest = contentDigest('foreign run.py bytes'); }],
          ['different Oracle', x => { x.benchmark.sourceIdentity.sourceManifest.baselineDigest = contentDigest('foreign Oracle bytes'); }],
          ['different specification', x => { x.benchmark.sourceIdentity.executionManifest.acceptance.testSpecDigest = contentDigest('foreign spec'); }],
          ['different environment', x => { x.benchmark.sourceIdentity.executionManifest.environment.digest = contentDigest('foreign environment'); }],
          ['different package', x => { x.benchmark.executionPackage.packageDigest = contentDigest('foreign package'); }],
          ['different admission', x => { delete x.benchmark.executionPackage.admissionId; }],
          ['valid wrong host admission', x => { x.benchmark.executionPackage.admissionId = contentDigest('foreign host admission'); }],
          ['different prepared artifact', x => { delete x.benchmark.executionPackage.preparedArtifactDigest; }],
          ['valid wrong host artifact', x => { x.benchmark.executionPackage.preparedArtifactDigest = contentDigest('foreign host artifact'); }],
          ['valid wrong actual admission', x => { x.benchmark.result.executionPackage.admissionId = contentDigest('foreign actual admission'); }],
          ['valid wrong actual artifact', x => { x.benchmark.result.executionPackage.preparedArtifactDigest = contentDigest('foreign actual artifact'); }],
          ['missing original admission', x => { delete x.benchmark.sourceIdentity.executionAdmission; }],
          ['different original admission receipt', x => { x.benchmark.sourceIdentity.executionAdmission.preparationId = 'foreign-preparation'; }],
          ['different workspace', x => { x.benchmark.executionPackage.workspaceId = 'foreign-workspace'; }],
          ['different Mission', x => { x.benchmark.sourceIdentity.executionManifest.binding.missionId = 'foreign-Mission'; }],
          ['different origin', x => { x.benchmark.sourceOrigin.manifestDigest = contentDigest('foreign origin'); }],
          ['missing origin', x => { delete x.benchmark.sourceOrigin; }],
          ['unclaimed Agent', x => { x.agent.runId = 'unclaimed-Agent'; }],
          ['Agent candidate without source run', x => { delete x.benchmark.sourceIdentity; delete x.benchmark.sourceOrigin;
            delete x.benchmark.candidate.sourceOrigin; delete x.benchmark.candidate.digestKind; delete x.candidateEvaluations[0].sourceOrigin; }],
          ['foreign backend task', x => { x.benchmark.result.measurementBinding.binding.taskId = 'foreign-backend-task'; }],
          ['foreign run', x => { x.benchmark.result.measurementBinding.binding.runId = 'foreign-run'; }],
          ['forged source generation', x => { x.benchmark.result.measurementBinding.binding.sourceRunId = 'historical-generation'; }],
          ['incomplete formal pairing', x => { x.benchmark.result.benchmark[0].measurementEvidence.pairing.withinPairAgreement = false; }],
        ]) {
          const changed = structuredClone(owner); mutate(changed);
          const rejected = evaluateAcceptGate(changed, changed.benchmark.result);
          assert.equal(rejected.decision.benchmark.comparisonUsable, false, label);
          assert.equal(rejected.passed, false, label);
        }
        const advance = createRuntimeAdvanceService({ autopilot: { advance: unexpected }, advanceIteration: unexpected,
          iteration: {}, reconcileWorkflowState: unexpected, detectGuard: () => null, releaseResources: unexpected });
        assert.equal((await advance.advance({ state: owner })).actions.iteration, 'paused');
        const ordinary = structuredClone(owner); ordinary.iterationStats.loopStatusReason = 'external_verification'; ordinary.missionPaused = true;
        ordinary.benchmark.snapshotFingerprint = null; delete ordinary.benchmark.sourceOrigin;
        const forged = structuredClone(receipt); forged.result.sourceOrigin = { kind: 'reference-reuse' }; applyOperatorTestSnapshot(ordinary, forged);
        assert.equal(ordinary.missionPaused, false, 'worker provenance cannot preserve source-reuse pause');
        owner.iterationStats.loopStatusReason = 'external_verification'; owner.benchmark.snapshotFingerprint = null;
        applyOperatorTestSnapshot(owner, receipt); assert.equal(owner.missionPaused, true, 'host provenance preserves pause after diagnostic recovery');
      }
      clock += 180001;
      const recoveryEffects = native.length, recoveryQueueCount = (await shared.readTasks()).length;
      const expiredRecovered = await reconcileCommandJournal(pendingRecovery.state, { journal: j, registry: reg });
      assert.deepEqual(expiredRecovered.blocked, [], 'exact already terminal released original request may project after expiry');
      assert.equal(expiredRecovered.state.benchmark.runId, pendingRecovery.prepared.payload.runId);
      assert.equal(expiredRecovered.state.missionBudgetStartedAt, pendingRecovery.state.missionBudgetStartedAt);
      assert.equal(native.length, recoveryEffects); assert.equal((await shared.readTasks()).length, recoveryQueueCount);
      const admitted = pendingRecovery.state.candidateEvaluations[0];
      const evidence = { ...pendingRecovery.prepared.payload.sourceReuseSubmission, taskId: pendingRecovery.prepared.payload.taskId, runId: pendingRecovery.prepared.payload.runId };
      for (const wrong of [{ ...evidence, taskId: 'missing' }, { ...evidence, runId: 'foreign' }, { ...evidence, requestDigest: contentDigest('foreign') },
        { ...evidence, targetClock: { ...evidence.targetClock, budgetMs: 120000 } }])
        await assert.rejects(verify({ state: pendingRecovery.state, candidate: admitted, admitted: true, recordedSubmission: wrong }),
          error => error.code === (wrong.taskId === 'missing' ? 'OPERATOR_TEST_QUEUE_NOT_FOUND' : 'REFERENCE_REUSE_RECOVERY_UNCONFIRMED'));
      await assert.rejects(verify({ state: pendingRecovery.state, candidate: admitted, admitted: true }), error => error.code === 'REFERENCE_REUSE_REJECTED');
      assert.equal(native.length, recoveryEffects);
      assert.ok(workspaceObservations.some(item => item.nowMs === clock), 'expired known-task recovery uses the same read-only Workspace port');
      assert.equal(peak, 1); assert.equal(native.length, 2); assert.ok(native.every(item => item.purpose === 'candidate' && item.runPy === codeA && !item.candidate.sourceRunId));
      assert.equal(JSON.stringify(sourceMission), originalSource, 'historical source/clock is untouched');
      for (let index = 0; index < owners.length; index++) {
        let stopped = structuredClone(owners[index]); const originalClock = stopped.missionBudgetStartedAt;
        const control = createMissionControlService({ loadState: async () => stopped, persistState: async value => (stopped = structuredClone(value)),
          agentRuntime: { cancelRun: unexpected }, operatorTestQueue: shared, appendRuntimeEvent: () => {}, addAuditEvent: () => {} });
        const result = await control.stopMission(); assert.equal(result.statusCode, 200);
        assert.equal(stopped.missionPaused, true); assert.equal(stopped.iterationStats.loopStatus, 'stopped');
        assert.equal(stopped.missionBudgetStartedAt, originalClock); assert.equal(stopped.agent.runId, null);
        assert.equal(stopped.iterationStats.round, 0); owners[index] = stopped;
      }
      await writeFile(path.join(root, 'source-reuse-restart.json'), JSON.stringify(owners));
      const reopened = JSON.parse(await readFile(path.join(root, 'source-reuse-restart.json'), 'utf8'));
      assert.ok(reopened.every(owner => owner.benchmark.resourceRelease.confirmed && owner.benchmark.sourceOrigin.kind === 'reference-reuse' && !owner.agent.runId));
      assert.ok(reopened.every(owner => evaluateAcceptGate(owner, owner.benchmark.result).decision.benchmark.comparisonUsable),
        'restart reads the original frozen admission identities without a new current-time admission check');
      assert.equal((await shared.readTasks()).length, 2);
      outcomes.push('two paused source-reference Missions: real route/journal/CAS/preparation/shared queue/formal sampler/Gate/recovery; fully bound null source, regression refusal and source/package/spec/origin tamper negatives; zero Agent and zero iteration rounds');

      // A separate zero-Agent Mission measures the exact cancelled ordinary
      // source. Its original cancellation provides no result or Gate verdict.
      clock += 1000;
      const id = 'validation-frozen', frozenSelector = { from: 'frozen-candidate',
        sourceMissionId: mission.id, manifestDigest: frozenReference.manifestDigest };
      const targetMission = { ...structuredClone(mission), id, projectId: sourceMission.projectId,
        projectRoot: path.join(root, id), repository: path.join(root, id, 'repository') };
      const targetWorkspace = workspaceDirForMission(id, targetMission.repository, targetMission.projectRoot);
      await manager.ensure({ missionId: id, target: targetWorkspace, repository: 'fixture', template: reuseTemplate });
      await writeFile(path.join(targetMission.projectRoot, 'project.json'), JSON.stringify({ owner: id, immutable: true }));
      current = { ...structuredClone(state), activeMissionId: id, missions: [targetMission, structuredClone(sourceMission)],
        stateVersion: 0, commandJournalSeq: (await j.readAll()).at(-1)?.seq || 0, missionPaused: true,
        missionBudgetStartedAt: new Date(clock).toISOString(), missionBudgetMs: 180000, iterationStats: { round: 0 },
        agent: { runId: null, status: 'idle', messages: [] }, appliedCandidateId: null, patchApplied: false,
        candidateEvaluations: [], currentBest: { candidateId: null }, runHistory: [], benchmark: { status: 'idle' },
        workflowRecovery: {}, decisionReview: { status: 'idle' }, stage: 'candidate',
        baseline: { ...structuredClone(state.baseline), evidence: { ...structuredClone(state.baseline.evidence),
          runId: 'baseline-' + id, testTaskId: 'baseline-task-' + id } } };
      const baselineRequest = { missionId: id, purpose: 'baseline', requestId: current.baseline.evidence.runId,
        candidate: { id: 'baseline-pytorch-reference', digest: contentDigest(baselineCode) }, metric: targetMission.metric,
        matrix: structuredClone(matrix), baselineKind: current.baseline.kind, baselineSource: source,
        runPy: baselineCode, oracleRunPy: baselineCode,
        semanticBinding: createSemanticTaskBinding(targetMission.semanticSnapshot, { testSpec: matrix.testSpec,
          oracleDigest: contentDigest(baselineCode), baselineDigest: contentDigest(baselineCode) }) };
      const baselinePayload = await packagePreparer({ request: baselineRequest, mission: targetMission, matrix, missionRunPy: { content: baselineCode } });
      delete baselinePayload.executionManifest; delete baselinePayload.executionAdmission;
      const baselineTask = { taskId: current.baseline.evidence.testTaskId, remoteTaskId: 'native-baseline-' + id,
        status: 'completed', completedAt: new Date(clock).toISOString(), resourceRelease: { confirmed: true },
        payload: baselinePayload, result: pairedReceipt(baselinePayload, 'native-baseline-' + id, 10) };
      current.baseline.evidence = buildBaselineEvidence({ ...current, benchmark: { ...baselinePayload,
        runId: baselinePayload.requestId, testTaskId: baselineTask.taskId, remoteTaskId: baselineTask.remoteTaskId,
        completedAt: baselineTask.completedAt, status: 'complete', resourceRelease: baselineTask.resourceRelease,
        executionPackage: baselineTask.result.executionPackage } }, baselineTask.result);
      baselines.set(baselineTask.taskId, baselineTask);
      const freshFrozen = structuredClone(current), importUrl = '/api/missions/' + id + '/candidates/import-source';
      const readFrozen = value => readFrozenCandidateSourceReference(value, mission.id, frozenReference.manifestDigest,
        store.read, async () => structuredClone(cancelledSourceTask));
      const sourceDocument = await readFrozen(current);
      assert.equal(sourceDocument.currentVerdict, null); assert.equal(sourceDocument.sourceReceipt.status, 'cancelled');
      assert.equal(sourceDocument.acceptance, undefined); assert.equal(sourceDocument.bundle.manifestDigest, frozenReference.manifestDigest);
      for (const [label, mutate] of [
        ['foreign Project', value => { value.missions[1].projectId = 'foreign'; }],
        ['unknown source outcome', value => { value.missions[1].benchmark.status = 'unknown'; }],
        ['active source', value => { value.missions[1].benchmark.status = 'running'; }],
        ['active source Agent despite release flag', value => { value.missions[1].agent.status = 'executing'; }],
        ['unreleased source', value => { value.missions[1].agent.resourceRelease.confirmed = false; }],
        ['foreign source run', value => { value.missions[1].agent.runId = 'foreign'; }],
        ['foreign source candidate', value => { value.missions[1].candidateEvaluations[0].patchDigest = contentDigest('foreign'); }],
        ['foreign source semantic', value => { value.missions[1].semanticSnapshot.digest = contentDigest('foreign'); }],
        ['changed source spec', value => { value.missions[1].testMatrix.warmup = 1; }],
        ['blocked source command', value => { value.missions[1].workflowRecovery = { commandRecovery: { status: 'blocked' } }; }],
      ]) {
        const invalid = structuredClone(freshFrozen); mutate(invalid);
        await assert.rejects(readFrozen(invalid), error => ['REFERENCE_REUSE_SOURCE_INVALID', 'MISSION_RESOURCE_RELEASE_PENDING'].includes(error.code), label);
      }
      await assert.rejects(readFrozenCandidateSourceReference(current, mission.id, contentDigest('foreign manifest'), store.read,
        async () => structuredClone(cancelledSourceTask)), error => error.code === 'REFERENCE_REUSE_SOURCE_INVALID');
      const staleRun = current.baseline.evidence.runId; current.baseline.evidence.runId = 'stale-baseline';
      await assert.rejects(invoke(importUrl, frozenSelector), error => error.code === 'REFERENCE_REUSE_BASELINE_INVALID'); current.baseline.evidence.runId = staleRun;
      const imported = await invoke(importUrl, frozenSelector); assert.equal(imported.status, 200);
      assert.equal(current.candidateEvaluations[0].sourceOrigin.from, 'frozen-candidate');
      assert.equal(current.candidateEvaluations[0].sourceOrigin.sourceReceiptStatus, 'cancelled');
      assert.equal(current.candidateEvaluations[0].sourceRunId, null); assert.equal(current.benchmark.status, 'idle');
      assert.equal(evaluateAcceptGate(current).passed, false, 'source admission alone imports no measurement or Gate verdict');
      const originalTargetClock = current.missionBudgetStartedAt;
      assert.equal((await invoke('/api/actions/start-benchmark', { purpose: 'candidate' })).status, 202);
      let frozenReceipt;
      for (let i = 0; i < 100; i++) { await shared.process(); frozenReceipt = await shared.readTask(current.benchmark.testTaskId);
        if (frozenReceipt.status === 'running') break; await new Promise(resolve => setTimeout(resolve, 5)); }
      assert.equal(frozenReceipt.status, 'running'); completed.add(current.benchmark.runId); active--;
      for (let i = 0; i < 100; i++) { await shared.process(); frozenReceipt = await shared.readTask(current.benchmark.testTaskId);
        if (frozenReceipt.status === 'completed') break; await new Promise(resolve => setTimeout(resolve, 5)); }
      assert.equal(frozenReceipt.status, 'completed'); applyOperatorTestSnapshot(current, frozenReceipt);
      const frozenGate = evaluateAcceptGate(current, frozenReceipt.result);
      assert.equal(frozenGate.decision.benchmark.comparisonUsable, true);
      assert.equal(frozenGate.passed, false, 'new measurement independently rejects the same 20% regression');
      for (const mutate of [value => { value.benchmark.sourceOrigin.sourceReceiptDigest = contentDigest('tampered receipt'); },
        value => { value.benchmark.sourceOrigin.sourceReceiptStatus = 'completed'; },
        value => { value.benchmark.sourceIdentity.sourceReceipt.sourceRunId = 'foreign'; },
        value => { delete value.benchmark.sourceIdentity.sourceReceipt; }]) {
        const changed = structuredClone(current); mutate(changed);
        assert.equal(evaluateAcceptGate(changed, changed.benchmark.result).decision.benchmark.comparisonUsable, false);
      }
      assert.equal(current.agent.runId, null); assert.deepEqual(current.runHistory, []);
      assert.equal(current.iterationStats.roundBudget, undefined); assert.equal(current.iterationStats.round, 0);
      assert.equal(current.missionBudgetStartedAt, originalTargetClock); assert.equal((await shared.readTasks()).length, 3);
      assert.equal(JSON.stringify(sourceMission), originalSource); assert.equal(cancelledSourceTask.result, null);
      outcomes.push('released cancelled ordinary frozen source: exact public selector/host reader/journal/CAS/own baseline/shared queue; zero-Agent new measurement, no imported verdict, receipt/identity negatives and independent regression refusal');

      // A registered Project snapshot is source authority without a historical
      // Agent, candidate receipt, clock or verdict. Use the real Git importer,
      // real immutable-blob reader and actual managed Mission Workspace.
      {
        clock += 1000;
        const importedId = 'validation-project-import', importSource = path.join(root, 'project-import-input');
        await mkdir(importSource);
        for (const file of original.bundle.files) await writeFile(path.join(importSource, file.path), Buffer.from(file.content, 'base64'));
        await manager.snapshotGit(['init', '--template='], importSource);
        await manager.snapshotGit(['config', 'user.name', 'Source admission fixture'], importSource);
        await manager.snapshotGit(['config', 'user.email', 'fixture@local.invalid'], importSource);
        await manager.snapshotGit(['config', 'core.autocrlf', 'false'], importSource);
        await manager.snapshotGit(['add', '.'], importSource);
        await manager.snapshotGit(['commit', '-m', 'independent source input'], importSource);
        const imported = await manager.importSourceRepository({ sourceRepository: importSource, root: path.join(root, 'imported-project') });
        const project = { id: 'project-import-owner', root: imported.root, repository: imported.repository,
          sourceRoot: imported.sourceRoot, runtimeRoot: imported.runtimeRoot, sourceImport: imported.sourceImport };
        const target = { ...structuredClone(mission), id: importedId, projectId: project.id,
          projectRoot: project.root, repository: project.repository };
        target.semanticSnapshot = freezeSemanticSnapshot(createSemanticSnapshot({ mission: target, semanticDraft: { operator: 'identity',
          inputs: [{ name: 'x', dtype: 'float32', shape: [1] }], outputs: [{ name: 'y', dtype: 'float32', shape: [1] }], math: { formula: 'y=x' } } }));
        const importedWorkspace = workspaceDirForMission(importedId, target.repository, target.projectRoot);
        await manager.ensure({ missionId: importedId, target: importedWorkspace, repository: target.repository, mode: 'snapshot' });
        await writeFile(path.join(target.projectRoot, 'project.json'), JSON.stringify(project));
        const fileDescriptors = original.bundle.files.map(({ path, digest, size }) => ({ path, digest, size })).sort((a, b) => a.path.localeCompare(b.path));
        const importedSelector = { from: 'project-import', sourceProjectId: project.id, importedHead: imported.sourceImport.importedHead,
          snapshotDigest: imported.sourceImport.snapshotDigest, sourceDigest: contentDigest(canonicalJson({ entrypoint: 'run.py', files: fileDescriptors })) };
        current = { ...structuredClone(state), activeMissionId: importedId, activeProjectId: project.id,
          projects: [structuredClone(project)], missions: [target, structuredClone(sourceMission)],
          stateVersion: 0, commandJournalSeq: (await j.readAll()).at(-1)?.seq || 0, missionPaused: true,
          missionBudgetStartedAt: new Date(clock).toISOString(), missionBudgetMs: 180000, iterationStats: { round: 0 },
          agent: { runId: null, status: 'idle', messages: [] }, appliedCandidateId: null, patchApplied: false,
          candidateEvaluations: [], currentBest: { candidateId: null }, runHistory: [], benchmark: { status: 'idle' },
          workflowRecovery: {}, decisionReview: { status: 'idle' }, stage: 'candidate',
          baseline: { ...structuredClone(state.baseline), evidence: { ...structuredClone(state.baseline.evidence),
            runId: 'baseline-' + importedId, testTaskId: 'baseline-task-' + importedId } } };
        const importedBaselineRequest = { missionId: importedId, purpose: 'baseline', requestId: current.baseline.evidence.runId,
          candidate: { id: 'baseline-pytorch-reference', digest: contentDigest(baselineCode) }, metric: target.metric,
          matrix: structuredClone(matrix), baselineKind: current.baseline.kind, baselineSource: source,
          runPy: baselineCode, oracleRunPy: baselineCode,
          semanticBinding: createSemanticTaskBinding(target.semanticSnapshot, { testSpec: matrix.testSpec,
            oracleDigest: contentDigest(baselineCode), baselineDigest: contentDigest(baselineCode) }) };
        const importedBaselinePayload = await packagePreparer({ request: importedBaselineRequest, mission: target, matrix, missionRunPy: { content: baselineCode } });
        delete importedBaselinePayload.executionManifest; delete importedBaselinePayload.executionAdmission;
        const importedBaseline = { taskId: current.baseline.evidence.testTaskId, remoteTaskId: 'native-baseline-' + importedId,
          status: 'completed', completedAt: new Date(clock).toISOString(), resourceRelease: { confirmed: true },
          payload: importedBaselinePayload, result: pairedReceipt(importedBaselinePayload, 'native-baseline-' + importedId, 10) };
        current.baseline.evidence = buildBaselineEvidence({ ...current, benchmark: { ...importedBaselinePayload,
          runId: importedBaselinePayload.requestId, testTaskId: importedBaseline.taskId, remoteTaskId: importedBaseline.remoteTaskId,
          completedAt: importedBaseline.completedAt, status: 'complete', resourceRelease: importedBaseline.resourceRelease,
          executionPackage: importedBaseline.result.executionPackage } }, importedBaseline.result);
        baselines.set(importedBaseline.taskId, importedBaseline);
        const freshImport = structuredClone(current), importedUrl = '/api/missions/' + importedId + '/candidates/import-source';
        const readImport = (value = current, selector = importedSelector) => readProjectImportSourceReference(value, selector, manager.readImportedSource);
        const document = await readImport();
        assert.equal(document.currentVerdict, null); assert.equal(document.acceptance, undefined);
        assert.equal(document.sourceReceipt.projectId, project.id);
        assert.deepEqual(document.bundle.manifest.files, fileDescriptors);
        assert.equal(document.bundle.baseline.digest, contentDigest(baselineCode));
        const rejectImport = async (label, mutate, codes = ['REFERENCE_REUSE_REJECTED', 'REFERENCE_REUSE_SOURCE_INVALID', 'REFERENCE_REUSE_BASELINE_INVALID']) => {
          current = structuredClone(freshImport); mutate(current);
          await assert.rejects(invoke(importedUrl, importedSelector), error => codes.includes(error.code), label);
          assert.equal((await shared.readTasks()).length, 3, label + ' starts no queue work');
          current = structuredClone(freshImport);
        };
        for (const [label, mutate] of [
          ['foreign active Project', value => { value.activeProjectId = 'foreign'; }],
          ['foreign Mission Project', value => { value.missions[0].projectId = 'foreign'; }],
          ['foreign repository', value => { value.missions[0].repository = importSource; }],
          ['missing import receipt', value => { delete value.projects[0].sourceImport; }],
          ['changed import snapshot', value => { value.projects[0].sourceImport.snapshotDigest = contentDigest('different snapshot'); }],
          ['changed imported head', value => { value.projects[0].sourceImport.importedHead = 'a'.repeat(40); }],
          ['missing baseline', value => { value.baseline = { status: 'idle' }; }],
          ['forged baseline evidence', value => { value.baseline.evidence.value = 1; }],
          ['foreign baseline receipt', value => { value.baseline.evidence.testTaskId = 'baseline-task-validation-one'; }],
          ['changed independent oracle', value => { value.baseline.oracleRunPy = '# changed oracle'; }],
          ['missing clock', value => { delete value.missionBudgetStartedAt; }],
          ['expired clock', value => { value.missionBudgetStartedAt = new Date(clock - 180001).toISOString(); }],
          ['nonfinite budget', value => { value.missionBudgetMs = Infinity; }],
          ['unpaused target', value => { value.missionPaused = false; }],
          ['previous generation run', value => { value.agent.runId = 'previous-generation'; }],
          ['previous run history', value => { value.runHistory = [{ runId: 'old' }]; }],
          ['previous round', value => { value.iterationStats.round = 1; }],
          ['missing declared dependency', value => { value.missions[0].sourceFiles = value.missions[0].sourceFiles.filter(file => file.path !== 'helper.py'); }],
        ]) await rejectImport(label, mutate, ['REFERENCE_REUSE_REJECTED', 'REFERENCE_REUSE_SOURCE_INVALID', 'REFERENCE_REUSE_SOURCE_CHANGED', 'REFERENCE_REUSE_BASELINE_INVALID']);
        for (const body of [
          { ...importedSelector, sourceProjectId: 'foreign' },
          { ...importedSelector, importedHead: 'a'.repeat(40) },
          { ...importedSelector, snapshotDigest: contentDigest('different snapshot') },
          { ...importedSelector, sourceDigest: contentDigest('different source') },
          { ...importedSelector, sourceRunId: 'invented-Agent' },
          { ...importedSelector, sourceOrigin: { kind: 'hostProjectImport' } },
          { ...importedSelector, files: [] },
        ]) await assert.rejects(invoke(importedUrl, body), error => ['REFERENCE_REUSE_REQUEST_INVALID', 'REFERENCE_REUSE_SOURCE_INVALID', 'REFERENCE_REUSE_SOURCE_CHANGED'].includes(error.code));
        const originalBaseline = structuredClone(importedBaseline);
        for (const [label, mutate] of [
          ['unreleased baseline', value => { value.resourceRelease.confirmed = false; }],
          ['unknown baseline release', value => { value.resourceRelease = { status: 'unknown' }; }],
          ['missing baseline release', value => { delete value.resourceRelease; }],
          ['foreign baseline owner', value => { value.payload.missionId = 'foreign'; }],
          ['changed raw baseline oracle', value => { value.payload.oracleRunPy = '# foreign oracle'; }],
          ['failed baseline', value => { value.status = 'failed'; }],
          ['missing baseline result', value => { value.result = null; }],
        ]) {
          const invalid = structuredClone(originalBaseline); mutate(invalid); baselines.set(importedBaseline.taskId, invalid);
          await assert.rejects(invoke(importedUrl, importedSelector), error => error.code === 'REFERENCE_REUSE_BASELINE_INVALID', label);
        }
        baselines.set(importedBaseline.taskId, originalBaseline);
        for (const [label, filename, content] of [
          ['changed entrypoint', 'run.py', '# changed'], ['changed dependency', 'helper.py', '# changed'],
          ['changed oracle file', 'reference_impl.py', '# changed'], ['extra changed source', 'extra.py', '# extra'],
        ]) {
          await writeFile(path.join(importedWorkspace, filename), content);
          await assert.rejects(invoke(importedUrl, importedSelector), error => error.code === 'REFERENCE_REUSE_WORKSPACE_CHANGED', label);
          const originalFile = original.bundle.files.find(file => file.path === filename);
          if (originalFile) await writeFile(path.join(importedWorkspace, filename), Buffer.from(originalFile.content, 'base64'));
          else await rm(path.join(importedWorkspace, filename));
        }
        await rm(path.join(importedWorkspace, 'helper.py'));
        await assert.rejects(invoke(importedUrl, importedSelector), error => error.code === 'ENOENT' || error.code === 'REFERENCE_REUSE_WORKSPACE_CHANGED', 'missing actual dependency');
        await writeFile(path.join(importedWorkspace, 'helper.py'), Buffer.from(original.bundle.files.find(file => file.path === 'helper.py').content, 'base64'));
        // Git symlink-mode objects can be built portably without creating an OS
        // symlink or obtaining Windows symlink privileges. They are never run.
        const helperBlob = (await manager.snapshotGit(['rev-parse', project.sourceImport.importedHead + ':helper.py'], project.repository)).stdout.trim();
        await manager.snapshotGit(['update-index', '--cacheinfo', '120000,' + helperBlob + ',helper.py'], project.repository);
        const linkedTree = (await manager.snapshotGit(['write-tree'], project.repository)).stdout.trim();
        const linkedHead = (await manager.snapshotGit(['commit-tree', linkedTree, '-m', 'unsupported symbolic-link tree'], project.repository)).stdout.trim();
        const linkedProject = structuredClone(project); linkedProject.sourceImport.importedHead = linkedHead;
        await assert.rejects(manager.readImportedSource({ project: linkedProject, paths: ['helper.py'] }), error => error.code === 'REFERENCE_REUSE_SOURCE_INVALID');
        await manager.snapshotGit(['read-tree', project.sourceImport.importedHead], project.repository);
        await writeFile(path.join(importSource, 'run.py'), '# later original source edit');
        assert.deepEqual(await readImport(), document, 'later source-tree edits cannot replace immutable imported Git blobs');
        const journalBefore = (await j.readAll()).length, nativeBefore = native.length, queueBefore = (await shared.readTasks()).length;
        const accepted = await invoke(importedUrl, importedSelector); assert.equal(accepted.status, 200);
        const admittedCandidate = structuredClone(current.candidateEvaluations[0]), originalImportClock = current.missionBudgetStartedAt;
        assert.equal(admittedCandidate.sourceOrigin.from, 'project-import'); assert.equal(admittedCandidate.sourceRunId, null);
        assert.equal(admittedCandidate.patchDigest, importedSelector.sourceDigest); assert.equal(admittedCandidate.workspaceSource.dirty, false);
        assert.equal(current.agent.runId, null); assert.equal(current.missionPaused, true);
        assert.equal(current.benchmark.status, 'idle'); assert.equal(evaluateAcceptGate(current).passed, false);
        assert.equal(native.length, nativeBefore); assert.equal((await shared.readTasks()).length, queueBefore);
        assert.equal((await invoke(importedUrl, importedSelector)).data.idempotent, true);
        assert.equal((await j.readAll()).length, journalBefore + 1, 'duplicate admission does not create a second command');
        await writeFile(path.join(importedWorkspace, 'helper.py'), '# post-admission tamper');
        await assert.rejects(invoke(importedUrl, importedSelector), error => error.code === 'REFERENCE_REUSE_WORKSPACE_CHANGED', 'idempotent import rechecks Workspace');
        await assert.rejects(invoke('/api/actions/start-benchmark', { purpose: 'candidate' }), error => error.code === 'REFERENCE_REUSE_WORKSPACE_CHANGED', 'submission rechecks Workspace');
        await writeFile(path.join(importedWorkspace, 'helper.py'), Buffer.from(original.bundle.files.find(file => file.path === 'helper.py').content, 'base64'));
        assert.equal((await invoke('/api/actions/start-benchmark', { purpose: 'candidate' })).status, 202);
        let importedReceipt;
        for (let i = 0; i < 100; i++) { await shared.process(); importedReceipt = await shared.readTask(current.benchmark.testTaskId);
          if (importedReceipt.status === 'running') break; await new Promise(resolve => setTimeout(resolve, 5)); }
        assert.equal(importedReceipt.status, 'running'); completed.add(current.benchmark.runId); active--;
        for (let i = 0; i < 100; i++) { await shared.process(); importedReceipt = await shared.readTask(current.benchmark.testTaskId);
          if (importedReceipt.status === 'completed') break; await new Promise(resolve => setTimeout(resolve, 5)); }
        assert.equal(importedReceipt.status, 'completed'); applyOperatorTestSnapshot(current, importedReceipt); settleIterationEvidenceRound(current);
        const importedGate = evaluateAcceptGate(current, importedReceipt.result);
        assert.equal(importedGate.decision.benchmark.comparisonUsable, true);
        assert.equal(importedGate.passed, false, 'zero-Agent source admission never masks the original 20% regression');
        assert.equal(current.benchmark.result.environment.liveHardware, false); assert.equal(current.benchmark.result.environment.publishable, false);
        assert.equal(current.benchmark.candidate.sourceRunId, null);
        assert.equal(importedReceipt.payload.runPy, codeA); assert.equal(importedReceipt.payload.oracleRunPy, baselineCode);
        assert.equal(current.benchmark.sourceIdentity.sourceReceipt.projectId, project.id);
        for (const [label, mutate] of [
          ['missing host identity', value => { delete value.benchmark.sourceIdentity; }],
          ['foreign host Project', value => { value.benchmark.sourceIdentity.sourceReceipt.projectId = 'foreign'; }],
          ['foreign import snapshot', value => { value.benchmark.sourceOrigin.snapshotDigest = contentDigest('foreign'); }],
          ['foreign imported head', value => { value.benchmark.sourceOrigin.importedHead = 'a'.repeat(40); }],
          ['forged generated identity', value => { value.benchmark.candidate.sourceRunId = 'invented-Agent'; }],
          ['worker-only source authority', value => { value.benchmark.result.sourceIdentity = value.benchmark.sourceIdentity; delete value.benchmark.sourceIdentity; }],
        ]) {
          const altered = structuredClone(current); mutate(altered);
          assert.equal(evaluateAcceptGate(altered, altered.benchmark.result).decision.benchmark.comparisonUsable, false, label);
        }
        assert.equal(current.agent.runId, null); assert.deepEqual(current.runHistory, []); assert.equal(current.iterationStats.round, 0);
        assert.equal(current.iterationStats.roundBudget, undefined); assert.equal(current.missionBudgetStartedAt, originalImportClock);
        assert.equal((await shared.readTasks()).length, queueBefore + 1); assert.equal(peak, 1);
        assert.equal(JSON.stringify(sourceMission), originalSource, 'old Mission, clock and cancelled failure are retained');
        const measuredCandidate = current.candidateEvaluations[0];
        for (const key of ['id', 'sourceRunId', 'sourceOrigin', 'digestKind', 'patchDigest', 'workspaceSource', 'files'])
          assert.deepEqual(measuredCandidate[key], admittedCandidate[key], 'feedback preserves admitted source field ' + key);
        assert.equal(measuredCandidate.classification, 'reference');
        assert.equal(measuredCandidate.acceptGate.passed, false);
        assert.deepEqual(measuredCandidate.acceptGate.failedRules, ['performance.target']);
        outcomes.push('real imported Project Git source: public exact selector, own oracle/baseline/clock, immutable closure and dirty/missing/extra/symlink refusal, idempotent recheck, null-Agent journal/CAS/shared queue and original evidence Gate; no inherited verdict or fabricated generation');
      }
    } finally { await shared.dispose(); }
  }
  const previousRound = state.iterationStats.roundBudget.roundId;
  ensureRoundBudgetStarted(state, { completedRoundId: previousRound });
  state.appliedCandidateId = 'B'; state.candidateEvaluations = [candidate('B')];
  state.agent = { ...state.agent, runId: 'generation-B', status: 'completed', resourceRelease: { confirmed: true } }; state.benchmark = { status: 'idle' }; state.decisionReview = { status: 'idle' };
  state.workflowRecovery = {}; state.stage = 'validation'; state.patchApplied = true;
  await writeFile(path.join(workspace, 'run.py'), baselineCode + '# pending B\n');
  state = await persistState(state);
  state = (await submit()).state;
  state = await persistState(state);
  assert.deepEqual(await query().getBestCandidate(mission.id), original, 'untested B cannot replace A source');
  await finish(9);
  automaticAdoption(state);
  assert.equal(state.currentBest.candidateId, 'A');
  await writeFile(path.join(workspace, 'run.py'), '# user edits after B\n'); state.baseline.oracleRunPy = '# later baseline\n';
  state.benchmark = { status: 'idle' }; state = await persistState(state); state = await loadState();
  assert.deepEqual(await query().getBestCandidate(mission.id), original, 'worse B, changed baseline/workspace and restart retain A bytes');
  outcomes.push('worse/untested B and later mutable edits never replace original A; restart preserves binding');
  const server = await readFile('client-runtime/local-server.mjs', 'utf8');
  assert.match(server, /createBenchmarkCommands\(\{[^;\n]*freezeCandidateSource/);
  const observer = server.slice(server.indexOf('const verifySourceReuse ='), server.indexOf('const commandRegistry ='));
  assert.match(observer, /workspaceDirForMission\(mission.id, mission.repository, mission.projectRoot\)/);
  assert.match(observer, /readOnly: true/); assert.doesNotMatch(observer, /ensureMissionWorkspace/);
  assert.match(server, /runAutomaticAdoptionWithSource/);
  assert.match(server, /createRepositoryAdoptionService\(\{[^;\n]*runAutomaticAdoption: runAutomaticAdoptionWithSource/);
  if (process.env.BEST_CANDIDATE_EXPORT_FIXTURE_OUT) await writeFile(process.env.BEST_CANDIDATE_EXPORT_FIXTURE_OUT, JSON.stringify(original));
  console.log(JSON.stringify({ check: 'automatic-best-candidate', elapsedMs: Math.round(performance.now() - started), outcomes, freezeCalls,
    modelCalls: 0, hardwareRuns: 0, queueTasks: (await queue.readTasks()).length }));
} finally {
  await queue.dispose();
  const temp = await realpath(os.tmpdir());
  if (path.dirname(root) !== temp || !path.basename(root).startsWith('automatic-best-')) throw new Error('Unsafe cleanup');
  await rm(root, { recursive: true, force: true });
}
