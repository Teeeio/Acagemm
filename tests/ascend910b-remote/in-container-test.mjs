import test from 'node:test';
import assert from 'node:assert/strict';
import {readFile} from 'node:fs/promises';
import {validateInContainerConfig,inContainerEnvironment,validateInContainerEnvironment,
  createConfiguredAscendInContainer,restrictFixedBaselineAgent,IN_CONTAINER_KIND} from '../../client-runtime/ascend910b-remote/in-container-runtime.mjs';
import {CONTAINER_ID,assertFixedSoftmaxPayload} from '../../client-runtime/ascend910b-remote/fixed-baseline-boundary.mjs';
import {normalizeMissionTestMatrix} from '../../client-runtime/test-spec.mjs';
const now=Date.now();
const config={schema:IN_CONTAINER_KIND,containerId:CONTAINER_ID,projectRoot:'/public-flash/wzp/fixed-test',
  sourcesDigest:'sha256:'+'a'.repeat(64),port:42851,createdAt:new Date(now).toISOString(),expiresAt:new Date(now+3600000).toISOString()};
test('explicit local mode has bounded identity/environment; default is inert',async()=>{
  assert.equal(await createConfiguredAscendInContainer({environment:{}}),null);
  assert.equal(validateInContainerConfig(config,{now}),config);
  validateInContainerEnvironment(config,inContainerEnvironment(config));
  for(const change of [{containerId:'a'.repeat(64)},{projectRoot:'/tmp/test'},{arbitraryCommand:'x'},{expiresAt:new Date(now+3600001).toISOString()}])
    assert.throws(()=>validateInContainerConfig({...config,...change},{now}));
  for(const change of [{OPERATOR_AUTO_TICK:'1'},{OPERATOR_ASCEND_REMOTE_CONFIG:'/other'},{OPERATOR_LOCAL_C500_COMMAND:'python arbitrary.py'},{OPERATOR_ASCEND_DEVICE_INDEX:'2'}])
    assert.throws(()=>validateInContainerEnvironment(config,{...inContainerEnvironment(config),...change}));
});
test('fixed mode never invokes provider describe/start/research/materialization/project ports',async()=>{
  let calls=0;
  const forbidden=()=>{calls++;throw Error('Provider should not be called');};
  const port=restrictFixedBaselineAgent({mode:'claude-code',describe:forbidden,preflight:forbidden,
    startRun:forbidden,startResearch:forbidden,startBaselineMaterialization:forbidden,projectState:forbidden});
  assert.equal((await port.describe()).connected,false);
  assert.equal((await port.preflight()).ready,false);
  for(const key of ['startRun','startResearch','startBaselineMaterialization'])
    await assert.rejects(()=>port[key](),{code:'ASCEND_FIXED_BASELINE_AGENT_DISABLED'});
  const state={missionPaused:true};
  assert.deepEqual(await port.projectState(state),{state,changed:false});
  assert.equal(calls,0);
});
test('exact product-normalized Softmax is accepted; weakened or extra fields are refused',async()=>{
  const oracle=await readFile(new URL('../../manual-examples/softmax-ascend910b/oracle.py',import.meta.url));
  const spec=JSON.parse(await readFile(new URL('../../manual-examples/softmax-ascend910b/test-spec.json',import.meta.url),'utf8'));
  const matrix=normalizeMissionTestMatrix({environments:['Ascend910B'],testSpec:spec});
  const payload={purpose:'baseline',deadline:new Date(Date.now()+60000).toISOString(),runPy:oracle.toString(),oracleRunPy:oracle.toString(),matrix};
  const expected={oracleBytes:oracle,testSpec:spec};
  assert.doesNotThrow(()=>assertFixedSoftmaxPayload(payload,expected));
  for(const change of [m=>m.testSpec.correctness.atol=1,m=>m.testSpec.benchmark.repeats=1,m=>m.testSpec.extra='unreviewed']){
    const bad=structuredClone(payload);change(bad.matrix);assert.throws(()=>assertFixedSoftmaxPayload(bad,expected));
  }
});

