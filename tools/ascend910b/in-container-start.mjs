import {inspectReviewedCandidateEnvelope,assertReviewedCandidateApproval} from '../../client-runtime/reviewed-candidate-contract.mjs';
import {readFile,writeFile,mkdir,copyFile,lstat,access} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import path from 'node:path';
import {fileURLToPath} from 'node:url';
import {IN_CONTAINER_KIND,NODE_SHA256,inContainerEnvironment,validateInContainerConfig,
  readNativeInContainer,verifyInContainerSources} from '../../client-runtime/ascend910b-remote/in-container-runtime.mjs';
import {CONTAINER_ID,V3_RESULT_SHA256} from '../../client-runtime/ascend910b-remote/fixed-baseline-boundary.mjs';
const source=path.resolve(path.dirname(fileURLToPath(import.meta.url)),'../..'),root=path.dirname(source);
const hash=b=>'sha256:'+createHash('sha256').update(b).digest('hex');
const ensure=(ok,message)=>{if(!ok)throw new Error(message);};
const exists=async p=>{try{await access(p);return true;}catch(e){if(e.code==='ENOENT')return false;throw e;}};
export async function main(args){
  const [mode,v3File,portText,approvalFile,envelopeFile,...extra]=args;
  ensure(['prepare','prepare-reviewed','serve'].includes(mode)&&!extra.length&&(mode==='prepare-reviewed'?Boolean(approvalFile&&envelopeFile):!approvalFile&&!envelopeFile),'Usage: in-container-start.mjs prepare V3_RESULT_PATH [PORT] | prepare-reviewed V3_RESULT_PATH PORT APPROVAL_JSON ENVELOPE_JSON | serve');
  ensure(process.platform==='linux'&&process.arch==='arm64'&&process.getuid()===0
    &&/^\/public-flash\/wzp\/[a-zA-Z0-9_.-]+$/.test(root)&&path.basename(source)==='source','Original Linux root/AArch64 private deployment only');
  ensure(!process.env.NODE_OPTIONS&&!process.env.OPERATOR_ASCEND_REMOTE_CONFIG&&!process.env.OPERATOR_LOCAL_C500_COMMAND,'Conflicting injected runtime options');
  ensure(process.execPath===path.join(root,'toolchain','node'),'Use the copied project-local absolute Node executable');
  const node=await readFile(process.execPath);
  ensure(node.length===122893672&&hash(node)==='sha256:'+NODE_SHA256,'Copied official Node24.21.0 identity mismatch');
  const configFile=path.join(root,'control/in-container.json');
  if(mode==='prepare'||mode==='prepare-reviewed'){
    ensure(v3File&&path.isAbsolute(v3File)&&!await exists(path.join(root,'control')),'Fresh staging required; existing control is preserved');
    const st=await lstat(root);ensure(st.uid===0&&!(st.mode&0o077),'New staging root must be root0700');
    const receipt=await readFile(v3File);
    ensure(receipt.length===267690&&hash(receipt)==='sha256:'+V3_RESULT_SHA256,'Actual independently reviewed v3 result required');
    let reviewedCandidate=null,envelopeBytes=null;
    if(mode==='prepare-reviewed'){
      ensure(approvalFile===path.join(root,'reviewed-candidate-approval.json')&&envelopeFile===path.join(root,'reviewed-candidate.json'),'Reviewed files must be the exact new-root staging files');
      reviewedCandidate=assertReviewedCandidateApproval(JSON.parse(await readFile(approvalFile,'utf8')));
      envelopeBytes=await readFile(envelopeFile);
      inspectReviewedCandidateEnvelope(envelopeBytes,reviewedCandidate);
    }
    const port=Number(portText||42851);
    for(const name of ['control','work','worker','runtime','packages','tasks','logs','tmp','home','cache','data'])
      await mkdir(path.join(root,name),{mode:0o700});
    await writeFile(path.join(root,'control/v3-result.json'),receipt,{flag:'wx',mode:0o600});
    if(envelopeBytes)await writeFile(path.join(root,'control/reviewed-candidate.json'),envelopeBytes,{flag:'wx',mode:0o600});
    await verifyInContainerSources(source);
    const observed=await readNativeInContainer({projectRoot:root});
    await writeFile(path.join(root,'control/native-observation.json'),JSON.stringify(observed,null,2)+'\n',{flag:'wx',mode:0o600});
    const createdAt=new Date().toISOString();
    const config=validateInContainerConfig({schema:IN_CONTAINER_KIND,containerId:CONTAINER_ID,projectRoot:root,port,
      sourcesDigest:hash(await readFile(path.join(source,'tools/ascend910b/fixed-baseline-sources.json'))),
      ...(reviewedCandidate?{reviewedCandidate}:{}),createdAt,expiresAt:new Date(Date.parse(createdAt)+3600000).toISOString()});
    await writeFile(configFile,JSON.stringify(config,null,2)+'\n',{flag:'wx',mode:0o600});
    console.log(JSON.stringify({prepared:true,deviceProbed:false,root,port,configDigest:hash(await readFile(configFile)),
      nextCommand:process.execPath+' '+fileURLToPath(import.meta.url)+' serve'}));
    return;
  }
  ensure(!v3File&&!portText,'Serve takes no alternate inputs');
  const bytes=await readFile(configFile),config=validateInContainerConfig(JSON.parse(bytes));
  ensure(!await exists(path.join(root,'runtime/operator-studio.pid')),'Existing service identity retained; do not restart/reset this acceptance directory');
  Object.assign(process.env,inContainerEnvironment(config),{OPERATOR_ASCEND_IN_CONTAINER_CONFIG_SHA256:hash(bytes),OPERATOR_RUNTIME_OWNER_PID:String(process.pid)});
  process.chdir(source);
  await import('../../client-runtime/local-server.mjs');
}
if(process.argv[1]&&path.resolve(process.argv[1])===fileURLToPath(import.meta.url))
  main(process.argv.slice(2)).catch(error=>{console.error(JSON.stringify({code:error.code||'IN_CONTAINER_START_FAILED',message:error.message,stderr:error.stderr||null}));process.exitCode=1;});

