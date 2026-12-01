import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, writeFile, unlink } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createWorkspaceManager } from '../client-runtime/workspace-manager.mjs';
import { createRepositoryAdoptionService } from '../client-runtime/application/repository-adoption-service.mjs';
import { createAgentRuntime } from '../client-runtime/agent-runtime.mjs';
import { prepareAgentCandidateMcp, readAgentCandidateSubmission } from '../client-runtime/agent-candidate-mcp.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'adoption-contract-'));
const execFileAsync = promisify(execFile);
// Use the actual frozen start context and stdio adapter, not a fabricated receipt.
// The MCP process exits before the host reads its protected immutable sidecar.
const submitToolContext = async ({ workspace, context, plan }) => {
  assert.ok(context, 'a real Claude start must retain its candidateTools context');
  const prepared = await prepareAgentCandidateMcp({
    directory: path.join(root, 'candidate-tools', context.runId), workspace, context });
  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'workflow-fixture', version: '1' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'check_candidate', arguments: { iterationPlan: plan } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'submit_candidate', arguments: { iterationPlan: plan } } },
  ];
  const execution = execFileAsync(process.execPath,
    [fileURLToPath(new URL('../client-runtime/agent-candidate-mcp.mjs', import.meta.url)), '--stdio',
      prepared.audit.contextPath, prepared.audit.inputDigest], { cwd: workspace, timeout: 30000, maxBuffer: 256 * 1024, windowsHide: true });
  execution.child.stdin.end(requests.map(request => JSON.stringify(request)).join('\n') + '\n');
  const { stdout, stderr } = await execution;
  assert.equal(stderr, ''); assert.equal(execution.child.exitCode, 0);
  const responses = stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(responses.map(response => response.id), [1, 2, 3]);
  for (const response of responses) { assert.equal(response.error, undefined); assert.equal(response.result.isError, undefined); }
  const checked = JSON.parse(responses[1].result.content[0].text);
  assert.equal(checked.passed, true, JSON.stringify(checked));
  const submitted = JSON.parse(responses[2].result.content[0].text);
  assert.equal(submitted.accepted, true); assert.equal(submitted.idempotent, false);
  const returned = await readAgentCandidateSubmission(prepared.audit);
  assert.equal(returned.candidateSubmissionError, undefined);
  const receipt = returned.candidateSubmission;
  assert.deepEqual(submitted.receipt.binding, receipt.binding);
  assert.equal(submitted.receipt.receiptDigest, receipt.receiptDigest);
  assert.equal(submitted.receipt.patchDigest, receipt.patchDigest);
  assert.equal(submitted.receipt.sourceSetDigest, receipt.sourceObservation.sourceSetDigest);
  assert.equal(receipt.binding.runId, context.runId);
  assert.equal(receipt.binding.contextDigest, context.contextDigest);
  assert.equal(receipt.patchDigest, checked.patchDigest);
  return returned;
};

const manager = createWorkspaceManager({gitEnvironmentOptions:{configDir:path.join(root,'trust')}});
const repository = path.join(root,'repository');
await mkdir(repository);
for (const args of [['init'],['config','core.autocrlf','false'],['config','user.name','Adoption test'],['config','user.email','adopt@test.invalid']]) await manager.git(args,repository);
await writeFile(path.join(repository,'run.py'),'def run(inputs):\n    return inputs\n');
await manager.git(['add','.'],repository); await manager.git(['commit','-m','baseline'],repository);
const workspace=path.join(root,'mission','workspace');
await manager.ensure({missionId:'MIS_ADOPT',target:workspace,repository,mode:'snapshot'});
await manager.git(['config','core.autocrlf','false'],workspace);
const mission={id:'MIS_ADOPT',projectId:'PRJ_ADOPT',projectRoot:root,repository,title:'adoption replay',goal:'reduce latency',hardware:['local-gpu'],metric:'latency_p50'};
let automatic=0; const events=[];
const service=createRepositoryAdoptionService({isManagedWorkspaceRuntimeMode:()=>true,adoptPatch:manager.adoptPatch,
  runAutomaticAdoption:()=>automatic++,runKnowledgeMaintenance:()=>{},appendRuntimeEvent:(_s,type,data)=>events.push({type,data})});
