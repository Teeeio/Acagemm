import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createExecutionPackageStore } from '../client-runtime/execution-package-store.mjs';
import { canonicalJson, contentDigest } from '../client-runtime/execution-package-contract.mjs';
import { createSharedGpuExperienceVerifier, createMetaxC500ExperienceVerifier, createSharedGpuExperiencePreflight } from '../client-runtime/application/shared-gpu-experience-verifier.mjs';
import { createRoundExperienceService } from '../client-runtime/application/round-experience-service.mjs';
import { createExperienceService } from '../client-runtime/application/experience-service.mjs';
import { emptyExperienceStore } from '../client-runtime/experience-contract.mjs';

const digest = (char) => 'sha256:' + char.repeat(64);
{
  const controller = new AbortController(); const deadline = '2026-10-14T18:00:00.000Z'; let calls = 0;
  const preflight = createSharedGpuExperiencePreflight({ environmentId: 'local-shared-gpu', environmentResolver: { resolve: async (id, options) => {
    calls++; assert.deepEqual(options, { refresh: false, signal: controller.signal, deadline });
    return { id, digest: digest('c') };
  } } });
  assert.deepEqual(await preflight({ observation: { environmentDigest: digest('c') }, signal: controller.signal, deadline }), { environmentDigest: digest('c') });
  assert.equal(calls, 1);
  console.log('[shared-gpu-experience-preflight] cancellation/deadline reach the existing resolver without forced refresh');
}

{
  let current = digest('c'); let calls = 0;
  const preflight = createSharedGpuExperiencePreflight({ environmentId: 'local-shared-gpu',
    environmentResolver: { resolve: async (id, options) => { assert.deepEqual(options, { refresh: false, signal: input.signal, deadline: input.deadline }); calls++; return { id, digest: current }; } } });
  const input = { observation: { environmentDigest: digest('c') }, signal: new AbortController().signal };
  assert.equal((await preflight(input)).environmentDigest, digest('c'));
  current = digest('d');
  await assert.rejects(preflight(input), (error) => error.code === 'PACKAGE_ENVIRONMENT_CHANGED');
  const abort = new AbortController(); abort.abort(Error('cancelled preflight'));
  await assert.rejects(preflight({ ...input, signal: abort.signal }), /cancelled preflight/);
  assert.equal(calls, 2, 'an aborted preflight starts no environment query');
  const lateAbort = new AbortController();
  const slow = createSharedGpuExperiencePreflight({ environmentId: 'local-shared-gpu',
    environmentResolver: { resolve: async (id) => { lateAbort.abort(Error('late cancellation')); return { id, digest: digest('c') }; } } });
  await assert.rejects(slow({ ...input, signal: lateAbort.signal }), /late cancellation/);
  console.log('[shared-gpu-experience-preflight] identity drift and abort fail closed');
}
const evidence = {
  missionId: 'MIS_VERIFIER', candidateId: 'candidate-01', runId: 'run-01',
  patchDigest: digest('a'), packageDigest: digest('b'), environmentDigest: digest('c'), acceptanceDigest: digest('d'),
  hardware: 'nvidia-gpu', executionMode: 'gpu', outcome: 'passed', operation: 'test', liveHardware: true,
};
const packageBinding = {
  packageDigest: evidence.packageDigest, admissionId: 'admission-01', preparedArtifactDigest: digest('e'),
  environmentDigest: evidence.environmentDigest, acceptanceDigest: evidence.acceptanceDigest,
  workspaceId: 'MIS_VERIFIER', target: { platform: 'nvidia-cuda', device: 'gpu' }, build: {}, adapter: { id: 'python-shared-gpu', version: '1', languages: ['python'] },
};
let admissionCalls = 0;
const verifier = createSharedGpuExperienceVerifier({
  executionPackageStore: { verifyAdmission: async (request) => { admissionCalls += 1; assert.equal(request.packageDigest, evidence.packageDigest); return { manifest: {}, environment: {}, admission: { preparedArtifactDigest: packageBinding.preparedArtifactDigest } }; } },
  packageAdapter: { verifyPreparedArtifact: async ({ preparedArtifactDigest }) => ({ valid: preparedArtifactDigest === packageBinding.preparedArtifactDigest }) },
  now: () => 1_000,
});
const state = { activeMissionId: 'MIS_VERIFIER', benchmark: { status: 'complete', purpose: 'candidate', candidate: { id: evidence.candidateId, digest: evidence.patchDigest }, executionPackage: packageBinding, result: { experienceEvidence: evidence } } };
const mission = { id: 'MIS_VERIFIER', workspaceId: 'MIS_VERIFIER' };
assert.deepEqual(await verifier({ state, mission, observation: { evidence } }), { verified: true, evidence, summary: 'Trusted shared-GPU package admission admission-01 and prepared artifact were revalidated; development evidence remains non-publishable.' });
assert.equal(admissionCalls, 1);
assert.equal((await verifier({ state, mission, observation: { evidence: { ...evidence, candidateId: 'other' } } })).verified, false);
const workerClaim = { ...state, benchmark: { ...state.benchmark, result: { experienceEvidence: { ...evidence, verified: true } } } };
assert.equal((await verifier({ state: workerClaim, mission, observation: { evidence } })).verified, false, 'worker-provided flags cannot authorize evidence');

