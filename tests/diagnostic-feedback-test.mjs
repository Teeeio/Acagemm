import assert from 'node:assert/strict';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { buildRoundDiagnosticFacts, DIAGNOSTIC_FEEDBACK_LIMITS, normalizeAnalysisRequest, selectBoundDiagnosticSamples, syncDiagnosticEventCoverage } from '../client-runtime/diagnostic-feedback.mjs';
import { createMissionProjectState, selectRoundFactsForPrompt } from '../client-runtime/mission-project-state.mjs';
import { buildCandidateGenerationPrompt } from '../client-runtime/candidate-generation/prompt.mjs';
import { parseAgentResult } from '../client-runtime/agent-result.mjs';
import { inspectCandidateDiff } from '../client-runtime/candidate-generation/admission.mjs';
import { planCandidateDiagnostics } from '../client-runtime/diagnostic-policy.mjs';

const binding = { candidateDigest: 'sha256:candidate', runId: 'test-run-1', taskId: 'backend-task-1', sourceRunId: 'agent-run-1', semanticDigest: 'sha256:semantic' };
// Parser DTO mirrors the actual C500 smoke report: no trace unit was declared;
// mcTracer's register occupancy is kept under its original tool-specific name.
const traceEvent = { name: '_gemm_kernel', ts: 1791796832463371000, dur: 5120, ph: 'X', cat: 'kernel', pid: 1, tid: 49375,
  timeUnit: 'unknown', sourceFile: 'tracer/gemm_candidate-49375.json',
  args: { grid: { x: 64, y: 1, z: 1 }, block: { x: 512, y: 1, z: 1 },
    mem: { dynamic_shared: 32768, registers_per_thread: 106, static_shared: 0 }, 'mtreg_occupancy(%)': 20 } };
const context = { profile: 'primary', inputs: [{ name: 'a', shape: [512, 512], dtype: 'torch.float32' }, { name: 'b', shape: [512, 512], dtype: 'torch.float32' }],
  candidateSourceDigest: 'sha256:source', oracleDigest: 'sha256:oracle', toolVersion: '3.7.1.5',
  hardware: { vendor: 'metax', deviceIndex: 0, deviceName: 'MetaX C500', versions: { python: '3.12.11', torch: '2.8.0+metax3.7.1.3', maca: '3.7.1.5', driver: '3.8.30', triton: '3.0.0', compiler: null } },
  eventScope: 'diagnostic-workload-including-input-setup',
  kernelSelection: { policy: 'at-least-10-dispatches-in-10-call-workload', names: ['_gemm_kernel'], attribution: 'frequency-heuristic-not-exclusive-candidate-attribution' },
  planReason: 'first_correct_candidate', reportHashes: [{ path: traceEvent.sourceFile, sha256: 'a'.repeat(64) }] };
const tools = () => ({
  tracer: { format: 'operator-trace/v1', status: 'completed', source: 'tool', artifacts: { tool: 'mcTracer', attempted: true, real: true },
    binding: structuredClone(binding), events: Array.from({ length: 12 }, () => structuredClone(traceEvent)), diagnosticContext: structuredClone(context) },
  profiler: { format: 'operator-profile/v1', status: 'completed', source: 'tool', artifacts: { tool: 'mcProfiler', attempted: true, real: true },
    binding: structuredClone(binding), diagnosticContext: { ...structuredClone(context), toolVersion: '3.8.1.4' },
    metrics: { kernels: [{ kernelName: '_gemm_kernel', metrics: [
      { name: 'Total Cycles', value: 2372.59, unit: 'Kcycles', displayValue: '2372.59 Kcycles', sourceFile: '1__gemm_kernel.txt.json' },
      { name: 'Achieved waves', value: 512, unit: 'count', displayValue: '512', sourceFile: '1__gemm_kernel.txt.json' },
      { name: 'AP MMA Duty ratio', value: 57.491564677023355, unit: 'percent', displayValue: '57.49%', sourceFile: '1__gemm_kernel.txt.json' },
    ] }] } },
});
const stateFor = () => ({ activeMissionId: 'MIS_DIAGNOSTIC', activeProjectId: 'project-1',
  missions: [{ id: 'MIS_DIAGNOSTIC', projectId: 'project-1', hardware: ['c500'], goal: 'Optimize GEMM', semanticSnapshot: { status: 'frozen', digest: binding.semanticDigest } }],
  candidateEvaluations: [{ id: 'candidate-01', patchDigest: binding.candidateDigest, sourceRunId: binding.sourceRunId, files: 'run.py', title: 'GEMM tile', change: 'warp count' }],
  appliedCandidateId: 'candidate-01', agent: { runId: binding.sourceRunId, missionId: 'MIS_DIAGNOSTIC', roundId: 'round-1', status: 'completed', goal: 'Optimize GEMM' },
  iterationStats: { roundBudget: { roundId: 'round-2', roundNumber: 2 } }, runHistory: [],
  benchmark: { status: 'complete', runId: binding.runId, testTaskId: 'queue-task-1', remoteTaskId: binding.taskId,
    candidate: { id: 'candidate-01', digest: binding.candidateDigest, sourceRunId: binding.sourceRunId },
    result: { ...tools(), benchmark: [{ environment: 'local-metax-c500', profile: 'primary', value: 50.688, unit: 'us', metric: 'latency p50', samples: 200, warmup: 50,
      correctness: { passed: true, total: 24, passedCases: 24 } }] } },
});
const domain = createMissionProjectState({ rootDir: '', workspaceDir: '', workspaceDirForMission: id => `memory/${id}`, missionSourceDirFor: id => `memory/${id}/source` });

test('actual parsed C500 shape freezes, selects and renders into next prompt without granting Gate evidence', () => {
  const state = stateFor();
  const plan = { schemaVersion: 'operator-studio.iteration-plan/v1', hypothesis: 'Reuse loaded values',
    changeScope: [{ file: 'run.py', change: 'Reuse loads' }], evidenceRefs: [], assumptions: ['Unmeasured memory reuse'],
    expectedEffect: { metric: 'latency_p50', direction: 'decrease', reason: 'Fewer repeated reads' },
    falsification: 'Reject if correctness fails or latency does not improve', priorAttempts: [] };
  state.candidateEvaluations[0].hypothesis = plan.hypothesis;
  state.candidateEvaluations[0].iterationPlan = plan;
  state.candidateEvaluations[0].iterationPlanning = { status: 'validated', binding: { candidateDigest: binding.candidateDigest, sourceRunId: binding.sourceRunId } };
  const row = state.benchmark.result.benchmark[0];
  row.min = 49; row.max = 73;
  row.measurementEvidence = { schemaVersion: 'operator-studio.measurement-evidence/v1', method: 'consecutive-settlement-p50',
    settlements: [{ p50Us: 50.688, p95Us: 73, minUs: 49, maxUs: 73, samples: 200, warmup: 50 }],
    scoredSettlement: 1, withinRunAgreement: false, crossRunComparability: 'unknown' };
  row.referenceMeasurement = { p50Us: 46, settled: false };
  domain.resetMissionRunState(state, 'Use diagnostic results');
  const facts = selectRoundFactsForPrompt(state, state.missions[0]);
  assert.equal(facts.diagnostics.tracer.usableForOptimization, true);
  assert.equal(facts.diagnostics.profiler.usableForOptimization, true);
  assert.equal(facts.diagnostics.tracer.attempted, true, 'actual runner envelope stores attempted in artifacts');
  assert.equal(facts.diagnostics.profiler.attempted, true);
  assert.equal(planCandidateDiagnostics({ state, mission: state.missions[0], purpose: 'candidate',
    backend: { kind: 'local-metax-c500', enabled: true, liveHardware: false }, matrix: {} }).reason,
  'no_diagnostic_request', 'past attempts do not automatically request more analysis');
  assert.equal(facts.diagnostics.tracer.evidenceEligible, false);
  assert.equal(facts.diagnostics.profiler.evidenceEligible, false);
  assert.equal(facts.diagnostics.publishable, false);
  assert.equal(facts.diagnostics.tracer.eventCount, 12);
  assert.equal(facts.diagnostics.tracer.omittedEvents, 4);
  assert.equal(facts.diagnostics.tracer.events[0].timeUnit, 'unknown');
  assert.equal(facts.diagnostics.tracer.diagnosticContext.hardware.versions.maca, '3.7.1.5');
  assert.equal(facts.diagnostics.tracer.diagnosticContext.hardware.deviceIndex, 0);
  assert.equal(facts.diagnostics.tracer.diagnosticContext.hardware.versions.compiler, null);
  assert.equal(facts.diagnostics.tracer.diagnosticContext.eventScope, 'diagnostic-workload-including-input-setup');
  assert.deepEqual(facts.diagnostics.tracer.diagnosticContext.kernelSelection, { ...context.kernelSelection,
    nameDigests: ['sha256:' + createHash('sha256').update('_gemm_kernel').digest('hex')] });
  assert.equal(facts.diagnostics.tracer.events[0].args.mem.registers_per_thread, 106);
  assert.equal(facts.diagnostics.tracer.events[0].args['mtreg_occupancy(%)'], 20);
  assert.equal(facts.diagnostics.profiler.kernels[0].metrics[0].unit, 'Kcycles');
  assert.equal(facts.benchmark.profiles[0].value, 50.688);
  assert.deepEqual(facts.candidate.iterationPlan, plan, 'archive preserves the actual plan despite reset/rollback');
  assert.equal(facts.candidate.iterationPlanning.status, 'validated');
  assert.equal(facts.benchmark.profiles[0].min, 49);
  assert.equal(facts.benchmark.profiles[0].max, 73);
  assert.deepEqual(facts.benchmark.profiles[0].measurementEvidence, row.measurementEvidence);
  assert.deepEqual(facts.benchmark.profiles[0].referenceMeasurement, row.referenceMeasurement);
  const restoredFacts = selectRoundFactsForPrompt(JSON.parse(JSON.stringify(state)), state.missions[0]);
  assert.deepEqual(restoredFacts.candidate.iterationPlan, plan);
  assert.equal(restoredFacts.benchmark.profiles[0].measurementEvidence.crossRunComparability, 'unknown');
  const prompt = buildCandidateGenerationPrompt({ mission: { ...state.missions[0], iterationContext: facts }, goal: 'Improve GEMM', workspace: '/workspace' });
  assert.match(prompt, /2372\.59/);
  assert.match(prompt, /mtreg_occupancy\(%\)/);
  assert.match(prompt, /not the uninstrumented benchmark p50/);
  assert.match(prompt, /usableForOptimization=true/);
  assert.match(prompt, /analysisRequest/);
  assert.match(prompt, /never proof of exclusive candidate attribution/);
  const archived = structuredClone(state.runHistory[0].roundFacts);
  facts.diagnostics.profiler.kernels[0].metrics[0].value = 0;
  assert.deepEqual(state.runHistory[0].roundFacts, archived);
  domain.resetMissionRunState(state, 'Repeated settlement');
  assert.deepEqual(state.runHistory[0].roundFacts, archived);
  const restored = JSON.parse(JSON.stringify(state));
  assert.equal(selectRoundFactsForPrompt(restored, restored.missions[0]).diagnostics.profiler.kernels[0].metrics[0].value, 2372.59);
  assert.equal(selectRoundFactsForPrompt(restored, { ...restored.missions[0], id: 'OTHER' }), null);
});

