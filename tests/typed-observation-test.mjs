// Synthetic CPU contract checks. No corpus, query set, model or GPU is loaded.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, readdir, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { canonicalJson, contentDigest } from '../client-runtime/execution-package-contract.mjs';
import { createExecutionPackageStore } from '../client-runtime/execution-package-store.mjs';
import { emptyExperienceStore, validateExperienceStore } from '../client-runtime/experience-contract.mjs';
import { createExperienceService } from '../client-runtime/application/experience-service.mjs';
import { createRoundExperienceService } from '../client-runtime/application/round-experience-service.mjs';
import { createSharedGpuExperienceVerifier, createMetaxC500ExperienceVerifier } from '../client-runtime/application/shared-gpu-experience-verifier.mjs';
import { createSemanticSnapshot, freezeSemanticSnapshot } from '../client-runtime/semantic-snapshot.mjs';
import { ensureRoundBudgetStarted, completeRoundBudget } from '../client-runtime/round-budget-contract.mjs';

const NOW = '2026-10-19T10:00:00.000Z';
const digest = value => contentDigest(value);
const bare = value => value.replace(/^sha256:/u, '');
const baseMission = { id: 'typed-mission', projectId: 'typed-project', operator: 'reduce_sum', hardware: ['cpu'], tags: [] };
const specFor = ({ dtype = 'float32', M = 17, N = 33 } = {}) => ({
  schemaVersion: 'operator-studio.test-spec/v1',
  acceptancePolicy: { protectedProfiles: ['primary', 'small', 'boundary'], maxRegressionFraction: 0,
    successTarget: { mode: 'strict-improvement' } },
  correctness: { requestedCases: 24, requiredCategories: ['minimal', 'representative', 'boundary', 'ragged'], tensors: {
    inputs: [{ name: 'x', dtype, shape: ['M', 'N'] }, { name: 'weight', dtype, shape: ['N'] }],
    outputs: [{ name: 'out', dtype, shape: ['M', 'N'] }],
  } },
  benchmark: { primaryProfile: 'primary', requiredProfiles: ['primary', 'small', 'boundary'], warmup: 50, repeats: 200,
    shapes: [
      { name: 'primary', dims: { M, N }, inputShapes: { x: [M, N], weight: [N] } },
      { name: 'small', dims: { M: 1, N: 3 }, inputShapes: { x: [1, 3], weight: [3] } },
      { name: 'boundary', dims: { M: 7, N: 19 }, inputShapes: { x: [7, 19], weight: [19] } },
    ] },
});
const freezeMission = (testSpec = specFor(), mission = baseMission) => ({ ...mission,
  semanticSnapshot: freezeSemanticSnapshot(createSemanticSnapshot({
    mission: { ...mission, testMatrix: { testSpec } }, semanticDraft: { operator: mission.operator, testSpec },
  }), { now: NOW }),
});
const originalMission = freezeMission();
const evidenceFor = (extra = {}) => ({ missionId: baseMission.id, candidateId: 'candidate-typed', runId: 'run-typed',
  patchDigest: bare(digest('patch')), packageDigest: bare(digest('package')), environmentDigest: bare(digest('environment')),
  acceptanceDigest: bare(digest('oracle layer')), hardware: 'cpu', executionMode: 'cpu', outcome: 'passed', operation: 'test',
  liveHardware: false, ...extra });
const stateFor = (mission = baseMission) => ({ activeMissionId: mission.id, iterationStats: {}, benchmark: { status: 'idle' } });
const SUMMARY = 'Original source-bound CPU fixture; no performance qualification.';
const scopeSourceFor = (evidence, testSpec = specFor()) => ({ evidence: structuredClone(evidence),
  packageDigest: `sha256:${bare(evidence.packageDigest)}`,
  acceptance: { digest: `sha256:${bare(evidence.acceptanceDigest)}`,
    testSpecDigest: digest(canonicalJson(testSpec)), semanticDigest: originalMission.semanticSnapshot.digest },
  testSpec: structuredClone(testSpec),
});
const proofFor = (evidence, { testSpec = specFor(), summary = SUMMARY, source = true } = {}) => ({
  verified: true, evidence: structuredClone(evidence), summary,
  ...(source ? { scopeSource: scopeSourceFor(evidence, testSpec) } : {}),
});
const oldInput = (evidence, { mission = baseMission, summary = SUMMARY, refs = ['result.json'] } = {}) => ({
  projectId: mission.projectId, visibility: 'project', title: `${evidence.operation}: ${evidence.outcome}`,
  content: [`Bound execution ${evidence.operation}: ${evidence.outcome}; hardware=${evidence.hardware}; mode=${evidence.executionMode}.`,
    `Mission=${evidence.missionId}; Candidate=${evidence.candidateId}; run=${evidence.runId}.`, summary].filter(Boolean).join('\n'),
  author: 'Operator Studio execution verifier', confidence: 'medium',
  scope: { operator: mission.operator, tags: mission.tags ?? [], hardware: [evidence.hardware],
    ...(evidence.architecture === undefined ? {} : { architecture: [evidence.architecture] }) },
  evidence, evidenceRefs: refs,
});
const fixture = ({ makeProof = evidence => proofFor(evidence), beforeWrite } = {}) => {
  let store = emptyExperienceStore(), ids = 0, retrieves = 0, writes = 0, inspections = 0, proofs = 0;
  let serial = Promise.resolve();
  const repository = {
    read: async () => structuredClone(store),
    transact: operation => {
      const next = serial.then(() => {
        const draft = structuredClone(store), output = operation(draft);
        if (output.changed) { draft.revision++; validateExperienceStore(draft); store = draft; }
        return structuredClone(output.result);
      });
      serial = next.catch(() => {}); return next;
    },
  };
  const api = createExperienceService({ repository, now: () => NOW, createId: () => `typed-exp-${++ids}` });
  const ports = { experienceService: { ...api,
    recordObservation: async input => { writes++; if (beforeWrite) await beforeWrite(input); return api.recordObservation(input); },
    inspectObservation: async input => { inspections++; return api.inspectObservation(input); },
    retrieveWithSelection: (...args) => { retrieves++; return api.retrieveWithSelection(...args); },
  }, timers: { setTimeout, clearTimeout }, timeoutMs: 1500,
  resolveAccess: ({ mission }) => ({ projectId: mission.projectId, allowedProjectIds: [] }),
  verifyObservationEvidence: async ({ observation }) => { proofs++; return makeProof(observation.evidence); } };
  return { api, ports, round: createRoundExperienceService(ports), dump: () => structuredClone(store),
    stats: () => ({ writes, inspections, retrieves, proofs }) };
};
const record = (f, { evidence = evidenceFor(), mission = baseMission, state = stateFor(mission), refs = ['result.json'] } = {}) =>
  f.round.record({ state, mission, observation: { evidence, evidenceRefs: refs } });
const lookup = (f, mission, roundId = 'typed-next-round') => f.round.prepare({ state: stateFor(mission), mission, roundId });
const reject = (action, code) => assert.rejects(action, error => error.code === code);
let passed = 0;
const test = async (name, action) => { await action(); passed++; console.log(`PASS ${name}`); };

