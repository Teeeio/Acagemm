import { isAgentDirectedIteration, createCandidateEvidenceView } from '../agent-directed-iteration.mjs';
import { createBestCandidateExport, createCurrentBestSourceReference, createFrozenCandidateSourceReference,
  createProjectImportSourceReference, projectImportSourcePaths, projectImportSourceDigest } from '../best-candidate-export.mjs';
import { canonicalJson, contentDigest, sourceFilesForRole } from '../execution-package-contract.mjs';
import { pendingTestIdentity, assertPendingTestAdmission } from '../pending-test-contract.mjs';
import { throwPreparationFailure } from '../generation-preparation.mjs';
import { assertMissionExecutionNotRetired, assertResourcesReleased, pendingMissionResources } from '../cancellation-contract.mjs';
import { assertFreshPausedDraft, assertDraftTestSpec } from './run-service.mjs';
import { hasConfirmedPreparedReference } from '../reference-preparation.mjs';
import { isFixedOperatorMission } from '../fixed-operator-profiles.mjs';

export const readCurrentBestCandidate = async (state, missionId, readPendingCandidate, sourceOnly = false) => {
    const mission = state.missions?.find(item => item.id === missionId);
    if (!mission) throw Object.assign(new Error('任务不存在。'), { status: 404, code: 'MISSION_NOT_FOUND' });
    const best = state.activeMissionId === missionId ? state.currentBest : mission.currentBest;
    if (!best?.candidateId) throw Object.assign(new Error('此任务还没有已验收并保留的最佳候选。'), { status: 404, code: 'BEST_CANDIDATE_NOT_FOUND' });
    if (!best.frozenCandidate?.reference) throw Object.assign(new Error('此旧最佳候选没有绑定冻结源码工件，不能用待测候选或当前工作树代替。'), { status: 409, code: 'BEST_CANDIDATE_SOURCE_UNAVAILABLE' });
    if (typeof readPendingCandidate !== 'function') throw Object.assign(new Error('冻结候选存储尚未接入。'), { status: 503, code: 'PENDING_CANDIDATE_STORE_UNAVAILABLE' });
    const bundle = await readPendingCandidate(best.frozenCandidate.reference);
    if (mission.semanticSnapshot?.digest !== bundle.manifest.semanticDigest
      || ['objective', 'operatorProfile', 'metric', 'hardware', 'targetProfile', 'implementation', 'sourcePolicy'].some(field =>
        canonicalJson(mission[field] ?? null) !== canonicalJson(bundle.manifest.mission[field] ?? null))) {
      throw Object.assign(new Error('任务条件与最佳候选的冻结合同不同，请保留原记录并先处理配置变更。'), { status: 409, code: 'BEST_CANDIDATE_CONTRACT_CHANGED' });
    }
    return sourceOnly ? createCurrentBestSourceReference({ best, bundle }) : createBestCandidateExport({ best, bundle });
  };

export const readCurrentBestSourceReference = (state, missionId, readPendingCandidate) => readCurrentBestCandidate(state, missionId, readPendingCandidate, true);

