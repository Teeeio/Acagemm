import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import vm from 'node:vm';
import { createBaselineBenchmarkService } from '../client-runtime/application/baseline-benchmark-service.mjs';
import { createBenchmarkCommands } from '../client-runtime/application/benchmark-command.mjs';
import { isStrictZeroSourceMission } from '../client-runtime/baseline-resolver.mjs';
import { createBaselineOrchestrationService } from '../client-runtime/application/baseline-orchestration-service.mjs';
const calls = [];
const createService = ({ strict = false, policy = 'continue', activeResearch = false,
  matrixPolicy = () => ({ profile: 'fixed' }),
  benchmark = { start: async ({ state }) => { calls.push('benchmark'); return { ...state, benchmarkStarted: true }; } },
} = {}) => createBaselineOrchestrationService({
  inferMissionMatrix: matrixPolicy,
  isFixedOperatorMission: () => false,
  isStrictZeroSourceMission: () => strict,
  isResearchAgentActive: () => activeResearch,
  sourceService: { select: () => ({ source: { repository: 'r' }, semanticFallback: false }) },
  sourceInspection: { inspect: async () => ({ valid: true }) },
  materializerPolicy: { inspect: () => ({ action: policy }) },
  materializerRecovery: { recover: async ({ state }) => { calls.push('recover'); return { state: { ...state, recovered: true } }; } },
  materializerCommand: { start: async ({ state }) => { calls.push('materialize'); return { ...state, materializing: true }; } },
  benchmark,
  appendRuntimeEvent: () => {},
});

assert.equal((await createService().start({ state: {}, mission: {}, reason: '' })).benchmarkStarted, true);
assert.deepEqual(calls.splice(0), ['benchmark']);
assert.equal((await createService({ strict: true, policy: 'materialize' }).start({ state: {}, mission: {}, reason: '' })).materializing, true);
assert.deepEqual(calls.splice(0), ['materialize']);
assert.equal((await createService({ strict: true, policy: 'recover' }).start({ state: {}, mission: {}, reason: '' })).recovered, true);
assert.deepEqual(calls.splice(0), ['recover']);
const waiting = { baseline: { materializer: { status: 'running' } } };
assert.equal(await createService({ strict: true, policy: 'wait' }).start({ state: waiting, mission: {}, reason: '' }), waiting);
assert.deepEqual(calls, []);
const researchState = {};
assert.equal(await createService({ activeResearch: true }).start({ state: researchState, mission: {}, reason: '' }), researchState);
console.log('[baseline-orchestration-service] branch progression contracts passed');

