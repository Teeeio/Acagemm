import { captureCandidateRun, createCandidateEvidenceView, mergeCandidateEvidenceView, generationSnapshot } from '../client-runtime/agent-directed-iteration.mjs';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawn, execFileSync } from 'node:child_process';
import { createServer } from 'node:net';
import { createPendingCandidateStore } from '../client-runtime/pending-candidate-store.mjs';
import { createCommandJournal, executeCommand, reconcileCommandJournal, hashKey } from '../client-runtime/command-journal.mjs';
import { createOperatorTestQueue } from '../client-runtime/operator-test-queue.mjs';
import { createBenchmarkCommands } from '../client-runtime/application/benchmark-command.mjs';
import { createCandidateValidationService } from '../client-runtime/application/candidate-validation-service.mjs';
import { createCandidateValidationRoutes } from '../client-runtime/server/candidate-validation-routes.mjs';
import { createSemanticSnapshot, freezeSemanticSnapshot, createSemanticTaskBinding } from '../client-runtime/semantic-snapshot.mjs';
import { normalizeMissionTestMatrix } from '../client-runtime/test-spec.mjs';
import { ensureRoundBudgetStarted, ROUND_BUDGET_MS } from '../client-runtime/round-budget-contract.mjs';
import { baselineMatchesMatrix, missionShapeKeyFor, normalizeBaselineKind, resolveBaselineRunPlan } from '../client-runtime/baseline-resolver.mjs';
import { canonicalJson, contentDigest } from '../client-runtime/execution-package-contract.mjs';
import { applyOperatorTestSnapshot } from '../client-runtime/operator-test-evidence.mjs';
import { completeCorrectness } from '../client-runtime/correctness-coverage.mjs';
import { deriveCpuExecutionProof } from '../client-runtime/cpu-execution-evidence.mjs';
import { assertPendingTestAdmission, pendingTestInputs } from '../client-runtime/pending-test-contract.mjs';
import { createPendingTestProgressService } from '../client-runtime/application/pending-test-progress-service.mjs';
import { createRuntimeStatePipelineService } from '../client-runtime/application/runtime-state-pipeline-service.mjs';
import { createBenchmarkProjectionService } from '../client-runtime/application/benchmark-projection-service.mjs';
import { createMissionProjectState } from '../client-runtime/mission-project-state.mjs';
import { createExperienceRepository } from '../client-runtime/experience-repository.mjs';
import { createExperienceService } from '../client-runtime/application/experience-service.mjs';
import { createRoundExperienceService } from '../client-runtime/application/round-experience-service.mjs';
import { createRoundRecoveryService } from '../client-runtime/application/round-recovery-service.mjs';
import { measuredParentFixture } from './measured-parent-fixture.mjs';
import { selectMeasuredCandidateParent } from '../client-runtime/candidate-generation/index.mjs';
import { verifyGenerationEvidence } from '../client-runtime/agent-runtime/evidence-files.mjs';

