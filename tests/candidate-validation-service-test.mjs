import assert from 'node:assert/strict';
import path from 'node:path';
import { createCandidateValidationService, readDiagnosticComparisonSource } from '../client-runtime/application/candidate-validation-service.mjs';
import { contentDigest } from '../client-runtime/execution-package-contract.mjs';
import { projectImportSourceDigest } from '../client-runtime/best-candidate-export.mjs';
import { createBenchmarkCommands } from '../client-runtime/application/benchmark-command.mjs';
import { createCandidateValidationRoutes } from '../client-runtime/server/candidate-validation-routes.mjs';
import { createMissionProjectState } from '../client-runtime/mission-project-state.mjs';
import { fixedOperatorProfiles } from '../client-runtime/fixed-operator-profiles.mjs';
import { freezeSemanticSnapshot, semanticSourceDigest, semanticTestSpecDigest } from '../client-runtime/semantic-snapshot.mjs';
import { buildReferencePreparationSource, buildConfirmedPreparedReference, hasConfirmedPreparedReference,
  REFERENCE_PREPARATION_SCHEMA, REFERENCE_PREPARATION_BUDGET_MS } from '../client-runtime/reference-preparation.mjs';

const matrix = { environments: ['C500'], stages: ['correctness'] };
let state = { stateVersion: 7, stage: 'candidate', patchApplied: false, appliedCandidateId: null, testMatrix: matrix, agent: { currentAction: { type: 'candidate.plan' } }, decisionReview: { status: 'idle' } };
const calls = [];
const workflow = createCandidateValidationService({
  loadState: async () => structuredClone(state),
  persistState: async (next) => next,
  executeCommand: async ({ type }) => { calls.push(type); return { status: 'applied', state: structuredClone(state), result: type === 'apply-patch' ? { workspace: { path: 'mission' }, policyChecks: [] } : type === 'start-benchmark' ? { runId: 'run-1', taskId: 'task-1' } : { recovery: { checkpointId: 'cp-1' } } }; },
  journal: {}, registry: {}, guardSupportedRuntimeAction: async () => {}, guardWorkflowTransition: () => {},
});

assert.equal((await workflow.applyPatch({ candidate: 'candidate-1' })).status, 'applied');
await assert.rejects(() => workflow.applyPatch({}), (error) => error.code === 'CANDIDATE_MISMATCH');
state = { ...state, stage: 'validation', patchApplied: true, appliedCandidateId: 'candidate-1', agent: { currentAction: { type: 'test.plan' } } };
assert.equal((await workflow.startBenchmark({})).result.status, 'applied');
assert.equal((await workflow.rollbackStage()).status, 'applied');
assert.deepEqual(calls, ['apply-patch', 'start-benchmark', 'rollback-stage']);

state = { ...state, patchApplied: false };
assert.equal((await workflow.startBenchmark({})).payload.code, 'PATCH_REQUIRED_BEFORE_CANDIDATE_BENCHMARK');
state = { ...state, patchApplied: true, testMatrix: { environments: [], stages: [] } };
assert.equal((await workflow.startBenchmark({})).payload.code, 'TEST_MATRIX_INVALID');
state = { ...state, testMatrix: matrix, appliedCandidateId: null };
assert.equal((await workflow.startBenchmark({})).payload.code, 'TEST_CANDIDATE_MISSING');
state = { ...state, decisionReview: { status: 'awaiting_review' } };
await assert.rejects(() => workflow.rollbackStage(), (error) => error.code === 'DECISION_REVIEW_PENDING');

