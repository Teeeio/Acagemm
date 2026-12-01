import assert from 'node:assert/strict';
import { createMainRoundOrchestrationService } from '../client-runtime/application/main-round-orchestration-service.mjs';

const calls = [];
const service = createMainRoundOrchestrationService({
  agentRuntime: { describe: async () => { calls.push('runtime'); return { mode: 'managed' }; } },
  preflight: { prepare: async ({ state }) => { calls.push('preflight'); return { state, mission: { id: 'm1' }, preflight: { workspace: { root: 'w' } } }; } },
  recovery: { restoreRejectedRound: async () => { calls.push('recovery'); return { candidateId: 'c1', checkpointId: 'cp1' }; } },
  artifactGuard: { assertReady: () => calls.push('guard') },
  agentRound: { startRound: async ({ state }) => { calls.push('launch'); return { ...state, launched: true }; } },
  appendRuntimeEvent: () => calls.push('event'),
  addAuditEvent: () => calls.push('audit'),
});

const result = await service.start({ state: {}, goal: 'optimize' });
assert.equal(result.launched, true);
assert.deepEqual(calls, ['runtime', 'preflight', 'recovery', 'guard', 'event', 'audit', 'launch']);
assert.equal(result.workflowRecovery.lastRecovery.type, 'round_rollback');

const blockedCalls = [];
const blockedState = {};
const blocked = createMainRoundOrchestrationService({
  agentRuntime: { describe: async () => ({ mode: 'managed' }) },
  preflight: { prepare: async () => ({ blocked: true }) },
  recovery: { restoreRejectedRound: async () => blockedCalls.push('recovery') },
  artifactGuard: { assertReady: () => blockedCalls.push('guard') },
  agentRound: { startRound: async () => blockedCalls.push('launch') },
  appendRuntimeEvent: () => {},
  addAuditEvent: () => {},
});
assert.equal(await blocked.start({ state: blockedState, goal: 'optimize' }), blockedState);
assert.deepEqual(blockedCalls, []);
console.log('[main-round-orchestration-service] launch and blocked contracts passed');

const { buildCandidateMetadataRepair } = await import('../client-runtime/candidate-generation/index.mjs');
const { buildIterationPlanningContext } = await import('../client-runtime/candidate-generation/iteration-plan.mjs');
const { observeCandidateSource } = await import('../client-runtime/candidate-generation/source-observation.mjs');
const repairMission = { id: 'm1', projectId: 'p1', semanticSnapshot: { digest: `sha256:${'a'.repeat(64)}` } };
const repairCandidate = { id: 'candidate-repair', files: 'run.py', patchDigest: `sha256:${'b'.repeat(64)}`, sourceRunId: 'source-generation' };
const repairPlanning = buildIterationPlanningContext({ mission: repairMission, runId: repairCandidate.sourceRunId, roundId: 'm1:round:1', requireValidatedPlan: true });
const repairSource = observeCandidateSource({ mission: repairMission, candidate: repairCandidate, sourceFiles: { 'run.py': 'def run(inputs):\n    return inputs + 1\n' }, requiredFiles: ['run.py'] });
const metadataRepair = buildCandidateMetadataRepair({ mission: repairMission, candidate: repairCandidate, planningContext: repairPlanning, sourceObservation: repairSource,
  planning: { passed: false, code: 'CANDIDATE_ITERATION_PLAN_REQUIRED', detail: 'Missing metadata.' } });
assert.ok(metadataRepair);
const repairBudget = { status: 'active', roundNumber: 1, roundId: 'm1:round:1' };

const repairCalls = [];
const originalCheckpoints = [{ id: 'generation-baseline', missionId: 'm1', stableDigest: `sha256:${'c'.repeat(64)}` }];
const repairState = { activeMissionId: 'm1', missions: [repairMission], iterationStats: { roundBudget: repairBudget },
  agent: { planningContext: repairPlanning, candidateValidation: { metadataRepair } }, workflowRecovery: { checkpoints: originalCheckpoints } };
