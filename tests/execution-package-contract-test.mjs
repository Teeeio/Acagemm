import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { canonicalJson, contentDigest as canonicalContentDigest, sourceFilesForRole, validateExecutionManifest, assertAdmissionBinding, referenceAnalysisRequestDigest, assertPackagePath, EXECUTION_PACKAGE_FORMAT, EXECUTION_ADMISSION_FORMAT, EXECUTION_VALIDATOR_VERSION } from '../client-runtime/execution-package-contract.mjs';
import { contentDigest as storeContentDigest } from '../client-runtime/execution-package-store.mjs';

const digest = (value) => 'sha256:' + createHash('sha256').update(canonicalJson(value)).digest('hex');
const h = digest('test');
const file = (path) => ({ path, digest: h, size: 1, type: 'file' });
const make = (language = 'python', entrypoint = 'src/run.py') => ({
  format: EXECUTION_PACKAGE_FORMAT, schemaVersion: 1, language,
  adapter: { id: language + '-cpu', version: '1' },
  binding: { missionId: 'm1', workspaceId: 'w1', candidateId: 'c1', candidateDigest: h },
  environment: { id: 'locked-cpu', digest: h }, target: { platform: 'test-x64', device: 'cpu' },
  entrypoints: { candidate: entrypoint, acceptance: 'acceptance/oracle.dat' },
  layers: [
    { role: 'candidate', id: 'source', digest: h, files: [file(entrypoint)] },
    { role: 'dependency', id: 'deps', digest: h, files: [file('deps/lib.dat')] },
    { role: 'acceptance', id: 'suite', digest: h, files: [file('acceptance/oracle.dat')] },
  ],
  acceptance: { digest: h, testSpecDigest: h, semanticDigest: h }, build: {},
});
let checks = 0;
const rejects = (operation, code) => { assert.throws(operation, (error) => error.code === code); checks += 1; };
for (const [language, entry] of [['python', 'src/run.py'], ['cpp', 'src/operator.cc'], ['cuda', 'src/kernel.cu']]) {
  assert.equal(validateExecutionManifest(make(language, entry)).language, language); checks += 1;
}
assert.equal(canonicalJson({ z: 2, a: { b: 1 } }), '{"a":{"b":1},"z":2}'); checks += 1;
assert.deepEqual(sourceFilesForRole({
  sourceFiles: [{ path: 'top_reference.py', role: 'oracle' }, { path: 'oracle.py', role: 'dependency' }, 'oracle.py'],
  sourcePolicy: { sourceFiles: [{ path: 'policy_reference.py', role: 'oracle' }] },
  implementation: { sourceFiles: [{ path: 'implementation_reference.py', role: 'oracle' }] },
}, 'oracle', { sourceFiles: [{ path: 'candidate_reference.py', role: 'oracle' }] }).map(file => file.path),
['top_reference.py', 'policy_reference.py', 'implementation_reference.py', 'candidate_reference.py']); checks += 1;
for (const unsafe of ['../secret', '/absolute', 'C:/secret', 'a\\b', 'a/../b', 'a//b', 'x:stream', 'CON.py', 'x.', 'x ', 'e\u0301.py']) {
  rejects(() => assertPackagePath(unsafe), 'PACKAGE_PATH_INVALID');
}
for (const invalid of [NaN, Infinity, undefined, new Date()]) rejects(() => canonicalJson(invalid), 'PACKAGE_JSON_INVALID');
const cyclic = {}; cyclic.self = cyclic;
rejects(() => canonicalJson(cyclic), 'PACKAGE_JSON_INVALID');
let manifest = make();
manifest.layers[1].files.push(file('SRC/run.py'));
rejects(() => validateExecutionManifest(manifest), 'PACKAGE_PATH_CONFLICT');
manifest = make(); manifest.layers[0].files[0].type = 'symlink';
rejects(() => validateExecutionManifest(manifest), 'PACKAGE_FILE_INVALID');
manifest = make(); manifest.entrypoints.acceptance = 'src/run.py';
rejects(() => validateExecutionManifest(manifest), 'PACKAGE_ORACLE_INVALID');
manifest = make(); manifest.acceptance.digest = digest('other');
rejects(() => validateExecutionManifest(manifest), 'PACKAGE_ORACLE_CONFLICT');
rejects(() => validateExecutionManifest(make(), { maxFiles: 1 }), 'PACKAGE_LIMIT_EXCEEDED');
manifest = make();
const nowMs = Date.parse('2026-09-07T00:00:00Z');
const admission = {
  format: EXECUTION_ADMISSION_FORMAT, status: 'ready', validatorVersion: EXECUTION_VALIDATOR_VERSION,
  packageDigest: digest(manifest), environmentDigest: h, acceptanceDigest: h,
  target: manifest.target, build: manifest.build, adapter: manifest.adapter,
  expiresAt: new Date(nowMs + 60000).toISOString(),
};
const request = {
  requestId: 'r1', purpose: 'candidate', missionId: 'm1', workspaceId: 'w1',
  candidate: { id: 'c1', digest: h }, packageDigest: admission.packageDigest,
  environmentDigest: h, acceptanceDigest: h, target: manifest.target,
  checks: ['correctness', 'benchmark'], deadline: admission.expiresAt,
  limits: { timeoutSeconds: 30 },
};
assert.equal(assertAdmissionBinding({ request, manifest, admission, nowMs }), true); checks += 1;
const languageManifest = { ...manifest, build: { implementationLanguage: 'checked-runtime-language' } };
const languageAdmission = { ...admission, build: languageManifest.build, packageDigest: digest(languageManifest) };
const languageRequest = { ...request, packageDigest: languageAdmission.packageDigest, build: languageManifest.build };
assert.equal(assertAdmissionBinding({ request: languageRequest, manifest: languageManifest, admission: languageAdmission, nowMs }), true); checks += 1;
for (const build of [{}, undefined, { implementationLanguage: 'other-runtime-language' }])
  rejects(() => assertAdmissionBinding({ request: { ...languageRequest, build }, manifest: languageManifest, admission: languageAdmission, nowMs }), 'PACKAGE_ADMISSION_CONFLICT');
