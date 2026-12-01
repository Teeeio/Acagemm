import { assertSemanticSnapshot, canonicalSemanticJson, freezeSemanticSnapshot, semanticSourceDigest, semanticTestSpecDigest } from './semantic-snapshot.mjs';
import { validateBaselineRunPy } from './baseline-materializer.mjs';
import { isFixedOperatorMission } from './fixed-operator-profiles.mjs';
import { assertPerformanceBaseline, isPerformanceBaselinePolicy, PERFORMANCE_BASELINE_POLICY } from './performance-baseline.mjs';

export const REFERENCE_PREPARATION_MODE = 'agent-semantic-v1';
export const REFERENCE_PREPARATION_SCHEMA = 'operator-studio.reference-preparation/v1';
export const REFERENCE_CONFIRMATION_SCHEMA = 'operator-studio.reference-preparation-confirmed/v1';
export const REFERENCE_PREPARATION_BUDGET_MS = 8 * 60 * 1000;
export const REFERENCE_REVALIDATION_ERROR_CODES = Object.freeze([
  'BASELINE_MATERIALIZER_VALIDATION_FAILED', 'BASELINE_MATERIALIZER_RESULT_INVALID', 'REFERENCE_PREPARATION_RESULT_INVALID',
  'BASELINE_PERFORMANCE_SOURCE_INVALID',
]);
const digestPattern = /^sha256:[a-f0-9]{64}$/u;
const plain = value => Boolean(value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value)));
const exact = (value, keys) => plain(value) && Reflect.ownKeys(value).length === keys.length && keys.every(key => Object.hasOwn(value, key));
const same = (left, right) => canonicalSemanticJson(left) === canonicalSemanticJson(right);
const fail = (code, message, status = 409) => Object.assign(new Error(message), { code, status, retryable: false });
const need = (condition, code, message, status) => { if (!condition) throw fail(code, message, status); };
const own = (value, key) => value && Object.hasOwn(value, key);
const id = value => typeof value === 'string' && /^[A-Za-z0-9_-]{1,128}$/u.test(value);
const version = value => Number.isSafeInteger(value) && value > 0;
const hash = value => semanticSourceDigest(canonicalSemanticJson(value));
const unbound = snapshot => snapshot.correctnessContract?.oracleDigest == null && snapshot.benchmarkContract?.baselineDigest == null;
const noMandatedSource = mission => !mission.upstream?.baselineSource && !mission.upstream?.reference
  && !(mission.sourceFiles || []).some(file => file?.role === 'oracle');

export const assertReferencePreparationRequest = body => {
  const keys = ['requestId', 'expectedSemanticDigest', 'expectedSnapshotVersion', 'expectedTestSpecDigest'];
  need(plain(body) && keys.every(key => own(body, key))
    && Reflect.ownKeys(body).every(key => keys.includes(key) || key === 'continueOnReady')
    && (!own(body, 'continueOnReady') || typeof body.continueOnReady === 'boolean')
    && id(body.requestId) && digestPattern.test(body.expectedSemanticDigest)
    && version(body.expectedSnapshotVersion) && digestPattern.test(body.expectedTestSpecDigest),
  'REFERENCE_PREPARATION_INPUT_INVALID', 'Reference preparation requires a request identity and the original frozen contract identity.', 400);
  return body;
};

export const assertReferenceConfirmationRequest = body => {
  need(exact(body, ['expectedRunId', 'expectedRunPyDigest', 'expectedSemanticDigest', 'expectedSnapshotVersion'])
    && id(body.expectedRunId) && digestPattern.test(body.expectedRunPyDigest)
    && digestPattern.test(body.expectedSemanticDigest) && version(body.expectedSnapshotVersion),
  'REFERENCE_CONFIRMATION_INPUT_INVALID', 'Reference confirmation requires the original run, artifact and semantic identities.', 400);
  return body;
};

