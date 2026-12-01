// Test-only transport over the public local execution adapter. No POSIX signals
// or release inference are implemented here; the original supervisor owns them.
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {spawn} from 'node:child_process';
import {createHash} from 'node:crypto';
import {readFile,writeFile,access} from 'node:fs/promises';
import {quoteCommandArgument} from '../client-runtime/platform-runtime.mjs';

export function assertPOSIXFixtureRelease(ready,receipt){
  const claim=ready.claim,exit=receipt.exit;
  if(ready.runId!==undefined){assert.equal(receipt.runId,ready.runId);assert.equal(receipt.missionId,ready.missionId);}
  assert.ok(['linux','darwin','freebsd','openbsd','aix','sunos'].includes(claim.platform));
  assert.ok(Number.isInteger(claim.pid)&&claim.pid>0);
  assert.ok(Number.isInteger(claim.supervisorPid)&&claim.supervisorPid>0);
  assert.equal(claim.processGroupId,claim.pid);assert.equal(claim.sessionId,claim.pid);
  assert.equal(claim.processGroupSignal,'negative-pid');assert.ok(claim.ownerId);
  assert.ok(Number.isFinite(Date.parse(claim.spawnedAt)));
  assert.equal(exit.ownerId,claim.ownerId);assert.equal(exit.pid,claim.pid);
  assert.equal(exit.supervisorPid,claim.supervisorPid);assert.equal(exit.platform,claim.platform);
  assert.equal(exit.processGroupId,claim.processGroupId);assert.equal(exit.sessionId,claim.sessionId);
  assert.equal(exit.closed,true);assert.equal(exit.resourceRelease?.confirmed,true);
  assert.equal(exit.resourceRelease.status,'confirmed');assert.ok(exit.completedAt);
  return exit;
}