rejects(() => assertAdmissionBinding({ request, manifest, admission: { validated: true }, nowMs }), 'PACKAGE_NOT_ADMITTED');
for (const patch of [{ missionId: 'foreign' }, { workspaceId: 'foreign' }, { candidate: { id: 'other', digest: h } }, { environmentDigest: digest('other') }, { target: { platform: 'different', device: 'cpu' } }]) {
  rejects(() => assertAdmissionBinding({ request: { ...request, ...patch }, manifest, admission, nowMs }), 'PACKAGE_ADMISSION_CONFLICT');
}
rejects(() => assertAdmissionBinding({ request, manifest, admission, nowMs: nowMs + 60001 }), 'PACKAGE_ADMISSION_EXPIRED');
rejects(() => assertAdmissionBinding({ request: { ...request, checks: ['benchmark'] }, manifest, admission, nowMs }), 'TEST_CHECKS_INVALID');
rejects(() => assertAdmissionBinding({ request: { ...request, deadline: 'never' }, manifest, admission, nowMs }), 'TEST_DEADLINE_INVALID');
const analysisRequest = { ...request, purpose: 'analysis', analysisOnly: true, checks: ['diagnostics'],
  analysisSource: { queueTaskId: 'queue_source', backendTaskId: 'backend_source', candidateSourceDigest: h } };
assert.equal(assertAdmissionBinding({ request: analysisRequest, manifest, admission, nowMs }), true); checks += 1;
for (const patch of [{ analysisOnly: false }, { analysisSource: null }, { analysisSource: { ...analysisRequest.analysisSource, candidateSourceDigest: 'unbound' } }])
  rejects(() => assertAdmissionBinding({ request: { ...analysisRequest, ...patch }, manifest, admission, nowMs }), 'ANALYSIS_SOURCE_INVALID');
rejects(() => assertAdmissionBinding({ request: { ...analysisRequest, checks: ['correctness', 'benchmark'] }, manifest, admission, nowMs }), 'TEST_CHECKS_INVALID');
rejects(() => assertAdmissionBinding({ request: { ...analysisRequest, purpose: 'candidate' }, manifest, admission, nowMs }), 'TEST_PURPOSE_INVALID');
const referenceRequest = { ...analysisRequest, mode: 'released-reference/v1', preparedArtifactDigest: h,
  analysisSource: { ...analysisRequest.analysisSource, sourcePurpose: 'baseline', sourceResultDigest: h } };