// This is a diagnostic input, not the independent Oracle or a source verdict.
// Only registered immutable Project blobs supply executable comparison bytes.
export const readDiagnosticComparisonSource = async ({ state, selector, oracleRunPy }, readImportedSource) => {
  const reject = message => { throw Object.assign(new Error(message), { code: 'DIAGNOSTIC_COMPARISON_INVALID', status: 409 }); };
  const keys = ['sourceProjectId', 'importedHead', 'snapshotDigest', 'sourceDigest'];
  if (!selector || typeof selector !== 'object' || Array.isArray(selector)
    || Object.keys(selector).sort().join(',') !== keys.sort().join(',')
    || typeof selector.sourceProjectId !== 'string' || !selector.sourceProjectId
    || !/^[a-f0-9]{40,64}$/.test(selector.importedHead || '')
    || !['snapshotDigest', 'sourceDigest'].every(key => /^sha256:[a-f0-9]{64}$/.test(selector[key] || '')))
    reject('An exact registered Project source selector is required for diagnostic comparison.');
  const mission = state.missions?.find(item => item.id === state.activeMissionId);
  const project = state.projects?.find(item => item.id === selector.sourceProjectId);
  if (!mission || !project || project.sourceImport?.mode !== 'working-tree-snapshot'
    || project.sourceImport.importedHead !== selector.importedHead || project.sourceImport.snapshotDigest !== selector.snapshotDigest)
    reject('Diagnostic comparison Project/import identity changed.');
  const paths = projectImportSourcePaths(mission);
  const entries = paths.filter(name => ['run.py', 'operator/run.py'].includes(name));
  const oracles = [...new Set(sourceFilesForRole(mission, 'oracle').map(file => file.path))];
  if (entries.length !== 1 || oracles.length !== 1 || entries[0] === oracles[0]
    || paths.length !== 2 || !paths.includes(oracles[0]) || typeof oracleRunPy !== 'string' || !oracleRunPy)
    reject('Diagnostic comparison currently requires one Python bridge and its separate unchanged Oracle; dependency closures are unsupported.');
  if (typeof readImportedSource !== 'function')
    throw Object.assign(new Error('Imported comparison source reader is unavailable.'), { code: 'DIAGNOSTIC_COMPARISON_UNAVAILABLE', status: 503 });
  const source = await readImportedSource({ project, paths });
  if (source?.projectId !== project.id || source.repository !== project.repository
    || canonicalJson(source.sourceImport) !== canonicalJson(project.sourceImport)
    || !Array.isArray(source.files) || canonicalJson(source.files.map(file => file.path)) !== canonicalJson(paths))
    reject('Comparison reader returned a foreign or incomplete source closure.');
  const decoded = new Map();
  for (const file of source.files) {
    if (file.encoding !== 'base64' || typeof file.content !== 'string'
      || !Number.isSafeInteger(file.size) || file.size <= 0 || file.size > 1024 * 1024)
      reject('Comparison source is not a bounded immutable UTF-8 blob.');
    const bytes = Buffer.from(file.content, 'base64');
    if (bytes.toString('base64') !== file.content || bytes.length !== file.size || contentDigest(bytes) !== file.digest
      || bytes.includes(0) || !Buffer.from(bytes.toString('utf8'), 'utf8').equals(bytes))
      reject('Comparison source bytes differ from their captured digest.');
    decoded.set(file.path, bytes.toString('utf8'));
  }
  if (projectImportSourceDigest({ entrypoint: entries[0], files: source.files }) !== selector.sourceDigest
    || decoded.get(oracles[0]) !== oracleRunPy)
    reject('Comparison source closure or independent Oracle does not match the requested identity.');
  const runPy = decoded.get(entries[0]);
  return { schemaVersion: 'operator-studio.diagnostic-comparison-source/v1', runPy,
    sourceDigest: contentDigest(runPy), origin: structuredClone(selector) };
};

export const readProjectImportSourceReference = async (state, selector, readImportedSource) => {
  const mission = state.missions?.find(item => item.id === state.activeMissionId);
  const project = state.projects?.find(item => item.id === selector.sourceProjectId);
  if (!mission || !project || state.activeProjectId !== project.id || mission.projectId !== project.id
    || mission.repository !== project.repository || project.sourceImport?.mode !== 'working-tree-snapshot'
    || project.sourceImport.importedHead !== selector.importedHead || project.sourceImport.snapshotDigest !== selector.snapshotDigest)
    throw Object.assign(new Error('Exact current Project import identity is required.'), { code: 'REFERENCE_REUSE_SOURCE_INVALID', status: 409 });
  if (typeof readImportedSource !== 'function')
    throw Object.assign(new Error('Imported source reader is unavailable.'), { code: 'REFERENCE_REUSE_UNAVAILABLE', status: 503 });
  const source = await readImportedSource({ project, paths: projectImportSourcePaths(mission) });
  return createProjectImportSourceReference({ mission, project, source, baseline: state.baseline, testMatrix: state.testMatrix });
};

