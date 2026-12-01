import assert from 'node:assert/strict';
import { canonicalJson, contentDigest } from '../client-runtime/execution-package-contract.mjs';
import { buildCandidateMetadataRepair, metadataRepairMatchesContext } from '../client-runtime/candidate-generation/index.mjs';
import { buildIterationPlanningContext, normalizeIterationPlan, validateIterationPlan,
  ITERATION_PLAN_SCHEMA, ITERATION_PLANNING_VERSION } from '../client-runtime/candidate-generation/iteration-plan.mjs';
import { observeCandidateSource } from '../client-runtime/candidate-generation/source-observation.mjs';
import { buildBoundIterationHistory } from '../client-runtime/candidate-generation/history.mjs';
import { finalizeCandidateAdmission } from '../client-runtime/candidate-generation/admission.mjs';
import { buildCandidateGenerationPrompt } from '../client-runtime/candidate-generation/prompt.mjs';
import { parseAgentResult } from '../client-runtime/agent-result.mjs';
import { CANDIDATE_GENERATION_PATH } from '../client-runtime/candidate-generation/classification.mjs';

const sha = n => `sha256:${String(n).padStart(64, '0')}`;
const provider = { slug: 'test', name: 'Test' };
const mission = { id: 'mission-plan', projectId: 'project-plan', implementation: null, semanticSnapshot: { digest: sha(90) } };
const code = n => `def run(inputs):\n    return inputs * ${n}\n`;
const candidate = n => ({ id: `candidate-${n}`, patchDigest: sha(n), sourceRunId: `generation-${n}`, files: 'run.py' });
const source = n => observeCandidateSource({ mission, candidate: candidate(n), sourceFiles: { 'run.py': code(n) }, requiredFiles: ['run.py'] });
const valid = () => ({ schemaVersion: ITERATION_PLAN_SCHEMA,
  hypothesis: 'Reuse input values to reduce repeated loads.',
  changeScope: [{ file: 'run.py', symbol: 'run', change: 'Reuse already loaded values.' }], evidenceRefs: [],
  expectedEffect: { metric: 'latency_p50', direction: 'decrease', reason: 'Fewer loads may lower latency.' },
  falsification: 'Reject if qualified latency does not improve or correctness fails.',
  priorAttempts: [], assumptions: ['The load bottleneck is unmeasured.'] });

// A new optimization catalog permits a general edit without certifying a
// numeric experiment. The old controlled catalog remains a different contract.
{
  const m = { id: 'general-source-plan', projectId: 'p', semanticSnapshot: { digest: contentDigest('general semantics') } };
  const parentFiles = { 'helper.py': 'def combine(x):\n    return sum(x)\n', 'run.py': 'from helper import combine\ndef run(x):\n    return combine(x)\n' };
  const childFiles = { 'helper.py': 'def combine(x):\n    total = 0\n    for value in x:\n        total += value\n    return total\n', 'run.py': 'from helper import combine\ndef run(x):\n    result = combine(x)\n    return result\n' };
  const parentPatch = contentDigest('actual cumulative parent Diff'), sourceRunId = 'general-generation';
  const candidate = { files: 'helper.py, run.py', patchDigest: contentDigest('actual cumulative child Diff'), sourceRunId };
  const parentSource = observeCandidateSource({ mission: m, candidate: { patchDigest: parentPatch, sourceRunId }, sourceFiles: parentFiles, requiredFiles: Object.keys(parentFiles) });
  const parent = { status: 'measured', kind: 'accepted_best', sourceSetDigest: parentSource.sourceSetDigest,
    binding: { missionId: m.id, projectId: m.projectId, candidateId: 'parent-candidate', candidateDigest: parentPatch, sourceRunId: 'prior-generation',
      runId: 'parent-measurement', taskId: 'parent-backend', queueTaskId: 'parent-queue', manifestDigest: contentDigest('parent manifest'), semanticDigest: m.semanticSnapshot.digest } };
  const catalog = buildIterationPlanningContext({ mission: m, runId: sourceRunId, roundId: m.id + ':round:2', requireValidatedPlan: true,
    experimentStart: { mode: 'optimization', patchDigest: parentPatch, sourceObservation: parentSource, parent } });
  const proposal = { ...valid(), changeScope: Object.keys(childFiles).map(file => ({ file, change: 'Restructure the actual implementation; no causal isolation is claimed.' })) };
  const sign = body => { const { catalogDigest, ...value } = structuredClone(body); return { ...value, catalogDigest: contentDigest(canonicalJson(value)) }; };
  const evaluateGeneral = (plan = proposal, files = childFiles, context = catalog, observation = null, child = candidate) => validateIterationPlan({ mission: m, candidate: child,
    planningContext: context, plan, sourceFiles: files, sourceObservation: observation ?? observeCandidateSource({ mission: m, candidate: child, sourceFiles: files, requiredFiles: Object.keys(files) }) });
  const originalCatalog = canonicalJson(catalog), result = evaluateGeneral();
  assert.equal(result.passed, true); assert.equal(result.observation.sourceChange.authority, 'captured_source_change_only');
  assert.equal(result.observation.controlledExperiment, undefined); assert.equal(result.observation.sourceEdit, undefined);
  assert.equal(result.observation.sourceChange.parameterIdentity, 'unknown'); assert.equal(result.observation.sourceChange.causalIsolation, 'unknown');
  assert.equal(result.observation.sourceChange.parentPatchDigest, parentPatch);
  assert.deepEqual(result.observation.sourceChange.changedFiles, Object.keys(childFiles).map(file => ({ file,
    beforeDigest: contentDigest(parentFiles[file]), afterDigest: contentDigest(childFiles[file]) })));
  assert.equal(canonicalJson(catalog), originalCatalog, 'admission does not rewrite a frozen catalog');
  for (const mutate of [value => { delete value.experimentStart.parent; }, value => { value.experimentStart.parent.status = 'unavailable'; },
    value => { value.experimentStart.parent.binding.candidateDigest = contentDigest('foreign parent'); },
    value => { value.experimentStart.parent.binding.missionId = 'foreign'; },
    value => { value.experimentStart.parent.sourceSetDigest = contentDigest('foreign source set'); },
    value => { value.experimentStart.sourceObservation.binding.sourceRunId = 'other-generation'; }]) {
    const body = structuredClone(catalog); mutate(body);
    assert.equal(evaluateGeneral(proposal, childFiles, sign(body)).passed, false, 'an unqualified or foreign parent cannot use general admission');
  }
  assert.equal(evaluateGeneral(proposal, { 'run.py': childFiles['run.py'] }).passed, false, 'missing a captured file fails closed');
  assert.equal(evaluateGeneral(proposal, { ...childFiles, 'untracked.py': 'unexpected = True\n' }).passed, false, 'the captured file closure cannot expand');
  assert.equal(evaluateGeneral({ ...proposal, changeScope: [proposal.changeScope[0]] }).passed, false, 'every actual changed source file requires a scope entry');
  assert.equal(evaluateGeneral(proposal, { ...childFiles, 'run.py': parentFiles['run.py'] }).passed, false, 'scope cannot claim an unchanged source file');
  assert.equal(evaluateGeneral(proposal, parentFiles).passed, false, 'an unchanged source is not a new general candidate');
  const staleObservation = observeCandidateSource({ mission: m, candidate, sourceFiles: parentFiles, requiredFiles: Object.keys(parentFiles) });
  assert.equal(evaluateGeneral(proposal, childFiles, catalog, staleObservation).passed, false, 'actual source bytes must match the candidate observation');
  const protectedResult = validateIterationPlan({ mission: { ...m, sourceFiles: [{ path: 'helper.py', role: 'oracle' }] }, candidate, plan: proposal,
    planningContext: catalog, sourceFiles: childFiles, sourceObservation: observeCandidateSource({ mission: m, candidate, sourceFiles: childFiles, requiredFiles: Object.keys(childFiles) }) });
  assert.equal(protectedResult.code, 'CANDIDATE_SOURCE_CHANGE_PROTECTED_SOURCE', 'general source changes cannot modify the declared independent oracle');
  const adviceCatalog = sign({ ...catalog, knowledgeCatalog: { contextId: 'context-general', repositoryRevision: 1,
    roundId: catalog.roundId, items: [{ id: 'advice-general', version: 1, useAs: 'suggestion' }] } });
  const advice = { knowledge: { id: 'advice-general', version: 1 }, action: 'Restructure the helper.',
    singleVariableIntent: { factor: 'helper implementation', parameters: { strategy: 'loop' } },
    expectedObservation: 'Compare the original frozen profiles.', failureCondition: 'Reject incorrect or unhelpful results.',
    implementation: { changeScopeIndex: 0, experimentFactor: 'helper implementation' } };
  const planned = evaluateGeneral({ ...proposal, knowledgeUse: [advice] }, childFiles, adviceCatalog);
  assert.equal(planned.passed, true); assert.equal(planned.observation.knowledgeUse[0].stage, 'planned');
  assert.equal(planned.observation.knowledgeUse[0].sourceEditMapped, false, 'general candidate admission cannot certify applied knowledge use');
  const narrowed = { ...proposal, changeScope: [{ file: 'run.py', change: 'Restructure wrapper.' }], experiment: {
    parentPatchDigest: parentPatch, parentSourceRunId: parent.binding.sourceRunId, factor: 'run.py:L3:result',
    edit: { file: 'run.py', before: parentFiles['run.py'], after: childFiles['run.py'] } } };
  const explicit = evaluateGeneral(narrowed, { ...parentFiles, 'run.py': childFiles['run.py'] });
  assert.equal(explicit.passed, false); assert.equal(explicit.code, 'CANDIDATE_EXPERIMENT_PARAMETER_CONFLICT', 'an explicit experiment must not fall back to general source admission');
  const oldControlled = sign({ ...catalog, experimentStart: { ...catalog.experimentStart, mode: 'controlled' } });
  const oldBytes = canonicalJson(oldControlled);
  assert.equal(evaluateGeneral(proposal, childFiles, oldControlled).code, 'CANDIDATE_EXPERIMENT_REQUIRED');
  assert.equal(canonicalJson(oldControlled), oldBytes, 'the original controlled policy and exact catalog bytes survive');
  const prompt = buildCandidateGenerationPrompt({ mission: m, workspace: 'safe', goal: 'Optimize', planningContext: catalog });
  assert.match(prompt, /general source optimization/); assert.match(prompt, /explicit experiment/);
  assert.match(prompt, /no single-variable or causal/);
  console.log('[iteration-plan] new general optimization binds parent and exact changed source scope without downgrading explicit or old controlled experiments');
}
const current = candidate(2);
const baselineDigest = sha(91);
function facts(n = 1) {
  const prior = candidate(n), observation = source(n);
  const binding = { candidateDigest: prior.patchDigest, sourceRunId: prior.sourceRunId,
    runId: `test-${n}`, taskId: `task-${n}`, semanticDigest: sha(90) };
  const context = role => ({ role, profile: 'primary', inputFingerprint: sha(92),
    candidateSourceDigest: observation.files[0].sourceDigest, oracleDigest: baselineDigest,
    executedSourceDigest: role === 'candidate' ? observation.files[0].sourceDigest : baselineDigest,
    toolVersion: 'tool-v1', eventScope: 'api-range', kernelSelection: { attribution: 'heuristic' },
    hardware: { vendor: 'ExampleVendor', deviceName: 'ExampleDevice', versions: { compiler: 'compiler-v1' } } });
  const tracer = role => ({ usableForOptimization: true, bound: true, warmupRangeObserved: true,
    binding, diagnosticContext: context(role), events: [{ name: 'kernel', timeUnit: 'unknown',
      args: { block: { x: 512, y: 1, z: 1 }, grid: { x: 64, y: 1, z: 1 },
        mem: { dynamic_shared: 32768, registers_per_thread: 120, static_shared: 0 }, 'mtreg_occupancy(%)': 12 } }] });
  const value = { schemaVersion: 'operator-studio.round-facts/v1',
    previous: { missionId: mission.id, projectId: mission.projectId, runId: prior.sourceRunId,
      candidateDigest: prior.patchDigest, candidateSourceRunId: prior.sourceRunId },
    target: { missionId: mission.id, projectId: mission.projectId, roundId: 'round-2' },
    candidate: { id: prior.id, digest: prior.patchDigest, sourceRunId: prior.sourceRunId, sourceObservation: observation,
      hypothesis: 'Prior hypothesis', change: 'Prior change', iterationPlan: valid(), iterationPlanning: { status: 'validated' } },
    benchmark: { status: 'observed', runId: binding.runId, backendTaskId: binding.taskId,
      semanticDigest: binding.semanticDigest, oracleDigest: baselineDigest,
      comparisonBaselineRunId: 'baseline-1', profiles: [{ profile: 'primary', value: 52, unit: 'us', metric: 'latency_p50', settled: true, samples: 200, timing: { samplesUnit: 'ms' } }],
      sourceBinding: { binding, candidateSourceDigest: observation.files[0].sourceDigest, oracleDigest: baselineDigest } },
    correctness: { status: 'passed', total: 24 }, decision: { outcome: 'reject' },
    diagnostics: { binding, tracer: { ...tracer('candidate'), comparisonUsable: true, baseline: tracer('baseline') } } };
  value.history = buildBoundIterationHistory({}, mission, value);
  return value;
}
const original = facts();
// Software DTO fixtures only. No injected resource value is hardware evidence.
{
  const input = facts(), row = input.history.rounds[0], binding = structuredClone(row.benchmark.sourceBinding.binding);
  const observation = { schemaVersion: 'operator-studio.triton-execution-observation/v1', status: 'observed',
    bound: true, usableForHypothesis: true, advisoryOnly: true, publishable: false, usableForOptimization: false,
    scope: 'post-measure-calls-only-not-formal-branch-proof', formalBranch: 'unknown', fallbackCache: 'unknown',
    binding, candidateSourceDigest: row.benchmark.sourceBinding.candidateSourceDigest, oracleDigest: row.benchmark.oracleDigest,
    profile: 'primary', loadedKernels: [{ loadId: 'fixture-load', function: 'fixture-function',
      binarySha256: sha(71), shared: 16384, registers: 72, spills: 0,
      bindings: [{ metadata: { num_stages: 4, num_ctas: 1 }, compiledHash: sha(72) }] }] };
  input.diagnostics.executionObservation = structuredClone(observation);
  row.diagnostics.executionObservation = structuredClone(observation);
  const baseline = buildIterationPlanningContext({ mission, roundFacts: facts(), runId: current.sourceRunId });
  const context = buildIterationPlanningContext({ mission, roundFacts: input, runId: current.sourceRunId });
  assert.deepEqual(context.facts, baseline.facts, 'post-measure resources never become facts/evidenceRefs');
  assert.deepEqual(context.advisories[0].observation, observation);
  const historyInput = structuredClone(input); delete historyInput.history;
  assert.deepEqual(buildBoundIterationHistory({}, mission, historyInput).rounds[0].diagnostics.executionObservation, observation);
  const rendered = buildCandidateGenerationPrompt({ mission, workspace: 'safe', goal: 'Check resource assumptions',
    planningContext: context, roundFacts: input });
  assert.ok(rendered.includes('"shared": 16384')); assert.match(rendered, /usableForHypothesis=true/);
  assert.match(rendered, /num_ctas/); assert.match(rendered, /not catalog facts for evidenceRefs/);
  for (const mutate of [o => { o.binding.taskId = 'foreign'; }, o => { o.candidateSourceDigest = sha(79); },
    o => { o.profile = 'boundary'; }, o => { o.usableForOptimization = true; }, o => { o.bound = false; },
    o => { o.usableForHypothesis = false; }, o => { o.formalBranch = 'measured'; }]) {
    const bad = structuredClone(input); mutate(bad.history.rounds[0].diagnostics.executionObservation);
    assert.equal(buildIterationPlanningContext({ mission, roundFacts: bad, runId: current.sourceRunId }).advisories, undefined);
  }
  const noBorrow = structuredClone(input); delete noBorrow.history.rounds[0].diagnostics.executionObservation;
  noBorrow.history.rounds.push(structuredClone(row));
  assert.equal(buildIterationPlanningContext({ mission, roundFacts: noBorrow, runId: current.sourceRunId }).advisories, undefined);
  const huge = structuredClone(input); huge.history.rounds[0].diagnostics.executionObservation.untrustedExtra = 'x'.repeat(7000);
  const bounded = buildIterationPlanningContext({ mission, roundFacts: huge, runId: current.sourceRunId });
  assert.equal(bounded.advisories, undefined); assert.equal(bounded.history.omittedAdvisories, true);
  assert.ok(Buffer.byteLength(canonicalJson(bounded)) <= 32 * 1024);
  assert.equal(baseline.advisories, undefined, 'old contexts without observations keep their shape');
}
const before = JSON.stringify(original);
const planning = buildIterationPlanningContext({ mission, roundFacts: original, runId: current.sourceRunId });
assert.equal(planning.contractVersion, 'operator-studio.iteration-planning/v1', 'unobserved starts cannot claim strict Python source-parameter support');
assert.equal(JSON.stringify(original), before, 'catalog projection cannot rewrite historical facts');
assert.equal(planning.priorAttempts.length, 1);
assert.equal(planning.priorAttempts[0].hypothesis, 'Prior hypothesis');
const threadFact = planning.facts.find(item => item.name === 'trace.block.x' && item.binding.role === 'candidate');
assert.ok(threadFact);
assert.equal(threadFact.value, 512);
assert.equal(planning.facts.find(item => item.name === 'trace.mem.dynamic_shared' && item.binding.role === 'candidate').value, 32768);
assert.equal(planning.facts.find(item => item.name === 'trace.mem.registers_per_thread' && item.binding.role === 'candidate').value, 120);
assert.equal(planning.facts.find(item => item.name === 'benchmark.samples').unit, 'ms');
assert.equal(threadFact.scope.kernelAttribution, 'heuristic');
assert.equal(threadFact.scope.timeUnit, 'unknown');
assert.ok(planning.facts.some(item => item.name === 'hardware.versions.compiler'));
const boundPlan = () => ({ ...valid(), evidenceRefs: [{ factId: threadFact.id, claimedValue: 512 }],
  priorAttempts: [{ sourceRunId: 'generation-1', candidateDigest: sha(1), difference: 'Change data reuse rather than the prior grouping.' }] });
