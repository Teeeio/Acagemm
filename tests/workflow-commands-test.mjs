import assert from 'node:assert/strict';
import path from 'node:path';
import { createCandidateCommands } from '../client-runtime/application/candidate-commands.mjs';
import { createAgentCommands } from '../client-runtime/application/agent-commands.mjs';
import { createDecisionCommands } from '../client-runtime/application/decision-commands.mjs';
import { createWorkflowCommandPolicy } from '../client-runtime/application/workflow-command-policy.mjs';
import { hashKey, executeCommand, reconcileCommandJournal } from '../client-runtime/command-journal.mjs';
import { markPreProviderStartupFailure } from '../client-runtime/generation-preparation.mjs';
import { canonicalJson, contentDigest } from '../client-runtime/execution-package-contract.mjs';
import { ensureRoundBudgetStarted } from '../client-runtime/round-budget-contract.mjs';
import { createCandidateValidationService } from '../client-runtime/application/candidate-validation-service.mjs';
import { pendingMissionResources } from '../client-runtime/cancellation-contract.mjs';

let effects = 0;
let writes = 0;
const runEffect = async (operation) => { effects += 1; return operation(); };
const events = [];
const appendRuntimeEvent = (state, type) => events.push(type);
const addAuditEvent = () => {};
const isManagedWorkspaceRuntimeMode = (mode) => mode === 'managed';
const diff = { dirty: true, diff: 'verified diff', digest: 'sha256:verified', changedFiles: ['run.py'], workspace: '/workspace' };
const candidateCommands = createCandidateCommands({
  addAuditEvent, appendRuntimeEvent, isManagedWorkspaceRuntimeMode, path, rootDir: '/',
  agentRuntime: { describe: async () => ({ mode: 'managed' }) },
  workspaceManager: { captureDiff: async () => structuredClone(diff) },
  ensureMissionWorkspace: async () => '/workspace',
  createWorkspaceCheckpoint: async () => { writes += 1; return { id: 'checkpoint' }; },
  artifactDirForMission: () => '/artifacts',
  mkdir: async () => { writes += 1; }, writeFile: async () => { writes += 1; },
});
const state = { activeMissionId: 'mission', missions: [{ id: 'mission' }], candidateEvaluations: [{ id: 'candidate', files: 'wrong.py' }], agent: { runId: 'agent', messages: [] } };
await assert.rejects(candidateCommands['apply-patch'].prepare({ state, body: { candidate: 'candidate' }, runEffect }), (error) => error.code === 'PATCH_POLICY_CHECK_FAILED');
assert.equal(effects, 0);
assert.equal(writes, 0, 'candidate admission must happen before mutations');
state.candidateEvaluations[0].files = 'run.py';
const patch = await candidateCommands['apply-patch'].prepare({ state, body: { candidate: 'candidate' }, runEffect });
assert.equal(effects, 1);
assert.equal(writes, 4);
const beforeApply = writes;
candidateCommands['apply-patch'].apply(state, patch.payload);
assert.equal(writes, beforeApply, 'command apply must not write files');
assert.equal(state.appliedCandidateId, 'candidate');
assert.equal(state.candidateEvaluations[0].patchDigest, diff.digest);
assert.equal(state.stage, 'validation');

let ready = false;
let starts = 0;
const agentCommands = createAgentCommands({
  addAuditEvent, appendRuntimeEvent, isManagedWorkspaceRuntimeMode, hashKey,
  agentRuntime: {
    describe: async () => ({ mode: 'managed' }),
    startRun: async ({ state }) => { starts += 1; state.agent = { runId: 'run', runtimeKind: 'managed' }; return { handled: true }; },
  },
  buildRuntimePreflight: async () => ({ ready, workspace: '/workspace', workspaceCheck: { detail: 'missing', code: 'WORKSPACE_MISSING' } }),
  resetMissionRunState: (state, goal) => { state.agent = { goal }; },
  createWorkspaceCheckpoint: async () => ({ id: 'agent-checkpoint' }),
});
const agentState = { activeMissionId: 'mission', missions: [{ id: 'mission', goal: 'optimize' }], runtimeEvents: [] };
const effectsBeforeAgent = effects;
await assert.rejects(agentCommands.runs.prepare({ state: agentState, body: {}, runEffect }), (error) => error.code === 'WORKSPACE_MISSING');
assert.equal(effects, effectsBeforeAgent);
assert.equal(starts, 0);
ready = true;
const run = await agentCommands.runs.prepare({ state: agentState, body: {}, runEffect });
assert.equal(starts, 1);
assert.equal(effects, effectsBeforeAgent + 2, 'checkpoint and Agent launch must be journaled effects');
agentCommands.runs.apply(agentState, run.payload);
assert.equal(starts, 1);
assert.equal(agentState.agent.runId, 'run');

