// Bounded, I/O-free optimization feedback; never grants a Gate verdict or publication.
import { buildExpectedDiagnosticBinding, evaluateDiagnosticEvidence, projectDiagnosticBinding } from './evidence-decision.mjs';
import { contentDigest } from './execution-package-contract.mjs';

export const DIAGNOSTIC_FEEDBACK_SCHEMA_VERSION = 'operator-studio.diagnostic-feedback/v1';
export const ANALYSIS_METRICS = Object.freeze(['Total Cycles', 'Achieved waves', 'AP MMA Duty ratio']);
export const DIAGNOSTIC_FEEDBACK_LIMITS = Object.freeze({ events: 8, kernels: 8, metrics: 8, reports: 8, coverageEvents: 4096, aggregateGroups: 8, chars: 24000 });
const bindingKeys = ['candidateDigest', 'runId', 'taskId', 'sourceRunId', 'semanticDigest'];
const object = value => value && typeof value === 'object' && !Array.isArray(value);
const text = (value, limit = 240) => typeof value === 'string' && value.trim() ? value.slice(0, limit) : null;
const number = value => typeof value === 'number' && Number.isFinite(value) ? value : null;
const decimalInteger = value => typeof value === 'string' && /^-?(?:0|[1-9][0-9]{0,31})$/.test(value);
// Never reconstruct already-rounded integers or infer a unit from trace field names.
const traceScalar = value => decimalInteger(value) ? value
  : number(value) !== null && (!Number.isInteger(value) || Number.isSafeInteger(value)) ? value : null;
const nonnegativeTraceScalar = value => decimalInteger(value) ? BigInt(value) >= 0n
  : number(value) !== null && value >= 0;
const sha256 = value => typeof value === 'string' && /^(?:sha256:)?[a-f0-9]{64}$/.test(value);
const sameSha256 = (left, right) => sha256(left) && sha256(right)
  && left.replace(/^sha256:/, '') === right.replace(/^sha256:/, '');
const nameDigest = value => typeof value === 'string' && value && value.length <= 2048
  ? contentDigest(Buffer.from(value, 'utf8')) : null;

// Sorting advice only: an observed-name match is never exclusive attribution.
const workloadMatch = (tool, kind, row) => {
  const context = tool?.diagnosticContext;
  const executedSource = context?.role === 'candidate' ? context.candidateSourceDigest
    : context?.role === 'baseline' ? context.oracleDigest : null;
  const sourceBound = tool?.bound === true && tool?.usableForOptimization === true
    && text(context?.profile) && text(context?.inputFingerprint)
    && text(context?.candidateSourceDigest) && text(context?.oracleDigest)
    && executedSource && context.executedSourceDigest === executedSource;
  if (!sourceBound) return false;
  const selection = context?.kernelSelection;
  const names = new Set(Array.isArray(selection?.names) ? selection.names : []);
  const digests = new Set(Array.isArray(selection?.nameDigests) ? selection.nameDigests : []);
  const name = kind === 'tracer' ? row?.name : row?.kernelName;
  const digest = kind === 'tracer' ? row?.nameDigest : row?.kernelNameDigest;
  return (names.has(name) && (!digest || digest === nameDigest(name)))
    || Boolean(digest && digests.has(digest));
};
const sampleWindowMatch = (tool, row) => {
  const context = tool?.diagnosticContext, phase = context?.tracePhase;
  const executed = context?.role === 'candidate' ? context.candidateSourceDigest
    : context?.role === 'baseline' ? context.oracleDigest : null;
  return tool?.bound === true && tool?.usableForOptimization === true
    && text(context?.profile) && text(context?.inputFingerprint) && text(context?.candidateSourceDigest)
    && text(context?.oracleDigest) && executed && context.executedSourceDigest === executed
    && context.warmStateVerified === true && phase?.status === 'sample_window_verified'
    && phase.mechanism === 'same-invocation-kernel-markers'
    && sameSha256(phase.receiptHash, context.phaseEvidence?.receiptHash)
    && row?.phase === 'sample' && row.sourceFile === phase.sourceFile
    && (context.reportHashes || []).some(report => report.path === phase.sourceFile
      && sameSha256(report.sha256, phase.reportSha256));
};
const samplePriority = (tool, kind, row) => kind === 'tracer' && sampleWindowMatch(tool, row) ? 0
  : workloadMatch(tool, kind, row) ? 1 : 2;
export function selectBoundDiagnosticSamples(tool, kind, limit = DIAGNOSTIC_FEEDBACK_LIMITS.events) {
  const rows = kind === 'tracer' ? tool?.events : kind === 'profiler' ? tool?.kernels : null;
  if (!Array.isArray(rows) || !Number.isSafeInteger(limit) || limit < 0) return [];
  return rows.map((row, index) => ({ row, index, priority: samplePriority(tool, kind, row) }))
    .sort((left, right) => left.priority - right.priority || left.index - right.index)
    .slice(0, limit).map(item => item.row);
}

// Coverage counts recorded rows, not logical calls, durations or exclusive kernels.
const validTraceEvent = row => object(row) && nameDigest(row.name)
  && (((number(row.ts) !== null || decimalInteger(row.ts)) && nonnegativeTraceScalar(row.dur))
    || (row.category === 'kernel' && number(row.startUs) !== null
      && number(row.durationUs) !== null && row.durationUs >= 0));
