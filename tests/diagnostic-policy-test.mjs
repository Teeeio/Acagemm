import assert from 'node:assert/strict';
import { planCandidateDiagnostics } from '../client-runtime/diagnostic-policy.mjs';
import { parseAgentResult } from '../client-runtime/agent-result.mjs';
import { createBenchmarkCommands } from '../client-runtime/application/benchmark-command.mjs';
import { createAutopilotValidationService } from '../client-runtime/application/autopilot-validation-service.mjs';
import { createCandidateValidationService } from '../client-runtime/application/candidate-validation-service.mjs';
import { createCommandJournal, executeCommand } from '../client-runtime/command-journal.mjs';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const backend = { enabled: true, kind: 'local-metax-c500', liveHardware: false, executionMode: 'maca', mock: false };
const matrix = { environments: ['C500'], stages: ['Correctness','Full Benchmark'], warmup: 50, repeats: 200,
 correctnessCases: 24, testSpec: { benchmark: { primaryProfile: 'primary' } } };
const candidate = { id: 'c3', patchDigest: 'digest3', sourceRunId: 'agent3' };
const state = { activeMissionId: 'm', missions: [{ id:'m', hardware:['C500'] }], agent: { runId: 'agent3', messages: [] },
 candidateEvaluations: [candidate], appliedCandidateId: 'c3', testMatrix: matrix, baseline: { oracleRunPy: 'oracle' }, runHistory: [] };
const input = { state, mission: state.missions[0], candidate, purpose:'candidate', backend, matrix };
const facts = (i, value, ratio = 1.2, attempted = false) => ({ roundFacts: {
 schemaVersion:'operator-studio.round-facts/v1', previous:{missionId:'m',runId:'a'+i, candidateSourceRunId:'a'+i,
 candidateId:'c'+i,candidateDigest:'d'+i,queueRequestId:'t'+i}, correctness:{status:'passed'},
 benchmark:{status:'observed',runId:'t'+i,comparisonBaselineRunId:'base',profiles:[
 {environment:'C500',profile:'primary',metric:'latency_p50',unit:'us',settled:true,value,baselineOverCandidateRatio:ratio}]},
 diagnostics:{tracer:{attempted},profiler:{attempted}}
} });
assert.deepEqual(planCandidateDiagnostics(input).tools,['tracer']);
assert.deepEqual(planCandidateDiagnostics({...input,purpose:'baseline'}).tools,[]);
assert.equal(planCandidateDiagnostics({...input,backend:{kind:'local-c500'}}),null);
assert.deepEqual(planCandidateDiagnostics({...input,backend:{...backend,mock:true}}).tools,[]);
state.runHistory = [facts(2, 50, 0.9, true),facts(1,51)];
assert.equal(planCandidateDiagnostics(input).reason,'no_diagnostic_request');
assert.deepEqual(planCandidateDiagnostics(input).tools,[]);
assert.deepEqual(planCandidateDiagnostics(input).reproducibility,{enabled:false,order:'ABBA',budgetMs:45000});
state.runHistory[0].roundFacts.diagnostics.tracer.attempted = false;
state.runHistory[0].roundFacts.diagnostics.profiler.attempted = false;
assert.equal(planCandidateDiagnostics(input).reason,'no_diagnostic_request');
state.runHistory = [facts(2,50),facts(1,50.1)];
assert.equal(planCandidateDiagnostics(input).reason,'no_diagnostic_request');
state.runHistory[1].roundFacts.benchmark.comparisonBaselineRunId='foreign';
assert.deepEqual(planCandidateDiagnostics(input).tools,[]);
state.runHistory = [facts(2,50,0.9)];
input.mission.metric='latency p50';
state.runHistory[0].roundFacts.benchmark.profiles[0].metric='latency p50';
assert.equal(planCandidateDiagnostics(input).reason,'no_diagnostic_request','actual product metric label triggers diagnosis');
delete input.mission.metric;
state.runHistory = [facts(2,40),facts(1,50)];
assert.deepEqual(planCandidateDiagnostics(input).tools,[]);
state.runHistory[0].roundFacts.previous.missionId='foreign';
state.runHistory[1].roundFacts.correctness.status='failed';
assert.match(planCandidateDiagnostics(input).reason,/^first_valid_candidate:/);

