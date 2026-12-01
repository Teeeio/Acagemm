// Stable-shell entry for the already approved bounded OP20 experiment.
// Workflow, candidate admission, testing and adoption remain Production API owned.
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import net from 'node:net';
import {fileURLToPath} from 'node:url';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,readFile,writeFile,realpath} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {normalizeMissionTestMatrix} from '../../client-runtime/test-spec.mjs';
import {createSemanticTaskBinding,freezeSemanticSnapshot,semanticSourceDigest} from '../../client-runtime/semantic-snapshot.mjs';
import {createIndependentExperiment,freezeExperienceSnapshot,inspectIndependentExperiment} from '../../client-runtime/experiment-storage.mjs';
import {preflightIndependentSupervisor} from '../../client-runtime/windows-job-object.mjs';
import {captureSource} from './batch-plan.mjs';
import {createExecutionRecords,ensureExecutionClock} from './execution-records.mjs';
import {driveExperiment,stopExperimentResources,auditExperimentQueue} from './drive-experiment.mjs';
import {acquireExecutionLease} from './execution-lease.mjs';
import {inspectRuntimeAttachment} from '../../tools/local-c500-tester/runtime-attachment.mjs';
import {createMissionDraft} from '../../tools/local-c500-tester/mission-form.mjs';
import {normalizeAcceptancePolicy,ACCEPTANCE_POLICY_SCHEMA} from '../../client-runtime/business-acceptance.mjs';
import {parsePerformanceThreshold,parseRelativeImprovementTarget} from '../../client-runtime/mission-objective.mjs';
import {createWorkspaceManager} from '../../client-runtime/workspace-manager.mjs';

const repository=fileURLToPath(new URL('../../',import.meta.url));
const evidence=path.join(repository,'docs/development/evidence/acagemm-assessment-20261009');
const priorRoot=path.join(evidence,'approved-attention-OP20-2026-10-09T11-09-09-328Z');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const save=(file,value)=>writeFile(file,JSON.stringify(value,null,2)+'\n',{flag:'wx'});
const requireFact=(fact,message)=>{if(!fact)throw new Error(message);};
export const APPROVED_ATTENTION_BUDGETS=Object.freeze({mainAgentMs:360000,stallMs:300000,roundMs:900000,
  missionWallMs:1500000,maxEvidenceRounds:2,maxModelExecutions:2,maxBaselineTasks:2,maxCandidateTasks:2,gpuTaskSeconds:120,cleanupMs:30000});
export function assertApprovedAttentionBootstrap(prepared,experiment) {
  assert.deepEqual(prepared.budgets,APPROVED_ATTENTION_BUDGETS,'The exact approved execution budgets changed.');
  assert.deepEqual(prepared.approvedProvider,{providerId:'998b9212-bbf7-4677-90f7-143e508ad9f6',serviceHost:'api.deepseek.com',model:'deepseek-v4-flash'},
    'The exact approved provider changed.');
  assert.equal(prepared.taskId,'OP20');
  assert.equal(experiment.manifest.configuration.specification.missionBudgetMs,APPROVED_ATTENTION_BUDGETS.missionWallMs);
  assertApprovedAttentionMatrix(prepared.matrix,experiment.manifest.configuration.specification.testMatrix);
}

const assertDeclaredValuesPreserved=(declared,canonical,label='matrix')=>{
  if(declared&&typeof declared==='object'){
    for(const key of Object.keys(declared)){
      requireFact(canonical&&Object.hasOwn(canonical,key),'Normalization dropped a declared field: '+label+'.'+key);
      assertDeclaredValuesPreserved(declared[key],canonical[key],label+'.'+key);
    }
  }else assert.deepEqual(canonical,declared,'Normalization changed a declared value: '+label);
};
export function assertApprovedAttentionMatrix(actual,expected){
  const normalizedActual=normalizeMissionTestMatrix(actual),normalizedExpected=normalizeMissionTestMatrix(expected);
  assertDeclaredValuesPreserved(expected,normalizedExpected);
  // Unknown nested fields discarded by the normalizer must remain a conflict,
  // rather than disappearing from the equality comparison.
  assert.deepEqual(actual,normalizedActual,'The saved API matrix is not exactly canonical.');
  assert.deepEqual(normalizedActual,normalizedExpected,'The canonical API matrix differs from the frozen approved contract.');
  return normalizedExpected;
}

export function attentionSpecificationWithTUIDefaultPolicy(input){
  const specification=structuredClone(input),draft=createMissionDraft(),benchmark=specification.testMatrix.testSpec.benchmark;
  requireFact(draft.acceptancePolicyMode==='protected'&&draft.protectedProfiles==='all','Reviewed TUI default protection changed.');
  const latency=parsePerformanceThreshold({goal:specification.goal}),relative=parseRelativeImprovementTarget({goal:specification.goal});
  specification.testMatrix.testSpec.acceptancePolicy=normalizeAcceptancePolicy({schemaVersion:ACCEPTANCE_POLICY_SCHEMA,
    protectedProfiles:[...benchmark.requiredProfiles],maxRegressionFraction:Number(draft.maxRegressionPercent)/100,
    successTarget:latency!==null?{mode:'latency-limit',value:latency}:relative!==null?{mode:'relative-improvement',value:relative}:{mode:'strict-improvement'}},benchmark);
  return specification;
}

