// Real production HTTP save/read-back, CPU-only. No mocks, provider prompt,
// auth configuration read, Doctor/GPU probe, workflow advancement or queue task.
import assert from 'node:assert/strict';
import {isDeepStrictEqual} from 'node:util';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {readFile,writeFile} from 'node:fs/promises';
import {spawn} from 'node:child_process';
import net from 'node:net';
import {setTimeout as delay} from 'node:timers/promises';
import {createHash} from 'node:crypto';
import {inspectIndependentExperiment} from '../../client-runtime/experiment-storage.mjs';
import {captureSource} from './batch-plan.mjs';
import {normalizeMissionTestMatrix} from '../../client-runtime/test-spec.mjs';
import {assertApprovedAttentionMatrix,admitApprovedAttention} from './run-approved-attention.mjs';

const root=fileURLToPath(new URL('../../',import.meta.url)),file=path.resolve(process.argv[2]);
const prepared=JSON.parse(await readFile(file,'utf8'));assert.equal(prepared.schemaVersion,'acagemm.stable-attention/v1');
assert.equal((await captureSource()).digest,prepared.systemSource.digest);
const experiment=await inspectIndependentExperiment(prepared);
const prior=path.join(root,'docs/development/evidence/acagemm-assessment-20261009/stable-attention-OP20-2026-10-09T15-46-13-785Z');
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const priorFiles=['preparation.json','result.json','final-state.json','formal-queue.json','execution/result-1791561020955-2bc9ded7-27f7-4d6a-9154-869fe6b4097e.json'];
const priorDigests=await Promise.all(priorFiles.map(async name=>({file:path.join(prior,name),sha256:hash(await readFile(path.join(prior,name)))})));
const listener=net.createServer();await new Promise(resolve=>listener.listen(0,'127.0.0.1',resolve));const port=listener.address().port;await new Promise(resolve=>listener.close(resolve));
Object.assign(process.env,experiment.environment,{LOCAL_C500_TESTER_HOME:experiment.rootDir,LOCAL_C500_API_PORT:String(port),LOCAL_C500_API_URL:'http://127.0.0.1:'+port,API_PORT:String(port),SERVE_WEB:'false',
  OPERATOR_PROCESS_BOUNDARY:'shared-host',OPERATOR_RUNTIME_MODE:'claude-code',OPERATOR_TEST_BACKEND:'local-shared-gpu',OPERATOR_AUTO_TICK:'0',OPERATOR_RUNTIME_OWNER_PID:String(process.pid),
  OPERATOR_LOCAL_C500_MOCK:'0',OPERATOR_LOCAL_C500_SIMULATION:'0',OPERATOR_SIMULATION:'0',OPERATOR_REQUIRE_INDEPENDENT_SUPERVISOR:'1',
  OPERATOR_GPU_PYTHON:path.join(root,'.gpu-venv/Scripts/python.exe'),OPERATOR_GPU_NVIDIA_SMI:'C:/Windows/System32/nvidia-smi.exe',CLAUDE_COMMAND:'F:/Node/node_modules/@anthropic-ai/claude-code/bin/claude.exe'});
delete process.env.OPERATOR_RETIREMENT_ONLY_CONFIG;
let logs='',spawnError=null;
const child=spawn(process.execPath,[path.join(root,'client-runtime/local-server.mjs')],{cwd:root,env:process.env,windowsHide:true,stdio:['ignore','pipe','pipe']});
child.stdout.on('data',value=>{logs+=value.toString('utf8');});child.stderr.on('data',value=>{logs+=value.toString('utf8');});child.on('error',error=>{spawnError=error;});
const report={schemaVersion:'acagemm.real-attention-admission-check/v1',startedAt:new Date().toISOString(),preparationFile:file,experimentId:prepared.experimentId,
  backend:'local-shared-gpu',mode:'CPU-save-read-back-only',mockedHttp:false,providerPrompts:0,gpuProbes:0,formalGpuTasks:0};
