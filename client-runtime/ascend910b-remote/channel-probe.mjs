import { readFile } from 'node:fs/promises';
import { probeSharedStdio } from './putty-stdio.mjs';
// Explicit user invocation only. Reads nonsecret files; writes a JSON receipt to
// stdout. It does not install a profile, trust a hostkey or start a worker/NPU.
const [connectionFile,deploymentFile,pythonExecutable,...extra]=process.argv.slice(2);
if(!connectionFile || !deploymentFile || !pythonExecutable || extra.length) {
  process.stderr.write('Usage: node channel-probe.mjs CONNECTION_JSON DEPLOYMENT_JSON OBSERVED_LINUX_PYTHON_PATH\n');
  process.exitCode=1;
} else {
  try {
    const connection=JSON.parse(await readFile(connectionFile,'utf8'));
    const deployment=JSON.parse(await readFile(deploymentFile,'utf8'));
    const result=await probeSharedStdio({connection,deployment,pythonExecutable});
    process.stdout.write(JSON.stringify(result,null,2)+'\n');
  } catch(error) {
    process.stderr.write(JSON.stringify({code:error.code || 'ASCEND_SSH_PROBE_BLOCKED',message:error.message,ready:false})+'\n');
    process.exitCode=1;
  }
}
