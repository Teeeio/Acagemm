import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createAgentRuntime } from '../client-runtime/agent-runtime.mjs';
import { fileURLToPath } from 'node:url';
import { prepareAgentCandidateMcp, readAgentCandidateSubmission } from '../client-runtime/agent-candidate-mcp.mjs';

const execFileAsync = promisify(execFile);
const root = await mkdtemp(path.join(os.tmpdir(), 'operator-claude-workflow-'));
const sourceRoot = path.join(root, 'sources');
const sourceRepository = path.join(sourceRoot, 'flashinfer');
const researchDir = path.join(root, 'research');
const materializationDir = path.join(root, 'baseline');
const workspace = path.join(root, 'workspace');
const canonicalRepository = 'https://github.com/flashinfer-ai/flashinfer.git';
const runPy = [
  '# MLA paged attention baseline',
  'def get_inputs():',
  '    return {"page_ids": [0], "block_table": [0]}',
  '',
  'def run(inputs):',
  '    return inputs["page_ids"]',
  '',
  'def reference(inputs):',
  '    return inputs["page_ids"]',
  '',
].join('\n');

const initializeRepository = async (directory) => {
  await mkdir(directory, { recursive: true });
  for (const args of [
    ['init'],
    ['config', 'user.name', 'Claude compatibility test'],
    ['config', 'user.email', 'claude-test@local.invalid'],
  ]) await execFileAsync('git', args, { cwd: directory, windowsHide: true });
};

const iterationPlan = (files = 'run.py') => ({
  schemaVersion: 'operator-studio.iteration-plan/v1',
  hypothesis: 'Reuse loaded values to reduce redundant memory access.',
  changeScope: (Array.isArray(files) ? files : files.split(',')).map(file => ({ file: file.trim(), change: 'Reuse existing loaded values.' })),
  evidenceRefs: [], assumptions: ['Memory reuse is an unmeasured hypothesis.'],
  expectedEffect: { metric: 'latency_p50', direction: 'decrease', reason: 'Reduce repeated reads.' },
  falsification: 'Reject if the bound benchmark does not improve or correctness fails.', priorAttempts: [],
});

// Use the actual frozen start context and stdio adapter, not a fabricated receipt.
// The MCP process exits before the host reads its protected immutable sidecar.
const submitToolContext = async ({ workspace, context, plan }) => {
  assert.ok(context, 'a real Claude start must retain its candidateTools context');
  const prepared = await prepareAgentCandidateMcp({
    directory: path.join(root, 'candidate-tools', context.runId), workspace, context });
  const requests = [
    { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: '2025-03-26', capabilities: {}, clientInfo: { name: 'workflow-fixture', version: '1' } } },
    { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'check_candidate', arguments: { iterationPlan: plan } } },
    { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'submit_candidate', arguments: { iterationPlan: plan } } },
  ];
  const execution = execFileAsync(process.execPath,
    [fileURLToPath(new URL('../client-runtime/agent-candidate-mcp.mjs', import.meta.url)), '--stdio',
      prepared.audit.contextPath, prepared.audit.inputDigest], { cwd: workspace, timeout: 30000, maxBuffer: 256 * 1024, windowsHide: true });
  execution.child.stdin.end(requests.map(request => JSON.stringify(request)).join('\n') + '\n');
  const { stdout, stderr } = await execution;
  assert.equal(stderr, ''); assert.equal(execution.child.exitCode, 0);
  const responses = stdout.trim().split('\n').map(line => JSON.parse(line));
  assert.deepEqual(responses.map(response => response.id), [1, 2, 3]);
  for (const response of responses) { assert.equal(response.error, undefined); assert.equal(response.result.isError, undefined); }
  const checked = JSON.parse(responses[1].result.content[0].text);
  assert.equal(checked.passed, true, JSON.stringify(checked));
  const submitted = JSON.parse(responses[2].result.content[0].text);
  assert.equal(submitted.accepted, true); assert.equal(submitted.idempotent, false);
  const returned = await readAgentCandidateSubmission(prepared.audit);
  assert.equal(returned.candidateSubmissionError, undefined);
  const receipt = returned.candidateSubmission;
  assert.deepEqual(submitted.receipt.binding, receipt.binding);
  assert.equal(submitted.receipt.receiptDigest, receipt.receiptDigest);
  assert.equal(submitted.receipt.patchDigest, receipt.patchDigest);
  assert.equal(submitted.receipt.sourceSetDigest, receipt.sourceObservation.sourceSetDigest);
  assert.equal(receipt.binding.runId, context.runId);
  assert.equal(receipt.binding.contextDigest, context.contextDigest);
  assert.equal(receipt.patchDigest, checked.patchDigest);
  return returned;
};

