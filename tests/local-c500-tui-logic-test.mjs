import assert from 'node:assert/strict';
import { deriveTuiViewModel, deriveWorkflowTopology, renderDashboardSnapshot, renderWorkflowTopologySnapshot, resolveDashboardCommand } from '../tools/local-c500-tester/tui-state.mjs';
import { evaluateAcceptGate } from '../client-runtime/accept-gate.mjs';
import { completeCorrectness } from '../client-runtime/correctness-coverage.mjs';
import { createAutopilotStrictSourceService } from '../client-runtime/application/autopilot-strict-source-service.mjs';
import { ensureRoundBudgetStarted, ROUND_BUDGET_MS } from '../client-runtime/round-budget-contract.mjs';

const mission = (overrides = {}) => ({ id: 'MIS_TUI', title: 'MLA C550', goal: 'improve baseline by 20%', status: 'running', ...overrides });
const task = (purpose, status = 'completed', value = null) => ({
  taskId: `${purpose}-${status}-${value ?? 'none'}`,
  status,
  payload: { purpose },
  result: value == null ? null : {
    benchmark: [{ value, unit: 'us' }],
    environment: { source: 'simulation', liveHardware: false },
  },
});

const idle = deriveTuiViewModel({ state: {}, mission: null, tasks: [] });
assert.equal(idle.hasMission, false);
assert.equal(idle.actions.publish, true);
assert.equal(idle.actions.pause, false);
assert.equal(idle.actions.feedback, false);
assert.equal(idle.actions.export, false);
assert.equal(resolveDashboardCommand({ input: ' ', viewModel: idle }), null);
assert.equal(resolveDashboardCommand({ input: 'q', viewModel: idle }), 'quit');

const pendingSnapshot = {
  mission: mission({ executionMode: 'generate-only' }), tasks: [],
  state: { stage: 'validation', missionPaused: true, baseline: { status: 'missing', materializer: { status: 'completed' } },
    agent: { status: 'awaiting_action' }, iterationStats: { round: 0, loopStatus: 'paused_budget', loopStatusReason: 'round_budget',
      pendingValidation: { status: 'awaiting_backend', missionId: 'MIS_TUI', candidateId: 'candidate-frozen', patchDigest: 'sha256:abc', manifestDigest: 'sha256:def' } } },
};
const waitingView = deriveTuiViewModel(pendingSnapshot);
const expiredAttempt = structuredClone(pendingSnapshot);
expiredAttempt.state.activeMissionId = 'MIS_TUI';
expiredAttempt.state.agent = { runId: 'finished-generation', status: 'completed', resourceRelease: { confirmed: true } };
ensureRoundBudgetStarted(expiredAttempt.state, { nowMs: Date.now() - ROUND_BUDGET_MS - 1 });
assert.equal(resolveDashboardCommand({ input: 'a', viewModel: deriveTuiViewModel(expiredAttempt) }), 'newAttempt');
expiredAttempt.state.workflowRecovery = { resourceRelease: { confirmed: false, status: 'quarantined', resources: [] } };
assert.equal(deriveTuiViewModel(expiredAttempt).actions.newAttempt, false);
assert.equal(deriveTuiViewModel(pendingSnapshot).actions.newAttempt, false, 'missing canonical clock must not offer a fresh attempt');
const seededDraft = deriveTuiViewModel({ mission: mission({ executionMode: 'generate-only', attemptOrigin: { missionId: 'MIS_OLD' } }),
  state: { missionPaused: true, agent: { status: 'idle' }, iterationStats: {} }, tasks: [] });
