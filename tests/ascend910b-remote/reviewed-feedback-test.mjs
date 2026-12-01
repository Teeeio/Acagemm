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
import {createSemanticSnapshot,freezeSemanticSnapshot,createSemanticTaskBinding} from '../../client-runtime/semantic-snapshot.mjs';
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
spec.testMatrix=normalizeMissionTestMatrix(spec.testMatrix);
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

import {applyOperatorTestSnapshot} from '../../client-runtime/operator-test-evidence.mjs';
import {createReviewedFeedbackCommands} from '../../client-runtime/application/reviewed-feedback-command.mjs';
import {createCommandJournal,executeCommand,hashKey} from '../../client-runtime/command-journal.mjs';
import {createRuntimeAdvanceService} from '../../client-runtime/application/runtime-advance-service.mjs';
import {advanceIteration} from '../../client-runtime/iteration-loop.mjs';
import {createCandidateValidationRoutes} from '../../client-runtime/server/candidate-validation-routes.mjs';
import {createCandidateValidationService} from '../../client-runtime/application/candidate-validation-service.mjs';
import {createBenchmarkCommands} from '../../client-runtime/application/benchmark-command.mjs';
import {createOperatorTestQueue} from '../../client-runtime/operator-test-queue.mjs';
import {normalizeMissionTestMatrix} from '../../client-runtime/test-spec.mjs';
import {baselineMatchesMatrix,missionShapeKeyFor,normalizeBaselineKind,resolveBaselineRunPlan} from '../../client-runtime/baseline-resolver.mjs';
import {canonicalJson} from '../../client-runtime/execution-package-contract.mjs';
import {completeCorrectness} from '../../client-runtime/correctness-coverage.mjs';
const terminal=async({expired=false,value=11}={})=>{
  const f=await fixture(),s=f.targetState,a=f.approval;
  s.missionPaused=true;s.stateVersion=0;
  const intake=createReviewedCandidateIntake({approval:a,control:f.control,assertDeployment:async()=>{},workspaceManager:f.manager,
    ensureMissionWorkspace:async()=>f.target,createWorkspaceCheckpoint:async()=>({id:'fixture-checkpoint'})});
  const imported=createReviewedCandidateCommands({intake})['import-reviewed-candidate'];
  const prepared=await imported.prepare({state:s,body:{missionId:a.missionId,envelopeDigest:a.envelopeDigest},runEffect:fn=>fn()});
  await imported.validateApply({state:s,payload:prepared.payload});imported.apply(s,prepared.payload);
  // Original baseline projection, three CPU fixture measurements, never NPU evidence.
  const measurements=value=>['primary','small','boundary'].map(profile=>({profile,environment:'Ascend910B',value,unit:'us',metric:'latency_p50',settled:true,settlements:2,
    correctness:completeCorrectness(24)}));
  const binding=createSemanticTaskBinding(s.missions[0].semanticSnapshot,{testSpec:s.testMatrix.testSpec,oracleDigest:a.oracleDigest,baselineDigest:a.oracleDigest});
  const snapshot=(taskId,runId,candidate,value)=>({taskId,status:'completed',progress:100,completedAt:new Date().toISOString(),resourceRelease:{confirmed:true},
    payload:{requestId:runId,candidate,semanticBinding:binding},result:{environment:{requested:['Ascend910B'],executionMode:'cpu',liveHardware:false,publishable:false},benchmark:measurements(value),tracer:{format:'operator-trace/v1',status:'completed',events:[]},profiler:{format:'operator-profile/v1',status:'completed',metrics:{}}}});
  const source={authority:'user-provided',kind:'pytorch_reference',repository:f.target,
    commit:(await exec('git',['-C',f.target,'rev-parse','HEAD'])).stdout.trim(),path:'oracle.py',expandedSingleFile:true};
  s.baseline.source=source;
  s.benchmark={status:'running',purpose:'baseline',baselineKind:'pytorch_reference',baselineSource:source,
    matrix:structuredClone(s.testMatrix),runId:'baseline_fixture',testTaskId:'queue_baseline'};
  applyOperatorTestSnapshot(s,snapshot('queue_baseline','baseline_fixture',null,10));
  const baselineBefore=structuredClone(s.baseline);
  s.patchApplied=true;s.appliedCandidateId=a.candidateId;
  // Actual production Benchmark prepare -> durable queue -> backend receipt -> projection.
  // Only backend measurements are a CPU fixture; request/payload shape is production-owned.
  const requests=[];
  const queue=createOperatorTestQueue({filePath:path.join(f.root,'actual-queue.jsonl'),serviceClient:{
    submit:async payload=>{requests.push(structuredClone(payload));return {taskId:'backend_fixture',status:'running'};},
    get:async()=>{const {payload,...result}=snapshot('backend_fixture','unused',null,value);return result;},
  }});
  const benchmark=createBenchmarkCommands({hashKey,createSemanticTaskBinding,baselineMatchesMatrix,missionShapeKeyFor,normalizeBaselineKind,resolveBaselineRunPlan,
    addAuditEvent:()=>{},appendRuntimeEvent:()=>{},isFixedOperatorMission:()=>false,
    localC500Config:{enabled:true,kind:'local-ascend910b',executionMode:'cpu',mock:false,liveHardware:false},operatorTestQueue:queue,
    readPendingCandidate:f.store.read,readMissionRunPy:()=>assert.fail('frozen source required'),
    freezeCandidateSource:async({state,mission,candidate})=>f.store.freeze({state,mission,candidate,workspace:f.target,
      diff:await f.manager.captureDiff(f.target,{readOnly:true})})})['start-benchmark'];
  const preparedTest=await benchmark.prepare({state:s,body:{purpose:'candidate',candidate:a.candidateId,candidateDigest:a.patchDigest},
    intent:{runId:'test_fixture'},recordIntent:async()=>{},runEffect:fn=>fn()});
  benchmark.apply(s,preparedTest.payload);
  let receipt;
  try{
    for(let n=0;n<10;n++){await queue.process();receipt=await queue.readTask(s.benchmark.testTaskId);if(receipt.status==='completed')break;}
    assert.equal(receipt.status,'completed');assert.equal(requests.length,1);
    assert.equal(receipt.payload.requestId,'test_fixture');assert.equal(Object.hasOwn(receipt.payload,'runId'),false);
    assert.deepEqual(receipt.payload,requests[0]);
  }finally{queue.dispose();}
  applyOperatorTestSnapshot(s,receipt);
  const registry=createReviewedFeedbackCommands({intake,now:()=>new Date(expired?f.now+901000:Date.now()),readTask:queue.readTask,verifyFrozen:async(state,reference)=>{
    await f.store.verifyWorkspace(reference,{workspace:f.target,diff:await f.manager.captureDiff(f.target,{readOnly:true})});return f.store.read(reference);}});
  const stateFile=path.join(f.root,'feedback-state.json');await writeFile(stateFile,JSON.stringify(s));
  const loadState=async()=>JSON.parse(await readFile(stateFile,'utf8'));
  const journal=createCommandJournal({filePath:path.join(f.root,'feedback-journal.jsonl')});
  const persistState=async state=>{state.stateVersion=(state.stateVersion||0)+1;await writeFile(stateFile,JSON.stringify(state));return state;};
  const unexpected=()=>assert.fail('settlement must not start a model, queue task or next round');
  const service=createCandidateValidationService({loadState,persistState,executeCommand,journal,registry,
    guardSupportedRuntimeAction:unexpected,guardWorkflowTransition:unexpected});
  const body={envelopeDigest:a.envelopeDigest,taskId:receipt.taskId,runId:'test_fixture'};
  return {...f,s,intake,queue,registry,body,receipt,baselineBefore,service,loadState,persistState};
};
test('real frozen files + raw projection + journaled HTTP settlement closes one rejected performance round without new work',async()=>{
  const f=await terminal(),responses=[];
  const route=createCandidateValidationRoutes({json:(_r,status,body)=>responses.push({status,body}),readJson:async()=>f.body,workflow:f.service});
  await route({request:{method:'POST'},response:{},url:new URL('http://localhost/api/missions/MIS_TARGET/reviewed-candidate/settle')});
  assert.equal(responses[0].status,200);
  const after=await f.loadState(),feedback=responses[0].body.feedback;
  assert.equal(feedback.roundClosed,true);assert.equal(feedback.accounting,'round_counted');
  assert.equal(after.iterationStats.round,1);assert.equal(after.iterationStats.roundBudget.status,'completed');
  assert.equal(after.agent.runId,'codex_fixture');assert.equal(after.missionPaused,true);
  assert.equal(after.iterationStats.loopStatusReason,'reviewed_candidate_limit');
  assert.deepEqual(after.baseline,f.baselineBefore);assert.notEqual(feedback.outcome,'adopt');
  assert.equal(after.currentBest?.verified===true,false);assert.equal(feedback.nextGenerationAllowed,false);
  const again=await f.service.settleReviewedCandidate('MIS_TARGET',f.body);assert.equal(again.status,'skipped_idempotent');
  assert.equal((await f.loadState()).iterationStats.round,1);
  const unexpected=()=>assert.fail('no next model, research, queue or round allowed');
  const advance=createRuntimeAdvanceService({autopilot:{advance:unexpected},advanceIteration,
    iteration:{startMainRound:unexpected,startResearch:unexpected},reconcileWorkflowState:state=>({state,changed:false}),releaseResources:unexpected});
  assert.equal(advance.canStartNewWork(after),false);
  const advanced=await advance.advance({state:after});assert.equal(advanced.actions.iteration,'paused');
  assert.equal(advanced.state.iterationStats.round,1);
});
test('foreign task, released-state mismatch and actual source drift refuse feedback; expired clock never becomes closed',async()=>{
  const f=await terminal();
  const command=f.registry['settle-reviewed-candidate'],body={...f.body,missionId:'MIS_TARGET'};
  const conflict=structuredClone(f.receipt);conflict.payload.runId='different-run';
  const conflictingState=structuredClone(f.s);conflictingState.benchmark.snapshotFingerprint=canonicalJson(conflict);
  const conflictCommand=createReviewedFeedbackCommands({intake:f.intake,readTask:async()=>conflict,
    verifyFrozen:()=>assert.fail('conflicting request/run IDs must fail before source verification')})['settle-reviewed-candidate'];
  await assert.rejects(()=>conflictCommand.prepare({state:conflictingState,body}),{code:'REVIEWED_CANDIDATE_REJECTED'});

  await assert.rejects(()=>command.prepare({state:f.s,body:{...body,taskId:'foreign'}}));
  const pending=structuredClone(f.s);pending.benchmark.resourceRelease.confirmed=false;
  await assert.rejects(()=>command.prepare({state:pending,body}));
  await writeFile(path.join(f.target,'oracle.py'),oracle+'# drift');
  await assert.rejects(()=>command.prepare({state:f.s,body}));
  await writeFile(path.join(f.target,'oracle.py'),oracle);
  const late=await terminal({expired:true});
  const outcome=await late.service.settleReviewedCandidate('MIS_TARGET',late.body);
  assert.equal(outcome.result.feedback.roundClosed,false);assert.equal(outcome.result.feedback.reason,'round_budget');
  assert.equal(outcome.state.iterationStats.round,0);assert.equal(outcome.state.iterationStats.roundBudget.status,'expired');
});

test('original Gate adoption retains the frozen winner and closes once without publication or a new round',async()=>{
  const f=await terminal({value:8}),outcome=await f.service.settleReviewedCandidate('MIS_TARGET',f.body);
  assert.equal(outcome.result.feedback.roundClosed,true);assert.equal(outcome.result.feedback.outcome,'adopt');
  assert.equal(outcome.state.currentBest.candidateId,f.approval.candidateId);
  assert.equal(outcome.state.currentBest.frozenCandidate.identity.testRunId,'test_fixture');
  assert.equal(outcome.state.currentBest.verified,false);
  assert.equal(outcome.state.iterationStats.round,1);assert.equal(outcome.state.missionPaused,true);
  assert.deepEqual(outcome.state.baseline,f.baselineBefore);
});