const queueVerifier = createSharedGpuExperienceVerifier({
  executionPackageStore: { verifyAdmission: async () => ({ manifest: {}, environment: {}, admission: { preparedArtifactDigest: packageBinding.preparedArtifactDigest } }) },
  packageAdapter: { verifyPreparedArtifact: async () => ({ valid: true }) },
  readTask: async (taskId) => ({ taskId, status: 'completed', resourceRelease: { confirmed: true }, result: { experienceEvidence: { ...evidence, patchDigest: `sha256:${'a'.repeat(64)}` } } }),
});
const queuedState = { ...state, benchmark: { ...state.benchmark, testTaskId: 'queue-01' } };
assert.equal((await queueVerifier({ state: queuedState, mission, observation: { evidence } })).verified, true, 'queue receipt may use prefixed digests');
const quarantined = createSharedGpuExperienceVerifier({
  executionPackageStore: { verifyAdmission: async () => ({ manifest: {}, environment: {}, admission: { preparedArtifactDigest: packageBinding.preparedArtifactDigest } }) },
  packageAdapter: { verifyPreparedArtifact: async () => ({ valid: true }) },
  readTask: async (taskId) => ({ taskId, status: 'completed', resourceRelease: { confirmed: false }, result: { experienceEvidence: evidence } }),
});
assert.equal((await quarantined({ state: queuedState, mission, observation: { evidence } })).code, 'EXECUTION_PACKAGE_QUEUE_NOT_TERMINAL');
// --- Real runner key order ---------------------------------------------------------------
// tools/local-shared-gpu-runner.py appends `architecture` after `liveHardware`, while
// production canonicalization (experience-contract normalizedEvidence) writes it after
// `hardware`. Equal values in those two orders must verify through the production
// round.record canonicalization and the trusted verifier; key order is not identity, but
// declared values, omitted fields, unknown extras and bindings still have to match exactly.
const archDigest = (char) => `sha256:${char.repeat(64)}`;
const runnerEvidence = {
  missionId: 'MIS_ARCH', candidateId: 'candidate-arch', runId: 'run-arch',
  patchDigest: archDigest('1'), packageDigest: archDigest('2'), environmentDigest: archDigest('3'), acceptanceDigest: archDigest('4'),
  hardware: 'nvidia-gpu', executionMode: 'gpu', outcome: 'passed', operation: 'test', liveHardware: true,
  architecture: 'sm86', // appended last, exactly like the real runner receipt
};
const archPackageBinding = {
  packageDigest: runnerEvidence.packageDigest, admissionId: 'admission-arch', preparedArtifactDigest: archDigest('5'),
  environmentDigest: runnerEvidence.environmentDigest, acceptanceDigest: runnerEvidence.acceptanceDigest,
  workspaceId: 'MIS_ARCH', target: { platform: 'nvidia-cuda', device: 'gpu' }, build: {}, adapter: { id: 'python-shared-gpu', version: '1', languages: ['python'] },
};
const archMission = { id: 'MIS_ARCH', projectId: 'PROJ_ARCH', workspaceId: 'MIS_ARCH', hardware: ['nvidia-gpu'], tags: [] };
const archState = () => ({
  activeMissionId: 'MIS_ARCH',
  benchmark: {
    status: 'complete', purpose: 'candidate', testTaskId: 'queue-arch',
    candidate: { id: runnerEvidence.candidateId, digest: runnerEvidence.patchDigest },
    executionPackage: { ...archPackageBinding },
    result: { experienceEvidence: runnerEvidence },
  },
});
const archVerifier = ({ queueEvidence = runnerEvidence } = {}) => createSharedGpuExperienceVerifier({
  executionPackageStore: { verifyAdmission: async () => ({ manifest: {}, environment: {}, admission: { preparedArtifactDigest: archPackageBinding.preparedArtifactDigest } }) },
  packageAdapter: { verifyPreparedArtifact: async ({ preparedArtifactDigest }) => ({ valid: preparedArtifactDigest === archPackageBinding.preparedArtifactDigest }) },
  readTask: async (taskId) => ({ taskId, status: 'completed', resourceRelease: { confirmed: true }, result: { experienceEvidence: queueEvidence } }),
  now: () => 1_000,
});
let archStore = emptyExperienceStore();
let archIds = 0;
const archExperienceService = createExperienceService({
  repository: {
    read: async () => structuredClone(archStore),
    transact: (fn) => { const draft = structuredClone(archStore); const output = fn(draft); if (output.changed) { draft.revision += 1; archStore = draft; } return structuredClone(output.result); },
  },
  now: () => '2026-09-12T00:00:00.000Z',
  createId: () => `arch-experience-${++archIds}`,
});
const archResolveAccess = ({ mission }) => ({ projectId: mission.projectId, allowedProjectIds: [] });
const archTimers = { setTimeout, clearTimeout };
let observedCanonical = null;
const capturingVerifier = (args) => { observedCanonical = args.observation.evidence; return archVerifier()(args); };
const archService = createRoundExperienceService({
  experienceService: archExperienceService, resolveAccess: archResolveAccess,
  verifyObservationEvidence: capturingVerifier, timers: archTimers, timeoutMs: 500,
});
assert.equal(Object.keys(runnerEvidence).at(-1), 'architecture', 'the runner receipt keeps architecture at the tail');
const recorded = await archService.record({ state: archState(), mission: archMission, observation: { evidence: runnerEvidence, evidenceRefs: ['result.json'] } });
assert.equal(recorded.status, 'skipped', 'equal evidence verifies, but this legacy manifest double has no original typed task');
assert.equal(recorded.code, 'ROUND_EXPERIENCE_SCOPE_UNAVAILABLE');
assert.equal(observedCanonical.architecture, 'sm86');
assert.equal(Object.keys(observedCanonical).indexOf('architecture'), Object.keys(observedCanonical).indexOf('hardware') + 1, 'production canonicalization places architecture after hardware');
assert.notEqual(Object.keys(runnerEvidence).indexOf('architecture'), Object.keys(observedCanonical).indexOf('architecture'));
assert.equal(archStore.records.length, 0, 'unknown original dtype/shape must not create a new broad observation');

const trustedVerifier = archVerifier();
assert.equal((await trustedVerifier({ state: archState(), mission: archMission, observation: { evidence: observedCanonical } })).verified, true, 'tail-order persisted evidence equals canonical observation');
const canonicalizeOnly = async (raw) => {
  let captured = null;
  const probe = createRoundExperienceService({
    experienceService: archExperienceService, resolveAccess: archResolveAccess, timers: archTimers, timeoutMs: 500,
    verifyObservationEvidence: async ({ observation }) => { captured = observation.evidence; return { verified: false, code: 'PROBE_ONLY' }; },
  });
  await probe.record({ state: archState(), mission: archMission, observation: { evidence: raw } });
  return captured;
};
const withoutArchitecture = { ...runnerEvidence };
delete withoutArchitecture.architecture;
const canonicalWithoutArchitecture = await canonicalizeOnly(withoutArchitecture);

const conflictingState = archState();
conflictingState.benchmark.result.experienceEvidence = { ...runnerEvidence, architecture: 'sm100' };
assert.equal((await trustedVerifier({ state: conflictingState, mission: archMission, observation: { evidence: observedCanonical } })).code, 'EXECUTION_PACKAGE_EVIDENCE_MISMATCH', 'sm100 and sm86 are not equal');
assert.equal((await trustedVerifier({ state: archState(), mission: archMission, observation: { evidence: canonicalWithoutArchitecture } })).verified, false, 'a declared architecture cannot match an omitted one');
const omittedState = archState();
omittedState.benchmark.result.experienceEvidence = withoutArchitecture;
assert.equal((await trustedVerifier({ state: omittedState, mission: archMission, observation: { evidence: observedCanonical } })).verified, false, 'an omitted architecture cannot match a declared one');
const extraState = archState();
extraState.benchmark.result.experienceEvidence = { ...runnerEvidence, verified: true };
assert.equal((await trustedVerifier({ state: extraState, mission: archMission, observation: { evidence: observedCanonical } })).verified, false, 'unknown extra fields must fail closed');
assert.equal((await trustedVerifier({ state: archState(), mission: archMission, observation: { evidence: { ...observedCanonical, verified: true } } })).verified, false, 'unknown extra observation fields must fail closed');
const digestConflict = await canonicalizeOnly({ ...runnerEvidence, packageDigest: archDigest('9') });
assert.equal((await trustedVerifier({ state: archState(), mission: archMission, observation: { evidence: digestConflict } })).verified, false, 'key order does not relax digest values');
const bindingState = archState();
bindingState.benchmark.executionPackage.packageDigest = archDigest('9');
assert.equal((await trustedVerifier({ state: bindingState, mission: archMission, observation: { evidence: observedCanonical } })).code, 'EXECUTION_PACKAGE_BINDING_MISMATCH', 'a changed binding field still rejects');
assert.equal((await archVerifier({ queueEvidence: { ...runnerEvidence, architecture: 'sm100' } })({ state: archState(), mission: archMission, observation: { evidence: observedCanonical } })).code, 'EXECUTION_PACKAGE_QUEUE_RESULT_MISMATCH', 'a queue receipt with a different architecture rejects');
assert.equal(archStore.records.length, 0, 'rejected and typed-scope-unavailable observations are not recorded');
console.log('[shared-gpu-experience-verifier] admission, artifact, candidate and worker-flag checks passed');
console.log('[shared-gpu-experience-verifier] real runner key order and fail-closed architecture checks passed');

