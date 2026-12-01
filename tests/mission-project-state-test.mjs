// Unit/contract coverage of the state-store compatibility API; no storage,
// Workspace, Agent, queue, or hardware operation is initialized or executed.
import assert from 'node:assert/strict';
import path from 'node:path';
import test from 'node:test';
import {
  createMission,
  createProject,
  deleteProject,
  normalizeMissionBudgetMs,
  resumeMissionState,
  selectMission,
  selectProject,
  updateProject,
} from '../client-runtime/state-store.mjs';
import { fixedOperatorTestMatrix, getFixedOperatorProfile, isFixedOperatorMission } from '../client-runtime/fixed-operator-profiles.mjs';
import { freezeSemanticSnapshot, semanticSnapshotDigest } from '../client-runtime/semantic-snapshot.mjs';
import { createAutopilotContextService } from '../client-runtime/application/autopilot-context-service.mjs';
import { createRuntimeAdvanceService } from '../client-runtime/application/runtime-advance-service.mjs';
import { advanceIteration } from '../client-runtime/iteration-loop.mjs';
import { createMissionProjectState } from '../client-runtime/mission-project-state.mjs';

const emptyState = () => ({ missions: [], projects: [], activeMissionId: null, activeProjectId: null });
const activeMission = (state) => state.missions.find((mission) => mission.id === state.activeMissionId);

const checkExecutionMode = () => {
  const state = emptyState();
  for (const executionMode of [null, '', false, 'generation-only', 'auto']) {
    const before = structuredClone(state);
    assert.throws(() => createMission(state, { goal: 'generic', executionMode }),
      error => error.code === 'INVALID_EXECUTION_MODE' && error.status === 400);
    assert.deepEqual(state, before);
  }
  const legacy = addMission(state);
  assert.equal(legacy.executionMode, 'iterate');
  const draft = addMission(state, { executionMode: 'generate-only', missionPaused: true });
  state.iterationStats.pendingValidation = { schemaVersion: 'operator-studio.pending-candidate/v1', candidateId: 'saved', status: 'awaiting_backend' };
  selectMission(state, legacy.id);
  selectMission(state, draft.id);
  assert.equal(activeMission(state).executionMode, 'generate-only');
  assert.equal(state.iterationStats.pendingValidation.candidateId, 'saved');
  const before = structuredClone(state);
  assert.throws(() => resumeMissionState(state), error => error.code === 'GENERATION_ONLY_RESUME_UNAVAILABLE' && error.status === 409);
  assert.deepEqual(state, before);
};
const { normalizeMissionState } = createMissionProjectState({
  rootDir: '', workspaceDir: '', workspaceDirForMission: (id) => `memory/${id}`, missionSourceDirFor: (id) => `memory/${id}/sources`,
});

// Legacy Mission IDs use millisecond timestamps. Give synchronous creations
// distinct times without sleeping; always restore the process clock immediately.
let creationTime = Date.UTC(2026, 8, 7);
const addMission = (state, input = {}) => {
  const originalNow = Date.now;
  Date.now = () => ++creationTime;
  try {
    assert.equal(createMission(state, { goal: 'Optimize kernel latency', repository: 'memory-repo', ...input }), state);
    return activeMission(state);
  } finally {
    Date.now = originalNow;
  }
};

const projectedFields = [
  'stage', 'patchApplied', 'benchmark', 'baseline', 'objective', 'testMatrix', 'tokenUsage',
  'decisionReview', 'workflowRecovery', 'currentBest', 'knowledgeDrafts', 'candidateEvaluations',
  'failureRecords', 'publishedAssets', 'knowledgeMaintenance', 'knowledgeReferences', 'runtimeEvents',
  'workflowFailure', 'runHistory', 'missionPaused', 'missionBudgetMs', 'missionBudgetStartedAt',
  'researchNotes', 'researchAgent', 'iterationStats', 'agent',
];
const projection = (value) => structuredClone(Object.fromEntries(projectedFields.map((key) => [key, value[key]])));
test('executionMode is validated before mutation, defaults to iterate, and survives selection', checkExecutionMode);
const assertStatus = (action, status) => assert.throws(action, (error) => error.status === status);

const populateProjection = (state, label, ordinal) => {
  const candidateId = `candidate-${label}`;
  const evidence = { runId: `test-${label}`, candidateId, patchDigest: `digest-${label}`, source: 'simulation', liveHardware: false, publishable: false };
  Object.assign(state, {
    stage: 'validation',
    patchApplied: true,
    benchmark: { ...state.benchmark, status: 'complete', runId: evidence.runId, candidate: { id: candidateId, digest: evidence.patchDigest }, result: evidence, logs: [label] },
    baseline: { ...state.baseline, status: 'ready', source: { id: `baseline-${label}` }, evidence: { ...evidence, candidateId: null }, oracleRunPy: `# oracle ${label}` },
    objective: { mode: 'maximize', metric: 'speedup', direction: 'maximize', completionPolicy: 'budget_or_plateau', targetRelativeImprovement: ordinal / 10, inferred: false },
    tokenUsage: { ...state.tokenUsage, totalTokens: ordinal * 100, trackedRuns: 1, runs: { [`run-${label}`]: { runId: `run-${label}`, totalTokens: ordinal * 100, completeness: 'exact' } } },
    decisionReview: { ...state.decisionReview, candidateId, request: { id: `review-${label}` } },
    workflowRecovery: { ...state.workflowRecovery, worktree: { ...state.workflowRecovery.worktree, candidateId }, checkpoints: [{ id: `checkpoint-${label}` }], invalidatedArtifacts: [label] },
    currentBest: { candidateId, version: label, value: `${ordinal} us`, status: 'active' },
    knowledgeDrafts: [{ id: `draft-${label}`, content: { summary: label } }],
    candidateEvaluations: [{ id: candidateId, patchDigest: evidence.patchDigest, evidence }],
    failureRecords: [{ id: `failure-${label}`, detail: { code: 'CORRECTNESS_FAILED' } }],
    publishedAssets: [{ id: `asset-${label}`, provenance: { source: label } }],
    knowledgeMaintenance: { ...state.knowledgeMaintenance, result: { draftId: `draft-${label}` } },
    knowledgeReferences: [{ assetId: `reference-${label}`, missionId: state.activeMissionId }],
    runtimeEvents: [{ eventId: `event-${label}`, missionId: state.activeMissionId, sequence: 1, type: 'contract.fixture' }],
    workflowFailure: { code: 'CONTRACT_FIXTURE', details: { label } },
    auditEvents: [{ title: `audit-${label}` }],
    runHistory: [{ id: `history-${label}`, result: { candidateId } }],
    missionPaused: ordinal === 1,
    missionBudgetMs: ordinal * 60_000,
    missionBudgetStartedAt: `2026-09-07T00:0${ordinal}:00.000Z`,
    researchNotes: [{ id: `research-${label}`, findings: [label] }],
    researchAgent: { ...state.researchAgent, missionId: state.activeMissionId, runId: `research-run-${label}`, notes: [label] },
    iterationStats: { ...state.iterationStats, round: ordinal, correctnessAttempts: ordinal, totalCorrectnessAttempts: ordinal + 1, performanceRounds: ordinal, pendingInjection: { label } },
    agent: { ...state.agent, status: 'awaiting_action', goal: `Round brief ${label}`, currentAction: { type: 'test.plan', candidateId }, artifacts: [{ id: label }] },
  });
  state.testMatrix.testSpec.generation.seed += ordinal;
};