const stateFor=candidate=>({activeMissionId:mission.id,missions:[mission],agent:{runtimeKind:'claude-code'},stage:'evidence',
  benchmark:{status:'complete'},decisionReview:{status:'auto_ready',gate:{passed:true}},appliedCandidateId:candidate.id,candidateEvaluations:[candidate]});
const head=async()=> (await manager.git(['rev-parse','HEAD'],repository)).stdout.trim();
const prepare=async(id,code)=>{
 const adoptionBase={...await manager.captureAdoptionBase({workspace,repository}),missionId:mission.id,sourceRunId:`run-${id}`};
 await writeFile(path.join(workspace,'run.py'),code);
 const manifest=await manager.captureDiff(workspace);
 const patch=path.join(root,`${id}.patch`);await writeFile(patch,manifest.diff);
 return {id,sourceRunId:`run-${id}`,patchDigest:manifest.digest,artifacts:{patch},adoptionBase};
};
const first=await prepare('C1','def run(inputs):\n    return inputs + 1\n');
await writeFile(path.join(workspace,'helper.py'),'# inherited addition\n');
const firstManifest=await manager.captureDiff(workspace);first.patchDigest=firstManifest.digest;await writeFile(first.artifacts.patch,firstManifest.diff);
await service.adopt({state:stateFor(first)});
assert.equal(automatic,1);
const firstHead=await head();
// C1 above is a manually prepared adoption fixture, not an Agent generation or
// a measured iteration. This is its first real host generation (initial mode):
// building the new offset and removing an inherited comment helper are combined
// construction changes, with no claim of an isolated causal experiment.
// The real managed Agent start freezes the adopted HEAD and the stable Workspace
// digest in the actual provider prompt. Provider is a CPU-only injected fixture.
let activeRun;
const nextCode='def run(inputs):\n    return inputs + 2\n';
const state={...stateFor(first),stage:'diagnosis',agent:{status:'idle'},candidateEvaluations:[],runHistory:[],
 runtimeEvents:[],tokenUsage:{runs:{}},iterationStats:{round:0,loopStatus:'running'}};
