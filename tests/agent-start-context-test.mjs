import assert from 'node:assert/strict';
import { createAgentCommands } from '../client-runtime/application/agent-commands.mjs';
import { semanticTestSpecDigest } from '../client-runtime/semantic-snapshot.mjs';
import { ROUND_BUDGET_MS } from '../client-runtime/round-budget-contract.mjs';

const epoch = Date.parse('2026-09-07T00:00:00.000Z');
let clock = epoch;
let version = 1;
let reads = 0;
let launches = 0;
let captured;
const state = {
  activeMissionId: 'mission-1', missions: [{ id: 'mission-1', projectId: 'project-1', goal: 'Optimize' }],
  iterationStats: { round: 0 }, runtimeEvents: [], agent: {},
};
// Bound host baseline envelope keeps this managed-port context retry feasible.
const spec = { schemaVersion: 'context-test-spec' };
const baselineSource = { kind: 'pytorch_reference', path: 'oracle.py' };
state.testMatrix = { environments: ['test-device'], testSpec: spec };
state.baseline = { status: 'complete', source: baselineSource, evidence: {
  status: 'complete', liveHardware: true, settled: true, comparisonUsable: true, environment: 'test-device',
  runId: 'baseline-run', testTaskId: 'baseline-task', completedAt: new Date(epoch).toISOString(),
  source: baselineSource, testSpecDigest: semanticTestSpecDigest(spec), materialization: {
    schemaVersion: 'operator-studio.baseline-materialization/v1', createdAt: new Date(epoch - 10000).toISOString(),
    source: baselineSource, testSpec: spec, validation: { ok: true },
  },
} };
const events = [];
const roundExperience = {
  preflightCollection: async () => { events.push('preflight'); },
  prepare: async ({ state, mission, roundId }) => {
    reads++;
    const existing = state.iterationStats.roundExperience;
    const context = existing?.roundId === roundId ? existing : { projectId: mission.projectId, missionId: mission.id, roundId, versions: { guidance: version } };
    state.iterationStats.roundExperience = structuredClone(context);
    return context;
  },
};
const command = createAgentCommands({
  agentRuntime: {
    describe: async () => ({ mode: 'codex-cli' }),
    startRun: async (input) => {
      launches++; captured = input; events.push('start');
      input.state.agent = { runId: 'run-' + launches, status: 'running', missionId: input.mission.id,
        runtimeKind: 'codex-cli', threadId: 'thread-1', workspace: input.workspace, resourceRelease: { confirmed: true } };
      return { handled: true, state: input.state };
    },
  },
  roundExperience, now: () => new Date(clock), isManagedWorkspaceRuntimeMode: () => true,
  resetMissionRunState: (value) => { value.agent = {}; value.stage = 'diagnosis'; value.knowledgeMaintenance = { status: 'idle' }; },
  createWorkspaceCheckpoint: async () => { events.push('checkpoint'); return { id: 'checkpoint' }; },
  appendRuntimeEvent: () => {},
}).runs;
const intent = await command.plan({ state });
const recorded = [];
const prepared = await command.prepare({
  state, body: { workspace: 'isolated-workspace' }, intent,
  recordIntent: async (value) => { recorded.push(structuredClone(value)); events.push('intent'); },
  runEffect: (effect) => effect(),
});
assert.deepEqual(events, ['preflight', 'intent', 'checkpoint', 'start']);
assert.ok(prepared.payload.agent.generationOrigin, 'observed origin belongs to the prepared result');
assert.equal(captured.experienceContext.versions.guidance, 1);
assert.equal(captured.resumeThreadId, null);
assert.equal(recorded[0].resumeThreadId, null);
assert.equal(captured.experienceContext.roundId, 'mission-1:round:1');
assert.equal(prepared.payload.roundBudget.startedAt, new Date(epoch).toISOString());
assert.equal(state.iterationStats.roundBudget, undefined, 'prepare cannot mutate persisted input');
version = 2; clock += 1000;
const replay = structuredClone(state);
command.apply(replay, prepared.payload);
assert.equal(replay.iterationStats.roundExperience.versions.guidance, 1);
assert.equal(replay.iterationStats.roundBudget.startedAt, intent.roundBudget.startedAt);
assert.equal(launches, 1, 'apply cannot relaunch an Agent');
const retryIntent = await command.plan({ state: replay });
assert.equal(retryIntent.roundBudget.startedAt, intent.roundBudget.startedAt);
await command.prepare({
  state: replay, body: { workspace: 'isolated-workspace' }, intent: recorded.at(-1),
  recordIntent: async () => {}, runEffect: (effect) => effect(),
});
assert.equal(captured.experienceContext.versions.guidance, 1, 'same-round re-entry keeps frozen versions');
assert.equal(captured.resumeThreadId, null, 'journal replay keeps the frozen first-start choice instead of selecting the current session');
clock = epoch + ROUND_BUDGET_MS;
await assert.rejects(() => command.plan({ state: replay }), { code: 'ROUND_BUDGET_EXCEEDED' });
const beforeLaunches = launches;
await assert.rejects(command.prepare({
  state, body: { workspace: 'isolated-workspace' }, intent,
  recordIntent: async () => {}, runEffect: (effect) => effect(),
}), { code: 'ROUND_BUDGET_EXCEEDED' });
assert.equal(launches, beforeLaunches);
assert.equal(reads, 2, 'expired round fails before retrieving a new experience context');
// A published/reverted Mission can settle before the legacy evidence counter increments.
// Only a fresh runs plan may allocate the next identity; prepare/apply reuse its intent.
const published = structuredClone(replay);
published.stage = 'published'; published.knowledgeMaintenance = { status: 'completed' };
published.decisionReview = { status: 'resolved', resolution: { outcome: 'reverted' } };
published.agent.status = 'completed';
published.iterationStats = { ...published.iterationStats, performanceRounds: 2, currentRoundCorrectnessAttempts: 3,
  roundBudget: { ...published.iterationStats.roundBudget, status: 'completed', completedAt: new Date(epoch + 5000).toISOString() } };
