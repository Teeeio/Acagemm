import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createCommandJournal, executeCommand, reconcileCommandJournal, hashKey } from '../client-runtime/command-journal.mjs';
import { createExperimentIdentity, captureGenerationOrigin, freezeGenerationOrigin, elapsedObservation, generationTimings, testTimings } from '../client-runtime/generation-origin.mjs';
import { createAgentCommands } from '../client-runtime/application/agent-commands.mjs';
import { createAgentRoundService } from '../client-runtime/application/agent-round-service.mjs';
import { retrieveExperienceContext, emptyExperienceStore } from '../client-runtime/experience-contract.mjs';
import { createMissionProjectState } from '../client-runtime/mission-project-state.mjs';

const time = Date.parse('2026-10-04T12:00:00.000Z');
const iso = (offset = 0) => new Date(time + offset).toISOString();
const digest = 'sha256:' + 'a'.repeat(64);
const experiment = createExperimentIdentity({ id: 'exp-1', batchId: 'batch-1', taskId: 'OP01', replicate: 1, condition: 'isolated', manifestDigest: digest });
const mission = { id: 'm', projectId: 'p', goal: 'optimize', experiment, semanticSnapshot: { digest: 'semantic-1' }, implementation: { id: 'pytorch-python' } };
const stateFor = () => ({ activeMissionId: 'm', missions: [structuredClone(mission)], agent: {}, currentBest: { candidateId: 'c1', candidateDigest: digest }, iterationStats: {}, workflowRecovery: { checkpoints: [] }, testMatrix: { warmup: 50, repeats: 200 } });
const checkpoint = { id: 'cp1', missionId: 'm', stableDigest: digest, createdAt: iso() };
let state = stateFor();
let origin = captureGenerationOrigin({ state, mission, checkpoint, goal: 'optimize', capturedAt: iso() });
assert.equal(origin.parent.candidateId, 'c1');
assert.equal(origin.parent.status, 'bound_current_best');
assert.equal(origin.experiment.id, 'exp-1');
state.currentBest.candidateId = 'later';
assert.equal(origin.parent.candidateId, 'c1', 'later best cannot rewrite frozen ancestry');
for (const cp of [null, { id: 'unknown' }, { ...checkpoint, stableDigest: 'sha256:' + 'b'.repeat(64) }]) {
  assert.equal(captureGenerationOrigin({ state, mission, checkpoint: cp, capturedAt: iso() }).parent.candidateId, null);
}
assert.throws(() => captureGenerationOrigin({ state, mission, checkpoint: { ...checkpoint, missionId: 'other' }, capturedAt: iso() }), { code: 'GENERATION_ORIGIN_CONFLICT' });
assert.deepEqual(freezeGenerationOrigin(origin, { ...origin, capturedAt: iso(500), parent: { candidateId: 'later' } }), origin);
for (const changed of [{ missionId: 'other' }, { roundId: 'next' }, { conditionsDigest: 'changed' }, { workspace: { digest: 'changed' } }, { experiment: { ...experiment, id: 'other' } }]) {
  assert.throws(() => freezeGenerationOrigin(origin, { ...origin, ...changed }), { code: 'GENERATION_ORIGIN_CONFLICT' });
}
for (const invalid of [null, [], new Date(), { id: '' }, { id: '../path' }, { replicate: 0 }, { replicate: 1.5 }, { manifestDigest: 'bad' }, { manifestDigest: [digest] }, { writablePath: '/x' }]) {
  assert.throws(() => createExperimentIdentity(invalid), { code: 'INVALID_EXPERIMENT_IDENTITY' });
}
assert.notEqual(createExperimentIdentity().id, createExperimentIdentity().id);
const domain = createMissionProjectState({ rootDir: '', workspaceDir: '', workspaceDirForMission: id => `memory/${id}`, missionSourceDirFor: id => `memory/${id}/sources` });
const created = { missions: [], projects: [] };
domain.createMission(created, { goal: 'one', missionPaused: true, experiment: { id: 'exp-created', taskId: 'OP01' } });
assert.equal(created.missions[0].experiment.id, 'exp-created');
const before = structuredClone(created);
assert.throws(() => domain.createMission(created, { goal: 'two', experiment: { replicate: -1 } }), { code: 'INVALID_EXPERIMENT_IDENTITY' });
assert.deepEqual(created, before, 'invalid experiment cannot mutate the previous Mission');

assert.equal(elapsedObservation(iso(), iso(42)).durationMs, 42);
assert.equal(elapsedObservation(iso(), null).durationMs, null);
assert.equal(elapsedObservation(null, iso()).durationMs, null);
assert.equal(elapsedObservation(iso(1), iso()).status, 'clock_conflict');
assert.equal(generationTimings({ startedAt: iso(), generationCompletedAt: iso(9) }).generation.durationMs, 9);
assert.deepEqual(Object.fromEntries(Object.entries(testTimings({ submittedAt: iso(), submissionStartedAt: iso(2), executionStartedAt: iso(7), completedAt: iso(17) })).map(([key, value]) => [key, value.durationMs])), { queue: 2, dispatch: 5, test: 10 });

