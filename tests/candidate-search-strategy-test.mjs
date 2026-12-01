import assert from 'node:assert/strict';
import { buildCandidateSearchStrategy, candidateSearchRoundLimit } from '../client-runtime/candidate-generation/search-strategy.mjs';
import { buildCandidateGenerationPrompt } from '../client-runtime/candidate-generation/prompt.mjs';
import { buildIterationPlanningContext, normalizeIterationPlan } from '../client-runtime/candidate-generation/iteration-plan.mjs';
import { buildBoundIterationHistory } from '../client-runtime/candidate-generation/history.mjs';
import { observeCandidateSource } from '../client-runtime/candidate-generation/source-observation.mjs';
import { ensureRoundBudgetStarted, inspectRoundBudget } from '../client-runtime/round-budget-contract.mjs';
import { canonicalJson, contentDigest } from '../client-runtime/execution-package-contract.mjs';
import { semanticTestSpecDigest } from '../client-runtime/semantic-snapshot.mjs';
import { benchmarkComparisonFor } from '../client-runtime/evidence-decision.mjs';

const { spawnSync: strategyPython } = await import('node:child_process');
const { fileURLToPath: strategyPath } = await import('node:url');
const strategyProducer = strategyPython(process.env.OPERATOR_GPU_PYTHON || process.env.PYTHON || 'python', ['-I', '-B', '-c', `
import importlib.util,json,sys
spec=importlib.util.spec_from_file_location('strategy_pair_fixture',sys.argv[1]);base=importlib.util.module_from_spec(spec);spec.loader.exec_module(base)
def produce(reference_values,candidate_values):
 candidate=object();reference=object();values={candidate:iter(candidate_values),reference:iter(reference_values)}
 def sample(module,torch,inputs,warmup,repeats,**opts):
  value=next(values[module]);stats={'p50Us':value,'p95Us':value,'minUs':value,'maxUs':value,'samples':repeats,'warmup':warmup}
  stats,settled,count=base._settle_measurements(lambda:stats,opts['settle_tolerance'],opts['max_settlements'])
  return {**stats,'settled':settled,'settlements':count}
 base._benchmark_one=sample
 return base._benchmark_inputs(candidate,None,[{'name':'primary','inputs':None}],50,200,reference,max_settlements=8)[0]
pairs=json.loads(sys.argv[2]);rows={str(c)+'|'+str(r):produce([r,r],[c,c]) for c,r in pairs}
rows['crossed-one']=produce([100.,100.],[99.5,100.5])
rows['crossed-best']=produce([10.,10.],[6.95,7.05])
print(json.dumps(rows))
`, strategyPath(new URL('../tools/local-c500-runner.py', import.meta.url)),
JSON.stringify([[12,10],[12,15],[8,10],[8,5],[9,10],[7,10],[6,10],[8,20],[6,5],[2,2],[3,3]])],
{ encoding: 'utf8', windowsHide: true, timeout: 5000 });
assert.equal(strategyProducer.status, 0, strategyProducer.stderr || strategyProducer.error?.message);
const strategyProducerRows = JSON.parse(strategyProducer.stdout);

const nowMs = Date.parse('2026-10-13T15:00:00Z');
const sha = n => `sha256:${String(n).padStart(64, '0')}`;
const mission = { id: 'strategy-mission', projectId: 'strategy-project', executionMode: 'iterate',
  semanticSnapshot: { digest: sha(90), testSpec: { benchmark: { primaryProfile: 'primary' } } } };
const plan = () => ({ schemaVersion: 'operator-studio.iteration-plan/v1',
  hypothesis: 'Fuse row reductions to reduce memory traffic.',
  changeScope: [{ file: 'run.py', symbol: 'run', change: 'Fuse only the reduction mechanism.' }], evidenceRefs: [],
  expectedEffect: { metric: 'latency_p50', direction: 'decrease', reason: 'Traffic estimate unknown without a valid byte count.' },
  falsification: 'Reject on correctness failure or no qualified latency improvement.', priorAttempts: [],
  assumptions: ['Bandwidth and expected range are unmeasured.'] });