test('every foreign or missing identity rejects content without borrowing queue task identity', () => {
  for (const key of Object.keys(binding)) {
    const state = stateFor();
    state.benchmark.result.tracer.binding[key] = 'foreign';
    state.benchmark.result.profiler.binding[key] = null;
    const feedback = buildRoundDiagnosticFacts(state);
    for (const kind of ['tracer', 'profiler']) {
      assert.equal(feedback[kind].usableForOptimization, false, key);
      assert.equal(feedback[kind].bound, false, key);
      assert.equal(feedback[kind].diagnosticContext, null);
    }
    assert.deepEqual(feedback.tracer.events, []);
    assert.deepEqual(feedback.profiler.kernels, []);
  }
  const state = stateFor();
  delete state.benchmark.remoteTaskId;
  state.benchmark.testTaskId = binding.taskId;
  assert.equal(buildRoundDiagnosticFacts(state).tracer.bound, false);
  state.benchmark.remoteTaskId = binding.taskId;
  state.appliedCandidateId = 'other-candidate';
  assert.equal(buildRoundDiagnosticFacts(state).tracer.bound, false);
});

test('absence, skips, failure and simulation preserve uncertainty and cannot supply measurements', () => {
  const state = stateFor();
  state.benchmark.result.tracer.status = 'skipped';
  state.benchmark.result.tracer.code = 'DIAGNOSTIC_BUDGET_INSUFFICIENT';
  state.benchmark.result.tracer.attempted = false;
  state.benchmark.result.profiler.status = 'failed';
  state.benchmark.result.profiler.error = 'tool returned no report';
  const feedback = buildRoundDiagnosticFacts(state);
  assert.equal(feedback.tracer.code, 'DIAGNOSTIC_BUDGET_INSUFFICIENT');
  assert.equal(feedback.tracer.attempted, false);
  assert.equal(feedback.profiler.error, 'tool returned no report');
  assert.deepEqual(feedback.profiler.kernels, []);
  // Explicit top-level false overrides the raw artifact's true when both exist.
  assert.equal(state.benchmark.result.tracer.artifacts.attempted, true);
  assert.equal(feedback.tracer.attempted, false);
  delete state.benchmark.result.profiler.error;
  state.benchmark.result.profiler.diagnostics = ['Profiler returned no valid report', ...Array(7).fill('x'.repeat(1000))];
  const failureText = buildRoundDiagnosticFacts(state).profiler;
  assert.equal(failureText.error, null);
  assert.equal(failureText.diagnostics[0], 'Profiler returned no valid report');
  assert.equal(failureText.diagnostics.length, 4);
  assert.equal(failureText.diagnostics[1].length, 320);
  assert.deepEqual(failureText.kernels, []);
  state.benchmark.result = tools();
  state.benchmark.result.tracer.simulated = true;
  assert.equal(buildRoundDiagnosticFacts(state).tracer.usableForOptimization, false);
  const absent = buildRoundDiagnosticFacts({});
  assert.equal(absent.tracer.status, 'not_observed');
  assert.equal(absent.tracer.eventCount, null);
  assert.equal(absent.profiler.kernelCount, null);
  state.benchmark.result = tools();
  const metric = state.benchmark.result.profiler.metrics.kernels[0].metrics[0];
  metric.value = null; delete metric.unit;
  const actual = buildRoundDiagnosticFacts(state).profiler.kernels[0].metrics[0];
  assert.equal(actual.value, null); assert.equal(actual.unit, 'unknown');
});

test('feedback is bounded, detached and retains report references; historical snapshots stay unchanged', () => {
  const state = stateFor();
  state.benchmark.result.tracer.events = Array.from({ length: 1000 }, () => ({ ...structuredClone(traceEvent), name: 'x'.repeat(2000), args: { ...traceEvent.args, command: 'must not be retained' } }));
  state.benchmark.result.profiler.metrics.kernels = Array.from({ length: 100 }, () => ({ kernelName: 'k'.repeat(2000), metrics: Array.from({ length: 100 }, () => ({ name: 'm'.repeat(2000), value: null, unit: 'u'.repeat(2000), displayValue: 'v'.repeat(2000), sourceFile: 'p'.repeat(2000) })) }));
  const before = structuredClone(state);
  const feedback = buildRoundDiagnosticFacts(state);
  assert.ok(JSON.stringify(feedback).length <= DIAGNOSTIC_FEEDBACK_LIMITS.chars);
  assert.equal(feedback.truncated, true);
  assert.ok(feedback.tracer.omittedEvents >= 992);
  assert.equal(feedback.tracer.diagnosticContext.reportHashes[0].sha256, 'a'.repeat(64));
  assert.doesNotMatch(JSON.stringify(feedback), /must not be retained/);
  assert.deepEqual(state, before);
  domain.resetMissionRunState(state, 'next');
  delete state.iterationStats.roundFacts.diagnostics;
  delete state.runHistory[0].roundFacts.diagnostics;
  domain.resetMissionRunState(state, 'legacy replay');
  assert.equal(Object.hasOwn(state.iterationStats.roundFacts, 'diagnostics'), false);
});

test('analysis requests admit only bounded proposals from the fixed tool and metric vocabulary', () => {
  const request = { tools: ['profiler'], reason: 'Confirm MMA utilization', metrics: ['AP MMA Duty ratio'] };
  assert.deepEqual(normalizeAnalysisRequest(request), request);
  assert.notEqual(normalizeAnalysisRequest(request), request);
  assert.deepEqual(normalizeAnalysisRequest({ tools: ['tracer'], reason: 'Inspect launches' }), { tools: ['tracer'], reason: 'Inspect launches' });
  for (const invalid of [null, {}, { ...request, command: 'bash' }, { ...request, tools: ['shell'] }, { ...request, metrics: ['all'] }, { ...request, tools: ['tracer'] }, { ...request, reason: '' }, { ...request, reason: 'x'.repeat(601) }, { ...request, metrics: 'Total Cycles' }]) assert.equal(normalizeAnalysisRequest(invalid), null);
});


test('structured analysis proposal survives the real provider parser and workspace Diff admission', () => {
  const analysisRequest = { tools: ['profiler'], reason: 'Check MMA usage', metrics: ['AP MMA Duty ratio'] };
  const candidate = { id: 'c1', title: 'Change tile', files: ['run.py'], analysisRequest };
  const parsed = parseAgentResult([{ item: { type: 'agent_message', text: JSON.stringify({ candidates: [candidate], recommendedCandidate: 'c1' }) } }]);
  assert.deepEqual(parsed.candidates[0].analysisRequest, analysisRequest);
  const admitted = inspectCandidateDiff({ agentResult: parsed,
    manifest: { dirty: true, diff: 'actual patch', digest: 'sha256:new', changedFiles: ['run.py'] },
    provider: { slug: 'codex', name: 'Codex' }, runId: 'source-run' });
  assert.equal(admitted.candidateValidation.passed, true);
  assert.deepEqual(admitted.verifiedCandidates[0].analysisRequest, analysisRequest);
  const bad = parseAgentResult([{ item: { type: 'agent_message', text: JSON.stringify({ candidates: [{ ...candidate, analysisRequest: { ...analysisRequest, command: 'arbitrary' } }] }) } }]);
  assert.equal(Object.hasOwn(bad.candidates[0], 'analysisRequest'), false);
  const freeText = parseAgentResult([{ item: { type: 'agent_message', text: 'Please run profiler on the next candidate' } }]);
  assert.equal(freeText.candidates.length, 0);
});