const responses = [];
const routes = createCandidateValidationRoutes({
  json: (_response, status, body) => responses.push({ status, body }),
  readJson: async () => ({}),
  workflow: { startBenchmark: async () => ({ result: { status: 'applied', state: {}, result: { runId: 'run-2', taskId: 'task-2' } } }) },
});
assert.equal(await routes({ request: { method: 'POST' }, response: {}, url: { pathname: '/api/actions/start-benchmark' } }), true);
assert.deepEqual(responses[0], { status: 202, body: { state: {}, runId: 'run-2', taskId: 'task-2' } });
const pending = { missionId: 'm-pending', candidateId: 'c-frozen', status: 'awaiting_backend', manifestDigest: 'digest' };
const frozenBundle = { schemaVersion: 'operator-studio.pending-candidate-bundle/v1', files: [{ path: 'run.py', content: 'frozen bytes' }] };
const exportCalls = [];
const exportService = createCandidateValidationService({
  loadState: async () => ({ activeMissionId: 'another-mission', iterationStats: {}, missions: [{ id: 'm-pending', iterationStats: { pendingValidation: pending } }] }),
  persistState: async () => { throw new Error('snapshot must not persist'); },
  executeCommand: async () => { throw new Error('snapshot must not execute'); },
  journal: {}, registry: {}, guardSupportedRuntimeAction: () => { throw new Error('snapshot must not probe'); }, guardWorkflowTransition: () => {},
  readPendingCandidate: async (identity) => { exportCalls.push(identity); return frozenBundle; },
});
assert.deepEqual(await exportService.getPendingCandidate('m-pending'), { pendingValidation: pending, bundle: frozenBundle });
await assert.rejects(() => exportService.getPendingCandidate('absent'), { code: 'MISSION_NOT_FOUND' });
assert.equal(exportCalls.length, 1);
const exportRoutes = createCandidateValidationRoutes({ json: (_response, status, body) => responses.push({ status, body }), readJson: async () => { throw new Error('GET must not parse body'); }, workflow: exportService });
assert.equal(await exportRoutes({ request: { method: 'GET' }, response: {}, url: { pathname: '/api/missions/m-pending/pending-candidate' } }), true);
assert.deepEqual(responses.at(-1), { status: 200, body: { pendingValidation: pending, bundle: frozenBundle } });
console.log('[candidate-validation-service] patch, benchmark, rollback, validation, and route contracts passed');

// Real application readers validate injected immutable blob receipts, not HTTP code.
const comparisonFile = (path, text) => ({ path, digest: contentDigest(text), size: Buffer.byteLength(text), encoding: 'base64', content: Buffer.from(text).toString('base64') });
const comparisonFiles = [comparisonFile('oracle.py', 'independent oracle'), comparisonFile('run.py', 'original implementation')];
const comparisonProject = { id: 'seed-project', repository: '/registered/seed', sourceImport: { mode: 'working-tree-snapshot', importedHead: 'a'.repeat(40), snapshotDigest: 'sha256:' + 'b'.repeat(64) } };
const comparisonMission = { id: 'target', sourceFiles: [{ path: 'run.py', role: 'implementation' }, { path: 'oracle.py', role: 'oracle' }] };
const comparisonState = { activeMissionId: 'target', missions: [comparisonMission], projects: [comparisonProject] };
const selector = { sourceProjectId: comparisonProject.id, importedHead: comparisonProject.sourceImport.importedHead,
  snapshotDigest: comparisonProject.sourceImport.snapshotDigest, sourceDigest: projectImportSourceDigest({ entrypoint: 'run.py', files: comparisonFiles }) };
let comparisonReads = 0;
const readComparison = async ({ project, paths }) => { comparisonReads++; assert.deepEqual(project, comparisonProject); assert.deepEqual(paths, ['oracle.py', 'run.py']);
  return { projectId: project.id, repository: project.repository, sourceImport: project.sourceImport, files: comparisonFiles }; };
const comparisonInput = { state: comparisonState, selector, oracleRunPy: 'independent oracle' };
const observedComparison = await readDiagnosticComparisonSource(comparisonInput, readComparison);
assert.equal(observedComparison.runPy, 'original implementation');
assert.equal(observedComparison.sourceDigest, contentDigest('original implementation'));
assert.deepEqual(observedComparison.origin, selector);
for (const changed of [{ ...selector, runPy: 'caller injection' }, { ...selector, importedHead: 'c'.repeat(40) },
  { ...selector, sourceProjectId: 'unregistered' }, { ...selector, sourceDigest: 'sha256:' + 'd'.repeat(64) }])
  await assert.rejects(readDiagnosticComparisonSource({ ...comparisonInput, selector: changed }, readComparison), { code: 'DIAGNOSTIC_COMPARISON_INVALID' });
await assert.rejects(readDiagnosticComparisonSource({ ...comparisonInput, oracleRunPy: 'different oracle' }, readComparison), { code: 'DIAGNOSTIC_COMPARISON_INVALID' });
await assert.rejects(readDiagnosticComparisonSource(comparisonInput, async input => ({ ...await readComparison(input), files: comparisonFiles.map(file => file.path === 'run.py' ? { ...file, content: Buffer.from('tampered bytes').toString('base64') } : file) })), { code: 'DIAGNOSTIC_COMPARISON_INVALID' });
const multiFileState = structuredClone(comparisonState); multiFileState.missions[0].sourceFiles.push({ path: 'helper.py', role: 'implementation' });
await assert.rejects(readDiagnosticComparisonSource({ ...comparisonInput, state: multiFileState }, readComparison), { code: 'DIAGNOSTIC_COMPARISON_INVALID' });

