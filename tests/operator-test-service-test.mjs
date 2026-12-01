import assert from 'node:assert/strict';
import { createOperatorTestService } from '../client-runtime/application/operator-test-service.mjs';
import { createOperatorTestRoutes } from '../client-runtime/server/operator-test-routes.mjs';

const calls = [];
const service = createOperatorTestService({ queue: {
  path: 'runtime/operator-test-queue.jsonl',
  list: async () => [{ taskId: 'task-1' }],
  get: async (taskId) => { calls.push(['get', taskId]); return { taskId }; },
  cancel: async (taskId) => { calls.push(['cancel', taskId]); return { taskId, status: 'cancel_requested' }; },
} });
assert.deepEqual(await service.list(), { tasks: [{ taskId: 'task-1' }], queueFile: 'runtime/operator-test-queue.jsonl' });
assert.deepEqual(await service.get('task/encoded'), { taskId: 'task/encoded' });
assert.deepEqual(await service.cancel('task-1'), { taskId: 'task-1', status: 'cancel_requested' });

const responses = [];
const routes = createOperatorTestRoutes({ json: (_response, status, body) => responses.push({ status, body }), operatorTests: service });
assert.equal(await routes({ request: { method: 'GET' }, response: {}, url: { pathname: '/api/operator-tests' } }), true);
assert.equal(await routes({ request: { method: 'GET' }, response: {}, url: { pathname: '/api/operator-tests/task%2Fencoded' } }), true);
assert.equal(await routes({ request: { method: 'POST' }, response: {}, url: { pathname: '/api/operator-tests/task-1/cancel' } }), true);
assert.equal(responses[0].body.queueFile, 'runtime/operator-test-queue.jsonl');
assert.equal(responses[1].body.task.taskId, 'task/encoded');
assert.equal(responses[2].body.task.status, 'cancel_requested');
assert.deepEqual(calls, [['get', 'task/encoded'], ['cancel', 'task-1'], ['get', 'task/encoded'], ['cancel', 'task-1']]);
console.log('[operator-test-service] queue projection and HTTP route contracts passed');

// Standalone analysis admission uses the real serialized queue. The service
// receives readTask/readTasks, so inspection cannot advance a backend.
const { mkdtemp, readFile, writeFile, rm } = await import('node:fs/promises');
const { tmpdir } = await import('node:os');
const path = await import('node:path');
const { createOperatorTestQueue } = await import('../client-runtime/operator-test-queue.mjs');
const { canonicalJson, contentDigest } = await import('../client-runtime/execution-package-contract.mjs');
const { createSemanticSnapshot, freezeSemanticSnapshot, createSemanticTaskBinding } = await import('../client-runtime/semantic-snapshot.mjs');
const { completeCorrectness } = await import('../client-runtime/correctness-coverage.mjs');
const { ROUND_BUDGET_MS } = await import('../client-runtime/round-budget-contract.mjs');
const stamp = Date.now();
let clockMs = stamp;
const makeFixture = suffix => {
  const id = 'mission-' + suffix, runPy = 'def run(inputs): return inputs\n', oracleRunPy = 'def run(inputs): return inputs.copy()\n';
  const matrix = { environments: ['C500'], correctnessCases: 24, warmup: 50, repeats: 200,
    testSpec: { correctness: { requestedCases: 24 }, benchmark: { primaryProfile: 'primary', requiredProfiles: ['primary', 'small', 'boundary'] } } };
  const mission = { id, projectId: 'project-' + suffix, status: 'running', missionPaused: false, operator: 'softmax', hardware: ['C500'], metric: 'latency_p50',
    testMatrix: matrix, baseline: { oracleRunPy }, missionBudgetMs: 2400000, missionBudgetStartedAt: new Date(stamp - 10000).toISOString() };
  mission.semanticSnapshot = freezeSemanticSnapshot(createSemanticSnapshot({ mission }));
  const binding = { runId: 'agent-' + suffix, missionId: id, projectId: mission.projectId, roundId: id + ':round:1',
    semanticDigest: mission.semanticSnapshot.digest, contextDigest: contentDigest('context-' + suffix),
    deadlineAt: new Date(stamp + 300000).toISOString() };
  mission.agent = { runId: binding.runId, missionId: id, status: 'running', resourceRelease: { confirmed: false, status: 'active' }, operatorTools: { ...binding, schemaVersion: 'operator-studio.agent-tools/v1', methodDigest: contentDigest('method') } };
  mission.iterationStats = { loopStatus: 'running', roundBudget: { roundId: binding.roundId, roundNumber: 1, startedAt: new Date(stamp - 1000).toISOString(),
    deadlineAt: new Date(stamp - 1000 + ROUND_BUDGET_MS).toISOString(), budgetMs: ROUND_BUDGET_MS, status: 'active' } };
  const pkg = Object.fromEntries(['packageDigest', 'admissionId', 'preparedArtifactDigest', 'acceptanceDigest', 'environmentDigest'].map(key => [key, contentDigest(key + suffix)]));
  const payload = { schemaVersion: 1, requestId: 'source-run-' + suffix, missionId: id, purpose: 'candidate',
    operator: 'softmax', checks: ['correctness', 'benchmark'], candidate: { id: 'candidate-' + suffix, digest: contentDigest('patch-' + suffix), sourceRunId: 'old-agent-' + suffix },
    matrix, runPy, oracleRunPy, ...pkg, workspaceId: id, semanticBinding: createSemanticTaskBinding(mission.semanticSnapshot, {
      testSpec: matrix.testSpec, oracleDigest: contentDigest(oracleRunPy), baselineDigest: contentDigest(oracleRunPy) }),
    deadline: new Date(stamp - 100).toISOString(), limits: { timeoutSeconds: 600 },
    diagnosticsPlan: { tools: [] }, target: { platform: 'metax-maca', device: 'gpu' } };
  const source = { schemaVersion: 2, taskId: 'source-queue-' + suffix, remoteTaskId: 'source-backend-' + suffix,
    status: 'completed', resourceRelease: { confirmed: true }, payload,
    result: { status: 'completed', publishable: false, correctness: completeCorrectness(24),
      environment: { source: 'metax-c500', executionMode: 'gpu', liveHardware: true, publishable: false },
      executionPackage: { ...pkg, workspaceId: id }, benchmark: [{ profile: 'primary', value: 8, unit: 'us' }],
      measurementBinding: { candidateSourceDigest: contentDigest(runPy), oracleDigest: contentDigest(oracleRunPy),
        binding: { runId: payload.requestId, taskId: 'source-backend-' + suffix, candidateDigest: payload.candidate.digest,
          sourceRunId: payload.candidate.sourceRunId, semanticDigest: mission.semanticSnapshot.digest } } } };
  return { mission, binding, source, runPy, oracleRunPy };
};
const one = makeFixture('one'), two = makeFixture('two');
const state = { activeMissionId: two.mission.id, missions: [one.mission, two.mission] };
const initialState = JSON.stringify(state), initialOne = JSON.stringify(one.source), initialTwo = JSON.stringify(two.source);
const analysisRoot = await mkdtemp(path.join(tmpdir(), 'analysis-service-'));
const analysisQueueFile = path.join(analysisRoot, 'queue.jsonl');
const backendPayloads = new Map(), polls = new Map();
let backendSubmits = 0, active = 0, maxActive = 0;
const analysisQueue = createOperatorTestQueue({ filePath: analysisQueueFile, serviceClient: {
  async submit(payload) {
    active++; maxActive = Math.max(active, maxActive); backendSubmits++;
    const taskId = 'analysis-backend-' + backendSubmits; backendPayloads.set(taskId, payload);
    return { taskId, status: 'queued' };
  },
  async get(taskId) {
    const count = (polls.get(taskId) || 0) + 1; polls.set(taskId, count);
    if (count < 2) return { taskId, status: 'running' };
    active--;
    const payload = backendPayloads.get(taskId);
    return { taskId, status: 'completed', resourceRelease: { confirmed: true },
      result: payload.purpose === 'analysis' ? { analysisOnly: true, analysisSource: payload.analysisSource, publishable: false, benchmark: [],
        measurementBinding: { candidateSourceDigest: contentDigest(payload.runPy), oracleDigest: contentDigest(payload.oracleRunPy),
          binding: { runId: payload.requestId, taskId, candidateDigest: payload.candidate.digest,
            sourceRunId: payload.candidate.sourceRunId, semanticDigest: payload.semanticBinding.semanticDigest } } } : { benchmark: [] } };
  },
} });
const queuePort = { path: analysisQueue.path, list: analysisQueue.readTasks, get: analysisQueue.readTask,
  cancel: analysisQueue.cancel, submit: analysisQueue.submit, findByRequestId: analysisQueue.findByRequestId };
