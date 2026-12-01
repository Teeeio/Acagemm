// P4-4: one hardware-free contract suite for the target/adapter seam, covering
// the five scenarios the plan names — 目标错配、ABI/版本漂移、提交不明、取消无回执、
// 坏证据 — through the real `createOperatorTestTool` port and the real admission
// contract. Two of these enforcement points had no asserting test before:
//   - `TEST_BACKEND_TARGET_UNSUPPORTED` (the execution-time target/adapter
//     re-check before anything reaches a device), and
//   - `TEST_BACKEND_RESULT_INVALID` with `executionUncertain: true`.
// The admission half is deliberately NOT doubled: drift and mismatch cases run
// the real `assertAdmissionBinding`, so the codes below are the product's, not
// the fixture's.
// Hardware-free: backend and package ports are declared doubles; no GPU, driver,
// provider, network call or runner is started, and no device is reserved.
import assert from 'node:assert/strict';

import { createOperatorTestTool } from '../client-runtime/operator-test-tool.mjs';
import {
  assertAdmissionBinding, canonicalJson, contentDigest, validateExecutionManifest,
  EXECUTION_ADMISSION_FORMAT, EXECUTION_PACKAGE_FORMAT, EXECUTION_VALIDATOR_VERSION,
} from '../client-runtime/execution-package-contract.mjs';
import { isExecutionReleased, isResourceReleaseQuarantined } from '../client-runtime/cancellation-contract.mjs';

let checks = 0;
const ok = (condition, message) => { assert.ok(condition, message); checks += 1; };
const rejects = async (operation, code) => {
  await assert.rejects(operation, (error) => error.code === code, `expected ${code}`);
  checks += 1;
};

const h = contentDigest('target-adapter-contract');
const file = (path) => ({ path, digest: h, size: 1, type: 'file' });
const GPU_TARGET = { platform: 'nvidia-cuda', device: 'gpu' };
const NPU_TARGET = { platform: 'ascend-cann', device: 'npu' };
const GPU_ADAPTER = { id: 'python-shared-gpu', version: '1', languages: ['python'] };
const NPU_ADAPTER = { id: 'python-ascend', version: '3', languages: ['python'] };

const manifestFor = ({ target, adapter, language = 'python' }) => validateExecutionManifest({
  format: EXECUTION_PACKAGE_FORMAT, schemaVersion: 1, language, adapter,
  binding: { missionId: 'm1', workspaceId: 'w1', candidateId: 'c1', candidateDigest: h },
  environment: { id: 'locked-target', digest: h }, target,
  entrypoints: { candidate: 'run.py', acceptance: 'oracle.py' },
  layers: [
    { role: 'candidate', id: 'candidate', digest: h, files: [file('run.py')] },
    { role: 'dependency', id: 'dependency', digest: h, files: [file('deps/helper.py')] },
    { role: 'acceptance', id: 'acceptance', digest: h, files: [file('oracle.py')] },
  ],
  acceptance: { digest: h, testSpecDigest: h, semanticDigest: h }, build: {},
});

const admissionFor = (manifest, { preparedArtifactDigest = contentDigest('prepared-artifact'), patch = {} } = {}) => ({
  format: EXECUTION_ADMISSION_FORMAT, status: 'ready', validatorVersion: EXECUTION_VALIDATOR_VERSION,
  packageDigest: contentDigest(canonicalJson(manifest)), environmentDigest: manifest.environment.digest,
  acceptanceDigest: manifest.acceptance.digest, target: manifest.target, build: manifest.build,
  adapter: manifest.adapter, preparedArtifactDigest,
  expiresAt: new Date(Date.now() + 60000).toISOString(), ...patch,
});

const requestFor = (manifest, admission, patch = {}) => ({
  requestId: 'request-1', purpose: 'candidate', missionId: 'm1', workspaceId: 'w1',
  candidate: { id: 'c1', digest: h }, packageDigest: admission.packageDigest,
  environmentDigest: admission.environmentDigest, acceptanceDigest: admission.acceptanceDigest,
  target: manifest.target, checks: ['correctness', 'benchmark'],
  deadline: admission.expiresAt, limits: { timeoutSeconds: 30 }, ...patch,
});

// The package port runs the REAL admission contract. `failWith` injects the
// provider-side failures (stale prepared artifact) that the real contract
// cannot produce on its own.
const packagesFor = (manifest, admission, { failWith = null } = {}) => ({
  async verifyAdmission(request) {
    if (failWith) throw Object.assign(new Error(failWith.message), { code: failWith.code });
    assertAdmissionBinding({ request, manifest, admission });
    return { manifest, admission };
  },
  async prepare() { return { status: 'ready' }; },
});