const benchState = { activeMissionId: 'target', missions: [{ id: 'target', hardware: ['C500'] }], testMatrix: { environments: ['C500'], correctnessCases: 24, warmup: 50, repeats: 200, testSpec: { benchmark: { primaryProfile: 'primary' } } },
  appliedCandidateId: 'c', candidateEvaluations: [{ id: 'c', patchDigest: contentDigest('frozen candidate') }], baseline: { oracleRunPy: 'independent oracle' },
  iterationStats: {}, missionBudgetStartedAt: '2026-10-23T00:00:00.000Z', missionBudgetMs: 1200000 };
let frozenIntent, submittedRequest;
const benchmarkOptions = { addAuditEvent() {}, appendRuntimeEvent() {}, baselineMatchesMatrix: () => true, hashKey: contentDigest,
  isFixedOperatorMission: () => false, localC500Config: { kind: 'local-metax-c500', enabled: true },
  readMissionRunPy: async () => ({ content: 'frozen candidate', source: 'workspace' }),
  readDiagnosticComparison: async input => { assert.equal(input.oracleRunPy, 'independent oracle'); assert.deepEqual(input.selector, selector); return observedComparison; },
  operatorTestQueue: { submit: async request => { submittedRequest = structuredClone(request); return { taskId: 'queue', submittedAt: '2026-10-23T00:00:01.000Z' }; } },
  now: () => new Date('2026-10-23T00:00:01.000Z') };
const benchmarkCommand = createBenchmarkCommands(benchmarkOptions)['start-benchmark'];
const benchmarkBody = { purpose: 'candidate', candidate: 'c', diagnosticComparison: selector };
const invokeBenchmark = (command, body = benchmarkBody) => command.prepare({ state: structuredClone(benchState), body,
  intent: { runId: 'run' }, recordIntent: async input => { frozenIntent = structuredClone(input); }, runEffect: operation => operation() });
const benchmarkResult = await invokeBenchmark(benchmarkCommand);
assert.equal(submittedRequest.runPy, 'frozen candidate'); assert.equal(submittedRequest.oracleRunPy, 'independent oracle');
assert.deepEqual(submittedRequest.matrix, benchState.testMatrix); assert.deepEqual(submittedRequest.diagnosticsPlan.tools, []);
assert.deepEqual(submittedRequest.diagnosticsPlan.reproducibility, { enabled: true, mode: 'candidate-interleaved/v1', order: 'ABBA-BAAB', budgetMs: 45000, comparisonSource: observedComparison });
assert.deepEqual(frozenIntent.request, submittedRequest, 'journal binds exact comparison bytes before queue effect');
assert.notEqual(benchmarkCommand.keyFor(benchState, benchmarkBody), benchmarkCommand.keyFor(benchState, { purpose: 'candidate', candidate: 'c' }));
const originalReader = benchmarkOptions.readDiagnosticComparison;
const replay = createBenchmarkCommands({ ...benchmarkOptions, readDiagnosticComparison: () => assert.fail('replay must not reread source') })['start-benchmark'];
await replay.prepare({ state: structuredClone(benchState), body: benchmarkBody, intent: frozenIntent, runEffect: operation => operation() });
await assert.rejects(invokeBenchmark(createBenchmarkCommands({ ...benchmarkOptions, localC500Config: { kind: 'local-metax-c500', enabled: true, mock: true } })['start-benchmark']), { code: 'DIAGNOSTIC_COMPARISON_UNAVAILABLE' });
await assert.rejects(invokeBenchmark(createBenchmarkCommands({ ...benchmarkOptions, readDiagnosticComparison: null })['start-benchmark']), { code: 'DIAGNOSTIC_COMPARISON_UNAVAILABLE' });
await assert.rejects(invokeBenchmark(createBenchmarkCommands({ ...benchmarkOptions, prepareExecutionPackage: async ({ request }) => ({ ...request, diagnosticsPlan: { ...request.diagnosticsPlan, reproducibility: { enabled: false } } }) })['start-benchmark']), { code: 'DIAGNOSTIC_COMPARISON_CHANGED' });
await assert.rejects(invokeBenchmark(benchmarkCommand, { ...benchmarkBody, pendingManifestDigest: 'frozen' }), { code: 'DIAGNOSTIC_COMPARISON_INVALID' });
console.log('[candidate-validation-service] immutable diagnostic selector, independent Oracle, exact journal replay, unchanged matrix and preparation-drift rejection passed');