assert.match(seededDraft.banner, /MIS_OLD.*按 Space 开始生成/);
assert.ok(seededDraft.hotkeys.includes('[Space] 开始生成'));
assert.equal(waitingView.statusLabel, 'awaiting_backend');
assert.equal(waitingView.actions.resume, false);
assert.equal(waitingView.actions.export, true);
assert.equal(waitingView.actions.submitTest, false, 'an expired generation round cannot silently renew its clock');
assert.match(waitingView.banner, /未测试.*原预算已阻塞/);
const waitingTopology = deriveWorkflowTopology(pendingSnapshot);
assert.equal(waitingTopology.currentNode.title, 'WAITING FOR TEST BACKEND');
assert.equal(waitingTopology.currentNode.progress, null);
assert.equal(waitingTopology.candidates.length, 1);
assert.equal(waitingTopology.candidates[0].id, 'candidate-frozen');
assert.equal(waitingTopology.candidates[0].gate, 'untested');
assert.equal(waitingTopology.candidates[0].value, '--');
assert.equal(waitingTopology.iterationNodes.test.status, 'pending');
assert.equal(waitingTopology.iterationNodes.gate.status, 'pending');
const submitSnapshot = structuredClone(pendingSnapshot);
submitSnapshot.state.iterationStats.loopStatus = 'blocked';
submitSnapshot.state.iterationStats.loopStatusReason = 'awaiting_backend';
const submitView = deriveTuiViewModel(submitSnapshot);
assert.equal(submitView.actions.submitTest, true);
assert.equal(resolveDashboardCommand({ input: 't', viewModel: submitView }), 'submitTest');
assert.equal(resolveDashboardCommand({ input: 't', viewModel: submitView, busy: true }), null);
for (const status of ['baseline_running', 'candidate_running', 'results_ready', 'failed', 'cancelled', 'blocked']) {
  const snapshot = structuredClone(submitSnapshot);
  snapshot.state.iterationStats.pendingTest = { manifestDigest: 'sha256:def', status };
  const view = deriveTuiViewModel(snapshot);
  assert.equal(view.statusLabel, status);
  assert.equal(view.actions.submitTest, false);
  assert.equal(view.actions.export, true);
  assert.equal(resolveDashboardCommand({ input: 'm', viewModel: view }), 'missions', 'testing never blocks navigation');
  assert.doesNotMatch(view.banner, /未测试/);
  assert.notEqual(deriveWorkflowTopology(snapshot).currentNode.title, 'WAITING FOR TEST BACKEND');
}
const resultSnapshot = structuredClone(submitSnapshot);
resultSnapshot.state.iterationStats.pendingTest = { manifestDigest: 'sha256:def', status: 'results_ready', candidate: { taskId: 'test-1' } };
assert.equal(resolveDashboardCommand({ input: 'f', viewModel: deriveTuiViewModel(resultSnapshot) }), 'settleTest');
assert.equal(deriveTuiViewModel(resultSnapshot).actions.continueGeneration, false);
resultSnapshot.state.iterationStats.pendingTest.status = 'settled';
resultSnapshot.state.iterationStats.pendingFeedback = { manifestDigest: 'sha256:def', status: 'ready' };
assert.equal(deriveTuiViewModel(resultSnapshot).actions.settleTest, false);
assert.equal(resolveDashboardCommand({ input: 'r', viewModel: deriveTuiViewModel(resultSnapshot) }), 'continueGeneration');
assert.match(deriveTuiViewModel(resultSnapshot).banner, /评价已记录/);
resultSnapshot.state.iterationStats.pendingFeedback.status = 'blocked';
assert.equal(deriveTuiViewModel(resultSnapshot).actions.continueGeneration, false);
const generationFailure = deriveTuiViewModel({ mission: mission({ executionMode: 'generate-only' }), tasks: [], state: {
  missionPaused: true, agent: { runId: 'failed-run', status: 'failed' },
  iterationStats: { loopStatus: 'needs_human', loopStatusReason: 'candidate_generation_failed:CLAUDE_CANDIDATE_DIFF_EMPTY' },
} });
assert.equal(generationFailure.actions.resume, false, 'failed generation cannot offer a restart the API refuses');
assert.equal(generationFailure.actions.publish, true, 'an independent new Mission remains available');
assert.equal(deriveTuiViewModel({ mission: mission({ executionMode: 'generate-only' }), tasks: [], state: {
  missionPaused: true, agent: { runId: null, status: 'idle' }, iterationStats: {},
} }).actions.resume, true, 'a never-started saved generation draft may still use first-start admission');