const createAnalysisService = overrides => createOperatorTestService({
  queue: queuePort, readState: async () => structuredClone(state),
  missionView: (snapshot, missionId) => ({ ...snapshot, ...snapshot.missions.find(mission => mission.id === missionId), activeMissionId: missionId }),
  backend: { kind: 'local-metax-c500', enabled: true }, now: () => clockMs,
  validateAnalysisSource: async ({ sourceTask }) => ({ verified: true, runPy: sourceTask.payload.runPy, oracleRunPy: sourceTask.payload.oracleRunPy }),
  ...overrides,
});
const analyze = createAnalysisService();
const inputFor = fixture => ({ binding: fixture.binding, sourceTaskId: fixture.source.taskId, tools: ['profiler'], reason: ' Compare matrix issue rate. ', metrics: ['Total Cycles'] });
try {
  await writeFile(analysisQueueFile, [one.source, two.source].map(JSON.stringify).join('\n') + '\n');
  const [first, duplicate] = await Promise.all([analyze.requestAnalysis(inputFor(one)), analyze.requestAnalysis(inputFor(one))]);
  assert.equal(first.taskId, duplicate.taskId, 'same request is one durable task even for concurrent submissions');
  assert.equal((await analyze.requestAnalysis(inputFor(one))).idempotent, true);
  assert.equal(backendSubmits, 0, 'admission cannot start GPU work');
  const durable = await analysisQueue.readTask(first.taskId);
  assert.equal(durable.payload.purpose, 'analysis');
  assert.equal(durable.payload.analysisOnly, true);
  assert.deepEqual(durable.payload.checks, ['diagnostics']);
  assert.deepEqual(durable.payload.diagnosticsPlan.tools, ['tracer', 'profiler']);
  assert.equal(durable.payload.diagnosticsPlan.reproducibility.enabled, false);
  assert.equal(durable.payload.runPy, one.source.payload.runPy);
  assert.deepEqual(durable.payload.matrix, one.source.payload.matrix);
  assert.equal(durable.payload.packageDigest, one.source.payload.packageDigest);
  assert.equal(durable.payload.preparedArtifactDigest, one.source.payload.preparedArtifactDigest);
  assert.equal(durable.payload.deadline, new Date(stamp + 180000).toISOString());
  assert.equal(one.source.payload.deadline, JSON.parse(initialOne).payload.deadline, 'expired historical test deadline remains untouched; analysis uses requester clock');
  assert.equal(first.result, null);
  assert.equal(JSON.stringify(first).includes('def run'), false);
  const beforeStatus = await readFile(analysisQueueFile, 'utf8');
  await analyze.getAnalysis({ binding: one.binding, taskId: first.taskId });
  assert.equal(await readFile(analysisQueueFile, 'utf8'), beforeStatus, 'status cannot write or advance queue');
  assert.equal(backendSubmits, 0);
  await assert.rejects(analyze.getAnalysis({ binding: two.binding, taskId: first.taskId }), { code: 'ANALYSIS_BINDING_MISMATCH' });

  const ordinary = await analysisQueue.submit({ ...two.source.payload, requestId: 'ordinary-test-between-analysis',
    deadline: new Date(stamp + 500000).toISOString() });
  const second = await analyze.requestAnalysis(inputFor(two));
  assert.notEqual(first.taskId, second.taskId);
  for (let count = 0; count < 12; count++) await analysisQueue.process();
  assert.equal((await analysisQueue.readTask(first.taskId)).status, 'completed');
  assert.equal((await analysisQueue.readTask(ordinary.taskId)).status, 'completed');
  assert.equal((await analysisQueue.readTask(second.taskId)).status, 'completed');
  assert.deepEqual([...backendPayloads.values()].map(payload => payload.purpose), ['analysis', 'candidate', 'analysis']);
  assert.equal(maxActive, 1, 'two Missions and ordinary benchmarks share exactly one execution slot');
  const completed = await analyze.getAnalysis({ binding: one.binding, taskId: first.taskId });
  assert.deepEqual(completed.result.benchmark, []);
  assert.equal(completed.result.analysisOnly, true);
  assert.equal(completed.result.publishable, false);
  assert.equal(JSON.stringify(completed).includes('def run'), false);
  const completedRecord = await analysisQueue.readTask(first.taskId);
  const statusForRecord = record => createAnalysisService({ queue: { ...queuePort, get: async () => record } })
    .getAnalysis({ binding: one.binding, taskId: first.taskId });
  for (const status of ['failed', 'cancelled', 'quarantined']) {
    const typedFailure = { ...completedRecord, status, resourceRelease: { confirmed: false, status: 'quarantined' },
      error: { code: 'METAX_C500_ANALYSIS_DEADLINE_EXCEEDED', message: 'Original diagnostic deadline expired before result creation.' },
      result: { status: 'failed', benchmark: [{ profile: 'primary', value: 999 }], tracer: { events: [{ name: 'unbound' }] } } };
    const observedFailure = await statusForRecord(typedFailure);
    assert.equal(observedFailure.status, status);
    assert.equal(observedFailure.error.code, typedFailure.error.code, 'early failure keeps its real typed code');
    assert.equal(observedFailure.error.message, typedFailure.error.message);
    assert.equal(observedFailure.resourceRelease.confirmed, false);
    assert.equal(observedFailure.result, null, 'unbound or graded failed result cannot become diagnostic evidence');
    assert.equal(observedFailure.resultUnavailableReason, 'ANALYSIS_RESULT_ENVELOPE_UNAVAILABLE');
  }
  const missingSourceFailure = await statusForRecord({ ...completedRecord, status: 'failed',
    error: { code: 'SOURCE_TASK_MISSING', message: 'Original source task is missing.' },
    result: { analysisOnly: true, publishable: false, benchmark: [] } });
  assert.equal(missingSourceFailure.error.code, 'SOURCE_TASK_MISSING');
  assert.equal(missingSourceFailure.result, null);
  assert.equal(missingSourceFailure.resultUnavailableReason, 'ANALYSIS_RESULT_ENVELOPE_UNAVAILABLE');
  await assert.rejects(statusForRecord({ ...completedRecord,
    result: { analysisOnly: true, publishable: false, benchmark: [] } }), { code: 'ANALYSIS_RESULT_INVALID' });
  const missingEnvelopeFailure = await statusForRecord({ ...completedRecord, status: 'failed',
    error: { code: 'SUPERVISOR_RESULT_MISSING', message: 'No runner result was written.' }, result: null });
  assert.equal(missingEnvelopeFailure.error.code, 'SUPERVISOR_RESULT_MISSING');
  assert.equal(missingEnvelopeFailure.result, null);
  assert.equal(missingEnvelopeFailure.resultUnavailableReason, 'ANALYSIS_RESULT_ENVELOPE_UNAVAILABLE');
  await assert.rejects(statusForRecord({ ...completedRecord, result: null }), { code: 'ANALYSIS_RESULT_INVALID' });
  await assert.rejects(statusForRecord({ ...completedRecord, result: { analysisOnly: true, publishable: false,
    analysisSource: completedRecord.payload.analysisSource, benchmark: [{ value: 999 }] } }), { code: 'ANALYSIS_RESULT_INVALID' });
  clockMs = stamp + 300001;
  assert.equal((await analyze.getAnalysis({ binding: one.binding, taskId: first.taskId })).status, 'completed', 'expired requester can inspect its own durable analysis');
  assert.equal((await analyze.requestAnalysis(inputFor(one))).idempotent, true, 'repeat cannot renew its original analysis deadline');
  await assert.rejects(analyze.requestAnalysis({ ...inputFor(one), reason: 'A distinct expired request.' }), { code: 'ANALYSIS_DEADLINE_EXPIRED' });
  clockMs = stamp;
  const nextBinding = { ...one.binding, runId: 'next-agent', contextDigest: contentDigest('next-context') };
  one.mission.agent = { ...one.mission.agent, runId: nextBinding.runId, missionId: one.mission.id, operatorTools: nextBinding };
  assert.equal((await analyze.getAnalysis({ binding: nextBinding, taskId: first.taskId })).requester.runId, one.binding.runId, 'new round can inspect old same-Mission analysis with explicit old requester');
  const nextSemanticBinding = { ...nextBinding, semanticDigest: contentDigest('edited-mission-semantics') };
  one.mission.agent.operatorTools = nextSemanticBinding;
  await assert.rejects(analyze.getAnalysis({ binding: nextSemanticBinding, taskId: first.taskId }), { code: 'ANALYSIS_BINDING_MISMATCH' });
  one.mission.agent = { ...one.mission.agent, runId: one.binding.runId, missionId: one.mission.id, operatorTools: one.binding };

  const rejectSource = async (change, code = 'ANALYSIS_SOURCE_INVALID') => {
    const foreign = structuredClone(one.source); change(foreign);
    const rejecting = createAnalysisService({ queue: { ...queuePort, get: async () => foreign, findByRequestId: async () => null } });
    await assert.rejects(rejecting.requestAnalysis(inputFor(one)), { code });
  };
  await rejectSource(source => { source.payload.missionId = two.mission.id; });
  await rejectSource(source => { source.payload.purpose = 'baseline'; });
  await rejectSource(source => { source.payload.purpose = 'analysis'; source.payload.analysisOnly = true; });
  await rejectSource(source => { source.resourceRelease.confirmed = false; });
  await rejectSource(source => { source.result.simulated = true; });
  await rejectSource(source => { source.result.environment.liveHardware = false; });
  await rejectSource(source => { source.result.correctness.coverage.executedCases = 1; });
  await rejectSource(source => { source.payload.matrix.correctnessCases = 1; source.result.correctness = completeCorrectness(1); });
  await rejectSource(source => { source.result.measurementBinding.binding.taskId = 'foreign-backend'; });
  await rejectSource(source => { source.result.executionPackage.preparedArtifactDigest = contentDigest('foreign'); });
  await rejectSource(source => { source.payload.matrix.testSpec.correctness.requestedCases = 1; }, 'ANALYSIS_SOURCE_CHANGED');
  const changedBytes = createAnalysisService({ queue: { ...queuePort, findByRequestId: async () => null },
    validateAnalysisSource: async () => ({ verified: true, runPy: 'wrong source', oracleRunPy: one.oracleRunPy }) });
  await assert.rejects(changedBytes.requestAnalysis(inputFor(one)), { code: 'ANALYSIS_SOURCE_CHANGED' });
  await assert.rejects(createAnalysisService({ backend: { kind: 'cpu-e2e', enabled: true } }).requestAnalysis(inputFor(one)), { code: 'ANALYSIS_BACKEND_UNSUPPORTED' });
  await assert.rejects(analyze.requestAnalysis({ ...inputFor(one), command: 'anything' }), { code: 'ANALYSIS_REQUEST_INVALID' });
  await assert.rejects(analyze.requestAnalysis({ ...inputFor(one), binding: { ...one.binding, contextDigest: contentDigest('forged') } }), { code: 'ANALYSIS_BINDING_MISMATCH' });
  // A smaller real contract remains its own immutable contract, rather than
  // inheriting a global hard-coded count from the standard 24-case profiles.
  const small = makeFixture('small-contract');
  small.mission.testMatrix.correctnessCases = 3;
  small.mission.testMatrix.testSpec.correctness.requestedCases = 3;
  small.mission.semanticSnapshot = freezeSemanticSnapshot(createSemanticSnapshot({ mission: small.mission }));
  small.binding.semanticDigest = small.mission.semanticSnapshot.digest;
  small.mission.agent.operatorTools = small.binding;
  small.source.payload.matrix = structuredClone(small.mission.testMatrix);
  small.source.payload.semanticBinding = createSemanticTaskBinding(small.mission.semanticSnapshot, {
    testSpec: small.mission.testMatrix.testSpec, oracleDigest: contentDigest(small.oracleRunPy), baselineDigest: contentDigest(small.oracleRunPy) });
  small.source.result.correctness = completeCorrectness(3);
  small.source.result.measurementBinding.binding.semanticDigest = small.binding.semanticDigest;
  let smallPayload;
  const smallService = createAnalysisService({ readState: async () => ({ activeMissionId: small.mission.id, missions: [small.mission] }),
    queue: { ...queuePort, findByRequestId: async () => null, get: async () => small.source,
      submit: async payload => { smallPayload = payload; return { taskId: 'small-analysis', status: 'waiting', payload, result: null }; } } });
  assert.equal((await smallService.requestAnalysis(inputFor(small))).status, 'waiting');
  assert.equal(smallPayload.matrix.correctnessCases, 3);
  assert.equal(smallPayload.matrix.testSpec.correctness.requestedCases, 3);
  const rejectInactive = async (mutate, expectedCode) => {
    const snapshot = structuredClone(state), owner = snapshot.missions.find(item => item.id === one.mission.id);
    mutate(owner);
    let writes = 0;
    const stoppedService = createAnalysisService({ readState: async () => structuredClone(snapshot), queue: {
      ...queuePort, findByRequestId: async () => null, submit: async () => { writes++; throw new Error('Inactive analysis must never submit.'); },
    } });
    await assert.rejects(stoppedService.requestAnalysis({ ...inputFor(one), reason: 'A distinct new request after cancellation.' }), { code: expectedCode });
    assert.equal(writes, 0);
  };
  await rejectInactive(owner => { owner.missionPaused = true; }, 'ANALYSIS_MISSION_INACTIVE');
  await rejectInactive(owner => { owner.iterationStats.loopStatus = 'stopped'; }, 'ANALYSIS_MISSION_INACTIVE');
  await rejectInactive(owner => { owner.status = 'stopped'; }, 'ANALYSIS_MISSION_INACTIVE');
  await rejectInactive(owner => { owner.workflowRecovery = { resourceRelease: { confirmed: false, reason: 'mission_stop', requestedAt: new Date(stamp).toISOString(), resources: [] } }; }, 'ANALYSIS_MISSION_INACTIVE');
  for (const status of ['cancel_requested', 'stopping', 'cancelled', 'completed', 'failed', 'awaiting_action'])
    await rejectInactive(owner => { owner.agent.status = status; }, 'ANALYSIS_AGENT_INACTIVE');
  await rejectInactive(owner => { owner.agent.resourceRelease = { confirmed: false, status: 'quarantined', quarantined: true }; }, 'ANALYSIS_RESOURCE_RELEASE_PENDING');
  let raceState = structuredClone(state), raceWrites = 0;
  const stopDuringRead = createAnalysisService({ readState: async () => structuredClone(raceState), queue: {
    ...queuePort, findByRequestId: async () => null, submit: async () => { raceWrites++; throw new Error('Stop during source check must never submit.'); },
  }, validateAnalysisSource: async () => {
    const owner = raceState.missions.find(item => item.id === one.mission.id);
    owner.missionPaused = true; owner.iterationStats.loopStatus = 'stopped';
    owner.agent.status = 'cancel_requested';
    return { verified: true, runPy: one.runPy, oracleRunPy: one.oracleRunPy };
  } });
  await assert.rejects(stopDuringRead.requestAnalysis({ ...inputFor(one), reason: 'Stop persisted during source inspection.' }), { code: 'ANALYSIS_MISSION_INACTIVE' });
  assert.equal(raceWrites, 0);
  // Existing receipt/status remain readable after stop; neither can create a task.
  const stoppedSnapshot = structuredClone(state), stoppedOwner = stoppedSnapshot.missions.find(item => item.id === one.mission.id);
  stoppedOwner.missionPaused = true; stoppedOwner.iterationStats.loopStatus = 'stopped'; stoppedOwner.agent.status = 'cancel_requested';
  const stoppedRead = createAnalysisService({ readState: async () => structuredClone(stoppedSnapshot) });
  const stoppedBytes = await readFile(analysisQueueFile, 'utf8');
  assert.equal((await stoppedRead.requestAnalysis(inputFor(one))).idempotent, true);
  assert.equal((await stoppedRead.getAnalysis({ binding: one.binding, taskId: first.taskId })).taskId, first.taskId);
  assert.equal(await readFile(analysisQueueFile, 'utf8'), stoppedBytes);
  // A completed old stop summary does not reject a new, normally running Agent.
  const resumedSnapshot = structuredClone(state), resumedOwner = resumedSnapshot.missions.find(item => item.id === one.mission.id);
  resumedOwner.workflowRecovery = { resourceRelease: { reason: 'mission_stop', confirmed: true, status: 'confirmed',
    resources: [{ kind: 'agent', id: 'previous-cancelled-agent', confirmed: true, status: 'confirmed' }] } };
  let resumedPayload;
  const resumed = createAnalysisService({ readState: async () => structuredClone(resumedSnapshot), queue: { ...queuePort, findByRequestId: async () => null,
    submit: async payload => { resumedPayload = payload; return { taskId: 'resumed-analysis', status: 'waiting', payload, result: null }; } } });
  assert.equal((await resumed.requestAnalysis({ ...inputFor(one), reason: 'A running Agent after confirmed prior stop can submit.' })).status, 'waiting');
  assert.equal(resumedPayload.purpose, 'analysis');
  const refOnlySource = structuredClone(one.source); delete refOnlySource.payload.runPy; delete refOnlySource.payload.oracleRunPy;
  let refOnlyPayload;
  const refOnly = createAnalysisService({ queue: { ...queuePort, get: async () => refOnlySource, findByRequestId: async () => null,
    submit: async payload => { refOnlyPayload = payload; return { taskId: 'ref-only-analysis', status: 'waiting', payload, result: null }; } },
    validateAnalysisSource: async () => ({ verified: true, runPy: one.runPy, oracleRunPy: one.oracleRunPy }) });
  await refOnly.requestAnalysis(inputFor(one));
  assert.equal(refOnlyPayload.runPy, one.runPy);
  const originalBudgetMs = one.mission.missionBudgetMs;
  const originalRound = structuredClone(one.mission.iterationStats.roundBudget);
  let budgetPayload = null;
  const budgetQueue = { ...queuePort, findByRequestId: async () => null,
    submit: async payload => { budgetPayload = payload; return { taskId: 'budget-analysis', status: 'waiting', payload, result: null, resourceRelease: { confirmed: true } }; } };
  one.mission.missionBudgetMs = 55000; // Started 10 seconds ago: 45 seconds remain.
  await createAnalysisService({ queue: budgetQueue }).requestAnalysis({ ...inputFor(one), reason: 'Mission budget remains authoritative.' });
  assert.equal(budgetPayload.deadline, new Date(stamp + 45000).toISOString());
  assert.equal(budgetPayload.limits.timeoutSeconds, 45);
  one.mission.missionBudgetMs = originalBudgetMs;
  one.mission.iterationStats.roundBudget = { ...originalRound, startedAt: new Date(stamp - ROUND_BUDGET_MS + 20000).toISOString(),
    deadlineAt: new Date(stamp + 20000).toISOString() };
  await createAnalysisService({ queue: budgetQueue }).requestAnalysis({ ...inputFor(one), reason: 'Original round budget remains authoritative.' });
  assert.equal(budgetPayload.deadline, new Date(stamp + 20000).toISOString());
  assert.equal(budgetPayload.limits.timeoutSeconds, 20);
  one.mission.iterationStats.roundBudget = originalRound;
  const originalAgent = structuredClone(one.mission.agent);
  const racing = createAnalysisService({ queue: budgetQueue, validateAnalysisSource: async () => {
    one.mission.agent = { ...one.mission.agent, runId: 'changed-during-package-read' };
    return { verified: true, runPy: one.runPy, oracleRunPy: one.oracleRunPy };
  } });
  await assert.rejects(racing.requestAnalysis({ ...inputFor(one), reason: 'Do not admit after context changes during source read.' }), { code: 'ANALYSIS_BINDING_MISMATCH' });
  one.mission.agent = originalAgent;
  assert.equal(JSON.stringify(one.source), initialOne);
  assert.equal(JSON.stringify(two.source), initialTwo);
  // Restore fixture's annotation-only extra keys so this verifies no service state writes.
  one.mission.agent = JSON.parse(initialState).missions[0].agent;
  assert.equal(JSON.stringify(state), initialState);
} finally {
  await analysisQueue.dispose();
  await rm(analysisRoot, { recursive: true, force: true });
}
console.log('[operator-test-service] standalone analysis identity, bounded clocks, durable idempotency, read-only status and shared serial queue passed');