export const assertReferenceRevalidationRequest = body => {
  need(exact(body, ['expectedRunId', 'expectedSemanticDigest', 'expectedSnapshotVersion', 'expectedTestSpecDigest'])
    && id(body.expectedRunId) && digestPattern.test(body.expectedSemanticDigest)
    && version(body.expectedSnapshotVersion) && digestPattern.test(body.expectedTestSpecDigest),
  'REFERENCE_REVALIDATION_INPUT_INVALID', 'Reference revalidation requires the original run and frozen contract identity.', 400);
  return body;
};

export const assertReferenceRevalidationAdmission = (state, mission, body) => {
  assertReferenceRevalidationRequest(body);
  const materializer = state.baseline?.materializer, preparation = materializer?.preparation;
  need(preparation && materializer.runId === body.expectedRunId && !preparation.confirmation,
    'REFERENCE_REVALIDATION_STALE', 'Only the original unconfirmed reference run can be revalidated.');
  const admitted = assertReferencePreparationAdmission(state, mission, { requestId: preparation.binding?.requestId,
    expectedSemanticDigest: body.expectedSemanticDigest, expectedSnapshotVersion: body.expectedSnapshotVersion,
    expectedTestSpecDigest: body.expectedTestSpecDigest }, { repeat: true });
  need(materializer.missionId === mission.id && materializer.materializationDir === preparation.binding.workspace
    && sourceMatches(materializer.source, mission, preparation),
  'REFERENCE_REVALIDATION_STALE', 'The retained run, workspace and source must match their original preparation binding.');
  need(materializer.resourceRelease?.confirmed === true
    && (materializer.status === 'failed' && REFERENCE_REVALIDATION_ERROR_CODES.includes(materializer.error?.code)
      || materializer.status === 'completed' && preparation.revalidations?.length > 0),
  'REFERENCE_REVALIDATION_UNAVAILABLE', 'Revalidation requires a released reference validation outcome; it never retries Provider execution.');
  return admitted;
};

const assertOwner = (state, mission) => {
  need(mission && state.activeMissionId === mission.id, 'REFERENCE_PREPARATION_MISSION_NOT_ACTIVE', 'Select the Mission whose reference is being prepared.');
  need(mission.sourcePolicy?.referencePreparation === REFERENCE_PREPARATION_MODE
    && !isFixedOperatorMission(mission) && mission.sourcePolicy?.mode !== 'agent-research-only'
    && mission.sourcePolicy?.mode !== 'strict-zero-source' && mission.sourcePolicy?.strictZeroSource !== true
    && ['iterate', 'generate-only'].includes(mission.executionMode) && noMandatedSource(mission),
  'REFERENCE_PREPARATION_UNAVAILABLE', 'Only an explicitly selected ordinary semantic-reference draft can use reference preparation.');
  need(state.missionPaused === true && mission.missionPaused === true
    && state.missionBudgetStartedAt === null && mission.missionBudgetStartedAt === null
    && state.iterationStats?.roundBudget === null && mission.iterationStats?.roundBudget === null
    && !state.agent?.runId && !mission.agent?.runId && !state.researchAgent?.runId && !mission.researchAgent?.runId
    && Number(state.iterationStats?.round) === 0 && Number(mission.iterationStats?.round) === 0,
  'REFERENCE_PREPARATION_DRAFT_INVALID', 'Reference preparation requires the original paused and unstarted Mission.');
};

const frozenContract = (state, mission) => {
  const snapshot = assertSemanticSnapshot(mission.semanticSnapshot, { requireFrozen: true });
  const active = assertSemanticSnapshot(state.semanticSnapshot, { requireFrozen: true });
  need(snapshot.missionId === mission.id && same(snapshot, mission.semanticSnapshot)
    && same(active, state.semanticSnapshot) && same(active, snapshot)
    && same(state.testMatrix?.testSpec, mission.testMatrix?.testSpec)
    && same(snapshot.testSpec, mission.testMatrix?.testSpec)
    && same(snapshot.correctnessContract?.testSpec, mission.testMatrix?.testSpec)
    && same(snapshot.benchmarkContract?.testSpec, mission.testMatrix?.testSpec?.benchmark),
  'REFERENCE_PREPARATION_CONTRACT_MISMATCH', 'Both persisted views must retain the same complete frozen semantic and test contracts.');
  return snapshot;
};

