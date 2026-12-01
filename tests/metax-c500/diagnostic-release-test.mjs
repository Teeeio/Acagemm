// Real local service refresh/cancel + serialized queue; CPU receipt doubles only.
// Never launches a Python, tool, GPU, model or supervisor process.
import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const parent = fileURLToPath(new URL('../../tools/metax-c500/', import.meta.url));
const root = await mkdtemp(path.join(parent, 'diagnostic-release-cpu-'));
const taskRoot = path.join(root, 'tasks');
process.env.OPERATOR_TEST_BACKEND = 'local-metax-c500';
process.env.OPERATOR_LOCAL_C500_DIR = taskRoot;
process.env.OPERATOR_HARDWARE_DISABLED = '1';
for (const key of ['OPERATOR_LOCAL_C500_COMMAND', 'OPERATOR_LOCAL_C500_MOCK', 'OPERATOR_LOCAL_C500_SIMULATION']) delete process.env[key];
const backendUrl = new URL('../../client-runtime/local-c500-service-client.mjs', import.meta.url);
const { createLocalC500ServiceClient } = await import(backendUrl.href);
const { createOperatorTestQueue } = await import('../../client-runtime/operator-test-queue.mjs');
let qualificationCalls = 0, sequence = 0;
const client = createLocalC500ServiceClient({ root: taskRoot, cancelTimeoutMs: 50,
  packageResolver: async () => ({ runPy: '# CPU fixture, never executed', oracleRunPy: '# independent CPU fixture, never executed' }),
  inspectEnvironmentFailure: async () => { qualificationCalls++; return null; },
});
const payload = id => ({ requestId: id || `diagnostic-${++sequence}`, missionId: 'MIS_CPU_DIAGNOSTIC_RELEASE', operator: 'identity',
  purpose: 'candidate', candidate: { id: 'candidate-fixture', digest: 'sha256:' + '1'.repeat(64), sourceRunId: 'agent-fixture' },
  hardware: ['C500'], matrix: { environments: ['C500'] }, limits: { timeoutSeconds: 30 },
  packageDigest: 'sha256:' + '2'.repeat(64), admissionId: 'CPU-FIXTURE-ONLY' });
const result = () => ({ status: 'completed',
  benchmark: [{ environment: 'CPU-RECEIPT-FIXTURE', profile: 'primary', value: 50.688, unit: 'us', synthetic: true }],
  environment: { source: 'cpu-receipt-fixture', liveHardware: false, publishable: false },
  tracer: { status: 'completed', format: 'operator-trace/v1', events: [], artifacts: { resourceRelease: { confirmed: true } } },
  profiler: { status: 'completed', format: 'operator-profile/v1', metrics: {}, artifacts: { resourceRelease: { confirmed: true } } },
});
const put = (dir, name, value) => writeFile(path.join(dir, name), JSON.stringify(value), 'utf8');
const receipt = extra => ({ ownerId: 'CPU-INJECTED-SUPERVISOR', exitCode: 0, completedAt: new Date().toISOString(),
  resourceRelease: { confirmed: true, status: 'confirmed', groupGone: true }, ...extra });
const seed = async (task, output, receiptValue = receipt()) => {
  const dir = path.join(taskRoot, task.taskId);
  // Model the adapter's committed pre-spawn state alongside the injected claim;
  // leaving submit's not_started release would not represent a claimed worker.
  const stored = JSON.parse(await readFile(path.join(dir, 'task.json'), 'utf8'));
  await put(dir, 'task.json', { ...stored, status: 'running', startedAt: new Date().toISOString(),
    resourceRelease: { confirmed: false, status: 'active', reason: 'CPU injected claimed execution' } });
  await put(dir, 'execution-claim.json', { ownerId: 'CPU-INJECTED-SUPERVISOR', ownerPid: process.pid });
  await put(dir, 'result.json', output);
  if (receiptValue) await put(dir, 'execution-exit.json', receiptValue);
  return dir;
};
const submitSeed = async (output, receiptValue) => { const task = await client.submit(payload()); await seed(task, output, receiptValue); return task; };
const expireCancellationWait = async action => {
  const originalNow = Date.now, started = originalNow();
  let clockReads = 0;
  // The first read fixes cancel's original 50ms deadline. Metadata persistence
  // then consumes it, without delaying this test or extending the production cap.
  Date.now = () => started + (clockReads++ === 0 ? 0 : 51);
  try { return await action(new Date(started + 50).toISOString()); }
  finally { Date.now = originalNow; }
};

