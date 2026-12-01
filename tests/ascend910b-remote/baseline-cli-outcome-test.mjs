import test from 'node:test';
import assert from 'node:assert/strict';
import {applyOperatorTestSnapshot} from '../../client-runtime/operator-test-evidence.mjs';
const identity={missionId:'MIS_BASELINE',taskId:'queue_fixture',runId:'baseline_fixture'};
const projected=settled=>{
  const state={activeMissionId:identity.missionId,missions:[{id:identity.missionId,hardware:['Ascend910B'],metric:'latency_p50'}],
    testMatrix:{environments:['Ascend910B'],correctnessCases:24},baseline:{kind:'pytorch_reference',status:'missing'},
    benchmark:{status:'running',purpose:'baseline',baselineKind:'pytorch_reference',runId:identity.runId,testTaskId:identity.taskId},
    candidateEvaluations:[],agent:{},iterationStats:{},missionPaused:true};
  applyOperatorTestSnapshot(state,{taskId:identity.taskId,status:'completed',progress:100,completedAt:new Date().toISOString(),resourceRelease:{confirmed:true},
    result:{environment:{requested:['Ascend910B'],liveHardware:false,publishable:false},benchmark:[{environment:'Ascend910B',value:5,unit:'us',settled,settlements:settled?2:8}]}});
  return state;
};
test('original baseline projection records success before resetting benchmark to idle',()=>{
  const passed=projected(true),failed=projected(false);
  assert.equal(passed.benchmark.status,'idle');assert.equal(passed.baseline.status,'complete');
  assert.equal(passed.baseline.evidence.testTaskId,identity.taskId);
  assert.equal(passed.baseline.evidence.runId,identity.runId);
  assert.equal(passed.decisionReview.resolution.outcome,'baseline');
  assert.ok(passed.runtimeEvents.some(e=>e.type==='baseline.completed'));
  assert.equal(failed.benchmark.status,'idle');assert.equal(failed.baseline.status,'failed');
  assert.equal(failed.baseline.error.code,'BASELINE_MEASUREMENT_UNSETTLED');
});
