import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { TASKS, buildTask } from '../scripts/local-nvidia-harness/tasks.mjs';
import { batchMembers, inspectBatch, prepareBatch, repository, sha256 } from '../scripts/local-nvidia-harness/batch-plan.mjs';
import { freezeExperienceSnapshot } from '../client-runtime/experiment-storage.mjs';
import { normalizeGenericMissionSpecification } from '../tools/local-c500-tester/mission-spec.mjs';

const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'operator-harness-plan-')));
try {
  const entries = [];
  for (const task of TASKS) {
    const directory = path.join(root, task.id);
    await fs.mkdir(directory);
    const { files, specification } = buildTask(task.id, directory);
    for (const item of specification.sourceFiles) assert.ok(Object.hasOwn(files, item.path), `${task.id} source path: ${item.path}`);
    const all = { ...files, 'mission.json': JSON.stringify(specification, null, 2) + '\n' };
    for (const [name, bytes] of Object.entries(all)) await fs.writeFile(path.join(directory, name), bytes);
    entries.push({ taskId: task.id, directory, specification, fileDigests: Object.fromEntries(Object.entries(all).map(([name, bytes]) => [name, sha256(bytes)])),
      // Fixture admission metadata only, explicitly not GPU correctness evidence.
      validation: { baselineCases: 24, initialCases: 24, fixture: true } });
  }
  const taskSet = { schemaVersion: 'operator-studio.local-harness-task-set/v1', scope: 'task-preparation',
    entries, foundation: ['OP01', 'OP04', 'OP09', 'OP11', 'OP14'], repeats: ['OP01', 'OP04', 'OP09', 'OP12', 'OP14', 'OP20'],
    runnerDigest: sha256(await fs.readFile(path.join(repository, 'tools/local-c500-runner.py'))) };
  assert.equal(batchMembers(taskSet, 'repeat').length, 18);
  assert.equal(batchMembers(taskSet, 'coverage').length, 20);
  const controls = batchMembers(taskSet, 'memory-comparison');
  assert.equal(controls.length, 6);
  assert.deepEqual(controls.slice(0, 2).map(item => item.condition), ['local-only', 'facts-only']);
  const metadata = { id: 'OP01-local-only-1', batchId: 'test', taskId: 'OP01', replicate: 1 };
  const normalized = normalizeGenericMissionSpecification({ ...entries[0].specification, experiment: metadata });
  assert.deepEqual(normalizeGenericMissionSpecification(normalized).experiment, metadata);
  assert.throws(() => normalizeGenericMissionSpecification({ ...normalized, experiment: { ...metadata, replicate: 0 } }), { code: 'INVALID_EXPERIMENT_IDENTITY' });
  const taskSetPath = path.join(root, 'tasks.json');
  const taskBytes = JSON.stringify(taskSet);
  await fs.writeFile(taskSetPath, taskBytes);
  const configPath = path.join(root, 'config.json');
  const config = { backend: 'local-shared-gpu', runtime: 'claude-code', measurement: { gpuConcurrency: 1 },
    budgets: { roundWallMs: 900000, missionWallMs: 1200000, mainAgentMs: 180000,
      maxEvidenceRoundsPerExperiment: 4, unknownUsageIsZero: false, batches: [{ id: 'foundation', missions: 5, wallMs: 6000000 }] } };
  await fs.writeFile(configPath, JSON.stringify(config));
  const snapshot = await freezeExperienceSnapshot({ snapshotPath: path.join(root, 'initial.json') });
  const request = { rootDir: path.join(root, 'batch'), batch: 'foundation', batchId: 'fixture-admission',
    taskSetPath, taskSetDigest: sha256(taskBytes), ...snapshot, configPath };
  await assert.rejects(prepareBatch({ ...request, taskSetDigest: '0'.repeat(64) }), { code: 'HARNESS_INPUT_CONFLICT' });
  await assert.rejects(fs.stat(request.rootDir), { code: 'ENOENT' });
  const batch = await prepareBatch(request);
  assert.equal(batch.items.length, 5);
  assert.equal(batch.heldOut.length, 15);
  assert.equal(new Set(batch.items.map(item => item.manifestDigest)).size, 5);
  assert.equal((await inspectBatch(batch.rootDir)).batchId, batch.batchId);
  await assert.rejects(prepareBatch(request), { code: 'EEXIST' });
  const original = await fs.readFile(path.join(batch.items[0].rootDir, 'input/run.py'));
  await fs.appendFile(path.join(batch.items[0].rootDir, 'input/run.py'), '# drift\n');
  await assert.rejects(inspectBatch(batch.rootDir), { code: 'EXPERIMENT_ISOLATION_INVALID' });
  await fs.writeFile(path.join(batch.items[0].rootDir, 'input/run.py'), original);
  const admit = async item => {
    const child = spawn(process.execPath, ['scripts/local-nvidia-harness/admit-experiment.mjs', batch.rootDir, item.experimentId], {
      cwd: repository, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, OPERATOR_HARDWARE_DISABLED: '1' },
    });
    let stdout = '', stderr = '';
    child.stdout.on('data', bytes => { stdout += bytes; }); child.stderr.on('data', bytes => { stderr += bytes; });
    let timer;
    const code = await new Promise((resolve, reject) => {
      timer = setTimeout(() => { child.kill(); reject(new Error(`Admission timeout: ${stderr}`)); }, 90000);
      child.once('exit', resolve); child.once('error', reject);
    }).finally(() => clearTimeout(timer));
    assert.equal(code, 0, stdout + stderr);
    const report = JSON.parse(stdout.trim().split(/\r?\n/).at(-1));
    assert.equal(report.status, 'passed'); assert.equal(report.runtimeStopped, true);
    assert.equal(report.modelRequestMade, false); assert.equal(report.optimizationRuns, 0);
    return report;
  };
  const initial = await admit(batch.items[0]); // actual native-language import, no compilation
  const resumed = await admit(batch.items[0]);
  assert.equal(initial.missionId, resumed.missionId, 'replay keeps the same Mission and experience scope');
  assert.deepEqual(initial.sourceFiles.map(item => item.path), ['run.py', 'operator.cpp', 'operator.cu', 'oracle.py']);
  await admit(batch.items[2]); // Python task through exactly the same API
  console.log('PASS all 20 source declarations, frozen order/repeats/paired controls, provenance drift refusal, production native/Python admission and idempotent restart (no model/GPU)');
} finally {
  assert.ok(root.startsWith(path.join(await fs.realpath(os.tmpdir()), 'operator-harness-plan-')));
  await fs.rm(root, { recursive: true, force: true });
}
