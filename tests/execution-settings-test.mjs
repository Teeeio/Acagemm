import assert from 'node:assert/strict';
import test from 'node:test';
import { mkdtemp, mkdir, readFile, writeFile, readdir, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { normalizeExecutionSettings, executionSettingsFromEnvironment, applyExecutionSettingsEnvironment, executionSettingsDisabledReason } from '../client-runtime/execution-settings.mjs';
import { createExecutionSettingsStore, resolveExecutionSettingsLaunch } from '../client-runtime/execution-settings-store.mjs';
import { createExecutionEnvironmentInspector } from '../client-runtime/execution-environment-inspector.mjs';

const automatic = { backendId: 'generate-only', pythonExecutable: '' };
const python = process.platform === 'win32' ? 'F:\\Python312\\python.exe' : '/usr/bin/python3';
const gpu = { backendId: 'local-shared-gpu', pythonExecutable: python };
const fixture = async operation => {
  const parent = path.resolve(tmpdir()), directory = await mkdtemp(path.join(parent, 'operator-execution-settings-'));
  try { await operation(directory); }
  finally {
    assert.equal(path.dirname(path.resolve(directory)), parent);
    assert.ok(path.basename(directory).startsWith('operator-execution-settings-'));
    await rm(directory, { recursive: true, force: true });
  }
};
const code = expected => error => error.code === expected;

test('closed nonsecret DTO accepts absolute Python executables and refuses shell parameters or unknown fields', () => {
  for (const value of [automatic, gpu, { backendId: 'generate-only', pythonExecutable: 'C:\\Program Files\\Python312\\python.exe' },
    { backendId: 'local-shared-gpu', pythonExecutable: '/opt/venv/bin/python3' }]) assert.deepEqual(normalizeExecutionSettings(value), value);
  for (const value of [null, [], {}, { ...gpu, backendId: 'cpu' }, { ...gpu, unknown: true },
    ...['python', './python.exe', 'C:python.exe', 'C:\\python.exe -I', '"C:\\python.exe"', 'C:\\python.cmd',
      'C:\\python.exe\nsecret', '/usr/bin/python3 --version', '/usr/bin/python3; echo secret', '\\\\?\\C:\\python.exe'].map(pythonExecutable => ({ ...gpu, pythonExecutable }))]) {
    assert.throws(() => normalizeExecutionSettings(value), error => code('EXECUTION_SETTINGS_INVALID')(error) && !error.message.includes('secret'));
  }
});

test('environment policy preserves hardware disable, supports auto clearing and never changes the supplied environment', () => {
  const environment = { OPERATOR_HARDWARE_DISABLED: '1', OPERATOR_TEST_BACKEND: 'local-shared-gpu', OPERATOR_GPU_PYTHON: python, PRIVATE_TOKEN: 'fixture-private' };
  const before = { ...environment };
  assert.deepEqual(executionSettingsFromEnvironment(environment), { ...automatic, pythonExecutable: python });
  assert.equal(executionSettingsFromEnvironment({ ...environment, OPERATOR_EXECUTION_BACKEND: 'local-shared-gpu' }).backendId, 'local-shared-gpu',
    'An explicit saved choice stays visible while the separate host restriction continues to block hardware.');
  assert.equal(executionSettingsFromEnvironment({ OPERATOR_TEST_BACKEND: 'local-shared-gpu' }).backendId, 'local-shared-gpu');
  assert.deepEqual(executionSettingsFromEnvironment({ OPERATOR_GPU_PYTHON: 'python3' }), automatic, 'Legacy command aliases are not saved as absolute Python selections.');
  const selected = applyExecutionSettingsEnvironment(environment, gpu);
  assert.equal(selected.OPERATOR_EXECUTION_BACKEND, 'local-shared-gpu');
  assert.equal(selected.OPERATOR_TEST_BACKEND, 'local-shared-gpu');
  assert.equal(selected.OPERATOR_HARDWARE_DISABLED, '1');
  assert.equal(selected.PRIVATE_TOKEN, environment.PRIVATE_TOKEN);
  const cleared = applyExecutionSettingsEnvironment(environment, automatic);
  assert.equal(cleared.OPERATOR_EXECUTION_BACKEND, 'generate-only');
  assert.equal(cleared.OPERATOR_TEST_BACKEND, environment.OPERATOR_TEST_BACKEND, 'Generate-only policy does not replace the existing adapter.');
  assert.equal(Object.hasOwn(cleared, 'OPERATOR_GPU_PYTHON'), false);
  assert.deepEqual(environment, before);
  assert.equal(executionSettingsDisabledReason(environment), null, 'Hardware disable remains a separate capability limit.');
});

test('atomic versioned storage rejects retained corruption and leaves no temporary file after replacement', async () => fixture(async directory => {
  const file = path.join(directory, 'settings.json'), store = createExecutionSettingsStore({ file });
  assert.equal(await store.read(), null);
  await store.write({ schemaVersion: 1, revision: 1, settings: gpu });
  assert.deepEqual(await store.read(), { schemaVersion: 1, revision: 1, settings: gpu });
  await store.write({ schemaVersion: 1, revision: 2, settings: automatic });
  assert.deepEqual(await readdir(directory), ['settings.json']);
  for (const text of ['{broken', JSON.stringify({ schemaVersion: 1, revision: -1, settings: automatic }),
    JSON.stringify({ schemaVersion: 2, revision: 1, settings: automatic }), ' '.repeat(16385)]) {
    await writeFile(file, text);
    await assert.rejects(store.read(), code('EXECUTION_SETTINGS_STORAGE_INVALID'));
    await assert.rejects(store.write({ schemaVersion: 1, revision: 3, settings: gpu }), code('EXECUTION_SETTINGS_STORAGE_INVALID'));
    assert.equal(await readFile(file, 'utf8'), text);
  }
}));

test('launch digest exists only for saved settings and includes backend, resolved Python and unchanged hardware restriction', async () => fixture(async directory => {
  const file = path.join(directory, 'settings.json'), environment = { OPERATOR_HARDWARE_DISABLED: '1', OPERATOR_TEST_BACKEND: 'local-shared-gpu' };
  const original = await resolveExecutionSettingsLaunch({ file, environment, rootDir: directory });
  assert.equal(original.environment, environment); assert.equal(original.configurationDigest, null);
  assert.equal(Object.hasOwn(environment, 'OPERATOR_EXECUTION_CONFIG_DIGEST'), false);
  await createExecutionSettingsStore({ file }).write({ schemaVersion: 1, revision: 4, settings: gpu });
  const launch = await resolveExecutionSettingsLaunch({ file, environment, rootDir: directory });
  assert.equal(launch.revision, 4); assert.deepEqual(launch.settings, gpu);
  assert.match(launch.configurationDigest, /^sha256:[a-f0-9]{64}$/u);
  assert.equal(launch.environment.OPERATOR_EXECUTION_CONFIG_DIGEST, launch.configurationDigest);
  assert.equal(launch.environment.OPERATOR_HARDWARE_DISABLED, '1');
  const enabled = await resolveExecutionSettingsLaunch({ file, environment: { ...environment, OPERATOR_HARDWARE_DISABLED: '0' }, rootDir: directory });
  assert.notEqual(enabled.configurationDigest, launch.configurationDigest);
  assert.equal((await resolveExecutionSettingsLaunch({ file, environment, rootDir: directory })).configurationDigest, launch.configurationDigest);
}));

test('simulation, attach-only, experiments and fixed non-NVIDIA launches ignore even a corrupt saved file', async () => fixture(async directory => {
  const file = path.join(directory, 'settings.json'); await writeFile(file, '{corrupt');
  for (const environment of [{ OPERATOR_SIMULATION: '1' }, { OPERATOR_LOCAL_C500_SIMULATION: '1' }, { OPERATOR_LOCAL_C500_MOCK: '1' },
    { OPERATOR_RUNTIME_MODE: 'reference-fixture' }, { OPERATOR_RUNTIME_CONNECTION_MODE: 'attach-only' },
    { OPERATOR_EXPERIMENT_ROOT: '/fixed' }, { OPERATOR_EXPERIMENT_MANIFEST_SHA256: 'fixed' },
    { OPERATOR_TEST_BACKEND: 'local-metax-c500' }, { OPERATOR_TEST_BACKEND: 'local-ascend910b' }, { OPERATOR_LOCAL_CPU: '1' },
    { OPERATOR_ASCEND_IN_CONTAINER_CONFIG: '/fixed.json' }, { OPERATOR_RETIREMENT_ONLY_CONFIG: '/fixed.json' }]) {
    assert.equal(typeof executionSettingsDisabledReason(environment), 'string');
    const result = await resolveExecutionSettingsLaunch({ file, environment, rootDir: directory });
    assert.equal(result.environment, environment); assert.equal(result.revision, 0); assert.equal(result.configurationDigest, null);
  }
}));

const metadata = cudaVersion => ({ pythonExecutable: python, pythonVersion: '3.12.0',
  torch: { installed: true, version: cudaVersion ? '2.6.0+cu124' : '2.6.0+cpu', cudaVersion, cudaBuild: Boolean(cudaVersion) },
  triton: { installed: false, version: null, findSpec: false, requiredFiles: { 'triton/runtime/jit.py': false } },
  compiler: { available: false, path: null }, metadataOnly: true, error: null });
const packageNames = ['torch', 'flash-attn', 'flashinfer-python', 'liger-kernel', 'nvidia-cutlass', 'nvidia-cutlass-dsl', 'torch-npu', 'triton-ascend'];

test('inspection uses one fixed isolated CPU script, distinguishes CPU Torch and never passes credentials to the process', async () => {
  const calls = [];
  const inspector = createExecutionEnvironmentInspector({ rootDir: process.cwd(), environment: { PATH: 'fixture-path', CC: 'gcc', API_KEY: 'fixture-private' },
    run: async (...args) => { calls.push(args); return { stdout: JSON.stringify(metadata(null)) }; } });
  const cpu = await inspector.inspect({ pythonExecutable: python });
  assert.equal(cpu.torch.cudaBuild, false); assert.equal(cpu.torch.version, '2.6.0+cpu'); assert.equal(cpu.metadataOnly, true); assert.equal(cpu.error, null);
  const [command, args, options] = calls[0];
  assert.equal(command, python); assert.deepEqual(args.slice(0, 3), ['-I', '-B', '-c']);
  assert.doesNotMatch(args[3], /(?:^|\n)(?:import\s+(?:torch|triton)\b|from\s+(?:torch|triton)\b)/u);
  assert.match(args[3], /ast\.parse/u); assert.match(args[3], /triton-windows/u);
  assert.equal(options.timeout, 5000); assert.equal(options.maxBuffer, 128 * 1024); assert.equal(options.shell, false);
  assert.equal(options.env.API_KEY, undefined); assert.equal(options.env.CC, 'gcc');
  assert.deepEqual(cpu.packages, Object.fromEntries(packageNames.map(name => [name, null])), 'Legacy metadata without inventory cannot invent dependencies.');
  const cuda = await createExecutionEnvironmentInspector({ run: async () => ({ stdout: JSON.stringify(metadata('12.4')) }) }).inspect({ pythonExecutable: python });
  assert.equal(cuda.torch.cudaBuild, true); assert.equal(cuda.triton.installed, false);
  assert.equal(Object.hasOwn(cuda, 'ready'), false, 'Metadata is not device qualification.');
});

test('open-source baseline inventory reads version metadata only and does not import provider modules', async () => {
  let script;
  const inventory = { torch: '2.6.0', 'flash-attn': '2.7.4', 'flashinfer-python': '0.2.0', 'liger-kernel': '0.5.0',
    'nvidia-cutlass': '3.8.0', 'nvidia-cutlass-dsl': null, 'torch-npu': '2.6.0', 'triton-ascend': null };
  const inspector = createExecutionEnvironmentInspector({ run: async (_command, args) => {
    script = args[3]; return { stdout: JSON.stringify({ ...metadata(null), packages: inventory }) };
  } });
  const result = await inspector.inspect({ pythonExecutable: python });
  assert.deepEqual(result.packages, inventory);
  assert.equal(result.metadataOnly, true); assert.equal(Object.hasOwn(result, 'ready'), false);
  assert.match(script, /m\.version\(name\)/u);
  assert.doesNotMatch(script, /(?:spec|find_spec)\(['"][^'"]*\.[^'"]*['"]\)/u);
  // Execute the real fixed script with stdlib-only metadata doubles. A provider
  // import or dotted find_spec fails immediately; no third-party code is loaded.
  const prefix = `import sys,importlib.metadata as md,importlib.util as iu
class ImportTripwire:
 def find_spec(self,fullname,path=None,target=None):
  if fullname.split('.')[0] in ('torch','triton','flash_attn','flashinfer','liger_kernel','cutlass','torch_npu'):
   raise AssertionError('Provider module import is forbidden')
sys.meta_path.insert(0,ImportTripwire())
versions={'torch':'2.6.0','flash-attn':'2.7.4','nvidia-cutlass-dsl':'4.0.0'}
def package_version(name):
 if name in versions: return versions[name]
 raise md.PackageNotFoundError(name)
def no_distribution(name): raise md.PackageNotFoundError(name)
def top_level_spec(name):
 if '.' in name: raise AssertionError('Dotted find_spec is forbidden')
 return None
md.version=package_version
md.distribution=no_distribution
iu.find_spec=top_level_spec
`;
  const executed = JSON.parse(execFileSync(python, ['-I', '-B', '-c', prefix + script], { encoding: 'utf8', windowsHide: true, timeout: 5000 }));
  assert.deepEqual(executed.packages, Object.fromEntries(packageNames.map(name => [name, { torch: '2.6.0', 'flash-attn': '2.7.4', 'nvidia-cutlass-dsl': '4.0.0' }[name] ?? null])));
  assert.equal(executed.torch.installed, false, 'Distribution inventory alone does not establish an installed runnable framework.');
  assert.equal(executed.metadataOnly, true);
});

test('inspection failures and malformed output remain bounded structured errors without raw stderr or environment', async () => {
  for (const result of [{ stdout: '{broken', stderr: 'fixture-private' }, { stdout: 'x'.repeat(131073) },
    { stdout: JSON.stringify(metadata('12.4')), exitCode: 1 }, { stdout: JSON.stringify({ ...metadata('12.4'), metadataOnly: false }) },
    ...[[], 'invalid', { 'flash-attn': 4 }, { 'flash-attn': 'version\nprivate' }].map(packages => ({ stdout: JSON.stringify({ ...metadata('12.4'), packages }) }))]) {
    const value = await createExecutionEnvironmentInspector({ run: async () => result }).inspect({ pythonExecutable: python });
    assert.equal(value.error.code, 'EXECUTION_INSPECTION_FAILED'); assert.equal(value.torch.cudaBuild, false);
    assert.deepEqual(value.packages, Object.fromEntries(packageNames.map(name => [name, null])));
    assert.ok(!JSON.stringify(value).includes('fixture-private'));
  }
  const timeout = await createExecutionEnvironmentInspector({ run: async () => { throw Object.assign(new Error('fixture-private'), { killed: true }); } }).inspect({ pythonExecutable: python });
  assert.equal(timeout.error.code, 'EXECUTION_INSPECTION_TIMEOUT'); assert.ok(!JSON.stringify(timeout).includes('fixture-private'));
  let invoked = false;
  const invalid = await createExecutionEnvironmentInspector({ run: async () => { invoked = true; } }).inspect({ pythonExecutable: 'python -c payload' });
  assert.equal(invalid.error.code, 'EXECUTION_PYTHON_PATH_INVALID'); assert.equal(invoked, false);
});

test('discovery checks only explicit environment, PATH files and root plus at most three named ancestor venv locations', async () => fixture(async directory => {
  const root = path.join(directory, 'level1', 'level2', 'project'); await mkdir(root, { recursive: true });
  const layout = process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python'];
  const projectPython = path.join(root, '.venv', ...layout), ancestorPython = path.join(directory, '.gpu-venv', ...layout);
  const unrelated = path.join(root, 'unrelated', process.platform === 'win32' ? 'python.exe' : 'python3');
  const pathPython = path.join(directory, 'path-bin', process.platform === 'win32' ? 'python.exe' : 'python3');
  for (const file of [projectPython, ancestorPython, unrelated, pathPython]) { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, 'CPU-only discovery placeholder; never executed.'); }
  const inspector = createExecutionEnvironmentInspector({ rootDir: root,
    environment: { OPERATOR_GPU_PYTHON: projectPython, VIRTUAL_ENV: path.join(root, '.venv'), PATH: path.dirname(pathPython) },
    run: async () => { throw new Error('Discovery must not execute Python.'); } });
  const candidates = await inspector.discover();
  const canonical = await Promise.all([projectPython, ancestorPython, pathPython].map(file => realpath(file)));
  assert.deepEqual(new Set(candidates.map(item => item.pythonExecutable)), new Set(canonical));
  assert.equal(candidates.filter(item => item.pythonExecutable === canonical[0]).length, 1);
  assert.ok(candidates.every(item => typeof item.label === 'string' && item.label));
  assert.equal(candidates.some(item => item.pythonExecutable === unrelated), false);
}));

test('automatic inspection uses the runner PATH command even when discovery offers an ancestor CUDA environment', async () => fixture(async directory => {
  const root = path.join(directory, 'project'); await mkdir(root);
  const ancestorPython = path.join(directory, '.gpu-venv', ...(process.platform === 'win32' ? ['Scripts', 'python.exe'] : ['bin', 'python']));
  const cpuBin = path.join(directory, 'cpu-path');
  const cpuPython = path.join(cpuBin, process.platform === 'win32' ? 'python.exe' : 'python3');
  for (const file of [ancestorPython, cpuPython]) { await mkdir(path.dirname(file), { recursive: true }); await writeFile(file, 'Never executed CPU-only discovery fixture.'); }
  const calls = [];
  const inspector = createExecutionEnvironmentInspector({ rootDir: root, environment: { PATH: cpuBin },
    run: async command => { calls.push(command); return { stdout: JSON.stringify(metadata(null)) }; } });
  const candidates = await inspector.discover();
  const canonicalAncestor = await realpath(ancestorPython);
  assert.ok(candidates.some(item => item.pythonExecutable === canonicalAncestor), 'The ancestor environment remains available for an explicit user choice.');
  const result = await inspector.inspect({ pythonExecutable: '' });
  assert.deepEqual(calls, [process.platform === 'win32' ? 'python' : 'python3']);
  assert.equal(result.torch.cudaBuild, false, 'An unselected CUDA discovery suggestion cannot make the automatic CPU interpreter appear CUDA-capable.');
}));
