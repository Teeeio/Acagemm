import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { normalizeExecutionSettings } from './execution-settings.mjs';
import { resolvePythonExecutable } from './platform-runtime.mjs';

const execute = promisify(execFile), LIMIT = 128 * 1024;
const PACKAGE_NAMES = ['torch', 'flash-attn', 'flashinfer-python', 'liger-kernel', 'nvidia-cutlass', 'nvidia-cutlass-dsl', 'torch-npu', 'triton-ascend'];
// Fixed CPU metadata reader: importing either framework would initialize native
// libraries and is deliberately excluded from this inspection capability.
const SCRIPT = `import sys,json,platform,pathlib,ast,shutil,os,importlib.util as u,importlib.metadata as m
packages={}
for name in ${JSON.stringify(PACKAGE_NAMES)}:
 try: packages[name]=m.version(name)
 except m.PackageNotFoundError: packages[name]=None
def spec(name):
 try: return u.find_spec(name)
 except (ImportError,ValueError,AttributeError): return None
def distribution(names):
 for name in names:
  try: return m.distribution(name)
  except m.PackageNotFoundError: pass
 return None
ts=spec('torch'); td=distribution(['torch']); tv=None; cuda=None; metadata_error=None
if ts and ts.submodule_search_locations:
 try:
  p=pathlib.Path(next(iter(ts.submodule_search_locations)))/'version.py'
  if p.stat().st_size>65536: raise ValueError('bounded metadata')
  tree=ast.parse(p.read_text(encoding='utf-8'))
  values={}
  for node in tree.body:
   if isinstance(node,ast.Assign): targets=node.targets; value=node.value
   elif isinstance(node,ast.AnnAssign): targets=[node.target]; value=node.value
   else: continue
   for target in targets:
    if isinstance(target,ast.Name) and target.id in ('__version__','cuda'):
     try: values[target.id]=ast.literal_eval(value)
     except (ValueError,TypeError): pass
  tv=values.get('__version__'); cuda=values.get('cuda')
  if 'cuda' not in values: metadata_error={'code':'EXECUTION_TORCH_METADATA_UNREADABLE','message':'PyTorch version metadata is incomplete.'}
 except (OSError,ValueError,SyntaxError,UnicodeError): metadata_error={'code':'EXECUTION_TORCH_METADATA_UNREADABLE','message':'PyTorch version metadata could not be read.'}
tr=spec('triton'); trd=distribution(['triton','triton-windows'])
required=['triton/__init__.py','triton/runtime/jit.py','triton/compiler/compiler.py','triton/backends/nvidia/driver.py']
files={name:bool(trd and pathlib.Path(trd.locate_file(name)).is_file()) for name in required}
cc=shutil.which(os.environ['CC']) if os.environ.get('CC') else None
cc=cc or shutil.which('gcc') or shutil.which('cc')
print(json.dumps({'pythonExecutable':sys.executable,'pythonVersion':platform.python_version(),
 'torch':{'installed':bool(ts and td),'version':tv or (td.version if td else None),'cudaVersion':cuda if isinstance(cuda,str) else None,'cudaBuild':bool(isinstance(cuda,str) and cuda)},
 'triton':{'installed':bool(tr and trd and all(files.values())),'version':trd.version if trd else None,'findSpec':bool(tr),'requiredFiles':files},
 'compiler':{'available':bool(cc),'path':cc},'packages':packages,'metadataOnly':True,'error':metadata_error}))`;

const failure = (pythonExecutable, code, message) => ({ pythonExecutable, pythonVersion: null,
  torch: { installed: false, version: null, cudaVersion: null, cudaBuild: false },
  triton: { installed: false, version: null, findSpec: false, requiredFiles: {} },
  packages: Object.fromEntries(PACKAGE_NAMES.map(name => [name, null])),
  compiler: { available: false, path: null }, metadataOnly: true, error: { code, message } });
const text = value => value === null || typeof value === 'string' && value.length <= 4096 && !/[\u0000-\u001f]/u.test(value);
const canonicalFile = async candidate => {
  try {
    const resolved = await realpath(candidate), info = await stat(resolved);
    return info.isFile() ? resolved : null;
  } catch { return null; }
};
const childEnvironment = environment => {
  const allowed = new Set(['PATH', 'SYSTEMROOT', 'WINDIR', 'PROGRAMFILES', 'TEMP', 'TMP', 'CC']);
  return Object.fromEntries(Object.entries(environment).filter(([name, value]) => allowed.has(name.toUpperCase())
    && typeof value === 'string' && !/[\r\n\0]/u.test(value)));
};