export const buildReferencePreparationSource = (mission, binding, snapshot = mission.semanticSnapshot, testSpec = mission.testMatrix?.testSpec) => ({
  authority: 'agent-semantic', kind: 'pytorch_reference', repository: 'mission-semantic-baseline',
  commit: `agent-semantic-v1:${binding.runId}`, path: `generated/semantic-reference/${binding.runId}/run.py`,
  operator: snapshot.semanticContract.operator, expandedSingleFile: false, semanticFallback: true, confidence: 'low',
  ...(binding.performanceBaselinePolicy ? { performanceBaselinePolicy: binding.performanceBaselinePolicy } : {}),
  ...(binding.performanceBaselineSelection ? { performanceBaselineSelection: structuredClone(binding.performanceBaselineSelection) } : {}),
  semanticSpec: { snapshot: structuredClone(snapshot), testSpec: structuredClone(testSpec), preparationBinding: structuredClone(binding) },
  reason: 'Explicit preparation from the frozen Mission semantics; no upstream authority, correctness or performance is claimed.',
});

const sourceMatches = (source, mission, preparation, { expanded = false } = {}) => {
  if (!plain(source) || !plain(preparation?.binding) || !preparation.snapshot || !preparation.testSpec) return false;
  const expected = buildReferencePreparationSource(mission, preparation.binding, preparation.snapshot, preparation.testSpec);
  return ['authority', 'kind', 'repository', 'commit', 'path', 'operator', 'semanticFallback', 'performanceBaselinePolicy'].every(key => source[key] === expected[key])
    && same(source.performanceBaselineSelection || null, expected.performanceBaselineSelection || null)
    && (!expanded || source.expandedSingleFile === true) && same(source.semanticSpec, expected.semanticSpec);
};

const validBinding = (preparation, mission) => {
  const binding = preparation?.binding;
  if (!mission?.id || !plain(binding) || binding.schemaVersion !== REFERENCE_PREPARATION_SCHEMA || binding.missionId !== mission.id
    || binding.projectId !== (mission.projectId || null) || !id(binding.requestId) || !id(binding.runId)
    || typeof binding.commandId !== 'string' || !binding.commandId || typeof binding.effectId !== 'string' || !binding.effectId
    || typeof binding.workspace !== 'string' || !binding.workspace || !digestPattern.test(binding.expectedSemanticDigest)
    || (own(binding, 'continueOnReady') && typeof binding.continueOnReady !== 'boolean')
    || (own(binding, 'performanceBaselinePolicy') && !isPerformanceBaselinePolicy(binding.performanceBaselinePolicy))
    || (binding.performanceBaselinePolicy === PERFORMANCE_BASELINE_POLICY
      && (binding.performanceBaselineSelection?.schemaVersion !== 'operator-studio.performance-baseline-selection/v2'
        || binding.performanceBaselineSelection.semanticDigest !== binding.expectedSemanticDigest))
    || !version(binding.expectedSnapshotVersion) || !digestPattern.test(binding.expectedTestSpecDigest)
    || !Number.isFinite(Date.parse(binding.startedAt)) || !Number.isFinite(Date.parse(binding.deadlineAt))
    || Date.parse(binding.deadlineAt) - Date.parse(binding.startedAt) !== REFERENCE_PREPARATION_BUDGET_MS) return false;
  try {
    const snapshot = assertSemanticSnapshot(preparation.snapshot, { requireFrozen: true });
    return snapshot.missionId === mission.id && same(snapshot, preparation.snapshot) && unbound(snapshot)
      && snapshot.digest === binding.expectedSemanticDigest && snapshot.version === binding.expectedSnapshotVersion
      && semanticTestSpecDigest(preparation.testSpec) === binding.expectedTestSpecDigest
      && same(preparation.testSpec, snapshot.testSpec) && same(preparation.testSpec, snapshot.correctnessContract.testSpec)
      && same(preparation.testSpec.benchmark, snapshot.benchmarkContract.testSpec);
  } catch { return false; }
};

