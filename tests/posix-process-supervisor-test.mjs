import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import fsPromises from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';
import path from 'node:path';
import { createPosixProcessIdentity, inspectPosixProcess, requestPosixCancellation, recoverPosixProcessRecord, startPosixSupervisedProcess } from '../client-runtime/posix-process-supervisor.mjs';
import { readLinuxProcessIdentity, inspectLinuxIdentity, inspectLinuxGroup } from '../client-runtime/posix-process-identity.mjs';
const owner = { pid: 11, bootId: 'boot', startTicks: '99', groupId: 11, sessionId: 11, state: 'S' };
const worker = { ...owner, pid: 22, groupId: 22, sessionId: 22, startTicks: '100' };
const supervisor = { ...owner, pid: 33, groupId: 33, sessionId: 33, startTicks: '101' };
const fixture = async t => {
  const runsDir = await mkdtemp(path.resolve('.tmp-posix-contract-'));
  t.after(() => rm(runsDir, { recursive: true, force: true }));
  const identity = await createPosixProcessIdentity({ runsDir, runId: 'r1', missionId: 'm1', readIdentity: async () => owner });
  const record = { runId: 'r1', missionId: 'm1', process: identity, status: 'running', diagnostics: {} };
  await mkdir(identity.jobDir);
  const ready = { schemaVersion: identity.schemaVersion, token: identity.token, runId: 'r1', missionId: 'm1', owner, supervisor, worker, startedAt: new Date().toISOString() };
  const receipt = { ...ready, exitCode: 0, signal: null, completedAt: new Date().toISOString(), release: 'confirmed',
    releaseProof: { confirmed: true, state: 'absent', activeProcessCount: 0, checkedAt: new Date().toISOString() } };
  const save = (name, value) => writeFile(identity[name + 'Path'], JSON.stringify(value));
  const inspect = () => inspectPosixProcess({ record, runsDir, inspectIdentity: async () => ({ state: 'active' }) });
  return { runsDir, identity, record, ready, receipt, save, inspect };
};
test('Linux stat parser handles spaces and parentheses in command; pins boot/start ticks', async () => {
  const fields = ['S','1','22','22', ...Array(15).fill('0'), '678', ...Array(5).fill('0')];
  const value = await readLinuxProcessIdentity(22, { read: async file => file.endsWith('boot_id') ? 'boot\n' : '22 (name (x)) ' + fields.join(' ') });
  assert.equal(value.startTicks, '678'); assert.equal(value.groupId,22); assert.equal(value.bootId,'boot');
});
test('PID reuse and inaccessible /proc never become active or released', async () => {
  assert.equal((await inspectLinuxIdentity(owner,{readIdentity:async()=>({...owner,startTicks:'changed'})})).state,'reused');
  assert.equal((await inspectLinuxIdentity(owner,{readIdentity:async()=>{throw Object.assign(Error(),{code:'EACCES'});}})).state,'unknown');
  assert.equal((await inspectLinuxGroup(22,{signal:()=>{throw Object.assign(Error(),{code:'EPERM'});}})).confirmed,false);
});
test('group release requires absence or a complete zombie census', async () => {
  assert.equal((await inspectLinuxGroup(22,{signal:()=>{throw Object.assign(Error(),{code:'ESRCH'});}})).confirmed,true);
  assert.equal((await inspectLinuxGroup(22,{signal:()=>{},list:async()=>['22'],readIdentity:async()=>({...worker,state:'Z'})})).state,'zombies_only');
  assert.equal((await inspectLinuxGroup(22,{signal:()=>{},list:async()=>['22'],readIdentity:async()=>{throw Error('denied');}})).confirmed,false);
});
test('missing startup or vanished supervisor does not prove release', async t => {
  const f=await fixture(t);assert.equal((await f.inspect()).confirmed,false);
  await f.save('ready',f.ready);
  const state=await inspectPosixProcess({record:f.record,runsDir:f.runsDir,inspectIdentity:async()=>({state:'absent'})});
  assert.equal(state.code,'POSIX_AGENT_EXIT_RECEIPT_MISSING');
});
test('token, Mission, process reuse, boot and path conflicts are rejected', async t => {
  const f=await fixture(t);
  for(const patch of [{token:'foreign'},{missionId:'m2'},{worker:{...worker,bootId:'other'}},{worker:{...worker,groupId:99}}]) {
    await f.save('ready',{...f.ready,...patch});assert.equal((await f.inspect()).confirmed,false);
  }
  await f.save('ready',f.ready);f.record.process={...f.identity,worker:{...worker,startTicks:'old'}};
  assert.equal((await f.inspect()).confirmed,false);
  f.record.process={...f.identity,receiptPath:path.resolve('foreign')};assert.equal((await f.inspect()).confirmed,false);
});
test('terminal close without exact released receipt stays quarantined', async t => {
  const f=await fixture(t);await f.save('ready',f.ready);
  for(const patch of [{token:'foreign'},{supervisor:{...supervisor,startTicks:'reused'}},{release:'unconfirmed'},
    {releaseProof:{...f.receipt.releaseProof,activeProcessCount:1}},{releaseProof:{...f.receipt.releaseProof,state:'unknown'}},{exitCode:null,signal:null}]) {
    await f.save('receipt',{...f.receipt,...patch});assert.equal((await f.inspect()).confirmed,false);
  }
});
test('matched receipt recovers completed result and preserves original permission failure', async t => {
  const f=await fixture(t);await f.save('ready',f.ready);await f.save('receipt',f.receipt);
  const inspection=await f.inspect();assert.equal(inspection.confirmed,true);
  const recovered=recoverPosixProcessRecord(f.record,inspection,[{type:'result',subtype:'success'}]);
  assert.equal(recovered.status,'completed');assert.equal(recovered.resourceRelease.source,'linux-process-group');
  assert.equal(recoverPosixProcessRecord({...f.record,error:{code:'CLAUDE_TOOL_PERMISSION_DENIED'}},inspection,[{type:'result'}]).status,'failed');
  assert.equal(recoverPosixProcessRecord(recovered,inspection,[{type:'result',subtype:'success'}]),recovered);
});
test('recovery cancellation writes only token request and requires actual receipt', async t => {
  const f=await fixture(t);await f.save('ready',f.ready);
  setTimeout(()=>void f.save('receipt',{...f.receipt,releaseProof:{...f.receipt.releaseProof,cancelled:true}}),30);
  const result=await requestPosixCancellation({record:f.record,runsDir:f.runsDir,timeoutMs:300,inspectIdentity:async()=>({state:'active'})});
  assert.equal(result.confirmed,true);assert.equal(JSON.parse(await readFile(f.identity.cancelPath,'utf8')).token,f.identity.token);
});
test('frozen execution deadline is identity-bound and never inferred from foreign receipt', async t => {
  const f = await fixture(t);
  const deadlineAt = new Date(Date.now() + 1000).toISOString();
  const identity = await createPosixProcessIdentity({ runsDir: f.runsDir, runId: 'deadline', missionId: 'm1', executionDeadlineAt: deadlineAt, readIdentity: async () => owner });
  assert.equal(identity.executionDeadlineAt, deadlineAt);
  f.record.process.executionDeadlineAt = deadlineAt;
  f.ready.executionDeadlineAt = deadlineAt;
  f.receipt.executionDeadlineAt = deadlineAt;
  f.receipt.deadlineCancellation = { reason: 'budget_exceeded', deadlineAt, triggeredAt: deadlineAt };
  f.receipt.releaseProof.deadlineExceeded = true;
  f.receipt.completedAt = new Date(Date.parse(deadlineAt) + 1).toISOString();
  await f.save('ready', f.ready);
  await f.save('receipt', f.receipt);
  const valid = await f.inspect();
  assert.equal(valid.confirmed, true);
  const typed = { ...f.record, status: 'failed', error: { code: 'CLAUDE_TRANSPORT_ERROR', message: 'original provider fault' } };
  assert.deepEqual(recoverPosixProcessRecord(typed, valid).error, typed.error);
  for (const patch of [{ executionDeadlineAt: null }, { deadlineCancellation: { ...f.receipt.deadlineCancellation, deadlineAt: new Date(Date.parse(deadlineAt) + 1).toISOString() } },
    { deadlineCancellation: { ...f.receipt.deadlineCancellation, triggeredAt: new Date(Date.parse(deadlineAt) - 1).toISOString() } }]) {
    await f.save('receipt', { ...f.receipt, ...patch });
    assert.equal((await f.inspect()).confirmed, false, 'changed deadline/early trigger cannot authorize release');
  }
  await assert.rejects(createPosixProcessIdentity({ runsDir: f.runsDir, runId: 'bad-time', missionId: 'm1', executionDeadlineAt: 'invalid', readIdentity: async () => owner }), { code: 'AGENT_EXECUTION_DEADLINE_INVALID' });
});
test('Linux CPU group protocol: persistence precedes provider; normal result receipt', { skip: process.platform !== 'linux' }, async t => {
  const runsDir=await mkdtemp(path.resolve('.tmp-posix-native-'));t.after(()=>rm(runsDir,{recursive:true,force:true}));
  const identity=await createPosixProcessIdentity({runsDir,runId:'native1',missionId:'m1'});
  const marker=path.join(runsDir,'bound');let bound=false;
  const child=startPosixSupervisedProcess({identity,command:process.execPath,args:['-e',"const fs=require('fs');if(!fs.existsSync(process.argv[1]))process.exit(7);console.log(JSON.stringify({type:'result',subtype:'success'}));",marker],cwd:runsDir,environment:process.env,stdinText:'',
    onIdentity:async()=>{bound=true;await writeFile(marker,'bound');}});
  let output='';child.stdout.on('data',b=>output+=b);child.on('error',()=>{});
  await child.ready;const receipt=await child.settled;assert.equal(bound,true);assert.equal(receipt.exitCode,0);assert.equal(receipt.releaseProof.confirmed,true);assert.match(output,/success/);
});
test('Linux CPU group protocol: SIGTERM-resistant descendants receive SIGKILL', { skip: process.platform !== 'linux' }, async t => {
  const runsDir=await mkdtemp(path.resolve('.tmp-posix-native-'));t.after(()=>rm(runsDir,{recursive:true,force:true}));
  const identity=await createPosixProcessIdentity({runsDir,runId:'native2',missionId:'m1'});
  const child=startPosixSupervisedProcess({identity,command:process.execPath,args:['-e',"require('child_process').spawn(process.execPath,['-e',\"process.on('SIGTERM',()=>{});setInterval(()=>{},1000)\"],{stdio:'inherit'});process.on('SIGTERM',()=>{});console.log('started');setInterval(()=>{},1000);"],cwd:runsDir,environment:process.env,stdinText:'',onIdentity:async()=>{}});
  child.on('error',()=>{});await child.ready;await new Promise(resolve=>child.stdout.once('data',resolve));
  const receipt=await child.terminate();assert.equal(receipt.releaseProof.confirmed,true);assert.equal(receipt.releaseProof.cancelled,true);
});