const diagnosticAdmission = { ...admission, issuedAt: new Date(nowMs).toISOString(), preparedArtifactDigest: h,
  diagnosticEnvironmentSnapshot: { digest: h }, analysisScope: { mode: 'released-reference/v1', purpose: 'analysis',
    sourceAdmissionId: h, sourceTaskDigest: h, sourceTaskId: 'queue_source', sourceBackendTaskId: 'backend_source',
    sourceResultDigest: h, requestId: referenceRequest.requestId, requestDigest: referenceAnalysisRequestDigest(referenceRequest, h),
    diagnosticEnvironmentDigest: h, deadline: referenceRequest.deadline, timeoutSeconds: referenceRequest.limits.timeoutSeconds } };
assert.equal(assertAdmissionBinding({ request: referenceRequest, manifest, admission: diagnosticAdmission, nowMs }), true); checks += 1;
rejects(() => assertAdmissionBinding({ request: referenceRequest, manifest, admission, nowMs }), 'PACKAGE_ANALYSIS_SCOPE_CONFLICT');
rejects(() => assertAdmissionBinding({ request, manifest, admission: diagnosticAdmission, nowMs }), 'PACKAGE_ANALYSIS_SCOPE_CONFLICT');
rejects(() => assertAdmissionBinding({ request: analysisRequest, manifest, admission: diagnosticAdmission, nowMs }), 'PACKAGE_ANALYSIS_SCOPE_CONFLICT');
for (const patch of [{ requestId: 'another' }, { deadline: new Date(nowMs + 120000).toISOString() },
  { analysisSource: { ...referenceRequest.analysisSource, sourceResultDigest: digest('changed') } }, { limits: { timeoutSeconds: 60 } }])
  rejects(() => assertAdmissionBinding({ request: { ...referenceRequest, ...patch }, manifest, admission: diagnosticAdmission, nowMs }), 'PACKAGE_ANALYSIS_SCOPE_CONFLICT');
rejects(() => assertAdmissionBinding({ request: referenceRequest, manifest, admission: { ...diagnosticAdmission,
  diagnosticEnvironmentSnapshot: { digest: digest('changed') } }, nowMs }), 'PACKAGE_ANALYSIS_SCOPE_CONFLICT');

// Pure digest migration: the canonical contract export and the legacy store
// export must be the identical binding, known SHA-256 vectors stay literal,
// and the algorithm must not stringify binary input or mutate its argument.
assert.strictEqual(storeContentDigest, canonicalContentDigest); checks += 1;
const SHA256_EMPTY = 'sha256:e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
const SHA256_ABC = 'sha256:ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad';
const SHA256_BINARY = 'sha256:3d1f57c984978ef98a18378c8166c1cb8ede02c03eeb6aee7e2f121dfeee3e56';
assert.strictEqual(canonicalContentDigest(Buffer.alloc(0)), SHA256_EMPTY); checks += 1;
assert.strictEqual(canonicalContentDigest(new Uint8Array(0)), SHA256_EMPTY); checks += 1;
assert.strictEqual(canonicalContentDigest('abc'), SHA256_ABC); checks += 1;
assert.strictEqual(canonicalContentDigest(Buffer.from('abc', 'utf8')), SHA256_ABC); checks += 1;
assert.strictEqual(canonicalContentDigest('摘要'), canonicalContentDigest(Buffer.from('摘要', 'utf8'))); checks += 1;
const binary = new Uint8Array([0, 1, 2, 255]);
const binaryBefore = Uint8Array.from(binary);
const binaryDigest = canonicalContentDigest(binary);
assert.strictEqual(binaryDigest, SHA256_BINARY); checks += 1;
assert.strictEqual(canonicalContentDigest(Buffer.from([0, 1, 2, 255])), binaryDigest); checks += 1;
assert.notStrictEqual(binaryDigest, canonicalContentDigest(String(binary))); checks += 1;
assert.deepEqual(binary, binaryBefore); checks += 1;
const binaryBuffer = Buffer.from([9, 8, 7, 0, 255]);
const binaryBufferBefore = Buffer.from(binaryBuffer);
canonicalContentDigest(binaryBuffer);
assert.deepEqual(binaryBuffer, binaryBufferBefore); checks += 1;
for (const fn of [canonicalContentDigest, storeContentDigest]) {
  for (const invalid of [undefined, null, 42, NaN, {}, []]) {
    assert.throws(() => fn(invalid), TypeError); checks += 1;
  }
}
console.log('[execution-package-contract] ' + checks + ' language-neutral, path, binding, admission and pure digest compatibility checks passed');