const evaluate = (plan, context = planning, overrides = {}) => validateIterationPlan({ plan, planningContext: context,
  mission, candidate: current, sourceObservation: source(2), ...overrides });
const success = evaluate(boundPlan());
assert.equal(success.passed, true);
assert.equal(success.observation.status, 'validated');
assert.equal(success.observation.binding.candidateDigest, sha(2));
assert.equal(success.observation.binding.sourceSetDigest, source(2).sourceSetDigest);
assert.equal(success.observation.resolvedEvidence[0].binding.candidateDigest, sha(1), 'previous evidence remains attached to its old candidate');
const contradiction = boundPlan(); contradiction.evidenceRefs[0].claimedValue = 256;
assert.equal(evaluate(contradiction).code, 'CANDIDATE_ITERATION_PLAN_FACT_CONFLICT');
const invention = boundPlan(); invention.evidenceRefs[0].factId = 'invented-fact';
assert.equal(evaluate(invention).code, 'CANDIDATE_ITERATION_PLAN_EVIDENCE_UNKNOWN');
assert.equal(evaluate(undefined).code, 'CANDIDATE_ITERATION_PLAN_REQUIRED');
assert.equal(evaluate({ ...boundPlan(), falsification: '' }).code, 'CANDIDATE_ITERATION_PLAN_INVALID');
assert.equal(evaluate({ ...boundPlan(), priorAttempts: [] }).code, 'CANDIDATE_ITERATION_PLAN_HISTORY_REQUIRED');
const alienPrior = boundPlan(); alienPrior.priorAttempts[0].candidateDigest = sha(50);
assert.equal(evaluate(alienPrior).code, 'CANDIDATE_ITERATION_PLAN_HISTORY_CONFLICT');
assert.equal(evaluate({ ...boundPlan(), changeScope: [{ file: 'other.py', change: 'No actual source change' }] }).code, 'CANDIDATE_ITERATION_PLAN_SCOPE_MISMATCH');
assert.equal(evaluate(boundPlan(), { ...planning, runId: 'foreign' }).code, 'CANDIDATE_PLANNING_CONTEXT_CONFLICT');
assert.equal(evaluate(boundPlan(), { ...planning, missionId: 'foreign' }).code, 'CANDIDATE_PLANNING_CONTEXT_CONFLICT');
const alteredCatalog = structuredClone(planning); alteredCatalog.facts[0].value = 0;
assert.equal(evaluate(boundPlan(), alteredCatalog).code, 'CANDIDATE_PLANNING_CONTEXT_CONFLICT');
assert.equal(evaluate(undefined, null).observation.status, 'not_recorded');
assert.equal(evaluate(undefined, null, { planInvalid: true }).code, 'CANDIDATE_ITERATION_PLAN_INVALID');
assert.equal(evaluate(undefined, planning, { workspaceObserved: true }).observation.status, 'unavailable');
assert.equal(normalizeIterationPlan({ ...valid(), command: 'execute extra work' }), null);
assert.equal(normalizeIterationPlan({ ...valid(), assumptions: [] }), null);
const empty = buildIterationPlanningContext({ mission, runId: current.sourceRunId });
assert.equal(evaluate(valid(), empty).passed, true, 'first-round exploration can state assumptions without inventing facts');
assert.deepEqual(empty.facts, []);
assert.deepEqual(empty.priorAttempts, []);

for (const mutation of [
  value => { value.history.rounds[0].candidate.sourceObservation.binding.sourceRunId = 'foreign'; },
  value => { value.history.rounds[0].benchmark.sourceBinding.binding.taskId = 'foreign'; },
  value => { value.history.rounds[0].benchmark.sourceBinding.candidateSourceDigest = sha(88); },
  value => { value.history.rounds[0].benchmark.semanticDigest = sha(89); },
  value => { value.target.projectId = 'foreign'; },
]) {
  const altered = facts(); mutation(altered);
  assert.deepEqual(buildIterationPlanningContext({ mission, roundFacts: altered, runId: current.sourceRunId }).facts, [], 'foreign or conflicting evidence cannot create planning facts');
}
for (const mutation of [
  value => { value.history.rounds[0].diagnostics.tracer.binding.taskId = 'foreign'; },
  value => { value.history.rounds[0].diagnostics.tracer.diagnosticContext.executedSourceDigest = baselineDigest; },
  value => { value.history.rounds[0].diagnostics.tracer.diagnosticContext.profile = 'other-shape'; },
  value => { value.history.rounds[0].diagnostics.tracer.usableForOptimization = false; },
]) {
  const altered = facts(); mutation(altered);
  const result = buildIterationPlanningContext({ mission, roundFacts: altered, runId: current.sourceRunId });
  assert.ok(result.facts.every(item => !(item.kind === 'trace_observation' && item.binding.role === 'candidate')));
}
const wrongBaseline = facts(); wrongBaseline.history.rounds[0].diagnostics.tracer.baseline.diagnosticContext.inputFingerprint = sha(20);
assert.ok(buildIterationPlanningContext({ mission, roundFacts: wrongBaseline, runId: current.sourceRunId }).facts.every(item => item.binding.role !== 'baseline'));
const changedSemantics = buildIterationPlanningContext({ mission: { ...mission, semanticSnapshot: { digest: sha(99) } }, roundFacts: facts(), runId: current.sourceRunId });
assert.deepEqual(changedSemantics.facts, [], 'self-consistent old source/task evidence cannot become an observation for changed current semantics');
assert.equal(changedSemantics.priorAttempts.length, 1, 'old attempt identity remains historical context');
assert.deepEqual(buildIterationPlanningContext({ mission: { ...mission, semanticSnapshot: undefined }, roundFacts: facts(), runId: current.sourceRunId }).facts, [], 'missing current semantic identity is unknown');
const samplesUnknown = facts(); delete samplesUnknown.history.rounds[0].benchmark.profiles[0].timing;
assert.equal(buildIterationPlanningContext({ mission, roundFacts: samplesUnknown, runId: current.sourceRunId }).facts.find(item => item.name === 'benchmark.samples').unit, 'unknown');
const arrayLegacy = facts(); arrayLegacy.history.rounds[0].diagnostics.tracer.events[0].args.block = [512, 1, 1];
assert.deepEqual(buildIterationPlanningContext({ mission, roundFacts: arrayLegacy, runId: current.sourceRunId }).facts.find(item => item.name === 'trace.block').value, [512, 1, 1]);
// Producer-shaped diagnostic scope is preserved as observation, never recomputed
// into timing/overlap or exclusive attribution by the planning catalog.
const scopedTrace = facts(), scopedTool = scopedTrace.history.rounds[0].diagnostics.tracer;
Object.assign(scopedTool.diagnosticContext, { warmStateVerified: true,
  phaseVerificationScope: 'same-report-device-start-order-only', phaseEvidence: { receiptHash: sha(93) },
  tracePhase: { status: 'sample_window_verified', timeUnit: 'unknown',
    scope: 'marker-bracketed-dispatches-not-exclusive-role-attribution', receiptHash: sha(93),
    reportSha256: sha(94), sourceFile: 'trace/trace.json',
    orderingWitness: { field: 'ts', comparison: 'integer-ts-start-order-only', deviceId: 0,
      limitation: 'same-report-device-start-order-only; no-duration-arithmetic-no-overlap-or-exclusive-attribution' } } });
scopedTool.events[0].phase = 'sample';
scopedTool.events.push({ ...structuredClone(scopedTool.events[0]), name: 'other_dispatch', phase: 'outside-sample' });
const scopedBefore = JSON.stringify(scopedTrace);
const scopedCatalog = buildIterationPlanningContext({ mission, roundFacts: scopedTrace, runId: current.sourceRunId });
const sampledResource = scopedCatalog.facts.find(item => item.name === 'trace.block.x' && item.binding.role === 'candidate' && item.scope.kernelName === 'kernel');
assert.equal(sampledResource.scope.eventPhase, 'sample');
assert.equal(sampledResource.scope.warmStateVerified, true);
assert.equal(sampledResource.scope.phaseReceiptHash, sha(93));
assert.equal(sampledResource.scope.phaseVerificationScope, 'same-report-device-start-order-only');
assert.deepEqual(sampledResource.scope.tracePhase, { status: 'sample_window_verified', timeUnit: 'unknown',
  scope: 'marker-bracketed-dispatches-not-exclusive-role-attribution', receiptHash: sha(93),
  reportSha256: sha(94), sourceFile: 'trace/trace.json', orderingWitness: {
    field: 'ts', comparison: 'integer-ts-start-order-only',
    limitation: 'same-report-device-start-order-only; no-duration-arithmetic-no-overlap-or-exclusive-attribution' } });
assert.equal(scopedCatalog.facts.find(item => item.name === 'trace.block.x' && item.binding.role === 'candidate' && item.scope.kernelName === 'other_dispatch').scope.eventPhase, 'outside-sample');
assert.ok(scopedCatalog.facts.every(item => !['trace.ts', 'trace.dur'].includes(item.name)), 'unknown raw units do not become numerical timing facts');
assert.equal(JSON.stringify(scopedTrace), scopedBefore, 'source diagnostic scope is not rewritten');
assert.equal(threadFact.scope.eventPhase, 'unknown');
assert.equal(threadFact.scope.warmStateVerified, null);
assert.equal(threadFact.scope.tracePhase, null, 'legacy absence does not acquire a sampling window');
const unknownPhase = structuredClone(scopedTrace);
unknownPhase.history.rounds[0].diagnostics.tracer.diagnosticContext.tracePhase.status = 'unknown';
unknownPhase.history.rounds[0].diagnostics.tracer.diagnosticContext.warmStateVerified = false;
delete unknownPhase.history.rounds[0].diagnostics.tracer.events[0].phase;
const unknownResource = buildIterationPlanningContext({ mission, roundFacts: unknownPhase, runId: current.sourceRunId }).facts.find(item => item.name === 'trace.block.x' && item.binding.role === 'candidate');
assert.equal(unknownResource.scope.eventPhase, 'unknown');
assert.equal(unknownResource.scope.warmStateVerified, false);
assert.equal(unknownResource.scope.tracePhase.status, 'unknown');
const unilateral = facts(), unilateralRound = unilateral.history.rounds[0];
unilateralRound.diagnostics.profiler = { ...structuredClone(unilateralRound.diagnostics.tracer), comparisonUsable: false,
  kernels: [{ kernelName: 'kernel', metrics: [{ name: 'MMA_UTIL', value: 17, unit: '%' }] }] };
unilateralRound.diagnostics.profiler.baseline.kernels = [{ kernelName: 'reference', metrics: [{ name: 'MMA_UTIL', value: 40, unit: '%' }] }];
const unilateralCounters = buildIterationPlanningContext({ mission, roundFacts: unilateral, runId: current.sourceRunId }).facts.filter(item => item.kind === 'counter_observation');
assert.ok(unilateralCounters.some(item => item.binding.role === 'candidate'));
assert.ok(unilateralCounters.every(item => item.binding.role !== 'baseline'), 'unilateral profiler output never supplies reference-counter comparison facts');
const old = facts(); delete old.history.rounds[0].candidate.sourceObservation;
assert.equal(buildIterationPlanningContext({ mission, roundFacts: old, runId: current.sourceRunId }).facts.length, 0, 'legacy missing source is unknown');
const many = facts(); many.history.rounds = Array.from({ length: 20 }, (_, i) => facts(i + 1).history.rounds[0]);
const bounded = buildIterationPlanningContext({ mission, roundFacts: many, runId: current.sourceRunId });
assert.ok(bounded.facts.length <= 64 && bounded.priorAttempts.length <= 12);
assert.ok(Buffer.byteLength(JSON.stringify(bounded)) <= 32 * 1024);
assert.equal(bounded.history.omittedFacts, true);

const admit = (plan, context, extra = {}) => finalizeCandidateAdmission({ mission,
  admission: { candidateValidation: { passed: true }, verifiedCandidates: [{ ...current, ...extra, ...(plan ? { iterationPlan: plan } : {}) }] },
  workspaceFiles: ['run.py'], entryContent: code(2), sourceFiles: { 'run.py': code(2) }, planningContext: context, provider });
