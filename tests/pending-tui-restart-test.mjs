// Real Ink keyboard navigation, owned Runtime processes and production HTTP.
// Hardware is disabled; the retained simulation adapter supplies queue lifecycle
// fixtures. This verifies recovery/UI identity, not GPU evidence.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, realpath, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { PassThrough } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import { render } from 'ink';

const tempRoot = await realpath(os.tmpdir());
const root = await realpath(await mkdtemp(path.join(tempRoot, 'pending-tui-restart-')));
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const until = async (predicate, label, timeout = 15000) => {
  const end = Date.now() + timeout;
  while (Date.now() < end) { if (await predicate()) return; await delay(40); }
  throw new Error(label);
};
const port = await new Promise(resolve => {
  const server = net.createServer(); server.listen(0, '127.0.0.1', () => {
    const port = server.address().port; server.close(() => resolve(port));
  });
});
Object.assign(process.env, {
  LOCAL_C500_TESTER_HOME: root, LOCAL_C500_API_PORT: String(port),
  OPERATOR_DATA_DIR: path.join(root, 'data'), OPERATOR_RUNTIME_DIR: path.join(root, 'runtime'),
  OPERATOR_TEST_BACKEND: 'local-c500', OPERATOR_RUNTIME_MODE: 'reference-fixture',
  OPERATOR_HARDWARE_DISABLED: '1', OPERATOR_LOCAL_C500_MOCK: '1',
  OPERATOR_LOCAL_C500_SIMULATION: '1', OPERATOR_SIMULATION: '1',
  CLAUDE_COMMAND: path.join(root, 'unavailable-agent'),
  OPERATOR_GPU_PYTHON: path.join(root, 'unavailable-python'), OPERATOR_GPU_NVIDIA_SMI: path.join(root, 'unavailable-smi'),
});
delete process.env.LOCAL_C500_API_URL;
const api = await import('../tools/local-c500-tester/production-api.mjs');
const { main } = await import('../tools/local-c500-tester/tui.mjs');
const { loadTuiState } = await import('../tools/local-c500-tester/tui-state.mjs');
const storage = await import('../client-runtime/state-store.mjs');
const { workspaceManager } = await import('../client-runtime/workspace-manager.mjs');
const { createPendingCandidateStore } = await import('../client-runtime/pending-candidate-store.mjs');
const { normalizeMissionTestMatrix } = await import('../client-runtime/test-spec.mjs');
const { createSemanticSnapshot, freezeSemanticSnapshot } = await import('../client-runtime/semantic-snapshot.mjs');
const { ensureRoundBudgetStarted, ROUND_BUDGET_MS } = await import('../client-runtime/round-budget-contract.mjs');
let ui;
const mount = async () => {
  const stdout = new PassThrough(), stdin = new PassThrough();
  Object.assign(stdout, { rows: 36, columns: 140, isTTY: true });
  Object.assign(stdin, { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
  let output = '', instance;
  stdout.on('data', chunk => { output += chunk.toString(); });
  const done = main({ args: [], services: { ...api, loadTuiState }, stdout,
    renderApp: element => (instance = render(element, { stdout, stderr: stdout, stdin, exitOnCtrlC: false, patchConsole: false })) });
  // Attach immediately so startup failures do not become unhandled rejections.
  let failure; done.catch(error => { failure = error; });
  const text = () => stripVTControlCharacters(output);
  const screen = { text, send: input => stdin.write(input), close: async () => {
    if (instance) { stdin.write('q'); await done; instance.cleanup(); }
    else await done;
    stdin.destroy(); stdout.destroy();
  } };
  ui = screen;
  try {
    await until(() => { if (failure) throw failure; return text().includes('1 个任务'); }, 'TUI did not open its Mission chooser');
  } catch (error) { console.error(text().slice(-6000)); throw error; }
  return screen;
};
try {
  const repository = path.join(root, 'original'); await mkdir(repository);
  const oracle = 'def get_inputs(): return 1\ndef run(x): return x\ndef reference(x): return x\ndef get_test_cases(): return []\ndef get_benchmark_inputs(): return []\n';
  await writeFile(path.join(repository, 'run.py'), oracle);
  await workspaceManager.snapshotGit(['init', '--template='], repository);
  await workspaceManager.snapshotGit(['add', '.'], repository);
  await workspaceManager.snapshotGit(['-c', 'commit.gpgsign=false', 'commit', '-m', 'fixture'], repository);
  const frozenSource = oracle + '# frozen candidate\n';
  const seed = storage.createProductState(); seed.missions = []; seed.activeMissionId = null;
  let state = storage.createMission(seed, {
    title: 'Restart identity', goal: 'reduce latency', operator: 'identity', repository,
    projectRoot: root, hardware: ['C550'], implementation: 'pytorch-python',
    executionMode: 'generate-only', missionPaused: true, missionBudgetMs: 20 * 60_000,
    sourcePolicy: { mode: 'existing-source-project', sourceFiles: [{ path: 'run.py', role: 'entrypoint' }] },
    testMatrix: normalizeMissionTestMatrix({ environments: ['C550'], stages: ['correctness', 'benchmark'], correctnessCases: 4, warmup: 3, repeats: 10 }),
    baseline: { required: true, kind: 'pytorch_reference', oracleRunPy: oracle,
      source: { repository: 'fixture', commit: 'v1', path: 'oracle.py', authority: 'upstream', expandedSingleFile: true } },
  });
  state = await storage.saveState(state);
  assert.equal(state.missions.length, 1);
  const mission = state.missions.find(m => m.id === state.activeMissionId);
  const workspace = await storage.ensureMissionWorkspace(mission.id, repository, { projectRoot: mission.projectRoot });
  await writeFile(path.join(workspace, 'run.py'), frozenSource);
  mission.semanticSnapshot = freezeSemanticSnapshot(createSemanticSnapshot({ mission, semanticDraft: {
    operator: 'identity', inputs: [{ name: 'x', dtype: 'float32', shape: [1] }], outputs: [{ name: 'y', dtype: 'float32', shape: [1] }], math: { formula: 'y=x' },
  } }));
  const diff = await workspaceManager.captureDiff(workspace, { readOnly: true });
  const candidate = { id: 'restart-candidate', patchDigest: diff.digest, sourceRunId: 'restart-generation' };
  state.agent = { ...state.agent, runId: candidate.sourceRunId, status: 'completed', resourceRelease: { confirmed: true } };
  state.patchApplied = true; state.appliedCandidateId = candidate.id; state.candidateEvaluations = [candidate];
  state.missionBudgetStartedAt = new Date().toISOString();
  ensureRoundBudgetStarted(state, { nowMs: Date.now() - ROUND_BUDGET_MS + 20_000 });
  const store = createPendingCandidateStore({ artifactDirForMission: id => storage.artifactDirForMission(id, repository, root) });
  state.iterationStats.pendingValidation = await store.freeze({ state, mission, candidate, workspace, diff });
  state = await storage.saveState(state);
  const pending = structuredClone(state.iterationStats.pendingValidation);
  const deadline = state.iterationStats.roundBudget.deadlineAt;
  const body = { manifestDigest: pending.manifestDigest };
  const route = `/api/missions/${mission.id}/pending-candidate`;
  await writeFile(path.join(workspace, 'run.py'), '# user edit after freezing\n');

  const first = await mount();
  const pid1 = (await api.api.get('/api/health')).__bridge.pid;
  first.send('1'); await until(() => first.text().includes('选择要进入的任务'), 'Mission list missing');
  first.send('\r'); await until(() => first.text().includes('[E]'), 'Mission dashboard missing');
  // Submit through the production HTTP command. The simulation port may produce
  // a fixture result, never live-hardware optimization evidence.
  const submitted = await api.api.post(route + '/submit', body);
  assert.ok(submitted.taskId);
  const queuePath = path.join(root, 'runtime', 'operator-test-queue.jsonl');
  const readTasks = async () => (await readFile(queuePath, 'utf8')).trim().split(/\r?\n/).map(JSON.parse);
  const initialTask = (await readTasks()).find(t => t.taskId === submitted.taskId);
  assert.equal(initialTask.payload.runPy, oracle);
  assert.equal(initialTask.payload.deadline, deadline);
  await first.close(); ui = null;
  await assert.rejects(fetch(api.apiBaseUrl + '/api/health'), 'TUI Q shuts down the owned Runtime');
  assert.equal((await readTasks()).length, 1);
  console.log('PASS actual Ink Mission chooser/open/Q closes its owned Runtime and retains one submitted task');

  // Reopen after the original clock expires. No source edits or clock resets.
  await delay(Math.max(0, Date.parse(deadline) - Date.now() + 100));
  const second = await mount();
  const pid2 = (await api.api.get('/api/health')).__bridge.pid;
  assert.notEqual(pid2, pid1);
  second.send('1'); await until(() => second.text().includes('选择要进入的任务'), 'reopened Mission list missing');
  second.send('\r'); await until(() => second.text().includes('[E]'), 'reopened Mission dashboard missing');
  await until(async () => {
    const snapshot = await loadTuiState();
    return snapshot.tasks.some(t => t.taskId === submitted.taskId && ['completed', 'failed', 'cancelled'].includes(t.status) && t.resourceRelease?.confirmed === true);
  }, 'original queue task did not release after restart');
  const restored = await loadTuiState();
  assert.deepEqual(restored.state.iterationStats.pendingValidation, pending);
  assert.equal(restored.state.iterationStats.roundBudget.deadlineAt, deadline);
  assert.equal((await api.api.post(route + '/submit', body)).taskId, submitted.taskId);
  assert.equal((await readTasks()).length, 1);
  assert.equal((await readTasks())[0].payload.runPy, oracle);
  await until(() => second.text().includes('从候选另建任务'), 'expired candidate action missing');
  second.send('a');
  await until(async () => (await api.api.get('/api/state')).state.missions.length === 2, 'A failed to create a new attempt');
  const after = (await api.api.get('/api/state')).state;
  const child = after.missions.find(m => m.id === after.activeMissionId);
  assert.notEqual(child.id, mission.id); assert.equal(child.missionPaused, true);
  assert.equal(child.attemptOrigin.taskId, submitted.taskId);
  assert.equal(child.attemptOrigin.manifestDigest, pending.manifestDigest);
  assert.equal(child.baseline.evidence, null); assert.equal(child.agent.runId, null);
  assert.equal(await readFile(path.join(storage.workspaceDirForMission(child.id, child.repository, child.projectRoot), 'run.py'), 'utf8'), frozenSource);
  assert.equal(await readFile(path.join(workspace, 'run.py'), 'utf8'), '# user edit after freezing\n');
  assert.equal(await readFile(path.join(repository, 'run.py'), 'utf8'), oracle);
  await until(() => second.text().includes('按 Space 开始生成'), 'new paused attempt banner missing');
  assert.equal((await api.api.post(route + '/new-attempt', body)).missionId, child.id);
  await second.close(); ui = null;
  console.log('PASS reopened Ink finds the original task/clock/bytes; A uses real HTTP/journal/workspace to create one paused linked attempt');
} catch (error) {
  console.error(ui?.text().slice(-7000));
  throw error;
} finally {
  await ui?.close().catch(() => {});
  await api.stopProductionRuntime();
  assert.ok(path.resolve(root).startsWith(tempRoot + path.sep));
  await rm(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
