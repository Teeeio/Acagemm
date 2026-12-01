// Exactly one reviewed candidate via the existing Production API/queue.
import {readFile,writeFile} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {setTimeout as wait} from 'node:timers/promises';
import {attachInContainerRuntime} from './in-container-baseline.mjs';
import {validateInContainerConfig} from '../../client-runtime/ascend910b-remote/in-container-runtime.mjs';
import {assertResourcesReleased} from '../../client-runtime/cancellation-contract.mjs';
const source=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'),root=path.dirname(source);
const need=(ok,msg)=>{if(!ok)throw new Error(msg);};
const record=(name,value)=>writeFile(path.join(root,'control',name),JSON.stringify(value,null,2)+'\n',{flag:'wx',mode:0o600});
export async function candidate(){
  const bytes=await readFile(path.join(root,'control/in-container.json'));
  const config=validateInContainerConfig(JSON.parse(bytes));
  need(config.projectRoot===root&&config.reviewedCandidate,'Reviewed deployment required.');
  const a=config.reviewedCandidate,{api}=await attachInContainerRuntime(config,bytes);
  let state=(await api.get('/api/state')).state;
  need(state.activeMissionId===a.missionId&&state.missionPaused===true&&state.baseline?.status==='complete','Matching paused Mission and completed real baseline required.');
  assertResourcesReleased(state);
  await record('candidate-command-intent.json',{approval:a,startedAt:new Date().toISOString()});
  await api.patch('/api/state',{missionPaused:false});
  try{
    await record('candidate-import.json',await api.post('/api/missions/'+encodeURIComponent(a.missionId)+'/reviewed-candidate',{envelopeDigest:a.envelopeDigest}));
    await record('candidate-apply.json',await api.post('/api/actions/apply-patch',{candidate:a.candidateId}));
    await record('candidate-submission.json',await api.post('/api/actions/start-benchmark',{purpose:'candidate',candidate:a.candidateId,candidateDigest:a.patchDigest}));
  }finally{await api.patch('/api/state',{missionPaused:true});}
  state=(await api.get('/api/state')).state;
  const taskId=state.benchmark?.testTaskId,runId=state.benchmark?.runId,deadline=Date.parse(state.iterationStats?.roundBudget?.deadlineAt);
  need(taskId&&runId&&Number.isFinite(deadline),'Committed original task and round deadline required.');
  while(state.benchmark?.status==='running'){
    need(Date.now()<deadline&&state.activeMissionId===a.missionId&&state.missionPaused===true&&state.benchmark.testTaskId===taskId,'Original task identity/deadline changed; preserve it and use existing cancellation.');
    state=(await api.post('/api/runtime/advance',{})).state;
    if(state.benchmark?.status==='running')await wait(750);
  }
  await record('candidate-terminal-state.json',{missionId:a.missionId,taskId,runId,state});
  await record('candidate-operator-tests.json',await api.get('/api/operator-tests'));
  assertResourcesReleased(state);
  const settled=await api.post('/api/missions/'+encodeURIComponent(a.missionId)+'/reviewed-candidate/settle',
    {envelopeDigest:a.envelopeDigest,taskId,runId});
  await record('candidate-feedback.json',settled);
  state=settled.state;
  need(state.missionPaused===true&&state.iterationStats?.reviewedFeedback?.taskId===taskId,'Bound paused feedback missing.');
  console.log(JSON.stringify({missionId:a.missionId,taskId,runId,status:state.benchmark.status,feedback:settled.feedback,
    sourceRunId:a.sourceRunId,candidate:state.candidateEvaluations.find(c=>c.id===a.candidateId),
    publishable:false,note:'Inspect original execution and boundary release receipts; no next generation is started.'}));
  if(settled.feedback?.roundClosed!==true){
    const original=state.benchmark.lastServiceError;
    throw Object.assign(new Error(original?.message||'Candidate result retained, but the original round did not close.'),
      {code:original?.code||'REVIEWED_ROUND_NOT_CLOSED',details:{feedback:settled.feedback,originalError:original||null}});
  }
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  if(process.argv.length!==2)throw new Error('No alternate candidate/source arguments accepted.');
  candidate().catch(e=>{console.error(JSON.stringify({code:e.code||'REVIEWED_CANDIDATE_API_FAILED',message:e.message,details:e.details||null}));process.exitCode=1;});
}