const runtime=createAgentRuntime({mode:'claude-code',bridgeDir:path.join(root,'bridge'),claudeClient:{
 describe:async()=>({installed:true,loggedIn:true}),
 start:async input=>{
  assert.ok(input.goal.includes(firstHead));assert.ok(input.goal.includes(first.patchDigest));
  assert.match(input.goal,/Frozen generation base/);assert.match(input.goal,/complete final Workspace Diff relative to Git HEAD/);
  await unlink(path.join(workspace,'helper.py'));
  await writeFile(path.join(workspace,'run.py'),nextCode);
  assert.equal(input.candidateTools.runId,input.runId);
  assert.equal(input.candidateTools.missionId,mission.id);
  assert.deepEqual(input.candidateTools.planningContext.priorAttempts,[],'this fixture has no bound measured current-Mission attempt history');
  const plan={schemaVersion:'operator-studio.iteration-plan/v1',
   hypothesis:'Initial construction changes the scalar offset and restores the inherited helper to its HEAD absence; no isolated causal effect is claimed.',
   changeScope:[{file:'run.py',change:'Change the returned offset from one to two.'}],evidenceRefs:[],
   assumptions:['CPU fixture only; no operator correctness or performance is measured.'],
   expectedEffect:{metric:'latency_p50',direction:'decrease',reason:'Unmeasured proposal used only to exercise source-bound handoff.'},
   falsification:'Reject performance claims until the unchanged product tests measure them.',priorAttempts:[]};
  const handoff=await submitToolContext({workspace,context:input.candidateTools,plan});
  activeRun={runId:input.runId,missionId:mission.id,workspace,status:'completed',startedAt:new Date().toISOString(),completedAt:new Date().toISOString(),resourceRelease:{confirmed:true},...handoff};
  return activeRun;
 },readRun:async()=>activeRun,
 readEvents:async()=>[{type:'assistant.message',text:JSON.stringify({summary:'second candidate',candidates:[{id:'C2',title:'next',files:'run.py'}],recommendedCandidate:'C2'})},{type:'turn.completed'}],
 eventText:e=>e.text||'',
}});
await runtime.startRun({state,mission,goal:mission.goal,workspace});
const projected=(await runtime.projectState(state)).state;
assert.equal(projected.agent.candidateValidation.passed,true);
const second=projected.candidateEvaluations[0];
assert.ok(projected.agent.operatorTools,'the current managed start retains its required tool authority');
assert.equal(projected.agent.candidateSubmission.receiptDigest,activeRun.candidateSubmission.receiptDigest);
assert.equal(second.patchDigest,activeRun.candidateSubmission.patchDigest);
assert.equal(second.sourceObservation.sourceSetDigest,activeRun.candidateSubmission.sourceObservation.sourceSetDigest);
assert.equal(second.adoptionBase.repositoryHead,firstHead);
assert.equal(second.adoptionBase.sourceRunId,second.sourceRunId);
const patch=path.join(root,'second.patch');await writeFile(patch,(await manager.captureDiff(workspace)).diff);
second.artifacts={...second.artifacts,patch};
const secondState=stateFor(second);await service.adopt({state:secondState});
assert.equal(secondState.workflowRecovery.repositoryAdoption.status,'completed');
assert.equal(await readFile(path.join(repository,'run.py'),'utf8'),nextCode);
assert.equal(automatic,2);
await assert.rejects(readFile(path.join(repository,'helper.py')), {code:'ENOENT'});
const secondHead=await head();
const again=await manager.adoptPatch({repository,candidateId:second.id,patchPath:patch,adoptionBase:second.adoptionBase,expectedPatchDigest:second.patchDigest});
assert.equal(again.alreadyApplied,true);assert.equal(await head(),secondHead);
// Missing historical metadata never receives inferred generation authority.
const missing=structuredClone(second);delete missing.adoptionBase;
const missingState=stateFor(missing);await service.adopt({state:missingState});
assert.equal(missingState.workflowRecovery.repositoryAdoption.code,'ITERATION_REPOSITORY_BASE_REQUIRED');
assert.equal(automatic,2);
// A matching generation base does not authorize changed patch/source/HEAD bytes.
const third=await prepare('C3','def run(inputs):\n    return inputs + 3\n');
const original=await readFile(third.artifacts.patch);
await writeFile(third.artifacts.patch,Buffer.concat([original,Buffer.from('\n# tampered\n')]));
const badPatch=stateFor(third);await service.adopt({state:badPatch});
assert.equal(badPatch.workflowRecovery.repositoryAdoption.code,'ITERATION_REPOSITORY_CANDIDATE_CHANGED');
await writeFile(third.artifacts.patch,original);
await writeFile(path.join(workspace,'run.py'),'def run(inputs):\n    return inputs + 4\n');
const badSource=stateFor(third);await service.adopt({state:badSource});
assert.equal(badSource.workflowRecovery.repositoryAdoption.code,'ITERATION_REPOSITORY_CANDIDATE_CHANGED');
await writeFile(path.join(workspace,'run.py'),'def run(inputs):\n    return inputs + 3\n');
await writeFile(path.join(repository,'user-note.txt'),'retain user work\n');
const dirty=stateFor(third);await service.adopt({state:dirty});
assert.equal(dirty.workflowRecovery.repositoryAdoption.code,'ITERATION_REPOSITORY_DIRTY');
assert.equal(await readFile(path.join(repository,'user-note.txt'),'utf8'),'retain user work\n');
await unlink(path.join(repository,'user-note.txt')); // exact test-owned file only
await manager.git(['commit','--allow-empty','-m','external commit'],repository);
const changedHead=await head();const stale=stateFor(third);await service.adopt({state:stale});
assert.equal(stale.workflowRecovery.repositoryAdoption.code,'ITERATION_REPOSITORY_BASELINE_DIVERGED');
assert.equal(await head(),changedHead);assert.equal(automatic,2);
assert.equal(await readFile(path.join(repository,'run.py'),'utf8'),nextCode);
console.log('[repository-adoption] real initial managed start/projection -> passed-Gate service -> exact Git tree: two adoptions and idempotent replay passed; missing base, patch/source drift, dirty files and stale HEAD blocked. CPU fixtures only.');
