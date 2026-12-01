// CPU/file integration fixtures only: these are not model or hardware evidence.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,readFile,writeFile,realpath} from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createWorkspaceManager} from '../../client-runtime/workspace-manager.mjs';
import {createPendingCandidateStore} from '../../client-runtime/pending-candidate-store.mjs';
import {createSemanticSnapshot,freezeSemanticSnapshot} from '../../client-runtime/semantic-snapshot.mjs';
import {ensureRoundBudgetStarted} from '../../client-runtime/round-budget-contract.mjs';
import {contentDigest} from '../../client-runtime/execution-package-contract.mjs';
import {inspectReviewedCandidateEnvelope,assertReviewedCandidateTarget} from '../../client-runtime/reviewed-candidate-contract.mjs';
import {createReviewedCandidateIntake} from '../../client-runtime/ascend910b-remote/reviewed-candidate-intake.mjs';
import {createReviewedCandidateCommands} from '../../client-runtime/application/reviewed-candidate-command.mjs';
import {createCandidateCommands} from '../../client-runtime/application/candidate-commands.mjs';
import {assertFixedSoftmaxPayload} from '../../client-runtime/ascend910b-remote/fixed-baseline-boundary.mjs';
import {codexModelRequest,codexModelArguments} from '../../client-runtime/codex-client.mjs';
const exec=promisify(execFile),oracle=await readFile('manual-examples/softmax-ascend910b/oracle.py','utf8');
const initial=await readFile('manual-examples/softmax-ascend910b/run.py','utf8');
const spec=JSON.parse(await readFile('tools/ascend910b/in-container-mission.json','utf8'));
const changed=initial+'\n# CPU fixture source mutation; not a real generated candidate.\n';
const modelRequest={model:'gpt-6-astra',reasoningEffort:'ultra',serviceTier:'priority'};
const fixture=async()=>{
  const root=await realpath(await mkdtemp(path.join(os.tmpdir(),'reviewed-candidate-'))),source=path.join(root,'source'),target=path.join(root,'target'),control=path.join(root,'control');
  for(const dir of [source,target,control])await mkdir(dir);
  for(const dir of [source,target]){
    await writeFile(path.join(dir,'run.py'),initial);await writeFile(path.join(dir,'oracle.py'),oracle);
    const git=async args=>exec('git',['-c','core.autocrlf=false','-c','core.hooksPath=/dev/null','-c','user.name=CPU Fixture','-c','user.email=fixture@invalid','-c','commit.gpgsign=false',...args],{cwd:dir});
    await git(['init']);await git(['add','.']);await git(['commit','-m','CPU fixture']);
  }
  const manager=createWorkspaceManager(),now=Date.now(),startedAt=new Date(now-2000).toISOString();
  const mission={...structuredClone(spec),id:'MIS_SOURCE',repository:source,projectRoot:source};
  mission.semanticSnapshot=freezeSemanticSnapshot(createSemanticSnapshot({mission,semanticDraft:spec.semanticDraft}));
  const state={activeMissionId:mission.id,missions:[mission],agent:{runId:'codex_fixture'},testMatrix:mission.testMatrix,
    baseline:{status:'complete',oracleRunPy:oracle},iterationStats:{round:0},candidateEvaluations:[],runHistory:[]};
  ensureRoundBudgetStarted(state,{nowMs:now-2000});
  await writeFile(path.join(source,'run.py'),changed);
  const diff=await manager.captureDiff(source,{readOnly:true}),candidate={id:'candidate-01',sourceRunId:'codex_fixture',files:'run.py',patchDigest:diff.digest};
  const store=createPendingCandidateStore({artifactDirForMission:()=>path.join(root,'artifacts')});
  const pending=await store.freeze({state,mission,candidate,workspace:source,diff}),bundle=await store.read(pending);
  const run={runId:'codex_fixture',missionId:mission.id,workspace:source,threadId:'thread_fixture',modelRequest,
    status:'completed',process:{exitCode:0},resourceRelease:{confirmed:true},startedAt,completedAt:new Date(now).toISOString()};
  const events=[{type:'thread.started',thread_id:run.threadId},{type:'item.completed',item:{type:'agent_message',text:JSON.stringify({candidates:[{id:'one',title:'CPU fixture',files:'run.py',hypothesis:'fixture',change:'fixture'}]})}},{type:'turn.completed'}];
  const envelope={schema:'operator-studio.reviewed-generation/v1',bundle,runJson:JSON.stringify(run),eventsJsonl:events.map(e=>JSON.stringify(e)).join('\n')+'\n'};
  const bytes=Buffer.from(JSON.stringify(envelope)),approval={missionId:'MIS_TARGET',candidateId:candidate.id,sourceRunId:run.runId,
    envelopeDigest:contentDigest(bytes),patchDigest:diff.digest,runDigest:contentDigest(changed),oracleDigest:contentDigest(oracle)};
  await writeFile(path.join(control,'reviewed-candidate.json'),bytes);
  const targetMission={...structuredClone(mission),id:'MIS_TARGET',repository:target,projectRoot:target};
  targetMission.semanticSnapshot=freezeSemanticSnapshot(createSemanticSnapshot({mission:targetMission,semanticDraft:spec.semanticDraft}));
  const targetState={...structuredClone(state),activeMissionId:targetMission.id,missions:[targetMission],agent:{status:'idle'},iterationStats:{round:0},stage:'diagnosis'};
  return {root,source,target,control,manager,approval,bytes,envelope,targetState,now,store};
};
test('real frozen bundle -> reviewed command -> real Git diff -> original apply-patch',async()=>{
  const f=await fixture();
  const intake=createReviewedCandidateIntake({approval:f.approval,control:f.control,assertDeployment:async()=>{},workspaceManager:f.manager,
    ensureMissionWorkspace:async id=>{assert.equal(id,'MIS_TARGET');return f.target;},createWorkspaceCheckpoint:async()=>({id:'fixture-checkpoint',stableDigest:null})});
  const command=createReviewedCandidateCommands({intake})['import-reviewed-candidate'];
  const p=await command.prepare({state:f.targetState,body:{missionId:'MIS_TARGET',envelopeDigest:f.approval.envelopeDigest},runEffect:fn=>fn()});
  await command.validateApply({state:f.targetState,payload:p.payload});command.apply(f.targetState,p.payload);
  assert.equal(command.isApplied(f.targetState,p.payload),true);
  assert.equal(f.targetState.agent.runId,'codex_fixture');
  assert.equal(f.targetState.agent.generationOrigin.missionId,'MIS_SOURCE');
  assert.equal(f.targetState.iterationStats.roundBudget.deadlineAt,f.envelope.bundle.manifest.roundBudget.deadlineAt);
  const apply=createCandidateCommands({agentRuntime:{describe:async()=>({mode:'codex-cli'})},isManagedWorkspaceRuntimeMode:()=>true,
    ensureMissionWorkspace:async()=>f.target,workspaceManager:f.manager,path,rootDir:f.root,mkdir,writeFile,
    artifactDirForMission:()=>path.join(f.root,'target-artifacts'),addAuditEvent:()=>{},appendRuntimeEvent:()=>{}})['apply-patch'];
  const prepared=await apply.prepare({state:f.targetState,body:{candidate:'candidate-01'},runEffect:fn=>fn()});
  apply.apply(f.targetState,prepared.payload);
  assert.equal(f.targetState.patchApplied,true);assert.equal(f.targetState.appliedCandidateId,'candidate-01');
  assert.equal(f.targetState.agent.currentAction.type,'test.plan');
  assert.equal(await readFile(path.join(f.target,'run.py'),'utf8'),changed);
  assert.equal(await readFile(path.join(f.target,'oracle.py'),'utf8'),oracle);
  // Fail before effects for a repeated or wrong target.
  await assert.rejects(()=>command.prepare({state:f.targetState,body:{missionId:'MIS_TARGET',envelopeDigest:f.approval.envelopeDigest},runEffect:()=>assert.fail('unexpected effect')}));
});
test('tampering, fake completion, source expiry, contract drift and missing authorization refuse',async()=>{
  const f=await fixture(),reviewed=inspectReviewedCandidateEnvelope(f.bytes,f.approval);
  assert.doesNotThrow(()=>assertReviewedCandidateTarget(f.targetState,reviewed,{now:f.now}));
  for(const mutate of [e=>{const r=JSON.parse(e.runJson);r.process.exitCode=1;e.runJson=JSON.stringify(r);},e=>{const r=JSON.parse(e.runJson);r.resourceRelease.confirmed=false;e.runJson=JSON.stringify(r);},e=>{const r=JSON.parse(e.runJson);r.runId='fake';e.runJson=JSON.stringify(r);},e=>e.eventsJsonl='{}\n']){
    const e=structuredClone(f.envelope);mutate(e);const b=Buffer.from(JSON.stringify(e));
    assert.throws(()=>inspectReviewedCandidateEnvelope(b,{...f.approval,envelopeDigest:contentDigest(b)}));
  }
  assert.throws(()=>inspectReviewedCandidateEnvelope(Buffer.from('changed'),f.approval));
  assert.throws(()=>assertReviewedCandidateTarget(f.targetState,reviewed,{now:f.now+900001}));
  const drift=structuredClone(f.targetState);drift.testMatrix.testSpec.correctness.requestedCases=1;
  assert.throws(()=>assertReviewedCandidateTarget(drift,reviewed));
});
test('JS file guard admits only exact candidate/oracle/mission/run/matrix tuple, default remains baseline-only',async()=>{
  const f=await fixture(),testSpec=spec.testMatrix.testSpec;
  const payload={purpose:'candidate',missionId:'MIS_TARGET',candidate:{id:'candidate-01',digest:f.approval.patchDigest,sourceRunId:'codex_fixture'},
    runPy:changed,oracleRunPy:oracle,deadline:new Date(Date.now()+60000).toISOString(),matrix:{environments:['Ascend910B'],testSpec},implementationFiles:{}};
  const context={oracleBytes:Buffer.from(oracle),testSpec,reviewedCandidate:f.approval};
  assert.doesNotThrow(()=>assertFixedSoftmaxPayload(payload,context));
  assert.throws(()=>assertFixedSoftmaxPayload(payload,{...context,reviewedCandidate:null}));
  for(const mutate of [p=>p.runPy+=' ',p=>p.oracleRunPy+=' ',p=>p.candidate.sourceRunId='foreign',p=>p.missionId='foreign',p=>p.candidate.digest=contentDigest('x'),p=>p.matrix.testSpec.correctness.requestedCases=1,p=>p.implementationFiles={'x.py':'x'}]){
    const p=structuredClone(payload);mutate(p);assert.throws(()=>assertFixedSoftmaxPayload(p,context));
  }
});
test('explicit model parameters survive ignored host config; no actual routing assertion',()=>{
  const request=codexModelRequest(modelRequest,{});
  assert.deepEqual(codexModelArguments(request),['--model','gpt-6-astra','-c','model_reasoning_effort="ultra"','-c','service_tier="priority"']);
  assert.deepEqual(codexModelArguments(codexModelRequest({},{})),[]);
  assert.throws(()=>codexModelRequest({reasoningEffort:'anything'},{}));
});