test('Mission creation exposes clean defaults and registers its Project in memory', () => {
  const state = emptyState();
  const mission = addMission(state, { title: '  Kernel A  ', goal: '  Optimize latency  ', repository: '  local-kernels  ' });
  assert.match(mission.id, /^MIS_[A-Z0-9]+$/);
  assert.equal(mission.title, 'Kernel A');
  assert.equal(mission.goal, 'Optimize latency');
  assert.equal(mission.repository, 'local-kernels');
  assert.deepEqual(mission.hardware, ['C550']);
  assert.equal(mission.metric, 'latency p50');
  assert.equal(mission.implementation.id, 'pytorch-python');
  assert.equal(mission.stage, 'diagnosis');
  assert.equal(mission.status, 'ready');
  assert.equal(state.patchApplied, false);
  assert.equal(state.agent.status, 'idle');
  assert.equal(state.agent.missionId, mission.id);
  assert.equal(state.agent.goal, mission.goal);
  assert.equal(state.baseline.required, true);
  assert.equal(state.baseline.status, 'missing');
  assert.equal(state.baseline.sourcePolicy.requireAuthority, true);
  assert.equal(state.currentBest.candidateId, null);
  assert.equal(state.tokenUsage.totalTokens, 0);
  assert.deepEqual(state.tokenUsage.runs, {});
  for (const key of ['knowledgeDrafts', 'candidateEvaluations', 'failureRecords', 'publishedAssets', 'knowledgeReferences', 'runtimeEvents', 'runHistory', 'researchNotes']) assert.deepEqual(state[key], [], key);
  assert.equal(state.missionBudgetMs, null);
  assert.equal(state.missionBudgetStartedAt, null);
  assert.equal(state.projects.length, 1);
  assert.equal(state.projects[0].id, mission.projectId);
  assert.equal(state.activeProjectId, mission.projectId);
  assert.equal(state.auditEvents[0].title, 'Mission 已切换');
  assert.equal(mission.semanticSnapshot.missionId, mission.id);
  assert.equal(mission.semanticSnapshot.projection.goal, mission.goal);
});

test('new draft selection replaces the prior frozen semantic owner without changing either Mission', () => {
  const state = emptyState();
  const profile = getFixedOperatorProfile('paged-mqa-logits-triton-v01');
  const previous = addMission(state, { operatorProfile: profile, testMatrix: fixedOperatorTestMatrix(profile.id), missionPaused: true, missionBudgetMs: 2_400_000 });
  previous.semanticSnapshot = freezeSemanticSnapshot(previous.semanticSnapshot);
  const frozenBytes = JSON.stringify(previous.semanticSnapshot);
  state.semanticSnapshot = structuredClone(previous.semanticSnapshot);
  state.missionBudgetStartedAt = '2026-10-20T00:00:00.000Z';
  const originalClock = state.missionBudgetStartedAt;
  const draft = addMission(state, { projectId: previous.projectId, missionPaused: true, missionBudgetMs: 60_000 });
  assert.equal(state.semanticSnapshot.missionId, draft.id);
  assert.equal(state.semanticSnapshot.status, 'draft'); assert.equal(state.semanticSnapshot.version, 1);
  assert.deepEqual(state.semanticSnapshot, draft.semanticSnapshot);
  assert.notEqual(state.semanticSnapshot, draft.semanticSnapshot);
  assert.equal(state.missionBudgetStartedAt, null);
  assert.equal(JSON.stringify(state.missions.find(m => m.id === previous.id).semanticSnapshot), frozenBytes);
  assert.equal(state.missions.find(m => m.id === previous.id).missionBudgetStartedAt, originalClock);
  const draftBytes = JSON.stringify(draft.semanticSnapshot);
  state.semanticSnapshot.projection.goal = 'UI mirror mutation';
  assert.equal(JSON.stringify(draft.semanticSnapshot), draftBytes);
  selectMission(state, previous.id);
  assert.equal(JSON.stringify(state.semanticSnapshot), frozenBytes);
  assert.equal(state.missionBudgetStartedAt, originalClock);
  selectMission(state, draft.id);
  assert.equal(JSON.stringify(state.semanticSnapshot), draftBytes);
  assert.equal(state.missionBudgetStartedAt, null);
});