test('baseline diagnostics require source identity and producer-verified paired warm-state evidence', () => {
  const state = stateFor();
  const tool = state.benchmark.result.profiler;
  const range = { status: 'api_range_observed', mechanism: 'mcprofiler-custom-runtime-api', warmupCalls: 5,
    sampleCalls: 5, startedAfterWarmup: true, stoppedAfterSynchronization: true, apiReturnCodes: { start: 0, stop: 0 },
    receiptHash: 'sha256:' + 'b'.repeat(64) };
  Object.assign(tool, { comparisonUsable: true, collectionScope: 'paired' });
  Object.assign(tool.diagnosticContext, { role: 'candidate', executedSourceDigest: context.candidateSourceDigest,
    inputFingerprint: 'sha256:inputs', phaseEvidence: range, warmStateVerified: true, collectionScope: 'paired' });
  tool.baseline = structuredClone(tool);
  Object.assign(tool.baseline.diagnosticContext, { role: 'baseline', executedSourceDigest: context.oracleDigest });
  tool.baseline.metrics.kernels[0].kernelName = 'library_gemm';
  const good = buildRoundDiagnosticFacts(state).profiler;
  assert.equal(good.comparisonUsable, true);
  assert.equal(good.baseline.kernels[0].kernelName, 'library_gemm');
  assert.equal(good.warmupRangeObserved, true);
  assert.equal(good.evidenceEligible, false);
  for (const mutate of [
    value => { delete value.comparisonUsable; },
    value => { value.baseline.comparisonUsable = false; },
    value => { value.collectionScope = 'candidate_only'; },
    value => { value.baseline.diagnosticContext.collectionScope = 'candidate_only'; },
    value => { delete value.diagnosticContext.warmStateVerified; },
    value => { value.baseline.diagnosticContext.warmStateVerified = false; },
    value => { value.baseline.diagnosticContext.phaseEvidence.receiptHash = 'sha256:' + 'c'.repeat(64); },
    value => { delete value.diagnosticContext.phaseEvidence.receiptHash; },
  ]) {
    const broken = structuredClone(state);
    mutate(broken.benchmark.result.profiler);
    const actual = buildRoundDiagnosticFacts(broken).profiler;
    assert.equal(actual.comparisonUsable, false, 'API success alone must not promote paired counters');
    assert.equal(actual.warmupRangeObserved, true, 'API observation remains a separate fact');
    assert.equal(actual.baseline.usableForOptimization, true, 'single-role counters remain advisory');
  }
  for (const [key, bad] of [['role', 'candidate'], ['executedSourceDigest', context.candidateSourceDigest],
    ['inputFingerprint', 'foreign'], ['oracleDigest', 'foreign'], ['profile', 'small']]) {
    const broken = structuredClone(state);
    broken.benchmark.result.profiler.baseline.diagnosticContext[key] = bad;
    const actual = buildRoundDiagnosticFacts(broken).profiler;
    assert.equal(actual.comparisonUsable, false, key);
    assert.equal(actual.baseline.usableForOptimization, false, key);
    assert.deepEqual(actual.baseline.kernels, [], key);
  }
  tool.baseline.diagnosticContext.phaseEvidence.status = 'unknown';
  const wholeProcess = buildRoundDiagnosticFacts(state).profiler;
  assert.equal(wholeProcess.comparisonUsable, false);
  assert.equal(wholeProcess.baseline.usableForOptimization, true, 'raw bound advice remains available without a warmup range claim');
  tool.baseline.binding.runId = 'other-run';
  assert.deepEqual(buildRoundDiagnosticFacts(state).profiler.baseline.kernels, []);
});

test('ABBA observations remain separate from graded measurements and reject foreign, failed or unreleased evidence', () => {
  const state = stateFor(), result = state.benchmark.result;
  result.environment = { liveHardware: true };
  result.measurementBinding = { candidateSourceDigest: context.candidateSourceDigest, oracleDigest: context.oracleDigest, binding };
  result.measurementAudit = { schemaVersion: 'operator-studio.measurement-audit/v1', status: 'completed', attempted: true,
    advisoryOnly: true, publishable: false, binding: structuredClone(binding), candidateSourceDigest: context.candidateSourceDigest,
    oracleDigest: context.oracleDigest, profile: 'primary', order: ['baseline', 'candidate', 'candidate', 'baseline'],
    segments: ['baseline', 'candidate', 'candidate', 'baseline'].map((role, index) => ({ index, role, p50Us: 10 + index,
      p95Us: 20 + index, samples: 200, warmup: 50, settled: true, settlements: 2 })),
    comparison: { referenceRepeatChangePct: 30, candidateRepeatChangePct: 9.09, firstPairSpeedup: 10 / 11, lastPairSpeedup: 13 / 12 },
    taskInputsDigest: 'sha256:frozen-inputs', inputScope: 'one Oracle-owned input object reused across all four segments',
    inputs: [{ name: 'inputs.a', shape: [1024, 1024], dtype: 'torch.float16', device: 'cuda:0' }],
    settings: { warmup: 50, repeats: 200, settleTolerance: 0.05, maxSettlements: 5 },
    resourceRelease: { confirmed: true } };
  const before = structuredClone(result.benchmark);
  const good = buildRoundDiagnosticFacts(state).measurementAudit;
  assert.equal(good.usableForOptimization, true);
  assert.equal(good.segments.length, 4);
  assert.equal(good.taskInputsDigest, 'sha256:frozen-inputs');
  assert.equal(good.settings.repeats, 200);
  assert.deepEqual(good.inputs[0].shape, [1024, 1024]);
  assert.equal(good.comparison.referenceRepeatChangePct, 30);
  assert.deepEqual(result.benchmark, before);
  for (const mutate of [a => a.binding.runId = 'other', a => a.candidateSourceDigest = 'other',
    a => a.resourceRelease.confirmed = false, a => a.status = 'failed', a => a.simulated = true,
    a => a.segments.reverse(), a => a.segments[0].p50Us = null]) {
    const bad = structuredClone(state); mutate(bad.benchmark.result.measurementAudit);
    const feedback = buildRoundDiagnosticFacts(bad).measurementAudit;
    assert.equal(feedback.usableForOptimization, false);
    assert.deepEqual(feedback.segments, []);
    assert.deepEqual(bad.benchmark.result.benchmark, before);
  }
});


test('four diagnostic envelopes respect the aggregate cap with maximal bounded context', () => {
  const state = stateFor(), huge = 'x'.repeat(4000);
  for (const kind of ['tracer', 'profiler']) {
    const tool = state.benchmark.result[kind];
    Object.assign(tool.diagnosticContext, { role: 'candidate', executedSourceDigest: context.candidateSourceDigest,
      inputFingerprint: 'sha256:inputs', toolVersion: huge, planReason: huge, eventScope: huge,
      phaseVerificationScope: huge, hardware: { vendor: huge, deviceName: huge,
        versions: Object.fromEntries(['python','torch','maca','driver','triton','compiler'].map(key => [key, huge])),
        runnerDigest: huge, fixedEngineDigest: huge },
      kernelSelection: { policy: huge, attribution: huge, names: Array(8).fill(huge) },
      phaseEvidence: { status: huge, mechanism: huge, limitationCode: huge, receiptHash: huge,
        apiWitness: { libraryPath: huge, headerPath: huge, headerSha256: huge, abi: huge } },
      inputs: Array.from({length:8}, () => ({ name: huge, dtype: huge, shape: Array(8).fill(1) })),
      reportHashes: Array.from({length:8}, () => ({ path: huge, sha256: huge })) });
    tool.diagnostics = Array(4).fill(huge); tool.error = huge; tool.code = huge;
    tool.baseline = structuredClone(tool);
    Object.assign(tool.baseline.diagnosticContext, { role: 'baseline', executedSourceDigest: context.oracleDigest });
  }
  const before = structuredClone(state);
  const feedback = buildRoundDiagnosticFacts(state);
  assert.ok(JSON.stringify(feedback).length <= DIAGNOSTIC_FEEDBACK_LIMITS.chars);
  assert.equal(feedback.truncated, true);
  assert.deepEqual(state, before);
});


