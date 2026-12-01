// Live model/GPU opt-in entry: production API commands, no state-file edits.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { inspectBatch, repository } from './batch-plan.mjs';
import { inspectIndependentExperiment } from '../../client-runtime/experiment-storage.mjs';
import { createExecutionRecords, ensureExecutionClock } from './execution-records.mjs';
import { driveExperiment, stopExperimentResources, auditExperimentQueue } from './drive-experiment.mjs';
import { acquireExecutionLease } from './execution-lease.mjs';
import { preflightIndependentSupervisor } from '../../client-runtime/windows-job-object.mjs';

const [batchRoot, experimentId] = process.argv.slice(2);
const batch = await inspectBatch(path.resolve(batchRoot));
const item = batch.items.find(value => value.experimentId === experimentId);
if (!item) throw new Error('Experiment is not in the frozen batch.');
if (process.env.OPERATOR_HARDWARE_DISABLED === '1' || process.env.OPERATOR_LOCAL_CPU === '1') throw new Error('Live harness refuses hardware-disabled/CPU overrides.');
const experiment = await inspectIndependentExperiment(item);
const batchIdentity = { batchId: batch.batchId, sourceDigest: batch.source.digest, taskSetDigest: batch.taskSetDigest };
const batchClock = await ensureExecutionClock({ rootDir: batch.rootDir, identity: batchIdentity, wallMs: batch.budget.wallMs });
const clock = await ensureExecutionClock({ rootDir: item.rootDir, identity: { ...batchIdentity, experimentId, manifestDigest: item.manifestDigest },
  wallMs: batch.config.budgets.missionWallMs, deadlineMs: Date.parse(batchClock.deadlineAt) });
const journal = await createExecutionRecords(item.rootDir);
const startedAt = new Date().toISOString();
const result = { schemaVersion: 'operator-studio.harness-execution/v1', startedAt,
  batchId: batch.batchId, ...item, systemSourceDigest: batch.source.digest, taskSetDigest: batch.taskSetDigest,
  snapshotDigest: batch.snapshotDigest, clock, status: 'running', queueVerdict: false, publicationEvidence: false,
  cost: null, source: 'production-http-client' };
let client, missionId;
const lease = await acquireExecutionLease({ directory: path.join(repository, '.operator-studio-local'),
  identity: { batchRoot: batch.rootDir, experimentId, manifestDigest: item.manifestDigest }, recover: process.argv.includes('--recover') });