await test('record -> canonical memory repository -> next new round filters actual typed stored scope', async () => {
  const f = fixture(), beforeMission = structuredClone(baseMission);
  const result = await record(f);
  assert.equal(result.status, 'recorded');
  assert.deepEqual(result.experience.scope, { operator: 'reduce_sum', tags: [], hardware: ['cpu'], dtype: ['float32'], shape: { M: 17, N: 33 } });
  assert.equal(result.experience.verification.publishable, false);
  assert.equal(result.experience.content.endsWith(SUMMARY), true);
  assert.deepEqual(baseMission, beforeMission);
  const hit = await lookup(f, originalMission);
  assert.deepEqual(hit.items.map(item => item.id), [result.experience.id]);
  assert.equal(hit.items[0].useAs, 'development-record');
  for (const options of [{ dtype: 'float16' }, { N: 34 }, { M: 18 }]) {
    const miss = await lookup(f, freezeMission(specFor(options)));
    assert.deepEqual(miss.items, [], 'changed task dimensions must exclude the real stored record');
  }
  assert.equal(f.dump().records.length, 1);
});

await test('success and failure use original proof spec even when current same-Mission spec differs', async () => {
  for (const outcome of ['passed', 'failed']) {
    const summary = outcome === 'failed' ? 'code=OPERATOR_CORRECTNESS_MISMATCH phase=correctness role=candidate; case=boundary-S193; total=24 executed=2 passed=1; error=original failure detail' : SUMMARY;
    const f = fixture({ makeProof: evidence => proofFor(evidence, { summary }) });
    const current = freezeMission(specFor({ dtype: 'float16', M: 99, N: 101 }));
    const before = structuredClone(current), evidence = evidenceFor({ outcome });
    const result = await record(f, { evidence, mission: current });
    assert.equal(result.status, 'recorded');
    assert.deepEqual(result.experience.scope.dtype, ['float32']);
    assert.deepEqual(result.experience.scope.shape, { M: 17, N: 33 });
    assert.equal(result.experience.content.endsWith(summary), true, 'failure suffix must survive byte-for-byte');
    assert.deepEqual(current, before);
    assert.equal((await lookup(f, originalMission)).items.length, 1);
    assert.deepEqual((await lookup(f, current)).items, []);
  }
});

await test('a verified receipt without original typed facts skips a new key instead of writing broad observation', async () => {
  const f = fixture({ makeProof: evidence => proofFor(evidence, { source: false }) });
  const result = await record(f, { mission: originalMission });
  assert.equal(result.status, 'skipped'); assert.equal(result.code, 'ROUND_EXPERIENCE_SCOPE_UNAVAILABLE');
  assert.equal(f.stats().writes, 0); assert.equal(f.dump().records.length, 0);
});

await test('complete evidence, package, acceptance, testSpec and semantic identities fail closed', async () => {
  const mutations = [
    source => { source.evidence.runId = 'foreign-run'; },
    source => { source.evidence.candidateId = 'foreign-candidate'; },
    source => { source.evidence.environmentDigest = bare(digest('foreign environment')); },
    source => { source.evidence.outcome = 'failed'; },
    source => { source.evidence.architecture = 'invented-arch'; },
    source => { delete source.evidence.patchDigest; },
    source => { source.packageDigest = digest('foreign package'); },
    source => { delete source.packageDigest; },
    source => { source.acceptance.digest = digest('foreign acceptance'); },
    source => { source.acceptance.testSpecDigest = digest('foreign spec'); },
    source => { source.testSpec.benchmark.shapes[0].dims.N = 999; },
    source => { source.acceptance.semanticDigest = 'not-a-semantic-digest'; },
    source => { delete source.acceptance.semanticDigest; },
  ];
  for (const mutate of mutations) {
    const f = fixture({ makeProof: evidence => { const proof = proofFor(evidence); mutate(proof.scopeSource); return proof; } });
    await reject(record(f), 'ROUND_EXPERIENCE_SCOPE_CONFLICT');
    assert.equal(f.stats().writes, 0); assert.deepEqual(f.dump().records, []);
  }
});

await test('missing/mixed input dtype or incomplete/nonunique primary never creates partially typed records', async () => {
  const changes = [
    spec => { delete spec.correctness.tensors.inputs[0].dtype; },
    spec => { spec.correctness.tensors.inputs[1].dtype = 'float16'; },
    spec => { spec.correctness.tensors.inputs.forEach(input => { input.dtype = 'unknown'; }); },
    spec => { delete spec.benchmark.primaryProfile; },
    spec => { spec.benchmark.primaryProfile = 'absent'; },
    spec => { spec.benchmark.shapes.push(structuredClone(spec.benchmark.shapes[0])); },
    spec => { delete spec.benchmark.shapes[0].dims; },
    spec => { spec.benchmark.shapes[0].dims.N = '33'; },
    spec => { spec.benchmark.shapes[0].dims.unused = 1; },
    spec => { delete spec.benchmark.shapes[0].inputShapes.weight; },
    spec => { spec.benchmark.shapes[0].inputShapes.weight = [32]; },
  ];
  for (const change of changes) {
    const testSpec = specFor(); change(testSpec);
    const f = fixture({ makeProof: evidence => proofFor(evidence, { testSpec }) });
    const result = await record(f, { mission: originalMission });
    assert.equal(result.status, 'skipped'); assert.equal(result.code, 'ROUND_EXPERIENCE_SCOPE_UNAVAILABLE');
    assert.equal(f.stats().writes, 0); assert.deepEqual(f.dump().records, []);
  }
});

await test('typed exact repeats stay idempotent without legacy inspection or new versions', async () => {
  const f = fixture(), first = await record(f), before = f.dump();
  const repeat = await record(f);
  assert.equal(repeat.status, 'existing'); assert.deepEqual(repeat.experience, first.experience);
  assert.deepEqual(f.dump(), before); assert.equal(f.stats().inspections, 0);
  await reject(f.api.update(first.experience.id, { scope: {} }, { projectId: baseMission.projectId, expectedVersion: 1 }), 'EXPERIENCE_INVALID');
});

await test('strict legacy restoration preserves original empty scope and archived head with or without scopeSource', async () => {
  for (const source of [true, false]) for (const archived of [false, true]) {
    const f = fixture({ makeProof: evidence => proofFor(evidence, { source }) });
    const seeded = await f.api.recordObservation(oldInput(evidenceFor()));
    if (archived) await f.api.update(seeded.experience.id, { status: 'archived' }, { projectId: baseMission.projectId, expectedVersion: 1 });
    const before = f.dump(), original = before.records.at(-1);
    const result = await record(f);
    assert.equal(result.status, 'existing'); assert.deepEqual(result.experience, original);
    assert.deepEqual(f.dump(), before); assert.deepEqual(result.experience.scope.dtype, []); assert.deepEqual(result.experience.scope.shape, {});
    assert.equal(result.experience.status, archived ? 'archived' : 'active');
  }
});

