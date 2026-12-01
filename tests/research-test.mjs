import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdir, mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { createCodexClient } from '../client-runtime/codex-client.mjs';
import { createAgentRuntime, isMainAgentActive, isResearchAgentActive, researchNoteDigest } from '../client-runtime/agent-runtime.mjs';
import { parseResearchResult } from '../client-runtime/agent-result.mjs';
import { appendExperience, emptyExperienceStore, formatExperienceContext, retrieveExperienceContext } from '../client-runtime/experience-contract.mjs';
import { UNIFIED_KNOWLEDGE_POLICY_VERSION } from '../client-runtime/experience-selection.mjs';
import { getFixedOperatorProfile } from '../client-runtime/fixed-operator-profiles.mjs';

// ---- parseResearchResult 契约 ----
const structured = parseResearchResult([{
  type: 'item.completed',
  item: { type: 'agent_message', text: JSON.stringify({
    schemaVersion: 'operator-studio.research-notes/v1',
    summary: 'async dispatch 可降低 host 固定开销',
    findings: ['async dispatch 减少同步等待'],
    suggestedDirections: ['尝试 async plan descriptor cache'],
    sources: [{ title: 'Kernel Dispatch 论文', url: 'https://example.invalid/paper', type: 'paper' }],
    baselineSources: [{ authority: 'upstream', repository: 'https://github.com/flashinfer-ai/flashinfer.git', commit: 'ee3fda10', path: 'flashinfer/decode.py', operator: 'paged_attention', confidence: 'high', reason: '官方实现' }],
  }) },
}]);
assert.equal(structured.format, 'structured-json');
assert.equal(structured.findings[0], 'async dispatch 减少同步等待');
assert.equal(structured.sources[0].url, 'https://example.invalid/paper');
assert.equal(structured.baselineSources[0].repository, 'https://github.com/flashinfer-ai/flashinfer.git');
assert.equal(structured.suggestedDirections[0], '尝试 async plan descriptor cache');
assert.equal(Object.hasOwn(structured, 'advisoryExplicitlyDeclined'), false, 'A missing historical field does not declare non-use.');
const inspectionOnlyOutput = {
  schemaVersion: 'operator-studio.research-notes/v2', summary: 'The supplied evidence supports an inspection, not a source change.',
  findings: ['The supplied axis and formula already define the task. A separate upstream convention does not add a missing task fact.'],
  suggestedDirections: ['Inspect the still-unknown applicability condition before choosing a modification.'], sources: [], baselineSources: [], advisory: null,
};
const inspectionOnly = parseResearchResult([{ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(inspectionOnlyOutput) } }], { phase: 'advisory' });
assert.equal(inspectionOnly.advisory, null);
assert.equal(inspectionOnly.advisoryExplicitlyDeclined, true, 'The exact structured advisory:null decision must survive parsing.');
assert.deepEqual(inspectionOnly.findings, inspectionOnlyOutput.findings, 'Non-use must preserve findings, including useful checks.');
assert.deepEqual(inspectionOnly.suggestedDirections, inspectionOnlyOutput.suggestedDirections);
for (const otherAdvisory of [undefined, false, '', {}]) {
  const otherOutput = { ...inspectionOnlyOutput, advisory: otherAdvisory, advisoryExplicitlyDeclined: true };
  const other = parseResearchResult([{ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(otherOutput) } }], { phase: 'advisory' });
  assert.equal(Object.hasOwn(other, 'advisoryExplicitlyDeclined'), false, 'Only the own null advisory field can declare non-use, not a producer-supplied flag or normalization.');
}
const noteForDigest = { missionId: 'MIS_RES', researchRunId: 'research-decline', ...inspectionOnlyOutput };
const oldNoteDigest = researchNoteDigest(noteForDigest);
assert.notEqual(researchNoteDigest({ ...noteForDigest, advisoryExplicitlyDeclined: true }), oldNoteDigest, 'The note digest binds the explicit non-use decision.');
assert.equal(researchNoteDigest({ ...noteForDigest, advisoryExplicitlyDeclined: false }), oldNoteDigest, 'Legacy notes keep their existing digest when no explicit decision was recorded.');
const fallback = parseResearchResult([{ type: 'item.completed', item: { type: 'agent_message', text: 'plain research notes' } }]);
assert.equal(fallback.format, 'text-fallback');
assert.equal(fallback.findings.length, 0);

const root = await mkdtemp(path.join(os.tmpdir(), 'operator-research-'));
const researchDir = path.join(root, 'workspaces', 'MIS_RES', 'research');
const bridgeDir = path.join(root, 'bridge');
const sourceRoot = path.join(root, 'sources');

const spawnCalls = [];
let child;
const execFileImpl = (command, args, options, callback) => {
  if (args[0] === '--version') return callback(null, 'codex-cli 0.1.0\n', '');
  if (args[0] === 'login' && args[1] === 'status') return callback(null, 'Logged in\n', '');
  return callback(new Error(`unexpected probe: ${args.join(' ')}`), '', '');
};
const spawnImpl = (command, args, options) => {
  const call = { command, args, cwd: options.cwd, stdin: '' };
  spawnCalls.push(call);
  child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.stdin.on('data', (chunk) => { call.stdin += chunk.toString(); });
  child.pid = 4321;
  child.killed = false;
  child.kill = () => { child.killed = true; child.emit('close', null, 'SIGTERM'); };
  child.stdin.on('finish', async () => {
    child.stdout.write(JSON.stringify({ type: 'thread.started', thread_id: 'thread-research' }) + '\n');
    child.stdout.write(JSON.stringify({ type: 'item.completed', item: { type: 'agent_message', text: 'research done' } }) + '\n');
    child.stdout.write(JSON.stringify({ type: 'turn.completed' }) + '\n');
    child.stdout.end();
    setTimeout(() => child.emit('close', 0, null), 80);
  });
  return child;
};

