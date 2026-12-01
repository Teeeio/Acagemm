import assert from 'node:assert/strict';
import { applyOperatorTestSnapshot, matchesOperatorTestSnapshot } from '../client-runtime/operator-test-evidence.mjs';
import { buildBaselineEvidence, evaluateAcceptGate } from '../client-runtime/accept-gate.mjs';
import { completeCorrectness, createCoverage, coverageIsComplete } from '../client-runtime/correctness-coverage.mjs';
import { contentDigest } from '../client-runtime/execution-package-contract.mjs';
import { runAutomaticAdoption, runKnowledgeMaintenance, toPublishedKnowledgeAsset } from '../client-runtime/state-store.mjs';

const upstreamSource = {
  authority: 'upstream',
  repository: 'https://github.com/flashinfer-ai/flashinfer.git',
  commit: 'ee3fda10',
  path: 'flashinfer/decode.py',
  operator: 'paged_decode',
  expandedSingleFile: true,
};

const baselineEvidence = {
  required: true,
  kind: 'pytorch_reference',
  status: 'complete',
  source: upstreamSource,
  evidence: {
    kind: 'pytorch_reference',
    status: 'complete',
    environment: 'C500',
    value: 50.0,
    unit: 'us',
    shapeKey: JSON.stringify({ correctnessCases: 24 }),
    liveHardware: true,
    source: upstreamSource,
  },
};

const createState = ({ goal = '将 C500 latency p50 控制在 45 us 以下', correctness = true, baseline = baselineEvidence } = {}) => ({
  activeMissionId: 'MIS_GATE',
  appliedCandidateId: 'candidate-real',
  missions: [{ id: 'MIS_GATE', title: 'Gate Operator', goal, metric: 'latency p50', hardware: ['C500', 'CUDA'], baseline }],
  stage: 'validation',
  agent: { runtimeKind: 'codex-cli', status: 'executing', messages: [], currentAction: null },
  benchmark: {
    status: 'running',
    testTaskId: 'task-gate',
    remoteTaskId: 'backend-task-gate',
    runId: 'run-gate',
    candidate: { id: 'candidate-real', digest: 'sha256:test', sourceRunId: 'source-run-gate' },
    matrix: { correctnessCases: 24 },
  },
  decisionReview: { status: 'idle', policy: { id: 'policy.test' } },
  candidateEvaluations: [{ id: 'candidate-real', title: 'Real Candidate', version: 'agent.1', files: 'kernel.cu', patchDigest: 'sha256:test', hypothesis: 'reduce launch overhead', change: 'cache launch plan' }],
  failureRecords: [],
  knowledgeDrafts: [],
  runtimeEvents: [],
  auditEvents: [],
  currentBest: { candidateId: null, value: '--' },
  baseline,
  knowledgeMaintenance: { status: 'idle' },
  testMatrix: { correctnessCases: 24 },
  correctness,
});

// The Accept Gate requires a pass to be proven over the contract's whole case
// set: `total` alone cannot show it, because a runner that aborts after the
// first failure still reports the requested count as `total`. This is the
// manifest a real pass-path runner writes (tools/local-c500-runner.py). The
// negative cases at the end of this file own the rule itself.
const completeCoverage = (total) => createCoverage({ required: total });
const passingCorrectness = (total) => completeCorrectness(total);

const result = ({ value = 41.8, correctness = true, liveHardware = false } = {}) => ({
  benchmark: [
    { environment: 'C500', value, unit: 'us', correctness: correctness ? passingCorrectness(24) : { passed: false, total: 24 } },
    { environment: 'CUDA', value: 36.8, unit: 'us', correctness: correctness ? passingCorrectness(24) : { passed: false, total: 24 } },
  ],
  tracer: { format: 'operator-trace/v1', events: [{ name: 'kernel' }] },
  profiler: { format: 'operator-profile/v1', metrics: { kernelDurationUs: 20 } },
  environment: { runtime: liveHardware ? 'live-runtime' : 'mock-runtime', liveHardware },
});

const passingState = createState();
const passingGate = evaluateAcceptGate(passingState, result());
assert.equal(passingGate.passed, true);
assert.equal(passingGate.result, 'eligible');
assert.equal(passingGate.publishable, false);
// P2_EVIDENCE_ACCEPTANCE.md: the legacy flat `evidenceSource` is a projection of
// the same decision's execution classification, not an independent publication
// authority. Assert it against that decision instead of the removed `'mock'`
// literal; the nonpublishability itself is asserted separately above.
assert.equal(passingGate.evidenceSource, passingGate.decision.execution.kind);
assert.equal(passingGate.decision.execution.kind, 'simulation');
assert.ok(passingGate.skippedRules.includes('cross_platform.regression'));
applyOperatorTestSnapshot(passingState, { taskId: 'task-gate', status: 'completed', progress: 100, completedAt: new Date().toISOString(), result: result() });
assert.equal(passingState.decisionReview.recommendation, 'adopt');
assert.equal(passingState.candidateEvaluations[0].classification, 'eligible');
assert.equal(passingState.knowledgeDrafts.length, 1);
assert.equal(passingState.knowledgeDrafts[0].evidenceLevel, '模拟证据');
assert.equal(passingState.knowledgeDrafts[0].status, 'simulation');
runAutomaticAdoption(passingState);
assert.equal(passingState.stage, 'curation');
assert.equal(passingState.currentBest.candidateId, 'candidate-real');
assert.equal(passingState.currentBest.verified, false);
runKnowledgeMaintenance(passingState);
assert.equal(passingState.publishedAssets[0].status, 'simulation');
assert.equal(passingState.knowledgeMaintenance.summary.autoPublished, 0);
assert.equal(passingState.knowledgeMaintenance.summary.reviewRequired, 1);
const staleMockState = createState();
staleMockState.benchmark.result = result();
staleMockState.knowledgeDrafts = [{ ...passingState.knowledgeDrafts[0], status: 'validated', evidenceLevel: 'Level 3' }];
staleMockState.publishedAssets = [toPublishedKnowledgeAsset(staleMockState.knowledgeDrafts[0])];
staleMockState.knowledgeMaintenance = { status: 'completed' };
runKnowledgeMaintenance(staleMockState);
assert.equal(staleMockState.publishedAssets[0].status, 'simulation');
assert.equal(staleMockState.knowledgeDrafts[0].evidenceLevel, '模拟证据');

// Legacy migration (P2_EVIDENCE_ACCEPTANCE.md): a `liveHardware` boolean is not
// publication authority, and "looks like operator-trace/v1 + operator-profile/v1"
// is not real diagnostic qualification. These test doubles carry no
// status/source/content/binding, so the full real branch must fail and the
// result must stay nonpublishable. The old `passed=true`/`publishable=true`
// assertions were the defect this contract closes.
const liveState = createState();
const liveGate = evaluateAcceptGate(liveState, result({ liveHardware: true }));
assert.equal(liveGate.passed, false, 'format-only diagnostics cannot satisfy the required full real diagnostic branch');
assert.equal(liveGate.publishable, false, 'a liveHardware boolean alone never authorizes publication');
assert.ok(liveGate.failedRules.includes('evidence.complete'));
assert.equal(liveGate.decision?.diagnostics?.tracer?.evidenceEligible, false);
assert.notEqual(liveGate.decision?.publication?.status, 'allowed');

// Dedicated qualified real positive: real completed tool provenance, content
// that satisfies the kernel-measurement rules, and an exact candidate/run
// binding. This is a controlled contract test double, not proof of a live
// publication run.
const qualifiedBinding = {
  missionId: 'MIS_GATE',
  candidateId: 'candidate-real',
  candidateDigest: 'sha256:test',
  runId: 'run-gate',
  taskId: 'backend-task-gate',
  sourceRunId: 'source-run-gate',
  semanticDigest: null,
};
const qualifiedRealResult = ({ value = 41.8 } = {}) => ({
  ...result({ value, liveHardware: true }),
  environment: {
    runtime: 'local-c500-runner/v1',
    service: 'local-c500-adapter',
    source: 'local-c500',
    liveHardware: true,
    publishable: true,
    candidateDigest: 'sha256:test',
    runId: 'run-gate',
    sourceRunId: 'source-run-gate',
    taskId: 'backend-task-gate',
  },
  tracer: {
    format: 'operator-trace/v1',
    status: 'completed',
    source: 'mctracer',
    simulated: false,
    binding: qualifiedBinding,
    artifacts: ['artifacts/mctracer/stdout.txt'],
    events: [{ category: 'kernel', name: 'paged_decode_kernel', startUs: 0, durationUs: 12.5 }],
  },
  profiler: {
    format: 'operator-profile/v1',
    status: 'completed',
    source: 'mcProfiler',
    simulated: false,
    binding: qualifiedBinding,
    artifacts: ['artifacts/mcProfiler/stdout.txt'],
    metrics: { kernelDurationUs: 12.5, occupancy: 0.62, bandwidth: 412.5 },
  },
});
const qualifiedState = createState();
const qualifiedGate = evaluateAcceptGate(qualifiedState, qualifiedRealResult());
assert.equal(qualifiedGate.passed, true, 'fully qualified real diagnostics satisfy the full real branch');
assert.equal(qualifiedGate.publishable, true, 'qualified unrestricted real evidence may pass the domain publication policy');
assert.equal(qualifiedGate.decision?.publication?.status, 'allowed');
// The production snapshot must carry its own backend identity and the queue
// request id. Omitting remoteTaskId/payload.requestId would leave the expected
// task binding null, so the fixture would "pass" without ever checking the
// sourceRunId / queue runId / remoteTaskId distinction.
applyOperatorTestSnapshot(qualifiedState, {
  taskId: 'task-gate',
  remoteTaskId: 'backend-task-gate',
  payload: { requestId: 'run-gate', runId: 'run-gate' },
  status: 'completed',
  progress: 100,
  completedAt: new Date().toISOString(),
  result: qualifiedRealResult(),
});
assert.equal(qualifiedState.benchmark.remoteTaskId, 'backend-task-gate');
assert.equal(qualifiedState.benchmark.requestId, 'run-gate');
const qualifiedDecision = qualifiedState.benchmark.evidenceDecision;
assert.ok(qualifiedDecision, 'the production apply path stores the exact decision on benchmark.evidenceDecision');
assert.equal(qualifiedDecision.binding.runId, 'run-gate', 'queue runId is retained as its own identity');
assert.equal(qualifiedDecision.binding.taskId, 'backend-task-gate', 'remoteTaskId is retained as its own identity');
assert.equal(qualifiedDecision.binding.sourceRunId, 'source-run-gate', 'sourceRunId is retained as its own identity');
assert.notEqual(qualifiedDecision.binding.runId, qualifiedDecision.binding.taskId);
assert.notEqual(qualifiedDecision.binding.runId, qualifiedDecision.binding.sourceRunId);
runAutomaticAdoption(qualifiedState);
runKnowledgeMaintenance(qualifiedState);
assert.equal(qualifiedState.currentBest.verified, true);
// Consumer projection uses the same decision's execution.source; the flat Gate
// evidenceSource is not consulted and no legacy string grants publication.
assert.equal(qualifiedState.currentBest.evidenceSource, qualifiedDecision.execution.source);
assert.equal(qualifiedState.currentBest.evidenceSource, 'local-c500');
assert.equal(qualifiedState.publishedAssets[0].status, 'published');

const sharedGpuState = createState();
const sharedGpuGate = evaluateAcceptGate(sharedGpuState, {
  ...result({ liveHardware: true }),
  environment: {
    runtime: 'local-shared-gpu-runner/v1', source: 'local-shared-gpu',
    executionMode: 'gpu', liveHardware: true, publishable: false,
  },
});
assert.equal(sharedGpuGate.passed, true, 'shared GPU measurements may still drive development iteration');
assert.equal(sharedGpuGate.publishable, false, 'shared GPU evidence cannot authorize publication');
assert.equal(sharedGpuGate.evidenceSource, 'shared-gpu-development');

const incompleteLocalC500State = createState();
const incompleteLocalC500Gate = evaluateAcceptGate(incompleteLocalC500State, {
  ...result({ liveHardware: true }),
  tracer: { format: 'operator-trace/v1', status: 'missing', events: [] },
  profiler: { format: 'operator-profile/v1', status: 'missing', metrics: {} },
  environment: { runtime: 'local-c500-runner/v1', service: 'local-c500-adapter', liveHardware: true },
});
assert.equal(incompleteLocalC500Gate.passed, true, 'local benchmark-core development may adopt with unavailable optional diagnostics');
// Legacy migration: missing/mock diagnostics used to be projected to
// publishable=true through the liveHardware boolean. The frozen contract says
// missing status never proves availability and publication requires both
// qualified real diagnostics, so this result stays nonpublishable.
assert.equal(incompleteLocalC500Gate.publishable, false);
assert.equal(incompleteLocalC500Gate.result, 'eligible');
assert.ok(!incompleteLocalC500Gate.failedRules.includes('evidence.complete'));
assert.equal(incompleteLocalC500Gate.rules.find((rule) => rule.id === 'diagnostics.mctracer')?.passed, false);
assert.equal(incompleteLocalC500Gate.rules.find((rule) => rule.id === 'diagnostics.mcprofiler')?.passed, false);
assert.equal(incompleteLocalC500Gate.decision?.diagnostics?.tracer?.available, false);
assert.notEqual(incompleteLocalC500Gate.decision?.publication?.status, 'allowed', 'unavailable diagnostics must block publication');

