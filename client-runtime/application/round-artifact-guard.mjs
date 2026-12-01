import { buildBaselineEvidence, evaluateAcceptGate } from '../accept-gate.mjs';
import { canonicalJson, assertContentDigest } from '../execution-package-contract.mjs';
import { assertSemanticSnapshot, assertSemanticTaskBinding, semanticSourceDigest, semanticTestSpecDigest } from '../semantic-snapshot.mjs';
import { pendingMissionResources, resourceReleaseBarrier } from '../cancellation-contract.mjs';
import { inspectRoundBudget } from '../round-budget-contract.mjs';
import { isCollectedEvidenceRound, detectLoopGuard } from '../iteration-loop.mjs';
import { runnerMatches } from '../runner-aliases.mjs';

const failures = new WeakSet();
export const isCpuGenerationAdmissionFailure = error => Boolean(error && typeof error === 'object' && failures.has(error));
const reject = (detail) => {
  const error = Object.assign(new Error('Initial CPU generation baseline binding rejected: ' + detail),
    { code: 'INITIAL_GENERATION_BASELINE_MISMATCH', status: 409, retryable: false });
  failures.add(error); throw error;
};
const same = (a, b) => canonicalJson(a ?? null) === canonicalJson(b ?? null);
// Visit eligibility only. The asynchronous guard below proves raw provenance.
export const isInitialBaselineGenerationState = (state = {}) => {
  const mission = state.missions?.find(item => item.id === state.activeMissionId);
  const stats = state.iterationStats || {}, evidence = state.baseline?.evidence;
  return Boolean(mission && mission.executionMode === 'iterate' && !mission.missionPaused && !state.missionPaused
    && Number.isSafeInteger(mission.testScenario?.fixedRounds) && mission.testScenario.fixedRounds > 0
    && stats.baselineFirstGeneration === true && stats.loopStatus === 'running' && Number(stats.round || 0) === 0
    && Number(stats.performanceRounds || 0) === 0 && !stats.lastCountedRunId && !stats.lastGenerationAttemptRunId
    && !stats.pendingValidation && !stats.pendingTest && !stats.pendingInjection
    && state.stage === 'candidate' && state.baseline?.status === 'complete' && state.benchmark?.status === 'idle'
    && !state.agent?.runId && ['idle', 'awaiting_action'].includes(state.agent?.status)
    && (!state.agent.currentAction || state.agent.currentAction.type === 'candidate.plan')
    && !state.patchApplied && !state.appliedCandidateId && !state.currentBest?.candidateId
    && !(state.candidateEvaluations || []).length && !resourceReleaseBarrier(state) && !pendingMissionResources(state).length
    && evidence?.testTaskId && evidence.runId && evidence.testSpecDigest);
};