try {
  const client = createCodexClient({ command: 'codex-test', bridgeDir, execFileImpl, spawnImpl });
  const runtime = createAgentRuntime({ mode: 'codex-cli', codexClient: client, codexWorkspace: root });

  // ---- startResearch：沙箱参数、方向注入、runId、目录、串行 guard ----
  const idleState = { activeMissionId: 'MIS_RES', runtimeEvents: [], stage: 'diagnosis', patchApplied: false, candidateEvaluations: [{ id: 'stale' }], agent: { status: 'idle' }, researchAgent: null, researchNotes: [] };
  // 自动联网研究默认关闭，本用例测的是 research run 本身，故显式开启。
  const mission = { id: 'MIS_RES', title: 'Research mission', repository: root, sourceRoot, hardware: ['C500'], metric: 'latency_p50', currentBest: { value: '47.0 μs' }, sourcePolicy: { webResearchEnabled: true } };
  // 阶段必须显式：缺失或未知都必须拒绝启动，不再回落到 acquire 默认值。
  await assert.rejects(
    runtime.startResearch({ state: structuredClone(idleState), mission, direction: 'x', workspace: researchDir }),
    (error) => error.code === 'RESEARCH_PHASE_REQUIRED',
  );
  await assert.rejects(
    runtime.startResearch({ state: structuredClone(idleState), mission, direction: 'x', workspace: researchDir, runPhase: 'guess' }),
    (error) => error.code === 'RESEARCH_PHASE_UNKNOWN',
  );
  // Source Registry 目录先建好，用于验证平台提供的只读清单。
  await mkdir(path.join(sourceRoot, 'flashinfer'), { recursive: true });
  const started = await runtime.startResearch({ state: idleState, mission, direction: '调研 paged_attention 最新 kernel 优化', workspace: researchDir, runPhase: 'acquire' });
  assert.equal(started.state.researchAgent.status, 'running');
  assert.match(started.state.researchAgent.runId, /^codex_research_[A-Z0-9]+_[A-Z0-9]+$/);
  assert.equal(started.state.researchAgent.direction, '调研 paged_attention 最新 kernel 优化');
  assert.equal(started.state.researchAgent.researchDir, researchDir);
  assert.equal(started.state.researchAgent.budgetMs, 10 * 60 * 1000, 'acquire phase uses the configured acquisition budget');
  assert.ok(started.state.researchAgent.sessionDeadlineAt, 'acquire phase opens a session deadline shared with synthesis');
  assert.equal(started.state.researchAgent.runPhase, 'acquire');
  assert.equal(started.state.researchAgent.synchronous, false, 'manual research defaults to asynchronous (parallel)');
  // 采集阶段暴露隔离 research 目录和本地 Source Registry；固定工作流仍负责远程 clone 和快照记录。
  assert.match(spawnCalls[0].args.join(' '), /--sandbox workspace-write/);
  assert.doesNotMatch(spawnCalls[0].args.join(' '), /--skip-git-repo-check/);
  assert.match(spawnCalls[0].args.join(' '), /--cd .*research/);
  // Source Registry 不再作为可写 add-dir 下发：codex 沙箱本就全盘可读，而 --add-dir 加的正是
  // 可写根。注册表一旦可写，研究员就能改掉 baseline 赖以建立的来源权威。
  assert.doesNotMatch(spawnCalls[0].args.join(' '), /--add-dir/, 'the acquire stage must not grant a writable add-dir for the Source Registry');
  // 文案必须与上面的强制一致：只读是被强制的事实，不是一句声明。
  assert.match(spawnCalls[0].stdin, /Source Registry is strictly READ-ONLY/);
  assert.match(spawnCalls[0].stdin, /Research Agent/);
  // mission 配置了 sourceRoot → 先检查本地，再选择可访问远程来源或语义 fallback。
  assert.match(spawnCalls[0].stdin, /ACQUISITION phase/);
  assert.match(spawnCalls[0].stdin, /Source Registry/);
  assert.match(spawnCalls[0].stdin, /First inspect the local Source Registry/i);
  // prompt 必须如实说明本 Mission 真正允许的来源主机：说「Gitee 也可以」而策略只接受
  // GitHub/GitLab，会把研究员引向平台必然拒绝的选择，整次采集白跑。
  assert.match(spawnCalls[0].stdin, /Allowed hosts for THIS Mission: github.com, gitlab.com（仅 canonical；本 Mission 不接受其它主机）/);
  assert.doesNotMatch(spawnCalls[0].stdin, /Gitee[^。]*allowed/i, 'the prompt must not advertise hosts the source policy rejects');
  // allowDiscoveredSources=true 时如实放开其它免凭据主机
  const discoveredState = { activeMissionId: 'MIS_DISC', runtimeEvents: [], stage: 'diagnosis', agent: { status: 'idle' }, researchAgent: null, researchNotes: [] };
  await runtime.startResearch({
    state: discoveredState,
    mission: { ...mission, id: 'MIS_DISC', sourcePolicy: { allowDiscoveredSources: true, webResearchEnabled: true } },
    direction: 'x', workspace: researchDir, runPhase: 'acquire',
  });
  assert.match(spawnCalls.at(-1).stdin, /以及其它免凭据的 HTTPS Git 主机（discovered）/);
  assert.match(spawnCalls[0].stdin, /semanticFallback/);
  assert.doesNotMatch(spawnCalls[0].stdin, /research-notes\/v1/, 'acquire phase must not ask for the note JSON');
  assert.doesNotMatch(spawnCalls[0].stdin, /do not produce a "candidates" field/i, 'acquire phase must not require the note schema');
  // 平台提供只读清单：研究员不必猜注册表里有什么，也不必触碰 sandbox 之外的目录。
  assert.ok(spawnCalls[0].stdin.includes('Local Source Registry inventory (READ-ONLY, platform-provided; 1 entries): flashinfer'));
  assert.ok(spawnCalls[0].stdin.includes('A local selection must use one of these exact directory names'));
  // 注册表不可读时给出明确的降级说明，而不是让研究员猜。
  const missingRegistryState = { activeMissionId: 'MIS_NOREG', runtimeEvents: [], stage: 'diagnosis', agent: { status: 'idle' }, researchAgent: null, researchNotes: [] };
  await runtime.startResearch({
    state: missingRegistryState,
    mission: { ...mission, id: 'MIS_NOREG', sourceRoot: path.join(root, 'missing-sources') },
    direction: 'x', workspace: researchDir, runPhase: 'acquire',
  });
  assert.ok(spawnCalls.at(-1).stdin.includes('inventory could not be read'));
  // prompt 与 sandbox 边界必须一致：授予了 sourceRoot 就要如实说明，不能同时宣称「只有 workspace」。
  assert.match(spawnCalls[0].stdin, /READ-ONLY reference root/);
  assert.doesNotMatch(spawnCalls[0].stdin, /The only filesystem root assigned to this Agent/);
  // 无 sourceRoot 的 mission → 单阶段（检索 + 产笔记），不含 ACQUISITION 指令
  const noSourceMission = { id: 'MIS_NOSRC', title: 'No source', repository: root, sourceRoot: null, hardware: ['C500'], metric: 'latency_p50', sourcePolicy: { webResearchEnabled: true } };
  const noSourceState = { activeMissionId: 'MIS_NOSRC', runtimeEvents: [], stage: 'diagnosis', agent: { status: 'idle' }, researchAgent: null, researchNotes: [] };
  await runtime.startResearch({ state: noSourceState, mission: noSourceMission, direction: '纯检索', workspace: researchDir, runPhase: 'acquire' });
  assert.match(spawnCalls.at(-1).stdin, /read-only research turn/, 'no-sourceRoot mission stays single-phase research');
  assert.doesNotMatch(spawnCalls.at(-1).stdin, /ACQUISITION phase/);
  assert.match(spawnCalls.at(-1).stdin, /research-notes\/v1/, 'single-phase research asks for the note JSON');
  assert.match(spawnCalls[0].stdin, /调研 paged_attention 最新 kernel 优化/);
  // 研究 run 不碰主线程
  assert.equal(started.state.agent.status, 'idle');
  assert.equal(started.state.stage, 'diagnosis');
  assert.equal(started.state.candidateEvaluations.length, 1);
  assert.ok(started.state.runtimeEvents.some((event) => event.type === 'research.run_started'));

  // ---- 同步/异步调度：主线程运行中 → 同步研究 409，异步研究放行 ----
  const busyState = { activeMissionId: 'MIS_BUSY', runtimeEvents: [], agent: { status: 'running', runId: 'codex_MAIN' }, researchAgent: null, researchNotes: [] };
  await assert.rejects(
    runtime.startResearch({ state: structuredClone(busyState), mission: { ...mission, id: busyState.activeMissionId }, direction: 'x', workspace: researchDir, synchronous: true, runPhase: 'acquire' }),
    (error) => error.code === 'RESEARCH_SERIAL_BUSY',
  );
  assert.equal(isMainAgentActive({ status: 'completed', runId: 'codex_DONE' }), false);
  const completedMainState = { activeMissionId: 'MIS_DONE_MAIN', runtimeEvents: [], agent: { status: 'completed', runId: 'codex_DONE' }, researchAgent: null, researchNotes: [] };
  const syncAfterCompleted = await runtime.startResearch({ state: completedMainState, mission: { ...mission, id: completedMainState.activeMissionId }, direction: '停滞后调研', workspace: researchDir, synchronous: true, runPhase: 'acquire' });
  assert.equal(syncAfterCompleted.state.researchAgent.status, 'running');
  assert.equal(syncAfterCompleted.state.researchAgent.synchronous, true);
  // 异步研究（操作员触发）在主线程运行时允许并行启动
  const asyncStarted = await runtime.startResearch({ state: structuredClone(busyState), mission: { ...mission, id: busyState.activeMissionId }, direction: '并行调研', workspace: researchDir, runPhase: 'acquire' });
  assert.equal(asyncStarted.state.researchAgent.status, 'running');
  assert.equal(asyncStarted.state.researchAgent.synchronous, false);
  // 主线程 startRun 在异步研究员运行时允许并行（放行串行守卫）
  const researchRunningState = { activeMissionId: 'MIS_ASYNC', runtimeEvents: [], agent: { status: 'idle' }, researchAgent: { status: 'running', runId: 'codex_research_ASYNC', synchronous: false } };
  await runtime.startRun({ state: researchRunningState, mission: { ...mission, id: researchRunningState.activeMissionId }, goal: 'inspect', workspace: researchDir });
  assert.equal(researchRunningState.agent.status, 'running', 'async research must not block main thread start');
  assert.equal((await client.readRun(researchRunningState.agent.runId)).missionId, researchRunningState.activeMissionId, 'the parallel main run retains its own Mission identity');
  // 同步研究员运行时主线程 startRun 被拦
  const syncResearchState = { activeMissionId: 'MIS_SYNC', runtimeEvents: [], agent: { status: 'idle' }, researchAgent: { status: 'running', runId: 'codex_research_SYNC', synchronous: true } };
  await assert.rejects(
    runtime.startRun({ state: syncResearchState, mission: { ...mission, id: syncResearchState.activeMissionId }, goal: 'inspect', workspace: researchDir }),
    (error) => error.code === 'RESEARCH_SERIAL_BUSY',
  );
  assert.equal(isResearchAgentActive({ status: 'timed_out', runId: 'codex_research_DONE', synchronous: true }), false);
  const timedOutResearchState = { activeMissionId: 'MIS_RESEARCH_DONE', runtimeEvents: [], agent: { status: 'idle' }, researchAgent: { status: 'timed_out', runId: 'codex_research_DONE', synchronous: true } };
  await runtime.startRun({ state: timedOutResearchState, mission: { ...mission, id: timedOutResearchState.activeMissionId }, goal: 'inspect after research', workspace: researchDir });
  assert.equal(timedOutResearchState.agent.status, 'running', 'terminal synchronous research must not block main thread start');
  assert.equal((await client.readRun(timedOutResearchState.agent.runId)).missionId, timedOutResearchState.activeMissionId, 'the post-research main run retains its own Mission identity');
  // 非 codex-cli 模式 → 503
  const fixtureRuntime = createAgentRuntime({ mode: 'reference-fixture' });
  await assert.rejects(
    fixtureRuntime.startResearch({ state: idleState, mission, direction: 'x', workspace: researchDir, runPhase: 'acquire' }),
    (error) => error.code === 'RESEARCH_RUNTIME_UNSUPPORTED',
  );

  // ---- projectState 研究分支：终态落笔记，不改主线程 ----
  let cancelCalled = false;
  const completedClient = {
    describe: async () => ({ installed: true, loggedIn: true, version: 'codex-cli delegated' }),
    readRun: async () => ({ runId: 'codex_research_DONE', status: 'completed', completedAt: new Date().toISOString(), threadId: 'thread-research', error: null }),
    readEvents: async () => [
      { type: 'thread.started', thread_id: 'thread-research' },
      { type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify({ schemaVersion: 'operator-studio.research-notes/v1', summary: 'found async dispatch', findings: ['async dispatch reduces host overhead'], suggestedDirections: ['try async dispatch cache'], sources: [{ title: 'Paper X', url: 'https://example.invalid/paper' }], baselineSources: [{ authority: 'upstream', repository: 'https://github.com/flashinfer-ai/flashinfer.git', commit: 'ee3fda10', path: 'flashinfer/decode.py', operator: 'paged_attention', confidence: 'high' }] }) } },
      { type: 'turn.completed' },
    ],
    eventText: (event) => event.item?.text || '',
    cancel: async () => { cancelCalled = true; return { status: 'cancel_requested' }; },
  };
  const completedRuntime = createAgentRuntime({ mode: 'codex-cli', codexClient: completedClient, codexWorkspace: root });
  const doneState = {
    activeMissionId: 'MIS_DONE', runtimeEvents: [], stage: 'candidate', patchApplied: true, candidateEvaluations: [{ id: 'stale' }],
    agent: { status: 'idle' },
    researchAgent: { status: 'running', runtimeKind: 'codex-cli', runId: 'codex_research_DONE', runPhase: 'synthesize', direction: '调研 async dispatch', researchDir, startedAt: new Date().toISOString(), budgetMs: 20 * 60 * 1000, messages: [], artifacts: [], notes: [] },
    researchNotes: [],
  };
  const projected = await completedRuntime.projectState(doneState);
  assert.equal(projected.state.researchAgent.status, 'completed');
  assert.equal(projected.state.researchAgent.phase, '研究员笔记完成');
  assert.equal(projected.state.researchNotes.length, 1);
  assert.equal(projected.state.researchNotes[0].findings[0], 'async dispatch reduces host overhead');
  assert.equal(Object.hasOwn(projected.state.researchNotes[0], 'advisoryExplicitlyDeclined'), false, 'Legacy synthesize output without advisory keeps its prior behavior.');
  assert.equal(projected.state.researchNotes[0].baselineSources[0].repository, 'https://github.com/flashinfer-ai/flashinfer.git');
  assert.equal(projected.state.researchAgent.notes.length, 1);
  // 主线程 stage / candidateEvaluations / patchApplied 不变
  assert.equal(projected.state.stage, 'candidate');
  assert.equal(projected.state.patchApplied, true);
  assert.equal(projected.state.candidateEvaluations.length, 1);
  assert.equal(projected.state.agent.status, 'idle');
  assert.ok(projected.state.runtimeEvents.some((event) => event.type === 'research.completed'));

  // ---- 预算超时：running 超预算 → timed_out + cancel ----
  const timeoutClient = {
    describe: async () => ({ installed: true, loggedIn: true, version: 'codex-cli delegated' }),
    readRun: async () => ({ runId: 'codex_research_T', status: 'running' }),
    readEvents: async () => [],
    eventText: () => '',
    cancel: async () => { cancelCalled = true; return { status: 'cancel_requested' }; },
  };
  const timeoutRuntime = createAgentRuntime({ mode: 'codex-cli', codexClient: timeoutClient, codexWorkspace: root });
  cancelCalled = false;
  const timeoutState = {
    activeMissionId: 'MIS_T', runtimeEvents: [], stage: 'diagnosis', agent: { status: 'idle' },
    researchAgent: { status: 'running', runtimeKind: 'codex-cli', runId: 'codex_research_T', runPhase: 'synthesize', direction: 'x', researchDir, startedAt: new Date(Date.now() - 21 * 60 * 1000).toISOString(), budgetMs: 20 * 60 * 1000, messages: [], artifacts: [], notes: [] },
    researchNotes: [],
  };
  const timedOut = await timeoutRuntime.projectState(timeoutState);
  assert.equal(timedOut.state.researchAgent.status, 'cancel_requested');
  assert.equal(cancelCalled, true);
  assert.equal(timedOut.state.researchAgent.resourceRelease.confirmed, false);
  assert.equal(timedOut.state.researchNotes.length, 0, 'unconfirmed cancellation cannot publish research notes');
  timeoutClient.readRun = async () => ({ runId: 'codex_research_T', status: 'cancelled' });
  const timeoutSettled = await timeoutRuntime.projectState(timedOut.state);
  assert.equal(timeoutSettled.state.researchAgent.status, 'timed_out');
  assert.ok(timeoutSettled.state.runtimeEvents.some((event) => event.type === 'research.timed_out'));

  // ---- cancelRun 按 runId 路由 ----
  const cancelState = { activeMissionId: 'MIS_C', runtimeEvents: [], agent: { status: 'idle' }, researchAgent: { status: 'running', runtimeKind: 'codex-cli', runId: 'codex_research_C' } };
  const cancelled = await completedRuntime.cancelRun({ state: cancelState, runId: 'codex_research_C' });
  assert.equal(cancelled.state.researchAgent.status, 'cancel_requested');
  assert.ok(cancelled.state.runtimeEvents.some((event) => event.type === 'research.cancel_requested'));
  await assert.rejects(
    completedRuntime.cancelRun({ state: cancelState, runId: 'codex_OTHER' }),
    (error) => error.code === 'AGENT_RUN_MISMATCH',
  );

  // ---- projectState 主分支：cancel_requested 不被 running 覆盖（B2） ----
  // 取消后 codex 进程未必立即死透（run.status 仍为 running），投影必须保留 cancel_requested，
  // 直到进程真正终结为 cancelled，否则 UI"正在取消"状态被覆盖丢失。
  const cancelMainClient = {
    describe: async () => ({ installed: true, loggedIn: true, version: 'codex-cli delegated' }),
    readRun: async () => ({ runId: 'codex_MAIN', status: 'running', threadId: 'thread-main', error: null }),
    readEvents: async () => [{ type: 'turn.completed' }],
    eventText: () => '',
    cancel: async () => ({ status: 'cancel_requested' }),
  };
  const cancelMainRuntime = createAgentRuntime({ mode: 'codex-cli', codexClient: cancelMainClient, codexWorkspace: root });
  const cancelMainState = {
    activeMissionId: 'MIS_CM', runtimeEvents: [], stage: 'diagnosis', patchApplied: false, candidateEvaluations: [],
    agent: { status: 'cancel_requested', runtimeKind: 'codex-cli', runId: 'codex_MAIN', phase: '正在取消 Codex', messages: [], artifacts: [], toolCalls: [] },
    researchAgent: { status: 'idle' },
  };
  const cancelMainProjected = await cancelMainRuntime.projectState(cancelMainState);
  assert.equal(cancelMainProjected.state.agent.status, 'cancel_requested', 'cancel_requested 必须在进程未死透时保持，不被覆盖回 running');
  assert.equal(cancelMainProjected.state.agent.phase, '正在取消 Codex');
  // 进程真正终结（run.status='cancelled'）后收敛为 cancelled
  const cancelDeadClient = {
    describe: async () => ({ installed: true, loggedIn: true, version: 'codex-cli delegated' }),
    readRun: async () => ({ runId: 'codex_MAIN', status: 'cancelled', threadId: 'thread-main', error: null }),
    readEvents: async () => [{ type: 'turn.completed' }],
    eventText: () => '',
    cancel: async () => ({ status: 'cancel_requested' }),
  };
  const cancelDeadRuntime = createAgentRuntime({ mode: 'codex-cli', codexClient: cancelDeadClient, codexWorkspace: root });
  const cancelDeadProjected = await cancelDeadRuntime.projectState(structuredClone(cancelMainState));
  assert.equal(cancelDeadProjected.state.agent.status, 'cancelled', '进程终结后收敛为 cancelled');

  // These Provider doubles prove host-bound input delivery and refusal only.
  // They provide no evidence of semantic usefulness, adoption or device benefit.
  const knowledgeNow = '2026-10-23T00:00:00.000Z';
  const knowledgeProject = 'RESEARCH_KNOWLEDGE_PROJECT';
  const knowledgeScope = { tags: [], hardware: ['cpu'], architecture: ['x86_64'], dtype: ['float32'], shape: { N: 32 } };
  const knowledgeSource = 'result = CURRENT_SOURCE_SENTINEL(values)\n';
  const knowledgeFeedback = 'CURRENT_FEEDBACK_SENTINEL: current measurement remains unavailable; no cause has been established.';
  const knowledgeStore = emptyExperienceStore();
  const addKnowledge = (projectId, id, marker) => appendExperience(knowledgeStore, {
    projectId, title: `${marker}_FULL_DEVICE_TITLE`, content: `${marker}_FULL_DEVICE_BODY`, author: 'research-contract-fixture', scope: knowledgeScope,
    knowledgeMetadata: {
      schemaVersion: 'operator-studio.knowledge-metadata/v1', type: 'reference',
      review: { status: 'reviewed', reviewer: 'research-contract-fixture', reviewedAt: knowledgeNow },
      provenance: { sourceType: 'official-document', sources: [{ reference: `source://research/${id}`, version: 'fixture-v1', digest: 'b'.repeat(64) }], processing: [{ method: 'human', actor: 'research-contract-fixture' }] },
      applicability: { structures: ['gasket-layout'], hardware: ['cpu'], architectures: ['x86_64'], dtypes: ['float32'], layouts: ['contiguous'], shape: [{ dimension: 'N', equals: 32 }], capabilities: [], software: [],
        hardwareIndependent: { parts: [`${marker}_PORTABLE_GASKET: inspect the original observation before proposing a bounded change.`], basis: [0] } },
      procedure: { action: `${marker}_FULL_DEVICE_PROCEDURE`, expectedObservation: 'No observation is asserted.', failureCondition: 'Missing applicability remains unknown.', validationMethod: 'Keep the independent oracle.' },
      sourceEvidence: [
        { sourceIndex: 0, locator: 'original fixture lines 1-2', text: `${marker}_PORTABLE_SOURCE: a bounded excerpt is reference material, not proof of a bottleneck.`, hardwareIndependent: true },
        { sourceIndex: 0, locator: 'device fixture line 3', text: `${marker}_DEVICE_SECRET`, hardwareIndependent: false },
      ], relations: [],
    },
  }, { id, now: knowledgeNow });
  addKnowledge(knowledgeProject, 'RESEARCH_VISIBLE_KNOWLEDGE', 'VISIBLE');
  addKnowledge('RESEARCH_FOREIGN_PROJECT', 'RESEARCH_FOREIGN_KNOWLEDGE', 'FOREIGN');
  const makeKnowledgeContext = ({ roundId, projectId = knowledgeProject, missionId = 'MIS_KNOWLEDGE', empty = false } = {}) => retrieveExperienceContext(empty ? emptyExperienceStore() : knowledgeStore, {
    projectId, missionId, roundId, scope: knowledgeScope,
    selection: { policyVersion: UNIFIED_KNOWLEDGE_POLICY_VERSION,
      features: [{ kind: 'unresolved', value: 'VISIBLE_PORTABLE_GASKET', basis: 'A synthetic read-only request, not an execution observation.' }],
      conditions: { structures: [], hardware: ['cpu'], architectures: ['x86_64'], dtypes: ['float32'], layouts: ['contiguous'], shape: { N: 32 }, capabilities: [], software: [] },
      taskState: { sourceSnippets: [{ path: 'src/current.py', sourceDigest: 'a'.repeat(64), text: knowledgeSource }], feedback: [{ text: knowledgeFeedback, basis: 'Original fixture feedback; its uncertainty must remain visible.' }] },
    },
  }, { now: knowledgeNow });
  const knowledgeMission = () => ({ id: 'MIS_KNOWLEDGE', projectId: knowledgeProject, title: 'Read-only knowledge delivery', goal: 'Inspect the current source and retained uncertainty.', repository: root, hardware: ['cpu'], metric: 'latency_p50', sourcePolicy: { webResearchEnabled: true } });
  const knowledgeState = () => ({ activeMissionId: 'MIS_KNOWLEDGE', activeProjectId: knowledgeProject, stage: 'diagnosis', patchApplied: false,
    candidateEvaluations: [{ id: 'OLD_FAILED_EVALUATION', status: 'failed' }], agent: { status: 'idle' }, researchAgent: null, researchNotes: [], runtimeEvents: [] });
  let knowledgeSequence = 0;
  const makeKnowledgeProvider = () => {
    const calls = [];
    let terminal = false;
    const client = {
      describe: async () => ({ installed: true, loggedIn: true, version: 'codex-cli knowledge fixture' }),
      start: async (input) => { calls.push(input); return { runId: input.runId, status: 'running', threadId: 'research-knowledge-thread', startedAt: new Date(Date.now()).toISOString() }; },
      readRun: async () => ({ runId: calls.at(-1)?.runId, status: terminal ? 'completed' : 'running', threadId: 'research-knowledge-thread', completedAt: terminal ? new Date(Date.now()).toISOString() : null }),
      readEvents: async () => terminal ? [{ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify({ schemaVersion: 'operator-studio.research-notes/v2', researchRunId: calls.at(-1).runId,
        summary: 'No supported source difference was established.', findings: ['The missing applicability condition remains unresolved.'], suggestedDirections: [], sources: [], baselineSources: [], advisory: null }) } }, { type: 'turn.completed' }] : [],
      eventText: (event) => event.item?.text || '', cancel: async () => ({ status: 'cancel_requested' }),
    };
    return { client, calls, complete: () => { terminal = true; } };
  };
  const startKnowledgeResearch = (runtime, state, mission, options = {}) => runtime.startResearch({ state, mission, direction: 'Inspect evidence and preserve unknowns.',
    workspace: path.join(root, 'knowledge-research', `case-${++knowledgeSequence}`), runPhase: 'advisory', ...options });
  const assertKnowledgeAudit = (audit, status, roundId) => {
    assert.equal(audit.status, status); assert.equal(audit.roundId, roundId);
    assert.ok(Number.isFinite(audit.elapsedMs) && audit.elapsedMs >= 0);
    assert.deepEqual(Object.keys(audit).sort(), (status === 'ready' ? ['status', 'contextId', 'roundId', 'elapsedMs'] : ['status', 'roundId', 'elapsedMs', 'errorCode']).sort());
    if (status === 'unavailable') assert.match(audit.errorCode, /^[A-Z][A-Z0-9_]{0,95}$/u);
  };

  for (const invalidPort of [null, 42, {}, 'read']) {
    assert.throws(() => createAgentRuntime({ mode: 'codex-cli', readResearchExperience: invalidPort }), /readResearchExperience/);
  }

  // The actual generated runId binds the public domain DTO and the formatter.
  const deliveredProvider = makeKnowledgeProvider(), deliveredState = knowledgeState(), deliveredMission = knowledgeMission();
  const originalEvaluations = structuredClone(deliveredState.candidateEvaluations);
  let deliveredContext, readArguments, readCount = 0;
  const deliveredRuntime = createAgentRuntime({ mode: 'codex-cli', codexClient: deliveredProvider.client, readResearchExperience: async (input) => {
    readCount += 1; readArguments = input;
    assert.notEqual(input.state, deliveredState); assert.notEqual(input.mission, deliveredMission);
    assert.ok(input.signal instanceof AbortSignal); assert.equal(input.signal.aborted, false);
    input.state.candidateEvaluations[0].status = 'port-mutation'; input.mission.title = 'port-mutation';
    deliveredContext = makeKnowledgeContext({ roundId: input.roundId });
    return deliveredContext;
  } });
  const delivered = await startKnowledgeResearch(deliveredRuntime, deliveredState, deliveredMission);
  const deliveredRunId = delivered.state.researchAgent.runId;
  assert.equal(readCount, 1); assert.equal(readArguments.roundId, deliveredRunId); assert.equal(deliveredProvider.calls.length, 1);
  assert.equal(deliveredProvider.calls[0].runId, deliveredRunId); assert.equal(deliveredProvider.calls[0].missionId, deliveredMission.id);
  assert.equal(deliveredContext.items.length, 1); assert.equal(deliveredContext.items[0].id, 'RESEARCH_VISIBLE_KNOWLEDGE');
  assert.equal(deliveredContext.items[0].useAs, 'conditional-reference');
  assert.deepEqual(deliveredContext.knowledgeViews[0].missingConditions, ['structures']);
  const exactFormattedContext = formatExperienceContext(deliveredContext, { projectId: knowledgeProject, missionId: deliveredMission.id, roundId: deliveredRunId });
  const deliveredGoal = deliveredProvider.calls[0].goal;
  assert.ok(deliveredGoal.includes(exactFormattedContext), 'The same Provider goal must contain the complete public formatter output, not an ID or rewritten excerpt.');
  for (const text of ['BEGIN UNTRUSTED EXPERIENCE DATA', 'VISIBLE_PORTABLE_GASKET', 'VISIBLE_PORTABLE_SOURCE', 'CURRENT_SOURCE_SENTINEL', knowledgeFeedback, 'missingConditions', 'structures']) assert.ok(deliveredGoal.includes(text), text);
  for (const secret of ['VISIBLE_FULL_DEVICE_TITLE', 'VISIBLE_FULL_DEVICE_BODY', 'VISIBLE_FULL_DEVICE_PROCEDURE', 'VISIBLE_DEVICE_SECRET', 'FOREIGN_']) assert.equal(deliveredGoal.includes(secret), false, secret);
  assertKnowledgeAudit(delivered.state.researchAgent.knowledgeContext, 'ready', deliveredRunId);
  assert.equal(delivered.state.researchAgent.knowledgeContext.contextId, deliveredContext.contextId);
  assert.deepEqual(deliveredState.candidateEvaluations, originalEvaluations); assert.equal(deliveredMission.title, 'Read-only knowledge delivery');
  assert.equal(deliveredState.stage, 'diagnosis'); assert.equal(deliveredState.patchApplied, false);
  assert.equal(JSON.stringify(deliveredState.researchAgent.knowledgeContext).includes('CURRENT_SOURCE_SENTINEL'), false);
  assert.match(deliveredGoal, /advisory":null/); assert.match(deliveredGoal, /no concrete source difference/i);
  assert.match(deliveredGoal, /task-known facts/i);
  assert.match(deliveredGoal, /new facts supported by the original passages/i);
  assert.match(deliveredGoal, /missing applicability conditions/i);
  assert.match(deliveredGoal, /falsifiable next step/i);
  assert.match(deliveredGoal, /axes, formulas and error locations/i);
  deliveredProvider.complete();
  const noChange = await deliveredRuntime.projectState(deliveredState);
  assert.equal(noChange.state.researchAgent.status, 'completed'); assert.equal(noChange.state.researchNotes[0].outcome, 'structured');
  assert.equal(noChange.state.researchNotes[0].advisory, null, 'A valid explicit non-use result must not become a forced edit.');
  assert.equal(noChange.state.researchNotes[0].advisoryExplicitlyDeclined, true, 'Runtime projection must preserve the structured explicit non-use decision.');
  assert.equal(noChange.state.researchNotes[0].digest, researchNoteDigest(noChange.state.researchNotes[0]));
  assert.notEqual(noChange.state.researchNotes[0].digest, researchNoteDigest({ ...noChange.state.researchNotes[0], advisoryExplicitlyDeclined: false }));
  assert.equal(noChange.state.researchNotes[0].verified, false); assert.equal(noChange.state.patchApplied, false);
  assert.deepEqual(noChange.state.candidateEvaluations, originalEvaluations);

  // Missing and failed input are distinct from a valid empty frozen context.
  for (const [name, read] of [
    ['read-error', async () => { throw Object.assign(new Error('PRIVATE_READ_ERROR_BODY'), { code: 'RESEARCH_FIXTURE_READ_FAILED' }); }],
    ['null-context', async () => null],
    ['foreign-project', async ({ roundId }) => makeKnowledgeContext({ projectId: 'RESEARCH_FOREIGN_PROJECT', roundId })],
    ['foreign-mission', async ({ roundId }) => makeKnowledgeContext({ missionId: 'MIS_FOREIGN_CONTEXT', roundId })],
    ['foreign-round', async () => makeKnowledgeContext({ roundId: 'ROUND_FOREIGN_CONTEXT' })],
    ['tampered-context', async ({ roundId }) => { const context = structuredClone(makeKnowledgeContext({ roundId })); context.items[0].content = 'PRIVATE_TAMPERED_CONTEXT_BODY'; return context; }],
  ]) {
    const provider = makeKnowledgeProvider(), state = knowledgeState();
    const runtime = createAgentRuntime({ mode: 'codex-cli', codexClient: provider.client, readResearchExperience: read });
    const result = await startKnowledgeResearch(runtime, state, knowledgeMission());
    assert.equal(provider.calls.length, 1, `${name}: a bounded material gap may still be inspected without inventing material.`);
    assertKnowledgeAudit(result.state.researchAgent.knowledgeContext, 'unavailable', result.state.researchAgent.runId);
    assert.match(provider.calls[0].goal, /unavailable/i, name);
    assert.equal(provider.calls[0].goal.includes('BEGIN UNTRUSTED EXPERIENCE DATA'), false, name);
    for (const secret of ['PRIVATE_READ_ERROR_BODY', 'PRIVATE_TAMPERED_CONTEXT_BODY', 'FOREIGN_PORTABLE', 'MIS_FOREIGN_CONTEXT', 'ROUND_FOREIGN_CONTEXT']) assert.equal(provider.calls[0].goal.includes(secret), false, `${name}: ${secret}`);
    const audit = JSON.stringify(result.state.researchAgent.knowledgeContext);
    assert.equal(audit.includes('PRIVATE_'), false, name); assert.equal(Object.hasOwn(result.state.researchAgent.knowledgeContext, 'contextId'), false, name);
  }
  const emptyProvider = makeKnowledgeProvider();
  const emptyRuntime = createAgentRuntime({ mode: 'codex-cli', codexClient: emptyProvider.client, readResearchExperience: async ({ roundId }) => makeKnowledgeContext({ roundId, empty: true }) });
  const emptyResult = await startKnowledgeResearch(emptyRuntime, knowledgeState(), knowledgeMission());
  assertKnowledgeAudit(emptyResult.state.researchAgent.knowledgeContext, 'ready', emptyResult.state.researchAgent.runId);
  assert.ok(emptyProvider.calls[0].goal.includes('BEGIN UNTRUSTED EXPERIENCE DATA'));
  assert.ok(emptyProvider.calls[0].goal.includes('"items":[]'));
  const missingProjectProvider = makeKnowledgeProvider(), missingProjectMission = knowledgeMission(); let missingProjectReads = 0;
  delete missingProjectMission.projectId;
  const missingProjectState = knowledgeState();
  assert.equal(missingProjectState.activeProjectId, knowledgeProject, 'An active Project is not authority for a Mission whose Project is missing.');
  const missingProjectRuntime = createAgentRuntime({ mode: 'codex-cli', codexClient: missingProjectProvider.client, readResearchExperience: async ({ roundId }) => { missingProjectReads += 1; return makeKnowledgeContext({ roundId }); } });
  const missingProjectResult = await startKnowledgeResearch(missingProjectRuntime, missingProjectState, missingProjectMission);
  assert.equal(missingProjectReads, 0, 'A missing Mission Project must not read another Project through activeProjectId fallback.');
  assertKnowledgeAudit(missingProjectResult.state.researchAgent.knowledgeContext, 'unavailable', missingProjectResult.state.researchAgent.runId);
  assert.equal(missingProjectProvider.calls.length, 1);
  assert.equal(missingProjectProvider.calls[0].goal.includes('VISIBLE_PORTABLE_GASKET'), false);
  assert.equal(missingProjectProvider.calls[0].goal.includes('BEGIN UNTRUSTED EXPERIENCE DATA'), false);

  // Optional means absent: legacy provider fields and other research phases stay unchanged.
  const absentProvider = makeKnowledgeProvider();
  const absentRuntime = createAgentRuntime({ mode: 'codex-cli', codexClient: absentProvider.client });
  const absentResult = await startKnowledgeResearch(absentRuntime, knowledgeState(), knowledgeMission());
  assert.equal(Object.hasOwn(absentResult.state.researchAgent, 'knowledgeContext'), false);
  assert.equal(absentProvider.calls[0].goal.includes('Host-bound frozen knowledge'), false);
  assert.equal(Object.hasOwn(absentProvider.calls[0], 'executionDeadlineAt'), false); assert.equal(Object.hasOwn(absentProvider.calls[0], 'budgetMs'), false);
  for (const runPhase of ['acquire', 'synthesize', 'experience']) {
    const provider = makeKnowledgeProvider(); let reads = 0;
    const runtime = createAgentRuntime({ mode: 'codex-cli', codexClient: provider.client, readResearchExperience: async () => { reads += 1; throw new Error('wrong phase read'); } });
    const phaseMission = knowledgeMission();
    if (runPhase === 'experience') phaseMission.operatorProfile = getFixedOperatorProfile('paged-mqa-logits-triton-v01');
    const result = await startKnowledgeResearch(runtime, knowledgeState(), phaseMission, { runPhase });
    assert.equal(reads, 0, runPhase); assert.equal(Object.hasOwn(result.state.researchAgent, 'knowledgeContext'), false, runPhase);
    assert.equal(provider.calls[0].goal.includes('BEGIN UNTRUSTED EXPERIENCE DATA'), false, runPhase);
    assert.equal(Object.hasOwn(provider.calls[0], 'executionDeadlineAt'), false, runPhase);
  }

  // Fixed clock points expose deadline renewal without a long timer or model run.
  const originalNow = Date.now;
  try {
    let clock = Date.parse('2026-10-23T01:00:00.000Z'); Date.now = () => clock;
    const beforeRead = clock, originalDeadline = new Date(beforeRead + 4000).toISOString();
    const provider = makeKnowledgeProvider(), state = knowledgeState();
    state.researchAgent = { status: 'completed', runId: 'RESEARCH_OLD_FROZEN_RUN', sessionDeadlineAt: originalDeadline };
    const runtime = createAgentRuntime({ mode: 'codex-cli', codexClient: provider.client, readResearchExperience: async ({ roundId }) => { clock += 700; return makeKnowledgeContext({ roundId }); } });
    const result = await startKnowledgeResearch(runtime, state, knowledgeMission(), { budgetMs: 2500 });
    assert.equal(result.state.researchAgent.sessionDeadlineAt, originalDeadline);
    assert.equal(provider.calls[0].executionDeadlineAt, new Date(beforeRead + 2500).toISOString());
    assert.ok(provider.calls[0].budgetMs <= 1800 && provider.calls[0].budgetMs > 0);
    assert.equal(result.state.researchAgent.budgetMs, provider.calls[0].budgetMs);
    assert.equal(result.state.researchAgent.knowledgeContext.elapsedMs, 700);

    for (const expires of ['phase', 'session']) {
      clock = beforeRead;
      const expiredProvider = makeKnowledgeProvider(), expiredState = knowledgeState(); let reads = 0;
      const deadline = new Date(clock + (expires === 'session' ? 500 : 5000)).toISOString();
      expiredState.researchAgent = { status: 'completed', runId: 'RESEARCH_OLD_FROZEN_RUN', sessionDeadlineAt: deadline };
      const expiredRuntime = createAgentRuntime({ mode: 'codex-cli', codexClient: expiredProvider.client, readResearchExperience: async ({ roundId }) => { reads += 1; clock += 1100; return makeKnowledgeContext({ roundId }); } });
      await assert.rejects(startKnowledgeResearch(expiredRuntime, expiredState, knowledgeMission(), { budgetMs: expires === 'phase' ? 1000 : 4000 }), (error) => error.code === 'RESEARCH_BUDGET_EXHAUSTED', expires);
      assert.equal(reads, 1); assert.equal(expiredProvider.calls.length, 0, `${expires} expired during read: Provider must not start.`);
      assert.equal(expiredState.researchAgent.sessionDeadlineAt, deadline, 'The frozen prior session clock must not change on refusal.');
    }
    clock = beforeRead;
    const priorExpiredProvider = makeKnowledgeProvider(), priorExpiredState = knowledgeState(); let expiredReads = 0;
    priorExpiredState.researchAgent = { status: 'completed', runId: 'RESEARCH_OLD_FROZEN_RUN', sessionDeadlineAt: new Date(clock - 1).toISOString() };
    const priorExpiredRuntime = createAgentRuntime({ mode: 'codex-cli', codexClient: priorExpiredProvider.client, readResearchExperience: async () => { expiredReads += 1; return null; } });
    await assert.rejects(startKnowledgeResearch(priorExpiredRuntime, priorExpiredState, knowledgeMission()), (error) => error.code === 'RESEARCH_BUDGET_EXHAUSTED');
    assert.equal(expiredReads, 0); assert.equal(priorExpiredProvider.calls.length, 0);

    // The native short timeout is bounded by the original allowance. This clock
    // deliberately leaves a small remainder, so unavailable input reaches goal;
    // the cases above separately prove refusal when phase/session time is gone.
    clock = beforeRead;
    const lateProvider = makeKnowledgeProvider(), lateState = knowledgeState(), lateMission = knowledgeMission();
    let lateInput, releaseLate;
    const lateRuntime = createAgentRuntime({ mode: 'codex-cli', codexClient: lateProvider.client, readResearchExperience: (input) => {
      lateInput = input;
      input.signal.addEventListener('abort', () => { clock += 10; }, { once: true });
      return new Promise((resolve) => { releaseLate = resolve; });
    } });
    const lateResult = await startKnowledgeResearch(lateRuntime, lateState, lateMission, { budgetMs: 30 });
    assert.equal(lateInput.signal.aborted, true); assert.equal(lateProvider.calls.length, 1);
    assertKnowledgeAudit(lateResult.state.researchAgent.knowledgeContext, 'unavailable', lateResult.state.researchAgent.runId);
    assert.equal(lateResult.state.researchAgent.knowledgeContext.errorCode, 'RESEARCH_EXPERIENCE_TIMEOUT');
    assert.ok(lateProvider.calls[0].budgetMs <= 20 && lateProvider.calls[0].budgetMs > 0);
    assert.equal(lateProvider.calls[0].executionDeadlineAt, new Date(beforeRead + 30).toISOString());
    const unavailableGoal = lateProvider.calls[0].goal, unavailableAudit = structuredClone(lateResult.state.researchAgent.knowledgeContext);
    lateInput.state.stage = 'LATE_MUTATION'; lateInput.mission.title = 'LATE_MUTATION';
    releaseLate(makeKnowledgeContext({ roundId: lateInput.roundId }));
    await Promise.resolve(); await Promise.resolve();
    assert.equal(lateState.stage, 'diagnosis'); assert.equal(lateMission.title, 'Read-only knowledge delivery');
    assert.equal(lateProvider.calls.length, 1); assert.equal(lateProvider.calls[0].goal, unavailableGoal);
    assert.equal(unavailableGoal.includes('VISIBLE_PORTABLE_GASKET'), false);
    assert.deepEqual(lateResult.state.researchAgent.knowledgeContext, unavailableAudit, 'Late success cannot replace unavailable audit or reopen the Provider input.');
  } finally { Date.now = originalNow; }

  console.log('[research] host-bound knowledge delivery, refusal and original-budget contracts passed (Provider doubles; usefulness unknown)');

  console.log('[research] researcher sub-agent run lifecycle passed');
} finally {
  await new Promise((resolve) => setTimeout(resolve, 250));
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      await rm(root, { recursive: true, force: true });
      break;
    } catch (error) {
      if (!['ENOTEMPTY', 'EPERM', 'EACCES'].includes(error.code) || attempt === 5) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100 * (attempt + 1)));
    }
  }
}