await test('legacy fallback never discards changed summary, refs, architecture or other original identity', async () => {
  for (const variant of ['summary', 'refs', 'operator', 'architecture']) {
    const f = fixture(); const input = oldInput(evidenceFor());
    if (variant === 'summary') input.content += '\nold content must not be hidden';
    if (variant === 'refs') input.evidenceRefs = ['different-original-result.json'];
    if (variant === 'operator') input.scope.operator = 'another_operator';
    if (variant === 'architecture') { input.scope.architecture = ['old-arch']; input.evidence.architecture = 'old-arch'; }
    await f.api.recordObservation(input); const before = f.dump();
    await reject(record(f), 'EXPERIENCE_EVIDENCE_CONFLICT');
    assert.deepEqual(f.dump(), before);
  }
});

await test('a conflicting typed record cannot be downgraded into a legacy match', async () => {
  const f = fixture(); await record(f); const before = f.dump();
  const conflictingRound = createRoundExperienceService({ ...f.ports,
    verifyObservationEvidence: async ({ observation }) => proofFor(observation.evidence, { testSpec: specFor({ N: 34 }) }) });
  await reject(conflictingRound.record({ state: stateFor(), mission: baseMission, observation: { evidence: evidenceFor(), evidenceRefs: ['result.json'] } }), 'EXPERIENCE_EVIDENCE_CONFLICT');
  assert.deepEqual(f.dump(), before);
});

await test('old frozen context and old record survive new typed write and subsequent default reuse', async () => {
  const f = fixture(); const legacy = await f.api.recordObservation(oldInput(evidenceFor({ runId: 'old-run' })));
  const state = stateFor(), context = await f.round.prepare({ state, mission: baseMission, roundId: 'legacy-round' });
  const frozenState = structuredClone(state), beforeContext = canonicalJson(context);
  const fresh = await record(f);
  assert.equal(fresh.status, 'recorded');
  const reads = f.stats().retrieves;
  const reused = await f.round.prepare({ state: frozenState, mission: originalMission, roundId: 'legacy-round' });
  assert.equal(canonicalJson(reused), beforeContext); assert.equal(f.stats().retrieves, reads);
  assert.deepEqual(f.dump().records.find(item => item.id === legacy.experience.id), legacy.experience);
  assert.deepEqual(reused.scope.dtype, []); assert.deepEqual(reused.scope.shape, {});
  assert.equal((await lookup(f, originalMission)).items.some(item => item.id === fresh.experience.id), true);
});

const pendingState = (evidence, mission) => {
  const manifestDigest = digest('pending bundle'), patchDigest = `sha256:${bare(evidence.patchDigest)}`;
  const identity = { missionId: mission.id, manifestDigest, candidateId: evidence.candidateId, patchDigest,
    sourceRunId: 'original-generation', roundId: 'original-round' };
  return { activeMissionId: mission.id, iterationStats: {
    pendingValidation: identity, pendingTest: { status: 'settled' },
    pendingFeedback: { ...identity, schemaVersion: 'operator-studio.pending-feedback/v1', status: 'ready', reason: null,
      taskId: 'pending-task', testRunId: evidence.runId },
  }, benchmark: { purpose: 'candidate', status: 'complete', testTaskId: 'pending-task', runId: evidence.runId,
    resourceRelease: { confirmed: true }, candidate: { id: evidence.candidateId, digest: patchDigest },
    result: { experienceEvidence: evidence, experienceEvidenceRefs: ['result.json'] } } };
};
await test('typed pending plan survives response loss, inspect and replay without another proof or input mutation', async () => {
  const f = fixture(), mission = { ...originalMission, executionMode: 'generate-only' };
  const state = pendingState(evidenceFor(), mission), beforeState = structuredClone(state);
  const plan = await f.round.preparePendingCollection({ state, mission });
  assert.equal(plan.status, 'ready'); assert.deepEqual(plan.input.scope.shape, { M: 17, N: 33 });
  const saved = canonicalJson(plan), proofCalls = f.stats().proofs;
  assert.equal((await f.round.inspectPendingCollection({ state, mission, plan })).status, 'absent');
  // Simulate a committed repository write whose response never reached the journal.
  await f.api.recordObservation(structuredClone(plan.input));
  const restoredPlan = structuredClone(plan);
  const inspected = await f.round.inspectPendingCollection({ state: structuredClone(state), mission, plan: restoredPlan });
  assert.equal(inspected.status, 'recorded'); assert.equal(inspected.collection.existing, 1);
  const replay = await f.round.writePendingCollection({ state, mission, plan: restoredPlan });
  assert.equal(replay.existing, 1); assert.equal(f.dump().records.length, 1);
  assert.equal(f.stats().proofs, proofCalls); assert.equal(canonicalJson(plan), saved); assert.deepEqual(state, beforeState);
});

await test('pending recovery accepts only the exact old input and preserves legacy frozen plan bytes', async () => {
  for (const source of [true, false]) {
    const f = fixture({ makeProof: evidence => proofFor(evidence, { source }) });
    const seeded = await f.api.recordObservation(oldInput(evidenceFor()));
    const before = f.dump(), mission = { ...originalMission, executionMode: 'generate-only' }, state = pendingState(evidenceFor(), mission);
    const plan = await f.round.preparePendingCollection({ state, mission }), saved = canonicalJson(plan);
    const result = await f.round.inspectPendingCollection({ state, mission, plan });
    assert.equal(result.status, 'recorded'); assert.equal(result.collection.existing, 1);
    assert.equal((await f.round.writePendingCollection({ state, mission, plan })).existing, 1);
    assert.deepEqual(f.dump(), before); assert.equal(canonicalJson(plan), saved);
    assert.equal(result.collection.records[0].id, seeded.experience.id);
  }
  const f = fixture(); const bad = oldInput(evidenceFor()); bad.evidenceRefs = ['wrong-ref']; await f.api.recordObservation(bad);
  const mission = { ...originalMission, executionMode: 'generate-only' }, state = pendingState(evidenceFor(), mission);
  const plan = await f.round.preparePendingCollection({ state, mission }), before = f.dump();
  await reject(f.round.inspectPendingCollection({ state, mission, plan }), 'EXPERIENCE_EVIDENCE_CONFLICT');
  await reject(f.round.writePendingCollection({ state, mission, plan }), 'EXPERIENCE_EVIDENCE_CONFLICT');
  assert.deepEqual(f.dump(), before);
});

await test('an absent old untyped pending plan remains immutable and skips instead of creating a broad record', async () => {
  const f = fixture({ makeProof: evidence => proofFor(evidence, { source: false }) });
  const mission = { ...originalMission, executionMode: 'generate-only' }, state = pendingState(evidenceFor(), mission);
  const plan = await f.round.preparePendingCollection({ state, mission }), saved = canonicalJson(plan), before = f.dump();
  assert.equal(plan.status, 'ready'); assert.deepEqual(plan.input.scope, oldInput(evidenceFor()).scope);
  assert.equal((await f.round.inspectPendingCollection({ state, mission, plan })).status, 'absent');
  const result = await f.round.writePendingCollection({ state, mission, plan });
  assert.equal(result.skipped, 1); assert.equal(result.code, 'ROUND_EXPERIENCE_SCOPE_UNAVAILABLE');
  assert.equal(f.stats().writes, 0); assert.deepEqual(f.dump(), before); assert.equal(canonicalJson(plan), saved);
});