test('Linux CPU deadline cancels without Runtime projection or observer calls', { skip: process.platform !== 'linux' }, async t => {
  const runsDir = await mkdtemp(path.resolve('.tmp-posix-deadline-'));
  t.after(() => rm(runsDir, { recursive: true, force: true }));
  const deadlineAt = new Date(Date.now() + 1500).toISOString();
  const identity = await createPosixProcessIdentity({ runsDir, runId: 'deadline_native', missionId: 'm1', executionDeadlineAt: deadlineAt });
  const child = startPosixSupervisedProcess({ identity, command: process.execPath, args: ['-e', "console.log('started');setInterval(()=>{},1000)"],
    cwd: runsDir, environment: process.env, stdinText: '', onIdentity: async () => {} });
  child.on('error', () => {});
  await child.ready;
  const receipt = await child.settled;
  assert.equal(receipt.releaseProof.confirmed, true);
  assert.equal(receipt.releaseProof.deadlineExceeded, true);
  assert.equal(receipt.deadlineCancellation.deadlineAt, deadlineAt);
  assert.ok(Date.parse(receipt.deadlineCancellation.triggeredAt) >= Date.parse(deadlineAt));
  assert.ok(Date.parse(receipt.deadlineCancellation.triggeredAt) - Date.parse(deadlineAt) < 1000, 'deadline trigger does not await product projection');
  assert.equal(receipt.releaseProof.ownerLost, false);
  console.log('[posix-deadline-evidence]', JSON.stringify({ executionDeadlineAt: deadlineAt,
    triggeredAt: receipt.deadlineCancellation.triggeredAt, completedAt: receipt.completedAt,
    triggerLatenessMs: Date.parse(receipt.deadlineCancellation.triggeredAt) - Date.parse(deadlineAt),
    releaseLatenessMs: Date.parse(receipt.completedAt) - Date.parse(deadlineAt),
    activeProcessCount: receipt.releaseProof.activeProcessCount, release: receipt.release }));
});
test('Linux CPU startup persistence crossing deadline never starts provider', { skip: process.platform !== 'linux' }, async t => {
  const runsDir = await mkdtemp(path.resolve('.tmp-posix-deadline-start-'));
  t.after(() => rm(runsDir, { recursive: true, force: true }));
  const deadlineAt = new Date(Date.now() + 700).toISOString();
  const identity = await createPosixProcessIdentity({ runsDir, runId: 'deadline_start', missionId: 'm1', executionDeadlineAt: deadlineAt });
  const marker = path.join(runsDir, 'provider-started');
  const child = startPosixSupervisedProcess({ identity, command: process.execPath, args: ['-e', "require('fs').writeFileSync(process.argv[1],'started')", marker],
    cwd: runsDir, environment: process.env, stdinText: '', onIdentity: async () => { await new Promise(resolve => setTimeout(resolve, 900)); } });
  child.on('error', () => {});
  await child.ready;
  const receipt = await child.settled;
  assert.equal(receipt.releaseProof.confirmed, true);
  assert.equal(receipt.releaseProof.deadlineExceeded, true);
  await assert.rejects(readFile(marker), { code: 'ENOENT' });
});

