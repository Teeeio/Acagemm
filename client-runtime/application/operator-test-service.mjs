import { canonicalJson, contentDigest } from '../execution-package-contract.mjs';
import { normalizeAnalysisRequest, buildRoundDiagnosticFacts } from '../diagnostic-feedback.mjs';
import { coverageIsComplete } from '../correctness-coverage.mjs';
import { pendingMissionResources, resourceReleaseBarrier } from '../cancellation-contract.mjs';
import { inspectRoundBudget } from '../round-budget-contract.mjs';
import { remainingMissionBudgetMs } from '../iteration-loop.mjs';
import { assertSemanticTaskBinding, semanticTestSpecDigest } from '../semantic-snapshot.mjs';

const RELEASED_REFERENCE_MODE = 'released-reference/v1';
const REFERENCE_BINDING_KEYS = ['missionId', 'projectId', 'semanticDigest', 'sourceResultDigest'];
const BINDING_KEYS = ['runId', 'missionId', 'projectId', 'roundId', 'semanticDigest', 'contextDigest', 'deadlineAt'];
const plain = value => value !== null && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const keys = (value, required, optional = []) => plain(value) && required.every(key => Object.hasOwn(value, key))
  && Object.keys(value).every(key => [...required, ...optional].includes(key));
const text = value => typeof value === 'string' && Boolean(value.trim()) && value.length <= 160;
const digest = value => typeof value === 'string' && /^(?:sha256:)?[a-f0-9]{64}$/.test(value);
const sameDigest = (left, right) => digest(left) && digest(right) && left.replace(/^sha256:/, '') === right.replace(/^sha256:/, '');
const clone = value => JSON.parse(canonicalJson(value));
const same = (left, right) => {
  try { return canonicalJson(left) === canonicalJson(right); } catch { return false; }
};
const fail = (code, message, status = 409) => { throw Object.assign(new Error(message), { code, status, retryable: false }); };
const bindingValid = binding => keys(binding, BINDING_KEYS) && text(binding.runId) && text(binding.missionId)
  && (binding.projectId === null || text(binding.projectId)) && (binding.roundId === null || text(binding.roundId))
  && digest(binding.semanticDigest) && digest(binding.contextDigest)
  && typeof binding.deadlineAt === 'string' && Number.isFinite(Date.parse(binding.deadlineAt));
const bindingMatches = (left, right) => bindingValid(left) && BINDING_KEYS.every(key => left[key] === right?.[key]);
const referenceBindingValid = binding => keys(binding, REFERENCE_BINDING_KEYS) && text(binding.missionId)
  && (binding.projectId === null || text(binding.projectId)) && digest(binding.semanticDigest)
  && /^sha256:[a-f0-9]{64}$/.test(binding.sourceResultDigest || '');
const referenceRequester = binding => ({ mode: RELEASED_REFERENCE_MODE, ...clone(binding) });
const REFERENCE_TIMING = { event: { kind: 'maca-torch-event', unit: 'us' },
  hostCall: { kind: 'perf_counter_ns', unit: 'ns', scope: 'host run(inputs), not runtime enqueue/API' },
  subtractionOrOverheadCorrection: false };