candidate.iterationPlan = { schemaVersion: 'operator-studio.iteration-plan/v1', hypothesis: 'MMA usage may limit this edit',
  expectedEffect: { metric: 'latency_p50', direction: 'decrease', reason: 'Test more parallel work' },
  falsification: 'Reject the mechanism when the requested counter contradicts it' };
candidate.iterationPlanning = { status: 'validated', binding: { missionId: 'm', projectId: null,
  candidateDigest: candidate.patchDigest, sourceRunId: candidate.sourceRunId } };
candidate.analysisRequest = { tools:['profiler'],reason:'inspect MMA',metrics:['AP MMA Duty ratio'] };
const parsed = parseAgentResult([{type:'agent_message',text:JSON.stringify({candidates:[candidate]})}]);
assert.deepEqual(parsed.candidates[0].analysisRequest,candidate.analysisRequest,'real result parser must preserve structured request');
assert.deepEqual(planCandidateDiagnostics(input).tools,['tracer','profiler'],'no hint needs current trace');
candidate.analysisRequest.command='sh';
assert.equal(parseAgentResult([{type:'agent_message',text:JSON.stringify({candidates:[candidate]})}]).candidates[0].analysisRequest,undefined);
delete candidate.analysisRequest.command;
candidate.sourceRunId='stale';
assert.match(planCandidateDiagnostics(input).reason,/^first_valid_candidate:/);
candidate.sourceRunId='agent3';
state.runHistory = [facts(2,40)];
state.runHistory[0].roundFacts.diagnostics.tracer = {attempted:true,usableForOptimization:true,events:[{name:'auxiliary_setup'}],diagnosticContext:{kernelSelection:{names:['_gemm_kernel']}}};
assert.deepEqual(planCandidateDiagnostics(input).tools,['tracer','profiler'],'paired profiling always needs fresh role traces, even with historical hints');
assert.deepEqual(planCandidateDiagnostics(input).kernelNames,['_gemm_kernel']);

let submitted, saved;
const command = createBenchmarkCommands({ addAuditEvent(){},appendRuntimeEvent(){},baselineMatchesMatrix:()=>true,
 createSemanticTaskBinding(){throw Error('unused')},hashKey:()=>'',isFixedOperatorMission:()=>false,
 localC500Config:backend,missionShapeKeyFor:()=>'',normalizeBaselineKind:x=>x,
 operatorTestQueue:{submit:async request=>{submitted=structuredClone(request);return{taskId:'queue-task',submittedAt:'now'}}},
 readMissionRunPy:async()=>({content:'candidate',source:'workspace'}),resolveBaselineRunPlan(){throw Error('unused')}
})['start-benchmark'];
const prepared = await command.prepare({state,body:{diagnosticsPlan:{tools:['shell']}},intent:{runId:'request'},
 recordIntent:async intent=>{saved=structuredClone(intent)},runEffect:fn=>fn()});
assert.deepEqual(submitted.diagnosticsPlan.tools,['tracer','profiler']);
assert.deepEqual(submitted.diagnosticsPlan.metrics,['AP MMA Duty ratio']);
assert.equal(submitted.tracer.enabled,true);
assert.equal(submitted.diagnosticsPlan.reproducibility.enabled,false);
assert.equal(submitted.profiler.enabled,true);
assert.equal(submitted.matrix.repeats,200);
assert.equal(submitted.matrix.correctnessCases,24);
assert.deepEqual(saved.request.diagnosticsPlan,submitted.diagnosticsPlan);
command.apply(state,prepared.payload);
assert.deepEqual(state.benchmark.diagnosticsPlan,submitted.diagnosticsPlan);
candidate.analysisRequest={tools:['tracer'],reason:'changed after freeze'};
await command.prepare({state,body:{},intent:saved,recordIntent(){throw Error('must replay frozen intent')},runEffect:fn=>fn()});
assert.deepEqual(submitted.diagnosticsPlan.tools,['tracer','profiler'],'recovery never recomputes the frozen plan');
assert.equal(planCandidateDiagnostics(input).reproducibility.enabled,false,'a tracer question does not request a second ABBA process');
console.log('[diagnostic-policy] Scheduling, parser, production submission and replay passed');