// C500 uses its own receipt identity and the existing queue/package ports.
{
  const evidence = { missionId: 'MIS_C500', candidateId: 'candidate-c500', runId: 'run-c500',
    patchDigest: digest('a'), packageDigest: digest('b'), environmentDigest: digest('c'), acceptanceDigest: digest('d'),
    hardware: 'C500', executionMode: 'gpu', outcome: 'passed', operation: 'test', liveHardware: true };
  const binding = { packageDigest: evidence.packageDigest, environmentDigest: evidence.environmentDigest,
    acceptanceDigest: evidence.acceptanceDigest, admissionId: 'admission-c500', preparedArtifactDigest: digest('e'),
    workspaceId: 'MIS_C500', target: { platform: 'metax-maca', device: 'gpu' }, build: {},
    adapter: { id: 'python-metax-c500', version: '1', languages: ['python'] } };
  const result = { status: 'completed', publishable: false, experienceEvidence: evidence, executionPackage: binding,
    correctness: { status: 'passed', passed: true }, benchmark: [{ profile: 'primary' }],
    environment: { source: 'metax-c500', hardware: 'C500', executionMode: 'gpu', liveHardware: true, publishable: false,
      targetProbe: { vendor: 'metax', deviceName: 'C500 CPU fixture', versions: { driver: 'fixture', maca: 'fixture' } } } };
  const payload = { ...binding, missionId: 'MIS_C500', requestId: 'run-c500', purpose: 'candidate',
    candidate: { id: evidence.candidateId, digest: evidence.patchDigest } };
  const queue = { taskId: 'queue-c500', status: 'completed', resourceRelease: { confirmed: true }, payload, result };
  const state = { activeMissionId: 'MIS_C500', appliedCandidateId: evidence.candidateId, benchmark: {
    purpose: 'candidate', status: 'complete', testTaskId: queue.taskId, resourceRelease: { confirmed: true },
    candidate: payload.candidate, executionPackage: binding, result } };
  const mission = { id: 'MIS_C500', projectId: 'PROJ_C500', workspaceId: 'MIS_C500', hardware: ['C500'], tags: [] };
  let queueRecord = structuredClone(queue); let verifiedCalls = 0;
  const verifier = createMetaxC500ExperienceVerifier({ readTask: async () => queueRecord,
    executionPackageStore: { verifyAdmission: async () => { verifiedCalls++; return { manifest: {}, environment: {}, admission: { preparedArtifactDigest: binding.preparedArtifactDigest } }; } },
    packageAdapter: { verifyPreparedArtifact: async () => ({ valid: true }) } });
  const verify = (inputState = state, inputEvidence = evidence) => verifier({ state: inputState, mission, observation: { evidence: inputEvidence } });
  assert.equal((await verify()).verified, true, 'bound C500 success reuses trusted package/queue verification');
  assert.equal(verifiedCalls, 1);
  // Production record canonicalizes C500 to c500 before invoking the verifier.
  // Exercise that composition, not only the raw runner receipt accepted above.
  let canonicalC500 = null;
  const sourceBefore = JSON.stringify({ state, queueRecord, evidence });
  const recordService = createRoundExperienceService({
    experienceService: archExperienceService, resolveAccess: archResolveAccess, timers: archTimers, timeoutMs: 500,
    verifyObservationEvidence: input => { canonicalC500 = input.observation.evidence; return verifier(input); },
  });
  const recorded = await recordService.record({ state, mission, observation: { evidence, evidenceRefs: ['c500-result.json'] } });
  assert.equal(canonicalC500.hardware, 'c500', 'real experience contract canonicalizes the runner hardware');
  assert.equal(recorded.status, 'skipped', 'canonical C500 evidence verifies but manifest={} has no original typed task');
  assert.equal(recorded.code, 'ROUND_EXPERIENCE_SCOPE_UNAVAILABLE');
  assert.equal(JSON.stringify({ state, queueRecord, evidence }), sourceBefore, 'verification preserves original runner and queue bytes');
  assert.equal((await verify(state, canonicalC500)).verified, true, 'canonical observation also passes the direct public verifier');
  for (const hardware of ['C550', 'Ascend910B', 'nvidia-gpu', 'metax-c500', 'cpu']) {
    assert.equal((await verify(state, { ...canonicalC500, hardware: hardware.toLowerCase() })).verified, false,
      `${hardware} is not an alias for the C500 observation`);
  }
  for (const mutate of [
    value => { value.result.environment.source = 'local-shared-gpu'; },
    value => { value.result.experienceEvidence.hardware = 'C550'; },
    value => { value.result.environment.hardware = 'c500'; },
    value => { value.result.environment.targetProbe.testDouble = true; },
    value => { value.result.environment.targetProbe.versions.driver = ''; },
    value => { value.payload.preparedArtifactDigest = digest('f'); },
    value => { value.payload.candidate.digest = digest('f'); },
    value => { value.result.benchmark = []; },
    value => { value.resourceRelease.confirmed = false; },
  ]) {
    queueRecord = structuredClone(queue); mutate(queueRecord);
    assert.equal((await verify()).verified, false, 'conflicting/unreleased C500 queue receipt rejects');
  }
  queueRecord = structuredClone(queue);
  const wrongTarget = structuredClone(state); wrongTarget.benchmark.executionPackage.target.platform = 'nvidia-cuda';
  assert.equal((await verify(wrongTarget)).verified, false);
  assert.equal((await verify(state, { ...evidence, hardware: 'nvidia-gpu' })).verified, false);
  // Actual Production projection appends exactly the payload's semanticBinding.
  queueRecord = structuredClone(queue);
  mission.semanticSnapshot = { digest: digest('f') };
  queueRecord.payload.semanticBinding = { semanticDigest: digest('f'), oracleDigest: digest('d') };
  const semanticState = structuredClone(state);
  semanticState.benchmark.result.semanticBinding = structuredClone(queueRecord.payload.semanticBinding);
  assert.equal((await verify(semanticState)).verified, true, 'host semantic projection matches immutable queue payload');
  queueRecord.result.semanticBinding = { semanticDigest: digest('a') };
  assert.equal((await verify(semanticState)).verified, false, 'conflicting worker semantic field must not be overwritten');
  delete queueRecord.result.semanticBinding;
  semanticState.benchmark.result.extraWorkerValue = true;
  assert.equal((await verify(semanticState)).verified, false, 'other whole-result differences still reject');
  queueRecord = structuredClone(queue);
  const failed = structuredClone(state); failed.benchmark.result.status = 'failed';
  assert.equal((await verify(failed)).verified, false, 'unwired C500 failed receipt remains unavailable');
  console.log('[c500-experience-verifier] strict target, queue, release and package identity passed (CPU ports)');
}

