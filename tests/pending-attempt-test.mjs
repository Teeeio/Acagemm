import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, writeFile, rm, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createMissionProjectState } from '../client-runtime/mission-project-state.mjs';
import { createSemanticSnapshot, freezeSemanticSnapshot, createSemanticTaskBinding } from '../client-runtime/semantic-snapshot.mjs';
import { normalizeMissionTestMatrix } from '../client-runtime/test-spec.mjs';
import { ensureRoundBudgetStarted, ROUND_BUDGET_MS } from '../client-runtime/round-budget-contract.mjs';
import { createPendingCandidateStore } from '../client-runtime/pending-candidate-store.mjs';
import { createPendingAttemptWorkspace } from '../client-runtime/pending-attempt-workspace.mjs';
import { createPendingAttemptCommands } from '../client-runtime/application/pending-attempt-command.mjs';
import { createCandidateValidationService } from '../client-runtime/application/candidate-validation-service.mjs';
import { createBenchmarkCommands } from '../client-runtime/application/benchmark-command.mjs';
import { createCommandJournal, executeCommand, reconcileCommandJournal, hashKey } from '../client-runtime/command-journal.mjs';
import { createOperatorTestQueue } from '../client-runtime/operator-test-queue.mjs';
import { baselineMatchesMatrix, missionShapeKeyFor, normalizeBaselineKind, resolveBaselineRunPlan, isStrictZeroSourceMission, selectResearchBaselineSource } from '../client-runtime/baseline-resolver.mjs';
import { createCandidateValidationRoutes } from '../client-runtime/server/candidate-validation-routes.mjs';
import { workspaceManager } from '../client-runtime/workspace-manager.mjs';
import { projectTraceRecords } from '../client-runtime/iteration-trace.mjs';
import { captureGenerationOrigin } from '../client-runtime/generation-origin.mjs';
import { createRunService } from '../client-runtime/application/run-service.mjs';

