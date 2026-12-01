import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { createMissionProjectState } from '../client-runtime/mission-project-state.mjs';
import { freezeSemanticSnapshot, semanticSourceDigest, semanticTestSpecDigest } from '../client-runtime/semantic-snapshot.mjs';
import { createReferencePreparationService } from '../client-runtime/application/reference-preparation-service.mjs';
import { createReferencePreparationCommands } from '../client-runtime/application/reference-preparation-command.mjs';
import { assertReferencePreparationAdmission, buildReferencePreparationSource, buildConfirmedPreparedReference,
  hasConfirmedPreparedReference, validateReferencePreparationResult, REFERENCE_PREPARATION_SCHEMA,
  REFERENCE_PREPARATION_BUDGET_MS } from '../client-runtime/reference-preparation.mjs';
import { requireTrustedBaselineSource } from '../client-runtime/baseline-resolver.mjs';

const ROOT = path.resolve('reference-preparation-memory-fixture');
const ID = 'MIS_REFERENCE_PREPARATION', AT = '2026-10-26T08:00:00.000Z';
const domain = createMissionProjectState({ rootDir: ROOT, workspaceDir: path.join(ROOT, 'workspace'),
  workspaceDirForMission: id => path.join(ROOT, id, 'workspace'), missionSourceDirFor: id => path.join(ROOT, id, 'sources') });
const runPy = ['def get_inputs():', '    return {"x": [1.0]}', '', 'def get_test_cases():', '    return [{"name":"minimal", "inputs":get_inputs()}]', '',
  'def get_benchmark_inputs(profile="primary"):', '    return get_inputs()', '', 'def run(inputs):', '    return inputs["x"]', '',
  'def reference(inputs):', '    return inputs["x"]', ''].join('\n');
const missionFor = state => state.missions.find(item => item.id === ID);
const project = state => domain.projectActiveMission(domain.normalizeMissionState(state));
const make = () => {
  const state = domain.normalizeMissionState({ missions: [], projects: [], activeMissionId: null, activeProjectId: null, stateVersion: 1, commandJournalSeq: 0 });
  domain.createMission(state, { title: 'Arbitrary explicit identity semantics', goal: 'Preserve the stated identity transform and optimize latency.',
    repository: path.join(ROOT, 'repository'), hardware: ['CPU'], implementation: { language: 'pytorch-python' },
    executionMode: 'generate-only', missionPaused: true, missionBudgetMs: 3_600_000,
    sourcePolicy: { mode: 'existing-source-project', referencePreparation: 'agent-semantic-v1', webResearchEnabled: false },
    sourceFiles: [{ path: 'run.py', role: 'entrypoint' }],
    semanticDraft: { operator: 'custom_identity', inputs: [{ name: 'x', dtype: 'float32', shape: ['N'], layout: 'contiguous' }],
      outputs: [{ name: 'y', dtype: 'float32', shape: ['N'], layout: 'contiguous' }], math: { formula: 'y=x' },
      invariants: ['Never change the input.'], edgeCases: { behavior: 'Return an empty output for an empty input.' } },
    testMatrix: { environments: ['CPU'], stages: ['Correctness', 'Full Benchmark'], testSpec: {
      schemaVersion: 'operator-studio.test-spec/v1', generation: { deterministic: true, seed: 7 },
      correctness: { requestedCases: 24, requiredCategories: ['minimal', 'boundary'], atol: 1e-5, rtol: 1e-5 },
      benchmark: { requiredProfiles: ['primary', 'small'], primaryProfile: 'primary', warmup: 10, repeats: 100 } } } }, { missionId: ID });
  project(state);
  const mission = missionFor(state);
  mission.semanticSnapshot = structuredClone(freezeSemanticSnapshot(mission.semanticSnapshot, { now: AT }));
  state.semanticSnapshot = structuredClone(mission.semanticSnapshot);
  return JSON.parse(JSON.stringify(state));
};
const prepareBody = (state, requestId = 'request_1') => ({ requestId, expectedSemanticDigest: state.semanticSnapshot.digest,
  expectedSnapshotVersion: state.semanticSnapshot.version, expectedTestSpecDigest: semanticTestSpecDigest(state.testMatrix.testSpec) });
