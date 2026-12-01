import { isAgentDirectedIteration, captureCandidateRun } from '../agent-directed-iteration.mjs';
import { canonicalJson, contentDigest } from '../execution-package-contract.mjs';
import { buildBaselineEvidence } from '../accept-gate.mjs';
import { assertSemanticTaskBinding, semanticSourceDigest, semanticTestSpecDigest } from '../semantic-snapshot.mjs';
import { assertReferenceReuseTarget, assertReferenceReuseWorkspace } from '../best-candidate-export.mjs';
import { assertMissionExecutionNotRetired } from '../cancellation-contract.mjs';
import { assertResourcesReleased, pendingMissionResources } from '../cancellation-contract.mjs';
import { assertGenerationOnlyAction } from './workflow-command-policy.mjs';

const freezeError = (code, message) => Object.assign(new Error(message), { code, status: 409 });
const assertPendingBinding = (pending, { state, candidate, sourceRunId, digest, path }) => {
  const digestValue = value => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value);
  if (pending?.schemaVersion !== 'operator-studio.pending-candidate/v1' || pending.status !== 'awaiting_backend'
    || pending.missionId !== state.activeMissionId || pending.candidateId !== candidate.id
    || pending.sourceRunId !== sourceRunId || pending.roundId !== state.iterationStats?.roundBudget?.roundId
    || !sourceRunId || !pending.roundId || pending.patchDigest !== digest
    || !['patchDigest', 'manifestDigest', 'baselineDigest', 'semanticDigest', 'testSpecDigest'].every(key => digestValue(pending[key]))
    || typeof pending.artifactPath !== 'string' || !pending.artifactPath.trim()
    || typeof pending.createdAt !== 'string' || !Number.isFinite(Date.parse(pending.createdAt))
    || !Array.isArray(pending.files) || !pending.files.length
    || pending.files.some(file => typeof file.path !== 'string' || !file.path || path.isAbsolute(file.path)
      || file.path.split(/[\\/]/).some(part => ['..', '.git', ''].includes(part))
      || !digestValue(file.digest) || !Number.isSafeInteger(file.size) || file.size < 0)
    || new Set(pending.files.map(file => file.path)).size !== pending.files.length) {
    throw freezeError('PENDING_CANDIDATE_BINDING_INVALID', 'Frozen candidate manifest does not match the admitted Mission, candidate and generation run.');
  }
};

// Raised only by admission, before any journaled effect starts. Consumers must
// not treat arbitrary errors with the same wire code as a safe policy outcome.
export class PatchPolicyCheckError extends Error {
  constructor(checks) {
    super('Patch 自动策略检查未通过，请通过人工介入查看失败项。');
    this.status = 409;
    this.code = 'PATCH_POLICY_CHECK_FAILED';
    this.details = structuredClone(checks);
  }
}

