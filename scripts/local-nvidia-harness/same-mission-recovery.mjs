// Immutable, CPU-only preparation and GET-only recovery admission.
// These digests pin reviewed bytes; they are not authentication or startup approval.
import path from 'node:path';
import {readFile,writeFile,access,realpath} from 'node:fs/promises';
import {isDeepStrictEqual} from 'node:util';
import {fileURLToPath} from 'node:url';
import {captureSource,repository,sha256} from './batch-plan.mjs';
import {inspectIndependentExperiment} from '../../client-runtime/experiment-storage.mjs';
import {semanticSourceDigest} from '../../client-runtime/semantic-snapshot.mjs';
import {inspectRuntimeAttachment} from '../../tools/local-c500-tester/runtime-attachment.mjs';
import {assertApprovedAttentionBootstrap,assertApprovedAttentionMatrix,inspectApprovedAttentionSavedMission} from './run-approved-attention.mjs';

export const RECOVERY_PREPARATION_SCHEMA='acagemm.same-mission-recovery/v1';
// Scope of this reviewed repair only, not a general source-change permission.
export const RECOVERY_CHANGE_PATHS=Object.freeze([
  'scripts/local-nvidia-harness/README.md','scripts/local-nvidia-harness/run-approved-attention.mjs',
  'scripts/local-nvidia-harness/start-approved-attention-host.mjs','scripts/local-nvidia-harness/restore-approved-attention-host.mjs',
  'scripts/local-nvidia-harness/same-mission-recovery.mjs','tests/README.md',
  'tests/stable-runtime-host-recovery-test.mjs','tests/same-mission-recovery-test.mjs',
  'tools/local-c500-tester/README.md','tools/local-c500-tester/stable-runtime-host.mjs','tools/local-c500-tester/tui.mjs',
  'tools/local-c500-tester/app.mjs']);
const fail=message=>Object.assign(new Error(message),{code:'SAME_MISSION_RECOVERY_CONFLICT'});
const requireFact=(value,message)=>{if(!value)throw fail(message);};
const bytesJson=async file=>{const bytes=await readFile(file);return{bytes,value:JSON.parse(bytes.toString('utf8'))};};
const encode=value=>JSON.stringify(value,null,2)+'\n';
const absent=async file=>{try{await access(file);throw fail('Existing evidence or execution reservation must be inspected, never overwritten: '+file);}catch(error){if(error.code!=='ENOENT')throw error;}};
const alive=pid=>{try{process.kill(pid,0);return true;}catch(error){if(error.code==='ESRCH')return false;throw fail('Process absence is unknown.');}};
const delta=(original,current)=>{
  const before=new Map(original.entries.map(e=>[e.path,e.sha256])),after=new Map(current.entries.map(e=>[e.path,e.sha256]));
  return [...new Set([...before.keys(),...after.keys()])].sort().filter(p=>before.get(p)!==after.get(p)).map(p=>({path:p,
    kind:!before.has(p)?'added':!after.has(p)?'removed':'modified',beforeSha256:before.get(p)||null,afterSha256:after.get(p)||null}));
};
const authorization=original=>({scope:original.authorization?.scope||null,sourceThreadId:original.authorization?.sourceThreadId||null,
  originalAuthorizationDigest:sha256(JSON.stringify(original.authorization)),startupApprovalInherited:false,
  executionApproval:'pending-direct-human-confirmation'});
const preserved=value=>{const copy=structuredClone(value);for(const key of ['systemSource','createdAt','authorization','recoveryPreparation'])delete copy[key];return copy;};
const leaseAbsent=async repo=>{for(const f of ['harness-execution-lease.json','harness-execution-claim.json'])await absent(path.join(repo,'.operator-studio-local',f));};