const backendFor = ({ targets = [GPU_TARGET], adapters = [GPU_ADAPTER], submit, cancel } = {}) => ({
  submits: [], cancels: [], lookups: [],
  async capabilities() { return { backendId: 'backend-double', queryIsReadOnly: true, idempotentSubmission: true, targets, adapters }; },
  async submit(payload) { this.submits.push(structuredClone(payload)); return submit ? submit(payload) : { taskId: 'task-1', status: 'running' }; },
  async cancel(taskId) { this.cancels.push(taskId); return cancel ? cancel(taskId) : { taskId, status: 'cancelled', resourceRelease: { confirmed: true } }; },
  async get(taskId) { return { taskId, status: 'running' }; },
  async findByRequestId(requestId, missionId) { this.lookups.push({ requestId, missionId }); return { taskId: 'task-1', status: 'running', requestId }; },
});

const hang = () => new Promise(() => {});

const gpuManifest = manifestFor({ target: GPU_TARGET, adapter: GPU_ADAPTER });
const gpuAdmission = admissionFor(gpuManifest);
const gpuRequest = requestFor(gpuManifest, gpuAdmission);

// --- 0. The port contract itself. -----------------------------------------
for (const method of ['capabilities', 'submit', 'get', 'cancel', 'findByRequestId']) {
  const incomplete = backendFor();
  delete incomplete[method];
  assert.throws(() => createOperatorTestTool({ backend: incomplete, packages: packagesFor(gpuManifest, gpuAdmission) }), TypeError, `backend without ${method} must be refused`);
  checks += 1;
}
for (const capabilityPatch of [{ idempotentSubmission: false }, { queryIsReadOnly: false }, { targets: undefined }, { adapters: undefined }, { backendId: null }]) {
  const backend = backendFor();
  backend.capabilities = async () => ({ backendId: 'backend-double', queryIsReadOnly: true, idempotentSubmission: true, targets: [GPU_TARGET], adapters: [GPU_ADAPTER], ...capabilityPatch });
  const tool = createOperatorTestTool({ backend, packages: packagesFor(gpuManifest, gpuAdmission) });
  await rejects(() => tool.capabilities(), 'TEST_BACKEND_CONTRACT_INVALID');
}

// --- 1. 目标错配: nothing may reach a device for the wrong target. --------
for (const [name, backend] of [
  ['a different target', backendFor({ targets: [NPU_TARGET] })],
  ['no target at all', backendFor({ targets: [] })],
  ['a different adapter', backendFor({ adapters: [{ id: 'other-adapter', version: '1', languages: ['python'] }] })],
]) {
  const tool = createOperatorTestTool({ backend, packages: packagesFor(gpuManifest, gpuAdmission) });
  await rejects(() => tool.submit(gpuRequest), 'TEST_BACKEND_TARGET_UNSUPPORTED');
  ok(backend.submits.length === 0, `the backend must not be handed a submission when it declares ${name}`);
}

// --- 2. ABI/版本漂移: the backend's adapter version is not the admitted one.
const driftedBackend = backendFor({ adapters: [{ ...GPU_ADAPTER, version: '2' }] });
await rejects(() => createOperatorTestTool({ backend: driftedBackend, packages: packagesFor(gpuManifest, gpuAdmission) }).submit(gpuRequest), 'TEST_BACKEND_TARGET_UNSUPPORTED');
ok(driftedBackend.submits.length === 0, 'adapter version drift must not start a run');

// Validator-policy drift is refused by the real admission contract, not a double.
const stalePolicy = admissionFor(gpuManifest, { patch: { validatorVersion: 'package-policy/0' } });
await rejects(() => createOperatorTestTool({ backend: backendFor(), packages: packagesFor(gpuManifest, stalePolicy) }).submit(gpuRequest), 'PACKAGE_NOT_ADMITTED');

// --- 3. 坏证据: forged digests, renamed targets, stale artifacts. ----------
// Caller-supplied prepared-artifact identity is overwritten by the trusted one.
const forgedBackend = backendFor();
const forgedRequest = { ...gpuRequest, preparedArtifactDigest: contentDigest('caller-supplied') };
const forgedSnapshot = await createOperatorTestTool({ backend: forgedBackend, packages: packagesFor(gpuManifest, gpuAdmission) }).submit(forgedRequest);
assert.equal(forgedSnapshot.status, 'running');
assert.equal(forgedBackend.submits.length, 1);
assert.equal(forgedBackend.submits[0].preparedArtifactDigest, contentDigest('prepared-artifact'),
  'the submitted evidence identity must be the admitted one, never the caller-supplied one');
checks += 1;

// A target that disagrees with the admission is not a run on that target.
const retargeted = requestFor(gpuManifest, gpuAdmission, { target: NPU_TARGET });
await rejects(() => createOperatorTestTool({ backend: backendFor({ targets: [GPU_TARGET, NPU_TARGET] }), packages: packagesFor(gpuManifest, gpuAdmission) }).submit(retargeted), 'PACKAGE_ADMISSION_CONFLICT');
// The manifest's own target must equal the admitted one too.
const manifestDrift = { ...gpuManifest, target: NPU_TARGET };
await rejects(() => createOperatorTestTool({ backend: backendFor({ targets: [NPU_TARGET] }), packages: packagesFor(manifestDrift, gpuAdmission) }).submit(requestFor(manifestDrift, gpuAdmission)), 'PACKAGE_ADMISSION_CONFLICT');
// A prepared artifact that changed since admission is refused before submission.
const staleBackend = backendFor();
await rejects(() => createOperatorTestTool({ backend: staleBackend, packages: packagesFor(gpuManifest, gpuAdmission, { failWith: { code: 'PACKAGE_PREPARED_ARTIFACT_CHANGED', message: 'stale' } }) }).submit(gpuRequest), 'PACKAGE_PREPARED_ARTIFACT_CHANGED');
ok(staleBackend.submits.length === 0, 'a stale prepared artifact must not be submitted');

