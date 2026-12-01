import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { buildIterationPlanningContext } from '../client-runtime/candidate-generation/iteration-plan.mjs';
import { createAgentRuntime } from '../client-runtime/agent-runtime.mjs';
import { normalizeClaudeEvents } from '../client-runtime/claude-client.mjs';
import { advanceIteration } from '../client-runtime/iteration-loop.mjs';
import { ensureRoundBudgetStarted } from '../client-runtime/round-budget-contract.mjs';
import { projectTraceRecords } from '../client-runtime/iteration-trace.mjs';
import { buildIterationEvaluation } from '../client-runtime/iteration-evaluation.mjs';
import { workspaceManager } from '../client-runtime/workspace-manager.mjs';
import { prepareAgentCandidateMcp, readAgentCandidateSubmission } from '../client-runtime/agent-candidate-mcp.mjs';
import { canonicalJson, contentDigest } from '../client-runtime/execution-package-contract.mjs';
import { candidateWorkspaceRequirements, observeCandidateSource, selectReferenceCandidateStart } from '../client-runtime/candidate-generation/index.mjs';

import { benchmarkComparisonFor } from '../client-runtime/evidence-decision.mjs';
import { semanticTestSpecDigest } from '../client-runtime/semantic-snapshot.mjs';

// 本测试锁死的是「候选准入只有一条权威通道」：工作区 Git Diff。
// 注入缝与 tests/agent-runtime-timeout-recovery-test.mjs 相同：stub client + 真实
// mkdtemp Git 工作区。无 CLI、无网络、无硬件。
const execFileAsync = promisify(execFile);

const workspaces = [];
const createWorkspace = async () => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'agent-candidate-admission-'));
  workspaces.push(directory);
  await execFileAsync('git', ['init'], { cwd: directory });
  await execFileAsync('git', ['config', 'user.name', 'Candidate Admission Test'], { cwd: directory });
  await execFileAsync('git', ['config', 'user.email', 'admission@test.invalid'], { cwd: directory });
  await writeFile(path.join(directory, 'run.py'), 'def run(inputs):\n    return inputs\n');
  await execFileAsync('git', ['add', 'run.py'], { cwd: directory });
  await execFileAsync('git', ['commit', '-m', 'baseline'], { cwd: directory });
  return directory;
};

const RUN_ID = 'codex_admission_run';
// 合法的最小 unified diff：以已提交的 run.py 为基线。
const PATCH = [
  'diff --git a/run.py b/run.py',
  '--- a/run.py',
  '+++ b/run.py',
  '@@ -1,2 +1,3 @@',
  ' def run(inputs):',
  '+    # optimized candidate',
  '     return inputs',
  '',
].join('\n');

const message = (payload) => ({
  item: { type: 'agent_message', text: typeof payload === 'string' ? payload : JSON.stringify(payload) },
});
const iterationPlan = (files = 'run.py') => ({
  schemaVersion: 'operator-studio.iteration-plan/v1',
  hypothesis: 'Reuse loaded values to reduce redundant memory access.',
  changeScope: (Array.isArray(files) ? files : files.split(',')).map(file => ({ file: file.trim(), change: 'Reuse existing loaded values.' })),
  evidenceRefs: [], assumptions: ['Memory reuse is an unmeasured hypothesis.'],
  expectedEffect: { metric: 'latency_p50', direction: 'decrease', reason: 'Reduce repeated reads.' },
  falsification: 'Reject if the bound benchmark does not improve or correctness fails.', priorAttempts: [],
});
const candidatePlan = (overrides = {}) => ({
  summary: '优化 run.py 入口', recommendedCandidate: 'agent-candidate', ...overrides,
  candidates: (overrides.candidates || [{ id: 'agent-candidate', title: '融合入口', files: 'run.py', sourceReferences: [] }])
    .map(candidate => ({ iterationPlan: iterationPlan(candidate.files), ...candidate })),
});

const createRuntime = (workspace, run, events, { mode = 'codex-cli', cancel } = {}) => createAgentRuntime({
  mode,
  [mode === 'claude-code' ? 'claudeClient' : 'codexClient']: {
    describe: async () => ({ installed: true, loggedIn: true, version: 'test' }),
    readRun: async () => ({ runId: RUN_ID, threadId: 'thread-admission', workspace, ...run }),
    readEvents: async () => events,
    eventText: (event) => event?.text || event?.item?.text || '',
    ...(cancel && { cancel }),
  },
});

const baseState = () => ({
  activeMissionId: 'MIS_ADMISSION',
  missions: [{
    id: 'MIS_ADMISSION',
    title: '候选准入',
    goal: 'reduce latency',
    status: 'running',
    hardware: ['local-gpu'],
    metric: 'latency_p50',
    implementation: null,
    operatorProfile: null,
  }],
  stage: 'diagnosis',
  runtimeEvents: [],
  candidateEvaluations: [],
  runHistory: [],
  iterationStats: { round: 0, loopStatus: 'running' },
  tokenUsage: { runs: {} },
  patchApplied: false,
  agent: {
    status: 'running',
    phase: 'Codex 正在分析',
    runId: RUN_ID,
    runtimeKind: 'codex-cli',
    startedAt: new Date().toISOString(),
    eventCount: 0,
    lastEventAt: Date.now(),
    messages: [],
    artifacts: [],
  },
});

// Verify provider input against bytes observed before start, not against a later
// candidate or model-declared hashes. The context hash covers the source controls.
const assertStartingSource = ({ context, mission, runId, manifest, sourceFiles, mode }) => {
  const { catalogDigest, ...catalog } = context;
  assert.equal(catalogDigest, contentDigest(canonicalJson(catalog)));
  const start = context.experimentStart;
  assert.equal(start.mode, mode);
  assert.equal(start.patchDigest, manifest.digest);
  assert.equal(start.sourceObservation.status, 'observed');
  assert.deepEqual(start.sourceObservation.binding, { missionId: mission.id, projectId: mission.projectId || null,
    candidateDigest: manifest.digest, sourceRunId: runId });
  const expected = Object.entries(sourceFiles).sort(([a], [b]) => a.localeCompare(b))
    .map(([file, source]) => ({ path: file, sourceDigest: contentDigest(source) }));
  assert.deepEqual(start.sourceObservation.files.map(({ path, sourceDigest }) => ({ path, sourceDigest })), expected);
  assert.equal(start.sourceObservation.sourceSetDigest, contentDigest(canonicalJson(expected)));
  for (const file of start.sourceObservation.files) {
    assert.equal(file.bytes, Buffer.byteLength(sourceFiles[file.path]));
    assert.equal(Object.hasOwn(file, 'configurationEvidence'), false, 'Byte controls do not infer launch settings.');
  }
  const changedControl = structuredClone(catalog);
  changedControl.experimentStart.sourceObservation.files[0].sourceDigest = contentDigest('different source');
  assert.notEqual(catalogDigest, contentDigest(canonicalJson(changedControl)), 'Source controls are part of the catalog digest.');
};

const eventTypes = (state) => state.runtimeEvents.map((event) => event.type);
const findEvent = (state, type) => state.runtimeEvents.find((event) => event.type === type);

const permissionCode = 'CLAUDE_TOOL_PERMISSION_DENIED';
const claudeToolEvents = (reason, { resultId = 'edit-1', input = { file_path: 'run.py' }, isError = true } = {}) => normalizeClaudeEvents([
  { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'read-1', name: 'Read', input: { file_path: 'run.py' } }] } },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'read-1', is_error: false, content: 'def run(inputs): return inputs' }] } },
  { type: 'assistant', message: { content: [{ type: 'tool_use', id: 'edit-1', name: 'Edit', input }] } },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: resultId, is_error: isError, content: [{ type: 'text', text: reason }] }] } },
  { type: 'result', subtype: 'success', is_error: false, result: JSON.stringify(candidatePlan({ patch: PATCH })) },
]);

// The actual stdio adapter captures this Git Workspace and publishes the real
// source-bound sidecar. No Claude CLI, network, model or GPU is launched.
const submitToolContext = async ({ workspace, context, plan = iterationPlan() }) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'candidate-tool-admission-'));
  workspaces.push(directory);
  const prepared = await prepareAgentCandidateMcp({ directory, workspace, context });
  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'admission-test', version: '1' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'check_candidate', arguments: { iterationPlan: plan } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'submit_candidate', arguments: { iterationPlan: plan } } },
  ];
  const execution = execFileAsync(process.execPath,
    [fileURLToPath(new URL('../client-runtime/agent-candidate-mcp.mjs', import.meta.url)), '--stdio',
      prepared.audit.contextPath, prepared.audit.inputDigest], { cwd: workspace, timeout: 30000, maxBuffer: 256 * 1024 });
  execution.child.stdin.end(requests.map(request => JSON.stringify(request)).join('\n') + '\n');
  const { stdout, stderr } = await execution; assert.equal(stderr, '');
  const responses = stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(responses.map(response => response.id), [1, 2, 3]);
  for (const response of responses) assert.equal(response.error, undefined);
  assert.equal(responses[1].result.isError, undefined);
  assert.equal(JSON.parse(responses[1].result.content[0].text).passed, true);
  assert.equal(responses[2].result.isError, undefined);
  const submitted = JSON.parse(responses[2].result.content[0].text);
  assert.equal(submitted.accepted, true); assert.equal(submitted.idempotent, false);
  const returned = await readAgentCandidateSubmission(prepared.audit);
  assert.equal(returned.candidateSubmissionError, undefined);
  // MCP responses are compact acknowledgements. The protected sidecar is
  // the only complete receipt used by the host, never reconstructed from text.
  assert.deepEqual(submitted.receipt.binding, returned.candidateSubmission.binding);
  assert.equal(submitted.receipt.receiptDigest, returned.candidateSubmission.receiptDigest);
  assert.equal(submitted.receipt.patchDigest, returned.candidateSubmission.patchDigest);
  assert.equal(submitted.receipt.sourceSetDigest, returned.candidateSubmission.sourceObservation.sourceSetDigest);
  assert.equal(submitted.receipt.candidate, undefined);
  return { returned, receipt: returned.candidateSubmission, audit: prepared.audit };
};
const toolSubmittedState = async ({ submit = true, sourceChange = true } = {}) => {
  const workspace = await createWorkspace();
  const state = baseState(); state.agent.runtimeKind = 'claude-code'; state.agent.roundId = null;
  state.agent.planningContext = buildIterationPlanningContext({ mission: state.missions[0], runId: RUN_ID, requireValidatedPlan: true });
  if (sourceChange) await writeFile(path.join(workspace, 'run.py'), 'def run(inputs):\n    return inputs + 1\n');
  const context = { schemaVersion: 'operator-studio.agent-tools/v1', runId: RUN_ID, missionId: state.missions[0].id,
    projectId: null, roundId: null, semanticDigest: null, planningContext: state.agent.planningContext,
    requiredFiles: candidateWorkspaceRequirements(state.missions[0]).contentFiles,
    deadlineAt: new Date(Date.now() + 120000).toISOString(),
    sections: { task: { missionId: state.missions[0].id }, evidence: { planningContext: state.agent.planningContext },
      experience: { content: null }, method: { id: 'cpu-test', content: 'One candidate; existing queue only.' } } };
  context.contextDigest = contentDigest(canonicalJson(context));
  if (submit) {
    const captured = await submitToolContext({ workspace, context });
    state.agent.operatorTools = captured.audit;
    return { workspace, state, ...captured };
  }
  const directory = await mkdtemp(path.join(os.tmpdir(), 'candidate-tool-unsubmitted-'));
  workspaces.push(directory);
  const prepared = await prepareAgentCandidateMcp({ directory, workspace, context });
  state.agent.operatorTools = prepared.audit;
  return { workspace, state, audit: prepared.audit, returned: await readAgentCandidateSubmission(prepared.audit) };
};