{
  const planned = planCandidateDiagnostics({ state: { runHistory: [] }, mission: { id: 'm', hardware: ['C500'] },
    purpose: 'candidate', backend: { kind: 'local-metax-c500', enabled: true }, matrix: {} });
  assert.deepEqual(planned.reproducibility, { enabled: false, order: 'ABBA', budgetMs: 45000 });
  assert.equal(planned.baselineComparison, true);
  assert.equal(planned.budgetMs, 180000);
  const baseline = planCandidateDiagnostics({ state: {}, mission: { id: 'm' }, purpose: 'baseline', backend: { kind: 'local-metax-c500' }, matrix: {} });
  assert.equal(baseline.reproducibility, undefined);
  assert.equal(baseline.baselineComparison, undefined);
}


// History is not a capability cache. A new candidate's selectors are not yet
// observed; the adapter must check fresh selectors/version before perf_exec.
{
  const failure = facts(1, 50, 1.2, true);
  failure.roundFacts.diagnostics.profiler = { attempted: false, status: 'not_supported',
    code: 'METAX_PROFILER_SELECTOR_UNSUPPORTED', failureClassification: 'structural', retryable: false,
    selectorFailureIdentity: { toolVersion: 'old', selectorDigest: 'old', deviceIdentity: { driver: 'old' } } };
  const latest = facts(3, 53), prior = facts(2, 50);
  const memory = { ...state, runHistory: [latest, prior, failure] };
  const automatic = planCandidateDiagnostics({ ...input, state: memory, candidate: { ...candidate, analysisRequest: undefined } });
  assert.equal(automatic.reason, 'no_diagnostic_request');
  assert.deepEqual(automatic.tools, [], 'raw historical plateau is not an unanswered diagnostic request');
  for (const code of ['METAX_PROFILER_SELECTOR_UNSUPPORTED', 'METAX_DIAGNOSTIC_TIMEOUT', 'METAX_DIAGNOSTIC_REPORT_MISMATCH']) {
    failure.roundFacts.diagnostics.profiler.code = code;
    failure.roundFacts.diagnostics.profiler.selectorFailureIdentity.toolVersion = 'changed';
    failure.roundFacts.diagnostics.profiler.selectorFailureIdentity.selectorDigest = 'changed';
    failure.roundFacts.diagnostics.profiler.selectorFailureIdentity.deviceIdentity.driver = 'changed';
    const next = planCandidateDiagnostics({ ...input, state: memory, candidate: { ...candidate, analysisRequest: undefined } });
    assert.deepEqual(next.tools, [], 'historical capability changes alone do not request fresh work');
    assert.equal(next.budgetMs, 180000);
  }
  assert.deepEqual(planCandidateDiagnostics({ ...input, state: memory, purpose: 'baseline' }).tools, []);
  assert.equal(matrix.repeats, 200);
  assert.equal(matrix.correctnessCases, 24);
}