const runningSnapshot = {
  mission: mission(),
  state: {
    stage: 'validation',
    missionPaused: false,
    agent: { status: 'executing', phase: 'Candidate 1' },
    iterationStats: { loopStatus: 'running', round: 0 },
    baseline: { status: 'complete', kind: 'pytorch_reference' },
    benchmark: { status: 'running', progress: 60, candidate: { id: 'candidate-01' } },
  },
  tasks: [task('baseline'), task('candidate', 'running')],
};
const running = deriveTuiViewModel(runningSnapshot);
assert.equal(running.displayedRounds, 1);
assert.equal(running.activeTasks, 1);
assert.match(running.banner, /^TESTING \/ 60%/);
assert.equal(running.actions.pause, true);
assert.equal(resolveDashboardCommand({ input: ' ', viewModel: running }), 'pause');
assert.equal(resolveDashboardCommand({ input: 'n', viewModel: running }), 'feedback');

const liveClaudeActivity = deriveTuiViewModel({
  ...runningSnapshot,
  state: {
    ...runningSnapshot.state,
    agent: {
      status: 'running',
      phase: 'Claude Code 正在分析',
      messages: [{ title: 'Claude Code Mission 已启动', detail: 'Run claude_TEST · 2.1.247 (Claude Code)' }],
      activity: { status: 'running', name: 'Read', summary: '读取 run.py' },
    },
  },
});
assert.equal(liveClaudeActivity.currentActivity, '运行中 · Read · 读取 run.py');
const preToolClaudeActivity = deriveTuiViewModel({
  ...runningSnapshot,
  state: {
    ...runningSnapshot.state,
    agent: {
      status: 'running',
      phase: 'Claude Code 正在分析',
      messages: [{ title: 'Claude Code Mission 已启动', detail: 'Run claude_TEST · 2.1.247 (Claude Code)' }],
    },
  },
});
assert.equal(preToolClaudeActivity.currentActivity, 'Claude Code 正在分析');

const paused = deriveTuiViewModel({
  ...runningSnapshot,
  state: { ...runningSnapshot.state, missionPaused: true },
});
assert.equal(paused.actions.pause, false);
assert.equal(paused.actions.resume, true);
assert.equal(paused.statusLabel, 'paused');
assert.match(paused.banner, /^PAUSED/);
assert.equal(resolveDashboardCommand({ input: ' ', viewModel: paused }), 'resume');

const needsHumanSnapshot = {
  mission: mission({ status: 'needs_human' }),
  state: { iterationStats: { loopStatus: 'needs_human', loopStatusReason: 'baseline_source_unresolved' } },
  tasks: [],
};
const needsHuman = deriveTuiViewModel(needsHumanSnapshot);
assert.equal(needsHuman.needsHuman, true);
assert.equal(needsHuman.actions.pause, false);
assert.equal(needsHuman.actions.resume, true);
assert.equal(needsHuman.actions.feedback, true);
assert.equal(needsHuman.actions.stop, true);
assert.match(needsHuman.banner, /ACTION REQUIRED \/ baseline_source_unresolved/);
assert.equal(resolveDashboardCommand({ input: ' ', viewModel: needsHuman }), 'resume');

const failedBaselineSnapshot = {
  mission: mission({ status: 'needs_human' }),
  state: {
    stage: 'candidate',
    baseline: { status: 'failed', error: { code: 'LOCAL_C500_RUNNER_FAILED', message: 'CUDA out of memory' } },
    benchmark: { status: 'failed', progress: 100, testTaskId: 'baseline-failed-1', lastServiceError: { code: 'LOCAL_C500_RUNNER_FAILED', message: 'CUDA out of memory' } },
    iterationStats: { loopStatus: 'needs_human', loopStatusReason: 'baseline_test_failed' },
  },
  tasks: [{ ...task('baseline', 'failed'), taskId: 'baseline-failed-1', error: { code: 'LOCAL_C500_RUNNER_FAILED', message: 'CUDA out of memory' } }],
};
const failedBaseline = deriveTuiViewModel(failedBaselineSnapshot);
assert.equal(failedBaseline.failure.code, 'LOCAL_C500_RUNNER_FAILED');
assert.match(failedBaseline.failure.message, /CUDA out of memory/);
assert.match(failedBaseline.banner, /LOCAL_C500_RUNNER_FAILED/);
assert.match(renderDashboardSnapshot(failedBaselineSnapshot), /error       LOCAL_C500_RUNNER_FAILED: CUDA out of memory/);