async function verifyBase({originalPreparationFile,previousHostFile,missionId,recordFile},
  {inspectExperiment=inspectIndependentExperiment,isAlive=alive,repositoryRoot=repository,requireFreshRecord=true,allowedRuntimePid=null}={}) {
  const originalFile=await realpath(originalPreparationFile),original=await bytesJson(originalFile),root=await realpath(original.value.rootDir);
  const previousFile=await realpath(previousHostFile),previous=await bytesJson(previousFile),closed=await bytesJson(previousFile+'.closed.json');
  const output=path.resolve(recordFile);
  requireFact(path.dirname(originalFile)===root&&path.dirname(previousFile)===root&&(await realpath(path.dirname(output)))===root
    &&output!==previousFile,'Preparation/host records must belong to the same existing experiment.');
  requireFact(original.value.schemaVersion==='acagemm.stable-attention/v1'&&/^[a-f0-9]{64}$/.test(original.value.systemSource?.digest||''),
    'Unsupported original preparation.');
  requireFact(sha256(JSON.stringify(original.value.systemSource.entries))===original.value.systemSource.digest,'Original source snapshot digest changed.');
  requireFact(closed.value.runtimeStopped===true&&closed.value.ownership==='original-manual-TUI'&&Number.isFinite(Date.parse(closed.value.closedAt)),
    'Previous host release is not confirmed.');
  const host=previous.value;
  requireFact(path.resolve(host.testerHome)===root&&host.preparationIdentity?.experimentId===original.value.experimentId
    &&host.preparationIdentity?.manifestDigest===original.value.manifestDigest
    &&(host.preparationIdentity?.systemSourceDigest===original.value.systemSource.digest
      ||host.preparationIdentity?.originalPreparationDigest===sha256(original.bytes)), 'Previous host preparation lineage differs.');
  const {runtimeAttachmentEnvironment}=await import('../../tools/local-c500-tester/runtime-attachment.mjs');runtimeAttachmentEnvironment(host);
  for(const pid of [host.bridge.ownerPid,host.bridge.pid])requireFact(!await isAlive(pid),'Previous owner/Runtime is still active.');
  try{const pid=Number((await readFile(path.join(root,'runtime/operator-studio.pid'),'utf8')).trim());
    requireFact(Number.isSafeInteger(pid)&&pid>0&&(pid===allowedRuntimePid||!await isAlive(pid)),
      'Another Runtime is active or its PID is unknown.');}catch(error){if(error.code!=='ENOENT')throw error;}
  if(requireFreshRecord){for(const suffix of ['','.closed.json','.lifecycle.jsonl','.recovery.json'])await absent(output+suffix);
    await absent(path.join(root,'runtime/host-recovery.lock'));}
  for(const file of ['run-started.json','execution-clock.json'])await absent(path.join(root,file));
  await leaseAbsent(repositoryRoot);
  const snapshot=await bytesJson(path.join(root,'data/mock-db.json')),state=snapshot.value,mission=state.missions?.find(m=>m.id===missionId);
  requireFact(state.activeMissionId===missionId&&state.missions?.length===1&&mission?.executionMode==='generate-only'
    &&[state,mission].every(m=>m.missionPaused===true&&m.agent?.status==='idle'&&m.agent.runId===null
      &&m.missionBudgetStartedAt===null&&(m.runHistory||[]).length===0&&(m.candidateEvaluations||[]).length===0
      &&(m.runtimeEvents||[]).length===0),'Saved Mission must remain the same paused, unstarted Mission.');
  const experiment=await inspectExperiment(original.value);assertApprovedAttentionBootstrap(original.value,experiment);
  assertApprovedAttentionMatrix(mission.testMatrix,original.value.matrix);
  requireFact(mission.missionBudgetMs===original.value.budgets.missionWallMs&&mission.goal===experiment.manifest.configuration.specification.goal,
    'Saved Mission budget or goal changed.');
  requireFact(mission.experiment?.manifestDigest==='sha256:'+original.value.manifestDigest
    &&mission.experiment?.memory?.storageExperimentId===original.value.experimentId,'Saved Mission experiment identity changed.');
  requireFact(path.resolve(mission.repository).startsWith(root+path.sep),'Candidate repository escaped the existing experiment.');
  requireFact(isDeepStrictEqual(mission.sourcePolicy?.sourceFiles,experiment.manifest.configuration.specification.sourceFiles),
    'Saved candidate/oracle edit boundaries changed.');
  for(const source of experiment.manifest.sources){requireFact(sha256(await readFile(path.join(experiment.inputDir,source.path)))===source.sha256
      &&sha256(await readFile(path.join(mission.repository,source.path)))===source.sha256,'Frozen oracle/candidate source changed.');}
  const baseline=experiment.manifest.sources.find(s=>s.path===experiment.manifest.configuration.specification.baselineFile);
  const runPy=mission.baseline?.materializer?.result?.runPy;
  requireFact(baseline&&typeof runPy==='string'&&sha256(runPy)===baseline.sha256
    &&mission.semanticSnapshot?.correctnessContract?.oracleDigest===semanticSourceDigest(runPy)
    &&mission.semanticSnapshot?.benchmarkContract?.baselineDigest===semanticSourceDigest(runPy),'Saved independent reference binding changed.');
  if(original.value.tuiIntake){requireFact(sha256(await readFile(original.value.tuiIntake.file))===original.value.tuiIntake.sha256
      &&path.resolve(mission.baseline?.source?.originalRepository||'')===path.resolve(original.value.tuiIntake.sourceRoot),
      'Original saved Mission intake/source identity changed.');}
  return{originalFile,original,root,previousFile,previous,closed,output,snapshot,mission,experiment};
}