export const assertReferencePreparationAdmission = (state, mission, body, { repeat = false } = {}) => {
  assertReferencePreparationRequest(body);
  assertOwner(state, mission);
  const snapshot = frozenContract(state, mission);
  need(unbound(snapshot) && snapshot.digest === body.expectedSemanticDigest && snapshot.version === body.expectedSnapshotVersion
    && semanticTestSpecDigest(snapshot.testSpec) === body.expectedTestSpecDigest,
  'REFERENCE_PREPARATION_STALE', 'The original unbound semantic snapshot or test specification has changed.');
  need(same(state.baseline, mission.baseline) && state.baseline?.required === true && state.baseline.kind === 'pytorch_reference'
    && state.baseline.status === 'missing' && state.baseline.evidence === null,
  'REFERENCE_PREPARATION_BASELINE_EXISTS', 'Reference preparation cannot replace existing baseline evidence or a different baseline.');
  const materializer = state.baseline.materializer;
  if (!materializer) {
    need(state.baseline.source === null && state.baseline.oracleRunPy === null,
      'REFERENCE_PREPARATION_BASELINE_EXISTS', 'An existing reference cannot be replaced by semantic preparation.');
    return { snapshot, testSpec: snapshot.testSpec, previousPreparation: null };
  }
  const preparation = materializer.preparation;
  need(validBinding(preparation, mission) && sourceMatches(state.baseline.source, mission, preparation)
    && materializer.runId === preparation.binding.runId && !preparation.confirmation
    && same(preparation.snapshot, snapshot),
  'REFERENCE_PREPARATION_BASELINE_EXISTS', 'Only this draft\'s original unconfirmed reference attempt can be inspected or retried.');
  if (repeat && body.requestId === preparation.binding.requestId) return { snapshot, testSpec: snapshot.testSpec, previousPreparation: preparation };
  need(!(preparation.history || []).some(attempt => attempt.preparation?.binding?.requestId === body.requestId),
    'REFERENCE_PREPARATION_REQUEST_CONFLICT', 'A retained prior request cannot be reused for a new reference attempt.');
  need(body.requestId !== preparation.binding.requestId
    && ['failed', 'cancelled', 'timed_out'].includes(materializer.status) && materializer.resourceRelease?.confirmed === true
    && !materializer.result?.runPy && state.baseline.oracleRunPy === null,
  'REFERENCE_PREPARATION_RETRY_UNAVAILABLE', 'A new request may retry only a failed, released and unconfirmed reference attempt.');
  return { snapshot, testSpec: snapshot.testSpec, previousPreparation: preparation };
};

const nextSnapshotFor = (previous, runPyDigest, at) => {
  const draft = structuredClone(previous);
  draft.status = 'draft'; draft.version += 1; draft.digest = null;
  draft.correctnessContract.oracleDigest = runPyDigest;
  draft.benchmarkContract.baselineDigest = runPyDigest;
  return freezeSemanticSnapshot(draft, { now: at });
};

export const validateReferencePreparationResult = ({ state, mission, materializer, runPy, report } = {}) => {
  const preparation = materializer?.preparation, binding = preparation?.binding;
  need(validBinding(preparation, mission) && materializer.runId === binding.runId
    && materializer.missionId === mission.id && materializer.materializationDir === binding.workspace,
  'REFERENCE_PREPARATION_RESULT_INVALID', 'The reference result must retain its original host preparation and isolated run identity.');
  const snapshot = frozenContract(state, mission);
  need(same(snapshot, preparation.snapshot) && snapshot.digest === binding.expectedSemanticDigest
    && snapshot.version === binding.expectedSnapshotVersion
    && semanticTestSpecDigest(state.testMatrix?.testSpec) === binding.expectedTestSpecDigest,
  'REFERENCE_PREPARATION_STALE', 'The original frozen semantics or test specification changed during reference preparation.');
  const validation = validateBaselineRunPy(runPy, { allowExternalImports: false, requireGeneratedTests: true,
    source: materializer.source, report });
  if (plain(report) && !Array.isArray(report.unsupported)) {
    const failure = fail('REFERENCE_PREPARATION_RESULT_INVALID', '参考报告 unsupported 必须是数组；只有空数组才能绑定参考。原报告已保留，未自动删改其限制说明。');
    failure.details = { field: 'unsupported', expected: 'empty array', actualType: report.unsupported === null ? 'null' : typeof report.unsupported };
    throw failure;
  }
  need(typeof runPy === 'string' && runPy.trim() && new TextEncoder().encode(runPy).byteLength <= 200_000
    && !runPy.includes('\0') && validation.ok && plain(report) && own(report, 'testSpec')
    && semanticTestSpecDigest(report.testSpec) === binding.expectedTestSpecDigest
    && same(report.testSpec, preparation.testSpec) && Array.isArray(report.unsupported) && report.unsupported.length === 0
    && Array.isArray(report.assumptions) && report.assumptions.every(item => typeof item === 'string'),
  'REFERENCE_PREPARATION_RESULT_INVALID', 'A bounded complete reference and explicit unchanged test report without unsupported semantics are required.');
  assertPerformanceBaseline({ source: materializer.source, runPy, report });
  return { ok: true, validation, runPyDigest: semanticSourceDigest(runPy), semanticDigest: snapshot.digest,
    testSpecDigest: binding.expectedTestSpecDigest, baselineMeasured: false, upstreamAuthority: false };
};

