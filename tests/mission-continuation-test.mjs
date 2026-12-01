import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, readdir, writeFile, rm, realpath } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { createMissionProjectState } from '../client-runtime/mission-project-state.mjs';
import { createSemanticSnapshot, freezeSemanticSnapshot, createSemanticTaskBinding } from '../client-runtime/semantic-snapshot.mjs';
import { normalizeMissionTestMatrix } from '../client-runtime/test-spec.mjs';
import { ensureRoundBudgetStarted } from '../client-runtime/round-budget-contract.mjs';
import { createPendingCandidateStore } from '../client-runtime/pending-candidate-store.mjs';
import { createPendingAttemptWorkspace } from '../client-runtime/pending-attempt-workspace.mjs';
import { createMissionContinuationCommands } from '../client-runtime/application/mission-continuation-command.mjs';
import { createMissionContinuationService } from '../client-runtime/application/mission-continuation-service.mjs';
import { createMissionContinuationRoutes } from '../client-runtime/server/mission-continuation-routes.mjs';
import { readCurrentBestSourceReference } from '../client-runtime/application/candidate-validation-service.mjs';
import { createRunService } from '../client-runtime/application/run-service.mjs';
import { createCommandJournal, executeCommand, reconcileCommandJournal } from '../client-runtime/command-journal.mjs';
import { canonicalJson, contentDigest } from '../client-runtime/execution-package-contract.mjs';
import { completeCorrectness } from '../client-runtime/correctness-coverage.mjs';
import { assertMissionIntent } from '../client-runtime/mission-intent.mjs';
import { isStrictZeroSourceMission, selectResearchBaselineSource, resolveBaselineRunPlan } from '../client-runtime/baseline-resolver.mjs';
import { workspaceManager } from '../client-runtime/workspace-manager.mjs';

// These are software-only synthetic receipts. Real Git, HTTP and the durable
// journal run; no model, Runtime server or operator backend is started.
const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'mission-continuation-')));
const oracle = 'def get_inputs(): return 1\ndef run(x): return x\ndef reference(x): return x\ndef get_test_cases(): return []\ndef get_benchmark_inputs(): return []\n';
const source = oracle + '# frozen source for continuation\n';
const goal = '在保持语义的前提下，延迟相对基线至少提升 30%';
const unexpected = () => { throw new Error('model, hardware, mutable-source and queue effects are forbidden'); };
let sequence = 0;