const repairOrchestration = createMainRoundOrchestrationService({
  agentRuntime: { describe: async () => { repairCalls.push('describe'); return { mode: 'managed' }; } },
  preflight: { prepare: async input => {
    repairCalls.push('preflight');assert.deepEqual(input.metadataRepair, metadataRepair);assert.notEqual(input.metadataRepair, metadataRepair);
    input.state.agent.candidateValidation = null;
    return { blocked: false, state: input.state, mission: repairMission, preflight: { workspace: '/w' } };
  } },
  recovery: { restoreRejectedRound: async input => { repairCalls.push('recovery');assert.deepEqual(input.metadataRepair, metadataRepair);return null; } },
  artifactGuard: { assertReady: () => repairCalls.push('guard') },
  agentRound: { startRound: async input => { repairCalls.push('launch');assert.deepEqual(input.metadataRepair, metadataRepair);return input.state; } },
  appendRuntimeEvent: () => { throw Error('metadata recovery must not fabricate rollback'); },
  addAuditEvent: () => { throw Error('metadata recovery must not fabricate rollback'); },
});
await repairOrchestration.start({ state: repairState, goal: 'Repair candidate metadata only' });
assert.deepEqual(repairCalls, ['describe','preflight','recovery','guard','launch']);
assert.deepEqual(repairState.workflowRecovery.checkpoints, originalCheckpoints);
assert.equal(repairState.workflowRecovery.lastRecovery, undefined);
const invalidRepairState = { ...repairState, agent: { planningContext: repairPlanning, candidateValidation: { metadataRepair: { ...metadataRepair, authority: 'source_edit_allowed' } } } };
repairCalls.length = 0;
await assert.rejects(repairOrchestration.start({ state: invalidRepairState, goal: 'repair' }), error => error.code === 'CANDIDATE_METADATA_REPAIR_CONTEXT_MISMATCH' && error.retryable === false);
assert.deepEqual(repairCalls, []);
console.log('[main-round-orchestration-service] strict repair cloning survives preflight settlement and does not fabricate rollback');

const cpuForwarded = [];
const cpuStart = createMainRoundOrchestrationService({ agentRuntime: { describe: async () => ({ mode: 'managed' }) },
  preflight: { prepare: async input => { cpuForwarded.push(input.candidateGenerationOnly); return { state: input.state, mission: { id: 'm' }, preflight: { workspace: '/w' } }; } },
  recovery: { restoreRejectedRound: async () => null }, artifactGuard: { assertReady: () => {} },
  agentRound: { startRound: async input => { cpuForwarded.push(input.candidateGenerationOnly); return input.state; } }, appendRuntimeEvent: () => {}, addAuditEvent: () => {} });
await cpuStart.start({ state: {}, candidateGenerationOnly: true });
assert.deepEqual(cpuForwarded, [true, true]);
console.log('[main-round-orchestration-service] internal CPU mode reaches both guarded preparation services');

// Real orchestration/recovery entries with CPU ports; no GPU or provider is invoked.
const controlledClock = { status: 'active', roundNumber: 2, roundId: 'm1:round:2',
  startedAt: '2026-10-16T12:00:00.000Z', deadlineAt: '2026-10-16T12:15:00.000Z', budgetMs: 900000 };
const referenceOrder = [], configuredAgentBudgetMs = 432100;
const referenceState = { activeMissionId: 'm1', missions: [repairMission],
  iterationStats: { roundBudget: structuredClone(controlledClock) } };
const referenceWorkspace = { root: '/controlled-workspace' };
const referenceResult = { selection: { status: 'selected' }, restored: true, verified: true,
  startingDigest: repairCandidate.patchDigest, sourceFiles: [{ path: 'run.py', sourceDigest: repairSource.files[0].sourceDigest }] };