export async function prepareMissionRecovery(request,{capture=captureSource,repositoryRoot=repository,...ports}={}) {
  const base=await verifyBase(request,{repositoryRoot,...ports}),file=path.resolve(request.outputFile);
  requireFact((await realpath(path.dirname(file)))===base.root&&file!==base.originalFile,'Use a fresh preparation file in the same experiment.');
  for(const suffix of ['','.identity.json','.source-review.json'])await absent(file+suffix);
  const current=await capture();requireFact(current.digest===request.reviewedSourceDigest&&sha256(JSON.stringify(current.entries))===current.digest,
    'Current source differs from the explicitly reviewed source digest.');
  const changes=delta(base.original.value.systemSource,current);requireFact(changes.length>0&&changes.every(c=>c.kind!=='removed'&&RECOVERY_CHANGE_PATHS.includes(c.path)),
    'Unknown source difference or deletion; return it for review instead of rebinding.');
  const completeChanges=[];
  for(const change of changes){
    const after=await readFile(path.join(repositoryRoot,change.path));requireFact(sha256(after)===change.afterSha256,'Source changed while preparing review.');
    let before=null;
    if(change.kind==='modified'){const originalPath=request.originalFiles?.[change.path];requireFact(typeof originalPath==='string','Original bytes are required for every modified source.');
      const originalFile=await realpath(originalPath);requireFact(originalFile.startsWith(path.resolve(repositoryRoot)+path.sep),'Original source review escaped this repository.');
      const bytes=await readFile(originalFile);requireFact(sha256(bytes)===change.beforeSha256,'Retained original bytes do not match original preparation.');before=bytes.toString('utf8');}
    completeChanges.push({...change,beforeText:before,afterText:after.toString('utf8')});
  }
  const review={schemaVersion:'acagemm.recovery-source-review/v1',originalPreparationDigest:sha256(base.original.bytes),
    originalSourceDigest:base.original.value.systemSource.digest,currentSourceDigest:current.digest,changes:completeChanges,
    executionApproval:false,scope:'same-Mission source repair only'};
  const reviewBytes=encode(review),meta={schemaVersion:RECOVERY_PREPARATION_SCHEMA,originalPreparationFile:base.originalFile,
    originalPreparationDigest:sha256(base.original.bytes),previousHostFile:base.previousFile,previousHostDigest:sha256(base.previous.bytes),
    previousClosedDigest:sha256(base.closed.bytes),missionId:request.missionId,savedSnapshotDigest:sha256(base.snapshot.bytes),
    recordFile:base.output,sourceReviewFile:file+'.source-review.json',sourceReviewDigest:sha256(reviewBytes),sourceDelta:changes};
  const prepared={...base.original.value,systemSource:current,createdAt:new Date().toISOString(),authorization:authorization(base.original.value),recoveryPreparation:meta};
  const preparedBytes=encode(prepared),digest=sha256(preparedBytes);
  requireFact((await capture()).digest===current.digest,'Source changed during recovery preparation.');
  await writeFile(meta.sourceReviewFile,reviewBytes,{flag:'wx'});await writeFile(file,preparedBytes,{flag:'wx'});
  await writeFile(file+'.identity.json',encode({schemaVersion:RECOVERY_PREPARATION_SCHEMA,sha256:digest,sourceReviewDigest:meta.sourceReviewDigest}),{flag:'wx'});
  return{file,sha256:digest,systemSourceDigest:current.digest,missionId:request.missionId,recordFile:base.output,
    sourceChanges:changes.length,executionApproval:'pending-direct-human-confirmation',modelStarts:0,gpuTasks:0};
}

