import { buildBaselineEvidence } from '../client-runtime/accept-gate.mjs';
import assert from 'node:assert/strict';
import { createRoundArtifactGuard } from '../client-runtime/application/round-artifact-guard.mjs';

const guard = createRoundArtifactGuard({ isStrictZeroSourceMission: (mission) => mission.strict === true });
assert.equal(guard.assertReady({ mission: {}, state: {} }), true);
assert.equal(guard.assertReady({ mission: { strict: true }, state: { baseline: { materializer: { result: { runPy: 'run.py' } } } } }), true);
assert.throws(() => guard.assertReady({ mission: { strict: true }, state: {} }), (error) => error.code === 'ITERATION_BASELINE_ARTIFACT_MISSING' && error.status === 409);
console.log('[round-artifact-guard] strict artifact contract passed');

const { readFile } = await import('node:fs/promises');
const { performance } = await import('node:perf_hooks');
const { applyOperatorTestSnapshot } = await import('../client-runtime/operator-test-evidence.mjs');
const { canonicalJson } = await import('../client-runtime/execution-package-contract.mjs');
const fixtures = JSON.parse(await readFile(new URL('./fixtures/initial-baseline-records.json', import.meta.url), 'utf8'));
for (const archived of fixtures) {
  const original = structuredClone(archived), f = original;
  const originalView = { ...f.state, benchmark: { ...f.task.payload,
    status: 'complete', runId: f.task.payload.requestId, testTaskId: f.task.taskId,
    remoteTaskId: f.task.remoteTaskId, completedAt: f.task.completedAt,
    executionPackage: f.task.result.executionPackage }, currentBest: {}, appliedCandidateId: null, candidateEvaluations: [] };
  assert.equal(Object.hasOwn(archived.task.result.measurementBinding, 'benchmarkEntrypoints'), false);
  assert.equal(buildBaselineEvidence(originalView, archived.task.result).comparisonUsable, false,
    'historical missing entrance facts cannot authorize current first generation');
  // Explicit current CPU-derived entrance receipt. Archived fixture bytes and
  // its recorded timing values remain untouched; this is not historical metadata.
  f.task.result.measurementBinding.benchmarkEntrypoints = { candidate: 'run', reference: 'run', sharedInputs: true };
  f.state.baseline.evidence = buildBaselineEvidence({ ...f.state, benchmark: { ...f.task.payload,
    status: 'complete', runId: f.task.payload.requestId, testTaskId: f.task.taskId,
    remoteTaskId: f.task.remoteTaskId, completedAt: f.task.completedAt,
    executionPackage: f.task.result.executionPackage }, currentBest: {}, appliedCandidateId: null, candidateEvaluations: [] }, f.task.result);
  assert.equal(f.state.baseline.evidence.comparisonUsable, true);

  const fixture = structuredClone(original), { state, task, source } = fixture;
  const mission = state.missions.find(m => m.id === state.activeMissionId);
  const binding = { environmentId: source.manifest.environment.id, target: source.manifest.target, adapter: source.manifest.adapter };
  const clock = Date.parse(fixture.observedAt); let reads = 0, inspections = 0;
  const ports = { isStrictZeroSourceMission: () => false, initialGenerationBinding: binding, nowMs: () => clock,
    readBaselineTask: async id => { reads++; assert.equal(id, task.taskId); return task; },
    inspectPackageSource: async digest => { inspections++; assert.equal(digest, task.payload.packageDigest); return source; } };
  const actual = createRoundArtifactGuard(ports);
  assert.equal(actual.canStartInitialGeneration(state), true);
  const before = canonicalJson(state), start = performance.now();
  assert.equal(await actual.assertCpuGenerationReady({ state, mission }), true);
  console.log('[initial-baseline] current CPU-derived source/timing replay', state.activeMissionId, 'cpuMs=' + (performance.now() - start).toFixed(3));
  assert.equal(canonicalJson(state), before); assert.equal(reads, 1); assert.equal(inspections, 1);
  const historicalClock = Date.parse(task.deadlineAt) + 1;
  assert.ok(historicalClock < Date.parse(state.iterationStats.roundBudget.deadlineAt));
  await createRoundArtifactGuard({ ...ports, nowMs: () => historicalClock }).assertCpuGenerationReady({ state, mission });
  assert.equal(canonicalJson(state), before, 'expired historical task clock is not renewed; it authorizes context only');
  // Re-run public baseline projection for this explicitly current CPU-derived receipt.
  const replay = structuredClone(state); replay.baseline.status = 'running'; delete replay.baseline.evidence;
  replay.benchmark = { ...task.payload, status: 'running', runId: task.payload.requestId, testTaskId: task.taskId,
    matrix: task.payload.matrix, executionPackage: task.result.executionPackage };
  applyOperatorTestSnapshot(replay, task);
  assert.equal(replay.baseline.status, 'complete'); assert.deepEqual(replay.baseline.evidence, state.baseline.evidence);
  assert.equal(actual.canStartInitialGeneration(replay), true);
  await actual.assertCpuGenerationReady({ state: replay, mission: replay.missions[0] });
  for (const [name, mutate] of [
    ['owner', f => { f.task.payload.missionId = 'other'; }],
    ['run', f => { f.task.payload.requestId = 'other'; }],
    ['workspace', f => { f.task.payload.workspaceId = 'other'; }],
    ['purpose', f => { f.task.payload.purpose = 'candidate'; }],
    ['pending', f => { f.task.status = 'running'; }],
    ['release', f => { f.task.resourceRelease.confirmed = false; }],
    ['unknown-release', f => { delete f.task.resourceRelease; }],
    ['oracle', f => { f.state.baseline.oracleRunPy += '\n#changed'; }],
    ['spec', f => { f.state.testMatrix.testSpec.benchmark.repeats++; }],
    ['manifest-source', f => { f.source.manifest.layers.find(l => l.role === 'acceptance').files[0].digest = 'sha256:' + 'f'.repeat(64); }],
    ['manifest-env', f => { f.source.manifest.environment.digest = 'sha256:' + 'f'.repeat(64); }],
    ['result-env', f => { f.task.result.executionPackage.environmentDigest = 'sha256:' + 'f'.repeat(64); }],
    ['result-target', f => { f.task.result.environment.target.platform = 'different'; }],
    ['simulation', f => { f.task.result.environment.simulated = true; }],
    ['test-double', f => { f.task.result.environment.targetProbe.testDouble = true; }],
    ['correctness', f => { f.task.result.benchmark[0].correctness.passed = false; f.state.baseline.evidence.measurements[0].correctness.passed = false; }],
    ['missing-profile', f => { f.task.result.benchmark.pop(); f.state.baseline.evidence.measurements.pop(); }],
    ['measurement', f => { f.state.baseline.evidence.measurements[0].value++; }],
    ['backend-task', f => { f.task.remoteTaskId = 'other'; }],
  ]) {
    const f = structuredClone(original); mutate(f);
    const g = createRoundArtifactGuard({ ...ports, readBaselineTask: async () => f.task, inspectPackageSource: async () => f.source });
    await assert.rejects(g.assertCpuGenerationReady({ state: f.state, mission: f.state.missions[0] }), undefined, name);
  }
  for (const [name, mutate] of [
    ['paused', s => { s.missionPaused = true; }], ['stopped', s => { s.iterationStats.loopStatus = 'stopped'; }],
    ['completed', s => { s.iterationStats.loopStatus = 'completed'; }], ['existing-run', s => { s.agent.runId = 'already-started'; }],
    ['candidate', s => { s.candidateEvaluations.push({ id: 'candidate' }); }], ['patch', s => { s.patchApplied = true; }],
    ['pending-validation', s => { s.iterationStats.pendingValidation = {}; }], ['pending-test', s => { s.iterationStats.pendingTest = {}; }],
    ['research', s => { s.researchAgent = { runId: 'r', status: 'running' }; }],
    ['release-barrier', s => { s.workflowRecovery.resourceRelease = { confirmed: false }; }],
  ]) { const invalid = structuredClone(state); mutate(invalid); assert.equal(actual.canStartInitialGeneration(invalid), false, name); }
  for (const now of [Date.parse(state.iterationStats.roundBudget.deadlineAt), Date.parse(state.missionBudgetStartedAt) + state.missionBudgetMs]) {
    const g = createRoundArtifactGuard({ ...ports, nowMs: () => now });
    await assert.rejects(g.assertCpuGenerationReady({ state: structuredClone(state), mission }), { code: 'INITIAL_GENERATION_LOOP_GUARD', reason: 'round_budget' });
  }
  const lateState = structuredClone(state); let lateClock = clock;
  const late = createRoundArtifactGuard({ ...ports, nowMs: () => lateClock, inspectPackageSource: async () => {
    lateClock = Date.parse(state.iterationStats.roundBudget.deadlineAt); return source;
  } });
  await assert.rejects(late.assertCpuGenerationReady({ state: lateState, mission }), { code: 'INITIAL_GENERATION_LOOP_GUARD', reason: 'round_budget' });
  const driftState = structuredClone(state);
  const drifting = createRoundArtifactGuard({ ...ports, inspectPackageSource: async () => { driftState.baseline.oracleRunPy += '\n'; return source; } });
  await assert.rejects(drifting.assertCpuGenerationReady({ state: driftState, mission }), { code: 'INITIAL_GENERATION_BASELINE_MISMATCH' });
  const legacyEnvelope = structuredClone(task);
  delete legacyEnvelope.environment;
  delete legacyEnvelope.result.environment.oracleDigest;
  legacyEnvelope.result.oracleDigest = task.result.oracleDigest.replace(/^sha256:/u, '');
  await createRoundArtifactGuard({ ...ports, readBaselineTask: async () => legacyEnvelope }).assertCpuGenerationReady({ state, mission });
  assert.equal(createRoundArtifactGuard({ isStrictZeroSourceMission: () => false }).canStartInitialGeneration(state), false);
}
console.log('[round-artifact-guard] current CPU baseline projection, historical identities, original budgets and fail-closed CPU admission passed');
