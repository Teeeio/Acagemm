import assert from 'node:assert/strict';
import { Readable } from 'node:stream';
import { createSemanticService } from '../client-runtime/application/semantic-service.mjs';
import { createSemanticRoutes } from '../client-runtime/server/semantic-routes.mjs';
import { createJsonResponder, readJson } from '../client-runtime/server/http.mjs';

const state = { activeMissionId: 'MIS_1', missions: [{ id: 'MIS_1', title: 'Test operator', goal: 'optimize' }], runtimeEvents: [] };
let saved;
const service = createSemanticService({
  loadState: async () => structuredClone(state),
  persistState: async (next) => { saved = structuredClone(next); return next; },
  appendRuntimeEvent: (next, type, payload) => next.runtimeEvents.push({ type, ...payload }),
  addAuditEvent: (next, title) => { next.audit = title; },
});
const result = await service.freeze('MIS_1', { semanticDraft: { operator: 'test-op' } });
assert.equal(result.snapshot.status, 'frozen');
assert.equal(saved.missions[0].semanticSnapshot.status, 'frozen');
assert.equal(saved.runtimeEvents[0].type, 'semantic.snapshot_frozen');
assert.equal(saved.audit, '语义快照已冻结');
await assert.rejects(service.freeze('missing'), (error) => error.code === 'MISSION_NOT_FOUND');

const recorder = () => ({ status: null, headers: null, body: '', writeHead(status, headers) { this.status = status; this.headers = headers; }, end(chunk = '') { this.body += String(chunk); } });
const request = (body) => Object.assign(Readable.from([Buffer.from(body)]), { method: 'POST' });
const calls = [];
const routes = createSemanticRoutes({ json: createJsonResponder({ pid: 1, port: 2 }), readJson, semantic: { async freeze(id, input) { calls.push([id, input]); return { snapshot: { status: 'frozen' }, state: {} }; } } });
const response = recorder();
assert.equal(await routes({ request: request('{"semanticDraft":{"operator":"route-op"}}'), response, url: new URL('http://local/api/missions/MIS%201/semantic/freeze') }), true);
assert.equal(response.status, 200);
assert.deepEqual(calls, [['MIS 1', { semanticDraft: { operator: 'route-op' } }]]);
assert.equal(await routes({ request: request('{}'), response: recorder(), url: new URL('http://local/api/missions/MIS_1/semantic/other') }), false);
console.log('[semantic-service] semantic freeze projection, event/audit effects, errors, and route mapping passed');

