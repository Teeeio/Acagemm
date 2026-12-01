import assert from 'node:assert/strict';
import test from 'node:test';
import path from 'node:path';
import { createMissionProjectState } from '../client-runtime/mission-project-state.mjs';
import { createMissionRuntimeScope } from '../client-runtime/mission-runtime-scope.mjs';
import { freezeSemanticSnapshot, semanticSourceDigest, semanticTestSpecDigest } from '../client-runtime/semantic-snapshot.mjs';
import { buildReferencePreparationSource, hasConfirmedPreparedReference, REFERENCE_PREPARATION_SCHEMA,
  REFERENCE_PREPARATION_BUDGET_MS } from '../client-runtime/reference-preparation.mjs';
import { createReferencePreparationService } from '../client-runtime/application/reference-preparation-service.mjs';
import { createReferencePreparationCommands } from '../client-runtime/application/reference-preparation-command.mjs';
import { createRunService } from '../client-runtime/application/run-service.mjs';
import { createRuntimeStatePipelineService } from '../client-runtime/application/runtime-state-pipeline-service.mjs';
import { createRuntimeStateService } from '../client-runtime/application/runtime-state-service.mjs';

// Real domain, owner scopes, reference admission and Run service. All effect
// ports are CPU-only in-memory fixtures; no Runtime, model or hardware is started.
const ROOT = path.resolve('reference-continuation-memory-fixture');
const AT = '2026-10-28T08:00:00.000Z', ID = 'MIS_AUTO_REFERENCE';
const domain = createMissionProjectState({ rootDir: ROOT, workspaceDir: path.join(ROOT, 'workspace'),
  workspaceDirForMission: id => path.join(ROOT, id, 'workspace'), missionSourceDirFor: id => path.join(ROOT, id, 'sources') });
const runPy = ['def get_inputs():', '    return {"x": [1.0]}', '',
  'def get_test_cases():', '    return [{"name":"minimal", "inputs":get_inputs()}]', '',
  'def get_benchmark_inputs(profile="primary"):', '    return get_inputs()', '',
  'def run(inputs):', '    return inputs["x"]', '', 'def reference(inputs):', '    return inputs["x"]', ''].join('\n');