const maximizeState = createState({ goal: '目标不设上限，加速比越高越好' });
maximizeState.objective = { mode: 'maximize', metric: 'latency p50', direction: 'minimize', completionPolicy: 'budget_or_plateau' };
maximizeState.missions[0].objective = maximizeState.objective;
applyOperatorTestSnapshot(maximizeState, { taskId: 'task-gate', status: 'completed', progress: 100, completedAt: new Date().toISOString(), result: qualifiedRealResult({ value: 39.5 }) });
assert.equal(maximizeState.decisionReview.recommendation, 'adopt');
runAutomaticAdoption(maximizeState);
assert.equal(maximizeState.stage, 'evidence', 'maximize mission 采用后不应进入发布终态');
assert.equal(maximizeState.currentBest.candidateId, 'candidate-real');
assert.equal(maximizeState.knowledgeMaintenance.status, 'ready');
runKnowledgeMaintenance(maximizeState);
assert.equal(maximizeState.stage, 'evidence', 'maximize mission 经验记录后仍应继续迭代');
assert.equal(maximizeState.knowledgeMaintenance.status, 'completed');
assert.equal(maximizeState.agent.phase, 'Current best 已更新，继续优化');
assert.ok(maximizeState.runtimeEvents.some((event) => event.type === 'decision.auto_adopted' && event.payload?.objectiveMode === 'maximize'));
assert.ok(maximizeState.runtimeEvents.some((event) => event.type === 'knowledge.maintenance_completed' && event.payload?.objectiveMode === 'maximize'));

const baselineRunState = createState({ baseline: { required: true, kind: 'pytorch_reference', status: 'missing', evidence: null } });
baselineRunState.benchmark.purpose = 'baseline';
baselineRunState.benchmark.baselineKind = 'pytorch_reference';
baselineRunState.benchmark.baselineSource = upstreamSource;
applyOperatorTestSnapshot(baselineRunState, { taskId: 'task-gate', status: 'completed', progress: 100, completedAt: new Date().toISOString(), result: result({ value: 55, liveHardware: true }) });
assert.equal(baselineRunState.baseline.status, 'complete');
assert.equal(baselineRunState.baseline.evidence.kind, 'pytorch_reference');
assert.equal(baselineRunState.baseline.evidence.source.repository, upstreamSource.repository);
assert.equal(baselineRunState.decisionReview.recommendation, 'baseline');
assert.equal(baselineRunState.currentBest.candidateId, null);

const generatedBaselineState = createState({
  goal: '优化 C500 latency p50',
  baseline: {
    required: true,
    kind: 'pytorch_reference',
    status: 'complete',
    evidence: { ...baselineEvidence.evidence, source: { ...upstreamSource, authority: 'generated' } },
  },
});
const generatedBaselineGate = evaluateAcceptGate(generatedBaselineState, result());
assert.equal(generatedBaselineGate.passed, false, '自动生成 baseline 不能作为采用依据');
assert.ok(generatedBaselineGate.failedRules.includes('baseline.current_reference'));

const naiveV0State = createState({
  goal: '优化 C500 latency p50',
  baseline: {
    required: true,
    kind: 'naive_v0',
    status: 'complete',
    sourcePolicy: { requireAuthority: false, requireSingleFileExpansion: true, allowGeneratedV0: true },
    evidence: {
      ...baselineEvidence.evidence,
      kind: 'naive_v0',
      value: 58.0,
      source: {
        authority: 'generated',
        kind: 'naive_v0',
        type: 'naive_v0',
        repository: 'mission-workspace',
        commit: 'v0',
        path: 'generated/paged_decode/naive_v0/run.py',
        expandedSingleFile: true,
        basedOn: 'v0',
      },
    },
  },
});
const naiveV0Gate = evaluateAcceptGate(naiveV0State, result());
assert.equal(naiveV0Gate.passed, true, '显式标注的 naive_v0 baseline 应允许作为当前有效基线');
assert.ok(naiveV0Gate.rules.find((rule) => rule.id === 'baseline.current_reference')?.passed);

const noBaselineState = createState({ goal: '优化 C500 latency p50', baseline: { required: true, kind: 'pytorch_reference', status: 'missing', evidence: null } });
const noBaselineGate = evaluateAcceptGate(noBaselineState, result());
assert.equal(noBaselineGate.passed, false, '缺少 PyTorch reference baseline 时不能采用优化候选');
assert.ok(noBaselineGate.failedRules.includes('baseline.current_reference'));
assert.ok(noBaselineGate.failedRules.includes('performance.target'));

const noTargetInitialState = createState({ goal: '优化 C500 latency p50' });
const noTargetInitialGate = evaluateAcceptGate(noTargetInitialState, result());
assert.equal(noTargetInitialGate.passed, true, '无阈值且无 current best 时，应与 PyTorch reference baseline 比较');
assert.equal(noTargetInitialGate.result, 'eligible');

const suitePolicy = { acceptFirstCorrectCandidate: true, requireStrictImprovement: true, requireAllProfilesNoRegression: true };
const suiteResult = (profiles, values) => ({
  ...result(),
  // P2_EVIDENCE_ACCEPTANCE.md: fixed-matrix KEEP/DISCARD is exercised on the
  // documented local benchmark-core live path, where the real diagnostics stay
  // optional. The dedicated qualified-real positive above owns the full
  // status/source/binding/events/metrics publication branch. A bare
  // liveHardware=true plus format-only envelopes is no longer live evidence.
  environment: { runtime: 'local-c500-runner/v1', service: 'local-c500-adapter', source: 'local-c500', liveHardware: true },
  benchmark: profiles.map((profile, index) => ({ environment: 'C500', profile, value: values[index], unit: 'us', correctness: passingCorrectness(24) })),
});
const createSuiteState = (profiles, bestValues = null) => {
  const state = createState({ goal: '建立 Triton baseline 后进行三轮优化', baseline: structuredClone(baselineEvidence) });
  state.missions[0].testScenario = { iterationPolicy: suitePolicy };
  state.testMatrix = { correctnessCases: 24, testSpec: { benchmark: { requiredProfiles: profiles, primaryProfile: profiles[0] } } };
  state.benchmark.matrix = structuredClone(state.testMatrix);
  state.baseline.evidence.shapeKey = JSON.stringify({ correctnessCases: 24 });
  if (bestValues) state.currentBest = { candidateId: 'candidate-best', value: `${bestValues[0]} us`, measurements: profiles.map((profile, index) => ({ profile, value: bestValues[index], unit: 'us' })) };
  return state;
};
for (const suiteProfiles of [['MQA Medium', 'MQA Large'], ['MLA Medium', 'MLA Large']]) {
  const suiteInitialGate = evaluateAcceptGate(createSuiteState(suiteProfiles), suiteResult(suiteProfiles, [120, 130]));
  assert.equal(suiteInitialGate.passed, true, '首个通过固定 Correctness 的 Triton 版本必须成为性能 baseline，即使暂未快于 PyTorch');
  assert.match(suiteInitialGate.rules.find((rule) => rule.id === 'performance.target')?.expected || '', /首个通过/);

  const suiteBestState = createSuiteState(suiteProfiles, [120, 130]);
  assert.equal(evaluateAcceptGate(suiteBestState, suiteResult(suiteProfiles, [119, 130])).passed, true, '至少一项严格提升且另一个固定 profile 无回退时 KEEP');
  assert.equal(evaluateAcceptGate(suiteBestState, suiteResult(suiteProfiles, [120, 130])).passed, false, '两个 profile 全部持平时 DISCARD');
  assert.equal(evaluateAcceptGate(suiteBestState, suiteResult(suiteProfiles, [119, 131])).passed, false, '任一固定 profile 回退时 DISCARD');
  const missingProfileGate = evaluateAcceptGate(suiteBestState, suiteResult([suiteProfiles[0]], [119]));
  assert.equal(missingProfileGate.passed, false, '缺少任一固定 Benchmark shape 时不得通过 Gate');
  assert.ok(missingProfileGate.failedRules.includes('benchmark.profiles_complete'));
}

const researchBriefingState = createState({ goal: '相对 baseline 至少提升 20%；同族方向连续两轮改善低于 3% 时停止。' });
researchBriefingState.baseline.evidence.value = 100;
const researchBriefingGate = evaluateAcceptGate(researchBriefingState, result({ value: 75 }));
assert.equal(researchBriefingGate.passed, true, '研究简报中的百分比不能被解析成绝对延迟阈值');
assert.match(
  researchBriefingGate.rules.find((rule) => rule.id === 'performance.target')?.expected || '',
  /baseline 至少提升 20%/,
);

const aliasBaseline = {
  ...baselineEvidence,
  evidence: { ...baselineEvidence.evidence, environment: 'gpu-iluvatar-mainstream', value: 55.0 },
};
const aliasState = createState({
  goal: '优化天数 latency p50',
  baseline: aliasBaseline,
});
aliasState.missions[0].hardware = ['Iluvatar MR-V100'];
aliasState.testMatrix = { environments: ['天数 Iluvatar'], correctnessCases: 24 };
aliasState.benchmark.matrix = { environments: ['天数 Iluvatar'], correctnessCases: 24 };
const aliasGate = evaluateAcceptGate(aliasState, {
  ...result({ value: 49.0 }),
  benchmark: [{ environment: '天数 Iluvatar', value: 49.0, unit: 'us', correctness: passingCorrectness(24) }],
});
assert.equal(aliasGate.passed, true, 'runner 显示名、中文名和平台 ID 应归一到同一 runner');

const noTargetFasterState = createState({ goal: '优化 C500 latency p50' });
noTargetFasterState.currentBest = { candidateId: 'candidate-best', value: '45.0 us' };
const noTargetFasterGate = evaluateAcceptGate(noTargetFasterState, result({ value: 41.8 }));
assert.equal(noTargetFasterGate.passed, true, '无阈值时应与 current best 比较，latency 更低则通过');
assert.equal(noTargetFasterGate.result, 'eligible');

const noTargetSlowerState = createState({ goal: '优化 C500 latency p50' });
noTargetSlowerState.currentBest = { candidateId: 'candidate-best', value: '45.0 us' };
const noTargetSlowerGate = evaluateAcceptGate(noTargetSlowerState, result({ value: 48.2 }));
assert.equal(noTargetSlowerGate.passed, false);
assert.equal(noTargetSlowerGate.result, 'reference');
assert.ok(noTargetSlowerGate.failedRules.includes('performance.target'));

const referenceState = createState();
applyOperatorTestSnapshot(referenceState, { taskId: 'task-gate', status: 'completed', progress: 100, completedAt: new Date().toISOString(), result: result({ value: 48.2 }) });
assert.equal(referenceState.decisionReview.recommendation, 'reference');
assert.equal(referenceState.candidateEvaluations[0].classification, 'reference');
assert.equal(referenceState.stage, 'evidence');

// §9: current best, the mission's final target and publication eligibility are
// three separate questions. A candidate strictly better than current best but
// short of the parsed target must be reported as stage progress and retained as
// the new current best — it used to be discarded, because whenever a numeric
// target parses the target comparison hides the current-best comparison.
const progressState = createState({ goal: '将 C500 latency p50 控制在 45 us 以下' });
progressState.currentBest = { candidateId: 'candidate-best', value: '50.0 us' };
const progressGate = evaluateAcceptGate(progressState, result({ value: 48.2 }));
assert.equal(progressGate.passed, false, 'it did not reach the mission target');
assert.equal(progressGate.result, 'reference');
assert.ok(progressGate.failedRules.includes('performance.target'));
assert.equal(progressGate.progress.status, 'improved_current_best');
assert.equal(progressGate.progress.retainable, true);
assert.equal(progressGate.decision.progress.status, 'improved_current_best');
assert.equal(progressGate.decision.progress.retainable, true);
assert.equal(progressGate.publishable, false, 'retention is not publication');
assert.equal(progressGate.decision.publication.status, 'blocked');
assert.match(progressGate.summary, /保留为新的当前最佳/);
const progressRule = progressGate.rules.find((rule) => rule.id === 'performance.current_best');
assert.equal(progressRule.required, false);
assert.equal(progressRule.passed, true);
// Informational only: it must never appear among the rules that decide the verdict.
assert.ok(!progressGate.passedRules.includes('performance.current_best'));
assert.ok(!progressGate.failedRules.includes('performance.current_best'));

