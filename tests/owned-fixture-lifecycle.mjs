import assert from 'node:assert/strict';
import {pathToFileURL,fileURLToPath} from 'node:url';
import path from 'node:path';
import os from 'node:os';
import {createSemanticSnapshot,semanticSourceDigest} from '../client-runtime/semantic-snapshot.mjs';
import {normalizeMissionTestMatrix} from '../client-runtime/test-spec.mjs';
import {assertPOSIXFixtureRelease} from './reference-runtime-cpu-posix.mjs';
export {normalizeMissionTestMatrix} from '../client-runtime/test-spec.mjs';

export function cpuReferenceEnvironment(environment){
  const loader=pathToFileURL(fileURLToPath(new URL('./reference-runtime-cpu-loader.mjs',import.meta.url))).href;
  return {...environment,OPERATOR_HARDWARE_DISABLED:'1',OPERATOR_RUNTIME_MODE:'reference-fixture',
    NODE_OPTIONS:[environment.NODE_OPTIONS||'',`--import=${loader}`].filter(Boolean).join(' ')};
}

export async function awaitCPUReferenceRelease(request,initialState,{timeoutMs=10_000}={}){
  const runId=initialState.agent.runId,missionId=initialState.activeMissionId;
  assert.equal(initialState.agent.resourceRelease?.confirmed,false,'display readiness alone must not prove CPU Job release');
  let state=initialState;const deadline=Date.now()+timeoutMs;
  while(state.agent.resourceRelease?.confirmed!==true){
    assert.equal(state.agent.runId,runId);assert.equal(state.activeMissionId,missionId);
    assert.ok(Date.now()<deadline,'owned CPU Job release did not converge before its deadline');
    state=(await request('/api/runtime/advance',{method:'POST'})).state;
  }
  const release=state.agent.resourceRelease;
  assert.equal(release.runId,runId);assert.equal(release.missionId,missionId);
  assert.equal(release.cpuFixture,true);
  if(process.platform==='win32'){
    assert.equal(release.source,'windows-job-object');
    assert.equal(release.proof.receipt.releaseProof.activeProcessCount,0);
    assert.equal(release.proof.receipt.pid,release.proof.ready.pid);
    assert.equal(release.proof.receipt.processCreatedAt,release.proof.ready.processCreatedAt);
  }else{
    assert.equal(release.source,'posix-process-group');
    assertPOSIXFixtureRelease(release.proof.ready,release.proof.receipt);
  }
  console.log('__CPU_REFERENCE_RELEASE__'+JSON.stringify({runId,missionId,release,actualModelCalls:0,gpuTasks:0}));
  return state;
}

export async function freezeFixtureSemantics(request,missionId){
  const state=(await request('/api/state')).state;
  assert.equal(state.activeMissionId,missionId);
  assert.equal(state.baseline.status,'complete');
  const mission={...state.missions.find(item=>item.id===missionId),
    baseline:state.baseline,testMatrix:normalizeMissionTestMatrix(state.testMatrix)};
  const snapshot=createSemanticSnapshot({mission});
  const frozen=await request(`/api/missions/${encodeURIComponent(missionId)}/semantic/freeze`,{
    method:'POST',body:JSON.stringify({snapshot}),
  });
  assert.equal(frozen.snapshot.status,'frozen');
  assert.deepEqual(frozen.snapshot.testSpec,mission.testMatrix.testSpec);
  assert.equal(frozen.snapshot.correctnessContract.oracleDigest,semanticSourceDigest(state.baseline.oracleRunPy));
  assert.equal(frozen.snapshot.benchmarkContract.baselineDigest,semanticSourceDigest(state.baseline.oracleRunPy));
  return frozen;
}

export function appendFixtureInputCases(runPy,matrix){
  assert.ok(!/def get_(test_cases|benchmark_inputs)\(/.test(runPy));
  const specification=matrix.testSpec;
  return runPy+[
    'def get_test_cases():',
    '    categories = '+JSON.stringify(specification.correctness.requiredCategories),
    '    return [{"name": "fixture-case-%02d" % i, "category": categories[i % len(categories)], "inputs": get_inputs()} for i in range('+specification.correctness.requestedCases+')]',
    '',
    'def get_benchmark_inputs():',
    '    return [{"name": profile, "inputs": get_inputs()} for profile in '+JSON.stringify(specification.benchmark.requiredProfiles)+']',
    '',
  ].join('\n');
}

const ownedChildren=new WeakMap();
export function trackOwnedFixtureChild(child){
  assert.ok(!ownedChildren.has(child),'register each owned child immediately after spawn');
  const record={closed:false,promise:null};
  record.promise=new Promise(resolve=>child.once('close',(code,signal)=>{
    record.closed=true;resolve({code,signal});
  }));
  ownedChildren.set(child,record);
  return child;
}

export async function stopOwnedFixtureChild(child,{timeoutMs=3_000}={}){
  const record=ownedChildren.get(child);
  assert.ok(record,'owned child must be registered before it can exit');
  if(record.closed)return record.promise;
  let timer;
  const deadline=new Promise((resolve,reject)=>{
    timer=setTimeout(()=>reject(Error(`Owned fixture PID ${child.pid} did not close; preserve its temporary directory.`)),timeoutMs);
  });
  if(child.exitCode===null&&child.signalCode===null)child.kill('SIGTERM');
  try{return await Promise.race([record.promise,deadline]);}finally{clearTimeout(timer);}
}

export function assertOwnedTemporaryRoot(root){
  const absolute=path.resolve(root),temporary=path.resolve(os.tmpdir());
  const relative=path.relative(temporary,absolute);
  assert.ok(relative&&relative!=='..'&&!relative.startsWith('..'+path.sep)&&!path.isAbsolute(relative),'cleanup must remain inside the owned temporary root');
}
