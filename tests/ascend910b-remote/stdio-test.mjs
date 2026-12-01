import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { EventEmitter, once } from 'node:events';
import { spawn } from 'node:child_process';
import { mkdir,mkdtemp,readFile,readdir,writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createFrameDecoder,encodeFrame,FRAMING } from '../../client-runtime/ascend910b-remote/framing.mjs';
import { createAscend910bStdioClient,serveStdio } from '../../client-runtime/ascend910b-remote/stdio.mjs';
import { createRpcJournal } from '../../client-runtime/ascend910b-remote/rpc-journal.mjs';
import { validateLockProof,validateOwner } from '../../client-runtime/ascend910b-remote/owner-state.mjs';
import { createDeploymentGuard } from '../../client-runtime/ascend910b-remote/deployment-boundary.mjs';
import { connectSharedStdio,probeSharedStdio,sharedConnectionArgs,DENY_NEW_CONNECTION,buildWorkerCommand } from '../../client-runtime/ascend910b-remote/putty-stdio.mjs';
import { PROTOCOL } from '../../client-runtime/ascend910b-remote/protocol.mjs';
import { deploymentFixture,guardFromFixture,sha } from './deployment-fixture.mjs';
const ids={workerId:'cpu-worker',controllerId:'cpu-runtime'};
const cache=path.join(path.dirname(fileURLToPath(import.meta.url)),'.cache');
const fresh=async()=>{await mkdir(cache,{recursive:true});return mkdtemp(path.join(cache,'stdio-'));};
const request=(method,args=[],callId='fixed-call')=>({protocol:PROTOCOL,...ids,callId,method,args});
const reply=(r,result)=>({protocol:PROTOCOL,...ids,callId:r.callId,method:r.method,ok:true,result});
const rejects=(promise,code)=>assert.rejects(promise,e=>e.code===code);
const pipes=()=>({readable:new PassThrough(),writable:new PassThrough(),stderr:new PassThrough(),channel:new EventEmitter()});
const connected=p=>createAscend910bStdioClient({...ids,...p,timeoutMs:500,close:()=>{}});
const readDefaults=async()=>({forwardingsPresent:false,loggingEnabled:false,rawTargetSessionPresent:false});
const connection={plinkPath:'C:\\Program Files\\PuTTY\\plink.exe',host:'bastion.aiops.baai.ac.cn',port:2224,jmsUser:'cpu-user',assetUser:'root',assetIp:'10.0.0.10'};

test('framing supports arbitrary chunk boundaries and UTF-8, refuses banners/size/truncation/invalid UTF-8',()=>{
 const values=[],decoder=createFrameDecoder({maxBytes:1024,onFrame:v=>values.push(v)});
 const frames=Buffer.concat([encodeFrame({x:'中文'},1024),encodeFrame({x:2},1024)]);
 for(const byte of frames)decoder.push(Buffer.from([byte]));
 decoder.end();assert.deepEqual(values,[{x:'中文'},{x:2}]);
 for(const input of [Buffer.from('JumpServer banner'),Buffer.from([0,0,0,0]),Buffer.from([0,0,8,0]),Buffer.from([0,0,0,2,255,255])]){
  assert.throws(()=>createFrameDecoder({maxBytes:1024,onFrame:()=>{}}).push(input));
 }
 const short=createFrameDecoder({onFrame:()=>{}});short.push(Buffer.from([0,0]));assert.throws(()=>short.end(),e=>e.code==='ASCEND_STDIO_TRUNCATED');
});

test('stdio server/client use binary frames and the same ports; stdout contains protocol only',async()=>{
 const root=await fresh(),p=pipes(),journal=createRpcJournal({root:path.join(root,'rpc'),...ids});
 const server=serveStdio({worker:{dispatch:async r=>reply(r,{ready:false,simulation:true})},journal,input:p.writable,output:p.readable,errorOutput:p.stderr});
 const client=connected(p);
 assert.equal((await client.describe()).ready,false);
 assert.equal((await client.serviceClient.get('task')).simulation,true);
 p.writable.end();await server;
 assert.equal(await readdir(root).then(x=>x.length),0,'read-only queries create no journal');
});

test('zero process exit, truncated replies and foreign identities never resolve a sent effect',async()=>{
 for(const kind of ['exit','partial','foreign']){
  const p=pipes(),client=connected(p);
  const failure=assert.rejects(client.serviceClient.submit({requestId:'r',missionId:'m'}),e=>e.effectUnknown===true);
  if(kind==='exit')p.channel.emit('close',0,null);
  if(kind==='partial'){p.readable.write(Buffer.from([0,0,0,10,123]));p.readable.end();}
  if(kind==='foreign')p.readable.write(encodeFrame({protocol:PROTOCOL,...ids,callId:'foreign',method:'submit',ok:true,result:{status:'completed'}}));
  await failure;
 }
});

