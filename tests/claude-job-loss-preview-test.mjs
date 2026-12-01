import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { createClaudeProcessIdentity } from '../client-runtime/claude-process-supervisor.mjs';
import { createClaudeJobLossPreview } from '../client-runtime/claude-job-loss-preview.mjs';
import { createClaudeExecutionRetirement } from '../client-runtime/claude-execution-retirement.mjs';

async function fixture(overrides = {}) {
  const root = await mkdtemp(path.join(process.cwd(), '.tmp-real-agent/acagemm-assessment-20261009/job-loss-preview-'));
  const runsDir = path.join(root, 'runs'); await mkdir(runsDir);
  const runId = 'claude_PREVIEW_ONLY', missionId = 'MIS_PREVIEW_ONLY';
  const processIdentity = { ...createClaudeProcessIdentity({ runsDir, runId, missionId }), pid: 14001,
    processCreatedAt: '2026-10-09T01:00:00.0000000Z', supervisorPid: 14002, ownerPid: 14003 };
  const record = { provider: 'claude-code', runId, missionId, threadId: 'session_preview', sessionId: 'session_preview',
    status: 'running', startedAt: '2026-10-09T01:00:00Z', completedAt: null, diagnostics: { close: null },
    workspace: root, additionalDirectories: [], boundary: { role: 'iteration' },
    enforcedSurface: { toolSurface: { allowedTools: 'Read,Write,Edit', disallowedTools: 'Bash,NotebookEdit' } }, process: processIdentity };
  const raw = JSON.stringify(record), file = path.join(runsDir, runId + '.json'); await writeFile(file, raw);
  let observation = 0; const scopes = [];
  const options = { runsDir, command: path.join(root, 'claude.exe'), platform: 'win32', pause: async () => {},
    readCommandStat: async () => ({ mtimeMs: Date.parse('2026-10-08T20:00:00Z') }),
    inspectProcess: async () => ({ state: 'unknown', confirmed: false, code: 'CLAUDE_PROCESS_EXIT_RECEIPT_MISSING',
      identity: processIdentity, observation: { jobName: processIdentity.jobName, jobExists: false, pidState: 'absent', checkedAt: '2026-10-09T01:01:00Z' } }),
    readCensus: async scope => { scopes.push(scope); return { complete: true, processCount: 100,
      observedAt: new Date(Date.parse('2026-10-09T01:01:00Z') + observation++ * 300).toISOString(), matchingProcesses: [] }; },
    readQueueTasks: async () => [], readOtherResources: async () => [], ...overrides };
  const adapter = createClaudeJobLossPreview(options); const expectedIdentity = await adapter.readIdentity(runId);
  return { root, runsDir, runId, record, raw, file, options, adapter, expectedIdentity, scopes };
}

test('preview pins every identity, preserves unknown history and writes no retirement or lease', async () => {
  const f = await fixture(); const result = await f.adapter.preview({ runId: f.runId, expectedIdentity: f.expectedIdentity });
  assert.equal(result.mode, 'dry-run'); assert.equal(result.executed, false); assert.equal(result.commitImplemented, false);
  assert.equal(result.releaseConfirmed, false); assert.equal(result.originalTreeExitConfirmed, false);
  assert.equal(result.logicalLeaseRetired, false); assert.equal(result.remoteModelCost, 'unknown');
  assert.equal(result.proposedFence.lateResults, 'quarantined-audit-only'); assert.equal(result.proposedFence.continuation, 'new-mission-only');
  assert.equal(result.observations.length, 2); assert.equal(f.scopes.length, 2);
  assert.deepEqual(f.scopes[0].pinnedPids, [14001, 14002, 14003]);
  assert.ok(f.scopes[0].identityTokens.includes(f.record.process.jobDir));
  assert.equal(await readFile(f.file, 'utf8'), f.raw); assert.deepEqual(await readdir(f.runsDir), [f.runId + '.json']);
});