const fixture = async ({ best = false, semanticReference = false, continuationGoal = goal } = {}) => {
  const directory = path.join(root, String(++sequence));
  const originalWorkspace = path.join(directory, 'original');
  await mkdir(originalWorkspace, { recursive: true });
  await writeFile(path.join(originalWorkspace, 'run.py'), oracle);
  await writeFile(path.join(originalWorkspace, 'helper.py'), '# frozen dependency\n');
  const git = args => workspaceManager.snapshotGit(args, originalWorkspace);
  await git(['init', '--template=']);
  await git(['config', 'core.autocrlf', 'false']);
  await git(['add', '.']);
  await git(['-c', 'user.name=Continuation CPU fixture', '-c', 'user.email=fixture@local.invalid',
    '-c', 'commit.gpgsign=false', 'commit', '-m', 'fixture']);
  await writeFile(path.join(originalWorkspace, 'run.py'), source);
  const workspaceForMission = mission => path.join(directory, 'missions', mission.id, 'repository');
  const domain = createMissionProjectState({ rootDir: directory, workspaceDir: originalWorkspace,
    workspaceDirForMission: id => workspaceForMission({ id }),
    missionSourceDirFor: id => path.join(directory, 'missions', id, 'sources') });
  const matrix = normalizeMissionTestMatrix({ environments: ['CPU'], stages: ['correctness', 'benchmark'],
    correctnessCases: 24, warmup: 3, repeats: 10, seed: 0,
    benchmark: { requiredProfiles: ['primary', 'small', 'large'], primaryProfile: 'primary' },
    acceptancePolicy: { schemaVersion: 'operator-studio.acceptance-policy/v1',
      protectedProfiles: ['primary', 'small', 'large'], maxRegressionFraction: 0,
      successTarget: { mode: 'relative-improvement', value: 0.2 } } });
  let state = domain.createMission({ missions: [], projects: [], stateVersion: 0, commandJournalSeq: 0 }, {
    title: 'identity', operator: 'identity', goal: '在保持语义的前提下，延迟相对基线至少提升 20%',
    repository: originalWorkspace, projectRoot: directory, hardware: ['CPU'],
    targetProfile: { architecture: 'test-cpu-arch' }, metric: 'latency_p50', implementation: 'pytorch-python',
    objective: { mode: 'threshold', targetRelativeImprovement: 0.2 },
    missionPaused: true, missionBudgetMs: 20 * 60 * 1000, executionMode: best ? 'iterate' : 'generate-only',
    sourcePolicy: { mode: 'existing-source-project',
      ...(semanticReference ? { allowSemanticFallback: true, referencePreparation: 'agent-semantic-v1' } : {}),
      sourceFiles: [{ path: 'run.py', role: 'entrypoint' }, { path: 'helper.py', role: 'dependency' }] },
    testMatrix: matrix,
    baseline: { required: true, kind: 'pytorch_reference', oracleRunPy: oracle,
      source: semanticReference ? { authority: 'agent-semantic', repository: 'mission-semantic-baseline', commit: 'agent-semantic-v1',
        path: 'generated/semantic-reference/run.py', operator: 'identity', semanticFallback: true, expandedSingleFile: true }
        : { authority: 'upstream', repository: 'synthetic-reference', commit: 'v1', path: 'oracle.py', expandedSingleFile: true },
      ...(semanticReference ? { materializer: { runId: 'reference-generation-parent', status: 'completed', mode: 'agent-semantic-v1',
        resourceRelease: { confirmed: true }, result: { runPy: oracle },
        preparation: { missionId: `MIS_CONTINUATION_PARENT_${sequence}`, confirmation: { parentOnly: true } } } } : {}) },
  }, { missionId: `MIS_CONTINUATION_PARENT_${sequence}` });
  domain.projectActiveMission(state);
  const mission = state.missions.find(m => m.id === state.activeMissionId);
  mission.semanticSnapshot = freezeSemanticSnapshot(createSemanticSnapshot({ mission, semanticDraft: {
    operator: 'identity', inputs: [{ name: 'x', dtype: 'float32', shape: [1] }],
    outputs: [{ name: 'y', dtype: 'float32', shape: [1] }], math: { formula: 'y=x' } } }));
  state.semanticSnapshot = structuredClone(mission.semanticSnapshot);
  const diff = await workspaceManager.captureDiff(originalWorkspace, { readOnly: true });
  const candidate = { id: 'candidate-frozen', patchDigest: diff.digest, sourceRunId: 'generation-frozen' };
  state.agent = { ...state.agent, runId: candidate.sourceRunId, status: 'completed', resourceRelease: { confirmed: true } };
  state.patchApplied = true; state.appliedCandidateId = candidate.id; state.candidateEvaluations = [candidate];
  state.missionBudgetStartedAt = new Date().toISOString(); ensureRoundBudgetStarted(state);
  const store = createPendingCandidateStore({ artifactDirForMission: id => path.join(directory, 'artifacts', id) });
  const pending = await store.freeze({ state, mission, candidate, workspace: originalWorkspace, diff });
  state.iterationStats.pendingValidation = pending;
  state.iterationStats.loopStatus = 'blocked'; state.iterationStats.loopStatusReason = 'awaiting_backend';
  if (best) {
    const identity = { ...Object.fromEntries(['missionId', 'candidateId', 'patchDigest', 'manifestDigest', 'sourceRunId',
      'roundId', 'baselineDigest', 'semanticDigest', 'testSpecDigest'].map(key => [key, pending[key]])),
    testRunId: 'accepted-test-run', taskId: 'accepted-test-task', baselineRunId: 'baseline-run', baselineTaskId: 'baseline-task' };
    const decision = { binding: { candidateId: pending.candidateId, candidateDigest: pending.patchDigest,
      runId: identity.testRunId, semanticDigest: pending.semanticDigest }, adoption: { status: 'allowed' } };
    const bestSnapshot = { candidateId: pending.candidateId, candidateDigest: pending.patchDigest,
      evidenceRunId: identity.testRunId, status: 'accepted', evidenceDecision: decision };
    const benchmark = { status: 'complete', purpose: 'candidate', runId: identity.testRunId, testTaskId: identity.taskId,
      candidate: { id: pending.candidateId, digest: pending.patchDigest, sourceRunId: pending.sourceRunId },
      pendingManifestDigest: pending.manifestDigest, resourceRelease: { confirmed: true }, matrix: structuredClone(matrix),
      comparisonBaseline: { runId: identity.baselineRunId }, evidenceDecision: decision,
      semanticBinding: createSemanticTaskBinding(mission.semanticSnapshot, { testSpec: matrix.testSpec,
        oracleDigest: pending.baselineDigest, baselineDigest: pending.baselineDigest }),
      result: { benchmark: matrix.testSpec.benchmark.requiredProfiles.map(profile => ({ profile, value: 8, unit: 'us',
        environment: 'CPU', settled: true, comparisonUsable: true, correctness: completeCorrectness(24) })) } };
    const acceptance = { settledAt: new Date().toISOString(), targetMet: true, best: bestSnapshot,
      evidenceDecision: decision, benchmark, baselineEvidence: { runId: identity.baselineRunId, testTaskId: identity.baselineTaskId } };
    state.currentBest = { ...bestSnapshot, frozenCandidate: { schemaVersion: 'operator-studio.best-candidate-source/v1',
      reference: pending, identity, acceptance, evidenceDigest: contentDigest(canonicalJson({ identity, acceptance })) } };
    state.benchmark = benchmark;
    state.iterationStats.pendingValidation = null; state.iterationStats.loopStatus = 'completed';
    state.iterationStats.loopStatusReason = 'target_reached'; state.iterationStats.completedAt = new Date().toISOString();
    state.stage = 'published'; state.knowledgeMaintenance = { status: 'completed' };
  }
  const snapshotFile = path.join(directory, 'state.json');
  let failSave = false, losePublication = false, prepares = 0;
  const persistState = async next => {
    if (failSave) { failSave = false; throw new Error('injected snapshot failure'); }
    const saved = { ...domain.projectActiveMission(structuredClone(next)), stateVersion: next.stateVersion + 1 };
    await writeFile(snapshotFile, JSON.stringify(saved)); return saved;
  };
  const loadState = async () => JSON.parse(await readFile(snapshotFile, 'utf8'));
  state = await persistState(state);
  const workspace = createPendingAttemptWorkspace({ readPendingCandidate: store.read, workspaceForMission,
    git: workspaceManager.snapshotGit });
  const journal = createCommandJournal({ filePath: path.join(directory, 'journal.jsonl') });
  const registry = createMissionContinuationCommands({ missionState: domain, readPendingCandidate: store.read,
    readBestCandidate: (view, id) => readCurrentBestSourceReference(view, id, store.read), readTask: unexpected,
    workspace: { ...workspace, prepare: async intent => { prepares++; const receipt = await workspace.prepare(intent);
      if (losePublication) { losePublication = false; throw new Error('injected publication response loss'); } return receipt; } },
    now: () => new Date() });
  const service = createMissionContinuationService({ loadState, persistState, executeCommand, journal, registry });
  const body = { requestId: randomUUID(), goal: continuationGoal, expectedSemanticDigest: mission.semanticSnapshot.digest, manifestDigest: pending.manifestDigest };
  return { directory, originalWorkspace, workspaceForMission, mission, domain, store, pending, journal, registry, service, body,
    loadState, persistState, create: (request = body) => service.create(mission.id, request), prepares: () => prepares,
    failSave: () => { failSave = true; }, losePublication: () => { losePublication = true; } };
};

