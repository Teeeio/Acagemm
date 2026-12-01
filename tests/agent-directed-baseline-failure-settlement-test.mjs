// CPU receipt fixtures through the real projection, progress, feedback command
// and durable journal. No Provider, Runtime, device task or hardware is started.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { applyOperatorTestSnapshot, matchesOperatorTestSnapshot } from '../client-runtime/operator-test-evidence.mjs';
import { captureCandidateRun, createCandidateEvidenceView, inspectCandidateCapacity,
  prepareAgentDirectedRound } from '../client-runtime/agent-directed-iteration.mjs';
import { createBenchmarkProjectionService } from '../client-runtime/application/benchmark-projection-service.mjs';
import { createPendingTestProgressService } from '../client-runtime/application/pending-test-progress-service.mjs';
import { createPendingFeedbackCommands } from '../client-runtime/application/pending-feedback-commands.mjs';
import { createCommandJournal, executeCommand } from '../client-runtime/command-journal.mjs';
import { ensureRoundBudgetStarted } from '../client-runtime/round-budget-contract.mjs';
import { completeCorrectness } from '../client-runtime/correctness-coverage.mjs';

const temporaryParent = await realpath(os.tmpdir());
const root = await realpath(await mkdtemp(path.join(temporaryParent, 'directed-baseline-failure-')));
const now = Date.now();
const clone = value => JSON.parse(JSON.stringify(value));
const digest = character => `sha256:${character.repeat(64)}`;
const unexpected = () => { throw new Error('No new Run, test submission, collection or mutable Workspace access is permitted.'); };

function fixtureState(mode = 'sync') {
  const mission = { id: 'baseline-failure-mission', projectId: 'cpu-project', executionMode: 'generate-only',
    hardware: ['CPU'], metric: 'kernel_sum_mean_us', goal: 'Preserve the fixed operator and independent reference.',
    iterationPolicy: { kind: 'agent-directed-v1', scheduling: mode, maxInFlight: mode === 'sync' ? 1 : 2 },
    semanticSnapshot: { digest: digest('a') }, testScenario: { fixedRounds: 18 } };
  const state = { stateVersion: 0, activeMissionId: mission.id, missions: [mission], stage: 'validation',
    missionPaused: false, missionBudgetStartedAt: new Date(now - 10000).toISOString(), missionBudgetMs: 9000000,
    agent: { runId: 'generation-1', runtimeKind: 'claude-code', status: 'completed', currentAction: null,
      resourceRelease: { confirmed: true, status: 'confirmed' } },
    researchAgent: { status: 'idle' }, testMatrix: { correctnessCases: 24, environments: ['CPU'], stages: ['correctness', 'benchmark'] },
    baseline: { required: true, status: 'missing', kind: 'pytorch_reference', evidence: null,
      source: { authority: 'upstream', repository: 'cpu-fixture', commit: 'original', path: 'reference.py', expandedSingleFile: true } },
    benchmark: { status: 'idle' }, currentBest: { candidateId: null, value: null, verified: false },
    candidateEvaluations: [], decisionReview: { status: 'idle' }, runtimeEvents: [], auditEvents: [],
    failureRecords: [], runHistory: [], workflowRecovery: {},
    iterationStats: { round: 0, loopStatus: 'running', generationStartRunIds: ['generation-1'] } };
  ensureRoundBudgetStarted(state, { nowMs: now - 5000 });
  const candidate = { id: 'candidate-1', sourceRunId: state.agent.runId, patchDigest: digest('b') };
  state.candidateEvaluations.push(candidate); state.appliedCandidateId = candidate.id;
  const frozen = { missionId: mission.id, manifestDigest: digest('c'), sourceRunId: candidate.sourceRunId,
    candidateId: candidate.id, patchDigest: candidate.patchDigest, semanticDigest: mission.semanticSnapshot.digest,
    roundId: state.iterationStats.roundBudget.roundId, files: [], createdAt: new Date(now - 4000).toISOString() };
  const record = captureCandidateRun(state, frozen);
  record.benchmark = { status: 'running', runId: 'baseline-run-1', testTaskId: 'baseline-task-1',
    remoteTaskId: 'original-backend-task-1', purpose: 'baseline', pendingManifestDigest: frozen.manifestDigest,
    baselineKind: 'pytorch_reference', baselineSource: clone(state.baseline.source), matrix: clone(state.testMatrix),
    candidate: { id: 'independent-reference', digest: digest('d'), sourceRunId: 'original-reference' },
    resourceRelease: { confirmed: false, status: 'active', evidenceRef: 'original-claim-1' } };
  record.pendingTest = { manifestDigest: record.manifestDigest, status: 'baseline_running',
    baseline: { taskId: record.benchmark.testTaskId, runId: record.benchmark.runId } };
  return state;
}

