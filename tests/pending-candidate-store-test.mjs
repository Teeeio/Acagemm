// Real filesystem adapter tests; no runtime process, model, hardware or queue.
import assert from 'node:assert/strict';
import { link, mkdir, mkdtemp, readFile, readdir, realpath, rm, rmdir, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createPendingCandidateStore, PENDING_CANDIDATE_LIMITS } from '../client-runtime/pending-candidate-store.mjs';
import { canonicalJson, contentDigest } from '../client-runtime/execution-package-contract.mjs';
import { createSemanticSnapshot, freezeSemanticSnapshot, semanticTestSpecDigest } from '../client-runtime/semantic-snapshot.mjs';
import { ensureRoundBudgetStarted } from '../client-runtime/round-budget-contract.mjs';

const started = performance.now();
const temporary = await realpath(await mkdtemp(path.join(os.tmpdir(), 'pending-candidate-store-')));
let sequence = 0;
let cases = 0;
const timestamp = '2026-09-28T00:00:00.000Z';
const check = async (name, operation) => {
  const begin = performance.now();
  await operation(); cases += 1;
  console.log(`[pending-candidate-store] PASS ${name} (${(performance.now() - begin).toFixed(0)} ms)`);
};
const refuses = (operation, code) => assert.rejects(operation, (error) => {
  assert.equal(error.code, `PENDING_CANDIDATE_${code}`, error.stack); return true;
});
const fixture = async () => {
  const root = path.join(temporary, String(++sequence));
  const workspace = path.join(root, 'workspace');
  const artifacts = path.join(root, 'artifacts');
  await mkdir(path.join(workspace, 'deps'), { recursive: true });
  await writeFile(path.join(workspace, 'run.py'), '# unchanged bridge\r\nfrom deps.helper import run\r\n');
  await writeFile(path.join(workspace, 'operator.cu'), '// optimized kernel\n');
  await writeFile(path.join(workspace, 'operator.cpp'), '// unchanged binding\n');
  await writeFile(path.join(workspace, 'CMakeLists.txt'), '# unchanged build\n');
  await writeFile(path.join(workspace, 'deps', 'helper.py'), '# unchanged dependency\n');
  await writeFile(path.join(workspace, 'deps', 'data.bin'), Buffer.from([0, 255, 128, 10]));
  await writeFile(path.join(workspace, 'oracle.py'), '# mutable workspace oracle (not independent baseline)\n');
  await writeFile(path.join(workspace, 'unrelated.txt'), 'not a source contract file');
  const testSpec = { schemaVersion: 'operator-studio.test-spec/v1', inputs: [{ shape: [16], dtype: 'float32' }],
    correctness: { requestedCases: 3, rtol: 0.001 }, benchmark: { primaryProfile: 'default' } };
  const mission = {
    id: `MIS_${sequence}`, repository: path.join(root, 'repository'), projectRoot: root,
    operator: 'affine', goal: 'optimize affine', hardware: ['NVIDIA'], metric: 'latency_p50',
    implementation: { id: 'cuda-cpp-extension' },
    sourcePolicy: { sourceFiles: [{ path: 'run.py', role: 'entrypoint' }, { path: 'deps/helper.py', role: 'dependency' },
      { path: 'deps/data.bin', role: 'dependency' }, { path: 'oracle.py', role: 'oracle' }] },
    testMatrix: { environments: ['NVIDIA'], warmup: 50, repeats: 200, testSpec },
  };
  mission.semanticSnapshot = freezeSemanticSnapshot(createSemanticSnapshot({ mission }), { now: timestamp });
  const state = { activeMissionId: mission.id, testMatrix: structuredClone(mission.testMatrix), agent: { runId: 'RUN_original' },
    baseline: { oracleRunPy: '# immutable independent baseline\n', materializer: { result: { runPy: '# fallback must not win\n' } } },
    iterationStats: { round: 0 } };
  ensureRoundBudgetStarted(state, { nowMs: Date.parse(timestamp) });
  const patch = 'diff --git a/operator.cu b/operator.cu\n--- a/operator.cu\n+++ b/operator.cu\n@@ -1 +1 @@\n-// old\n+// optimized kernel\n';
  const diff = { workspace, changedFiles: ['operator.cu'], diff: patch, digest: contentDigest(patch), dirty: true };
  const candidate = { id: '../../candidate:opaque', files: 'operator.cu', sourceRunId: 'RUN_original', patchDigest: diff.digest, summary: 'candidate' };
  const artifactDirForMission = (id) => { assert.equal(id, mission.id); return artifacts; };
  const store = createPendingCandidateStore({ artifactDirForMission, now: () => new Date(timestamp) });
  return { root, workspace, artifacts, mission, state, candidate, diff, store, artifactDirForMission,
    input: { state, mission, candidate, workspace, diff } };
};
const decode = (file) => Buffer.from(file.content, 'base64');
const newEnvelopeHash = (bundle) => {
  const { bundleDigest: _old, ...envelope } = bundle;
  bundle.bundleDigest = contentDigest(canonicalJson(envelope));
};
try {
  await check('complete unchanged sources, independent baseline and frozen identities', async () => {
    const f = await fixture();
    const original = structuredClone(f.input);
    const pending = await f.store.freeze(f.input);
    assert.equal(pending.status, 'awaiting_backend');
    assert.equal(pending.schemaVersion, 'operator-studio.pending-candidate/v1');
    assert.equal(pending.sourceRunId, 'RUN_original');
    assert.equal(pending.roundId, f.state.iterationStats.roundBudget.roundId);
    assert.equal(pending.patchDigest, f.diff.digest);
    assert.equal(pending.semanticDigest, f.mission.semanticSnapshot.digest);
    assert.equal(pending.testSpecDigest, semanticTestSpecDigest(f.state.testMatrix.testSpec));
    assert.equal(pending.baselineDigest, contentDigest(f.state.baseline.oracleRunPy));
    assert.equal(path.dirname(pending.artifactPath), f.artifacts);
    assert.match(path.basename(pending.artifactPath), /^pending-candidate-[a-f0-9]{64}\.json$/);
    const bundle = await f.store.read(pending);
    assert.equal(bundle.schemaVersion, 'operator-studio.pending-candidate-bundle/v1');
    assert.deepEqual(bundle.manifest.diff, f.diff);
    assert.deepEqual(bundle.manifest.roundBudget, original.state.iterationStats.roundBudget);
    assert.deepEqual(bundle.manifest.semanticSnapshot, original.mission.semanticSnapshot);
    assert.deepEqual(bundle.manifest.testMatrix, original.state.testMatrix);
    assert.deepEqual(bundle.manifest.candidate, original.candidate);
    assert.deepEqual(bundle.files.map((file) => file.path), ['CMakeLists.txt', 'deps/data.bin', 'deps/helper.py', 'operator.cpp', 'operator.cu', 'oracle.py', 'run.py']);
    for (const file of bundle.files) assert.deepEqual(decode(file), await readFile(path.join(f.workspace, file.path)));
    assert.equal(decode(bundle.baseline).toString(), '# immutable independent baseline\n');
    assert.notEqual(bundle.baseline.digest, bundle.files.find((file) => file.path === 'oracle.py').digest);
    assert.deepEqual(pending.files, bundle.files.map(({ path, digest, size }) => ({ path, digest, size })));
    assert.deepEqual(f.input, original, 'Freezing never mutates Mission/round state');
    assert.equal(Object.hasOwn(bundle, 'admissionId'), false);
    assert.equal(Object.hasOwn(bundle, 'verdict'), false);
    assert.deepEqual(await readdir(f.artifacts), [path.basename(pending.artifactPath)]);
  });
  await check('idempotent across clocks, instances, concurrent calls and restart reads', async () => {
    const f = await fixture();
    const first = await f.store.freeze(f.input);
    const originalBytes = await readFile(first.artifactPath);
    const restarted = createPendingCandidateStore({ artifactDirForMission: f.artifactDirForMission, now: () => new Date('2027-01-01') });
    const results = await Promise.all([f.store.freeze(f.input), restarted.freeze(f.input), restarted.read(first)]);
    assert.deepEqual(results[0], first); assert.deepEqual(results[1], first);
    assert.equal(results[2].createdAt, first.createdAt);
    assert.deepEqual(await readFile(first.artifactPath), originalBytes);
    assert.equal((await readdir(f.artifacts)).length, 1);
  });
  await check('later mutable Workspace/state drift cannot change exported bytes', async () => {
    const f = await fixture(); const pending = await f.store.freeze(f.input); const before = await f.store.read(pending);
    await writeFile(path.join(f.workspace, 'deps/helper.py'), '# changed after freezing\n');
    await rm(path.join(f.workspace, 'operator.cpp'));
    f.state.baseline.oracleRunPy = '# changed baseline';
    f.state.testMatrix.repeats = 1;
    f.state.iterationStats.roundBudget.deadlineAt = '2099-01-01';
    assert.deepEqual(await f.store.read(pending), before);
  });
  await check('existing different/corrupted bytes are rejected and never replaced', async () => {
    const f = await fixture(); const pending = await f.store.freeze(f.input);
    const original = await readFile(pending.artifactPath);
    const malformed = Buffer.from('{truncated');
    await writeFile(pending.artifactPath, malformed);
    await refuses(f.store.read(pending), 'CORRUPT');
    await refuses(f.store.freeze(f.input), 'CORRUPT');
    assert.deepEqual(await readFile(pending.artifactPath), malformed);
    const edits = [
      (b) => { b.files[0].content = Buffer.from('tampered').toString('base64'); },
      (b) => { b.baseline.content = Buffer.from('tampered').toString('base64'); },
      (b) => { b.manifest.diff.diff += '\n# fake'; },
      (b) => { b.manifest.roundBudget.deadlineAt = '2099-01-01'; },
      (b) => { b.manifest.semanticSnapshot.semanticContract.operator = 'foreign'; },
      (b) => { b.manifest.testSpec.correctness.requestedCases = 1; },
      (b) => { b.manifest.candidate.sourceRunId = 'other'; },
      (b) => { b.createdAt = '2027-01-01T00:00:00.000Z'; },
    ];
    for (const edit of edits) {
      const changed = JSON.parse(original); edit(changed); newEnvelopeHash(changed);
      await writeFile(pending.artifactPath, canonicalJson(changed) + '\n');
      await assert.rejects(f.store.read(pending), (error) => error.code.startsWith('PENDING_CANDIDATE_'));
    }
    await writeFile(pending.artifactPath, original);
    for (const update of [{ candidateId: 'foreign' }, { sourceRunId: 'foreign' }, { files: [] }, { status: 'tested' }, { baselineDigest: contentDigest('foreign') }]) {
      await refuses(f.store.read({ ...pending, ...update }), 'IDENTITY_INVALID');
    }
    const different = structuredClone(f.input); different.candidate.id = 'another-candidate';
    const other = await f.store.freeze(different);
    const otherBytes = await readFile(other.artifactPath);
    await writeFile(pending.artifactPath, otherBytes);
    await refuses(f.store.read(pending), 'IDENTITY_INVALID');
    await refuses(f.store.freeze(f.input), 'CONFLICT');
    assert.deepEqual(await readFile(pending.artifactPath), otherBytes, 'Existing different bytes must never be replaced');
  });
  await check('path escape, wrong artifact directory and source path collisions refused', async () => {
    const f = await fixture();
    for (const name of ['../outside.py', '/outside.py', 'C:/outside.py', 'deps/../escape.py', '.git/config', 'deps/*.py']) {
      const input = structuredClone(f.input); input.mission.sourceFiles = [{ path: name }];
      await refuses(f.store.freeze(input), 'PATH_INVALID');
    }
    const input = structuredClone(f.input); input.mission.sourceFiles = [{ path: 'DEPS/other.py' }];
    await refuses(f.store.freeze(input), 'PATH_INVALID');
    const pending = await f.store.freeze(f.input);
    const outside = path.join(f.root, path.basename(pending.artifactPath));
    await writeFile(outside, await readFile(pending.artifactPath));
    await refuses(f.store.read({ ...pending, artifactPath: outside }), 'PATH_INVALID');
    await refuses(f.store.read({ ...pending, artifactPath: path.join(f.artifacts, '..', 'elsewhere.json') }), 'PATH_INVALID');
    await refuses(f.store.freeze({ ...f.input, workspace: 'relative' }), 'PATH_INVALID');
    const overlapping = createPendingCandidateStore({ artifactDirForMission: () => path.join(f.workspace, 'artifacts') });
    await refuses(overlapping.freeze(f.input), 'STORAGE_UNSAFE');
  });
  await check('source/storage symlinks, directory junctions and hardlinks refused', async () => {
    const f = await fixture();
    const outside = path.join(f.root, 'external'); await mkdir(outside);
    await writeFile(path.join(outside, 'source.py'), '# external');
    await symlink(outside, path.join(f.workspace, 'linked'), process.platform === 'win32' ? 'junction' : 'dir');
    const input = structuredClone(f.input); input.mission.sourceFiles = [{ path: 'linked/source.py' }];
    await refuses(f.store.freeze(input), 'STORAGE_UNSAFE');
    await link(path.join(outside, 'source.py'), path.join(f.workspace, 'linked-file.py'));
    input.mission.sourceFiles = [{ path: 'linked-file.py' }];
    await refuses(f.store.freeze(input), 'STORAGE_UNSAFE');
    await symlink(outside, f.artifacts, process.platform === 'win32' ? 'junction' : 'dir');
    await refuses(f.store.freeze(f.input), 'STORAGE_UNSAFE');
    await rm(f.artifacts);
    const pending = await f.store.freeze(f.input);
    const copy = path.join(outside, 'bundle.json'); await writeFile(copy, await readFile(pending.artifactPath));
    await rm(pending.artifactPath); await link(copy, pending.artifactPath);
    await refuses(f.store.read(pending), 'STORAGE_UNSAFE');
  });
  await check('aggregate source, metadata and stored bundle size limits', async () => {
    const f = await fixture();
    await writeFile(path.join(f.workspace, 'deps/data.bin'), Buffer.alloc(PENDING_CANDIDATE_LIMITS.maxSourceBytes));
    await refuses(f.store.freeze(f.input), 'LIMIT_EXCEEDED');
    await writeFile(path.join(f.workspace, 'deps/data.bin'), Buffer.from([0]));
    const excessive = structuredClone(f.input); excessive.candidate.summary = 'x'.repeat(PENDING_CANDIDATE_LIMITS.maxMetadataBytes);
    await refuses(f.store.freeze(excessive), 'LIMIT_EXCEEDED');
    const tooMany = structuredClone(f.input); tooMany.mission.sourceFiles = Array.from({ length: PENDING_CANDIDATE_LIMITS.maxFiles + 1 }, (_, i) => ({ path: `deps/file-${i}.py` }));
    await refuses(f.store.freeze(tooMany), 'LIMIT_EXCEEDED');
    const largePatch = structuredClone(f.input); largePatch.diff.diff = 'x'.repeat(PENDING_CANDIDATE_LIMITS.maxPatchBytes + 1);
    largePatch.diff.digest = contentDigest(largePatch.diff.diff); largePatch.candidate.patchDigest = largePatch.diff.digest;
    await refuses(f.store.freeze(largePatch), 'LIMIT_EXCEEDED');
    const pending = await f.store.freeze(f.input);
    await writeFile(pending.artifactPath, Buffer.alloc(PENDING_CANDIDATE_LIMITS.maxBundleBytes + 1));
    await refuses(f.store.read(pending), 'LIMIT_EXCEEDED');
  });
  await check('missing baseline, source, round, semantic and mismatched diff fail closed', async () => {
    const f = await fixture();
    const changes = [
      ['BASELINE_REQUIRED', (i) => { i.state.baseline = {}; }],
      ['IDENTITY_INVALID', (i) => { i.state.iterationStats.roundBudget = null; }],
      ['IDENTITY_INVALID', (i) => { i.state.activeMissionId = 'foreign'; }],
      ['IDENTITY_INVALID', (i) => { i.candidate.patchDigest = contentDigest('wrong'); }],
      ['IDENTITY_INVALID', (i) => { i.candidate.roundId = 'foreign-round'; }],
      ['IDENTITY_INVALID', (i) => { i.candidate.missionId = 'foreign-mission'; }],
      ['IDENTITY_INVALID', (i) => { i.diff.workspace = f.root; }],
      ['SEMANTIC_INVALID', (i) => { i.mission.semanticSnapshot.status = 'draft'; }],
      ['SEMANTIC_INVALID', (i) => { i.state.testMatrix.testSpec.inputs[0].shape = [32]; }],
      ['NOT_FOUND', (i) => { i.mission.sourceFiles = [{ path: 'missing.py' }]; }],
    ];
    for (const [code, change] of changes) { const input = structuredClone(f.input); change(input); await refuses(f.store.freeze(input), code); }
    const fallback = structuredClone(f.input); delete fallback.state.baseline.oracleRunPy;
    const pending = await f.store.freeze(fallback);
    assert.equal(decode((await f.store.read(pending)).baseline).toString(), '# fallback must not win\n');
  });
  await check('read-only rejection does not create artifact directories or restore sources', async () => {
    const f = await fixture();
    const pending = await f.store.freeze(f.input);
    await rm(pending.artifactPath); await rmdir(f.artifacts);
    await refuses(f.store.read(pending), 'NOT_FOUND');
    assert.equal((await readdir(f.root)).includes('artifacts'), false);
  });
  await check('operator/run.py compatibility and fixed Profile complete file contract', async () => {
    const f = await fixture();
    await mkdir(path.join(f.workspace, 'operator'));
    await writeFile(path.join(f.workspace, 'operator/run.py'), '# compatible bridge\n');
    await rm(path.join(f.workspace, 'run.py'));
    const input = structuredClone(f.input); input.mission.sourcePolicy.sourceFiles = [];
    input.mission.operatorProfile = { candidateContract: { allowedFiles: ['operator/run.py', 'deps/helper.py'] } };
    const pending = await f.store.freeze(input); const bundle = await f.store.read(pending);
    assert.equal(bundle.manifest.entrypoint, 'operator/run.py');
    assert.deepEqual(bundle.files.map((file) => file.path), ['deps/helper.py', 'operator/run.py']);
  });
  console.log(`[pending-candidate-store] ${cases} cases passed (${((performance.now() - started) / 1000).toFixed(2)} s)`);
} finally {
  assert.equal(path.basename(temporary).startsWith('pending-candidate-store-'), true);
  await rm(temporary, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
