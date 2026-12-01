import { wrapCandidateCommand } from '../agent-directed-iteration.mjs';
import { canonicalJson, contentDigest, sourceFilesForRole } from '../execution-package-contract.mjs';
import { planCandidateDiagnostics } from '../diagnostic-policy.mjs';
import { assertResourcesReleased, pendingMissionResources } from '../cancellation-contract.mjs';
import { inspectRoundBudget } from '../round-budget-contract.mjs';
import { remainingMissionBudgetMs, fixedIterationRoundsComplete } from '../iteration-loop.mjs';
import { pendingTestInputs } from '../pending-test-contract.mjs';
import { assertSemanticTaskBinding, semanticSourceDigest } from '../semantic-snapshot.mjs';
import { buildExpectedDiagnosticBinding } from '../evidence-decision.mjs';
import { baselineMatchesRun } from '../accept-gate.mjs';

const referenceCandidateSnapshot = candidate => ({ sourceRunId: null, digestKind: candidate.digestKind,
  sourceOrigin: structuredClone(candidate.sourceOrigin), workspaceSource: structuredClone(candidate.workspaceSource) });
const executionPackageSnapshot = request => Object.fromEntries(['packageDigest', 'admissionId', 'preparedArtifactDigest',
  'environmentDigest', 'acceptanceDigest', 'workspaceId', 'target', 'build', 'adapter'].map(key => [key, request[key]]));
const referenceIdentityMatches = (state, benchmark, candidate) => Boolean(buildExpectedDiagnosticBinding({ ...state,
  benchmark: { ...benchmark, candidate: { id: candidate.id, digest: candidate.patchDigest, ...referenceCandidateSnapshot(candidate) } },
}).sourceIdentity);

const captureSubmission = (intent, task) => ({
  payload: { ...intent.payload, taskId: task.taskId, submittedAt: task.submittedAt },
  result: { runId: intent.runId, taskId: task.taskId },
});
const capturePreparationRejection = payload => ({ payload,
  result: { preparationRejected: true, preparationId: payload.preparationDiagnostic.preparationId,
    manifestDigest: payload.pendingValidation.manifestDigest } });