function baselineSnapshot(state, { unusable = 'unsettled', released = true } = {}) {
  const record = state.iterationStats.candidateRuns[0], benchmark = record.benchmark;
  return { taskId: benchmark.testTaskId, remoteTaskId: benchmark.remoteTaskId, status: 'completed', progress: 100,
    completedAt: new Date(now).toISOString(), durationMs: 1500,
    resourceRelease: { confirmed: released, status: released ? 'confirmed' : 'unconfirmed', evidenceRef: 'original-exit-1' },
    payload: { missionId: state.activeMissionId, requestId: benchmark.runId, purpose: 'baseline', candidate: clone(benchmark.candidate) },
    result: { environment: { liveHardware: false, requested: ['CPU'], limitation: 'Injected CPU receipt only.' },
      benchmark: [{ environment: 'CPU', profile: 'primary', metric: 'kernel_sum_mean_us', unit: 'us', value: 12,
        settled: unusable !== 'unsettled', settlements: 8, correctness: completeCorrectness(24),
        ...(unusable === 'incomparable' ? { comparisonUsable: false } : {}) }] } };
}

async function services(state, name, snapshots) {
  const directory = path.join(root, name), calls = [], reads = [];
  const readTask = async taskId => { reads.push(taskId); assert.ok(snapshots.has(taskId)); return clone(snapshots.get(taskId)); };
  const journal = createCommandJournal({ filePath: path.join(directory, 'journal.jsonl') });
  const registry = createPendingFeedbackCommands({ runCommand: {}, readTask,
    readPendingCandidate: async pending => {
      const record = state.iterationStats.candidateRuns.find(row => row.manifestDigest === pending.manifestDigest);
      return { manifestDigest: pending.manifestDigest, manifest: { mission: clone(state.missions[0]), semanticSnapshot: clone(state.missions[0].semanticSnapshot),
        testMatrix: clone(state.testMatrix), candidate: clone(record.candidate) } };
    },
    verifyWorkspace: unexpected, workspaceForMission: unexpected, captureDiff: unexpected,
    roundExperience: { preparePendingCollection: unexpected, writePendingCollection: unexpected, inspectPendingCollection: unexpected },
    now: () => new Date(now + 1000) });
  const projection = createBenchmarkProjectionService({ operatorTestQueue: { get: readTask }, applyOperatorTestSnapshot,
    artifactDirForMission: () => path.join(directory, 'artifacts'), mkdir, writeFile, path });
  const progress = createPendingTestProgressService({
    missionState: { mergeMissionRuntimeView: (_current, view) => view }, benchmarkProjection: projection, journal, registry,
    persistState: async value => { value.stateVersion++; return value; },
    executeCommand: async input => {
      calls.push({ type: input.type, body: clone(input.body) });
      assert.equal(input.type, 'settle-pending-candidate', 'An unusable baseline cannot admit generation or another test.');
      return executeCommand(input);
    } });
  return { progress, projection, journal, calls, reads, directory };
}

function assertReceiptPreserved(record, snapshot) {
  assert.equal(record.benchmark.status, snapshot.resourceRelease.confirmed ? 'complete' : 'running');
  assert.equal(record.benchmark.testTaskId, snapshot.taskId);
  assert.equal(record.benchmark.runId, snapshot.payload.requestId);
  assert.equal(record.benchmark.remoteTaskId, snapshot.remoteTaskId);
  assert.equal(record.benchmark.purpose, 'baseline');
  assert.equal(record.benchmark.pendingManifestDigest, record.manifestDigest);
  assert.deepEqual(record.benchmark.candidate, snapshot.payload.candidate);
  assert.deepEqual(record.benchmark.result, snapshot.result);
  assert.deepEqual(record.benchmark.resourceRelease, snapshot.resourceRelease);
  assert.equal(matchesOperatorTestSnapshot(record.benchmark.snapshotFingerprint, snapshot), true);
}

