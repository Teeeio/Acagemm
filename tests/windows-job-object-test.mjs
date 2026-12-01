import test from 'node:test';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import {
  removeTreeEventually,
  spawnJobObjectProcess,
  terminateJobObject,
  windowsCommandLine,
} from '../client-runtime/windows-job-object.mjs';

// The owner has to cold-start a Node child under whatever load the machine is
// already under. These assertions mean "the descendant is eventually recorded"
// and "the descendant was eventually released", not "within an idle-machine
// interval": a 3 s deadline expired on a saturated box and reported a
// scheduling delay as a Job Object defect.
const TREE_SETTLE_DEADLINE_MS = 30_000;

test('job object helper manages and terminates a child process tree', { skip: process.platform !== 'win32' }, async () => {
  const root = await mkdtemp(join(process.cwd(), '.tmp-job-test-'));
  const stdoutPath = join(root, 'stdout.log');
  const stderrPath = join(root, 'stderr.log');
  const jobName = `Local\\Acagemm-Test-${process.pid}-${Date.now()}`;
  const child = await spawnJobObjectProcess({
    filePath: process.execPath,
    arguments: '-e "setTimeout(() => {}, 30000)"',
    cwd: root, stdoutPath, stderrPath, tempRoot: root, jobName,
  });
  assert.ok(child.helperPid > 0);
  // Wait for the start handshake instead of guessing with a fixed delay: the
  // Job Object only exists once the helper has returned its ready sidecar, so
  // a 200 ms sleep turned PowerShell cold start under load into
  // "OpenJobObject failed" rather than a measured contract violation.
  const started = await child.started;
  assert.equal(started.jobName, jobName);
  assert.ok(started.pid > 0);
  const terminated = await terminateJobObject(child.jobName);
  assert.equal(terminated.terminated, true);
  const result = await child.result;
  assert.equal(result.release, 'confirmed');
  await assert.doesNotReject(() => readFile(stdoutPath));
  assert.ok(await removeTreeEventually(root), 'test root should be removable after the helper closes');
});

test('job object termination releases descendants and helper failures fail closed', { skip: process.platform !== 'win32' }, async () => {
  const root = await mkdtemp(join(process.cwd(), '.tmp-job-tree-test-'));
  const stdoutPath = join(root, 'stdout.log');
  const stderrPath = join(root, 'stderr.log');
  const pidPath = join(root, 'child.pid');
  const script = [
    "import { spawn } from 'node:child_process';",
    "import { writeFile } from 'node:fs/promises';",
    "const child = spawn(process.execPath, ['-e', 'setInterval(() => {}, 30000)'], { windowsHide: true, stdio: 'ignore' });",
    `await writeFile(${JSON.stringify(pidPath)}, String(child.pid));`,
    "setInterval(() => {}, 30000);",
  ].join('');
  const jobName = `Local\\Acagemm-Tree-${process.pid}-${Date.now()}`;
  let owner;
  let descendantPid = null;
  let cleanupOk = false;
  try {
    owner = await spawnJobObjectProcess({
      filePath: process.execPath,
      arguments: `--input-type=module -e ${JSON.stringify(script)}`,
      cwd: root, stdoutPath, stderrPath, tempRoot: root, jobName,
    });
    // Wait for a *valid* PID, not merely for the file to exist. `writeFile`
    // creates (and truncates) the file before the bytes land, so on a loaded
    // machine the reader can observe it empty — `Number('')` is 0, which the
    // loop below used to return as the answer and report as "the descendant
    // was not recorded". A positive integer is the only value that ends the
    // wait; everything else keeps polling, so a spawn that genuinely failed
    // still fails (as a timeout whose message carries what was last observed).
    descendantPid = await (async () => {
      const deadline = Date.now() + TREE_SETTLE_DEADLINE_MS;
      let observed = null;
      while (Date.now() < deadline) {
        try { observed = (await readFile(pidPath, 'utf8')).trim(); } catch { observed = null; }
        if (/^\d+$/.test(observed ?? '') && Number(observed) > 0) return Number(observed);
        await delay(40);
      }
      throw new Error(`descendant PID was not recorded; last observed content: ${JSON.stringify(observed)}`);
    })();
    assert.doesNotThrow(() => process.kill(descendantPid, 0));
    const duplicate = await spawnJobObjectProcess({ filePath: process.execPath,
      arguments: '-e "setTimeout(() => {}, 30000)"', cwd: root,
      stdoutPath: join(root, 'duplicate.stdout'), stderrPath: join(root, 'duplicate.stderr'), tempRoot: root, jobName });
    await assert.rejects(duplicate.result, 'duplicate Job names must not join another task');
  } finally {
    if (owner) {
      const bad = await spawnJobObjectProcess({ filePath: 'C:\\path\\that\\does-not-exist.exe', arguments: '', cwd: root,
        stdoutPath: join(root, 'bad.stdout'), stderrPath: join(root, 'bad.stderr'), tempRoot: root, jobName: `${jobName}-bad` });
      await assert.rejects(
        bad.result,
        'invalid executable must reject the helper result rather than report a release success',
      );
      await terminateJobObject(owner.jobName);
      const result = await owner.result;
      assert.equal(result.release, 'confirmed');
      if (descendantPid) {
        await (async () => {
          const deadline = Date.now() + TREE_SETTLE_DEADLINE_MS;
          while (Date.now() < deadline) {
            try { process.kill(descendantPid, 0); } catch { return; }
            await delay(40);
          }
          throw new Error('Job Object termination did not release descendant PID ' + descendantPid);
        })();
      }
    }
    cleanupOk = await removeTreeEventually(root);
  }
  assert.ok(cleanupOk, 'test root should be removable once every Job Object in it has been released');
});