const assertContinuation = async (f, original, created) => {
  const child = created.state.missions.find(m => m.id === created.result.missionId);
  assert.ok(child); assert.notEqual(child.id, f.mission.id); assert.equal(created.result.started, false);
  assert.deepEqual(created.state.missions.find(m => m.id === f.mission.id), original.missions.find(m => m.id === f.mission.id), 'parent record stays complete and unchanged');
  assert.equal(child.executionMode, f.mission.executionMode); assert.equal(child.missionPaused, true);
  assert.equal(child.missionBudgetStartedAt, null); assert.equal(child.iterationStats.roundBudget, null);
  assert.equal(child.missionBudgetMs, original.missionBudgetMs); assert.equal(child.agent.runId, null);
  assert.equal(child.baseline.status, 'missing'); assert.equal(child.baseline.evidence, null);
  assert.equal(child.baseline.materializer.mode, 'artifact-import'); assert.equal(child.baseline.materializer.result.runPy, oracle);
  assert.equal(child.baseline.materializer.preparation, undefined, 'parent generation confirmation is not a child receipt');
  assert.equal(child.sourcePolicy.referencePreparation, undefined);
  assert.equal(child.currentBest.candidateId, null); assert.equal(child.benchmark.result, undefined);
  assert.equal(child.goal, goal); assert.equal(child.objective.targetRelativeImprovement, 0.3);
  assert.deepEqual(child.testMatrix.testSpec.acceptancePolicy.successTarget, { mode: 'relative-improvement', value: 0.3 });
  const newSpec = structuredClone(child.testMatrix.testSpec), oldSpec = structuredClone(original.testMatrix.testSpec);
  delete newSpec.acceptancePolicy.successTarget; delete oldSpec.acceptancePolicy.successTarget;
  assert.deepEqual(newSpec, oldSpec, 'correctness, profiles, protection and measurement limits stay unchanged');
  assert.deepEqual(child.semanticSnapshot.semanticContract, f.mission.semanticSnapshot.semanticContract);
  assert.equal(child.semanticSnapshot.missionId, child.id);
  assert.equal(child.semanticSnapshot.rawIntent.goal, goal); assert.equal(child.semanticSnapshot.projection.goal, goal);
  assert.deepEqual(child.semanticSnapshot.testSpec, child.testMatrix.testSpec);
  assert.deepEqual(child.continuationOrigin, created.result.origin);
  assert.equal(child.continuationOrigin.schemaVersion, 'operator-studio.mission-continuation/v1');
  assert.equal(child.continuationOrigin.requestId, f.body.requestId); assert.equal(child.continuationOrigin.missionId, f.mission.id);
  assert.equal(child.continuationOrigin.manifestDigest, f.pending.manifestDigest);
  assert.equal(child.continuationOrigin.sourceRunId, 'generation-frozen');
  assert.equal(child.continuationOrigin.oldGoal, f.mission.goal); assert.equal(child.continuationOrigin.newGoal, goal);
  assert.equal(await readFile(path.join(f.workspaceForMission(child), 'run.py'), 'utf8'), source);
  assert.equal(await readFile(path.join(f.workspaceForMission(child), 'helper.py'), 'utf8'), '# frozen dependency\n');
  const baselinePlan = await resolveBaselineRunPlan({ state: created.state, mission: child, matrix: child.testMatrix,
    readMissionRunPy: unexpected });
  assert.equal(baselinePlan.runPy, oracle, 'existing baseline planner reuses inherited bytes without regeneration');
  let admitted;
  const runService = createRunService({ loadState: f.loadState, persistState: f.persistState, journal: f.journal, registry: f.registry,
    executeCommand: async args => { admitted = args; return { state: args.state, result: { runId: 'no-effect-admission' } }; },
    missionState: f.domain, agentRuntime: { describe: async () => ({ mode: 'claude-code' }) },
    buildRuntimePreflight: async () => ({ ok: true, ready: true, workspace: f.workspaceForMission(child) }),
    guardMutation: () => {}, assertMissionIntent, isStrictZeroSourceMission, selectResearchBaselineSource,
    isFixedOperatorMission: () => false, nowMs: () => Date.now() });
  await runService.start(child.id, { goal, startDraft: true });
  assert.equal(admitted.state.activeMissionId, child.id, 'existing startDraft receives new task with no effect');
  assert.equal(admitted.state.semanticSnapshot.missionId, child.id);
  return child;
};

