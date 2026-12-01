// Application contract: all Agent/workspace effects are injected fakes.
import assert from 'node:assert/strict';
import { createAgentRoundService } from '../client-runtime/application/agent-round-service.mjs';
import { retrieveExperienceContext, emptyExperienceStore } from '../client-runtime/experience-contract.mjs';
import { semanticTestSpecDigest } from '../client-runtime/semantic-snapshot.mjs';
import { ROUND_BUDGET_MS } from '../client-runtime/round-budget-contract.mjs';
import { buildBaselineEvidence } from '../client-runtime/accept-gate.mjs';
import { applyOperatorTestSnapshot } from '../client-runtime/operator-test-evidence.mjs';

const mission = { id: 'm', projectId: 'p', operator: 'reduce_sum', hardware: ['cpu'] };
const make = (overrides = {}) => {
  const calls = []; let clock = 1000; let captured;
  const ports = {
    nowMs: () => clock,
    resetMissionRunState: () => calls.push('reset'),
    resetMissionWorkspace: async () => calls.push('workspace'),
    createWorkspaceCheckpoint: async () => { calls.push('checkpoint'); return { id: 'cp' }; },
    startAgentRun: (state) => { calls.push('fallback'); state.agent = { runId: 'fixture-run' }; }, appendRuntimeEvent: () => calls.push('event'),
    isManagedWorkspaceRuntimeMode: (mode) => mode === 'managed',
    roundExperience: {
      collect: async () => { calls.push('collect'); return { skipped: 1 }; },
      prepare: async ({ state, roundId }) => {
        calls.push('experience'); assert.equal(state.iterationStats.roundBudget.roundId, roundId);
        const context = retrieveExperienceContext(emptyExperienceStore(), { projectId: 'p', missionId: 'm', roundId, scope: { operator: 'reduce_sum', hardware: ['cpu'] } }, { now: '2026-09-07T12:00:00.000Z' });
        state.iterationStats.roundExperience = context; return context;
      },
    },
    agentRuntime: { startRun: async (input) => { calls.push('agent'); captured = input; return { handled: true, state: { ...input.state, started: true } }; } },
    ...overrides,
  };
  return { service: createAgentRoundService(ports), calls, ports, setClock: (value) => { clock = value; }, captured: () => captured };
};
const input = (state, runtimeMode = 'managed') => ({ state, mission, goal: 'g', workspace: '/w', runtimeMode });
const baselineSpec={schemaVersion:'agent-round-test-spec'}, baselineSource={path:'oracle.py',kind:'pytorch_reference'};
const stateFor = () => ({ activeMissionId: 'm', iterationStats: {}, workflowRecovery: { checkpoints: [] },
  testMatrix:{environments:['test-device'],testSpec:baselineSpec},baseline:{status:'complete',source:baselineSource,evidence:{status:'complete',
    liveHardware:true,settled:true,comparisonUsable:true,environment:'test-device',runId:'baseline-run',testTaskId:'baseline-task',
    completedAt:new Date(1000).toISOString(),source:baselineSource,testSpecDigest:semanticTestSpecDigest(baselineSpec),
    materialization:{schemaVersion:'operator-studio.baseline-materialization/v1',createdAt:new Date(0).toISOString(),
      source:baselineSource,testSpec:baselineSpec,validation:{ok:true}}}} });

const managed = make(); const state = stateFor();
const result = await managed.service.startRound(input(state));
assert.equal(result.started, true); assert.equal(state.workflowRecovery.checkpoints.length, 1);
assert.deepEqual(managed.calls, ['collect', 'reset', 'experience', 'checkpoint', 'agent']);
assert.equal(managed.captured().resumeThreadId, null);
assert.equal(managed.captured().resumeSourceRunId, null);
assert.equal(managed.captured().experienceContext, state.iterationStats.roundExperience);
assert.equal(managed.captured().roundId, 'm:round:1');
assert.equal(result.iterationStats.roundExperience, managed.captured().experienceContext);
assert.equal(Date.parse(state.iterationStats.roundBudget.deadlineAt) - Date.parse(state.iterationStats.roundBudget.startedAt), ROUND_BUDGET_MS);

const resumed = make({ resetMissionRunState: state => {
  resumed.calls.push('reset');
  state.iterationStats.roundFacts = { previous: { runId: state.agent.runId }, failure: { code: 'LATEST_TEST_FAILURE' } };
  state.agent = {};
} });
const resumedState = stateFor();
resumedState.agent = { missionId: 'm', runId: 'prior-run', threadId: 'mission-session', runtimeKind: 'codex-cli',
  workspace: '/w', status: 'completed', resourceRelease: { confirmed: true } };