const make = (continueOnReady = true) => {
  const state = domain.normalizeMissionState({ missions: [], projects: [], activeMissionId: null, activeProjectId: null,
    stateVersion: 1, commandJournalSeq: 0 });
  domain.createMission(state, { title: 'Identity fixture', goal: 'Preserve identity semantics and optimize latency.',
    repository: path.join(ROOT, 'repository'), hardware: ['CPU'], implementation: { language: 'pytorch-python' },
    executionMode: 'generate-only', missionPaused: true, missionBudgetMs: 3_600_000,
    sourcePolicy: { mode: 'existing-source-project', referencePreparation: 'agent-semantic-v1', webResearchEnabled: false },
    sourceFiles: [{ path: 'run.py', role: 'entrypoint' }],
    semanticDraft: { operator: 'custom_identity', inputs: [{ name: 'x', dtype: 'float32', shape: ['N'], layout: 'contiguous' }],
      outputs: [{ name: 'y', dtype: 'float32', shape: ['N'], layout: 'contiguous' }], math: { formula: 'y=x' },
      invariants: ['Never change the input.'] },
    testMatrix: { environments: ['CPU'], stages: ['Correctness', 'Full Benchmark'], testSpec: {
      schemaVersion: 'operator-studio.test-spec/v1', generation: { deterministic: true, seed: 7 },
      correctness: { requestedCases: 24, requiredCategories: ['minimal', 'boundary'], atol: 1e-5, rtol: 1e-5 },
      benchmark: { requiredProfiles: ['primary', 'small', 'large'], primaryProfile: 'primary', warmup: 10, repeats: 100,
        settleTolerance: 0.02, maxSettlements: 8 } } } }, { missionId: ID });
  domain.projectActiveMission(state);
  const mission = state.missions.find(item => item.id === ID);
  mission.semanticSnapshot = freezeSemanticSnapshot(mission.semanticSnapshot, { now: AT });
  state.semanticSnapshot = structuredClone(mission.semanticSnapshot);
  const binding = { schemaVersion: REFERENCE_PREPARATION_SCHEMA, missionId: ID, projectId: mission.projectId,
    requestId: 'reference_request', runId: 'reference_original', commandId: 'cmd_1_prepare-semantic-reference', effectId: 'effect_original',
    workspace: path.join(ROOT, ID, 'reference_original'), expectedSemanticDigest: state.semanticSnapshot.digest,
    expectedSnapshotVersion: state.semanticSnapshot.version, expectedTestSpecDigest: semanticTestSpecDigest(state.testMatrix.testSpec),
    startedAt: AT, deadlineAt: new Date(Date.parse(AT) + REFERENCE_PREPARATION_BUDGET_MS).toISOString(),
    ...(continueOnReady ? { continueOnReady: true } : {}) };
  const source = { ...buildReferencePreparationSource(mission, binding), expandedSingleFile: true };
  state.baseline = { ...state.baseline, source, oracleRunPy: null, materializer: { status: 'completed', runtimeKind: 'fixture',
    missionId: ID, runId: binding.runId, materializationDir: binding.workspace, source: structuredClone(source),
    resourceRelease: { confirmed: true, status: 'confirmed' }, result: { runPy, source: structuredClone(source),
      report: { testSpec: structuredClone(state.testMatrix.testSpec), unsupported: [], assumptions: ['Identity transform.'] } },
    preparation: { schemaVersion: REFERENCE_PREPARATION_SCHEMA, binding, snapshot: structuredClone(state.semanticSnapshot),
      testSpec: structuredClone(state.testMatrix.testSpec), history: [], confirmation: null,
      ...(continueOnReady ? { continuation: { status: 'pending' } } : {}) } } };
  mission.baseline = structuredClone(state.baseline);
  return JSON.parse(JSON.stringify(state));
};
const harness = (initial = make(), { failPreflight = false, commitThenThrow = false, unknownBeforeCommit = false } = {}) => {
  let current = structuredClone(initial), commands = 0, preflights = 0;
  const entries = [], journal = { entriesAfter: async cursor => entries.filter(entry => entry.seq > cursor) };
  const persist = async next => {
    domain.projectActiveMission(next);
    current = structuredClone({ ...next, stateVersion: Number(next.stateVersion || 0) + 1 });
    return structuredClone(current);
  };
  const scope = createMissionRuntimeScope({ missionState: domain, persistState: persist });
  const runs = createRunService({ missionState: domain, loadState: async () => structuredClone(current), persistState: scope.persist,
    executeCommand: async ({ state, type, saveState }) => {
      assert.equal(type, 'runs'); commands++;
      if (unknownBeforeCommit) {
        entries.push({ seq: Number(state.commandJournalSeq || 0) + 1, missionId: state.activeMissionId,
          stateVersionBefore: state.stateVersion, status: 'preparing', effectStarted: true });
        throw Object.assign(new Error('Fixture effect has no receipt.'), { code: 'COMMAND_EFFECT_OUTCOME_UNKNOWN' });
      }
      state.agent = { ...state.agent, status: 'running', runId: 'candidate_cpu_fixture', resourceRelease: { confirmed: false } };
      state.missionBudgetStartedAt = AT;
      if (commitThenThrow) state.workflowRecovery = { ...state.workflowRecovery, commandRecovery: { status: 'blocked', reason: 'retained_fixture_effect' } };
      const saved = await saveState(state);
      if (commitThenThrow) throw Object.assign(new Error('Fixture response lost after commit.'), { code: 'COMMAND_EFFECT_OUTCOME_UNKNOWN' });
      return { status: 'applied', state: saved, result: { runId: state.agent.runId } };
    }, journal, registry: {}, agentRuntime: { describe: async () => ({ mode: 'fixture' }) },
    buildRuntimePreflight: async () => { preflights++; return failPreflight
      ? { ready: false, workspaceCheck: { ready: false, code: 'FIXTURE_PREFLIGHT_FAILED', detail: 'Fixture unavailable.' } }
      : { ready: true, workspace: ROOT }; },
    nowMs: () => Date.parse(AT), assertMissionIntent() {}, isStrictZeroSourceMission: () => false, isFixedOperatorMission: () => false });
  const service = createReferencePreparationService({ loadState: async () => structuredClone(current), persistState: scope.persist,
    executeCommand: async () => assert.fail('Continuation must not prepare a reference or invoke a model.'), journal, registry: {}, now: () => AT,
    startRun: ({ state, missionId, goal }) => runs.start(missionId, { goal, startDraft: true }, { state }),
    readCurrentState: () => scope.current() || structuredClone(current) });
  const pipeline = createRuntimeStatePipelineService({ referencePreparation: service,
    maintenance: { project: ({ state }) => ({ state, changed: false }), advance: () => assert.fail('Preparation remains paused.') },
    migrateState: () => ({ changed: false }), recordMigration() {}, projectBaselineFailure: () => false,
    runtimeProjection: { project: async ({ state }) => ({ state, changed: false }) },
    benchmarkProjection: { project: async ({ state }) => ({ state, changed: false }) }, processTests: async () => {},
    repositoryAdoption: { adopt: () => assert.fail('No adoption during reference preparation.') },
    runtimeAdvance: { canStartNewWork: () => false, advance: async ({ state }) => ({ state, changed: false }) } });
  const tick = async () => {
    const result = await scope.run({ state: current, missionId: ID }, state => pipeline.advance({ state, runtime: { mode: 'fixture' }, projected: true }));
    current = result.state;
    return result;
  };
  return { service, runs, pipeline, scope, tick, persist, entries, state: () => structuredClone(current), calls: () => ({ commands, preflights }) };
};