export async function inspectMissionRecoveryPreparation(file,{expectedDigest,requireFreshRecord=true,capture=captureSource,
  repositoryRoot=repository,...ports}={}) {
  requireFact(/^[a-f0-9]{64}$/.test(expectedDigest||''),'Explicit reviewed preparation digest is required.');
  file=path.resolve(file);const prepared=await bytesJson(file),value=prepared.value,meta=value.recoveryPreparation;
  requireFact(sha256(prepared.bytes)===expectedDigest&&meta?.schemaVersion===RECOVERY_PREPARATION_SCHEMA,'Preparation bytes/digest or schema changed.');
  requireFact(isDeepStrictEqual(Object.keys(meta).sort(),['schemaVersion','originalPreparationFile','originalPreparationDigest',
    'previousHostFile','previousHostDigest','previousClosedDigest','missionId','savedSnapshotDigest','recordFile',
    'sourceReviewFile','sourceReviewDigest','sourceDelta'].sort()),'Unknown recovery preparation field.');
  const identity=await bytesJson(file+'.identity.json');requireFact(identity.value.sha256===expectedDigest
    &&identity.value.sourceReviewDigest===meta.sourceReviewDigest,'Recovery identity sidecar changed.');
  const base=await verifyBase(meta,{requireFreshRecord,repositoryRoot,...ports});
  requireFact(path.dirname(file)===base.root&&file!==base.originalFile&&sha256(base.original.bytes)===meta.originalPreparationDigest
    &&sha256(base.previous.bytes)===meta.previousHostDigest&&sha256(base.closed.bytes)===meta.previousClosedDigest
    &&sha256(base.snapshot.bytes)===meta.savedSnapshotDigest,'Original preparation, host evidence or saved Mission bytes changed.');
  requireFact(isDeepStrictEqual(preserved(value),preserved(base.original.value))&&isDeepStrictEqual(value.authorization,authorization(base.original.value)),
    'Original Mission/provider/budgets/matrix/oracle/approval scope changed.');
  const current=await capture();requireFact(sha256(JSON.stringify(value.systemSource.entries))===value.systemSource.digest
    &&isDeepStrictEqual(current,value.systemSource),'Current source snapshot differs from the prepared exact bytes.');
  const changes=delta(base.original.value.systemSource,current);requireFact(isDeepStrictEqual(meta.sourceDelta,changes)
    &&changes.length>0&&changes.every(c=>c.kind!=='removed'&&RECOVERY_CHANGE_PATHS.includes(c.path)),'Unknown or edited source delta.');
  requireFact(path.resolve(meta.sourceReviewFile)===file+'.source-review.json','Source review path changed.');
  const review=await bytesJson(meta.sourceReviewFile);requireFact(sha256(review.bytes)===meta.sourceReviewDigest
    &&review.value.schemaVersion==='acagemm.recovery-source-review/v1'
    &&review.value.originalPreparationDigest===meta.originalPreparationDigest&&review.value.originalSourceDigest===base.original.value.systemSource.digest
    &&review.value.currentSourceDigest===current.digest&&review.value.executionApproval===false
    &&review.value.changes.length===changes.length,'Source review identity changed.');
  for(let i=0;i<changes.length;i++){const reviewed=review.value.changes[i],change=changes[i];
    requireFact(isDeepStrictEqual({...reviewed,beforeText:undefined,afterText:undefined},{...change,beforeText:undefined,afterText:undefined})
      &&sha256(reviewed.afterText)===change.afterSha256
      &&(change.kind==='added'?reviewed.beforeText===null:sha256(reviewed.beforeText)===change.beforeSha256),'Full before/after source review changed.');}
  return{file,sha256:expectedDigest,prepared:value,...base};
}

