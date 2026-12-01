import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { FIXED_BASELINE_KIND, CONTAINER_ID, validateFixedBaselineSelection,
  assertFixedSoftmaxPayload, validFixedBaselineRelease } from '../../client-runtime/ascend910b-remote/fixed-baseline-boundary.mjs';
import { validateDeploymentConfig, workerEnvironment } from '../../client-runtime/ascend910b-remote/deployment-boundary.mjs';
import { deploymentFixture, sha } from './deployment-fixture.mjs';

const oracleBytes=await readFile('manual-examples/softmax-ascend910b/oracle.py');
const testSpec=JSON.parse(await readFile('manual-examples/softmax-ascend910b/test-spec.json','utf8'));
const payload=()=>({purpose:'baseline',deadline:new Date(Date.now()+60000).toISOString(),
  runPy:oracleBytes.toString(),oracleRunPy:oracleBytes.toString(),implementationFiles:{},
  matrix:{environments:['Ascend910B'],correctnessCases:24,warmup:50,repeats:200,maxSettlements:8,settleTolerance:0.02,testSpec:structuredClone(testSpec)}});
test('only exact reviewed baseline source and complete unchanged matrix are admitted',()=>{
  assert.doesNotThrow(()=>assertFixedSoftmaxPayload(payload(),{oracleBytes,testSpec}));
  for(const mutate of [p=>p.purpose='candidate',p=>p.runPy+='\n# drift',p=>p.oracleRunPy+=' ',
    p=>p.implementationFiles={'dependency.py':'print(1)'},p=>p.matrix.repeats=2,
    p=>p.matrix.testSpec.correctness.atol=1,p=>p.matrix.testSpec.benchmark.requiredProfiles=['primary'],
    p=>p.deadline=new Date(Date.now()-1).toISOString()]){
    const p=payload();mutate(p);assert.throws(()=>assertFixedSoftmaxPayload(p,{oracleBytes,testSpec}),{code:'ASCEND_FIXED_BASELINE_BOUNDARY_INVALID'});
  }
});
test('explicit selection preserves default generic denial and pins original container/source/receipt',()=>{
  const f=deploymentFixture();f.config.container.id=CONTAINER_ID;f.config.uid=0;
  f.config.projectRoot=f.config.hostProjectRoot='/public-flash/wzp/acagemm-softmax-supervisor-20261011-01';
  f.config.approvedHostRoot='/public-flash/wzp';
  f.config.policy={kind:'approved-existing-instance',snapshotDigest:sha('actual snapshot required'),candidateExecution:'blocked'};
  assert.equal(validateDeploymentConfig(f.config).policy.candidateExecution,'blocked');
  assert.equal(workerEnvironment(f.config).OPERATOR_ASCEND_DEVICE_INDEX,undefined);
  const selection={kind:FIXED_BASELINE_KIND,sourcesDigest:sha('reviewed sources'),v3Receipt:f.config.projectRoot+'/control/v3-result.json'};
  f.config.policy.fixedBaseline=selection;
  assert.equal(validateDeploymentConfig(f.config).policy.candidateExecution,'blocked');
  assert.equal(workerEnvironment(f.config).OPERATOR_ASCEND_DEVICE_INDEX,'3');
  for(const delta of [{sourcesDigest:'ready'},{v3Receipt:'/tmp/receipt.json'},{arbitraryCommand:'bash'}])
    assert.throws(()=>validateFixedBaselineSelection({...selection,...delta},f.config));
});
test('release requires direct wait, exact plan identity and no live OR zombie descendants',()=>{
  const launch={planDigest:sha('plan'),binding:{kind:FIXED_BASELINE_KIND,taskId:'fixed'}};
  const receipt={schema:FIXED_BASELINE_KIND,planDigest:launch.planDigest,binding:launch.binding,wrapper:{pid:1234},
    directWaitCompleted:true,release:{released:true,groupScan:{members:[],unknown:[]},
      ownDescendantsAfterGroupCleanup:{released:true,scan:{children:[],unknown:[]}}}};
  assert.equal(validFixedBaselineRelease(receipt,launch,1234),true);
  for(const mutate of [r=>r.wrapper.pid=999,r=>r.planDigest=sha('foreign'),r=>r.directWaitCompleted=false,
    r=>r.release.groupScan.members=[{pid:3424,state:'Z'}],r=>r.release.groupScan.unknown=[{}],
    r=>r.release.ownDescendantsAfterGroupCleanup.scan.children=[{pid:4321,state:'Z'}],
    r=>r.release.ownDescendantsAfterGroupCleanup.released=false]){
    const r=structuredClone(receipt);mutate(r);assert.equal(validFixedBaselineRelease(r,launch,1234),false);
  }
  assert.equal(validFixedBaselineRelease(null,launch,1234),false);
});


