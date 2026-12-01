// Exact operator-authorized retirement through the existing production HTTP path.
// No provider/GPU startup and no direct state snapshot mutation.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile, readdir, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { spawn } from 'node:child_process';
import { createServer } from 'node:net';
import { setTimeout as delay } from 'node:timers/promises';
import { isDeepStrictEqual } from 'node:util';
import { inspectIndependentExperiment } from '../../client-runtime/experiment-storage.mjs';
import { createClaudeJobLossRetirement } from '../../client-runtime/claude-job-loss-retirement.mjs';
import { createClaudeClient } from '../../client-runtime/claude-client.mjs';
import { acquireExecutionLease } from './execution-lease.mjs';
import { readRetirementQueueScope } from './retirement-queue-scope.mjs';
import { createRuntimeStateService } from '../../client-runtime/application/runtime-state-service.mjs';
import { assertGenerationOnlyAction } from '../../client-runtime/application/workflow-command-policy.mjs';
import { isExecutionReleased, pendingMissionResources, assertMissionExecutionNotRetired } from '../../client-runtime/cancellation-contract.mjs';

const repository=fileURLToPath(new URL('../../',import.meta.url));
const hash=bytes=>'sha256:'+createHash('sha256').update(bytes).digest('hex');
const requireFact=(fact,message)=>{if(!fact)throw new Error(message);};
const freePort=async()=>{
  const socket=createServer(); await new Promise((resolve,reject)=>{socket.once('error',reject);socket.listen(0,'127.0.0.1',resolve);});
  const port=socket.address().port; await new Promise(resolve=>socket.close(resolve));return port;
};
const preservedFiles=async(dir,runId)=>{
  const files=[];
  const walk=async(directory)=>{for(const entry of await readdir(directory,{withFileTypes:true})){
    const file=path.join(directory,entry.name); if(entry.isSymbolicLink())throw new Error('Unexpected linked original artifact.');
    if(entry.isDirectory())await walk(file); else if(entry.isFile())files.push({file,digest:hash(await readFile(file))});
  }};
  for(const entry of await readdir(dir,{withFileTypes:true})){
    if(!entry.name.startsWith(runId) || /\.job-loss-(original|fence|retirement)\.json$/.test(entry.name))continue;
    const file=path.join(dir,entry.name); if(entry.isSymbolicLink())throw new Error('Unexpected linked original artifact.');
    if(entry.isDirectory())await walk(file);else if(entry.isFile())files.push({file,digest:hash(await readFile(file))});
  }
  return files;
};
const rejectCode=async(action,code)=>{try{await action();throw new Error('Old execution was unexpectedly permitted.');}catch(error){requireFact(error.code===code,'Unexpected identity guard result: '+(error.code||error.message));return error.code;}};

