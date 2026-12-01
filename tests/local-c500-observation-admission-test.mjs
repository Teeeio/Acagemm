// CPU filesystem counterexamples: no runner, model or device is started.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, access, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await mkdtemp(path.join(os.tmpdir(), 'local-observation-admission-'));
process.env.OPERATOR_RUNTIME_DIR = root;
process.env.OPERATOR_LOCAL_C500_DIR = path.join(root, 'tasks');
process.env.OPERATOR_LOCAL_CPU = '1';
process.env.OPERATOR_HARDWARE_DISABLED = '1';
process.env.OPERATOR_LOCAL_C500_COMMAND = 'must-never-start';
const { createLocalC500ServiceClient } = await import('../client-runtime/local-c500-service-client.mjs');
let barriers = 0;
const observer = createLocalC500ServiceClient({ preparationBarrier: async () => { barriers++; throw Error('UNRELATED_PREPARATION_SCAN'); } });
const guarded = createLocalC500ServiceClient({ preparationBarrier: async () => { barriers++; return true; } });
const timestamp = new Date().toISOString();
const claim = { ownerId: 'original-owner', pid: process.pid, supervisorPid: process.pid, ownerPid: process.pid };
const make = async (name, claimed = true, terminal = false) => {
  const taskId = 'local_c500_' + name, dir = path.join(root, 'tasks', taskId);
  await mkdir(dir, { recursive: true });
  const task = { taskId, payload: { requestId: name, missionId: 'original-mission', operator: 'identity' },
    status: terminal ? 'completed' : 'running', progress: terminal ? 100 : 0, executionClaim: claimed ? claim : null,
    submittedAt: timestamp, startedAt: timestamp, deadlineAt: new Date(Date.now()+10000).toISOString(), logs: [],
    resourceRelease: { confirmed: terminal } };
  await writeFile(path.join(dir, 'task.json'), JSON.stringify(task));
  if (claimed) await writeFile(path.join(dir, 'execution-claim.json'), JSON.stringify(claim));
  return { taskId, dir, task };
};
try {
  const terminal = await make('terminal', true, true);
  assert.equal((await observer.advance(terminal.taskId)).status, 'completed');
  assert.equal(barriers, 0);
  const running = await make('running');
  const originalBytes = await readFile(path.join(running.dir, 'task.json'));
  const lock = path.join(running.dir, 'metadata.lock');
  await writeFile(lock, process.pid + ' other-original-writer');
  const stages = [];
  const result = await observer.advance(running.taskId, { ioTiming: stage => stages.push(stage) });
  assert.equal(result.status, 'running');
  assert.equal(barriers, 0);
  assert.ok(!stages.includes('adapter.metadata-lock'));
  assert.deepEqual(await readFile(path.join(running.dir, 'task.json')), originalBytes);
  await rm(lock);
  await writeFile(path.join(running.dir, 'runner-status.json'), JSON.stringify({ progress: 60, message: 'actual new progress' }));
  assert.equal((await observer.advance(running.taskId)).progress, 60);
  assert.equal(JSON.parse(await readFile(path.join(running.dir, 'task.json'), 'utf8')).progress, 60);
  const waiting = await make('waiting', false);
  await assert.rejects(guarded.advance(waiting.taskId), { code: 'OPERATOR_TEST_QUEUE_BUSY' });
  assert.equal(barriers, 1);
  await assert.rejects(access(path.join(waiting.dir, 'execution-claim.json')));
  const mismatched = await make('mismatch');
  await writeFile(path.join(mismatched.dir, 'execution-exit.json'), JSON.stringify({ ownerId: 'foreign-owner', resourceRelease: { confirmed: true } }));
  const rejected = await observer.advance(mismatched.taskId);
  assert.equal(rejected.status, 'quarantined');
  assert.equal(rejected.resourceRelease.confirmed, false);
  assert.equal(rejected.error.code, 'LOCAL_C500_EXIT_RECEIPT_INVALID');
  const completed = await make('completed');
  await writeFile(path.join(completed.dir, 'execution-exit.json'), JSON.stringify({ ownerId: claim.ownerId, exitCode: 0, completedAt: timestamp, resourceRelease: { confirmed: true } }));
  await writeFile(path.join(completed.dir, 'result.json'), JSON.stringify({ benchmark: [], environment: { source: 'cpu-fixture', liveHardware: false } }));
  assert.equal((await observer.advance(completed.taskId)).status, 'completed');
  const cancelled = await make('cancelled', false);
  await writeFile(path.join(cancelled.dir, 'task.json'), JSON.stringify({ ...cancelled.task, cancelRequested: true }));
  assert.equal((await observer.advance(cancelled.taskId)).status, 'cancelled');
  assert.equal(barriers, 1);
  console.log('[local-observation-admission] existing claims/terminal queries skip preparation admission; unchanged polls skip metadata writes; new starts remain blocked; progress, owner mismatch and terminal release retained; CPU only');
} finally {
  assert.equal(path.dirname(root), path.resolve(os.tmpdir()));
  assert.ok(path.basename(root).startsWith('local-observation-admission-'));
  await rm(root, { recursive: true, force: true });
}
