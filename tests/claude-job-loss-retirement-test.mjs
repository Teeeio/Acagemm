import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtemp, mkdir, readFile, writeFile, unlink, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { release as kernelRelease } from 'node:os';
import { execFileSync } from 'node:child_process';
import { createClaudeProcessIdentity } from '../client-runtime/claude-process-supervisor.mjs';
import { createClaudeJobLossPreview } from '../client-runtime/claude-job-loss-preview.mjs';
import { createClaudeJobLossRetirement, assertHarnessIdentityNotRetired } from '../client-runtime/claude-job-loss-retirement.mjs';
import { createClaudeClient } from '../client-runtime/claude-client.mjs';
import { acquireExecutionLease } from '../scripts/local-nvidia-harness/execution-lease.mjs';
import { createMissionControlService } from '../client-runtime/application/mission-control-service.mjs';
import { createRuntimeStateService } from '../client-runtime/application/runtime-state-service.mjs';
import { assertGenerationOnlyAction } from '../client-runtime/application/workflow-command-policy.mjs';
import { resourceReleaseBarrier, isExecutionReleased } from '../client-runtime/cancellation-contract.mjs';
import { createAgentRuntime } from '../client-runtime/agent-runtime.mjs';

const digest = bytes => 'sha256:'+createHash('sha256').update(bytes).digest('hex');
async function fixture(overrides={}) {
  const root=await mkdtemp(path.join(process.cwd(), '.tmp-real-agent/acagemm-assessment-20261009/job-loss-commit-'));
  const runsDir=path.join(root,'claude-runs'), leaseDir=path.join(root,'lease'); await mkdir(runsDir); await mkdir(leaseDir);
  const runId='claude_EXACT', missionId='MIS_EXACT', sessionId='session_exact';
  const processIdentity={...createClaudeProcessIdentity({runsDir,runId,missionId}),pid:14001,supervisorPid:14002,ownerPid:14003,processCreatedAt:'2026-10-09T01:00:00.0000000Z'};
  const record={provider:'claude-code',runId,missionId,threadId:sessionId,sessionId,status:'running',startedAt:'2026-10-09T01:00:00Z',completedAt:null,
    workspace:root,additionalDirectories:[],boundary:{role:'iteration'},diagnostics:{close:null},resourceRelease:{confirmed:false,status:'active'},
    enforcedSurface:{toolSurface:{allowedTools:'Read,Write,Edit',disallowedTools:'Bash,NotebookEdit'}},process:processIdentity};
  const file=path.join(runsDir,runId+'.json'), raw=JSON.stringify(record)+'\n'; await writeFile(file,raw);
  const leaseIdentity={experimentId:'fixture-exact',manifestDigest:'fixture-manifest'}, leaseFile=path.join(leaseDir,'harness-execution-lease.json');
  const leaseRaw=JSON.stringify({pid:14004,token:'fixture-token',identity:leaseIdentity})+'\n'; await writeFile(leaseFile,leaseRaw);
  let stamp=Date.now(), censusCount=0;
  const options={runsDir,command:path.join(root,'claude.exe'),fenceRegistryDir:path.join(leaseDir,'execution-retirement-fences'),pause:async()=>{},
    readCommandStat:async()=>({mtimeMs:Date.parse('2026-10-08T00:00:00Z')}),
    inspectProcess:async()=>({state:'unknown',confirmed:false,code:'CLAUDE_PROCESS_EXIT_RECEIPT_MISSING',identity:processIdentity,
      observation:{jobName:processIdentity.jobName,jobExists:false,pidState:'absent',checkedAt:new Date(stamp++).toISOString()}}),
    readCensus:async scope=>{censusCount++; assert.ok(scope.pinnedPids.includes(14004)); return {complete:true,processCount:100,matchingProcesses:[],observedAt:new Date(stamp++).toISOString()};},...overrides};
  const expectedIdentity=await createClaudeJobLossPreview({...options,readQueueTasks:async()=>[],readOtherResources:async()=>[]}).readIdentity(runId);
  const authorization={approved:true,authority:'operator-explicit-confirmation',runId,missionId,sessionId,recordDigest:expectedIdentity.recordDigest,leaseDigest:digest(leaseRaw),messageId:'fixture-explicit-approval',at:'2026-10-09T01:00:00Z'};
  const context={runId,expectedIdentity,authorization,leaseFile,expectedLeaseDigest:digest(leaseRaw),leaseIdentity,readQueueTasks:async()=>[],readOtherResources:async()=>[]};
  return {root,runsDir,runId,missionId,sessionId,record,raw,file,leaseDir,leaseFile,leaseRaw,context,options,adapter:createClaudeJobLossRetirement(options),censusCount:()=>censusCount};
}
test('exact durable retirement preserves raw history, archives lease, fences identities and is idempotent',async()=>{
  const f=await fixture(), receipt=await f.adapter.retire(f.context);
  assert.equal(receipt.logicalLeaseRetired,true); assert.equal(receipt.releaseConfirmed,false); assert.equal(receipt.originalTreeExitConfirmed,false);
  assert.equal(receipt.remoteModelCost,'unknown'); assert.equal(f.censusCount(),2);
  assert.equal(await readFile(f.file,'utf8'),f.raw); assert.equal(await readFile(receipt.leaseRetirement.archive,'utf8'),f.leaseRaw);
  await assert.rejects(readFile(f.leaseFile),{code:'ENOENT'});
  assert.deepEqual(await f.adapter.retire(f.context),receipt); assert.equal(f.censusCount(),2);
  for(const input of [{runId:f.runId},{missionId:f.missionId},{resumeThreadId:f.sessionId},{workspace:f.root}])
    await assert.rejects(f.adapter.assertStartAllowed(input),{code:'AGENT_EXECUTION_RETIRED'});
  await f.adapter.assertStartAllowed({missionId:'MIS_NEW',runId:'claude_NEW',workspace:path.join(f.root,'new')});
  await assert.rejects(assertHarnessIdentityNotRetired({directory:f.leaseDir,identity:f.context.leaseIdentity}),{code:'AGENT_EXECUTION_RETIRED'});
  await assert.rejects(acquireExecutionLease({directory:f.leaseDir,identity:f.context.leaseIdentity,recover:true}),{code:'AGENT_EXECUTION_RETIRED'});
  const state={activeMissionId:f.missionId,agent:f.record,executionRetirements:[receipt]};
  assert.equal(resourceReleaseBarrier(state),null); assert.equal(isExecutionReleased(state.agent),false);
  assert.throws(()=>assertGenerationOnlyAction(state,'run'),{code:'AGENT_EXECUTION_RETIRED'});
  const service=createRuntimeStateService({loadState:async()=>state,persistState:async x=>x,resumeMissionState:()=>assert.fail('resume'),normalizeMissionBudgetMs:()=>null});
  await assert.rejects(service.patch({missionPaused:false}),{code:'AGENT_EXECUTION_RETIRED'});
});