const analysisCalls = [], analysisResponses = [];
const analysisRoutes = createOperatorTestRoutes({
  json: (_response, status, body) => analysisResponses.push({ status, body }),
  readJson: async request => request.body,
  operatorTests: { requestAnalysis: async body => { analysisCalls.push(['request', body]); return { taskId: 'analysis-task', status: 'waiting' }; },
    getAnalysis: async body => { analysisCalls.push(['status', body]); return { taskId: 'analysis-task', status: 'completed' }; } },
});
const routeRequest = { binding: one.binding, sourceTaskId: 'source', tools: ['tracer'], reason: 'Inspect launches.' };
assert.equal(await analysisRoutes({ request: { method: 'POST', body: routeRequest }, response: {}, url: { pathname: '/api/operator-tests/analysis' } }), true);
const routeStatus = { binding: one.binding, taskId: 'analysis-task' };
assert.equal(await analysisRoutes({ request: { method: 'POST', body: routeStatus }, response: {}, url: { pathname: '/api/operator-tests/analysis/status' } }), true);
assert.deepEqual(analysisCalls, [['request', routeRequest], ['status', routeStatus]]);
assert.deepEqual(analysisResponses.map(row => row.status), [202, 200]);
console.log('[operator-test-service] standalone analysis HTTP routes only forward bounded parsed bodies');

