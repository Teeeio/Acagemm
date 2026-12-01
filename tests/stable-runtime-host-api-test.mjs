// Real Production HTTP admission on CPU. Positive supervisor admission is an
// injected port; no provider, credentials, CUDA probe, or formal test is invoked.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import {spawn} from 'node:child_process';
import {mkdir,mkdtemp,readFile,writeFile,access} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {PassThrough} from 'node:stream';
import {stripVTControlCharacters} from 'node:util';
import React from 'react';
import {render} from 'ink';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {setTimeout as delay} from 'node:timers/promises';
import {buildTask} from '../scripts/local-nvidia-harness/tasks.mjs';
import {admitApprovedAttention,inspectApprovedAttentionSavedMission,saveApprovedAttentionPreparedMission,attentionSpecificationWithTUIDefaultPolicy,runApprovedAttention,assertApprovedAttentionBootstrap,APPROVED_ATTENTION_BUDGETS} from '../scripts/local-nvidia-harness/run-approved-attention.mjs';
import {freezeExperienceSnapshot,createIndependentExperiment} from '../client-runtime/experiment-storage.mjs';
import {normalizeMissionTestMatrix} from '../client-runtime/test-spec.mjs';
import {inspectRuntimeAttachment} from '../tools/local-c500-tester/runtime-attachment.mjs';
import {createWorkspaceManager} from '../client-runtime/workspace-manager.mjs';
import {evaluateBusinessAcceptance} from '../client-runtime/business-acceptance.mjs';

const root=fileURLToPath(new URL('../',import.meta.url));
const tempRoot=path.join(root,'.tmp-real-agent/stable-host-api-test');await mkdir(tempRoot,{recursive:true});
const wait=async (read,until=Date.now()+20000)=>{while(Date.now()<until){try{const value=await read();if(value)return value;}catch(error){if(error.code!=='ENOENT')throw error;}await delay(100);}throw new Error('CPU API fixture did not become ready');};
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const mount=async (App,services)=>{
  const stdout=new PassThrough(),stdin=new PassThrough(),writes=[];
  Object.assign(stdout,{rows:60,columns:160,isTTY:true});
  Object.assign(stdin,{isTTY:true,setRawMode(){},ref(){},unref(){}});
  stdout.on('data',chunk=>writes.push(chunk.toString()));
  const instance=render(React.createElement(App,{services}),{stdout,stderr:stdout,stdin,exitOnCtrlC:false,patchConsole:false});
  await delay(60);
  return {text:()=>stripVTControlCharacters(writes.join('')),send:async value=>{stdin.write(value);await delay(70);},
    close:async()=>{const exited=instance.waitUntilExit();instance.unmount();await exited;instance.cleanup();stdin.destroy();stdout.destroy();}};
};

test('new OP20 uses TUI protection without changing historical matrices or allowing small-profile regression',async()=>{
  const task=await buildTask('OP20',path.join(tempRoot,'policy-input')),original=structuredClone(task.specification);
  const specification=attentionSpecificationWithTUIDefaultPolicy(original),testSpec=specification.testMatrix.testSpec;
  assert.deepEqual(original,task.specification,'historical input must remain unchanged');
  assert.equal(original.testMatrix.testSpec.acceptancePolicy,undefined);
  assert.deepEqual(testSpec.acceptancePolicy,{schemaVersion:'operator-studio.acceptance-policy/v1',
    protectedProfiles:['primary','small','boundary'],maxRegressionFraction:0,successTarget:{mode:'strict-improvement'}});
  const withoutPolicy=structuredClone(specification);delete withoutPolicy.testMatrix.testSpec.acceptancePolicy;
  assert.deepEqual(withoutPolicy,original,'only the new policy may differ');
  const measurements=values=>['primary','small','boundary'].map((profile,index)=>({profile,value:values[index],unit:'us',environment:'local_nvidia'}));
  const evaluate=values=>evaluateBusinessAcceptance({testSpec,measurements:measurements(values),testSpecDigest:'frozen-new-policy',baselineReady:true,
    baselineEvidence:{testSpecDigest:'frozen-new-policy',measurements:measurements([80,14,30])}});
  assert.equal(evaluate([72,21,38]).eligibleAsBest,false);
  assert.ok(evaluate([72,21,38]).issues.includes('PROFILE_REGRESSION:small'));
  assert.equal(evaluate([72,14,30]).eligibleAsBest,true);
  assert.equal(evaluate([80,14,30]).targetReached,false);
});