const hashedReport = row => text(row?.path, 320) && /^(?:sha256:)?[a-f0-9]{64}$/.test(row?.sha256 || '');
function traceCoverage(tool, events) {
  const context = tool.diagnosticContext;
  const executed = context?.role === 'candidate' ? context.candidateSourceDigest
    : context?.role === 'baseline' ? context.oracleDigest : null;
  const sourceBound = tool.bound && tool.usableForOptimization && text(context?.profile)
    && text(context?.inputFingerprint) && text(context?.candidateSourceDigest)
    && text(context?.oracleDigest) && executed && context.executedSourceDigest === executed;
  const prefix = events.slice(0, DIAGNOSTIC_FEEDBACK_LIMITS.coverageEvents);
  const rows = prefix.filter(validTraceEvent);
  const names = context?.kernelSelection?.names;
  const selectors = sourceBound && Array.isArray(names) && names.length > 0 && names.length <= 8
    && names.every(name => Boolean(nameDigest(name))) ? new Set(names.map(nameDigest)) : null;
  const matches = row => selectors ? selectors.has(nameDigest(row.name)) : null;
  const base = { status: 'unknown', countsScope: 'unknown', countingUnit: 'recorded_trace_event_rows',
    totalEvents: null, scannedEvents: null, validScannedEvents: null, invalidScannedEvents: null,
    omittedScanEvents: null, workloadMatchBasis: 'unknown', matchedEvents: null, unmatchedEvents: null,
    fullArrayMatchedEvents: null, matchCoverageComplete: false, logicalInvocationCount: null,
    exclusiveAttribution: false, distinctNames: null, aggregates: [],
    rawReferences: { location: 'diagnosticContext.reportHashes', declaredReports: null, retainedReports: 0,
      retainedHashedReports: 0, authority: 'declared_artifact_references_not_reread' } };
  if (!sourceBound) return { summary: base, rows, matches };
  const groups = new Map(); let matched = 0;
  for (const row of rows) {
    const digest = nameDigest(row.name), match = matches(row);
    if (match === true) matched++;
    if (!groups.has(digest)) groups.set(digest, { name: text(row.name), nameDigest: digest,
      recordedEventCount: 0, workloadMatch: match });
    groups.get(digest).recordedEventCount++;
  }
  const complete = prefix.length === events.length && rows.length === prefix.length;
  return { rows, matches, summary: { ...base, status: complete ? 'complete' : 'partial',
    countsScope: complete ? 'full_bound_event_array' : 'validated_scanned_prefix', totalEvents: events.length,
    scannedEvents: prefix.length, validScannedEvents: rows.length, invalidScannedEvents: prefix.length - rows.length,
    omittedScanEvents: events.length - prefix.length,
    workloadMatchBasis: selectors ? 'bound_observed_name_match' : 'unknown',
    matchedEvents: selectors ? matched : null, unmatchedEvents: selectors ? rows.length - matched : null,
    fullArrayMatchedEvents: complete && selectors ? matched : null, matchCoverageComplete: Boolean(complete && selectors),
    distinctNames: groups.size, aggregates: [...groups.values()]
      .sort((a, b) => Number(b.workloadMatch === true) - Number(a.workloadMatch === true))
      .slice(0, DIAGNOSTIC_FEEDBACK_LIMITS.aggregateGroups),
    rawReferences: { ...base.rawReferences,
      declaredReports: Array.isArray(context.reportHashes) ? context.reportHashes.length : null } } };
}

// New detached projection; original scan statistics and frozen archives remain unchanged.
export function syncDiagnosticEventCoverage(tool) {
  if (!object(tool)) return tool;
  const copy = structuredClone(tool), coverage = copy.eventCoverage;
  if (!object(coverage)) return copy;
  const rows = Array.isArray(copy.events) ? copy.events : [];
  const aggregates = Array.isArray(coverage.aggregates) ? coverage.aggregates : [];
  const displayedMatches = coverage.workloadMatchBasis === 'bound_observed_name_match'
    ? rows.filter(row => row.workloadMatch === true).length : null;
  const aggregatedEvents = aggregates.reduce((sum, row) => sum + row.recordedEventCount, 0);
  const references = copy.diagnosticContext?.reportHashes || [];
  copy.omittedEvents = Number.isSafeInteger(copy.eventCount) ? copy.eventCount - rows.length : copy.omittedEvents;
  Object.assign(coverage, { displayScope: 'current_projection', displayedEvents: rows.length,
    omittedDisplayEvents: Number.isSafeInteger(coverage.totalEvents) ? coverage.totalEvents - rows.length : null,
    displayedMatchedEvents: displayedMatches,
    omittedMatchedDisplayEvents: coverage.matchCoverageComplete ? coverage.matchedEvents - displayedMatches : null,
    aggregatedEvents: coverage.validScannedEvents === null ? null : aggregatedEvents,
    omittedAggregateEvents: coverage.validScannedEvents === null ? null : coverage.validScannedEvents - aggregatedEvents,
    omittedAggregateGroups: coverage.distinctNames === null ? null : coverage.distinctNames - aggregates.length,
    aggregationComplete: coverage.status === 'complete' && coverage.distinctNames === aggregates.length,
    rawReferences: { ...coverage.rawReferences, retainedReports: references.length,
      retainedHashedReports: references.filter(hashedReport).length } });
  return copy;
}

const selectorFailureIdentity = (envelope, context, bound) => {
  const value = envelope?.selectorFailureIdentity;
  const capability = context?.selectorCapability;
  const attempted = typeof envelope?.attempted === 'boolean' ? envelope.attempted : envelope?.artifacts?.attempted;
  if (!bound || attempted !== false || envelope?.simulated !== false || envelope?.status !== 'not_supported'
    || envelope?.code !== 'METAX_PROFILER_SELECTOR_UNSUPPORTED'
    || envelope?.failureClassification !== 'structural' || envelope?.retryable !== false
    || value?.schemaVersion !== 'operator-studio.profiler-selector-failure/v1'
    || value.selectorProtocol !== 'literal-argv-no-comma-escaping'
    || !text(value.toolVersion, 160) || value.toolVersion !== context?.toolVersion
    || capability?.protocol !== value.selectorProtocol || capability?.toolVersion !== value.toolVersion
    || capability?.selectorDigest !== value.selectorDigest
    || !/^sha256:[a-f0-9]{64}$/.test(value.selectorDigest || '')
    || !Array.isArray(value.unsupportedKernelNames) || !value.unsupportedKernelNames.length
    || value.unsupportedKernelNames.length > 8
    || value.unsupportedKernelNames.some(name => typeof name !== 'string' || !name.includes(',') || name.length > 2048)) return null;
  const executedSource = context?.role === 'candidate' ? context.candidateSourceDigest
    : context?.role === 'baseline' ? context.oracleDigest : null;
  if (!text(context?.profile) || !text(context?.candidateSourceDigest) || !text(context?.oracleDigest)
    || !text(executedSource) || context.executedSourceDigest !== executedSource) return null;
  const observed = context?.hardware, device = value.deviceIdentity;
  if (!object(device) || !text(device.vendor) || !text(device.deviceName)
    || !Number.isInteger(device.deviceIndex) || device.deviceIndex < 0
    || !text(device.driver, 160) || !text(device.maca, 160)
    || device.vendor !== observed?.vendor || device.deviceIndex !== observed?.deviceIndex
    || device.deviceName !== observed?.deviceName || device.driver !== observed?.versions?.driver
    || device.maca !== observed?.versions?.maca) return null;
  const identity = { schemaVersion: value.schemaVersion, toolVersion: value.toolVersion,
    selectorProtocol: value.selectorProtocol, selectorDigest: value.selectorDigest,
    deviceIdentity: { vendor: device.vendor, deviceIndex: device.deviceIndex, deviceName: device.deviceName,
      driver: device.driver, maca: device.maca,
      ...Object.fromEntries(['slice', 'target'].filter(key => Object.hasOwn(device, key)
        && Object.hasOwn(observed || {}, key) && JSON.stringify(device[key]) === JSON.stringify(observed[key]))
        .map(key => [key, boundedValue(device[key])])) },
    unsupportedKernelNames: [...value.unsupportedKernelNames] };
  // Retain complete identities or explicit absence; do not make truncated names
  // into a different supported selector or an execution/cache authority.
  return JSON.stringify(identity).length <= 6000 ? identity : null;
};