export async function admitApprovedAttention({client,experiment,prepared,savedMissionId=null,writeReceipt=true,onCreatedMission=()=>{}}){
  let project,saved,missionId;
  if(!savedMissionId){
    project=(await client.api.post('/api/projects',{name:prepared.experimentId,root:path.join(prepared.rootDir,'projects/source'),initializeGit:true})).project;
    for(const source of experiment.manifest.sources){const bytes=await readFile(path.join(experiment.inputDir,source.path));requireFact(hash(bytes)===source.sha256,'Frozen task source changed.');await writeFile(path.join(project.repository,source.path),bytes,{flag:'wx'});}
  }
  const specification={...experiment.manifest.configuration.specification,...(project?{repository:project.repository,projectRoot:project.root}:{}),start:false,
    experiment:{id:prepared.experimentId,batchId:prepared.batchId,taskId:'OP20',replicate:1,condition:prepared.condition,manifestDigest:'sha256:'+prepared.manifestDigest}};
  if(savedMissionId)missionId=savedMissionId;
  else{saved=await client.importMissionSpecification(specification);missionId=saved.missionId;onCreatedMission(missionId);}
  const readBack=await client.loadProductionState();assert.equal(readBack.state.activeMissionId,missionId);assert.equal(readBack.mission.id,missionId);
  assertApprovedAttentionMatrix(readBack.mission.testMatrix,prepared.matrix);
  assert.deepEqual(readBack.mission.sourcePolicy.sourceFiles,specification.sourceFiles);
  assert.equal(readBack.mission.experiment.manifestDigest,'sha256:'+prepared.manifestDigest);assert.equal(readBack.mission.experiment.memory.storageExperimentId,prepared.experimentId);
  assert.equal(readBack.mission.executionMode,'generate-only');assert.equal(readBack.mission.missionPaused,true);assert.equal(readBack.mission.missionBudgetMs,prepared.budgets.missionWallMs);
  assert.equal(readBack.mission.agent?.runId,null);assert.equal(readBack.tasks.length,0);
  if(savedMissionId){
    assert.equal(readBack.mission.goal,specification.goal,'TUI saved a different frozen goal.');
    const sourceRoot=await realpath(readBack.mission.repository),experimentRoot=await realpath(prepared.rootDir);
    requireFact(sourceRoot.startsWith(experimentRoot+path.sep),'Saved Mission repository is outside this experiment.');
    for(const source of experiment.manifest.sources)assert.equal(hash(await readFile(path.join(sourceRoot,source.path))),source.sha256,'TUI source differs from frozen input.');
    if(prepared.tuiIntake)assert.equal(path.resolve(readBack.mission.baseline.source.originalRepository),path.resolve(prepared.tuiIntake.sourceRoot),'TUI imported a different intake source.');
  }
  const baseline=experiment.manifest.sources.find(source=>source.path===specification.baselineFile);
  requireFact(baseline&&hash(readBack.mission.baseline.materializer.result.runPy)===baseline.sha256,'Imported independent baseline bytes differ.');
  const referenceDigest=semanticSourceDigest(readBack.mission.baseline.materializer.result.runPy);
  assert.equal(readBack.mission.semanticSnapshot.correctnessContract.oracleDigest,referenceDigest);
  assert.equal(readBack.mission.semanticSnapshot.benchmarkContract.baselineDigest,referenceDigest);
  // The supported generate-only /runs start freezes the saved draft atomically.
  // Preview with that same pure contract; do not bypass the draft mutation guard.
  const prospectiveSemanticSnapshot=freezeSemanticSnapshot(readBack.mission.semanticSnapshot);
  const semanticBinding=createSemanticTaskBinding(prospectiveSemanticSnapshot,{testSpec:readBack.mission.testMatrix.testSpec,oracleDigest:referenceDigest,baselineDigest:referenceDigest});
  const evaluation=await client.api.get(`/api/missions/${encodeURIComponent(missionId)}/evaluation/export`);
  assert.equal(evaluation.report.missionId,missionId);assert.equal(evaluation.report.reliability.generationRuns,0);assert.equal(evaluation.report.reliability.tests.total,0);
  const receipt={missionId,started:false,admissionPath:savedMissionId?'existing-saved-Mission':'API-created-Mission',sourcePolicy:readBack.mission.sourcePolicy,testMatrix:readBack.mission.testMatrix,
    canonicalMatrix:prepared.matrix,project,readBackVerified:true,independentBaselineDigest:baseline.sha256,semanticSnapshot:readBack.mission.semanticSnapshot,
    prospectiveSemanticSnapshot,semanticBinding,referenceDigest,freezeAuthority:'existing /runs startDraft transition; prospective preview is not persisted',generationRuns:0,formalTests:0};
  if(savedMissionId)onCreatedMission(missionId);
  if(writeReceipt)await save(path.join(prepared.rootDir,'admission.json'),receipt);
  return {missionId,project,mission:readBack.mission,savedState:saved?.state,readBack,evaluation,receipt};
}

