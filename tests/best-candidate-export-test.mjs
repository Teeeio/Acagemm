import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { performance } from 'node:perf_hooks';
import { createPendingCandidateStore } from '../client-runtime/pending-candidate-store.mjs';
import { assertPendingCandidateBundle } from '../client-runtime/pending-candidate-bundle-contract.mjs';
import { createBestCandidateExport, assertBestCandidateExport, createFrozenCandidateSourceReference,
  assertReusableSourceReference, referenceReuseOrigin } from '../client-runtime/best-candidate-export.mjs';
import { settlePendingFeedback, assertPendingFeedbackContract } from '../client-runtime/pending-feedback.mjs';
import { applyOperatorTestSnapshot } from '../client-runtime/operator-test-evidence.mjs';
import { createCandidateValidationService } from '../client-runtime/application/candidate-validation-service.mjs';
import { createCandidateValidationRoutes } from '../client-runtime/server/candidate-validation-routes.mjs';
import { normalizeMissionTestMatrix } from '../client-runtime/test-spec.mjs';
import { createSemanticSnapshot, freezeSemanticSnapshot, createSemanticTaskBinding } from '../client-runtime/semantic-snapshot.mjs';
import { ensureRoundBudgetStarted } from '../client-runtime/round-budget-contract.mjs';
import { canonicalJson, contentDigest } from '../client-runtime/execution-package-contract.mjs';
import { completeCorrectness } from '../client-runtime/correctness-coverage.mjs';
import { missionShapeKeyFor } from '../client-runtime/baseline-resolver.mjs';

// Software receipts below are synthetic; this suite never starts a model,
// Runtime server, test backend, or hardware operator.
const started = performance.now();
const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'best-export-')));
const workspace = path.join(root, 'workspace');
const artifacts = path.join(root, 'artifacts');
const stateFile = path.join(root, 'state.json');
const baselineCode = 'def get_inputs(): return 1\ndef run(inputs): return inputs\ndef reference(inputs): return inputs\ndef get_test_cases(): return []\ndef get_benchmark_inputs(): return []\n';
const candidateA = baselineCode + '# accepted original A\n';
const unexpected = () => { throw new Error('a query must not execute or mutate'); };
let state;
const source = { authority: 'upstream', kind: 'pytorch_reference', repository: 'synthetic-reference',
  commit: 'synthetic-base', path: 'reference.py', expandedSingleFile: true };
const matrix = normalizeMissionTestMatrix({ environments: ['CPU'], stages: ['correctness', 'benchmark'],
  correctnessCases: 4, warmup: 3, repeats: 10, seed: 0 });
const mission = { id: 'synthetic-export', title: 'identity', operator: 'identity', goal: 'reduce latency',
  repository: workspace, projectRoot: root, executionMode: 'generate-only', hardware: ['CPU'],
  metric: 'latency_p50', implementation: { id: 'pytorch-python' }, testMatrix: matrix,
  sourcePolicy: { sourceFiles: [{ path: 'run.py', role: 'entrypoint' }, { path: 'helper.py', role: 'dependency' }] } };
mission.semanticSnapshot = freezeSemanticSnapshot(createSemanticSnapshot({ mission, semanticDraft: {
  operator: 'identity', inputs: [{ name: 'x', dtype: 'float32', shape: [1] }],
  outputs: [{ name: 'y', dtype: 'float32', shape: [1] }], math: { formula: 'y=x' },
} }));
const candidate = id => ({ id, sourceRunId: 'generation-' + id, patchDigest: contentDigest('patch-' + id), files: 'run.py' });
const diffFor = id => ({ workspace, dirty: true, diff: 'patch-' + id, digest: contentDigest('patch-' + id),
  changedFiles: ['run.py'], untrackedFiles: [] });
const store = createPendingCandidateStore({ artifactDirForMission: () => artifacts });
const measure = value => ({ environment: 'CPU', value, unit: 'us', metric: 'latency_p50',
  correctness: completeCorrectness(4) });