try {
  for (const unusable of ['unsettled', 'incomparable']) {
    let state = fixtureState(), record = state.iterationStats.candidateRuns[0];
    const clock = clone(state.iterationStats.roundBudget), originalClock = clone(record.originalRoundBudget);
    const agent = clone(state.agent), best = clone(state.currentBest), startedAt = state.missionBudgetStartedAt;
    const originalFailure = { id: 'earlier-failure', failure: { code: 'OLD_FAILURE' }, originalOutcome: null };
    state.failureRecords.push(originalFailure);
    const snapshot = baselineSnapshot(state, { unusable, released: false }), snapshots = new Map([[snapshot.taskId, snapshot]]);
    const fixture = await services(state, unusable, snapshots);
    state = (await fixture.progress.advance({ state, allowStart: true })).state;
    record = state.iterationStats.candidateRuns[0];
    assertReceiptPreserved(record, snapshot);
    assert.equal(record.pendingFeedback, null, 'A completed task with unconfirmed original release is not settled.');
    assert.equal(record.pendingTest.status, 'baseline_running');
    assert.equal(inspectCandidateCapacity(state).active, 1, 'The sync slot remains held until original release is confirmed.');
    assert.deepEqual(fixture.calls, []);
    assert.deepEqual(await fixture.journal.readAll(), []);
    assert.deepEqual(state.iterationStats.roundBudget, clock);

    // JSON restore must retain the original task before the release-only update.
    state = clone(state);
    snapshots.set(snapshot.taskId, { ...clone(snapshot), resourceRelease: { ...snapshot.resourceRelease, confirmed: true, status: 'confirmed' } });
    state = (await fixture.progress.advance({ state, allowStart: true })).state;
    record = state.iterationStats.candidateRuns[0];
    assertReceiptPreserved(record, snapshots.get(snapshot.taskId));
    assert.equal(record.pendingTest.status, 'settled');
    assert.equal(record.baseline.status, 'failed');
    assert.equal(record.baseline.error.code, unusable === 'unsettled' ? 'BASELINE_MEASUREMENT_UNSETTLED' : 'BASELINE_COMPARISON_UNUSABLE');
    assert.equal(record.baseline.evidence, null, 'An unusable raw value cannot become the comparison reference.');
    assert.equal(record.pendingFeedback.source, 'baseline');
    assert.equal(record.pendingFeedback.status, 'blocked');
    assert.equal(record.pendingFeedback.reason, 'baseline_test_failed');
    assert.equal(record.pendingFeedback.outcome, null);
    assert.equal(record.pendingFeedback.accounting, null);
    assert.equal(record.pendingFeedback.taskId, snapshot.taskId);
    assert.equal(record.pendingFeedback.testRunId, snapshot.payload.requestId);
    assert.equal(state.missionPaused, true);
    assert.equal(state.missions[0].missionPaused, true);
    assert.equal(state.iterationStats.loopStatus, 'needs_human');
    assert.equal(state.iterationStats.loopStatusReason, 'baseline_test_failed');
    assert.equal(inspectCandidateCapacity(state).active, 0, 'Release and blocked feedback free capacity without starting another Run.');
    assert.deepEqual(state.iterationStats.generationStartRunIds, ['generation-1']);
    assert.deepEqual(state.iterationStats.roundBudget, clock);
    assert.deepEqual(record.originalRoundBudget, originalClock);
    assert.equal(state.missionBudgetStartedAt, startedAt);
    assert.deepEqual(state.agent, agent);
    assert.deepEqual(state.currentBest, best);
    assert.deepEqual(state.failureRecords, [originalFailure], 'Existing failures remain unchanged.');
    assert.deepEqual(fixture.calls.map(row => row.type), ['settle-pending-candidate']);
    const entries = await fixture.journal.readAll();
    assert.equal(entries.length, 1); assert.equal(entries[0].status, 'applied');
    assert.equal(entries[0].payload.snapshot.taskId, snapshot.taskId);
    const artifact = JSON.parse(await readFile(path.join(record.benchmark.artifacts.root, 'test-result.json'), 'utf8'));
    assert.deepEqual(artifact.result, snapshot.result, 'Raw unusable readings remain available as raw evidence.');
    const settled = clone(state);
    state = (await fixture.progress.advance({ state: clone(state), allowStart: true })).state;
    assert.deepEqual(state, settled, 'A later tick cannot re-settle, regenerate, or replace the failure.');
    console.log(`PASS ${unusable}: original release false -> true, journaled blocked/null feedback, sync stop and original clocks`);
  }

  for (const unusable of ['unsettled', 'incomparable']) {
    const state = fixtureState(), snapshot = baselineSnapshot(state, { unusable });
    const evidence = createCandidateEvidenceView(state, state.iterationStats.candidateRuns[0].manifestDigest);
    delete evidence.agentDirectedEvidence; delete evidence.benchmark.pendingManifestDigest;
    evidence.iterationStats.pendingTest = null; evidence.iterationStats.pendingValidation = null;
    const clock = clone(evidence.iterationStats.roundBudget);
    applyOperatorTestSnapshot(evidence, snapshot);
    assert.equal(evidence.benchmark.status, 'idle');
    assert.equal(evidence.benchmark.testTaskId, null);
    assert.equal(evidence.benchmark.runId, null);
    assert.equal(evidence.benchmark.result, null);
    assert.equal(evidence.agent.status, 'awaiting_action');
    assert.equal(evidence.agent.currentAction.type, 'test.plan');
    assert.deepEqual(evidence.iterationStats.roundBudget, clock);
    console.log(`PASS manual ${unusable}: existing explicit remeasurement action and idle semantics retained`);
  }

  {
    let state = fixtureState('async');
    const first = state.iterationStats.candidateRuns[0], firstClock = clone(first.originalRoundBudget);
    const snapshot = baselineSnapshot(state), snapshots = new Map([[snapshot.taskId, snapshot]]);
    state.iterationStats.roundBudget = prepareAgentDirectedRound(state, now - 1000);
    state.agent = { ...clone(state.agent), runId: 'generation-2', roundId: state.iterationStats.roundBudget.roundId };
    const next = { id: 'candidate-2', sourceRunId: state.agent.runId, patchDigest: digest('e') };
    state.candidateEvaluations.push(next); state.appliedCandidateId = next.id;
    const second = captureCandidateRun(state, { ...clone(first.frozenCandidate), candidateId: next.id,
      sourceRunId: next.sourceRunId, patchDigest: next.patchDigest, manifestDigest: digest('f'),
      roundId: state.iterationStats.roundBudget.roundId });
    second.benchmark = { status: 'running', purpose: 'candidate', runId: 'candidate-run-2', testTaskId: 'candidate-task-2',
      pendingManifestDigest: second.manifestDigest, candidate: { id: next.id, digest: next.patchDigest, sourceRunId: next.sourceRunId },
      resourceRelease: { confirmed: false, status: 'active' } };
    second.pendingTest = { status: 'candidate_running', manifestDigest: second.manifestDigest,
      candidate: { taskId: second.benchmark.testTaskId, runId: second.benchmark.runId } };
    snapshots.set('candidate-task-2', { taskId: 'candidate-task-2', status: 'running', progress: 40,
      payload: { missionId: state.activeMissionId, requestId: 'candidate-run-2', purpose: 'candidate', candidate: clone(second.benchmark.candidate) },
      resourceRelease: { confirmed: false, status: 'active' } });
    const secondBinding = clone({ frozen: second.frozenCandidate, clock: second.originalRoundBudget,
      candidate: second.benchmark.candidate, pending: second.pendingTest });
    const activeAgent = clone(state.agent), activeClock = clone(state.iterationStats.roundBudget);
    const fixture = await services(state, 'async-isolation', snapshots);
    state = (await fixture.progress.advance({ state, allowStart: true })).state;
    assert.equal(state.iterationStats.loopStatus, 'needs_human');
    assert.equal(state.missionPaused, true);
    assert.deepEqual(state.agent, activeAgent, 'Failure from an older baseline cannot overwrite the newer Agent.');
    assert.deepEqual(state.iterationStats.roundBudget, activeClock);
    assert.deepEqual(state.iterationStats.candidateRuns[0].originalRoundBudget, firstClock);
    const other = state.iterationStats.candidateRuns[1];
    assert.deepEqual({ frozen: other.frozenCandidate, clock: other.originalRoundBudget,
      candidate: other.benchmark.candidate, pending: other.pendingTest }, secondBinding);
    assert.equal(other.benchmark.testTaskId, 'candidate-task-2');
    assert.equal(other.benchmark.runId, 'candidate-run-2');
    assert.equal(other.pendingFeedback, null);
    assert.ok(fixture.reads.includes('candidate-task-2'), 'Existing async task observation continues after baseline failure.');
    assert.equal(inspectCandidateCapacity(state).active, 1, 'Only the still-owned asynchronous task remains in flight.');
    assert.deepEqual(fixture.calls.map(row => row.body.manifestDigest), [first.manifestDigest]);
    console.log('PASS async original baseline failure pauses generation, retains the newer Agent and observes the other immutable task');
  }
  console.log('PASS agent-directed baseline failure settlement; CPU fixtures only, no hardware stability or performance claim');
} finally {
  assert.equal(path.dirname(root), temporaryParent);
  assert.ok(path.basename(root).startsWith('directed-baseline-failure-'));
  await rm(root, { recursive: true, force: true });
}