export async function retireApprovedExecution(configFile) {
  const config=JSON.parse(await readFile(configFile,'utf8'));
  requireFact(config.schemaVersion==='operator-studio.job-loss-retirement-config/v1','Invalid host-only retirement configuration.');
  const scope=await readRetirementQueueScope(config);
  requireFact(scope.runtimeDir===config.runtimeDir && scope.dataDir===config.dataDir,'Frozen production storage changed.');
  const experiment=await inspectIndependentExperiment({rootDir:config.experimentRoot,manifestDigest:config.manifestDigest});
  const id=config.expectedIdentity, runsDir=path.join(scope.runtimeDir,'agent-bridge/claude-runs');
  requireFact(path.resolve(config.leaseFile)===path.join(repository,'.operator-studio-local/harness-execution-lease.json'),'Only this checkout exact lease is permitted.');
  const adapter=createClaudeJobLossRetirement({runsDir,command:config.command});
  requireFact(!await adapter.read(id.runId),'This transaction has already completed; inspect its receipt rather than creating another run.');
  requireFact(hash(await readFile(path.join(runsDir,id.runId+'.json')))===id.recordDigest,'Original run bytes changed.');
  requireFact(hash(await readFile(config.leaseFile))===config.expectedLeaseDigest,'Exact original lease changed.');
  const currentTasks=await scope.readQueueTasks(); requireFact(currentTasks.every(t=>['completed','failed','cancelled'].includes(t.status)&&t.resourceRelease?.confirmed===true),'Bound production queue contains unconfirmed tasks.');
  const stateFile=path.join(scope.dataDir,'mock-db.json'), beforeBytes=await readFile(stateFile), before=JSON.parse(beforeBytes);
  requireFact(before.activeMissionId===id.missionId && before.agent?.runId===id.runId,'Active Mission/run changed.');
  requireFact(before.agent.resourceRelease?.confirmed===false && before.agent.runtimeKind==='claude-code','Original physical release identity changed.');
  requireFact(pendingMissionResources(before).every(item=>item.kind==='agent'&&item.id===id.runId),'Another current resource is active.');
  const original=await preservedFiles(runsDir,id.runId);
  const reportDir=path.join(repository,'docs/development/evidence/acagemm-assessment-20261009'); await mkdir(reportDir,{recursive:true});
  const stamp=Date.now(), reportFile=path.join(reportDir,`job-loss-retirement-applied-${stamp}.json`);
  const backupFile=path.join(reportDir,`job-loss-state-before-${stamp}.json`);await writeFile(backupFile,beforeBytes,{flag:'wx'});
  const clockFile=path.join(experiment.rootDir,'execution-clock.json'), clockDigest=hash(await readFile(clockFile));
  const legacyQueueFile=path.join(repository,'runtime/operator-test-queue.jsonl'), legacyQueueDigest=hash(await readFile(legacyQueueFile));
  const port=await freePort(), origin='http://127.0.0.1:'+port;
  let logs='', startupError=null;
  const child=spawn(process.execPath,[path.join(repository,'client-runtime/local-server.mjs')],{cwd:repository,windowsHide:true,
    env:{...process.env,...experiment.environment,CLAUDE_COMMAND:config.command,API_PORT:String(port),SERVE_WEB:'false',OPERATOR_AUTO_TICK:'0',
      OPERATOR_TEST_BACKEND:'local-shared-gpu',OPERATOR_RUNTIME_OWNER_PID:String(process.pid),OPERATOR_RETIREMENT_ONLY_CONFIG:path.resolve(configFile)},stdio:['ignore','pipe','pipe']});
  child.on('error',error=>{startupError=error;});child.stdout.on('data',data=>{logs+=data.toString('utf8');});child.stderr.on('data',data=>{logs+=data.toString('utf8');});
  const call=async(url,{method='GET',body,timeout=15000}={})=>{
    const response=await fetch(origin+url,{method,redirect:'error',headers:{'Content-Type':'application/json'},...(body===undefined?{}:{body:JSON.stringify(body)}),signal:AbortSignal.timeout(timeout)});
    const payload=await response.json(); requireFact(payload.__bridge?.pid===child.pid&&payload.__bridge?.runtimeDir===scope.runtimeDir&&payload.__bridge?.dataDir===scope.dataDir,'Unexpected production listener identity.');
    return {status:response.status,payload};
  };
  let receipt=null, outcome=null, error=null, verification=null;
  try {
    const until=Date.now()+20000; let ready=false;
    while(Date.now()<until){if(startupError)throw startupError;if(child.exitCode!==null||child.signalCode!==null)throw new Error('Maintenance API exited: '+(child.exitCode??child.signalCode)+' '+logs.slice(-2000));
      try{const health=await call('/api/health',{timeout:1000});if(health.status===200){ready=true;break;}}catch{}await delay(150);}
    requireFact(ready,'Maintenance API did not become ready.');
    const blockedAdvance=await call('/api/runtime/advance',{method:'POST',body:{}});
    requireFact(blockedAdvance.status===403&&blockedAdvance.payload.code==='RETIREMENT_MAINTENANCE_ONLY','Maintenance API allowed workflow advancement.');
    requireFact(hash(await readFile(stateFile))===hash(beforeBytes),'Maintenance reads or denied request changed the original state.');
    const route='/api/missions/'+id.missionId+'/runs/'+id.runId+'/retire-execution';
    outcome=await call(route,{method:'POST',body:{},timeout:60000});
    receipt=await adapter.read(id.runId);
    requireFact(outcome.status===200&&receipt&&outcome.payload.result?.receipt?.receiptDigest===receipt.receiptDigest,'Production API did not confirm the exact retirement: '+JSON.stringify({status:outcome.status,code:outcome.payload.code}));
    const after=JSON.parse(await readFile(stateFile));
    requireFact(after.missionPaused===true&&after.agent.executionDisposition==='retired_unknown'&&after.agent.resourceRelease.confirmed===false,'Production state retirement is incomplete.');
    requireFact(after.executionRetirements?.some(item=>item.receiptDigest===receipt.receiptDigest),'Canonical state lacks the exact receipt.');
    const retained=await Promise.all(original.map(async item=>({...item,unchanged:hash(await readFile(item.file))===item.digest})));
    requireFact(retained.every(item=>item.unchanged),'An original execution artifact changed.');
    const facts=['runHistory','candidateEvaluations','currentBest','tokenUsage','missionBudgetMs','missionBudgetStartedAt','baseline','benchmark'];
    const unchangedFacts=Object.fromEntries(facts.map(key=>[key,isDeepStrictEqual(before[key],after[key])]));
    requireFact(Object.values(unchangedFacts).every(Boolean),'Historical facts, clocks, or evidence changed.');
    requireFact(hash(await readFile(clockFile))===clockDigest&&hash(await readFile(legacyQueueFile))===legacyQueueDigest,'Clock or unrelated historical queue changed.');
    requireFact(!isExecutionReleased(after.agent)&&pendingMissionResources(after).length===0,'Logical disposition incorrectly changed physical release or retains active resources.');
    const client=createClaudeClient({bridgeDir:path.dirname(runsDir),command:config.command});
    const guards=[];
    guards.push(await rejectCode(()=>client.start({runId:'CHECK_RETIRED',missionId:id.missionId,workspace:id.workspace,goal:'fenced validation'}),'AGENT_EXECUTION_RETIRED'));
    guards.push(await rejectCode(()=>client.start({runId:'CHECK_RETIRED',missionId:'MIS_DIFFERENT',resumeThreadId:id.sessionId,goal:'fenced validation'}),'AGENT_EXECUTION_RETIRED'));
    guards.push(await rejectCode(()=>acquireExecutionLease({directory:path.dirname(config.leaseFile),identity:config.leaseIdentity,recover:true}),'AGENT_EXECUTION_RETIRED'));
    guards.push(await rejectCode(async()=>assertMissionExecutionNotRetired(after),'AGENT_EXECUTION_RETIRED'));
    guards.push(await rejectCode(async()=>assertGenerationOnlyAction(after,'run'),'AGENT_EXECUTION_RETIRED'));
    const stateService=createRuntimeStateService({loadState:async()=>after,persistState:async()=>{throw new Error('Unexpected persistence.');},resumeMissionState:()=>{throw new Error('Unexpected resume.');},normalizeMissionBudgetMs:()=>null});
    guards.push(await rejectCode(()=>stateService.patch({missionPaused:false}),'AGENT_EXECUTION_RETIRED'));
    requireFact((await client.readEvents(id.runId)).length===0,'Late raw events are not quarantined.');
    const projected=await client.readRun(id.runId);requireFact(projected.status==='running'&&projected.resourceRelease.confirmed===false,'Original provider facts were rewritten.');
    try{await readFile(config.leaseFile);throw new Error('Original logical lease remains.');}catch(failure){requireFact(failure.code==='ENOENT','Logical lease check failed.');}
    verification={originalArtifacts:retained,unchangedFacts,clockUnchanged:true,legacyQueueUnchanged:true,currentQueueTasks:currentTasks.length,
      pendingCurrentResources:pendingMissionResources(after).length,physicalReleaseConfirmed:false,oldIdentityGuardResults:guards,
      lateRawEventsPolicy:'quarantined-audit-only',maintenanceAdvanceBlocked:true,stateVersionBefore:before.stateVersion,stateVersionAfter:after.stateVersion};
  } catch(failure){error={code:failure.code||'RETIREMENT_FAILED',message:failure.message};
    // Resolve uncertain responses from the immutable receipt; never blindly resend.
    try{receipt=await adapter.read(id.runId);}catch(readError){error.receiptReadError={code:readError.code,message:readError.message};}
  } finally {
    if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');const until=Date.now()+5000;while(child.exitCode===null&&child.signalCode===null&&Date.now()<until)await delay(100);}
    await writeFile(path.join(reportDir,`job-loss-maintenance-api-${stamp}.log`),logs,{flag:'wx'});
  }
  const report={schemaVersion:'acagemm.job-loss-retirement-applied/v1',observedAt:new Date().toISOString(),configFile:path.resolve(configFile),authorization:config.authorization,
    missionId:id.missionId,runId:id.runId,sessionId:id.sessionId,applied:Boolean(receipt),verified:Boolean(verification&&!error),receipt,verification,error,
    stateBackup:backupFile,paidProviders:0,gpuTasks:0,aclChanges:0,originalExitConfirmed:false,remoteOutcome:'unknown',remoteCost:'unknown',apiPid:child.pid,apiStopped:child.exitCode!==null||child.signalCode!==null};
  await writeFile(reportFile,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  return {applied:report.applied,verified:report.verified,receiptDigest:receipt?.receiptDigest,report:reportFile,error};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  try{if(!process.argv[2])throw new Error('Usage: node retire-execution.mjs <reviewed-host-config.json>');const result=await retireApprovedExecution(path.resolve(process.argv[2]));console.log(JSON.stringify(result));if(!result.verified)process.exitCode=2;}
  catch(error){console.error(JSON.stringify({applied:false,code:error.code||'RETIREMENT_PRECHECK_FAILED',message:error.message}));process.exitCode=2;}
}