const originalPrepare = resumed.ports.roundExperience.prepare;
resumed.ports.roundExperience.prepare = async input => {
  assert.equal(input.state.iterationStats.roundFacts.failure.code, 'LATEST_TEST_FAILURE', 'knowledge sees the just-finished test facts');
  return originalPrepare(input);
};
await resumed.service.startRound(input(resumedState, 'codex-cli'));
assert.equal(resumed.captured().resumeThreadId, 'mission-session', 'automatic continuation captures the session before reset');
assert.equal(resumed.captured().resumeSourceRunId, 'prior-run');
assert.equal(resumed.captured().state.iterationStats.roundFacts.previous.runId, 'prior-run');
const missingSession = stateFor();
missingSession.agent = { ...resumedState.agent, missionId: 'm', runId: 'real-prior-run', status: 'completed' };
const refused = make();
await assert.rejects(refused.service.startRound(input(missingSession, 'codex-cli')), { code: 'AGENT_SESSION_RESUME_MISSING' });
assert.deepEqual(refused.calls, [], 'a missing established session cannot silently launch a fresh Agent');

const blocked = make({ roundExperience: { collect: async () => ({}), prepare: async () => { throw Object.assign(new Error('lookup unavailable'), { code: 'ROUND_EXPERIENCE_TIMEOUT' }); } } });
await assert.rejects(blocked.service.startRound(input(stateFor())), (error) => error.code === 'ROUND_EXPERIENCE_TIMEOUT');
assert.deepEqual(blocked.calls, ['reset']);

const late = make();
late.ports.roundExperience.prepare = async () => { late.setClock(1000 + ROUND_BUDGET_MS); return {}; };
await assert.rejects(late.service.startRound(input(stateFor())), (error) => error.code === 'ROUND_BUDGET_EXCEEDED');
assert.equal(late.calls.includes('agent'), false); assert.equal(late.calls.includes('reset'), true);

const fixture = make({ agentRuntime: { startRun: async () => ({ handled: false }) } });
const fixtureState = stateFor(); await fixture.service.startRound(input(fixtureState, 'reference-fixture'));
assert.deepEqual(fixture.calls, ['collect', 'reset', 'experience', 'workspace', 'fallback', 'event']);
assert.ok(fixtureState.iterationStats.roundExperience);

assert.throws(() => createAgentRoundService({ ...managed.ports, roundExperience: undefined }), /roundExperience/);
assert.throws(() => createAgentRoundService({ ...managed.ports, nowMs: undefined }), /nowMs/);
console.log('[agent-round-service] budget start, frozen experience, failure barriers, managed and fixture launch contracts passed');

const warming = make();
warming.ports.roundExperience.preflightCollection = async () => { warming.calls.push('preflight'); warming.setClock(8000); };
await warming.service.startRound(input(stateFor()));
assert.deepEqual(warming.calls, ['preflight', 'collect', 'reset', 'experience', 'checkpoint', 'agent']);
const coldFailure = make();
coldFailure.ports.roundExperience.preflightCollection = async () => { throw Error('cold probe failed'); };
await assert.rejects(coldFailure.service.startRound(input(stateFor())), /cold probe failed/);
assert.deepEqual(coldFailure.calls, []);
console.log('[agent-round-service] environment preflight order and failure barrier passed');

const missionLate = make();
const limitedState = { ...stateFor(), missionBudgetMs: 10, missionBudgetStartedAt: new Date(1000).toISOString() };
missionLate.ports.roundExperience.collect = async ({ timeoutMs }) => {
  assert.equal(timeoutMs, 10); missionLate.setClock(1010);
};
await assert.rejects(missionLate.service.startRound(input(limitedState, 'reference-fixture')),
  (error) => error.code === 'ROUND_EXPERIENCE_BUDGET_EXCEEDED');
assert.deepEqual(missionLate.calls, []);
console.log('[agent-round-service] collection is capped by Mission time and late completion cannot launch');