// Missing optional diagnostic prerequisites never weaken or reject formal tests.
{
  const original = structuredClone(input);
  const request = { tools: ['profiler'], reason: 'Which counter contradicts the mechanism?', metrics: ['Total Cycles'] };
  const planned = extra => planCandidateDiagnostics({ ...original,
    candidate: { ...original.candidate, analysisRequest: { ...request, ...extra } } });
  assert.equal(planned({}).baselineComparison, true);
  assert.equal(planned({role:'candidate'}).baselineComparison, true, 'tracer keeps both roles');
  assert.equal(planned({role:'candidate'}).role, 'candidate');
  assert.equal(planned({role:'paired'}).baselineComparison, true);
  assert.deepEqual(planned({metrics:undefined}).tools, []);
  assert.match(planned({metrics:undefined}).reason, /profiler_request_missing_metrics/);
  assert.deepEqual(planned({metrics:[]}).tools, []);
  for (const field of ['missionId','candidateDigest','sourceRunId']) {
    const broken = structuredClone(original); broken.candidate.iterationPlanning.binding[field] = 'foreign';
    const result = planCandidateDiagnostics({ ...broken, candidate: { ...broken.candidate, analysisRequest: request } });
    assert.deepEqual(result.tools, []); assert.match(result.reason, /profiler_request_plan_unbound/);
  }
  const absent = structuredClone(original); delete absent.candidate.iterationPlan;
  assert.deepEqual(planCandidateDiagnostics({ ...absent, candidate: { ...absent.candidate, analysisRequest: request } }).tools, []);
  const first = planCandidateDiagnostics({ ...original, state: { ...original.state, runHistory: [] },
    candidate: { ...original.candidate, analysisRequest: {...request,metrics:[]} } });
  assert.deepEqual(first.tools, ['tracer']); assert.equal(first.reproducibility.enabled, false);
  assert.deepEqual(input.matrix, original.matrix);
}

{
  const request={tools:['profiler'],reason:'Check the candidate work hypothesis',metrics:['Total Cycles'],role:'candidate'};
  for (const mutate of [c=>{c.iterationPlanning.status='not_recorded'},c=>{c.iterationPlanning.binding.projectId='foreign'},
    c=>{c.iterationPlanning.binding.sourceSetDigest='old';c.sourceObservation={sourceSetDigest:'new'}},
    c=>{c.iterationPlan.falsification=''},c=>{delete c.iterationPlan.expectedEffect}]) {
    const changed=structuredClone(candidate);changed.analysisRequest=request;mutate(changed);
    assert.match(planCandidateDiagnostics({...input,candidate:changed}).reason,/profiler_request_plan_unbound/);
  }
  const stale=structuredClone(candidate);stale.analysisRequest=request;stale.sourceRunId='old-generation';
  assert.deepEqual(planCandidateDiagnostics({...input,candidate:stale}).tools,[]);
  const before=structuredClone(input.matrix);
  const invalid=structuredClone(candidate);invalid.analysisRequest={tools:['profiler'],reason:'No metrics'};
  state.candidateEvaluations=[invalid];
  await command.prepare({state,body:{},intent:{runId:'optional-skip'},recordIntent:async()=>{},runEffect:fn=>fn()});
  assert.deepEqual(submitted.diagnosticsPlan.tools,[]);
  assert.match(submitted.diagnosticsPlan.reason,/profiler_request_missing_metrics/);
  assert.deepEqual(submitted.matrix,before,'actual production queue request retains full formal matrix on optional refusal');
  const legacy=structuredClone(saved);legacy.request.diagnosticsPlan.reproducibility.enabled=true;
  await command.prepare({state,body:{},intent:legacy,recordIntent(){throw Error('legacy replay changed')},runEffect:fn=>fn()});
  assert.deepEqual(submitted.diagnosticsPlan,legacy.request.diagnosticsPlan,'preexisting frozen plan is never retroactively rescheduled');
}