const stopped = deriveTuiViewModel({
  mission: mission({ status: 'stopped' }),
  state: { missionPaused: true, iterationStats: { loopStatus: 'stopped', loopStatusReason: 'stopped_by_tester' } },
  tasks: [],
});
assert.equal(stopped.actions.resume, true);
assert.equal(stopped.actions.stop, false);
assert.equal(stopped.statusLabel, 'stopped');
assert.equal(resolveDashboardCommand({ input: ' ', viewModel: stopped }), 'resume');

const completedSnapshot = {
  mission: mission({ status: 'published' }),
  state: {
    stage: 'published',
    iterationStats: { loopStatus: 'completed', round: 2 },
    currentBest: { candidateId: 'candidate-03', value: '75 us', improvement: '25%' },
    benchmark: { status: 'completed', result: { environment: { source: 'simulation', liveHardware: false } } },
  },
  tasks: [task('baseline', 'completed', 100), task('candidate', 'completed', 92), task('candidate', 'completed', 84), task('candidate', 'completed', 75)],
};
const completed = deriveTuiViewModel(completedSnapshot);
assert.equal(completed.terminal, true);
assert.equal(completed.simulation, true);
assert.equal(completed.statusLabel, 'completed');
assert.equal(completed.displayedRounds, 3);
assert.equal(completed.actions.pause, false);
assert.equal(completed.actions.feedback, false);
assert.equal(completed.actions.stop, false);
assert.equal(completed.actions.export, true);
assert.match(completed.banner, /COMPLETED \/ simulation only/);

const completedTopology = deriveWorkflowTopology(completedSnapshot);
assert.deepEqual(completedTopology.recentCandidates.map((candidate) => candidate.value), ['92 us', '84 us', '75 us']);
assert.deepEqual(completedTopology.recentCandidates.map((candidate) => candidate.improvement), ['+8%', '+16%', '+25%']);
assert.equal(completedTopology.currentNode.title, 'ADOPT');
assert.equal(completedTopology.iterationNodes.rollback.status, 'pending');
assert.match(renderWorkflowTopologySnapshot(completedSnapshot), /\{ ✓ ADOPT \[F\] \| · ROLLBACK \[F\] \}/);

const retrySnapshot = {
  mission: mission(),
  state: {
    baseline: { status: 'complete', evidence: { value: 100 } },
    iterationStats: { loopStatus: 'running', round: 1 },
    runtimeEvents: [{ type: 'accept_gate.evaluated', payload: { candidate: 'candidate-02', passed: false, result: 'reference' } }],
  },
  tasks: [
    task('baseline', 'completed', 100),
    { ...task('candidate', 'failed'), taskId: 'candidate-02-attempt-1', submittedAt: '2026-08-26T01:00:00Z', payload: { purpose: 'candidate', candidate: { id: 'candidate-02', digest: 'sha256:same' } } },
    { ...task('candidate', 'completed', 84), taskId: 'candidate-02-attempt-2', submittedAt: '2026-08-26T01:01:00Z', payload: { purpose: 'candidate', candidate: { id: 'candidate-02', digest: 'sha256:same' } } },
  ],
};
const retryTopology = deriveWorkflowTopology(retrySnapshot);
assert.equal(retryTopology.candidates.length, 1, '同一 Candidate 的测试重试只能占一行');
assert.equal(retryTopology.candidates[0].taskId, 'candidate-02-attempt-2');
assert.equal(retryTopology.candidates[0].attempt, 2);
assert.equal(retryTopology.candidates[0].value, '84 us');
assert.equal(retryTopology.candidates[0].gate, 'rejected');
assert.equal(deriveTuiViewModel(retrySnapshot).displayedRounds, 2, '测试重试不能增加迭代轮数');

