import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createClaudeHostRecovery } from '../client-runtime/claude-host-recovery.mjs';
import { createClaudeClient } from '../client-runtime/claude-client.mjs';
import { createMissionControlService } from '../client-runtime/application/mission-control-service.mjs';
const host = { hostFingerprint: 'a'.repeat(64), bootCounter: 910, bootStartedAt: '2026-09-28T00:00:00Z', observedAt: '2026-10-08T21:00:00Z' };
const restarted = { ...host, bootCounter: 911, bootStartedAt: '2026-10-08T22:00:00Z', observedAt: '2026-10-08T22:01:00Z' };
const setup = async () => {
  const bridge = await mkdtemp(path.join(os.tmpdir(), 'acagemm-host-checkpoint-'));
  const runsDir = path.join(bridge, 'claude-runs'); await fsMkdir(runsDir);
  const record = { provider: 'claude-code', runId: 'legacy_1', missionId: 'MIS_OLD', status: 'running',
    startedAt: '2026-10-08T20:00:00Z', completedAt: null, workspace: bridge, diagnostics: { close: null } };
  const raw = JSON.stringify(record); await writeFile(path.join(runsDir, record.runId + '.json'), raw);
  let current = host;
  const recovery = createClaudeHostRecovery({ runsDir, readHostIdentity: async () => current });
  const client = createClaudeClient({ bridgeDir: bridge, readHostIdentity: async () => current });
  return { bridge, runsDir, record, raw, recovery, client, setHost: value => { current = value; } };
};
import { mkdir as fsMkdir } from 'node:fs/promises';
test('legacy checkpoint fails closed before reboot, after identity drift, and on another host', async () => {
  const f = await setup();
  await assert.rejects(f.recovery.recover(f.record.runId), { code: 'LOCAL_HOST_ANCHOR_CONFLICT' });
  const captured = await f.recovery.capture(f.record.runId); assert.equal(captured.releaseConfirmed, false);
  assert.deepEqual((await f.recovery.capture(f.record.runId)).anchor, captured.anchor);
  await assert.rejects(f.recovery.recover(f.record.runId), { code: 'LOCAL_HOST_RESTART_NOT_VERIFIED' });
  f.setHost({ ...restarted, hostFingerprint: 'b'.repeat(64) });
  await assert.rejects(f.recovery.recover(f.record.runId), { code: 'LOCAL_HOST_IDENTITY_CONFLICT' });
  f.setHost({ ...restarted, bootStartedAt: host.observedAt });
  await assert.rejects(f.recovery.recover(f.record.runId), { code: 'LOCAL_HOST_RESTART_NOT_VERIFIED' });
  await writeFile(path.join(f.runsDir, f.record.runId + '.json'), f.raw + ' '); f.setHost(restarted);
  await assert.rejects(f.recovery.recover(f.record.runId), { code: 'LOCAL_HOST_ANCHOR_CONFLICT' });
});
test('verified later same-host boot releases only local execution and leaves original run bytes/exit/result/cost unknown', async () => {
  const f = await setup(); const captured = await f.client.localHostRecovery(f.record.runId, 'capture');
  assert.equal(captured.run.status, 'running'); assert.equal(captured.releaseConfirmed, false);
  f.setHost(restarted); const recovered = await f.client.localHostRecovery(f.record.runId, 'recover');
  assert.equal(recovered.run.resourceRelease.confirmed, true); assert.equal(recovered.run.executionOutcome, 'unknown_interrupted');
  assert.equal(recovered.run.completedAt, null); assert.equal(recovered.run.diagnostics.close, null);
  assert.equal(recovered.proof.originalProcessExitCode, null); assert.equal(recovered.proof.originalProcessExitAt, null);
  assert.equal(recovered.proof.remoteModelOutcome, 'unknown'); assert.equal(recovered.proof.remoteModelCost, 'unknown');
  assert.equal(await readFile(path.join(f.runsDir, f.record.runId + '.json'), 'utf8'), f.raw);
  assert.deepEqual((await f.client.localHostRecovery(f.record.runId, 'recover')).proof, recovered.proof);
  f.setHost(host); await assert.rejects(f.client.readRun(f.record.runId), { code: 'LOCAL_HOST_IDENTITY_CONFLICT' });
});
test('Mission boundary rejects foreign run, user-supplied proof and other unconfirmed resources without touching state', async () => {
  const state = { activeMissionId: 'MIS_OLD', missionPaused: true, agent: { runId: 'legacy_1', status: 'cancel_requested', resourceRelease: { confirmed: false } },
    missionBudgetStartedAt: 'original', bestCandidate: { digest: 'original-best' } };
  let invoked = 0, persisted = 0;
  const service = createMissionControlService({ loadState: async () => structuredClone(state), persistState: async s => { persisted++; return s; },
    agentRuntime: { localHostRecovery: async ({ state }) => { invoked++; return { state, result: { releaseConfirmed: false } }; } },
    operatorTestQueue: {}, appendRuntimeEvent() {}, addAuditEvent() {} });
  await assert.rejects(service.localHostRecovery('OTHER', 'legacy_1', { action: 'capture' }), { code: 'LOCAL_HOST_RECOVERY_INELIGIBLE' });
  await assert.rejects(service.localHostRecovery('MIS_OLD', 'legacy_1', { action: 'recover', proof: {} }), { code: 'LOCAL_HOST_RECOVERY_INELIGIBLE' });
  state.benchmark = { testTaskId: 'unconfirmed_gpu', status: 'running' };
  await assert.rejects(service.localHostRecovery('MIS_OLD', 'legacy_1', { action: 'recover' }), { code: 'MISSION_RESOURCE_RELEASE_PENDING' });
  assert.equal(invoked, 0); assert.equal(persisted, 0);
  delete state.benchmark; await service.localHostRecovery('MIS_OLD', 'legacy_1', { action: 'capture' });
  assert.equal(invoked, 1); assert.equal(persisted, 1); assert.equal(state.missionBudgetStartedAt, 'original'); assert.equal(state.bestCandidate.digest, 'original-best');
});