test('Mission creation inherits the selected Project paths and honors input defaults', () => {
  const state = emptyState();
  const root = path.resolve('memory-only-project');
  const project = createProject(state, { repository: path.join(root, 'repository'), root, sourceRoot: path.join(root, 'sources'), runtimeRoot: path.join(root, '.operator-studio'), layout: 'three-layer' });
  const mission = addMission(state, { projectId: project.id, repository: 'ignored-repository', title: ' ', goal: '  A goal with enough text to derive the short mission title  ', metric: '  throughput  ', implementation: 'triton', hardware: ['C550', 'CUDA'], missionBudgetHours: 2 });
  assert.equal(mission.title, mission.goal.slice(0, 30));
  assert.equal(mission.projectId, project.id);
  assert.equal(mission.repository, project.repository);
  assert.equal(mission.projectRoot, root);
  assert.equal(mission.sourceRoot, project.sourceRoot);
  assert.equal(mission.runtimeRoot, project.runtimeRoot);
  assert.equal(mission.implementation.id, 'triton');
  assert.deepEqual(mission.hardware, ['C550', 'CUDA']);
  assert.equal(mission.metric, 'throughput');
  assert.equal(state.objective.direction, 'maximize');
  assert.equal(state.missionBudgetMs, 7_200_000);
  assert.equal(state.projects.length, 1);
});

test('saved drafts are paused atomically and retain pause through reload and selection', () => {
  const state = emptyState();
  const draft = addMission(state, { missionPaused: true, start: false, missionBudgetMs: 60_000 });
  assert.equal(state.missionPaused, true);
  assert.equal(draft.missionPaused, true);
  assert.equal(state.agent.status, 'idle');
  assert.equal(state.agent.runId, null);
  assert.equal(state.benchmark.status, 'idle');
  assert.equal(state.baseline.status, 'missing');
  assert.equal(state.missionBudgetStartedAt, null);
  assert.equal(state.iterationStats.roundBudget, null);
  assert.equal(draft.status, 'ready');
  const reloaded = normalizeMissionState(JSON.parse(JSON.stringify(state)));
  assert.equal(reloaded.missionPaused, true);
  assert.equal(activeMission(reloaded).missionPaused, true);
  for (const input of [{}, { missionPaused: false }]) {
    const legacy = addMission(reloaded, input);
    assert.equal(legacy.missionPaused, false, 'omitted/false must retain legacy behavior');
    assert.equal(reloaded.missionPaused, false, 'do not inherit the previous draft pause');
    assert.equal(reloaded.missions.find((item) => item.id === draft.id).missionPaused, true);
    selectMission(reloaded, draft.id);
    assert.equal(reloaded.missionPaused, true);
    assert.equal(activeMission(reloaded).missionPaused, true);
    assert.equal(reloaded.missionBudgetStartedAt, null);
  }
});

test('saved generic, strict-source and fixed-profile drafts cannot admit automatic work', async () => {
  const attempts = [];
  const effect = (name) => () => { attempts.push(name); throw new Error('Paused draft dispatched ' + name); };
  const iteration = { startMainRound: effect('Agent'), startResearch: effect('Research'), startBaseline: effect('Baseline') };
  const runtime = createRuntimeAdvanceService({
    autopilot: { advance: effect('autopilot') }, advanceIteration, iteration,
    reconcileWorkflowState: effect('reconcile'), releaseResources: effect('release'),
  });
  const context = createAutopilotContextService({
    autoTick: '1', isFixedOperatorMission, selectCandidate: effect('candidate lookup'),
  });
  for (const input of [
    { sourcePolicy: { mode: 'existing-source-project', strictZeroSource: false } },
    { sourcePolicy: { strictZeroSource: true, webResearchEnabled: true } },
    { operatorProfile: getFixedOperatorProfile('paged-mqa-logits-triton-v01') },
  ]) {
    const state = emptyState();
    addMission(state, { ...input, missionPaused: true, start: false });
    const before = structuredClone(state);
    assert.equal(context.prepare(state).enabled, false);
    assert.equal(runtime.canStartNewWork(state), false, 'pipeline must not start queue work');
    for (let tick = 0; tick < 3; tick++) {
      const result = await runtime.advance({ state });
      assert.deepEqual(result.actions, { autopilot: 'none', iteration: 'paused' });
      assert.equal(result.changed, false);
      assert.equal((await advanceIteration(state, iteration)).action, 'paused');
      assert.deepEqual(state, before, 'ticks cannot create budgets, runs or draft evidence');
    }
  }
  assert.deepEqual(attempts, []);
});

