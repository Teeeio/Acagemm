// One authorized transferred candidate: original Gate/accounting, no next work ports.
import {assertResourcesReleased,assertMissionExecutionNotRetired} from '../cancellation-contract.mjs';
import {canonicalJson,contentDigest} from '../execution-package-contract.mjs';
import {reviewedCandidateError} from '../reviewed-candidate-contract.mjs';
import {runAutomaticAdoption} from '../knowledge-state.mjs';
import {bindAutomaticBestCandidate} from '../best-candidate-export.mjs';
import {settleIterationEvidenceRound} from '../iteration-loop.mjs';
import {inspectRoundBudget,expireRoundBudget} from '../round-budget-contract.mjs';
import {isInfrastructureTestFailure,isUnobservedTestFailure,matchesOperatorTestSnapshot} from '../operator-test-evidence.mjs';
import {appendRuntimeEvent} from '../runtime-events.mjs';
const need=(ok,message)=>{if(!ok)throw reviewedCandidateError(message);};
const digest=value=>contentDigest(canonicalJson(value));
const bindingState=state=>({benchmark:state.benchmark,baseline:state.baseline,decision:state.decisionReview,
  candidate:state.candidateEvaluations,roundBudget:state.iterationStats?.roundBudget});

const settle=(state,payload)=>{
  const {identity,settledAt,snapshot}=payload,nowMs=Date.parse(settledAt);
  const clock=inspectRoundBudget(state,{nowMs});
  let reason=clock.status==='invalid'?'round_budget_invalid':clock.expired?'round_budget'
    :isInfrastructureTestFailure(snapshot)?'infrastructure_failure'
      :isUnobservedTestFailure(snapshot)?'test_observation_unavailable'
        :snapshot.status==='cancelled'?'test_cancelled'
          :['awaiting_review','waiting_external_verification'].includes(state.decisionReview?.status)?state.decisionReview.status:null;
  if(clock.expired)expireRoundBudget(state,{nowMs});
  let accounting=null;
  if(!reason){
    if(snapshot.status==='completed'){
      runAutomaticAdoption(state,'Reviewed candidate result received through the original Accept Gate.');
      bindAutomaticBestCandidate(state);
      state.stage=state.benchmark.evidenceDecision?.correctness?.passed===true?'evidence':'diagnosis';
    }
    state.agent={...state.agent,status:'completed',currentAction:null};
    accounting=settleIterationEvidenceRound(state,{nowMs});
  }
  const roundClosed=accounting?.action==='round_counted'
    &&state.iterationStats?.lastCountedRunId===identity.sourceRunId
    &&state.iterationStats?.roundBudget?.status==='completed';
  reason ||= roundClosed?null:'evidence_not_settled';
  const feedback={schemaVersion:'operator-studio.reviewed-feedback/v1',...identity,settledAt,
    snapshotDigest:digest(snapshot),roundClosed,accounting:accounting?.action||null,
    status:roundClosed?'completed':'blocked',reason,outcome:state.decisionReview?.resolution?.outcome||null,
    baselineEvidence:structuredClone(state.baseline.evidence),
    nextGenerationAllowed:false,nextRoundAllowed:false};
  state.iterationStats={...state.iterationStats,reviewedFeedback:feedback,loopStatus:'blocked',
    loopStatusReason:reason||'reviewed_candidate_limit'};
  state.missionPaused=true;
  const mission=state.missions.find(m=>m.id===identity.missionId);mission.missionPaused=true;
  state.agent={...state.agent,currentAction:null,phase:roundClosed?'Reviewed round complete; authorized candidate limit reached':'Reviewed candidate stopped: '+reason};
  appendRuntimeEvent(state,'reviewed_candidate.feedback_settled',feedback,{kind:'policy',mode:'client'});
  return feedback;
};

