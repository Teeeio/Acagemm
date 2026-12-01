import assert from 'node:assert/strict';
import { test } from 'node:test';
import { EventEmitter } from 'node:events';
import vm from 'node:vm';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import path from 'node:path';
import { createAcceleratorEnvironmentResolver } from '../client-runtime/accelerator-package-adapter.mjs';
import { createExecutionPackageStore } from '../client-runtime/execution-package-store.mjs';
import { contentDigest } from '../client-runtime/execution-package-contract.mjs';
import { createMetaxC500PackageAdapter } from '../client-runtime/metax-c500/package-adapter.mjs';
import { createSupervisedPreparationExecutor } from '../client-runtime/local-c500-service-client.mjs';
import { resolvePythonExecutable } from '../client-runtime/platform-runtime.mjs';
import { createSharedGpuPackageAdapter } from '../client-runtime/local-shared-gpu-package-adapter.mjs';
import { createTestResourceGuard } from '../client-runtime/test-resource-guard.mjs';

const h = contentDigest;
const target = { platform: 'metax-maca', device: 'gpu' };
const policy = { python: 'CPU fixture', torch: 'CPU metax fixture', maca: 'CPU fixture', driver: 'CPU fixture' };
const observed = { vendor: 'metax', deviceName: 'MetaX C500', deviceIndex: 0, versions: policy,
  timer: { kind: 'maca-torch-event', validated: true }, pythonExecutable: process.env.OPERATOR_C500_TEST_PYTHON || resolvePythonExecutable({rootDir:process.cwd()}), mxSmiExecutable: '/CPU/fixture/mx-smi', testDouble: true };
const environment = { id: 'metax-c500', digest: h('CPU-only environment fixture'), target, observed, versionPolicy: policy,
  isolation: { kind: 'shared-host-gpu', enforced: false }, policy: { allowSharedHostGpu: true, packageBoundary: 'adapter-enforced' } };
const id = { id: 'python-metax-c500', version: '1', languages: ['python'] };
const binding = (clock, preparationId = 'prepare-fixture') => ({ preparationId, packageDigest: h('package'), environmentDigest: environment.digest, deadline: new Date(clock + 120000).toISOString() });
const witness = (bound, start, observation) => ({ format: 'operator-preparation-observation/v1',
  frame: { format: 'operator-preparation-observation/v1', ...bound, observedAt: new Date(observation).toISOString(), targetProbe: { ...observed, rawMxSmi: 'changing load is excluded from identity' } },
  supervisor: { ...bound, ownerId: 'CPU-only original owner fixture', pid: 2, supervisorPid: 1,
    claimedAt: new Date(start).toISOString(), spawnedAt: new Date(start+1).toISOString(), completedAt: new Date(observation+1).toISOString() },
  resourceRelease: { confirmed: true, evidenceRef: 'CPU-only original supervisor fixture', receiptDigest: h('CPU-only exit fixture') } });
const withClock = async work => { const realNow=Date.now; let clock=realNow(); Date.now=()=>clock;
  try { await work({ read:()=>clock, set:value=>{clock=value;} }); } finally { Date.now=realNow; } };
const resolverFixture = (beforeProbe) => { let probes=0; const resolver=createAcceleratorEnvironmentResolver({ backendId:'local-metax-c500', beforeProbe, fingerprintQualificationInputs:async()=>({CPUOnly:'stable explicitly injected host qualification fixture'}),
  probe:async()=>{probes++;return {ready:true,deviceProbed:true,publishable:false,environment:structuredClone(environment)};} });return { resolver, probes:()=>probes }; };

test('released preparation refresh uses the original observation time and one-use opaque context', ()=>withClock(async clock=>{
  const start=clock.read(), {resolver,probes}=resolverFixture();await resolver.resolve(environment.id);
  const bound=binding(start), token=resolver.capturePreparationObservationContext(bound), record=witness(bound,start,start+40000);
  clock.set(start+40002);assert.equal(await resolver.acceptPreparedObservation(token,record),true);
  assert.equal(await resolver.acceptPreparedObservation(token,record),false);
  await resolver.resolve(environment.id);assert.equal(probes(),1);
  clock.set(start+70000);await resolver.resolve(environment.id);assert.equal(probes(),2,'TTL starts at observedAt, not acceptance');
}));

test('missing, foreign, stale, late and identity-drift witnesses cannot seed the cache', ()=>withClock(async clock=>{
  for (const mutate of [()=>undefined, r=>({...r,frame:{...r.frame,packageDigest:h('foreign')}}),
    r=>({...r,frame:{...r.frame,targetProbe:{...r.frame.targetProbe,deviceName:'C550'}}}),
    r=>({...r,frame:{...r.frame,observedAt:new Date(clock.read()-30000).toISOString()}}),
    r=>({...r,supervisor:{...r.supervisor,completedAt:new Date(Date.parse(r.frame.deadline)+1).toISOString()}}),
    r=>({...r,supervisor:{...r.supervisor,spawnedAt:new Date(Date.parse(r.frame.observedAt)+1).toISOString()}}),
    r=>({...r,resourceRelease:{...r.resourceRelease,confirmed:false}})]) {
    const start=clock.read(), {resolver,probes}=resolverFixture();await resolver.resolve(environment.id);
    const bound=binding(start), token=resolver.capturePreparationObservationContext(bound);
    clock.set(start+40002);assert.equal(await resolver.acceptPreparedObservation(token,mutate(witness(bound,start,start+40000))),false);
    await resolver.resolve(environment.id);assert.equal(probes(),2);
  }
}));