// Actual automatic/manual services -> durable public command -> immutable-source
// port -> queue request. Backend and immutable store are inert injected ports.
{
  const root = await mkdtemp(path.join(os.tmpdir(), 'terminal-diagnostics-'));
  const nowMs = Date.parse('2026-10-18T20:00:00.000Z');
  let serial = 0;
  const fixture = () => {
    const number = 5, id = 'terminal-mission', rid = 'terminal-agent', cid = 'terminal-candidate';
    const roundId = id + ':round:' + number, patchDigest = 'sha256:' + 'a'.repeat(64);
    const testMatrix = { ...structuredClone(matrix), testSpec: { benchmark: {
      primaryProfile: 'primary', requiredProfiles: ['primary', 'small', 'boundary'],
      settleTolerance: 0.02, maxSettlements: 8 } } };
    const mission = { id, projectId: 'terminal-project', hardware: ['C500'], testScenario: { fixedRounds: 5 } };
    const current = { id: cid, patchDigest, sourceRunId: rid,
      analysisRequest: { tools: ['profiler'], reason: 'Observe the next implementation choice', metrics: ['Total Cycles'] },
      iterationPlan: { schemaVersion: 'operator-studio.iteration-plan/v1', hypothesis: 'Counter may explain the edit',
        expectedEffect: { metric: 'latency p50', direction: 'decrease', reason: 'Select the next edit' }, falsification: 'Reject if counter contradicts' },
      iterationPlanning: { status: 'validated', binding: { missionId: id, projectId: mission.projectId,
        candidateDigest: patchDigest, sourceRunId: rid } } };
    const value = { stateVersion: 0, activeMissionId: id, missions: [mission], stage: 'validation', patchApplied: true,
      appliedCandidateId: cid, candidateEvaluations: [current], testMatrix, runHistory: [],
      baseline: { status: 'complete', kind: 'pytorch_reference', oracleRunPy: 'oracle' },
      benchmark: { status: 'idle' }, iterationStats: { round: number - 1, performanceRounds: 1,
        roundBudget: { roundId, roundNumber: number, startedAt: new Date(nowMs - 1000).toISOString(),
          deadlineAt: new Date(nowMs - 1000 + 900000).toISOString(), budgetMs: 900000, status: 'active' } },
      agent: { runId: rid, missionId: id, roundId, status: 'completed', resourceRelease: { confirmed: true }, messages: [],
        planningContext: { missionId: id, runId: rid, roundId } } };
    return { value, mission, current };
  };
  const run = async ({ automatic = true, mutate = () => {}, body = {} } = {}) => {
    const f = fixture(); mutate(f);
    const requests = [], intents = [], sourceText = 'def run(inputs): return inputs';
    let frozen;
    const registry = createBenchmarkCommands({ addAuditEvent(){}, appendRuntimeEvent(){}, baselineMatchesMatrix: () => true,
      createSemanticTaskBinding(){ throw Error('no frozen semantic fixture'); }, hashKey: x => x,
      isFixedOperatorMission: () => false, localC500Config: backend, missionShapeKeyFor: () => '', normalizeBaselineKind: x => x,
      now: () => new Date(nowMs), readMissionRunPy(){ throw Error('frozen source only'); }, resolveBaselineRunPlan(){ throw Error('candidate only'); },
      freezeCandidateSource: async ({ state: v, mission: m, candidate: c }) => {
        frozen = { missionId: m.id, candidateId: c.id, patchDigest: c.patchDigest, sourceRunId: c.sourceRunId,
          manifestDigest: 'sha256:' + 'b'.repeat(64), roundId: v.iterationStats.roundBudget.roundId };
        return structuredClone(frozen);
      },
      readPendingCandidate: async () => ({ manifestDigest: frozen.manifestDigest,
        manifest: { missionId: f.mission.id, candidateId: f.current.id, patchDigest: f.current.patchDigest,
          roundBudget: structuredClone(f.value.iterationStats.roundBudget), mission: structuredClone(f.mission),
          baseline: { metadata: { kind: 'pytorch_reference', source: { authority: 'fixture', path: 'oracle.py' } } },
          testMatrix: structuredClone(f.value.testMatrix), candidate: structuredClone(f.current), entrypoint: 'run.py' },
        files: [{ path: 'run.py', content: Buffer.from(sourceText).toString('base64') }],
        baseline: { content: Buffer.from('oracle').toString('base64') } }),
      operatorTestQueue: { submit: async request => { requests.push(structuredClone(request)); return { taskId: 'task-' + serial, submittedAt: new Date(nowMs).toISOString() }; } }
    });
    const journal = createCommandJournal({ filePath: path.join(root, 'journal-' + (++serial) + '.jsonl') });
    const execute = async input => { const result = await executeCommand(input); intents.push(structuredClone(result.entry.intent)); return result; };
    const saveState = async v => ({ ...v, stateVersion: v.stateVersion + 1 });
    if (automatic) {
      const service = createAutopilotValidationService({ executeCommand: execute, journal, saveState, registry,
        inferMissionMatrix: () => f.value.testMatrix });
      await service.startCandidateTest({ state: f.value, mission: f.mission });
    } else {
      const service = createCandidateValidationService({ loadState: async () => f.value, persistState: saveState,
        executeCommand: execute, journal, registry, guardSupportedRuntimeAction(){}, guardMutation(){}, guardWorkflowTransition(){} });
      await service.startBenchmark({ purpose: 'candidate', candidate: f.current.id, ...body });
    }
    return { ...f, request: requests.at(-1), intent: intents.at(-1), registry };
  };
  try {
    const terminal = await run();
    assert.deepEqual(terminal.request.diagnosticsPlan.tools, [], 'known automatic final round has no next diagnostic consumer');
    assert.equal(terminal.request.diagnosticsPlan.reason, 'automatic_final_round_no_next_generation');
    assert.equal(terminal.request.tracer.enabled, false); assert.equal(terminal.request.profiler.enabled, false);
    assert.deepEqual(terminal.request.matrix, terminal.value.testMatrix, 'formal matrix is unchanged');
    assert.equal(terminal.request.matrix.correctnessCases, 24); assert.equal(terminal.request.matrix.repeats, 200);
    assert.equal(terminal.request.matrix.warmup, 50); assert.equal(terminal.request.matrix.testSpec.benchmark.maxSettlements, 8);
    assert.equal(terminal.request.matrix.testSpec.benchmark.settleTolerance, 0.02);
    assert.deepEqual(terminal.request.matrix.testSpec.benchmark.requiredProfiles, ['primary', 'small', 'boundary']);
    assert.equal(terminal.value.iterationStats.round, 4, 'planning does not settle a round');
    for (const body of [{}, { automaticIteration: true, knownTerminalAutomaticRound: true }]) {
      const manual = await run({ automatic: false, body });
      assert.deepEqual(manual.request.diagnosticsPlan.tools, ['tracer', 'profiler'], 'manual/forged body is not the internal automatic origin');
    }
    for (const mutate of [
      f => { f.value.agent.roundId = 'terminal-mission:round:4'; },
      f => { f.value.agent.runId = 'different-agent'; },
      f => { f.current.iterationPlanning.binding.candidateDigest = 'different-patch'; },
      f => { f.value.agent.planningContext.roundId = 'terminal-mission:round:4'; },
      f => { delete f.mission.testScenario.fixedRounds; },
      f => { f.mission.executionMode = 'generate-only'; },
      f => { f.mission.testScenario = { iterationPolicy: { performanceRounds: 3 } }; f.value.iterationStats.performanceRounds = 1; },
      f => { f.mission.testScenario.fixedRounds = 6; }
    ]) {
      const other = await run({ mutate });
      assert.ok(other.request.diagnosticsPlan.tools.includes('tracer'), 'unknown/manual/mismatched or nonterminal evidence must retain optional scheduling');
      assert.notEqual(other.request.diagnosticsPlan.reason, 'automatic_final_round_no_next_generation');
    }
    const phasedFinal = await run({ mutate: f => { f.mission.testScenario = { iterationPolicy: { performanceRounds: 2 } }; } });
    assert.deepEqual(phasedFinal.request.diagnosticsPlan.tools, [], 'phased final successful evidence round uses the same rule');
    const old = await run({ automatic: false });
    let replay;
    const replayCommand = createBenchmarkCommands({ operatorTestQueue: { submit: async request => { replay = structuredClone(request); return { taskId: 'old-task', submittedAt: 'old' }; } } })['start-benchmark'];
    await replayCommand.prepare({ state: terminal.value, body: { automaticIteration: true }, deps: { automaticIteration: true },
      intent: old.intent, recordIntent(){ throw Error('frozen replay must not replan'); }, runEffect: fn => fn() });
    assert.deepEqual(replay, old.intent.request, 'old frozen request including tools/deadline/source replays byte-equivalent');
    assert.deepEqual(replay.diagnosticsPlan.tools, ['tracer', 'profiler']);
  } finally { await rm(root, { recursive: true, force: true }); }
  console.log('[diagnostic-policy] automatic final-round public command, manual and replay boundary passed');
}
