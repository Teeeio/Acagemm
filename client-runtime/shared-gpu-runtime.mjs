import { createHash, randomUUID } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { canonicalJson } from './execution-package-contract.mjs';
import { resolvePythonExecutable } from './platform-runtime.mjs';

const execFileAsync = promisify(execFile);
const SHARED_GPU_ENVIRONMENT_ID = 'local-shared-gpu';
const SHARED_GPU_TARGET = Object.freeze({ platform: 'nvidia-cuda', device: 'gpu' });

const digest = (value) => 'sha256:' + createHash('sha256')
  .update(canonicalJson(value))
  .digest('hex');

const positiveTimeout = (value) => {
  const timeoutMs = Number(value ?? 5000);
  if (!Number.isFinite(timeoutMs) || timeoutMs <= 0 || timeoutMs > 30000) {
    throw Object.assign(new Error('GPU probe timeout must be between 1 and 30000 ms.'), { code: 'GPU_PROBE_TIMEOUT_INVALID', status: 422 });
  }
  return timeoutMs;
};

const parseNvidiaSmi = (stdout) => {
  const [first] = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
  if (!first) throw Object.assign(new Error('nvidia-smi returned no GPU.'), { code: 'GPU_DEVICE_UNAVAILABLE', status: 503 });
  const [name, driver, memoryMiB] = first.split(',').map((value) => value.trim());
  if (!name || !driver) throw Object.assign(new Error('nvidia-smi returned an invalid GPU record.'), { code: 'GPU_PROBE_INVALID', status: 502 });
  return { name, driver, memoryMiB: Number.isFinite(Number(memoryMiB)) ? Number(memoryMiB) : null };
};

const parseNvcc = (stdout) => {
  const match = String(stdout || '').match(/release\s+([0-9.]+)/i);
  if (!match) throw Object.assign(new Error('nvcc version could not be detected.'), { code: 'GPU_TOOLCHAIN_UNAVAILABLE', status: 503 });
  return match[1];
};

const parsePythonRuntime = (stdout) => {
  try {
    const value = JSON.parse(String(stdout || '').trim());
    return {
      executable: value.executable || null,
      framework: value.framework || null,
      frameworkVersion: value.frameworkVersion || null,
      cudaAvailable: value.cudaAvailable === true,
      deviceName: value.deviceName || null,
    };
  } catch {
    return { executable: null, framework: null, frameworkVersion: null, cudaAvailable: false, deviceName: null };
  }
};

const defaultRun = async (command, args, options) => execFileAsync(command, args, {
  windowsHide: true, maxBuffer: 1024 * 1024, ...options,
});

const qualificationError = (code, message, details = {}) => Object.assign(new Error(message), { code, status: 503, retryable: false, details });
const qualificationDeadline = (deadline, timeoutMs) => {
  const limit = positiveTimeout(timeoutMs ?? 30000);
  const at = Date.now();
  const remaining = deadline == null ? limit : Date.parse(deadline) - at;
  if (!Number.isFinite(remaining) || remaining < 1) throw qualificationError('GPU_QUALIFICATION_TIMEOUT', 'The original target qualification deadline expired.');
  return new Date(at + Math.min(limit, remaining)).toISOString();
};

// CPU metadata only: no torch/triton import, device query or package installation.
// This fingerprint lets an unchanged, unexpired qualification be reused without
// letting a PyTorch cache or changed interpreter/runtime source qualify Triton.
export const readSharedGpuQualificationInputs = async ({ rootDir, python = resolvePythonExecutable(), run = defaultRun,
  timeoutMs = 30000, signal, deadline } = {}) => {
  const until = qualificationDeadline(deadline, timeoutMs);
  const script = `import sys,os,json,platform,hashlib,pathlib,shutil,importlib.metadata as m
def identity(p):
 p=pathlib.Path(p).resolve(); return {'path':str(p),'sha256':'sha256:'+hashlib.sha256(p.read_bytes()).hexdigest()}
packages={}
for name,files in [('torch',['torch/__init__.py']),('triton',['triton/__init__.py','triton/runtime/jit.py','triton/compiler/compiler.py','triton/backends/nvidia/driver.py'])]:
 try:
  d=m.distribution(name); packages[name]={'version':d.version,'files':[identity(d.locate_file(f)) for f in files]}
 except (m.PackageNotFoundError,OSError): packages[name]=None
c=shutil.which(os.environ['CC']) if os.environ.get('CC') else (shutil.which('gcc') or shutil.which('cc'))
print(json.dumps({'python':identity(sys.executable),'pythonVersion':platform.python_version(),'platform':platform.system(),'machine':platform.machine(),'packages':packages,'compiler':identity(c) if c else None,'deviceSelection':{k:os.environ.get(k) for k in ('CUDA_VISIBLE_DEVICES','CUDA_DEVICE_ORDER')}}))`;
  const result = await run(python, ['-I', '-B', '-c', script], { encoding: 'utf8', timeout: Math.max(1, Date.parse(until) - Date.now()), signal, maxBuffer: 1024 * 1024 });
  let metadata;
  try { metadata = JSON.parse(String(result.stdout).trim()); } catch { throw qualificationError('GPU_QUALIFICATION_INPUTS_INVALID', 'Qualification metadata was not valid JSON.'); }
  const runnerPath = path.join(rootDir, 'tools', 'local-shared-gpu-runner.py');
  const witnessPath = path.join(rootDir, 'tools', 'metax-c500', 'reproducibility.py');
  const [runner, witness] = await Promise.all([readFile(runnerPath), readFile(witnessPath)]);
  qualificationDeadline(until, timeoutMs);
  if (signal?.aborted) throw qualificationError('GPU_QUALIFICATION_CANCELLED', 'Qualification was cancelled.');
  return { ...metadata, runnerPath,
    runnerDigest: 'sha256:' + createHash('sha256').update(runner).digest('hex'),
    witnessDigest: 'sha256:' + createHash('sha256').update(witness).digest('hex') };
};