const upperNvidiaState = archState();
upperNvidiaState.benchmark.result.experienceEvidence = { ...runnerEvidence, hardware: 'NVIDIA-GPU' };
assert.equal((await archVerifier({ queueEvidence: upperNvidiaState.benchmark.result.experienceEvidence })({
  state: upperNvidiaState, mission: archMission, observation: { evidence: observedCanonical },
})).verified, true, 'NVIDIA evidence uses the same canonical hardware comparison');
for (const hardware of ['C550', 'Ascend910B', 'C500']) {
  assert.equal((await trustedVerifier({ state: archState(), mission: archMission,
    observation: { evidence: { ...observedCanonical, hardware } } })).verified, false,
  `${hardware} does not become NVIDIA evidence through case normalization`);
}

// Real private CAS + public terminal verifier/service. Adapter I/O is a CPU
// contract double with a real immutable native-file witness, never live GPU evidence.
{
  const root = await mkdtemp(path.join(os.tmpdir(), 'recorded-gpu-experience-'));
  try {
    let clock = Date.parse('2026-10-18T01:00:00.000Z'), rejectProbe = false, probes = 0;
    const target = { platform: 'metax-maca', device: 'gpu' };
    const adapterIdentity = { id: 'python-metax-c500', version: '1' };
    const environment = { id: 'metax-c500', target, digest: contentDigest('original full environment'),
      isolation: { kind: 'shared-host-gpu', enforced: false },
      policy: { allowSharedHostGpu: true, packageBoundary: 'adapter-enforced' },
      observed: { vendor: 'metax', deviceName: 'C500 CPU contract fixture',
        timer: { kind: 'maca-torch-event', validated: true }, versions: { driver: 'original-driver', maca: 'original-maca' } },
      versionPolicy: { driver: 'original-driver', maca: 'original-maca' } };
    const nativePath = path.join(root, 'owned-native.bin'), nativeBytes = Buffer.from('original-owned-native-artifact');
    await writeFile(nativePath, nativeBytes);
    const preparedArtifactDigest = contentDigest(nativeBytes);
    const adapter = { version: '1', languages: ['python'],
      prepare: async ({ packageDigest, environment: actual }) => ({ status: 'ready', packageDigest,
        environmentDigest: actual.digest, preparedArtifactDigest, resourceRelease: { confirmed: true } }),
      verifyPreparedArtifact: async ({ environment: actual, preparedArtifactDigest: expected }) => ({
        valid: canonicalJson(actual) === canonicalJson(environment) && expected === preparedArtifactDigest
          && contentDigest(await readFile(nativePath)) === preparedArtifactDigest,
      }),
    };
    const environments = { resolve: async () => { probes++; if (rejectProbe) throw Error('Recorded audit must not resolve the current device'); return structuredClone(environment); } };
    const store = createExecutionPackageStore({ rootDir: path.join(root, 'packages'), environments,
      adapters: { [adapterIdentity.id]: adapter }, now: () => new Date(clock), admissionTtlMs: 60000 });
    const runPy = 'def run(x):\n    return x\n', oracleRunPy = 'def run(x):\n    return x.clone()\n';
    const candidateDigest = contentDigest('candidate workspace');
    const pkg = await store.assemble({ language: 'python', adapter: adapterIdentity,
      binding: { missionId: 'MIS_RECORDED', workspaceId: 'MIS_RECORDED', candidateId: 'candidate-recorded', candidateDigest },
      environmentId: environment.id, candidateEntrypoint: 'run.py', candidateFiles: { 'run.py': runPy },
      acceptance: { entrypoint: 'oracle.py', files: { 'oracle.py': oracleRunPy },
        testSpec: { correctness: { cases: ['fixed-case'] }, benchmark: { profiles: ['primary'] } }, semanticDigest: contentDigest('semantics') } });
    const admitted = await store.prepare(pkg.packageDigest);
    assert.equal(typeof store.verifyRecordedExecution, 'function', 'record audit requires an explicit read-only package capability');
    assert.deepEqual(admitted.environmentSnapshot, environment, 'new admission protects the complete validated environment');
    const payload = { requestId: 'request-recorded', purpose: 'candidate', missionId: 'MIS_RECORDED', workspaceId: 'MIS_RECORDED',
      candidate: { id: 'candidate-recorded', digest: candidateDigest }, packageDigest: pkg.packageDigest,
      admissionId: admitted.admissionId, preparedArtifactDigest, environmentDigest: environment.digest,
      acceptanceDigest: pkg.manifest.acceptance.digest, target, build: pkg.manifest.build, adapter: pkg.manifest.adapter,
      checks: ['correctness', 'benchmark'], deadline: new Date(clock + 30000).toISOString(), limits: { timeoutSeconds: 30 },
      matrix: { testSpec: { correctness: { cases: ['fixed-case'] }, benchmark: { profiles: ['primary'] } } }, runPy, oracleRunPy };
    const bindingKeys = ['packageDigest', 'admissionId', 'preparedArtifactDigest', 'environmentDigest', 'acceptanceDigest', 'workspaceId', 'target', 'build', 'adapter'];
    const binding = Object.fromEntries(bindingKeys.map(key => [key, payload[key]]));
    const evidence = { missionId: payload.missionId, candidateId: payload.candidate.id, runId: payload.requestId,
      patchDigest: candidateDigest, packageDigest: pkg.packageDigest, environmentDigest: environment.digest,
      acceptanceDigest: payload.acceptanceDigest, hardware: 'C500', executionMode: 'gpu', outcome: 'passed', operation: 'test', liveHardware: true };
    const result = { status: 'completed', publishable: false, correctness: { status: 'passed', passed: true },
      benchmark: [{ profile: 'primary' }], executionPackage: binding, experienceEvidence: evidence,
      measurementBinding: { candidateSourceDigest: contentDigest(runPy), oracleDigest: contentDigest(oracleRunPy),
        binding: { candidateDigest, runId: payload.requestId, taskId: 'backend-recorded' } },
      environment: { source: 'metax-c500', hardware: 'C500', executionMode: 'gpu', liveHardware: true, publishable: false,
        targetProbe: structuredClone(environment.observed), executionPackage: binding } };
    const originalTask = { taskId: 'queue-recorded', remoteTaskId: 'backend-recorded', status: 'completed', payload, result,
      executionStartedAt: new Date(clock + 1000).toISOString(), completedAt: new Date(clock + 2000).toISOString(), resourceRelease: { confirmed: true },
      dispatchClaim: null, cancelClaim: null };
    let task = structuredClone(originalTask), admissionCalls = 0;
    const recordOnlyStore = { ...store, verifyAdmission: async () => { admissionCalls++; throw Error('Recorded audit must not create execution admission'); } };
    const verifier = createMetaxC500ExperienceVerifier({ executionPackageStore: recordOnlyStore, packageAdapter: adapter,
      readTask: async () => structuredClone(task) });
    const mission = { id: payload.missionId, projectId: 'PROJ_RECORDED', workspaceId: payload.workspaceId, hardware: ['C500'], tags: [] };
    const state = { activeMissionId: mission.id, appliedCandidateId: payload.candidate.id,
      missionBudgetStartedAt: new Date(clock).toISOString(), missionBudgetMs: 2400000,
      benchmark: { purpose: 'candidate', status: 'complete', testTaskId: task.taskId,
        resourceRelease: { confirmed: true }, candidate: payload.candidate, executionPackage: binding, result } };
    const verify = () => verifier({ state, mission, observation: { evidence } });
    const tree = async directory => {
      const rows = [];
      for (const name of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
        const full = path.join(directory, name.name);
        if (name.isDirectory()) for (const row of await tree(full)) rows.push([name.name + '/' + row[0], row[1]]);
        else rows.push([name.name, contentDigest(await readFile(full))]);
      }
      return rows;
    };
    clock += 86400000; rejectProbe = true;
    const before = await tree(root), probesBefore = probes, stateBefore = structuredClone(state);
    assert.equal((await verify()).verified, true, 'released original execution verifies after TTL without probing the present device');
    const recordService = createRoundExperienceService({ experienceService: archExperienceService, resolveAccess: archResolveAccess,
      timers: archTimers, timeoutMs: 1000, verifyObservationEvidence: verifier });
    assert.equal((await recordService.preflightCollection({ state, mission })).status, 'skipped', 'record-only composition installs no device warm-up port');
    const untyped = await recordService.record({ state, mission, observation: { evidence, evidenceRefs: ['recorded-result.json'] } });
    assert.equal(untyped.status, 'skipped', 'the original package fixture intentionally lacks typed tensor/primary facts');
    assert.equal(untyped.code, 'ROUND_EXPERIENCE_SCOPE_UNAVAILABLE');
    assert.equal(probes, probesBefore); assert.equal(admissionCalls, 0);
    assert.deepEqual(await tree(root), before, 'record audit writes no package/admission/preparation record');
    assert.deepEqual(state, stateBefore, 'record audit preserves original Mission clock and result');
    for (const mutate of [
      value => { value.executionStartedAt = null; },
      value => { value.executionStartedAt = admitted.expiresAt; value.completedAt = new Date(Date.parse(admitted.expiresAt) + 1).toISOString(); },
      value => { value.executionStartedAt = new Date(Date.parse(admitted.issuedAt) - 1).toISOString(); },
      value => { value.resourceRelease.confirmed = false; },
      value => { value.dispatchClaim = { id: 'still-owned' }; },
      value => { value.remoteTaskId = 'another-backend'; },
      value => { value.payload.deadline = value.executionStartedAt; },
      value => { value.payload.acceptanceDigest = contentDigest('foreign spec'); },
      value => { value.payload.matrix.testSpec.benchmark.profiles = ['foreign']; },
      value => { value.payload.runPy = 'changed executed source'; },
      value => { value.result.executionPackage.environmentDigest = contentDigest('foreign environment'); },
    ]) {
      task = structuredClone(originalTask); mutate(task);
      assert.equal((await verify()).verified, false, 'incomplete or conflicting original execution remains unavailable');
    }
    task = structuredClone(originalTask);
    const admissionPath = path.join(root, 'packages/admissions', admitted.admissionId.slice(7) + '.json');
    const admissionBytes = await readFile(admissionPath);
    const changedProbe = structuredClone(originalTask); changedProbe.result.environment.targetProbe.versions.driver = 'foreign-original-driver';
    await assert.rejects(() => store.verifyRecordedExecution({ task: changedProbe }), error => error.code === 'PACKAGE_RECORDED_EXECUTION_CONFLICT');
    const expiredTask = structuredClone(originalTask);
    expiredTask.executionStartedAt = admitted.expiresAt; expiredTask.completedAt = new Date(Date.parse(admitted.expiresAt) + 1000).toISOString();
    expiredTask.payload.deadline = new Date(Date.parse(admitted.expiresAt) + 30000).toISOString();
    await assert.rejects(() => store.verifyRecordedExecution({ task: expiredTask }), error => error.code === 'PACKAGE_ADMISSION_EXPIRED');
    const changedAdmission = JSON.parse(admissionBytes); changedAdmission.environmentSnapshot.versionPolicy.driver = 'rewritten';
    await writeFile(admissionPath, canonicalJson(changedAdmission));
    await assert.rejects(() => store.verifyRecordedExecution({ task: originalTask }), error => error.code === 'PACKAGE_ADMISSION_CHANGED');
    await writeFile(admissionPath, admissionBytes);
    const legacy = JSON.parse(admissionBytes); delete legacy.environmentSnapshot;
    const legacyId = contentDigest(canonicalJson(legacy));
    await writeFile(path.join(root, 'packages/admissions', legacyId.slice(7) + '.json'), canonicalJson(legacy));
    const preparationPath = path.join(root, 'packages/preparations', pkg.packageDigest.slice(7) + '.json');
    const preparationBytes = await readFile(preparationPath);
    const preparation = JSON.parse(preparationBytes); preparation.admissionId = legacyId;
    await writeFile(preparationPath, canonicalJson(preparation));
    const legacyTask = structuredClone(task); legacyTask.payload.admissionId = legacyId;
    legacyTask.result.executionPackage.admissionId = legacyId; legacyTask.result.environment.executionPackage.admissionId = legacyId;
    await assert.rejects(() => store.verifyRecordedExecution({ task: legacyTask }), error => error.code === 'PACKAGE_RECORDED_ENVIRONMENT_UNAVAILABLE');
    task = legacyTask;
    const legacyProjection = structuredClone(state); legacyProjection.benchmark.result = structuredClone(legacyTask.result);
    legacyProjection.benchmark.executionPackage = structuredClone(legacyTask.result.executionPackage);
    assert.equal((await verifier({ state: legacyProjection, mission, observation: { evidence } })).code, 'PACKAGE_RECORDED_ENVIRONMENT_UNAVAILABLE', 'legacy unavailability stays explicit without current-device fallback');
    task = structuredClone(originalTask);
    await writeFile(preparationPath, preparationBytes);
    const superseded = JSON.parse(preparationBytes); superseded.preparationId = 'another-preparation';
    await writeFile(preparationPath, canonicalJson(superseded));
    assert.equal((await verify()).verified, false, 'superseded preparation still rejects historical collection');
    await writeFile(preparationPath, preparationBytes);
    const sourcePath = path.join(root, 'packages/blobs', pkg.manifest.layers.find(layer => layer.role === 'candidate').files[0].digest.slice(7));
    const sourceBytes = await readFile(sourcePath); await writeFile(sourcePath, 'tampered source');
    assert.equal((await verify()).verified, false, 'source content is still rehashed'); await writeFile(sourcePath, sourceBytes);
    await writeFile(nativePath, 'tampered native artifact');
    assert.equal((await verify()).verified, false, 'native materialization is still reverified'); await writeFile(nativePath, nativeBytes);
    assert.equal(probes, probesBefore, 'record refusal never falls back to device admission'); assert.equal(admissionCalls, 0);
    rejectProbe = false;
    const changedStore = createExecutionPackageStore({ rootDir: path.join(root, 'packages'),
      environments: { resolve: async () => ({ ...environment, digest: contentDigest('changed current runtime') }) },
      adapters: { [adapterIdentity.id]: adapter }, now: () => new Date(Date.parse(admitted.issuedAt) + 500) });
    await assert.rejects(() => changedStore.verifyAdmission(payload), error => error.code === 'PACKAGE_ENVIRONMENT_CHANGED', 'new execution must retain current-environment admission');
    console.log('[recorded-gpu-experience] real CAS, no resolver/admission calls, original clock, source/native/legacy/time/release negatives passed (CPU contract only)');
  } finally { await rm(root, { recursive: true, force: true }); }
}


