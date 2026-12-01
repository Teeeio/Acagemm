// Save-only admission through the same Production API used by the TUI.
// It never starts an Agent, submits a test, or edits persisted Runtime state.
import assert from 'node:assert/strict';
import { readFile, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { inspectBatch, sha256 } from './batch-plan.mjs';
import { inspectIndependentExperiment } from '../../client-runtime/experiment-storage.mjs';
import { normalizeMissionTestMatrix } from '../../client-runtime/test-spec.mjs';

const [batchRoot, experimentId] = process.argv.slice(2);
const batch = await inspectBatch(path.resolve(batchRoot));
const item = batch.items.find(member => member.experimentId === experimentId);
if (!item) throw new Error('Experiment not in the frozen batch.');
const experiment = await inspectIndependentExperiment(item);
const listener = net.createServer();
await new Promise(resolve => listener.listen(0, '127.0.0.1', resolve));
const port = listener.address().port;
await new Promise(resolve => listener.close(resolve));
Object.assign(process.env, experiment.environment, {
  LOCAL_C500_TESTER_HOME: experiment.rootDir, LOCAL_C500_API_PORT: String(port),
  LOCAL_C500_API_URL: `http://127.0.0.1:${port}`, OPERATOR_TEST_BACKEND: 'local-shared-gpu',
  OPERATOR_LOCAL_C500_MOCK: '0', OPERATOR_LOCAL_C500_SIMULATION: '0', OPERATOR_SIMULATION: '0',
  OPERATOR_MAIN_AGENT_BUDGET_MS: String(batch.config.budgets.mainAgentMs),
});
const client = await import('../../tools/local-c500-tester/production-api.mjs');
const startedAt = new Date().toISOString();
const report = { schemaVersion: 'operator-studio.harness-api-admission/v1', startedAt,
  batchId: batch.batchId, ...item, systemSourceDigest: batch.source.digest,
  taskSetDigest: batch.taskSetDigest, snapshotDigest: batch.snapshotDigest,
  status: 'pending', modelRequestMade: false, queueVerdict: false, optimizationRuns: 0 };
try {
  await client.ensureProductionRuntime();
  const { state } = await client.api.get('/api/state');
  let mission = state.missions.find(value => value.experiment?.id === experimentId);
  if (!mission) {
    if (state.missions.some(value => value.experiment?.memory)) throw new Error('Foreign Mission already uses this independent store.');
    const projectRoot = path.join(experiment.rootDir, 'projects', 'source');
    const projects = (await client.api.get('/api/projects')).projects;
    const project = projects.find(value => value.root && path.resolve(value.root) === projectRoot)
      || (await client.api.post('/api/projects', { name: experimentId, root: projectRoot, initializeGit: true })).project;
    assert.equal(path.resolve(project.root), projectRoot);
    assert.equal(path.resolve(project.repository), path.join(projectRoot, 'repository'));
    // Seed only source inputs in this newly managed project, never state/store files.
    for (const source of experiment.manifest.sources.filter(value => value.path !== 'mission.json')) {
      const bytes = await readFile(path.join(experiment.inputDir, source.path));
      assert.equal(sha256(bytes), source.sha256);
      const target = path.join(project.repository, source.path);
      try { await writeFile(target, bytes, { flag: 'wx' }); }
      catch (error) {
        if (error.code !== 'EEXIST') throw error;
        assert.equal(sha256(await readFile(target)), source.sha256, 'Existing project source differs; do not overwrite it.');
      }
    }
    const specification = { ...experiment.manifest.configuration.specification,
      repository: project.repository, projectRoot: project.root, start: false,
      experiment: { id: experimentId, batchId: batch.batchId, taskId: item.taskId,
        replicate: item.replicate, condition: item.condition, manifestDigest: `sha256:${item.manifestDigest}` } };
    const saved = await client.importMissionSpecification(specification);
    assert.equal(saved.started, false);
    mission = saved.state.missions.find(value => value.id === saved.missionId);
  }
  assert.equal(mission.experiment.batchId, batch.batchId);
  assert.equal(mission.experiment.taskId, item.taskId);
  assert.equal(mission.experiment.replicate, item.replicate);
  assert.equal(mission.experiment.manifestDigest, `sha256:${item.manifestDigest}`);
  assert.equal(mission.experiment.memory.storageExperimentId, item.experimentId);
  assert.equal(mission.experiment.memory.initialSnapshotDigest, `sha256:${batch.snapshotDigest}`);
  assert.equal(mission.experiment.condition, item.condition);
  assert.equal(mission.agent?.runId, null);
  assert.equal(mission.missionPaused, true);
  assert.equal(mission.executionMode, 'generate-only');
  assert.equal(mission.missionBudgetMs, batch.config.budgets.missionWallMs);
  const expected = experiment.manifest.configuration.specification;
  assert.deepEqual(mission.sourcePolicy.sourceFiles, expected.sourceFiles);
  assert.deepEqual(mission.testMatrix, normalizeMissionTestMatrix(expected.testMatrix));
  assert.equal((await client.api.get('/api/operator-tests')).tasks.length, 0);
  const evaluation = await client.api.get(`/api/missions/${mission.id}/evaluation/export`);
  assert.equal(evaluation.report.experiment.id, experimentId);
  assert.equal(evaluation.report.reliability.generationRuns, 0);
  assert.equal(evaluation.report.reliability.tests.total, 0);
  await inspectBatch(batch.rootDir); // changed code during admission invalidates this attempt
  Object.assign(report, { status: 'passed', missionId: mission.id, projectId: mission.projectId,
    traceHead: evaluation.report.source.traceHead, sourceFiles: mission.sourcePolicy.sourceFiles });
} catch (error) {
  Object.assign(report, { status: 'failed', error: { code: error.code || null, message: error.message, stack: error.stack } });
  process.exitCode = 1;
} finally {
  report.runtimeStopped = await client.stopProductionRuntime();
  report.completedAt = new Date().toISOString();
  report.durationMs = Date.parse(report.completedAt) - Date.parse(startedAt);
  const filename = `admission-${Date.now()}.json`;
  await writeFile(path.join(experiment.rootDir, filename), JSON.stringify(report, null, 2) + '\n', { flag: 'wx' });
  console.log(JSON.stringify({ ...report, report: path.join(experiment.rootDir, filename) }));
}
