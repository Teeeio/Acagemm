// Complete preparation -> observed recovery -> execution preflight with injected
// CPU ports. No real host, credential access, provider, model or GPU call.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {mkdir,mkdtemp,readFile,writeFile,unlink,access} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {prepareMissionRecovery,inspectMissionRecoveryPreparation,preflightMissionRecovery} from '../scripts/local-nvidia-harness/same-mission-recovery.mjs';
import {restoreApprovedAttentionHost} from '../scripts/local-nvidia-harness/restore-approved-attention-host.mjs';
import {startStableRuntimeHost} from '../tools/local-c500-tester/stable-runtime-host.mjs';
import {assertRuntimeAttachment,runtimeAttachmentEnvironment} from '../tools/local-c500-tester/runtime-attachment.mjs';
import {APPROVED_ATTENTION_BUDGETS,attentionSpecificationWithTUIDefaultPolicy,runApprovedAttention} from '../scripts/local-nvidia-harness/run-approved-attention.mjs';
import {buildTask} from '../scripts/local-nvidia-harness/tasks.mjs';
import {normalizeMissionTestMatrix} from '../client-runtime/test-spec.mjs';
import {semanticSourceDigest} from '../client-runtime/semantic-snapshot.mjs';
import {sha256} from '../scripts/local-nvidia-harness/batch-plan.mjs';

const repo=fileURLToPath(new URL('../',import.meta.url)),temp=path.join(repo,'.tmp-real-agent/same-mission-recovery-test');await mkdir(temp,{recursive:true});
const exists=file=>access(file).then(()=>true,()=>false),json=async file=>JSON.parse(await readFile(file,'utf8'));
const withEnv=async run=>{const env={...process.env};delete process.env.OPERATOR_RUNTIME_CONNECTION_MODE;try{return await run();}
  finally{for(const key of Object.keys(process.env))if(!Object.hasOwn(env,key))delete process.env[key];Object.assign(process.env,env);}};
