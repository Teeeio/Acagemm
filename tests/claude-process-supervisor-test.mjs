import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createClaudeClient } from '../client-runtime/claude-client.mjs';
import { createClaudeProcessIdentity, startClaudeSupervisedProcess, inspectClaudeProcess, recoverClaudeProcessRecord, terminateClaudeProcessWithReceipt } from '../client-runtime/claude-process-supervisor.mjs';
import { spawnJobObjectProcess, inspectJobObjectProcess, windowsCommandLine } from '../client-runtime/windows-job-object.mjs';

const wait = async (read, accept, timeoutMs = 30000) => {
  const end = Date.now() + timeoutMs; let value;
  while (Date.now() < end) { value = await read(); if (accept(value)) return value; await new Promise(r => setTimeout(r, 50)); }
  throw new Error('Fixture observation deadline expired.');
};
const authProbe = (command, args, options, callback) => callback(null, args[0] === '--version' ? '2.1.0 fixture\n' : '{"loggedIn":true}\n', '');
const fixtureOptions = (root, fixtureFile) => ({ command: process.execPath, jobObject: true,
  bridgeDir: path.join(root, 'bridge'), hostConfigDir: path.join(root, 'host'), execFileImpl: authProbe,
  spawnJobObjectImpl: opts => spawnJobObjectProcess({ ...opts, filePath: process.execPath, arguments: windowsCommandLine([fixtureFile]) }) });
const input = (root, runId) => ({ runId, missionId: 'MIS_PROCESS_FIXTURE', goal: 'fixture only', workspace: root,
  environment: { OPERATOR_AGENT_ROLE: 'iteration', OPERATOR_AGENT_ROOTS: JSON.stringify({ workspace: root }) } });
const makeFixture = async () => {
  const root = await mkdtemp(path.join(tmpdir(), 'acagemm-claude-recovery-'));
  const fixtureFile = path.join(root, 'owned child with spaces.mjs');
  await writeFile(fixtureFile, "process.stdin.resume();process.stdin.on('data',()=>{console.log(JSON.stringify({type:'system',subtype:'init',session_id:'fixture-session'}));});setTimeout(()=>process.exit(0),60000);");
  return { root, fixtureFile };
};

test('deadline identity and receipt are bound to the original execution cap', async () => {
  const { root } = await makeFixture(); const runsDir = path.join(root, 'runs');
  const executionDeadlineAt = '2026-10-18T01:00:00.000Z';
  const identity = createClaudeProcessIdentity({ runsDir, runId: 'claude_DEADLINE', missionId: 'MIS_PROCESS_FIXTURE', executionDeadlineAt });
  assert.equal(identity.executionDeadlineAt, executionDeadlineAt);
  assert.throws(() => createClaudeProcessIdentity({ runsDir, runId: 'claude_BAD_DEADLINE', executionDeadlineAt: 'invalid' }), { code: 'AGENT_EXECUTION_DEADLINE_INVALID' });
  let spawnCalls = 0;
  assert.throws(() => startClaudeSupervisedProcess({ identity, command: process.execPath, args: [], cwd: root, stdinText: '',
    spawnJobObjectImpl: async () => { spawnCalls++; throw new Error('must not spawn'); } }), { code: 'AGENT_EXECUTION_DEADLINE_EXPIRED' });
  assert.equal(spawnCalls, 0);
  await mkdir(identity.jobDir, { recursive: true });
  const ready = { jobName: identity.jobName, pid: 1001, processCreatedAt: '2026-10-18T00:59:00.000Z', executionDeadlineAt };
  const receipt = { ...ready, completedAt: '2026-10-18T01:00:00.200Z', exitCode: 1, release: 'confirmed',
    deadlineCancellation: { reason: 'budget_exceeded', deadlineAt: executionDeadlineAt, triggeredAt: '2026-10-18T01:00:00.100Z' },
    releaseProof: { confirmed: true, activeProcessCount: 0, ownerLost: false, deadlineExceeded: true, checkedAt: '2026-10-18T01:00:00.200Z' } };
  const record = { runId: identity.runId, missionId: identity.missionId, process: identity, status: 'running' };
  await writeFile(identity.readyPath, JSON.stringify(ready));
  await writeFile(identity.receiptPath, JSON.stringify(receipt));
  const valid = await inspectClaudeProcess({ record, runsDir });
  assert.equal(valid.confirmed, true);
  assert.equal(recoverClaudeProcessRecord(record, valid).status, 'cancelled');
  const failed = { ...record, status: 'failed', error: { code: 'CLAUDE_PROVIDER_FAILURE', message: 'original provider failure' } };
  assert.equal(recoverClaudeProcessRecord(failed, valid).error.code, 'CLAUDE_PROVIDER_FAILURE');
  assert.equal(recoverClaudeProcessRecord(record, valid, [{ type: 'result', subtype: 'success' }]).status, 'completed');
  const invalid = [
    { ...receipt, executionDeadlineAt: '2026-10-18T01:01:00.000Z' },
    { ...receipt, deadlineCancellation: { ...receipt.deadlineCancellation, triggeredAt: '2026-10-18T00:59:59.000Z' } },
    { ...receipt, deadlineCancellation: { ...receipt.deadlineCancellation, triggeredAt: '2026-10-18T01:01:00.000Z' } },
    { ...receipt, releaseProof: { ...receipt.releaseProof, ownerLost: true } },
    { ...receipt, deadlineCancellation: null },
  ];
  for (const value of invalid) {
    await writeFile(identity.receiptPath, JSON.stringify(value));
    assert.equal((await inspectClaudeProcess({ record, runsDir })).confirmed, false);
  }
  await writeFile(identity.receiptPath, JSON.stringify(receipt));
  await writeFile(identity.readyPath, JSON.stringify({ ...ready, executionDeadlineAt: null }));
  assert.equal((await inspectClaudeProcess({ record, runsDir })).confirmed, false);
});