test('timeouts/abort keep outcomes unknown and never replay; only one outstanding RPC is admitted',async()=>{
 const p=pipes();let sends=0;p.writable.on('data',()=>sends++);
 const client=connected(p);
 const failure=assert.rejects(client.serviceClient.submit({requestId:'r',missionId:'m'},{timeoutMs:20}),e=>e.code==='ASCEND_REMOTE_TIMEOUT'&&e.effectUnknown);
 await rejects(client.describe(),'ASCEND_STDIO_BUSY');await failure;
 await rejects(client.describe(),'ASCEND_REMOTE_TIMEOUT');assert.equal(sends,1);
 const q=pipes(),other=connected(q),abort=new AbortController();
 const aborted=assert.rejects(other.serviceClient.cancel('t',{signal:abort.signal}),e=>e.code==='ASCEND_REMOTE_ABORTED'&&e.effectUnknown);
 abort.abort();await aborted;
});

test('stderr floods, incomplete request deadlines and pipelining fail boundedly before effects',async()=>{
 const p=pipes(),client=connected(p),result=rejects(client.describe(),'ASCEND_STDIO_STDERR_LIMIT');
 p.stderr.write(Buffer.alloc(65537));await result;
 for(const kind of ['partial','pipeline']){
  const q=pipes();let calls=0;
  const server=serveStdio({worker:{dispatch:async()=>{calls++;}},journal:{dispatch:async(r,run)=>run()},input:q.writable,output:q.readable,errorOutput:q.stderr,frameTimeoutMs:15});
  const failed=assert.rejects(server);
  q.writable.write(kind==='partial'?Buffer.from([0,0]):Buffer.concat([encodeFrame(request('describe')),encodeFrame(request('describe',[],'second'))]));
  await failed;assert.equal(calls,0);
 }
});

test('durable journal replays settled exact call, rejects conflicts and blocks unsettled effects across fresh instances',async()=>{
 const root=await fresh(),opts={root:path.join(root,'rpc'),...ids};let effects=0;
 const r=request('submit',[{requestId:'r',missionId:'m'}]);
 const first=await createRpcJournal(opts).dispatch(r,async()=>{effects++;return reply(r,{taskId:'original'});});
 assert.deepEqual(await createRpcJournal(opts).dispatch(r,async()=>{effects++;}),first);assert.equal(effects,1);
 await rejects(createRpcJournal(opts).dispatch({...r,args:[{requestId:'r',missionId:'different'}]},async()=>{}),'ASCEND_RPC_REPLAY_CONFLICT');
 const intent=path.join(opts.root,'fixed-call.reply.json');
 const saved=JSON.parse(await readFile(intent,'utf8')); // Simulate only missing settlement in a distinct durable intent.
 await writeFile(path.join(opts.root,'unsettled.intent.json'),JSON.stringify({workerId:ids.workerId,controllerId:ids.controllerId,requestDigest:sha(JSON.stringify({}))}));
 const missing=request('submit',[{requestId:'r2',missionId:'m'}],'pending');
 // The execute promise never settles, just as a process can stop after fsync(intent).
 let notify;const entered=new Promise(resolve=>notify=resolve);
 createRpcJournal(opts).dispatch(missing,()=>{notify();return new Promise(()=>{});});
 await entered;
 const unknown=await createRpcJournal(opts).dispatch(missing,async()=>{effects++;});
 assert.equal(unknown.error.code,'ASCEND_RPC_OUTCOME_UNKNOWN');assert.equal(effects,1);assert.ok(saved.response);
 await rejects(createRpcJournal(opts).dispatch(request('submit',[{}],'no-id'),async()=>{}),'ASCEND_REMOTE_REQUEST_ID_REQUIRED');
});