const fixture=async()=>{
  const directory=await mkdtemp(path.join(temp,'chain-')),root=path.join(directory,'experiment'),code=path.join(directory,'code');
  for(const p of ['runtime','data','input','repository'])await mkdir(path.join(root,p),{recursive:true});
  const sourcePath='scripts/local-nvidia-harness/run-approved-attention.mjs',originalPath=path.join(code,'retained-original.mjs');
  await mkdir(path.dirname(path.join(code,sourcePath)),{recursive:true});
  const before='export const fixture = 1;\n',after='export const fixture = 2;\n';await writeFile(originalPath,before);await writeFile(path.join(code,sourcePath),after);
  const originalSource={entries:[{path:sourcePath,sha256:sha256(before)}]};originalSource.digest=sha256(JSON.stringify(originalSource.entries));
  const current={entries:[{path:sourcePath,sha256:sha256(after)}]};current.digest=sha256(JSON.stringify(current.entries));
  const built=await buildTask('OP20',path.join(root,'input')),specification=attentionSpecificationWithTUIDefaultPolicy(built.specification);
  specification.missionBudgetMs=1500000;
  const sources=[];for(const [p,text]of Object.entries(built.files)){await writeFile(path.join(root,'input',p),text);await writeFile(path.join(root,'repository',p),text);sources.push({path:p,sha256:sha256(text)});}
  const matrix=normalizeMissionTestMatrix(specification.testMatrix),runPy=built.files[specification.baselineFile],reference=semanticSourceDigest(runPy);
  const mission={id:'MIS_CPU_BINDING',missionPaused:true,executionMode:'generate-only',goal:specification.goal,repository:path.join(root,'repository'),
    agent:{status:'idle',runId:null},missionBudgetStartedAt:null,missionBudgetMs:1500000,runHistory:[],candidateEvaluations:[],runtimeEvents:[],
    testMatrix:matrix,sourcePolicy:{sourceFiles:specification.sourceFiles},baseline:{materializer:{result:{runPy}}},
    semanticSnapshot:{correctnessContract:{oracleDigest:reference},benchmarkContract:{baselineDigest:reference}}};
  mission.experiment={manifestDigest:'sha256:'+'c'.repeat(64),memory:{storageExperimentId:'cpu-binding'}};
  const prepared={schemaVersion:'acagemm.stable-attention/v1',experimentId:'cpu-binding',rootDir:root,manifestDigest:'c'.repeat(64),
    taskId:'OP20',systemSource:originalSource,matrix,budgets:APPROVED_ATTENTION_BUDGETS,
    approvedProvider:{providerId:'998b9212-bbf7-4677-90f7-143e508ad9f6',serviceHost:'api.deepseek.com',model:'deepseek-v4-flash'},
    authorization:{scope:'fixture original scope',sourceThreadId:'fixture',userHostProofMessageId:'old-approval-must-not-be-inherited'}};
  const preparation=path.join(root,'preparation.json'),previous=path.join(root,'host-old.json'),snapshot=path.join(root,'data/mock-db.json'),record=path.join(root,'host-new.json');
  await writeFile(preparation,JSON.stringify(prepared));await writeFile(snapshot,JSON.stringify({...mission,activeMissionId:mission.id,missions:[mission]}));
  const bridge={pid:800003,ownerPid:800004,port:4287,startedAt:'2026-10-10T00:00:00Z',runtimeDir:path.join(root,'runtime'),dataDir:path.join(root,'data'),
    experimentIsolation:{manifestDigest:prepared.manifestDigest}};
  await writeFile(previous,JSON.stringify({schemaVersion:'operator-studio.runtime-attachment/v1',testerHome:root,apiUrl:'http://127.0.0.1:4287',bridge,
    backendKind:'local-shared-gpu',runtimeMode:'claude-code',mock:false,simulation:false,
    preparationIdentity:{experimentId:prepared.experimentId,manifestDigest:prepared.manifestDigest,systemSourceDigest:originalSource.digest}}));
  await writeFile(previous+'.closed.json',JSON.stringify({runtimeStopped:true,ownership:'original-manual-TUI',closedAt:new Date().toISOString()}));
  const calls=[],live=new Set(),experiment={rootDir:root,inputDir:path.join(root,'input'),manifest:{configuration:{specification},sources}};
  const ports={repositoryRoot:code,capture:async()=>current,inspectExperiment:async()=>experiment,isAlive:async pid=>live.has(pid)};
  const request={originalPreparationFile:preparation,previousHostFile:previous,missionId:mission.id,recordFile:record,
    outputFile:path.join(root,'recovery-preparation.json'),reviewedSourceDigest:current.digest,originalFiles:{[sourcePath]:originalPath}};
  const client={testerHome:root,ensureProductionRuntime:async()=>{calls.push('CPU-Runtime-port');live.add(process.pid);live.add(800001);
      await writeFile(path.join(root,'runtime/operator-studio.pid'),'800001');return{service:'operator-studio-client-runtime',
        __bridge:{...bridge,pid:800001,ownerPid:process.pid,startedAt:new Date().toISOString()},testBackend:{kind:'local-shared-gpu',mock:false,simulation:false},runtime:{mode:'claude-code'}};},
    stopProductionRuntime:async()=>{calls.push('stop-port');live.clear();return true;},
    resumeMission:()=>{calls.push('FORBIDDEN-model');throw Error('No model allowed');},runDoctor:()=>{calls.push('FORBIDDEN-GPU');throw Error('No GPU allowed');}};
  const inspectMission=async({savedMissionId,prepared:value})=>{calls.push('GET-Mission-port');assert.equal(savedMissionId,mission.id);
    assert.deepEqual(value.matrix,matrix);return{missionId:mission.id,mission};};
  const restorePorts={...ports,recoveryPorts:{repositoryRoot:code},reservePort:async()=>4287,loadClient:async()=>client,inspectMission,
    selectProvider:async()=>{calls.push('provider-selection-port');return{host:prepared.approvedProvider.serviceHost,model:prepared.approvedProvider.model};},
    startHost:options=>startStableRuntimeHost({...options,processEvents:new EventEmitter(),preflight:async()=>({ready:true,supervisionRequired:true,
      supervision:{outsideInheritedJobs:true,checkedBeforeResume:true}})})};
  const inspectAttachment=async file=>{calls.push('GET-health-port');const record=await json(file),environment=runtimeAttachmentEnvironment(record),health={service:'operator-studio-client-runtime',
    __bridge:record.bridge,testBackend:{kind:record.backendKind},runtime:{mode:record.runtimeMode}};
    assertRuntimeAttachment(health,{environment,testerHome:root,apiPort:record.bridge.port,backendKind:record.backendKind,runtimeMode:record.runtimeMode,ownerAlive:live.has(record.bridge.ownerPid)});
    return{record,environment,health};};
  return{root,code,preparation,previous,snapshot,record,request,ports,restorePorts,client,inspectMission,inspectAttachment,calls,live,mission,current};
};

