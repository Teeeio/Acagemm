import assert from 'node:assert/strict';
import { createRoundRecoveryService } from '../client-runtime/application/round-recovery-service.mjs';

const checkpoint = { id: 'cp1', stableDigest: 'd1' };
const service = createRoundRecoveryService({ isManagedWorkspaceRuntimeMode: (mode) => mode === 'managed', restoreWorkspaceCheckpoint: async () => ({ restoredAt: 'now' }), captureDiff: async () => ({ digest: 'd1' }) });
const state = { activeMissionId: 'm1', workflowRecovery: { checkpoints: [checkpoint] }, decisionReview: { gate: { passed: false }, candidateId: 'c1' }, benchmark: { candidate: { digest: 'x' } } };
assert.deepEqual(await service.restoreRejectedRound({ state, workspace: '/w', runtimeMode: 'managed' }), { checkpointId: 'cp1', candidateId: 'c1', candidateDigest: 'x', workspaceClean: true, restoredAt: 'now' });
assert.equal(await service.restoreRejectedRound({ state, workspace: '/w', runtimeMode: 'reference-fixture' }), null);
console.log('[round-recovery-service] restore guard and unmanaged no-op contracts passed');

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

const recoveryCalls = [];
const preserving = createRoundRecoveryService({ isManagedWorkspaceRuntimeMode: mode => mode === 'managed',
  restoreWorkspaceCheckpoint: async () => { recoveryCalls.push('restore');return { restoredAt: 'now' }; },
  captureDiff: async () => { recoveryCalls.push('capture');return { digest: 'd1' }; } });
const repairing = { ...state, missions: [repairMission], iterationStats: { roundBudget: repairBudget },
  agent: { planningContext: repairPlanning, candidateValidation: { metadataRepair } } };
const repairingBytes = JSON.stringify(repairing);
assert.equal(await preserving.restoreRejectedRound({ state: repairing, workspace: '/w', runtimeMode: 'managed' }), null);
assert.deepEqual(recoveryCalls, []);assert.equal(JSON.stringify(repairing), repairingBytes);
const stale = structuredClone(repairing);stale.agent.candidateValidation.metadataRepair.binding.candidateDigest = `sha256:${'d'.repeat(64)}`;
await assert.rejects(preserving.restoreRejectedRound({ state: stale, workspace: '/w', runtimeMode: 'managed' }), error => error.code === 'CANDIDATE_METADATA_REPAIR_CONTEXT_MISMATCH' && error.status === 409 && error.retryable === false);
assert.deepEqual(recoveryCalls, []);
console.log('[round-recovery-service] metadata-only source stays in place; stale binding does not roll back or start ordinary generation');