const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'pending-attempt-')));
const unexpected = () => { throw new Error('no backend/provider or mutable source read allowed'); };
const oracle = 'def get_inputs(): return 1\ndef run(x): return x\ndef reference(x): return x\ndef get_test_cases(): return []\ndef get_benchmark_inputs(): return []\n';
const source = oracle + '# original frozen candidate\n';
const queues = [];
let seq = 0;
const fixture = async ({ strict = false, missionBudgetMs = 20 * 60 * 1000 } = {}) => {
  const directory = path.join(root, String(++seq));
  const originalWorkspace = path.join(directory, 'original');
  await mkdir(originalWorkspace, { recursive: true });
  await writeFile(path.join(originalWorkspace, 'run.py'), oracle);
  await writeFile(path.join(originalWorkspace, 'helper.py'), '# dependency\n');
  const git = args => workspaceManager.snapshotGit(args, originalWorkspace);
  await git(['init', '--template=']); await git(['config', 'core.autocrlf', 'false']);
  await git(['add', '.']); await git(['-c', 'commit.gpgsign=false', 'commit', '-m', 'fixture']);
  await writeFile(path.join(originalWorkspace, 'run.py'), source);
  const workspaceForMission = mission => path.join(directory, 'missions', mission.id, 'repository');
  const domain = createMissionProjectState({ rootDir: directory, workspaceDir: originalWorkspace,
    workspaceDirForMission: id => workspaceForMission({ id }), missionSourceDirFor: id => path.join(directory, 'missions', id, 'sources') });
  let state = domain.createMission({ missions: [], projects: [], stateVersion: 0, commandJournalSeq: 0 }, {
    title: 'identity', goal: 'reduce latency', operator: 'identity', repository: originalWorkspace, projectRoot: directory,
    hardware: ['CPU'], targetProfile: { architecture: 'test-cpu-arch' }, metric: 'latency_p50', implementation: 'pytorch-python', missionPaused: true, executionMode: 'generate-only',
    missionBudgetMs,
    sourcePolicy: { mode: 'existing-source-project', strictZeroSource: strict, sourceFiles: [{ path: 'run.py', role: 'entrypoint' }, { path: 'helper.py', role: 'dependency' }] },
    testMatrix: normalizeMissionTestMatrix({ environments: ['CPU'], stages: ['correctness', 'benchmark'], correctnessCases: 4, warmup: 3, repeats: 10, seed: 0 }),
    baseline: { required: true, kind: 'pytorch_reference', source: { authority: 'upstream', repository: 'fixture', commit: 'v1', path: 'oracle.py', expandedSingleFile: true }, oracleRunPy: oracle },
  }, { missionId: `MIS_PARENT_${seq}` });
  domain.projectActiveMission(state); // Production persists/normalizes creation before any generation.
  const mission = state.missions.find(m => m.id === state.activeMissionId);
  mission.semanticSnapshot = freezeSemanticSnapshot(createSemanticSnapshot({ mission, semanticDraft: {
    operator: 'identity', inputs: [{ name: 'x', dtype: 'float32', shape: [1] }], outputs: [{ name: 'y', dtype: 'float32', shape: [1] }], math: { formula: 'y=x' } } }));
  const diff = await workspaceManager.captureDiff(originalWorkspace, { readOnly: true });
  const candidate = { id: 'candidate-1', patchDigest: diff.digest, sourceRunId: 'generation-1' };
  state.agent = { ...state.agent, runId: candidate.sourceRunId, status: 'completed', resourceRelease: { confirmed: true } };
  state.patchApplied = true; state.appliedCandidateId = candidate.id; state.candidateEvaluations = [candidate];
  state.missionBudgetStartedAt = new Date().toISOString(); ensureRoundBudgetStarted(state);
  const store = createPendingCandidateStore({ artifactDirForMission: id => path.join(directory, 'artifacts', id) });
  state.iterationStats.pendingValidation = await store.freeze({ state, mission, candidate, workspace: originalWorkspace, diff });
  const snapshotFile = path.join(directory, 'state.json');
  let failSave = false, losePublication = false;
  const persistState = async next => {
    if (failSave) { failSave = false; throw new Error('injected snapshot failure'); }
    const committed = { ...domain.projectActiveMission(structuredClone(next)), stateVersion: next.stateVersion + 1 };
    await writeFile(snapshotFile, JSON.stringify(committed)); return committed;
  };
  const loadState = async () => JSON.parse(await readFile(snapshotFile, 'utf8'));
  state = await persistState(state);
  const queue = createOperatorTestQueue({ filePath: path.join(directory, 'queue.jsonl'), serviceClient: { submit: unexpected } }); queues.push(queue);
  const workspace = createPendingAttemptWorkspace({ readPendingCandidate: store.read, workspaceForMission, git: workspaceManager.snapshotGit });
  const journal = createCommandJournal({ filePath: path.join(directory, 'journal.jsonl') });
  const clock = { value: Date.parse(state.iterationStats.roundBudget.deadlineAt) + 1 };
  const registry = {
    ...createPendingAttemptCommands({ missionState: domain, readPendingCandidate: store.read, readTask: queue.readTask,
      workspace: { ...workspace, prepare: async intent => { const result = await workspace.prepare(intent);
        if (losePublication) { losePublication = false; throw new Error('injected publication response loss'); } return result; } }, now: () => new Date(clock.value) }),
    ...createBenchmarkCommands({ addAuditEvent: () => {}, appendRuntimeEvent: () => {}, baselineMatchesMatrix,
      createSemanticTaskBinding, hashKey, isFixedOperatorMission: () => false, localC500Config: { executionMode: 'cpu', enabled: true, mock: false },
      missionShapeKeyFor, normalizeBaselineKind, operatorTestQueue: queue, readPendingCandidate: store.read,
      readMissionRunPy: unexpected, resolveBaselineRunPlan }),
  };
  const service = createCandidateValidationService({ loadState, persistState, executeCommand, journal, registry,
    guardSupportedRuntimeAction: unexpected, guardWorkflowTransition: unexpected, readPendingCandidate: store.read });
  const body = { manifestDigest: state.iterationStats.pendingValidation.manifestDigest };
  return { state, mission, directory, domain, workspace, workspaceForMission, originalWorkspace, store, queue, journal, registry,
    service, body, clock, loadState, persistState, create: () => service.newPendingAttempt(mission.id, body),
    failSave: () => { failSave = true; }, losePublication: () => { losePublication = true; } };
};

