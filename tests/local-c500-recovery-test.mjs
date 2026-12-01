// Integration/robustness: real short-lived Node CPU workers, no GPU or Agent.
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { closeSync, fstatSync, lstatSync, openSync, readFileSync, readdirSync, readSync, writeSync } from 'node:fs';
import { mkdtemp, mkdir, readFile, readdir, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createOperatorTestQueue } from '../client-runtime/operator-test-queue.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'operator-local-recovery-'));
const taskRoot = path.join(root, 'tasks');
const fixture = path.join(root, 'owned-worker.mjs');
const backendUrl = new URL('../client-runtime/local-c500-service-client.mjs', import.meta.url);
const worker = [
  "import { appendFile, readFile, writeFile, rename } from 'node:fs/promises';",
  "import { spawn } from 'node:child_process';",
  "import path from 'node:path';",
  'const dir = process.env.OPERATOR_LOCAL_C500_TASK_DIR;',
  "const task = JSON.parse(await readFile(path.join(dir, 'task.json'), 'utf8'));",
  "await appendFile(path.join(dir, 'launches.log'), process.pid + '\\n', 'utf8');",
  'const mode = task.payload.fixtureMode;',
  'const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));',
  // A deadline can kill this fixture in the middle of writeFile. Publish PID
  // hints atomically: retrying JSON reads cannot finish a dead writer's file.
  "const writeOwnedPids = async pids => { const file = path.join(dir, 'owned-pids.json'); await writeFile(file + '.tmp', JSON.stringify(pids)); await rename(file + '.tmp', file); };",
  "const result = { benchmark: [{ environment: 'CPU', value: 1, unit: 'us', correctness: { passed: true, total: 1 } }], environment: { source: 'cpu-e2e', liveHardware: false } };",
  "if (mode === 'tree') {",
  "  const leaf = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true, stdio: 'ignore' });",
  '  await writeOwnedPids([process.pid, leaf.pid]);',
  '  setInterval(() => {}, 1000);',
  '  await new Promise(() => {});',
  '}',
  "if (mode === 'orphan-tree') {",
  "  const leaf = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { windowsHide: true, stdio: 'ignore' });",
  '  await writeOwnedPids([process.pid, leaf.pid]);',
  "  await writeFile(process.env.OPERATOR_LOCAL_C500_RESULT_JSON, JSON.stringify(result), 'utf8');",
  '  process.exit(0);',
  '}',
  "if (mode === 'orphan-delayed-tree') {",
  "  const leafCode = \"const {writeFileSync}=require('node:fs'); process.on('SIGTERM',()=>setTimeout(()=>{writeFileSync(process.argv[1],JSON.stringify({releasedAt:new Date().toISOString()})); process.exit(0);},80)); process.send('ready'); setInterval(()=>{},1000);\";",
  "  const leaf = spawn(process.execPath, ['-e', leafCode, path.join(dir, 'leaf-cleanup.json')], { windowsHide: true, stdio: ['ignore', 'ignore', 'ignore', 'ipc'] });",
  "  await new Promise(resolve => leaf.once('message', resolve));",
  '  await writeOwnedPids([process.pid, leaf.pid]);',
  "  await writeFile(process.env.OPERATOR_LOCAL_C500_RESULT_JSON, JSON.stringify(result), 'utf8');",
  '  process.exit(0);',
  '}',
  "if (mode === 'structured-error') {",
  "  result.status = 'failed'; result.benchmark = [];",
  "  result.error = { code: 'CPU_CANDIDATE_EXCEPTION', category: 'validation', phase: 'correctness', role: 'candidate', retryable: false, message: 'ValueError: network timeout inside a Python kernel', details: { exceptionType: 'ValueError' } };",
  '  result.correctness = { passed: false, total: 1, executedCases: 1, failure: result.error };',
  '  process.exitCode = 1;',
  '}',
  "if (mode !== 'early-result') await delay(mode === 'slow' ? 650 : 80);",
  "await writeFile(process.env.OPERATOR_LOCAL_C500_RESULT_JSON, JSON.stringify(result), 'utf8');",
  "if (mode === 'early-result') await delay(350);",
].join('\n');
await writeFile(fixture, worker, 'utf8');
process.env.OPERATOR_LOCAL_C500_DIR = taskRoot;
process.env.OPERATOR_RUNTIME_DIR = root;
process.env.OPERATOR_LOCAL_C500_COMMAND = '"' + process.execPath + '" "' + fixture + '"';
process.env.OPERATOR_HARDWARE_DISABLED = '1';
process.env.OPERATOR_LOCAL_CPU = '1';
delete process.env.OPERATOR_LOCAL_C500_MOCK;
delete process.env.OPERATOR_LOCAL_C500_MOCK_SCENARIO;
const { createLocalC500ServiceClient, createPosixGroupReleaseObserver } = await import(backendUrl.href);
const client = createLocalC500ServiceClient({ cancelStepMs: 250, cancelTimeoutMs: 2_500 });
const tasks = [];
const queues = [];
const payload = (requestId, fixtureMode = 'normal') => ({
  requestId, missionId: 'MIS_LOCAL_RECOVERY', operator: 'identity', fixtureMode,
  candidate: { digest: 'sha256:' + 'b'.repeat(64) }, matrix: { environments: ['CPU'] },
  hardware: ['CPU'], limits: { timeoutSeconds: 5 }, runPy: 'def run(inputs): return inputs\n',
});
const submit = async (input) => { const task = await client.submit(input); tasks.push(task.taskId); return task; };
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// A file the live worker is still writing can be observed truncated: `writeFile` is
// not atomic, so a reader arriving mid-write sees invalid JSON rather than a short
// but parseable file. Under the full parallel gate this surfaced as a real failure
// ("Unexpected end of JSON input") in a case that passes in isolation. Retry inside
// a bounded window instead — a permanently corrupt file still fails, just later.
const readJson = async (filename) => {
  const deadline = Date.now() + 1_000;
  for (;;) {
    try { return JSON.parse(await readFile(filename, 'utf8')); } catch (error) {
      if (error.code === 'ENOENT') return null;
      if (!(error instanceof SyntaxError) || Date.now() >= deadline) throw error;
      await wait(20);
    }
  }
};
const observe = async (read, predicate, timeout = 5_000) => {
  const deadline = Date.now() + timeout;
  let value;
  while (Date.now() < deadline) { value = await read(); if (predicate(value)) return value; await wait(30); }
  throw new Error('observation deadline: ' + JSON.stringify(value));
};
const ended = (snapshot) => ['completed', 'cancelled', 'failed'].includes(snapshot.status) && snapshot.resourceRelease?.confirmed;
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; } };
test('POSIX release observation binds the empty-census race to a confirming group probe', () => {
  const calls = [];
  let probes = 0, censuses = 0;
  const observer = createPosixGroupReleaseObserver({
    probeGroup: () => { calls.push('probe'); if (++probes === 3) throw Object.assign(new Error('gone'), { code: 'ESRCH' }); },
    readGroupMembers: () => { calls.push('census'); return ++censuses === 1 ? [{ pid: 41, state: 'S' }] : []; },
  });
  assert.equal(observer.observe(), false, 'a live member still owns the group');
  assert.equal(observer.observe(), true, 'kill(0) success followed by an empty census needs a fresh ESRCH');
  assert.deepEqual(calls, ['probe', 'census', 'probe', 'census', 'probe']);
});
test('POSIX release observation preserves permission, census and live-member uncertainty', () => {
  const gone = () => { throw Object.assign(new Error('gone'), { code: 'ESRCH' }); };
  const denied = () => { throw Object.assign(new Error('denied'), { code: 'EPERM' }); };
  const success = () => {};
  const observeWith = (probeGroup, readGroupMembers) => createPosixGroupReleaseObserver({ probeGroup, readGroupMembers }).observe();
  assert.equal(observeWith(gone, () => { throw new Error('must not census an absent group'); }), true);
  for (const probe of [denied, () => { throw Object.assign(new Error('invalid'), { code: 'EINVAL' }); }]) {
    let reads = 0;
    assert.equal(observeWith(probe, () => { reads++; return []; }), false);
    assert.equal(reads, 0);
  }
  assert.equal(observeWith(success, () => null), false);
  assert.equal(observeWith(success, () => { throw Object.assign(new Error('unreadable'), { code: 'EACCES' }); }), false);
  assert.equal(observeWith(success, () => [{ pid: 41, state: 'S' }, { pid: 42, state: 'Z' }]), false);
  assert.equal(observeWith(success, () => [{ pid: 41, state: '?' }]), false);
  assert.equal(observeWith(success, () => [{ pid: 41, state: 'Z' }, { pid: 42, state: 'Z' }]), true, 'retain the existing all-zombie policy');
  for (const secondProbe of [success, denied, () => { throw new Error('unreadable probe'); }]) {
    let probes = 0;
    assert.equal(observeWith(() => { if (++probes === 2) secondProbe(); }, () => []), false, 'empty census alone is not release proof');
    assert.equal(probes, 2, 'empty census must be reconciled against the current group');
  }
});
const failureReadText = (filename) => {
  const observedAtUtc = new Date().toISOString();
  try { return { observedAtUtc, text: readFileSync(filename, 'utf8') }; }
  catch (error) { return { observedAtUtc, error: { code: error.code ?? null, message: error.message } }; }
};
const failureProcSnapshot = (pid) => {
  if (!Number.isSafeInteger(pid) || pid <= 0) return { pid, status: 'invalid-pid' };
  if (process.platform !== 'linux') return { pid, status: 'proc-observation-unavailable' };
  const observed = failureReadText('/proc/' + pid + '/stat');
  if (observed.error) return { pid, status: 'unavailable-at-observation', ...observed };
  const boundary = observed.text.lastIndexOf(') ');
  const fields = boundary < 0 ? [] : observed.text.slice(boundary + 2).trim().split(/\s+/u);
  return { pid, status: fields.length > 19 ? 'observed-after-failure' : 'unparsed', ...observed,
    ...(fields.length > 19 ? { state: fields[0], ppid: fields[1], startTicks: fields[19] } : {}) };
};
const launches = async (taskId) => (await readFile(path.join(taskRoot, taskId, 'launches.log'), 'utf8')).trim().split(/\r?\n/).length;
const failureTaskArtifacts = (taskId) => {
  const observedAtUtc = new Date().toISOString();
  if (!/^local_c500_[A-F0-9]{32}$/.test(taskId)) return { observedAtUtc, taskId, error: 'unexpected fixture task identity' };
  const directory = path.join(taskRoot, taskId), entries = [], maxBytes = 4096;
  const ordinaryDirectory = target => {
    try { const info = lstatSync(target); return info.isDirectory() && !info.isSymbolicLink(); } catch { return false; }
  };
  if (!ordinaryDirectory(taskRoot) || !ordinaryDirectory(directory)) return { observedAtUtc, taskId, error: 'fixture directory is not ordinary' };
  const capture = relative => {
    let fd;
    try {
      const filename = path.join(directory, relative), info = lstatSync(filename);
      if (!info.isFile() || info.isSymbolicLink()) return { file: relative, error: 'not an ordinary fixture file' };
      fd = openSync(filename, 'r');
      const opened = fstatSync(fd);
      if (!opened.isFile() || opened.dev !== info.dev || opened.ino !== info.ino) return { file: relative, error: 'fixture file identity changed while opening' };
      const bytes = Buffer.alloc(Math.min(maxBytes, opened.size)), count = readSync(fd, bytes, 0, bytes.length, 0);
      return { file: relative, observedAtUtc: new Date().toISOString(), size: opened.size,
        createdAt: opened.birthtime.toISOString(), modifiedAt: opened.mtime.toISOString(), changedAt: opened.ctime.toISOString(),
        bytesRead: count, truncated: opened.size > count, text: bytes.subarray(0, count).toString('utf8') };
    } catch (error) { return { file: relative, observedAtUtc: new Date().toISOString(), error: { code: error.code ?? null } }; }
    finally { if (fd !== undefined) closeSync(fd); }
  };
  for (const name of ['execution-claim.json', 'execution-exit.json', 'launches.log',
    'runner.stdout.log', 'runner.stderr.log', 'runner.stdout.raw.log', 'runner.stderr.raw.log']) entries.push(capture(name));
  // Only this submitted fixture task's direct Job directories are inspected.
  // Never follow links, read config/environment, scan Temp or wait for receipts.
  let jobNames = [];
  try { jobNames = readdirSync(directory).filter(name => /^acagemm-job-[A-Za-z0-9]+$/.test(name)).sort(); }
  catch (error) { entries.push({ file: '.', error: { code: error.code ?? null } }); }
  for (const name of jobNames.slice(0, 2)) {
    if (!ordinaryDirectory(path.join(directory, name))) { entries.push({ file: name, error: 'not an ordinary fixture Job directory' }); continue; }
    for (const file of ['ready.json', 'receipt.json', 'ready.json.supervisor.json']) entries.push(capture(path.join(name, file)));
  }
  return { observedAtUtc, taskId, directory, observationPhase: 'after-original-first-case-failure-before-cleanup',
    maxBytesPerFile: maxBytes, jobDirectories: jobNames.slice(0, 2), omittedJobDirectories: Math.max(0, jobNames.length - 2), entries };
};