// Manual production command: frozen context precedes Provider launch, then apply
// and restart retain it without consulting a later currentBest or workspace.
let launches = 0; let capturedCheckpoint = checkpoint; let clock = time;
const intents = [];
const ports = {
  now: () => new Date(clock),
  agentRuntime: { describe: async () => ({ mode: 'claude-code' }), startRun: async ({ state }) => { launches++; state.agent = { runId: 'run-1', status: 'running', startedAt: iso(3) }; return { handled: true }; } },
  resetMissionRunState: value => { value.agent = {}; }, isManagedWorkspaceRuntimeMode: () => true,
  createWorkspaceCheckpoint: async () => { clock += 2; return capturedCheckpoint; }, appendRuntimeEvent: () => {},
};
const runs = createAgentCommands(ports).runs;
state = stateFor();
const prepared = await runs.prepare({ state, body: { workspace: 'memory' }, intent: await runs.plan({ state }), recordIntent: async value => intents.push(structuredClone(value)), runEffect: effect => effect() });
assert.equal(launches, 1);
assert.equal(intents.length, 1, 'intent is frozen before the first effect');
assert.equal(prepared.payload.agent.generationOrigin.parent.candidateId, 'c1');
const restored = structuredClone(state); restored.currentBest = { candidateId: 'later' };
runs.apply(restored, JSON.parse(JSON.stringify(prepared.payload)));
assert.deepEqual(restored.agent.generationOrigin, prepared.payload.agent.generationOrigin);
assert.equal(launches, 1, 'replay never launches another Agent');
capturedCheckpoint = { ...checkpoint, stableDigest: 'changed' };
await assert.rejects(runs.prepare({ state, body: { workspace: 'memory' }, intent: { ...intents.at(-1), generationOrigin: prepared.payload.agent.generationOrigin }, recordIntent: async () => {}, runEffect: effect => effect() }), { code: 'GENERATION_ORIGIN_CONFLICT' });
assert.equal(launches, 1, 'changed generation input fails before Provider launch');

// A passthrough runEffect double cannot enforce intent ordering. Compose the
// actual durable journal, including interrupted state save and prepared replay.
const journalRoot = await mkdtemp(path.join(os.tmpdir(), 'operator-origin-journal-'));
try {
  capturedCheckpoint = checkpoint;
  for (const mode of ['claude-code', 'reference-fixture']) {
    const journal = createCommandJournal({ filePath: path.join(journalRoot, mode + '.jsonl') });
    const registry = createAgentCommands({ ...ports, hashKey,
      isManagedWorkspaceRuntimeMode: value => value === 'claude-code', resetMissionWorkspace: async () => {},
      agentRuntime: { ...ports.agentRuntime, describe: async () => ({ mode }) },
    });
    const initial = { ...stateFor(), stateVersion: 0, commandJournalSeq: 0 };
    const launchesBefore = launches;
    await assert.rejects(executeCommand({ journal, registry, state: structuredClone(initial), type: 'runs', body: { workspace: 'memory' },
      saveState: async () => { throw new Error('interrupted snapshot'); } }), /interrupted snapshot/);
    const entries = await journal.readAll();
    assert.equal(entries.at(-1).status, 'prepared', 'effects finish with a durable prepared origin before snapshot save');
    assert.equal(entries.at(-1).payload.agent.generationOrigin.missionId, 'm');
    const restarted = createCommandJournal({ filePath: journal.filePath });
    const replay = await reconcileCommandJournal(initial, { journal: restarted, registry });
    assert.deepEqual(replay.blocked, []);
    assert.deepEqual(replay.state.agent.generationOrigin, entries.at(-1).payload.agent.generationOrigin);
    assert.equal(launches, launchesBefore + 1, 'prepared replay never repeats checkpoint/Provider effects');
  }
  const unknownJournal = createCommandJournal({ filePath: path.join(journalRoot, 'unknown.jsonl') });
  let unknownLaunches = 0;
  const unknownRegistry = createAgentCommands({ ...ports, hashKey, agentRuntime: {
    describe: ports.agentRuntime.describe,
    startRun: async () => { unknownLaunches++; throw new Error('provider outcome unknown'); },
  } });
  const unknownState = { ...stateFor(), stateVersion: 0, commandJournalSeq: 0 };
  await assert.rejects(executeCommand({ journal: unknownJournal, registry: unknownRegistry, state: structuredClone(unknownState), type: 'runs', body: { workspace: 'memory' }, saveState: async value => value }), /provider outcome unknown/);
  const blocked = await reconcileCommandJournal(unknownState, { journal: unknownJournal, registry: unknownRegistry });
  assert.equal(blocked.blocked[0].code, 'COMMAND_EFFECT_OUTCOME_UNKNOWN');
  assert.equal(unknownLaunches, 1, 'an origin observation cannot authorize replay of an unknown Provider effect');
} finally {
  assert.equal(path.dirname(journalRoot), os.tmpdir());
  await rm(journalRoot, { recursive: true, force: true });
}

// Automatic production service also freezes before a Provider returns a new
// state object and mutates current best; ancestry must remain the old checkpoint.
state = stateFor();
const service = createAgentRoundService({
  ...ports, nowMs: () => time, startAgentRun: () => {}, resetMissionWorkspace: async () => {},
  createWorkspaceCheckpoint: async () => checkpoint,
  roundExperience: { collect: async () => {}, prepare: async ({ roundId }) => retrieveExperienceContext(emptyExperienceStore(), { projectId: 'p', missionId: 'm', roundId, scope: { operator: 'affine', hardware: ['cpu'] } }, { now: iso() }) },
  agentRuntime: { startRun: async ({ state }) => ({ handled: true, state: { ...state, currentBest: { candidateId: 'later' }, agent: { runId: 'auto-run', startedAt: iso(), status: 'running' } } }) },
});
const automatic = await service.startRound({ state, mission, goal: 'optimize', workspace: 'memory', runtimeMode: 'claude-code' });
assert.equal(automatic.agent.generationOrigin.parent.candidateId, 'c1');
assert.equal(automatic.agent.generationOrigin.experiment.id, 'exp-1');
assert.equal(automatic.agent.generationOrigin.roundId, automatic.iterationStats.roundBudget.roundId);
console.log('[generation-origin] actual manual/automatic entry, frozen ancestry, drift barrier, experiment creation/rejection and unknown/ordered timings passed');