// Actual paid RMSNorm trace shape: six input/setup dispatches precede ten
// _rms_norm_fwd_kernel dispatches. The former first-two summary kept only setup.
test('paid RMSNorm workload survives feedback, JSON restore, bounded history and real prompt rendering', () => {
  const state = stateFor(), tracer = state.benchmark.result.tracer;
  state.benchmark.semanticBinding = { semanticDigest: binding.semanticDigest };
  state.benchmark.result.measurementBinding = { candidateSourceDigest: context.candidateSourceDigest, oracleDigest: context.oracleDigest, binding: structuredClone(binding) };
  const setup = { ...structuredClone(traceEvent), name: 'void at::native::vectorized_elementwise_kernel<4, setup>',
    args: { block: { x: 256, y: 1, z: 1 }, grid: { x: 1, y: 1, z: 1 }, mem: { registers_per_thread: 16 } } };
  const workload = { ...structuredClone(traceEvent), name: '_rms_norm_fwd_kernel', ts: 1791952345097410048, dur: 13824,
    sourceFile: 'candidate-110158.json', args: { block: { x: 256, y: 1, z: 1 }, grid: { x: 512, y: 1, z: 1 },
      mem: { dynamic_shared: 16, private_per_thread: 0, private_total: 0, registers_per_thread: 64, static_shared: 0 },
      'mtreg_occupancy(%)': 12, shared_memeory_occupancy: 0, max_block_size: 512, device_id: 0, dispatch_id: 0 } };
  tracer.events = [...Array.from({ length: 6 }, () => structuredClone(setup)),
    ...Array.from({ length: 10 }, () => structuredClone(workload))];
  Object.assign(tracer.diagnosticContext, { role: 'candidate', executedSourceDigest: context.candidateSourceDigest,
    inputFingerprint: 'sha256:inputs', kernelSelection: { policy: 'at-least-10-dispatches-in-10-call-workload',
      names: ['_rms_norm_fwd_kernel'], attribution: 'frequency-heuristic-not-exclusive-candidate-attribution' } });
  state.benchmark.result.profiler.status = 'failed';
  state.benchmark.result.profiler.code = 'METAX_DIAGNOSTIC_REPORT_MISMATCH';
  const before = structuredClone(state), feedback = buildRoundDiagnosticFacts(state);
  assert.equal(feedback.tracer.eventCount, 16);
  const coverage = feedback.tracer.eventCoverage;
  assert.equal(coverage.status, 'complete');
  assert.equal(coverage.totalEvents, 16);
  assert.equal(coverage.validScannedEvents, 16);
  assert.equal(coverage.matchedEvents, 10);
  assert.equal(coverage.fullArrayMatchedEvents, 10);
  assert.equal(coverage.matchCoverageComplete, true);
  assert.equal(coverage.aggregates.find(group => group.workloadMatch).recordedEventCount, 10);
  assert.equal(coverage.aggregatedEvents, 16);
  assert.equal(coverage.omittedAggregateEvents, 0);
  assert.equal(coverage.displayedEvents, 8);
  assert.equal(coverage.displayedMatchedEvents, 8);
  assert.equal(coverage.omittedMatchedDisplayEvents, 2);
  assert.equal(coverage.logicalInvocationCount, null);
  assert.equal(coverage.exclusiveAttribution, false);
  assert.equal(feedback.tracer.events[0].name, '_rms_norm_fwd_kernel');
  assert.equal(feedback.tracer.events[0].args.mem.registers_per_thread, 64);
  assert.equal(feedback.tracer.events[0].timeUnit, 'unknown');
  assert.equal(feedback.tracer.comparisonUsable, false);
  assert.equal(feedback.profiler.usableForOptimization, false);
  assert.deepEqual(state, before);
  domain.resetMissionRunState(state, 'Use actual workload observation');
  const restored = JSON.parse(JSON.stringify(state));
  const facts = selectRoundFactsForPrompt(restored, restored.missions[0]);
  assert.equal(facts.diagnostics.tracer.events[0].name, '_rms_norm_fwd_kernel');
  const historical = facts.history.rounds[0].diagnostics.tracer;
  assert.ok(historical.events.length <= 2);
  assert.equal(historical.eventCoverage.matchedEvents, 10);
  assert.equal(historical.eventCoverage.fullArrayMatchedEvents, 10);
  assert.equal(historical.eventCoverage.displayScope, 'current_projection');
  assert.equal(historical.eventCoverage.displayedEvents, 2);
  assert.equal(historical.eventCoverage.displayedMatchedEvents, 2);
  assert.equal(historical.eventCoverage.omittedMatchedDisplayEvents, 8);
  assert.equal(historical.omittedEvents, 14);
  assert.equal(historical.events[0].name, '_rms_norm_fwd_kernel');
  assert.equal(historical.events[0].args.mem.registers_per_thread, 64);
  assert.equal(historical.events[0].timeUnit, 'unknown');
  assert.equal(historical.comparisonUsable, false);
  const prompt = buildCandidateGenerationPrompt({ mission: { ...restored.missions[0], iterationContext: facts },
    goal: 'Optimize RMSNorm', workspace: '/workspace' });
  assert.ok(prompt.includes(JSON.stringify(facts, null, 2)));
  assert.match(prompt, /"registers_per_thread": 64/);
  assert.match(prompt, /timeUnit=unknown/);
  const archived = JSON.stringify(state.runHistory[0]);
  historical.events[0].args.mem.registers_per_thread = 0;
  assert.equal(JSON.stringify(state.runHistory[0]), archived);
});

test('exact full-name witnesses avoid truncated-prefix matches and foreign source priorities', () => {
  const state = stateFor(), tracer = state.benchmark.result.tracer;
  const prefix = 'k'.repeat(240), wanted = prefix + '_candidate', other = prefix + '_setup';
  tracer.events = [{ ...structuredClone(traceEvent), name: other }, { ...structuredClone(traceEvent), name: wanted }];
  Object.assign(tracer.diagnosticContext, { role: 'candidate', executedSourceDigest: context.candidateSourceDigest,
    inputFingerprint: 'sha256:inputs', kernelSelection: { names: [wanted], policy: 'observed-names', attribution: 'hint' } });
  const tool = buildRoundDiagnosticFacts(state).tracer;
  assert.equal(tool.events[0].name, prefix);
  const wantedDigest = 'sha256:' + createHash('sha256').update(wanted).digest('hex');
  assert.equal(tool.events[0].nameDigest, wantedDigest);
  assert.equal(selectBoundDiagnosticSamples({ ...tool, events: [...tool.events].reverse() }, 'tracer', 1)[0].nameDigest, wantedDigest);
  const foreign = structuredClone(tool);
  foreign.diagnosticContext.executedSourceDigest = 'foreign';
  foreign.events.reverse();
  assert.equal(selectBoundDiagnosticSamples(foreign, 'tracer', 1)[0].nameDigest, foreign.events[0].nameDigest);
});

test('size cap removes metadata before the last exactly bound workload sample', () => {
  const state = stateFor(), tracer = state.benchmark.result.tracer;
  Object.assign(tracer.diagnosticContext, { role: 'candidate', executedSourceDigest: context.candidateSourceDigest, inputFingerprint: 'sha256:inputs' });
  for (const tool of [tracer, state.benchmark.result.profiler]) {
    tool.diagnosticContext.reportHashes = Array.from({ length: 8 }, (_, i) => ({ path: String(i) + 'p'.repeat(1000), sha256: 'a'.repeat(64) }));
    tool.diagnosticContext.inputs = Array.from({ length: 8 }, () => ({ name: 'input'.repeat(100), shape: Array(8).fill(2048), dtype: 'dtype'.repeat(100) }));
    tool.diagnostics = Array(4).fill('message'.repeat(100));
  }
  tracer.baseline = structuredClone(tracer);
  Object.assign(tracer.baseline.diagnosticContext, { role: 'baseline', executedSourceDigest: context.oracleDigest });
  state.benchmark.result.profiler.baseline = structuredClone(state.benchmark.result.profiler);
  Object.assign(state.benchmark.result.profiler.diagnosticContext, { role: 'candidate', executedSourceDigest: context.candidateSourceDigest, inputFingerprint: 'sha256:inputs' });
  Object.assign(state.benchmark.result.profiler.baseline.diagnosticContext, { role: 'baseline', executedSourceDigest: context.oracleDigest, inputFingerprint: 'sha256:inputs' });
  const feedback = buildRoundDiagnosticFacts(state);
  assert.equal(feedback.truncated, true);
  assert.ok(JSON.stringify(feedback).length <= DIAGNOSTIC_FEEDBACK_LIMITS.chars);
  assert.equal(feedback.tracer.events[0]?.name, '_gemm_kernel');
  const coverage = feedback.tracer.eventCoverage;
  assert.equal(coverage.matchedEvents, 12);
  assert.equal(coverage.displayedEvents, feedback.tracer.events.length);
  assert.equal(coverage.omittedMatchedDisplayEvents, 12 - feedback.tracer.events.length);
  assert.equal(coverage.aggregatedEvents + coverage.omittedAggregateEvents, 12);
  assert.ok(coverage.rawReferences.retainedHashedReports >= 1);
  assert.equal(feedback.profiler.kernels[0]?.kernelName, '_gemm_kernel');
});

test('typed unsupported selector retains a bound complete identity, never metrics or comparison authority', () => {
  const state = stateFor(), tool = state.benchmark.result.profiler;
  Object.assign(tool.diagnosticContext, { role: 'candidate', executedSourceDigest: context.candidateSourceDigest, inputFingerprint: 'sha256:inputs' });
  const identity = { schemaVersion: 'operator-studio.profiler-selector-failure/v1', toolVersion: tool.diagnosticContext.toolVersion,
    selectorProtocol: 'literal-argv-no-comma-escaping', selectorDigest: 'sha256:' + 'f'.repeat(64),
    deviceIdentity: { vendor: 'metax', deviceIndex: 0, deviceName: 'MetaX C500', driver: '3.8.30', maca: '3.7.1.5' },
    unsupportedKernelNames: ['void at::native::kernel<float, float>'] };
  Object.assign(tool, { status: 'not_supported', source: 'unavailable', simulated: false, attempted: false, code: 'METAX_PROFILER_SELECTOR_UNSUPPORTED',
    selectorFailureIdentity: identity, failureClassification: 'structural', retryable: false,
    retryCondition: 'selector_protocol_or_tool_version_changed', collectionScope: 'candidate_only' });
  delete tool.diagnosticContext.inputFingerprint;
  tool.diagnosticContext.selectorCapability = { protocol: identity.selectorProtocol, toolVersion: identity.toolVersion,
    selectorDigest: identity.selectorDigest, status: 'unsupported', scope: 'candidate' };
  const feedback = buildRoundDiagnosticFacts(state).profiler;
  assert.deepEqual(feedback.selectorFailureIdentity, identity);
  assert.equal(feedback.failureClassification, 'structural');
  assert.equal(feedback.retryable, false);
  assert.equal(feedback.usableForOptimization, false);
  assert.equal(feedback.comparisonUsable, false);
  assert.deepEqual(feedback.kernels, []);
  for (const mutate of [x => { x.status = 'failed'; x.code = 'METAX_DIAGNOSTIC_TIMEOUT'; },
    x => { x.binding.runId = 'foreign'; }, x => { x.selectorFailureIdentity.toolVersion = 'changed'; },
    x => { x.selectorFailureIdentity.deviceIdentity.driver = 'changed'; }, x => { x.simulated = true; }, x => { x.attempted = true; }]) {
    const broken = structuredClone(state); mutate(broken.benchmark.result.profiler);
    assert.equal(buildRoundDiagnosticFacts(broken).profiler.selectorFailureIdentity, null);
  }
});


