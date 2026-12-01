import assert from 'node:assert/strict';
import { spawn, execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, rm, writeFile, open, lstat, realpath } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { pendingMissionResources, resourceReleaseBarrier } from '../client-runtime/cancellation-contract.mjs';
import { createServer } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';

if (process.env.E2E_BOUNDED_KNOWLEDGE_ACCEPTANCE === '1') {
  await boundedKnowledgeAcceptance();
} else {
const execFileAsync = promisify(execFile);
const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
// Claude Code 的路径权限守卫会拒绝写含 `~` 的工作区（Windows 8.3 短名，例如中文用户名下的 %TEMP%）。这类环境里 mkdtemp(os.tmpdir())会让真实 Agent 永远改不动工作区、只能靠结果内 patch 兜底，而验收照样报绿 —— 那等于静默地测了另一条路径。
// 用 E2E_RUN_ROOT 把运行根目录指到不含 `~` 的路径；生产工作区在项目目录下，不受影响。
const runRootBase = process.env.E2E_RUN_ROOT || os.tmpdir();
await mkdir(runRootBase, { recursive: true });
const runRoot = await mkdtemp(path.join(runRootBase, 'operator-studio-cpu-agent-e2e-'));
const cpuRunner = path.join(rootDir, 'tools', 'local-cpu-runner.py');
const runtimeMode = process.env.E2E_AGENT_RUNTIME || 'claude-code';
const timeoutMs = Number(process.env.E2E_AGENT_TIMEOUT_MS || 10 * 60 * 1000);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const candidateIdentity = (task) => ({
  candidateId: task?.payload?.candidate?.id || task?.payload?.candidateId || null,
  candidateDigest: task?.payload?.candidate?.digest || task?.payload?.candidateDigest || task?.result?.environment?.candidateDigest || null,
});
const candidateSourceRun = (state, task) => {
  const { candidateId, candidateDigest } = candidateIdentity(task);
  const candidate = (state?.candidateEvaluations || []).find((item) => (
    (candidateDigest && (item.patchDigest === candidateDigest || item.digest === candidateDigest))
    || (candidateId && item.id === candidateId)
  ));
  return {
    candidate,
    candidateId,
    candidateDigest,
    // The durable Queue payload is authoritative after a reset/archive race;
    // fall back to the live candidate projection only for legacy tasks.
    sourceRunId: task?.payload?.candidate?.sourceRunId
      || task?.payload?.candidateSourceRunId
      || candidate?.sourceRunId
      || null,
  };
};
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
const writes = [];
let childExit = null;
const child = spawn(process.execPath, ['client-runtime/local-server.mjs'], {
  cwd: rootDir,
  windowsHide: true,
  stdio: ['ignore', 'pipe', 'pipe'],
  env: {
    ...process.env,
    API_PORT: String(port),
    SERVE_WEB: 'false',
    OPERATOR_RUNTIME_MODE: runtimeMode,
    // Production keeps auto-tick enabled. Deterministic troubleshooting can
    // set OPERATOR_AUTO_TICK=0 and drive POST /api/runtime/advance explicitly.
    OPERATOR_AUTO_TICK: process.env.OPERATOR_AUTO_TICK || '1',
    OPERATOR_AUTO_TICK_INTERVAL_MS: '250',
    OPERATOR_MAIN_AGENT_BUDGET_MS: process.env.OPERATOR_MAIN_AGENT_BUDGET_MS || '180000',
    OPERATOR_TEST_BACKEND: 'local-c500',
    OPERATOR_LOCAL_CPU: '1',
    OPERATOR_LOCAL_C500_MOCK: '0',
    OPERATOR_LOCAL_C500_SIMULATION: '0',
    OPERATOR_LOCAL_C500_COMMAND: `python "${cpuRunner}"`,
    OPERATOR_LOCAL_C500_TIMEOUT_SECONDS: '20',
    OPERATOR_DATA_DIR: path.join(runRoot, 'data'),
    OPERATOR_RUNTIME_DIR: path.join(runRoot, 'runtime'),
    OPERATOR_LOCAL_C500_DIR: path.join(runRoot, 'cpu-tasks'),
  },
});
child.stdout.on('data', (chunk) => runtimeLog.push(String(chunk)));
child.stderr.on('data', (chunk) => runtimeLog.push(String(chunk)));
child.on('error', (error) => runtimeLog.push(`spawn error: ${error.stack || error.message}\n`));
child.on('exit', (code, signal) => { childExit = { code, signal }; });

const request = async (pathname, options = {}) => {
  const method = String(options.method || 'GET').toUpperCase();
  if (!['GET', 'HEAD'].includes(method)) writes.push({ method, pathname, at: new Date().toISOString() });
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
  return payload;
};

const baselineRunPy = [
  'def get_inputs():',
  '    return {"values": [((i % 37) - 18) / 7.0 for i in range(1024)], "residual": [((i % 23) - 11) / 5.0 for i in range(1024)], "alpha": 1.25, "beta": 0.75, "bias": -0.125}',
  '',
  'def get_test_cases():',
  '    return [',
  '        {"name": "mixed", "category": "representative", "inputs": get_inputs()},',
  '        {"name": "relu-boundary", "category": "boundary", "inputs": {"values": [-1.0, 0.0, 1.0], "residual": [1.0, 0.0, -1.0], "alpha": 1.0, "beta": 1.0, "bias": 0.0}},',
  '        {"name": "positive", "category": "minimal", "inputs": {"values": [1.0, 2.0], "residual": [0.5, 0.25], "alpha": 2.0, "beta": 0.5, "bias": 0.1}},',
  '        {"name": "all-clamped", "category": "edge", "inputs": {"values": [-3.0, -2.0], "residual": [-1.0, -4.0], "alpha": 1.0, "beta": 1.0, "bias": -1.0}},',
  '    ]',
  '',
  'def get_benchmark_inputs():',
  '    primary = get_inputs()',
  '    compact = {key: (value[:256] if isinstance(value, list) else value) for key, value in primary.items()}',
  '    return [{"name": "primary", "inputs": primary}, {"name": "compact", "inputs": compact}]',
  '',
  'def reference(inputs):',
  '    alpha, beta, bias = inputs["alpha"], inputs["beta"], inputs["bias"]',
  '    return [max(0.0, alpha * value + beta * residual + bias) for value, residual in zip(inputs["values"], inputs["residual"])]',
  '',
  'def run(inputs):',
  '    alpha, beta, bias = inputs["alpha"], inputs["beta"], inputs["bias"]',
  '    return [max(0.0, alpha * value + beta * residual + bias) for value, residual in zip(inputs["values"], inputs["residual"])]',
  '',
].join('\n');

const matrix = {
  environments: ['CPU'], stages: ['Correctness', 'Full Benchmark'], correctnessCases: 4, warmup: 2, repeats: 15,
  testSpec: {
    schemaVersion: 'operator-studio.test-spec/v1',
    correctness: {
      requestedCases: 4, requiredCategories: ['representative', 'boundary', 'minimal', 'edge'],
      atol: 1e-9, rtol: 1e-9, requireNamedCases: true,
    },
    benchmark: { requiredProfiles: ['primary', 'compact'], primaryProfile: 'primary', warmup: 2, repeats: 15 },
  },
};
const goal = [
  '优化 run.py 中的 fused_affine_relu 算子，在 CPU、length=1024 下评估 latency p50。',
  '保持 get_inputs、get_test_cases、get_benchmark_inputs、reference 的输入输出语义不变，只优化 run(inputs)。',
  '相对 baseline 至少提升 99.9999%；必须通过 4/4 Correctness 和 Full Benchmark Accept Gate。',
  '这是短时端到端验证：立即检查 run.py 并提交一个有界、真实、单文件 Diff，不要自行运行 benchmark，也不要只返回分析。',
].join('');

let missionId = null;
let summary = null;
try {
  let health = null;
  for (let attempt = 0; attempt < 120 && !health; attempt += 1) {
    try { health = await request('/api/health'); } catch { await sleep(100); }
  }
  assert.ok(health, `runtime did not start: ${JSON.stringify(childExit)}\n${runtimeLog.join('')}`);
  assert.equal(health.runtime.mode, runtimeMode);
  assert.equal(health.runtime.connected, true, health.runtime.hint || `${runtimeMode} is unavailable`);
  assert.equal(health.testBackend.device, 'CPU');
  assert.equal(health.testBackend.executionMode, 'cpu-e2e');

  const createdProject = await request('/api/projects', { method: 'POST', body: { name: 'cpu-agent-fused-affine-relu', root: path.join(runRoot, 'project'), initializeGit: true } });
  const project = createdProject.project;
  await writeFile(path.join(project.repository, 'run.py'), baselineRunPy, 'utf8');
  await execFileAsync('git', ['add', 'run.py'], { cwd: project.repository });
  await execFileAsync('git', ['-c', 'user.name=Operator Studio E2E', '-c', 'user.email=e2e@operator.studio', 'commit', '-m', 'Add CPU fused affine ReLU baseline'], { cwd: project.repository });

  const missionResponse = await request('/api/missions', {
    method: 'POST',
    body: {
      title: 'CPU fused affine ReLU adaptive iteration', goal, projectId: project.id,
      hardware: ['CPU'], metric: 'latency p50', implementation: 'pytorch-python',
      objective: { mode: 'threshold', metric: 'latency p50', direction: 'minimize', targetRelativeImprovement: 0.999999 },
      testMatrix: matrix, missionBudgetMs: timeoutMs,
    },
  });
  missionId = missionResponse.state.activeMissionId;
  await request('/api/actions/start-benchmark', {
    method: 'POST',
    body: {
      purpose: 'baseline', baselineKind: 'naive_v0', operator: 'fused_affine_relu', runPy: baselineRunPy, matrix, timeoutSeconds: 20,
      baselineSource: { authority: 'generated', kind: 'naive_v0', type: 'naive_v0', repository: 'mission-workspace', commit: 'cpu-fused-affine-relu-v0', path: 'run.py', operator: 'fused_affine_relu', expandedSingleFile: true, basedOn: 'v0' },
    },
  });

  const baselineDeadline = Date.now() + 30_000;
  let state;
  while (Date.now() < baselineDeadline) {
    state = (await request('/api/state')).state;
    if (state.baseline?.status === 'complete' && state.benchmark?.status === 'idle') break;
    await sleep(100);
  }
  assert.equal(state?.baseline?.status, 'complete', `CPU baseline did not complete: ${JSON.stringify(state?.workflowFailure)}`);
  assert.equal(state.baseline.evidence.environment, 'CPU');
  assert.equal(state.baseline.oracleRunPy, baselineRunPy);
  const baselineTask = (await request(`/api/operator-tests/${encodeURIComponent(state.baseline.evidence.testTaskId)}`)).task;
  assert.equal(baselineTask.payload.oracleRunPy, baselineRunPy, 'baseline must receive an explicit independent oracle');
  assert.equal(baselineTask.result.correctness.total, matrix.correctnessCases);
  assert.deepEqual(baselineTask.result.correctness.caseNames, ['mixed', 'relu-boundary', 'positive', 'all-clamped']);
  assert.deepEqual(baselineTask.result.correctness.categories, [...matrix.testSpec.correctness.requiredCategories].sort());
  assert.deepEqual(baselineTask.result.benchmark.map((row) => row.profile), matrix.testSpec.benchmark.requiredProfiles);

  // Auto-tick may commit the first run immediately after the baseline reaches
  // idle. Treat that expected race as an observation/recovery path instead of
  // failing the end-to-end harness on a harmless 409.
  let started;
  try {
    started = await request(`/api/missions/${encodeURIComponent(missionId)}/runs`, { method: 'POST', body: { goal } });
  } catch (error) {
    if (error.payload?.code !== 'AGENT_RUN_ALREADY_ACTIVE') throw error;
    // The auto-tick owns the competing journal transaction. Do not issue a
    // read while its effect is still preparing: inspection would correctly
    // treat that in-flight command as unknown. Give it a bounded commit window
    // before observing the already-owned run.
    await sleep(2_000);
    const recovered = (await request('/api/state')).state;
    assert.equal(recovered.agent?.missionId, missionId, '409 active run belongs to another Mission');
    assert.equal(recovered.agent?.status, 'running', '409 active run is not running');
    started = { state: recovered };
  }
  const firstRunId = started.state.agent?.runId;
  assert.ok(firstRunId, 'first real Agent run did not start');
  const writesAtRunStart = writes.length;
  const deadline = Date.now() + timeoutMs;
  let tasks = [];
  let firstCandidateTask = null;
  let firstRound = null;
  let firstCandidateSource = null;
  let candidateSourceSnapshot = null;
  let lastProgress = '';
  while (Date.now() < deadline) {
    state = (await request('/api/state')).state;
    tasks = (await request('/api/operator-tests')).tasks || [];
    firstCandidateTask = tasks.find((task) => task.payload?.missionId === missionId
      && task.payload?.purpose === 'candidate'
      && ['completed', 'failed'].includes(task.status));
    const observedCandidateSource = firstCandidateTask?.status === 'completed' ? candidateSourceRun(state, firstCandidateTask) : null;
    // Capture the producing run at the first observation. A subsequent
    // recovery tick may reset candidateEvaluations while archiving the round;
    // attribution must survive that projection race.
    if (observedCandidateSource?.sourceRunId) candidateSourceSnapshot = observedCandidateSource;
    firstCandidateSource = candidateSourceSnapshot || observedCandidateSource;
    // A provider recovery may produce the candidate from a later run than the
    // initial attempt (for example, after a transient capacity failure). The
    // candidate's persisted sourceRunId is authoritative; never attribute the
    // evidence to firstRunId merely because it was the run started by this
    // harness. This is the regression guard for the 3zyDlz false-negative.
    const producingRunId = firstCandidateSource?.sourceRunId || null;
    firstRound = producingRunId
      ? (state.runHistory || []).find((round) => round.runId === producingRunId)
        || (state.iterationStats?.lastCountedRunId === producingRunId ? { runId: producingRunId, benchmark: state.benchmark, decisionReview: state.decisionReview } : null)
      : null;
    const progress = `${state.stage}|${state.agent?.status}|${state.agent?.runId || '-'}|${state.benchmark?.status}|${tasks.length}|${state.iterationStats?.round || 0}`;
    if (progress !== lastProgress) { console.log(`[cpu-agent-e2e] ${progress}`); lastProgress = progress; }
    if (firstCandidateTask?.status === 'failed') throw new Error(`first candidate CPU test failed: ${JSON.stringify(firstCandidateTask.error || firstCandidateTask.logs?.at(-1))}`);
    if (firstCandidateTask?.status === 'completed' && firstCandidateSource?.sourceRunId && firstRound && state.agent?.runId && state.agent.runId !== firstCandidateSource.sourceRunId) break;
    if (state.iterationStats?.loopStatus === 'needs_human') throw new Error(`workflow requested human intervention: ${state.iterationStats.loopStatusReason}: ${JSON.stringify({ workflowFailure: state.workflowFailure, workflowRecovery: state.workflowRecovery })}`);
    if (childExit) throw new Error(`runtime exited early: ${JSON.stringify(childExit)}\n${runtimeLog.join('')}`);
    await sleep(500);
  }

  assert.equal(firstCandidateTask?.status, 'completed', 'no completed candidate CPU task was observed');
  assert.equal(firstCandidateTask.result?.benchmark?.every((item) => item.correctness?.passed === true), true);
  assert.equal(firstCandidateTask.result?.environment?.source, 'cpu-e2e');
  assert.equal(firstCandidateTask.result?.environment?.liveHardware, false);
  assert.equal(firstCandidateTask.payload.oracleRunPy, baselineRunPy, 'candidate must use the persisted baseline oracle');
  assert.equal(firstCandidateTask.result.correctness.total, matrix.correctnessCases);
  assert.equal(firstCandidateTask.result.correctness.executedCases, matrix.correctnessCases);
  assert.deepEqual(firstCandidateTask.result.correctness.caseNames, ['mixed', 'relu-boundary', 'positive', 'all-clamped']);
  assert.deepEqual(firstCandidateTask.result.correctness.categories, [...matrix.testSpec.correctness.requiredCategories].sort());
  assert.deepEqual(firstCandidateTask.result.benchmark.map((row) => row.profile), matrix.testSpec.benchmark.requiredProfiles);
  assert.ok(firstRound, 'first iteration was not archived as a closed round');
  assert.ok(firstCandidateSource?.sourceRunId, 'completed candidate has no persisted sourceRunId');
  assert.equal(firstRound.runId, firstCandidateSource.sourceRunId, 'candidate evidence must be attributed to the run that produced the candidate, not the initial attempt');
  const outcome = firstRound.decisionReview?.resolution?.outcome;
  assert.ok(['reference', 'reject'].includes(outcome), `impossible target unexpectedly resolved as ${outcome}`);
  assert.ok(state.agent?.runId && state.agent.runId !== firstRunId, 'unmet target did not automatically start the next Agent round');
  assert.equal(writes.length, writesAtRunStart, `test harness advanced workflow after run start: ${JSON.stringify(writes.slice(writesAtRunStart))}`);

  const taskRunPy = await readFile(path.join(health.testBackend.taskRoot, firstCandidateTask.remoteTaskId, 'run.py'), 'utf8');
  const taskOraclePy = await readFile(path.join(health.testBackend.taskRoot, firstCandidateTask.remoteTaskId, 'oracle.py'), 'utf8');
  assert.notEqual(taskRunPy, baselineRunPy);
  assert.equal(taskOraclePy, baselineRunPy);
  assert.equal(firstCandidateTask.payload?.candidate?.digest, firstCandidateTask.result?.environment?.candidateDigest);
  assert.equal(firstCandidateSource.candidateDigest, firstCandidateTask.result?.environment?.candidateDigest, 'candidate source digest must match tested artifact');

  summary = {
    status: 'passed', runtime: runtimeMode, missionId, firstRunId, continuedRunId: state.agent.runId,
    completedRounds: state.iterationStats?.round || 1, firstRoundOutcome: outcome, candidateTaskId: firstCandidateTask.taskId || firstCandidateTask.id,
    correctnessCases: firstCandidateTask.result.benchmark[0].correctness.total,
    benchmarkProfiles: firstCandidateTask.result.benchmark.map((item) => ({ profile: item.profile, value: item.value, unit: item.unit })),
    candidateDigest: firstCandidateTask.payload.candidate.digest, candidateSourceRunId: firstCandidateSource.sourceRunId,
    // 生成路径必须自述：patch 兜底是合法的恢复路径，但它不等于主编辑路径跑通了。
    candidateGenerationPath: firstRound.candidateGenerationPath || null,
    degradedGeneration: firstRound.degraded === true,
    degradationReason: firstRound.degradationReason || null,
    editToolStatus: firstRound.editToolStatus || null,
    testedArtifactDiffersFromBaseline: true,
    oracleMatchesPersistedBaseline: true, workflowWritesAfterRunStart: writes.length - writesAtRunStart, liveHardware: false,
  };
} finally {
  if (missionId && childExit === null) await request('/api/actions/stop-mission', { method: 'POST', body: {} }).catch(() => null);
  child.kill();
  if (child.exitCode === null) await new Promise((resolve) => child.once('exit', resolve));
  if (process.env.E2E_KEEP_ARTIFACTS === '1') {
    console.error(`[cpu-agent-e2e] kept diagnostic artifacts at ${runRoot}`);
  } else {
    await rm(runRoot, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

console.log(JSON.stringify(summary, null, 2));
}

// This opt-in is an HTTP acceptance client, not another workflow or evidence
// producer. Approval is supplied by the human/owned parent; metadata grants none.
async function boundedKnowledgeAcceptance() {
  const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
  const digest = raw => createHash('sha256').update(raw).digest('hex');
  const readPinned = async (pin, base = root, maximumBytes = 128 * 1024 * 1024) => {
    assert(pin && typeof pin.path === 'string' && /^[a-f0-9]{64}$/u.test(pin.sha256), 'Invalid input pin');
    const filename = path.resolve(base, pin.path), stat = await lstat(filename);
    assert(stat.isFile() && !stat.isSymbolicLink() && stat.size <= maximumBytes, 'Pinned regular file required');
    assert.equal(await realpath(filename), filename, 'Pinned paths cannot traverse links');
    const raw = await readFile(filename);
    assert.equal(digest(raw), pin.sha256, `Digest drift: ${pin.path}`);
    if (pin.bytes !== undefined) assert.equal(raw.length, pin.bytes);
    return raw;
  };
  const authPath = process.env.E2E_BOUNDED_AUTHORIZATION;
  assert(authPath && path.isAbsolute(authPath), 'An explicit new authorization file is required');
  const authRaw = await readPinned({ path: authPath, sha256: process.env.E2E_BOUNDED_AUTHORIZATION_SHA256 });
  const auth = JSON.parse(authRaw);
  assert.equal(auth.schema, 'operator-studio.bounded-knowledge-acceptance-authorization/v1');
  const testOnly = process.env.E2E_BOUNDED_PREFLIGHT_ONLY === '1' && auth.status === 'test-only' && auth.testOnly === true;
  if (!testOnly) {
    assert.equal(auth.status, 'approved', 'A test-only input never authorizes acceptance execution'); assert.equal(auth.source, 'direct-user');
    assert(typeof auth.userResponse === 'string' && auth.userResponse.trim() && Number.isFinite(Date.parse(auth.approvedAt)), 'Explicit approval provenance required');
  }
  const referenceRetry = auth.recovery?.referenceRetry || null;
  assert.deepEqual(auth.limits, { missions: 1, generations: 2, referenceTests: referenceRetry ? 2 : 1, candidateTests: 2, wallTimeMs: 2400000 });
  const start = Date.parse(auth.clock?.startedAt), end = Date.parse(auth.clock?.deadlineAt);
  const checkClock = (reserve = 15000) => {
    if (testOnly && auth.clock == null) return; // static readiness never creates an execution window
    assert(Number.isFinite(start) && end - start === auth.limits.wallTimeMs && start <= Date.now() && Date.now() < end - reserve,
      'The explicitly approved window is absent, expired, or has no cleanup reserve');
  };
  checkClock();
  assert.equal(auth.model, 'deepseek-flash'); assert.equal(auth.destination, 'api.deepseek.com');
  assert.equal(process.platform, 'linux', 'Bounded acceptance requires the pinned native Linux CLI/runtime');
  const inputsRaw = await readPinned(auth.inputs), inputs = JSON.parse(inputsRaw);
  const sourceRaw = await readPinned(auth.sourceFreeze), source = JSON.parse(sourceRaw);
  assert(Array.isArray(source.files) && source.files.length, 'Complete frozen source manifest required');
  const seen = new Set();
  for (const pin of source.files) {
    assert(!path.isAbsolute(pin.path) && !pin.path.split(/[\\/]/u).includes('..') && !seen.has(pin.path));
    seen.add(pin.path); await readPinned(pin);
  }
  assert(seen.has('scripts/e2e-cpu-agent-iteration.mjs'), 'Freeze must bind this acceptance entry');
  for (const name of ['node', 'python', 'claude']) {
    const pin = auth.runtime?.[name]; assert(pin && path.isAbsolute(pin.path), `Pinned Linux ${name} required`);
    await readPinned(pin, root, 512 * 1024 * 1024); assert((await lstat(pin.path)).mode & 0o111, `${name} must be executable`);
  }
  assert.equal(await realpath(process.execPath), auth.runtime.node.path);
  assert.equal(digest(await readFile(process.execPath)), auth.runtime.node.sha256);
  assert(inputs.sourceFiles?.length >= 2 && inputs.sourceFiles.some(x => x.role === 'oracle'), 'Independent declared oracle required');
  const names = new Set();
  for (const file of inputs.sourceFiles) {
    assert(typeof file.content === 'string' && !path.isAbsolute(file.path)
      && !file.path.includes('\\') && file.path.split('/').every(x => x && x !== '.' && x !== '..') && !names.has(file.path));
    names.add(file.path);
  }
  assert(inputs.missionBody?.goal && inputs.missionBody?.testMatrix && inputs.baselineRequest?.body, 'Prepared generic source/specification required');
  assert(inputs.missionBody.testMatrix.testSpec?.generation?.deterministic === true
    && Number.isSafeInteger(inputs.missionBody.testMatrix.testSpec.generation.seed), 'Fresh draft requires explicitly frozen deterministic generation and seed');
  assert(inputs.missionBody.semanticDraft && typeof inputs.missionBody.semanticDraft === 'object', 'Explicit frozen semantic draft required; the controller must not infer semantics');
  assert.deepEqual(inputs.baselineRequest.body.matrix, inputs.missionBody.testMatrix);
  assert.equal(inputs.baselineRequest.body.purpose, 'baseline');
  assert.equal(inputs.knowledgeCreateBody?.knowledgeMetadata?.review?.status, 'reviewed', 'The selector must retain its ordinary review guard');
  const output = auth.artifactsRoot;
  assert(path.isAbsolute(output) && output.startsWith(root + path.sep) && await realpath(path.dirname(output)) === path.dirname(output), 'Fresh owned artifact parent inside this project required');
  const resume = auth.recovery || null;
  const reuse = inputs.project?.reuse || null, sharedQueue = inputs.sharedQueue || null;
  assert([resume, reuse, sharedQueue].filter(Boolean).length <= 1, 'Recovery, Project reuse and fresh shared-queue binding are mutually exclusive');
  let priorResult = null, priorState = null, retainedReferenceTaskId = null;
  const homeRoot = resume?.homeRoot || reuse?.homeRoot || output;
  let reusedProject = null, reusedStateRaw = null, reusedQueueRaw = null, sharedQueueRaw = null, sharedQueueTasks = [];
  if (sharedQueue) {
    assert.equal(homeRoot, output);
    await assert.rejects(lstat(homeRoot), { code: 'ENOENT' }, 'A shared queue needs a fresh global Runtime home');
    assert(path.isAbsolute(sharedQueue.file?.path) && path.resolve(sharedQueue.file.path).startsWith(root + path.sep));
    assert(Number.isSafeInteger(sharedQueue.file.bytes) && sharedQueue.file.bytes >= 0, 'Exact shared queue bytes required');
    sharedQueueRaw = await readPinned(sharedQueue.file);
    assert(path.isAbsolute(sharedQueue.taskRoot) && sharedQueue.taskRoot.startsWith(root + path.sep));
    assert((await lstat(sharedQueue.taskRoot)).isDirectory() && await realpath(sharedQueue.taskRoot) === sharedQueue.taskRoot);
    sharedQueueTasks = sharedQueueRaw.toString('utf8').split(/\r?\n/u).filter(line => line.trim()).map(line => JSON.parse(line));
    assert.equal(new Set(sharedQueueTasks.map(task => task.taskId)).size, sharedQueueTasks.length);
    for (const task of sharedQueueTasks) {
      assert(typeof task.taskId === 'string' && task.taskId && ['completed', 'failed', 'cancelled'].includes(task.status)
        && task.resourceRelease?.confirmed === true && !task.dispatchClaim && !task.cancelClaim, 'Shared queue tasks must be terminal, released and unclaimed');
      for (const id of new Set([task.remoteTaskId, ...(task.remoteTaskIds || [])].filter(Boolean))) {
        assert(typeof id === 'string' && id === path.basename(id) && id !== '.' && id !== '..');
        const directory = path.join(sharedQueue.taskRoot, id);
        assert((await lstat(directory)).isDirectory() && await realpath(directory) === directory, 'Original backend task directory required');
      }
    }
  }
  const assertSharedQueueRetained = tasks => {
    for (const prior of sharedQueueTasks) {
      const task = tasks.find(row => row.taskId === prior.taskId);
      assert(task && task.status === prior.status && task.resourceRelease?.confirmed === true && !task.dispatchClaim && !task.cancelClaim, 'Original shared queue task identity/status/release must remain unchanged');
    }
  };
  if (reuse) {
    assert(path.isAbsolute(homeRoot) && homeRoot.startsWith(root + path.sep) && await realpath(homeRoot) === homeRoot);
    assert(output.startsWith(homeRoot + path.sep), 'Project reuse needs a fresh receipt directory inside its original home');
    assert.equal(path.resolve(reuse.priorState.path), path.join(homeRoot, 'data/mock-db.json'));
    assert.equal(path.resolve(reuse.priorQueue.path), path.join(homeRoot, 'runtime/operator-test-queue.jsonl'));
    reusedStateRaw = await readPinned(reuse.priorState); reusedQueueRaw = await readPinned(reuse.priorQueue);
    const previous = JSON.parse(reusedStateRaw);
    assert.equal(previous.missionPaused, true); assert.equal(previous.agent?.runId, null);
    assert.equal(previous.workflowRecovery?.resourceRelease?.confirmed, true);
    assert(!resourceReleaseBarrier(previous) && !pendingMissionResources(previous).length);
    reusedProject = previous.projects?.find(project => project.id === reuse.projectId);
    assert(reusedProject?.sourceImport?.mode === 'working-tree-snapshot');
    for (const file of inputs.sourceFiles)
      await readPinned({ path: path.join(reusedProject.repository, file.path), sha256: digest(file.content) });
    for (const task of reusedQueueRaw.toString('utf8').split(/\r?\n/u).filter(line => line.trim()).map(line => JSON.parse(line)))
      assert(['completed', 'failed', 'cancelled'].includes(task.status) && task.resourceRelease?.confirmed === true, 'Prior queue resources must all be terminal and released');
  }
  if (resume) {
    const prior = JSON.parse(await readPinned(resume.priorAuthorization));
    priorResult = JSON.parse(await readPinned(resume.priorResult));
    const owner = JSON.parse(await readPinned(resume.priorOwnedProcess));
    assert.equal(prior.schema, auth.schema); assert.equal(prior.status, 'approved'); assert.equal(prior.source, 'direct-user');
    if (referenceRetry) {
      assert(prior.recovery && !prior.recovery.referenceRetry, 'Only the first failed reference may receive one explicitly approved retry');
      const original = JSON.parse(await readPinned(referenceRetry.rootAuthorization));
      assert.deepEqual(referenceRetry.rootAuthorization, prior.recovery.priorAuthorization);
      assert.equal(original.status, 'approved'); assert.equal(original.source, 'direct-user'); assert(!original.recovery);
      assert.deepEqual(original.limits, { ...auth.limits, referenceTests: 1 });
      assert.deepEqual(prior.limits, original.limits);
      for (const key of ['clock', 'inputs', 'runtime', 'model', 'destination']) assert.deepEqual(auth[key], original[key]);
      assert.equal(referenceRetry.approval?.source, 'direct-user');
      assert.equal(referenceRetry.approval?.additionalReferenceTests, 1);
      assert.equal(referenceRetry.approval?.userResponse, auth.userResponse);
      assert.equal(referenceRetry.approval?.approvedAt, auth.approvedAt);
      assert(Date.parse(auth.approvedAt) >= Date.parse(priorResult.completedAt) && Date.parse(auth.approvedAt) <= Date.now(), 'A new direct-user reference allowance must follow the retained failure');
      assert.equal(homeRoot, prior.recovery.homeRoot); assert.equal(homeRoot, original.artifactsRoot);
      assert.equal(resume.goal, prior.recovery.goal, 'The retry cannot change the clarified generation goal');
      assert.equal(priorResult.recoveryOf, referenceRetry.rootAuthorization.sha256);
    } else {
      assert(!prior.recovery, 'Only the original stopped pre-generation attempt may be recovered once');
      for (const key of ['limits', 'approvedAt', 'userResponse']) assert.deepEqual(auth[key], prior[key], `Recovery cannot change ${key}`);
      assert.equal(homeRoot, prior.artifactsRoot);
    }
    for (const key of ['clock', 'inputs', 'runtime', 'model', 'destination']) assert.deepEqual(auth[key], prior[key], `Recovery cannot change ${key}`);
    assert(path.isAbsolute(homeRoot) && homeRoot.startsWith(root + path.sep) && await realpath(homeRoot) === homeRoot);
    assert(output.startsWith(homeRoot + path.sep), 'Recovery receipts must use a fresh child of the original home');
    assert.equal(path.resolve(resume.priorResult.path), path.join(prior.artifactsRoot, 'result.json'));
    assert.equal(priorResult.authorizationSha256, resume.priorAuthorization.sha256);
    assert.equal(priorResult.inputsSha256, digest(inputsRaw)); assert.deepEqual(priorResult.sourceFreeze, prior.sourceFreeze);
    assert.deepEqual(priorResult.clock, auth.clock);
    if (referenceRetry) assert.equal(priorResult.failure?.message, 'Reference measurement failed; retained without retry');
    else assert.equal(priorResult.failure?.code, 'MISSION_INTENT_NEEDS_CLARIFICATION');
    assert.deepEqual(priorResult.counts, { missions: 1, generations: 0, referenceTests: referenceRetry ? 1 : 0, candidateTests: 0 });
    assert.deepEqual(priorResult.actualRunIds, []);
    assert.equal(priorResult.releaseConfirmed, true); assert.equal(priorResult.productExit?.code, 0);
    assert.deepEqual(priorResult.recovery, { sameClock: true, sameFeedback: true, idempotentReadback: true });
    assert.equal(resume.missionId, priorResult.missionId); assert.equal(resume.projectId, priorResult.projectId);
    assert(typeof resume.goal === 'string' && resume.goal.trim(), 'Explicit clarified run goal required');
    assert.equal(path.resolve(resume.priorState.path), path.join(homeRoot, 'data/mock-db.json'));
    priorState = JSON.parse(await readPinned(resume.priorState));
    assert.equal(priorState.activeMissionId, resume.missionId); assert.equal(priorState.activeProjectId, resume.projectId);
    assert.equal(priorState.missions.length, 1); assert.equal(priorState.agent?.runId, null);
    assert.equal(priorState.missionPaused, true); assert.equal(priorState.iterationStats?.loopStatus, 'stopped');
    assert.equal(priorState.semanticSnapshot?.status, 'frozen'); assert.equal(priorState.semanticSnapshot.version, 2);
    assert.equal(priorState.candidateEvaluations?.length, 0); assert.equal(priorState.runHistory?.length, 0);
    assert.equal(priorState.workflowRecovery?.resourceRelease?.confirmed, true);
    assert(!resourceReleaseBarrier(priorState) && !pendingMissionResources(priorState).length);
    if (referenceRetry) assert.deepEqual(owner.clock, auth.clock);
    else { assert.equal(owner.startedAt, auth.clock.startedAt); assert.equal(owner.deadlineAt, auth.clock.deadlineAt); }
    assert.equal(owner.ownedProcess?.resourceRelease?.confirmed, true, 'The original owned parent must prove physical release');
    assert.equal(owner.ownedProcess?.exitCode, 1, 'The original failed owned attempt must retain its actual exit');
    assert.equal(owner.ownedProcess?.timedOut, false);
    assert.equal(owner.ownedProcess?.processEvidence?.directChild?.wait?.status, 'exited');
    assert.equal(owner.ownedProcess?.processEvidence?.directChild?.wait?.exitCode, 1);
    assert.deepEqual(owner.ownedProcess?.processEvidence?.remainingDescendants, []);
    for (const file of inputs.sourceFiles) {
      const filename = path.resolve(root, priorState.workflowRecovery.worktree.path, file.path);
      await readPinned({ path: filename, sha256: digest(file.content) });
    }
    const priorClaim = JSON.parse(await readPinned(resume.priorClaim));
    assert.equal(path.resolve(resume.priorClaim.path), path.join(root, 'output', `.bounded-knowledge-${resume.priorAuthorization.sha256}.claim`));
    assert.equal(priorClaim.authorizationSha256, resume.priorAuthorization.sha256);
    assert.equal(priorClaim.deadlineAt, auth.clock.deadlineAt);
    if (referenceRetry) {
      assert.equal(path.resolve(resume.priorQueue.path), path.join(homeRoot, 'runtime/operator-test-queue.jsonl'));
      const tasks = (await readPinned(resume.priorQueue)).toString('utf8').trim().split(/\r?\n/u).map(line => JSON.parse(line));
      assert.equal(tasks.length, 1, 'Exactly the retained failed reference must exist');
      const task = tasks[0]; retainedReferenceTaskId = task.taskId;
      assert.equal(task.payload?.missionId, resume.missionId); assert.equal(task.payload?.purpose, 'baseline');
      assert.equal(task.taskId, priorState.benchmark?.testTaskId); assert.equal(task.status, 'failed');
      assert.equal(task.resourceRelease?.confirmed, true); assert.equal(task.dispatchClaim, null); assert.equal(task.cancelClaim, null);
      assert.equal(task.error?.code, 'OPERATOR_BENCHMARK_SHAPE_MISMATCH');
    }
  }
  checkClock();
  if (process.env.E2E_BOUNDED_PREFLIGHT_ONLY === '1') {
    console.log(JSON.stringify({ status: testOnly ? 'test_only_static_preflight' : 'preflight_only', authorizationSha256: digest(authRaw), inputsSha256: digest(inputsRaw), sourceFiles: source.files.length,
      executionAuthorizedByThisResult: false, deadlineAt: auth.clock?.deadlineAt ?? null, writes: 0, subprocesses: 0, httpRequests: 0, models: 0 }));
    return;
  }
  const relayUrl = new URL(process.env.ANTHROPIC_BASE_URL || '');
  assert(relayUrl.protocol === 'http:' && relayUrl.hostname === '127.0.0.1' && relayUrl.port && relayUrl.pathname === '/', 'Owned loopback relay required');
  assert(process.env.ANTHROPIC_AUTH_TOKEN && process.env.ANTHROPIC_MODEL === auth.model, 'Parent must supply its in-memory relay binding');
  // A grant is single-use even if its first execution fails before Mission creation.
  checkClock();
  if (resume) {
    const recoveryClaim = await open(path.join(root, 'output', referenceRetry
      ? `.bounded-knowledge-reference-retry-${referenceRetry.rootAuthorization.sha256}.claim`
      : `.bounded-knowledge-recovery-${resume.priorAuthorization.sha256}.claim`), 'wx');
    await recoveryClaim.writeFile(JSON.stringify({ priorAuthorizationSha256: resume.priorAuthorization.sha256, recoveryAuthorizationSha256: digest(authRaw), deadlineAt: auth.clock.deadlineAt, additionalReferenceTests: referenceRetry ? 1 : 0, newAllowance: Boolean(referenceRetry) }));
    await recoveryClaim.sync(); await recoveryClaim.close();
  }
  const claim = await open(path.join(root, 'output', `.bounded-knowledge-${digest(authRaw)}.claim`), 'wx');
  await claim.writeFile(JSON.stringify({ authorizationSha256: digest(authRaw), startedAt: auth.clock.startedAt, deadlineAt: auth.clock.deadlineAt, claimedAt: new Date().toISOString(),
    ...(resume ? { recoveryOf: resume.priorAuthorization.sha256, newAllowance: Boolean(referenceRetry), additionalReferenceTests: referenceRetry ? 1 : 0 } : {}) }));
  await claim.sync(); await claim.close();
  await mkdir(output); // no recursive creation, no prior attempt overwrite
  if (sharedQueue) await writeFile(path.join(output, 'shared-queue.raw.jsonl'), await readPinned(sharedQueue.file), { flag: 'wx' });
  if (reuse) {
    await writeFile(path.join(output, 'prior-state.raw.json'), reusedStateRaw, { flag: 'wx' });
    await writeFile(path.join(output, 'prior-queue.raw.jsonl'), reusedQueueRaw, { flag: 'wx' });
  }
  const secrets = Object.entries(process.env).filter(([k, v]) => /TOKEN|SECRET|PASSWORD|API_KEY/u.test(k) && v?.length >= 8).map(([, v]) => v);
  const clean = value => {
    if (typeof value === 'string') return secrets.reduce((s, secret) => s.replaceAll(secret, '<redacted>'), value);
    if (Array.isArray(value)) return value.map(clean);
    if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, /^(?:token|password|secret|authorization|apiKey|ANTHROPIC_AUTH_TOKEN|ANTHROPIC_API_KEY)$/iu.test(k) ? '<redacted>' : clean(v)]));
    return value;
  };
  const save = async (name, value) => writeFile(path.join(output, name), JSON.stringify(clean(value), null, 2) + '\n', { flag: 'wx' });
  let sequence = 0, child = null, childExit = null, missionId = resume?.missionId || null, projectId = resume?.projectId || null, state = null, health = null, failure = null;
  const streams = [], processes = [], runIds = new Set(), submitted = new Set();
  const count = priorResult ? structuredClone(priorResult.counts) : { missions: 0, generations: 0, referenceTests: 0, candidateTests: 0 };
  let base, serverEnvironment;
  const request = async (route, { method = 'GET', body, cleanup = false } = {}) => {
    if (!cleanup) checkClock();
    const index = String(++sequence).padStart(4, '0');
    await save(`${index}-request.json`, { method, route, body, at: new Date().toISOString() });
    const timeout = Math.max(1, Math.min(cleanup ? 5000 : 30000, end - Date.now() - (cleanup ? 0 : 15000)));
    const response = await fetch(base + route, { method, headers: { 'content-type': 'application/json' },
      ...(body !== undefined ? { body: JSON.stringify(body) } : {}), signal: AbortSignal.timeout(timeout) });
    const payload = await response.json();
    await save(`${index}-response.json`, { status: response.status, payload, at: new Date().toISOString() });
    if (!response.ok) throw Object.assign(new Error(`Product HTTP ${response.status}: ${payload.code || route}`), { code: payload.code, status: response.status });
    if (payload.state) state = payload.state;
    return payload;
  };
  const observe = async (cleanup = false) => {
    state = (await request('/api/runtime/advance', { method: 'POST', body: { observeOnly: true }, cleanup })).state;
    const tasks = (await request('/api/operator-tests', { cleanup })).tasks || [];
    assertSharedQueueRetained(tasks);
    const own = tasks.filter(t => t.payload?.missionId === missionId);
    for (const run of [state.agent, ...(state.runHistory || [])]) if (run?.runId) runIds.add(run.runId);
    assert(runIds.size <= auth.limits.generations, 'Unexpected additional real generation');
    assert(own.filter(t => t.payload?.purpose === 'baseline').length <= auth.limits.referenceTests && own.filter(t => t.payload?.purpose === 'candidate').length <= 2, 'Product queue request cap exceeded');
    return own;
  };
  const released = () => !resourceReleaseBarrier(state) && !pendingMissionResources(state).length;
  const startServer = async () => {
    checkClock(); childExit = null;
    child = spawn(process.execPath, ['client-runtime/local-server.mjs'], { cwd: root, env: serverEnvironment, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
    const processRecord = { pid: child.pid, startedAt: new Date().toISOString(), exit: null }; processes.push(processRecord);
    child.stdout.on('data', x => streams.push(String(x))); child.stderr.on('data', x => streams.push(String(x)));
    child.once('exit', (code, signal) => { childExit = { code, signal }; processRecord.exit = { code, signal, observedAt: new Date().toISOString() }; });
    child.once('error', error => { childExit = { error: error.code || error.message }; processRecord.exit = childExit; });
    for (let i = 0; i < 100; i++) {
      checkClock(); assert(!childExit, 'Product exited before readiness');
      try {
        health = await request('/api/health');
        assert.equal(health.__bridge?.pid, child.pid, 'Health belongs to a different Product process');
        assert.equal(health.__bridge?.ownerPid, process.pid, 'Health belongs to a different owner');
        assert.equal(health.__bridge?.dataDir, serverEnvironment.OPERATOR_DATA_DIR);
        return;
      } catch (error) { if (error.status || error.code === 'ERR_ASSERTION') throw error; }
      await new Promise(r => setTimeout(r, 100));
    }
    throw new Error('Product readiness timed out');
  };
  const closeServer = async () => {
    if (!child || childExit) return;
    child.kill('SIGTERM');
    await Promise.race([new Promise(r => child.once('exit', r)), new Promise(r => setTimeout(r, 3000))]);
    if (!childExit) { child.kill('SIGKILL'); await Promise.race([new Promise(r => child.once('exit', r)), new Promise(r => setTimeout(r, 2000))]); }
  };
  try {
    const portServer = createServer();
    const port = await new Promise((resolve, reject) => { portServer.once('error', reject); portServer.listen(0, '127.0.0.1', () => {
      const reserved = portServer.address().port; portServer.close(() => resolve(reserved));
    }); });
    assert(Number.isInteger(port), 'Unable to reserve Product loopback port');
    base = `http://127.0.0.1:${port}`;
    serverEnvironment = { ...process.env, API_PORT: String(port), SERVE_WEB: 'false', OPERATOR_RUNTIME_OWNER_PID: String(process.pid),
      OPERATOR_RUNTIME_MODE: 'claude-code', CLAUDE_COMMAND: auth.runtime.claude.path, OPERATOR_GPU_PYTHON: auth.runtime.python.path,
      OPERATOR_CLAUDE_PERMISSION_MODE: 'dontAsk',
      OPERATOR_AUTO_TICK: '0', NO_AUTO_LOOP: '1', OPERATOR_TEST_BACKEND: 'local-c500', OPERATOR_LOCAL_CPU: '1', OPERATOR_HARDWARE_DISABLED: '1',
      OPERATOR_MAIN_AGENT_BUDGET_MS: '180000',
      OPERATOR_LOCAL_C500_MOCK: '0', OPERATOR_LOCAL_C500_SIMULATION: '0', OPERATOR_SIMULATION: '0', OPERATOR_KNOWLEDGE_SELECTION_POLICY: 'operator-studio.unified-knowledge-selection/v1',
      OPERATOR_STORAGE_ROOT: homeRoot, OPERATOR_DATA_DIR: path.join(homeRoot, 'data'), OPERATOR_RUNTIME_DIR: path.join(homeRoot, 'runtime'),
      OPERATOR_LOCAL_C500_DIR: sharedQueue?.taskRoot || path.join(homeRoot, 'cpu-tasks'), OPERATOR_TEST_QUEUE_FILE: sharedQueue?.file.path || path.join(homeRoot, 'runtime/operator-test-queue.jsonl'),
      OPERATOR_BRIDGE_DIR: path.join(homeRoot, 'runtime/agent-bridge'), OPERATOR_EXECUTION_PACKAGE_DIR: path.join(homeRoot, 'runtime/execution-packages') };
    delete serverEnvironment.OPERATOR_LOCAL_C500_COMMAND;
    for (const key of ['OPERATOR_EXPERIMENT_ROOT', 'OPERATOR_RUNTIME_CONNECTION_MODE', 'OPERATOR_EXISTING_RUNTIME_POLICY', 'OPERATOR_CLAUDE_EXPERIMENT_ISOLATION']) delete serverEnvironment[key];
    await startServer();
    assert.equal(health.runtime?.mode, 'claude-code'); assert.equal(health.runtime?.connected, true);
    assert.equal(health.testBackend?.device, 'CPU'); assert.equal(health.testBackend?.liveHardware, false);
    if (sharedQueue) {
      assert.equal(health.testBackend?.taskRoot, sharedQueue.taskRoot);
      const retained = (await request('/api/operator-tests')).tasks || [];
      assert.equal(retained.length, sharedQueueTasks.length); assertSharedQueueRetained(retained);
    }
    await request('/api/state');
    if (state.workflowRecovery?.commandRecovery?.status === 'blocked') {
      throw Object.assign(new Error('Existing Product command recovery is blocked; no new Mission or execution may be submitted.'), { code: 'COMMAND_RECOVERY_BLOCKED' });
    }
    if (resume) {
      await save('recovery-before.json', { state, priorResult: resume.priorResult, priorAuthorization: resume.priorAuthorization, homeRoot });
      assert.equal(state.activeMissionId, missionId); assert.equal(state.activeProjectId, projectId);
      assert.equal(state.semanticSnapshot?.digest, priorState.semanticSnapshot.digest);
      assert.equal(state.missionBudgetStartedAt, priorState.missionBudgetStartedAt);
      assert.equal(state.missionBudgetMs, priorState.missionBudgetMs);
      assert.equal(state.agent?.runId, null); assert.equal(state.candidateEvaluations?.length, 0); assert(released());
      const retainedTasks = (await request('/api/operator-tests')).tasks;
      assert.equal(retainedTasks.length, referenceRetry ? 1 : 0, 'Recovery cannot hide or duplicate a prior test');
      if (referenceRetry) {
        assert.equal(retainedTasks[0].taskId, retainedReferenceTaskId); assert.equal(retainedTasks[0].status, 'failed');
        assert.equal(retainedTasks[0].resourceRelease?.confirmed, true);
      }
      await request('/api/state', { method: 'PATCH', body: { missionPaused: false } });
      assert.equal(state.missionBudgetStartedAt, priorState.missionBudgetStartedAt);
      assert.equal(state.missionBudgetMs, priorState.missionBudgetMs);
      assert.equal(state.semanticSnapshot.digest, priorState.semanticSnapshot.digest);
      await save('recovery-resumed.json', { state, clock: auth.clock });
    } else {
    let project;
    if (reuse) {
      assert(state.missionPaused && !resourceReleaseBarrier(state) && !pendingMissionResources(state).length);
      project = (await request('/api/projects')).projects.find(item => item.id === reuse.projectId);
      assert(project);
      for (const key of ['repository', 'root', 'sourceImport']) assert.deepEqual(project[key], reusedProject[key]);
    } else {
    assert.equal(state.missions.length, 0, 'Owned acceptance home must start empty');
    const sourceInputs = path.join(output, 'source-inputs'); await mkdir(sourceInputs);
    for (const file of inputs.sourceFiles) { const dest = path.join(sourceInputs, file.path); await mkdir(path.dirname(dest), { recursive: true }); await writeFile(dest, file.content, { flag: 'wx' }); }
    const git = promisify(execFile), gitOptions = () => ({ cwd: sourceInputs, timeout: Math.max(1, Math.min(10000, end - Date.now() - 15000)) });
    checkClock(); await git('git', ['init'], gitOptions());
    checkClock(); await git('git', ['add', '--', ...names], gitOptions());
    checkClock();
    await git('git', ['-c', 'user.name=Operator Studio bounded acceptance', '-c', 'user.email=acceptance@operator.studio', 'commit', '-m', 'Freeze declared CPU acceptance source'], gitOptions());
    project = (await request('/api/projects/import', { method: 'POST', body: {
      name: inputs.project.name, sourceRepository: sourceInputs, root: path.join(output, 'project'), activate: true,
    } })).project;
    }
    projectId = project.id;
    assert.equal(project.sourceImport?.mode, 'working-tree-snapshot');
    const commit = project.sourceImport.importedHead;
    assert(/^[a-f0-9]{40,64}$/u.test(commit), 'Public import must return its actual captured HEAD');
    if (!reuse) {
      const advice = await request(`/api/projects/${projectId}/experiences`, { method: 'POST', body: inputs.knowledgeCreateBody });
      await save('created-advice.json', advice);
    }
    count.missions++; assert(count.missions <= 1);
    const created = await request('/api/missions', { method: 'POST', body: { ...inputs.missionBody, projectId, start: false, missionPaused: true,
      missionBudgetMs: Math.floor(end - Date.now()), testScenario: { ...inputs.missionBody.testScenario, fixedRounds: 2 } } });
    missionId = created.missionId || state.activeMissionId;
    assert(state.missionPaused && state.activeMissionId === missionId);
    const oracle = inputs.sourceFiles.find(x => x.role === 'oracle');
    const initial = (await request(`/api/missions/${missionId}/semantic/freeze`, { method: 'POST', body: {} })).snapshot;
    assert.equal(initial.version, 1, 'The new Mission must begin with its own original semantic version');
    await request('/api/actions/materialize-baseline', { method: 'POST', body: { independentArtifact: { runPy: oracle.content,
      source: { repository: project.repository, commit, path: oracle.path, revisionKind: 'working-tree-file', contentDigest: 'sha256:' + digest(oracle.content) } } } });
    const rebound = (await request(`/api/missions/${missionId}/semantic/freeze`, { method: 'POST', body: {
      rebindIndependentArtifact: true, expectedSnapshotDigest: initial.digest, expectedSnapshotVersion: initial.version,
    } })).snapshot;
    assert.equal(rebound.version, 2, 'Bind this new Mission reference once; no subsequent semantic freeze');
    await request(`/api/missions/${missionId}/runs`, { method: 'POST', body: { startDraft: true } });
    assert(!state.agent?.runId, 'Draft arming unexpectedly consumed a generation');
    }
    count.referenceTests++;
    assert(count.referenceTests <= auth.limits.referenceTests);
    // Keep the actual captured source and independent bytes, not the historical
    // harness's generated-v0 display declaration. `runPy` is the public request
    // field consumed by resolveBaselineRunPlan/materializeBaselineSource.
    assert.equal(state.baseline.oracleRunPy, inputs.sourceFiles.find(x => x.role === 'oracle').content);
    const referenceSubmission = await request('/api/actions/start-benchmark', { method: 'POST', body: {
      purpose: 'baseline', baselineKind: 'pytorch_reference', baselineSource: structuredClone(state.baseline.source),
      runPy: state.baseline.oracleRunPy, matrix: structuredClone(state.testMatrix), timeoutSeconds: Math.min(inputs.baselineRequest.body.timeoutSeconds, Math.max(1, Math.floor((end - Date.now() - 15000) / 1000))),
    } });
    const referenceTaskId = referenceSubmission.result?.taskId || state.benchmark?.testTaskId;
    assert(referenceTaskId && referenceTaskId !== retainedReferenceTaskId, 'A reference retry must create exactly one new public queue task');
    while (true) {
      const tasks = await observe(); assert(!childExit, 'Product exited');
      if (state.baseline?.status === 'complete' && state.benchmark?.status === 'idle') break;
      if (tasks.some(t => t.taskId === referenceTaskId && ['failed', 'cancelled'].includes(t.status))) throw new Error('Reference measurement failed; retained without retry');
      await request('/api/runtime/advance', { method: 'POST', body: {} });
      await new Promise(r => setTimeout(r, 100));
    }
    for (let generation = 0; generation < 2; generation++) {
      assert(released(), 'Previous execution release is unconfirmed'); checkClock();
      count.generations++;
      await request(`/api/missions/${missionId}/runs`, { method: 'POST', body: { goal: resume?.goal || inputs.missionBody.goal } });
      while (true) {
        await observe();
        if (state.agent?.status === 'awaiting_action' && state.agent.resourceRelease?.confirmed === true) break;
        if (['failed', 'needs_human', 'cancelled'].includes(state.agent?.status)) throw new Error('Real Agent did not produce an admitted candidate; no automatic repair');
        await new Promise(r => setTimeout(r, 200));
      }
      const candidate = state.candidateEvaluations?.find(x => x.sourceRunId === state.agent.runId);
      assert(candidate?.id, 'No source-bound candidate from the actual run');
      await save(`generation-${generation + 1}.json`, { runId: state.agent.runId, agent: state.agent, candidate, roundFacts: state.roundFacts, frozenContext: state.iterationStats?.roundExperience });
      await request('/api/actions/apply-patch', { method: 'POST', body: { candidate: candidate.id } });
      count.candidateTests++; assert(count.candidateTests <= 2 && !submitted.has(candidate.patchDigest)); submitted.add(candidate.patchDigest);
      const candidateSubmission = await request('/api/actions/start-benchmark', { method: 'POST', body: { purpose: 'candidate', candidate: candidate.id } });
      const candidateTaskId = candidateSubmission.result?.taskId || state.benchmark?.testTaskId;
      assert(candidateTaskId, 'Candidate submission must return its durable queue task identity');
      while (true) {
        const tasks = await observe(), own = tasks.filter(t => t.taskId === candidateTaskId);
        for (const task of own) {
          assert.equal(task.payload?.candidate?.digest, candidate.patchDigest, 'Queue task must retain the submitted candidate digest');
          assert.equal(task.payload?.candidate?.sourceRunId, candidate.sourceRunId, 'Queue task must retain the submitted source run');
        }
        const terminal = own.some(t => ['completed', 'failed', 'cancelled'].includes(t.status) && t.resourceRelease?.confirmed === true);
        // Observe-only projects the original terminal receipt but deliberately
        // defers trusted collection. Give the same existing effectful advance
        // its bounded collection turn before stopping or reading feedback.
        if (terminal && state.benchmark?.experienceCollectionPending !== true) break;
        await request('/api/runtime/advance', { method: 'POST', body: {} }); await new Promise(r => setTimeout(r, 100));
      }
      await save(`feedback-${generation + 1}.json`, { state, experiences: await request(`/api/projects/${projectId}/experiences`) });
      // An explicit subsequent /runs carries mandatory prior facts within the
      // same original Mission/round; it neither settles nor renews that clock.
      // The existing public admission may still refuse it. Use is audited from
      // the next actual context/plan/Diff, never inferred from delivery alone.
      if (!released()) break;
    }
  } catch (error) { failure = { code: error.code || error.name, message: error.message }; }
  let releaseConfirmed = false, recovery = null;
  try {
    if (missionId && !childExit) {
      await request(`/api/missions/${missionId}/stop`, { method: 'POST', body: {}, cleanup: true });
      for (let i = 0; i < 30 && Date.now() < end; i++) {
        const tasks = await observe(true);
        if (released() && tasks.every(t => ['completed', 'failed', 'cancelled'].includes(t.status) && t.resourceRelease?.confirmed === true)) { releaseConfirmed = true; break; }
        await new Promise(r => setTimeout(r, 100));
      }
      if (releaseConfirmed) {
        const before = await request(`/api/projects/${projectId}/experiences`, { cleanup: true });
        const clock = state.missionBudgetStartedAt;
        await closeServer();
        if (Date.now() < end - 15000) {
          await startServer(); await observe(); const after = await request(`/api/projects/${projectId}/experiences`);
          assert.equal(state.missionBudgetStartedAt, clock, 'Restart changed original Mission clock');
          assert.deepEqual(after.experiences, before.experiences, 'Restart changed persisted feedback');
          await observe(); const again = await request(`/api/projects/${projectId}/experiences`);
          assert.deepEqual(again.experiences, after.experiences, 'Recovery duplicated feedback'); recovery = { sameClock: true, sameFeedback: true, idempotentReadback: true };
        }
      }
    }
  } catch (error) { failure ||= { code: error.code || error.name, message: error.message }; }
  await closeServer();
  await save('product-process-log.json', { chunks: streams, processes, exit: childExit });
  await save('result.json', { status: failure ? 'failed_preserved' : 'bounded_execution_observed_not_goal_acceptance', failure,
    authorizationSha256: digest(authRaw), inputsSha256: digest(inputsRaw), sourceFreeze: auth.sourceFreeze, clock: auth.clock, completedAt: new Date().toISOString(),
    counts: count, actualRunIds: [...runIds], missionId, projectId, releaseConfirmed, productExit: childExit, recovery,
    ...(reuse ? { projectReuse: reuse, oldBudgetRestored: false } : {}),
    ...(sharedQueue ? { sharedQueueBinding: { ...sharedQueue, retainedTasks: sharedQueueTasks.map(({ taskId, status }) => ({ taskId, status })), sameQueue: true, oldRuntimeIsolated: true } } : {}),
    ...(resume ? { recoveryOf: resume.priorAuthorization.sha256, inheritedCounts: priorResult.counts, homeRoot, priorResult: resume.priorResult,
      ...(referenceRetry ? { rootAuthorization: referenceRetry.rootAuthorization, additionalReferenceTests: 1, retainedReferenceTaskId } : {}) } : {}),
    actualAdoption: state?.iterationStats?.memoryUse || null, feedback: state?.iterationStats?.experienceCollection || null,
    interfaceBoundary: 'NO_AUTO_LOOP prevents unbudgeted continuation. If ordinary iterate did not settle feedback, its absence remains a real public-interface gap.',
    goalComplete: false, performanceBenefit: 'unknown', stability: 'unknown', causalBenefit: 'unknown', gpu: 0 });
  console.log(JSON.stringify({ status: failure ? 'failed_preserved' : 'bounded_execution_observed_not_goal_acceptance', output, missionId, counts: count, releaseConfirmed }));
  if (failure || !releaseConfirmed) process.exitCode = 1;
}