test('real WSL reads signed Windows archives without changing bytes or losing the permanent workspace fence', {
  skip: process.platform !== 'linux' || !/microsoft/iu.test(kernelRelease()),
}, async()=>{
  const f=await fixture();
  const windows = file => execFileSync('wslpath',['-w',file],{encoding:'utf8',timeout:5000}).trimEnd();
  const sign = value => {const {receiptDigest:discard,...body}=value;return {...body,receiptDigest:digest(JSON.stringify(body))};};
  const encode = value => JSON.stringify(value,null,2)+'\n';
  const archive=path.join(f.runsDir,f.runId+'.job-loss-original.json'), fenceFile=path.join(f.runsDir,f.runId+'.job-loss-fence.json');
  const index=path.join(f.options.fenceRegistryDir,f.runId+'.json'), final=path.join(f.runsDir,f.runId+'.job-loss-retirement.json');
  // Construct labelled historical Windows read fixtures in this test's own
  // directory. Linux cannot qualify or commit a Windows Job retirement.
  // No user registry/archive or real retirement record is rewritten.
  const original={...f.record,workspace:windows(f.root)}, raw=JSON.stringify(original)+'\n';
  assert.match(original.workspace,/^[A-Za-z]:[\\/]/u);
  const identity={...f.context.expectedIdentity,workspace:original.workspace,recordDigest:digest(raw)};
  const signedFence=sign({schemaVersion:'operator-studio.job-loss-fence/v1',runId:f.runId,missionId:f.missionId,sessionId:f.sessionId,
    identity,originalArchive:windows(archive),recordedAt:'2026-10-09T02:00:00Z',
    authorization:{...f.context.authorization,recordDigest:digest(raw)},
    lease:{file:windows(f.leaseFile),identity:f.context.leaseIdentity,digest:digest(f.leaseRaw)},
    originalTreeExitConfirmed:false,releaseConfirmed:false,remoteModelOutcome:'unknown',remoteModelCost:'unknown',
    fence:{permanent:true,noResume:true,excludeFromCandidateAdmission:true,runId:f.runId,missionId:f.missionId,threadId:f.sessionId,workspace:original.workspace}});
  const leaseArchive=path.join(f.leaseDir,'original-lease-archive.json');
  const signedReceipt=sign({schemaVersion:'operator-studio.execution-retirement/v1',retirementKind:'durable-job-loss',runId:f.runId,
    missionId:f.missionId,recordDigest:digest(raw),fenceDigest:signedFence.receiptDigest,logicalLeaseRetired:true,releaseConfirmed:false,
    originalTreeExitConfirmed:false,originalProcessExitAt:null,originalProcessExitCode:null,remoteModelOutcome:'unknown',remoteModelCost:'unknown',
    localTransportAbsent:true,census:[0,1].map(()=>({complete:true,processCount:1,matchingProcesses:[]})),fence:signedFence.fence,
    leaseRetirement:{identity:f.context.leaseIdentity,originalDigest:digest(f.leaseRaw),archive:windows(leaseArchive),physicalReleaseConfirmed:false}});
  await mkdir(f.options.fenceRegistryDir,{recursive:true});
  await Promise.all([writeFile(f.file,raw),writeFile(archive,raw),writeFile(fenceFile,encode(signedFence)),
    writeFile(index,encode(signedFence)),writeFile(final,encode(signedReceipt)),writeFile(leaseArchive,f.leaseRaw)]);
  await unlink(f.leaseFile);
  const protectedFiles=[f.file,archive,fenceFile,index,final,leaseArchive];
  const bytes=new Map(await Promise.all(protectedFiles.map(async file=>[file,await readFile(file)])));
  assert.deepEqual(await f.adapter.read(f.runId),signedReceipt);
  const projected=await f.adapter.readFencedRun(f.runId);
  assert.equal(projected.workspace,original.workspace,'identity retains the signed Windows spelling');
  assert.equal(projected.resourceRelease.confirmed,false);assert.equal(projected.executionDisposition,'retired_unknown');
  assert.equal(projected.executionRetirement.releaseConfirmed,false);
  assert.equal(projected.executionRetirement.remoteModelOutcome,'unknown');assert.equal(projected.executionRetirement.remoteModelCost,'unknown');
  for(const workspace of [f.root,original.workspace])await assert.rejects(f.adapter.assertStartAllowed({missionId:'NEW',runId:'NEW',workspace}),{code:'AGENT_EXECUTION_RETIRED'});
  await f.adapter.assertStartAllowed({missionId:'NEW',runId:'NEW',workspace:path.join(f.root,'unrelated')});
  await assert.rejects(assertHarnessIdentityNotRetired({directory:f.leaseDir,identity:f.context.leaseIdentity}),{code:'AGENT_EXECUTION_RETIRED'});
  for(const file of [archive,leaseArchive]){
    await writeFile(file,Buffer.concat([bytes.get(file),Buffer.from(' ')]));
    try{await assert.rejects(f.adapter.read(f.runId),{code:'JOB_LOSS_RECEIPT_CONFLICT'});}finally{await writeFile(file,bytes.get(file));}
  }
  const unavailable=sign({...signedFence,originalArchive:'Z:\\missing-original-source\\no-archive.json'});
  await writeFile(index,encode(unavailable));
  try{await assert.rejects(f.adapter.assertStartAllowed({missionId:'NEW',workspace:path.join(f.root,'unrelated')}));}
  finally{await writeFile(index,bytes.get(index));}
  for(const [file,expected]of bytes)assert.deepEqual(await readFile(file),expected,'read mapping preserves every original fixture byte');
});
test('approval/digest conflicts, foreign queues and stale observations leave the active lease and raw record intact',async()=>{
  for(const change of [{authorization:{approved:false}},{expectedLeaseDigest:'sha256:'+'0'.repeat(64)},{readQueueTasks:async()=>[{status:'completed',resourceRelease:{confirmed:false}}]}]){
    const f=await fixture(); await assert.rejects(f.adapter.retire({...f.context,...change}));
    assert.equal(await readFile(f.leaseFile,'utf8'),f.leaseRaw); assert.equal(await readFile(f.file,'utf8'),f.raw);
    assert.equal((await readdir(f.runsDir)).length,1);
  }
  const f=await fixture({now:()=>Date.now()+60000}); await assert.rejects(f.adapter.retire(f.context),{code:'JOB_LOSS_OBSERVATION_STALE'});
  assert.equal(await readFile(f.leaseFile,'utf8'),f.leaseRaw);
});
test('interrupted pending fence reconciles when the exact archived lease has already been removed',async()=>{
  const f=await fixture(), receipt=await f.adapter.retire(f.context); await unlink(path.join(f.runsDir,f.runId+'.job-loss-retirement.json'));
  assert.equal((await f.adapter.readFencedRun(f.runId)).executionDisposition,'retirement_pending');
  const recovered=await f.adapter.retire(f.context); assert.equal(recovered.releaseConfirmed,false); assert.equal(recovered.fenceDigest,receipt.fenceDigest); assert.equal(f.censusCount(),4);
});
test('client quarantines late successful raw records/events and rejects old resume before auth or startup',async()=>{
  const f=await fixture(); await f.adapter.retire(f.context);
  await writeFile(f.file,JSON.stringify({...f.record,status:'completed',result:{candidate:'late'},resourceRelease:{confirmed:true}}));
  await writeFile(path.join(f.runsDir,f.runId+'.jsonl'),JSON.stringify({type:'turn.completed'})+'\n');
  const client=createClaudeClient({bridgeDir:f.root,command:f.options.command,fenceRegistryDir:f.options.fenceRegistryDir});
  await assert.rejects(client.start({runId:'NEW',missionId:f.missionId,workspace:f.root,goal:'fixture'}),{code:'AGENT_EXECUTION_RETIRED'});
  await assert.rejects(client.start({runId:'NEW',missionId:'NEW',resumeThreadId:f.sessionId,goal:'fixture'}),{code:'AGENT_EXECUTION_RETIRED'});
  const projected=await client.readRun(f.runId); assert.equal(projected.status,'running'); assert.equal(projected.resourceRelease.confirmed,false); assert.equal(projected.quarantinedAudit.lateRawRecordChanged,true);
  assert.deepEqual(await client.readEvents(f.runId),[]); await assert.rejects(client.cancel(f.runId),{code:'AGENT_EXECUTION_RETIRED'});
});
test('application supplies fresh trusted ports; durable receipt seals an unpaused Mission and projection restores a lost state commit',async()=>{
  const f=await fixture(), before={activeMissionId:f.missionId,missionPaused:false,missions:[{id:f.missionId}],agent:{...f.record,runtimeKind:'claude-code'},candidateEvaluations:[],runtimeEvents:[]};
  const runtime=createAgentRuntime({mode:'claude-code',claudeClient:{describe:async()=>({installed:true,officialLoginDetected:true,version:'fixture'}),
    retireExecution:(id,context)=>f.adapter.retire({...context,runId:id}),readRun:id=>f.adapter.readFencedRun(id),readEvents:()=>assert.fail('retired events must never project')}});
  let state=structuredClone(before);
  const service=createMissionControlService({loadState:async()=>structuredClone(state),persistState:async x=>(state=x),agentRuntime:runtime,
    operatorTestQueue:{readTasks:async()=>[]},appendRuntimeEvent(){},addAuditEvent(){},prepareJobLossRetirement:async()=>f.context});
  const outcome=await service.retireExecution(f.missionId,f.runId,{}); assert.equal(outcome.state.missionPaused,true);
  assert.equal(outcome.state.agent.resourceRelease.confirmed,false); assert.deepEqual(outcome.state.candidateEvaluations,[]);
  const restored=await runtime.projectState(structuredClone(before)); assert.equal(restored.state.missionPaused,true); assert.equal(restored.state.executionRetirements.length,1);
  assert.equal(restored.state.agent.status,'running'); assert.equal(restored.state.agent.resourceRelease.confirmed,false);
});
