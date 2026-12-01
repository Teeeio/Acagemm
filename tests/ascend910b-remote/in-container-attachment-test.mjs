import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdir,mkdtemp,writeFile} from 'node:fs/promises';
import {createServer} from 'node:http';
import {once} from 'node:events';
import path from 'node:path';
import {attachInContainerRuntime} from '../../tools/ascend910b/in-container-baseline.mjs';
import {inContainerEnvironment} from '../../client-runtime/ascend910b-remote/in-container-runtime.mjs';
import {createLocalHttpRequestValidator} from '../../client-runtime/server/http.mjs';

test('raw native-identity bootstrap precedes the real first API attachment and retains refusal semantics',async()=>{
  const cache=path.resolve('tests/ascend910b-remote/.cache');await mkdir(cache,{recursive:true});
  const home=await mkdtemp(path.join(cache,'initial-attachment-'));await mkdir(path.join(home,'runtime'));
  await writeFile(path.join(home,'runtime/operator-studio.pid'),String(process.pid)+'\n');
  const startedAt=new Date().toISOString(),requests=[];let health,status=200,redirect=false,validate;
  const server=createServer((request,response)=>{
    requests.push({method:request.method,url:request.url,instance:request.headers['x-operator-runtime-instance']||null});
    try{validate(request);}catch(error){response.writeHead(error.status||500,{'content-type':'application/json'});response.end(JSON.stringify({code:error.code,error:error.message}));return;}
    if(redirect){response.writeHead(302,{location:'/api/other-health'});response.end();return;}
    response.writeHead(status,{'content-type':'application/json'});
    response.end(JSON.stringify(request.url==='/api/health'?health:{ok:true}));
  });
  server.listen(0,'127.0.0.1');await once(server,'listening');const port=server.address().port;
  const config={projectRoot:home,port},bytes=Buffer.from(JSON.stringify(config));
  const identity={pid:process.pid,startTicks:'1234567',exe:path.join(home,'toolchain/node'),cwd:path.join(home,'source'),namespace:'mnt:[4026548028]'};
  const original={service:'operator-studio-client-runtime',__bridge:{pid:process.pid,ownerPid:process.pid,port,startedAt,
    runtimeContractVersion:9,runtimeDir:path.join(home,'runtime'),dataDir:path.join(home,'data')},
    testBackend:{kind:'local-ascend910b',transport:'in-container',mock:false,remote:false},runtime:{mode:'claude-code'}};
  health=structuredClone(original);validate=createLocalHttpRequestValidator({port,serveWeb:false,runtimeInstance:process.pid+'|'+process.pid+'|'+startedAt});
  const prior={...process.env};
  try{
    for(const key of ['OPERATOR_RUNTIME_EXPECTED_PID','OPERATOR_RUNTIME_EXPECTED_OWNER_PID','OPERATOR_RUNTIME_EXPECTED_STARTED_AT',
      'OPERATOR_ASCEND_REMOTE_CONFIG','OPERATOR_RETIREMENT_ONLY_CONFIG','OPERATOR_EXPERIMENT_ROOT','OPERATOR_EXPERIMENT_MANIFEST_DIGEST'])delete process.env[key];
    Object.assign(process.env,inContainerEnvironment(config),{OPERATOR_RUNTIME_CONNECTION_MODE:'attach-only',OPERATOR_SIMULATION:'0'});
    for(const key of ['OPERATOR_RUNTIME_EXPECTED_PID','OPERATOR_RUNTIME_EXPECTED_OWNER_PID','OPERATOR_RUNTIME_EXPECTED_STARTED_AT'])assert.equal(process.env[key],undefined);
    const production=await import('../../tools/local-c500-tester/production-api.mjs');
    // Reproduce the old entrypoint's first request. No API/fetch/attachment mocks.
    await assert.rejects(production.api.get('/api/health'),{code:'LOCAL_C500_RUNTIME_ATTACHMENT_CONFLICT'});
    assert.equal(requests.length,1);assert.equal(requests[0].instance,null);requests.length=0;
    let observations=0;
    const attached=await attachInContainerRuntime(config,bytes,{inspectProcess:async()=>{observations++;return {...identity};}});
    assert.equal(attached,production);assert.equal(observations,2);
    assert.deepEqual(requests.map(r=>[r.method,r.url,Boolean(r.instance)]),[
      ['GET','/api/health',false],['GET','/api/health',false],['GET','/api/health',true]]);
    assert.equal(requests[2].instance,process.pid+'|'+process.pid+'|'+startedAt);
    await production.api.get('/api/state');assert.equal(requests.at(-1).instance,requests[2].instance);
    const rejected=[];
    for(const [field,value] of [['service','other'],['__bridge.pid',process.pid+1],['__bridge.ownerPid',process.pid+1],
      ['__bridge.port',port+1],['__bridge.startedAt','invalid'],['__bridge.runtimeDir',home],['__bridge.dataDir',home],
      ['__bridge.runtimeContractVersion',8],['testBackend.kind','local-c500'],['testBackend.transport','other'],
      ['testBackend.mock',true],['testBackend.remote',true],['runtime.mode','reference-fixture']]){
      health=structuredClone(original);const parts=field.split('.');let target=health;for(const part of parts.slice(0,-1))target=target[part];target[parts.at(-1)]=value;
      requests.length=0;await assert.rejects(attachInContainerRuntime(config,bytes,{inspectProcess:async()=>({...identity})}));
      assert(requests.every(r=>!r.instance&&r.method==='GET'));assert.equal(process.env.OPERATOR_RUNTIME_CONNECTION_MODE,'attach-only');rejected.push(field);
    }
    health=structuredClone(original);requests.length=0;let changed=0;
    await assert.rejects(attachInContainerRuntime(config,bytes,{inspectProcess:async()=>({...identity,startTicks:String(++changed)})}),/changed during/);
    assert.equal(requests.length,1);assert.equal(requests[0].instance,null);
    requests.length=0;await assert.rejects(attachInContainerRuntime(config,bytes,{inspectProcess:async()=>{throw Error('untrusted PID file');}}),/untrusted PID/);assert.equal(requests.length,0);
    redirect=true;await assert.rejects(attachInContainerRuntime(config,bytes,{inspectProcess:async()=>({...identity})}));redirect=false;
    status=503;await assert.rejects(attachInContainerRuntime(config,bytes,{inspectProcess:async()=>({...identity})}),/HTTP200/);status=200;
    await attachInContainerRuntime(config,bytes,{inspectProcess:async()=>({...identity})});
    health.__bridge.startedAt='2000-01-01T00:00:00.000Z';requests.length=0;
    await assert.rejects(production.api.get('/api/health'),{code:'LOCAL_C500_RUNTIME_ATTACHMENT_CONFLICT'});
    assert(requests.every(r=>!r.instance));
    await writeFile(path.join(home,'receipt.json'),JSON.stringify({originalMissingPinsRejected:true,productBootstrapPassed:true,
      fetchMocked:false,apiRequestMocked:false,ensureMocked:false,attachmentMocked:false,firstProtectedHeaderObserved:true,
      nativeIdentityReadPort:'injected on Windows; no native/proc claim',healthEndpoint:'real loopback HTTP with protocol fixture and original HTTP validator',
      refusedFields:rejected,processReuseRejected:true,untrustedPidRefusedBeforeHTTP:true,redirectAndNon200Rejected:true,
      subsequentIdentityDriftRejected:true,onlyGETRequests:true,noServiceSpawnOrReplacement:true,NPUCalls:0,modelCalls:0},null,2)+'\n');
  }finally{
    for(const key of Object.keys(process.env))if(!(key in prior))delete process.env[key];Object.assign(process.env,prior);
    await new Promise(resolve=>server.close(resolve));
  }
});
