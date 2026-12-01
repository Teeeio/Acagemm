// Explicit ordinary-terminal recovery of an unstarted, paused Mission.
// No preparation replay, provider selection, iteration command or GPU probe.
import path from 'node:path';
import net from 'node:net';
import {readFile,writeFile,access,realpath,unlink} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';
import {fileURLToPath} from 'node:url';
import {captureSource} from './batch-plan.mjs';
import {inspectIndependentExperiment} from '../../client-runtime/experiment-storage.mjs';
import {runtimeAttachmentEnvironment} from '../../tools/local-c500-tester/runtime-attachment.mjs';
import {startStableRuntimeHost} from '../../tools/local-c500-tester/stable-runtime-host.mjs';
import {approvedAttentionEnvironment,assertApprovedAttentionBootstrap,inspectApprovedAttentionSavedMission,readApprovedProvider} from './run-approved-attention.mjs';

const digest=bytes=>createHash('sha256').update(bytes).digest('hex');
const fail=(message,code='LOCAL_C500_HOST_RECOVERY_CONFLICT')=>Object.assign(new Error(message),{code});
const requireFact=(value,message)=>{if(!value)throw fail(message);};
const readJson=async file=>JSON.parse((await readFile(file,'utf8')).replace(/^\uFEFF/,''));
const absent=async file=>{try{await access(file);throw fail('A recovery output already exists; preserve it and choose a fresh record.');}catch(error){if(error.code!=='ENOENT')throw error;}};
const processAlive=pid=>{try{process.kill(pid,0);return true;}catch(error){if(error.code==='ESRCH')return false;throw fail('Process absence is unconfirmed; do not recover.');}};
const freePort=async()=>{const server=net.createServer();await new Promise((resolve,reject)=>{server.once('error',reject);server.listen(0,'127.0.0.1',resolve);});const port=server.address().port;await new Promise(resolve=>server.close(resolve));return port;};

