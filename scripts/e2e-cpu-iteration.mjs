import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {cpuReferenceEnvironment,awaitCPUReferenceRelease,freezeFixtureSemantics,normalizeMissionTestMatrix,trackOwnedFixtureChild,stopOwnedFixtureChild,assertOwnedTemporaryRoot} from '../tests/owned-fixture-lifecycle.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const runRoot = await mkdtemp(path.join(os.tmpdir(), 'operator-studio-cpu-e2e-'));
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const reservePort = () => new Promise((resolve, reject) => {
  const server = createServer();
  server.once('error', reject);
  server.listen(0, '127.0.0.1', () => {
    const address = server.address();
    server.close(() => resolve(address.port));
  });
});

const port = await reservePort();
const baseUrl = `http://127.0.0.1:${port}`;
const runtimeLog = [];
let childExit = null;
const startRuntime = () => {
const child = spawn(process.execPath, ['client-runtime/local-server.mjs'], {
  cwd: rootDir,
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: cpuReferenceEnvironment({
    ...process.env,
    API_PORT: String(port),
    SERVE_WEB: 'false',
    OPERATOR_RUNTIME_MODE: 'reference-fixture',
    OPERATOR_AUTO_TICK: '0',
    OPERATOR_TEST_BACKEND: 'local-c500',
    OPERATOR_LOCAL_CPU: '1',
    OPERATOR_LOCAL_C500_MOCK: '0',
    OPERATOR_LOCAL_C500_SIMULATION: '0',
    // The fixed built-in CPU entry owns the verifiable execution identity.
    OPERATOR_LOCAL_C500_COMMAND: '',
    OPERATOR_DATA_DIR: path.join(runRoot, 'data'),
    OPERATOR_RUNTIME_DIR: path.join(runRoot, 'runtime'),
    OPERATOR_LOCAL_C500_DIR: path.join(runRoot, 'cpu-tasks'),
  }),
});
trackOwnedFixtureChild(child);
child.stdout.on('data', (chunk) => runtimeLog.push(String(chunk)));
child.stderr.on('data', (chunk) => runtimeLog.push(String(chunk)));
child.on('error', (error) => runtimeLog.push(`spawn error: ${error.stack || error.message}\n`));
child.on('exit', (code, signal) => { childExit = { code, signal }; });
return child;
};
let child = startRuntime();

const request = async (pathname, options = {}) => {
  const response = await fetch(`${baseUrl}${pathname}`, {
    ...options,
    headers: { 'content-type': 'application/json', ...(options.headers || {}) },
    body: options.body == null || typeof options.body === 'string' ? options.body : JSON.stringify(options.body),
  });
  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    const error = new Error(`${payload.code || response.status}: ${payload.error || response.statusText}`);
    error.payload = payload;
    throw error;
  }
  // Process metadata changes on restart; domain records must remain exact.
  const { __bridge, ...domainPayload } = payload;
  return domainPayload;
};

const pollState = async (predicate, label, timeoutMs = 30_000) => {
  const deadline = Date.now() + timeoutMs;
  let state;
  while (Date.now() < deadline) {
    state = (await request('/api/runtime/advance', { method: 'POST' })).state;
    if (predicate(state)) return state;
    await sleep(100);
  }
  throw new Error(`${label} timed out: ${JSON.stringify({ stage: state?.stage, agent: state?.agent?.status, baseline: state?.baseline?.status, benchmark: state?.benchmark?.status, failure: state?.workflowFailure,
    baselineError:state?.baseline?.error,benchmarkError:state?.benchmark?.result?.error,
    serviceError:state?.benchmark?.lastServiceError,taskId:state?.benchmark?.testTaskId })}`);
};

