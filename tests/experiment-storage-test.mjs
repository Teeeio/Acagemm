// Real storage + production HTTP; provider spawn is a fixture, no model/GPU work.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import * as fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import { spawn } from 'node:child_process';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { setTimeout as delay } from 'node:timers/promises';
import { freezeExperienceSnapshot, createIndependentExperiment, inspectIndependentExperiment, inspectExperimentEnvironment } from '../client-runtime/experiment-storage.mjs';
import { createExperienceRepository } from '../client-runtime/experience-repository.mjs';
import { createExperienceService } from '../client-runtime/application/experience-service.mjs';
import { createClaudeClient } from '../client-runtime/claude-client.mjs';

const root = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'operator-independent-experiment-')));
let child;
let api;
let serial = 0;
const service = (directory) => createExperienceService({ repository: createExperienceRepository({ rootDir: directory }),
  now: () => '2026-10-04T00:00:00.000Z', createId: () => `exp-${++serial}` });
const guidance = (content) => ({ projectId: 'project-a', visibility: 'project', title: 'Isolated learning',
  content, author: 'test', scope: { operator: 'affine' } });
const query = { projectId: 'project-a', missionId: 'mission-test', roundId: 'round-2', scope: { operator: 'affine' } };
const rejectIsolation = (fn) => assert.rejects(fn, { code: 'EXPERIMENT_ISOLATION_INVALID' });
const inspect = (item) => inspectIndependentExperiment({ rootDir: item.rootDir, manifestDigest: item.manifestDigest });
const stop = async () => {
  const stopping = child;
  if (!stopping || stopping.exitCode !== null || stopping.signalCode !== null) return;
  let timer;
  const exited = new Promise((resolve) => stopping.once('exit', resolve));
  stopping.kill('SIGTERM');
  try {
    await Promise.race([exited, new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('Runtime stop deadline')), 5000); })]);
  } finally { clearTimeout(timer); }
};
const start = async (item, overrides = {}, expectFailure = false) => {
  const listener = net.createServer();
  await new Promise((resolve) => listener.listen(0, '127.0.0.1', resolve));
  const port = listener.address().port;
  await new Promise((resolve) => listener.close(resolve));
  let stderr = '';
  child = spawn(process.execPath, ['client-runtime/local-server.mjs'], {
    cwd: path.resolve(import.meta.dirname, '..'), windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'],
    env: { ...process.env, ...item.environment, API_PORT: String(port), SERVE_WEB: 'false',
      OPERATOR_AUTO_TICK: '0', OPERATOR_RUNTIME_OWNER_PID: String(process.pid),
      OPERATOR_HARDWARE_DISABLED: '1', OPERATOR_TEST_BACKEND: 'none', ...overrides },
  });
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  api = async (route, body, expectedCode = null) => {
    // Mutations can execute real Git/workspace steps; this is only the CPU fixture transport allowance.
    const timeoutMs = body ? 15000 : 3000;
    const response = await fetch(`http://127.0.0.1:${port}${route}`, { signal: AbortSignal.timeout(timeoutMs),
      ...(body ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) } : {}) });
    const result = await response.json();
    if (expectedCode) {
      assert.equal(response.status, 409, JSON.stringify(result));
      assert.equal(result.code, expectedCode, JSON.stringify(result));
    } else assert.ok(response.ok, JSON.stringify(result));
    return result;
  };
  for (let index = 0; index < 200; index++) {
    if (child.exitCode !== null) {
      if (expectFailure) { assert.match(stderr, /EXPERIMENT_ISOLATION_INVALID/); return; }
      throw new Error(stderr);
    }
    if (!expectFailure) try { return await api('/api/health'); } catch { /* listener pending */ }
    await delay(50);
  }
  throw new Error(`Runtime startup deadline: ${stderr}`);
};