export async function inspectApprovedAttentionSavedMission(options){
  requireFact(typeof options.savedMissionId==='string'&&options.savedMissionId,'An explicit saved TUI Mission identity is required.');
  return admitApprovedAttention({...options,writeReceipt:false,onCreatedMission:()=>{}});
}

export async function saveApprovedAttentionPreparedMission({client,experiment,prepared}){
  requireFact(prepared.tuiIntake&&path.dirname(path.resolve(prepared.tuiIntake.file))===path.resolve(prepared.rootDir),'Missing bounded prepared Mission intake.');
  const bytes=await readFile(prepared.tuiIntake.file);
  requireFact(hash(bytes)===prepared.tuiIntake.sha256,'Prepared Mission intake changed; stop before saving.');
  const sourceRoot=await realpath(prepared.tuiIntake.sourceRoot),experimentRoot=await realpath(prepared.rootDir);
  requireFact(sourceRoot.startsWith(experimentRoot+path.sep),'Prepared Mission source is outside this experiment.');
  for(const source of experiment.manifest.sources)requireFact(hash(await readFile(path.join(sourceRoot,source.path)))===source.sha256,'Prepared Mission source changed; stop before saving.');
  const before=await client.loadProductionState();
  requireFact((before.state.missions||[]).length===0,'The host already has Missions; inspect its existing saved identity instead of replaying preparation.');
  const saved=await client.publishMissionDraft({...createMissionDraft(),inputMode:'spec-file',specPath:prepared.tuiIntake.file});
  const admitted=await inspectApprovedAttentionSavedMission({client,experiment,prepared,savedMissionId:saved.missionId});
  const receipt={schemaVersion:'acagemm.prepared-mission-save/v1',experimentId:prepared.experimentId,manifestDigest:prepared.manifestDigest,
    systemSourceDigest:prepared.systemSource?.digest||null,missionId:admitted.missionId,missionPaused:true,
    generationRuns:0,formalTests:0,modelStarts:0,gpuTasks:0,policy:admitted.mission.testMatrix.testSpec.acceptancePolicy,
    configuredThrough:'existing Production API Mission form adapter',physicalHumanTUIObservation:false,
    intakeFile:prepared.tuiIntake.file,intakeSha256:prepared.tuiIntake.sha256,createdAt:new Date().toISOString()};
  await save(path.join(prepared.rootDir,'manual-prepared-mission.json'),receipt);
  return {...admitted,preparedMissionReceipt:receipt};
}

export async function verifyHostPreflight(file) {
  const bytes=await readFile(file), value=JSON.parse(bytes);
  const name=path.basename(file), match=name.match(/^host-(\d+)-(\d+)\.json$/);
  requireFact(match&&value.hostCallerPid===Number(match[2])&&Date.parse(value.observedAt)===Number(match[1]),'Host caller/timestamp identity differs.');
  const supervisor=value.supervision;
  requireFact(value.ready===true&&value.supervisionRequired===true&&value.paidProviders===0&&value.gpuTasks===0&&value.retirementApplied===false,'Not a successful CPU-only host preflight.');
  requireFact(supervisor?.schemaVersion==='operator-studio.supervisor-lifetime/v1'&&supervisor.outsideInheritedJobs===true&&supervisor.checkedBeforeResume===true
    &&Number.isInteger(supervisor.pid)&&supervisor.pid>0&&supervisor.jobName.includes('-'+value.hostCallerPid+'-'),'Independent supervisor identity is incomplete.');
  const receiptFile=path.resolve(value.receiptPath), dir=path.dirname(receiptFile), allowed=path.join(repository,'.tmp-real-agent/supervisor-host-preflight');
  requireFact(path.relative(allowed,receiptFile).startsWith('supervisor-preflight-')&&!path.relative(allowed,receiptFile).split(path.sep).includes('..'),'Host receipt path is outside the fixed CPU evidence scope.');
  const [receipt,ready,sidecar]=await Promise.all(['receipt.json','ready.json','ready.json.supervisor.json'].map(name=>readFile(path.join(dir,name),'utf8').then(text=>JSON.parse(text.replace(/^\uFEFF/,'')))));
  assert.deepEqual(sidecar,supervisor);
  requireFact(receipt.jobName===supervisor.jobName&&ready.jobName===receipt.jobName&&receipt.pid===ready.pid&&receipt.processCreatedAt===ready.processCreatedAt,'CPU target/Job identity differs.');
  requireFact(receipt.exitCode===0&&receipt.release==='confirmed'&&receipt.releaseProof?.confirmed===true&&receipt.releaseProof.activeProcessCount===0&&receipt.releaseProof.ownerLost===false,'CPU target did not confirm normal exit and complete Job release.');
  const times=[supervisor.processCreatedAt,supervisor.checkedAt,ready.processCreatedAt,receipt.completedAt,value.observedAt].map(Date.parse);
  requireFact(times.every(Number.isFinite)&&times.every((t,i)=>!i||t>=times[i-1])&&times.at(-1)<=Date.now()+1000,'Supervisor/target/observation times are inconsistent.');
  return {file:path.resolve(file),sha256:hash(bytes),hostCallerPid:value.hostCallerPid,supervisor,receipt,
    observedAt:value.observedAt,lifetimeEndedAt:receipt.completedAt,transferableExecutionAdmission:false,
    validity:'Completed CPU observation only; the actual run repeats strict preflight and every model start verifies its own supervisor.'};
}