// Requests are proposals, not commands. Reject unknown keys instead of accepting
// shell text, extra tools, report paths, environment overrides or timeouts.
export function normalizeAnalysisRequest(value) {
  if (!object(value) || Object.keys(value).some(key => !['tools', 'reason', 'metrics', 'role'].includes(key))) return null;
  if (!Array.isArray(value.tools) || !value.tools.length || value.tools.length > 2
    || value.tools.some(tool => !['tracer', 'profiler'].includes(tool))) return null;
  if (typeof value.reason !== 'string' || !value.reason.trim() || value.reason.length > 600) return null;
  if (value.metrics !== undefined && (!Array.isArray(value.metrics) || value.metrics.length > ANALYSIS_METRICS.length
    || value.metrics.some(metric => !ANALYSIS_METRICS.includes(metric)) || !value.tools.includes('profiler'))) return null;
  if (value.role !== undefined && (!['candidate', 'paired'].includes(value.role) || !value.tools.includes('profiler'))) return null;
  return { tools: [...new Set(value.tools)], reason: value.reason.trim(),
    ...(value.metrics !== undefined ? { metrics: [...new Set(value.metrics)] } : {}),
    ...(value.role !== undefined ? { role: value.role } : {}) };
}

const boundedValue = (value, depth = 0) => {
  if (value === null || typeof value === 'boolean') return value;
  if (typeof value === 'number') return number(value);
  if (typeof value === 'string') return text(value, 160);
  if (depth >= 2) return null;
  if (Array.isArray(value)) return value.slice(0, 8).map(item => boundedValue(item, depth + 1));
  if (object(value)) return Object.fromEntries(Object.entries(value).slice(0, 12)
    .map(([key, item]) => [key.slice(0, 80), boundedValue(item, depth + 1)]));
  return null;
};

const hardwareContext = value => {
  if (typeof value === 'string') return text(value);
  if (!object(value)) return null;
  return {
    vendor: text(value.vendor), deviceIndex: number(value.deviceIndex), deviceName: text(value.deviceName),
    versions: object(value.versions) ? Object.fromEntries(['python', 'torch', 'maca', 'driver', 'triton', 'compiler']
      .filter(key => Object.hasOwn(value.versions, key)).map(key => [key, text(value.versions[key], 160)])) : null,
    runnerDigest: text(value.runnerDigest, 96), fixedEngineDigest: text(value.fixedEngineDigest, 96),
  };
};

const phaseEvidence = value => object(value) ? {
  status: text(value.status), mechanism: text(value.mechanism),
  warmupCalls: number(value.warmupCalls), sampleCalls: number(value.sampleCalls),
  startedAfterWarmup: value.startedAfterWarmup === true,
  stoppedAfterSynchronization: value.stoppedAfterSynchronization === true,
  limitationCode: text(value.limitationCode), receiptHash: text(value.receiptHash, 96),
  apiReturnCodes: object(value.apiReturnCodes) ? { start: number(value.apiReturnCodes.start), stop: number(value.apiReturnCodes.stop) } : null,
  apiWitness: object(value.apiWitness) ? { libraryPath: text(value.apiWitness.libraryPath, 320), headerPath: text(value.apiWitness.headerPath, 320),
    headerSha256: text(value.apiWitness.headerSha256, 96), abi: text(value.apiWitness.abi) } : null,
} : null;
const warmupRangeObserved = context => context?.phaseEvidence?.status === 'api_range_observed'
  && context.phaseEvidence.startedAfterWarmup === true
  && context.phaseEvidence.stoppedAfterSynchronization === true
  && context.phaseEvidence.warmupCalls > 0 && context.phaseEvidence.sampleCalls > 0
  && context.phaseEvidence.apiReturnCodes?.start === 0 && context.phaseEvidence.apiReturnCodes?.stop === 0;

