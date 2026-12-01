import { createHash, randomUUID } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { mkdir, readFile, rename, rm, writeFile, open, realpath, readdir, lstat } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { quoteCommandArgument, resolvePythonExecutable } from './platform-runtime.mjs';
import { findAcceleratorBackend } from './accelerator-backends.mjs';
import { assertPackagePath } from './execution-package-contract.mjs';
import { completeCorrectness, CORRECTNESS_COVERAGE_SCHEMA } from './correctness-coverage.mjs';
import { assertFixedBaselineBoundary } from './ascend910b-remote/fixed-baseline-boundary.mjs';
import { deriveCpuExecutionProof } from './cpu-execution-evidence.mjs';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const bundledRunner = path.join(rootDir, 'tools', 'local-c500-runner.py');
const sharedGpuRunner = path.join(rootDir, 'tools', 'local-shared-gpu-runner.py');
const runtimeDir = process.env.OPERATOR_RUNTIME_DIR ? path.resolve(process.env.OPERATOR_RUNTIME_DIR) : path.join(rootDir, 'runtime');
const taskRoot = process.env.OPERATOR_LOCAL_C500_DIR ? path.resolve(process.env.OPERATOR_LOCAL_C500_DIR) : path.join(runtimeDir, 'local-c500');
const sharedGpuEnabled = process.env.OPERATOR_TEST_BACKEND === 'local-shared-gpu';
const acceleratorBackend = findAcceleratorBackend(process.env.OPERATOR_TEST_BACKEND);
const packageEnabled = sharedGpuEnabled || Boolean(acceleratorBackend);
const cpuE2eEnabled = process.env.OPERATOR_LOCAL_CPU === '1';
const selectedRunner = acceleratorBackend ? path.join(rootDir, ...acceleratorBackend.runner.split('/')) : sharedGpuEnabled ? sharedGpuRunner
  : cpuE2eEnabled ? path.join(rootDir, 'tools', 'local-cpu-runner.py') : bundledRunner;
const sharedGpuPython = resolvePythonExecutable({ rootDir });
const commandTemplate = process.env.OPERATOR_LOCAL_C500_COMMAND
  || `${quoteCommandArgument(sharedGpuPython)} ${quoteCommandArgument(selectedRunner)}`;
const explicitRunnerCommand = Boolean(process.env.OPERATOR_LOCAL_C500_COMMAND) || sharedGpuEnabled || (cpuE2eEnabled && !packageEnabled);
const mockEnabled = process.env.OPERATOR_LOCAL_C500_MOCK === '1';
const hardwareDisabled = process.env.OPERATOR_HARDWARE_DISABLED === '1';
const simulationEnabled = process.env.OPERATOR_LOCAL_C500_SIMULATION === '1';
const trustedCpuEnabled = cpuE2eEnabled && !packageEnabled && !mockEnabled && !simulationEnabled
  && !process.env.OPERATOR_LOCAL_C500_COMMAND && process.env.OPERATOR_TEST_BACKEND === 'local-c500';
const mockScenario = process.env.OPERATOR_LOCAL_C500_MOCK_SCENARIO || '';
const iterativeMlaScenario = mockScenario === 'mla-three-round';
const isScriptedSequenceTask = (task) => iterativeMlaScenario
  || Boolean(task?.payload?.baselineSource?.profileId)
  || Boolean(task?.payload?.baselineMaterialization?.source?.profileId)
  || Boolean(task?.payload?.baselineSource?.repository && String(task.payload.baselineSource.repository).startsWith('operator-profile:'));
const mockLedgerPath = path.join(taskRoot, 'mock-sequence-ledger.json');
const referenceCacheRoot = path.join(taskRoot, 'reference-cache');
const ownerId = randomUUID();
let fixedBaselineBoundary = null;
const activeExecutions = new Map();
const taskWriteChains = new Map();
const terminalTaskStatuses = new Set(['completed', 'failed', 'cancelled']);
const now = () => new Date().toISOString();
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const release = (confirmed, status, reason, deadline = null, nextAction = null) => ({ confirmed, status, reason, deadline, nextAction });
const taskDirFor = (taskId) => {
  if (!/^local_c500_[a-zA-Z0-9]+$/.test(taskId)) throw Object.assign(new Error('Invalid local task ID.'), { code: 'LOCAL_C500_TASK_NOT_FOUND', status: 404 });
  return path.join(taskRoot, taskId);
};
const controlDirFor = taskId => fixedBaselineBoundary ? path.join(taskRoot, 'control', taskId) : taskDirFor(taskId);
const controlArtifact = name => ['task.json','metadata.lock','runner-supervisor.mjs','runner.stdout.log','runner.stderr.log'].includes(name)
  || /^(execution-|cancel-request|ascend-)/.test(name);
const artifactPath = (taskId, name) => path.join(fixedBaselineBoundary && controlArtifact(name) ? controlDirFor(taskId) : taskDirFor(taskId), name);
const taskPath = (taskId) => artifactPath(taskId, 'task.json');
const runPyPath = (taskId) => artifactPath(taskId, 'run.py');
const oracleRunPyPath = (taskId) => artifactPath(taskId, 'oracle.py');
const resultPath = (taskId) => artifactPath(taskId, 'result.json');
const correctnessPath = (taskId) => artifactPath(taskId, 'correctness.json');
const runnerStatusPath = (taskId) => artifactPath(taskId, 'runner-status.json');
const fail = (message, code, status = 400) => Object.assign(new Error(message), { code, status });
const isTerminal = (task) => terminalTaskStatuses.has(task.status) && task.resourceRelease?.confirmed === true;
const processAlive = (pid) => {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try { process.kill(pid, 0); return true; } catch (error) { return error.code === 'EPERM'; }
};
// Self-contained so the task-owned supervisor uses the same injected-port
// observer as the deterministic CPU checks, without importing Runtime state.
export function createPosixGroupReleaseObserver({ probeGroup, readGroupMembers }) {
  if (typeof probeGroup !== 'function' || typeof readGroupMembers !== 'function') {
    throw new TypeError('POSIX process-group probe and census ports required.');
  }
  const observe = () => {
    try { probeGroup(); }
    catch (error) { return error?.code === 'ESRCH'; }
    let members;
    try { members = readGroupMembers(); } catch { return false; }
    if (!Array.isArray(members)) return false;
    if (members.length > 0) return members.every(member => member?.state === 'Z');
    // The group can disappear between kill(0) and the /proc census. Empty
    // rows alone are not proof: reconcile them against a fresh kernel probe.
    try { probeGroup(); return false; }
    catch (error) { return error?.code === 'ESRCH'; }
  };
  return Object.freeze({ observe });
}
const readJson = async (filename) => {
  try { return JSON.parse(await readFile(filename, 'utf8')); }
  catch (error) { if (error.code === 'ENOENT') return null; throw error; }
};
const atomicJson = async (filename, value) => {
  const temporary = filename + '.' + process.pid + '.' + randomUUID() + '.tmp';
  try {
    await writeFile(temporary, JSON.stringify(value, null, 2) + '\n', 'utf8');
    // A restarted supervisor can still have the target opened while the
    // current owner persists a reconciled snapshot. Windows reports that
    // short overlap as EPERM/EBUSY; bounded replacement retries preserve the
    // atomic-write contract without turning a transient handle into a stuck
    // task.
    let replaced = false;
    for (let attempt = 0; attempt < 12 && !replaced; attempt += 1) {
      try {
        await rename(temporary, filename);
        replaced = true;
      } catch (error) {
        if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt === 11) throw error;
        await pause(25 * (attempt + 1));
      }
    }
  } finally { await rm(temporary, { force: true }).catch(() => {}); }
};
const withTaskLock = async (taskId, operation, ioTiming) => {
  ioTiming?.('adapter.metadata-lock');
  const filename = artifactPath(taskId, 'metadata.lock');
  await mkdir(taskDirFor(taskId), { recursive: true });
  if (fixedBaselineBoundary) await mkdir(controlDirFor(taskId), { recursive: true });
  const deadline = Date.now() + 2_000;
  while (true) {
    try { await writeFile(filename, process.pid + ' ' + ownerId, { flag: 'wx' }); break; }
    catch (error) {
      // Windows may temporarily deny exclusive creation while a previous lock
      // handle is closing. No successful wx means no ownership or lock removal.
      if (process.platform === 'win32' && ['EPERM', 'EBUSY'].includes(error.code)) {
        if (Date.now() >= deadline) throw fail('Local task metadata is busy.', 'LOCAL_C500_TASK_BUSY', 409);
        await pause(Math.min(10, deadline - Date.now()));
        if (Date.now() >= deadline) throw fail('Local task metadata is busy.', 'LOCAL_C500_TASK_BUSY', 409);
        continue;
      }
      if (error.code !== 'EEXIST') throw error;
      let owner;
      try { owner = await readFile(filename, 'utf8'); } catch (readError) {
        if (readError.code === 'ENOENT') continue;
        if (process.platform === 'win32' && ['EPERM', 'EBUSY'].includes(readError.code)) {
          if (Date.now() >= deadline) throw fail('Local task metadata is busy.', 'LOCAL_C500_TASK_BUSY', 409);
          await pause(Math.min(10, deadline - Date.now()));
          if (Date.now() >= deadline) throw fail('Local task metadata is busy.', 'LOCAL_C500_TASK_BUSY', 409);
          continue;
        }
        throw readError;
      }
      const ownerPid = Number(owner.split(' ')[0]);
      if (Number.isInteger(ownerPid) && ownerPid > 0 && !processAlive(ownerPid)) { await rm(filename, { force: true }); continue; }
      if (Date.now() >= deadline) throw fail('Local task metadata is busy.', 'LOCAL_C500_TASK_BUSY', 409);
      await pause(10);
    }
  }
  try { return await operation(); } finally { await rm(filename, { force: true }); }
};

export const reconcileLocalTaskSnapshot = (stored, incoming) => {
  if (!stored) return incoming;
  if (isTerminal(stored)) return stored;
  if (isTerminal(incoming)) return { ...incoming, cancelRequested: stored.cancelRequested || incoming.cancelRequested };
  return {
    ...incoming, cancelRequested: stored.cancelRequested || incoming.cancelRequested,
    cancelReason: stored.cancelReason || incoming.cancelReason,
    status: stored.cancelRequested && incoming.status !== 'quarantined' ? 'cancel_requested' : incoming.status,
    progress: Math.max(Number(stored.progress || 0), Number(incoming.progress || 0)),
    logs: (stored.logs || []).length > (incoming.logs || []).length ? stored.logs : incoming.logs,
  };
};
const loadTask = async (taskId, ioTiming) => {
  ioTiming?.('adapter.task-read');
  const task = await readJson(taskPath(taskId));
  if (!task) throw fail('Local C550 task not found: ' + taskId, 'LOCAL_C500_TASK_NOT_FOUND', 404);
  return task;
};
const saveTask = async (task, ioTiming) => {
  ioTiming?.('adapter.previous-write');
  const snapshot = structuredClone(task);
  const previous = taskWriteChains.get(task.taskId) || Promise.resolve();
  const current = previous.catch(() => {}).then(() => withTaskLock(task.taskId, async () => {
    ioTiming?.('adapter.stored-task-read');
    const stored = await readJson(taskPath(task.taskId));
    const persisted = reconcileLocalTaskSnapshot(stored, snapshot);
    // Polls with no new progress or receipt do not need another atomic replace.
    // Keep the same lock/read/reconciliation so a concurrent terminal outcome or
    // cancellation still wins; this is not an in-memory metadata cache.
    // Compare serialized content: reconciliation may retain optional undefined
    // keys which JSON correctly omits from the durable document.
    if (JSON.stringify(stored) !== JSON.stringify(persisted)) {
      ioTiming?.('adapter.atomic-task-write');
      await atomicJson(taskPath(task.taskId), persisted);
    }
    return persisted;
  }, ioTiming));
  taskWriteChains.set(task.taskId, current);
  current.finally(() => { if (taskWriteChains.get(task.taskId) === current) taskWriteChains.delete(task.taskId); }).catch(() => {});
  return current;
};
// Only adapter-owned original files are read. Worker/HTTP verification flags
// cannot replace the retained input or the original process receipts.
const readCpuRegularFile = async filename => {
  const before = await lstat(filename);
  if (!before.isFile() || before.isSymbolicLink() || before.nlink !== 1) throw fail('CPU evidence requires regular, unlinked files.', 'CPU_EXECUTION_EVIDENCE_UNVERIFIED', 409);
  const handle = await open(filename, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0));
  try {
    const info = await handle.stat();
    if (!info.isFile() || info.nlink !== 1 || info.dev !== before.dev || info.ino !== before.ino) throw fail('CPU evidence file changed during inspection.', 'CPU_EXECUTION_EVIDENCE_UNVERIFIED', 409);
    return await handle.readFile();
  } finally { await handle.close(); }
};
const readCpuExecutionProof = async task => {
  if (!trustedCpuEnabled) return { verified: false, code: 'CPU_EXECUTION_EVIDENCE_UNAVAILABLE' };
  try {
    const read = name => readCpuRegularFile(artifactPath(task.taskId, name));
    const json = async name => JSON.parse((await read(name)).toString('utf8'));
    const [inputBytes, rawResult, config, claim, receipt, runnerBytes] = await Promise.all([
      read('execution-input-task.json'), json('result.json'), json('execution-config.json'),
      json('execution-claim.json'), json('execution-exit.json'), readCpuRegularFile(selectedRunner),
    ]);
    const files = {};
    for (const [name, expected] of Object.entries({ 'run.py': task.payload?.runPy, 'oracle.py': task.payload?.oracleRunPy, ...task.payload?.implementationFiles })) {
      assertPackagePath(name);
      const actual = await read(name);
      if (typeof expected !== 'string' || !actual.equals(Buffer.from(expected, 'utf8'))) throw fail('CPU source differs from the frozen submission.', 'CPU_EXECUTION_EVIDENCE_UNVERIFIED', 409);
      files[name] = { digest: runPyDigestFor(actual), size: actual.length };
    }
    return deriveCpuExecutionProof({ task, originalTask: JSON.parse(inputBytes.toString('utf8')), inputDigest: runPyDigestFor(inputBytes),
      rawResult, config, claim, receipt, files, runnerDigest: runPyDigestFor(runnerBytes), expectedArgv: [sharedGpuPython, selectedRunner] });
  } catch {
    return { verified: false, code: 'CPU_EXECUTION_EVIDENCE_UNVERIFIED' };
  }
};
const taskView = (task) => structuredClone({
  taskId: task.taskId, status: task.status, progress: task.progress || 0,
  submittedAt: task.submittedAt, startedAt: task.startedAt || null, completedAt: task.completedAt || null,
  durationMs: task.durationMs || 0, logs: task.logs || [], result: task.result || null, error: task.error || null,
  requestId: task.payload?.requestId, deadlineAt: task.deadlineAt,
  cancelRequested: task.cancelRequested === true, cancelReason: task.cancelReason || null,
  executionClaim: task.executionClaim || null,
  resourceRelease: task.resourceRelease || release(false, 'quarantined', 'Legacy task has no release confirmation.', task.deadlineAt, 'Inspect the execution owner and artifacts.'),
});
const taskIdFor = (requestId, missionId) => 'local_c500_' + createHash('sha256').update(JSON.stringify([missionId || null, requestId])).digest('hex').slice(0, 32).toUpperCase();
const assertRequest = (task, payload) => {
  const submitted = structuredClone(task.submissionPayload || task.payload);
  // The test tool adds this trusted transport field after the queue freezes its
  // request. It must not make read-only lost-response reconciliation conflict.
  if (submitted?.packageDigest && payload && !Object.hasOwn(payload, 'preparedArtifactDigest')) delete submitted.preparedArtifactDigest;
  if (payload && !isDeepStrictEqual(submitted, JSON.parse(JSON.stringify(payload)))) {
    throw fail('Local task request ID is already bound to different content.', 'OPERATOR_TEST_REQUEST_CONFLICT', 409);
  }
};


const renderCommand = (template, task) => template
  .replaceAll('{taskId}', task.taskId).replaceAll('{taskDir}', taskDirFor(task.taskId))
  .replaceAll('{runPy}', runPyPath(task.taskId)).replaceAll('{resultJson}', resultPath(task.taskId))
  .replaceAll('{purpose}', task.purpose || 'candidate');