test('job object supervisor bridges stdin and tails JSONL before the receipt', { skip: process.platform !== 'win32' }, async () => {
  const root = await mkdtemp(join(process.cwd(), '.tmp-job-stream-test-'));
  const stdoutPath = join(root, 'stdout.log');
  const stderrPath = join(root, 'stderr.log');
  const stdinPath = join(root, 'stdin.txt');
  const readyPath = join(root, 'ready.json');
  const receiptPath = join(root, 'receipt.json');
  const script = [
    "let body = '';",
    "process.stdin.setEncoding('utf8');",
    "process.stdin.on('data', chunk => body += chunk);",
    "process.stdin.on('end', () => {",
    "  process.stdout.write(JSON.stringify({type:'thread.started', text:body}) + '\\n');",
    "  setTimeout(() => { process.stdout.write(JSON.stringify({type:'turn.completed', usage:{input_tokens:7, output_tokens:2}}) + '\\n'); }, 80);",
    "});",
  ].join('');
  await writeFile(stdinPath, 'operator prompt\n', 'utf8');
  const lines = [];
  const errors = [];
  const jobName = `Local\\Acagemm-Stream-${process.pid}-${Date.now()}`;
  let cleanupOk = false;
  try {
    const supervisor = await spawnJobObjectProcess({
      filePath: process.execPath,
      arguments: `--input-type=module -e ${JSON.stringify(script)}`,
      cwd: root, stdoutPath, stderrPath, stdinPath, readyPath, receiptPath,
      tempRoot: root, jobName,
      onStdout: chunk => lines.push(chunk),
      onStderr: chunk => errors.push(chunk),
      pollMs: 15,
    });
    const started = await supervisor.started;
    assert.equal(started.jobName, jobName);
    assert.ok(started.pid > 0);
    const receipt = await supervisor.result;
    assert.equal(receipt.release, 'confirmed');
    assert.equal(receipt.releaseProof.confirmed, true);
    assert.equal(receipt.releaseProof.activeProcessCount, 0);
    assert.equal(receipt.releaseProof.ownerLost, false);
    const output = lines.join('');
    assert.match(output, /thread\.started/);
    assert.match(output, /operator prompt/);
    assert.match(output, /turn\.completed/);
    assert.equal(errors.join(''), '');
    assert.equal(JSON.parse((await readFile(readyPath, 'utf8')).replace(/^\uFEFF/, '')).jobName, jobName);
    assert.ok((await readFile(receiptPath, 'utf8')).includes('releaseProof'));
  } finally {
    cleanupOk = await removeTreeEventually(root);
  }
  assert.ok(cleanupOk, 'test root should be removable once the streamed Job Object is released');
});