test('immutable preparation -> actual adapter receipt -> execution preflight preserves same Mission and calls zero model/GPU ports',()=>withEnv(async()=>{
  const f=await fixture(),oldBytes=await readFile(f.preparation),snapshot=await readFile(f.snapshot),oldHost=await readFile(f.previous);
  const result=await prepareMissionRecovery(f.request,f.ports),inspection=await inspectMissionRecoveryPreparation(result.file,{expectedDigest:result.sha256,...f.ports});
  assert.equal(inspection.prepared.authorization.startupApprovalInherited,false);assert.equal(inspection.prepared.authorization.executionApproval,'pending-direct-human-confirmation');
  assert.equal(inspection.prepared.authorization.userHostProofMessageId,undefined);assert.equal(inspection.prepared.authorization.scope,'fixture original scope');
  let entered,release;const ready=new Promise(resolve=>entered=resolve),hold=new Promise(resolve=>release=resolve);
  const running=restoreApprovedAttentionHost(result.file,{preparationDigest:result.sha256},{...f.restorePorts,showTui:async()=>{entered();await hold;}});
  await ready;
  try{const preflight=await preflightMissionRecovery(result.file,{expectedDigest:result.sha256,...f.ports,inspectAttachment:f.inspectAttachment,client:f.client,inspectMission:f.inspectMission});
    assert.equal(preflight.missionId,f.mission.id);assert.equal(preflight.sourceDigest,f.current.digest);assert.equal(preflight.executionStarted,false);
    assert.equal(preflight.executionApproval,'pending-direct-human-confirmation');
    const record=await json(f.record);assert.equal(record.preparationIdentity.systemSourceDigest,f.current.digest);
    assert.equal(record.preparationIdentity.recoveryPreparationDigest,result.sha256);
    assert.deepEqual(await readFile(f.preparation),oldBytes);assert.deepEqual(await readFile(f.snapshot),snapshot);assert.deepEqual(await readFile(f.previous),oldHost);
    assert.ok(!f.calls.some(c=>c.startsWith('FORBIDDEN')));assert.equal(await exists(path.join(f.root,'run-started.json')),false);
    assert.equal(await exists(path.join(f.root,'execution-clock.json')),false);
  }finally{release();await running;}
  assert.equal((await json(f.record+'.closed.json')).runtimeStopped,true);
}));

test('preparation refuses unknown differences, active owner, wrong Mission and output/lease/clock reuse without starting anything',async()=>{
  for(const change of ['unknown-diff','active','mission','output','lease','clock']){const f=await fixture();
    if(change==='unknown-diff'){f.current.entries.push({path:'package.json',sha256:'d'.repeat(64)});f.current.digest=sha256(JSON.stringify(f.current.entries));f.request.reviewedSourceDigest=f.current.digest;}
    if(change==='active')f.live.add(800004);if(change==='mission')f.request.missionId='MIS_FOREIGN';
    if(change==='output')await writeFile(f.request.outputFile,'retained');
    if(change==='lease'){await mkdir(path.join(f.code,'.operator-studio-local'));await writeFile(path.join(f.code,'.operator-studio-local/harness-execution-lease.json'),'unknown lease');}
    if(change==='clock')await writeFile(path.join(f.root,'execution-clock.json'),'original clock');
    await assert.rejects(prepareMissionRecovery(f.request,f.ports),{code:'SAME_MISSION_RECOVERY_CONFLICT'});assert.deepEqual(f.calls,[]);
  }
});