const resultMatches = (mission, baseline, preparation) => {
  const materializer = baseline?.materializer, result = materializer?.result, runPy = result?.runPy;
  if (materializer?.source?.performanceBaselinePolicy) {
    try { assertPerformanceBaseline({ source: materializer.source, runPy, report: result?.report }); }
    catch { return false; }
  }
  return validBinding(preparation, mission) && materializer.runId === preparation.binding.runId
    && materializer.missionId === mission.id && materializer.materializationDir === preparation.binding.workspace
    && materializer.status === 'completed' && materializer.resourceRelease?.confirmed === true
    && typeof runPy === 'string' && new TextEncoder().encode(runPy).byteLength <= 200_000 && !runPy.includes('\0')
    && validateBaselineRunPy(runPy, { allowExternalImports: false, requireGeneratedTests: true,
      source: materializer.source, report: result.report }).ok
    && same(result.report?.testSpec, preparation.testSpec) && Array.isArray(result.report?.unsupported) && result.report.unsupported.length === 0
    && Array.isArray(result.report?.assumptions) && result.report.assumptions.every(item => typeof item === 'string')
    && sourceMatches(baseline.source, mission, preparation, { expanded: true })
    && sourceMatches(result.source, mission, preparation, { expanded: true });
};

// This verifies host-retained preparation facts against the actual independent
// bytes and both original/confirmed snapshots. A source label alone is never a receipt.
export const hasConfirmedPreparedReference = (mission, source = mission?.baseline?.source) => {
  try {
    const baseline = mission?.baseline, preparation = baseline?.materializer?.preparation, confirmation = preparation?.confirmation;
    if (mission?.sourcePolicy?.referencePreparation !== REFERENCE_PREPARATION_MODE || mission.sourcePolicy.allowSemanticFallback !== true
      || !noMandatedSource(mission) || isFixedOperatorMission(mission) || mission.sourcePolicy.strictZeroSource === true
      || ['agent-research-only', 'strict-zero-source'].includes(mission.sourcePolicy.mode)
      || baseline?.sourcePolicy?.allowAgentSemantic !== true || baseline.sourcePolicy.requireAuthority !== false
      || !resultMatches(mission, baseline, preparation) || !plain(confirmation)
      || confirmation.schemaVersion !== REFERENCE_CONFIRMATION_SCHEMA || confirmation.confirmed !== true
      || !Number.isFinite(Date.parse(confirmation.confirmedAt))) return false;
    const { digest, ...receipt } = confirmation;
    const binding = preparation.binding, runPy = baseline.materializer.result.runPy, runPyDigest = semanticSourceDigest(runPy);
    if (digest !== hash(receipt) || receipt.missionId !== mission.id || receipt.runId !== binding.runId || receipt.requestId !== binding.requestId
      || receipt.previousSnapshotDigest !== binding.expectedSemanticDigest || receipt.previousSnapshotVersion !== binding.expectedSnapshotVersion
      || receipt.testSpecDigest !== binding.expectedTestSpecDigest || receipt.runPyDigest !== runPyDigest
      || baseline.oracleRunPy !== runPy || !sourceMatches(source, mission, preparation, { expanded: true })
      || semanticTestSpecDigest(mission.testMatrix?.testSpec) !== binding.expectedTestSpecDigest) return false;
    const expected = nextSnapshotFor(preparation.snapshot, runPyDigest, receipt.confirmedAt);
    const actual = assertSemanticSnapshot(mission.semanticSnapshot, { requireFrozen: true });
    return same(expected, actual) && receipt.semanticDigest === actual.digest && receipt.snapshotVersion === actual.version;
  } catch { return false; }
};