test('clear, real refresh and new probe invalidate captured context; busy guard preserves it without a real probe', ()=>withClock(async clock=>{
  let guards=0,busy=false;const {resolver,probes}=resolverFixture(async options=>{guards++;assert.equal(options.environmentId,'metax-c500');
    if(busy)throw Object.assign(Error('CPU occupied lane fixture'),{code:'OPERATOR_TEST_QUEUE_BUSY'});});
  await resolver.resolve(environment.id);await resolver.resolve(environment.id);assert.equal(guards,1);
  const start=clock.read(),bound=binding(start),token=resolver.capturePreparationObservationContext(bound);
  resolver.clear();clock.set(start+2);assert.equal(await resolver.acceptPreparedObservation(token,witness(bound,start,start+1)),false);
  await resolver.resolve(environment.id);assert.equal(guards,2);
  const refreshed=resolver.capturePreparationObservationContext(bound);await resolver.resolve(environment.id,{refresh:true});
  assert.equal(await resolver.acceptPreparedObservation(refreshed,witness(bound,start,start+1)),false);
  const deferred=resolver.capturePreparationObservationContext(bound);busy=true;
  assert.equal(await resolver.inspectFailure(),null);assert.equal(await resolver.acceptPreparedObservation(deferred,witness(bound,start,start+1)),true);
  assert.equal(probes(),3);assert.equal(guards,4);
  busy=false;await resolver.resolve(environment.id);const old=resolver.capturePreparationObservationContext(bound);
  clock.set(start+31000);await resolver.resolve(environment.id);assert.equal(await resolver.acceptPreparedObservation(old,witness(bound,start,start+30998)),false);
}));

test('store verifies bound artifact before cache acceptance and still revalidates all source bytes', async t=>{
  const home=await mkdtemp(path.resolve('.tmp-preparation-observation-store-'));t.after(()=>rm(home,{recursive:true,force:true}));
  const order=[], token=Object.freeze({}), record={fixture:'verified witness'}, adapted={version:'1',languages:['python'],
    prepare:async input=>{order.push('prepare');assert.equal(input.capturePreparationObservation,true);return {status:'ready',packageDigest:input.packageDigest,environmentDigest:environment.digest,preparedArtifactDigest:h('artifact'),resourceRelease:{confirmed:true}};},
    verifyPreparedArtifact:async()=>{order.push('artifact');return {valid:true,preparationObservation:record};}};
  const ports={resolve:async()=>{order.push('environment');return environment;},capturePreparationObservationContext:bound=>{order.push('capture');assert.equal(bound.environmentDigest,environment.digest);return token;},
    acceptPreparedObservation:(context,verified)=>{order.push('accept');assert.equal(context,token);assert.equal(verified,record);return true;}};
  const store=createExecutionPackageStore({rootDir:path.join(home,'store'),environments:ports,adapters:{[id.id]:adapted}});
  const input={language:'python',adapter:id,environmentId:environment.id,binding:{missionId:'m',workspaceId:'w',candidateId:'c',candidateDigest:h('candidate')},candidateEntrypoint:'run.py',candidateFiles:{'run.py':'candidate'},acceptance:{entrypoint:'oracle.py',files:{'oracle.py':'oracle'},testSpec:{fixture:true},semanticDigest:h('spec')}};
  const pkg=await store.assemble(input);order.length=0;await store.prepare(pkg.packageDigest);
  assert.deepEqual(order,['environment','capture','prepare','artifact','accept','environment']);
  const previous=adapted.verifyPreparedArtifact;adapted.verifyPreparedArtifact=async()=>({valid:false});order.length=0;
  await assert.rejects(store.prepare(pkg.packageDigest),{code:'PACKAGE_PREPARED_ARTIFACT_CHANGED'});assert.equal(order.includes('accept'),false);
  adapted.verifyPreparedArtifact=async()=>{const result=await previous();const file=pkg.manifest.layers[0].files[0];await writeFile(path.join(home,'store/blobs',file.digest.slice(7)),'corrupted');return result;};
  await assert.rejects(store.prepare(pkg.packageDigest),{code:'PACKAGE_CONTENT_CHANGED'});
});