const publishedBytes = JSON.stringify(published);
clock = epoch + ROUND_BUDGET_MS + 1000;
const newIntent = await command.plan({ state: published });
assert.equal(newIntent.roundBudget.roundId, 'mission-1:round:2');
assert.equal(newIntent.roundBudget.startedAt, new Date(clock).toISOString());
assert.equal(JSON.stringify(published), publishedBytes, 'planning a new round cannot mutate or recount the settled Mission');
const newRecords = [];
const restarted = await command.prepare({ state: published, body: { workspace: 'isolated-workspace' }, intent: newIntent,
  recordIntent: async value => { newRecords.push(structuredClone(value)); }, runEffect: effect => effect() });
assert.equal(restarted.payload.roundBudget.status, 'active', 'the old published projection must not complete a new frozen active intent');
assert.equal(captured.experienceContext.roundId, newIntent.roundBudget.roundId);
assert.equal(captured.experienceContext.versions.guidance, 2, 'an admitted new round freezes a new experience context');
assert.equal(captured.resumeThreadId, 'thread-1', 'new manual round continues the established Mission conversation');
assert.equal(captured.resumeSourceRunId, published.agent.runId);
assert.equal(newRecords[0].resumeThreadId, 'thread-1');
assert.equal(restarted.payload.resumeSourceRunId, published.agent.runId);
const restartedState = structuredClone(published);
command.apply(restartedState, restarted.payload);
assert.equal(restartedState.stage, 'diagnosis');
assert.equal(restartedState.iterationStats.round, 0, 'manual new identity never changes evidence/performance/retry counters');
assert.equal(restartedState.iterationStats.performanceRounds, 2);
assert.equal(restartedState.iterationStats.currentRoundCorrectnessAttempts, 3);
assert.equal(restartedState.iterationStats.roundBudget.roundId, 'mission-1:round:2');
clock += 1000; version = 3;
assert.deepEqual((await command.plan({ state: restartedState })).roundBudget, newIntent.roundBudget, 'same-round retry keeps a manual round identity above the evidence counter');
const appliedLaunches = launches;
command.apply(restartedState, restarted.payload);
assert.equal(launches, appliedLaunches, 'prepared replay cannot launch or allocate another round');
assert.equal(restartedState.iterationStats.roundExperience.versions.guidance, 2);
assert.deepEqual(restartedState.iterationStats.roundBudget, newIntent.roundBudget);
clock = Date.parse(newIntent.roundBudget.deadlineAt);
const lateLaunches = launches;
await assert.rejects(command.prepare({ state: published, body: { workspace: 'isolated-workspace' }, intent: newRecords.at(-1),
  recordIntent: async () => {}, runEffect: effect => effect() }), { code: 'ROUND_BUDGET_EXCEEDED' });
assert.equal(launches, lateLaunches, 'expired active replay cannot borrow the old published state to renew its deadline');
clock = epoch;
roundExperience.preflightCollection = async () => { throw new Error('environment preflight failed'); };
const beforeFailure = { launches, reads, events: events.length };
await assert.rejects(command.prepare({ state, body: { workspace: 'isolated-workspace' }, intent,
  recordIntent: async () => { throw Error('must not persist new intent'); }, runEffect: (effect) => effect() }),
  /environment preflight failed/);
assert.deepEqual({ launches, reads, events: events.length }, beforeFailure);
roundExperience.preflightCollection = async () => { clock += 10; };
const limitedState = { ...state, missionBudgetMs: 10, missionBudgetStartedAt: new Date(epoch).toISOString() };
await assert.rejects(command.prepare({ state: limitedState, body: { workspace: 'isolated-workspace' }, intent,
  recordIntent: async () => { throw Error('must not persist new intent'); }, runEffect: (effect) => effect() }),
  (error) => error.code === 'GENERATION_START_BUDGET_INSUFFICIENT' && error.details.providerStarted === false);
assert.deepEqual({ launches, reads, events: events.length }, beforeFailure);
console.log('[agent-start-context] first/manual-settled runs freeze distinct contexts; replay/retry cannot refresh deadlines or counters; failed preflight blocks dispatch');

// No round or effects are admitted when the original Mission cannot fit a cycle.
const tooLate = structuredClone(state);
tooLate.missionBudgetMs = 4602; tooLate.missionBudgetStartedAt = new Date(clock).toISOString();
const beforeTooLate = JSON.stringify(tooLate);
await assert.rejects(command.plan({state:tooLate}), error => error.code === 'GENERATION_START_BUDGET_INSUFFICIENT'
  && error.details.basis === 'agent-cap-plus-bound-baseline-envelope');
assert.equal(JSON.stringify(tooLate),beforeTooLate);
assert.equal(launches,beforeFailure.launches);
console.log('[agent-start-context] live-mode short budget rejects before round intent/provider; original input is unchanged');

