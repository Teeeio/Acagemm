import assert from 'node:assert/strict';
import { createAgentCandidateTools, verifyAgentCandidateSubmission } from '../client-runtime/application/agent-candidate-tools.mjs';
import { canonicalJson, contentDigest } from '../client-runtime/execution-package-contract.mjs';
import { buildIterationPlanningContext } from '../client-runtime/candidate-generation/iteration-plan.mjs';
import { observeCandidateSource } from '../client-runtime/candidate-generation/index.mjs';
import { finalizeCandidateAdmission } from '../client-runtime/candidate-generation/admission.mjs';

const clone = value => structuredClone(value);
const sha = value => contentDigest(value);
const time = Date.parse('2026-10-14T12:00:00.000Z');
const deadlineAt = new Date(time + 60000).toISOString();
const mission = { id: 'mission-tool', projectId: 'project-tool', semanticSnapshot: { digest: sha('semantics') } };
const runId = 'generation-tool', roundId = `${mission.id}:round:1`;
const plan = () => ({ schemaVersion: 'operator-studio.iteration-plan/v1', hypothesis: 'Reduce repeated input loads.',
  changeScope: [{ file: 'kernel.py', symbol: 'kernel', change: 'Reuse loaded input.' }], evidenceRefs: [],
  expectedEffect: { metric: 'latency_p50', direction: 'decrease', reason: 'Repeated loads are an unmeasured cost hypothesis.' },
  falsification: 'Reject on correctness failure or no qualified speedup.', priorAttempts: [],
  assumptions: ['No measured bottleneck is available.'] });
const signContext = value => { const result = clone(value); delete result.contextDigest;
  return { ...result, contextDigest: sha(canonicalJson(result)) }; };
function context() {
  return signContext({ schemaVersion: 'operator-studio.agent-tools/v1', runId,
    missionId: mission.id, projectId: mission.projectId, roundId, semanticDigest: mission.semanticSnapshot.digest,
    deadlineAt, requiredFiles: ['run.py'],
    planningContext: buildIterationPlanningContext({ mission, runId, roundId, requireValidatedPlan: true }),
    sections: { task: { implementationFiles: ['kernel.py'], entryFile: 'run.py' }, evidence: { unavailable: true },
      experience: { records: [] }, method: { rounds: 5, candidatesPerRound: 1 } } });
}
const source = () => {
  const diff = 'diff --git a/kernel.py b/kernel.py\n--- a/kernel.py\n+++ b/kernel.py\n@@ -1 +1 @@\n-x = 1\n+x = 2\n';
  return { manifest: { digest: sha(diff), dirty: true, diff, changedFiles: ['kernel.py'] },
    sourceFiles: { 'kernel.py': 'BLOCK_M = 64\n\ndef kernel(x):\n    return x * 2\n',
      'run.py': 'from kernel import kernel\ndef run(inputs):\n    return kernel(inputs)\n' } };
};
function fixture(overrides = {}) {
  const store = { value: null, writes: 0, captures: 0, clock: time, source: source() };
  const frozen = overrides.context || context();
  const tools = createAgentCandidateTools({ context: frozen,
    captureSource: async () => { store.captures++; return clone(store.source); },
    readSubmission: async () => store.value === null ? null : clone(store.value),
    writeSubmission: async receipt => { assert.equal(store.value, null); store.writes++; store.value = clone(receipt); },
    now: () => store.clock, ...overrides });
  return { tools, store, frozen, expected: Object.fromEntries(['runId', 'missionId', 'projectId', 'roundId',
    'semanticDigest', 'contextDigest', 'deadlineAt'].map(key => [key, frozen[key]])) };
}
const rejects = (promise, code) => assert.rejects(promise, error => error.code === code);
let checks = 0;
async function test(label, action) { await action(); checks++; console.log(`PASS ${label}`); }