const correctnessRepairSnapshot = {
  mission: mission(),
  state: {
    baseline: { status: 'complete', evidence: { value: 100 } },
    iterationStats: { loopStatus: 'running', round: 0, currentRoundCorrectnessAttempts: 1 },
    agent: {
      status: 'running', runId: 'claude-repair-1', startedAt: new Date(Date.now() - 65_000).toISOString(), eventCount: 7,
      phase: 'Claude Code 正在分析',
      toolCalls: [{ id: 'tool-1', status: 'running', name: 'Read', summary: 'inspecting paged_mqa_logits.py' }],
    },
  },
  tasks: [
    task('baseline', 'completed', 100),
    { ...task('candidate', 'failed'), taskId: 'candidate-01-attempt-1', submittedAt: '2026-08-28T01:00:00Z', payload: { purpose: 'candidate', candidate: { id: 'candidate-01', digest: 'sha256:first' } }, error: { code: 'LOCAL_C500_RUNNER_FAILED', message: 'correctness failed', correctness: { failedCaseName: 'mqa_s2-float16', referenceCache: { enabled: true, hits: 9, misses: 1 } } } },
  ],
};
const repairTopology = deriveWorkflowTopology(correctnessRepairSnapshot);
assert.equal(repairTopology.candidates.length, 1);
assert.equal(repairTopology.candidates[0].round, 1, 'correctness repair must retain candidate-01 / round 1');
assert.equal(repairTopology.candidates[0].attempt, 2);
assert.equal(repairTopology.candidates[0].disposition, 'correctness repair');
assert.equal(repairTopology.currentNode.progressMode, 'activity');
assert.match(repairTopology.currentNode.detail, /Read.*inspecting paged_mqa_logits\.py/);
assert.match(repairTopology.currentNode.meta, /claude-repair-1.*events 7.*elapsed 1m/);
assert.doesNotMatch(renderWorkflowTopologySnapshot(correctnessRepairSnapshot), /Current.*8%/);
const repairView = deriveTuiViewModel(correctnessRepairSnapshot);
assert.match(repairView.queue[0].line, /FAIL mqa_s2-float16/);
assert.match(repairView.queue[0].line, /ref-cache 9\/10 hit/);

const preBaselineTopology = deriveWorkflowTopology({
  mission: mission(),
  state: {
    agent: { status: 'running', progress: 40, phase: 'waiting for baseline' },
    researchAgent: { status: 'running', progress: 30, phase: 'discovering source' },
    baseline: { status: 'missing', materializer: { status: 'idle' } },
    iterationStats: { round: 0, loopStatus: 'running' },
  },
  tasks: [],
});
assert.equal(preBaselineTopology.candidates.length, 0, 'baseline 完成前不得虚构 Candidate 轮次');
assert.equal(preBaselineTopology.currentNode.title, 'SOURCE RESEARCH');

const rendered = renderDashboardSnapshot({ ...completedSnapshot, health: { testBackend: { kind: 'local-c500', mock: true } } });
assert.match(rendered, /workflow    COMPLETED \/ simulation only/);
assert.match(rendered, /rounds      3/);
assert.match(rendered, /queue       0 active \/ 4 total/);
assert.match(rendered, /value       75 us/);
assert.doesNotMatch(rendered, /\[Space\]|\[N\] Feedback|\[S\] Stop/);
assert.match(rendered, /\[E\] Export/);

// --- versioned decision projection in the dashboard ---------------------------
// The Evidence block renders the six decision items from the same bound DTO the
// production Gate computed. No legacy live boolean is shown once a decision
// exists, and the blocking reason is carried through verbatim.
const TUI_DIGEST = 'sha256:tui-decision-digest';
const TUI_RUN = 'run-tui-1';
const decisionSnapshot = ({ environment, value }) => {
  const state = {
    stage: 'published',
    activeMissionId: 'MIS_TUI',
    appliedCandidateId: 'candidate-03',
    baseline: { required: false, status: 'complete' },
    benchmark: { status: 'completed', runId: TUI_RUN, candidate: { id: 'candidate-03', digest: TUI_DIGEST, sourceRunId: 'source-tui' }, matrix: { correctnessCases: 24 }, result: { environment } },
    candidateEvaluations: [{ id: 'candidate-03', patchDigest: TUI_DIGEST, sourceRunId: 'source-tui' }],
    currentBest: { candidateId: 'candidate-03', candidateDigest: TUI_DIGEST, evidenceRunId: TUI_RUN, value: `${value} us` },
    iterationStats: { loopStatus: 'completed', round: 2 },
  };
  const gate = evaluateAcceptGate(state, {
    benchmark: [{ profile: 'primary', environment: 'MetaX C550', value, unit: 'us', correctness: completeCorrectness(24) }],
    environment,
    tracer: { format: 'operator-trace/v1', status: 'completed', events: [] },
    profiler: { format: 'operator-profile/v1', status: 'completed', metrics: { kernelDurationUs: 12.5 } },
  });
  state.benchmark.evidenceDecision = gate.decision;
  state.currentBest.evidenceDecision = gate.decision;
  return state;
};
const decisionTasks = [task('baseline', 'completed', 100), task('candidate', 'completed', 75)];