test('Mission switching preserves each runtime projection and isolates mutable evidence', () => {
  const state = emptyState();
  const first = addMission(state, { goal: 'Frozen goal A', repository: 'repo-a' });
  populateProjection(state, 'A', 1);
  const firstProjection = projection(state);
  const firstAudit = structuredClone(state.auditEvents);
  const second = addMission(state, { goal: 'Frozen goal B', repository: 'repo-b' });
  assert.deepEqual(projection(state.missions.find((mission) => mission.id === first.id)), firstProjection);
  assert.equal(state.currentBest.candidateId, null);
  assert.deepEqual(state.knowledgeDrafts, []);
  populateProjection(state, 'B', 2);
  const secondProjection = projection(state);
  const secondAudit = structuredClone(state.auditEvents);

  assert.equal(selectMission(state, first.id), state);
  assert.equal(state.activeProjectId, first.projectId);
  assert.deepEqual(projection(state), firstProjection);
  assert.deepEqual(state.auditEvents.slice(1), firstAudit);
  assert.equal(state.auditEvents[0].title, 'Mission 已切换');
  assert.equal(activeMission(state).goal, 'Frozen goal A');
  assert.equal(state.agent.goal, 'Round brief A');
  const storedSecond = structuredClone(state.missions.find((mission) => mission.id === second.id));
  state.candidateEvaluations[0].evidence.patchDigest = 'changed-A';
  state.knowledgeDrafts[0].content.summary = 'changed-A';
  state.tokenUsage.runs['run-A'].totalTokens += 10;
  state.baseline.evidence.runId = 'changed-baseline-A';
  state.testMatrix.testSpec.generation.seed += 10;
  assert.deepEqual(state.missions.find((mission) => mission.id === second.id), storedSecond);
  const changedFirst = projection(state);

  selectMission(state, second.id);
  assert.equal(state.activeProjectId, second.projectId);
  assert.deepEqual(projection(state), secondProjection);
  assert.deepEqual(state.auditEvents.slice(1), secondAudit);
  assert.equal(state.benchmark.result.source, 'simulation');
  assert.equal(state.benchmark.result.liveHardware, false);
  assert.equal(state.benchmark.result.publishable, false);
  assert.notEqual(state.tokenUsage, activeMission(state).tokenUsage);
  assert.notEqual(state.tokenUsage.runs, activeMission(state).tokenUsage.runs);
  assert.notEqual(state.candidateEvaluations[0], activeMission(state).candidateEvaluations[0]);
  assert.notEqual(state.knowledgeDrafts[0].content, activeMission(state).knowledgeDrafts[0].content);
  selectMission(state, first.id);
  assert.deepEqual(projection(state), changedFirst);
});

test('fixed Profile, objective, retry budgets, and frozen semantics survive Mission switches', () => {
  const state = emptyState();
  const profile = getFixedOperatorProfile('paged-mqa-logits-triton-v01');
  const matrix = fixedOperatorTestMatrix(profile);
  const originalProfile = structuredClone(profile);
  const sourcePolicy = { mode: 'authoritative-first', references: ['reference-a'] };
  const testScenario = { id: 'contract', constraints: ['fixed-only'] };
  const semanticDraft = { operator: profile.operator, inputs: [{ name: 'q', dtype: 'bfloat16' }] };
  const mission = addMission(state, { title: profile.title, goal: 'Keep the original optimization goal', operator: 'conflicting-generic-name', operatorProfile: profile, testMatrix: matrix, implementation: 'triton', sourcePolicy, testScenario, semanticDraft, objective: { mode: 'maximize', metric: 'speedup', targetRelativeImprovement: 0.15 }, timeBudgetMs: 123_456 });
  mission.semanticSnapshot = freezeSemanticSnapshot(mission.semanticSnapshot);
  const frozen = structuredClone(mission.semanticSnapshot);
  const frozenMatrix = structuredClone(state.testMatrix);
  const objective = structuredClone(state.objective);
  profile.correctness.pop();
  profile.iterationPolicy.maxCorrectnessAttempts = 1;
  sourcePolicy.references.push('unrelated');
  testScenario.constraints.push('weakened');
  semanticDraft.inputs[0].dtype = 'float32';
  state.agent.goal = 'A temporary round brief';
  state.missionBudgetStartedAt = '2026-09-07T01:00:00.000Z';
  addMission(state, { goal: 'Independent goal', repository: 'another-repo' });
  selectMission(state, mission.id);
  const restored = activeMission(state);
  assert.equal(restored.goal, 'Keep the original optimization goal');
  assert.equal(restored.operator, originalProfile.operator, 'a generic label cannot override the fixed Profile operator');
  assert.deepEqual(restored.operatorProfile, originalProfile);
  assert.deepEqual(restored.operatorProfile.iterationPolicy, originalProfile.iterationPolicy);
  assert.deepEqual(restored.sourcePolicy.references, ['reference-a']);
  assert.deepEqual(restored.testScenario.constraints, ['fixed-only']);
  assert.deepEqual(state.testMatrix, frozenMatrix);
  assert.equal(state.testMatrix.correctnessCases, originalProfile.correctness.length);
  assert.equal(state.testMatrix.warmup, matrix.warmup);
  assert.equal(state.testMatrix.repeats, matrix.repeats);
  assert.deepEqual(state.testMatrix.testSpec.benchmark.requiredProfiles, matrix.testSpec.benchmark.requiredProfiles);
  assert.deepEqual(state.objective, objective);
  assert.equal(state.missionBudgetMs, 123_456);
  assert.equal(state.missionBudgetStartedAt, '2026-09-07T01:00:00.000Z');
  assert.deepEqual(restored.semanticSnapshot, frozen);
  assert.equal(restored.semanticSnapshot.status, 'frozen');
  assert.equal(restored.semanticSnapshot.digest, semanticSnapshotDigest(restored.semanticSnapshot));
  assert.deepEqual(restored.semanticSnapshot.semanticContract.profile, originalProfile);
  assert.equal(restored.semanticSnapshot.semanticContract.inputs[0].dtype, 'bfloat16');
});

test('Mission budget aliases, precedence, fractional values, and unlimited defaults remain compatible', () => {
  const cases = [
    [undefined, null], [null, null], [0, null], ['', null], [false, null], [true, null],
    [-1, null], [Infinity, null], [NaN, null], ['invalid', null],
    [1234.9, 1234], ['2500', 2500], [{}, null],
    [{ missionBudgetMs: 4000, timeBudgetMs: 5000, missionBudgetHours: 2 }, 4000],
    [{ missionBudgetMs: null, timeBudgetMs: 5000 }, null],
    [{ missionBudgetMs: 0, missionBudgetHours: 2 }, null],
    [{ timeBudgetMs: 6000, missionBudgetHours: 2 }, 6000],
    [{ missionBudgetHours: 1.5, timeBudgetHours: 2 }, 5_400_000],
    [{ timeBudgetHours: 0.25 }, 900_000],
  ];
  for (const [input, expected] of cases) assert.equal(normalizeMissionBudgetMs(input), expected, String(input));
});

