import assert from 'node:assert/strict';
import childProcess, { execFileSync } from 'node:child_process';
import { syncBuiltinESMExports } from 'node:module';
import { existsSync, realpathSync } from 'node:fs';
import { link, mkdtemp, mkdir, readFile, readdir, rm, symlink, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import { render } from 'ink';
import { createRunService } from '../client-runtime/application/run-service.mjs';
import { createWorkflowCommandPolicy } from '../client-runtime/application/workflow-command-policy.mjs';
import { createMissionProjectState } from '../client-runtime/mission-project-state.mjs';
import { normalizeMissionBudgetMs } from '../client-runtime/mission-state-shapes.mjs';
import { isStrictZeroSourceMission, selectResearchBaselineSource } from '../client-runtime/baseline-resolver.mjs';
import { isFixedOperatorMission } from '../client-runtime/fixed-operator-profiles.mjs';
import { ensureRoundBudgetStarted } from '../client-runtime/round-budget-contract.mjs';
import { genericMissionSpecExample } from '../tools/local-c500-tester/mission-spec.mjs';

// Isolated real HTTP CPU composition: default Doctor target request and public
// resume API, with real queue guard/system route/error normalization. This is
// transport/admission evidence, never target qualification or a hardware run.
{
  const script = String.raw`
import assert from 'node:assert/strict';
import http from 'node:http';
import {mkdtemp,mkdir,writeFile,rm} from 'node:fs/promises';
import os from 'node:os'; import path from 'node:path';
import {createSystemRoutes} from './client-runtime/server/system-routes.mjs';
import {createTargetQualificationService} from './client-runtime/application/target-start-admission.mjs';
import {createTestResourceGuard} from './client-runtime/test-resource-guard.mjs';
import {normalizeWorkflowError,serializeWorkflowError} from './client-runtime/workflow-error.mjs';
const home=await mkdtemp(path.join(os.tmpdir(),'operator-busy-http-'));
const tasks=[],counts={target:0,device:0,runs:0,patches:0},guard=createTestResourceGuard({readTasks:async()=>tasks});
assert.equal(await guard.available(),true);
tasks.push({taskId:'prior-owner',status:'quarantined',resourceRelease:{confirmed:false}});
let mode='busy',agentReady=true;
const owner={id:'prior',missionBudgetStartedAt:'2026-10-19T09:00:00.000Z',iterationStats:{roundBudget:{roundId:'prior:round:1',deadlineAt:'2026-10-19T09:15:00.000Z'}}};
const mission={id:'waiting',goal:'CPU transport contract',hardware:['C500'],sourcePolicy:{mode:'existing-source-project'},sourceFiles:[{path:'run.py'}],semanticSnapshot:{schemaVersion:'operator-studio.semantic-snapshot/v1'},missionBudgetStartedAt:null};
const state={activeMissionId:mission.id,missions:[mission,owner],missionPaused:true,missionBudgetStartedAt:null,iterationStats:{round:0},agent:{runId:null},baseline:{materializer:{status:'completed',result:{runPy:'# CPU fixture; never executed'}}}};
const initial=structuredClone(state),runtime={mode:'codex-cli',connected:true};
const backend={kind:'local-metax-c500',qualificationRequired:true,mock:false,publishable:false,remote:false};
const json=(response,status,body)=>{response.writeHead(status,{'content-type':'application/json'});response.end(JSON.stringify(body));};
const targetQualification=createTargetQualificationService({qualify:async()=>{
 counts.target++;
 if(mode==='network')throw Error('handled by socket');
 if(mode==='other')throw Object.assign(Error('other conflict'),{code:'OTHER_CONFLICT',status:409,retryable:true});
 await guard.beforeProbe();counts.device++;
 return {status:'device_qualified',backendId:backend.kind,ready:true,deviceProbed:true,publishable:false};
}});
const routes=createSystemRoutes({json,describeRuntime:async()=>runtime,testBackend:backend,readJson:async request=>{for await(const _ of request){}return{};},targetQualification});
let port,health;
const server=http.createServer(async(request,response)=>{
 const url=new URL(request.url,'http://127.0.0.1');
 if(url.pathname==='/api/health')return json(response,200,health);
 if(url.pathname==='/api/state'&&request.method==='GET')return json(response,200,{state});
 if(url.pathname==='/api/runtime/preflight')return json(response,200,{preflight:{ready:agentReady}});
 if(url.pathname==='/api/state'){counts.patches++;return json(response,500,{error:'PATCH must not run'});}
 if(url.pathname.endsWith('/runs')){counts.runs++;return json(response,500,{error:'run must not be sent while Doctor is blocked'});}
 if(url.pathname==='/api/runtime/target/preflight'&&mode==='network'){counts.target++;request.socket.destroy();return;}
 try{if(await routes({request,response,url}))return;json(response,404,{error:'unknown CPU route'});}
 catch(error){const workflowError=serializeWorkflowError(normalizeWorkflowError(error,{phase:mode==='wrong-phase'?'api:GET /forged': 'api:'+request.method+' '+url.pathname,source:'client-runtime-api'}));
 json(response,error.status||500,{error:error.message,code:error.code,details:error.details,retryable:false,workflowError});}
});
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));port=server.address().port;
Object.assign(process.env,{LOCAL_C500_API_PORT:String(port),LOCAL_C500_TESTER_HOME:home,OPERATOR_TEST_BACKEND:'local-metax-c500',OPERATOR_RUNTIME_MODE:'codex-cli',OPERATOR_HARDWARE_DISABLED:'1',OPERATOR_AUTO_TICK:'0',OPERATOR_GPU_PYTHON:path.join(home,'unused-cpu-python'),OPERATOR_EXISTING_RUNTIME_POLICY:'reuse'});
delete process.env.LOCAL_C500_API_URL;
health={service:'operator-studio-client-runtime',runtime,testBackend:backend,__bridge:{runtimeContractVersion:9,pid:process.pid,ownerPid:process.ppid,port,runtimeDir:path.join(home,'runtime'),dataDir:path.join(home,'data')}};
await mkdir(path.join(home,'runtime'));await writeFile(path.join(home,'runtime/operator-studio.pid'),String(process.pid));
const client=await import('./tools/local-c500-tester/production-api.mjs');
const checkPython=()=>({status:'ok',detail:'explicit CPU interpreter port'});
const blocked=doctor=>assert.throws(()=>client.assertProductionPreflight(doctor),{code:'LOCAL_C500_PREFLIGHT_FAILED'});
try{
 let wire;try{await client.api.post('/api/runtime/target/preflight',{});}catch(error){wire=error;}
 assert.equal(wire.status,409);assert.equal(wire.code,'OPERATOR_TEST_QUEUE_BUSY');assert.equal(wire.retryable,true,'normalized workflow boolean wins over conflicting top-level false');
 assert.equal(wire.workflowError.source,'client-runtime-api');assert.equal(wire.workflowError.phase,'api:POST /api/runtime/target/preflight');assert.equal(wire.workflowError.stopPolicy,'retry');assert.equal(wire.workflowError.terminal,false);
 const before=counts.target,doctor=await client.runDoctor({checkPython});
 assert.equal(counts.target,before+1);assert.equal(doctor.ready,false);assert.equal(client.doctorExitCode(doctor),1);assert.equal(counts.device,0);
 let propagated;try{client.assertProductionPreflight(doctor);}catch(error){propagated=error;}
 assert.equal(propagated.code,'OPERATOR_TEST_QUEUE_BUSY');assert.equal(propagated.status,409);assert.equal(propagated.retryable,true);
 blocked(structuredClone(doctor));blocked(JSON.parse(JSON.stringify(doctor)));
 const fake=Object.assign(Error('synthetic busy'),{code:'OPERATOR_TEST_QUEUE_BUSY',status:409,retryable:true,workflowError:wire.workflowError});
 for(const error of [fake,wire])blocked(await client.runDoctor({checkPython,qualifyTarget:async()=>{throw error;}}));
 const synthetic=structuredClone(doctor);synthetic.checks.targetQualification={...synthetic.checks.targetQualification,status:'blocked',code:'OPERATOR_TEST_QUEUE_BUSY',retryable:true};blocked(synthetic);
 blocked(await client.runDoctor({checkPython:()=>({status:'blocked'})}));
 agentReady=false;blocked(await client.runDoctor({checkPython}));agentReady=true;
 blocked(await client.runDoctor({checkPython,ensureRuntime:async()=>({...health,testBackend:{...backend,mock:true}})}));
 for(const failure of ['other','wrong-phase','network']){mode=failure;const n=counts.target;const report=await client.runDoctor({checkPython});blocked(report);assert.equal(report.ready,false);assert.equal(counts.target,n+1,'no automatic qualification retry: '+failure);}
 mode='busy';
 // Public resume uses its default real Doctor HTTP call. Only the interpreter
 // version check is an explicit CPU process port; no target/provider is run.
 const cp=await import('node:child_process'),{syncBuiltinESMExports}=await import('node:module');
 const saved=cp.default.spawnSync;cp.default.spawnSync=(command,args)=>{assert.equal(command,process.env.OPERATOR_GPU_PYTHON);assert.deepEqual(args,['--version']);return {status:0,stdout:'Python CPU fixture',stderr:''};};syncBuiltinESMExports();
 try{const n=counts.target;await assert.rejects(client.resumeMission(),error=>error.code==='OPERATOR_TEST_QUEUE_BUSY'&&error.status===409&&error.retryable===true);assert.equal(counts.target,n+1);}finally{cp.default.spawnSync=saved;syncBuiltinESMExports();}
 assert.equal(counts.runs,0);assert.equal(counts.patches,0);assert.equal(counts.device,0);assert.deepEqual(state,initial);
 tasks[0].status='completed';tasks[0].resourceRelease.confirmed=true;
 const ready=await client.runDoctor({checkPython});assert.equal(ready.ready,true);assert.equal(client.assertProductionPreflight(ready),ready);assert.equal(counts.device,1);
 console.log('CPU HTTP busy: original normalized Error, default Doctor/resume, clones/injection/conflicts/network fail closed, no hidden retry or clock effects');
}finally{await new Promise(resolve=>server.close(resolve));await rm(home,{recursive:true,force:true});}
`;
  const environment = Object.fromEntries(Object.entries(process.env).filter(([name]) => /^(?:PATH|SYSTEMROOT|WINDIR|TEMP|TMP|NODE_OPTIONS)$/i.test(name)));
  execFileSync(process.execPath, ['--input-type=module', '-e', script], { cwd: process.cwd(), env: { ...environment, OPERATOR_HARDWARE_DISABLED: '1', OPERATOR_AUTO_TICK: '0' }, encoding: 'utf8', windowsHide: true, timeout: 20000 });
  console.log('Default Doctor and public resume: real CPU HTTP queue-busy provenance and metadata boundaries passed.');
}

const home = await mkdtemp(path.join(os.tmpdir(), 'operator-generic-tui-'));
let api;
try {
const repository = path.join(home, 'user source');
const canonicalHome = process.platform === 'win32' ? realpathSync.native(home) : path.resolve(home);
// Use the real OS short spelling if available; never fabricate an 8.3 name.
const selectedHome = process.platform === 'win32'
  ? execFileSync('powershell.exe', [
    '-NoLogo', '-NoProfile', '-NonInteractive', '-Command',
    '[Console]::OutputEncoding = [System.Text.UTF8Encoding]::new($false); $fs = New-Object -ComObject Scripting.FileSystemObject; $fs.GetFolder($env:OPERATOR_TEST_STORAGE_PATH).ShortPath',
  ], { env: { ...process.env, OPERATOR_TEST_STORAGE_PATH: canonicalHome }, encoding: 'utf8', windowsHide: true, timeout: 15000 }).trim()
  : home;
assert.ok(selectedHome);
const selectedTesterHome = path.join(selectedHome, 'client storage 中文', '~draft');
const expectedTesterHome = path.join(canonicalHome, 'client storage 中文', '~draft');
assert.equal(existsSync(expectedTesterHome), false, 'exercise a storage root with an uncreated suffix');
const port = await new Promise((resolve, reject) => {
  const server = net.createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const value = server.address().port;
    server.close((error) => error ? reject(error) : resolve(value));
  });
});
Object.assign(process.env, {
  LOCAL_C500_TESTER_HOME: selectedTesterHome, LOCAL_C500_API_PORT: String(port),
  OPERATOR_TEST_BACKEND: 'local-shared-gpu', OPERATOR_RUNTIME_MODE: 'claude-code',
  OPERATOR_HARDWARE_DISABLED: '1', OPERATOR_LOCAL_C500_SIMULATION: '0', OPERATOR_SIMULATION: '0',
  OPERATOR_LOCAL_C500_MOCK: '0', CLAUDE_COMMAND: path.join(home, 'deliberately-missing-agent'),
  OPERATOR_GPU_PYTHON: path.join(home, 'deliberately-missing-python'),
  OPERATOR_GPU_NVIDIA_SMI: path.join(home, 'deliberately-missing-nvidia-smi'),
  OPERATOR_GPU_NVCC: path.join(home, 'deliberately-missing-nvcc'),
});
delete process.env.LOCAL_C500_API_URL;
api = await import('../tools/local-c500-tester/production-api.mjs');
assert.equal(api.testerHome, expectedTesterHome, 'canonicalize before exporting the storage root');
assert.equal(api.projectHome, path.join(expectedTesterHome, 'projects'));
assert.equal(api.exportHome, path.join(expectedTesterHome, 'exports'));
assert.equal(process.env.LOCAL_C500_TESTER_HOME, selectedTesterHome, 'do not rewrite user configuration');
assert.equal(existsSync(expectedTesterHome), false, 'path resolution alone must not create storage');
const getAfterRestart = async () => { await api.ensureProductionRuntime(); return get('/api/state'); };
const get = async (route) => {
  const response = await fetch(`${api.apiBaseUrl}${route}`);
  assert.equal(response.ok, true, route);
  return response.json();
};
  await mkdir(repository);
  const git = (args) => execFileSync('git', args, { cwd: repository, encoding: 'utf8', windowsHide: true });
  git(['init', '-q']);
  await writeFile(path.join(repository, 'run.py'), '# user-owned source\n');
  await writeFile(path.join(repository, 'oracle.py'), '# independent oracle\n');
  const baselineCode = [
    'def get_inputs():', '    return 1',
    'def run(inputs):', '    return inputs + 1',
    'def reference(inputs):', '    return 1 + inputs',
    'def get_test_cases():', '    return [{"name": "one", "category": "minimal", "inputs": 1}]',
    'def get_benchmark_inputs():', '    return [{"name": "primary", "inputs": 1}]', '',
  ].join('\n');
  await writeFile(path.join(repository, 'reference.py'), baselineCode);
  await writeFile(path.join(repository, '.gitignore'), 'test-invalid/\n');
  git(['add', '.']);
  git(['-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'source']);
  await writeFile(path.join(repository, 'run.py'), '# dirty working copy must be imported\n');
  await writeFile(path.join(repository, 'untracked.txt'), 'keep this\n');
  const originalStatus = git(['status', '--porcelain']);
  const originalHead = git(['rev-parse', 'HEAD']);
  const specification = { ...structuredClone(genericMissionSpecExample), repository, goal: 'Optimize a custom affine operator', title: 'Independent device client' };
  const specPath = path.join(home, 'mission.json');
  await writeFile(specPath, JSON.stringify(specification));
  const draft = { mode: 'generic', inputMode: 'spec-file', specPath, execution: 'save', target: 'ascend-npu', language: 'pytorch-python' };
  await api.ensureProductionRuntime();
  const fresh = (await get('/api/state')).state;
  assert.deepEqual(fresh.missions, [], 'a fresh product has no implicit hardware-specific Mission');
  assert.deepEqual(fresh.projects, []);
  assert.equal(fresh.activeMissionId, null);
  await api.stopProductionRuntime();
  await api.ensureProductionRuntime();
  assert.deepEqual((await get('/api/state')).state.missions, [], 'restart preserves an empty Mission list');
  // Exercise the real empty-home user flow, rather than rendering an injected
  // snapshot that could hide a seeded Mission in the production Runtime.
  const { main } = await import('../tools/local-c500-tester/tui.mjs');
  const { loadTuiState } = await import('../tools/local-c500-tester/tui-state.mjs');
  const uiOut = new PassThrough(), uiIn = new PassThrough();
  Object.assign(uiOut, { columns: 80, rows: 12, isTTY: true });
  Object.assign(uiIn, { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
  let output = '', instance, uiFailure, exited = false;
  uiOut.on('data', chunk => { output += chunk.toString(); });
  const text = () => stripVTControlCharacters(output);
  const done = main({ args: [], services: { ...api, loadTuiState }, stdout: uiOut,
    renderApp: element => (instance = render(element, { stdout: uiOut, stderr: uiOut, stdin: uiIn, exitOnCtrlC: false, patchConsole: false })) });
  done.catch(error => { uiFailure = error; });
  const until = async predicate => {
    const deadline = Date.now() + 15000;
    while (Date.now() < deadline) {
      if (uiFailure) throw uiFailure;
      if (predicate()) return;
      await new Promise(resolve => setTimeout(resolve, 40));
    }
    assert.fail(`Empty-home UI did not reach expected state: ${text().slice(-2000)}`);
  };
  try {
    await until(() => text().includes('0 个任务'));
    output = ''; uiIn.write('1'); await until(() => text().includes('列表为空'));
    output = ''; uiIn.write('n'); await until(() => text().includes('创建任务') && text().includes('通用任务'));
    output = ''; uiIn.write('\u001b'); await until(() => text().includes('列表为空'));
    uiIn.write('q'); await done; exited = true;
    await assert.rejects(fetch(`${api.apiBaseUrl}/api/health`));
  } finally {
    if (instance && !exited) { instance.unmount(); await done.catch(() => {}); }
    instance?.cleanup(); uiIn.destroy(); uiOut.destroy();
  }
  const saved = await api.publishMissionDraft(draft);
  assert.equal(saved.started, false);
  assert.equal(saved.state.missionPaused, true);
  assert.equal(saved.project.sourceImport.repository, repository);
  assert.notEqual(saved.project.repository, repository);
  assert.equal(path.dirname(saved.project.root), api.projectHome, 'managed project uses the canonical storage root');
  assert.equal(saved.project.repository, path.join(saved.project.root, 'repository'));
  assert.equal(saved.project.sourceRoot, path.join(saved.project.root, 'sources'));
  const runtimeHealth = await get('/api/health');
  assert.equal(runtimeHealth.__bridge.runtimeDir, path.join(expectedTesterHome, 'runtime'));
  assert.ok(api.readRuntimePid(), 'PID is read from the same canonical Runtime directory');
  assert.equal(await readFile(path.join(saved.project.repository, 'run.py'), 'utf8'), '# dirty working copy must be imported\n');
  const mission = saved.state.missions.find((item) => item.id === saved.missionId);
  assert.equal(saved.state.missions.length, 1, 'only the explicitly created Mission exists');
  assert.deepEqual(mission.agent.artifacts, [], 'no fabricated C550 experience or context artifacts');
  assert.match(mission.experiment.id, /^experiment_/u, 'ordinary TUI Mission receives an experiment identity without another form field');
  assert.equal(mission.projectRoot, saved.project.root);
  assert.equal(mission.repository, saved.project.repository);
  assert.equal(path.resolve(api.rootDir, saved.state.workflowRecovery.worktree.path),
    path.join(saved.project.root, '.operator-studio', 'workspaces', saved.missionId, 'repository'));
  assert.deepEqual(mission.hardware, ['ascend-npu']);
  assert.equal(mission.operator, 'custom.operator');
  assert.equal(mission.agent.runId, null);
  assert.equal(mission.missionBudgetStartedAt, null);
  // Cross several real auto-tick intervals: no hardware or provider admission
  // is required for the client/draft path, and saved work cannot start itself.
  await new Promise((resolve) => setTimeout(resolve, 3500));
  const after = (await get('/api/state')).state;
  assert.equal(after.activeMissionId, saved.missionId);
  assert.equal(after.missionPaused, true);
  assert.equal(after.agent.runId, null);
  assert.equal((await get('/api/operator-tests')).tasks.length, 0);
  await assert.rejects(() => api.resumeMission(), { code: 'GENERIC_MISSION_BASELINE_NOT_READY' });
  await assert.rejects(() => api.publishMissionDraft({ ...draft, execution: 'start' }), { code: 'GENERIC_MISSION_BASELINE_NOT_READY' });
  await assert.rejects(() => api.publishMissionDraft({ ...draft, specPath: 'relative.json' }), { code: 'GENERIC_MISSION_SPEC_INVALID' });
  await assert.rejects(() => api.publishMissionDraft({ ...draft, timeBudget: '-1' }), { code: 'GENERIC_MISSION_SPEC_INVALID' });
  await assert.rejects(() => api.publishMissionDraft({ ...draft, execution: 'cloud' }), { code: 'GENERIC_MISSION_SPEC_INVALID' });
  const nonGit = path.join(home, 'not-a-git-repository');
  await mkdir(nonGit);
  await writeFile(path.join(nonGit, 'run.py'), '# source\n');
  await writeFile(path.join(nonGit, 'oracle.py'), '# oracle\n');
  await assert.rejects(() => api.publishMissionDraft({ ...draft, repository: nonGit }), { code: 'PROJECT_SOURCE_NOT_GIT' });
  await assert.rejects(() => api.publishMission({ profileId: 'not-a-profile' }), { code: 'TUI_PROFILE_NOT_PUBLISHABLE' });
  const unchanged = (await get('/api/state')).state;
  assert.equal(unchanged.activeMissionId, saved.missionId);
  assert.equal(unchanged.missionPaused, true);
  assert.notEqual(unchanged.iterationStats?.loopStatus, 'stopped', 'invalid input must not stop a current mission');
  const experiences = await api.loadProjectExperiences(saved.project.id);
  assert.ok(experiences && typeof experiences === 'object');
  assert.equal(git(['status', '--porcelain']), originalStatus);
  assert.equal(git(['rev-parse', 'HEAD']), originalHead);
  assert.throws(() => api.assertMissionExecutor(specification, { kind: 'local-c500' }), { code: 'MISSION_TARGET_BACKEND_MISMATCH' });
  const tritonCompatibility = { ...specification, implementation: { language: 'triton' } };
  assert.equal(api.assertMissionExecutor(tritonCompatibility, { kind: 'local-shared-gpu' }), tritonCompatibility,
    'compatibility names implemented software only; exact target-start/package qualification still gates Triton');
  assert.throws(() => api.assertMissionExecutor({ ...specification, implementation: { language: 'mxmaca-cpp-extension' } }, { kind: 'local-shared-gpu' }), { code: 'MISSION_LANGUAGE_BACKEND_UNSUPPORTED' });
  assert.equal(api.assertMissionExecutor(specification, { kind: 'local-shared-gpu' }), specification);
  // A complete baseline declaration does not authorize a provider run. Exercise
  // the actual atomic draft-start API with a deliberately unavailable provider.
  const readySpec = structuredClone(specification);
  readySpec.repository = saved.project.repository;
  readySpec.projectRoot = saved.project.root;
  readySpec.baseline = { kind: 'pytorch_reference', materializer: { status: 'completed', result: { runPy: '# test-only baseline; must never execute\n' } } };
  await assert.rejects(() => api.importMissionSpecification({ ...readySpec, hardware: ['ascend-npu'], start: true }), { code: 'MISSION_TARGET_BACKEND_MISMATCH' });
  assert.equal((await get('/api/state')).state.activeMissionId, saved.missionId);
  // Real HTTP intake can preserve multiple untouched paused Missions on one
  // Runtime. The option does not authorize generation, benchmarking or a stop.
  const intakePost = api.api.post, intakeGet = api.api.get;
  const intakeCalls = [];
  let preservedA, preservedB;
  try {
    api.api.post = async (route, body) => { intakeCalls.push(route); return intakePost(route, body); };
    preservedA = await api.importMissionSpecification({ ...specification, baseline: readySpec.baseline, title: 'Preserved paused A', start: false }, { preservePausedMission: true });
    preservedB = await api.importMissionSpecification({ ...specification, baseline: readySpec.baseline, title: 'Preserved paused B', start: false }, { preservePausedMission: true });
    assert.equal(intakeCalls.includes('/api/actions/stop-mission'), false);
    assert.notEqual(preservedA.project.id, preservedB.project.id, 'separate source intakes use distinct managed projects on the same Runtime');
    assert.notEqual(preservedA.project.id, saved.project.id);
    assert.equal(preservedB.state.activeProjectId, preservedB.project.id);
    for (const id of [saved.missionId, preservedA.missionId, preservedB.missionId]) {
      const retained = preservedB.state.missions.find(item => item.id === id);
      assert.equal(retained.status, 'ready');
      assert.equal(retained.missionPaused, true);
      assert.equal(retained.missionBudgetStartedAt, null);
      assert.equal(retained.agent.runId, null);
      assert.equal(retained.iterationStats.round, 0);
    }
    assert.equal((await get('/api/operator-tests')).tasks.length, 0);

    const safeState = (await get('/api/state')).state;
    const mutations = [
      ['unpaused projection', state => { state.missionPaused = false; }],
      ['unpaused saved Mission', state => { state.missions.find(item => item.id === state.activeMissionId).missionPaused = false; }],
      ['budget already started', state => { state.missionBudgetStartedAt = '2026-01-01T00:00:00.000Z'; }],
      ['Agent identity even after completion', state => { state.agent = { runId: 'old-agent', status: 'completed' }; }],
      ['Research identity', state => { state.researchAgent = { runId: 'old-research' }; }],
      ['Materializer identity', state => { state.baseline.materializer = { runId: 'old-materializer' }; }],
      ['test identity without a queue receipt', state => { state.benchmark = { testTaskId: 'old-test' }; }],
      ['nonzero round', state => { state.iterationStats.round = 1; }],
      ['unknown round', state => { delete state.iterationStats.round; }],
      ['release barrier without run IDs', state => { state.workflowRecovery = { resourceRelease: { confirmed: false, status: 'unconfirmed', resources: [] } }; }],
      ['missing active Mission identity', state => { state.missions = []; }],
    ];
    for (const [label, mutate] of mutations) {
      const altered = structuredClone(safeState); mutate(altered); intakeCalls.length = 0;
      api.api.get = async route => route === '/api/state' ? { state: altered } : intakeGet(route);
      api.api.post = async route => { intakeCalls.push(route); throw new Error('unsafe preserve must not mutate Runtime'); };
      await assert.rejects(() => api.importMissionSpecification(readySpec, { preservePausedMission: true }),
        { code: 'GENERIC_PAUSED_MISSION_PRESERVE_UNSAFE', status: 409 }, label);
      assert.deepEqual(intakeCalls, [], label);
    }
    for (const queue of [
      { tasks: [{ payload: { missionId: safeState.activeMissionId }, status: 'queued' }] },
      { tasks: [{ payload: { missionId: safeState.activeMissionId }, status: 'completed' }] },
      { tasks: [{}] }, {},
    ]) {
      intakeCalls.length = 0;
      api.api.get = async route => route === '/api/state' ? { state: structuredClone(safeState) }
        : route === '/api/operator-tests' ? queue : intakeGet(route);
      await assert.rejects(() => api.importMissionSpecification(readySpec, { preservePausedMission: true }),
        { code: 'GENERIC_PAUSED_MISSION_PRESERVE_UNSAFE', status: 409 });
      assert.deepEqual(intakeCalls, [], 'own or unknown queue evidence cannot be skipped');
    }
    api.api.get = intakeGet;
    await assert.rejects(() => api.importMissionSpecification({ ...readySpec, start: true }, { preservePausedMission: true }),
      { code: 'GENERIC_PAUSED_MISSION_PRESERVE_UNSAFE', status: 409 });
    assert.deepEqual(intakeCalls, [], 'preservation never combines with a start request');
    assert.equal((await get('/api/state')).state.activeMissionId, preservedB.missionId, 'unsafe observations do not change actual Runtime state');
  } finally { api.api.post = intakePost; api.api.get = intakeGet; }
  // Omitting the option keeps the original stop-before-import behavior.
  let ready;
  try {
    intakeCalls.length = 0;
    api.api.post = async (route, body) => { intakeCalls.push(route); return intakePost(route, body); };
    ready = await api.importMissionSpecification(readySpec);
    assert.equal(intakeCalls.filter(route => route === '/api/actions/stop-mission').length, 1);
    assert.equal(ready.state.missions.find(item => item.id === preservedB.missionId).iterationStats.loopStatus, 'stopped');
  } finally { api.api.post = intakePost; }
  console.log('generic TUI production API: shared Runtime paused intake, unsafe-state/queue rejection and default stop behavior passed');

  // Retained execution shape from the 2026-10-15 run: coarse status=ready,
  // loopStatus=stopped, original clocks/run IDs retained, and explicit release.
  // Seed only this test's stopped, offline temporary Runtime; no execution or
  // measured verdict is produced. Then exercise the real HTTP import path.
  await api.selectMission(preservedB.missionId);
  await api.stopProductionRuntime();
  const retainedStatePath = path.join(api.testerHome, 'data', 'mock-db.json');
  const retainedQueuePath = path.join(api.testerHome, 'runtime', 'operator-test-queue.jsonl');
  const originalRetainedState = await readFile(retainedStatePath, 'utf8');
  const retainedFixture = JSON.parse(originalRetainedState);
  const retainedId = preservedB.missionId;
  for (const snapshot of [retainedFixture, retainedFixture.missions.find(item => item.id === retainedId)]) {
    snapshot.status = 'ready'; snapshot.missionPaused = true; snapshot.stage = 'evidence';
    snapshot.missionBudgetStartedAt = '2026-10-15T19:26:51.717Z'; snapshot.missionBudgetMs = 2400000;
    snapshot.iterationStats = { ...snapshot.iterationStats, round: 0, loopStatus: 'stopped', loopStatusReason: 'stopped_by_tester',
      roundBudget: { roundId: retainedId + ':round:1', roundNumber: 1, startedAt: '2026-10-15T19:26:51.717Z',
        deadlineAt: '2026-10-15T19:41:51.717Z', budgetMs: 900000, status: 'completed', completedAt: '2026-10-15T19:38:27.241Z', elapsedMs: 695524 } };
    snapshot.agent = { ...snapshot.agent, runId: 'released-agent-fixture', status: 'completed', resourceRelease: { confirmed: true, status: 'confirmed' }, currentAction: null };
    snapshot.benchmark = { ...snapshot.benchmark, status: 'complete', testTaskId: 'released-test-fixture',
      experienceCollectionPending: true, resourceRelease: { confirmed: true, status: 'confirmed' } };
    snapshot.workflowRecovery = { ...snapshot.workflowRecovery, resourceRelease: {
      confirmed: true, status: 'confirmed', reason: 'mission_stop', resources: [], blocked: false, quarantined: false,
      requestedAt: '2026-10-15T19:42:05.588Z', deadline: '2026-10-15T19:42:10.588Z' } };
  }
  await writeFile(retainedStatePath, JSON.stringify(retainedFixture));
  const releasedTask = { taskId: 'released-test-fixture', status: 'completed', payload: { missionId: retainedId },
    resourceRelease: { confirmed: true, status: 'confirmed' }, completedAt: '2026-10-15T19:37:13.799Z' };
  const originalQueueFile = await readFile(retainedQueuePath, 'utf8').catch(error => { if (error.code === 'ENOENT') return ''; throw error; });
  await writeFile(retainedQueuePath, originalQueueFile + JSON.stringify(releasedTask) + '\n');
  await api.ensureProductionRuntime();
  const stoppedState = (await get('/api/state')).state;
  const stoppedMission = structuredClone(stoppedState.missions.find(item => item.id === retainedId));
  const stoppedQueue = await get('/api/operator-tests');
  assert.equal(stoppedMission.status, 'ready'); assert.equal(stoppedMission.iterationStats.loopStatus, 'stopped');
  try {
    intakeCalls.length = 0;
    api.api.post = async (route, body) => { intakeCalls.push(route); return intakePost(route, body); };
    const imported = await api.importMissionSpecification({ ...readySpec, start: false }, { preservePausedMission: true });
    assert.equal(intakeCalls.includes('/api/actions/stop-mission'), false, 'released stopped owner must not receive another stop');
    assert.notEqual(imported.missionId, retainedId);
    assert.deepEqual(imported.state.missions.find(item => item.id === retainedId), stoppedMission, 'old Mission canonical record must remain unchanged');
    assert.deepEqual(await get('/api/operator-tests'), stoppedQueue, 'import must retain the complete historical queue');
    const mutations = [
      ['active top-level loop', state => { state.iterationStats.loopStatus = 'running'; }],
      ['active stored loop', state => { state.missions.find(item => item.id === retainedId).iterationStats.loopStatus = 'running'; }],
      ['unpaused owner', state => { state.missionPaused = false; }],
      ['unknown stop release', state => { delete state.workflowRecovery.resourceRelease.confirmed; }],
      ['missing stored stop release', state => { delete state.missions.find(item => item.id === retainedId).workflowRecovery.resourceRelease; }],
      ['unreleased agent', state => { state.agent.resourceRelease.confirmed = false; }],
      ['unknown agent release', state => { delete state.agent.resourceRelease; }],
      ['busy agent', state => { state.agent.status = 'running'; }],
      ['unknown test release', state => { delete state.benchmark.resourceRelease; }],
    ];
    for (const [label, mutate] of mutations) {
      const altered = structuredClone(stoppedState); mutate(altered); intakeCalls.length = 0;
      api.api.get = async route => route === '/api/state' ? { state: altered } : route === '/api/operator-tests' ? stoppedQueue : intakeGet(route);
      api.api.post = async route => { intakeCalls.push(route); throw new Error('unsafe stopped preservation cannot mutate Runtime'); };
      await assert.rejects(() => api.importMissionSpecification({ ...readySpec, start: false }, { preservePausedMission: true }),
        { code: 'GENERIC_PAUSED_MISSION_PRESERVE_UNSAFE', status: 409 }, label);
      assert.deepEqual(intakeCalls, [], label);
    }
    for (const task of [
      { ...releasedTask, status: 'running' }, { ...releasedTask, status: 'waiting' },
      { ...releasedTask, status: 'unknown' }, { ...releasedTask, resourceRelease: { confirmed: false } },
      { ...releasedTask, resourceRelease: undefined }, { status: 'completed', resourceRelease: { confirmed: true } },
      { ...releasedTask, missionId: 'conflicting-owner' }, { ...releasedTask, missionId: '' },
    ]) {
      intakeCalls.length = 0;
      api.api.get = async route => route === '/api/state' ? { state: structuredClone(stoppedState) }
        : route === '/api/operator-tests' ? { tasks: [task] } : intakeGet(route);
      await assert.rejects(() => api.importMissionSpecification({ ...readySpec, start: false }, { preservePausedMission: true }),
        { code: 'GENERIC_PAUSED_MISSION_PRESERVE_UNSAFE', status: 409 });
      assert.deepEqual(intakeCalls, [], 'busy, unbound or unknown historical release cannot be inferred');
    }
  } finally { api.api.post = intakePost; api.api.get = intakeGet; }
  // End this offline-seeded fixture scope before the original empty-queue
  // cases continue. Restore only this test's own stopped temporary Runtime.
  await api.stopProductionRuntime();
  await writeFile(retainedStatePath, originalRetainedState);
  await writeFile(retainedQueuePath, originalQueueFile);
  assert.equal(await readFile(retainedStatePath, 'utf8'), originalRetainedState);
  assert.equal(await readFile(retainedQueuePath, 'utf8'), originalQueueFile);
  await api.ensureProductionRuntime();
  assert.deepEqual((await get('/api/state')).state.missions, JSON.parse(originalRetainedState).missions);
  assert.equal((await get('/api/operator-tests')).tasks.length, 0, 'the retained-history fixture cannot contaminate the original empty-queue scope');
  console.log('generic TUI production API: released stopped intake retains real Runtime records and rejects active/unknown release');

  const reopened = await api.selectMission(saved.missionId);
  assert.equal(reopened.state.activeMissionId, saved.missionId);
  assert.deepEqual(reopened.state.missions.find((item) => item.id === saved.missionId).experiment, mission.experiment, 'selection/reload preserves experiment identity');
  assert.equal(reopened.state.missionPaused, true, 'opening a saved Mission does not resume it');
  assert.equal(reopened.state.agent.runId, null);
  assert.equal(reopened.state.missionBudgetStartedAt, null);
  assert.equal((await get('/api/operator-tests')).tasks.length, 0);
  await assert.rejects(() => api.selectMission('missing-mission'), { code: 'MISSION_NOT_FOUND' });
  await assert.rejects(() => api.selectMission(''), { code: 'TUI_MISSION_SELECTION_INVALID' });
  assert.equal((await get('/api/state')).state.activeMissionId, saved.missionId, 'invalid selection does not change the active Mission');
  const selectionPost = api.api.post;
  try {
    const selectionRoutes = [];
    api.api.post = async (route) => { selectionRoutes.push(route); return { state: reopened.state }; };
    await assert.rejects(() => api.selectMission('other/id'), { code: 'TUI_MISSION_SELECTION_MISMATCH' });
    assert.deepEqual(selectionRoutes, ['/api/missions/other%2Fid/select']);
  } finally { api.api.post = selectionPost; }
  await api.selectMission(ready.missionId);
  console.log('generic TUI production API: exact Mission selection over real HTTP, no automatic start/test, missing ID refusal and mismatched receipt rejection passed');
  const startResponse = await fetch(`${api.apiBaseUrl}/api/missions/${ready.missionId}/runs`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ startDraft: true }),
  });
  assert.equal(startResponse.status, 503, JSON.stringify(await startResponse.json()));
  const failedStart = (await get('/api/state')).state;
  assert.equal(failedStart.missionPaused, true, 'failed provider admission cannot unpause saved work');
  assert.equal(failedStart.agent.runId, null);
  assert.equal((await get('/api/operator-tests')).tasks.length, 0);

  const form = {
    mode: 'generic', inputMode: 'form', execution: 'save', repository, operator: 'user.affine', goal: 'Preserve y=x+1',
    language: 'pytorch-python', target: 'ascend-npu', targetArchitecture: 'ascend-test-arch', baselineFile: 'reference.py', dependencyFiles: '',
    semanticInputs: 'x:float32[N]@contiguous', semanticOutputs: 'y:float32[N]@contiguous',
    semanticMath: 'y = x + 1', semanticConstraints: 'no input mutation', semanticBoundaries: 'empty input returns empty',
    seed: '0', requestedCases: '1', requiredCategories: 'minimal', atol: '1e-3', rtol: '0',
    requiredProfiles: 'primary', primaryProfile: 'primary', warmup: '50', repeats: '200', settleTolerance: '0.02', maxSettlements: '8',
    timeBudget: '60000',
  };
  const formSaved = await api.publishMissionDraft(form);
  const formMission = formSaved.state.missions.find((item) => item.id === formSaved.missionId);
  assert.equal(path.dirname(formMission.projectRoot), api.projectHome, 'form import also uses the canonical project parent');
  assert.equal(formMission.repository, path.join(formMission.projectRoot, 'repository'));
  assert.equal(formSaved.started, false);
  assert.equal(formSaved.state.missionPaused, true);
  assert.equal(formMission.executionMode, 'iterate');
  assert.equal(formMission.targetProfile.architecture, 'ascend-test-arch');
  assert.equal(formMission.targetProfile.source, 'user-declared');
  await api.stopProductionRuntime();
  const restartedMission = (await getAfterRestart()).state.missions.find(item => item.id === formSaved.missionId);
  assert.deepEqual(restartedMission.targetProfile, formMission.targetProfile);
  assert.equal(restartedMission.iterationStats.resolvedTarget, undefined);
  assert.equal(formMission.testMatrix.testSpec.generation.seed, 0, 'zero seed must survive actual Mission normalization');
  assert.deepEqual(formMission.semanticSnapshot.semanticContract.inputs, [{ name: 'x', dtype: 'float32', shape: ['N'], layout: 'contiguous' }]);
  assert.equal(formMission.semanticSnapshot.semanticContract.math.formula, 'y = x + 1');
  assert.deepEqual(formMission.semanticSnapshot.semanticContract.invariants, ['no input mutation']);
  assert.deepEqual(formMission.semanticSnapshot.semanticContract.edgeCases.behavior, ['empty input returns empty']);
  assert.equal(formMission.baseline.status, 'missing');
  assert.equal(formMission.baseline.evidence, null);
  assert.equal(formMission.baseline.source.authority, 'user-provided');
  assert.equal(formMission.baseline.source.contentDigest, `sha256:${createHash('sha256').update(baselineCode).digest('hex')}`);
  assert.equal(formMission.baseline.materializer.status, 'completed', 'only the imported file artifact is ready');
  assert.equal(formMission.baseline.materializer.result.runPy, baselineCode);
  assert.equal(formMission.baseline.materializer.result.report.tested, false);
  assert.equal(formMission.baseline.sourcePolicy.requireAuthority, false);
  assert.equal((await get('/api/operator-tests')).tasks.length, 0);

  const invalidRoot = path.join(repository, 'test-invalid');
  await mkdir(invalidRoot);
  await writeFile(path.join(invalidRoot, 'empty.py'), '');
  await writeFile(path.join(invalidRoot, 'large.py'), '#'.repeat(200_001));
  await writeFile(path.join(invalidRoot, 'bad.py'), 'def run(x):\n    return x\n');
  await writeFile(path.join(invalidRoot, 'utf8.py'), Buffer.from([0xff, 0xfe, 0xfd]));
  await link(path.join(repository, 'reference.py'), path.join(invalidRoot, 'hard.py'));
  await assert.rejects(() => api.publishMissionDraft({ ...form, baselineFile: 'test-invalid/hard.py' }), { code: 'GENERIC_BASELINE_FILE_INVALID' });
  await rm(path.join(invalidRoot, 'hard.py'));
  await symlink(path.join(repository), path.join(invalidRoot, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
  for (const [baselineFile, code] of [
    ['../reference.py', 'GENERIC_MISSION_SPEC_INVALID'], ['run.py', 'GENERIC_BASELINE_NOT_INDEPENDENT'],
    ['missing.py', 'GENERIC_BASELINE_FILE_INVALID'], ['test-invalid/empty.py', 'GENERIC_BASELINE_FILE_INVALID'],
    ['test-invalid/large.py', 'GENERIC_BASELINE_FILE_INVALID'], ['test-invalid/bad.py', 'GENERIC_BASELINE_CONTRACT_INVALID'],
    ['test-invalid/utf8.py', 'GENERIC_BASELINE_FILE_INVALID'], ['test-invalid/linked/reference.py', 'GENERIC_BASELINE_FILE_INVALID'],
  ]) await assert.rejects(() => api.publishMissionDraft({ ...form, baselineFile }), { code }, baselineFile);
  assert.equal((await get('/api/state')).state.activeMissionId, formSaved.missionId, 'bad baseline does not stop or replace current Mission');
  assert.equal((await get('/api/state')).state.missionPaused, true);
  await assert.rejects(() => api.publishMissionDraft({ ...form, dependencyFiles: 'not-found.py' }), { code: 'GENERIC_SOURCE_FILE_INVALID' });
  await assert.rejects(() => api.publishMissionDraft({ ...form, dependencyFiles: 'test-invalid/linked/run.py' }), { code: 'GENERIC_SOURCE_FILE_INVALID' });
  const entryMissing = path.join(home, 'missing-entry');
  await mkdir(entryMissing);
  await writeFile(path.join(entryMissing, 'reference.py'), baselineCode);
  await assert.rejects(() => api.publishMissionDraft({ ...form, repository: entryMissing }), { code: 'GENERIC_SOURCE_FILE_INVALID' });
  assert.equal((await get('/api/state')).state.activeMissionId, formSaved.missionId, 'missing entry/dependency refuses before old Mission stop');
  // Remove only the owned junction itself before recursive temporary cleanup.
  await rm(path.join(invalidRoot, 'linked'), { recursive: false });

  // Pending input budget counts both the declared source bytes and the separate
  // independent oracle. Prove exact-boundary admission and one-byte rejection
  // before any Runtime/API call; no provider or hardware is involved.
  const sourceRunBytes = Buffer.byteLength(await readFile(path.join(repository, 'run.py'), 'utf8'));
  const oracleBytes = Buffer.byteLength(baselineCode, 'utf8');
  const firstPartSize = 2 * 1024 * 1024;
  const secondPartSize = 4 * 1024 * 1024 - sourceRunBytes - oracleBytes * 2 - firstPartSize;
  await writeFile(path.join(invalidRoot, 'part-a.dat'), Buffer.alloc(firstPartSize));
  await writeFile(path.join(invalidRoot, 'part-b.dat'), Buffer.alloc(secondPartSize));
  const largeForm = { ...form, execution: 'generate-only', dependencyFiles: 'test-invalid/part-a.dat, test-invalid/part-b.dat' };
  const sizeBoundaryGet = api.api.get;
  const sizeBoundaryFetch = globalThis.fetch;
  let projectReads = 0;
  try {
    api.api.get = async (route) => {
      if (route === '/api/projects') { projectReads++; throw Object.assign(new Error('size boundary admitted'), { code: 'SIZE_BOUNDARY_ADMITTED' }); }
      return sizeBoundaryGet(route);
    };
    await assert.rejects(() => api.publishMissionDraft(largeForm), { code: 'SIZE_BOUNDARY_ADMITTED' });
    assert.equal(projectReads, 1, 'exactly 4 MiB is allowed');
    await writeFile(path.join(invalidRoot, 'part-b.dat'), Buffer.alloc(secondPartSize + 1));
    globalThis.fetch = async () => { throw new Error('oversized input must fail before contacting Runtime'); };
    await assert.rejects(() => api.publishMissionDraft(largeForm), { code: 'GENERIC_GENERATION_INPUT_TOO_LARGE' });
    await assert.rejects(() => api.importMissionSpecification({
      ...specification, executionMode: 'generate-only', start: false,
      baseline: { materializer: { status: 'completed', result: { runPy: '汉'.repeat(1_400_000) } } },
    }), { code: 'GENERIC_GENERATION_INPUT_TOO_LARGE' }, 'inline baseline uses UTF-8 byteLength, not character count');
    assert.equal(projectReads, 1, 'over-budget inputs never reach project import or old Mission stop');
    globalThis.fetch = sizeBoundaryFetch;
    await assert.rejects(() => api.publishMissionDraft({ ...largeForm, execution: 'save' }), { code: 'SIZE_BOUNDARY_ADMITTED' });
    assert.equal(projectReads, 2, 'ordinary iterate keeps its existing 8 MiB source limit');
  } finally { api.api.get = sizeBoundaryGet; globalThis.fetch = sizeBoundaryFetch; }

  // Actual HTTP history and exact display-snapshot export require no model/GPU.
  const historyMission = (await api.loadProductionState()).mission.id;
  const historyDocument = await api.loadMissionHistory(historyMission);
  assert.equal(historyDocument.report.missionId, historyMission);
  assert.ok(historyDocument.records.some(record => record.kind === 'mission'));
  const historyExportA = await api.exportMissionHistory(historyMission, historyDocument);
  const historyExportB = await api.exportMissionHistory(historyMission, historyDocument);
  assert.notEqual(historyExportA, historyExportB, 'Separate exports do not overwrite earlier evidence');
  assert.deepEqual(JSON.parse(await readFile(historyExportA, 'utf8')), historyDocument);
  await assert.rejects(() => api.exportMissionHistory('foreign', historyDocument), { code: 'MISSION_HISTORY_IDENTITY_MISMATCH' });

  // A stale/malicious project response cannot substitute a different baseline.
  const originalGet = api.api.get;
  const originalPost = api.api.post;
  const calls = [];
  try {
    const alternate = path.join(home, 'different-snapshot');
    await mkdir(alternate);
    await writeFile(path.join(alternate, 'reference.py'), `${baselineCode}# drift\n`);
    api.api.get = async (route) => route === '/api/projects'
      ? { projects: [{ id: 'drift-project', root: repository, repository: alternate }], activeProjectId: 'drift-project' }
      : originalGet(route);
    api.api.post = async (route, body) => { calls.push(route); return originalPost(route, body); };
    await assert.rejects(() => api.publishMissionDraft(form), { code: 'GENERIC_BASELINE_SNAPSHOT_CHANGED' });
    assert.equal(calls.length, 0, 'snapshot mismatch must be detected before stop/select/create');
  } finally { api.api.get = originalGet; api.api.post = originalPost; }

  // Real import/create, stub only /runs: an unavailable Ascend executor must not
  // reject generation; the retained backend receives the exact paused draft.
  let forwarded;
  try {
    api.api.post = async (route, body) => {
      if (route.endsWith('/runs')) {
        forwarded = { route, body };
        return { state: (await get('/api/state')).state, runId: 'api-port-fixture-only' };
      }
      return originalPost(route, body);
    };
    const generated = await api.publishMissionDraft({ ...form, execution: 'generate-only' });
    assert.equal(generated.started, true);
    assert.equal(forwarded.body.startDraft, true);
    assert.equal(generated.state.missionPaused, true, 'stub does not run/unpause the real Runtime');
    assert.equal(generated.state.missions.find((item) => item.id === generated.missionId).executionMode, 'generate-only');
  } finally { api.api.post = originalPost; }
  // The real /runs endpoint must retain Agent preflight, despite bypassing GPU
  // preflight; this installation deliberately has no Agent executable.
  await assert.rejects(() => api.resumeMission(), (error) => error.status === 503 && !/MISSION_TARGET_BACKEND_MISMATCH|LOCAL_C500/.test(error.code || ''));
  const generationFailed = (await get('/api/state')).state;
  assert.equal(generationFailed.missionPaused, true);
  assert.equal(generationFailed.agent.runId, null);
  assert.equal((await get('/api/operator-tests')).tasks.length, 0);

  // Verify exported bytes come from the frozen bundle query; no workspace read
  // and no resume/reset command is allowed for an already-started generation.
  const pending = { candidateId: 'frozen-1', candidateDigest: 'sha256:frozen', runId: 'run-frozen' };
  const frozenBundle = { schemaVersion: 'test.frozen-bundle/v1', files: [{ path: 'run.py', content: 'original frozen bytes' }] };
  const actual = (await get('/api/state')).state;
  const projection = structuredClone(actual);
  const active = projection.missions.find((item) => item.id === projection.activeMissionId);
  active.executionMode = 'generate-only';
  projection.iterationStats.pendingValidation = pending;
  active.iterationStats.pendingValidation = pending;
  const exportReads = [];
  try {
    api.api.get = async (route) => {
      exportReads.push(route);
      if (route === '/api/state') return { state: projection };
      if (route.endsWith('/pending-candidate')) return { pendingValidation: pending, bundle: frozenBundle };
      return originalGet(route);
    };
    api.api.post = async () => { throw new Error('generation waiting must never resume/reset'); };
    await assert.rejects(() => api.resumeMission(), { status: 409, code: 'GENERATION_ONLY_TEST_NOT_ENABLED' });
    const exported = JSON.parse(await readFile(await api.exportMission(), 'utf8'));
    assert.equal(exported.schemaVersion, 'operator-studio.mission-export/v1');
    assert.deepEqual(exported.pendingCandidate, { pendingValidation: pending, bundle: frozenBundle });
    assert.ok(exportReads.includes(`/api/missions/${active.id}/pending-candidate`));
    api.api.get = async (route) => route.endsWith('/pending-candidate')
      ? { pendingValidation: { ...pending, candidateId: 'different' }, bundle: frozenBundle }
      : route === '/api/state' ? { state: projection } : originalGet(route);
    await assert.rejects(() => api.exportMission(), { code: 'PENDING_CANDIDATE_EXPORT_INVALID' });
    assert.deepEqual(JSON.parse(await readFile(path.join(api.exportHome, `${active.id}.json`), 'utf8')), exported, 'failed export never replaces the previous artifact');
  } finally { api.api.get = originalGet; api.api.post = originalPost; }
  assert.equal(git(['status', '--porcelain']), originalStatus);
  assert.equal(git(['rev-parse', 'HEAD']), originalHead);
  assert.equal(await readFile(path.join(repository, 'run.py'), 'utf8'), '# dirty working copy must be imported\n');
  assert.equal(await readFile(path.join(repository, 'reference.py'), 'utf8'), baselineCode);
  assert.equal(await readFile(path.join(repository, 'untracked.txt'), 'utf8'), 'keep this\n');
  // User-selected files need no Git repository or managed directory knowledge.
  const materials = path.join(home, '普通 算子文件');
  await mkdir(path.join(materials, 'deps'), { recursive: true });
  await writeFile(path.join(materials, 'reference.py'), baselineCode);
  await writeFile(path.join(materials, 'deps', 'helper.py'), '# retained relative path\n');
  const intake = await api.previewMissionSources([materials]);
  const managed = { ...form, repository: '', sourceMode: 'managed', sourceSelections: intake.selections, importedFiles: intake.files,
    sourcePolicy: intake.sourcePolicy, sourceReviewDigest: intake.reviewDigest, sourceExcludedFiles: intake.excludedFiles, sourceGeneratedFiles: intake.generatedFiles };
  await assert.rejects(api.publishMissionDraft({ ...managed, sourceReviewDigest: '' }), { code: 'MISSION_SOURCE_CONFIRMATION_REQUIRED' });
  await assert.rejects(api.publishMissionDraft({ ...managed, sourceReviewDigest: 'sha256:changed' }), { code: 'MISSION_SOURCE_IMPORT_INVALID' });
  const firstManaged = await api.publishMissionDraft(managed);
  const secondManaged = await api.publishMissionDraft({ ...managed, goal: 'Second independent managed task' });
  assert.notEqual(firstManaged.project.id, secondManaged.project.id, 'same storage prefix must never collide');
  assert.notEqual(firstManaged.project.repository, secondManaged.project.repository);
  assert.equal(secondManaged.state.projects.some((item) => item.id === firstManaged.project.id), true);
  assert.equal(await readFile(path.join(firstManaged.project.repository, 'deps', 'helper.py'), 'utf8'), '# retained relative path\n');
  const managedMission = secondManaged.state.missions.find((item) => item.id === secondManaged.missionId);
  assert.equal(managedMission.baseline.materializer.result.runPy, baselineCode);
  assert.equal(managedMission.baseline.evidence, null);
  const emptyIntake = await api.previewMissionSources([]);
  const blank = await api.publishMissionDraft({ ...managed, sourceSelections: emptyIntake.selections, importedFiles: emptyIntake.files, baselineFile: '',
    sourcePolicy: emptyIntake.sourcePolicy, sourceReviewDigest: emptyIntake.reviewDigest, sourceExcludedFiles: emptyIntake.excludedFiles, sourceGeneratedFiles: emptyIntake.generatedFiles });
  const blankMission = blank.state.missions.find((item) => item.id === blank.missionId);
  assert.equal(blank.started, false);
  assert.equal(blank.state.missionPaused, true);
  assert.notEqual(blankMission.baseline.materializer?.status, 'completed');
  assert.match(await readFile(path.join(blank.project.repository, 'run.py'), 'utf8'), /NotImplementedError/);
  assert.equal(existsSync(path.join(materials, '.git')), false, 'no initialization in user files');
  assert.equal(await readFile(path.join(materials, 'reference.py'), 'utf8'), baselineCode);
  await writeFile(path.join(materials, 'deps', 'helper.py'), '# changed after selection\n');
  await assert.rejects(api.publishMissionDraft(managed), { code: 'MISSION_SOURCE_IMPORT_INVALID' });
  assert.equal((await get('/api/state')).state.activeMissionId, blank.missionId, 'stale import leaves active Mission unchanged');
  assert.deepEqual(await readdir(path.join(api.testerHome, 'intakes')), [], 'temporary intake snapshots are removed');
  {
  // Save incomplete configuration, restart the real Runtime, reopen, then
  // finish it after the original material was moved. No hardware/Agent needed.
  const { createMissionDraft } = await import('../tools/local-c500-tester/mission-form.mjs');
  const prepIntake = await api.previewMissionSources([materials]);
  const beforePreparation = (await get('/api/state')).state;
  const prep = await api.saveMissionConfigurationDraft({ ...createMissionDraft(), operator: 'affine', goal: 'lower latency', target: 'nvidia-gpu', targetArchitecture: 'sm86', maxRegressionPercent: '3',
    sourceSelections: prepIntake.selections, importedFiles: prepIntake.files, sourcePolicy: prepIntake.sourcePolicy,
    sourceReviewDigest: prepIntake.reviewDigest, sourceExcludedFiles: prepIntake.excludedFiles, sourceGeneratedFiles: prepIntake.generatedFiles });
  assert.equal(prep.state.activeMissionId, beforePreparation.activeMissionId);
  assert.equal(prep.state.activeProjectId, beforePreparation.activeProjectId);
  assert.equal(prep.state.missions.length, beforePreparation.missions.length);
  assert.notEqual(prep.draft.form.sourceSelections[0], materials);
  await writeFile(path.join(materials, 'reference.py'), '# original is no longer the baseline\n');
  await api.stopProductionRuntime();
  const reopened = (await api.loadMissionConfigurationDraft(prep.draft.id)).draft;
  assert.equal(reopened.form.language, '');
  assert.equal(reopened.form.targetArchitecture, 'sm86');
  assert.equal(reopened.form.acceptancePolicyMode, 'protected');
  assert.equal(reopened.form.protectedProfiles, 'all');
  assert.equal(reopened.form.maxRegressionPercent, '3', 'custom business bound survives real Runtime restart/reopen');
  assert.equal(await readFile(path.join(reopened.form.sourceSelections[0], 'reference.py'), 'utf8'), baselineCode);
  const identity = { draftId: reopened.id, draftRevision: reopened.revision };
  const updated = await api.saveMissionConfigurationDraft({ ...reopened.form, ...identity, language: 'pytorch-python' });
  assert.equal(updated.state.projects.length, prep.state.projects.length, 'unchanged material snapshot is reused');
  await assert.rejects(api.saveMissionConfigurationDraft({ ...reopened.form, ...identity }), { code: 'MISSION_DRAFT_CONFLICT' });
  await assert.rejects(api.publishMissionDraft({ ...reopened.form, ...identity }), /必须明确填写|请选择/u);
  assert.equal((await api.loadMissionConfigurationDraft(reopened.id)).draft.revision, updated.draft.revision);
  const promoted = await api.publishMissionDraft({ ...form, ...updated.draft.form,
    ...Object.fromEntries(Object.entries(form).filter(([key]) => !['repository', 'sourceMode'].includes(key))),
    sourceMode: 'managed', repository: '', draftId: reopened.id, draftRevision: updated.draft.revision });
  assert.equal(promoted.started, false);
  assert.equal(promoted.state.missionDrafts.some((item) => item.id === reopened.id), false);
  const promotedMission = promoted.state.missions.find((item) => item.id === promoted.missionId);
  assert.equal(promotedMission.baseline.materializer.result.runPy, baselineCode);
  assert.equal(promotedMission.testMatrix.testSpec.acceptancePolicy.schemaVersion, 'operator-studio.acceptance-policy/v1');
  assert.equal(promotedMission.testMatrix.testSpec.acceptancePolicy.maxRegressionFraction, 0.03);
  assert.deepEqual(promotedMission.testMatrix.testSpec.acceptancePolicy.protectedProfiles, promotedMission.testMatrix.testSpec.benchmark.requiredProfiles);
  assert.equal(promotedMission.testMatrix.testSpec.acceptancePolicy.successTarget.mode, 'strict-improvement');
  await assert.rejects(api.loadMissionConfigurationDraft(reopened.id), { code: 'MISSION_DRAFT_NOT_FOUND' });
  }
  // Real HTTP import with the legal partial sourcePolicy that previously took
  // PATCH-unpause. No held-out task/specification or measured baseline is used.
  {
    const imported = await api.importMissionSpecification({ ...specification,
      title: 'Partial policy affine draft', sourcePolicy: { webResearchEnabled: false },
      baselineFile: 'reference.py', testScenario: { fixedRounds: 5 }, missionBudgetMs: 600000,
      sourceFiles: [{ path: 'run.py', role: 'entrypoint' }, { path: 'reference.py', role: 'oracle' }], start: false });
    const initial = structuredClone(imported.state);
    const owner = initial.missions.find(item => item.id === imported.missionId);
    assert.equal(owner.sourcePolicy.mode, undefined);
    assert.equal(owner.semanticSnapshot.status, 'draft');
    assert.equal(owner.baseline.materializer.status, 'completed');
    assert.equal(owner.missionBudgetStartedAt, null);
    // The real HTTP Runtime has an unavailable Agent/device by construction.
    // Failed Doctor must preserve this imported draft rather than PATCH it.
    await assert.rejects(api.resumeMission(), { code: 'LOCAL_C500_PREFLIGHT_FAILED' });
    const afterDenied = (await get('/api/state')).state;
    assert.equal(afterDenied.missionPaused, true);
    assert.equal(afterDenied.missionBudgetStartedAt, null);
    assert.equal(afterDenied.missions.find(item => item.id === owner.id).missionBudgetStartedAt, null);
    assert.equal(afterDenied.agent.runId, null);

    // Compose the actual exported client with real RunService/WorkflowPolicy.
    // Network/preflight process effects are narrow CPU ports in this block;
    // success below is application integration, not hardware or HTTP arming.
    const domain = createMissionProjectState({ rootDir: '', workspaceDir: '',
      workspaceDirForMission: id => `memory/${id}`, missionSourceDirFor: id => `memory/${id}/sources` });
    let persisted = structuredClone(initial), clock = Date.now();
    const calls = { runs: 0, patches: 0, provider: 0, device: 0, cpuDoctor: 0, saves: 0 };
    const { guardMutation } = createWorkflowCommandPolicy({ normalizeMissionBudgetMs, now: () => new Date(clock) });
    const runs = createRunService({ loadState: async () => persisted,
      persistState: async state => { calls.saves++; domain.projectActiveMission(state); persisted = structuredClone(state); return persisted; },
      missionState: domain, guardMutation, nowMs: () => clock,
      executeCommand: async () => { calls.provider++; throw new Error('Bounded draft must arm before a Provider command'); },
      journal: {}, registry: {}, agentRuntime: { describe: async () => ({ mode: 'cpu-admission-port' }) },
      buildRuntimePreflight: async () => ({ ready: true, workspace: 'memory/workspace' }),
      assertTargetReady: async () => {}, assertMissionIntent: () => {},
      isStrictZeroSourceMission, isFixedOperatorMission, selectResearchBaselineSource });
    const realGet = api.api.get, realPost = api.api.post, realPatch = api.api.patch;
    const realFetch = globalThis.fetch, realSpawnSync = childProcess.spawnSync;
    try {
      api.api.get = async route => route === '/api/state' ? { state: structuredClone(persisted) }
        : route === '/api/runtime/preflight' ? { preflight: { ready: true } } : realGet(route);
      api.api.post = async (route, body) => {
        assert.equal(route, `/api/missions/${owner.id}/runs`); assert.equal(body.startDraft, true);
        calls.runs++; return (await runs.start(owner.id, body)).payload;
      };
      api.api.patch = async () => { calls.patches++; throw new Error('Fresh imported source draft must not PATCH-unpause'); };
      globalThis.fetch = async (input, init) => {
        const response = await realFetch(input, init);
        if (String(input) !== `${api.apiBaseUrl}/api/health`) return response;
        const health = await response.json();
        return new Response(JSON.stringify({ ...health, runtime: { ...health.runtime, connected: true } }), { status: response.status });
      };
      childProcess.spawnSync = (command, args, options) => {
        assert.equal(command, process.env.OPERATOR_GPU_PYTHON, 'only the Doctor interpreter is a CPU port');
        calls.cpuDoctor++;
        if (args[0] === '--version') return { status: 0, stdout: 'Python CPU fixture', stderr: '' };
        assert.equal(args[0], '-c');
        return { status: 0, stdout: JSON.stringify({ available: true, ranOnDevice: true,
          device: 'CPU Doctor fixture only', capability: 'fixture', torch: 'fixture', cudaBuild: 'fixture' }), stderr: '' };
      };
      syncBuiltinESMExports();
      const response = await api.resumeMission();
      assert.equal(response.armed, true); assert.equal(response.runId, null);
      const active = persisted.missions.find(item => item.id === owner.id);
      assert.equal(active.semanticSnapshot.status, 'frozen');
      assert.deepEqual(persisted.semanticSnapshot, active.semanticSnapshot);
      assert.equal(persisted.missionBudgetStartedAt, new Date(clock).toISOString());
      assert.equal(active.missionBudgetStartedAt, persisted.missionBudgetStartedAt);
      assert.equal(persisted.iterationStats.roundBudget.roundId, `${owner.id}:round:1`);
      assert.deepEqual(active.iterationStats.roundBudget, persisted.iterationStats.roundBudget);
      assert.deepEqual(persisted.testMatrix, initial.testMatrix);
      assert.deepEqual(active.testMatrix, owner.testMatrix);
      assert.deepEqual(active.sourcePolicy, owner.sourcePolicy);
      assert.deepEqual(active.baseline, owner.baseline, 'arming cannot manufacture measured baseline evidence');
      const originalBudget = structuredClone(persisted.iterationStats.roundBudget);
      const originalStart = persisted.missionBudgetStartedAt;
      clock += 1000;
      assert.equal((await api.api.get('/api/state')).state.missionBudgetStartedAt, originalStart);
      domain.selectMission(persisted, owner.id);
      ensureRoundBudgetStarted(persisted, { nowMs: clock });
      assert.deepEqual(persisted.iterationStats.roundBudget, originalBudget);
      assert.equal(persisted.missionBudgetStartedAt, originalStart);
      await assert.rejects(runs.start(owner.id, { startDraft: true }), { code: 'MISSION_DRAFT_START_INVALID' });
      assert.equal(calls.runs, 1); assert.equal(calls.patches, 0); assert.equal(calls.saves, 1);
      assert.equal(calls.provider, 0); assert.equal(calls.device, 0); assert.ok(calls.cpuDoctor > 0);

      // Missing artifacts must be refused before Doctor or the run request.
      persisted = structuredClone(initial); persisted.baseline.materializer = { status: 'idle' };
      await assert.rejects(api.resumeMission(), { code: 'GENERIC_MISSION_BASELINE_NOT_READY' });
      assert.equal(calls.runs, 1); assert.equal(calls.patches, 0);
      // Source-bound stopped and strict unauthorized drafts reach the original
      // service guards. They cannot obtain a clock through a fallback PATCH.
      for (const [variant, code] of [['stopped', 'MISSION_DRAFT_START_INVALID'], ['strict', 'BASELINE_SOURCE_UNRESOLVED']]) {
        persisted = structuredClone(initial);
        const saved = persisted.missions.find(item => item.id === owner.id);
        if (variant === 'stopped') {
          persisted.iterationStats.loopStatus = 'stopped'; saved.iterationStats.loopStatus = 'stopped';
        } else saved.sourcePolicy.strictZeroSource = true;
        const before = structuredClone(persisted);
        await assert.rejects(api.resumeMission(), { code });
        assert.deepEqual(persisted, before); assert.equal(calls.patches, 0);
      }
      // Explicit research and legacy resumes retain their original domain
      // transition; an already started source Mission never gets a new clock.
      const runRequests = calls.runs;
      for (const variant of ['explicit-research', 'legacy', 'already-started']) {
        persisted = structuredClone(initial);
        const saved = persisted.missions.find(item => item.id === owner.id);
        if (variant === 'explicit-research') saved.sourcePolicy = { mode: 'agent-research-only', strictZeroSource: true };
        if (variant === 'legacy') { delete saved.sourceFiles; saved.sourcePolicy = null; }
        if (variant === 'already-started') {
          persisted.missionBudgetStartedAt = saved.missionBudgetStartedAt = new Date(clock - 1000).toISOString();
          ensureRoundBudgetStarted(persisted, { nowMs: clock - 1000 });
          domain.projectActiveMission(persisted);
        }
        const start = persisted.missionBudgetStartedAt, budget = structuredClone(persisted.iterationStats.roundBudget);
        api.api.patch = async (route, body) => {
          assert.equal(route, '/api/state'); assert.deepEqual(body, { missionPaused: false });
          domain.resumeMissionState(persisted); domain.projectActiveMission(persisted);
          return { state: structuredClone(persisted) };
        };
        await api.resumeMission();
        assert.equal(calls.runs, runRequests, `${variant} must retain the existing resume route`);
        assert.equal(persisted.missionBudgetStartedAt, start);
        assert.equal(persisted.missions.find(item => item.id === owner.id).missionBudgetStartedAt, start);
        assert.deepEqual(persisted.iterationStats.roundBudget, budget);
      }
    } finally {
      api.api.get = realGet; api.api.post = realPost; api.api.patch = realPatch;
      globalThis.fetch = realFetch; childProcess.spawnSync = realSpawnSync; syncBuiltinESMExports();
    }
    const actual = (await get('/api/state')).state;
    assert.equal(actual.missionPaused, true, 'CPU service composition does not mutate the real HTTP store');
    assert.equal(actual.missionBudgetStartedAt, null);
    console.log('Partial source policy: real HTTP import and refusal; public resume -> real CPU RunService arming, frozen semantics, original clocks, no Provider/GPU');
  }
  assert.equal((await get('/api/operator-tests')).tasks.length, 0, 'save/import never executes hardware');
  console.log('Managed Mission files: plain folder import, independent projects, preserved originals, empty save and stale-input refusal passed.');
  console.log(process.platform === 'win32' && selectedHome.toLowerCase() !== canonicalHome.toLowerCase()
    ? 'generic TUI production API: real Windows short storage root canonicalized; saved Mission/Runtime/workspace share long paths; original source/config unchanged'
    : 'generic TUI production API: canonical storage root and unchanged source/config passed (distinct Windows short alias unavailable)');
  console.log('generic TUI production API: real form/save/semantic/baseline import; no-hardware generate admission; baseline path/link/size/structure/drift refusal; frozen export and guarded resume passed');
} finally {
  await api?.stopProductionRuntime();
  assert.ok(path.resolve(home).startsWith(`${path.resolve(os.tmpdir())}${path.sep}`));
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