// Real immutable files, durable command journal, serialized queue and state
// restart; backend receipts are fixtures, never claimed as hardware evidence.
const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'pending-feedback-')));
const queues = [];
const { workspaceManager } = await import('../client-runtime/workspace-manager.mjs');
const { createAgentRuntime, isManagedWorkspaceRuntimeMode } = await import('../client-runtime/agent-runtime.mjs');
const { createAgentCommands } = await import('../client-runtime/application/agent-commands.mjs');
const { createPendingFeedbackCommands } = await import('../client-runtime/application/pending-feedback-commands.mjs');
const { appendRuntimeEvent, addAuditEvent } = await import('../client-runtime/runtime-events.mjs');
const { preparePendingContinuation } = await import('../client-runtime/pending-feedback.mjs');
let sequence = 0;
const unexpected = () => { throw new Error('must not read mutable sources or start generation'); };
const baselineCode = 'def get_inputs(): return 1\ndef run(inputs): return inputs\ndef reference(inputs): return inputs\ndef get_test_cases(): return []\ndef get_benchmark_inputs(): return []\n';
const candidateCode = baselineCode + '# frozen optimization\n';
const fixture = async ({ retainedBest = false, targetLatencyUs = null, prepareExecutionPackage = null, agentDirected = false } = {}) => {
  const directory = path.join(root, String(++sequence));
  const workspace = path.join(directory, 'workspace');
  const repository = path.join(directory, 'repository');
  const artifacts = path.join(directory, 'artifacts');
  const snapshotFile = path.join(directory, 'state.json');
  await mkdir(workspace, { recursive: true });
  await writeFile(path.join(workspace, 'run.py'), baselineCode);
  await writeFile(path.join(workspace, 'helper.py'), '# original helper\n');
  const git = args => execFileSync('git', ['-C', workspace, ...args], { windowsHide: true, stdio: 'pipe' });
  git(['init']); git(['config', 'core.autocrlf', 'false']); git(['config', 'user.name', 'Fixture']);
  git(['config', 'user.email', 'fixture@local.invalid']); git(['add', '.']); git(['commit', '-m', 'fixture baseline']);
  // Managed continuation captures a clean Repository separately from the
  // dirty Mission Workspace; the candidate must not dirty its adoption target.
  git(['clone', '--no-hardlinks', workspace, repository]);
  const bestCode = baselineCode + '# retained measured parent, CPU receipt fixture only\n';
  let bestDiff = null;
  if (retainedBest) {
    await writeFile(path.join(workspace, 'run.py'), bestCode);
    bestDiff = await workspaceManager.captureDiff(workspace);
  }
  await writeFile(path.join(workspace, 'run.py'), candidateCode);
  const diff = await workspaceManager.captureDiff(workspace);
  const matrix = normalizeMissionTestMatrix({ environments: ['CPU'], stages: ['correctness', 'benchmark'], correctnessCases: 4, warmup: 3, repeats: 10, seed: 0,
    correctness: { tensors: { inputs: [{ name: 'x', dtype: 'float32', shape: ['N'] }], outputs: [{ name: 'y', dtype: 'float32', shape: ['N'] }] } },
    benchmark: { shapes: ['primary', 'small', 'boundary'].map(name => ({ name, dims: { N: 1 }, inputShapes: { x: [1] } })) } });
  const source = { authority: 'upstream', kind: 'pytorch_reference', repository: 'fixture-reference', commit: 'fixture-commit', path: 'reference.py', expandedSingleFile: true };
  const mission = { id: `m${sequence}`, projectId: `p${sequence}`, title: 'identity', goal: 'reduce latency', operator: 'identity', repository, projectRoot: directory,
    executionMode: 'generate-only', hardware: ['CPU'], metric: 'latency_p50', implementation: { id: 'pytorch-python' }, testMatrix: matrix,
    ...(targetLatencyUs === null ? {} : { objective: { mode: 'threshold', targetLatencyUs } }),
    sourcePolicy: { sourceFiles: [{ path: 'run.py', role: 'entrypoint' }, ...(retainedBest ? [] : [{ path: 'helper.py', role: 'dependency' }])] } };
  mission.semanticSnapshot = freezeSemanticSnapshot(createSemanticSnapshot({ mission, semanticDraft: { operator: 'identity',
    inputs: [{ name: 'x', dtype: 'float32', shape: [1] }], outputs: [{ name: 'y', dtype: 'float32', shape: [1] }], math: { formula: 'y=x' } } }));
  const candidate = { id: 'candidate-1', sourceRunId: 'generation-1', patchDigest: diff.digest, files: 'run.py' };
  const state = { stateVersion: 0, activeMissionId: mission.id, missions: [mission], stage: 'validation', testMatrix: matrix, patchApplied: true, appliedCandidateId: candidate.id,
    missionPaused: true, missionBudgetMs: null, missionBudgetStartedAt: null, iterationStats: { round: 0 },
    agent: { runId: 'generation-1', status: 'completed', runtimeKind: 'claude-code', resourceRelease: { confirmed: true }, messages: [] },
    baseline: { required: true, status: 'missing', kind: 'pytorch_reference', source, oracleRunPy: baselineCode,
      sourcePolicy: { requireAuthority: true, requireSingleFileExpansion: true } },
    benchmark: { status: 'idle' }, currentBest: { candidateId: null, status: 'active' }, decisionReview: { status: 'idle' },
    candidateEvaluations: [candidate], runtimeEvents: [], auditEvents: [], failureRecords: [] };
  ensureRoundBudgetStarted(state);
  let parentFixture = null, bestCheckpoint = null;
  if (retainedBest) {
    state.currentBest = { candidateId: 'retained-best', version: 'best-before-rejected', value: 5, status: 'active' };
    parentFixture = measuredParentFixture({ state, mission, source: bestCode, patchDigest: bestDiff.digest,
      oracleRunPy: baselineCode, now: new Date().toISOString() });
    mission.semanticSnapshot = parentFixture.semanticSnapshot;
    state.baseline = structuredClone(parentFixture.baseline);
    state.currentBest = structuredClone(parentFixture.currentBest);
    state.runHistory = [structuredClone(parentFixture.history)];
    const checkpointPath = path.join(directory, 'retained-parent-checkpoint');
    await mkdir(checkpointPath);
    await writeFile(path.join(checkpointPath, 'run.py'), bestCode);
    bestCheckpoint = { id: 'retained-parent-checkpoint', missionId: mission.id, stage: 'agent-run-baseline',
      path: checkpointPath, stableDigest: bestDiff.digest, stableChangedFiles: bestDiff.changedFiles, createdAt: new Date().toISOString() };
    state.workflowRecovery = { checkpoints: [structuredClone(bestCheckpoint)] };
  }
  const store = createPendingCandidateStore({ artifactDirForMission: () => artifacts });
  state.iterationStats.pendingValidation = await store.freeze({ state, mission, candidate, workspace,
    diff });
  let failSave = false;
  const persistState = async value => {
    if (failSave) { failSave = false; throw new Error('injected state-save crash'); }
    const next = { ...value, stateVersion: (value.stateVersion || 0) + 1 };
    await writeFile(snapshotFile, JSON.stringify(next)); return next;
  };
  const loadState = async () => JSON.parse(await readFile(snapshotFile, 'utf8'));
  await persistState(state);
  const requests = [];
  let terminal = null;
  const queue = createOperatorTestQueue({ filePath: path.join(directory, 'queue.jsonl'), serviceClient: {
    submit: async payload => { requests.push(structuredClone(payload)); return { taskId: `remote-${requests.length}`, status: 'running' }; },
    get: async taskId => ({ taskId, status: 'running', ...(terminal || {}) }),
    cancel: async () => ({ status: 'cancelled', resourceRelease: { confirmed: true } }),
  } });
  queues.push(queue);
  const journal = createCommandJournal({ filePath: path.join(directory, 'journal.jsonl') });
  const benchmarkCommands = createBenchmarkCommands({ addAuditEvent: () => {}, appendRuntimeEvent: () => {}, baselineMatchesMatrix,
    createSemanticTaskBinding, hashKey, isFixedOperatorMission: () => false, localC500Config: { executionMode: 'cpu', enabled: true, mock: false },
    missionShapeKeyFor, normalizeBaselineKind, operatorTestQueue: queue, readPendingCandidate: store.read,
    readMissionRunPy: unexpected, resolveBaselineRunPlan, prepareExecutionPackage });
  const projectState = createMissionProjectState({ rootDir: directory, workspaceDir: workspace,
    workspaceDirForMission: () => workspace, missionSourceDirFor: () => path.join(directory, 'sources') });
  const providerStarts = [], providerSources = [], rollbackCalls = [];
  let rollbackFailure = null, checkpointSerial = 0;
  const experienceRepository = createExperienceRepository({ rootDir: path.join(directory, 'experiences') });
  let experienceSerial = 0;
  let writes = 0;
  let writeFailure = null;
  let proofAllowed = true;
  const experiences = createExperienceService({ repository: experienceRepository, now: () => new Date().toISOString(),
    createId: () => `exp-${sequence}-${++experienceSerial}` });
  const roundExperience = createRoundExperienceService({
    experienceService: { ...experiences, recordObservation: async input => {
      writes++;
      const failure = writeFailure; writeFailure = null;
      if (failure === 'before') throw new Error('injected pre-write interruption');
      const result = await experiences.recordObservation(input);
      if (failure === 'after') throw new Error('injected post-write response loss');
      return result;
    } },
    resolveAccess: ({ mission: owner }) => ({ projectId: owner.projectId, allowedProjectIds: [] }),
    // This is the single execution-verifier double, never a hardware verdict.
    verifyObservationEvidence: async ({ observation }) => proofAllowed ? ({ verified: true, evidence: observation.evidence,
      summary: 'CPU software fixture, not actual operator execution.',
      scopeSource: { evidence: structuredClone(observation.evidence),
        packageDigest: `sha256:${observation.evidence.packageDigest.replace(/^sha256:/u, '')}`,
        acceptance: { digest: `sha256:${observation.evidence.acceptanceDigest.replace(/^sha256:/u, '')}`,
          semanticDigest: mission.semanticSnapshot.digest, testSpecDigest: contentDigest(canonicalJson(mission.semanticSnapshot.testSpec)) },
        testSpec: structuredClone(mission.semanticSnapshot.testSpec) },
    }) : ({ verified: false, code: 'FIXTURE_EVIDENCE_UNVERIFIED' }),
    timers: { setTimeout, clearTimeout }, experienceCondition: 'local-only',
  });
  const runtime = createAgentRuntime({ mode: 'claude-code', bridgeDir: path.join(directory, 'bridge'), codexWorkspace: workspace,
    claudeClient: {
      describe: async () => ({ installed: true, loggedIn: true, version: 'fixture' }),
      start: async input => { providerSources.push(await readFile(path.join(input.workspace, 'run.py'), 'utf8')); providerStarts.push(input); return { runId: input.runId, threadId: 'isolated', startedAt: new Date().toISOString(), workspace: input.workspace }; },
      readRun: async () => ({ status: 'running' }), readEvents: async () => [], cancel: async () => ({}), eventText: () => '',
    } });
  const roundRecovery = retainedBest ? createRoundRecoveryService({ isManagedWorkspaceRuntimeMode,
    captureDiff: workspaceManager.captureDiff,
    restoreWorkspaceCheckpoint: async (checkpoint, missionId) => {
      assert.equal(missionId, mission.id);
      assert.deepEqual(checkpoint, bestCheckpoint);
      assert.equal(await readFile(path.join(checkpoint.path, 'run.py'), 'utf8'), bestCode);
      const failure = rollbackFailure; rollbackFailure = null;
      if (failure === 'before') throw Object.assign(new Error('injected rollback interruption before restore'), { code: 'FIXTURE_ROLLBACK_INTERRUPTED' });
      await workspaceManager.replaceWorkspaceDiff({ repository: workspace,
        currentDiff: await workspaceManager.captureDiff(workspace, { readOnly: true }), targetDiff: bestDiff });
      if (failure === 'after') throw Object.assign(new Error('injected rollback response loss after restore'), { code: 'FIXTURE_ROLLBACK_INTERRUPTED' });
      return { checkpointId: checkpoint.id, restoredAt: new Date().toISOString() };
    } }) : null;
  const runCommands = createAgentCommands({ agentRuntime: runtime, addAuditEvent, appendRuntimeEvent,
    roundExperience,
    buildRuntimePreflight: async () => ({ ready: true, workspace }),
    createWorkspaceCheckpoint: async () => {
      if (!retainedBest) return { id: 'test-checkpoint', stableDigest: contentDigest('checkpoint'), createdAt: new Date().toISOString() };
      const captured = await workspaceManager.captureDiff(workspace);
      const checkpointPath = path.join(directory, 'next-checkpoint-' + (++checkpointSerial));
      await mkdir(checkpointPath);
      await writeFile(path.join(checkpointPath, 'run.py'), await readFile(path.join(workspace, 'run.py')));
      return { id: 'next-checkpoint-' + checkpointSerial, missionId: mission.id, stage: 'agent-run-baseline', path: checkpointPath,
        stableDigest: captured.digest, stableChangedFiles: captured.changedFiles, createdAt: new Date().toISOString() };
    },
    ...(retainedBest ? { restoreRejectedRound: async input => {
      const entry = (await journal.readAll()).at(-1);
      assert.equal(entry.type, 'continue-pending-candidate');
      assert.equal(entry.effectStarted, true, 'rollback must be inside the journal effect boundary');
      assert.ok(Object.hasOwn(entry.intent, 'roundFacts'), 'facts must be frozen before source restoration');
      assert.ok(Object.hasOwn(entry.intent, 'roundExperienceSelection'), 'retrieval selection must be frozen before source restoration');
      assert.equal(input.state.workflowRecovery.checkpoints.at(-1).id, bestCheckpoint.id, 'restore receives the pre-reset checkpoint');
      assert.ok(input.state.decisionReview.gate?.passed === false || input.state.decisionReview.resolution?.outcome === 'reject');
      rollbackCalls.push({ candidateId: input.state.appliedCandidateId, checkpointId: bestCheckpoint.id, intent: structuredClone(entry.intent) });
      return roundRecovery.restoreRejectedRound(input);
    }, restoreReferenceStart: input => roundRecovery.restoreReferenceStart(input) } : {}),
    resetMissionRunState: projectState.resetMissionRunState, resetMissionWorkspace: unexpected,
    startAgentRun: unexpected, hashKey, isManagedWorkspaceRuntimeMode, isStrictZeroSourceMission: () => false,
    artifactDirForMission: () => artifacts, baselineDirForMission: () => artifacts, researchDirForMission: () => artifacts, mkdir, path,
  });
  const registry = { ...benchmarkCommands, ...runCommands, ...createPendingFeedbackCommands({ runCommand: runCommands.runs,
    roundExperience,
    readTask: queue.readTask, readPendingCandidate: store.read, verifyWorkspace: store.verifyWorkspace,
    workspaceForMission: () => workspace, captureDiff: workspaceManager.captureDiff }) };
  const service = createCandidateValidationService({ loadState, persistState, executeCommand, journal, registry,
    guardSupportedRuntimeAction: unexpected, guardMutation: unexpected, guardWorkflowTransition: unexpected, readPendingCandidate: store.read });
  const body = { manifestDigest: state.iterationStats.pendingValidation.manifestDigest };
  if (agentDirected) {
    mission.iterationPolicy = { kind: 'agent-directed-v1', scheduling: 'async', maxInFlight: 2 };
    captureCandidateRun(state, state.iterationStats.pendingValidation);
    state.iterationStats.pendingValidation = null; state.missionPaused = false;
    await persistState(state);
  }
  const submit = () => service.submitPendingCandidate(mission.id, body);
  const finish = async (overrides = {}) => {
    const current = await loadState();
    const value = agentDirected ? createCandidateEvidenceView(current, body.manifestDigest) : current;
    terminal = { status: 'completed', progress: 100, completedAt: new Date().toISOString(), resourceRelease: { confirmed: true },
      result: { environment: { liveHardware: false, requested: ['CPU'] }, benchmark: [{ environment: 'CPU', value: 10, unit: 'us', metric: 'latency_p50',
        correctness: completeCorrectness(4) }] }, ...overrides };
    if (value.benchmark.purpose === 'candidate' && terminal.result && !terminal.result.experienceEvidence) {
      terminal.result.experienceEvidence = { missionId: mission.id, candidateId: candidate.id, runId: value.benchmark.runId,
        patchDigest: candidate.patchDigest, packageDigest: contentDigest('fixture package'), environmentDigest: contentDigest('fixture environment'),
        acceptanceDigest: contentDigest('fixture acceptance'), hardware: 'cpu', executionMode: 'cpu',
        outcome: terminal.status === 'failed' ? 'failed' : terminal.status === 'cancelled' ? 'cancelled' : 'passed', operation: 'test' };
    }
    let snapshot;
    for (let attempt = 0; attempt < 20; attempt++) {
      snapshot = await queue.get(value.benchmark.testTaskId);
      if (snapshot.status === terminal.status) break;
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    assert.equal(snapshot.status, terminal.status);
    applyOperatorTestSnapshot(value, snapshot);
    await persistState(agentDirected ? mergeCandidateEvidenceView(current, value, body.manifestDigest) : value);
    terminal = null;
    return { state: value, snapshot };
  };
  return { state, mission, store, queue, journal, registry, service, body, submit, finish, requests, workspace, repository, loadState, persistState,
    providerStarts, providerSources, rollbackCalls, bestCode, bestDiff, bestCheckpoint, parentFixture,
    diff, experienceRepository, roundExperience, experiences, writes: () => writes,
    failRollback: mode => { rollbackFailure = mode; },
    failObservationWrite: mode => { writeFailure = mode; },
    allowProof: allowed => { proofAllowed = allowed; }, experienceFile: path.join(directory, 'experiences', 'experiences.json'),
    failNextSave: () => { failSave = true; }, setTerminal: value => { terminal = value; } };
};

const tested = async (failure = null) => {
  const f = await fixture();
  await f.submit(); await f.finish(); await f.submit();
  f.terminal = await f.finish(failure || {});
  f.settle = () => f.service.settlePendingCandidate(f.mission.id, f.body);
  f.continue = () => f.service.continuePendingCandidate(f.mission.id, f.body);
  return f;
};

const testedRetainedParent = async ({ candidateValue = 8 } = {}) => {
  const f = await fixture({ retainedBest: true, ...(candidateValue < 5 ? { targetLatencyUs: 3 } : {}) });
  // Explicit CPU backend doubles carry the shared-GPU DTO shape to exercise
  // retention and parent binding. No actual GPU or timing is used here.
  await f.submit();
  await f.finish({ result: {
    environment: { source: 'local-shared-gpu', service: 'local-shared-gpu-adapter', liveHardware: true,
      executionMode: 'shared-host-gpu', publishable: false, requested: ['CPU'] },
    benchmark: [{ environment: 'CPU', value: 10, unit: 'us', metric: 'latency_p50', correctness: completeCorrectness(4) }],
  } });
  await f.submit();
  f.terminal = await f.finish({ result: {
    environment: { source: 'local-shared-gpu', service: 'local-shared-gpu-adapter', liveHardware: true,
      executionMode: 'shared-host-gpu', publishable: false, requested: ['CPU'] },
    benchmark: [{ environment: 'CPU', value: candidateValue, unit: 'us', metric: 'latency_p50', correctness: completeCorrectness(4) }],
    tracer: { format: 'operator-trace/v1', status: 'completed', events: [] },
    profiler: { format: 'operator-profile/v1', status: 'completed', metrics: {} },
  } });
  f.settle = () => f.service.settlePendingCandidate(f.mission.id, f.body);
  f.continue = () => f.service.continuePendingCandidate(f.mission.id, f.body);
  const settled = (await f.settle()).state;
  assert.equal(settled.currentBest.candidateId, candidateValue < 5
    ? settled.iterationStats.pendingValidation.candidateId : f.parentFixture.currentBest.candidateId,
  'only an actually faster received reference replaces the retained best');
  assert.equal(settled.decisionReview.gate?.result, 'reference', 'the latest tested candidate remains an unadopted reference');
  assert.equal(settled.iterationStats.pendingFeedback.status, 'ready');
  // Preserve the real new reference receipt. A historical parent must remain
  // usable under the actual continuation contract, not by overwriting its new
  // baseline runId with the previous fixture's baseline identity.
  assert.equal(settled.baseline.oracleRunPy, f.parentFixture.baseline.oracleRunPy);
  assert.notEqual(settled.baseline.evidence.runId, f.parentFixture.baseline.evidence.runId);
  f.beforeContinuation = await f.loadState();
  return f;
};

try {
  // Same Production commands, durable journal and queue; no Provider or GPU.
  const asynchronous = await fixture({ agentDirected: true });
  await asynchronous.submit(); await asynchronous.finish(); await asynchronous.submit();
  const concurrent = await asynchronous.loadState();
  const newAgent = { runId: 'generation-2', status: 'running', resourceRelease: { status: 'active', confirmed: false }, currentAction: null };
  concurrent.agent = structuredClone(newAgent);
  concurrent.iterationStats.roundBudget = { ...concurrent.iterationStats.roundBudget, roundId: `${asynchronous.mission.id}:round:2`, roundNumber: 2 };
  concurrent.appliedCandidateId = 'candidate-new'; concurrent.stage = 'candidate'; concurrent.missionPaused = false;
  await asynchronous.persistState(concurrent);
  await writeFile(path.join(asynchronous.workspace, 'run.py'), candidateCode + '# a newer untested Workspace\n');
  await asynchronous.finish();
  asynchronous.failNextSave();
  await assert.rejects(asynchronous.service.settlePendingCandidate(asynchronous.mission.id, asynchronous.body), /state-save crash/);
  const recoveredAsync = await reconcileCommandJournal(await asynchronous.loadState(), { journal: asynchronous.journal, registry: asynchronous.registry });
  assert.deepEqual(recoveredAsync.blocked, []);
  await asynchronous.persistState(recoveredAsync.state);
  const collectedAsync = await asynchronous.loadState();
  assert.deepEqual(collectedAsync.agent, newAgent);
  assert.equal(collectedAsync.appliedCandidateId, 'candidate-new');
  assert.equal(collectedAsync.iterationStats.roundBudget.roundNumber, 2);
  assert.equal(collectedAsync.missionPaused, false);
  assert.equal(collectedAsync.iterationStats.candidateRuns[0].pendingFeedback.status, 'ready');
  assert.match(await readFile(path.join(asynchronous.workspace, 'run.py'), 'utf8'), /newer untested Workspace/);
  const asyncRequestCount = asynchronous.requests.length;
  await asynchronous.service.settlePendingCandidate(asynchronous.mission.id, asynchronous.body);
  assert.equal(asynchronous.requests.length, asyncRequestCount);
  assert.equal(asynchronous.providerStarts.length, 0);
  console.log('PASS same-Mission frozen feedback/restart preserves concurrent Agent, newer Workspace and clock; original queue submissions only');
  const lateWorse = await fixture({ agentDirected: true, retainedBest: true, targetLatencyUs: 20 });
  await lateWorse.submit(); await lateWorse.finish(); await lateWorse.submit(); await lateWorse.finish();
  const bestBeforeLate = (await lateWorse.loadState()).currentBest;
  const afterLate = (await lateWorse.service.settlePendingCandidate(lateWorse.mission.id, lateWorse.body)).state;
  assert.deepEqual(afterLate.currentBest, bestBeforeLate, 'an older result meeting the target cannot replace a newer better retained result');
  assert.equal(afterLate.iterationStats.candidateRuns[0].decisionReview.gate.decision.progress.status, 'not_improved');
  assert.equal(afterLate.iterationStats.candidateRuns[0].pendingFeedback.status, 'ready');
  console.log('PASS late candidate retains its own Gate without overwriting a better current best');
  // Real immutable store/journal/queue/Agent continuation with an injected host
  // preparation port. Adapter/supervisor receipt creation is tested separately.
  let preparationCalls = 0;
  let rejectionTransform = diagnostic => diagnostic;
  const rejectPreparation = async ({ request, mission, matrix, missionRunPy, purpose }) => {
    if (purpose !== 'candidate' || request.candidate.sourceRunId !== 'generation-1') return {};
    preparationCalls++;
    const diagnostic = rejectionTransform({ schemaVersion: 'operator-studio.preparation-diagnostic/v1', advisoryOnly: true,
      preparationId: 'cpu-original-preparation', packageDigest: contentDigest('CPU package'), environmentDigest: contentDigest('CPU environment'),
      binding: { missionId: request.missionId, workspaceId: mission.workspaceId || mission.id,
        candidateId: request.candidate.id, candidateDigest: request.candidate.digest },
      candidateSourceDigest: contentDigest(missionRunPy.content), oracleDigest: contentDigest(request.oracleRunPy),
      acceptance: { testSpecDigest: contentDigest(canonicalJson(matrix.testSpec)), semanticDigest: request.semanticBinding.semanticDigest },
      deadline: request.deadline, observedAt: new Date().toISOString(),
      resourceRelease: { confirmed: true, evidenceRef: 'cpu-original-exit', receiptDigest: contentDigest('CPU original exit') },
      error: { code: 'METAX_C500_CANDIDATE_PREPARATION_FAILED', role: 'candidate', phase: 'build', message: 'CPU fixture: _NEG must be constexpr' } });
    throw Object.assign(new Error('CPU build/load rejection'), { code: 'METAX_C500_BUILD_LOAD_FAILED', preparationDiagnostic: diagnostic });
  };
  const preparation = await fixture({ prepareExecutionPackage: rejectPreparation });
  await preparation.submit(); await preparation.finish();
  const beforeRejection = await preparation.loadState();
  await assert.rejects(preparation.service.submitPendingCandidate(preparation.mission.id,
    { ...preparation.body, preparationDiagnostic: { advisoryOnly: true } }), { code: 'PENDING_TEST_REQUEST_INVALID' });
  for (const alter of [d => ({ ...d, candidateSourceDigest: contentDigest('foreign') }),
    d => ({ ...d, resourceRelease: { confirmed: false } }), d => ({ ...d, error: { ...d.error, role: 'oracle' } })]) {
    rejectionTransform = alter;
    await assert.rejects(preparation.submit(), { code: 'METAX_C500_BUILD_LOAD_FAILED' });
    assert.equal((await preparation.loadState()).iterationStats.pendingTest.status, 'baseline_complete');
  }
  rejectionTransform = d => d;
  preparation.failNextSave();
  await assert.rejects(preparation.submit(), /state-save crash/);
  const callsBeforeRecovery = preparationCalls;
  const rejectionRecovery = await reconcileCommandJournal(await preparation.loadState(), { journal: preparation.journal, registry: preparation.registry });
  assert.deepEqual(rejectionRecovery.blocked, []);
  await preparation.persistState(rejectionRecovery.state);
  assert.equal(preparationCalls, callsBeforeRecovery, 'journal recovery cannot prepare again');
  assert.equal(preparation.requests.length, 1, 'candidate preparation rejection creates no queue task');
  assert.deepEqual(rejectionRecovery.state.benchmark, beforeRejection.benchmark, 'baseline evidence stays unchanged; no invented candidate result');
  assert.deepEqual(rejectionRecovery.state.decisionReview, beforeRejection.decisionReview);
  assert.equal(rejectionRecovery.state.iterationStats.pendingTest.status, 'preparation_rejected');
  preparation.failNextSave();
  await assert.rejects(preparation.service.settlePendingCandidate(preparation.mission.id, preparation.body), /state-save crash/);
  const feedbackRecovery = await reconcileCommandJournal(await preparation.loadState(), { journal: preparation.journal, registry: preparation.registry });
  assert.deepEqual(feedbackRecovery.blocked, []);
  await preparation.persistState(feedbackRecovery.state);
  const preparationSettled = (await preparation.service.settlePendingCandidate(preparation.mission.id, preparation.body)).state;
  const advisory = preparationSettled.iterationStats.pendingFeedback;
  assert.equal(advisory.source, 'preparation'); assert.equal(advisory.advisoryOnly, true); assert.equal(advisory.status, 'ready');
  assert.equal(advisory.taskId, null); assert.equal(advisory.testRunId, null); assert.equal(advisory.outcome, null);
  assert.equal(preparationSettled.iterationStats.generationAttempts, 1);
  assert.equal(preparationSettled.iterationStats.round, 0);
  assert.equal(Number(preparationSettled.iterationStats.performanceRounds || 0), 0);
  assert.equal(Number(preparationSettled.iterationStats.correctnessAttempts || 0), 0);
  assert.equal(preparationSettled.failureRecords.length, 1);
  assert.equal(preparation.writes(), 0, 'advisory preparation error is never verified experience');
  assert.deepEqual(preparationSettled.iterationStats.roundBudget, beforeRejection.iterationStats.roundBudget);
  for (const change of [s => { s.iterationStats.roundBudget.deadlineAt = new Date(Date.now() - 1000).toISOString(); },
    s => { s.agent.resourceRelease = { confirmed: false }; },
    s => { s.missions[0].testScenario = { iterationPolicy: { maxGenerationAttempts: 1, performanceRounds: 2 } }; },
    s => { s.missions[0].testScenario = { fixedRounds: 1 }; s.iterationStats.round = 1; }]) {
    const limited = structuredClone(preparationSettled); change(limited);
    assert.throws(() => preparePendingContinuation(limited, { missionId: preparation.mission.id, ...preparation.body }));
  }
  const continuedPreparation = await preparation.service.continuePendingCandidate(preparation.mission.id, preparation.body);
  assert.equal(preparation.providerStarts.length, 1, 'one repair generation, plus the original frozen generation');
  assert.ok(preparation.providerStarts[0].goal.includes('_NEG must be constexpr'));
  assert.ok(preparation.providerStarts[0].goal.includes('not a correctness/performance verdict'));
  assert.equal(continuedPreparation.state.iterationStats.roundFacts.previous.queueRequestId, null);
  assert.equal(continuedPreparation.state.iterationStats.roundFacts.correctness.status, 'not_observed');
  assert.equal(continuedPreparation.state.runHistory[0].benchmark.result, null);
  assert.deepEqual(continuedPreparation.state.baseline.evidence, beforeRejection.baseline.evidence);
  assert.deepEqual(continuedPreparation.state.iterationStats.roundBudget, beforeRejection.iterationStats.roundBudget);
  await preparation.service.continuePendingCandidate(preparation.mission.id, preparation.body);
  assert.equal(preparation.providerStarts.length, 1, 'duplicate continue cannot create a third generation');
  // Finish that second generation, freeze its changed bytes and take the normal
  // baseline/candidate queue path. No special second workflow is introduced.
  const repaired = await preparation.loadState();
  await writeFile(path.join(preparation.workspace, 'run.py'), baselineCode + '# repaired constexpr\n');
  const repairedDiff = await workspaceManager.captureDiff(preparation.workspace);
  const repairedCandidate = { id: 'candidate-2', sourceRunId: repaired.agent.runId, patchDigest: repairedDiff.digest, files: 'run.py' };
  repaired.agent = { ...repaired.agent, status: 'completed', resourceRelease: { confirmed: true }, currentAction: null };
  repaired.candidateEvaluations = [repairedCandidate]; repaired.appliedCandidateId = repairedCandidate.id;
  repaired.patchApplied = true; repaired.missionPaused = true; repaired.stage = 'validation';
  repaired.iterationStats.pendingValidation = await preparation.store.freeze({ state: repaired, mission: repaired.missions[0],
    candidate: repairedCandidate, workspace: preparation.workspace, diff: repairedDiff });
  await preparation.persistState(repaired);
  preparation.body.manifestDigest = repaired.iterationStats.pendingValidation.manifestDigest;
  await preparation.submit(); await preparation.finish(); await preparation.submit();
  await preparation.finish({ result: { environment: { liveHardware: false, requested: ['CPU'] },
    benchmark: [{ environment: 'CPU', value: 9, unit: 'us', metric: 'latency_p50', correctness: completeCorrectness(4) }],
    experienceEvidence: { missionId: repaired.activeMissionId, candidateId: repairedCandidate.id,
      runId: (await preparation.loadState()).benchmark.runId, patchDigest: repairedCandidate.patchDigest,
      packageDigest: contentDigest('second CPU package'), environmentDigest: contentDigest('CPU environment'),
      acceptanceDigest: contentDigest('CPU acceptance'), hardware: 'cpu', executionMode: 'cpu', outcome: 'passed', operation: 'test' } } });
  const repairedFeedback = await preparation.service.settlePendingCandidate(preparation.mission.id, preparation.body);
  assert.equal(repairedFeedback.state.iterationStats.pendingFeedback.status, 'ready');
  assert.equal(repairedFeedback.state.iterationStats.pendingTest.status, 'settled');
  assert.equal(repairedFeedback.state.benchmark.resourceRelease.confirmed, true);
  assert.equal(repairedFeedback.state.iterationStats.round, 1);
  assert.equal(preparation.providerStarts.length, 1);
  console.log('PASS released preparation rejection -> journal replay -> advisory feedback -> bounded original-clock repair -> ordinary test/release');

  {
  const directedPreparation = await fixture({ agentDirected: true, prepareExecutionPackage: rejectPreparation });
  await directedPreparation.submit(); await directedPreparation.finish();
  rejectionTransform = d => ({ ...d, binding: { ...d.binding, candidateId: 'foreign-candidate' } });
  await assert.rejects(directedPreparation.submit(), { code: 'METAX_C500_BUILD_LOAD_FAILED' });
  assert.deepEqual(generationSnapshot(await directedPreparation.loadState()).knownFeedback, [], 'unbound preparation is not feedback');
  rejectionTransform = d => ({ ...d, error: { ...d.error,
    message: 'CPU fixture: NameError: TF32_MASK is not defined (non-constexpr); requested shared memory 98304 exceeds limit 81920' } });
  await directedPreparation.submit();
  const rejected = await directedPreparation.loadState();
  assert.deepEqual(generationSnapshot(rejected).knownFeedback, [], 'unsettled preparation cannot enter the generation cutoff');
  const originalDiagnostic = structuredClone(rejected.iterationStats.candidateRuns[0].pendingTest.preparationDiagnostic);
  const directedSettled = (await directedPreparation.service.settlePendingCandidate(directedPreparation.mission.id, directedPreparation.body)).state;
  const originalRecord = directedSettled.iterationStats.candidateRuns[0];
  const known = generationSnapshot(directedSettled).knownFeedback[0];
  assert.deepEqual(known.preparationDiagnostic, originalDiagnostic);
  assert.equal(known.sourceRunId, originalRecord.sourceRunId);
  assert.equal(known.patchDigest, originalDiagnostic.binding.candidateDigest);
  assert.equal(known.candidateId, originalDiagnostic.binding.candidateId);
  assert.equal(known.missionId, originalDiagnostic.binding.missionId);
  assert.equal(known.advisoryOnly, true); assert.equal(known.outcome, null); assert.equal(known.reason, null);
  assert.equal(known.taskId, null); assert.equal(known.testRunId, null);
  assert.equal(known.testObservation, undefined, 'the preceding baseline is not a preparation-only candidate observation');
  assert.equal(directedPreparation.requests.length, 1, 'preparation rejection creates no candidate queue task');
  const withoutDiagnostic = structuredClone(directedSettled);
  delete withoutDiagnostic.iterationStats.candidateRuns[0].pendingTest.preparationDiagnostic;
  assert.equal(generationSnapshot(withoutDiagnostic).knownFeedback[0].preparationDiagnostic, null, 'missing historical error remains unknown');
  directedSettled.missions[0].testScenario = { fixedRounds: 2 };
  directedSettled.iterationStats.generationStartRunIds = ['generation-1'];
  directedSettled.iterationStats.loopStatus = 'running';
  await directedPreparation.persistState(directedSettled);
  const directedProgress = createPendingTestProgressService({
    missionState: { mergeMissionRuntimeView: (_state, view) => view }, benchmarkProjection: { project: unexpected },
    journal: directedPreparation.journal, registry: directedPreparation.registry, executeCommand,
    persistState: directedPreparation.persistState,
  });
  const generated = await directedProgress.advance({ state: await directedPreparation.loadState(), allowStart: false });
  assert.equal(directedPreparation.providerStarts.length, 1, 'the original Run command reaches the CPU provider fixture once');
  const actualPrompt = directedPreparation.providerStarts[0].goal;
  const deliveredIndex = JSON.parse(actualPrompt.split('Frozen evidence index (READ-ONLY): ')[1].split('\nRead index.md, task.json and contract.txt')[0]);
  const indexedSnapshot = structuredClone(generated.state.agent.planningContext.generationSnapshot);
  assert.equal(indexedSnapshot.projection.kind, 'generation-evidence-index/v1');
  assert.deepEqual(deliveredIndex, indexedSnapshot.evidenceIndex, 'The actual provider prompt receives the same bound index');
  assert.equal(deliveredIndex.missionId, directedPreparation.mission.id);
  assert.equal(deliveredIndex.runId, generated.state.agent.runId);
  assert.equal(deliveredIndex.roundId, generated.state.iterationStats.roundBudget.roundId);
  assert.equal(deliveredIndex.feedbackCount, 1); assert.equal(deliveredIndex.pendingCount, 0);
  assert.equal(deliveredIndex.cutoff, 'original-runs.plan-snapshot');
  const evidenceDir = path.dirname(deliveredIndex.path);
  const evidenceIdentity = { bridgeDir: path.join(path.dirname(directedPreparation.workspace), 'bridge'),
    missionId: directedPreparation.mission.id, roundId: deliveredIndex.roundId };
  assert.equal(contentDigest(await readFile(deliveredIndex.path, 'utf8')), deliveredIndex.digest);
  assert.deepEqual(await verifyGenerationEvidence(deliveredIndex, evidenceIdentity), deliveredIndex);
  assert.deepEqual(directedPreparation.providerStarts[0].readOnlyDirectories, [evidenceDir]);
  const detailBytes = await readFile(path.join(evidenceDir, 'feedback-1.json'), 'utf8');
  const detail = JSON.parse(detailBytes);
  assert.deepEqual(detail, known, 'Reading the indexed file yields the full source-bound preparation diagnostic');
  assert.deepEqual(detail.preparationDiagnostic, originalDiagnostic);
  assert.equal(detail.advisoryOnly, true); assert.equal(detail.outcome, null);
  const generationState = JSON.parse(await readFile(path.join(evidenceDir, 'generation-state.json'), 'utf8'));
  assert.deepEqual(generationState.knownFeedback, ['feedback-1.json']);
  assert.deepEqual(generationState.pendingCandidates, []);
  const runEntry = (await directedPreparation.journal.readAll()).filter(item => item.type === 'runs').at(-1);
  assert.deepEqual({ ...generationState, knownFeedback: [detail] }, runEntry.intent.generationSnapshot);
  assert.deepEqual(runEntry.payload.roundBudget, runEntry.intent.roundBudget);
  assert.deepEqual(generated.state.iterationStats.candidateRuns[0].originalRoundBudget, originalRecord.originalRoundBudget);
  assert.equal(actualPrompt.includes(originalDiagnostic.error.message), false, 'The long error is delivered by file rather than duplicated in the prompt');
  generated.state.iterationStats.candidateRuns[0].pendingTest.preparationDiagnostic.error.message = 'later observation';
  assert.deepEqual(generated.state.agent.planningContext.generationSnapshot, indexedSnapshot);
  assert.equal(await readFile(path.join(evidenceDir, 'feedback-1.json'), 'utf8'), detailBytes, 'Later observations cannot rewrite the frozen diagnostic file');
  assert.deepEqual(await verifyGenerationEvidence(deliveredIndex, evidenceIdentity), deliveredIndex);
  assert.equal(generated.state.currentBest.candidateId, null, 'preparation advice never becomes a retained best');
  assert.equal(Number(generated.state.iterationStats.performanceRounds || 0), 0);
  rejectionTransform = d => d;
  console.log('PASS agent-directed preparation diagnostic -> settled candidate snapshot -> journal Run -> actual CPU provider prompt; unknown/pending/foreign evidence excluded');
  }

  {
  const failedCandidate = await fixture({ agentDirected: true });
  await failedCandidate.submit(); await failedCandidate.finish(); await failedCandidate.submit();
  const correctness = { status: 'failed', passed: false, total: 4, executedCases: 3, passedCases: 2,
    failedCaseName: 'representative-pattern-4', error: 'CPU fixture: absolute difference exceeds tolerance',
    coverage: { requiredCases: 4, plannedCases: 4, executedCases: 3, passedCases: 2, skippedCases: 1,
      skippedReason: 'suffix_failed', prefix: { size: 2, passed: true }, complete: false } };
  const error = { code: 'OPERATOR_CORRECTNESS_MISMATCH', role: 'candidate', phase: 'correctness',
    message: correctness.error, details: { case: correctness.failedCaseName, caseIndex: 3 } };
  await failedCandidate.finish({ status: 'failed', error, result: { correctness, error } });
  assert.deepEqual(generationSnapshot(await failedCandidate.loadState()).knownFeedback, [], 'unsettled task failure cannot enter the cutoff');
  const settled = (await failedCandidate.service.settlePendingCandidate(failedCandidate.mission.id, failedCandidate.body)).state;
  const feedback = generationSnapshot(settled).knownFeedback[0];
  assert.equal(feedback.outcome, 'reject'); assert.equal(feedback.preparationDiagnostic, undefined);
  assert.deepEqual(feedback.testObservation.error, error);
  const { plannedCases, prefix, ...coverageSummary } = correctness.coverage;
  assert.deepEqual(feedback.testObservation.correctness, { ...correctness, coverage: coverageSummary });
  assert.equal(feedback.testObservation.experimentBrief.failedCase, correctness.failedCaseName);
  assert.equal(feedback.taskId, settled.iterationStats.candidateRuns[0].benchmark.testTaskId);
  assert.equal(feedback.testRunId, settled.iterationStats.candidateRuns[0].benchmark.runId);
  const missing = structuredClone(settled);
  missing.iterationStats.candidateRuns[0].benchmark.lastServiceError = null;
  missing.iterationStats.candidateRuns[0].benchmark.result = null;
  missing.iterationStats.candidateRuns[0].benchmark.experimentBrief = null;
  assert.deepEqual(generationSnapshot(missing).knownFeedback[0].testObservation,
    { status: 'failed', error: null, correctness: null, experimentBrief: null }, 'historical missing evidence remains unknown');
  settled.missions[0].testScenario = { fixedRounds: 2 };
  settled.iterationStats.generationStartRunIds = ['generation-1']; settled.iterationStats.loopStatus = 'running';
  await failedCandidate.persistState(settled);
  const progress = createPendingTestProgressService({
    missionState: { mergeMissionRuntimeView: (_state, view) => view }, benchmarkProjection: { project: unexpected },
    journal: failedCandidate.journal, registry: failedCandidate.registry, executeCommand, persistState: failedCandidate.persistState,
  });
  const generated = await progress.advance({ state: await failedCandidate.loadState(), allowStart: false });
  assert.equal(failedCandidate.providerStarts.length, 1);
  const actualPrompt = failedCandidate.providerStarts[0].goal;
  const deliveredIndex = JSON.parse(actualPrompt.split('Frozen evidence index (READ-ONLY): ')[1].split('\nRead index.md, task.json and contract.txt')[0]);
  assert.deepEqual(deliveredIndex, generated.state.agent.planningContext.generationSnapshot.evidenceIndex);
  assert.equal(deliveredIndex.missionId, failedCandidate.mission.id);
  assert.equal(deliveredIndex.runId, generated.state.agent.runId);
  assert.equal(deliveredIndex.roundId, generated.state.iterationStats.roundBudget.roundId);
  const evidenceDir = path.dirname(deliveredIndex.path);
  assert.equal(contentDigest(await readFile(deliveredIndex.path, 'utf8')), deliveredIndex.digest);
  assert.deepEqual(await verifyGenerationEvidence(deliveredIndex, {
    bridgeDir: path.join(path.dirname(failedCandidate.workspace), 'bridge'),
    missionId: failedCandidate.mission.id, roundId: deliveredIndex.roundId }), deliveredIndex);
  assert.deepEqual(failedCandidate.providerStarts[0].readOnlyDirectories, [evidenceDir]);
  const detail = JSON.parse(await readFile(path.join(evidenceDir, 'feedback-1.json'), 'utf8'));
  assert.deepEqual(detail, feedback, 'The actual prompt index leads to the original failed task details, not an invented verdict');
  assert.deepEqual(detail.testObservation.error, error);
  assert.equal(detail.testObservation.correctness.failedCaseName, 'representative-pattern-4');
  assert.equal(detail.testObservation.correctness.coverage.complete, false);
  assert.equal(detail.taskId, settled.iterationStats.candidateRuns[0].benchmark.testTaskId);
  assert.equal(detail.testRunId, settled.iterationStats.candidateRuns[0].benchmark.runId);
  const generationState = JSON.parse(await readFile(path.join(evidenceDir, 'generation-state.json'), 'utf8'));
  assert.deepEqual(generationState.knownFeedback, ['feedback-1.json']);
  assert.deepEqual(generationState.pendingCandidates, []);
  const runEntry = (await failedCandidate.journal.readAll()).filter(item => item.type === 'runs').at(-1);
  assert.deepEqual({ ...generationState, knownFeedback: [detail] }, runEntry.intent.generationSnapshot);
  assert.deepEqual(runEntry.payload.roundBudget, runEntry.intent.roundBudget);
  assert.deepEqual(generated.state.iterationStats.candidateRuns[0].originalRoundBudget,
    settled.iterationStats.candidateRuns[0].originalRoundBudget);
  assert.equal(generated.state.currentBest.candidateId, null);
  assert.equal(failedCandidate.requests.length, 2, 'prompt delivery does not resubmit the failed candidate');
  console.log('PASS settled task correctness error/coverage -> original candidate identity -> actual CPU provider prompt; absent evidence stays unknown');
  }

  const f = await tested();
  const before = await f.loadState();
  const settled = await f.settle();
  assert.equal(settled.state.iterationStats.pendingFeedback.status, 'ready');
  assert.equal(settled.state.iterationStats.round, 1);
  assert.equal(settled.state.iterationStats.roundBudget.status, 'completed');
  assert.ok(settled.state.benchmark.evidenceDecision);
  assert.equal(settled.state.benchmark.decisionDeferred, undefined);
  assert.equal(settled.state.currentBest.verified === true, false, 'CPU fixture is never publication evidence');
  assert.equal(f.providerStarts.length, 0);
  assert.equal((await f.settle()).status, 'skipped_idempotent');
  assert.equal((await f.loadState()).iterationStats.round, 1);
  assert.equal((await f.experienceRepository.read()).records.length, 1, 'explicit feedback retains experience before any next generation');
  assert.equal(settled.state.iterationStats.experienceCollection.recorded, 1);
  assert.equal(f.writes(), 1, 'repeated reception cannot write twice');
  for (const mutate of [
    s => { s.iterationStats.pendingFeedback.status = 'unknown'; },
    s => { s.iterationStats.pendingTest.status = 'running'; },
    s => { s.benchmark.resourceRelease.confirmed = false; },
    s => { s.benchmark.result.experienceEvidence.runId = 'foreign-test'; },
    s => { s.iterationStats.pendingFeedback.candidateId = 'foreign-candidate'; },
  ]) {
    const changedBinding = structuredClone(settled.state); mutate(changedBinding);
    await assert.rejects(() => f.roundExperience.preparePendingCollection({ state: changedBinding, mission: f.mission }),
      error => error.code === 'ROUND_EXPERIENCE_PENDING_CONFLICT');
  }
  assert.equal(f.writes(), 1, 'invalid bindings cannot reach the writer');
  const responses = [];
  const route = createCandidateValidationRoutes({ json: (_response, status, body) => responses.push({ status, body }),
    readJson: async () => f.body, workflow: f.service });
  assert.equal(await route({ request: { method: 'POST' }, response: {},
    url: new URL(`http://localhost/api/missions/${f.mission.id}/pending-candidate/settle`) }), true);
  assert.equal(responses.at(-1).status, 200);
  assert.equal(responses.at(-1).body.idempotent, true);
  const late = structuredClone(settled.state);
  applyOperatorTestSnapshot(late, f.terminal.snapshot);
  assert.deepEqual(late, settled.state, 'late raw projection cannot unset a settled decision');
  const next = await f.continue();
  assert.equal(f.providerStarts.length, 1);
  assert.notEqual(f.repository, f.workspace);
  assert.equal(next.state.agent.adoptionBase.repository, f.repository);
  assert.equal(next.state.agent.adoptionBase.workspace, f.workspace);
  assert.equal((await workspaceManager.captureDiff(f.repository)).dirty, false, 'continuation must preserve the clean adoption Repository');
  assert.equal((await workspaceManager.captureDiff(f.workspace)).digest, f.diff.digest, 'the frozen candidate remains in the isolated Workspace');
  assert.equal(next.state.iterationStats.pendingValidation, null);
  assert.equal(next.state.missions[0].executionMode, 'generate-only', 'each next candidate still freezes before testing');
  assert.notEqual(next.state.agent.runId, before.agent.runId);
  assert.notEqual(next.state.iterationStats.roundBudget.roundId, before.iterationStats.roundBudget.roundId);
  assert.equal(next.state.missionBudgetStartedAt, before.missionBudgetStartedAt);
  const facts = next.state.iterationStats.roundFacts;
  assert.equal(facts.previous.candidateId, before.iterationStats.pendingValidation.candidateId);
  assert.equal(facts.previous.queueRequestId, before.benchmark.runId);
  assert.equal(facts.previous.runId, before.agent.runId);
  assert.ok(f.providerStarts[0].goal.includes(before.benchmark.runId), 'real prompt includes previous test identity');
  assert.ok(f.providerStarts[0].goal.includes('operator-studio.evidence-decision/v1'));
  assert.equal(next.state.iterationStats.roundExperience.items.length, 1);
  assert.ok(f.providerStarts[0].goal.includes('CPU software fixture, not actual operator execution.'), 'newly recorded result enters actual next prompt');
  assert.equal(next.state.iterationStats.lastPendingContinuation.experienceCollection.recorded, 1);
  assert.equal((await f.continue()).status, 'skipped_idempotent');
  await route({ request: { method: 'POST' }, response: {},
    url: new URL(`http://localhost/api/missions/${f.mission.id}/pending-candidate/continue`) });
  assert.equal(responses.at(-1).status, 202);
  assert.equal(responses.at(-1).body.runId, next.state.agent.runId);
  assert.equal(f.providerStarts.length, 1);
  console.log('PASS frozen feedback -> shared Gate/accounting -> production prompt, explicit generation and duplicate suppression');

  // The simplified receipt can retain numerical progress but is deliberately
  // not a complete paired measured-parent receipt. Continuation must preserve
  // that winning source, then retain the existing Runtime qualification refusal.
  const progressBest = await testedRetainedParent({ candidateValue: 4 });
  const progressBestBefore = structuredClone(progressBest.beforeContinuation);
  assert.equal(progressBestBefore.currentBest.candidateId, progressBestBefore.iterationStats.pendingFeedback.candidateId);
  assert.equal(progressBestBefore.currentBest.candidateDigest, progressBestBefore.iterationStats.pendingFeedback.patchDigest);
  let progressStartFailure;
  try {
    const progressContinuation = await progressBest.continue();
    progressStartFailure = progressContinuation.state.iterationStats.generationPreparationFailure?.error;
  } catch (error) {
    progressStartFailure = error;
    assert.equal(error.cause?.code, 'CANDIDATE_EXPERIMENT_PARENT_UNAVAILABLE');
  }
  assert.equal(progressStartFailure?.code, 'CANDIDATE_EXPERIMENT_START_UNAVAILABLE');
  assert.equal(progressBest.rollbackCalls.length, 0, 'a received candidate retained as current best must not restore the old parent');
  assert.equal(progressBest.providerStarts.length, 0, 'incomplete measured-parent qualification remains a refusal');
  assert.equal(await readFile(path.join(progressBest.workspace, 'run.py'), 'utf8'), candidateCode);
  console.log('PASS reference retained as progress best is not rolled back; incomplete paired-parent receipt still blocks Provider start');

  // CPU-only regression: actual immutable pending files, durable journal,
  // Workspace replacement, recovery service and Agent Runtime; only historical
  // measurement/provider ports are controlled fixtures.
  const retained = await testedRetainedParent();
  const retainedOriginal = structuredClone(retained.beforeContinuation);
  const selectRetained = state => selectMeasuredCandidateParent({ state, mission: retained.mission,
    binding: retained.parentFixture.parent.binding });
  assert.equal(selectRetained(retainedOriginal).status, 'selected', 'the exact bound parent keeps its own original reference receipt');
  for (const [name, mutate] of [
    ['original baseline receipt', state => {
      const frozen = state.currentBest.frozenCandidate;
      frozen.acceptance.baselineEvidence.runId = 'different-original-reference';
      frozen.evidenceDigest = contentDigest(canonicalJson({ identity: frozen.identity, acceptance: frozen.acceptance }));
    }],
    ['best evidence digest', state => { state.currentBest.frozenCandidate.evidenceDigest = contentDigest('altered evidence'); }],
    ['historical receipt', state => { state.runHistory[0].benchmark.comparisonBaseline.runId = 'different-historical-reference'; }],
    ['current oracle bytes', state => { state.baseline.oracleRunPy += '# changed oracle\n'; }],
  ]) {
    const changedParent = structuredClone(retainedOriginal);
    mutate(changedParent);
    assert.equal(selectRetained(changedParent).status, 'unavailable', name + ' must not acquire the retained-parent exception');
  }
  assert.deepEqual(await retained.loadState(), retainedOriginal, 'read-only parent checks never rewrite current or historical references');
  const retainedNext = await retained.continue();
  assert.equal(retained.rollbackCalls.length, 1);
  assert.equal(retained.providerStarts.length, 1);
  assert.equal(retained.providerSources[0], retained.bestCode, 'the actual Provider start sees restored best source, not rejected source');
  assert.equal((await workspaceManager.captureDiff(retained.workspace)).digest, retained.bestDiff.digest);
  assert.equal(retainedNext.state.currentBest.candidateId, retainedOriginal.currentBest.candidateId);
  assert.equal(retainedNext.state.agent.planningContext.experimentStart.mode, 'optimization');
  assert.equal(retainedNext.state.agent.planningContext.experimentStart.parent.kind, 'accepted_best');
  assert.equal(retainedNext.state.agent.planningContext.experimentStart.patchDigest, retained.bestDiff.digest);
  const retainedEntry = (await retained.journal.readAll()).filter(row => row.type === 'continue-pending-candidate').at(-1);
  const rollback = retainedEntry.payload.roundRollback;
  assert.equal(rollback.manifestDigest, retained.body.manifestDigest);
  assert.equal(rollback.missionId, retained.mission.id);
  assert.equal(rollback.candidateId, retainedOriginal.iterationStats.pendingFeedback.candidateId);
  assert.equal(rollback.patchDigest, retainedOriginal.iterationStats.pendingFeedback.patchDigest);
  assert.equal(rollback.sourceRunId, retainedOriginal.agent.runId);
  assert.deepEqual(rollback.checkpoint, retained.bestCheckpoint);
  assert.equal(rollback.recovery.workspaceClean, true);
  assert.equal(retainedNext.state.workflowRecovery.lastRecovery.checkpointId, retained.bestCheckpoint.id);
  assert.equal(retainedNext.state.runtimeEvents.filter(event => event.type === 'workflow.round_rolled_back').length, 1);
  assert.deepEqual(retainedEntry.payload.roundFacts, retainedEntry.intent.roundFacts, 'completed restoration does not rewrite frozen previous-round facts');
  assert.notEqual(retainedEntry.payload.roundFacts.rollback.status, 'performed');
  assert.deepEqual(retainedEntry.payload.roundExperienceSelection, retainedEntry.intent.roundExperienceSelection);
  assert.equal(retainedNext.state.missionBudgetStartedAt, retainedOriginal.missionBudgetStartedAt);
  assert.equal((await retained.continue()).status, 'skipped_idempotent');
  assert.equal(retained.rollbackCalls.length, 1);
  assert.equal(retained.providerStarts.length, 1);
  console.log('PASS rejected pending reference restores retained best before real Runtime parent capture; rollback receipt does not rewrite frozen facts');

  const retainedEdited = await testedRetainedParent();
  await writeFile(path.join(retainedEdited.workspace, 'run.py'), candidateCode + '# user changed pending source\n');
  await assert.rejects(retainedEdited.continue(), { code: 'PENDING_CANDIDATE_WORKSPACE_CHANGED' });
  assert.equal(retainedEdited.rollbackCalls.length, 0);
  assert.equal(retainedEdited.providerStarts.length, 0);
  assert.equal(await readFile(path.join(retainedEdited.workspace, 'run.py'), 'utf8'), candidateCode + '# user changed pending source\n');
  assert.deepEqual((await retainedEdited.loadState()).iterationStats.pendingFeedback, retainedEdited.beforeContinuation.iterationStats.pendingFeedback);
  console.log('PASS pending source drift rejects before rollback and preserves user source and original feedback');

  const retainedCheckpoint = await testedRetainedParent();
  for (const mutate of [checkpoint => { checkpoint.missionId = 'other-mission'; }, checkpoint => { checkpoint.stableDigest = contentDigest('wrong-parent'); }]) {
    const changedCheckpoint = structuredClone(retainedCheckpoint.beforeContinuation);
    mutate(changedCheckpoint.workflowRecovery.checkpoints.at(-1));
    await retainedCheckpoint.persistState(changedCheckpoint);
    await assert.rejects(retainedCheckpoint.continue(), { code: 'ROUND_ROLLBACK_CHECKPOINT_UNAVAILABLE' });
    assert.equal(retainedCheckpoint.rollbackCalls.length, 0);
    assert.equal(retainedCheckpoint.providerStarts.length, 0);
    assert.equal(await readFile(path.join(retainedCheckpoint.workspace, 'run.py'), 'utf8'), candidateCode);
  }
  console.log('PASS foreign and stale retained-parent checkpoints refuse before recovery effects');

  const retainedFailed = await testedRetainedParent();
  retainedFailed.failRollback('after');
  await assert.rejects(retainedFailed.continue(), /rollback response loss after restore/);
  assert.equal(retainedFailed.rollbackCalls.length, 1);
  assert.equal(retainedFailed.providerStarts.length, 0);
  assert.equal(await readFile(path.join(retainedFailed.workspace, 'run.py'), 'utf8'), retainedFailed.bestCode);
  const failedRestoreState = await retainedFailed.loadState();
  assert.deepEqual(failedRestoreState, retainedFailed.beforeContinuation, 'unknown restore effects cannot consume feedback or reset persisted clocks');
  const failedRestoreEntry = (await retainedFailed.journal.readAll()).filter(row => row.type === 'continue-pending-candidate').at(-1);
  assert.equal(failedRestoreEntry.status, 'preparing');
  assert.equal(failedRestoreEntry.effectStarted, true);
  const restoreRecovery = await reconcileCommandJournal(failedRestoreState, { journal: retainedFailed.journal, registry: retainedFailed.registry });
  assert.equal(restoreRecovery.blocked.length, 1);
  assert.equal(restoreRecovery.blocked[0].code, 'COMMAND_EFFECT_OUTCOME_UNKNOWN');
  assert.deepEqual(restoreRecovery.state, failedRestoreState);
  assert.equal(retainedFailed.rollbackCalls.length, 1, 'unknown recovery must not repeat source restoration');
  assert.equal(retainedFailed.providerStarts.length, 0);
  console.log('PASS restore response loss remains journal unknown; original feedback, clocks and source evidence retained');

  const retainedStartFailed = await testedRetainedParent();
  const invalidParentState = structuredClone(retainedStartFailed.beforeContinuation);
  invalidParentState.currentBest.frozenCandidate.evidenceDigest = contentDigest('invalid parent evidence');
  await retainedStartFailed.persistState(invalidParentState);
  const savedInvalidParent = await retainedStartFailed.loadState();
  await assert.rejects(retainedStartFailed.continue(), error => error.code === 'CANDIDATE_EXPERIMENT_START_UNAVAILABLE'
    && error.cause?.code === 'CANDIDATE_EXPERIMENT_PARENT_UNAVAILABLE');
  assert.equal(retainedStartFailed.rollbackCalls.length, 1);
  assert.equal(retainedStartFailed.providerStarts.length, 0);
  assert.equal(await readFile(path.join(retainedStartFailed.workspace, 'run.py'), 'utf8'), retainedStartFailed.bestCode);
  assert.deepEqual(await retainedStartFailed.loadState(), savedInvalidParent, 'a later Runtime refusal cannot invent a retryable startup settlement after rollback');
  const failedStartEntry = (await retainedStartFailed.journal.readAll()).filter(row => row.type === 'continue-pending-candidate').at(-1);
  assert.equal(failedStartEntry.status, 'preparing');
  assert.equal(failedStartEntry.effectStarted, true);
  const failedStartRecovery = await reconcileCommandJournal(savedInvalidParent, { journal: retainedStartFailed.journal, registry: retainedStartFailed.registry });
  assert.equal(failedStartRecovery.blocked[0].code, 'COMMAND_EFFECT_OUTCOME_UNKNOWN');
  assert.equal(retainedStartFailed.rollbackCalls.length, 1);
  assert.equal(retainedStartFailed.providerStarts.length, 0);
  console.log('PASS Runtime refusal after successful rollback remains unknown and preserves original feedback without effect replay');

  const retainedReplay = await testedRetainedParent();
  retainedReplay.failNextSave();
  await assert.rejects(retainedReplay.continue(), /state-save crash/);
  assert.equal(retainedReplay.rollbackCalls.length, 1);
  assert.equal(retainedReplay.providerStarts.length, 1);
  const preparedRestoreEntry = (await retainedReplay.journal.readAll()).filter(row => row.type === 'continue-pending-candidate').at(-1);
  assert.equal(preparedRestoreEntry.status, 'prepared');
  assert.equal(preparedRestoreEntry.payload.roundRollback.recovery.workspaceClean, true);
  const replayedRestore = await reconcileCommandJournal(await retainedReplay.loadState(), { journal: retainedReplay.journal, registry: retainedReplay.registry });
  assert.deepEqual(replayedRestore.blocked, []);
  assert.equal(replayedRestore.replayed.length, 1);
  await retainedReplay.persistState(replayedRestore.state);
  assert.equal(retainedReplay.rollbackCalls.length, 1);
  assert.equal(retainedReplay.providerStarts.length, 1);
  assert.equal(replayedRestore.state.workflowRecovery.lastRecovery.checkpointId, retainedReplay.bestCheckpoint.id);
  assert.equal(replayedRestore.state.runtimeEvents.filter(event => event.type === 'workflow.round_rolled_back').length, 1);
  assert.deepEqual(replayedRestore.state.iterationStats.roundFacts, preparedRestoreEntry.intent.roundFacts);
  // The real recovery pipeline acknowledges only after the caller persisted
  // commandJournalSeq. This fixture's loadState is a raw file read, so perform
  // that existing acknowledgement explicitly before sending a duplicate API call.
  const acknowledgedRestore = await reconcileCommandJournal(await retainedReplay.loadState(), { journal: retainedReplay.journal, registry: retainedReplay.registry });
  assert.deepEqual(acknowledgedRestore.blocked, []);
  assert.deepEqual(acknowledgedRestore.replayed, []);
  assert.equal((await retainedReplay.journal.findByKey(`pending-continue:${retainedReplay.mission.id}:${retainedReplay.body.manifestDigest}`)).status, 'applied');
  assert.equal((await retainedReplay.continue()).status, 'skipped_idempotent');
  assert.equal(retainedReplay.rollbackCalls.length, 1);
  assert.equal(retainedReplay.providerStarts.length, 1);
  console.log('PASS prepared continuation replay and duplicate requests apply rollback facts once without repeating restoration or Provider start');

  const changed = await tested();
  await writeFile(path.join(changed.workspace, 'helper.py'), '# user edit');
  await assert.rejects(changed.settle(), error => error.code === 'PENDING_CANDIDATE_WORKSPACE_CHANGED');
  assert.equal(await readFile(path.join(changed.workspace, 'helper.py'), 'utf8'), '# user edit');
  assert.equal((await changed.loadState()).iterationStats.pendingFeedback, undefined);
  await writeFile(path.join(changed.workspace, 'helper.py'), '# original helper\n');
  await writeFile(path.join(changed.workspace, 'new.py'), '# new file');
  await assert.rejects(changed.settle(), error => error.code === 'PENDING_CANDIDATE_WORKSPACE_CHANGED');
  await rm(path.join(changed.workspace, 'new.py'));
  await changed.settle();
  await writeFile(path.join(changed.workspace, 'run.py'), '# later user edit');
  await assert.rejects(changed.continue(), error => error.code === 'PENDING_CANDIDATE_WORKSPACE_CHANGED');
  assert.equal(changed.providerStarts.length, 0);
  console.log('PASS edited dependency, added file and post-settlement edit preserve files and block continuation');

  const mismatch = await tested();
  // Derive the adapter's canonical bare digest through its real pure verifier.
  // Original artifacts remain fixtures; this test starts no CPU execution.
  const cpuPayload = structuredClone(mismatch.terminal.snapshot.payload);
  const cpuFiles = Object.fromEntries([
    ['run.py', cpuPayload.runPy], ['oracle.py', cpuPayload.oracleRunPy],
    ...Object.entries(cpuPayload.implementationFiles || {}),
  ].map(([name, content]) => [name, { digest: contentDigest(content), size: Buffer.byteLength(content) }]));
  const cpuCorrectness = completeCorrectness(cpuPayload.matrix.correctnessCases);
  const cpuInputDigest = contentDigest('original CPU input fixture');
  const cpuClaim = { ownerId: 'cpu-owner-fixture', executionBoundary: { runtime: 'local-cpu' } };
  const cpuRelease = { confirmed: true };
  const cpuTask = { taskId: 'cpu-task-fixture', payload: cpuPayload, candidate: cpuPayload.candidate,
    matrix: cpuPayload.matrix, hardware: ['CPU'], operator: cpuPayload.operator, purpose: 'candidate',
    deadlineAt: '2026-10-29T11:17:38.691Z', runPyDigest: cpuFiles['run.py'].digest,
    executionClaim: cpuClaim, resourceRelease: cpuRelease, status: 'completed' };
  const cpuArgv = ['python', 'cpu-runner-fixture.py'];
  const cpuRunnerDigest = contentDigest('CPU runner fixture');
  const cpuRawResult = { schemaVersion: 'operator-studio.cpu-result/v2', source: 'cpu-e2e', status: 'completed',
    liveHardware: false, publishable: false,
    environment: { runtime: 'local-cpu-runner/v2', service: 'local-cpu-adapter', source: 'cpu-e2e', liveHardware: false,
      hardware: { device: 'CPU', python: 'fixture' }, candidateDigest: cpuPayload.candidate.digest,
      taskContentDigest: cpuInputDigest, candidateRunPyDigest: cpuFiles['run.py'].digest,
      oracleRunPyDigest: cpuFiles['oracle.py'].digest },
    correctness: cpuCorrectness,
    benchmark: cpuPayload.matrix.testSpec.benchmark.requiredProfiles.map(profile => ({ profile,
      environment: 'CPU', value: 10, unit: 'us', metric: 'latency_p50', correctness: cpuCorrectness,
      samples: cpuPayload.matrix.testSpec.benchmark.repeats, warmup: cpuPayload.matrix.testSpec.benchmark.warmup,
      measurementEvidence: { method: 'single-batch', crossRunComparability: 'unknown' } })),
  };
  const cpuProof = deriveCpuExecutionProof({ task: cpuTask, originalTask: structuredClone(cpuTask), inputDigest: cpuInputDigest,
    rawResult: cpuRawResult, config: { argv: cpuArgv, cpuRunnerDigest, deadlineAt: cpuTask.deadlineAt }, claim: cpuClaim,
    receipt: { ownerId: cpuClaim.ownerId, executionBoundary: cpuClaim.executionBoundary, resourceRelease: cpuRelease, exitCode: 0 },
    files: cpuFiles, runnerDigest: cpuRunnerDigest, expectedArgv: cpuArgv });
  assert.equal(cpuProof.verified, true);
  assert.match(cpuProof.result.experienceEvidence.patchDigest, /^[a-f0-9]{64}$/u);
  const cpuSnapshot = { ...structuredClone(mismatch.terminal.snapshot), result: cpuProof.result };
  const cpuPending = structuredClone(mismatch.terminal.state);
  cpuPending.benchmark.status = 'running'; cpuPending.benchmark.result = null;
  cpuPending.iterationStats.pendingTest.status = 'candidate_running';
  const cpuProjected = structuredClone(cpuPending);
  applyOperatorTestSnapshot(cpuProjected, cpuSnapshot);
  assert.equal(cpuProjected.benchmark.status, 'complete');
  assert.equal(cpuProjected.iterationStats.pendingTest.status, 'results_ready');
  for (const digest of [contentDigest('other CPU candidate').slice(7), contentDigest('other CPU candidate'),
    'sha256:not-a-digest', cpuProof.result.experienceEvidence.patchDigest.toUpperCase()]) {
    const value = structuredClone(cpuPending), snapshot = structuredClone(cpuSnapshot);
    snapshot.result.experienceEvidence.patchDigest = digest;
    assert.throws(() => applyOperatorTestSnapshot(value, snapshot), error => error.code === 'PENDING_TEST_RECEIPT_MISMATCH');
    assert.deepEqual(value, cpuPending);
  }
  console.log('PASS canonical CPU proof digest reaches results_ready; different or malformed digests are rejected');

  for (const mutate of [s => { s.payload.missionId = 'other'; }, s => { s.payload.requestId = 'other'; },
    s => { s.payload.candidate.id = 'other'; }, s => { s.payload.candidate.digest = contentDigest('other'); },
    s => { s.payload.candidate.sourceRunId = 'other'; }]) {
    const value = structuredClone(mismatch.terminal.state);
    const snapshot = structuredClone(mismatch.terminal.snapshot);
    mutate(snapshot);
    assert.throws(() => applyOperatorTestSnapshot(value, snapshot), error => error.code === 'PENDING_TEST_RECEIPT_MISMATCH');
    assert.deepEqual(value, mismatch.terminal.state);
  }
  const stale = structuredClone(mismatch.terminal.snapshot); stale.taskId = 'old-task';
  const untouched = structuredClone(mismatch.terminal.state); applyOperatorTestSnapshot(untouched, stale);
  assert.deepEqual(untouched, mismatch.terminal.state);
  console.log('PASS foreign and late receipts do not mutate another candidate');

  // A controlled shared-GPU-shaped receipt exercises the real retention policy;
  // it is a backend fixture, never a claim that this test used real hardware.
  const measured = await tested({ result: {
    environment: { source: 'local-shared-gpu', service: 'local-shared-gpu-adapter', liveHardware: true,
      executionMode: 'shared-host-gpu', publishable: false, requested: ['CPU'] },
    benchmark: [{ environment: 'CPU', value: 8, unit: 'us', metric: 'latency_p50', correctness: completeCorrectness(4) }],
    tracer: { format: 'operator-trace/v1', status: 'completed', events: [] },
    profiler: { format: 'operator-profile/v1', status: 'completed', metrics: {} },
  } });
  const measuredState = (await measured.settle()).state;
  assert.equal(measuredState.currentBest.candidateId, measuredState.iterationStats.pendingValidation.candidateId);
  assert.equal(measuredState.currentBest.verified, false);
  assert.equal(measuredState.currentBest.evidenceRunId, measuredState.benchmark.runId);
  assert.equal(measuredState.stage, 'evidence', 'receiving results cannot publish a Mission');
  console.log('PASS shared-GPU-shaped fixture updates current best through canonical Gate, with no publication');

  const refined = await fixture();
  const beforeTest = await refined.loadState();
  const frozenExperience = await refined.roundExperience.prepare({ state: beforeTest, mission: refined.mission,
    roundId: beforeTest.iterationStats.roundBudget.roundId });
  const frozenSelection = structuredClone(beforeTest.iterationStats.roundExperienceSelection);
  const repairClock = structuredClone(beforeTest.iterationStats.roundBudget);
  await refined.persistState(beforeTest);
  await refined.submit(); await refined.finish(); await refined.submit();
  await refined.finish({ status: 'failed', error: { code: 'CANDIDATE_CORRECTNESS_FAILED', phase: 'correctness', role: 'candidate', message: 'first architecture observation with boundary failure' },
    result: { environment: { liveHardware: false, hardware: 'cpu', architecture: 'x86_64', executionMode: 'cpu',
      device: 'fixture CPU', driverVersion: 'fixture' }, correctness: { passed: false }, benchmark: [] } });
  const refinedFeedback = await refined.service.settlePendingCandidate(refined.mission.id, refined.body);
  assert.deepEqual(refinedFeedback.state.iterationStats.resolvedTarget.architecture, ['x86_64']);
  assert.deepEqual(refinedFeedback.state.iterationStats.roundExperience, frozenExperience);
  const refinedContinuation = await refined.service.continuePendingCandidate(refined.mission.id, refined.body);
  assert.equal(refined.providerStarts.length, 1);
  assert.deepEqual(refinedContinuation.state.iterationStats.roundExperience, frozenExperience);
  assert.deepEqual(refinedContinuation.state.iterationStats.roundExperienceSelection, frozenSelection);
  assert.equal(refinedContinuation.state.iterationStats.roundBudget.deadlineAt, repairClock.deadlineAt);
  assert.equal(refinedContinuation.state.iterationStats.roundBudget.roundId, repairClock.roundId);
  assert.ok(refined.providerStarts[0].goal.includes('first architecture observation with boundary failure'));
  console.log('PASS first observed architecture preserves original frozen retrieval, failure prompt and repair deadline through queue/journal/Agent continuation');

  const failed = await tested({ status: 'failed', result: null,
    error: { code: 'CANDIDATE_CORRECTNESS_FAILED', phase: 'correctness', role: 'candidate', message: 'boundary wrong' } });
  const initialClock = (await failed.loadState()).iterationStats.roundBudget;
  const rejected = await failed.settle();
  assert.equal(rejected.state.decisionReview.resolution.outcome, 'reject');
  assert.equal(rejected.state.iterationStats.roundBudget.status, 'active');
  await failed.continue();
  assert.equal((await failed.loadState()).iterationStats.roundBudget.deadlineAt, initialClock.deadlineAt, 'repair shares original clock');
  assert.ok(failed.providerStarts[0].goal.includes('boundary wrong'));
  const compilation = await tested({ status: 'failed', result: null, error: {
    code: 'OPERATOR_CANDIDATE_EXCEPTION', phase: 'correctness', role: 'candidate',
    message: 'Error building extension: include/c10/core/impl/HermeticPyObjectTLS.h\noperator.cu(86): error C3493: kThreads capture missing',
  } });
  const compilationClock = (await compilation.loadState()).iterationStats.roundBudget;
  const compilationFeedback = await compilation.settle();
  assert.equal(compilationFeedback.state.iterationStats.pendingFeedback.status, 'ready');
  assert.equal(compilationFeedback.state.decisionReview.resolution.outcome, 'reject');
  assert.equal(compilation.providerStarts.length, 0, 'feedback never starts generation itself');
  await compilation.continue();
  assert.equal((await compilation.loadState()).iterationStats.roundBudget.deadlineAt, compilationClock.deadlineAt);
  assert.equal(compilation.providerStarts.length, 1);
  assert.ok(compilation.providerStarts[0].goal.includes('kThreads capture missing'));
  for (const overrides of [
    { status: 'failed', result: null, error: { code: 'REMOTE_UNREACHABLE', category: 'infrastructure', message: 'offline' } },
    { status: 'failed', result: null, error: { code: 'OPERATOR_REFERENCE_CACHE_FAILURE', role: 'backend', phase: 'correctness', message: 'cache input fingerprint failed' } },
    { status: 'cancelled', result: null },
  ]) {
    const f = await tested(overrides);
    await f.settle();
    assert.equal((await f.loadState()).iterationStats.round, 0);
    await assert.rejects(f.continue(), error => error.code === 'PENDING_FEEDBACK_NOT_READY');
    assert.equal(f.providerStarts.length, 0);
  }
  console.log('PASS candidate failure enters next prompt without renewing clock; infrastructure/cancel never trigger regeneration');

  const crashed = await tested();
  crashed.failNextSave();
  await assert.rejects(crashed.settle(), /state-save crash/);
  const recovery = await reconcileCommandJournal(await crashed.loadState(), { journal: crashed.journal, registry: crashed.registry });
  assert.deepEqual(recovery.blocked, []);
  await crashed.persistState(recovery.state);
  assert.equal((await crashed.loadState()).iterationStats.round, 1);
  crashed.failNextSave();
  await assert.rejects(crashed.continue(), /state-save crash/);
  const restarted = await reconcileCommandJournal(await crashed.loadState(), { journal: crashed.journal, registry: crashed.registry });
  assert.deepEqual(restarted.blocked, []);
  await crashed.persistState(restarted.state);
  assert.equal(crashed.providerStarts.length, 1, 'prepared recovery never starts another provider');
  assert.equal((await crashed.loadState()).iterationStats.roundFacts.previous.queueRequestId, crashed.terminal.state.benchmark.runId);
  console.log('PASS settlement and continuation state-save interruptions replay once');

  for (const phase of ['before', 'after']) {
    const interrupted = await tested();
    const originalClock = structuredClone((await interrupted.loadState()).iterationStats.roundBudget);
    interrupted.failObservationWrite(phase);
    await assert.rejects(interrupted.settle(), /injected (pre-write interruption|post-write response loss)/);
    const writesAtCrash = interrupted.writes();
    const originalSnapshot = await interrupted.loadState();
    assert.equal(originalSnapshot.iterationStats.pendingFeedback, undefined);
    const resumed = await reconcileCommandJournal(originalSnapshot, { journal: interrupted.journal, registry: interrupted.registry });
    assert.deepEqual(resumed.blocked, [], phase);
    await interrupted.persistState(resumed.state);
    assert.equal((await interrupted.experienceRepository.read()).records.length, 1);
    assert.equal(interrupted.writes(), writesAtCrash + (phase === 'before' ? 1 : 0), 'query a completed write; only authoritative absence permits retry');
    assert.equal(resumed.state.iterationStats.roundBudget.deadlineAt, originalClock.deadlineAt);
    assert.equal(interrupted.providerStarts.length, 0);
    assert.equal((await interrupted.settle()).status, 'skipped_idempotent');
  }
  const learningFailure = await tested({ status: 'failed', result: {},
    error: { code: 'CANDIDATE_CORRECTNESS_FAILED', phase: 'correctness', role: 'candidate', message: 'learnable boundary error' } });
  const learned = await learningFailure.settle();
  assert.equal(learned.state.iterationStats.experienceCollection.recorded, 1);
  assert.equal((await learningFailure.experienceRepository.read()).records[0].evidence.outcome, 'failed');
  await learningFailure.continue();
  assert.ok(learningFailure.providerStarts[0].goal.includes('test: failed'));

  const unverified = await tested(); unverified.allowProof(false);
  const skipped = await unverified.settle();
  assert.equal(skipped.state.iterationStats.experienceCollection.code, 'FIXTURE_EVIDENCE_UNVERIFIED');
  assert.equal(unverified.writes(), 0);
  assert.equal((await unverified.experienceRepository.read()).records.length, 0);

  const corrupt = await tested(); corrupt.failObservationWrite('after');
  await assert.rejects(corrupt.settle(), /post-write response loss/);
  await writeFile(corrupt.experienceFile, '{broken storage');
  const corruptBefore = await corrupt.loadState();
  const blockedRecovery = await reconcileCommandJournal(corruptBefore, { journal: corrupt.journal, registry: corrupt.registry });
  assert.equal(blockedRecovery.blocked.length, 1);
  assert.equal(blockedRecovery.blocked[0].code, 'COMMAND_RECOVERY_QUERY_FAILED');
  assert.equal(corrupt.writes(), 1, 'a corrupt query cannot authorize another write');
  assert.deepEqual(blockedRecovery.state, corruptBefore);
  assert.equal(await readFile(corrupt.experienceFile, 'utf8'), '{broken storage');
  console.log('PASS observation-before/after-write recovery, verified failure learning, unverified skip and corrupt-store barrier');

  const editedRecovery = await tested();
  editedRecovery.failNextSave();
  await assert.rejects(editedRecovery.settle(), /state-save crash/);
  await writeFile(path.join(editedRecovery.workspace, 'run.py'), '# edited before restart');
  const persistedBeforeReplay = await editedRecovery.loadState();
  const refusedReplay = await reconcileCommandJournal(persistedBeforeReplay, { journal: editedRecovery.journal, registry: editedRecovery.registry });
  assert.equal(refusedReplay.blocked.length, 1);
  assert.equal(refusedReplay.blocked[0].code, 'PENDING_CANDIDATE_WORKSPACE_CHANGED');
  assert.deepEqual(refusedReplay.state, persistedBeforeReplay);
  assert.equal(await readFile(path.join(editedRecovery.workspace, 'run.py'), 'utf8'), '# edited before restart');
  console.log('PASS replay rechecks workspace before deterministic apply and preserves intervening edits');

  const limited = await tested();
  const ready = (await limited.settle()).state;
  for (const mutate of [
    s => { s.iterationStats.loopStatus = 'stopped'; },
    s => { s.missionBudgetMs = 1; s.missionBudgetStartedAt = new Date(Date.now() - 1000).toISOString(); },
    s => { s.missions[0].testScenario = { fixedRounds: 1 }; },
    s => { s.agent.resourceRelease = { confirmed: false }; },
    s => { s.workflowRecovery = { commandRecovery: { status: 'blocked' } }; },
  ]) {
    const blocked = structuredClone(ready); mutate(blocked);
    const original = structuredClone(blocked);
    assert.throws(() => preparePendingContinuation(blocked, { missionId: blocked.activeMissionId, ...limited.body }));
    assert.deepEqual(blocked, original, 'failed admission cannot clear pending state or renew clocks');
  }
  ready.testMatrix.seed = 999;
  await limited.persistState(ready);
  await assert.rejects(limited.continue(), error => error.code === 'PENDING_FEEDBACK_CONTRACT_CHANGED');
  assert.equal(limited.providerStarts.length, 0);
  console.log('PASS stopped/expired/fixed-limit/release/recovery and changed contract cannot admit generation');

  // Corrupt the real experience store after receiving a test, then reopen the
  // durable state/journal. A failed next-round read must not consume feedback.
  const readFault = await tested();
  const accepted = (await readFault.settle()).state;
  const storeBytes = await readFile(readFault.experienceFile);
  await writeFile(readFault.experienceFile, '{broken read');
  readFault.failNextSave();
  await assert.rejects(readFault.continue(), /state-save crash/);
  const diagnosticReplay = await reconcileCommandJournal(await readFault.loadState(), { journal: readFault.journal, registry: readFault.registry });
  assert.equal(diagnosticReplay.blocked.length, 0);
  assert.equal(diagnosticReplay.replayed.length, 1);
  assert.equal(readFault.providerStarts.length, 0);
  await readFault.persistState(diagnosticReplay.state);
  await assert.rejects(readFault.continue(), e => e.code === 'EXPERIENCE_STORE_CORRUPT');
  const failedRead = await readFault.loadState();
  const failure = failedRead.iterationStats.generationPreparationFailure;
  assert.equal(failure.effectsStarted, false);
  assert.equal(failedRead.iterationStats.roundExperienceStatus.status, 'failed');
  assert.equal(readFault.providerStarts.length, 0);
  for (const key of ['pendingValidation', 'pendingTest', 'pendingFeedback', 'roundBudget', 'roundFacts']) {
    assert.deepEqual(failedRead.iterationStats[key], accepted.iterationStats[key], `read failure retains ${key}`);
  }
  assert.equal(await readFile(readFault.experienceFile, 'utf8'), '{broken read');
  await assert.rejects(readFault.continue(), e => e.code === 'EXPERIENCE_STORE_CORRUPT');
  assert.deepEqual((await readFault.loadState()).iterationStats.generationPreparationFailure.roundBudget, failure.roundBudget);
  await writeFile(readFault.experienceFile, storeBytes);
  const retry = await readFault.continue();
  assert.equal(readFault.providerStarts.length, 1);
  assert.deepEqual(retry.state.iterationStats.roundBudget, failure.roundBudget);
  assert.equal(retry.state.missionBudgetStartedAt, accepted.missionBudgetStartedAt);
  assert.equal(retry.state.iterationStats.generationPreparationFailure, null);
  assert.equal(retry.state.iterationStats.lastPendingContinuation.testRunId, accepted.benchmark.runId);
  assert.equal((await readFault.continue()).status, 'skipped_idempotent');
  assert.equal(readFault.providerStarts.length, 1);
  console.log('PASS real corrupt read persists across reload; feedback and admitted next-round clock survive retry');
} finally {
  for (const queue of queues) await queue.dispose();
  await rm(root, { recursive: true, force: true });
}

// P4 uses the same durable repository/journal/queue fixture and public command
// handlers. An injected CPU verifier is explicit; no production CPU qualification,
// hardware, provider, network or performance experiment is performed.
{
  const { buildIterationPlanningContext, ITERATION_PLAN_SCHEMA } = await import('../client-runtime/candidate-generation/iteration-plan.mjs');
  const { observeCandidateSource } = await import('../client-runtime/candidate-generation/source-observation.mjs');
  const { inspectCandidateDiff, finalizeCandidateAdmission } = await import('../client-runtime/candidate-generation/admission.mjs');
  const failures = [];
  const queueStart = queues.length;
  const check = async (name, body) => { try { await body(); console.log('[p4-pending-feedback] PASS ' + name); }
    catch (error) { failures.push({ name, error }); console.error('[p4-pending-feedback] FAIL ' + name + ': ' + error.stack); } };
  const make = async ({ failAnnotation = null, proof = 'complete', secondKnowledge = false, noSourceEdit = false, rangeSourceEdit = false, tamperRange = false, tamperBinding = null } = {}) => {
    const f = await fixture();
    const state = await f.loadState(), roundId = state.iterationStats.roundBudget.roundId;
    const knowledge = [];
    for (let i = 0; i < (secondKnowledge ? 2 : 1); i++) knowledge.push((await f.experiences.create({
      projectId: f.mission.projectId, title: 'One bounded source experiment ' + i, content: 'Retain the original oracle and fixed test cases.', author: 'P4 CPU fixture' })).experience);
    const retrieved = await f.experiences.retrieveWithSelection({ projectId: f.mission.projectId, missionId: f.mission.id, roundId,
      scope: { operator: 'identity', hardware: ['cpu'], dtype: ['float32'], shape: { N: 1 } } });
    const parentText = baselineCode, childText = noSourceEdit ? candidateCode : baselineCode.replace('def run(inputs): return inputs', 'def run(inputs): return inputs + 0');
    await writeFile(path.join(f.workspace, 'run.py'), childText);
    const diff = await workspaceManager.captureDiff(f.workspace), sourceRunId = state.agent.runId;
    const parentDigest = contentDigest(rangeSourceEdit ? '' : 'P4 frozen source parent');
    const parentSource = observeCandidateSource({ mission: f.mission, candidate: { patchDigest: parentDigest, sourceRunId },
      sourceFiles: { 'run.py': parentText }, requiredFiles: ['run.py'] });
    let catalog = buildIterationPlanningContext({ mission: f.mission, runId: sourceRunId, roundId,
      requireValidatedPlan: true, experienceContext: retrieved.context,
      ...(noSourceEdit ? {} : { experimentStart: { mode: rangeSourceEdit ? 'initial' : 'controlled', patchDigest: parentDigest, sourceObservation: parentSource } }) });
    // Exact pre-v2 controlled-source fixture: a bounded expression replacement is
    // not a numeric-parameter proof and must keep causal isolation unknown.
    if (!noSourceEdit && !rangeSourceEdit) { const { catalogDigest, ...body } = catalog; body.contractVersion = 'operator-studio.iteration-planning/v1'; catalog = { ...body, catalogDigest: contentDigest(canonicalJson(body)) }; }
    const factor = 'one bounded return expression';
    const iterationPlan = { schemaVersion: ITERATION_PLAN_SCHEMA, hypothesis: 'Test one equivalent return expression.',
      changeScope: [{ file: 'run.py', symbol: 'run', change: noSourceEdit ? 'Describe an action without implementing it.' : 'Replace only the return expression.' }],
      evidenceRefs: [], priorAttempts: [], expectedEffect: { metric: 'latency_p50', direction: 'decrease', reason: 'A hypothesis only.' },
      falsification: 'Reject incorrect or unqualified comparison.', assumptions: ['Source proof is not causal proof.'],
      ...(noSourceEdit || rangeSourceEdit ? {} : { experiment: { parentPatchDigest: parentDigest, factor,
        edit: { file: 'run.py', before: 'def run(inputs): return inputs', after: 'def run(inputs): return inputs + 0' } } }),
      knowledgeUse: knowledge.map(row => ({ knowledge: { id: row.id, version: row.version }, action: 'Change only the declared return expression.',
        singleVariableIntent: { factor, parameters: {} }, expectedObservation: 'Use the original qualified test result.',
        failureCondition: 'Incorrect output or no usable comparison.', implementation: { changeScopeIndex: 0, experimentFactor: factor,
          ...(rangeSourceEdit ? { sourceRange: { startLine: 2, endLine: 2 } } : {}) } })) };
    const inspected = inspectCandidateDiff({ agentResult: { candidates: [{ id: 'p4-declared', files: 'run.py', iterationPlan }], recommendedCandidate: 'p4-declared' },
      manifest: diff, provider: { slug: 'fixture', name: 'Fixture' }, runId: sourceRunId });
    const admitted = finalizeCandidateAdmission({ mission: f.mission, admission: inspected, workspaceFiles: ['run.py', 'helper.py'],
      entryContent: childText, sourceFiles: { 'run.py': childText }, planningContext: catalog,
      runHistory: [], round: 0, provider: { slug: 'fixture', name: 'Fixture' } });
    assert.equal(admitted.candidateValidation.passed, true, JSON.stringify(admitted.candidateValidation));
    const candidate = admitted.verifiedCandidates[0];
    if (tamperRange) candidate.iterationPlanning.knowledgeUse[0].sourceApplication.rangeDigest = contentDigest('foreign source range');
    if (tamperBinding) candidate.iterationPlanning.knowledgeUseBinding[tamperBinding] = tamperBinding.endsWith('Digest') ? contentDigest('P4 foreign ' + tamperBinding) : 'P4-foreign-' + tamperBinding;
    state.candidateEvaluations = [candidate]; state.appliedCandidateId = candidate.id;
    state.agent.planningContext = catalog;
    state.iterationStats.roundExperience = retrieved.context; state.iterationStats.roundExperienceSelection = retrieved.selection;
    state.iterationStats.pendingValidation = await f.store.freeze({ state, mission: f.mission, candidate, workspace: f.workspace, diff });
    f.body.manifestDigest = state.iterationStats.pendingValidation.manifestDigest;
    await f.persistState(state);
    let observationWrites = 0, annotationCalls = 0, probeCalls = 0, failureUsed = false;
    const rounds = createRoundExperienceService({ experienceService: { ...f.experiences,
      recordObservation: async input => { observationWrites++; return f.experiences.recordObservation(input); },
      recordVerifiedAnnotation: async (...args) => {
        annotationCalls++;
        if (!failureUsed && failAnnotation && annotationCalls === 2 && failAnnotation === 'before') { failureUsed = true; throw Error('P4 annotation pre-write interruption'); }
        const result = await f.experiences.recordVerifiedAnnotation(...args);
        if (!failureUsed && failAnnotation && annotationCalls === 2 && failAnnotation === 'after') { failureUsed = true; throw Error('P4 annotation post-write response loss'); }
        return result;
      } },
      resolveAccess: ({ mission }) => ({ projectId: mission.projectId, allowedProjectIds: [] }),
      verifyObservationEvidence: async ({ state, observation }) => ({ verified: true, evidence: observation.evidence,
        summary: 'P4 independent CPU software evidence fixture; not hardware or causal qualification.',
        scopeSource: { evidence: structuredClone(observation.evidence),
          packageDigest: `sha256:${observation.evidence.packageDigest.replace(/^sha256:/u, '')}`,
          acceptance: { digest: `sha256:${observation.evidence.acceptanceDigest.replace(/^sha256:/u, '')}`, semanticDigest: f.mission.semanticSnapshot.digest,
            testSpecDigest: contentDigest(canonicalJson(f.mission.semanticSnapshot.testSpec)) }, testSpec: structuredClone(f.mission.semanticSnapshot.testSpec) },
        ...(proof === 'legacy' ? {} : { resultSource: { taskId: proof === 'missing-task' ? undefined : proof === 'wrong-task' ? 'foreign-task' : state.benchmark.testTaskId,
          resultDigest: proof === 'wrong-digest' ? contentDigest('foreign raw result') : contentDigest(canonicalJson(state.benchmark.result)) } }) }),
      prepareObservationEvidence: async () => { probeCalls++; throw Error('P4 feedback must not probe a device'); },
      readPendingCandidate: reference => f.store.read(reference),
      timers: { setTimeout, clearTimeout }, timeoutMs: 3000 });
    const registry = { ...f.registry, ...createPendingFeedbackCommands({ runCommand: f.registry.runs, roundExperience: rounds,
      readTask: f.queue.readTask, readPendingCandidate: f.store.read, verifyWorkspace: f.store.verifyWorkspace,
      workspaceForMission: () => f.workspace, captureDiff: workspaceManager.captureDiff }) };
    const service = createCandidateValidationService({ loadState: f.loadState, persistState: f.persistState, executeCommand, journal: f.journal, registry,
      guardSupportedRuntimeAction: unexpected, guardMutation: unexpected, guardWorkflowTransition: unexpected, readPendingCandidate: f.store.read });
    await f.submit(); await f.finish(); await f.submit();
    const testing = await f.loadState();
    const result = { speedup: 999, environment: { liveHardware: false, hardware: 'cpu', executionMode: 'cpu', requested: ['CPU'] },
      benchmark: [{ environment: 'CPU', value: 10, unit: 'us', metric: 'latency_p50', correctness: completeCorrectness(4) }],
      experienceEvidence: { missionId: f.mission.id, candidateId: candidate.id, runId: testing.benchmark.runId,
        patchDigest: candidate.patchDigest, packageDigest: contentDigest('P4 original package'), environmentDigest: contentDigest('P4 original environment'),
        acceptanceDigest: contentDigest('P4 original acceptance'), hardware: 'cpu', executionMode: 'cpu', outcome: 'passed', operation: 'test' } };
    await f.finish({ result });
    const settle = () => service.settlePendingCandidate(f.mission.id, f.body);
    const latestPlan = async () => {
      const entries = await f.journal.entriesAfter(0), row = entries.filter(entry => entry.type === 'settle-pending-candidate').at(-1);
      assert.ok(row?.intent?.experiencePlan, 'original command intent must freeze its public experience plan before any effect');
      return row.intent.experiencePlan;
    };
    return { ...f, registry, service, rounds, candidate, knowledge, settle, latestPlan,
      counts: () => ({ observationWrites, annotationCalls, probeCalls }) };
  };
  try {
    await check('complete product feedback binds separate original identities and one grouped effect', async () => {
      const f = await make(), before = await f.loadState(), settled = await f.settle(), plan = await f.latestPlan();
      assert.ok(before.candidateEvaluations.some(row => row.id === f.candidate.id), 'the original candidate starts in the active pool');
      assert.equal(settled.state.decisionReview.resolution.outcome, 'reject', 'feedback retains the original Gate rejection');
      assert.equal(settled.state.candidateEvaluations.some(row => row.id === f.candidate.id), false, 'original-source feedback must not restore the rejected active candidate');
      assert.deepEqual(settled.state.benchmark.result, before.benchmark.result, 'collection must preserve the original raw test result');
      const originalGate = canonicalJson(settled.state.benchmark.evidenceDecision);
      const originalDisposition = canonicalJson(settled.state.decisionReview.resolution);
      assert.ok(plan.knowledgeFeedback); assert.equal(plan.knowledgeFeedback.templates.length, 3);
      assert.deepEqual(plan.knowledgeFeedback.audit.planned, f.knowledge.map(row => ({ id: row.id, version: row.version })));
      assert.deepEqual(plan.knowledgeFeedback.audit.applied, plan.knowledgeFeedback.audit.planned);
      const templates = plan.knowledgeFeedback.templates;
      assert.deepEqual(templates.map(row => row.input.feedback.type === 'effect' ? 'effect' : row.input.feedback.stage), ['planned', 'applied', 'effect']);
      for (const row of templates) {
        assert.equal(Object.hasOwn(row.input.feedback.bindings, 'observation'), false);
        assert.equal(row.input.feedback.bindings.planDigest, contentDigest(canonicalJson(f.candidate.iterationPlan)));
        assert.equal(row.input.feedback.bindings.testSpecDigest, before.iterationStats.pendingValidation.testSpecDigest);
        assert.equal(row.input.feedback.bindings.environmentDigest, before.benchmark.result.experienceEvidence.environmentDigest.replace(/^sha256:/u, ''));
        assert.equal(row.input.feedback.bindings.candidateDigest, f.candidate.patchDigest.replace(/^sha256:/u, ''));
        assert.equal(row.input.feedback.bindings.acceptanceDigest, before.benchmark.result.experienceEvidence.acceptanceDigest.replace(/^sha256:/u, ''));
      }
      const applied = templates[1].input.feedback;
      assert.equal(applied.bindings.actualDiffDigest, f.candidate.workspaceDiffWitness.actualDiffDigest);
      assert.notEqual(applied.bindings.actualDiffDigest, applied.bindings.candidateDigest);
      assert.equal(templates[2].input.feedback.attribution.conclusion, 'inconclusive');
      assert.equal(templates[2].input.feedback.attribution.changeIsolation, 'unknown');
      assert.equal(templates[2].input.feedback.facts.performance, 'unknown', 'worker speedup=999 is not a matched comparison');
      const repository = await f.experienceRepository.read(), observations = repository.records.filter(row => row.kind === 'observation'), annotations = repository.records.filter(row => row.kind === 'annotation');
      assert.equal(observations.length, 1); assert.equal(annotations.length, 3);
      for (const annotation of annotations) { assert.equal(annotation.source, 'application'); assert.equal(annotation.verification.publishable, false);
        assert.deepEqual(annotation.feedback.bindings.observation, { id: observations[0].id, version: observations[0].version }); }
      assert.equal(settled.state.iterationStats.experienceCollection.recorded, 1);
      assert.equal(settled.state.iterationStats.experienceCollection.knowledgeFeedback.records.length, 3);
      const revision = repository.revision; assert.equal((await f.settle()).status, 'skipped_idempotent');
      assert.equal((await f.experienceRepository.read()).revision, revision); assert.equal(f.providerStarts.length, 0); assert.equal(f.counts().probeCalls, 0);
      const replayed = await f.loadState();
      assert.equal(canonicalJson(replayed.benchmark.evidenceDecision), originalGate);
      assert.equal(canonicalJson(replayed.decisionReview.resolution), originalDisposition);
      assert.equal(replayed.candidateEvaluations.some(row => row.id === f.candidate.id), false);
    });
    await check('partial annotations remain absent and journal replay fills only original missing records', async () => {
      for (const phase of ['before', 'after']) {
        const f = await make({ failAnnotation: phase }), before = await f.loadState(), clock = structuredClone(before.iterationStats.roundBudget);
        await assert.rejects(f.settle(), /P4 annotation (pre-write interruption|post-write response loss)/);
        const plan = await f.latestPlan(), planBytes = canonicalJson(plan), current = await f.loadState();
        assert.equal(current.iterationStats.pendingFeedback, undefined);
        const entry = (await f.journal.entriesAfter(0)).filter(row => row.type === 'settle-pending-candidate').at(-1);
        const disposition = await f.registry['settle-pending-candidate'].recover({ state: current, body: f.body, intent: entry.intent, effectId: entry.effectId });
        assert.equal(disposition.status, 'not_started'); assert.ok(disposition.progress);
        assert.equal(disposition.progress.observation.status, 'recorded');
        assert.ok(disposition.progress.annotations.some(row => row.status === 'absent'));
        const recordedBefore = disposition.progress.annotations.filter(row => row.status === 'recorded').map(row => row.id);
        assert.equal(recordedBefore.length, phase === 'before' ? 1 : 2);
        const repaired = await reconcileCommandJournal(current, { journal: f.journal, registry: f.registry });
        assert.deepEqual(repaired.blocked, []); await f.persistState(repaired.state);
        const after = await f.experienceRepository.read(), annotations = after.records.filter(row => row.kind === 'annotation');
        assert.equal(after.records.filter(row => row.kind === 'observation').length, 1); assert.equal(annotations.length, 3);
        assert.ok(recordedBefore.every(id => annotations.some(row => row.id === id)));
        assert.equal(canonicalJson(await f.latestPlan()), planBytes, 'replay cannot refreeze current knowledge or rewrite templates');
        assert.equal((await f.loadState()).iterationStats.roundBudget.deadlineAt, clock.deadlineAt);
        assert.equal(f.providerStarts.length, 0); assert.equal(f.counts().probeCalls, 0);
      }
    });
    await check('weak or wrong complete-result proof records facts as unknown rather than worker gain', async () => {
      for (const proof of ['legacy', 'missing-task', 'wrong-task', 'wrong-digest']) {
        const f = await make({ proof }); await f.settle(); const plan = await f.latestPlan();
        assert.ok(plan.knowledgeFeedback.gaps.includes('knowledge-complete-result-proof-unavailable'));
        const effect = plan.knowledgeFeedback.templates.find(row => row.input.feedback.type === 'effect');
        assert.ok(effect); assert.equal(effect.input.feedback.facts.performance, 'unknown');
        assert.equal(effect.input.feedback.attribution.conclusion, 'inconclusive'); assert.equal(f.counts().probeCalls, 0);
      }
    });
    await check('ID and prose without a controlled source edit remain planned and multiple refs share one effect', async () => {
      const missing = await make({ noSourceEdit: true }); await missing.settle(); const unused = await missing.latestPlan();
      assert.equal(unused.knowledgeFeedback.audit.applied.length, 0);
      assert.ok(unused.knowledgeFeedback.gaps.includes('knowledge-actual-source-adoption-unproven'));
      assert.ok(unused.knowledgeFeedback.templates.every(row => row.input.feedback.type !== 'effect' && row.input.feedback.stage !== 'applied'));
      const multi = await make({ secondKnowledge: true }); await multi.settle(); const grouped = await multi.latestPlan();
      const effects = grouped.knowledgeFeedback.templates.filter(row => row.input.feedback.type === 'effect');
      assert.equal(effects.length, 1); assert.equal(effects[0].input.feedback.knowledge.length, 2);
      assert.equal(effects[0].input.feedback.attribution.conclusion, 'inconclusive');
    });
    await check('host-associated changed source range supports usage facts without semantic, branch or causal promotion', async () => {
      const f = await make({ rangeSourceEdit: true }); await f.settle(); const plan = await f.latestPlan();
      assert.equal(plan.knowledgeFeedback.audit.applied.length, 1);
      assert.equal(plan.knowledgeFeedback.audit.actualUse, 'source-mapped');
      assert.equal(plan.knowledgeFeedback.audit.sourceMappingScope, 'agent-associated-changed-range-not-semantic-adoption');
      const usage = plan.knowledgeFeedback.templates.find(row => row.input.feedback.stage === 'applied');
      assert.match(usage.input.content, /host_diff_source_range/);
      assert.match(usage.input.feedback.reason, /semantic adoption, branch execution and causal effect remain unknown/);
      const effect = plan.knowledgeFeedback.templates.find(row => row.input.feedback.type === 'effect');
      assert.equal(effect.input.feedback.attribution.conclusion, 'inconclusive');
      assert.equal(effect.input.feedback.attribution.changeIsolation, 'unknown');
      assert.equal(f.counts().probeCalls, 0); assert.equal(f.providerStarts.length, 0);
      const tampered = await make({ rangeSourceEdit: true, tamperRange: true }); await tampered.settle();
      const rejected = await tampered.latestPlan();
      assert.equal(rejected.knowledgeFeedback.audit.applied.length, 0);
      assert.ok(rejected.knowledgeFeedback.gaps.includes('knowledge-actual-source-adoption-unproven'));
    });
    await check('prepared state-save interruption reuses archived annotations without new versions or resurrection', async () => {
      const f = await make(); f.failNextSave(); await assert.rejects(f.settle(), /state-save crash/);
      const plan = await f.latestPlan(), all = await f.experienceRepository.read(), annotation = all.records.find(row => row.kind === 'annotation');
      await f.experiences.update(annotation.id, { status: 'archived' }, { projectId: f.mission.projectId, expectedVersion: annotation.version });
      const frozen = await f.experienceRepository.read(), counts = f.counts();
      const replay = await reconcileCommandJournal(await f.loadState(), { journal: f.journal, registry: f.registry });
      assert.deepEqual(replay.blocked, []); await f.persistState(replay.state);
      assert.deepEqual(await f.experienceRepository.read(), frozen); assert.deepEqual(f.counts(), counts);
      assert.equal((await f.experienceRepository.read()).records.filter(row => row.id === annotation.id).at(-1).status, 'archived');
      assert.equal(canonicalJson(await f.latestPlan()), canonicalJson(plan));
    });
    await check('each changed original plan/source/diff/context binding rejects or remains unadopted', async () => {
      for (const tamperBinding of ['planDigest', 'candidateDigest', 'sourceRunId', 'sourceSetDigest', 'actualDiffDigest', 'contextId', 'roundId']) {
        const f = await make({ tamperBinding });
        let rejected = false;
        try { await f.settle(); } catch (error) { assert.match(error.code || '', /^(ROUND_EXPERIENCE_|EXPERIENCE_|PENDING_)/u); rejected = true; }
        const rows = (await f.experienceRepository.read()).records.filter(row => row.kind === 'annotation');
        assert.equal(rows.some(row => row.feedback.type === 'effect' || row.feedback.stage === 'applied'), false, tamperBinding);
        if (!rejected) {
          const plan = await f.latestPlan(); assert.ok(plan.knowledgeFeedback.gaps.length > 0, tamperBinding);
          assert.equal(plan.knowledgeFeedback.audit.applied.length, 0, tamperBinding);
        }
        assert.equal(f.counts().probeCalls, 0);
      }
    });
    await check('ordinary collect reuses the same binding and annotations without a per-round GPU probe', async () => {
      const f = await make(); await f.settle(); const state = await f.loadState();
      const original = await f.experienceRepository.read(), annotations = original.records.filter(row => row.kind === 'annotation').map(row => row.id);
      const mission = { ...f.mission, executionMode: 'iterate' };
      state.missions = state.missions.map(row => row.id === mission.id ? mission : row);
      const collected = await f.rounds.collect({ state, mission });
      assert.equal(collected.existing, 1); assert.equal(collected.recorded, 0);
      assert.deepEqual(collected.records[0].knowledgeFeedback.records.map(row => row.id), annotations);
      assert.deepEqual(await f.experienceRepository.read(), original); assert.equal(f.counts().probeCalls, 0);
      assert.equal(f.providerStarts.length, 0);
    });
    await check('legacy no-knowledge plans keep observation-only recovery and no annotation migration', async () => {
      const f = await tested(); await f.settle();
      const state = await f.loadState(), plan = await f.roundExperience.preparePendingCollection({ state, mission: f.mission });
      assert.equal(Object.hasOwn(plan, 'knowledgeFeedback'), false); const before = canonicalJson(plan);
      const inspect = await f.roundExperience.inspectPendingCollection({ state, mission: f.mission, plan });
      assert.equal(inspect.status, 'recorded'); assert.equal(Object.hasOwn(inspect.collection, 'knowledgeFeedback'), false);
      assert.equal(canonicalJson(plan), before); assert.equal((await f.experienceRepository.read()).records.filter(row => row.kind === 'annotation').length, 0);
    });
  } finally {
    for (const queue of queues.slice(queueStart)) await queue.dispose();
    const absolute = await realpath(root), parent = await realpath(os.tmpdir());
    const relative = path.relative(parent, absolute);
    assert.equal(path.relative(path.resolve(root), absolute), '', 'cleanup must keep the originally resolved test-root identity');
    assert.ok(relative && !path.isAbsolute(relative) && path.dirname(relative) === '.'
      && path.basename(relative) === relative && relative.startsWith('pending-feedback-'),
      'cleanup target must be one owned direct child of the resolved platform temporary directory');
    const { lstat: p4CleanupLstat } = await import('node:fs/promises');
    const target = await p4CleanupLstat(absolute);
    assert.ok(target.isDirectory() && !target.isSymbolicLink(), 'cleanup target must remain a real directory');
    await rm(absolute, { recursive: true, force: true });
  }
  if (failures.length) { process.exitCode = 1; console.error(new AggregateError(failures.map(value => value.error), 'P4 pending feedback failures: ' + failures.map(value => value.name).join('; '))); }
}