const decisions = createDecisionCommands({
  addAuditEvent, appendRuntimeEvent,
  createDecisionReviewState: (status) => ({ status }),
  interventionOutcomeMeta: { adopt: { label: 'adopt', expectedOutput: 'decision' } },
});
await assert.rejects(decisions['request-review'].prepare({ state: { stage: 'candidate' }, body: { outcome: 'adopt', note: 'review' } }), (error) => error.code === 'INTERVENTION_OUTCOME_UNAVAILABLE');
const reviewState = { stage: 'evidence', appliedCandidateId: 'candidate', agent: { messages: [] } };
const review = await decisions['request-review'].prepare({ state: reviewState, body: { outcome: 'adopt', note: 'review evidence' } });
decisions['request-review'].apply(reviewState, review.payload);
assert.equal(reviewState.decisionReview.status, 'awaiting_review');
assert.equal(reviewState.agent.currentAction.type, 'review.resolve');
assert.ok(events.includes('decision.review_requested'));

const now = new Date('2026-09-06T00:00:01.000Z');
const policy = createWorkflowCommandPolicy({ normalizeMissionBudgetMs: (value) => Number(value) > 0 ? Number(value) : null, now: () => now });
const budget = { missionBudgetMs: 500 };
policy.guardMutation(budget);
assert.equal(budget.missionBudgetStartedAt, now.toISOString());
assert.throws(() => policy.guardMutation({ missionBudgetMs: 500, missionBudgetStartedAt: '2026-09-06T00:00:00.000Z' }), (error) => error.code === 'MISSION_BUDGET_EXCEEDED');
assert.throws(() => policy.guardWorkflowTransition({ stage: 'candidate' }, { stages: ['evidence'], label: 'adoption' }), (error) => error.code === 'INVALID_WORKFLOW_TRANSITION');
assert.deepEqual(policy.validateMissionBudgetInput(null), { ok: true, value: null });
assert.deepEqual(policy.validateMissionBudgetInput(-1), { ok: false, value: null });
console.log('[workflow-commands] Candidate admission, effect boundaries, Agent launch, review transitions and budget guards passed');

const generationDigest = `sha256:${'a'.repeat(64)}`;
const generationWorkspace = path.resolve('memory-generation-workspace');
const generationDiff = { ...diff, digest: generationDigest, workspace: generationWorkspace };
const generationState = () => ({ activeMissionId: 'generation', stateVersion: 1, commandJournalSeq: 0,
  missions: [{ id: 'generation', executionMode: 'generate-only', hardware: ['target-A'] }], stage: 'candidate',
  agent: { status: 'completed', runId: 'source-generation', resourceRelease: { confirmed: true }, currentAction: { type: 'candidate.plan' } },
  baseline: { status: 'missing', source: { authority: 'user-provided' } }, benchmark: { status: 'idle' },
  testMatrix: { environments: ['target-A'], testSpec: { correctness: { requestedCases: 7 } } },
  iterationStats: { round: 0, roundBudget: { roundId: 'generation:round:1' } },
  candidateEvaluations: [{ id: 'frozen-candidate', files: 'run.py', sourceRunId: 'source-generation', patchDigest: generationDigest }],
});
const pendingDTO = () => ({ schemaVersion: 'operator-studio.pending-candidate/v1', status: 'awaiting_backend',
  missionId: 'generation', candidateId: 'frozen-candidate', sourceRunId: 'source-generation', roundId: 'generation:round:1',
  patchDigest: generationDigest, manifestDigest: generationDigest, artifactPath: path.resolve('memory-artifacts/frozen'),
  createdAt: '2026-09-28T00:00:00.000Z', files: [{ path: 'run.py', digest: generationDigest, size: 22 }],
  baselineDigest: generationDigest, semanticDigest: generationDigest, testSpecDigest: generationDigest });
