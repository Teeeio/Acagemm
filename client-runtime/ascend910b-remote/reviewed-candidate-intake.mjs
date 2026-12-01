import {readFile,writeFile,lstat,realpath} from 'node:fs/promises';
import path from 'node:path';
import {contentDigest} from '../execution-package-contract.mjs';
import {inspectReviewedCandidateEnvelope,reviewedCandidateError} from '../reviewed-candidate-contract.mjs';
import {inspectCandidateDiff,finalizeCandidateAdmission,candidateWorkspaceRequirements} from '../candidate-generation/index.mjs';
const need=(ok,msg)=>{if(!ok)throw reviewedCandidateError(msg);};
// This adapter is constructed only from the pinned in-container configuration.
// An HTTP request can name the digest, never supply code, a path or authorization.
export const createReviewedCandidateIntake = ({approval,control,assertDeployment,workspaceManager,ensureMissionWorkspace,createWorkspaceCheckpoint}) => {
  const file=path.join(control,'reviewed-candidate.json');
  const read=async()=>{
    await assertDeployment();
    const meta=await lstat(file);
    need(meta.isFile()&&!meta.isSymbolicLink()&&meta.nlink===1&&meta.size<=12*1024*1024
      && await realpath(file)===file,'Unsafe reviewed generation file.');
    if(process.platform==='linux')need(meta.uid===0&&!(meta.mode&0o022),'Unsafe generation file ownership.');
    return inspectReviewedCandidateEnvelope(await readFile(file),approval);
  };
  const inspect=async(state,reviewed)=>{
    const workspace=await ensureMissionWorkspace(state.activeMissionId);
    const diff=await workspaceManager.captureDiff(workspace,{readOnly:true});
    const actual=await readFile(path.join(workspace,'run.py'));
    need(diff.digest===approval.patchDigest && contentDigest(actual)===approval.runDigest,'Applied Workspace does not match reviewed candidate.');
    const mission=state.missions.find(x=>x.id===state.activeMissionId);
    const requirements=candidateWorkspaceRequirements(mission);
    const workspaceFiles=[];
    for(const name of requirements.requiredWorkspaceFiles){
      const absolute=path.join(workspace,name),meta=await lstat(absolute);
      need(meta.isFile()&&!meta.isSymbolicLink()&&meta.nlink===1&&await realpath(absolute)===absolute,'Candidate required file is unsafe.');workspaceFiles.push(name);
    }
    need(contentDigest(await readFile(path.join(workspace,'oracle.py')))===approval.oracleDigest,'Applied Workspace oracle changed.');
    const provider={slug:'codex',name:'Codex'};
    const admission=finalizeCandidateAdmission({admission:inspectCandidateDiff({agentResult:reviewed.agentResult,
      manifest:diff,provider,runId:reviewed.run.runId}),mission,workspaceFiles,entryContent:actual.toString('utf8'),
      runHistory:state.runHistory||[],round:state.iterationStats?.round||0,provider});
    need(admission.candidateValidation?.passed===true && admission.verifiedCandidates.length===1
      && admission.verifiedCandidates[0].id===approval.candidateId,'Existing candidate admission rejected the transferred diff.');
    const candidate={...admission.verifiedCandidates[0],generationOrigin:{missionId:reviewed.run.missionId,
      sourceRunId:reviewed.run.runId,envelopeDigest:approval.envelopeDigest,
      manifestDigest:reviewed.envelope.bundle.manifestDigest,roundId:reviewed.envelope.bundle.manifest.roundId}};
    return {candidate,candidateValidation:admission.candidateValidation,diff};
  };
  return Object.freeze({approval:structuredClone(approval),read,
    async prepare(state,reviewed){
      const workspace=await ensureMissionWorkspace(state.activeMissionId);
      for(const name of ['run.py','oracle.py']){
        const file=path.join(workspace,name),meta=await lstat(file);
        need(meta.isFile()&&!meta.isSymbolicLink()&&meta.nlink===1&&await realpath(file)===file,'Unsafe initial Workspace source.');
      }
      need(contentDigest(await readFile(path.join(workspace,'oracle.py')))===approval.oracleDigest,'Initial Workspace oracle changed.');
      const before=await workspaceManager.captureDiff(workspace,{readOnly:true});
      need(!before.dirty&&!before.untrackedFiles?.length,'Candidate intake refuses pre-existing Workspace changes.');
      const checkpoint=await createWorkspaceCheckpoint(state.activeMissionId,'candidate',approval.candidateId);
      await workspaceManager.applyWorkspacePatch({repository:workspace,patch:reviewed.envelope.bundle.manifest.diff.diff});
      // Git may apply host line-ending filters. Preserve the reviewed source bytes,
      // then require BOTH its SHA and the authoritative Git diff to match.
      await writeFile(path.join(workspace,'run.py'),Buffer.from(reviewed.envelope.bundle.files.find(f=>f.path==='run.py').content,'base64'));
      return {...await inspect(state,reviewed),checkpoint};
    },
    async verify(state,payload){
      const reviewed=await read(),observed=await inspect(state,reviewed);
      need(observed.diff.digest===payload.diff.digest,'Prepared candidate drifted before commit.');
    },
  });
};