const initialize = () => {
  state = { stateVersion: 1, activeMissionId: mission.id, missions: [structuredClone(mission)],
    stage: 'validation', testMatrix: structuredClone(matrix), patchApplied: true, appliedCandidateId: 'A',
    missionPaused: true, iterationStats: { round: 0 }, currentBest: { candidateId: null, status: 'empty' },
    agent: { runId: 'generation-A', status: 'completed', runtimeKind: 'claude-code', resourceRelease: { confirmed: true }, messages: [] },
    baseline: { required: true, kind: 'pytorch_reference', status: 'complete', source, oracleRunPy: baselineCode,
      sourcePolicy: { requireAuthority: true, requireSingleFileExpansion: true },
      evidence: { kind: 'pytorch_reference', status: 'complete', environment: 'CPU', value: 10, unit: 'us',
        metric: 'latency_p50', shapeKey: missionShapeKeyFor(mission, matrix), source,
        runId: 'baseline-run', testTaskId: 'baseline-task', measurements: [measure(10)] } },
    benchmark: { status: 'idle' }, decisionReview: { status: 'idle' },
    candidateEvaluations: [candidate('A')], runtimeEvents: [], auditEvents: [], failureRecords: [], runHistory: [] };
  ensureRoundBudgetStarted(state);
};
const freeze = async id => {
  state.iterationStats.pendingValidation = await store.freeze({ state, mission, candidate: candidate(id), workspace, diff: diffFor(id) });
  return state.iterationStats.pendingValidation;
};
const receipt = (id, value) => {
  const pending = state.iterationStats.pendingValidation;
  const runId = 'test-' + id, taskId = 'task-' + id;
  const binding = createSemanticTaskBinding(mission.semanticSnapshot, { testSpec: matrix.testSpec,
    oracleDigest: pending.baselineDigest, baselineDigest: pending.baselineDigest });
  state.appliedCandidateId = id;
  state.agent = { ...state.agent, runId: 'generation-' + id, status: 'completed' };
  state.iterationStats.pendingTest = { manifestDigest: pending.manifestDigest, status: 'candidate_submitted',
    baseline: { runId: 'baseline-run', taskId: 'baseline-task' }, candidate: { runId, taskId } };
  state.benchmark = { status: 'running', purpose: 'candidate', runId, testTaskId: taskId,
    pendingManifestDigest: pending.manifestDigest, candidate: { id, digest: pending.patchDigest, sourceRunId: pending.sourceRunId },
    matrix: structuredClone(matrix), semanticBinding: binding, comparisonBaseline: { runId: 'baseline-run', kind: 'pytorch_reference', source },
    source: { mock: false, liveHardware: false }, logs: [] };
  return { taskId, status: 'completed', progress: 100, completedAt: new Date().toISOString(),
    resourceRelease: { confirmed: true }, payload: { requestId: runId, missionId: mission.id, purpose: 'candidate',
      candidate: structuredClone(state.benchmark.candidate), semanticBinding: binding },
    result: { environment: { executionMode: 'cpu', liveHardware: false, requested: ['CPU'] },
      benchmark: [measure(value)], tracer: { format: 'operator-trace/v1', status: 'completed', events: [] },
      profiler: { format: 'operator-profile/v1', status: 'completed', metrics: {} } } };
};
const settle = async (id, value) => {
  const snapshot = receipt(id, value);
  applyOperatorTestSnapshot(state, snapshot);
  const pending = state.iterationStats.pendingValidation;
  assertPendingFeedbackContract(state, await store.read(pending));
  const binding = await store.verifyWorkspace(pending, { workspace, diff: diffFor(id) });
  settlePendingFeedback(state, snapshot, binding);
  return snapshot;
};
const service = () => createCandidateValidationService({ loadState: async () => structuredClone(state),
  persistState: unexpected, executeCommand: unexpected, journal: {}, registry: {},
  guardSupportedRuntimeAction: unexpected, guardWorkflowTransition: unexpected, readPendingCandidate: store.read });