// Only a fixed repository-owned probe is executable here. Caller-supplied
// source, installed-package metadata and stdout "ready" cannot grant admission.
export const qualifySharedGpuImplementation = async ({ implementationLanguage, inputs, baseProbe, rootDir,
  python = resolvePythonExecutable(), execute, inspect, environment = process.env, timeoutMs = 30000, signal, deadline } = {}) => {
  if (environment.OPERATOR_HARDWARE_DISABLED === '1') throw qualificationError('GPU_QUALIFICATION_HARDWARE_DISABLED', 'Hardware qualification is disabled before target creation.');
  if (implementationLanguage !== 'triton') throw qualificationError('GPU_IMPLEMENTATION_QUALIFICATION_UNSUPPORTED', 'No fixed weak probe is implemented for this language.');
  if (typeof execute !== 'function' || typeof inspect !== 'function') throw qualificationError('GPU_QUALIFICATION_SUPERVISOR_REQUIRED', 'The existing owned supervisor and receipt inspector are required.');
  if (!inputs?.packages?.torch || !inputs?.packages?.triton || !inputs.compiler
    || baseProbe && baseProbe.capabilities?.pythonRuntime?.cudaAvailable !== true) throw qualificationError('GPU_TRITON_DEPENDENCY_UNAVAILABLE', 'Triton qualification requires the exact CUDA Python, Triton and host compiler.');
  const until = qualificationDeadline(deadline, timeoutMs);
  const binding = { executionKind: 'target-qualification', qualificationId: randomUUID(), qualificationInputDigest: digest(inputs),
    environmentId: SHARED_GPU_ENVIRONMENT_ID, implementationLanguage };
  const result = await execute({ ...binding, root: rootDir, deadline: until, signal,
    command: { executable: python, argv: ['-I', '-B', inputs.runnerPath, '--qualify-triton'] } });
  const original = await inspect(binding);
  qualificationDeadline(until, timeoutMs);
  const report = result?.qualification;
  const same = (value, expected) => canonicalJson(value ?? null) === canonicalJson(expected ?? null);
  const executionBound = Object.entries(binding).every(([key, value]) => result?.[key] === value && original?.[key] === value);
  const released = executionBound && result?.resourceRelease?.confirmed === true && original?.resourceRelease?.confirmed === true
    && typeof original.resourceRelease.evidenceRef === 'string' && original.resourceRelease.evidenceRef.trim().length > 0
    && /^sha256:[a-f0-9]{64}$/.test(original.resourceRelease.receiptDigest || '')
    && result.resourceRelease.evidenceRef === original.resourceRelease.evidenceRef
    && result.resourceRelease.receiptDigest === original.resourceRelease.receiptDigest;
  const bound = executionBound && same(report?.binding, binding);
  const valid = result?.status === 'completed' && original?.status === 'completed' && released && bound
    && report?.schemaVersion === 'operator-studio.shared-gpu-implementation-qualification/v1'
    && report.status === 'ready' && report.probeOnly === true && report.publishable === false
    && report.implementationLanguage === implementationLanguage && report.deviceProbed === true
    && report.synchronized === true && report.outputChecked === true
    && report.pythonExecutable === inputs.python.path && report.versions?.python === inputs.pythonVersion
    && report.versions?.torch === inputs.packages.torch.version && report.versions?.triton === inputs.packages.triton.version
    && report.compilerExecutable === inputs.compiler.path
    && typeof report.device?.name === 'string' && Boolean(report.device.name) && typeof report.device?.driver === 'string' && Boolean(report.device.driver)
    && (!baseProbe || report.device.name === baseProbe.capabilities.gpu.name && report.device.driver === baseProbe.capabilities.gpu.driver)
    && Array.isArray(report.loads) && report.loads.length > 0 && Array.isArray(report.launches) && report.launches.length > 0
    && report.loads.every(load => /^sha256:[a-f0-9]{64}$/.test(load.binarySha256 || '') && load.binaryBytes > 0 && typeof load.function === 'string' && load.function !== '0')
    && report.launches.every(launch => launch.entered === true && launch.exited === true
      && report.loads.some(load => load.loadId === launch.loadId && load.function === launch.function))
    && !['benchmark', 'verdict', 'gate', 'correctness', 'speedup'].some(key => Object.hasOwn(report, key));
  if (!valid) throw Object.assign(qualificationError('GPU_IMPLEMENTATION_UNQUALIFIED', 'The fixed language probe lacks matching execution, output or original release evidence.', {
    implementationLanguage, supervisedStatus: result?.status || null,
    cause: report?.error ? { code: String(report.error.code || '').slice(0, 128), message: String(report.error.message || '').slice(0, 2000) } : null,
  }), { resourceRelease: released ? structuredClone(original.resourceRelease)
    : { confirmed: false, reason: 'Matching original qualification release evidence was not confirmed.' } });
  return { ...report, qualificationInputDigest: binding.qualificationInputDigest, resourceRelease: structuredClone(original.resourceRelease) };
};