try {
  const originalDir = path.join(root, 'original');
  await service(originalDir).create(guidance('frozen starting advice'));
  const originalFile = path.join(originalDir, 'experiences.json');
  const originalBytes = await fs.readFile(originalFile);
  const frozen = await freezeExperienceSnapshot({ snapshotPath: path.join(root, 'snapshot.json'),
    repository: createExperienceRepository({ rootDir: originalDir }) });
  const files = { 'run.py': '# initial candidate\n', 'oracle.py': '# independent reference\n' };
  const input = { ...frozen, files, configuration: { task: 'affine', budgetMs: 900000 } };
  const a = await createIndependentExperiment({ ...input, rootDir: path.join(root, 'A'), experimentId: 'A' });
  await service(a.experienceDir).create(guidance('only A learned this'));
  const b = await createIndependentExperiment({ ...input, rootDir: path.join(root, 'B'), experimentId: 'B' });
  assert.equal((await service(a.experienceDir).retrieve(query)).items.length, 2);
  assert.deepEqual((await service(b.experienceDir).retrieve(query)).items.map((item) => item.content), ['frozen starting advice']);
  assert.equal((await inspect(a)).currentExperienceRecords, 2, 'resume must not reset learned history');
  assert.equal((await inspect(b)).currentExperienceRecords, 1);
  assert.deepEqual(await fs.readFile(originalFile), originalBytes);
  assert.equal(a.manifest.sourceDigest, b.manifest.sourceDigest);
  assert.notEqual(a.manifestDigest, b.manifestDigest);
  await assert.rejects(createIndependentExperiment({ ...input, rootDir: a.rootDir, experimentId: 'A' }), { code: 'EEXIST' });
  await rejectIsolation(() => createIndependentExperiment({ ...input, rootDir: path.join(root, 'bad-digest'), experimentId: 'bad', snapshotDigest: '0'.repeat(64) }));
  for (const name of ['../run.py', 'CLAUDE.md', '.claude/settings.json', '.git/config', 'NUL.py']) {
    await rejectIsolation(() => createIndependentExperiment({ ...input, rootDir: path.join(root, 'bad-path'), experimentId: 'bad', files: { [name]: 'unsafe' } }));
  }
  await rejectIsolation(() => inspectExperimentEnvironment({ ...a.environment, OPERATOR_RUNTIME_DIR: b.runtimeDir }));
  assert.equal(a.manifest.agentPolicy, 'claude-controlled-confined-fresh-session-v3');
  assert.equal(b.manifest.agentPolicy, 'claude-controlled-confined-fresh-session-v3');
  assert.equal((await inspectExperimentEnvironment(a.environment)).agentPolicy, 'claude-controlled-confined-fresh-session-v3');
  for (const [version, agentPolicy] of [
    ['v1', 'claude-bare-confined-fresh-session-v1'],
    ['v2', 'claude-safe-mode-confined-fresh-session-v2'],
  ]) {
    const legacy = await createIndependentExperiment({ ...input, rootDir: path.join(root, `legacy-policy-${version}`), experimentId: `legacy-policy-${version}` });
    assert.equal(legacy.manifest.agentPolicy, 'claude-controlled-confined-fresh-session-v3');
    const legacyBytes = JSON.stringify({ ...legacy.manifest, agentPolicy });
    const legacyPath = path.join(legacy.rootDir, 'experiment.json');
    await fs.writeFile(legacyPath, legacyBytes); // Fixture for an independently pinned historical policy.
    const legacyDigest = createHash('sha256').update(legacyBytes).digest('hex');
    const inspected = await inspectIndependentExperiment({ rootDir: legacy.rootDir, manifestDigest: legacyDigest });
    assert.equal(inspected.manifest.agentPolicy, agentPolicy, 'Historical v1/v2 inputs remain readable');
    assert.equal(inspected.manifest.configurationDigest, legacy.manifest.configurationDigest);
    assert.equal(inspected.manifest.createdAt, legacy.manifest.createdAt);
    await rejectIsolation(() => inspectExperimentEnvironment({ ...legacy.environment, OPERATOR_EXPERIMENT_MANIFEST_SHA256: legacyDigest }));
    assert.equal(await fs.readFile(legacyPath, 'utf8'), legacyBytes, 'Inspection/rejected startup cannot rewrite historical policy or clocks');
  }
  const missingStore = path.join(b.experienceDir, 'experiences.json');
  await fs.rename(missingStore, missingStore + '.saved');
  await assert.rejects(inspect(b), { code: 'ENOENT' });
  await fs.rename(missingStore + '.saved', missingStore);
  await fs.writeFile(path.join(b.inputDir, 'run.py'), '# changed\n');
  await rejectIsolation(() => inspect(b));
  await fs.writeFile(path.join(b.inputDir, 'run.py'), files['run.py']);
  await fs.writeFile(path.join(b.inputDir, 'CLAUDE.md'), 'unrecorded memory');
  await rejectIsolation(() => inspect(b));
  await fs.unlink(path.join(b.inputDir, 'CLAUDE.md'));
  console.log('PASS fixed snapshot, source preservation, within-experiment learning, independent restart, identity/path/corruption refusal');

  // Production API uses the isolated stores rather than merely logging a condition flag.
  let health = await start(a);
  assert.equal(health.__bridge.experimentIsolation.experimentId, 'A');
  assert.equal(health.__bridge.experimentIsolation.currentExperienceRecords, 2);
  const projectA = (await api('/api/projects', { name: 'A', root: path.join(a.rootDir, 'project'), initializeGit: true })).project;
  const apiGuidance = { title: 'A HTTP learning', content: 'specific to A', author: 'engineer', scope: { operator: 'affine' } };
  await api(`/api/projects/${projectA.id}/experiences`, apiGuidance);
  assert.equal((await api(`/api/projects/${projectA.id}/experiences`)).experiences.length, 1);
  const stateA = (await api('/api/state')).state;
  assert.equal(stateA.currentBest.candidateId, null);
  assert.equal(stateA.agent.runId, null);
  assert.equal(stateA.runHistory.length, 0);
  await stop();
  health = await start(b);
  assert.equal(health.__bridge.experimentIsolation.experimentId, 'B');
  const projectsB = (await api('/api/projects')).projects;
  assert.ok(!projectsB.some((item) => item.id === projectA.id));
  const projectB = (await api('/api/projects', { name: 'B', root: path.join(b.rootDir, 'project'), initializeGit: true })).project;
  assert.equal((await api(`/api/projects/${projectB.id}/experiences`)).experiences.length, 0);
  const createBody = { goal: 'test trusted experiment binding', repository: projectB.repository,
    projectRoot: projectB.root, missionPaused: true, experiment: { id: 'HTTP-experiment-B' } };
  const createdB = (await api('/api/missions', createBody)).state;
  const missionB = createdB.missions.find(item => item.id === createdB.activeMissionId);
  assert.equal(missionB.experiment.memory.storageExperimentId, 'B');
  assert.equal(missionB.experiment.memory.initialSnapshotDigest, `sha256:${frozen.snapshotDigest}`);
  assert.equal(missionB.experiment.memory.recordCountAtCreation, 1);
  assert.equal(missionB.experiment.condition, 'local-only', 'server supplies the actual condition');
  await api('/api/missions', createBody, 'EXPERIMENT_MEMORY_CONFLICT');
  await stop();
  await start(b);
  const restartedB = (await api('/api/state')).state.missions.find(item => item.id === missionB.id);
  assert.deepEqual(restartedB.experiment, missionB.experiment, 'normal snapshot recovery retains trusted binding');
  await stop();
  health = await start(a);
  assert.equal(health.__bridge.experimentIsolation.currentExperienceRecords, 3);
  assert.equal((await api(`/api/projects/${projectA.id}/experiences`)).experiences[0].content, 'specific to A');
  await api('/api/missions', { ...createBody, repository: projectA.repository, projectRoot: projectA.root }, 'EXPERIMENT_MEMORY_CONFLICT');
  await stop();
  await start(a, { OPERATOR_RUNTIME_DIR: b.runtimeDir }, true);
  console.log('PASS real HTTP A/B store and project isolation, A restart retention, startup mismatch refusal');

  const chain = await createIndependentExperiment({ ...input, rootDir: path.join(root, 'chain'), experimentId: 'chain', memoryMode: 'continuous-chain' });
  await start(chain);
  const chainProject = (await api('/api/projects', { name: 'chain', root: path.join(chain.rootDir, 'project'), initializeGit: true })).project;
  const chainBody = { ...createBody, repository: chainProject.repository, projectRoot: chainProject.root };
  const chainState1 = (await api('/api/missions', chainBody)).state;
  const chainMission1 = chainState1.missions.find(item => item.id === chainState1.activeMissionId);
  await api(`/api/projects/${chainProject.id}/experiences`, apiGuidance);
  const chainState2 = (await api('/api/missions', chainBody)).state;
  const chainMission2 = chainState2.missions.find(item => item.id === chainState2.activeMissionId);
  assert.equal(chainMission2.experiment.memory.memberIndex, 2);
  assert.equal(chainMission2.experiment.memory.previousMissionId, chainMission1.id);
  assert.equal(chainMission2.experiment.memory.recordCountAtCreation, 2);
  assert.notEqual(chainMission2.id, chainMission1.id);
  assert.equal(chainState2.currentBest.candidateId, null);
  assert.equal(chainState2.runHistory.length, 0, 'new chain member retains guidance, not prior candidate/round state');
  await stop();
  console.log('PASS production Mission binding/restart, pre-run contamination refusal and separate continuous chain');

  const providerCalls = [];
  const authenticationCalls = [];
  const client = createClaudeClient({ experimentIsolation: true, experimentRoot: a.rootDir,
    fenceRegistryDir: path.join(a.rootDir, 'execution-retirement-fences'),
    command: 'claude-test', bridgeDir: a.environment.OPERATOR_BRIDGE_DIR, hostConfigDir: path.join(root, 'missing-host'),
    execFileImpl: (_command, args, options, callback) => {
      if (args.includes('status')) authenticationCalls.push({ args, env: options.env });
      callback(null, args[0] === '--version' ? '2.1.289 (Claude Code)' : '{"loggedIn":true}', '');
    },
    spawnImpl: (_command, args, options) => {
      providerCalls.push({ args, ...options });
      const process = new EventEmitter();
      process.stdout = new PassThrough(); process.stderr = new PassThrough(); process.stdin = new PassThrough();
      process.stdin.resume();
      process.stdin.on('finish', () => setTimeout(() => {
        process.stdout.end('{"type":"result","subtype":"success","is_error":false,"result":"ok"}\n');
        process.emit('close', 0, null);
      }, 10));
      return process;
    },
  });
  const workspace = path.join(a.rootDir, 'project', 'repository');
  await client.describe({ refresh: true });
  await client.start({ runId: 'isolated_A', missionId: 'mission-a', workspace, goal: 'Use explicit round facts', resumeThreadId: 'foreign-session',
    environment: { CLAUDE_CODE_DISABLE_AUTO_MEMORY: '0', CLAUDE_CODE_SIMPLE: '1' } });
  for (let index = 0; index < 100; index++) {
    if ((await client.readRun('isolated_A')).diagnostics?.close?.exitCode === 0) break;
    await delay(10);
  }
  const run = await client.readRun('isolated_A');
  assert.equal(run.status, 'completed');
  assert.equal(run.diagnostics.close.exitCode, 0);
  assert.equal(run.enforcedSurface.experimentIsolation.resumeHintDiscarded, true);
  assert.ok(providerCalls[0].args.includes('--safe-mode'));
  assert.ok(!providerCalls[0].args.includes('--restricted'), 'No-tools branch preserves its safe-mode launch contract');
  assert.ok(!providerCalls[0].args.includes('--bare'));
  assert.equal(providerCalls[0].env.CLAUDE_CODE_SIMPLE, '0');
  assert.equal(authenticationCalls.length, 2);
  for (const probe of authenticationCalls) {
    assert.ok(probe.args.includes('--safe-mode'));
    assert.equal(probe.env.CLAUDE_CODE_SIMPLE, '0');
    assert.equal(probe.env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, '1');
  }
  assert.ok(!providerCalls[0].args.includes('--resume'));
  assert.equal(providerCalls[0].args[providerCalls[0].args.indexOf('--permission-mode') + 1], 'dontAsk');
  const approvals = providerCalls[0].args[providerCalls[0].args.indexOf('--allowedTools') + 1];
  assert.ok(approvals.includes('Edit('));
  assert.ok(!approvals.split(',').some((item) => ['Edit', 'Write'].includes(item)), 'never globally auto-approve writes');
  assert.equal(providerCalls[0].env.CLAUDE_CODE_DISABLE_AUTO_MEMORY, '1');
  const settings = JSON.parse(await fs.readFile(path.join(providerCalls[0].env.CLAUDE_CONFIG_DIR, 'settings.json'), 'utf8'));
  assert.equal(settings.autoMemoryEnabled, false);
  assert.equal(settings.permissions.blockReadsOutsideWorkingDirectories, true);
  await rejectIsolation(() => client.start({ runId: 'foreign_read', missionId: 'mission-a', workspace, goal: 'must refuse', readOnlyDirectories: [b.rootDir] }));
  assert.equal(providerCalls.length, 1);
  console.log('PASS provider fresh-session args, explicit settings, forced memory-off and foreign experiment read-root refusal (spawn fixture only)');
} finally {
  await stop();
  assert.ok(root.startsWith(path.join(await fs.realpath(os.tmpdir()), 'operator-independent-experiment-')));
  await fs.rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
