import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {spawn} from 'node:child_process';
import {mkdir,mkdtemp,readFile,writeFile,access} from 'node:fs/promises';
import {setTimeout as delay} from 'node:timers/promises';
import {runtimeAttachmentEnvironment,assertRuntimeAttachment,inspectRuntimeAttachment} from '../tools/local-c500-tester/runtime-attachment.mjs';
import {startStableRuntimeHost} from '../tools/local-c500-tester/stable-runtime-host.mjs';

test('attach-only exit has no stop capability after owner loss or port reuse',async()=>{
  const previousMode=process.env.OPERATOR_RUNTIME_CONNECTION_MODE;
  const previousFetch=globalThis.fetch,previousKill=process.kill;
  process.env.OPERATOR_RUNTIME_CONNECTION_MODE='attach-only';
  const {stopProductionRuntime}=await import('../tools/local-c500-tester/production-api.mjs');
  const cases=[
    {label:'original owner alive',ownerPid:916999,pid:917000},
    {label:'original owner unreachable',unreachable:true},
    {label:'reused port missing owner',ownerPid:null,pid:917001,service:'unrelated-service'},
    {label:'reused port zero owner',ownerPid:0,pid:917001,service:'unrelated-service'},
    {label:'different Runtime bootstrap',ownerPid:916999,pid:917001,startedAt:'2026-10-09T21:00:00.000Z'},
    {label:'replacement claims this client',ownerPid:process.pid,pid:917001},
  ];
  try{
    for(const scenario of cases){
      let healthReads=0;const signals=[];
      globalThis.fetch=async()=>{
        healthReads++;
        if(scenario.unreachable)throw Error('Original owner unavailable');
        return {ok:true,json:async()=>({service:scenario.service||'operator-studio-client-runtime',
          __bridge:{pid:scenario.pid,ownerPid:scenario.ownerPid,port:4275,startedAt:scenario.startedAt||'2026-10-09T00:00:00.000Z'}})};
      };
      process.kill=(pid,signal)=>{signals.push({pid,signal});return true;};
      assert.equal(await stopProductionRuntime(),false,scenario.label);
      assert.equal(healthReads,0,`${scenario.label}: stop must refuse before any health request`);
      assert.deepEqual(signals,[],`${scenario.label}: no process may be signalled`);
    }
  }finally{
    globalThis.fetch=previousFetch;process.kill=previousKill;
    if(previousMode===undefined)delete process.env.OPERATOR_RUNTIME_CONNECTION_MODE;
    else process.env.OPERATOR_RUNTIME_CONNECTION_MODE=previousMode;
  }
});

const root=fileURLToPath(new URL('../',import.meta.url));
const tempRoot=path.join(root,'.tmp-real-agent/stable-runtime-host-test');await mkdir(tempRoot,{recursive:true});
const cpuAdmission={ready:true,supervisionRequired:true,supervision:{outsideInheritedJobs:true,checkedBeforeResume:true},
  fixtureOnly:true,detail:'Injected CPU lifecycle port; no kernel independence or paid-provider claim'};
const alive=pid=>{try{process.kill(pid,0);return true;}catch(error){return error.code==='EPERM';}};
const wait=async predicate=>{const until=Date.now()+15000;while(Date.now()<until){const value=await predicate();if(value)return value;await delay(80);}throw new Error('CPU lifecycle observation timed out');};
const exists=file=>access(file).then(()=>true,()=>false);