// The adapter below only checks local fixture bytes. It never executes an operator.
await test('real execution-package CAS and terminal verifier transmit bound original spec for success and failed correctness', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'typed-observation-cas-'));
  try {
    let clock = Date.parse(NOW), forbidProbe = false, probes = 0;
    const target = { platform: 'nvidia-cuda', device: 'gpu' }, adapterIdentity = { id: 'python-shared-gpu', version: '1' };
    const environment = { id: 'local-shared-gpu', target, digest: digest('original environment'),
      isolation: { kind: 'shared-host-gpu', enforced: false }, policy: { allowSharedHostGpu: true, packageBoundary: 'adapter-enforced' },
      observed: { vendor: 'nvidia', deviceName: 'CPU fixture, no GPU execution', driverVersion: 'original-driver',
        timer: { kind: 'torch-cuda-event', validated: true } }, versionPolicy: { driver: 'original-driver' } };
    const nativePath = path.join(directory, 'native.bin'), nativeBytes = Buffer.from('owned native CPU fixture');
    await writeFile(nativePath, nativeBytes); const preparedArtifactDigest = digest(nativeBytes);
    const adapter = { version: '1', languages: ['python'],
      prepare: async ({ packageDigest, environment: actual }) => ({ status: 'ready', packageDigest, environmentDigest: actual.digest,
        preparedArtifactDigest, resourceRelease: { confirmed: true } }),
      verifyPreparedArtifact: async ({ environment: actual, preparedArtifactDigest: expected }) => ({
        valid: canonicalJson(actual) === canonicalJson(environment) && expected === preparedArtifactDigest && digest(await readFile(nativePath)) === expected,
      }) };
    const store = createExecutionPackageStore({ rootDir: path.join(directory, 'packages'),
      environments: { resolve: async () => { probes++; if (forbidProbe) throw Error('no present-device fallback'); return structuredClone(environment); } },
      adapters: { [adapterIdentity.id]: adapter }, now: () => new Date(clock), admissionTtlMs: 60000 });
    const runPy = 'def run(x):\n    return x\n', oracleRunPy = 'def run(x):\n    return x.clone()\n';
    const candidateDigest = digest('candidate workspace'), testSpec = specFor();
    const mission = freezeMission(specFor({ dtype: 'float16', M: 99, N: 101 }), { ...baseMission, hardware: ['nvidia-gpu'] });
    const pkg = await store.assemble({ language: 'python', adapter: adapterIdentity,
      binding: { missionId: mission.id, workspaceId: mission.id, candidateId: 'candidate-cas', candidateDigest },
      environmentId: environment.id, candidateEntrypoint: 'run.py', candidateFiles: { 'run.py': runPy },
      acceptance: { entrypoint: 'oracle.py', files: { 'oracle.py': oracleRunPy }, testSpec, semanticDigest: originalMission.semanticSnapshot.digest } });
    const admitted = await store.prepare(pkg.packageDigest);
    const basePayload = { purpose: 'candidate', missionId: mission.id, workspaceId: mission.id,
      candidate: { id: 'candidate-cas', digest: candidateDigest }, packageDigest: pkg.packageDigest,
      admissionId: admitted.admissionId, preparedArtifactDigest, environmentDigest: environment.digest,
      acceptanceDigest: pkg.manifest.acceptance.digest, target, build: pkg.manifest.build, adapter: pkg.manifest.adapter,
      checks: ['correctness', 'benchmark'], deadline: new Date(clock + 30000).toISOString(), limits: { timeoutSeconds: 30 },
      matrix: { testSpec }, runPy, oracleRunPy };
    const binding = Object.fromEntries(['packageDigest', 'admissionId', 'preparedArtifactDigest', 'environmentDigest', 'acceptanceDigest', 'workspaceId', 'target', 'build', 'adapter'].map(key => [key, basePayload[key]]));
    const f = fixture();
    for (const failed of [false, true]) {
      const payload = { ...structuredClone(basePayload), requestId: failed ? 'run-cas-failed' : 'run-cas-passed' };
      const evidence = { missionId: mission.id, candidateId: payload.candidate.id, runId: payload.requestId,
        patchDigest: candidateDigest, packageDigest: pkg.packageDigest, environmentDigest: environment.digest,
        acceptanceDigest: pkg.manifest.acceptance.digest, hardware: 'nvidia-gpu', executionMode: 'gpu', outcome: failed ? 'failed' : 'passed', operation: 'test', liveHardware: true };
      const error = { code: 'OPERATOR_CORRECTNESS_MISMATCH', message: 'original mismatch with boundary input; no measured performance', phase: 'correctness', role: 'candidate', retryable: false, details: { original: true } };
      const correctness = failed ? { status: 'failed', passed: false, total: 24, executedCases: 2, passedCases: 1,
        failedCase: 2, failedCaseName: 'boundary-S193', failedCaseCategory: 'boundary', error: error.message, failure: error,
        caseResults: [{ case: 'first', passed: true }, { case: 'boundary-S193', passed: false, error: error.message, failure: error }] }
        : { status: 'passed', passed: true };
      const result = { status: failed ? 'failed' : 'completed', publishable: false, correctness,
        ...(failed ? { error } : { benchmark: [{ profile: 'primary' }] }), executionPackage: binding, experienceEvidence: evidence,
        measurementBinding: { candidateSourceDigest: digest(runPy), oracleDigest: digest(oracleRunPy),
          binding: { candidateDigest, runId: payload.requestId, taskId: 'backend-cas' } },
        environment: { source: 'local-shared-gpu', hardware: 'nvidia-gpu', executionMode: 'gpu', liveHardware: true,
          publishable: false, targetProbe: structuredClone(environment.observed), executionPackage: binding } };
      const task = { taskId: 'queue-cas', remoteTaskId: 'backend-cas', status: result.status, payload, result,
        executionStartedAt: new Date(Date.parse(NOW) + 1000).toISOString(), completedAt: new Date(Date.parse(NOW) + 2000).toISOString(),
        resourceRelease: { confirmed: true }, dispatchClaim: null, cancelClaim: null };
      const state = { activeMissionId: mission.id, appliedCandidateId: payload.candidate.id, iterationStats: {}, benchmark: {
        purpose: 'candidate', status: failed ? 'failed' : 'complete', requestId: payload.requestId, runId: payload.requestId,
        testTaskId: task.taskId, resourceRelease: { confirmed: true }, candidate: payload.candidate, executionPackage: binding, result } };
      clock = Date.parse(NOW) + 86400000; forbidProbe = true; const probesBefore = probes;
      const verifier = createSharedGpuExperienceVerifier({ executionPackageStore: { ...store,
        verifyAdmission: async () => { throw Error('no new admission during recorded audit'); } }, packageAdapter: adapter,
        readTask: async () => structuredClone(task) });
      const before = canonicalJson({ state, mission, task });
      const proof = await verifier({ state, mission, observation: { evidence } });
      assert.equal(proof.verified, true);
      assert.deepEqual(proof.scopeSource.testSpec, testSpec);
      assert.equal(proof.scopeSource.packageDigest, pkg.packageDigest);
      assert.deepEqual(proof.scopeSource.acceptance, pkg.manifest.acceptance);
      assert.equal(canonicalJson(proof.scopeSource.evidence), canonicalJson(proof.evidence));
      if (failed) assert.match(proof.summary, /code=OPERATOR_CORRECTNESS_MISMATCH.*case=boundary-S193.*error=original mismatch/u);
      // Revalidate the public verifier's source receipt boundary after the real
      // CAS checks; a changed trusted-port spec/manifest must not leak typed facts.
      for (const kind of ['spec', 'manifest']) {
        const conflictingStore = { ...store, verifyRecordedExecution: async input => {
          const original = await store.verifyRecordedExecution(input), changed = structuredClone(original);
          if (kind === 'spec') changed.testSpec.benchmark.shapes[0].dims.N = 999;
          else changed.manifest.binding.candidateId = 'foreign-manifest-candidate';
          return changed;
        } };
        const conflictingVerifier = createSharedGpuExperienceVerifier({ executionPackageStore: conflictingStore,
          packageAdapter: adapter, readTask: async () => structuredClone(task) });
        const rejected = await conflictingVerifier({ state, mission, observation: { evidence } });
        assert.equal(rejected.verified, false); assert.equal(rejected.code, 'EXECUTION_PACKAGE_SCOPE_CONFLICT');
      }
      // A valid current Mission semantic digest cannot replace the original
      // acceptance semantic digest, even when the payload/projection agree.
      const semanticTask = structuredClone(task), semanticState = structuredClone(state);
      semanticTask.payload.semanticBinding = { semanticDigest: mission.semanticSnapshot.digest,
        testSpecDigest: pkg.manifest.acceptance.testSpecDigest };
      semanticState.benchmark.result.semanticBinding = structuredClone(semanticTask.payload.semanticBinding);
      const semanticVerifier = createSharedGpuExperienceVerifier({ executionPackageStore: store, packageAdapter: adapter,
        readTask: async () => structuredClone(semanticTask) });
      const semanticRejected = await semanticVerifier({ state: semanticState, mission, observation: { evidence } });
      assert.equal(semanticRejected.verified, false); assert.equal(semanticRejected.code, 'EXECUTION_PACKAGE_SCOPE_CONFLICT');
      const round = createRoundExperienceService({ ...f.ports, verifyObservationEvidence: verifier });
      const recorded = await round.record({ state, mission, observation: { evidence, evidenceRefs: ['original-cas-result.json'] } });
      assert.equal(recorded.status, 'recorded'); assert.deepEqual(recorded.experience.scope.shape, { M: 17, N: 33 });
      assert.deepEqual(recorded.experience.scope.dtype, ['float32']); assert.equal(recorded.experience.content.endsWith(proof.summary), true);
      assert.equal(canonicalJson({ state, mission, task }), before, 'source audit must preserve original result, failure and clocks');
      assert.equal(probes, probesBefore);
      const originalLookup = freezeMission(testSpec, { ...mission, hardware: ['nvidia-gpu'] });
      assert.equal((await lookup(f, originalLookup, `lookup-${payload.requestId}`)).items.some(item => item.id === recorded.experience.id), true);
      assert.equal((await lookup(f, mission, `changed-${payload.requestId}`)).items.some(item => item.id === recorded.experience.id), false);
    }
  } finally { await rm(directory, { recursive: true, force: true }); }
});