test('foreign or changed reviewed identities and source bytes are refused', async () => {
  for (const field of ['missionId', 'threadId', 'sessionId', 'workspace', 'recordDigest', 'jobName', 'pid', 'processCreatedAt', 'supervisorPid', 'ownerPid']) {
    const f = await fixture(); await assert.rejects(f.adapter.preview({ runId: f.runId,
      expectedIdentity: { ...f.expectedIdentity, [field]: 'foreign' } }), { code: 'JOB_LOSS_PREVIEW_IDENTITY_CONFLICT' });
  }
  const f = await fixture(); await writeFile(f.file, f.raw + ' ');
  await assert.rejects(f.adapter.preview({ runId: f.runId, expectedIdentity: f.expectedIdentity }), { code: 'JOB_LOSS_PREVIEW_IDENTITY_CONFLICT' });
});

test('active/reused/unknown kernel and incomplete/matching/stale census stay blocked', async () => {
  for (const patch of [{ state: 'active' }, { confirmed: true }, { observation: { jobExists: null } },
    { observation: { jobExists: false, pidState: 'reused' } }, { identity: { runId: 'foreign' } }]) {
    const f = await fixture(); const inspect = f.options.inspectProcess;
    const adapter = createClaudeJobLossPreview({ ...f.options, inspectProcess: async () => ({ ...await inspect(), ...patch }) });
    await assert.rejects(adapter.preview({ runId: f.runId, expectedIdentity: f.expectedIdentity }), { code: 'JOB_LOSS_PREVIEW_KERNEL_UNSAFE' });
  }
  for (const census of [{ complete: false }, { complete: true, processCount: 0 },
    { complete: true, processCount: 100, observedAt: '2026-10-09T01:01:00Z', matchingProcesses: [{ pid: 14002 }] }]) {
    const f = await fixture({ readCensus: async () => census });
    await assert.rejects(f.adapter.preview({ runId: f.runId, expectedIdentity: f.expectedIdentity }), { code: 'JOB_LOSS_PREVIEW_TRANSPORT_UNSAFE' });
  }
  const f = await fixture({ readCensus: async () => ({ complete: true, processCount: 100,
    observedAt: '2026-10-09T01:01:00Z', matchingProcesses: [] }) });
  await assert.rejects(f.adapter.preview({ runId: f.runId, expectedIdentity: f.expectedIdentity }), { code: 'JOB_LOSS_PREVIEW_OBSERVATION_STALE' });
});

test('unknown GPU/foreign resources and missing trusted ports block preview', async () => {
  for (const extra of [{ readQueueTasks: async () => [{ status: 'quarantined', resourceRelease: { confirmed: false } }] },
    { readQueueTasks: async () => [{ status: 'completed' }] },
    { readOtherResources: async () => [{ status: 'running', resourceRelease: { confirmed: true } }] },
    { readOtherResources: async () => [{ status: 'completed', resourceRelease: { confirmed: false } }] }]) {
    const f = await fixture(extra); await assert.rejects(f.adapter.preview({ runId: f.runId, expectedIdentity: f.expectedIdentity }), { code: 'JOB_LOSS_PREVIEW_OTHER_RESOURCE_PENDING' });
  }
  const f = await fixture({ readQueueTasks: undefined });
  await assert.rejects(f.adapter.preview({ runId: f.runId, expectedIdentity: f.expectedIdentity }), { code: 'JOB_LOSS_PREVIEW_PORT_UNAVAILABLE' });
});

test('mid-observation record drift and transport binary change are refused', async () => {
  const f = await fixture(); const adapter = createClaudeJobLossPreview({ ...f.options,
    readOtherResources: async () => { await writeFile(f.file, f.raw + ' '); return []; } });
  await assert.rejects(adapter.preview({ runId: f.runId, expectedIdentity: f.expectedIdentity }), { code: 'JOB_LOSS_PREVIEW_IDENTITY_CONFLICT' });
  const changed = await fixture({ readCommandStat: async () => ({ mtimeMs: Date.parse('2026-10-09T02:00:00Z') }) });
  await assert.rejects(changed.adapter.preview({ runId: changed.runId, expectedIdentity: changed.expectedIdentity }), { code: 'JOB_LOSS_PREVIEW_BINARY_CHANGED' });
});

test('existing committing retirement interface still rejects durable-Job records', async () => {
  const f = await fixture(); const legacy = createClaudeExecutionRetirement(f.options);
  await assert.rejects(legacy.retire(f.runId), { code: 'LEGACY_RETIREMENT_INELIGIBLE' });
  assert.equal(await readFile(f.file, 'utf8'), f.raw); assert.deepEqual(await readdir(f.runsDir), [f.runId + '.json']);
});