// A tie is not progress, so it must not move current best.
const tieState = createState({ goal: '将 C500 latency p50 控制在 45 us 以下' });
tieState.currentBest = { candidateId: 'candidate-best', value: '48.2 us' };
const tieGate = evaluateAcceptGate(tieState, result({ value: 48.2 }));
assert.equal(tieGate.progress.status, 'not_improved');
assert.equal(tieGate.progress.retainable, false);
assert.equal(tieGate.result, 'reference');

// Retention must never ride on a candidate that failed correctness.
const blockedProgressState = createState({ goal: '将 C500 latency p50 控制在 45 us 以下' });
blockedProgressState.currentBest = { candidateId: 'candidate-best', value: '50.0 us' };
const blockedProgressGate = evaluateAcceptGate(blockedProgressState, result({ value: 48.2, correctness: false }));
assert.equal(blockedProgressGate.progress.status, 'improved_current_best');
assert.equal(blockedProgressGate.progress.retainable, false);
assert.ok(blockedProgressGate.progress.reasons.includes('progress.not_retained'));
assert.equal(blockedProgressGate.result, 'failed');

// End to end: the retained candidate becomes current best, is not publishable,
// is marked as a stage improvement rather than an acceptance, and the mission does
// not advance to the evidence stage as if the target had been met.
const retainedState = createState({ goal: '将 C500 latency p50 控制在 45 us 以下' });
retainedState.currentBest = { candidateId: 'candidate-best', value: '50.0 us' };
applyOperatorTestSnapshot(retainedState, { taskId: 'task-gate', status: 'completed', progress: 100, completedAt: new Date().toISOString(), result: result({ value: 48.2 }) });
assert.equal(retainedState.decisionReview.recommendation, 'reference');
const stageBeforeAdoption = retainedState.stage;
runAutomaticAdoption(retainedState);
assert.equal(retainedState.currentBest.candidateId, 'candidate-real', 'a real stage improvement must not be lost');
assert.equal(retainedState.currentBest.retainedAs, 'round_improvement');
assert.equal(retainedState.currentBest.verified, false, 'retention must not grant publication');
assert.equal(retainedState.currentBest.evidenceDecision.publication.status, 'blocked');
assert.equal(retainedState.stage, stageBeforeAdoption, 'the mission target was not met, so the stage must not advance');
assert.equal(retainedState.agent.status, 'executing', 'the agent must not report itself finished on a stage improvement');
assert.match(retainedState.agent.messages.at(-1).title, /未达任务最终目标/);
assert.equal(retainedState.decisionReview.resolution.note.includes('未达任务最终目标'), true);

// A candidate that met the target still adopts and advances exactly as before.
const acceptedState = createState({ goal: '将 C500 latency p50 控制在 45 us 以下' });
acceptedState.currentBest = { candidateId: 'candidate-best', value: '50.0 us' };
applyOperatorTestSnapshot(acceptedState, { taskId: 'task-gate', status: 'completed', progress: 100, completedAt: new Date().toISOString(), result: result({ value: 41.8 }) });
runAutomaticAdoption(acceptedState);
assert.equal(acceptedState.currentBest.candidateId, 'candidate-real');
assert.equal(acceptedState.currentBest.retainedAs, 'accepted');
assert.equal(acceptedState.stage, 'curation');

// A failed Gate must not move current best on its own. The legacy flat-Gate path
// reaches adoption without a decision object, so it is the one place a candidate
// that failed correctness could still have become "current best".
const legacyFailedState = createState();
legacyFailedState.agent = { ...legacyFailedState.agent, runtimeKind: 'reference-fixture' };
legacyFailedState.benchmark = { ...legacyFailedState.benchmark, status: 'complete' };
legacyFailedState.decisionReview = {
  ...legacyFailedState.decisionReview,
  status: 'resolved',
  candidateId: 'candidate-real',
  gate: { passed: false, passedRules: [], evaluatedRules: 5, result: 'failed' },
};
runAutomaticAdoption(legacyFailedState);
assert.equal(legacyFailedState.currentBest.candidateId ?? null, null, 'a failed Gate must not become current best');

const failedState = createState();
applyOperatorTestSnapshot(failedState, { taskId: 'task-gate', status: 'completed', progress: 100, completedAt: new Date().toISOString(), result: result({ correctness: false }) });
assert.equal(failedState.decisionReview.recommendation, 'reject');
assert.equal(failedState.candidateEvaluations.length, 0);
assert.equal(failedState.failureRecords[0].failure.disposition, 'candidate_removed');
assert.equal(failedState.failureRecords[0].extractedExperience.status, 'extracted');

const infraFailedState = createState();
applyOperatorTestSnapshot(infraFailedState, {
  taskId: 'task-gate',
  status: 'failed',
  progress: 100,
  completedAt: new Date().toISOString(),
  error: { code: 'REMOTE_UNREACHABLE', message: 'remote API unreachable: Client network socket disconnected before secure TLS connection was established' },
});
assert.equal(infraFailedState.stage, 'validation');
assert.equal(infraFailedState.agent.status, 'awaiting_action');
assert.equal(infraFailedState.agent.phase, '远端测试基础设施待恢复');
assert.equal(infraFailedState.decisionReview.status, 'idle');
assert.equal(infraFailedState.candidateEvaluations[0].classification, undefined);
assert.equal(infraFailedState.failureRecords.length, 0);
assert.equal(infraFailedState.benchmark.lastServiceError.code, 'REMOTE_UNREACHABLE');
assert.ok(infraFailedState.runtimeEvents.some((event) => event.type === 'operator_test.infra_failed'));

const runnerTimeoutState = createState();
runnerTimeoutState.benchmark.purpose = 'candidate';
applyOperatorTestSnapshot(runnerTimeoutState, {
  taskId: 'task-gate',
  status: 'failed',
  progress: 100,
  completedAt: new Date().toISOString(),
  error: { code: 'REMOTE_TEST_FAILED', message: 'Compute runner did not return before the task timeout.' },
});
assert.equal(runnerTimeoutState.stage, 'diagnosis');
assert.equal(runnerTimeoutState.agent.status, 'completed');
assert.equal(runnerTimeoutState.agent.phase, '候选测试失败，继续优化');
assert.equal(runnerTimeoutState.decisionReview.recommendation, 'reject');
assert.equal(runnerTimeoutState.failureRecords[0].failure.code, 'REMOTE_TEST_FAILED');
assert.equal(runnerTimeoutState.candidateEvaluations[0].classification, 'rejected');
assert.ok(runnerTimeoutState.runtimeEvents.some((event) => event.type === 'operator_test.failed'));

// P2_EVIDENCE_ACCEPTANCE.md 5: an identical terminal snapshot is a governance
// no-op, including after a JSON round-trip restore. Idempotency is keyed on the
// full canonical snapshot content, never on a coincident completedAt.
const sameCompletedAt = '2026-09-12T00:00:00.000Z';
const productionSnapshot = (overrides = {}) => ({
  taskId: 'task-gate',
  remoteTaskId: 'backend-task-gate',
  payload: { requestId: 'run-gate', runId: 'run-gate' },
  status: 'completed',
  progress: 100,
  completedAt: sameCompletedAt,
  result: result(),
  ...overrides,
});
const replayState = createState();
applyOperatorTestSnapshot(replayState, productionSnapshot());
const afterFirstApply = {
  runtimeEvents: replayState.runtimeEvents.length,
  auditEvents: replayState.auditEvents.length,
  knowledgeDrafts: replayState.knowledgeDrafts.length,
  classification: replayState.candidateEvaluations[0]?.classification,
  recommendation: replayState.decisionReview.recommendation,
  snapshotFingerprint: replayState.benchmark.snapshotFingerprint,
};
assert.ok(afterFirstApply.runtimeEvents > 0, 'the first projection is processed');
assert.match(afterFirstApply.snapshotFingerprint, /^sha256:[a-f0-9]{64}$/);
assert.equal(matchesOperatorTestSnapshot(afterFirstApply.snapshotFingerprint, productionSnapshot()), true);
assert.equal(matchesOperatorTestSnapshot(afterFirstApply.snapshotFingerprint, productionSnapshot({ progress: 99 })), false);
const canonicalReplay = value => Array.isArray(value) ? value.map(canonicalReplay) : value && typeof value === 'object'
  ? Object.fromEntries(Object.keys(value).sort().map(key => [key, canonicalReplay(value[key])])) : value;
const legacyReplay = JSON.parse(JSON.stringify(replayState));
legacyReplay.benchmark.snapshotFingerprint = JSON.stringify(canonicalReplay(productionSnapshot()));
assert.equal(matchesOperatorTestSnapshot(legacyReplay.benchmark.snapshotFingerprint, productionSnapshot()), true);
applyOperatorTestSnapshot(legacyReplay, productionSnapshot());
assert.equal(legacyReplay.runtimeEvents.length, afterFirstApply.runtimeEvents, 'legacy exact replay remains a no-op');
assert.equal(legacyReplay.benchmark.snapshotFingerprint.startsWith('{'), true, 'legacy evidence is not migrated in place');
applyOperatorTestSnapshot(replayState, productionSnapshot());
assert.equal(replayState.runtimeEvents.length, afterFirstApply.runtimeEvents, 'same-object replay adds no events');
assert.equal(replayState.auditEvents.length, afterFirstApply.auditEvents, 'same-object replay adds no audit entries');
assert.equal(replayState.knowledgeDrafts.length, afterFirstApply.knowledgeDrafts, 'same-object replay adds no draft version');
assert.equal(replayState.candidateEvaluations[0]?.classification, afterFirstApply.classification);
assert.equal(replayState.decisionReview.recommendation, afterFirstApply.recommendation);
const restoredState = JSON.parse(JSON.stringify(replayState));
applyOperatorTestSnapshot(restoredState, JSON.parse(JSON.stringify(productionSnapshot())));
assert.equal(restoredState.benchmark.snapshotFingerprint, afterFirstApply.snapshotFingerprint);
assert.equal(restoredState.runtimeEvents.length, afterFirstApply.runtimeEvents, 'JSON-restore replay adds no events');
assert.equal(restoredState.auditEvents.length, afterFirstApply.auditEvents, 'JSON-restore replay adds no audit entries');
assert.equal(restoredState.knowledgeDrafts.length, afterFirstApply.knowledgeDrafts, 'JSON-restore replay adds no draft version');
assert.equal(restoredState.benchmark.completedAt, sameCompletedAt);

// Same task, same completedAt, same result: only the resource-release
// confirmation changes. That is a different fact and must be processed.
const releaseChangeState = createState();
applyOperatorTestSnapshot(releaseChangeState, productionSnapshot({ resourceRelease: { confirmed: true, status: 'confirmed' } }));
assert.equal(releaseChangeState.benchmark.status, 'complete');
assert.equal(releaseChangeState.benchmark.resourceRelease.confirmed, true);
applyOperatorTestSnapshot(releaseChangeState, productionSnapshot({
  resourceRelease: {
    confirmed: false, status: 'unconfirmed',
    reason: 'release not confirmed yet', nextAction: 'keep observing the owning backend',
  },
}));
assert.equal(releaseChangeState.benchmark.completedAt, sameCompletedAt);
assert.equal(releaseChangeState.benchmark.status, 'running', 'an unconfirmed release must not stay a terminal snapshot');
assert.equal(releaseChangeState.benchmark.resourceRelease.confirmed, false);
applyOperatorTestSnapshot(releaseChangeState, productionSnapshot({ resourceRelease: { confirmed: true, status: 'confirmed' } }));
assert.equal(releaseChangeState.benchmark.status, 'complete', 'a later release confirmation is processed again');
assert.equal(releaseChangeState.benchmark.resourceRelease.confirmed, true);

// Same task, same completedAt, same release: a result/diagnostic change is a
// different observation and must be re-evaluated, not swallowed by the equal
// timestamp.
const diagnosticChangeState = createState();
applyOperatorTestSnapshot(diagnosticChangeState, productionSnapshot());
assert.notEqual(diagnosticChangeState.benchmark.evidenceDecision.publication.status, 'allowed', 'simulation result is not publication authority');
applyOperatorTestSnapshot(diagnosticChangeState, productionSnapshot({ result: qualifiedRealResult() }));
assert.equal(diagnosticChangeState.benchmark.completedAt, sameCompletedAt);
assert.equal(diagnosticChangeState.benchmark.result.tracer.status, 'completed', 'the changed diagnostic envelope is projected');
assert.equal(diagnosticChangeState.benchmark.evidenceDecision.diagnostics.tracer.evidenceEligible, true);
assert.equal(diagnosticChangeState.benchmark.evidenceDecision.publication.status, 'allowed', 'the re-evaluated decision reflects the upgraded diagnostics');