// Integrated additional C500 public adapter case: synthetic CPU metadata only.
await test('complete C500 original CAS -> proof -> stored typed observation -> new-round scope filters (CPU metadata only)', async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'c500-typed-supplement-'));
  try {
    let clock = Date.parse(NOW), forbidProbe = false, probes = 0, admissionCalls = 0;
    const target = { platform: 'metax-maca', device: 'gpu' }, adapterIdentity = { id: 'python-metax-c500', version: '1' };
    const environment = { id: 'metax-c500', target, digest: digest('original C500-shaped synthetic CPU environment'),
      isolation: { kind: 'shared-host-gpu', enforced: false }, policy: { allowSharedHostGpu: true, packageBoundary: 'adapter-enforced' },
      observed: { vendor: 'metax', deviceName: 'Synthetic CPU metadata for C500 adapter; NO GPU EXECUTION',
        versions: { driver: 'synthetic-driver', maca: 'synthetic-maca', triton: 'synthetic-triton' },
        timer: { kind: 'maca-torch-event', validated: true }, syntheticCpuFixture: true },
      versionPolicy: { driver: 'synthetic-driver', maca: 'synthetic-maca' } };
    const nativePath = path.join(directory, 'native-cpu-fixture.bin'), nativeBytes = Buffer.from('owned inert CPU fixture; never executed');
    await writeFile(nativePath, nativeBytes); const preparedArtifactDigest = digest(nativeBytes);
    const adapter = { version: '1', languages: ['python'],
      prepare: async ({ packageDigest, environment: actual }) => ({ status: 'ready', packageDigest,
        environmentDigest: actual.digest, preparedArtifactDigest, resourceRelease: { confirmed: true } }),
      verifyPreparedArtifact: async ({ environment: actual, preparedArtifactDigest: expected }) => ({
        valid: canonicalJson(actual) === canonicalJson(environment) && expected === preparedArtifactDigest
          && digest(await readFile(nativePath)) === expected,
      }) };
    const store = createExecutionPackageStore({ rootDir: path.join(directory, 'packages'),
      environments: { resolve: async () => { probes++; if (forbidProbe) throw Error('current device probe forbidden'); return structuredClone(environment); } },
      adapters: { [adapterIdentity.id]: adapter }, now: () => new Date(clock), admissionTtlMs: 60000 });
    const testSpec = specFor(), mission = freezeMission(testSpec, { ...baseMission, hardware: ['C500'] });
    const runPy = 'def run(x):\n    return x\n', oracleRunPy = 'def run(x):\n    return x.clone()\n';
    const candidateDigest = digest('C500 adapter synthetic CPU candidate');
    const pkg = await store.assemble({ language: 'python', adapter: adapterIdentity,
      binding: { missionId: mission.id, workspaceId: mission.id, candidateId: 'candidate-c500-cpu', candidateDigest },
      environmentId: environment.id, candidateEntrypoint: 'run.py', candidateFiles: { 'run.py': runPy },
      acceptance: { entrypoint: 'oracle.py', files: { 'oracle.py': oracleRunPy }, testSpec, semanticDigest: mission.semanticSnapshot.digest } });
    const admitted = await store.prepare(pkg.packageDigest);
    const semanticBinding = { semanticSnapshotId: mission.semanticSnapshot.snapshotId,
      semanticDigest: mission.semanticSnapshot.digest, testSpecDigest: pkg.manifest.acceptance.testSpecDigest,
      oracleDigest: digest(oracleRunPy), baselineDigest: digest(oracleRunPy) };
    const payload = { requestId: 'run-c500-cpu', purpose: 'candidate', missionId: mission.id, workspaceId: mission.id,
      candidate: { id: 'candidate-c500-cpu', digest: candidateDigest }, packageDigest: pkg.packageDigest,
      admissionId: admitted.admissionId, preparedArtifactDigest, environmentDigest: environment.digest,
      acceptanceDigest: pkg.manifest.acceptance.digest, target, build: pkg.manifest.build, adapter: pkg.manifest.adapter,
      checks: ['correctness', 'benchmark'], deadline: new Date(clock + 30000).toISOString(), limits: { timeoutSeconds: 30 },
      matrix: { testSpec }, semanticBinding, runPy, oracleRunPy };
    const binding = Object.fromEntries(['packageDigest', 'admissionId', 'preparedArtifactDigest', 'environmentDigest',
      'acceptanceDigest', 'workspaceId', 'target', 'build', 'adapter'].map(key => [key, payload[key]]));
    const evidence = { missionId: mission.id, candidateId: payload.candidate.id, runId: payload.requestId,
      patchDigest: candidateDigest, packageDigest: pkg.packageDigest, environmentDigest: environment.digest,
      acceptanceDigest: pkg.manifest.acceptance.digest, hardware: 'C500', executionMode: 'gpu', outcome: 'passed', operation: 'test', liveHardware: true };
    // These are structural DTO fixtures, never measured correctness or timing results.
    const rawResult = { status: 'completed', publishable: false, correctness: { status: 'passed', passed: true },
      benchmark: testSpec.benchmark.requiredProfiles.map(profile => ({ profile, syntheticCpuFixture: true })),
      executionPackage: binding, experienceEvidence: evidence,
      measurementBinding: { candidateSourceDigest: digest(runPy), oracleDigest: digest(oracleRunPy),
        binding: { candidateDigest, runId: payload.requestId, taskId: 'backend-c500-cpu', semanticDigest: semanticBinding.semanticDigest } },
      environment: { source: 'metax-c500', hardware: 'C500', executionMode: 'gpu', liveHardware: true, publishable: false,
        targetProbe: structuredClone(environment.observed), executionPackage: binding } };
    const task = { taskId: 'queue-c500-cpu', remoteTaskId: 'backend-c500-cpu', status: 'completed', payload, result: rawResult,
      executionStartedAt: new Date(clock + 1000).toISOString(), completedAt: new Date(clock + 2000).toISOString(),
      resourceRelease: { confirmed: true }, dispatchClaim: null, cancelClaim: null };
    const state = { activeMissionId: mission.id, appliedCandidateId: payload.candidate.id, iterationStats: {},
      missionBudgetStartedAt: NOW, missionBudgetMs: 2400000,
      benchmark: { purpose: 'candidate', status: 'complete', requestId: payload.requestId, runId: payload.requestId,
        testTaskId: task.taskId, resourceRelease: { confirmed: true }, candidate: payload.candidate,
        executionPackage: binding, result: { ...structuredClone(rawResult), semanticBinding: structuredClone(semanticBinding) } } };
    ensureRoundBudgetStarted(state, { nowMs: Date.parse(NOW) }); completeRoundBudget(state, { nowMs: Date.parse(NOW) + 2500 });
    const readonlyStore = { ...store, verifyAdmission: async () => { admissionCalls++; throw Error('new/current admission forbidden'); } };
    const makeVerifier = (actualStore = readonlyStore, actualTask = task) => createMetaxC500ExperienceVerifier({
      executionPackageStore: actualStore, packageAdapter: adapter, readTask: async () => structuredClone(actualTask) });
    const tree = async directory => {
      const rows = [];
      for (const entry of (await readdir(directory, { withFileTypes: true })).sort((a, b) => a.name.localeCompare(b.name))) {
        const filename = path.join(directory, entry.name);
        if (entry.isDirectory()) for (const row of await tree(filename)) rows.push([entry.name + '/' + row[0], row[1]]);
        else rows.push([entry.name, digest(await readFile(filename))]);
      }
      return rows;
    };
    clock += 86400000; forbidProbe = true;
    const probesBefore = probes, before = canonicalJson({ state, mission, task }), filesBefore = await tree(directory);
    const verifier = makeVerifier(), proof = await verifier({ state, mission, observation: { evidence } });
    assert.equal(proof.verified, true); assert.deepEqual(proof.scopeSource.testSpec, testSpec);
    assert.equal(proof.scopeSource.packageDigest, pkg.packageDigest); assert.deepEqual(proof.scopeSource.acceptance, pkg.manifest.acceptance);
    assert.equal(canonicalJson(proof.scopeSource.evidence), canonicalJson(proof.evidence));
    const f = fixture(), round = createRoundExperienceService({ ...f.ports, verifyObservationEvidence: verifier });
    const recorded = await round.record({ state, mission, observation: { evidence, evidenceRefs: ['synthetic-cpu-c500-contract-result'] } });
    assert.equal(recorded.status, 'recorded'); assert.deepEqual(recorded.experience.scope.dtype, ['float32']);
    assert.deepEqual(recorded.experience.scope.shape, { M: 17, N: 33 }); assert.deepEqual(recorded.experience.scope.hardware, ['c500']);
    assert.equal(recorded.experience.verification.publishable, false); assert.equal(recorded.experience.content.endsWith(proof.summary), true);
    assert.equal((await round.record({ state, mission, observation: { evidence, evidenceRefs: ['synthetic-cpu-c500-contract-result'] } })).status, 'existing');
    assert.equal(f.dump().records.length, 1);
    const hit = await lookup(f, mission, 'c500-original-next-round');
    assert.deepEqual(hit.items.map(item => item.id), [recorded.experience.id]); assert.equal(hit.items[0].useAs, 'observation');
    for (const [ordinal, options] of [{ dtype: 'float16' }, { N: 34 }, { M: 18 }].entries()) {
      assert.deepEqual((await lookup(f, freezeMission(specFor(options), mission), 'c500-miss-' + ordinal)).items, []);
    }
    for (const kind of ['spec', 'manifest', 'acceptance-semantic']) {
      const conflictStore = { ...readonlyStore, verifyRecordedExecution: async input => {
        const original = await store.verifyRecordedExecution(input), altered = structuredClone(original);
        if (kind === 'spec') altered.testSpec.benchmark.shapes[0].dims.N = 999;
        else if (kind === 'manifest') altered.manifest.binding.candidateId = 'foreign';
        else altered.manifest.acceptance.semanticDigest = digest('foreign-semantic');
        return altered;
      } };
      const rejected = await makeVerifier(conflictStore)({ state, mission, observation: { evidence } });
      assert.equal(rejected.verified, false); assert.equal(rejected.code, 'EXECUTION_PACKAGE_SCOPE_CONFLICT');
    }
    // Both current-Mission and queue annotation agree with each other, but cannot
    // replace the original semantic identity in the verified package.
    const changedMission = freezeMission(specFor({ dtype: 'float16', M: 99, N: 101 }), mission);
    const changedTask = structuredClone(task), changedState = structuredClone(state);
    changedTask.payload.semanticBinding.semanticDigest = changedMission.semanticSnapshot.digest;
    changedState.benchmark.result.semanticBinding = structuredClone(changedTask.payload.semanticBinding);
    const semanticRejected = await makeVerifier(readonlyStore, changedTask)({ state: changedState, mission: changedMission, observation: { evidence } });
    assert.equal(semanticRejected.verified, false); assert.equal(semanticRejected.code, 'EXECUTION_PACKAGE_SCOPE_CONFLICT');
    assert.equal(probes, probesBefore, 'recorded C500 proof never probes today\'s device'); assert.equal(admissionCalls, 0);
    assert.deepEqual(await tree(directory), filesBefore, 'original CAS/admission/preparation files are unchanged');
    assert.equal(canonicalJson({ state, mission, task }), before, 'original closed round clock, Mission budget and raw result are unchanged');
  } finally {
    const resolved = path.resolve(directory), tempRoot = path.resolve(os.tmpdir());
    assert(resolved.startsWith(tempRoot + path.sep) && path.basename(resolved).startsWith('c500-typed-supplement-'));
    await rm(resolved, { recursive: true, force: true });
  }
});