export const createBenchmarkCommands = ({
  addAuditEvent,
  appendRuntimeEvent,
  baselineMatchesMatrix,
  createSemanticTaskBinding,
  hashKey,
  isFixedOperatorMission,
  localC500Config,
  missionShapeKeyFor,
  normalizeBaselineKind,
  operatorTestQueue,
  prepareExecutionPackage = null,
  readPendingCandidate = null,
  freezeCandidateSource = null,
  verifySourceReuse = null,
  readDiagnosticComparison = null,
  timeoutSeconds = 600,
  // Run IDs are derived from the durable command effect identity.
  readMissionRunPy,
  resolveBaselineRunPlan,
  now = () => new Date(),
}) => Object.freeze({
  'start-benchmark': wrapCandidateCommand({
    tracksEffects: true,
    scopeFor: () => 'mission-runtime',
    keyFor: (state, body) => body?.pendingManifestDigest
      ? `pending-test:${state.activeMissionId}:${body.pendingManifestDigest}:${body.purpose}`
      : `benchmark:${state.activeMissionId}:${body?.purpose || body?.testPurpose || 'candidate'}:${body?.candidate || state.appliedCandidateId}:${body?.candidateDigest || (state.candidateEvaluations || []).find((c) => c.id === (body?.candidate || state.appliedCandidateId))?.patchDigest}:${hashKey(JSON.stringify(body?.matrix || state.testMatrix))}`
        + (Object.hasOwn(body || {}, 'diagnosticComparison') ? `:comparison:${hashKey(canonicalJson(body.diagnosticComparison))}` : ''),
    isApplied: (state, payload) => payload?.preparationDiagnostic
      ? state.iterationStats?.pendingTest?.preparationDiagnostic?.preparationId === payload.preparationDiagnostic.preparationId
      : state.benchmark?.status === 'running'
      && state.benchmark?.purpose === payload?.purpose
      && (payload?.pendingValidation
        ? state.benchmark?.pendingManifestDigest === payload.pendingValidation.manifestDigest
          && state.benchmark?.runId === payload.runId && state.benchmark?.testTaskId === payload.taskId
        : (payload?.purpose === 'baseline' || state.appliedCandidateId === payload?.candidateId))
      && JSON.stringify(state.benchmark?.matrix || {}) === JSON.stringify(payload?.matrix || {})
      && (!payload?.diagnosticsPlan?.reproducibility?.comparisonSource
        || canonicalJson(state.benchmark?.diagnosticsPlan) === canonicalJson(payload.diagnosticsPlan)),
    plan: ({ effectId }) => ({ runId: 'run_' + effectId.slice(7).toUpperCase() }),
    recover: async ({ state, intent }) => {
      if (intent.preparationRejection) return { status: 'prepared', prepared: capturePreparationRejection(intent.preparationRejection) };
      const task = await operatorTestQueue.findByRequestId(intent.runId, state.activeMissionId, intent.request);
      if (!task) return { status: 'not_started' };
      if (!intent.payload || !intent.request) return { status: 'unknown' };
      if (intent.payload.sourceOrigin) {
        const candidate = state.candidateEvaluations?.find(item => item.id === intent.payload.candidateId);
        await verifySourceReuse({ state, candidate, admitted: true, recordedSubmission: { ...intent.payload.sourceReuseSubmission, taskId: task.taskId, runId: intent.runId } });
      }
      return { status: 'prepared', prepared: captureSubmission(intent, task) };
    },
    validateApply: async ({ state, payload }) => {
      if (!payload.sourceOrigin) return;
      const candidate = state.candidateEvaluations?.find(item => item.id === payload.candidateId);
      if (typeof verifySourceReuse !== 'function') throw Object.assign(new Error('Source verification unavailable.'), { code: 'REFERENCE_REUSE_UNAVAILABLE', status: 503 });
      const observed = await verifySourceReuse({ state, candidate, admitted: true,
        recordedSubmission: { ...payload.sourceReuseSubmission, taskId: payload.taskId, runId: payload.runId } });
      if (canonicalJson(observed.origin) !== canonicalJson(payload.sourceOrigin))
        throw Object.assign(new Error('Prepared source provenance changed.'), { code: 'REFERENCE_REUSE_SOURCE_CHANGED', status: 409 });
      if (payload.sourceIdentity && !referenceIdentityMatches(state, payload, candidate))
        throw Object.assign(new Error('Recorded source/package binding changed.'), { code: 'REFERENCE_REUSE_SOURCE_CHANGED', status: 409 });
    },
    prepare: async ({ state, body, intent, recordIntent, runEffect, deps }) => {
      if (intent.preparationRejection) return capturePreparationRejection(intent.preparationRejection);
      if (intent.request) {
        if (intent.payload?.sourceOrigin) {
          const candidate = state.candidateEvaluations?.find(item => item.id === intent.payload.candidateId);
          const observed = await verifySourceReuse({ state, candidate, admitted: true });
          if (canonicalJson(observed.origin) !== canonicalJson(intent.payload.sourceOrigin)) throw Object.assign(new Error('Recorded source changed.'), { code: 'REFERENCE_REUSE_SOURCE_CHANGED', status: 409 });
        }
        return captureSubmission(intent, await runEffect(() => operatorTestQueue.submit(intent.request)));
      }
      let frozen = null;
      if (body.pendingManifestDigest && Object.hasOwn(body, 'diagnosticComparison'))
        throw Object.assign(new Error('Pending frozen submissions cannot acquire new comparison inputs.'), { code: 'DIAGNOSTIC_COMPARISON_INVALID', status: 400 });
      if (body.pendingManifestDigest) {
        if (typeof readPendingCandidate !== 'function') throw Object.assign(new Error('Frozen candidate storage is unavailable.'), { code: 'PENDING_CANDIDATE_STORE_UNAVAILABLE', status: 503 });
        frozen = pendingTestInputs(state, await readPendingCandidate(state.iterationStats?.pendingValidation),
          { missionId: state.activeMissionId, manifestDigest: body.pendingManifestDigest }, { nowMs: now().getTime() });
        // The HTTP body contributes no code, matrix, source or timeout override.
        body = { purpose: body.purpose, pendingManifestDigest: body.pendingManifestDigest,
          ...(body.purpose === 'baseline' ? frozen.baselineBody : {}) };
      }
      const matrix = frozen?.matrix || body.matrix || state.testMatrix;
      const { runId } = intent;
      const mission = frozen?.mission || state.missions.find((item) => item.id === state.activeMissionId) || {};
      const purpose = body.purpose === 'baseline' || body.testPurpose === 'baseline' ? 'baseline' : 'candidate';
      const normalizedMatrix = {
        ...structuredClone(matrix),
        warmup: Number(body.warmup ?? matrix.warmup ?? 50),
        repeats: Number(body.repeats ?? matrix.repeats ?? 200),
        correctnessCases: Number(body.correctnessCases ?? matrix.correctnessCases ?? matrix.testSpec?.correctness?.requestedCases ?? 24),
      };
      const baselinePlan = purpose === 'baseline'
        ? await resolveBaselineRunPlan({ state: frozen ? { ...state, baseline: frozen.baseline } : state, mission, body, matrix: normalizedMatrix, readMissionRunPy })
        : null;
      if (frozen && baselinePlan && baselinePlan.runPy !== frozen.baseline.oracleRunPy) {
        throw Object.assign(new Error('Baseline resolution changed frozen bytes.'), { code: 'PENDING_TEST_BASELINE_CHANGED', status: 409 });
      }
      const baselineKind = baselinePlan?.baselineKind || null;
      const baselineSource = baselinePlan?.baselineSource || null;
      const candidateId = purpose === 'baseline' ? baselinePlan.candidateId : (frozen?.candidate.id || body.candidate || state.appliedCandidateId);
      const appliedCandidate = frozen?.candidate || (state.candidateEvaluations || []).find((candidate) => candidate.id === candidateId);
      const candidateSourceRunId = purpose === 'baseline' ? null : (appliedCandidate?.sourceRunId || null);
      const baselineDigestSeed = baselinePlan?.digestSeed || '';
      let candidateDigest = frozen && purpose === 'baseline' ? frozen.pending.baselineDigest
        : body.candidateDigest || appliedCandidate?.patchDigest || (purpose === 'baseline' ? `sha256:baseline-${hashKey(String(baselineDigestSeed))}` : null);
      if (!candidateDigest) {
        const error = new Error('候选缺少由真实工作区 Diff 生成的 digest，不能提交测试。');
        error.status = 409;
        error.code = 'TEST_CANDIDATE_DIGEST_MISSING';
        throw error;
      }
      if (purpose !== 'baseline' && !baselineMatchesMatrix(state.baseline || mission.baseline || {}, mission, normalizedMatrix)) {
        const error = new Error('优化候选测试前必须先完成当前有效 baseline：同一 runner、同一输入 shape、单文件 run.py。');
        error.status = 409;
        error.code = 'BASELINE_REQUIRED_BEFORE_CANDIDATE';
        error.details = {
          baselineStatus: state.baseline?.status || mission.baseline?.status || 'missing',
          expectedKind: state.baseline?.kind || mission.baseline?.kind || 'pytorch_reference',
          expectedShapeKey: missionShapeKeyFor(mission, normalizedMatrix),
          requestedEnvironments: normalizedMatrix.environments || mission.hardware || [],
        };
        throw error;
      }
      const baselineQualification = frozen && purpose !== 'baseline' ? state.agentDirectedEvidence?.baselineQualification : null;
      const qualifiedBaseline = baselineQualification?.missionId === mission.id
        && baselineQualification.runId === state.baseline?.evidence?.runId
        && baselineQualification.taskId === state.baseline?.evidence?.testTaskId;
      if (frozen && purpose !== 'baseline' && !qualifiedBaseline && (state.iterationStats.pendingTest?.manifestDigest !== frozen.pending.manifestDigest
        || state.iterationStats.pendingTest?.status !== 'baseline_complete'
        || !state.iterationStats.pendingTest?.baseline?.runId
        || state.iterationStats.pendingTest.baseline.runId !== state.baseline?.evidence?.runId)) {
        throw Object.assign(new Error('This frozen candidate requires its own completed baseline test.'), { code: 'PENDING_TEST_BASELINE_REQUIRED', status: 409 });
      }
      let automaticFrozenCandidate = null;
      let sourceInputs = null;
      let reusedSource = null;
      let preparedManifest = null;
      let preparedAdmission = null;
      if (!frozen && purpose === 'candidate' && appliedCandidate?.sourceOrigin) {
        if (typeof verifySourceReuse !== 'function') throw Object.assign(new Error('Source verification unavailable.'), { code: 'REFERENCE_REUSE_UNAVAILABLE', status: 503 });
        reusedSource = await verifySourceReuse({ state, candidate: appliedCandidate, admitted: true });
        const bundle = reusedSource.document.bundle, manifest = bundle.manifest;
        const oraclePaths = new Set(sourceFilesForRole(manifest.mission, 'oracle', manifest.candidate).map(file => file.path));
        sourceInputs = { remainingMs: reusedSource.remainingMs, deadlineAt: reusedSource.deadlineAt,
          baseline: { oracleRunPy: Buffer.from(bundle.baseline.content, 'base64').toString('utf8') },
          missionRunPy: { content: Buffer.from(bundle.files.find(file => file.path === manifest.entrypoint).content, 'base64').toString('utf8'),
            source: `reference-reuse:${bundle.manifestDigest}:${manifest.entrypoint}`,
            implementationFiles: Object.fromEntries(bundle.files.filter(file => file.path !== manifest.entrypoint && !oraclePaths.has(file.path)).map(file =>
              [file.path, Buffer.from(file.content, 'base64').toString('utf8')])) } };
      }
      if (!frozen && !reusedSource && purpose === 'candidate' && typeof freezeCandidateSource === 'function') {
        if (typeof readPendingCandidate !== 'function') throw Object.assign(new Error('Frozen candidate source reader is unavailable.'), { code: 'PENDING_CANDIDATE_STORE_UNAVAILABLE', status: 503 });
        assertResourcesReleased(state);
        if (state.agent?.resourceRelease?.confirmed !== true || !['completed', 'awaiting_action'].includes(state.agent?.status)
          || pendingMissionResources(state).some(resource => resource.kind !== 'agent')) {
          throw Object.assign(new Error('Candidate source freezing requires released generation/test resources.'), { code: 'MISSION_RESOURCE_RELEASE_PENDING', status: 409 });
        }
        const freezingState = structuredClone(state);
        freezingState.testMatrix = structuredClone(normalizedMatrix);
        // Content-addressed preparation creates no executable test/Agent effect.
        // Freeze before the complete submission intent, like prepareExecutionPackage;
        // runEffect marks only the queue submission that recovery can locate.
        automaticFrozenCandidate = await freezeCandidateSource({
          state: freezingState, mission, candidate: { ...structuredClone(appliedCandidate), sourceRunId: candidateSourceRunId },
        });
        const sourceState = structuredClone(freezingState);
        sourceState.iterationStats = { ...sourceState.iterationStats, pendingValidation: automaticFrozenCandidate };
        sourceInputs = pendingTestInputs(sourceState, await readPendingCandidate(automaticFrozenCandidate),
          { missionId: mission.id, manifestDigest: automaticFrozenCandidate.manifestDigest }, { nowMs: now().getTime() });
        if (automaticFrozenCandidate.candidateId !== candidateId || automaticFrozenCandidate.patchDigest !== candidateDigest
          || automaticFrozenCandidate.sourceRunId !== candidateSourceRunId) {
          throw Object.assign(new Error('Frozen automatic candidate differs from the admitted candidate.'), { code: 'PENDING_CANDIDATE_BINDING_INVALID', status: 409 });
        }
      }
      const executionInputs = sourceInputs || frozen;
      const missionRunPy = purpose === 'baseline'
        ? { content: baselinePlan.runPy, source: baselinePlan.runPySource }
        : executionInputs?.missionRunPy || await readMissionRunPy(state.activeMissionId, mission.repository, mission.projectRoot, mission.implementation, mission.operatorProfile);
      const referenceRunPy = purpose === 'baseline' ? baselinePlan.runPy
        : executionInputs?.baseline.oracleRunPy || state.baseline?.oracleRunPy || state.baseline?.materializer?.result?.runPy;
      const referenceDigest = semanticSourceDigest(referenceRunPy);
      const semanticBinding = mission.semanticSnapshot?.status === 'frozen'
        ? createSemanticTaskBinding(mission.semanticSnapshot, { testSpec: normalizedMatrix.testSpec,
          oracleDigest: referenceDigest, baselineDigest: referenceDigest })
        : null;
      const currentCandidate = (state.candidateEvaluations || []).find(item =>
        item.id === candidateId && item.patchDigest === candidateDigest && item.sourceRunId === candidateSourceRunId);
      // Only the internal Autopilot entry supplies this origin. A manual body,
      // a pending test or a replayed frozen intent cannot infer it from counters.
      const round = deps?.automaticIteration === true && !frozen && purpose === 'candidate'
        ? inspectRoundBudget(state, { nowMs: now().getTime() }) : null;
      const planning = currentCandidate?.iterationPlanning, binding = planning?.binding;
      const context = state.agent?.planningContext;
      const knownTerminalAutomaticRound = Boolean(round?.status === 'active' && round.tracked && !round.expired
        && state.iterationStats?.roundBudget?.status === 'active'
        && mission.executionMode !== 'generate-only' && state.activeMissionId === mission.id
        && state.appliedCandidateId === candidateId && candidateSourceRunId === state.agent?.runId
        && state.agent?.missionId === mission.id && state.agent?.roundId === round.roundId
        && planning?.status === 'validated' && binding?.missionId === mission.id
        && (binding.projectId ?? null) === (mission.projectId ?? null)
        && binding.candidateDigest === candidateDigest && binding.sourceRunId === candidateSourceRunId
        && (!context || context.missionId === mission.id && context.runId === candidateSourceRunId && context.roundId === round.roundId)
        && automaticFrozenCandidate?.missionId === mission.id && automaticFrozenCandidate.candidateId === candidateId
        && automaticFrozenCandidate.patchDigest === candidateDigest && automaticFrozenCandidate.sourceRunId === candidateSourceRunId
        && automaticFrozenCandidate.roundId === round.roundId
        && fixedIterationRoundsComplete(state, { pendingCorrectEvidenceRound: true }));
      let diagnosticsPlan = planCandidateDiagnostics({ state, mission, purpose, matrix: normalizedMatrix,
        backend: localC500Config, candidate: currentCandidate, knownTerminalAutomaticRound });
      if (Object.hasOwn(body, 'diagnosticComparison')) {
        if (purpose !== 'candidate' || localC500Config.kind !== 'local-metax-c500'
          || localC500Config.enabled !== true || localC500Config.mock || localC500Config.simulation || localC500Config.hardwareDisabled
          || !diagnosticsPlan || typeof readDiagnosticComparison !== 'function')
          throw Object.assign(new Error('Explicit interleaved comparison requires the real MetaX candidate path and host source reader.'), { code: 'DIAGNOSTIC_COMPARISON_UNAVAILABLE', status: 409 });
        const comparisonSource = await readDiagnosticComparison({ state, selector: body.diagnosticComparison, oracleRunPy: referenceRunPy });
        if (comparisonSource?.schemaVersion !== 'operator-studio.diagnostic-comparison-source/v1'
          || typeof comparisonSource.runPy !== 'string' || !comparisonSource.runPy
          || comparisonSource.sourceDigest !== contentDigest(comparisonSource.runPy)
          || canonicalJson(comparisonSource.origin) !== canonicalJson(body.diagnosticComparison))
          throw Object.assign(new Error('Host comparison source does not match the explicit immutable selector.'), { code: 'DIAGNOSTIC_COMPARISON_INVALID', status: 409 });
        diagnosticsPlan = { ...diagnosticsPlan, tools: [], baselineComparison: false,
          reason: 'explicit_interleaved_comparison: distinguish whole-call, host submission and instrumented device activity; observation only',
          reproducibility: { enabled: true, mode: 'candidate-interleaved/v1', order: 'ABBA-BAAB', budgetMs: 45000, comparisonSource } };
      }
      const request = {
        schemaVersion: 1, requestId: runId, missionId: state.activeMissionId,
        purpose, baselineKind,
        operator: mission.operatorProfile?.operator || mission.operator || body.operator || mission.semanticSnapshot?.operator || 'mla_paged_attention', candidate: { id: candidateId, digest: candidateDigest, remoteId: body.remoteCandidateId || null, ...(candidateSourceRunId ? { sourceRunId: candidateSourceRunId } : {}) },
        hardware: mission.hardware || matrix.environments, runtime: body.runtime || 'client-managed-runtime', metric: mission.metric || 'latency_p50',
        matrix: normalizedMatrix, tracer: { enabled: !localC500Config.executionMode?.startsWith('cpu'), format: 'operator-trace/v1' }, profiler: { enabled: !localC500Config.executionMode?.startsWith('cpu'), format: 'operator-profile/v1' },
        ...(diagnosticsPlan ? { diagnosticsPlan,
          tracer: { enabled: diagnosticsPlan.tools.includes('tracer'), format: 'operator-trace/v1' },
          profiler: { enabled: diagnosticsPlan.tools.includes('profiler'), format: 'operator-profile/v1' } } : {}),
        limits: { timeoutSeconds: executionInputs ? Math.max(1, Math.min(timeoutSeconds, Math.floor(executionInputs.remainingMs / 1000))) : Number(body.timeoutSeconds || timeoutSeconds) },
        ...(baselineSource ? { baselineSource } : {}),
        ...(baselinePlan?.materializationReport ? { baselineMaterialization: baselinePlan.materializationReport } : {}),
        ...(missionRunPy.content ? { runPy: missionRunPy.content, runPySource: missionRunPy.source } : {}),
        ...(purpose === 'baseline' && baselinePlan?.runPy
          ? { oracleRunPy: baselinePlan.runPy }
          : executionInputs ? { oracleRunPy: executionInputs.baseline.oracleRunPy }
          : (state.baseline?.oracleRunPy || state.baseline?.materializer?.result?.runPy)
            ? { oracleRunPy: state.baseline.oracleRunPy || state.baseline.materializer.result.runPy }
            : {}),
        ...(purpose !== 'baseline' && isFixedOperatorMission(mission) && (state.baseline?.source || mission.baseline?.source) ? { baselineSource: state.baseline?.source || mission.baseline?.source } : {}),
        ...(Object.keys(missionRunPy.implementationFiles || {}).length ? { implementationFiles: missionRunPy.implementationFiles } : {}),
        ...(body.packageId ? { packageId: body.packageId } : {}),
        ...(body.remoteCandidateId ? { remoteCandidateId: body.remoteCandidateId } : {}),
        ...(semanticBinding ? { semanticBinding } : {}),
      };
      const sourceMatrixBeforePreparation = reusedSource ? canonicalJson(normalizedMatrix) : null;
      const sourceDependenciesBeforePreparation = reusedSource ? canonicalJson(missionRunPy.implementationFiles || {}) : null;
      if (typeof prepareExecutionPackage === 'function') {
        const nowMs = now().getTime();
        const round = inspectRoundBudget(state, { nowMs });
        if (round.status === 'invalid') throw Object.assign(new Error(round.reason), { code: round.code, status: 409 });
        const deadlines = [nowMs + Number(request.limits.timeoutSeconds) * 1000,
          nowMs + remainingMissionBudgetMs(state, { nowMs })];
        if (executionInputs?.deadlineAt) deadlines.push(Date.parse(executionInputs.deadlineAt));
        if (['active', 'expired'].includes(round.status)) deadlines.push(Date.parse(round.deadlineAt));
        const deadlineMs = Math.min(...deadlines);
        if (!Number.isFinite(deadlineMs) || deadlineMs <= nowMs)
          throw Object.assign(new Error('Original execution/Mission/round deadline expired before package preparation.'), { code: 'PACKAGE_PREPARE_TIMEOUT', status: 409 });
        request.deadline = new Date(deadlineMs).toISOString();
        let packageBinding;
        try {
          packageBinding = await prepareExecutionPackage({ request: structuredClone(request), mission,
            matrix: normalizedMatrix, missionRunPy, purpose, candidateId });
        } catch (error) {
          const diagnostic = error.preparationDiagnostic;
          // Only the injected host preparation port can supply this receipt.
          // Body/worker observations never become queue results or Gate input.
          if (!frozen || purpose !== 'candidate'
            || diagnostic?.schemaVersion !== 'operator-studio.preparation-diagnostic/v1' || diagnostic.advisoryOnly !== true
            || diagnostic.binding?.missionId !== state.activeMissionId || diagnostic.binding?.workspaceId !== (mission.workspaceId || mission.id)
            || diagnostic.binding?.candidateId !== candidateId || diagnostic.binding?.candidateDigest !== candidateDigest
            || diagnostic.candidateSourceDigest !== contentDigest(missionRunPy.content)
            || diagnostic.oracleDigest !== contentDigest(request.oracleRunPy)
            || diagnostic.acceptance?.testSpecDigest !== contentDigest(canonicalJson(normalizedMatrix.testSpec))
            || diagnostic.acceptance?.semanticDigest !== semanticBinding?.semanticDigest
            || diagnostic.resourceRelease?.confirmed !== true || !diagnostic.resourceRelease.evidenceRef
            || !/^sha256:[a-f0-9]{64}$/.test(diagnostic.resourceRelease.receiptDigest || '')
            || diagnostic.error?.role !== 'candidate' || diagnostic.error.phase !== 'build'
            || !diagnostic.preparationId || !/^sha256:[a-f0-9]{64}$/.test(diagnostic.packageDigest || '')
            || !/^sha256:[a-f0-9]{64}$/.test(diagnostic.environmentDigest || '')
            || !Number.isFinite(Date.parse(diagnostic.observedAt)) || !Number.isFinite(Date.parse(diagnostic.deadline))
            || Date.parse(diagnostic.observedAt) >= Date.parse(diagnostic.deadline)
            || Date.parse(diagnostic.deadline) > deadlineMs) throw error;
          const payload = { pendingValidation: structuredClone(frozen.pending), preparationDiagnostic: structuredClone(diagnostic) };
          await recordIntent({ runId, preparationRejection: payload });
          return capturePreparationRejection(payload);
        }
        if (!packageBinding || typeof packageBinding !== 'object') {
          const error = new Error('Execution package preparation did not return an admission binding.');
          error.status = 409;
          error.code = 'PACKAGE_PREPARATION_INVALID';
          throw error;
        }
        const { executionManifest, executionAdmission, ...preparedRequest } = packageBinding;
        preparedManifest = executionManifest;
        preparedAdmission = executionAdmission;
        Object.assign(request, preparedRequest);
        // These host facts are never dispatched or accepted from a worker.
        delete request.executionManifest;
        delete request.executionAdmission;
        delete request.sourceIdentity;
        candidateDigest = request.candidate?.digest || candidateDigest;
      }
      if (semanticBinding) {
        if (semanticSourceDigest(request.oracleRunPy) !== referenceDigest) {
          throw Object.assign(new Error('Prepared execution package changed the independent reference bytes.'), { code: 'SEMANTIC_REFERENCE_SOURCE_CHANGED', status: 409 });
        }
        assertSemanticTaskBinding(request.semanticBinding, mission.semanticSnapshot, semanticBinding);
      }
      if (baselineQualification && !baselineMatchesRun(state.baseline.evidence, mission, normalizedMatrix,
        state.baseline.evidence.measurements?.[0], request.environmentDigest)) {
        throw Object.assign(new Error('Prepared environment does not match the original baseline qualification.'),
          { code: 'BASELINE_QUALIFICATION_ENVIRONMENT_CHANGED', status: 409 });
      }
      if (Object.hasOwn(body, 'diagnosticComparison') && canonicalJson(request.diagnosticsPlan) !== canonicalJson(diagnosticsPlan))
        throw Object.assign(new Error('Package preparation changed the frozen diagnostic comparison.'), { code: 'DIAGNOSTIC_COMPARISON_CHANGED', status: 409 });
      if (executionInputs) {
        request.deadline = new Date(Math.min(Date.parse(request.deadline || executionInputs.deadlineAt), Date.parse(executionInputs.deadlineAt))).toISOString();
      }
      let sourceIdentity = null;
      if (reusedSource && request.packageDigest) {
        const source = reusedSource.document.bundle.manifest;
        if (request.candidate?.id !== candidateId || request.candidate?.digest !== appliedCandidate.patchDigest
          || request.candidate?.sourceRunId != null || request.missionId !== state.activeMissionId
          || request.requestId !== runId || request.purpose !== 'candidate'
          || canonicalJson(request.matrix) !== sourceMatrixBeforePreparation
          || contentDigest(request.runPy || '') !== source.files.find(file => file.path === source.entrypoint)?.digest
          || contentDigest(request.oracleRunPy || '') !== source.baselineDigest
          || canonicalJson(request.implementationFiles || {}) !== sourceDependenciesBeforePreparation)
          throw Object.assign(new Error('Prepared request changed the verified source closure.'), { code: 'REFERENCE_REUSE_SOURCE_CHANGED', status: 409 });
        sourceIdentity = { executionManifest: structuredClone(preparedManifest), executionAdmission: structuredClone(preparedAdmission), sourceManifest: {
          entrypoint: source.entrypoint, files: structuredClone(source.files), baselineDigest: source.baselineDigest } };
        if (['frozen-candidate', 'project-import'].includes(reusedSource.origin.from))
          sourceIdentity.sourceReceipt = structuredClone(reusedSource.document.sourceReceipt);
        if (!referenceIdentityMatches(state, { sourceIdentity, sourceOrigin: reusedSource.origin, semanticBinding,
          matrix: normalizedMatrix, executionPackage: executionPackageSnapshot(request) }, appliedCandidate))
          throw Object.assign(new Error('Prepared package does not bind the verified source, specification and Workspace.'),
            { code: 'REFERENCE_REUSE_SOURCE_CHANGED', status: 409 });
      }
      if (automaticFrozenCandidate && (request.candidate?.id !== automaticFrozenCandidate.candidateId
        || request.candidate?.digest !== automaticFrozenCandidate.patchDigest
        || request.candidate?.sourceRunId !== automaticFrozenCandidate.sourceRunId)) {
        throw Object.assign(new Error('Prepared execution package changed the frozen candidate identity.'), { code: 'PENDING_CANDIDATE_BINDING_INVALID', status: 409 });
      }
      const assertSubmissionDeadline = () => {
        if (request.deadline == null) return;
        const deadlineMs = Date.parse(request.deadline), observedAt = now();
        if (!Number.isFinite(deadlineMs) || deadlineMs <= observedAt.getTime()) {
          throw Object.assign(new Error('Original deadline expired before first Benchmark submission; candidate and clocks are preserved.'), {
            code: 'BENCHMARK_SUBMISSION_DEADLINE_EXCEEDED', status: 409, retryable: false,
            details: { deadline: request.deadline, observedAt: observedAt.toISOString(), missionId: state.activeMissionId,
              candidateId, sourceRunId: candidateSourceRunId, phase: 'benchmark.admission', measured: false },
          });
        }
      };
      // Preparation and durable intent persistence can consume the last useful
      // time. Refuse a known first submission after its original deadline; the
      // existing intent.request recovery branch above still replays unchanged.
      if (reusedSource) await verifySourceReuse({ state, candidate: appliedCandidate, admitted: true });
      assertSubmissionDeadline();
      const submissionIntent = {
        runId, request,
        payload: {
          runId, purpose, baselineKind, baselineSource,
          ...(reusedSource ? { sourceOrigin: structuredClone(reusedSource.origin), sourceReuseSubmission: {
            requestDigest: contentDigest(canonicalJson(request)), targetClock: { startedAt: state.missionBudgetStartedAt, budgetMs: state.missionBudgetMs } } } : {}),
          ...(sourceIdentity ? { sourceIdentity } : {}),
          ...(diagnosticsPlan ? { diagnosticsPlan: structuredClone(diagnosticsPlan) } : {}),
          ...(frozen ? { pendingValidation: structuredClone(frozen.pending), baselineSourcePolicy: structuredClone(frozen.baseline.sourcePolicy) } : {}),
          // Both submission modes retain the same verified immutable source
          // reference for history/parent inspection. This is not automatic
          // iteration origin; that admission remains the local check above.
          ...(automaticFrozenCandidate || (frozen && purpose === 'candidate')
            ? { automaticFrozenCandidate: structuredClone(automaticFrozenCandidate || frozen.pending) } : {}),
          comparisonBaseline: purpose === 'baseline' ? null : {
            runId: state.baseline?.evidence?.runId || null,
            kind: state.baseline?.evidence?.kind || state.baseline?.kind || null,
            source: structuredClone(state.baseline?.evidence?.source || state.baseline?.source || null),
            ...(baselineQualification ? { qualification: structuredClone(baselineQualification) } : {}),
          },
          baselineOracleRunPy: purpose === 'baseline' ? baselinePlan?.runPy || null : null,
          semanticBinding, baselineResolution: baselinePlan?.resolution || null,
          baselineMaterialization: baselinePlan?.materializationReport || null,
          matrix: structuredClone(matrix), normalizedMatrix, candidateId, candidateDigest,
          ...(candidateSourceRunId ? { candidateSourceRunId } : {}),
          environments: matrix.environments, stages: matrix.stages,
          ...(request.packageDigest ? { executionPackage: {
            packageDigest: request.packageDigest, admissionId: request.admissionId,
            preparedArtifactDigest: request.preparedArtifactDigest || null,
            environmentDigest: request.environmentDigest, acceptanceDigest: request.acceptanceDigest,
            workspaceId: request.workspaceId, target: request.target,
            build: request.build, adapter: request.adapter,
          } } : {}),
        },
      };
      await recordIntent(submissionIntent);
      if (reusedSource) await verifySourceReuse({ state, candidate: appliedCandidate, admitted: true });
      assertSubmissionDeadline();
      return captureSubmission(submissionIntent, await runEffect(() => operatorTestQueue.submit(request)));
    },
    apply: (state, payload) => {
      if (payload.pendingValidation && state.iterationStats?.pendingValidation?.manifestDigest !== payload.pendingValidation.manifestDigest) {
        throw Object.assign(new Error('Pending candidate changed before command application.'), { code: 'PENDING_TEST_IDENTITY_MISMATCH', status: 409 });
      }
      if (payload.preparationDiagnostic) {
        state.iterationStats = { ...state.iterationStats, pendingTest: { ...state.iterationStats.pendingTest,
          manifestDigest: payload.pendingValidation.manifestDigest, status: 'preparation_rejected',
          preparationDiagnostic: structuredClone(payload.preparationDiagnostic) } };
        state.missionPaused = true;
        state.agent = { ...state.agent, status: 'completed', currentAction: null };
        appendRuntimeEvent(state, 'pending_candidate.preparation_rejected', {
          manifestDigest: payload.pendingValidation.manifestDigest, preparationId: payload.preparationDiagnostic.preparationId,
          advisoryOnly: true, error: payload.preparationDiagnostic.error }, { kind: 'policy', mode: 'client' });
        return;
      }
      state.testMatrix = structuredClone(payload.matrix);
      state.stage = 'validation';
      state.benchmark = {
        status: 'running', progress: 0, runId: payload.runId, startedAt: payload.submittedAt || now().toISOString(), completedAt: null, durationMs: 0,
        logs: [{ sequence: 1, progress: 0, message: `调度器已锁定 ${payload.environments.length} 个环境快照` }], matrix: structuredClone(payload.matrix),
        purpose: payload.purpose, baselineKind: payload.baselineKind, baselineSource: payload.baselineSource ? structuredClone(payload.baselineSource) : null, baselineMaterialization: payload.baselineMaterialization ? structuredClone(payload.baselineMaterialization) : null,
        comparisonBaseline: structuredClone(payload.comparisonBaseline || null),
        ...(payload.diagnosticsPlan ? { diagnosticsPlan: structuredClone(payload.diagnosticsPlan) } : {}),
        ...(payload.pendingValidation ? { pendingManifestDigest: payload.pendingValidation.manifestDigest } : {}),
        ...(payload.automaticFrozenCandidate ? { automaticFrozenCandidate: structuredClone(payload.automaticFrozenCandidate) } : {}),
        ...(payload.sourceOrigin ? { sourceOrigin: structuredClone(payload.sourceOrigin) } : {}),
        ...(payload.sourceIdentity ? { sourceIdentity: structuredClone(payload.sourceIdentity) } : {}),
        semanticBinding: payload.semanticBinding ? structuredClone(payload.semanticBinding) : null,
        candidate: { id: payload.candidateId, digest: payload.candidateDigest,
          ...(payload.candidateSourceRunId ? { sourceRunId: payload.candidateSourceRunId } : {}),
          ...(payload.sourceIdentity ? referenceCandidateSnapshot(state.candidateEvaluations.find(candidate => candidate.id === payload.candidateId)) : {}) }, testTaskId: payload.taskId, result: null,
        ...(payload.executionPackage ? { executionPackage: structuredClone(payload.executionPackage) } : {}),
        source: {
          kind: localC500Config.enabled ? `${localC500Config.kind || 'local-c500'}-adapter` : 'operator-test-service',
          transport: 'local-serial-queue',
          mock: localC500Config.enabled ? localC500Config.mock : true,
          liveHardware: localC500Config.enabled ? localC500Config.liveHardware === true : false,
        },
        lastServiceError: null,
      };
      if (payload.purpose === 'baseline') {
        state.baseline = {
          ...(state.baseline || { required: true, status: 'missing', sourcePolicy: { requireAuthority: true, requireSingleFileExpansion: true } }),
          kind: normalizeBaselineKind(payload.baselineKind),
          ...(payload.pendingValidation ? { sourcePolicy: structuredClone(payload.baselineSourcePolicy) } : {}),
          status: 'running',
          source: payload.baselineSource ? structuredClone(payload.baselineSource) : state.baseline?.source || null,
          oracleRunPy: payload.baselineOracleRunPy || state.baseline?.oracleRunPy || null,
          resolution: payload.baselineResolution
            ? structuredClone(payload.baselineResolution)
            : {
              ...(state.baseline?.resolution || {}),
              status: 'running',
              strategy: payload.baselineKind === 'naive_v0' ? 'fallback_naive_v0' : 'authoritative_first',
              kind: normalizeBaselineKind(payload.baselineKind),
              attemptedAuthority: payload.baselineKind !== 'naive_v0',
              reused: false,
              reason: payload.baselineKind === 'naive_v0' ? '权威 baseline 不可用，使用 v0 fallback。' : '正在执行权威 baseline。',
              resolvedAt: null,
              previousEvidenceRunId: null,
            },
        };
      }
      const title = payload.purpose === 'baseline'
        ? (normalizeBaselineKind(payload.baselineKind) === 'naive_v0' ? 'naive v0 baseline 已提交' : 'PyTorch reference baseline 已提交')
        : 'Full Benchmark 已提交';
      state.agent = { ...state.agent, status: 'executing', phase: payload.purpose === 'baseline' ? 'Baseline 验证' : '异构验证', currentAction: null, messages: [...(state.agent?.messages || []), { id: `test-${payload.runId}`, phase: 'validation', status: 'running', title: 'Validation Agent 已提交测试矩阵', detail: `${payload.runId} 正在 ${payload.environments.length} 个固定环境中执行。`, time: '刚刚' }] };
      if (payload.sourceOrigin) {
        state.missionPaused = true;
        state.agent = { ...state.agent, status: 'idle', phase: 'Reference source validation', currentAction: null,
          messages: [...(state.agent.messages || []).slice(0, -1), { id: `test-${payload.runId}`, phase: 'validation', status: 'running',
            title: 'Product Runtime submitted reused source', detail: payload.runId, time: 'just now' }] };
      }
      if (payload.pendingValidation) {
        state.missionPaused = true;
        state.iterationStats = { ...state.iterationStats, pendingTest: {
          ...(state.iterationStats.pendingTest || {}), manifestDigest: payload.pendingValidation.manifestDigest,
          status: `${payload.purpose}_running`,
          [payload.purpose]: { runId: payload.runId, taskId: payload.taskId, submittedAt: payload.submittedAt || null },
        } };
        // Queue work owns a test resource; no new generation process was started.
        state.agent = { ...state.agent, status: 'completed', phase: '冻结候选测试中', currentAction: null };
      }
      appendRuntimeEvent(state, 'operator_test.queued', { runId: payload.runId, taskId: payload.taskId, purpose: payload.purpose, baselineKind: payload.baselineKind, baselineSource: payload.baselineSource, baselineMaterialization: payload.baselineMaterialization, candidate: { id: payload.candidateId, digest: payload.candidateDigest }, environments: payload.environments, stages: payload.stages, matrix: structuredClone(payload.matrix) }, { kind: 'operator-test-queue', mode: 'client' });
      addAuditEvent(state, title, `${payload.runId} · ${payload.environments.length} environments`, 'blue', 'TestTube2');
    },
  }),
});