// Required real diagnostics missing pauses for external verification without
// removing the candidate or driving a new Agent; a correct retry of the same
// candidate/run does not spawn a new Agent either.
const waitingState = createState();
applyOperatorTestSnapshot(waitingState, productionSnapshot({ result: result({ liveHardware: true }) }));
assert.equal(waitingState.benchmark.status, 'complete');
assert.equal(waitingState.decisionReview.status, 'waiting_external_verification');
assert.equal(waitingState.missionPaused, true);
assert.equal(waitingState.iterationStats.loopStatus, 'blocked');
assert.equal(waitingState.iterationStats.loopStatusReason, 'external_verification');
assert.equal(waitingState.agent.currentAction.id, 'action.external-verification');
assert.equal(waitingState.agent.runtimeKind, 'codex-cli');
assert.equal(waitingState.candidateEvaluations.length, 1, 'the waiting candidate is preserved');
assert.equal(waitingState.candidateEvaluations[0].id, 'candidate-real');
assert.equal(waitingState.failureRecords.length, 0, 'waiting for diagnostics is not a candidate failure');
applyOperatorTestSnapshot(waitingState, productionSnapshot({ result: qualifiedRealResult() }));
assert.equal(waitingState.missionPaused, false, 'a qualified retry clears the external-verification pause');
assert.equal(waitingState.iterationStats.loopStatus, 'running');
assert.equal(waitingState.iterationStats.loopStatusReason, null);
assert.equal(waitingState.decisionReview.status, 'auto_ready');
assert.equal(waitingState.agent.runtimeKind, 'codex-cli', 'the retry reuses the same Agent runtime, it does not spawn a new Agent');
assert.equal(waitingState.agent.currentAction.id, 'action.adoption-decision');
assert.equal(waitingState.candidateEvaluations.length, 1, 'the retry does not generate a new candidate');
assert.equal(waitingState.candidateEvaluations[0].id, 'candidate-real');

// P2 claim vs enforcement (IMPLEMENTATION_MAP §4bis): "correctness passed" must
// mean the contract's whole case set was executed, not that the runner stopped
// early and reported the requested count as `total`. Each case below is a
// measurement record that the pre-P2 gate would have accepted as correct.
const coverageCase = (label, correctness, expected) => {
  const measurements = result();
  const gate = evaluateAcceptGate(createState(), {
    ...measurements,
    benchmark: measurements.benchmark.map((item) => ({ ...item, correctness })),
  });
  assert.equal(gate.passed, expected, label);
  if (!expected) assert.ok(gate.failedRules.includes('correctness.complete'), `${label}: the coverage gap must be attributed to the correctness rule`);
  return gate;
};
const truncatedGate = coverageCase('a truncated attempt that still reports total=24 cannot pass', { passed: true, total: 24, executedCases: 6, coverage: { ...completeCoverage(24), plannedCases: 6, executedCases: 6, passedCases: 6, complete: false, skippedCases: 18, skippedReason: 'prefix_failed' } }, false);
// The operator-facing projection must show the cases that ran, not the requested count.
assert.equal(truncatedGate.rules.find((rule) => rule.id === 'correctness.complete').actual, 'C500 6/24 · CUDA 6/24');
coverageCase('a prefix that failed cannot pass', { passed: true, total: 24, executedCases: 24, coverage: { ...completeCoverage(24), complete: false, skippedReason: 'prefix_failed' } }, false);
coverageCase('a pass with no coverage manifest cannot pass', { passed: true, total: 24, executedCases: 24 }, false);
coverageCase('a manifest that skips cases cannot pass', { passed: true, total: 24, executedCases: 24, coverage: { ...completeCoverage(24), skippedCases: 1, complete: false, skippedReason: 'suffix_failed' } }, false);
coverageCase('a manifest whose required count is short of the contract cannot pass', { passed: true, total: 24, executedCases: 24, coverage: { ...completeCoverage(4) } }, false);
coverageCase('a declared attempted count below total cannot pass', { passed: true, total: 24, executedCases: 6, coverage: completeCoverage(24) }, false);
coverageCase('a full manifest over the whole contract still passes', passingCorrectness(24), true);

// Count-integrity contract: the leaf and the real Gate reject contradictory or
// malformed counts, but keep old records with absent counters and numeric strings.
const countIntegrityCase = (label, value, expected) => {
  assert.equal(coverageIsComplete(value), expected, label);
  coverageCase(label, value, expected);
};
for (const key of ['requiredCases', 'plannedCases', 'executedCases', 'passedCases', 'skippedCases']) {
  for (const invalid of [NaN, Infinity, -1, 24.5, Number.MAX_SAFE_INTEGER + 1, 'invalid', '', null, undefined, true, [], {}]) {
    const value = passingCorrectness(24);
    value.coverage[key] = invalid;
    countIntegrityCase('invalid manifest ' + key + ': ' + String(invalid), value, false);
  }
}
for (const key of ['executedCases', 'passedCases']) {
  for (const invalid of [0, 25, NaN, Infinity, -1, 24.5, Number.MAX_SAFE_INTEGER + 1, 'invalid', '', null, undefined, true, [], {}]) {
    countIntegrityCase('invalid explicit ' + key + ': ' + String(invalid), { ...passingCorrectness(24), [key]: invalid }, false);
  }
}
const fractionalCoverage = passingCorrectness(24);
fractionalCoverage.total = fractionalCoverage.executedCases = fractionalCoverage.passedCases = 24.5;
for (const key of ['requiredCases', 'plannedCases', 'executedCases', 'passedCases']) fractionalCoverage.coverage[key] = 24.5;
countIntegrityCase('internally equal fractional counts remain invalid', fractionalCoverage, false);
const stringCoverage = passingCorrectness(24);
for (const key of ['total', 'executedCases', 'passedCases']) stringCoverage[key] = String(stringCoverage[key]);
for (const key of ['requiredCases', 'plannedCases', 'executedCases', 'passedCases', 'skippedCases']) stringCoverage.coverage[key] = String(stringCoverage.coverage[key]);
countIntegrityCase('numeric string counts remain compatible', stringCoverage, true);
const legacyCoverage = passingCorrectness(24);
delete legacyCoverage.executedCases;
delete legacyCoverage.passedCases;
countIntegrityCase('absent optional counters remain compatible', legacyCoverage, true);

// The scored reading must have settled (2026-09-22). The scored profile is measured
// first in a fresh process, and on this timer one frozen artifact reads anywhere from
// 9.2 to 17.4us depending on whether that process caught a boosted clock — two
// artifacts reproducibly 40% apart were recorded as an identical tie on it. The runner
// now takes whole settlements until two consecutive ones agree and reports `settled`;
// the Gate must refuse to decide on one that did not.
const withSettlement = (measurements, settled) => ({
  ...measurements,
  benchmark: measurements.benchmark.map((item) => {
    if (item.environment !== 'C500') return item;
    const row = { ...item };
    if (settled === undefined) delete row.settled;
    else { row.settled = settled; row.settlements = 8; }
    return row;
  }),
});
const settlementReason = (gate) => gate.decision.adoption.reasons;

// A reading that meets the target must not be adopted on an unsettled number...
const unsettledMeetsTarget = evaluateAcceptGate(createState(), withSettlement(result({ value: 41.8 }), false));
assert.equal(unsettledMeetsTarget.passed, false, '读数未稳定时不得采用候选');
assert.equal(unsettledMeetsTarget.decision.adoption.status, 'reference', '未稳定时保留为弱候选参考，而不是判为失败');
// ...and — the defect this rule exists to stop — one that misses it must not be
// recorded as "no improvement" either.
const unsettledMissesTarget = evaluateAcceptGate(createState(), withSettlement(result({ value: 49.9 }), false));
assert.deepEqual(settlementReason(unsettledMissesTarget), ['adoption.measurement_unsettled']);
assert.deepEqual(settlementReason(unsettledMeetsTarget), ['adoption.measurement_unsettled']);
assert.ok(!settlementReason(unsettledMeetsTarget).includes('adoption.performance_not_met'), '「无法判定」不得被记成「没有提升」');
assert.equal(unsettledMeetsTarget.progress.status, 'not_measured', '未稳定的读数不是测量值，不能用作相对 current best 的阶段进展');
const settledRow = unsettledMeetsTarget.rules.find((rule) => rule.id === 'performance.settled');
assert.equal(settledRow.passed, false);
assert.equal(settledRow.skipped, false);
assert.equal(settledRow.actual, '取满 8 次结算仍未达成一致');
// A reading the runner declared settled, and one from a record that predates the field,
// both keep exactly the previous decision.
assert.equal(evaluateAcceptGate(createState(), withSettlement(result({ value: 41.8 }), true)).passed, true);
const undeclaredGate = evaluateAcceptGate(createState(), withSettlement(result({ value: 41.8 }), undefined));
assert.equal(undeclaredGate.passed, true, '未声明 settled 的旧记录行为不变');
assert.equal(undeclaredGate.rules.find((rule) => rule.id === 'performance.settled').skipped, true);

// The threshold is `baseline * (1 - target)`, a product of a measured baseline and a
// declared target, so a candidate that meets the target lands a few parts in 1e8 off it.
// This is the recorded case: improvement 0.1999999818101055 against a 0.2 target —
// 8.191999979317188us against a 8.191999793052674us threshold, a gap of 0.19
// femtoseconds, i.e. six orders below the timer's own resolution.
const targetDustState = createState({ goal: '相对 baseline 至少提升 20%' });
targetDustState.baseline.evidence.value = 10.239999741315842;
assert.equal(evaluateAcceptGate(targetDustState, result({ value: 8.191999979317188 })).passed, true, '落在浮点尘埃上的达标读数不得被判为未达目标');
// The allowance is a part per million, so a candidate that genuinely missed the target
// still misses it: 8.193us is 0.012% over the threshold, 120x the allowance.
assert.equal(evaluateAcceptGate(targetDustState, result({ value: 8.193 })).passed, false);

// An unsettled baseline measurement is not a baseline. Every later candidate is judged
// as an improvement over this number, so recording one the runner reported as
// unrepeatable would anchor the whole Mission to a coin flip. The task did complete, so
// this asks for a re-measurement instead of failing the Mission.
const unsettledBaselineState = createState({ baseline: { required: true, kind: 'pytorch_reference', status: 'missing', evidence: null } });
unsettledBaselineState.benchmark.purpose = 'baseline';
unsettledBaselineState.benchmark.baselineKind = 'pytorch_reference';
unsettledBaselineState.benchmark.baselineSource = upstreamSource;
applyOperatorTestSnapshot(unsettledBaselineState, {
  taskId: 'task-gate', status: 'completed', progress: 100, completedAt: new Date().toISOString(),
  result: withSettlement(result({ value: 55, liveHardware: true }), false),
});
assert.equal(unsettledBaselineState.baseline.status, 'failed');
assert.equal(unsettledBaselineState.baseline.error.code, 'BASELINE_MEASUREMENT_UNSETTLED');
assert.notEqual(unsettledBaselineState.baseline.evidence?.settled, false, '未稳定读数不得成为 baseline 证据');
assert.equal(unsettledBaselineState.agent.status, 'awaiting_action', '读数未稳定是可重试状态，不能把运行态挂住');
assert.equal(unsettledBaselineState.agent.currentAction.id, 'action.validation-matrix');
assert.equal(unsettledBaselineState.stage, 'candidate', '未应用候选补丁时回到候选阶段，不留在证据阶段');
assert.equal(unsettledBaselineState.benchmark.status, 'idle', '一次未稳定的测量不得把 benchmark 留在终态');
assert.equal(unsettledBaselineState.candidateEvaluations.length, 1);
// The same measurement, settled, still establishes the baseline exactly as before.
const settledBaselineState = createState({ baseline: { required: true, kind: 'pytorch_reference', status: 'missing', evidence: null } });
settledBaselineState.benchmark.purpose = 'baseline';
settledBaselineState.benchmark.baselineKind = 'pytorch_reference';
settledBaselineState.benchmark.baselineSource = upstreamSource;
applyOperatorTestSnapshot(settledBaselineState, {
  taskId: 'task-gate', status: 'completed', progress: 100, completedAt: new Date().toISOString(),
  result: withSettlement(result({ value: 55, liveHardware: true }), true),
});
assert.equal(settledBaselineState.baseline.status, 'complete');
assert.equal(settledBaselineState.baseline.evidence.settled, true);

console.log('[accept-gate] provenance, target, eligible, reference, hard-failure, snapshot-replay, diagnostic-wait, correctness-coverage and measurement-settlement dispositions passed');