const tracePhase = value => object(value) ? {
  status: text(value.status), code: text(value.code), mechanism: text(value.mechanism), timeUnit: text(value.timeUnit) || 'unknown',
  sourceFile: text(value.sourceFile, 320), reportSha256: text(value.reportSha256, 96),
  receiptHash: text(value.receiptHash, 96), adapterSourceDigest: text(value.adapterSourceDigest, 96),
  markerNames: boundedValue(value.markerNames), observedCounts: boundedValue(value.observedCounts),
  boundary: object(value.boundary) ? { start: traceScalar(value.boundary.start), end: traceScalar(value.boundary.end) } : null,
  sampleDispatchCount: number(value.sampleDispatchCount), excludedDispatchCount: number(value.excludedDispatchCount),
  scope: text(value.scope, 320), orderingWitness: boundedValue(value.orderingWitness), limitation: text(value.limitation, 600),
} : null;
const diagnosticContext = value => {
  if (!object(value)) return null;
  return {
    profile: text(value.profile), role: text(value.role), executedSourceDigest: text(value.executedSourceDigest, 96),
    inputFingerprint: text(value.inputFingerprint, 96), phaseEvidence: phaseEvidence(value.phaseEvidence),
    phaseVerificationScope: text(value.phaseVerificationScope, 600),
    warmStateVerified: value.warmStateVerified === true,
    tracePhase: tracePhase(value.tracePhase), integerEncoding: text(value.integerEncoding),
    inputs: (Array.isArray(value.inputs) ? value.inputs : []).slice(0, 8).map(input => ({
      name: text(input?.name), shape: Array.isArray(input?.shape) ? input.shape.slice(0, 8).map(number) : null,
      dtype: text(input?.dtype),
    })),
    candidateSourceDigest: text(value.candidateSourceDigest, 96), oracleDigest: text(value.oracleDigest, 96),
    toolVersion: text(value.toolVersion), hardware: hardwareContext(value.hardware), planReason: text(value.planReason, 600),
    eventScope: text(value.eventScope),
    collectionScope: text(value.collectionScope),
    selectorCapability: object(value.selectorCapability) ? {
      protocol: text(value.selectorCapability.protocol), toolVersion: text(value.selectorCapability.toolVersion, 160),
      status: text(value.selectorCapability.status), selectorDigest: text(value.selectorCapability.selectorDigest, 96),
      scope: text(value.selectorCapability.scope), reportIdentityVerified: typeof value.selectorCapability.reportIdentityVerified === 'boolean'
        ? value.selectorCapability.reportIdentityVerified : null,
    } : null,
    unsupportedBaseline: object(value.unsupportedBaseline) ? {
      code: text(value.unsupportedBaseline.code), explanation: text(value.unsupportedBaseline.explanation, 600),
    } : null,

    kernelSelection: object(value.kernelSelection) ? {
      policy: text(value.kernelSelection.policy),
      names: (Array.isArray(value.kernelSelection.names) ? value.kernelSelection.names : []).slice(0, 8).map(name => text(name)).filter(Boolean),
      nameDigests: (Array.isArray(value.kernelSelection.names) ? value.kernelSelection.names : []).slice(0, 8).map(nameDigest).filter(Boolean),
      attribution: text(value.kernelSelection.attribution),
    } : null,
    reportHashes: (Array.isArray(value.reportHashes) ? value.reportHashes : []).slice(0, DIAGNOSTIC_FEEDBACK_LIMITS.reports)
      .map(report => ({ path: text(report?.path, 320), sha256: text(report?.sha256, 96) })),
  };
};

const traceEvent = event => ({
  name: text(event?.name), nameDigest: nameDigest(event?.name), ts: traceScalar(event?.ts), dur: traceScalar(event?.dur),
  phase: ['sample', 'outside-sample', 'marker'].includes(event?.phase) ? event.phase : 'unknown',
  precisionLimitation: [event?.ts, event?.dur].some(value => number(value) !== null
    && Number.isInteger(value) && !Number.isSafeInteger(value)) ? 'unsafe_numeric_integer_not_recoverable' : null,
  ph: text(event?.ph), cat: text(event?.cat), pid: boundedValue(event?.pid), tid: boundedValue(event?.tid),
  // Chrome trace field names do not establish units. Never manufacture durationUs.
  timeUnit: text(event?.timeUnit) || 'unknown', sourceFile: text(event?.sourceFile, 320),
  args: object(event?.args) ? Object.fromEntries(['grid', 'block', 'mem', 'mtreg_occupancy(%)',
    'shared_memeory_occupancy(%)', 'max_block_size', 'device_id', 'dispatch_id']
    .filter(key => Object.hasOwn(event.args, key)).map(key => [key, boundedValue(event.args[key])])) : null,
});

// Cost describes source-bound observed process envelopes, never measurement quality.
// Shared role projections point to the candidate's cost instead of adding it twice.
function diagnosticCost(value, bound) {
  const unknown = { collectionMs: null, probeMs: null, totalMs: null, sharedWith: null };
  if (!bound || !object(value)) return unknown;
  if (value.sharedWith === 'candidate') return { ...unknown, sharedWith: 'candidate' };
  const duration = value => Number.isSafeInteger(value) && value >= 0 ? value : null;
  const collectionMs = duration(value.collectionMs), probeMs = duration(value.probeMs);
  const sum = collectionMs !== null && probeMs !== null ? collectionMs + probeMs : null;
  return { collectionMs, probeMs,
    totalMs: Number.isSafeInteger(sum) && value.totalMs === sum ? sum : null, sharedWith: null };
}