await test('frozen context section does not use or mutate global selection', async () => {
  const input = context(), f = fixture({ context: input });
  input.sections.task.entryFile = 'foreign.py';
  const result = await f.tools.call('read_context', { section: 'task' });
  assert.equal(result.value.entryFile, 'run.py'); assert.equal(result.binding.runId, runId);
  result.value.entryFile = 'changed.py';
  assert.equal((await f.tools.call('read_context', { section: 'task' })).value.entryFile, 'run.py');
  assert.equal(f.store.captures, 0); assert.equal(f.store.writes, 0);
  await rejects(f.tools.call('read_context', { section: 'task', missionId: 'foreign' }), 'AGENT_TOOLS_ARGUMENT_INVALID');
  await rejects(f.tools.call('read_context', { section: 'credentials' }), 'AGENT_TOOLS_ARGUMENT_INVALID');
  await rejects(f.tools.call('run_test', {}), 'AGENT_TOOLS_UNKNOWN_TOOL');
});
await test('context digest and planning identity reject host snapshot conflicts', async () => {
  const stale = context(); stale.sections.method.rounds = 999;
  assert.throws(() => fixture({ context: stale }), { code: 'AGENT_TOOLS_CONTEXT_INVALID' });
  const wrong = context(); wrong.planningContext.runId = 'foreign';
  wrong.planningContext.catalogDigest = sha(canonicalJson(Object.fromEntries(Object.entries(wrong.planningContext).filter(([k]) => k !== 'catalogDigest'))));
  assert.throws(() => fixture({ context: signContext(wrong) }), { code: 'AGENT_TOOLS_CONTEXT_INVALID' });
  assert.throws(() => fixture({ context: signContext({ ...context(), unexpected: true }) }), { code: 'AGENT_TOOLS_CONTEXT_INVALID' });
});
await test('generic null Project round and semantic bindings preserve existing planning contract', async () => {
  const genericMission = { id: mission.id, projectId: null, semanticSnapshot: null };
  const generic = signContext({ ...context(), projectId: null, roundId: null, semanticDigest: null,
    planningContext: buildIterationPlanningContext({ mission: genericMission, runId, requireValidatedPlan: true }) });
  assert.equal(generic.planningContext.roundId, undefined);
  const f = fixture({ context: generic });
  const result = await f.tools.call('submit_candidate', { iterationPlan: plan() });
  assert.equal(result.accepted, true);
  assert.equal(result.receipt.binding.projectId, null); assert.equal(result.receipt.binding.roundId, null);
  assert.equal(result.receipt.binding.semanticDigest, null);
  assert.equal(verifyAgentCandidateSubmission({ submission: result.receipt, expected: f.expected }), true);
  assert.equal(verifyAgentCandidateSubmission({ submission: result.receipt, expected: { ...f.expected, projectId: 'foreign' } }), false);
});
await test('tool discovery uses ordinary JSON Schema and returns independent data', async () => {
  const f = fixture(), list = f.tools.listTools();
  assert.deepEqual(list.map(t => t.name), ['read_context', 'check_candidate', 'submit_candidate']);
  assert.equal(list[1].inputSchema.additionalProperties, false);
  assert.ok(list[1].inputSchema.properties.iterationPlan.properties.evidenceRefs.items.properties.claimedValue.anyOf);
  assert.doesNotMatch(JSON.stringify(list), /"type":"fact-value"/);
  list[0].name = 'shell'; assert.equal(f.tools.listTools()[0].name, 'read_context');
});
await test('independent analysis is optional, strict, frozen-bound and never captures Workspace source', async () => {
  const calls = [], status = [];
  const f = fixture({ requestAnalysis: async input => { calls.push(input); return { taskId: 'analysis-one', status: 'queued' }; },
    statusAnalysis: async input => { status.push(input); return { taskId: input.taskId, status: 'complete' }; } });
  assert.deepEqual(f.tools.listTools().map(t => t.name), ['read_context', 'check_candidate', 'submit_candidate', 'request_analysis']);
  const schema = f.tools.listTools().at(-1).inputSchema;
  assert.equal(schema.additionalProperties, false); assert.equal(schema.oneOf.length, 2);
  const result = await f.tools.call('request_analysis', { sourceTaskId: 'queue-original', tools: ['profiler'],
    reason: ' inspect counters ', metrics: ['Total Cycles'] });
  assert.equal(result.taskId, 'analysis-one');
  assert.deepEqual(calls[0], { ...f.expected, sourceTaskId: 'queue-original', tools: ['profiler'],
    reason: 'inspect counters', metrics: ['Total Cycles'] });
  for (const args of [{ taskId: 'x', tools: ['tracer'] }, { taskId: '' },
    { sourceTaskId: 'x', tools: ['shell'], reason: 'inspect' },
    { sourceTaskId: 'x', tools: ['tracer'], reason: 'inspect', metrics: ['Total Cycles'] },
    { sourceTaskId: 'x', tools: ['tracer'], reason: 'inspect', runId: 'foreign' },
    { sourceTaskId: 'x', tools: ['tracer'], reason: 'inspect', binding: { missionId: 'foreign' } },
    { sourceTaskId: 'x', tools: ['tracer'], reason: 'inspect', endpoint: 'http://evil.invalid' },
    { sourceTaskId: 'x', tools: ['tracer'], reason: 'inspect', iterationPlan: plan() }])
    await rejects(f.tools.call('request_analysis', args), 'AGENT_TOOLS_ARGUMENT_INVALID');
  assert.equal(calls.length, 1);
  f.store.clock = Date.parse(deadlineAt);
  await rejects(f.tools.call('request_analysis', { sourceTaskId: 'queue-original', tools: ['tracer'], reason: 'inspect' }), 'AGENT_TOOLS_DEADLINE_EXPIRED');
  assert.equal((await f.tools.call('request_analysis', { taskId: 'analysis-one' })).status, 'complete');
  assert.deepEqual(status, [{ ...f.expected, taskId: 'analysis-one' }]);
  assert.equal(f.store.captures, 0); assert.equal(f.store.writes, 0); assert.equal(f.store.value, null);
  await rejects(fixture().tools.call('request_analysis', { taskId: 'analysis-one' }), 'AGENT_TOOLS_UNKNOWN_TOOL');
  assert.throws(() => fixture({ requestAnalysis: async () => ({}) }), { code: 'AGENT_TOOLS_PORT_INVALID' });
});
await test('check captures changed plus unchanged entry files without writes or verdicts', async () => {
  const f = fixture(), result = await f.tools.call('check_candidate', { iterationPlan: plan() });
  assert.equal(result.passed, true); assert.equal(f.store.writes, 0);
  assert.equal(result.planning.authority, 'structural_and_reference_validation_only');
  assert.equal(result.candidate.files, 'kernel.py');
  assert.deepEqual(result.sourceObservation.files.map(row => row.path), ['kernel.py', 'run.py']);
  assert.deepEqual(result.sourceObservation, observeCandidateSource({ mission,
    candidate: { files: 'kernel.py', patchDigest: f.store.source.manifest.digest, sourceRunId: runId },
    sourceFiles: f.store.source.sourceFiles, requiredFiles: ['kernel.py', 'run.py'] }));
  for (const key of ['id', 'status', 'acceptGate', 'decision', 'correctness']) assert.equal(result.candidate[key], undefined);
});
await test('check exposes bounded actual diff separately from plan claims and unobserved parent identity', async () => {
  const f = fixture(), proposed = plan();
  proposed.changeScope[0].change = 'Only a host wrapper changed.';
  const checked = await f.tools.call('check_candidate', { iterationPlan: proposed });
  assert.equal(checked.workspaceChange.basis, 'workspace_git_HEAD');
  assert.equal(checked.workspaceChange.patchDigest, f.store.source.manifest.digest);
  assert.equal(checked.workspaceChange.diffExcerpt, f.store.source.manifest.diff);
  assert.equal(checked.workspaceChange.truncated, false);
  assert.equal(checked.workspaceChange.parentIdentity, 'not_observed');
  assert.equal(checked.workspaceChange.authority, 'text_diff_only_not_semantic_change_verdict');
  checked.workspaceChange.changedFiles.push('foreign');
  assert.deepEqual(f.store.source.manifest.changedFiles, ['kernel.py']);
  const submitted = await f.tools.call('submit_candidate', { iterationPlan: proposed });
  assert.equal(Object.hasOwn(submitted.receipt, 'workspaceChange'), false, 'receipt contract stays unchanged');
  const large = fixture();
  large.store.source.manifest.diff += '+x = 3\n'.repeat(2000);
  large.store.source.manifest.digest = sha(large.store.source.manifest.diff);
  const bounded = await large.tools.call('check_candidate', { iterationPlan: plan() });
  assert.equal(bounded.workspaceChange.diffExcerpt.length, 6000);
  assert.equal(bounded.workspaceChange.truncated, true);
  assert.equal(bounded.workspaceChange.totalChars, large.store.source.manifest.diff.length);
});
await test('check compares frozen starting patch without upgrading it to parent-source proof', async () => {
  const initial = context();
  initial.sections.evidence.workspaceStart = { status: 'checkpoint_patch_verified', patchDigest: source().manifest.digest,
    parentBestIdentity: 'unknown' };
  const f = fixture({ context: signContext(initial) });
  const unchanged = await f.tools.call('check_candidate', { iterationPlan: plan() });
  assert.equal(unchanged.workspaceChange.startingPatch.relation, 'same_patch_digest');
  f.store.source.manifest.diff += '+another = 1\n';
  f.store.source.manifest.digest = sha(f.store.source.manifest.diff);
  const changed = await f.tools.call('check_candidate', { iterationPlan: plan() });
  assert.equal(changed.workspaceChange.startingPatch.relation, 'different_patch_digest');
  assert.equal(changed.workspaceChange.parentIdentity, 'not_observed');
  assert.equal(changed.workspaceChange.startingPatch.patchDigest, initial.sections.evidence.workspaceStart.patchDigest);
});
await test('real failed R1/R2 plan shapes remain rejected and are not repaired', async () => {
  const f = fixture();
  for (const reference of ['fact:recorded', { id: 'fact:recorded', name: 'counter', claimedValue: 512, unit: 'unknown' }]) {
    const value = { ...plan(), evidenceRefs: [reference] };
    assert.equal((await f.tools.call('check_candidate', { iterationPlan: value })).code, 'CANDIDATE_ITERATION_PLAN_INVALID');
    await rejects(f.tools.call('submit_candidate', { iterationPlan: value }), 'CANDIDATE_ITERATION_PLAN_INVALID');
  }
  const bad = plan(); bad.expectedEffect.reasonUnmeasured = true;
  assert.equal((await f.tools.call('check_candidate', { iterationPlan: bad })).code, 'CANDIDATE_ITERATION_PLAN_INVALID');
  const scope = plan(); scope.changeScope[0].file = 'run.py';
  assert.equal((await f.tools.call('check_candidate', { iterationPlan: scope })).code, 'CANDIDATE_ITERATION_PLAN_SCOPE_MISMATCH');
  assert.equal(f.store.writes, 0);
});
await test('exact catalog values and source-bound prior identities stay authoritative', async () => {
  const ctx = context();
  ctx.planningContext.facts = [{ id: 'fact:known', value: 512, kind: 'trace_observation' }];
  ctx.planningContext.priorAttempts = [{ sourceRunId: 'prior-run', candidateDigest: sha('prior') }];
  ctx.planningContext.catalogDigest = sha(canonicalJson(Object.fromEntries(Object.entries(ctx.planningContext).filter(([k]) => k !== 'catalogDigest'))));
  const f = fixture({ context: signContext(ctx) });
  const value = plan(); value.evidenceRefs = [{ factId: 'fact:known', claimedValue: 512 }];
  value.priorAttempts = [{ sourceRunId: 'prior-run', candidateDigest: sha('prior'), difference: 'Change only reuse.' }];
  assert.equal((await f.tools.call('check_candidate', { iterationPlan: value })).passed, true);
  value.evidenceRefs[0].claimedValue = 256;
  assert.equal((await f.tools.call('check_candidate', { iterationPlan: value })).code, 'CANDIDATE_ITERATION_PLAN_FACT_CONFLICT');
  value.evidenceRefs[0] = { factId: 'fact:foreign', claimedValue: 512 };
  assert.equal((await f.tools.call('check_candidate', { iterationPlan: value })).code, 'CANDIDATE_ITERATION_PLAN_EVIDENCE_UNKNOWN');
  value.evidenceRefs = []; value.priorAttempts = [];
  assert.equal((await f.tools.call('check_candidate', { iterationPlan: value })).code, 'CANDIDATE_ITERATION_PLAN_HISTORY_REQUIRED');
});
await test('unknown management fields and arbitrary diagnostic commands are rejected', async () => {
  const f = fixture();
  for (const extra of [{ files: 'foreign.py' }, { id: 'approved' }, { status: 'accepted' }, { title: 'fake' }, { command: 'run' }])
    await rejects(f.tools.call('check_candidate', { iterationPlan: plan(), ...extra }), 'AGENT_TOOLS_ARGUMENT_INVALID');
  for (const request of [{ tools: ['shell'], reason: 'run' }, { tools: ['profiler'], reason: 'inspect', command: 'sh' },
    { tools: ['tracer'], reason: 'inspect', metrics: ['Total Cycles'] }, { tools: ['profiler'], reason: 'inspect', metrics: ['invented'] }])
    await rejects(f.tools.call('submit_candidate', { iterationPlan: plan(), analysisRequest: request }), 'AGENT_TOOLS_ARGUMENT_INVALID');
  const request = { tools: ['profiler'], reason: ' inspect counters ', metrics: ['Total Cycles'] };
  const result = await f.tools.call('submit_candidate', { iterationPlan: plan(), analysisRequest: request });
  assert.equal(result.receipt.candidate.analysisRequest.reason, 'inspect counters');
});
await test('unsafe or incomplete source set cannot become a submission', async () => {
  for (const mutate of [
    s => { s.manifest.digest = sha('unrelated'); }, s => { s.manifest.dirty = false; },
    s => { s.manifest.changedFiles = ['kernel.py', 'kernel.py']; },
    s => { delete s.sourceFiles['run.py']; }, s => { s.sourceFiles['outside.py'] = 'x'; },
    s => { s.sourceFiles['kernel.py'] = null; },
    ...['../outside.py', '/absolute.py', '.git/config', 'sub/.git/x', 'a,b.py', 'AUX.py', 'a\\b.py'].map(path => s => {
      s.manifest.changedFiles = [path]; delete s.sourceFiles['kernel.py']; s.sourceFiles[path] = 'x'; }),
    s => { s.sourceFiles['kernel.py'] = '中'.repeat(Math.ceil(1024 * 1024 / 3)); },
    s => { s.manifest.changedFiles = Array.from({ length: 33 }, (_, i) => `f${i}.py`);
      s.sourceFiles = Object.fromEntries([...s.manifest.changedFiles, 'run.py'].map(path => [path, 'x'])); },
  ]) {
    const f = fixture(); mutate(f.store.source);
    await rejects(f.tools.call('submit_candidate', { iterationPlan: plan() }), 'AGENT_CANDIDATE_SOURCE_INVALID');
    assert.equal(f.store.writes, 0);
  }
});
await test('one effective submission is readback-confirmed and idempotent', async () => {
  const f = fixture(), args = { iterationPlan: plan() };
  const first = await f.tools.call('submit_candidate', args);
  assert.equal(first.accepted, true); assert.equal(first.idempotent, false); assert.equal(f.store.writes, 1);
  assert.equal(verifyAgentCandidateSubmission({ submission: first.receipt, expected: f.expected }), true);
  const second = await f.tools.call('submit_candidate', args);
  assert.equal(second.idempotent, true); assert.deepEqual(second.receipt, first.receipt); assert.equal(f.store.writes, 1);
  first.receipt.candidate.hypothesis = 'outside mutation';
  assert.notEqual(f.store.value.candidate.hypothesis, first.receipt.candidate.hypothesis);
});
await test('changed source plan or diagnostics cannot replace the original receipt', async () => {
  for (const kind of ['plan', 'source', 'diagnostics']) {
    const f = fixture(), args = { iterationPlan: plan() };
    await f.tools.call('submit_candidate', args);
    const original = clone(f.store.value);
    if (kind === 'plan') args.iterationPlan.hypothesis = 'Different mechanism.';
    if (kind === 'source') f.store.source.sourceFiles['kernel.py'] += '\n# comment after submission\n';
    if (kind === 'diagnostics') args.analysisRequest = { tools: ['tracer'], reason: 'inspect' };
    await rejects(f.tools.call('submit_candidate', args), 'AGENT_CANDIDATE_SUBMISSION_CONFLICT');
    assert.deepEqual(f.store.value, original); assert.equal(f.store.writes, 1);
  }
});
await test('corrupt stored receipt is preserved and never overwritten', async () => {
  const f = fixture(); f.store.value = { schemaVersion: 'fake' };
  await rejects(f.tools.call('submit_candidate', { iterationPlan: plan() }), 'AGENT_CANDIDATE_SUBMISSION_INVALID');
  assert.deepEqual(f.store.value, { schemaVersion: 'fake' }); assert.equal(f.store.writes, 0);
});
await test('concurrent same and competing submissions use one effective write', async () => {
  const f = fixture(), args = { iterationPlan: plan() };
  const results = await Promise.all([f.tools.call('submit_candidate', args), f.tools.call('submit_candidate', args)]);
  assert.deepEqual(results.map(r => r.idempotent), [false, true]); assert.equal(f.store.writes, 1);
  const other = plan(); other.hypothesis = 'Competing candidate';
  const g = fixture(), settled = await Promise.allSettled([g.tools.call('submit_candidate', args), g.tools.call('submit_candidate', { iterationPlan: other })]);
  assert.equal(settled[0].status, 'fulfilled'); assert.equal(settled[1].reason.code, 'AGENT_CANDIDATE_SUBMISSION_CONFLICT');
  assert.equal(g.store.writes, 1);
});
await test('expired calls and expiry during read or immediately before write have no effect', async () => {
  const f = fixture(); f.store.clock = Date.parse(deadlineAt);
  for (const [name, args] of [['read_context', { section: 'task' }], ['check_candidate', { iterationPlan: plan() }], ['submit_candidate', { iterationPlan: plan() }]])
    await rejects(f.tools.call(name, args), 'AGENT_TOOLS_DEADLINE_EXPIRED');
  assert.equal(f.store.writes, 0); assert.equal(f.store.captures, 0);
  let current = time, writes = 0;
  const g = fixture({ now: () => current, readSubmission: async () => { current = Date.parse(deadlineAt); return null; },
    writeSubmission: async () => { writes++; } });
  await rejects(g.tools.call('submit_candidate', { iterationPlan: plan() }), 'AGENT_TOOLS_DEADLINE_EXPIRED');
  assert.equal(writes, 0);
  let calls = 0;
  const h = fixture({ now: () => ++calls >= 5 ? Date.parse(deadlineAt) : time,
    writeSubmission: async () => { writes++; } });
  await rejects(h.tools.call('submit_candidate', { iterationPlan: plan() }), 'AGENT_TOOLS_DEADLINE_EXPIRED');
  assert.equal(calls, 5); assert.equal(writes, 0);
});
await test('successful port return cannot substitute for a stored receipt', async () => {
  const f = fixture({ writeSubmission: async () => {} });
  await rejects(f.tools.call('submit_candidate', { iterationPlan: plan() }), 'AGENT_CANDIDATE_SUBMISSION_NOT_CONFIRMED');
});
await test('pure verifier rejects rehashed internal tampering and cross-run receipts', async () => {
  const f = fixture(), { receipt } = await f.tools.call('submit_candidate', { iterationPlan: plan() });
  assert.equal(verifyAgentCandidateSubmission({ submission: receipt, expected: f.expected }), true);
  for (const mutate of [
    r => { r.binding.runId = 'other'; }, r => { r.binding.missionId = 'other'; },
    r => { r.binding.projectId = 'other'; }, r => { r.binding.roundId = 'other'; },
    r => { r.binding.semanticDigest = sha('other'); }, r => { r.binding.contextDigest = sha('other'); },
    r => { r.submittedAt = new Date(Date.parse(deadlineAt) + 1).toISOString(); },
    r => { r.candidate.files = 'run.py'; }, r => { r.candidate.iterationPlan.expectedEffect.reasonUnmeasured = true; },
    r => { r.candidate.hypothesis = 'Unbound metadata'; }, r => { r.candidate.status = 'accepted'; },
    r => { r.sourceObservation.binding.candidateDigest = sha('other'); },
    r => { r.sourceObservation.files[0].sourceDigest = sha('other'); },
    r => { r.sourceObservation.files[0].bytes = 1024 * 1024 + 1; },
    r => { r.sourceObservation.files[0].featureMethod = 'exact_utf8_bytes';
      r.sourceObservation.files[0].featureDigest = sha('different exact bytes');
      r.sourceObservation.implementationFeatureDigest = sha(canonicalJson(r.sourceObservation.files.map(({ path, featureMethod, featureDigest }) => ({ path, featureMethod, featureDigest })))); },
    r => { r.sourceObservation.files[0].configurationEvidence.authority = 'verified'; },
    r => { r.extra = true; },
  ]) {
    const changed = clone(receipt); mutate(changed); delete changed.receiptDigest;
    changed.receiptDigest = sha(canonicalJson(changed));
    assert.equal(verifyAgentCandidateSubmission({ submission: changed, expected: f.expected }), false);
  }
  const corrupted = clone(receipt); corrupted.receiptDigest = sha('bad');
  assert.equal(verifyAgentCandidateSubmission({ submission: corrupted, expected: f.expected }), false);
  assert.equal(verifyAgentCandidateSubmission({ submission: receipt, expected: { ...f.expected, runId: 'other' } }), false);
  assert.equal(verifyAgentCandidateSubmission({ submission: receipt, expected: { ...f.expected, deadlineAt: null } }), false);
});