// Actual managed Runtime + real Git source capture + real prompt renderer.
// Provider transport is a CPU port; no CLI, model, network or operator executes.
{
  const fs = await import('node:fs/promises');
  const os = await import('node:os');
  const path = await import('node:path');
  const { execFile } = await import('node:child_process');
  const { promisify } = await import('node:util');
  const { createAgentRuntime } = await import('../client-runtime/agent-runtime.mjs');
  const { createExperienceRepository } = await import('../client-runtime/experience-repository.mjs');
  const { createExperienceService } = await import('../client-runtime/application/experience-service.mjs');
  const { inspectPreProviderStartupFailure } = await import('../client-runtime/generation-preparation.mjs');
  const { ensureRoundBudgetStarted } = await import('../client-runtime/round-budget-contract.mjs');
  const { contentDigest } = await import('../client-runtime/execution-package-contract.mjs');
  const { workspaceManager, copyWorkspaceSnapshot } = await import('../client-runtime/workspace-manager.mjs');
  const { createCommandJournal, executeCommand, reconcileCommandJournal, hashKey } = await import('../client-runtime/command-journal.mjs');
  const temporaryParent = await fs.realpath(path.resolve(os.tmpdir()));
  const fixtureRoot = await fs.mkdtemp(path.join(temporaryParent, 'operator-startup-render-proof-'));
  const git = promisify(execFile);
  const source = 'def run(inputs):\n    return inputs\n';
  const make = async (name, { malformed = true, missingSource = false } = {}) => {
    const workspace = path.join(fixtureRoot, name), bridgeDir = path.join(fixtureRoot, name + '-bridge');
    await fs.mkdir(workspace);
    await git('git', ['init', '-q'], { cwd: workspace });
    await fs.writeFile(path.join(workspace, 'run.py'), source);
    await git('git', ['add', '--', 'run.py'], { cwd: workspace });
    await git('git', ['-c', 'user.name=Startup CPU fixture', '-c', 'user.email=startup@test.invalid',
      'commit', '-qm', 'original source'], { cwd: workspace });
    if (missingSource) await fs.rm(path.join(workspace, 'run.py'));
    const originalClock = new Date().toISOString();
    const matrix = { environments: ['CPU'], correctnessCases: 2, warmup: 2, repeats: 3,
      testSpec: { schemaVersion: 'operator-studio.test-spec/v1',
        correctness: { requestedCases: 2, requiredCategories: ['minimal', 'boundary'], atol: 0, rtol: 0,
          tensors: { inputs: [{ name: 'x', dtype: 'float64', shape: ['N'] }], ...(malformed ? { outputs: null } : {}) } },
        benchmark: { requiredProfiles: ['primary'], primaryProfile: 'primary', warmup: 2, repeats: 3 } } };
    const mission = { id: 'MIS_STARTUP_' + name, projectId: 'PRJ_STARTUP', goal: 'Keep the exact original source contract.',
      hardware: ['CPU'], implementation: { id: 'pytorch-python' }, semanticSnapshot: { digest: contentDigest('frozen-' + name) },
      testMatrix: matrix, missionBudgetMs: 2400000, missionBudgetStartedAt: originalClock,
      missionPaused: true, workflowRecovery: { worktree: { path: workspace } } };
    const runtimeState = { activeMissionId: mission.id, activeProjectId: mission.projectId, missions: [mission],
      missionPaused: true, missionBudgetMs: 2400000, missionBudgetStartedAt: originalClock,
      testMatrix: matrix, iterationStats: { round: 0, loopStatus: 'running' }, agent: { status: 'idle', runId: null },
      baseline: { status: 'missing' }, runtimeEvents: [], runHistory: [], candidateEvaluations: [],
      workflowRecovery: { worktree: { path: workspace } } };
    ensureRoundBudgetStarted(runtimeState, { nowMs: Date.now() });
    let providerStarts = 0, providerInput;
    const options = { mode: 'codex-cli', bridgeDir, mainAgentBudgetMs: 1000, codexClient: {
      describe: async () => ({ installed: true, loggedIn: true, version: 'CPU fixture' }),
      start: async input => { providerStarts++; providerInput = input; return { runId: input.runId, threadId: 'fixture-thread',
        workspace, status: 'running', startedAt: new Date().toISOString() }; },
    } };
    const runtime = createAgentRuntime(options);
    const binding = { commandId: 'cmd_startup_' + name, effectId: 'effect_startup_' + name,
      missionId: mission.id, projectId: mission.projectId, roundId: runtimeState.iterationStats.roundBudget.roundId,
      semanticDigest: mission.semanticSnapshot.digest, sourceRunId: null, missionBudgetStartedAt: originalClock, workspace };
    return { runtime, options, state: runtimeState, mission, workspace, bridgeDir, binding,
      providerStarts: () => providerStarts, providerInput: () => providerInput };
  };
  const rejectedRender = async (fixture, binding = fixture.binding) => {
    const before = structuredClone(fixture.state);
    let caught;
    try { await fixture.runtime.startRun({ state: fixture.state, mission: fixture.mission, workspace: fixture.workspace,
      goal: fixture.mission.goal, startupCommandBinding: binding }); }
    catch (error) { caught = error; }
    assert.ok(caught instanceof TypeError, 'The actual malformed explicit outputs reaches the real renderer');
    assert.match(caught.stack, /testSpecAgentInstruction/);
    assert.equal(caught.cause, undefined);
    assert.equal(fixture.providerStarts(), 0);
    assert.deepEqual(fixture.state, before, 'A render failure preserves the paused input and original clocks');
    const audits = await fs.readdir(path.join(fixture.bridgeDir, 'prompt-audits')).catch(error => {
      if (error.code === 'ENOENT') return []; throw error;
    });
    assert.deepEqual(audits, [], 'No pre-send audit is written at this earlier closed boundary');
    return caught;
  };
  try {
    const fixture = await make('BOUND');
    const error = await rejectedRender(fixture), originalStack = error.stack;
    const observation = inspectPreProviderStartupFailure(error, fixture.binding);
    assert.equal(observation.schemaVersion, 'operator-studio.pre-provider-startup-failure/v1');
    assert.equal(observation.phase, 'prompt-render'); assert.equal(observation.providerStarted, false);
    assert.ok(observation.attemptId.startsWith('codex_'));
    assert.notEqual(observation.attemptId, fixture.state.agent.runId);
    assert.ok(observation.workspaceDigest); assert.ok(observation.sourceSetDigest);
    assert.equal(error.stack, originalStack, 'Inspection preserves the original stack');
    assert.equal(inspectPreProviderStartupFailure(Object.assign(new Error(error.message), JSON.parse(JSON.stringify(error))), fixture.binding), null);
    for (const key of Object.keys(fixture.binding)) {
      const wrong = { ...fixture.binding, [key]: fixture.binding[key] === null ? 'foreign' : String(fixture.binding[key]) + '-foreign' };
      assert.equal(inspectPreProviderStartupFailure(error, wrong), null, 'Wrong original binding rejects: ' + key);
    }
    const verify = observation => fixture.runtime.verifyStartupFailure({ state: fixture.state, mission: fixture.mission, observation });
    const indexBefore = await fs.readFile(path.join(fixture.workspace, '.git/index'));
    assert.equal(await verify(observation), true);
    assert.deepEqual(await fs.readFile(path.join(fixture.workspace, '.git/index')), indexBefore, 'Source verification does not refresh the index');
    const initialState = structuredClone(fixture.state), admittedBudget = structuredClone(initialState.iterationStats.roundBudget);
    delete initialState.iterationStats.roundBudget;
    const initialBefore = structuredClone(initialState);
    assert.equal(await fixture.runtime.verifyStartupFailure({ state: initialState, mission: initialState.missions[0], observation }), false,
      'An original first-start state alone cannot invent the admitted clock');
    assert.equal(await fixture.runtime.verifyStartupFailure({ state: initialState, mission: initialState.missions[0], observation,
      roundBudget: admittedBudget }), true, 'The genuine admitted frozen clock can verify against the unchanged original state');
    for (const invalidBudget of [null, { ...admittedBudget, status: 'completed' }, { ...admittedBudget, status: 'expired' },
      { ...admittedBudget, roundId: 'MIS_FOREIGN:round:1' }, { ...admittedBudget, roundNumber: 0 },
      { ...admittedBudget, startedAt: 'unknown' }, { ...admittedBudget, deadlineAt: new Date(Date.parse(admittedBudget.deadlineAt) + 1).toISOString() },
      { ...admittedBudget, budgetMs: admittedBudget.budgetMs + 1 }]) {
      assert.equal(await fixture.runtime.verifyStartupFailure({ state: initialState, mission: initialState.missions[0], observation,
        roundBudget: invalidBudget }), false, 'Invalid or nonactive frozen clock cannot authorize source verification');
    }
    assert.deepEqual(initialState, initialBefore, 'Frozen-budget verification does not install a clock or mutate the original state');
    assert.deepEqual(fixture.state.iterationStats.roundBudget, admittedBudget, 'The original admitted deadline is unchanged');
    for (const key of ['missionId', 'projectId', 'roundId', 'semanticDigest', 'sourceRunId', 'missionBudgetStartedAt', 'workspace', 'workspaceDigest', 'sourceSetDigest']) {
      const wrong = { ...observation, [key]: observation[key] === null ? 'foreign' : String(observation[key]) + '-foreign' };
      assert.equal(await verify(wrong), false, 'Source/state verification rejects conflict: ' + key);
    }
    const pending = structuredClone(fixture.state);
    pending.workflowRecovery.resourceRelease = { confirmed: false, status: 'unconfirmed', resources: [] };
    assert.equal(await fixture.runtime.verifyStartupFailure({ state: pending, mission: pending.missions[0], observation }), false);
    await fs.writeFile(path.join(fixture.workspace, 'run.py'), source + '# changed after original failure\n');
    assert.equal(await verify(observation), false);
    await fs.writeFile(path.join(fixture.workspace, 'run.py'), source);
    await fs.writeFile(path.join(fixture.workspace, 'extra.py'), 'VALUE = 1\n');
    assert.equal(await verify(observation), false, 'A new untracked source cannot hide behind an unchanged tracked Diff');
    await fs.rm(path.join(fixture.workspace, 'extra.py'));
    assert.equal(await createAgentRuntime(fixture.options).verifyStartupFailure({ state: fixture.state, mission: fixture.mission,
      observation: JSON.parse(JSON.stringify(observation)) }), true, 'A previously prepared observation can revalidate source after Runtime restart');
    assert.equal(inspectPreProviderStartupFailure(new Error(error.message), fixture.binding), null, 'Revalidation does not mint an original Error brand');

    // Compose the actual Runtime producer, command consumer and durable journal.
    // First-start admission freezes the budget in intent, not the original state.
    for (const failurePhase of ['prompt-render', 'planning-context']) {
    const journalFixture = await make(failurePhase === 'prompt-render' ? 'JOURNAL' : 'PLANNING',
      { malformed: failurePhase === 'prompt-render' });
    if (failurePhase === 'planning-context') {
      journalFixture.mission.iterationPolicy = { kind: 'agent-directed-v1', scheduling: 'async', maxInFlight: 2 };
      const records = Array.from({ length: 17 }, (_, index) => ({
        sourceRunId: 'prior-' + (index + 1), originalRoundBudget: { roundNumber: index + 1 },
        manifestDigest: contentDigest('original manifest ' + index), candidateId: 'candidate-' + index,
        status: index === 16 ? 'frozen' : 'settled',
        frozenCandidate: { missionId: journalFixture.mission.id },
        benchmark: index === 16 ? { status: 'running', testTaskId: 'immutable-inflight-test',
          resourceRelease: { confirmed: false, status: 'active' } } : { status: 'failed' },
        ...(index < 16 ? { pendingFeedback: { missionId: journalFixture.mission.id,
          sourceRunId: 'prior-' + (index + 1), status: 'ready', source: 'preparation', taskId: null,
          manifestDigest: contentDigest('original manifest ' + index), outcome: null },
        pendingTest: { preparationDiagnostic: { error: { code: 'ORIGINAL_BUILD_FAILURE',
          message: index < 4 ? 'Original compiler diagnostic. '.repeat(250) : 'Original failure retained.' } } } } : {}),
      }));
      journalFixture.state.agent = { status: 'completed', runId: 'prior-17', resourceRelease: { confirmed: true } };
      journalFixture.state.iterationStats = { round: 16, loopStatus: 'running', candidateRuns: records };
      ensureRoundBudgetStarted(journalFixture.state, { nowMs: Date.now() });
      assert.equal(journalFixture.state.iterationStats.roundBudget.roundNumber, 17);
      await fs.mkdir(journalFixture.bridgeDir, { recursive: true });
      await fs.writeFile(path.join(journalFixture.bridgeDir, 'public-evidence'), 'injected directory publication failure');
    }
    const oldRound = structuredClone(journalFixture.state.iterationStats.roundBudget);
    if (failurePhase === 'prompt-render')
    delete journalFixture.state.iterationStats.roundBudget;
    const persistedOriginal = structuredClone(journalFixture.state);
    const calls = { checkpoints: 0, restores: 0, resets: 0 };
    const registryFor = (runtime, now = () => new Date()) => createAgentCommands({ agentRuntime: runtime, hashKey,
      now, isManagedWorkspaceRuntimeMode: mode => mode === 'codex-cli',
      resetMissionRunState: value => { calls.resets++; value.agent = { status: 'idle', runId: null }; value.stage = 'diagnosis'; },
      restoreReferenceStart: async () => { calls.restores++; return {
        selection: { status: 'unavailable', reason: 'no_complete_bound_reference_candidate' }, restored: false, verified: false }; },
      createWorkspaceCheckpoint: async (missionId, stage) => {
        calls.checkpoints++;
        const manifest = await workspaceManager.captureDiff(journalFixture.workspace);
        const checkpointPath = path.join(journalFixture.bridgeDir, 'actual-source-checkpoint');
        await fs.mkdir(journalFixture.bridgeDir, { recursive: true });
        await copyWorkspaceSnapshot(journalFixture.workspace, checkpointPath);
        assert.equal(await fs.readFile(path.join(checkpointPath, 'run.py'), 'utf8'), source);
        return { id: 'cp_startup_journal', missionId, stage, path: checkpointPath, createdAt: new Date().toISOString(),
          stableDigest: manifest.digest, stableChangedFiles: manifest.changedFiles };
      },
      appendRuntimeEvent: () => {},
    });
    const journal = createCommandJournal({ filePath: path.join(journalFixture.bridgeDir, 'startup-command-journal.jsonl') });
    const registry = registryFor(journalFixture.runtime);
    await assert.rejects(executeCommand({ state: structuredClone(persistedOriginal), type: 'runs',
      body: { workspace: journalFixture.workspace }, registry, journal,
      saveState: async () => { throw new Error('injected startup snapshot commit failure'); } }), /injected startup snapshot commit failure/);
    const [entry] = await journal.readAll();
    assert.equal(entry.status, 'prepared'); assert.equal(entry.effectStarted, true);
    assert.equal(entry.payload.preparationFailure.phase, 'agent-startup');
    assert.equal(entry.payload.preparationFailure.startupSettlement.observation.phase, failurePhase);
    assert.equal(entry.payload.preparationFailure.providerStarted, false);
    assert.equal(entry.result.runId, null); assert.equal(Object.hasOwn(entry.payload, 'runId'), false);
    assert.deepEqual(entry.payload.roundBudget, entry.intent.roundBudget);
    assert.equal(journalFixture.providerStarts(), 0);
    assert.deepEqual(calls, { checkpoints: 1, restores: 1, resets: 1 });
    assert.deepEqual(journalFixture.state, persistedOriginal, 'The failed commit cannot mutate the original persisted first-start state');
    if (failurePhase === 'planning-context') {
      assert.ok(['EEXIST', 'ENOTDIR'].includes(entry.payload.preparationFailure.error.code));
      assert.equal(entry.intent.generationSnapshot.knownFeedback.length, 16);
      assert.equal(entry.intent.roundBudget.roundNumber, 18);
      assert.deepEqual(persistedOriginal.iterationStats.roundBudget, oldRound);
      const pending = structuredClone(persistedOriginal);
      pending.iterationStats.candidateRuns.at(-1).benchmark.resourceRelease = { confirmed: false, status: 'quarantined' };
      assert.equal(await journalFixture.runtime.verifyStartupFailure({ state: pending, mission: pending.missions[0],
        observation: entry.payload.preparationFailure.startupSettlement.observation, roundBudget: entry.intent.roundBudget }), false);
      pending.iterationStats.candidateRuns.at(-1).benchmark.resourceRelease = { confirmed: false, status: 'active' };
      pending.iterationStats.candidateRuns.at(-1).frozenCandidate.missionId = 'foreign-mission';
      assert.equal(await journalFixture.runtime.verifyStartupFailure({ state: pending, mission: pending.missions[0],
        observation: entry.payload.preparationFailure.startupSettlement.observation, roundBudget: entry.intent.roundBudget }), false);
    } else assert.equal(persistedOriginal.iterationStats.roundBudget, undefined);
    const wrongClockIntent = structuredClone(entry.intent);
    wrongClockIntent.roundBudget.deadlineAt = new Date(Date.parse(wrongClockIntent.roundBudget.deadlineAt) + 1).toISOString();
    await assert.rejects(registry.runs.validateApply({ state: persistedOriginal, payload: entry.payload,
      commandId: entry.commandId, effectId: entry.effectId, intent: wrongClockIntent }), { code: 'AGENT_STARTUP_SETTLEMENT_INVALID' });
    const replayRegistry = registryFor(createAgentRuntime(journalFixture.options));
    const recovered = await reconcileCommandJournal(structuredClone(persistedOriginal), { journal, registry: replayRegistry });
    assert.deepEqual(recovered.blocked, []); assert.deepEqual(recovered.replayed, [entry.seq]);
    assert.deepEqual(calls, { checkpoints: 1, restores: 1, resets: 1 }, 'Prepared replay repeats no preparation effects');
    assert.equal(journalFixture.providerStarts(), 0);
    assert.equal(recovered.state.agent.runId, persistedOriginal.agent.runId); assert.equal(recovered.state.missionPaused, true);
    assert.equal(recovered.state.missionBudgetStartedAt, persistedOriginal.missionBudgetStartedAt);
    assert.deepEqual(recovered.state.iterationStats.roundBudget, entry.intent.roundBudget, 'Replay retains the exact admitted deadline');
    assert.deepEqual(persistedOriginal, journalFixture.state, 'Read-only replay leaves the original state and clock untouched');
    assert.deepEqual(recovered.state.iterationStats.candidateRuns, persistedOriginal.iterationStats.candidateRuns,
      'Startup failure does not consume feedback or alter the independent test');
    if (failurePhase === 'planning-context') {
      const resumed = structuredClone(recovered.state);
      resumed.missionPaused = resumed.missions[0].missionPaused = false;
      const later = Date.parse(entry.intent.roundBudget.startedAt) + 60_000;
      const resumeRegistry = registryFor(journalFixture.runtime, () => new Date(later));
      assert.deepEqual((await resumeRegistry.runs.plan({ state: resumed })).roundBudget, entry.intent.roundBudget,
        'An explicit later preparation cannot renew the failed generation clock');
      const expiredRegistry = registryFor(journalFixture.runtime, () => new Date(entry.intent.roundBudget.deadlineAt));
      await assert.rejects(expiredRegistry.runs.plan({ state: resumed }), { code: 'ROUND_BUDGET_EXCEEDED' });
      assert.equal(journalFixture.providerStarts(), 0);
      await fs.rm(path.join(journalFixture.bridgeDir, 'public-evidence'));
      const layered = await resumeRegistry.runs.prepare({ state: resumed, body: { workspace: journalFixture.workspace },
        intent: entry.intent, recordIntent: async () => {}, runEffect: effect => effect() });
      assert.equal(journalFixture.providerStarts(), 1);
      assert.deepEqual(layered.payload.roundBudget, entry.intent.roundBudget);
      const catalog = layered.payload.agent.planningContext;
      assert.ok(Buffer.byteLength(JSON.stringify(catalog)) < 32768);
      const index = catalog.generationSnapshot.evidenceIndex;
      assert.equal(index.feedbackCount, 16);
      assert.equal(index.pendingCount, 1);
      const evidenceDir = path.dirname(index.path);
      assert.deepEqual(journalFixture.providerInput().readOnlyDirectories, [evidenceDir]);
      assert.deepEqual(journalFixture.providerInput().additionalDirectories, [journalFixture.workspace]);
      const detail = JSON.parse(await fs.readFile(path.join(evidenceDir, 'feedback-1.json'), 'utf8'));
      assert.ok(JSON.stringify(detail).includes('Original compiler diagnostic. '.repeat(250)), 'Full error stays in its frozen file');
      const promptAudit = JSON.parse(await fs.readFile(path.join(journalFixture.bridgeDir, 'prompt-audits', layered.payload.agent.runId + '.json'), 'utf8'));
      assert.equal(promptAudit.promptMode, 'agent-directed-index');
      assert.ok(!promptAudit.prompt.includes('Original compiler diagnostic. '.repeat(250)));
      assert.ok(promptAudit.prompt.includes(index.path.replaceAll('\\', '\\\\')));
      const { verifyGenerationEvidence } = await import('../client-runtime/agent-runtime/evidence-files.mjs');
      const identity = { bridgeDir: journalFixture.bridgeDir, missionId: journalFixture.mission.id, roundId: index.roundId };
      assert.deepEqual(await verifyGenerationEvidence(index, identity), index);
      await fs.appendFile(path.join(evidenceDir, 'feedback-1.json'), 'changed');
      await assert.rejects(verifyGenerationEvidence(index, identity), { code: 'GENERATION_EVIDENCE_CHANGED' });
    }
    console.log('[agent-start-context] actual Runtime/consumer/durable journal first-start failure and prepared restart replay passed (CPU Provider port)');
    }

  // PREPARED, NOT RUN. Insert inside the existing managed-Runtime try block of
// tests/agent-start-context-test.mjs immediately before const unbound = await make('UNBOUND').
// Reuses make(), real Workspace/Git capture, actual Runtime and CPU codexClient port.
// No CLI, model, queue or hardware is started by these cases.
{
  const fsPromises = (await import('node:fs/promises')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  for (const { name, remaining, cap, auditDelay, shouldStart } of [
    { name: 'RESERVE_NINE', remaining: 540000, cap: 600000, auditDelay: 0, shouldStart: true },
    { name: 'RESERVE_FOUR', remaining: 240000, cap: 600000, auditDelay: 0, shouldStart: false },
    { name: 'RESERVE_FINAL_RECHECK', remaining: 540000, cap: 60000, auditDelay: 30000, shouldStart: true },
  ]) {
    const fixture = await make(name, { malformed: false });
    fixture.mission.executionMode = 'generate-only';
    fixture.mission.iterationPolicy = { kind: 'agent-directed-v1', scheduling: 'async', maxInFlight: 2 };
    const realNow = Date.now, originalWriteFile = fsPromises.writeFile;
    let nowMs = realNow(), auditWrites = 0;
    const startMs = nowMs;
    fixture.state.missionBudgetStartedAt = fixture.mission.missionBudgetStartedAt = new Date(startMs - 1000).toISOString();
    fixture.binding.missionBudgetStartedAt = fixture.state.missionBudgetStartedAt;
    delete fixture.state.iterationStats.roundBudget;
    ensureRoundBudgetStarted(fixture.state, { nowMs: startMs - (ROUND_BUDGET_MS - remaining) });
    fixture.binding.roundId = fixture.state.iterationStats.roundBudget.roundId;
    const originalRound = structuredClone(fixture.state.iterationStats.roundBudget);
    const originalMissionStart = fixture.state.missionBudgetStartedAt;
    const expectedDeadline = new Date(startMs + Math.min(cap, remaining - 300000)).toISOString();
    const runtime = createAgentRuntime({ ...fixture.options, mainAgentBudgetMs: cap });
    try {
      Date.now = () => nowMs;
      fsPromises.writeFile = async (...args) => {
        const result = await originalWriteFile(...args);
        const name = String(args[0]).replaceAll('\\', '/');
        if (name.includes('/prompt-audits/') && name.endsWith('.tmp')) {
          auditWrites++;
          nowMs += auditDelay;
        }
        return result;
      };
      syncBuiltinESMExports();
      const start = () => runtime.startRun({ state: fixture.state, mission: fixture.mission,
        workspace: fixture.workspace, goal: fixture.mission.goal, startupCommandBinding: fixture.binding,
        generationSnapshot: { knownFeedback: [], pendingCandidates: [] } });
      if (!shouldStart) {
        await assert.rejects(start, { code: 'GENERATION_START_BUDGET_INSUFFICIENT' });
        assert.equal(fixture.providerStarts(), 0, 'No CPU Provider effect when the full reserve cannot fit');
      } else {
        await start();
        assert.equal(fixture.providerStarts(), 1);
        assert.equal(auditWrites, 1);
        const input = fixture.providerInput();
        assert.equal(input.executionDeadlineAt, expectedDeadline, 'Actual Provider receives the original frozen reserve-aware deadline');
        assert.equal(fixture.state.agent.executionDeadlineAt, expectedDeadline);
        const hostControlLine = input.goal.split('\n').find(line => line.startsWith('HOST ROUND CONTROL (JSON): '));
        const control = JSON.parse(hostControlLine.slice('HOST ROUND CONTROL (JSON): '.length));
        assert.equal(control.executionDeadlineAt, expectedDeadline, 'Prompt and Provider agree on the same absolute cutoff');
        assert.equal(control.remainingAgentMs, Math.min(cap, remaining - 300000));
        if (input.candidateTools) assert.equal(input.candidateTools.deadlineAt, expectedDeadline);
        if (auditDelay) {
          assert.equal(nowMs, startMs + auditDelay);
          assert.equal(Date.parse(input.executionDeadlineAt) - nowMs, cap - auditDelay,
            'The final budget recheck after slow audit must not restart the configured Agent cap');
        }
      }
      assert.deepEqual(fixture.state.iterationStats.roundBudget, originalRound);
      assert.equal(fixture.state.missionBudgetStartedAt, originalMissionStart);
    } finally {
      Date.now = realNow;
      fsPromises.writeFile = originalWriteFile;
      syncBuiltinESMExports();
    }
  }
}

// PREPARED, NOT RUN. Insert inside tests/agent-start-context-test.mjs's existing
// managed-Runtime try block, before const unbound = await make('UNBOUND').
// Uses make(), actual Git/Workspace source checks, production runs command and
// durable journal with only the existing CPU Provider port. No model/device.
{
  const fixture = await make('BUDGET_JOURNAL', { malformed: false });
  fixture.mission.iterationPolicy = { kind: 'agent-directed-v1', scheduling: 'async', maxInFlight: 2 };
  // Keep this fixture's existing iterate label: directed scheduling owns the
  // reserve. This avoids adding a second fake semantic-freeze fixture.
  const fsPromises = (await import('node:fs/promises')).default;
  const { syncBuiltinESMExports } = await import('node:module');
  const realNow = Date.now, originalWriteFile = fsPromises.writeFile;
  let nowMs = realNow(), auditWrites = 0;
  const clockStart = new Date(nowMs - 1000).toISOString();
  fixture.state.missionBudgetStartedAt = fixture.mission.missionBudgetStartedAt = clockStart;
  fixture.state.missionBudgetMs = fixture.mission.missionBudgetMs = 541000;
  delete fixture.state.iterationStats.roundBudget;
  const original = structuredClone(fixture.state), calls = { resets: 0, restores: 0, checkpoints: 0 };
  const runtime = createAgentRuntime({ ...fixture.options, mainAgentBudgetMs: 600000 });
  const registry = createAgentCommands({ agentRuntime: runtime, hashKey, now: () => new Date(nowMs),
    isManagedWorkspaceRuntimeMode: mode => mode === 'codex-cli',
    resetMissionRunState: value => { calls.resets++; value.agent = { status: 'idle', runId: null }; value.stage = 'diagnosis'; },
    restoreReferenceStart: async () => { calls.restores++; return {
      selection: { status: 'unavailable', reason: 'no_complete_bound_reference_candidate' }, restored: false, verified: false }; },
    createWorkspaceCheckpoint: async (missionId, stage) => {
      calls.checkpoints++;
      const captured = await workspaceManager.captureDiff(fixture.workspace);
      const checkpointPath = path.join(fixture.bridgeDir, 'budget-original-checkpoint');
      await fs.mkdir(fixture.bridgeDir, { recursive: true });
      await copyWorkspaceSnapshot(fixture.workspace, checkpointPath);
      return { id: 'cp_budget_journal', missionId, stage, path: checkpointPath,
        createdAt: new Date(nowMs).toISOString(), stableDigest: captured.digest, stableChangedFiles: captured.changedFiles };
    },
    appendRuntimeEvent: () => {},
  });
  const journal = createCommandJournal({ filePath: path.join(fixture.bridgeDir, 'budget-command-journal.jsonl') });
  try {
    Date.now = () => nowMs;
    fsPromises.writeFile = async (...args) => {
      const result = await originalWriteFile(...args);
      const file = String(args[0]).replaceAll('\\', '/');
      if (file.includes('/prompt-audits/') && file.endsWith('.tmp')) {
        auditWrites++;
        nowMs += 241000; // Leaves 299s: original Mission lives, but its 300s reserve cannot fit.
      }
      return result;
    };
    syncBuiltinESMExports();
    await assert.rejects(executeCommand({ state: structuredClone(original), type: 'runs',
      body: { workspace: fixture.workspace }, registry, journal,
      saveState: async () => { throw new Error('injected budget snapshot commit failure'); } }),
    /injected budget snapshot commit failure/);
    const [entry] = await journal.readAll();
    assert.equal(auditWrites, 1); assert.equal(fixture.providerStarts(), 0);
    assert.equal(entry.status, 'prepared'); assert.equal(entry.effectStarted, true);
    assert.equal(entry.payload.preparationFailure.phase, 'agent-startup');
    assert.equal(entry.payload.preparationFailure.error.code, 'GENERATION_START_BUDGET_INSUFFICIENT');
    assert.equal(entry.payload.preparationFailure.startupSettlement.observation.phase, 'budget-admission');
    assert.equal(entry.payload.preparationFailure.providerStarted, false);
    assert.equal(entry.result.runId, null);
    assert.deepEqual(entry.payload.roundBudget, entry.intent.roundBudget);
    const beforeReplay = structuredClone(calls);
    const recovered = await reconcileCommandJournal(structuredClone(original), { journal, registry });
    assert.deepEqual(recovered.blocked, [], 'Trusted budget failure replays as prepared settlement, not unknown Provider effect');
    assert.deepEqual(recovered.replayed, [entry.seq]);
    assert.deepEqual(calls, beforeReplay); assert.equal(fixture.providerStarts(), 0);
    assert.equal(recovered.state.missionPaused, true);
    assert.equal(recovered.state.iterationStats.generationPreparationFailure.startupSettlement.observation.phase, 'budget-admission');
    assert.equal(recovered.state.missionBudgetStartedAt, clockStart);
    assert.deepEqual(recovered.state.iterationStats.roundBudget, entry.intent.roundBudget);
    assert.deepEqual(fixture.state, original, 'The prepared-failure proof does not rewrite the original first-start state');
  } finally {
    Date.now = realNow;
    fsPromises.writeFile = originalWriteFile;
    syncBuiltinESMExports();
  }
}

  const unbound = await make('UNBOUND');
    assert.equal(inspectPreProviderStartupFailure(await rejectedRender(unbound, null), unbound.binding), null);
    const wrongIdentity = await make('WRONG');
    assert.equal(inspectPreProviderStartupFailure(await rejectedRender(wrongIdentity,
      { ...wrongIdentity.binding, missionId: 'MIS_FOREIGN' }), wrongIdentity.binding), null);
    const missingSource = await make('MISSING', { missingSource: true });
    assert.equal(inspectPreProviderStartupFailure(await rejectedRender(missingSource), missingSource.binding), null);
    const normal = await make('NORMAL', { malformed: false });
    const normalClock = normal.state.missionBudgetStartedAt, normalRound = structuredClone(normal.state.iterationStats.roundBudget);
    const experience = createExperienceService({ repository: createExperienceRepository({ rootDir: path.join(normal.bridgeDir, 'experiences') }),
      now: () => new Date().toISOString(), createId: () => 'STARTUP_DECLARATION_GUIDANCE' });
    const guidance = (await experience.create({ projectId: normal.mission.projectId,
      title: 'CPU declaration contract fixture', content: 'Advice only; do not claim source adoption without original proof.', author: 'CPU fixture' })).experience;
    const selected = await experience.retrieveWithSelection({ projectId: normal.mission.projectId, missionId: normal.mission.id,
      roundId: normalRound.roundId, scope: { hardware: ['cpu'] } });
    await normal.runtime.startRun({ state: normal.state, mission: normal.mission, workspace: normal.workspace,
      goal: normal.mission.goal, startupCommandBinding: normal.binding, experienceContext: selected.context });
    assert.equal(normal.providerStarts(), 1); assert.ok(normal.state.agent.runId);
    assert.equal(normal.state.missionBudgetStartedAt, normalClock); assert.deepEqual(normal.state.iterationStats.roundBudget, normalRound);
    assert.equal((await fs.readdir(path.join(normal.bridgeDir, 'prompt-audits'))).filter(name => name.endsWith('.json')).length, 1);
    assert.equal(normal.state.agent.planningContext.knowledgeCatalog.dispositionRequired, true);
    assert.deepEqual(normal.state.agent.planningContext.knowledgeCatalog.items.map(({ id, version }) => ({ id, version })),
      [{ id: guidance.id, version: guidance.version }]);
    const audit = JSON.parse(await fs.readFile(path.join(normal.bridgeDir, 'prompt-audits', normal.state.agent.runId + '.json'), 'utf8'));
    assert.match(audit.prompt, /requires an explicit disposition for EVERY exact catalog id\/version/);
    assert.match(audit.prompt, /empty knowledgeUse with all catalog entries explicitly not used is valid/);
    assert.match(audit.prompt, /FORMAT EXAMPLE ONLY/);
    console.log('[agent-start-context] real render-only failure brand, exact read-only source/release binding, forgery refusal and unchanged normal start passed (CPU Provider port)');
  } finally {
    assert.equal(path.dirname(fixtureRoot), temporaryParent);
    assert.ok(path.basename(fixtureRoot).startsWith('operator-startup-render-proof-'));
    await fs.rm(fixtureRoot, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
}