// All failed dedicated executions cross this boundary. Reported codes, text and
// roles are diagnostics, never authority to skip qualification or assign blame.
const boundCorrectnessFailures = new WeakSet();
const readBoundCorrectnessFailure = async (task, result) => {
  try {
    const correctness = await readJson(correctnessPath(task.taskId));
    const status = await readJson(runnerStatusPath(task.taskId));
    const config = await readJson(artifactPath(task.taskId, 'execution-config.json'));
    const payload = task.payload, coverage = correctness?.coverage, cases = correctness?.caseResults;
    const total = task.matrix?.correctnessCases, executed = correctness?.executedCases, passed = correctness?.passedCases;
    const failure = correctness?.failure, last = cases?.at(-1);
    const runtime = acceleratorBackend?.id === 'local-ascend910b' ? 'ascend910b-runner/v1' : 'metax-c500-runner/v1';
    if (!acceleratorBackend || result?.status !== 'failed' || result.inputIntegrity?.status === 'failed'
      || !isDeepStrictEqual(config?.argv, [sharedGpuPython, selectedRunner]) || status?.stage !== 'correctness_failed'
      || result.environment?.runtime !== runtime || result.environment?.candidateDigest !== payload?.candidate?.digest
      || !isDeepStrictEqual(task.matrix, payload?.matrix) || !isDeepStrictEqual(result.correctness, correctness)
      || !payload?.oracleRunPy || !payload?.runPy) return null;
    // These bindings come from the admitted, frozen task, not an error's role.
    for (const key of ['packageDigest', 'admissionId', 'preparedArtifactDigest', 'acceptanceDigest', 'environmentDigest'])
      if (!payload[key] || result.executionPackage?.[key] !== payload[key]) return null;
    for (const [filename, expected] of [[runPyPath(task.taskId), payload.runPy], [oracleRunPyPath(task.taskId), payload.oracleRunPy]])
      if (!(await readFile(filename)).equals(Buffer.from(expected, 'utf8'))) return null;
    if (!Number.isSafeInteger(total) || total < 1 || correctness.status !== 'failed' || correctness.passed !== false
      || correctness.total !== total || !Number.isSafeInteger(executed) || executed < 1 || executed > total || passed !== executed - 1
      || coverage?.schemaVersion !== CORRECTNESS_COVERAGE_SCHEMA || coverage.requiredCases !== total || coverage.plannedCases !== total
      || coverage.executedCases !== executed || coverage.passedCases !== passed || coverage.skippedCases !== total - executed
      || coverage.complete !== false || !['prefix_failed', 'suffix_failed'].includes(coverage.skippedReason)
      || !Array.isArray(cases) || cases.length !== executed || !cases.slice(0, -1).every(item => item.passed === true)
      || last?.passed !== false || !last.case || correctness.failedCase !== executed || correctness.failedCaseName !== last.case
      || !['OPERATOR_CORRECTNESS_MISMATCH', 'OPERATOR_CANDIDATE_EXCEPTION'].includes(failure?.code)
      || !isDeepStrictEqual(last.failure, failure) || failure.details?.case !== last.case || failure.details?.caseIndex !== executed) return null;
    const observed = { code: failure.code, message: String(failure.message).slice(0,2000), role: 'candidate', phase: 'correctness',
      category: 'validation', retryable: false, infrastructureVerified: false, correctnessVerified: true,
      source: 'local-accelerator-execution', correctness: structuredClone(correctness),
      details: { case: last.case, caseIndex: executed, category: correctness.failedCaseCategory } };
    boundCorrectnessFailures.add(observed);
    return observed;
  } catch { return null; } // Missing, inconsistent or unreadable proof remains unobserved.
};

const readBoundScreenedResult = async (task, result) => {
  try {
    const payload = task.payload, matrix = task.matrix, recipe = matrix?.testSpec?.funnel;
    const light = recipe?.lightPerformance, funnel = result?.funnel, observed = funnel?.lightPerformance;
    const declaredPrefix = matrix?.testSpec?.correctness?.prefix;
    const prefix = Array.isArray(declaredPrefix) ? [...new Set(declaredPrefix.map(name => name.trim()))] : [];
    const correctness = result?.correctness, coverage = correctness?.coverage, total = matrix?.correctnessCases;
    const [sidecar, progress, config, candidate, oracle, privateBytes, measurementExecution] = await Promise.all([
      readJson(correctnessPath(task.taskId)), readJson(runnerStatusPath(task.taskId)),
      readJson(artifactPath(task.taskId, 'execution-config.json')),
      readFile(runPyPath(task.taskId)), readFile(oracleRunPyPath(task.taskId)),
      readFile(path.join(taskDirFor(task.taskId), 'measurement-phase', 'result.json')),
      readJson(path.join(taskDirFor(task.taskId), 'measurement-phase', 'execution.json')),
    ]);
    const digest = bytes => 'sha256:' + createHash('sha256').update(bytes).digest('hex');
    const privateResult = JSON.parse(privateBytes.toString('utf8'));
    const declared = value => typeof value === 'string' && value.trim() ? value.trim() : null;
    const expectedBinding = { candidateSourceDigest: digest(candidate), oracleDigest: digest(oracle),
      binding: { candidateDigest: declared(task.candidate?.digest), runId: declared(payload?.requestId), taskId: task.taskId,
        sourceRunId: declared(task.candidate?.sourceRunId),
        semanticDigest: declared(task.semanticSnapshot?.digest) || declared(task.semanticBinding?.semanticDigest || payload?.semanticBinding?.semanticDigest) },
      benchmarkEntrypoints: { candidate: 'run', reference: 'run', sharedInputs: true } };
    if (acceleratorBackend?.id !== 'local-metax-c500' || task.purpose !== 'candidate' || payload?.purpose !== 'candidate'
      || !isDeepStrictEqual(config?.argv, [sharedGpuPython, selectedRunner]) || progress?.stage !== 'screened_out'
      || result?.schemaVersion !== 'operator-studio.metax-c500-result/v1' || result.status !== 'screened_out'
      || result.environment?.runtime !== 'metax-c500-runner/v1' || result.environment?.candidateDigest !== payload.candidate?.digest
      || result.publishable !== false || result.error !== null || !Array.isArray(result.benchmark) || result.benchmark.length
      || !isDeepStrictEqual(matrix, payload.matrix) || !candidate.equals(Buffer.from(payload.runPy, 'utf8'))
      || !oracle.equals(Buffer.from(payload.oracleRunPy, 'utf8')) || !isDeepStrictEqual(result.measurementBinding, expectedBinding)
      || measurementExecution?.exitCode !== 0 || measurementExecution?.timedOut !== false
      || measurementExecution?.resourceRelease?.confirmed !== true
      || !isDeepStrictEqual(result.measurementProcess, { ...measurementExecution,
        resultPath: path.join(taskDirFor(task.taskId), 'measurement-phase', 'result.json'), torchReleasedBeforeDiagnostics: true })
      || !isDeepStrictEqual(sidecar, correctness) || privateResult.status !== 'screened_out'
      || !isDeepStrictEqual(privateResult.correctness, correctness) || !isDeepStrictEqual(privateResult.funnel, funnel)
      || !isDeepStrictEqual(privateResult.measurementBinding, expectedBinding)) return false;
    for (const key of ['packageDigest', 'admissionId', 'preparedArtifactDigest', 'acceptanceDigest', 'environmentDigest'])
      if (!payload[key] || result.executionPackage?.[key] !== payload[key] || privateResult.executionPackage?.[key] !== payload[key]) return false;
    if (recipe?.schemaVersion !== 'operator-studio.test-funnel/v1' || funnel?.schemaVersion !== recipe.schemaVersion
      || funnel.decision !== 'screened_out' || funnel.advisoryOnly !== true || funnel.publishable !== false
      || !Number.isSafeInteger(total) || !prefix.length || prefix.length >= total
      || !isDeepStrictEqual(funnel.quickCorrectness?.caseNames, prefix) || funnel.quickCorrectness?.executedCases !== prefix.length
      || correctness.status !== 'partial' || correctness.passed !== false || correctness.failure !== null || correctness.error !== null
      || correctness.failedCase !== null || correctness.failedCaseName !== null || correctness.total !== total
      || correctness.executedCases !== prefix.length || correctness.passedCases !== prefix.length
      || !isDeepStrictEqual(correctness.caseResults?.map(row => row.case), prefix)
      || !correctness.caseResults.every(row => row.passed === true)
      || coverage?.schemaVersion !== CORRECTNESS_COVERAGE_SCHEMA || coverage.requiredCases !== total || coverage.plannedCases !== total
      || coverage.executedCases !== prefix.length || coverage.passedCases !== prefix.length || coverage.skippedCases !== total - prefix.length
      || coverage.complete !== false || coverage.skippedReason !== 'funnel_screened_out'
      || !isDeepStrictEqual(coverage.prefix?.names, prefix) || coverage.prefix?.passed !== true) return false;
    if (!Array.isArray(light?.profiles) || !light.profiles.length || new Set(light.profiles).size !== light.profiles.length
      || !light.profiles.every(name => matrix.testSpec.benchmark?.requiredProfiles?.includes(name))
      || !Number.isSafeInteger(light.warmup) || light.warmup < 0 || light.warmup > matrix.warmup
      || !Number.isSafeInteger(light.repeats) || light.repeats < 1 || light.repeats > matrix.repeats
      || !Number.isFinite(light.maxCandidateOverReference) || light.maxCandidateOverReference <= 1
      || !['warmup', 'repeats', 'maxCandidateOverReference'].every(key => observed?.[key] === light[key])
      || !isDeepStrictEqual(observed?.profiles?.map(row => row.profile), light.profiles)
      || !observed.profiles.every(row => row.stable === true && row.overThreshold === true
        && Array.isArray(row.candidateOverReference) && row.candidateOverReference.length === 2
        && row.candidateOverReference.every(value => Number.isFinite(value) && value > light.maxCandidateOverReference))) return false;
    const artifact = { path: 'measurement-phase/result.json', sha256: digest(privateBytes) };
    for (const [key, scope, status, batches, samples] of [
      ['screeningSamples', 'screening-only-not-gate', 'complete', light.profiles.length * 4, light.profiles.length * 4 * light.repeats],
      ['measurementSamples', 'observation-only-not-gate', 'not_run', 0, 0],
    ]) {
      const summary = result[key], raw = privateResult[key];
      if (summary?.scope !== scope || summary.advisoryOnly !== true || summary.publishable !== false || summary.status !== status
        || summary.batchCount !== batches || summary.sampleCount !== samples || !isDeepStrictEqual(summary.artifact, artifact)
        || raw?.scope !== scope || raw.status !== status || raw.advisoryOnly !== true || raw.publishable !== false
        || raw.taskId !== task.taskId || !isDeepStrictEqual(raw.binding, expectedBinding)
        || !isDeepStrictEqual(raw.semanticBinding, payload.semanticBinding ?? null)
        || !isDeepStrictEqual(raw.executionPackage, result.executionPackage)
        || !Array.isArray(raw.batches) || raw.batches.length !== batches) return false;
    }
    return true;
  } catch { return false; } // Missing or changed frozen evidence never becomes a screen decision.
};

export const verifyAcceleratorExecutionFailure = async (error, inspectEnvironmentFailure, correctnessFailure = null) => {
  if (typeof inspectEnvironmentFailure !== 'function') throw new TypeError('Independent target qualification port required.');
  const reported = Object.fromEntries(['code', 'message', 'role', 'phase', 'category'].filter(key => error?.[key] != null)
    .map(key => [key, String(error[key]).slice(0, key === 'message' ? 2000 : 128)]));
  if (boundCorrectnessFailures.has(correctnessFailure)) return { ...correctnessFailure,
    details: { ...correctnessFailure.details, reported, nextAction: '修复已执行失败用例，保留本轮正确性覆盖及原预算。' } };
  let verified, qualificationError;
  try { verified = await inspectEnvironmentFailure(); }
  catch (cause) { qualificationError = { code: String(cause?.code || 'UNKNOWN').slice(0,128), message: String(cause?.message || cause).slice(0,2000) }; }
  // Present health says nothing about the historical execution or correctness.
  if (!verified) return { code: 'ACCELERATOR_EXECUTION_UNOBSERVED', category: 'unobserved', role: 'backend', phase: 'execution',
    retryable: false, infrastructureVerified: false, source: 'local-accelerator-execution',
    message: `候选正确性未观测，保留当前候选并显式重试。原始诊断：${reported.message || reported.code || '执行失败'}`,
    details: { reported, ...(qualificationError ? { qualificationError } : {}),
      nextAction: '保留当前候选；本次执行缺少可信正确性证据。检查原始执行诊断后显式重试同一候选，不启动模型修复，不重置原预算。' } };
  return { ...verified, category: 'environment', role: 'backend', phase: 'probe', retryable: false,
    infrastructureVerified: true, source: 'local-accelerator-execution',
    details: { ...(verified.details || {}), reported,
      nextAction: '保留当前候选；目标设备资格未通过，检查受控环境后显式重试。未观测算子正确性，不启动模型修复，不重置原预算。' } };
};

const diagnosticReleaseVeto = (task, parsed = null) => {
  if (acceleratorBackend?.id !== 'local-metax-c500') return null;
  const blockedDiagnostics = ['tracer', 'profiler'].filter(kind => parsed?.[kind]?.code === 'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED'
    || parsed?.[kind]?.artifacts?.resourceRelease?.confirmed === false);
  const formalReleaseBlocked = parsed?.error?.code === 'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED';
  const priorDiagnosticBlock = task.error?.code === 'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED';
  if (!blockedDiagnostics.length && !formalReleaseBlocked && !priorDiagnosticBlock) return null;
  const error = priorDiagnosticBlock ? task.error : {
    code: 'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED', category: 'timeout', phase: formalReleaseBlocked ? 'execution' : 'diagnostics', role: 'backend', retryable: false,
    message: formalReleaseBlocked
      ? 'C500 formal execution subprocess release is unconfirmed; the execution lane remains occupied.'
      : 'C500 diagnostic subprocess release is unconfirmed; the execution lane remains occupied.',
    details: { tools: blockedDiagnostics, ...(formalReleaseBlocked ? { stage: 'formal-execution' } : {}) },
  };
  return { ...task, status: 'quarantined', result: priorDiagnosticBlock && task.result ? task.result : parsed || task.result || null, error,
    resourceRelease: release(false, 'quarantined', error.message, task.deadlineAt,
      'Reconcile the original C500 subprocess ownership; parent process-group exit cannot release this task.') };
};