const bind = state => {
  const mission = missionFor(state), request = prepareBody(state);
  const binding = { schemaVersion: REFERENCE_PREPARATION_SCHEMA, missionId: ID, projectId: mission.projectId,
    requestId: request.requestId, runId: 'reference_fixture_1', workspace: path.join(ROOT, ID, 'artifacts', 'reference-preparation', 'reference_fixture_1'),
    commandId: 'cmd_1_prepare-semantic-reference', effectId: 'effect_fixture_1',
    expectedSemanticDigest: request.expectedSemanticDigest, expectedSnapshotVersion: request.expectedSnapshotVersion,
    expectedTestSpecDigest: request.expectedTestSpecDigest, startedAt: AT, deadlineAt: new Date(Date.parse(AT) + REFERENCE_PREPARATION_BUDGET_MS).toISOString() };
  const preparation = { schemaVersion: REFERENCE_PREPARATION_SCHEMA, binding, snapshot: structuredClone(state.semanticSnapshot),
    testSpec: structuredClone(state.testMatrix.testSpec), history: [], confirmation: null };
  const source = { ...buildReferencePreparationSource(mission, binding), expandedSingleFile: true };
  state.baseline = { ...state.baseline, source, oracleRunPy: null, materializer: { status: 'completed', runtimeKind: 'codex-cli',
    missionId: ID, runId: binding.runId, materializationDir: binding.workspace, source: structuredClone(source), preparation,
    resourceRelease: { confirmed: true, status: 'confirmed' }, result: { runPy, source: structuredClone(source),
      report: { testSpec: structuredClone(state.testMatrix.testSpec), unsupported: [], assumptions: ['Explicit semantic interpretation.'] } } } };
  mission.baseline = structuredClone(state.baseline);
  return state;
};
const confirmBody = state => ({ expectedRunId: state.baseline.materializer.runId, expectedRunPyDigest: semanticSourceDigest(runPy),
  expectedSemanticDigest: state.semanticSnapshot.digest, expectedSnapshotVersion: state.semanticSnapshot.version });
const preserved = (before, after) => {
  for (const field of ['missionPaused', 'missionBudgetStartedAt', 'missionBudgetMs', 'iterationStats', 'agent', 'researchAgent',
    'benchmark', 'testMatrix', 'candidateEvaluations', 'currentBest', 'runHistory', 'workflowRecovery', 'patchApplied'])
    assert.deepEqual(after[field], before[field], `Reference preparation preserves ${field}`);
};

test('ordinary real initialized paused draft admits explicit preparation without changing clocks or source bytes', () => {
  const state = make(), before = structuredClone(state), body = prepareBody(state);
  const admitted = assertReferencePreparationAdmission(state, missionFor(state), body);
  assert.deepEqual(admitted.snapshot, state.semanticSnapshot);
  assert.deepEqual(admitted.testSpec, state.testMatrix.testSpec);
  assert.deepEqual(state, before);
  for (const [mutate, code] of [
    [value => { missionFor(value).sourcePolicy.referencePreparation = undefined; }, 'REFERENCE_PREPARATION_UNAVAILABLE'],
    [value => { missionFor(value).upstream = { reference: { repository: 'upstream', commit: 'fixed', path: 'ref.py' } }; }, 'REFERENCE_PREPARATION_UNAVAILABLE'],
    [value => { missionFor(value).sourceFiles.push({ path: 'oracle.py', role: 'oracle' }); }, 'REFERENCE_PREPARATION_UNAVAILABLE'],
    [value => { value.missionBudgetStartedAt = AT; }, 'REFERENCE_PREPARATION_DRAFT_INVALID'],
    [value => { value.baseline.oracleRunPy = runPy; missionFor(value).baseline = structuredClone(value.baseline); }, 'REFERENCE_PREPARATION_BASELINE_EXISTS'],
  ]) {
    const changed = structuredClone(state); mutate(changed);
    assert.throws(() => assertReferencePreparationAdmission(changed, missionFor(changed), body), error => error.code === code);
  }
  assert.throws(() => assertReferencePreparationAdmission(state, missionFor(state), { ...body, expectedTestSpecDigest: semanticSourceDigest('different') }),
    error => error.code === 'REFERENCE_PREPARATION_STALE');
  assert.throws(() => assertReferencePreparationAdmission(state, missionFor(state), { ...body, replacementTestSpec: {} }),
    error => error.code === 'REFERENCE_PREPARATION_INPUT_INVALID');
});

test('reference result validates actual report and the original frozen semantics, never a fallback report', () => {
  const state = bind(make()), mission = missionFor(state), materializer = state.baseline.materializer;
  const result = () => ({ state, mission, materializer, runPy, report: materializer.result.report });
  assert.deepEqual(validateReferencePreparationResult(result()).validation, { ok: true, missing: [], banned: [] });
  for (const patch of [
    { report: { unsupported: [], assumptions: [] } },
    { report: { ...materializer.result.report, testSpec: { ...state.testMatrix.testSpec, generation: { deterministic: true, seed: 8 } } } },
    { report: { ...materializer.result.report, unsupported: ['Not implemented.'] } },
    { report: { ...materializer.result.report, assumptions: [42] } },
    { runPy: runPy.replace('def reference(', 'def changed(') },
    { runPy: `${runPy}\n# ${'文'.repeat(70_000)}` },
  ]) assert.throws(() => validateReferencePreparationResult({ ...result(), ...patch }), error => error.code === 'REFERENCE_PREPARATION_RESULT_INVALID');
  const changed = structuredClone(state);
  changed.testMatrix.testSpec.generation.seed = 8;
  assert.throws(() => validateReferencePreparationResult({ ...result(), state: changed, mission: missionFor(changed) }),
    error => error.code === 'REFERENCE_PREPARATION_CONTRACT_MISMATCH');
});