test('local durable execution ownership', { timeout: 60_000 }, async (t) => {
  try {
    await t.test('submit is content-bound and idempotent before and after adapter restart', async () => {
      const input = payload('idempotent');
      const submitted = await Promise.all(Array.from({ length: 6 }, () => client.submit(input)));
      const task = submitted[0];
      tasks.push(task.taskId);
      assert.ok(submitted.every((item) => item.taskId === task.taskId));
      assert.equal((await client.get(task.taskId)).status, 'waiting');
      const before = await readFile(path.join(taskRoot, task.taskId, 'task.json'), 'utf8');
      assert.equal((await client.findByRequestId(input.requestId, input.missionId, input)).taskId, task.taskId);
      await client.events(task.taskId);
      assert.equal(await readFile(path.join(taskRoot, task.taskId, 'task.json'), 'utf8'), before);
      await assert.rejects(client.submit({ ...input, runPy: 'def run(inputs): return 99\n' }), (error) => error.code === 'OPERATOR_TEST_REQUEST_CONFLICT');
      await assert.rejects(client.submit({ ...payload('reserved-oracle'), implementationFiles: { 'oracle.py': 'tampered' } }), (error) => error.code === 'LOCAL_C500_ARTIFACT_PATH_INVALID');
      const restarted = (await import(backendUrl.href + '?idempotent-restart')).createLocalC500ServiceClient();
      assert.equal((await restarted.submit(input)).taskId, task.taskId);
      try {
        await client.advance(task.taskId);
        const result = await observe(() => restarted.advance(task.taskId), ended);
        assert.equal(result.status, 'completed');
        assert.equal(await launches(task.taskId), 1);
      } catch (error) {
        try { writeSync(2, '[recovery-first-case-diagnostic] ' + JSON.stringify(failureTaskArtifacts(task.taskId)) + '\n'); }
        catch { /* Observation cannot replace the original failure or delay for cleanup. */ }
        throw error;
      }
    });

    await t.test('unchanged active polls retain the task file; new progress is persisted', async () => {
      const task = await submit(payload('unchanged-polls', 'slow'));
      await client.advance(task.taskId);
      await observe(() => readJson(path.join(taskRoot, task.taskId, 'execution-claim.json')), claim => Boolean(claim?.supervisorPid));
      // Capture the actual running document after the claim has been projected.
      await client.advance(task.taskId);
      const filename = path.join(taskRoot, task.taskId, 'task.json');
      const before = await stat(filename, { bigint: true });
      for (let i = 0; i < 3; i++) { await wait(15); const view = await client.advance(task.taskId); assert.equal(view.status, 'running'); assert.equal(view.resourceRelease.confirmed, false); }
      const after = await stat(filename, { bigint: true });
      assert.equal(after.mtimeNs, before.mtimeNs, 'unchanged polls must not replace task metadata');
      assert.equal(after.ino, before.ino);
      await writeFile(path.join(taskRoot, task.taskId, 'runner-status.json'), JSON.stringify({ progress: 37, message: 'CPU fixture progress' }));
      assert.equal((await client.advance(task.taskId)).progress, 37);
      assert.equal((await readJson(filename)).progress, 37, 'changed progress is durably projected');
      const complete = await observe(() => client.advance(task.taskId), ended);
      assert.equal(complete.status, 'completed'); assert.equal(await launches(task.taskId), 1);
    });

    await t.test('result written before process exit is not terminal evidence', async () => {
      const task = await submit(payload('early-result', 'early-result'));
      await client.advance(task.taskId);
      await observe(() => readJson(path.join(taskRoot, task.taskId, 'result.json')), Boolean);
      const running = await client.advance(task.taskId);
      assert.equal(running.status, 'running');
      assert.equal(running.resourceRelease.confirmed, false);
      const complete = await observe(() => client.advance(task.taskId), ended);
      assert.equal(complete.status, 'completed');
    });

    await t.test('actual parent process restart cannot spawn a claimed task twice', async () => {
      const input = payload('process-restart', 'slow');
      const source = 'const { createLocalC500ServiceClient } = await import(' + JSON.stringify(backendUrl.href) + ');'
        + 'const c = createLocalC500ServiceClient(); const task = await c.submit(' + JSON.stringify(input) + ');'
        + 'await c.advance(task.taskId); console.log(JSON.stringify(task)); process.exit(0);';
      const launcher = spawnSync(process.execPath, ['--input-type=module', '-e', source], {
        env: process.env, cwd: root, encoding: 'utf8', timeout: 4_000, windowsHide: true, maxBuffer: 128 * 1024,
      });
      assert.equal(launcher.error, undefined, launcher.error?.message);
      assert.equal(launcher.status, 0, launcher.stderr);
      const task = JSON.parse(launcher.stdout.trim());
      tasks.push(task.taskId);
      const lookup = await client.findByRequestId(input.requestId, input.missionId, input);
      assert.equal(lookup.taskId, task.taskId);
      const resumed = await client.advance(task.taskId);
      assert.ok(['running', 'quarantined', 'completed'].includes(resumed.status));
      const completed = await observe(() => client.advance(task.taskId), ended);
      assert.equal(completed.status, 'completed');
      assert.equal(completed.resourceRelease.confirmed, true);
      if (process.platform === 'win32') assert.equal(completed.executionClaim.jobObject, true);
      assert.equal(await launches(task.taskId), 1);
    });

    await t.test('lost submit response is recovered across queue recreation and executes once', async () => {
      let submitCalls = 0;
      const input = payload('lost-after-accept');
      const backend = {
        submit: async (input) => {
          submitCalls += 1;
          const accepted = await client.submit(input);
          tasks.push(accepted.taskId);
          throw Object.assign(new Error('response lost after durable acceptance'), { code: 'ECONNRESET' });
        },
        findByRequestId: client.findByRequestId, advance: client.advance, get: client.get, cancel: client.cancel,
      };
      const filename = path.join(root, 'lost-queue.jsonl');
      const first = createOperatorTestQueue({ serviceClient: backend, filePath: filename, ioTimeoutMs: 1_000 });
      queues.push(first);
      const queued = await first.submit(payload('lost-after-accept'));
      assert.equal((await first.process()).status, 'quarantined');
      await first.dispose();
      const recreated = createOperatorTestQueue({ serviceClient: backend, filePath: filename, ioTimeoutMs: 1_000 });
      queues.push(recreated);
      // 恢复查询与队列推进并发：同一个 requestId 不得因此产生第二个 runner。
      const [recoveryQuery] = await Promise.all([
        recreated.findByRequestId(input.requestId, input.missionId, input),
        recreated.process(),
      ]);
      assert.equal(recoveryQuery.taskId, queued.taskId, 'recovery query must return the same durable test request');
      await recreated.process();
      const complete = await observe(async () => { await recreated.process(); return recreated.readTask(queued.taskId); }, ended);
      assert.equal(complete.status, 'completed');
      assert.equal(submitCalls, 1);
      assert.equal(await launches(complete.remoteTaskId), 1);
      const settledQuery = await recreated.findByRequestId(input.requestId, input.missionId, input);
      assert.equal(settledQuery.taskId, queued.taskId);
      assert.equal(await launches(settledQuery.remoteTaskId), 1, 'a concurrent recovery query must not launch a duplicate runner');
    });

    await t.test('unknown orphan is quarantined and cannot relaunch, even with result bytes', async () => {
      const task = await submit(payload('unknown-orphan'));
      const directory = path.join(taskRoot, task.taskId);
      const record = await readJson(path.join(directory, 'task.json'));
      const claim = { ownerId: 'gone-owner', ownerPid: 999999, pid: 999998, supervisorPid: 999997, claimedAt: new Date().toISOString() };
      await writeFile(path.join(directory, 'execution-claim.json'), JSON.stringify(claim));
      await writeFile(path.join(directory, 'task.json'), JSON.stringify({ ...record, status: 'running', executionClaim: claim }));
      await writeFile(path.join(directory, 'result.json'), JSON.stringify({ benchmark: [], environment: { source: 'fixture', liveHardware: false } }));
      const unknown = await client.advance(task.taskId);
      assert.equal(unknown.status, 'quarantined');
      assert.equal(unknown.resourceRelease.confirmed, false);
      assert.equal(unknown.error.code, 'LOCAL_C500_EXECUTION_OWNER_UNKNOWN');
      const bounded = createLocalC500ServiceClient({ cancelTimeoutMs: 80 });
      const started = performance.now();
      assert.equal((await bounded.cancel(task.taskId)).status, 'quarantined');
      assert.ok(performance.now() - started < 500);
      assert.equal(await readJson(path.join(directory, 'owned-pids.json')), null);
      // This fixture has no real worker. A matching explicit exit receipt permits recovery.
      await writeFile(path.join(directory, 'execution-exit.json'), JSON.stringify({
        ownerId: claim.ownerId, exitCode: 0, completedAt: new Date().toISOString(),
        resourceRelease: { confirmed: true, status: 'confirmed', reason: 'Fixture has no worker.', deadline: null, nextAction: null },
      }));
      assert.equal((await client.advance(task.taskId)).status, 'completed');
    });

    await t.test('cancel kills and confirms a real descendant tree before terminal status', async () => {
      const task = await submit(payload('owned-tree', 'tree'));
      await client.advance(task.taskId);
      const pids = await observe(() => readJson(path.join(taskRoot, task.taskId, 'owned-pids.json')), Boolean);
      assert.ok(pids.every(alive));
      const started = performance.now();
      const cancelled = await client.cancel(task.taskId);
      assert.ok(performance.now() - started < 3_000);
      assert.equal(cancelled.status, 'cancelled', JSON.stringify(cancelled));
      assert.equal(cancelled.resourceRelease.confirmed, true);
      const marker = await readJson(path.join(taskRoot, task.taskId, 'cancel-request.json'));
      assert.ok(Date.parse(marker.deadlineAt) <= Date.parse(task.deadlineAt));
      assert.ok(Date.parse(marker.deadlineAt) - Date.parse(marker.requestedAt) <= 2_500);
      if (process.platform === 'win32') assert.equal(cancelled.executionClaim.jobObject, true, 'tree cancellation must exercise Job Objects, not WMI capability detection');
      else {
        assert.equal(cancelled.executionClaim.processGroupId, cancelled.executionClaim.pid);
        assert.equal(cancelled.executionClaim.sessionId, cancelled.executionClaim.pid);
        assert.equal(cancelled.executionClaim.processGroupSignal, 'negative-pid');
      }
      await observe(() => Promise.resolve(pids.map(alive)), (values) => values.every((value) => !value), 1_000);
      const before = await readFile(path.join(taskRoot, task.taskId, 'task.json'), 'utf8');
      assert.equal((await client.advance(task.taskId)).status, 'cancelled');
      assert.equal(await readFile(path.join(taskRoot, task.taskId, 'task.json'), 'utf8'), before);
      assert.equal(await launches(task.taskId), 1);
    });

    await t.test('POSIX process-group cleanup reaps descendants after leader exit', { skip: process.platform === 'win32' }, async () => {
      const task = await submit(payload('orphan-tree', 'orphan-tree'));
      await client.advance(task.taskId);
      const pids = await observe(() => readJson(path.join(taskRoot, task.taskId, 'owned-pids.json')), Boolean);
      // The fixture leader intentionally exits before the supervisor observes
      // it. A fast POSIX supervisor (especially under WSL) may already reap
      // the detached descendant before this read, so retain whether it was
      // observable and assert final release when it was.
      const descendantWasObserved = pids.slice(1).some(alive);
      const terminal = await observe(() => client.advance(task.taskId), ended);
      assert.equal(terminal.status, 'completed', JSON.stringify(terminal));
      assert.equal(terminal.resourceRelease.confirmed, true);
      if (process.platform !== 'win32') {
        assert.equal(terminal.executionClaim.processGroupId, terminal.executionClaim.pid);
        assert.equal(terminal.executionClaim.sessionId, terminal.executionClaim.pid);
      }
      if (descendantWasObserved) await observe(() => Promise.resolve(pids.map(alive)), (values) => values.every((value) => !value), 1_000);
    });

    await t.test('POSIX process-group cleanup waits for a signalled descendant after leader close', { skip: process.platform === 'win32' }, async () => {
      const task = await submit(payload('orphan-delayed-tree', 'orphan-delayed-tree'));
      await client.advance(task.taskId);
      const terminal = await observe(() => client.advance(task.taskId), ended);
      assert.equal(terminal.status, 'completed');
      assert.equal(terminal.resourceRelease.confirmed, true);
      const directory = path.join(taskRoot, task.taskId);
      const cleanup = await readJson(path.join(directory, 'leaf-cleanup.json'));
      assert.ok(cleanup?.releasedAt, 'SIGTERM grace must permit the descendant to finish before forced escalation');
      const receipt = await readJson(path.join(directory, 'execution-exit.json'));
      assert.equal(receipt.cancelReason, 'descendant_cleanup');
      assert.equal(receipt.resourceRelease.confirmed, true);
      assert.ok(['Owned process tree exited after cancellation.', 'Runner process and owned process tree have exited.'].includes(receipt.resourceRelease.reason));
      assert.ok(Date.parse(receipt.completedAt) >= Date.parse(cleanup.releasedAt));
      assert.equal(receipt.resourceRelease.deadline, task.deadlineAt, 'cleanup must retain the original task clock');
    });

    await t.test('absolute deadlines validate input, preserve legacy caps and never renew repeated requests', async () => {
      for (const deadline of ['invalid', '', 42, {}]) {
        await assert.rejects(client.submit({ ...payload('invalid-deadline-' + JSON.stringify(deadline)), deadline }),
          { code: 'OPERATOR_TEST_DEADLINE_INVALID' });
      }
      const legacy = await submit(payload('legacy-timeout-cap'));
      assert.equal(Date.parse(legacy.deadlineAt) - Date.parse(legacy.submittedAt), 5_000);
      const input = { ...payload('absolute-idempotent'), deadline: new Date(Date.now() + 4_000).toISOString() };
      const first = await submit(input);
      assert.equal(first.deadlineAt, input.deadline);
      await wait(70);
      const restarted = (await import(backendUrl.href + '?absolute-idempotent')).createLocalC500ServiceClient();
      const repeated = await restarted.submit(input);
      assert.equal(repeated.deadlineAt, first.deadlineAt);
      assert.equal(repeated.submittedAt, first.submittedAt);
      const earlier = await submit({ ...payload('relative-earlier'), deadline: new Date(Date.now() + 60_000).toISOString(), limits: { timeoutSeconds: 1 } });
      assert.equal(Date.parse(earlier.deadlineAt) - Date.parse(earlier.submittedAt), 1_000);
    });

    await t.test('absolute deadline survives queue waiting and resolver delay into the real CPU supervisor', async () => {
      const priorBackend = process.env.OPERATOR_TEST_BACKEND;
      let packaged;
      try {
        process.env.OPERATOR_TEST_BACKEND = 'local-shared-gpu';
        const port = await import(backendUrl.href + '?absolute-package-resolution');
        packaged = port.createLocalC500ServiceClient({ cancelStepMs: 250, cancelTimeoutMs: 2_500,
          packageResolver: async input => { await wait(180); return { runPy: input.runPy, oracleRunPy: input.runPy }; } });
      } finally {
        if (priorBackend === undefined) delete process.env.OPERATOR_TEST_BACKEND;
        else process.env.OPERATOR_TEST_BACKEND = priorBackend;
      }
      const queue = createOperatorTestQueue({ serviceClient: packaged, filePath: path.join(root, 'absolute-real-queue.jsonl'),
        ioTimeoutMs: 2_000, submitTimeoutMs: 3_000, taskTimeoutMs: 30_000 });
      queues.push(queue);
      const input = { ...payload('absolute-real-queue', 'tree'), deadline: new Date(Date.now() + 5_000).toISOString(),
        limits: { timeoutSeconds: 30 }, packageDigest: 'sha256:' + '1'.repeat(64), admissionId: 'sha256:' + '2'.repeat(64) };
      const queued = await queue.submit(input);
      await wait(150);
      const active = await observe(() => queue.get(queued.taskId), value => Boolean(value.remoteTaskId && value.executionStartedAt));
      tasks.push(active.remoteTaskId);
      const backend = await packaged.get(active.remoteTaskId);
      assert.equal(queued.deadlineAt, input.deadline);
      assert.equal(backend.deadlineAt, input.deadline);
      assert.ok(Date.parse(backend.submittedAt) - Date.parse(queued.submittedAt) >= 300, 'waiting and resolution consumed the allowance');
      const config = await readJson(path.join(taskRoot, active.remoteTaskId, 'execution-config.json'));
      assert.equal(config.deadlineAt, input.deadline);
      await observe(() => readJson(path.join(taskRoot, active.remoteTaskId, 'owned-pids.json')), pids => pids?.length === 2, 3_000);
      await queue.dispose(); // Remove queue cancellation as a possible substitute for the supervisor clock.
      const terminal = await observe(() => packaged.get(active.remoteTaskId), ended, 7_500);
      assert.equal(terminal.status, 'failed');
      assert.equal(terminal.error.code, 'LOCAL_C500_TASK_DEADLINE');
      const exit = await readJson(path.join(taskRoot, active.remoteTaskId, 'execution-exit.json'));
      assert.equal(exit.cancelReason, 'task_deadline');
      assert.equal(exit.resourceRelease.deadline, input.deadline);
      assert.equal(exit.resourceRelease.confirmed, true);
      assert.ok(Date.parse(exit.completedAt) < Date.parse(backend.submittedAt) + 30_000, 'local timeout did not replace the earlier cap');
      const pids = await readJson(path.join(taskRoot, active.remoteTaskId, 'owned-pids.json'));
      try {
        assert.ok(pids?.length && pids.every(pid => !alive(pid)), 'actual worker tree exited');
      } catch (error) {
        // Observe only after the original immediate verdict. Never retry alive,
        // wait for cleanup, or replace the assertion with a later observation.
        if (error.code === 'ERR_ASSERTION') {
          try {
            writeSync(2, '[recovery-release-diagnostic] ' + JSON.stringify({
              observedAtUtc: new Date().toISOString(), observer: { pid: process.pid, ppid: process.ppid },
              pidHints: pids, procSnapshots: Array.isArray(pids) ? pids.map(failureProcSnapshot) : [],
              executionExitAlreadyAsserted: exit,
              executionExitRawAfterFailure: failureReadText(path.join(taskRoot, active.remoteTaskId, 'execution-exit.json')),
              observationPhase: 'after-original-assertion-failed',
              identityComparison: 'unknown-without-prior-startTicks',
            }) + '\n');
          } catch { /* An observation failure cannot replace the original failure. */ }
        }
        throw error;
      }

      const expiredInput = { ...input, requestId: 'expired-in-resolver', deadline: new Date(Date.now() + 40).toISOString() };
      const expired = await packaged.submit(expiredInput);tasks.push(expired.taskId);
      assert.equal(expired.deadlineAt, expiredInput.deadline);
      assert.ok(Date.parse(expired.submittedAt) > Date.parse(expiredInput.deadline));
      await packaged.advance(expired.taskId);
      const refused = await observe(() => packaged.get(expired.taskId), ended);
      assert.equal(refused.status, 'failed');
      assert.equal(refused.resourceRelease.confirmed, true);
      await assert.rejects(readFile(path.join(taskRoot, expired.taskId, 'launches.log')), { code: 'ENOENT' });
      const expiredExit = await readJson(path.join(taskRoot, expired.taskId, 'execution-exit.json'));
      assert.equal(expiredExit.pid, null);
      assert.equal(expiredExit.cancelReason, 'task_deadline');
      assert.equal(expiredExit.resourceRelease.deadline, expiredInput.deadline);
      assert.equal((await packaged.submit(expiredInput)).deadlineAt, expiredInput.deadline);
    });

    await t.test('supervisor enforces total deadline independently of Runtime polling', async () => {
      const task = await submit({ ...payload('worker-deadline', 'tree'), limits: { timeoutSeconds: 0.3 } });
      await client.advance(task.taskId);
      const result = await observe(() => client.get(task.taskId), ended);
      assert.equal(result.status, 'failed', JSON.stringify(result));
      assert.equal(result.error.code, 'LOCAL_C500_TASK_DEADLINE');
      assert.equal(result.resourceRelease.confirmed, true);
      const pids = await readJson(path.join(taskRoot, task.taskId, 'owned-pids.json'));
      try {
        if (pids) assert.ok(pids.every((pid) => !alive(pid)));
      } catch (error) {
        if (error.code === 'ERR_ASSERTION') {
          try {
            writeSync(2, '[recovery-release-diagnostic] ' + JSON.stringify({
              observedAtUtc: new Date().toISOString(), observer: { pid: process.pid, ppid: process.ppid },
              case: 'supervisor-total-deadline-without-runtime-polling',
              pidHints: pids, procSnapshots: Array.isArray(pids) ? pids.map(failureProcSnapshot) : [],
              terminalAlreadyAsserted: result,
              executionExitRawAfterFailure: failureReadText(path.join(taskRoot, task.taskId, 'execution-exit.json')),
              executionClaimRawAfterFailure: failureReadText(path.join(taskRoot, task.taskId, 'execution-claim.json')),
              executionConfigRawAfterFailure: failureReadText(path.join(taskRoot, task.taskId, 'execution-config.json')),
              observationPhase: 'after-original-assertion-failed',
              identityComparison: 'unknown-without-prior-startTicks',
            }) + '\n');
          } catch { /* An observation failure cannot replace the original failure. */ }
        }
        throw error;
      }
    });

    await t.test('structured CPU correctness errors retain category, phase and role', async () => {
      const task = await submit(payload('kernel-error', 'structured-error'));
      await client.advance(task.taskId);
      const result = await observe(() => client.advance(task.taskId), ended);
      assert.equal(result.status, 'failed');
      assert.equal(result.error.code, 'CPU_CANDIDATE_EXCEPTION');
      assert.equal(result.error.category, 'validation');
      assert.equal(result.error.phase, 'correctness');
      assert.equal(result.error.role, 'candidate');
      assert.equal(result.error.details.exceptionType, 'ValueError');
      assert.equal(result.error.correctness.passed, false);
      assert.equal(result.result.environment.liveHardware, false);
    });

    await t.test('cancel racing completion has one irreversible atomic terminal record', async () => {
      const task = await submit(payload('terminal-race', 'early-result'));
      await client.advance(task.taskId);
      await observe(() => readJson(path.join(taskRoot, task.taskId, 'result.json')), Boolean);
      await Promise.all([client.cancel(task.taskId), client.advance(task.taskId)]);
      const terminal = await observe(() => client.advance(task.taskId), ended);
      assert.ok(['cancelled', 'completed'].includes(terminal.status));
      const bytes = await readFile(path.join(taskRoot, task.taskId, 'task.json'), 'utf8');
      await Promise.all([client.cancel(task.taskId), client.advance(task.taskId), client.get(task.taskId)]);
      assert.equal(await readFile(path.join(taskRoot, task.taskId, 'task.json'), 'utf8'), bytes);
      assert.equal(await launches(task.taskId), 1);
    });
  } finally {
    await Promise.all(queues.map((queue) => queue.dispose()));
    const cleanup = await Promise.all(tasks.map(async (taskId) => {
      try { return await client.cancel(taskId); }
      catch (error) { return { taskId, resourceRelease: { confirmed: false }, error: error.message }; }
    }));
    const unconfirmed = cleanup.filter((task) => task.resourceRelease?.confirmed !== true);
    if (unconfirmed.length) throw new Error('Cleanup could not confirm worker exit; task artifacts preserved at ' + root + ': ' + JSON.stringify(unconfirmed));
    await wait(100);
    await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});


// Explicit CPU replay of selected R9 evidence and R10 census. Paths and parent
// invocation are rebound to one temporary store and their inventory pins are
// recomputed. No archived source is imported/executed and no Linux acceptance
// is inferred from the trusted CPU process-census port below.
test('host-selected cancellation recovery retains physical unknown and requires every identity', { timeout: 60_000 }, async (t) => {
  const repository = process.cwd(), r9 = path.join(repository, 'output/iteration-throughput-20261019-repair-9');
  const downloaded = path.join(r9, 'run-downloaded'), nativeId = 'local_c500_CBFC299E75D327D9386AC1228FC50579';
  const archiveNative = path.join(downloaded, 'shared-evidence/runtime/local-c500-tasks', nativeId);
  const hash = raw => createHash('sha256').update(raw).digest('hex');
  const sourcePaths = { task: path.join(archiveNative, 'task.json'), claim: path.join(archiveNative, 'execution-claim.json'),
    exit: path.join(archiveNative, 'execution-exit.json'), executionConfig: path.join(archiveNative, 'execution-config.json'), cancel: path.join(archiveNative, 'cancel-request.json'),
    ownedQueue: path.join(downloaded, 'shared-evidence/owned-queue.json'), summary: path.join(downloaded, 'paid-summary.json'), startup: path.join(downloaded, 'startup.json'),
    ownerInput: path.join(downloaded, 'owner-input.json'), ownerResult: path.join(downloaded, 'owner-result.json'), config: path.join(downloaded, 'config.json'),
    manifest: path.join(downloaded, 'deployment-manifest.json'), sourceFreeze: path.join(r9, 'source-freeze.json'), sshReceipt: path.join(r9, 'run/ssh-paid-receipt.json'),
    extraction: path.join(r9, 'run-extraction.json'), index: path.join(downloaded, 'paid-evidence-inventory.json'),
    bootAnchor: path.join(r9, 'deployment/stop-retained-mission-run-3/result.json'), census: path.join(repository, 'output/iteration-throughput-20261019-repair-10/deployment/recovery-context-2.json') };
  const sourceRaw = {}, original = {}, sourceHashes = {};
  for (const [role, filename] of Object.entries(sourcePaths)) { sourceRaw[role] = await readFile(filename); original[role] = JSON.parse(sourceRaw[role]); sourceHashes[role] = hash(sourceRaw[role]); }
  assert.equal(original.task.taskId, nativeId); assert.equal(original.exit.resourceRelease.confirmed, false); assert.equal(original.task.result, null);
  assert.equal(original.census.census.complete, true); assert.ok(original.summary.execution.processEvidence.descendants.length > 3);
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'operator-selected-cancel-')));
  const runtimeHome = path.join(temporary, 'home'), runtime = path.join(runtimeHome, 'runtime'), taskDirectory = path.join(runtimeHome, 'local-c500-tasks');
  const native = path.join(taskDirectory, nativeId), savedEnvironment = { ...process.env };
  Object.assign(process.env, { OPERATOR_RUNTIME_DIR: runtime, OPERATOR_LOCAL_C500_DIR: taskDirectory, OPERATOR_TEST_BACKEND: 'local-metax-c500', OPERATOR_HARDWARE_DISABLED: '1', OPERATOR_AUTO_TICK: '0' });
  delete process.env.OPERATOR_LOCAL_C500_COMMAND; delete process.env.OPERATOR_LOCAL_C500_MOCK; delete process.env.OPERATOR_LOCAL_C500_SIMULATION;
  const module = await import(backendUrl.href + '?selected-cancel-cpu=' + Date.now());
  const names = { task: 'task.json', claim: 'execution-claim.json', exit: 'execution-exit.json', executionConfig: 'execution-config.json', cancel: 'cancel-request.json' };
  const archived = Object.fromEntries(Object.entries(names).map(([role, name]) => [role, `shared-evidence/runtime/local-c500-tasks/${nativeId}/${name}`]));
  Object.assign(archived, { ownedQueue: 'shared-evidence/owned-queue.json', summary: 'paid-summary.json', startup: 'startup.json', ownerInput: 'owner-input.json', ownerResult: 'owner-result.json', config: 'config.json', manifest: 'deployment-manifest.json' });
  const canonicalRaw = value => Buffer.from(JSON.stringify(value, null, 2) + '\n');
  const freshCensus = () => { const selected = structuredClone(original.census.census), time = Date.now();
    selected.uptimeSeconds += (time - Date.parse(selected.completedAt)) / 1000;
    selected.startedAt = selected.completedAt = new Date(time).toISOString(); return selected; };
  const make = async (label, { mutate = () => {}, mutateInput = () => {}, inspect = () => {} } = {}) => {
    const folder = path.join(temporary, label), evidence = path.join(folder, 'evidence'); await mkdir(evidence, { recursive: true });
    const docs = structuredClone(original), refs = {}, raws = {};
    for (const role of ['startup', 'ownerInput', 'config', 'summary']) docs[role].root = temporary;
    for (const role of ['startup', 'ownerInput', 'config']) docs[role].runtimeHome = runtimeHome;
    docs.startup.health.testBackend.taskRoot = taskDirectory;
    docs.executionConfig.argv = [path.join(temporary, 'unused-python'), path.join(temporary, 'tools/metax-c500/runner.py')];
    const ownerInputPath = path.join(evidence, 'owner-input.json');
    docs.summary.execution.argv[1] = path.join(evidence, 'remote-owner.mjs'); docs.summary.execution.argv[2] = ownerInputPath;
    // The immutable deployment still declares the same existing owner filename;
    // move its CPU invocation to that declared relative location, never add code.
    const ownerRow = docs.manifest.files.find(row => row.path.endsWith('/run/remote-owner.mjs')); assert.ok(ownerRow);
    docs.summary.execution.argv[1] = path.join(temporary, ...ownerRow.path.split('/'));
    const invocationFolder = path.dirname(docs.summary.execution.argv[1]); await mkdir(invocationFolder, { recursive: true });
    docs.summary.execution.argv[2] = path.join(invocationFolder, 'owner-input.json');
    mutate(docs);
    const writeRole = async role => { const same = JSON.stringify(docs[role]) === JSON.stringify(original[role]);
      const raw = same ? sourceRaw[role] : canonicalRaw(docs[role]);
      const filename = role === 'ownerInput' ? docs.summary.execution.argv[2] : path.join(evidence, role + '.json');
      await writeFile(filename, raw); refs[role] = { path: await realpath(filename), bytes: raw.length, sha256: hash(raw) }; raws[role] = raw; };
    for (const role of Object.keys(docs).filter(role => !['config', 'index', 'extraction'].includes(role))) await writeRole(role);
    docs.config.startup.sha256 = refs.startup.sha256; await writeRole('config');
    for (const [role, archivePath] of Object.entries(archived)) for (const rows of [docs.index.files, docs.extraction.extractedFiles]) {
      const row = rows.find(row => row.path === archivePath); assert.ok(row, role); Object.assign(row, { bytes: refs[role].bytes, sha256: refs[role].sha256 });
    }
    await writeRole('index'); docs.extraction.indexSha256 = refs.index.sha256;
    const indexRow = docs.extraction.extractedFiles.find(row => row.path === 'paid-evidence-inventory.json'); assert.ok(indexRow);
    Object.assign(indexRow, { bytes: refs.index.bytes, sha256: refs.index.sha256 }); await writeRole('extraction');
    const body = { schemaVersion: 'operator-studio.local-c500-cancellation-recovery-input/v1', root: temporary, runtimeHome, taskRoot: taskDirectory,
      queueTaskId: docs.ownedQueue[0].taskId, nativeTaskId: nativeId, requestId: docs.task.submissionPayload.requestId, missionId: docs.task.submissionPayload.missionId,
      packageDigest: docs.task.submissionPayload.packageDigest, payloadSha256: hash(JSON.stringify(docs.task.submissionPayload)), originalDeadlineAt: docs.task.deadlineAt,
      originalSourceFreezeSha256: sourceHashes.sourceFreeze, originalManifestSha256: sourceHashes.manifest, refs };
    mutateInput(body); const raw = canonicalRaw(body), file = path.join(folder, 'host-selected.json'); await writeFile(file, raw);
    let censuses = 0;
    const verifier = module.createLocalC500CancellationRecoveryVerifier({ file, sha256: hash(raw), root: temporary, inspectProcesses: async options => {
      assert.equal(options.clockTicksPerSecond, original.census.census.clockTicksPerSecond); censuses++; const value = freshCensus(); inspect(value); return value;
    } });
    return { body, docs, raws, verifier, censuses: () => censuses, originals: Object.fromEntries(Object.keys(names).map(role => [role, raws[role]])) };
  };
  const install = async fixture => { await rm(native, { recursive: true, force: true }); await mkdir(native, { recursive: true });
    for (const [role, name] of Object.entries(names)) await writeFile(path.join(native, name), fixture.originals[role]); };
  const snapshot = async () => Object.fromEntries(await Promise.all(Object.entries(names).map(async ([role, name]) => [role, hash(await readFile(path.join(native, name)))])));
  const create = verifier => module.createLocalC500ServiceClient({ verifyCancellationRecovery: verifier, cancelTimeoutMs: 40,
    packageResolver: async () => structuredClone(original.task.payload), inspectEnvironmentFailure: async () => null });
  const reject = async (label, options) => { const fixture = await make(label, options); await assert.rejects(fixture.verifier({ task: fixture.docs.task, originals: fixture.originals }), { code: 'LOCAL_C500_CANCELLATION_RECOVERY_REJECTED' }); };
  try {
    await t.test('actual JSON shape replay, complete original tree and fresh trusted CPU census produce cancellation-only proof', async () => {
      const fixture = await make('positive'); const proof = await fixture.verifier({ task: fixture.docs.task, originals: fixture.originals });
      assert.equal(proof.confirmed, true); assert.equal(proof.originalPhysicalRelease, 'unconfirmed'); assert.equal(proof.originalTaskSha256, hash(sourceRaw.task));
      assert.equal(proof.ownedIdentities.length, original.summary.execution.processEvidence.descendants.length + 1); assert.equal(fixture.censuses(), 1);
      assert.equal(proof.originalDeadlineAt, original.task.deadlineAt); assert.equal(proof.originalSourceFreezeSha256, sourceHashes.sourceFreeze);
    });
    for (const [label, options] of [
      ['missing-native-descendant', { mutate: d => { d.summary.execution.processEvidence.descendants = d.summary.execution.processEvidence.descendants.filter(row => row.pid !== d.claim.supervisorPid); } }],
      ['invalid-parent-start-ticks', { mutate: d => { d.summary.execution.processEvidence.directChild.startTicks = '1'; } }],
      ['different-boot', { inspect: c => { c.bootAfter = 'different-boot'; } }],
      ['native-PGID-still-live', { inspect: c => { c.rows[0].groupId = original.claim.processGroupId; } }],
      ['native-session-still-live', { inspect: c => { c.rows[0].sessionId = original.claim.sessionId; } }],
      ['same-PID-start-still-live', { inspect: c => { const row = { pid: original.claim.pid, ppid: 1, startTicks: original.summary.execution.processEvidence.descendants.find(row => row.pid === original.claim.pid).startTicks, state: 'R', groupId: 1, sessionId: 1, bootId: c.bootBefore }; c.rows.push(row); c.PIDsBefore.push(row.pid); c.PIDsAfter.push(row.pid); } }],
      ['unstable-PID-census', { inspect: c => { c.PIDsAfter.pop(); } }],
      ['incomplete-census', { inspect: c => { c.complete = false; } }],
      ['incomplete-parent', { mutate: d => { d.summary.execution.resourceRelease.confirmed = false; } }],
      ['no-source', { mutateInput: b => { delete b.refs.sourceFreeze; } }],
      ['wrong-claim-digest', { mutateInput: b => { b.refs.claim.sha256 = '0'.repeat(64); } }],
      ['wrong-request', { mutateInput: b => { b.requestId += '-foreign'; } }],
      ['wrong-mission', { mutateInput: b => { b.missionId += '-foreign'; } }],
      ['wrong-package', { mutateInput: b => { b.packageDigest = 'sha256:' + '0'.repeat(64); } }],
      ['renewed-original-deadline', { mutateInput: b => { b.originalDeadlineAt = new Date(Date.parse(b.originalDeadlineAt) + 1000).toISOString(); } }],
      ['payload-digest-conflict', { mutateInput: b => { b.payloadSha256 = '0'.repeat(64); } }],
      ['old-census-not-current-proof', { inspect: c => { c.startedAt = c.completedAt = original.census.census.completedAt; } }],
    ]) await t.test(label, () => reject(label, options));
    await t.test('unconfigured verifier and caller-forged cancellation arguments retain legacy quarantine', async () => {
      assert.equal(module.createLocalC500CancellationRecoveryVerifier(), null);
      const fixture = await make('unconfigured'); await install(fixture); let calls = 0;
      const result = await create(null).cancel(nativeId, { verifyCancellationRecovery: async () => { calls++; return { confirmed: true }; }, recoveryProof: { confirmed: true } });
      assert.equal(calls, 0); assert.equal(result.resourceRelease.confirmed, false); assert.equal(result.status, 'quarantined');
      await assert.rejects(readFile(path.join(native, 'execution-release-recovery.json')), { code: 'ENOENT' });
    });
    await t.test('refused recovery leaves all five native originals unchanged', async () => {
      const fixture = await make('adapter-refused', { mutateInput: b => { b.payloadSha256 = '0'.repeat(64); } }); await install(fixture); const before = await snapshot();
      await assert.rejects(create(fixture.verifier).cancel(nativeId), { code: 'LOCAL_C500_CANCELLATION_RECOVERY_REJECTED' }); assert.deepEqual(await snapshot(), before);
      await assert.rejects(readFile(path.join(native, 'execution-release-recovery.json')), { code: 'ENOENT' });
    });
    for (const mode of ['conflicting-json', 'unknown-json', 'directory']) await t.test('recovery receipt refuses ' + mode, async () => {
      const fixture = await make('receipt-' + mode); await install(fixture); const before = await snapshot(), receipt = path.join(native, 'execution-release-recovery.json');
      if (mode === 'directory') await mkdir(receipt); else await writeFile(receipt, mode === 'unknown-json' ? '{' : JSON.stringify({ confirmed: true, taskId: 'foreign' }));
      await assert.rejects(create(fixture.verifier).cancel(nativeId), { code: 'LOCAL_C500_CANCELLATION_RECOVERY_REJECTED' }); assert.deepEqual(await snapshot(), before);
      if (mode !== 'directory') assert.equal(await readFile(receipt, 'utf8'), mode === 'unknown-json' ? '{' : JSON.stringify({ confirmed: true, taskId: 'foreign' }));
    });
    await t.test('an unselected native task receives no recovery authority', async () => {
      const fixture = await make('unselected');
      assert.equal(await fixture.verifier({ task: { ...fixture.docs.task, taskId: 'local_c500_' + 'A'.repeat(32) }, originals: fixture.originals }), null);
      assert.equal(fixture.censuses(), 0);
    });
    await t.test('unknown receipt-write outcome cannot close task; a verified append can finish the crash gap', async () => {
      const fixture = await make('write-unknown'); await install(fixture); const before = await snapshot(), client = create(fixture.verifier);
      const io = await import('node:fs/promises'), { syncBuiltinESMExports } = await import('node:module');
      const saved = io.default.writeFile, receipt = path.join(native, 'execution-release-recovery.json'); let writes = 0;
      // Exact fixture-only I/O fault: publication happened, acknowledgement was
      // lost. Only the exact metadata-lock wx write uses the unchanged I/O port;
      // every unrelated path is refused while this narrow port is installed.
      io.default.writeFile = async (filename, bytes, options) => {
        assert.equal(options.flag, 'wx');
        if (filename === path.join(native, 'metadata.lock')) return saved(filename, bytes, options);
        assert.equal(filename, receipt); writes++;
        await saved(filename, bytes, options);
        throw Object.assign(Error('CPU fixture: append acknowledgement unknown'), { code: 'EIO' });
      };
      syncBuiltinESMExports();
      try { await assert.rejects(client.cancel(nativeId), { code: 'EIO' }); }
      finally { io.default.writeFile = saved; syncBuiltinESMExports(); }
      assert.equal(writes, 1); assert.deepEqual(await snapshot(), before, 'task cannot become terminal before append acknowledgement');
      const written = await readFile(receipt); assert.equal(JSON.parse(written).originalPhysicalRelease, 'unconfirmed');
      const recovered = await client.cancel(nativeId); assert.equal(recovered.status, 'cancelled'); assert.equal(recovered.result, null);
      assert.deepEqual(await readFile(receipt), written, 'crash-gap recovery reuses the exact verified append');
      assert.deepEqual(recovered.error, original.task.error);
    });
    await t.test('success appends one recovery receipt, preserves original error/physical false and cannot restart on repeat', async () => {
      const fixture = await make('adapter-success'); await install(fixture); const before = await snapshot(), client = create(fixture.verifier);
      const result = await client.cancel(nativeId); assert.equal(result.status, 'cancelled'); assert.equal(result.result, null); assert.equal(result.resourceRelease.confirmed, true);
      assert.deepEqual(result.error, original.task.error); assert.equal(result.deadlineAt, original.task.deadlineAt);
      const receipt = path.join(native, 'execution-release-recovery.json'), receiptBytes = await readFile(receipt), terminal = await readFile(path.join(native, 'task.json'));
      const saved = JSON.parse(receiptBytes); assert.equal(saved.originalPhysicalRelease, 'unconfirmed'); assert.equal(saved.terminalStatus, 'cancelled'); assert.deepEqual(saved.originalError, original.task.error);
      for (const role of ['claim', 'exit', 'executionConfig', 'cancel']) assert.equal((await snapshot())[role], before[role]);
      assert.equal(JSON.parse(await readFile(path.join(native, 'execution-exit.json'))).resourceRelease.confirmed, false);
      assert.equal((await client.cancel(nativeId)).status, 'cancelled'); assert.equal((await client.advance(nativeId)).status, 'cancelled');
      assert.equal((await client.submit(structuredClone(original.task.submissionPayload))).status, 'cancelled');
      assert.deepEqual(await readFile(receipt), receiptBytes); assert.deepEqual(await readFile(path.join(native, 'task.json')), terminal);
      assert.deepEqual((await readdir(taskDirectory)).filter(name => name.startsWith('local_c500_')), [nativeId]);
      for (const name of ['runner-supervisor.mjs', 'launches.log', 'result.json']) await assert.rejects(readFile(path.join(native, name)), { code: 'ENOENT' });
    });
  } finally {
    for (const [role, filename] of Object.entries(sourcePaths)) assert.equal(hash(await readFile(filename)), sourceHashes[role], 'original selected evidence changed: ' + role);
    for (const name of Object.keys(process.env)) if (!(name in savedEnvironment)) delete process.env[name]; Object.assign(process.env, savedEnvironment);
    await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});