// The selector and all provenance are resolved by host ports, never client claims.
export const verifyReferenceReuse = async ({ state, selector, candidate, admitted = false, readBestCandidate, readFrozenCandidate, readProjectImport, observeWorkspace, readTask, nowMs = Date.now(), recordedSubmission = null }) => {
  assertMissionExecutionNotRetired(state); assertResourcesReleased(state);
  const ownedTest = state.benchmark?.candidate?.id === candidate?.id && state.benchmark?.testTaskId;
  if (pendingMissionResources(state).some(resource => !(admitted && ownedTest && resource.kind === 'test')))
    throw freezeError('MISSION_RESOURCE_RELEASE_PENDING', 'Release the existing owner before source admission.');
  const requested = selector || candidate?.sourceOrigin;
  const projectImport = requested?.from === 'project-import';
  if (projectImport ? !requested.sourceProjectId || !requested.importedHead || !requested.snapshotDigest || !requested.sourceDigest
    : !['current-best', 'frozen-candidate'].includes(requested?.from) || !requested.sourceMissionId || !requested.manifestDigest)
    throw freezeError('REFERENCE_REUSE_REJECTED', 'Missing verified source reference.');
  const readSource = projectImport ? readProjectImport : requested.from === 'frozen-candidate' ? readFrozenCandidate : readBestCandidate;
  if (typeof readSource !== 'function') throw freezeError('REFERENCE_REUSE_UNAVAILABLE', 'Source reader is unavailable.');
  const document = projectImport ? await readSource(state, requested) : requested.from === 'frozen-candidate'
    ? await readSource(state, requested.sourceMissionId, requested.manifestDigest)
    : await readSource(state, requested.sourceMissionId);
  const expectedSchema = projectImport ? 'operator-studio.project-import-source-reference/v1' : requested.from === 'frozen-candidate'
    ? 'operator-studio.frozen-candidate-source-reference/v1' : 'operator-studio.current-best-source-reference/v1';
  if (document?.schemaVersion !== expectedSchema)
    throw freezeError('REFERENCE_REUSE_SOURCE_INVALID', 'The source document does not match the requested source mode.');
  if (!projectImport && document.bundle.manifestDigest !== requested.manifestDigest)
    throw freezeError('REFERENCE_REUSE_SOURCE_CHANGED', 'The exact retained source is no longer selected.');
  // Recovery after expiry is read-only and requires an already terminal,
  // released queue task with the exact originally journaled request and clock.
  // No missing/active/unknown receipt can use this branch or be re-submitted.
  let identityObservedAt = nowMs;
  const targetDeadline = Date.parse(state.missionBudgetStartedAt) + state.missionBudgetMs;
  if (recordedSubmission && nowMs >= targetDeadline) {
    const task = await readTask(recordedSubmission.taskId);
    const submittedAt = Date.parse(task?.submittedAt), completedAt = Date.parse(task?.completedAt);
    if (!admitted || !['completed', 'failed', 'cancelled'].includes(task?.status) || task.resourceRelease?.confirmed !== true
      || task.taskId !== recordedSubmission.taskId || task.payload?.requestId !== recordedSubmission.runId
      || task.payload?.missionId !== state.activeMissionId || task.payload?.purpose !== 'candidate'
      || task.payload?.candidate?.id !== candidate?.id || task.payload?.candidate?.digest !== candidate?.patchDigest
      || contentDigest(canonicalJson(task.payload)) !== recordedSubmission.requestDigest
      || canonicalJson(recordedSubmission.targetClock) !== canonicalJson({ startedAt: state.missionBudgetStartedAt, budgetMs: state.missionBudgetMs })
      || !Number.isFinite(submittedAt) || submittedAt < Date.parse(state.missionBudgetStartedAt) || submittedAt >= targetDeadline
      || !Number.isFinite(completedAt) || completedAt < submittedAt || completedAt > nowMs
      || !Number.isFinite(Date.parse(task.payload.deadline)) || Date.parse(task.payload.deadline) > targetDeadline
      || Date.parse(task.payload.deadline) <= submittedAt)
      throw freezeError('REFERENCE_REUSE_RECOVERY_UNCONFIRMED', 'Expired recovery requires the exact original terminal released task; no new submission is allowed.');
    identityObservedAt = submittedAt;
  }
  const inputs = assertReferenceReuseTarget(state, document, { admitted, nowMs: identityObservedAt });
  if (projectImport && ['sourceProjectId', 'importedHead', 'snapshotDigest', 'sourceDigest'].some(key => inputs.origin[key] !== requested[key]))
    throw freezeError('REFERENCE_REUSE_SOURCE_CHANGED', 'The exact imported source is no longer selected.');
  inputs.remainingMs = targetDeadline - nowMs; // historical inspection never grants new time

  if (admitted && (!candidate || canonicalJson(candidate.sourceOrigin) !== canonicalJson(inputs.origin)
    || state.appliedCandidateId !== candidate.id || candidate.patchDigest !== inputs.origin.sourceDigest
    || candidate.sourceRunId != null || candidate.digestKind !== 'source-content' || state.candidateEvaluations?.length !== 1))
    throw freezeError('REFERENCE_REUSE_REJECTED', 'Admitted target candidate identity changed.');
  const baseline = await readTask(state.baseline.evidence.testTaskId);
  if (baseline?.status !== 'completed' || baseline.resourceRelease?.confirmed !== true
    || baseline.payload?.missionId !== state.activeMissionId || baseline.payload?.purpose !== 'baseline'
    || baseline.payload?.requestId !== state.baseline.evidence.runId)
    throw freezeError('REFERENCE_REUSE_BASELINE_INVALID', 'The target baseline must be its own released queue result.');
  const mission = state.missions.find(item => item.id === state.activeMissionId);
  const payload = baseline.payload, result = baseline.result;
  const specDigest = semanticTestSpecDigest(mission.semanticSnapshot.testSpec), oracleDigest = document.bundle.manifest.baselineDigest;
  if (baseline.taskId !== state.baseline.evidence.testTaskId || !baseline.remoteTaskId || !result || payload.analysisOnly === true
    || canonicalJson(payload.matrix) !== canonicalJson(state.testMatrix)
    || semanticTestSpecDigest(payload.matrix?.testSpec) !== specDigest
    || semanticSourceDigest(payload.runPy) !== oracleDigest || semanticSourceDigest(payload.oracleRunPy) !== oracleDigest)
    throw freezeError('REFERENCE_REUSE_BASELINE_INVALID', 'Baseline raw source, complete specification and result must match the target.');
  assertSemanticTaskBinding(payload.semanticBinding, mission.semanticSnapshot, { testSpecDigest: specDigest, oracleDigest, baselineDigest: oracleDigest });
  if (result.semanticBinding) assertSemanticTaskBinding(result.semanticBinding, mission.semanticSnapshot, { testSpecDigest: specDigest, oracleDigest, baselineDigest: oracleDigest });
  const packageKeys = ['packageDigest', 'admissionId', 'preparedArtifactDigest', 'environmentDigest', 'acceptanceDigest', 'workspaceId', 'target', 'adapter', 'build'];
  const executionPackage = payload.packageDigest ? Object.fromEntries(packageKeys.map(key => [key, payload[key]])) : null;
  if (executionPackage && canonicalJson(result.executionPackage) !== canonicalJson(executionPackage))
    throw freezeError('REFERENCE_REUSE_BASELINE_INVALID', 'Baseline raw execution-package receipt differs from its submission.');
  const projected = buildBaselineEvidence({ ...state, benchmark: { ...payload, runId: payload.requestId,
    testTaskId: baseline.taskId, remoteTaskId: baseline.remoteTaskId, completedAt: baseline.completedAt,
    status: 'complete', resourceRelease: baseline.resourceRelease, executionPackage },
    currentBest: {}, appliedCandidateId: null, candidateEvaluations: [] }, result);
  if (canonicalJson(JSON.parse(JSON.stringify(projected))) !== canonicalJson(JSON.parse(JSON.stringify(state.baseline.evidence))))
    throw freezeError('REFERENCE_REUSE_BASELINE_INVALID', 'Baseline evidence must be the unchanged projection of its own raw queue result.');
  const workspace = assertReferenceReuseWorkspace(document, await observeWorkspace(state.activeMissionId, document, state));
  if (admitted && canonicalJson(candidate.workspaceSource) !== canonicalJson(workspace))
    throw freezeError('REFERENCE_REUSE_WORKSPACE_CHANGED', 'The admitted Workspace identity changed.');
  return { ...inputs, document, workspace };
};