// Independent frozen target-label contract; all observations below are explicit CPU fixtures.
import { metaxArchitectureMatchesProbe, extractEnvironmentTarget, applyOperatorTestSnapshot } from '../client-runtime/operator-test-evidence.mjs';
import { buildKernelWikiSnapshot } from '../client-runtime/kernel-wiki-import.mjs';
const reportedLabel = 'metax-reported-mxarchname-xcore_15.0-a';
const reportedEnvironment = () => ({ source: 'metax-c500', service: 'python-metax-c500', hardware: 'C500', executionMode: 'gpu',
  liveHardware: true, publishable: false, architecture: reportedLabel,
  targetProbe: { vendor: 'metax', deviceIndex: 3, deviceName: 'C500 CPU-labelled fixture', timer: { validated: true },
    versions: { driver: 'cpu-driver', maca: 'cpu-maca' }, architecture: reportedLabel,
    architectureObservation: { schemaVersion: 'operator-studio.metax-reported-architecture/v1',
      source: 'torch.cuda.get_device_properties', deviceIndex: 3, field: 'mxArchName', value: 'Xcore_15.0-A' } } });
await test('reported architecture mirrors are exact, legacy is absence and namespace grants no ISA or capabilities', async () => {
  const environment = reportedEnvironment(), evidence = { architecture: reportedLabel };
  const before = canonicalJson({ environment, evidence });
  assert.equal(metaxArchitectureMatchesProbe(environment), true);
  assert.equal(metaxArchitectureMatchesProbe(environment, evidence), true);
  assert.deepEqual(extractEnvironmentTarget(environment, { status: 'completed' }), {
    hardware: ['c500'], architecture: [reportedLabel], device: environment.targetProbe.deviceName,
    driverVersion: 'cpu-driver', backend: 'metax-c500', executionMode: 'gpu' });
  assert.equal(canonicalJson({ environment, evidence }), before, 'helper/projection must not normalize original observations');
  const legacy = reportedEnvironment(); delete legacy.architecture; delete legacy.targetProbe.architecture; delete legacy.targetProbe.architectureObservation;
  assert.equal(metaxArchitectureMatchesProbe(legacy), true);
  assert.equal(metaxArchitectureMatchesProbe(legacy, {}), true);
  assert.deepEqual(extractEnvironmentTarget(legacy).architecture, [], 'legacy no field stays unknown rather than board/compat-number inference');
  for (const field of ['mxArchName', 'gcnArchName']) {
    const value = 'A' + 'b'.repeat(64 - ('metax-reported-' + field.toLowerCase() + '-').length - 1);
    const label = 'metax-reported-' + field.toLowerCase() + '-' + value.toLowerCase();
    const bound = reportedEnvironment();
    bound.architecture = bound.targetProbe.architecture = label;
    bound.targetProbe.architectureObservation = { ...bound.targetProbe.architectureObservation, field, value };
    assert.equal(label.length, 64);
    assert.equal(metaxArchitectureMatchesProbe(bound, { architecture: label }), true);
  }
  for (const [name, mutate] of [
    ['top only', env => { delete env.targetProbe.architecture; delete env.targetProbe.architectureObservation; }],
    ['observation only', env => { delete env.architecture; delete env.targetProbe.architecture; }],
    ['missing top mirror', env => { delete env.architecture; }],
    ['missing probe mirror', env => { delete env.targetProbe.architecture; }],
    ['missing observation', env => { delete env.targetProbe.architectureObservation; }],
    ['different source', env => { env.targetProbe.architectureObservation.source = 'mcGetDeviceProperties'; }],
    ['different schema', env => { env.targetProbe.architectureObservation.schemaVersion += '-other'; }],
    ['wrong field case', env => { env.targetProbe.architectureObservation.field = 'mxarchname'; }],
    ['unknown field', env => { env.targetProbe.architectureObservation.field = 'major'; }],
    ['different value', env => { env.targetProbe.architectureObservation.value = 'Xcore16'; }],
    ['different device', env => { env.targetProbe.architectureObservation.deviceIndex = 4; }],
    ['fractional device', env => { env.targetProbe.deviceIndex = env.targetProbe.architectureObservation.deviceIndex = 1.5; }],
    ['negative device', env => { env.targetProbe.deviceIndex = env.targetProbe.architectureObservation.deviceIndex = -1; }],
    ['unsafe device', env => { env.targetProbe.deviceIndex = env.targetProbe.architectureObservation.deviceIndex = Number.MAX_SAFE_INTEGER + 1; }],
    ['boolean device', env => { env.targetProbe.deviceIndex = env.targetProbe.architectureObservation.deviceIndex = true; }],
    ['vendor alias', env => { env.targetProbe.vendor = 'nvidia'; }],
    ['extra field', env => { env.targetProbe.architectureObservation.physicalISA = 'sm86'; }],
    ['null observation', env => { env.targetProbe.architectureObservation = null; }],
    ['array observation', env => { env.targetProbe.architectureObservation = []; }],
    ['top array mirror', env => { env.architecture = [reportedLabel]; }],
    ['uppercase mirror', env => { env.architecture = reportedLabel.toUpperCase(); }],
    ['top whitespace', env => { env.architecture += ' '; }],
  ]) {
    const altered = reportedEnvironment(); mutate(altered);
    assert.equal(metaxArchitectureMatchesProbe(altered, evidence), false, name);
    assert.equal(extractEnvironmentTarget(altered, { status: 'completed' }), null, name + ' refuses target projection');
  }
  for (const key of ['schemaVersion', 'source', 'deviceIndex', 'field', 'value']) {
    const altered = reportedEnvironment(); delete altered.targetProbe.architectureObservation[key];
    assert.equal(metaxArchitectureMatchesProbe(altered), false, 'observation requires own exact five fields: ' + key);
  }
  const inherited = reportedEnvironment();
  inherited.targetProbe.architectureObservation = Object.create(inherited.targetProbe.architectureObservation);
  assert.equal(metaxArchitectureMatchesProbe(inherited), false, 'inherited observation fields are not original JSON facts');
  for (const value of [' Xcore', 'Xcore ', 'Xcore\n', 'Xcore/15', 'Xcore:15', '_Xcore', '15Xcore', 'Xcore中', 'Xcore\u0000', '', null, 15, false, []]) {
    const altered = reportedEnvironment(); altered.targetProbe.architectureObservation.value = value;
    assert.equal(metaxArchitectureMatchesProbe(altered), false, 'complete ASCII source token required');
  }
  const oversized = reportedEnvironment(); const token = 'A'.repeat(65 - 'metax-reported-mxarchname-'.length);
  oversized.architecture = oversized.targetProbe.architecture = 'metax-reported-mxarchname-' + token.toLowerCase();
  oversized.targetProbe.architectureObservation.value = token;
  assert.equal(metaxArchitectureMatchesProbe(oversized), false, '65-character derived label must reject, not truncate');
  for (const item of [null, undefined, false, [], {}, { architecture: null }, { architecture: undefined }, { architecture: 'sm86' }]) {
    assert.equal(metaxArchitectureMatchesProbe(environment, item), false, 'provided evidence must carry the exact mirror');
  }
  for (const value of [null, undefined]) for (const location of ['top', 'probe', 'observation', 'evidence']) {
    const altered = structuredClone(legacy), observed = {};
    if (location === 'top') altered.architecture = value;
    if (location === 'probe') altered.targetProbe.architecture = value;
    if (location === 'observation') altered.targetProbe.architectureObservation = value;
    if (location === 'evidence') observed.architecture = value;
    assert.equal(metaxArchitectureMatchesProbe(altered, observed), false, 'explicit key is not legacy absence: ' + location);
  }
  for (const [source, hardware, probe] of [
    ['local-shared-gpu', 'nvidia-gpu', { deviceName: 'NVIDIA CPU fixture', driverVersion: 'nvidia-driver' }],
    ['local-ascend910b', 'Ascend910B', { tool: 'torch_npu.npu', deviceName: 'Ascend 910B CPU fixture', driverVersion: 'ascend-driver' }],
  ]) {
    const unrelated = { source, hardware, ...(hardware === 'Ascend910B' ? { service: 'ascend910b-adapter' } : {}), executionMode: hardware === 'nvidia-gpu' ? 'gpu' : 'npu',
      liveHardware: true, publishable: false, architecture: hardware === 'nvidia-gpu' ? 'sm86' : 'ascend910b', targetProbe: probe };
    assert.deepEqual(extractEnvironmentTarget(unrelated).architecture, [unrelated.architecture], 'non-MetaX projection keeps its existing contract');
  }
});