let frozenCalls = 0;
let freezeEffect = false;
let generationWrites = 0;
const freezePort = async ({ state, mission, candidate, workspace, diff: captured }) => {
  assert.equal(freezeEffect, true, 'freezer is inside the recorded effect');
  assert.equal(workspace, generationWorkspace);
  assert.deepEqual(captured, generationDiff, 'the port receives the complete captureDiff result');
  assert.equal(candidate.sourceRunId, 'source-generation');
  assert.equal(mission.executionMode, 'generate-only');
  assert.equal(state.baseline.source.authority, 'user-provided');
  frozenCalls++;
  return pendingDTO();
};
const generationRegistry = (freezePendingCandidate = freezePort) => createCandidateCommands({
  addAuditEvent, appendRuntimeEvent, isManagedWorkspaceRuntimeMode, path, rootDir: path.parse(generationWorkspace).root,
  agentRuntime: { describe: async () => ({ mode: 'managed' }) },
  workspaceManager: { captureDiff: async () => structuredClone(generationDiff) },
  ensureMissionWorkspace: async () => generationWorkspace,
  createWorkspaceCheckpoint: async () => ({ id: 'generation-checkpoint' }),
  artifactDirForMission: () => path.resolve('memory-artifacts'),
  mkdir: async () => { generationWrites++; }, writeFile: async () => { generationWrites++; }, freezePendingCandidate,
});
const command = generationRegistry()['apply-patch'];
const generation = generationState();
const frozenResult = await command.prepare({ state: generation, body: { candidate: 'frozen-candidate' },
  runEffect: async operation => { freezeEffect = true; try { return await operation(); } finally { freezeEffect = false; } } });
const generationOriginal = structuredClone(generation);
generation.agent.runId = 'different-later-run';
command.apply(generation, frozenResult.payload);
assert.equal(generation.candidateEvaluations[0].sourceRunId, 'source-generation', 'replay uses the frozen payload identity, never current Agent identity');
assert.deepEqual(generation.iterationStats.pendingValidation, pendingDTO());
assert.equal(generation.agent.status, 'completed');
assert.equal(generation.agent.currentAction, null);
assert.deepEqual(pendingMissionResources(generation), [], 'waiting artifact is not an active execution owner');
assert.equal(generation.missionPaused, true);
assert.equal(generation.missions[0].status, 'blocked');
assert.equal(generation.baseline.status, 'missing');
assert.equal(command.isApplied(generation, frozenResult.payload), true);
const lostPending = structuredClone(generation);
delete lostPending.iterationStats.pendingValidation;
assert.equal(command.isApplied(lostPending, frozenResult.payload), false, 'patch alone cannot acknowledge a lost pending artifact record');

const noFreezeEffects = () => assert.fail('invalid generation admission must precede effects');
await assert.rejects(generationRegistry(null)['apply-patch'].prepare({ state: generationOriginal, body: { candidate: 'frozen-candidate' }, runEffect: noFreezeEffects }),
  error => error.code === 'PENDING_CANDIDATE_FREEZER_UNAVAILABLE');
const unreleasedGeneration = generationState();
unreleasedGeneration.agent.resourceRelease = { confirmed: false, status: 'active' };
await assert.rejects(command.prepare({ state: unreleasedGeneration, body: { candidate: 'frozen-candidate' }, runEffect: noFreezeEffects }),
  error => error.code === 'MISSION_RESOURCE_RELEASE_PENDING');
const driftedGeneration = generationState();
driftedGeneration.candidateEvaluations[0].patchDigest = `sha256:${'b'.repeat(64)}`;
await assert.rejects(command.prepare({ state: driftedGeneration, body: { candidate: 'frozen-candidate' }, runEffect: noFreezeEffects }),
  error => error.code === 'PENDING_CANDIDATE_BINDING_INVALID');
await assert.rejects(generationRegistry(async () => ({ ...pendingDTO(), sourceRunId: 'foreign' }))['apply-patch'].prepare({
  state: generationState(), body: { candidate: 'frozen-candidate' }, runEffect: operation => operation(),
}), error => error.code === 'PENDING_CANDIDATE_BINDING_INVALID');

