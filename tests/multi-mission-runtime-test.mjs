import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createMissionProjectState } from '../client-runtime/mission-project-state.mjs';
import { createMissionRuntimeScope } from '../client-runtime/mission-runtime-scope.mjs';
import { createAgentRuntime } from '../client-runtime/agent-runtime.mjs';
import { createWorkspaceManager } from '../client-runtime/workspace-manager.mjs';
import { createCommandJournal, executeCommand } from '../client-runtime/command-journal.mjs';
import { createCandidateCommands } from '../client-runtime/application/candidate-commands.mjs';
import { createAutopilotCandidateActionService } from '../client-runtime/application/autopilot-candidate-action-service.mjs';
import { createAutopilotService } from '../client-runtime/application/autopilot-service.mjs';
import { createAutopilotContextService } from '../client-runtime/application/autopilot-context-service.mjs';
import { createRuntimeProjectionService } from '../client-runtime/application/runtime-projection-service.mjs';
import { createRuntimeAdvanceService } from '../client-runtime/application/runtime-advance-service.mjs';
import { createRuntimeStatePipelineService } from '../client-runtime/application/runtime-state-pipeline-service.mjs';
import { createRuntimeLifecycleService } from '../client-runtime/application/runtime-lifecycle-service.mjs';
import { createPendingCandidateStore } from '../client-runtime/pending-candidate-store.mjs';
import { createOperatorTestQueue } from '../client-runtime/operator-test-queue.mjs';
import { createSemanticSnapshot, freezeSemanticSnapshot } from '../client-runtime/semantic-snapshot.mjs';
import { normalizeMissionTestMatrix } from '../client-runtime/test-spec.mjs';
import { normalizeOperatorLanguage } from '../client-runtime/operator-language.mjs';
import { advanceIteration, detectLoopGuard } from '../client-runtime/iteration-loop.mjs';
import { reconcileWorkflowState } from '../client-runtime/workflow-kernel.mjs';
import { ensureRoundBudgetStarted, ROUND_BUDGET_MS } from '../client-runtime/round-budget-contract.mjs';