test('candidate-only profile keeps unsupported baseline separate through the round archive and prompt', () => {
  const state = stateFor(), tool = state.benchmark.result.profiler;
  state.benchmark.semanticBinding = { semanticDigest: binding.semanticDigest };
  state.benchmark.result.measurementBinding = { candidateSourceDigest: context.candidateSourceDigest, oracleDigest: context.oracleDigest, binding: structuredClone(binding) };
  Object.assign(tool.diagnosticContext, { role: 'candidate', executedSourceDigest: context.candidateSourceDigest,
    inputFingerprint: 'sha256:inputs', collectionScope: 'candidate_only' });
  tool.collectionScope = 'candidate_only';
  tool.baseline = structuredClone(tool);
  const identity = { schemaVersion: 'operator-studio.profiler-selector-failure/v1', toolVersion: tool.diagnosticContext.toolVersion,
    selectorProtocol: 'literal-argv-no-comma-escaping', selectorDigest: 'sha256:' + 'a'.repeat(64),
    deviceIdentity: { vendor: 'metax', deviceIndex: 0, deviceName: 'MetaX C500', driver: '3.8.30', maca: '3.7.1.5' },
    unsupportedKernelNames: ['void at::native::kernel<float, float>'] };
  Object.assign(tool.baseline, { status: 'not_supported', source: 'unavailable', simulated: false, attempted: false,
    code: 'METAX_PROFILER_SELECTOR_UNSUPPORTED', selectorFailureIdentity: identity,
    failureClassification: 'structural', retryable: false, retryCondition: 'selector_protocol_or_tool_version_changed' });
  Object.assign(tool.baseline.diagnosticContext, { role: 'baseline', executedSourceDigest: context.oracleDigest,
    selectorCapability: { protocol: identity.selectorProtocol, toolVersion: identity.toolVersion,
      selectorDigest: identity.selectorDigest, status: 'unsupported', scope: 'baseline' } });
  delete tool.baseline.diagnosticContext.inputFingerprint;
  tool.diagnosticContext.unsupportedBaseline = { code: tool.baseline.code,
    explanation: 'Installed literal selector protocol cannot preserve this full baseline kernel name.', selectorFailureIdentity: identity };
  const feedback = buildRoundDiagnosticFacts(state).profiler;
  assert.equal(feedback.usableForOptimization, true);
  assert.equal(feedback.collectionScope, 'candidate_only');
  assert.equal(feedback.failureClassification, null);
  assert.equal(feedback.selectorFailureIdentity, null);
  assert.equal(feedback.comparisonUsable, false);
  assert.deepEqual(feedback.baseline.selectorFailureIdentity, identity);
  assert.equal(feedback.baseline.diagnosticContext.inputFingerprint, null, 'unstarted preflight has no measured input fingerprint');
  assert.equal(feedback.baseline.usableForOptimization, false);
  assert.deepEqual(feedback.baseline.kernels, []);
  domain.resetMissionRunState(state, 'Read scoped profiler observation');
  const restored = JSON.parse(JSON.stringify(state));
  const facts = selectRoundFactsForPrompt(restored, restored.missions[0]);
  assert.deepEqual(facts.history.rounds[0].diagnostics.profiler.baseline.selectorFailureIdentity, identity);
  const prompt = buildCandidateGenerationPrompt({ mission: { ...restored.missions[0], iterationContext: facts }, goal: 'continue', workspace: '/workspace' });
  assert.ok(prompt.includes(JSON.stringify(facts, null, 2)));
  assert.match(prompt, /METAX_PROFILER_SELECTOR_UNSUPPORTED/);
  assert.match(prompt, /candidate_only/);
});


const sourceBoundTracerState = () => {
  const state = stateFor();
  Object.assign(state.benchmark.result.tracer.diagnosticContext, { role: 'candidate',
    executedSourceDigest: context.candidateSourceDigest, inputFingerprint: 'sha256:inputs' });
  return state;
};

test('event coverage aggregates all validated rows before group/display limits and retains raw references', () => {
  const state = sourceBoundTracerState(), tracer = state.benchmark.result.tracer;
  tracer.events = [...Array.from({ length: 20 }, (_, i) => ({ ...structuredClone(traceEvent), name: 'activity_' + i })),
    ...Array.from({ length: 3 }, () => structuredClone(traceEvent))];
  const before = structuredClone(state), tool = buildRoundDiagnosticFacts(state).tracer, coverage = tool.eventCoverage;
  assert.equal(coverage.status, 'complete');
  assert.equal(coverage.totalEvents, 23);
  assert.equal(coverage.matchedEvents, 3);
  assert.equal(coverage.unmatchedEvents, 20);
  assert.equal(coverage.distinctNames, 21);
  assert.equal(coverage.aggregates.length, DIAGNOSTIC_FEEDBACK_LIMITS.aggregateGroups);
  assert.equal(coverage.aggregates[0].name, '_gemm_kernel');
  assert.equal(coverage.aggregates[0].recordedEventCount, 3);
  assert.equal(coverage.aggregatedEvents, 10);
  assert.equal(coverage.omittedAggregateEvents, 13);
  assert.equal(coverage.omittedAggregateGroups, 13);
  assert.equal(coverage.aggregationComplete, false);
  assert.equal(coverage.rawReferences.retainedHashedReports, 1);
  assert.equal(coverage.rawReferences.authority, 'declared_artifact_references_not_reread');
  const trimmed = { ...tool, events: tool.events.slice(0, 1) }, copy = syncDiagnosticEventCoverage(trimmed);
  assert.notEqual(copy, trimmed);
  assert.equal(copy.eventCoverage.matchedEvents, 3);
  assert.equal(copy.eventCoverage.displayedEvents, 1);
  assert.equal(copy.eventCoverage.omittedMatchedDisplayEvents, 2);
  copy.events[0].args.mem.registers_per_thread = 0;
  assert.equal(tool.events[0].args.mem.registers_per_thread, 106);
  assert.deepEqual(state, before);
});

test('scan cap reports only validated-prefix matches and never extrapolates raw-array totals', () => {
  const state = sourceBoundTracerState(), tracer = state.benchmark.result.tracer;
  tracer.events = [...Array.from({ length: DIAGNOSTIC_FEEDBACK_LIMITS.coverageEvents },
    () => ({ ...structuredClone(traceEvent), name: 'other_activity' })), structuredClone(traceEvent)];
  const tool = buildRoundDiagnosticFacts(state).tracer, coverage = tool.eventCoverage;
  assert.equal(tool.eventCount, 4097);
  assert.equal(coverage.status, 'partial');
  assert.equal(coverage.countsScope, 'validated_scanned_prefix');
  assert.equal(coverage.scannedEvents, 4096);
  assert.equal(coverage.omittedScanEvents, 1);
  assert.equal(coverage.matchedEvents, 0);
  assert.equal(coverage.fullArrayMatchedEvents, null);
  assert.equal(coverage.matchCoverageComplete, false);
  assert.equal(coverage.omittedMatchedDisplayEvents, null);
  assert.equal(coverage.aggregationComplete, false);
  assert.ok(tool.events.every(row => row.name === 'other_activity'));
  assert.equal(tool.omittedEvents, 4097 - tool.events.length);
});

test('malformed rows and forged event claims cannot create complete coverage or observed-name matches', () => {
  const state = sourceBoundTracerState(), tracer = state.benchmark.result.tracer;
  const digest = 'sha256:' + createHash('sha256').update(traceEvent.name).digest('hex');
  tracer.events = [{ ...structuredClone(traceEvent), name: 'other', nameDigest: digest, workloadMatch: true },
    { ...structuredClone(traceEvent), nameDigest: 'sha256:forged', workloadMatch: false },
    { ...structuredClone(traceEvent), ts: NaN }, { ...structuredClone(traceEvent), dur: -1 },
    { ...structuredClone(traceEvent), name: 'x'.repeat(2049) }];
  const tool = buildRoundDiagnosticFacts(state).tracer, coverage = tool.eventCoverage;
  assert.equal(coverage.status, 'partial');
  assert.equal(coverage.validScannedEvents, 2);
  assert.equal(coverage.invalidScannedEvents, 3);
  assert.equal(coverage.matchedEvents, 1);
  assert.equal(coverage.unmatchedEvents, 1);
  assert.equal(coverage.fullArrayMatchedEvents, null);
  assert.equal(tool.events[0].name, traceEvent.name);
  assert.equal(tool.events[0].nameDigest, digest);
  assert.equal(tool.events[1].workloadMatch, false);
  assert.equal(tool.events[0].timeUnit, 'unknown');
  assert.equal(coverage.logicalInvocationCount, null);
});

test('full-name coverage rejects a truncated-prefix collision and unknown source/selector claims', () => {
  const state = sourceBoundTracerState(), tracer = state.benchmark.result.tracer;
  const prefix = 'k'.repeat(240), wanted = prefix + '_candidate';
  tracer.diagnosticContext.kernelSelection.names = [wanted];
  tracer.events = [{ ...structuredClone(traceEvent), name: prefix }, { ...structuredClone(traceEvent), name: wanted }];
  const coverage = buildRoundDiagnosticFacts(state).tracer.eventCoverage;
  assert.equal(coverage.matchedEvents, 1);
  assert.equal(coverage.unmatchedEvents, 1);
  tracer.diagnosticContext.kernelSelection.names = Array(9).fill(wanted);
  const unknownSelector = buildRoundDiagnosticFacts(state).tracer.eventCoverage;
  assert.equal(unknownSelector.status, 'complete');
  assert.equal(unknownSelector.workloadMatchBasis, 'unknown');
  assert.equal(unknownSelector.matchedEvents, null);
  assert.equal(unknownSelector.fullArrayMatchedEvents, null);
  tracer.diagnosticContext.executedSourceDigest = 'foreign';
  const unknownSource = buildRoundDiagnosticFacts(state).tracer.eventCoverage;
  assert.equal(unknownSource.status, 'unknown');
  assert.equal(unknownSource.totalEvents, null);
  assert.equal(unknownSource.matchedEvents, null);
  assert.deepEqual(unknownSource.aggregates, []);
});