// Actual journal retries a prepared command after a failed state write without
// calling the freezer again; persisted pending then makes it idempotent.
const entries = [];
const memoryJournal = {
  nextSeq: async () => entries.length + 1,
  append: async entry => { entries.push(structuredClone(entry)); },
  patch: async (seq, fields) => Object.assign(entries.find(entry => entry.seq === seq), structuredClone(fields)),
  findByKey: async key => structuredClone(entries.findLast(entry => entry.idempotencyKey === key) || null),
  entriesAfter: async seq => structuredClone(entries.filter(entry => entry.seq > seq)),
};
let frozenBeforeReplay = 0;
const replayRegistry = generationRegistry(async () => { frozenBeforeReplay++; return pendingDTO(); });
let replayState = generationState();
const requestFreeze = saveState => executeCommand({ state: structuredClone(replayState), body: { candidate: 'frozen-candidate' },
  type: 'apply-patch', registry: replayRegistry, journal: memoryJournal, saveState });
await assert.rejects(requestFreeze(async () => { throw new Error('injected state commit failure'); }), /injected state commit/);
assert.equal(entries[0].status, 'prepared');
const savePending = async state => { replayState = JSON.parse(JSON.stringify(state)); return replayState; };
await requestFreeze(savePending);
assert.equal(frozenBeforeReplay, 1);
assert.equal((await requestFreeze(savePending)).status, 'skipped_idempotent');
assert.equal(frozenBeforeReplay, 1);
assert.deepEqual(replayState.iterationStats.pendingValidation, pendingDTO());

for (const pending of [false, true]) {
  const blockedGeneration = pending ? structuredClone(generation) : generationState();
  blockedGeneration.missionPaused = false;
  const noCommands = async () => assert.fail('generation-only cannot submit a benchmark');
  const workflow = createCandidateValidationService({ loadState: async () => structuredClone(blockedGeneration), persistState: noCommands,
    executeCommand: noCommands, journal: {}, registry: {}, guardSupportedRuntimeAction: async () => {},
    guardMutation: policy.guardMutation, guardWorkflowTransition: policy.guardWorkflowTransition });
  for (const purpose of ['baseline', 'candidate']) {
    await assert.rejects(workflow.startBenchmark({ purpose }), error => error.status === 409 && error.code.startsWith('GENERATION_ONLY_'));
  }
  const beforeEntries = entries.length;
  await assert.rejects(executeCommand({ state: blockedGeneration, body: {}, type: 'resume-mission', registry: decisions,
    journal: memoryJournal, saveState: noCommands }), error => error.status === 409 && error.code.startsWith('GENERATION_ONLY_'));
  assert.equal(entries.length, beforeEntries, 'resume rejected at plan before an intent is appended');
}
const pausedGeneration = generationState();
pausedGeneration.missionPaused = true;
assert.throws(() => policy.guardMutation(pausedGeneration), error => error.code === 'GENERATION_ONLY_ACTION_UNAVAILABLE' && error.status === 409);
const ordinaryGeneration = generationState();
ordinaryGeneration.missions[0].executionMode = 'iterate';
const ordinaryPayload = { ...frozenResult.payload, pendingValidation: null };
command.apply(ordinaryGeneration, ordinaryPayload);
assert.match(ordinaryGeneration.agent.currentAction.title, /target-A/);
assert.match(ordinaryGeneration.agent.currentAction.expectedOutput, /7 个/);
assert.doesNotMatch(ordinaryGeneration.agent.currentAction.title, /C550|CUDA/);
assert.equal(frozenCalls, 1);
console.log('[workflow-commands] generate-only freeze, payload identity, prepared replay, release and manual/resume guards passed');