try {
  await mkdir(workspace);
  await writeFile(path.join(workspace, 'run.py'), candidateA);
  await writeFile(path.join(workspace, 'helper.py'), '# synthetic dependency\n');
  initialize();
  const a = await freeze('A');
  const acceptedTask = await settle('A', 8);
  assert.equal(state.currentBest.candidateId, 'A');
  assert.equal(state.currentBest.verified, false, 'CPU software evidence does not authorize publication');
  assert.equal(state.currentBest.frozenCandidate.reference.manifestDigest, a.manifestDigest);
  const exportedA = await service().getBestCandidate(mission.id);
  assert.equal(Buffer.from(exportedA.bundle.files.find(f => f.path === 'run.py').content, 'base64').toString(), candidateA);
  assert.equal(exportedA.identity.baselineRunId, 'baseline-run');
  assert.equal(exportedA.replay.baselineFile, 'baseline/oracle.py');
  assertBestCandidateExport(exportedA);
  console.log('PASS actual frozen feedback/Gate retention binds A source, independent baseline and nonpublication evidence');

  // A cancelled-before-dispatch receipt grants source access, never a verdict.
  const cancelledTask = { ...structuredClone(acceptedTask), taskId: 'cancelled-source-task', status: 'cancelled',
    submittedAt: new Date(Date.now() - 1000).toISOString(), completedAt: new Date().toISOString(),
    startedAt: null, remoteTaskId: null, result: null, resourceRelease: { confirmed: true } };
  const frozenSource = createFrozenCandidateSourceReference({ reference: a, bundle: exportedA.bundle, task: cancelledTask });
  assertReusableSourceReference(frozenSource);
  assert.equal(frozenSource.currentVerdict, null);
  assert.equal(frozenSource.sourceReceipt.status, 'cancelled');
  assert.equal(frozenSource.sourceReceipt.requestDigest, contentDigest(canonicalJson(cancelledTask.payload)));
  assert.equal(frozenSource.acceptance, undefined);
  const frozenOrigin = referenceReuseOrigin(frozenSource);
  assert.equal(frozenOrigin.from, 'frozen-candidate');
  assert.equal(frozenOrigin.sourceRunId, a.sourceRunId);
  assert.equal(frozenOrigin.sourceReceiptDigest, contentDigest(canonicalJson(frozenSource.sourceReceipt)));
  assert.equal(frozenOrigin.evidenceDigest, undefined);
  assert.equal(frozenOrigin.historicalDecisionDigest, undefined);
  for (const [label, mutate] of [
    ['unknown outcome', value => { value.status = 'unknown'; }],
    ['active task', value => { value.status = 'running'; }],
    ['unreleased', value => { value.resourceRelease.confirmed = false; }],
    ['dispatch claim', value => { value.dispatchClaim = { ownerId: 'still-owned' }; }],
    ['cancel claim', value => { value.cancelClaim = { ownerId: 'still-owned' }; }],
    ['foreign Mission', value => { value.payload.missionId = 'foreign'; }],
    ['foreign purpose', value => { value.payload.purpose = 'baseline'; }],
    ['foreign candidate', value => { value.payload.candidate.id = 'foreign'; }],
    ['foreign patch', value => { value.payload.candidate.digest = contentDigest('foreign'); }],
    ['foreign source run', value => { value.payload.candidate.sourceRunId = 'foreign'; }],
    ['missing completion', value => { delete value.completedAt; }],
    ['reversed times', value => { value.completedAt = new Date(Date.parse(value.submittedAt) - 1).toISOString(); }],
  ]) {
    const invalid = structuredClone(cancelledTask); mutate(invalid);
    assert.throws(() => createFrozenCandidateSourceReference({ reference: a, bundle: exportedA.bundle, task: invalid }),
      error => error.code === 'REFERENCE_REUSE_SOURCE_INVALID', label);
  }
  for (const mutate of [
    value => { delete value.sourceReceipt; },
    value => { value.sourceReceipt.sourceRunId = 'foreign'; },
    value => { value.sourceReceipt.requestDigest = 'unbound'; },
    value => { value.currentVerdict = { passed: true }; },
    value => { value.sourceReceipt.result = acceptedTask.result; },
    value => { value.identity.manifestDigest = contentDigest('foreign manifest'); },
  ]) {
    const invalid = structuredClone(frozenSource); mutate(invalid);
    assert.throws(() => assertReusableSourceReference(invalid), error => error.code === 'REFERENCE_REUSE_SOURCE_INVALID');
  }
  console.log('PASS released cancelled frozen source carries exact receipt and no imported measurement/verdict; unknown, active and tampered identities reject');

  const originalBest = structuredClone(state.currentBest);
  state.iterationStats.pendingValidation = null;
  state.iterationStats.pendingFeedback = null;
  ensureRoundBudgetStarted(state, { completedRoundId: a.roundId });
  state.agent.runId = 'generation-B';
  state.candidateEvaluations = [candidate('B')];
  await writeFile(path.join(workspace, 'run.py'), baselineCode + '# pending B\n');
  const b = await freeze('B');
  assert.notEqual(b.manifestDigest, a.manifestDigest);
  assert.deepEqual((await service().getBestCandidate(mission.id)), exportedA, 'untested B cannot replace exported A');
  await settle('B', 12);
  assert.deepEqual(state.currentBest, originalBest, 'worse B cannot replace A or its source reference');
  await writeFile(path.join(workspace, 'run.py'), '# unrelated current user edit\n');
  await writeFile(path.join(workspace, 'helper.py'), '# unrelated dependency edit\n');
  state.baseline.oracleRunPy = '# later baseline is not export authority\n';
  state.benchmark = { status: 'idle' };
  await writeFile(stateFile, JSON.stringify(state));
  state = JSON.parse(await readFile(stateFile, 'utf8'));
  assert.deepEqual((await service().getBestCandidate(mission.id)), exportedA, 'restart/workspace/later baseline cannot alter A bytes or receipt');
  console.log('PASS untested/worse B, subsequent workspace edits, baseline edits and serialized restart still export byte-exact A');

  const responses = [];
  const route = createCandidateValidationRoutes({ json: (_, status, body) => responses.push({ status, body }), readJson: unexpected, workflow: service() });
  assert.equal(await route({ request: { method: 'GET' }, response: {}, url: new URL('http://localhost/api/missions/' + mission.id + '/best-candidate') }), true);
  assert.equal(responses[0].status, 200);
  assert.deepEqual(responses[0].body, exportedA);
  state.missions[0].currentBest = structuredClone(state.currentBest);
  state.activeMissionId = 'another-mission';
  assert.deepEqual(await service().getBestCandidate(mission.id), exportedA, 'inactive Mission query reads its committed best');
  state.activeMissionId = mission.id;
  console.log('PASS production GET and inactive Mission query use read-only trusted frozen storage');

  for (const change of [
    document => { document.bundle.files[0].content = Buffer.from('tampered').toString('base64'); },
    document => { document.bundle.files[0].path = '../escape.py'; },
    document => { document.identity.testRunId = 'foreign-test'; },
    document => { document.acceptance.benchmark.matrix.correctnessCases = 1; },
    document => { document.acceptance.evidenceDecision.publication.status = 'allowed'; },
    document => { document.replay.baselineFile = 'sources/run.py'; },
    document => { document.bundle.baseline.content = Buffer.from('wrong baseline').toString('base64'); },
  ]) {
    const corrupted = structuredClone(exportedA);
    change(corrupted);
    assert.throws(() => assertBestCandidateExport(corrupted));
  }
  const wrongEvidence = structuredClone(exportedA);
  wrongEvidence.acceptance.benchmark.comparisonBaseline.runId = 'foreign-base';
  wrongEvidence.evidenceDigest = contentDigest(canonicalJson({ identity: wrongEvidence.identity, acceptance: wrongEvidence.acceptance }));
  assert.throws(() => assertBestCandidateExport(wrongEvidence), error => error.code === 'BEST_CANDIDATE_EVIDENCE_MISMATCH');
  console.log('PASS tampered source/path/baseline/test/decision/replay and even rehashed foreign baseline identity are rejected');

  const validState = structuredClone(state);
  state.currentBest = { candidateId: null };
  await assert.rejects(() => service().getBestCandidate(mission.id), error => error.code === 'BEST_CANDIDATE_NOT_FOUND');
  state.currentBest = { candidateId: 'legacy-best' };
  await assert.rejects(() => service().getBestCandidate(mission.id), error => error.code === 'BEST_CANDIDATE_SOURCE_UNAVAILABLE');
  state = structuredClone(validState);
  state.missions[0].sourcePolicy.sourceFiles.push({ path: 'foreign.py', role: 'dependency' });
  await assert.rejects(() => service().getBestCandidate(mission.id), error => error.code === 'BEST_CANDIDATE_CONTRACT_CHANGED');
  console.log('PASS missing/legacy best and changed source contract never fall back to pending B');
  if (process.env.BEST_CANDIDATE_EXPORT_FIXTURE_OUT) {
    await writeFile(process.env.BEST_CANDIDATE_EXPORT_FIXTURE_OUT, JSON.stringify(exportedA));
    console.log('fixture export written to explicit test destination');
  }
  console.log(JSON.stringify({ elapsedMs: Math.round(performance.now() - started), modelCalls: 0, hardwareRuns: 0 }));
} finally {
  const tempRoot = await realpath(os.tmpdir());
  if (path.dirname(root) !== tempRoot || !path.basename(root).startsWith('best-export-')) throw new Error('Unsafe fixture cleanup refused.');
  await rm(root, { recursive: true, force: true });
}
