import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import path from 'node:path';
import os from 'node:os';
import { createClaudeExecutionRetirement, readLocalClaudeTransportCensus } from '../client-runtime/claude-execution-retirement.mjs';
import { resourceReleaseBarrier, pendingMissionResources, isExecutionReleased, assertMissionExecutionNotRetired } from '../client-runtime/cancellation-contract.mjs';
import { createAgentRuntime } from '../client-runtime/agent-runtime.mjs';
import { createMissionControlService } from '../client-runtime/application/mission-control-service.mjs';
const empty = { complete: true, processCount: 100, observedAt: '2026-10-09T01:00:00Z', matchingProcesses: [] };
const setup = async readCensus => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'acagemm-execution-retirement-')); const runsDir = path.join(root, 'runs'); await mkdir(runsDir);
  const record = { provider: 'claude-code', runId: 'legacy_1', missionId: 'MIS_OLD', status: 'running', startedAt: '2026-10-08T20:12:14Z', completedAt: null,
    threadId: 'thread_old', workspace: root, diagnostics: { close: null }, boundary: { role: 'iteration' }, additionalDirectories: [],
    enforcedSurface: { toolSurface: { allowedTools: 'Read,Write,Edit', disallowedTools: 'Bash,NotebookEdit' } } };
  const raw = JSON.stringify(record); await writeFile(path.join(runsDir, 'legacy_1.json'), raw);
  const adapter = createClaudeExecutionRetirement({ runsDir, command: path.join(root, 'claude.exe'), readCensus: readCensus || (async () => empty), readCommandStat: async () => ({ mtimeMs: Date.parse('2026-10-08T10:00:00Z') }) });
  return { root, runsDir, record, raw, adapter };
};
test('retirement preserves unconfirmed exit and raw bytes; permanently fences Mission/run/session; different identities remain allowed', async () => {
  const f = await setup(); const receipt = await f.adapter.retire('legacy_1');
  assert.equal(receipt.originalTreeExitConfirmed, false); assert.equal(receipt.originalProcessExitAt, null); assert.equal(receipt.remoteModelCost, 'unknown');
  assert.equal(await readFile(path.join(f.runsDir, 'legacy_1.json'), 'utf8'), f.raw);
  assert.deepEqual(await f.adapter.retire('legacy_1'), receipt);
  for (const scope of [{ missionId: 'MIS_OLD' }, { runId: 'legacy_1' }, { resumeThreadId: 'thread_old' }]) await assert.rejects(f.adapter.assertStartAllowed(scope), { code: 'AGENT_EXECUTION_RETIRED' });
  await f.adapter.assertStartAllowed({ missionId: 'MIS_NEW', runId: 'new_1', resumeThreadId: null });
  await writeFile(path.join(f.runsDir, 'legacy_1.json'), f.raw + ' ');
  await assert.rejects(f.adapter.assertStartAllowed({ missionId: 'MIS_NEW' }), { code: 'EXECUTION_RETIREMENT_CONFLICT' });
});
test('active or incomplete census refuses without recording retirement', async () => {
  for (const census of [{ ...empty, matchingProcesses: [{ pid: 1, name: 'claude.exe' }] }, { ...empty, complete: false }, { ...empty, processCount: 0 }]) {
    const f = await setup(async () => census); await assert.rejects(f.adapter.retire('legacy_1'), { code: 'LOCAL_CLAUDE_TRANSPORT_ACTIVE_OR_UNKNOWN' });
    assert.equal(await f.adapter.read('legacy_1'), null);
  }
});
test('operational lease distinction never changes release truth; foreign/GPU/empty unknown barriers remain blocked', async () => {
  const f = await setup(); const receipt = await f.adapter.retire('legacy_1');
  const state = { activeMissionId: 'MIS_OLD', agent: { missionId: 'MIS_OLD', runId: 'legacy_1', status: 'needs_human', resourceRelease: { confirmed: false } }, executionRetirements: [receipt],
    workflowRecovery: { resourceRelease: { confirmed: false, status: 'pending', resources: [{ kind: 'agent', id: 'legacy_1', confirmed: false }] } } };
  assert.equal(resourceReleaseBarrier(state), null); assert.equal(pendingMissionResources(state).length, 0); assert.equal(isExecutionReleased(state.agent), false);
  assert.equal(state.workflowRecovery.resourceRelease.confirmed, false); assert.throws(() => assertMissionExecutionNotRetired(state), { code: 'AGENT_EXECUTION_RETIRED' });
  state.workflowRecovery.resourceRelease.resources.push({ kind: 'test', id: 'legacy_1', confirmed: false }); assert.ok(resourceReleaseBarrier(state));
  state.workflowRecovery.resourceRelease.resources = []; assert.ok(resourceReleaseBarrier(state));
  state.workflowRecovery.resourceRelease.resources = [{ kind: 'agent', id: 'another', confirmed: false }]; assert.ok(resourceReleaseBarrier(state));
});
test('retired old Agent projection ignores even a late successful provider result and cannot admit candidates', async () => {
  const f = await setup(); const receipt = await f.adapter.retire('legacy_1'); let readCalls = 0;
  const runtime = createAgentRuntime({ mode: 'claude-code', claudeClient: { describe: async () => ({ installed: true, officialLoginDetected: true, version: 'fixture' }),
    readRun: async () => { readCalls++; return { ...f.record, status: 'completed' }; }, readEvents: async () => [{ type: 'turn.completed' }] } });
  const state = { activeMissionId: 'MIS_OLD', missions: [{ id: 'MIS_OLD' }], missionPaused: true, executionRetirements: [receipt],
    agent: { ...f.record, runtimeKind: 'claude-code', status: 'needs_human', resourceRelease: { confirmed: false } }, candidateEvaluations: [], runtimeEvents: [] };
  await runtime.projectState(state); assert.equal(readCalls, 0); assert.deepEqual(state.candidateEvaluations, []); assert.equal(state.agent.resourceRelease.confirmed, false);
});
test('application refuses retirement when another hardware task remains unconfirmed', async () => {
  let called = 0; const state = { activeMissionId: 'MIS_OLD', agent: { runId: 'legacy_1', status: 'needs_human', resourceRelease: { confirmed: false } } };
  const service = createMissionControlService({ loadState: async () => state, persistState: async x => x,
    agentRuntime: { retireExecution: async () => { called++; } }, operatorTestQueue: { readTasks: async () => [{ taskId: 'gpu_unknown', status: 'quarantined', resourceRelease: { confirmed: false } }] }, appendRuntimeEvent() {}, addAuditEvent() {} });
  await assert.rejects(service.retireExecution('MIS_OLD', 'legacy_1', {}), { code: 'MISSION_RESOURCE_RELEASE_PENDING' }); assert.equal(called, 0);
});
test('native read-only census detects an owned CPU process by run token and becomes absent after actual owned exit', { skip: process.platform !== 'win32' }, async () => {
  const token = 'acagemm_retirement_fixture_' + Date.now(); const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)', token], { windowsHide: true, stdio: 'ignore' });
  const scope = { command: path.join(os.tmpdir(), 'claude.exe'), runId: token, threadId: '', workspace: path.join(os.tmpdir(), token) };
  try { const active = await readLocalClaudeTransportCensus(scope); assert.equal(active.complete, true); assert.ok(active.matchingProcesses.some(x => x.pid === child.pid)); }
  finally { child.kill(); await once(child, 'close'); }
  const after = await readLocalClaudeTransportCensus(scope); assert.ok(!after.matchingProcesses.some(x => x.pid === child.pid));
});