// Source-only intake resolves an exact retained host reference. A terminal
// cancelled/failed task proves ownership/release here, never correctness or gain.
export const readFrozenCandidateSourceReference = async (state, missionId, manifestDigest, readPendingCandidate, readTask) => {
  const reject = message => { throw Object.assign(new Error(message), { code: 'REFERENCE_REUSE_SOURCE_INVALID', status: 409 }); };
  const mission = state.missions?.find(item => item.id === missionId);
  const target = state.missions?.find(item => item.id === state.activeMissionId);
  if (!mission) throw Object.assign(new Error('Source Mission does not exist.'), { code: 'MISSION_NOT_FOUND', status: 404 });
  if (!mission.projectId || mission.projectId !== target?.projectId) reject('Frozen source reuse requires the same Project.');
  if (typeof readPendingCandidate !== 'function' || typeof readTask !== 'function')
    throw Object.assign(new Error('Frozen source and original queue readers are required.'), { code: 'REFERENCE_REUSE_UNAVAILABLE', status: 503 });
  const source = state.activeMissionId === missionId ? state : mission;
  assertMissionExecutionNotRetired(state, missionId);
  assertMissionExecutionNotRetired(source, missionId);
  assertResourcesReleased(source);
  if (pendingMissionResources(source).length || source.workflowRecovery?.commandRecovery?.status === 'blocked')
    reject('Release source execution resources and resolve its command recovery first.');
  const reference = [source.benchmark?.automaticFrozenCandidate, source.iterationStats?.pendingValidation]
    .find(item => item?.missionId === missionId && item.manifestDigest === manifestDigest);
  const candidate = source.candidateEvaluations?.find(item => item.id === source.appliedCandidateId);
  const benchmark = source.benchmark;
  if (!/^sha256:[a-f0-9]{64}$/.test(manifestDigest || '') || !reference || !candidate
    || source.appliedCandidateId !== reference.candidateId || candidate.id !== reference.candidateId
    || candidate.patchDigest !== reference.patchDigest || candidate.sourceRunId !== reference.sourceRunId
    || !reference.sourceRunId || source.agent?.runId !== reference.sourceRunId
    || source.agent.resourceRelease?.confirmed !== true
    || benchmark?.purpose !== 'candidate' || !benchmark.testTaskId || !benchmark.runId
    || !['completed', 'complete', 'failed', 'cancelled'].includes(benchmark.status)
    || benchmark.resourceRelease?.confirmed !== true
    || benchmark.candidate?.id !== reference.candidateId || benchmark.candidate.digest !== reference.patchDigest
    || benchmark.candidate.sourceRunId !== reference.sourceRunId)
    reject('The retained source must match the current candidate, generation and released candidate test.');
  const bundle = await readPendingCandidate(reference);
  if (mission.semanticSnapshot?.digest !== bundle.manifest.semanticDigest
    || canonicalJson(source.testMatrix || mission.testMatrix) !== canonicalJson(bundle.manifest.testMatrix)
    || ['objective', 'operatorProfile', 'metric', 'hardware', 'targetProfile', 'implementation', 'sourcePolicy', 'sourceFiles'].some(field =>
      canonicalJson(mission[field] ?? null) !== canonicalJson(bundle.manifest.mission[field] ?? null)))
    reject('The source Mission contracts changed after the candidate was frozen.');
  const task = await readTask(benchmark.testTaskId);
  if (task?.taskId !== benchmark.testTaskId || task.payload?.requestId !== benchmark.runId
    || task.payload?.missionId !== missionId || task.payload?.purpose !== 'candidate'
    || task.payload?.candidate?.id !== reference.candidateId || task.payload.candidate.digest !== reference.patchDigest
    || task.payload.candidate.sourceRunId !== reference.sourceRunId)
    reject('The original queue receipt belongs to a different frozen candidate.');
  return createFrozenCandidateSourceReference({ reference, bundle, task });
};