const runs = new Map();
let ordinal = 0;
const claudeClient = {
  describe: async () => ({ installed: true, loggedIn: null, version: 'claude-code compatibility fixture' }),
  preflight: async ({ workspace: target }) => ({ ready: true, code: 'CLAUDE_READY', workspace: target }),
  start: async (args) => {
    ordinal += 1;
    const role = args.environment.OPERATOR_AGENT_ROLE;
    const record = { ...args, role, threadId: `session-${ordinal}`, startedAt: new Date().toISOString(), status: 'completed' };
    runs.set(args.runId, record);
    if (role === 'iteration') {
      assert.equal(args.candidateTools.runId, args.runId);
      assert.equal(args.candidateTools.missionId, args.missionId);
      await writeFile(path.join(args.workspace, 'run.py'), runPy.replace('baseline', 'candidate'), 'utf8');
      Object.assign(record, await submitToolContext({ workspace: args.workspace, context: args.candidateTools, plan: iterationPlan() }));
    }
    return record;
  },
  readRun: async (runId) => {
    const run = runs.get(runId);
    return { runId, status: 'completed', completedAt: new Date().toISOString(), threadId: run.threadId, workspace: run.workspace, error: null,
      ...(run.candidateSubmission ? { candidateSubmission: run.candidateSubmission } : {}) };
  },
  readEvents: async (runId) => {
    const run = runs.get(runId);
    let result;
    if (run.role === 'research-synthesize') {
      result = {
        schemaVersion: 'operator-studio.research-notes/v1',
        summary: 'verified FlashInfer MLA source',
        findings: ['MLA paged attention semantics fixed'],
        suggestedDirections: ['preserve page table semantics'],
        sources: [{ title: 'FlashInfer', url: canonicalRepository, type: 'source' }],
        baselineSources: [{ authority: 'upstream', repository: canonicalRepository, commit: source.commit, path: source.path, operator: 'mla_paged_attention', confidence: 'high' }],
      };
    } else if (run.role === 'materializer') {
      result = { schemaVersion: 'operator-studio.baseline-materializer-result/v1', summary: 'baseline materialized', runPy, report: { summary: 'single-file baseline', sourceFiles: [source.path], assumptions: [] } };
    } else {
      result = {
        schemaVersion: 'operator-studio.agent-result/v1',
        summary: 'candidate ready',
        candidates: [{ id: 'candidate-claude', iterationPlan: iterationPlan(), title: 'Claude candidate', files: ['run.py'], sourceReferences: [{ repository: canonicalRepository, commit: source.commit, path: source.path }] }],
        recommendedCandidate: 'candidate-claude',
        nextAction: { type: 'candidate.plan', title: 'Test candidate', reason: 'workspace diff ready', expectedOutput: 'C500 evidence', risk: 'medium' },
      };
    }
    return [
      { type: 'thread.started', thread_id: run.threadId, provider: 'claude-code' },
      { type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(result) }, provider: 'claude-code' },
      { type: 'turn.completed', provider: 'claude-code' },
    ];
  },
  cancel: async (runId) => ({ runId, status: 'cancel_requested' }),
  eventText: (event) => event.item?.text || event.error?.message || '',
};