// Formal paired observations are not the independent diagnostic comparison flag.
for (const value of [20, 80]) {
  const state = createState(); state.currentBest = { candidateId: 'prior', value: '45us' };
  const reading = withSettlement(result({ value }), true);
  reading.benchmark[0].comparisonUsable = false;
  const gate = evaluateAcceptGate(state, reading);
  assert.equal(gate.passed, false, 'an unusable pair cannot pass a numeric target');
  assert.equal(gate.progress.status, 'not_measured');
  assert.equal(gate.progress.retainable, false);
  assert.ok(!gate.decision.adoption.reasons.includes('adoption.performance_not_met'));
  applyOperatorTestSnapshot(state, { taskId: 'task-gate', status: 'completed', result: reading });
  runAutomaticAdoption(state);
  assert.equal(state.currentBest.candidateId, 'prior', 'actual settlement/adoption must preserve the existing best');
}
// The producer itself constructs successful RCCR witnesses from CPU sampler ports.
const { spawnSync: spawnPairedPython } = await import('node:child_process');
const { fileURLToPath: pairedFilePath } = await import('node:url');
const { createSemanticSnapshot: pairSnapshot, freezeSemanticSnapshot: freezePairSnapshot,
  createSemanticTaskBinding: pairBinding, semanticTestSpecDigest: pairSpecDigest } = await import('../client-runtime/semantic-snapshot.mjs');