function toolFeedback(kind, envelope, expected, allowContent = true, allowCapabilityObservation = allowContent) {
  const present = object(envelope);
  const qualification = evaluateDiagnosticEvidence(kind, envelope, expected);
  const binding = projectDiagnosticBinding(envelope);
  const reasons = [...qualification.reasons];
  const missing = bindingKeys.filter(key => !text(expected[key]));
  const mismatches = bindingKeys.filter(key => !text(binding[key]) || binding[key] !== expected[key]);
  const bound = !expected.conflict && !missing.length && !mismatches.length;
  if (missing.length) reasons.push(`diagnostic.feedback.expected_missing:${missing.join(',')}`);
  if (mismatches.length) reasons.push(`diagnostic.feedback.binding_mismatch:${mismatches.join(',')}`);
  const usableForOptimization = allowContent && bound && qualification.schemaValid && qualification.available;
  const events = usableForOptimization && kind === 'tracer' ? envelope.events : [];
  const kernels = usableForOptimization && kind === 'profiler' && Array.isArray(envelope.metrics?.kernels) ? envelope.metrics.kernels : [];
  const coverage = kind === 'tracer' ? traceCoverage({ bound, usableForOptimization, diagnosticContext: envelope?.diagnosticContext }, events) : null;
  const samples = coverage ? selectBoundDiagnosticSamples({ bound, usableForOptimization,
    diagnosticContext: envelope?.diagnosticContext, events: coverage.rows.map(row => ({ ...row, nameDigest: nameDigest(row.name) })) }, kind)
    .map(row => ({ ...traceEvent(row), workloadMatch: coverage.matches(row) }))
    : selectBoundDiagnosticSamples({ bound, usableForOptimization, diagnosticContext: envelope?.diagnosticContext, kernels }, kind, DIAGNOSTIC_FEEDBACK_LIMITS.kernels);
  const structuralIdentity = kind === 'profiler' ? selectorFailureIdentity(envelope, envelope?.diagnosticContext, bound && allowCapabilityObservation) : null;
  return {
    status: present ? text(envelope.status) || 'unknown' : 'not_observed',
    code: text(envelope?.code), error: text(typeof envelope?.error === 'string' ? envelope.error : envelope?.error?.message, 600),
    collectionScope: text(envelope?.collectionScope),
    cost: diagnosticCost(envelope?.cost, bound && !qualification.reasons.includes('diagnostic.simulated')),
    selectorFailureIdentity: structuralIdentity,
    failureClassification: structuralIdentity ? 'structural' : null,
    retryable: structuralIdentity ? false : null,
    retryCondition: structuralIdentity ? text(envelope.retryCondition) : null,
    attempted: typeof envelope?.attempted === 'boolean' ? envelope.attempted
      : typeof envelope?.artifacts?.attempted === 'boolean' ? envelope.artifacts.attempted : null,
    // Runner diagnostics are bounded untrusted status text, never conclusions or
    // instructions; content measurements still require the binding above.
    diagnostics: (Array.isArray(envelope?.diagnostics) ? envelope.diagnostics : []).slice(0, 4)
      .map(message => text(message, 320)).filter(Boolean),
    schemaValid: qualification.schemaValid, available: qualification.available,
    evidenceEligible: qualification.evidenceEligible, bound, usableForOptimization,
    reasons: [...new Set(reasons)], binding: Object.fromEntries(bindingKeys.map(key => [key, text(binding[key], 160)])),
    diagnosticContext: bound && (allowContent || structuralIdentity) ? diagnosticContext(envelope?.diagnosticContext) : null,
    warmupRangeObserved: usableForOptimization && warmupRangeObserved(envelope?.diagnosticContext),
    ...(kind === 'tracer' ? { eventCount: usableForOptimization ? events.length : null,
      eventCoverage: coverage.summary, events: samples,
      omittedEvents: events.length - samples.length } : {
      kernelCount: usableForOptimization ? kernels.length : null,
      kernels: samples.map(kernel => ({
        kernelName: text(kernel?.kernelName), kernelNameDigest: nameDigest(kernel?.kernelName),
        metrics: (Array.isArray(kernel?.metrics) ? kernel.metrics : []).slice(0, DIAGNOSTIC_FEEDBACK_LIMITS.metrics).map(metric => ({
          name: text(metric?.name), value: number(metric?.value), unit: text(metric?.unit) || 'unknown',
          displayValue: text(metric?.displayValue), sourceFile: text(metric?.sourceFile, 320),
        })),
      })), omittedKernels: Math.max(0, kernels.length - DIAGNOSTIC_FEEDBACK_LIMITS.kernels),
    }),
  };
}

function withBaseline(kind, envelope, expected) {
  const candidate = toolFeedback(kind, envelope, expected);
  if (!object(envelope?.baseline)) return { ...candidate, baseline: null, comparisonUsable: false };
  const left = envelope?.diagnosticContext, right = envelope.baseline.diagnosticContext;
  // Defend role/source confusion: task ownership alone does not identify what ran.
  const roleSourceBound = object(left) && object(right) && left.role === 'candidate' && right.role === 'baseline'
    && text(left.candidateSourceDigest) && text(left.oracleDigest)
    && left.executedSourceDigest === left.candidateSourceDigest && right.executedSourceDigest === left.oracleDigest
    && left.candidateSourceDigest === right.candidateSourceDigest && left.oracleDigest === right.oracleDigest
    && left.profile === right.profile;
  const roleBound = roleSourceBound && text(left.inputFingerprint) && left.inputFingerprint === right.inputFingerprint;
  // A typed CPU selector preflight ran no target input. Preserve its capability
  // observation separately; it cannot expose metrics or waive the input gate.
  const baseline = toolFeedback(kind, envelope.baseline, expected, Boolean(roleBound), Boolean(roleSourceBound));
  if (!roleBound) baseline.reasons.push('diagnostic.feedback.baseline_source_or_input_mismatch');
  // API success is only an observation. The producer must also verify the paired
  // marker scope in this invocation; no unilateral or unrelated counters qualify.
  const pairedScope = kind === 'profiler' && envelope.comparisonUsable === true
    && envelope.baseline.comparisonUsable === true
    && [envelope.collectionScope, envelope.baseline.collectionScope, left?.collectionScope,
      right?.collectionScope].every(scope => scope === 'paired')
    && left?.warmStateVerified === true && right?.warmStateVerified === true
    && sameSha256(left?.phaseEvidence?.receiptHash, right?.phaseEvidence?.receiptHash);
  return { ...candidate, baseline, comparisonUsable: Boolean(roleBound && pairedScope) && candidate.usableForOptimization
    && baseline.usableForOptimization && candidate.warmupRangeObserved && baseline.warmupRangeObserved };
}

function measurementAuditFeedback(value, expected, result) {
  const present = object(value), keys = bindingKeys;
  const bound = present && !expected.conflict && keys.every(key => text(expected[key]) && value.binding?.[key] === expected[key]);
  const source = result.measurementBinding || {};
  const sourceBound = bound && keys.every(key => source.binding?.[key] === expected[key])
    && text(source.candidateSourceDigest) && text(source.oracleDigest)
    && value.candidateSourceDigest === source.candidateSourceDigest && value.oracleDigest === source.oracleDigest;
  const roles = ['baseline', 'candidate', 'candidate', 'baseline'];
  const segments = Array.isArray(value?.segments) ? value.segments : [];
  const measured = present && value.schemaVersion === 'operator-studio.measurement-audit/v1'
    && value.status === 'completed' && value.advisoryOnly === true && value.publishable === false
    && value.simulated !== true && result.environment?.liveHardware === true
    && value.resourceRelease?.confirmed === true && sourceBound && segments.length === 4
    && JSON.stringify(value.order) === JSON.stringify(roles)
    && (result.benchmark || []).some(row => row.profile === value.profile)
    && segments.every((item, index) => item.index === index && item.role === roles[index] && number(item.p50Us) > 0
      && number(item.p95Us) > 0 && Number.isInteger(item.samples) && item.samples > 0);
  return { schemaVersion: text(value?.schemaVersion), status: text(value?.status) || 'not_observed',
    attempted: typeof value?.attempted === 'boolean' ? value.attempted : null,
    advisoryOnly: true, publishable: false, bound: Boolean(bound), usableForOptimization: Boolean(measured),
    binding: bound ? Object.fromEntries(keys.map(key => [key, text(value.binding[key], 160)])) : null,
    candidateSourceDigest: sourceBound ? text(value.candidateSourceDigest, 96) : null,
    oracleDigest: sourceBound ? text(value.oracleDigest, 96) : null,
    profile: bound ? text(value.profile) : null,
    taskInputsDigest: measured ? text(value.taskInputsDigest, 96) : null,
    inputScope: measured ? text(value.inputScope, 320) : null,
    inputs: measured ? (Array.isArray(value.inputs) ? value.inputs : []).slice(0, 8).map(input => ({
      name: text(input?.name), shape: Array.isArray(input?.shape) ? input.shape.slice(0, 8).map(number) : null,
      dtype: text(input?.dtype), device: text(input?.device),
    })) : [],
    settings: measured && object(value.settings) ? Object.fromEntries(['warmup', 'repeats', 'settleTolerance', 'maxSettlements']
      .map(key => [key, number(value.settings[key])])) : null,
    error: present && object(value.error) ? { code: text(value.error.code), message: text(value.error.message, 600) } : null,
    order: measured ? roles : [],
    segments: measured ? segments.map(item => ({ index: number(item.index), role: text(item.role),
      p50Us: number(item.p50Us), p95Us: number(item.p95Us), samples: number(item.samples),
      warmup: number(item.warmup), settled: typeof item.settled === 'boolean' ? item.settled : null,
      settlements: number(item.settlements) })) : [],
    comparison: measured && object(value.comparison) ? Object.fromEntries(['referenceRepeatChangePct',
      'candidateRepeatChangePct', 'firstPairSpeedup', 'lastPairSpeedup'].map(key => [key, number(value.comparison[key])])) : null,
    interpretation: 'Out-of-band repeatability observation; never substitutes for formal latency or establishes a bottleneck.',
  };
}