// A late physical-release observation never rewrites the original failed exit.
// Only the adapter reads /proc; HTTP callers cannot supply this proof.
const observeLateLinuxCancellationRelease = async claim => {
  const startedAt = now();
  const absent = pid => { try { process.kill(pid, 0); return false; } catch (error) { return error.code === 'ESRCH'; } };
  try {
    const bootId = (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim();
    if (claim.bootId && claim.bootId !== bootId) return null;
    if (![claim.pid, claim.supervisorPid, -claim.processGroupId].every(absent)) return null;
    for (const name of (await readdir('/proc')).filter(name => /^\d+$/.test(name))) {
      let stat;
      try { stat = await readFile('/proc/' + name + '/stat', 'utf8'); }
      catch (error) { if (['ENOENT', 'ESRCH'].includes(error.code)) continue; throw error; }
      const fields = stat.slice(stat.lastIndexOf(')') + 2).trim().split(/\s+/);
      if (fields.length < 20 || !/^[0-9]+$/.test(fields[19])) return null;
      if (Number(fields[2]) === claim.processGroupId || Number(fields[3]) === claim.sessionId
        || [claim.pid, claim.supervisorPid].includes(Number(name))) return null;
    }
    if ((await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim() !== bootId
      || ![claim.pid, claim.supervisorPid, -claim.processGroupId].every(absent)) return null;
    return { startedAt, observedAt: now(), bootId, processGroupId: claim.processGroupId,
      sessionId: claim.sessionId, groupProbe: 'ESRCH', groupMembers: 0, sessionMembers: 0,
      runnerPid: claim.pid, supervisorPid: claim.supervisorPid, originalBootId: claim.bootId || null,
      originalRunnerStartTicks: claim.startTicks || null, originalSupervisorStartTicks: claim.supervisorStartTicks || null };
  } catch { return null; } // Unknown kernel/census reads retain the original quarantine.
};
const recoverLateLinuxCancellationRelease = async taskId => {
  if (process.platform !== 'linux' || fixedBaselineBoundary) return null;
  return withTaskLock(taskId, async () => {
    const names = { task: 'task.json', claim: 'execution-claim.json', exit: 'execution-exit.json', cancel: 'cancel-request.json' };
    const bytes = {}, docs = {};
    for (const [role, name] of Object.entries(names)) {
      try { bytes[role] = await readFile(artifactPath(taskId, name)); }
      catch (error) { if (error.code === 'ENOENT') return null; throw error; }
      docs[role] = JSON.parse(bytes[role]);
    }
    const { task, claim, exit, cancel } = docs;
    if (isTerminal(task)) return task;
    if (task.taskId !== taskId || task.cancelRequested !== true || task.resourceRelease?.confirmed !== false
      || task.error?.code === 'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED'
      || claim.platform !== 'linux' || exit.platform !== 'linux' || !claim.ownerId || claim.ownerId !== exit.ownerId
      || !isDeepStrictEqual(task.executionClaim, claim) || claim.executionBoundary
      || !['pid', 'supervisorPid', 'processGroupId', 'sessionId'].every(key => Number.isSafeInteger(claim[key]) && claim[key] > 0 && claim[key] === exit[key])
      || claim.pid !== claim.processGroupId || claim.pid !== claim.sessionId || claim.pid === claim.supervisorPid
      || exit.closed !== true || exit.cancelled !== true || exit.resourceRelease?.confirmed !== false
      || !cancel.nonce || cancel.reason !== exit.cancelReason || cancel.reason !== task.cancelReason
      || !Number.isFinite(Date.parse(cancel.requestedAt)) || !Number.isFinite(Date.parse(cancel.deadlineAt))
      || exit.resourceRelease.deadline !== task.deadlineAt) return null;
    const observation = await observeLateLinuxCancellationRelease(claim);
    if (!observation || Date.parse(observation.observedAt) <= Date.parse(cancel.deadlineAt)) return null;
    const originalSha256 = Object.fromEntries(Object.entries(bytes).map(([role, raw]) => [role, createHash('sha256').update(raw).digest('hex')]));
    const receiptPath = artifactPath(taskId, 'execution-late-release.json');
    const prior = await readJson(receiptPath);
    if (prior && (prior.schemaVersion !== 'operator-studio.local-c500-late-release/v1'
      || prior.taskId !== taskId || !isDeepStrictEqual(prior.originalSha256, originalSha256))) return null;
    const proof = prior || { schemaVersion: 'operator-studio.local-c500-late-release/v1', taskId,
      requestId: task.payload?.requestId || null, missionId: task.payload?.missionId || null,
      originalSha256, originalDeadlineAt: task.deadlineAt,
      currentCancelRequest: cancel, cancellationDeadlineSource: 'current-cancel-file-not-first-cancellation', firstCancellationDeadlineAt: null,
      originalCancellationRelease: 'unconfirmed', scope: 'current-physical-release-only',
      originalError: task.error || null, originalStatus: task.status, observation };
    if (!prior) await writeFile(receiptPath, JSON.stringify(proof, null, 2) + '\n', { flag: 'wx' });
    const recovered = { ...task, status: exit.cancelReason === 'task_deadline' ? 'failed' : 'cancelled',
      completedAt: proof.observation.observedAt,
      resourceRelease: { ...release(true, 'confirmed', 'Original cancelled group/session is absent at a later observation; original cancellation release remains unconfirmed.', task.deadlineAt), proof } };
    await atomicJson(taskPath(taskId), recovered);
    return recovered;
  });
};

const refreshTask = async (taskId, inspectEnvironmentFailure = null, ioTiming) => {
  let task = await loadTask(taskId, ioTiming);
  if (isTerminal(task)) return task;
  ioTiming?.('adapter.claim-read');
  const claim = await readJson(artifactPath(taskId, 'execution-claim.json'));
  let changed = false;
  if (claim && !isDeepStrictEqual(task.executionClaim, claim)) { task.executionClaim = claim; changed = true; }
  ioTiming?.('adapter.exit-read');
  const receipt = await readJson(artifactPath(taskId, 'execution-exit.json'));
  if (receipt) {
    if (receipt.ownerId !== claim?.ownerId) {
      task.status = 'quarantined';
      task.error = { code: 'LOCAL_C500_EXIT_RECEIPT_INVALID', category: 'internal', phase: 'recovery', retryable: false, message: 'Execution receipt does not match the durable owner claim.' };
      task.resourceRelease = release(false, 'quarantined', task.error.message, task.deadlineAt, 'Inspect claim and receipt; do not relaunch.');
      return saveTask(task, ioTiming);
    }
    if (claim?.executionBoundary && !isDeepStrictEqual(receipt.executionBoundary, claim.executionBoundary)) {
      task.status = 'quarantined';
      task.error = { code: 'APPCONTAINER_EVIDENCE_INVALID', category: 'internal', phase: 'recovery', retryable: false,
        message: 'Execution boundary receipt differs from the durable claim.' };
      task.resourceRelease = release(false, 'quarantined', task.error.message, task.deadlineAt, 'Inspect the original execution receipts.');
      return saveTask(task, ioTiming);
    }
    let parsed, resultError;
    ioTiming?.('adapter.result-read');
    try { parsed = await readJson(resultPath(taskId)); } catch (error) { resultError = error; }
    ioTiming?.('adapter.result-validation');
    // A group-exit receipt cannot prove that a diagnostic helper with an
    // explicitly unconfirmed release ended. This is a negative veto only;
    // successful tool metadata never substitutes for the supervisor receipt.
    const diagnosticBlock = diagnosticReleaseVeto(task, parsed);
    if (diagnosticBlock) return saveTask(diagnosticBlock, ioTiming);
    task.resourceRelease = receipt.resourceRelease;
    if (!receipt.resourceRelease?.confirmed) {
      ioTiming?.('adapter.release-recovery');
      const recovered = await recoverLateLinuxCancellationRelease(taskId);
      if (recovered) return recovered;
      task.status = 'quarantined';
      task.error = { code: 'LOCAL_C500_RESOURCE_RELEASE_UNCONFIRMED', category: 'timeout', phase: 'cancel', retryable: false, message: receipt.resourceRelease?.reason || 'Process release is unconfirmed.' };
      return saveTask(task, ioTiming);
    }
    if (receipt.cancelled) {
      task.status = receipt.cancelReason === 'task_deadline' ? 'failed' : 'cancelled';
      task.error = task.status === 'failed'
        ? { code: 'LOCAL_C500_TASK_DEADLINE', category: 'timeout', phase: 'execution', role: 'backend', retryable: false, message: 'Task exceeded its total deadline; process tree exit is confirmed.' }
        : null;
    } else if (parsed?.status === 'failed' || receipt.exitCode !== 0) {
      let correctness = parsed?.correctness || null;
      ioTiming?.('adapter.correctness-sidecar');
      if (!correctness) { try { correctness = await readJson(correctnessPath(taskId)); } catch { /* preserve the primary failure */ } }
      task.status = 'failed';
      task.result = parsed || null;
      task.error = {
        ...(parsed?.error || correctness?.failure || {}),
        code: parsed?.error?.code || correctness?.failure?.code || 'LOCAL_C500_RUNNER_FAILED',
        message: parsed?.error?.message || correctness?.failure?.message || receipt.stderr || receipt.stdout || 'Local runner exited unsuccessfully.',
        ...(correctness ? { correctness } : {}),
      };
      if (acceleratorBackend && task.purpose !== 'analysis') {
        // Cancellation refresh does not start a potentially longer qualification;
        // a racing failure still gets the unobserved outcome, never raw authority.
        const inspect = inspectEnvironmentFailure || (async () => { throw Object.assign(new Error('Qualification deferred during cancellation.'), { code: 'ACCELERATOR_QUALIFICATION_DEFERRED' }); });
        ioTiming?.('adapter.correctness-binding');
        const correctnessFailure = await readBoundCorrectnessFailure(task, parsed);
        ioTiming?.('adapter.failure-qualification');
        task.error = await verifyAcceleratorExecutionFailure(task.error, inspect, correctnessFailure);
        if (task.result?.error) task.result.error = structuredClone(task.error);
      }
    } else if (parsed?.status === 'screened_out') {
      task.result = parsed;
      ioTiming?.('adapter.screening-binding');
      if (await readBoundScreenedResult(task, parsed)) {
        task.status = 'completed'; task.error = null;
      } else {
        task.status = 'failed';
        task.error = { code: 'LOCAL_C500_SCREENING_RESULT_INVALID', category: 'validation', phase: 'result', role: 'backend', retryable: false,
          message: 'Screening must retain its frozen recipe, passed prefix, source identity, separate observations and confirmed release.' };
      }
    } else if (task.purpose === 'analysis' && (parsed?.analysisOnly !== true || parsed.publishable !== false
      || !Array.isArray(parsed.benchmark) || parsed.benchmark.length !== 0 || parsed.correctness?.status !== 'not_run'
      || !isDeepStrictEqual(parsed.analysisSource, task.payload.analysisSource)
      || parsed.measurementBinding?.candidateSourceDigest !== task.payload.analysisSource?.candidateSourceDigest)) {
      task.status = 'failed'; task.result = parsed || null;
      task.error = { code: 'ANALYSIS_RESULT_INVALID', category: 'validation', phase: 'diagnostics', role: 'backend', retryable: false,
        message: 'Analysis must preserve its source binding and cannot produce correctness or benchmark verdicts.' };
    } else if (resultError || !parsed || !Array.isArray(parsed.benchmark) || !parsed.environment) {
      task.status = 'failed';
      task.error = { code: 'LOCAL_C500_RESULT_INVALID', category: 'validation', phase: 'result', role: 'backend', retryable: false, message: 'Runner must write valid result.json with benchmark[] and environment.' };
    } else {
      task.status = 'completed';
      task.result = parsed;
      task.error = null;
    }
    task.progress = 100;
    task.completedAt = receipt.completedAt || now();
    task.durationMs = Math.max(0, Date.parse(task.completedAt) - Date.parse(task.startedAt || task.submittedAt));
    task.logs = [...(task.logs || []), { sequence: (task.logs || []).length + 1, at: now(), progress: 100,
      message: task.error?.message || (task.status === 'cancelled' ? 'Cancellation confirmed by the process supervisor.' : 'Runner completed with confirmed resource release.') }];
    if (trustedCpuEnabled) {
      ioTiming?.('adapter.cpu-execution-proof');
      const proof = await readCpuExecutionProof(task);
      if (proof.verified === true) task.result = proof.result;
    }
    return saveTask(task, ioTiming);
  }
  // A second client instance in the same Runtime (or a restarted adapter
  // sharing the still-live supervisor) may legitimately observe a claim before
  // its local in-memory execution map is populated. Only quarantine when every
  // recorded owner process is demonstrably gone.
  if (claim && !activeExecutions.has(taskId)
    && !processAlive(claim.supervisorPid) && !processAlive(claim.pid) && !processAlive(claim.ownerPid)) {
    task.status = 'quarantined';
    task.error = { code: 'LOCAL_C500_EXECUTION_OWNER_UNKNOWN', category: 'internal', phase: 'recovery', role: 'backend', retryable: false,
      message: 'Execution was claimed by another owner; no durable exit receipt is available.' };
    task.resourceRelease = release(false, 'quarantined', task.error.message, task.deadlineAt, 'Reconcile the existing supervisor or request cancellation; never spawn this task again.');
    changed = true;
  }
  try {
    ioTiming?.('adapter.progress-read');
    const status = await readJson(runnerStatusPath(taskId));
    if (status && Number(status.progress) > Number(task.progress || 0)) {
      task.progress = Number(status.progress);
      task.logs = [...(task.logs || []), { sequence: (task.logs || []).length + 1, at: now(), progress: task.progress, message: status.message || status.stage || 'Runner progress.' }];
      changed = true;
    }
  } catch { /* partial progress must not mask the process receipt */ }
  return changed ? saveTask(task, ioTiming) : task;
};

const prepareArtifacts = async (task) => {
  if (fixedBaselineBoundary) {
    fixedBaselineBoundary.assertPayload(task.payload);
    await atomicJson(path.join(taskDirFor(task.taskId), 'task.json'), task);
  }
  await writeFile(runPyPath(task.taskId), task.payload.runPy, 'utf8');
  if (task.payload.oracleRunPy) await writeFile(oracleRunPyPath(task.taskId), task.payload.oracleRunPy, 'utf8');
  for (const [filename, content] of Object.entries(task.payload.implementationFiles || {})) {
    await mkdir(path.dirname(artifactPath(task.taskId, filename)), { recursive: true });
    await writeFile(artifactPath(task.taskId, filename), content, 'utf8');
  }
  return { ...task, artifactsReady: true, status: 'waiting' };
};

const startTask = async (task, cancelStepMs, inspectEnvironmentFailure = null, executionEnvironment = null) => {
  if (activeExecutions.has(task.taskId)) return activeExecutions.get(task.taskId).started;
  const execution = { child: null, started: null, promise: null };
  activeExecutions.set(task.taskId, execution);
  execution.started = (async () => {
    const taskId = task.taskId;
    const claim = { schemaVersion: 1, ownerId, ownerPid: process.pid, pid: null, supervisorPid: null,
      platform: process.platform, claimedAt: now() };
    try {
      const current = await withTaskLock(taskId, async () => {
        const stored = await loadTask(taskId);
        if (isTerminal(stored) || stored.cancelRequested) return stored;
        await writeFile(artifactPath(taskId, 'execution-claim.json'), JSON.stringify(claim) + '\n', { flag: 'wx' });
        return null;
      });
      if (current) { activeExecutions.delete(taskId); return current; }
    }
    catch (error) {
      activeExecutions.delete(taskId);
      if (error.code === 'EEXIST') return refreshTask(taskId, inspectEnvironmentFailure);
      throw error;
    }
    task = await loadTask(taskId);
    task = await saveTask({
      ...task, status: task.cancelRequested ? 'cancel_requested' : 'running', startedAt: task.startedAt || now(),
      progress: Math.max(10, task.progress || 0), executionClaim: claim,
      resourceRelease: release(false, 'active', 'Durable execution claim is owned by the local supervisor.', task.deadlineAt, 'Await a matching exit receipt.'),
      logs: [...(task.logs || []), { sequence: (task.logs || []).length + 1, at: now(), progress: 10, message: 'Local backend execution claimed exactly once.' }],
    });
    if (mockEnabled) {
      execution.promise = (async () => {
        try {
          const result = await mockResult(task);
          await atomicJson(resultPath(taskId), result);
          await atomicJson(artifactPath(taskId, 'execution-exit.json'), { ownerId, exitCode: 0, completedAt: now(), resourceRelease: release(true, 'confirmed', 'Mock execution has completed; no hardware process exists.') });
        } catch (error) {
          await atomicJson(resultPath(taskId), { status: 'failed', benchmark: [], environment: { source: 'simulation', liveHardware: false }, error: { code: error.code || 'LOCAL_C500_MOCK_FAILED', message: error.message } });
          await atomicJson(artifactPath(taskId, 'execution-exit.json'), { ownerId, exitCode: 1, completedAt: now(), resourceRelease: release(true, 'confirmed', 'Mock execution failed without owning a hardware process.') });
        }
        return refreshTask(taskId, inspectEnvironmentFailure);
      })().finally(() => activeExecutions.delete(taskId));
      return task;
    }
    if (hardwareDisabled && !explicitRunnerCommand) {
      await atomicJson(resultPath(taskId), { status: 'failed', benchmark: [], environment: { liveHardware: false }, error: { code: 'LOCAL_C500_HARDWARE_DISABLED', message: 'Hardware execution is disabled for this verification run.' } });
      await atomicJson(artifactPath(taskId, 'execution-exit.json'), { ownerId, exitCode: 1, completedAt: now(), resourceRelease: release(true, 'confirmed', 'No process was created.') });
      activeExecutions.delete(taskId);
      return refreshTask(taskId, inspectEnvironmentFailure);
    }
    const ascendBoundary = fixedBaselineBoundary ? await fixedBaselineBoundary.prepare(task, { control:controlDirFor(taskId), work:taskDirFor(taskId) }) : null;
    await writeFile(artifactPath(taskId, 'runner-supervisor.mjs'), supervisorSource, 'utf8');
    await atomicJson(artifactPath(taskId, 'execution-config.json'), { command: renderCommand(executionEnvironment?.command || commandTemplate, task),
      argv: executionEnvironment ? executionEnvironment.argv : process.env.OPERATOR_LOCAL_C500_COMMAND ? null : [sharedGpuPython, selectedRunner],
      ...(trustedCpuEnabled ? { cpuRunnerDigest: runPyDigestFor(await readCpuRegularFile(selectedRunner)) } : {}),
      deadlineAt: task.deadlineAt, cancelStepMs, ...(ascendBoundary ? { ascendBoundary, cwd:taskDirFor(taskId) } : {}) });
    if (task.cancelRequested) await atomicJson(artifactPath(taskId, 'cancel-request.json'), { nonce: randomUUID(), reason: task.cancelReason || 'user', requestedAt: now() });
    const child = spawn(process.execPath, [artifactPath(taskId, 'runner-supervisor.mjs'), controlDirFor(taskId)], {
      cwd: taskDirFor(taskId), windowsHide: true, detached: true, stdio: 'ignore',
      env: {
        ...(executionEnvironment ? executionEnvironment.environment : process.env), OPERATOR_LOCAL_C500_TASK_ID: taskId, OPERATOR_LOCAL_C500_TASK_DIR: taskDirFor(taskId),
        OPERATOR_LOCAL_C500_TASK_JSON: taskPath(taskId),
        OPERATOR_LOCAL_C500_RUN_PY: runPyPath(taskId), OPERATOR_LOCAL_C500_RESULT_JSON: resultPath(taskId),
        OPERATOR_LOCAL_C500_REFERENCE_CACHE_DIR: referenceCacheRoot,
        OPERATOR_WINDOWS_JOB_OBJECT_MODULE: path.join(rootDir, 'client-runtime', 'windows-job-object.mjs'),
        OPERATOR_LOCAL_C500_EXPECTED_DEVICE: String(task.hardware?.[0] || 'C550'),
        ...(task.payload.oracleRunPy ? { OPERATOR_LOCAL_C500_ORACLE_RUN_PY: oracleRunPyPath(taskId) } : {}),
      },
    });
    execution.child = child;
    child.unref();
    execution.promise = new Promise((resolve) => {
      child.once('error', async (error) => {
        await atomicJson(artifactPath(taskId, 'execution-exit.json'), { ownerId, exitCode: 1, stderr: error.message, completedAt: now(),
          resourceRelease: release(true, 'confirmed', 'Supervisor failed before process creation.') }).catch(() => {});
      });
      child.once('close', async () => {
        activeExecutions.delete(taskId);
        try { resolve(await refreshTask(taskId, inspectEnvironmentFailure)); } catch { resolve(null); }
      });
    });
    return task;
  })().catch(async (error) => {
    activeExecutions.delete(task.taskId);
    const latest = await loadTask(task.taskId);
    await saveTask({ ...latest, status: 'quarantined', error: { code: error.code || 'LOCAL_C500_START_UNKNOWN', message: error.message },
      resourceRelease: release(false, 'quarantined', 'Execution claim exists but launch outcome is unknown.', latest.deadlineAt, 'Inspect the supervisor claim; never relaunch.') });
    throw error;
  });
  return execution.started;
};


// Host-selected administrative evidence is read-only; it never grants execution or a verdict.
const recoveryHash = value => createHash('sha256').update(value).digest('hex');
const recoveryAssert = (condition, message) => { if (!condition) throw fail(message, 'LOCAL_C500_CANCELLATION_RECOVERY_REJECTED', 409); };
const recoveryRead = async (filename, descriptor = null) => {
  recoveryAssert(typeof filename === 'string' && path.isAbsolute(filename) && await realpath(filename) === path.resolve(filename), 'Recovery evidence path is not canonical.');
  const handle = await open(filename, fsConstants.O_RDONLY | (fsConstants.O_NOFOLLOW || 0));
  try {
    const before = await handle.stat();
    recoveryAssert(before.isFile() && before.nlink === 1 && before.size > 0 && before.size <= 16 * 1024 * 1024, 'Recovery evidence is not a bounded ordinary file.');
    const bytes = Buffer.alloc(before.size + 1); const {bytesRead} = await handle.read(bytes, 0, bytes.length, 0); const after = await handle.stat();
    recoveryAssert(bytesRead === before.size && before.ino === after.ino && before.size === after.size && before.mtimeMs === after.mtimeMs && after.nlink === 1, 'Recovery evidence changed while reading.');
    const raw = bytes.subarray(0, bytesRead), sha256 = recoveryHash(raw);
    recoveryAssert(!descriptor || descriptor.bytes === bytesRead && descriptor.sha256 === sha256, 'Recovery evidence SHA or size differs.');
    return {raw, sha256, value: JSON.parse(raw.toString('utf8'))};
  } finally { await handle.close(); }
};
const inspectRecoveryProcesses = async ({clockTicksPerSecond}) => {
  recoveryAssert(process.platform === 'linux', 'Recovery requires a complete Linux process census.');
  const startedAt = now(), boot = async () => (await readFile('/proc/sys/kernel/random/boot_id', 'utf8')).trim();
  const pids = async () => (await readdir('/proc')).filter(name => /^[1-9][0-9]*$/.test(name)).map(Number).sort((a,b) => a-b);
  const bootBefore = await boot(), PIDsBefore = await pids(); recoveryAssert(PIDsBefore.length <= 20000, 'Process census exceeds its bound.');
  const rows = [];
  for (const pid of PIDsBefore) {
    const handle = await open(`/proc/${pid}/stat`, 'r'); let text;
    try { const bytes = Buffer.alloc(8193); const read = await handle.read(bytes, 0, bytes.length, 0); recoveryAssert(read.bytesRead <= 8192, 'Process stat exceeds its bound.'); text = bytes.subarray(0,read.bytesRead).toString('utf8'); } finally { await handle.close(); }
    const fields = text.slice(text.lastIndexOf(')') + 2).trim().split(/\s+/);
    recoveryAssert(Number(text.slice(0,text.indexOf(' '))) === pid && fields.length >= 20, 'Process identity is incomplete.');
    rows.push({pid,ppid:Number(fields[1]),state:fields[0],groupId:Number(fields[2]),sessionId:Number(fields[3]),startTicks:fields[19],bootId:bootBefore});
  }
  const uptimeSeconds = Number((await readFile('/proc/uptime','utf8')).split(' ')[0]), PIDsAfter = await pids(), bootAfter = await boot();
  return {schema:'operator-studio.cancellation-recovery-census/v1',complete:true,startedAt,completedAt:now(),bootBefore,bootAfter,PIDsBefore,PIDsAfter,rows,uptimeSeconds,clockTicksPerSecond};
};
export const createLocalC500CancellationRecoveryVerifier = ({file = null, sha256 = null, inspectProcesses = inspectRecoveryProcesses, root = rootDir} = {}) => {
  if (!file && !sha256) return null;
  recoveryAssert(typeof file === 'string' && /^[a-f0-9]{64}$/.test(sha256 || '') && typeof inspectProcesses === 'function', 'Both host recovery configuration fields are required.');
  const roles = ['task','claim','exit','executionConfig','cancel','ownedQueue','summary','startup','ownerInput','ownerResult','config','manifest','sourceFreeze','sshReceipt','extraction','index','bootAnchor','census'];
  return async ({task, originals}) => {
    try {
      const input = await recoveryRead(file); recoveryAssert(input.sha256 === sha256, 'Recovery input SHA differs.'); const body = input.value;
      recoveryAssert(body.schemaVersion === 'operator-studio.local-c500-cancellation-recovery-input/v1' && isDeepStrictEqual(Object.keys(body).sort(), ['schemaVersion','root','runtimeHome','taskRoot','queueTaskId','nativeTaskId','requestId','missionId','packageDigest','payloadSha256','originalDeadlineAt','originalSourceFreezeSha256','originalManifestSha256','refs'].sort()), 'Unknown recovery input schema.');
      if (body.nativeTaskId !== task.taskId) return null;
      recoveryAssert(body.root === root && body.runtimeHome === path.dirname(runtimeDir) && body.taskRoot === taskRoot, 'Recovery belongs to another runtime.');
      recoveryAssert(isDeepStrictEqual(Object.keys(body.refs || {}).sort(), [...roles].sort()) && /^[a-f0-9]{64}$/.test(body.payloadSha256 || ''), 'Recovery evidence roles or payload SHA are incomplete.');
      recoveryAssert(new Set(roles.map(role=>body.refs[role]?.path)).size === roles.length && ['originalSourceFreezeSha256','originalManifestSha256'].every(key=>/^[a-f0-9]{64}$/.test(body[key] || '')), 'Recovery references or original identities are ambiguous.');
      const docs = {}, references = {};
      for (const role of roles) { const ref = body.refs[role]; recoveryAssert(isDeepStrictEqual(Object.keys(ref || {}).sort(), ['bytes','path','sha256']) && Number.isSafeInteger(ref.bytes) && /^[a-f0-9]{64}$/.test(ref.sha256 || ''), 'Recovery evidence descriptor is invalid.'); const doc = await recoveryRead(ref.path,ref); docs[role] = doc.value; references[role] = {path:ref.path,bytes:ref.bytes,sha256:doc.sha256}; if (['task','claim','exit','executionConfig','cancel'].includes(role)) recoveryAssert(Buffer.isBuffer(originals?.[role]) && originals[role].equals(doc.raw), 'Original native evidence differs.'); }
      const {claim,exit,executionConfig,cancel,startup,ownerInput,ownerResult,config,manifest,sourceFreeze,sshReceipt,extraction,index,summary,bootAnchor} = docs;
      recoveryAssert(path.resolve(body.refs.task.path) !== path.resolve(taskPath(task.taskId)) && isDeepStrictEqual(docs.task,task), 'Original quarantine task must be an immutable matching copy.');
      recoveryAssert(task.cancelRequested === true && task.resourceRelease?.confirmed === false && task.result === null && task.error?.code !== 'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED', 'Only an already cancelled unknown native execution is eligible.');
      recoveryAssert(claim.platform === 'linux' && exit.platform === 'linux' && claim.ownerId === exit.ownerId && isDeepStrictEqual(task.executionClaim,claim) && ['pid','supervisorPid','processGroupId','sessionId'].every(key => Number.isSafeInteger(claim[key]) && claim[key] > 0 && claim[key] === exit[key]), 'Claim and original exit do not identify the same execution.');
      recoveryAssert(exit.closed === true && exit.cancelled === true && exit.completedAt === null && exit.resourceRelease?.confirmed === false && cancel.reason === task.cancelReason && exit.cancelReason === task.cancelReason && typeof cancel.nonce === 'string' && Number.isFinite(Date.parse(cancel.requestedAt)), 'Original cancellation is incomplete.');
      recoveryAssert(executionConfig.argv?.length === 2 && executionConfig.argv[1] === path.join(body.root,'tools','metax-c500','runner.py') && typeof executionConfig.argv[0] === 'string' && path.isAbsolute(executionConfig.argv[0]), 'Original native runner configuration differs.');
      const queue = docs.ownedQueue; recoveryAssert(Array.isArray(queue) && queue.length === 1, 'Original owned queue scope is ambiguous.'); const queued = queue[0], payload = task.submissionPayload;
      recoveryAssert(queued.taskId === body.queueTaskId && queued.remoteTaskId === task.taskId && queued.cancelRequested === true && queued.resourceRelease?.confirmed === false && isDeepStrictEqual(queued.payload,payload), 'Original queue ownership differs.');
      recoveryAssert(payload && payload.requestId === body.requestId && payload.missionId === body.missionId && payload.packageDigest === body.packageDigest && task.taskId === taskIdFor(body.requestId,body.missionId) && recoveryHash(JSON.stringify(payload)) === body.payloadSha256 && Object.entries(payload).every(([key,value]) => isDeepStrictEqual(task.payload?.[key],value)), 'Submission payload or prepared payload binding differs.');
      recoveryAssert([task.deadlineAt,queued.deadlineAt,payload.deadline,executionConfig.deadlineAt,exit.resourceRelease.deadline].every(value => value === body.originalDeadlineAt) && Number.isFinite(Date.parse(body.originalDeadlineAt)), 'The original deadline differs.');
      recoveryAssert(body.refs.sourceFreeze.sha256 === body.originalSourceFreezeSha256 && body.refs.manifest.sha256 === body.originalManifestSha256 && manifest.sourceFreezeSha256 === body.originalSourceFreezeSha256, 'Original source and run manifest differ.');
      const frozen = sourceFreeze.files, deployed = manifest.files;
      recoveryAssert(Array.isArray(frozen) && frozen.length > 0 && Array.isArray(deployed) && new Set(deployed.map(row=>row.path)).size === deployed.length && frozen.every(row => deployed.some(other => other.path === row.path && other.bytes === row.bytes && other.sha256 === row.sha256)) && frozen.some(row=>row.path === 'tools/metax-c500/diagnostics.py'), 'Original source closure is incomplete.');
      recoveryAssert([startup.root,ownerInput.root,config.root,summary.root].every(value=>value===body.root) && [startup.runtimeHome,ownerInput.runtimeHome,config.runtimeHome].every(value=>value===body.runtimeHome) && isDeepStrictEqual(startup.runtime,config.runtime) && isDeepStrictEqual(startup.runtime,ownerResult.runtime) && isDeepStrictEqual(summary.ownerResult,ownerResult) && ownerResult.runtimeStopped === true, 'Parent owner/config/startup binding differs.');
      recoveryAssert(startup.health?.testBackend?.kind === 'local-metax-c500' && startup.health.testBackend.mock === false && startup.health.testBackend.simulation === false && startup.health.testBackend.taskRoot === body.taskRoot && [ownerInput.deployment?.sha256,config.deployment?.sha256,sshReceipt.deploymentManifestSha256].every(value=>value===body.originalManifestSha256) && config.startup?.sha256 === body.refs.startup.sha256, 'Original backend or launch binding differs.');
      recoveryAssert(sshReceipt.remoteDispatched === true && sshReceipt.transportClosed === true && sshReceipt.unknownRemoteOutcome === false && Array.isArray(sshReceipt.errors) && sshReceipt.errors.length === 0 && extraction.status === 'verified_analysis_pending' && extraction.archiveReceiptSha256 === body.refs.sshReceipt.sha256 && extraction.archiveSha256 === sshReceipt.evidence?.sha256 && extraction.indexSha256 === body.refs.index.sha256 && extraction.scopedEvidenceIndexPresent === true && extraction.skippedNonRegularPaths?.length === 0 && index.skippedNonRegularPaths?.length === 0, 'Original archive/extraction closure is unverified.');
      recoveryAssert(Array.isArray(index.files) && index.files.length === extraction.indexedPayloadFiles && new Set(index.files.map(row=>row.path)).size === index.files.length && index.files.every(row=>extraction.extractedFiles?.filter(other=>other.path===row.path && other.bytes===row.bytes && other.sha256===row.sha256).length===1), 'The original payload inventory is incomplete.');
      const native = `shared-evidence/runtime/local-c500-tasks/${task.taskId}/`, archived = {task:native+'task.json',claim:native+'execution-claim.json',exit:native+'execution-exit.json',executionConfig:native+'execution-config.json',cancel:native+'cancel-request.json',ownedQueue:'shared-evidence/owned-queue.json',summary:'paid-summary.json',startup:'startup.json',ownerInput:'owner-input.json',ownerResult:'owner-result.json',config:'config.json',manifest:'deployment-manifest.json'};
      for (const [role, archivePath] of Object.entries(archived)) recoveryAssert([extraction.extractedFiles,index.files].every(rows => Array.isArray(rows) && rows.filter(row => row.path === archivePath && row.bytes === body.refs[role].bytes && row.sha256 === body.refs[role].sha256).length === 1), 'Original archive role is absent or ambiguous.');
      const parent = summary.execution, evidence = parent?.processEvidence, direct = evidence?.directChild, descendants = evidence?.descendants;
      recoveryAssert(parent?.releaseAuthority === 'product-tools/metax-c500/diagnostics.py.run_owned' && parent.resourceRelease?.confirmed === true && direct?.wait?.status === 'exited' && Number.isInteger(direct.wait.exitCode) && direct.wait.exitCode === parent.exitCode && Array.isArray(descendants) && descendants.length > 0 && evidence.remainingDescendants?.length === 0 && descendants.every(row => row.status === 'gone' || row.status === 'reaped' && row.state === 'Z'), 'Complete owned parent release proof is missing.');
      const identities = [{pid:direct.pid,startTicks:direct.startTicks},...descendants.map(({pid,startTicks})=>({pid,startTicks}))];
      recoveryAssert(identities.every(row=>Number.isSafeInteger(row.pid) && row.pid > 0 && /^[0-9]+$/.test(row.startTicks || '')) && new Set(identities.map(row=>row.pid)).size === identities.length && startup.runtime.pid === claim.ownerPid && startup.runtime.ownerPid === direct.pid && [claim.ownerPid,claim.supervisorPid,claim.pid].every(pid=>identities.some(row=>row.pid===pid)), 'The full parent/native identity chain differs.');
      recoveryAssert([startup.runtime.startedAt,task.submittedAt,claim.claimedAt,task.startedAt,claim.spawnedAt,cancel.requestedAt].every(value=>Number.isFinite(Date.parse(value)) && Date.parse(value)>=Date.parse(summary.startedAt) && Date.parse(value)<=Date.parse(summary.completedAt)) && Date.parse(claim.claimedAt)<=Date.parse(claim.spawnedAt), 'Original execution chronology is incomplete.');
      const ownerPath = path.relative(body.root,parent.argv?.[1] || '').split(path.sep).join('/');
      recoveryAssert(parent.argv?.length === 3 && parent.argv[2] === body.refs.ownerInput.path && path.dirname(parent.argv[1]) === path.dirname(body.refs.ownerInput.path) && deployed.filter(row=>row.path === ownerPath && row.path.endsWith('/remote-owner.mjs')).length === 1 && ownerInput.apiPort === startup.runtime.port && Number.isFinite(Date.parse(summary.startedAt)) && Number.isFinite(Date.parse(summary.completedAt)) && Date.parse(summary.startedAt) < Date.parse(summary.completedAt), 'Original owner invocation is not bound.');
      recoveryAssert(bootAnchor.runtimeProcess?.bootId && /^[0-9]+$/.test(bootAnchor.runtimeProcess.startTicks || '') && Number.isFinite(Date.parse(bootAnchor.startedAt)) && Number.isFinite(Date.parse(bootAnchor.finishedAt)) && Date.parse(bootAnchor.startedAt) <= Date.parse(bootAnchor.finishedAt) && Date.parse(bootAnchor.finishedAt) <= Date.parse(summary.startedAt), 'A prior boot/start-tick anchor is missing.');
      const unwrap = value => value?.schema === 'operator-studio.cancellation-recovery-observation/v1' ? (recoveryAssert(value.readOnly === true && value.signalsSent === false && value.stateChanged === false && value.releaseOrGradeProduced === false && value.errors?.length === 0,'Selected census observation is invalid.'),value.census) : value;
      const selected = unwrap(docs.census), checkStarted = Date.now(), current = unwrap(await inspectProcesses({clockTicksPerSecond:selected?.clockTicksPerSecond}));
      for (const census of [selected,current]) {
        recoveryAssert(census?.schema === 'operator-studio.cancellation-recovery-census/v1' && census.complete === true && census.bootBefore === bootAnchor.runtimeProcess.bootId && census.bootAfter === census.bootBefore && Number.isFinite(census.uptimeSeconds) && census.uptimeSeconds > 0 && Number.isSafeInteger(census.clockTicksPerSecond) && census.clockTicksPerSecond > 0 && census.clockTicksPerSecond === selected.clockTicksPerSecond, 'Census boot or clock identity is incomplete.');
        recoveryAssert(Array.isArray(census.rows) && census.rows.length > 0 && census.rows.length <= 20000 && isDeepStrictEqual(census.PIDsBefore,census.PIDsAfter) && isDeepStrictEqual(census.PIDsBefore,census.rows.map(row=>row.pid)) && new Set(census.PIDsBefore).size === census.rows.length && census.rows.every(row=>Number.isSafeInteger(row.pid) && row.pid > 0 && Number.isSafeInteger(row.ppid) && row.ppid >= 0 && Number.isSafeInteger(row.groupId) && row.groupId > 0 && Number.isSafeInteger(row.sessionId) && row.sessionId > 0 && /^[0-9]+$/.test(row.startTicks || '') && /^[RSDZTWXIP]$/.test(row.state || '') && row.bootId === census.bootBefore), 'Census is not complete and stable.');
        recoveryAssert(Number.isFinite(Date.parse(census.startedAt)) && Date.parse(census.startedAt) >= Date.parse(summary.completedAt) && Date.parse(census.completedAt) >= Date.parse(census.startedAt) && Date.parse(census.completedAt) <= Date.now() && identities.every(identity=>BigInt(identity.startTicks) > BigInt(bootAnchor.runtimeProcess.startTicks) && Number(identity.startTicks) <= census.uptimeSeconds*census.clockTicksPerSecond && !census.rows.some(row=>row.pid===identity.pid && row.startTicks===identity.startTicks)) && !census.rows.some(row=>row.groupId===claim.processGroupId || row.sessionId===claim.sessionId), 'Original owned identities or native group/session remain or are unknown.');
      }
      recoveryAssert(Date.parse(current.startedAt) >= checkStarted && Date.parse(current.completedAt) >= checkStarted, 'Current kernel census was not freshly collected.');
      return {confirmed:true,scope:'operator-selected-cancellation',originalPhysicalRelease:'unconfirmed',recoveryInputSha256:input.sha256,originalTaskSha256:body.refs.task.sha256,queueTaskId:body.queueTaskId,taskId:task.taskId,requestId:body.requestId,missionId:body.missionId,originalDeadlineAt:body.originalDeadlineAt,originalSourceFreezeSha256:body.originalSourceFreezeSha256,originalManifestSha256:body.originalManifestSha256,references,ownedIdentities:identities,bootId:current.bootBefore,censusStartedAt:current.startedAt,censusCompletedAt:current.completedAt};
    } catch (error) { throw error.code === 'LOCAL_C500_CANCELLATION_RECOVERY_REJECTED' ? error : fail(`Recovery evidence could not be verified: ${error.code || 'INVALID'}.`,'LOCAL_C500_CANCELLATION_RECOVERY_REJECTED',409); }
  };
};

export const createLocalC500ServiceClient = ({ root = taskRoot, cancelStepMs = 500, cancelTimeoutMs = 3_000, packageResolver = null, preparationBarrier = async () => false, inspectEnvironmentFailure = null, fileBoundary = null, verifyCancellationRecovery = null, executionEnvironment = null } = {}) => {
  if (executionEnvironment && (!sharedGpuEnabled || process.env.OPERATOR_LOCAL_C500_COMMAND || typeof executionEnvironment.python !== 'string' || !executionEnvironment.python || !executionEnvironment.environment || typeof executionEnvironment.environment !== 'object')) {
    throw fail('Explicit execution environment requires the fixed shared-GPU runner and a Python/environment snapshot.', 'LOCAL_GPU_EXECUTION_CONTEXT_INVALID', 409);
  }
  const executionSnapshot = executionEnvironment ? Object.freeze({
    python: executionEnvironment.python,
    command: `${quoteCommandArgument(executionEnvironment.python)} ${quoteCommandArgument(sharedGpuRunner)}`,
    argv: Object.freeze([executionEnvironment.python, sharedGpuRunner]),
    environment: Object.freeze({ ...executionEnvironment.environment, OPERATOR_GPU_PYTHON: executionEnvironment.python, PYTHON: executionEnvironment.python }),
  }) : null;
  if (fileBoundary) {
    assertFixedBaselineBoundary(fileBoundary);
    if (acceleratorBackend?.id !== 'local-ascend910b' || fixedBaselineBoundary && fixedBaselineBoundary !== fileBoundary) throw fail('Fixed boundary requires a dedicated Ascend worker.', 'ASCEND_FIXED_BASELINE_BOUNDARY_INVALID', 409);
    fixedBaselineBoundary = fileBoundary;
  }
  if (acceleratorBackend && (!packageResolver || typeof inspectEnvironmentFailure !== 'function' || process.env.OPERATOR_LOCAL_C500_COMMAND || mockEnabled || simulationEnabled)) throw fail('The target requires its dedicated runner and trusted package resolver; legacy mock/custom execution is not this target.', 'ACCELERATOR_BACKEND_CONFIG_INVALID', 409);
  if (root !== taskRoot) throw new Error('Local C550 client root override is not supported after runtime startup.');
  const stepLimit = Math.max(10, Number(cancelStepMs) || 500);
  const cancelLimit = Math.max(10, Number(cancelTimeoutMs) || 3_000);
  const submit = async (payload) => {
    if (!payload?.operator || !payload?.candidate?.digest) throw fail('Local C550 task requires operator and candidate.digest.', 'OPERATOR_TEST_TASK_INVALID');
    if (payload.purpose === 'analysis' && acceleratorBackend?.id !== 'local-metax-c500')
      throw fail('This execution adapter does not support independent analysis.', 'ANALYSIS_BACKEND_UNSUPPORTED', 409);
    if (!Array.isArray(payload.matrix?.environments) || !payload.matrix.environments.length) throw fail('Local C550 task requires matrix.environments.', 'OPERATOR_TEST_TASK_INVALID');
    const submissionPayload = JSON.parse(JSON.stringify(payload));
    let sourcePayload = submissionPayload;
    if (packageEnabled && packageResolver) {
      if (!payload.packageDigest || !payload.admissionId) throw fail('Shared-GPU execution requires a validated execution package admission.', 'PACKAGE_NOT_ADMITTED', 409);
      sourcePayload = await packageResolver(structuredClone(submissionPayload));
      if (!sourcePayload?.runPy || !sourcePayload?.oracleRunPy) throw fail('Prepared execution package is missing candidate or acceptance entrypoints.', 'PACKAGE_ENTRYPOINT_INVALID', 422);
      sourcePayload = { ...submissionPayload, ...sourcePayload };
    }
    if (!sourcePayload.runPy) throw fail('The production Mission workspace did not provide generated run.py content.', 'LOCAL_C500_ARTIFACT_MISSING', 409);
    const frozen = JSON.parse(JSON.stringify(sourcePayload));
    if (frozen.deadline != null && (typeof frozen.deadline !== 'string' || !Number.isFinite(Date.parse(frozen.deadline)))) {
      throw fail('Task deadline must be an absolute timestamp.', 'OPERATOR_TEST_DEADLINE_INVALID');
    }
    if (fixedBaselineBoundary) fixedBaselineBoundary.assertPayload(frozen);
    frozen.requestId ||= 'local_request_' + randomUUID();
    const taskId = taskIdFor(frozen.requestId, frozen.missionId);
    const scripted = isScriptedSequenceTask({ payload: frozen });
    if (scripted && !frozen.missionId) throw fail('Scripted MLA tasks require missionId.', 'OPERATOR_TEST_TASK_INVALID');
    if (scripted && frozen.purpose !== 'baseline' && !/^sha256:[a-f0-9]{64}$/.test(frozen.candidate.digest)) throw fail('Scripted MLA candidates require a real workspace diff digest.', 'LOCAL_C500_SCENARIO_DIFF_DIGEST_REQUIRED', 409);
    if (packageEnabled && packageResolver) for (const [filename, content] of Object.entries(frozen.implementationFiles || {})) {
      assertPackagePath(filename);
      const first = filename.split('/')[0].toLowerCase();
      if (['run.py', 'oracle.py', 'task.json', 'result.json', 'correctness.json', 'runner-status.json', 'metadata.lock'].includes(first)
        || /^(execution-|cancel-request|runner-supervisor|runner\.)/.test(first)) throw fail('Prepared dependency cannot replace supervisor/control artifacts.', 'LOCAL_C500_ARTIFACT_PATH_INVALID', 409);
      if (typeof content !== 'string') throw fail('Implementation artifact content must be text.', 'LOCAL_C500_ARTIFACT_INVALID', 409);
    }
    const reserved = new Set(['run.py', 'oracle.py', 'task.json', 'result.json', 'correctness.json', 'runner-status.json', 'metadata.lock']);
    for (const [filename, content] of (packageEnabled && packageResolver ? [] : Object.entries(frozen.implementationFiles || {}))) {
      if (!filename || path.isAbsolute(filename) || filename.includes('..') || /[\\/\0<>:"|?*]/.test(filename)
          || filename !== filename.trim() || /[. ]$/.test(filename) || /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(filename)
          || reserved.has(filename.toLowerCase()) || /^(execution-|cancel-request|runner-supervisor|runner\.)/i.test(filename)) {
        throw fail('Implementation artifact cannot replace reserved backend files or escape the task root.', 'LOCAL_C500_ARTIFACT_PATH_INVALID', 409);
      }
      if (typeof content !== 'string') throw fail('Implementation artifact content must be text.', 'LOCAL_C500_ARTIFACT_INVALID', 409);
    }
    const task = await withTaskLock(taskId, async () => {
      const existing = await readJson(taskPath(taskId));
      if (existing) { assertRequest(existing, submissionPayload); return existing; }
      const requestedMs = Number(frozen.limits?.timeoutSeconds) * 1000;
      const timeoutMs = Number.isFinite(requestedMs) && requestedMs > 0 ? requestedMs : 120_000;
      const submittedMs = Date.now();
      // Preparation and queue waiting consume the original absolute allowance.
      // Legacy requests without an absolute cap retain the local timeout cap.
      const deadlineMs = Math.min(submittedMs + timeoutMs, frozen.deadline == null ? Infinity : Date.parse(frozen.deadline));
      let created = {
        schemaVersion: 2, taskId, status: 'preparing', progress: 0, submittedAt: new Date(submittedMs).toISOString(),
        deadlineAt: new Date(deadlineMs).toISOString(), payload: frozen,
        ...(packageEnabled && packageResolver ? { submissionPayload } : {}),
        operator: frozen.operator, purpose: frozen.purpose, candidate: frozen.candidate, matrix: frozen.matrix,
        metric: frozen.metric, hardware: frozen.hardware, runPySource: frozen.runPySource || 'production-mission-workspace/run.py',
        runPyDigest: runPyDigestFor(frozen.runPy), mockScenario: iterativeMlaScenario ? mockScenario : null,
        logs: [], result: null, error: null, resourceRelease: release(true, 'not_started', 'No execution has been claimed.'),
      };
      await atomicJson(taskPath(taskId), created);
      created = await prepareArtifacts(created);
      await atomicJson(taskPath(taskId), created);
      return created;
    });
    return { ...taskView(task), status: task.status === 'waiting' ? 'queued' : task.status };
  };
  const get = async (taskId, { ioTiming } = {}) => taskView(await loadTask(taskId, ioTiming));
  const advance = async (taskId, { ioTiming } = {}) => {
    let task = await loadTask(taskId, ioTiming);
    if (isTerminal(task)) return taskView(task);
    ioTiming?.('adapter.claim-read');
    const claim = await readJson(artifactPath(taskId, 'execution-claim.json'));
    if (claim) return taskView(await refreshTask(taskId, inspectEnvironmentFailure, ioTiming));
    if (task.cancelRequested) return cancel(taskId);
    // Preparation gates new execution admission, not observation of an original claim.
    ioTiming?.('adapter.preparation-barrier');
    if (await preparationBarrier() || preparationReservation) throw Object.assign(fail('Preparation owns the existing execution lane.', 'OPERATOR_TEST_QUEUE_BUSY', 409), { retryable: true });
    ioTiming?.('adapter.prepare-artifacts');
    if (!task.artifactsReady) task = await saveTask(await prepareArtifacts(task), ioTiming);
    ioTiming?.('adapter.start-task');
    await startTask(task, stepLimit, inspectEnvironmentFailure, executionSnapshot);
    if (mockEnabled) await activeExecutions.get(taskId)?.promise;
    return taskView(await loadTask(taskId, ioTiming));
  };
  const cancel = async (taskId, { reason = 'user' } = {}) => {
    if (verifyCancellationRecovery) {
      const recovered = await withTaskLock(taskId, async () => {
        const stored = await loadTask(taskId); if (isTerminal(stored)) return stored;
        if (stored.cancelRequested !== true || stored.resourceRelease?.confirmed !== false) return null;
        const names = {task:'task.json',claim:'execution-claim.json',exit:'execution-exit.json',executionConfig:'execution-config.json',cancel:'cancel-request.json'}, originals = {};
        for (const [role,name] of Object.entries(names)) originals[role] = await recoveryRead(artifactPath(taskId,name)).then(doc=>doc.raw).catch(error=>{if(error.code==='ENOENT')return null;throw error;});
        const proof = await verifyCancellationRecovery({task:stored,originals}); if (!proof) return null;
        recoveryAssert(proof.confirmed === true && proof.taskId === taskId && proof.originalTaskSha256 === recoveryHash(originals.task), 'Trusted recovery port returned an unbound proof.');
        for (const name of ['result.json','measurement-phase/execution.json']) recoveryAssert(await readJson(artifactPath(taskId,name)) === null, 'Formal or diagnostic execution evidence requires its original recovery authority.');
        for (const [role,name] of Object.entries(names)) recoveryAssert(originals[role]?.equals((await recoveryRead(artifactPath(taskId,name))).raw), 'Native evidence changed during recovery.');
        const receiptPath = artifactPath(taskId,'execution-release-recovery.json'), prior = await recoveryRead(receiptPath).then(doc=>doc.value).catch(error=>{if(error.code==='ENOENT')return null;throw fail('Existing recovery receipt cannot be verified.','LOCAL_C500_CANCELLATION_RECOVERY_REJECTED',409);});
        recoveryAssert(!prior || prior.schemaVersion === 'operator-studio.local-c500-cancellation-recovery/v1' && prior.taskId === taskId && prior.recoveryInputSha256 === proof.recoveryInputSha256 && prior.originalTaskSha256 === proof.originalTaskSha256 && prior.originalPhysicalRelease === 'unconfirmed' && prior.terminalStatus === 'cancelled' && prior.originalStatus === stored.status && isDeepStrictEqual(prior.originalError,stored.error) && Number.isFinite(Date.parse(prior.recoveredAt)) && Date.parse(prior.recoveredAt)<=Date.now() && prior.proof?.confirmed === true && prior.proof.recoveryInputSha256 === proof.recoveryInputSha256 && isDeepStrictEqual(prior.proof.references,proof.references) && isDeepStrictEqual(prior.proof.ownedIdentities,proof.ownedIdentities) && prior.proof.bootId === proof.bootId, 'A conflicting recovery receipt already exists.');
        const receipt = prior || {schemaVersion:'operator-studio.local-c500-cancellation-recovery/v1',taskId,originalTaskSha256:proof.originalTaskSha256,recoveryInputSha256:proof.recoveryInputSha256,proof,recoveredAt:now(),originalStatus:stored.status,originalError:stored.error,originalPhysicalRelease:'unconfirmed',terminalStatus:'cancelled'};
        if (!prior) await writeFile(receiptPath,JSON.stringify(receipt,null,2)+'\n',{flag:'wx'});
        const terminal = {...stored,status:'cancelled',completedAt:receipt.recoveredAt,result:null,error:stored.error,resourceRelease:{...release(true,'confirmed','Operator-selected cancellation closure; original physical receipt remains unconfirmed.',stored.deadlineAt),proof:receipt}};
        await atomicJson(taskPath(taskId),terminal); return terminal;
      });
      if (recovered) return taskView(recovered);
    }
    let deadline = Date.now() + cancelLimit;
    let task = await withTaskLock(taskId, async () => {
      const stored = await loadTask(taskId);
      const taskDeadline = Date.parse(stored.deadlineAt);
      if (Number.isFinite(taskDeadline)) deadline = Math.min(deadline, taskDeadline);
      if (isTerminal(stored)) return stored;
      const claim = await readJson(artifactPath(taskId, 'execution-claim.json'));
      const cancelled = {
        ...stored, cancelRequested: true, cancelReason: stored.cancelReason || reason,
        status: claim ? 'cancel_requested' : 'cancelled', completedAt: claim ? null : now(),
        resourceRelease: claim
          ? release(false, 'pending', 'Cancellation awaits owned process-tree exit.', new Date(deadline).toISOString(), 'Wait for the supervisor receipt.')
          : release(true, 'confirmed', 'Cancelled before an execution claim was created.'),
      };
      await atomicJson(taskPath(taskId), cancelled);
      return cancelled;
    });
    if (isTerminal(task)) return taskView(task);
    await atomicJson(artifactPath(taskId, 'cancel-request.json'), { nonce: randomUUID(), reason: task.cancelReason, requestedAt: now(), deadlineAt: new Date(deadline).toISOString() });
    while (Date.now() < deadline) {
      task = await refreshTask(taskId);
      if (isTerminal(task)) return taskView(task);
      if (acceleratorBackend?.id === 'local-metax-c500' && task.error?.code === 'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED'
        && task.resourceRelease?.confirmed === false) return taskView(task);
      await pause(40);
    }
    task = await withTaskLock(taskId, async () => {
      const stored = await loadTask(taskId);
      if (isTerminal(stored)) return stored;
      let diagnosticBlock = diagnosticReleaseVeto(stored);
      if (!diagnosticBlock && acceleratorBackend?.id === 'local-metax-c500') {
        const claim = await readJson(artifactPath(taskId, 'execution-claim.json'));
        const receipt = await readJson(artifactPath(taskId, 'execution-exit.json'));
        if (claim && receipt && receipt.ownerId === claim.ownerId
          && (!claim.executionBoundary || isDeepStrictEqual(receipt.executionBoundary, claim.executionBoundary))) {
          let parsed;
          try { parsed = await readJson(resultPath(taskId)); } catch { /* no new negative evidence is established */ }
          diagnosticBlock = diagnosticReleaseVeto({ ...stored, executionClaim: claim }, parsed);
        }
      }
      // Persistence may consume the wait allowance. Retain only committed negative
      // evidence here; a late positive receipt cannot settle or extend cancellation.
      const quarantined = diagnosticBlock || { ...stored, status: 'quarantined',
        resourceRelease: release(false, 'quarantined', 'Cancellation deadline elapsed without confirmed process-tree exit.', new Date(deadline).toISOString(), 'Inspect or retry cancellation; the slot must remain occupied.'),
        error: { code: 'LOCAL_C500_CANCEL_UNCONFIRMED', category: 'timeout', phase: 'cancel', role: 'backend', retryable: false, message: 'Process-tree release is unconfirmed.' } };
      await atomicJson(taskPath(taskId), quarantined);
      return quarantined;
    });
    return taskView(task);
  };
  return {
    capabilities: async () => ({
      backendId: localC500Config.kind,
      queryIsReadOnly: true,
      idempotentSubmission: true,
      targets: acceleratorBackend ? [acceleratorBackend.target] : [{ platform: sharedGpuEnabled ? 'nvidia-cuda' : 'local-c500', device: sharedGpuEnabled ? 'gpu' : 'c550' }],
      adapters: acceleratorBackend ? [acceleratorBackend.adapter] : sharedGpuEnabled ? [{ id: 'python-shared-gpu', version: '1', languages: ['python'] }] : [],
    }),
    submit, get, advance, cancel,
    ...(trustedCpuEnabled ? { verifyRecordedCpuExecution: async ({ taskId }) => {
      const task = await loadTask(taskId), proof = await readCpuExecutionProof(task);
      return proof.verified === true && isDeepStrictEqual(task.result, proof.result) ? proof
        : { verified: false, code: 'CPU_EXECUTION_EVIDENCE_UNVERIFIED' };
    } } : {}),
    findByRequestId: async (requestId, missionId, expectedPayload = null) => {
      const task = await readJson(taskPath(taskIdFor(requestId, missionId)));
      if (!task) return null;
      assertRequest(task, expectedPayload);
      return taskView(task);
    },
    events: async (taskId) => {
      const task = await loadTask(taskId);
      return { taskId, events: task.logs || [], nextSequence: (task.logs || []).length };
    },
  };
};

export const localC500Config = {
  kind: acceleratorBackend?.id || 'local-c500',
  device: acceleratorBackend ? acceleratorBackend.hardware : sharedGpuEnabled ? 'NVIDIA GPU' : cpuE2eEnabled ? 'CPU' : process.env.OPERATOR_MUXI_DEVICE || 'C550',
  enabled: process.env.OPERATOR_TEST_BACKEND === 'local-c500' || packageEnabled,
  simulation: simulationEnabled, mock: mockEnabled,
  liveHardware: acceleratorBackend ? false : sharedGpuEnabled || (!mockEnabled && !cpuE2eEnabled),
  executionMode: acceleratorBackend ? (acceleratorBackend.target.device === 'npu' ? 'npu' : 'maca') : sharedGpuEnabled ? 'shared-host-gpu' : cpuE2eEnabled ? 'cpu-e2e' : simulationEnabled ? 'full-simulation' : mockEnabled ? 'hardware-mock' : 'real-c550',
  publishable: packageEnabled || cpuE2eEnabled ? false : true,
  qualificationRequired: Boolean(acceleratorBackend),
  taskRoot, commandConfigured: Boolean(commandTemplate), hardwareDisabled, scenario: iterativeMlaScenario ? mockScenario : null,
  bundledRunner: selectedRunner,
};
if (sharedGpuEnabled) localC500Config.kind = 'local-shared-gpu';

const runPyDigestFor = (runPy) => `sha256:${createHash('sha256').update(String(runPy || '')).digest('hex')}`;

const validateIterativeMlaRunPy = (task) => {
  const text = String(task.payload?.runPy || '');
  const missing = ['get_inputs', 'run', 'reference'].filter((name) => !new RegExp(`(^|\\n)def\\s+${name}\\s*\\(`).test(text));
  const identity = [task.payload?.operator, task.payload?.baselineSource?.operator, task.payload?.baselineMaterialization?.source?.operator, text].filter(Boolean).join('\n');
  const fixedProfile = Boolean(task?.payload?.baselineSource?.profileId)
    || Boolean(task?.payload?.baselineMaterialization?.source?.profileId);
  const identifiesOperator = fixedProfile
    || (/attention|decode|mla|mqa|logits/i.test(identity)
      && /paged|page|kv|block/i.test(identity)
      && /page_size|page_ids|kv_indices|block_tables?/i.test(text));
  if (missing.length || !identifiesOperator) {
    throw fail(
      `Scripted C550 scenario rejected run.py: missing=${missing.join(',') || '-'} operatorIdentity=${identifiesOperator ? 'ok' : 'missing'}.`,
      'LOCAL_C500_SCENARIO_ARTIFACT_INVALID',
      422,
    );
  }
};

const loadMockLedger = async () => {
  try {
    return JSON.parse(await readFile(mockLedgerPath, 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
    return { schemaVersion: 1, assignments: {} };
  }
};

const assignIterativeMlaMeasurement = async (task) => {
  validateIterativeMlaRunPy(task);
  const ledger = await loadMockLedger();
  const missionId = task.payload?.missionId;
  const assignmentKey = `${missionId}:${task.purpose}:${task.candidate.digest}`;
  const runPyDigest = runPyDigestFor(task.payload.runPy);
  const existing = ledger.assignments[assignmentKey];
  if (existing) {
    if (existing.runPyDigest !== runPyDigest) {
      throw fail('The same candidate digest was submitted with different run.py content.', 'LOCAL_C500_SCENARIO_DIGEST_MISMATCH', 409);
    }
    return existing;
  }

  const missionAssignments = Object.values(ledger.assignments).filter((item) => item.missionId === missionId);
  if (task.purpose === 'baseline') {
    if (missionAssignments.some((item) => item.purpose === 'baseline')) {
      throw fail('A different baseline digest was submitted after the scripted baseline was fixed.', 'LOCAL_C500_SCENARIO_BASELINE_CHANGED', 409);
    }
    const assignment = { missionId, purpose: 'baseline', ordinal: 0, value: 100, runPyDigest, candidateDigest: task.candidate.digest };
    ledger.assignments[assignmentKey] = assignment;
    await mkdir(taskRoot, { recursive: true });
    await writeFile(mockLedgerPath, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
    return assignment;
  }

  const candidates = missionAssignments.filter((item) => item.purpose === 'candidate');
  if (candidates.some((item) => item.runPyDigest === runPyDigest)) {
    throw fail('A new candidate digest reused an already tested run.py artifact.', 'LOCAL_C500_SCENARIO_RUN_PY_REPEATED', 409);
  }
  if (candidates.length >= 3) {
    throw fail('The scripted MLA scenario is complete; a fourth unique candidate is forbidden.', 'LOCAL_C500_SCENARIO_SEQUENCE_EXHAUSTED', 409);
  }
  const values = [92, 84, 75];
  const assignment = { missionId, purpose: 'candidate', ordinal: candidates.length + 1, value: values[candidates.length], runPyDigest, candidateDigest: task.candidate.digest };
  ledger.assignments[assignmentKey] = assignment;
  await mkdir(taskRoot, { recursive: true });
  await writeFile(mockLedgerPath, `${JSON.stringify(ledger, null, 2)}\n`, 'utf8');
  return assignment;
};

const mockResult = async (task) => {
  const environment = task.matrix?.environments?.[0] || 'C550';
  const assignment = isScriptedSequenceTask(task)
    ? await assignIterativeMlaMeasurement(task)
    : { ordinal: task.purpose === 'baseline' ? 0 : 1, value: 0, runPyDigest: runPyDigestFor(task.payload?.runPy), candidateDigest: task.candidate.digest };
  const roundSummary = assignment.ordinal === 0
    ? 'baseline reference established'
    : assignment.ordinal === 1
      ? 'launch and page-table overhead remains'
      : assignment.ordinal === 2
        ? 'memory scheduling improved; target still missed'
        : 'paged MLA scheduling reaches the target';
  return {
    benchmark: [{
      environment,
      metric: task.metric || 'latency_p50',
      value: assignment.value,
      unit: 'us',
      samples: Number(task.matrix?.repeats || 200),
      warmup: Number(task.matrix?.warmup || 50),
      // The scripted scenario never runs the cases; it asserts a complete pass over
      // the declared set. The manifest keeps the record's shape identical to a real
      // run's, so a scripted result cannot pass the Accept Gate by *omitting* what a
      // real one must prove. Its non-live provenance stays on `environment.source`
      // ('simulation') and the simulated tracer/profiler, which is what keeps it out
      // of publication.
      correctness: completeCorrectness(Number(task.matrix?.correctnessCases || 24)),
    }],
    tracer: { format: 'operator-trace/v1', status: 'completed', events: [{ name: 'scripted-c500-measurement', summary: roundSummary }], simulated: true },
    profiler: { format: 'operator-profile/v1', status: 'completed', metrics: { scripted_round: assignment.ordinal, summary: roundSummary }, simulated: true },
    environment: {
      requested: task.hardware || task.matrix?.environments || [],
      runtime: 'local-c500-mock',
      service: 'local-c500-adapter',
      liveHardware: false,
      source: 'simulation',
    },
    scenario: iterativeMlaScenario ? { id: mockScenario, ...assignment } : null,
  };
};


const supervisorSource = String.raw`
// Task-owned CPU/C550 process supervisor. No Mission/workflow policy.
import { spawn, execFile } from 'node:child_process';
import { readFile, writeFile, rename } from 'node:fs/promises';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { access } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
const taskDir = process.argv[2];
const target = (name) => path.join(taskDir, name);
const read = async (name) => { try { return JSON.parse(await readFile(target(name), 'utf8')); } catch (error) { if (error.code === 'ENOENT') return null; throw error; } };
const write = async (name, value) => {
  const temporary = target(name + '.' + process.pid + '.tmp');
  await writeFile(temporary, JSON.stringify(value) + '\n', 'utf8');
  // The client and any previous owner of this task can still hold the target
  // handle open while this supervisor publishes its claim. Windows reports
  // that short overlap as EPERM/EBUSY; bounded replacement retries preserve
  // the atomic-write contract without turning a transient handle into a
  // quarantined execution slot.
  for (let attempt = 0; ; attempt += 1) {
    try { await rename(temporary, target(name)); return; }
    catch (error) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || attempt === 11) throw error;
      await wait(25 * (attempt + 1));
    }
  }
};
const config = await read('execution-config.json');
let claim = await read('execution-claim.json');
let child = null, closed = false, exitCode = null, exitSignal = null;
let stdout = '', stderr = '', stopping = false, cancellation = null, lastNonce = null, treeSignalled = false, signalError = null;
let jobApi = null, jobProcess = null, jobName = null, jobTerminalReceipt = null;
let ascendBoundaryApi = null;
let preparationObservationFrame = null;
const observePreparation = Boolean(config.preparationObservation && process.platform !== 'win32' && !config.ascendBoundary);
const preparationEnvironment = observePreparation ? { ...process.env,
  OPERATOR_PREPARATION_OBSERVATION_FD: '3', OPERATOR_PREPARATION_OBSERVATION_BINDING: JSON.stringify(config.preparationObservation) }
  : process.env;
const capturePreparationFrame = stream => {
  let buffered = Buffer.alloc(0), settled = false;
  stream?.on('error', () => { settled = true; });
  stream?.on('data', chunk => {
    if (settled) return;
    buffered = Buffer.concat([buffered, chunk]);
    const end = buffered.indexOf(10);
    if ((end < 0 && buffered.length > 32768) || end >= 32768) { settled = true; stream.destroy(); return; }
    if (end < 0) return;
    settled = true;
    try { preparationObservationFrame = JSON.parse(buffered.subarray(0, end).toString('utf8')); } catch {}
    buffered = Buffer.alloc(0);
    // Seal the first frame. Candidate imports cannot replace it or append one.
    stream.destroy();
  });
};
const ascendRelease = () => {
  try { return ascendBoundaryApi?.validFixedBaselineRelease(JSON.parse(readFileSync(target('ascend-boundary-exit.json'),'utf8')),config.ascendBoundary,child?.pid) === true; }
  catch { return false; }
};
// On POSIX, detached children are session/process-group leaders. Keep the
// identity in the durable claim so recovery can explain which group is owned;
// Windows continues to use the Job Object identity below.
let processGroupId = null, sessionId = null;
let resolveClose;
const closedPromise = new Promise((resolve) => { resolveClose = resolve; });
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const closeWithin = (ms) => new Promise((resolve) => {
  const timer = setTimeout(() => resolve(false), Math.max(0, ms));
  closedPromise.then(() => { clearTimeout(timer); resolve(true); });
});
const posixReleaseObserver = (${createPosixGroupReleaseObserver.toString()})({
  probeGroup: () => process.kill(-child.pid, 0),
  readGroupMembers: () => {
    try {
      return readdirSync('/proc').filter((name) => /^\d+$/.test(name)).flatMap((name) => {
        try {
          const stat = readFileSync('/proc/' + name + '/stat', 'utf8');
          const close = stat.lastIndexOf(')');
          if (close < 0) throw new Error('Invalid process-group census row.');
          const fields = stat.slice(close + 2).trim().split(/\s+/);
          return Number(fields[2]) === Number(child.pid) ? [{ pid: Number(name), state: fields[0] }] : [];
        } catch (error) { if (error.code === 'ENOENT' || error.code === 'ESRCH') return []; throw error; }
      });
    } catch { return null; }
  }
});
const groupGone = () => {
  if (!child?.pid) return true;
  if (config.ascendBoundary) return closed && ascendRelease();
  if (process.platform === 'win32' && jobProcess) return closed && jobTerminalReceipt?.release === 'confirmed' && jobTerminalReceipt?.releaseProof?.activeProcessCount === 0;
  if (process.platform === 'win32') return closed && (!cancellation || treeSignalled || exitCode === 0 && exitSignal === null);
  return posixReleaseObserver.observe();
};
const releaseWithin = async (deadline) => {
  for (;;) {
    const confirmed = closed && groupGone();
    if (confirmed || Date.now() >= deadline) return confirmed;
    // The leader's close promise may already be resolved while descendants
    // are still handling their signal. Wait for the owned group itself.
    await wait(Math.min(25, Math.max(0, deadline - Date.now())));
  }
};
const finish = async (confirmed, reason) => {
  if (jobApi) {
    try { stdout = await readFile(target('runner.stdout.raw.log'), 'utf8'); } catch {}
    try { stderr = await readFile(target('runner.stderr.raw.log'), 'utf8'); } catch {}
  }
  await write('runner.stdout.log', stdout);
  await write('runner.stderr.log', stderr);
  await write('execution-exit.json', {
    ownerId: claim.ownerId, supervisorPid: process.pid, pid: child?.pid || null,
    platform: process.platform,
    processGroupId, sessionId,
    jobName: claim.jobName || null, jobObject: Boolean(claim.jobObject),
    ...(jobTerminalReceipt ? { jobTerminalReceipt } : {}),
    ...(claim.executionBoundary ? { executionBoundary: claim.executionBoundary } : {}),
    ...(claim.executionKind === 'target-qualification' ? { executionKind: claim.executionKind,
      qualificationId: claim.qualificationId, qualificationInputDigest: claim.qualificationInputDigest,
      environmentId: claim.environmentId, implementationLanguage: claim.implementationLanguage } : {}),
    ...(observePreparation ? { preparationObservationFrame } : {}),
    exitCode, signal: exitSignal, cancelled: Boolean(cancellation)
      && (cancellation.reason === 'task_deadline' || !(exitCode === 0 && exitSignal === null)),
    cancelReason: cancellation?.reason || null, closed,
    completedAt: confirmed ? new Date().toISOString() : null,
    resourceRelease: { confirmed, status: confirmed ? 'confirmed' : 'quarantined', reason,
      deadline: config.deadlineAt, nextAction: confirmed ? null : 'Inspect or retry cancellation; this execution slot remains occupied.' },
    stdout: stdout.slice(-8192), stderr: stderr.slice(-8192), signalError,
  });
};
const forceStopTreeWithPowerShell = (pid) => new Promise((resolve) => {
  const numericPid = Number(pid);
  if (!Number.isInteger(numericPid) || numericPid <= 0 || closed) return resolve(false);
  const script = [
'$ErrorActionPreference = "Stop"',
'$all = @(Get-CimInstance Win32_Process)',
'$owned = @{}',
'function Collect-Tree([int]$root) {',
'  $item = $all | Where-Object { $_.ProcessId -eq $root } | Select-Object -First 1',
'  if ($null -eq $item) { return }',
'  $owned[$root] = [string]$item.CreationDate',
'  @($all | Where-Object { $_.ParentProcessId -eq $root }) | ForEach-Object { Collect-Tree ([int]$_.ProcessId) }',
'}',
'Collect-Tree ([int]$env:OPERATOR_TREE_PID)',
'if ($owned.Count -eq 0) { exit 17 }',
'$mismatch = $false',
'foreach ($id in @($owned.Keys | Sort-Object -Descending)) {',
'  try { $current = Get-CimInstance Win32_Process -Filter ("ProcessId = " + $id) -ErrorAction Stop } catch { exit 17 }',
'  if ($null -eq $current) { continue }',
'  if ([string]$current.CreationDate -ne $owned[$id]) { $mismatch = $true; continue }',
'  Stop-Process -Id $id -Force -ErrorAction SilentlyContinue',
'}',
'Start-Sleep -Milliseconds 80',
'foreach ($id in $owned.Keys) {',
'  try { $current = Get-CimInstance Win32_Process -Filter ("ProcessId = " + $id) -ErrorAction Stop } catch { exit 17 }',
'  if ($null -ne $current -and [string]$current.CreationDate -eq $owned[$id]) { exit 17 }',
'  if ($null -ne $current -and [string]$current.CreationDate -ne $owned[$id]) { $mismatch = $true }',
'}',
'if ($mismatch) { exit 17 }',
  ].join("; ");
  execFile('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { windowsHide: true, timeout: 2_000, maxBuffer: 64 * 1024, env: { ...process.env, OPERATOR_TREE_PID: String(numericPid) } }, (error) => resolve(!error));
});
const signalTree = (force) => new Promise((resolve) => {
  if (!child?.pid || closed && groupGone()) return resolve(true);
  if (process.platform === 'win32') {
    if (jobApi && jobName) {
      jobApi.terminateJobObject(jobName).then(() => { treeSignalled = true; resolve(true); }).catch((error) => {
        signalError = { code: error.code || 'JOB_OBJECT_TERMINATE_FAILED', message: error.message }; resolve(false);
      });
      return;
    }
    execFile('taskkill.exe', ['/pid', String(child.pid), '/t', ...(force ? ['/f'] : [])],
      { windowsHide: true, timeout: 1_000, maxBuffer: 64 * 1024 }, async (error) => {
        if (!error) return resolve(true);
        signalError = { code: error.code || 'PROCESS_TREE_SIGNAL_FAILED', message: error.message, timedOut: error.killed === true };
        // Fallback validates each PID's CreationDate before stopping it and
        // again afterwards; identity mismatch or a surviving process remains
        // quarantined rather than being reported as released.
        if (!force) return resolve(false);
        forceStopTreeWithPowerShell(child.pid).then(resolve);
      });
  } else {
    // POSIX process-group cancellation remains valid after the group leader
    // exits: descendants may still be alive and are exactly what must be
    // reaped before a task can become terminal. detached:true gives the
    // command its own session/group, so a negative PID cannot hit the
    // supervisor or another task's group.
    try {
      process.kill(-child.pid, force ? 'SIGKILL' : 'SIGTERM');
      treeSignalled = true;
      resolve(true);
    } catch (error) {
      if (error.code === 'ESRCH') return resolve(groupGone());
      signalError = { code: error.code || 'PROCESS_GROUP_SIGNAL_FAILED', message: error.message };
      resolve(false);
    }
  }
});
const stop = async (request) => {
  if (config.ascendBoundary) {
    if (stopping) return;
    stopping = true; cancellation = request; lastNonce = request.nonce;
    try {
      // The trusted launcher owns the NPU child group and must remain alive to
      // wait/reap it. Never SIGKILL the reaper or turn an all-Z group into release.
      try { if (!closed) process.kill(child.pid,'SIGTERM'); } catch (error) { if(error.code!=='ESRCH') signalError={code:error.code,message:error.message}; }
      await closeWithin(6000);
      const confirmed = closed && ascendRelease();
      await finish(confirmed, confirmed ? 'Fixed baseline launcher waited and reaped owned descendants.' : 'Ascend descendant release is unconfirmed.');
    } finally { stopping=false; }
    return;
  }
  if (stopping) return;
  stopping = true;
  cancellation = request;
  lastNonce = request.nonce;
  try {
    const stopStartedAt = Date.now();
    const signalled = await signalTree(false);
    treeSignalled = signalled || treeSignalled;
    const requestedDeadline = Date.parse(request.deadlineAt);
    const taskDeadline = Date.parse(config.deadlineAt);
    let confirmed;
    if (process.platform === 'win32' && jobProcess && signalled
      && Number.isFinite(requestedDeadline) && Number.isFinite(taskDeadline)) {
      // TerminateJobObject is already forceful. A cold second invocation can
      // delay the original complete result after the Job itself has released.
      // Its acknowledgement is not release: closed + the bound zero-member
      // terminal receipt remain mandatory, within the caller's original cap.
      await closeWithin(Math.max(0, Math.min(requestedDeadline, taskDeadline) - Date.now()));
      confirmed = closed && groupGone();
    } else if (process.platform !== 'win32') {
      // Keep the original two cancellation steps and an explicit caller's
      // earlier deadline. Internal deadline/descendant cleanup retains its
      // existing bounded grace; the expired task clock is never renewed.
      const cleanupDeadline = Math.min(stopStartedAt + 2 * config.cancelStepMs,
        Number.isFinite(requestedDeadline) ? requestedDeadline : Infinity);
      confirmed = await releaseWithin(Math.min(stopStartedAt + config.cancelStepMs, cleanupDeadline));
      if (!confirmed) {
        treeSignalled = await signalTree(true) || treeSignalled;
        confirmed = await releaseWithin(cleanupDeadline);
      }
    } else {
      // Legacy requests without a deadline and failed signals keep the strict
      // original escalation path; no guessed or renewed allowance is added.
      await closeWithin(config.cancelStepMs);
      if (!closed || !groupGone()) {
        treeSignalled = await signalTree(true) || treeSignalled;
        await closeWithin(config.cancelStepMs);
      }
      confirmed = closed && groupGone();
    }
    await finish(confirmed, confirmed ? 'Owned process tree exited after cancellation.' : 'Process tree did not confirm exit before the cancellation deadline.');
  } finally { stopping = false; }
};
const initialCancel = await read('cancel-request.json')
  || (Date.now() >= Date.parse(config.deadlineAt) ? { reason: 'task_deadline', nonce: 'deadline' } : null);
if (initialCancel) {
  cancellation = initialCancel; closed = true;
  await finish(true, 'Cancellation was observed before a runner process was created.');
} else {
  try {
    if (process.platform === 'win32' && process.env.OPERATOR_WINDOWS_JOB_OBJECT_MODULE) {
      try { await access(process.env.OPERATOR_WINDOWS_JOB_OBJECT_MODULE); jobApi = await import(pathToFileURL(process.env.OPERATOR_WINDOWS_JOB_OBJECT_MODULE).href); } catch { jobApi = null; }
    }
    const appcontainerRequested = process.env.OPERATOR_PROCESS_BOUNDARY === 'appcontainer';
    if (process.env.OPERATOR_PROCESS_BOUNDARY && !['appcontainer', 'shared-host'].includes(process.env.OPERATOR_PROCESS_BOUNDARY)) {
      throw Object.assign(new Error('Unknown process boundary configuration.'), { code: 'PROCESS_BOUNDARY_CONFIG_INVALID' });
    }
    if (appcontainerRequested && (!jobApi?.jobObjectSupported?.() || !Array.isArray(config.argv))) {
      throw Object.assign(new Error('AppContainer runner requires its Windows supervisor and structured native argv.'), { code: 'APPCONTAINER_SUPERVISOR_REQUIRED' });
    }
    if (config.ascendBoundary) {
      if (process.platform !== 'linux' || !Array.isArray(config.argv)) throw new Error('Ascend file boundary requires Linux and structured runner argv.');
      ascendBoundaryApi = await import(pathToFileURL(config.ascendBoundary.modulePath).href);
      child = spawn(config.ascendBoundary.python, ['-I','-S','-B',config.ascendBoundary.launcher,config.ascendBoundary.planPath,config.ascendBoundary.planDigest],
        {cwd:config.cwd,env:process.env,shell:false,detached:true,stdio:['ignore','pipe','pipe']});
      child.stdout.on('data',chunk=>{stdout=(stdout+chunk).slice(-8*1024*1024);});
      child.stderr.on('data',chunk=>{stderr=(stderr+chunk).slice(-8*1024*1024);});
      child.once('error',error=>{stderr+=error.code+': '+error.message;});
      child.once('close',(code,signal)=>{closed=true;exitCode=code;exitSignal=signal;resolveClose();});
      claim={...claim,supervisorPid:process.pid,pid:child.pid || null,platform:process.platform,
        executionBoundary:{...config.ascendBoundary.binding,planDigest:config.ascendBoundary.planDigest},spawnedAt:new Date().toISOString()};
    } else if (jobApi?.jobObjectSupported?.()) {
      // Job names must be unique per task. Reusing the adapter owner UUID
      // would attach concurrent tasks to one Job and make cancellation unsafe.
      jobName = 'Local\\Acagemm-' + claim.ownerId.replace(/[^a-zA-Z0-9_.-]/g, '_')
        + '-' + path.basename(taskDir).replace(/[^a-zA-Z0-9_.-]/g, '_');
      const comspec = process.env.ComSpec || 'cmd.exe';
      jobProcess = await jobApi.spawnJobObjectProcess({
        filePath: appcontainerRequested || config.cpuRunnerDigest || config.targetQualification ? config.argv[0] : comspec,
        arguments: appcontainerRequested || config.cpuRunnerDigest || config.targetQualification ? jobApi.windowsCommandLine(config.argv.slice(1)) : '/d /s /c "' + config.command + '"',
        ...(appcontainerRequested ? { argv: config.argv } : {}),
        cwd: config.cwd || taskDir, stdoutPath: target('runner.stdout.raw.log'), stderrPath: target('runner.stderr.raw.log'), jobName, tempRoot: taskDir });
      child = { pid: jobProcess.helperPid };
      claim = { ...claim, supervisorPid: process.pid, pid: jobProcess.helperPid || null,
        platform: process.platform, jobName, jobObject: true, spawnedAt: new Date().toISOString() };
      if (appcontainerRequested) {
        // Attach settlement before awaiting startup so a denied boundary cannot
        // create an unhandled rejection or fall through to an ordinary shell.
        jobProcess.result.catch(() => {});
        const ready = await jobProcess.started;
        claim.executionBoundary = ready.executionBoundary;
        claim.runnerPid = ready.pid;
        claim.runnerCreatedAt = ready.processCreatedAt;
      }
      jobProcess.result.then((result) => { jobTerminalReceipt = result; closed = true; exitCode = result.exitCode; exitSignal = null; resolveClose(); })
        .catch((error) => { stderr += error.message; closed = true; exitCode = 1; exitSignal = null; resolveClose(); });
    } else {
      child = observePreparation || config.cpuRunnerDigest || config.targetQualification ? spawn(config.argv[0], config.argv.slice(1), {
        cwd: config.cwd || taskDir, shell: false, detached: true, windowsHide: true,
        env: preparationEnvironment, stdio: ['ignore', 'pipe', 'pipe', 'pipe'],
      }) : spawn(config.command, {
        cwd: config.cwd || taskDir, shell: true, detached: process.platform !== 'win32', windowsHide: true,
        env: process.env, stdio: ['ignore', 'pipe', 'pipe'],
      });
      if (observePreparation) capturePreparationFrame(child.stdio[3]);
      processGroupId = process.platform === 'win32' ? null : child.pid || null;
      sessionId = process.platform === 'win32' ? null : child.pid || null;
      child.stdout?.on('data', (chunk) => { stdout = (stdout + chunk).slice(-8 * 1024 * 1024); });
      child.stderr?.on('data', (chunk) => { stderr = (stderr + chunk).slice(-8 * 1024 * 1024); });
      child.once('error', (error) => { stderr += error.code + ': ' + error.message; });
      child.once('close', (code, signal) => {
        closed = true; exitCode = code; exitSignal = signal; resolveClose();
      });
      claim = { ...claim, supervisorPid: process.pid, pid: child.pid || null,
        platform: process.platform,
        processGroupId, sessionId, processGroupSignal: process.platform === 'win32' ? null : 'negative-pid',
        spawnedAt: new Date().toISOString() };
    }
  await write('execution-claim.json', claim);
  while (!closed || stopping) {
    const request = await read('cancel-request.json');
    const expired = Date.now() >= Date.parse(config.deadlineAt);
    if (!stopping && request && request.nonce !== lastNonce) await stop(request);
    else if (!stopping && expired && !cancellation) await stop({ reason: 'task_deadline', nonce: 'deadline' });
    if (!closed) await wait(40);
  }
  if (!cancellation && !groupGone()) await stop({ reason: 'descendant_cleanup', nonce: 'cleanup' });
  const confirmed = groupGone();
  await finish(confirmed, confirmed ? 'Runner process and owned process tree have exited.' : 'Runner exited but descendant release is unconfirmed.');
  } catch (error) {
    stderr += error.message;
    closed = true; exitCode = 1;
    await finish(false, 'Runner supervision failed before a confirmed release: ' + (error && error.message ? error.message : String(error)));
  }
}
`;
// Reuse the task-owned supervisor for an admission build/load, without queueing
// a graded test or claiming a correctness verdict. Its original receipt is the
// sole resource-release authority.
let preparationReservation = null;
export const createSupervisedPreparationExecutor = ({ root, isBlocked = async () => false, spawnImpl = spawn, environment = process.env } = {}) => {
  if (!root || !path.isAbsolute(root) || path.resolve(root) === path.parse(path.resolve(root)).root) throw new TypeError('Private preparation execution root required.');
  const preparationBinding = input => input?.executionKind === 'target-qualification'
    ? { executionKind: 'target-qualification', qualificationId: input.qualificationId, qualificationInputDigest: input.qualificationInputDigest,
      environmentId: input.environmentId, implementationLanguage: input.implementationLanguage }
    : { preparationId: input?.preparationId, packageDigest: input?.packageDigest, environmentDigest: input?.environmentDigest };
  const validQualificationBinding = bound => bound.executionKind !== 'target-qualification'
    || typeof bound.qualificationId === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(bound.qualificationId)
      && /^sha256:[a-f0-9]{64}$/.test(bound.qualificationInputDigest || '')
      && bound.environmentId === 'local-shared-gpu' && bound.implementationLanguage === 'triton';
  const preparationDirectory = bound => path.join(root,'prepare_'+createHash('sha256').update(JSON.stringify(bound)).digest('hex').slice(0,32));
  const inspect = async (input, expectedOwner = null) => {
    const bound = preparationBinding(input);
    const unknown = code => ({ ...bound, status: 'unknown', error: { code }, resourceRelease: { confirmed: false } });
    if (Object.values(bound).some(value => typeof value !== 'string' || !value) || !validQualificationBinding(bound)) return unknown('PACKAGE_PREPARATION_BINDING_INVALID');
    const directory = preparationDirectory(bound), evidenceRef = path.join(directory,'execution-exit.json');
    let claim, receipt;
    try { [claim, receipt] = await Promise.all([readJson(path.join(directory,'execution-claim.json')), readJson(evidenceRef)]); }
    catch { return unknown('PACKAGE_PREPARATION_RECEIPT_UNREADABLE'); }
    if (!claim || !receipt) return unknown('PACKAGE_PREPARATION_EXIT_UNKNOWN');
    if (expectedOwner !== null && claim.ownerId !== expectedOwner) return unknown('PACKAGE_PREPARATION_RECEIPT_MISMATCH');
    if (Object.entries(bound).some(([key, value]) => claim[key] !== value
      || (bound.executionKind === 'target-qualification' || receipt[key] !== undefined) && receipt[key] !== value)
      || typeof claim.ownerId !== 'string' || !claim.ownerId || receipt.ownerId !== claim.ownerId
      || receipt.pid !== claim.pid || receipt.supervisorPid !== claim.supervisorPid
      || receipt.closed !== true || receipt.resourceRelease?.confirmed !== true
      || !Number.isFinite(Date.parse(receipt.completedAt))) return unknown('PACKAGE_PREPARATION_RECEIPT_MISMATCH');
    if (claim.executionBoundary && !isDeepStrictEqual(receipt.executionBoundary, claim.executionBoundary)) return unknown('PACKAGE_PREPARATION_RECEIPT_MISMATCH');
    if (receipt.noTargetStarted === true) {
      if (claim.pid !== null || claim.supervisorPid !== null || claim.spawnedAt) return unknown('PACKAGE_PREPARATION_RECEIPT_MISMATCH');
    } else {
      const positivePid = value => Number.isInteger(value) && value > 0;
      if (!positivePid(claim.pid) || !positivePid(claim.supervisorPid) || receipt.platform !== claim.platform
        || !['linux', 'darwin', 'freebsd', 'openbsd', 'sunos', 'aix', 'win32'].includes(claim.platform)) return unknown('PACKAGE_PREPARATION_RECEIPT_MISMATCH');
      if (claim.platform === 'win32') {
        const job = receipt.jobTerminalReceipt;
        if (claim.jobObject !== true || receipt.jobObject !== true || typeof claim.jobName !== 'string' || !claim.jobName
          || receipt.jobName !== claim.jobName || job?.jobName !== claim.jobName || job?.helperPid !== claim.pid
          || job?.release !== 'confirmed' || job?.releaseProof?.confirmed !== true || job?.releaseProof?.activeProcessCount !== 0
          || claim.runnerPid !== undefined && job.pid !== claim.runnerPid
          || claim.runnerCreatedAt !== undefined && job.processCreatedAt !== claim.runnerCreatedAt) return unknown('PACKAGE_PREPARATION_RECEIPT_MISMATCH');
      } else if (claim.processGroupId !== claim.pid || receipt.processGroupId !== claim.processGroupId
        || claim.sessionId !== claim.pid || receipt.sessionId !== claim.sessionId || claim.processGroupSignal !== 'negative-pid') {
        return unknown('PACKAGE_PREPARATION_RECEIPT_MISMATCH');
      }
    }
    const status = receipt.noTargetStarted === true || receipt.cancelReason === 'task_deadline' ? 'failed'
      : receipt.cancelled === true ? 'cancelled' : receipt.exitCode === 0 && !receipt.signal ? 'completed' : 'failed';
    return { ...bound, status, completedAt: receipt.completedAt,
      resourceRelease: { confirmed: true, evidenceRef, receiptDigest: 'sha256:'+createHash('sha256').update(JSON.stringify(receipt)).digest('hex') } };
  };
  const barrier = async (ignoreToken = null) => {
    const reservation = preparationReservation;
    if (reservation && reservation.token !== ignoreToken) {
      // The original executor owns this inspection, including its root/binding.
      const original = await reservation.inspect(reservation.binding, reservation.token);
      if (original.resourceRelease?.confirmed === true && preparationReservation === reservation) preparationReservation = null;
      if (preparationReservation && preparationReservation.token !== ignoreToken) return true;
    }
    let names; try { names = await (await import('node:fs/promises')).readdir(root); } catch (error) { if (error.code === 'ENOENT') return false; throw error; }
    for (const name of names) {
      if (!/^prepare_[a-f0-9]{32}$/.test(name)) continue;
      const directory = path.join(root,name), claim = await readJson(path.join(directory,'execution-claim.json'));
      if (!claim) return true;
      if (claim.executionKind === 'target-qualification' && (await inspect(claim)).resourceRelease?.confirmed !== true) return true;
      const receipt = await readJson(path.join(directory,'execution-exit.json'));
      if (receipt?.ownerId !== claim.ownerId || receipt?.resourceRelease?.confirmed !== true || receipt.closed !== true
        || (receipt.noTargetStarted !== true && (receipt.pid !== claim.pid || receipt.supervisorPid !== claim.supervisorPid
          || receipt.platform === 'win32' && receipt.jobObject === true && (receipt.jobTerminalReceipt?.release !== 'confirmed' || receipt.jobTerminalReceipt?.releaseProof?.activeProcessCount !== 0)))) return true;
    }
    return false;
  };
  const execute = async input => {
    const bound = preparationBinding(input);
    if (input?.executionKind && input.executionKind !== 'target-qualification' || !validQualificationBinding(bound))
      throw Object.assign(fail('Unknown or invalid qualification binding.', 'PACKAGE_PREPARATION_BINDING_INVALID', 422), { resourceRelease: { confirmed: true } });
    if (environment.OPERATOR_HARDWARE_DISABLED === '1') throw Object.assign(fail('Preparation execution is disabled before target creation.', 'ACCELERATOR_HARDWARE_DISABLED', 503), { resourceRelease: { confirmed:true } });

    if (!Number.isFinite(Date.parse(input.deadline)) || Date.parse(input.deadline) <= Date.now() || input.signal?.aborted) throw Object.assign(fail('Original preparation deadline expired.', 'PACKAGE_PREPARE_TIMEOUT', 422), { resourceRelease:{confirmed:true} });
    if (!input.command?.executable || !Array.isArray(input.command.argv) || input.command.argv.some(arg=>typeof arg!=='string') || !path.isAbsolute(input.root)) throw Object.assign(fail('Structured preparation command required.', 'PACKAGE_PREPARE_INVALID',422), {resourceRelease:{confirmed:true}});
    const directory = preparationDirectory(bound);
    const token = randomUUID();
    if (await barrier() || preparationReservation) throw Object.assign(fail('Preparation lane occupied.', 'OPERATOR_TEST_QUEUE_BUSY', 409), { retryable:true, resourceRelease:{confirmed:true} });
    preparationReservation = { token, root, binding: bound, inspect };
    let released = false, childClosed = false, child = null;
    const cancel = () => atomicJson(path.join(directory,'cancel-request.json'),{nonce:randomUUID(),reason:'preparation_cancelled',requestedAt:now()}).catch(()=>{});
    try {
      // Reservation becomes visible synchronously before any target can launch.
      if (await barrier(token) || activeExecutions.size || await isBlocked()) throw Object.assign(fail('Existing execution lane became occupied.', 'OPERATOR_TEST_QUEUE_BUSY',409),{resourceRelease:{confirmed:true}});
      await mkdir(root,{recursive:true});
      await mkdir(directory,{recursive:false});
      const claim={schemaVersion:1,ownerId:token,ownerPid:process.pid,pid:null,supervisorPid:null,platform:process.platform,claimedAt:now(),...bound};
      await writeFile(path.join(directory,'execution-claim.json'),JSON.stringify(claim),{flag:'wx'});
      const argv=[input.command.executable,...input.command.argv];
      await atomicJson(path.join(directory,'execution-config.json'),{command:argv.map(quoteCommandArgument).join(' '),argv,cwd:input.root,deadlineAt:input.deadline,cancelStepMs:500,
        ...(bound.executionKind === 'target-qualification' ? { targetQualification: bound } : {}),
        ...(input.capturePreparationObservation === true ? {preparationObservation:{...bound,deadline:input.deadline}} : {})});
      await writeFile(path.join(directory,'runner-supervisor.mjs'),supervisorSource,{flag:'wx'});
      input.signal?.addEventListener('abort',cancel,{once:true});
      child=spawnImpl(process.execPath,[path.join(directory,'runner-supervisor.mjs'),directory],{cwd:directory,windowsHide:true,detached:true,stdio:'ignore',
        env:{...environment,OPERATOR_WINDOWS_JOB_OBJECT_MODULE:path.join(rootDir,'client-runtime','windows-job-object.mjs'),OPERATOR_LOCAL_C500_TASK_DIR:input.root,
          ...(bound.executionKind === 'target-qualification' ? { OPERATOR_TARGET_QUALIFICATION_BINDING: JSON.stringify(bound), OPERATOR_TARGET_QUALIFICATION_DIR: directory } : {})}});
      let spawnError=null;
      child.once('error',error=>{spawnError=error;});child.once('close',()=>{childClosed=true;});child.unref?.();
      const deadline=Date.parse(input.deadline)+5000;
      let receipt,current;
      while(Date.now()<deadline){
        [receipt,current]=await Promise.all([readJson(path.join(directory,'execution-exit.json')),readJson(path.join(directory,'execution-claim.json'))]);
        if(receipt||spawnError)break;
        if(input.signal?.aborted)await cancel();
        await pause(40);
      }
      if(!receipt) return {...bound,buildLoad:{status:'failed',error:{code:spawnError?.code || 'PACKAGE_PREPARATION_EXIT_UNKNOWN'}},resourceRelease:{confirmed:false}};
      const matched=receipt.ownerId===token && current?.ownerId===token && receipt.supervisorPid===child.pid && current.supervisorPid===child.pid
        && receipt.pid===current.pid && receipt.closed===true && receipt.resourceRelease?.confirmed===true
        && (bound.executionKind !== 'target-qualification' || Object.entries(bound).every(([key,value])=>current[key]===value && receipt[key]===value))
        && Number.isFinite(Date.parse(receipt.completedAt)) && (receipt.platform!=='win32' || receipt.jobObject!==true
          || receipt.jobTerminalReceipt?.release==='confirmed' && receipt.jobTerminalReceipt?.releaseProof?.activeProcessCount===0 && receipt.jobTerminalReceipt.jobName===receipt.jobName);
      released=matched;
      let output; try { output=JSON.parse(await readJson(path.join(directory,'runner.stdout.log')) || '{}'); } catch { output={}; }
      const resourceRelease={confirmed:matched,evidenceRef:path.join(directory,'execution-exit.json'),...(matched?{receiptDigest:'sha256:'+createHash('sha256').update(JSON.stringify(receipt)).digest('hex')}:{} )};
      if (bound.executionKind === 'target-qualification') return { ...bound,
        status: matched && receipt.exitCode === 0 && !receipt.signal && !receipt.cancelled ? 'completed' : 'failed',
        qualification: output, resourceRelease };
      const frame=receipt.preparationObservationFrame;
      const times=[current?.claimedAt,current?.spawnedAt,frame?.observedAt,receipt.completedAt,input.deadline].map(Date.parse);
      const validObservation=input.capturePreparationObservation===true && matched && receipt.exitCode===0 && !receipt.signal && !receipt.cancelled
        && frame?.format==='operator-preparation-observation/v1'
        && Object.entries({...bound,deadline:input.deadline}).every(([key,value])=>frame[key]===value)
        && times.every(Number.isFinite) && times[0]<=times[1] && times[1]<=times[2] && times[2]<=times[3] && times[3]<=times[4]
        && frame.targetProbe && typeof frame.targetProbe==='object' && !Array.isArray(frame.targetProbe);
      return {...bound,buildLoad: output?.status==='ready' ? output.buildLoad : {status:'failed',error:output.error || {code:'PACKAGE_PREPARATION_OUTPUT_INVALID'},supervisorExitCode:receipt.exitCode},
        ...(validObservation?{preparationObservation:{format:frame.format,frame:structuredClone(frame),
          supervisor:{...bound,deadline:input.deadline,ownerId:token,pid:receipt.pid,supervisorPid:receipt.supervisorPid,
            claimedAt:current.claimedAt,spawnedAt:current.spawnedAt,completedAt:receipt.completedAt},resourceRelease}}:{}),resourceRelease};
    } catch(error) {
      if(!child) {
        released=true; error.resourceRelease={confirmed:true,reason:'No preparation process was created.'};
        const claim=await readJson(path.join(directory,'execution-claim.json')).catch(()=>null);
        if(claim?.ownerId===token) await atomicJson(path.join(directory,'execution-exit.json'),{ownerId:token,pid:null,supervisorPid:null,closed:true,completedAt:now(),noTargetStarted:true,
          ...(bound.executionKind === 'target-qualification' ? bound : {}),resourceRelease:{confirmed:true}});
      }
      error.resourceRelease ||= {confirmed:false};
      throw error;
    } finally {
      input.signal?.removeEventListener('abort',cancel);
      // Unknown release retains a lane barrier in memory and its durable claim.
      if(released && preparationReservation?.token===token)preparationReservation=null;
    }
  };
  return Object.freeze({execute,inspect,hasBarrier:barrier});
};