test('fresh Node processes reconcile original backend task after zero-exit lost submit; no repeated submission or new deadline',async()=>{
 const root=await fresh();
 const start=mode=>{
  const child=spawn(process.execPath,[fileURLToPath(new URL('./stdio-cpu-child.mjs',import.meta.url)),root,mode],{stdio:['pipe','pipe','pipe'],windowsHide:true});
  let errors='';child.stderr.on('data',b=>errors+=b);
  const closed=once(child,'close');
  return {client:createAscend910bStdioClient({...ids,readable:child.stdout,writable:child.stdin,stderr:child.stderr,channel:child,timeoutMs:5000,close:()=>child.stdin.destroy()}),child,closed,errors:()=>errors};
 };
 const payload={requestId:'durable-request',missionId:'durable-mission',operator:'cpu-fixture',candidate:{digest:sha('candidate')},
  matrix:{environments:['Ascend910B']},packageDigest:sha('package'),admissionId:'cpu-admission',limits:{timeoutSeconds:60}};
 const first=start('drop-submit');
 await assert.rejects(first.client.serviceClient.submit(payload),e=>e.effectUnknown===true);
 assert.deepEqual(await first.closed,[0,null],first.errors());
 const taskDirs=await readdir(path.join(root,'tasks'));assert.equal(taskDirs.length,1);
 const file=path.join(root,'tasks',taskDirs[0],'task.json'),before=await readFile(file,'utf8');
 const second=start('resume');
 const task=await second.client.serviceClient.findByRequestId(payload.requestId,payload.missionId,payload);
 assert.equal(task.taskId,taskDirs[0]);assert.equal(await readFile(file,'utf8'),before);
 const found=await second.client.serviceClient.get(task.taskId);assert.equal(found.deadlineAt,task.deadlineAt);
 const cancelled=await second.client.serviceClient.cancel(task.taskId,{reason:'CPU pre-start cancel'});
 assert.equal(cancelled.status,'cancelled');assert.equal(cancelled.resourceRelease.confirmed,true);
 assert.equal(cancelled.result,null);
 second.child.stdin.end();assert.deepEqual(await second.closed,[0,null],second.errors());
 const intents=(await readdir(path.join(root,'rpc'))).filter(n=>n.endsWith('.intent.json'));
 assert.equal(intents.length,2,'one original submit plus cancel, no repeated submission');
 const original=JSON.parse(await readFile(path.join(root,'rpc',intents.find(n=>n!=='')),'utf8'));
 assert.ok(original.requestDigest);assert.equal((await readdir(path.join(root,'tasks'))).length,1);
});

test('resuming requires matching persisted deployment owner; process lock proof rejects other inode/PID/mode',async()=>{
 const f=deploymentFixture(),configBytes=JSON.stringify(f.config),configDigest=sha(configBytes);
 const owner={schema:'operator-studio.ascend-worker-owner/v2',protocol:PROTOCOL,configDigest,...ids,containerId:f.config.container.id,image:f.config.container.image,projectRoot:f.config.projectRoot,createdAt:new Date().toISOString()};
 validateOwner(owner,f.config,configDigest);
 f.observation.paths[f.paths.tasks].empty=false;
 const inspectionBytes=JSON.stringify(f.inspection);
 await createDeploymentGuard({configBytes,configDigest,inspectionBytes,inspectionDigest:sha(inspectionBytes),resumeOwner:JSON.parse(JSON.stringify(owner)),observe:async()=>f.observation,now:()=>f.nowMs});
 assert.throws(()=>validateOwner({...owner,controllerId:'other'},f.config,configDigest));
 const proof={fdinfo:'lock: 1: FLOCK ADVISORY WRITE 359 00:13:11691 0 EOF\n',fdPath:'/root/stdio.lock',lockPath:'/root/stdio.lock',inode:11691,fdInode:11691,pid:359};
 validateLockProof(proof);
 for(const patch of [{pid:360},{fdInode:4},{fdPath:'/other'},{fdinfo:proof.fdinfo.replace('WRITE','READ')}])assert.throws(()=>validateLockProof({...proof,...patch}));
});