test('denied manual-host admission reads no provider and starts no Runtime/TUI',async()=>{
  const recordFile=path.join(await mkdtemp(path.join(tempRoot,'denied-')),'host.json');const calls=[];
  await assert.rejects(startStableRuntimeHost({recordFile,
    preflight:async()=>({ready:false,code:'PROCESS_BOUNDARY_SUPERVISOR_LIFETIME_UNAVAILABLE',detail:'owned fixture denied'}),
    beforeRuntime:async()=>calls.push('provider'),loadClient:async()=>calls.push('runtime'),showTui:async()=>calls.push('TUI')}),
    {code:'PROCESS_BOUNDARY_SUPERVISOR_LIFETIME_UNAVAILABLE'});
  assert.deepEqual(calls,[]);assert.equal(await exists(recordFile),false);
  await writeFile(recordFile,'retained original identity',{flag:'wx'});
  await assert.rejects(startStableRuntimeHost({recordFile,preflight:async()=>calls.push('preflight'),
    beforeRuntime:async()=>calls.push('provider'),loadClient:async()=>calls.push('runtime')}),{code:'LOCAL_C500_HOST_RECORD_EXISTS'});
  assert.deepEqual(calls,[]);
});

test('attachment record refuses remote/credentialed URLs, invalid identities and changed boot',async()=>{
  const home=await mkdtemp(path.join(tempRoot,'identity-'));
  const record={schemaVersion:'operator-studio.runtime-attachment/v1',testerHome:home,apiUrl:'http://127.0.0.1:4275',
    bridge:{pid:100,ownerPid:101,port:4275,startedAt:'2026-10-09T00:00:00.000Z',runtimeDir:path.join(home,'runtime'),dataDir:path.join(home,'data')},
    backendKind:'local-shared-gpu',runtimeMode:'claude-code'};
  const environment=runtimeAttachmentEnvironment(record);
  for(const apiUrl of ['http://0.0.0.0:4275','http://example.com:4275','http://secret@127.0.0.1:4275','https://127.0.0.1:4275'])
    assert.throws(()=>runtimeAttachmentEnvironment({...record,apiUrl}),{code:'LOCAL_C500_RUNTIME_ATTACHMENT_CONFLICT'});
  assert.throws(()=>runtimeAttachmentEnvironment({...record,bridge:{...record.bridge,pid:0}}));
  const health={service:'operator-studio-client-runtime',__bridge:{...record.bridge},testBackend:{kind:record.backendKind},runtime:{mode:record.runtimeMode}};
  const options={environment,testerHome:home,apiPort:4275,backendKind:record.backendKind,runtimeMode:record.runtimeMode,ownerAlive:true};
  assertRuntimeAttachment(health,options);
  for(const [key,value] of [['pid',102],['ownerPid',102],['startedAt','2026-10-09T01:00:00.000Z'],['runtimeDir',root]])
    assert.throws(()=>assertRuntimeAttachment({...health,__bridge:{...health.__bridge,[key]:value}},options),{code:'LOCAL_C500_RUNTIME_ATTACHMENT_CONFLICT'});
  assert.throws(()=>assertRuntimeAttachment(health,{...options,ownerAlive:false}),{code:'LOCAL_C500_RUNTIME_ATTACHMENT_CONFLICT'});
  let network=0;
  await assert.rejects(inspectRuntimeAttachment('not-read',{read:async()=>JSON.stringify({...record,apiUrl:'http://example.com:4275'}),request:async()=>{network++;}}));
  assert.equal(network,0);
  let attempts=0;const pauses=[];
  const recovered=await inspectRuntimeAttachment('fixture',{read:async()=>JSON.stringify(record),sleep:async ms=>pauses.push(ms),
    request:async(url,options)=>{assert.equal(options.redirect,'error');assert.match(url,/^http:\/\/127\.0\.0\.1:/);
      if(++attempts<3)throw new TypeError('owned transient disconnect');return{ok:true,json:async()=>health};}});
  assert.equal(recovered.health.__bridge.pid,100);assert.equal(attempts,3);assert.deepEqual(pauses,[250,1000]);
});

