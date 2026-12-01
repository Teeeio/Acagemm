import {access} from 'node:fs/promises';
const identity=JSON.parse(process.argv[2]);
if(process.env.OPERATOR_HARDWARE_DISABLED!=='1'||identity.kind!=='cpu-reference-fixture')throw Error('Invalid CPU fixture identity.');
process.stdout.write(JSON.stringify({kind:identity.kind,runId:identity.runId,missionId:identity.missionId,candidate:'candidate-02',modelCalls:0,gpuTasks:0})+'\n');
// A condition-controlled owned child keeps the Job active after the displayed
// plan becomes ready. Completion requires the owner's explicit release marker.
const deadline=Date.now()+30_000;
for(;;){
  try{await access(identity.releaseMarker);break;}catch(error){if(error.code!=='ENOENT')throw error;}
  if(Date.now()>=deadline)throw Error('CPU fixture owner did not release the plan worker.');
  await new Promise(resolve=>setTimeout(resolve,10));
}