test('long C500 preparation reuses only its reverified witness through full admission and catches receipt mutation', async t=>withClock(async clock=>{
  const home=await mkdtemp(path.resolve('.tmp-preparation-observation-adapter-'));t.after(()=>rm(home,{recursive:true,force:true}));
  let preparedWitness;const parser=(command,args,options,callback)=>execFile(observed.pythonExecutable,args,options,callback);
  const adapter=createMetaxC500PackageAdapter({rootDir:path.join(home,'adapter'),execFileImpl:parser,prepareLoad:async input=>{
    const start=clock.read(),bound={preparationId:input.preparationId,packageDigest:input.packageDigest,environmentDigest:input.environmentDigest,deadline:input.deadline};
    assert.equal(input.capturePreparationObservation,true);clock.set(start+40002);preparedWitness=witness(bound,start,start+40000);
    const descriptor=role=>input.manifest.layers.find(l=>l.role===role).files[0].digest;
    return {...bound,preparationObservation:preparedWitness,resourceRelease:preparedWitness.resourceRelease,buildLoad:{status:'passed',candidateLoaded:true,oracleLoaded:true,independentOracle:true,targetProbe:observed,
      nativeBuild:{required:false,loadedExtension:false,artifacts:[]},candidateRunPyDigest:descriptor('candidate'),oracleDigest:descriptor('acceptance')}};}});
  const {resolver,probes}=resolverFixture();const store=createExecutionPackageStore({rootDir:path.join(home,'store'),environments:resolver,adapters:{[id.id]:adapter},now:()=>new Date(clock.read())});
  const pkg=await store.assemble({language:'python',adapter:id,environmentId:environment.id,binding:{missionId:'m',workspaceId:'w',candidateId:'c',candidateDigest:h('candidate')},candidateEntrypoint:'run.py',candidateFiles:{'run.py':'def run(x): return x\n'},acceptance:{entrypoint:'oracle.py',files:{'oracle.py':'def run(x): return x\n'},testSpec:{fixture:true},semanticDigest:h('spec')}});
  const prepared=await store.prepare(pkg.packageDigest,{timeoutMs:90000}), verified=await adapter.verifyPreparedArtifact({manifest:pkg.manifest,environment,preparedArtifactDigest:prepared.preparedArtifactDigest});
  assert.deepEqual(verified.preparationObservation,preparedWitness);assert.equal(probes(),1);
  const request={requestId:'CPU-fixture-request',missionId:'m',workspaceId:'w',packageDigest:pkg.packageDigest,candidate:{id:'c',digest:h('candidate')},environmentDigest:environment.digest,
    acceptanceDigest:pkg.manifest.acceptance.digest,target,build:{},adapter:id,admissionId:prepared.admissionId,purpose:'candidate',checks:['correctness','benchmark'],deadline:new Date(clock.read()+60000).toISOString(),limits:{timeoutSeconds:10}};
  await store.verifyAdmission(request);assert.equal(probes(),1,'full admission reuses observed cache only within its original TTL');
  const receiptPath=path.join(home,'adapter/c500-artifacts',prepared.preparedArtifactDigest.slice(7)+'.json'),receipt=JSON.parse(await readFile(receiptPath,'utf8'));
  receipt.identity.preparationObservation.frame.observedAt=new Date().toISOString();await writeFile(receiptPath,JSON.stringify(receipt));
  await assert.rejects(adapter.verifyPreparedArtifact({manifest:pkg.manifest,environment,preparedArtifactDigest:prepared.preparedArtifactDigest}),{code:'PACKAGE_PREPARED_ARTIFACT_CHANGED'});
}));

test('supervisor output cannot replace independent frame and malformed or expired originals omit it', async t=>{
  const home=await mkdtemp(path.resolve('.tmp-preparation-observation-owner-'));t.after(()=>rm(home,{recursive:true,force:true}));
  for(const mode of ['valid','missing','foreign','late','failed']) {
    const bound=binding(Date.now(),mode),root=path.join(home,mode),original=observed;
    const spawnImpl=(_,args)=>{const child=new EventEmitter();child.pid=1001;child.unref=()=>{};
      setImmediate(async()=>{try {
        const directory=args[1],claim=JSON.parse(await readFile(path.join(directory,'execution-claim.json'),'utf8')),stamp=new Date().toISOString();
        assert.deepEqual(JSON.parse(await readFile(path.join(directory,'execution-config.json'),'utf8')).preparationObservation,bound);
        const current={...claim,pid:1002,supervisorPid:child.pid,platform:'linux',spawnedAt:claim.claimedAt};
        const frame={format:'operator-preparation-observation/v1',...bound,observedAt:stamp,targetProbe:original};
        if(mode==='foreign')frame.packageDigest=h('foreign');if(mode==='late')frame.observedAt=new Date(Date.parse(bound.deadline)+1).toISOString();
        await writeFile(path.join(directory,'execution-claim.json'),JSON.stringify(current));
        await writeFile(path.join(directory,'runner.stdout.log'),JSON.stringify(JSON.stringify({status:'ready',buildLoad:{status:'passed',targetProbe:{deviceName:'stdout-forged'}}})));
        await writeFile(path.join(directory,'execution-exit.json'),JSON.stringify({...current,closed:true,exitCode:mode==='failed'?1:0,completedAt:stamp,resourceRelease:{confirmed:true},...(mode==='missing'?{}:{preparationObservationFrame:frame})}));child.emit('close',0);
      }catch(error){child.emit('error',error);}});return child;};
    const executor=createSupervisedPreparationExecutor({root,spawnImpl,environment:{}}),result=await executor.execute({...bound,root:home,command:{executable:process.execPath,argv:['CPU-fixture-only']},capturePreparationObservation:true});
    assert.equal(result.resourceRelease.confirmed,true);
    if(mode==='valid'){assert.deepEqual(result.preparationObservation.frame.targetProbe,original);assert.equal(result.buildLoad.targetProbe.deviceName,'stdout-forged');}
    else assert.equal(result.preparationObservation,undefined);
  }
});