export async function prepareApprovedAttention(hostFile) {
  const host=await verifyHostPreflight(path.resolve(hostFile));
  const previous=JSON.parse(await readFile(path.join(priorRoot,'preparation.json'),'utf8'));
  const original=await inspectIndependentExperiment(previous);
  requireFact(previous.taskId==='OP20'&&previous.budgets.maxEvidenceRounds===2&&previous.budgets.maxModelExecutions===2,'Previous approved bounded task changed.');
  const stamp=new Date().toISOString().replace(/[:.]/g,'-'),experimentId='stable-attention-OP20-'+stamp,rootDir=path.join(evidence,experimentId);
  let specification=structuredClone(original.manifest.configuration.specification);
  specification.repository=path.join(rootDir,'input');specification.projectRoot=specification.repository;specification.start=false;
  specification.goal+=' This is a new validation Mission, workspace and provider session using the repaired reference binding and measured round feedback. All prior hardware/performance facts remain separate. Produce a legal candidate through Read/Write/Edit, let the unchanged Production API queue validate it, and use the actual full-profile candidate and independent baseline measurements for at most one continuation. Missing measurements are unknown; do not claim exact zero gain or a global optimization ceiling from one failed Gate. Do not install software, change tolerances/shapes/dtypes/profiles, fabricate throughput, or call model-side GPU/tools. If no distinct legal optimization exists after feedback, say so and stop; do not make cosmetic edits to manufacture another round.';
  assert.deepEqual(specification.testMatrix,previous.matrix);assert.equal(specification.missionBudgetMs,previous.budgets.missionWallMs);
  specification=attentionSpecificationWithTUIDefaultPolicy(specification);
  const files={};for(const source of original.manifest.sources){const bytes=await readFile(path.join(original.inputDir,source.path));requireFact(hash(bytes)===source.sha256,'Prior approved input changed.');files[source.path]=bytes.toString('utf8');}
  const snapshot=await freezeExperienceSnapshot({snapshotPath:path.join(evidence,experimentId+'-initial-memory.json')});
  const experiment=await createIndependentExperiment({rootDir,experimentId,...snapshot,files,configuration:{specification},condition:'local-only'});
  const tuiSource=path.join(rootDir,'tui-source');
  await createWorkspaceManager({gitCommand:process.env.GIT_COMMAND||'git'}).ensure({missionId:'prepared-'+experimentId,target:tuiSource,repository:experiment.inputDir,mode:'snapshot'});
  const tuiSpecification={...specification,repository:tuiSource,projectRoot:tuiSource,start:false,
    experiment:{id:experimentId,batchId:experimentId,taskId:'OP20',replicate:1,condition:'local-only',manifestDigest:'sha256:'+experiment.manifestDigest}};
  const tuiFile=path.join(rootDir,'tui-mission.json');await save(tuiFile,tuiSpecification);
  const source=await captureSource();
  const prepared={schemaVersion:'acagemm.stable-attention/v1',experimentId,batchId:experimentId,rootDir,manifestDigest:experiment.manifestDigest,
    taskId:'OP20',replicate:1,condition:'local-only',systemSource:source,budgets:previous.budgets,
    rawMatrix:specification.testMatrix,matrix:assertApprovedAttentionMatrix(normalizeMissionTestMatrix(specification.testMatrix),specification.testMatrix),
    matrixNormalizationAuthority:'client-runtime/test-spec.mjs#normalizeMissionTestMatrix',hostPreflight:host,
    approvedProvider:{providerId:'998b9212-bbf7-4677-90f7-143e508ad9f6',serviceHost:'api.deepseek.com',model:'deepseek-v4-flash'},
    processBoundary:'shared-host',osFileIsolation:false,publicationEvidence:false,priorHistoryRetained:true,
    validationIntent:'reference-binding-and-measured-round-feedback-repair',liveSupervisorPreflight:'performed-inside-single-run-command',
    priorExperimentId:previous.experimentId,priorEvidenceInherited:false,inputs:experiment.manifest.sources,
    policySelection:'current-product-TUI-default-protected',tuiIntake:{file:tuiFile,sha256:hash(await readFile(tuiFile)),sourceRoot:tuiSource,
      action:'Import in the original TUI and confirm save only; inspect the same paused Mission before any model/GPU execution.'},
    authorization:{sourceThreadId:'01a11ab4-d20c-7322-be03-a5d90f194021',priorBoundedApproval:previous.authorization,
      executionRequestedBy:'current-delegated-instruction-under-existing-service-GPU-approval',userHostProofMessageId:'Sentinel_92fc46318cac81919e27edae30afeb14',
      scope:'Existing approved local DeepSeek service and GPU; new bounded identity, at most two model executions/two evidence rounds; preserve contracts and history; stop on auth/risk; no account or proxy replacement.'},createdAt:new Date().toISOString()};
  const file=path.join(rootDir,'preparation.json');await save(file,prepared);return {file,experimentId,rootDir,manifestDigest:prepared.manifestDigest,budgets:prepared.budgets,modelStarts:0,gpuTasks:0};
}