test('candidate selection restores its pending action without overwriting the Mission goal', () => {
  const state = emptyState();
  const mission = addMission(state, { goal: 'Original Mission target' });
  state.stage = 'candidate';
  state.agent = { ...state.agent, status: 'idle', goal: 'Temporary candidate brief', currentAction: null };
  state.candidateEvaluations = [{ id: 'candidate-resume', patchDigest: 'resume-digest' }];
  state.decisionReview.candidateId = 'candidate-resume';
  selectMission(state, mission.id);
  assert.equal(state.agent.status, 'awaiting_action');
  assert.equal(state.agent.currentAction.type, 'candidate.plan');
  assert.equal(state.agent.currentAction.id, 'action.candidate-resume.resume');
  assert.equal(state.agent.currentAction.approvalRequired, false);
  assert.equal(activeMission(state).goal, 'Original Mission target');
  const action = structuredClone(state.agent.currentAction);
  selectMission(state, mission.id);
  assert.deepEqual(state.agent.currentAction, action);
});

test('active Mission status preserves running, approval, failure, and completion precedence', () => {
  const cases = [
    ['running', 'running', 'diagnosis', 'idle', 'running'],
    ['executing', 'running', 'diagnosis', 'idle', 'running'],
    ['cancel_requested', 'running', 'diagnosis', 'idle', 'running'],
    ['awaiting_approval', 'running', 'diagnosis', 'idle', 'awaiting_approval'],
    ['failed', 'running', 'diagnosis', 'idle', 'failed'],
    ['idle', 'failed', 'published', 'completed', 'failed'],
    ['completed', 'running', 'published', 'completed', 'completed'],
    ['idle', 'running', 'diagnosis', 'idle', 'ready'],
  ];
  for (const [agentStatus, loopStatus, stage, maintenanceStatus, expected] of cases) {
    const state = emptyState();
    const mission = addMission(state);
    state.agent.status = agentStatus;
    state.iterationStats.loopStatus = loopStatus;
    state.stage = stage;
    state.knowledgeMaintenance.status = maintenanceStatus;
    selectMission(state, mission.id);
    assert.equal(activeMission(state).status, expected, `${agentStatus}/${loopStatus}/${stage}`);
  }
});

test('agent-directed released generation completion projects completed without legacy publication', () => {
  for (const scheduling of ['sync', 'async']) {
    for (const [name, change, expected] of [
      ['completed cap', () => {}, 'completed'],
      ['legacy', (_state, mission) => { delete mission.iterationPolicy; }, 'ready'],
      ['different completion', state => { state.iterationStats.loopStatusReason = 'plateau'; }, 'ready'],
      ['loop still running', state => { state.iterationStats.loopStatus = 'running'; }, 'ready'],
      ['pending validation', state => { state.iterationStats.pendingValidation = { candidateId: 'pending' }; }, 'blocked'],
      ['pending human review', state => { state.iterationStats.pendingValidation = { candidateId: 'pending' }; state.iterationStats.loopStatus = 'needs_human'; }, 'needs_human'],
      ['failed Agent', state => { state.agent.status = 'failed'; }, 'failed'],
      ['approval', state => { state.agent.status = 'awaiting_approval'; }, 'awaiting_approval'],
      ...['running', 'executing', 'cancel_requested'].map(status => [status, state => { state.agent.status = status; }, 'running']),
    ]) {
      const state = emptyState();
      const mission = addMission(state, { iterationPolicy: { kind: 'agent-directed-v1', scheduling, maxInFlight: scheduling === 'sync' ? 1 : 2 } });
      Object.assign(state, { stage: 'evidence', missionPaused: true, missionBudgetStartedAt: '2026-10-30T12:00:00Z' });
      state.agent = { ...state.agent, status: 'completed', resourceRelease: { confirmed: true } };
      Object.assign(state.iterationStats, { loopStatus: 'completed', loopStatusReason: 'generation_limit_reached',
        candidateRuns: [{ pendingFeedback: { status: 'completed' }, benchmark: { resourceRelease: { confirmed: true } } }] });
      change(state, mission);
      const before = structuredClone(state);
      selectMission(state, mission.id);
      assert.equal(activeMission(state).status, expected, scheduling + '/' + name);
      assert.deepEqual(state.iterationStats, before.iterationStats, 'projection does not create completion or feedback');
      assert.equal(state.missionBudgetStartedAt, before.missionBudgetStartedAt);
      assert.equal(state.missionPaused, true);
    }
  }
});

test('resume restarts stopped and human-review loops once while preserving work and consumed budgets', () => {
  for (const previousLoopStatus of ['stopped', 'needs_human']) {
    const state = emptyState();
    const mission = addMission(state);
    populateProjection(state, 'resume', 1);
    state.iterationStats = { ...state.iterationStats, loopStatus: previousLoopStatus, loopStatusReason: 'manual_pause', stoppedAt: '2026-09-07T00:00:00.000Z' };
    const before = projection(state);
    const eventCount = state.runtimeEvents.length;
    const result = resumeMissionState(state, { source: 'contract-test' });
    assert.equal(result.state, state);
    assert.equal(result.resumed, true);
    assert.equal(result.previousLoopStatus, previousLoopStatus);
    assert.equal(state.missionPaused, false);
    assert.deepEqual(state.iterationStats, { ...before.iterationStats, loopStatus: 'running', loopStatusReason: null, stoppedAt: null });
    assert.equal(activeMission(state).status, 'running');
    assert.equal(activeMission(state).missionPaused, false);
    assert.deepEqual(activeMission(state).iterationStats, state.iterationStats);
    assert.notEqual(activeMission(state).iterationStats, state.iterationStats);
    for (const key of projectedFields.filter((field) => !['iterationStats', 'missionPaused', 'runtimeEvents'].includes(field))) assert.deepEqual(state[key], before[key], key);
    assert.equal(state.runtimeEvents.length, eventCount + 1);
    const event = state.runtimeEvents.at(-1);
    assert.equal(event.type, 'mission.resumed');
    assert.equal(event.missionId, mission.id);
    assert.deepEqual(event.payload, { missionId: mission.id, source: 'contract-test', previousLoopStatus });
    const resumedState = structuredClone(state);
    assert.equal(resumeMissionState(state).resumed, false);
    assert.deepEqual(state, resumedState);
  }
});