test('the supervisor fd3 parser seals the first bounded frame against later candidate writes', async ()=>{
  const source=await readFile('client-runtime/local-c500-service-client.mjs','utf8'),start=source.indexOf('const capturePreparationFrame = stream =>'),end=source.indexOf('const ascendRelease',start);
  assert.ok(start>0 && end>start);
  const context=vm.createContext({Buffer});vm.runInContext('let preparationObservationFrame=null;'+source.slice(start,end)+'globalThis.capture=capturePreparationFrame;globalThis.frame=()=>preparationObservationFrame;',context);
  const stream=new EventEmitter();stream.destroy=()=>{stream.destroyed=true;};context.capture(stream);
  stream.emit('data',Buffer.from('{"trusted":"pre-import"}\n{"forged":"candidate"}\n'));
  stream.emit('data',Buffer.from('{"forged":"later candidate write"}\n'));
  assert.equal(JSON.stringify(context.frame()),'{"trusted":"pre-import"}');assert.equal(stream.destroyed,true);
  for(const first of ['invalid\n', 'x'.repeat(32769)]) {
    const next=vm.createContext({Buffer});vm.runInContext('let preparationObservationFrame=null;'+source.slice(start,end)+'globalThis.capture=capturePreparationFrame;globalThis.frame=()=>preparationObservationFrame;',next);
    const channel=new EventEmitter();channel.destroy=()=>{};next.capture(channel);channel.emit('data',Buffer.from(first));channel.emit('data',Buffer.from('{"forged":"later"}\n'));
    assert.equal(next.frame(),null,'a bad first frame cannot be replaced by candidate code');
  }
});


test('current host runner, base-engine, configured pins and Python drift invalidate reuse within the same qualification generation', async t=>withClock(async clock=>{
  const home=await mkdtemp(path.resolve('.tmp-preparation-host-inputs-'));t.after(()=>rm(home,{recursive:true,force:true}));
  await mkdir(path.join(home,'tools/metax-c500'),{recursive:true});
  const runner=path.join(home,'tools/metax-c500/runner.py'),engine=path.join(home,'tools/local-c500-runner.py');
  for(const drift of ['runner','engine','pins','python','unreadable']) {
    await writeFile(runner,'fixed CPU runner fixture');await writeFile(engine,'fixed CPU engine fixture');
    const configuration={OPERATOR_ALLOW_SHARED_ACCELERATOR:'1',OPERATOR_METAX_C500_VERSIONS_JSON:JSON.stringify(policy)},options={rootDir:home,python:observed.pythonExecutable,environment:configuration};
    let probes=0;const resolver=createAcceleratorEnvironmentResolver({backendId:'local-metax-c500',probeOptions:options,
      // A fake probe cannot bypass the default source/configuration reader.
      probe:async()=>{probes++;return {ready:true,deviceProbed:true,publishable:false,environment:structuredClone(environment)};}});
    const start=clock.read();await resolver.resolve(environment.id);const bound=binding(start),token=resolver.capturePreparationObservationContext(bound);assert.ok(token);
    clock.set(start+2);const record=witness(bound,start,start+1);
    if(drift==='runner')await writeFile(runner,'changed CPU runner fixture');
    if(drift==='engine')await writeFile(engine,'changed CPU engine fixture');
    if(drift==='pins')configuration.OPERATOR_METAX_C500_VERSIONS_JSON=JSON.stringify({...policy,driver:'changed configured pin'});
    if(drift==='python')options.python='changed configured Python executable';
    if(drift==='unreadable')await rm(engine);
    assert.equal(await resolver.acceptPreparedObservation(token,record),false,drift);
    await resolver.resolve(environment.id);assert.equal(probes,2,'host drift clears the old cache so full validation must probe again');
    if(drift==='unreadable')assert.equal(resolver.capturePreparationObservationContext(binding(clock.read())),null);
  }
}));

test('explicit CPU fingerprint port is rechecked and no-source fake probes cannot create reusable contexts', ()=>withClock(async clock=>{
  const start=clock.read();let identity='initial CPU-only qualification input';
  const resolver=createAcceleratorEnvironmentResolver({backendId:'local-metax-c500',fingerprintQualificationInputs:async()=>({identity}),
    probe:async()=>({ready:true,deviceProbed:true,publishable:false,environment:structuredClone(environment)})});
  await resolver.resolve(environment.id);const bound=binding(start),token=resolver.capturePreparationObservationContext(bound);
  identity='changed CPU-only qualification input';clock.set(start+2);assert.equal(await resolver.acceptPreparedObservation(token,witness(bound,start,start+1)),false);
  const absent=createAcceleratorEnvironmentResolver({backendId:'local-metax-c500',probe:async()=>({ready:true,deviceProbed:true,publishable:false,environment:structuredClone(environment)})});
  await absent.resolve(environment.id);assert.equal(absent.capturePreparationObservationContext(binding(clock.read())),null);
}));


