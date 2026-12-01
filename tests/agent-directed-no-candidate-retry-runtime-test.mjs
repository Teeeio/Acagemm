// Real production advance -> runs -> Agent Runtime -> durable prepared replay.
// The provider is an injected CPU fixture; no paid model, relay or GPU is used.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const tempRoot = await realpath(os.tmpdir());
const root = await realpath(await mkdtemp(path.join(tempRoot, 'no-candidate-retry-runtime-')));
const environmentNames = ['OPERATOR_STORAGE_ROOT', 'OPERATOR_DATA_DIR', 'OPERATOR_RUNTIME_DIR'];
const oldEnvironment = Object.fromEntries(environmentNames.map(key => [key, process.env[key]]));
process.env.OPERATOR_STORAGE_ROOT = path.join(root, 'storage');
delete process.env.OPERATOR_DATA_DIR;
delete process.env.OPERATOR_RUNTIME_DIR;
try {
  const { createPendingTestProgressService } = await import('../client-runtime/application/pending-test-progress-service.mjs');
  const { createAgentCommands } = await import('../client-runtime/application/agent-commands.mjs');
  const { createRoundRecoveryService } = await import('../client-runtime/application/round-recovery-service.mjs');
  const { createAgentRuntime, isManagedWorkspaceRuntimeMode } = await import('../client-runtime/agent-runtime.mjs');
  const { createStateWorkspace, ensureMissionWorkspace, restoreWorkspaceCheckpoint, workspaceDirForMission } = await import('../client-runtime/state-workspace.mjs');
  const { statePath } = await import('../client-runtime/state-snapshot-storage.mjs');
  const { workspaceManager } = await import('../client-runtime/workspace-manager.mjs');
  const { createMissionProjectState } = await import('../client-runtime/mission-project-state.mjs');
  const { createPendingCandidateStore } = await import('../client-runtime/pending-candidate-store.mjs');
  const { createSemanticSnapshot, freezeSemanticSnapshot } = await import('../client-runtime/semantic-snapshot.mjs');
  const { normalizeMissionTestMatrix } = await import('../client-runtime/test-spec.mjs');
  const { ensureRoundBudgetStarted } = await import('../client-runtime/round-budget-contract.mjs');
  const { createCommandJournal, executeCommand, reconcileCommandJournal, hashKey } = await import('../client-runtime/command-journal.mjs');
  const { appendRuntimeEvent, addAuditEvent } = await import('../client-runtime/runtime-events.mjs');

  const repository = path.join(root, 'source'), projectRoot = path.join(root, 'project');
  const originalCode = 'def get_inputs(): return 1\ndef run(inputs): return inputs\ndef reference(inputs): return inputs\ndef get_test_cases(): return []\ndef get_benchmark_inputs(): return []\n';
  await mkdir(repository);
  await writeFile(path.join(repository, 'run.py'), originalCode);
  const git = args => execFileSync('git', ['-C', repository, ...args], { windowsHide: true, stdio: 'pipe' });
  git(['init']); git(['config', 'core.autocrlf', 'false']); git(['config', 'user.name', 'CPU Fixture']);
  git(['config', 'user.email', 'fixture@local.invalid']); git(['add', '.']); git(['commit', '-m', 'original no-candidate retry source']);
  const matrix = normalizeMissionTestMatrix({ environments: ['CPU'], stages: ['correctness', 'benchmark'],
    correctnessCases: 4, warmup: 3, repeats: 10, seed: 0,
    correctness: { tensors: { inputs: [{ name: 'x', dtype: 'float32', shape: ['N'] }], outputs: [{ name: 'y', dtype: 'float32', shape: ['N'] }] } },
    benchmark: { shapes: ['primary', 'small', 'boundary'].map(name => ({ name, dims: { N: 1 }, inputShapes: { x: [1] } })) } });
  const mission = { id: 'retry-runtime-m', projectId: 'retry-runtime-p', title: 'CPU original-clock retry',
    goal: 'Optimize only this frozen identity operator; retain the original oracle and all test rules.',
    operator: 'identity', repository, projectRoot, executionMode: 'generate-only', hardware: ['CPU'],
    metric: 'latency_p50', implementation: { id: 'pytorch-python' }, testMatrix: matrix,
    iterationPolicy: { kind: 'agent-directed-v1', scheduling: 'async', maxInFlight: 2 },
    testScenario: { id: 'generic-operator-v1', fixedRounds: 18 },
    sourcePolicy: { sourceFiles: [{ path: 'run.py', role: 'entrypoint' }] } };
  mission.semanticSnapshot = freezeSemanticSnapshot(createSemanticSnapshot({ mission, semanticDraft: { operator: 'identity',
    inputs: [{ name: 'x', dtype: 'float32', shape: [1] }], outputs: [{ name: 'y', dtype: 'float32', shape: [1] }], math: { formula: 'y=x' } } }));
  const missionStartedAt = new Date(Date.now() - 20000).toISOString();
  const originalSessionId = 'independent-retry-cpu-session';
  const emptyValidation = { passed: null, code: 'CLAUDE_CANDIDATE_NOT_PROPOSED', classification: 'task_contract_unmet',
    detail: 'Normal completed generation returned analysis without an admitted implementation.', declaredCandidateCount: 0,
    patchProvided: false, editToolStatus: 'absent', workspaceAdmission: 'not_reached' };
  let state = { stateVersion: 0, activeMissionId: mission.id, activeProjectId: mission.projectId, missions: [mission],
    stage: 'diagnosis', testMatrix: matrix, patchApplied: false, missionPaused: false,
    missionBudgetMs: 9000000, missionBudgetStartedAt: missionStartedAt,
    iterationStats: { round: 0, loopStatus: 'running', generationStartRunIds: ['original-empty-run'], candidateRuns: [] },
    agent: { missionId: mission.id, runId: 'original-empty-run', threadId: originalSessionId,
      status: 'completed', runtimeKind: 'claude-code',
      resourceRelease: { confirmed: true }, messages: [], candidateValidation: emptyValidation,
      result: { format: 'text-fallback', candidates: [], patch: null, summary: 'No candidate. Local plateau is only a hypothesis.' } },
    baseline: { required: true, status: 'missing', kind: 'pytorch_reference', oracleRunPy: originalCode,
      source: { authority: 'upstream', kind: 'pytorch_reference', repository: 'fixture-reference', commit: 'fixture-commit', path: 'reference.py', expandedSingleFile: true },
      sourcePolicy: { requireAuthority: true, requireSingleFileExpansion: true } },
    benchmark: { status: 'idle' }, currentBest: { candidateId: null, status: 'empty' }, decisionReview: { status: 'idle' },
    candidateEvaluations: [], runtimeEvents: [{ eventId: 'original-empty-event', type: 'candidate.not_proposed',
      payload: { runId: 'original-empty-run', classification: 'task_contract_unmet' } }], auditEvents: [], failureRecords: [], runHistory: [] };
  ensureRoundBudgetStarted(state, { nowMs: Date.now() - 10000 });
  state.agent.roundId = state.iterationStats.roundBudget.roundId;
  const originalBudget = structuredClone(state.iterationStats.roundBudget), originalEmptyEvent = structuredClone(state.runtimeEvents[0]);
  const semantic = structuredClone(mission.semanticSnapshot), originalMatrix = structuredClone(matrix);
  await mkdir(path.dirname(statePath), { recursive: true });
  const workspace = await ensureMissionWorkspace(mission.id, repository, { projectRoot });
  assert.equal(workspace, workspaceDirForMission(mission.id, repository, projectRoot));
  state.agent.workspace = workspace;
  const workspaceState = createStateWorkspace({ initializeStorage: async () => {} });
  const originalCheckpoint = await workspaceState.createWorkspaceCheckpoint(mission.id, 'agent-run-baseline');
  state.workflowRecovery = { checkpoints: [originalCheckpoint] };
  await writeFile(statePath, JSON.stringify(state));

  const providerCalls = [], effectCounts = { restores: 0, checkpoints: 0 };
  const runtime = createAgentRuntime({ mode: 'claude-code', bridgeDir: path.join(root, 'bridge'), codexWorkspace: workspace,
    claudeClient: { describe: async () => ({ installed: true, loggedIn: true, version: 'cpu-fixture' }),
      start: async input => {
        providerCalls.push({ input, source: await readFile(path.join(input.workspace, 'run.py'), 'utf8') });
        return { runId: input.runId, threadId: originalSessionId, startedAt: new Date().toISOString(), workspace: input.workspace };
      },
      readRun: async () => ({ status: 'running' }), readEvents: async () => [], cancel: async () => assert.fail('Retry never cancels an old owner.'), eventText: () => '' } });
  const recovery = createRoundRecoveryService({ isManagedWorkspaceRuntimeMode, captureDiff: workspaceManager.captureDiff,
    restoreWorkspaceCheckpoint: async (checkpoint, missionId) => { effectCounts.restores++; return restoreWorkspaceCheckpoint(checkpoint, missionId); },
    createWorkspaceCheckpoint: workspaceState.createWorkspaceCheckpoint, replaceWorkspaceDiff: workspaceManager.replaceWorkspaceDiff,
    readPendingCandidate: createPendingCandidateStore({ artifactDirForMission: () => path.join(root, 'immutable') }).read });
  const projectState = createMissionProjectState({ rootDir: root, workspaceDir: workspace,
    workspaceDirForMission: () => workspace, missionSourceDirFor: () => path.join(root, 'mission-sources') });
  const forbidden = () => { throw new Error('No test, relay, model fallback or alternate workflow may start.'); };
  const registry = createAgentCommands({ agentRuntime: runtime, addAuditEvent, appendRuntimeEvent, hashKey,
    isManagedWorkspaceRuntimeMode, isStrictZeroSourceMission: () => false,
    buildRuntimePreflight: async () => ({ ready: true, workspace }),
    createWorkspaceCheckpoint: async (...args) => { effectCounts.checkpoints++; return workspaceState.createWorkspaceCheckpoint(...args); },
    restoreRejectedRound: recovery.restoreRejectedRound, restoreReferenceStart: recovery.restoreReferenceStart,
    resetMissionRunState: projectState.resetMissionRunState, resetMissionWorkspace: forbidden, startAgentRun: forbidden,
    artifactDirForMission: () => path.join(root, 'artifacts'), baselineDirForMission: () => path.join(root, 'baseline'),
    researchDirForMission: () => path.join(root, 'research'), mkdir, path });
  const journalPath = path.join(root, 'commands.jsonl'), journal = createCommandJournal({ filePath: journalPath });
  let failSaveAfterPrepared = true, startupFailure = null;
  const service = createPendingTestProgressService({
    missionState: { mergeMissionRuntimeView: (_current, view) => view }, registry, journal,
    benchmarkProjection: { project: forbidden },
    persistState: async current => { await writeFile(statePath, JSON.stringify(current)); return current; },
    executeCommand: async args => {
      try {
        return await executeCommand({ ...args, saveState: async next => {
          if (failSaveAfterPrepared) throw new Error('Injected crash after prepared retry Provider receipt.');
          return args.saveState(next);
        } });
      } catch (error) {
        startupFailure = { code: error.code || null, message: error.message, stack: error.stack };
        throw error;
      }
    },
  });

  const firstAdvance = await service.advance({ state, allowStart: false });
  assert.equal(providerCalls.length, 1,
    `The public advancement entry must reach the real runs command and CPU Provider exactly once. ${JSON.stringify({
      generationStartFailure: firstAdvance.state.iterationStats.generationStartFailure,
      loopStatusReason: firstAdvance.state.iterationStats.loopStatusReason, startupFailure,
      journal: (await journal.readAll()).map(entry => ({ type: entry.type, status: entry.status, effectStarted: entry.effectStarted, error: entry.error })),
    })}`);
  const prepared = (await journal.readAll()).filter(entry => entry.type === 'runs' && entry.status === 'prepared').at(-1);
  assert.ok(prepared, 'The actual effect must be retained by the ordinary prepared command journal.');
  assert.deepEqual(prepared.intent.roundBudget, originalBudget);
  assert.deepEqual(prepared.payload.roundBudget, originalBudget, 'A retry cannot acquire a fresh fifteen-minute clock.');
  assert.ok(prepared.payload.goal.includes(mission.goal)); assert.notEqual(prepared.payload.goal, mission.goal);
  assert.equal(providerCalls[0].input.resumeThreadId, originalSessionId, 'Retry continues the original conversation, not a new session allowance.');
  assert.equal(providerCalls[0].input.resumeSourceRunId, 'original-empty-run');
  assert.equal(providerCalls[0].source, originalCode, 'No unmeasured no-candidate output becomes a parent.');
  assert.equal(await readFile(path.join(workspace, 'run.py'), 'utf8'), originalCode);
  assert.equal(prepared.payload.agent.roundId, originalBudget.roundId);
  const effectsAtCrash = structuredClone(effectCounts);

  failSaveAfterPrepared = false;
  const restartedJournal = createCommandJournal({ filePath: journalPath });
  const recovered = await reconcileCommandJournal(JSON.parse(await readFile(statePath, 'utf8')), { journal: restartedJournal, registry });
  assert.deepEqual(recovered.blocked, []); assert.deepEqual(recovered.replayed, [prepared.seq]);
  assert.equal(providerCalls.length, 1, 'Prepared replay must not invoke Provider a second time.');
  assert.deepEqual(effectCounts, effectsAtCrash, 'Replay must not restore or checkpoint again.');
  state = recovered.state;
  assert.deepEqual(state.iterationStats.roundBudget, originalBudget);
  assert.equal(state.missionBudgetStartedAt, missionStartedAt);
  assert.deepEqual(state.missions[0].semanticSnapshot, semantic);
  assert.deepEqual(state.testMatrix, originalMatrix);
  assert.equal(state.iterationStats.generationStartRunIds.length, 2);
  assert.equal(new Set(state.iterationStats.generationStartRunIds).size, 2);
  assert.ok(state.iterationStats.generationStartRunIds.includes('original-empty-run'));
  assert.ok(state.runtimeEvents.some(event => event.eventId === originalEmptyEvent.eventId));
  assert.ok(state.runHistory.some(round => round.runId === 'original-empty-run' && round.roundId === originalBudget.roundId));

  const replay = await executeCommand({ journal: restartedJournal, registry, state, type: 'runs',
    body: {}, idempotencyKey: prepared.idempotencyKey, saveState: forbidden });
  assert.equal(replay.status, 'skipped_idempotent'); assert.equal(providerCalls.length, 1);
  state.agent = { ...state.agent, status: 'completed', resourceRelease: { confirmed: true },
    currentAction: null, primaryFailure: null, error: null, candidateValidation: structuredClone(emptyValidation),
    result: { format: 'text-fallback', candidates: [], patch: null, summary: 'Still no candidate.' } };
  state.stage = 'diagnosis'; state.candidateEvaluations = [];
  state.runtimeEvents.push({ eventId: 'retry-empty-event', type: 'candidate.not_proposed',
    payload: { runId: state.agent.runId, classification: 'task_contract_unmet' } });
  for (let tick = 0; tick < 3; tick++) state = (await service.advance({ state: JSON.parse(JSON.stringify(state)), allowStart: false })).state;
  assert.equal(providerCalls.length, 1, 'The replayed retry ending empty cannot start a third generation.');
  assert.equal(state.iterationStats.generationStartRunIds.length, 2);
  assert.equal(state.iterationStats.loopStatus, 'needs_human');
  assert.match(state.iterationStats.loopStatusReason || state.iterationStats.generationStopReason || '', /no_candidate_retry_exhausted/);
  assert.deepEqual(state.iterationStats.roundBudget, originalBudget);
  console.log('PASS no-candidate retry real runs/Agent Runtime/temporary Git Workspace/prepared journal replay: one CPU Provider start, unchanged original clocks and no third generation.');
} finally {
  for (const [key, value] of Object.entries(oldEnvironment)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  assert.equal(path.dirname(root), tempRoot);
  await rm(root, { recursive: true, force: true });
}