// Actual pure metadata-repair DTO; all runtime and filesystem effects stay fake.
const { buildCandidateMetadataRepair } = await import('../client-runtime/candidate-generation/index.mjs');
const { buildIterationPlanningContext } = await import('../client-runtime/candidate-generation/iteration-plan.mjs');
const { observeCandidateSource } = await import('../client-runtime/candidate-generation/source-observation.mjs');
const repairMission = { ...mission, semanticSnapshot: { digest: `sha256:${'a'.repeat(64)}` } };
function repairState() {
  const candidate = { id: 'candidate-repair', files: 'run.py', patchDigest: `sha256:${'b'.repeat(64)}`, sourceRunId: 'source-generation' };
  const roundId = 'm:round:1';
  const planningContext = buildIterationPlanningContext({ mission: repairMission, runId: candidate.sourceRunId, roundId, requireValidatedPlan: true });
  const sourceObservation = observeCandidateSource({ mission: repairMission, candidate, sourceFiles: { 'run.py': 'def run(inputs):\n    return inputs + 1\n' }, requiredFiles: ['run.py'] });
  const metadataRepair = buildCandidateMetadataRepair({ mission: repairMission, candidate, planningContext, sourceObservation,
    planning: { passed: false, code: 'CANDIDATE_ITERATION_PLAN_REQUIRED', detail: 'Missing formal plan metadata.' } });
  assert.ok(metadataRepair);
  const state = stateFor();
  state.iterationStats = { roundBudget: { roundId, roundNumber: 1, startedAt: new Date(1000).toISOString(), deadlineAt: new Date(1000 + ROUND_BUDGET_MS).toISOString(), budgetMs: ROUND_BUDGET_MS, status: 'active' },
    currentRoundCorrectnessAttempts: 2, currentRoundGenerationAttempts: 3,
    roundExperience: retrieveExperienceContext(emptyExperienceStore(), { projectId: 'p', missionId: 'm', roundId, scope: { operator: 'reduce_sum', hardware: ['cpu'] } }, { now: '2026-09-07T12:00:00.000Z' }),
    roundExperienceSelection: { preservedSelection: true } };
  state.workflowRecovery.checkpoints = [{ id: 'original-cp', missionId: 'm', stage: 'agent-run-baseline', stableDigest: `sha256:${'c'.repeat(64)}`, stableChangedFiles: [] }];
  state.agent = { runId: candidate.sourceRunId, budgetMs: 600000, planningContext, candidateValidation: { metadataRepair },
    generationOrigin: { schemaVersion: 'operator-studio.generation-origin/v1', missionId: 'm', roundId, workspace: { checkpointId: 'original-cp', digest: `sha256:${'c'.repeat(64)}` } } };
  return state;
}
const repairedState = repairState();
const preserved = structuredClone(repairedState);
const metadata = make({
  assertTargetReady: async () => { throw Error('metadata repair must not probe a device'); },
  roundExperience: { preflightCollection: async () => { throw Error('unexpected experience preflight'); }, collect: async () => { throw Error('unexpected collect'); }, prepare: async () => { throw Error('unexpected prepare'); } },
  createWorkspaceCheckpoint: async () => { throw Error('a repair checkpoint would hide the unchanged candidate Diff'); },
  resetMissionRunState: (state) => { state.workflowRecovery = { checkpoints: [] }; state.agent = { runId: 'source-generation' }; },
  agentRuntime: { startRun: async input => {
    assert.deepEqual(input.metadataRepair, preserved.agent.candidateValidation.metadataRepair);
    assert.notEqual(input.metadataRepair, preserved.agent.candidateValidation.metadataRepair);
    assert.deepEqual(input.state.workflowRecovery.checkpoints, preserved.workflowRecovery.checkpoints);
    assert.deepEqual(input.experienceContext, preserved.iterationStats.roundExperience);
    return { handled: true, state: { ...input.state, agent: { runId: 'metadata-recovery-run' }, iterationStats: {}, workflowRecovery: { checkpoints: [] } } };
  } },
});
metadata.setClock(2000);
const repaired = await metadata.service.startRound({ ...input(repairedState), mission: repairMission });
assert.deepEqual(repaired.workflowRecovery.checkpoints, preserved.workflowRecovery.checkpoints);
assert.deepEqual(repaired.agent.generationOrigin, preserved.agent.generationOrigin);
assert.deepEqual(repaired.iterationStats.roundBudget, preserved.iterationStats.roundBudget);
assert.deepEqual(repaired.iterationStats.roundExperience, preserved.iterationStats.roundExperience);
assert.deepEqual(repaired.iterationStats.roundExperienceSelection, preserved.iterationStats.roundExperienceSelection);
assert.equal(repaired.iterationStats.currentRoundCorrectnessAttempts, 2);assert.equal(repaired.iterationStats.currentRoundGenerationAttempts, 3);
for (const corrupt of [
  state => { state.agent.candidateValidation.metadataRepair.binding.missionId = 'foreign'; },
  state => { state.agent.candidateValidation.metadataRepair.binding.sourceSetDigest = `sha256:${'d'.repeat(64)}`; },
  state => { state.iterationStats.roundBudget.status = 'completed'; },
  state => { state.agent.planningContext = { ...state.agent.planningContext, catalogDigest: `sha256:${'e'.repeat(64)}` }; },
]) {
  const invalid = repairState();corrupt(invalid);
  const refused = make({ assertTargetReady: async () => { throw Error('invalid repair must not fall back to ordinary generation'); } });
  await assert.rejects(refused.service.startRound({ ...input(invalid), mission: repairMission }), error => error.code === 'CANDIDATE_METADATA_REPAIR_CONTEXT_MISMATCH' && error.status === 409 && error.retryable === false);
  assert.deepEqual(refused.calls, []);
}
const expiredRepair = make();expiredRepair.setClock(1000 + ROUND_BUDGET_MS);
await assert.rejects(expiredRepair.service.startRound({ ...input(repairState()), mission: repairMission }), { code: 'ROUND_BUDGET_EXCEEDED' });
assert.deepEqual(expiredRepair.calls, []);
const noFrozenExperience = repairState();noFrozenExperience.iterationStats.roundExperience = null;
const missingExperience = make();await assert.rejects(missingExperience.service.startRound({ ...input(noFrozenExperience), mission: repairMission }));
assert.deepEqual(missingExperience.calls, []);
console.log('[agent-round-service] bound metadata-only repair retains checkpoint, origin, experience, clock and attempt counts; mismatch/expired/missing-context paths refuse launch');

