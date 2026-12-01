import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createCommandJournal, executeCommand, inspectCommandJournal, reconcileCommandJournal, hashKey } from '../client-runtime/command-journal.mjs';
import { createMissionProjectState } from '../client-runtime/mission-project-state.mjs';
import { createCandidateCommands } from '../client-runtime/application/candidate-commands.mjs';
import { createBenchmarkCommands } from '../client-runtime/application/benchmark-command.mjs';
import { createAgentCommands } from '../client-runtime/application/agent-commands.mjs';
import { createOperatorTestQueue } from '../client-runtime/operator-test-queue.mjs';
import { addAuditEvent, appendRuntimeEvent } from '../client-runtime/runtime-events.mjs';
import { ensureRoundBudgetStarted } from '../client-runtime/round-budget-contract.mjs';

// Durable journal files, production Mission view/merge and serialized queue.
// Explicit CPU effect ports start no Provider, process, model, GPU or network.
const root = await mkdtemp(path.join(os.tmpdir(), 'multi-mission-command-recovery-'));
const results = [], queues = [];
const source = 'def candidate():\n    return "original B source"\n';
const oracle = 'def oracle():\n    return "independent B oracle"\n';
const digest = value => 'sha256:' + createHash('sha256').update(value).digest('hex');
const clone = value => structuredClone(value);
const unexpected = () => assert.fail('real execution or unknown-effect restart is forbidden');
const failOnce = (journal, predicate) => {
  let failed = false;
  return { ...journal, patch: async (seq, fields) => {
    if (!failed && predicate(fields)) { failed = true; throw new Error('injected journal acknowledgement loss'); }
    return journal.patch(seq, fields);
  } };
};
const bodyFor = type => type === 'apply-patch' ? { candidate: 'candidate-B', missionId: 'A', recoveryScope: 'active-mission' }
  : type === 'materialize-baseline' ? { baselineSource: { authority: 'fixture', id: 'B-source' } }
    : { missionId: 'A', recoveryScope: 'active-mission' };
const visible = state => {
  const { missions, stateVersion, commandJournalSeq, tracePending, ...selected } = state;
  return { selected, mission: missions.find(item => item.id === 'A') };
};
const budgets = owner => ({ missionBudgetMs: owner.missionBudgetMs,
  missionBudgetStartedAt: owner.missionBudgetStartedAt, roundBudget: owner.iterationStats.roundBudget,
  tokenUsage: owner.tokenUsage });