let source;
try {
  await initializeRepository(sourceRepository);
  await mkdir(path.join(sourceRepository, 'flashinfer'), { recursive: true });
  await writeFile(path.join(sourceRepository, 'flashinfer', 'mla.py'), '# MLA paged attention page_ids block_table\n', 'utf8');
  await execFileAsync('git', ['add', '-A'], { cwd: sourceRepository, windowsHide: true });
  await execFileAsync('git', ['commit', '-m', 'source fixture'], { cwd: sourceRepository, windowsHide: true });
  await execFileAsync('git', ['remote', 'add', 'origin', canonicalRepository], { cwd: sourceRepository, windowsHide: true });
  source = {
    authority: 'upstream',
    repository: canonicalRepository,
    commit: (await execFileAsync('git', ['rev-parse', 'HEAD'], { cwd: sourceRepository, windowsHide: true })).stdout.trim(),
    path: 'flashinfer/mla.py',
    operator: 'mla_paged_attention',
  };

  await initializeRepository(workspace);
  await writeFile(path.join(workspace, 'MISSION.md'), '# Claude compatibility mission\n', 'utf8');
  await execFileAsync('git', ['add', '-A'], { cwd: workspace, windowsHide: true });
  await execFileAsync('git', ['commit', '-m', 'mission'], { cwd: workspace, windowsHide: true });
  await mkdir(researchDir, { recursive: true });
  await writeFile(path.join(researchDir, 'acquisition-result.json'), `${JSON.stringify({ schemaVersion: 1, acquired: [{ ...source, evidence: [{ path: source.path, content: '# MLA paged attention' }] }] })}\n`, 'utf8');

  const mission = {
    id: 'MIS_CLAUDE_COMPAT',
    title: 'FlashInfer MLA paged attention',
    goal: 'Optimize MLA paged attention for MetaX C500',
    repository: workspace,
    sourceRoot,
    hardware: ['C500'],
    metric: 'latency p50',
    // 自动联网研究默认关闭；本用例跑的是研究工作流本身，故显式开启（来源门禁不受影响）。
    sourcePolicy: { mode: 'agent-research-only', strictZeroSource: true, webResearchEnabled: true },
  };
  const state = {
    activeMissionId: mission.id,
    missions: [mission],
    runtimeEvents: [],
    stage: 'diagnosis',
    patchApplied: false,
    candidateEvaluations: [],
    agent: { status: 'idle' },
    researchAgent: null,
    researchNotes: [],
    baseline: { required: true, status: 'missing', kind: 'pytorch_reference' },
    testMatrix: { environments: ['C500'], correctnessCases: 1, warmup: 1, repeats: 1 },
    iterationStats: { round: 0 },
  };
  const runtime = createAgentRuntime({ mode: 'claude-code', claudeClient, codexWorkspace: root });
  const descriptor = await runtime.describe();
  assert.equal(descriptor.connected, true);
  assert.equal(descriptor.stallTimeoutMs, 5 * 60 * 1000);
  assert.equal((await runtime.preflight({ workspace })).ready, true);

  await runtime.startResearch({ state, mission, direction: 'synthesize verified MLA evidence', workspace: researchDir, synchronous: true, runPhase: 'synthesize' });
  await runtime.projectState(state);
  assert.equal(state.researchAgent.status, 'completed');
  assert.equal(state.researchNotes[0].baselineSources[0].repository, canonicalRepository);
  // §8.2：研究员只能写自己的调研目录，同级目录（候选工作区、Source Registry、基线）都是主线正在写
  // 的东西。这条保护必须真的下发到适配器，而不是只写在提示词里。
  const researchRun = [...runs.values()].find((run) => run.role === 'research-synthesize');
  assert.ok(researchRun.protectedDirectories.includes(path.resolve(workspace)),
    'the Mission workspace under the same root must be protected from the research run');
  assert.ok(researchRun.protectedDirectories.includes(path.resolve(sourceRoot)),
    'the Source Registry must be protected from writes by the research run');
  assert.ok(!researchRun.protectedDirectories.includes(path.resolve(researchDir)),
    'the research directory itself is the one root the researcher may write to');
  assert.deepEqual(researchRun.additionalDirectories, [], 'the research run gets no writable root besides its own workspace');
  assert.match(researchRun.goal, /Protected \(you may neither write to nor modify\): /,
    'the prompt must state the same boundary the adapter enforces');

  await runtime.startBaselineMaterialization({ state, mission, source, matrix: state.testMatrix, workspace: materializationDir });
  await runtime.projectState(state);
  assert.equal(state.baseline.materializer.status, 'completed');
  assert.equal(state.baseline.materializer.result.runPy, runPy);

  state.baseline.status = 'complete';
  await runtime.startRun({ state, mission, goal: mission.goal, workspace });
  const iterationRun = [...runs.values()].find((run) => run.role === 'iteration');
  assert.match(iterationRun.goal, /Workspace file inventory at run start \(authoritative\):/);
  assert.match(iterationRun.goal, /- MISSION\.md/);
  assert.match(iterationRun.goal, /run\.py may therefore be absent/);
  assert.match(iterationRun.goal, /Do not Read or Edit an absent path: create it directly/);
  await runtime.projectState(state);
  assert.equal(state.agent.runtimeKind, 'claude-code');
  assert.equal(state.agent.status, 'awaiting_action');
  assert.equal(state.candidateEvaluations.length, 1);
  assert.equal(state.candidateEvaluations[0].source, 'claude-agent');
  assert.match(state.candidateEvaluations[0].patchDigest, /^sha256:[a-f0-9]{64}$/);
  assert.equal(state.agent.candidateValidation.code, 'CLAUDE_CANDIDATE_DIFF_VERIFIED');
  assert.equal(state.agent.operatorTools.contextDigest, iterationRun.candidateTools.contextDigest);
  assert.equal(state.agent.candidateSubmission.receiptDigest, iterationRun.candidateSubmission.receiptDigest);
  assert.equal(state.candidateEvaluations[0].patchDigest, iterationRun.candidateSubmission.patchDigest);
  assert.equal(state.candidateEvaluations[0].sourceObservation.sourceSetDigest, iterationRun.candidateSubmission.sourceObservation.sourceSetDigest);
  assert.deepEqual([...runs.values()].map((run) => run.role), ['research-synthesize', 'materializer', 'iteration']);
  await runtime.projectState(state);
  assert.equal(state.runtimeEvents.filter((event) => event.type === 'claude.run_completed' && event.payload?.runId === state.agent.runId).length, 1);

  const failedWorkspace = path.join(root, 'failed-workspace');
  await initializeRepository(failedWorkspace);
  await writeFile(path.join(failedWorkspace, 'MISSION.md'), '# cold-start failure fixture\n', 'utf8');
  await execFileAsync('git', ['add', '-A'], { cwd: failedWorkspace, windowsHide: true });
  await execFileAsync('git', ['commit', '-m', 'cold-start mission'], { cwd: failedWorkspace, windowsHide: true });
  const failedRunId = 'claude_FILE_MISSING';
  const failedRuntime = createAgentRuntime({
    mode: 'claude-code',
    claudeClient: {
      describe: async () => ({ installed: true, officialLoginDetected: true, version: 'claude-code failure fixture' }),
      readRun: async () => ({ runId: failedRunId, status: 'failed', completedAt: new Date().toISOString(), threadId: 'session-file-missing', workspace: failedWorkspace, error: { code: 'CLAUDE_EXEC_FAILED', message: 'File does not exist: run.py' } }),
      readEvents: async () => [{ type: 'item.completed', item: { type: 'command_execution', status: 'failed', output: 'File does not exist: run.py' } }],
      eventText: (event) => event.item?.output || '',
    },
    codexWorkspace: root,
  });
  const failedState = {
    activeMissionId: mission.id,
    missions: [mission],
    runtimeEvents: [],
    stage: 'diagnosis',
    patchApplied: false,
    candidateEvaluations: [],
    baseline: { status: 'complete' },
    agent: { status: 'running', runtimeKind: 'claude-code', runId: failedRunId, startedAt: new Date().toISOString(), eventCount: 0, messages: [], toolCalls: [], artifacts: [] },
  };
  await failedRuntime.projectState(failedState);
  assert.equal(failedState.agent.status, 'completed');
  assert.equal(failedState.stage, 'diagnosis');
  assert.equal(failedState.candidateEvaluations.length, 0);
  assert.match(failedState.agent.phase, /等待同轮重试/);
  assert.equal(failedState.agent.primaryFailure.code, 'CLAUDE_EXEC_FAILED');
  assert.equal(failedState.runtimeEvents.find((event) => event.type === 'agent.generation_interrupted')?.payload?.recoverable, true);
  assert.equal(failedState.runtimeEvents.some((event) => event.type === 'candidate.not_proposed'), false, 'upstream execution failure must retain its cause instead of pretending a normally finished no-candidate round');

  const salvagedWorkspace = path.join(root, 'salvaged-workspace');
  await initializeRepository(salvagedWorkspace);
  await writeFile(path.join(salvagedWorkspace, 'MISSION.md'), '# salvage fixture\n', 'utf8');
  await execFileAsync('git', ['add', '-A'], { cwd: salvagedWorkspace, windowsHide: true });
  await execFileAsync('git', ['commit', '-m', 'salvage mission'], { cwd: salvagedWorkspace, windowsHide: true });
  await writeFile(path.join(salvagedWorkspace, 'run.py'), runPy.replace('baseline', 'salvaged candidate'), 'utf8');
  const salvagedRunId = 'claude_FAILED_AFTER_WRITE';
  const salvagedRuntime = createAgentRuntime({
    mode: 'claude-code',
    claudeClient: {
      describe: async () => ({ installed: true, officialLoginDetected: true, version: 'claude-code salvage fixture' }),
      readRun: async () => ({ runId: salvagedRunId, status: 'failed', completedAt: new Date().toISOString(), threadId: 'session-failed-after-write', workspace: salvagedWorkspace, error: { code: 'CLAUDE_EXEC_FAILED', message: 'File does not exist: report.md' } }),
      readEvents: async () => [{ type: 'item.completed', item: { type: 'command_execution', status: 'failed', output: 'File does not exist: report.md' } }],
      eventText: (event) => event.item?.output || '',
    },
    codexWorkspace: root,
  });
  const salvagedState = {
    activeMissionId: 'MIS_SALVAGE',
    missions: [{ id: 'MIS_SALVAGE', title: 'Salvage candidate', repository: salvagedWorkspace, hardware: ['C500'], metric: 'latency p50' }],
    runtimeEvents: [],
    stage: 'diagnosis',
    patchApplied: false,
    candidateEvaluations: [],
    baseline: { status: 'complete' },
    iterationStats: { round: 0 },
    agent: { status: 'running', runtimeKind: 'claude-code', runId: salvagedRunId, startedAt: new Date().toISOString(), eventCount: 0, messages: [], toolCalls: [], artifacts: [] },
  };
  await salvagedRuntime.projectState(salvagedState);
  assert.equal(salvagedState.agent.status, 'awaiting_action');
  assert.equal(salvagedState.stage, 'candidate');
  assert.equal(salvagedState.candidateEvaluations[0].id, 'candidate-01');
  assert.equal(salvagedState.agent.candidateValidation.code, 'CLAUDE_CANDIDATE_DIFF_OBSERVED');

  console.log('[claude-workflow-compat] research, materializer, and candidate diff loop passed');
} finally {
  await rm(root, { recursive: true, force: true });
}
