// Independent Phase 1 acceptance: two production rounds, connected only through production
// projection/archive/prepare/runtime ports.
//
// What is REAL here (no hand-filled connectivity evidence):
//   - ExperienceService + domain contract (createExperienceService / experience-contract.mjs).
//   - Experience repository: the real filesystem repository (createExperienceRepository) on a
//     per-test temp root. It is wrapped in a read-counting port proxy ONLY to observe reads;
//     the storage itself is not replaced.
//   - Mission lifecycle: createMissionProjectState().createMission / resetMissionRunState,
//     i.e. the production archive that produces roundFacts.
//   - Result projection: applyOperatorTestSnapshot on a hand-built fixture matching the queue
//     snapshot shape from tools/local-shared-gpu-runner.py (targetProbe/device/driverVersion), and the
//     production shared-GPU observation verifier.
//   - Round orchestration: createMainRoundOrchestrationService + createAgentRoundService, and
//     the production round budget contract.
//   - Manual path: agent-commands 'runs.prepare' capture/replay.
//   - Prompt/authored prompt: production createAgentRuntime, which builds and audits the exact
//     string handed to the provider start port.
//   - Starting source: a real per-scenario Git initial commit with minimal run.py. Runtime
//     captures its actual bytes. R2 CPU receipt fixtures bind that exact source to the
//     retained parent only after R1 feedback has been archived; no GPU result is claimed.
//
// What is an injected PORT DOUBLE:
//   - the Agent provider client (claude/codex). It captures `start.goal`; no Agent process runs.
//   - the local-shared-gpu execution adapter (no GPU is executed); the RESULT SHAPE is the real
//     runner shape, and the queue/projection/verification path downstream is production code.
//   - package admission/readTask, checkpoint creation and rejected-round recovery ports.
//     Runtime workspace boundaries use real temp directories; this test does not perform a
//     real Git rollback. Recovery behavior itself has a separate module test and live evidence.
//
// iterationContext / roundFacts / resolvedTarget are never assigned by this test. They are only
// read back after production code produces them.
import assert from 'node:assert/strict';
import { measuredParentFixture } from './measured-parent-fixture.mjs';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { canonicalJson, contentDigest, validateExecutionManifest } from '../client-runtime/execution-package-contract.mjs';
import { freezeSemanticSnapshot } from '../client-runtime/semantic-snapshot.mjs';

const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'operator-round-feedback-'));
process.env.OPERATOR_RUNTIME_DIR = path.join(tempRoot, 'runtime');
process.env.OPERATOR_DATA_DIR = path.join(tempRoot, 'data');
delete process.env.OPERATOR_RUNTIME_MODE;

const sha256Hex = (value) => createHash('sha256').update(value, 'utf8').digest('hex');
const digest = (label) => `sha256:${sha256Hex(label)}`;
const clock = Date.parse('2026-09-12T00:00:00.000Z');
const iso = (ms = clock) => new Date(ms).toISOString();
const executeFile = promisify(execFile);
let idCounter = 0;

// Original CPU fixture task, declared before submission and never inferred from
// a later lookup. Counts/profiles retain the existing feedback test contract.
const affineTaskMatrix = (correctnessCases) => ({ correctnessCases,
  correctness: { tensors: { inputs: [{ name: 'x', dtype: 'float32', shape: ['N'] }],
    outputs: [{ name: 'out', dtype: 'float32', shape: ['N'] }] } },
  benchmark: { shapes: [1024, 16, 1025].map((N, index) => ({
    name: ['primary', 'small', 'boundary'][index], dims: { N }, inputShapes: { x: [N] },
  })) },
});
const originalPackage = ({ mission, candidateId, patchDigest, binding }) => {
  const testSpec = structuredClone(mission.semanticSnapshot.testSpec);
  assert.deepEqual(testSpec, mission.testMatrix.testSpec);
  const source = 'def run(x):\n    return x * 1.0 + 0.0\n';
  const layers = [ ['candidate', { 'run.py': source }], ['dependency', {}],
    ['acceptance', { 'oracle.py': source, 'testSpec.json': canonicalJson(testSpec) }] ]
    .map(([role, contents]) => {
      const files = Object.entries(contents).sort(([a], [b]) => a.localeCompare(b)).map(([name, bytes]) => ({
        path: name, digest: contentDigest(bytes), size: Buffer.byteLength(bytes), type: 'file',
      }));
      return { role, id: role, files, digest: contentDigest(canonicalJson({ role, files })) };
    });
  const manifest = validateExecutionManifest({ format: 'operator-execution-package/v1', schemaVersion: 1,
    language: 'python', adapter: structuredClone(binding.adapter), target: structuredClone(binding.target),
    build: structuredClone(binding.build), binding: { missionId: mission.id, workspaceId: mission.id,
      candidateId, candidateDigest: patchDigest }, environment: { id: 'feedback-cpu-fixture', digest: binding.environmentDigest },
    entrypoints: { candidate: 'run.py', acceptance: 'oracle.py' }, layers,
    acceptance: { digest: layers[2].digest, testSpecDigest: contentDigest(canonicalJson(testSpec)),
      semanticDigest: mission.semanticSnapshot.digest },
  });
  binding.acceptanceDigest = manifest.acceptance.digest;
  binding.packageDigest = contentDigest(canonicalJson(manifest));
  return { manifest, testSpec, semanticBinding: { semanticSnapshotId: mission.semanticSnapshot.snapshotId,
    semanticDigest: manifest.acceptance.semanticDigest, testSpecDigest: manifest.acceptance.testSpecDigest } };
};

