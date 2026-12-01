// Offline packaging only. Inputs must be original Product API/store + Codex records.
import {readFile,writeFile,mkdir} from 'node:fs/promises';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {contentDigest} from '../../client-runtime/execution-package-contract.mjs';
import {inspectReviewedCandidateEnvelope} from '../../client-runtime/reviewed-candidate-contract.mjs';
export async function exportReviewedCandidate({pendingExportFile,runFile,eventsFile,outputDirectory,missionId}){
  const exported=JSON.parse(await readFile(pendingExportFile,'utf8'));
  const bundle=exported.bundle;
  const envelope={schema:'operator-studio.reviewed-generation/v1',bundle,
    runJson:await readFile(runFile,'utf8'),eventsJsonl:await readFile(eventsFile,'utf8')};
  const bytes=Buffer.from(JSON.stringify(envelope)+'\n');
  const approval={missionId,candidateId:bundle.manifest.candidateId,sourceRunId:bundle.manifest.sourceRunId,
    envelopeDigest:contentDigest(bytes),patchDigest:bundle.manifest.patchDigest,
    runDigest:bundle.files.find(f=>f.path==='run.py')?.digest,oracleDigest:bundle.manifest.baselineDigest};
  inspectReviewedCandidateEnvelope(bytes,approval);
  await mkdir(outputDirectory,{recursive:false});
  await writeFile(path.join(outputDirectory,'reviewed-candidate.json'),bytes,{flag:'wx',mode:0o600});
  await writeFile(path.join(outputDirectory,'reviewed-candidate-approval.json'),JSON.stringify(approval,null,2)+'\n',{flag:'wx',mode:0o600});
  return {approval,bytes:bytes.length,sourceDeadline:bundle.manifest.roundBudget.deadlineAt,
    requestedModel:JSON.parse(envelope.runJson).modelRequest,actualRoutingVerified:false,executionAuthorized:false};
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url)){
  const [pendingExportFile,runFile,eventsFile,outputDirectory,missionId,...extra]=process.argv.slice(2);
  if(!missionId||extra.length)throw new Error('Usage: export-reviewed-candidate.mjs PENDING_EXPORT RUN_JSON EVENTS_JSONL NEW_OUTPUT_DIR TARGET_MISSION_ID');
  console.log(JSON.stringify(await exportReviewedCandidate({pendingExportFile,runFile,eventsFile,outputDirectory,missionId}),null,2));
}