test('production default fingerprints current process environment pins and does not renew TTL during CPU reads', async t=>withClock(async clock=>{
  const home=await mkdtemp(path.resolve('.tmp-preparation-process-pins-'));t.after(()=>rm(home,{recursive:true,force:true}));
  await mkdir(path.join(home,'tools/metax-c500'),{recursive:true});await writeFile(path.join(home,'tools/metax-c500/runner.py'),'CPU runner');await writeFile(path.join(home,'tools/local-c500-runner.py'),'CPU engine');
  const keys=['OPERATOR_METAX_C500_VERSIONS_JSON','OPERATOR_ALLOW_SHARED_ACCELERATOR'];const old=Object.fromEntries(keys.map(key=>[key,process.env[key]]));
  try {
    process.env.OPERATOR_METAX_C500_VERSIONS_JSON=JSON.stringify(policy);process.env.OPERATOR_ALLOW_SHARED_ACCELERATOR='1';
    const resolver=createAcceleratorEnvironmentResolver({backendId:'local-metax-c500',probeOptions:{rootDir:home,python:observed.pythonExecutable},
      probe:async()=>({ready:true,deviceProbed:true,publishable:false,environment:structuredClone(environment)})});
    const start=clock.read();await resolver.resolve(environment.id);const bound=binding(start),token=resolver.capturePreparationObservationContext(bound);assert.ok(token);
    process.env.OPERATOR_METAX_C500_VERSIONS_JSON=JSON.stringify({...policy,driver:'current process pin changed'});clock.set(start+2);
    assert.equal(await resolver.acceptPreparedObservation(token,witness(bound,start,start+1)),false);
  } finally { for(const key of keys){if(old[key]===undefined)delete process.env[key];else process.env[key]=old[key];} }
  let read=0;const start=clock.read(),resolver=createAcceleratorEnvironmentResolver({backendId:'local-metax-c500',
    fingerprintQualificationInputs:async()=>{read++;if(read===3)clock.set(start+30001);return {CPUOnly:'stable fingerprint'};},
    probe:async()=>({ready:true,deviceProbed:true,publishable:false,environment:structuredClone(environment)})});
  await resolver.resolve(environment.id);const bound=binding(start),token=resolver.capturePreparationObservationContext(bound);clock.set(start+2);
  assert.equal(await resolver.acceptPreparedObservation(token,witness(bound,start,start+1)),false,'CPU fingerprint reads cannot extend original observedAt TTL');
}));


// R8: trusted CPU protocol fixtures below never claim a POSIX/GPU observation.
const r8Input = () => ({language:'python',adapter:id,environmentId:environment.id,
  binding:{missionId:'R8-CPU',workspaceId:'R8-CPU',candidateId:'c',candidateDigest:h('R8-candidate')},
  candidateEntrypoint:'run.py',candidateFiles:{'run.py':'def run(inputs): return inputs\n'},
  acceptance:{entrypoint:'oracle.py',files:{'oracle.py':'def run(inputs): return inputs\n'},testSpec:{fixture:true},semanticDigest:h('R8-spec')}});
const r8Request = (pkg, prepared, clock) => ({requestId:'R8-CPU-admission',missionId:'R8-CPU',workspaceId:'R8-CPU',
  packageDigest:pkg.packageDigest,candidate:{id:'c',digest:h('R8-candidate')},environmentDigest:environment.digest,
  acceptanceDigest:pkg.manifest.acceptance.digest,target,build:{},adapter:id,admissionId:prepared.admissionId,purpose:'candidate',
  checks:['correctness','benchmark'],deadline:new Date(clock.read()+60000).toISOString(),limits:{timeoutSeconds:10}});
const r8Fixture = async (t, clock, {mode='valid', actualC500=false, capability=true, resolverCapability=true}={}) => {
  const home=await mkdtemp(path.resolve('.tmp-r8-preparation-'));t.after(()=>rm(home,{recursive:true,force:true}));
  let independentProbes=0, workerProbes=0, fingerprint='R8-original-CPU-host-inputs', frame;
  const resolver=createAcceleratorEnvironmentResolver({backendId:'local-metax-c500',fingerprintQualificationInputs:async()=>({CPUOnly:fingerprint}),
    probe:async()=>{independentProbes++;return {ready:true,deviceProbed:true,publishable:false,environment:structuredClone(environment)};}});
  const start=clock.read();await resolver.resolve(environment.id);clock.set(start+30001);
  const parser=(command,args,options,callback)=>execFile(observed.pythonExecutable,args,options,callback);
  const ownedObservation=input=>{
    workerProbes++;assert.equal(input.capturePreparationObservation,true);
    const began=clock.read(),bound={preparationId:input.preparationId,packageDigest:input.packageDigest,environmentDigest:input.environmentDigest ?? input.environment.digest,deadline:input.deadline};
    clock.set(began+40002);frame=witness(bound,began,began+40000);
    if(mode==='missing')frame=undefined;
    if(mode==='wrong-package')frame.frame.packageDigest=h('foreign-package');
    if(mode==='wrong-environment')frame.frame.environmentDigest=h('foreign-environment');
    if(mode==='wrong-target')frame.frame.targetProbe.deviceName='foreign device';
    if(mode==='late')frame=witness(bound,began,Date.parse(bound.deadline)+1);
    if(mode==='stale')frame=witness(bound,began,began+1);
    if(mode==='clear-during-worker')resolver.clear();
    if(mode==='fingerprint-during-worker')fingerprint='R8-changed-CPU-host-inputs';
    if(mode==='deadline')clock.set(Date.parse(bound.deadline)+1);
    return {bound,release:mode==='unreleased'?{confirmed:false}:witness(bound,began,began+40000).resourceRelease};
  };
  let adapter;
  if(actualC500) {
    adapter=createMetaxC500PackageAdapter({rootDir:path.join(home,'adapter'),execFileImpl:parser,prepareLoad:async input=>{
      const flag=input.command.argv.indexOf('--expected-environment-observation-json');assert.ok(flag>=0);
      assert.deepEqual(JSON.parse(input.command.argv[flag+1]),environment.observed);
      const {bound,release}=ownedObservation(input),descriptor=role=>input.manifest.layers.find(l=>l.role===role).files[0].digest;
      return {...bound,resourceRelease:release,preparationObservation:frame,buildLoad:{status:'passed',candidateLoaded:true,oracleLoaded:true,independentOracle:true,targetProbe:observed,
        nativeBuild:{required:false,loadedExtension:false,artifacts:[]},candidateRunPyDigest:descriptor('candidate'),oracleDigest:descriptor('acceptance')}};}});
    assert.equal(adapter.preparationEnvironmentObservationVersion,1,'POSIX-only actual adapter capability');
  } else {
    // The CAS/materializer/verifier are real; only the owned probe/frame protocol is a labelled CPU port.
    const materializer=createSharedGpuPackageAdapter({rootDir:path.join(home,'CPU-materializer'),execFileImpl:parser});
    adapter={...materializer,...(capability?{preparationEnvironmentObservationVersion:1}:{}),async prepare(input){
      assert.equal(input.requirePreparationObservation,capability&&resolverCapability?true:undefined);
      const staged=await materializer.prepare(input),{release}=ownedObservation(input);
      return {...staged,resourceRelease:release};},async verifyPreparedArtifact(input){
      return {...await materializer.verifyPreparedArtifact(input),preparationObservation:frame};}};
  }
  const ports=resolverCapability?resolver:{resolve:resolver.resolve.bind(resolver),capturePreparationObservationContext:resolver.capturePreparationObservationContext.bind(resolver),acceptPreparedObservation:resolver.acceptPreparedObservation.bind(resolver)};
  const store=createExecutionPackageStore({rootDir:path.join(home,'store'),environments:ports,adapters:{[id.id]:adapter},now:()=>new Date(clock.read())});
  return {home,store,resolver,adapter,independentProbes:()=>independentProbes,workerProbes:()=>workerProbes};
};