export const createReviewedFeedbackCommands=({intake,readTask,verifyFrozen,now=()=>new Date()})=>{
  const verify=async(state,body)=>{
    const a=intake?.approval,b=state.benchmark,f=b?.automaticFrozenCandidate;
    need(a&&Object.keys(body).sort().join(',')==='envelopeDigest,missionId,runId,taskId'
      &&body.missionId===a.missionId&&body.envelopeDigest===a.envelopeDigest
      &&state.activeMissionId===a.missionId&&state.missionPaused===true,'Exact paused reviewed Mission required.');
    assertMissionExecutionNotRetired(state);assertResourcesReleased(state);
    need(!state.iterationStats?.pendingValidation&&!state.iterationStats?.pendingTest
      &&state.iterationStats?.loopStatus!=='stopped','Reviewed feedback cannot settle a different workflow or stopped Mission.');
    need(state.baseline?.status==='complete'&&state.baseline.evidence?.runId&&state.baseline.evidence?.testTaskId
      &&b?.comparisonBaseline?.runId===state.baseline.evidence.runId,'Original completed baseline binding required.');
    need(b?.testTaskId===body.taskId&&b?.runId===body.runId&&b.purpose==='candidate'
      &&['complete','failed','cancelled'].includes(b.status)&&b.resourceRelease?.confirmed===true
      &&state.agent?.runId===a.sourceRunId&&state.agent?.generationOrigin?.envelopeDigest===a.envelopeDigest
      &&state.appliedCandidateId===a.candidateId&&b.candidate?.id===a.candidateId
      &&b.candidate.digest===a.patchDigest&&b.candidate.sourceRunId===a.sourceRunId,'Original terminal candidate/run identity required.');
    const mission=state.missions.find(m=>m.id===a.missionId);
    need(f?.missionId===a.missionId&&f.candidateId===a.candidateId&&f.sourceRunId===a.sourceRunId
      &&f.patchDigest===a.patchDigest&&f.baselineDigest===a.oracleDigest
      &&f.semanticDigest===mission?.semanticSnapshot?.digest
      &&f.roundId===state.iterationStats?.roundBudget?.roundId,'Original automatically frozen candidate required.');
    const snapshot=await readTask(body.taskId);
    need(snapshot.taskId===body.taskId&&['completed','failed','cancelled'].includes(snapshot.status)
      &&snapshot.resourceRelease?.confirmed===true&&snapshot.payload?.requestId===body.runId
      &&(snapshot.payload.runId==null||snapshot.payload.runId===snapshot.payload.requestId)
      &&snapshot.payload.candidate?.id===a.candidateId&&snapshot.payload.candidate.digest===a.patchDigest
      &&snapshot.payload.candidate.sourceRunId===a.sourceRunId
      &&matchesOperatorTestSnapshot(b.snapshotFingerprint,snapshot),'Raw terminal queue receipt differs from the original projection.');
    await intake.verify(state,{diff:{digest:a.patchDigest}});
    const bundle=await verifyFrozen(state,f),manifest=bundle.manifest;
    need(canonicalJson(state.testMatrix)===canonicalJson(manifest.testMatrix)
      &&manifest.semanticDigest===mission.semanticSnapshot.digest
      &&['hardware','metric','implementation','operatorProfile','objective','sourcePolicy'].every(key=>
        canonicalJson(mission[key]??null)===canonicalJson(manifest.mission[key]??null))
      &&(state.objective==null||canonicalJson(state.objective)===canonicalJson(manifest.mission.objective)),
      'Frozen Mission semantics or acceptance conditions changed before feedback.');
    return {snapshot,identity:{...body,candidateId:a.candidateId,sourceRunId:a.sourceRunId,
      patchDigest:a.patchDigest,manifestDigest:f.manifestDigest,roundId:f.roundId}};
  };
  return {'settle-reviewed-candidate':{
    keyFor:(state,body)=>`reviewed-feedback:${state.activeMissionId}:${body.envelopeDigest}:${body.taskId}:${body.runId}`,
    isApplied:(state,p)=>Boolean(p?.identity)&&state.iterationStats?.reviewedFeedback?.taskId===p.identity.taskId
      &&state.iterationStats.reviewedFeedback.envelopeDigest===p.identity.envelopeDigest,
    prepare:async({state,body})=>{
      const verified=await verify(state,body),payload={...verified,settledAt:now().toISOString(),stateDigest:digest(bindingState(state))};
      const clone=structuredClone(state),feedback=settle(clone,payload);
      return {payload,result:{feedback}};
    },
    validateApply:async({state,payload})=>{
      await verify(state,{...Object.fromEntries(['missionId','envelopeDigest','runId','taskId'].map(k=>[k,payload.identity[k]]))});
      need(digest(bindingState(state))===payload.stateDigest,'Candidate evidence changed before feedback commit.');
      const preparedClock=inspectRoundBudget(state,{nowMs:Date.parse(payload.settledAt)});
      const currentClock=inspectRoundBudget(state,{nowMs:now().getTime()});
      need(preparedClock.expired||!currentClock.expired,'Original round expired before feedback commit; preserve the receipt.');
    },
    apply:(state,payload)=>{settle(state,payload);},
  }};
};