{
  const sharedGpuEnvironment = { source: 'local-shared-gpu', service: 'local-shared-gpu-adapter', executionMode: 'gpu', liveHardware: true };
  const state = decisionSnapshot({ environment: sharedGpuEnvironment, value: 75 });
  const view = deriveTuiViewModel({ state, mission: mission({ status: 'published' }), tasks: decisionTasks });
  assert.equal(view.evidence.current.execution.kind, 'live');
  assert.equal(view.simulation, false, 'a shared-GPU development decision is not flattened into simulation');
  const dashboard = renderDashboardSnapshot({ state, mission: mission({ status: 'published' }), tasks: decisionTasks });
  assert.ok(dashboard.includes(`  decision    ${state.benchmark.evidenceDecision.schemaVersion} · ${state.benchmark.evidenceDecision.policyVersion} · benchmark.evidenceDecision`));
  assert.match(dashboard, /  execution   live · source local-shared-gpu · 不可发布/);
  assert.match(dashboard, /  correctness passed/);
  assert.match(dashboard, /  bench valid valid/);
  assert.match(dashboard, /  adoption    allowed/);
  assert.match(dashboard, /  publication blocked · publication\.restricted_environment/);
  // The pre-decision compatibility line must never reappear beside a decision.
  assert.doesNotMatch(dashboard, /  live C550/);
  console.log('[local-c500-tui-logic] decision-bound Evidence block shows all six items and its blocking reason');
}

{
  const simulationEnvironment = { source: 'simulation', service: 'simulation-runner', executionMode: 'full-simulation', liveHardware: false };
  const state = decisionSnapshot({ environment: simulationEnvironment, value: 75 });
  const view = deriveTuiViewModel({ state, mission: mission({ status: 'published' }), tasks: decisionTasks });
  assert.equal(view.evidence.current.execution.kind, 'simulation');
  assert.equal(view.simulation, true);
  assert.match(view.banner, /COMPLETED \/ simulation only/);
  const dashboard = renderDashboardSnapshot({ state, mission: mission({ status: 'published' }), tasks: decisionTasks });
  assert.match(dashboard, /  execution   simulation · source simulation · 不可发布/);
  assert.match(dashboard, /  publication blocked · publication\.execution_not_live/);
  assert.doesNotMatch(dashboard, /  live C550/);
  console.log('[local-c500-tui-logic] simulation decision drives the simulation banner without a live boolean');
}

let seed = 0x5eed1234;
const random = () => {
  seed = (1664525 * seed + 1013904223) >>> 0;
  return seed / 0x100000000;
};
const pick = (values) => values[Math.floor(random() * values.length)];
for (let index = 0; index < 300; index += 1) {
  const hasMission = random() > 0.2;
  const randomTasks = Array.from({ length: Math.floor(random() * 6) }, (_, taskIndex) => task(
    taskIndex === 0 ? 'baseline' : 'candidate',
    pick(['waiting', 'running', 'completed', 'failed', 'cancelled']),
  ));
  const snapshot = {
    mission: hasMission ? mission({ status: pick(['running', 'needs_human', 'stopped', 'published', 'failed']) }) : null,
    state: {
      missionPaused: random() > 0.7,
      iterationStats: { loopStatus: pick(['running', 'needs_human', 'stopped', 'completed', 'failed']), round: Math.floor(random() * 5) },
      benchmark: { status: pick(['idle', 'running', 'completed']), progress: Math.floor(random() * 101) },
    },
    tasks: randomTasks,
  };
  const view = deriveTuiViewModel(snapshot);
  assert.equal(view.actions.pause && view.actions.resume, false, 'pause and resume must be mutually exclusive');
  const logicalCandidates = new Set(randomTasks
    .filter((item) => item.payload.purpose === 'candidate')
    .map((item) => item.payload.candidate?.id || item.payload.candidate?.digest || item.taskId));
  assert.ok(view.displayedRounds >= logicalCandidates.size);
  if (!hasMission) assert.deepEqual(
    Object.entries(view.actions).filter(([, enabled]) => enabled).map(([name]) => name),
    ['publish', 'doctor', 'quit'],
  );
  assert.doesNotThrow(() => renderDashboardSnapshot(snapshot));
}