try {
  const { createMissionProjectState, selectRoundFactsForPrompt } = await import('../client-runtime/mission-project-state.mjs');
  const { applyOperatorTestSnapshot } = await import('../client-runtime/operator-test-evidence.mjs');
  const { createCoverage } = await import('../client-runtime/correctness-coverage.mjs');
  const { createExperienceRepository } = await import('../client-runtime/experience-repository.mjs');
  const { createExperienceService } = await import('../client-runtime/application/experience-service.mjs');
  const { createRoundExperienceService } = await import('../client-runtime/application/round-experience-service.mjs');
  const { createSharedGpuExperienceVerifier } = await import('../client-runtime/application/shared-gpu-experience-verifier.mjs');
  const { createAgentRoundService } = await import('../client-runtime/application/agent-round-service.mjs');
  const { createMainRoundOrchestrationService } = await import('../client-runtime/application/main-round-orchestration-service.mjs');
  const { createAgentRuntime } = await import('../client-runtime/agent-runtime.mjs');
  const { createAgentCommands } = await import('../client-runtime/application/agent-commands.mjs');
  const { ensureRoundBudgetStarted, completeRoundBudget, ROUND_BUDGET_MS } = await import('../client-runtime/round-budget-contract.mjs');
  const { remainingMissionBudgetMs } = await import('../client-runtime/iteration-loop.mjs');
  const { isManagedWorkspaceRuntimeMode } = await import('../client-runtime/agent-runtime/capabilities.mjs');
  const { appendRuntimeEvent, addAuditEvent } = await import('../client-runtime/runtime-events.mjs');
  const { EXPERIENCE_LIMITS } = await import('../client-runtime/experience-contract.mjs');

  assert.equal(ROUND_BUDGET_MS, 15 * 60 * 1000);
  const timers = { setTimeout: (cb, ms) => setTimeout(cb, ms), clearTimeout: (handle) => clearTimeout(handle) };

  // ---------------------------------------------------------------------------
  // Real-shape snapshot builder (mirrors tools/local-shared-gpu-runner.py output).
  // ---------------------------------------------------------------------------
  const buildSnapshot = ({ taskId, missionId, queueRunId, candidateId, patchDigestRaw, binding, original = null, primaryValue = 11.264, architecture = 'sm86', hardware = 'nvidia-gpu', driverVersion = '551.78', device = 'NVIDIA GeForce RTX 3060 Laptop GPU', correctnessPassed = true, error = null, status = 'completed', purpose = 'candidate', includeExperienceEvidence = true }) => {
    const evidence = {
      missionId, candidateId, runId: queueRunId, patchDigest: `sha256:${patchDigestRaw}`,
      packageDigest: binding.packageDigest, environmentDigest: binding.environmentDigest, acceptanceDigest: binding.acceptanceDigest,
      hardware, executionMode: 'gpu', outcome: correctnessPassed ? 'passed' : 'failed', operation: 'test', liveHardware: true,
      ...(architecture ? { architecture } : {}),
    };
    const cases = ['minimal', 'representative', 'boundary', 'ragged'].map((name) => ({
      case: name, dtype: 'float32', maxDiff: 1e-6, rmse: 1e-7, cosDiff: 1e-8, passed: correctnessPassed,
    }));
    // The Accept Gate only accepts a pass that proves full coverage, so this stand-in
    // for the shared-GPU runner's record carries the manifest the real runner writes:
    // a failure at case 3 aborted there, and the skipped cases stay visible instead of
    // being hidden behind the contract's requested count.
    const correctness = {
      passed: correctnessPassed, total: 4, executedCases: correctnessPassed ? 4 : 3,
      passedCases: correctnessPassed ? 4 : 2,
      failedCase: correctnessPassed ? null : 3, failedCaseName: correctnessPassed ? null : 'boundary',
      failedCaseCategory: correctnessPassed ? null : 'boundary', caseResults: cases,
      error: correctnessPassed ? null : 'boundary case mismatch',
      coverage: createCoverage({
        required: 4, planned: 4, executed: correctnessPassed ? 4 : 3, passed: correctnessPassed ? 4 : 2,
        skippedReason: correctnessPassed ? null : 'suffix_failed',
      }),
    };
    const measurements = [
      { environment: 'local-shared-gpu', metric: 'latency p50', profile: 'primary', value: primaryValue, unit: 'us', samples: 10, warmup: 3, p95: primaryValue * 1.08, correctness },
      { environment: 'local-shared-gpu', metric: 'latency p50', profile: 'small', value: primaryValue * 0.87, unit: 'us', samples: 10, warmup: 3, p95: primaryValue, correctness },
    ];
    const environment = {
      requested: ['local-shared-gpu'], runtime: 'local-shared-gpu-runner/v1', service: 'local-shared-gpu-adapter',
      source: 'local-shared-gpu', hardware, executionMode: 'gpu', liveHardware: true, publishable: false,
      ...(architecture ? { architecture } : {}), device, driverVersion,
      targetProbe: { deviceName: device, driverVersion, architecture },
    };
    return {
      taskId, status, progress: status === 'completed' ? 100 : 40, completedAt: iso(), durationMs: 2000,
      resourceRelease: { confirmed: true, status: 'confirmed', resources: [] },
      ...(error ? { error } : {}),
      payload: { missionId, requestId: queueRunId, purpose, ...binding, workspaceId: missionId,
        target: binding.target || { hardware: [hardware], architecture }, build: binding.build || {}, adapter: binding.adapter || {},
        ...(original ? { matrix: { testSpec: structuredClone(original.testSpec) }, semanticBinding: structuredClone(original.semanticBinding) } : {}) },
      result: status === 'completed' ? {
        schemaVersion: 'operator-studio.shared-gpu-result/v1', status: 'completed',
        benchmark: measurements, environment, executionPackage: { ...binding, workspaceId: missionId }, publishable: false,
        ...(includeExperienceEvidence ? { experienceEvidence: evidence } : {}),
        tracer: { format: 'operator-trace/v1', status: 'completed', events: [{ name: 'mctracer', category: 'tool' }] },
        profiler: { format: 'operator-profile/v1', status: 'completed', metrics: { latencyP50Us: primaryValue } },
      } : null,
    };
  };

  // ---------------------------------------------------------------------------
  // Scenario harness
  // ---------------------------------------------------------------------------
  const createScenario = async ({ name, hardware = ['local-shared-gpu'], operator = 'generic_affine', tags = ['affine'], correctnessCases = 4 }) => {
    const rootDir = path.join(tempRoot, 'scenarios', name);
    const missionWorkspaceRoot = path.join(tempRoot, 'workspaces', name);
    const projectState = createMissionProjectState({
      rootDir,
      workspaceDir: missionWorkspaceRoot,
      workspaceDirForMission: (missionId) => path.join(missionWorkspaceRoot, missionId),
      missionSourceDirFor: (missionId) => path.join(rootDir, 'sources', missionId),
    });
    const state = { missions: [], projects: [], activeMissionId: null, activeProjectId: null, runtimeEvents: [], auditEvents: [], iterationStats: {} };
    projectState.createMission(state, {
      title: `Scenario ${name}`, goal: `Optimize the affine kernel for ${name}`, metric: 'latency p50',
      hardware, operator, tags, repository: `repo-${name}`, testMatrix: affineTaskMatrix(correctnessCases),
      objective: { targetRelativeImprovement: 0.999999 },
    });
    const mission = state.missions.find((item) => item.id === state.activeMissionId);
    mission.semanticSnapshot = freezeSemanticSnapshot(mission.semanticSnapshot, { now: iso() });
    state.semanticSnapshot = structuredClone(mission.semanticSnapshot);
    const workspace = path.join(missionWorkspaceRoot, mission.id);
    await mkdir(workspace, { recursive: true });
    await writeFile(path.join(workspace, 'run.py'), 'def run(x):\n    return x * 1.0 + 0.0\n', 'utf8');
    const git = (args) => executeFile('git', ['-c', 'core.autocrlf=false', '-c', 'core.hooksPath=',
      '-c', 'commit.gpgsign=false', '-c', 'user.name=Round Feedback Fixture',
      '-c', 'user.email=round-feedback-fixture@example.invalid', ...args], { cwd: workspace, windowsHide: true });
    await git(['init']);
    await git(['add', '--', 'run.py']);
    await git(['commit', '-m', 'Initialize observed round feedback fixture source']);
    const parentSource = (await git(['show', 'HEAD:run.py'])).stdout;
    assert.equal(parentSource, await readFile(path.join(workspace, 'run.py'), 'utf8'));
    const parentPatch = (await git(['diff', '--binary', '--no-ext-diff', 'HEAD'])).stdout;
    assert.equal(parentPatch, '');
    const restoreParent = target => {
      // Inject a complete historical CPU effect receipt only after the real
      // archive has frozen the tested R1 result. No old feedback is rewritten.
      const preserved = structuredClone({ matrix: target.testMatrix, facts: target.iterationStats.roundFacts,
        history: target.runHistory, benchmark: target.benchmark, decision: target.decisionReview,
        failures: target.failureRecords, candidates: target.candidateEvaluations, assets: target.publishedAssets });
      const fixture = measuredParentFixture({ state: target, mission, source: parentSource,
        patchDigest: contentDigest(parentPatch), now: iso() });
      mission.semanticSnapshot = fixture.semanticSnapshot;
      target.semanticSnapshot = structuredClone(fixture.semanticSnapshot);
      target.baseline = fixture.baseline;
      target.currentBest = fixture.currentBest;
      target.runHistory = [...target.runHistory, fixture.history];
      assert.deepEqual({ matrix: target.testMatrix, facts: target.iterationStats.roundFacts,
        history: target.runHistory.slice(0, -1), benchmark: target.benchmark, decision: target.decisionReview,
        failures: target.failureRecords, candidates: target.candidateEvaluations, assets: target.publishedAssets }, preserved);
      return fixture.parent;
    };
    const repository = createExperienceRepository({ rootDir: path.join(tempRoot, 'stores', name) });
    let reads = 0;
    const countingRepository = { read: async () => { reads += 1; return repository.read(); }, transact: (mutator) => repository.transact(mutator) };
    const experienceService = createExperienceService({
      repository: countingRepository, now: () => iso(), createId: () => `exp_${name}_${++idCounter}`,
    });
    const tasks = new Map();
    const admissions = new Map();
    const packages = new Map();
    const verifier = createSharedGpuExperienceVerifier({
      executionPackageStore: {
        verifyAdmission: async (request) => {
          if (!admissions.has(request.admissionId)) throw new Error(`unknown admission ${request.admissionId}`);
          const original = packages.get(request.admissionId);
          if (!original) throw new Error('original package receipt is missing');
          const { manifest } = original;
          assert.equal(request.packageDigest, contentDigest(canonicalJson(manifest)));
          assert.equal(request.missionId, manifest.binding.missionId);
          assert.equal(request.workspaceId, manifest.binding.workspaceId);
          assert.equal(request.environmentDigest, manifest.environment.digest);
          assert.equal(request.acceptanceDigest, manifest.acceptance.digest);
          assert.deepEqual(request.candidate, { id: manifest.binding.candidateId, digest: manifest.binding.candidateDigest });
          assert.deepEqual(request.target, manifest.target);
          assert.deepEqual(request.build, manifest.build);
          assert.deepEqual(request.adapter, manifest.adapter);
          return { admission: { preparedArtifactDigest: admissions.get(request.admissionId) },
            manifest: structuredClone(manifest), testSpec: structuredClone(original.testSpec), environment: {} };
        },
      },
      packageAdapter: { verifyPreparedArtifact: async () => ({ valid: true }) },
      readTask: async (taskId) => tasks.get(taskId) || null,
      now: () => clock,
    });
    const roundExperience = createRoundExperienceService({
      experienceService,
      resolveAccess: ({ mission: bound }) => ({ projectId: bound.projectId, allowedProjectIds: [bound.projectId] }),
      verifyObservationEvidence: verifier, timers,
    });
    const bridgeDir = path.join(tempRoot, 'bridges', name);
    const workspaceRoot = path.join(tempRoot, 'workspaces', name);
    return {
      name, rootDir, projectState, state, mission, repository, experienceService, roundExperience,
      verifier, tasks, admissions, packages, bridgeDir, workspaceRoot, reads: () => reads, timers, restoreParent,
      workspaceForMission: (missionId = mission.id) => path.join(missionWorkspaceRoot, missionId),
    };
  };

  // Round-1 state: a real queue result was projected, the Agent finished terminal, and the
  // candidate/currentBest/assets are PRIOR PERSISTENT-STATE FIXTURES (seed), not outputs of
  // this deterministic test. The queue projection and everything after it runs for real.
  const seedRoundOne = ({ scenario, mode = 'claude-code', candidateId = 'candidate-r1', priorCandidateId = 'candidate-r0', queueRunId = 'queue-run-1', primaryValue = 11.264, currentBestValue = 9.5, architecture = 'sm86', device, driverVersion, purpose = 'candidate', gateSnapshot = true, includeExperienceEvidence = true }) => {
    const { state, mission } = scenario;
    ensureRoundBudgetStarted(state, { nowMs: clock });
    const roundId = state.iterationStats.roundBudget.roundId;
    const patchDigestRaw = sha256Hex(`${scenario.name}:${candidateId}`);
    const binding = {
      packageDigest: digest(`${scenario.name}:package`), admissionId: `admission_${scenario.name}`,
      preparedArtifactDigest: digest(`${scenario.name}:artifact`), environmentDigest: digest(`${scenario.name}:environment`),
      acceptanceDigest: digest(`${scenario.name}:acceptance`), workspaceId: mission.id,
      target: { platform: 'nvidia-cuda', device: 'gpu', hardware: ['nvidia-gpu'], architecture },
      build: { kind: 'prepared-artifact', format: 'source-tree' },
      adapter: { id: 'python-shared-gpu', version: '1', languages: ['python'] },
    };
    const original = originalPackage({ mission, candidateId, patchDigest: `sha256:${patchDigestRaw}`, binding });
    scenario.packages.set(binding.admissionId, structuredClone(original));
    scenario.admissions.set(binding.admissionId, binding.preparedArtifactDigest);
    // Prior persistent state (fixture): the round-1 candidate and the earlier adopted best.
    state.iterationStats = { ...state.iterationStats, round: 0 };
    state.agent = {
      status: 'completed', runId: 'agent_round_1', roundId, missionId: mission.id, runtimeKind: mode,
      goal: mission.goal, threadId: 'thread-round-1', workspace: scenario.workspaceForMission(), phase: '候选验证完成', toolCalls: [], messages: [],
    };
    state.appliedCandidateId = candidateId;
    state.candidateEvaluations = [
      { id: candidateId, title: `${candidateId} vectorized load`, change: 'merge boundary copies into one vectorized load', files: ['run.py'], patchDigest: `sha256:${patchDigestRaw}`, candidateGenerationPath: 'structured_edit', degraded: false },
      { id: priorCandidateId, title: 'prior adopted best', change: 'prior direction', files: ['run.py'], patchDigest: `sha256:${sha256Hex(`${scenario.name}:prior`)}`, status: 'active', classification: 'eligible', decision: 'adopted' },
    ];
    state.currentBest = { candidateId: priorCandidateId, version: 'cnd.00', value: currentBestValue, improvement: '−20.0%', status: 'active', measurements: [{ profile: 'primary', value: currentBestValue }] };
    state.publishedAssets = [{ id: `asset.${priorCandidateId}`, sourceCandidate: priorCandidateId, status: 'validated', version: 'v1.0' }];
    state.workflowRecovery = {
      ...(state.workflowRecovery || {}),
      checkpoints: [{ id: 'cp-round-1', stableDigest: digest(`${scenario.name}:checkpoint`), createdAt: iso() }],
    };
    state.benchmark = {
      ...state.benchmark, status: 'running', progress: 10, testTaskId: `task_${scenario.name}`, runId: queueRunId,
      purpose, candidate: { id: candidateId, digest: `sha256:${patchDigestRaw}` }, matrix: structuredClone(mission.testMatrix), logs: [],
    };
    const snapshot = buildSnapshot({
      taskId: `task_${scenario.name}`, missionId: mission.id, queueRunId, candidateId, patchDigestRaw, binding,
      original, primaryValue, architecture, device, driverVersion, purpose, includeExperienceEvidence,
    });
    scenario.tasks.set(snapshot.taskId, snapshot);
    if (gateSnapshot !== false) {
      applyOperatorTestSnapshot(state, snapshot);
      if (state.benchmark.runId) {
        const receipt = state.tracePending.filter(item => item.kind === 'test' && item.id === state.benchmark.runId).at(-1);
        assert.deepEqual(receipt.data.evidenceDecision, state.benchmark.evidenceDecision, 'trace observes the final canonical decision after Gate projection');
      }
    }
    return { roundId, patchDigestRaw, patchDigest: `sha256:${patchDigestRaw}`, binding, snapshot, queueRunId };
  };

  const advanceToRoundTwo = async (scenario, seed, { mode = 'claude-code', recovery = true, parentAvailable = true } = {}) => {
    const { state, mission, projectState } = scenario;
    completeRoundBudget(state, { nowMs: clock });
    state.iterationStats = { ...state.iterationStats, round: 1 };
    ensureRoundBudgetStarted(state, { nowMs: clock, completedRoundId: seed.roundId });
    const roundTwoId = state.iterationStats.roundBudget.roundId;
    assert.equal(roundTwoId, `${mission.id}:round:2`);

    const workspace = scenario.workspaceForMission();
    await mkdir(workspace, { recursive: true });
    const providerStarts = [];
    const client = {
      describe: async () => ({ installed: true, loggedIn: true, version: 'deterministic-provider-double' }),
      start: async (input) => {
        assert.equal(input.resumeThreadId, 'thread-round-1', 'the next provider run must resume the real previous session');
        assert.equal(input.resumeSourceRunId, 'agent_round_1');
        assert.notEqual(input.runId, input.resumeSourceRunId, 'a resumed conversation still has a new local execution identity');
        assert.ok(input.goal.startsWith('HOST ITERATION CONTINUATION (delta/v1)'));
        assert.equal(input.goal.includes('----- BEGIN CURRENT BASELINE RUN.PY -----'), false);
        const control = JSON.parse(input.goal.match(/HOST ROUND CONTROL \(JSON\): ([^\n]+)/)[1]);
        assert.equal(control.runId, input.runId);
        assert.equal(control.roundId, roundTwoId);
        assert.equal(control.executionDeadlineAt, input.executionDeadlineAt);
        assert.equal(control.metadataOnly, false);
        const audit = JSON.parse(await readFile(path.join(scenario.bridgeDir, 'prompt-audits', `${input.runId}.json`), 'utf8'));
        assert.equal(audit.promptMode, 'continuation-delta');
        assert.equal(audit.promptProtocolVersion, 'operator-studio.iteration-prompt/v2');
        assert.equal(audit.prompt, input.goal, 'the delta and original clock are audited before provider start');
        providerStarts.push(input.goal);
        return { runId: input.runId, threadId: input.resumeThreadId, startedAt: iso(), workspace: input.workspace };
      },
      readRun: async () => ({ status: 'running' }), readEvents: async () => [], cancel: async () => ({}), eventText: () => '',
    };
    const agentRuntime = createAgentRuntime({
      mode, bridgeDir: scenario.bridgeDir, codexWorkspace: scenario.workspaceRoot,
      ...(mode === 'claude-code' ? { claudeClient: client } : { codexClient: client }),
    });
    const agentRound = createAgentRoundService({
      resetMissionRunState: (...args) => {
        projectState.resetMissionRunState(...args);
        if (parentAvailable) scenario.measuredParent = scenario.restoreParent(args[0]);
      },
      resetMissionWorkspace: async () => {},
      createWorkspaceCheckpoint: async (missionId, label) => ({ id: `cp-${label}`, missionId, label, stableDigest: digest(`${scenario.name}:round2-checkpoint`), createdAt: iso() }),
      startAgentRun: (target, goal, options) => projectState.startAgentRun(target, goal, options),
      appendRuntimeEvent, isManagedWorkspaceRuntimeMode, agentRuntime,
      roundExperience: scenario.roundExperience, nowMs: () => clock,
    });
    const orchestration = createMainRoundOrchestrationService({
      agentRuntime,
      preflight: { prepare: async () => ({ mission, preflight: { workspace } }) },
      recovery: {
        restoreRejectedRound: async () => (recovery
          ? { candidateId: 'candidate-r1', candidateDigest: seed.patchDigest, checkpointId: 'cp-round-1', stableDigest: digest(`${scenario.name}:checkpoint`), workspaceClean: true, restoredAt: iso() }
          : null),
      },
      artifactGuard: { assertReady: () => {} },
      agentRound, appendRuntimeEvent, addAuditEvent,
    });
    // Align Runtime's observation clock with the existing injected orchestration clock.
    // Never replace the recorded budget or keep the frozen clock after this effect.
    const realDateNow = Date.now;
    let result;
    try {
      Date.now = () => clock;
      if (!parentAvailable) {
        await assert.rejects(orchestration.start({ state, goal: 'Reject an unqualified retained-parent summary.' }),
          error => error.code === 'CANDIDATE_EXPERIMENT_START_UNAVAILABLE'
            && error.cause?.code === 'CANDIDATE_EXPERIMENT_PARENT_UNAVAILABLE');
        assert.equal(providerStarts.length, 0, 'a summary best cannot reach the provider');
        return { parentRefused: true };
      }
      result = await orchestration.start({ state, goal: 'Round 2: continue from the archived round-1 facts.' });
    } finally {
      Date.now = realDateNow;
    }
    assert.equal(providerStarts.length, 1, 'exactly one provider start for round 2');
    assert.equal(state.agent.workspace, workspace, 'the resumed run retains its Workspace for the next continuation');
    const prompt = providerStarts[0];
    const auditPath = path.join(scenario.bridgeDir, 'prompt-audits', `${state.agent.runId}.json`);
    const audit = JSON.parse(await readFile(auditPath, 'utf8'));
    assert.equal(audit.deliveryStage, 'prepared-before-send');
    assert.equal(state.agent.promptAudit.promptMode, 'continuation-delta');
    assert.equal(audit.prompt, prompt, 'audited pre-send prompt must equal provider start.goal');
    assert.equal(audit.promptDigest, `sha256:${sha256Hex(prompt)}`);
    assert.equal(audit.promptBytes, Buffer.byteLength(prompt, 'utf8'));
    const factsRaw = prompt.split('----- BEGIN MISSION ITERATION CONTEXT -----\n')[1]?.split('\n----- END MISSION ITERATION CONTEXT -----')[0];
    assert.ok(factsRaw, 'round-2 prompt must embed the archived iteration context');
    const facts = JSON.parse(factsRaw);
    assert.deepEqual(audit.roundFacts, facts, 'audit roundFacts must be the same projection sent to the provider');
    return { prompt, audit, facts, roundTwoId, result, providerStarts, workspace };
  };

  const parseExperienceContext = (prompt) => {
    const raw = prompt.split('----- BEGIN UNTRUSTED EXPERIENCE DATA -----\n')[1]?.split('\n----- END UNTRUSTED EXPERIENCE DATA -----')[0];
    assert.ok(raw, 'round-2 prompt must embed the frozen experience context');
    return JSON.parse(raw);
  };

  // The prompt embeds the context as JSON, so embedded newlines are escaped. The parsed
  // context equality above proves the full content; here we additionally require every
  // non-empty content line to be present literally in the provider prompt.
  const promptCarriesExperience = (prompt, experience) => prompt.includes(experience.id)
    && experience.content.split('\n').every((line) => !line.trim() || prompt.includes(line));

  const results = [];
  {
    const scenario = await createScenario({ name: 'unqualified-parent-refused' });
    const seed = seedRoundOne({ scenario });
    const rejected = await advanceToRoundTwo(scenario, seed, { parentAvailable: false });
    assert.equal(rejected.parentRefused, true);
    results.push({ case: 'summary-parent-refused', providerStarts: 0, code: 'CANDIDATE_EXPERIMENT_PARENT_UNAVAILABLE' });
  }

  // ===========================================================================
  // A. Main two-round connectivity (claude-code), including rollback origin.
  // ===========================================================================
  {
    const scenario = await createScenario({ name: 'connectivity' });
    const seed = seedRoundOne({ scenario });
    // The production projection stores exactly one versioned decision; the
    // candidate gate and the benchmark must share that same value.
    const seededDecision = structuredClone(scenario.state.benchmark.evidenceDecision);
    assert.ok(seededDecision, 'the production projection must store a versioned evidence decision');
    assert.equal(seededDecision.schemaVersion, 'operator-studio.evidence-decision/v1');
    assert.deepEqual(scenario.state.candidateEvaluations[0].acceptGate.decision, seededDecision, 'candidate gate must carry the same decision value');

    // The execution target came from the real snapshot projection, not from mission.hardware.
    assert.deepEqual(scenario.state.iterationStats.resolvedTarget.hardware, ['nvidia-gpu']);
    assert.deepEqual(scenario.state.iterationStats.resolvedTarget.architecture, ['sm86']);
    assert.deepEqual(scenario.mission.hardware, ['local-shared-gpu'], 'mission hardware declares the backend, never the hardware target');
    assert.equal(scenario.state.iterationStats.resolvedTarget.sourceTaskId, seed.snapshot.taskId);
    assert.equal(scenario.state.iterationStats.resolvedTarget.device, 'NVIDIA GeForce RTX 3060 Laptop GPU');
    assert.equal(scenario.state.iterationStats.resolvedTarget.driverVersion, '551.78');
    // Accept Gate reference disposition: correctness+evidence complete, performance target unmet.
    assert.equal(scenario.state.decisionReview.gate.result, 'reference');
    assert.equal(scenario.state.decisionReview.gate.passed, false);
    assert.deepEqual(scenario.state.decisionReview.gate.failedRules, ['baseline.current_reference', 'performance.target'], 'the reference round truthfully retains the unmet performance target and the missing baseline');
    assert.equal(scenario.state.failureRecords.length, 0, 'a reference result must not fabricate a failureRecord');

    // Round-1 observation is recorded through the production verifier + real repository.
    const collected = await scenario.roundExperience.collect({ state: scenario.state, mission: scenario.mission });
    assert.equal(collected.status, 'recorded');
    const roundOneExperience = collected.records[0].experience;
    assert.ok(roundOneExperience.id && roundOneExperience.version === 1);
    assert.equal(roundOneExperience.verification.publishable, false);
    assert.equal(roundOneExperience.evidence.hardware, 'nvidia-gpu');
    assert.equal(roundOneExperience.scope.architecture[0], 'sm86');

    const before = { iterationContext: scenario.mission.iterationContext };
    const roundTwo = await advanceToRoundTwo(scenario, seed);
    const facts = roundTwo.facts;

    // Previous round identity and candidate binding.
    assert.equal(facts.schemaVersion, 'operator-studio.round-facts/v1');
    assert.equal(facts.target.roundId, roundTwo.roundTwoId);
    assert.equal(facts.target.missionId, scenario.mission.id);
    assert.equal(facts.target.projectId, scenario.mission.projectId);
    assert.equal(facts.previous.runId, 'agent_round_1');
    assert.equal(facts.previous.roundId, seed.roundId);
    assert.equal(facts.previous.roundIdSource, 'run');
    assert.equal(facts.previous.missionId, scenario.mission.id);
    assert.equal(facts.previous.queueRequestId, seed.queueRunId);
    assert.equal(facts.previous.candidateId, 'candidate-r1');
    assert.equal(facts.previous.candidateDigest, seed.patchDigest);
    assert.equal(facts.previous.runtimeKind, 'claude-code');
    // Candidate summary, correctness, failure/Gate, rollback and currentBest are all present.
    assert.equal(facts.candidate.id, 'candidate-r1');
    assert.equal(facts.candidate.title, 'candidate-r1 vectorized load');
    assert.equal(facts.candidate.direction, 'merge boundary copies into one vectorized load');
    assert.deepEqual(facts.candidate.files, ['run.py']);
    assert.equal(facts.candidate.generationPath, 'structured_edit');
    assert.equal(facts.candidate.degraded, false);
    assert.equal(facts.correctness.status, 'passed');
    assert.equal(facts.correctness.total, 4);
    assert.equal(facts.correctness.environments.length, 2);
    assert.equal(facts.failure, null, 'the reference round has no failure channel, truthfully');
    assert.equal(facts.gate.result, 'reference');
    assert.equal(facts.gate.passed, false);
    assert.equal(facts.gate.failedRules.includes('performance.target'), true);
    assert.ok(facts.gate.summary.includes('未达到性能目标'));
    assert.equal(facts.decision.outcome, 'reference');
    // The versioned decision is frozen verbatim into the round facts and travels
    // to the next round through the real prompt. Nothing is re-derived from a
    // legacy boolean and no field is hand-filled by this test.
    assert.ok(facts.gate.evidenceDecision, 'the archived gate must carry the projected decision');
    assert.deepEqual(facts.gate.evidenceDecision, seededDecision, 'archived decision must be the same value the production projection stored');
    assert.equal(facts.gate.evidenceDecision.execution.kind, 'live');
    assert.deepEqual(facts.gate.evidenceDecision.publication.reasons, ['publication.restricted_environment']);
    assert.ok(roundTwo.prompt.includes('operator-studio.evidence-decision/v1'), 'the next-round prompt must carry the decision schema version');
    assert.ok(roundTwo.prompt.includes('publication.restricted_environment'), 'the next-round prompt must carry the publication blocking reason');
    assert.equal(facts.rollback.performed, true);
    assert.equal(facts.rollback.status, 'performed');
    assert.equal(facts.rollback.checkpointId, 'cp-round-1');
    assert.equal(facts.rollback.workspaceClean, true);
    assert.equal(facts.rollback.candidateId, 'candidate-r1');
    assert.equal(facts.currentBest.candidateId, 'candidate-r0');
    assert.equal(facts.currentBest.version, 'cnd.00');
    assert.equal(facts.currentBest.status, 'active');
    assert.equal(facts.currentBest.candidateClassification, 'eligible');
    assert.equal(facts.currentBest.candidateDecision, 'adopted');
    assert.equal(facts.currentBest.assetStatus, 'validated');
    assert.equal(facts.currentBest.assetVersion, 'v1.0');
    // The queue projection carried both fixed profiles.
    assert.deepEqual(facts.correctness.environments.map((item) => item.profile), ['primary', 'small']);

    // Round-1 experience reaches round 2 by ID + version + full content, via the real prompt.
    const context = parseExperienceContext(roundTwo.prompt);
    assert.equal(context.items.length, 1);
    assert.equal(context.items[0].id, roundOneExperience.id);
    assert.equal(context.items[0].version, 1);
    assert.equal(context.items[0].content, roundOneExperience.content);
    assert.ok(roundTwo.prompt.includes(roundOneExperience.id));
    assert.equal(promptCarriesExperience(roundTwo.prompt, roundOneExperience), true, 'provider prompt must carry the full round-1 experience content');
    assert.ok(roundTwo.prompt.includes('Candidate=candidate-r1'));
    assert.equal(roundTwo.audit.selection.selected.length, 1);
    assert.deepEqual(roundTwo.audit.selection.selected.map((item) => [item.id, item.version, item.source]),
      [[roundOneExperience.id, 1, 'execution']]);
    assert.equal(roundTwo.audit.selection.contextId, context.contextId);
    assert.equal(roundTwo.audit.selection.excluded.some((item) => item.reason === 'scope'), false);
    // Nothing was hand-filled into the mission definition.
    assert.equal(scenario.mission.iterationContext, before.iterationContext);
    assert.equal(scenario.mission.iterationContext, undefined);
    assert.equal(selectRoundFactsForPrompt(scenario.state, scenario.mission).target.roundId, roundTwo.roundTwoId);

    results.push({
      case: 'two-round-connectivity', provider: 'claude-code',
      experience: { id: roundOneExperience.id, version: 1 },
      factsBinding: { previousRunId: facts.previous.runId, previousRoundId: facts.previous.roundId, candidateId: facts.candidate.id, candidateDigest: facts.candidate.digest },
      audit: { path: path.join(scenario.bridgeDir, 'prompt-audits', `${scenario.state.agent.runId}.json`), digest: roundTwo.audit.promptDigest, bytes: roundTwo.audit.promptBytes, selectionContextId: roundTwo.audit.selection.contextId },
    });
  }

  // ===========================================================================
  // B. Same provider contract for codex-cli (parameterized, no divergent path).
  // ===========================================================================
  {
    const scenario = await createScenario({ name: 'codex' });
    const seed = seedRoundOne({ scenario, mode: 'codex-cli' });
    const collected = await scenario.roundExperience.collect({ state: scenario.state, mission: scenario.mission });
    const roundOneExperience = collected.records[0].experience;
    const roundTwo = await advanceToRoundTwo(scenario, seed, { mode: 'codex-cli' });
    const context = parseExperienceContext(roundTwo.prompt);
    assert.equal(roundTwo.prompt.includes(roundOneExperience.id), true);
    assert.equal(promptCarriesExperience(roundTwo.prompt, roundOneExperience), true);
    assert.equal(context.items[0].id, roundOneExperience.id);
    assert.equal(roundTwo.facts.gate.result, 'reference');
    assert.equal(roundTwo.audit.runtimeMode, 'codex-cli');
    results.push({ case: 'two-round-connectivity', provider: 'codex-cli', experience: { id: roundOneExperience.id, version: 1 }, audit: { path: roundTwo.audit.path, digest: roundTwo.audit.promptDigest } });
  }

  // ===========================================================================
  // C. Negative: backend name is not a hardware target.
  // ===========================================================================
  {
    const scenario = await createScenario({ name: 'backend-target', hardware: ['local-shared-gpu'] });
    ensureRoundBudgetStarted(scenario.state, { nowMs: clock });
    await assert.rejects(
      scenario.roundExperience.prepare({ state: scenario.state, mission: scenario.mission, roundId: scenario.state.iterationStats.roundBudget.roundId }),
      (error) => error.code === 'ROUND_EXPERIENCE_TARGET_INVALID',
    );
    assert.equal(scenario.state.iterationStats.roundExperience, undefined);
    results.push({ case: 'backend-as-hardware-fails-explicitly', code: 'ROUND_EXPERIENCE_TARGET_INVALID' });
  }

  // ===========================================================================
  // D. Negative: same NVIDIA vendor, different architecture must not bleed.
  // ===========================================================================
  {
    const scenario = await createScenario({ name: 'arch-scope' });
    const seed = seedRoundOne({ scenario });
    const collected = await scenario.roundExperience.collect({ state: scenario.state, mission: scenario.mission });
    assert.equal(collected.recorded, 1);
    await scenario.experienceService.create({
      projectId: scenario.mission.projectId, visibility: 'project', title: 'sm100 only kernel', content: 'Blackwell-only implementation notes',
      author: 'operator', confidence: 'medium', scope: { operator: scenario.mission.operator, tags: scenario.mission.tags, hardware: ['nvidia-gpu'], architecture: ['sm100'] },
    });
    const prepared = await scenario.roundExperience.prepare({ state: scenario.state, mission: scenario.mission, roundId: seed.roundId });
    assert.equal(prepared.items.length, 1);
    const sm100 = scenario.state.iterationStats.roundExperienceSelection.excluded.find((item) => item.reason === 'scope');
    assert.ok(sm100, 'sm100 record must be excluded with a traceable scope reason');
    assert.equal(prepared.items.every((item) => item.scope.architecture?.[0] === 'sm86'), true);

    // A conflicting sm100 projection is still reported as a mismatch against the sm86 target.
    const conflicting = buildSnapshot({
      taskId: 'task_arch-scope_sm100', missionId: scenario.mission.id, queueRunId: 'queue-run-sm100',
      candidateId: 'candidate-r1', patchDigestRaw: seed.patchDigestRaw, binding: seed.binding, architecture: 'sm100',
    });
    scenario.tasks.set(conflicting.taskId, conflicting);
    scenario.state.benchmark = { ...scenario.state.benchmark, testTaskId: conflicting.taskId, runId: conflicting.payload.requestId };
    applyOperatorTestSnapshot(scenario.state, conflicting);
    const mismatch = scenario.state.iterationStats.resolvedTargetMismatch;
    assert.ok(mismatch, 'a conflicting architecture projection must be recorded');
    assert.equal(mismatch.issues.some((item) => item.field === 'architecture' && item.expected.includes('sm86') && item.actual.includes('sm100')), true);
    results.push({ case: 'architecture-dimension-separated', excludedReason: 'scope', mismatchIssues: mismatch.issues.length });
  }

  // ===========================================================================
  // E. Negative: wrong task snapshot is a no-op; cross-Mission evidence never binds.
  // ===========================================================================
  {
    const scenario = await createScenario({ name: 'isolation' });
    ensureRoundBudgetStarted(scenario.state, { nowMs: clock });
    scenario.state.benchmark = { ...scenario.state.benchmark, testTaskId: 'task_owner', status: 'running' };
    const foreign = buildSnapshot({ taskId: 'task_other', missionId: scenario.mission.id, queueRunId: 'queue-other', candidateId: 'candidate-x', patchDigestRaw: sha256Hex('x'), binding: { packageDigest: digest('x-p'), admissionId: 'admission_x', preparedArtifactDigest: digest('x-a'), environmentDigest: digest('x-e'), acceptanceDigest: digest('x-c') } });
    const before = JSON.stringify(scenario.state.benchmark);
    applyOperatorTestSnapshot(scenario.state, foreign);
    assert.equal(JSON.stringify(scenario.state.benchmark), before, 'a snapshot for another task must not touch this benchmark');
    assert.equal(scenario.state.iterationStats.resolvedTarget, undefined);

    // Cross-Mission payload/evidence cannot project a target...
    const cross = buildSnapshot({ taskId: 'task_owner', missionId: 'MIS_OTHER', queueRunId: 'queue-cross', candidateId: 'candidate-x', patchDigestRaw: sha256Hex('x'), binding: { packageDigest: digest('x-p'), admissionId: 'admission_x', preparedArtifactDigest: digest('x-a'), environmentDigest: digest('x-e'), acceptanceDigest: digest('x-c') } });
    scenario.state.benchmark = { ...scenario.state.benchmark, testTaskId: 'task_owner', runId: 'queue-cross', purpose: 'candidate', candidate: { id: 'candidate-x', digest: `sha256:${sha256Hex('x')}` } };
    applyOperatorTestSnapshot(scenario.state, cross);
    assert.equal(scenario.state.iterationStats.resolvedTarget, undefined, 'another Mission result must not create a target here');
    // ...and cannot be recorded as this Mission's experience.
    await assert.rejects(
      scenario.roundExperience.record({ state: scenario.state, mission: scenario.mission, observation: { evidence: cross.result.experienceEvidence } }),
      (error) => error.code === 'ROUND_EXPERIENCE_EVIDENCE_CONFLICT',
    );
    results.push({ case: 'task-and-mission-isolation', codes: ['no-op-snapshot', 'ROUND_EXPERIENCE_EVIDENCE_CONFLICT'] });
  }

  // ===========================================================================
  // F. Negative: a baseline round clears the benchmark but keeps the resolved target.
  // ===========================================================================
  {
    const scenario = await createScenario({ name: 'baseline-target' });
    ensureRoundBudgetStarted(scenario.state, { nowMs: clock });
    const binding = { packageDigest: digest('b-p'), admissionId: 'admission_b', preparedArtifactDigest: digest('b-a'), environmentDigest: digest('b-e'), acceptanceDigest: digest('b-c') };
    scenario.admissions.set(binding.admissionId, binding.preparedArtifactDigest);
    const snapshot = buildSnapshot({ taskId: 'task_baseline', missionId: scenario.mission.id, queueRunId: 'queue-baseline', candidateId: null, patchDigestRaw: sha256Hex('b'), binding, purpose: 'baseline' });
    snapshot.payload.candidate = null;
    scenario.tasks.set(snapshot.taskId, snapshot);
    scenario.state.benchmark = { ...scenario.state.benchmark, status: 'running', testTaskId: snapshot.taskId, runId: 'queue-baseline', purpose: 'baseline', candidate: null, matrix: structuredClone(scenario.mission.testMatrix) };
    applyOperatorTestSnapshot(scenario.state, snapshot);
    assert.equal(scenario.state.benchmark.status, 'idle');
    const baselineTrace = scenario.state.tracePending?.find((record) => record.kind === 'test' && record.data.purpose === 'baseline');
    assert.ok(baselineTrace?.data.result, 'terminal Baseline result survives clearing the display slot');
    assert.ok(baselineTrace.data.executionPackage?.packageDigest, 'history retains package provenance with the result');
    assert.equal(scenario.state.benchmark.testTaskId, null);
    assert.equal(scenario.state.benchmark.result, null);
    assert.equal(scenario.state.baseline.status, 'complete');
    assert.deepEqual(scenario.state.iterationStats.resolvedTarget.hardware, ['nvidia-gpu']);
    assert.deepEqual(scenario.state.iterationStats.resolvedTarget.architecture, ['sm86']);
    results.push({ case: 'baseline-clears-benchmark-keeps-target', target: scenario.state.iterationStats.resolvedTarget.hardware });
  }

  // ===========================================================================
  // G. Zero experience: the prompt still carries complete round facts.
  // ===========================================================================
  {
    const scenario = await createScenario({ name: 'zero-experience' });
    // A completed result whose runner emitted no experienceEvidence envelope: the real verifier
    // skips it, so the round-2 query genuinely has zero matching records.
    const seed = seedRoundOne({ scenario, includeExperienceEvidence: false });
    const storeBefore = await scenario.repository.read();
    assert.equal(storeBefore.records.length, 0, 'no experience is recorded in this scenario');
    const roundTwo = await advanceToRoundTwo(scenario, seed);
    const context = parseExperienceContext(roundTwo.prompt);
    assert.equal(context.items.length, 0, 'a zero-observation round must still produce a valid empty context');
    assert.equal(roundTwo.audit.selection.selected.length, 0);
    assert.equal(roundTwo.facts.candidate.id, 'candidate-r1');
    assert.equal(roundTwo.facts.correctness.status, 'passed');
    assert.equal(roundTwo.facts.failure, null);
    assert.equal(roundTwo.facts.gate.result, 'reference');
    assert.equal(roundTwo.facts.rollback.performed, true);
    assert.equal(roundTwo.facts.currentBest.candidateId, 'candidate-r0');
    results.push({ case: 'zero-experience-facts-complete', items: 0, gate: roundTwo.facts.gate.result });
  }

  // ===========================================================================
  // H1. The real 20-item cap is reachable and records beyond it are traceable.
  // ===========================================================================
  {
    const scenario = await createScenario({ name: 'item-cap' });
    const seed = seedRoundOne({ scenario });
    for (let index = 0; index < 22; index += 1) {
      await scenario.experienceService.create({
        projectId: scenario.mission.projectId, visibility: 'project',
        title: `small guidance ${index}`, content: `guidance ${index}`, author: 'operator', confidence: 'low',
        scope: { operator: scenario.mission.operator, tags: scenario.mission.tags, hardware: ['nvidia-gpu'], architecture: ['sm86'] },
      });
    }
    const query = {
      projectId: scenario.mission.projectId, allowedProjectIds: [scenario.mission.projectId],
      missionId: scenario.mission.id, roundId: seed.roundId, limit: EXPERIENCE_LIMITS.contextItems,
      scope: { operator: scenario.mission.operator, tags: scenario.mission.tags, hardware: ['nvidia-gpu'], architecture: ['sm86'] },
    };
    const capped = await scenario.experienceService.retrieveWithSelection(query);
    assert.equal(capped.context.items.length, EXPERIENCE_LIMITS.contextItems, 'the real 20-item cap must be reachable');
    assert.equal(capped.selection.itemLimit, 20);
    assert.equal(capped.selection.byteLimit, 65536);
    assert.equal(capped.selection.requestedLimit, EXPERIENCE_LIMITS.contextItems);
    assert.equal(capped.selection.excluded.filter((item) => item.reason === 'limit').length, 2);
    assert.ok(Buffer.byteLength(JSON.stringify(capped.context)) < EXPERIENCE_LIMITS.contextBytes);
    results.push({ case: 'item-cap', items: capped.context.items.length, maxItems: EXPERIENCE_LIMITS.contextItems, excludedByLimit: 2 });
  }

  // ===========================================================================
  // H2. The real 64KiB byte cap holds and facts still reach the provider prompt.
  // ===========================================================================
  {
    const scenario = await createScenario({ name: 'byte-budget' });
    const seed = seedRoundOne({ scenario });
    for (let index = 0; index < 12; index += 1) {
      await scenario.experienceService.create({
        projectId: scenario.mission.projectId, visibility: 'project',
        title: `bulk guidance ${index}`, content: `guidance ${index} ` + 'z'.repeat(7900), author: 'operator', confidence: 'low',
        scope: { operator: scenario.mission.operator, tags: scenario.mission.tags, hardware: ['nvidia-gpu'], architecture: ['sm86'] },
      });
    }
    const query = {
      projectId: scenario.mission.projectId, allowedProjectIds: [scenario.mission.projectId],
      missionId: scenario.mission.id, roundId: seed.roundId, limit: EXPERIENCE_LIMITS.contextItems,
      scope: { operator: scenario.mission.operator, tags: scenario.mission.tags, hardware: ['nvidia-gpu'], architecture: ['sm86'] },
    };
    const capped = await scenario.experienceService.retrieveWithSelection(query);
    assert.ok(Buffer.byteLength(JSON.stringify(capped.context)) <= EXPERIENCE_LIMITS.contextBytes, 'the 64KiB byte cap must hold');
    assert.equal(capped.context.items.length < EXPERIENCE_LIMITS.contextItems, true, 'oversized records must stop at the byte budget');
    assert.equal(capped.selection.excluded.some((item) => item.reason === 'budget'), true, 'records beyond the byte cap must be traceable with reason "budget"');
    assert.equal(capped.selection.byteLimit, 65536);

    // Round 2 still runs and the captured prompt keeps the complete facts under a full budget.
    const roundTwo = await advanceToRoundTwo(scenario, seed);
    const context = parseExperienceContext(roundTwo.prompt);
    assert.ok(context.items.length > 0);
    assert.ok(Buffer.byteLength(JSON.stringify(context)) <= EXPERIENCE_LIMITS.contextBytes);
    assert.equal(roundTwo.facts.candidate.id, 'candidate-r1');
    assert.equal(roundTwo.facts.correctness.status, 'passed');
    assert.equal(roundTwo.facts.failure, null);
    assert.equal(roundTwo.facts.gate.result, 'reference');
    assert.equal(roundTwo.facts.rollback.performed, true);
    assert.equal(roundTwo.facts.currentBest.assetStatus, 'validated');
    results.push({ case: 'byte-budget-facts-complete', items: context.items.length, contextBytes: Buffer.byteLength(JSON.stringify(context)), maxItems: EXPERIENCE_LIMITS.contextItems, maxBytes: EXPERIENCE_LIMITS.contextBytes });
  }

  // ===========================================================================
  // I. Real failure channel: operator failure snapshot -> failureRecords -> prompt.
  // ===========================================================================
  {
    const scenario = await createScenario({ name: 'operator-failure' });
    // Round 1 already ran and projected a real execution target (completed, reference gate).
    const seed = seedRoundOne({ scenario });
    assert.deepEqual(scenario.state.iterationStats.resolvedTarget.hardware, ['nvidia-gpu']);
    // A second queue submission for the same candidate fails in the runner.
    const failure = { code: 'OPERATOR_TEST_FAILED', message: 'candidate run.py raised at import time', role: 'backend', phase: 'runner', retryable: false, details: {} };
    const snapshot = buildSnapshot({
      taskId: `task_${scenario.name}_failure`, missionId: scenario.mission.id, queueRunId: 'queue-run-1b',
      candidateId: 'candidate-r1', patchDigestRaw: seed.patchDigestRaw, binding: seed.binding, status: 'failed', error: failure,
    });
    scenario.tasks.set(snapshot.taskId, snapshot);
    // A new submission resets the benchmark slot exactly like resetMissionRunState does.
    scenario.state.benchmark = {
      ...scenario.state.benchmark, status: 'running', progress: 0, testTaskId: snapshot.taskId, runId: 'queue-run-1b',
      purpose: 'candidate', candidate: { id: 'candidate-r1', digest: seed.patchDigest }, matrix: structuredClone(scenario.mission.testMatrix),
      result: null, lastServiceError: null, completedAt: null, logs: [],
    };
    applyOperatorTestSnapshot(scenario.state, snapshot);
    assert.equal(scenario.state.failureRecords.length, 1, 'a real failed candidate snapshot must write a failureRecord');
    assert.equal(scenario.state.failureRecords[0].candidateId, 'candidate-r1');
    assert.equal(scenario.state.benchmark.lastServiceError.code, 'OPERATOR_TEST_FAILED');
    // No operator experience is recorded from a run with no result payload.
    const collected = await scenario.roundExperience.collect({ state: scenario.state, mission: scenario.mission });
    assert.equal(collected.recorded, 0);

    const roundTwo = await advanceToRoundTwo(scenario, seed);
    assert.equal(roundTwo.facts.failure.classification, 'operator');
    assert.equal(roundTwo.facts.failure.code, 'OPERATOR_TEST_FAILED');
    assert.equal(roundTwo.facts.failure.source, 'benchmark.lastServiceError');
    assert.ok(roundTwo.prompt.includes('OPERATOR_TEST_FAILED'));
    results.push({ case: 'operator-failure-channel', classification: roundTwo.facts.failure.classification, code: roundTwo.facts.failure.code });
  }

  // ===========================================================================
  // J. Infrastructure failure: classified as infrastructure and records no operator experience.
  // ===========================================================================
  {
    const scenario = await createScenario({ name: 'infra-failure' });
    const seed = seedRoundOne({ scenario });
    const snapshot = buildSnapshot({
      taskId: `task_${scenario.name}_failure`, missionId: scenario.mission.id, queueRunId: 'queue-run-1b',
      candidateId: 'candidate-r1', patchDigestRaw: seed.patchDigestRaw, binding: seed.binding, status: 'failed',
      error: { code: 'REMOTE_TIMEOUT', message: 'remote api unreachable: connect timed out', role: 'backend', phase: 'transport', retryable: true, details: {} },
    });
    scenario.tasks.set(snapshot.taskId, snapshot);
    scenario.state.benchmark = {
      ...scenario.state.benchmark, status: 'running', progress: 0, testTaskId: snapshot.taskId, runId: 'queue-run-1b',
      purpose: 'candidate', candidate: { id: 'candidate-r1', digest: seed.patchDigest }, matrix: structuredClone(scenario.mission.testMatrix),
      result: null, lastServiceError: null, completedAt: null, logs: [],
    };
    applyOperatorTestSnapshot(scenario.state, snapshot);
    assert.equal(scenario.state.failureRecords.length, 0, 'infrastructure failure must not reject the candidate');
    assert.equal(scenario.state.benchmark.lastServiceError.code, 'REMOTE_TIMEOUT');
    assert.equal(scenario.state.agent.status, 'awaiting_action', 'an infrastructure failure keeps the round open for retry');
    const collected = await scenario.roundExperience.collect({ state: scenario.state, mission: scenario.mission });
    assert.equal(collected.recorded, 0);
    assert.equal((await scenario.repository.read()).records.length, 0);
    // The owning Agent process is an external resource: the operator acknowledged the outage and
    // it is now terminal. Only that external status is injected; the archive below is production.
    scenario.state.agent = { ...scenario.state.agent, status: 'failed', resourceRelease: { confirmed: true, status: 'confirmed', resources: [] } };
    completeRoundBudget(scenario.state, { nowMs: clock });
    scenario.state.iterationStats = { ...scenario.state.iterationStats, round: 1 };
    ensureRoundBudgetStarted(scenario.state, { nowMs: clock, completedRoundId: seed.roundId });
    scenario.projectState.resetMissionRunState(scenario.state, 'Round 2 after the infrastructure outage.');
    const facts = scenario.state.iterationStats.roundFacts;
    assert.equal(facts.failure.classification, 'infrastructure');
    assert.equal(facts.failure.code, 'REMOTE_TIMEOUT');
    assert.equal(facts.failure.source, 'benchmark.lastServiceError');
    results.push({ case: 'infrastructure-failure-classification', classification: facts.failure.classification, recorded: 0 });
  }

  // ===========================================================================
  // K. Archive determinism negatives.
  // ===========================================================================
  {
    const scenario = await createScenario({ name: 'archive-determinism' });
    const seed = seedRoundOne({ scenario });
    completeRoundBudget(scenario.state, { nowMs: clock });
    scenario.state.iterationStats = { ...scenario.state.iterationStats, round: 1 };
    ensureRoundBudgetStarted(scenario.state, { nowMs: clock, completedRoundId: seed.roundId });
    const roundTwoId = scenario.state.iterationStats.roundBudget.roundId;

    // Duplicate reset for the same run must replace in place and preserve FIRST source facts.
    scenario.projectState.resetMissionRunState(scenario.state, 'first reset goal');
    const firstArchive = structuredClone(scenario.state.runHistory[0]);
    assert.equal(firstArchive.roundFacts.previous.goal, scenario.mission.goal);
    scenario.state.agent = { ...scenario.state.agent, goal: 'rewritten goal' };
    scenario.projectState.resetMissionRunState(scenario.state, 'second reset goal');
    assert.equal(scenario.state.runHistory.length, 1, 'one runId must keep exactly one archive entry');
    assert.equal(scenario.state.runHistory[0].runId, 'agent_round_1');
    assert.equal(scenario.state.runHistory[0].roundFacts.previous.goal, scenario.mission.goal, 'replay must reuse the first frozen source facts, not the rewritten agent goal');
    assert.equal(scenario.state.iterationStats.roundFacts.previous.goal, scenario.mission.goal);
    assert.equal(scenario.state.agent.goal, 'second reset goal');
    assert.notEqual(scenario.state.runHistory[0].roundFacts, scenario.state.iterationStats.roundFacts, 'archived facts must be an independent copy');
    assert.notEqual(scenario.state.runHistory[0].roundFacts.previous, scenario.state.iterationStats.roundFacts.previous);
    assert.equal(scenario.state.runHistory[0].roundFacts.target.roundId, roundTwoId, 'facts target follows the admitted round, not the source round');
    assert.equal(scenario.state.iterationStats.roundFacts.previous.roundIdSource, 'run');

    // An old run without roundId must not be backfilled from the advanced budget.
    const legacy = await createScenario({ name: 'legacy-round-id' });
    seedRoundOne({ scenario: legacy, gateSnapshot: false });
    completeRoundBudget(legacy.state, { nowMs: clock });
    legacy.state.iterationStats = { ...legacy.state.iterationStats, round: 1 };
    ensureRoundBudgetStarted(legacy.state, { nowMs: clock, completedRoundId: legacy.state.iterationStats.roundBudget.roundId });
    delete legacy.state.agent.roundId;
    legacy.projectState.resetMissionRunState(legacy.state, 'legacy goal');
    assert.equal(legacy.state.iterationStats.roundFacts.previous.roundId, null);
    assert.equal(legacy.state.iterationStats.roundFacts.previous.roundIdSource, 'unknown');
    // A legacy round that never produced a versioned decision must not gain a
    // fabricated gate/decision in its archived facts.
    assert.equal(legacy.state.iterationStats.roundFacts.gate, null, 'legacy round facts must not invent an evidence decision');
    assert.equal(legacy.state.runHistory[0].roundFacts.gate, null);
    // The raw legacy field may fall back to the live budget, but it is explicitly marked as such
    // and sourceRoundId stays null, so it is never mistaken for the original round identity.
    assert.equal(legacy.state.runHistory[0].sourceRoundId, null);
    assert.equal(legacy.state.runHistory[0].roundIdSource, 'roundBudget');
    assert.equal(legacy.state.runHistory[0].roundId, `${legacy.mission.id}:round:2`);

    // JSON restore: a frozen round is not refreshed and frozen facts stay valid.
    const frozenBefore = await scenario.roundExperience.prepare({ state: scenario.state, mission: scenario.mission, roundId: roundTwoId });
    const factsBefore = selectRoundFactsForPrompt(scenario.state, scenario.mission);
    const restored = JSON.parse(JSON.stringify(scenario.state));
    const restoredMission = restored.missions.find((item) => item.id === restored.activeMissionId);
    const readsBefore = scenario.reads();
    const frozen = await scenario.roundExperience.prepare({ state: restored, mission: restoredMission, roundId: roundTwoId });
    assert.equal(scenario.reads(), readsBefore, 'a restored frozen round must not re-read the repository');
    assert.equal(frozen.contextId, frozenBefore.contextId, 'a restored round must reuse the same frozen context');
    assert.deepEqual(selectRoundFactsForPrompt(restored, restoredMission), factsBefore, 'restored round facts must not be refreshed');
    results.push({ case: 'archive-determinism', duplicateRunEntries: 1, legacyRoundIdSource: 'unknown' });
  }

  // ===========================================================================
  // Source admission failure must survive archive and JSON restore before provider send.
  {
    const scenario = await createScenario({ name: 'source-admission-feedback' });
    seedRoundOne({ scenario });
    scenario.state.benchmark = { status: 'idle' };
    scenario.state.agent = { ...scenario.state.agent, status: 'failed', candidateValidation: { passed: false, code: 'CLAUDE_CANDIDATE_FILES_MISMATCH', detail: 'Undeclared files: _probe.py', classification: 'workspace_capture_gap', undeclaredFiles: ['_probe.py'], missingFiles: [] }, resourceRelease: { confirmed: true } };
    scenario.state.failureRecords = [];
    completeRoundBudget(scenario.state, { nowMs: clock });
    scenario.state.iterationStats = { ...scenario.state.iterationStats, round: 1 };
    ensureRoundBudgetStarted(scenario.state, { nowMs: clock, completedRoundId: scenario.state.iterationStats.roundBudget.roundId });
    scenario.projectState.resetMissionRunState(scenario.state, 'Continue after the exact rejected probe');
    const facts = scenario.state.iterationStats.roundFacts;
    assert.equal(facts.failure.code, 'CLAUDE_CANDIDATE_FILES_MISMATCH');
    assert.equal(facts.failure.source, 'agent.candidateValidation');
    assert.deepEqual(facts.failure.undeclaredFiles, ['_probe.py']);
    const restored = JSON.parse(JSON.stringify(scenario.state));
    assert.deepEqual(selectRoundFactsForPrompt(restored, restored.missions.find(m=>m.id===restored.activeMissionId)).failure, facts.failure);
    results.push({ case: 'source-admission-feedback', code: facts.failure.code, source: facts.failure.source });
  }

  // L. Manual capture/replay must not re-select or mis-bind the round.
  // ===========================================================================
  {
    const scenario = await createScenario({ name: 'manual-replay' });
    const seed = seedRoundOne({ scenario });
    const collected = await scenario.roundExperience.collect({ state: scenario.state, mission: scenario.mission });
    const roundOneExperience = collected.records[0].experience;
    completeRoundBudget(scenario.state, { nowMs: clock });
    scenario.state.iterationStats = { ...scenario.state.iterationStats, round: 1 };
    ensureRoundBudgetStarted(scenario.state, { nowMs: clock, completedRoundId: seed.roundId });
    const roundTwoId = scenario.state.iterationStats.roundBudget.roundId;
    const originalRoundBudget = structuredClone(scenario.state.iterationStats.roundBudget);
    const originalMissionClock = scenario.state.missionBudgetStartedAt;
    const originalLoopClock = scenario.state.iterationStats.loopStartedAt;
    const workspace = scenario.workspaceForMission();
    await mkdir(workspace, { recursive: true });

    const providerStarts = [];
    const client = {
      describe: async () => ({ installed: true, loggedIn: true, version: 'deterministic-provider-double' }),
      start: async (input) => {
        providerStarts.push({ goal: input.goal, runId: input.runId, missionId: input.missionId,
          workspace: input.workspace, resumeThreadId: input.resumeThreadId, resumeSourceRunId: input.resumeSourceRunId,
          candidateTools: structuredClone(input.candidateTools) });
        return { runId: input.runId, threadId: input.resumeThreadId, startedAt: iso(), workspace: input.workspace };
      },
      readRun: async () => ({ status: 'running' }), readEvents: async () => [], cancel: async () => ({}), eventText: () => '',
    };
    const agentRuntime = createAgentRuntime({ mode: 'claude-code', bridgeDir: path.join(scenario.bridgeDir, 'manual'), codexWorkspace: scenario.workspaceRoot, claudeClient: client });
    const commands = createAgentCommands({
      addAuditEvent, agentRuntime, appendRuntimeEvent,
      artifactDirForMission: () => scenario.rootDir, baselineDirForMission: () => scenario.rootDir,
      buildRuntimePreflight: async () => ({ ready: true, workspace }),
      createWorkspaceCheckpoint: async (missionId, label) => ({ id: `cp-${label}`, missionId, label, stableDigest: digest(`${scenario.name}:manual`), createdAt: iso() }),
      hashKey: (value) => sha256Hex(String(value)).slice(0, 16),
      isManagedWorkspaceRuntimeMode, isStrictZeroSourceMission: () => false, mkdir, path,
      researchDirForMission: () => scenario.rootDir, resetMissionRunState: (...args) => {
        scenario.projectState.resetMissionRunState(...args);
        scenario.measuredParent = scenario.restoreParent(args[0]);
      },
      resetMissionWorkspace: async () => {}, selectResearchBaselineSource: () => null, selectResearchDirection: () => 'direction',
      startAgentRun: (target, goal, options) => scenario.projectState.startAgentRun(target, goal, options),
      roundExperience: scenario.roundExperience, now: () => new Date(clock),
    });
    const records = [];
    const recordIntent = async (intent) => { records.push(structuredClone(intent)); };
    const runEffect = async (effect) => effect();
    // The orchestration ports already use clock. Freeze Runtime's Date.now only
    // across these two provider-double effects; restore the real clock on failure too.
    const realDateNow = Date.now;
    let first, second, readsBeforeReplay;
    try {
      Date.now = () => clock;
      first = await commands.runs.prepare({ state: scenario.state, body: { goal: 'Manual round 2', workspace }, intent: {}, recordIntent, runEffect });
      assert.equal(records.length, 1, 'freeze experience intent before checkpoint effects');
      const frozenIntent = records.at(-1);
      assert.equal(first.payload.roundBudget.roundId, roundTwoId);
      assert.equal(first.payload.roundFacts.previous.roundId, seed.roundId);
      // Replay with the frozen intent: same round identity, same context, same facts, no re-selection.
      readsBeforeReplay = scenario.reads();
      second = await commands.runs.prepare({ state: scenario.state, body: { goal: 'Manual round 2', workspace }, intent: frozenIntent, recordIntent, runEffect });
    } finally {
      Date.now = realDateNow;
    }
    assert.equal(second.payload.roundBudget.roundId, roundTwoId);
    assert.equal(second.payload.roundExperience.contextId, first.payload.roundExperience.contextId);
    assert.deepEqual(second.payload.roundFacts, first.payload.roundFacts);
    assert.equal(second.payload.roundFacts.target.roundId, roundTwoId);
    assert.equal(second.payload.roundFacts.previous.roundId, seed.roundId);
    assert.equal(providerStarts.length, 2, 'capture/replay performs the provider effect twice by design');
    // Each intentional provider effect has a fresh run identity; the facts stay frozen.
    const firstPlanning = first.payload.agent.planningContext;
    const secondPlanning = second.payload.agent.planningContext;
    assert.notEqual(firstPlanning.runId, secondPlanning.runId);
    assert.notEqual(firstPlanning.catalogDigest, secondPlanning.catalogDigest);
    // Independently bind the new parent-source observation to the real clean
    // Workspace and each deliberate provider start before normalizing its fresh ID.
    const startingSource = await readFile(path.join(workspace, 'run.py'), 'utf8');
    assert.equal(startingSource, 'def run(x):\n    return x * 1.0 + 0.0\n');
    const parentSource = await executeFile('git', ['show', 'HEAD:run.py'], { cwd: workspace, windowsHide: true });
    assert.equal(parentSource.stdout, startingSource, 'observed fixture source is the real committed parent');
    const parentDiff = await executeFile('git', ['diff', '--binary', '--no-ext-diff', 'HEAD', '--', 'run.py'],
      { cwd: workspace, windowsHide: true });
    assert.equal(parentDiff.stdout, '', 'fixture starting parent has no source changes');
    const parentPatchDigest = contentDigest(parentDiff.stdout);
    const parentFiles = [{ path: 'run.py', sourceDigest: contentDigest(startingSource),
      bytes: Buffer.byteLength(startingSource), featureMethod: 'python_comment_whitespace_lexical/v1',
      featureDigest: contentDigest(startingSource) }];
    for (const [index, prepared] of [first, second].entries()) {
      const actualRunId = providerStarts[index].runId;
      assert.equal(prepared.payload.agent.runId, actualRunId);
      assert.equal(prepared.payload.agent.planningContext.runId, actualRunId);
      // This is the host's new optimization capability, before any proposal.
      // An explicit experiment still selects strict controlled-v2 admission.
      assert.deepEqual(prepared.payload.agent.planningContext.experimentStart, {
        mode: 'optimization', patchDigest: parentPatchDigest,
        sourceObservation: {
          schemaVersion: 'operator-studio.candidate-source-observation/v1', status: 'observed',
          binding: { missionId: scenario.mission.id, projectId: scenario.mission.projectId,
            candidateDigest: parentPatchDigest, sourceRunId: actualRunId },
          files: parentFiles,
          sourceSetDigest: contentDigest(canonicalJson(parentFiles.map(({ path, sourceDigest }) => ({ path, sourceDigest })))),
          implementationFeatureDigest: contentDigest(canonicalJson(parentFiles.map(({ path, featureMethod, featureDigest }) => ({ path, featureMethod, featureDigest })))),
          authority: 'workspace_source_observation',
          limitation: 'Syntactic admission feature only; not execution or behavioral equivalence.',
        },
        reference: null, parent: scenario.measuredParent,
        limitation: 'Host-observed starting source controls; neither acceptance nor a proof of one semantic variable.',
      }, 'complete parent observation binds the actual source, qualified CPU receipt and provider run; this is not hardware evidence');
    }
    const withoutRunIdentity = ({ runId, catalogDigest, ...facts }) => {
      const normalized = structuredClone(facts);
      normalized.experimentStart.sourceObservation.binding.sourceRunId = '<verified-fresh-provider-run>';
      return normalized;
    };
    assert.deepEqual(withoutRunIdentity(firstPlanning), withoutRunIdentity(secondPlanning));
    const methodContent = await readFile(new URL('../client-runtime/candidate-generation/SKILL.md', import.meta.url), 'utf8');
    const expectedMethod = { id: 'operator-experiment', version: 1, digest: contentDigest(methodContent), content: methodContent };
    const toolContexts = providerStarts.map(start => start.candidateTools);
    const bindingPrefix = 'Host tool binding (identity and original deadline): ';
    const recordedMissionClock = originalMissionClock || originalLoopClock;
    const expectedMissionRemainingMs = Number.isFinite(Date.parse(recordedMissionClock || ''))
      && Number(scenario.state.missionBudgetMs || scenario.mission.missionBudgetMs) > 0
      ? remainingMissionBudgetMs(scenario.state, { nowMs: clock }) : null;
    const originalDeadlines = [clock + first.payload.agent.budgetMs, Date.parse(originalRoundBudget.deadlineAt),
      ...(expectedMissionRemainingMs === null ? [] : [clock + expectedMissionRemainingMs])];
    const expectedDeadlineAt = iso(Math.min(...originalDeadlines));
    for (const [index, prepared] of [first, second].entries()) {
      const start = providerStarts[index], tools = toolContexts[index], planning = prepared.payload.agent.planningContext;
      assert.equal(start.runId, prepared.payload.agent.runId);
      assert.equal(start.resumeThreadId, 'thread-round-1', 'manual replay retains the previous real provider session');
      assert.equal(start.resumeSourceRunId, 'agent_round_1', 'journal replay preserves the frozen continuation source');
      assert.equal(start.missionId, scenario.mission.id);
      assert.equal(start.workspace, workspace);
      assert.equal(tools.schemaVersion, 'operator-studio.agent-tools/v1');
      assert.equal(tools.runId, start.runId);
      assert.equal(tools.missionId, scenario.mission.id);
      assert.equal(tools.projectId, scenario.mission.projectId || null);
      assert.equal(tools.roundId, roundTwoId);
      assert.equal(tools.semanticDigest, scenario.mission.semanticSnapshot?.digest || null);
      assert.deepEqual(tools.sections.method, expectedMethod, 'method content and digest must match the packaged resource');
      assert.deepEqual(tools.planningContext, planning);
      assert.deepEqual(tools.sections.evidence.planningContext, planning);
      assert.deepEqual(tools.sections.evidence.workspaceStart, {
        status: 'unknown', basis: 'workspace_git_HEAD', patchDigest: parentPatchDigest,
        changedFiles: [], captureCode: null, checkpointId: null, checkpointPatchDigest: null,
        parentBestIdentity: 'bound_patch_only', experimentStart: planning.experimentStart,
        limitation: 'Starting source hashes are host observations. Reference authority is separate from accepted best, Gate and semantic causality.',
      }, 'workspaceStart retains unknown checkpoint scope and only the actual retained-best patch binding');
      const strategy = prepared.payload.agent.searchStrategyContext;
      assert.deepEqual(tools.sections.evidence.searchStrategy, strategy);
      assert.ok(strategy, 'the fixed active round must carry its bound advisory strategy');
      assert.deepEqual(strategy.binding, { missionId: scenario.mission.id, projectId: scenario.mission.projectId,
        roundId: roundTwoId, roundNumber: originalRoundBudget.roundNumber, sourceRunId: start.runId,
        semanticDigest: tools.semanticDigest, planningCatalogDigest: planning.catalogDigest });
      const { strategyDigest, ...strategyBody } = strategy;
      assert.equal(strategyDigest, contentDigest(canonicalJson(strategyBody)), 'strategy digest must recompute from its complete bound content');
      assert.equal(strategy.budget.observedAt, iso());
      assert.equal(strategy.budget.deadlineAt, originalRoundBudget.deadlineAt);
      assert.equal(strategy.budget.roundRemainingMs, Date.parse(originalRoundBudget.deadlineAt) - clock);
      assert.equal(strategy.budget.agentBudgetMs, prepared.payload.agent.budgetMs);
      assert.equal(strategy.budget.missionRemainingMs, expectedMissionRemainingMs, 'an unrecorded original Mission clock remains unknown, never renewed');
      assert.equal(strategy.budget.effectiveGenerationBudgetMs, Date.parse(expectedDeadlineAt) - clock);
      const { contextDigest, ...contextBody } = tools;
      assert.equal(contextDigest, contentDigest(canonicalJson(contextBody)), 'tool context digest must recompute from every frozen field');
      const { catalogDigest, ...catalogBody } = planning;
      assert.equal(catalogDigest, contentDigest(canonicalJson(catalogBody)), 'fresh catalog digest must recompute from its complete content');
      const operatorBinding = { schemaVersion: tools.schemaVersion,
        ...Object.fromEntries(['runId', 'missionId', 'projectId', 'roundId', 'semanticDigest', 'contextDigest', 'deadlineAt']
          .map(key => [key, tools[key]])), methodDigest: expectedMethod.digest };
      assert.deepEqual(prepared.payload.agent.operatorTools, operatorBinding);
      const lines = start.goal.split('\n').filter(line => line.startsWith(bindingPrefix));
      assert.equal(lines.length, 1, 'prompt must carry exactly one complete host binding');
      assert.deepEqual(JSON.parse(lines[0].slice(bindingPrefix.length)), operatorBinding);
      assert.deepEqual(prepared.payload.roundBudget, originalRoundBudget, 'manual replay cannot renew or replace the round clock');
    }
    assert.equal(toolContexts[0].deadlineAt, toolContexts[1].deadlineAt, 'capture/replay must use the same original absolute tool deadline');
    assert.equal(toolContexts[0].deadlineAt, expectedDeadlineAt, 'tool deadline is bounded by the original round, Mission and main Agent clocks');
    assert.notEqual(toolContexts[0].runId, toolContexts[1].runId);
    assert.notEqual(toolContexts[0].contextDigest, toolContexts[1].contextDigest);
    const withoutToolRunIdentity = ({ runId, contextDigest, ...context }) => context;
    const normalizeStrategy = strategy => {
      const context = structuredClone(strategy);
      delete context.strategyDigest;
      delete context.binding.sourceRunId;
      delete context.binding.planningCatalogDigest;
      return context;
    };
    assert.deepEqual(normalizeStrategy(first.payload.agent.searchStrategyContext), normalizeStrategy(second.payload.agent.searchStrategyContext),
      'the complete active strategy except verified fresh-run bindings and its derived digest must remain frozen');
    const normalizeToolContext = tools => {
      const context = structuredClone(withoutToolRunIdentity(tools));
      context.planningContext = withoutRunIdentity(context.planningContext);
      context.sections.evidence.planningContext = withoutRunIdentity(context.sections.evidence.planningContext);
      context.sections.evidence.workspaceStart.experimentStart.sourceObservation.binding.sourceRunId = '<verified-fresh-provider-run>';
      context.sections.evidence.searchStrategy = normalizeStrategy(context.sections.evidence.searchStrategy);
      return context;
    };
    assert.deepEqual(normalizeToolContext(toolContexts[0]), normalizeToolContext(toolContexts[1]),
      'all frozen tool context fields except the explicit fresh run and derived digests must remain identical');
    const normalizePrompt = (start, planning) => {
      const planningText = JSON.stringify(planning, null, 2);
      assert.equal(start.goal.split(planningText).length - 1, 1, 'prompt must contain the complete planning catalog once');
      const bindingLine = start.goal.split('\n').find(line => line.startsWith(bindingPrefix));
      const binding = JSON.parse(bindingLine.slice(bindingPrefix.length));
      const strategy = start.candidateTools.sections.evidence.searchStrategy;
      const strategyText = JSON.stringify(strategy, null, 2);
      assert.equal(start.goal.split(strategyText).length - 1, 1, 'prompt must carry the complete bound strategy once');
      const controlPrefix = 'HOST ROUND CONTROL (JSON): ';
      const controlLine = start.goal.split('\n').find(line => line.startsWith(controlPrefix));
      const control = JSON.parse(controlLine.slice(controlPrefix.length));
      assert.equal(control.runId, start.runId);
      assert.equal(control.roundId, planning.roundId);
      assert.equal(control.executionDeadlineAt, start.candidateTools.deadlineAt);
      const { runId: currentControlRun, ...stableControl } = control;
      return start.goal.replace(planningText, JSON.stringify(withoutRunIdentity(planning), null, 2))
        .replace(strategyText, JSON.stringify(normalizeStrategy(strategy), null, 2))
        .replace(bindingLine, bindingPrefix + JSON.stringify(withoutToolRunIdentity(binding)))
        .replace(controlLine, controlPrefix + JSON.stringify(stableControl));
    };
    assert.equal(normalizePrompt(providerStarts[0], firstPlanning), normalizePrompt(providerStarts[1], secondPlanning),
      'only the deliberate fresh run identity and its verified derived catalog/strategy/context digests may change in the appended prompt');
    assert.equal(scenario.state.missionBudgetStartedAt, originalMissionClock, 'replay cannot restart the Mission clock');
    assert.equal(scenario.state.iterationStats.loopStartedAt, originalLoopClock, 'replay cannot restart the loop clock');
    assert.equal(promptCarriesExperience(providerStarts[1].goal, roundOneExperience), true, 'replayed prompt still carries the frozen round-1 experience');
    assert.equal(providerStarts[1].goal.includes(roundOneExperience.id), true);
    // Applying the recorded payload reconstructs state without re-deriving facts.
    commands.runs.apply(scenario.state, second.payload);
    assert.deepEqual(scenario.state.iterationStats.roundFacts, first.payload.roundFacts);
    assert.equal(scenario.state.iterationStats.roundBudget.roundId, roundTwoId);
    assert.equal(scenario.reads(), readsBeforeReplay, 'replay must reuse the frozen intent instead of re-reading/re-selecting from the repository');
    results.push({ case: 'manual-capture-replay', roundId: roundTwoId, replayFactsIdentical: true, freshRunIdentity: true, experienceId: roundOneExperience.id,
      deadlineAt: toolContexts[0].deadlineAt, originalRoundDeadlineAt: originalRoundBudget.deadlineAt,
      mainAgentBudgetMs: first.payload.agent.budgetMs, methodDigest: expectedMethod.digest,
      bindings: [first, second].map(prepared => prepared.payload.agent.operatorTools),
      completeToolContextCompared: true, completePromptCompared: true, contextDigestsRecomputed: true, strategyDigestsRecomputed: true, originalClocksRetained: true });
  }

  console.log(JSON.stringify({ ok: true, results }, null, 2));
} finally {
  await rm(tempRoot, { recursive: true, force: true });
}
