// One fixed baseline through the existing Production API. No runner or state-file writes.
import {readFile,writeFile,mkdir,copyFile,access,lstat,realpath,readlink} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import {isDeepStrictEqual} from 'node:util';
import {assertRuntimeAttachment} from '../local-c500-tester/runtime-attachment.mjs';
import {normalizeMissionTestMatrix} from '../../client-runtime/test-spec.mjs';
import {validateInContainerConfig,inContainerEnvironment,NODE_SHA256} from '../../client-runtime/ascend910b-remote/in-container-runtime.mjs';
const run=promisify(execFile),source=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'),root=path.dirname(source);
const hash=b=>'sha256:'+createHash('sha256').update(b).digest('hex');
const ensure=(ok,message)=>{if(!ok)throw new Error(message);};
const record=async(name,value)=>writeFile(path.join(root,'control',name),JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});
// Read only the PID file and original process; no service creation or replacement.
async function inspectRuntimeProcess(config){
  const home=config.projectRoot,pidFile=path.join(home,'runtime/operator-studio.pid');
  for(const directory of [home,path.join(home,'runtime')]){
    const meta=await lstat(directory);
    ensure(meta.isDirectory()&&!meta.isSymbolicLink()&&meta.uid===0&&!(meta.mode&0o022)
      &&await realpath(directory)===directory,'Untrusted in-container Runtime directory');
  }
  const meta=await lstat(pidFile);
  ensure(meta.isFile()&&!meta.isSymbolicLink()&&meta.uid===0&&!(meta.mode&0o022)
    &&await realpath(pidFile)===pidFile,'Untrusted in-container Runtime PID file');
  const pid=Number((await readFile(pidFile,'utf8')).trim());
  ensure(Number.isSafeInteger(pid)&&pid>0,'Original Runtime PID required');
  const raw=await readFile('/proc/'+pid+'/stat','utf8'),tail=raw.slice(raw.lastIndexOf(')')+2).split(/\s+/);
  const identity={pid,startTicks:tail[19],exe:await readlink('/proc/'+pid+'/exe'),
    cwd:await readlink('/proc/'+pid+'/cwd'),namespace:await readlink('/proc/'+pid+'/ns/mnt')};
  ensure(Number(raw.slice(0,raw.indexOf(' ')))===pid&&/^\d+$/.test(identity.startTicks)
    &&!['Z','X','x'].includes(tail[0])&&identity.exe===path.join(home,'toolchain/node')
    &&identity.cwd===path.join(home,'source')&&identity.namespace==='mnt:[4026548028]',
    'Original in-container Runtime process identity changed');
  return identity;
}
// inspectProcess is the native read port; HTTP and production attachment always stay real.
export async function attachInContainerRuntime(config,configBytes,{inspectProcess=inspectRuntimeProcess}={}){
  Object.assign(process.env,inContainerEnvironment(config),{OPERATOR_ASCEND_IN_CONTAINER_CONFIG_SHA256:hash(configBytes),
    OPERATOR_RUNTIME_CONNECTION_MODE:'attach-only'});
  const before=await inspectProcess(config),endpoint='http://127.0.0.1:'+config.port+'/api/health';
  const response=await fetch(endpoint,{method:'GET',redirect:'error',signal:AbortSignal.timeout(3000)});
  ensure(response.status===200&&response.url===endpoint,'Original Runtime health must return HTTP200 without redirect');
  const health=await response.json(),bridge=health.__bridge;
  const after=await inspectProcess(config);
  ensure(isDeepStrictEqual(before,after),'Original Runtime changed during initial health observation');
  ensure(bridge?.pid===before.pid&&bridge.ownerPid===before.pid&&typeof bridge.startedAt==='string'
    &&Number.isFinite(Date.parse(bridge.startedAt))&&health.testBackend?.transport==='in-container',
    'Expected original operator-owned in-container Runtime required');
  Object.assign(process.env,{OPERATOR_RUNTIME_EXPECTED_PID:String(bridge.pid),
    OPERATOR_RUNTIME_EXPECTED_OWNER_PID:String(bridge.ownerPid),OPERATOR_RUNTIME_EXPECTED_STARTED_AT:bridge.startedAt});
  assertRuntimeAttachment(health,{environment:process.env,testerHome:config.projectRoot,apiPort:config.port,
    backendKind:'local-ascend910b',runtimeMode:'claude-code',ownerAlive:true});
  const production=await import('../local-c500-tester/production-api.mjs');
  // The FIRST API request uses its original ensure/attachment check and instance header.
  await production.api.get('/api/health');
  return production;
}
export async function baseline(){
  const bytes=await readFile(path.join(root,'control/in-container.json'));
  const config=validateInContainerConfig(JSON.parse(bytes));
  ensure(process.platform==='linux'&&process.arch==='arm64'&&process.execPath===path.join(root,'toolchain/node'),'Exact project-local Node/Linux required');
  ensure(hash(await readFile(process.execPath))==='sha256:'+NODE_SHA256,'Node identity changed');
  ensure(config.projectRoot===root,'Config must belong to this fixed baseline source root');
  const {api,importMissionSpecification}=await attachInContainerRuntime(config,bytes);
  const initial=await api.get('/api/state');
  ensure(!(initial.state.missions||[]).length&&!initial.state.activeMissionId,'Fresh empty product Mission state required');
  await record('baseline-command-intent.json',{startedAt:new Date().toISOString(),configDigest:hash(bytes)});
  // A new source Git snapshot is input to the existing import, never a change to old source/Git.
  const repository=path.join(root,'work/mission-source');
  await mkdir(repository,{mode:0o700});
  for(const name of ['run.py','oracle.py','test-spec.json'])
    await copyFile(path.join(source,'manual-examples/softmax-ascend910b',name),path.join(repository,name));
  const gitEnv={...process.env,GIT_CONFIG_NOSYSTEM:'1',GIT_CONFIG_GLOBAL:'/dev/null'};
  const git=async args=>run('git',['-c','core.hooksPath=/dev/null','-c','user.name=Acagemm Fixed Baseline','-c','user.email=baseline@invalid','-c','commit.gpgsign=false',...args],
    {cwd:repository,env:gitEnv,timeout:30000,maxBuffer:1024*1024});
  await git(['init']);await git(['add','--','run.py','oracle.py','test-spec.json']);await git(['commit','-m','Reviewed fixed Softmax baseline source']);
  const spec=JSON.parse(await readFile(path.join(source,'tools/ascend910b/in-container-mission.json'),'utf8'));
  spec.repository=repository;spec.projectRoot=repository;spec.start=false;
  const imported=await importMissionSpecification(spec);
  const missionId=imported.missionId;
  await record('mission-import.json',imported);
  let state=(await api.get('/api/state')).state;
  ensure(state.activeMissionId===missionId&&state.missionPaused===true,'Matching paused Mission required');
  const qualification=await api.post('/api/runtime/target/preflight',{});
  await record('product-qualification.json',qualification);
  ensure(qualification.targetQualification?.ready===true
    &&qualification.targetQualification.executionScope===(config.reviewedCandidate?'reviewed-softmax-one-candidate':'reviewed-softmax-baseline-only'),'Real target qualification failed');
  let submitted;
  await api.patch('/api/state',{missionPaused:false});
  try{
    const frozen=await api.post('/api/missions/'+encodeURIComponent(missionId)+'/semantic/freeze',{});
    await record('semantic-freeze.json',frozen);
    state=(await api.get('/api/state')).state;
    const mission=state.missions.find(m=>m.id===missionId);
    ensure(state.activeMissionId===missionId&&mission?.semanticSnapshot?.status==='frozen','Existing semantic freeze did not complete');
    ensure(isDeepStrictEqual(state.testMatrix.testSpec,normalizeMissionTestMatrix(spec.testMatrix).testSpec),'Full imported testSpec changed');
    submitted=await api.post('/api/actions/start-benchmark',{purpose:'baseline'});
  } finally {await api.patch('/api/state',{missionPaused:true});}
  await record('baseline-submission.json',submitted);
  state=(await api.get('/api/state')).state;
  const taskId=state.benchmark?.testTaskId;
  ensure(taskId&&state.activeMissionId===missionId,'Committed baseline task identity required');
  const limit=Date.now()+spec.missionBudgetMs;
  while(state.benchmark?.status==='running'){
    ensure(Date.now()<limit,'Observation budget expired; preserve running task and use existing cancellation');
    ensure(state.activeMissionId===missionId&&state.missionPaused===true&&state.benchmark.testTaskId===taskId,'Mission/task binding changed');
    state=(await api.post('/api/runtime/advance',{})).state;
    if(state.benchmark?.status==='running')await wait(750);
  }
  await record('baseline-terminal-state.json',{missionId,taskId,state});
  await record('operator-tests-terminal.json',await api.get('/api/operator-tests'));
  console.log(JSON.stringify({missionId,taskId,benchmarkStatus:state.benchmark?.status,publishable:false,
    control:path.join(root,'tasks/control'),artifacts:path.join(root,'tasks'),
    note:'Inspect both boundary and execution release receipts; terminal state alone is not release proof.'}));
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv.length!==2)throw new Error('No alternate Mission/source/command arguments accepted');
  baseline().catch(error=>{console.error(JSON.stringify({code:error.code||'FIXED_BASELINE_API_FAILED',message:error.message,details:error.details||null}));process.exitCode=1;});
}