const REFERENCE_ORDER = ['baseline', 'candidate', 'candidate', 'baseline'];
const referenceAuditSummary = audit => {
  if (!plain(audit) || audit.mode !== RELEASED_REFERENCE_MODE) return { mode: RELEASED_REFERENCE_MODE,
    status: 'unknown', advisoryOnly: true, publishable: false, usableForOptimization: false,
    unknownReason: 'Released-reference measurement audit is unavailable.' };
  const out = { schemaVersion: String(audit.schemaVersion || '').slice(0, 160), mode: RELEASED_REFERENCE_MODE,
    status: String(audit.status || 'unknown').slice(0, 80), attempted: audit.attempted === true,
    profile: String(audit.profile || '').slice(0, 160), advisoryOnly: true, publishable: false, usableForOptimization: false };
  if (typeof audit.unknownReason === 'string') out.unknownReason = audit.unknownReason.slice(0, 600);
  if (plain(audit.error)) out.error = { code: String(audit.error.code || '').slice(0, 160), message: String(audit.error.message || '').slice(0, 600) };
  const nonnegative = value => typeof value === 'number' && Number.isFinite(value) && value >= 0;
  const count = value => Number.isSafeInteger(value) && value >= 0;
  const rowValid = row => keys(row, ['samples', 'p50EventUs', 'p95EventUs', 'p50HostCallNs', 'p95HostCallNs'])
    && count(row.samples) && row.samples > 0
    && ['p50EventUs', 'p95EventUs'].every(key => nonnegative(row[key]) && row[key] > 0)
    && ['p50HostCallNs', 'p95HostCallNs'].every(key => nonnegative(row[key]));
  if (audit.summary != null) {
    const measurements = audit.summary, activity = measurements?.activity;
    if (keys(measurements, ['baseline', 'candidate', 'activity'])
      && rowValid(measurements.baseline) && rowValid(measurements.candidate)
      && keys(activity, ['status', 'runtimeApiCount', 'deviceActivityCount', 'correlationCount'])
      && ['observed', 'unknown'].includes(activity.status)
      && ['runtimeApiCount', 'deviceActivityCount', 'correlationCount'].every(key => count(activity[key]))
      && same(audit.timing, REFERENCE_TIMING) && same(audit.order, REFERENCE_ORDER)) {
      out.summary = clone(measurements); out.timing = clone(REFERENCE_TIMING); out.order = [...REFERENCE_ORDER];
    } else {
      out.status = 'unknown'; out.unknownReason = 'Released-reference timing summary is incomplete or invalid.';
    }
  }
  return out;
};
const summary = (task, idempotent = false) => {
  const payload = task.payload;
  let result = task.result;
  const invalidResult = result != null && (!plain(result) || result.analysisOnly !== true || result.publishable !== false
    || !Array.isArray(result.benchmark) || result.benchmark.length !== 0 || !plain(result.analysisSource)
    || !same(result.analysisSource, payload.analysisSource));
  const missingTerminalResult = ['completed', 'failed', 'cancelled', 'quarantined'].includes(task.status) && result == null;
  let resultUnavailableReason = null;
  if (invalidResult || missingTerminalResult) {
    if (!['failed', 'cancelled', 'quarantined'].includes(task.status))
      fail('ANALYSIS_RESULT_INVALID', 'Analysis result does not carry its frozen diagnostic-only source binding.');
    // A supervisor/preflight failure may precede an analysis envelope. Preserve
    // its real typed queue failure/release; never infer or relabel diagnostics.
    result = null;
    resultUnavailableReason = 'ANALYSIS_RESULT_ENVELOPE_UNAVAILABLE';
  }
  const releasedReference = payload.mode === RELEASED_REFERENCE_MODE;
  const diagnostics = result && !releasedReference ? buildRoundDiagnosticFacts({
    activeMissionId: payload.missionId, missions: [{ id: payload.missionId, semanticSnapshot: { digest: payload.semanticBinding.semanticDigest } }],
    appliedCandidateId: payload.candidate.id, candidateEvaluations: [{ ...payload.candidate, patchDigest: payload.candidate.digest }],
    benchmark: { runId: payload.requestId, requestId: payload.requestId, candidateId: payload.candidate.id,
      candidateDigest: payload.candidate.digest, candidateSourceRunId: payload.candidate.sourceRunId,
      testTaskId: task.taskId, remoteTaskId: task.remoteTaskId, semanticBinding: payload.semanticBinding, result },
  }) : null;
  return { taskId: task.taskId, sourceTaskId: payload.analysisSource.queueTaskId, missionId: payload.missionId,
    purpose: 'analysis', status: task.status, ...(idempotent ? { idempotent: true } : {}),
    requester: clone(payload.analysisRequester), ...(resultUnavailableReason ? { resultUnavailableReason } : {}), error: task.error ? {
      code: String(task.error.code || 'ANALYSIS_FAILED').slice(0, 160), message: String(task.error.message || '').slice(0, 600),
    } : null, resourceRelease: clone(task.resourceRelease || null),
    result: result ? { analysisOnly: true, analysisSource: clone(payload.analysisSource), publishable: false, benchmark: [],
      ...(releasedReference ? { measurementAudit: referenceAuditSummary(result.measurementAudit) }
        : { tracer: diagnostics.tracer, profiler: diagnostics.profiler, truncated: diagnostics.truncated }) } : null };
};