test('metadata lock reads retry only Windows EPERM/EBUSY within the original two seconds', { timeout: 10_000 }, async (t) => {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'operator-lock-read-'))), nativeRoot = path.join(temporary, 'tasks');
  const environment = { ...process.env }, descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  Object.assign(process.env, { OPERATOR_LOCAL_C500_DIR: nativeRoot, OPERATOR_RUNTIME_DIR: temporary, OPERATOR_TEST_BACKEND: 'local-c500', OPERATOR_HARDWARE_DISABLED: '1' });
  delete process.env.OPERATOR_LOCAL_C500_COMMAND; delete process.env.OPERATOR_LOCAL_C500_MOCK; delete process.env.OPERATOR_LOCAL_C500_SIMULATION;
  const backend = await import(backendUrl.href + '?lock-read-cpu=' + Date.now()), adapter = backend.createLocalC500ServiceClient();
  const io = await import('node:fs/promises'), { syncBuiltinESMExports } = await import('node:module'), read = io.default.readFile;
  const records = [];
  const exercise = async (label, codes, platform = process.platform) => {
    const input = payload('transient-read-' + label), task = await adapter.submit(input); records.push(task.taskId);
    const metadata = path.join(nativeRoot, task.taskId, 'metadata.lock'), errors = codes.map(code => Object.assign(Error('CPU injected exact lock read: ' + code), { code }));
    let injected = 0;
    io.default.readFile = async (filename, ...options) => {
      if (filename === metadata && injected < errors.length) throw errors[injected++];
      return read(filename, ...options);
    };
    syncBuiltinESMExports();
    const started = performance.now(); let outcomes;
    try {
      if (platform !== process.platform) Object.defineProperty(process, 'platform', { ...descriptor, value: platform });
      outcomes = await Promise.allSettled(Array.from({ length: 6 }, () => adapter.submit(input)));
    } finally {
      Object.defineProperty(process, 'platform', descriptor); io.default.readFile = read; syncBuiltinESMExports();
    }
    assert.equal(injected, codes.length, 'the actual contended metadata.lock read was reached');
    assert.ok(performance.now() - started < 2_000, 'the original lock admission allowance remains two seconds');
    const persisted = await adapter.get(task.taskId); assert.equal(persisted.deadlineAt, task.deadlineAt); assert.equal(persisted.submittedAt, task.submittedAt);
    assert.equal(persisted.resourceRelease.confirmed, true); assert.equal(persisted.status, 'waiting');
    await assert.rejects(readFile(metadata), { code: 'ENOENT' });
    return { task, outcomes, errors };
  };
  try {
    await t.test('real six-way contention survives exactly two Windows transient reads', { skip: process.platform !== 'win32' }, async () => {
      const { task, outcomes } = await exercise('windows', ['EPERM', 'EBUSY']);
      assert.ok(outcomes.every(value => value.status === 'fulfilled' && value.value.taskId === task.taskId));
    });
    await t.test('an unrelated lock read error is returned rather than retried', async () => {
      const { outcomes, errors } = await exercise('other-error', ['EACCES']);
      assert.equal(outcomes.filter(value => value.status === 'rejected').length, 1);
      assert.equal(outcomes.find(value => value.status === 'rejected').reason, errors[0]);
    });
    await t.test('the non-Windows branch does not gain Windows transient retry', { skip: process.platform === 'win32' && descriptor.configurable !== true }, async () => {
      // On Windows this changes only the readable branch selector during six
      // nonexecuting submits. It is not Linux filesystem/kernel acceptance.
      const { outcomes, errors } = await exercise('non-windows', ['EPERM'], process.platform === 'win32' ? 'linux' : process.platform);
      assert.equal(outcomes.filter(value => value.status === 'rejected').length, 1);
      assert.equal(outcomes.find(value => value.status === 'rejected').reason, errors[0]);
    });
  } finally {
    Object.defineProperty(process, 'platform', descriptor); io.default.readFile = read; syncBuiltinESMExports();
    for (const taskId of records) assert.equal((await adapter.cancel(taskId)).resourceRelease.confirmed, true);
    for (const name of Object.keys(process.env)) if (!(name in environment)) delete process.env[name]; Object.assign(process.env, environment);
    await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});