export async function restoreApprovedAttentionHost(file,{previousHostFile,recordFile,missionId,systemSourceDigest,preparationDigest}={},
  {capture=captureSource,inspectExperiment=inspectIndependentExperiment,isAlive=processAlive,reservePort=freePort,
    startHost=startStableRuntimeHost,loadClient=()=>import('../../tools/local-c500-tester/production-api.mjs'),
    inspectMission=inspectApprovedAttentionSavedMission,
    selectProvider=readApprovedProvider,inspectRecoveryPreparation=null,recoveryPorts={},
    showTui=async({signal})=>{const {main}=await import('../../tools/local-c500-tester/tui.mjs');return main({args:[],signal});}}={}) {
  const prepared=await readJson(path.resolve(file));
  let binding=null;
  if(prepared.recoveryPreparation){
    inspectRecoveryPreparation||=(await import('./same-mission-recovery.mjs')).inspectMissionRecoveryPreparation;
    binding=await inspectRecoveryPreparation(file,{expectedDigest:preparationDigest,capture,inspectExperiment,isAlive,...recoveryPorts});
    const meta=prepared.recoveryPreparation;
    for(const [given,expected]of [[previousHostFile,meta.previousHostFile],[recordFile,meta.recordFile],[missionId,meta.missionId],
      [systemSourceDigest,prepared.systemSource.digest]])requireFact(given===undefined||given===expected,'Recovery arguments differ from the pinned preparation.');
    previousHostFile=meta.previousHostFile;recordFile=meta.recordFile;missionId=meta.missionId;systemSourceDigest=prepared.systemSource.digest;
  }else requireFact(preparationDigest===undefined,'A recovery digest requires an immutable same-Mission preparation.');
  requireFact(typeof missionId==='string'&&missionId&&typeof previousHostFile==='string'&&typeof recordFile==='string',
    'Explicit existing Mission, previous host and fresh record are required.');
  requireFact(/^[a-f0-9]{64}$/.test(systemSourceDigest||''),'An explicit reviewed current source digest is required.');
  requireFact(prepared.schemaVersion==='acagemm.stable-attention/v1','Unsupported preparation.');
  const root=await realpath(prepared.rootDir),previous=await realpath(previousHostFile),output=path.resolve(recordFile);
  requireFact((await realpath(path.dirname(output)))===root&&path.dirname(previous)===root&&output!==previous,
    'Host records must be distinct files directly inside the existing experiment.');
  for(const suffix of ['','.closed.json','.lifecycle.jsonl','.recovery.json'])await absent(output+suffix);
  await absent(path.join(root,'run-started.json'));
  const source=await capture();requireFact(source.digest===systemSourceDigest,'Current source differs from the reviewed recovery digest.');
  const experiment=await inspectExperiment(prepared);assertApprovedAttentionBootstrap(prepared,experiment);
  const previousBytes=await readFile(previous),old=JSON.parse(previousBytes.toString('utf8'));
  runtimeAttachmentEnvironment(old); // Validate allowlisted local connection identity, never connect or adopt it.
  requireFact((await realpath(old.testerHome))===root&&old.preparationIdentity?.experimentId===prepared.experimentId
    &&old.preparationIdentity?.manifestDigest===prepared.manifestDigest
    &&(old.preparationIdentity?.systemSourceDigest===(binding?binding.original.value.systemSource.digest:prepared.systemSource.digest)
      ||(binding&&old.preparationIdentity?.originalPreparationDigest===binding.prepared.recoveryPreparation.originalPreparationDigest)),
    'Previous host does not belong to this preparation.');
  const closedBytes=await readFile(previous+'.closed.json'),closed=JSON.parse(closedBytes.toString('utf8'));
  requireFact(closed.runtimeStopped===true&&closed.ownership==='original-manual-TUI'&&Number.isFinite(Date.parse(closed.closedAt)),
    'Previous host release is unknown; inspect it rather than replaying startup.');
  const snapshotFile=path.join(root,'data/mock-db.json');
  const inspectOffline=async()=>{
    for(const pid of [old.bridge.ownerPid,old.bridge.pid])requireFact(!await isAlive(pid),'Previous host or Runtime is still alive.');
    const pidFile=path.join(root,'runtime/operator-studio.pid');
    try{const pid=Number((await readFile(pidFile,'utf8')).trim());requireFact(Number.isSafeInteger(pid)&&pid>0,'Runtime PID record is invalid.');
      requireFact(!await isAlive(pid),'Another Runtime is still alive in this experiment.');}catch(error){if(error.code!=='ENOENT')throw error;}
    const bytes=await readFile(snapshotFile),state=JSON.parse(bytes.toString('utf8'));
    const mission=state.missions?.find(value=>value.id===missionId);
    requireFact(state.activeMissionId===missionId&&state.missions?.length===1&&mission?.executionMode==='generate-only'
      &&[state,mission].every(item=>item.missionPaused===true&&item.agent?.status==='idle'&&item.agent.runId===null
        &&item.missionBudgetStartedAt===null&&(item.runHistory||[]).length===0
        &&(item.candidateEvaluations||[]).length===0&&(item.runtimeEvents||[]).length===0),
      'Existing Mission must be the sole active, paused and unstarted Mission; recovery never changes its state.');
    return digest(bytes);
  };
  const snapshotDigest=await inspectOffline();
  const lock=path.join(root,'runtime/host-recovery.lock'),lockBytes=JSON.stringify({ownerPid:process.pid,nonce:randomUUID(),recordFile:output,missionId});
  await writeFile(lock,lockBytes,{flag:'wx'}); // Serialize recovery owners across fresh record names; uncertain exits retain the lock.
  let runtimeAttempted=false;
  const savedEnvironment={...process.env};
  try {
    for(const key of ['OPERATOR_RUNTIME_CONNECTION_MODE','NODE_OPTIONS','OPERATOR_APPCONTAINER_PLAN_FILE'])
      requireFact(!process.env[key],`${key} conflicts with ordinary-terminal recovery.`);
    Object.assign(process.env,approvedAttentionEnvironment(prepared,experiment,await reservePort()),{OPERATOR_AUTO_TICK:'0'});
    const recovery={mode:'paused-host-only',missionId,previousHostFile:previous,previousHostDigest:digest(previousBytes),
      previousClosedDigest:digest(closedBytes),savedSnapshotDigest:snapshotDigest,systemSourceDigest:source.digest,
      originalPreparedSourceDigest:binding?binding.original.value.systemSource.digest:prepared.systemSource.digest,
      sourceChanged:source.digest!==(binding?binding.original.value.systemSource.digest:prepared.systemSource.digest),
      ...(binding?{preparationDigest,preparationFile:path.resolve(file),originalPreparationDigest:prepared.recoveryPreparation.originalPreparationDigest}:{}),
      executionAdmission:false,autoTick:false};
    const preparationIdentity=binding?{experimentId:prepared.experimentId,manifestDigest:prepared.manifestDigest,
      systemSourceDigest:prepared.systemSource.digest,recoveryPreparationDigest:preparationDigest,
      recoveryPreparationFile:path.resolve(file),originalPreparationDigest:prepared.recoveryPreparation.originalPreparationDigest,recovery}
      :{...old.preparationIdentity,recovery};
    return await startHost({recordFile:output,preparationIdentity,loadClient,
      beforeRuntime:async()=>{
        requireFact((await capture()).digest===systemSourceDigest,'Source changed before recovery startup.');
        requireFact(await inspectOffline()===snapshotDigest,'Saved Mission changed before recovery startup.');
        if(binding){
          await inspectRecoveryPreparation(file,{expectedDigest:preparationDigest,requireFreshRecord:false,capture,inspectExperiment,isAlive,...recoveryPorts});
          recovery.providerSelection=await selectProvider(prepared); // Same registered provider, only after strict CPU admission.
          requireFact(recovery.providerSelection?.host===prepared.approvedProvider.serviceHost
            &&recovery.providerSelection?.model===prepared.approvedProvider.model,'Recovered provider selection differs.');
        }
        runtimeAttempted=true;
      },
      showTui:async({signal})=>{
        const client=await loadClient();
        const admitted=await inspectMission({client,experiment,prepared,savedMissionId:missionId});
        requireFact(admitted.missionId===missionId&&admitted.mission.missionPaused===true,'Recovered Mission identity or pause state changed.');
        const hostRecord=binding?await readJson(output):null;
        await writeFile(output+'.recovery.json',JSON.stringify({schemaVersion:'acagemm.paused-host-recovery/v1',...recovery,
          ...(binding?{bridge:hostRecord.bridge}:{}),
          verifiedAt:new Date().toISOString(),missionPaused:true,generationRuns:0,formalTests:0,modelStarts:0,gpuTasks:0,
          configuredThrough:'existing read-only Production API',physicalHumanTUIObservation:false},null,2)+'\n',{flag:'wx'});
        console.log(JSON.stringify({phase:'existing_Mission_recovered_paused',missionId,recordFile:output,modelStarts:0,gpuTasks:0,
          executionAdmission:false,instruction:'Keep this owner terminal open. Recovery does not authorize iteration; inspect current source and obtain direct execution approval separately.'}));
        return showTui({signal});
      }});
  } finally {
    for(const key of Object.keys(process.env))if(!Object.hasOwn(savedEnvironment,key))delete process.env[key];
    Object.assign(process.env,savedEnvironment);
    let released=!runtimeAttempted;
    if(!released){try{released=(await readJson(output+'.closed.json')).runtimeStopped===true;}catch{/* Unknown release keeps the recovery reservation. */}}
    if(released){requireFact((await readFile(lock,'utf8'))===lockBytes,'Recovery reservation changed; preserve it.');await unlink(lock);}
  }
}

if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  const args=process.argv.slice(2);
  if(args.length===3&&args[1]==='--preparation-digest')await restoreApprovedAttentionHost(args[0],{preparationDigest:args[2]});
  else if(args.length!==9||args[1]!=='--previous-host'||args[3]!=='--mission'||args[5]!=='--record'||args[7]!=='--source-digest')
    throw new Error('Usage: restore-approved-attention-host.mjs <preparation.json> --previous-host <closed-host.json> --mission <saved-id> --record <fresh-host.json> --source-digest <reviewed-current-sha256>');
  else await restoreApprovedAttentionHost(args[0],{previousHostFile:args[2],missionId:args[4],recordFile:args[6],systemSourceDigest:args[8]});
}