const abort = new AbortController();
process.once('SIGINT', () => abort.abort()); process.once('SIGTERM', () => abort.abort());
// Direct invocation is bounded too. Hard termination deliberately retains the
// lease: process exit is not proof that GPU/model resources have been released.
const deadlineTimer = setTimeout(() => abort.abort(), Math.max(1, Date.parse(clock.deadlineAt) - Date.now()));
const hardTimer = setTimeout(() => process.exit(124), Math.max(60000, Date.parse(clock.deadlineAt) - Date.now() + 60000));
try {
  if (Date.now() >= Date.parse(clock.deadlineAt) && !lease.recoveredFrom) throw Object.assign(new Error('Original execution deadline has expired.'), { code: 'HARNESS_DEADLINE' });
  // A tool session can terminate its enclosing Job, including detached
  // supervisors. Prove independent CPU supervision before any paid provider
  // or GPU work; retain ordinary Runtime compatibility outside this harness.
  const supervisionRequired = process.platform === 'win32' ? '1' : '0';
  process.env.OPERATOR_REQUIRE_INDEPENDENT_SUPERVISOR = supervisionRequired;
  result.supervisorPreflight = await preflightIndependentSupervisor({
    environment: { ...experiment.environment, OPERATOR_REQUIRE_INDEPENDENT_SUPERVISOR: supervisionRequired },
    tempRoot: path.join(item.rootDir, 'runtime/supervisor-preflight'),
  });
  if (!result.supervisorPreflight.ready) {
    result.releaseConfirmed = false; // An incomplete CPU proof cannot release the operational lease either.
    throw Object.assign(new Error(result.supervisorPreflight.detail), {
      code: result.supervisorPreflight.code, details: result.supervisorPreflight,
    });
  }
  // A saved admission receipt is not execution evidence. The Runtime is still
  // queried below, and every command is bound to its actual Mission identity.
  const admissions = (await readdir(item.rootDir)).filter(name => /^admission-\d+\.json$/.test(name));
  const admitted = (await Promise.all(admissions.map(name => readFile(path.join(item.rootDir, name), 'utf8').then(JSON.parse))))
    .some(value => value.status === 'passed' && value.manifestDigest === item.manifestDigest);
  if (!admitted) await promisify(execFile)(process.execPath, ['scripts/local-nvidia-harness/admit-experiment.mjs', batch.rootDir, experimentId],
    { cwd: repository, windowsHide: true, timeout: 90000, maxBuffer: 1024 * 1024 });
  const portFile = path.join(item.rootDir, 'execution-port.json');
  let port;
  try { port = JSON.parse(await readFile(portFile, 'utf8')).port; }
  catch (error) {
    if (error.code !== 'ENOENT') throw error;
    const listener = net.createServer();
    await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
    port = listener.address().port; await new Promise(resolve => listener.close(resolve));
    await writeFile(portFile, JSON.stringify({ port })+'\n', { flag: 'wx' });
  }
  assert.ok(Number.isSafeInteger(port) && port > 0 && port < 65536);
  Object.assign(process.env, experiment.environment, {
    LOCAL_C500_TESTER_HOME: experiment.rootDir, LOCAL_C500_API_PORT: String(port), LOCAL_C500_API_URL: `http://127.0.0.1:${port}`,
    OPERATOR_TEST_BACKEND: 'local-shared-gpu', OPERATOR_LOCAL_C500_MOCK: '0', OPERATOR_LOCAL_C500_SIMULATION: '0', OPERATOR_SIMULATION: '0',
    OPERATOR_MAIN_AGENT_BUDGET_MS: String(batch.config.budgets.mainAgentMs),
    OPERATOR_REQUIRE_INDEPENDENT_SUPERVISOR: supervisionRequired,
  });
  for (const [name, value] of Object.entries(batch.config.configuredModelMapping)) {
    if (!['ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL', 'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL'].includes(name)) throw new Error('Unknown configured model mapping.');
    if (value === null) delete process.env[name]; else process.env[name] = value;
  }
  // These modules capture startup environment on import; import only after binding it.
  client = await import('../../tools/local-c500-tester/production-api.mjs');
  const { deriveTuiViewModel } = await import('../../tools/local-c500-tester/tui-state.mjs');
  const snapshot = await client.loadProductionState();
  const mission = snapshot.state.missions.find(value => value.experiment?.id === experimentId);
  assert.ok(mission, 'The admitted Mission is missing.'); missionId = mission.id; result.missionId = missionId;
  assert.equal(snapshot.state.activeMissionId, missionId);
  const readEvaluation = id => client.api.get(`/api/missions/${encodeURIComponent(id)}/evaluation/export`);
  result.execution = await driveExperiment({ client: { ...client, readEvaluation }, viewModel: deriveTuiViewModel,
    expected: { ...item, batchId: batch.batchId, missionId },
    budget: { deadlineMs: Date.parse(clock.deadlineAt), maxEvidenceRounds: batch.config.budgets.maxEvidenceRoundsPerExperiment },
    journal, signal: abort.signal, onProgress: progress => console.log(JSON.stringify({ experimentId, ...progress })) });
  result.status = 'stopped'; // A stop reason is not a correctness/performance verdict.
} catch (error) {
  result.status = 'failed'; result.error = { code: error.code || null, message: error.message, details: error.details || null };
  process.exitCode = 1;
} finally {
  if (client) {
    try {
      const cleanup = await stopExperimentResources({ client, journal,
        expected: { ...item, batchId: batch.batchId, missionId } });
      result.releaseConfirmed = cleanup.releaseConfirmed;
      result.queueCleanup = cleanup;
      const evaluation = await client.api.get(`/api/missions/${encodeURIComponent(missionId)}/evaluation/export`);
      assert.equal(evaluation.report?.missionId, missionId);
      assert.equal(evaluation.report?.experiment?.manifestDigest, `sha256:${item.manifestDigest}`);
      result.evaluation = await journal.exportEvaluation(evaluation);
      result.generationRuns = evaluation.report.reliability.generationRuns;
      result.tests = evaluation.report.reliability.tests;
      result.memoryAudit = evaluation.report.memory;
      result.queueAudit = auditExperimentQueue(cleanup.tasks, evaluation);
      if (!result.queueAudit.consistent) {
        result.status = 'failed';
        result.error ||= { code: 'HARNESS_QUEUE_TRACE_MISMATCH', message: 'Queue and canonical test identities differ; both records are retained.' };
        process.exitCode = 1;
      }
    } catch (error) {
      result.releaseConfirmed = false; result.cleanupError = { code: error.code || null, message: error.message }; process.exitCode = 1;
    }
    try { result.runtimeStopped = await client.stopProductionRuntime(); }
    catch (error) { result.runtimeStopped = false; result.runtimeStopError = error.message; }
    if (!result.releaseConfirmed || !result.runtimeStopped) { result.status = 'release_unconfirmed'; process.exitCode = 1; }
  }
  try { await inspectBatch(batch.rootDir); result.sourceUnchanged = true; }
  catch (error) { result.sourceUnchanged = false; result.sourceError = error.message; result.status = 'source_changed'; process.exitCode = 1; }
  result.completedAt = new Date().toISOString(); result.durationMs = Date.parse(result.completedAt) - Date.parse(startedAt);
  try { result.leaseReleased = await lease.release({ confirmed: !client && !lease.recoveredFrom && result.supervisorPreflight?.ready !== false || result.releaseConfirmed === true && result.runtimeStopped === true }); }
  catch (error) { result.leaseReleased = false; result.leaseError = error.message; process.exitCode = 1; }
  const report = await journal.saveResult(result);
  clearTimeout(deadlineTimer); clearTimeout(hardTimer);
  console.log(JSON.stringify({ experimentId, status: result.status, execution: result.execution, error: result.error, releaseConfirmed: result.releaseConfirmed, report }));
}
