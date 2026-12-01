// Robustness contracts: hung/ambiguous backend I/O must not hold queue locks.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createOperatorTestQueue } from '../client-runtime/operator-test-queue.mjs';
import { createOperatorTestTool } from '../client-runtime/operator-test-tool.mjs';

const payload = (id) => ({
  requestId: id, missionId: 'MIS_LIVENESS', operator: 'identity',
  candidate: { digest: 'sha256:' + 'a'.repeat(64) }, matrix: { environments: ['CPU'] },
});
const ended = (status = 'completed') => ({
  taskId: 'remote-one', status, resourceRelease: { confirmed: true, status: 'confirmed', reason: 'Fake owns no worker.', deadline: null, nextAction: null },
});
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const never = () => new Promise(() => {});
// Fixture phase clocks must not freeze bounded observation of the real I/O.
const observationNow = Date.now.bind(Date);
const poll = async (read, predicate, timeout = 1000) => {
  const deadline = observationNow() + timeout;
  let value;
  while (observationNow() < deadline) { value = await read(); if (predicate(value)) return value; await wait(10); }
  throw new Error('bounded observation deadline expired; last observation: ' + JSON.stringify(value));
};

test('queue liveness and resource ownership', { timeout: 15_000 }, async (t) => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'operator-queue-liveness-'));
  const queues = [];
  const create = (name, serviceClient, options = {}) => {
    const queue = createOperatorTestQueue({ filePath: path.join(root, name + '.jsonl'), serviceClient, ioTimeoutMs: 60, taskTimeoutMs: 5_000, ...options });
    queues.push(queue);
    return queue;
  };
  try {

    await t.test('one successful submit wakes only its bound first advance without another lifecycle pass', async () => {
      let accept, submits = 0, advances = 0, gets = 0;
      const queue = create('submit-wakeup', {
        submit: async () => { submits++; return new Promise(resolve => { accept = resolve; }); },
        advance: async id => { advances++; assert.equal(id, 'wake-one'); return { taskId:id, status:'running' }; },
        get: async id => { gets++; return { taskId:id, status:'running' }; },
      }, { ioTimeoutMs:500 });
      const first = await queue.submit(payload('wake-first'));
      const second = await queue.submit(payload('wake-second'));
      const initial = await queue.dispatch();
      assert.equal(initial.taskId, first.taskId);
      assert.equal(initial.dispatchClaim.allowStart, true);
      await poll(() => Promise.resolve(accept), Boolean);
      accept({ taskId:'wake-one', status:'queued' });
      await poll(() => Promise.resolve(advances), n => n === 1);
      await poll(() => queue.readTask(first.taskId), task => !task.dispatchClaim);
      await wait(30);
      assert.equal(advances, 1, 'ordinary poll results must not chain another advance');
      assert.equal(submits, 1);
      assert.equal((await queue.readTask(first.taskId)).attempts.poll, 1);
      assert.equal((await queue.readTask(second.taskId)).status, 'waiting');
      await queue.dispatch({ allowStart:false });
      await poll(() => queue.readTask(first.taskId), task => !task.dispatchClaim);
      assert.equal(advances, 1, 'read-only dispatch must never invoke advance');
      assert.equal(gets,1);
    });

    await t.test('terminal first wakeup never automatically admits the next waiting task', async () => {
      let submits = 0, advances = 0;
      const queue = create('terminal-wakeup', {
        submit: async () => { submits++; return { taskId:'remote-one', status:'queued' }; },
        advance: async () => { advances++; return ended(); },
      }, { ioTimeoutMs:500 });
      const first = await queue.submit(payload('wake-terminal'));
      const next = await queue.submit(payload('wake-terminal-next'));
      await queue.dispatch();
      await poll(() => queue.readTask(first.taskId), task => task.status === 'completed');
      await wait(30);
      assert.equal(advances, 1);
      assert.equal(submits, 1);
      assert.equal((await queue.readTask(next.taskId)).status, 'waiting');
    });

    await t.test('late submit and authoritative reconcile never trigger an automatic advance', async (t) => {
      for (const mode of ['late', 'reconcile']) {
        let accept, advances = 0;
        const queue = create('no-late-wakeup-'+mode, {
          submit: async () => new Promise(resolve => { accept = resolve; }),
          advance: async id => { advances++; return { taskId:id, status:'running' }; },
          findByRequestId: async () => ({ taskId:'late-one', status:'queued' }),
        }, { ioTimeoutMs:40, submitTimeoutMs:40 });
        try {
          const first = await queue.submit(payload('no-wakeup-'+mode));
          const next = await queue.submit(payload('no-wakeup-next-'+mode));
          // This case requires acceptance before the response exceeds its
          // original 40 ms budget. Slow claim persistence may legitimately
          // exhaust that budget before submit is called; control only this
          // setup phase instead of changing the production allowance.
          t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
          const initial = await queue.dispatch();
          await poll(() => Promise.resolve(accept), Boolean);
          t.mock.timers.reset();
          assert.equal(Date.parse(initial.dispatchClaim.deadline) - Date.parse(initial.dispatchClaim.startedAt), 40);
          await poll(() => queue.readTask(first.taskId), task => task.status === 'quarantined');
          if (mode === 'late') accept({ taskId:'late-one', status:'queued' });
          else await queue.dispatch();
          await poll(() => queue.readTask(first.taskId), task => task.remoteTaskId === 'late-one');
          await wait(30);
          assert.equal(advances, 0, mode+' is identity recovery, not trusted submit continuation');
          assert.equal((await queue.readTask(next.taskId)).status, 'waiting');
        } finally {
          t.mock.timers.reset();
          await queue.dispose();
        }
      }
    });

    await t.test('no-advance backends and submission failures have no new automatic operation', async () => {
      for (const mode of ['unsupported', 'throw', 'reported-error']) {
        let submits = 0, advances = 0, gets = 0;
        const backend = {
          submit: async () => {
            submits++;
            if (mode === 'throw') throw new Error('CPU submission refusal');
            return { taskId:'error-one', status:'queued',
              ...(mode === 'reported-error' ? { error:{ code:'CPU_SUBMIT_ERROR', message:'retain error' } } : {}) };
          },
          get: async () => { gets++; return { taskId:'error-one', status:'running' }; },
          ...(mode === 'unsupported' ? {} : { advance:async () => { advances++; return ended(); } }),
        };
        const queue = create('no-wakeup-'+mode, backend, { ioTimeoutMs:500 });
        const first = await queue.submit(payload('reject-wakeup-'+mode));
        await queue.dispatch();
        await poll(() => queue.readTask(first.taskId), task => !task.dispatchClaim);
        await wait(30);
        assert.equal(submits, 1); assert.equal(advances, 0); assert.equal(gets, 0);
      }
    });

    await t.test('submit continuation rechecks shared live claim and original request identity under lock', async () => {
      for (const mode of ['competing-poll', 'changed-request', 'already-terminal']) {
        let primaryAdvances = 0, rivalAdvances = 0, releaseRival;
        let primary, rival;
        const name = 'bound-wakeup-'+mode;
        primary = create(name, {
          submit: async () => {
            // Arrange a competing durable recovery observation before submit settles.
            // The rival's poll claim itself is created through the real shared queue.
            const rows = JSON.parse('['+(await readFile(primary.path,'utf8')).trim().split('\n').join(',')+']');
            rows[0].remoteTaskId = 'bound-one'; rows[0].status = 'running'; rows[0].dispatchClaim = null;
            if (mode === 'changed-request') rows[0].payload.requestId = 'foreign-request';
            if (mode === 'already-terminal') Object.assign(rows[0], { status:'completed', resourceRelease:{confirmed:true} });
            // Publish the adversarial snapshot atomically, as the durable queue does.
            // Concurrent readers must never observe this fixture's truncate/write gap.
            const replacement = primary.path + '.fixture-replacement';
            await writeFile(replacement, rows.map(row=>JSON.stringify(row)).join('\n')+'\n', { flag:'wx' });
            await rename(replacement, primary.path);
            if (mode === 'competing-poll') {
              await rival.dispatch();
              await poll(() => Promise.resolve(rivalAdvances), n=>n===1);
            }
            return { taskId:'bound-one', status:'queued', progress:27 };
          },
          advance: async () => { primaryAdvances++; return ended(); },
        }, { ioTimeoutMs:500 });
        rival = create(name, {
          advance: async () => { rivalAdvances++; return new Promise(resolve => { releaseRival=resolve; }); },
        }, { ioTimeoutMs:500 });
        const first = await primary.submit(payload('bound-original-'+mode));
        const next = await primary.submit(payload('bound-next-'+mode));
        await primary.dispatch();
        await poll(() => primary.readTask(first.taskId), task => task.status === 'completed'
          || (task.remoteTaskId === 'bound-one' && task.progress === 27));
        await wait(40);
        assert.equal(primaryAdvances, 0, mode+' must invalidate or block the one-task continuation');
        assert.equal((await primary.readTask(next.taskId)).status, 'waiting');
        if (releaseRival) {
          releaseRival({taskId:'bound-one',status:'running'});
          await poll(() => primary.readTask(first.taskId), task => !task.dispatchClaim);
        }
      }
    });

    await t.test('submit wakeup retains cancellation, original deadline and allowStart barriers', async () => {
      for (const mode of ['cancel', 'deadline']) {
        let accept, advances = 0, cancels = 0;
        const queue = create('wakeup-stop-'+mode, {
          submit: async () => new Promise(resolve => { accept=resolve; }),
          advance: async () => { advances++; return ended(); },
          cancel: async id => { cancels++; assert.equal(id,'stop-one'); return { ...ended('cancelled'), taskId:id }; },
        }, { ioTimeoutMs:500 });
        const input = { ...payload('wakeup-stop-'+mode),
          ...(mode === 'deadline' ? { deadline:new Date(Date.now()+180).toISOString() } : {}) };
        const first = await queue.submit(input);
        const next = await queue.submit(payload('wakeup-stop-next-'+mode));
        assert.equal(await queue.dispatch({allowStart:false}), null);
        await queue.dispatch();
        await poll(() => Promise.resolve(accept), Boolean);
        if (mode === 'cancel') await queue.cancel(first.taskId);
        else await poll(() => queue.readTask(first.taskId), task => task.cancelRequested);
        accept({ taskId:'stop-one', status:'queued' });
        if (mode === 'deadline') {
          // The deadline and bounded-I/O callbacks may race; neither permits advance.
          // Explicit readonly cleanup also covers an identity retained after I/O timeout.
          await poll(() => queue.readTask(first.taskId), task => task.remoteTaskId === 'stop-one');
          await queue.dispatch({allowStart:false});
        }
        const final = await poll(() => queue.readTask(first.taskId), task => task.resourceRelease.confirmed);
        await wait(30);
        assert.equal(final.status, mode === 'deadline' ? 'failed' : 'cancelled');
        assert.equal(final.deadlineAt, first.deadlineAt);
        assert.equal(cancels,1); assert.equal(advances,0);
        assert.equal((await queue.readTask(next.taskId)).status,'waiting');
      }
    });

    await t.test('absolute submission deadlines survive retries and restart without starting expired work', async () => {
      let submits = 0;
      const backend = { submit: async () => { submits++; return ended(); } };
      const queue = create('absolute-deadline', backend);
      const expiredInput = { ...payload('already-expired'), deadline: new Date(Date.now() - 60_000).toISOString(), limits: { timeoutSeconds: 600 } };
      const expired = await queue.submit(expiredInput);
      assert.equal(expired.status, 'failed', 'expired intent is terminal in its first atomic queue record');
      assert.equal(expired.error.code, 'OPERATOR_TEST_TASK_DEADLINE');
      assert.equal(expired.resourceRelease.confirmed, true);
      assert.equal(expired.deadlineAt, expiredInput.deadline);
      assert.deepEqual(await queue.submit(expiredInput), expired, 'repeat preserves original terminal task');
      await queue.process();
      assert.equal(submits, 0);
      const invalidBefore = await readFile(queue.path, 'utf8');
      await assert.rejects(queue.submit({ ...payload('invalid-deadline'), deadline: 'unknown' }), { code: 'OPERATOR_TEST_DEADLINE_INVALID' });
      assert.equal(await readFile(queue.path, 'utf8'), invalidBefore);
      const future = new Date(Date.now() + 60_000).toISOString();
      const capped = await queue.submit({ ...payload('absolute-cap'), deadline: future, limits: { timeoutSeconds: 600 } });
      assert.equal(capped.deadlineAt, future);
      const shorter = await queue.submit({ ...payload('relative-cap'), deadline: future, limits: { timeoutSeconds: 30 } });
      assert.equal(Date.parse(shorter.deadlineAt) - Date.parse(shorter.submittedAt), 30_000);
      await queue.dispose();
      // Persisted legacy rows could have a queue deadline later than the request.
      // Simulate restart with those exact clocks; no clock is advanced or reset.
      const rows = await queue.readTasks();
      const legacy = { ...rows[1], payload: { ...rows[1].payload, deadline: expiredInput.deadline } };
      await writeFile(queue.path, JSON.stringify(legacy) + '\n');
      const restarted = create('absolute-deadline', backend);
      const terminal = await restarted.process();
      assert.equal(terminal.status, 'failed');
      assert.equal(terminal.deadlineAt, expiredInput.deadline);
      assert.equal(terminal.payload.requestId, 'absolute-cap');
      assert.equal(terminal.resourceRelease.confirmed, true);
      assert.equal(submits, 0);
    });

    await t.test('submit inspection budget covers delayed package admission without renewing its claim', async () => {
      let admit, submissions = 0, inspections = 0, reconciles = 0;
      const target = { hardware: 'CPU' }, adapter = { id: 'cpu-fixture', version: '1' };
      const tool = createOperatorTestTool({
        packages: { prepare: async () => {}, verifyAdmission: async () => {
          inspections += 1;
          await new Promise(resolve => { admit = resolve; });
          return { manifest: { target, adapter }, admission: { preparedArtifactDigest: 'fixture-artifact' } };
        } },
        backend: {
          capabilities: async () => ({ backendId: 'cpu-fixture', queryIsReadOnly: true,
            idempotentSubmission: true, targets: [target], adapters: [adapter] }),
          submit: async () => { submissions += 1; return ended(); },
          get: async () => ended(), cancel: async () => ended('cancelled'),
          findByRequestId: async () => { reconciles += 1; return null; },
        },
      });
      const queue = create('submit-inspection', tool, { ioTimeoutMs: 80, submitTimeoutMs: 800 });
      const first = await queue.submit(payload('submit-inspection'));
      const second = await queue.submit(payload('submit-inspection-waiting'));
      const claim = (await queue.dispatch()).dispatchClaim;
      assert.equal(Date.parse(claim.deadline) - Date.parse(claim.startedAt), 800);
      await poll(() => Promise.resolve(admit), Boolean);
      await wait(140); // Above the read/cancel allowance, within the submission allowance.
      const beforeRead = await readFile(queue.path, 'utf8');
      const observed = await queue.readTask(first.taskId);
      assert.equal(await readFile(queue.path, 'utf8'), beforeRead, 'reads do not progress package admission');
      assert.equal(observed.status, 'submitting');
      assert.deepEqual(observed.dispatchClaim, claim);
      const peer = create('submit-inspection', tool, { ioTimeoutMs: 80, submitTimeoutMs: 2_000 });
      await peer.dispatch();
      assert.deepEqual((await queue.readTask(first.taskId)).dispatchClaim, claim, 'a second owner cannot renew a live submit claim');
      assert.equal((await queue.readTask(second.taskId)).status, 'waiting');
      assert.equal(reconciles, 0);
      admit();
      const completed = await poll(() => queue.readTask(first.taskId), value => value.status === 'completed');
      assert.equal(completed.deadlineAt, first.deadlineAt);
      assert.equal(completed.resourceRelease.confirmed, true);
      assert.equal(inspections, 1);
      assert.equal(submissions, 1);
      assert.deepEqual(completed.failures, {});
      assert.equal((await queue.readTask(second.taskId)).status, 'waiting');
    });

    await t.test('omitted and explicitly shorter submit budgets bound the actual wrapper', async () => {
      for (const [name, options, expected] of [
        ['default', { ioTimeoutMs: 80 }, 80],
        ['short', { ioTimeoutMs: 800, submitTimeoutMs: 80 }, 80],
      ]) {
        let submits = 0;
        const queue = create('submit-budget-' + name, { submit: () => { submits += 1; return never(); } }, options);
        const task = await queue.submit(payload('submit-budget-' + name));
        const claim = (await queue.dispatch()).dispatchClaim;
        assert.equal(Date.parse(claim.deadline) - Date.parse(claim.startedAt), expected);
        const timedOut = await poll(() => queue.readTask(task.taskId), value => value.status === 'quarantined', 500);
        assert.equal(timedOut.error.code, 'OPERATOR_TEST_IO_DEADLINE');
        assert.equal(timedOut.error.details.lane, 'submit');
        assert.equal(timedOut.error.details.deadline, claim.deadline);
        assert.equal(timedOut.deadlineAt, task.deadlineAt);
        assert.equal(timedOut.resourceRelease.confirmed, false);
        assert.equal(submits, 1);
      }
    });

    await t.test('original task deadline caps submit and late identity still permits bounded cleanup', async () => {
      let resolveSubmit, observedSubmitDeadline, cleanupOptions, submits = 0, cancels = 0;
      const queue = create('submit-task-cap', {
        submit: (_input, options) => { submits += 1; observedSubmitDeadline = options.deadline;
          return new Promise(resolve => { resolveSubmit = resolve; }); },
        findByRequestId: async () => null,
        cancel: async (_id, options) => { cancels += 1; cleanupOptions = options;
          assert.ok(Date.parse(options.deadline) > Date.now(), 'cleanup retains its own allowance after task expiry');
          await wait(25); return ended('cancelled'); },
      }, { ioTimeoutMs: 150, submitTimeoutMs: 2_000 });
      const first = await queue.submit({ ...payload('submit-task-cap'), deadline: new Date(Date.now() + 300).toISOString() });
      const second = await queue.submit(payload('after-submit-task-cap'));
      const claim = (await queue.dispatch()).dispatchClaim;
      assert.equal(claim.deadline, first.deadlineAt);
      await poll(() => Promise.resolve(resolveSubmit), Boolean);
      assert.equal(observedSubmitDeadline, first.deadlineAt);
      await poll(() => queue.readTask(first.taskId), value => value.cancelReason === 'task_deadline');
      const uncertain = await poll(() => queue.readTask(first.taskId), value => value.status === 'quarantined');
      assert.equal(uncertain.resourceRelease.confirmed, false);
      assert.equal(uncertain.deadlineAt, first.deadlineAt);
      resolveSubmit({ taskId: 'remote-one', status: 'queued' });
      await poll(() => queue.readTask(first.taskId), value => value.remoteTaskId === 'remote-one');
      await queue.dispatch({ allowStart: false });
      const final = await poll(() => queue.readTask(first.taskId), value => value.status === 'failed').catch(error => {
        error.message += '; cleanup fixture: ' + JSON.stringify({ cleanupOptions, submits, cancels });
        throw error;
      });
      assert.equal(final.error.code, 'OPERATOR_TEST_TASK_DEADLINE');
      assert.equal(final.deadlineAt, first.deadlineAt);
      assert.equal(final.resourceRelease.confirmed, true);
      assert.equal(cleanupOptions.reason, 'task_deadline');
      assert.equal(submits, 1);
      assert.equal(cancels, 1);
      assert.equal((await queue.readTask(second.taskId)).status, 'waiting');
    });

    await t.test('long submit allowance does not extend poll reconcile or cancel lanes', async () => {
      for (const lane of ['poll', 'reconcile', 'cancel']) {
        const backend = {
          submit: async () => { if (lane === 'reconcile') throw new Error('ambiguous acceptance');
            return { taskId: 'remote-one', status: 'queued' }; },
          get: never, findByRequestId: never, cancel: never,
        };
        const queue = create('submit-independent-' + lane, backend, { ioTimeoutMs: 80, submitTimeoutMs: 2_000 });
        const task = await queue.submit(payload('submit-independent-' + lane));
        await queue.process();
        const active = lane === 'cancel' ? await queue.cancel(task.taskId) : await queue.dispatch({ allowStart: false });
        const claim = lane === 'cancel' ? active.cancelClaim : active.dispatchClaim;
        assert.equal(claim.lane, lane);
        assert.equal(Date.parse(claim.deadline) - Date.parse(claim.startedAt), 80);
        const result = await poll(() => queue.readTask(task.taskId), value => value.error?.code === 'OPERATOR_TEST_IO_DEADLINE'
          && value.error.details.lane === lane, 500);
        assert.equal(result.resourceRelease.confirmed, false);
        assert.equal(result.deadlineAt, task.deadlineAt);
      }
    });

    await t.test('waiting tasks also have a total deadline without any worker start', async () => {
      let submits = 0;
      const queue = create('waiting-deadline', { submit: () => { submits += 1; return never(); } }, { taskTimeoutMs: 60 });
      const task = await queue.submit(payload('waiting-deadline'));
      const expired = await poll(() => queue.readTask(task.taskId), (value) => value.status === 'failed');
      assert.equal(expired.error.code, 'OPERATOR_TEST_TASK_DEADLINE');
      assert.equal(expired.resourceRelease.confirmed, true);
      assert.equal(submits, 0);
    });

    await t.test('partial or foreign not-started proofs never authorize a retry', async () => {
      for (const [name, submission, resourceRelease] of [
        ['foreign', { status: 'not_started', confirmed: true, requestId: 'another-request' }, { confirmed: true }],
        ['unconfirmed', { status: 'not_started', confirmed: true, requestId: 'proof-unconfirmed' }, { confirmed: false }],
        ['missing', null, { confirmed: true }],
      ]) {
        let calls = 0;
        const queue = create('proof-' + name, { submit: async () => {
          calls += 1;
          throw Object.assign(new Error('unproven rejection'), { code: 'SERVICE_UNAVAILABLE', submission, resourceRelease });
        } });
        const task = await queue.submit(payload('proof-' + name));
        assert.equal((await queue.process()).status, 'quarantined');
        await queue.process();
        assert.equal(calls, 1);
        assert.equal((await queue.readTask(task.taskId)).resourceRelease.confirmed, false);
      }
    });

    await t.test('allowStart=false neither claims waiting work nor invokes a worker-starting advance', async () => {
      let submits = 0, advances = 0, reads = 0;
      const queue = create('start-barrier', {
        submit: async () => { submits += 1; return { taskId: 'remote-one', status: 'queued' }; },
        advance: async () => { advances += 1; return { taskId: 'remote-one', status: 'running' }; },
        get: async () => { reads += 1; return { taskId: 'remote-one', status: 'waiting' }; },
      });
      const task = await queue.submit(payload('barrier'));
      const before = await readFile(queue.path, 'utf8');
      assert.equal(await queue.dispatch({ allowStart: false }), null);
      assert.equal(await readFile(queue.path, 'utf8'), before);
      assert.equal(submits, 0);
      await queue.process();
      await poll(() => queue.readTask(task.taskId), value => value.attempts.poll === 1 && value.dispatchClaim === null);
      assert.equal(advances, 1, 'the original allowStart=true submit has exactly one continuation');
      const beforeReadOnlyAdvances = advances;
      await queue.dispatch({ allowStart: false });
      await poll(() => queue.readTask(task.taskId), (value) => value.dispatchClaim === null);
      assert.equal(reads, 1);
      assert.equal(advances, beforeReadOnlyAdvances, 'allowStart=false adds no worker-starting call');
      assert.equal(submits, 1);
    });

    await t.test('dispatch freezes content before await and does not hold locks while submit hangs', async () => {
      let calls = 0;
      let observed;
      const queue = create('hung-submit', {
        submit: (input) => { calls += 1; observed = input; return never(); },
      });
      const input = payload('hung-submit');
      const submitting = queue.submit(input);
      input.candidate.digest = 'mutated-after-call';
      const first = await submitting;
      const second = await queue.submit(payload('second'));
      const started = performance.now();
      assert.equal((await queue.dispatch()).status, 'submitting');
      assert.ok(performance.now() - started < 250);
      await poll(() => Promise.resolve(calls), (count) => count === 1);
      assert.equal(observed.candidate.digest, first.payload.candidate.digest);
      const before = await readFile(queue.path, 'utf8');
      const readStarted = performance.now();
      await Promise.all([queue.readTask(first.taskId), queue.readTasks(), queue.findByRequestId('hung-submit', 'MIS_LIVENESS')]);
      assert.ok(performance.now() - readStarted < 100);
      assert.equal(await readFile(queue.path, 'utf8'), before);
      const cancelStarted = performance.now();
      await queue.cancel(first.taskId);
      assert.ok(performance.now() - cancelStarted < 250, 'cancel must persist without waiting for submit');
      await poll(() => queue.readTask(first.taskId), (task) => task.status === 'quarantined');
      await queue.process();
      assert.equal(calls, 1, 'unknown submit must never be repeated');
      assert.equal((await queue.readTask(first.taskId)).resourceRelease.confirmed, false);
      assert.equal((await queue.readTask(second.taskId)).status, 'waiting');
    });

    await t.test('hung get cannot prevent confirmed cancellation or admit the next task early', async () => {
      let submits = 0;
      const queue = create('hung-get', {
        submit: async () => { submits += 1; return { taskId: 'remote-one', status: 'queued' }; },
        get: never,
        cancel: async () => ended('cancelled'),
      });
      const first = await queue.submit(payload('hung-get'));
      const second = await queue.submit(payload('after-hung-get'));
      await queue.process();
      await queue.dispatch();
      const started = performance.now();
      await queue.cancel(first.taskId);
      const cancelled = await poll(() => queue.readTask(first.taskId), (task) => task.status === 'cancelled');
      assert.ok(performance.now() - started < 300);
      assert.equal(cancelled.resourceRelease.confirmed, true);
      assert.equal((await queue.readTask(second.taskId)).status, 'waiting');
      await queue.process();
      assert.equal(submits, 2, 'only release confirmation admits the next submission');
      await wait(80); // stale hung-poll deadline must not overwrite cancellation.
      assert.equal((await queue.readTask(first.taskId)).status, 'cancelled');
    });

    await t.test('terminal status without explicit release is quarantined', async (t) => {
      let polls = 0;
      const queue = create('unconfirmed-terminal', {
        submit: async () => ({ taskId: 'remote-one', status: 'queued' }),
        get: async () => { polls += 1; return { taskId: 'remote-one', status: 'completed', result: {} }; },
      });
      const first = await queue.submit(payload('unconfirmed'));
      const second = await queue.submit(payload('blocked'));
      // This case checks the terminal-release response, not expiration before
      // submit. Keep the original 60ms budget but control only setup persistence,
      // as in the late-submit fixture above; the subsequent poll uses real time.
      t.mock.timers.enable({ apis: ['Date'], now: Date.now() });
      try {
        const started = await queue.process();
        assert.equal(started.remoteTaskId, 'remote-one', 'the release test must actually enter its bound poll lane');
      } finally { t.mock.timers.reset(); }
      const unknown = await queue.process();
      assert.equal(unknown.status, 'quarantined');
      assert.equal(unknown.error.code, 'OPERATOR_TEST_RELEASE_UNCONFIRMED', JSON.stringify({ task: unknown, polls }));
      assert.equal(unknown.resourceRelease.confirmed, false);
      assert.equal((await queue.readTask(second.taskId)).status, 'waiting');
      assert.equal(polls, 1);
      assert.equal((await queue.readTask(first.taskId)).completedAt, undefined);
    });

    await t.test('lost submit response reconciles frozen request identity without another submit', async () => {
      let submits = 0;
      let received;
      let lookups = 0;
      const queue = create('lost-response', {
        submit: async (input) => {
          submits += 1; received = input;
          throw Object.assign(new Error('response was lost after acceptance'), { code: 'ECONNRESET' });
        },
        findByRequestId: async (id, missionId, expected) => {
          lookups += 1;
          assert.equal(id, received.requestId);
          assert.equal(missionId, received.missionId);
          assert.deepEqual(expected, received);
          return { taskId: 'remote-one', status: 'running' };
        },
        get: async () => ended(),
      });
      const task = await queue.submit(payload('lost-response'));
      assert.equal((await queue.process()).status, 'quarantined');
      assert.equal((await queue.process()).status, 'running');
      assert.equal((await queue.process()).status, 'completed');
      assert.equal(submits, 1);
      assert.equal(lookups, 1);
      assert.equal((await queue.readTask(task.taskId)).resourceRelease.confirmed, true);
    });

    await t.test('a late accepted response is retained and cancelled once', async () => {
      let resolveSubmit;
      let submits = 0, cancels = 0;
      const queue = create('late-response', {
        submit: () => { submits += 1; return new Promise((resolve) => { resolveSubmit = resolve; }); },
        findByRequestId: async () => null,
        cancel: async () => { cancels += 1; return ended('cancelled'); },
      });
      const task = await queue.submit(payload('late'));
      await queue.dispatch();
      await poll(() => Promise.resolve(resolveSubmit), Boolean);
      await queue.cancel(task.taskId);
      await wait(80);
      resolveSubmit({ taskId: 'remote-one', status: 'queued' });
      await poll(() => queue.readTask(task.taskId), (value) => value.remoteTaskId === 'remote-one');
      await queue.process();
      const final = await poll(() => queue.readTask(task.taskId), (value) => value.status === 'cancelled');
      assert.equal(final.resourceRelease.confirmed, true);
      assert.equal(submits, 1);
      assert.equal(cancels, 1);
    });

    await t.test('task deadline cancels independently of a stalled get', async () => {
      let cancelled = 0;
      const queue = create('total-deadline', {
        submit: async () => ({ taskId: 'remote-one', status: 'queued' }),
        get: never,
        cancel: async (_id, options) => { cancelled += 1; assert.equal(options.reason, 'task_deadline'); return ended('cancelled'); },
      }, { taskTimeoutMs: 100, ioTimeoutMs: 500 });
      const task = await queue.submit(payload('total-deadline'));
      await queue.process();
      await queue.dispatch();
      const result = await poll(() => queue.readTask(task.taskId), (value) => value.status === 'failed');
      assert.equal(result.cancelReason, 'task_deadline');
      assert.equal(result.error.code, 'OPERATOR_TEST_TASK_DEADLINE');
      assert.equal(cancelled, 1);
      assert.equal(result.resourceRelease.confirmed, true);
    });

    await t.test('two queue instances share one durable submission claim', async () => {
      let calls = 0, resolveSubmit;
      const service = { submit: () => { calls += 1; return new Promise((resolve) => { resolveSubmit = resolve; }); } };
      const first = create('shared', service, { ioTimeoutMs: 500 });
      const second = create('shared', service, { ioTimeoutMs: 500 });
      const task = await first.submit(payload('shared'));
      await Promise.all([first.dispatch(), second.dispatch()]);
      await poll(() => Promise.resolve(calls), (value) => value === 1);
      assert.equal((await second.readTask(task.taskId)).status, 'submitting');
      resolveSubmit({ taskId: 'remote-one', status: 'queued' });
      await poll(() => first.readTask(task.taskId), (value) => value.status === 'running');
      assert.equal(calls, 1);
    });
  } finally {
    await Promise.all(queues.map((queue) => queue.dispose()));
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});
