import { spawn, execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import path from 'node:path';
import { validateDeploymentConfig, deploymentPaths } from './deployment-boundary.mjs';
import { createAscend910bStdioClient } from './stdio.mjs';
import { FRAMING } from './framing.mjs';
import { fail } from './protocol.mjs';

// PuTTY 0.80 uses -loghost for the sharing key before opening a transport.
// Keep that exact bastion identity but make the raw endpoint loopback port 0.
// A vanished upstream hits a fixed exit-only proxy; even a configured proxy
// exclusion can only hit unusable loopback:0, never the bastion or authentication.
// No saved profile, hostkey or authentication setting is changed.
export const DENY_NEW_CONNECTION = 'cmd.exe /d /c exit 125';
export const SHARED_ONLY_ENDPOINT = '127.0.0.1';
const shellWord = value => "'" + String(value).replaceAll("'", "'\\''") + "'";
const executable = value => {
  if (typeof value !== 'string' || !/^\/[A-Za-z0-9_./-]+$/.test(value) || path.posix.normalize(value) !== value)
    throw new TypeError('An actually observed absolute Linux executable path is required.');
  return value;
};
const hash = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
export const sharedConnectionArgs = connection => {
  const { plinkPath, host, port, jmsUser, assetUser, assetIp } = connection || {};
  if (!/^[A-Za-z]:[\\/].*plink\.exe$/i.test(plinkPath || '') || !/^[a-zA-Z0-9.-]+$/.test(host || '')
    || !Number.isInteger(port) || port < 1 || port > 65535
    || ![jmsUser,assetUser].every(x=>/^[A-Za-z0-9_.-]+$/.test(x || ''))
    || !/^\d{1,3}(?:\.\d{1,3}){3}$/.test(assetIp || '') || assetIp.split('.').some(v=>+v>255))
    throw new TypeError('Explicit nonsecret Plink/bastion/direct-asset fields required.');
  return ['-ssh','-P','0','-loghost',host+':'+port,'-l',jmsUser+'@'+assetUser+'@'+assetIp,'-batch','-a','-x','-noagent',
    '-T','-share','-proxycmd',DENY_NEW_CONNECTION];
};
const collect = (child, input, timeoutMs = 15000, maxBytes = 65536) => new Promise((resolve,reject) => {
  const out=[],err=[]; let size=0,done=false;
  const finish = (error,value) => { if(done)return; done=true; clearTimeout(timer); if(error){child.kill();reject(error);}else resolve(value); };
  const timer=setTimeout(()=>finish(fail('ASCEND_SSH_PROBE_TIMEOUT','Channel probe timed out.')),timeoutMs);
  child.once('error',()=>finish(fail('ASCEND_SSH_UNAVAILABLE','Plink could not start.')));
  for(const [stream,chunks] of [[child.stdout,out],[child.stderr,err]]) {
    stream.on('data',b=>{size+=b.length;if(size>maxBytes)finish(fail('ASCEND_SSH_OUTPUT_LIMIT','Channel probe output exceeded limit.'));else chunks.push(Buffer.from(b));});
    stream.on('error',()=>finish(fail('ASCEND_SSH_UNAVAILABLE','Probe pipe failed.')));
  }
  child.stdin.on('error',()=>{}); // close/exit status below remains authoritative for this probe.
  child.once('close',(code,signal)=>finish(null,{code,signal,stdout:Buffer.concat(out),stderr:Buffer.concat(err)}));
  child.stdin.end(input);
});

export const readPuttyDefaults = () => new Promise((resolve,reject) => {
  // Whitelisted read-only settings, no hostkey, password, keyfile or session dump.
  const script = "$ErrorActionPreference='Stop'; $s=[Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Software\\SimonTatham\\PuTTY\\Sessions'); $d=$null; $t=$null; try { if($s){$d=$s.OpenSubKey('Default%20Settings');$t=$s.OpenSubKey('127.0.0.1')}; @{forwardingsPresent=([bool]($d -and [string]$d.GetValue('PortForwardings',''))); loggingEnabled=([bool]($d -and [int]$d.GetValue('LogType',0) -ne 0)); rawTargetSessionPresent=([bool]$t)} | ConvertTo-Json -Compress } finally {if($t){$t.Dispose()};if($d){$d.Dispose()};if($s){$s.Dispose()}}";
  execFile('powershell.exe',['-NoProfile','-NonInteractive','-Command',script],
    {windowsHide:true,timeout:5000,maxBuffer:4096},(error,stdout)=>{
      if(error)return reject(fail('ASCEND_PUTTY_DEFAULTS_UNVERIFIED','Cannot verify forwarding/logging defaults; no connection attempted.'));
      try{resolve(JSON.parse(stdout));}catch{reject(fail('ASCEND_PUTTY_DEFAULTS_UNVERIFIED','Invalid defaults inspection.'));}
    });
});
const assertDefaults = value => {
  if (!value || ['forwardingsPresent','loggingEnabled','rawTargetSessionPresent'].some(k=>value[k]!==false))
    throw fail('ASCEND_PUTTY_DEFAULTS_UNSAFE','Existing defaults can open forwarding/log files or replace the raw target; settings were not changed.');
};

const sharedProcess = async ({ connection, command, spawnImpl = spawn, readDefaults = readPuttyDefaults }) => {
  assertDefaults(await readDefaults());
  const args=sharedConnectionArgs(connection);
  const options={shell:false,windowsHide:true,stdio:['pipe','pipe','pipe']};
  const check=await collect(spawnImpl(connection.plinkPath,[...args,'-shareexists',SHARED_ONLY_ENDPOINT],options),Buffer.alloc(0));
  if(check.code!==0 || check.signal) throw fail('ASCEND_SSH_SHARED_CONNECTION_MISSING','No matching shared upstream; login remains a user action. No new authentication attempted.');
  assertDefaults(await readDefaults());
  return spawnImpl(connection.plinkPath,[...args,SHARED_ONLY_ENDPOINT,command],options);
};
export const buildWorkerCommand = ({ deployment, nodeExecutable, configDigest, inspectionDigest }) => {
  const config=validateDeploymentConfig(deployment), p=deploymentPaths(config);
  if(config.transport.kind!=='ssh-exec-stdio' || config.transport.state!=='confirmed')
    throw fail('ASCEND_REMOTE_TRANSPORT_UNVERIFIED','Worker launch requires the inspected stdio route.');
  for(const value of [configDigest,inspectionDigest]) if(!/^sha256:[a-f0-9]{64}$/.test(value || '')) throw new TypeError('Pinned config/inspection digests required.');
  return ['docker','exec','-i','--user',String(config.uid),'--workdir',p.work,config.container.id,
    executable(nodeExecutable),p.source+'/client-runtime/ascend910b-remote/serve.mjs','--stdio',
    p.control+'/deployment.json',configDigest,p.control+'/inspection.json',inspectionDigest].map(shellWord).join(' ');
};
export const connectSharedStdio = async ({ connection, deployment, nodeExecutable, configDigest, inspectionDigest, spawnImpl = spawn, readDefaults = readPuttyDefaults, timeoutMs = 30000 }) => {
  const command=buildWorkerCommand({deployment,nodeExecutable,configDigest,inspectionDigest});
  const child=await sharedProcess({connection,command,spawnImpl,readDefaults});
  return createAscend910bStdioClient({workerId:deployment.workerId,controllerId:deployment.controllerId,
    readable:child.stdout,writable:child.stdin,stderr:child.stderr,channel:child,timeoutMs,
    close:()=>{child.stdin.destroy();child.kill();}});
};
export const probeSharedStdio = async ({ connection, deployment, pythonExecutable, spawnImpl = spawn, readDefaults = readPuttyDefaults }) => {
  const config=validateDeploymentConfig(deployment);
  const code="import sys; b=sys.stdin.buffer.read(1025); sys.stdout.buffer.write(b); sys.stdout.buffer.flush(); sys.stderr.buffer.write(b'ACAGEMM_STDERR_PROBE\\n'); sys.stderr.buffer.flush(); sys.exit(23)";
  const command=['docker','exec','-i','--user',String(config.uid),config.container.id,executable(pythonExecutable),'-I','-B','-c',code].map(shellWord).join(' ');
  const channels=[];
  for(let i=0;i<2;i++){
    const sent=Buffer.from([65,67,65,71,69,77,77,0,255,10,i]);
    const child=await sharedProcess({connection,command,spawnImpl,readDefaults});
    const result=await collect(child,sent);
    if(result.code!==23 || result.signal || !result.stdout.equals(sent) || !result.stderr.equals(Buffer.from('ACAGEMM_STDERR_PROBE\n')))
      throw fail('ASCEND_SSH_CHANNEL_UNVERIFIED','Exact stdin/stdout, separate stderr or nonzero exit propagation failed.');
    channels.push({exitCode:23,stdoutDigest:hash(result.stdout),stderrDigest:hash(result.stderr)});
  }
  const receipt={schema:'operator-studio.ascend-stdio-probe/v1',observedAt:new Date().toISOString(),
    host:connection.host,port:connection.port,assetIp:connection.assetIp,assetUser:connection.assetUser,
    containerId:config.container.id,channels,ready:false,deviceProbed:false,liveHardware:false,publishable:false};
  return {receipt,transport:{kind:'ssh-exec-stdio',verified:true,containerId:config.container.id,framing:FRAMING,
    stdinRoundTrip:true,stderrSeparate:true,nonzeroExit:true,twoChannels:true,shareOnly:true,
    receiptDigest:hash(JSON.stringify(receipt))}};
};