const collectedState = () => ({ ...stateFor(), stage: 'evidence', agent: { status: 'completed', runId: 'prior' },
  benchmark: { status: 'complete', experienceCollectionPending: false }, decisionReview: { status: 'resolved', recommendation: 'reference' },
  iterationStats: { experienceCollection: { status: 'recorded' } } });
const cpu = make({ assertTargetReady: async () => assert.fail('collected CPU round touched target admission') });
cpu.ports.roundExperience.preflightCollection = async () => assert.fail('CPU round repeated device-backed collection preflight');
cpu.ports.roundExperience.collect = async () => assert.fail('CPU round repeated old collection');
await cpu.service.startRound({ ...input(collectedState()), candidateGenerationOnly: true });
assert.deepEqual(cpu.calls, ['reset','experience','checkpoint','agent']);
assert.equal(cpu.captured().candidateGenerationOnly, undefined, 'scheduling flag never enters the model/runtime input');
for (const change of [s => { s.benchmark.experienceCollectionPending = true; }, s => { s.iterationStats.experienceCollection.status = 'failed'; }, s => { s.stage = 'validation'; }]) {
  const blocked = collectedState(); change(blocked);
  await assert.rejects(cpu.service.startRound({ ...input(blocked), candidateGenerationOnly: true }), { code: 'CANDIDATE_GENERATION_COLLECTION_REQUIRED' });
}
console.log('[agent-round-service] collected CPU generation retains new context/checkpoint/provider and cannot skip pending or failed collection');

const insufficient = make();
const shortState = {...stateFor(),missionBudgetMs:4602,missionBudgetStartedAt:new Date(1000).toISOString()};
const shortBefore = JSON.stringify(shortState);
await assert.rejects(insufficient.service.startRound(input(shortState)),error=>error.code==='GENERATION_START_BUDGET_INSUFFICIENT'
  && error.details.providerStarted===false && !('effectsStarted' in error.details));
assert.deepEqual(insufficient.calls,[]);assert.equal(JSON.stringify(shortState),shortBefore);
assert.equal(managed.captured().preparationStartedAt,new Date(1000).toISOString(),'final runtime receives this invocation host preparation start');
console.log('[agent-round-service] short managed budget creates no round, checkpoint, collection or provider effect');

const slowPreparation = make();
const slowState=stateFor();slowState.missionBudgetMs=700000;slowState.missionBudgetStartedAt=new Date(1000).toISOString();
slowPreparation.ports.roundExperience.preflightCollection=async()=>{slowPreparation.setClock(101000);};
await assert.rejects(slowPreparation.service.startRound(input(slowState)),error=>error.code==='GENERATION_START_BUDGET_INSUFFICIENT'
  && error.details.availableMs===600000 && error.details.preparationDeductionMs===0 && error.details.providerStarted===false);