test('all five identity conflicts and mismatched baseline inputs hide new coverage and raw references', () => {
  for (const key of Object.keys(binding)) {
    const state = sourceBoundTracerState(), tracer = state.benchmark.result.tracer;
    tracer.binding[key] = 'foreign';
    const tool = buildRoundDiagnosticFacts(state).tracer;
    assert.equal(tool.eventCoverage.status, 'unknown', key);
    assert.equal(tool.eventCoverage.totalEvents, null, key);
    assert.equal(tool.eventCoverage.matchedEvents, null, key);
    assert.deepEqual(tool.eventCoverage.aggregates, [], key);
    assert.equal(tool.eventCoverage.rawReferences.retainedReports, 0, key);
    assert.deepEqual(tool.events, [], key);
  }
  const state = sourceBoundTracerState(), tracer = state.benchmark.result.tracer;
  tracer.baseline = structuredClone(tracer);
  Object.assign(tracer.baseline.diagnosticContext, { role: 'baseline', executedSourceDigest: context.oracleDigest,
    inputFingerprint: 'different-input' });
  const tool = buildRoundDiagnosticFacts(state).tracer;
  assert.equal(tool.eventCoverage.matchedEvents, 12);
  assert.equal(tool.baseline.eventCoverage.totalEvents, null);
  assert.equal(tool.baseline.eventCoverage.rawReferences.retainedReports, 0);
  assert.equal(tool.comparisonUsable, false);
});


test('lossless decimal timestamps survive live/history projection; rounded legacy numbers stay unknown', () => {
  const state = sourceBoundTracerState(), tracer = state.benchmark.result.tracer;
  tracer.diagnosticContext.integerEncoding = 'safe-number-or-decimal-string';
  tracer.events = [{ ...structuredClone(traceEvent), ts: '1791796831884360299', dur: '9007199254740993' },
    { ...structuredClone(traceEvent), ts: -9007199254740991, dur: 0 }, structuredClone(traceEvent)];
  const tool = buildRoundDiagnosticFacts(state).tracer;
  assert.equal(tool.events[0].ts, '1791796831884360299');
  assert.equal(tool.events[0].dur, '9007199254740993');
  assert.equal(tool.events[0].timeUnit, 'unknown');
  assert.equal(tool.events[1].ts, -9007199254740991);
  assert.equal(tool.events[2].ts, null);
  assert.equal(tool.events[2].precisionLimitation, 'unsafe_numeric_integer_not_recoverable');
  assert.equal(tool.events[2].args.mem.registers_per_thread, 106);
  assert.equal(tool.eventCoverage.validScannedEvents, 3);
  assert.equal(tool.diagnosticContext.integerEncoding, 'safe-number-or-decimal-string');
  assert.deepEqual(JSON.parse(JSON.stringify(tool.events)), tool.events);
  domain.resetMissionRunState(state, 'lossless timestamp history');
  const history = selectRoundFactsForPrompt(JSON.parse(JSON.stringify(state)), state.missions[0]);
  assert.equal(history.diagnostics.tracer.events[0].ts, '1791796831884360299');
});

test('verified source/report-bound sample rows outrank tuning rows without changing full trace coverage', () => {
  const state = sourceBoundTracerState(), tracer = state.benchmark.result.tracer;
  tracer.events = [...Array.from({ length: 12 }, () => ({ ...structuredClone(traceEvent), phase: 'outside-sample' })),
    { ...structuredClone(traceEvent), name: 'sample_helper', ts: '1791796831884360299', phase: 'sample' }];
  tracer.diagnosticContext.warmStateVerified = true;
  tracer.diagnosticContext.phaseEvidence = { status: 'unknown', receiptHash: 'sha256:' + 'b'.repeat(64) };
  tracer.diagnosticContext.tracePhase = { status: 'sample_window_verified', mechanism: 'same-invocation-kernel-markers',
    timeUnit: 'unknown', sourceFile: traceEvent.sourceFile, reportSha256: 'a'.repeat(64),
    receiptHash: 'sha256:' + 'b'.repeat(64), scope: 'marker-bracketed-dispatches-not-exclusive-role-attribution',
    boundary: { start: '1791796831884360001', end: '1791796831884360401' },
    sampleDispatchCount: 1, excludedDispatchCount: 12 };
  const tool = buildRoundDiagnosticFacts(state).tracer;
  assert.equal(tool.events[0].name, 'sample_helper');
  assert.equal(tool.events[0].phase, 'sample');
  assert.equal(tool.events[0].workloadMatch, false, 'sample placement is separate from name selection');
  assert.equal(tool.eventCoverage.totalEvents, 13);
  assert.equal(tool.eventCoverage.matchedEvents, 12);
  assert.equal(tool.diagnosticContext.tracePhase.boundary.start, '1791796831884360001');
  assert.equal(selectBoundDiagnosticSamples(tool, 'tracer', 1)[0].name, 'sample_helper');
  for (const mutate of [
    value => { value.diagnosticContext.tracePhase.status = 'unknown'; },
    value => { value.diagnosticContext.tracePhase.reportSha256 = 'c'.repeat(64); },
    value => { value.diagnosticContext.phaseEvidence.receiptHash = 'sha256:' + 'c'.repeat(64); },
    value => { value.diagnosticContext.warmStateVerified = false; },
    value => { value.events.at(-1).sourceFile = 'foreign.json'; },
  ]) {
    const broken = structuredClone(state);
    mutate(broken.benchmark.result.tracer);
    assert.equal(buildRoundDiagnosticFacts(broken).tracer.events[0].name, '_gemm_kernel');
  }
});


test('valid maximum-length kernel names cannot defeat the total feedback bound', () => {
  const state = sourceBoundTracerState(), names = Array.from({ length: 8 }, (_, i) => 'kernel' + i + 'z'.repeat(2041));
  Object.assign(state.benchmark.result.profiler.diagnosticContext, structuredClone(state.benchmark.result.tracer.diagnosticContext));
  for (const kind of ['tracer', 'profiler']) {
    const tool = state.benchmark.result[kind];
    tool.baseline = structuredClone(tool);
    tool.baseline.diagnosticContext.role = 'baseline';
    tool.baseline.diagnosticContext.executedSourceDigest = context.oracleDigest;
    for (const row of [tool, tool.baseline]) {
      const huge = 'x'.repeat(4000);
      Object.assign(row.diagnosticContext, { toolVersion: huge, planReason: huge, eventScope: huge,
        phaseVerificationScope: huge, kernelSelection: { policy: huge, attribution: huge, names },
        inputs: Array.from({ length: 8 }, () => ({ name: huge, dtype: huge, shape: Array(8).fill(1) })) });
      if (kind === 'tracer') row.events.forEach(event => { event.name = names[0]; });
      else row.metrics.kernels.forEach(kernel => { kernel.kernelName = names[0]; });
      row.code = huge; row.error = huge; row.diagnostics = Array(4).fill(huge);
    }
  }
  const result = buildRoundDiagnosticFacts(state);
  assert.equal(result.truncated, true);
  assert.ok(JSON.stringify(result).length <= DIAGNOSTIC_FEEDBACK_LIMITS.chars);
  for (const tool of [result.tracer, result.tracer.baseline, result.profiler, result.profiler.baseline]) {
    assert.equal((tool.events || tool.kernels).length, 1);
    assert.ok(tool.diagnosticContext.kernelSelection.names.length <= 8);
    if (tool.diagnosticContext.kernelSelection.namesTruncated)
      assert.equal(tool.diagnosticContext.kernelSelection.names.length + tool.diagnosticContext.kernelSelection.omittedNames, 8);
  }
});

test('optional profiler roles preserve omission and source-bound costs remain advisory', () => {
  const request = { tools:['profiler'], reason:'Test candidate work', metrics:['Total Cycles'] };
  assert.deepEqual(normalizeAnalysisRequest(request), request);
  for (const role of ['candidate','paired']) assert.deepEqual(normalizeAnalysisRequest({...request,role}), {...request,role});
  assert.equal(normalizeAnalysisRequest({...request,role:'baseline'}), null);
  assert.equal(normalizeAnalysisRequest({tools:['tracer'],reason:'trace',role:'candidate'}), null);
  assert.deepEqual(normalizeAnalysisRequest({tools:['profiler'],reason:'missing metric'}), {tools:['profiler'],reason:'missing metric'});
  const state = stateFor();
  state.benchmark.diagnosticsPlan = { reason:'profiler_request_missing_metrics: which counter changes the next edit?' };
  state.benchmark.result.tracer.cost = { collectionMs:34000,probeMs:60,totalMs:34060,sharedWith:null };
  let facts = buildRoundDiagnosticFacts(state);
  assert.deepEqual(facts.tracer.cost,state.benchmark.result.tracer.cost);
  assert.deepEqual(facts.profiler.cost,{collectionMs:null,probeMs:null,totalMs:null,sharedWith:null});
  assert.match(facts.planReason,/profiler_request_missing_metrics/);
  state.benchmark.result.tracer.cost.totalMs = 1;
  assert.equal(buildRoundDiagnosticFacts(state).tracer.cost.totalMs,null);
  state.benchmark.result.tracer.binding.taskId='foreign';
  assert.deepEqual(buildRoundDiagnosticFacts(state).tracer.cost,{collectionMs:null,probeMs:null,totalMs:null,sharedWith:null});
  const restored = stateFor(); restored.benchmark.result.tracer.cost={collectionMs:34000,probeMs:60,totalMs:34060,sharedWith:null};
  domain.resetMissionRunState(restored,'retain diagnostic costs');
  assert.equal(selectRoundFactsForPrompt(JSON.parse(JSON.stringify(restored)),restored.missions[0]).diagnostics.tracer.cost.totalMs,34060);
});