test('native Claude deadline cancels without any runtime observation and recovers its original cause', { skip: process.platform !== 'win32' }, async () => {
  const { root, fixtureFile } = await makeFixture(); const options = fixtureOptions(root, fixtureFile);
  const executionDeadlineAt = new Date(Date.now() + 15000).toISOString();
  const client = createClaudeClient(options); const runId = 'claude_NATIVE_DEADLINE';
  let started;
  try {
    started = await client.start({ ...input(root, runId), executionDeadlineAt });
    assert.equal(started.process.executionDeadlineAt, executionDeadlineAt);
    // Read only the helper artifact: no projectState, readRun or cancel call
    // drives the timeout. The independent existing Job must enforce the cap.
    const receipt = await wait(async () => {
      try { return JSON.parse((await readFile(started.process.receiptPath, 'utf8')).replace(/^\uFEFF/, '')); }
      catch { return null; }
    }, r => r?.release === 'confirmed', 25000);
    assert.equal(receipt.executionDeadlineAt, executionDeadlineAt);
    assert.equal(receipt.deadlineCancellation.reason, 'budget_exceeded');
    assert.equal(receipt.releaseProof.activeProcessCount, 0);
    assert.equal(receipt.releaseProof.deadlineExceeded, true);
    const lateMs = Date.parse(receipt.deadlineCancellation.triggeredAt) - Date.parse(executionDeadlineAt);
    assert.ok(lateMs >= 0 && lateMs < 2000, 'existing watchdog must cancel within a bounded scheduling tolerance');
    const reopened = createClaudeClient(options);
    const recovered = await reopened.readRun(runId);
    assert.equal(recovered.status, 'cancelled');
    assert.equal(recovered.diagnostics.cancellation.context.trigger, 'budget_exceeded');
    assert.equal(recovered.resourceRelease.confirmed, true);
    console.log(JSON.stringify({ fixture: 'independent_native_deadline', lateMs,
      releaseLateMs: Date.parse(receipt.completedAt) - Date.parse(executionDeadlineAt), root, paidModels: 0, gpuTasks: 0 }));
  } finally { if (started) await client.cancel(runId).catch(() => {}); }
});