test('effect pass binds the original ready reference and starts once; reads and project never start', async () => {
  const initial = make(), before = structuredClone(initial), h = harness(initial);
  await h.pipeline.project({ state: h.state(), runtime: { mode: 'fixture' } });
  assert.deepEqual(h.calls(), { commands: 0, preflights: 0 });
  assert.deepEqual(h.state(), before);
  await h.tick();
  const after = h.state(), preparation = after.baseline.materializer.preparation;
  assert.deepEqual(h.calls(), { commands: 1, preflights: 1 });
  assert.equal(preparation.continuation.status, 'started');
  assert.equal(hasConfirmedPreparedReference(after.missions[0], after.baseline.source), true);
  assert.equal(after.baseline.oracleRunPy, runPy);
  assert.equal(after.baseline.status, 'missing'); assert.equal(after.baseline.evidence, null);
  assert.deepEqual(preparation.binding, before.baseline.materializer.preparation.binding);
  assert.deepEqual(preparation.snapshot, before.semanticSnapshot);
  assert.deepEqual(after.semanticSnapshot.semanticContract, before.semanticSnapshot.semanticContract);
  assert.deepEqual(after.testMatrix, before.testMatrix);
  assert.equal(after.semanticSnapshot.correctnessContract.oracleDigest, semanticSourceDigest(runPy));
  assert.equal(after.semanticSnapshot.version, before.semanticSnapshot.version + 1);
  assert.equal(after.iterationStats.round, 0);
  await h.tick();
  assert.equal(h.calls().commands, 1);
});

test('legacy ready files do not auto-start; explicit runs reuses and binds them without another prepare', async () => {
  const h = harness(make(false));
  await h.tick();
  assert.deepEqual(h.calls(), { commands: 0, preflights: 0 });
  const result = await h.runs.start(ID, { startDraft: true });
  assert.equal(result.result.result.runId, 'candidate_cpu_fixture');
  assert.equal(h.calls().commands, 1);
  assert.equal(h.state().baseline.materializer.runId, 'reference_original');
  assert.equal(h.state().baseline.oracleRunPy, runPy);
});

test('iterate continuation honors the device scheduling ceiling and uses existing baseline-first arming', async () => {
  const initial = make();
  initial.missions[0].executionMode = 'iterate';
  initial.missions[0].testScenario = { fixedRounds: 1 };
  const h = harness(initial);
  const held = await h.scope.run({ state: h.state(), missionId: ID }, state =>
    h.pipeline.advance({ state, runtime: { mode: 'fixture' }, projected: true, allowDeviceWork: false }));
  assert.equal(held.changed, false);
  assert.deepEqual(h.calls(), { commands: 0, preflights: 0 });
  await h.tick();
  const after = h.state();
  assert.deepEqual(h.calls(), { commands: 0, preflights: 1 });
  assert.equal(after.baseline.materializer.preparation.continuation.status, 'started');
  assert.equal(after.baseline.materializer.preparation.continuation.armed, true);
  assert.equal(after.iterationStats.baselineFirstGeneration, true);
  assert.equal(after.iterationStats.roundBudget.status, 'active');
  assert.equal(after.agent.runId, null);
  assert.equal(after.baseline.status, 'missing');
});

