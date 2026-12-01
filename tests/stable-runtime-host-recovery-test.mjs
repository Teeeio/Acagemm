// Injected CPU lifecycle ports only: no real host, provider, credential or GPU start.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {EventEmitter} from 'node:events';
import {mkdir,mkdtemp,readFile,writeFile,access} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {startStableRuntimeHost} from '../tools/local-c500-tester/stable-runtime-host.mjs';
import {restoreApprovedAttentionHost} from '../scripts/local-nvidia-harness/restore-approved-attention-host.mjs';
import {APPROVED_ATTENTION_BUDGETS} from '../scripts/local-nvidia-harness/run-approved-attention.mjs';
import {buildTask} from '../scripts/local-nvidia-harness/tasks.mjs';
import {normalizeMissionTestMatrix} from '../client-runtime/test-spec.mjs';
import {main as tuiMain} from '../tools/local-c500-tester/tui.mjs';

const root=fileURLToPath(new URL('../',import.meta.url)),base=path.join(root,'.tmp-real-agent/stable-host-recovery-test');
await mkdir(base,{recursive:true});
const exists=file=>access(file).then(()=>true,()=>false);
const json=async file=>JSON.parse(await readFile(file,'utf8'));
const admission={ready:true,supervisionRequired:true,supervision:{outsideInheritedJobs:true,checkedBeforeResume:true},fixtureOnly:true};
const sourceDigest='a'.repeat(64),originalSource='b'.repeat(64);
const snapshotOf=mission=>({...mission,activeMissionId:mission.id,missions:[mission]});
const health=home=>({service:'operator-studio-client-runtime',__bridge:{pid:800001,ownerPid:process.pid,port:4285,
  startedAt:new Date().toISOString(),runtimeDir:path.join(home,'runtime'),dataDir:path.join(home,'data')},
  testBackend:{kind:'local-shared-gpu',mock:false,simulation:false},runtime:{mode:'claude-code'}});
const withEnvironment=async run=>{const before={...process.env};delete process.env.OPERATOR_RUNTIME_CONNECTION_MODE;
  try{return await run();}finally{for(const key of Object.keys(process.env))if(!Object.hasOwn(before,key))delete process.env[key];Object.assign(process.env,before);}};

for(const kind of ['normal-return','exception','captured-signal'])test(`host records ${kind} and releases only its owned Runtime`,()=>withEnvironment(async()=>{
  const home=await mkdtemp(path.join(base,'exit-')),recordFile=path.join(home,'host.json'),events=new EventEmitter();let stops=0;
  const failure=Object.assign(new Error('private diagnostic must not enter the lifecycle log'),{code:'FIXTURE_UI_FAILURE'});
  const options={recordFile,processEvents:events,preflight:async()=>admission,
    loadClient:async()=>({testerHome:home,ensureProductionRuntime:async()=>health(home),stopProductionRuntime:async()=>{stops++;return true;}}),
    showTui:async({signal})=>{if(kind==='exception')throw failure;if(kind==='captured-signal'){events.emit('SIGTERM');assert.equal(signal.aborted,true);}}};
  if(kind==='exception')await assert.rejects(startStableRuntimeHost(options),error=>error===failure);else await startStableRuntimeHost(options);
  const closed=await json(recordFile+'.closed.json');assert.equal(closed.exitReason.kind,kind);assert.equal(closed.runtimeStopped,true);assert.equal(stops,1);
  if(kind==='captured-signal'){assert.equal(closed.exitReason.signal,'SIGTERM');assert.equal(events.exitCode,143);}
  const log=await readFile(recordFile+'.lifecycle.jsonl','utf8');assert.ok(!log.includes('private diagnostic'));
  if(kind==='captured-signal')assert.ok(log.includes('signal_received'));
  assert.ok(log.includes('host_cleanup_finished'));assert.equal(events.listenerCount('SIGTERM'),0);assert.equal(events.listenerCount('exit'),0);
}));

test('cleanup failure remains unconfirmed and exit without a known trigger records unknown',()=>withEnvironment(async()=>{
  const home=await mkdtemp(path.join(base,'unknown-')),recordFile=path.join(home,'host.json'),events=new EventEmitter();
  await assert.rejects(startStableRuntimeHost({recordFile,processEvents:events,preflight:async()=>admission,
    loadClient:async()=>({testerHome:home,ensureProductionRuntime:async()=>health(home),stopProductionRuntime:async()=>{throw Object.assign(Error('stop failed'),{code:'FIXTURE_STOP_FAILURE'});}}),
    showTui:async()=>events.emit('exit',77)}),{code:'FIXTURE_STOP_FAILURE'});
  const observed=(await readFile(recordFile+'.lifecycle.jsonl','utf8')).trim().split('\n').map(JSON.parse).find(e=>e.event==='process_exit_observed');
  assert.equal(observed.exitReason.kind,'unknown');assert.equal(observed.cleanupConfirmed,false);
  const closed=await json(recordFile+'.closed.json');assert.equal(closed.runtimeStopped,false);assert.equal(closed.cleanupErrorCode,'FIXTURE_STOP_FAILURE');
}));