// Independent CPU CAS fixture for source-namespaced MetaX observations. No code below
// executes a device, provider, kernel or model; success is software binding only.
for (const originalReported of [true, false]) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'reported-target-original-admission-'));
  try {
    let clock = Date.parse('2026-10-20T01:00:00.000Z'), denyCurrentProbe = false, probes = 0, admissionCalls = 0;
    const label = 'metax-reported-mxarchname-xcore_15.0-a';
    const target = { platform: 'metax-maca', device: 'gpu' };
    const adapterIdentity = { id: 'python-metax-c500', version: '1' };
    const originalProbe = { vendor: 'metax', deviceIndex: 2, deviceName: 'C500 synthetic original-admission CPU fixture',
      timer: { kind: 'maca-torch-event', validated: true }, versions: { driver: 'original-cpu-driver', maca: 'original-cpu-maca' },
      architecture: label, architectureObservation: { schemaVersion: 'operator-studio.metax-reported-architecture/v1',
        source: 'torch.cuda.get_device_properties', deviceIndex: 2, field: 'mxArchName', value: 'Xcore_15.0-A' } };
    if (!originalReported) { delete originalProbe.architecture; delete originalProbe.architectureObservation; }
    const environment = { id: 'metax-c500', target, digest: contentDigest(canonicalJson(originalProbe)),
      isolation: { kind: 'shared-host-gpu', enforced: false }, policy: { allowSharedHostGpu: true, packageBoundary: 'adapter-enforced' },
      observed: structuredClone(originalProbe), versionPolicy: { driver: 'original-cpu-driver', maca: 'original-cpu-maca' } };
    const nativeFile = path.join(root, 'owned-inert-native.bin'), nativeBytes = Buffer.from('inert CPU proof fixture, never loaded');
    await writeFile(nativeFile, nativeBytes);
    const preparedArtifactDigest = contentDigest(nativeBytes);
    const adapter = { version: '1', languages: ['python'],
      prepare: async ({ packageDigest, environment: actual }) => ({ status: 'ready', packageDigest,
        environmentDigest: actual.digest, preparedArtifactDigest, resourceRelease: { confirmed: true } }),
      verifyPreparedArtifact: async ({ environment: actual, preparedArtifactDigest: expected }) => ({
        valid: canonicalJson(actual) === canonicalJson(environment) && expected === preparedArtifactDigest
          && contentDigest(await readFile(nativeFile)) === preparedArtifactDigest }) };
    const store = createExecutionPackageStore({ rootDir: path.join(root, 'packages'),
      environments: { resolve: async () => { probes++; if (denyCurrentProbe) throw Error('No new device admission permitted'); return structuredClone(environment); } },
      adapters: { [adapterIdentity.id]: adapter }, now: () => new Date(clock), admissionTtlMs: 60000 });
    const runPy = 'def run(x):\n    return x\n', oracleRunPy = 'def run(x):\n    return x.clone()\n';
    const candidateDigest = contentDigest('target-label source fixture');
    const testSpec = { correctness: { cases: ['original-fixed-case'] }, benchmark: { profiles: ['primary'] } };
    const pkg = await store.assemble({ language: 'python', adapter: adapterIdentity,
      binding: { missionId: 'MIS_ORIGINAL_ARCH', workspaceId: 'MIS_ORIGINAL_ARCH', candidateId: 'candidate-arch', candidateDigest },
      environmentId: environment.id, candidateEntrypoint: 'run.py', candidateFiles: { 'run.py': runPy },
      acceptance: { entrypoint: 'oracle.py', files: { 'oracle.py': oracleRunPy }, testSpec, semanticDigest: contentDigest('fixed semantics') } });
    const admitted = await store.prepare(pkg.packageDigest);
    assert.deepEqual(admitted.environmentSnapshot.observed, originalProbe, 'original admission protects complete source API/field/raw value');
    const payload = { requestId: 'run-original-arch', purpose: 'candidate', missionId: 'MIS_ORIGINAL_ARCH', workspaceId: 'MIS_ORIGINAL_ARCH',
      candidate: { id: 'candidate-arch', digest: candidateDigest }, packageDigest: pkg.packageDigest,
      admissionId: admitted.admissionId, preparedArtifactDigest, environmentDigest: environment.digest,
      acceptanceDigest: pkg.manifest.acceptance.digest, target, build: pkg.manifest.build, adapter: pkg.manifest.adapter,
      checks: ['correctness', 'benchmark'], deadline: new Date(clock + 30000).toISOString(), limits: { timeoutSeconds: 30 },
      matrix: { testSpec }, runPy, oracleRunPy };
    const binding = Object.fromEntries(['packageDigest', 'admissionId', 'preparedArtifactDigest', 'environmentDigest',
      'acceptanceDigest', 'workspaceId', 'target', 'build', 'adapter'].map(key => [key, payload[key]]));
    const evidence = { missionId: payload.missionId, candidateId: payload.candidate.id, runId: payload.requestId,
      patchDigest: candidateDigest, packageDigest: pkg.packageDigest, environmentDigest: environment.digest,
      acceptanceDigest: payload.acceptanceDigest, hardware: 'C500', architecture: label,
      executionMode: 'gpu', outcome: 'passed', operation: 'test', liveHardware: true };
    if (!originalReported) delete evidence.architecture;
    const result = { status: 'completed', publishable: false, correctness: { status: 'passed', passed: true },
      benchmark: [{ profile: 'primary' }], executionPackage: binding, experienceEvidence: evidence,
      measurementBinding: { candidateSourceDigest: contentDigest(runPy), oracleDigest: contentDigest(oracleRunPy),
        binding: { candidateDigest, runId: payload.requestId, taskId: 'native-original-arch' } },
      environment: { source: 'metax-c500', hardware: 'C500', architecture: label, executionMode: 'gpu',
        liveHardware: true, publishable: false, targetProbe: structuredClone(originalProbe), executionPackage: binding } };
    if (!originalReported) delete result.environment.architecture;
    const originalTask = { taskId: 'queue-original-arch', remoteTaskId: 'native-original-arch', status: 'completed', payload, result,
      executionStartedAt: new Date(clock + 1000).toISOString(), completedAt: new Date(clock + 2000).toISOString(),
      resourceRelease: { confirmed: true }, dispatchClaim: null, cancelClaim: null };
    const mission = { id: payload.missionId, projectId: 'PROJ_ORIGINAL_ARCH', workspaceId: payload.workspaceId, hardware: ['C500'], tags: [] };
    const makeState = task => ({ activeMissionId: mission.id, appliedCandidateId: payload.candidate.id,
      missionBudgetStartedAt: new Date(clock).toISOString(), missionBudgetMs: 2400000,
      benchmark: { purpose: 'candidate', status: 'complete', testTaskId: task.taskId, resourceRelease: { confirmed: true },
        candidate: structuredClone(payload.candidate), executionPackage: structuredClone(binding), result: structuredClone(task.result) } });
    const recordOnlyStore = { ...store, verifyAdmission: async () => { admissionCalls++; throw Error('No fresh admission in recorded audit'); } };
    const verify = task => createMetaxC500ExperienceVerifier({ executionPackageStore: recordOnlyStore, packageAdapter: adapter,
      readTask: async () => structuredClone(task) })({ state: makeState(task), mission,
        observation: { evidence: structuredClone(task.result.experienceEvidence) } });
    const admissionPath = path.join(root, 'packages/admissions', admitted.admissionId.slice(7) + '.json');
    const originalAdmissionBytes = await readFile(admissionPath);
    const originalTaskBytes = canonicalJson(originalTask);
    const probesBefore = probes; clock += 86400000; denyCurrentProbe = true;
    assert.equal((await verify(originalTask)).verified, true, originalReported
      ? 'full original API observation + all mirrors verifies after TTL without new admission'
      : 'legacy original admission and every receipt omit both optional fields and still verify');
    if (originalReported) {
    for (const mutate of [
      task => { task.result.environment.architecture = 'sm86'; },
      task => { delete task.result.environment.architecture; },
      task => { delete task.result.experienceEvidence.architecture; },
      task => { task.result.experienceEvidence.architecture = null; },
      task => { task.result.environment.targetProbe.architectureObservation.source = 'untrusted-property-api'; },
      task => { task.result.environment.targetProbe.architectureObservation.extra = true; },
    ]) {
      const altered = structuredClone(originalTask); mutate(altered);
      const rejected = await verify(altered);
      assert.equal(rejected.verified, false, 'queue/state/observation all mirror the attack; optional-field checks must independently reject');
      assert.equal(rejected.code, 'EXECUTION_PACKAGE_EVIDENCE_MISMATCH');
    }
    // Change every current result/queue/evidence mirror to a second internally valid
    // label, leaving the immutable original admission exactly intact.
    const altered = structuredClone(originalTask);
    const replacement = 'metax-reported-gcnarchname-other_16.0';
    altered.result.environment.architecture = altered.result.environment.targetProbe.architecture = replacement;
    altered.result.experienceEvidence.architecture = replacement;
    altered.result.environment.targetProbe.architectureObservation = {
      schemaVersion: 'operator-studio.metax-reported-architecture/v1', source: 'torch.cuda.get_device_properties',
      deviceIndex: 2, field: 'gcnArchName', value: 'Other_16.0' };
    await assert.rejects(() => store.verifyRecordedExecution({ task: altered }),
      error => error.code === 'PACKAGE_RECORDED_EXECUTION_CONFLICT', 'self-consistent mirrors cannot rewrite the original observed property');
    const rejected = await verify(altered);
    assert.equal(rejected.verified, false);
    assert.equal(rejected.code, 'EXECUTION_PACKAGE_ADMISSION_INVALID', 'public verifier retains its existing admission-error mapping and refuses agreeing copies');
    } else {
      assert.equal(Object.hasOwn(admitted.environmentSnapshot.observed, 'architecture'), false);
      assert.equal(Object.hasOwn(admitted.environmentSnapshot.observed, 'architectureObservation'), false);
      // The old store checks original observed keys as a subset. These optional
      // additions therefore pass that original check, reaching the new public
      // verifier presence check rather than an unrelated CAS conflict.
      const addedOptional = structuredClone(originalTask);
      addedOptional.result.environment.architecture = label;
      addedOptional.result.environment.targetProbe.architecture = label;
      addedOptional.result.environment.targetProbe.architectureObservation = {
        schemaVersion: 'operator-studio.metax-reported-architecture/v1', source: 'torch.cuda.get_device_properties',
        deviceIndex: 2, field: 'mxArchName', value: 'Xcore_15.0-A' };
      addedOptional.result.experienceEvidence.architecture = label;
      for (const key of Object.keys(originalProbe)) {
        assert.deepEqual(addedOptional.result.environment.targetProbe[key], originalProbe[key], 'attack preserves every original protected probe fact');
      }
      await assert.doesNotReject(() => store.verifyRecordedExecution({ task: addedOptional }),
        'independent real CAS subset check must pass to establish the intended optional-presence branch');
      const rejected = await verify(addedOptional);
      assert.equal(rejected.verified, false, 'agreeing new result/queue/evidence fields cannot backfill an old original probe');
      assert.equal(rejected.code, 'EXECUTION_PACKAGE_EVIDENCE_MISMATCH', 'public original-probe presence guard rejects the addition after successful store verification');
    }
    assert.deepEqual(await readFile(admissionPath), originalAdmissionBytes, 'attack audit must not mutate original admission bytes');
    assert.equal(canonicalJson(originalTask), originalTaskBytes, 'task, original clocks and recorded probe remain byte-identical');
    assert.equal(probes, probesBefore); assert.equal(admissionCalls, 0);
    console.log('[reported-target-original-admission] ' + (originalReported ? 'reported source conflict and agreeing-copy refusal' : 'legacy positive, store-subset pass and public optional-addition refusal') + ' checked with real CPU CAS');
  } finally {
    const resolved = path.resolve(root), tempRoot = path.resolve(os.tmpdir());
    assert(resolved.startsWith(tempRoot + path.sep) && path.basename(resolved).startsWith('reported-target-original-admission-'));
    await rm(resolved, { recursive: true, force: true });
  }
}