test('a second clean recovery uses a new preparation/record and preserves the same Mission and earlier evidence',()=>withEnv(async()=>{
  const f=await fixture(),snapshot=await readFile(f.snapshot),first=await prepareMissionRecovery(f.request,f.ports);
  await restoreApprovedAttentionHost(first.file,{preparationDigest:first.sha256},{...f.restorePorts,showTui:async()=>{}});
  const oldRecord=await readFile(f.record),oldPrepared=await readFile(first.file);
  const next=await prepareMissionRecovery({...f.request,previousHostFile:f.record,recordFile:path.join(f.root,'host-again.json'),
    outputFile:path.join(f.root,'recovery-again.json')},f.ports);
  await restoreApprovedAttentionHost(next.file,{preparationDigest:next.sha256},{...f.restorePorts,showTui:async()=>{}});
  assert.deepEqual(await readFile(f.record),oldRecord);assert.deepEqual(await readFile(first.file),oldPrepared);
  assert.deepEqual(await readFile(f.snapshot),snapshot);assert.ok(!f.calls.some(c=>c.startsWith('FORBIDDEN')));
}));

test('preparation digest edits and recomputed identity cannot change provider/budget/matrix/approval scope',async()=>{
  for(const change of ['digest','provider','budget','matrix','approval']){const f=await fixture(),result=await prepareMissionRecovery(f.request,f.ports),p=await json(result.file);
    if(change==='digest')p.systemSource.digest='d'.repeat(64);if(change==='provider')p.approvedProvider.model='foreign-model';
    if(change==='budget')p.budgets.missionWallMs++;if(change==='matrix')p.matrix.testSpec.correctness.atol*=10;
    if(change==='approval')p.authorization.executionApproval='approved';
    const bytes=JSON.stringify(p);await writeFile(result.file,bytes);
    const expected=change==='digest'?result.sha256:sha256(bytes);
    if(change!=='digest'){const identity=await json(result.file+'.identity.json');identity.sha256=expected;await writeFile(result.file+'.identity.json',JSON.stringify(identity));}
    await assert.rejects(inspectMissionRecoveryPreparation(result.file,{expectedDigest:expected,...f.ports}),{code:'SAME_MISSION_RECOVERY_CONFLICT'});
    assert.deepEqual(f.calls,[]);
  }
});

test('execution preflight refuses absent/changed receipts, closed/foreign owners and fake supervisor evidence',()=>withEnv(async()=>{
  const f=await fixture(),result=await prepareMissionRecovery(f.request,f.ports);let enter,release;
  const ready=new Promise(r=>enter=r),hold=new Promise(r=>release=r);
  const running=restoreApprovedAttentionHost(result.file,{preparationDigest:result.sha256},{...f.restorePorts,showTui:async()=>{enter();await hold;}});await ready;
  const receiptFile=f.record+'.recovery.json',originalReceipt=await readFile(receiptFile),originalRecord=await readFile(f.record);
  const check=()=>preflightMissionRecovery(result.file,{expectedDigest:result.sha256,...f.ports,inspectAttachment:f.inspectAttachment,client:f.client,inspectMission:f.inspectMission});
  try{
    await unlink(receiptFile);await assert.rejects(check());await writeFile(receiptFile,originalReceipt,{flag:'wx'});
    const r=JSON.parse(originalReceipt);r.bridge.startedAt='2020-01-01T00:00:00Z';await writeFile(receiptFile,JSON.stringify(r));await assert.rejects(check());await writeFile(receiptFile,originalReceipt);
    const record=JSON.parse(originalRecord);record.supervisorPreflight.fixtureOnly=true;await writeFile(f.record,JSON.stringify(record));await assert.rejects(check());await writeFile(f.record,originalRecord);
    f.live.delete(process.pid);await assert.rejects(check());f.live.add(process.pid);
    await writeFile(f.record+'.closed.json','{}',{flag:'wx'});await assert.rejects(check());await unlink(f.record+'.closed.json');
    assert.ok(!f.calls.some(c=>c.startsWith('FORBIDDEN')));
  }finally{release();await running;}
}));

test('restore and actual driver reject missing recovery digest/host before any effect',()=>withEnv(async()=>{
  const f=await fixture(),result=await prepareMissionRecovery(f.request,f.ports);
  await assert.rejects(restoreApprovedAttentionHost(result.file,{},f.restorePorts),{code:'SAME_MISSION_RECOVERY_CONFLICT'});
  // Actual live entry rejects at its repository/scope gate; never invoke a valid paid path in a CPU fixture.
  await assert.rejects(runApprovedAttention(result.file));assert.deepEqual(f.calls,[]);
  assert.equal(await exists(path.join(f.root,'run-started.json')),false);
}));