try {
  const f = await fixture({ strict: true });
  const original = await f.loadState();
  const frozen = await f.store.read(original.iterationStats.pendingValidation);
  for (const key of ['objective', 'operatorProfile', 'metric', 'hardware', 'targetProfile', 'implementation', 'sourcePolicy']) {
    assert.deepEqual(original.missions.find(m => m.id === f.mission.id)[key] ?? null, frozen.manifest.mission[key] ?? null, key);
  }
  assert.deepEqual(original.objective, frozen.manifest.mission.objective, 'active objective');
  await writeFile(path.join(f.originalWorkspace, 'run.py'), '# later user edit, keep it\n');
  const created = await f.create();
  const next = created.state.missions.find(m => m.id === created.result.missionId);
  const parent = created.state.missions.find(m => m.id === f.mission.id);
  assert.notEqual(next.id, f.mission.id); assert.equal(created.result.started, false);
  assert.deepEqual(next.targetProfile, f.mission.targetProfile);
  assert.equal(captureGenerationOrigin({ state: created.state, mission: next }).conditions.targetProfile.architecture, 'test-cpu-arch');
  assert.equal(next.executionMode, 'generate-only'); assert.equal(next.missionPaused, true);
  assert.equal(next.missionBudgetStartedAt, null); assert.equal(next.iterationStats.roundBudget, null);
  assert.equal(next.missionBudgetMs, original.missionBudgetMs);
  assert.equal(next.agent.runId, null); assert.equal(next.benchmark.testTaskId, undefined);
  assert.equal(next.baseline.evidence, null); assert.equal(next.currentBest.candidateId, null);
  assert.deepEqual(next.testMatrix, original.testMatrix);
  assert.deepEqual(next.semanticSnapshot.semanticContract, f.mission.semanticSnapshot.semanticContract);
  assert.equal(next.semanticSnapshot.missionId, next.id);
  assert.equal(next.attemptOrigin.manifestDigest, f.body.manifestDigest);
  assert.equal(next.attemptOrigin.sourceRunId, 'generation-1');
  assert.equal(parent.iterationStats.roundBudget.status, 'expired');
  assert.equal(parent.iterationStats.roundBudget.deadlineAt, original.iterationStats.roundBudget.deadlineAt);
  assert.deepEqual(parent.iterationStats.pendingValidation, original.iterationStats.pendingValidation);
  assert.equal(parent.missionBudgetStartedAt, original.missionBudgetStartedAt);
  assert.equal(await readFile(path.join(f.workspaceForMission(next), 'run.py'), 'utf8'), source);
  assert.equal(await readFile(path.join(f.originalWorkspace, 'run.py'), 'utf8'), '# later user edit, keep it\n');
  assert.equal((await f.create()).result.missionId, next.id);
  assert.equal((await f.loadState()).missions.length, 2);
  assert.equal((await f.queue.readTasks()).length, 0);
  assert.deepEqual(projectTraceRecords(created.state).find(r => r.kind === 'mission' && r.missionId === next.id).data.attemptOrigin, next.attemptOrigin);
  assert.deepEqual(captureGenerationOrigin({ state: created.state, mission: next }).attemptOrigin, next.attemptOrigin);
  let admitted;
  const runService = createRunService({ loadState: f.loadState, persistState: f.persistState, journal: f.journal, registry: f.registry,
    executeCommand: async args => { admitted = args; return { state: args.state, result: { runId: 'admission-fixture' } }; },
    missionState: f.domain, agentRuntime: { describe: async () => ({ mode: 'claude-code' }) },
    buildRuntimePreflight: async () => ({ ok: true, ready: true, workspace: f.workspaceForMission(next) }),
    guardMutation: () => {}, assertMissionIntent: () => {}, isStrictZeroSourceMission, selectResearchBaselineSource, isFixedOperatorMission: () => false,
    nowMs: () => f.clock.value + 1000 });
  await runService.start(next.id, { goal: next.goal, startDraft: true });
  assert.equal(admitted.state.activeMissionId, next.id, 'new paused attempt reaches the existing explicit generation command');
  assert.equal(admitted.state.missions.find(m => m.id === next.id).semanticSnapshot.missionId, next.id);
  assert.deepEqual(next.sourcePolicy, original.missions[0].sourcePolicy);
  assert.equal(selectResearchBaselineSource(next.researchNotes, next).commit, 'v1');
  console.log('PASS new paused Mission from frozen bytes, preserved parent/limits, no inherited evidence, trace lineage and explicit start admission');

  const queued = await fixture();
  const oldTask = await queued.service.submitPendingCandidate(queued.mission.id, queued.body);
  await assert.rejects(queued.create(), { code: 'PENDING_ATTEMPT_TEST_ACTIVE' });
  await queued.queue.cancel(oldTask.result.taskId);
  const afterCancel = await queued.create();
  assert.equal(afterCancel.result.origin.taskId, oldTask.result.taskId);
  assert.equal(afterCancel.result.origin.terminalStatus, 'cancelled');
  assert.equal((await queued.queue.readTask(oldTask.result.taskId)).status, 'cancelled');
  assert.equal((await queued.queue.readTasks()).length, 1);
  console.log('PASS active task rejection, authoritative released terminal source and untouched old queue task');

  for (const boundary of ['snapshot', 'publication']) {
    const crash = await fixture();
    if (boundary === 'snapshot') crash.failSave(); else crash.losePublication();
    await assert.rejects(crash.create(), /injected/);
    assert.equal((await crash.loadState()).missions.length, 1);
    const replay = await reconcileCommandJournal(await crash.loadState(), { journal: createCommandJournal({ filePath: crash.journal.filePath }), registry: crash.registry });
    assert.deepEqual(replay.blocked, []);
    await crash.persistState(replay.state);
    assert.equal((await crash.create()).result.missionId, replay.state.activeMissionId);
    assert.equal((await crash.loadState()).missions.length, 2);
    console.log(`PASS ${boundary} interruption reuses the prepared workspace and creates one new Mission`);
  }
  const edited = await fixture(); edited.failSave(); await assert.rejects(edited.create(), /snapshot/);
  const prepared = (await edited.journal.readAll()).at(-1).payload;
  await writeFile(path.join(prepared.workspaceReceipt.workspace, 'helper.py'), '# intervening edit');
  const refused = await reconcileCommandJournal(await edited.loadState(), { journal: edited.journal, registry: edited.registry });
  assert.equal(refused.blocked[0].code, 'PENDING_ATTEMPT_WORKSPACE_CHANGED');
  assert.equal(refused.state.missions.length, 1);
  assert.equal(await readFile(path.join(prepared.workspaceReceipt.workspace, 'helper.py'), 'utf8'), '# intervening edit');
  const fresh = await fixture(); fresh.clock.value = Date.now();
  await assert.rejects(fresh.create(), { code: 'PENDING_ATTEMPT_NOT_EXPIRED' });
  assert.equal((await fresh.journal.readAll()).length, 0);
  await assert.rejects(fresh.service.newPendingAttempt(fresh.mission.id, { ...fresh.body, missionBudgetMs: 1 }), { code: 'PENDING_TEST_REQUEST_INVALID' });
  const budget = await fixture({ missionBudgetMs: 60_000 });
  budget.clock.value = Date.parse(budget.state.missionBudgetStartedAt) + budget.state.missionBudgetMs + 1;
  const budgetResult = await budget.create();
  assert.equal(budgetResult.result.origin.reason, 'mission_budget_expired');
  assert.equal(budgetResult.state.missionBudgetMs, budget.state.missionBudgetMs);
  const quarantined = await fixture();
  const held = await quarantined.loadState();
  held.workflowRecovery = { resourceRelease: { confirmed: false, status: 'quarantined', resources: [] } };
  await quarantined.persistState(held);
  await assert.rejects(quarantined.create(), { code: 'MISSION_RESOURCE_RELEASE_PENDING' });
  assert.equal((await quarantined.journal.readAll()).length, 0);
  console.log('PASS workspace edits, unexpired attempts and caller overrides fail without replacing sources or resetting clocks');

  const routed = await fixture(); const responses = [];
  const route = createCandidateValidationRoutes({ json: (_r, status, body) => responses.push({ status, body }), readJson: async () => routed.body, workflow: routed.service });
  await route({ request: { method: 'POST' }, response: {}, url: new URL(`http://localhost/api/missions/${routed.mission.id}/pending-candidate/new-attempt`) });
  assert.equal(responses[0].status, 201); assert.equal(responses[0].body.started, false);
  console.log('PASS thin new-attempt route uses the durable application path');
} finally {
  for (const queue of queues) await queue.dispose();
  await rm(root, { recursive: true, force: true });
}