export const createRoundArtifactGuard = ({ isStrictZeroSourceMission, readBaselineTask = null, inspectPackageSource = null,
  initialGenerationBinding = null, nowMs = Date.now }) => {
  if (typeof isStrictZeroSourceMission !== 'function') throw new TypeError('Round artifact guard requires mission policy.');
  const assertReady = ({ mission, state }) => {
    if (!isStrictZeroSourceMission(mission)) return true;
    if (state.baseline?.materializer?.result?.runPy) return true;
    const error = new Error('Iteration Agent 启动前缺少本轮 Materializer 生成的 baseline run.py。');
    error.status = 409;
    error.code = 'ITERATION_BASELINE_ARTIFACT_MISSING';
    throw error;
  };

  const supported = typeof readBaselineTask === 'function' && typeof inspectPackageSource === 'function'
    && Boolean(initialGenerationBinding?.environmentId && initialGenerationBinding?.target && initialGenerationBinding?.adapter);
  const canStartInitialGeneration = state => supported && isInitialBaselineGenerationState(state);
  const assertCpuGenerationReady = async ({ state, mission }) => {
    if (isCollectedEvidenceRound(state)) return true;
    const checkState = () => {
      const reason = detectLoopGuard(state, { nowMs: nowMs() });
      if (reason) {
        const error = Object.assign(new Error('Initial generation deferred to the existing loop guard: ' + reason),
          { code: 'INITIAL_GENERATION_LOOP_GUARD', status: 409, retryable: false, reason });
        failures.add(error); throw error;
      }
      if (!canStartInitialGeneration(state) || state.activeMissionId !== mission?.id) reject('initial owner/state');
      const round = inspectRoundBudget(state, { nowMs: nowMs() });
      if (round.status !== 'active' || round.roundNumber !== 1 || !Number.isFinite(Date.parse(state.missionBudgetStartedAt || ''))) reject('original budget identity');
    };
    try {
      checkState();
      const capture = () => canonicalJson({ mission: state.missions.find(item => item.id === state.activeMissionId),
        baseline: state.baseline, matrix: state.testMatrix, roundBudget: state.iterationStats.roundBudget,
        missionBudgetStartedAt: state.missionBudgetStartedAt, missionBudgetMs: state.missionBudgetMs });
      const before = capture(), evidence = state.baseline.evidence;
      const task = await readBaselineTask(evidence.testTaskId), payload = task?.payload, result = task?.result;
      checkState();
      if (task?.taskId !== evidence.testTaskId || task.status !== 'completed' || task.resourceRelease?.confirmed !== true
        || payload?.purpose !== 'baseline' || payload.analysisOnly === true || result?.status !== 'completed'
        || payload.missionId !== mission.id || payload.workspaceId !== (mission.workspaceId || mission.id)
        || payload.requestId !== evidence.runId || !task.remoteTaskId) reject('released baseline task owner/run');
      const snapshot = assertSemanticSnapshot(mission.semanticSnapshot, { requireFrozen: true });
      const specDigest = semanticTestSpecDigest(snapshot.testSpec);
      const oracleDigest = semanticSourceDigest(state.baseline.oracleRunPy || state.baseline.materializer?.result?.runPy);
      if (!oracleDigest || snapshot.correctnessContract.oracleDigest !== oracleDigest
        || snapshot.benchmarkContract.baselineDigest !== oracleDigest || evidence.testSpecDigest !== specDigest
        || !same(payload.matrix, state.testMatrix) || semanticTestSpecDigest(payload.matrix?.testSpec) !== specDigest
        || semanticSourceDigest(payload.oracleRunPy) !== oracleDigest || semanticSourceDigest(payload.runPy) !== oracleDigest) reject('frozen source/spec');
      const expected = { testSpecDigest: specDigest, oracleDigest, baselineDigest: oracleDigest };
      assertSemanticTaskBinding(payload.semanticBinding, snapshot, expected);
      if (result.semanticBinding) assertSemanticTaskBinding(result.semanticBinding, snapshot, expected);
      const inspected = await inspectPackageSource(payload.packageDigest), manifest = inspected?.manifest;
      checkState();
      if (!manifest || !same(manifest.binding, { missionId: mission.id, workspaceId: payload.workspaceId,
        candidateId: payload.candidate?.id, candidateDigest: payload.candidate?.digest })
        || manifest.environment?.id !== initialGenerationBinding.environmentId
        || !same(manifest.target, initialGenerationBinding.target) || !same(manifest.adapter, initialGenerationBinding.adapter)
        || !same(manifest.target, payload.target) || !same(manifest.adapter, payload.adapter) || !same(manifest.build, payload.build)
        || manifest.environment.digest !== payload.environmentDigest || manifest.acceptance?.digest !== payload.acceptanceDigest
        || manifest.acceptance.semanticDigest !== snapshot.digest || manifest.acceptance.testSpecDigest !== specDigest
        || semanticTestSpecDigest(inspected.testSpec) !== specDigest) reject('immutable package owner/source/environment');
      const entry = (role, name) => manifest.layers.filter(layer => layer.role === role).flatMap(layer => layer.files).find(file => file.path === name);
      if (entry('acceptance', manifest.entrypoints.acceptance)?.digest !== oracleDigest
        || entry('candidate', manifest.entrypoints.candidate)?.digest !== oracleDigest) reject('baseline entrypoint source');
      const packageKeys = ['packageDigest', 'admissionId', 'preparedArtifactDigest', 'environmentDigest', 'acceptanceDigest', 'workspaceId', 'target', 'adapter', 'build'];
      const executionPackage = Object.fromEntries(packageKeys.map(key => [key, payload[key]]));
      for (const key of ['packageDigest', 'admissionId', 'preparedArtifactDigest', 'environmentDigest', 'acceptanceDigest']) assertContentDigest(payload[key], key);
      if ([result.oracleDigest, result.environment?.oracleDigest].some(value => value != null
          && value !== oracleDigest && 'sha256:' + value !== oracleDigest)
        || result.environment?.candidateDigest != null && result.environment.candidateDigest !== payload.candidate.digest
        || !same(result.executionPackage, executionPackage)
        || result.environment?.executionPackage && !same(result.environment.executionPackage, executionPackage)
        || result.environment?.target && !same(result.environment.target, payload.target)
        || result.environment?.targetProbe?.testDouble === true
        || !(mission.hardware || []).some(hardware => runnerMatches(hardware, result.environment?.hardware))
        || !same(payload.hardware, mission.hardware)) reject('recorded environment/package identity');
      // Reconstruct the producer view from raw task facts, never a favorable current
      // result/currentBest. Gate is pure; only existing baseline-core rules are read.
      const view = { ...state, benchmark: { ...payload, status: 'complete', matrix: payload.matrix,
        runId: payload.requestId, testTaskId: task.taskId, remoteTaskId: task.remoteTaskId,
        completedAt: task.completedAt, executionPackage }, currentBest: {}, appliedCandidateId: null, candidateEvaluations: [] };
      const projected = buildBaselineEvidence(view, result);
      if (!same(projected, evidence)) reject('raw baseline projection');
      view.baseline = { ...state.baseline, status: 'complete', evidence: projected };
      const gate = evaluateAcceptGate(view, result);
      const required = ['correctness.complete', 'benchmark.profiles_complete', 'evidence.candidate_binding',
        'evidence.complete', 'semantic.snapshot_binding', 'baseline.current_reference', 'performance.comparable', 'performance.settled'];
      if (gate.decision.execution.kind !== 'live' || required.some(id => !gate.rules.some(rule => rule.id === id && rule.passed === true))) reject('existing baseline core evidence rules');
      checkState();
      if (capture() !== before) reject('binding changed during read');
      return true;
    } catch (error) {
      if (/^(?:SEMANTIC_|PACKAGE_)/u.test(error?.code || '')) failures.add(error);
      throw error;
    }
  };
  return Object.freeze({ assertReady, canStartInitialGeneration, assertCpuGenerationReady });
};
