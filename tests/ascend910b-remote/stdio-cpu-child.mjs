// CPU-only process fixture. The only actual backend operations allowed here are
// submission, read/reconciliation and pre-start cancel. Never advance a task.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mkdir } from 'node:fs/promises';
import { createAscend910bWorker } from '../../client-runtime/ascend910b-remote/worker.mjs';
import { createRpcJournal } from '../../client-runtime/ascend910b-remote/rpc-journal.mjs';
import { serveStdio } from '../../client-runtime/ascend910b-remote/stdio.mjs';
import { ASCEND } from '../../client-runtime/ascend910b-remote/protocol.mjs';
import { cpuDeploymentGuard, sha } from './deployment-fixture.mjs';
const root=path.resolve(process.argv[2] || ''), mode=process.argv[3];
const allowed=path.join(path.dirname(fileURLToPath(import.meta.url)),'.cache');
if(!root.startsWith(allowed+path.sep)) throw Error('CPU fixture root must stay in this test cache.');
await mkdir(path.join(root,'tasks'),{recursive:true});
for(const key of ['OPERATOR_LOCAL_C500_COMMAND','OPERATOR_LOCAL_C500_MOCK','OPERATOR_LOCAL_C500_SIMULATION','OPERATOR_LOCAL_CPU'])delete process.env[key];
process.env.OPERATOR_TEST_BACKEND=ASCEND.id;
process.env.OPERATOR_LOCAL_C500_DIR=path.join(root,'tasks');
process.env.OPERATOR_HARDWARE_DISABLED='1';
const {createLocalC500ServiceClient}=await import('../../client-runtime/local-c500-service-client.mjs');
const backend=createLocalC500ServiceClient({packageResolver:async()=>({runPy:'def run(inputs): return inputs\n',oracleRunPy:'def reference(inputs): return inputs\n',implementationFiles:{}}),
 inspectEnvironmentFailure:async()=>{throw Error('No device probes in CPU child');}});
backend.advance=async()=>{throw Error('CPU child forbids execution');};
const packages=Object.fromEntries(['assemble','prepare','validate','verifyAdmission','reconcilePreparation','readBlob'].map(k=>[k,async()=>({})]));
packages.verifyAdmission=async()=>({manifest:{target:ASCEND.target,adapter:ASCEND.adapter},admission:{preparedArtifactDigest:sha('CPU prepared')}});
const worker=createAscend910bWorker({workerId:'cpu-worker',controllerId:'cpu-runtime',packages,backend,
 environments:{resolve:async()=>{throw Error('No qualification in CPU child');}},deploymentGuard:await cpuDeploymentGuard()});
const journal=createRpcJournal({root:path.join(root,'rpc'),workerId:'cpu-worker',controllerId:'cpu-runtime'});
const execute=worker.dispatch.bind(worker);
const wrapped={dispatch:async request=>{
 const result=await execute(request);
 if(mode==='drop-submit' && request.method==='submit')process.exit(0); // Durable task + intent, no reply/settlement.
 return result;
}};
await serveStdio({worker:wrapped,journal,input:process.stdin,output:process.stdout,errorOutput:process.stderr});