test('captured host signal unmounts the existing TUI without a workflow command',async()=>{
  const controller=new AbortController();let unmounts=0,stops=0,resolveExit;
  const exit=new Promise(resolve=>resolveExit=resolve),stdout={write(){},isTTY:false};
  await tuiMain({signal:controller.signal,stdout,args:[],services:{ensureProductionRuntime:async()=>{},stopProductionRuntime:async()=>{stops++;}},
    renderApp:()=>{queueMicrotask(()=>controller.abort());return{unmount(){unmounts++;resolveExit();},waitUntilExit:()=>exit};}});
  assert.equal(unmounts,1);assert.equal(stops,1);
});

const fixture=async()=>{
  const home=await mkdtemp(path.join(base,'restore-'));await mkdir(path.join(home,'runtime'));await mkdir(path.join(home,'data'));
  const {specification}=await buildTask('OP20',path.join(home,'input'));
  specification.missionBudgetMs=1500000;
  const matrix=normalizeMissionTestMatrix(specification.testMatrix),mission={id:'MIS_CPU_RECOVERY',missionPaused:true,executionMode:'generate-only',
    agent:{status:'idle',runId:null},missionBudgetStartedAt:null,runHistory:[],candidateEvaluations:[],runtimeEvents:[]};
  const prepared={schemaVersion:'acagemm.stable-attention/v1',rootDir:home,experimentId:'cpu-recovery',manifestDigest:'c'.repeat(64),
    systemSource:{digest:originalSource},taskId:'OP20',matrix,budgets:APPROVED_ATTENTION_BUDGETS,
    approvedProvider:{providerId:'998b9212-bbf7-4677-90f7-143e508ad9f6',serviceHost:'api.deepseek.com',model:'deepseek-v4-flash'}};
  const preparation=path.join(home,'preparation.json'),previous=path.join(home,'original-host.json'),snapshot=path.join(home,'data/mock-db.json');
  await writeFile(preparation,JSON.stringify(prepared));await writeFile(snapshot,JSON.stringify(snapshotOf(mission)));
  await writeFile(previous,JSON.stringify({schemaVersion:'operator-studio.runtime-attachment/v1',testerHome:home,apiUrl:'http://127.0.0.1:4285',
    bridge:{...health(home).__bridge,ownerPid:800002},backendKind:'local-shared-gpu',runtimeMode:'claude-code',
    preparationIdentity:{experimentId:prepared.experimentId,manifestDigest:prepared.manifestDigest,systemSourceDigest:originalSource}}));
  await writeFile(previous+'.closed.json',JSON.stringify({closedAt:new Date().toISOString(),runtimeStopped:true,ownership:'original-manual-TUI'}));
  const calls=[],live=new Set(),client={testerHome:home,ensureProductionRuntime:async()=>{calls.push('runtime');assert.equal(process.env.OPERATOR_AUTO_TICK,'0');return health(home);},
    stopProductionRuntime:async()=>{calls.push('stop');return true;}};
  const deps={capture:async()=>({digest:sourceDigest}),inspectExperiment:async()=>({rootDir:home,manifest:{configuration:{specification}}}),
    isAlive:async pid=>live.has(pid),reservePort:async()=>{calls.push('reserve-port');return 4285;},loadClient:async()=>client,
    startHost:options=>startStableRuntimeHost({...options,processEvents:new EventEmitter(),preflight:async()=>{calls.push('CPU-admission');return admission;}}),
    inspectMission:async({savedMissionId})=>{calls.push('read-only-Mission');assert.equal(savedMissionId,mission.id);return{missionId:mission.id,mission};},
    showTui:async()=>calls.push('TUI')};
  const options={previousHostFile:previous,recordFile:path.join(home,'restored-host.json'),missionId:mission.id,systemSourceDigest:sourceDigest};
  return{home,previous,preparation,snapshot,mission,options,deps,calls,live};
};