test('confirmation creates v2 with only independent reference digests, retains v1 and grants no measurement', () => {
  const state = bind(make()), before = structuredClone(state), body = confirmBody(state);
  assert.equal(hasConfirmedPreparedReference(missionFor(state), state.baseline.source), false);
  const confirmed = buildConfirmedPreparedReference(state, missionFor(state), body, { now: AT });
  assert.deepEqual(state, before, 'The pure builder must preserve its original state object.');
  preserved(before, confirmed.state);
  assert.equal(confirmed.snapshot.version, 2);
  assert.equal(confirmed.snapshot.snapshotId, before.semanticSnapshot.snapshotId);
  assert.deepEqual(confirmed.snapshot.semanticContract, before.semanticSnapshot.semanticContract);
  assert.deepEqual(confirmed.snapshot.testSpec, before.semanticSnapshot.testSpec);
  assert.equal(confirmed.snapshot.correctnessContract.oracleDigest, semanticSourceDigest(runPy));
  assert.equal(confirmed.snapshot.benchmarkContract.baselineDigest, semanticSourceDigest(runPy));
  assert.deepEqual(confirmed.baseline.materializer.preparation.snapshot, before.semanticSnapshot);
  assert.equal(confirmed.confirmation.confirmed, true);
  assert.equal(confirmed.baseline.status, 'missing'); assert.equal(confirmed.baseline.evidence, null);
  assert.equal(confirmed.baseline.resolution.attemptedAuthority, false);
  assert.equal(confirmed.baseline.resolution.skippedAuthority, true);
  assert.equal(confirmed.baseline.source.authority, 'agent-semantic');
  assert.equal(hasConfirmedPreparedReference(missionFor(confirmed.state), confirmed.baseline.source), true);
  assert.doesNotThrow(() => requireTrustedBaselineSource({ baselineSource: confirmed.baseline.source }, missionFor(confirmed.state)));
  for (const mutate of [
    value => { value.baseline.oracleRunPy += '\n# changed'; },
    value => { value.baseline.materializer.result.runPy += '\n# changed'; },
    value => { value.baseline.materializer.preparation.confirmation.runId = 'reference_other'; },
    value => { value.semanticSnapshot.correctnessContract.oracleDigest = semanticSourceDigest('changed'); },
    value => { value.upstream = { baselineSource: { repository: 'upstream', commit: 'fixed', path: 'ref.py' } }; },
  ]) {
    const changed = structuredClone(missionFor(confirmed.state)); mutate(changed);
    assert.equal(hasConfirmedPreparedReference(changed, changed.baseline.source), false);
    assert.throws(() => requireTrustedBaselineSource({ baselineSource: changed.baseline.source }, changed),
      error => error.code === 'BASELINE_MANDATED_SOURCE_NO_SUBSTITUTE');
  }
});

test('confirmation rejects drift, unknown release and unsupported artifacts without mutation', () => {
  const state = bind(make());
  for (const [mutate, code] of [
    [value => { value.baseline.materializer.resourceRelease.confirmed = false; }, 'REFERENCE_CONFIRMATION_ARTIFACT_INVALID'],
    [value => { value.baseline.materializer.result.report.unsupported.push('Unsupported branch.'); }, 'REFERENCE_CONFIRMATION_ARTIFACT_INVALID'],
    [value => { value.baseline.materializer.result.report.testSpec.generation.seed = 9; }, 'REFERENCE_CONFIRMATION_ARTIFACT_INVALID'],
  ]) {
    const changed = structuredClone(state); mutate(changed); missionFor(changed).baseline = structuredClone(changed.baseline);
    const before = structuredClone(changed);
    assert.throws(() => buildConfirmedPreparedReference(changed, missionFor(changed), confirmBody(changed), { now: AT }), error => error.code === code);
    assert.deepEqual(changed, before);
  }
  assert.throws(() => buildConfirmedPreparedReference(state, missionFor(state), { ...confirmBody(state), expectedRunPyDigest: semanticSourceDigest('different') }),
    error => error.code === 'REFERENCE_CONFIRMATION_STALE');
});