test('resume preserves non-resumable loop outcomes and terminal Mission statuses', () => {
  for (const loopStatus of ['running', 'failed']) {
    const state = emptyState();
    addMission(state);
    state.iterationStats.loopStatus = loopStatus;
    const before = structuredClone(state);
    assert.equal(resumeMissionState(state).resumed, false);
    assert.deepEqual(state, before);
  }
  for (const status of ['completed', 'published', 'archived']) {
    const state = emptyState();
    addMission(state);
    activeMission(state).status = status;
    state.missionPaused = true;
    state.iterationStats.loopStatus = 'stopped';
    assert.equal(resumeMissionState(state).resumed, true);
    assert.equal(activeMission(state).status, status);
  }
});

test('Project create and update normalize metadata without changing its linked Mission', () => {
  const state = emptyState();
  const repository = path.resolve('memory-only-kernels');
  const project = createProject(state, { repository: `  ${repository}  `, name: '  Kernels  ', defaultBranch: '  main  ' });
  assert.equal(state.activeProjectId, project.id);
  assert.equal(state.projects[0], project);
  assert.equal(project.name, 'Kernels');
  assert.equal(project.repository, repository);
  assert.equal(project.root, repository);
  assert.equal(project.sourceRoot, path.join(repository, '.operator-studio', 'sources'));
  assert.equal(project.runtimeRoot, path.join(repository, '.operator-studio'));
  assert.equal(project.layout, 'legacy-compatible');
  assert.equal(project.defaultBranch, 'main');
  assert.equal(project.status, 'active');
  assert.ok(Number.isFinite(Date.parse(project.createdAt)));
  const mission = addMission(state, { projectId: project.id });
  const before = structuredClone(mission);
  assert.equal(updateProject(state, project.id, { name: '  Renamed  ', defaultBranch: ' ', status: 'archived' }), project);
  assert.equal(project.name, 'Renamed');
  assert.equal(project.defaultBranch, 'HEAD');
  assert.equal(project.status, 'archived');
  assert.deepEqual(activeMission(state), before);
  updateProject(state, project.id, { name: ' ', status: 'active' });
  assert.equal(project.name, 'Renamed');
  assert.equal(project.status, 'active');
});

test('invalid selections and Project conflicts retain 400, 404, and 409 status contracts', () => {
  const state = emptyState();
  assertStatus(() => createProject(state, { repository: ' ' }), 400);
  const project = createProject(state, { repository: 'memory-kernels' });
  assertStatus(() => createProject(state, { repository: 'MEMORY-KERNELS' }), 409);
  const mission = addMission(state, { projectId: project.id });
  assertStatus(() => selectMission(state, 'missing'), 404);
  assertStatus(() => selectProject(state, 'missing'), 404);
  assertStatus(() => updateProject(state, 'missing', {}), 404);
  assertStatus(() => deleteProject(state, 'missing'), 404);
  assert.equal(state.activeMissionId, mission.id);
  assert.equal(state.activeProjectId, project.id);
  assertStatus(() => updateProject(state, project.id, { status: 'deleted' }), 400);
  assertStatus(() => updateProject(state, project.id, { repository: 'replacement-repo' }), 409);
  activeMission(state).status = 'running';
  assertStatus(() => updateProject(state, project.id, { status: 'archived' }), 409);
  assert.equal(project.status, 'active');
  assert.equal(project.repository, 'memory-kernels');
  activeMission(state).status = 'completed';
  assert.equal(updateProject(state, project.id, { status: 'archived' }).status, 'archived');
  assertStatus(() => deleteProject(state, project.id), 409);
  assert.equal(state.projects.length, 1);
  assert.equal(state.missions.length, 1);
});

test('Project selection prefers running, then unfinished, then completed linked Missions', () => {
  for (const [statuses, expectedIndex] of [[['completed', 'ready', 'running'], 2], [['completed', 'ready'], 1], [['completed', 'completed'], 0]]) {
    const state = emptyState();
    const project = createProject(state, { repository: 'priority-repo' });
    state.missions = statuses.map((status, index) => ({ id: `MIS_${index}`, title: `Mission ${index}`, goal: `Goal ${index}`, repository: project.repository, ...(index < 2 ? { projectId: project.id } : {}), status, stage: 'diagnosis' }));
    const result = selectProject(state, project.id);
    assert.equal(result.project, project);
    assert.equal(result.selectedMission.id, `MIS_${expectedIndex}`);
    assert.equal(state.activeMissionId, result.selectedMission.id);
    assert.equal(state.activeProjectId, project.id);
  }
});

test('selecting an empty Project retains the active Mission and records the switch', () => {
  const state = emptyState();
  const mission = addMission(state);
  populateProjection(state, 'empty-project', 1);
  const before = projection(state);
  const project = createProject(state, { repository: 'empty-project' });
  const result = selectProject(state, project.id);
  assert.equal(result.project, project);
  assert.equal(result.selectedMission, null);
  assert.equal(state.activeProjectId, project.id);
  assert.equal(state.activeMissionId, mission.id);
  assert.deepEqual(projection(state), before);
  assert.equal(state.auditEvents[0].title, '项目已切换');
});

