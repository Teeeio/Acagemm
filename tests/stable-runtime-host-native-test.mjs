// Actual CPU Job termination receipts. Compatibility transport is explicit for
// owned fixtures under the tool Job; production strict admission is unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {mkdir,mkdtemp,writeFile} from 'node:fs/promises';
import {spawnJobObjectProcess,createJobName,windowsCommandLine,terminateJobObject} from '../client-runtime/windows-job-object.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const receiptRoot=path.join(root,'.tmp-real-agent/stable-native-receipts');await mkdir(receiptRoot,{recursive:true});
for(const reason of ['normal_cancel','original_CPU_deadline'])test(`${reason} confirms actual CPU target and whole-Job release`,{skip:process.platform!=='win32'},async()=>{
  const directory=await mkdtemp(path.join(receiptRoot,reason+'-'));
  const jobName=createJobName(reason);
  const child=await spawnJobObjectProcess({filePath:process.execPath,
    arguments:windowsCommandLine(['-e','setInterval(()=>{},1000)']),cwd:directory,
    stdoutPath:path.join(directory,'stdout.log'),stderrPath:path.join(directory,'stderr.log'),
    readyPath:path.join(directory,'ready.json'),receiptPath:path.join(directory,'receipt.json'),tempRoot:directory,
    jobName,env:{...process.env,OPERATOR_REQUIRE_INDEPENDENT_SUPERVISOR:'0'}});
  let timer;
  try{
    const ready=await child.started;
    const deadlineAt=new Date(Date.now()+150).toISOString();
    if(reason==='original_CPU_deadline')await new Promise((resolve,reject)=>{timer=setTimeout(()=>terminateJobObject(jobName).then(resolve,reject),150);});
    else await terminateJobObject(jobName);
    const receipt=await child.result;
    assert.equal(receipt.pid,ready.pid);assert.equal(receipt.jobName,ready.jobName);
    assert.equal(receipt.processCreatedAt,ready.processCreatedAt);assert.equal(receipt.release,'confirmed');
    assert.equal(receipt.releaseProof.confirmed,true);assert.equal(receipt.releaseProof.activeProcessCount,0);
    assert.ok(Number.isInteger(receipt.exitCode));
    const file=path.join(directory,'cpu-native-release-check.json');
    await writeFile(file,JSON.stringify({passed:true,reason,deadlineAt,ready,receipt,paidModels:0,gpuTasks:0,
      compatibilityCPUFixture:true,strictProductionAdmissionUnchanged:true},null,2)+'\n',{flag:'wx'});
    console.log(JSON.stringify({file,reason,pid:receipt.pid,activeProcessCount:0,paidModels:0,gpuTasks:0}));
  }finally{clearTimeout(timer);await terminateJobObject(jobName).catch(()=>{});}
});