assert.equal(admit(valid(), empty).verifiedCandidates[0].iterationPlanning.status, 'validated');
assert.equal(admit(undefined, empty).candidateValidation.code, 'CANDIDATE_ITERATION_PLAN_REQUIRED');
assert.equal(admit(undefined, null).verifiedCandidates[0].iterationPlanning.status, 'not_recorded');
assert.equal(admit(undefined, empty, { candidateGenerationPath: CANDIDATE_GENERATION_PATH.WORKSPACE_OBSERVED }).verifiedCandidates[0].iterationPlanning.status, 'unavailable');
assert.equal(admit(undefined, null, { iterationPlanInvalid: true }).candidateValidation.code, 'CANDIDATE_ITERATION_PLAN_INVALID');
// Explicit new policy is digest-bound; legacy Workspace salvage remains compatible.
const strictContext=buildIterationPlanningContext({mission,runId:current.sourceRunId,requireValidatedPlan:true});
const strictMissing=admit(undefined,strictContext,{candidateGenerationPath:CANDIDATE_GENERATION_PATH.WORKSPACE_OBSERVED});
assert.equal(strictMissing.candidateValidation.code,'CANDIDATE_ITERATION_PLAN_REQUIRED');
assert.deepEqual(strictMissing.verifiedCandidates,[]);
assert.equal(strictMissing.candidateValidation.sourceAdmission.status,'passed');
assert.equal(strictMissing.candidateValidation.planAdmission.status,'rejected');
assert.equal(admit(valid(),strictContext).verifiedCandidates[0].iterationPlanning.status,'validated');
assert.equal(admit(valid(),strictContext,{candidateGenerationPath:CANDIDATE_GENERATION_PATH.WORKSPACE_OBSERVED}).verifiedCandidates[0].iterationPlanning.status,'validated','genuine repaired plan is admitted for the unchanged observed source');
assert.equal(admit(undefined,{...strictContext,requireValidatedPlan:false},{candidateGenerationPath:CANDIDATE_GENERATION_PATH.WORKSPACE_OBSERVED}).candidateValidation.code,'CANDIDATE_PLANNING_CONTEXT_CONFLICT');
const legacyMissing=admit(undefined,empty,{candidateGenerationPath:CANDIDATE_GENERATION_PATH.WORKSPACE_OBSERVED});
assert.equal(legacyMissing.candidateValidation.sourceAdmission.status,'passed');
assert.equal(legacyMissing.candidateValidation.planAdmission.status,'unavailable');
assert.equal(legacyMissing.verifiedCandidates[0].iterationPlanning.status,'unavailable');

// Repair preserves frozen source/catalog/round and carries no invented plan or verdict.
const repairContext=buildIterationPlanningContext({mission,runId:current.sourceRunId,
  roundId:`${mission.id}:round:1`,requireValidatedPlan:true});
const missingRepair=admit(undefined,repairContext,{candidateGenerationPath:CANDIDATE_GENERATION_PATH.WORKSPACE_OBSERVED});
const repair=missingRepair.candidateValidation.metadataRepair;
assert.equal(repair.schemaVersion,'operator-studio.candidate-metadata-repair/v1');
assert.equal(repair.authority,'metadata_repair_advisory_only');
assert.deepEqual(repair.candidate,{id:current.id,files:current.files,patchDigest:current.patchDigest,sourceRunId:current.sourceRunId});
assert.equal(repair.binding.roundId,`${mission.id}:round:1`);
assert.equal(repair.binding.sourceSetDigest,source(2).sourceSetDigest);
assert.deepEqual(repair.planningContext,repairContext);
assert.deepEqual(repair.sourceObservation,source(2));
assert.equal(repair.iterationPlan,undefined); assert.equal(repair.candidate.iterationPlan,undefined);
const repairBudget={status:'active',roundNumber:1,roundId:`${mission.id}:round:1`};
assert.equal(metadataRepairMatchesContext({metadataRepair:repair,mission,roundBudget:repairBudget,
  sourceObservation:source(2),planningContext:repairContext}),true);
for(const [field,value] of [['sourceRunId','foreign'],['candidateDigest',sha(98)],['sourceSetDigest',sha(97)],
  ['semanticDigest',sha(96)],['catalogDigest',sha(95)],['roundId',`${mission.id}:round:2`],['projectId','foreign']]){
 const changed=structuredClone(repair); changed.binding[field]=value;
 assert.equal(metadataRepairMatchesContext({metadataRepair:changed,mission,roundBudget:repairBudget}),false,field);
}
for(const status of ['expired','completed','unknown'])
 assert.equal(metadataRepairMatchesContext({metadataRepair:repair,mission,roundBudget:{...repairBudget,status}}),false);
assert.equal(metadataRepairMatchesContext({metadataRepair:repair,mission:{...mission,projectId:'foreign'},roundBudget:repairBudget}),false);
assert.equal(metadataRepairMatchesContext({metadataRepair:repair,mission,roundBudget:repairBudget,sourceObservation:source(1)}),false);
const invalidRepairPlan={...valid(),expectedEffect:{...valid().expectedEffect,metricScope:'forbidden'}};
const invalidRepair=admit(invalidRepairPlan,repairContext).candidateValidation.metadataRepair;
assert.equal(invalidRepair.failure.code,'CANDIDATE_ITERATION_PLAN_INVALID');
assert.ok(invalidRepair.failure.errors.some(e=>e.path==='$.expectedEffect.metricScope'));
assert.equal(invalidRepair.candidate.iterationPlan,undefined);
assert.equal(admit(valid(),repairContext).candidateValidation.metadataRepair,undefined,'valid plan needs no repair');
assert.equal(strictMissing.candidateValidation.metadataRepair,undefined,'missing original round identity cannot be guessed');
const planningFailure=validateIterationPlan({plan:invalidRepairPlan,mission,candidate:current,planningContext:repairContext});
assert.equal(buildCandidateMetadataRepair({mission,candidate:current,sourceObservation:source(1),planningContext:repairContext,planning:planningFailure}),null);
assert.equal(buildCandidateMetadataRepair({mission,candidate:current,sourceObservation:source(2),planningContext:{...repairContext,runId:'foreign'},planning:planningFailure}),null);
const frozenRepairJson=JSON.stringify(repair); repairContext.facts.push({id:'later-not-in-frozen-repair'});
assert.equal(JSON.stringify(repair),frozenRepairJson,'repair is a detached frozen snapshot, not a live catalog alias');

// Parse the final complete response example that a model sees, rather than a
// separately maintained valid-plan fixture. Placeholder patch text is not applied.
const fullResultExample = prompt => {
  const prefix = 'Return one JSON object and no Markdown fences with this shape: ';
  const suffix = '. The patch field is optional only';
  const line = prompt.split('\n').find(value => value.startsWith(prefix));
  assert.ok(line, 'the complete Agent-result example must exist');
  return JSON.parse(line.slice(prefix.length, line.indexOf(suffix)));
};
const parseExample = raw => parseAgentResult([{ item: { type: 'agent_message', text: JSON.stringify(raw) } }]);
for (const [operator, hardware] of [['gemm', ['device-a']], ['vector_add', ['device-b']], ['reduction', ['cpu']]]) {
  const scopedMission = { ...mission, operator, title: operator, hardware };
  const catalog = buildIterationPlanningContext({ mission: scopedMission, runId: current.sourceRunId });
  const prompt = buildCandidateGenerationPrompt({ mission: scopedMission, workspace: 'safe', goal: 'Optimize the declared contract', planningContext: catalog });
  assert.ok(prompt.includes(JSON.stringify(catalog, null, 2)));
  assert.match(prompt, /MUST include iterationPlan/);
  assert.match(prompt, /hardware\/software\/dtype\/shape/);
  assert.match(prompt, /withinRunAgreement and settled/);
  assert.equal(validateIterationPlan({ plan: valid(), planningContext: catalog, mission: scopedMission, candidate: current }).passed, true);
  const raw = fullResultExample(prompt);
  const parsed = parseExample(raw);
  assert.equal(parsed.candidateGeneration.droppedCandidateCount, 0);
  const parsedCandidate = parsed.candidates[0];
  const plan = parsedCandidate.iterationPlan;
  assert.ok(plan, 'the complete final example must include the required plan');
  assert.equal(plan.schemaVersion, 'operator-studio.iteration-plan/v1');
  assert.deepEqual(normalizeIterationPlan(raw.candidates[0].iterationPlan), plan);
  const standalone = JSON.parse(prompt.split('\n').find(line => line.startsWith('{"schemaVersion":"operator-studio.iteration-plan/v1"')));
  assert.deepEqual(standalone, plan, 'both examples must use the same shape and values');
  assert.deepEqual(plan.evidenceRefs, [], 'the shape example must not invent a measured fact ID');
  const admitted = finalizeCandidateAdmission({ mission: scopedMission,
    admission: { candidateValidation: { passed: true }, verifiedCandidates: [{ ...parsedCandidate, patchDigest: current.patchDigest, sourceRunId: current.sourceRunId }] },
    workspaceFiles: ['run.py'], entryContent: code(2), sourceFiles: { 'run.py': code(2) }, planningContext: catalog, provider });
  assert.equal(admitted.candidateValidation.passed, true);
  assert.equal(admitted.verifiedCandidates[0].iterationPlanning.status, 'validated');
  delete raw.candidates[0].iterationPlan;
  const missingPlan = parseExample(raw).candidates[0];
  assert.equal(admit(missingPlan.iterationPlan, catalog).candidateValidation.code, 'CANDIDATE_ITERATION_PLAN_REQUIRED');
}
const resumedPrompt = buildCandidateGenerationPrompt({ mission, workspace: 'safe', goal: 'Continue a distinct experiment', planningContext: planning });
const resumedPlan = parseExample(fullResultExample(resumedPrompt)).candidates[0].iterationPlan;
assert.equal(evaluate(resumedPlan).passed, true, 'the resumed example must cite the real latest prior attempt');
assert.deepEqual(resumedPlan.evidenceRefs, [{ factId: planning.facts[0].id, claimedValue: planning.facts[0].value }], 'the nonempty example must copy one real catalog ID/value pair without adding metadata');
assert.deepEqual(Object.keys(resumedPlan.evidenceRefs[0]).sort(), ['claimedValue', 'factId']);
assert.deepEqual(resumedPlan.priorAttempts.map(({ sourceRunId, candidateDigest }) => ({ sourceRunId, candidateDigest })),
  [{ sourceRunId: planning.priorAttempts[0].sourceRunId, candidateDigest: planning.priorAttempts[0].candidateDigest }]);
// Real R2 failure structures: OP09 returned strings; OP14 copied catalog
// metadata under id/name/claimedValue/unit. Both remain strict parse/admission
// failures; rendering a schema example must never repair model proposals.
for (const evidenceRefs of [
  [threadFact.id],
  [{ id: threadFact.id, name: threadFact.name, claimedValue: threadFact.value, unit: threadFact.unit }],
  [{ factId: threadFact.id }],
]) {
  const raw = fullResultExample(resumedPrompt);
  raw.candidates[0].iterationPlan.evidenceRefs = evidenceRefs;
  const before = JSON.stringify(raw);
  const parsed = parseExample(raw).candidates[0];
  assert.equal(parsed.iterationPlanInvalid, true);
  assert.equal(parsed.iterationPlan, null);
  const rejected = admit(parsed.iterationPlan, planning, { iterationPlanInvalid: parsed.iterationPlanInvalid });
  assert.equal(rejected.candidateValidation.code, 'CANDIDATE_ITERATION_PLAN_INVALID');
  assert.deepEqual(rejected.verifiedCandidates, []);
  assert.equal(JSON.stringify(raw), before, 'the parser cannot fill fact IDs or claims from the catalog');
}
const contradictoryExample = fullResultExample(resumedPrompt);
contradictoryExample.candidates[0].iterationPlan.evidenceRefs = [{ factId: threadFact.id, claimedValue: 256 }];
assert.equal(admit(parseExample(contradictoryExample).candidates[0].iterationPlan, planning).candidateValidation.code,
  'CANDIDATE_ITERATION_PLAN_FACT_CONFLICT', 'valid encoding must not weaken exact-value checks');
for (const operator of ['row_softmax', 'rms_norm', 'layer_norm', 'gemm']) {
  const scopedMission = { ...mission, operator, title: operator, hardware: ['C500'] };
  const catalog = buildIterationPlanningContext({ mission: scopedMission, roundFacts: original, runId: current.sourceRunId });
  const before = JSON.stringify(catalog);
  const prompt = buildCandidateGenerationPrompt({ mission: scopedMission, workspace: 'safe', goal: 'Propose one distinct edit', planningContext: catalog });
  const plan = parseExample(fullResultExample(prompt)).candidates[0].iterationPlan;
  assert.deepEqual(plan.evidenceRefs, [{ factId: catalog.facts[0].id, claimedValue: catalog.facts[0].value }]);
  assert.match(prompt, /exactly two keys: factId and claimedValue/);
  assert.match(prompt, /A bare fact-ID string is invalid/);
  assert.match(prompt, /The host will not fill or repair these fields/);
  assert.match(prompt, /only to demonstrate a nonempty, valid evidenceRefs encoding/);
  assert.equal(validateIterationPlan({ plan, planningContext: catalog, mission: scopedMission, candidate: current, sourceObservation: source(2) }).passed, true);
  assert.equal(JSON.stringify(catalog), before, 'rendering cannot change frozen facts/catalog identity');
}
const arrayCatalog = buildIterationPlanningContext({ mission, roundFacts: arrayLegacy, runId: current.sourceRunId });
// Make an existing array observation the first example fact while preserving its
// producer-owned catalog digest by selecting the whole actual catalog through
// the renderer; no claim is rewritten during parser/admission.
const arrayReference = { factId: arrayCatalog.facts.find(item => item.name === 'trace.block').id, claimedValue: [512, 1, 1] };
const arrayRaw = fullResultExample(buildCandidateGenerationPrompt({ mission, workspace: 'safe', goal: 'Use one observed array value', planningContext: arrayCatalog }));
arrayRaw.candidates[0].iterationPlan.evidenceRefs = [arrayReference];
assert.equal(evaluate(parseExample(arrayRaw).candidates[0].iterationPlan, arrayCatalog).passed, true);
const legacyPrompt = buildCandidateGenerationPrompt({ mission, workspace: 'safe', goal: 'Legacy generation' });
assert.doesNotMatch(legacyPrompt, /MUST include iterationPlan/);
const legacyRaw = fullResultExample(legacyPrompt);
assert.equal(Object.hasOwn(legacyRaw.candidates[0], 'iterationPlan'), false);
const legacyCandidate = parseExample(legacyRaw).candidates[0];
assert.equal(admit(legacyCandidate.iterationPlan, null).verifiedCandidates[0].iterationPlanning.status, 'not_recorded');
console.log('[iteration-plan] source-bound catalog, exact claims, final prompt JSON/parser/admission, legacy/degraded paths, bounded history and cross-operator contracts passed');


// Required acknowledgements bind source identity and literal diagnostic values,
// not the truth of arbitrary prose or a hardware performance conclusion.
const formalOracle = 'def run(inputs):\n    return formal_library(inputs)\n';
const formalDigest = contentDigest(formalOracle);
const formalMission = { ...mission, semanticSnapshot: { ...mission.semanticSnapshot, status: 'frozen',
  correctnessContract: { oracleDigest: formalDigest }, benchmarkContract: { baselineDigest: formalDigest },
  testSpec: { benchmark: { primaryProfile: 'primary' } } } };
const formalBaseline = { status: 'complete', kind: 'pytorch_reference', oracleRunPy: formalOracle,
  evidence: { runId: 'recorded-run-without-source-binding', liveHardware: true } };
const sourceCatalog = buildIterationPlanningContext({ mission: formalMission, baseline: formalBaseline, runId: current.sourceRunId });
assert.equal(sourceCatalog.requiredFactIds.length, 1);
const oracleFact = sourceCatalog.facts.find(f => f.id === sourceCatalog.requiredFactIds[0]);
assert.equal(oracleFact.value, formalDigest);
assert.equal(oracleFact.name, 'baseline.oracle.sourceDigest');
assert.equal(oracleFact.kind, 'source_identity');
assert.equal(oracleFact.scope.measurementSourceBinding, 'not_recorded');
assert.equal(oracleFact.binding.runId, undefined, 'a recorded run ID cannot certify measured oracle bytes');
const validateRequired = (plan, catalog=sourceCatalog) => validateIterationPlan({ plan, mission: formalMission,
  candidate: current, sourceObservation: source(2), planningContext: catalog });
assert.equal(validateRequired(valid()).code, 'CANDIDATE_ITERATION_PLAN_EVIDENCE_REQUIRED');
const acknowledged = { ...valid(), evidenceRefs: [{factId:oracleFact.id,claimedValue:formalDigest}] };
assert.equal(validateRequired(acknowledged).passed, true);
assert.equal(validateRequired({...acknowledged,evidenceRefs:[{factId:oracleFact.id,claimedValue:sha(11)}]}).code,
  'CANDIDATE_ITERATION_PLAN_FACT_CONFLICT');