test('legacy, foreign, missing and conflicting evidence never becomes release', async () => {
  const { root } = await makeFixture(); const runsDir = path.join(root, 'runs');
  const legacy = { runId: 'claude_LEGACY', missionId: 'MIS_PROCESS_FIXTURE', status: 'running' };
  const observation = await inspectClaudeProcess({ record: legacy, runsDir });
  assert.equal(observation.confirmed, false); assert.equal(observation.code, 'CLAUDE_PROCESS_IDENTITY_UNAVAILABLE');
  assert.strictEqual(recoverClaudeProcessRecord(legacy, observation), legacy);
  const identity = createClaudeProcessIdentity({ runsDir, runId: 'claude_SYNTHETIC', missionId: legacy.missionId });
  const record = { ...legacy, runId: identity.runId, process: identity };
  await mkdir(identity.jobDir, { recursive: true });
  const ready = { jobName: identity.jobName, pid: 1001, processCreatedAt: '2026-10-08T10:00:00.0000000Z', startedAt: '2026-10-08T10:00:01Z' };
  await writeFile(identity.readyPath, JSON.stringify(ready));
  const missing = await inspectClaudeProcess({ record, runsDir, inspectJobImpl: async () => ({ jobName: identity.jobName, jobExists: false, pidState: 'reused', activeProcessCount: null }) });
  assert.equal(missing.confirmed, false); assert.equal(missing.code, 'CLAUDE_PROCESS_PID_REUSED');
  await writeFile(identity.receiptPath, JSON.stringify({ ...ready, pid: 1002, exitCode: 0, completedAt: '2026-10-08T10:01:00Z', release: 'confirmed', releaseProof: { activeProcessCount: 0, confirmed: true, checkedAt: '2026-10-08T10:01:00Z' } }));
  assert.equal((await inspectClaudeProcess({ record, runsDir })).confirmed, false);
  assert.equal((await inspectClaudeProcess({ record: { ...record, process: { ...identity, readyPath: path.join(root, 'foreign.json') } }, runsDir })).code, 'CLAUDE_PROCESS_IDENTITY_CONFLICT');
});

test('real owned child has kernel creation identity, complete-tree stop and restart receipt', { skip: process.platform !== 'win32' }, async () => {
  const { root, fixtureFile } = await makeFixture(); const options = fixtureOptions(root, fixtureFile);
  const client = createClaudeClient(options); const runId = 'claude_NATIVE_STOP';
  let started;
  try {
    started = await client.start(input(root, runId));
    assert.ok(started.process.pid > 0); assert.ok(started.process.processCreatedAt);
    assert.equal(started.resourceRelease.confirmed, false);
    const persisted = JSON.parse(await readFile(path.join(options.bridgeDir, 'claude-runs', runId + '.json'), 'utf8'));
    assert.equal(persisted.process.pid, started.process.pid); assert.equal(persisted.process.processCreatedAt, started.process.processCreatedAt);
    const changedTime = await inspectJobObjectProcess({ jobName: started.process.jobName, pid: started.process.pid, processCreatedAt: '2099-01-01T00:00:00Z' });
    assert.equal(changedTime.pidState, 'reused', 'a PID with a different creation time cannot be mistaken for this target');
    const reopened = createClaudeClient(options);
    const active = await reopened.readRun(runId);
    assert.equal(active.processInspection.state, 'active'); assert.equal(active.processInspection.observation.pidState, 'matched');
    const cancelled = await client.cancel(runId);
    assert.equal(cancelled.status, 'cancelled'); assert.equal(cancelled.resourceRelease.confirmed, true);
    assert.equal(cancelled.resourceRelease.proof.activeProcessCount, 0);
    const recovered = await reopened.readRun(runId);
    assert.equal(recovered.resourceRelease.confirmed, true); assert.equal(recovered.processRecovery.kind, 'verified_job_receipt');
    const receipt = JSON.parse((await readFile(started.process.receiptPath, 'utf8')).replace(/^\uFEFF/, ''));
    assert.equal(recovered.completedAt, receipt.completedAt);
    assert.equal((await reopened.readRun(runId)).processRecovery.receiptDigest, recovered.processRecovery.receiptDigest);
    console.log(JSON.stringify({ fixture: 'normal_stop', root, pid: started.process.pid, processCreatedAt: started.process.processCreatedAt, receiptDigest: recovered.processRecovery.receiptDigest, paidModels: 0, gpuTasks: 0 }));
  } finally { if (started) await client.cancel(runId).catch(() => {}); }
});