test('real Production Runtime survives attached-client exit, refuses duplicate host and stops with its owner',async()=>{
  const home=await mkdtemp(path.join(tempRoot,'owned-')),recordFile=path.join(home,'host.json');
  const hostModule=pathToFileURL(path.join(root,'tools/local-c500-tester/stable-runtime-host.mjs')).href;
  const clientModule=pathToFileURL(path.join(root,'tools/local-c500-tester/production-api.mjs')).href;
  const ownerCode=`import net from 'node:net';import{startStableRuntimeHost}from${JSON.stringify(hostModule)};
    const server=net.createServer();await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;await new Promise(r=>server.close(r));
    process.env.LOCAL_C500_API_PORT=String(port);process.env.LOCAL_C500_API_URL='http://127.0.0.1:'+port;
    await startStableRuntimeHost({recordFile:${JSON.stringify(recordFile)},preflight:async()=>(${JSON.stringify(cpuAdmission)}),
      showTui:()=>new Promise(resolve=>{process.once('SIGTERM',resolve);process.once('message',value=>{if(value==='close')resolve();});})});`;
  const environment={...process.env,TEMP:tempRoot,TMP:tempRoot,LOCAL_C500_TESTER_HOME:home,OPERATOR_RUNTIME_MODE:'claude-code',
    OPERATOR_TEST_BACKEND:'local-shared-gpu',OPERATOR_HARDWARE_DISABLED:'1',OPERATOR_AUTO_TICK_INTERVAL_MS:'100',
    OPERATOR_LOCAL_C500_MOCK:'0',OPERATOR_LOCAL_C500_SIMULATION:'0',OPERATOR_SIMULATION:'0',
    CLAUDE_COMMAND:path.join(home,'missing-provider-cli'),OPERATOR_GPU_PYTHON:path.join(home,'missing-gpu-python')};
  for(const key of Object.keys(environment))if(key.startsWith('ANTHROPIC_')||key.startsWith('OPERATOR_RUNTIME_EXPECTED_'))delete environment[key];
  delete environment.OPERATOR_RUNTIME_CONNECTION_MODE;
  const owner=spawn(process.execPath,['--input-type=module','-e',ownerCode],{cwd:root,env:environment,windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});
  let ownerOutput='';owner.stdout.on('data',b=>ownerOutput+=b);owner.stderr.on('data',b=>ownerOutput+=b);
  let record;
  const runClient=async(overrides={},source=`await client.ensureProductionRuntime();await client.stopProductionRuntime();`)=>{
    const child=spawn(process.execPath,['--input-type=module','-e',`const client=await import(${JSON.stringify(clientModule)});try{${source}console.log('connected');}catch(e){console.log(e.code);process.exitCode=2;}`],
      {cwd:root,env:{...environment,...runtimeAttachmentEnvironment(record),...overrides},windowsHide:true,stdio:['ignore','pipe','pipe']});
    let output='';child.stdout.on('data',b=>output+=b);child.stderr.on('data',b=>output+=b);
    await new Promise((resolve,reject)=>{child.once('error',reject);child.once('close',resolve);});
    return {exitCode:child.exitCode,output};
  };
  try{
    await wait(async()=>{if(owner.exitCode!==null)throw new Error(ownerOutput);return exists(recordFile);});
    record=JSON.parse(await readFile(recordFile,'utf8'));assert.equal(record.bridge.ownerPid,owner.pid);
    assert.equal(record.supervisorPreflight.fixtureOnly,true);
    const connected=await runClient({},`await client.ensureProductionRuntime();await client.api.get('/api/state');await client.stopProductionRuntime();`);
    assert.equal(connected.exitCode,0,connected.output);
    assert.equal(alive(owner.pid),true);assert.equal(alive(record.bridge.pid),true);
    const health=await (await fetch(record.apiUrl+'/api/health')).json();assert.equal(health.__bridge.pid,record.bridge.pid);
    const beforeProjects=await (await fetch(record.apiUrl+'/api/projects')).json();
    const foreign=await fetch(record.apiUrl+'/api/projects',{method:'POST',headers:{'content-type':'application/json',
      'x-operator-runtime-instance':'wrong bootstrap'},body:JSON.stringify({name:'must-not-be-created'})});
    assert.equal(foreign.status,409);assert.equal((await foreign.json()).code,'RUNTIME_ATTACHMENT_CONFLICT');
    const afterProjects=await (await fetch(record.apiUrl+'/api/projects')).json();assert.deepEqual(afterProjects.projects,beforeProjects.projects);
    const once=spawn(process.execPath,['tools/local-c500-tester/connect-runtime.mjs',recordFile,'--once'],
      {cwd:root,env:environment,windowsHide:true,stdio:['ignore','pipe','pipe']});
    let onceOutput='';once.stdout.on('data',b=>onceOutput+=b);once.stderr.on('data',b=>onceOutput+=b);
    await new Promise((resolve,reject)=>{once.once('error',reject);once.once('close',resolve);});
    assert.equal(once.exitCode,0,onceOutput);assert.equal(alive(record.bridge.pid),true);
    const disconnected=spawn(process.execPath,['--input-type=module','-e',
      `const client=await import(${JSON.stringify(clientModule)});await client.ensureProductionRuntime();process.send('connected');setInterval(()=>{},1000);`],
      {cwd:root,env:{...environment,...runtimeAttachmentEnvironment(record)},windowsHide:true,stdio:['ignore','ignore','pipe','ipc']});
    await new Promise((resolve,reject)=>{disconnected.once('message',resolve);disconnected.once('error',reject);});
    disconnected.kill('SIGTERM');await wait(()=>disconnected.exitCode!==null||disconnected.signalCode!==null);
    assert.equal(alive(owner.pid),true);assert.equal(alive(record.bridge.pid),true);
    assert.equal((await inspectRuntimeAttachment(recordFile)).health.__bridge.pid,record.bridge.pid);
    const changed=await runClient({OPERATOR_RUNTIME_EXPECTED_STARTED_AT:'2026-01-01T00:00:00Z'});
    assert.equal(changed.exitCode,2);assert.match(changed.output,/ATTACHMENT_CONFLICT/);assert.equal(alive(record.bridge.pid),true);
    const duplicate=await runClient({OPERATOR_RUNTIME_CONNECTION_MODE:'',OPERATOR_RUNTIME_EXPECTED_PID:''},
      `await client.ensureProductionRuntime({existingRuntimePolicy:'cancel'});`);
    assert.equal(duplicate.exitCode,2);assert.match(duplicate.output,/RUNTIME_CONFLICT/);assert.equal(alive(owner.pid),true);
    owner.send('close');await wait(()=>owner.exitCode!==null);await wait(()=>!alive(record.bridge.pid));
    const closed=JSON.parse(await readFile(recordFile+'.closed.json','utf8'));assert.equal(closed.runtimeStopped,true);
    const missing=await runClient();assert.equal(missing.exitCode,2);assert.match(missing.output,/ATTACHMENT_UNAVAILABLE/);
    assert.equal(alive(record.bridge.pid),false);
    await writeFile(path.join(home,'cpu-lifecycle-receipt.json'),JSON.stringify({passed:true,actualProductionRuntime:true,
      injectedSupervisorAdmission:true,paidModels:0,gpuTasks:0,checks:['client disconnect retains owner/runtime',
      'abrupt connected-client exit retains Runtime','GET reconnect after client loss','foreign bootstrap rejected before mutation',
      'changed bootstrap rejected','duplicate owner refused','original owner close stops Runtime','missing Runtime never restarted'],
      bridge:record.bridge,closed},null,2),{flag:'wx'});
    console.log(JSON.stringify({receipt:path.join(home,'cpu-lifecycle-receipt.json'),paidModels:0,gpuTasks:0}));
  }finally{
    if(alive(owner.pid))owner.kill('SIGTERM');
    if(record&&alive(record.bridge.pid))process.kill(record.bridge.pid,'SIGTERM');
  }
});