// Run labels/measurements alone, conflicting full bytes, missing or conflicting
// semantic identities cannot manufacture a source-identity fact.
for (const [m,b] of [
  [formalMission,{...formalBaseline,oracleRunPy:''}],
  [formalMission,{...formalBaseline,oracleRunPy:formalOracle+'# different\n'}],
  [formalMission,{...formalBaseline,materializer:{result:{runPy:formalOracle+'# conflict'}}}],
  [{...formalMission,semanticSnapshot:{...formalMission.semanticSnapshot,correctnessContract:{}}},formalBaseline],
  [{...formalMission,semanticSnapshot:{...formalMission.semanticSnapshot,benchmarkContract:{baselineDigest:sha(99)}}},formalBaseline],
]) assert.deepEqual(buildIterationPlanningContext({mission:m,baseline:b,runId:current.sourceRunId}).requiredFactIds,[]);

const resourceHistory = () => {
  const input=facts(), row=input.history.rounds[0], tool=row.diagnostics.tracer;
  row.benchmark.oracleDigest=formalDigest; row.benchmark.sourceBinding.oracleDigest=formalDigest;
  tool.diagnosticContext.oracleDigest=formalDigest;
  tool.diagnosticContext.warmStateVerified=true;
  tool.diagnosticContext.tracePhase={status:'sample_window_verified',receiptHash:sha(61),reportSha256:sha(62),
    sourceFile:'trace/workload.json',scope:'marker-bracketed-dispatches-not-exclusive-role-attribution'};
  tool.events[0].phase='sample';
  return input;
};
const resourceCatalog = input => buildIterationPlanningContext({mission:formalMission,baseline:formalBaseline,
  roundFacts:input,runId:current.sourceRunId});
const mandatoryCatalog=resourceCatalog(resourceHistory());
assert.equal(mandatoryCatalog.requiredFactIds.length,4,'one source identity and three literal block axes only');
const requiredFacts=mandatoryCatalog.requiredFactIds.map(id=>mandatoryCatalog.facts.find(f=>f.id===id));
assert.deepEqual(requiredFacts.map(f=>f.value),[formalDigest,512,1,1]);
assert.ok(requiredFacts.slice(1).every(f=>f.scope.eventPhase==='sample' && f.binding.sourceRunId==='generation-1'));
assert.ok(!requiredFacts.some(f=>/total_threads|occupancy/.test(f.name)),'never derive launch resources');
const resourcePlan={...acknowledged,evidenceRefs:requiredFacts.map(f=>({factId:f.id,claimedValue:f.value})),
  priorAttempts:[{sourceRunId:'generation-1',candidateDigest:sha(1),difference:'A distinct experiment.'}]};
assert.equal(validateRequired(resourcePlan,mandatoryCatalog).passed,true);
const wrongThreads=structuredClone(resourcePlan);wrongThreads.evidenceRefs[1].claimedValue=256;
assert.equal(validateRequired(wrongThreads,mandatoryCatalog).code,'CANDIDATE_ITERATION_PLAN_FACT_CONFLICT');
const missingBlock=structuredClone(resourcePlan);missingBlock.evidenceRefs.splice(1,1);
assert.equal(validateRequired(missingBlock,mandatoryCatalog).code,'CANDIDATE_ITERATION_PLAN_EVIDENCE_REQUIRED');
for (const mutate of [
  t=>{t.events[0].phase='outside-sample';},t=>{t.events[0].phase='marker';},
  t=>{t.events.push(structuredClone(t.events[0]));},
  t=>{t.diagnosticContext.tracePhase.status='unknown';},
  t=>{t.diagnosticContext.warmStateVerified=false;},
  t=>{t.diagnosticContext.profile='small';},
  t=>{t.diagnosticContext.candidateSourceDigest=sha(99);},
]) {const input=resourceHistory();mutate(input.history.rounds[0].diagnostics.tracer);
  assert.deepEqual(resourceCatalog(input).requiredFactIds,[oracleFact.id],'ambiguous/setup/foreign observations cannot become mandatory block facts');}
const omittedSamples=resourceHistory();
omittedSamples.history.rounds[0].diagnostics.tracer.omittedEvents=27;
omittedSamples.history.rounds[0].diagnostics.tracer.eventCoverage={status:'complete',omittedMatchedDisplayEvents:9};
const boundedSampleCatalog=resourceCatalog(omittedSamples);
const boundedBlock=boundedSampleCatalog.facts.find(f=>f.name==='trace.block.x');
assert.equal(boundedBlock.scope.eventSelectionScope,'retained_event_projection_not_exclusive_workload');
assert.equal(boundedBlock.scope.omittedEvents,27,'selection cannot claim full-array workload uniqueness');
const missingAxis=resourceHistory();delete missingAxis.history.rounds[0].diagnostics.tracer.events[0].args.block.z;
assert.equal(resourceCatalog(missingAxis).requiredFactIds.length,3,'missing axes remain absent');
const oldOnly=resourceHistory();oldOnly.history.rounds.unshift(structuredClone(oldOnly.history.rounds[0]));
oldOnly.history.rounds[0].candidate.sourceObservation.binding.sourceRunId='foreign';
assert.deepEqual(resourceCatalog(oldOnly).requiredFactIds,[oracleFact.id],'never use an older source to fill latest missing resources');
const saturated=resourceHistory();saturated.history.rounds[0].diagnostics.tracer.events.push(...Array.from({length:8},(_,i)=>({
  ...structuredClone(saturated.history.rounds[0].diagnostics.tracer.events[0]),name:'setup-'+i,phase:'outside-sample'})));
const saturatedCatalog=resourceCatalog(saturated);
assert.equal(saturatedCatalog.requiredFactIds.length,4);
assert.ok(saturatedCatalog.history.omittedFacts,'the bounded catalog preserves priority facts before optional rows');
assert.ok(Buffer.byteLength(canonicalJson(saturatedCatalog))<=32*1024+128);
assert.ok(saturatedCatalog.requiredFactIds.every(id=>saturatedCatalog.facts.some(f=>f.id===id)));
for(const refs of [['absent'],[oracleFact.id,oracleFact.id],Array(5).fill(oracleFact.id)]){
 const {catalogDigest,...body}=sourceCatalog;body.requiredFactIds=refs;
 const invalid={...body,catalogDigest:contentDigest(canonicalJson(body))};
 assert.equal(validateRequired(acknowledged,invalid).code,'CANDIDATE_PLANNING_CONTEXT_CONFLICT');
}
const {requiredFactIds: _required,catalogDigest: _digest,...legacyBody}=sourceCatalog;
const legacyCatalog={...legacyBody,catalogDigest:contentDigest(canonicalJson(legacyBody))};
assert.equal(validateRequired(valid(),legacyCatalog).passed,true,'old frozen catalogs do not gain retrospective requirements');
const requiredPrompt=buildCandidateGenerationPrompt({mission:formalMission,workspace:'safe',goal:'Optimize',
 baseline:formalBaseline,planningContext:mandatoryCatalog});
assert.ok(requiredPrompt.includes(formalOracle),'render the complete formal oracle; do not infer its implementation with regex');
assert.match(requiredPrompt,/comparison oracle executes its own run\(inputs\)/);
assert.match(requiredPrompt,/requiredFactIds/);
assert.deepEqual(parseExample(fullResultExample(requiredPrompt)).candidates[0].iterationPlan.evidenceRefs,resourcePlan.evidenceRefs);
// Arbitrary prose is deliberately outside deterministic validation; copying the
// required facts is an acknowledgement, not a claim that every sentence is true.
assert.equal(validateRequired({...resourcePlan,hypothesis:'Unverified prose says 256 threads.'},mandatoryCatalog).passed,true);
console.log('[iteration-plan] frozen formal-oracle identity, bounded required references, unique sample block priority, exact values, unknowns and legacy compatibility passed');

// Controlled edits use the existing host source observation and validator. These
// CPU fixtures verify one bounded text replacement, not semantic causality or speed.
{
  const controlledMission={id:'controlled-generic',projectId:'p',semanticSnapshot:{digest:contentDigest('semantics')}};
  const parentDigest=contentDigest('parent');
  const original='BLOCK_N = 64\n\ndef run(x):\n    return x + 1\n';
  function controlledFixture(sourceFiles={'run.py':original}, before='BLOCK_N = 64', after='BLOCK_N = 32') {
    const child={files:Object.keys(sourceFiles).join(', '),patchDigest:contentDigest('child'),sourceRunId:'g2'};
    const parent=observeCandidateSource({mission:controlledMission,candidate:{patchDigest:parentDigest,sourceRunId:'g2'},
      sourceFiles,requiredFiles:Object.keys(sourceFiles)});
    const context=buildIterationPlanningContext({mission:controlledMission,runId:'g2',
      experimentStart:{mode:'controlled',patchDigest:parentDigest,sourceObservation:parent}});
    // These existing fixtures explicitly preserve the old frozen v1 contract.
    context.contractVersion='operator-studio.iteration-planning/v1';
    const {catalogDigest: oldDigest,...oldBody}=context;context.catalogDigest=contentDigest(canonicalJson(oldBody));
    const plan={schemaVersion:ITERATION_PLAN_SCHEMA,hypothesis:'Change only tile width.',
      changeScope:[{file:'run.py',symbol:'BLOCK_N',change:'Change one bounded fragment.'}],evidenceRefs:[],
      expectedEffect:{metric:'latency_p50',direction:'decrease',reason:'Unmeasured tile hypothesis.'},
      falsification:'Reject without qualified gain.',priorAttempts:[],assumptions:['No causal measurement exists.'],
      experiment:{parentPatchDigest:parentDigest,factor:'tile width',edit:{file:'run.py',before,after}}};
    return {plan,context,parent,child,evaluate:(value,files,catalog=context)=>validateIterationPlan({plan:value,
      planningContext:catalog,mission:controlledMission,candidate:child,sourceFiles:files})};
  }
  // New measured-parent catalogs bind the plan's named source run as well as
  // the actual starting patch. Legacy catalogs retain their existing shape.
  {
    const f=controlledFixture(), changed=original.replace('BLOCK_N = 64','BLOCK_N = 32');
    const parent={status:'measured',kind:'accepted_best',binding:{sourceRunId:'actual-parent'}};
    const {catalogDigest: ignored,...body}=f.context;
    const measuredBody={...body,experimentStart:{...body.experimentStart,parent}};
    const measured={...measuredBody,catalogDigest:contentDigest(canonicalJson(measuredBody))};
    const plan={...f.plan,experiment:{...f.plan.experiment,parentSourceRunId:'actual-parent'}};
    assert.equal(f.evaluate(plan,{'run.py':changed},measured).passed,true);
    assert.equal(f.evaluate(f.plan,{'run.py':changed},measured).code,'CANDIDATE_EXPERIMENT_PARENT_CONFLICT');
    assert.equal(f.evaluate({...plan,experiment:{...plan.experiment,parentSourceRunId:'narrated-but-not-starting-parent'}},
      {'run.py':changed},measured).code,'CANDIDATE_EXPERIMENT_PARENT_CONFLICT');
    const rebuildBody={...body,experimentStart:{...body.experimentStart,mode:'initial',parent:{status:'unavailable',reason:'no_measured_parent'}}};
    const rebuild={...rebuildBody,catalogDigest:contentDigest(canonicalJson(rebuildBody))};
    assert.equal(f.evaluate({...f.plan,experiment:{...f.plan.experiment,parentPatchDigest:contentDigest('wrong-parent')}},
      {'run.py':changed},rebuild).code,'CANDIDATE_EXPERIMENT_PARENT_CONFLICT');
    assert.equal(f.evaluate({...f.plan,experiment:undefined},{'run.py':changed},rebuild).passed,true,
      'reconstruction is allowed, without manufacturing a controlled measured parent');
  }
  const fixture=controlledFixture(), after=original.replace('BLOCK_N = 64','BLOCK_N = 32');
  const admitted=fixture.evaluate(fixture.plan,{'run.py':after});
  // Direct managed Runtime entries may have history but no roundId. The
  // host-controlled catalog still governs final workspace-observed admission.
  assert.equal(fixture.context.roundId,undefined);
  assert.notEqual(fixture.context.requireValidatedPlan,true);
  const observed=(value,files,catalog=fixture.context)=>validateIterationPlan({plan:value,
    planningContext:catalog,mission:controlledMission,candidate:fixture.child,
    sourceFiles:files,workspaceObserved:true});
  const unplanned=observed(null,{'run.py':after.replace('x + 1','x + 2')});
  assert.equal(unplanned.passed,false);
  assert.equal(unplanned.code,'CANDIDATE_ITERATION_PLAN_REQUIRED',
    'controlled host intent cannot use a legacy no-plan early return');
  const multiEdit=observed(fixture.plan,{'run.py':after.replace('x + 1','x + 2')});
  assert.equal(multiEdit.passed,false);
  assert.equal(multiEdit.code,'CANDIDATE_EXPERIMENT_CONTROLS_CHANGED');
  const observedSingle=observed(fixture.plan,{'run.py':after});
  assert.equal(observedSingle.passed,true);
  assert.equal(observedSingle.observation.controlledExperiment.authority,'bounded_source_replacement_only');
  for(const mode of [null,'initial','repair']) {
    const legacy=buildIterationPlanningContext({mission:controlledMission,runId:'g2',
      ...(mode ? {experimentStart:{...fixture.context.experimentStart,mode}} : {})});
    const compatible=observed(null,{'run.py':after.replace('x + 1','x + 2')},legacy);
    assert.equal(compatible.passed,true,'non-controlled degraded compatibility remains unchanged');
    assert.equal(compatible.observation.reason,'workspace_observed_without_structured_plan');
  }
  assert.equal(admitted.passed,true);
  assert.equal(admitted.observation.controlledExperiment.authority,'bounded_source_replacement_only');
  assert.equal(admitted.observation.controlledExperiment.parentPatchDigest,parentDigest);
  assert.deepEqual(admitted.observation.controlledExperiment.controls,[{file:'run.py',sourceControl:'exact_bytes'}]);
  assert.equal(fixture.evaluate(fixture.plan,{'run.py':after.replace('x + 1','x + 2')}).code,'CANDIDATE_EXPERIMENT_CONTROLS_CHANGED');
  const commented=fixture.evaluate(fixture.plan,{'run.py':'# revised comment\n'+after});
  assert.equal(commented.passed,true);
  assert.equal(commented.observation.controlledExperiment.controls[0].sourceControl,'existing_python_lexical_feature');
  assert.equal(fixture.evaluate(fixture.plan,{'run.py':after.replace('return x + 1','return x + 1  # ordinary inline note')}).passed,true);
  for(const modified of ['# coding: latin-1\n'+after, '#!/usr/bin/python3\n'+after,
    after.replace('return x + 1','return "# an executable string"'),after.replace('    return',' return')])
    assert.equal(fixture.evaluate(fixture.plan,{'run.py':modified}).code,'CANDIDATE_EXPERIMENT_CONTROLS_CHANGED',
      'directives, string values and Python indentation remain executable controls');
  assert.equal(fixture.evaluate({...fixture.plan,experiment:undefined},{'run.py':after}).code,'CANDIDATE_EXPERIMENT_REQUIRED');
  assert.equal(fixture.evaluate({...fixture.plan,experiment:{...fixture.plan.experiment,parentPatchDigest:contentDigest('wrong')}},
    {'run.py':after}).code,'CANDIDATE_EXPERIMENT_PARENT_CONFLICT');
  const foreignParent=structuredClone(fixture.context);
  foreignParent.experimentStart.sourceObservation.binding.missionId='foreign';
  const {catalogDigest: discardedDigest,...foreignBody}=foreignParent;
  const foreignCatalog={...foreignBody,catalogDigest:contentDigest(canonicalJson(foreignBody))};
  assert.equal(fixture.evaluate(fixture.plan,{'run.py':after},foreignCatalog).code,'CANDIDATE_EXPERIMENT_PARENT_CONFLICT');
  assert.equal(fixture.evaluate(fixture.plan,{'run.py':after,'extra.py':'x=3'}).code,'CANDIDATE_EXPERIMENT_CONTROLS_CHANGED');
  assert.equal(fixture.evaluate(fixture.plan,{'run.py':original}).code,'CANDIDATE_EXPERIMENT_EDIT_AMBIGUOUS');
  assert.equal(fixture.evaluate(fixture.plan,{'run.py':after+'BLOCK_N = 32\n'}).code,'CANDIDATE_EXPERIMENT_EDIT_AMBIGUOUS');
  const repeated=controlledFixture({'run.py':original+'BLOCK_N = 64\n'});
  assert.equal(repeated.evaluate(repeated.plan,{'run.py':after+'BLOCK_N = 64\n'}).code,'CANDIDATE_EXPERIMENT_EDIT_AMBIGUOUS');
  const helper='def helper(x):\n    return x * 2\n';
  const multiple=controlledFixture({'run.py':original,'helper.py':helper});
  assert.equal(multiple.evaluate(multiple.plan,{'run.py':after,'helper.py':helper}).passed,true);
  assert.equal(multiple.evaluate(multiple.plan,{'run.py':after,'helper.py':'# nonexecuting note\n'+helper}).passed,true);
  assert.equal(multiple.evaluate(multiple.plan,{'run.py':after,'helper.py':helper.replace('* 2','* 3')}).code,'CANDIDATE_EXPERIMENT_CONTROLS_CHANGED');
  assert.equal(multiple.evaluate(multiple.plan,{'run.py':after}).code,'CANDIDATE_EXPERIMENT_CONTROLS_CHANGED');
  assert.equal(multiple.evaluate({...multiple.plan,changeScope:[...multiple.plan.changeScope,{file:'helper.py',change:'Second variable.'}]},
    {'run.py':after,'helper.py':helper}).code,'CANDIDATE_EXPERIMENT_SCOPE_CONFLICT');
  assert.equal(normalizeIterationPlan({...fixture.plan,experiment:{...fixture.plan.experiment,factors:['another']}}),null);
  assert.equal(normalizeIterationPlan({...fixture.plan,experiment:{...fixture.plan.experiment,
    edit:{...fixture.plan.experiment.edit,before:'x'.repeat(4097)}}}),null);
  // JavaScript replacement tokens are literal source bytes, never templates.
  // A callback replacement must preserve the parent even for these characters.
  for(const token of ['$&','$`','$$']) {
    const before=`VALUE = "${token}"`, replacement='VALUE = "optimized"';
    const parent=`PREFIX = 1\n${before}\ndef run(x):\n    return x + PREFIX\n`;
    const child=parent.replace(before,()=>replacement);
    const literal=controlledFixture({'run.py':parent},before,replacement);
    const result=literal.evaluate(literal.plan,{'run.py':child});
    assert.equal(result.passed,true,`declared literal ${token} must reconstruct exactly, without replacement expansion`);
    assert.equal(result.observation.controlledExperiment.beforeDigest,contentDigest(before));
    assert.equal(literal.evaluate(literal.plan,{'run.py':child.replace('PREFIX = 1','PREFIX = 2')}).code,
      'CANDIDATE_EXPERIMENT_CONTROLS_CHANGED',`literal ${token} cannot hide a second executable change`);
    const inverse=controlledFixture({'run.py':child},replacement,before);
    assert.equal(inverse.evaluate(inverse.plan,{'run.py':parent}).passed,true,'literal search text must also remain literal');
  }
}
console.log('[iteration-plan] one bounded edit preserves all other executable source; literal replacement tokens, parent identity, ambiguity and existing Python comment allowance covered');