test('absolute Job deadline evidence is exact and cannot invent a cancellation', async () => {
  const { assertJobDeadlineEvidence: check } = await import('../client-runtime/windows-job-object.mjs');
  assert.equal(typeof check, 'function');
  const executionDeadlineAt = '2026-10-18T10:00:00.000Z';
  const ready = { executionDeadlineAt };
  const receipt = { executionDeadlineAt, completedAt: '2026-10-18T10:00:01.000Z',
    deadlineCancellation: { reason: 'budget_exceeded', deadlineAt: executionDeadlineAt, triggeredAt: '2026-10-18T10:00:00.010Z' },
    releaseProof: { deadlineExceeded: true, ownerLost: false } };
  assert.doesNotThrow(() => check({ executionDeadlineAt, ready }));
  assert.doesNotThrow(() => check({ executionDeadlineAt, ready, receipt }));
  assert.doesNotThrow(() => check({ ready: {}, receipt: { releaseProof: {} } }));
  for (const change of [x => { x.ready.executionDeadlineAt = null; }, x => { x.receipt.executionDeadlineAt = 'foreign'; },
    x => { x.receipt.deadlineCancellation.triggeredAt = '2026-10-18T09:59:59Z'; },
    x => { x.receipt.deadlineCancellation.triggeredAt = '2026-10-18T10:00:02Z'; },
    x => { x.receipt.deadlineCancellation.deadlineAt = '2026-10-18T10:00:00Z'; },
    x => { x.receipt.deadlineCancellation.reason = 'cancelled'; },
    x => { x.receipt.deadlineCancellation.triggeredAt = '2026/10/18 10:00:00 UTC'; },
    x => { x.receipt.completedAt = '2026/10/18 10:00:01 UTC'; },
    x => { x.receipt.releaseProof.ownerLost = true; }, x => { x.receipt.releaseProof.deadlineExceeded = false; },
    x => { x.receipt.deadlineCancellation = null; }]) {
    const value = structuredClone({ executionDeadlineAt, ready, receipt }); change(value);
    assert.throws(() => check(value), { code: 'CODEX_JOB_PROTOCOL_INVALID' });
  }
  assert.throws(() => check({ ready: {}, receipt }), { code: 'CODEX_JOB_PROTOCOL_INVALID' });
});

test('invalid or expired absolute Job deadline is refused before effects', { skip: process.platform !== 'win32' }, async () => {
  for (const executionDeadlineAt of ['', 'not-a-date', '2026-02-30T10:00:00Z', 12, '2026-10-18']) {
    await assert.rejects(spawnJobObjectProcess({ filePath: process.execPath, cwd: process.cwd(),
      stdoutPath: 'deadline-must-not-create.stdout', stderrPath: 'deadline-must-not-create.stderr',
      tempRoot: 'deadline-must-not-create-directory', executionDeadlineAt }), { code: 'AGENT_EXECUTION_DEADLINE_INVALID' });
  }
  await assert.rejects(spawnJobObjectProcess({ filePath: process.execPath, cwd: process.cwd(),
    stdoutPath: 'deadline-must-not-create.stdout', stderrPath: 'deadline-must-not-create.stderr',
    tempRoot: 'deadline-must-not-create-directory', executionDeadlineAt: '2000-01-01T00:00:00.000Z' }),
    { code: 'AGENT_EXECUTION_DEADLINE_EXPIRED' });
});


