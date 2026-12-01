import {assertResourcesReleased,assertMissionExecutionNotRetired} from '../cancellation-contract.mjs';
import {assertReviewedCandidateTarget,reviewedCandidateError} from '../reviewed-candidate-contract.mjs';
export const createReviewedCandidateCommands = ({intake,now=()=>new Date()}) => ({
  'import-reviewed-candidate': {
    tracksEffects:true,
    keyFor:(state,body)=>`reviewed-candidate:${state.activeMissionId}:${body.envelopeDigest}`,
    isApplied:(state,payload)=>state.agent?.generationOrigin?.envelopeDigest===payload?.approval?.envelopeDigest
      && state.candidateEvaluations?.some(c=>c.id===payload.candidate.id&&c.patchDigest===payload.candidate.patchDigest),
    prepare:async({state,body,runEffect})=>{
      if(!intake || Object.keys(body).sort().join(',')!=='envelopeDigest,missionId'
        || body.envelopeDigest!==intake.approval.envelopeDigest || body.missionId!==intake.approval.missionId)
        throw reviewedCandidateError('Only the startup-pinned reviewed candidate may be imported.');
      assertMissionExecutionNotRetired(state);assertResourcesReleased(state);
      const reviewed=await intake.read();
      const roundBudget=assertReviewedCandidateTarget(state,reviewed,{now:now().getTime()});
      return runEffect(async()=>({payload:{...await intake.prepare(state,reviewed),roundBudget,
        approval:reviewed.approval,run:reviewed.run},result:{candidateId:reviewed.approval.candidateId,
        sourceRunId:reviewed.run.runId,envelopeDigest:reviewed.approval.envelopeDigest}}));
    },
    validateApply:async({state,payload})=>{
      assertMissionExecutionNotRetired(state);assertResourcesReleased(state);
      const reviewed=await intake.read();
      assertReviewedCandidateTarget(state,reviewed,{now:now().getTime()});
      await intake.verify(state,payload);
    },
    apply:(state,p)=>{
      state.candidateEvaluations=[structuredClone(p.candidate)];state.stage='candidate';
      state.iterationStats={...state.iterationStats,roundBudget:structuredClone(p.roundBudget)};
      state.workflowRecovery={...state.workflowRecovery,checkpoints:[...(state.workflowRecovery?.checkpoints||[]),p.checkpoint].slice(-5)};
      state.agent={...state.agent,status:'awaiting_action',executionStatus:'completed',runtimeKind:'codex-cli',
        runId:p.run.runId,threadId:p.run.threadId,startedAt:p.run.startedAt,generationCompletedAt:p.run.completedAt,
        resourceRelease:structuredClone(p.run.resourceRelease),modelRequest:p.run.modelRequest,
        generationOrigin:structuredClone(p.candidate.generationOrigin),candidateValidation:p.candidateValidation,
        phase:'Reviewed external generation imported',currentAction:{id:'apply-'+p.candidate.id,type:'candidate.plan',
          title:'Apply reviewed generated candidate',risk:'medium',approvalRequired:false,approvalPolicy:'client-controlled'}};
    },
  },
});