test('cancel caller and marker share the original task-capped deadline', { timeout: 5_000 }, async () => {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'operator-cancel-cap-')));
  const environment = { ...process.env }, nativeRoot = path.join(temporary, 'tasks');
  try {
    Object.assign(process.env, { OPERATOR_LOCAL_C500_DIR: nativeRoot, OPERATOR_RUNTIME_DIR: temporary, OPERATOR_TEST_BACKEND: 'local-c500', OPERATOR_HARDWARE_DISABLED: '1' });
    delete process.env.OPERATOR_LOCAL_C500_COMMAND; delete process.env.OPERATOR_LOCAL_C500_MOCK;
    const adapter = (await import(backendUrl.href + '?cancel-cap-cpu=' + Date.now())).createLocalC500ServiceClient({ cancelTimeoutMs: 2_500 });
    const deadline = new Date(Date.now() + 250).toISOString();
    const task = await adapter.submit({ ...payload('cancel-cap-no-worker'), deadline });
    const directory = path.join(nativeRoot, task.taskId);
    // Unknown CPU claim, no worker: timeout cannot be mistaken for release.
    await writeFile(path.join(directory, 'execution-claim.json'), JSON.stringify({ ownerId: 'unobserved-cpu-owner', ownerPid: 999999, pid: 999998, supervisorPid: 999997, claimedAt: new Date().toISOString() }));
    const started = performance.now(), result = await adapter.cancel(task.taskId);
    assert.ok(performance.now() - started < 500, 'the original task cap cannot become a new 2.5-second allowance');
    assert.equal(result.status, 'quarantined'); assert.equal(result.resourceRelease.confirmed, false);
    assert.equal(result.error.code, 'LOCAL_C500_CANCEL_UNCONFIRMED');
    const marker = await readJson(path.join(directory, 'cancel-request.json'));
    assert.equal(marker.deadlineAt, deadline); assert.equal(result.resourceRelease.deadline, deadline);
    assert.equal(result.deadlineAt, task.deadlineAt); assert.equal(result.submittedAt, task.submittedAt);
    await assert.rejects(readFile(path.join(directory, 'runner-supervisor.mjs')), { code: 'ENOENT' });
  } finally {
    for (const name of Object.keys(process.env)) if (!(name in environment)) delete process.env[name]; Object.assign(process.env, environment);
    await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});