test('fixed product scope still requires matching description and a successful real-probe port (CPU doubles)',async()=>{
  const {createConfiguredAscendRemoteRuntime,REMOTE_RUNTIME_CONFIG}=await import('../../client-runtime/ascend910b-remote/production-runtime.mjs');
  const {ASCEND}=await import('../../client-runtime/ascend910b-remote/protocol.mjs');
  const f=deploymentFixture();
  f.config.container.id=CONTAINER_ID;f.config.uid=0;
  f.config.projectRoot=f.config.hostProjectRoot='/public-flash/wzp/acagemm-softmax-supervisor-20261011-01';
  f.config.approvedHostRoot='/public-flash/wzp';f.config.transport={kind:'ssh-exec-stdio',state:'confirmed'};
  const selection={kind:FIXED_BASELINE_KIND,sourcesDigest:sha('CPU source fixture'),v3Receipt:f.config.projectRoot+'/control/v3-result.json'};
  f.config.policy={kind:'approved-existing-instance',snapshotDigest:sha('CPU snapshot fixture'),candidateExecution:'blocked',fixedBaseline:selection};
  const config={schema:REMOTE_RUNTIME_CONFIG,connection:{plinkPath:'C:\\Program Files\\PuTTY\\plink.exe',host:'bastion.aiops.baai.ac.cn',port:2224,jmsUser:'cpu-user',assetUser:'root',assetIp:'10.0.0.10'},
    deployment:f.config,nodeExecutable:'/observed/node',configDigest:sha('config'),inspectionDigest:sha('inspection')};
  const bytes=Buffer.from(JSON.stringify(config));
  for(const scenario of ['matched','different-source','probe-failed']){
    let probes=0;
    const runtime=await createConfiguredAscendRemoteRuntime({
      environment:{OPERATOR_TEST_BACKEND:ASCEND.id,OPERATOR_ASCEND_REMOTE_CONFIG:'CPU-only.json',OPERATOR_ASCEND_REMOTE_CONFIG_SHA256:sha(bytes)},
      readConfig:async()=>bytes,
      connect:async()=>({connected:true,close(){},
        describe:async()=>({workerId:config.deployment.workerId,controllerId:config.deployment.controllerId,packageAdapter:ASCEND.adapter,
          isolation:{kind:'approved-existing-instance',enforced:false,candidateExecutionAllowed:false,code:'ASCEND_CANDIDATE_WRITE_BOUNDARY_UNENFORCED'},
          fixedBaselineBoundary:{kind:FIXED_BASELINE_KIND,sourcesDigest:scenario==='different-source'?sha('wrong'):selection.sourcesDigest,
            v3ResultDigest:'sha256:17e2ea9f0145bd7154b57103f378e0072859fb658f3a56aa1f165e3e8d934271'}}),
        environmentResolver:{resolve:async()=>{probes++;if(scenario==='probe-failed')throw Object.assign(Error('actual probe unavailable'),{code:'PROBE_BLOCKED'});
          return {id:ASCEND.packagePort.environmentId,target:ASCEND.target,policy:{allowSharedHostAccelerator:true,publishable:false}};}},
      }),
    });
    assert.equal(runtime.readiness().ready,false);
    const check=await runtime.preflight();
    assert.equal(probes,1);
    assert.equal(check.ready,scenario==='matched');
    assert.equal(check.publishable,false);
    if(scenario==='matched'){
      assert.equal(check.executionScope,'reviewed-softmax-baseline-only');
      assert.equal(check.isolation.candidateExecutionAllowed,false);
    }
    runtime.close();
  }
});