// Exercise the real tools with host-captured parent controls, not plan claims.
function controlledToolsFixture() {
  const parent = source();
  parent.sourceFiles['kernel.py'] = 'BLOCK_M = 64\nNUM_WARPS = 4\n\ndef kernel(x):\n    return launch(x, num_warps=NUM_WARPS)\n';
  const parentDigest = sha('controlled tools captured parent patch');
  const parentObservation = observeCandidateSource({ mission,
    candidate: { files: 'kernel.py', patchDigest: parentDigest, sourceRunId: 'parent-generation' },
    sourceFiles: parent.sourceFiles, requiredFiles: ['kernel.py', 'run.py'] });
  const input = context();
  input.planningContext = buildIterationPlanningContext({ mission, runId, roundId, requireValidatedPlan: true,
    experimentStart: { mode: 'controlled', patchDigest: parentDigest, sourceObservation: parentObservation } });
  const f = fixture({ context: signContext(input) });
  const updateSource = (files, changedFiles = ['kernel.py']) => {
    const diff = changedFiles.map(file => 'diff --git a/' + file + ' b/' + file
      + '\n--- a/' + file + '\n+++ b/' + file + '\n@@ -1 +1 @@\n-'
      + parent.sourceFiles[file].split('\n').join('\n-') + '\n+'
      + files[file].split('\n').join('\n+') + '\n').join('');
    f.store.source = { manifest: { digest: sha(diff), dirty: true, diff, changedFiles },
      sourceFiles: clone(files) };
  };
  const files = clone(parent.sourceFiles);
  files['kernel.py'] = files['kernel.py'].replace('BLOCK_M = 64', 'BLOCK_M = 32');
  updateSource(files);
  const proposed = plan();
  proposed.changeScope = [{ file: 'kernel.py', symbol: 'BLOCK_M', change: 'Decrease only the row tile.' }];
  proposed.experiment = { parentPatchDigest: parentDigest, factor: 'kernel.py:L1:BLOCK_M',
    edit: { file: 'kernel.py', before: 'BLOCK_M = 64', after: 'BLOCK_M = 32' } };
  return { ...f, proposed, updateSource, parentDigest, parentObservation };
}
function optimizationToolsFixture() {
  const old = controlledToolsFixture(), input = clone(old.frozen);
  const parentFiles = source().sourceFiles;
  parentFiles['kernel.py'] = 'BLOCK_M = 64\nNUM_WARPS = 4\n\ndef kernel(x):\n    return launch(x, num_warps=NUM_WARPS)\n';
  const observed = observeCandidateSource({ mission, candidate: { patchDigest: old.parentDigest, sourceRunId: runId }, sourceFiles: parentFiles, requiredFiles: Object.keys(parentFiles) });
  const { catalogDigest, ...body } = input.planningContext;
  body.experimentStart = { mode: 'optimization', patchDigest: old.parentDigest, sourceObservation: observed,
    parent: { status: 'measured', kind: 'accepted_best', sourceSetDigest: observed.sourceSetDigest,
      binding: { missionId: mission.id, projectId: mission.projectId, candidateId: 'parent-candidate', candidateDigest: old.parentDigest,
        sourceRunId: 'parent-generation', runId: 'parent-measurement', taskId: 'parent-backend', queueTaskId: 'parent-queue', manifestDigest: sha('parent manifest'), semanticDigest: mission.semanticSnapshot.digest } } };
  input.planningContext = { ...body, catalogDigest: sha(canonicalJson(body)) };
  const f = fixture({ context: signContext(input) });
  f.store.source = clone(old.store.source);
  const proposed = clone(old.proposed); delete proposed.experiment;
  const updateSource = files => {
    const lines = text => text.endsWith('\n') ? text.slice(0, -1).split('\n') : text.split('\n');
    const changedFiles = Object.keys(files).filter(file => files[file] !== parentFiles[file]).sort();
    const diff = changedFiles.map(file => {
      const before = lines(parentFiles[file]), after = lines(files[file]);
      return `diff --git a/${file} b/${file}\n--- a/${file}\n+++ b/${file}\n@@ -1,${before.length} +1,${after.length} @@\n`
        + before.map(line => '-' + line + '\n').join('') + after.map(line => '+' + line + '\n').join('');
    }).join('');
    f.store.source = { manifest: { digest: sha(diff), dirty: Boolean(diff), diff, changedFiles }, sourceFiles: clone(files) };
  };
  updateSource(f.store.source.sourceFiles);
  return { ...f, proposed, parentFiles, updateSource };
}
await test('general optimization check, submit and final admission share exact parent and changed-source proof', async () => {
  const f = optimizationToolsFixture();
  f.updateSource({ ...f.store.source.sourceFiles, 'kernel.py': 'def kernel(x):\n    value = x\n    return launch(value, num_warps=4)\n' });
  const checked = await f.tools.call('check_candidate', { iterationPlan: f.proposed });
  assert.equal(checked.passed, true); assert.equal(checked.planning.sourceChange.authority, 'captured_source_change_only');
  assert.equal(checked.planning.controlledExperiment, undefined);
  const submitted = await f.tools.call('submit_candidate', { iterationPlan: f.proposed });
  assert.equal(submitted.accepted, true); assert.equal(f.store.captures, 2);
  const candidate = { ...submitted.receipt.candidate, patchDigest: submitted.receipt.patchDigest, sourceRunId: runId };
  const finalized = finalizeCandidateAdmission({ admission: { candidateValidation: { passed: true }, verifiedCandidates: [candidate] },
    mission, provider: { slug: 'test', name: 'Test' }, planningContext: f.frozen.planningContext,
    workspaceFiles: Object.keys(f.store.source.sourceFiles), entryContent: f.store.source.sourceFiles['run.py'], sourceFiles: f.store.source.sourceFiles });
  assert.equal(finalized.candidateValidation.passed, true);
  assert.deepEqual(finalized.verifiedCandidates[0].iterationPlanning.sourceChange, checked.planning.sourceChange);
  assert.equal(finalized.verifiedCandidates[0].iterationPlanning.controlledExperiment, undefined);
});
await test('general optimization rechecks source scope at submit and final admission without cached-check authority', async () => {
  const f = optimizationToolsFixture();
  assert.equal((await f.tools.call('check_candidate', { iterationPlan: f.proposed })).passed, true);
  f.updateSource({ ...f.store.source.sourceFiles, 'run.py': f.store.source.sourceFiles['run.py'] + 'unexpected = True\n' });
  await rejects(f.tools.call('submit_candidate', { iterationPlan: f.proposed }), 'CANDIDATE_SOURCE_CHANGE_SCOPE_CONFLICT');
  assert.equal(f.store.writes, 0);
  const finalized = finalizeCandidateAdmission({ admission: { candidateValidation: { passed: true }, verifiedCandidates: [{ files: 'kernel.py, run.py',
    patchDigest: f.store.source.manifest.digest, sourceRunId: runId, iterationPlan: f.proposed }] }, mission, provider: { slug: 'test', name: 'Test' },
    planningContext: f.frozen.planningContext, workspaceFiles: Object.keys(f.store.source.sourceFiles),
    entryContent: f.store.source.sourceFiles['run.py'], sourceFiles: f.store.source.sourceFiles });
  assert.equal(finalized.candidateValidation.passed, false);
  assert.equal(finalized.candidateValidation.code, 'CANDIDATE_SOURCE_CHANGE_SCOPE_CONFLICT');
});
await test('a valid explicit numeric experiment in optimization retains the original controlled authority', async () => {
  const f = optimizationToolsFixture();
  f.proposed.experiment = { parentPatchDigest: f.frozen.planningContext.experimentStart.patchDigest, parentSourceRunId: 'parent-generation',
    factor: 'kernel.py:L1:BLOCK_M', edit: { file: 'kernel.py', before: 'BLOCK_M = 64', after: 'BLOCK_M = 32' } };
  const checked = await f.tools.call('check_candidate', { iterationPlan: f.proposed });
  assert.equal(checked.passed, true); assert.equal(checked.planning.controlledExperiment.authority, 'single_source_numeric_parameter');
  assert.equal(checked.planning.sourceChange, undefined);
  assert.equal((await f.tools.call('submit_candidate', { iterationPlan: f.proposed })).accepted, true);
});
await test('an explicit unsupported experiment in a new optimization catalog fails check and submit instead of downgrading', async () => {
  const f = optimizationToolsFixture();
  f.proposed.experiment = { parentPatchDigest: f.frozen.planningContext.experimentStart.patchDigest, parentSourceRunId: 'parent-generation',
    factor: 'kernel.py:L1:BLOCK_M', edit: { file: 'kernel.py', before: 'BLOCK_M = 64', after: 'BLOCK_M = 32' } };
  f.updateSource({ ...f.store.source.sourceFiles, 'kernel.py': f.store.source.sourceFiles['kernel.py'] + '# another byte change\n' });
  const checked = await f.tools.call('check_candidate', { iterationPlan: f.proposed });
  assert.equal(checked.passed, false); assert.equal(checked.code, 'CANDIDATE_EXPERIMENT_CONTROLS_CHANGED');
  await rejects(f.tools.call('submit_candidate', { iterationPlan: f.proposed }), checked.code);
  assert.equal(f.store.writes, 0);
});
await test('v1 and v2 tools keep exact frozen catalog and context hashes', async () => {
 for(const version of ['operator-studio.iteration-planning/v1','operator-studio.iteration-planning/v2']) {
  const f=controlledToolsFixture(), input=clone(f.frozen);
  const {catalogDigest,...body}=input.planningContext;body.contractVersion=version;
  input.planningContext={...body,catalogDigest:sha(canonicalJson(body))};
  const signed=signContext(input), proposed=clone(f.proposed);
  if(version.endsWith('/v1')) proposed.experiment.factor='old prose remains a v1 factor';
  const before=canonicalJson(signed), tools=fixture({context:signed,captureSource:async()=>clone(f.store.source)}).tools;
  const checked=await tools.call('check_candidate',{iterationPlan:proposed});
  assert.equal(checked.passed,true);assert.equal(checked.planning.contractVersion,version);
  assert.equal(canonicalJson(signed),before,'read/check must not upgrade frozen catalogs');
  const bad=clone(signed);bad.planningContext.contractVersion=version.endsWith('/v1')?'operator-studio.iteration-planning/v2':'operator-studio.iteration-planning/v1';
  assert.throws(()=>fixture({context:signContext(bad)}),e=>e.code==='AGENT_TOOLS_CONTEXT_INVALID','outer rehash cannot hide changed catalog identity');
  assert.throws(()=>fixture({context:bad}),e=>e.code==='AGENT_TOOLS_CONTEXT_INVALID','unchanged outer hash cannot hide changed version');
 }
});
await test('host captured controlled source reaches check and source-bound submit', async () => {
  const f = controlledToolsFixture();
  const checked = await f.tools.call('check_candidate', { iterationPlan: f.proposed });
  assert.equal(checked.passed, true); assert.equal(f.store.writes, 0);
  assert.equal(checked.planning.controlledExperiment.authority, 'single_source_numeric_parameter');
  assert.equal(checked.planning.controlledExperiment.parentPatchDigest, f.parentDigest);
  assert.equal(checked.planning.controlledExperiment.candidatePatchDigest, f.store.source.manifest.digest);
  assert.deepEqual(checked.planning.controlledExperiment.controls, [
    { file: 'kernel.py', sourceControl: 'exact_bytes' }, { file: 'run.py', sourceControl: 'exact_bytes' },
  ]);
  const submitted = await f.tools.call('submit_candidate', { iterationPlan: f.proposed });
  assert.equal(submitted.accepted, true);
  assert.equal(f.store.captures, 2, 'submit observes source again instead of trusting an earlier check');
  assert.equal(f.store.writes, 1);
  assert.deepEqual(submitted.receipt.candidate.iterationPlan.experiment, f.proposed.experiment);
  assert.equal(submitted.receipt.patchDigest, f.store.source.manifest.digest);
  assert.equal(verifyAgentCandidateSubmission({ submission: submitted.receipt, expected: f.expected }), true);
});
await test('undeclared launch configuration changes fail check and submit before any write', async () => {
  const f = controlledToolsFixture(), files = clone(f.store.source.sourceFiles);
  files['kernel.py'] = files['kernel.py'].replace('NUM_WARPS = 4', 'NUM_WARPS = 8');
  f.updateSource(files);
  const checked = await f.tools.call('check_candidate', { iterationPlan: f.proposed });
  assert.equal(checked.passed, false); assert.equal(checked.code, 'CANDIDATE_EXPERIMENT_CONTROLS_CHANGED');
  await rejects(f.tools.call('submit_candidate', { iterationPlan: f.proposed }), checked.code);
  assert.equal(f.store.writes, 0); assert.equal(f.store.value, null);
});
await test('second-file execution changes fail controlled tools despite a valid declared first edit', async () => {
  const f = controlledToolsFixture(), files = clone(f.store.source.sourceFiles);
  files['run.py'] = files['run.py'].replace('return kernel(inputs)', 'return kernel(inputs) + 1');
  f.updateSource(files, ['kernel.py', 'run.py']);
  const checked = await f.tools.call('check_candidate', { iterationPlan: f.proposed });
  assert.equal(checked.passed, false); assert.equal(checked.code, 'CANDIDATE_EXPERIMENT_CONTROLS_CHANGED');
  await rejects(f.tools.call('submit_candidate', { iterationPlan: f.proposed }), checked.code);
  assert.equal(f.store.writes, 0); assert.equal(f.store.value, null);
});
await test('a successful controlled check cannot authorize a later unplanned source mutation', async () => {
  const f = controlledToolsFixture();
  assert.equal((await f.tools.call('check_candidate', { iterationPlan: f.proposed })).passed, true);
  const files = clone(f.store.source.sourceFiles);
  files['kernel.py'] = files['kernel.py'].replace('NUM_WARPS = 4', 'NUM_WARPS = 8');
  f.updateSource(files);
  await rejects(f.tools.call('submit_candidate', { iterationPlan: f.proposed }), 'CANDIDATE_EXPERIMENT_CONTROLS_CHANGED');
  assert.equal(f.store.captures, 2); assert.equal(f.store.writes, 0); assert.equal(f.store.value, null);
});
await test('controlled tools require an experiment matching the host parent', async () => {
  for (const [mutate, code] of [
    [value => { delete value.experiment; }, 'CANDIDATE_EXPERIMENT_REQUIRED'],
    [value => { value.experiment.parentPatchDigest = sha('unobserved parent'); }, 'CANDIDATE_EXPERIMENT_PARENT_CONFLICT'],
  ]) {
    const f = controlledToolsFixture(); mutate(f.proposed);
    const checked = await f.tools.call('check_candidate', { iterationPlan: f.proposed });
    assert.equal(checked.passed, false); assert.equal(checked.code, code);
    await rejects(f.tools.call('submit_candidate', { iterationPlan: f.proposed }), code);
    assert.equal(f.store.writes, 0); assert.equal(f.store.value, null);
  }
});