// Released reference diagnostics are explicit, source-bound observations. They
// reuse this queue without resuming a Mission or borrowing its expired clock.
const referenceMode = 'released-reference/v1';
const releasedFixture = () => {
  const value = makeFixture('released-reference'), { mission, source } = value;
  source.payload.matrix = structuredClone(source.payload.matrix);
  mission.status = 'blocked'; mission.missionPaused = true; mission.iterationStats.loopStatus = 'stopped';
  mission.missionBudgetStartedAt = new Date(stamp - 3600000).toISOString();
  mission.agent.status = 'completed'; mission.agent.resourceRelease = { confirmed: true, status: 'confirmed' };
  mission.workflowRecovery = { resourceRelease: { confirmed: true, blocked: false, reason: 'mission_stop', resources: [] } };
  source.payload.purpose = 'baseline'; source.payload.baselineKind = 'pytorch_reference';
  source.payload.runPy = value.oracleRunPy; value.runPy = value.oracleRunPy;
  source.payload.candidate = { id: 'pytorch-reference', digest: contentDigest(value.runPy), sourceRunId: null };
  source.result.measurementBinding.candidateSourceDigest = contentDigest(value.runPy);
  source.result.measurementBinding.binding.candidateDigest = source.payload.candidate.digest;
  source.result.measurementBinding.binding.sourceRunId = null;
  source.result.measurementBinding.benchmarkEntrypoints = { candidate: 'run', reference: 'run', sharedInputs: true };
  source.result.benchmark = ['primary', 'small', 'boundary'].map(profile => ({ profile, comparisonUsable: false, settled: false }));
  value.binding = { missionId: mission.id, projectId: mission.projectId, semanticDigest: mission.semanticSnapshot.digest,
    sourceResultDigest: contentDigest(canonicalJson(source.result)) };
  value.input = { mode: referenceMode, sourceTaskId: source.taskId, binding: value.binding, reason: 'Observe original primary reference timing.' };
  return value;
};
const released = releasedFixture(), releasedRoot = await mkdtemp(path.join(tmpdir(), 'released-reference-service-'));
const releasedQueueFile = path.join(releasedRoot, 'queue.jsonl');
const releasedBefore = JSON.stringify(released), admissionCache = new Map();
let referenceBackendCalls = 0, referencePreparationCalls = 0;
const releasedQueue = createOperatorTestQueue({ filePath: releasedQueueFile, serviceClient: {
  submit: async () => { referenceBackendCalls++; throw new Error('Admission and status must not dispatch a device.'); },
  get: async () => { throw new Error('No device polling in this admission test.'); },
} });
const releasedQueuePort = { path: releasedQueue.path, list: releasedQueue.readTasks, get: releasedQueue.readTask,
  cancel: releasedQueue.cancel, submit: releasedQueue.submit, findByRequestId: releasedQueue.findByRequestId };