export async function preflightMissionRecovery(file,{expectedDigest,attachment=null,client=null,inspectAttachment=inspectRuntimeAttachment,
  inspectMission=inspectApprovedAttentionSavedMission,isAlive=alive,repositoryRoot=repository,...ports}={}) {
  // The original Runtime PID file now names the new owner; verifyBase still checks
  // old owner absence, while actual new owner identity is checked below.
  const pinned=await bytesJson(path.resolve(file));requireFact(sha256(pinned.bytes)===expectedDigest
    &&pinned.value.recoveryPreparation?.schemaVersion===RECOVERY_PREPARATION_SCHEMA,'Pinned recovery preparation changed.');
  const hostFile=pinned.value.recoveryPreparation.recordFile;
  await absent(hostFile+'.closed.json');
  attachment||=await inspectAttachment(hostFile);const record=attachment.record,bridge=record.bridge;
  const base=await inspectMissionRecoveryPreparation(file,{expectedDigest,requireFreshRecord:false,repositoryRoot,
    isAlive,...ports,allowedRuntimePid:bridge.pid});
  const meta=base.prepared.recoveryPreparation;
  requireFact(await isAlive(bridge.ownerPid)&&await isAlive(bridge.pid),'Recovered owner/Runtime is absent or unknown.');
  requireFact(path.resolve(record.testerHome)===base.root&&record.mock===false&&record.simulation===false
    &&record.backendKind==='local-shared-gpu'&&record.runtimeMode==='claude-code'
    &&bridge.experimentIsolation?.manifestDigest===base.prepared.manifestDigest
    &&record.preparationIdentity?.experimentId===base.prepared.experimentId
    &&record.preparationIdentity?.manifestDigest===base.prepared.manifestDigest
    &&record.preparationIdentity?.systemSourceDigest===base.prepared.systemSource.digest
    &&record.preparationIdentity?.recoveryPreparationDigest===expectedDigest
    &&record.preparationIdentity?.originalPreparationDigest===meta.originalPreparationDigest,'Recovered host preparation/source identity differs.');
  requireFact(record.supervisorPreflight?.fixtureOnly!==true&&record.supervisorPreflight?.ready===true&&record.supervisorPreflight.supervisionRequired===true
    &&record.supervisorPreflight.supervision?.outsideInheritedJobs===true&&record.supervisorPreflight.supervision?.checkedBeforeResume===true,
    'Recovered host lacks strict CPU bootstrap admission.');
  for(const [key,value]of Object.entries({OPERATOR_REQUIRE_INDEPENDENT_SUPERVISOR:'1',OPERATOR_PROCESS_BOUNDARY:'shared-host',
    OPERATOR_MAIN_AGENT_BUDGET_MS:String(base.prepared.budgets.mainAgentMs),OPERATOR_MAIN_AGENT_STALL_MS:String(base.prepared.budgets.stallMs),
    OPERATOR_LOCAL_C500_TIMEOUT_SECONDS:String(base.prepared.budgets.gpuTaskSeconds)}))
    requireFact(record.connectionConfiguration?.[key]===value,'Recovered host execution boundary/budget differs: '+key);
  const reservation=(await bytesJson(path.join(base.root,'runtime/host-recovery.lock'))).value;
  requireFact(reservation.ownerPid===bridge.ownerPid&&path.resolve(reservation.recordFile)===hostFile
    &&reservation.missionId===meta.missionId,'Recovered owner reservation differs.');
  const receipt=await bytesJson(hostFile+'.recovery.json'),r=receipt.value;
  requireFact(r.preparationDigest===expectedDigest&&r.missionId===meta.missionId&&r.missionPaused===true
    &&r.systemSourceDigest===base.prepared.systemSource.digest&&r.originalPreparedSourceDigest===base.original.value.systemSource.digest
    &&r.previousHostDigest===meta.previousHostDigest&&r.previousClosedDigest===meta.previousClosedDigest
    &&r.savedSnapshotDigest===meta.savedSnapshotDigest&&isDeepStrictEqual(r.bridge,bridge)
    &&r.modelStarts===0&&r.gpuTasks===0&&r.executionAdmission===false&&r.autoTick===false
    &&r.providerSelection?.host===base.prepared.approvedProvider.serviceHost&&r.providerSelection?.model===base.prepared.approvedProvider.model,
    'Missing or changed actual recovered-host/Mission receipt.');
  const lifecycle=(await readFile(hostFile+'.lifecycle.jsonl','utf8')).trim().split('\n').map(JSON.parse);
  requireFact(lifecycle[0]?.event==='host_ready'&&lifecycle[0].ownerPid===bridge.ownerPid&&lifecycle[0].runtimePid===bridge.pid
    &&!lifecycle.some(e=>['exit_requested','signal_received','process_exit_observed','host_cleanup_finished'].includes(e.event)),
    'Recovered host did not remain ready.');
  if(!client){const before={...process.env};try{Object.assign(process.env,attachment.environment);
      client=await import('../../tools/local-c500-tester/production-api.mjs');
      const admitted=await inspectMission({client,experiment:base.experiment,prepared:base.prepared,savedMissionId:meta.missionId});
      requireFact(admitted.missionId===meta.missionId,'Actual Mission readback differs.');
    }finally{for(const key of Object.keys(process.env))if(!Object.hasOwn(before,key))delete process.env[key];Object.assign(process.env,before);}}
  else{const admitted=await inspectMission({client,experiment:base.experiment,prepared:base.prepared,savedMissionId:meta.missionId});
    requireFact(admitted.missionId===meta.missionId,'Actual Mission readback differs.');}
  return{schemaVersion:'acagemm.recovery-execution-preflight/v1',preparationDigest:expectedDigest,missionId:meta.missionId,
    hostFile,bridge,sourceDigest:base.prepared.systemSource.digest,sourceLineageVerified:true,readBackVerified:true,
    executionApproval:'pending-direct-human-confirmation',executionStarted:false,modelStarts:0,gpuTasks:0};
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2);
  if(args[0]==='--prepare'&&args.length===2)console.log(JSON.stringify(await prepareMissionRecovery((await bytesJson(path.resolve(args[1]))).value)));
  else if(args[0]==='--preflight'&&args.length===4&&args[2]==='--digest')console.log(JSON.stringify(await preflightMissionRecovery(args[1],{expectedDigest:args[3]})));
  else throw new Error('Usage: same-mission-recovery.mjs --prepare <request.json> | --preflight <new-preparation.json> --digest <reviewed-sha256>');
}