// P4 independent proof tests: raw persisted result identity is separate from
// source/spec/acceptance. CPU fixtures never execute or qualify a GPU.
{
  const failures = [];
  const check = async (name, body) => { try { await body(); console.log('[p4-result-source] PASS ' + name); }
    catch (error) { failures.push({ name, error }); console.error('[p4-result-source] FAIL ' + name + ': ' + error.stack); } };
  await check('weak observation proof cannot invent complete result authority', async () => {
    const proof = await verifier({ state, mission, observation: { evidence } });
    assert.equal(proof.verified, true); assert.equal(Object.hasOwn(proof, 'resultSource'), false);
    const queueProof = await queueVerifier({ state: queuedState, mission, observation: { evidence } });
    assert.equal(queueProof.verified, true); assert.equal(Object.hasOwn(queueProof, 'resultSource'), false);
  });
  const directory = await mkdtemp(path.join(os.tmpdir(), 'p4-complete-result-proof-'));
  try {
    let clock = Date.parse('2026-10-20T12:00:00.000Z'), probes = 0, denyProbe = false, currentAdmissionCalls = 0;
    const target = { platform: 'metax-maca', device: 'gpu' };
    const originalProbe = { vendor: 'metax', deviceName: 'P4 inert CPU fixture',
      versions: { driver: 'cpu-fixture', maca: 'cpu-fixture' }, timer: { kind: 'maca-torch-event', validated: true } };
    const environment = { id: 'metax-c500', target, digest: contentDigest(canonicalJson(originalProbe)), observed: originalProbe,
      isolation: { kind: 'shared-host-gpu', enforced: false }, policy: { allowSharedHostGpu: true, packageBoundary: 'adapter-enforced' },
      versionPolicy: { driver: 'cpu-fixture', maca: 'cpu-fixture' } };
    const inertPath = path.join(directory, 'inert.bin'), inertBytes = Buffer.from('P4 CPU fixture, never loaded');
    await writeFile(inertPath, inertBytes);
    const artifactDigest = contentDigest(inertBytes), adapterIdentity = { id: 'python-metax-c500', version: '1' };
    const adapter = { version: '1', languages: ['python'], prepare: async ({ packageDigest, environment: actual }) => ({
      status: 'ready', packageDigest, environmentDigest: actual.digest, preparedArtifactDigest: artifactDigest, resourceRelease: { confirmed: true } }),
      verifyPreparedArtifact: async ({ preparedArtifactDigest }) => ({ valid: preparedArtifactDigest === artifactDigest
        && contentDigest(await readFile(inertPath)) === artifactDigest }) };
    const store = createExecutionPackageStore({ rootDir: path.join(directory, 'packages'),
      environments: { resolve: async () => { probes++; if (denyProbe) throw Error('P4 must not re-probe'); return structuredClone(environment); } },
      adapters: { [adapterIdentity.id]: adapter }, now: () => new Date(clock), admissionTtlMs: 60000 });
    const runPy = 'def run(x):\n    return x\n', oracleRunPy = 'def run(x):\n    return x.clone()\n';
    const candidateDigest = contentDigest('P4 candidate'), testSpec = { correctness: { cases: ['frozen-case'] }, benchmark: { profiles: ['primary'] } };
    const pkg = await store.assemble({ language: 'python', adapter: adapterIdentity,
      binding: { missionId: 'MIS_P4_RESULT', workspaceId: 'MIS_P4_RESULT', candidateId: 'p4-candidate', candidateDigest },
      environmentId: environment.id, candidateEntrypoint: 'run.py', candidateFiles: { 'run.py': runPy },
      acceptance: { entrypoint: 'oracle.py', files: { 'oracle.py': oracleRunPy }, testSpec, semanticDigest: contentDigest('P4 frozen semantics') } });
    const admission = await store.prepare(pkg.packageDigest);
    const payload = { requestId: 'p4-test-run', purpose: 'candidate', missionId: 'MIS_P4_RESULT', workspaceId: 'MIS_P4_RESULT',
      candidate: { id: 'p4-candidate', digest: candidateDigest }, packageDigest: pkg.packageDigest, admissionId: admission.admissionId,
      preparedArtifactDigest: artifactDigest, environmentDigest: environment.digest, acceptanceDigest: pkg.manifest.acceptance.digest,
      target, build: pkg.manifest.build, adapter: pkg.manifest.adapter, checks: ['correctness', 'benchmark'],
      deadline: new Date(clock + 30000).toISOString(), limits: { timeoutSeconds: 30 }, matrix: { testSpec }, runPy, oracleRunPy };
    const binding = Object.fromEntries(['packageDigest', 'admissionId', 'preparedArtifactDigest', 'environmentDigest',
      'acceptanceDigest', 'workspaceId', 'target', 'build', 'adapter'].map(key => [key, payload[key]]));
    const boundEvidence = { missionId: payload.missionId, candidateId: payload.candidate.id, runId: payload.requestId,
      patchDigest: candidateDigest, packageDigest: pkg.packageDigest, environmentDigest: environment.digest,
      acceptanceDigest: payload.acceptanceDigest, hardware: 'C500', executionMode: 'gpu', outcome: 'passed', operation: 'test', liveHardware: true };
    const rawResult = { status: 'completed', publishable: false, correctness: { status: 'passed', passed: true },
      benchmark: [{ profile: 'primary', value: 10, unit: 'us' }], speedup: 999, executionPackage: binding, experienceEvidence: boundEvidence,
      measurementBinding: { candidateSourceDigest: contentDigest(runPy), oracleDigest: contentDigest(oracleRunPy),
        binding: { candidateDigest, runId: payload.requestId, taskId: 'p4-backend-task' } },
      environment: { source: 'metax-c500', hardware: 'C500', executionMode: 'gpu', liveHardware: true, publishable: false,
        targetProbe: originalProbe, executionPackage: binding } };
    const durableTask = { taskId: 'p4-queue-task', remoteTaskId: 'p4-backend-task', status: 'completed', payload, result: rawResult,
      executionStartedAt: new Date(clock + 1000).toISOString(), completedAt: new Date(clock + 2000).toISOString(),
      resourceRelease: { confirmed: true }, dispatchClaim: null, cancelClaim: null };
    const owner = { id: payload.missionId, projectId: 'PROJ_P4_RESULT', workspaceId: payload.workspaceId, hardware: ['C500'], tags: [] };
    const projection = { activeMissionId: owner.id, appliedCandidateId: payload.candidate.id, benchmark: { purpose: 'candidate',
      status: 'complete', testTaskId: durableTask.taskId, resourceRelease: { confirmed: true }, candidate: payload.candidate,
      executionPackage: binding, result: structuredClone(rawResult) } };
    let currentTask = structuredClone(durableTask);
    const proofPort = createMetaxC500ExperienceVerifier({ executionPackageStore: { ...store,
      verifyAdmission: async () => { currentAdmissionCalls++; throw Error('P4 recorded proof cannot refresh admission'); } },
      packageAdapter: adapter, readTask: async () => structuredClone(currentTask) });
    const verify = (value = projection, execution = boundEvidence, ownerMission = owner) => proofPort({
      state: structuredClone(value), mission: ownerMission, observation: { evidence: structuredClone(execution) } });
    const frozen = canonicalJson({ durableTask, projection, boundEvidence });
    const probesBefore = probes; clock += 86400000; denyProbe = true;
    await check('persisted task returns exact result digest without a current probe', async () => {
      const proof = await verify(); assert.equal(proof.verified, true);
      assert.deepEqual(proof.resultSource, { taskId: durableTask.taskId, resultDigest: contentDigest(canonicalJson(rawResult)) });
      assert.notEqual(proof.resultSource.resultDigest, boundEvidence.patchDigest);
      assert.notEqual(proof.resultSource.resultDigest, boundEvidence.acceptanceDigest);
      assert.equal(probes, probesBefore); assert.equal(currentAdmissionCalls, 0);
    });
    await check('changed consumed result cannot reuse durable source identity', async () => {
      for (const mutate of [r => { r.speedup = 1000; }, r => { r.benchmark[0].value = 5; },
        r => { r.correctness.passed = false; }, r => { r.environment.targetProbe.deviceName = 'another device'; }]) {
        const changed = structuredClone(projection); mutate(changed.benchmark.result);
        const proof = await verify(changed); assert.equal(proof.verified, false);
        assert.equal(Object.hasOwn(proof, 'resultSource'), false);
      }
    });
    await check('missing task, cross Mission and original artifact tampering refuse authority', async () => {
      const missing = structuredClone(projection); delete missing.benchmark.testTaskId;
      assert.equal((await verify(missing)).verified, false);
      assert.equal((await verify(projection, boundEvidence, { ...owner, id: 'foreign-mission' })).verified, false);
      await writeFile(inertPath, 'altered P4 native artifact');
      try { assert.equal((await verify()).verified, false); } finally { await writeFile(inertPath, inertBytes); }
      currentTask = structuredClone(durableTask); currentTask.result.benchmark[0].value = 1;
      try { assert.equal((await verify()).verified, false); } finally { currentTask = structuredClone(durableTask); }
      assert.equal(probes, probesBefore); assert.equal(currentAdmissionCalls, 0);
      assert.equal(canonicalJson({ durableTask, projection, boundEvidence }), frozen, 'proof checks cannot rewrite raw sources');
    });
  } finally {
    const absolute = path.resolve(directory), parent = path.resolve(os.tmpdir());
    assert.ok(absolute.startsWith(parent + path.sep) && path.basename(absolute).startsWith('p4-complete-result-proof-'));
    await rm(absolute, { recursive: true, force: true });
  }
  if (failures.length) { process.exitCode = 1; console.error(new AggregateError(failures.map(value => value.error), 'P4 complete-result proof failures: ' + failures.map(value => value.name).join('; '))); }
}