const mockSpawn=(handler,calls)=> (exe,args,options)=>{
 calls.push({exe,args,options});
 const child=new EventEmitter();Object.assign(child,{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill:()=>{}});
 const chunks=[];child.stdin.on('data',b=>chunks.push(b));
 child.stdin.on('finish',()=>queueMicrotask(()=>handler(child,args,Buffer.concat(chunks))));
 return child;
};
test('missing upstream blocks launch; all downstream commands carry fixed deny-new-connection proxy and no PTY',async()=>{
 const f=deploymentFixture();f.config.transport={kind:'ssh-exec-stdio',state:'confirmed'};
 const calls=[],spawnImpl=mockSpawn((c)=>c.emit('close',1,null),calls);
 await rejects(connectSharedStdio({connection,deployment:f.config,nodeExecutable:'/observed/node',configDigest:sha('c'),inspectionDigest:sha('i'),spawnImpl,readDefaults}),'ASCEND_SSH_SHARED_CONNECTION_MISSING');
 assert.equal(calls.length,1);assert.ok(calls[0].args.includes('-shareexists'));
 const args=sharedConnectionArgs(connection);assert.equal(args[args.indexOf('-P')+1],'0');assert.equal(args[args.indexOf('-loghost')+1],connection.host+':'+connection.port);assert.equal(calls[0].args.at(-1),'127.0.0.1');assert.equal(args[args.indexOf('-proxycmd')+1],DENY_NEW_CONNECTION);assert.ok(args.includes('-T'));assert.ok(!args.includes('-t'));
 const command=buildWorkerCommand({deployment:f.config,nodeExecutable:'/observed/node',configDigest:sha('c'),inspectionDigest:sha('i')});
 assert.ok(command.includes(f.config.container.id));assert.ok(command.includes("'--stdio'"));assert.ok(!command.includes("'--privileged'"));
 assert.throws(()=>buildWorkerCommand({deployment:f.config,nodeExecutable:'/bin/node;bad',configDigest:sha('c'),inspectionDigest:sha('i')}));
});
test('two-channel harmless probe checks binary stdin, separate stderr and exit 23, never hardware readiness',async()=>{
 const f=deploymentFixture(),calls=[];
 const spawnImpl=mockSpawn((c,args,input)=>{
  if(args.includes('-shareexists'))return c.emit('close',0,null);
  c.stdout.write(input);c.stderr.write('ACAGEMM_STDERR_PROBE\n');c.emit('close',23,null);
 },calls);
 const result=await probeSharedStdio({connection,deployment:f.config,pythonExecutable:'/observed/python',spawnImpl,readDefaults});
 assert.equal(calls.length,4);assert.equal(result.transport.framing,FRAMING);
 assert.equal(result.transport.twoChannels,true);assert.equal(result.receipt.ready,false);assert.equal(result.receipt.liveHardware,false);
 for(const call of calls){assert.equal(call.options.shell,false);assert.equal(call.options.windowsHide,true);assert.ok(call.args.includes(DENY_NEW_CONNECTION));}
});

test('operation timeout leaves durable unknown intent and does not fabricate a terminal task',async()=>{
 const root=await fresh(),p=pipes(),journal=createRpcJournal({root:path.join(root,'rpc'),...ids});
 const server=serveStdio({worker:{dispatch:()=>new Promise(()=>{})},journal,input:p.writable,output:p.readable,errorOutput:p.stderr,operationTimeoutMs:20});
 const failed=rejects(server,'ASCEND_REMOTE_TIMEOUT');
 p.writable.write(encodeFrame(request('submit',[{requestId:'original',missionId:'m'}])));
 await failed;
 const files=await readdir(path.join(root,'rpc'));
 assert.equal(files.filter(v=>v.endsWith('.intent.json')).length,1);
 assert.equal(files.filter(v=>v.endsWith('.reply.json')).length,0);
});

test('upstream disappearing after precheck only fails the channel; no third authentication process or retry',async()=>{
 const f=deploymentFixture();f.config.transport={kind:'ssh-exec-stdio',state:'confirmed'};
 const calls=[];
 const spawnImpl=(exe,args,options)=>{
  calls.push({exe,args,options});
  const c=new EventEmitter();Object.assign(c,{stdin:new PassThrough(),stdout:new PassThrough(),stderr:new PassThrough(),kill:()=>{}});
  if(args.includes('-shareexists'))c.stdin.on('finish',()=>queueMicrotask(()=>c.emit('close',0,null)));
  else c.stdin.once('data',()=>queueMicrotask(()=>c.emit('close',0,null)));
  return c;
 };
 const client=await connectSharedStdio({connection,deployment:f.config,nodeExecutable:'/observed/node',configDigest:sha('c'),inspectionDigest:sha('i'),spawnImpl,readDefaults});
 await assert.rejects(client.serviceClient.submit({requestId:'original',missionId:'m'}),e=>e.code==='ASCEND_STDIO_CLOSED'&&e.effectUnknown);
 assert.equal(calls.length,2);
 for(const c of calls){assert.equal(c.args[c.args.indexOf('-P')+1],'0');assert.equal(c.args[c.args.indexOf('-proxycmd')+1],DENY_NEW_CONNECTION);}
 assert.equal(calls[1].args.at(-2),'127.0.0.1');
});

test('unsafe or unverified saved defaults block before any Plink process; settings are not repaired',async()=>{
 const f=deploymentFixture();f.config.transport={kind:'ssh-exec-stdio',state:'confirmed'};
 for(const flags of [{}, {forwardingsPresent:true,loggingEnabled:false,rawTargetSessionPresent:false}]){
  let launches=0;
  await rejects(connectSharedStdio({connection,deployment:f.config,nodeExecutable:'/observed/node',configDigest:sha('c'),inspectionDigest:sha('i'),
   readDefaults:async()=>flags,spawnImpl:()=>{launches++;throw Error('Must not launch');}}),'ASCEND_PUTTY_DEFAULTS_UNSAFE');
  assert.equal(launches,0);
 }
});