test('mock diagnostic costs never become real observed process overhead',()=>{
 for (const mark of [t=>{t.simulated=true},t=>{t.mock=true},t=>{t.provenance={simulated:true}},
   t=>{t.artifacts.mock=true},t=>{t.status='mocked'},t=>{t.source='mock'}]) {
  const state=stateFor();state.benchmark.result.tracer.cost={collectionMs:10,probeMs:2,totalMs:12,sharedWith:null};
  mark(state.benchmark.result.tracer);
  assert.deepEqual(buildRoundDiagnosticFacts(state).tracer.cost,{collectionMs:null,probeMs:null,totalMs:null,sharedWith:null});
 }
});

// Producer-shaped CPU input. It grants no fresh device observation; the retained
// real-run replay is independent of these projection/adversarial checks.
const executionObservationState = () => {
  const state = stateFor(), source = 'sha256:' + 'a'.repeat(64), oracle = 'sha256:' + 'b'.repeat(64);
  const identity = { ...binding, candidateDigest: 'sha256:' + 'c'.repeat(64), semanticDigest: 'sha256:' + 'd'.repeat(64) };
  state.missions[0].semanticSnapshot.digest = identity.semanticDigest;
  state.candidateEvaluations[0].patchDigest = identity.candidateDigest;
  state.benchmark.candidate.digest = identity.candidateDigest;
  Object.assign(state.benchmark, { purpose: 'candidate', resourceRelease: { confirmed: true } });
  const result = state.benchmark.result;
  const packet = { packageDigest: 'sha256:' + '1'.repeat(64), environmentDigest: 'sha256:' + '2'.repeat(64), acceptanceDigest: 'sha256:' + '3'.repeat(64) };
  state.benchmark.executionPackage = structuredClone(packet);
  Object.assign(result, { status: 'completed', publishable: false, correctness: { status: 'passed', passed: true },
    executionPackage: structuredClone(packet), environment: { source: 'local-shared-gpu', hardware: 'nvidia-gpu',
      executionMode: 'gpu', liveHardware: true, publishable: false, targetProbe: { deviceName: 'Observed NVIDIA device', driverVersion: '551.78' },
      executionPackage: structuredClone(packet) },
    measurementBinding: { candidateSourceDigest: source, oracleDigest: oracle, binding: identity } });
  result.benchmark[0].environment = 'local-shared-gpu';
  const file = '/owned/task/run.py';
  const load = { loadId: 'load-2', function: '1184477632', name: '_generic_kernel', binarySha256: 'sha256:' + 'e'.repeat(64),
    binaryBytes: 100704, shared: 49152, registers: 116, spills: 0, scope: 'actual-load-binary-return-and-launch-handle',
    bindings: [{ role: 'candidate', sourceFile: file, kernelSourceSha256: 'sha256:' + 'f'.repeat(64), compiledHash: '4'.repeat(64),
      constants: { ROWS: 1024, COLS: 1024, BLOCK: 128, EXACT: true }, metadata: { hash: '4'.repeat(64), name: '_generic_kernel',
        num_warps: 8, num_stages: 3, num_ctas: 1, maxnreg: null, shared: 49152, cluster_dims: [1, 1, 1],
        target: { backend: 'cuda', arch: 86, warp_size: 32 }, extern_libs: [['private-library', '/host/path']], command: 'not advice' } }] };
  const launch = { loadId: load.loadId, function: load.function, name: load.name, role: 'candidate', profile: 'primary',
    phase: 'sample', ordinal: 1, hostStartNs: 200, hostEndNs: 210, hostSubmitNs: 10 };
  result.executionObservation = { schemaVersion: 'operator-studio.triton-execution-observation/v1', status: 'observed', attempted: true,
    advisoryOnly: true, publishable: false, usableForOptimization: false,
    scope: 'post-measure-calls-only-not-formal-branch-proof', formalBranch: 'unknown', fallbackCache: 'unknown',
    inputContentIdentity: 'unknown; retaining an object does not prove unchanged bytes', profile: 'primary', sourceDigest: source,
    sameLoadedModule: true, samePrimaryInputObject: true, moduleFile: file,
    loadCaptureRestoredBeforeFormalSampling: true, launchHooksDuringFormalSampling: false, jitHookDuringFormalSampling: false,
    formalSamplingRestores: [{ role: 'candidate', restored: true, observerLoadHookActive: false }, { role: 'reference', restored: true, observerLoadHookActive: false }],
    measurementBinding: structuredClone(result.measurementBinding), loadObservationErrors: [], jitInvocationErrors: [],
    loadedKernels: [{ ...structuredClone(load), loadId: 'load-1', function: 'unused-handle', bindings: [] }, load],
    calls: [{ phase: 'post_measure_warmup', ordinal: 0, hostStartNs: 100, hostEndNs: 140, launches: [{ ...launch, phase: 'warmup', ordinal: 0, hostStartNs: 110, hostEndNs: 120 }] },
      { phase: 'post_measure_sample', ordinal: 1, hostStartNs: 180, hostEndNs: 240, launches: [launch] }],
    timing: { deviceKernelTime: null, deviceKernelTimeStatus: 'unknown', overheadSubtraction: false } };
  return state;
};

test('optional compilation advice never displaces existing bounded diagnostics', () => {
  for (const length of [300, 4000]) {
    const state = executionObservationState(), huge = 'x'.repeat(length);
    const measured = state.benchmark.result.measurementBinding;
    for (const kind of ['tracer', 'profiler']) {
      const tool = state.benchmark.result[kind];
      tool.binding = structuredClone(measured.binding);
      Object.assign(tool.diagnosticContext, { role: 'candidate', executedSourceDigest: measured.candidateSourceDigest,
        candidateSourceDigest: measured.candidateSourceDigest, oracleDigest: measured.oracleDigest,
        inputFingerprint: 'sha256:inputs', toolVersion: huge, planReason: huge, eventScope: huge,
        phaseVerificationScope: huge, hardware: { vendor: huge, deviceName: huge,
          versions: Object.fromEntries(['python','torch','maca','driver','triton','compiler'].map(key => [key, huge])),
          runnerDigest: huge, fixedEngineDigest: huge },
        kernelSelection: { policy: huge, attribution: huge, names: Array(8).fill(huge) },
        phaseEvidence: { status: huge, mechanism: huge, limitationCode: huge, receiptHash: huge,
          apiWitness: { libraryPath: huge, headerPath: huge, headerSha256: huge, abi: huge } },
        inputs: Array.from({length:8}, () => ({ name: huge, dtype: huge, shape: Array(8).fill(1) })),
        reportHashes: Array.from({length:8}, () => ({ path: huge, sha256: huge })) });
      tool.diagnostics = Array(4).fill(huge); tool.error = huge; tool.code = huge;
      tool.baseline = structuredClone(tool);
      Object.assign(tool.baseline.diagnosticContext, { role: 'baseline', executedSourceDigest: measured.oracleDigest });
    }
    const before = structuredClone(state), without = structuredClone(state);
    delete without.benchmark.result.executionObservation;
    const old = buildRoundDiagnosticFacts(without), current = buildRoundDiagnosticFacts(state);
    const { executionObservation, ...established } = current;
    assert.deepEqual({ ...established, truncated: old.truncated }, old);
    assert.ok(JSON.stringify(current).length <= DIAGNOSTIC_FEEDBACK_LIMITS.chars);
    assert.deepEqual(state, before);
  }
});

test('post-measure resource literals reach only a bound advisory projection, with original source and configuration', () => {
  const state = executionObservationState(), before = structuredClone(state);
  const feedback = buildRoundDiagnosticFacts(state), observation = feedback.executionObservation;
  assert.equal(observation.bound, true);
  assert.equal(observation.usableForHypothesis, true);
  assert.equal(observation.usableForOptimization, false);
  assert.equal(observation.advisoryOnly, true);
  assert.equal(observation.publishable, false);
  assert.deepEqual(observation.binding, state.benchmark.result.measurementBinding.binding);
  assert.equal(observation.environmentDigest, state.benchmark.executionPackage.environmentDigest);
  assert.equal(observation.candidateSourceDigest, state.benchmark.result.measurementBinding.candidateSourceDigest);
  assert.equal(observation.oracleDigest, state.benchmark.result.measurementBinding.oracleDigest);
  assert.equal(observation.formalBranch, 'unknown');
  assert.equal(observation.fallbackCache, 'unknown');
  assert.match(observation.inputContentIdentity, /^unknown/);
  assert.equal(observation.loadedKernels.length, 1);
  assert.equal(observation.omittedLoadedKernels, 1, 'premeasure-only load has no invented source role');
  const load = observation.loadedKernels[0];
  assert.equal(load.shared, 49152); assert.equal(load.registers, 116); assert.equal(load.spills, 0);
  assert.equal(load.bindings[0].metadata.num_stages, 3);
  assert.equal(load.bindings[0].metadata.num_ctas, 1);
  assert.equal(Object.hasOwn(load.bindings[0].metadata, 'extern_libs'), false);
  assert.equal(Object.hasOwn(load.bindings[0].metadata, 'command'), false);
  assert.match(observation.interpretation, /num_ctas is not resident CTAs per SM/);
  assert.doesNotMatch(JSON.stringify(observation), /hostSubmitNs|hostStartNs|deviceKernelTime|overheadSubtraction/);
  assert.deepEqual(state, before);
  state.benchmark.result.benchmark[0].comparisonUsable = false;
  state.benchmark.result.benchmark[0].settled = false;
  assert.equal(buildRoundDiagnosticFacts(state).executionObservation.usableForHypothesis, true,
    'formal timing instability cannot be repaired by, or erase, the separate resource witness');
  delete state.benchmark.result.benchmark[0].comparisonUsable;
  delete state.benchmark.result.benchmark[0].settled;
  load.shared = 0;
  assert.deepEqual(state, before, 'projection is detached from the result and formal verdict');
  const child = executionObservationState(), raw = child.benchmark.result.executionObservation;
  raw.sourceDigest = raw.measurementBinding.candidateSourceDigest = child.benchmark.result.measurementBinding.candidateSourceDigest = 'sha256:' + '9'.repeat(64);
  Object.assign(raw.loadedKernels[1], { shared: 24576, registers: 106, binarySha256: 'sha256:' + '8'.repeat(64) });
  Object.assign(raw.loadedKernels[1].bindings[0], { compiledHash: '7'.repeat(64) });
  Object.assign(raw.loadedKernels[1].bindings[0].metadata, { hash: '7'.repeat(64), num_stages: 2, shared: 24576 });
  const childLoad = buildRoundDiagnosticFacts(child).executionObservation.loadedKernels[0];
  assert.equal(childLoad.shared, 24576); assert.equal(childLoad.registers, 106);
  assert.notEqual(childLoad.binarySha256, observation.loadedKernels[0].binarySha256);
  assert.equal(childLoad.bindings[0].kernelSourceSha256, observation.loadedKernels[0].bindings[0].kernelSourceSha256,
    'same JIT text cannot erase different compiled specializations');
});

