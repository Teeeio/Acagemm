import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp,mkdir,writeFile,readdir } from 'node:fs/promises';
import path from 'node:path';
import net from 'node:net';
import { fileURLToPath } from 'node:url';
import { deploymentFixture,sha } from './deployment-fixture.mjs';
import { REMOTE_RUNTIME_CONFIG } from '../../client-runtime/ascend910b-remote/production-runtime.mjs';
const here=path.dirname(fileURLToPath(import.meta.url)),pause=ms=>new Promise(r=>setTimeout(r,ms));
const port=()=>new Promise((resolve,reject)=>{const s=net.createServer();s.once('error',reject);s.listen(0,'127.0.0.1',()=>{const n=s.address().port;s.close(e=>e?reject(e):resolve(n));});});
const fresh=async()=>{await mkdir(path.join(here,'.cache'),{recursive:true});return mkdtemp(path.join(here,'.cache','production-'));};
for(const remote of [false,true])test('actual Production API '+(remote?'remote opt-in':'unchanged local default')+' remains inert until explicit qualification', {timeout:30000},async()=>{
 const root=await fresh(),number=await port(),base='http://127.0.0.1:'+number;
 const env={...process.env,API_PORT:String(number),SERVE_WEB:'false',OPERATOR_RUNTIME_MODE:'reference-fixture',OPERATOR_AUTO_TICK:'0',
  OPERATOR_TEST_BACKEND:'local-ascend910b',OPERATOR_HARDWARE_DISABLED:'1',OPERATOR_LOCAL_C500_MOCK:'0',OPERATOR_LOCAL_C500_SIMULATION:'0',
  OPERATOR_RUNTIME_DIR:path.join(root,'runtime'),OPERATOR_DATA_DIR:path.join(root,'data'),OPERATOR_LOCAL_C500_DIR:path.join(root,'tasks'),
  OPERATOR_EXECUTION_PACKAGE_DIR:path.join(root,'packages')};
 for(const k of ['OPERATOR_LOCAL_C500_COMMAND','OPERATOR_LOCAL_CPU','OPERATOR_EXPERIMENT_ROOT','OPERATOR_CLAUDE_EXPERIMENT_ISOLATION','OPERATOR_ASCEND_REMOTE_CONFIG','OPERATOR_ASCEND_REMOTE_CONFIG_SHA256'])delete env[k];
 if(remote){
  const f=deploymentFixture();f.config.transport={kind:'ssh-exec-stdio',state:'confirmed'};
  const config={schema:REMOTE_RUNTIME_CONFIG,connection:{plinkPath:'C:\\Program Files\\PuTTY\\plink.exe',host:'bastion.aiops.baai.ac.cn',port:2224,jmsUser:'cpu-user',assetUser:'root',assetIp:'10.0.0.10'},
   deployment:f.config,nodeExecutable:'/observed/node',configDigest:sha('CPU config'),inspectionDigest:sha('CPU inspection')};
  const bytes=JSON.stringify(config);env.OPERATOR_ASCEND_REMOTE_CONFIG=path.join(root,'remote.json');env.OPERATOR_ASCEND_REMOTE_CONFIG_SHA256=sha(bytes);
  await writeFile(env.OPERATOR_ASCEND_REMOTE_CONFIG,bytes);
 }
 const child=spawn(process.execPath,['client-runtime/local-server.mjs'],{cwd:process.cwd(),env,stdio:['ignore','ignore','pipe'],windowsHide:true});
 let stderr='';child.stderr.on('data',b=>stderr+=b);const closed=once(child,'close');
 try {
  let health;const until=Date.now()+20000;
  while(Date.now()<until){if(child.exitCode!==null)throw Error(stderr);try{const r=await fetch(base+'/api/health');if(r.ok){health=await r.json();break;}}catch{}await pause(50);}
  assert.ok(health,stderr);assert.equal(health.testBackend.kind,'local-ascend910b');
  assert.equal(Boolean(health.testBackend.remote),remote);assert.equal(health.testBackend.publishable,false);
  assert.deepEqual((await(await fetch(base+'/api/operator-tests')).json()).tasks,[]);
  if(remote){
   assert.equal(health.testBackend.connected,false);assert.equal(health.testBackend.ready,false);
   assert.equal(health.testBackend.remoteConfigDigest,env.OPERATOR_ASCEND_REMOTE_CONFIG_SHA256);
   const preflight=await(await fetch(base+'/api/runtime/preflight')).json();
   assert.equal(preflight.preflight.testBackendCheck.ready,false,JSON.stringify(preflight));
   const response=await fetch(base+'/api/runtime/target/preflight',{method:'POST',headers:{'content-type':'application/json',Origin:base},body:'{}'});
   const receipt=await response.json();assert.equal(response.status,200,JSON.stringify(receipt));
   assert.equal(receipt.targetQualification.code,'HARDWARE_DISABLED');assert.equal(receipt.targetQualification.deviceProbed,false);
   const runtime=await(await fetch(base+'/api/runtime')).json();assert.equal(runtime.testBackend.remote,true);assert.equal(runtime.testBackend.connected,false);
   await writeFile(path.join(root,'api-evidence.json'),JSON.stringify({scope:'CPU-only Production API opt-in; no SSH',health,preflight,receipt,runtime},null,2));
  }
  assert.deepEqual(await readdir(path.join(root,'tasks')).catch(e=>{if(e.code==='ENOENT')return[];throw e;}),[]);
 } finally {if(child.exitCode===null)child.kill('SIGTERM');await closed;}
});
test('actual Doctor remote branch uses Production target preflight and never local Python/NPU probes', {timeout:15000},async()=>{
 const root=await fresh();
 const child=spawn(process.execPath,[path.join(here,'doctor-cpu-child.mjs')],{cwd:process.cwd(),windowsHide:true,stdio:['ignore','pipe','pipe'],
  env:{...process.env,LOCAL_C500_TESTER_HOME:root,OPERATOR_TEST_BACKEND:'local-ascend910b',OPERATOR_ASCEND_REMOTE_CONFIG:'cpu-config.json',
   OPERATOR_ASCEND_REMOTE_CONFIG_SHA256:sha('cpu'),OPERATOR_LOCAL_C500_MOCK:'0',OPERATOR_LOCAL_C500_SIMULATION:'0',OPERATOR_HARDWARE_DISABLED:'1'}});
 let stdout='',stderr='';child.stdout.on('data',b=>stdout+=b);child.stderr.on('data',b=>stderr+=b);
 const result=await once(child,'close');assert.deepEqual(result,[0,null],stderr);
 const receipt=JSON.parse(stdout);assert.equal(receipt.status,'passed');await writeFile(path.join(root,'doctor-evidence.json'),stdout);
});