// This is a projection of an existing post-measure witness, not new execution
// verification. Its resource literals can test a hypothesis but never describe
// every scored launch, device occupancy, latency or a Gate-qualified diagnostic.
function executionObservationFeedback(value, expected, result, benchmark) {
  const exactText = (entry, limit = 320) => typeof entry === 'string' && entry.trim() && entry.length <= limit ? entry : null;
  const count = entry => Number.isSafeInteger(entry) && entry >= 0 ? entry : null;
  const simulated = entry => object(entry) && (entry.simulated === true || entry.mock === true
    || entry.provenance?.simulated === true || entry.provenance?.mock === true
    || entry.artifacts?.simulated === true || entry.artifacts?.mock === true
    || ['mock', 'simulation', 'simulated'].includes(entry.source) || ['mocked', 'simulated'].includes(entry.status));
  const source = result.measurementBinding, original = value?.measurementBinding;
  const sourceBound = !expected.conflict && bindingKeys.every(key => exactText(expected[key], 160)
    && original?.binding?.[key] === expected[key] && source?.binding?.[key] === expected[key])
    && sha256(expected.candidateDigest) && sha256(expected.semanticDigest)
    && sha256(value?.sourceDigest) && value.sourceDigest === source?.candidateSourceDigest
    && original?.candidateSourceDigest === source.candidateSourceDigest
    && sha256(source?.oracleDigest) && original?.oracleDigest === source.oracleDigest;
  const environment = result.environment, packet = result.executionPackage;
  const packageBound = object(packet) && ['packageDigest', 'environmentDigest', 'acceptanceDigest'].every(key => sha256(packet[key])
    && (!object(benchmark.executionPackage) || benchmark.executionPackage[key] === packet[key])
    && (!object(environment?.executionPackage) || environment.executionPackage[key] === packet[key]));
  const profile = exactText(value?.profile, 160), moduleFile = exactText(value?.moduleFile, 1000);
  const restores = value?.formalSamplingRestores;
  const restoresBound = Array.isArray(restores) && restores.length > 0 && restores.length <= 4096
    && restores.some(row => row?.role === 'candidate') && restores.every(row => ['candidate', 'reference'].includes(row?.role)
      && row.restored === true && row.observerLoadHookActive === false);
  const reasons = [];
  const require = (condition, reason) => { if (!condition) reasons.push(reason); };
  require(object(value) && value.schemaVersion === 'operator-studio.triton-execution-observation/v1'
    && value.status === 'observed' && value.attempted === true && value.advisoryOnly === true
    && value.publishable === false && value.usableForOptimization === false
    && value.scope === 'post-measure-calls-only-not-formal-branch-proof' && value.formalBranch === 'unknown'
    && value.fallbackCache === 'unknown' && typeof value.inputContentIdentity === 'string'
    && value.inputContentIdentity.startsWith('unknown'), 'execution_observation_unavailable_or_scope_conflicting');
  require(['complete', 'completed'].includes(benchmark.status) && benchmark.purpose === 'candidate'
    && benchmark.resourceRelease?.confirmed === true && result.status === 'completed' && result.publishable === false
    && result.correctness?.status === 'passed' && result.correctness.passed === true
    && environment?.source === 'local-shared-gpu' && environment.hardware === 'nvidia-gpu'
    && environment.executionMode === 'gpu' && environment.liveHardware === true && environment.publishable === false
    && exactText(environment.targetProbe?.deviceName) && exactText(environment.targetProbe?.driverVersion)
    && environment.targetProbe.testDouble !== true && ![value, result, environment, benchmark].some(simulated),
  'execution_observation_real_released_candidate_unavailable');
  require(sourceBound && packageBound && moduleFile && profile
    && Array.isArray(result.benchmark) && result.benchmark.some(row => row?.profile === profile),
  'execution_observation_source_task_or_environment_conflicting');
  require(value?.sameLoadedModule === true && value.samePrimaryInputObject === true
    && value.loadCaptureRestoredBeforeFormalSampling === true && value.launchHooksDuringFormalSampling === false
    && value.jitHookDuringFormalSampling === false && restoresBound
    && (!value.loadObservationErrors || Array.isArray(value.loadObservationErrors) && value.loadObservationErrors.length === 0)
    && (!value.jitInvocationErrors || Array.isArray(value.jitInvocationErrors) && value.jitInvocationErrors.length === 0),
  'execution_observation_module_or_restore_unconfirmed');
  const loads = Array.isArray(value?.loadedKernels) ? value.loadedKernels : [];
  const calls = Array.isArray(value?.calls) ? value.calls : [];
  const sample = calls[1], launches = sample?.launches;
  const witnessed = calls.length === 2 && calls[0]?.phase === 'post_measure_warmup' && calls[0].ordinal === 0
    && sample?.phase === 'post_measure_sample' && sample.ordinal === 1
    && Number.isSafeInteger(sample.hostStartNs) && Number.isSafeInteger(sample.hostEndNs) && sample.hostEndNs >= sample.hostStartNs
    && Array.isArray(launches) && launches.length > 0 && launches.length <= 4096
    && loads.length > 0 && loads.length <= 4096 && new Set(loads.map(load => load?.loadId)).size === loads.length
    && new Set(loads.map(load => load?.function)).size === loads.length;
  require(witnessed, 'execution_observation_launch_witness_unavailable');
  const output = { schemaVersion: text(value?.schemaVersion, 96), status: text(value?.status, 80) || 'unknown',
    attempted: typeof value?.attempted === 'boolean' ? value.attempted : null,
    reason: text(value?.reason, 600),
    advisoryOnly: true, publishable: false, usableForOptimization: false,
    scope: text(value?.scope, 160) || 'unknown', formalBranch: 'unknown', fallbackCache: 'unknown',
    inputContentIdentity: typeof value?.inputContentIdentity === 'string' && value.inputContentIdentity.startsWith('unknown')
      ? text(value.inputContentIdentity, 320) : 'unknown',
    bound: false, usableForHypothesis: false, binding: null, candidateSourceDigest: null, oracleDigest: null,
    environmentDigest: null, packageDigest: null, acceptanceDigest: null, profile: null,
    loadedKernels: [], omittedLoadedKernels: loads.length, reasons,
    interpretation: 'Original post-measure loaded-artifact resource observation only; formal branch, unchanged input contents, resident CTAs, occupancy and device execution time remain unknown. Compiler num_ctas is not resident CTAs per SM; registers retains the loader return meaning.' };
  if (reasons.length) return output;
  const primitive = entry => typeof entry === 'boolean' || typeof entry === 'number' && Number.isFinite(entry)
    || typeof entry === 'string' && entry.length <= 160;
  const parameters = entry => object(entry) ? Object.fromEntries(Object.entries(entry).slice(0, 16)
    .filter(([key, item]) => key.length <= 80 && primitive(item))) : {};
  const projected = new Map();
  const byLoad = new Map(loads.map(load => [load.loadId, load]));
  for (const launch of launches) {
    const load = byLoad.get(launch?.loadId);
    const bindings = Array.isArray(load?.bindings) ? load.bindings : [];
    const binding = bindings.length === 1 ? bindings[0] : null;
    if (!load || load.function !== launch.function || !exactText(load.loadId, 160) || !exactText(load.function, 160) || !exactText(load.name, 240)
      || launch.role !== 'candidate' || launch.profile !== profile || launch.phase !== 'sample' || launch.ordinal !== 1
      || launch.name !== load.name || !Number.isSafeInteger(launch.hostStartNs) || !Number.isSafeInteger(launch.hostEndNs)
      || launch.hostEndNs < launch.hostStartNs || launch.hostStartNs < sample.hostStartNs || launch.hostEndNs > sample.hostEndNs
      || !sha256(load.binarySha256) || !Number.isSafeInteger(load.binaryBytes) || load.binaryBytes <= 0
      || load.scope !== 'actual-load-binary-return-and-launch-handle'
      || binding?.role !== 'candidate' || binding.sourceFile !== moduleFile || !sha256(binding.kernelSourceSha256)
      || !sha256(binding.compiledHash) || !object(binding.metadata)
      || binding.metadata.hash !== binding.compiledHash || binding.metadata.name !== load.name
      || count(load.shared) !== null && count(binding.metadata.shared) !== null && load.shared !== binding.metadata.shared) {
      output.reasons.push('execution_observation_loaded_artifact_binding_conflicting');
      return output;
    }
    if (projected.has(load.loadId)) continue;
    const metadata = Object.fromEntries(['num_warps', 'num_stages', 'num_ctas', 'maxnreg', 'shared'].map(key => [key, count(binding.metadata[key])]));
    metadata.cluster_dims = Array.isArray(binding.metadata.cluster_dims) && binding.metadata.cluster_dims.length <= 3
      ? binding.metadata.cluster_dims.map(count) : null;
    metadata.target = parameters(binding.metadata.target);
    projected.set(load.loadId, { loadId: load.loadId, function: load.function, name: load.name,
      binarySha256: load.binarySha256, binaryBytes: load.binaryBytes, shared: count(load.shared),
      registers: count(load.registers), spills: count(load.spills), scope: load.scope,
      bindings: [{ role: 'candidate', sourceFile: moduleFile, kernelSourceSha256: binding.kernelSourceSha256,
        compiledHash: binding.compiledHash, constants: parameters(binding.constants), metadata }] });
  }
  output.loadedKernels = [...projected.values()].slice(0, DIAGNOSTIC_FEEDBACK_LIMITS.kernels);
  output.omittedLoadedKernels = loads.length - output.loadedKernels.length;
  Object.assign(output, { bound: true, usableForHypothesis: output.loadedKernels.length > 0,
    binding: Object.fromEntries(bindingKeys.map(key => [key, expected[key]])),
    candidateSourceDigest: source.candidateSourceDigest, oracleDigest: source.oracleDigest,
    environmentDigest: packet.environmentDigest, packageDigest: packet.packageDigest, acceptanceDigest: packet.acceptanceDigest, profile });
  return output;
}

