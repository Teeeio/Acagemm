import assert from 'node:assert/strict';
import { runDoctor,assertProductionPreflight } from '../../tools/local-c500-tester/production-api.mjs';
let remoteCalls=0,localCalls=0;
const runtime={runtime:{mode:'claude-code',connected:true},testBackend:{kind:'local-ascend910b',remote:true,transport:'ssh-exec-stdio',mock:false,publishable:false,qualificationRequired:true}};
const forbidden=()=>{localCalls++;throw Error('Local Python or NPU probe must not run');};
const qualification={ready:true,deviceProbed:true,backendId:'local-ascend910b',publishable:false,connected:true,isolation:{enforced:true,candidateExecutionAllowed:true}};
const doctor=await runDoctor({ensureRuntime:async()=>runtime,readPreflight:async()=>({ready:true}),qualifyTarget:forbidden,checkPython:forbidden,
 qualifyRemote:async()=>{remoteCalls++;return qualification;}});
assertProductionPreflight(doctor);assert.equal(doctor.ready,true);
const blocked=await runDoctor({ensureRuntime:async()=>runtime,readPreflight:async()=>({ready:false}),qualifyTarget:forbidden,checkPython:forbidden,
 qualifyRemote:async()=>{remoteCalls++;return {...qualification,ready:false,isolation:{enforced:false,candidateExecutionAllowed:false},code:'ASCEND_CANDIDATE_WRITE_BOUNDARY_UNENFORCED'};}});
assert.equal(blocked.ready,false);assert.throws(()=>assertProductionPreflight(blocked));
assert.equal(localCalls,0);assert.equal(remoteCalls,2);
console.log(JSON.stringify({status:'passed',scope:'injected CPU Doctor ports',remoteCalls,localCalls,liveHardware:false,publishable:false}));