console.log('[local-c500-tui-logic] state policy, commands, terminal UX, and 300 randomized snapshots passed');

// --- baseline.source staleness filter ----------------------------------------
// The persisted diagnostic is never deleted; only a stale run is hidden from the
// current blocker display, and higher-priority error sources still win.
const sourceFailure = (overrides = {}, details = {}) => ({
  code: 'BASELINE_SOURCE_FAILED',
  category: 'configuration',
  message: 'no verifiable baseline source',
  status: null,
  phase: 'baseline.source',
  retryable: false,
  terminal: true,
  stopPolicy: 'needs_human',
  action: 'human decision required',
  source: 'baseline-source',
  occurredAt: '2026-09-01T00:00:00.000Z',
  details: { missionId: 'MIS_TUI', runId: 'research-1', startedAt: '2026-08-31T09:00:00.000Z', status: null, researchStatus: 'failed', runPhase: 'synthesize', ...details },
  ...overrides,
});
const sourceSnapshot = (state = {}) => ({
  mission: mission({ status: 'needs_human' }),
  state: {
    activeMissionId: 'MIS_TUI',
    iterationStats: { loopStatus: 'needs_human', loopStatusReason: 'baseline_source_unresolved' },
    researchAgent: { runId: 'research-1', startedAt: '2026-08-31T09:00:00.000Z', status: 'failed', runPhase: 'synthesize' },
    workflowFailure: sourceFailure(),
    ...state,
  },
  tasks: [],
});

const currentSource = deriveTuiViewModel(sourceSnapshot());
assert.equal(currentSource.failure?.code, 'BASELINE_SOURCE_FAILED', 'the current unresolved research is the blocker');
assert.match(renderDashboardSnapshot(sourceSnapshot()), /error       BASELINE_SOURCE_FAILED: no verifiable baseline source/);

// A different recorded run is stale: it stays in state but is not displayed.
const staleRunSnapshot = sourceSnapshot({ researchAgent: { runId: 'research-2', startedAt: '2026-08-31T09:00:00.000Z', status: 'failed', runPhase: 'synthesize' } });
const staleRun = deriveTuiViewModel(staleRunSnapshot);
assert.equal(staleRunSnapshot.state.workflowFailure.phase, 'baseline.source', 'the diagnostic is still persisted');
assert.equal(staleRun.failure, null, 'a stale research run is not the current blocker');
assert.doesNotMatch(renderDashboardSnapshot(staleRunSnapshot), /BASELINE_SOURCE_FAILED/);

// A new start time, a changed status, a different mission, a changed reason and a
// wrong phase all hide the stale failure as well.
assert.equal(deriveTuiViewModel(sourceSnapshot({ researchAgent: { ...sourceSnapshot().state.researchAgent, startedAt: '2026-08-31T09:30:00.000Z' } })).failure, null);
assert.equal(deriveTuiViewModel(sourceSnapshot({ researchAgent: { ...sourceSnapshot().state.researchAgent, status: 'completed' } })).failure, null);
assert.equal(deriveTuiViewModel(sourceSnapshot({ activeMissionId: 'MIS_OTHER', researchAgent: { runId: 'research-1', startedAt: '2026-08-31T09:00:00.000Z', status: 'failed', runPhase: 'synthesize' } })).failure, null);
assert.equal(deriveTuiViewModel(sourceSnapshot({ iterationStats: { loopStatus: 'needs_human', loopStatusReason: 'baseline_materializer_failed' } })).failure, null);
assert.equal(deriveTuiViewModel(sourceSnapshot({ workflowFailure: sourceFailure({}, { runId: '' }) })).failure, null, 'an empty recorded runId is never the current execution');
assert.equal(deriveTuiViewModel(sourceSnapshot({ researchAgent: { runId: 'research-1', startedAt: '2026-08-31T09:00:00.000Z', status: 'failed', runPhase: 'acquire' } })).failure, null);