// Read-only capability probe. It never labels an arbitrary Python process as a
// GPU adapter and never changes the host runtime or installs dependencies.
export const probeSharedGpuRuntime = async ({
  run = defaultRun,
  nvidiaSmi = process.env.OPERATOR_GPU_NVIDIA_SMI || 'nvidia-smi',
  nvcc = process.env.OPERATOR_GPU_NVCC || 'nvcc',
  python = resolvePythonExecutable(),
  // Python/Torch GPU operators only need a visible device and CUDA-capable
  // framework. CUDA compiler availability is required by compile-time
  // adapters, not by this shared Python adapter.
  requireCudaToolkit = true,
  timeoutMs = 5000,
  signal,
  deadline,
} = {}) => {
  const timeout = positiveTimeout(timeoutMs);
  const commandOptions = () => {
    if (signal?.aborted) throw Object.assign(new Error('GPU probe was cancelled.'), { code: 'GPU_PROBE_CANCELLED', status: 503 });
    const remaining = deadline == null ? timeout : Date.parse(deadline) - Date.now();
    if (!Number.isFinite(remaining) || remaining < 1) throw Object.assign(new Error('GPU probe deadline expired or is invalid.'), { code: 'GPU_PROBE_TIMEOUT', status: 503 });
    return { timeout: Math.min(timeout, remaining), encoding: 'utf8', signal };
  };
  commandOptions();
  let gpu;
  let cudaToolkit = null;
  try {
    const result = await run(nvidiaSmi, ['--query-gpu=name,driver_version,memory.total', '--format=csv,noheader,nounits'], commandOptions());
    commandOptions();
    gpu = parseNvidiaSmi(result.stdout);
  } catch (error) {
    commandOptions();
    if (error?.code === 'GPU_DEVICE_UNAVAILABLE' || error?.code === 'GPU_PROBE_INVALID') throw error;
    throw Object.assign(new Error('No usable NVIDIA GPU was detected.'), { code: 'GPU_DEVICE_UNAVAILABLE', status: 503, cause: error });
  }
  try {
    const result = await run(nvcc, ['--version'], commandOptions());
    commandOptions();
    cudaToolkit = parseNvcc(result.stdout);
  } catch (error) {
    commandOptions();
    if (requireCudaToolkit) throw Object.assign(new Error('CUDA toolkit is unavailable for the shared GPU adapter.'), { code: 'GPU_TOOLCHAIN_UNAVAILABLE', status: 503, cause: error });
  }
  let pythonRuntime = parsePythonRuntime('{}');
  try {
    const result = await run(python, ['-c', "import json,sys\ntry:\n import torch\n print(json.dumps({'executable':sys.executable,'framework':'torch','frameworkVersion':torch.__version__,'cudaAvailable':bool(torch.cuda.is_available()),'deviceName':torch.cuda.get_device_name(0) if torch.cuda.is_available() else None}))\nexcept Exception:\n print(json.dumps({'executable':sys.executable,'cudaAvailable':False}))"], commandOptions());
    commandOptions();
    pythonRuntime = parsePythonRuntime(result.stdout);
  } catch {
    commandOptions();
    // A CUDA toolkit can still support non-Python adapters; Python capability
    // is reported as unavailable instead of making the whole probe hang/fail.
  }
  commandOptions();
  const capabilities = {
    gpu, cudaToolkit, cudaCompiler: { available: Boolean(cudaToolkit), version: cudaToolkit }, pythonRuntime,
    target: SHARED_GPU_TARGET,
    executionMode: 'shared-host-gpu',
    isolation: { kind: 'shared-host-gpu', enforced: false },
    policy: { allowSharedHostGpu: true, packageBoundary: 'adapter-enforced' },
  };
  return {
    environment: {
      id: SHARED_GPU_ENVIRONMENT_ID,
      digest: digest(capabilities),
      target: SHARED_GPU_TARGET,
      isolation: capabilities.isolation,
      policy: capabilities.policy,
    },
    capabilities,
  };
};

export { SHARED_GPU_ENVIRONMENT_ID, SHARED_GPU_TARGET, parseNvidiaSmi, parseNvcc, parsePythonRuntime };