test('manual and attached bootstrap preserve every approved execution cap and provider',async()=>{
  const task=await buildTask('OP20',path.join(tempRoot,'unused-input'));
  const prepared={taskId:'OP20',budgets:{...APPROVED_ATTENTION_BUDGETS},matrix:normalizeMissionTestMatrix(task.specification.testMatrix),
    approvedProvider:{providerId:'998b9212-bbf7-4677-90f7-143e508ad9f6',serviceHost:'api.deepseek.com',model:'deepseek-v4-flash'}};
  const experiment={manifest:{configuration:{specification:{...task.specification,missionBudgetMs:1500000}}}};
  assertApprovedAttentionBootstrap(prepared,experiment);
  for(const key of Object.keys(prepared.budgets))assert.throws(()=>assertApprovedAttentionBootstrap({...prepared,budgets:{...prepared.budgets,[key]:prepared.budgets[key]+1}},experiment));
  assert.throws(()=>assertApprovedAttentionBootstrap({...prepared,approvedProvider:{...prepared.approvedProvider,serviceHost:'other.example'}},experiment));
  const matrix=structuredClone(prepared.matrix);matrix.testSpec.correctness.atol*=10;
  assert.throws(()=>assertApprovedAttentionBootstrap({...prepared,matrix},experiment));
});