async function fixture(name) {
  const dir = path.join(root, name), workspace = id => path.join(dir, id, 'workspace');
  const artifactDir = id => path.join(dir, id, 'artifacts');
  let nowMs = Date.now(), loseQueueAck = false;
  const now = () => new Date(nowMs);
  const counts = { patch: 0, checkpoint: 0, writes: 0, run: 0, research: 0, materializer: 0,
    reads: 0, preparation: 0, submit: 0, lookup: 0, backend: 0 };
  const missionState = createMissionProjectState({ rootDir: dir, workspaceDir: dir,
    workspaceDirForMission: workspace, missionSourceDirFor: id => path.join(dir, id, 'sources') });
  const mission = id => {
    const runtime = { ...missionState.createMissionDomainState(id), stage: 'diagnosis', patchApplied: false,
      appliedCandidateId: 'candidate-' + id, missionPaused: id === 'A', missionBudgetMs: 1_200_000,
      missionBudgetStartedAt: new Date(nowMs - 30_000).toISOString(),
      testMatrix: { environments: ['CPU'], stages: ['Correctness', 'Full Benchmark'], warmup: 50, repeats: 200, correctnessCases: 24 },
      candidateEvaluations: [{ id: 'candidate-' + id, files: 'run.py', sourceRunId: 'generation-' + id, patchDigest: digest(source) }],
      knowledgeDrafts: [], failureRecords: [], workflowFailure: null,
      currentBest: { candidateId: 'best-' + id, version: 'version-' + id, value: id === 'A' ? 17 : 29, status: 'active' },
      benchmark: { status: 'idle', runId: null, logs: [] },
      baseline: { status: 'complete', kind: 'pytorch_reference', oracleRunPy: oracle,
        evidence: { runId: 'baseline-' + id, kind: 'pytorch_reference', source: { id: 'oracle-' + id } } },
      agent: { missionId: id, status: 'completed', runId: 'generation-' + id, resourceRelease: { confirmed: true }, messages: [] } };
    const clock = { ...runtime, activeMissionId: id };
    ensureRoundBudgetStarted(clock, { nowMs: nowMs - 60_000 });
    runtime.iterationStats = clock.iterationStats;
    return { id, projectId: 'project-' + id, repository: 'repository-' + id, goal: 'optimize ' + id,
      hardware: ['CPU'], executionMode: 'iterate', ...runtime };
  };
  const A = mission('A'), B = mission('B');
  let state = { ...clone(A), activeMissionId: 'A', activeProjectId: A.projectId,
    missions: [A, B], projects: [{ id: A.projectId }, { id: B.projectId }],
    stateVersion: 7, commandJournalSeq: 0, tracePending: [] };
  delete state.id;
  missionState.projectActiveMission(state);
  await mkdir(workspace('B'), { recursive: true });
  await writeFile(path.join(workspace('B'), 'run.py'), source);
  const journal = createCommandJournal({ filePath: path.join(dir, 'journal.jsonl') });
  const queue = createOperatorTestQueue({ filePath: path.join(dir, 'queue.jsonl'),
    serviceClient: { submit: () => { counts.backend++; return unexpected(); } } });
  queues.push(queue);
  const queuePort = { ...queue, submit: async request => {
    counts.submit++; const task = await queue.submit(request);
    if (loseQueueAck) { loseQueueAck = false; throw new Error('injected lost queue acknowledgement'); }
    return task;
  }, findByRequestId: async (...args) => { counts.lookup++; return queue.findByRequestId(...args); } };
  const checkpoint = async (id, label) => {
    assert.equal(id, 'B'); counts.checkpoint++;
    const value = { id: 'checkpoint-B-' + counts.checkpoint, missionId: id, label,
      createdAt: now().toISOString(), stableDigest: digest(source) };
    await mkdir(artifactDir(id), { recursive: true });
    await writeFile(path.join(artifactDir(id), value.id + '.json'), JSON.stringify(value));
    return value;
  };
  const agentRuntime = {
    describe: async () => ({ mode: 'fixture-cpu' }),
    startRun: async ({ state: next, mission: owner }) => {
      assert.equal(next.activeMissionId, 'B'); assert.equal(owner.id, 'B'); counts.run++;
      next.agent = { ...next.agent, missionId: 'B', runId: 'started-B', status: 'running', startedAt: now().toISOString() };
      return { handled: true };
    },
    startResearch: async ({ state: next, mission: owner, workspace: location }) => {
      assert.equal(owner.id, 'B'); assert.equal(next.activeMissionId, 'B'); counts.research++;
      next.researchAgent = { status: 'running', runId: 'research-B', missionId: 'B', researchDir: location,
        startedAt: now().toISOString(), runtimeKind: 'fixture-cpu' };
    },
    startBaselineMaterialization: async ({ state: next, mission: owner, workspace: location }) => {
      assert.equal(owner.id, 'B'); assert.equal(next.activeMissionId, 'B'); counts.materializer++;
      next.baseline.materializer = { status: 'running', runId: 'materializer-B', missionId: 'B',
        materializationDir: location, startedAt: now().toISOString(), runtimeKind: 'fixture-cpu' };
    },
  };
  const candidateRegistry = createCandidateCommands({ addAuditEvent, appendRuntimeEvent, agentRuntime,
    rootDir: dir, path, isManagedWorkspaceRuntimeMode: () => false,
    ensureMissionWorkspace: async id => { assert.equal(id, 'B'); return workspace(id); },
    artifactDirForMission: artifactDir, createWorkspaceCheckpoint: checkpoint,
    restoreWorkspaceCheckpoint: unexpected, createDecisionReviewState: status => ({ status }), mkdir,
    writeFile: async (...args) => { counts.writes++; await writeFile(...args); },
    applyCandidatePatch: async (id, candidate) => {
      assert.equal(id, 'B'); assert.equal(candidate, 'candidate-B'); counts.patch++;
      await writeFile(path.join(workspace(id), 'run.py'), source);
      return { workspace: workspace(id), files: [{ path: 'run.py', status: 'modified' }] };
    },
    workspaceManager: { captureDiff: async location => ({ workspace: location, dirty: true,
      diff: 'fixture B diff', digest: digest(await readFile(path.join(location, 'run.py'))), changedFiles: ['run.py'] }) }, now,
  });
  const benchmarkRegistry = createBenchmarkCommands({ addAuditEvent, appendRuntimeEvent, hashKey,
    baselineMatchesMatrix: () => true, createSemanticTaskBinding: unexpected, isFixedOperatorMission: () => false,
    localC500Config: { enabled: false, executionMode: 'cpu-fixture' }, missionShapeKeyFor: () => 'CPU-fixture',
    normalizeBaselineKind: value => value, operatorTestQueue: queuePort, readMissionRunPy: async id => {
      assert.equal(id, 'B'); counts.reads++;
      return { content: await readFile(path.join(workspace(id), 'run.py'), 'utf8'), source: 'fixture-workspace' };
    },
    prepareExecutionPackage: async ({ request, mission: owner }) => {
      assert.equal(request.missionId, 'B'); assert.equal(owner.id, 'B'); counts.preparation++; return {};
    }, resolveBaselineRunPlan: unexpected, now,
  });
  const agentRegistry = createAgentCommands({ addAuditEvent, appendRuntimeEvent, agentRuntime, hashKey,
    artifactDirForMission: artifactDir, baselineDirForMission: artifactDir, path, mkdir,
    researchDirForMission: id => path.join(artifactDir(id), 'research'),
    buildRuntimePreflight: async owner => { assert.equal(owner.id, 'B'); return { ready: true, workspace: workspace('B') }; },
    isManagedWorkspaceRuntimeMode: () => false, isStrictZeroSourceMission: () => false,
    createWorkspaceCheckpoint: checkpoint, resetMissionWorkspace: unexpected,
    resetMissionRunState: missionState.resetMissionRunState, startAgentRun: unexpected,
    selectResearchBaselineSource: () => ({ id: 'B-source' }), selectResearchDirection: () => 'inspect B', now,
  });
  return { dir, journal, queue, missionState, counts, registry: { ...candidateRegistry, ...benchmarkRegistry, ...agentRegistry },
    load: () => clone(state), set: next => { state = clone(next); }, advanceClock: () => { nowMs += 120_000; },
    loseQueueAck: () => { loseQueueAck = true; }, editSource: () => writeFile(path.join(workspace('B'), 'run.py'), 'edited after effect') };
}
const executeInB = (item, type, overrides = {}) => executeCommand({ journal: item.journal, registry: item.registry,
  state: item.missionState.createMissionRuntimeView(item.load(), 'B'), type, body: bodyFor(type),
  saveState: async () => { throw new Error('injected state save failure'); }, ...overrides });