export const createCandidateValidationService = ({ loadState, persistState, executeCommand, journal, registry, guardSupportedRuntimeAction, guardMutation = () => {}, guardWorkflowTransition, readPendingCandidate, verifySourceReuse = null } = {}) => {
  if (typeof loadState !== 'function' || typeof persistState !== 'function' || typeof executeCommand !== 'function' || !journal || !registry || typeof guardSupportedRuntimeAction !== 'function' || typeof guardWorkflowTransition !== 'function') {
    throw new TypeError('Candidate validation service requires state, command, guard, journal, and registry dependencies.');
  }

  const execute = (state, type, body = {}) => executeCommand({ journal, saveState: persistState, registry, state, type, body, expectedVersion: state.stateVersion });

  const getPendingCandidate = async (missionId, manifestDigest = null) => {
    const state = await loadState();
    const mission = state.missions?.find((item) => item.id === missionId);
    if (!mission) throw Object.assign(new Error('任务不存在。'), { status: 404, code: 'MISSION_NOT_FOUND' });
    const stats = state.activeMissionId === missionId ? state.iterationStats : mission.iterationStats;
    const selected = isAgentDirectedIteration(mission) ? (manifestDigest ? stats?.candidateRuns?.find(r => r.manifestDigest === manifestDigest) : stats?.candidateRuns?.at(-1)) : null;
    const pending = selected?.frozenCandidate || (state.activeMissionId === missionId ? state.iterationStats : mission.iterationStats)?.pendingValidation;
    if (!pending || pending.missionId !== missionId) throw Object.assign(new Error('此任务没有已冻结的待测候选。'), { status: 404, code: 'PENDING_CANDIDATE_NOT_FOUND' });
    if (typeof readPendingCandidate !== 'function') throw Object.assign(new Error('待测候选导出尚未接入。'), { status: 503, code: 'PENDING_CANDIDATE_STORE_UNAVAILABLE' });
    // The store verifies frozen bytes; never reconstruct an export from the
    // mutable workspace or advance the workflow during a snapshot query.
    return { pendingValidation: structuredClone(pending), bundle: await readPendingCandidate(pending),
      ...(isAgentDirectedIteration(mission) ? { candidateRuns: structuredClone(stats.candidateRuns || []) } : {}) };
  };

  const getBestCandidate = async missionId => readCurrentBestCandidate(await loadState(), missionId, readPendingCandidate);

  const importSourceCandidate = async (missionId, body = {}) => {
    const projectImport = body?.from === 'project-import';
    if (!body || typeof body !== 'object' || Array.isArray(body) || (projectImport
      ? Object.keys(body).sort().join(',') !== 'from,importedHead,snapshotDigest,sourceDigest,sourceProjectId'
        || typeof body.sourceProjectId !== 'string' || !body.sourceProjectId
        || !/^[a-f0-9]{40,64}$/.test(body.importedHead || '')
        || !['snapshotDigest', 'sourceDigest'].every(key => /^sha256:[a-f0-9]{64}$/.test(body[key] || ''))
      : Object.keys(body).sort().join(',') !== 'from,manifestDigest,sourceMissionId'
        || !['current-best', 'frozen-candidate'].includes(body.from) || typeof body.sourceMissionId !== 'string'
        || !/^sha256:[a-f0-9]{64}$/.test(body.manifestDigest || '')))
      throw Object.assign(new Error('Exact current-best, frozen-candidate or registered project-import source selector required.'), { code: 'REFERENCE_REUSE_REQUEST_INVALID', status: 400 });
    const state = await loadState();
    if (state.activeMissionId !== missionId) throw Object.assign(new Error('Select the exact target Mission.'), { code: 'REFERENCE_REUSE_REJECTED', status: 409 });
    if (typeof verifySourceReuse !== 'function') throw Object.assign(new Error('Source reuse is unavailable.'), { code: 'REFERENCE_REUSE_UNAVAILABLE', status: 503 });
    const existing = state.candidateEvaluations?.find(item => item.id === state.appliedCandidateId);
    await verifySourceReuse({ state, selector: body, candidate: existing, admitted: Boolean(existing) });
    return execute(state, 'import-source-candidate', body);
  };

  const importReviewedCandidate = async (missionId, body = {}) => {
    const state=await loadState();
    if(Object.keys(body).join(',')!=='envelopeDigest' || state.activeMissionId!==missionId)
      throw Object.assign(new Error('Exact active Mission and reviewed envelope digest required.'),{code:'REVIEWED_CANDIDATE_REJECTED',status:409});
    guardMutation(state);
    return execute(state,'import-reviewed-candidate',{missionId,envelopeDigest:body.envelopeDigest});
  };

  const settleReviewedCandidate=async(missionId,body={})=>{
    if(!body||Object.keys(body).sort().join(',')!=='envelopeDigest,runId,taskId')
      throw Object.assign(new Error('Exact reviewed envelope, task and test run required.'),{code:'REVIEWED_CANDIDATE_REJECTED',status:409});
    return execute(await loadState(),'settle-reviewed-candidate',{...body,missionId});
  };

  const applyPatch = async (body = {}) => {
    await guardSupportedRuntimeAction('Patch');
    const state = await loadState();
    guardMutation(state);
    guardWorkflowTransition(state, { stages: ['candidate'], actionType: 'candidate.plan', label: 'Patch 自动策略检查' });
    if (!body.candidate) {
      const error = new Error('候选标识不能为空。'); error.status = 409; error.code = 'CANDIDATE_MISMATCH'; throw error;
    }
    return execute(state, 'apply-patch', body);
  };

  const startBenchmark = async (body = {}) => {
    if (Object.hasOwn(body, 'pendingManifestDigest')) throw Object.assign(new Error('请使用冻结候选提交入口。'), { code: 'PENDING_TEST_EXPLICIT_ENTRY_REQUIRED', status: 400 });
    const state = await loadState();
    const reused = (state.candidateEvaluations || []).find(item => item.id === state.appliedCandidateId)?.sourceOrigin?.kind === 'reference-reuse';
    if (reused) {
      if (body.purpose !== 'candidate' || Object.keys(body).some(key => !['purpose', 'candidate', 'diagnosticComparison'].includes(key))
        || (body.candidate && body.candidate !== state.appliedCandidateId))
        throw Object.assign(new Error('Source validation accepts only its admitted candidate.'), { code: 'REFERENCE_REUSE_REQUEST_INVALID', status: 400 });
      if (typeof verifySourceReuse !== 'function') throw Object.assign(new Error('Source reuse is unavailable.'), { code: 'REFERENCE_REUSE_UNAVAILABLE', status: 503 });
      await verifySourceReuse({ state, candidate: state.candidateEvaluations.find(item => item.id === state.appliedCandidateId), admitted: true });
    } else if (state.missionPaused === true && body.purpose === 'baseline') {
      if (Object.keys(body).length !== 1) throw Object.assign(new Error('暂停草稿的基线测试只接受 purpose:baseline；源码和测试配置必须来自已确认的冻结参考。'),
        { code: 'PAUSED_BASELINE_REQUEST_INVALID', status: 400 });
      assertMissionExecutionNotRetired(state);
      assertResourcesReleased(state);
      const mission = state.missions?.find(item => item.id === state.activeMissionId);
      if (!mission || mission.executionMode !== 'iterate' || isFixedOperatorMission(mission)) throw Object.assign(
        new Error('仅普通迭代草稿可在暂停时显式测试已确认参考。'), { code: 'PAUSED_BASELINE_UNAVAILABLE', status: 409 });
      assertFreshPausedDraft(state, mission, { allowPreparationRetry: false });
      assertDraftTestSpec(state, mission);
      if (canonicalJson(state.baseline) !== canonicalJson(mission.baseline)
        || !hasConfirmedPreparedReference(mission, state.baseline?.source)) throw Object.assign(
        new Error('原参考尚未完成冻结语义绑定，不能提交暂停草稿的基线测试。'), { code: 'PAUSED_BASELINE_UNAVAILABLE', status: 409 });
    } else guardMutation(state);
    const purpose = body.purpose === 'baseline' || body.testPurpose === 'baseline' ? 'baseline' : 'candidate';
    if (purpose === 'baseline') {
      guardWorkflowTransition(state, { stages: ['diagnosis', 'candidate', 'validation'], label: 'Baseline 提交' });
    } else {
      if (!reused) guardWorkflowTransition(state, { stages: ['validation'], actionType: 'test.plan', label: 'Benchmark 提交' });
      if (!state.patchApplied) return { statusCode: 409, payload: { error: '请先应用候选补丁。', code: 'PATCH_REQUIRED_BEFORE_CANDIDATE_BENCHMARK' } };
    }
    const matrix = body.matrix || state.testMatrix;
    if (!Array.isArray(matrix?.environments) || !matrix.environments.length || !Array.isArray(matrix?.stages) || !matrix.stages.length) {
      return { statusCode: 400, payload: { error: '本次测试矩阵至少需要一个环境和一个验证阶段。', code: 'TEST_MATRIX_INVALID' } };
    }
    const candidateId = body.candidate || state.appliedCandidateId;
    if (purpose !== 'baseline' && !candidateId) {
      return { statusCode: 409, payload: { error: '无法确定本次测试对应的候选，请重新应用候选 Patch。', code: 'TEST_CANDIDATE_MISSING' } };
    }
    return { result: await execute(state, 'start-benchmark', body) };
  };

  const submitPendingCandidate = async (missionId, body = {}) => {
    if (!body || typeof body !== 'object' || Array.isArray(body)
      || Object.keys(body).some(key => key !== 'manifestDigest')) {
      throw Object.assign(new Error('冻结候选提交只接受 manifestDigest，代码与测试配置来自冻结记录。'), { code: 'PENDING_TEST_REQUEST_INVALID', status: 400 });
    }
    const state = await loadState();
    const identity = { missionId, manifestDigest: body.manifestDigest };
    const view = isAgentDirectedIteration(state) ? createCandidateEvidenceView(state, body.manifestDigest) : state;
    pendingTestIdentity(view, identity);
    const submission = view.iterationStats.pendingTest;
    if (submission?.manifestDigest === body.manifestDigest && submission.status !== 'baseline_complete') {
      const receipt = submission.candidate || submission.baseline;
      if (receipt?.taskId) return { status: 'skipped_idempotent', state, result: structuredClone(receipt) };
    }
    assertPendingTestAdmission(view, identity);
    return execute(state, 'start-benchmark', { pendingManifestDigest: body.manifestDigest,
      purpose: submission?.status === 'baseline_complete' ? 'candidate' : 'baseline' });
  };

  const newPendingAttempt = async (missionId, body = {}) => {
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => key !== 'manifestDigest')
      || typeof body.manifestDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/.test(body.manifestDigest)) {
      throw Object.assign(new Error('新尝试只接受冻结候选的 manifestDigest。'), { code: 'PENDING_TEST_REQUEST_INVALID', status: 400 });
    }
    const state = await loadState();
    const prior = await journal.findByKey(`pending-attempt:${missionId}:${body.manifestDigest}`);
    // Recovery commits the snapshot before acknowledging the journal entry.
    // That committed cursor plus the exact child lineage is also an idempotent
    // receipt; active selection has already moved away from the parent.
    if (['prepared', 'applied'].includes(prior?.status) && prior.missionId === missionId
      && Number(state.commandJournalSeq) >= Number(prior.seq) && prior.result?.started === false
      && state.missions?.some(m => m.id === prior.result?.missionId
        && m.attemptOrigin?.missionId === missionId && m.attemptOrigin?.manifestDigest === body.manifestDigest)) {
      return { status: 'skipped_idempotent', state, result: structuredClone(prior.result) };
    }
    pendingTestIdentity(state, { missionId, manifestDigest: body.manifestDigest });
    return execute(state, 'new-pending-attempt', body);
  };

  const rollbackStage = async () => {
    await guardSupportedRuntimeAction('Workflow Rollback');
    const state = await loadState();
    guardMutation(state);
    if (state.decisionReview?.status === 'awaiting_review') {
      const error = new Error('请先撤回待处理的人工意见，再返回上一步。'); error.status = 409; error.code = 'DECISION_REVIEW_PENDING'; throw error;
    }
    guardWorkflowTransition(state, { stages: ['validation', 'evidence'], label: '返回上一步' });
    return execute(state, 'rollback-stage');
  };

  const pendingFeedbackAction = async (missionId, body, type) => {
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => key !== 'manifestDigest')) {
      throw Object.assign(new Error('反馈操作只接受 manifestDigest。'), { code: 'PENDING_TEST_REQUEST_INVALID', status: 400 });
    }
    const state = await loadState();
    // A repeated continue returns the committed original run, even if it has
    // already frozen a later candidate. It never launches another generation.
    if (type === 'continue-pending-candidate' && state.activeMissionId === missionId) {
      const previous = await journal.findByKey(`pending-continue:${missionId}:${body.manifestDigest}`);
      if (previous?.status === 'applied' && previous.missionId === missionId && previous.result?.runId) {
        return { status: 'skipped_idempotent', state, result: structuredClone(previous.result) };
      }
    }
    const view = isAgentDirectedIteration(state) ? createCandidateEvidenceView(state, body.manifestDigest) : state;
    pendingTestIdentity(view, { missionId, manifestDigest: body.manifestDigest });
    if (isAgentDirectedIteration(state) && type === 'continue-pending-candidate') throw Object.assign(new Error('新模式通过原 Run 入口选择父版本并开始下一次生成。'), { code: 'AGENT_DIRECTED_USE_RUN', status: 409 });
    return throwPreparationFailure(await execute(state, type, body));
  };
  const settlePendingCandidate = (missionId, body = {}) => pendingFeedbackAction(missionId, body, 'settle-pending-candidate');
  const continuePendingCandidate = (missionId, body = {}) => pendingFeedbackAction(missionId, body, 'continue-pending-candidate');

  return Object.freeze({ importSourceCandidate, importReviewedCandidate, settleReviewedCandidate, applyPatch, startBenchmark, rollbackStage, getPendingCandidate, getBestCandidate, submitPendingCandidate,
    settlePendingCandidate, continuePendingCandidate, newPendingAttempt });
};
