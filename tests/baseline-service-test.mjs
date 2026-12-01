import assert from 'node:assert/strict';
import { createBaselineService } from '../client-runtime/application/baseline-service.mjs';
import { createBaselineRoutes } from '../client-runtime/server/baseline-routes.mjs';

const state = { stateVersion: 9, stage: 'diagnosis', baseline: { materializer: { status: 'idle' } } };
const calls = [];
const transitions = [];
const baseline = createBaselineService({
  loadState: async () => structuredClone(state),
  persistState: async (next) => next,
  executeCommand: async (input) => {
    calls.push(input);
    return { status: 'applied', state: { ...structuredClone(state), baseline: { materializer: { status: 'running', runId: 'materializer-1' } } }, result: { runId: 'materializer-1' } };
  },
  journal: {}, registry: {}, guardMutation: () => {}, guardWorkflowTransition: (_state, transition) => transitions.push(transition),
});

const result = await baseline.materialize({ baselineSource: { repository: 'upstream' } });
assert.equal(result.result.runId, 'materializer-1');
assert.equal(calls[0].type, 'materialize-baseline');
assert.equal(calls[0].expectedVersion, 9);
assert.deepEqual(transitions[0], { stages: ['diagnosis', 'candidate', 'validation'], label: 'Baseline 单文件展开' });

const responses = [];
const routes = createBaselineRoutes({
  json: (_response, status, body) => responses.push({ status, body }),
  readJson: async () => ({ source: { repository: 'upstream' } }),
  baseline: { materialize: async () => result },
});
assert.equal(await routes({ request: { method: 'POST' }, response: {}, url: { pathname: '/api/actions/materialize-baseline' } }), true);
assert.deepEqual(responses[0], { status: 202, body: { state: result.state, materializer: result.state.baseline.materializer, runId: 'materializer-1' } });

const conflicts = [];
const conflictRoutes = createBaselineRoutes({ json: (_response, status, body) => conflicts.push({ status, body }), readJson: async () => ({}), baseline: { materialize: async () => ({ status: 'conflict' }) } });
await conflictRoutes({ request: { method: 'POST' }, response: {}, url: { pathname: '/api/actions/materialize-baseline' } });
assert.deepEqual(conflicts[0], { status: 409, body: { error: '状态已变更，请刷新后重试。', code: 'STATE_VERSION_CONFLICT', retryable: true } });
console.log('[baseline-service] materialization orchestration, guards, command, and route contracts passed');