// Build the host's complete preparation/confirmation receipts through the real
// domain constructors; a shallow confirmation flag must not qualify this entry.
const pausedRoot = path.resolve('paused-baseline-validation-fixture');
const pausedId = 'MIS_PAUSED_BASELINE', pausedAt = '2026-10-28T00:00:00.000Z';
const pausedDomain = createMissionProjectState({ rootDir: pausedRoot, workspaceDir: path.join(pausedRoot, 'workspace'),
  workspaceDirForMission: id => path.join(pausedRoot, id, 'workspace'), missionSourceDirFor: id => path.join(pausedRoot, id, 'sources') });
const pausedDraft = pausedDomain.normalizeMissionState({ missions: [], projects: [], activeMissionId: null,
  activeProjectId: null, stateVersion: 1, commandJournalSeq: 0 });
pausedDomain.createMission(pausedDraft, { title: 'Explicit identity', goal: 'Optimize identity latency without changing semantics.',
  repository: path.join(pausedRoot, 'repository'), hardware: ['CPU'], implementation: { language: 'pytorch-python' },
  executionMode: 'iterate', missionPaused: true, missionBudgetMs: 3600000,
  sourcePolicy: { mode: 'existing-source-project', referencePreparation: 'agent-semantic-v1', webResearchEnabled: false },
  sourceFiles: [{ path: 'run.py', role: 'entrypoint' }],
  semanticDraft: { operator: 'custom_identity', inputs: [{ name: 'x', dtype: 'float32', shape: ['N'], layout: 'contiguous' }],
    outputs: [{ name: 'y', dtype: 'float32', shape: ['N'], layout: 'contiguous' }], math: { formula: 'y=x' },
    invariants: ['Preserve input.'] },
  testMatrix: { environments: ['CPU'], stages: ['Correctness', 'Full Benchmark'], correctnessCases: 24,
    warmup: 50, repeats: 200, settleTolerance: 0.02, maxSettlements: 8, testSpec: {
      schemaVersion: 'operator-studio.test-spec/v1', generation: { deterministic: true, seed: 7 },
      correctness: { requestedCases: 24, requiredCategories: ['minimal', 'boundary'], atol: 1e-5, rtol: 1e-5 },
      benchmark: { requiredProfiles: ['primary', 'small', 'large'], primaryProfile: 'primary', warmup: 50, repeats: 200,
        settleTolerance: 0.02, maxSettlements: 8 } } } }, { missionId: pausedId });
pausedDomain.projectActiveMission(pausedDraft);
const pausedMission = pausedDraft.missions.find(item => item.id === pausedId);
pausedMission.semanticSnapshot = structuredClone(freezeSemanticSnapshot(pausedMission.semanticSnapshot, { now: pausedAt }));
pausedDraft.semanticSnapshot = structuredClone(pausedMission.semanticSnapshot);
const pausedRunPy = ['def get_inputs():', '    return {"x": [1.0]}', 'def get_test_cases():',
  '    return [{"name": "minimal", "inputs": get_inputs()}]', 'def get_benchmark_inputs(profile="primary"):',
  '    return get_inputs()', 'def run(inputs):', '    return inputs["x"]', 'def reference(inputs):', '    return inputs["x"]', ''].join('\n');
const pausedBinding = { schemaVersion: REFERENCE_PREPARATION_SCHEMA, missionId: pausedId, projectId: pausedMission.projectId,
  requestId: 'paused_request', runId: 'reference_paused', workspace: path.join(pausedRoot, 'reference_paused'),
  commandId: 'cmd_paused', effectId: 'effect_paused', expectedSemanticDigest: pausedDraft.semanticSnapshot.digest,
  expectedSnapshotVersion: pausedDraft.semanticSnapshot.version, expectedTestSpecDigest: semanticTestSpecDigest(pausedDraft.testMatrix.testSpec),
  startedAt: pausedAt, deadlineAt: new Date(Date.parse(pausedAt) + REFERENCE_PREPARATION_BUDGET_MS).toISOString() };
const pausedSource = { ...buildReferencePreparationSource(pausedMission, pausedBinding), expandedSingleFile: true };
pausedDraft.baseline = { ...pausedDraft.baseline, source: pausedSource, oracleRunPy: null,
  materializer: { status: 'completed', missionId: pausedId, runId: pausedBinding.runId, source: structuredClone(pausedSource),
    materializationDir: pausedBinding.workspace, resourceRelease: { confirmed: true, status: 'confirmed' },
    preparation: { schemaVersion: REFERENCE_PREPARATION_SCHEMA, binding: pausedBinding,
      snapshot: structuredClone(pausedDraft.semanticSnapshot), testSpec: structuredClone(pausedDraft.testMatrix.testSpec), history: [], confirmation: null },
    result: { runPy: pausedRunPy, source: structuredClone(pausedSource),
      report: { testSpec: structuredClone(pausedDraft.testMatrix.testSpec), unsupported: [], assumptions: [] } } } };