test('native Job deadline autonomously releases a process tree without projectState', { skip: process.platform !== 'win32', timeout: 90_000 }, async t => {
  const root = await mkdtemp(join(process.cwd(), '.tmp-job-deadline-'));
  const childPidPath = join(root, 'child.pid');
  const scriptPath = join(root, 'target.mjs');
  await writeFile(scriptPath, [
    "import { spawn } from 'node:child_process';",
    "import { writeFileSync } from 'node:fs';",
    "const child = spawn(process.execPath,['-e','setInterval(()=>{},30000)'],{windowsHide:true,stdio:'ignore'});",
    `writeFileSync(${JSON.stringify(childPidPath)},String(child.pid));`,
    "setInterval(()=>{},30000);",
  ].join('\n'));
  const executionDeadlineAt = new Date(Date.now()+20_000).toISOString().replace('Z','+00:00');
  let child;
  try {
    child = await spawnJobObjectProcess({ filePath:process.execPath,arguments:windowsCommandLine([scriptPath]),cwd:root,
      stdoutPath:join(root,'out'),stderrPath:join(root,'err'),tempRoot:root,executionDeadlineAt });
    assert.equal((await child.started).executionDeadlineAt,executionDeadlineAt);
    // The adapter's own native owner must enforce the clock; no projectState,
    // explicit cancellation, supervisor kill or application polling is involved.
    const receipt = await child.result;
    assert.equal(receipt.executionDeadlineAt,executionDeadlineAt);
    assert.equal(receipt.release,'confirmed');
    assert.equal(receipt.releaseProof.activeProcessCount,0);
    assert.equal(receipt.releaseProof.deadlineExceeded,true);
    assert.equal(receipt.releaseProof.ownerLost,false);
    assert.equal(receipt.deadlineCancellation.reason,'budget_exceeded');
    assert.equal(receipt.deadlineCancellation.deadlineAt,executionDeadlineAt);
    assert.ok(Date.parse(receipt.deadlineCancellation.triggeredAt)>=Date.parse(executionDeadlineAt));
    assert.ok(Date.parse(receipt.completedAt)>=Date.parse(receipt.deadlineCancellation.triggeredAt));
    const descendantPid=Number((await readFile(childPidPath,'utf8')).trim());
    assert.ok(descendantPid>0);
    assert.throws(()=>process.kill(descendantPid,0));
    t.diagnostic(JSON.stringify({deadlineAt:executionDeadlineAt,triggeredAt:receipt.deadlineCancellation.triggeredAt,
      completedAt:receipt.completedAt,latenessMs:Date.parse(receipt.deadlineCancellation.triggeredAt)-Date.parse(executionDeadlineAt),
      activeProcessCount:receipt.releaseProof.activeProcessCount}));
  } finally {
    if (child) { await terminateJobObject(child.jobName).catch(()=>{}); await child.result.catch(()=>{}); }
    assert.ok(await removeTreeEventually(root));
  }
});

test('native early exit and explicit cancellation keep their cause before an armed deadline', { skip: process.platform !== 'win32', timeout: 90_000 }, async () => {
  const root=await mkdtemp(join(process.cwd(),'.tmp-job-deadline-cause-'));
  try {
    for (const cancel of [false,true]) {
      const executionDeadlineAt=new Date(Date.now()+60_000).toISOString();
      const child=await spawnJobObjectProcess({filePath:process.execPath,
        arguments:windowsCommandLine(['-e',cancel?'setInterval(()=>{},30000)':'process.exit(0)']),cwd:root,
        stdoutPath:join(root,`out-${cancel}`),stderrPath:join(root,`err-${cancel}`),tempRoot:root,executionDeadlineAt});
      await child.started;
      if(cancel) await terminateJobObject(child.jobName);
      const receipt=await child.result;
      assert.equal(receipt.executionDeadlineAt,executionDeadlineAt);
      assert.equal(receipt.releaseProof.deadlineExceeded,false);
      assert.equal(receipt.deadlineCancellation,null);
      assert.equal(receipt.releaseProof.ownerLost,false);
      assert.equal(receipt.releaseProof.activeProcessCount,0);
      if(!cancel) assert.equal(receipt.exitCode,0);
    }
  } finally { assert.ok(await removeTreeEventually(root)); }
});

