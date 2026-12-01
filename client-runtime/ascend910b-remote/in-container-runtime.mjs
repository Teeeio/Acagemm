import {assertReviewedCandidateApproval} from '../reviewed-candidate-contract.mjs';
import {readFile, lstat, realpath} from 'node:fs/promises';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {createFixedBaselineBoundary,verifyFixedBaselinePolicy,CONTAINER_ID} from './fixed-baseline-boundary.mjs';
import {deploymentPaths,workerEnvironment} from './deployment-boundary.mjs';
import {createAcceleratorEnvironmentResolver,probeAcceleratorRuntime} from '../accelerator-package-adapter.mjs';
const run = promisify(execFile);
const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..');
export const IN_CONTAINER_KIND = 'operator-studio.ascend-in-container/v1';
export const NODE_SHA256='0f8949d1028f6d61506b2d5bc57e7e6fe893d7b1997509b7847294fc9c616584';
const hash = bytes=>'sha256:'+createHash('sha256').update(bytes).digest('hex');
const need=(ok,message)=>{if(!ok)throw Object.assign(new Error(message),{code:'ASCEND_IN_CONTAINER_INVALID',status:409});};
export const validateInContainerConfig=(config,{now=Date.now()}={})=>{
  need(config && Object.keys(config).filter(k=>k!=='reviewedCandidate').sort().join(',')==='containerId,createdAt,expiresAt,port,projectRoot,schema,sourcesDigest','Unknown local deployment fields');
  need(config.schema===IN_CONTAINER_KIND && config.containerId===CONTAINER_ID
    && /^\/public-flash\/wzp\/[a-zA-Z0-9_.-]+$/.test(config.projectRoot)
    && /^sha256:[a-f0-9]{64}$/.test(config.sourcesDigest)
    && Number.isInteger(config.port)&&config.port>=1024&&config.port<=65535,'Exact fixed deployment identity required');
  const start=Date.parse(config.createdAt),end=Date.parse(config.expiresAt);
  need(Number.isFinite(start)&&Number.isFinite(end)&&start<=now+5000&&end>start&&end-start<=3600000,'Bounded original deployment lease required');
  if(config.reviewedCandidate)assertReviewedCandidateApproval(config.reviewedCandidate);
  return config;
};
export const inContainerEnvironment=config=>{
  const deployment={projectRoot:config.projectRoot,policy:{fixedBaseline:true}};
  const p=deploymentPaths(deployment);
  return {...workerEnvironment(deployment),OPERATOR_ASCEND_IN_CONTAINER_CONFIG:path.join(p.control,'in-container.json'),
    OPERATOR_RUNTIME_DIR:path.join(config.projectRoot,'runtime'),OPERATOR_AUTO_TICK:'0',OPERATOR_DATA_DIR:path.join(config.projectRoot,'data'),
    OPERATOR_RUNTIME_MODE:'claude-code',OPERATOR_LOCAL_CPU:'0',OPERATOR_LOCAL_C500_MOCK:'0',OPERATOR_LOCAL_C500_SIMULATION:'0',
    LOCAL_C500_TESTER_HOME:config.projectRoot,LOCAL_C500_API_PORT:String(config.port),
    LOCAL_C500_API_URL:'http://127.0.0.1:'+config.port,API_PORT:String(config.port),SERVE_WEB:'false'};
};
export const validateInContainerEnvironment=(config,environment)=>{
  need(!environment.OPERATOR_ASCEND_REMOTE_CONFIG&&!environment.OPERATOR_RETIREMENT_ONLY_CONFIG
    &&!environment.OPERATOR_LOCAL_C500_COMMAND,'Local fixed mode cannot combine another execution route');
  for(const [key,value] of Object.entries(inContainerEnvironment(config)))
    need(environment[key]===value,'Fixed in-container environment mismatch: '+key);
};
export const readNativeInContainer=async config=>{
  const result=await run('/usr/local/python3.11.15/bin/python3',
    ['-I','-S','-B',path.join(ROOT,'tools/ascend910b/in_container_preflight.py'),config.projectRoot],
    {cwd:ROOT,env:process.env,timeout:30000,maxBuffer:1024*1024,encoding:'utf8'});
  return JSON.parse(result.stdout);
};
export const verifyInContainerSources=async(root=ROOT)=>{
  const manifestBytes=await readFile(path.join(root,'tools/ascend910b/in-container-sources.json'));
  const boundaryManifest=JSON.parse(await readFile(path.join(root,'tools/ascend910b/fixed-baseline-sources.json'),'utf8'));
  need(boundaryManifest.files?.some(item=>item.path==='tools/ascend910b/in-container-sources.json'&&item.digest===hash(manifestBytes)),
    'Full product manifest must be pinned by the fixed boundary manifest');
  const manifest=JSON.parse(manifestBytes);
  need(manifest.schema==='operator-studio.ascend-in-container-sources/v1'&&Array.isArray(manifest.files)
    &&manifest.files.length>20&&manifest.files.length<1024,'Full product source manifest required');
  const names=new Set();
  for(const item of manifest.files){
    need(typeof item.path==='string'&&!item.path.includes('\\')&&!item.path.startsWith('/')
      &&!item.path.split('/').some(p=>!p||p==='.'||p==='..')&&!names.has(item.path),'Invalid product source identity');
    names.add(item.path);
    const file=path.join(root,item.path),stat=await lstat(file);
    need(stat.isFile()&&!stat.isSymbolicLink()&&await realpath(file)===file&&hash(await readFile(file))===item.digest,'Product source drift: '+item.path);
    if(process.platform==='linux')need(stat.uid===0&&!(stat.mode&0o022),'Unsafe product source ownership');
  }
  for(const name of ['client-runtime/local-server.mjs','client-runtime/operator-test-queue.mjs',
    'client-runtime/ascend910b-remote/in-container-runtime.mjs','tools/ascend910b/in-container-start.mjs',
    'tools/ascend910b/in-container-baseline.mjs','tools/ascend910b/in_container_preflight.py'])
    need(names.has(name),'Product manifest omits '+name);
};
export const createConfiguredAscendInContainer=async({environment=process.env,now=Date.now,
  native=readNativeInContainer,verifySources=verifyInContainerSources,createBoundary=createFixedBaselineBoundary,
  verifyPolicy=verifyFixedBaselinePolicy,readConfig=file=>readFile(file)}={})=>{
  if(!environment.OPERATOR_ASCEND_IN_CONTAINER_CONFIG){
    need(!environment.OPERATOR_ASCEND_IN_CONTAINER_CONFIG_SHA256,'Local digest without config');return null;
  }
  const bytes=await readConfig(environment.OPERATOR_ASCEND_IN_CONTAINER_CONFIG);
  need(hash(bytes)===environment.OPERATOR_ASCEND_IN_CONTAINER_CONFIG_SHA256,'Pinned local deployment bytes changed');
  const config=validateInContainerConfig(JSON.parse(bytes),{now:now()});
  validateInContainerEnvironment(config,environment);
  need(now()-Date.parse(config.createdAt)<=300000&&now()<Date.parse(config.expiresAt),'Startup requires fresh nonexpired local inspection lease');
  const paths=deploymentPaths(config);
  need(path.resolve(environment.OPERATOR_ASCEND_IN_CONTAINER_CONFIG)===path.join(paths.control,'in-container.json'),'Config must be in new control directory');
  const deployment={projectRoot:config.projectRoot,container:{id:config.containerId},uid:0,
    policy:{fixedBaseline:{kind:'ascend-softmax-file-boundary/v1',sourcesDigest:config.sourcesDigest,v3Receipt:path.join(paths.control,'v3-result.json'),...(config.reviewedCandidate?{reviewedCandidate:config.reviewedCandidate}:{})}}};
  const assert=async({allowExpired=false}={})=>{
    need(allowExpired||now()<Date.parse(config.expiresAt),'Original in-container deployment lease expired');
    await verifyPolicy(deployment,paths);
    await verifySources(paths.source);
    const observed=await native(config);
    need(observed.schema==='operator-studio.ascend-in-container-observation/v1'
      &&observed.containerId===CONTAINER_ID&&observed.deviceProbed===false&&observed.publishable===false,'Native original-container observation missing');
    return observed;
  };
  const observation=await assert(), configDigest=hash(bytes), inspectionDigest=hash(Buffer.from(JSON.stringify(observation)));
  const fileBoundary=await createBoundary({config:deployment,paths,configDigest,inspectionDigest,assertBeforePrepare:assert});
  const executionScope=config.reviewedCandidate?'reviewed-softmax-one-candidate':'reviewed-softmax-baseline-only';
  let checked=null,lastError=null;
  const readiness=()=>checked&&now()<Date.parse(config.expiresAt)&&now()-checked.at<30000
    ? {...checked.value} : {ready:false,deviceProbed:false,publishable:false,code:lastError?.code||'ASCEND_IN_CONTAINER_QUALIFICATION_REQUIRED',detail:lastError?.message||'Explicit real target qualification required',details:lastError?.details||{}};
  const environments=createAcceleratorEnvironmentResolver({backendId:'local-ascend910b',probeOptions:{rootDir:paths.source,python:'/usr/local/python3.11.15/bin/python3',environment},
    probe:async options=>{
      try{
        await assert();
        // Trusted qualification also suppresses site/.pth startup, without changing the runner.
        const result=await probeAcceleratorRuntime({...options,run:async(python,args,opts)=>{
          const script="import runpy,sys;sys.path.append('/usr/local/python3.11.15/lib/python3.11/site-packages');sys.argv=sys.argv[1:];runpy.run_path(sys.argv[0],run_name='__main__')";
          return run(python,['-I','-S','-B','-c',script,...args.slice(2)],opts);
        }});
        checked={at:now(),value:{ready:true,deviceProbed:true,liveHardware:false,publishable:false,executionScope,deployment:'in-container',environment:result.environment}};
        lastError=null;return result;
      }catch(error){checked=null;lastError=error;throw error;}
    }});
  return Object.freeze({config,paths,fileBoundary,assert,environments,readiness,
    execFileImpl(command,args,options,callback){
      need(command==='/usr/local/python3.11.15/bin/python3'&&args[0]==='-I'&&args[1]==='-c','Only existing AST validation command permitted');
      return execFile(command,['-I','-S','-B',...args.slice(1)],options,callback);
    },
    descriptor(base){return {...base,remote:false,transport:'in-container',executionScope,
      get ready(){return readiness().ready;},get targetQualification(){return readiness();}};},
    async preflight(){try{await environments.resolve('local-ascend910b',{refresh:true});}catch(error){lastError=error;checked=null;}return readiness();},
    restrictAgent:restrictFixedBaselineAgent});
};


export function restrictFixedBaselineAgent(runtime){
  const deny=async()=>{throw Object.assign(new Error('Model/agent execution is disabled for the fixed in-container baseline.'),{code:'ASCEND_FIXED_BASELINE_AGENT_DISABLED',status:409});};
  const description={mode:runtime.mode,status:'unavailable',connected:false,liveHardware:false,capabilities:[],hint:'Fixed baseline only; agent execution disabled'};
  return {...runtime,describe:async()=>description,preflight:async()=>({ready:false,code:'ASCEND_FIXED_BASELINE_AGENT_DISABLED',runtime:description}),
    startRun:deny,startResearch:deny,startBaselineMaterialization:deny,
    projectState:async state=>({state,changed:false})};
}