// Materializer filtering and the existing precedence are unchanged.
const materializerFailure = { phase: 'baseline.materializer', code: 'BASELINE_MATERIALIZER_FAILED', message: 'materializer failed', details: { missionId: 'MIS_TUI', runId: 'mat-1', startedAt: '2026-08-31T09:00:00.000Z', materializerStatus: 'failed' } };
const staleMaterializer = deriveTuiViewModel({ mission: mission({ status: 'needs_human' }), state: { activeMissionId: 'MIS_TUI', iterationStats: { loopStatus: 'needs_human', loopStatusReason: 'baseline_materializer_failed' }, baseline: { materializer: { runId: 'mat-2', startedAt: '2026-08-31T09:00:00.000Z', status: 'failed' } }, workflowFailure: materializerFailure }, tasks: [] });
assert.equal(staleMaterializer.failure, null, 'materializer filtering is unchanged');

const higherPriority = deriveTuiViewModel(sourceSnapshot({
  baseline: { status: 'failed', error: { code: 'LOCAL_C500_RUNNER_FAILED', message: 'CUDA out of memory' } },
  benchmark: { status: 'failed', testTaskId: null, lastServiceError: { code: 'QUEUE_FAILED', message: 'queue rejected the task' } },
}));
assert.equal(higherPriority.failure.code, 'QUEUE_FAILED', 'benchmark.lastServiceError keeps priority over the workflow failure');
const baselineWins = deriveTuiViewModel(sourceSnapshot({ baseline: { status: 'failed', error: { code: 'LOCAL_C500_RUNNER_FAILED', message: 'CUDA out of memory' } } }));
assert.equal(baselineWins.failure.code, 'LOCAL_C500_RUNNER_FAILED', 'state.baseline.error keeps priority over the workflow failure');

// The existing researchAgent fallback on the mission is honoured too.
const missionFallback = deriveTuiViewModel({ mission: mission({ status: 'needs_human', researchAgent: { runId: 'research-1', startedAt: '2026-08-31T09:00:00.000Z', status: 'failed', runPhase: 'synthesize' } }), state: { activeMissionId: 'MIS_TUI', iterationStats: { loopStatus: 'needs_human', loopStatusReason: 'baseline_source_unresolved' }, workflowFailure: sourceFailure() }, tasks: [] });
assert.equal(missionFallback.failure?.code, 'BASELINE_SOURCE_FAILED', 'the mission researchAgent fallback matches the recorded identity');
console.log('[local-c500-tui-logic] stale baseline.source failures stay out of the current blocker');

const realSourceService = createAutopilotStrictSourceService({
  isStrictZeroSourceMission: () => true, isResearchAgentActive: () => false,
  selectResearchBaselineSource: () => null, buildSemanticBaselineSource: () => null,
  startResearch: () => { throw new Error('terminal diagnosis must not start research'); },
  startBaseline: () => { throw new Error('unresolved source must not start baseline'); },
  startMainRound: () => { throw new Error('unresolved source must not start candidate'); },
  researchDirForMission: () => { throw new Error('diagnosis must not compute a workspace'); },
});
const serviceSnapshot = sourceSnapshot({ workflowFailure: null });
const projectedSource = await realSourceService.advance({ state: serviceSnapshot.state, mission: serviceSnapshot.mission, candidate: null });
assert.equal(projectedSource.action, 'needs_human');
assert.equal(deriveTuiViewModel(serviceSnapshot).failure.code, 'BASELINE_SOURCE_UNRESOLVED', 'real service output reaches the TUI');
serviceSnapshot.state.researchAgent.missionId = 'MIS_OTHER';
assert.equal(deriveTuiViewModel(serviceSnapshot).failure, null, 'contradictory research ownership is not the current mission');
delete serviceSnapshot.state.researchAgent.missionId;
serviceSnapshot.state.iterationStats.loopStatus = 'running';
assert.equal(deriveTuiViewModel(serviceSnapshot).failure, null, 'resumed execution hides the historical blocker');
assert.equal(deriveTuiViewModel(sourceSnapshot({ workflowFailure: { phase: 'another.phase', code: 'OTHER', message: 'other failure' } })).failure.code, 'OTHER');
console.log('[local-c500-tui-logic] real source-service projection and contradictory ownership passed');