export function spawnPOSIXReferenceFixture({identity,directory,stdoutPath,cwd}){
  const worker=fileURLToPath(new URL('./reference-runtime-cpu-worker.mjs',import.meta.url));
  const cancelMarker=path.join(directory,'cancel.marker');
  const input={...identity,directory,stdoutPath,cancelMarker};
  const environment={...process.env,NODE_OPTIONS:'',OPERATOR_HARDWARE_DISABLED:'1',
    OPERATOR_TEST_BACKEND:'local-c500',OPERATOR_LOCAL_CPU:'1',OPERATOR_LOCAL_C500_MOCK:'0',
    OPERATOR_LOCAL_C500_SIMULATION:'0',OPERATOR_LOCAL_C500_MOCK_SCENARIO:'',
    OPERATOR_RUNTIME_DIR:directory,OPERATOR_LOCAL_C500_DIR:path.join(directory,'tasks'),
    OPERATOR_LOCAL_C500_COMMAND:[process.execPath,worker,JSON.stringify(identity)].map(value=>quoteCommandArgument(value)).join(' ')};
  const child=spawn(process.execPath,[fileURLToPath(import.meta.url),JSON.stringify(input)],{
    cwd,env:environment,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let buffer='',errors='',ready,receipt,resolveStarted,rejectStarted,resolveResult,rejectResult;
  const started=new Promise((resolve,reject)=>{resolveStarted=resolve;rejectStarted=reject;});
  const result=new Promise((resolve,reject)=>{resolveResult=resolve;rejectResult=reject;});
  // A startup rejection is observed by the caller, and result remains observed
  // even when startup fails before it can be returned to the Runtime port.
  result.catch(()=>{});
  child.stdout.on('data',chunk=>{
    buffer+=String(chunk);
    for(;;){const index=buffer.indexOf('\n');if(index<0)break;
      const line=buffer.slice(0,index);buffer=buffer.slice(index+1);
      try{const message=JSON.parse(line);
        if(message.kind==='ready'){assert.equal(message.runId,identity.runId);assert.equal(message.missionId,identity.missionId);ready=message;resolveStarted(ready);}
        else if(message.kind==='receipt'){assert.ok(ready);assertPOSIXFixtureRelease(ready,message);receipt=message;}
        else throw Error('Unexpected CPU fixture transport message.');
      }catch(error){rejectStarted(error);rejectResult(error);}
    }
  });
  child.stderr.on('data',chunk=>{errors=(errors+String(chunk)).slice(-8192);});
  child.once('error',error=>{rejectStarted(error);rejectResult(error);});
  child.once('close',code=>{
    if(code!==0||!ready||!receipt){const error=Error(`CPU fixture adapter exited without a bound release receipt: code=${code}; ${errors}`);rejectStarted(error);rejectResult(error);}
    else resolveResult(receipt);
  });
  return {started,result,cancel:()=>writeFile(cancelMarker,'cancel owned CPU fixture\n',{flag:'wx'})};
}

async function runOwnedPOSIXFixture(input){
  assert.notEqual(process.platform,'win32');assert.equal(process.env.OPERATOR_HARDWARE_DISABLED,'1');
  assert.equal(input.kind,'cpu-reference-fixture');
  const {createLocalC500ServiceClient}=await import('../client-runtime/local-c500-service-client.mjs');
  const client=createLocalC500ServiceClient();
  const candidateDigest='sha256:'+createHash('sha256').update(JSON.stringify({runId:input.runId,missionId:input.missionId})).digest('hex');
  const submitted=await client.submit({requestId:input.runId,missionId:input.missionId,
    operator:'cpu_reference_plan_fixture',candidate:{digest:candidateDigest},matrix:{environments:['CPU']},
    hardware:['CPU'],limits:{timeoutSeconds:30},runPy:'# No benchmark requested; this task owns only the Node plan worker.\n'});
  let task=await client.advance(submitted.taskId),announced=false,cancelled=false;
  const taskDirectory=path.join(process.env.OPERATOR_LOCAL_C500_DIR,submitted.taskId);
  for(;;){
    task=await client.advance(submitted.taskId);
    if(!announced&&Number.isInteger(task.executionClaim?.pid)&&Number.isInteger(task.executionClaim?.supervisorPid)){
      announced=true;process.stdout.write(JSON.stringify({kind:'ready',runId:input.runId,missionId:input.missionId,taskId:submitted.taskId,claim:task.executionClaim})+'\n');
    }
    if(!cancelled){try{await access(input.cancelMarker);cancelled=true;task=await client.cancel(submitted.taskId);}catch(error){if(error.code!=='ENOENT')throw error;}}
    if(['completed','cancelled','failed'].includes(task.status)&&task.resourceRelease?.confirmed){
      assert.ok(announced,'A never-started task cannot prove an executed worker was released.');
      const exit=JSON.parse(await readFile(path.join(taskDirectory,'execution-exit.json'),'utf8'));
      const ready={claim:task.executionClaim},receipt={kind:'receipt',runId:input.runId,missionId:input.missionId,
        taskId:submitted.taskId,exit,taskStatus:task.status,taskError:task.error};
      assertPOSIXFixtureRelease(ready,receipt);
      // The local adapter retains failed/missing benchmark result status. Only
      // its real execution-exit receipt is used; no graded result is fabricated.
      // The local supervisor stores task logs as JSON strings. The reference
      // fixture consumes raw worker stdout, as the Windows Job path does.
      const stdout=JSON.parse(await readFile(path.join(taskDirectory,'runner.stdout.log'),'utf8'));
      assert.equal(typeof stdout,'string','The supervisor stdout artifact must contain a JSON string.');
      await writeFile(input.stdoutPath,stdout,{flag:'wx'});
      process.stdout.write(JSON.stringify(receipt)+'\n');return;
    }
    if(task.status==='quarantined')throw Error('CPU fixture process-group release remains unconfirmed.');
    await new Promise(resolve=>setTimeout(resolve,20));
  }
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))
  await runOwnedPOSIXFixture(JSON.parse(process.argv[2]));