test('pending release defers; explicit pause and stopped owner prevent continuation', async () => {
  const initial = make();
  initial.baseline.materializer.resourceRelease = { confirmed: false, status: 'pending' };
  initial.missions[0].baseline = structuredClone(initial.baseline);
  const held = harness(initial);
  assert.equal((await held.tick()).changed, false);
  assert.deepEqual(held.calls(), { commands: 0, preflights: 0 });
  const released = held.state(); released.baseline.materializer.resourceRelease = { confirmed: true, status: 'confirmed' };
  await held.persist(released);
  await held.tick();
  assert.equal(held.calls().commands, 1);

  const paused = harness();
  const stateService = createRuntimeStateService({ loadState: async () => paused.state(), persistState: paused.persist,
    resumeMissionState: () => assert.fail('Explicit pause cannot resume.'), normalizeMissionBudgetMs: () => null });
  await stateService.patch({ missionPaused: true });
  await paused.tick();
  assert.equal(paused.state().baseline.materializer.preparation.continuation.status, 'cancelled');
  assert.equal(paused.calls().commands, 0);
  const stoppedState = make(); stoppedState.iterationStats.loopStatus = 'stopped';
  const stopped = harness(stoppedState); await stopped.tick();
  assert.equal(stopped.calls().commands, 0);
});

test('unsupported report or frozen contract drift fails once without startup; preflight failure is retained', async () => {
  for (const mutate of [
    state => { state.baseline.materializer.result.report.unsupported.push('Unsupported case.'); },
    state => { state.baseline.materializer.result.report.testSpec.generation.seed++; },
    state => { state.semanticSnapshot.digest = `sha256:${'a'.repeat(64)}`; state.missions[0].semanticSnapshot = structuredClone(state.semanticSnapshot); },
    state => { state.baseline.materializer.preparation.binding.missionId = 'MIS_OTHER'; },
  ]) {
    const initial = make(); mutate(initial); initial.missions[0].baseline = structuredClone(initial.baseline);
    const h = harness(initial); await h.tick(); await h.tick();
    assert.equal(h.state().baseline.materializer.preparation.continuation.status, 'failed');
    assert.equal(h.calls().commands, 0); assert.equal(h.calls().preflights, 0);
  }
  const h = harness(make(), { failPreflight: true });
  await h.tick(); await h.tick();
  const after = h.state();
  assert.deepEqual(h.calls(), { commands: 0, preflights: 1 });
  assert.equal(after.baseline.materializer.preparation.continuation.error.code, 'FIXTURE_PREFLIGHT_FAILED');
  assert.equal(hasConfirmedPreparedReference(after.missions[0], after.baseline.source), true, 'A bound original is retained after startup refusal.');
  assert.equal(after.missionBudgetStartedAt, null); assert.equal(after.iterationStats.roundBudget, null);
});

test('a failed response preserves the newest committed run and journal barrier, without retry', async () => {
  const h = harness(make(), { commitThenThrow: true });
  await h.tick(); await h.tick();
  const after = h.state();
  assert.equal(h.calls().commands, 1);
  assert.equal(after.agent.runId, 'candidate_cpu_fixture');
  assert.equal(after.workflowRecovery.commandRecovery.reason, 'retained_fixture_effect');
  assert.equal(after.baseline.materializer.preparation.continuation.error.code, 'COMMAND_EFFECT_OUTCOME_UNKNOWN');
  assert.equal(after.missionBudgetStartedAt, AT);
});