// Independent metadata-only freeze acceptance. The original tests above are
// retained byte for byte. These fixtures use actual public Mission creation and
// the production workflow guard; no Product, provider, device or file store runs.
{
  const { test: metadataTest } = await import('node:test');
  const path = await import('node:path');
  const { createMissionProjectState } = await import('../client-runtime/mission-project-state.mjs');
  const { createWorkflowCommandPolicy } = await import('../client-runtime/application/workflow-command-policy.mjs');
  const { normalizeMissionBudgetMs } = await import('../client-runtime/mission-state-shapes.mjs');
  const { appendRuntimeEvent, addAuditEvent } = await import('../client-runtime/runtime-events.mjs');
  const { assertSemanticSnapshot, freezeSemanticSnapshot, semanticSnapshotDigest } = await import('../client-runtime/semantic-snapshot.mjs');
  const ROOT = path.resolve('semantic-metadata-cpu-fixture');
  const domain = createMissionProjectState({ rootDir: ROOT, workspaceDir: path.join(ROOT, 'workspace'),
    workspaceDirForMission: id => path.join(ROOT, id, 'workspace'), missionSourceDirFor: id => path.join(ROOT, id, 'sources') });
  // state-store.saveState calls ensureDomainState (normalization), then projects
  // the active runtime into its Mission record before the atomic store write.
  // Keep this public initialization boundary in the in-memory persistence port.
  const projectForPersistence = value => domain.projectActiveMission(domain.normalizeMissionState(value));
  const ID = 'MIS_METADATA_BEFORE_EXECUTION', OLDER_ID = 'MIS_METADATA_REGISTERED_OLDER';
  const semanticDraft = { operator: 'fixture_identity', inputs: [{ name: 'x', dtype: 'float32', shape: ['N'], layout: 'contiguous' }],
    outputs: [{ name: 'y', dtype: 'float32', shape: ['N'], layout: 'contiguous' }], math: { formula: 'y=x' },
    execution: { structures: ['elementwise'] }, invariants: ['Preserve input and output shape.'] };
  const input = paused => ({ title: 'Metadata contract Task', goal: 'Freeze an explicit semantic draft before any execution.', repository: 'semantic-memory-repository',
    hardware: ['CPU'], implementation: { id: 'triton' }, operatorProfile: { operator: 'fixture_identity', version: 'generic-v1' },
    sourcePolicy: { mode: 'existing-source-project', strictZeroSource: false, webResearchEnabled: false },
    executionMode: 'iterate', missionPaused: paused, missionBudgetMs: 2400000, testScenario: { id: 'metadata-contract', fixedRounds: 2 },
    testMatrix: { environments: ['CPU'], stages: ['Correctness', 'Full Benchmark'], correctnessCases: 24, warmup: 50, repeats: 200, settleTolerance: 0.02, maxSettlements: 8,
      testSpec: { schemaVersion: 'operator-studio.test-spec/v1',
        generation: { owner: 'baseline-materializer-agent', source: 'authoritative-semantics', deterministic: true, seed: 7 },
        correctness: { requestedCases: 24, requiredCategories: ['minimal', 'representative', 'boundary', 'ragged'], atol: 0.001, rtol: 0.001,
          requireNamedCases: true, toleranceScope: 'output-dtype', tensors: { inputs: semanticDraft.inputs, outputs: semanticDraft.outputs } },
        benchmark: { requiredProfiles: ['primary', 'small', 'boundary'], warmup: 50, repeats: 200, metrics: ['p50_us', 'p95_us', 'min_us', 'max_us'],
          primaryProfile: 'primary', settleTolerance: 0.02, maxSettlements: 8,
          shapes: [['primary', 32], ['small', 8], ['boundary', 33]].map(([name, n]) => ({ name, dims: { N: n }, inputShapes: { x: [n] } })) } } },
    semanticDraft: structuredClone(semanticDraft) });
  const make = ({ paused = true, olderMirror = false } = {}) => {
    const initial = domain.normalizeMissionState({ missions: [], projects: [], activeMissionId: null, activeProjectId: null });
    if (olderMirror) {
      domain.createMission(initial, { ...input(true), title: 'Previously registered Task' }, { missionId: OLDER_ID });
      projectForPersistence(initial);
      const older = initial.missions.find(row => row.id === OLDER_ID);
      older.semanticSnapshot = freezeSemanticSnapshot(older.semanticSnapshot);
    }
    domain.createMission(initial, input(paused), { missionId: ID });
    projectForPersistence(initial);
    // Selection now synchronizes the active snapshot. Explicitly reconstruct
    // the historical/absent mirrors these fixtures are intended to exercise.
    if (olderMirror) initial.semanticSnapshot = structuredClone(initial.missions.find(row => row.id === OLDER_ID).semanticSnapshot);
    else delete initial.semanticSnapshot;
    const calls = { persists: 0, events: 0, audits: 0, executionClockReads: 0 }, loaded = [], saved = [];
    const policy = createWorkflowCommandPolicy({ normalizeMissionBudgetMs, now: () => {
      calls.executionClockReads++; return new Date('2026-10-21T03:00:00.000Z');
    } });
    const service = createSemanticService({ loadState: async () => { const copy = structuredClone(initial); loaded.push(copy); return copy; },
      persistState: async next => { calls.persists++; const projected = projectForPersistence(next); saved.push(structuredClone(projected)); return projected; }, guardMutation: policy.guardMutation,
      appendRuntimeEvent: (next, ...args) => { calls.events++; return appendRuntimeEvent(next, ...args); },
      addAuditEvent: (next, ...args) => { calls.audits++; return addAuditEvent(next, ...args); } });
    return { initial, calls, loaded, saved, service };
  };
  const owner = fixture => fixture.initial.missions.find(row => row.id === ID);
  const unchangedExecution = (before, after) => {
    for (const key of ['missionPaused', 'missionBudgetMs', 'missionBudgetStartedAt', 'agent', 'researchAgent', 'benchmark', 'baseline', 'candidateEvaluations', 'currentBest', 'runHistory', 'iterationStats', 'testMatrix']) {
      assert.deepEqual(after[key], before[key], 'Metadata must preserve execution field ' + key);
    }
  };
  const accepted = (fixture, value) => {
    const before = fixture.initial, after = value.state, beforeMission = owner(fixture), afterMission = after.missions.find(row => row.id === ID);
    assert.equal(fixture.calls.persists, 1); assert.equal(fixture.calls.events, 1); assert.equal(fixture.calls.audits, 1);
    assert.equal(fixture.calls.executionClockReads, 0, 'Metadata cannot enter the budget-minting workflow path');
    unchangedExecution(before, after); unchangedExecution(beforeMission, afterMission);
    assert.equal(afterMission.missionBudgetStartedAt, null); assert.equal(after.missionBudgetStartedAt, null);
    assert.equal(afterMission.status, 'ready'); assert.equal(afterMission.stage, 'diagnosis'); assert.equal(after.stage, 'diagnosis');
    const snapshot = assertSemanticSnapshot(value.snapshot, { requireFrozen: true });
    assert.equal(snapshot.missionId, ID); assert.equal(value.snapshot.digest, semanticSnapshotDigest(value.snapshot));
    assert.deepEqual(snapshot.testSpec, beforeMission.testMatrix.testSpec);
    assert.deepEqual(snapshot.semanticContract.execution.structures, ['elementwise']);
    assert.deepEqual(afterMission.semanticSnapshot, value.snapshot); assert.deepEqual(after.semanticSnapshot, value.snapshot);
    assert.equal(after.runtimeEvents.length, before.runtimeEvents.length + 1);
    assert.equal(after.runtimeEvents[0].type, 'semantic.snapshot_frozen'); assert.equal(after.runtimeEvents[0].missionId, ID);
    assert.equal(after.auditEvents.length, before.auditEvents.length + 1); assert.equal(after.auditEvents[0].title, '语义快照已冻结');
    for (const original of before.missions.filter(row => row.id !== ID)) assert.deepEqual(after.missions.find(row => row.id === original.id), original);
    assert.deepEqual(after.projects, before.projects);
  };
  const refused = async (fixture, { id = ID, status = 409, code } = {}) => {
    const before = structuredClone(fixture.initial);
    await assert.rejects(fixture.service.freeze(id, { semanticDraft: structuredClone(semanticDraft) }), error => error.status === status && (!code || error.code === code));
    assert.equal(fixture.calls.persists, 0); assert.equal(fixture.calls.events, 0); assert.equal(fixture.calls.audits, 0);
    assert.equal(fixture.calls.executionClockReads, 0, 'A refused metadata change must not mint or repair an execution clock');
    assert.deepEqual(fixture.initial, before);
    for (const observed of fixture.loaded) assert.deepEqual(observed, before, 'Refusal must preserve loaded metadata, clocks and events');
  };
  const retirement = missionId => ({ schemaVersion: 'operator-studio.execution-retirement/v1', missionId, runId: 'cpu-retired-run',
    localTransportAbsent: true, originalTreeExitConfirmed: false, originalProcessExitCode: null, originalProcessExitAt: null,
    remoteModelOutcome: 'unknown', remoteModelCost: 'unknown', receiptDigest: 'sha256:' + '1'.repeat(64), recordDigest: 'sha256:' + '2'.repeat(64),
    fence: { permanent: true, runId: 'cpu-retired-run', missionId, noResume: true, excludeFromCandidateAdmission: true },
    census: [{ complete: true, processCount: 1, matchingProcesses: [] }, { complete: true, processCount: 1, matchingProcesses: [] }] });

  await metadataTest('paused first-use draft freezes with the real workflow guard and an unchanged registered older top-level mirror', async () => {
    const fixture = make({ olderMirror: true });
    assert.equal(fixture.initial.semanticSnapshot.missionId, OLDER_ID); assert.equal(fixture.initial.semanticSnapshot.status, 'frozen');
    assert.equal(owner(fixture).semanticSnapshot.status, 'draft');
    accepted(fixture, await fixture.service.freeze(ID, { semanticDraft: structuredClone(semanticDraft) }));
  });

  await metadataTest('unpaused first-use draft through the thin route preserves null clocks for absent and matching initial mirrors', async () => {
    for (const matchingMirror of [false, true]) {
      const fixture = make({ paused: false });
      if (matchingMirror) fixture.initial.semanticSnapshot = structuredClone(owner(fixture).semanticSnapshot);
      else assert.equal(Object.hasOwn(fixture.initial, 'semanticSnapshot'), false);
      const routes = createSemanticRoutes({ json: createJsonResponder({ pid: 1, port: 2 }), readJson, semantic: fixture.service });
      const response = recorder();
      assert.equal(await routes({ request: request(JSON.stringify({ semanticDraft })), response, url: new URL('http://local/api/missions/' + ID + '/semantic/freeze') }), true);
      assert.equal(response.status, 200); accepted(fixture, JSON.parse(response.body));
    }
  });

  await metadataTest('missing initialization in either runtime view cannot become metadata-only admission', async () => {
    const missingActiveView = make(); delete missingActiveView.initial.agent; await refused(missingActiveView);
    const missingMissionView = make(); delete owner(missingMissionView).iterationStats; await refused(missingMissionView);
  });

  await metadataTest('permanent retirement still fences its exact Mission and cannot be borrowed from another identity', async () => {
    const retired = make(); retired.initial.executionRetirements = [retirement(ID)]; await refused(retired, { code: 'AGENT_EXECUTION_RETIRED' });
    const unrelated = make(); unrelated.initial.executionRetirements = [retirement('MIS_OTHER_RETIRED_OWNER')];
    accepted(unrelated, await unrelated.service.freeze(ID, { semanticDraft: structuredClone(semanticDraft) }));
  });

  await metadataTest('unconfirmed existing resources block metadata before snapshot events or persistence', async () => {
    const fixture = make(); fixture.initial.workflowRecovery.resourceRelease = { confirmed: false, status: 'unconfirmed', resources: [] };
    await refused(fixture, { code: 'MISSION_RESOURCE_RELEASE_PENDING' });
  });

  await metadataTest('previous execution or a candidate/best retained in only one runtime view cannot use first-use metadata admission', async () => {
    const executed = make(); executed.initial.agent = { ...executed.initial.agent, runId: 'completed-original-run', status: 'completed', resourceRelease: { confirmed: true } };
    executed.initial.runHistory = [{ runId: 'completed-original-run', status: 'completed' }]; await refused(executed);
    const candidate = make(); owner(candidate).candidateEvaluations = [{ id: 'original-candidate', patchDigest: 'sha256:' + '3'.repeat(64) }]; await refused(candidate);
    const best = make(); best.initial.currentBest = { ...best.initial.currentBest, candidateId: 'original-best', status: 'active' }; await refused(best);
  });

  await metadataTest('an original started Mission budget or round history is never reset by semantic metadata', async () => {
    const budget = make(); budget.initial.missionBudgetStartedAt = '2026-10-20T00:00:00.000Z'; owner(budget).missionBudgetStartedAt = budget.initial.missionBudgetStartedAt;
    await refused(budget);
    const round = make(); owner(round).iterationStats.round = 1; owner(round).iterationStats.roundBudget = { roundId: ID + ':round:1', startedAt: '2026-10-20T00:00:00.000Z', deadlineAt: '2026-10-20T00:10:00.000Z' };
    await refused(round);
  });

  await metadataTest('pending validation and retained experience snapshots remain execution-state barriers', async () => {
    const pending = make(); pending.initial.iterationStats.pendingValidation = { candidateId: 'original-pending-candidate', status: 'awaiting_backend' };
    await refused(pending, { code: 'GENERATION_ONLY_PENDING_VALIDATION' });
    const context = make(); owner(context).iterationStats.roundExperience = { contextId: 'original-frozen-context', roundId: ID + ':round:1' };
    await refused(context);
  });

  await metadataTest('already frozen semantics and unaccounted top-level mirrors cannot masquerade as a fresh draft', async () => {
    const frozen = make(); owner(frozen).semanticSnapshot = freezeSemanticSnapshot(owner(frozen).semanticSnapshot); await refused(frozen);
    const foreign = make({ olderMirror: true }); foreign.initial.semanticSnapshot.rawIntent.goal = 'Unaccounted modification of another registered snapshot'; await refused(foreign);
  });

  await metadataTest('inactive and unknown target identities cannot borrow the global active Mission metadata allowance', async () => {
    const inactive = make(); domain.createMission(inactive.initial, { ...input(false), title: 'Another active Task' }, { missionId: 'MIS_METADATA_OTHER_ACTIVE' });
    projectForPersistence(inactive.initial);
    assert.equal(inactive.initial.missionPaused, false); assert.equal(owner(inactive).missionPaused, true); await refused(inactive);
    const missing = make(); await refused(missing, { id: 'MIS_METADATA_UNKNOWN', status: 404, code: 'MISSION_NOT_FOUND' });
  });
}
// END independent metadata-only semantic freeze acceptance.

