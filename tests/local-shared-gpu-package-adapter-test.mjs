import assert from 'node:assert/strict';
import { execFile, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createExecutionPackageStore } from '../client-runtime/execution-package-store.mjs';
import { contentDigest } from '../client-runtime/execution-package-store.mjs';
import { createSharedGpuPackageAdapter, SHARED_GPU_PACKAGE_ADAPTER } from '../client-runtime/local-shared-gpu-package-adapter.mjs';
import { canonicalJson } from '../client-runtime/execution-package-contract.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'shared-gpu-package-'));
try {
const target = { platform: 'nvidia-cuda', device: 'gpu' };
const environment = {
  id: 'local-shared-gpu', digest: contentDigest('test-shared-gpu-environment'), target,
  isolation: { kind: 'shared-host-gpu', enforced: false },
  policy: { allowSharedHostGpu: true, packageBoundary: 'adapter-enforced' },
};
const adapter = createSharedGpuPackageAdapter({ rootDir: path.join(root, 'adapter') });
const store = createExecutionPackageStore({ rootDir: path.join(root, 'store'), environments: { resolve: async () => environment }, adapters: { [SHARED_GPU_PACKAGE_ADAPTER.id]: adapter } });
const spec = { schemaVersion: 'operator-studio.test-spec/v1', correctness: { requestedCases: 1 }, benchmark: { repeats: 1 } };
const pkg = await store.assemble({
  language: 'python', adapter: SHARED_GPU_PACKAGE_ADAPTER, environmentId: environment.id,
  binding: { missionId: 'mission-1', workspaceId: 'workspace-1', candidateId: 'candidate-1', candidateDigest: contentDigest('candidate') },
  candidateEntrypoint: 'run.py', candidateFiles: { 'run.py': 'from lib.helper import VALUE\ndef run(x): return x\n' },
  dependencyFiles: { 'lib/helper.py': 'VALUE = 1\n' },
  acceptance: { entrypoint: 'oracle.py', files: { 'oracle.py': 'def run(x): return x\n' }, semanticDigest: contentDigest(canonicalJson(spec)), testSpec: spec },
  build: {},
});
const prepared = await store.prepare(pkg.packageDigest);
const verified = await store.verifyAdmission({
  requestId: 'request-1', missionId: 'mission-1', workspaceId: 'workspace-1', packageDigest: pkg.packageDigest,
  candidate: { id: 'candidate-1', digest: contentDigest('candidate') }, environmentDigest: environment.digest,
  acceptanceDigest: pkg.manifest.acceptance.digest, target, build: {}, adapter: SHARED_GPU_PACKAGE_ADAPTER,
  admissionId: prepared.admissionId, purpose: 'candidate', checks: ['correctness', 'benchmark'],
  deadline: new Date(Date.now() + 60_000).toISOString(), limits: { timeoutSeconds: 10 },
});
assert.equal(verified.admission.preparedArtifactDigest, prepared.preparedArtifactDigest);
const artifact = await adapter.verifyPreparedArtifact({ manifest: pkg.manifest, environment, preparedArtifactDigest: prepared.preparedArtifactDigest });
assert.equal(artifact.valid, true);
assert.match(await readFile(path.join(artifact.root, 'run.py'), 'utf8'), /def run/);
assert.match(await readFile(path.join(artifact.root, 'lib', 'helper.py'), 'utf8'), /VALUE/);
const invalid = await store.assemble({
  language: 'python', adapter: SHARED_GPU_PACKAGE_ADAPTER, environmentId: environment.id,
  binding: { missionId: 'mission-1', workspaceId: 'workspace-1', candidateId: 'candidate-2', candidateDigest: contentDigest('candidate-2') },
  candidateEntrypoint: 'run.py', candidateFiles: { 'run.py': 'from lib.missing import VALUE\ndef run(x): return x\n' },
  dependencyFiles: { 'lib/helper.py': 'VALUE = 1\n' },
  acceptance: { entrypoint: 'oracle.py', files: { 'oracle.py': 'def reference(x): return x\ndef get_test_cases(): return []\ndef get_benchmark_inputs(): return []\n' }, semanticDigest: contentDigest(canonicalJson(spec)), testSpec: spec },
  build: {},
});
await assert.rejects(() => store.prepare(invalid.packageDigest), (error) => error.code === 'PACKAGE_SOURCE_INVALID');

// Real Python, no mocked parser: digest/preparation paths grow past the Windows
// child cwd limit even when the operator's private data root is short enough.
const longAdapterRoot = path.join(root, 'long-' + 'x'.repeat(Math.max(1, 205 - root.length)));
let validationCwd = null;
let validationPython = null;
let validatedStage = null;
const longAdapter = createSharedGpuPackageAdapter({ rootDir: longAdapterRoot, execFileImpl: (command, args, options, callback) => {
  validationCwd = options.cwd;
  validationPython = command;
  validatedStage = args[3];
  return execFile(command, args, options, callback);
} });
const longStore = createExecutionPackageStore({ rootDir: path.join(root, 'long-store'), environments: { resolve: async () => environment }, adapters: { [SHARED_GPU_PACKAGE_ADAPTER.id]: longAdapter } });
const longPackage = await longStore.assemble({ language: 'python', adapter: SHARED_GPU_PACKAGE_ADAPTER, environmentId: environment.id,
  binding: { missionId: 'long-path', workspaceId: 'long-path', candidateId: 'long-path', candidateDigest: contentDigest('long-path') },
  candidateEntrypoint: 'run.py', candidateFiles: { 'run.py': 'from lib.helper import VALUE\ndef run(x): return x\n' },
  dependencyFiles: { 'lib/helper.py': 'VALUE = 1\n' },
  acceptance: { entrypoint: 'oracle.py', files: { 'oracle.py': 'def run(x): return x\n' }, semanticDigest: contentDigest(canonicalJson(spec)), testSpec: spec }, build: {} });
const longPrepared = await longStore.prepare(longPackage.packageDigest);
assert.ok(validatedStage.length > 260, 'regression must use a genuinely deep stage');
assert.equal(validationCwd, longAdapterRoot);
assert.ok(validationCwd.length < 240);
const longArtifact = await longAdapter.verifyPreparedArtifact({ manifest: longPackage.manifest, environment, preparedArtifactDigest: longPrepared.preparedArtifactDigest });
assert.equal(longArtifact.valid, true);
assert.equal(await readFile(path.join(longArtifact.root, 'run.py'), 'utf8'), 'from lib.helper import VALUE\ndef run(x): return x\n');
const longInvalid = await longStore.assemble({ language: 'python', adapter: SHARED_GPU_PACKAGE_ADAPTER, environmentId: environment.id,
  binding: { missionId: 'long-invalid', workspaceId: 'long-invalid', candidateId: 'long-invalid', candidateDigest: contentDigest('long-invalid') },
  candidateEntrypoint: 'run.py', candidateFiles: { 'run.py': 'from lib.missing import VALUE\ndef run(x): return x\n' },
  dependencyFiles: { 'lib/helper.py': 'VALUE = 1\n' },
  acceptance: { entrypoint: 'oracle.py', files: { 'oracle.py': 'def run(x): return x\n' }, semanticDigest: contentDigest(canonicalJson(spec)), testSpec: spec }, build: {} });
await assert.rejects(() => longStore.prepare(longInvalid.packageDigest), (error) => error.code === 'PACKAGE_SOURCE_INVALID');

// Real isolated Python validates the containing package, including __init__.py.
// The entrypoint/oracle must never execute as part of this weak AST gate.
const relativePackage = async (name, dependencyFiles, source = 'raise RuntimeError("static gate executed candidate")\n') => store.assemble({
  language: 'python', adapter: SHARED_GPU_PACKAGE_ADAPTER, environmentId: environment.id,
  binding: { missionId: name, workspaceId: name, candidateId: name, candidateDigest: contentDigest(name) },
  candidateEntrypoint: 'run.py', candidateFiles: { 'run.py': source }, dependencyFiles,
  acceptance: { entrypoint: 'oracle.py', files: { 'oracle.py': 'raise RuntimeError("static gate executed oracle")\n' },
    semanticDigest: contentDigest(canonicalJson(spec)), testSpec: spec }, build: {},
});
const relatives = await relativePackage('relative-packages', {
  'pkg/__init__.py': 'from .backend.device_finder import VALUE\n',
  'pkg/backend/__init__.py': '',
  'pkg/backend/device_finder.py': 'VALUE = 7\n',
  'pkg/common.py': 'VALUE = 11\n',
  'pkg/child/__init__.py': 'from .nested_backend.device_finder import VALUE as LOCAL\nfrom ..common import VALUE\n',
  'pkg/child/nested_backend/__init__.py': '',
  'pkg/child/nested_backend/device_finder.py': 'VALUE = 17\n',
  'pkg/child/module.py': 'from .sibling import VALUE as LOCAL\nfrom ..common import VALUE as PARENT\n',
  'pkg/child/sibling.py': 'VALUE = 13\n',
});
const relativesPrepared = await store.prepare(relatives.packageDigest);
const relativesArtifact = await adapter.verifyPreparedArtifact({ manifest: relatives.manifest, environment,
  preparedArtifactDigest: relativesPrepared.preparedArtifactDigest });
assert.equal(relativesArtifact.valid, true);
// Independently execute only these tiny CPU fixture modules in Python to anchor
// the expected same/parent-package import semantics, without executing run/oracle.
const relativeImports = spawnSync(validationPython, ['-I', '-B', '-c',
  'import sys;sys.path.insert(0,sys.argv[1]);import pkg;import pkg.child;from pkg.child import module;assert (pkg.VALUE,pkg.child.VALUE,pkg.child.LOCAL,module.LOCAL,module.PARENT)==(7,11,17,13,11)',
  relativesArtifact.root], { encoding: 'utf8', windowsHide: true, timeout: 4000 });
assert.equal(relativeImports.status, 0, relativeImports.stderr || relativeImports.error?.message);
for (const fixture of [
  { name: 'relative-init-missing', files: { 'pkg/__init__.py': 'from .missing import VALUE\n', 'pkg/helper.py': 'VALUE=1\n' },
    detail: /missing package-local import pkg\.missing/ },
  { name: 'relative-module-parent-missing', files: { 'pkg/sub/module.py': 'from ..missing import VALUE\n', 'pkg/helper.py': 'VALUE=1\n' },
    detail: /missing package-local import pkg\.missing/ },
  { name: 'relative-init-above-top', files: { 'pkg/__init__.py': 'from ..root_helper import VALUE\n', 'root_helper.py': 'VALUE=1\n' },
    detail: /relative import beyond package top/ },
  { name: 'relative-module-above-top', files: { 'pkg/sub/module.py': 'from ...root_helper import VALUE\n', 'root_helper.py': 'VALUE=1\n' },
    detail: /relative import beyond package top/ },
  { name: 'relative-entrypoint-no-package', files: { 'helper.py': 'VALUE=1\n' }, source: 'from .helper import VALUE\n',
    detail: /relative import beyond package top/ },
  { name: 'relative-syntax-invalid', files: { 'pkg/__init__.py': 'def broken(:\n' }, detail: /SyntaxError/ },
]) {
  const invalidRelative = await relativePackage(fixture.name, fixture.files, fixture.source);
  await assert.rejects(() => store.prepare(invalidRelative.packageDigest), (error) => {
    assert.equal(error.code, 'PACKAGE_SOURCE_INVALID');
    assert.match(error.cause?.stderr || error.details?.cause || error.message, fixture.detail);
    return true;
  }, fixture.name);
}

// The old execFile Promise catches process errors but not Socket errors. Prove
// the crash mechanism in an isolated Node process, never in a live Runtime.
const originalPattern = spawnSync(process.execPath, ['--input-type=module', '-e', `
  import {execFile} from 'node:child_process'; import {promisify} from 'node:util';
  const work=promisify(execFile)(process.execPath,['-e','setTimeout(()=>{},300)'],{timeout:200});
  work.child.stdin.destroy(Object.assign(new Error('read ENOTCONN'),{code:'ENOTCONN',syscall:'read'}));
  try { await work; } catch { console.log('PROMISE_CAUGHT'); }
`], { encoding: 'utf8', windowsHide: true, timeout: 4000 });
assert.equal(originalPattern.status, 1);
assert.match(originalPattern.stderr, /Unhandled 'error' event/);
assert.match(originalPattern.stderr, /ENOTCONN/);
assert.doesNotMatch(originalPattern.stdout, /PROMISE_CAUGHT/);

const faultStore = async (name, execFileImpl) => {
  const adapter = createSharedGpuPackageAdapter({ rootDir: path.join(root, name, 'adapter'), execFileImpl });
  const storeRoot = path.join(root, name, 'store');
  const store = createExecutionPackageStore({ rootDir: storeRoot, environments: { resolve: async () => environment },
    adapters: { [SHARED_GPU_PACKAGE_ADAPTER.id]: adapter } });
  const pkg = await store.assemble({ language: 'python', adapter: SHARED_GPU_PACKAGE_ADAPTER, environmentId: environment.id,
    binding: { missionId: name, workspaceId: name, candidateId: name, candidateDigest: contentDigest(name) },
    candidateEntrypoint: 'run.py', candidateFiles: { 'run.py': 'def run(x): return x\n' },
    acceptance: { entrypoint: 'oracle.py', files: { 'oracle.py': 'def run(x): return x\n' },
      semanticDigest: contentDigest(canonicalJson(spec)), testSpec: spec }, build: {} });
  const preparation = () => readFile(path.join(storeRoot, 'preparations', pkg.packageDigest.slice(7) + '.json'), 'utf8').then(JSON.parse);
  return { adapter, store, pkg, storeRoot, preparation };
};
for (const stream of ['stdin', 'stdout', 'stderr']) {
  let child;
  let closed = false;
  let closedPromise;
  const fixture = await faultStore('stream-' + stream, (_python, args, options, callback) => {
    assert.equal(args[0], '-I');
    assert.equal(args[1], '-c');
    assert.equal(options.windowsHide, true);
    assert.ok(options.timeout > 0 && options.timeout <= 30000);
    assert.equal(options.maxBuffer, 1024 * 1024);
    assert.ok(options.signal instanceof AbortSignal);
    // No Python/GPU/model work: a real bounded Node child supplies real pipes.
    child = execFile(process.execPath, ['-e', 'setTimeout(()=>{},1000)'], options, callback);
    closedPromise = once(child, 'close');
    child.once('close', () => { closed = true; });
    process.nextTick(() => child[stream].destroy(Object.assign(new Error('read ENOTCONN'), { code: 'ENOTCONN', syscall: 'read' })));
    return child;
  });
  try {
    await assert.rejects(() => fixture.store.prepare(fixture.pkg.packageDigest), (error) => {
      assert.equal(error.code, 'PACKAGE_VALIDATION_TRANSPORT_FAILED');
      assert.equal(error.details.code, 'ENOTCONN');
      assert.equal(error.details.stream, stream);
      assert.equal(error.cause.code, 'ENOTCONN');
      assert.equal(closed, true, 'callback/kill alone cannot confirm release');
      assert.equal(error.resourceRelease.confirmed, true);
      return true;
    });
    const record = await fixture.preparation();
    assert.equal(record.status, 'rejected');
    assert.equal(record.error.code, 'PACKAGE_VALIDATION_TRANSPORT_FAILED');
    assert.equal(record.resourceRelease.confirmed, true);
    assert.deepEqual(await readdir(path.join(fixture.adapter.rootDir, 'prepared')), []);
    assert.equal((await readdir(fixture.storeRoot)).includes('admissions'), false);
    assert.throws(() => process.kill(child.pid, 0), { code: 'ESRCH' });
  } finally { if (child && !closed) child.kill(); await closedPromise; }
}

// Node execFile can invoke its callback for AbortError before the child closes.
// Model that ordering with a real slow child. The injected port intentionally
// cannot terminate it immediately; the production store's existing deadline
// must retain quarantine until the real close, not authorize from the callback.
let heldChild;
let heldClose;
let heldClosed = false;
let earlyCallback = false;
const held = await faultStore('callback-before-close', (_python, _args, options, callback) => {
  heldChild = execFile(process.execPath, ['-e', 'setTimeout(()=>{},700)'],
    { ...options, signal: undefined, timeout: 2000 }, callback);
  heldClose = once(heldChild, 'close');
  heldChild.once('close', () => { heldClosed = true; });
  options.signal.addEventListener('abort', () => {
    earlyCallback = true;
    callback(Object.assign(new Error('cancel requested before close'), { code: 'ABORT_ERR' }), '', '');
  }, { once: true });
  return heldChild;
});
try {
  await assert.rejects(() => held.store.prepare(held.pkg.packageDigest, { timeoutMs: 100 }),
    (error) => error.code === 'PACKAGE_PREPARE_TIMEOUT');
  assert.equal(earlyCallback, true);
  assert.equal(heldClosed, false);
  let record = await held.preparation();
  assert.equal(record.status, 'quarantined');
  assert.equal(record.resourceRelease.confirmed, false);
  assert.equal((await held.adapter.inspectPreparation({ preparationId: record.preparationId })).resourceRelease.confirmed, false);
  const reconciled = await held.store.reconcilePreparation(held.pkg.packageDigest);
  assert.equal(reconciled.status, 'quarantined');
  assert.equal(reconciled.resourceRelease.confirmed, false);
  assert.match(reconciled.nextAction, /must confirm/);
  assert.equal((await held.preparation()).resourceRelease.confirmed, false);
  await heldClose;
  for (let n = 0; n < 100; n++) {
    record = await held.preparation();
    if (record.status === 'rejected') break;
    await new Promise(resolve => setTimeout(resolve, 10));
  }
  assert.equal(record.status, 'rejected');
  assert.equal(record.resourceRelease.confirmed, true);
  assert.equal((await readdir(held.storeRoot)).includes('admissions'), false);
  assert.deepEqual(await readdir(path.join(held.adapter.rootDir, 'prepared')), []);
} finally { if (heldChild && !heldClosed) heldChild.kill(); await heldClose; }

} finally { await rm(root, { recursive: true, force: true }); }
console.log('[shared-gpu-package-adapter] package-only materialization and admission verification passed');
console.log('[shared-gpu-package-adapter] real Python package/parent imports passed; missing, above-top and syntax errors rejected without executing entrypoints');
console.log('[shared-gpu-package-adapter] isolated ENOTCONN crash reproduced; three owned streams rejected safely; callback-before-close stayed quarantined without admission');
