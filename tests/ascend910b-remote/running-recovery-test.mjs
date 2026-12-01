import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir,mkdtemp,readFile,readdir,writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAscend910bStdioClient } from '../../client-runtime/ascend910b-remote/stdio.mjs';
import { sha } from './deployment-fixture.mjs';
const here=path.dirname(fileURLToPath(import.meta.url)),pause=ms=>new Promise(r=>setTimeout(r,ms));
const alive=pid=>{try{process.kill(pid,0);return true;}catch(e){return e.code==='EPERM';}};
test('running CPU tree survives lost advance/reconnection; cancellation proves original owner release without relaunch', {timeout:60000}, async()=>{
 await mkdir(path.join(here,'.cache'),{recursive:true});
 const root=await mkdtemp(path.join(here,'.cache','running-'));
 const sessions=[];
 const start=mode=>{
  const child=spawn(process.execPath,[path.join(here,'running-cpu-child.mjs'),root,mode],{stdio:['pipe','pipe','pipe'],windowsHide:true});
  let stderr='';child.stderr.on('data',b=>stderr+=b);
  const closed=once(child,'close');
  const value={child,closed,errors:()=>stderr,client:createAscend910bStdioClient({workerId:'cpu-worker',controllerId:'cpu-runtime',
   readable:child.stdout,writable:child.stdin,stderr:child.stderr,channel:child,timeoutMs:25000,close:()=>child.stdin.destroy()})};
  sessions.push(value);return value;
 };
 const payload={requestId:'running-request',missionId:'running-mission',operator:'cpu-fixture',
  candidate:{digest:sha('candidate')},matrix:{environments:['CPU']},hardware:['CPU'],limits:{timeoutSeconds:45},
  packageDigest:sha('package'),admissionId:'cpu-only',runPy:'def run(inputs): return inputs\n'};
 let task, second, terminal;
 try {
  const first=start('drop-running');
  task=await first.client.serviceClient.submit(payload);
  await assert.rejects(first.client.serviceClient.advance(task.taskId),e=>e.effectUnknown===true);
  assert.deepEqual(await first.closed,[0,null],first.errors());
  const taskDir=path.join(root,'tasks',task.taskId),file=path.join(taskDir,'task.json');
  const before=await readFile(file,'utf8'), persisted=JSON.parse(before);
  const pids=JSON.parse(await readFile(path.join(taskDir,'owned-pids.json'),'utf8'));
  assert.ok(pids.every(alive),'the CPU tree must remain alive after controller exit');
  assert.equal(persisted.resourceRelease.confirmed,false);
  second=start('resume');
  const found=await second.client.serviceClient.findByRequestId(payload.requestId,payload.missionId,payload);
  assert.equal(found.taskId,task.taskId);
  assert.equal(found.deadlineAt,persisted.deadlineAt);
  const observed=await second.client.serviceClient.get(task.taskId);
  assert.equal(observed.resourceRelease.confirmed,false);
  assert.equal(await readFile(file,'utf8'),before,'query must not rewrite task or extend deadline');
  terminal=await second.client.serviceClient.cancel(task.taskId,{reason:'CPU running recovery verification'});
  assert.equal(terminal.status,'cancelled',JSON.stringify(terminal));
  assert.equal(terminal.resourceRelease.confirmed,true);
  assert.equal(terminal.result,null);
  assert.equal(terminal.deadlineAt,persisted.deadlineAt);
  const exit=JSON.parse(await readFile(path.join(taskDir,'execution-exit.json'),'utf8'));
  const claim=JSON.parse(await readFile(path.join(taskDir,'execution-claim.json'),'utf8'));
  assert.equal(exit.ownerId,claim.ownerId);
  assert.equal(exit.resourceRelease.confirmed,true);
  assert.equal(terminal.executionClaim.ownerId,claim.ownerId);
  for(let i=0;i<30 && pids.some(alive);i++)await pause(40);
  assert.ok(pids.every(p=>!alive(p)),'original leader and child must be released');
  assert.equal((await readFile(path.join(taskDir,'launches.log'),'utf8')).trim().split(/\r?\n/).length,1);
  assert.equal((await readdir(path.join(root,'tasks'))).length,1);
  await writeFile(path.join(root,'evidence.json'),JSON.stringify({scope:'CPU transport + original durable supervisor',platform:process.platform,
   simulation:true,liveHardware:false,publishable:false,linuxFlockVerified:false,npuVerified:false,kokoVerified:false,
   taskId:task.taskId,deadlineAt:terminal.deadlineAt,pids,claim,exit,terminal},null,2));
 } finally {
  if(task && !terminal?.resourceRelease?.confirmed){
   second ||= start('resume');
   try { await second.client.serviceClient.cancel(task.taskId,{reason:'CPU fixture cleanup'}); } catch {}
  }
  for(const session of sessions){if(session.child.exitCode===null)session.child.stdin.end();await Promise.race([session.closed,pause(3000)]);}
 }
});