test('deleting an unlinked Project selects an active fallback, then an archive, then null', () => {
  const state = emptyState();
  const active = createProject(state, { repository: 'active-repo' });
  const archived = createProject(state, { repository: 'archived-repo' });
  updateProject(state, archived.id, { status: 'archived' });
  const removed = createProject(state, { repository: 'removed-repo' });
  assert.equal(deleteProject(state, removed.id), removed);
  assert.equal(state.activeProjectId, active.id);
  assert.deepEqual(state.projects.map((project) => project.id), [archived.id, active.id]);
  assert.equal(deleteProject(state, active.id), active);
  assert.equal(state.activeProjectId, archived.id);
  assert.equal(deleteProject(state, archived.id), archived);
  assert.equal(state.activeProjectId, null);
  assert.deepEqual(state.projects, []);
  assert.deepEqual(state.missions, []);
});


test('public round archive retains the submitted nondefault baseline null tolerance accepted by Gate', async () => {
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const { createSemanticSnapshot, createSemanticTaskBinding, semanticSourceDigest } = await import('../client-runtime/semantic-snapshot.mjs');
  const { buildBaselineEvidence, evaluateAcceptGate } = await import('../client-runtime/accept-gate.mjs');
  const { completeCorrectness } = await import('../client-runtime/correctness-coverage.mjs');
  const produce = spawnSync(process.env.OPERATOR_GPU_PYTHON || process.env.PYTHON || 'python', ['-I','-B','-c', `
import importlib.util,json,sys
spec=importlib.util.spec_from_file_location('round_null_tolerance_cpu',sys.argv[1]);base=importlib.util.module_from_spec(spec);spec.loader.exec_module(base)
candidate=object();reference=object()
def sample(module,torch,inputs,warmup,repeats,**opts):
 value=65. if module is candidate else 64.
 stats={'p50Us':value,'p95Us':value,'minUs':value,'maxUs':value,'samples':repeats,'warmup':warmup}
 stats,settled,count=base._settle_measurements(lambda:stats,opts['settle_tolerance'],opts['max_settlements'])
 return {**stats,'settled':settled,'settlements':count}
base._benchmark_one=sample
print(json.dumps(base._benchmark_inputs(candidate,None,[{'name':name,'inputs':None} for name in ('primary','small','boundary')],50,200,reference,settle_tolerance=.015625,max_settlements=8)))
`, fileURLToPath(new URL('../tools/local-c500-runner.py',import.meta.url))], {encoding:'utf8',windowsHide:true,timeout:5000});
  assert.equal(produce.status,0,produce.stderr || produce.error?.message);
  const rows=JSON.parse(produce.stdout).map(row=>({...row,value:row.p50Us,environment:'CPU-contract',metric:'latency p50',unit:'us',correctness:completeCorrectness(24)}));
  const matrix={environments:['CPU-contract'],correctnessCases:24,warmup:50,repeats:200,maxSettlements:8,settleTolerance:.015625,
    testSpec:{schemaVersion:'operator-studio.test-spec/v1',correctness:{requestedCases:24},benchmark:{requiredProfiles:['primary','small','boundary'],primaryProfile:'primary'}}};
  const oracle='def run(inputs): return inputs\n', sourceDigest=semanticSourceDigest(oracle);
  const state=emptyState(), owner=addMission(state,{hardware:['CPU-contract'],goal:'latency below 100 us',testMatrix:matrix});
  state.testMatrix=structuredClone(matrix);owner.testMatrix=structuredClone(matrix);
  owner.baseline={oracleRunPy:oracle,source:{authority:'user-provided',path:'oracle.py',expandedSingleFile:true}};
  owner.semanticSnapshot=freezeSemanticSnapshot(createSemanticSnapshot({mission:owner}));
  const semantic=createSemanticTaskBinding(owner.semanticSnapshot,{testSpec:matrix.testSpec,oracleDigest:sourceDigest,baselineDigest:sourceDigest});
  const pkg={admissionId:semanticSourceDigest('cpu-admission'),packageDigest:semanticSourceDigest('cpu-package'),environmentDigest:semanticSourceDigest('cpu-environment'),acceptanceDigest:semanticSourceDigest('cpu-acceptance'),workspaceId:owner.id};
  state.agent={status:'completed',runId:'cpu-generation',missionId:owner.id,goal:owner.goal,resourceRelease:{confirmed:true}};
  state.baseline={required:true,kind:'pytorch_reference',status:'missing',source:owner.baseline.source,oracleRunPy:oracle};
  state.benchmark={status:'complete',purpose:'baseline',runId:'cpu-null-run',testTaskId:'cpu-null-queue',remoteTaskId:'cpu-null-task',
    candidate:{id:'cpu-baseline',digest:sourceDigest,sourceRunId:'cpu-generation'},matrix:structuredClone(matrix),semanticBinding:semantic,executionPackage:pkg,
    completedAt:'2026-10-19T06:00:00.000Z'};
  const reading={status:'completed',semanticBinding:structuredClone(semantic),executionPackage:structuredClone(pkg),
    environment:{source:'CPU-contract',liveHardware:false,simulated:true,publishable:false},correctness:completeCorrectness(24),benchmark:rows,
    measurementBinding:{candidateSourceDigest:sourceDigest,oracleDigest:sourceDigest,
      binding:{candidateDigest:sourceDigest,runId:'cpu-null-run',taskId:'cpu-null-task',sourceRunId:'cpu-generation',semanticDigest:semantic.semanticDigest},
      benchmarkEntrypoints:{candidate:'run',reference:'run',sharedInputs:true}}};
  state.benchmark.result=reading;
  const baselineEvidence=buildBaselineEvidence(state,reading);
  assert.equal(baselineEvidence.comparisonUsable,true);
  state.baseline={...state.baseline,status:'complete',evidence:baselineEvidence};
  const gate=evaluateAcceptGate(state,reading), comparisons=gate.decision.benchmark.comparisons;
  assert.equal(gate.rules.find(rule=>rule.id==='performance.comparable').passed,true);
  assert.ok(comparisons.every(item=>item.usable && item.candidateOverReference===1.015625));
  const fixedDefault=structuredClone(state);fixedDefault.benchmark.matrix.settleTolerance=.02;
  assert.ok(evaluateAcceptGate(fixedDefault,fixedDefault.benchmark.result).decision.benchmark.comparisons.every(item=>item.reason==='paired_baseline_tolerance_conflict'),
    'the same receipt cannot override a submitted .02 contract');
  const originalRows=structuredClone(reading.benchmark), originalMatrix=structuredClone(state.benchmark.matrix);
  const domain=createMissionProjectState({rootDir:'',workspaceDir:'',workspaceDirForMission:id=>`memory/${id}`,missionSourceDirFor:id=>`memory/${id}/sources`});
  domain.resetMissionRunState(state,'next CPU round');
  const facts=state.iterationStats.roundFacts.benchmark;
  assert.deepEqual(facts.profiles.map(item=>item.comparison),comparisons,
    'public archive must use the same source/semantic/package/submitted-matrix facts as Gate');
  assert.deepEqual(state.runHistory[0].benchmark.result.benchmark,originalRows);
  assert.deepEqual(state.runHistory[0].benchmark.matrix,originalMatrix);
  assert.ok(facts.profiles.every(item=>item.comparison.usable && item.comparison.reason===null));
});