export const buildConfirmedPreparedReference = (state, mission, body, { now = new Date().toISOString() } = {}) => {
  assertReferenceConfirmationRequest(body);
  assertOwner(state, mission);
  const snapshot = frozenContract(state, mission);
  const baseline = state.baseline, materializer = baseline?.materializer, preparation = materializer?.preparation;
  need(same(baseline, mission.baseline) && baseline?.status === 'missing' && baseline.evidence === null
    && baseline.required === true && baseline.kind === 'pytorch_reference' && resultMatches(mission, baseline, preparation),
  'REFERENCE_CONFIRMATION_ARTIFACT_INVALID', 'A completed, released independent reference with the unchanged test specification is required.');
  const binding = preparation.binding, runPy = materializer.result.runPy, runPyDigest = semanticSourceDigest(runPy);
  validateReferencePreparationResult({ state, mission, materializer, runPy, report: materializer.result.report });
  need(!preparation.confirmation && same(snapshot, preparation.snapshot)
    && binding.expectedSemanticDigest === body.expectedSemanticDigest && binding.expectedSnapshotVersion === body.expectedSnapshotVersion
    && materializer.runId === body.expectedRunId && runPyDigest === body.expectedRunPyDigest,
  'REFERENCE_CONFIRMATION_STALE', 'The original reference run, bytes or semantic snapshot no longer match the confirmation.');
  need(typeof now === 'string' && Number.isFinite(Date.parse(now)), 'REFERENCE_CONFIRMATION_INPUT_INVALID', 'A valid confirmation time is required.', 400);
  const next = nextSnapshotFor(snapshot, runPyDigest, now);
  const receipt = { schemaVersion: REFERENCE_CONFIRMATION_SCHEMA, confirmed: true, missionId: mission.id, requestId: binding.requestId, runId: binding.runId,
    previousSnapshotDigest: snapshot.digest, previousSnapshotVersion: snapshot.version,
    semanticDigest: next.digest, snapshotVersion: next.version, testSpecDigest: binding.expectedTestSpecDigest,
    runPyDigest, confirmedAt: now };
  const confirmed = { ...structuredClone(baseline), oracleRunPy: runPy,
    description: 'Confirmed Mission-semantic reference artifact; upstream authority, correctness and performance remain unverified.',
    sourcePolicy: { ...baseline.sourcePolicy, requireAuthority: false, requireSingleFileExpansion: true, allowAgentSemantic: true, allowGeneratedV0: false },
    resolution: { ...baseline.resolution, status: 'materialized', strategy: 'semantic_preparation', attemptedAuthority: false,
      skippedAuthority: true, skippedAuthorityReason: 'Reference prepared from the frozen Mission semantics; no upstream source was declared.',
      reason: 'Independent reference artifact confirmed; hardware validation has not run.', resolvedAt: now },
    materializer: { ...structuredClone(materializer), preparation: { ...structuredClone(preparation), confirmation: { ...receipt, digest: hash(receipt) } } } };
  const updated = structuredClone(state), saved = updated.missions.find(item => item.id === mission.id);
  updated.baseline = confirmed; saved.baseline = structuredClone(confirmed);
  updated.semanticSnapshot = structuredClone(next); saved.semanticSnapshot = structuredClone(next);
  saved.sourcePolicy = { ...saved.sourcePolicy, allowSemanticFallback: true };
  return { state: updated, snapshot: next, baseline: confirmed, confirmation: confirmed.materializer.preparation.confirmation };
};