assert.equal(slowPreparation.calls.includes('agent'),false);
assert.equal(slowState.iterationStats.roundBudget.startedAt,new Date(1000).toISOString());
console.log('[agent-round-service] asynchronous preparation cannot consume provider/test reservation despite positive original deadline');

{
  const { readFile } = await import('node:fs/promises');
  const { createRoundArtifactGuard } = await import('../client-runtime/application/round-artifact-guard.mjs');
  const f = JSON.parse(await readFile(new URL('./fixtures/initial-baseline-records.json', import.meta.url), 'utf8'))[0];
  let clock = Date.parse(f.observedAt), reset = 0, starts = 0, reads = 0;
  const m = f.state.missions[0];
  // Explicit CPU-derived current receipt; archived fixture bytes remain unchanged.
  // This keeps the existing second-read source-drift assertion on its intended branch.
  f.task.result.measurementBinding.benchmarkEntrypoints = { candidate: 'run', reference: 'run', sharedInputs: true };
  f.state.baseline.evidence = buildBaselineEvidence({ ...f.state, benchmark: { ...f.task.payload,
    status: 'complete', runId: f.task.payload.requestId, testTaskId: f.task.taskId,
    remoteTaskId: f.task.remoteTaskId, completedAt: f.task.completedAt,
    executionPackage: f.task.result.executionPackage }, currentBest: {}, appliedCandidateId: null, candidateEvaluations: [] }, f.task.result);
  const guard = createRoundArtifactGuard({ isStrictZeroSourceMission: () => false, nowMs: () => clock,
    readBaselineTask: async () => { reads++; return f.task; }, inspectPackageSource: async () => f.source,
    initialGenerationBinding: { environmentId: f.source.manifest.environment.id, target: f.source.manifest.target, adapter: f.source.manifest.adapter } });
  const forbidden = () => assert.fail('initial CPU generation called device/collection');
  const ports = { resetMissionRunState: () => { reset++; }, resetMissionWorkspace: forbidden,
    createWorkspaceCheckpoint: async () => ({ id: 'checkpoint' }), startAgentRun: forbidden, appendRuntimeEvent: () => {},
    isManagedWorkspaceRuntimeMode: () => true, nowMs: () => clock, assertTargetReady: forbidden,
    assertCpuGenerationReady: guard.assertCpuGenerationReady,
    agentRuntime: { startRun: async ({ state }) => { starts++; return { handled: true, state }; } },
    roundExperience: { collect: forbidden, preflightCollection: forbidden, prepare: async ({ state, roundId }) => {
      state.baseline.oracleRunPy += '\n#source drift during context read';
      return retrieveExperienceContext(emptyExperienceStore(), { projectId: m.projectId, missionId: m.id,
        roundId, scope: { operator: m.operator, hardware: m.hardware } }, { now: new Date(clock).toISOString() });
    } } };
  const service = createAgentRoundService(ports), oldClock = structuredClone(f.state.iterationStats.roundBudget);
  await assert.rejects(service.startRound({ state: f.state, mission: m, goal: m.goal, workspace: '/w', runtimeMode: 'managed',
    candidateGenerationOnly: true, agentBudgetMs: 300000 }), { code: 'INITIAL_GENERATION_BASELINE_MISMATCH' });
  assert.equal(reads, 2); assert.equal(reset, 0); assert.equal(starts, 0); assert.deepEqual(f.state.iterationStats.roundBudget, oldClock);
}
console.log('[agent-round-service] initial source is rechecked after experience read before reset/provider; original clock preserved');


