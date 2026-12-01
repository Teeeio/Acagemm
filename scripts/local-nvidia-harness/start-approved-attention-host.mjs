// Manual ordinary-terminal bootstrap for an approved independent experiment.
// The existing TUI owns the Runtime; only its ordinary API accepts later work.
import path from 'node:path';
import net from 'node:net';
import {mkdir,readFile,access} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {captureSource} from './batch-plan.mjs';
import {inspectIndependentExperiment} from '../../client-runtime/experiment-storage.mjs';
import {startStableRuntimeHost} from '../../tools/local-c500-tester/stable-runtime-host.mjs';
import {approvedAttentionEnvironment,readApprovedProvider,verifyHostPreflight,assertApprovedAttentionBootstrap,saveApprovedAttentionPreparedMission} from './run-approved-attention.mjs';

export async function startApprovedAttentionHost(file) {
  const prepared=JSON.parse(await readFile(path.resolve(file),'utf8'));
  const repository=fileURLToPath(new URL('../../',import.meta.url));
  const evidence=path.join(repository,'docs/development/evidence/acagemm-assessment-20261009');
  if(prepared.schemaVersion!=='acagemm.stable-attention/v1'||path.dirname(prepared.rootDir)!==evidence
    ||(await captureSource()).digest!==prepared.systemSource.digest)throw new Error('Reviewed preparation/source identity changed.');
  try {await access(path.join(prepared.rootDir,'run-started.json'));throw new Error('This approved attempt already started; inspect it instead of starting a host.');}
  catch(error){if(error.code!=='ENOENT')throw error;}
  const experiment=await inspectIndependentExperiment(prepared);
  assertApprovedAttentionBootstrap(prepared,experiment);
  await verifyHostPreflight(prepared.hostPreflight.file); // Historical input validation, not current admission.
  for(const name of ['OPERATOR_HARDWARE_DISABLED','OPERATOR_LOCAL_CPU','OPERATOR_APPCONTAINER_PLAN_FILE','NODE_OPTIONS']) {
    if(process.env[name])throw new Error(`${name} conflicts with this reviewed ordinary-host path.`);
  }
  const listener=net.createServer();await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve));
  const port=listener.address().port;await new Promise(resolve=>listener.close(resolve));
  Object.assign(process.env,approvedAttentionEnvironment(prepared,experiment,port));
  await mkdir(process.env.TEMP,{recursive:true});delete process.env.OPERATOR_RETIREMENT_ONLY_CONFIG;
  return startStableRuntimeHost({recordFile:path.join(prepared.rootDir,'manual-host-ready.json'),
    preparationIdentity:{experimentId:prepared.experimentId,manifestDigest:prepared.manifestDigest,systemSourceDigest:prepared.systemSource.digest},
    beforeRuntime:()=>readApprovedProvider(prepared),
    showTui:async({signal})=>{
      const client=await import('../../tools/local-c500-tester/production-api.mjs');
      const admitted=await saveApprovedAttentionPreparedMission({client,experiment,prepared});
      console.log(JSON.stringify({phase:'prepared_Mission_saved_paused',missionId:admitted.missionId,
        recordFile:path.join(prepared.rootDir,'manual-prepared-mission.json'),modelStarts:0,gpuTasks:0,
        instruction:'Keep this original owner terminal open. Agents can inspect and run this saved Mission through its existing Production API; no manual import is needed.'}));
      const {main}=await import('../../tools/local-c500-tester/tui.mjs');return main({args:[],signal});
    }});
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)) {
  if(process.argv.length!==3)throw new Error('Usage: start-approved-attention-host.mjs <reviewed-preparation.json>');
  await startApprovedAttentionHost(process.argv[2]);
}