await test('invalid MetaX target mirror preserves the previous Mission target through the public snapshot projection', async () => {
  const previous = { missionId: 'target-label-mission', hardware: ['c500'], architecture: ['previous-observed-target'] };
  const state = { activeMissionId: previous.missionId, iterationStats: { resolvedTarget: structuredClone(previous) },
    missions: [{ id: previous.missionId }], agent: {}, runtimeEvents: [], runHistory: [],
    benchmark: { testTaskId: 'target-label-task', status: 'cancelled', purpose: 'candidate' } };
  const environment = reportedEnvironment(); environment.targetProbe.architectureObservation.value = 'forged';
  applyOperatorTestSnapshot(state, { taskId: 'target-label-task', status: 'cancelled', resourceRelease: { confirmed: true },
    payload: { missionId: previous.missionId }, result: { environment } });
  assert.deepEqual(state.iterationStats.resolvedTarget, previous, 'a bad new optional field must not erase or overwrite the original target');
});

await test('actual round prepare admits only newly reviewed exact reported label and never infers capabilities or aliases', async () => {
  const f = fixture(), owner = freezeMission(specFor(), { ...baseMission, hardware: ['C500'], goal: 'Inspect tail masks before changing vectorization' });
  const page = (id, architecture) => ({ path: 'wiki/techniques/' + id + '.md', text: [
    '---', 'id: ' + id, 'title: "Reviewed tail method ' + id + '"', 'type: technique',
    'tags: ["tail"]', 'symptoms:', '  - tail-effect', 'candidate_techniques:', '  - masked-tail-loop',
    'architectures:', '  - ' + architecture, '---', '', 'Explicit CPU source fixture; inspect tail masks. No measured gain.' ].join('\n') });
  const review = (pageId, architecture, capabilities = []) => ({ pageId, reviewId: 'new-review-' + pageId,
    mode: 'architecture-specific', hardware: ['c500'], architectures: [architecture], requiredCapabilities: capabilities, software: [] });
  const snapshot = buildKernelWikiSnapshot({ sourceCommit: 'b6b4301f15e8ce6955a56776690643ce5db369e6',
    pages: [page('reported-exact', reportedLabel), page('reported-mismatch', 'metax-reported-mxarchname-xcore16'),
      page('reported-needs-mma', reportedLabel), page('compat-sm86', 'sm86')],
    reviews: [review('reported-exact', reportedLabel), review('reported-mismatch', 'metax-reported-mxarchname-xcore16'),
      review('reported-needs-mma', reportedLabel, ['matrix-multiply']), review('compat-sm86', 'sm86')] });
  const imported = await f.api.importKernelWiki(snapshot, { projectId: owner.projectId, author: 'independent CPU contract reviewer' });
  assert.equal(imported.created ?? imported.result?.created, 4);
  const round = createRoundExperienceService({ ...f.ports, experienceCondition: 'local-and-wiki' });
  const prepare = async (architecture, suffix) => {
    const state = stateFor(owner);
    state.iterationStats.resolvedTarget = { missionId: owner.id, hardware: ['c500'], architecture, capabilities: [], software: [] };
    const context = await round.prepare({ state, mission: owner, roundId: 'reported-wiki-' + suffix });
    assert.deepEqual(state.iterationStats.resolvedTarget.capabilities, []);
    return context;
  };
  const hit = await prepare([reportedLabel], 'match');
  assert.equal(hit.items.length, 1);
  assert.match(hit.items[0].title, /reported-exact$/u);
  assert.deepEqual(hit.items[0].selectionMetadata.applicability.architectures, [reportedLabel]);
  assert.equal(hit.items[0].useAs, 'suggestion', 'reviewed Wiki remains reference advice, not a measured conclusion');
  for (const [ordinal, architecture] of [[], ['metax-reported-gcnarchname-xcore_15.0-a'], ['xcore_15.0-a'], ['sm80']].entries()) {
    assert.deepEqual((await prepare(architecture, 'miss-' + ordinal)).items, [], 'missing, field alias, physical-like string and compatibility numbers cannot reuse the review');
  }
  assert.equal(f.dump().records.length, 4, 'retrieval never rewrites imported reviews or observed target');
});

console.log(`Typed observation: ${passed} public contract groups passed (synthetic CPU only).`);
