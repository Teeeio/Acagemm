import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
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
import { createCandidateValidationService } from '../client-runtime/application/candidate-validation-service.mjs';
import { createPendingCandidateStore } from '../client-runtime/pending-candidate-store.mjs';
import { createSemanticSnapshot, freezeSemanticSnapshot } from '../client-runtime/semantic-snapshot.mjs';
import { normalizeMissionTestMatrix } from '../client-runtime/test-spec.mjs';
import { normalizeOperatorLanguage } from '../client-runtime/operator-language.mjs';
import { advanceIteration, detectLoopGuard } from '../client-runtime/iteration-loop.mjs';
import { reconcileWorkflowState } from '../client-runtime/workflow-kernel.mjs';
import { ensureRoundBudgetStarted, ROUND_BUDGET_MS } from '../client-runtime/round-budget-contract.mjs';

// Real Git, journal, source freezing, disk restart, orchestration and export.
// Provider completion is a fixture, not evidence of a live model/GPU run.
const home = await mkdtemp(path.join(os.tmpdir(), 'generation-only-lifecycle-'));
const workspace = path.join(home, 'workspace');
const artifacts = path.join(home, 'artifacts');
const snapshotFile = path.join(home, 'state.json');
const unexpected = () => { throw new Error('generation-only must not dispatch hardware or a second Agent'); };
try {
  await mkdir(workspace);
  const git = (...args) => execFileSync('git', args, { cwd: workspace, windowsHide: true, encoding: 'utf8' });
  git('init', '-q');
  const baselineCode = 'def get_inputs(): return 1\ndef run(inputs): return inputs\ndef reference(inputs): return inputs\ndef get_test_cases(): return []\ndef get_benchmark_inputs(): return []\n';
  await writeFile(path.join(workspace, 'run.py'), baselineCode);
  await writeFile(path.join(workspace, 'oracle.py'), baselineCode);
  git('add', '.');
  git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', 'initial');
  const candidateCode = `${baselineCode}# changed candidate awaiting real tests\n`;
  await writeFile(path.join(workspace, 'run.py'), candidateCode);
  const testMatrix = normalizeMissionTestMatrix({ environments: ['ascend-npu'], correctnessCases: 4, warmup: 3, repeats: 10, seed: 0 });
  const mission = { id: 'mission', title: 'device-independent generation', goal: 'reduce latency', repository: workspace, projectRoot: home,
    status: 'running', hardware: ['ascend-npu'], metric: 'latency_p50', executionMode: 'generate-only', testMatrix,
    implementation: normalizeOperatorLanguage('pytorch-python'), sourcePolicy: { sourceFiles: [{ path: 'run.py', role: 'entrypoint' }, { path: 'oracle.py', role: 'oracle' }] } };
  mission.semanticSnapshot = freezeSemanticSnapshot(createSemanticSnapshot({ mission, semanticDraft: { operator: 'identity', inputs: [{ name: 'x', dtype: 'float32', shape: [1] }], outputs: [{ name: 'y', dtype: 'float32', shape: [1] }], math: { formula: 'y=x' } } }));
  const state = { stateVersion: 1, activeMissionId: mission.id, missions: [mission], stage: 'diagnosis', testMatrix, semanticSnapshot: mission.semanticSnapshot,
    baseline: { status: 'missing', kind: 'pytorch_reference', materializer: { status: 'completed', result: { runPy: baselineCode } } }, benchmark: { status: 'idle' },
    candidateEvaluations: [], runtimeEvents: [], runHistory: [], tokenUsage: { runs: {} }, iterationStats: { round: 0, loopStatus: 'running' }, patchApplied: false,
    agent: { runtimeKind: 'claude-code', missionId: 'mission', runId: 'fixture_run', status: 'running', startedAt: new Date().toISOString(), messages: [], artifacts: [] } };
  ensureRoundBudgetStarted(state);
  const originalDeadline = state.iterationStats.roundBudget.deadlineAt;
  const runtime = createAgentRuntime({ mode: 'claude-code', claudeClient: {
    describe: async () => ({ installed: true, loggedIn: true, version: 'fixture' }),
    readRun: async () => ({ runId: 'fixture_run', missionId: 'mission', threadId: 'fixture_session', workspace, status: 'completed', resourceRelease: { confirmed: true, status: 'confirmed' } }),
    readEvents: async () => [{ item: { type: 'agent_message', text: JSON.stringify({ summary: 'candidate ready', candidates: [{ id: 'candidate-1', files: 'run.py', title: 'candidate' }], recommendedCandidate: 'candidate-1', nextAction: { id: 'apply', type: 'candidate.plan', title: 'apply', risk: 'low' } }) } }],
    eventText: event => event.item?.text || '',
  } });
  const loadState = async () => JSON.parse(await readFile(snapshotFile, 'utf8'));
  const persistState = async value => { const next = { ...value, stateVersion: Number(value.stateVersion || 0) + 1 }; await writeFile(snapshotFile, JSON.stringify(next)); return next; };
  const store = createPendingCandidateStore({ artifactDirForMission: () => artifacts });
  const journal = createCommandJournal({ filePath: path.join(home, 'journal.jsonl') });
  const registry = createCandidateCommands({ agentRuntime: runtime, workspaceManager: createWorkspaceManager(), ensureMissionWorkspace: async () => workspace,
    isManagedWorkspaceRuntimeMode: () => true, path, rootDir: home, artifactDirForMission: () => artifacts, mkdir, writeFile,
    createWorkspaceCheckpoint: async () => ({ id: 'original-checkpoint' }), freezePendingCandidate: store.freeze,
    addAuditEvent: () => {}, appendRuntimeEvent: (value, type, payload) => (value.runtimeEvents ||= []).push({ type, payload }) });
  const candidateActionService = createAutopilotCandidateActionService({ executeCommand, journal, saveState: persistState, registry });
  const autopilot = createAutopilotService({ contextService: createAutopilotContextService({ isFixedOperatorMission: () => false, selectCandidate: value => value.candidateEvaluations[0] }),
    isFixedOperatorMission: () => false, isStrictZeroSourceMission: () => false, runtimeMode: () => 'claude-code', candidateActionService,
    candidateBaselineService: { advance: unexpected }, validationService: { startCandidateTest: unexpected }, iteration: { startBaseline: unexpected, startMainRound: unexpected } });
  const runtimeAdvance = createRuntimeAdvanceService({ autopilot, advanceIteration, iteration: { startBaseline: unexpected, startMainRound: unexpected }, reconcileWorkflowState });
  const pipeline = createRuntimeStatePipelineService({ maintenance: { advance: ({ state }) => ({ state, changed: false }) }, migrateState: () => ({ changed: false }), projectBaselineFailure: () => false,
    processTests: async () => {}, runtimeProjection: createRuntimeProjectionService({ reconcileWorkflowState, projectState: runtime.projectState }),
    benchmarkProjection: { project: async ({ state }) => ({ state, changed: false }) }, repositoryAdoption: { adopt: async ({ state }) => ({ state, changed: false }) }, runtimeAdvance });
  const boot = () => createRuntimeLifecycleService({ readState: loadState, persistState, describeRuntime: runtime.describe, pipeline });
  await persistState(state);
  const frozen = await boot().advance();
  assert.equal(frozen.iterationStats.pendingValidation?.status, 'awaiting_backend');
  assert.equal(frozen.missionPaused, true);
  assert.equal(frozen.baseline.status, 'missing');
  assert.equal(frozen.benchmark.status, 'idle');
  assert.notEqual(frozen.stage, 'published');
  assert.equal(frozen.iterationStats.roundBudget.deadlineAt, originalDeadline);
  const pending = structuredClone(frozen.iterationStats.pendingValidation);
  const bundle = await store.read(pending);
  const entries = (await journal.readAll()).length;
  for (let tick = 0; tick < 3; tick++) {
    const reloaded = await boot().advance();
    assert.deepEqual(reloaded.iterationStats.pendingValidation, pending);
    assert.notEqual(reloaded.stage, 'published');
  }
  assert.equal((await journal.readAll()).length, entries, 'restarts do not freeze or submit again');
  // Same Mission: V1's immutable queue task is still active while V2 freezes.
  // Exercise the actual command, store and journal, not an autopilot port stub.
  const directedJournal = createCommandJournal({ filePath: path.join(home, 'directed-journal.jsonl') });
  const directed = structuredClone(frozen);
  directed.missions[0].iterationPolicy = { kind: 'agent-directed-v1', scheduling: 'async', maxInFlight: 2 };
  directed.missionPaused = directed.missions[0].missionPaused = false;
  directed.stage = 'candidate'; directed.patchApplied = false;
  directed.agent = { ...directed.agent, runId: 'fixture_run_2', status: 'completed',
    resourceRelease: { confirmed: true }, currentAction: { type: 'candidate.plan', risk: 'low' } };
  directed.candidateEvaluations = [{ ...directed.candidateEvaluations[0], sourceRunId: 'fixture_run_2' }];
  directed.iterationStats.pendingValidation = null;
  directed.iterationStats.loopStatus = 'running';
  directed.iterationStats.candidateRuns = [{ sourceRunId: pending.sourceRunId, manifestDigest: pending.manifestDigest,
    benchmark: { status: 'running', testTaskId: 'original-v1-task', resourceRelease: { confirmed: false, status: 'active' } } }];
  const originalTask = structuredClone(directed.iterationStats.candidateRuns[0]);
  const directedFrozen = await executeCommand({ state: directed, journal: directedJournal, registry, type: 'apply-patch',
    body: { candidate: directed.candidateEvaluations[0].id }, saveState: async value => value });
  assert.equal(directedFrozen.state.iterationStats.candidateRuns.length, 2);
  assert.deepEqual(directedFrozen.state.iterationStats.candidateRuns[0], originalTask);
  const v2 = directedFrozen.state.iterationStats.candidateRuns[1];
  assert.equal(v2.sourceRunId, 'fixture_run_2');
  assert.equal((await store.read(v2.frozenCandidate)).manifest.sourceRunId, 'fixture_run_2');
  assert.equal(directedFrozen.state.missionPaused, false);
  assert.match(v2.candidate.artifacts.patch, /candidate-generations/);
  const replayedFreeze = await executeCommand({ state: directedFrozen.state, journal: directedJournal, registry, type: 'apply-patch',
    body: { candidate: directed.candidateEvaluations[0].id }, saveState: async value => value });
  assert.equal(replayedFreeze.status, 'skipped_idempotent');
  assert.equal(replayedFreeze.state.iterationStats.candidateRuns.length, 2);
  const unsafeFreeze = structuredClone(directed);
  unsafeFreeze.iterationStats.candidateRuns[0].benchmark.resourceRelease = { confirmed: false, status: 'pending' };
  await assert.rejects(registry['apply-patch'].prepare({ state: unsafeFreeze, body: { candidate: unsafeFreeze.candidateEvaluations[0].id } }),
    { code: 'MISSION_RESOURCE_RELEASE_PENDING' });
  console.log('PASS same-Mission actual freeze/store/journal while original test remains active; cancellation release still blocks');
  // Export must survive mutable workspace changes and cannot mint evidence.
  await writeFile(path.join(workspace, 'run.py'), '# later unrelated workspace edit\n');
  const exportService = createCandidateValidationService({ loadState, persistState: unexpected, executeCommand: unexpected, journal, registry,
    guardSupportedRuntimeAction: unexpected, guardWorkflowTransition: unexpected, readPendingCandidate: store.read });
  assert.deepEqual((await exportService.getPendingCandidate(mission.id)).bundle, bundle);
  const expired = await loadState();
  const began = Date.now() - ROUND_BUDGET_MS - 1000;
  expired.iterationStats.roundBudget.startedAt = new Date(began).toISOString();
  expired.iterationStats.roundBudget.deadlineAt = new Date(began + ROUND_BUDGET_MS).toISOString();
  await persistState(expired);
  const afterBudget = await boot().advance();
  assert.deepEqual(afterBudget.iterationStats.pendingValidation, pending);
  assert.notEqual(afterBudget.stage, 'published');
  assert.notEqual(afterBudget.iterationStats.loopStatus, 'completed');
  assert.equal(afterBudget.iterationStats.roundBudget.deadlineAt, expired.iterationStats.roundBudget.deadlineAt);
  assert.equal((await journal.readAll()).length, entries);
  // Exercise the real production dispatch order and persisted restart. This is
  // the trusted Provider failure projection, not a model-text classification test.
  for (const executionMode of ['iterate', 'generate-only']) {
    const denied = structuredClone(state);
    denied.missions[0].executionMode = executionMode;
    denied.missions[0].testScenario = { iterationPolicy: { maxGenerationAttempts: 3 } };
    denied.candidateEvaluations = [];
    denied.agent = { ...denied.agent, status: 'failed', runId: `denied-${executionMode}`,
      resourceRelease: { confirmed: false, status: 'pending' },
      primaryFailure: { code: 'CLAUDE_TOOL_PERMISSION_DENIED', retryable: false, detail: 'Provider denied Write.' },
      candidateValidation: { passed: false, code: 'CLAUDE_CANDIDATE_DIFF_EMPTY' }, currentAction: null };
    const beganAt = Date.now();
    denied.missionBudgetMs = 180000;
    denied.missionBudgetStartedAt = new Date(beganAt).toISOString();
    let nowMs = beganAt + 1000;
    const denialAdvance = createRuntimeAdvanceService({ autopilot: { advance: unexpected }, advanceIteration,
      iteration: { startBaseline: unexpected, startMainRound: unexpected, startResearch: unexpected, now: () => nowMs },
      detectGuard: value => detectLoopGuard(value, { nowMs }), reconcileWorkflowState });
    await persistState(denied);
    const waiting = await denialAdvance.advance({ state: await loadState() });
    assert.equal(waiting.actions.iteration, 'resource_release_pending');
    assert.equal(waiting.changed, false);
    assert.equal(waiting.state.iterationStats.generationAttempts, undefined);
    waiting.state.agent.resourceRelease = { confirmed: true, status: 'confirmed' };
    const released = await persistState(waiting.state);
    assert.equal(denialAdvance.canStartNewWork(released), false, 'deny before autopilot can submit work');
    const stoppedByDenial = await denialAdvance.advance({ state: await loadState() });
    assert.equal(stoppedByDenial.actions.autopilot, 'none');
    assert.equal(stoppedByDenial.actions.iteration, 'needs_human');
    assert.equal(stoppedByDenial.state.agent.status, 'failed');
    assert.equal(stoppedByDenial.state.missionPaused, true);
    assert.equal(stoppedByDenial.state.iterationStats.loopStatus, 'needs_human');
    assert.match(stoppedByDenial.state.iterationStats.loopStatusReason, /CLAUDE_TOOL_PERMISSION_DENIED/);
    assert.deepEqual(stoppedByDenial.state.candidateEvaluations, []);
    assert.equal(stoppedByDenial.state.iterationStats.generationAttempts, executionMode === 'generate-only' ? 1 : undefined);
    await persistState(stoppedByDenial.state);
    for (const elapsed of [2000, 180001, ROUND_BUDGET_MS + 1000]) {
      nowMs = beganAt + elapsed;
      const disk = await loadState();
      const before = structuredClone(disk);
      const held = await denialAdvance.advance({ state: disk });
      assert.equal(held.changed, false);
      assert.deepEqual(held.state, before, 'a restart or expired budget cannot clear the denial or recount the run');
      assert.equal(denialAdvance.canStartNewWork(held.state), false);
      assert.equal((await journal.readAll()).length, entries, 'denial does not freeze or dispatch another command');
    }
  }
  console.log('[generation-only-lifecycle] real projection, Git/journal freeze, restart, original-source export and budget retention passed; no model/GPU evidence');
} finally {
  assert.ok(path.resolve(home).startsWith(`${path.resolve(os.tmpdir())}${path.sep}`));
  await rm(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