export async function readApprovedProvider(prepared) {
  // Same registered provider only. SQLite read-only/query-only; secrets stay in memory.
  const database=path.join(os.homedir(),'.cc-switch/cc-switch.db');
  const query="import sqlite3,json,pathlib,sys;c=sqlite3.connect(pathlib.Path(sys.argv[1]).as_uri()+'?mode=ro',uri=True);c.execute('PRAGMA query_only=ON');r=c.execute('SELECT settings_config FROM providers WHERE id=? AND app_type=?',(sys.argv[2],'claude')).fetchone();assert r is not None;print(json.dumps(json.loads(r[0]).get('env',{})))";
  const response=await promisify(execFile)('F:/anaconda/python.exe',['-B','-c',query,database,prepared.approvedProvider.providerId],{encoding:'utf8',windowsHide:true,maxBuffer:1024*1024});
  const selected=JSON.parse(response.stdout), url=new URL(selected.ANTHROPIC_BASE_URL);
  requireFact(url.protocol==='https:'&&url.hostname===prepared.approvedProvider.serviceHost&&!url.username&&!url.password,'Approved provider service changed; no fallback permitted.');
  requireFact(selected.ANTHROPIC_MODEL===prepared.approvedProvider.model&&(selected.ANTHROPIC_AUTH_TOKEN||selected.ANTHROPIC_API_KEY),'Approved provider/model authentication is missing or changed.');
  for(const key of ['ANTHROPIC_AUTH_TOKEN','ANTHROPIC_API_KEY','ANTHROPIC_MODEL','ANTHROPIC_BASE_URL','ANTHROPIC_DEFAULT_OPUS_MODEL','ANTHROPIC_DEFAULT_SONNET_MODEL','ANTHROPIC_DEFAULT_HAIKU_MODEL']){
    if(typeof selected[key]==='string')process.env[key]=selected[key];else delete process.env[key];
  }
  return {host:url.hostname,model:selected.ANTHROPIC_MODEL};
}

export function approvedAttentionEnvironment(prepared,experiment,port) {
  const temp=path.join(repository,'.tmp-real-agent/acagemm-assessment-20261009/tmp');
  const pathKey=Object.keys(process.env).find(key=>key.toLowerCase()==='path') || 'PATH';
  return {...experiment.environment,TEMP:temp,TMP:temp,PYTHONUTF8:'1',PYTHONDONTWRITEBYTECODE:'1',OPERATOR_GPU_BUILD_TMP:temp,
    [pathKey]:['F:/Node','F:/Git/cmd',process.env[pathKey] || ''].join(path.delimiter),
    TORCH_EXTENSIONS_DIR:path.join(temp,'torch-extensions'),XDG_CACHE_HOME:path.join(temp,'cache'),
    LOCAL_C500_TESTER_HOME:experiment.rootDir,LOCAL_C500_API_PORT:String(port),LOCAL_C500_API_URL:'http://127.0.0.1:'+port,
    OPERATOR_PROCESS_BOUNDARY:'shared-host',OPERATOR_RUNTIME_MODE:'claude-code',OPERATOR_TEST_BACKEND:'local-shared-gpu',
    OPERATOR_LOCAL_C500_MOCK:'0',OPERATOR_LOCAL_C500_SIMULATION:'0',OPERATOR_SIMULATION:'0',NO_AUTO_LOOP:'0',
    OPERATOR_MAIN_AGENT_BUDGET_MS:String(prepared.budgets.mainAgentMs),OPERATOR_MAIN_AGENT_STALL_MS:String(prepared.budgets.stallMs),
    OPERATOR_LOCAL_C500_TIMEOUT_SECONDS:String(prepared.budgets.gpuTaskSeconds),OPERATOR_GPU_PYTHON:path.join(repository,'.gpu-venv/Scripts/python.exe'),
    OPERATOR_GPU_NVIDIA_SMI:'C:/Windows/System32/nvidia-smi.exe',CLAUDE_COMMAND:'F:/Node/node_modules/@anthropic-ai/claude-code/bin/claude.exe',
    OPERATOR_REQUIRE_INDEPENDENT_SUPERVISOR:'1'};
}