const producer = spawnPairedPython(process.env.OPERATOR_GPU_PYTHON || process.env.PYTHON || 'python', ['-I', '-B', '-c', `
import importlib.util,json,sys
spec=importlib.util.spec_from_file_location('pair_gate_fixture',sys.argv[1]);base=importlib.util.module_from_spec(spec);spec.loader.exec_module(base)
def produce(reference_values,candidate_values,settle_tolerance=.02):
 candidate=object();reference=object()
 values={candidate:iter(candidate_values),reference:iter(reference_values)}
 def sample(module,torch,inputs,warmup,repeats,**opts):
  value=next(values[module]);stats={'p50Us':value,'p95Us':value,'minUs':value,'maxUs':value,'samples':repeats,'warmup':warmup}
  stats,settled,count=base._settle_measurements(lambda:stats,opts['settle_tolerance'],opts['max_settlements'])
  return {**stats,'settled':settled,'settlements':count}
 base._benchmark_one=sample
 return base._benchmark_inputs(candidate,None,[{'name':'primary','inputs':None}],50,200,reference,max_settlements=8,settle_tolerance=settle_tolerance)[0]
rows=[produce([20.,20.],[value,value]) for value in (16.,18.,14.)]
rows.extend([
 produce([100.,100.],[99.5,100.5]),
 produce([20.,20.],[15.9,16.1]),
 produce([20.,20.],[15.8,16.]),
 produce([96.,98.56,98.816],[99.072,98.816,98.56]),
 produce([20.,20.],[24.,24.]),
 # R6 small-profile numbers replayed through the current CPU producer, not new hardware evidence.
 produce([54.27199974656105]*2,[60.15999987721443,59.647999703884125]),
 produce([60.15999987721443,59.647999703884125],[54.27199974656105]*2),
 produce([100.]*2,[101.99999999999997]*2),
 produce([100.]*2,[102.]*2),
 produce([64.]*2,[65.]*2,.015625),
 produce([65.]*2,[64.]*2,.015625),
 produce([100.]*2,[101.,102.5]),
 produce([100.]*2,[102.5,101.]),
])
print(json.dumps(rows))
`, pairedFilePath(new URL('../tools/local-c500-runner.py', import.meta.url))], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
assert.equal(producer.status, 0, producer.stderr || producer.error?.message);
const pairedProducerRows = JSON.parse(producer.stdout);
const { benchmarkDirectionFor } = await import('../client-runtime/evidence-decision.mjs');
assert.equal(pairedProducerRows[0].measurementEvidence.pairing.method, 'interleaved-abba');
const pairFixture = (index = 0, goal = '相对 baseline 至少提升 20%', profileNames = ['primary']) => {
  const state = createState({ goal, baseline: structuredClone(baselineEvidence) });
  const testSpec = { schemaVersion: 'operator-studio.test-spec/v1', correctness: { requestedCases: 24 },
    benchmark: { requiredProfiles: profileNames, primaryProfile: 'primary' } };
  state.testMatrix = { correctnessCases: 24, testSpec }; state.benchmark.matrix = structuredClone(state.testMatrix);
  const mission = state.missions[0]; mission.testMatrix = state.testMatrix;
  mission.baseline = { ...state.baseline, oracleRunPy: 'def run(x): return x\n' };
  mission.semanticSnapshot = freezePairSnapshot(pairSnapshot({ mission }));
  const semantic = pairBinding(mission.semanticSnapshot, { testSpec,
    oracleDigest: mission.semanticSnapshot.correctnessContract.oracleDigest,
    baselineDigest: mission.semanticSnapshot.benchmarkContract.baselineDigest });
  state.benchmark.semanticBinding = semantic;
  state.candidateEvaluations[0].sourceObservation = { binding: { candidateDigest: 'sha256:test', sourceRunId: 'source-run-gate' },
    files: [{ path: 'run.py', sourceDigest: 'sha256:' + 'f'.repeat(64) }] };
  const pkg = { packageDigest: 'sha256:' + 'a'.repeat(64), environmentDigest: 'sha256:' + 'b'.repeat(64),
    acceptanceDigest: 'sha256:' + 'c'.repeat(64), workspaceId: state.activeMissionId };
  state.benchmark.executionPackage = structuredClone(pkg);
  state.baseline.evidence.value = 10; // Historical raw latency differs by 2x from today's reference.
  state.baseline.evidence.testSpecDigest = pairSpecDigest(testSpec);
  const produced = structuredClone(pairedProducerRows[index]);
  const reading = { ...result(), semanticBinding: semantic, executionPackage: structuredClone(pkg),
    measurementBinding: { oracleDigest: semantic.oracleDigest.replace('sha256:', ''), candidateSourceDigest: 'f'.repeat(64),
      binding: { runId: state.benchmark.runId, semanticDigest: semantic.semanticDigest, candidateDigest: 'sha256:test',
        sourceRunId: 'source-run-gate', taskId: state.benchmark.remoteTaskId } },
    benchmark: [{ ...produced, environment: 'C500', metric: 'latency p50', value: produced.p50Us, unit: 'us', correctness: passingCorrectness(24) }] };
  return { state, reading };
};
const pairedGood = pairFixture();
const pairedGoodGate = evaluateAcceptGate(pairedGood.state, pairedGood.reading);
assert.equal(pairedGoodGate.passed, true, '20% paired gain must not be rejected using a stale 10us denominator');
const independentDiagnostics = structuredClone(pairedGood.reading);
independentDiagnostics.profiler.comparisonUsable = false;
assert.equal(evaluateAcceptGate(pairedGood.state, independentDiagnostics).passed, true, 'candidate-only diagnostics must not block qualified formal timing');
assert.equal(pairedGoodGate.decision.benchmark.comparisons[0].candidateOverReference, 0.8);
assert.equal(pairedGoodGate.decision.benchmark.comparisons[0].referenceValue, 20);
assert.equal(pairedGood.reading.benchmark[0].value, 16, 'raw us must not become normalized synthetic us');
const pairedAbsolute = pairFixture(0, '将 C500 latency p50 控制在 15 us 以下');
assert.equal(evaluateAcceptGate(pairedAbsolute.state, pairedAbsolute.reading).passed, false, 'absolute limits use actual 16us, not 10*0.8');
for (const mutate of [
  row => { row.comparisonUsable = false; }, row => { delete row.comparisonUsable; },
  row => { row.measurementEvidence.pairing.withinPairAgreement = false; },
  row => { delete row.measurementEvidence.pairing.withinPairAgreement; },
  row => { row.measurementEvidence.pairing.method = 'unknown'; },
  row => { row.referenceMeasurement.settled = false; }, row => { delete row.referenceMeasurement; },
  row => { row.referenceMeasurement.p50Us = Infinity; },
]) {
  const { state, reading } = pairFixture(); mutate(reading.benchmark[0]);
  const gate = evaluateAcceptGate(state, reading);
  assert.equal(gate.passed, false); assert.equal(gate.progress.status, 'not_measured');
  assert.equal(gate.decision.benchmark.comparisons[0].candidateOverReference, null);
}
for (const mutate of [
  ({ reading }) => { reading.measurementBinding.oracleDigest = 'd'.repeat(64); },
  ({ reading }) => { delete reading.measurementBinding; },
  ({ reading }) => { reading.measurementBinding.binding.runId = 'foreign-run'; },
  ({ reading }) => { reading.executionPackage.environmentDigest = 'sha256:' + 'd'.repeat(64); },
  ({ state }) => { state.benchmark.semanticBinding.testSpecDigest = 'sha256:' + 'd'.repeat(64); },
  ({ reading }) => { reading.measurementBinding.binding.candidateDigest = 'sha256:foreign'; },
  ({ reading }) => { reading.measurementBinding.binding.taskId = 'foreign-task'; },
  ({ reading }) => { reading.measurementBinding.binding.sourceRunId = 'foreign-agent'; },
  ({ reading }) => { reading.measurementBinding.candidateSourceDigest = 'd'.repeat(64); },
  ({ state }) => { state.missions[0].semanticSnapshot = structuredClone(state.missions[0].semanticSnapshot); state.missions[0].semanticSnapshot.testSpec.correctness.requestedCases = 23; },
]) {
  const fixture = pairFixture(); mutate(fixture);
  const gate = evaluateAcceptGate(fixture.state, fixture.reading);
  assert.equal(gate.passed, false); assert.equal(gate.progress.retainable, false);
  assert.equal(gate.decision.benchmark.comparisons[0].candidateOverReference, null);
}
const oldBestPair = pairFixture(); oldBestPair.state.currentBest = { candidateId: 'old', value: '1us' };
const unknownBest = evaluateAcceptGate(oldBestPair.state, oldBestPair.reading);
assert.equal(unknownBest.passed, false); assert.equal(unknownBest.progress.status, 'not_measured');
// Existing adoption stores the complete decision, so no new current-best entity is needed.
pairedGood.state.benchmark.result = pairedGood.reading;
pairedGood.state.decisionReview = { status: 'idle', candidateId: 'candidate-real', gate: pairedGoodGate };
runAutomaticAdoption(pairedGood.state);
assert.equal(pairedGood.state.currentBest.evidenceDecision.benchmark.comparisons[0].candidateOverReference, 0.8);
for (const [index, expected] of [[1, false], [2, true]]) {
  const fixture = pairFixture(index); fixture.state.currentBest = structuredClone(pairedGood.state.currentBest);
  const gate = evaluateAcceptGate(fixture.state, fixture.reading);
  assert.equal(gate.progress.retainable, expected, 'same-reference ratios decide current-best progress');
}
const pairedBaseline = pairFixture(); pairedBaseline.state.benchmark.purpose = 'baseline';
pairedBaseline.state.benchmark.baselineSource = upstreamSource;
pairedBaseline.reading.benchmark[0].comparisonUsable = false;
applyOperatorTestSnapshot(pairedBaseline.state, { taskId: 'task-gate', status: 'completed', result: pairedBaseline.reading });
assert.notEqual(pairedBaseline.state.baseline.status, 'complete');
assert.equal(pairedBaseline.state.baseline.error.code, 'BASELINE_COMPARISON_UNUSABLE');
console.log('[accept-gate] producer-paired witnesses, drift refusal, source binding, raw absolute target and normalized current-best comparisons passed');

// Preserve the existing suite policy: primary ties are allowed when another
// required profile improves and no profile regresses. Do not add a competing
// strict-primary rule to this route.
const suitePair = smallIndex => {
  const fixture = pairFixture(0, '相对 baseline 至少提升 20%', ['primary', 'small']);
  fixture.reading.benchmark.push({ ...structuredClone(fixture.reading.benchmark[0]),
    ...structuredClone(pairedProducerRows[smallIndex]), profile: 'small', value: pairedProducerRows[smallIndex].p50Us });
  fixture.state.missions[0].testScenario = { iterationPolicy: { requireAllProfilesNoRegression: true, requireStrictImprovement: true } };
  return fixture;
};
const suiteBest = suitePair(0);
suiteBest.state.benchmark.result = suiteBest.reading;
suiteBest.state.decisionReview = { status: 'idle', candidateId: 'candidate-real', gate: evaluateAcceptGate(suiteBest.state, suiteBest.reading) };
assert.equal(suiteBest.state.decisionReview.gate.passed, true);
runAutomaticAdoption(suiteBest.state);
const incompleteSuite = pairFixture(2, '相对 baseline 至少提升 20%', ['primary', 'small']);
incompleteSuite.reading.benchmark.push({ ...structuredClone(incompleteSuite.reading.benchmark[0]), profile: 'small' });
incompleteSuite.state.missions[0].testScenario = { iterationPolicy: { requireAllProfilesNoRegression: true, requireStrictImprovement: true } };
incompleteSuite.state.currentBest = structuredClone(suiteBest.state.currentBest);
incompleteSuite.state.currentBest.evidenceDecision.benchmark.comparisons = incompleteSuite.state.currentBest.evidenceDecision.benchmark.comparisons.filter(item => item.profile === 'primary');
const incompleteSuiteGate = evaluateAcceptGate(incompleteSuite.state, incompleteSuite.reading);
assert.equal(incompleteSuiteGate.passed, false, 'missing a required best profile cannot downgrade the suite to a primary-only target');
assert.equal(incompleteSuiteGate.progress.status, 'not_measured');
const suiteNext = suitePair(2); suiteNext.state.currentBest = structuredClone(suiteBest.state.currentBest);
const suitePairGate = evaluateAcceptGate(suiteNext.state, suiteNext.reading);
assert.equal(suitePairGate.passed, true, 'primary .8 tie plus small .8 -> .7 preserves the frozen suite rule');

const diagnosticOnly = pairFixture();
diagnosticOnly.reading.analysisOnly = true;
assert.equal(evaluateAcceptGate(diagnosticOnly.state, diagnosticOnly.reading).passed, false);
const diagnosticBefore = structuredClone(diagnosticOnly.state);
applyOperatorTestSnapshot(diagnosticOnly.state, { taskId: 'task-gate', status: 'completed', result: diagnosticOnly.reading });
assert.deepEqual(diagnosticOnly.state, diagnosticBefore, 'analysis never projects grades, best, rounds or decisions');
const diagnosticPurpose = pairFixture();
const purposeBefore = structuredClone(diagnosticPurpose.state);
applyOperatorTestSnapshot(diagnosticPurpose.state, { taskId: 'task-gate', status: 'completed', payload: { purpose: 'analysis' }, result: diagnosticPurpose.reading });
assert.deepEqual(diagnosticPurpose.state, purposeBefore);
console.log('[accept-gate] independent analysis cannot enter graded evidence');

// All ordered values below come from the same shared CPU producer above. Neither
// an agreement boolean nor a scalar ratio supplies a missing directional window.
const directionOf = fixture => evaluateAcceptGate(fixture.state, fixture.reading).decision.benchmark.comparisons[0];
assert.equal(directionOf(pairFixture()).orderObservations.status, 'observed');
assert.equal(benchmarkDirectionFor(directionOf(pairFixture()), 1).status, 'satisfied');
assert.equal(benchmarkDirectionFor(directionOf(pairFixture(7)), 1).status, 'not_satisfied');
assert.equal(benchmarkDirectionFor(directionOf(pairFixture(7)), 1, { minimizesMetric: false }).status, 'satisfied');
const straddled = pairFixture(3, 'reduce latency');
const straddledGate = evaluateAcceptGate(straddled.state, straddled.reading);
const straddledComparison = straddledGate.decision.benchmark.comparisons[0];
assert.equal(straddledComparison.usable, true);
assert.equal(straddledComparison.orderObservations.status, 'observed');
assert.equal(straddledComparison.candidateOverReference, 1.005, 'last settlement remains an observation');
assert.equal(benchmarkDirectionFor(straddledComparison, 1).status, 'unknown');
assert.equal(straddledGate.passed, false);
assert.equal(straddledGate.progress.status, 'not_measured');
assert.equal(straddledGate.progress.retainable, false);
assert.equal(straddledGate.decision.adoption.status, 'reference');
const thresholdWindow = directionOf(pairFixture(4));
assert.equal(benchmarkDirectionFor(thresholdWindow, .8, { inclusive: true, epsilon: 1e-6 }).status, 'unknown');
assert.equal(evaluateAcceptGate(pairFixture(4).state, pairFixture(4).reading).passed, false);
const overlappingCurrent = directionOf(pairFixture(5));
assert.equal(benchmarkDirectionFor(overlappingCurrent, thresholdWindow).status, 'unknown', 'overlapping best ranges cannot become a gain claim');
const tiedPoint = directionOf(pairFixture());
assert.equal(benchmarkDirectionFor(tiedPoint, tiedPoint).status, 'unknown');
assert.equal(benchmarkDirectionFor(tiedPoint, tiedPoint, { inclusive: true }).status, 'satisfied', 'exact ties preserve suite non-regression');
assert.equal(benchmarkDirectionFor(directionOf(pairFixture(2)), tiedPoint).status, 'satisfied');
const rollingWindow = directionOf(pairFixture(6));
assert.equal(rollingWindow.orderObservations.status, 'observed');
assert.deepEqual(rollingWindow.orderObservations.settlements, [2, 3]);
const rollingBlock = pairedProducerRows[6].measurementEvidence.pairing.blocks.at(-1);
assert.ok(Math.abs(rollingWindow.orderObservations.forwardCandidateOverReference - 1 / rollingBlock.forwardSpeedup) < 1e-12);
assert.ok(Math.abs(rollingWindow.orderObservations.reverseCandidateOverReference - 1 / rollingBlock.reverseSpeedup) < 1e-12);
for (const mutate of [
  row => { delete row.measurementEvidence.pairing.sequence; },
  row => { delete row.measurementEvidence.pairing.blocks; },
  row => { row.measurementEvidence.pairing.blocks.at(-1).settlements = [1, 3]; },
  row => { row.measurementEvidence.pairing.sequence.at(-1).p50Us += 1; },
  row => { row.measurementEvidence.scoredSettlement -= 1; },
  row => { row.referenceMeasurement.measurementEvidence.settlements.at(-1).p50Us += 1; },
  row => { row.measurementEvidence.settlements.at(-1).p50Us += 1; },
  row => { row.measurementEvidence.pairing.blocks.at(-1).forwardSpeedup *= 1.001; },
]) {
  const changed = pairFixture(); mutate(changed.reading.benchmark[0]);
  const comparison = directionOf(changed);
  assert.equal(comparison.usable, true, 'scalar/source compatibility remains separate from directional evidence');
  assert.equal(comparison.candidateOverReference, .8);
  assert.equal(comparison.orderObservations.status, 'unknown');
  assert.equal(benchmarkDirectionFor(comparison, 1).status, 'unknown');
  assert.equal(changed.reading.benchmark[0].value, 16);
}
const historicalBest = pairFixture(2);
historicalBest.state.currentBest = structuredClone(pairedGood.state.currentBest);
for (const comparison of historicalBest.state.currentBest.evidenceDecision.benchmark.comparisons) delete comparison.orderObservations;
const historicalBestGate = evaluateAcceptGate(historicalBest.state, historicalBest.reading);
assert.equal(historicalBestGate.progress.status, 'not_measured');
assert.equal(historicalBestGate.progress.retainable, false, 'old scalar paired best cannot authorize a new best ordering');
console.log('[accept-gate] ordered producer windows, mixed direction, overlap, scalar compatibility and exact suite ties checked');

// Baseline null admission uses the ordinary shared sampler, source/package binding
// and existing projection. These CPU values are not live timing measurements.
const { benchmarkComparisonFor, buildExpectedDiagnosticBinding } = await import('../client-runtime/evidence-decision.mjs');
const nullFixture = (index = 8, entrypoints = { candidate: 'run', reference: 'run', sharedInputs: true }) => {
  const fixture = pairFixture(index);
  fixture.state.benchmark.purpose = 'baseline';
  fixture.state.benchmark.baselineSource = upstreamSource;
  fixture.state.benchmark.baselineKind = 'pytorch_reference';
  fixture.state.benchmark.candidate.digest = fixture.state.benchmark.semanticBinding.oracleDigest;
  fixture.reading.measurementBinding.binding.candidateDigest = fixture.state.benchmark.candidate.digest;
  fixture.reading.measurementBinding.candidateSourceDigest = fixture.reading.measurementBinding.oracleDigest;
  fixture.state.candidateEvaluations[0].sourceObservation.files[0].sourceDigest = fixture.reading.semanticBinding.oracleDigest;
  if (entrypoints !== null) fixture.reading.measurementBinding.benchmarkEntrypoints = structuredClone(entrypoints);
  return fixture;
};
const nullComparison = fixture => directionOf(fixture);
// A generate-only candidate is already applied when its independent baseline
// runs. The baseline must bind its own frozen bytes, never that candidate's
// patch/source run. These are CPU producer witnesses, not new device evidence.
const appliedBaselineFixture = () => {
  const fixture = nullFixture(6), { state, reading } = fixture;
  const oracleDigest = state.benchmark.semanticBinding.oracleDigest;
  state.benchmark.candidate = { id: 'baseline-pytorch-reference', digest: oracleDigest };
  reading.measurementBinding.binding.candidateDigest = oracleDigest;
  reading.measurementBinding.binding.sourceRunId = null;
  state.patchApplied = true;
  state.candidateEvaluations[0].sourceRunId = 'source-run-gate';
  return fixture;
};
const appliedBaseline = appliedBaselineFixture();
const appliedBaselineBefore = structuredClone(appliedBaseline);
const baselineBinding = buildExpectedDiagnosticBinding(appliedBaseline.state);
assert.equal(baselineBinding.candidateId, 'baseline-pytorch-reference');
assert.equal(baselineBinding.candidateDigest, appliedBaseline.state.benchmark.semanticBinding.oracleDigest);
assert.equal(baselineBinding.sourceRunId, null);
assert.equal(baselineBinding.conflict, false);
assert.equal(nullComparison(appliedBaseline).usable, true);
assert.equal(buildBaselineEvidence(appliedBaseline.state, appliedBaseline.reading).comparisonUsable, true);
assert.deepEqual(appliedBaseline, appliedBaselineBefore, 'role-aware reads never change candidate, source or raw evidence');
const appliedBaselineClock = { startedAt: '2026-10-19T00:00:00.000Z', deadlineAt: '2026-10-19T00:15:00.000Z', status: 'active' };
appliedBaseline.state.iterationStats = { round: 0, performanceRounds: 0, roundBudget: structuredClone(appliedBaselineClock) };
const appliedBaselineCandidate = structuredClone(appliedBaseline.state.candidateEvaluations);
const appliedBaselineBest = structuredClone(appliedBaseline.state.currentBest);
applyOperatorTestSnapshot(appliedBaseline.state, { taskId: 'task-gate', status: 'completed',
  remoteTaskId: appliedBaseline.state.benchmark.remoteTaskId, result: appliedBaseline.reading });
assert.equal(appliedBaseline.state.baseline.status, 'complete');
assert.equal(appliedBaseline.state.appliedCandidateId, 'candidate-real');
assert.deepEqual(appliedBaseline.state.candidateEvaluations, appliedBaselineCandidate);
assert.deepEqual(appliedBaseline.state.currentBest, appliedBaselineBest);
assert.deepEqual(appliedBaseline.state.iterationStats.roundBudget, appliedBaselineClock);
for (const [mutate, reason] of [
  [f => { f.reading.measurementBinding.binding.taskId = f.state.benchmark.testTaskId; }, 'paired_candidate_binding_unavailable'],
  [f => { f.reading.measurementBinding.binding.runId = 'foreign-run'; }, 'paired_candidate_binding_unavailable'],
  [f => { f.reading.measurementBinding.binding.candidateDigest = 'sha256:test'; }, 'paired_candidate_binding_unavailable'],
  [f => { f.reading.measurementBinding.binding.sourceRunId = 'source-run-gate'; }, 'paired_candidate_binding_unavailable'],
  [f => { f.reading.measurementBinding.candidateSourceDigest = 'd'.repeat(64); }, 'paired_candidate_binding_unavailable'],
  [f => { f.reading.measurementBinding.binding.semanticDigest = 'sha256:' + 'd'.repeat(64); }, 'paired_candidate_binding_unavailable'],
  [f => { f.reading.semanticBinding.oracleDigest = 'sha256:' + 'd'.repeat(64); }, 'paired_reference_binding_unavailable'],
  [f => { f.reading.executionPackage.environmentDigest = 'sha256:' + 'd'.repeat(64); }, 'paired_environment_binding_unavailable'],
  [f => { delete f.state.benchmark.candidate.digest; }, 'paired_candidate_binding_unavailable'],
  [f => { delete f.state.benchmark.candidate; }, 'paired_candidate_binding_unavailable'],
]) {
  const fixture = appliedBaselineFixture(); mutate(fixture);
  assert.equal(nullComparison(fixture).reason, reason, 'independent role never backfills a missing or foreign baseline identity');
  assert.equal(buildBaselineEvidence(fixture.state, fixture.reading).comparisonUsable, false);
}
for (const purpose of ['candidate', undefined]) {
  const fixture = pairFixture();
  fixture.state.benchmark.purpose = purpose;
  fixture.state.appliedCandidateId = 'foreign-applied-candidate';
  assert.deepEqual(buildExpectedDiagnosticBinding(fixture.state).conflictReasons, ['candidate_id_mismatch']);
  assert.equal(directionOf(fixture).reason, 'paired_candidate_binding_unavailable', 'ordinary candidate conflict checks remain strict');
}
console.log('[accept-gate] independent baseline after applied candidate, exact reference bindings, public collection and unchanged candidate/clock checks passed');
for (const index of [8, 9, 14, 15]) {
  const fixture = nullFixture(index), row = fixture.reading.benchmark[0];
  const original = structuredClone(row), comparison = nullComparison(fixture);
  assert.equal(row.comparisonUsable, true, 'local RC/CR agreement alone can admit biased A/A');
  assert.equal(comparison.usable, false);
  assert.equal(comparison.reason, 'paired_baseline_null_inconsistent');
  assert.equal(comparison.candidateOverReference, null);
  assert.equal(comparison.orderObservations.status, 'observed');
  assert.deepEqual(row, original, 'null rejection preserves all original observations');
  const evidence = buildBaselineEvidence(fixture.state, fixture.reading);
  assert.equal(evidence.comparisonUsable, false);
  fixture.state.baseline = { ...fixture.state.baseline, status: 'missing', evidence: null };
  fixture.state.iterationStats = { round: 0, performanceRounds: 0,
    roundBudget: { startedAt: '2026-10-19T00:00:00.000Z', deadlineAt: '2026-10-19T00:15:00.000Z', status: 'active' } };
  fixture.state.missionBudgetStartedAt = '2026-10-19T00:00:00.000Z';
  fixture.state.missionBudgetMs = 900000;
  const clock = structuredClone(fixture.state.iterationStats), missionClock = fixture.state.missionBudgetStartedAt;
  const best = structuredClone(fixture.state.currentBest), candidates = fixture.state.candidateEvaluations.length;
  applyOperatorTestSnapshot(fixture.state, { taskId: 'task-gate', status: 'completed', result: fixture.reading });
  assert.equal(fixture.state.baseline.status, 'failed');
  assert.equal(fixture.state.baseline.evidence, null);
  assert.equal(fixture.state.baseline.error.code, 'BASELINE_COMPARISON_UNUSABLE');
  assert.equal(fixture.state.benchmark.status, 'idle');
  assert.equal(fixture.state.agent.currentAction.id, 'action.validation-matrix');
  assert.deepEqual(fixture.state.iterationStats, clock);
  assert.equal(fixture.state.missionBudgetStartedAt, missionClock);
  assert.deepEqual(fixture.state.currentBest, best);
  assert.equal(fixture.state.candidateEvaluations.length, candidates);
}
for (const index of [6, 10]) assert.equal(nullComparison(nullFixture(index)).usable, true);
// The original comparison has no epsilon. The adjacent binary value is inside
// 2%; decimal 1.02 is just outside under that exact IEEE calculation.
assert.ok(Math.abs(pairedProducerRows[10].p50Us / 100 - 1) <= .02);
assert.ok(Math.abs(pairedProducerRows[11].p50Us / 100 - 1) > .02);
assert.equal(nullComparison(nullFixture(11)).reason, 'paired_baseline_null_inconsistent');
for (const index of [12, 13]) {
  const fixture = nullFixture(index); fixture.state.benchmark.matrix.settleTolerance = .015625;
  assert.equal(nullComparison(fixture).usable, true, 'exact binary boundary remains inclusive in both directions');
}
for (const entrypoints of [null, {}, { candidate: 'run', reference: 'run' },
  { candidate: 'run', reference: 'run', sharedInputs: false },
  { candidate: 'run', reference: 'run', sharedInputs: 'true' },
  { candidate: 'reference', reference: 'run', sharedInputs: true },
  { candidate: 'run', reference: 'foreign', sharedInputs: true },
  { candidate: 'run', reference: 'run', sharedInputs: true, trusted: true }]) {
  const fixture = nullFixture(8, entrypoints);
  fixture.reading.sameImplementation = true; fixture.reading.nullControl = { trusted: true, consistent: true };
  const comparison = nullComparison(fixture);
  assert.equal(comparison.usable, false);
  assert.equal(comparison.reason, 'paired_baseline_entrypoints_unavailable', 'body flags cannot supply missing trusted entrance facts');
  assert.notEqual(comparison.reason, 'paired_baseline_null_inconsistent');
}
for (const reference of ['reference', 'benchmark_reference']) {
  const fixture = nullFixture(8, { candidate: 'run', reference, sharedInputs: true });
  assert.equal(nullComparison(fixture).usable, true, 'different actual timing entrypoints keep ordinary pair policy');
}
for (const mutate of [
  f => { f.reading.benchmark[0].measurementEvidence.pairing.tolerance = .2; },
  f => { f.reading.benchmark[0].measurementEvidence.tolerance = .2; },
  f => { f.reading.benchmark[0].referenceMeasurement.measurementEvidence.tolerance = .2; },
  f => { const r=f.reading.benchmark[0]; r.measurementEvidence.pairing.tolerance=.2;
    r.measurementEvidence.tolerance=.2; r.referenceMeasurement.measurementEvidence.tolerance=.2; },
  f => { f.state.benchmark.matrix.settleTolerance = .01; },
]) {
  const fixture = nullFixture(); mutate(fixture);
  assert.equal(nullComparison(fixture).reason, 'paired_baseline_tolerance_conflict');
}
for (const tolerance of [undefined, null, '0.2', 0, -1, 1, Infinity, NaN]) {
  const fixture = nullFixture(); fixture.state.benchmark.matrix.settleTolerance = tolerance;
  assert.equal(nullComparison(fixture).reason, 'paired_baseline_null_inconsistent', 'invalid expected tolerance retains original .02 default');
}
for (const mutate of [
  f => { delete f.reading.benchmark[0].measurementEvidence.pairing.sequence; },
  f => { delete f.reading.benchmark[0].measurementEvidence.pairing.blocks; },
  f => { f.reading.benchmark[0].measurementEvidence.scoredSettlement = 1; },
]) {
  const fixture = nullFixture(); mutate(fixture);
  assert.equal(nullComparison(fixture).reason, 'paired_baseline_null_witness_unavailable');
}
for (const [mutate, reason] of [
  [f => { f.reading.measurementBinding.candidateSourceDigest = 'd'.repeat(64); }, 'paired_candidate_binding_unavailable'],
  [f => { f.reading.measurementBinding.oracleDigest = 'd'.repeat(64); }, 'paired_reference_binding_unavailable'],
  [f => { f.reading.executionPackage.environmentDigest = 'sha256:'+'d'.repeat(64); }, 'paired_environment_binding_unavailable'],
  [f => { f.reading.executionPackage.packageDigest = 'sha256:'+'d'.repeat(64); }, 'paired_environment_binding_unavailable'],
  [f => { f.reading.executionPackage.acceptanceDigest = 'sha256:'+'d'.repeat(64); }, 'paired_environment_binding_unavailable'],
]) {
  const fixture = nullFixture(); mutate(fixture);
  assert.equal(nullComparison(fixture).reason, reason, 'source/package/dependency identity is checked before null claims');
}
const optimized = pairFixture(0);
optimized.reading.sameImplementation = true;
assert.equal(directionOf(optimized).usable, true, 'ordinary different-source optimization is unaffected');
const differentBaseline = pairFixture(0); differentBaseline.state.benchmark.purpose = 'baseline';
assert.equal(directionOf(differentBaseline).usable, true, 'same source is required before the null rule applies');
const legacyNull = nullFixture(); delete legacyNull.reading.benchmark[0].measurementEvidence.pairing;
assert.equal(nullComparison(legacyNull).method, 'legacy');
assert.equal(nullComparison(legacyNull).usable, true, 'legacy absence retains the original route');

// Exact selected facts from the read-only R6 raw file; no new entrypoint receipt
// is added to this historical record. Provenance: eb90553b31b315549430ef51a3e057b0295d275f59f94fa607cb2fcc6d4e945c
// output/iteration-throughput-20261018-repair-6/run-downloaded/shared-evidence/runtime/local-c500-tasks/local_c500_A8B0627B1E56CF53DB3BFD076290DAC5/measurement-phase/result.json
const historicalNullRow = {"environment":"C500","metric":"latency p50","profile":"small","value":59.647999703884125,"unit":"us","samples":200,"warmup":50,"measurementEvidence":{"schemaVersion":"operator-studio.measurement-evidence/v1","method":"consecutive-settlement-p50","tolerance":0.02,"maxSettlements":8,"settlements":[{"p50Us":60.15999987721443,"p95Us":63.231997191905975,"minUs":34.04799848794937,"maxUs":101.1200025677681,"samples":200,"warmup":50,"timing":{"kind":"maca-torch-event","samplesUnit":"count","warmupUnit":"count"}},{"p50Us":59.647999703884125,"p95Us":62.463998794555664,"minUs":35.32800078392029,"maxUs":86.27200126647949,"samples":200,"warmup":50,"timing":{"kind":"maca-torch-event","samplesUnit":"count","warmupUnit":"count"}}],"scoredSettlement":2,"withinRunAgreement":true,"crossRunComparability":"unknown","pairing":{"method":"interleaved-abba","windowing":"rolling-consecutive-pairs","tolerance":0.02,"maxSettlementsPerSide":8,"sequence":[{"ordinal":1,"side":"reference","settlement":1,"p50Us":54.27199974656105},{"ordinal":2,"side":"candidate","settlement":1,"p50Us":60.15999987721443},{"ordinal":3,"side":"candidate","settlement":2,"p50Us":59.647999703884125},{"ordinal":4,"side":"reference","settlement":2,"p50Us":54.27199974656105}],"blocks":[{"settlements":[1,2],"referenceRelativeDrift":0.0,"candidateRelativeDrift":0.008583693935623575,"forwardSpeedup":0.9021276572029473,"reverseSpeedup":0.9098712449032385,"speedupRelativeDrift":0.008583693935623478,"comparisonUsable":true}],"withinPairAgreement":true,"failureReason":null}},"referenceMeasurement":{"p50Us":54.27199974656105,"p95Us":62.463998794555664,"minUs":34.304000437259674,"maxUs":147.71200716495514,"samples":200,"warmup":50,"timing":{"kind":"maca-torch-event","samplesUnit":"count","warmupUnit":"count"},"measurementEvidence":{"schemaVersion":"operator-studio.measurement-evidence/v1","method":"consecutive-settlement-p50","tolerance":0.02,"maxSettlements":8,"settlements":[{"p50Us":54.27199974656105,"p95Us":62.463998794555664,"minUs":33.79200026392937,"maxUs":120.31999975442886,"samples":200,"warmup":50,"timing":{"kind":"maca-torch-event","samplesUnit":"count","warmupUnit":"count"}},{"p50Us":54.27199974656105,"p95Us":62.463998794555664,"minUs":34.304000437259674,"maxUs":147.71200716495514,"samples":200,"warmup":50,"timing":{"kind":"maca-torch-event","samplesUnit":"count","warmupUnit":"count"}}],"scoredSettlement":2,"withinRunAgreement":true,"crossRunComparability":"unknown"},"settled":true,"settlements":2},"comparisonUsable":true,"settled":true,"settlements":2,"referenceValue":54.27199974656105,"speedup":0.9098712449032385};
const historicalNullBinding = {"candidateSourceDigest":"sha256:5bf1c4fd708d4c5fe850ceb6ef7d6d037996198171266e5b173e15c5de9f346f","oracleDigest":"sha256:5bf1c4fd708d4c5fe850ceb6ef7d6d037996198171266e5b173e15c5de9f346f","binding":{"candidateDigest":"sha256:5bf1c4fd708d4c5fe850ceb6ef7d6d037996198171266e5b173e15c5de9f346f","runId":"run_C088E348508CA32CC8F964E7","taskId":"local_c500_A8B0627B1E56CF53DB3BFD076290DAC5","sourceRunId":null,"semanticDigest":"sha256:522c38c370b2b8d6c2fad44f4f1ce5830a2de2add6bb6d51e7db6d6ce167cf5b"}};
const historicalNullSemantic = {"semanticSnapshotId":"SEM_MVEJR15S","semanticDigest":"sha256:522c38c370b2b8d6c2fad44f4f1ce5830a2de2add6bb6d51e7db6d6ce167cf5b","testSpecDigest":"sha256:7916900ce9ec05138589f677e3e2c88bc7c90caabd29808ec8e780a3b0f18062","oracleDigest":"sha256:5bf1c4fd708d4c5fe850ceb6ef7d6d037996198171266e5b173e15c5de9f346f","baselineDigest":"sha256:5bf1c4fd708d4c5fe850ceb6ef7d6d037996198171266e5b173e15c5de9f346f"};
const historicalNullPackage = {"packageDigest":"sha256:d7697e9f41295b0053982b0ff6fa7d21789f86aa4bad8596e8fe47adf85d3258","admissionId":"sha256:813e95ddcd739ea166ddbf31c87e75521c8a0af710b4ad9bde7e739dad6570a6","preparedArtifactDigest":"sha256:215ff0b24507b347767fe2d78e8ce81e03dc30013760296e1f1ca76bb82209a9","environmentDigest":"sha256:2f6c74ca60089c8d24542aeddcf5d8b6131baf26865061cf15a581695da3f2ab","acceptanceDigest":"sha256:bc8ef202fbb41c44c4d8256f5172eac42f8d926836d7a7813d7a3e7dfde00144","workspaceId":"MIS_MVEJR15B","target":{"device":"gpu","platform":"metax-maca"},"build":{},"adapter":{"id":"python-metax-c500","languages":["python"],"version":"1"}};
const historicalNullBefore = structuredClone({ row: historicalNullRow, binding: historicalNullBinding });
const historicalNull = benchmarkComparisonFor(historicalNullRow, {
  purpose: 'baseline', expectedMatrix: { settleTolerance: .02 }, requirePairing: true,
  semanticBinding: historicalNullSemantic, actualSemanticBinding: historicalNullSemantic,
  semanticSnapshot: { status: 'frozen', digest: historicalNullSemantic.semanticDigest,
    snapshotId: historicalNullSemantic.semanticSnapshotId,
    correctnessContract: { oracleDigest: historicalNullSemantic.oracleDigest },
    benchmarkContract: { baselineDigest: historicalNullSemantic.baselineDigest } },
  measurementBinding: historicalNullBinding, expectedBinding: historicalNullBinding.binding,
  candidateSourceDigest: historicalNullBinding.candidateSourceDigest, runId: historicalNullBinding.binding.runId,
  executionPackage: historicalNullPackage, actualExecutionPackage: historicalNullPackage,
  testSpecDigest: historicalNullSemantic.testSpecDigest, frozenTestSpecDigest: historicalNullSemantic.testSpecDigest,
});
assert.equal(historicalNull.usable, false);
assert.equal(historicalNull.reason, 'paired_baseline_entrypoints_unavailable');
assert.equal(historicalNull.orderObservations.status, 'observed');
assert.equal(historicalNullRow.speedup, .9098712449032385);
assert.ok(historicalNullRow.measurementEvidence.pairing.blocks[0].speedupRelativeDrift < .02);
assert.deepEqual({ row: historicalNullRow, binding: historicalNullBinding }, historicalNullBefore);
assert.equal(Object.hasOwn(historicalNullBinding, 'benchmarkEntrypoints'), false);
console.log('[accept-gate] baseline A/A source/entrance/tolerance/window binding, both null directions, unchanged clocks, raw R6 unknown and legacy/candidate compatibility passed');

// Native mean is a new frozen measurement identity. Exercise the actual shared
// producer with CPU sampler ports; synthetic secondary medians differ.
const nativeMeasurement = { schemaVersion: 'operator-studio.benchmark-measurement/v1',
  timeScope: 'kernel-duration-sum-per-invocation', statistic: 'arithmetic-mean', unit: 'us', backend: 'mcpti' };
const nativeProducer = spawnPairedPython(process.env.OPERATOR_GPU_PYTHON || process.env.PYTHON || 'python', ['-I', '-B', '-c', `
import importlib.util,json,sys
spec=importlib.util.spec_from_file_location('native_mean_js_fixture',sys.argv[1]);base=importlib.util.module_from_spec(spec);spec.loader.exec_module(base)
candidate=object();reference=object()
def sample(module,torch,inputs,warmup,repeats,**opts):
 value=16. if module is candidate else 20.
 return {'valueUs':value,'p50Us':value/2,'p95Us':value,'minUs':value/2,'maxUs':value*2,'samples':repeats,'warmup':warmup,
  'measurement':base.KERNEL_MEAN_MEASUREMENT,'timing':{'kind':'maca-mcpti-kernel-mean-v1','statistic':'arithmetic-mean','timeScope':'kernel-duration-sum-per-invocation'}}
base._benchmark_one=sample
row=base._benchmark_inputs(candidate,None,[{'name':'primary','inputs':None}],50,200,reference,max_settlements=8,measurement=base.KERNEL_MEAN_MEASUREMENT)[0]
values={candidate:iter([103.,103.,101.,101.]),reference:iter([100.]*4)}
def null_sample(module,torch,inputs,warmup,repeats,**opts):
 stats=sample(module,torch,inputs,warmup,repeats,**opts);stats['valueUs']=next(values[module]);return stats
base._benchmark_one=null_sample
null_row=base._benchmark_inputs(candidate,None,[{'name':'primary','inputs':None}],50,200,reference,max_settlements=8,measurement=base.KERNEL_MEAN_MEASUREMENT,require_null_comparison=True)[0]
print(json.dumps({'candidate':row,'null':null_row}))
`, pairedFilePath(new URL('../tools/local-c500-runner.py', import.meta.url))], { encoding: 'utf8', windowsHide: true, timeout: 5000 });
assert.equal(nativeProducer.status, 0, nativeProducer.stderr || nativeProducer.error?.message);
const nativeProducedRows = JSON.parse(nativeProducer.stdout), nativeProducedRow = nativeProducedRows.candidate;
const nativeGateFixture = () => {
  const fixture = pairFixture(), { state, reading } = fixture, mission = state.missions[0];
  mission.metric = 'kernel_sum_mean_us';
  const testSpec = structuredClone(state.testMatrix.testSpec);
  Object.assign(testSpec.benchmark, { warmup: 50, repeats: 200, measurement: structuredClone(nativeMeasurement) });
  state.testMatrix.testSpec = testSpec; state.benchmark.matrix = structuredClone(state.testMatrix);
  mission.testMatrix = state.testMatrix;
  mission.semanticSnapshot = freezePairSnapshot(pairSnapshot({ mission }));
  const semantic = pairBinding(mission.semanticSnapshot, { testSpec,
    oracleDigest: mission.semanticSnapshot.correctnessContract.oracleDigest,
    baselineDigest: mission.semanticSnapshot.benchmarkContract.baselineDigest });
  state.benchmark.semanticBinding = semantic; reading.semanticBinding = structuredClone(semantic);
  reading.measurementBinding.binding.semanticDigest = semantic.semanticDigest;
  reading.measurementBinding.oracleDigest = semantic.oracleDigest.replace('sha256:', '');
  const row = reading.benchmark[0];
  Object.assign(row, structuredClone(nativeProducedRow), { metric: mission.metric, value: nativeProducedRow.valueUs });
  Object.assign(state.baseline.evidence, { metric: mission.metric, measurement: structuredClone(nativeMeasurement),
    environmentDigest: state.benchmark.executionPackage.environmentDigest, testSpecDigest: pairSpecDigest(testSpec),
    measurements: [structuredClone(row)] });
  return fixture;
};
const nativeGood = nativeGateFixture(), nativeBefore = structuredClone(nativeGood);
const nativeGate = evaluateAcceptGate(nativeGood.state, nativeGood.reading);
assert.equal(nativeGate.passed, true);
assert.equal(nativeGate.decision.benchmark.comparisons[0].candidateOverReference, 0.8);
assert.equal(nativeGate.decision.benchmark.comparisons[0].referenceValue, 20, 'secondary P50 10us cannot replace mean 20us');
assert.equal(nativeGate.decision.benchmark.comparisons[0].orderObservations.status, 'observed');
assert.deepEqual(nativeGood, nativeBefore, 'mean evidence reads do not modify frozen or measured values');
const nativeBaseline = buildBaselineEvidence(nativeGood.state, nativeGood.reading);
assert.deepEqual(nativeBaseline.measurement, nativeMeasurement);
assert.equal(nativeBaseline.environmentDigest, nativeGood.reading.executionPackage.environmentDigest);
const nativeNull = nativeGateFixture(), nativeNullDigest = nativeNull.state.benchmark.semanticBinding.oracleDigest;
nativeNull.state.benchmark.purpose = 'baseline';
nativeNull.state.benchmark.candidate.digest = nativeNullDigest;
Object.assign(nativeNull.reading.measurementBinding, { candidateSourceDigest: nativeNullDigest,
  benchmarkEntrypoints: { candidate: 'run', reference: 'run', sharedInputs: true } });
nativeNull.reading.measurementBinding.binding.candidateDigest = nativeNullDigest;
Object.assign(nativeNull.reading.benchmark[0], structuredClone(nativeProducedRows.null), { value: nativeProducedRows.null.valueUs });
const nativeNullComparison = evaluateAcceptGate(nativeNull.state, nativeNull.reading).decision.benchmark.comparisons[0];
assert.equal(nativeProducedRows.null.settlements, 4);
assert.equal(nativeNullComparison.usable, true, 'native null stopping retains rejected earlier self-stable biased windows');
assert.deepEqual(nativeNullComparison.orderObservations.settlements, [3, 4]);
const qualifiedNative = structuredClone(nativeNull);
qualifiedNative.state.baseline.oracleRunPy = qualifiedNative.state.missions[0].baseline.oracleRunPy;
Object.assign(qualifiedNative.state.benchmark, { status: 'complete', testTaskId: 'original-baseline-task',
  resourceRelease: { confirmed: true, evidenceRef: 'original-release' } });
const qualifiedEvidence = buildBaselineEvidence(qualifiedNative.state, qualifiedNative.reading);
assert.equal(qualifiedEvidence.comparisonUsable, true);
assert.deepEqual(qualifiedEvidence.qualification, { missionId: qualifiedNative.state.activeMissionId,
  oracleDigest: contentDigest(qualifiedNative.state.baseline.oracleRunPy), complete: true,
  resourceRelease: { confirmed: true, evidenceRef: 'original-release' } });
for (const mutate of [
  x => { x.state.benchmark.purpose = 'candidate'; },
  x => { x.state.benchmark.status = 'running'; },
  x => { x.reading.benchmark[0].correctness = completeCorrectness(24, { executed: 1 }); },
  x => { x.state.benchmark.matrix.testSpec.benchmark.requiredProfiles.push('missing'); },
]) {
  const x = structuredClone(qualifiedNative); mutate(x);
  assert.equal(buildBaselineEvidence(x.state, x.reading).qualification.complete, false);
}
assert.equal(buildBaselineEvidence(nativeGood.state, nativeGood.reading).qualification.complete, false,
  'a complete candidate reading does not establish independent baseline qualification');
for (const mutate of [
  x => { x.reading.benchmark[0].metric = 'latency p50'; },
  x => { x.reading.benchmark[0].referenceMeasurement.measurementEvidence.schemaVersion = 'operator-studio.measurement-evidence/v1'; },
  x => { delete x.reading.benchmark[0].referenceMeasurement.valueUs; },
  x => { x.reading.benchmark[0].measurementEvidence.measurement.statistic = 'median'; },
  x => { x.reading.benchmark[0].measurementEvidence.settlements[0].timing.kind = 'maca-torch-event'; },
  x => { x.reading.benchmark[0].measurementEvidence.settlements[0].samples = 199; },
  x => { x.reading.benchmark[0].measurementEvidence.pairing.sequence[0].valueUs = 0.01; },
  x => { x.state.benchmark.matrix.testSpec.benchmark.measurement.unit = 'ns'; },
]) {
  const fixture = nativeGateFixture(); mutate(fixture);
  const gate = evaluateAcceptGate(fixture.state, fixture.reading);
  assert.equal(gate.passed, false); assert.equal(gate.decision.benchmark.comparisons[0].usable, false);
}
for (const mutate of [
  x => { x.state.baseline.evidence.metric = 'latency p50'; },
  x => { delete x.state.baseline.evidence.environmentDigest; },
  x => { x.state.baseline.evidence.environmentDigest = 'sha256:' + 'd'.repeat(64); },
  x => { delete x.state.baseline.evidence.measurement; },
  x => { x.state.baseline.evidence.testSpecDigest = 'sha256:' + 'd'.repeat(64); },
  x => { x.state.baseline.evidence.measurements[0].metric = 'latency p50'; },
  x => { x.state.baseline.evidence.measurements[0].measurementEvidence.schemaVersion = 'operator-studio.measurement-evidence/v1'; },
]) {
  const fixture = nativeGateFixture(); mutate(fixture);
  const gate = evaluateAcceptGate(fixture.state, fixture.reading);
  assert.equal(gate.passed, false);
  assert.equal(gate.rules.find(rule => rule.id === 'baseline.current_reference').passed, false);
}
console.log('[accept-gate] native mean v2, secondary median separation, mixed-contract refusal and exact baseline environment/spec binding passed');