test('Windows supervisor waits for the original Job result without treating terminate acknowledgement as release', { skip: process.platform !== 'win32', timeout: 15_000 }, async (t) => {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'operator-cancel-result-')));
  const source = await readFile(backendUrl, 'utf8');
  const begin = 'const supervisorSource = String.raw`', end = '\n`;\n// Reuse the task-owned supervisor';
  const normalized = source.replace(/\r\n/g, '\n'), start = normalized.indexOf(begin) + begin.length, stop = normalized.indexOf(end, start);
  assert.ok(start >= begin.length && stop > start, 'exercise the exact production supervisor source');
  const supervisor = path.join(temporary, 'runner-supervisor.mjs'), jobModule = path.join(temporary, 'cpu-job-port.mjs');
  const template = normalized.slice(start, stop), observerSlot = '${createPosixGroupReleaseObserver.toString()}';
  assert.equal(template.split(observerSlot).length, 2, 'the production supervisor embeds the original observer exactly once');
  // Source extraction preserves String.raw bytes but does not evaluate its one
  // substitution. Embed the same exported function as the production template.
  await writeFile(supervisor, template.replace(observerSlot, () => createPosixGroupReleaseObserver.toString()));
  // A labelled CPU port controls only Job completion timing. It creates no Job,
  // worker, GPU or hardware evidence; the actual supervisor and filesystem run.
  await writeFile(jobModule, [
    "import { readFile, writeFile, rename } from 'node:fs/promises';",
    "import path from 'node:path';",
    'let resolveResult, rejectResult, calls = 0, config, dir, capture;',
    'export const jobObjectSupported = () => true;',
    'export const spawnJobObjectProcess = async options => {',
    '  dir = options.tempRoot; config = JSON.parse(await readFile(path.join(dir, "fixture.json")));',
    '  const result = new Promise((resolve, reject) => { resolveResult = resolve; rejectResult = reject; });',
    '  capture = setInterval(async () => { try { const raw = await readFile(path.join(dir, "execution-exit.json")); await writeFile(path.join(dir, "first-exit.json"), raw, {flag:"wx"}); } catch {} }, 5);',
    '  setTimeout(async () => { const request = {nonce:"cpu-request",reason:"user",requestedAt:new Date().toISOString()};',
    '    if (config.marker !== "legacy") request.deadlineAt = config.marker === "invalid" ? "invalid" : new Date(Date.now() + config.cancelMs).toISOString();',
    '    await writeFile(path.join(dir,"fixture-request.json"),JSON.stringify(request));',
    '    await writeFile(path.join(dir,"cancel-request.tmp"),JSON.stringify(request)); await rename(path.join(dir,"cancel-request.tmp"),path.join(dir,"cancel-request.json"));',
    '  }, 20);',
    '  return {helperPid:process.pid,result};',
    '};',
    'export const terminateJobObject = async () => {',
    '  calls += 1; await writeFile(path.join(dir,"terminate-count.json"),JSON.stringify({calls,at:new Date().toISOString()}));',
    '  if (config.failFirst && calls === 1) throw Object.assign(Error("CPU first terminate failure"),{code:"CPU_TERMINATE_FAILED"});',
    '  if (calls === (config.failFirst ? 2 : 1)) setTimeout(() => {',
    '    if (config.rejectResult) rejectResult(Error("CPU invalid original Job receipt"));',
    '    else resolveResult({exitCode:1,release:config.release || "confirmed",releaseProof:{activeProcessCount:config.active ?? 0,confirmed:config.release !== "unconfirmed"}});',
    '    setTimeout(() => clearInterval(capture), 80);',
    '  }, config.resultMs);',
    '};',
  ].join('\n'));
  try {
    for (const scenario of [
      { name: 'delayed complete result uses one forceful request', resultMs: 180, cancelMs: 600, calls: 1, firstConfirmed: true },
      { name: 'acknowledgement with late result remains unconfirmed at cutoff', resultMs: 450, cancelMs: 150, calls: 1, firstConfirmed: false },
      { name: 'original task cap is earlier than the marker allowance', resultMs: 450, cancelMs: 900, taskMs: 250, calls: 1, firstConfirmed: false },
      { name: 'zero-member proof remains mandatory', resultMs: 180, cancelMs: 600, active: 1, release: 'unconfirmed', calls: 1, firstConfirmed: false },
      { name: 'rejected original result never becomes release', resultMs: 180, cancelMs: 600, rejectResult: true, calls: 1, firstConfirmed: false },
      { name: 'legacy marker retains its original escalation', resultMs: 180, marker: 'legacy', calls: 2, firstConfirmed: false },
      { name: 'invalid deadline retains its original escalation', resultMs: 180, marker: 'invalid', calls: 2, firstConfirmed: false },
      { name: 'failed first terminate retains escalation', resultMs: 180, cancelMs: 600, failFirst: true, calls: 2, firstConfirmed: false },
    ]) await t.test(scenario.name, async () => {
      const directory = path.join(temporary, String(scenario.name).replace(/[^a-z]/gi, '-')); await mkdir(directory);
      const deadlineAt = new Date(Date.now() + (scenario.taskMs || 3_000)).toISOString();
      await writeFile(path.join(directory, 'execution-config.json'), JSON.stringify({ command: 'unused CPU port', deadlineAt, cancelStepMs: 20 }));
      await writeFile(path.join(directory, 'execution-claim.json'), JSON.stringify({ ownerId: 'cpu-owner', claimedAt: new Date().toISOString() }));
      await writeFile(path.join(directory, 'fixture.json'), JSON.stringify(scenario));
      const result = spawnSync(process.execPath, [supervisor, directory], { env: { ...process.env, OPERATOR_WINDOWS_JOB_OBJECT_MODULE: jobModule, OPERATOR_PROCESS_BOUNDARY: 'shared-host' }, windowsHide: true, encoding: 'utf8', timeout: 3_000 });
      assert.equal(result.status, 0, result.stderr || String(result.error)); assert.equal(result.signal, null);
      const first = await readJson(path.join(directory, 'first-exit.json')), terminal = await readJson(path.join(directory, 'execution-exit.json'));
      assert.equal((await readJson(path.join(directory, 'terminate-count.json'))).calls, scenario.calls);
      assert.equal(first.resourceRelease.confirmed, scenario.firstConfirmed); assert.equal(first.closed, scenario.firstConfirmed || scenario.active === 1 || Boolean(scenario.rejectResult));
      if (!scenario.firstConfirmed) assert.equal(first.resourceRelease.status, 'quarantined');
      if (scenario.firstConfirmed) { assert.equal(terminal.closed, true); assert.equal(terminal.jobTerminalReceipt.releaseProof.activeProcessCount, 0); }
      if (scenario.active || scenario.rejectResult) assert.equal(terminal.resourceRelease.confirmed, false);
      assert.equal(terminal.ownerId, 'cpu-owner'); assert.equal(terminal.resourceRelease.deadline, deadlineAt);
    });
  } finally { await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 }); }
});