try {
  await test('C500 diagnostic negative release veto survives groupGone, replay and cancellation without losing rows', async () => {
    for (const kind of ['tracer', 'profiler']) for (const signal of ['code', 'release']) {
      const output = result();
      if (signal === 'code') output[kind].code = 'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED';
      else output[kind].artifacts.resourceRelease.confirmed = false;
      const task = await submitSeed(output);
      const blocked = await client.advance(task.taskId);
      assert.equal(blocked.status, 'quarantined');
      assert.equal(blocked.resourceRelease.confirmed, false);
      assert.equal(blocked.error.code, 'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED');
      assert.deepEqual(blocked.error.details.tools, [kind]);
      assert.deepEqual(blocked.result, output);
      assert.deepEqual((await client.advance(task.taskId)).result, output);
      const cancelled = await client.cancel(task.taskId);
      assert.equal(cancelled.status, 'quarantined');
      assert.equal(cancelled.cancelRequested, true);
      assert.equal(cancelled.resourceRelease.confirmed, false);
      assert.equal(cancelled.error.code, 'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED');
      assert.deepEqual(cancelled.result.benchmark, output.benchmark);
      // An outer cancelled/groupGone receipt still cannot clear the diagnostic.
      await put(path.join(taskRoot, task.taskId), 'execution-exit.json', receipt({ cancelled: true, cancelReason: 'user' }));
      assert.equal((await client.advance(task.taskId)).resourceRelease.confirmed, false);
    }
  });

  await test('cancelled receipt checks the diagnostic veto before ordinary terminal cancellation', async () => {
    const output = result(); output.profiler.code = 'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED';
    const task = await submitSeed(output, receipt({ cancelled: true, cancelReason: 'task_deadline' }));
    const snapshot = await client.cancel(task.taskId, { reason: 'task_deadline' });
    assert.equal(snapshot.status, 'quarantined');
    assert.equal(snapshot.error.code, 'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED');
    assert.deepEqual(snapshot.result.benchmark, output.benchmark);
    assert.equal(snapshot.resourceRelease.confirmed, false);
  });

  await test('formal coordinator top-level release failure quarantines before failure and cancellation settlement', async () => {
    for (const cancelled of [false, true]) {
      const output = result();
      output.status = 'failed';
      output.error = { code: 'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED', message: 'CPU fixture: formal child release unknown' };
      delete output.tracer; delete output.profiler;
      const task = await submitSeed(output, receipt({ exitCode: 1, cancelled, cancelReason: cancelled ? 'task_deadline' : null }));
      const snapshot = await client.advance(task.taskId);
      assert.equal(snapshot.status, 'quarantined');
      assert.equal(snapshot.error.code, 'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED');
      assert.equal(snapshot.error.phase, 'execution');
      assert.equal(snapshot.error.details.stage, 'formal-execution');
      assert.equal(snapshot.resourceRelease.confirmed, false);
      assert.deepEqual(snapshot.result, output);
      const repeat = await client.cancel(task.taskId);
      assert.equal(repeat.status, 'quarantined');
      assert.equal(repeat.resourceRelease.confirmed, false);
      assert.deepEqual(repeat.result, output);
    }
  });

  await test('expired cancellation retains committed or newly read negative evidence without renewing its deadline', async () => {
    for (const alreadyRefreshed of [false, true]) {
      const output = result(); output.profiler.code = 'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED';
      const task = await submitSeed(output, receipt({ cancelled: true, cancelReason: 'user' }));
      let originalError;
      if (alreadyRefreshed) {
        const blocked = await client.advance(task.taskId); originalError = blocked.error;
        // A later success-looking result cannot erase the first committed veto.
        await put(path.join(taskRoot, task.taskId), 'result.json', result());
      }
      await expireCancellationWait(async deadlineAt => {
        const cancelled = await client.cancel(task.taskId);
        assert.equal(cancelled.status, 'quarantined');
        assert.equal(cancelled.cancelRequested, true);
        assert.equal(cancelled.resourceRelease.confirmed, false);
        assert.equal(cancelled.error.code, 'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED');
        if (originalError) assert.deepEqual(cancelled.error, originalError);
        assert.deepEqual(cancelled.result, output);
        assert.equal(cancelled.executionClaim.ownerId, 'CPU-INJECTED-SUPERVISOR');
        const marker = JSON.parse(await readFile(path.join(taskRoot, task.taskId, 'cancel-request.json'), 'utf8'));
        assert.equal(marker.deadlineAt, deadlineAt, 'metadata work does not renew the original cancellation budget');
        const stored = await client.get(task.taskId);
        assert.deepEqual(stored.error, cancelled.error); assert.deepEqual(stored.result, output);
      });
    }
  });

  await test('expired cancellation cannot accept positive or unbound diagnostic receipts', async () => {
    for (const kind of ['positive', 'missing', 'foreign', 'boundary-mismatch']) {
      const output = result();
      if (kind !== 'positive') output.tracer.artifacts.resourceRelease.confirmed = false;
      const supplied = kind === 'missing' ? null : receipt(kind === 'foreign' ? { ownerId: 'FOREIGN' }
        : kind === 'boundary-mismatch' ? { executionBoundary: { kind: 'CPU-FIXTURE-OTHER' } } : {});
      const task = await submitSeed(output, supplied), dir = path.join(taskRoot, task.taskId);
      if (kind === 'boundary-mismatch') await put(dir, 'execution-claim.json', {
        ownerId: 'CPU-INJECTED-SUPERVISOR', ownerPid: process.pid, executionBoundary: { kind: 'CPU-FIXTURE-ORIGINAL' },
      });
      await expireCancellationWait(async deadlineAt => {
        const cancelled = await client.cancel(task.taskId);
        assert.equal(cancelled.status, 'quarantined', kind);
        assert.equal(cancelled.cancelRequested, true, kind);
        assert.equal(cancelled.resourceRelease.confirmed, false, kind);
        assert.equal(cancelled.error.code, 'LOCAL_C500_CANCEL_UNCONFIRMED', kind);
        assert.equal(cancelled.result, null, 'late positive or unbound input cannot supply a result');
        const marker = JSON.parse(await readFile(path.join(dir, 'cancel-request.json'), 'utf8'));
        assert.equal(marker.deadlineAt, deadlineAt, kind);
      });
    }
    assert.equal(qualificationCalls, 0);
  });

  await test('successful diagnostic metadata cannot replace an original matching supervisor receipt', async () => {
    for (const [name, supplied] of [['missing', null], ['foreign', receipt({ ownerId: 'FOREIGN' })], ['unconfirmed', receipt({ resourceRelease: { confirmed: false } })]]) {
      const task = await submitSeed(result(), supplied);
      const snapshot = await client.advance(task.taskId);
      assert.notEqual(snapshot.status, 'completed', name);
      assert.equal(snapshot.resourceRelease.confirmed, false, name);
    }
    const task = await submitSeed(result());
    const snapshot = await client.advance(task.taskId);
    assert.equal(snapshot.status, 'completed');
    assert.equal(snapshot.resourceRelease.confirmed, true);
  });

  await test('the actual serialized queue cannot submit its next task while diagnostic release is unknown', async () => {
    let submissions = 0;
    const output = result(); output.tracer.artifacts.resourceRelease.confirmed = false;
    const queue = createOperatorTestQueue({ filePath: path.join(root, 'queue.jsonl'), ioTimeoutMs: 1000, taskTimeoutMs: 30000,
      serviceClient: { ...client, submit: async input => {
        submissions++;
        assert.equal(submissions, 1, 'next backend task must never be submitted');
        const task = await client.submit(input); await seed(task, output); return task;
      } },
    });
    try {
      const first = await queue.submit(payload('queued-blocked'));
      const second = await queue.submit(payload('queued-next'));
      let snapshot;
      const deadline = Date.now() + 2500;
      do { snapshot = await queue.get(first.taskId); if (snapshot.status === 'quarantined') break; await new Promise(resolve => setTimeout(resolve, 10)); } while (Date.now() < deadline);
      assert.equal(snapshot.status, 'quarantined');
      assert.equal(snapshot.resourceRelease.confirmed, false);
      assert.equal(snapshot.error.code, 'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED');
      const waiting = await queue.get(second.taskId);
      assert.equal(waiting.status, 'waiting');
      assert.equal(waiting.attempts.submit, 0);
      assert.equal(waiting.remoteTaskId, null);
      assert.equal(submissions, 1);
    } finally { await queue.dispose(); }
  });

  await test('independent analysis preserves source identity, rejects grades, and keeps typed failures without qualification', async () => {
    const source = { queueTaskId: 'queue_source', backendTaskId: 'backend_source', candidateSourceDigest: 'sha256:' + '4'.repeat(64) };
    const request = () => ({ ...payload(), purpose: 'analysis', analysisOnly: true, checks: ['diagnostics'], analysisSource: source });
    const output = () => ({ ...result(), analysisOnly: true, analysisSource: source, publishable: false,
      correctness: { status: 'not_run' }, benchmark: [], measurementBinding: { candidateSourceDigest: source.candidateSourceDigest } });
    const valid = await client.submit(request()); await seed(valid, output());
    assert.equal((await client.advance(valid.taskId)).status, 'completed');
    for (const patch of [{ analysisOnly: false }, { publishable: true }, { benchmark: result().benchmark },
      { correctness: { status: 'passed' } }, { analysisSource: { ...source, queueTaskId: 'foreign' } }, { measurementBinding: {} }]) {
      const task = await client.submit(request()); await seed(task, { ...output(), ...patch });
      const rejected = await client.advance(task.taskId);
      assert.equal(rejected.status, 'failed'); assert.equal(rejected.error.code, 'ANALYSIS_RESULT_INVALID');
    }
    const failed = await client.submit(request()), failedOutput = { ...output(), status: 'failed',
      error: { code: 'METAX_DIAGNOSTIC_BUDGET_INSUFFICIENT', message: 'CPU fixture: original analysis allowance exhausted', phase: 'analysis' } };
    await seed(failed, failedOutput, receipt({ exitCode: 1 }));
    const retained = await client.advance(failed.taskId);
    assert.equal(retained.error.code, failedOutput.error.code);
    assert.deepEqual(retained.result.error, failedOutput.error);
    const blocked = await client.submit(request());
    await seed(blocked, { ...output(), status: 'failed', error: { code: 'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED', message: 'CPU probe still owned' },
      analysisPreflightProcess: { resourceRelease: { confirmed: false } } }, receipt({ exitCode: 1 }));
    assert.equal((await client.advance(blocked.taskId)).resourceRelease.confirmed, false);
    assert.equal(qualificationCalls, 0, 'analysis failure is not a new correctness/environment verdict');
  });

  await test('other accelerator backends retain their existing completion behavior', async () => {
    const otherRoot = path.join(root, 'ascend'); await mkdir(otherRoot);
    process.env.OPERATOR_TEST_BACKEND = 'local-ascend910b'; process.env.OPERATOR_LOCAL_C500_DIR = otherRoot;
    const otherModule = await import(backendUrl.href + '?diagnostic-release-other-backend');
    const other = otherModule.createLocalC500ServiceClient({ root: otherRoot,
      packageResolver: async () => ({ runPy: '# not executed', oracleRunPy: '# not executed' }), inspectEnvironmentFailure: async () => null });
    const task = await other.submit(payload('other-backend'));
    const dir = path.join(otherRoot, task.taskId), output = result(); output.tracer.code = 'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED';
    await put(dir, 'execution-claim.json', { ownerId: 'CPU-INJECTED-SUPERVISOR', ownerPid: process.pid });
    await put(dir, 'execution-exit.json', receipt()); await put(dir, 'result.json', output);
    const snapshot = await other.advance(task.taskId);
    assert.equal(snapshot.status, 'completed');
    assert.equal(snapshot.resourceRelease.confirmed, true);
  });
  assert.equal(qualificationCalls, 0, 'release uncertainty must not launch environment qualification');
} finally {
  const resolved = path.resolve(root), allowed = path.resolve(parent) + path.sep;
  assert.ok(resolved.startsWith(allowed), 'cleanup stays in this test-owned root');
  await rm(resolved, { recursive: true, force: true });
}
