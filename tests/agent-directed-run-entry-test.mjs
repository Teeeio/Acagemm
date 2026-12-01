// Production runs/journal/recovery/Workspace integration. The Provider and
// device-running receipt are CPU fixtures; no model or operator test is started.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';

const tempRoot = await realpath(os.tmpdir());
const root = await realpath(await mkdtemp(path.join(tempRoot, 'agent-directed-run-entry-')));
const oldEnvironment = Object.fromEntries(['OPERATOR_STORAGE_ROOT', 'OPERATOR_DATA_DIR', 'OPERATOR_RUNTIME_DIR'].map(key => [key, process.env[key]]));
process.env.OPERATOR_STORAGE_ROOT = path.join(root, 'storage');
delete process.env.OPERATOR_DATA_DIR;
delete process.env.OPERATOR_RUNTIME_DIR;
try {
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
  const { captureCandidateRun, generationSnapshot } = await import('../client-runtime/agent-directed-iteration.mjs');
  const { createCommandJournal, executeCommand, reconcileCommandJournal, hashKey } = await import('../client-runtime/command-journal.mjs');
  const { appendRuntimeEvent, addAuditEvent } = await import('../client-runtime/runtime-events.mjs');

  const repository = path.join(root, 'source'), projectRoot = path.join(root, 'project');
  const originalCode = 'def get_inputs(): return 1\ndef run(inputs): return inputs\ndef reference(inputs): return inputs\ndef get_test_cases(): return []\ndef get_benchmark_inputs(): return []\n';
  const v1Code = originalCode + '# candidate V1: still untested\n';
  await mkdir(repository);
  await writeFile(path.join(repository, 'run.py'), originalCode);
  const git = args => execFileSync('git', ['-C', repository, ...args], { windowsHide: true, stdio: 'pipe' });
  git(['init']); git(['config', 'core.autocrlf', 'false']); git(['config', 'user.name', 'CPU Fixture']);
  git(['config', 'user.email', 'fixture@local.invalid']); git(['add', '.']); git(['commit', '-m', 'independent original source']);
  const matrix = normalizeMissionTestMatrix({ environments: ['CPU'], stages: ['correctness', 'benchmark'],
    correctnessCases: 4, warmup: 3, repeats: 10, seed: 0,
    correctness: { tensors: { inputs: [{ name: 'x', dtype: 'float32', shape: ['N'] }], outputs: [{ name: 'y', dtype: 'float32', shape: ['N'] }] } },
    benchmark: { shapes: ['primary', 'small', 'boundary'].map(name => ({ name, dims: { N: 1 }, inputShapes: { x: [1] } })) } });
  const mission = { id: 'lean-overlap-mission', projectId: 'lean-overlap-project', title: 'CPU branch fixture',
    goal: 'Optimize one operator', operator: 'identity', repository, projectRoot, executionMode: 'generate-only',
    hardware: ['CPU'], metric: 'latency_p50', implementation: { id: 'pytorch-python' }, testMatrix: matrix,
    iterationPolicy: { kind: 'agent-directed-v1', scheduling: 'async', maxInFlight: 2 },
    testScenario: { id: 'generic-operator-v1', fixedRounds: 3 },
    sourcePolicy: { sourceFiles: [{ path: 'run.py', role: 'entrypoint' }] } };
  mission.semanticSnapshot = freezeSemanticSnapshot(createSemanticSnapshot({ mission, semanticDraft: { operator: 'identity',
    inputs: [{ name: 'x', dtype: 'float32', shape: [1] }], outputs: [{ name: 'y', dtype: 'float32', shape: [1] }], math: { formula: 'y=x' } } }));
  const missionStartedAt = new Date(Date.now() - 10000).toISOString();
  const state = { stateVersion: 0, activeMissionId: mission.id, activeProjectId: mission.projectId, missions: [mission],
    stage: 'validation', testMatrix: matrix, patchApplied: true, appliedCandidateId: 'candidate-1', missionPaused: false,
    missionBudgetMs: 3600000, missionBudgetStartedAt: missionStartedAt,
    iterationStats: { round: 0, generationStartRunIds: ['generation-1'] },
    agent: { runId: 'generation-1', status: 'completed', runtimeKind: 'claude-code', resourceRelease: { confirmed: true }, messages: [] },
    baseline: { required: true, status: 'missing', kind: 'pytorch_reference', oracleRunPy: originalCode,
      source: { authority: 'upstream', kind: 'pytorch_reference', repository: 'fixture-reference', commit: 'fixture-commit', path: 'reference.py', expandedSingleFile: true },
      sourcePolicy: { requireAuthority: true, requireSingleFileExpansion: true } },
    benchmark: { status: 'idle' }, currentBest: { candidateId: null, status: 'empty' }, decisionReview: { status: 'idle' },
    candidateEvaluations: [], runtimeEvents: [], auditEvents: [], failureRecords: [] };
  ensureRoundBudgetStarted(state);
  await mkdir(path.dirname(statePath), { recursive: true });
  await writeFile(statePath, JSON.stringify(state));
  const workspace = await ensureMissionWorkspace(mission.id, repository, { projectRoot });
  assert.equal(workspace, workspaceDirForMission(mission.id, repository, projectRoot));
  state.agent.workspace = workspace;
  const workspaceState = createStateWorkspace({ initializeStorage: async () => {} });
  const originalCheckpoint = await workspaceState.createWorkspaceCheckpoint(mission.id, 'agent-run-baseline');
  assert.equal(await readFile(path.join(originalCheckpoint.path, 'run.py'), 'utf8'), originalCode);
  state.workflowRecovery = { checkpoints: [originalCheckpoint] };
  await writeFile(path.join(workspace, 'run.py'), v1Code);
  const v1Diff = await workspaceManager.captureDiff(workspace);
  const candidate = { id: 'candidate-1', sourceRunId: 'generation-1', patchDigest: v1Diff.digest, files: 'run.py' };
  state.candidateEvaluations = [candidate];
  const store = createPendingCandidateStore({ artifactDirForMission: () => path.join(root, 'immutable') });
  const frozen = await store.freeze({ state, mission, candidate, workspace, diff: v1Diff });
  const v1 = captureCandidateRun(state, frozen);
  v1.status = 'running';
  v1.benchmark = { status: 'running', runId: 'original-test-run', testTaskId: 'original-queue-task', remoteTaskId: 'cpu-fixture-device-task',
    startedAt: new Date().toISOString(), resourceRelease: { confirmed: false, status: 'active' },
    limitation: 'CPU fixture receipt only; no device process is launched.' };
  v1.pendingTest = { status: 'running', manifestDigest: frozen.manifestDigest, taskId: v1.benchmark.testTaskId };
  // Compare the persisted JSON shape: optional undefined fields are absent on restart.
  const originalRecord = JSON.parse(JSON.stringify(v1)), originalBundle = await store.read(frozen), snapshotAtStart = generationSnapshot(state);
  assert.equal(snapshotAtStart.knownFeedback.length, 0);
  assert.equal(snapshotAtStart.pendingCandidates[0].manifestDigest, frozen.manifestDigest);
  await writeFile(statePath, JSON.stringify(state));

  const providerCalls = [], effectCounts = { restores: 0, checkpoints: 0 };
  const runtime = createAgentRuntime({ mode: 'claude-code', bridgeDir: path.join(root, 'bridge'), codexWorkspace: workspace,
    claudeClient: {
      describe: async () => ({ installed: true, loggedIn: true, version: 'cpu-fixture' }),
      start: async input => {
        providerCalls.push({ input, source: await readFile(path.join(input.workspace, 'run.py'), 'utf8') });
        return { runId: input.runId, threadId: 'cpu-fixture-session', startedAt: new Date().toISOString(), workspace: input.workspace };
      },
      readRun: async () => ({ status: 'running' }), readEvents: async () => [], cancel: async () => ({}), eventText: () => '',
    } });
  const recovery = createRoundRecoveryService({ isManagedWorkspaceRuntimeMode, captureDiff: workspaceManager.captureDiff,
    restoreWorkspaceCheckpoint: async (checkpoint, missionId) => { effectCounts.restores++; return restoreWorkspaceCheckpoint(checkpoint, missionId); },
    createWorkspaceCheckpoint: workspaceState.createWorkspaceCheckpoint, readPendingCandidate: store.read,
    verifyPendingCandidateWorkspace: store.verifyWorkspace, replaceWorkspaceDiff: workspaceManager.replaceWorkspaceDiff });
  const projectState = createMissionProjectState({ rootDir: root, workspaceDir: workspace,
    workspaceDirForMission: () => workspace, missionSourceDirFor: () => path.join(root, 'mission-sources') });
  const forbidden = () => { throw new Error('No parallel workflow, reference reset or model fallback is allowed.'); };
  const registry = createAgentCommands({ agentRuntime: runtime, addAuditEvent, appendRuntimeEvent, hashKey,
    isManagedWorkspaceRuntimeMode, isStrictZeroSourceMission: () => false,
    buildRuntimePreflight: async () => ({ ready: true, workspace }),
    createWorkspaceCheckpoint: async (...args) => { effectCounts.checkpoints++; return workspaceState.createWorkspaceCheckpoint(...args); },
    restoreRejectedRound: recovery.restoreRejectedRound, restoreReferenceStart: recovery.restoreReferenceStart,
    resetMissionRunState: projectState.resetMissionRunState, resetMissionWorkspace: forbidden, startAgentRun: forbidden,
    artifactDirForMission: () => path.join(root, 'artifacts'), baselineDirForMission: () => path.join(root, 'baseline'),
    researchDirForMission: () => path.join(root, 'research'), mkdir, path });
  const journalPath = path.join(root, 'commands.jsonl'), journal = createCommandJournal({ filePath: journalPath });
  const key = 'cpu-fixture-start-generation-2';
  await assert.rejects(executeCommand({ state, body: {}, type: 'runs', registry, journal, idempotencyKey: key,
    saveState: async () => { throw new Error('injected crash after prepared provider result'); } }), /injected crash after prepared provider result/);
  assert.equal(providerCalls.length, 1);
  assert.equal(providerCalls[0].source, originalCode, 'V2 is generated from the real restored start, never V1 untested bytes.');
  assert.equal(await readFile(path.join(workspace, 'run.py'), 'utf8'), originalCode);
  assert.equal(effectCounts.restores, 1);
  assert.equal(effectCounts.checkpoints, 1);
  assert.deepEqual(await store.read(frozen), originalBundle, 'Restoring the editable Workspace cannot change V1 immutable input.');
  const entry = await journal.findByKey(key);
  assert.equal(entry.status, 'prepared');
  assert.deepEqual(entry.intent.generationSnapshot, snapshotAtStart);
  const indexedSnapshot = structuredClone(entry.payload.agent.planningContext.generationSnapshot);
  assert.equal(indexedSnapshot.projection.kind, 'generation-evidence-index/v1');
  assert.equal(Object.hasOwn(indexedSnapshot, 'knownFeedback'), false, 'Planning catalog carries the index rather than feedback bodies');
  const index = indexedSnapshot.evidenceIndex, evidenceDir = path.dirname(index.path);
  const { contentDigest } = await import('../client-runtime/execution-package-contract.mjs');
  const { verifyGenerationEvidence } = await import('../client-runtime/agent-runtime/evidence-files.mjs');
  const evidenceIdentity = { bridgeDir: path.join(root, 'bridge'), missionId: mission.id, roundId: entry.intent.roundBudget.roundId };
  assert.equal(index.missionId, mission.id); assert.equal(index.runId, entry.payload.runId);
  assert.equal(index.roundId, entry.intent.roundBudget.roundId);
  assert.equal(index.cutoff, 'original-runs.plan-snapshot');
  assert.equal(index.feedbackCount, 0); assert.equal(index.pendingCount, 1);
  assert.deepEqual(entry.payload.roundBudget, entry.intent.roundBudget, 'Indexed delivery retains the planned round clock');
  const indexText = await readFile(index.path, 'utf8');
  assert.equal(contentDigest(indexText), index.digest);
  assert.deepEqual(await verifyGenerationEvidence(index, evidenceIdentity), index, 'The real index binds every file byte and identity');
  const generationStateBytes = await readFile(path.join(evidenceDir, 'generation-state.json'), 'utf8');
  const generationState = JSON.parse(generationStateBytes);
  assert.deepEqual(generationState.knownFeedback, []);
  assert.deepEqual(generationState.pendingCandidates, ['pending-1.json']);
  const pendingBytes = await readFile(path.join(evidenceDir, 'pending-1.json'), 'utf8');
  const pendingDetail = JSON.parse(pendingBytes);
  assert.deepEqual(pendingDetail, snapshotAtStart.pendingCandidates[0]);
  assert.equal(pendingDetail.manifestDigest, originalRecord.manifestDigest);
  assert.equal(pendingDetail.sourceRunId, originalRecord.sourceRunId);
  assert.deepEqual({ ...generationState, knownFeedback: [], pendingCandidates: [pendingDetail] }, entry.intent.generationSnapshot,
    'Reading the indexed files reconstructs the original runs.plan cutoff without resampling live state');
  const taskDetail = JSON.parse(await readFile(path.join(evidenceDir, 'task.json'), 'utf8'));
  assert.deepEqual(taskDetail.semanticSnapshot, mission.semanticSnapshot);
  assert.deepEqual(taskDetail.testMatrix, normalizeMissionTestMatrix(mission.testMatrix));
  assert.equal(await readFile(path.join(evidenceDir, 'reference.py'), 'utf8'), originalCode);
  const sourceDetail = JSON.parse(await readFile(path.join(evidenceDir, 'workspace-state.json'), 'utf8'));
  assert.equal(sourceDetail.startingDigest, originalCheckpoint.stableDigest);
  assert.deepEqual(providerCalls[0].input.readOnlyDirectories, [evidenceDir]);
  assert.deepEqual(providerCalls[0].input.additionalDirectories, [workspace]);
  const promptAudit = JSON.parse(await readFile(path.join(root, 'bridge', 'prompt-audits', entry.payload.runId + '.json'), 'utf8'));
  assert.equal(promptAudit.promptMode, 'agent-directed-index');
  assert.ok(promptAudit.prompt.includes(index.path.replaceAll('\\', '\\\\')));
  const experimentStart = entry.payload.agent.planningContext.experimentStart;
  assert.equal(experimentStart.patchDigest, originalCheckpoint.stableDigest);
  assert.equal(experimentStart.parent.status, 'unavailable', 'Pending V1 is not a measured parent.');
  assert.equal(experimentStart.mode, 'initial');
  assert.equal(entry.payload.agent.generationOrigin.workspace.digest, originalCheckpoint.stableDigest);
  assert.equal(entry.payload.agent.generationOrigin.parent.candidateId, null);
  assert.notEqual(entry.payload.roundBudget.roundId, originalRecord.originalRoundBudget.roundId);
  assert.equal(entry.payload.roundBudget.roundNumber, 2);

  const countsBeforeRecovery = structuredClone(effectCounts);
  const restartedJournal = createCommandJournal({ filePath: journalPath });
  const recovered = await reconcileCommandJournal(JSON.parse(await readFile(statePath, 'utf8')), { journal: restartedJournal, registry });
  assert.deepEqual(recovered.blocked, []);
  assert.deepEqual(recovered.replayed, [entry.seq]);
  assert.equal(providerCalls.length, 1, 'Prepared journal recovery does not start a second Provider.');
  assert.deepEqual(effectCounts, countsBeforeRecovery, 'Prepared recovery does not restore or checkpoint again.');
  assert.equal(recovered.state.agent.runId, entry.payload.runId);
  assert.equal(recovered.state.agent.status, 'running');
  assert.equal(recovered.state.missionBudgetStartedAt, missionStartedAt);
  assert.deepEqual(recovered.state.iterationStats.candidateRuns[0], originalRecord, 'V1 running identity, release and original clock are unchanged.');
  assert.deepEqual(recovered.state.agent.planningContext.generationSnapshot, indexedSnapshot);
  assert.deepEqual(await verifyGenerationEvidence(recovered.state.agent.planningContext.generationSnapshot.evidenceIndex, evidenceIdentity), index);
  await writeFile(statePath, JSON.stringify(recovered.state));
  const retry = await executeCommand({ state: JSON.parse(await readFile(statePath, 'utf8')), type: 'runs', body: {}, registry,
    journal: restartedJournal, idempotencyKey: key, saveState: forbidden });
  assert.equal(retry.status, 'skipped_idempotent');
  assert.equal(providerCalls.length, 1);
  recovered.state.iterationStats.candidateRuns[0].pendingFeedback = { status: 'late-fixture-feedback' };
  recovered.state.iterationStats.candidateRuns[0].status = 'completed';
  assert.deepEqual(recovered.state.agent.planningContext.generationSnapshot, indexedSnapshot, 'Later feedback cannot replace the original index.');
  assert.equal(await readFile(index.path, 'utf8'), indexText);
  assert.equal(await readFile(path.join(evidenceDir, 'generation-state.json'), 'utf8'), generationStateBytes);
  assert.equal(await readFile(path.join(evidenceDir, 'pending-1.json'), 'utf8'), pendingBytes,
    'Later feedback cannot rewrite pending candidate detail captured at generation start.');
  assert.deepEqual(await verifyGenerationEvidence(index, evidenceIdentity), index, 'All original indexed members remain byte-identical after late feedback.');
  assert.deepEqual((await store.read(frozen)).manifest.roundBudget, originalRecord.originalRoundBudget);
  console.log('Agent-directed runs entry: real temporary Workspace checkpoint/restore, immutable V1, frozen V2 snapshot, original clocks and durable prepared replay passed; Provider/device receipts are CPU fixtures, no model/GPU.');
} finally {
  for (const [key, value] of Object.entries(oldEnvironment)) {
    if (value === undefined) delete process.env[key]; else process.env[key] = value;
  }
  assert.equal(path.dirname(root), tempRoot);
  await rm(root, { recursive: true, force: true });
}