const referenceOrchestration = createMainRoundOrchestrationService({
  agentRuntime: { describe: async () => { referenceOrder.push('describe');
    return { mode: 'managed', mainAgentBudgetMs: configuredAgentBudgetMs }; } },
  preflight: { prepare: async input => {
    referenceOrder.push('preflight'); assert.equal(input.goal, 'controlled iteration');
    return { state: input.state, mission: repairMission, preflight: { workspace: referenceWorkspace } };
  } },
  recovery: {
    restoreRejectedRound: async input => {
      referenceOrder.push('rollback'); assert.equal(input.state, referenceState);
      assert.equal(input.mission, repairMission); assert.equal(input.workspace, referenceWorkspace);
      assert.equal(input.runtimeMode, 'managed'); return { candidateId: 'rejected', checkpointId: 'prior' };
    },
    restoreReferenceStart: async input => {
      referenceOrder.push('referenceRestore'); assert.equal(input.state, referenceState);
      assert.equal(input.mission, repairMission); assert.equal(input.workspace, referenceWorkspace);
      assert.equal(input.runtimeMode, 'managed'); assert.equal(input.metadataRepair, null);
      assert.deepEqual(input.state.iterationStats.roundBudget, controlledClock);
      return referenceResult;
    },
  },
  artifactGuard: { assertReady: input => {
    referenceOrder.push('guard'); assert.equal(input.mission, repairMission); assert.equal(input.state, referenceState);
  } },
  agentRound: { startRound: async input => {
    referenceOrder.push('start'); assert.equal(input.referenceStart, referenceResult);
    assert.equal(input.agentBudgetMs, configuredAgentBudgetMs, 'forward described cap, not the default allowance');
    assert.equal(input.runtimeMode, 'managed'); assert.equal(input.workspace, referenceWorkspace);
    assert.deepEqual(input.state.iterationStats.roundBudget, controlledClock);
    return input.state;
  } },
  appendRuntimeEvent: () => referenceOrder.push('event'), addAuditEvent: () => referenceOrder.push('audit'),
});
assert.equal(await referenceOrchestration.start({ state: referenceState, goal: 'controlled iteration' }), referenceState);
assert.deepEqual(referenceOrder, ['describe', 'preflight', 'rollback', 'referenceRestore', 'guard', 'event', 'audit', 'start']);
assert.deepEqual(referenceState.iterationStats.roundBudget, controlledClock);
console.log('[main-round-orchestration-service] reference order, result and configured cap reach round start');

for (const failedPhase of ['referenceRestore', 'guard']) {
  const order = [], failure = Object.assign(new Error('Injected ' + failedPhase + ' failure'),
    { code: failedPhase === 'referenceRestore' ? 'REFERENCE_START_RESTORE_FAILED' : 'ARTIFACT_GUARD_REJECTED' });
  const state = { activeMissionId: 'm1', missions: [repairMission],
    iterationStats: { round: 1, roundBudget: structuredClone(controlledClock) },
    workflowRecovery: { checkpoints: structuredClone(originalCheckpoints) } };
  const original = structuredClone(state);
  let providerStarts = 0, newClocks = 0;
  const failing = createMainRoundOrchestrationService({
    agentRuntime: { describe: async () => ({ mode: 'managed', mainAgentBudgetMs: configuredAgentBudgetMs }) },
    preflight: { prepare: async input => { order.push('preflight');
      return { state: input.state, mission: repairMission, preflight: { workspace: referenceWorkspace } }; } },
    recovery: {
      restoreRejectedRound: async () => { order.push('rollback'); return { candidateId: 'rejected', checkpointId: 'prior' }; },
      restoreReferenceStart: async () => { order.push('referenceRestore');
        if (failedPhase === 'referenceRestore') throw failure; return referenceResult; },
    },
    artifactGuard: { assertReady: () => { order.push('guard'); throw failure; } },
    agentRound: { startRound: async () => { newClocks++; providerStarts++; throw new Error('Blocked start was reached'); } },
    appendRuntimeEvent: () => { throw new Error('Blocked restoration must not commit rollback event'); },
    addAuditEvent: () => { throw new Error('Blocked restoration must not commit rollback audit'); },
  });
  await assert.rejects(failing.start({ state, goal: 'controlled iteration' }), error => error === failure);
  assert.equal(providerStarts, 0); assert.equal(newClocks, 0);
  assert.deepEqual(state, original, 'failure retains prior history and absolute clock');
  assert.deepEqual(order, failedPhase === 'referenceRestore'
    ? ['preflight', 'rollback', 'referenceRestore'] : ['preflight', 'rollback', 'referenceRestore', 'guard']);
}
console.log('[main-round-orchestration-service] restore/guard failures retain clocks and block Agent start');