try {
  // New tool-enabled runs cannot enter legacy final-result/Patch/observed-Diff
  // admission without a verified same-run handoff. Keep source and clocks intact.
  for (const scenario of ['final-json', 'final-patch', 'bare-workspace-diff']) {
    const fixture = await toolSubmittedState({ submit: false, sourceChange: scenario !== 'final-patch' });
    const before = await readFile(path.join(fixture.workspace, 'run.py'));
    const clock = { startedAt: fixture.state.agent.startedAt, deadlineAt: fixture.audit.deadlineAt,
      roundBudget: structuredClone(fixture.state.iterationStats.roundBudget ?? null) };
    const result = scenario === 'final-json' ? candidatePlan()
      : scenario === 'final-patch' ? candidatePlan({ patch: PATCH })
      : { summary: 'Workspace changed, but no candidate was submitted.', candidates: [] };
    const projected = (await createRuntime(fixture.workspace,
      { status: 'completed', resourceRelease: { confirmed: true } },
      [message(result), { type: 'turn.completed' }], { mode: 'claude-code' }).projectState(fixture.state)).state;
    assert.equal(projected.agent.candidateValidation.code, 'AGENT_TOOL_SUBMISSION_REQUIRED', scenario);
    assert.equal(projected.agent.candidateValidation.passed, false, scenario);
    assert.equal(projected.candidateEvaluations.length, 0, scenario);
    assert.equal(projected.patchApplied, false, scenario);
    assert.equal(projected.agent.candidateValidation.metadataRepair, undefined, 'No new repair path is fabricated.');
    assert.deepEqual(await readFile(path.join(fixture.workspace, 'run.py')), before, 'Final Patch must not be applied.');
    assert.ok(!eventTypes(projected).includes('candidate.patch_applied_from_result'));
    assert.deepEqual({ startedAt: projected.agent.startedAt, deadlineAt: projected.agent.operatorTools.deadlineAt,
      roundBudget: projected.iterationStats.roundBudget ?? null }, clock);
  }
  for (const inherited of [false, true]) {
    const fixture = await toolSubmittedState({ submit: false, sourceChange: inherited });
    if (inherited) {
      const stable = await workspaceManager.captureDiff(fixture.workspace);
      fixture.state.workflowRecovery = { checkpoints: [{ missionId: fixture.state.activeMissionId,
        stage: 'agent-run-baseline', stableDigest: stable.digest, stableChangedFiles: stable.changedFiles }] };
    }
    const before = await readFile(path.join(fixture.workspace, 'run.py'));
    const projected = (await createRuntime(fixture.workspace,
      { status: 'completed', resourceRelease: { confirmed: true } },
      [message({ summary: 'No distinct candidate remains.', candidates: [] }), { type: 'turn.completed' }],
      { mode: 'claude-code' }).projectState(fixture.state)).state;
    assert.equal(projected.candidateEvaluations.length, 0);
    assert.notEqual(projected.agent.candidateValidation?.code, 'AGENT_TOOL_SUBMISSION_REQUIRED');
    assert.equal(projected.agent.candidateValidation?.metadataRepair, undefined);
    assert.equal(projected.patchApplied, false);
    assert.deepEqual(await readFile(path.join(fixture.workspace, 'run.py')), before);
  }
  // Explicit persisted legacy Claude and ordinary Codex retain final-result admission.
  for (const mode of ['claude-code', 'codex-cli']) {
    const workspace = await createWorkspace(), state = baseState(); state.agent.runtimeKind = mode;
    await writeFile(path.join(workspace, 'run.py'), 'def run(inputs):\n    return inputs + 1\n');
    const projected = (await createRuntime(workspace,
      { status: 'completed', resourceRelease: { confirmed: true } },
      [message(candidatePlan()), { type: 'turn.completed' }], { mode }).projectState(state)).state;
    assert.equal(state.agent.operatorTools, undefined, 'Fixture represents an explicit legacy/other-provider run.');
    assert.equal(projected.candidateEvaluations.length, 1, mode);
    assert.equal(projected.agent.candidateValidation.passed, true, mode);
  }
  for (const failure of ['permission', 'provider']) {
    const fixture = await toolSubmittedState({ submit: false });
    const before = await readFile(path.join(fixture.workspace, 'run.py'));
    const events = failure === 'permission'
      ? claudeToolEvents('Error: File is in a directory that is denied by your permission settings.')
      : [message(candidatePlan({ patch: PATCH }))];
    const projected = (await createRuntime(fixture.workspace, { status: 'failed', resourceRelease: { confirmed: true },
      error: { code: failure === 'permission' ? permissionCode : 'CLAUDE_AUTH_REQUIRED',
        retryable: false, message: failure === 'permission' ? 'Permission denied.' : 'Authentication required.' } },
      events, { mode: 'claude-code' }).projectState(fixture.state)).state;
    assert.equal(projected.candidateEvaluations.length, 0);
    assert.equal(projected.agent.status, 'failed');
    assert.notEqual(projected.agent.candidateValidation?.code, 'AGENT_TOOL_SUBMISSION_REQUIRED');
    assert.equal(projected.agent.primaryFailure.code, failure === 'permission' ? permissionCode : 'CLAUDE_AUTH_FAILED');
    assert.deepEqual(await readFile(path.join(fixture.workspace, 'run.py')), before);
  }
  console.log('[candidate-tools-admission] required submission rejects final JSON/Patch/new Diff, preserves empty/stable/legacy and primary failure');
  // Real sidecar identity survives final prose/broken JSON; arbitrary tool text
  // remains outside the final-message parser and never becomes candidate metadata.
  for (const finalText of ['Candidate submitted; brief prose only.', '{"candidates": [invalid JSON']) {
    const fixture = await toolSubmittedState();
    const projected = (await createRuntime(fixture.workspace,
      { status: 'completed', resourceRelease: { confirmed: true, status: 'confirmed' }, ...fixture.returned },
      [message(finalText), { type: 'turn.completed' }], { mode: 'claude-code' }).projectState(fixture.state)).state;
    assert.equal(projected.agent.candidateValidation.passed, true);
    assert.equal(projected.agent.status, 'awaiting_action'); assert.equal(projected.stage, 'candidate');
    assert.equal(projected.candidateEvaluations.length, 1);
    const candidate = projected.candidateEvaluations[0];
    assert.equal(candidate.patchDigest, fixture.receipt.patchDigest);
    assert.equal(candidate.sourceObservation.sourceSetDigest, fixture.receipt.sourceObservation.sourceSetDigest);
    assert.equal(candidate.iterationPlanning.status, 'validated');
    assert.deepEqual(candidate.iterationPlan, fixture.receipt.candidate.iterationPlan);
    assert.equal(projected.agent.candidateSubmission.receiptDigest, fixture.receipt.receiptDigest);
    assert.equal(projected.patchApplied, false, 'Tool registration/admission cannot apply or test a candidate.');
  }
  {
    const fixture = await toolSubmittedState();
    await writeFile(path.join(fixture.workspace, 'run.py'), 'def run(inputs):\n    return inputs + 2\n');
    const projected = (await createRuntime(fixture.workspace,
      { status: 'completed', resourceRelease: { confirmed: true }, ...fixture.returned },
      [message(candidatePlan()), { type: 'turn.completed' }], { mode: 'claude-code' }).projectState(fixture.state)).state;
    assert.equal(projected.agent.candidateValidation.code, 'AGENT_TOOL_SOURCE_CHANGED');
    assert.equal(projected.candidateEvaluations.length, 0); assert.equal(projected.patchApplied, false);
  }
  for (const corruption of ['foreign-run', 'tampered']) {
    const fixture = await toolSubmittedState(), receipt = structuredClone(fixture.receipt);
    if (corruption === 'foreign-run') {
      receipt.binding.runId = 'foreign-run'; delete receipt.receiptDigest;
      receipt.receiptDigest = contentDigest(canonicalJson(receipt));
    } else receipt.candidate.hypothesis = 'Tampered after source-bound submission.';
    // Deliberately bypass adapter validation in the fixture readRun. The host
    // independently rejects even a record accompanied by a valid final plan.
    const projected = (await createRuntime(fixture.workspace,
      { status: 'completed', resourceRelease: { confirmed: true }, candidateSubmission: receipt },
      [message(candidatePlan()), { type: 'turn.completed' }], { mode: 'claude-code' }).projectState(fixture.state)).state;
    assert.equal(projected.agent.candidateValidation.code, 'AGENT_TOOL_SUBMISSION_INVALID', corruption);
    assert.equal(projected.candidateEvaluations.length, 0); assert.equal(projected.patchApplied, false);
    await writeFile(fixture.audit.submissionPath, JSON.stringify(receipt));
    const sidecar = await readAgentCandidateSubmission(fixture.audit);
    assert.equal(sidecar.candidateSubmission, undefined);
    assert.equal(sidecar.candidateSubmissionError.code, 'AGENT_TOOL_SUBMISSION_INVALID');
  }
  for (const blocked of ['unreleased', 'permission-denied']) {
    const fixture = await toolSubmittedState();
    const indexBefore = await readFile(path.join(fixture.workspace, '.git', 'index'));
    const fileBefore = await readFile(path.join(fixture.workspace, 'run.py'));
    const events = blocked === 'permission-denied'
      ? claudeToolEvents('Error: File is in a directory that is denied by your permission settings.')
      : [message(candidatePlan()), { type: 'turn.completed' }];
    const projected = (await createRuntime(fixture.workspace,
      { status: 'completed', resourceRelease: { confirmed: blocked === 'permission-denied', status: blocked === 'unreleased' ? 'active' : 'confirmed' }, ...fixture.returned },
      events, { mode: 'claude-code', cancel: async () => ({ status: 'cancel_requested', resourceRelease: { confirmed: false } }) })
      .projectState(fixture.state)).state;
    assert.equal(projected.candidateEvaluations.length, 0); assert.equal(projected.patchApplied, false);
    if (blocked === 'permission-denied') {
      assert.equal(projected.agent.status, 'failed'); assert.equal(projected.agent.primaryFailure.code, permissionCode);
    } else {
      assert.notEqual(projected.agent.status, 'awaiting_action'); assert.equal(projected.agent.resourceRelease.confirmed, false);
    }
    assert.deepEqual(await readFile(path.join(fixture.workspace, '.git', 'index')), indexBefore);
    assert.deepEqual(await readFile(path.join(fixture.workspace, 'run.py')), fileBefore);
  }
  console.log('[candidate-tools-admission] actual stdio/Git receipt, prose, source drift, tamper, release/permission passed');
  // A sidecar first becomes visible only after the owning process tree
  // releases during cancellation settlement in this same projection.
  for (const permissionFailure of [false, true]) {
    const fixture = await toolSubmittedState();
    fixture.state.agent.status = 'cancel_requested'; fixture.state.agent.timedOut = true;
    fixture.state.agent.budgetMs = 120000;
    const originalClock = { startedAt: fixture.state.agent.startedAt, budgetMs: fixture.state.agent.budgetMs,
      deadlineAt: fixture.state.agent.operatorTools.deadlineAt };
    let released = false, cancellations = 0; const reads = [];
    const events = permissionFailure
      ? claudeToolEvents('Error: File is in a directory that is denied by your permission settings.')
      : [message('The valid candidate was submitted before cancellation.')];
    const runtime = createAgentRuntime({ mode: 'claude-code', claudeClient: {
      describe: async () => ({ installed: true, loggedIn: true, version: 'cpu-test' }),
      readRun: async id => {
        assert.equal(id, RUN_ID); reads.push(released ? 'released-with-receipt' : 'active-no-receipt');
        return { runId: RUN_ID, workspace: fixture.workspace,
          status: released ? 'completed' : 'running', // Late read cannot overwrite cancellation outcome.
          resourceRelease: { confirmed: released, status: released ? 'confirmed' : 'active' },
          ...(released ? await readAgentCandidateSubmission(fixture.audit) : {}) };
      },
      readEvents: async () => events,
      eventText: event => event?.text || event?.item?.text || '',
      cancel: async () => { cancellations++; released = true;
        return { status: 'cancelled', completedAt: new Date().toISOString(), resourceRelease: { confirmed: true, status: 'confirmed' } }; },
    } });
    const projected = (await runtime.projectState(fixture.state)).state;
    assert.equal(cancellations, 1); assert.deepEqual(reads, ['active-no-receipt', 'released-with-receipt']);
    assert.equal(projected.agent.executionStatus, 'cancelled', 'Readback copies only handoff fields, not late provider status.');
    assert.equal(projected.agent.resourceRelease.confirmed, true);
    assert.equal(projected.agent.candidateSubmission.receiptDigest, fixture.receipt.receiptDigest);
    assert.equal(projected.candidateEvaluations.length, permissionFailure ? 0 : 1);
    if (permissionFailure) {
      assert.equal(projected.agent.status, 'failed'); assert.equal(projected.agent.primaryFailure.code, permissionCode);
    } else assert.equal(projected.agent.candidateValidation.passed, true);
    assert.equal(projected.patchApplied, false);
    assert.deepEqual({ startedAt: projected.agent.startedAt, budgetMs: projected.agent.budgetMs,
      deadlineAt: projected.agent.operatorTools.deadlineAt }, originalClock);
  }
  console.log('[candidate-tools-admission] post-cancellation released readback retains original clock, receipt and sticky permission failure');

  // New managed contract gates source admission through the real parser and Runtime.
  // Legacy in-flight runs have no context and retain their prior compatibility.
  for (const scenario of ['valid', 'missing', 'malformed', 'fact-id-string', 'catalog-row-reference', 'missing-claim', 'foreign-context', 'degraded']) {
    const workspace = await createWorkspace();
    const state = baseState();
    state.agent.planningContext = buildIterationPlanningContext({ mission: state.missions[0], roundFacts: null, runId: RUN_ID });
    if (scenario === 'foreign-context') state.agent.planningContext.runId = 'foreign-run';
    const payload = candidatePlan();
    if (scenario === 'missing') delete payload.candidates[0].iterationPlan;
    if (scenario === 'malformed') payload.candidates[0].iterationPlan = { schemaVersion: 'operator-studio.iteration-plan/v1' };
    if (scenario === 'fact-id-string') payload.candidates[0].iterationPlan.evidenceRefs = ['fact:observed-r2-id'];
    if (scenario === 'catalog-row-reference') payload.candidates[0].iterationPlan.evidenceRefs = [{ id: 'fact:observed-r2-id', name: 'benchmark.value', claimedValue: 52, unit: 'us' }];
    if (scenario === 'missing-claim') payload.candidates[0].iterationPlan.evidenceRefs = [{ factId: 'fact:observed-r2-id' }];
    await writeFile(path.join(workspace, 'run.py'), 'def run(inputs):\n    return inputs + 1\n');
    const events = [message(scenario === 'degraded' ? 'Workspace edited; structured output unavailable.' : payload), { type: 'turn.completed' }];
    const projected = (await createRuntime(workspace, { status: 'completed', resourceRelease: { confirmed: true } }, events).projectState(state)).state;
    assert.equal(projected.agent.candidateValidation.passed, ['valid', 'degraded'].includes(scenario), scenario);
    if (scenario === 'valid') {
      const candidate = JSON.parse(JSON.stringify(projected.candidateEvaluations[0]));
      assert.equal(candidate.iterationPlanning.status, 'validated');
      assert.equal(candidate.iterationPlan.hypothesis, payload.candidates[0].iterationPlan.hypothesis);
    } else if (scenario === 'degraded') {
      assert.equal(projected.candidateEvaluations[0].iterationPlanning.status, 'unavailable');
    } else {
      assert.equal(projected.candidateEvaluations.length, 0, `${scenario} must not reach testing`);
      assert.match(projected.agent.candidateValidation.code, /PLANNING|PLAN/);
    }
  }
  // Actual Workspace read + two independent runtime projections. A changed
  // explanation cannot consume a new measurement ordinal for the same source.
  {
    const workspace = await createWorkspace();
    const state = baseState();
    state.missions[0].projectId = 'PRJ_ADMISSION';
    await writeFile(path.join(workspace, 'run.py'), 'def run(inputs):\n    # first rationale\n    return inputs + 1\n');
    const events = [message(candidatePlan()), { type: 'turn.completed' }];
    const completed = { status: 'completed', completedAt: new Date().toISOString(), resourceRelease: { confirmed: true } };
    const projected = (await createRuntime(workspace, completed, events).projectState(state)).state;
    const first = projected.candidateEvaluations[0];
    assert.equal(first.sourceObservation.status, 'observed');
    assert.equal(first.sourceObservation.binding.sourceRunId, RUN_ID);
    state.runHistory = [{ runId: RUN_ID, candidateDigest: first.patchDigest, candidateSourceRunId: RUN_ID,
      candidateSummary: { sourceObservation: structuredClone(first.sourceObservation) }, benchmark: { status: 'complete' } }];
    state.agent = { ...baseState().agent, runId: 'second_run' };
    state.candidateEvaluations = [];
    await writeFile(path.join(workspace, 'run.py'), 'def run(inputs):\n    # entirely different rationale\n    # with extra lines\n    return inputs + 1\n');
    const next = (await createRuntime(workspace, { ...completed, runId: 'second_run' }, events).projectState(state)).state;
    assert.equal(next.agent.candidateValidation.passed, false);
    assert.equal(next.agent.candidateValidation.repeatEvidence, 'source_lexical_feature');
    assert.equal(next.candidateEvaluations.length, 0);
  }
  // Live OP01 regression: the current best already changed two files; the next
  // generation touches only the kernel. Start input and final admission must
  // describe the same cumulative Git Diff, including across a fresh runtime.
  for (const [mode, clientKey] of [['claude-code', 'claudeClient'], ['codex-cli', 'codexClient']]) {
    for (const scenario of ['incomplete', 'complete', 'restored']) {
      const workspace = await createWorkspace();
      const bridgeDir = await mkdtemp(path.join(os.tmpdir(), 'candidate-manifest-bridge-'));
      workspaces.push(bridgeDir);
      const original = await readFile(path.join(workspace, 'run.py'), 'utf8');
      await writeFile(path.join(workspace, 'operator.cu'), '// base kernel\n');
      await execFileAsync('git', ['add', 'operator.cu'], { cwd: workspace });
      await execFileAsync('git', ['commit', '-m', 'kernel baseline'], { cwd: workspace });
      await writeFile(path.join(workspace, 'run.py'), original + '# inherited bridge change\n');
      await writeFile(path.join(workspace, 'operator.cu'), '// first candidate\n');
      const inherited = await workspaceManager.captureDiff(workspace);
      const inheritedSources = { 'operator.cu': '// first candidate\n', 'run.py': original + '# inherited bridge change\n' };
      const state = baseState();
      state.agent = { status: 'idle' };
      state.workflowRecovery = { checkpoints: [{ missionId: state.activeMissionId,
        stage: 'agent-run-baseline', stableDigest: inherited.digest, stableChangedFiles: inherited.changedFiles }] };
      let activeRun;
      const files = scenario === 'complete' ? 'operator.cu, run.py' : 'operator.cu';
      const runtime = createAgentRuntime({ mode, bridgeDir, [clientKey]: {
        describe: async () => ({ installed: true, loggedIn: true }),
        start: async (input) => {
          assert.ok(input.goal.includes('Changed files inherited at generation start (JSON): ["operator.cu","run.py"]'));
          assert.match(input.goal, /complete final Workspace Diff relative to Git HEAD/);
          if (mode === 'claude-code') {
            const origin = input.candidateTools.sections.evidence.workspaceStart;
            assert.equal(origin.status, 'checkpoint_patch_verified');
            assert.equal(origin.patchDigest, inherited.digest);
            assert.deepEqual(origin.changedFiles, inherited.changedFiles);
            assert.equal(origin.parentBestIdentity, 'unknown');
            assertStartingSource({ context: input.candidateTools.planningContext, mission: state.missions[0],
              runId: input.runId, manifest: inherited, sourceFiles: inheritedSources, mode: 'initial' });
            assert.deepEqual(origin.experimentStart, input.candidateTools.planningContext.experimentStart);
            assert.equal(origin.experimentStart.reference, null);
          }
          assert.match(input.goal, /exactly two keys: factId and claimedValue/);
          assert.match(input.goal, /Copy factId from one frozen catalog facts\[\]\.id/);
          assert.match(input.goal, /The host will not fill or repair these fields/);
          assert.match(input.goal, /preserve evidenceRefs:\[\] and state explicit unmeasured assumptions/);
          const audit = JSON.parse(await readFile(path.join(bridgeDir, 'prompt-audits', `${input.runId}.json`), 'utf8'));
          assert.equal(audit.prompt, input.goal);
          activeRun = { runId: input.runId, missionId: input.missionId, workspace,
            status: 'completed', startedAt: new Date().toISOString(), completedAt: new Date().toISOString(),
            resourceRelease: { confirmed: true, status: 'confirmed' } };
          await writeFile(path.join(workspace, 'operator.cu'), '// second candidate\n');
          if (scenario === 'restored') await writeFile(path.join(workspace, 'run.py'), original);
          if (mode === 'claude-code') {
            const handoff = await submitToolContext({ workspace, context: input.candidateTools, plan: iterationPlan(files) });
            activeRun = { ...activeRun, ...handoff.returned };
          }
          return activeRun;
        },
        readRun: async () => activeRun,
        readEvents: async () => [message(candidatePlan({ candidates: [{ id: 'next', files }], recommendedCandidate: 'next' })), { type: 'turn.completed' }],
        eventText: (event) => event?.item?.text || '',
      } });
      await runtime.startRun({ state, mission: state.missions[0], goal: 'One kernel edit.', workspace });
      assert.equal(state.agent.planningContext.required, true);
      assert.equal(state.agent.planningContext.runId, activeRun.runId);
      assertStartingSource({ context: state.agent.planningContext, mission: state.missions[0], runId: activeRun.runId,
        manifest: inherited, sourceFiles: inheritedSources, mode: 'initial' });
      const frozenPlanning = JSON.parse(JSON.stringify(state.agent.planningContext));
      const projected = (await runtime.projectState(state)).state;
      assert.deepEqual(projected.agent.planningContext, frozenPlanning, 'projection must reuse the sent context');
      const incompleteLegacy = mode === 'codex-cli' && scenario === 'incomplete';
      assert.equal(projected.agent.candidateValidation.passed, !incompleteLegacy, `${mode}: ${scenario}`);
      if (incompleteLegacy) {
        assert.deepEqual(projected.agent.candidateValidation.undeclaredFiles, ['run.py']);
        assert.equal(projected.candidateEvaluations.length, 0);
      } else {
        assert.equal(projected.candidateEvaluations.length, 1);
        assert.equal(projected.candidateEvaluations[0].patchDigest, (await workspaceManager.captureDiff(workspace)).digest);
        if (mode === 'claude-code') {
          assert.equal(projected.candidateEvaluations[0].files, scenario === 'restored' ? 'operator.cu' : 'operator.cu, run.py',
            'Host captures the full inherited Diff, irrespective of final-message files.');
          assert.ok(projected.agent.candidateSubmission.receiptDigest);
        }
      }
    }
  }
  // Real pilot regression: only api_retry/503 events, followed by budget cancel.
  // Workflow may settle/salvage a Diff, but history must not call it successful.
  const retryEvents = normalizeClaudeEvents([
    { type: 'system', subtype: 'api_retry', attempt: 1, error_status: 503, error: 'not persisted body' },
    { type: 'system', subtype: 'api_retry', attempt: 2, error_status: 503 },
  ]);
  assert.equal(retryEvents[0].type, 'provider.retry');
  assert.ok(!JSON.stringify(retryEvents).includes('not persisted body'));
  for (const finalStatus of ['running', 'completed']) {
    const workspace = await createWorkspace();
    const state = baseState();
    Object.assign(state.agent, { runtimeKind: 'claude-code', goal: 'timeout trace fixture',
      budgetMs: 1, startedAt: new Date(Date.now() - 1000).toISOString() });
    const runtime = createRuntime(workspace, { status: finalStatus,
      ...(finalStatus === 'completed' ? { resourceRelease: { confirmed: true, status: 'confirmed' } } : {}) },
    [...retryEvents, ...(finalStatus === 'completed' ? [{ type: 'turn.completed' }] : [])], {
      mode: 'claude-code', cancel: async () => ({ status: 'cancelled', completedAt: '2026-10-04T12:00:00Z', resourceRelease: { confirmed: true, status: 'confirmed' } }),
    });
    const projected = (await runtime.projectState(state)).state;
    assert.equal(projected.agent.providerRetries.lastStatusCode, 503);
    const records = projectTraceRecords({ missions: [{ ...projected.missions[0], agent: projected.agent }] }).filter(record => record.kind === 'agent-run');
    const report = buildIterationEvaluation({ missionId: state.activeMissionId, records });
    assert.equal(report.reliability.generationFailures.length, finalStatus === 'running' ? 1 : 0,
      'Recovered retries are not terminal failures; budget cancellation is');
    if (finalStatus === 'running') {
      assert.equal(records[0].data.status, 'timed_out');
      assert.equal(records[0].data.completedAt, '2026-10-04T12:00:00Z');
      assert.equal(report.reliability.generationFailures[0].providerRetries.lastStatusCode, 503);
      assert.equal(projected.candidateEvaluations.length, 0);
    }
  }
  // 用例 1：Provider 不可恢复失败但结果里声明了候选 —— 曾经这里是 fail-open：
  // 候选绕过工作区 Diff 校验直接进候选池，candidateValidation 为 null。
  const failOpenWorkspace = await createWorkspace();
  const failOpen = await createRuntime(
    failOpenWorkspace,
    { status: 'failed', completedAt: '2026-10-04T12:00:00.000Z', resourceRelease: { confirmed: true, status: 'confirmed' }, error: { code: 'CODEX_EXEC_FAILED', message: 'invalid peer certificate: UnknownIssuer' } },
    [message(candidatePlan({ candidates: [{ id: 'cand-a', files: 'run.py' }, { id: 'cand-b', files: 'run.py' }] }))],
  ).projectState(baseState());
  assert.equal(failOpen.state.candidateEvaluations.length, 0, '声明的候选未经 Git Diff 校验，一个都不许进候选池');
  assert.equal(failOpen.state.agent.candidateValidation.passed, false);
  assert.equal(failOpen.state.agent.candidateValidation.code, 'CODEX_CANDIDATE_INSPECTION_SKIPPED');
  assert.equal(failOpen.state.agent.candidateValidation.classification, 'candidate_inspection_skipped');
  assert.equal(failOpen.state.agent.candidateValidation.declaredCandidateCount, 2);
  assert.equal(failOpen.state.agent.candidateValidation.workspaceAdmission, 'not_reached');
  assert.equal(failOpen.state.agent.status, 'failed');
  assert.equal(failOpen.state.agent.generationCompletedAt, '2026-10-04T12:00:00.000Z', 'released failure keeps the actual generation end time');
  assert.equal(failOpen.state.stage, 'diagnosis', '未正常终结的运行不得推进到候选阶段');
  assert.ok(eventTypes(failOpen.state).includes('candidate.diff_rejected'));
  assert.ok(eventTypes(failOpen.state).includes('codex.run_failed'));
  assert.ok(!eventTypes(failOpen.state).includes('candidate.not_proposed'), '上游失败不是「生成了一轮但没产出」');
  assert.equal(failOpen.state.agent.primaryFailure.code, 'CODEX_TLS_TRUST_FAILED');

  // 用例 2：真·空数组 —— 唯一根因是「模型没有提出候选」。
  const emptyWorkspace = await createWorkspace();
  const empty = await createRuntime(
    emptyWorkspace,
    { status: 'completed', resourceRelease: { confirmed: true, status: 'confirmed' } },
    [message({ summary: '分析完成，暂无可行方向', candidates: [] })],
  ).projectState(baseState());
  const emptyNotProposed = findEvent(empty.state, 'candidate.not_proposed');
  assert.equal(emptyNotProposed.payload.classification, 'no_candidate_generated');
  assert.equal(emptyNotProposed.payload.format, 'structured-json');
  assert.equal(emptyNotProposed.payload.declaredCandidateCount, 0);
  assert.equal(emptyNotProposed.payload.droppedCandidateCount, 0);
  assert.equal(emptyNotProposed.payload.patchProvided, false);
  assert.equal(empty.state.agent.candidateValidation.code, 'CODEX_CANDIDATE_NOT_PROPOSED');
  assert.equal(empty.state.agent.candidateValidation.passed, null);
  assert.equal(empty.state.stage, 'diagnosis');
  assert.equal(empty.state.candidateEvaluations.length, 0);

  // 用例 3：只有自然语言分析、没有候选也没有 patch —— 是任务契约未满足，不是解析问题。
  const textWorkspace = await createWorkspace();
  const textOnly = await createRuntime(
    textWorkspace,
    { status: 'completed', resourceRelease: { confirmed: true, status: 'confirmed' } },
    [message('我分析了 kernel 的访存模式，但没有给出任何可应用的改动。')],
  ).projectState(baseState());
  const textNotProposed = findEvent(textOnly.state, 'candidate.not_proposed');
  assert.equal(textNotProposed.payload.classification, 'task_contract_unmet');
  assert.equal(textNotProposed.payload.format, 'text-fallback');

  // 用例 4：结果内 patch 回退 + 结构化编辑工具失败 —— 降级的是生成路径，不是准入结果。
  const degradedWorkspace = await createWorkspace();
  const degraded = await createRuntime(
    degradedWorkspace,
    { status: 'completed', resourceRelease: { confirmed: true, status: 'confirmed' } },
    [message(candidatePlan({ patch: PATCH })), { item: { type: 'apply_patch', status: 'failed' } }],
  ).projectState(baseState());
  assert.equal(degraded.state.candidateEvaluations.length, 1);
  const degradedCandidate = degraded.state.candidateEvaluations[0];
  assert.equal(degradedCandidate.id, 'candidate-01');
  assert.equal(degradedCandidate.candidateGenerationPath, 'patch_fallback');
  assert.equal(degradedCandidate.degraded, true);
  assert.equal(degradedCandidate.degradationReason, 'structured_edit_failed');
  assert.equal(degradedCandidate.editToolStatus, 'failed');
  assert.equal(degradedCandidate.patchValidation, 'passed');
  assert.equal(degradedCandidate.workspaceAdmission, 'passed');
  const degradedEvent = findEvent(degraded.state, 'candidate.degraded_generation');
  assert.ok(degradedEvent, 'patch 回退不再静默成功');
  assert.equal(degradedEvent.payload.candidateGenerationPath, 'patch_fallback');
  assert.equal(degradedEvent.payload.degraded, true);
  assert.equal(degradedEvent.payload.patchValidation, 'passed');
  assert.equal(degradedEvent.payload.workspaceAdmission, 'passed');
  assert.ok(eventTypes(degraded.state).includes('candidate.patch_applied_from_result'));
  assert.equal(degraded.state.stage, 'candidate');
  assert.equal(degraded.state.agent.status, 'awaiting_action');

  // 用例 5：patch 回退但编辑工具从未出现（Agent 用普通 shell 写盘）—— 缺失不判降级。
  const shellWorkspace = await createWorkspace();
  const shellWrite = await createRuntime(
    shellWorkspace,
    { status: 'completed', resourceRelease: { confirmed: true, status: 'confirmed' } },
    [message(candidatePlan({ patch: PATCH })), { type: 'item.completed', item: { type: 'command_execution', status: 'completed', command: 'python - <<PY' } }],
  ).projectState(baseState());
  assert.equal(shellWrite.state.candidateEvaluations.length, 1);
  const shellCandidate = shellWrite.state.candidateEvaluations[0];
  assert.equal(shellCandidate.candidateGenerationPath, 'patch_fallback');
  assert.equal(shellCandidate.degraded, false);
  assert.equal(shellCandidate.degradationReason, null);
  assert.equal(shellCandidate.editToolStatus, 'absent');
  assert.equal(shellCandidate.patchValidation, 'passed');
  assert.ok(eventTypes(shellWrite.state).includes('candidate.patch_fallback_generation'));
  assert.ok(!eventTypes(shellWrite.state).includes('candidate.degraded_generation'), '未降级不得发降级事件');

  // 用例 6：patch 存在但不合法（连路径都解析不出）—— 准入失败，不是「没生成候选」。
  const rejectedWorkspace = await createWorkspace();
  const rejected = await createRuntime(
    rejectedWorkspace,
    { status: 'completed', resourceRelease: { confirmed: true, status: 'confirmed' } },
    [message({ summary: '给出一个无法应用的改动', candidates: [], patch: '这不是一个 unified diff\n' })],
  ).projectState(baseState());
  const rejectedNotProposed = findEvent(rejected.state, 'candidate.not_proposed');
  assert.equal(rejected.state.candidateEvaluations.length, 0);
  assert.equal(rejectedNotProposed.payload.classification, 'patch_admission_failed');
  assert.equal(rejectedNotProposed.payload.patchProvided, true);
  assert.equal(rejected.state.agent.candidateValidation.patchValidation, 'not_applicable');
  assert.equal(rejected.state.agent.candidateValidation.workspaceAdmission, 'not_reached');
  assert.ok(eventTypes(rejected.state).includes('candidate.patch_result_rejected'));

  // Permission denial is an upstream non-retryable failure, even when the model
  // returns a legal patch and the CLI exits successfully after a valid Read.
  for (const [index, reason] of [
    'Error: This path contains a suspicious Windows path pattern that requires manual approval.',
    'Error: File is in a directory that is denied by your permission settings.',
  ].entries()) {
    for (const partialDiff of [false, true]) {
      const workspace = await createWorkspace();
      if (partialDiff) {
        await writeFile(path.join(workspace, 'run.py'), 'def run(inputs):\n    # pre-denial partial edit\n    return inputs\n');
        await writeFile(path.join(workspace, 'partial.py'), '# untracked partial dependency\n');
      }
      const originalFile = await readFile(path.join(workspace, 'run.py'));
      const originalIndex = await readFile(path.join(workspace, '.git', 'index'));
      const state = baseState();
      state.agent.runtimeKind = 'claude-code';
      state.agent.budgetMs = 120_000;
      state.baseline = { status: 'complete' };
      state.missions[0].executionMode = 'generate-only';
      state.missionBudgetStartedAt = new Date().toISOString();
      state.missionBudgetMs = 600_000;
      ensureRoundBudgetStarted(state);
      const budgetBefore = structuredClone({ round: state.iterationStats.roundBudget,
        missionStart: state.missionBudgetStartedAt, mission: state.missionBudgetMs, agent: state.agent.budgetMs });
      const run = { status: index === 0 ? 'failed' : 'completed', resourceRelease: { confirmed: true, status: 'confirmed' },
        ...(index === 0 && { error: { code: permissionCode, retryable: false, message: reason } }) };
      const runtime = createRuntime(workspace, run, claudeToolEvents(reason), { mode: 'claude-code' });
      const projected = (await runtime.projectState(state)).state;
      assert.equal(projected.agent.status, 'failed');
      assert.equal(projected.agent.primaryFailure.code, permissionCode);
      assert.equal(projected.agent.primaryFailure.retryable, false);
      assert.equal(projected.candidateEvaluations.length, 0);
      assert.equal(projected.patchApplied, false);
      assert.equal(projected.iterationStats.pendingValidation, undefined);
      assert.deepEqual(await readFile(path.join(workspace, 'run.py')), originalFile, 'denied run cannot apply the valid result patch');
      assert.deepEqual(await readFile(path.join(workspace, '.git', 'index')), originalIndex, 'denied run cannot even capture/stage the partial diff');
      if (partialDiff) assert.equal(await readFile(path.join(workspace, 'partial.py'), 'utf8'), '# untracked partial dependency\n');
      assert.equal(run.status, index === 0 ? 'failed' : 'completed', 'projection does not rewrite the historical provider record');
      assert.ok(!eventTypes(projected).some(type => /candidate\.(patch_applied_from_result|patch_fallback_generation|degraded_generation|not_proposed)/.test(type)));
      // Exercise the existing generation-only failure settlement, not a copied policy.
      const settled = await advanceIteration(projected, { startMainRound: () => assert.fail('permission failure must not start another Agent') });
      assert.equal(settled.action, 'needs_human');
      assert.equal(settled.state.agent.primaryFailure.code, permissionCode);
      assert.deepEqual({ round: settled.state.iterationStats.roundBudget,
        missionStart: settled.state.missionBudgetStartedAt, mission: settled.state.missionBudgetMs,
        agent: settled.state.agent.budgetMs }, budgetBefore, 'failure settlement must preserve original budgets');
    }
  }

  // Do not confuse a release request/timeout with release truth, or let its
  // eventual cancelled receipt erase the primary permission failure.
  for (const immediateRelease of [false, true]) {
    const workspace = await createWorkspace();
    const before = await readFile(path.join(workspace, 'run.py'));
    const run = { status: 'failed', error: { code: permissionCode, retryable: false }, resourceRelease: { confirmed: false, status: 'active' } };
    let cancellations = 0;
    const runtime = createRuntime(workspace, run, claudeToolEvents('Error: denied by your permission settings'), {
      mode: 'claude-code', cancel: async () => {
        cancellations += 1;
        return { status: immediateRelease ? 'cancelled' : 'cancel_requested',
          resourceRelease: { confirmed: immediateRelease, status: immediateRelease ? 'confirmed' : 'unconfirmed' } };
      },
    });
    const state = baseState();
    state.agent.runtimeKind = 'claude-code';
    state.agent.timedOut = true;
    let projected = (await runtime.projectState(state)).state;
    assert.equal(cancellations, 1);
    assert.equal(projected.agent.primaryFailure.code, permissionCode);
    assert.equal(projected.agent.primaryFailure.retryable, false);
    assert.equal(projected.candidateEvaluations.length, 0);
    if (!immediateRelease) {
      assert.equal(projected.agent.status, 'cancel_requested');
      assert.equal(projected.agent.resourceRelease.confirmed, false);
      run.status = 'cancelled';
      run.resourceRelease = { confirmed: true, status: 'confirmed' };
      projected = (await runtime.projectState(projected)).state;
    }
    assert.equal(projected.agent.status, 'failed');
    assert.equal(projected.agent.resourceRelease.confirmed, true);
    assert.equal(projected.agent.primaryFailure.code, permissionCode);
    assert.equal(projected.candidateEvaluations.length, 0);
    assert.deepEqual(await readFile(path.join(workspace, 'run.py')), before);
  }

  // Normal replacement errors (including quoted denial strings) keep the legal
  // fallback path. An unpaired result or a successful result is not denial evidence.
  const reason = 'Error: This path contains a suspicious Windows path pattern that requires manual approval.';
  for (const [diagnostic, options] of [
    ['String to replace not found in file.', {}],
    [`Found 2 matches of the string to replace: ${reason}`, {}],
    [`String to replace not found in file.\nString: ${reason}`, { input: { file_path: 'run.py', old_string: reason } }],
    [reason, { resultId: 'unpaired' }],
    [reason, { isError: false }],
  ]) {
    const workspace = await createWorkspace();
    const state = baseState();
    state.agent.runtimeKind = 'claude-code';
    const projected = (await createRuntime(workspace,
      { status: 'completed', resourceRelease: { confirmed: true, status: 'confirmed' } },
      claudeToolEvents(diagnostic, options), { mode: 'claude-code' }).projectState(state)).state;
    assert.equal(projected.agent.status, 'awaiting_action');
    assert.equal(projected.candidateEvaluations.length, 1);
    assert.equal(projected.candidateEvaluations[0].candidateGenerationPath, 'patch_fallback');
    assert.match(await readFile(path.join(workspace, 'run.py'), 'utf8'), /optimized candidate/);
    assert.notEqual(projected.agent.primaryFailure?.code, permissionCode);
  }

  console.log('[agent-runtime-candidate-admission] permission isolation/release/budgets, ordinary fallback and candidate admission passed');
  // An explicit historical Claude run without operatorTools produced a bad
  // plan before the new handoff contract. Its bound source/clock remain usable
  // for the existing same-round repair. Current repair start uses real MCP.
  // Preserve the legacy context case as well as the new controlled-parent case.
  for (const controlledStart of [false, true]) {
    const workspace = await createWorkspace();
    const bridgeDir = await mkdtemp(path.join(os.tmpdir(), 'metadata-repair-runtime-'));
    workspaces.push(bridgeDir);
    const state = baseState();
    state.missions[0].projectId = 'PROJECT_METADATA';
    state.missions[0].semanticSnapshot = { digest: 'sha256:' + 'a'.repeat(64) };
    state.agent.runtimeKind = 'claude-code';
    ensureRoundBudgetStarted(state);
    const clock = structuredClone(state.iterationStats.roundBudget);
    state.agent.roundId = clock.roundId;
    const capturedParent = await workspaceManager.captureCandidateSource({ workspace, requiredFiles: ['run.py'] });
    const parentObservation = observeCandidateSource({ mission: state.missions[0],
      candidate: { patchDigest: capturedParent.manifest.digest, sourceRunId: RUN_ID },
      sourceFiles: capturedParent.sourceFiles, requiredFiles: ['run.py'] });
    for (const file of parentObservation.files) delete file.configurationEvidence;
    state.agent.planningContext = buildIterationPlanningContext({ mission: state.missions[0], runId: RUN_ID,
      roundId: clock.roundId, requireValidatedPlan: true, ...(controlledStart ? { experimentStart: {
        mode: 'controlled', patchDigest: capturedParent.manifest.digest, sourceObservation: parentObservation,
        reference: null, limitation: 'Frozen host start; a text edit is not semantic causality.' } } : {}) });
    // This fixture is explicitly an already-frozen v1 historical run.
    state.agent.planningContext.contractVersion='operator-studio.iteration-planning/v1';
    const {catalogDigest: oldCatalogDigest,...oldCatalogBody}=state.agent.planningContext;
    state.agent.planningContext.catalogDigest=contentDigest(canonicalJson(oldCatalogBody));
    const originalPlanning = structuredClone(state.agent.planningContext);
    const correctedPlan = { ...iterationPlan(), ...(controlledStart ? { experiment: { parentPatchDigest: capturedParent.manifest.digest,
      factor: 'Return expression', edit: { file: 'run.py', before: 'return inputs', after: 'return inputs + 1' } } } : {}) };
    assert.equal(state.agent.operatorTools, undefined, 'First observation is explicitly a persisted legacy run, not a new start.');
    const initial = await workspaceManager.captureDiff(workspace);
    state.workflowRecovery = { checkpoints: [{ missionId: state.activeMissionId, stage: 'agent-run-baseline',
      stableDigest: initial.digest, stableChangedFiles: [] }] };
    await writeFile(path.join(workspace, 'run.py'), 'def run(inputs):\n    # source to preserve\n    return inputs' + (controlledStart ? ' + 1' : '') + '\n');
    let response = candidatePlan(); response.candidates[0].iterationPlan = structuredClone(correctedPlan);
    response.candidates[0].iterationPlan.expectedEffect.reason = 'x'.repeat(601);
    let launches = 0, activeRun = { runId: RUN_ID, missionId: state.missions[0].id, workspace, status: 'completed',
      startedAt: state.agent.startedAt, completedAt: new Date().toISOString(), resourceRelease: { confirmed: true } };
    const runtime = createAgentRuntime({ mode: 'claude-code', bridgeDir, claudeClient: {
      describe: async () => ({ installed: true, loggedIn: true }),
      start: async input => {
        launches++;
        assert.equal(input.metadataOnly, true);
        assert.equal(input.sandboxMode, 'read-only');
        assert.equal(input.resumeThreadId, 'thread-metadata-repair');
        assert.equal(input.resumeSourceRunId, RUN_ID);
        assert.ok(input.goal.startsWith('HOST ITERATION CONTINUATION (delta/v1)'));
        const control = JSON.parse(input.goal.match(/HOST ROUND CONTROL \(JSON\): ([^\n]+)/)[1]);
        assert.equal(control.metadataOnly, true);
        assert.equal(control.executionDeadlineAt, input.executionDeadlineAt);
        assert.match(input.goal, /HOST METADATA-ONLY RECOVERY/);
        assert.ok(input.candidateTools, 'Current repair uses the explicit tool handoff, not legacy final JSON.');
        assert.equal(input.candidateTools.sections.evidence.workspaceStart.status, 'metadata_repair');
        const { catalogDigest: ignoredOldDigest, ...originalCatalog } = originalPlanning;
        const reboundCatalog = { ...originalCatalog, runId: input.runId };
        const expectedContext = { ...reboundCatalog, catalogDigest: contentDigest(canonicalJson(reboundCatalog)) };
        assert.deepEqual(input.candidateTools.planningContext, expectedContext,
          'Metadata repair preserves the original source controls/facts; only runId and catalogDigest are rebound.');
        assert.deepEqual(input.candidateTools.sections.evidence.planningContext, expectedContext);
        assert.deepEqual(input.candidateTools.sections.evidence.workspaceStart.experimentStart, originalPlanning.experimentStart || null);
        if (controlledStart) assert.notEqual(input.candidateTools.sections.evidence.workspaceStart.patchDigest, originalPlanning.experimentStart.patchDigest,
          'The repaired candidate differs from its frozen experiment parent; it must not become its own parent.');
        const handoff = await submitToolContext({ workspace, context: input.candidateTools, plan: correctedPlan });
        response = 'Frozen source retained; corrected metadata submitted through the host tool.';
        activeRun = { runId: input.runId, missionId: input.missionId, workspace, status: 'completed',
          startedAt: new Date().toISOString(), completedAt: new Date().toISOString(), resourceRelease: { confirmed: true },
          ...handoff.returned };
        return activeRun;
      },
      readRun: async () => activeRun,
      readEvents: async () => [message(response), { type: 'turn.completed' }],
      eventText: event => event?.item?.text || '',
    } });
    let projected = (await runtime.projectState(state)).state;
    assert.equal(projected.agent.candidateValidation.code, 'CANDIDATE_ITERATION_PLAN_INVALID');
    const repair = structuredClone(projected.agent.candidateValidation.metadataRepair);
    assert.ok(repair); assert.equal(launches, 0, 'Historical first observation never starts a new tool-less provider.');
    const source = await readFile(path.join(workspace, 'run.py'), 'utf8');
    await writeFile(path.join(workspace, 'run.py'), source + '# external drift\n');
    await assert.rejects(runtime.startRun({ state: projected, mission: projected.missions[0], workspace,
      goal: 'Repair metadata.', metadataRepair: repair }), { code: 'CANDIDATE_METADATA_SOURCE_CHANGED' });
    assert.equal(launches, 0, 'Source drift refuses before the current provider call.');
    await writeFile(path.join(workspace, 'run.py'), source);
    await runtime.startRun({ state: projected, mission: projected.missions[0], workspace, goal: 'Repair metadata.', metadataRepair: repair,
      resumeThreadId: 'thread-metadata-repair', resumeSourceRunId: RUN_ID });
    projected = (await runtime.projectState(projected)).state;
    assert.equal(launches, 1);
    assert.equal(projected.candidateEvaluations.length, 1);
    assert.equal(projected.candidateEvaluations[0].patchDigest, repair.binding.candidateDigest);
    assert.equal(projected.candidateEvaluations[0].sourceObservation.sourceSetDigest, repair.binding.sourceSetDigest);
    assert.equal(projected.candidateEvaluations[0].iterationPlanning.status, 'validated');
    if (controlledStart) assert.equal(projected.candidateEvaluations[0].iterationPlanning.controlledExperiment.parentPatchDigest, capturedParent.manifest.digest);
    assert.deepEqual(projected.agent.planningContext.experimentStart, originalPlanning.experimentStart);
    assert.deepEqual(repair.planningContext, originalPlanning, 'Repair cannot mutate the original failure evidence.');
    assert.ok(projected.agent.candidateSubmission.receiptDigest);
    assert.deepEqual(projected.iterationStats.roundBudget, clock);
    assert.equal(await readFile(path.join(workspace, 'run.py'), 'utf8'), source);
    console.log('[candidate-admission] historical Claude same-round metadata repair uses current real handoff and preserves source/clock (CPU provider)');
  }

  // Actual facade start freezes analyzable queue identities from source-bound
  // history. Backend task IDs never substitute for missing queue task IDs.
  for (const enabled of [false, true, 'unknown']) {
    const workspace = await createWorkspace();
    const bridgeDir = await mkdtemp(path.join(os.tmpdir(), 'candidate-analysis-bridge-'));
    workspaces.push(bridgeDir);
    const state = baseState(); state.agent = { status: 'idle' };
    const mission = state.missions[0]; mission.projectId = 'analysis-project';
    mission.semanticSnapshot = { digest: contentDigest('analysis frozen semantics') };
    ensureRoundBudgetStarted(state);
    const roundId = state.iterationStats.roundBudget.roundId;
    const prior = { id: 'existing-candidate', files: 'run.py', sourceRunId: 'existing-generation',
      patchDigest: contentDigest('existing frozen patch') };
    const observation = observeCandidateSource({ mission, candidate: prior,
      sourceFiles: { 'run.py': await readFile(path.join(workspace, 'run.py'), 'utf8') }, requiredFiles: ['run.py'] });
    const facts = { schemaVersion: 'operator-studio.round-facts/v1',
      previous: { missionId: mission.id, projectId: mission.projectId, runId: prior.sourceRunId,
        candidateDigest: prior.patchDigest, candidateSourceRunId: prior.sourceRunId, roundId: 'previous-round' },
      target: { missionId: mission.id, projectId: mission.projectId, roundId },
      candidate: { id: prior.id, digest: prior.patchDigest, sourceRunId: prior.sourceRunId, sourceObservation: observation },
      benchmark: { status: 'not_observed', taskId: 'original-queue-task', backendTaskId: 'different-backend-task',
        semanticDigest: mission.semanticSnapshot.digest, profiles: [] } };
    state.iterationStats.roundFacts = facts;
    const noQueue = structuredClone(facts); delete noQueue.benchmark.taskId;
    noQueue.previous.runId = 'legacy-without-queue';
    const wrongSemantic = structuredClone(facts); wrongSemantic.previous.runId = 'conflicting-semantic';
    wrongSemantic.benchmark.taskId = 'wrong-semantic-queue'; wrongSemantic.benchmark.semanticDigest = contentDigest('foreign');
    const foreign = structuredClone(facts); foreign.previous.missionId = foreign.target.missionId = 'foreign-mission';
    foreign.previous.runId = 'foreign-run';
    state.runHistory = [noQueue, wrongSemantic, foreign].map(roundFacts => ({ roundFacts }));
    let captured, prepared, taskReads = 0;
    const analysisEndpoint = 'http://127.0.0.1:4295/api/operator-tests/analysis';
    const runtime = createAgentRuntime({ mode: 'claude-code', bridgeDir,
      ...(enabled ? { analysisEndpoint } : {}),
      readAnalysisTasks: async missionId => {
        taskReads++; assert.equal(missionId, mission.id);
        if (enabled === 'unknown') throw new Error('Read unavailable; no fabricated empty success.');
        return Array.from({ length: 10 }, (_, i) => ({ taskId: `prior-analysis-${i}`, sourceTaskId: 'original-queue-task', status: 'complete' }));
      }, claudeClient: {
        describe: async () => ({ installed: true, loggedIn: true }),
        start: async input => {
          captured = input;
          assert.equal(input.executionDeadlineAt, input.candidateTools.deadlineAt, 'provider and tools share one frozen earliest execution deadline');
          assert.ok(Date.parse(input.executionDeadlineAt) <= Date.parse(state.iterationStats.roundBudget.deadlineAt));
          const directory = await mkdtemp(path.join(os.tmpdir(), 'candidate-analysis-cli-')); workspaces.push(directory);
          prepared = await prepareAgentCandidateMcp({ directory, workspace, context: input.candidateTools,
            analysisEndpoint: input.analysisEndpoint });
          return { runId: input.runId, missionId: mission.id, workspace, status: 'running', startedAt: new Date().toISOString() };
        },
      } });
    const sourceBefore = await readFile(path.join(workspace, 'run.py'));
    const startingManifest = await workspaceManager.captureDiff(workspace);
    const factsBefore = structuredClone(facts);
    await runtime.startRun({ state, mission, workspace, goal: 'Use existing feedback.' });
    assert.deepEqual(facts, factsBefore, 'Freezing choices cannot mutate history.');
    assert.equal(state.agent.executionDeadlineAt, captured.executionDeadlineAt);
    assertStartingSource({ context: captured.candidateTools.planningContext, mission, runId: captured.runId,
      manifest: startingManifest, sourceFiles: { 'run.py': sourceBefore.toString('utf8') }, mode: 'initial' });
    assert.equal(captured.candidateTools.planningContext.experimentStart.parent.status, 'unavailable',
      'history without complete measured parent cannot make the seed a controlled start');
    assert.deepEqual(state.agent.planningContext, captured.candidateTools.planningContext);
    assert.deepEqual(captured.candidateTools.sections.evidence.workspaceStart.experimentStart,
      captured.candidateTools.planningContext.experimentStart);
    assert.match(captured.goal, /Initial construction or correctness repair/);
    assert.deepEqual(await readFile(path.join(workspace, 'run.py')), sourceBefore);
    if (enabled) {
      assert.equal(taskReads, 1);
      const evidence = captured.candidateTools.sections.evidence;
      if (enabled === 'unknown') {
        assert.equal(evidence.analysisTasksStatus, 'unknown'); assert.deepEqual(evidence.analysisTasks, []);
        assert.equal(evidence.analysisTasksError.code, 'ANALYSIS_TASKS_READ_FAILED');
      } else {
        assert.equal(evidence.analysisTasksStatus, 'observed'); assert.equal(evidence.analysisTasks.length, 8);
        assert.deepEqual(evidence.analysisTasks[0], { taskId: 'prior-analysis-0', sourceTaskId: 'original-queue-task', status: 'complete' });
      }
      assert.equal(captured.analysisEndpoint, analysisEndpoint);
      assert.equal(state.agent.operatorTools.analysisEnabled, true);
      assert.deepEqual(captured.candidateTools.sections.evidence.analysisCandidates, [{
        sourceTaskId: 'original-queue-task', candidateId: prior.id, candidateDigest: prior.patchDigest,
        sourceRunId: prior.sourceRunId, sourceSetDigest: observation.sourceSetDigest, roundId: 'previous-round' }]);
      assert.deepEqual(prepared.audit.toolNames, ['read_context', 'check_candidate', 'submit_candidate', 'request_analysis']);
      assert.match(captured.goal, /four host-scoped tools/);
      assert.doesNotMatch(captured.goal, /http:\/\/127\.0\.0\.1:4295/);
    } else {
      assert.equal(taskReads, 0);
      assert.equal(captured.analysisEndpoint, null);
      assert.equal(state.agent.operatorTools.analysisEnabled, undefined);
      assert.equal(Object.hasOwn(state.agent.operatorTools, 'analysisEnabled'), false, 'Disabled analysis preserves the original audit shape.');
      assert.equal(captured.candidateTools.sections.evidence.analysisCandidates, undefined);
      assert.deepEqual(prepared.audit.toolNames, ['read_context', 'check_candidate', 'submit_candidate']);
      assert.doesNotMatch(captured.goal, /mcp__operator__request_analysis/);
    }
    assert.deepEqual(await readAgentCandidateSubmission(prepared.audit), {});
  }
  console.log('[candidate-admission] facade freezes exact existing candidate queue IDs and optional analysis tool surface (CPU provider)');

  // Complete device-neutral CPU receipt fixture for the existing pure selector.
  // These declared effect-port receipts do not establish real hardware evidence.
  const measuredReferenceFixture = (state, mission, source, patchDigest) => {
    const d = value => contentDigest(value);
    const spec = { correctness: { requestedCases: 2, requiredCategories: ['tiny'] },
      benchmark: { primaryProfile: 'primary', requiredProfiles: ['primary', 'edge'] } };
    mission.testMatrix = { correctnessCases: 2, environments: ['device-neutral'], testSpec: spec };
    mission.semanticSnapshot = { status: 'frozen', snapshotId: 'SEM_PARENT', digest: d('parent semantics'), testSpec: spec,
      correctnessContract: { oracleDigest: d('oracle') }, benchmarkContract: { baselineDigest: d('oracle') } };
    state.testMatrix = structuredClone(mission.testMatrix);
    const specDigest = semanticTestSpecDigest(spec), sourceDigest = d(source);
    state.baseline = { status: 'complete', evidence: { runId: 'baseline-parent-fixture', liveHardware: true, testSpecDigest: specDigest } };
    const candidate = { id: 'correct-reference-only', digest: patchDigest, sourceRunId: 'previous-generation' };
    const binding = { missionId: mission.id, candidateId: candidate.id, candidateDigest: patchDigest,
      sourceRunId: candidate.sourceRunId, runId: 'parent-test-run', taskId: 'parent-backend-task', semanticDigest: mission.semanticSnapshot.digest };
    const semanticBinding = { semanticSnapshotId: 'SEM_PARENT', semanticDigest: mission.semanticSnapshot.digest,
      testSpecDigest: specDigest, oracleDigest: d('oracle'), baselineDigest: d('oracle') };
    const executionPackage = { workspaceId: mission.id, packageDigest: d('package'), environmentDigest: d('environment'), acceptanceDigest: d('acceptance') };
    const measurementBinding = { binding, candidateSourceDigest: sourceDigest, oracleDigest: d('oracle') };
    const rows = ['primary', 'edge'].map(profile => ({ profile, environment: 'device-neutral', metric: 'latency p50', unit: 'us',
      value: 120, settled: true, comparisonUsable: true, referenceMeasurement: { p50Us: 100, settled: true },
      measurementEvidence: { pairing: { method: 'interleaved-abba', withinPairAgreement: true } } }));
    const comparisons = rows.map(row => benchmarkComparisonFor(row, { requirePairing: true, expectedBinding: binding,
      purpose: 'candidate', runId: binding.runId, candidateSourceDigest: sourceDigest, semanticBinding,
      actualSemanticBinding: semanticBinding, semanticSnapshot: mission.semanticSnapshot,
      testSpecDigest: specDigest, frozenTestSpecDigest: specDigest, measurementBinding,
      executionPackage, actualExecutionPackage: executionPackage }));
    const decision = { schemaVersion: 'operator-studio.evidence-decision/v1', binding, correctness: { passed: true },
      execution: { liveHardware: true }, benchmark: { valid: true, comparisonUsable: true, comparisons },
      adoption: { status: 'reference' }, progress: { retainable: false, status: 'no_current_best' } };
    const frozen = { schemaVersion: 'operator-studio.pending-candidate/v1', status: 'awaiting_backend',
      missionId: mission.id, candidateId: candidate.id, sourceRunId: candidate.sourceRunId, patchDigest,
      roundId: mission.id + ':round:1', manifestDigest: d('parent manifest'), semanticDigest: mission.semanticSnapshot.digest,
      testSpecDigest: specDigest, baselineDigest: d('oracle'), artifactPath: '/cpu-fixture/parent.json',
      files: [{ path: 'run.py', digest: sourceDigest, size: Buffer.byteLength(source) }] };
    state.runHistory = [{ runId: candidate.sourceRunId, roundId: frozen.roundId, candidateId: candidate.id,
      candidateDigest: patchDigest, candidateSourceRunId: candidate.sourceRunId,
      benchmark: { status: 'complete', purpose: 'candidate', candidate, runId: binding.runId,
        testTaskId: 'parent-queue-task', remoteTaskId: binding.taskId, semanticBinding,
        matrix: structuredClone(mission.testMatrix), automaticFrozenCandidate: frozen,
        comparisonBaseline: { runId: state.baseline.evidence.runId }, resourceRelease: { confirmed: true },
        executionPackage, evidenceDecision: decision,
        result: { semanticBinding, measurementBinding, executionPackage, environment: { liveHardware: true }, benchmark: rows,
          correctness: { status: 'passed', passed: true, total: 2, passedCases: 2, executedCases: 2, categories: ['tiny'],
            caseNames: ['one', 'two'], caseResults: [{ case: 'one', passed: true }, { case: 'two', passed: true }],
            coverage: { complete: true, requiredCases: 2, plannedCases: 2, executedCases: 2, passedCases: 2, skippedCases: 0 } } } },
      decisionReview: { status: 'resolved', candidateId: candidate.id, gate: { decision } } }];
    const selection = selectReferenceCandidateStart({ state, mission });
    assert.equal(selection.status, 'selected');
    return { verified: true, startingDigest: patchDigest, selection };
  };

  // Trusted restore output is a reference start, never accepted best. Re-read the
  // actual Workspace at managed start; a changed digest must fail before provider.
  for (const mode of ['claude-code', 'codex-cli']) {
    for (const drift of [false, true]) {
      const workspace = await createWorkspace();
      const bridgeDir = await mkdtemp(path.join(os.tmpdir(), 'candidate-reference-start-'));
      workspaces.push(bridgeDir);
      const state = baseState(); state.agent = { status: 'idle' }; state.iterationStats.round = 1;
      const mission = state.missions[0]; mission.projectId = 'reference-start-project';
      const referenceSource = 'OFFSET = 1\ndef run(inputs):\n    return inputs + OFFSET\n';
      await writeFile(path.join(workspace, 'run.py'), referenceSource);
      const restored = await workspaceManager.captureDiff(workspace);
      const referenceStart = measuredReferenceFixture(state, mission, referenceSource, restored.digest);
      if (drift) await writeFile(path.join(workspace, 'run.py'), referenceSource + '# after verified restore\n');
      const before = await readFile(path.join(workspace, 'run.py'));
      let launches = 0, inputAtStart;
      const runtime = createAgentRuntime({ mode, bridgeDir,
        [mode === 'claude-code' ? 'claudeClient' : 'codexClient']: {
          describe: async () => ({ installed: true, loggedIn: true }),
          start: async input => {
            launches++; inputAtStart = input;
            if (mode === 'claude-code') {
              assertStartingSource({ context: input.candidateTools.planningContext, mission, runId: input.runId,
                manifest: restored, sourceFiles: { 'run.py': referenceSource }, mode: 'optimization' });
              assert.equal(input.candidateTools.roundId, null);
              assert.equal(input.candidateTools.planningContext.requireValidatedPlan, true,
                'Measured-parent optimization still requires a validated plan without a persisted roundId.');
              assert.deepEqual(input.candidateTools.planningContext.experimentStart.reference, {
                authority: 'reference_start_only', verified: true,
                selectionDigest: referenceStart.selection.selectionDigest, binding: referenceStart.selection.binding });
              assert.equal(input.candidateTools.sections.evidence.workspaceStart.parentBestIdentity, 'unknown');
              await writeFile(path.join(workspace, 'run.py'), referenceSource.replace('    return inputs + OFFSET\n', '    value = inputs + OFFSET\n    return value\n'));
              const handoff = await submitToolContext({ workspace, context: input.candidateTools, plan: iterationPlan() });
              assert.equal(handoff.receipt.candidate.iterationPlan.experiment, undefined,
                'A genuine general source edit does not manufacture numeric experiment metadata.');
            }
            return { runId: input.runId, missionId: mission.id, workspace, status: 'completed',
              startedAt: new Date().toISOString(), resourceRelease: { confirmed: true } };
          },
        } });
      if (drift) {
        await assert.rejects(runtime.startRun({ state, mission, workspace, goal: 'Use verified reference.', referenceStart }),
          error => error.code === 'CANDIDATE_EXPERIMENT_START_UNAVAILABLE'
            && error.cause?.code === 'REFERENCE_START_BINDING_MISMATCH');
        assert.equal(launches, 0);
        assert.deepEqual(await readFile(path.join(workspace, 'run.py')), before, 'Reject drift without restoring or accepting new bytes.');
        assert.equal(state.agent.status, 'idle');
      } else {
        await runtime.startRun({ state, mission, workspace, goal: 'Use verified reference.', referenceStart });
        assert.equal(launches, 1);
        assertStartingSource({ context: state.agent.planningContext, mission, runId: inputAtStart.runId,
          manifest: restored, sourceFiles: { 'run.py': referenceSource }, mode: 'optimization' });
        assert.equal(state.agent.planningContext.experimentStart.reference.authority, 'reference_start_only');
        assert.equal(state.agent.roundId, null);
        assert.equal(state.agent.planningContext.requireValidatedPlan, true,
          'A missing round clock cannot weaken qualified-parent or structured-plan admission.');
      }
      assert.equal(state.currentBest, undefined, 'Starting from a correct reference cannot manufacture accepted best.');
      assert.equal(state.iterationStats.round, 1, 'Start cannot account another completed round.');
    }
  }
  console.log('[candidate-admission] managed host capture binds reference starts; source drift blocks both providers (CPU)');

  // Move only the injected clock during the last awaited context read. The real
  // prompt audit must exist before the final budget guard rejects provider start.
  {
    const workspace = await createWorkspace();
    const bridgeDir = await mkdtemp(path.join(os.tmpdir(), 'candidate-final-budget-'));
    workspaces.push(bridgeDir);
    const state = baseState(); state.agent = { status: 'idle' };
    const mission = state.missions[0]; mission.projectId = 'final-budget-project';
    const realNow = Date.now; let nowMs = realNow(), launches = 0, contextReads = 0;
    state.missionBudgetStartedAt = new Date(nowMs).toISOString(); state.missionBudgetMs = 40 * 60 * 1000;
    ensureRoundBudgetStarted(state, { nowMs });
    const originalClock = structuredClone(state.iterationStats.roundBudget);
    const originalMissionClock = state.missionBudgetStartedAt;
    const sourceBefore = await readFile(path.join(workspace, 'run.py'));
    const runtime = createAgentRuntime({ mode: 'claude-code', bridgeDir,
      analysisEndpoint: 'http://127.0.0.1:4295/api/operator-tests/analysis',
      readAnalysisTasks: async missionId => {
        assert.equal(missionId, mission.id); contextReads++;
        nowMs = Date.parse(originalClock.deadlineAt) + 1;
        return [];
      }, claudeClient: {
        describe: async () => ({ installed: true, loggedIn: true }),
        start: async () => { launches++; throw new Error('Provider must not start after original deadline.'); },
      } });
    try {
      Date.now = () => nowMs;
      await assert.rejects(runtime.startRun({ state, mission, workspace, goal: 'Finish context preparation.' }), error => {
        assert.equal(error.code, 'GENERATION_START_BUDGET_INSUFFICIENT');
        assert.equal(error.details.providerStarted, false);
        assert.equal(error.details.roundRemainingMs, 0);
        assert.equal(error.details.roundDeadlineAt, originalClock.deadlineAt);
        return true;
      });
    } finally { Date.now = realNow; }
    assert.equal(contextReads, 1, 'The startup reached the final asynchronous context read.');
    assert.equal(launches, 0);
    const audits = await readdir(path.join(bridgeDir, 'prompt-audits'));
    assert.equal(audits.filter(file => file.endsWith('.json')).length, 1, 'Prompt was audited before the provider guard failed.');
    const audit = JSON.parse(await readFile(path.join(bridgeDir, 'prompt-audits', audits.find(file => file.endsWith('.json'))), 'utf8'));
    assert.equal(audit.missionId, mission.id); assert.equal(audit.roundId, originalClock.roundId);
    assert.deepEqual(state.iterationStats.roundBudget, originalClock);
    assert.equal(state.missionBudgetStartedAt, originalMissionClock);
    assert.equal(state.agent.status, 'idle');
    assert.deepEqual(await readFile(path.join(workspace, 'run.py')), sourceBefore);
    console.log('[candidate-admission] final pre-provider budget recheck preserves original clock/source and blocks expired start (CPU)');
  }

} finally {
  for (const workspace of workspaces) await rm(workspace, { recursive: true, force: true });
}