test('every resource observation identity must match both original measurement mirrors; queue IDs cannot substitute', () => {
  for (const key of Object.keys(binding)) for (const location of ['observation', 'result']) {
    const state = executionObservationState();
    const raw = state.benchmark.result;
    (location === 'observation' ? raw.executionObservation : raw).measurementBinding.binding[key] = 'foreign';
    const observed = buildRoundDiagnosticFacts(state).executionObservation;
    assert.equal(observed.bound, false, `${location}:${key}`);
    assert.equal(observed.usableForHypothesis, false);
    assert.deepEqual(observed.loadedKernels, []);
    assert.equal(observed.candidateSourceDigest, null);
  }
  const state = executionObservationState();
  delete state.benchmark.remoteTaskId;
  state.benchmark.testTaskId = binding.taskId;
  assert.equal(buildRoundDiagnosticFacts(state).executionObservation.bound, false);
});

test('missing execution, release, scope, source, hook or actual launch evidence never leaks advisory resource numbers', () => {
  const changes = [
    s => { s.benchmark.purpose = 'baseline'; }, s => { s.benchmark.status = 'running'; },
    s => { s.benchmark.resourceRelease.confirmed = false; }, s => { s.benchmark.result.status = 'failed'; },
    s => { s.benchmark.result.correctness.passed = false; }, s => { s.benchmark.result.publishable = true; },
    s => { s.benchmark.result.environment.source = 'local-cpu'; }, s => { s.benchmark.result.environment.liveHardware = false; },
    s => { s.benchmark.result.environment.targetProbe = null; }, s => { s.benchmark.result.environment.simulated = true; },
    s => { s.benchmark.result.environment.targetProbe.testDouble = true; }, s => { s.benchmark.mock = true; },
    s => { s.benchmark.result.mock = true; }, s => { s.benchmark.result.executionObservation.provenance = { simulated: true }; },
    s => { s.benchmark.result.executionObservation.status = 'unknown'; }, s => { s.benchmark.result.executionObservation.attempted = false; },
    s => { s.benchmark.result.executionObservation.usableForOptimization = true; }, s => { s.benchmark.result.executionObservation.formalBranch = 'observed'; },
    s => { s.benchmark.result.executionObservation.sourceDigest = 'sha256:' + '0'.repeat(64); },
    s => { s.benchmark.result.executionObservation.measurementBinding.oracleDigest = 'sha256:' + '0'.repeat(64); },
    s => { s.benchmark.executionPackage.environmentDigest = 'sha256:' + '0'.repeat(64); },
    s => { s.benchmark.result.executionObservation.sameLoadedModule = false; },
    s => { s.benchmark.result.executionObservation.samePrimaryInputObject = false; },
    s => { s.benchmark.result.executionObservation.formalSamplingRestores[0].restored = false; },
    s => { s.benchmark.result.executionObservation.formalSamplingRestores[0].observerLoadHookActive = true; },
    s => { s.benchmark.result.executionObservation.launchHooksDuringFormalSampling = true; },
    s => { s.benchmark.result.executionObservation.jitHookDuringFormalSampling = true; },
    s => { s.benchmark.result.executionObservation.loadObservationErrors.push({ message: 'capture failure' }); },
    s => { s.benchmark.result.executionObservation.calls[1].launches = []; },
    s => { s.benchmark.result.executionObservation.calls[1].phase = 'formal_sample'; },
    s => { s.benchmark.result.executionObservation.calls[1].launches[0].loadId = 'load-1'; },
    s => { s.benchmark.result.executionObservation.calls[1].launches[0].function = 'foreign'; },
    s => { s.benchmark.result.executionObservation.loadedKernels[1].bindings[0].sourceFile = '/foreign/run.py'; },
    s => { s.benchmark.result.executionObservation.loadedKernels[1].bindings = []; },
    s => { s.benchmark.result.executionObservation.loadedKernels[1].bindings[0].metadata.hash = '0'.repeat(64); },
    s => { s.benchmark.result.executionObservation.loadedKernels[1].bindings[0].metadata.shared = 1; },
    s => { s.benchmark.result.executionObservation.loadedKernels[0].loadId = 'load-2'; },
    s => { s.benchmark.result.executionObservation.formalSamplingRestores = Array(4097).fill({ role: 'candidate', restored: true, observerLoadHookActive: false }); },
    s => { s.benchmark.result.executionObservation.calls[1].launches = Array(4097).fill(s.benchmark.result.executionObservation.calls[1].launches[0]); },
  ];
  for (const [index, change] of changes.entries()) {
    const state = executionObservationState(); change(state);
    const before = structuredClone(state), observed = buildRoundDiagnosticFacts(state).executionObservation;
    assert.equal(observed.bound, false, String(index));
    assert.equal(observed.usableForHypothesis, false, String(index));
    assert.equal(observed.usableForOptimization, false, String(index));
    assert.deepEqual(observed.loadedKernels, [], String(index));
    assert.ok(observed.reasons.length > 0, String(index));
    assert.deepEqual(state, before);
  }
});

test('resource absence is null, observed zero survives, and historical absence keeps its original DTO shape', () => {
  const state = executionObservationState(), load = state.benchmark.result.executionObservation.loadedKernels[1];
  delete load.shared; delete load.registers; delete load.bindings[0].metadata.shared;
  const projected = buildRoundDiagnosticFacts(state).executionObservation.loadedKernels[0];
  assert.equal(projected.shared, null); assert.equal(projected.registers, null); assert.equal(projected.spills, 0);
  assert.equal(Object.hasOwn(buildRoundDiagnosticFacts(stateFor()), 'executionObservation'), false);
  state.benchmark.result.executionObservation = null;
  const unknown = buildRoundDiagnosticFacts(state).executionObservation;
  assert.equal(unknown.status, 'unknown'); assert.equal(unknown.bound, false); assert.deepEqual(unknown.loadedKernels, []);
});

test('whole feedback transport cap omits complete resource rows without detaching their scope', () => {
  const state = executionObservationState(), observed = state.benchmark.result.executionObservation;
  const template = observed.loadedKernels[1], launch = observed.calls[1].launches[0];
  observed.loadedKernels = []; observed.calls[1].launches = [];
  for (let index = 0; index < 8; index++) {
    const row = structuredClone(template);
    row.loadId = `load-${index}`; row.function = `function-${index}`;
    row.bindings[0].constants = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`parameter_${i}`, 'x'.repeat(160)]));
    row.bindings[0].metadata.target = Object.fromEntries(Array.from({ length: 16 }, (_, i) => [`target_${i}`, 'y'.repeat(160)]));
    observed.loadedKernels.push(row);
    observed.calls[1].launches.push({ ...launch, loadId: row.loadId, function: row.function });
  }
  const before = structuredClone(state), projected = buildRoundDiagnosticFacts(state);
  assert.equal(projected.truncated, true);
  assert.ok(JSON.stringify(projected).length <= DIAGNOSTIC_FEEDBACK_LIMITS.chars);
  assert.equal(projected.executionObservation.loadedKernels.length + projected.executionObservation.omittedLoadedKernels, 8);
  for (const row of projected.executionObservation.loadedKernels) {
    assert.equal(row.scope, template.scope);
    assert.equal(row.bindings[0].sourceFile, observed.moduleFile);
    assert.equal(projected.executionObservation.scope, 'post-measure-calls-only-not-formal-branch-proof');
  }
  assert.deepEqual(state, before);
});

test('post-measure projection names are checked against the actual producer literals', () => {
  const producer = readFileSync(new URL('../tools/local-shared-gpu-runner.py', import.meta.url), 'utf8');
  const witness = readFileSync(new URL('../tools/metax-c500/reproducibility.py', import.meta.url), 'utf8');
  const raw = executionObservationState().benchmark.result.executionObservation;
  assert.ok(producer.includes(raw.schemaVersion));
  assert.ok(producer.includes(raw.scope));
  for (const key of ['executionObservation', 'measurementBinding', 'sameLoadedModule', 'samePrimaryInputObject', 'formalSamplingRestores',
    'loadCaptureRestoredBeforeFormalSampling', 'launchHooksDuringFormalSampling', 'jitHookDuringFormalSampling']) assert.ok(producer.includes(`"${key}"`), key);
  for (const key of ['loadId', 'function', 'binarySha256', 'shared', 'registers', 'spills', 'bindings', 'compiledHash', 'kernelSourceSha256', 'constants', 'metadata'])
    assert.ok(witness.includes(`"${key}"`), key);
});
