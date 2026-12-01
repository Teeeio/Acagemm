import { buildBaselineEvidence } from '../client-runtime/accept-gate.mjs';
import assert from 'node:assert/strict';
import { createAutopilotService } from '../client-runtime/application/autopilot-service.mjs';
const service = createAutopilotService({ contextService: { prepare: () => ({ enabled: false }) }, fixedProfileService: {}, strictSourceService: {}, candidateBaselineService: {}, candidateActionService: {}, validationService: {}, iteration: {}, isFixedOperatorMission: () => false, isStrictZeroSourceMission: () => false, runtimeMode: () => 'reference-fixture' });
assert.deepEqual(await service.advance({ id: 'state' }), { state: { id: 'state' }, action: 'none' });
console.log('[autopilot-service] application boundary contract passed');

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
  const g = createRoundArtifactGuard({ isStrictZeroSourceMission: () => false, readBaselineTask: async () => f.task,
    inspectPackageSource: async () => f.source, nowMs: () => Date.parse(f.observedAt),
    initialGenerationBinding: { environmentId: f.source.manifest.environment.id, target: f.source.manifest.target, adapter: f.source.manifest.adapter } });
  let starts = 0;
  const ports = { contextService: { prepare: state => ({ enabled: !state.missionPaused && process.env.NO_AUTO_LOOP !== '1', mission: state.missions[0], candidate: null }) },
    fixedProfileService: {}, strictSourceService: {}, candidateBaselineService: {}, candidateActionService: {}, validationService: {},
    iteration: { startMainRound: async ({ state, candidateGenerationOnly }) => {
      starts++; if (candidateGenerationOnly) await g.assertCpuGenerationReady({ state, mission: state.missions[0] });
      return state;
    } }, isFixedOperatorMission: () => false, isStrictZeroSourceMission: () => false, runtimeMode: () => 'managed' };
  const a = createAutopilotService({ ...ports, canStartInitialGeneration: g.canStartInitialGeneration });
  assert.equal((await a.startInitialGeneration(structuredClone(f.state))).action, 'none', 'blocked/no-run does not report a launch');
  assert.equal(starts, 1);
  const fake = structuredClone(f.state); delete fake.baseline.evidence;
  assert.equal((await a.advance(fake)).action, 'candidate_agent_started'); assert.equal(starts, 2, 'structurally ineligible state keeps ordinary full admission');
  const saved = process.env.NO_AUTO_LOOP;
  try { process.env.NO_AUTO_LOOP = '1'; await a.advance(structuredClone(f.state)); assert.equal(starts, 2); }
  finally { if (saved === undefined) delete process.env.NO_AUTO_LOOP; else process.env.NO_AUTO_LOOP = saved; }
  await createAutopilotService(ports).advance(structuredClone(f.state)); assert.equal(starts, 3, 'no-port callers keep original ordinary path');
}
console.log('[autopilot-service] narrow first start never fabricates run success; structurally ineligible and no-port callers retain ordinary admission');