// Independent explicit reference rebind acceptance. Setup uses public Mission
// initialization, the real first freeze and independent-artifact declaration.
// No Product process, provider, device, file store or reference Python executes.
{
  const { test: rebindTest } = await import('node:test');
  const path = await import('node:path');
  const { createMissionProjectState } = await import('../client-runtime/mission-project-state.mjs');
  const { createBaselineService } = await import('../client-runtime/application/baseline-service.mjs');
  const { createWorkflowCommandPolicy } = await import('../client-runtime/application/workflow-command-policy.mjs');
  const { normalizeMissionBudgetMs } = await import('../client-runtime/mission-state-shapes.mjs');
  const { appendRuntimeEvent, addAuditEvent } = await import('../client-runtime/runtime-events.mjs');
  const { assertSemanticSnapshot, semanticSnapshotDigest, semanticSourceDigest } = await import('../client-runtime/semantic-snapshot.mjs');
  const { fixedOperatorProfiles } = await import('../client-runtime/fixed-operator-profiles.mjs');
  const ROOT = path.resolve('semantic-reference-rebind-cpu-fixture');
  const ID = 'MIS_REFERENCE_REBIND', HEAD = '6f586d4d7755b23ff772aedbf813f33d58496213';
  const domain = createMissionProjectState({ rootDir: ROOT, workspaceDir: path.join(ROOT, 'workspace'),
    workspaceDirForMission: id => path.join(ROOT, id, 'workspace'), missionSourceDirFor: id => path.join(ROOT, id, 'sources') });
  const projectForPersistence = value => domain.projectActiveMission(domain.normalizeMissionState(value));
  const semanticDraft = { operator: 'reference_identity',
    inputs: [{ name: 'x', dtype: 'float32', shape: ['N'], layout: 'contiguous' }],
    outputs: [{ name: 'y', dtype: 'float32', shape: ['N'], layout: 'contiguous' }],
    math: { formula: 'y=x' }, execution: { structures: ['elementwise'] },
    invariants: ['Preserve the declared shape and values.'] };
  const runPy = [
    '# Independent user-provided CPU fixture; the Python bytes are never run.',
    'def get_inputs():', '    return {"x": [1.0, 2.0]}', '',
    'def run(inputs):', '    return inputs["x"]', '',
    'def reference(inputs):', '    return inputs["x"]', '',
    'def get_test_cases():', '    return [{"name": "minimal", "inputs": get_inputs()}]', '',
    'def get_benchmark_inputs(profile="primary"):', '    return get_inputs()', '',
  ].join('\n');
  const referenceDigest = semanticSourceDigest(runPy);
  const input = repository => ({ title: 'Explicit reference binding fixture', goal: 'Optimize the original identity contract.',
    repository, hardware: ['CPU'], implementation: { id: 'triton' }, executionMode: 'iterate', missionPaused: true,
    missionBudgetMs: 2400000, testScenario: { id: 'reference-rebind-contract', fixedRounds: 2 },
    sourcePolicy: { webResearchEnabled: false },
    sourceFiles: [{ path: 'run.py', role: 'entrypoint' }, { path: 'kernel.py', role: 'implementation' }, { path: 'oracle.py', role: 'oracle' }],
    testMatrix: { environments: ['CPU'], stages: ['Correctness', 'Full Benchmark'], correctnessCases: 24,
      warmup: 50, repeats: 200, settleTolerance: 0.02, maxSettlements: 8,
      testSpec: { schemaVersion: 'operator-studio.test-spec/v1',
        generation: { owner: 'baseline-materializer-agent', source: 'authoritative-semantics', deterministic: true, seed: 7 },
        correctness: { requestedCases: 24, requiredCategories: ['minimal', 'representative', 'boundary', 'ragged'],
          atol: 0.001, rtol: 0.001, requireNamedCases: true, toleranceScope: 'output-dtype',
          tensors: { inputs: semanticDraft.inputs, outputs: semanticDraft.outputs } },
        benchmark: { requiredProfiles: ['primary', 'small', 'boundary'], primaryProfile: 'primary', warmup: 50, repeats: 200,
          settleTolerance: 0.02, maxSettlements: 8, metrics: ['p50_us', 'p95_us', 'min_us', 'max_us'],
          shapes: [['primary', 32], ['small', 8], ['boundary', 33]].map(([name, n]) => ({ name, dims: { N: n }, inputShapes: { x: [n] } })) } } },
    semanticDraft: structuredClone(semanticDraft) });
  const missionOf = (fixture, id = ID) => fixture.current().missions.find(row => row.id === id);
  const make = async () => {
    let current = domain.normalizeMissionState({ missions: [], projects: [], activeMissionId: null, activeProjectId: null,
      stateVersion: 31, commandJournalSeq: 17 });
    for (let index = 0; index < 2; index++) domain.createMission(current, input(path.join(ROOT, 'retained-' + index)), { missionId: 'MIS_REBIND_RETAINED_' + index });
    domain.createMission(current, input(path.join(ROOT, 'repository')), { missionId: ID });
    projectForPersistence(current);
    current.projects.find(row => row.id === current.activeProjectId).sourceImport = {
      mode: 'working-tree-snapshot', repository: path.join(ROOT, 'original-repository'), importedHead: HEAD,
    };
    current = JSON.parse(JSON.stringify(current));
    const calls = { persists: 0, events: 0, audits: 0, clockReads: 0, commands: 0 }, loaded = [];
    const policy = createWorkflowCommandPolicy({ normalizeMissionBudgetMs, now: () => {
      calls.clockReads++; return new Date('2026-10-21T06:00:00.000Z');
    } });
    const persistState = async value => {
      calls.persists++;
      const projected = projectForPersistence(value); projected.stateVersion++;
      current = structuredClone(projected); return current;
    };
    const semantic = createSemanticService({ loadState: async () => { loaded.push(current); return current; }, persistState,
      guardMutation: policy.guardMutation,
      appendRuntimeEvent: (value, ...args) => { calls.events++; return appendRuntimeEvent(value, ...args); },
      addAuditEvent: (value, ...args) => { calls.audits++; return addAuditEvent(value, ...args); } });
    // The same public sequence as an existing never-started Task: freeze its
    // original draft, then declare its separately captured independent oracle.
    await semantic.freeze(ID);
    const baseline = createBaselineService({ loadState: async () => current, persistState,
      executeCommand: async () => { calls.commands++; throw new Error('No execution command is permitted in reference metadata preparation.'); },
      journal: {}, registry: {}, guardMutation: policy.guardMutation, guardWorkflowTransition: policy.guardWorkflowTransition });
    await baseline.materialize({ independentArtifact: { runPy, source: {
      repository: current.missions.find(row => row.id === ID).repository, commit: HEAD, path: 'oracle.py',
      revisionKind: 'working-tree-file', contentDigest: referenceDigest,
    } } });
    for (const key of Object.keys(calls)) calls[key] = 0;
    loaded.length = 0;
    const fixture = { calls, loaded, semantic, current: () => current };
    fixture.body = () => ({ rebindIndependentArtifact: true,
      expectedSnapshotDigest: missionOf(fixture).semanticSnapshot.digest,
      expectedSnapshotVersion: missionOf(fixture).semanticSnapshot.version });
    return fixture;
  };
  const both = (fixture, modify) => { modify(fixture.current()); modify(missionOf(fixture)); };
  const replacedSnapshot = (fixture, modify) => {
    const value = structuredClone(missionOf(fixture).semanticSnapshot); modify(value);
    value.digest = semanticSnapshotDigest(value);
    fixture.current().semanticSnapshot = structuredClone(value); missionOf(fixture).semanticSnapshot = structuredClone(value);
  };
  const refused = async (fixture, { body = fixture.body(), id = ID, status = 409, code } = {}) => {
    const before = structuredClone(fixture.current());
    await assert.rejects(fixture.semantic.freeze(id, body), error => error.status === status && (!code || error.code === code));
    assert.deepEqual(fixture.calls, { persists: 0, events: 0, audits: 0, clockReads: 0, commands: 0 });
    assert.deepEqual(fixture.current(), before, 'Rejected rebind preserves the loaded state, clocks and all events.');
    for (const loaded of fixture.loaded) assert.deepEqual(loaded, before, 'Validation must not partially mutate the loaded object.');
  };
  const accepted = (fixture, before, result) => {
    const after = result.state, old = before.missions.find(row => row.id === ID).semanticSnapshot;
    const frozen = assertSemanticSnapshot(result.snapshot, { requireFrozen: true });
    assert.deepEqual(fixture.calls, { persists: 1, events: 1, audits: 1, clockReads: 0, commands: 0 });
    assert.equal(frozen.version, 2); assert.equal(frozen.snapshotId, old.snapshotId);
    assert.equal(frozen.createdAt, old.createdAt); assert.equal(old.version, 1); assert.equal(old.status, 'frozen');
    assert.equal(old.correctnessContract.oracleDigest, undefined); assert.equal(old.benchmarkContract.baselineDigest, undefined);
    assert.equal(frozen.correctnessContract.oracleDigest, referenceDigest); assert.equal(frozen.benchmarkContract.baselineDigest, referenceDigest);
    assert.equal(frozen.digest, semanticSnapshotDigest(frozen)); assert.notEqual(frozen.digest, old.digest);
    const preserved = structuredClone(result.snapshot);
    delete preserved.correctnessContract.oracleDigest; delete preserved.benchmarkContract.baselineDigest;
    for (const key of ['version', 'digest', 'updatedAt']) preserved[key] = structuredClone(old[key]);
    assert.deepEqual(preserved, old, 'Only explicit reference identities and necessary version metadata may change.');
    assert.deepEqual(after.semanticSnapshot, result.snapshot); assert.deepEqual(after.missions.find(row => row.id === ID).semanticSnapshot, result.snapshot);
    assert.equal(after.stateVersion, before.stateVersion + 1);
    for (const key of ['activeMissionId', 'activeProjectId', 'stage', 'missionPaused', 'missionBudgetMs', 'missionBudgetStartedAt',
      'agent', 'researchAgent', 'baseline', 'benchmark', 'runHistory', 'iterationStats', 'testMatrix', 'candidateEvaluations',
      'currentBest', 'workflowRecovery', 'commandJournalSeq', 'projects']) assert.deepEqual(after[key], before[key], 'Rebind preserves ' + key);
    const originalMission = before.missions.find(row => row.id === ID), savedMission = after.missions.find(row => row.id === ID);
    for (const [key, value] of Object.entries(originalMission)) if (!['semanticSnapshot', 'updatedLabel', 'runtimeEvents', 'auditEvents'].includes(key)) {
      assert.deepEqual(savedMission[key], value, 'Rebind preserves Mission ' + key);
    }
    for (const original of before.missions.filter(row => row.id !== ID)) assert.deepEqual(after.missions.find(row => row.id === original.id), original);
    assert.deepEqual(after.runtimeEvents.slice(0, -1), before.runtimeEvents); assert.equal(after.runtimeEvents.length, before.runtimeEvents.length + 1);
    assert.deepEqual(after.auditEvents.slice(1), before.auditEvents); assert.equal(after.auditEvents.length, before.auditEvents.length + 1);
    const event = after.runtimeEvents.at(-1);
    assert.equal(event.missionId, ID); assert.equal(event.type, 'semantic.snapshot_frozen');
    assert.deepEqual(event.payload, { missionId: ID, snapshotId: frozen.snapshotId, semanticDigest: frozen.digest,
      version: 2, rebindIndependentArtifact: true, supersedes: { version: old.version, digest: old.digest }, previousSnapshot: old });
    assert.deepEqual(savedMission.runtimeEvents, after.runtimeEvents);
    assert.equal(after.auditEvents[0].title, '语义快照已冻结');
    assert.equal(after.missionBudgetStartedAt, null); assert.equal(savedMission.missionBudgetStartedAt, null);
    assert.equal(after.iterationStats.roundBudget, null); assert.equal(savedMission.iterationStats.roundBudget, null);
    for (const loaded of fixture.loaded) assert.deepEqual(loaded, before, 'Even a successful rebind must clone before modifying loaded state.');
  };

  await rebindTest('explicit reference rebind creates frozen v2 from a real declared artifact without changing execution or original contracts', async () => {
    const fixture = await make(), before = structuredClone(fixture.current());
    accepted(fixture, before, await fixture.semantic.freeze(ID, fixture.body()));
  });

  await rebindTest('the existing thin freeze route forwards explicit CAS and a stale v1 retry cannot produce another version', async () => {
    const fixture = await make(), body = fixture.body(), before = structuredClone(fixture.current());
    const routes = createSemanticRoutes({ json: createJsonResponder({ pid: 1, port: 2 }), readJson, semantic: fixture.semantic });
    const response = recorder();
    assert.equal(await routes({ request: request(JSON.stringify(body)), response,
      url: new URL('http://memory.local/api/missions/' + ID + '/semantic/freeze') }), true);
    assert.equal(response.status, 200); accepted(fixture, before, JSON.parse(response.body));
    for (const key of Object.keys(fixture.calls)) fixture.calls[key] = 0; fixture.loaded.length = 0;
    await refused(fixture, { body, code: 'SEMANTIC_REFERENCE_STALE' });
  });

  await rebindTest('snapshot CAS checks digest and version independently before any write', async () => {
    for (const change of [body => { body.expectedSnapshotDigest = 'sha256:' + '0'.repeat(64); },
      body => { body.expectedSnapshotVersion = 2; }]) {
      const fixture = await make(), body = fixture.body(); change(body); await refused(fixture, { body, code: 'SEMANTIC_REFERENCE_STALE' });
    }
  });

  await rebindTest('the rebind body accepts no snapshot, semantic rewrite, evidence, testSpec or missing CAS field', async () => {
    for (const key of ['snapshot', 'semanticDraft', 'evidence', 'testSpec']) {
      const fixture = await make(), body = { ...fixture.body(), [key]: {} };
      await refused(fixture, { body, status: 400, code: 'SEMANTIC_REFERENCE_INPUT_INVALID' });
    }
    for (const key of ['expectedSnapshotDigest', 'expectedSnapshotVersion']) {
      const fixture = await make(), body = fixture.body(); delete body[key];
      await refused(fixture, { body, status: 400, code: 'SEMANTIC_REFERENCE_INPUT_INVALID' });
    }
  });

  await rebindTest('started clocks, generation history and frozen feedback contexts cannot enter reference metadata preparation', async () => {
    const budget = await make(); both(budget, view => { view.missionBudgetStartedAt = '2026-10-20T00:00:00.000Z'; }); await refused(budget);
    const run = await make(); both(run, view => { view.agent.runId = 'old-agent-run'; view.agent.startedAt = '2026-10-20T00:00:00.000Z'; }); await refused(run);
    const pending = await make(); missionOf(pending).iterationStats.pendingValidation = { candidateId: 'old-candidate' }; await refused(pending);
    const context = await make(); context.current().iterationStats.roundExperience = { contextId: 'frozen-old-context' }; await refused(context);
  });

  await rebindTest('retired execution and unconfirmed release remain barriers and target identity cannot borrow another active owner', async () => {
    const retired = await make(); retired.current().executionRetirements = [{
      schemaVersion: 'operator-studio.execution-retirement/v1', missionId: ID, runId: 'original-retired-run',
      localTransportAbsent: true, originalTreeExitConfirmed: false, originalProcessExitCode: null, originalProcessExitAt: null,
      remoteModelOutcome: 'unknown', remoteModelCost: 'unknown', receiptDigest: 'sha256:' + '1'.repeat(64), recordDigest: 'sha256:' + '2'.repeat(64),
      fence: { permanent: true, runId: 'original-retired-run', missionId: ID, noResume: true, excludeFromCandidateAdmission: true },
      census: [{ complete: true, processCount: 1, matchingProcesses: [] }, { complete: true, processCount: 1, matchingProcesses: [] }],
    }]; await refused(retired, { code: 'AGENT_EXECUTION_RETIRED' });
    const resource = await make(); resource.current().workflowRecovery.resourceRelease = { confirmed: false, status: 'unconfirmed', resources: [] }; await refused(resource);
    const inactive = await make(); await refused(inactive, { id: 'MIS_REBIND_RETAINED_0' });
    const missing = await make(); await refused(missing, { id: 'MIS_REBIND_UNKNOWN', status: 404 });
  });

  await rebindTest('existing frozen reference identities are never overwritten, even by equal current artifact digests', async () => {
    for (const [contract, key] of [['correctnessContract', 'oracleDigest'], ['benchmarkContract', 'baselineDigest']]) {
      for (const digest of [referenceDigest, 'sha256:' + '1'.repeat(64)]) {
        const fixture = await make(); replacedSnapshot(fixture, value => { value[contract][key] = digest; });
        await refused(fixture, { code: 'SEMANTIC_REFERENCE_ALREADY_BOUND' });
      }
    }
  });

  await rebindTest('captured source, oracle bytes and the two baseline views must agree rather than self-report trusted identity', async () => {
    const head = await make(); head.current().projects.find(row => row.id === head.current().activeProjectId).sourceImport.importedHead = 'a'.repeat(40); await refused(head);
    const bytes = await make(); both(bytes, view => { view.baseline.oracleRunPy += '# changed without changing its declaration\n'; }); await refused(bytes);
    const mirror = await make(); missionOf(mirror).baseline.materializer.result.source.path = 'foreign.py'; await refused(mirror);
    const roles = await make(); missionOf(roles).sourceFiles.push({ path: 'oracle.py', role: 'implementation' }); await refused(roles);
    const authority = await make(); both(authority, view => { view.baseline.source.authority = 'upstream'; }); await refused(authority);
  });

  await rebindTest('measured baseline or materializer execution claims and strict or fixed Mission policies keep their original paths', async () => {
    const measured = await make(); both(measured, view => { view.baseline.evidence = { passed: true, runId: 'claimed-measurement' }; }); await refused(measured);
    const materialized = await make(); both(materialized, view => { view.baseline.materializer.runId = 'claimed-agent-run'; }); await refused(materialized);
    const strict = await make(); missionOf(strict).sourcePolicy.strictZeroSource = true; await refused(strict);
    const fixed = await make(); missionOf(fixed).operatorProfile = structuredClone(fixedOperatorProfiles.find(row => row.iterationPolicy)); await refused(fixed);
  });

  await rebindTest('original semantic/testSpec identity and matching frozen mirrors cannot be replaced by a synchronized later specification', async () => {
    const spec = await make(); both(spec, view => { view.testMatrix.testSpec.benchmark.repeats++; }); await refused(spec);
    const mirror = await make(); mirror.current().semanticSnapshot.rawIntent.goal = 'A different input intent';
    mirror.current().semanticSnapshot.digest = semanticSnapshotDigest(mirror.current().semanticSnapshot); await refused(mirror);
    const wrongOwner = await make(); replacedSnapshot(wrongOwner, value => { value.missionId = 'MIS_REBIND_RETAINED_0'; }); await refused(wrongOwner);
  });
}
// END independent explicit reference rebind acceptance.