test('command freezes intent before effects, uses isolated Materializer and retains failed attempt history', async () => {
  const state = make(), before = structuredClone(state), order = [], starts = [];
  let idSequence = 1;
  const command = createReferencePreparationCommands({ agentRuntime: { startBaselineMaterialization: async args => {
    order.push('provider'); starts.push(args); args.state.baseline.materializer = { status: 'running', missionId: args.mission.id,
      runId: args.requestedRunId, source: args.source, materializationDir: args.workspace, resourceRelease: { confirmed: false } };
  } }, artifactDirForMission: missionId => path.join(ROOT, missionId, 'artifacts'), mkdir: async () => { order.push('mkdir'); },
  path, newId: () => `fixture_${++idSequence}`, now: () => AT })['prepare-semantic-reference'];
  const context = value => ({ state: value, body: prepareBody(value, 'request_2'), commandId: 'cmd_2_prepare-semantic-reference', effectId: 'effect_2',
    recordIntent: async () => { order.push('intent'); }, runEffect: async operation => { order.push('effect'); return operation(); } });
  const prepared = await command.prepare(context(state));
  assert.deepEqual(order, ['intent', 'effect', 'mkdir', 'effect', 'provider']);
  assert.equal(starts[0].requestedRunId, 'reference_fixture_2');
  assert.equal(starts[0].preparationBinding.performanceBaselinePolicy, 'open-source-first-v2');
  assert.equal(starts[0].source.performanceBaselinePolicy, 'open-source-first-v2');
  assert.equal(starts[0].source.performanceBaselineSelection.semanticDigest, before.semanticSnapshot.digest);
  assert.notEqual(starts[0].workspace, path.join(ROOT, ID, 'workspace'));
  assert.deepEqual(starts[0].source.semanticSpec.snapshot, before.semanticSnapshot);
  assert.deepEqual(starts[0].source.semanticSpec.testSpec, before.testMatrix.testSpec);
  assert.deepEqual(state, before, 'Provider receives a clone of state.');
  command.validateApply({ state, payload: prepared.payload, commandId: 'cmd_2_prepare-semantic-reference', effectId: 'effect_2' });
  command.apply(state, prepared.payload);
  preserved(before, state);
  assert.equal(state.baseline.resolution.attemptedAuthority, false);
  project(state);
  assert.equal(command.isApplied(state, prepared.payload), true);
  const failed = structuredClone(state);
  failed.baseline.materializer.status = 'failed'; failed.baseline.materializer.resourceRelease = { confirmed: true };
  failed.baseline.materializer.error = { code: 'FIXTURE_FAILURE', message: 'CPU fixture failure.' };
  project(failed);
  const next = await command.prepare({ ...context(failed), body: prepareBody(failed, 'request_3'), commandId: 'cmd_3_prepare-semantic-reference', effectId: 'effect_3' });
  assert.equal(next.payload.materializer.preparation.history.length, 1);
  assert.equal(next.payload.materializer.preparation.history[0].runId, prepared.result.runId);
  assert.equal(next.payload.materializer.preparation.history[0].error.code, 'FIXTURE_FAILURE');
  command.apply(failed, next.payload); project(failed);
  const repeatedService = createReferencePreparationService({ loadState: async () => failed,
    persistState: async () => { throw new Error('A prior request repeat cannot persist.'); },
    executeCommand: async () => { throw new Error('A prior request repeat cannot create a new attempt.'); }, journal: {}, registry: {} });
  const repeated = await repeatedService.prepare(ID, prepareBody(failed, 'request_2'));
  assert.equal(repeated.status, 'skipped_idempotent');
  assert.equal(repeated.result.runId, prepared.result.runId);
});

test('application confirmation preserves shared loaded object and repeated confirmation is idempotent', async () => {
  let current = bind(make()), persisted = 0;
  const original = current, before = structuredClone(current), body = confirmBody(current);
  const service = createReferencePreparationService({ loadState: async () => current,
    persistState: async next => { persisted++; current = project(next); current.stateVersion++; return current; },
    executeCommand: async () => { throw new Error('Confirm must not start a command or Provider.'); }, journal: {}, registry: {}, now: () => AT });
  const result = await service.confirm(ID, body);
  assert.deepEqual(original, before);
  assert.equal(result.status, 'applied'); assert.equal(persisted, 1);
  preserved(before, current);
  const repeated = await service.confirm(ID, body);
  assert.equal(repeated.status, 'skipped_idempotent'); assert.equal(persisted, 1);
  const preparedAgain = await service.prepare(ID, prepareBody(before));
  assert.equal(preparedAgain.status, 'skipped_idempotent'); assert.equal(persisted, 1);
});