try {
  const f = await fixture({ semanticReference: true }); const before = await f.loadState();
  await writeFile(path.join(f.originalWorkspace, 'run.py'), '# later user edit remains untouched\n');
  const created = await f.create(); const child = await assertContinuation(f, before, created);
  for (const drift of ['reference', 'semantics', 'snapshot-test']) {
    const changed = structuredClone(created.state), changedChild = changed.missions.find(item => item.id === child.id);
    if (drift === 'reference') changedChild.baseline.oracleRunPy += '# changed reference\n';
    else if (drift === 'semantics') changedChild.semanticSnapshot.semanticContract.math.formula = 'y=x+1';
    else changedChild.semanticSnapshot.testSpec.benchmark.warmup += 1;
    changed.baseline = changedChild.baseline;
    await assert.rejects(resolveBaselineRunPlan({ state: changed, mission: changedChild,
      matrix: changedChild.testMatrix, readMissionRunPy: unexpected }), { code: 'BASELINE_MANDATED_SOURCE_NO_SUBSTITUTE' }, drift);
  }
  assert.equal(await readFile(path.join(f.originalWorkspace, 'run.py'), 'utf8'), '# later user edit remains untouched\n');
  assert.equal((await f.create()).result.missionId, child.id); assert.equal((await f.loadState()).missions.length, 2);
  await assert.rejects(f.create({ ...f.body, goal: '在保持语义的前提下，延迟低于 5 us' }), { code: 'MISSION_CONTINUATION_REQUEST_CONFLICT' });
  assert.equal(f.prepares(), 1);
  console.log('PASS frozen generation continuation, goal/spec alignment, unchanged parent, isolated bytes and existing startDraft');

  const retained = await fixture({ best: true }); const retainedBefore = await retained.loadState();
  assert.equal(retainedBefore.missions[0].status, 'completed');
  await readCurrentBestSourceReference(retainedBefore, retained.mission.id, retained.store.read);
  await assertContinuation(retained, retainedBefore, await retained.create());
  console.log('PASS completed iterative Mission uses exact retained best and original independent reference without inherited results');

  for (const [continuationGoal, expectedMode, successTarget] of [
    ['在保持语义的前提下，延迟低于 7.5 us', 'threshold', { mode: 'latency-limit', value: 7.5 }],
    ['在保持语义的前提下持续优化延迟，越低越好', 'maximize', { mode: 'strict-improvement' }],
  ]) {
    const target = await fixture({ continuationGoal }); const original = await target.loadState();
    const result = await target.create(), child = result.state.missions.find(m => m.id === result.result.missionId);
    assert.equal(child.goal, continuationGoal); assert.equal(child.objective.mode, expectedMode);
    assert.equal(child.objective.targetRelativeImprovement, undefined, 'old relative goal cannot survive target editing');
    assert.equal(child.objective.targetLatencyUs, expectedMode === 'threshold' ? 7.5 : undefined);
    assert.deepEqual(child.testMatrix.testSpec.acceptancePolicy.successTarget, successTarget);
    assert.equal(child.semanticSnapshot.rawIntent.goal, continuationGoal);
    assert.deepEqual(child.semanticSnapshot.testSpec, child.testMatrix.testSpec);
    assert.deepEqual(child.testMatrix.testSpec.correctness, original.testMatrix.testSpec.correctness);
    assert.deepEqual(child.testMatrix.testSpec.benchmark, original.testMatrix.testSpec.benchmark);
    assert.deepEqual(result.state.missions.find(m => m.id === target.mission.id), original.missions[0]);
  }
  console.log('PASS absolute latency and maximize goals replace the old success target while retaining frozen tests');

  const rejected = await fixture(); const pristine = await rejected.loadState();
  for (const [label, request] of [
    ['stale semantic identity', { ...rejected.body, expectedSemanticDigest: contentDigest('stale') }],
    ['stale frozen artifact', { ...rejected.body, manifestDigest: contentDigest('stale') }],
    ['budget override', { ...rejected.body, missionBudgetMs: 1 }],
    ['matrix override', { ...rejected.body, testSpec: {} }],
    ['semantic rewrite', { ...rejected.body, goal: '将算子改为 softmax 并把 dtype 改为 float16，提升 30%' }],
    ['unparsed percentage target', { ...rejected.body, goal: '优化 identity 延迟至少 30%' }],
    ['unparsed latency target', { ...rejected.body, goal: '优化 identity 延迟 7.5 us' }],
    ['invalid percentage target', { ...rejected.body, goal: '优化 identity 延迟至少提升 100%' }],
  ]) {
    await assert.rejects(rejected.create(request), error => Number(error.status) >= 400 && Boolean(error.code), label);
    assert.deepEqual(await rejected.loadState(), pristine, label);
    assert.equal(rejected.prepares(), 0, label);
  }
  const held = structuredClone(pristine); held.agent.resourceRelease = { confirmed: false, status: 'pending' };
  await rejected.persistState(held); const heldBefore = await rejected.loadState();
  await assert.rejects(rejected.create(), error => ['MISSION_RESOURCE_RELEASE_PENDING', 'MISSION_CONTINUATION_RESOURCE_ACTIVE'].includes(error.code));
  assert.deepEqual(await rejected.loadState(), heldBefore); assert.equal(rejected.prepares(), 0);
  const unknown = structuredClone(pristine); delete unknown.agent.resourceRelease;
  await rejected.persistState(unknown);
  await assert.rejects(rejected.create(), { code: 'MISSION_CONTINUATION_RESOURCE_ACTIVE' });
  assert.equal(rejected.prepares(), 0);
  console.log('PASS stale identities, semantic/budget/spec edits and unreleased owners refuse before workspace effects');

  for (const boundary of ['snapshot', 'publication']) {
    const crash = await fixture(); boundary === 'snapshot' ? crash.failSave() : crash.losePublication();
    await assert.rejects(crash.create(), /injected/); assert.equal((await crash.loadState()).missions.length, 1);
    const replay = await reconcileCommandJournal(await crash.loadState(), {
      journal: createCommandJournal({ filePath: crash.journal.filePath }), registry: crash.registry });
    assert.deepEqual(replay.blocked, []); await crash.persistState(replay.state);
    const retried = await crash.create(); assert.equal((await crash.loadState()).missions.length, 2);
    assert.equal(retried.result.missionId, replay.state.activeMissionId); assert.equal(crash.prepares(), 1);
    assert.equal((await readdir(path.join(crash.directory, 'missions'))).length, 1);
  }
  const edited = await fixture(); edited.failSave(); await assert.rejects(edited.create(), /snapshot/);
  const prepared = (await edited.journal.readAll()).at(-1).payload;
  const helper = path.join(prepared.workspaceReceipt.workspace, 'helper.py'); await writeFile(helper, '# user edit after interruption\n');
  const refused = await reconcileCommandJournal(await edited.loadState(), { journal: edited.journal, registry: edited.registry });
  assert.ok(refused.blocked.length); assert.equal(refused.state.missions.length, 1);
  assert.equal(await readFile(helper, 'utf8'), '# user edit after interruption\n'); assert.equal(edited.prepares(), 1);
  console.log('PASS publication/save recovery creates one child; intervening user changes are never overwritten');

  const httpFixture = await fixture();
  const json = (response, status, body) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(body)); };
  const route = createMissionContinuationRoutes({ json, continuations: httpFixture.service, readJson: async request => {
    let raw = ''; for await (const chunk of request) raw += chunk; return JSON.parse(raw);
  } });
  const server = createServer(async (request, response) => {
    try { if (!await route({ request, response, url: new URL(request.url, 'http://127.0.0.1') })) json(response, 404, {}); }
    catch (error) { json(response, error.status || 500, { code: error.code, message: error.message }); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const url = `http://127.0.0.1:${server.address().port}/api/missions/${httpFixture.mission.id}/continuations`;
    const post = body => fetch(url, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
    const response = await post(httpFixture.body), body = await response.json();
    assert.equal(response.status, 201); assert.equal(body.started, false); assert.equal(body.state.activeMissionId, body.missionId);
    const retry = await post(httpFixture.body); assert.equal(retry.status, 201); assert.equal((await retry.json()).missionId, body.missionId);
    const conflict = await post({ ...httpFixture.body, goal: '在保持语义的前提下，延迟低于 4 us' });
    assert.equal(conflict.status, 409); assert.equal((await conflict.json()).code, 'MISSION_CONTINUATION_REQUEST_CONFLICT');
    assert.equal(httpFixture.prepares(), 1); assert.equal((await httpFixture.loadState()).missions.length, 2);
  } finally { await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve())); }
  console.log('PASS real loopback HTTP creation, durable idempotency and changed-request conflict; no model/GPU execution');
} finally {
  await rm(root, { recursive: true, force: true });
}