// Producer-shaped regression for three real counter pairs that arrived in
// diagnostic feedback but were omitted after optional trace metadata filled the
// bounded catalog. Values are observations of old sources, never new verdicts.
const counterPressureHistory = (cycles, waves) => {
  const input = resourceHistory(), row = input.history.rounds[0];
  row.benchmark.profiles = ['primary', 'small', 'boundary'].map((profile, i) => ({
    profile, value: 50+i, p95: 52+i, min: 48+i, max: 55+i, samples: 200,
    unit: 'us', metric: 'latency_p50', settled: true, timing: { samplesUnit: 'count' },
  }));
  const trace = row.diagnostics.tracer;
  trace.events.push(...Array.from({length: 7}, (_, i) => ({
    ...structuredClone(trace.events[0]), name: 'setup-'+i, phase: 'outside-sample',
  })));
  const dc = structuredClone(trace.diagnosticContext);
  Object.assign(dc, { toolVersion: '3.8.1.4', eventScope: null, tracePhase: null,
    warmStateVerified: true,
    phaseVerificationScope: 'runtime-api-and-same-invocation-marker-counts-not-timestamp-or-exclusive-role-attribution',
    phaseEvidence: { receiptHash: sha(77) },
    kernelSelection: { attribution: 'marker-bracketed-dispatches-not-exclusive-role-attribution' },
  });
  row.diagnostics.profiler = {
    usableForOptimization: true, bound: true, comparisonUsable: false,
    warmupRangeObserved: true, binding: structuredClone(row.benchmark.sourceBinding.binding),
    diagnosticContext: dc, kernels: [{ kernelName: 'workload', metrics: [
      { name: 'Total Cycles', value: cycles, unit: 'Kcycles' },
      { name: 'Achieved waves', value: waves, unit: 'count' },
    ] }],
  };
  return input;
};
const observedCounterPairs = [[1149.299,2304],[1138.127,2304],[1220.446,128]];
for (const [cycles,waves] of observedCounterPairs) {
  const input = counterPressureHistory(cycles,waves), before = JSON.stringify(input);
  const catalog = resourceCatalog(input), counters = catalog.facts.filter(f=>f.kind==='counter_observation');
  assert.equal(counters.length,2,'valid requested counters survive optional trace/hardware pressure');
  assert.deepEqual(catalog.requiredFactIds,mandatoryCatalog.requiredFactIds,'required source/trace IDs do not change');
  assert.equal(catalog.facts.filter(f=>f.kind==='benchmark_observation').length,15,'all three formal profiles precede optional diagnostics');
  for (const [name,value,unit] of [['Total Cycles',cycles,'Kcycles'],['Achieved waves',waves,'count']]) {
    const actual=counters.find(f=>f.name===name), row=input.history.rounds[0], tool=row.diagnostics.profiler;
    const expected={kind:'counter_observation',name,value,unit,
      binding:{...row.benchmark.sourceBinding.binding,role:'candidate',profile:'primary',
        executedSourceDigest:tool.diagnosticContext.executedSourceDigest,inputFingerprint:tool.diagnosticContext.inputFingerprint},
      scope:{tool:'profiler',toolVersion:'3.8.1.4',eventScope:'unknown',warmupRangeObserved:true,comparisonUsable:false,
        warmStateVerified:true,phaseVerificationScope:tool.diagnosticContext.phaseVerificationScope,
        phaseReceiptHash:sha(77),tracePhase:null,kernelAttribution:tool.diagnosticContext.kernelSelection.attribution,
        kernelName:'workload',kernelIndex:0}};
    const expectedId='fact:'+contentDigest(canonicalJson(expected)).replace(/^sha256:/,'');
    assert.deepEqual(actual,{...expected,id:expectedId},'literal value/unit/complete source and phase scope preserve fact identity');
  }
  const cited={...resourcePlan,evidenceRefs:[...resourcePlan.evidenceRefs,{factId:counters[0].id,claimedValue:counters[0].value}]};
  assert.equal(validateRequired(cited,catalog).passed,true,'existing admission can resolve a bounded counter citation');
  assert.ok(catalog.facts.length<=64 && Buffer.byteLength(canonicalJson(catalog))<=32*1024);
  assert.equal(catalog.history.omittedFacts,true);
  assert.equal(JSON.stringify(input),before,'producer history remains immutable');
}
// Unbound, foreign-source and unusable data must not gain facts by reordering.
for (const mutate of [
  p=>{p.bound=false;},p=>{p.usableForOptimization=false;},
  p=>{p.binding.taskId='foreign';},p=>{p.binding.sourceRunId='foreign';},
  p=>{p.diagnosticContext.candidateSourceDigest=sha(97);},
  p=>{p.diagnosticContext.executedSourceDigest=sha(98);},
  p=>{p.diagnosticContext.profile='foreign-profile';},
]) {
  const input=counterPressureHistory(...observedCounterPairs[0]);mutate(input.history.rounds[0].diagnostics.profiler);
  assert.ok(resourceCatalog(input).facts.every(f=>f.kind!=='counter_observation'));
}
const traceOnlyPressure=counterPressureHistory(...observedCounterPairs[0]);
delete traceOnlyPressure.history.rounds[0].diagnostics.profiler;
assert.ok(resourceCatalog(traceOnlyPressure).facts.every(f=>f.kind!=='counter_observation'));
assert.deepEqual(resourceCatalog(traceOnlyPressure).requiredFactIds,mandatoryCatalog.requiredFactIds);
const coldCounters=counterPressureHistory(...observedCounterPairs[0]);
Object.assign(coldCounters.history.rounds[0].diagnostics.profiler,{warmupRangeObserved:false});
Object.assign(coldCounters.history.rounds[0].diagnostics.profiler.diagnosticContext,{warmStateVerified:false,phaseEvidence:null});
const coldCatalog=resourceCatalog(coldCounters), coldFact=coldCatalog.facts.find(f=>f.kind==='counter_observation');
assert.equal(coldFact.scope.warmStateVerified,false,'cold remains explicitly cold, never relabelled as warm');
assert.equal(coldFact.scope.warmupRangeObserved,false);
assert.equal(coldFact.scope.phaseReceiptHash,null);
assert.ok(!coldCatalog.requiredFactIds.includes(coldFact.id),'optional counters do not become mandatory observations or Gate evidence');
// A previously frozen catalog is validated as stored, never rebuilt or backfilled.
const oldCounterBody=structuredClone(resourceCatalog(counterPressureHistory(...observedCounterPairs[0])));
delete oldCounterBody.catalogDigest;oldCounterBody.facts=oldCounterBody.facts.filter(f=>f.kind!=='counter_observation');
const oldCounterCatalog={...oldCounterBody,catalogDigest:contentDigest(canonicalJson(oldCounterBody))};
const oldCounterBefore=canonicalJson(oldCounterCatalog);
assert.equal(validateRequired(resourcePlan,oldCounterCatalog).passed,true);
assert.equal(canonicalJson(oldCounterCatalog),oldCounterBefore);
console.log('[iteration-plan] producer counter values survive bounded optional trace pressure; complete fact identity, admission, foreign/cold/trace-only and old catalog boundaries preserved');

