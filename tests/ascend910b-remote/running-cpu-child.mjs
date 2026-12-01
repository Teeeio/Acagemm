// Transport/recovery fixture only: a real CPU process tree under the existing
// supervisor. No accelerator, production candidate, Python, model, or SSH.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir, readFile } from 'node:fs/promises';
import { createAscend910bWorker } from '../../client-runtime/ascend910b-remote/worker.mjs';
import { createRpcJournal } from '../../client-runtime/ascend910b-remote/rpc-journal.mjs';
import { serveStdio } from '../../client-runtime/ascend910b-remote/stdio.mjs';
import { ASCEND } from '../../client-runtime/ascend910b-remote/protocol.mjs';
import { cpuDeploymentGuard,sha } from './deployment-fixture.mjs';
const here=path.dirname(fileURLToPath(import.meta.url)), root=path.resolve(process.argv[2] || ''), mode=process.argv[3];
if (!root.startsWith(path.join(here,'.cache')+path.sep)) throw Error('CPU fixture must stay inside the test cache.');
for (const k of ['OPERATOR_LOCAL_C500_MOCK','OPERATOR_LOCAL_C500_SIMULATION','OPERATOR_EXPERIMENT_ROOT','OPERATOR_CLAUDE_EXPERIMENT_ISOLATION']) delete process.env[k];
Object.assign(process.env,{OPERATOR_TEST_BACKEND:'local-c500',OPERATOR_LOCAL_C500_DIR:path.join(root,'tasks'),OPERATOR_RUNTIME_DIR:root,
 OPERATOR_HARDWARE_DISABLED:'1',OPERATOR_LOCAL_CPU:'1',OPERATOR_LOCAL_C500_COMMAND:'"'+process.execPath+'" "'+path.join(here,'running-cpu-worker.mjs')+'"'});
await mkdir(path.join(root,'tasks'),{recursive:true});
const {createLocalC500ServiceClient}=await import('../../client-runtime/local-c500-service-client.mjs');
const backend=createLocalC500ServiceClient({cancelStepMs:100,cancelTimeoutMs:15000});
// Explicit in-test target port. This is not native Ascend qualification evidence.
backend.capabilities=async()=>({backendId:ASCEND.id,queryIsReadOnly:true,idempotentSubmission:true,
 targets:[ASCEND.target],adapters:[ASCEND.adapter],simulation:true,publishable:false});
const packages=Object.fromEntries(['assemble','prepare','validate','verifyAdmission','reconcilePreparation','readBlob'].map(k=>[k,async()=>({})]));
packages.verifyAdmission=async()=>({manifest:{target:ASCEND.target,adapter:ASCEND.adapter},admission:{preparedArtifactDigest:sha('CPU running fixture')}});
const worker=createAscend910bWorker({workerId:'cpu-worker',controllerId:'cpu-runtime',packages,backend,
 environments:{resolve:async()=>{throw Error('Qualification prohibited in CPU recovery fixture');}},deploymentGuard:await cpuDeploymentGuard()});
const journal=createRpcJournal({root:path.join(root,'rpc'),workerId:'cpu-worker',controllerId:'cpu-runtime'});
const wrapped={admit:worker.admit,dispatch:async r=>{
 const result=await worker.dispatch(r);
 if(mode==='drop-running' && r.method==='advance'){
  const until=Date.now()+15000;
  while(Date.now()<until){
   try { await readFile(path.join(root,'tasks',r.args[0],'owned-pids.json')); process.exit(0); }
   catch(e){if(e.code!=='ENOENT')throw e;}
   await new Promise(resolve=>setTimeout(resolve,30));
  }
  throw Error('CPU worker did not become running within the fixture deadline.');
 }
 return result;
}};
await serveStdio({worker:wrapped,journal,input:process.stdin,output:process.stdout,errorOutput:process.stderr});