test('native helper independently refuses an expired deadline before target creation', { skip: process.platform !== 'win32' }, async () => {
  const root=await mkdtemp(join(process.cwd(),'.tmp-job-helper-expired-'));
  const marker=join(root,'must-not-exist');
  const config=join(root,'config.txt');
  const values={executionDeadlineAt:'2000-01-01T00:00:00.000Z',filePath:process.execPath,
    arguments:windowsCommandLine(['-e',`require('fs').writeFileSync(${JSON.stringify(marker)},'ran')`]),cwd:root,
    jobName:`Local\\Expired-${process.pid}-${Date.now()}`,stdoutPath:join(root,'out'),stderrPath:join(root,'err'),
    readyPath:join(root,'ready'),receiptPath:join(root,'receipt')};
  await writeFile(config,Object.entries(values).map(([key,value])=>key+'='+Buffer.from(value).toString('base64')).join('\n'));
  try {
    await assert.rejects(promisify(execFile)('powershell.exe',['-NoProfile','-NonInteractive','-ExecutionPolicy','Bypass',
      '-File',fileURLToPath(new URL('../client-runtime/windows-job-object-helper.ps1',import.meta.url)),'-Action','start','-Config',config],
      {windowsHide:true,timeout:60_000}),error=>/AGENT_EXECUTION_DEADLINE_EXPIRED/.test(error.stderr));
    for(const file of [marker,values.stdoutPath,values.stderrPath,values.readyPath,values.receiptPath])
      await assert.rejects(readFile(file),{code:'ENOENT'});
  } finally { assert.ok(await removeTreeEventually(root)); }
});


test('native deadline also bounds surviving descendants after natural root exit', { skip: process.platform !== 'win32', timeout: 90_000 }, async t => {
  const root=await mkdtemp(join(process.cwd(),'.tmp-job-deadline-drain-'));
  const target=join(root,'root.mjs'), pidFile=join(root,'child.pid');
  const deadlineMs=Date.now()+12_000;
  const executionDeadlineAt=new Date(deadlineMs).toISOString();
  await writeFile(target,[
    "import { spawn } from 'node:child_process';import { writeFileSync } from 'node:fs';",
    "const child=spawn(process.execPath,['-e','setInterval(()=>{},30000)'],{windowsHide:true,detached:true,stdio:'ignore'});",
    `writeFileSync(${JSON.stringify(pidFile)},String(child.pid));child.unref();`,
    // detached avoids Node/libuv's own child Job auto-cleanup on root exit;
    // the descendant still inherits the adapter's enclosing execution Job.
    // Exit two seconds before the fixed deadline, inside the existing five
    // second descendant drain. The child remains a member of the same Job.
    `setTimeout(()=>process.exit(0),Math.max(0,${deadlineMs-2000}-Date.now()));`,
  ].join('\n'));
  let child;
  try {
    child=await spawnJobObjectProcess({filePath:process.execPath,arguments:windowsCommandLine([target]),cwd:root,
      tempRoot:root,stdoutPath:join(root,'out'),stderrPath:join(root,'err'),executionDeadlineAt});
    await child.started;
    const receipt=await child.result;
    assert.equal(receipt.exitCode,0);
    assert.equal(receipt.releaseProof.deadlineExceeded,true);
    assert.equal(receipt.releaseProof.ownerLost,false);
    assert.equal(receipt.releaseProof.activeProcessCount,0);
    assert.equal(receipt.deadlineCancellation.deadlineAt,executionDeadlineAt);
    const pid=Number((await readFile(pidFile,'utf8')).trim());assert.ok(pid>0);
    assert.throws(()=>process.kill(pid,0));
    t.diagnostic(JSON.stringify({rootExitCode:receipt.exitCode,deadlineAt:executionDeadlineAt,
      triggeredAt:receipt.deadlineCancellation.triggeredAt,completedAt:receipt.completedAt,
      latenessMs:Date.parse(receipt.deadlineCancellation.triggeredAt)-deadlineMs,activeProcessCount:0}));
  } finally {
    if(child){await terminateJobObject(child.jobName).catch(()=>{});await child.result.catch(()=>{});}
    assert.ok(await removeTreeEventually(root));
  }
});