test('Linux CPU resume publication is invisible until complete and starts the provider once',
  { skip: process.platform !== 'linux', concurrency: false, timeout: 30000 }, async t => {
    const { mkdtemp, readFile, writeFile, open, rm } = fsPromises;
    const runsDir = await mkdtemp(path.resolve('.tmp-posix-resume-publication-'));
    const deadlineAt = new Date(Date.now() + 20000).toISOString();
    const initial = await createPosixProcessIdentity({ runsDir, runId: 'resume_publication',
      missionId: 'resume_publication_mission', executionDeadlineAt: deadlineAt });
    const identity = Object.freeze({ ...initial, owner: Object.freeze(initial.owner) });
    const originalIdentity = structuredClone(identity);
    const bindingPath = path.join(runsDir, 'persisted-identity.json');
    const markerPath = path.join(runsDir, 'provider-started.txt');
    let boundIdentity = null, child = null, intercepted = 0, output = '';
    let releaseWrite, reportHeld;
    const hold = new Promise(resolve => { releaseWrite = resolve; });
    const held = new Promise(resolve => { reportHeld = resolve; });
    const mockWrite = t.mock.method(fsPromises, 'writeFile', async (file, data, options) => {
      if (file !== identity.resumePath && file !== identity.resumePath + '.tmp')
        return writeFile(file, data, options);
      intercepted++;
      assert.equal(intercepted, 1, 'one resume publication per original run');
      assert.equal(options.flag, 'wx');
      assert.equal(options.mode, 0o600);
      assert.ok(boundIdentity, 'identity persistence must precede resume publication');
      assert.deepEqual(JSON.parse(await readFile(bindingPath, 'utf8')), boundIdentity);
      // Hold the real writer after exclusive creation, before the first byte.
      // This makes direct final-path publication fail without a timing race.
      const handle = await open(file, 'wx', 0o600);
      try {
        reportHeld(file);
        await hold;
        await handle.writeFile(data, options.encoding || 'utf8');
      } finally { await handle.close(); }
    });
    syncBuiltinESMExports();
    try {
      const provider = "const fs=require('fs');const binding=JSON.parse(fs.readFileSync(process.argv[1],'utf8'));"
        + "if(binding.token!==process.argv[3]||binding.executionDeadlineAt!==process.argv[4])process.exit(7);"
        + "fs.appendFileSync(process.argv[2],'started\\n');console.log(JSON.stringify({type:'result',subtype:'success'}));";
      child = startPosixSupervisedProcess({ identity, command: process.execPath,
        args: ['-e', provider, bindingPath, markerPath, identity.token, deadlineAt],
        cwd: runsDir, environment: process.env, stdinText: '',
        onIdentity: async bound => {
          assert.equal(bound.token, identity.token);
          assert.equal(bound.runId, identity.runId);
          assert.equal(bound.missionId, identity.missionId);
          assert.equal(bound.executionDeadlineAt, deadlineAt);
          await writeFile(bindingPath, JSON.stringify(bound), { flag: 'wx', mode: 0o600 });
          boundIdentity = structuredClone(bound);
        } });
      child.on('error', () => {});
      child.stdout.on('data', bytes => { output += bytes; });
      const heldPath = await Promise.race([held, child.ready.then(() => {
        throw new Error('Ready resolved without holding resume publication.');
      })]);
      assert.equal((await fsPromises.stat(heldPath)).size, 0);
      assert.equal((await fsPromises.stat(heldPath)).mode & 0o777, 0o600);
      await assert.rejects(readFile(identity.resumePath), { code: 'ENOENT' },
        'a partially written resume must never appear at the final path');
      await assert.rejects(readFile(markerPath), { code: 'ENOENT' });
      // Keep the barrier across several real worker polling intervals.
      await new Promise(resolve => setTimeout(resolve, 100));
      await assert.rejects(readFile(identity.resumePath), { code: 'ENOENT' });
      await assert.rejects(readFile(markerPath), { code: 'ENOENT' });
      assert.deepEqual(identity, originalIdentity);
      releaseWrite();
      const ready = await child.ready;
      const receipt = await child.settled;
      assert.equal(intercepted, 1);
      assert.deepEqual(JSON.parse(await readFile(identity.resumePath, 'utf8')), { token: identity.token });
      assert.equal(await readFile(markerPath, 'utf8'), 'started\n');
      assert.deepEqual(output.trim().split('\n').map(line => JSON.parse(line)),
        [{ type: 'result', subtype: 'success' }]);
      assert.equal(receipt.exitCode, 0);
      assert.equal(receipt.signal, null);
      assert.equal(receipt.token, identity.token);
      assert.deepEqual(ready.worker, boundIdentity.worker);
      assert.deepEqual(receipt.worker, boundIdentity.worker);
      assert.deepEqual(receipt.supervisor, boundIdentity.supervisor);
      assert.equal(receipt.release, 'confirmed');
      assert.equal(receipt.releaseProof.confirmed, true);
      assert.equal(receipt.releaseProof.activeProcessCount, 0);
      assert.equal(receipt.releaseProof.cancelled, false);
      assert.equal(receipt.releaseProof.ownerLost, false);
      assert.equal(receipt.releaseProof.deadlineExceeded, false);
      assert.equal(ready.executionDeadlineAt, deadlineAt);
      assert.equal(receipt.executionDeadlineAt, deadlineAt);
      assert.equal(receipt.deadlineCancellation, null);
      assert.deepEqual(identity, originalIdentity);
    } finally {
      // Even the expected old-code assertion failure releases the held writer
      // and waits for this original broker before restoring shared fs exports.
      releaseWrite();
      try {
        if (child) await Promise.allSettled([child.ready, child.settled]);
      } finally {
        mockWrite.mock.restore();
        syncBuiltinESMExports();
        await rm(runsDir, { recursive: true, force: true });
      }
    }
  });