console.log(`Agent candidate tools tests passed (${checks} contract checks).`);

await test('candidate-only profiler request survives tool discovery and check', async () => {
  const f = fixture(), analysisRequest = { tools:['profiler'],reason:'Test candidate counter',metrics:['Total Cycles'],role:'candidate' };
  const schema = f.tools.listTools().find(tool=>tool.name==='check_candidate').inputSchema;
  assert.deepEqual(schema.properties.analysisRequest.properties.role.enum,['candidate','paired']);
  const checked = await f.tools.call('check_candidate',{iterationPlan:plan(),analysisRequest});
  assert.equal(checked.passed,true); assert.deepEqual(checked.candidate.analysisRequest,analysisRequest);
  const result=await f.tools.call('submit_candidate',{iterationPlan:plan(),analysisRequest});
  assert.deepEqual(result.receipt.candidate.analysisRequest,analysisRequest);
  assert.equal(verifyAgentCandidateSubmission({submission:result.receipt,expected:f.expected}),true);
  const legacy=fixture(), old={tools:['profiler'],reason:'Existing paired question',metrics:['Total Cycles']};
  const oldResult=await legacy.tools.call('submit_candidate',{iterationPlan:plan(),analysisRequest:old});
  assert.deepEqual(oldResult.receipt.candidate.analysisRequest,old);
  assert.equal(verifyAgentCandidateSubmission({submission:oldResult.receipt,expected:legacy.expected}),true);
  const incomplete=fixture();
  assert.equal((await incomplete.tools.call('submit_candidate',{iterationPlan:plan(),analysisRequest:{tools:['profiler'],reason:'No metrics yet'}})).accepted,true);
  const independent=fixture({requestAnalysis:async()=>{throw Error('must not forward role')},statusAnalysis:async()=>({})});
  assert.equal(Object.hasOwn(independent.tools.listTools().find(t=>t.name==='request_analysis').inputSchema.properties,'role'),false);
  await rejects(independent.tools.call('request_analysis',{sourceTaskId:'q',tools:['profiler'],reason:'x',role:'candidate'}),'AGENT_TOOLS_ARGUMENT_INVALID');
  await rejects(independent.tools.call('request_analysis',{taskId:'q',role:'candidate'}),'AGENT_TOOLS_ARGUMENT_INVALID');
});