const exerciseAdmission=async mode=>{
  const fixture=await mkdtemp(path.join(tempRoot,'admission-')),experimentId='cpu-stable-host-'+Date.now();
  const task=await buildTask('OP20',path.join(fixture,'input'));
  task.specification.missionBudgetMs=1500000;
  task.specification=attentionSpecificationWithTUIDefaultPolicy(task.specification);
  const snapshot=await freezeExperienceSnapshot({snapshotPath:path.join(fixture,'initial.json')});
  const experiment=await createIndependentExperiment({rootDir:path.join(fixture,'experiment'),experimentId,...snapshot,
    files:task.files,configuration:{specification:task.specification},condition:'local-only'});
  const prepared={rootDir:experiment.rootDir,experimentId,batchId:experimentId,manifestDigest:experiment.manifestDigest,
    condition:'local-only',matrix:normalizeMissionTestMatrix(task.specification.testMatrix),budgets:{missionWallMs:1500000}};
  const sourceRoot=path.join(experiment.rootDir,'tui-source');
  await createWorkspaceManager({gitCommand:process.env.GIT_COMMAND||'git'}).ensure({missionId:experimentId,target:sourceRoot,repository:experiment.inputDir,mode:'snapshot'});
  const intakeFile=path.join(experiment.rootDir,'tui-mission.json');
  await writeFile(intakeFile,JSON.stringify({...task.specification,repository:sourceRoot,projectRoot:sourceRoot,start:false,
    experiment:{id:experimentId,batchId:experimentId,taskId:'OP20',replicate:1,condition:'local-only',manifestDigest:'sha256:'+experiment.manifestDigest}}));
  prepared.tuiIntake={file:intakeFile,sourceRoot,sha256:hash(await readFile(intakeFile))};
  const recordFile=path.join(experiment.rootDir,'host-ready.json');
  const hostModule=pathToFileURL(path.join(root,'tools/local-c500-tester/stable-runtime-host.mjs')).href;
  const ownerCode=`import net from 'node:net';import{startStableRuntimeHost}from${JSON.stringify(hostModule)};
    const server=net.createServer();await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;await new Promise(r=>server.close(r));
    process.env.LOCAL_C500_API_PORT=String(port);process.env.LOCAL_C500_API_URL='http://127.0.0.1:'+port;
    await startStableRuntimeHost({recordFile:${JSON.stringify(recordFile)},
      preparationIdentity:${JSON.stringify({experimentId,manifestDigest:experiment.manifestDigest})},
      preflight:async()=>({ready:true,supervisionRequired:true,supervision:{outsideInheritedJobs:true,checkedBeforeResume:true},fixtureOnly:true}),
      showTui:()=>new Promise(resolve=>process.once('message',value=>{if(value==='close')resolve();}))});`;
  const environment={...process.env,...experiment.environment,LOCAL_C500_TESTER_HOME:experiment.rootDir,OPERATOR_RUNTIME_MODE:'claude-code',
    OPERATOR_TEST_BACKEND:'local-shared-gpu',OPERATOR_HARDWARE_DISABLED:'1',OPERATOR_LOCAL_C500_MOCK:'0',OPERATOR_LOCAL_C500_SIMULATION:'0',
    OPERATOR_SIMULATION:'0',TEMP:tempRoot,TMP:tempRoot,CLAUDE_COMMAND:path.join(fixture,'missing-cli'),OPERATOR_GPU_PYTHON:path.join(fixture,'missing-python')};
  for(const key of Object.keys(environment))if(key.startsWith('ANTHROPIC_')||key.startsWith('OPERATOR_RUNTIME_EXPECTED_'))delete environment[key];
  delete environment.OPERATOR_RUNTIME_CONNECTION_MODE;
  const owner=spawn(process.execPath,['--input-type=module','-e',ownerCode],{cwd:root,env:environment,windowsHide:true,stdio:['ignore','pipe','pipe','ipc']});
  let logs='',ownerStdout='';owner.stdout.on('data',b=>{ownerStdout+=b;logs+=b;});owner.stderr.on('data',b=>logs+=b);
  let bridge,ui,uiNavigationDeadline;const originalEnvironment={...process.env};
  try{
    // The host publishes this event only after its complete record write. File
    // existence alone is not readiness: wx creates it before the write finishes.
    const readyLine=await wait(()=>{if(owner.exitCode!==null)throw new Error(logs);
      return ownerStdout.split(/\r?\n/).slice(0,-1).find(line=>line.startsWith('{"phase":"manual_TUI_host_ready",'));});
    const ready=JSON.parse(readyLine);assert.equal(ready.ownerPid,owner.pid);assert.equal(ready.recordFile,recordFile);
    const attachment=await inspectRuntimeAttachment(recordFile);bridge=attachment.record.bridge;
    assert.equal(ready.runtimePid,bridge.pid);
    assert.equal(bridge.experimentIsolation.manifestDigest,experiment.manifestDigest);
    Object.assign(process.env,environment,attachment.environment);
    const client=await import('../tools/local-c500-tester/production-api.mjs');
    const {App}=await import('../tools/local-c500-tester/app.mjs');
    const before=await client.ensureProductionRuntime();assert.equal(before.__bridge.pid,bridge.pid);
    let published,publishedDraft,savedMissionId;
    if(mode==='automatic'){
      const changed={...prepared,tuiIntake:{...prepared.tuiIntake,sha256:'changed'}};
      await assert.rejects(saveApprovedAttentionPreparedMission({client,experiment,prepared:changed}),/changed; stop before saving/);
      assert.equal((await client.loadProductionState()).state.missions.length,0);
      const runFile=path.join(sourceRoot,'run.py'),originalRun=await readFile(runFile);
      await writeFile(runFile,Buffer.concat([originalRun,Buffer.from('\n# changed intake source\n')]));
      try{await assert.rejects(saveApprovedAttentionPreparedMission({client,experiment,prepared}),/source changed; stop before saving/);}
      finally{await writeFile(runFile,originalRun);}
      assert.equal((await client.loadProductionState()).state.missions.length,0);
      const admitted=await saveApprovedAttentionPreparedMission({client,experiment,prepared});savedMissionId=admitted.missionId;
      assert.equal(admitted.preparedMissionReceipt.physicalHumanTUIObservation,false);
      assert.equal(admitted.preparedMissionReceipt.modelStarts,0);assert.equal(admitted.preparedMissionReceipt.gpuTasks,0);
      await assert.rejects(saveApprovedAttentionPreparedMission({client,experiment,prepared}),/already has Missions/);
      // A real HTTP snapshot need not arrive inside the mount helper's 60 ms.
      // Delay this CPU port deliberately, then use one original 20 s UI window
      // for navigation and details. Each key is sent once, after its real frame.
      uiNavigationDeadline=Date.now()+20000;
      ui=await mount(App,{...client,loadTuiState:async()=>{await delay(250);return client.loadProductionState();}});
      await wait(()=>ui.text().includes('· 1 个任务'),uiNavigationDeadline);
      await ui.send('1');
      await wait(()=>ui.text().includes('已有 Mission')&&ui.text().includes(savedMissionId),uiNavigationDeadline);
      await ui.send('\r');
    }else{
      ui=await mount(App,{...client,loadTuiState:()=>client.loadProductionState(),publishMissionDraft:async draft=>{
        publishedDraft=structuredClone(draft);published=await client.publishMissionDraft(draft);return published;
      }});
      await ui.send('n');await ui.send('\t');await ui.send('\u001b[C');await ui.send('\t');await ui.send(intakeFile);
      assert.match(ui.text(),/● 导入规格/);assert.ok(ui.text().includes('tui-mission.json'));
      await ui.send('\r');await wait(()=>published);
      assert.equal(publishedDraft.inputMode,'spec-file');assert.equal(publishedDraft.execution,'save');savedMissionId=published.missionId;
    }
    const readOnlyClient={...client,api:{...client.api,post:()=>{throw new Error('Read-only inspection attempted an HTTP mutation');}}};
    const inspected=await inspectApprovedAttentionSavedMission({client:readOnlyClient,experiment,prepared,savedMissionId});
    await assert.rejects(access(path.join(experiment.rootDir,'admission.json')),{code:'ENOENT'});
    await assert.rejects(inspectApprovedAttentionSavedMission({client:readOnlyClient,experiment,prepared,savedMissionId:'foreign-Mission'}));
    const drift=structuredClone(prepared);drift.matrix.testSpec.acceptancePolicy.maxRegressionFraction=.1;
    await assert.rejects(inspectApprovedAttentionSavedMission({client:readOnlyClient,experiment,prepared:drift,savedMissionId}),/differs from the frozen/);
    const detailsDeadline=uiNavigationDeadline??Date.now()+20000;
    await wait(()=>ui.text().includes('─ 工作流 ')&&ui.text().includes('[M]'),detailsDeadline);
    await ui.send('h');await wait(()=>ui.text().includes('保护场景：primary、small、boundary'),detailsDeadline);
    assert.match(ui.text(),/允许延迟退化 ≤ 0%/);
    const admitted=await admitApprovedAttention({client:readOnlyClient,experiment,prepared,savedMissionId});
    assert.equal(admitted.missionId,inspected.missionId);assert.equal(admitted.missionId,savedMissionId);
    assert.equal(admitted.readBack.state.missions.length,1,'reuse must not create a second Mission');
    assert.equal(admitted.mission.missionPaused,true);assert.equal(admitted.mission.agent.runId,null);
    assert.equal(admitted.readBack.tasks.length,0);assert.equal(admitted.evaluation.report.reliability.generationRuns,0);
    assert.equal(admitted.evaluation.report.reliability.tests.total,0);
    const receipt=JSON.parse(await readFile(path.join(experiment.rootDir,'admission.json'),'utf8'));
    assert.equal(receipt.prospectiveSemanticSnapshot.correctnessContract.oracleDigest,receipt.referenceDigest);
    assert.equal(receipt.prospectiveSemanticSnapshot.benchmarkContract.baselineDigest,receipt.referenceDigest);
    assert.equal((await client.ensureProductionRuntime()).__bridge.pid,bridge.pid);
    assert.equal(await client.stopProductionRuntime(),false,'attached client must not stop the manual owner');
    const state=await client.loadProductionState();assert.equal(state.mission.id,admitted.missionId);
    await ui.close();ui=null;owner.send('close');await wait(()=>owner.exitCode!==null);
    const closed=JSON.parse(await readFile(recordFile+'.closed.json','utf8'));assert.equal(closed.runtimeStopped,true);
    await writeFile(path.join(fixture,'cpu-api-receipt.json'),JSON.stringify({passed:true,actualProductionHTTP:true,
      missionId:admitted.missionId,bridge,referenceDigest:receipt.referenceDigest,
      semanticDigest:receipt.prospectiveSemanticSnapshot.digest,frozenCorrectnessCases:24,requiredBenchmarkProfiles:['primary','small','boundary'],
      acceptancePolicyPresent:Object.hasOwn(admitted.mission.testMatrix.testSpec,'acceptancePolicy'),
      entry:mode,actualInkKeys:mode==='automatic'?['1 existing Mission','Enter open','h details']:['n','Tab','Right','Tab','absolute intake path','Enter save','h details'],physicalHumanInput:false,
      acceptancePolicy:admitted.mission.testMatrix.testSpec.acceptancePolicy,sameSavedMissionReused:true,
      missionPaused:true,providerPrompts:0,gpuProbes:0,formalGpuTasks:0,injectedSupervisorAdmission:true,closed},null,2)+'\n',{flag:'wx'});
    console.log(JSON.stringify({receipt:path.join(fixture,'cpu-api-receipt.json'),providerPrompts:0,gpuTasks:0}));
  }finally{
    if(ui)await ui.close();
    if(owner.exitCode===null)owner.kill('SIGTERM');
    if(bridge){try{process.kill(bridge.pid,'SIGTERM');}catch(error){if(error.code!=='ESRCH')throw error;}}
    for(const key of Object.keys(process.env))if(!Object.hasOwn(originalEnvironment,key))delete process.env[key];
    Object.assign(process.env,originalEnvironment);
  }
};
const automaticFixture=process.env.OPERATOR_CPU_ATTENTION_AUTO_FIXTURE==='1';
test(automaticFixture?'prepared-Mission CPU auto-save fixture':'real Ink saves protected OP20 through real HTTP and reuses that paused Mission on the same manual Runtime',()=>exerciseAdmission(automaticFixture?'automatic':'ink'));
if(!automaticFixture)test('prepared Mission auto-save uses real Production API, refuses replay and stays paused with zero generation/tests',async()=>{
  // The real client captures tester-home at module load. A fresh Node fixture
  // keeps the second independent store from inheriting the first client's home.
  const environment={...process.env,OPERATOR_HARDWARE_DISABLED:'1',OPERATOR_AUTO_TICK:'0',OPERATOR_CPU_ATTENTION_AUTO_FIXTURE:'1'};
  delete environment.NODE_TEST_CONTEXT; // New CLI runner, not a nested test worker.
  const child=spawn(process.execPath,['--test','--test-reporter=tap','--test-name-pattern','^prepared-Mission CPU auto-save fixture',fileURLToPath(import.meta.url)],
    {cwd:root,env:environment,windowsHide:true,stdio:['ignore','pipe','pipe']});
  let output='';child.stdout.on('data',bytes=>output+=bytes);child.stderr.on('data',bytes=>output+=bytes);
  const exitCode=await new Promise((resolve,reject)=>{child.on('error',reject);child.on('close',resolve);});
  assert.equal(exitCode,0,output);assert.match(output,/# pass 1\b/);console.log(output);
});

test('already-started approved attempt is never replayed',async()=>{
  const parent=path.join(root,'docs/development/evidence/acagemm-assessment-20261009');await mkdir(parent,{recursive:true});
  const runRoot=await mkdtemp(path.join(parent,'cpu-started-attempt-'));
  const file=path.join(runRoot,'preparation.json');
  await writeFile(file,JSON.stringify({schemaVersion:'acagemm.stable-attention/v1',rootDir:runRoot}));
  await writeFile(path.join(runRoot,'run-started.json'),'retained original attempt');
  await assert.rejects(runApprovedAttention(file),/already started/);
  assert.equal(await readFile(path.join(runRoot,'run-started.json'),'utf8'),'retained original attempt');
});
