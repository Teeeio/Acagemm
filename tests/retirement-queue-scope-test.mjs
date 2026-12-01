import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { freezeExperienceSnapshot, createIndependentExperiment } from '../client-runtime/experiment-storage.mjs';
import { readRetirementQueueScope } from '../scripts/local-nvidia-harness/retirement-queue-scope.mjs';
import { createClaudeJobLossPreview } from '../client-runtime/claude-job-loss-preview.mjs';
import { createClaudeProcessIdentity } from '../client-runtime/claude-process-supervisor.mjs';

async function fixture() {
  const root = await mkdtemp(path.join(process.cwd(), '.tmp-real-agent/acagemm-assessment-20261009/queue-scope-'));
  const snapshot = await freezeExperienceSnapshot({ snapshotPath: path.join(root, 'snapshot.json') });
  const experiment = await createIndependentExperiment({ ...snapshot, rootDir: path.join(root, 'experiment'),
    experimentId: 'QUEUE_SCOPE_FIXTURE', files: { 'run.py': '# frozen input\n' } });
  const scope = await readRetirementQueueScope({ experimentRoot: experiment.rootDir, manifestDigest: experiment.manifestDigest });
  return { root, experiment, scope };
}

test('independent experiment does not import a sibling historical queue or rewrite its unknown release', async () => {
  const f = await fixture(); const old = path.join(f.root, 'runtime/operator-test-queue.jsonl');
  await mkdir(path.dirname(old));
  const bytes = JSON.stringify({ taskId: 'OLD_FOREIGN', status: 'quarantined', resourceRelease: { confirmed: false } }) + '\n';
  await writeFile(old, bytes);
  assert.equal(f.scope.queuePath, path.join(f.experiment.runtimeDir, 'operator-test-queue.jsonl'));
  assert.equal(f.scope.legacyMigrationEnabled, false);
  assert.deepEqual(await f.scope.readQueueTasks(), []);
  assert.equal(await readFile(old, 'utf8'), bytes);
});

test('foreign Mission tasks inside the bound current queue still block the production preview', async () => {
  const f = await fixture();
  await writeFile(f.scope.queuePath, JSON.stringify({ taskId: 'CURRENT_FOREIGN', payload: { missionId: 'MIS_OTHER' },
    status: 'quarantined', resourceRelease: { confirmed: false } }) + '\n');
  const runsDir = path.join(f.experiment.runtimeDir, 'runs'); await mkdir(runsDir);
  const runId = 'claude_SCOPE', missionId = 'MIS_SCOPE';
  const identity = { ...createClaudeProcessIdentity({ runsDir, runId, missionId }), pid: 23001, supervisorPid: 23002,
    ownerPid: 23003, processCreatedAt: '2026-10-09T01:00:00Z' };
  const record = { provider: 'claude-code', runId, missionId, threadId: 'SESSION_SCOPE', sessionId: 'SESSION_SCOPE',
    workspace: f.experiment.rootDir, startedAt: '2026-10-09T01:00:00Z', status: 'running', completedAt: null,
    diagnostics: { close: null }, boundary: { role: 'iteration' }, additionalDirectories: [], process: identity,
    enforcedSurface: { toolSurface: { allowedTools: 'Read,Write,Edit', disallowedTools: 'Bash,NotebookEdit' } } };
  await writeFile(path.join(runsDir, runId + '.json'), JSON.stringify(record));
  let serial = 0;
  const preview = createClaudeJobLossPreview({ runsDir, command: path.join(f.root, 'claude.exe'), platform: 'win32',
    pause: async () => {}, readCommandStat: async () => ({ mtimeMs: Date.parse('2026-10-08T00:00:00Z') }),
    inspectProcess: async () => ({ state: 'unknown', confirmed: false, code: 'CLAUDE_PROCESS_EXIT_RECEIPT_MISSING',
      identity, observation: { jobName: identity.jobName, jobExists: false, pidState: 'absent', checkedAt: '2026-10-09T02:00:00Z' } }),
    readCensus: async () => ({ complete: true, processCount: 100, matchingProcesses: [],
      observedAt: new Date(Date.parse('2026-10-09T02:00:00Z') + serial++ * 100).toISOString() }),
    readQueueTasks: f.scope.readQueueTasks, readOtherResources: async () => [] });
  await assert.rejects(preview.preview({ runId, expectedIdentity: await preview.readIdentity(runId) }),
    { code: 'JOB_LOSS_PREVIEW_OTHER_RESOURCE_PENDING' });
});

test('current queue corruption and frozen manifest drift fail instead of falling back to an empty queue', async () => {
  const f = await fixture(); await writeFile(f.scope.queuePath, '{broken\n');
  await assert.rejects(f.scope.readQueueTasks(), SyntaxError);
  await assert.rejects(readRetirementQueueScope({ experimentRoot: f.experiment.rootDir, manifestDigest: '0'.repeat(64) }),
    { code: 'EXPERIMENT_ISOLATION_INVALID' });
});