// In-memory trusted Runtime ports exercise the journal boundary; they are not
// proof that an actual Provider or the retained historical command was stopped.
const startupNow = new Date('2026-10-22T00:00:01.000Z');
const startupDigest = contentDigest('captured startup workspace');
const startupState = () => {
  const value = { activeMissionId: 'startup', stateVersion: 7, commandJournalSeq: 0,
    missions: [{ id: 'startup', projectId: 'project-startup', goal: 'bounded CPU fixture',
      executionMode: 'iterate', semanticSnapshot: { digest: contentDigest('semantic startup') } }],
    missionBudgetStartedAt: '2026-10-22T00:00:00.000Z', missionBudgetMs: 2_400_000,
    agent: { runId: 'prior-run', status: 'completed', resourceRelease: { confirmed: true } },
    runHistory: [{ runId: 'older-run' }], baseline: { status: 'complete', oracleRunPy: 'original oracle' },
    workflowRecovery: { checkpoints: [] }, runtimeEvents: [], iterationStats: { round: 0 } };
  ensureRoundBudgetStarted(value, { nowMs: startupNow.getTime() });
  return value;
};
const startupHarness = ({ forged = false, checkpointMissing = false, receiptMissing = false, wrongBinding = false } = {}) => {
  const calls = { attempts: 0, providers: 0, checkpoints: 0, restores: 0, resets: 0, verifies: 0 };
  let validSource = true, repaired = false;
  const originalError = new TypeError('startup fixture prompt failed');
  const registry = createAgentCommands({ addAuditEvent, appendRuntimeEvent, hashKey, isManagedWorkspaceRuntimeMode,
    now: () => startupNow, buildRuntimePreflight: async () => ({ ready: true, workspace: '/startup-workspace' }),
    resetMissionRunState: value => { calls.resets++; value.agent = { runId: null, status: 'idle' }; },
    restoreReferenceStart: async () => { calls.restores++; return receiptMissing ? null
      : { selection: { status: 'unavailable', reason: 'no_complete_bound_reference_candidate' }, restored: false, verified: false }; },
    createWorkspaceCheckpoint: async () => { calls.checkpoints++; return checkpointMissing ? { id: 'incomplete-checkpoint' }
      : { id: 'closed-checkpoint', missionId: 'startup', stage: 'agent-run-baseline', path: '/checkpoint',
        createdAt: startupNow.toISOString(), stableDigest: startupDigest, stableChangedFiles: [] }; },
    agentRuntime: { describe: async () => ({ mode: 'managed', mainAgentBudgetMs: 180_000 }),
      startRun: async ({ state, startupCommandBinding }) => {
        calls.attempts++;
        if (repaired) { calls.providers++; state.agent = { runId: 'repaired-run', status: 'running' }; return { handled: true }; }
        const observation = { schemaVersion: 'operator-studio.pre-provider-startup-failure/v1', ...startupCommandBinding,
          phase: 'prompt-render', providerStarted: false, attemptId: 'closed-host-attempt',
          workspaceDigest: startupDigest, sourceSetDigest: contentDigest('original source set') };
        if (wrongBinding) observation.effectId = 'other-effect';
        if (forged) Object.assign(originalError, { code: 'PROMPT_FAILED', providerStarted: false, observation });
        else markPreProviderStartupFailure(originalError, observation);
        throw originalError;
      },
      verifyStartupFailure: async ({ state, mission, observation, roundBudget }) => {
        calls.verifies++;
        return validSource && mission.id === observation.missionId && state.agent.runId === observation.sourceRunId
          && state.missionBudgetStartedAt === observation.missionBudgetStartedAt
          && roundBudget?.roundId === observation.roundId && roundBudget.deadlineAt === '2026-10-22T00:15:01.000Z';
      } },
  });
  return { registry, calls, originalError, invalidateSource: () => { validSource = false; }, repair: () => { repaired = true; } };
};
const startupArgs = value => ({ state: value, body: {}, runEffect: operation => operation(),
  commandId: 'cmd_startup', effectId: 'effect_startup' });
const startupApplyIds = { commandId: 'cmd_startup', effectId: 'effect_startup',
  intent: { roundBudget: structuredClone(startupState().iterationStats.roundBudget) } };
