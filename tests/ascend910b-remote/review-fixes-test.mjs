import test from 'node:test';
import assert from 'node:assert/strict';
import { PassThrough } from 'node:stream';
import { serveStdio } from '../../client-runtime/ascend910b-remote/stdio.mjs';
import { encodeFrame } from '../../client-runtime/ascend910b-remote/framing.mjs';
import { PROTOCOL,ASCEND } from '../../client-runtime/ascend910b-remote/protocol.mjs';
import { approvedInstanceDigest } from '../../client-runtime/ascend910b-remote/approved-instance.mjs';
import { createConfiguredAscendRemoteRuntime,REMOTE_RUNTIME_CONFIG } from '../../client-runtime/ascend910b-remote/production-runtime.mjs';
import { deploymentFixture,guardFromFixture,sha } from './deployment-fixture.mjs';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const request={protocol:PROTOCOL,workerId:'cpu-worker',controllerId:'cpu-runtime',callId:'slow',method:'describe',args:[]};
test('continuous chunks cannot extend total frame deadline; idle timeout remains independent',async()=>{
 for(const kind of ['slow-total','idle']){
  const input=new PassThrough(),output=new PassThrough(),errorOutput=new PassThrough();let effects=0;
  const server=serveStdio({input,output,errorOutput,worker:{dispatch:async()=>{effects++;return {};}},journal:{dispatch:async(r,f)=>f()},
   frameTimeoutMs:kind==='idle'?200:40,frameIdleTimeoutMs:kind==='idle'?15:80});
  const failed=assert.rejects(server,e=>e.code===(kind==='idle'?'ASCEND_STDIO_FRAME_TIMEOUT':'ASCEND_STDIO_FRAME_DEADLINE'));
  const frame=encodeFrame(request);input.write(frame.subarray(0,1));
  if(kind==='slow-total')for(let i=1;i<20 && !input.destroyed;i++){await pause(7);if(!input.destroyed)input.write(frame.subarray(i,i+1));}
  await failed;assert.equal(effects,0);
 }
});
test('completed frame resets both timers for the next sequential request',async()=>{
 const input=new PassThrough(),output=new PassThrough(),errorOutput=new PassThrough();let effects=0;
 output.resume();
 const server=serveStdio({input,output,errorOutput,worker:{dispatch:async r=>{effects++;return {...r,ok:true,result:null};}},
  journal:{dispatch:async(r,f)=>f()},frameTimeoutMs:30,frameIdleTimeoutMs:20});
 for(let i=0;i<2;i++){
  const frame=encodeFrame({...request,callId:'sequential-'+i});input.write(frame.subarray(0,2));
  await pause(5);input.write(frame.subarray(2));await pause(40);
 }
 input.end();await server;assert.equal(effects,2);
});
const instanceFixture=()=>{
 const f=deploymentFixture();
 Object.assign(f.inspection.inspect.HostConfig,{Privileged:true,ReadonlyRootfs:false});
 f.observation.status.CapEff='0000000000000001';
 f.observation.mountinfo=f.observation.mountinfo.replace('/ / ro,relatime','/ / rw,relatime');
 f.inspection.nativeMountinfoDigest=sha(f.observation.mountinfo);
 f.config.policy={kind:'approved-existing-instance',candidateExecution:'blocked',snapshotDigest:approvedInstanceDigest(f)};
 return f;
};
test('approved instance permits exact trusted qualification/recovery but never candidate execution',async()=>{
 const f=instanceFixture(),guard=await guardFromFixture(f);
 const observed=await guard.assert({execution:true,purpose:'qualification'});
 assert.equal(observed.isolation.enforced,false);assert.equal(observed.isolation.candidateExecutionAllowed,false);
 assert.ok(observed.isolation.risks.includes('privileged-container'));
 assert.ok(observed.isolation.risks.includes('writable-container-rootfs'));
 assert.ok(observed.isolation.risks.includes('nonzero-process-capabilities'));
 await assert.rejects(guard.assert({execution:true}),e=>e.code==='ASCEND_CANDIDATE_WRITE_BOUNDARY_UNENFORCED');
 f.nowMs+=700000;await guard.assert({allowExpired:true});
 await assert.rejects(guard.assert({execution:true,purpose:'qualification'}),e=>e.code==='ASCEND_DEPLOYMENT_INSPECTION_EXPIRED');
});
test('approved instance rejects image, mount, capability, namespace and physical path drift',async()=>{
 for(const mutate of [
  f=>f.inspection.inspect.Image='sha256:'+'c'.repeat(64),
  f=>f.inspection.inspect.Mounts[0].Source='/foreign',
  f=>f.observation.status.CapEff='0000000000000002',
  f=>f.observation.mountinfo+='\n20 1 0:9 / /escape rw - tmpfs tmpfs rw',
  f=>f.observation.namespaces.mnt='mnt:[999]',
  f=>f.observation.paths[f.paths.tasks].statDevice='999',
  f=>f.config.policy.candidateExecution='allowed',
 ]) { const f=instanceFixture();mutate(f);await assert.rejects(guardFromFixture(f)); }
});
export const runtimeFixture=()=>{
 const f=deploymentFixture();f.config.transport={kind:'ssh-exec-stdio',state:'confirmed'};
 const config={schema:REMOTE_RUNTIME_CONFIG,connection:{plinkPath:'C:\\Program Files\\PuTTY\\plink.exe',host:'bastion.aiops.baai.ac.cn',
  port:2224,jmsUser:'cpu-user',assetUser:'root',assetIp:'10.0.0.10'},deployment:f.config,nodeExecutable:'/observed/node',
  configDigest:sha('config'),inspectionDigest:sha('inspection')};
 const bytes=Buffer.from(JSON.stringify(config));
 return {config,bytes,environment:{OPERATOR_TEST_BACKEND:ASCEND.id,OPERATOR_ASCEND_REMOTE_CONFIG:'cpu-config.json',OPERATOR_ASCEND_REMOTE_CONFIG_SHA256:sha(bytes)}};
};
test('remote opt-in never connects on construction/status; default remains local and conflicting switches fail',async()=>{
 let connects=0;
 assert.equal(await createConfiguredAscendRemoteRuntime({environment:{},connect:()=>{connects++;}}),null);
 const f=runtimeFixture(),runtime=await createConfiguredAscendRemoteRuntime({...f,readConfig:async()=>f.bytes,connect:()=>{connects++;}});
 assert.equal(runtime.descriptor.remote,true);assert.equal(runtime.readiness().ready,false);
 JSON.stringify(runtime.descriptor);assert.equal(connects,0);runtime.close();
 for(const patch of [{OPERATOR_TEST_BACKEND:'local-metax-c500'},{OPERATOR_LOCAL_CPU:'1'},{OPERATOR_LOCAL_C500_MOCK:'1'},{OPERATOR_ASCEND_REMOTE_CONFIG_SHA256:sha('different')}]){
  await assert.rejects(createConfiguredAscendRemoteRuntime({environment:{...f.environment,...patch},readConfig:async()=>f.bytes}));
 }
});
test('formal port composition retains errors, uses explicit reconnect only, and routes worker qualification',async()=>{
 const f=runtimeFixture(),calls=[];let connects=0,clock=1000,broken=true;
 const environment={id:ASCEND.packagePort.environmentId,target:ASCEND.target,policy:{allowSharedHostAccelerator:true,publishable:false}};
 const fake=()=>({describe:async()=>({workerId:'cpu-worker',controllerId:'cpu-runtime',packageAdapter:ASCEND.adapter,isolation:{enforced:true,candidateExecutionAllowed:true}}),
  close:()=>calls.push('close'),environmentResolver:{resolve:async()=>{calls.push('qualify');return environment;}},
  packages:{assemble:async v=>{calls.push('assemble');return v;},readBlob:async()=>Buffer.from('abc')},
  serviceClient:{get:async id=>{calls.push('get:'+id);if(broken){broken=false;throw Object.assign(Error('channel lost'),{code:'ASCEND_STDIO_CLOSED'});}return {taskId:id,status:'running'};},
   findByRequestId:async(...args)=>{calls.push('find');return {taskId:'original',requestId:args[0]};},cancel:async(id,opts)=>({taskId:id,reason:opts.reason,resourceRelease:{confirmed:false}})}});
 const runtime=await createConfiguredAscendRemoteRuntime({...f,readConfig:async()=>f.bytes,now:()=>clock,connect:async()=>{connects++;return fake();}});
 const check=await runtime.preflight();assert.equal(check.ready,true);assert.equal(check.deviceProbed,true);assert.equal(check.publishable,false);
 assert.equal(connects,1);
 assert.deepEqual(await runtime.packages.assemble({bound:'candidate'}),{bound:'candidate'});
 assert.equal((await runtime.packages.readBlob(sha('abc'))).toString(),'abc');
 await assert.rejects(runtime.serviceClient.get('original'),e=>e.code==='ASCEND_STDIO_CLOSED');
 assert.equal(connects,1,'failed call must not reconnect or replay');
 assert.equal(runtime.readiness().ready,false);
 assert.equal((await runtime.serviceClient.findByRequestId('r','m')).taskId,'original');assert.equal(connects,2);
 assert.equal((await runtime.serviceClient.cancel('original',{reason:'recovery'})).reason,'recovery');
 await runtime.preflight();clock+=31000;assert.equal(runtime.readiness().ready,false);
 runtime.close();assert.ok(calls.includes('qualify'));
});
test('explicit remote preflight reports unconfined actual instance without granting candidate admission',async()=>{
 const f=runtimeFixture();let probes=0;
 const isolation={kind:'approved-existing-instance',enforced:false,candidateExecutionAllowed:false,code:'ASCEND_CANDIDATE_WRITE_BOUNDARY_UNENFORCED',risks:['privileged-container']};
 const runtime=await createConfiguredAscendRemoteRuntime({...f,readConfig:async()=>f.bytes,connect:async()=>({
  describe:async()=>({workerId:'cpu-worker',controllerId:'cpu-runtime',packageAdapter:ASCEND.adapter,isolation}),close(){},
  environmentResolver:{resolve:async()=>{probes++;return {id:ASCEND.packagePort.environmentId,target:ASCEND.target,policy:{allowSharedHostAccelerator:true,publishable:false}};}}})});
 const check=await runtime.preflight();assert.equal(check.ready,false);assert.equal(check.deviceProbed,true);assert.equal(check.code,isolation.code);
 await assert.rejects(runtime.environmentResolver.resolve(ASCEND.packagePort.environmentId),e=>e.code===isolation.code);
 assert.equal(probes,1,'candidate admission fails before another probe');runtime.close();
});

test('explicit existing-instance policy accepts exact broad parent mapping but reports the write escape',async()=>{
 const f=instanceFixture();
 f.config.readOnlyBinds=[];
 f.inspection.inspect.Mounts=[{Type:'bind',Source:'/public-flash/wzp',Destination:'/public-flash/wzp',RW:true,Propagation:'rprivate'}];
 f.observation.mountinfo=f.observation.mountinfo.split('\n').filter(line=>!line.startsWith('11 ')&&!line.startsWith('12 '))
  .map(line=>line.startsWith('10 ')?'10 1 0:45 /export/wzp /public-flash/wzp rw,nosuid - nfs4 cpu-nfs:/export rw':line).join('\n');
 f.inspection.nativeMountinfoDigest=sha(f.observation.mountinfo);
 f.config.policy.snapshotDigest=approvedInstanceDigest(f);
 const result=await(await guardFromFixture(f)).assert({execution:true,purpose:'qualification'});
 assert.equal(result.isolation.candidateExecutionAllowed,false);
 assert.ok(result.isolation.writableMounts.includes('/public-flash/wzp'));
 assert.ok(result.isolation.risks.includes('writable-storage-outside-project'));
});