// Use the same public reader as roundBenchmarkFacts and Gate; these CPU witnesses
// exercise provenance consumption, not hardware qualification.
function pairFacts(facts, referenceValues = {}, { scalarOnly = false, pairKeyByProfile = {}, testMission = mission, nativeMean = false } = {}) {
  const binding = facts.benchmark.sourceBinding.binding;
  const specDigest = semanticTestSpecDigest(testMission.semanticSnapshot.testSpec);
  const semantic = { semanticSnapshotId: 'semantic-fixture', semanticDigest: sha(90),
    oracleDigest: sha(91), baselineDigest: sha(91), testSpecDigest: specDigest };
  const executionPackage = { packageDigest: sha(92), environmentDigest: sha(93),
    acceptanceDigest: sha(94), workspaceId: 'workspace-fixture' };
  const context = { expectedBinding: binding, purpose: 'candidate',
    candidateSourceDigest: facts.benchmark.sourceBinding.candidateSourceDigest,
    frozenTestSpecDigest: specDigest, semanticSnapshot: { status: 'frozen', snapshotId: semantic.semanticSnapshotId,
      digest: sha(90), correctnessContract: { oracleDigest: sha(91) }, benchmarkContract: { baselineDigest: sha(91) },
      ...(nativeMean ? { testSpec: testMission.semanticSnapshot.testSpec } : {}) },
    ...(nativeMean ? { expectedMatrix: { testSpec: testMission.semanticSnapshot.testSpec } } : {}),
    semanticBinding: semantic, actualSemanticBinding: semantic, measurementBinding: facts.benchmark.sourceBinding,
    runId: binding.runId, executionPackage, actualExecutionPackage: executionPackage, testSpecDigest: specDigest,
    requirePairing: true };
  for (const row of facts.benchmark.profiles) {
    const profile = row.profile;
    const referenceValue = referenceValues[profile] ?? row.referenceMeasurement?.p50Us ?? row.baselineValue;
    const key = pairKeyByProfile[profile] || `${row.value}|${referenceValue}`;
    assert.ok(strategyProducerRows[key], `missing declared CPU producer fixture: ${key}`);
    const produced = structuredClone(strategyProducerRows[key]);
    if (nativeMean) {
      for (const measured of [produced, produced.referenceMeasurement]) {
        const evidence = measured.measurementEvidence;
        evidence.schemaVersion = 'operator-studio.measurement-evidence/v2'; evidence.method = 'consecutive-settlement-arithmetic-mean';
        evidence.measurement = structuredClone(testMission.semanticSnapshot.testSpec.benchmark.measurement);
        for (const batch of evidence.settlements) {
          batch.valueUs = batch.p50Us; batch.p50Us /= 2;
          batch.timing = { kind: 'maca-mcpti-kernel-mean-v1', statistic: 'arithmetic-mean', timeScope: 'kernel-duration-sum-per-invocation' };
        }
        measured.valueUs = measured.p50Us; measured.p50Us /= 2;
      }
      for (const entry of produced.measurementEvidence.pairing.sequence) { entry.valueUs = entry.p50Us; delete entry.p50Us; }
    }
    Object.assign(row, produced, { profile, value: nativeMean ? produced.valueUs : produced.p50Us });
    if (scalarOnly) {
      row.measurementEvidence = { pairing: { method: 'interleaved-abba', withinPairAgreement: true } };
      row.referenceMeasurement = { p50Us: produced.referenceMeasurement.p50Us, settled: true };
    }
    row.comparison = benchmarkComparisonFor(row, context);
    assert.equal(row.comparison.usable, true, 'paired fixture must pass the public producer reader');
  }
  facts.gate.evidenceDecision.benchmark = { valid: true,
    comparisons: facts.benchmark.profiles.map(row => structuredClone(row.comparison)) };
}
function budget(n, observed = nowMs) {
  const state = { activeMissionId: mission.id, iterationStats: { round: n - 1 } };
  ensureRoundBudgetStarted(state, { nowMs });
  return inspectRoundBudget(state, { nowMs: observed });
}
function fixture(n = 2, value = 12) {
  const candidate = { id: 'candidate-1', patchDigest: sha(1), sourceRunId: 'generation-1', files: 'run.py' };
  const source = observeCandidateSource({ mission, candidate,
    sourceFiles: { 'run.py': 'def run(inputs):\n    return inputs\n' }, requiredFiles: ['run.py'] });
  const binding = { missionId: mission.id, candidateId: candidate.id, candidateDigest: candidate.patchDigest,
    sourceRunId: candidate.sourceRunId, runId: 'test-1', taskId: 'backend-task-1', semanticDigest: sha(90) };
  const profile = (name, v) => ({ profile: name, value: v, baselineValue: { primary: 10, small: 2, boundary: 3 }[name], unit: 'us', metric: 'latency_p50', environment: 'C500-fixture', settled: true });
  const facts = { schemaVersion: 'operator-studio.round-facts/v1',
    target: { missionId: mission.id, projectId: mission.projectId, roundId: budget(n).roundId },
    previous: { missionId: mission.id, projectId: mission.projectId, runId: candidate.sourceRunId,
      roundId: budget(1).roundId, candidateDigest: candidate.patchDigest, candidateSourceRunId: candidate.sourceRunId },
    candidate: { id: candidate.id, digest: candidate.patchDigest, sourceRunId: candidate.sourceRunId,
      sourceObservation: source, hypothesis: plan().hypothesis, change: 'Fuse reductions', iterationPlan: plan(),
      iterationPlanning: { status: 'validated' } },
    correctness: { status: 'passed', total: 24 },
    benchmark: { status: 'observed', runId: binding.runId, taskId: 'queue-task-1', backendTaskId: binding.taskId,
      semanticDigest: binding.semanticDigest, oracleDigest: sha(91), comparisonBaselineRunId: 'baseline-1',
      profiles: [profile('primary', value), profile('small', 2), profile('boundary', 3)],
      sourceBinding: { binding, candidateSourceDigest: source.files[0].sourceDigest, oracleDigest: sha(91) } },
    gate: { evidenceDecision: { schemaVersion: 'operator-studio.evidence-decision/v1', binding,
      execution: { kind: 'live', liveHardware: true, source: 'metax-c500' },
      progress: { status: 'not_improved', retainable: false } } },
    decision: { outcome: 'reject' } };
  const baseline = { kind: 'pytorch_reference', status: 'complete',
    source: { authority: 'upstream', repository: 'https://example.invalid/reference', commit: 'pinned-ref', path: 'run.py' },
    evidence: { runId: 'baseline-1', liveHardware: true, settled: true, semanticDigest: sha(90), oracleDigest: sha(91), environment: 'C500-fixture', testSpecDigest: semanticTestSpecDigest(mission.semanticSnapshot.testSpec),
      measurements: [profile('primary', 10), profile('small', 2), profile('boundary', 3)] } };
  pairFacts(facts);
  return { mission, roundBudget: budget(n), remainingMissionMs: 1200000, agentBudgetMs: 300000,
    planningContext: null, roundFacts: facts, baseline, nowMs };
}
function prepare(input) {
  if (input.roundFacts) input.roundFacts.history = buildBoundIterationHistory({}, input.mission, input.roundFacts);
  input.planningContext = buildIterationPlanningContext({
    mission: input.mission, roundFacts: input.roundFacts, runId: 'current-generation',
  });
  return input;
}
// Producer-shaped retained source/evidence plus source-bound archived history.
function withRetainedBest(n=4, latestValue=8, bestValue=7, { scalarOnlyBest = false } = {}) {
  const input=fixture(n,latestValue);
  input.mission={...mission,testScenario:{fixedRounds:5}};
  const old=structuredClone(input.roundFacts);
  old.benchmark.profiles[0].value=bestValue;
  pairFacts(old, {}, { scalarOnly: scalarOnlyBest });
  old.gate.evidenceDecision.correctness={passed:true};
  old.gate.evidenceDecision.adoption={status:'denied'};
  old.gate.evidenceDecision.progress={status:'improved_current_best',retainable:true};
  const newer={id:'candidate-2',patchDigest:sha(2),sourceRunId:'generation-2',files:'run.py'};
  const observation=observeCandidateSource({mission:input.mission,candidate:newer,
    sourceFiles:{'run.py':'def run(inputs):\n    return inputs + 0\n'},requiredFiles:['run.py']});
  const binding={...input.roundFacts.gate.evidenceDecision.binding,candidateId:newer.id,
    candidateDigest:newer.patchDigest,sourceRunId:newer.sourceRunId,runId:'test-2',taskId:'backend-task-2'};
  input.roundFacts.previous={...input.roundFacts.previous,runId:newer.sourceRunId,candidateDigest:newer.patchDigest,candidateSourceRunId:newer.sourceRunId};
  input.roundFacts.candidate={...input.roundFacts.candidate,id:newer.id,digest:newer.patchDigest,sourceRunId:newer.sourceRunId,sourceObservation:observation};
  input.roundFacts.benchmark={...input.roundFacts.benchmark,runId:binding.runId,taskId:'queue-task-2',backendTaskId:binding.taskId,
    sourceBinding:{binding,candidateSourceDigest:observation.files[0].sourceDigest,oracleDigest:sha(91)}};
  input.roundFacts.gate.evidenceDecision.binding=binding;
  pairFacts(input.roundFacts);
  input.roundFacts.history=buildBoundIterationHistory({runHistory:[{roundFacts:old}]},input.mission,input.roundFacts);
  input.planningContext=buildIterationPlanningContext({mission:input.mission,roundFacts:input.roundFacts,runId:'current-generation'});
  const reference={missionId:mission.id,candidateId:old.candidate.id,patchDigest:old.candidate.digest,
    sourceRunId:old.candidate.sourceRunId,manifestDigest:sha(99),roundId:`${mission.id}:round:1`,
    baselineDigest:sha(91),semanticDigest:mission.semanticSnapshot.digest,testSpecDigest:semanticTestSpecDigest(mission.semanticSnapshot.testSpec)};
  const identity={...reference,testRunId:old.benchmark.runId,taskId:old.benchmark.taskId,
    baselineRunId:'baseline-1',baselineTaskId:'baseline-task-1'};
  const best={candidateId:old.candidate.id,candidateDigest:old.candidate.digest,version:'agent.1',value:`${bestValue} us`,
    improvement:'recorded',status:'active',retainedAs:'round_improvement',evidenceSource:'metax-c500',verified:false,liveHardware:true,
    evidenceDecision:structuredClone(old.gate.evidenceDecision),evidenceRunId:old.benchmark.runId,
    measurements:old.benchmark.profiles.map(({profile,value,unit,environment,settled})=>({profile,value,unit,environment,settled}))};
  const acceptance={settledAt:'2026-10-13T14:59:00Z',retainedAs:best.retainedAs,targetMet:false,
    best:structuredClone(best),evidenceDecision:structuredClone(best.evidenceDecision),
    benchmark:{status:'complete',purpose:'candidate',runId:identity.testRunId,testTaskId:identity.taskId,
      candidate:{id:identity.candidateId,digest:identity.patchDigest,sourceRunId:identity.sourceRunId},
      resourceRelease:{confirmed:true},result:{benchmark:structuredClone(old.benchmark.profiles),
        measurementBinding:structuredClone(old.benchmark.sourceBinding)}}};
  best.frozenCandidate={schemaVersion:'operator-studio.best-candidate-source/v1',reference,identity,acceptance,
    evidenceDigest:contentDigest(canonicalJson({identity,acceptance}))};
  input.currentBest=best;
  return input;
}
function rebindBestSnapshot(input) {
  const {frozenCandidate,...snapshot}=input.currentBest;
  frozenCandidate.acceptance.best=structuredClone(snapshot);
  frozenCandidate.acceptance.evidenceDecision=structuredClone(snapshot.evidenceDecision);
  frozenCandidate.evidenceDigest=contentDigest(canonicalJson({identity:frozenCandidate.identity,acceptance:frozenCandidate.acceptance}));
}
const checks = [];
function check(name, body) { body(); checks.push(name); }
check('paired direction overrides the opposite historical raw baseline direction', () => {
  const slowRaw = fixture(2, 12);
  pairFacts(slowRaw.roundFacts, { primary: 15 });
  const improved = buildCandidateSearchStrategy(prepare(slowRaw));
  assert.equal(improved.phase, 'refine');
  assert.equal(improved.history.latest.comparison.candidateOverReference, 0.8);
  assert.equal(improved.history.latest.comparison.baselineValue, 10, 'historical raw value remains display only');
  const fastRaw = fixture(2, 8);
  pairFacts(fastRaw.roundFacts, { primary: 5 });
  assert.equal(buildCandidateSearchStrategy(prepare(fastRaw)).phase, 'change_direction');
});
check('fresh R1 selects seed without inventing measured evidence', () => {
  const input = prepare({ ...fixture(1), roundFacts: null });
  const before = JSON.stringify(input), strategy = buildCandidateSearchStrategy(input);
  assert.equal(strategy.phase, 'seed'); assert.equal(strategy.stage, 'reference_and_algorithm');
  assert.deepEqual(strategy.facts, []); assert.equal(strategy.history.latest, null);
  assert.equal(JSON.stringify(input), before, 'pure strategy cannot mutate clocks, facts or catalog');
});
check('same-round retry keeps stage and deadline', () => {
  const first = prepare({ ...fixture(1), roundFacts: null });
  const retry = { ...first, nowMs: nowMs + 1000, roundBudget: budget(1, nowMs + 1000) };
  const a = buildCandidateSearchStrategy(first), b = buildCandidateSearchStrategy(retry);
  assert.equal(a.stage, b.stage); assert.equal(a.binding.roundNumber, b.binding.roundNumber);
  assert.equal(a.budget.deadlineAt, b.budget.deadlineAt);
  assert.equal(b.budget.roundRemainingMs, a.budget.roundRemainingMs - 1000);
});
check('R2 missing hardware observation remains unknown despite prose/legacy numbers', () => {
  const input = fixture(); input.roundFacts.gate.evidenceDecision.execution.liveHardware = false;
  input.roundFacts.candidate.hypothesis = 'Claims 10x speedup on hardware';
  const strategy = buildCandidateSearchStrategy(prepare(input));
  assert.equal(strategy.phase, 'measure_unknown'); assert.equal(strategy.history.latest.comparison, null);
});
check('R2 missing formal benchmark is not zero gain', () => {
  const input = fixture(); input.roundFacts.benchmark.status = 'not_observed';
  const strategy = buildCandidateSearchStrategy(prepare(input));
  assert.equal(strategy.phase, 'measure_unknown'); assert.deepEqual(strategy.facts, []);
  assert.equal(strategy.history.latest.comparison, null);
});
check('correctness failure chooses repair rather than a performance experiment', () => {
  const input = fixture(); input.roundFacts.correctness.status = 'failed';
  input.roundFacts.benchmark.status = 'not_observed';
  const strategy = buildCandidateSearchStrategy(prepare(input));
  assert.equal(strategy.phase, 'repair_correctness'); assert.equal(strategy.history.latest.correctness, 'failed');
});
check('measured slow candidate changes mechanism', () => {
  const strategy = buildCandidateSearchStrategy(prepare(fixture()));
  assert.equal(strategy.phase, 'change_direction');
  const comparison = strategy.history.latest.comparison;
  assert.equal(comparison.candidateValue, 12); assert.equal(comparison.baselineValue, 10);
  assert.equal(comparison.comparisonBaselineRunId, 'baseline-1'); assert.equal(comparison.environment, 'C500-fixture');
});
check('Gate-retainable progress refines one factor even below baseline target', () => {
  const input = fixture();
  input.roundFacts.gate.evidenceDecision.progress = { status: 'improved_current_best', retainable: true };
  const strategy = buildCandidateSearchStrategy(prepare(input));
  assert.equal(strategy.phase, 'refine');
});
check('R3 converges from evidence without a new best/adoption verdict', () => {
  const strategy = buildCandidateSearchStrategy(prepare(fixture(3, 9)));
  assert.equal(strategy.stage, 'measurement_convergence'); assert.equal(strategy.phase, 'refine');
  assert.equal(strategy.authority, 'advisory_only'); assert.equal(strategy.adopt, undefined);
});
for (const [name, mutate] of [
  ['comparison baseline run mismatch', x => { x.baseline.evidence.runId = 'another-baseline'; }],
  ['baseline semantic mismatch', x => { x.baseline.evidence.semanticDigest = sha(89); }],
  ['baseline frozen test-spec mismatch', x => { x.baseline.evidence.testSpecDigest = sha(87); }],
  ['baseline oracle mismatch', x => { x.baseline.evidence.oracleDigest = sha(88); }],
  ['unsettled candidate', x => { x.roundFacts.benchmark.profiles[0].settled = false; }],
  ['unsettled same-task reference', x => { x.roundFacts.benchmark.profiles[0].referenceMeasurement.settled = false; }],
  ['missing paired projection', x => { delete x.roundFacts.benchmark.profiles[0].comparison; }],
  ['legacy projection', x => { x.roundFacts.benchmark.profiles[0].comparison.method = 'legacy'; }],
  ['unusable projection', x => { x.roundFacts.benchmark.profiles[0].comparison.usable = false; }],
  ['unusable original paired row', x => { x.roundFacts.benchmark.profiles[0].comparisonUsable = false; }],
  ['decision has no paired projection', x => { delete x.roundFacts.gate.evidenceDecision.benchmark.comparisons; }],
  ['conflicting decision ratio', x => { x.roundFacts.gate.evidenceDecision.benchmark.comparisons[0].candidateOverReference = 0.1; }],
  ['ambiguous primary projection', x => { x.roundFacts.benchmark.profiles.push(structuredClone(x.roundFacts.benchmark.profiles[0])); }],
  ['ambiguous decision projection', x => { x.roundFacts.gate.evidenceDecision.benchmark.comparisons.push(structuredClone(x.roundFacts.gate.evidenceDecision.benchmark.comparisons[0])); }],
  ['foreign source measurement', x => { x.roundFacts.benchmark.sourceBinding.candidateSourceDigest = sha(75); }],
  ['foreign paired source projection', x => { x.roundFacts.benchmark.profiles[0].comparison.candidateSourceDigest = sha(75); }],
  ['foreign paired reference projection', x => { x.roundFacts.benchmark.profiles[0].comparison.referenceDigest = sha(75); }],
  ['foreign paired execution environment', x => { x.roundFacts.benchmark.profiles[0].comparison.environmentDigest = sha(75); }],
  ['foreign paired test spec', x => { x.roundFacts.benchmark.profiles[0].comparison.testSpecDigest = sha(75); }],
  ['changed raw row disagrees with paired witness', x => { x.roundFacts.benchmark.profiles[0].value = 0.1; }],
  ['semantic mismatch', x => { x.roundFacts.benchmark.semanticDigest = sha(89); }],
  ['decision source binding mismatch', x => { x.roundFacts.gate.evidenceDecision.binding.sourceRunId = 'foreign'; }],
]) check(name + ' cannot drive a measured phase', () => {
  const input = fixture(); mutate(input);
  assert.equal(buildCandidateSearchStrategy(prepare(input)).phase, 'measure_unknown');
});
check('missing optional historical digests cannot erase a separately bound paired witness', () => {
  const input = fixture(); delete input.baseline.evidence.semanticDigest; delete input.baseline.evidence.oracleDigest;
  const strategy = buildCandidateSearchStrategy(prepare(input));
  assert.equal(strategy.phase, 'change_direction');
  assert.ok(strategy.history.latest.comparison.limitation.includes('Historical baselineValue is display only'));
  assert.equal(strategy.history.latest.comparison.method, 'interleaved-abba');
});
for (const [name, mutate] of [
  ['historical raw baseline value', x => { x.baseline.evidence.measurements[0].value = 1000; }],
  ['archived raw baseline value', x => { x.roundFacts.benchmark.profiles[0].baselineValue = 0.001; }],
  ['historical baseline measurement omitted', x => { x.baseline.evidence.measurements = []; }],
  ['historical baseline unsettled', x => { x.baseline.evidence.measurements[0].settled = false; }],
  ['historical baseline unit or environment', x => { Object.assign(x.baseline.evidence.measurements[0], { unit: 'ms', environment: 'historical-device' }); }],
]) check(name + ' cannot replace the same-task paired direction', () => {
  const input = fixture(); mutate(input);
  const strategy = buildCandidateSearchStrategy(prepare(input));
  assert.equal(strategy.phase, 'change_direction');
  assert.equal(strategy.history.latest.comparison.candidateOverReference, 1.2);
});
check('actual producer latency p50 name changes direction for a slow candidate', () => {
  const input = fixture(); input.roundFacts.benchmark.profiles[0].metric = 'latency p50';
  input.baseline.evidence.measurements[0].metric = 'latency p50';
  pairFacts(input.roundFacts);
  assert.equal(buildCandidateSearchStrategy(prepare(input)).phase, 'change_direction');
});
check('native cumulative kernel mean drives feedback using valueUs rather than secondary median', () => {
  const input = fixture();
  input.mission = { ...mission, metric: 'kernel_sum_mean_us', semanticSnapshot: { ...mission.semanticSnapshot,
    testSpec: { benchmark: { primaryProfile: 'primary', warmup: 50, repeats: 200,
      measurement: { schemaVersion: 'operator-studio.benchmark-measurement/v1',
        timeScope: 'kernel-duration-sum-per-invocation', statistic: 'arithmetic-mean', unit: 'us', backend: 'mcpti' } } } } };
  for (const row of input.roundFacts.benchmark.profiles) row.metric = 'kernel_sum_mean_us';
  pairFacts(input.roundFacts, {}, { testMission: input.mission, nativeMean: true });
  input.baseline.evidence.testSpecDigest = semanticTestSpecDigest(input.mission.semanticSnapshot.testSpec);
  const strategy = buildCandidateSearchStrategy(prepare(input));
  assert.equal(strategy.phase, 'change_direction');
  assert.equal(strategy.history.latest.comparison.referenceValue, 10);
  assert.equal(strategy.history.latest.comparison.candidateOverReference, 1.2);
  assert.equal(strategy.history.latest.comparison.metric, 'kernel_sum_mean_us');
});
check('foreign round facts cannot be referenced by the strategy', () => {
  const input = prepare(fixture()); input.roundFacts = structuredClone(input.roundFacts);
  input.roundFacts.target.projectId = 'foreign-project';
  const strategy = buildCandidateSearchStrategy(input);
  assert.equal(strategy.phase, 'measure_unknown'); assert.equal(strategy.history.latest, null); assert.deepEqual(strategy.facts, []);
});
check('tampered or foreign catalog yields no strategy', () => {
  const input = prepare(fixture()); input.planningContext.missionId = 'foreign';
  assert.equal(buildCandidateSearchStrategy(input), null);
  const changed = prepare(fixture()); changed.planningContext.facts[0].value = 1000;
  assert.equal(buildCandidateSearchStrategy(changed), null);
});
check('budget null is unknown and explicit zero stays zero', () => {
  const input = prepare(fixture()); input.remainingMissionMs = null; input.agentBudgetMs = null;
  input.roundBudget.remainingMs = null;
  const unknown = buildCandidateSearchStrategy(input);
  assert.equal(unknown.budget.missionRemainingMs, null); assert.equal(unknown.budget.effectiveGenerationBudgetMs, null);
  input.remainingMissionMs = 0;
  assert.equal(buildCandidateSearchStrategy(input).budget.effectiveGenerationBudgetMs, 0);
});
check('invalid or exhausted round metadata never gets relabelled', () => {
  for (const update of [{ status: 'expired' }, { roundId: 'foreign:round:2' }, { deadlineAt: new Date(nowMs).toISOString() }]) {
    const input = prepare(fixture()); input.roundBudget = { ...input.roundBudget, ...update };
    assert.equal(buildCandidateSearchStrategy(input), null);
  }
  assert.equal(buildCandidateSearchStrategy(prepare(fixture(4))), null, 'advice ending is not a new loop stop rule');
});
check('five-round Mission keeps R4 controlled and R5 convergent without changing clocks', () => {
  for (const [n, expected] of [[3, 'controlled_single_mechanism'], [4, 'controlled_single_mechanism'], [5, 'measurement_convergence']]) {
    const input = fixture(n);
    input.mission = { ...mission, testScenario: { fixedRounds: 5, iterationPolicy: { performanceRounds: 5 } } };
    prepare(input);
    const before = JSON.stringify(input), strategy = buildCandidateSearchStrategy(input);
    assert.equal(strategy.stage, expected); assert.equal(strategy.horizon.advisedRounds, 5);
    assert.equal(strategy.budget.deadlineAt, input.roundBudget.deadlineAt);
    assert.equal(strategy.budget.effectiveGenerationBudgetMs, input.agentBudgetMs);
    assert.equal(JSON.stringify(input), before);
    const prompt = buildCandidateGenerationPrompt({ mission: input.mission, goal: 'Optimize', workspace: '/workspace',
      planningContext: input.planningContext, searchStrategyContext: strategy });
    assert.ok(prompt.includes(JSON.stringify(strategy, null, 2)));
    assert.ok(prompt.includes('Removing work present only in the seed'));
  }
  const exhausted = fixture(6);
  exhausted.mission = { ...mission, testScenario: { fixedRounds: 5 } };
  assert.equal(buildCandidateSearchStrategy(prepare(exhausted)), null);
});
check('advisory bounds use the selected policy and respect the smaller fixed bound', () => {
  assert.equal(candidateSearchRoundLimit({}), 3);
  assert.equal(candidateSearchRoundLimit({ testScenario: { fixedRounds: 20 } }), 5);
  assert.equal(candidateSearchRoundLimit({ testScenario: { fixedRounds: 2, iterationPolicy: { performanceRounds: 5 } } }), 2);
  assert.equal(candidateSearchRoundLimit({ testScenario: { fixedRounds: 5, iterationPolicy: { performanceRounds: 3 } } }), 3);
  assert.equal(candidateSearchRoundLimit({ testScenario: { iterationPolicy: {} }, operatorProfile: { iterationPolicy: { performanceRounds: 5 } } }), 1);
  assert.equal(candidateSearchRoundLimit({ testScenario: { fixedRounds: 5 }, operatorProfile: { iterationPolicy: { performanceRounds: 3 } } }), 3);
});
check('renderer rejects stale or expanded Mission advice even with a valid digest', () => {
  const input = fixture(5);
  input.mission = { ...mission, testScenario: { fixedRounds: 5 } };
  prepare(input);
  const strategy = buildCandidateSearchStrategy(input);
  for (const current of [mission, { ...mission, testScenario: { fixedRounds: 3 } }]) {
    const prompt = buildCandidateGenerationPrompt({ mission: current, goal: 'Optimize', workspace: '/workspace',
      planningContext: input.planningContext, searchStrategyContext: strategy });
    assert.ok(!prompt.includes('Host-frozen candidate search strategy'));
  }
  const fresh = prepare(fixture(2)), expanded = buildCandidateSearchStrategy(fresh);
  expanded.horizon.advisedRounds = 5;
  const { strategyDigest, ...body } = expanded;
  expanded.strategyDigest = contentDigest(canonicalJson(body));
  const prompt = buildCandidateGenerationPrompt({ mission, goal: 'Optimize', workspace: '/workspace',
    planningContext: fresh.planningContext, searchStrategyContext: expanded });
  assert.ok(!prompt.includes('Host-frozen candidate search strategy'));
});
check('generate-only does not receive an execution search strategy', () => {
  const input = prepare(fixture()); input.mission = { ...mission, executionMode: 'generate-only' };
  assert.equal(buildCandidateSearchStrategy(input), null);
});
check('renderer receives immutable strategy and preserves full original round facts', () => {
  const input = prepare(fixture()), strategy = buildCandidateSearchStrategy(input);
  const before = JSON.stringify({ input, strategy });
  const prompt = buildCandidateGenerationPrompt({ mission: { ...mission, iterationContext: input.roundFacts },
    goal: 'Optimize one kernel', workspace: '/workspace', baseline: input.baseline,
    planningContext: input.planningContext, searchStrategyContext: strategy });
  assert.ok(prompt.includes(JSON.stringify(strategy, null, 2)));
  assert.ok(prompt.includes(JSON.stringify(input.roundFacts, null, 2)), 'experiment-memory full facts contract remains unchanged');
  assert.ok(prompt.includes('Produce exactly ONE candidate'));
  assert.ok(prompt.includes('at most TWO unexecuted alternatives'));
  assert.ok(prompt.includes('ONE factor'));
  assert.ok(prompt.includes('Do NOT run hidden trials'));
  assert.ok(prompt.includes('Null means unknown, not zero'));
  const marker = 'Return one JSON object and no Markdown fences with this shape: ';
  const example = JSON.parse(prompt.split(marker)[1].split('. The patch field')[0]);
  assert.ok(normalizeIterationPlan(example.candidates[0].iterationPlan), 'strategy uses the existing v1 output schema');
  assert.equal(example.candidates.length, 1);
  assert.equal(JSON.stringify({ input, strategy }), before);
});
check('renderer refuses a tampered or cross-scope strategy without loosening other contracts', () => {
  const input = prepare(fixture()), strategy = buildCandidateSearchStrategy(input);
  for (const bad of [{ ...strategy, phase: 'invented' }, { ...strategy, binding: { ...strategy.binding, projectId: 'foreign' } }]) {
    const prompt = buildCandidateGenerationPrompt({ mission, goal: 'Optimize', workspace: '/workspace',
      planningContext: input.planningContext, searchStrategyContext: bad });
    assert.ok(!prompt.includes('Host-frozen candidate search strategy'));
    assert.ok(prompt.includes('Every object MUST contain exactly two keys: factId and claimedValue'));
  }
});
check('compact fact selection preserves original IDs/values and records omissions', () => {
  const input = prepare(fixture()), strategy = buildCandidateSearchStrategy(input);
  assert.ok(strategy.facts.length <= 12); assert.ok(Buffer.byteLength(canonicalJson(strategy.facts)) <= 8192);
  for (const fact of strategy.facts) assert.deepEqual(fact, input.planningContext.facts.find(item => item.id === fact.id));
  assert.equal(strategy.omittedFacts, input.planningContext.facts.length - strategy.facts.length);
  const { strategyDigest, ...body } = strategy;
  assert.equal(strategyDigest, contentDigest(canonicalJson(body)));
});
check('R4 baseline winner slower than retained best changes direction with exact source/run bindings',()=>{
 const input=withRetainedBest(),before=JSON.stringify(input),strategy=buildCandidateSearchStrategy(input);
 assert.equal(strategy.phase,'change_direction');
 assert.equal(strategy.history.latest.comparison.candidateValue,8);
 assert.equal(strategy.history.latest.comparison.baselineValue,10);
 const best=strategy.history.latest.currentBestComparison;
 assert.equal(best.status,'bound'); assert.equal(best.bestValue,7); assert.equal(best.improvesBest,false);
 assert.equal(best.binding.sourceRunId,'generation-1'); assert.equal(best.binding.runId,'test-1');
 assert.equal(input.currentBest.frozenCandidate.identity.taskId,'queue-task-1');
 assert.equal(input.currentBest.evidenceDecision.binding.taskId,'backend-task-1');
 assert.equal(best.binding.taskId,'queue-task-1','advice retains the original queue identity');
 assert.equal(best.binding.candidateDigest,sha(1)); assert.equal(best.binding.semanticDigest,sha(90));
 assert.equal(JSON.stringify(input),before,'pure best comparison cannot mutate retained source, facts, clock or decision');
});
check('R5 slower than bound best advises convergence without adopting or stopping',()=>{
 const input=withRetainedBest(5),strategy=buildCandidateSearchStrategy(input);
 assert.equal(strategy.phase,'converge'); assert.equal(strategy.stage,'measurement_convergence');
 assert.equal(strategy.adopt,undefined); assert.equal(strategy.stop,undefined);
 const prompt=buildCandidateGenerationPrompt({mission:input.mission,goal:'Optimize',workspace:'/workspace',planningContext:input.planningContext,searchStrategyContext:strategy});
 assert.match(prompt,/For converge, preserve the source-bound current best/);
});
check('a genuine bound improvement over best still permits one-factor refinement',()=>{
 const strategy=buildCandidateSearchStrategy(withRetainedBest(4,6,7));
 assert.equal(strategy.phase,'refine'); assert.equal(strategy.history.latest.currentBestComparison.improvesBest,true);
});
check('current-best comparison uses normalized pairs when cross-run raw ranking reverses', () => {
  for (const [latestValue, referenceValue, expectedPhase, improvesBest] of [[8, 20, 'refine', true], [6, 5, 'change_direction', false]]) {
    const input = withRetainedBest(4, latestValue, 7);
    pairFacts(input.roundFacts, { primary: referenceValue });
    input.roundFacts.history.rounds[0].benchmark = structuredClone(input.roundFacts.benchmark);
    input.planningContext = buildIterationPlanningContext({ mission: input.mission, roundFacts: input.roundFacts, runId: 'current-generation' });
    const strategy = buildCandidateSearchStrategy(input), best = strategy.history.latest.currentBestComparison;
    assert.equal(strategy.phase, expectedPhase);
    assert.equal(best.status, 'bound'); assert.equal(best.improvesBest, improvesBest);
    assert.equal(best.candidateOverReference, latestValue / referenceValue);
    assert.equal(best.bestCandidateOverReference, 0.7);
    assert.equal(best.candidateValue, latestValue); assert.equal(best.bestValue, 7);
  }
});
check('best display labels do not create performance evidence',()=>{
 const input=withRetainedBest();input.currentBest={candidateId:'display-only',value:'0.01 us',status:'active'};
 const strategy=buildCandidateSearchStrategy(input);
 assert.equal(strategy.phase,'measure_unknown');assert.equal(strategy.history.latest.currentBestComparison.status,'unknown');
});
for(const [name,mutate] of [
 ['queue identity replaced by backend ID',x=>{x.currentBest.frozenCandidate.identity.taskId='backend-task-1';x.currentBest.frozenCandidate.acceptance.benchmark.testTaskId='backend-task-1';rebindBestSnapshot(x);}],
 ['decision backend replaced by queue ID',x=>{x.currentBest.evidenceDecision.binding.taskId='queue-task-1';rebindBestSnapshot(x);}],
 ['swapped historical queue and backend IDs',x=>{const b=x.roundFacts.history.rounds[1].benchmark;[b.taskId,b.backendTaskId]=[b.backendTaskId,b.taskId];}],
 ['unbound historical queue ID',x=>{delete x.roundFacts.history.rounds[1].benchmark.taskId;}],
 ['unbound historical backend ID',x=>{delete x.roundFacts.history.rounds[1].benchmark.backendTaskId;}],
 ['conflicting acceptance queue ID',x=>{x.currentBest.frozenCandidate.acceptance.benchmark.testTaskId='other-queue';rebindBestSnapshot(x);}],
 ['missing original queue identity',x=>{delete x.currentBest.frozenCandidate.identity.taskId;delete x.currentBest.frozenCandidate.acceptance.benchmark.testTaskId;rebindBestSnapshot(x);}],
 ['conflicting accepted measurement backend ID',x=>{x.currentBest.frozenCandidate.acceptance.benchmark.result.measurementBinding.binding.taskId='queue-task-1';rebindBestSnapshot(x);}],
 ['missing accepted measurement namespace binding',x=>{delete x.currentBest.frozenCandidate.acceptance.benchmark.result.measurementBinding;rebindBestSnapshot(x);}],
 ['conflicting accepted measurement source binding',x=>{x.currentBest.frozenCandidate.acceptance.benchmark.result.measurementBinding.binding.sourceRunId='other-generation';rebindBestSnapshot(x);}],
 ['historical measured backend replaced by queue ID',x=>{x.roundFacts.history.rounds[1].benchmark.sourceBinding.binding.taskId='queue-task-1';}],
 ['queue ID cannot be matched by prefix removal',x=>{x.roundFacts.history.rounds[1].benchmark.taskId='task-1';}],
 ['source-run conflict',x=>{x.currentBest.frozenCandidate.identity.sourceRunId='foreign';}],
 ['semantic conflict',x=>{x.currentBest.frozenCandidate.identity.semanticDigest=sha(98);}],
 ['test-run conflict',x=>{x.currentBest.evidenceRunId='foreign';rebindBestSnapshot(x);}],
 ['decision source conflict',x=>{x.currentBest.evidenceDecision.binding.sourceRunId='foreign';rebindBestSnapshot(x);}],
 ['unretainable decision',x=>{x.currentBest.evidenceDecision.progress.retainable=false;rebindBestSnapshot(x);}],
 ['forged best value despite valid envelope hash',x=>{x.currentBest.measurements[0].value=0.1;rebindBestSnapshot(x);}],
 ['unsettled best profile',x=>{x.currentBest.measurements[0].settled=false;rebindBestSnapshot(x);}],
 ['best missing paired decision',x=>{delete x.currentBest.evidenceDecision.benchmark.comparisons;rebindBestSnapshot(x);}],
 ['best legacy paired decision',x=>{x.currentBest.evidenceDecision.benchmark.comparisons[0].method='legacy';rebindBestSnapshot(x);}],
 ['best pair reference conflict',x=>{x.currentBest.evidenceDecision.benchmark.comparisons[0].referenceDigest=sha(77);rebindBestSnapshot(x);}],
 ['best pair environment conflict',x=>{x.currentBest.evidenceDecision.benchmark.comparisons[0].environmentDigest=sha(77);rebindBestSnapshot(x);}],
 ['best pair history missing',x=>{delete x.roundFacts.history.rounds[1].benchmark.profiles[0].comparison;}],
 ['best paired reference unsettled',x=>{x.roundFacts.history.rounds[1].benchmark.profiles[0].referenceMeasurement.settled=false;}],
 ['best pair history conflict',x=>{x.roundFacts.history.rounds[1].benchmark.profiles[0].comparison.candidateOverReference=0.01;}],
 ['best source observation conflict',x=>{x.roundFacts.history.rounds[1].candidate.sourceObservation.binding.sourceRunId='foreign';}],
 ['oracle conflict',x=>{x.roundFacts.history.rounds[1].benchmark.oracleDigest=sha(97);}],
 ['best raw environment conflict',x=>{x.roundFacts.history.rounds[1].benchmark.profiles[0].environment='other-device';}],
 ['ambiguous best history',x=>{x.roundFacts.history.rounds.push(structuredClone(x.roundFacts.history.rounds[1]));}],
 ['omitted best history',x=>{x.roundFacts.history.rounds.pop();}],
 ['best absent from frozen current catalog',x=>{x.planningContext=buildIterationPlanningContext({mission:x.mission,roundFacts:null,runId:'current-generation'});}],
]) check(name+' cannot steer a best gain claim',()=>{
 const input=withRetainedBest();mutate(input);const strategy=buildCandidateSearchStrategy(input);
 assert.equal(strategy.phase,'measure_unknown');assert.equal(strategy.history.latest?.currentBestComparison?.status ?? 'unknown','unknown');
});
check('renderer separates concise metadata, current history and baseline versus best reasoning', () => {
  const input=prepare(fixture()),strategy=buildCandidateSearchStrategy(input);
  const prompt=buildCandidateGenerationPrompt({mission,goal:'Optimize',workspace:'/workspace',baseline:input.baseline,
    planningContext:input.planningContext,searchStrategyContext:strategy});
  assert.match(prompt,/aim below 300 UTF-16/);
  assert.match(prompt,/hard limit remains 800/);
  assert.match(prompt,/retained currentBest separately/);
  assert.match(prompt,/Resource limits, occupancy and launch costs remain hypotheses unless actually observed/);
  const marker='Allowed current-history identity pairs (JSON): ';
  const tail=prompt.split(marker)[1];const end=tail.indexOf('\nBefore the final response');
  assert.deepEqual(JSON.parse(tail.slice(0,end)),input.planningContext.priorAttempts.map(({sourceRunId,candidateDigest})=>({sourceRunId,candidateDigest})));
});
check('scalar-only paired history retains a ratio but cannot select a measured direction', () => {
  const input = fixture(); pairFacts(input.roundFacts, {}, { scalarOnly: true });
  const projected = input.roundFacts.benchmark.profiles[0].comparison;
  assert.equal(projected.usable, true); assert.equal(projected.candidateOverReference, 1.2);
  assert.equal(projected.orderObservations.status, 'unknown');
  assert.equal(buildCandidateSearchStrategy(prepare(input)).phase, 'measure_unknown');
});
check('mixed actual ordered directions cannot be labelled a slow mechanism', () => {
  const input = fixture();
  pairFacts(input.roundFacts, {}, { pairKeyByProfile: { primary: 'crossed-one' } });
  const projected = input.roundFacts.benchmark.profiles[0].comparison;
  assert.equal(projected.orderObservations.status, 'observed');
  assert.equal(projected.candidateOverReference, 1.005);
  assert.equal(buildCandidateSearchStrategy(prepare(input)).phase, 'measure_unknown');
});
check('retained scalar-only paired best cannot authorize a known best ordering', () => {
  const input = withRetainedBest(4, 6, 7, { scalarOnlyBest: true });
  const strategy = buildCandidateSearchStrategy(input);
  assert.equal(strategy.phase, 'measure_unknown');
  assert.equal(strategy.history.latest.currentBestComparison.status, 'bound');
  assert.equal(strategy.history.latest.currentBestComparison.direction.status, 'unknown');
  assert.equal(strategy.history.latest.currentBestComparison.improvesBest, null);
});
check('overlap with the bound best remains unknown despite a last-batch ordering', () => {
  const input = withRetainedBest();
  pairFacts(input.roundFacts, {}, { pairKeyByProfile: { primary: 'crossed-best' } });
  input.roundFacts.history.rounds[0].benchmark = structuredClone(input.roundFacts.benchmark);
  input.planningContext = buildIterationPlanningContext({ mission: input.mission, roundFacts: input.roundFacts, runId: 'current-generation' });
  const strategy = buildCandidateSearchStrategy(input);
  assert.equal(strategy.phase, 'measure_unknown');
  assert.equal(strategy.history.latest.currentBestComparison.status, 'bound');
  assert.equal(strategy.history.latest.currentBestComparison.direction.status, 'unknown');
  assert.equal(strategy.history.latest.currentBestComparison.improvesBest, null);
});


check('known progress over best is not erased by a crossed baseline direction', () => {
  const input = withRetainedBest(4, 8, 12);
  pairFacts(input.roundFacts, {}, { pairKeyByProfile: { primary: 'crossed-one' } });
  input.roundFacts.gate.evidenceDecision.progress = { status: 'improved_current_best', retainable: true };
  input.roundFacts.history.rounds[0].benchmark = structuredClone(input.roundFacts.benchmark);
  input.planningContext = buildIterationPlanningContext({ mission: input.mission, roundFacts: input.roundFacts, runId: 'current-generation' });
  const strategy = buildCandidateSearchStrategy(input);
  assert.equal(strategy.history.latest.referenceDirection.status, 'unknown');
  assert.equal(strategy.history.latest.currentBestComparison.direction.status, 'satisfied');
  assert.equal(strategy.phase, 'refine');
});

console.log(JSON.stringify({ status: 'passed', scope: 'CPU fixtures and real renderer only; no hardware/model performance evidence',
  checks: checks.length, names: checks }, null, 2));