test('R8 expired expected observation is read-only and cannot renew qualification TTL',()=>withClock(async clock=>{
  const {resolver,probes}=resolverFixture();assert.equal(typeof resolver.readPreparationEnvironment,'function');
  assert.equal(await resolver.readPreparationEnvironment(environment.id),null);assert.equal(probes(),0);
  const start=clock.read();await resolver.resolve(environment.id);clock.set(start+30001);
  const expected=await resolver.readPreparationEnvironment(environment.id);assert.deepEqual(expected,environment);assert.equal(probes(),1);
  expected.observed.deviceName='caller mutation';assert.equal((await resolver.readPreparationEnvironment(environment.id)).observed.deviceName,observed.deviceName);
  await resolver.resolve(environment.id);assert.equal(probes(),2,'expected identity is not fresh qualification and never extends cachedAt');
  await assert.rejects(resolver.readPreparationEnvironment('foreign'),{code:'PACKAGE_ENVIRONMENT_UNKNOWN'});
}));

test('R8 expected observation rejects clear, fingerprint drift, pending/racing refresh, abort and original deadline',()=>withClock(async clock=>{
  let identity='original',hold=null,entered;
  const resolver=createAcceleratorEnvironmentResolver({backendId:'local-metax-c500',fingerprintQualificationInputs:async()=>{if(hold){entered();await hold;}return {CPUOnly:identity};},
    probe:async()=>({ready:true,deviceProbed:true,publishable:false,environment:structuredClone(environment)})});
  await resolver.resolve(environment.id);identity='changed';assert.equal(await resolver.readPreparationEnvironment(environment.id),null);
  await resolver.resolve(environment.id);resolver.clear();assert.equal(await resolver.readPreparationEnvironment(environment.id),null);
  await resolver.resolve(environment.id);
  let release;hold=new Promise(resolve=>{release=resolve;});const ready=new Promise(resolve=>{entered=resolve;});
  const reading=resolver.readPreparationEnvironment(environment.id);await ready;resolver.clear();hold=null;release();assert.equal(await reading,null,'a fingerprint read cannot resurrect a cleared generation');
  await resolver.resolve(environment.id);hold=new Promise(resolve=>{release=resolve;});const pendingReady=new Promise(resolve=>{entered=resolve;});
  const refreshing=resolver.resolve(environment.id,{refresh:true});await pendingReady;
  assert.equal(await resolver.readPreparationEnvironment(environment.id),null,'pending qualification has no trusted expected snapshot');hold=null;release();await refreshing;
  const abort=new AbortController();abort.abort(new Error('R8 CPU abort'));await assert.rejects(resolver.readPreparationEnvironment(environment.id,{signal:abort.signal}));
  await assert.rejects(resolver.readPreparationEnvironment(environment.id,{deadline:new Date(clock.read()-1).toISOString()}));
}));