test('an unknown uncommitted effect keeps the exact original journal recovery version', async () => {
  const h = harness(make(), { unknownBeforeCommit: true });
  await assert.rejects(h.tick(), error => error.code === 'COMMAND_EFFECT_OUTCOME_UNKNOWN');
  const after = h.state();
  assert.equal(after.stateVersion, h.entries[0].stateVersionBefore, 'No failure save may invalidate the pending journal recovery version.');
  assert.equal(after.baseline.materializer.preparation.continuation.status, 'attempted');
  assert.equal(after.agent.runId, null);
  assert.equal(after.missionBudgetStartedAt, null);
  await h.tick();
  assert.equal(h.calls().commands, 1, 'The persisted attempted marker prevents another automatic Provider effect.');
});

test('background owner uses its own frozen snapshot and does not select or mutate another Mission', async () => {
  const initial = make(), second = structuredClone(initial.missions[0]);
  second.id = 'MIS_SELECTED_OTHER'; second.title = 'Other visible Mission';
  second.semanticSnapshot = structuredClone(freezeSemanticSnapshot({ ...second.semanticSnapshot,
    missionId: second.id, snapshotId: `${second.id}:semantic:1`, digest: null }, { now: AT }));
  second.baseline = { ...second.baseline, source: null, materializer: null, oracleRunPy: null };
  initial.missions.push(second);
  const selected = domain.createMissionRuntimeView(initial, second.id);
  const before = structuredClone(selected);
  const h = harness(selected); await h.tick();
  const after = h.state(), owner = after.missions.find(item => item.id === ID);
  assert.equal(after.activeMissionId, second.id);
  assert.deepEqual(after.semanticSnapshot, before.semanticSnapshot);
  assert.deepEqual(after.agent, before.agent);
  assert.deepEqual(after.baseline, before.baseline);
  assert.deepEqual(after.missions.find(item => item.id === second.id), before.missions.find(item => item.id === second.id));
  assert.equal(owner.agent.runId, 'candidate_cpu_fixture');
  assert.equal(owner.semanticSnapshot.version, initial.missions[0].semanticSnapshot.version + 1);
  assert.equal(owner.baseline.materializer.preparation.continuation.status, 'started');
});

test('prepare command stores opt-in in its original frozen binding and idempotent repeats cannot change it', async () => {
  const initial = make(), mission = initial.missions[0];
  initial.baseline = { ...initial.baseline, source: null, materializer: null, oracleRunPy: null };
  mission.baseline = structuredClone(initial.baseline);
  let prepared = null, effects = 0;
  const command = createReferencePreparationCommands({
    agentRuntime: { startBaselineMaterialization: async ({ state, mission, requestedRunId, workspace }) => {
      effects++; state.baseline.materializer = { missionId: mission.id, runId: requestedRunId, materializationDir: workspace, status: 'running' };
    } }, artifactDirForMission: async () => ROOT, mkdir: async () => {}, path, newId: () => 'new_reference', now: () => AT,
  })['prepare-semantic-reference'];
  const body = { requestId: 'new_request', expectedSemanticDigest: initial.semanticSnapshot.digest,
    expectedSnapshotVersion: initial.semanticSnapshot.version, expectedTestSpecDigest: semanticTestSpecDigest(initial.testMatrix.testSpec), continueOnReady: true };
  prepared = await command.prepare({ state: initial, body, intent: null, recordIntent: async () => {}, runEffect: async effect => effect(), commandId: 'cmd_new', effectId: 'effect_new' });
  const result = structuredClone(initial); command.apply(result, prepared.payload); domain.projectActiveMission(result);
  assert.equal(effects, 1);
  assert.equal(result.baseline.materializer.preparation.binding.continueOnReady, true);
  assert.deepEqual(result.baseline.materializer.preparation.continuation, { status: 'pending' });
  const service = createReferencePreparationService({ loadState: async () => result, persistState: async () => assert.fail('Repeat cannot persist.'),
    executeCommand: async () => ({ status: 'skipped_idempotent' }), journal: {}, registry: {} });
  await assert.rejects(service.prepare(ID, { ...body, continueOnReady: false }), error => error.code === 'REFERENCE_PREPARATION_REQUEST_CONFLICT');
  assert.equal((await service.prepare(ID, body)).status, 'skipped_idempotent');
  await assert.rejects(service.prepare(ID, { ...body, continueOnReady: 'true' }), error => error.code === 'REFERENCE_PREPARATION_INPUT_INVALID');
});