// Exercise the composition root's actual policy, not a second implementation or
// a fixed-C500 stub. This VM evaluates only its existing pure function; no server,
// provider, device or product state is started. The real application services and
// benchmark command below bind its output into the frozen submission and state.
const composition = await readFile(new URL('../client-runtime/local-server.mjs', import.meta.url), 'utf8');
const begin = composition.indexOf('const inferMissionMatrix = ');
const end = composition.indexOf('\nconst hasSourceContent = ', begin);
assert.ok(begin >= 0 && end > begin, 'locate the actual composition-owned matrix policy');
const context = vm.createContext({ structuredClone, isStrictZeroSourceMission });
vm.runInContext(composition.slice(begin, end) + '\nglobalThis.matrixPolicy = inferMissionMatrix;', context);
const matrixPolicy = (...args) => structuredClone(context.matrixPolicy(...args));
const matrix = {
  environments: ['C500'], stages: ['Correctness', 'Full Benchmark'],
  correctnessCases: 24, warmup: 50, repeats: 200, settleTolerance: 0.02, maxSettlements: 8,
  testSpec: { correctness: { requestedCases: 24, atol: 0.001, rtol: 0.001 },
    benchmark: { requiredProfiles: ['primary', 'small', 'boundary'], warmup: 50, repeats: 200,
      shapes: [{ name: 'primary', dims: { M: 512, K: 512, N: 512 } },
        { name: 'small', dims: { M: 32, K: 32, N: 64 } },
        { name: 'boundary', dims: { M: 127, K: 129, N: 257 } }] } },
};
const title = '[five-round-feedback-20261015] C500 five-round feedback [attempt-5] OP14 gemm [37cfe910c424]';
const cases = [
  { name: 'actual random title containing 910', hardware: ['C500'], environments: ['C500'], title, expected: ['C500'] },
  { name: 'goal mentions another device', hardware: ['C500'], environments: ['C500'], goal: 'Compare Ascend 910 and iluvatar mechanisms', expected: ['C500'] },
  ...['CUDA', 'nvidia-gpu', 'Ascend910B', 'gpu-iluvatar-mainstream', 'custom-device'].map(device => ({
    name: `explicit matrix ${device}`, hardware: [device], environments: [device], title, expected: [device],
  })),
  { name: 'explicit matrix without hardware', environments: ['CUDA', 'C500'], title, expected: ['CUDA', 'C500'] },
  { name: 'hardware without matrix environment', hardware: ['C500'], title, expected: ['C500'] },
  { name: 'other hardware without matrix environment', hardware: ['custom-device'], title, expected: ['custom-device'] },
  { name: 'explicit conflict stays visible', hardware: ['C500'], environments: ['Ascend910B'], goal: 'iluvatar', expected: ['Ascend910B'] },
  { name: 'legacy Ascend inference', goal: 'Ascend 910 operator', expected: ['npu-ascend-910'] },
  { name: 'legacy Iluvatar inference', goal: 'MR-V100 operator', expected: ['gpu-iluvatar-mainstream'] },
  { name: 'legacy default', goal: 'operator', expected: ['gpu-iluvatar-mainstream'] },
  { name: 'legacy empty arrays', hardware: [], environments: [], goal: 'Ascend 910', expected: ['npu-ascend-910'] },
];
for (const item of cases) {
  const mission = { id: 'matrix-policy-owner', title: item.title || 'operator', goal: item.goal || '',
    ...(item.hardware ? { hardware: item.hardware } : {}) };
  const fallback = structuredClone(matrix);
  if (item.environments) fallback.environments = item.environments;
  else delete fallback.environments;
  const before = structuredClone({ mission, fallback });
  const resolved = matrixPolicy(mission, fallback);
  assert.deepEqual(resolved.environments, item.expected, item.name);
  assert.deepEqual({ ...resolved, environments: null }, { ...matrix, environments: null }, `${item.name}: preserve the complete test contract`);
  assert.deepEqual({ mission, fallback }, before, `${item.name}: pure inference must not mutate inputs`);

  let frozen, submitted;
  const registry = createBenchmarkCommands({ addAuditEvent() {}, appendRuntimeEvent() {},
    hashKey: () => 'cpu-fixture', isFixedOperatorMission: () => false,
    localC500Config: { enabled: false, executionMode: 'cpu' }, normalizeBaselineKind: value => value,
    resolveBaselineRunPlan: async () => ({ baselineKind: 'pytorch_reference', candidateId: 'baseline-pytorch-reference',
      runPy: 'def run(inputs): return inputs\n', runPySource: 'CPU-fixture', digestSeed: 'CPU-fixture' }),
    operatorTestQueue: { submit: async request => {
      assert.deepEqual(request, frozen.request, 'freeze the complete request before queue submission');
      submitted = structuredClone(request);
      return { taskId: 'CPU-fixture-task', submittedAt: '2026-10-15T00:00:01.000Z' };
    } },
  });
  const benchmark = createBaselineBenchmarkService({ registry, executeCommand: async ({ state, type, body }) => {
    const prepared = await registry[type].prepare({ state, body, intent: { runId: 'CPU-fixture-run' },
      recordIntent: async intent => { frozen = structuredClone(intent); }, runEffect: action => action() });
    registry[type].apply(state, prepared.payload);
    return { state };
  } });
  const clocks = { missionBudgetStartedAt: '2026-10-15T00:00:00.000Z', missionBudgetMs: 2400000,
    iterationStats: { round: 0, roundBudget: { startedAt: '2026-10-15T00:00:00.000Z', deadlineAt: '2026-10-15T00:15:00.000Z' } } };
  const state = { activeMissionId: mission.id, missions: [mission], testMatrix: fallback, ...structuredClone(clocks) };
  await createService({ matrixPolicy, benchmark }).start({ state, mission, reason: item.name });
  assert.equal(submitted.missionId, mission.id);
  assert.deepEqual(submitted.hardware, item.hardware || item.expected, `${item.name}: explicit hardware is never repaired or relabelled`);
  assert.deepEqual(submitted.matrix, resolved, `${item.name}: request uses the production policy`);
  assert.deepEqual(state.testMatrix, resolved, `${item.name}: persisted projection retains that matrix`);
  assert.deepEqual(state.benchmark.matrix, resolved);
  for (const key of Object.keys(clocks)) assert.deepEqual(state[key], clocks[key], `${item.name}: no clock or round change`);
  if (item.name === 'explicit conflict stays visible') assert.notDeepEqual(submitted.hardware, submitted.matrix.environments);
}
console.log(`[baseline-orchestration-service] ${cases.length} actual composition-policy/command bindings passed (CPU ports, no HTTP or hardware)`);