test('R8 preparation guard awaits cannot preserve cleared, changed, aborted or expired expected identity',()=>withClock(async clock=>{
  for(const mode of ['clear','fingerprint','abort','deadline']) {
    let identity='initial',armed=false,probes=0;const controller=new AbortController(),deadline=new Date(clock.read()+60000).toISOString();
    const resolver=createAcceleratorEnvironmentResolver({backendId:'local-metax-c500',fingerprintQualificationInputs:async()=>({CPUOnly:identity}),
      beforeProbe:async()=>{if(!armed)return;await Promise.resolve();if(mode==='clear')resolver.clear();if(mode==='fingerprint')identity='changed';if(mode==='abort')controller.abort(new Error('R8 guard abort'));if(mode==='deadline')clock.set(Date.parse(deadline));},
      probe:async()=>{probes++;return {ready:true,deviceProbed:true,publishable:false,environment:structuredClone(environment)};}});
    await resolver.resolve(environment.id);armed=true;
    const read=resolver.readPreparationEnvironment(environment.id,{forPreparation:true,signal:controller.signal,deadline});
    if(['abort','deadline'].includes(mode))await assert.rejects(read);else assert.equal(await read,null,mode);
    assert.equal(probes,1,'guard inspection is CPU-only and cannot refresh qualification');
  }
}));

test('R8 real CAS and resolver use one trusted CPU worker probe after TTL, then full artifact and admission verification',async t=>withClock(async clock=>{
  const fixture=await r8Fixture(t,clock),pkg=await fixture.store.assemble(r8Input());assert.equal(fixture.independentProbes(),1);
  const prepared=await fixture.store.prepare(pkg.packageDigest,{timeoutMs:90000});
  assert.equal(fixture.independentProbes(),1,'no independent probe after original fixture qualification');assert.equal(fixture.workerProbes(),1);
  await fixture.store.verifyAdmission(r8Request(pkg,prepared,clock));assert.equal(fixture.independentProbes(),1);
  const candidate=pkg.manifest.layers.find(l=>l.role==='candidate').files[0];await writeFile(path.join(fixture.home,'store/blobs',candidate.digest.slice(7)),'changed source');
  await assert.rejects(fixture.store.verifyAdmission(r8Request(pkg,prepared,clock)),{code:'PACKAGE_CONTENT_CHANGED'});
}));

test('R8 POSIX real C500 adapter/CAS/resolver composition forwards expected probe and verifies ordinary admission',{skip:process.platform==='win32'?'POSIX-only actual adapter capability; Windows CPU protocol is tested separately':false},async t=>withClock(async clock=>{
  const fixture=await r8Fixture(t,clock,{actualC500:true}),pkg=await fixture.store.assemble(r8Input());
  const prepared=await fixture.store.prepare(pkg.packageDigest,{timeoutMs:90000});await fixture.store.verifyAdmission(r8Request(pkg,prepared,clock));
  assert.equal(fixture.independentProbes(),1);assert.equal(fixture.workerProbes(),1);
}));

test('R8 deferred branch never falls back after missing, foreign, stale or invalidated worker frame',async t=>withClock(async clock=>{
  for(const mode of ['missing','wrong-package','wrong-environment','wrong-target','late','stale','clear-during-worker','fingerprint-during-worker']) {
    const fixture=await r8Fixture(t,clock,{mode}),pkg=await fixture.store.assemble(r8Input());
    await assert.rejects(fixture.store.prepare(pkg.packageDigest,{timeoutMs:90000}),{code:'PACKAGE_PREPARATION_OBSERVATION_INVALID'},mode);
    assert.equal(fixture.independentProbes(),1,mode+' must not issue a hidden fallback probe');assert.equal(fixture.workerProbes(),1);
  }
}));

test('R8 deferred preparation retains original deadline and quarantines unconfirmed release',async t=>withClock(async clock=>{
  for(const mode of ['deadline','unreleased']) {
    const fixture=await r8Fixture(t,clock,{mode}),pkg=await fixture.store.assemble(r8Input());
    await assert.rejects(fixture.store.prepare(pkg.packageDigest,{timeoutMs:90000}),{code:mode==='deadline'?'PACKAGE_PREPARE_TIMEOUT':'PACKAGE_PREPARE_INVALID'});
    const record=JSON.parse(await readFile(path.join(fixture.home,'store/preparations',pkg.packageDigest.slice(7)+'.json'),'utf8'));
    assert.equal(record.status,mode==='deadline'?'rejected':'quarantined');assert.equal(record.resourceRelease.confirmed,mode==='deadline');
    assert.equal(fixture.independentProbes(),1);assert.equal(fixture.workerProbes(),1);
    if(mode==='unreleased')await assert.rejects(fixture.store.prepare(pkg.packageDigest),{code:'PACKAGE_PREPARATION_UNCONFIRMED'});
  }
}));

test('R8 absent trusted adapter or resolver capability keeps legacy full qualification; caller marker grants nothing',async t=>withClock(async clock=>{
  for(const setup of [{capability:false},{resolverCapability:false}]) {
    const fixture=await r8Fixture(t,clock,setup),pkg=await fixture.store.assemble({...r8Input(),preparationEnvironmentObservationVersion:1});
    assert.equal(fixture.independentProbes(),2);const prepared=await fixture.store.prepare(pkg.packageDigest,{timeoutMs:90000});
    await fixture.store.verifyAdmission(r8Request(pkg,prepared,clock));assert.equal(fixture.independentProbes(),2);assert.equal(fixture.workerProbes(),1);
  }
}));