export async function runApprovedAttention(file,{hostFile=null,savedMissionId=null,preparationDigest=null}={}) {
  const prepared=JSON.parse(await readFile(path.resolve(file),'utf8'));requireFact(prepared.schemaVersion==='acagemm.stable-attention/v1'&&path.dirname(prepared.rootDir)===evidence,'Not the reviewed new attention preparation.');
  requireFact(path.basename(file)==='preparation.json'||prepared.recoveryPreparation,'A new preparation filename requires verified recovery lineage.');
  let recoveryModule=null;
  if(prepared.recoveryPreparation){
    recoveryModule=await import('./same-mission-recovery.mjs');
    requireFact(hostFile&&savedMissionId===prepared.recoveryPreparation.missionId
      &&path.resolve(hostFile)===prepared.recoveryPreparation.recordFile,'Recovery execution requires its exact saved Mission and actual new host.');
    // No lease/clock, Doctor, provider or GPU effect precedes recovery verification.
    await recoveryModule.inspectMissionRecoveryPreparation(file,{expectedDigest:preparationDigest,requireFreshRecord:false,
      allowedRuntimePid:JSON.parse(await readFile(hostFile,'utf8')).bridge.pid});
  }
  try { await readFile(path.join(prepared.rootDir,'run-started.json')); throw new Error('This exact run has already started; inspect its evidence rather than replaying it.'); }
  catch(error) { if(error.code!=='ENOENT')throw error; }
  try{const saved=JSON.parse(await readFile(path.join(prepared.rootDir,'data/mock-db.json'),'utf8'));
    if(saved.missions?.length)requireFact(hostFile&&savedMissionId===saved.activeMissionId,
      'An existing saved Mission requires its exact host and ID; never create another Mission during recovery.');
  }catch(error){if(error.code!=='ENOENT')throw error;}
  requireFact(hash(JSON.stringify((await captureSource()).entries))===prepared.systemSource.digest,'System source changed after preparation; stop without live work.');
  const experiment=await inspectIndependentExperiment(prepared);
  assertApprovedAttentionBootstrap(prepared,experiment);
  requireFact(!savedMissionId||hostFile,'A saved TUI Mission requires its original manual host.');
  let attachment=null;
  if(hostFile){
    attachment=await inspectRuntimeAttachment(hostFile);
    requireFact(!attachment.record.preparationIdentity?.recoveryPreparationDigest||prepared.recoveryPreparation,
      'A recovered host requires its immutable same-Mission preparation, not an edited legacy preparation.');
    assert.equal(attachment.record.preparationIdentity?.experimentId,prepared.experimentId);
    assert.equal(attachment.record.preparationIdentity?.manifestDigest,prepared.manifestDigest);
    assert.equal(attachment.record.preparationIdentity?.systemSourceDigest,prepared.systemSource.digest);
    assert.equal(path.resolve(attachment.record.testerHome),path.resolve(experiment.rootDir));
    assert.equal(attachment.record.bridge.experimentIsolation?.manifestDigest,prepared.manifestDigest);
    requireFact(attachment.record.supervisorPreflight?.ready===true
      &&attachment.record.supervisorPreflight.supervisionRequired===true
      &&attachment.record.supervisorPreflight.supervision?.outsideInheritedJobs===true
      &&attachment.record.supervisorPreflight.supervision?.checkedBeforeResume===true,'Manual host did not record strict CPU admission.');
  }
  if(recoveryModule)await recoveryModule.preflightMissionRecovery(file,{expectedDigest:preparationDigest,attachment});
  // The transferred CPU receipt is historical context, never the live admission.
  await verifyHostPreflight(prepared.hostPreflight.file);
  for(const name of ['OPERATOR_HARDWARE_DISABLED','OPERATOR_LOCAL_CPU','OPERATOR_APPCONTAINER_PLAN_FILE','NODE_OPTIONS'])requireFact(!process.env[name],name+' is incompatible with this approved stable-host path.');
  const temp=path.join(repository,'.tmp-real-agent/acagemm-assessment-20261009/tmp');await mkdir(temp,{recursive:true});
  Object.assign(process.env,{TEMP:temp,TMP:temp,PYTHONUTF8:'1',PYTHONDONTWRITEBYTECODE:'1',OPERATOR_GPU_BUILD_TMP:temp,TORCH_EXTENSIONS_DIR:path.join(temp,'torch-extensions'),XDG_CACHE_HOME:path.join(temp,'cache'),OPERATOR_REQUIRE_INDEPENDENT_SUPERVISOR:'1'});
  const journal=await createExecutionRecords(prepared.rootDir),lease=await acquireExecutionLease({directory:path.join(repository,'.operator-studio-local'),identity:{experimentId:prepared.experimentId,manifestDigest:prepared.manifestDigest}});
  const result={schemaVersion:'acagemm.stable-attention-result/v1',experimentId:prepared.experimentId,rootDir:prepared.rootDir,startedAt:new Date().toISOString(),status:'preflight',cost:null,publicationEvidence:false,modelExecutionRequests:[]};
  let client,missionId,expected,heartbeat,timer,hardTimer;
  const abort=new AbortController();process.once('SIGINT',()=>abort.abort());process.once('SIGTERM',()=>abort.abort());
  try{
    await save(path.join(prepared.rootDir,'run-started.json'),{hostCallerPid:process.pid,startedAt:result.startedAt,experimentId:prepared.experimentId,manifestDigest:prepared.manifestDigest});
    const clock=await ensureExecutionClock({rootDir:prepared.rootDir,identity:{experimentId:prepared.experimentId,manifestDigest:prepared.manifestDigest},wallMs:prepared.budgets.missionWallMs});result.clock=clock;
    requireFact(Date.now()<Date.parse(clock.deadlineAt),'This new run original deadline already expired; do not restart it.');
    timer=setTimeout(()=>abort.abort(),Math.max(1,Date.parse(clock.deadlineAt)-Date.now()));
    hardTimer=setTimeout(()=>process.exit(124),Math.max(60000,Date.parse(clock.deadlineAt)-Date.now()+60000));
    result.supervisorPreflight=attachment ? attachment.record.supervisorPreflight
      : await preflightIndependentSupervisor({environment:{...experiment.environment,OPERATOR_REQUIRE_INDEPENDENT_SUPERVISOR:'1'},tempRoot:path.join(prepared.rootDir,'runtime/supervisor-preflight')});
    if(attachment) result.manualHost={file:path.resolve(hostFile),bridge:attachment.record.bridge,
      mode:'attach-only',providerStartAdmission:'Every actual provider start is checked by the original Runtime; recorded CPU admission is diagnostic only.'};
    await save(path.join(prepared.rootDir,attachment?'attached-host-admission.json':'live-host-preflight.json'),
      {...result.supervisorPreflight,observedAt:new Date().toISOString(),hostCallerPid:attachment?attachment.record.bridge.ownerPid:process.pid,
        ...(attachment?{connectionCallerPid:process.pid,admissionAuthority:'original Runtime checks each actual provider start; recorded CPU result is diagnostic only'}:{}),modelStarts:0,gpuTasks:0});
    if(!result.supervisorPreflight.ready)throw Object.assign(new Error(result.supervisorPreflight.detail),{code:result.supervisorPreflight.code});
    let port;
    if(attachment){
      port=attachment.record.bridge.port;
      result.configuredProvider={host:prepared.approvedProvider.serviceHost,model:prepared.approvedProvider.model,
        configurationAuthority:'original manual host; response model must still be observed'};
    }else{
      result.configuredProvider=await readApprovedProvider(prepared);
      const listener=net.createServer();await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve));port=listener.address().port;await new Promise(resolve=>listener.close(resolve));
    }
    Object.assign(process.env,approvedAttentionEnvironment(prepared,experiment,port),attachment?.environment||{});
    delete process.env.OPERATOR_RETIREMENT_ONLY_CONFIG;
    client=await import('../../tools/local-c500-tester/production-api.mjs');const {deriveTuiViewModel}=await import('../../tools/local-c500-tester/tui-state.mjs');
    await client.ensureProductionRuntime();result.doctor=await client.runDoctor();await save(path.join(prepared.rootDir,'doctor.json'),result.doctor);client.assertProductionPreflight(result.doctor);
    await admitApprovedAttention({client,experiment,prepared,savedMissionId,onCreatedMission:id=>{missionId=id;result.missionId=id;expected={...prepared,missionId:id};}});
    heartbeat=setInterval(()=>console.log(JSON.stringify({phase:'bounded_execution_active',missionId,deadlineAt:clock.deadlineAt})),30000);
    console.log(JSON.stringify({phase:'mission_admitted_starting_actual_calls',missionId,port,rootDir:prepared.rootDir,maxEvidenceRounds:2}));
    const launch=async action=>{if(result.modelExecutionRequests.length>=2)throw Object.assign(new Error('Two model executions exhausted.'),{code:'APPROVED_MODEL_LIMIT'});
      const entry={action,requestedAt:new Date().toISOString(),runId:null};result.modelExecutionRequests.push(entry);const response=await client[action]();entry.runId=response.runId;return response;};
    const bounded={...client,resumeMission:()=>launch('resumeMission'),continuePendingCandidate:()=>launch('continuePendingCandidate'),loadProductionState:async()=>{
      const snapshot=await client.loadProductionState(),tasks=snapshot.tasks.filter(task=>task.payload?.missionId===missionId);
      requireFact(tasks.filter(t=>t.payload.purpose==='baseline').length<=2&&tasks.filter(t=>t.payload.purpose==='candidate').length<=2,'Approved serial formal GPU task limit exceeded.');
      const failures=[snapshot.state.workflowFailure,snapshot.state.agent?.primaryFailure,snapshot.state.agent?.failure,snapshot.state.iterationStats?.pendingTest?.error].filter(Boolean);
      if(failures.some(f=>/AUTH|CREDENTIAL|ACCOUNT|FORBIDDEN|RISK|ACCESS_DENIED|RATE_LIMIT/i.test(f.code||'')||[401,403].includes(f.httpStatus??f.details?.httpStatus)))
        throw Object.assign(new Error('Approved provider returned an authentication/access/risk failure; stop without account/proxy replacement.'),{code:'APPROVED_PROVIDER_AUTH_OR_RISK_STOP'});
      return snapshot;
    },readEvaluation:id=>client.api.get(`/api/missions/${encodeURIComponent(id)}/evaluation/export`)};
    result.status='running';result.execution=await driveExperiment({client:bounded,viewModel:deriveTuiViewModel,expected,budget:{deadlineMs:Date.parse(clock.deadlineAt),maxEvidenceRounds:2},journal,signal:abort.signal,onProgress:progress=>console.log(JSON.stringify({phase:'progress',missionId,...progress}))});result.status='stopped';
  }catch(error){result.status='failed';result.error={code:error.code||null,message:error.message};process.exitCode=1;console.log(JSON.stringify({phase:'blocked_or_failed',error:result.error}));}
  finally{
    clearInterval(heartbeat);
    if(client&&missionId&&expected){try{
      const cleanup=await stopExperimentResources({client,expected,journal,timeoutMs:prepared.budgets.cleanupMs});result.releaseConfirmed=cleanup.releaseConfirmed;result.queueCleanup=cleanup;
      const evaluation=await client.api.get(`/api/missions/${encodeURIComponent(missionId)}/evaluation/export`);assert.equal(evaluation.report.missionId,missionId);result.evaluation=await journal.exportEvaluation(evaluation);result.reliability=evaluation.report.reliability;result.queueAudit=auditExperimentQueue(cleanup.tasks,evaluation);
      await save(path.join(prepared.rootDir,'final-state.json'),await client.loadProductionState());await save(path.join(prepared.rootDir,'formal-queue.json'),await client.api.get('/api/operator-tests'));await save(path.join(prepared.rootDir,'mission-export.json'),await client.exportMission());
      if(!result.queueAudit.consistent){result.status='failed';result.error||={code:'HARNESS_QUEUE_TRACE_MISMATCH',message:'Canonical queue trace differs; retain both records.'};}
    }catch(error){result.releaseConfirmed=false;result.cleanupError={code:error.code||null,message:error.message};}}
    else result.releaseConfirmed=!client&&result.supervisorPreflight?.ready===true;
    if(attachment&&client&&result.releaseConfirmed){
      try { await client.ensureProductionRuntime();result.runtimeStopped=false;result.runtimeRetained=true; }
      catch(error) { result.runtimeRetained=false;result.runtimeStopError={code:error.code||null,message:error.message}; }
    }else if(client&&result.releaseConfirmed){try{result.runtimeStopped=await client.stopProductionRuntime();}
      catch(error){result.runtimeStopped=false;result.runtimeStopError={code:error.code||null,message:error.message};}}
    // Failure before client import does not prove the borrowed manual host stopped.
    else result.runtimeStopped=!attachment&&!client;
    try{result.leaseReleased=await lease.release({confirmed:result.releaseConfirmed===true
      &&(result.runtimeStopped===true||(attachment&&result.runtimeRetained===true))});}
    catch(error){result.leaseReleased=false;result.leaseError={code:error.code||null,message:error.message};}
    try{result.sourceUnchanged=(await captureSource()).digest===prepared.systemSource.digest;}
    catch(error){result.sourceUnchanged=false;result.sourceError={code:error.code||null,message:error.message};}
    if(!result.sourceUnchanged){result.status='source_changed';process.exitCode=1;}
    if(!result.releaseConfirmed||!(result.runtimeStopped||(attachment&&result.runtimeRetained))||!result.leaseReleased){result.status='release_unconfirmed';process.exitCode=1;}
    result.completedAt=new Date().toISOString();clearTimeout(timer);clearTimeout(hardTimer);
    const report=await journal.saveResult(result);await save(path.join(prepared.rootDir,'result.json'),result);
    console.log(JSON.stringify({phase:'finished',missionId,status:result.status,execution:result.execution,error:result.error,reliability:result.reliability,releaseConfirmed:result.releaseConfirmed,runtimeStopped:result.runtimeStopped,leaseReleased:result.leaseReleased,report}));
  }
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv[2]==='--prepare')console.log(JSON.stringify(await prepareApprovedAttention(process.argv[3])));
  else if(process.argv[2]==='--run'){
    if(process.argv.length!==4&&!(process.argv.length===6&&process.argv[4]==='--attach-host')
      &&!(process.argv.length===8&&process.argv[4]==='--attach-host'&&process.argv[6]==='--mission')
      &&!(process.argv.length===10&&process.argv[4]==='--attach-host'&&process.argv[6]==='--mission'
        &&process.argv[8]==='--preparation-digest'))throw new Error('Invalid run arguments.');
    await runApprovedAttention(process.argv[3],{hostFile:process.argv[4]==='--attach-host'?process.argv[5]:null,
      savedMissionId:process.argv[6]==='--mission'?process.argv[7]:null,preparationDigest:process.argv[8]==='--preparation-digest'?process.argv[9]:null});
  }
  else throw new Error('Usage: run-approved-attention.mjs --prepare <host-proof.json> | --run <preparation.json> [--attach-host <host-ready.json> [--mission <saved-TUI-Mission-id>]]');
}