const baselineRunPy = [
  'def get_inputs():',
  '    return {"values": list(range(64))}',
  '',
  'def get_test_cases():',
  '    return [{"name": "small-vector", "category": "minimal", "inputs": {"values": [1, 2, 3, 4]}}]',
  '',
  'def get_benchmark_inputs():',
  '    return [{"name": "primary", "inputs": get_inputs()}]',
  '',
  'def reference(inputs):',
  '    return [value * 2 for value in inputs["values"]]',
  '',
  'def run(inputs):',
  '    output = []',
  '    for value in inputs["values"]:',
  '        output.append(value * 2)',
  '    return output',
  '',
].join('\n');
const matrix = normalizeMissionTestMatrix({
  environments: ['CPU'], stages: ['Correctness', 'Full Benchmark'], correctnessCases: 1, warmup: 2, repeats: 20,
  testSpec: {
    schemaVersion: 'operator-studio.test-spec/v1',
    correctness: { requestedCases: 1, requiredCategories: ['minimal'], atol: 0, rtol: 0, requireNamedCases: true,
      tensors: { inputs: [{ name: 'values', dtype: 'int64', shape: ['N'] }] } },
    benchmark: { requiredProfiles: ['primary'], primaryProfile: 'primary', warmup: 2, repeats: 20,
      shapes: [{ name: 'primary', dims: { N: 64 }, inputShapes: { values: [64] } }] },
  },
});
const missionGoal = '优化 vector_add kernel 在 CPU 上 batch=1、length=64 的 latency p50，目标低于 1000 us；在隔离 Mission 工作区生成候选 Patch，并通过 1/1 Correctness 和 Full Benchmark Accept Gate。';