export function buildRoundDiagnosticFacts(state = {}) {
  const expected = buildExpectedDiagnosticBinding(state);
  const result = state.benchmark?.result || {};
  const feedback = {
    schemaVersion: DIAGNOSTIC_FEEDBACK_SCHEMA_VERSION,
    purpose: 'optimization_feedback_only', publishable: false,
    planReason: text(state.benchmark?.diagnosticsPlan?.reason, 600),
    // This is the archived candidate identity, never the next candidate's.
    binding: Object.fromEntries(bindingKeys.map(key => [key, text(expected[key], 160)])),
    tracer: withBaseline('tracer', result.tracer, expected),
    profiler: withBaseline('profiler', result.profiler, expected),
    measurementAudit: measurementAuditFeedback(result.measurementAudit, expected, result), truncated: false,
  };
  const syncCoverage = () => {
    feedback.tracer = syncDiagnosticEventCoverage(feedback.tracer);
    if (feedback.tracer.baseline) feedback.tracer.baseline = syncDiagnosticEventCoverage(feedback.tracer.baseline);
  };
  syncCoverage();
  // Cap the entire addition. Raw reports remain at their original path and hash.
  while (JSON.stringify(feedback).length > DIAGNOSTIC_FEEDBACK_LIMITS.chars) {
    feedback.truncated = true;
    const toolRows = [feedback.tracer, feedback.profiler, feedback.tracer.baseline, feedback.profiler.baseline].filter(Boolean);
    const samples = toolRows.find(tool => {
      const kind = tool.events ? 'tracer' : 'profiler', rows = tool.events || tool.kernels || [];
      return rows.length > (sampleWindowMatch(tool, rows[0]) || workloadMatch(tool, kind, rows[0]) ? 1 : 0);
    });
    const aggregate = toolRows.find(tool => tool.eventCoverage?.aggregates.length);
    const reports = toolRows.find(tool => {
      const refs = tool.diagnosticContext?.reportHashes || [];
      return refs.length > (tool.eventCoverage && refs.some(hashedReport) ? 1 : 0);
    });
    const unusedSelectors = toolRows.find(tool => (tool.diagnosticContext?.kernelSelection?.names.length || 0) > 1);
    const metricDetails = toolRows.flatMap(tool => tool.kernels || []).find(kernel => kernel.metrics?.length > 1);
    const inputs = toolRows.find(tool => tool.diagnosticContext?.inputs.length);
    const hardware = toolRows.find(tool => tool.diagnosticContext?.hardware);
    const selection = toolRows.find(tool => tool.diagnosticContext?.kernelSelection && !workloadMatch(tool, tool.events ? 'tracer' : 'profiler', (tool.events || tool.kernels || [])[0]));
    const messages = toolRows.find(tool => tool.diagnostics.length);
    const phaseWitness = toolRows.find(tool => tool.diagnosticContext?.phaseEvidence?.apiWitness);
    const traceDetail = toolRows.find(tool => tool.diagnosticContext?.tracePhase?.orderingWitness || tool.diagnosticContext?.tracePhase?.markerNames || tool.diagnosticContext?.tracePhase?.observedCounts);
    const optionalContext = toolRows.find(tool => tool.diagnosticContext?.planReason || tool.diagnosticContext?.phaseVerificationScope);
    const selectorDescription = toolRows.find(tool => tool.diagnosticContext?.kernelSelection
      && tool.diagnosticContext.kernelSelection.descriptionsTruncated !== true
      && (tool.diagnosticContext.kernelSelection.policy || tool.diagnosticContext.kernelSelection.attribution));
    if (samples?.events?.length) { samples.events.pop(); samples.omittedEvents++; }
    else if (samples?.kernels?.length) { samples.kernels.pop(); samples.omittedKernels++; }
    else if (aggregate) aggregate.eventCoverage.aggregates.pop();
    else if (reports) {
      const refs = reports.diagnosticContext.reportHashes;
      const protect = reports.eventCoverage ? refs.findIndex(hashedReport) : -1;
      const remove = refs.length - 1 === protect ? refs.length - 2 : refs.length - 1;
      refs.splice(remove, 1);
    }
    else if (unusedSelectors) {
      const selection = unusedSelectors.diagnosticContext.kernelSelection;
      const displayed = (unusedSelectors.events || unusedSelectors.kernels || [])
        .map(row => row.nameDigest || row.kernelNameDigest);
      const unused = selection.nameDigests.findLastIndex(digest => !displayed.includes(digest));
      // Samples were already reduced to at most one. If every remaining entry
      // matches it, those selectors are duplicates; retain one identity.
      const remove = unused >= 0 ? unused : selection.names.length - 1;
      selection.names.splice(remove, 1); selection.nameDigests.splice(remove, 1);
      selection.namesTruncated = true; selection.omittedNames = (selection.omittedNames || 0) + 1;
    }
    else if (metricDetails) { metricDetails.metrics.pop(); metricDetails.omittedMetrics = (metricDetails.omittedMetrics || 0) + 1; }
    else if (inputs) inputs.diagnosticContext.inputs.pop();
    else if (hardware) hardware.diagnosticContext.hardware = null;
    else if (selection) selection.diagnosticContext.kernelSelection = null;
    else if (messages) messages.diagnostics.pop();
    else if (phaseWitness) phaseWitness.diagnosticContext.phaseEvidence.apiWitness = null;
    else if (traceDetail) {
      Object.assign(traceDetail.diagnosticContext.tracePhase, { orderingWitness: null, markerNames: null, observedCounts: null });
    }
    else if (optionalContext) {
      if (optionalContext.diagnosticContext.planReason) optionalContext.diagnosticContext.planReason = null;
      else optionalContext.diagnosticContext.phaseVerificationScope = null;
    }
    else if (selectorDescription) Object.assign(selectorDescription.diagnosticContext.kernelSelection,
      { policy: null, attribution: 'unknown', descriptionsTruncated: true });
    else if (feedback.measurementAudit.inputs.length) feedback.measurementAudit.inputs.pop();
    else {
      // A hard transport bound takes precedence if even protected descriptions
      // are too large. Omission stays explicit; raw evidence is never rewritten.
      const remainingSample = toolRows.find(tool => (tool.events || tool.kernels || []).length);
      if (remainingSample?.events) remainingSample.events.pop();
      else if (remainingSample?.kernels) { remainingSample.kernels.pop(); remainingSample.omittedKernels++; }
      else break;
    }
    syncCoverage();
  }
  // Budget established feedback first. Optional advice may use remaining space,
  // but neither its kernel rows nor its envelope may displace existing messages.
  if (Object.hasOwn(result, 'executionObservation')) {
    const observation = executionObservationFeedback(result.executionObservation, expected, result, state.benchmark || {});
    while (JSON.stringify({ ...feedback, executionObservation: observation }).length > DIAGNOSTIC_FEEDBACK_LIMITS.chars
      && observation.loadedKernels.length) {
      feedback.truncated = true;
      observation.loadedKernels.pop();
      observation.omittedLoadedKernels++;
      observation.usableForHypothesis = observation.loadedKernels.length > 0;
    }
    if (JSON.stringify({ ...feedback, executionObservation: observation }).length <= DIAGNOSTIC_FEEDBACK_LIMITS.chars)
      feedback.executionObservation = observation;
    else feedback.truncated = true;
  }
  return feedback;
}