// New catalogs certify a source scalar location; older catalogs keep v1 rules.
{
 const m={id:'scalar-v2',projectId:'p',semanticSnapshot:{digest:contentDigest('scalar semantics')}};
 const scalar=(parent,child,{factor='run.py:L1:BLOCK',before=parent,after=child,version=ITERATION_PLANNING_VERSION,file='run.py',other={},actualOther=other,mutateCatalog=null}={})=>{
  const patch=contentDigest('scalar parent'),candidate={files:[file,...Object.keys(other)].join(', '),patchDigest:contentDigest(child),sourceRunId:'scalar-run'};
  const source=observeCandidateSource({mission:m,candidate:{patchDigest:patch,sourceRunId:'scalar-run'},sourceFiles:{[file]:parent,...other},requiredFiles:[file,...Object.keys(other)]});
  const frozen=buildIterationPlanningContext({mission:m,runId:candidate.sourceRunId,experimentStart:{mode:'controlled',patchDigest:patch,sourceObservation:source}});
  const {catalogDigest,...body}=frozen,catalog={...body,contractVersion:version};catalog.catalogDigest=contentDigest(canonicalJson(catalog));
  if(mutateCatalog) mutateCatalog(catalog);
  const plan={schemaVersion:ITERATION_PLAN_SCHEMA,hypothesis:'One numeric parameter.',changeScope:[{file,change:'Only one binding.'}],evidenceRefs:[],expectedEffect:{metric:'latency',direction:'decrease',reason:'Hypothesis only.'},falsification:'Reject without measurement.',priorAttempts:[],assumptions:['No gain established.'],experiment:{parentPatchDigest:patch,factor,edit:{file,before,after}}};
  return validateIterationPlan({mission:m,candidate,planningContext:catalog,plan,sourceFiles:{[file]:child,...actualOther}});
 };
 assert.equal(ITERATION_PLANNING_VERSION,'operator-studio.iteration-planning/v2');
 const one=scalar('BLOCK = 64\n','BLOCK = 32\n');
 assert.equal(one.passed,true);assert.equal(one.observation.controlledExperiment.authority,'single_source_numeric_parameter');
 assert.equal(one.observation.controlledExperiment.parameter.symbol,'BLOCK');
 const ifExpression='def launch(BLOCK):\n    return 8 if BLOCK > 1024 else 4\n';
 const conditional=scalar(ifExpression,ifExpression.replace('> 1024','> 2048'),{factor:'run.py:L2:BLOCK'});
 assert.equal(conditional.passed,true,'a conditional expression retains the existing named comparison-bound contract');
 assert.equal(conditional.observation.controlledExperiment.parameter.kind,'comparison_bound');
 assert.equal(conditional.observation.controlledExperiment.parameter.before,'1024');
 assert.equal(conditional.observation.controlledExperiment.parameter.after,'2048');
 for(const changed of [ifExpression.replace('return 8','return 16'),ifExpression.replace('else 4','else 2'),
  ifExpression.replace('> 1024','> 2048').replace('return 8','return 16'),ifExpression.replace('> 1024','>= 2048')])
  assert.equal(scalar(ifExpression,changed,{factor:'run.py:L2:BLOCK'}).passed,false,'branch numbers or a second source change are not a scalar-bound edit');
 assert.equal(scalar(ifExpression.replace('> 1024','> LIMIT'),ifExpression.replace('> 1024','> 2048'),
  {factor:'run.py:L2:BLOCK'}).passed,false,'variable to literal is not a numeric-token substitution');
 assert.equal(scalar('BLOCK = 64\n','BLOCK = 32\n',{factor:'tile width'}).code,'CANDIDATE_EXPERIMENT_PARAMETER_CONFLICT');
 for(const [parent,child,options] of [
  ['BLOCK = 64\n','BLOCK = 32 \n',{}],
  ['BLOCK = 64\nOTHER = 4\n','BLOCK = 32\nOTHER = 8\n',{}],
  ['BLOCK = 64\n','BLOCK = 32+1\n',{}],
  ['# BLOCK = 64\n','# BLOCK = 32\n',{}],
  ['text = "BLOCK = 64"\n','text = "BLOCK = 32"\n',{}],
  ['f"BLOCK = 64"\n','f"BLOCK = 32"\n',{}],
  ['BLOCK = 64\n','BLOCK = 32\n',{factor:'run.py:L2:BLOCK'}],
  ['BLOCK = 64\n','BLOCK = 32\n',{factor:'run.py:L1:OTHER'}],
  ['BLOCK = 64\n','BLOCK = 32\n',{factor:'other.py:L1:BLOCK'}],
  ['BLOCK = 64\n','BLOCK = 32\n',{file:'run.cpp',factor:'run.cpp:L1:BLOCK'}],
  ['f(BLOCK=64,BLOCK=128)\n','f(BLOCK=32,BLOCK=128)\n',{}],
  ['while BLOCK < 64 or BLOCK > 128:\n pass\n','while BLOCK < 32 or BLOCK > 128:\n pass\n',{}],
  ['while BLOCK < 64:\n pass\n','while BLOCK <= 32:\n pass\n',{}],
  ['while BLOCK < 64:\n pass\n','while BLOCK < 32 + 1:\n pass\n',{}],
  ['TABLE = {"a":64}\n','TABLE = {"a":32}\n',{factor:'run.py:L1:TABLE'}],
  ['while n + BLOCK < 64:\n pass\n','while n + BLOCK < 32:\n pass\n',{}],
  ['BLOCK = 64\n','BLOCK = 32\n',{other:{'helper.py':'x=1\n'},actualOther:{'helper.py':'x=2\n'}}],
  ['BLOCK = 64\n','BLOCK = 32\n',{mutateCatalog:c=>c.experimentStart.sourceObservation.binding.missionId='foreign'}],
  ['BLOCK = 64\n','BLOCK = 1e999\n',{}],
  ['BLOCK = 01\n','BLOCK = 02\n',{}],
  ['BLOCK = 64\n','BLOCK = 3j\n',{}],
  ['BLOCK = 64\n','BLOCK = 32\n# additional whitespace/comment\n',{}],
  ['def f(BLOCK=64):\n pass\n','def f(BLOCK=32):\n pass\n',{}],
 ]) assert.equal(scalar(parent,child,options).passed,false,JSON.stringify({parent,child,options}));
 for(const [parent,child,factor,kind] of [
  ['f(BLOCK=64)\n','f(BLOCK=32)\n','run.py:L1:BLOCK','call_keyword'],
  ['while n > 1 and BLOCK < 64:\n pass\n','while n > 1 and BLOCK < 32:\n pass\n','run.py:L1:BLOCK','comparison_bound'],
  ['if x:\n    num_warps = 8\n','if x:\n    num_warps = 16\n','run.py:L2:num_warps','named_assignment'],
 ]) {const result=scalar(parent,child,{factor});assert.equal(result.passed,true,JSON.stringify(result));assert.equal(result.observation.controlledExperiment.parameter.kind,kind);}
 const displayParent=observeCandidateSource({mission:m,candidate:{patchDigest:contentDigest('parent'),sourceRunId:'scalar-run'},sourceFiles:{'run.py':'BLOCK = 64\n'},requiredFiles:['run.py']});
 const display=buildIterationPlanningContext({mission:m,runId:'scalar-run',experimentStart:{mode:'controlled',patchDigest:contentDigest('parent'),sourceObservation:displayParent}});
 const currentPrompt=buildCandidateGenerationPrompt({mission:m,workspace:'safe',goal:'Optimize',planningContext:display});
 assert.match(currentPrompt,/v2 controlled source-parameter/);assert.match(currentPrompt,/<file>:L<parent-line-number>:<symbol>/);
 assert.match(currentPrompt,/every other source byte exactly unchanged/);
 const oldPrompt=buildCandidateGenerationPrompt({mission:m,workspace:'safe',goal:'Optimize',planningContext:{...display,contractVersion:'operator-studio.iteration-planning/v1'}});
 assert.match(oldPrompt,/conservative Python comment feature/);assert.doesNotMatch(oldPrompt,/v2 controlled source-parameter/);
 for(const file of ['kernel.cu','kernel.cpp','kernel.maca']) {
  const patch=contentDigest('foreign-language-parent');
  const observed=observeCandidateSource({mission:m,candidate:{patchDigest:patch,sourceRunId:'scalar-run'},sourceFiles:{[file]:'int BLOCK = 64;\n'},requiredFiles:[file]});
  const compatible=buildIterationPlanningContext({mission:m,runId:'scalar-run',experimentStart:{mode:'controlled',patchDigest:patch,sourceObservation:observed}});
  assert.equal(compatible.contractVersion,'operator-studio.iteration-planning/v1');
  assert.ok(compatible.limitations.some(value=>value.includes('unsupported')));
  const kept=scalar('int BLOCK = 64;\n','int BLOCK = 32;\n',{file,factor:'old bounded language edit',version:'operator-studio.iteration-planning/v1'});
  assert.equal(kept.passed,true);assert.equal(kept.observation.controlledExperiment.authority,'bounded_source_replacement_only');
 }
 const mixed=observeCandidateSource({mission:m,candidate:{patchDigest:contentDigest('mixed'),sourceRunId:'scalar-run'},sourceFiles:{'run.py':'BLOCK = 64\n','kernel.cpp':'int x=1;\n'},requiredFiles:['run.py','kernel.cpp']});
 assert.equal(buildIterationPlanningContext({mission:m,runId:'scalar-run',experimentStart:{mode:'controlled',patchDigest:contentDigest('mixed'),sourceObservation:mixed}}).contractVersion,'operator-studio.iteration-planning/v1');
 const old=scalar('BLOCK = 64\n','BLOCK = 32\n# old lexical allowance\n',{factor:'old prose',version:'operator-studio.iteration-planning/v1',before:'BLOCK = 64',after:'BLOCK = 32'});
 assert.equal(old.passed,true);assert.equal(old.observation.contractVersion,'operator-studio.iteration-planning/v1');
 assert.equal(old.observation.controlledExperiment.authority,'bounded_source_replacement_only');
}
console.log('[iteration-plan] v2 numeric source location, exact bytes and frozen v1 compatibility covered');