{
  const { readFile } = await import('node:fs/promises');
  const { spawnSync } = await import('node:child_process');
  const { fileURLToPath } = await import('node:url');
  const { createRoundArtifactGuard } = await import('../client-runtime/application/round-artifact-guard.mjs');
  const originalBytes = await readFile(new URL('./fixtures/initial-baseline-records.json', import.meta.url));
  const f = JSON.parse(originalBytes)[0], m = f.state.missions[0];
  const oldClock = structuredClone(f.state.iterationStats), missionStartedAt = f.state.missionBudgetStartedAt;
  const originalTask = structuredClone(f.task), originalQueueOwner = f.task.taskId;
  const producer = spawnSync(process.env.OPERATOR_GPU_PYTHON || process.env.PYTHON || 'python', ['-I','-B','-c', `
import importlib.util,json,sys
spec=importlib.util.spec_from_file_location('null_round_cpu',sys.argv[1]);base=importlib.util.module_from_spec(spec);spec.loader.exec_module(base)
candidate=object();reference=object()
def sample(module,torch,inputs,warmup,repeats,**opts):
 value=109. if module is candidate else 100.
 stats={'p50Us':value,'p95Us':value,'minUs':value,'maxUs':value,'samples':repeats,'warmup':warmup}
 stats,settled,count=base._settle_measurements(lambda:stats,opts['settle_tolerance'],opts['max_settlements'])
 return {**stats,'settled':settled,'settlements':count}
base._benchmark_one=sample
print(json.dumps(base._benchmark_inputs(candidate,None,[{'name':name,'inputs':None} for name in ('primary','small','boundary')],50,200,reference,max_settlements=8)))
`, fileURLToPath(new URL('../tools/local-c500-runner.py', import.meta.url))], { encoding:'utf8', windowsHide:true, timeout:5000 });
  assert.equal(producer.status,0,producer.stderr || producer.error?.message);
  const rows = JSON.parse(producer.stdout), reading = structuredClone(f.task.result);
  reading.benchmark = rows.map((row,index) => ({ ...row, value:row.p50Us, environment:'C500', metric:'latency p50', unit:'us',
    correctness:structuredClone(f.task.result.benchmark[index].correctness) }));
  // Current CPU-derived metadata is separate from the immutable historical task.
  reading.measurementBinding.benchmarkEntrypoints = { candidate:'run', reference:'run', sharedInputs:true };
  f.state.benchmark = { ...f.task.payload, status:'running', matrix:f.task.payload.matrix,
    runId:f.task.payload.requestId, testTaskId:f.task.taskId, remoteTaskId:f.task.remoteTaskId,
    completedAt:f.task.completedAt, executionPackage:reading.executionPackage };
  f.state.baseline = { ...f.state.baseline, status:'missing', evidence:null };
  assert.equal(buildBaselineEvidence(f.state,reading).comparisonUsable,false);
  applyOperatorTestSnapshot(f.state,{ taskId:f.task.taskId, status:'completed', result:reading, completedAt:f.task.completedAt });
  assert.equal(f.state.baseline.status,'failed'); assert.equal(f.state.baseline.evidence,null);
  assert.equal(f.state.baseline.error.code,'BASELINE_COMPARISON_UNUSABLE');
  let resets=0, starts=0, queueReads=0;
  const forbidden = () => assert.fail('unavailable baseline touched provider/workspace/collection');
  const guard = createRoundArtifactGuard({ isStrictZeroSourceMission:()=>false, nowMs:()=>Date.parse(f.observedAt),
    readBaselineTask:async()=>{ queueReads++; return f.task; }, inspectPackageSource:async()=>f.source,
    initialGenerationBinding:{ environmentId:f.source.manifest.environment.id, target:f.source.manifest.target, adapter:f.source.manifest.adapter } });
  const service = createAgentRoundService({ nowMs:()=>Date.parse(f.observedAt), assertTargetReady:forbidden,
    assertCpuGenerationReady:guard.assertCpuGenerationReady, resetMissionRunState:()=>{ resets++; },
    resetMissionWorkspace:forbidden, createWorkspaceCheckpoint:forbidden, startAgentRun:forbidden,
    appendRuntimeEvent:()=>{}, isManagedWorkspaceRuntimeMode:()=>true,
    agentRuntime:{ startRun:async()=>{ starts++; return {handled:true}; } },
    roundExperience:{ collect:forbidden, preflightCollection:forbidden, prepare:forbidden } });
  await assert.rejects(service.startRound({ state:f.state, mission:m, goal:m.goal, workspace:'/w', runtimeMode:'managed',
    candidateGenerationOnly:true, agentBudgetMs:300000 }),{code:'INITIAL_GENERATION_BASELINE_MISMATCH'});
  assert.equal(resets,0);assert.equal(starts,0);assert.equal(queueReads,0);
  assert.equal(f.task.taskId,originalQueueOwner);assert.deepEqual(f.task,originalTask,'baseline projection/start refusal cannot mutate its persisted queue task');
  assert.deepEqual(f.state.iterationStats,oldClock);assert.equal(f.state.missionBudgetStartedAt,missionStartedAt);
  assert.deepEqual(await readFile(new URL('./fixtures/initial-baseline-records.json', import.meta.url)),originalBytes);
}
console.log('[agent-round-service] public null-baseline projection refuses real round admission before reset/provider/queue effects and preserves historical bytes and original clocks');