pausedMission.baseline = structuredClone(pausedDraft.baseline);
const confirmedPaused = buildConfirmedPreparedReference(pausedDraft, pausedMission, {
  expectedRunId: pausedBinding.runId, expectedRunPyDigest: semanticSourceDigest(pausedRunPy),
  expectedSemanticDigest: pausedBinding.expectedSemanticDigest, expectedSnapshotVersion: pausedBinding.expectedSnapshotVersion }, { now: pausedAt }).state;
assert.equal(hasConfirmedPreparedReference(confirmedPaused.missions.find(item => item.id === pausedId), confirmedPaused.baseline.source), true);
let pausedState = structuredClone(confirmedPaused);
const pausedCalls = [];
const pausedService = createCandidateValidationService({ loadState: async () => pausedState, persistState: async value => value,
  executeCommand: async ({ type, body, state: input }) => { pausedCalls.push({ type, body: structuredClone(body), state: structuredClone(input) }); return { status: 'applied' }; },
  journal: {}, registry: {}, guardSupportedRuntimeAction: () => assert.fail('baseline must not start an Agent'),
  guardMutation: value => { if (value.missionPaused) throw Object.assign(new Error('paused'), { code: 'MISSION_PAUSED' }); },
  guardWorkflowTransition: (value, options) => { assert.equal(value.stage, 'diagnosis'); assert.equal(options.label, 'Baseline 提交'); } });
const pausedBefore = structuredClone(pausedState);
assert.equal((await pausedService.startBenchmark({ purpose: 'baseline' })).result.status, 'applied');
assert.deepEqual(pausedCalls, [{ type: 'start-benchmark', body: { purpose: 'baseline' }, state: pausedBefore }]);
assert.deepEqual(pausedState, pausedBefore, 'Baseline admission preserves pause, all clocks, source, frozen matrix and complete Mission state.');
for (const override of [{ matrix: { environments: ['other'] } }, { timeoutMs: 600000 }, { runPy: 'caller code' },
  { oracleRunPy: 'caller oracle' }, { candidate: 'other' }, { testPurpose: 'baseline' }]) {
  await assert.rejects(pausedService.startBenchmark({ purpose: 'baseline', ...override }), { code: 'PAUSED_BASELINE_REQUEST_INVALID' });
}
for (const [mutate, code] of [
  [value => { value.missions[0].baseline.materializer.preparation.confirmation = null; }, 'PAUSED_BASELINE_UNAVAILABLE'],
  [value => { value.baseline.source.commit = 'changed'; }, 'PAUSED_BASELINE_UNAVAILABLE'],
  [value => { value.baseline.oracleRunPy += '\n# changed'; }, 'PAUSED_BASELINE_UNAVAILABLE'],
  [value => { value.testMatrix.testSpec.generation.seed++; }, 'MISSION_DRAFT_TEST_SPEC_INVALID'],
  [value => { value.missionBudgetStartedAt = pausedAt; }, 'MISSION_DRAFT_START_INVALID'],
  [value => { value.agent.runId = 'already-started'; }, 'MISSION_DRAFT_START_INVALID'],
  [value => { value.missions[0].executionMode = 'generate-only'; }, 'PAUSED_BASELINE_UNAVAILABLE'],
  [value => { value.missions[0].operatorProfile = structuredClone(fixedOperatorProfiles[0]); }, 'PAUSED_BASELINE_UNAVAILABLE'],
  [value => { value.missions[0].status = 'complete'; }, 'MISSION_DRAFT_START_INVALID'],
  [value => { value.baseline.materializer.resourceRelease.confirmed = false; }, 'MISSION_RESOURCE_RELEASE_PENDING'],
]) {
  pausedState = structuredClone(confirmedPaused); mutate(pausedState);
  await assert.rejects(pausedService.startBenchmark({ purpose: 'baseline' }), { code });
}
pausedState = structuredClone(confirmedPaused);
await assert.rejects(pausedService.startBenchmark({ purpose: 'candidate' }), { code: 'MISSION_PAUSED' });
await assert.rejects(pausedService.startBenchmark({ testPurpose: 'baseline' }), { code: 'MISSION_PAUSED' });
assert.equal(pausedCalls.length, 1, 'Rejected draft requests never enter the command journal or queue.');
console.log('[candidate-validation-service] confirmed paused baseline admission preserves original clocks/source/matrix and rejects overrides, drift, missing confirmation, started drafts and candidate requests');