test('exclusive metadata lock creation retries Windows transient denial without acquiring or stealing ownership', { timeout: 10_000 }, async (t) => {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'operator-lock-create-'))), nativeRoot = path.join(temporary, 'tasks');
  const environment = { ...process.env }, descriptor = Object.getOwnPropertyDescriptor(process, 'platform');
  const io = await import('node:fs/promises'), { syncBuiltinESMExports } = await import('node:module'), write = io.default.writeFile;
  Object.assign(process.env, { OPERATOR_LOCAL_C500_DIR: nativeRoot, OPERATOR_RUNTIME_DIR: temporary, OPERATOR_TEST_BACKEND: 'local-c500', OPERATOR_HARDWARE_DISABLED: '1' });
  delete process.env.OPERATOR_LOCAL_C500_COMMAND; delete process.env.OPERATOR_LOCAL_C500_MOCK;
  const adapter = (await import(backendUrl.href + '?lock-create-cpu=' + Date.now())).createLocalC500ServiceClient();
  try {
    for (const scenario of [
      { name: 'transient EPERM and EBUSY then real exclusive success', codes: ['EPERM', 'EBUSY'] },
      { name: 'permanent transient denial exhausts only the original two seconds', codes: ['EPERM'], forever: true, failure: 'LOCAL_C500_TASK_BUSY' },
      { name: 'a live foreign lock is never removed after denied creation', codes: ['EPERM'], foreign: true, failure: 'LOCAL_C500_TASK_BUSY' },
      { name: 'unrelated EACCES is returned unchanged', codes: ['EACCES'], failure: 'EACCES' },
      { name: 'non Windows EPERM is returned unchanged', codes: ['EPERM'], platform: 'linux', failure: 'EPERM' },
    ]) await t.test(scenario.name, { skip: process.platform !== 'win32' || scenario.platform && descriptor.configurable !== true }, async () => {
      const input = payload('create-lock-' + scenario.name), task = await adapter.submit(input);
      const metadata = path.join(nativeRoot, task.taskId, 'metadata.lock'), before = await readFile(path.join(nativeRoot, task.taskId, 'task.json'));
      const foreign = process.pid + ' foreign-owner', errors = scenario.codes.map(code => Object.assign(Error('CPU exact wx denial: ' + code), { code }));
      if (scenario.foreign) await write(metadata, foreign, { flag: 'wx' });
      let injected = 0, acquired = 0, outcome;
      io.default.writeFile = async (filename, content, options) => {
        if (filename === metadata && options?.flag === 'wx') {
          if (scenario.forever || injected < errors.length) throw errors[Math.min(injected++, errors.length - 1)];
          const value = await write(filename, content, options); acquired += 1; return value;
        }
        return write(filename, content, options);
      };
      syncBuiltinESMExports(); const started = performance.now();
      try {
        if (scenario.platform) Object.defineProperty(process, 'platform', { ...descriptor, value: scenario.platform });
        outcome = await adapter.submit(input).then(value => ({ value }), error => ({ error }));
      } finally { Object.defineProperty(process, 'platform', descriptor); io.default.writeFile = write; syncBuiltinESMExports(); }
      assert.ok(injected >= errors.length, 'the actual exclusive-create branch received the injected errors');
      assert.ok(performance.now() - started < 2_500, 'the existing two-second retry deadline was not renewed');
      if (scenario.failure) {
        assert.equal(outcome.error?.code, scenario.failure); assert.equal(acquired, 0, 'denied wx must never acquire ownership');
        if (scenario.failure !== 'LOCAL_C500_TASK_BUSY') assert.equal(outcome.error, errors[0]);
      } else { assert.equal(outcome.value.taskId, task.taskId); assert.equal(acquired, 1); }
      if (scenario.foreign) { assert.equal(await readFile(metadata, 'utf8'), foreign); await rm(metadata); }
      else await assert.rejects(readFile(metadata), { code: 'ENOENT' });
      assert.deepEqual(await readFile(path.join(nativeRoot, task.taskId, 'task.json')), before);
      const persisted = await adapter.get(task.taskId); assert.equal(persisted.deadlineAt, task.deadlineAt); assert.equal(persisted.submittedAt, task.submittedAt);
      assert.equal((await adapter.cancel(task.taskId)).resourceRelease.confirmed, true);
    });
  } finally {
    Object.defineProperty(process, 'platform', descriptor); io.default.writeFile = write; syncBuiltinESMExports();
    for (const name of Object.keys(process.env)) if (!(name in environment)) delete process.env[name]; Object.assign(process.env, environment);
    await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
});