try{
  let health;const until=Date.now()+30000;
  while(Date.now()<until){if(spawnError)throw spawnError;if(child.exitCode!==null||child.signalCode!==null)throw new Error('Own CPU API exited: '+logs.slice(-2000));
    try{const response=await fetch('http://127.0.0.1:'+port+'/api/health',{signal:AbortSignal.timeout(3000)});if(response.ok){health=await response.json();break;}}catch{}await delay(150);}
  assert.ok(health,'Own production API did not become ready.');assert.equal(health.__bridge.pid,child.pid);assert.equal(health.__bridge.ownerPid,process.pid);
  assert.equal(health.__bridge.runtimeDir,experiment.runtimeDir);assert.equal(health.__bridge.dataDir,experiment.dataDir);assert.equal(health.testBackend.kind,'local-shared-gpu');
  const client=await import('../../tools/local-c500-tester/production-api.mjs');
  const admitted=await admitApprovedAttention({client,experiment,prepared});
  const actual=admitted.mission.testMatrix,raw=prepared.rawMatrix||experiment.manifest.configuration.specification.testMatrix;
  let legacyError=null;try{assert.deepEqual(actual,raw);}catch(error){legacyError=error.code;}
  assert.equal(legacyError,'ERR_ASSERTION','The original raw-vs-canonical failure was not reproduced.');
  assertApprovedAttentionMatrix(actual,raw);assert.deepEqual(normalizeMissionTestMatrix(actual),normalizeMissionTestMatrix(raw));
  const mutations=[['unknown nested field',matrix=>{matrix.testSpec.correctness.unrecognizedAdmissionField=true;}],
    ['weakened tolerance',matrix=>{matrix.testSpec.correctness.atol*=10;}],['different dtype',matrix=>{matrix.testSpec.correctness.tensors.inputs[0].dtype='float16';}],
    ['fewer cases',matrix=>{matrix.correctnessCases=23;matrix.testSpec.correctness.requestedCases=23;}],['missing protected profile',matrix=>{matrix.testSpec.benchmark.requiredProfiles.pop();}],
    ['different protected shape',matrix=>{matrix.testSpec.benchmark.shapes[0].inputShapes.q[2]++;}],['changed benchmark repeats',matrix=>{matrix.repeats=100;matrix.testSpec.benchmark.repeats=100;}]];
  const rejected=[];for(const [label,change] of mutations){const matrix=structuredClone(actual);change(matrix);assert.throws(()=>assertApprovedAttentionMatrix(matrix,raw));rejected.push(label);}
  const frozenInputs=await Promise.all(experiment.manifest.sources.map(async source=>({path:source.path,sha256:source.sha256,unchanged:hash(await readFile(path.join(experiment.inputDir,source.path)))===source.sha256})));
  assert.ok(frozenInputs.every(item=>item.unchanged));assert.equal(admitted.evaluation.report.reliability.generationRuns,0);assert.equal(admitted.evaluation.report.reliability.tests.total,0);
  const priorAfter=await Promise.all(priorDigests.map(async item=>({...item,unchanged:hash(await readFile(item.file))===item.sha256})));assert.ok(priorAfter.every(item=>item.unchanged));
  Object.assign(report,{passed:true,missionId:admitted.missionId,legacyComparison:{error:legacyError},correctedComparison:{canonicalEqual:true,actualExactlyCanonical:isDeepStrictEqual(actual,normalizeMissionTestMatrix(actual))},
    rejectedDrift:rejected,frozenInputs,priorFailedEvidence:priorAfter,readBackVerified:true,sourcePolicyVerified:true,baselineBytesVerified:true,
    reliability:admitted.evaluation.report.reliability,missionPaused:admitted.mission.missionPaused,budgetMs:admitted.mission.missionBudgetMs,
    steps:['real project creation','original declared source seeding','independent baseline import/hash binding','same live entry Mission creation/save','production snapshot read-back','canonical matrix/declared source policy/experiment identity/budget comparison','real canonical evaluation export'],
    sourceUnchanged:(await captureSource()).digest===prepared.systemSource.digest});
}catch(error){Object.assign(report,{passed:false,error:{code:error.code||null,message:error.message}});process.exitCode=1;}
finally{
  if(child.exitCode===null&&child.signalCode===null){child.kill('SIGTERM');const until=Date.now()+5000;while(child.exitCode===null&&child.signalCode===null&&Date.now()<until)await delay(100);}
  report.ownApiStopped=child.exitCode!==null||child.signalCode!==null;report.completedAt=new Date().toISOString();
  await writeFile(path.join(prepared.rootDir,'cpu-admission-api.log'),logs,{flag:'wx'});
  const reportFile=path.join(prepared.rootDir,'cpu-admission-check.json');await writeFile(reportFile,JSON.stringify(report,null,2)+'\n',{flag:'wx'});
  console.log(JSON.stringify({passed:report.passed,missionId:report.missionId,legacyComparison:report.legacyComparison,correctedComparison:report.correctedComparison,providerPrompts:0,gpuProbes:0,formalGpuTasks:0,ownApiStopped:report.ownApiStopped,report:reportFile,error:report.error||null}));
}