// --- 4. 提交不明: an unusable receipt is uncertain, never a retry. --------
for (const [name, receipt] of [
  ['no task identity', {}],
  ['an unknown task status', { taskId: 'task-1', status: 'unknown_status' }],
  ['a null receipt', null],
]) {
  const backend = backendFor({ submit: async () => receipt });
  const tool = createOperatorTestTool({ backend, packages: packagesFor(gpuManifest, gpuAdmission) });
  await assert.rejects(() => tool.submit(gpuRequest), (error) => error.code === 'TEST_BACKEND_RESULT_INVALID' && error.details.executionUncertain === true && error.details.requestId === 'request-1', `a receipt with ${name} must be recorded uncertain`);
  checks += 1;
  ok(backend.submits.length === 1, `a receipt with ${name} must not cause a second submission`);
}

// A submission whose response never arrives is uncertain and is NOT resent.
const hungBackend = backendFor({ submit: hang });
const hungTool = createOperatorTestTool({ backend: hungBackend, packages: packagesFor(gpuManifest, gpuAdmission), requestTimeoutMs: 40 });
await assert.rejects(() => hungTool.submit(gpuRequest), (error) => error.code === 'TEST_TOOL_REQUEST_TIMEOUT' && error.details.executionUncertain === true);
checks += 1;
ok(hungBackend.submits.length === 1, 'a timed-out submission must not be resent');

// Reconciliation is by the frozen request identity, and it must not re-submit.
const reconciled = await hungTool.findByRequestId(gpuRequest.requestId, gpuRequest.missionId, gpuRequest);
assert.equal(reconciled.taskId, 'task-1');
assert.equal(hungBackend.lookups.length, 1);
ok(hungBackend.submits.length === 1, 'reconciliation must not add a submission');

// --- 5. 取消无回执: no receipt is not a released device. ------------------
const cancelHung = backendFor({ cancel: hang });
const cancelHungTool = createOperatorTestTool({ backend: cancelHung, packages: packagesFor(gpuManifest, gpuAdmission), requestTimeoutMs: 40 });
await assert.rejects(() => cancelHungTool.cancel('task-1'), (error) => error.code === 'TEST_TOOL_REQUEST_TIMEOUT' && error.details.executionUncertain === true);
checks += 1;

const requestOnly = await createOperatorTestTool({ backend: backendFor({ cancel: async (taskId) => ({ taskId, status: 'cancel_requested' }) }), packages: packagesFor(gpuManifest, gpuAdmission) }).cancel('task-1');
ok(isExecutionReleased(requestOnly) === false, 'a cancel that only reached "requested" is not a released device');
const refusedRelease = await createOperatorTestTool({ backend: backendFor({ cancel: async (taskId) => ({ taskId, status: 'cancelled', resourceRelease: { confirmed: false, status: 'quarantined' } }) }), packages: packagesFor(gpuManifest, gpuAdmission) }).cancel('task-1');
ok(isExecutionReleased(refusedRelease) === false, 'a terminal status without a confirmed release is not a released device');
ok(isResourceReleaseQuarantined(refusedRelease.resourceRelease) === true, 'an unconfirmed release must stay quarantined');
const released = await createOperatorTestTool({ backend: backendFor(), packages: packagesFor(gpuManifest, gpuAdmission) }).cancel('task-1');
ok(isExecutionReleased(released) === true, 'a cancel with a confirmed release is the only releasable outcome');

// --- 6. The seam is target-neutral: a second adapter needs no new gate. ---
const npuManifest = manifestFor({ target: NPU_TARGET, adapter: NPU_ADAPTER });
const npuAdmission = admissionFor(npuManifest);
const npuBackend = backendFor({ targets: [NPU_TARGET], adapters: [NPU_ADAPTER] });
const npuSnapshot = await createOperatorTestTool({ backend: npuBackend, packages: packagesFor(npuManifest, npuAdmission) }).submit(requestFor(npuManifest, npuAdmission));
assert.equal(npuSnapshot.status, 'running');
assert.equal(npuBackend.submits.length, 1);
assert.equal(npuBackend.submits[0].target.device, 'npu', 'the second adapter runs on its own target through the same port');
ok(npuBackend.submits[0].preparedArtifactDigest === npuAdmission.preparedArtifactDigest, 'the second adapter inherits the same evidence rule');

console.log(`[target-adapter-contract] ${checks} target/adapter mismatch, drift, uncertain-submission, unreleased-cancel and bad-evidence checks passed (declared doubles; no GPU, driver, provider or run started)`);