export const createExecutionEnvironmentInspector = ({ rootDir, environment = process.env, run } = {}) => {
  const root = path.resolve(rootDir || process.cwd());
  const invoke = run || ((command, args, options) => execute(command, args, options));
  if (typeof invoke !== 'function') throw new TypeError('Execution inspection requires a process port.');
  const discover = async ({ pythonExecutable = '' } = {}) => {
    const candidates = [];
    const add = (label, candidate) => { if (typeof candidate === 'string' && candidate && candidates.length < 160) candidates.push({ label, candidate }); };
    add('当前选择', pythonExecutable);
    add('当前环境 OPERATOR_GPU_PYTHON', environment.OPERATOR_GPU_PYTHON);
    add('当前环境 PYTHON', environment.PYTHON);
    const bin = process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python'];
    for (const [label, prefix] of [['VIRTUAL_ENV', environment.VIRTUAL_ENV], ['CONDA_PREFIX', environment.CONDA_PREFIX]]) {
      if (prefix) {
        add(label, path.join(prefix, ...bin));
        if (process.platform === 'win32') add(label, path.join(prefix, 'python.exe'));
      }
    }
    let directory = root;
    for (let depth = 0; depth <= 3; depth++) {
      for (const name of ['.gpu-venv', '.venv', 'venv']) add(`${depth ? '上级' + depth : '项目'} ${name}`, path.join(directory, name, ...bin));
      const parent = path.dirname(directory); if (parent === directory) break; directory = parent;
    }
    const pathValue = environment.PATH || environment.Path || Object.entries(environment).find(([key]) => key.toUpperCase() === 'PATH')?.[1] || '';
    for (const entry of pathValue.split(path.delimiter).slice(0, 64)) {
      if (!entry || !path.isAbsolute(entry)) continue;
      for (const name of process.platform === 'win32' ? ['python.exe', 'python3.exe'] : ['python3', 'python']) add('PATH', path.join(entry, name));
    }
    const result = [], seen = new Set();
    for (const { label, candidate } of candidates) {
      try { normalizeExecutionSettings({ backendId: 'generate-only', pythonExecutable: candidate }); } catch { continue; }
      const resolved = await canonicalFile(candidate); if (!resolved) continue;
      const key = process.platform === 'win32' ? resolved.toLowerCase() : resolved;
      if (!seen.has(key)) { seen.add(key); result.push({ label, pythonExecutable: resolved }); }
    }
    return result;
  };
  const inspect = async ({ pythonExecutable = '' } = {}) => {
    try { normalizeExecutionSettings({ backendId: 'generate-only', pythonExecutable }); }
    catch { return failure('', 'EXECUTION_PYTHON_PATH_INVALID', '请选择独立的绝对 Python 可执行文件路径。'); }
    let python = pythonExecutable;
    if (!python) {
      // Inspect the exact automatic interpreter used by the runner/Doctor.
      // Discovery candidates (including ancestor CUDA venvs) are suggestions
      // only; selecting one requires an explicit saved Python path.
      python = resolvePythonExecutable({ rootDir: root, env: environment });
    }
    if (!run && path.isAbsolute(python)) {
      const file = await canonicalFile(python);
      if (!file) return failure(python, 'EXECUTION_PYTHON_UNAVAILABLE', '指定的 Python 可执行文件不存在或不可读取。');
      python = file;
    }
    try {
      const result = await invoke(python, ['-I', '-B', '-c', SCRIPT], { encoding: 'utf8', timeout: 5000, maxBuffer: LIMIT,
        windowsHide: true, shell: false, cwd: root, env: childEnvironment(environment) });
      if (result?.exitCode !== undefined && result.exitCode !== 0 || typeof result?.code === 'number' && result.code !== 0) throw new Error('failed');
      const stdout = typeof result === 'string' ? result : result?.stdout;
      if (typeof stdout !== 'string' || Buffer.byteLength(stdout, 'utf8') > LIMIT) throw new Error('invalid');
      const value = JSON.parse(stdout.trim());
      if (!value || typeof value !== 'object' || !text(value.pythonExecutable) || !value.pythonExecutable || !text(value.pythonVersion)
        || !value.torch || typeof value.torch.installed !== 'boolean' || typeof value.torch.cudaBuild !== 'boolean'
        || !text(value.torch.version) || !text(value.torch.cudaVersion) || !value.triton || typeof value.triton.installed !== 'boolean'
        || !text(value.triton.version) || !value.compiler || typeof value.compiler.available !== 'boolean' || !text(value.compiler.path)
        || value.metadataOnly !== true
        || value.packages !== undefined && (!value.packages || typeof value.packages !== 'object' || Array.isArray(value.packages)
          || PACKAGE_NAMES.some(name => value.packages[name] !== undefined && !text(value.packages[name])))) throw new Error('invalid');
      const knownError = value.error?.code === 'EXECUTION_TORCH_METADATA_UNREADABLE'
        ? { code: 'EXECUTION_TORCH_METADATA_UNREADABLE', message: 'PyTorch 版本元数据无法完整读取，不能确认 CUDA 构建。' } : null;
      return { pythonExecutable: value.pythonExecutable, pythonVersion: value.pythonVersion,
        torch: { installed: value.torch.installed, version: value.torch.version, cudaVersion: value.torch.cudaVersion,
          cudaBuild: value.torch.installed && value.torch.cudaBuild && Boolean(value.torch.cudaVersion) },
        triton: { installed: value.triton.installed, version: value.triton.version, findSpec: value.triton.findSpec === true,
          requiredFiles: value.triton.requiredFiles && typeof value.triton.requiredFiles === 'object' && !Array.isArray(value.triton.requiredFiles)
            ? Object.fromEntries(Object.entries(value.triton.requiredFiles).filter(([key, entry]) => key.length < 256 && typeof entry === 'boolean')) : {} },
        compiler: { available: value.compiler.available, path: value.compiler.path },
        packages: Object.fromEntries(PACKAGE_NAMES.map(name => [name, value.packages?.[name] ?? null])), metadataOnly: true, error: knownError };
    } catch (error) {
      const timedOut = error?.killed || error?.code === 'ETIMEDOUT' || error?.code === 'ABORT_ERR';
      return failure(python, timedOut ? 'EXECUTION_INSPECTION_TIMEOUT' : 'EXECUTION_INSPECTION_FAILED',
        timedOut ? 'Python 元数据检查超时。' : 'Python 元数据检查失败，请核对可执行文件和环境。');
    }
  };
  const detectDevice = async () => {
    const unavailable = reason => ({ available: false, devices: [], reason, metadataOnly: true });
    const systemRoot = environment.SystemRoot || environment.SYSTEMROOT || environment.WINDIR || 'C:/Windows';
    const executable = process.platform === 'win32' ? path.join(systemRoot, 'System32', 'nvidia-smi.exe') : 'nvidia-smi';
    try {
      const result = await invoke(executable, ['--query-gpu=name,driver_version', '--format=csv,noheader'], {
        encoding: 'utf8', timeout: 5000, maxBuffer: LIMIT, windowsHide: true, shell: false, cwd: root, env: childEnvironment(environment) });
      if (result?.exitCode !== undefined && result.exitCode !== 0 || typeof result?.code === 'number' && result.code !== 0) throw new Error('failed');
      const stdout = typeof result === 'string' ? result : result?.stdout;
      if (typeof stdout !== 'string' || Buffer.byteLength(stdout, 'utf8') > LIMIT) throw new Error('invalid');
      if (!stdout.trim()) return unavailable('未检测到 NVIDIA GPU 设备。');
      const devices = stdout.trim().split(/\r?\n/u).map(line => {
        const fields = line.split(',').map(value => value.trim());
        if (fields.length !== 2 || !fields[0] || fields[0].length > 256 || !text(fields[0])
          || !/^\d+(?:\.\d+){1,3}$/u.test(fields[1])) throw new Error('invalid');
        return { name: fields[0], driverVersion: fields[1] };
      });
      return { available: true, devices, reason: null, metadataOnly: true };
    } catch (error) {
      const timedOut = error?.killed || error?.code === 'ETIMEDOUT' || error?.code === 'ABORT_ERR';
      return unavailable(timedOut ? 'NVIDIA 驱动元数据检查超时。' : '无法读取 NVIDIA 驱动或设备；请检查本机 NVIDIA 驱动。');
    }
  };
  return Object.freeze({ inspect, discover, detectDevice });
};
