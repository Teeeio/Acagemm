// Pure single-candidate intake contract. Integrity is not authorization: the
// composition root must separately pin the reviewed envelope digest.
import {assertPendingCandidateBundle} from './pending-candidate-bundle-contract.mjs';
import {canonicalJson, contentDigest} from './execution-package-contract.mjs';
import {parseAgentResult} from './agent-result.mjs';
import {inspectRoundBudget} from './round-budget-contract.mjs';
export const reviewedCandidateError = message => Object.assign(new Error(message), {code:'REVIEWED_CANDIDATE_REJECTED',status:409});
const need=(ok,message)=>{if(!ok)throw reviewedCandidateError(message);};
const equal=(a,b)=>canonicalJson(a??null)===canonicalJson(b??null);
export const assertReviewedCandidateApproval = value => {
  need(value && Object.keys(value).sort().join(',')==='candidateId,envelopeDigest,missionId,oracleDigest,patchDigest,runDigest,sourceRunId', 'Exact reviewed candidate authorization required.');
  for(const key of ['envelopeDigest','oracleDigest','patchDigest','runDigest']) need(/^sha256:[a-f0-9]{64}$/.test(value[key]||''),'Invalid authorization digest: '+key);
  for(const key of ['candidateId','missionId','sourceRunId']) need(typeof value[key]==='string' && /^[a-zA-Z0-9_.:-]{1,160}$/.test(value[key]),'Invalid authorization identity: '+key);
  return value;
};
export const inspectReviewedCandidateEnvelope = (bytes, approval) => {
  assertReviewedCandidateApproval(approval);
  need(bytes.length<=12*1024*1024 && contentDigest(bytes)===approval.envelopeDigest,'Reviewed generation envelope changed.');
  const envelope=JSON.parse(Buffer.from(bytes).toString('utf8'));
  need(envelope.schema==='operator-studio.reviewed-generation/v1'
    && Object.keys(envelope).sort().join(',')==='bundle,eventsJsonl,runJson,schema','Unexpected generation envelope fields.');
  assertPendingCandidateBundle(envelope.bundle);
  const m=envelope.bundle.manifest;
  need(typeof envelope.runJson==='string' && typeof envelope.eventsJsonl==='string','Original provider record/event bytes required.');
  const run=JSON.parse(envelope.runJson),events=envelope.eventsJsonl.trim().split(/\r?\n/).map(line=>JSON.parse(line));
  need(run.runId===m.sourceRunId && run.missionId===m.missionId && run.workspace===m.workspace
    && run.status==='completed' && run.process?.exitCode===0 && run.resourceRelease?.confirmed===true
    && !run.error && !run.primaryFailure && !run.cancelRequested && !!run.threadId
    && Number.isFinite(Date.parse(run.startedAt)) && Date.parse(run.completedAt)>=Date.parse(run.startedAt), 'Successful released source generation is required.');
  need(equal(run.modelRequest,{model:'gpt-6-astra',reasoningEffort:'ultra',serviceTier:'priority'}),'Explicit requested model configuration missing.');
  need(events.some(e=>e.type==='thread.started'&&e.thread_id===run.threadId)
    && events.some(e=>e.type==='turn.completed')
    && !events.some(e=>['turn.failed','response.failed','error'].includes(e.type)), 'Provider event history is incomplete or failed.');
  const agentResult=parseAgentResult(events);
  need(agentResult.candidates.length===1 && agentResult.candidateGeneration?.rawCandidateCount===1,'Exactly one declared model candidate required.');
  need(m.sourceRunId===approval.sourceRunId && m.candidateId===approval.candidateId
    && m.patchDigest===approval.patchDigest && m.baselineDigest===approval.oracleDigest
    && m.diff.changedFiles.length===1 && m.diff.changedFiles[0]==='run.py'
    && m.files.every(f=>['run.py','oracle.py'].includes(f.path)), 'Candidate identity or single-file scope changed.');
  need((m.diff.diff.match(/^diff --git /gm)||[]).length===1
    && m.diff.diff.startsWith('diff --git a/run.py b/run.py\n')
    && /^--- a\/run\.py$/m.test(m.diff.diff) && /^\+\+\+ b\/run\.py$/m.test(m.diff.diff)
    && !/^(?:new file mode|deleted file mode|old mode|new mode|rename |copy |GIT binary patch|Binary files)/m.test(m.diff.diff),
    'Only an ordinary existing run.py text edit may be transferred.');
  const file=envelope.bundle.files.find(f=>f.path==='run.py');
  need(file?.digest===approval.runDigest && file.digest!==approval.oracleDigest, 'A distinct reviewed candidate source is required.');
  const runPy=Buffer.from(file.content,'base64').toString('utf8');
  const oracle=Buffer.from(envelope.bundle.baseline.content,'base64').toString('utf8');
  const oracleFile=envelope.bundle.files.find(f=>f.path==='oracle.py');
  need(!oracleFile || oracleFile.digest===approval.oracleDigest,'Independent oracle file changed.');
  return {envelope,run,agentResult,runPy,oracle,approval:structuredClone(approval)};
};
export const assertReviewedCandidateTarget = (state, reviewed, {now=Date.now()}={}) => {
  const {approval,envelope,oracle}=reviewed,m=envelope.bundle.manifest;
  const mission=state.missions?.find(x=>x.id===state.activeMissionId);
  need(mission?.id===approval.missionId && mission.executionMode!=='generate-only'
    && mission.operatorProfile?.operator==='row_softmax','Reviewed target Mission required.');
  need(!state.patchApplied && !state.candidateEvaluations?.length && !state.agent?.runId
    && !state.iterationStats?.pendingValidation && !state.runHistory?.length,'Target must have no previous candidate/generation.');
  need(state.baseline?.status==='complete' && (state.baseline.oracleRunPy||state.baseline.materializer?.result?.runPy)===oracle,'Completed independent target baseline required.');
  for(const key of ['semanticContract','correctnessContract','benchmarkContract'])
    need(equal(mission.semanticSnapshot?.[key],m.semanticSnapshot[key]),'Source/target semantics differ: '+key);
  need(mission.semanticSnapshot?.status==='frozen' && equal(state.testMatrix?.testSpec,m.testSpec)
    && equal(mission.hardware,m.mission.hardware) && equal(mission.implementation,m.mission.implementation)
    && equal(mission.operatorProfile,m.mission.operatorProfile)
    && equal(mission.objective,m.mission.objective) && equal(mission.metric,m.mission.metric)
    && equal(mission.sourcePolicy,m.mission.sourcePolicy),'Frozen target contracts changed.');
  const sourceBudget=inspectRoundBudget({activeMissionId:m.missionId,iterationStats:{roundBudget:m.roundBudget}},{nowMs:now});
  need(sourceBudget.status==='active' && !sourceBudget.expired,'Source generation round expired; intake cannot renew its clock.');
  const targetBudget=inspectRoundBudget(state,{nowMs:now});
  if(targetBudget.tracked) need(targetBudget.status==='active'&&!targetBudget.expired
    && Date.parse(targetBudget.deadlineAt)<=Date.parse(sourceBudget.deadlineAt),'Target round cannot be renewed or extended.');
  return targetBudget.tracked ? structuredClone(state.iterationStats.roundBudget)
    : {...structuredClone(m.roundBudget),roundId:mission.id+':round:'+m.roundBudget.roundNumber};
};