export const createOperatorTestService = ({ queue, readState, missionView, backend, validateAnalysisSource, prepareReferenceAnalysis, now = Date.now } = {}) => {
  if (!queue || typeof queue.list !== 'function' || typeof queue.get !== 'function' || typeof queue.cancel !== 'function') {
    throw new TypeError('Operator test service requires a queue with list, get, and cancel operations.');
  }
  const clock = () => {
    const value = now(); const ms = value instanceof Date ? value.getTime() : value;
    if (!Number.isFinite(ms)) fail('ANALYSIS_CLOCK_INVALID', 'Analysis requires a finite host clock.');
    return ms;
  };
  const viewFor = async binding => {
    if (typeof readState !== 'function') fail('ANALYSIS_UNAVAILABLE', 'Analysis state reader is unavailable.', 503);
    const state = await readState();
    const mission = state.missions?.find(item => item.id === binding.missionId);
    if (!mission || (mission.projectId || null) !== binding.projectId) fail('ANALYSIS_BINDING_MISMATCH', 'Analysis Mission or Project does not match the frozen requester.');
    const view = typeof missionView === 'function' ? missionView(state, mission.id)
      : state.activeMissionId === mission.id ? state : null;
    if (!view) fail('ANALYSIS_UNAVAILABLE', 'An owner-scoped Mission view is required.', 503);
    return { mission, view };
  };
  const assertCurrentBinding = (binding, mission, view) => {
    if (view.agent?.runId !== binding.runId || view.agent?.missionId !== mission.id
      || !bindingMatches(binding, view.agent.operatorTools)
      || mission.semanticSnapshot?.digest !== binding.semanticDigest)
      fail('ANALYSIS_BINDING_MISMATCH', 'Analysis requester differs from the current frozen Agent context.');
  };
  const assertSubmissionAllowed = (mission, view) => {
    const stopIntent = view.workflowRecovery?.resourceRelease;
    if (view.missionPaused === true || ['stopped', 'completed', 'cancelled', 'failed'].includes(view.iterationStats?.loopStatus)
      || ['stopped', 'completed', 'cancelled', 'failed', 'published', 'archived'].includes(mission.status)
      || (stopIntent?.reason === 'mission_stop' && stopIntent.confirmed !== true))
      fail('ANALYSIS_MISSION_INACTIVE', 'Paused, stopped or completed Missions cannot enqueue new analysis.');
    if (!['running', 'executing'].includes(view.agent?.status))
      fail('ANALYSIS_AGENT_INACTIVE', 'Only the current running Agent may enqueue new analysis.');
    // A normal running Agent owns an active resource; that is not a release
    // barrier. Reuse the existing cancellation truth to reject only pending,
    // unconfirmed or quarantined release, including an earlier stop intent.
    if (resourceReleaseBarrier(view))
      fail('ANALYSIS_RESOURCE_RELEASE_PENDING', 'Mission execution resource release is pending or quarantined.');
  };
  const deadlineFor = (binding, view, nowMs) => {
    const round = inspectRoundBudget(view, { nowMs });
    if (round.status === 'invalid') fail(round.code, round.reason);
    if (binding.roundId !== null && (!round.tracked || round.roundId !== binding.roundId))
      fail('ANALYSIS_BINDING_MISMATCH', 'Analysis round differs from the original round clock.');
    const deadlines = [Date.parse(binding.deadlineAt), nowMs + remainingMissionBudgetMs(view, { nowMs }), nowMs + 180000];
    if (round.tracked) deadlines.push(Date.parse(round.deadlineAt));
    const deadline = Math.min(...deadlines);
    if (!Number.isFinite(deadline) || deadline <= nowMs) fail('ANALYSIS_DEADLINE_EXPIRED', 'The original Agent, Mission or round analysis deadline expired.');
    return deadline;
  };
  const sourceFor = async (sourceTaskId, mission, { releasedReference = false, expectedResultDigest } = {}) => {
    const source = await queue.get(sourceTaskId), payload = source?.payload, result = source?.result;
    if (source?.taskId !== sourceTaskId || payload?.missionId !== mission.id || payload.purpose !== (releasedReference ? 'baseline' : 'candidate')
      || payload.analysisOnly === true || source.status !== 'completed' || source.resourceRelease?.confirmed !== true
      || result?.status !== 'completed' || result.publishable !== false || result.simulated === true
      || result.environment?.simulated === true || result.environment?.source !== 'metax-c500'
      || result.environment?.executionMode !== 'gpu' || result.environment?.liveHardware !== true)
      fail('ANALYSIS_SOURCE_INVALID', 'Analysis requires a released completed real-hardware candidate from the same Mission.');
    if (releasedReference && (payload.baselineKind !== 'pytorch_reference'
      || contentDigest(canonicalJson(result)) !== expectedResultDigest))
      fail('ANALYSIS_SOURCE_INVALID', 'Released reference kind or original terminal result digest differs.');
    const total = payload.matrix?.correctnessCases;
    const required = mission.testMatrix?.correctnessCases ?? mission.testMatrix?.testSpec?.correctness?.requestedCases;
    const frozenRequested = mission.testMatrix?.testSpec?.correctness?.requestedCases;
    if (!Number.isSafeInteger(required) || required < 1 || !Number.isSafeInteger(total) || total !== required
      || (frozenRequested != null && frozenRequested !== required) || result.correctness?.passed !== true
      || Number(result.correctness.total) !== total || !coverageIsComplete(result.correctness))
      fail('ANALYSIS_SOURCE_INVALID', 'Source candidate lacks the complete fixed correctness coverage.');
    if (!payload.candidate?.id || !digest(payload.candidate.digest) || (!releasedReference && !payload.candidate.sourceRunId)
      || !payload.requestId || !source.remoteTaskId || !Array.isArray(result.benchmark) || !result.benchmark.length)
      fail('ANALYSIS_SOURCE_INVALID', 'Source candidate has no complete execution identity or formal measurement.');
    const measured = result.measurementBinding, expected = { runId: payload.requestId, taskId: source.remoteTaskId,
      candidateDigest: payload.candidate.digest, sourceRunId: payload.candidate.sourceRunId ?? null,
      semanticDigest: mission.semanticSnapshot?.digest };
    if (!measured || !Object.entries(expected).every(([key, value]) => (Boolean(value) || releasedReference && key === 'sourceRunId' && value === null) && measured.binding?.[key] === value)
      || !digest(measured.candidateSourceDigest) || !digest(measured.oracleDigest))
      fail('ANALYSIS_SOURCE_INVALID', 'Source measurement is not bound to its exact candidate, request and backend task.');
    if (releasedReference && (!sameDigest(measured.candidateSourceDigest, measured.oracleDigest)
      || payload.candidate.sourceRunId != null || !same(measured.benchmarkEntrypoints, { candidate: 'run', reference: 'run', sharedInputs: true })))
      fail('ANALYSIS_SOURCE_INVALID', 'Released reference must be the original same-source run/run measurement.');
    const testSpec = mission.testMatrix?.testSpec;
    if (!testSpec || !same(testSpec, payload.matrix.testSpec)) fail('ANALYSIS_SOURCE_CHANGED', 'Current Mission test specification differs from the frozen source task.');
    try {
      assertSemanticTaskBinding(payload.semanticBinding, mission.semanticSnapshot, {
        testSpecDigest: semanticTestSpecDigest(testSpec), oracleDigest: mission.semanticSnapshot.correctnessContract?.oracleDigest,
        baselineDigest: mission.semanticSnapshot.benchmarkContract?.baselineDigest,
      });
    } catch { fail('ANALYSIS_SOURCE_CHANGED', 'Source task differs from the frozen Mission semantic contract.'); }
    if (result.semanticBinding != null && !same(payload.semanticBinding, result.semanticBinding)) fail('ANALYSIS_SOURCE_INVALID', 'Measured semantic binding differs from the source task.');
    for (const key of ['packageDigest', 'admissionId', 'preparedArtifactDigest', 'acceptanceDigest', 'environmentDigest']) {
      if (!payload[key] || result.executionPackage?.[key] !== payload[key]) fail('ANALYSIS_SOURCE_INVALID', 'Source package/admission evidence differs from the frozen execution payload.');
    }
    if (typeof validateAnalysisSource !== 'function') fail('ANALYSIS_UNAVAILABLE', 'Frozen package source validation is unavailable.', 503);
    const validated = await validateAnalysisSource({ sourceTask: clone(source), mission: clone(mission) });
    if (validated?.verified !== true || typeof validated.runPy !== 'string' || typeof validated.oracleRunPy !== 'string'
      || !sameDigest(contentDigest(validated.runPy), measured.candidateSourceDigest)
      || !sameDigest(contentDigest(validated.oracleRunPy), measured.oracleDigest)
      || (payload.runPy != null && payload.runPy !== validated.runPy)
      || (payload.oracleRunPy != null && payload.oracleRunPy !== validated.oracleRunPy))
      fail('ANALYSIS_SOURCE_CHANGED', 'Admitted package bytes differ from the measured candidate or reference.');
    if (releasedReference && (validated.runPy !== validated.oracleRunPy
      || !keys(validated.entrypoints, ['candidate', 'acceptance'])
      || !text(validated.entrypoints.candidate) || !text(validated.entrypoints.acceptance)
      || validated.entrypoints.candidate === validated.entrypoints.acceptance))
      fail('ANALYSIS_SOURCE_CHANGED', 'Released reference requires unchanged equal bytes at independently bound package entrypoints.');
    return { source, runPy: validated.runPy, oracleRunPy: validated.oracleRunPy };
  };
  const assertReleasedReferenceOwner = (binding, mission, view) => {
    if (mission.semanticSnapshot?.digest !== binding.semanticDigest)
      fail('ANALYSIS_BINDING_MISMATCH', 'Released reference semantic owner differs from the frozen source.');
    const terminal = ['stopped', 'completed', 'cancelled', 'failed'];
    if (view.missionPaused !== true || (!terminal.includes(view.iterationStats?.loopStatus) && !terminal.includes(mission.status))
      || !['idle', 'completed', 'failed', 'cancelled'].includes(view.agent?.status)
      || (view.agent?.runId && view.agent.resourceRelease?.confirmed !== true)
      || view.workflowRecovery?.resourceRelease?.confirmed !== true || resourceReleaseBarrier(view)
      || pendingMissionResources(view).length)
      fail('ANALYSIS_REFERENCE_OWNER_NOT_RELEASED', 'Released-reference diagnostics require a terminal paused Mission with no active or unreleased execution.');
  };
  const requestReleasedReference = async input => {
    if (!keys(input, ['mode', 'binding', 'sourceTaskId', 'reason']) || input.mode !== RELEASED_REFERENCE_MODE
      || !referenceBindingValid(input.binding) || !text(input.sourceTaskId)
      || typeof input.reason !== 'string' || !input.reason.trim() || input.reason.length > 600)
      fail('ANALYSIS_REQUEST_INVALID', 'Released-reference analysis requires an exact source/result binding and bounded reason.', 400);
    if (backend?.kind !== 'local-metax-c500' || backend.enabled !== true || backend.mock || backend.simulation || backend.hardwareDisabled)
      fail('ANALYSIS_BACKEND_UNSUPPORTED', 'Released-reference diagnostics require the existing real MetaX backend.');
    if (typeof queue.submit !== 'function' || typeof queue.findByRequestId !== 'function')
      fail('ANALYSIS_UNAVAILABLE', 'The shared queue submission ports are unavailable.', 503);
    const binding = clone(input.binding), reason = input.reason.trim(), requester = referenceRequester(binding);
    const requestId = 'analysis_' + contentDigest(canonicalJson({ mode: RELEASED_REFERENCE_MODE, sourceTaskId: input.sourceTaskId })).slice(7);
    const existingSummary = existing => {
      if (existing?.payload?.purpose !== 'analysis' || existing.payload.mode !== RELEASED_REFERENCE_MODE
        || !same(existing.payload.analysisRequester, requester) || existing.payload.analysisSource?.queueTaskId !== input.sourceTaskId
        || !same(existing.payload.analysisRequest, { mode: RELEASED_REFERENCE_MODE, reason }))
        fail('ANALYSIS_REQUEST_CONFLICT', 'This source already owns a different released-reference diagnostic request.');
      return summary(existing, true);
    };
    const existing = await queue.findByRequestId(requestId, binding.missionId);
    if (existing) return existingSummary(existing);
    const { mission, view } = await viewFor(binding); assertReleasedReferenceOwner(binding, mission, view);
    const { source, runPy, oracleRunPy } = await sourceFor(input.sourceTaskId, mission,
      { releasedReference: true, expectedResultDigest: binding.sourceResultDigest });
    const assertSourceStillReleased = async () => {
      const current = await viewFor(binding); assertReleasedReferenceOwner(binding, current.mission, current.view);
      if (!same(current.mission.testMatrix?.testSpec, source.payload.matrix?.testSpec))
        fail('ANALYSIS_SOURCE_CHANGED', 'Released-reference specification changed during source inspection.');
      const latest = await queue.get(input.sourceTaskId);
      if (latest?.status !== 'completed' || latest.resourceRelease?.confirmed !== true
        || !same(latest.payload, source.payload) || !same(latest.result, source.result))
        fail('ANALYSIS_SOURCE_CHANGED', 'Terminal reference changed during immutable source inspection.');
    };
    await assertSourceStillReleased();
    const profile = source.payload.matrix.testSpec.benchmark?.primaryProfile;
    if (!text(profile) || !source.payload.matrix.testSpec.benchmark.requiredProfiles?.includes(profile))
      fail('ANALYSIS_SOURCE_INVALID', 'The frozen reference must declare its original primary profile.');
    const deadline = new Date(clock() + 180000).toISOString();
    const payload = { ...clone(source.payload), mode: RELEASED_REFERENCE_MODE, purpose: 'analysis', analysisOnly: true, checks: ['diagnostics'], requestId,
      runPy, oracleRunPy, analysisRequester: requester, analysisRequest: { mode: RELEASED_REFERENCE_MODE, reason },
      analysisSource: { queueTaskId: source.taskId, backendTaskId: source.remoteTaskId,
        candidateSourceDigest: source.result.measurementBinding.candidateSourceDigest, sourcePurpose: 'baseline', sourceResultDigest: binding.sourceResultDigest },
      deadline, limits: { ...source.payload.limits, timeoutSeconds: 180 },
      tracer: { enabled: false, format: 'operator-trace/v1' }, profiler: { enabled: false, format: 'operator-profile/v1' },
      diagnosticsPlan: { schemaVersion: 'operator-studio.diagnostic-plan/v1', policy: 'on-demand', profile, tools: [], reason,
        budgetMs: 180000, baselineComparison: false,
        reproducibility: { enabled: true, mode: RELEASED_REFERENCE_MODE, order: 'ABBA', budgetMs: 45000 } } };
    if (typeof prepareReferenceAnalysis !== 'function')
      fail('ANALYSIS_UNAVAILABLE', 'Released-reference diagnostics require a bound diagnostic-only package admission.', 503);
    const admission = await prepareReferenceAnalysis({ request: clone(payload), sourceTask: clone(source) });
    if (!keys(admission, ['admissionId', 'preparedArtifactDigest', 'deadline', 'timeoutSeconds'])
      || !digest(admission.admissionId) || !digest(admission.preparedArtifactDigest)
      || !Number.isFinite(Date.parse(admission.deadline)) || Date.parse(admission.deadline) > Date.parse(deadline)
      || !Number.isFinite(admission.timeoutSeconds) || admission.timeoutSeconds <= 0 || admission.timeoutSeconds > 180)
      fail('ANALYSIS_ADMISSION_INVALID', 'Diagnostic admission must preserve its original bounded request identity and clock.');
    await assertSourceStillReleased();
    if (Date.parse(admission.deadline) <= clock()) fail('ANALYSIS_DEADLINE_EXPIRED', 'The diagnostic-only admission deadline has expired.');
    Object.assign(payload, { admissionId: admission.admissionId, preparedArtifactDigest: admission.preparedArtifactDigest, deadline: admission.deadline });
    payload.limits.timeoutSeconds = admission.timeoutSeconds;
    try { return summary(await queue.submit(payload)); }
    catch (error) {
      if (error.code !== 'OPERATOR_TEST_REQUEST_CONFLICT') throw error;
      return existingSummary(await queue.findByRequestId(requestId, binding.missionId));
    }
  };
  const requestAnalysis = async input => {
    if (input?.mode === RELEASED_REFERENCE_MODE) return requestReleasedReference(input);
    if (!keys(input, ['binding', 'sourceTaskId', 'tools', 'reason'], ['metrics']) || !bindingValid(input.binding) || !text(input.sourceTaskId))
      fail('ANALYSIS_REQUEST_INVALID', 'Analysis requires an exact requester binding, sourceTaskId and bounded request.', 400);
    let request = normalizeAnalysisRequest({ tools: input.tools, reason: input.reason, ...(Object.hasOwn(input, 'metrics') ? { metrics: input.metrics } : {}) });
    if (!request) fail('ANALYSIS_REQUEST_INVALID', 'Analysis tools, reason or metrics are invalid.', 400);
    request = { ...request, tools: request.tools.includes('profiler') ? ['tracer', 'profiler'] : ['tracer'],
      ...(request.metrics ? { metrics: [...request.metrics].sort() } : {}) };
    if (backend?.kind !== 'local-metax-c500' || backend.enabled !== true || backend.mock || backend.simulation || backend.hardwareDisabled)
      fail('ANALYSIS_BACKEND_UNSUPPORTED', 'The configured execution backend does not support standalone real analysis.');
    if (typeof queue.submit !== 'function' || typeof queue.findByRequestId !== 'function') fail('ANALYSIS_UNAVAILABLE', 'The shared queue submission ports are unavailable.', 503);
    const binding = clone(input.binding), { mission, view } = await viewFor(binding);
    assertCurrentBinding(binding, mission, view);
    const requestId = 'analysis_' + contentDigest(canonicalJson({ binding, sourceTaskId: input.sourceTaskId, request })).slice(7);
    const existing = await queue.findByRequestId(requestId, mission.id);
    if (existing) {
      if (existing.payload?.purpose !== 'analysis' || !bindingMatches(binding, existing.payload.analysisRequester)
        || existing.payload.analysisSource?.queueTaskId !== input.sourceTaskId || !same(existing.payload.analysisRequest, request))
        fail('ANALYSIS_REQUEST_CONFLICT', 'Analysis request identity is already bound to different content.');
      return summary(existing, true);
    }
    assertSubmissionAllowed(mission, view);
    deadlineFor(binding, view, clock());
    const { source, runPy, oracleRunPy } = await sourceFor(input.sourceTaskId, mission);
    // Defend Agent/context and budget changes while package bytes were checked.
    const current = await viewFor(binding); assertCurrentBinding(binding, current.mission, current.view);
    assertSubmissionAllowed(current.mission, current.view);
    const nowMs = clock(), deadline = deadlineFor(binding, current.view, nowMs);
    const payload = { ...clone(source.payload), purpose: 'analysis', analysisOnly: true, checks: ['diagnostics'], requestId,
      runPy, oracleRunPy, analysisRequester: binding, analysisRequest: request,
      analysisSource: { queueTaskId: source.taskId, backendTaskId: source.remoteTaskId,
        candidateSourceDigest: source.result.measurementBinding.candidateSourceDigest },
      deadline: new Date(deadline).toISOString(), limits: { ...source.payload.limits, timeoutSeconds: Math.min(180, (deadline - nowMs) / 1000) },
      tracer: { enabled: request.tools.includes('tracer'), format: 'operator-trace/v1' },
      profiler: { enabled: request.tools.includes('profiler'), format: 'operator-profile/v1' },
      diagnosticsPlan: { schemaVersion: 'operator-studio.diagnostic-plan/v1', policy: 'on-demand', reason: request.reason,
        profile: source.payload.matrix?.testSpec?.benchmark?.primaryProfile || 'primary', tools: request.tools,
        ...(request.metrics ? { metrics: request.metrics } : {}), budgetMs: 180000, baselineComparison: true,
        reproducibility: { enabled: false } },
    };
    try { return summary(await queue.submit(payload)); }
    catch (error) {
      if (error.code !== 'OPERATOR_TEST_REQUEST_CONFLICT') throw error;
      const concurrent = await queue.findByRequestId(requestId, mission.id);
      if (!concurrent || concurrent.payload?.purpose !== 'analysis' || !bindingMatches(binding, concurrent.payload.analysisRequester)
        || concurrent.payload.analysisSource?.queueTaskId !== input.sourceTaskId || !same(concurrent.payload.analysisRequest, request)) throw error;
      return summary(concurrent, true);
    }
  };
  const getAnalysis = async input => {
    if (input?.mode === RELEASED_REFERENCE_MODE) {
      if (!keys(input, ['mode', 'binding', 'taskId']) || !referenceBindingValid(input.binding) || !text(input.taskId))
        fail('ANALYSIS_REQUEST_INVALID', 'Released-reference status requires the exact original binding.', 400);
      const task = await queue.get(input.taskId);
      if (task?.payload?.purpose !== 'analysis' || task.payload.mode !== RELEASED_REFERENCE_MODE
        || task.payload.analysisOnly !== true || !same(task.payload.analysisRequester, referenceRequester(input.binding)))
        fail('ANALYSIS_BINDING_MISMATCH', 'Released-reference status belongs to another frozen requester.');
      return summary(task);
    }
    if (!keys(input, ['binding', 'taskId']) || !bindingValid(input.binding) || !text(input.taskId))
      fail('ANALYSIS_REQUEST_INVALID', 'Analysis status requires an exact requester binding and taskId.', 400);
    const task = await queue.get(input.taskId), payload = task.payload;
    if (payload?.purpose !== 'analysis' || payload.analysisOnly !== true || payload.missionId !== input.binding.missionId
      || payload.analysisRequester?.projectId !== input.binding.projectId
      || payload.semanticBinding?.semanticDigest !== input.binding.semanticDigest)
      fail('ANALYSIS_BINDING_MISMATCH', 'Analysis status belongs to a different Mission or task purpose.');
    if (!bindingMatches(input.binding, payload.analysisRequester)) {
      const { mission, view } = await viewFor(input.binding); assertCurrentBinding(input.binding, mission, view);
      if (mission.id !== payload.analysisRequester?.missionId) fail('ANALYSIS_BINDING_MISMATCH', 'Analysis status belongs to another Mission.');
    }
    return summary(task);
  };
  return Object.freeze({
    list: async () => ({ tasks: await queue.list(), queueFile: queue.path }),
    get: (taskId) => queue.get(taskId),
    cancel: (taskId) => queue.cancel(taskId),
    requestAnalysis, getAnalysis,
  });
};

