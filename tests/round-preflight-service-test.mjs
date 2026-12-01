import { buildBaselineEvidence } from '../client-runtime/accept-gate.mjs';
import assert from 'node:assert/strict';
import { createRoundPreflightService } from '../client-runtime/application/round-preflight-service.mjs';

const calls = [];
const service = createRoundPreflightService({ settleGenerationAttemptBeforeStart: (...args) => { calls.push(args); return { blocked: false }; }, buildRuntimePreflight: async () => ({ ready: true, workspace: '/w' }) });
const state = { activeMissionId: 'm', missions: [{ id: 'm', goal: 'g' }] };
const result = await service.prepare({ state, goal: 'g', retryMode: 'correctness' });
assert.equal(result.blocked, false);
assert.equal(result.mission.id, 'm');
assert.equal(result.preflight.workspace, '/w');
assert.equal(calls[0][2].retryMode, 'correctness');
const blocked = createRoundPreflightService({ settleGenerationAttemptBeforeStart: () => ({ blocked: true }), buildRuntimePreflight: async () => { throw new Error('must not call'); } });
assert.equal((await blocked.prepare({ state, goal: 'g' })).blocked, true);
console.log('[round-preflight-service] settlement, preflight, and blocked contracts passed');

const cpuState = { ...state, stage: 'evidence', agent: { status: 'completed', runId: 'prior' },
  benchmark: { status: 'complete', experienceCollectionPending: false },
  decisionReview: { status: 'resolved', recommendation: 'reference' }, iterationStats: { experienceCollection: { status: 'recorded' } } };
let targets = 0, cpuOptions;
const cpu = createRoundPreflightService({ assertTargetReady: async () => { targets++; },
  settleGenerationAttemptBeforeStart: () => ({ blocked: false }),
  buildRuntimePreflight: async (_mission, options) => { cpuOptions = options; return { ready: true }; } });
await cpu.prepare({ state: cpuState, candidateGenerationOnly: true });
assert.equal(targets, 0); assert.deepEqual(cpuOptions, { candidateGenerationOnly: true });
await cpu.prepare({ state }); assert.equal(targets, 1, 'initial start retains target admission');
for (const mutate of [s => { s.benchmark.experienceCollectionPending = true; }, s => { s.iterationStats.experienceCollection.status = 'failed'; }, s => { s.stage = 'validation'; }]) {
  const invalid = structuredClone(cpuState); mutate(invalid);
  await assert.rejects(cpu.prepare({ state: invalid, candidateGenerationOnly: true }), { code: 'CANDIDATE_GENERATION_COLLECTION_REQUIRED' });
}
console.log('[round-preflight-service] internal CPU preparation requires a resolved collected result; initial target admission remains');

{
  const { readFile } = await import('node:fs/promises');
  const { createRoundArtifactGuard } = await import('../client-runtime/application/round-artifact-guard.mjs');
  const f = JSON.parse(await readFile(new URL('./fixtures/initial-baseline-records.json', import.meta.url), 'utf8'))[0];
  // Explicit current CPU-derived entrance receipt. Archived fixture bytes and
  // its recorded timing values remain untouched; this is not historical metadata.
  f.task.result.measurementBinding.benchmarkEntrypoints = { candidate: 'run', reference: 'run', sharedInputs: true };
  f.state.baseline.evidence = buildBaselineEvidence({ ...f.state, benchmark: { ...f.task.payload,
    status: 'complete', runId: f.task.payload.requestId, testTaskId: f.task.taskId,
    remoteTaskId: f.task.remoteTaskId, completedAt: f.task.completedAt,
    executionPackage: f.task.result.executionPackage }, currentBest: {}, appliedCandidateId: null, candidateEvaluations: [] }, f.task.result);
  const g = createRoundArtifactGuard({ isStrictZeroSourceMission: () => false, nowMs: () => Date.parse(f.observedAt),
    readBaselineTask: async () => f.task, inspectPackageSource: async () => f.source,
    initialGenerationBinding: { environmentId: f.source.manifest.environment.id, target: f.source.manifest.target, adapter: f.source.manifest.adapter } });
  let prepares = 0;
  const p = createRoundPreflightService({ assertTargetReady: () => assert.fail('CPU initial target probe'),
    assertCpuGenerationReady: g.assertCpuGenerationReady, settleGenerationAttemptBeforeStart: () => ({ blocked: false }),
    buildRuntimePreflight: async (_mission, options) => { prepares++; assert.equal(options.candidateGenerationOnly, true); return { ready: true }; } });
  await p.prepare({ state: f.state, candidateGenerationOnly: true }); assert.equal(prepares, 1);
  await assert.rejects(cpu.prepare({ state: f.state, candidateGenerationOnly: true }), { code: 'CANDIDATE_GENERATION_COLLECTION_REQUIRED' });
  f.task.payload.requestId = 'foreign';
  await assert.rejects(p.prepare({ state: f.state, candidateGenerationOnly: true }), { code: 'INITIAL_GENERATION_BASELINE_MISMATCH' });
  assert.equal(prepares, 1, 'raw mismatch fails before workspace or provider preparation');
}
console.log('[round-preflight-service] initial CPU path requires bound raw baseline; missing guard and wrong run fail before preparation');