test('late cancelled Linux group release is observed through the original adapter without rewriting its exit', { skip: process.platform !== 'linux', timeout: 15000 }, async t => {
  const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'operator-late-release-')));
  const environment = { ...process.env }, nativeRoot = path.join(temporary, 'tasks');
  process.env.OPERATOR_LOCAL_C500_DIR = nativeRoot; process.env.OPERATOR_RUNTIME_DIR = temporary;
  process.env.OPERATOR_TEST_BACKEND = 'local-c500';
  const backend = await import(backendUrl.href + '?late-release-cpu=' + Date.now());
  const adapter = backend.createLocalC500ServiceClient();
  const deadSupervisor = spawn(process.execPath, ['-e', ''], { stdio: 'ignore' });
  const supervisorPid = deadSupervisor.pid;
  await new Promise(resolve => deadSupervisor.once('close', resolve));
  const child = spawn(process.execPath, ['-e', 'setInterval(()=>{},1000)'], { detached: true, stdio: 'ignore' });
  const runnerPid = child.pid;
  const childClosed = new Promise(resolve => child.once('close', resolve));
  const originalNames = ['task.json', 'execution-claim.json', 'execution-exit.json', 'cancel-request.json'];
  const bytesAt = async taskId => Object.fromEntries(await Promise.all(originalNames.map(async name => [name, await readFile(path.join(nativeRoot, taskId, name))])));
  const install = async (name, change = () => {}) => {
    const submitted = await adapter.submit(payload('late-' + name));
    const dir = path.join(nativeRoot, submitted.taskId), task = await readJson(path.join(dir, 'task.json'));
    const claim = { ownerId: 'cpu-late-owner', ownerPid: process.pid, pid: runnerPid, supervisorPid,
      platform: 'linux', processGroupId: runnerPid, sessionId: runnerPid };
    const exit = { ...claim, closed: true, cancelled: true, cancelReason: 'user', exitCode: null, signal: 'SIGTERM', completedAt: null,
      resourceRelease: { confirmed: false, status: 'quarantined', reason: 'Original cancellation release was unconfirmed.', deadline: task.deadlineAt } };
    const cancel = { nonce: 'cpu-original-cancel', reason: 'user', requestedAt: new Date(Date.now()-3000).toISOString(), deadlineAt: new Date(Date.now()-2000).toISOString() };
    Object.assign(task, { status: 'quarantined', cancelRequested: true, cancelReason: 'user', result: null,
      executionClaim: claim, resourceRelease: exit.resourceRelease,
      error: { code: 'LOCAL_C500_RESOURCE_RELEASE_UNCONFIRMED', category: 'timeout', phase: 'cancel', retryable: false, message: exit.resourceRelease.reason } });
    const docs = { task, claim, exit, cancel }; change(docs);
    for (const [role, filename] of Object.entries({ task: 'task.json', claim: 'execution-claim.json', exit: 'execution-exit.json', cancel: 'cancel-request.json' }))
      if (docs[role]) await writeFile(path.join(dir, filename), JSON.stringify(docs[role])+'\n');
    return { taskId: task.taskId, dir, docs };
  };
  try {
    const original = await install('real-group');
    const source = await readFile(path.join(original.dir, 'run.py'));
    assert.equal((await adapter.advance(original.taskId)).resourceRelease.confirmed, false, 'closed receipt cannot override a live owned CPU group');
    await assert.rejects(readFile(path.join(original.dir, 'execution-late-release.json')), { code: 'ENOENT' });
    child.kill('SIGTERM'); await childClosed;
    assert.equal(alive(runnerPid), false, 'the actual detached CPU child has now exited');
    const before = await bytesAt(original.taskId);
    assert.equal((await adapter.get(original.taskId)).resourceRelease.confirmed, false, 'GET remains read-only');
    const settled = await adapter.advance(original.taskId);
    assert.equal(settled.status, 'cancelled'); assert.equal(settled.resourceRelease.confirmed, true);
    assert.deepEqual(settled.error, original.docs.task.error); assert.equal(settled.deadlineAt, original.docs.task.deadlineAt);
    const proofBytes = await readFile(path.join(original.dir, 'execution-late-release.json')), proof = JSON.parse(proofBytes);
    assert.equal(proof.scope, 'current-physical-release-only'); assert.equal(proof.originalCancellationRelease, 'unconfirmed');
    assert.equal(proof.firstCancellationDeadlineAt, null); assert.deepEqual(proof.currentCancelRequest, original.docs.cancel);
    assert.equal(proof.observation.originalBootId, null); assert.equal(proof.observation.originalRunnerStartTicks, null);
    assert.ok(Date.parse(proof.observation.observedAt) > Date.parse(proof.currentCancelRequest.deadlineAt));
    for (const [role, filename] of Object.entries({ task: 'task.json', claim: 'execution-claim.json', exit: 'execution-exit.json', cancel: 'cancel-request.json' }))
      assert.equal(proof.originalSha256[role], createHash('sha256').update(before[filename]).digest('hex'));
    for (const filename of originalNames.slice(1)) assert.deepEqual(await readFile(path.join(original.dir, filename)), before[filename]);
    assert.deepEqual(await readFile(path.join(original.dir, 'run.py')), source);
    assert.equal(JSON.parse(before['execution-exit.json']).completedAt, null);
    const terminalBytes = await readFile(path.join(original.dir, 'task.json'));
    await adapter.advance(original.taskId);
    assert.deepEqual(await readFile(path.join(original.dir, 'execution-late-release.json')), proofBytes);
    assert.deepEqual(await readFile(path.join(original.dir, 'task.json')), terminalBytes);
    for (const [name, change] of [
      ['foreign-owner', d => { d.exit.ownerId = 'other'; }],
      ['foreign-group', d => { d.exit.processGroupId++; }],
      ['no-cancel', d => { d.cancel = null; }],
      ['not-cancelled', d => { d.exit.cancelled = false; }],
      ['live-supervisor', d => { d.claim.supervisorPid = process.pid; d.exit.supervisorPid = process.pid; }],
      ['unknown-release', d => { d.exit.resourceRelease.confirmed = undefined; }],
    ]) await t.test(name + ' stays unconfirmed', async () => {
      const fixture = await install(name, change), exitBytes = await readFile(path.join(fixture.dir, 'execution-exit.json'));
      const observed = await adapter.advance(fixture.taskId);
      assert.equal(observed.status, 'quarantined'); assert.notEqual(observed.resourceRelease.confirmed, true);
      await assert.rejects(readFile(path.join(fixture.dir, 'execution-late-release.json')), { code: 'ENOENT' });
      assert.deepEqual(await readFile(path.join(fixture.dir, 'execution-exit.json')), exitBytes);
    });
    await t.test('unknown OS observation stays unconfirmed', async () => {
      const fixture = await install('unreadable-proc');
      const io = await import('node:fs/promises'), { syncBuiltinESMExports } = await import('node:module'), read = io.default.readFile;
      io.default.readFile = async (filename, ...args) => {
        if (String(filename).startsWith('/proc/')) throw Object.assign(Error('CPU denied proc read'), { code: 'EACCES' });
        return read(filename, ...args);
      };
      syncBuiltinESMExports();
      try { assert.equal((await adapter.advance(fixture.taskId)).resourceRelease.confirmed, false); }
      finally { io.default.readFile = read; syncBuiltinESMExports(); }
      await assert.rejects(readFile(path.join(fixture.dir, 'execution-late-release.json')), { code: 'ENOENT' });
    });
  } finally {
    if (alive(runnerPid)) child.kill('SIGKILL'); await childClosed;
    for (const name of Object.keys(process.env)) if (!(name in environment)) delete process.env[name]; Object.assign(process.env, environment);
    await rm(temporary, { recursive: true, force: true });
  }
});