// Independent declaration acceptance through existing public routes. The
// original assertions above are retained byte for byte. All execution ports
// below are CPU doubles; no Product process, provider, device or file is used.
{
  const { test: declarationTest } = await import('node:test');
  const { createHash } = await import('node:crypto');
  const path = await import('node:path');
  const { createMissionProjectState } = await import('../client-runtime/mission-project-state.mjs');
  const { createWorkflowCommandPolicy } = await import('../client-runtime/application/workflow-command-policy.mjs');
  const { normalizeMissionBudgetMs } = await import('../client-runtime/mission-state-shapes.mjs');
  const { freezeSemanticSnapshot } = await import('../client-runtime/semantic-snapshot.mjs');
  const { validateBaselineRunPy } = await import('../client-runtime/baseline-materializer.mjs');
  const { fixedOperatorProfiles, isFixedOperatorMission } = await import('../client-runtime/fixed-operator-profiles.mjs');
  const { isStrictZeroSourceMission, selectResearchBaselineSource } = await import('../client-runtime/baseline-resolver.mjs');
  const { createRunService } = await import('../client-runtime/application/run-service.mjs');
  const { createRunRoutes } = await import('../client-runtime/server/run-routes.mjs');
  const ROOT = path.resolve('baseline-declaration-memory-fixture');
  const ID = 'MIS_DECLARATION_FRESH', HEAD = '6f586d4d7755b23ff772aedbf813f33d58496213';
  const EPOCH = Date.parse('2026-10-21T03:00:00.000Z');
  const domain = createMissionProjectState({ rootDir: ROOT, workspaceDir: path.join(ROOT, 'workspace'),
    workspaceDirForMission: id => path.join(ROOT, id, 'workspace'), missionSourceDirFor: id => path.join(ROOT, id, 'sources') });
  const projectForPersistence = value => domain.projectActiveMission(domain.normalizeMissionState(value));
  const semanticDraft = { operator: 'fixture_identity',
    inputs: [{ name: 'x', dtype: 'float32', shape: ['N'], layout: 'contiguous' }],
    outputs: [{ name: 'y', dtype: 'float32', shape: ['N'], layout: 'contiguous' }],
    math: { formula: 'y=x' }, execution: { structures: ['elementwise'] }, invariants: ['Preserve shape.'] };
  const runPy = [
    '# Independent user-provided CPU acceptance fixture; never executed.',
    'def get_inputs():', '    return {"x": [1.0, 2.0]}', '',
    'def run(inputs):', '    return inputs["x"]', '',
    'def reference(inputs):', '    return inputs["x"]', '',
    'def get_test_cases():', '    return [{"name": "minimal", "inputs": get_inputs()}]', '',
    'def get_benchmark_inputs(profile="primary"):', '    return get_inputs()', '',
  ].join('\n');
  const digest = value => 'sha256:' + createHash('sha256').update(value, 'utf8').digest('hex');
  const input = repository => ({ title: 'Independent artifact declaration fixture', goal: 'Optimize the frozen identity semantics.',
    repository, hardware: ['CPU'], implementation: { id: 'triton' }, executionMode: 'iterate', missionPaused: true,
    missionBudgetMs: 2400000, testScenario: { id: 'declaration-contract', fixedRounds: 2 },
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
  const owner = fixture => fixture.initial.missions.find(row => row.id === ID);
  const requestBody = fixture => ({ independentArtifact: { runPy, source: {
    repository: owner(fixture).repository, commit: HEAD, path: 'oracle.py', revisionKind: 'working-tree-file', contentDigest: digest(runPy),
  } } });
  const make = () => {
    const initial = domain.normalizeMissionState({ missions: [], projects: [], activeMissionId: null, activeProjectId: null,
      stateVersion: 5827, commandJournalSeq: 166 });
    // Public creation produces actual separate active/saved runtime shapes.
    // The retained owners are not skeletal records or historical file fixtures.
    for (let index = 0; index < 39; index++) {
      domain.createMission(initial, input(path.join(ROOT, 'retained-' + index)), { missionId: 'MIS_RETAINED_' + index });
    }
    domain.createMission(initial, input(path.join(ROOT, 'repository')), { missionId: ID });
    projectForPersistence(initial);
    const mission = initial.missions.find(row => row.id === ID);
    mission.semanticSnapshot = structuredClone(freezeSemanticSnapshot(mission.semanticSnapshot, { now: new Date(EPOCH).toISOString() }));
    initial.semanticSnapshot = structuredClone(mission.semanticSnapshot);
    initial.projects.find(row => row.id === mission.projectId).sourceImport = {
      mode: 'working-tree-snapshot', repository: path.join(ROOT, 'imported-source'), importedHead: HEAD,
    };
    // A stored JSON read has no shared active/record child objects.
    const loaded = JSON.parse(JSON.stringify(initial));
    let current = loaded;
    const calls = { persists: 0, commands: 0, clockReads: 0, providers: 0, responses: 0, preflights: 0, targetAdmissions: 0 };
    const policy = createWorkflowCommandPolicy({ normalizeMissionBudgetMs, now: () => { calls.clockReads++; return new Date(EPOCH); } });
    const persistState = async next => {
      calls.persists++;
      assert.notEqual(next, current, 'Metadata and draft admission persist their working clone.');
      const projected = projectForPersistence(next);
      projected.stateVersion++;
      current = structuredClone(projected);
      return current;
    };
    const executeNoCommand = async () => { calls.commands++; throw new Error('Independent declaration/arming must not execute a command.'); };
    const service = createBaselineService({ loadState: async () => current, persistState, executeCommand: executeNoCommand,
      journal: {}, registry: {}, guardMutation: policy.guardMutation, guardWorkflowTransition: policy.guardWorkflowTransition });
    const route = createBaselineRoutes({ baseline: service, readJson: async request => request.body,
      json: (response, status, payload) => { calls.responses++; Object.assign(response, { status, payload }); } });
    const fixture = { initial: loaded, loaded, calls, service, persistState, policy,
      snapshot: () => structuredClone(current), current: () => current,
      request: async body => {
        const response = {};
        assert.equal(await route({ request: { method: 'POST', body }, response,
          url: new URL('http://memory.local/api/actions/materialize-baseline') }), true);
        return response;
      } };
    fixture.body = () => requestBody(fixture);
    return fixture;
  };
  const preserved = (before, after) => {
    for (const key of ['activeMissionId', 'activeProjectId', 'missionPaused', 'missionBudgetMs', 'missionBudgetStartedAt',
      'stage', 'agent', 'researchAgent', 'benchmark', 'runHistory', 'iterationStats', 'testMatrix', 'semanticSnapshot',
      'patchApplied', 'candidateEvaluations', 'currentBest', 'workflowRecovery', 'commandJournalSeq', 'projects']) {
      assert.deepEqual(after[key], before[key], 'Declaration preserves ' + key);
    }
    const beforeMission = before.missions.find(row => row.id === ID), afterMission = after.missions.find(row => row.id === ID);
    for (const [key, value] of Object.entries(beforeMission)) if (key !== 'baseline' && key !== 'runtimeEvents') {
      assert.deepEqual(afterMission[key], value, 'Declaration preserves saved Mission ' + key);
    }
    const events = after.runtimeEvents, originalEvents = before.runtimeEvents;
    assert.equal(events.length, originalEvents.length + 1, 'Declaration adds exactly one runtime event.');
    assert.deepEqual(events.slice(0, -1), originalEvents, 'The original runtime-event prefix remains unchanged.');
    assert.deepEqual(afterMission.runtimeEvents, events, 'Persistence projects the same event into the saved Mission.');
    assert.deepEqual(afterMission.runtimeEvents.slice(0, -1), beforeMission.runtimeEvents);
    const declaredEvent = events.at(-1);
    assert.equal(declaredEvent.type, 'baseline.independent_artifact_declared');
    assert.equal(declaredEvent.missionId, ID); assert.equal(declaredEvent.payload.missionId, ID);
    assert.equal(events.filter(event => event.missionId === ID && event.type === 'baseline.independent_artifact_declared').length, 1);
    assert.deepEqual(declaredEvent.source, { kind: 'baseline', mode: 'user-provided-file' });
    assert.deepEqual(declaredEvent.payload.source, after.baseline.source);
    assert.equal(declaredEvent.payload.contentDigest, digest(runPy));
    for (const flag of ['materializerExecuted', 'baselineMeasured', 'hardwareQualified']) assert.equal(declaredEvent.payload[flag], false);
    for (const mission of before.missions.filter(row => row.id !== ID)) {
      assert.deepEqual(after.missions.find(row => row.id === mission.id), mission, 'Retained owner ' + mission.id + ' is unchanged.');
    }
  };
  const assertDeclared = (fixture, response, before) => {
    assert.equal(response.status, 202); assert.equal(response.payload.runId, null);
    assert.equal(fixture.calls.persists, 1); assert.equal(fixture.calls.commands, 0); assert.equal(fixture.calls.providers, 0);
    assert.equal(fixture.calls.clockReads, 0, 'Artifact declaration never enters the execution-clock guard.');
    assert.deepEqual(fixture.loaded, before, 'Successful declaration also preserves the object returned by loadState.');
    const after = response.payload.state;
    assert.equal(after.stateVersion, before.stateVersion + 1); assert.equal(after.missions.length, 40);
    preserved(before, after);
    const saved = after.missions.find(row => row.id === ID);
    assert.deepEqual(after.baseline, saved.baseline);
    assert.deepEqual(response.payload.materializer, after.baseline.materializer);
    assert.equal(after.baseline.status, 'missing'); assert.equal(after.baseline.evidence, null);
    assert.equal(after.baseline.resolution.status, 'unresolved'); assert.equal(after.baseline.resolution.skippedAuthority, true);
    assert.equal(after.baseline.sourcePolicy.requireAuthority, false);
    assert.equal(after.baseline.source.authority, 'user-provided');
    assert.equal(after.baseline.source.repository, owner(fixture).repository);
    for (const [key, value] of Object.entries(requestBody(fixture).independentArtifact.source)) assert.equal(after.baseline.source[key], value);
    assert.equal(after.baseline.materializer.status, 'completed'); assert.equal(after.baseline.materializer.mode, 'user-provided-file');
    assert.equal(after.baseline.materializer.runId, null); assert.equal(after.baseline.materializer.result.runPy, runPy);
    assert.equal(after.baseline.oracleRunPy, runPy);
    assert.equal(after.missionBudgetStartedAt, null); assert.equal(saved.missionBudgetStartedAt, null);
    assert.equal(after.iterationStats.roundBudget, null); assert.equal(saved.iterationStats.roundBudget, null);
  };
  const refused = async (fixture, code, body = fixture.body()) => {
    const before = structuredClone(fixture.initial);
    await assert.rejects(fixture.request(body), error => error.code === code && error.status >= 400 && error.status < 500);
    assert.equal(fixture.calls.persists, 0); assert.equal(fixture.calls.commands, 0); assert.equal(fixture.calls.providers, 0);
    assert.equal(fixture.calls.clockReads, 0); assert.equal(fixture.calls.responses, 0, 'Rejected declaration sends no 202.');
    assert.deepEqual(fixture.loaded, before); assert.deepEqual(fixture.snapshot(), before);
  };

  await declarationTest('existing baseline POST declares a complete independent artifact without execution or changing any retained owner', async () => {
    assert.deepEqual(validateBaselineRunPy(runPy, { allowExternalImports: false, requireGeneratedTests: true }), { ok: true, missing: [], banned: [] });
    const fixture = make(), before = structuredClone(fixture.initial);
    assert.equal(before.missions.length, 40); assert.equal(before.baseline.materializer, null);
    assertDeclared(fixture, await fixture.request(fixture.body()), before);
  });

  await declarationTest('the declared artifact satisfies the original startDraft guard and arms baseline-first through the production run route', async () => {
    const fixture = make(), before = structuredClone(fixture.initial);
    assertDeclared(fixture, await fixture.request(fixture.body()), before);
    const declared = fixture.snapshot();
    const runs = createRunService({ loadState: async () => fixture.current(), persistState: fixture.persistState,
      executeCommand: async () => { fixture.calls.commands++; throw new Error('Baseline-first arming cannot launch a journaled Provider.'); },
      journal: {}, registry: {}, missionState: domain, guardMutation: fixture.policy.guardMutation,
      nowMs: () => { fixture.calls.clockReads++; return EPOCH; },
      assertTargetReady: async () => { fixture.calls.targetAdmissions++; },
      agentRuntime: { describe: async () => ({ mode: 'cpu-injected-provider', mainAgentBudgetMs: 60000 }),
        startRun: async () => { fixture.calls.providers++; throw new Error('Provider must wait for baseline testing.'); } },
      buildRuntimePreflight: async () => { fixture.calls.preflights++; return { ready: true, workspace: 'memory/workspace' }; },
      assertMissionIntent() {}, isStrictZeroSourceMission, isFixedOperatorMission, selectResearchBaselineSource });
    const route = createRunRoutes({ runs, readJson: async request => request.body,
      json: (response, status, payload) => Object.assign(response, { status, payload }) });
    const response = {};
    assert.equal(await route({ request: { method: 'POST', body: { startDraft: true } }, response,
      url: new URL('http://memory.local/api/missions/' + ID + '/runs') }), true);
    assert.equal(response.status, 202); assert.equal(response.payload.armed, true); assert.equal(response.payload.runId, null);
    assert.equal(fixture.calls.commands, 0); assert.equal(fixture.calls.providers, 0); assert.equal(fixture.calls.preflights, 1);
    assert.equal(fixture.calls.targetAdmissions, 1); assert.equal(fixture.calls.persists, 2); assert.ok(fixture.calls.clockReads > 0);
    const armed = response.payload.state, mission = armed.missions.find(row => row.id === ID);
    assert.deepEqual(armed.baseline, declared.baseline); assert.deepEqual(armed.testMatrix, declared.testMatrix);
    assert.deepEqual(armed.semanticSnapshot, declared.semanticSnapshot); assert.equal(armed.missionPaused, false);
    assert.equal(armed.missionBudgetStartedAt, new Date(EPOCH).toISOString()); assert.equal(mission.missionBudgetStartedAt, armed.missionBudgetStartedAt);
    assert.equal(armed.iterationStats.baselineFirstGeneration, true); assert.equal(armed.iterationStats.round, 0);
    assert.equal(armed.iterationStats.roundBudget.roundId, ID + ':round:1'); assert.equal(armed.iterationStats.roundBudget.status, 'active');
    assert.deepEqual(mission.iterationStats.roundBudget, armed.iterationStats.roundBudget); assert.equal(armed.agent.runId, null);
    for (const retained of declared.missions.filter(row => row.id !== ID)) assert.deepEqual(armed.missions.find(row => row.id === retained.id), retained);
    assert.deepEqual(fixture.loaded, before);
  });

  await declarationTest('started or incomplete runtime views cannot declare an artifact or renew old clocks', async () => {
    for (const view of ['active', 'saved']) {
      for (const kind of ['clock', 'history', 'missing-agent', 'unpaused']) {
        const fixture = make(), snapshot = view === 'active' ? fixture.initial : owner(fixture);
        if (kind === 'clock') snapshot.missionBudgetStartedAt = '2026-10-20T00:00:00.000Z';
        if (kind === 'history') snapshot.runHistory = [{ runId: 'original-completed-run', status: 'completed' }];
        if (kind === 'missing-agent') delete snapshot.agent;
        if (kind === 'unpaused') snapshot.missionPaused = false;
        await refused(fixture, 'MISSION_DRAFT_START_INVALID');
      }
    }
  });

  await declarationTest('the original resource release barrier applies independently to both runtime views', async () => {
    for (const saved of [false, true]) {
      const fixture = make(), snapshot = saved ? owner(fixture) : fixture.initial;
      snapshot.workflowRecovery.resourceRelease = { confirmed: false, status: 'unconfirmed', resources: [] };
      await refused(fixture, 'MISSION_RESOURCE_RELEASE_PENDING');
    }
  });

  await declarationTest('source repository, captured HEAD and active Project must all match the current owner', async () => {
    for (const change of ['repository', 'commit', 'missing-head', 'active-project', 'mission-project']) {
      const fixture = make(), body = fixture.body();
      if (change === 'repository') body.independentArtifact.source.repository = path.join(ROOT, 'foreign');
      if (change === 'commit') body.independentArtifact.source.commit = 'a'.repeat(40);
      if (change === 'missing-head') delete fixture.initial.projects.find(row => row.id === owner(fixture).projectId).sourceImport.importedHead;
      if (change === 'active-project') fixture.initial.activeProjectId = fixture.initial.projects.find(row => row.id !== owner(fixture).projectId).id;
      if (change === 'mission-project') owner(fixture).projectId = fixture.initial.projects.find(row => row.id !== owner(fixture).projectId).id;
      await refused(fixture, 'BASELINE_ARTIFACT_SOURCE_MISMATCH', body);
    }
  });

  await declarationTest('only one separate Python oracle role may bind the independent declaration', async () => {
    for (const change of ['entrypoint', 'implementation', 'missing-role', 'duplicate-role', 'non-python', 'oracle-alias']) {
      const fixture = make(), body = fixture.body(), mission = owner(fixture);
      if (change === 'entrypoint') body.independentArtifact.source.path = 'run.py';
      if (change === 'implementation') body.independentArtifact.source.path = 'kernel.py';
      if (change === 'missing-role') mission.sourceFiles = mission.sourceFiles.filter(row => row.role !== 'oracle');
      if (change === 'duplicate-role') mission.sourceFiles.push({ path: 'other.py', role: 'oracle' });
      if (change === 'non-python') { mission.sourceFiles.find(row => row.role === 'oracle').path = 'oracle.cu'; body.independentArtifact.source.path = 'oracle.cu'; }
      if (change === 'oracle-alias') mission.sourceFiles.push({ path: 'oracle.py', role: 'implementation' });
      await refused(fixture, 'BASELINE_ARTIFACT_SOURCE_MISMATCH', body);
    }
  });

  await declarationTest('request fields cannot manufacture evidence, execution state, authority or a replacement specification', async () => {
    for (const change of ['body-source', 'test-spec', 'artifact-status', 'artifact-run-id', 'artifact-evidence', 'source-authority', 'missing-source-key']) {
      const fixture = make(), body = fixture.body();
      if (change === 'body-source') body.source = body.independentArtifact.source;
      if (change === 'test-spec') body.testSpec = structuredClone(fixture.initial.testMatrix.testSpec);
      if (change === 'artifact-status') body.independentArtifact.status = 'complete';
      if (change === 'artifact-run-id') body.independentArtifact.runId = 'forged-run';
      if (change === 'artifact-evidence') body.independentArtifact.evidence = { liveHardware: true };
      if (change === 'source-authority') body.independentArtifact.source.authority = 'upstream';
      if (change === 'missing-source-key') delete body.independentArtifact.source.revisionKind;
      await refused(fixture, 'BASELINE_ARTIFACT_INPUT_INVALID', body);
    }
    for (const saved of [false, true]) {
      const fixture = make(), snapshot = saved ? owner(fixture) : fixture.initial;
      delete snapshot.testMatrix.testSpec.benchmark.repeats;
      await refused(fixture, 'MISSION_DRAFT_TEST_SPEC_INVALID');
    }
    const semanticMismatch = make();
    semanticMismatch.initial.testMatrix.testSpec.correctness.requestedCases = 23;
    owner(semanticMismatch).testMatrix.testSpec.correctness.requestedCases = 23;
    const before = structuredClone(semanticMismatch.initial);
    await assert.rejects(semanticMismatch.request(semanticMismatch.body()), error => error.status === 409);
    assert.equal(semanticMismatch.calls.persists, 0); assert.equal(semanticMismatch.calls.commands, 0); assert.equal(semanticMismatch.calls.clockReads, 0);
    assert.deepEqual(semanticMismatch.loaded, before);
  });

  await declarationTest('any existing baseline declaration or evidence is preserved instead of overwritten', async () => {
    for (const saved of [false, true]) for (const change of ['source', 'evidence', 'materializer', 'oracle', 'status']) {
      const fixture = make(), baseline = (saved ? owner(fixture) : fixture.initial).baseline;
      if (change === 'source') baseline.source = { repository: 'original', commit: HEAD, path: 'old.py' };
      if (change === 'evidence') baseline.evidence = { runId: 'original-test' };
      if (change === 'materializer') baseline.materializer = { status: 'completed', runId: null, result: { runPy } };
      if (change === 'oracle') baseline.oracleRunPy = runPy;
      if (change === 'status') baseline.status = 'complete';
      await refused(fixture, 'BASELINE_ARTIFACT_ALREADY_DECLARED');
    }
  });

  await declarationTest('strict-source and fixed Profile owners retain their original admission requirements', async () => {
    for (const change of ['strict-mode', 'strict-flag', 'fixed']) {
      const fixture = make(), mission = owner(fixture);
      if (change === 'strict-mode') mission.sourcePolicy.mode = 'agent-research-only';
      if (change === 'strict-flag') mission.sourcePolicy.strictZeroSource = true;
      if (change === 'fixed') mission.operatorProfile = structuredClone(fixedOperatorProfiles.find(row => row.iterationPolicy));
      await refused(fixture, 'BASELINE_ARTIFACT_DECLARATION_UNAVAILABLE');
    }
  });

  await declarationTest('exact UTF-8 digest, bounded nonempty bytes and the complete existing ABI are required', async () => {
    const wrongDigest = make(), wrongBody = wrongDigest.body(); wrongBody.independentArtifact.source.contentDigest = 'sha256:' + '0'.repeat(64);
    await refused(wrongDigest, 'BASELINE_ARTIFACT_SOURCE_MISMATCH', wrongBody);
    const wrongRevision = make(), revisionBody = wrongRevision.body(); revisionBody.independentArtifact.source.revisionKind = 'git-commit';
    await refused(wrongRevision, 'BASELINE_ARTIFACT_INPUT_INVALID', revisionBody);
    for (const text of ['', ' '.repeat(20), runPy + '# ' + '中'.repeat(67000),
      ...['get_inputs', 'run', 'reference', 'get_test_cases', 'get_benchmark_inputs'].map(name => runPy.replace('def ' + name + '(', 'def removed_' + name + '(')),
      'import subprocess\n' + runPy]) {
      const fixture = make(), body = fixture.body(); body.independentArtifact.runPy = text; body.independentArtifact.source.contentDigest = digest(text);
      await refused(fixture, 'BASELINE_ARTIFACT_INPUT_INVALID', body);
    }
  });
}