for (const option of ['forged', 'checkpointMissing', 'receiptMissing', 'wrongBinding']) {
  const fixture = startupHarness({ [option]: true });
  await assert.rejects(fixture.registry.runs.prepare(startupArgs(startupState())), error => error === fixture.originalError);
  assert.equal(fixture.calls.providers, 0, option);
}
const invalidStartupSource = startupHarness();
invalidStartupSource.invalidateSource();
await assert.rejects(invalidStartupSource.registry.runs.prepare(startupArgs(startupState())), error => error === invalidStartupSource.originalError);
const startup = startupHarness(), beforeStartup = startupState();
const startupPrepared = await startup.registry.runs.prepare(startupArgs(beforeStartup));
assert.equal(startupPrepared.result.runId, null);
assert.equal(Object.hasOwn(startupPrepared.payload, 'runId'), false, 'a failed payload is not a null-id started Agent');
assert.equal(startupPrepared.payload.preparationFailure.phase, 'agent-startup');
assert.equal(startupPrepared.payload.preparationFailure.effectsStarted, true);
assert.equal(startupPrepared.payload.preparationFailure.providerStarted, false);
assert.equal(startupPrepared.payload.preparationFailure.error.name, startup.originalError.name);
assert.equal(startupPrepared.payload.preparationFailure.error.stack, startup.originalError.stack);
assert.equal(startupPrepared.payload.preparationFailure.error.stackTruncated, false);
const longStackStartup = startupHarness(); longStackStartup.originalError.stack = 'original-frame\n'.repeat(700);
const longStackPrepared = await longStackStartup.registry.runs.prepare(startupArgs(startupState()));
assert.equal(longStackPrepared.payload.preparationFailure.error.stack.length, 8192);
assert.equal(longStackPrepared.payload.preparationFailure.error.stackTruncated, true);
await startup.registry.runs.validateApply({ state: beforeStartup, payload: startupPrepared.payload, ...startupApplyIds });
for (const wrongIds of [{ commandId: 'foreign-command' }, { effectId: 'foreign-effect' }])
  await assert.rejects(startup.registry.runs.validateApply({ state: beforeStartup, payload: startupPrepared.payload, ...startupApplyIds, ...wrongIds }),
    error => error.code === 'AGENT_STARTUP_SETTLEMENT_INVALID');
const wrongDeadlineIntent = structuredClone(startupApplyIds.intent);
wrongDeadlineIntent.roundBudget.deadlineAt = '2026-10-22T00:16:01.000Z';
await assert.rejects(startup.registry.runs.validateApply({ state: beforeStartup, payload: startupPrepared.payload,
  ...startupApplyIds, intent: wrongDeadlineIntent }), error => error.code === 'AGENT_STARTUP_SETTLEMENT_INVALID');
const afterStartup = structuredClone(beforeStartup);
startup.registry.runs.apply(afterStartup, startupPrepared.payload);
for (const key of ['agent', 'baseline', 'runHistory', 'missionBudgetMs', 'missionBudgetStartedAt'])
  assert.deepEqual(afterStartup[key], beforeStartup[key], key);
assert.deepEqual(afterStartup.iterationStats.roundBudget, beforeStartup.iterationStats.roundBudget);
assert.equal(afterStartup.missionPaused, true);
assert.equal(afterStartup.workflowRecovery.checkpoints[0].id, 'closed-checkpoint');
assert.equal(startup.registry.runs.isApplied(afterStartup, startupPrepared.payload), true);
const foreignStartup = structuredClone(startupPrepared.payload);
foreignStartup.preparationFailure.startupSettlement.observation.effectId = 'other-effect';
const { digest: _discarded, ...foreignBody } = foreignStartup.preparationFailure.startupSettlement;
foreignStartup.preparationFailure.startupSettlement.digest = contentDigest(canonicalJson(foreignBody));
await assert.rejects(startup.registry.runs.validateApply({ state: beforeStartup, payload: foreignStartup, ...startupApplyIds }),
  error => error.code === 'AGENT_STARTUP_SETTLEMENT_INVALID');
startup.invalidateSource();
await assert.rejects(startup.registry.runs.validateApply({ state: beforeStartup, payload: startupPrepared.payload, ...startupApplyIds }),
  error => error.code === 'AGENT_STARTUP_SETTLEMENT_UNVERIFIED');
const projectless = startupState(); delete projectless.missions[0].projectId;
const projectlessHarness = startupHarness();
const projectlessPrepared = await projectlessHarness.registry.runs.prepare(startupArgs(projectless));
await projectlessHarness.registry.runs.validateApply({ state: projectless, payload: projectlessPrepared.payload, ...startupApplyIds });
projectlessHarness.registry.runs.apply(projectless, projectlessPrepared.payload);
assert.equal(projectless.iterationStats.generationPreparationFailure.projectId, null);
const untrackedStartup = startupState(); delete untrackedStartup.iterationStats.roundBudget;
const firstStartHarness = startupHarness();
const firstStartPrepared = await firstStartHarness.registry.runs.prepare({ ...startupArgs(untrackedStartup),
  intent: structuredClone(startupApplyIds.intent) });