test('Project knowledge access is explicit version guarded and cannot grant private materials', () => {
  const domain = createMissionProjectState({ rootDir: 'knowledge-root', workspaceDir: 'knowledge-workspaces',
    workspaceDirForMission: id => 'knowledge-workspaces/' + id, missionSourceDirFor: id => 'knowledge-sources/' + id });
  const state = emptyState();
  const own = domain.createProject(state, { repository: 'knowledge-owner' });
  const shared = domain.createProject(state, { repository: 'knowledge-source' });
  const archived = domain.createProject(state, { repository: 'knowledge-archived' });
  archived.status = 'archived';
  const oldOwn = JSON.stringify(own);
  assert.equal(Object.hasOwn(own, 'knowledgeAccess'), false);
  assert.deepEqual(domain.readProjectKnowledgeAccess(state, own.id), { allowedProjectIds: [] });
  assert.equal(JSON.stringify(own), oldOwn);
  for (const value of [null, [], {}, { allowedProjectIds: [shared.id], verified: true }, { allowedProjectIds: [own.id] },
    { allowedProjectIds: [shared.id, shared.id] }, { allowedProjectIds: ['not-registered'] }, { allowedProjectIds: [archived.id] },
    { allowedProjectIds: ['../escape'] }]) {
    const before = structuredClone(state);
    assert.throws(() => domain.updateProject(state, own.id, { name: 'must-not-apply', knowledgeAccess: value, expectedUpdatedAt: own.updatedAt }),
      error => error.code === 'PROJECT_KNOWLEDGE_ACCESS_INVALID' && error.status === 400);
    assert.deepEqual(state, before);
  }
  for (const expectedUpdatedAt of [undefined, null, 'stale-clock']) {
    const before = structuredClone(state);
    assert.throws(() => domain.updateProject(state, own.id, { name: 'must-not-apply', knowledgeAccess: { allowedProjectIds: [shared.id] }, expectedUpdatedAt }),
      error => error.code === 'PROJECT_KNOWLEDGE_ACCESS_CONFLICT' && error.status === 409);
    assert.deepEqual(state, before);
  }
  const missions = JSON.stringify(state.missions);
  own.updatedAt = '2099-01-01T00:00:00.000Z'; // A config clock must advance even inside one wall-clock millisecond.
  const beforeSettings = own.updatedAt;
  domain.updateProject(state, own.id, { knowledgeAccess: { allowedProjectIds: [shared.id] }, expectedUpdatedAt: beforeSettings });
  assert.ok(Date.parse(own.updatedAt) > Date.parse(beforeSettings));
  const committedSettings = JSON.stringify(state);
  assert.throws(() => domain.updateProject(state, own.id, { knowledgeAccess: { allowedProjectIds: [] }, expectedUpdatedAt: beforeSettings }),
    error => error.code === 'PROJECT_KNOWLEDGE_ACCESS_CONFLICT' && error.status === 409);
  assert.equal(JSON.stringify(state), committedSettings);
  assert.deepEqual(own.knowledgeAccess, { allowedProjectIds: [shared.id] });
  assert.deepEqual(domain.readProjectKnowledgeAccess(state, own.id), { allowedProjectIds: [shared.id] });
  assert.equal(JSON.stringify(state.missions), missions);
  const configBytes = JSON.stringify(own.knowledgeAccess);
  shared.status = 'archived';
  assert.deepEqual(domain.readProjectKnowledgeAccess(state, own.id), { allowedProjectIds: [] });
  assert.equal(JSON.stringify(own.knowledgeAccess), configBytes);
  shared.status = 'active';
  assert.deepEqual(domain.readProjectKnowledgeAccess(state, own.id), { allowedProjectIds: [shared.id] });
  state.projects = state.projects.filter(item => item.id !== shared.id);
  assert.deepEqual(domain.readProjectKnowledgeAccess(state, own.id), { allowedProjectIds: [] });
  assert.equal(JSON.stringify(own.knowledgeAccess), configBytes);
  own.knowledgeAccess = { allowedProjectIds: ['../bad'] };
  const corruptBytes = JSON.stringify(state);
  assert.throws(() => domain.readProjectKnowledgeAccess(state, own.id), error => error.code === 'PROJECT_KNOWLEDGE_ACCESS_INVALID' && error.status === 409);
  assert.equal(JSON.stringify(state), corruptBytes);
  const restored = emptyState(), original = JSON.stringify(restored);
  assert.throws(() => domain.createProject(restored, { repository: 'new-knowledge-project', knowledgeAccess: { allowedProjectIds: ['not-registered'] } }),
    error => error.code === 'PROJECT_KNOWLEDGE_ACCESS_INVALID');
  assert.equal(JSON.stringify(restored), original);
});