// P4 independent contract tests. This appendix preserves all legacy assertions.
// A normalized plan records intent; it proves no execution or hardware effect.
{
  const failures = [];
  const check = async (name, body) => { try { await body(); console.log('[p4-knowledge-plan] PASS ' + name); }
    catch (error) { failures.push({ name, error }); console.error('[p4-knowledge-plan] FAIL ' + name + ': ' + error.stack); } };
  const use = () => ({ knowledge: { id: 'knowledge-p4', version: 1 }, action: 'Change only BLOCK.',
    singleVariableIntent: { factor: 'run.py:L1:BLOCK', parameters: { BLOCK: 32 } },
    expectedObservation: 'Observe qualified latency after correctness.', failureCondition: 'Reject incorrect or slower result.',
    implementation: { changeScopeIndex: 0, experimentFactor: 'run.py:L1:BLOCK' } });
  await check('optional intent keeps old plan identity and exact bounded reference', () => {
    const old = valid(), frozen = canonicalJson(old), normalized = normalizeIterationPlan(old);
    assert.ok(normalized); assert.equal(Object.hasOwn(normalized, 'knowledgeUse'), false);
    assert.equal(canonicalJson(old), frozen);
    const input = { ...valid(), knowledgeUse: [use()] }, before = canonicalJson(input);
    const kept = normalizeIterationPlan(input);
    assert.ok(kept); assert.deepEqual(kept.knowledgeUse, input.knowledgeUse);
    assert.equal(canonicalJson(input), before, 'normalization cannot rewrite the Agent declaration');
  });
  await check('ID alone, empty action, missing intent and malformed mappings are not use declarations', () => {
    const cases = [{ knowledge: { id: 'knowledge-p4', version: 1 } }, { ...use(), action: '' },
      { ...use(), action: '   ' }, { ...use(), expectedObservation: '' }, { ...use(), failureCondition: '' },
      { ...use(), singleVariableIntent: null }, { ...use(), implementation: null },
      { ...use(), implementation: { changeScopeIndex: -1, experimentFactor: 'run.py:L1:BLOCK' } },
      { ...use(), implementation: { changeScopeIndex: 8, experimentFactor: 'run.py:L1:BLOCK' } },
      { ...use(), singleVariableIntent: { factor: 'run.py:L1:BLOCK', parameters: { BLOCK: Infinity } } },
      { ...use(), knowledge: { id: 'knowledge-p4', version: 0 } }];
    for (const entry of cases) assert.equal(normalizeIterationPlan({ ...valid(), knowledgeUse: [entry] }), null, JSON.stringify(entry));
    assert.equal(normalizeIterationPlan({ ...valid(), knowledgeUse: [use(), use()] }), null, 'same exact guidance reference cannot duplicate adoption');
    assert.equal(normalizeIterationPlan({ ...valid(), knowledgeUse: Array.from({ length: 8 }, (_, i) => ({ ...use(), knowledge: { id: 'k' + i, version: 1 } })) }), null);
  });
  await check('unknown reference cannot acquire authority without a host frozen catalog', () => {
    const catalog = buildIterationPlanningContext({ mission, runId: current.sourceRunId });
    const before = canonicalJson(catalog);
    const rejected = evaluate({ ...valid(), knowledgeUse: [use()] }, catalog);
    assert.equal(rejected.passed, false);
    assert.equal(rejected.code, 'CANDIDATE_KNOWLEDGE_REFERENCE_UNKNOWN');
    assert.equal(canonicalJson(catalog), before);
  });
  if (failures.length) { process.exitCode = 1; console.error(new AggregateError(failures.map(value => value.error), 'P4 knowledge-plan failures: ' + failures.map(value => value.name).join('; '))); }
}
// P4: run the existing catalog/parser/source admission path with real frozen
// repository context and a single explicit numeric edit. No effect is inferred.
{
  const c = await import('../client-runtime/experience-contract.mjs');
  const { inspectCandidateDiff } = await import('../client-runtime/candidate-generation/admission.mjs');
  const failures = [];
  const check = async (name, body) => { try { await body(); console.log('[p4-knowledge-admission] PASS ' + name); }
    catch (error) { failures.push({ name, error }); console.error('[p4-knowledge-admission] FAIL ' + name + ': ' + error.stack); } };
  const owner = { id: 'mission-knowledge-admission', projectId: 'project-knowledge-admission', implementation: null,
    semanticSnapshot: { digest: contentDigest('P4 independent fixed semantics') } };
  const roundId = owner.id + ':round:1', runId = 'knowledge-generation';
  const store = c.emptyExperienceStore(), now = '2026-10-20T12:00:00.000Z';
  const guidance = c.appendExperience(store, { projectId: owner.projectId, title: 'A parameter experiment',
    content: 'GUIDANCE_CONTENT_MUST_NOT_ENTER_REFERENCE_CATALOG', author: 'independent-fixture' }, { id: 'knowledge-p4', now }).result.experience;
  const frozen = c.retrieveExperienceContext(store, { projectId: owner.projectId, missionId: owner.id, roundId }, { now });
  const parentText = 'BLOCK = 64\ndef run(x):\n    return x\n', childText = parentText.replace('BLOCK = 64', 'BLOCK = 32');
  const parentDigest = contentDigest('P4 original parent diff');
  const parentSource = observeCandidateSource({ mission: owner, candidate: { patchDigest: parentDigest, sourceRunId: runId },
    sourceFiles: { 'run.py': parentText }, requiredFiles: ['run.py'] });
  const catalog = buildIterationPlanningContext({ mission: owner, runId, roundId, requireValidatedPlan: true,
    experienceContext: frozen, experimentStart: { mode: 'controlled', patchDigest: parentDigest, sourceObservation: parentSource } });
  const factor = 'run.py:L1:BLOCK';
  const use = { knowledge: { id: guidance.id, version: guidance.version }, action: 'Change only BLOCK from 64 to 32.',
    singleVariableIntent: { factor, parameters: { BLOCK: 32 } }, expectedObservation: 'Compare the original qualified latency.',
    failureCondition: 'Correctness fails or comparison does not improve.', implementation: { changeScopeIndex: 0, experimentFactor: factor } };
  const plan = { ...valid(), changeScope: [{ file: 'run.py', symbol: 'BLOCK', change: 'Change one numeric binding.' }],
    experiment: { parentPatchDigest: parentDigest, factor, edit: { file: 'run.py', before: 'BLOCK = 64', after: 'BLOCK = 32' } }, knowledgeUse: [use] };
  const rawDiff = 'diff --git a/run.py b/run.py\n--- a/run.py\n+++ b/run.py\n@@ -1 +1 @@\n-BLOCK = 64\n+BLOCK = 32\n';
  const manifest = { dirty: true, changedFiles: ['run.py'], diff: rawDiff, digest: contentDigest(rawDiff) };
  const inspect = (value = plan) => inspectCandidateDiff({ agentResult: { candidates: [{ id: 'agent-knowledge', files: 'run.py', iterationPlan: value }],
    recommendedCandidate: 'agent-knowledge' }, manifest, provider, runId });
  const finalize = (admission = inspect(), files = { 'run.py': childText }) => finalizeCandidateAdmission({ mission: owner,
    admission, workspaceFiles: Object.keys(files), entryContent: files['run.py'], sourceFiles: files,
    planningContext: catalog, runHistory: [], round: 0, provider });
  await check('catalog copies only authorized exact references and rejects foreign contexts', () => {
    assert.deepEqual(catalog.knowledgeCatalog, { contextId: frozen.contextId, repositoryRevision: frozen.repositoryRevision, roundId,
      items: [{ id: guidance.id, version: 1, useAs: 'suggestion' }] });
    assert.equal(JSON.stringify(catalog).includes('GUIDANCE_CONTENT_MUST_NOT_ENTER_REFERENCE_CATALOG'), false);
    const legacy = buildIterationPlanningContext({ mission: owner, runId, roundId });
    assert.equal(Object.hasOwn(legacy, 'knowledgeCatalog'), false);
    assert.equal(canonicalJson(buildIterationPlanningContext({ mission: owner, runId, roundId, experienceContext: null })), canonicalJson(legacy));
    for (const changed of [{ ...frozen, missionId: 'foreign' }, { ...frozen, roundId: 'foreign' }, { ...frozen, contextId: sha(43) }]) {
      assert.throws(() => buildIterationPlanningContext({ mission: owner, runId, roundId, experienceContext: changed }), e => e.code === 'EXPERIENCE_CONTEXT_INVALID');
    }
    const prompt = buildCandidateGenerationPrompt({ mission: owner, workspace: 'safe', goal: 'Inspect optional advice', planningContext: catalog });
    assert.match(prompt, /An unmeasured hardware effect or unknown performance benefit does not by itself require non-use/u);
    assert.match(prompt, /obey the original applicability conditions and host restrictedView/u);
    assert.match(prompt, /merely consulted, or did not inform your chosen change, knowledgeNotUsed remains valid/u);
    assert.match(prompt, /In initial or repair mode, optional experiment supports source-mapped usage only when parentPatchDigest equals the actual host-captured start/u);
    assert.match(prompt, /unique before\/after edit reconstructs the complete captured source file set with every other byte unchanged/u);
    assert.match(prompt, /Without original edit proof, usage stays planned/u);
    assert.match(prompt, /knowledgeUse alone does not supply this proof/u);
    assert.match(prompt, /absent or unavailable proof must remain planned even when source was changed/u);
    assert.match(prompt, /does not establish a controlled experiment, numeric parameter identity, causality or performance/u);
    assert.match(prompt, /Keep unused knowledgeUse:\[\]; do not force knowledge adoption/u);
    assert.match(prompt, /singleVariableIntent\.factor and implementation\.experimentFactor must be exactly the same string; when experiment is present, experiment\.factor must equal both/u);
    assert.match(prompt, /check_candidate passed means validation passed, not applied use/u);
    assert.match(prompt, /Read planning\.knowledgeUse sourceEditMapped and reason/u);
    assert.match(prompt, /do not delete a genuine experiment proof merely to make a mapping error disappear/u);
  });
  await check('fresh disposition catalog permits explicit non-use without inventing adopted knowledge', () => {
    const options = { mission: owner, runId, roundId, experienceContext: frozen };
    const legacy = buildIterationPlanningContext(options), fresh = buildIterationPlanningContext({ ...options, requireKnowledgeDisposition: true });
    assert.equal(Object.hasOwn(legacy.knowledgeCatalog, 'dispositionRequired'), false);
    assert.deepEqual(buildIterationPlanningContext({ ...options, requireKnowledgeDisposition: false }), legacy);
    assert.equal(fresh.knowledgeCatalog.dispositionRequired, true);
    assert.equal(Object.hasOwn(buildIterationPlanningContext({ mission: owner, runId, roundId, requireKnowledgeDisposition: true }), 'knowledgeCatalog'), false);
    const emptyContext = c.retrieveExperienceContext(c.emptyExperienceStore(), { projectId: owner.projectId, missionId: owner.id, roundId }, { now });
    assert.equal(Object.hasOwn(buildIterationPlanningContext({ ...options, experienceContext: emptyContext, requireKnowledgeDisposition: true }).knowledgeCatalog, 'dispositionRequired'), false);
    const unused = { ...valid(), knowledgeUse: [], knowledgeNotUsed: [{ knowledge: { id: guidance.id, version: guidance.version }, reason: 'Use an independently chosen implementation; this advice is not adopted.' }] };
    const raw = inspect().verifiedCandidates[0];
    const evaluateDisposition = (value, planningContext = fresh, extra = {}) => validateIterationPlan({ plan: value, planningContext, mission: owner, candidate: raw, ...extra });
    const accepted = evaluateDisposition(unused);
    assert.equal(accepted.passed, true, JSON.stringify(accepted));
    assert.deepEqual(accepted.observation.knowledgeUse, []);
    assert.deepEqual(accepted.observation.knowledgeNotUsed, unused.knowledgeNotUsed);
    assert.equal(accepted.observation.controlledExperiment, undefined); assert.equal(accepted.observation.sourceEdit, undefined);
    accepted.observation.knowledgeNotUsed[0].reason = 'Changed observation copy';
    assert.notEqual(accepted.observation.knowledgeNotUsed[0].reason, unused.knowledgeNotUsed[0].reason);
    const proseOnly = { ...valid(), assumptions: ['Consulted the cited document, but no structured disposition was supplied.'], knowledgeUse: [] };
    assert.equal(evaluateDisposition(proseOnly).code, 'CANDIDATE_KNOWLEDGE_DISPOSITION_REQUIRED');
    assert.equal(evaluateDisposition({ ...valid(), knowledgeUse: [], knowledgeNotUsed: [] }).code, 'CANDIDATE_KNOWLEDGE_DISPOSITION_REQUIRED');
    assert.equal(evaluateDisposition(undefined, fresh, { workspaceObserved: true }).code, 'CANDIDATE_ITERATION_PLAN_REQUIRED');
    assert.equal(evaluateDisposition(proseOnly, fresh, { workspaceObserved: true }).code, 'CANDIDATE_KNOWLEDGE_DISPOSITION_REQUIRED');
    assert.equal(evaluateDisposition(undefined, legacy, { workspaceObserved: true }).observation.status, 'unavailable');
    const old = { ...valid(), knowledgeUse: [] }, oldBytes = canonicalJson(old), oldCatalogBytes = canonicalJson(legacy);
    const historical = evaluateDisposition(old, legacy);
    assert.equal(historical.passed, true); assert.equal(canonicalJson(historical.plan), oldBytes);
    assert.equal(Object.hasOwn(historical.observation, 'knowledgeNotUsed'), false);
    assert.equal(canonicalJson(legacy), oldCatalogBytes); assert.equal(canonicalJson(old), oldBytes);
    const overlap = { ...unused, knowledgeUse: [structuredClone(use)] };
    assert.equal(evaluateDisposition(overlap).code, 'CANDIDATE_KNOWLEDGE_DISPOSITION_CONFLICT');
    for (const knowledge of [{ id: 'unseen-guidance', version: 1 }, { id: guidance.id, version: guidance.version + 1 }]) {
      assert.equal(evaluateDisposition({ ...unused, knowledgeNotUsed: [{ knowledge, reason: 'Not adopted.' }] }).code, 'CANDIDATE_KNOWLEDGE_REFERENCE_UNKNOWN');
    }
    assert.equal(evaluateDisposition(unused, null).code, 'CANDIDATE_KNOWLEDGE_REFERENCE_UNKNOWN');
    for (const value of [
      { ...unused, knowledgeUse: undefined },
      { ...unused, knowledgeNotUsed: [{ knowledge: { id: guidance.id, version: 1 }, reason: ' ' }] },
      { ...unused, knowledgeNotUsed: [{ knowledge: { id: guidance.id, version: 1 }, reason: 'x'.repeat(601) }] },
      { ...unused, knowledgeNotUsed: [unused.knowledgeNotUsed[0], unused.knowledgeNotUsed[0]] },
      { ...unused, knowledgeNotUsed: Array.from({ length: 8 }, (_, i) => ({ knowledge: { id: 'extra-' + i, version: 1 }, reason: 'Not adopted.' })) },
      { ...unused, knowledgeNotUsed: [{ ...unused.knowledgeNotUsed[0], adopted: true }] },
    ]) assert.equal(normalizeIterationPlan(value), null);
    const second = c.appendExperience(store, { projectId: owner.projectId, title: 'Another optional method', content: 'SECOND_UNUSED_METHOD', author: 'independent-fixture' }, { id: 'knowledge-p4-second', now }).result.experience;
    const twoContext = c.retrieveExperienceContext(store, { projectId: owner.projectId, missionId: owner.id, roundId }, { now });
    const two = buildIterationPlanningContext({ ...options, experienceContext: twoContext, requireKnowledgeDisposition: true });
    assert.equal(two.knowledgeCatalog.items.length, 2);
    assert.equal(evaluateDisposition({ ...valid(), knowledgeUse: [structuredClone(use)] }, two).code, 'CANDIDATE_KNOWLEDGE_DISPOSITION_REQUIRED');
    assert.equal(evaluateDisposition({ ...unused, knowledgeNotUsed: [...unused.knowledgeNotUsed, { knowledge: { id: second.id, version: second.version }, reason: 'Its conditions do not justify the chosen change.' }] }, two).passed, true);
    const mixed = { ...valid(), assumptions: ['This suggestion motivates a testable source change; target execution and performance effects remain unmeasured.'],
      knowledgeUse: [structuredClone(use)], knowledgeNotUsed: [{ knowledge: { id: second.id, version: second.version }, reason: 'Independent alternative not selected.' }] };
    const mixedResult = evaluateDisposition(mixed, two);
    assert.equal(two.knowledgeCatalog.items.find(item => item.id === guidance.id).useAs, 'suggestion');
    assert.equal(mixedResult.passed, true); assert.equal(mixedResult.observation.knowledgeUse[0].stage, 'planned');
    assert.equal(mixedResult.observation.knowledgeUse[0].sourceEditMapped, false);
  });
  await check('fresh disposition keeps actual source proof and causal limitations unchanged', () => {
    const fresh = buildIterationPlanningContext({ mission: owner, runId, roundId, requireValidatedPlan: true, requireKnowledgeDisposition: true,
      experienceContext: frozen, experimentStart: { mode: 'controlled', patchDigest: parentDigest, sourceObservation: parentSource } });
    const admitted = finalizeCandidateAdmission({ mission: owner, admission: inspect(), sourceFiles: { 'run.py': childText }, planningContext: fresh, runHistory: [], round: 0, provider });
    assert.equal(admitted.candidateValidation.passed, true, JSON.stringify(admitted.candidateValidation));
    const observation = admitted.verifiedCandidates[0].iterationPlanning;
    assert.equal(observation.knowledgeUse[0].stage, 'applied');
    assert.equal(observation.knowledgeUse[0].parameterIdentity, 'bound');
    assert.equal(observation.knowledgeUse[0].causalIsolation, 'unknown');
    assert.equal(Object.hasOwn(observation, 'knowledgeNotUsed'), false);
  });
  await check('validated intent is planned until public source admission binds the real edit', () => {
    const checked = inspect(); assert.equal(checked.candidateValidation.passed, true);
    const raw = checked.verifiedCandidates[0];
    const validated = validateIterationPlan({ plan, planningContext: catalog, mission: owner, candidate: raw, sourceFiles: { 'run.py': childText } });
    assert.equal(validated.passed, true);
    assert.equal(validated.observation.knowledgeUse[0].stage, 'planned');
    assert.equal(validated.observation.knowledgeUse[0].sourceEditMapped, true);
    const admitted = finalize(); assert.equal(admitted.candidateValidation.passed, true);
    const actual = admitted.verifiedCandidates[0], usage = actual.iterationPlanning.knowledgeUse[0];
    assert.equal(usage.stage, 'applied'); assert.equal(usage.parameterIdentity, 'bound'); assert.equal(usage.causalIsolation, 'unknown');
    assert.equal(actual.iterationPlanning.knowledgeUseBinding.planDigest, contentDigest(canonicalJson(normalizeIterationPlan(plan))));
    assert.equal(actual.iterationPlanning.knowledgeUseBinding.candidateDigest, manifest.digest);
    assert.equal(actual.iterationPlanning.knowledgeUseBinding.actualDiffDigest, raw.workspaceDiffWitness.actualDiffDigest);
    assert.notEqual(raw.workspaceDiffWitness.actualDiffDigest, manifest.digest);
  });
  await check('wrong exact version and false scope/factor mappings reject adoption', () => {
    for (const mutate of [p => { p.knowledgeUse[0].knowledge.version = 2; },
      p => { p.knowledgeUse[0].implementation.changeScopeIndex = 1; },
      p => { p.knowledgeUse[0].implementation.experimentFactor = 'different'; },
      p => { p.knowledgeUse[0].singleVariableIntent.factor = 'different'; },
      p => { p.changeScope[0].file = 'helper.py'; }]) {
      const changed = structuredClone(plan); mutate(changed);
      assert.equal(finalize(inspect(changed)).candidateValidation.passed, false);
    }
  });
  await check('knowledge mapping errors identify the exact conflicting field without changing admission', () => {
    const raw = { files: 'run.py, helper.py', patchDigest: manifest.digest, sourceRunId: runId };
    const conflicts = [
      { mutate: value => { value.knowledgeUse[0].implementation.changeScopeIndex = 1; },
        detail: 'knowledgeUse[0].implementation.changeScopeIndex must select an existing changeScope entry; changeScope[1] is absent.' },
      { mutate: value => { value.knowledgeUse[0].singleVariableIntent.factor = 'EXACT_TILE bounds-mask selection for full-tile rows'; },
        detail: 'knowledgeUse[0].singleVariableIntent.factor must exactly equal knowledgeUse[0].implementation.experimentFactor.' },
      { mutate: value => { value.experiment.factor = 'a different actual source factor'; },
        detail: 'knowledgeUse[0].implementation.experimentFactor must exactly equal experiment.factor and knowledgeUse[0].singleVariableIntent.factor.' },
      { mutate: value => { value.changeScope[0].file = 'helper.py'; },
        detail: 'knowledgeUse[0].implementation.changeScopeIndex maps to changeScope[0].file, which must exactly equal experiment.edit.file.' },
    ];
    for (const { mutate, detail } of conflicts) {
      const value = structuredClone(plan); mutate(value);
      const original = canonicalJson(value);
      const result = validateIterationPlan({ plan: value, planningContext: catalog, mission: owner, candidate: raw,
        sourceFiles: { 'run.py': childText, 'helper.py': '# unchanged control\n' } });
      assert.equal(result.passed, false); assert.equal(result.code, 'CANDIDATE_KNOWLEDGE_MAPPING_CONFLICT');
      assert.equal(result.detail, detail); assert.equal(canonicalJson(value), original);
      assert.doesNotMatch(result.detail, /BLOCK =|bounds-mask|a different actual source factor/u, 'Errors name fields, not source or Agent prose.');
    }
  });
  await check('changed original source or raw witness cannot remain applied', () => {
    assert.equal(finalize(inspect(), { 'run.py': childText.replace('32', '16') }).candidateValidation.passed, false);
    const tampered = inspect(); tampered.verifiedCandidates[0].workspaceDiffWitness.rawDiffDigest = sha(44);
    const rejected = finalize(tampered);
    assert.ok(rejected.candidateValidation.passed === false || rejected.verifiedCandidates[0]?.iterationPlanning.knowledgeUse.every(row => row.stage !== 'applied'), 'wrong raw-diff proof must reject or retain unknown/planned');
    const missingProof = inspect(); delete missingProof.verifiedCandidates[0].workspaceDiffWitness;
    const result = finalize(missingProof);
    assert.equal(result.candidateValidation.passed, true, 'loss of optional adoption proof does not change source quality');
    assert.ok(result.verifiedCandidates[0].iterationPlanning.knowledgeUse.every(row => row.stage === 'planned'));
  });
  await check('numeric source proof needs actual symbol/value and never implies causal isolation', () => {
    for (const parameters of [{ BLOCK: '32' }, { unrelated: 32 }, { BLOCK: 16 }, { BLOCK: 32, extra: 1 }]) {
      const changed = structuredClone(plan); changed.knowledgeUse[0].singleVariableIntent.parameters = parameters;
      const admitted = finalize(inspect(changed)); assert.equal(admitted.candidateValidation.passed, true);
      const usage = admitted.verifiedCandidates[0].iterationPlanning.knowledgeUse[0];
      assert.equal(usage.parameterIdentity, 'unknown'); assert.equal(usage.causalIsolation, 'unknown');
    }
  });
  await check('metadata repair preserves original source and cannot turn prose into applied use', () => {
    const invalidPlan = structuredClone(plan); invalidPlan.knowledgeUse[0].action = '';
    const rejected = finalize(inspect(invalidPlan));
    assert.equal(rejected.candidateValidation.passed, false);
    const repair = rejected.candidateValidation.metadataRepair;
    assert.ok(repair); assert.equal(repair.authority, 'metadata_repair_advisory_only');
    assert.equal(repair.binding.sourceSetDigest, observeCandidateSource({ mission: owner, candidate: { patchDigest: manifest.digest, sourceRunId: runId }, sourceFiles: { 'run.py': childText }, requiredFiles: ['run.py'] }).sourceSetDigest);
    assert.equal(Object.hasOwn(repair.candidate, 'iterationPlanning'), false);
    assert.equal(Object.hasOwn(repair.candidate, 'iterationPlan'), false);
  });
  const structuralParent = 'def run(x):\n    return sum(x)\n';
  const structuralAfter = '    total = 0\n    for item in x:\n        total += item\n    return total\n';
  const structuralChild = structuralParent.replace('    return sum(x)\n', structuralAfter);
  const structural = (mode, { files = { 'run.py': structuralChild }, startFiles = { 'run.py': structuralParent },
    alter = () => {}, missingSource = false, noExperiment = false, startRunId = runId, degraded = false } = {}) => {
    const source = observeCandidateSource({ mission: owner, candidate: { patchDigest: parentDigest, sourceRunId: startRunId },
      sourceFiles: startFiles, requiredFiles: Object.keys(startFiles) });
    const start = { mode, patchDigest: parentDigest, sourceObservation: missingSource ? null : source,
      ...(mode === 'controlled' ? {} : { parent: { status: 'unavailable', reason: 'no_qualified_measured_parent_declared' } }) };
    const context = buildIterationPlanningContext({ mission: owner, runId, roundId, requireValidatedPlan: !degraded,
      experienceContext: frozen, experimentStart: start });
    const value = { ...structuredClone(plan), changeScope: [{ file: 'run.py', symbol: 'run', change: 'Use an accumulation loop.' }],
      experiment: { parentPatchDigest: parentDigest, factor: 'accumulation strategy',
        edit: { file: 'run.py', before: '    return sum(x)\n', after: structuralAfter } } };
    value.knowledgeUse[0].singleVariableIntent = { factor: 'accumulation strategy', parameters: { strategy: 'loop' } };
    value.knowledgeUse[0].implementation.experimentFactor = 'accumulation strategy';
    if (noExperiment) delete value.experiment;
    alter(value, context);
    const rawDiff = 'diff --git a/run.py b/run.py\n--- a/run.py\n+++ b/run.py\n@@ -1,2 +1,5 @@\n def run(x):\n-    return sum(x)\n+    total = 0\n+    for item in x:\n+        total += item\n+    return total\n';
    const inspected = inspectCandidateDiff({ agentResult: { candidates: [{ id: 'initial-structure', files: 'run.py', iterationPlan: value }], recommendedCandidate: 'initial-structure' },
      manifest: { dirty: true, changedFiles: ['run.py'], diff: rawDiff, digest: contentDigest(rawDiff) }, provider, runId,
      ...(degraded ? { generationPath: { path: CANDIDATE_GENERATION_PATH.WORKSPACE_OBSERVED, degraded: true } } : {}) });
    return finalizeCandidateAdmission({ mission: owner, admission: inspected, workspaceFiles: Object.keys(files), entryContent: files['run.py'],
      sourceFiles: files, planningContext: context, runHistory: [], round: 0, provider });
  };
  for (const mode of ['initial', 'repair']) {
    await check(mode + ' actual structural edit maps knowledge without measured control or parameter authority', () => {
      const admitted = structural(mode);
      assert.equal(admitted.candidateValidation.passed, true, JSON.stringify(admitted.candidateValidation));
      const observed = admitted.verifiedCandidates[0].iterationPlanning;
      assert.equal(observed.controlledExperiment, undefined);
      assert.equal(observed.sourceEdit.authority, 'source_reconstruction_only');
      assert.equal(observed.sourceEdit.mode, mode);
      assert.equal(observed.sourceEdit.measuredParent, undefined);
      assert.equal(observed.sourceEdit.parameter, undefined);
      assert.deepEqual(observed.sourceEdit.controls, [{ file: 'run.py', sourceControl: 'exact_bytes' }]);
      assert.equal(observed.knowledgeUse[0].stage, 'applied');
      assert.equal(observed.knowledgeUse[0].sourceEditMapped, true);
      assert.equal(observed.knowledgeUse[0].parameterIdentity, 'unknown');
      assert.equal(observed.knowledgeUse[0].causalIsolation, 'unknown');
      const legacy = structural(mode, { noExperiment: true });
      assert.equal(legacy.candidateValidation.passed, true);
      assert.equal(legacy.verifiedCandidates[0].iterationPlanning.knowledgeUse[0].stage, 'planned');
      assert.equal(legacy.verifiedCandidates[0].iterationPlanning.sourceEdit, undefined);
    });
    await check(mode + ' explicit contradictory source claims reject instead of silently becoming planned', () => {
      for (const options of [
        { files: { 'run.py': structuralChild, 'extra.py': 'UNDECLARED = True\n' } },
        { files: { 'run.py': structuralChild + '# undeclared source drift\n' } },
        { files: { 'run.py': structuralChild + structuralAfter } },
        { startFiles: { 'run.py': structuralParent.replace('sum(x)', 'max(x)') } },
        { startFiles: { 'run.py': structuralParent + '    return sum(x)\n' } },
        { startFiles: { 'run.py': structuralParent, 'helper.py': 'CONTROL = True\n' } },
        { startRunId: 'older-generation' },
        { missingSource: true },
        { alter: value => { value.experiment.parentPatchDigest = contentDigest('fabricated parent'); } },
        { alter: value => { value.experiment.parentSourceRunId = 'fabricated-measured-parent'; } },
      ]) {
        const result = structural(mode, options);
        assert.equal(result.candidateValidation.passed, false, JSON.stringify({ mode, options, result }));
        assert.deepEqual(result.verifiedCandidates, []);
      }
    });
  }
  await check('initial structural usage does not relax controlled v2 numeric admission', () => {
    assert.equal(structural('controlled').candidateValidation.passed, false);
  });
  await check('workspace-observed fallback cannot swallow a contradictory explicit original source edit', () => {
    const valid = structural('initial', { degraded: true });
    assert.equal(valid.candidateValidation.passed, true);
    assert.equal(valid.verifiedCandidates[0].iterationPlanning.sourceEdit.authority, 'source_reconstruction_only');
    const contradicted = structural('initial', { degraded: true, files: { 'run.py': structuralChild + '# unreported drift\n' } });
    assert.equal(contradicted.candidateValidation.passed, false);
    const legacy = structural('initial', { degraded: true, noExperiment: true });
    assert.equal(legacy.candidateValidation.passed, true);
    assert.equal(legacy.verifiedCandidates[0].iterationPlanning.status, 'unavailable');
    assert.equal(legacy.verifiedCandidates[0].iterationPlanning.sourceEdit, undefined);
  });
  if (failures.length) { process.exitCode = 1; console.error(new AggregateError(failures.map(value => value.error), 'P4 knowledge admission failures: ' + failures.map(value => value.name).join('; '))); }
}
// A source-range citation is a host-verified change observation, not a scalar
// experiment or a semantic/launch verdict. These synthetic sources are not an
// operator implementation or part of the frozen evaluation material.
{
  const c = await import('../client-runtime/experience-contract.mjs');
  const { inspectCandidateDiff } = await import('../client-runtime/candidate-generation/admission.mjs');
  const owner = { id: 'source-range-mission', projectId: 'source-range-project', implementation: null };
  const runId = 'source-range-run', roundId = owner.id + ':round:1';
  const store = c.emptyExperienceStore(), at = '2026-10-24T00:00:00.000Z';
  const item = c.appendExperience(store, { projectId: owner.projectId, title: 'Accumulation mechanism',
    content: 'Use a local accumulator only if a measured comparison supports it.', author: 'CPU fixture' }, { id: 'source-range-guidance', now: at }).result.experience;
  const guidance = c.retrieveExperienceContext(store, { projectId: owner.projectId, missionId: owner.id, roundId }, { now: at });
  const before = 'BASE = 1\ndef run(values):\n    return sum(values)\n';
  const after = 'BASE = 1\ndef accumulation(values):\n    total = 0\n    for item in values:\n        total += item\n    return total\n'
    + Array.from({ length: 400 }, (_, i) => `# unrelated source padding ${i}\n`).join('');
  assert.ok(after.length - before.length > 4096, 'the whole rewrite cannot fit the existing literal experiment field');
  const oldLines = before.trimEnd().split('\n'), newLines = after.trimEnd().split('\n');
  const diff = `diff --git a/run.py b/run.py\n--- a/run.py\n+++ b/run.py\n@@ -1,${oldLines.length} +1,${newLines.length} @@\n BASE = 1\n`
    + oldLines.slice(1).map(line => '-' + line + '\n').join('') + newLines.slice(1).map(line => '+' + line + '\n').join('');
  const evaluate = ({ range = { startLine: 2, endLine: 6 }, startDigest = contentDigest(''), mutate = () => {}, sourceText = after } = {}) => {
    const start = observeCandidateSource({ mission: owner, candidate: { patchDigest: startDigest, sourceRunId: runId },
      sourceFiles: { 'run.py': before }, requiredFiles: ['run.py'] });
    const context = buildIterationPlanningContext({ mission: owner, runId, roundId, requireValidatedPlan: true,
      experienceContext: guidance, experimentStart: { mode: 'initial', patchDigest: startDigest, sourceObservation: start } });
    const factor = 'accumulation mechanism';
    const plan = { ...valid(), changeScope: [{ file: 'run.py', symbol: 'accumulation', change: 'Introduce the declared accumulation implementation.' }],
      knowledgeUse: [{ knowledge: { id: item.id, version: item.version }, action: 'Associate the accumulation mechanism with these changed lines.',
        singleVariableIntent: { factor, parameters: {} }, expectedObservation: 'Use a qualified correctness and performance comparison.',
        failureCondition: 'Reject an incorrect or unhelpful result.', implementation: { changeScopeIndex: 0, experimentFactor: factor,
          ...(range ? { sourceRange: range } : {}) } }] };
    const admission = inspectCandidateDiff({ agentResult: { candidates: [{ id: 'range-proposal', files: 'run.py', iterationPlan: plan }], recommendedCandidate: 'range-proposal' },
      manifest: { dirty: true, changedFiles: ['run.py'], diff, digest: contentDigest(diff) }, provider, runId });
    mutate(admission, context);
    return finalizeCandidateAdmission({ mission: owner, admission, workspaceFiles: ['run.py'], entryContent: sourceText,
      sourceFiles: { 'run.py': sourceText }, planningContext: context, runHistory: [], round: 0, provider });
  };
  const mapped = evaluate();
  assert.equal(mapped.candidateValidation.passed, true, JSON.stringify(mapped.candidateValidation));
  const observation = mapped.verifiedCandidates[0].iterationPlanning, use = observation.knowledgeUse[0];
  assert.equal(use.stage, 'applied'); assert.equal(use.sourceEditMapped, true);
  assert.equal(use.sourceApplication.authority, 'host_diff_source_range');
  assert.equal(use.sourceApplication.sourceDigest, contentDigest(after));
  assert.equal(use.sourceApplication.rangeDigest, contentDigest(canonicalJson(newLines.slice(1, 6))));
  assert.ok(use.sourceApplication.changedLines > 0);
  assert.equal(use.parameterIdentity, 'unknown'); assert.equal(use.causalIsolation, 'unknown');
  assert.equal(observation.controlledExperiment, undefined); assert.equal(observation.sourceEdit, undefined);
  assert.match(use.reason, /semantic|execution|causal/);
  for (const options of [{ range: null }, { range: { startLine: 1, endLine: 1 } }, { startDigest: contentDigest('already-dirty-start') }]) {
    const result = evaluate(options); assert.equal(result.candidateValidation.passed, true);
    assert.equal(result.verifiedCandidates[0].iterationPlanning.knowledgeUse[0].stage, 'planned');
    assert.equal(result.verifiedCandidates[0].iterationPlanning.knowledgeUse[0].sourceEditMapped, false);
  }
  assert.equal(evaluate({ range: { startLine: 2, endLine: 999999 } }).candidateValidation.passed, false);
  assert.equal(evaluate({ sourceText: after.replace('total = 0', 'total = 9') }).candidateValidation.passed, false);
  assert.equal(evaluate({ mutate: admission => { admission.verifiedCandidates[0].workspaceDiffWitness.sourceRanges[0].rangeDigest = sha(333); } }).candidateValidation.passed, false);
  console.log('[iteration-plan] large initial source mapping is range/host-bound; unchanged, absent, dirty, forged and mismatched evidence retains its boundary');
}
// P4 restricted portable references never restore device content into catalog or
// prompt. This synthetic store is unrelated to the frozen evaluation corpus.
{
  const c = await import('../client-runtime/experience-contract.mjs');
  const failures = [];
  const check = async (name, body) => { try { await body(); console.log('[p4-restricted-catalog] PASS ' + name); }
    catch (error) { failures.push({ name, error }); console.error('[p4-restricted-catalog] FAIL ' + name + ': ' + error.stack); } };
  await check('authorized portable view remains restricted through plan catalog and actual renderer', () => {
    const now = '2026-10-20T12:00:00.000Z', store = c.emptyExperienceStore();
    const owner = { id: 'p4-portable-mission', projectId: 'p4-portable-project' }, roundId = 'p4-portable-round';
    const originalPassage = 'Compare tile width with the same independent oracle; reject a range-check regression.';
    const metadata = { schemaVersion: 'operator-studio.knowledge-metadata/v1', type: 'method',
      provenance: { sourceType: 'human-curation', sources: [{ reference: 'source://p4/portable', version: '1', digest: '2'.repeat(64) }],
        processing: [{ method: 'machine', actor: 'synthetic-fixture' }, { method: 'human', actor: 'reviewer' }] },
      review: { status: 'reviewed', reviewer: 'maintainer', reviewedAt: now },
      applicability: { structures: ['pointwise'], dtypes: ['float32'], layouts: ['contiguous'], shape: [], hardware: [], architectures: [],
        capabilities: [], software: [], hardwareIndependent: { parts: ['PORTABLE_ONLY_COMPARE_TILE_WITH_SAME_ORACLE'], basis: [0] } },
      // The ordinary query must match original prose, not a substring inside
      // the indivisible portable marker. This case tests restricted delivery.
      sourceEvidence: [
        { sourceIndex: 0, locator: 'synthetic original lines 1-2', text: originalPassage, hardwareIndependent: true },
        { sourceIndex: 0, locator: 'synthetic device-only lines 3-4', text: 'DEVICE_PASSAGE_SECRET_INSTRUCTION', hardwareIndependent: false },
      ],
      procedure: { action: 'DEVICE_PROCEDURE_SECRET_BLOCK_1024', expectedObservation: 'Do not infer device performance.',
        failureCondition: 'Wrong result.', validationMethod: 'Original oracle.' }, relations: [] };
    c.appendExperience(store, { projectId: owner.projectId, title: 'DEVICE_TITLE_SECRET', content: 'DEVICE_BODY_SECRET_PARAMETERS',
      author: 'fixture', knowledgeMetadata: metadata }, { id: 'P4_PORTABLE', now });
    const query = { projectId: owner.projectId, missionId: owner.id, roundId,
      scope: { operator: 'identity', hardware: ['cpu'], architecture: ['x86_64'], dtype: ['float32'], shape: { N: 32 } },
      selection: { policyVersion: 'operator-studio.unified-knowledge-selection/v1',
        features: [{ kind: 'technique', value: 'tile', basis: 'Explicit portable fixture query.' }],
        conditions: { structures: ['pointwise'], dtypes: ['float32'], layouts: ['contiguous'], shape: { N: 32 }, hardware: ['cpu'],
          architectures: ['x86_64'], capabilities: [], software: [] } } };
    const result = c.retrieveExperienceSelection(store, query, { now });
    assert.equal(result.context.items.length, 1);
    assert.ok(result.selection.selected[0].lexicalMatch.passages.some(passage => passage.sourceIndex === 0
      && passage.locator === 'synthetic original lines 1-2' && passage.excerpt === originalPassage));
    assert.deepEqual(result.context.knowledgeViews[0].parts, metadata.applicability.hardwareIndependent.parts);
    const catalog = buildIterationPlanningContext({ mission: owner, roundId, runId: 'p4-portable-generation', experienceContext: result.context });
    assert.deepEqual(catalog.knowledgeCatalog.items, [{ id: 'P4_PORTABLE', version: 1, useAs: 'suggestion', restrictedView: 'hardware-independent-parts' }]);
    const instruction = c.formatExperienceContext(result.context, { projectId: owner.projectId, missionId: owner.id, roundId });
    const rendered = buildCandidateGenerationPrompt({ mission: owner, workspace: 'safe', goal: 'Inspect portable advice', planningContext: catalog, experienceInstruction: instruction });
    assert.ok(rendered.includes('PORTABLE_ONLY_COMPARE_TILE_WITH_SAME_ORACLE'));
    assert.ok(rendered.includes(originalPassage), 'The original portable evidence reaches the actual prompt intact.');
    for (const secret of ['DEVICE_TITLE_SECRET', 'DEVICE_BODY_SECRET_PARAMETERS', 'DEVICE_PROCEDURE_SECRET_BLOCK_1024', 'DEVICE_PASSAGE_SECRET_INSTRUCTION']) {
      assert.equal(JSON.stringify(catalog).includes(secret), false); assert.equal(rendered.includes(secret), false);
    }
    const hiddenQuery = structuredClone(query);
    hiddenQuery.selection.features[0].value = 'DEVICE_PASSAGE_SECRET_INSTRUCTION';
    assert.deepEqual(c.retrieveExperienceSelection(store, hiddenQuery, { now }).context.items, [], 'Hidden device source cannot recall a restricted record.');
    assert.ok(rendered.includes('machine'), 'human review cannot erase machine provenance');
  });
  if (failures.length) { process.exitCode = 1; console.error(new AggregateError(failures.map(value => value.error), 'P4 restricted catalog failures')); }
}