// Real parser, Git diff, Mission views, durable journal/apply/freeze, lifecycle
// and file queue. Provider/backend results are explicit CPU port fixtures.
// These checks prove no model or GPU performance and mint no publishable evidence.
const evidenceRoot = process.env.MULTI_MISSION_RUNTIME_EVIDENCE_DIR;
if (evidenceRoot) await mkdir(path.resolve(evidenceRoot), { recursive: true });
const home = await mkdtemp(path.join(evidenceRoot ? path.resolve(evidenceRoot) : os.tmpdir(), 'multi-mission-runtime-'));
const ownSource = await readFile(new URL(import.meta.url), 'utf8');
const directSources = ['self', ...[...ownSource.matchAll(/^import .+ from '([.][.]\/[^']+)'/gm)].map(match => match[1])];
const sourceDigests = async () => Object.fromEntries(await Promise.all(directSources.map(async spec => [spec,
  createHash('sha256').update(await readFile(spec === 'self' ? new URL(import.meta.url) : new URL(spec, import.meta.url))).digest('hex')])));
const sourcesBefore = await sourceDigests();
await writeFile(path.join(home, 'sources.json'), JSON.stringify({ scope: 'test and directly imported local modules', digests: sourcesBefore }, null, 2));
const baselineCode = 'def get_inputs(): return 1\ndef run(inputs): return inputs\ndef reference(inputs): return inputs\ndef get_test_cases(): return []\ndef get_benchmark_inputs(): return []\n';
const unexpected = () => assert.fail('CPU shared-runtime fixture must not start a provider or baseline');
const visibleKeys = ['activeMissionId', 'activeProjectId', 'stage', 'patchApplied', 'agent', 'baseline', 'benchmark', 'missionPaused', 'iterationStats', 'missionBudgetMs', 'missionBudgetStartedAt', 'currentBest'];
const visible = state => Object.fromEntries(visibleKeys.map(key => [key, structuredClone(state[key])]));
const terminalReleased = task => ['completed', 'failed', 'cancelled'].includes(task.status) && task.resourceRelease?.confirmed === true;
const waitFor = async (operation, predicate, message) => {
  const end = Date.now() + 4000;
  while (Date.now() < end) {
    const result = await operation();
    if (predicate(result)) return result;
    await new Promise(resolve => setTimeout(resolve, 5));
  }
  assert.fail(message);
};

const runScenario = async ({ order, unknown = false, expired = false }) => {
  const label = order.join('-') + '-' + (unknown ? 'unknown' : 'busy') + (expired ? '-expired' : '');
  const root = path.join(home, label);
  await mkdir(root);
  const snapshotFile = path.join(root, 'state.json');
  const workspaceFor = id => path.join(root, id, 'workspace');
  const artifactsFor = id => path.join(root, id, 'artifacts');
  const domain = createMissionProjectState({ rootDir: root, workspaceDir: root, workspaceDirForMission: workspaceFor,
    missionSourceDirFor: id => path.join(root, id, 'sources') });
  const matrix = normalizeMissionTestMatrix({ environments: ['ascend-npu'], correctnessCases: 4, warmup: 3, repeats: 10, seed: 0 });
  const began = Date.now();
  const nowMs = began + 100;
  const candidates = new Map();
  const missions = [];
  for (const id of ['A', 'B', 'C']) {
    const workspace = workspaceFor(id);
    await mkdir(workspace, { recursive: true });
    const git = (...args) => execFileSync('git', args, { cwd: workspace, windowsHide: true, encoding: 'utf8' });
    git('init', '-q');
    git('config', 'core.autocrlf', 'false');
    await writeFile(path.join(workspace, 'run.py'), baselineCode);
    await writeFile(path.join(workspace, 'oracle.py'), baselineCode);
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'initial');
    const candidateCode = baselineCode + '# ' + id + ' CPU fixture candidate, no measured evidence\n';
    candidates.set(id, candidateCode);
    if (id !== 'A') await writeFile(path.join(workspace, 'run.py'), candidateCode);
    const mission = { ...domain.createMissionDomainState(id), id, projectId: 'project-' + id, title: 'CPU fixture ' + id, goal: 'reduce latency',
      repository: workspace, projectRoot: root, hardware: ['ascend-npu'], metric: 'latency_p50', executionMode: id === 'C' ? 'generate-only' : 'iterate',
      implementation: normalizeOperatorLanguage('pytorch-python'), testMatrix: structuredClone(matrix), stage: 'diagnosis', patchApplied: false,
      candidateEvaluations: [], knowledgeDrafts: [], failureRecords: [], publishedAssets: [], runtimeEvents: [], auditEvents: [], runHistory: [],
      missionPaused: id === 'A', missionBudgetMs: 2_400_000, missionBudgetStartedAt: new Date(began).toISOString(),
      baseline: { status: id === 'B' ? 'complete' : 'missing', kind: 'pytorch_reference', materializer: { status: 'completed', result: { runPy: baselineCode } } },
      benchmark: { status: 'idle' }, currentBest: { candidateId: null, status: 'empty' },
      sourcePolicy: { sourceFiles: [{ path: 'run.py', role: 'entrypoint' }, { path: 'oracle.py', role: 'oracle' }] },
      iterationStats: { round: 0, totalRounds: 0, loopStatus: id === 'A' ? 'idle' : 'running' },
      agent: { missionId: id, runtimeKind: 'claude-code', runId: id === 'A' ? null : 'provider-' + id, status: id === 'A' ? 'idle' : 'running',
        startedAt: new Date(began).toISOString(), budgetMs: ROUND_BUDGET_MS, messages: [], artifacts: [], currentAction: null } };
    mission.semanticSnapshot = freezeSemanticSnapshot(createSemanticSnapshot({ mission, semanticDraft: { operator: 'identity',
      inputs: [{ name: 'x', dtype: 'float32', shape: [1] }], outputs: [{ name: 'y', dtype: 'float32', shape: [1] }], math: { formula: 'y=x' } } }));
    const view = { ...mission, activeMissionId: id };
    ensureRoundBudgetStarted(view, { nowMs: expired && id !== 'A' ? began - ROUND_BUDGET_MS - 1000 : began });
    mission.iterationStats = view.iterationStats;
    missions.push(mission);
  }
  const a = missions.find(item => item.id === 'A');
  const initial = { ...structuredClone(a), activeMissionId: 'A', activeProjectId: a.projectId, stateVersion: 1, commandJournalSeq: 0,
    missions: [a, ...order.map(id => missions.find(item => item.id === id))], tracePending: [] };
  domain.projectActiveMission(initial);
  const before = structuredClone(initial);
  const saved = [];
  const loadState = async () => JSON.parse(await readFile(snapshotFile, 'utf8'));
  const persistState = async value => {
    const next = structuredClone(domain.projectActiveMission(value));
    next.stateVersion = Number(value.stateVersion || 0) + 1;
    assert.equal(next.activeMissionId, 'A', 'every journal/lifecycle save persists the global selection');
    assert.deepEqual(visible(next), visible(before), 'background Mission persistence preserves A runtime');
    saved.push(structuredClone(next));
    await writeFile(snapshotFile, JSON.stringify(next, null, 2));
    return structuredClone(next);
  };
  const scope = createMissionRuntimeScope({ missionState: domain, persistState });
  const counters = { probe: 0, benchmarkProjection: 0, benchmarkObservation: 0, adoption: 0, candidateTests: 0, candidateBackendSubmit: 0, candidateBackendPoll: 0, holderSubmit: 0, holderPoll: 0, slowEffectSawCommittedCandidates: 0, releaseSettlements: 0 };
  let releaseSubmit;
  const submitGate = new Promise(resolve => { releaseSubmit = resolve; });
  let holderReleased = false;
  let candidateReleased = false;
  const candidateSnapshot = () => ({ taskId: 'CPU-B-candidate', status: candidateReleased ? 'completed' : 'running',
    resourceRelease: { confirmed: candidateReleased, status: candidateReleased ? 'confirmed' : 'active' },
    // Explicit CPU queue-release port fixture, never correctness/performance evidence.
    result: candidateReleased ? { environment: { liveHardware: false, publishable: false }, fixture: 'CPU candidate queue release only' } : null });
  const holderPayload = { requestId: 'CPU-shared-holder', missionId: 'holder', operator: 'cpu-occupancy',
    candidate: { digest: 'sha256:' + '1'.repeat(64) }, matrix: { environments: ['CPU'] } };
  const holderSnapshot = () => ({ taskId: 'CPU-holder', status: holderReleased ? 'completed' : 'running',
    resourceRelease: { confirmed: holderReleased, status: holderReleased ? 'confirmed' : 'active' },
    result: holderReleased ? { environment: { liveHardware: false, publishable: false }, fixture: 'CPU queue occupancy only' } : null });
  const queue = createOperatorTestQueue({ filePath: path.join(root, 'queue.jsonl'), ioTimeoutMs: 5000, taskTimeoutMs: 60_000,
    serviceClient: {
      submit: async payload => {
        if (payload.requestId !== holderPayload.requestId) {
          assert.equal(payload.requestId, 'CPU-B-candidate');
          assert.equal(payload.missionId, 'B');
          assert.equal(holderReleased, true, 'candidate backend starts only after original shared owner released');
          counters.candidateBackendSubmit++;
          return candidateSnapshot();
        }
        counters.holderSubmit++;
        // The slow CPU port reads disk while held. All Mission observations
        // must already be committed before the queue starts this effect.
        const committed = await loadState();
        assert.equal(committed.activeMissionId, 'A');
        for (const id of ['B', 'C']) {
          const owner = committed.missions.find(item => item.id === id);
          assert.equal(owner.stage, 'candidate', 'all observations commit before slow queue I/O');
          assert.equal(owner.candidateEvaluations.length, 1);
          assert.equal(owner.agent.candidateValidation.passed, true);
          assert.equal(owner.patchApplied, false);
        }
        counters.slowEffectSawCommittedCandidates++;
        await submitGate;
        if (unknown) throw Object.assign(new Error('CPU fixture lost submit outcome'), { code: 'CPU_SUBMIT_UNKNOWN' });
        return holderSnapshot();
      },
      get: async id => {
        if (id === 'CPU-holder') { counters.holderPoll++; return holderSnapshot(); }
        assert.equal(id, 'CPU-B-candidate');
        counters.candidateBackendPoll++;
        return candidateSnapshot();
      },
      findByRequestId: async requestId => requestId === holderPayload.requestId ? holderSnapshot()
        : requestId === 'CPU-B-candidate' ? candidateSnapshot() : null,
      cancel: unexpected,
    } });
  const runtime = createAgentRuntime({ mode: 'claude-code', claudeClient: {
    describe: async () => ({ installed: true, loggedIn: true, version: 'CPU-fixture' }),
    readRun: async runId => {
      const id = runId.split('-').at(-1);
      assert.ok(['B', 'C'].includes(id));
      return { runId, missionId: id, threadId: 'CPU-session-' + id, workspace: workspaceFor(id), status: 'completed', resourceRelease: { confirmed: true, status: 'confirmed' } };
    },
    readEvents: async runId => {
      const id = runId.split('-').at(-1);
      return [{ item: { type: 'agent_message', text: JSON.stringify({ summary: 'CPU candidate ' + id, candidates: [{ id: 'candidate-' + id, files: 'run.py', title: 'candidate ' + id }],
        recommendedCandidate: 'candidate-' + id, nextAction: { id: 'apply-' + id, type: 'candidate.plan', title: 'apply', risk: 'low' } }) } }];
    }, eventText: event => event.item?.text || '', startRun: unexpected,
  } });
  const journal = createCommandJournal({ filePath: path.join(root, 'journal.jsonl') });
  const store = createPendingCandidateStore({ artifactDirForMission: artifactsFor });
  const registry = createCandidateCommands({ agentRuntime: runtime, workspaceManager: createWorkspaceManager(), ensureMissionWorkspace: async id => workspaceFor(id),
    isManagedWorkspaceRuntimeMode: () => true, path, rootDir: root, artifactDirForMission: artifactsFor, mkdir, writeFile,
    createWorkspaceCheckpoint: async id => ({ id: 'checkpoint-' + id }), freezePendingCandidate: store.freeze,
    addAuditEvent: () => {}, appendRuntimeEvent: (state, type, payload) => state.runtimeEvents.push({ type, missionId: state.activeMissionId, payload }) });
  const candidateActionService = createAutopilotCandidateActionService({ executeCommand, journal, saveState: scope.persist, registry });
  const validationService = { startCandidateTest: async ({ state, mission }) => {
    assert.equal(mission.id, 'B', 'generate-only never submits tests');
    counters.candidateTests++;
    const task = await queue.submit({ requestId: 'CPU-B-candidate', missionId: 'B', operator: 'CPU candidate test port',
      candidate: { digest: state.candidateEvaluations[0].patchDigest }, matrix: { environments: ['CPU'] } });
    state.benchmark = { status: 'running', purpose: 'candidate', testTaskId: task.taskId };
    state.agent.currentAction = null;
    return scope.persist(state);
  } };
  const iteration = { startBaseline: unexpected, startMainRound: unexpected, startResearch: unexpected, now: () => nowMs };
  const autopilot = createAutopilotService({ contextService: createAutopilotContextService({ isFixedOperatorMission: () => false, selectCandidate: state => state.candidateEvaluations[0] }),
    isFixedOperatorMission: () => false, isStrictZeroSourceMission: () => false, runtimeMode: () => 'claude-code', candidateActionService,
    candidateBaselineService: { advance: unexpected }, validationService, iteration });
  const runtimeAdvance = createRuntimeAdvanceService({ autopilot, advanceIteration, iteration,
    detectGuard: state => detectLoopGuard(state, { nowMs }), reconcileWorkflowState,
    releaseResources: async state => {
      // The real projection already observed provider exit. The budget path
      // still asks its release port because awaiting_action is a runtime owner.
      // This settlement port must not synthesize exit or start another effect.
      assert.ok(['B', 'C'].includes(state.activeMissionId));
      assert.equal(state.agent.resourceRelease?.confirmed, true);
      assert.equal(state.agent.runId, 'provider-' + state.activeMissionId);
      counters.releaseSettlements++;
    } });
  const pipeline = createRuntimeStatePipelineService({
    maintenance: { advance: ({ state }) => { counters.probe++; return { state, changed: false }; } }, migrateState: () => ({ changed: false }), projectBaselineFailure: () => false,
    runtimeProjection: createRuntimeProjectionService({ reconcileWorkflowState, projectState: runtime.projectState }), processTests: options => queue.dispatch(options),
    canUseTestResources: async () => !(await queue.readTasks()).some(task => !terminalReleased(task)),
    benchmarkProjection: { project: async ({ state, allowCollection = true }) => {
      if (allowCollection) counters.benchmarkProjection++;
      else counters.benchmarkObservation++;
      return { state, changed: false };
    } },
    repositoryAdoption: { adopt: async ({ state }) => { counters.adoption++; return { state, changed: false }; } }, runtimeAdvance });
  const boot = () => createRuntimeLifecycleService({ readState: loadState, persistState, describeRuntime: runtime.describe, pipeline, missionScope: scope });
  const assertClocks = state => {
    for (const id of ['A', 'B', 'C']) {
      const original = before.missions.find(mission => mission.id === id), current = state.missions.find(mission => mission.id === id);
      for (const field of ['missionBudgetMs', 'missionBudgetStartedAt']) assert.equal(current[field], original[field], id + ' preserves ' + field);
      for (const field of ['roundId', 'roundNumber', 'startedAt', 'deadlineAt', 'budgetMs']) assert.equal(current.iterationStats.roundBudget[field], original.iterationStats.roundBudget[field], id + ' preserves original ' + field);
      assert.equal(current.agent.runId, original.agent.runId);
      assert.equal(current.agent.startedAt, original.agent.startedAt);
      assert.equal(current.agent.budgetMs, original.agent.budgetMs);
      assert.equal(current.iterationStats.round, 0, 'projection cannot fabricate a finished evidence round');
    }
  };
  try {
    await writeFile(path.join(root, 'before.json'), JSON.stringify(before, null, 2));
    await persistState(initial);
    const holder = await queue.submit(holderPayload);
    assert.equal(holder.status, 'waiting');
    let busy = await boot().advance();
    if (expired) {
      assert.equal((await queue.readTask(holder.taskId)).status, 'waiting');
      assert.equal(counters.holderSubmit, 0, 'all expired/paused Missions cannot start an uncommitted waiting task');
      releaseSubmit();
    } else {
      await waitFor(async () => counters.slowEffectSawCommittedCandidates, count => count === 1, 'CPU slow effect never entered');
      releaseSubmit();
      await waitFor(() => queue.readTask(holder.taskId), task => task.status === (unknown ? 'quarantined' : 'running'), 'holder claim did not settle');
    }
    for (let restart = 0; restart < 2; restart++) busy = await boot().advance();
    assert.deepEqual(visible(busy), visible(before));
    assertClocks(busy);
    for (const id of ['B', 'C']) {
      const owner = busy.missions.find(item => item.id === id);
      assert.equal(owner.candidateEvaluations[0].sourceRunId, 'provider-' + id);
      assert.match(owner.candidateEvaluations[0].patchDigest, /^sha256:[a-f0-9]{64}$/);
      assert.equal(owner.agent.candidateValidation.passed, true);
      assert.equal(owner.patchApplied, id === 'B' && !expired, 'only the admitted/released iterate candidate may apply while device resources are held');
      assert.equal(owner.iterationStats.pendingValidation, undefined, 'busy ownership still prevents generate-only freezing');
      assert.equal(owner.benchmark.status, 'idle', 'CPU patch application admits no candidate test');
      if (id === 'B' && !expired) {
        assert.equal(owner.stage, 'validation');
        assert.equal(owner.agent.currentAction.type, 'test.plan');
        assert.equal(owner.agent.resourceRelease.confirmed, true);
      }
    }
    assert.deepEqual({ probe: counters.probe, benchmarkProjection: counters.benchmarkProjection, adoption: counters.adoption, candidateTests: counters.candidateTests },
      { probe: 0, benchmarkProjection: 0, adoption: 0, candidateTests: 0 }, 'busy/unknown ownership prevents device and new-work ports');
    const busyEntries = await journal.readAll();
    assert.equal(busyEntries.length, expired ? 0 : 1, 'busy/unknown holder allows exactly one CPU apply; expired clocks allow none');
    if (!expired) {
      const entry = busyEntries[0], b = busy.missions.find(item => item.id === 'B');
      assert.equal(entry.missionId, 'B');
      assert.equal(entry.type, 'apply-patch');
      assert.equal(entry.scope, 'mission-runtime');
      assert.equal(entry.status, 'applied');
      assert.equal(entry.effectStarted, true);
      assert.equal(entry.payload.candidateId, b.appliedCandidateId);
      assert.equal(entry.payload.sourceRunId, 'provider-B');
      assert.equal(entry.payload.digest, b.candidateEvaluations[0].patchDigest);
      assert.equal(entry.payload.pendingValidation, null, 'iterate CPU apply is not generate-only freezing');
    }
    assert.equal(counters.candidateBackendSubmit, 0, 'no candidate backend execution while original owner is busy/unknown');
    assert.ok(counters.benchmarkObservation > 0, 'busy Missions retain read-only benchmark observation with collection disabled');
    const gatedCounters = structuredClone(counters);
    await writeFile(path.join(root, 'busy.json'), JSON.stringify(busy, null, 2));
    if (expired) {
      for (const id of ['B', 'C']) {
        const owner = busy.missions.find(item => item.id === id);
        assert.equal(owner.iterationStats.loopStatus, 'needs_human');
        assert.equal(owner.iterationStats.loopStatusReason, 'round_budget');
        assert.equal(owner.iterationStats.roundBudget.status, 'expired');
      }
    }
    holderReleased = true;
    if (expired) {
      const cancelled = await queue.cancel(holder.taskId);
      assert.equal(cancelled.status, 'cancelled');
      assert.equal(cancelled.resourceRelease.confirmed, true, 'unstarted waiting owner releases without backend I/O');
      assert.equal(counters.holderSubmit, 0);
    } else {
      await waitFor(() => queue.process(), task => task?.taskId === holder.taskId && terminalReleased(task), 'CPU holder release did not settle');
    }
    let released = await boot().advance();
    assertClocks(released);
    assert.deepEqual(visible(released), visible(before));
    const b = released.missions.find(item => item.id === 'B'), c = released.missions.find(item => item.id === 'C');
    if (expired) {
      assert.equal(b.patchApplied, false); assert.equal(c.patchApplied, false);
      assert.equal((await journal.readAll()).length, 0, 'expired original clocks cannot admit effects after queue release');
      assert.equal(counters.candidateTests, 0);
    } else {
      assert.equal(b.patchApplied, true);
      assert.equal(b.appliedCandidateId, busy.missions.find(item => item.id === 'B').candidateEvaluations[0].id);
      assert.equal(b.stage, 'validation'); assert.equal(b.baseline.status, 'complete');
      assert.equal(b.agent.currentAction, null, 'already applied B immediately submits once after owner release');
      assert.equal(b.benchmark.status, 'running');
      assert.equal(counters.candidateTests, 1);
      const candidateTask = (await queue.readTasks()).find(task => task.payload.requestId === 'CPU-B-candidate');
      assert.ok(candidateTask, 'candidate submits through the same durable CPU queue');
      if (order[0] === 'B') {
        assert.equal(c.patchApplied, false, 'C generate-only remains deferred behind the newly admitted B test');
        assert.equal(c.iterationStats.pendingValidation, undefined);
      }
      // Exercise dispatch and terminal release through the original queue. A
      // completed CPU occupancy fixture has no correctness/performance verdict.
      released = await boot().advance();
      await waitFor(() => queue.readTask(candidateTask.taskId), task => task.status === 'running', 'CPU candidate dispatch did not settle');
      assert.equal(counters.candidateBackendSubmit, 1);
      const heldCandidateCounters = structuredClone(counters);
      const entriesWhileCandidateHeld = (await journal.readAll()).length;
      for (let restart = 0; restart < 2; restart++) {
        released = await boot().advance();
        assertClocks(released);
        assert.deepEqual(visible(released), visible(before));
        if (order[0] === 'B') {
          const deferred = released.missions.find(item => item.id === 'C');
          assert.equal(deferred.patchApplied, false);
          assert.equal(deferred.iterationStats.pendingValidation, undefined, 'restart cannot freeze C while candidate owner still holds the queue');
        }
      }
      for (const name of ['probe', 'benchmarkProjection', 'adoption', 'candidateTests', 'candidateBackendSubmit'])
        assert.equal(counters[name], heldCandidateCounters[name], 'busy candidate owner defers ' + name);
      assert.equal((await journal.readAll()).length, entriesWhileCandidateHeld, 'busy candidate owner adds no apply/freeze entry');
      candidateReleased = true;
      await waitFor(() => queue.process(), task => task?.taskId === candidateTask.taskId && terminalReleased(task), 'CPU candidate terminal release did not settle');
      const candidateTerminal = await queue.readTask(candidateTask.taskId);
      assert.equal(candidateTerminal.result.environment.liveHardware, false);
      assert.equal(candidateTerminal.result.environment.publishable, false);
      assert.equal(candidateTerminal.result.fixture, 'CPU candidate queue release only');
      assert.equal(candidateTerminal.result.correctness, undefined);
      assert.equal(candidateTerminal.result.benchmark, undefined);
      released = await boot().advance();
      assertClocks(released);
      assert.deepEqual(visible(released), visible(before));
      const finalB = released.missions.find(item => item.id === 'B'), finalC = released.missions.find(item => item.id === 'C');
      assert.equal(finalB.appliedCandidateId, finalC.iterationStats.pendingValidation.candidateId, 'normalized IDs can coincide; Mission scope separates command owners');
      assert.equal(finalC.patchApplied, true);
      assert.equal(finalC.iterationStats.pendingValidation.status, 'awaiting_backend');
      assert.equal(finalC.iterationStats.pendingValidation.missionId, 'C');
      assert.equal(finalC.iterationStats.pendingValidation.sourceRunId, 'provider-C');
      assert.equal(finalC.missionPaused, true); assert.equal(finalC.baseline.status, 'missing');
      assert.equal(finalC.benchmark.status, 'idle');
      const bundle = await store.read(finalC.iterationStats.pendingValidation);
      assert.equal(Buffer.from(bundle.files.find(file => file.path === 'run.py').content, 'base64').toString('utf8'), candidates.get('C'));
      const entries = await journal.readAll();
      assert.equal(entries.length, 2);
      assert.deepEqual(new Set(entries.map(entry => entry.missionId)), new Set(['B', 'C']));
      assert.ok(entries.every(entry => entry.type === 'apply-patch' && entry.scope === 'mission-runtime' && entry.status === 'applied' && entry.effectStarted));
      const frozen = structuredClone(finalC.iterationStats.pendingValidation);
      for (let restart = 0; restart < 3; restart++) {
        released = await boot().advance();
        assert.deepEqual(released.missions.find(item => item.id === 'C').iterationStats.pendingValidation, frozen);
        assertClocks(released);
        assert.deepEqual(visible(released), visible(before));
      }
      assert.equal(counters.candidateTests, 1, 'CPU test port is submitted once after apply and restart');
      assert.equal(counters.candidateBackendSubmit, 1, 'CPU backend dispatch remains exactly once');
      assert.equal((await journal.readAll()).length, 2, 'restart does not reapply/refreeze');
      const finalTasks = await queue.readTasks();
      assert.equal(finalTasks.length, 2, 'holder plus one CPU candidate request; generate-only adds none');
      assert.ok(finalTasks.every(terminalReleased), 'both original CPU queue owners retain terminal release');

    }
    await writeFile(path.join(root, 'after.json'), JSON.stringify(released, null, 2));
    await writeFile(path.join(root, 'saves.json'), JSON.stringify(saved, null, 2));
    const report = { label, order, unknown, expired, elapsedMs: Date.now() - began, counters, gatedCounters, journal: await journal.readAll(), queue: await queue.readTasks(),
      checks: ['selected A isolation', 'original Mission/Agent/round clocks',
        expired ? 'expired/paused Missions cannot start waiting queue owner' : 'durable observations before slow CPU I/O',
        expired ? 'waiting queue gate and unstarted cancellation' : unknown ? 'unknown/reconciled queue gate' : 'waiting/running queue gate',
        expired ? 'expired clocks reject effects after release' : 'busy CPU apply without test/freeze',
        ...(expired ? [] : ['serialized CPU candidate terminal release', 'real apply/freeze and restart idempotency'])], liveModel: false, liveHardware: false, publishable: false };
    await writeFile(path.join(root, 'report.json'), JSON.stringify(report, null, 2));
    console.log('PASS ' + label + ': parser/Git projection, scoped journal, queue occupancy, clocks, release/restart; no model/GPU evidence');
    return report;
  } finally {
    releaseSubmit();
    await queue.dispose();
  }
};

try {
  const reports = [];
  const selectedCase = process.env.MULTI_MISSION_RUNTIME_CASE || 'all';
  assert.ok(['all', 'expired'].includes(selectedCase), 'unknown targeted fixture case');
  if (selectedCase === 'all') {
    for (const order of [['B', 'C'], ['C', 'B']]) reports.push(await runScenario({ order }));
    reports.push(await runScenario({ order: ['B', 'C'], unknown: true }));
  }
  reports.push(await runScenario({ order: ['C', 'B'], expired: true }));
  assert.deepEqual(await sourceDigests(), sourcesBefore, 'tested direct sources must remain unchanged during the run');
  await writeFile(path.join(home, 'summary.json'), JSON.stringify({ reports: reports.map(({ label, elapsedMs, counters, gatedCounters, checks }) => ({ label, elapsedMs, counters, gatedCounters, checks })),
    liveModel: false, liveHardware: false, publishable: false }, null, 2));
  console.log('[multi-mission-runtime] ' + reports.length + ' real CPU composition scenarios passed' + (evidenceRoot ? '; evidence ' + home : ''));
} finally {
  if (!evidenceRoot) {
    assert.ok(path.resolve(home).startsWith(path.resolve(os.tmpdir()) + path.sep));
    await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}