const recover = (item, state = item.load(), registry = item.registry, missionState = item.missionState) =>
  reconcileCommandJournal(state, { journal: createCommandJournal({ filePath: item.journal.filePath }), registry, missionState });
async function record(name, operation) {
  const started = Date.now(), details = await operation();
  results.push({ name, status: 'passed', elapsedMs: Date.now() - started, ...details });
  console.log('PASS ' + name);
}
const scopes = ['apply-patch', 'start-benchmark', 'runs', 'research', 'materialize-baseline'];
try {
  for (const type of scopes) await record(type + ': inactive B prepared replay after save failure', async () => {
    const item = await fixture('prepared-' + type), original = item.load();
    const owner = original.missions.find(m => m.id === 'B');
    assert.equal(item.registry[type].scopeFor({ recoveryScope: 'active-mission' }), 'mission-runtime');
    assert.equal(item.registry['rollback-stage'].scopeFor, undefined);
    await assert.rejects(executeInB(item, type), /injected state save failure/);
    const entry = (await item.journal.readAll())[0], effects = clone(item.counts);
    assert.equal(entry.schemaVersion, 2); assert.equal(entry.missionId, 'B');
    assert.equal(entry.stateVersionBefore, original.stateVersion); assert.equal(entry.scope, 'mission-runtime');
    assert.equal(entry.status, 'prepared'); assert.equal(entry.effectStarted, true);
    const bytes = await readFile(item.journal.filePath, 'utf8');
    const inspection = await inspectCommandJournal(item.load(), { journal: createCommandJournal({ filePath: item.journal.filePath }),
      registry: item.registry, missionState: item.missionState });
    assert.equal(inspection.blocked[0].code, 'COMMAND_PENDING_RECOVERY');
    assert.equal(inspection.blocked[0].details.missionId, 'B');
    assert.equal(await readFile(item.journal.filePath, 'utf8'), bytes);
    assert.deepEqual(item.counts, effects); assert.deepEqual(item.load(), original);
    item.advanceClock(); await item.editSource();
    const replay = await recover(item);
    assert.deepEqual(replay.blocked, []); assert.deepEqual(replay.replayed, [1]);
    assert.deepEqual(visible(replay.state), visible(original), 'A selection, runtime and saved row stay unchanged');
    assert.deepEqual(item.counts, effects, 'prepared replay repeats no effects, queries or preparation');
    const B = replay.state.missions.find(m => m.id === 'B');
    assert.deepEqual(budgets(B), budgets(owner), 'replay does not renew Mission/round clocks or charge tokens');
    if (type === 'apply-patch') {
      assert.equal(B.patchApplied, true); assert.equal(B.appliedCandidateId, 'candidate-B');
      assert.equal(B.candidateEvaluations[0].sourceRunId, 'generation-B');
      assert.equal(B.candidateEvaluations[0].patchDigest, digest(source));
      const manifest = JSON.parse(await readFile(entry.payload.artifacts.manifest, 'utf8'));
      assert.equal(manifest.missionId, 'B'); assert.equal(manifest.sourceRunId, 'generation-B');
    } else if (type === 'start-benchmark') {
      assert.equal(B.benchmark.runId, entry.intent.runId); assert.equal(B.benchmark.testTaskId, entry.payload.taskId);
      assert.equal(B.benchmark.candidate.sourceRunId, 'generation-B');
      const task = await item.queue.readTask(entry.payload.taskId);
      assert.equal(task.status, 'waiting'); assert.equal(task.payload.runPy, source); assert.equal(task.payload.oracleRunPy, oracle);
      assert.deepEqual(task.payload.matrix, owner.testMatrix); assert.equal(task.payload.deadline, entry.intent.request.deadline);
    } else if (type === 'runs') assert.equal(B.agent.runId, entry.payload.runId);
    else if (type === 'research') assert.equal(B.researchAgent.runId, entry.payload.researchAgent.runId);
    else assert.equal(B.baseline.materializer.runId, entry.payload.materializer.runId);
    item.set({ ...replay.state, stateVersion: original.stateVersion + 1 });
    const acknowledged = await recover(item);
    assert.deepEqual(acknowledged.blocked, []); assert.deepEqual(acknowledged.replayed, []);
    assert.deepEqual(acknowledged.state, item.load()); assert.deepEqual(item.counts, effects);
    assert.equal((await item.journal.readAll())[0].status, 'applied');
    return { type, missionId: entry.missionId, scope: entry.scope, commandId: entry.commandId,
      originalVersion: entry.stateVersionBefore, effectId: entry.effectId, effects };
  });

  await record('ordinary benchmark: lost queue acknowledgement uses exact frozen request', async () => {
    const item = await fixture('benchmark-lost-ack'), original = item.load();
    item.loseQueueAck(); await assert.rejects(executeInB(item, 'start-benchmark'), /lost queue acknowledgement/);
    const entry = (await item.journal.readAll())[0];
    assert.equal(entry.status, 'preparing'); assert.equal(entry.effectStarted, true);
    assert.equal(entry.intent.request.missionId, 'B');
    const bytes = await readFile(item.queue.path, 'utf8'), before = clone(item.counts);
    item.advanceClock(); await item.editSource();
    const replay = await recover(item);
    assert.deepEqual(replay.blocked, []); assert.deepEqual(visible(replay.state), visible(original));
    assert.equal(item.counts.lookup, before.lookup + 1); assert.equal(item.counts.submit, 1);
    assert.equal(item.counts.reads, 1); assert.equal(item.counts.preparation, 1); assert.equal(item.counts.backend, 0);
    assert.equal(await readFile(item.queue.path, 'utf8'), bytes, 'lookup neither rewrites nor processes queue');
    const task = (await item.queue.readTasks())[0], B = replay.state.missions.find(m => m.id === 'B');
    assert.equal(B.benchmark.testTaskId, task.taskId); assert.equal(B.benchmark.runId, entry.intent.runId);
    assert.deepEqual(task.payload, entry.intent.request); assert.equal(task.payload.runPy, source);
    assert.equal(await item.queue.findByRequestId(entry.intent.runId, 'A', entry.intent.request), null);
    await assert.rejects(item.queue.findByRequestId(entry.intent.runId, 'B',
      { ...entry.intent.request, candidate: { ...entry.intent.request.candidate, digest: digest('foreign bytes') } }),
    error => error.code === 'OPERATOR_TEST_REQUEST_CONFLICT');
    return { taskId: task.taskId, runId: entry.intent.runId, requestDigest: digest(JSON.stringify(entry.intent.request)),
      originalDeadline: task.payload.deadline, effects: clone(item.counts) };
  });

  await record('inactive B: lost final journal acknowledgement does not reapply committed state', async () => {
    const item = await fixture('journal-lost-ack'), original = item.load();
    await assert.rejects(executeInB(item, 'apply-patch', {
      journal: failOnce(item.journal, fields => fields.status === 'applied'),
      saveState: async view => {
        const saved = item.missionState.mergeMissionRuntimeView(item.load(), view);
        saved.stateVersion++; item.set(saved); return { ...clone(view), stateVersion: saved.stateVersion };
      },
    }), /journal acknowledgement loss/);
    const committed = item.load(), effects = clone(item.counts);
    assert.equal(committed.commandJournalSeq, 1); assert.equal((await item.journal.readAll())[0].status, 'prepared');
    const replay = await recover(item);
    assert.deepEqual(replay.blocked, []); assert.deepEqual(replay.replayed, []);
    assert.deepEqual(replay.state, committed); assert.deepEqual(visible(replay.state), visible(original));
    assert.deepEqual(item.counts, effects); assert.equal((await item.journal.readAll())[0].status, 'applied');
    return { effects };
  });

  await record('inactive B: missing owner, version and scope guards fail before replay', async () => {
    const item = await fixture('recovery-guards'), original = item.load();
    await assert.rejects(executeInB(item, 'apply-patch'), /state save failure/);
    const entry = (await item.journal.readAll())[0], effects = clone(item.counts);
    const guards = [
      ['missing owner', { missionId: undefined }, original, item.registry, item.missionState, 'COMMAND_RECOVERY_MISSION_MISSING'],
      ['deleted owner', {}, { ...original, missions: original.missions.filter(m => m.id !== 'B') }, item.registry, item.missionState, 'COMMAND_RECOVERY_MISSION_MISSING'],
      ['missing version', { stateVersionBefore: undefined }, original, item.registry, item.missionState, 'COMMAND_RECOVERY_STATE_CHANGED'],
      ['changed global version', {}, { ...original, stateVersion: original.stateVersion + 1 }, item.registry, item.missionState, 'COMMAND_RECOVERY_STATE_CHANGED'],
      ['missing legacy scope', { scope: undefined }, original, item.registry, item.missionState, 'COMMAND_RECOVERY_MISSION_MISMATCH'],
      ['legacy active scope', { scope: 'active-mission' }, original, item.registry, item.missionState, 'COMMAND_RECOVERY_MISSION_MISMATCH'],
      ['invalid scope', { scope: 'global' }, original, item.registry, item.missionState, 'COMMAND_RECOVERY_SCOPE_INVALID'],
      ['handler scope mismatch', {}, original, { ...item.registry, 'apply-patch': { ...item.registry['apply-patch'], scopeFor: () => 'active-mission' } }, item.missionState, 'COMMAND_RECOVERY_SCOPE_INVALID'],
      ['missing Mission ports', {}, original, item.registry, null, 'COMMAND_RECOVERY_SCOPE_UNAVAILABLE'],
    ];
    for (const [name, patch, state, registry, ports, code] of guards) {
      await item.journal.patch(entry.seq, { ...entry, ...patch });
      const bytes = await readFile(item.journal.filePath, 'utf8');
      const inspection = await inspectCommandJournal(clone(state), { journal: item.journal, registry, missionState: ports });
      const rejected = await recover(item, clone(state), registry, ports);
      assert.equal(inspection.blocked[0]?.code, code, name + ': inspection');
      assert.equal(rejected.blocked[0]?.code, code, name + ': recovery');
      assert.deepEqual(rejected.replayed, []); assert.deepEqual(rejected.state, state, name);
      assert.equal(await readFile(item.journal.filePath, 'utf8'), bytes, name);
      assert.deepEqual(item.counts, effects, name);
    }
    return { guards: guards.map(([name, , , , , code]) => ({ name, code })), effects };
  });

  for (const type of scopes.filter(value => value !== 'start-benchmark')) await record(type + ': inactive B unknown effect stays blocked', async () => {
    const item = await fixture('unknown-' + type), original = item.load();
    await assert.rejects(executeInB(item, type, { journal: failOnce(item.journal, fields => fields.status === 'prepared') }), /journal acknowledgement loss/);
    const entry = (await item.journal.readAll())[0], effects = clone(item.counts);
    assert.equal(entry.status, 'preparing'); assert.equal(entry.effectStarted, true);
    const bytes = await readFile(item.journal.filePath, 'utf8');
    const inspection = await inspectCommandJournal(item.load(), { journal: createCommandJournal({ filePath: item.journal.filePath }),
      registry: item.registry, missionState: item.missionState });
    for (let retry = 0; retry < 2; retry++) {
      const rejected = await recover(item);
      assert.equal(rejected.blocked[0].code, 'COMMAND_EFFECT_OUTCOME_UNKNOWN');
      assert.equal(rejected.blocked[0].details.missionId, 'B'); assert.deepEqual(rejected.replayed, []);
      assert.deepEqual(rejected.state, original); assert.deepEqual(item.counts, effects);
    }
    assert.equal(inspection.blocked[0].code, 'COMMAND_EFFECT_OUTCOME_UNKNOWN');
    assert.equal(await readFile(item.journal.filePath, 'utf8'), bytes);
    return { code: inspection.blocked[0].code, effects };
  });

  await record('ordinary benchmark: failed authoritative lookup never permits resubmit', async () => {
    const item = await fixture('benchmark-lookup-failure'); item.loseQueueAck();
    await assert.rejects(executeInB(item, 'start-benchmark'), /lost queue acknowledgement/);
    const bytes = await readFile(item.queue.path, 'utf8'), before = clone(item.counts);
    const registry = { ...item.registry, 'start-benchmark': { ...item.registry['start-benchmark'],
      recover: async () => { throw Object.assign(new Error('fixture authoritative queue unavailable'), { code: 'QUEUE_UNAVAILABLE' }); } } };
    const rejected = await recover(item, item.load(), registry);
    assert.equal(rejected.blocked[0].code, 'COMMAND_RECOVERY_QUERY_FAILED');
    assert.equal(rejected.blocked[0].details.missionId, 'B'); assert.deepEqual(rejected.state, item.load());
    assert.deepEqual(item.counts, before); assert.equal(await readFile(item.queue.path, 'utf8'), bytes);
    return { code: rejected.blocked[0].code, effects: before };
  });

  if (process.env.MULTI_MISSION_RECOVERY_EVIDENCE) {
    await mkdir(path.dirname(process.env.MULTI_MISSION_RECOVERY_EVIDENCE), { recursive: true });
    await writeFile(process.env.MULTI_MISSION_RECOVERY_EVIDENCE, JSON.stringify({
      schemaVersion: 'operator-studio.multi-mission-command-recovery-test/v1', generatedAt: new Date().toISOString(),
      status: 'passed', count: results.length, realPorts: ['command-journal', 'Mission-runtime-view-merge', 'operator-test-queue'],
      execution: { model: false, GPU: false, network: false, provider: 'injected CPU fixture' }, results,
    }, null, 2) + '\n');
  }
  console.log('[multi-mission-command-recovery] ' + results.length + ' cases passed; no model, hardware or network execution');
} finally {
  for (const queue of queues) await queue.dispose();
  await rm(root, { recursive: true, force: true });
}