test('two clean recoveries preserve Mission/data and every old record, with new source lineage and no preparation replay',()=>withEnvironment(async()=>{
  const f=await fixture(),originals=await Promise.all([f.preparation,f.snapshot,f.previous,f.previous+'.closed.json'].map(p=>readFile(p)));
  await restoreApprovedAttentionHost(f.preparation,f.options,f.deps);
  const record=await json(f.options.recordFile),receipt=await json(f.options.recordFile+'.recovery.json');
  assert.equal(record.preparationIdentity.systemSourceDigest,originalSource);assert.equal(record.preparationIdentity.recovery.systemSourceDigest,sourceDigest);
  assert.equal(receipt.sourceChanged,true);assert.equal(receipt.executionAdmission,false);assert.equal(receipt.missionId,f.mission.id);assert.equal(receipt.missionPaused,true);
  assert.equal(receipt.modelStarts,0);assert.equal(receipt.gpuTasks,0);assert.equal(await exists(path.join(f.home,'run-started.json')),false);
  assert.equal(await exists(path.join(f.home,'runtime/host-recovery.lock')),false);
  const first=await readFile(f.options.recordFile);
  await restoreApprovedAttentionHost(f.preparation,{...f.options,previousHostFile:f.options.recordFile,recordFile:path.join(f.home,'restored-again.json')},f.deps);
  assert.deepEqual(await readFile(f.options.recordFile),first);
  for(const [i,p]of [f.preparation,f.snapshot,f.previous,f.previous+'.closed.json'].entries())assert.deepEqual(await readFile(p),originals[i]);
  assert.deepEqual(f.calls,['reserve-port','CPU-admission','runtime','read-only-Mission','TUI','stop','reserve-port','CPU-admission','runtime','read-only-Mission','TUI','stop']);
}));

test('live/unknown owners, active Mission, used outputs and changed source are rejected before any host effect',()=>withEnvironment(async()=>{
  for(const change of ['live','other-live-runtime','unknown','active','diverged','used','source','started']){
    const f=await fixture();
    if(change==='live')f.live.add(800002);
    if(change==='other-live-runtime'){f.live.add(800004);await writeFile(path.join(f.home,'runtime/operator-studio.pid'),'800004');}
    if(change==='unknown')await writeFile(f.previous+'.closed.json',JSON.stringify({runtimeStopped:false}));
    if(change==='active'){f.mission.missionPaused=false;await writeFile(f.snapshot,JSON.stringify(snapshotOf(f.mission)));}
    if(change==='diverged')await writeFile(f.snapshot,JSON.stringify({...snapshotOf(f.mission),agent:{status:'running',runId:'foreign'}}));
    if(change==='used')await writeFile(f.options.recordFile+'.recovery.json','retained evidence');
    if(change==='source')f.options.systemSourceDigest='d'.repeat(64);
    if(change==='started')await writeFile(path.join(f.home,'run-started.json'),'old immutable attempt');
    await assert.rejects(restoreApprovedAttentionHost(f.preparation,f.options,f.deps));assert.deepEqual(f.calls,[],change);
    if(change==='used')assert.equal(await readFile(f.options.recordFile+'.recovery.json','utf8'),'retained evidence');
  }
}));

test('a concurrent recovery cannot start a second owner even with a different record name',()=>withEnvironment(async()=>{
  const f=await fixture();let entered,release;
  const entry=new Promise(resolve=>entered=resolve),hold=new Promise(resolve=>release=resolve);
  f.deps.showTui=async()=>{entered();await hold;};
  const first=restoreApprovedAttentionHost(f.preparation,f.options,f.deps);await entry;
  try{await assert.rejects(restoreApprovedAttentionHost(f.preparation,{...f.options,recordFile:path.join(f.home,'competing.json')},f.deps),{code:'EEXIST'});
    assert.equal(f.calls.filter(x=>x==='runtime').length,1);}finally{release();await first;}
}));

test('unconfirmed Runtime stop retains recovery reservation and forbids another attempt',()=>withEnvironment(async()=>{
  const f=await fixture();f.deps.startHost=async options=>{await options.beforeRuntime();await writeFile(options.recordFile+'.closed.json',JSON.stringify({runtimeStopped:false}),{flag:'wx'});throw Error('unknown release');};
  await assert.rejects(restoreApprovedAttentionHost(f.preparation,f.options,f.deps),/unknown release/);
  const lock=await readFile(path.join(f.home,'runtime/host-recovery.lock'));
  await assert.rejects(restoreApprovedAttentionHost(f.preparation,{...f.options,recordFile:path.join(f.home,'another.json')},f.deps),{code:'EEXIST'});
  assert.deepEqual(await readFile(path.join(f.home,'runtime/host-recovery.lock')),lock);
}));

test('denied CPU bootstrap starts nothing and releases only its own unused reservation',()=>withEnvironment(async()=>{
  const f=await fixture();f.deps.startHost=options=>startStableRuntimeHost({...options,processEvents:new EventEmitter(),
    preflight:async()=>({ready:false,code:'PROCESS_BOUNDARY_SUPERVISOR_LIFETIME_UNAVAILABLE'})});
  await assert.rejects(restoreApprovedAttentionHost(f.preparation,f.options,f.deps),{code:'PROCESS_BOUNDARY_SUPERVISOR_LIFETIME_UNAVAILABLE'});
  assert.deepEqual(f.calls,['reserve-port']);assert.equal(await exists(path.join(f.home,'runtime/host-recovery.lock')),false);
  assert.equal(await exists(f.options.recordFile),false);
}));