const referenceService = (fixture = released, overrides = {}) => createOperatorTestService({
  queue: releasedQueuePort, readState: async () => ({ activeMissionId: fixture.mission.id, missions: [structuredClone(fixture.mission)] }),
  missionView: (snapshot, missionId) => ({ ...snapshot, ...snapshot.missions.find(mission => mission.id === missionId), activeMissionId: missionId }),
  backend: { kind: 'local-metax-c500', enabled: true }, now: () => clockMs,
  validateAnalysisSource: async ({ sourceTask }) => ({ verified: true, runPy: sourceTask.payload.runPy,
    oracleRunPy: sourceTask.payload.oracleRunPy, entrypoints: { candidate: 'run.py', acceptance: 'oracle.py' } }),
  prepareReferenceAnalysis: async ({ request, sourceTask }) => {
    referencePreparationCalls++;
    assert.equal(request.analysisSource.sourceResultDigest, contentDigest(canonicalJson(sourceTask.result)));
    if (!admissionCache.has(request.requestId)) admissionCache.set(request.requestId,
      { admissionId: contentDigest('diagnostic-admission'), preparedArtifactDigest: contentDigest('diagnostic-artifact'),
        deadline: request.deadline, timeoutSeconds: 180 });
    return structuredClone(admissionCache.get(request.requestId));
  }, ...overrides,
});
try {
  clockMs = stamp;
  await writeFile(releasedQueueFile, JSON.stringify(released.source) + '\n');
  const refService = referenceService();
  const [a, b] = await Promise.all([refService.requestAnalysis(released.input), refService.requestAnalysis(released.input)]);
  assert.equal(a.taskId, b.taskId);
  const task = await releasedQueue.readTask(a.taskId), payload = task.payload;
  assert.equal((await releasedQueue.readTasks()).length, 2, 'one source plus one analysis, despite concurrent requests');
  assert.equal(referenceBackendCalls, 0);
  assert.equal(payload.mode, referenceMode); assert.equal(payload.analysisOnly, true); assert.equal(payload.purpose, 'analysis');
  assert.deepEqual(payload.checks, ['diagnostics']);
  assert.deepEqual(payload.analysisSource, { queueTaskId: released.source.taskId, backendTaskId: released.source.remoteTaskId,
    candidateSourceDigest: contentDigest(released.runPy), sourcePurpose: 'baseline', sourceResultDigest: released.binding.sourceResultDigest });
  assert.deepEqual(payload.analysisRequester, { mode: referenceMode, ...released.binding });
  assert.deepEqual(payload.matrix, released.source.payload.matrix); assert.deepEqual(payload.candidate, released.source.payload.candidate);
  assert.equal(payload.packageDigest, released.source.payload.packageDigest);
  assert.notEqual(payload.admissionId, released.source.payload.admissionId, 'diagnostics have a separate admission; original remains intact');
  assert.equal(payload.runPy, released.runPy); assert.equal(payload.oracleRunPy, released.oracleRunPy);
  assert.deepEqual(payload.diagnosticsPlan, { schemaVersion: 'operator-studio.diagnostic-plan/v1', policy: 'on-demand', profile: 'primary',
    tools: [], reason: released.input.reason, budgetMs: 180000, baselineComparison: false,
    reproducibility: { enabled: true, mode: referenceMode, order: 'ABBA', budgetMs: 45000 } });
  assert.equal(payload.deadline, new Date(stamp + 180000).toISOString());
  assert.equal(payload.limits.timeoutSeconds, 180);
  const writesBefore = await readFile(releasedQueueFile, 'utf8'), preparationBefore = referencePreparationCalls;
  clockMs = stamp + 500000;
  assert.equal((await refService.requestAnalysis(released.input)).idempotent, true);
  assert.equal(referencePreparationCalls, preparationBefore, 'durable replay does not reprepare or renew time');
  assert.equal((await refService.getAnalysis({ mode: referenceMode, binding: released.binding, taskId: task.taskId })).taskId, task.taskId);
  assert.equal(await readFile(releasedQueueFile, 'utf8'), writesBefore);
  await assert.rejects(refService.requestAnalysis({ ...released.input, reason: 'Change reason to request another task.' }), { code: 'ANALYSIS_REQUEST_CONFLICT' });
  await assert.rejects(refService.requestAnalysis({ ...released.input, binding: { ...released.binding, sourceResultDigest: contentDigest('different') } }), { code: 'ANALYSIS_REQUEST_CONFLICT' });
  await assert.rejects(refService.getAnalysis({ mode: referenceMode, taskId: task.taskId,
    binding: { ...released.binding, semanticDigest: contentDigest('other') } }), { code: 'ANALYSIS_BINDING_MISMATCH' });
  clockMs = stamp;
  const rejectReference = async (change, code = 'ANALYSIS_SOURCE_INVALID', overrides = {}) => {
    const fixture = releasedFixture(), originalResultDigest = fixture.binding.sourceResultDigest;
    change(fixture);
    // Bind deliberately malformed source evidence so each negative exercises
    // its qualification guard, rather than stopping at the result hash guard.
    if (fixture.binding.sourceResultDigest === originalResultDigest)
      fixture.binding.sourceResultDigest = contentDigest(canonicalJson(fixture.source.result));
    let writes = 0;
    const rejecting = referenceService(fixture, { queue: { ...releasedQueuePort, findByRequestId: async () => null,
      get: async () => structuredClone(fixture.source), submit: async () => { writes++; throw new Error('Invalid reference dispatched.'); } }, ...overrides });
    await assert.rejects(rejecting.requestAnalysis(fixture.input), { code }); assert.equal(writes, 0);
  };
  await rejectReference(v => { v.input.extra = true; }, 'ANALYSIS_REQUEST_INVALID');
  await rejectReference(v => { v.input.binding.extra = true; }, 'ANALYSIS_REQUEST_INVALID');
  await rejectReference(v => { v.source.payload.purpose = 'candidate'; });
  await rejectReference(v => { v.source.payload.baselineKind = 'user-defined'; });
  await rejectReference(v => { v.source.result.correctness.coverage.executedCases = 1; });
  await rejectReference(v => { v.source.resourceRelease.confirmed = false; });
  await rejectReference(v => { v.source.result.environment.liveHardware = false; });
  await rejectReference(v => { v.source.result.measurementBinding.binding.taskId = 'other'; });
  await rejectReference(v => { v.binding.sourceResultDigest = contentDigest('forged-result'); });
  await rejectReference(v => { v.source.payload.matrix.testSpec.correctness.requestedCases = 1; }, 'ANALYSIS_SOURCE_CHANGED');
  await rejectReference(v => { v.source.payload.packageDigest = contentDigest('changed-package'); });
  await rejectReference(v => { v.mission.missionPaused = false; }, 'ANALYSIS_REFERENCE_OWNER_NOT_RELEASED');
  await rejectReference(v => { v.mission.agent.status = 'running'; }, 'ANALYSIS_REFERENCE_OWNER_NOT_RELEASED');
  await rejectReference(v => { v.mission.agent.resourceRelease.confirmed = false; }, 'ANALYSIS_REFERENCE_OWNER_NOT_RELEASED');
  await rejectReference(v => { v.mission.workflowRecovery.resourceRelease.confirmed = false; }, 'ANALYSIS_REFERENCE_OWNER_NOT_RELEASED');
  await rejectReference(v => { v.mission.researchAgent = { runId: 'active-research', status: 'running' }; }, 'ANALYSIS_REFERENCE_OWNER_NOT_RELEASED');
  await rejectReference(() => {}, 'ANALYSIS_SOURCE_CHANGED', { validateAnalysisSource: async () => ({ verified: true,
    runPy: released.runPy, oracleRunPy: released.oracleRunPy, entrypoints: { candidate: 'same.py', acceptance: 'same.py' } }) });
  await rejectReference(() => {}, 'ANALYSIS_SOURCE_CHANGED', { validateAnalysisSource: async () => ({ verified: true,
    runPy: released.runPy + '\n', oracleRunPy: released.oracleRunPy, entrypoints: { candidate: 'run.py', acceptance: 'oracle.py' } }) });
  await rejectReference(() => {}, 'ANALYSIS_UNAVAILABLE', { prepareReferenceAnalysis: undefined });
  await rejectReference(() => {}, 'ANALYSIS_ADMISSION_INVALID', { prepareReferenceAnalysis: async () => ({
    admissionId: contentDigest('a'), preparedArtifactDigest: contentDigest('b'), deadline: new Date(stamp + 180001).toISOString(), timeoutSeconds: 180 }) });
  await rejectReference(() => {}, 'ANALYSIS_DEADLINE_EXPIRED', { prepareReferenceAnalysis: async () => ({
    admissionId: contentDigest('a'), preparedArtifactDigest: contentDigest('b'), deadline: new Date(stamp - 1).toISOString(), timeoutSeconds: 180 }) });
  const race = releasedFixture();
  let raceSubmits = 0;
  const racing = referenceService(race, { queue: { ...releasedQueuePort, findByRequestId: async () => null,
    get: async () => structuredClone(race.source), submit: async () => { raceSubmits++; } },
    prepareReferenceAnalysis: async ({ request }) => {
      race.mission.agent.status = 'running';
      return { admissionId: contentDigest('race'), preparedArtifactDigest: contentDigest('race-artifact'), deadline: request.deadline, timeoutSeconds: 180 };
    } });
  await assert.rejects(racing.requestAnalysis(race.input), { code: 'ANALYSIS_REFERENCE_OWNER_NOT_RELEASED' }); assert.equal(raceSubmits, 0);
  const observed = { ...task, status: 'completed', result: { analysisOnly: true, publishable: false, benchmark: [],
    analysisSource: payload.analysisSource, measurementAudit: { mode: referenceMode, status: 'unknown', attempted: true,
      profile: 'primary', unknownReason: 'Device correlation unavailable.', samples: Array(100).fill('must not escape') } } };
  const readOnly = referenceService(released, { queue: { ...releasedQueuePort, get: async () => observed } });
  const auditSummary = await readOnly.getAnalysis({ mode: referenceMode, binding: released.binding, taskId: task.taskId });
  assert.equal(auditSummary.result.measurementAudit.status, 'unknown');
  assert.equal(auditSummary.result.measurementAudit.usableForOptimization, false);
  assert.equal(JSON.stringify(auditSummary).includes('must not escape'), false);
  assert.deepEqual(auditSummary.result.benchmark, []);
  const timingSummary = { samples: 400, p50EventUs: 20, p95EventUs: 40, p50HostCallNs: 18000, p95HostCallNs: 27000 };
  observed.result.measurementAudit.summary = { baseline: timingSummary, candidate: { ...timingSummary },
    activity: { status: 'unknown', runtimeApiCount: 0, deviceActivityCount: 0, correlationCount: 0 } };
  observed.result.measurementAudit.timing = { event: { kind: 'maca-torch-event', unit: 'us' },
    hostCall: { kind: 'perf_counter_ns', unit: 'ns', scope: 'host run(inputs), not runtime enqueue/API' },
    subtractionOrOverheadCorrection: false };
  observed.result.measurementAudit.order = ['baseline', 'candidate', 'candidate', 'baseline'];
  const timed = await readOnly.getAnalysis({ mode: referenceMode, binding: released.binding, taskId: task.taskId });
  assert.deepEqual(timed.result.measurementAudit.summary, observed.result.measurementAudit.summary);
  assert.deepEqual(timed.result.measurementAudit.timing, observed.result.measurementAudit.timing);
  assert.equal(timed.result.measurementAudit.status, 'unknown', 'valid timing does not prove device activity or physical cause');
  assert.equal(JSON.stringify(timed).includes('must not escape'), false);
  observed.result.measurementAudit.summary.candidate.p50EventUs = Infinity;
  const invalidTiming = await readOnly.getAnalysis({ mode: referenceMode, binding: released.binding, taskId: task.taskId });
  assert.equal(invalidTiming.result.measurementAudit.status, 'unknown');
  assert.equal(invalidTiming.result.measurementAudit.summary, undefined);
  assert.match(invalidTiming.result.measurementAudit.unknownReason, /incomplete or invalid/);
  observed.result.measurementAudit.summary.candidate.p50EventUs = 20;
  observed.result.measurementAudit.timing.hostCall.scope = 'host submission';
  assert.equal((await readOnly.getAnalysis({ mode: referenceMode, binding: released.binding, taskId: task.taskId }))
    .result.measurementAudit.summary, undefined, 'host run duration must never be relabelled as host submission');
  assert.equal(JSON.stringify(released), releasedBefore, 'original reference, Mission, budget and failed readings remain unchanged');
  assert.equal(referenceBackendCalls, 0);
} finally { await rm(releasedRoot, { recursive: true, force: true }); }
console.log('[operator-test-service] released-reference admission, fixed identity/replay, terminal owner, original source preservation and bounded unknown feedback passed');