assert.equal(untrackedStartup.iterationStats.roundBudget, undefined, 'prepare does not backfill the original state');
await firstStartHarness.registry.runs.validateApply({ state: untrackedStartup, payload: firstStartPrepared.payload, ...startupApplyIds });
firstStartHarness.registry.runs.apply(untrackedStartup, firstStartPrepared.payload);
assert.deepEqual(untrackedStartup.iterationStats.roundBudget, startupApplyIds.intent.roundBudget);
assert.equal(untrackedStartup.missionBudgetStartedAt, '2026-10-22T00:00:00.000Z');

const replayStartup = startupHarness(), startupEntries = [];
const startupJournal = { nextSeq: async () => startupEntries.length + 1,
  append: async entry => startupEntries.push(structuredClone(entry)),
  patch: async (seq, fields) => Object.assign(startupEntries.find(entry => entry.seq === seq), structuredClone(fields)),
  findByKey: async key => structuredClone(startupEntries.findLast(entry => entry.idempotencyKey === key) || null),
  entriesAfter: async seq => structuredClone(startupEntries.filter(entry => entry.seq > seq)) };
await assert.rejects(executeCommand({ state: startupState(), body: {}, type: 'runs', registry: replayStartup.registry,
  journal: startupJournal, saveState: async () => { throw new Error('startup snapshot write failed'); } }), /startup snapshot write failed/);
assert.equal(startupEntries[0].status, 'prepared');
const effectsBeforeStartupReplay = structuredClone(replayStartup.calls);
const recoveredStartup = await reconcileCommandJournal(startupState(), { journal: startupJournal, registry: replayStartup.registry });
assert.deepEqual(recoveredStartup.blocked, []);
assert.deepEqual(recoveredStartup.replayed, [1]);
for (const key of ['attempts', 'providers', 'checkpoints', 'restores', 'resets'])
  assert.equal(replayStartup.calls[key], effectsBeforeStartupReplay[key], key);
assert.equal(recoveredStartup.state.agent.runId, 'prior-run');
assert.equal(recoveredStartup.state.missionBudgetStartedAt, '2026-10-22T00:00:00.000Z');
const orphanJournal = { entriesAfter: async () => [{ ...startupEntries[0], status: 'preparing', effectStarted: true,
  payload: null, result: null, stateVersionBefore: 7 }] };
const orphan = await reconcileCommandJournal(startupState(), { journal: orphanJournal, registry: replayStartup.registry });
assert.equal(orphan.blocked[0].code, 'COMMAND_EFFECT_OUTCOME_UNKNOWN');
const changedStartupState = startupState(); changedStartupState.stateVersion = 8;
const changedOrphan = await reconcileCommandJournal(changedStartupState, { journal: orphanJournal, registry: replayStartup.registry });
assert.equal(changedOrphan.blocked[0].code, 'COMMAND_RECOVERY_STATE_CHANGED');
assert.equal(replayStartup.calls.attempts, effectsBeforeStartupReplay.attempts);
const repairState = recoveredStartup.state, originalRepairClock = structuredClone(repairState.iterationStats.roundBudget);
repairState.missionPaused = repairState.missions[0].missionPaused = false; // Explicit ordinary resume after repair.
assert.equal(replayStartup.registry.runs.isApplied(repairState, startupEntries[0].payload), false);
replayStartup.repair();
const repairedStartup = await executeCommand({ state: repairState, body: {}, type: 'runs', registry: replayStartup.registry,
  journal: startupJournal, saveState: async value => value });
assert.equal(repairedStartup.status, 'applied', 'the same goal can start after repair instead of skipping the old failed payload');
assert.equal(repairedStartup.result.runId, 'repaired-run');
assert.equal(replayStartup.calls.attempts, effectsBeforeStartupReplay.attempts + 1);
assert.equal(replayStartup.calls.providers, 1);
assert.deepEqual(repairedStartup.state.iterationStats.roundBudget, originalRepairClock);
assert.equal(repairedStartup.state.missionBudgetStartedAt, '2026-10-22T00:00:00.000Z');
console.log('[workflow-commands] branded startup failure, prepared replay, proof refusal and original clocks passed');