test('owner exit is independently supervised and reopening recovers evidence without guessing exit time', { skip: process.platform !== 'win32' }, async () => {
  const { root, fixtureFile } = await makeFixture(); const driverFile = path.join(root, 'owned-driver.mjs');
  const clientUrl = pathToFileURL(fileURLToPath(new URL('../client-runtime/claude-client.mjs', import.meta.url))).href;
  const jobUrl = pathToFileURL(fileURLToPath(new URL('../client-runtime/windows-job-object.mjs', import.meta.url))).href;
  const options = fixtureOptions(root, fixtureFile); const runId = 'claude_NATIVE_OWNER_EXIT';
  const driver = `import fs from'node:fs/promises';import{createClaudeClient}from ${JSON.stringify(clientUrl)};import{spawnJobObjectProcess,windowsCommandLine}from ${JSON.stringify(jobUrl)};const root=${JSON.stringify(root)},fixture=${JSON.stringify(fixtureFile)};const client=createClaudeClient({command:process.execPath,jobObject:true,bridgeDir:root+'/bridge',hostConfigDir:root+'/host',execFileImpl:(c,a,o,cb)=>cb(null,a[0]==='--version'?'2.1.0 fixture':'{"loggedIn":true}',''),spawnJobObjectImpl:opts=>spawnJobObjectProcess({...opts,filePath:process.execPath,arguments:windowsCommandLine([fixture])})});const started=await client.start(${JSON.stringify(input(root, runId))});await fs.writeFile(root+'/driver-ready.json',JSON.stringify({runId:started.runId,process:started.process}));process.exit(0);`;
  await writeFile(driverFile, driver);
  const owner = spawn(process.execPath, [driverFile], { windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
  let stderr = ''; owner.stderr.on('data', c => { stderr += c; });
  const exitCode = await new Promise(resolve => owner.on('close', resolve));
  assert.equal(exitCode, 0, stderr);
  const ready = JSON.parse(await readFile(path.join(root, 'driver-ready.json'), 'utf8'));
  await wait(async () => { try { return JSON.parse((await readFile(ready.process.receiptPath, 'utf8')).replace(/^\uFEFF/, '')); } catch { return null; } }, r => r?.release === 'confirmed');
  const reopened = createClaudeClient(options);
  const recovered = await reopened.readRun(runId);
  assert.equal(recovered.status, 'cancelled'); assert.equal(recovered.resourceRelease.confirmed, true);
  assert.equal(recovered.resourceRelease.proof.activeProcessCount, 0); assert.equal(recovered.processRecovery.ownerLost, true);
  assert.ok(recovered.diagnostics.close); assert.equal(recovered.diagnostics.close.at, recovered.processRecovery.exitedAt);
  const events = await readFile(path.join(options.bridgeDir, 'claude-runs', runId + '.jsonl'), 'utf8');
  assert.match(events, /process_recovered/);
  console.log(JSON.stringify({ fixture: 'owner_exit_reopen', root, ownerPid: owner.pid, targetPid: ready.process.pid, receiptDigest: recovered.processRecovery.receiptDigest, paidModels: 0, gpuTasks: 0 }));
});

test('successful result and matched normal exit survive terminal-unreleased cleanup diagnostics and an earlier cancelled projection', () => {
  const record = { runId: 'result_cleanup', missionId: 'MIS_RESULT', status: 'cancelled', diagnostics: { cancellation: { context: { trigger: 'terminal_unreleased' } } }, processRecovery: { receiptDigest: 'same' }, resourceRelease: { confirmed: true } };
  const inspection = { confirmed: true, state: 'exited', receiptDigest: 'same', identity: { jobName: 'owned', pid: 1, processCreatedAt: '2026-10-09T01:00:00Z', receiptPath: 'owned-receipt' }, receipt: { jobName: 'owned', pid: 1, processCreatedAt: '2026-10-09T01:00:00Z', completedAt: '2026-10-09T01:01:00Z', exitCode: 0, releaseProof: { confirmed: true, activeProcessCount: 0, ownerLost: false } } };
  const recovered = recoverClaudeProcessRecord(record, inspection, [{ type: 'result', subtype: 'success', is_error: false }]);
  assert.equal(recovered.status, 'completed'); assert.equal(recovered.diagnostics.cancellation.context.trigger, 'terminal_unreleased'); assert.equal(recovered.diagnostics.close.exitCode, 0); assert.equal(recovered.completedAt, inspection.receipt.completedAt);
  assert.equal(recoverClaudeProcessRecord(recovered, inspection, [{ type: 'result', subtype: 'success' }]), recovered);
  assert.equal(recoverClaudeProcessRecord({ ...record, error: { code: 'CLAUDE_TOOL_PERMISSION_DENIED' } }, inspection, [{ type: 'result', subtype: 'success' }]).status, 'failed');
});

test('termination failure racing normal exit reaches matched receipt recovery through the live client', async () => {
  const { root } = await makeFixture();
  const kernelError = Object.assign(new Error('OpenJobObject failed after natural exit'), { code: 'FIXTURE_JOB_GONE' });
  let deliverResult;
  const client = createClaudeClient({ command: process.execPath, jobObject: true,
    fenceRegistryDir: path.join(root, 'execution-retirement-fences'),
    bridgeDir: path.join(root, 'bridge'), hostConfigDir: path.join(root, 'host'), execFileImpl: authProbe,
    spawnJobObjectImpl: async opts => {
      const ready = { jobName: opts.jobName, pid: 1001, processCreatedAt: '2026-10-09T10:40:50.1783694Z', startedAt: '2026-10-09T10:40:50Z' };
      await writeFile(opts.readyPath, JSON.stringify(ready));
      let finish;
      const result = new Promise(resolve => { finish = resolve; });
      deliverResult = () => opts.onStdout(JSON.stringify({ type: 'result', subtype: 'success', is_error: false,
        session_id: 'fixture-session', result: 'successful provider result', usage: {} }) + '\n');
      return { helperPid: 1002, started: Promise.resolve(ready), result, terminate: async () => {
        const receipt = { ...ready, exitCode: 0, completedAt: '2026-10-09T10:41:57.9974018Z', release: 'confirmed',
          releaseProof: { activeProcessCount: 0, confirmed: true, ownerLost: false, checkedAt: '2026-10-09T10:41:57.9974018Z' } };
        await writeFile(opts.receiptPath, JSON.stringify(receipt));
        finish(receipt);
        throw kernelError;
      } };
    } });
  const runId = 'claude_TERMINATION_RACE';
  await client.start(input(root, runId)); deliverResult();
  await wait(async () => JSON.parse(await readFile(path.join(root, 'bridge/claude-runs', runId + '.json'), 'utf8')),
    record => record.status === 'completed');
  const cancelled = await client.cancel(runId);
  assert.equal(cancelled.status, 'completed');
  assert.equal(cancelled.resourceRelease.confirmed, true);
  assert.equal(cancelled.resourceRelease.proof.activeProcessCount, 0);
  assert.equal(cancelled.processTerminationRecovery.terminationError.code, kernelError.code);
  assert.equal(cancelled.processTerminationRecovery.receiptDigest, cancelled.resourceRelease.proof.receiptDigest);
});

test('termination errors remain errors for foreign, reused, nonzero or missing receipts', async () => {
  const { root } = await makeFixture(); const runsDir = path.join(root, 'runs');
  const identity = createClaudeProcessIdentity({ runsDir, runId: 'claude_TERMINATION_REFUSAL', missionId: 'MIS_PROCESS_FIXTURE' });
  await mkdir(identity.jobDir, { recursive: true });
  const ready = { jobName: identity.jobName, pid: 1001, processCreatedAt: '2026-10-09T10:40:50.1783694Z' };
  await writeFile(identity.readyPath, JSON.stringify(ready));
  const record = { runId: identity.runId, missionId: identity.missionId, process: { ...identity, ...ready } };
  const receipt = { ...ready, exitCode: 0, completedAt: '2026-10-09T10:41:57.9974018Z', release: 'confirmed',
    releaseProof: { activeProcessCount: 0, confirmed: true, checkedAt: '2026-10-09T10:41:57.9974018Z' } };
  const kernelError = new Error('OpenJobObject failed');
  for (const variant of [{ ...receipt, jobName: 'foreign' }, { ...receipt, pid: 1002 },
    { ...receipt, processCreatedAt: '2026-10-09T10:40:50.1783695Z' },
    { ...receipt, releaseProof: { ...receipt.releaseProof, activeProcessCount: 1 } }, null]) {
    await writeFile(identity.receiptPath, JSON.stringify(variant));
    await assert.rejects(terminateClaudeProcessWithReceipt({ record, runsDir, terminate: async () => { throw kernelError; },
      inspectJobImpl: async () => ({ jobName: identity.jobName, jobExists: false, pidState: 'missing', activeProcessCount: null }) }),
      error => error === kernelError);
  }
  await writeFile(identity.receiptPath, JSON.stringify(receipt));
  await assert.rejects(terminateClaudeProcessWithReceipt({ record: { ...record, missionId: 'MIS_FOREIGN' }, runsDir,
    terminate: async () => { throw kernelError; } }), error => error === kernelError);
  await assert.rejects(terminateClaudeProcessWithReceipt({ record: { ...record, runId: 'claude_FOREIGN' }, runsDir,
    terminate: async () => { throw kernelError; } }), error => error === kernelError);
});