const { createRoundRecoveryService } = await import('../client-runtime/application/round-recovery-service.mjs');
const protectedRepairState = { activeMissionId: 'm1', missions: [repairMission],
  iterationStats: { roundBudget: { ...structuredClone(controlledClock), ...structuredClone(repairBudget) } },
  agent: { planningContext: repairPlanning, candidateValidation: { metadataRepair } },
  workflowRecovery: { checkpoints: structuredClone(originalCheckpoints) } };
const protectedRepairClock = structuredClone(protectedRepairState.iterationStats.roundBudget);
const protectedRepairOrder = [];
let repairWorkspaceEffects = 0;
const forbiddenWorkspacePort = async () => { repairWorkspaceEffects++; throw new Error('Metadata repair must preserve actual source'); };
const actualRecovery = createRoundRecoveryService({
  isManagedWorkspaceRuntimeMode: value => value === 'managed',
  restoreWorkspaceCheckpoint: forbiddenWorkspacePort, captureDiff: forbiddenWorkspacePort,
  createWorkspaceCheckpoint: forbiddenWorkspacePort, readPendingCandidate: forbiddenWorkspacePort,
  verifyPendingCandidateWorkspace: forbiddenWorkspacePort, replaceWorkspaceDiff: forbiddenWorkspacePort,
});
const protectedRepair = createMainRoundOrchestrationService({
  agentRuntime: { describe: async () => ({ mode: 'managed', mainAgentBudgetMs: 321123 }) },
  preflight: { prepare: async input => {
    protectedRepairOrder.push('preflight'); assert.deepEqual(input.metadataRepair, metadataRepair);
    input.state.agent.candidateValidation = null;
    return { state: input.state, mission: repairMission, preflight: { workspace: referenceWorkspace } };
  } },
  recovery: {
    restoreRejectedRound: async input => { protectedRepairOrder.push('rollback');
      assert.deepEqual(input.metadataRepair, metadataRepair); return actualRecovery.restoreRejectedRound(input); },
    restoreReferenceStart: async input => { protectedRepairOrder.push('referenceRestore');
      assert.deepEqual(input.metadataRepair, metadataRepair); return actualRecovery.restoreReferenceStart(input); },
  },
  artifactGuard: { assertReady: () => protectedRepairOrder.push('guard') },
  agentRound: { startRound: async input => {
    protectedRepairOrder.push('start'); assert.equal(input.referenceStart, null);
    assert.equal(input.agentBudgetMs, 321123); assert.deepEqual(input.metadataRepair, metadataRepair);
    assert.notEqual(input.metadataRepair, metadataRepair);
    assert.deepEqual(input.state.iterationStats.roundBudget, protectedRepairClock); return input.state;
  } },
  appendRuntimeEvent: () => { throw new Error('No source recovery occurred for metadata repair'); },
  addAuditEvent: () => { throw new Error('No source recovery occurred for metadata repair'); },
});
assert.equal(await protectedRepair.start({ state: protectedRepairState, goal: 'repair metadata' }), protectedRepairState);
assert.deepEqual(protectedRepairOrder, ['preflight', 'rollback', 'referenceRestore', 'guard', 'start']);
assert.equal(repairWorkspaceEffects, 0);
assert.deepEqual(protectedRepairState.workflowRecovery.checkpoints, originalCheckpoints);
assert.deepEqual(protectedRepairState.iterationStats.roundBudget, protectedRepairClock);
assert.equal(protectedRepairState.workflowRecovery.lastRecovery, undefined);
console.log('[main-round-orchestration-service] real recovery preserves metadata source across preflight settlement');