test('R8 actual Windows C500 instance cannot advertise or accept the POSIX required-observation capability',{skip:process.platform!=='win32'},async t=>{
  const home=await mkdtemp(path.resolve('.tmp-r8-windows-capability-'));t.after(()=>rm(home,{recursive:true,force:true}));let workers=0;
  const actual=createMetaxC500PackageAdapter({rootDir:home,prepareLoad:async()=>{workers++;throw Error('must not launch');}});
  assert.notEqual(actual.preparationEnvironmentObservationVersion,1);
  const {resolver}=resolverFixture();const store=createExecutionPackageStore({rootDir:path.join(home,'store'),environments:resolver,adapters:{[id.id]:actual}});
  const pkg=await store.assemble(r8Input());
  await assert.rejects(actual.prepare({manifest:pkg.manifest,packageDigest:pkg.packageDigest,preparationId:'R8-Windows-capability',readBlob:store.readBlob,environment,deadline:new Date(Date.now()+60000).toISOString(),requirePreparationObservation:true,capturePreparationObservation:true}),{code:'PACKAGE_PREPARATION_OBSERVATION_INVALID'});
  assert.equal(workers,0);
});


// Existing lane ports, not a synthetic busy Error: the deferred expected read
// must not turn another Mission's ownership into an unconfirmed preparation.
const r8BusyCombination = async (t, clock, actualC500, busyKind) => {
  const home=await mkdtemp(path.resolve('.tmp-r8-preparation-busy-'));t.after(()=>rm(home,{recursive:true,force:true}));
  let tasks=[],preparationBarrier=false,spawns=0,probes=0,guardCalls=0;
  const guard=createTestResourceGuard({readTasks:async()=>tasks,hasPreparationBarrier:async()=>preparationBarrier});
  const resolver=createAcceleratorEnvironmentResolver({backendId:'local-metax-c500',beforeProbe:async()=>{guardCalls++;if(busyKind==='before-effect-race'&&guardCalls===3)tasks=[{taskId:'R8-late-foreign-owner',status:'running',payload:{missionId:'foreign',requestId:'foreign'},resourceRelease:{confirmed:false}}];await guard.beforeProbe();},
    fingerprintQualificationInputs:async()=>({CPUOnly:'R8-busy-stable-host-inputs'}),
    probe:async()=>{probes++;return {ready:true,deviceProbed:true,publishable:false,environment:structuredClone(environment)};}});
  const executor=createSupervisedPreparationExecutor({root:path.join(home,'owned-preparations'),isBlocked:async()=>!await guard.available(),environment:{},
    spawnImpl:()=>{spawns++;throw Error('A foreign owner must prevent target creation');}});
  const parser=(command,args,options,callback)=>execFile(observed.pythonExecutable,args,options,callback);
  let adapter;
  if(actualC500)adapter=createMetaxC500PackageAdapter({rootDir:path.join(home,'adapter'),execFileImpl:parser,prepareLoad:executor.execute,inspectPrepareLoad:executor.inspect});
  else {
    const materializer=createSharedGpuPackageAdapter({rootDir:path.join(home,'CPU-materializer'),execFileImpl:parser});
    adapter={...materializer,preparationEnvironmentObservationVersion:1,async prepare(input){
      const staged=await materializer.prepare(input);
      // CPU protocol port owns the existing preparer; it never fabricates a
      // receipt or rewrites the real pre-launch busy error/release proof.
      return {...staged,...await executor.execute({...input,root:home,command:{executable:process.execPath,argv:['-e','throw Error("must not start")']}})};
    }};
  }
  const store=createExecutionPackageStore({rootDir:path.join(home,'store'),environments:resolver,adapters:{[id.id]:adapter},now:()=>new Date(clock.read())});
  await resolver.resolve(environment.id);clock.set(clock.read()+30001);const pkg=await store.assemble(r8Input());
  if(busyKind==='foreign-task')tasks=[{taskId:'R8-other-Mission',status:'running',payload:{missionId:'foreign',requestId:'foreign'},resourceRelease:{confirmed:false}}];
  else if(busyKind==='preparation-barrier')preparationBarrier=true;
  assert.deepEqual(await resolver.readPreparationEnvironment(environment.id),environment,'CPU expected read remains available while the lane is occupied');
  let failure;try{await store.prepare(pkg.packageDigest,{timeoutMs:90000});}catch(error){failure=error;}
  assert.ok(failure,'occupied shared lane must defer preparation');assert.equal(failure.code,'OPERATOR_TEST_QUEUE_BUSY');
  assert.equal(spawns,0);assert.equal(probes,1,'deferred expected identity must not launch another probe');
  assert.equal(guard.isBusyError(failure),true,'existing guard identity must remain recognizable by runtime deferral');
  try {
    const record=JSON.parse(await readFile(path.join(home,'store/preparations',pkg.packageDigest.slice(7)+'.json'),'utf8'));
    assert.notEqual(record.status,'quarantined','a positively observed pre-launch busy lane must not leave an unconfirmed preparation');
    assert.equal(record.resourceRelease.confirmed,true);
  } catch(error) {if(error.code!=='ENOENT')throw error;}
};
test('R8 real shared guard/store/preparer defers a foreign queue or preparation owner without target creation',async t=>withClock(async clock=>{
  for(const kind of ['foreign-task','preparation-barrier','before-effect-race'])await r8BusyCombination(t,clock,false,kind);
}));
test('R8 POSIX actual C500 adapter preserves shared-guard busy deferral without unnecessary quarantine',
  {skip:process.platform==='win32'?'POSIX-only actual capability; generic CPU shared-port composition is exercised on Windows':false},async t=>withClock(async clock=>{
    for(const kind of ['foreign-task','preparation-barrier','before-effect-race'])await r8BusyCombination(t,clock,true,kind);
}));