export const createCandidateCommands = ({
  addAuditEvent,
  agentRuntime,
  appendRuntimeEvent,
  applyCandidatePatch,
  artifactDirForMission,
  createDecisionReviewState,
  createWorkspaceCheckpoint,
  ensureMissionWorkspace,
  isManagedWorkspaceRuntimeMode,
  mkdir,
  path,
  restoreWorkspaceCheckpoint,
  rootDir,
  workspaceManager,
  writeFile,
  freezePendingCandidate,
  verifySourceReuse = null,
  now = () => new Date(),
}) => Object.freeze({
  'import-source-candidate': {
    tracksEffects: true,
    scopeFor: () => 'mission-runtime',
    keyFor: (state, body) => body.from === 'project-import'
      ? `source-reuse:${state.activeMissionId}:project-import:${body.sourceProjectId}:${body.importedHead}:${body.snapshotDigest}:${body.sourceDigest}`
      : `source-reuse:${state.activeMissionId}:${body.sourceMissionId}:${body.manifestDigest}`
      + (body.from === 'frozen-candidate' ? ':frozen-candidate' : ''),
    isApplied: (state, payload) => state.patchApplied === true && state.appliedCandidateId === payload?.candidate.id
      && canonicalJson(state.candidateEvaluations?.[0]) === canonicalJson(payload.candidate),
    plan: ({ effectId }) => ({ candidateId: 'reference_' + effectId.slice(7) }),
    prepare: async ({ state, body, intent }) => {
      if (typeof verifySourceReuse !== 'function') throw freezeError('REFERENCE_REUSE_UNAVAILABLE', 'Source reuse is unavailable.');
      const verified = await verifySourceReuse({ state, selector: body });
      const candidate = { id: intent.candidateId, sourceRunId: null, sourceOrigin: verified.origin,
        digestKind: 'source-content', patchDigest: verified.origin.sourceDigest, workspaceSource: verified.workspace,
        title: 'Frozen reference source validation', files: verified.document.bundle.manifest.files.map(file => file.path).join(', '),
        classification: 'unverified', status: 'Awaiting independent validation' };
      return { payload: { candidate, selector: body }, result: { candidateId: candidate.id, sourceOrigin: verified.origin, started: false } };
    },
    validateApply: async ({ state, payload }) => {
      const verified = await verifySourceReuse({ state, selector: payload.selector });
      if (canonicalJson(verified.origin) !== canonicalJson(payload.candidate.sourceOrigin)
        || canonicalJson(verified.workspace) !== canonicalJson(payload.candidate.workspaceSource))
        throw freezeError('REFERENCE_REUSE_SOURCE_CHANGED', 'Prepared source changed before commit.');
    },
    apply: (state, payload) => {
      state.candidateEvaluations = [structuredClone(payload.candidate)];
      state.appliedCandidateId = payload.candidate.id; state.patchApplied = true; state.stage = 'validation';
      state.agent = { ...state.agent, currentAction: { id: 'test-' + payload.candidate.id, type: 'test.plan',
        title: 'Validate reused source', approvalRequired: false, approvalPolicy: 'client-controlled' } };
      appendRuntimeEvent(state, 'candidate.source_reused', { candidateId: payload.candidate.id,
        sourceOrigin: payload.candidate.sourceOrigin, generationExecuted: false }, { kind: 'product-runtime', mode: 'client' });
    },
  },
  'apply-patch': {
    tracksEffects: true,
    scopeFor: () => 'mission-runtime',
    keyFor: (state, body) => `apply-patch:${state.activeMissionId}:${isAgentDirectedIteration(state) ? `${state.agent?.runId}:` : ''}${body?.candidate || state.appliedCandidateId}`,
    isApplied: (state, payload) => isAgentDirectedIteration(state) && payload?.pendingValidation
      ? state.iterationStats?.candidateRuns?.some(run => run.manifestDigest === payload.pendingValidation.manifestDigest)
      : state.patchApplied === true && state.appliedCandidateId === payload?.candidateId
        && (!payload?.pendingValidation || state.missionPaused === true
          && JSON.stringify(state.iterationStats?.pendingValidation) === JSON.stringify(payload.pendingValidation)),
    prepare: async ({ state, body, runEffect }) => {
      assertResourcesReleased(state);
      assertGenerationOnlyAction(state, 'apply-patch');
      const mission = state.missions.find((item) => item.id === state.activeMissionId) || {};
      const generationOnly = mission.executionMode === 'generate-only';
      if (generationOnly && typeof freezePendingCandidate !== 'function') {
        throw freezeError('PENDING_CANDIDATE_FREEZER_UNAVAILABLE', 'Generation-only candidate storage is not configured; no test will be started.');
      }
      const runtime = await agentRuntime.describe();
      const candidate = (state.candidateEvaluations || []).find((item) => item.id === body.candidate);
      const sourceRunId = candidate?.sourceRunId || state.agent?.runId || null;
      if (generationOnly && (state.agent?.resourceRelease?.confirmed !== true
        || !['completed', 'awaiting_action'].includes(state.agent?.status)
        || pendingMissionResources(state).some(resource => resource.kind !== 'agent'
          && !(isAgentDirectedIteration(state) && resource.kind === 'test')))) {
        throw freezeError('MISSION_RESOURCE_RELEASE_PENDING', 'Candidate freezing requires confirmed release of the generating Agent.');
      }
      const declaredFiles = String(candidate?.files || '').split(',').map((item) => item.trim()).filter(Boolean);
      const codexPatch = isManagedWorkspaceRuntimeMode(runtime.mode) ? await workspaceManager.captureDiff(await ensureMissionWorkspace(state.activeMissionId)) : null;
      const actualFiles = (codexPatch?.changedFiles || []).map((file) => file.replaceAll('\\', '/'));
      const normalizedDeclaredFiles = declaredFiles.map((file) => file.replaceAll('\\', '/'));
      const undeclaredFiles = actualFiles.filter((file) => !normalizedDeclaredFiles.includes(file));
      const missingFiles = normalizedDeclaredFiles.filter((file) => !actualFiles.includes(file));
      const codexPolicyChecks = isManagedWorkspaceRuntimeMode(runtime.mode) ? [
        { id: 'patch.diff.nonempty', label: 'Mission 工作区存在真实 Git Diff', passed: Boolean(codexPatch?.dirty && codexPatch.diff) },
        { id: 'patch.diff.matches', label: 'Candidate 文件清单与真实 Diff 一致', passed: undeclaredFiles.length === 0 && missingFiles.length === 0, detail: { undeclaredFiles, missingFiles } },
      ] : [];
      const policyChecks = [
        { id: 'candidate.exists', label: '候选身份有效', passed: Boolean(candidate) },
        { id: 'patch.declared', label: 'Patch 文件清单非空', passed: declaredFiles.length > 0 },
        { id: 'patch.paths', label: '变更路径位于受控工作区', passed: declaredFiles.length > 0 && declaredFiles.every((file) => !path.isAbsolute(file) && !file.split(/[\\/]/).includes('..') && !file.startsWith('.git')) },
        ...codexPolicyChecks,
        { id: 'risk.policy', label: '风险未命中强制人工介入', passed: state.agent?.currentAction?.risk !== 'high' },
      ];
      if (policyChecks.some((check) => !check.passed)) {
        throw new PatchPolicyCheckError(policyChecks);
      }
      if (generationOnly && (!codexPatch || !path.isAbsolute(codexPatch.workspace || '')
        || !sourceRunId || sourceRunId !== state.agent?.runId || candidate.patchDigest !== codexPatch.digest)) {
        throw freezeError('PENDING_CANDIDATE_BINDING_INVALID', 'Generation-only freezing requires the admitted candidate diff in its absolute managed workspace.');
      }
      return runEffect(async () => {
        const pendingValidation = generationOnly ? structuredClone(await freezePendingCandidate({
          state, mission, candidate: { ...structuredClone(candidate), sourceRunId }, workspace: codexPatch.workspace, diff: codexPatch,
        })) : null;
        if (pendingValidation) assertPendingBinding(pendingValidation, { state, candidate, sourceRunId, digest: codexPatch.digest, path });
        else if (generationOnly) throw freezeError('PENDING_CANDIDATE_BINDING_INVALID', 'Candidate freezer returned no durable manifest.');
        const checkpoint = isManagedWorkspaceRuntimeMode(runtime.mode) && state.workflowRecovery?.checkpoints?.length
          ? state.workflowRecovery.checkpoints.at(-1)
          : await createWorkspaceCheckpoint(state.activeMissionId, 'candidate', body.candidate);
        const workspace = isManagedWorkspaceRuntimeMode(runtime.mode)
          ? { workspace: path.relative(rootDir, codexPatch.workspace).replaceAll('\\', '/'), files: actualFiles.map((file) => ({ path: file, status: 'modified' })), digest: codexPatch.digest, diff: codexPatch.diff }
          : await applyCandidatePatch(state.activeMissionId, body.candidate);
        const appliedDiff = codexPatch || await workspaceManager.captureDiff(await ensureMissionWorkspace(state.activeMissionId));
        if (!isManagedWorkspaceRuntimeMode(runtime.mode)) workspace.digest = appliedDiff.digest, workspace.diff = appliedDiff.diff;
        const missionArtifacts = artifactDirForMission(state.activeMissionId, mission.repository, mission.projectRoot);
        const artifactDir = isAgentDirectedIteration(state)
          ? path.join(missionArtifacts, 'candidate-generations', pendingValidation.manifestDigest.replace(/^sha256:/, '')) : missionArtifacts;
        await mkdir(artifactDir, { recursive: true });
        const patchPath = path.join(artifactDir, `${body.candidate}.patch`);
        const manifestPath = path.join(artifactDir, `${body.candidate}.manifest.json`);
        const sourceReferences = Array.isArray(candidate?.sourceReferences) ? candidate.sourceReferences : [];
        await writeFile(patchPath, appliedDiff.diff, 'utf8');
        await writeFile(manifestPath, `${JSON.stringify({ schemaVersion: 1, missionId: state.activeMissionId, candidateId: body.candidate, digest: appliedDiff.digest, files: appliedDiff.changedFiles, sourceReferences, sourceRunId, createdAt: now().toISOString() }, null, 2)}\n`, 'utf8');
        if (mission.sourceRoot && mission.runtimeRoot) await workspaceManager.updateSourceRegistry({ sourceRoot: mission.sourceRoot, runtimeRoot: mission.runtimeRoot, missionId: state.activeMissionId, references: sourceReferences });
        return {
          payload: { candidateId: body.candidate, candidate: candidate ? structuredClone(candidate) : null, sourceRunId, pendingValidation, checkpoint, workspace, digest: appliedDiff.digest, files: actualFiles, sourceReferences, artifacts: { patch: patchPath, manifest: manifestPath }, policyChecks, runtimeMode: runtime.mode },
          result: { workspace, policyChecks },
        };
      });
    },
    apply: (state, payload) => {
      const mission = state.missions?.find(item => item.id === state.activeMissionId) || {};
      let candidate = (state.candidateEvaluations || []).find((item) => item.id === payload.candidateId);
      // If the Agent result was projected immediately before this command but
      // its state snapshot was lost in the same crash window, the frozen
      // command payload remains the authoritative candidate identity.
      if (!candidate && payload.candidate?.id === payload.candidateId) {
        state.candidateEvaluations = [...(state.candidateEvaluations || []), structuredClone(payload.candidate)];
        candidate = state.candidateEvaluations.at(-1);
      }
      if (!candidate) throw Object.assign(new Error('Candidate identity is unavailable for patch application recovery.'), { code: 'PATCH_CANDIDATE_NOT_FOUND', status: 409 });
      candidate.patchDigest = payload.digest;
      candidate.sourceRunId = payload.sourceRunId ?? payload.candidate?.sourceRunId ?? null;
      if (isManagedWorkspaceRuntimeMode(payload.runtimeMode)) candidate.files = payload.files.join(', ');
      candidate.artifacts = payload.artifacts;
      state.patchApplied = true;
      state.appliedCandidateId = payload.candidateId;
      state.stage = 'validation';
      state.workflowRecovery = {
        ...(state.workflowRecovery || {}),
        previousBest: state.workflowRecovery?.previousBest || structuredClone(state.currentBest || { candidateId: null, version: 'baseline', value: '--', improvement: '--', status: 'active' }),
        worktree: { ...(state.workflowRecovery?.worktree || {}), candidateId: payload.candidateId, status: 'active', activatedAt: now().toISOString() },
        checkpoints: [...(state.workflowRecovery?.checkpoints || []).filter((item) => item.id !== payload.checkpoint.id), payload.checkpoint].slice(-5),
        lastRecovery: null,
        invalidatedArtifacts: [],
      };
      const environments = state.testMatrix?.environments || mission.hardware || [];
      const correctnessCases = state.testMatrix?.testSpec?.correctness?.requestedCases ?? state.testMatrix?.correctnessCases;
      state.agent = {
        ...state.agent,
        status: 'awaiting_action',
        phase: '异构验证已就绪',
        currentAction: { id: 'action.validation-matrix', type: 'test.plan', title: `运行 ${environments.join(' + ') || '已声明环境'} 测试矩阵`, reason: 'Patch 自动策略检查已通过并写入隔离工作区，下一步验证正确性和完整性能。', expectedOutput: `${correctnessCases ?? '已声明'} 个 Correctness 用例 · ${environments.length} 个环境的 Full Benchmark`, risk: 'medium', approvalRequired: false, approvalPolicy: 'client-controlled' },
        messages: [...(state.agent?.messages || []), { id: `patch-${now().getTime()}`, phase: 'candidate', status: 'completed', title: 'Patch 自动检查通过并应用', detail: '变更边界、工作区路径和风险策略均已通过，补丁已写入隔离工作区。', time: '刚刚' }],
      };
      appendRuntimeEvent(state, 'patch.applied', { workspace: payload.workspace.workspace, checkpointId: payload.checkpoint.id, files: payload.workspace.files.map((file) => file.path), digest: payload.digest || null, artifacts: payload.artifacts, sourceReferences: payload.sourceReferences, policyChecks: payload.policyChecks, approvalRequired: false, mock: false }, { kind: 'workspace', mode: isManagedWorkspaceRuntimeMode(payload.runtimeMode) ? payload.runtimeMode : 'client' });
      if (payload.pendingValidation && isAgentDirectedIteration(state)) {
        state.agent = { ...state.agent, status: 'completed', currentAction: null };
        captureCandidateRun(state, payload.pendingValidation);
        state.iterationStats = { ...state.iterationStats, pendingValidation: null, pendingTest: null, pendingFeedback: null,
          loopStatus: 'running', loopStatusReason: null };
        state.missionPaused = mission.missionPaused = false;
        mission.status = 'running';
      } else if (payload.pendingValidation) {
        state.iterationStats = { ...(state.iterationStats || {}), pendingValidation: structuredClone(payload.pendingValidation),
          loopStatus: 'blocked', loopStatusReason: 'awaiting_backend' };
        state.missionPaused = true;
        state.agent = { ...state.agent, status: 'completed', phase: '候选已冻结，可提交测试或导出', currentAction: null };
        mission.status = 'blocked';
        mission.missionPaused = true;
      }
      addAuditEvent(state, 'Patch 自动策略检查通过', `${payload.workspace.workspace} · ${payload.candidateId} · 无需人工审批`, 'green', 'ShieldCheck');
    },
  },
  'rollback-stage': {
    tracksEffects: true,
    keyFor: (state) => `rollback-stage:${state.activeMissionId}:${state.workflowRecovery?.checkpoints?.at(-1)?.id || 'none'}`,
    isApplied: (state) => state.stage === 'candidate' && state.patchApplied === false,
    prepare: async ({ state, runEffect }) => {
      const checkpoint = state.workflowRecovery?.checkpoints?.at(-1);
      const recovery = await runEffect(() => restoreWorkspaceCheckpoint(checkpoint, state.activeMissionId));
      return { payload: { checkpointId: checkpoint.id, recovery }, result: { recovery } };
    },
    apply: (state, payload) => {
      const candidateId = state.appliedCandidateId || state.decisionReview?.candidateId;
      const invalidatedArtifacts = [
        state.benchmark?.runId ? { type: 'benchmark', id: state.benchmark.runId } : null,
        state.stage === 'evidence' && candidateId ? { type: 'evidence', id: `decision.${candidateId}` } : null,
      ].filter(Boolean);
      state.stage = 'candidate';
      state.patchApplied = false;
      state.benchmark = { status: 'idle', progress: 0, runId: null, startedAt: null, completedAt: null, durationMs: 2600, logs: [] };
      state.decisionReview = createDecisionReviewState('idle');
      state.agent = {
        ...state.agent,
        status: 'awaiting_approval',
        phase: '候选补丁审查',
        currentAction: { id: `action.${candidateId || 'candidate'}-restored`, type: 'candidate.plan', title: `重新审阅 ${candidateId || '候选'}`, reason: '流程已恢复到补丁应用前的工作区检查点。', expectedOutput: 'Candidate Plan · isolated worktree', risk: 'medium', approvalRequired: true },
        messages: [...(state.agent?.messages || []), { id: `rollback-${now().getTime()}`, phase: 'candidate', status: 'completed', title: '已返回补丁应用前', detail: `${payload.checkpointId} 已恢复，${invalidatedArtifacts.length} 个后续工件已失效。`, time: '刚刚' }],
      };
      state.workflowRecovery = {
        ...state.workflowRecovery,
        worktree: { ...state.workflowRecovery.worktree, status: 'restored' },
        lastRecovery: { type: 'stage_rollback', from: 'validation_or_evidence', to: 'candidate', checkpointId: payload.checkpointId, restoredAt: payload.recovery.restoredAt },
        invalidatedArtifacts: [...(state.workflowRecovery.invalidatedArtifacts || []), ...invalidatedArtifacts],
      };
      appendRuntimeEvent(state, 'workflow.stage_rolled_back', { from: 'validation_or_evidence', to: 'candidate', checkpointId: payload.checkpointId, invalidatedArtifacts }, { kind: 'recovery', mode: 'client' });
      addAuditEvent(state, '流程已返回补丁应用前', `${payload.checkpointId} · ${invalidatedArtifacts.length} artifacts invalidated`, 'warning', 'History');
    },
  },
});