// Optional CPU replay of retained real queue records. It reads immutable source
// files, injects the historical host clock, and never starts hardware or models.
const replayFlag = process.argv.indexOf('--retained-analysis-root');
if (replayFlag !== -1) {
  const replayRoot = process.argv[replayFlag + 1];
  assert.ok(replayRoot, 'retained replay requires an explicit evidence directory');
  const archivedQueue = JSON.parse(await readFile(path.join(replayRoot, 'owned-queue.json'), 'utf8'));
  const archivedState = JSON.parse(await readFile(path.join(replayRoot, 'owned-state.json'), 'utf8'));
  const beforeQueue = JSON.stringify(archivedQueue), beforeState = JSON.stringify(archivedState);
  let replays = 0;
  for (const archivedMission of archivedState.missions) {
    const archivedSource = archivedQueue.find(task => task.payload?.missionId === archivedMission.id
      && task.payload.purpose === 'candidate' && task.status === 'completed' && task.result?.correctness?.passed === true);
    if (!archivedSource) continue;
    const requester = Object.fromEntries(['runId', 'missionId', 'projectId', 'roundId', 'semanticDigest', 'contextDigest', 'deadlineAt']
      .map(key => [key, archivedMission.agent.operatorTools[key]]));
    const replayNow = Date.parse(requester.deadlineAt) - 1000;
    assert.ok(Date.parse(archivedSource.completedAt) < replayNow, 'source measurement predates the injected requester clock');
    // Test both real producer payload and explicitly identified package-ref-only
    // variation. Original retained bytes and fields are never rewritten.
    for (const packageRefOnly of [false, true]) {
      const frozenSource = structuredClone(archivedSource), tasks = [];
      if (packageRefOnly) { delete frozenSource.payload.runPy; delete frozenSource.payload.oracleRunPy; }
      let packageReads = 0;
      const replayQueue = { path: 'retained-cpu-copy', list: async () => tasks,
        get: async id => id === frozenSource.taskId ? structuredClone(frozenSource) : structuredClone(tasks.find(task => task.taskId === id)),
        cancel: async () => { throw new Error('Replay may not cancel.'); },
        findByRequestId: async (requestId, missionId) => tasks.find(task => task.payload.requestId === requestId && task.payload.missionId === missionId) || null,
        submit: async payload => { const task = { taskId: 'cpu-replay-' + tasks.length, status: 'waiting', payload: structuredClone(payload), resourceRelease: { confirmed: true }, result: null };
          tasks.push(task); return task; } };
      const replay = createOperatorTestService({ queue: replayQueue, readState: async () => structuredClone(archivedState),
        missionView: (snapshot, id) => ({ ...snapshot, ...snapshot.missions.find(mission => mission.id === id), activeMissionId: id }),
        backend: { kind: 'local-metax-c500', enabled: true }, now: () => replayNow,
        validateAnalysisSource: async ({ sourceTask }) => { packageReads++;
          assert.equal(sourceTask.payload.packageDigest, archivedSource.payload.packageDigest);
          return { verified: true, runPy: archivedSource.payload.runPy, oracleRunPy: archivedSource.payload.oracleRunPy }; } });
      // The retained snapshots are final: one Mission completed, the other
      // stopped/cancelled. Their valid old contexts must not authorize new GPU work.
      assert.ok(archivedMission.missionPaused === true || ['completed', 'stopped'].includes(archivedMission.iterationStats?.loopStatus));
      await assert.rejects(replay.requestAnalysis({ binding: requester, sourceTaskId: frozenSource.taskId, tools: ['tracer'], reason: 'CPU replay of a retained terminal requester.' }), { code: 'ANALYSIS_MISSION_INACTIVE' });
      assert.equal(packageReads, 0);
      assert.equal(tasks.length, 0);
      replays++;
    }
  }
  assert.ok(replays >= 2, 'retained replay must exercise actual candidate records');
  assert.equal(JSON.stringify(archivedQueue), beforeQueue);
  assert.equal(JSON.stringify(archivedState), beforeState);
  console.log('[operator-test-service] CPU retained replay passed: ' + replays + ' terminal requester rejections; original and package-ref-only variations; zero queue writes/hardware/model execution; historical clocks unchanged');
}