try {
  for (let attempt = 0; attempt < 100; attempt += 1) {
    try { await request('/api/health'); break; } catch { await sleep(100); }
    if (attempt === 99) throw new Error(`runtime did not start: ${JSON.stringify(childExit)}\n${runtimeLog.join('')}`);
  }
  const health = await request('/api/health');
  assert.equal(health.runtime.mode, 'reference-fixture');
  assert.equal(health.testBackend.device, 'CPU');
  assert.equal(health.testBackend.executionMode, 'cpu-e2e');
  assert.equal(health.testBackend.liveHardware, false);

  await request('/api/reset', { method: 'POST' });
  const missionResponse = await request('/api/missions', {
    method: 'POST',
    body: {
      title: 'CPU lightweight vector scale',
      goal: missionGoal,
      repository: 'mla-kernels',
      hardware: ['CPU'],
      metric: 'latency p50',
      testMatrix: matrix,
    },
  });
  const missionId = missionResponse.state.activeMissionId;

  await request('/api/actions/start-benchmark', {
    method: 'POST',
    body: {
      purpose: 'baseline',
      baselineKind: 'naive_v0',
      baselineSource: {
        authority: 'generated',
        kind: 'naive_v0',
        type: 'naive_v0',
        repository: 'mission-workspace',
        commit: 'cpu-e2e-v0',
        path: 'run.py',
        operator: 'vector_scale',
        expandedSingleFile: true,
        basedOn: 'v0',
      },
      operator: 'vector_scale',
      runPy: baselineRunPy,
      matrix,
      timeoutSeconds: 10,
    },
  });
  const baselineState = await pollState(
    (state) => state.activeMissionId === missionId && state.baseline?.status === 'complete' && state.benchmark?.status === 'idle',
    'CPU baseline',
  );
  assert.equal(baselineState.baseline.evidence.liveHardware, false);
  assert.equal(baselineState.baseline.evidence.environment, 'CPU');
  assert.equal(baselineState.baseline.oracleRunPy, baselineRunPy);
  const baselineTask = (await request(`/api/operator-tests/${encodeURIComponent(baselineState.baseline.evidence.testTaskId)}`)).task;
  assert.equal(baselineTask.payload.oracleRunPy, baselineRunPy, 'baseline must receive an explicit independent oracle');
  assert.equal(baselineTask.result.correctness.total, matrix.correctnessCases);
  assert.deepEqual(baselineTask.result.correctness.caseNames, ['small-vector']);
  assert.deepEqual(baselineTask.result.correctness.categories, matrix.testSpec.correctness.requiredCategories);
  assert.deepEqual(baselineTask.result.benchmark.map((row) => row.profile), matrix.testSpec.benchmark.requiredProfiles);

  await request(`/api/missions/${encodeURIComponent(missionId)}/runs`, { method: 'POST', body: { goal: missionGoal } });
  const candidateState = await pollState(
    (state) => state.activeMissionId === missionId && state.agent?.status === 'awaiting_action' && state.agent?.currentAction?.type === 'candidate.plan',
    'fixture candidate',
  );
  await awaitCPUReferenceRelease(request,candidateState);
  assert.match(candidateState.agent.toolCalls.find((call) => call.name === 'Experience Search')?.summary || '', /CPU|C550/);

  const applied = await request('/api/actions/apply-patch', { method: 'POST', body: { candidate: 'candidate-02' } });
  const candidate = applied.state.candidateEvaluations.find((item) => item.id === 'candidate-02');
  assert.match(candidate.patchDigest, /^sha256:[a-f0-9]{64}$/);

  await freezeFixtureSemantics(request,missionId);
  await request('/api/actions/start-benchmark', { method: 'POST', body: { matrix, timeoutSeconds: 10 } });
  const completed = await pollState(
    (state) => state.activeMissionId === missionId && state.stage === 'published' && state.knowledgeMaintenance?.status === 'completed',
    'CPU candidate and adoption',
  );
  assert.equal(completed.benchmark.result.environment.source, 'cpu-e2e');
  assert.equal(completed.benchmark.result.environment.liveHardware, false);
  assert.equal(completed.benchmark.result.environment.candidateDigest, candidate.patchDigest);
  assert.equal(completed.benchmark.result.benchmark[0].correctness.passed, true);
  const queueTask = (await request(`/api/operator-tests/${encodeURIComponent(completed.benchmark.testTaskId)}`)).task;
  assert.equal(queueTask.payload.candidate.digest, candidate.patchDigest);
  assert.equal(queueTask.payload.oracleRunPy, baselineRunPy, 'candidate must use the persisted baseline oracle');
  assert.equal(queueTask.result.correctness.total, matrix.correctnessCases);
  assert.equal(queueTask.result.correctness.executedCases, matrix.correctnessCases);
  assert.deepEqual(queueTask.result.correctness.caseNames, ['small-vector']);
  assert.deepEqual(queueTask.result.correctness.categories, matrix.testSpec.correctness.requiredCategories);
  assert.deepEqual(queueTask.result.benchmark.map((row) => row.profile), matrix.testSpec.benchmark.requiredProfiles);
  const executedRunPy = await readFile(path.join(health.testBackend.taskRoot, queueTask.remoteTaskId, 'run.py'), 'utf8');
  const executedOraclePy = await readFile(path.join(health.testBackend.taskRoot, queueTask.remoteTaskId, 'oracle.py'), 'utf8');
  const workspaceRunPy = await readFile(path.resolve(rootDir, applied.workspace.workspace, 'run.py'), 'utf8');
  assert.equal(executedRunPy, workspaceRunPy);
  assert.equal(executedOraclePy, baselineRunPy);
  assert.equal(completed.decisionReview.resolution.source, 'policy');
  assert.equal(completed.currentBest.verified, false);
  // Unified decision contract: the canonical CPU decision must survive unchanged
  // across benchmark, candidate Gate, decision review and currentBest. Every copy
  // is explicit CPU/non-live/non-publishable; no copy may drift in meaning.
  const adoptedCandidate = completed.candidateEvaluations.find((item) => item.id === candidate.id);
  const benchmarkDecision = completed.benchmark.evidenceDecision;
  const decisionCopies = [
    ['benchmark.evidenceDecision', benchmarkDecision],
    ['candidate.acceptGate.decision', adoptedCandidate?.acceptGate?.decision],
    ['decisionReview.gate.decision', completed.decisionReview.gate?.decision],
    ['currentBest.evidenceDecision', completed.currentBest.evidenceDecision],
  ];
  for (const [label, decision] of decisionCopies) {
    assert.ok(decision, `${label} must retain the unified evidence decision`);
    assert.equal(decision.schemaVersion, 'operator-studio.evidence-decision/v1', `${label} schemaVersion`);
    assert.equal(decision.execution.kind, 'cpu', `${label} execution kind`);
    assert.equal(decision.execution.liveHardware, false, `${label} liveHardware`);
    assert.equal(decision.execution.source, 'cpu-e2e', `${label} execution source`);
    assert.equal(decision.correctness.passed, true, `${label} correctness`);
    assert.equal(decision.benchmark.valid, true, `${label} benchmark valid`);
    assert.equal(decision.adoption.status, 'allowed', `${label} adoption status`);
    assert.equal(decision.publication.status, 'blocked', `${label} publication status`);
    assert.ok(decision.publication.reasons.includes('publication.execution_not_live'), `${label} publication reason`);
    assert.deepEqual(decision, benchmarkDecision, `${label} must equal the canonical decision`);
  }
  assert.equal(benchmarkDecision.binding.candidateId, candidate.id);
  assert.equal(benchmarkDecision.binding.candidateDigest, candidate.patchDigest);
  assert.equal(benchmarkDecision.binding.taskId, queueTask.remoteTaskId);
  assert.equal(benchmarkDecision.binding.runId, queueTask.payload.requestId);

  // Historical fixture drafts carry no own complete evidenceBinding (only a
  // display sourceCandidate label), so the current CPU decision must not be
  // backfilled into them. Each stays unknown / review_required and must never
  // be stamped with a fabricated CPU or real provenance.
  const expectedDraftIds = [
    'exp.async-plan-cache',
    'exp.c550-plan-cache-boundary',
    'exp.cross-platform-adoption-gate',
  ];
  const maintainedDrafts = completed.knowledgeDrafts;
  assert.equal(maintainedDrafts.length, expectedDraftIds.length);
  assert.deepEqual(maintainedDrafts.map((draft) => draft.id), expectedDraftIds);
  for (const draft of maintainedDrafts) {
    assert.ok(!draft.evidenceBinding, `draft ${draft.id} must not gain a fabricated binding`);
    assert.equal(draft.evidenceDecision, null, `draft ${draft.id} must not inherit the current CPU decision`);
    assert.equal(draft.status, 'unknown', `draft ${draft.id} draft status`);
    assert.equal(draft.publication, 'blocked', `draft ${draft.id} publication`);
    assert.equal(draft.publishable, false, `draft ${draft.id} publishable`);
  }
  assert.deepEqual(completed.knowledgeMaintenance.summary, {
    extracted: 3, matched: 2, created: 1, autoPublished: 0, reviewRequired: 3,
  });
  assert.deepEqual(
    completed.knowledgeMaintenance.changes.map((change) => [change.draftId, change.outcome]),
    [
      ['exp.async-plan-cache', 'review_required'],
      ['exp.c550-plan-cache-boundary', 'review_required'],
      ['exp.cross-platform-adoption-gate', 'review_required'],
    ],
  );
  assert.deepEqual(
    completed.publishedAssets.map((asset) => [asset.id, asset.status, asset.publication, asset.evidenceLevel]),
    [
      ['exp.async-plan-cache', 'unknown', 'blocked', '未知证据'],
      ['exp.c550-plan-cache-boundary', 'unknown', 'blocked', '未知证据'],
      ['exp.cross-platform-adoption-gate', 'unknown', 'blocked', '未知证据'],
    ],
  );
  assert.equal(completed.publishedAssets.every((asset) => asset.publishable === false), true);
  assert.ok(completed.publishedAssets.every((asset) => asset.evidenceDecision === null));
  assert.ok(completed.runtimeEvents.some((event) => event.type === 'operator_test.completed'));
  assert.ok(completed.runtimeEvents.some((event) => event.type === 'decision.auto_adopted'));

  // A fixture Agent does not prove model use. The execution below is real CPU:
  // inspect the Product's persisted observation through its ordinary HTTP API.
  const projectId = completed.missions.find(item => item.id === missionId).projectId;
  const experiencePath = `/api/projects/${encodeURIComponent(projectId)}/experiences`;
  const feedback = await request(experiencePath);
  const observations = feedback.experiences.filter(item => item.kind === 'observation'
    && item.evidence?.missionId === missionId && item.evidence?.candidateId === candidate.id);
  assert.equal(observations.length, 1, JSON.stringify(completed.iterationStats?.experienceCollection));
  assert.deepEqual(observations[0].verification, { status: 'observed', evidenceClass: 'cpu-development', publishable: false });
  assert.equal(observations[0].evidence.patchDigest, candidate.patchDigest.replace(/^sha256:/u, ''));
  assert.equal(observations[0].evidence.executionMode, 'cpu');
  assert.equal(observations[0].evidence.liveHardware, false);
  // Ordinary callers cannot promote advice to an execution observation.
  await assert.rejects(request(experiencePath, { method: 'POST', body: {
    title: 'forged observation', content: 'must be rejected', author: 'HTTP caller',
    evidence: observations[0].evidence, verification: observations[0].verification,
  } }), /EXPERIENCE_INVALID/u);
  assert.deepEqual(await request(experiencePath), feedback);
  const taskBeforeRestart = await request(`/api/operator-tests/${encodeURIComponent(queueTask.taskId)}`);
  await stopOwnedFixtureChild(child);
  childExit = null;
  child = startRuntime();
  for (let attempt = 0; ; attempt += 1) {
    try { await request('/api/health'); break; } catch (error) {
      if (attempt >= 99 || childExit) throw error;
      await sleep(100);
    }
  }
  assert.deepEqual(await request(experiencePath), feedback, 'restart must retain exact feedback versions');
  const recovered = (await request('/api/state')).state;
  assert.equal(recovered.activeMissionId, missionId);
  assert.equal(recovered.benchmark.result.experienceEvidence.patchDigest, observations[0].evidence.patchDigest);
  await request('/api/runtime/advance', { method: 'POST' });
  assert.deepEqual(await request(experiencePath), feedback, 'recovery advancement must not duplicate feedback');
  assert.deepEqual(await request(`/api/operator-tests/${encodeURIComponent(queueTask.taskId)}`), taskBeforeRestart,
    'restart must preserve the original terminal queue result');

  console.log(JSON.stringify({
    status: 'passed',
    executionMode: 'cpu-e2e',
    missionId,
    candidateId: candidate.id,
    candidateDigest: candidate.patchDigest,
    testedArtifactMatchesWorkspace: true,
    baselineUs: baselineState.baseline.evidence.value,
    candidateUs: completed.benchmark.result.benchmark[0].value,
    correctness: completed.benchmark.result.benchmark[0].correctness,
    gate: completed.decisionReview.gate?.result || completed.decisionReview.resolution.outcome,
    execution: {
      kind: benchmarkDecision.execution.kind,
      liveHardware: benchmarkDecision.execution.liveHardware,
      source: benchmarkDecision.execution.source,
    },
    publication: benchmarkDecision.publication,
    adoption: benchmarkDecision.adoption,
    knowledge: completed.knowledgeMaintenance.summary,
    knowledgeOutcomes: completed.knowledgeMaintenance.changes.map((change) => `${change.draftId}:${change.outcome}`),
    developmentObservation: { id: observations[0].id, version: observations[0].version,
      verification: observations[0].verification, restartPreserved: true, duplicateWrites: 0 },
    liveHardware: false,
  }, null, 2));
} catch (error) {
  // Preserve the actual failure before cleanup or the next iteration can erase
  // its Gate/queue evidence. This observation must not advance the Runtime.
  const failureRoot = path.join(rootDir, 'output', 'e2e-cpu-iteration-failures');
  try {
    const observed = await Promise.allSettled([
      request('/api/state'), request('/api/operator-tests'),
    ]);
    await mkdir(failureRoot, { recursive: true });
    const failurePath = path.join(failureRoot, `${Date.now()}-${process.pid}.json`);
    await writeFile(failurePath, JSON.stringify({
      recordedAt: new Date().toISOString(), error: error.stack || error.message,
      fixtureRoot: runRoot, childExit, runtimeLog,
      observations: observed.map((result, index) => ({
        endpoint: ['/api/state', '/api/operator-tests'][index],
        ...(result.status === 'fulfilled' ? { payload: result.value }
          : { error: String(result.reason?.message || result.reason) }),
      })),
    }, null, 2));
    console.error(`CPU failure evidence: ${failurePath}`);
  } catch (captureError) {
    console.error(`CPU failure evidence unavailable: ${captureError.message}`);
  }
  throw error;
} finally {
  await request('/api/actions/stop-mission',{method:'POST'}).catch(()=>{});
  await stopOwnedFixtureChild(child);
  assertOwnedTemporaryRoot(runRoot);
  await rm(runRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
