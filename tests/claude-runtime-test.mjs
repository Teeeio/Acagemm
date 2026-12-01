import assert from 'node:assert/strict';
import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { mkdir, mkdtemp, realpath, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { claudeActivityFromEvent, classifyClaudeFailure, createClaudeClient, normalizeClaudeEvents } from '../client-runtime/claude-client.mjs';
import { claudeRulePath } from '../client-runtime/claude-permission-surface.mjs';
import { canonicalJson, contentDigest } from '../client-runtime/execution-package-contract.mjs';
import { buildIterationPlanningContext } from '../client-runtime/candidate-generation/iteration-plan.mjs';
import { isExecutionReleased } from '../client-runtime/cancellation-contract.mjs';
import { createPosixProcessIdentity } from '../client-runtime/posix-process-supervisor.mjs';
import { parseAgentResult } from '../client-runtime/agent-result.mjs';

const normalized = normalizeClaudeEvents([
  { type: 'system', subtype: 'init', session_id: 'session-test' },
  { type: 'assistant', message: { content: [
    { type: 'tool_use', id: 'tool-1', name: 'Write', input: { file_path: 'run.py' } },
    { type: 'text', text: '{"summary":"candidate ready"}' },
  ] } },
  { type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'tool-1', content: 'ok' }] } },
  { type: 'result', subtype: 'success', is_error: false, session_id: 'session-test', result: '{"summary":"candidate ready"}', usage: { input_tokens: 100, output_tokens: 20, cache_read_input_tokens: 30, cache_creation_input_tokens: 10 } },
]);
assert.equal(normalized[0].type, 'thread.started');
assert.ok(normalized.some((event) => event.type === 'item.started' && event.item.id === 'tool-1'));
assert.equal(normalized.find((event) => event.type === 'item.started').item.summary, '写入 run.py');
assert.equal(normalized.find((event) => event.type === 'item.completed' && event.item.id === 'tool-1').item.name, 'Write');
assert.equal(normalized.find((event) => event.type === 'item.completed' && event.item.id === 'tool-1').item.summary, '写入 run.py');
assert.ok(normalized.some((event) => event.type === 'item.completed' && event.item.type === 'agent_message'));
assert.equal(normalized.at(-1).type, 'turn.completed');
assert.equal(normalized.at(-1).usageId, 'claude-usage-3');
const limitNotice = normalizeClaudeEvents([{ type: 'user', timestamp: '2026-10-08T19:12:15Z', message: { content: [{ type: 'text', text: 'Output token limit hit. Resume directly. Arbitrary provider content must not be retained.' }] } }]);
assert.deepEqual(limitNotice, [{ type: 'provider.output_limit', provider: 'claude-code', code: 'OUTPUT_TOKEN_LIMIT_REACHED', timestamp: '2026-10-08T19:12:15Z' }]);
assert.deepEqual(normalizeClaudeEvents([{ type: 'user', message: { content: [{ type: 'text', text: 'Ordinary user text' }] } }]), []);
const normalizedError = normalizeClaudeEvents([
  { type: 'result', subtype: 'success', is_error: true, result: 'API Error: 402 Insufficient Balance', usage: { input_tokens: 10, output_tokens: 2 } },
]);
assert.equal(normalizedError.at(-1).type, 'turn.failed');
assert.equal(normalizedError.at(-1).usage.input_tokens, 10);
assert.match(normalizedError.find((event) => event.type === 'error').error.message, /402 Insufficient Balance/);
// A successful provider object is an actual result channel, not inferred CLI support.
const nativeResult = { schemaVersion: 'operator-studio.agent-result/v1', summary: 'Native object',
  candidates: [{ id: 'native', files: ['run.py'], hypothesis: 'Unmeasured mechanism.' }] };
for (const field of ['structured_output', 'result']) {
  const events = normalizeClaudeEvents([{ type: 'result', subtype: 'success', is_error: false,
    [field]: nativeResult, ...(field === 'structured_output' ? { result: 'Prose does not replace the object.' } : {}) }]);
  const parsed = parseAgentResult(events);
  assert.equal(parsed.candidates[0].id, 'native');
  assert.equal(parsed.candidateGeneration.outputSource, 'provider-successful-object');
  assert.equal(events.at(-1).type, 'turn.completed');
}
for (const event of [
  { type: 'result', subtype: 'success', is_error: true, structured_output: nativeResult },
  { type: 'result', subtype: 'error_during_execution', is_error: false, structured_output: nativeResult },
  { type: 'result', subtype: 'success', structured_output: nativeResult },
  { type: 'result', subtype: 'success', is_error: false, structured_output: [nativeResult] },
  { type: 'user', message: { content: [{ type: 'tool_result', content: JSON.stringify(nativeResult) }] } },
]) {
  assert.deepEqual(parseAgentResult(normalizeClaudeEvents([event])).candidates, [], 'failed/unknown/array/tool output cannot become candidate metadata');
}
const cyclicObject = {}; cyclicObject.self = cyclicObject;
assert.deepEqual(parseAgentResult(normalizeClaudeEvents([{ type: 'result', subtype: 'success', is_error: false, structured_output: cyclicObject }])).candidates, []);
const thinkingActivity = claudeActivityFromEvent({ type: 'system', subtype: 'thinking_tokens' });
assert.equal(thinkingActivity.summary, '正在分析任务，尚未调用新工具');
const readActivity = claudeActivityFromEvent({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'read-1', name: 'Read', input: { file_path: 'run.py' } }] } }, thinkingActivity);
assert.equal(readActivity.summary, '读取 run.py');
const completedReadActivity = claudeActivityFromEvent({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: 'read-1', content: 'ok' }] } }, readActivity);
assert.equal(completedReadActivity.name, 'Read');
assert.equal(completedReadActivity.status, 'completed');
const billingFailure = classifyClaudeFailure(
  { error: { code: 'CLAUDE_RESULT_ERROR', message: 'API Error: 402 Insufficient Balance' } },
  [],
);
assert.equal(billingFailure.code, 'CLAUDE_BILLING_UNAVAILABLE');

const permissionCode = 'CLAUDE_TOOL_PERMISSION_DENIED';
const permissionMessages = [
  'C:\\outside\\run.py is outside C:\\workspace; --restricted confines the file tools to the working directory.',
  'Error: This path contains a suspicious Windows path pattern that requires manual approval.',
  'Error: File is in a directory that is denied by your permission settings.',
  'Error: File C:\\fixture\\old_string\\not found\\run.py is in a directory that is denied by your permission settings.',
  "Claude requested permissions to write to C:\\fixture\\old_string\\run.py, but you haven't granted it yet.",
  'Permission to use Edit has been denied.',
  'Error: File F:\\previous-experiment.txt is outside F:\\active\\workspace; the permissions.blockReadsOutsideWorkingDirectories setting blocks reads outside the working directories. Ask the user to add the directory with /add-dir, or to remove that setting.',
  'F:\\previous-experiment.txt is outside F:\\active\\workspace; the permissions.blockReadsOutsideWorkingDirectories setting blocks reads outside the working directories. Ask the user to add the directory with /add-dir, or to remove that setting.',
];
const toolUse = (id, name = 'Edit', input = { file_path: 'run.py' }) => ({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input }] } });
const toolResult = (id, content, is_error = true) => ({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, is_error, content }] } });
const successfulResult = { type: 'result', subtype: 'success', is_error: false, result: '{"summary":"candidate ready"}', usage: { input_tokens: 8, output_tokens: 2 } };
const deniedSequence = (reason) => [
  toolUse('read-ok', 'Read'), toolResult('read-ok', 'def run(inputs): return inputs', false),
  toolUse('edit-denied', 'Edit', { file_path: 'C:\\fixture\\old_string\\not found\\run.py' }),
  toolResult('edit-denied', [{ type: 'text', text: reason }]), successfulResult,
];
for (const reason of permissionMessages) {
  const events = normalizeClaudeEvents(deniedSequence(reason));
  const failure = classifyClaudeFailure({ status: 'completed' }, events);
  assert.equal(failure.code, permissionCode, 'correlated failed tool result must survive a successful final result');
  assert.equal(failure.retryable, false);
  assert.equal(events.find(event => event.type === 'error')?.error.code, permissionCode);
  assert.equal(events.at(-1).type, 'turn.failed');
  assert.deepEqual(events.at(-1).usage, successfulResult.usage, 'failure must retain usage accounting');
}
const ordinaryEditErrors = [
  'String to replace not found in file.',
  'Found 2 matches of the string to replace, but replace_all is false.',
  `String to replace not found in file.\nString: ${permissionMessages[0]}`,
  `Found 2 matches of the string to replace: ${permissionMessages[1]}`,
  `String to replace not found in file.\nString: ${permissionMessages.at(-1)}`,
];
const nonPermissionSequences = [
  ...ordinaryEditErrors.map(reason => [toolUse('ordinary'), toolResult('ordinary', reason)]),
  [toolResult('unpaired', permissionMessages[0])],
  [toolUse('actual'), toolResult('different-id', permissionMessages[0])],
  [toolUse(undefined), toolResult('claude-tool-0-0', permissionMessages[0])],
  [toolUse('ok'), toolResult('ok', permissionMessages[0], false)],
  [toolUse('read-ok', 'Read'), toolResult('read-ok', permissionMessages.at(-1), false)],
  [toolUse('unknown', 'UnmanagedTool'), toolResult('unknown', permissionMessages[0])],
  [toolUse('input-only', 'Edit', { file_path: 'run.py', old_string: permissionMessages[0] }), toolResult('input-only', 'String to replace not found in file.')],
  [{ type: 'assistant', message: { content: [{ type: 'text', text: permissionMessages[1] }] } }],
];
for (const sequence of nonPermissionSequences) {
  const events = normalizeClaudeEvents([...sequence, successfulResult]);
  assert.notEqual(classifyClaudeFailure({}, events).code, permissionCode, JSON.stringify(sequence));
  assert.ok(!events.some(event => event.error?.code === permissionCode));
  assert.equal(events.at(-1).type, 'turn.completed');
}

const root = await mkdtemp(path.join(os.tmpdir(), 'operator-claude-runtime-'));
const fenceRegistryDir = path.join(root, 'execution-retirement-fences');
// The run record and the event stream are written to two separate sinks by the
// normalizer, so a fixed sleep can pass one assertion and fail the next once the
// machine is loaded (this showed up as a real failure only under the parallel
// gate). Wait for the observation instead of guessing how long it takes.
const waitFor = async (read, predicate, timeout = 5_000) => {
  const deadline = Date.now() + timeout;
  let value;
  while (Date.now() < deadline) {
    value = await read();
    if (predicate(value)) return value;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`observation deadline: ${JSON.stringify(value)}`);
};
const spawnCalls = [];
const terminatedPids = [];
const execFileImpl = (command, args, options, callback) => {
  if (args[0] === '--help') return callback(null, '--restricted', '');
  if (args[0] === '--version') return callback(null, '2.1.0 (Claude Code)\n', '');
  if (args[0] === 'auth' && args[1] === 'status') return callback(null, '{"loggedIn":true}\n', '');
  return callback(new Error(`unexpected probe: ${args.join(' ')}`), '', '');
};
const spawnImpl = (command, args, options) => {
  const call = { command, args, cwd: options.cwd, env: options.env, stdin: '' };
  spawnCalls.push(call);
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.stdin = new PassThrough();
  child.stdin.on('data', (chunk) => { call.stdin += chunk.toString(); });
  child.pid = 7182;
  child.killed = false;
  child.kill = () => { child.killed = true; child.emit('close', null, 'SIGTERM'); };
  call.child = child;
  child.stdin.on('finish', () => {
    if (call.stdin === 'hold\n') return;
    child.stdout.write(`${JSON.stringify({ type: 'system', subtype: 'init', session_id: 'session-test' })}\n`);
    for (let token = 1; token <= 200; token += 1) child.stdout.write(`${JSON.stringify({ type: 'system', subtype: 'thinking_tokens', estimated_tokens: token, estimated_tokens_delta: 1, session_id: 'session-test' })}\n`);
    child.stdout.write(`${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'thinking', thinking: 'private reasoning block'.repeat(5000) }] } })}\n`);
    child.stdout.write(`${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'text', text: '{"summary":"ok"}' }] } })}\n`);
    child.stdout.write(`${JSON.stringify({ type: 'result', subtype: 'success', is_error: false, session_id: 'session-test', result: '{"summary":"ok"}', usage: { input_tokens: 12, output_tokens: 3 } })}\n`);
    child.stdout.end();
    setTimeout(() => child.emit('close', 0, null), 30);
  });
  return child;
};

try {
  const client = createClaudeClient({
    command: 'claude-test',
    fenceRegistryDir,
    bridgeDir: path.join(root, 'bridge'),
    hostConfigDir: path.join(root, 'missing-host'),
    execFileImpl,
    spawnImpl,
    terminateProcessTreeImpl: async (child) => {
      terminatedPids.push(child.pid);
      child.kill();
    },
  });
  const beforeExpiredSpawns = spawnCalls.length;
  for (const [executionDeadlineAt, code] of [[new Date(Date.now() - 1).toISOString(), 'AGENT_EXECUTION_DEADLINE_EXPIRED'], ['invalid', 'AGENT_EXECUTION_DEADLINE_INVALID']]) {
    await assert.rejects(client.start({ runId: 'claude_EXPIRED', missionId: 'MIS_CLAUDE', workspace: root, goal: 'hold', executionDeadlineAt }), { code });
  }
  assert.equal(spawnCalls.length, beforeExpiredSpawns, 'expired or invalid execution deadline must reject before provider spawn');
  const descriptor = await client.describe();
  assert.equal(descriptor.installed, true);
  assert.equal(descriptor.loggedIn, true);
  assert.equal(descriptor.version, '2.1.0 (Claude Code)');
  assert.equal((await client.preflight({ workspace: root })).ready, true);

  // permission mode 的守卫已删除：它拦的是一个名字，不是一个能力差（实测四种 mode 下越界写都成功）。
  // 现在 preflight 直接对任意 mode 返回 ready，并显式标注它不是边界。真正的强制面见文件末尾的
  // enforcedSurface 断言。
  const alternateModeClient = createClaudeClient({ command: 'claude-test', permissionMode: 'bypassPermissions', fenceRegistryDir, bridgeDir: path.join(root, 'alt-bridge'), hostConfigDir: path.join(root, 'missing-host'), execFileImpl, spawnImpl });
  const alternatePreflight = await alternateModeClient.preflight({ workspace: root });
  assert.equal(alternatePreflight.ready, true, 'permission mode must not gate readiness: it is not a capability boundary');
  assert.equal(alternatePreflight.permissionMode, 'bypassPermissions');
  assert.equal(alternatePreflight.permissionModeIsBoundary, false);

  await client.start({
    runId: 'claude_TEST',
    missionId: 'MIS_CLAUDE',
    goal: 'create run.py',
    workspace: root,
    environment: { OPERATOR_AGENT_ROLE: 'iteration', OPERATOR_AGENT_ROOTS: JSON.stringify({ workspace: root }) },
  });
  const record = await waitFor(() => client.readRun('claude_TEST'), value => value.status === 'completed');
  assert.equal(record.status, 'completed');
  assert.equal(record.threadId, 'session-test');
  assert.ok(Date.parse(record.lastActivityAt) >= Date.parse(record.startedAt));
  const completedEvents = await waitFor(() => client.readEvents('claude_TEST'), value => value.at(-1)?.type === 'turn.completed');
  const persistedEvents = await readFile(record.eventPath, 'utf8');
  assert.doesNotMatch(persistedEvents, /thinking_tokens/);
  assert.doesNotMatch(persistedEvents, /private reasoning block/);
  assert.equal(completedEvents.at(-1).type, 'turn.completed');
  assert.equal(completedEvents.at(-1).usage.input_tokens, 12);
  assert.deepEqual(spawnCalls[0].args, [
    '-p', '--settings', record.settingsPath, '--output-format', 'stream-json', '--verbose', '--permission-mode', 'acceptEdits', '--tools', 'Read,Write,Edit',
    '--allowedTools', 'Read,Write,Edit', '--disallowedTools', 'Bash,NotebookEdit',
    '--disable-slash-commands', '--strict-mcp-config', '--mcp-config', path.join(root, 'bridge', 'claude-empty-mcp.json'), '--no-chrome',
  ]);
  assert.equal(spawnCalls[0].cwd, root);
  assert.equal(spawnCalls[0].stdin, 'create run.py\n');
  // 适配器不得沿用宿主的全局配置：用户级 ~/.claude/settings.json 里的 permissions.deny 等规则是对
  // Session history is Mission-owned; permissions/settings and MCP receipts stay
  // run-private, so continuing a session never overwrites an older run's contract.
  const configDir = spawnCalls[0].env.CLAUDE_CONFIG_DIR;
  assert.ok(configDir, 'the claude run must pin CLAUDE_CONFIG_DIR so host global settings cannot leak in');
  assert.ok(path.resolve(configDir).startsWith(path.join(root, 'bridge', 'claude-sessions') + path.sep));
  assert.equal(record.runConfigDir, path.join(root, 'bridge', 'claude-config', 'claude_TEST'));
  assert.notEqual(record.runConfigDir, configDir);
  assert.notEqual(path.resolve(configDir), path.resolve(os.homedir(), '.claude'));
  // 隔离的是配置目录，不是进程环境：PATH 等必须照常传递，否则 claude 根本起不来。
  const pathKey = (environment) => Object.keys(environment).find((key) =>
    process.platform === 'win32' ? key.toLowerCase() === 'path' : key === 'PATH');
  const inheritedPathKey = pathKey(process.env);
  const childPathKey = pathKey(spawnCalls[0].env);
  if (inheritedPathKey !== undefined) {
    assert.notEqual(childPathKey, undefined, 'the child must retain the inherited PATH');
    assert.equal(spawnCalls[0].env[childPathKey], process.env[inheritedPathKey]);
  } else {
    assert.equal(childPathKey, undefined);
  }

  await client.start({
    runId: 'claude_MATERIALIZER',
    missionId: 'MIS_CLAUDE',
    goal: 'materialize baseline',
    workspace: root,
    environment: { OPERATOR_AGENT_ROLE: 'materializer', OPERATOR_AGENT_ROOTS: JSON.stringify({ workspace: root }) },
  });
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.equal(spawnCalls[1].args[spawnCalls[1].args.indexOf('--max-turns') + 1], '6');

  const sourceRegistryDir = path.join(root, 'sources');
  await client.start({
    runId: 'claude_RESUME',
    missionId: 'MIS_CLAUDE',
    goal: 'continue',
    workspace: root,
    resumeThreadId: 'session-test',
    readOnlyDirectories: [sourceRegistryDir],
    environment: { OPERATOR_AGENT_ROLE: 'research-acquire', OPERATOR_AGENT_ROOTS: JSON.stringify({ workspace: root }) },
  });
  await new Promise((resolve) => setTimeout(resolve, 80));
  assert.ok(spawnCalls[2].args.includes('--resume'));
  assert.ok(spawnCalls[2].args.includes('session-test'));
  assert.equal(spawnCalls[2].args[spawnCalls[2].args.indexOf('--allowedTools') + 1], 'Read,Glob,Grep,WebSearch,WebFetch');
  // 只读轮次：写工具必须从工具面移除（能力不存在），而不是靠权限规则逐次拒绝。
  assert.equal(spawnCalls[2].args[spawnCalls[2].args.indexOf('--disallowedTools') + 1], 'Bash,NotebookEdit,Write,Edit',
    'a read-only grant must not expose any write tool, or the read-only Source Registry grant can be written through');
  assert.equal(spawnCalls[2].args.includes('--add-dir') && spawnCalls[2].args[spawnCalls[2].args.indexOf('--add-dir') + 1], sourceRegistryDir);

  await client.start({
    runId: 'claude_ACTIVITY',
    missionId: 'MIS_CLAUDE',
    goal: 'hold',
    workspace: root,
    environment: { OPERATOR_AGENT_ROLE: 'iteration', OPERATOR_AGENT_ROOTS: JSON.stringify({ workspace: root }) },
  });
  const activityChild = spawnCalls[3].child;
  activityChild.stdout.write(`${JSON.stringify({ type: 'system', subtype: 'init', session_id: 'session-activity' })}\n`);
  activityChild.stdout.write(`${JSON.stringify({ type: 'system', subtype: 'thinking_tokens', estimated_tokens: 50, estimated_tokens_delta: 50 })}\n`);
  activityChild.stdout.write(`${JSON.stringify({ type: 'assistant', message: { content: [{ type: 'tool_use', id: 'edit-live', name: 'Edit', input: { file_path: 'run.py' } }] } })}\n`);
  const liveActivityEvents = await waitFor(
    () => client.readEvents('claude_ACTIVITY'),
    (events) => events.some((event) => event.item?.id === 'edit-live'),
  );
  const liveActivityRecord = await client.readRun('claude_ACTIVITY');
  assert.equal(liveActivityRecord.status, 'running');
  assert.equal(liveActivityRecord.activity.name, 'Edit');
  assert.equal(liveActivityRecord.activity.summary, '修改 run.py');
  assert.equal(liveActivityEvents.find((event) => event.item?.id === 'edit-live').item.summary, '修改 run.py');
  assert.doesNotMatch(await readFile(liveActivityRecord.eventPath, 'utf8'), /thinking_tokens/);
  await client.cancel('claude_ACTIVITY');

  await client.start({
    runId: 'claude_CANCEL',
    missionId: 'MIS_CLAUDE',
    goal: 'hold',
    workspace: root,
    environment: { OPERATOR_AGENT_ROLE: 'iteration', OPERATOR_AGENT_ROOTS: JSON.stringify({ workspace: root }) },
  });
  const cancelResult = await client.cancel('claude_CANCEL');
  assert.equal(cancelResult.status, 'cancel_requested');
  assert.deepEqual(terminatedPids, [7182, 7182]);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal((await client.readRun('claude_CANCEL')).status, 'cancelled');

  // ---- 能力边界由 grant 派生，不由 role 名字派生 ----
  // 上面那次 acquire 的运行记录必须如实登记实际强制面：写工具被摘除、deny 规则与只读根一一对应、
  // 且不再声称 permission mode 是边界。
  const acquireRecord = await client.readRun('claude_RESUME');
  assert.equal(acquireRecord.boundary.enforcement, 'claude-tool-surface-and-config-deny',
    'the enforcement label must not claim permission mode bounds anything');
  assert.equal(acquireRecord.enforcedSurface.authority, 'tool-surface');
  assert.equal(acquireRecord.enforcedSurface.toolSurface.writeToolsWithheld, true);
  assert.equal(acquireRecord.enforcedSurface.permissionModeIsBoundary, false);
  assert.deepEqual(acquireRecord.enforcedSurface.denyRules, [`Edit(${claudeRulePath(sourceRegistryDir)}/**)`],
    'the read-only root must produce a deny rule in the documented Edit(...) form');
  if (process.platform === 'win32') {
    // Windows 路径必须是小写盘符、无冒号的 `Edit(//c/.../**)`。
    assert.match(acquireRecord.enforcedSurface.denyRules[0], /^Edit\(\/\/[a-z]\/.*\/\*\*\)$/,
      'Windows write rules must use a lowercase drive letter without a colon');
  } else {
    assert.ok(path.isAbsolute(sourceRegistryDir));
    assert.equal(acquireRecord.enforcedSurface.denyRules[0], `Edit(/${sourceRegistryDir}/**)`,
      'POSIX write denial must cover exactly the actual absolute read-only source root');
    assert.notEqual(acquireRecord.enforcedSurface.denyRules[0], `Edit(/${root}/**)`,
      'the source denial must not expand to the writable workspace');
  }
  const settingsWritten = JSON.parse(await readFile(path.join(acquireRecord.claudeConfigDir, 'settings.json'), 'utf8'));
  assert.deepEqual(settingsWritten.permissions.deny, acquireRecord.enforcedSurface.denyRules,
    'the settings actually written must match what the run record claims');
  // 可写运行不产生 deny 规则，但仍登记强制面。
  const iterationRecord = await client.readRun('claude_ACTIVITY');
  assert.equal(iterationRecord.enforcedSurface.toolSurface.writeToolsWithheld, false);
  assert.deepEqual(iterationRecord.enforcedSurface.denyRules, []);

  // 负例 A：role 不再说了算——非 acquire 的 role 只要拿到只读根，同样摘除写工具。
  await client.start({
    runId: 'claude_READONLY_ITERATION',
    missionId: 'MIS_CLAUDE',
    goal: 'iteration with a read-only reference root',
    workspace: root,
    readOnlyDirectories: [sourceRegistryDir],
    environment: { OPERATOR_AGENT_ROLE: 'iteration', OPERATOR_AGENT_ROOTS: JSON.stringify({ workspace: root }) },
  });
  const readOnlyIteration = spawnCalls.at(-1);
  assert.equal(readOnlyIteration.args[readOnlyIteration.args.indexOf('--disallowedTools') + 1], 'Bash,NotebookEdit,Write,Edit',
    'write tools must be withheld from any run holding a read-only root, not only from research-acquire');
  await new Promise((resolve) => setTimeout(resolve, 80));
  const readOnlyIterationRecord = await client.readRun('claude_READONLY_ITERATION');
  assert.equal(readOnlyIterationRecord.enforcedSurface.toolSurface.writeToolsWithheld, true);
  assert.deepEqual(readOnlyIterationRecord.enforcedSurface.denyRules, [`Edit(${claudeRulePath(sourceRegistryDir)}/**)`]);

  // 负例 B：缺 grant 时显式失败，而不是静默落到「联网 + 有写工具」那一档——那会比改动前更宽。
  await assert.rejects(
    client.start({
      runId: 'claude_ACQUIRE_NO_GRANT',
      missionId: 'MIS_CLAUDE',
      goal: 'acquire without a read-only root',
      workspace: root,
      environment: { OPERATOR_AGENT_ROLE: 'research-acquire', OPERATOR_AGENT_ROOTS: JSON.stringify({ workspace: root }) },
    }),
    (error) => error.code === 'CLAUDE_ACQUIRE_GRANT_MISSING',
  );

  // 负例 C：permission mode 不再是闸门——顶层非 acceptEdits 的 client 能正常跑完一次并如实登记。
  await alternateModeClient.start({
    runId: 'claude_ALTMODE',
    missionId: 'MIS_CLAUDE',
    goal: 'run under a mode that used to be rejected',
    workspace: root,
    environment: { OPERATOR_AGENT_ROLE: 'iteration', OPERATOR_AGENT_ROOTS: JSON.stringify({ workspace: root }) },
  });
  await new Promise((resolve) => setTimeout(resolve, 80));
  const altModeRecord = await alternateModeClient.readRun('claude_ALTMODE');
  assert.equal(altModeRecord.status, 'completed', 'a non-acceptEdits permission mode must not block a run');
  assert.equal(altModeRecord.permissionMode, 'bypassPermissions');
  assert.equal(altModeRecord.enforcedSurface.permissionModeIsBoundary, false);

  // Host-only metadata repair withholds writes/execution/network even if normal roots are writable.
  await client.start({runId:'claude_METADATA_ONLY',missionId:'MIS_CLAUDE',goal:'return metadata only',
    workspace:root,additionalDirectories:[root],metadataOnly:true,
    environment:{OPERATOR_AGENT_ROLE:'iteration',OPERATOR_METADATA_ONLY:'false'}});
  const metadataCall=spawnCalls.at(-1);
  assert.equal(metadataCall.args[metadataCall.args.indexOf('--tools')+1],'Read');
  assert.equal(metadataCall.args[metadataCall.args.indexOf('--allowedTools')+1],'Read');
  assert.deepEqual(new Set(metadataCall.args[metadataCall.args.indexOf('--disallowedTools')+1].split(',')),
    new Set(['Write','Edit','Bash','NotebookEdit','WebSearch','WebFetch']));
  assert.equal(metadataCall.args.includes('--json-schema'),false,'no unverified provider schema flag');
  await new Promise(resolve=>setTimeout(resolve,80));
  const metadataRecord=await client.readRun('claude_METADATA_ONLY');
  assert.equal(metadataRecord.enforcedSurface.metadataOnly,true);
  assert.equal(metadataRecord.enforcedSurface.inputAuthority,'host-start-argument');
  assert.equal(metadataRecord.enforcedSurface.toolSurface.writeToolsWithheld,true);
  await client.start({runId:'claude_METADATA_ENV_IGNORED',missionId:'MIS_CLAUDE',goal:'normal generation',
    workspace:root,metadataOnly:'true',environment:{OPERATOR_AGENT_ROLE:'iteration',OPERATOR_METADATA_ONLY:'true'}});
  assert.equal(spawnCalls.at(-1).args[spawnCalls.at(-1).args.indexOf('--tools')+1],'Read,Write,Edit',
    'a string/environment/model claim cannot enable the trusted host-only mode');
  await new Promise(resolve=>setTimeout(resolve,80));

  // 负例 D：旁路的同级目录（候选工作区、基线、来源）受保护——研究员有写工具，所以对它来说
  // 路径级 deny 规则就是这条边界的**唯一**强制点，不能只是提示里的一句话。
  const protectedDir = path.join(root, '..', path.basename(root) + '-candidate-workspace');
  await client.start({
    runId: 'claude_RESEARCH_PROTECTED',
    missionId: 'MIS_CLAUDE',
    goal: 'advisory research',
    workspace: root,
    protectedDirectories: [protectedDir],
    environment: { OPERATOR_AGENT_ROLE: 'research-advisory', OPERATOR_AGENT_ROOTS: JSON.stringify({ workspace: root }) },
  });
  await new Promise((resolve) => setTimeout(resolve, 80));
  const protectedRecord = await client.readRun('claude_RESEARCH_PROTECTED');
  // 研究员仍需要写自己的调研目录，所以写工具必须还在；边界由规则承担，不由工具面承担。
  assert.equal(protectedRecord.enforcedSurface.toolSurface.writeToolsWithheld, false,
    'an advisory run needs write tools for its own research directory');
  assert.deepEqual(protectedRecord.enforcedSurface.denyRules, [`Edit(${claudeRulePath(protectedDir)}/**)`],
    'a protected sibling directory must be refused at the permission layer, not merely described in the prompt');
  assert.deepEqual(protectedRecord.protectedDirectories, [path.resolve(protectedDir)]);
  const protectedSettings = JSON.parse(await readFile(path.join(protectedRecord.claudeConfigDir, 'settings.json'), 'utf8'));
  assert.deepEqual(protectedSettings.permissions.deny, protectedRecord.enforcedSurface.denyRules,
    'the settings actually written must carry the protection the record claims');
  // 工具面必须与强制面一致：两条 deny 规则同时存在时都要下发。
  await client.start({
    runId: 'claude_RESEARCH_BOTH',
    missionId: 'MIS_CLAUDE',
    goal: 'acquire with protected siblings',
    workspace: root,
    readOnlyDirectories: [sourceRegistryDir],
    protectedDirectories: [protectedDir],
    environment: { OPERATOR_AGENT_ROLE: 'research-acquire', OPERATOR_AGENT_ROOTS: JSON.stringify({ workspace: root }) },
  });
  await new Promise((resolve) => setTimeout(resolve, 80));
  const bothRecord = await client.readRun('claude_RESEARCH_BOTH');
  assert.deepEqual(bothRecord.enforcedSurface.denyRules,
    [`Edit(${claudeRulePath(sourceRegistryDir)}/**)`, `Edit(${claudeRulePath(protectedDir)}/**)`]);

  // 自相矛盾的授权必须显式失败：同一个目录既授予可写又说受保护，说明调用方不知道这次运行能写什么。
  await assert.rejects(
    client.start({
      runId: 'claude_PROTECTED_CONFLICT',
      missionId: 'MIS_CLAUDE',
      goal: 'contradictory grant',
      workspace: root,
      additionalDirectories: [protectedDir],
      protectedDirectories: [protectedDir],
      environment: { OPERATOR_AGENT_ROLE: 'iteration', OPERATOR_AGENT_ROOTS: JSON.stringify({ workspace: root }) },
    }),
    (error) => error.code === 'CLAUDE_DIRECTORY_GRANT_CONFLICT',
  );
  // 目录包含 workspace 时不能写成规则：deny 是前缀匹配，会把 agent 自己锁在门外。跳过要登记出来。
  await client.start({
    runId: 'claude_PROTECTED_ANCESTOR',
    missionId: 'MIS_CLAUDE',
    goal: 'ancestor protection is refused, not silently applied',
    workspace: root,
    protectedDirectories: [path.dirname(root)],
    environment: { OPERATOR_AGENT_ROLE: 'research-advisory', OPERATOR_AGENT_ROOTS: JSON.stringify({ workspace: root }) },
  });
  await new Promise((resolve) => setTimeout(resolve, 80));
  const ancestorRecord = await client.readRun('claude_PROTECTED_ANCESTOR');
  assert.deepEqual(ancestorRecord.enforcedSurface.denyRules, [], 'a rule that would deny the agent its own workspace must not be written');
  assert.deepEqual(ancestorRecord.protectedDirectoriesSkipped, [{ directory: path.resolve(path.dirname(root)), reason: 'contains_workspace' }],
    'the skipped protection must be recorded, not dropped in silence');

  // Real temporary host settings + injected subprocesses: no host credentials or
  // actual CLI/model calls. Assert secrets via booleans so failure output is safe.
  const authKeys = ['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN',
    'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL', 'ANTHROPIC_DEFAULT_OPUS_MODEL',
    'ANTHROPIC_DEFAULT_SONNET_MODEL', 'ANTHROPIC_DEFAULT_HAIKU_MODEL', 'CLAUDE_CONFIG_DIR',
    'CLAUDE_CODE_USE_BEDROCK', 'CLAUDE_CODE_USE_VERTEX', 'CLAUDE_CODE_USE_FOUNDRY'];
  const savedEnvironment = new Map(authKeys.map((key) => [key, process.env[key]]));
  try {
    for (const key of authKeys) delete process.env[key];
    const authHost = path.join(root, 'auth-host');
    await mkdir(authHost);
    const hostSettings = {
      env: {
        ANTHROPIC_AUTH_TOKEN: 'fixture-auth-canary-"quoted"-value',
        ANTHROPIC_API_KEY: 'fixture-api-key-canary',
        CLAUDE_CODE_OAUTH_TOKEN: 'fixture-oauth-canary',
        ANTHROPIC_BASE_URL: 'https://fixture-gateway.invalid',
        ANTHROPIC_DEFAULT_OPUS_MODEL: 'fixture-opus',
        ANTHROPIC_DEFAULT_SONNET_MODEL: 'fixture-sonnet',
        ANTHROPIC_DEFAULT_HAIKU_MODEL: 'fixture-haiku',
        UNAPPROVED_ENV: 'must-not-inherit',
        NODE_OPTIONS: '--require unapproved-script.cjs',
        CLAUDE_CONFIG_DIR: 'must-not-use-host-override',
      },
      model: 'sonnet', hooks: { PreToolUse: [{ command: 'must-not-run' }] },
      mcpServers: { unapproved: { command: 'must-not-run' } },
      permissions: { allow: ['Bash(*)'], deny: ['Read(*)'] },
      apiKeyHelper: 'must-not-run-helper',
    };
    const settingsPath = path.join(authHost, 'settings.json');
    const originalSettings = JSON.stringify(hostSettings);
    await writeFile(settingsPath, originalSettings);
    // Credentials files are intentionally unusable: the adapter must never read/copy them.
    await writeFile(path.join(authHost, '.credentials.json'), 'unread-credential-fixture');
    const authCalls = [];
    const authSpawns = [];
    const authBridges = [];
    let nextAuthProbe = null;
    let failVersion = false;
    const authExec = (_command, args, options, callback) => {
      if (args[0] === '--version') return failVersion
        ? callback(new Error(hostSettings.env.ANTHROPIC_AUTH_TOKEN), '', '')
        : callback(null, '2.1.283 (Claude Code)', '');
      assert.deepEqual(args, ['auth', 'status']);
      authCalls.push(options);
      if (nextAuthProbe) return callback(nextAuthProbe.error, nextAuthProbe.stdout, nextAuthProbe.stderr || '');
      const loggedIn = Boolean(options.env.ANTHROPIC_AUTH_TOKEN || options.env.ANTHROPIC_API_KEY || options.env.CLAUDE_CODE_OAUTH_TOKEN);
      return callback(null, JSON.stringify({ loggedIn, ignored: hostSettings.env.ANTHROPIC_AUTH_TOKEN }), '');
    };
    const authSpawn = (_command, args, options) => {
      authSpawns.push({ args, options });
      const child = new EventEmitter();
      child.pid = 9876;
      child.stdout = new PassThrough(); child.stderr = new PassThrough(); child.stdin = new PassThrough();
      child.stdin.on('finish', () => setTimeout(() => {
        const echoes = [options.env.ANTHROPIC_AUTH_TOKEN, options.env.ANTHROPIC_API_KEY, options.env.CLAUDE_CODE_OAUTH_TOKEN].filter(Boolean).join(' ');
        child.stderr.write(echoes);
        child.stdout.write('123\ntrue\n');
        const line = JSON.stringify({ type: 'result', subtype: 'success', is_error: false, result: `done ${echoes}`,
          nested: { number: 123, boolean: true, '123': 'key-preserved', true: 'key-preserved', array: [123, true, echoes] } });
        // Split a credential across chunks and leave a final unterminated line.
        const midpoint = Math.floor(line.length / 2);
        child.stdout.write(line.slice(0, midpoint)); child.stdout.end(line.slice(midpoint));
        child.emit('close', 0, null);
      }, 5));
      return child;
    };
    const newAuthClient = (host = authHost, extra = {}) => {
      const bridgeDir = path.join(root, `auth-bridge-${authBridges.length}`);
      authBridges.push(bridgeDir);
      return createClaudeClient({ command: 'claude-auth-fixture', fenceRegistryDir, bridgeDir, hostConfigDir: host,
        execFileImpl: authExec, spawnImpl: authSpawn, ...extra });
    };
    const authClient = newAuthClient();
    const authDescriptor = await authClient.describe();
    assert.equal(authDescriptor.loggedIn, true);
    assert.equal((await authClient.preflight({ workspace: root })).ready, true);
    await Promise.all([authClient.describe({ refresh: true }), authClient.describe({ refresh: true })]);
    assert.equal(new Set(authCalls.map((call) => call.env.CLAUDE_CONFIG_DIR)).size, 1,
      'refreshes must reuse one dedicated probe root');
    assert.deepEqual(await readdir(path.join(authBridges[0], 'claude-config')), ['.auth-probe']);
    assert.ok(!JSON.stringify(authDescriptor).includes(hostSettings.env.ANTHROPIC_AUTH_TOKEN), 'descriptor must not disclose auth output');
    for (const call of authCalls) {
      assert.ok(call.env.CLAUDE_CONFIG_DIR !== authHost);
      assert.equal(call.cwd, call.env.CLAUDE_CONFIG_DIR);
      for (const key of authKeys.filter((key) => key !== 'CLAUDE_CONFIG_DIR' && Object.hasOwn(hostSettings.env, key))) {
        assert.ok(call.env[key] === hostSettings.env[key], 'auth probe projection must retain each allowed value');
      }
      assert.equal(call.env.ANTHROPIC_MODEL, 'sonnet');
      assert.equal(call.env.UNAPPROVED_ENV, undefined);
    }
    const starts = await Promise.all(['AUTH_A', 'AUTH_B'].map((runId) => authClient.start({
      runId, missionId: 'MIS_AUTH', workspace: root, goal: 'fixture', readOnlyDirectories: [sourceRegistryDir],
    })));
    assert.notEqual(starts[0].claudeConfigDir, starts[1].claudeConfigDir);
    for (const run of starts) {
      const finished = await waitFor(() => authClient.readRun(run.runId), (r) => r.status === 'completed');
      assert.equal(finished.enforcedSurface.toolSurface.writeToolsWithheld, true);
      const written = JSON.parse(await readFile(path.join(run.claudeConfigDir, 'settings.json'), 'utf8'));
      assert.deepEqual(written.permissions.deny, finished.enforcedSurface.denyRules);
      for (const key of ['env', 'hooks', 'mcpServers', 'apiKeyHelper', 'model']) assert.equal(written[key], undefined);
      const actual = authSpawns.find((r) => r.options.env.CLAUDE_CONFIG_DIR === run.claudeConfigDir);
      const probe = authCalls.find((r) => r.env.CLAUDE_CONFIG_DIR === run.claudeConfigDir);
      for (const key of authKeys) assert.ok(actual.options.env[key] === probe.env[key], 'run and admission must share auth/route values');
    }
    // Ambient values override host defaults; explicit empty strings must not fall back.
    process.env.ANTHROPIC_AUTH_TOKEN = 'ambient-auth-canary';
    process.env.ANTHROPIC_BASE_URL = 'https://ambient.invalid';
    process.env.ANTHROPIC_MODEL = '';
    const override = await authClient.start({ runId: 'AUTH_OVERRIDE', missionId: 'MIS_AUTH', workspace: root, goal: 'fixture', environment: {
      ANTHROPIC_API_KEY: '', CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_BASE_URL: '',
      ANTHROPIC_DEFAULT_SONNET_MODEL: 'explicit-sonnet',
    } });
    await waitFor(() => authClient.readRun(override.runId), (r) => r.status === 'completed');
    const overrideEnv = authSpawns.at(-1).options.env;
    assert.ok(overrideEnv.ANTHROPIC_AUTH_TOKEN === process.env.ANTHROPIC_AUTH_TOKEN);
    for (const key of ['ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN', 'ANTHROPIC_BASE_URL', 'ANTHROPIC_MODEL']) assert.equal(overrideEnv[key], '');
    assert.equal(overrideEnv.ANTHROPIC_DEFAULT_SONNET_MODEL, 'explicit-sonnet');
    for (const key of authKeys) delete process.env[key];
    for (const [runId, shortToken] of [['AUTH_NUMERIC', '123'], ['AUTH_BOOLEAN', 'true']]) {
      const run = await authClient.start({ runId, workspace: root, goal: 'fixture', environment: {
        ANTHROPIC_AUTH_TOKEN: shortToken, ANTHROPIC_API_KEY: '', CLAUDE_CODE_OAUTH_TOKEN: '',
        OPERATOR_AGENT_ROOTS: JSON.stringify({ workspace: root, number: 123, boolean: true, '123': 'key-preserved', true: 'key-preserved' }),
      } });
      const record = await waitFor(() => authClient.readRun(runId), (r) => r.status === 'completed');
      assert.equal(record.boundary.roots.number, 123);
      assert.equal(record.boundary.roots.boolean, true);
      assert.equal(record.boundary.roots['123'], 'key-preserved');
      assert.equal(record.boundary.roots.true, 'key-preserved');
      const events = (await readFile(record.eventPath, 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
      assert.equal(events[0], 123);
      assert.equal(events[1], true);
      const terminal = events.at(-1);
      assert.equal(terminal.nested.number, 123);
      assert.equal(terminal.nested.boolean, true);
      assert.equal(terminal.nested['123'], 'key-preserved');
      assert.equal(terminal.nested.true, 'key-preserved');
      assert.deepEqual(terminal.nested.array.slice(0, 2), [123, true]);
      assert.ok(!terminal.result.includes(shortToken));
      assert.equal(terminal.nested.array[2], '[REDACTED]');
      assert.notEqual(run.claudeConfigDir, authCalls[0].env.CLAUDE_CONFIG_DIR);
    }
    const rejectedWithoutSpawn = async (operation, code) => {
      const count = authSpawns.length;
      await assert.rejects(operation, (error) => error.code === code
        && !error.message.includes(hostSettings.env.ANTHROPIC_AUTH_TOKEN));
      assert.equal(authSpawns.length, count);
    };
    await rejectedWithoutSpawn(() => authClient.start({ runId: 'AUTH_CLEAR', workspace: root,
      environment: { ANTHROPIC_AUTH_TOKEN: '', ANTHROPIC_API_KEY: '', CLAUDE_CODE_OAUTH_TOKEN: '' } }), 'CLAUDE_AUTH_CONFIG_UNSUPPORTED');
    for (const overrideDir of [authHost, '']) await rejectedWithoutSpawn(() => authClient.start({
      runId: 'AUTH_CONFIG_OVERRIDE', workspace: root, environment: { CLAUDE_CONFIG_DIR: overrideDir },
    }), 'CLAUDE_CONFIG_OVERRIDE_FORBIDDEN');
    await rejectedWithoutSpawn(() => authClient.start({ runId: '../escape', workspace: root }), 'CLAUDE_RUN_ID_INVALID');
    // A host-configured gateway must not silently become a different provider.
    await rejectedWithoutSpawn(() => authClient.start({ runId: 'AUTH_PROVIDER', workspace: root,
      environment: { CLAUDE_CODE_USE_BEDROCK: '1' } }), 'CLAUDE_AUTH_CONFIG_UNSUPPORTED');
    process.env.CLAUDE_CONFIG_DIR = authHost;
    assert.equal((await newAuthClient(authHost, { hostConfigDir: undefined }).describe()).loggedIn, true);
    delete process.env.CLAUDE_CONFIG_DIR;
    const modelHost = path.join(root, 'model-host');
    await mkdir(modelHost);
    await writeFile(path.join(modelHost, 'settings.json'), JSON.stringify({
      env: { ...hostSettings.env, ANTHROPIC_MODEL: 'configured-model' }, model: 'ignored-top-level-model',
    }));
    const modelClient = newAuthClient(modelHost);
    assert.equal((await modelClient.describe()).loggedIn, true);
    assert.equal(authCalls.at(-1).env.ANTHROPIC_MODEL, 'configured-model');
    assert.equal(authCalls.at(-1).env.ANTHROPIC_BASE_URL, hostSettings.env.ANTHROPIC_BASE_URL);
    const isolatedCollision = newAuthClient(authHost, { bridgeDir: path.join(authHost, 'bridge') });
    assert.equal((await isolatedCollision.describe()).code, 'CLAUDE_CONFIG_OVERRIDE_FORBIDDEN');
    const missing = newAuthClient(path.join(root, 'no-auth-settings'));
    assert.equal((await missing.preflight({ workspace: root })).code, 'CLAUDE_AUTH_UNAVAILABLE');
    // Missing host settings do not block an explicit supported credential.
    const envOnly = await missing.start({ runId: 'AUTH_ENV_ONLY', workspace: root, goal: 'fixture', environment: {
      ANTHROPIC_API_KEY: 'explicit-key-canary', ANTHROPIC_BASE_URL: 'https://explicit.invalid', ANTHROPIC_MODEL: 'explicit-model',
    } });
    await waitFor(() => missing.readRun(envOnly.runId), (r) => r.status === 'completed');
    const malformedHost = path.join(root, 'malformed-host');
    await mkdir(malformedHost);
    await writeFile(path.join(malformedHost, 'settings.json'), `{"broken":"${hostSettings.env.ANTHROPIC_AUTH_TOKEN}`);
    const broken = newAuthClient(malformedHost);
    const brokenDescriptor = await broken.describe();
    assert.equal(brokenDescriptor.installed, true);
    assert.equal(brokenDescriptor.code, 'CLAUDE_HOST_CONFIG_INVALID');
    await rejectedWithoutSpawn(() => broken.start({ runId: 'AUTH_BAD_JSON', workspace: root }), 'CLAUDE_HOST_CONFIG_INVALID');
    for (const [stdout, code] of [['{"loggedIn":false}', 'CLAUDE_AUTH_UNAVAILABLE'],
      ['{"loggedIn":"true"}', 'CLAUDE_AUTH_STATUS_INVALID'], ['Logged in', 'CLAUDE_AUTH_STATUS_INVALID']]) {
      nextAuthProbe = { stdout, error: null };
      const failed = await authClient.describe({ refresh: true });
      assert.equal(failed.installed, true);
      assert.equal(failed.code, code);
      assert.equal((await authClient.preflight({ workspace: root })).ready, false);
      await rejectedWithoutSpawn(() => authClient.start({ runId: 'AUTH_DENIED', workspace: root }), code);
    }
    nextAuthProbe = { error: new Error(hostSettings.env.ANTHROPIC_AUTH_TOKEN), stdout: '', stderr: hostSettings.env.ANTHROPIC_AUTH_TOKEN };
    const transport = await authClient.describe({ refresh: true });
    assert.equal(transport.installed, true);
    assert.equal(transport.code, 'CLAUDE_AUTH_PROBE_FAILED');
    assert.ok(!JSON.stringify(transport).includes(hostSettings.env.ANTHROPIC_AUTH_TOKEN));
    failVersion = true;
    assert.equal((await authClient.describe({ refresh: true })).code, 'CLAUDE_NOT_INSTALLED');
    failVersion = false; nextAuthProbe = null;
    assert.ok((await readFile(settingsPath, 'utf8')) === originalSettings, 'host settings must remain byte-identical');
    assert.equal(await readFile(path.join(authHost, '.credentials.json'), 'utf8'), 'unread-credential-fixture');
    const readTree = async (directory) => {
      const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
      return (await Promise.all(entries.map((entry) => entry.isDirectory()
        ? readTree(path.join(directory, entry.name)) : readFile(path.join(directory, entry.name), 'utf8')))).flat();
    };
    const persisted = (await Promise.all(authBridges.map(readTree))).flat().join('\n');
    const canaries = [...['ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_API_KEY', 'CLAUDE_CODE_OAUTH_TOKEN'].map((key) => hostSettings.env[key]),
      'ambient-auth-canary', 'explicit-key-canary', 'unread-credential-fixture'];
    for (const value of canaries) assert.ok(!persisted.includes(value)
      && !persisted.includes(JSON.stringify(value).slice(1, -1)), 'adapter-owned files must not contain credential canaries');
    assert.ok(!persisted.includes('must-not-run-helper'));
  } finally {
    for (const [key, value] of savedEnvironment) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
  // No provider is invoked: inject the actual stream-json event shape into a held child.
  for (const [index, reason] of permissionMessages.entries()) {
    const runId = `claude_DENIED_${index}`;
    await client.start({ runId, missionId: 'MIS_DENIED', workspace: root, goal: 'hold' });
    const child = spawnCalls.at(-1).child;
    for (const event of deniedSequence(reason).slice(0, -1)) child.stdout.write(`${JSON.stringify(event)}\n`);
    const denied = await waitFor(() => client.readRun(runId), value => value.error?.code === permissionCode);
    assert.equal(denied.status, 'failed');
    assert.equal(denied.error.retryable, false);
    assert.equal(denied.resourceRelease.confirmed, false, 'tool denial does not prove child exit');
    child.stdout.write(`${JSON.stringify(successfulResult)}\n`);
    await waitFor(() => client.readEvents(runId), events => events.some(event => event.type === 'turn.failed'));
    const logicallyDone = await client.readRun(runId);
    assert.equal(logicallyDone.status, 'failed');
    assert.equal(logicallyDone.error.code, permissionCode);
    assert.equal(logicallyDone.resourceRelease.confirmed, false);
    child.emit('close', 0, null);
    const finished = await waitFor(() => client.readRun(runId), value => value.resourceRelease?.confirmed === true);
    assert.equal(finished.status, 'failed');
    assert.equal(finished.error.code, permissionCode);
    assert.equal(finished.error.retryable, false);
    assert.equal(finished.diagnostics.close.exitCode, 0);
    assert.equal(classifyClaudeFailure(finished, await client.readEvents(runId)).code, permissionCode);
    // A restarted adapter reads the same durable failed run, independent of live memory.
    const restarted = createClaudeClient({ fenceRegistryDir, bridgeDir: path.join(root, 'bridge'), execFileImpl, spawnImpl });
    assert.equal((await restarted.readRun(runId)).error.code, permissionCode);
  }
  // Also cover an unterminated denial line after an earlier successful result.
  await client.start({ runId: 'claude_DENIED_TAIL', missionId: 'MIS_DENIED', workspace: root, goal: 'hold' });
  const tailChild = spawnCalls.at(-1).child;
  for (const event of [toolUse('tail'), successfulResult]) tailChild.stdout.write(`${JSON.stringify(event)}\n`);
  tailChild.stdout.write(JSON.stringify(toolResult('tail', permissionMessages[0])));
  tailChild.emit('close', 0, null);
  const tailRun = await waitFor(() => client.readRun('claude_DENIED_TAIL'), value => value.resourceRelease?.confirmed === true);
  assert.equal(tailRun.error?.code, permissionCode);
  assert.equal(tailRun.status, 'failed');
  assert.equal(tailRun.resourceRelease.confirmed, true);

  await client.start({ runId: 'claude_DENIED_CANCEL', missionId: 'MIS_DENIED', workspace: root, goal: 'hold' });
  const cancelledChild = spawnCalls.at(-1).child;
  for (const event of deniedSequence(permissionMessages[0]).slice(0, -1)) cancelledChild.stdout.write(`${JSON.stringify(event)}\n`);
  cancelledChild.emit('error', Object.assign(new Error('fixture process error after tool denial'), { code: 'EPIPE' }));
  const errored = await waitFor(() => client.readRun('claude_DENIED_CANCEL'), value => value.error?.code === permissionCode);
  assert.equal(errored.resourceRelease.confirmed, false);
  await client.cancel('claude_DENIED_CANCEL');
  const cancelledDenied = await waitFor(() => client.readRun('claude_DENIED_CANCEL'), value => value.resourceRelease?.confirmed === true);
  assert.equal(cancelledDenied.status, 'failed');
  assert.equal(cancelledDenied.error.code, permissionCode);
  assert.equal(cancelledDenied.error.retryable, false);
  assert.equal(cancelledDenied.diagnostics.close.signal, 'SIGTERM');

  // Windows live close has no POSIX signal. A verified deadline receipt must
  // reach cancellation classification before a generic CLAUDE_EXIT_1 is created.
  for (const prior of ['none', 'typed', 'success']) {
    const runId = 'claude_DEADLINE_LIVE_' + prior;
    const executionDeadlineAt = new Date(Date.now() + 60000).toISOString();
    const bridgeDir = path.join(root, 'bridge-live-' + prior);
    let invocation, resolveReceipt, ready;
    const deadlineClient = createClaudeClient({ fenceRegistryDir, bridgeDir, execFileImpl, jobObject: true,
      spawnJobObjectImpl: async options => {
        invocation = options;
        const helper = new EventEmitter(); helper.pid = 4321;
        ready = { jobName: options.jobName, pid: 8765, helperPid: helper.pid,
          startedAt: new Date().toISOString(), processCreatedAt: new Date().toISOString(), executionDeadlineAt };
        await writeFile(options.readyPath, JSON.stringify(ready));
        return { helper, helperPid: helper.pid, jobName: ready.jobName, started: Promise.resolve(ready),
          result: new Promise(resolve => { resolveReceipt = resolve; }), terminate: async () => ({ terminated: true }) };
      } });
    await deadlineClient.start({ runId, missionId: 'MIS_DEADLINE', workspace: root, goal: 'fixture', executionDeadlineAt });
    if (prior === 'typed') invocation.onStdout(JSON.stringify({ type: 'result', is_error: true, subtype: 'error', result: 'original provider failure' }) + '\n');
    if (prior === 'success') invocation.onStdout(JSON.stringify(successfulResult) + '\n');
    const receipt = { ...ready, completedAt: new Date(Date.parse(executionDeadlineAt) + 2).toISOString(),
      exitCode: 1, release: 'confirmed',
      deadlineCancellation: { reason: 'budget_exceeded', deadlineAt: executionDeadlineAt,
        triggeredAt: new Date(Date.parse(executionDeadlineAt) + 1).toISOString().replace('Z', prior === 'success' ? '123+00:00' : '1234Z') },
      releaseProof: { confirmed: true, activeProcessCount: 0, checkedAt: new Date(Date.parse(executionDeadlineAt) + 2).toISOString(), deadlineExceeded: true, ownerLost: false } };
    await writeFile(invocation.receiptPath, JSON.stringify(receipt));
    resolveReceipt(receipt);
    // Read the durable live-close result directly, without invoking recovery.
    const final = await waitFor(async () => JSON.parse(await readFile(path.join(bridgeDir, 'claude-runs', runId + '.json'), 'utf8')),
      value => value.resourceRelease?.confirmed === true);
    assert.equal(final.status, prior === 'none' ? 'cancelled' : prior === 'typed' ? 'failed' : 'completed');
    if (prior === 'typed') { assert.equal(final.error.code, 'CLAUDE_RESULT_ERROR'); assert.equal(final.diagnostics.cancellation, null); }
    else { assert.equal(final.error, null); assert.equal(final.diagnostics.cancellation.context.trigger, 'budget_exceeded');
      assert.equal(final.diagnostics.cancellation.context.triggeredAt, receipt.deadlineCancellation.triggeredAt, 'native precision and UTC spelling remain intact'); }
  }

  for (const prior of ['none', 'explicit', 'typed']) {
    const runId = 'claude_DEADLINE_RECOVER_' + prior, missionId = 'MIS_DEADLINE';
    const runsDir = path.join(root, 'bridge', 'claude-runs');
    const owner = { pid: 11, bootId: 'cpu-fixture', startTicks: '99', groupId: 11, sessionId: 11, state: 'S' };
    const worker = { ...owner, pid: 22, startTicks: '100', groupId: 22, sessionId: 22 };
    const supervisor = { ...owner, pid: 33, startTicks: '101', groupId: 33, sessionId: 33 };
    const executionDeadlineAt = new Date(Date.now() - 1000).toISOString();
    const triggeredAt = new Date(Date.parse(executionDeadlineAt) + 3).toISOString().replace('Z', '1234Z');
    const processIdentity = await createPosixProcessIdentity({ runsDir, runId, missionId, executionDeadlineAt, readIdentity: async () => owner });
    await mkdir(processIdentity.jobDir);
    const ready = { ...processIdentity, worker, supervisor, startedAt: new Date(Date.parse(executionDeadlineAt) - 1000).toISOString() };
    const receipt = { ...ready, completedAt: new Date().toISOString(), exitCode: null, signal: 'SIGTERM', release: 'confirmed',
      deadlineCancellation: { reason: 'budget_exceeded', deadlineAt: executionDeadlineAt, triggeredAt },
      releaseProof: { confirmed: true, activeProcessCount: 0, state: 'absent', checkedAt: new Date().toISOString(), deadlineExceeded: true, cancelled: true, ownerLost: false } };
    const existingCancellation = { requestedAt: ready.startedAt, context: { trigger: 'explicit_cancel' } };
    const record = { runId, missionId, provider: 'claude-code', process: processIdentity, executionDeadlineAt,
      startedAt: ready.startedAt, status: prior === 'typed' ? 'failed' : 'running',
      diagnostics: prior === 'explicit' ? { cancellation: existingCancellation } : {},
      error: prior === 'typed' ? { code: 'CLAUDE_TRANSPORT_ERROR', message: 'original transport failure' } : null };
    await writeFile(processIdentity.readyPath, JSON.stringify(ready));
    await writeFile(processIdentity.receiptPath, JSON.stringify(receipt));
    await writeFile(path.join(runsDir, runId + '.json'), JSON.stringify(record));
    const recovered = await client.readRun(runId);
    assert.equal(recovered.resourceRelease.confirmed, true);
    if (prior === 'none') {
      assert.equal(recovered.diagnostics.cancellation.context.trigger, 'budget_exceeded');
      assert.equal(recovered.diagnostics.cancellation.context.triggeredAt, triggeredAt);
      assert.equal(recovered.status, 'cancelled');
    } else if (prior === 'explicit') assert.deepEqual(recovered.diagnostics.cancellation, existingCancellation);
    else { assert.deepEqual(recovered.error, record.error); assert.equal(recovered.diagnostics.cancellation, undefined); }
  }

  // A main session can continue under confinement, but only from its released
  // owning run. Requested identity never substitutes for observed stream identity.
  {
    const sessionRoot = await realpath(root), sessionWorkspace = path.join(sessionRoot, 'session-workspace');
    await mkdir(sessionWorkspace);
    const sessionClient = createClaudeClient({ command: 'claude-test', fenceRegistryDir,
      bridgeDir: path.join(sessionRoot, 'session-bridge'), hostConfigDir: path.join(sessionRoot, 'missing-host'),
      experimentIsolation: true, experimentRoot: sessionRoot, spawnImpl,
      execFileImpl: (command, args, options, callback) => execFileImpl(command,
        args[0] === '--safe-mode' ? args.slice(1) : args, options, callback) });
    const environment = { OPERATOR_AGENT_ROLE: 'iteration', OPERATOR_AGENT_ROOTS: JSON.stringify({ workspace: sessionWorkspace }) };
    await sessionClient.start({ runId: 'SESSION_FIRST', missionId: 'MIS_SESSION', workspace: sessionWorkspace, goal: 'first', environment });
    const first = await waitFor(() => sessionClient.readRun('SESSION_FIRST'), value => Boolean(value.diagnostics?.close));
    const count = spawnCalls.length;
    for (const input of [
      { resumeThreadId: 'session-test' },
      { resumeThreadId: 'foreign-session', resumeSourceRunId: 'SESSION_FIRST' },
      { resumeThreadId: 'session-test', resumeSourceRunId: '../SESSION_FIRST' },
      { missionId: 'MIS_FOREIGN', resumeThreadId: 'session-test', resumeSourceRunId: 'SESSION_FIRST' },
    ]) await assert.rejects(sessionClient.start({ runId: 'SESSION_REJECTED', missionId: 'MIS_SESSION',
      workspace: sessionWorkspace, goal: 'hold', environment, ...input }), { code: 'AGENT_SESSION_RESUME_SOURCE_INVALID' });
    assert.equal(spawnCalls.length, count);
    await sessionClient.start({ runId: 'SESSION_SECOND', missionId: 'MIS_SESSION', workspace: sessionWorkspace, goal: 'hold', environment,
      resumeThreadId: 'session-test', resumeSourceRunId: 'SESSION_FIRST' });
    const continuation = spawnCalls.at(-1), pending = await sessionClient.readRun('SESSION_SECOND');
    assert.equal(continuation.env.CLAUDE_CONFIG_DIR, first.claudeConfigDir);
    assert.notEqual(pending.settingsPath, first.settingsPath);
    assert.equal(pending.requestedResumeThreadId, 'session-test');
    assert.equal(pending.resumeSourceRunId, 'SESSION_FIRST');
    assert.equal(pending.sessionId, null);
    assert.equal(pending.enforcedSurface.experimentIsolation.resumeHintDiscarded, false);
    assert.equal(pending.enforcedSurface.experimentIsolation.session, 'resume-requested');
    assert.ok(continuation.args.includes('--resume'));
    continuation.child.stdout.write(JSON.stringify({ type: 'system', subtype: 'init', session_id: 'foreign-session' }) + '\n');
    const rejected = await waitFor(() => sessionClient.readRun('SESSION_SECOND'), value => Boolean(value.diagnostics?.close));
    assert.equal(rejected.status, 'failed');
    assert.equal(rejected.error.code, 'AGENT_SESSION_RESUME_MISMATCH');
    assert.equal(classifyClaudeFailure(rejected).retryable, false);
    assert.equal(spawnCalls.length, count + 1, 'mismatched continuation never starts a fresh fallback');
    await sessionClient.start({ runId: 'SESSION_MISSING', missionId: 'MIS_SESSION', workspace: sessionWorkspace, goal: 'hold', environment,
      resumeThreadId: 'session-test', resumeSourceRunId: 'SESSION_FIRST' });
    const missing = spawnCalls.at(-1);
    missing.child.stderr.end('No conversation found'); missing.child.stdout.end(); missing.child.emit('close', 1, null);
    const unavailable = await waitFor(() => sessionClient.readRun('SESSION_MISSING'), value => Boolean(value.diagnostics?.close));
    assert.equal(unavailable.status, 'failed');
    assert.equal(unavailable.error.code, 'AGENT_SESSION_RESUME_FAILED');
    assert.equal(classifyClaudeFailure(unavailable).retryable, false);
    assert.equal(spawnCalls.length, count + 2, 'missing continuation never starts a fresh fallback');
  }

  // Actual CLI arguments pin one private, run-bound stdio server. Tool metadata
  // is a separate channel and cannot be read while the owning process is active.
  {
    const workspace = path.join(root, 'tool-workspace');
    await mkdir(workspace);
    const runId = 'claude_TOOLS', missionId = 'MIS_TOOLS';
    const mission = { id: missionId };
    const context = {
      schemaVersion: 'operator-studio.agent-tools/v1', runId, missionId,
      projectId: null, roundId: null, semanticDigest: null,
      planningContext: buildIterationPlanningContext({ mission, runId }),
      requiredFiles: ['run.py'], deadlineAt: new Date(Date.now() + 60_000).toISOString(),
      sections: { task: {}, evidence: {}, experience: {},
        method: { id: 'operator-experiment', version: 1, content: 'Use existing admission.', digest: contentDigest('Use existing admission.') } },
    };
    context.contextDigest = contentDigest(canonicalJson(context));
    await client.start({ runId, missionId, goal: 'hold', workspace, candidateTools: context,
      analysisEndpoint: 'http://127.0.0.1:4295/api/operator-tests/analysis',
      environment: { OPERATOR_AGENT_ROLE: 'iteration', OPERATOR_AGENT_ROOTS: JSON.stringify({ workspace }) } });
    const call = spawnCalls.at(-1), active = await client.readRun(runId);
    const flag = name => call.args[call.args.indexOf(name) + 1];
    const names = ['read_context', 'check_candidate', 'submit_candidate', 'request_analysis'].map(name => 'mcp__operator__' + name);
    assert.equal(flag('--tools'), 'Read,Write,Edit');
    assert.ok(call.args.includes('--restricted'));
    assert.equal(call.args.includes('--safe-mode'), false);
    assert.deepEqual(flag('--allowedTools').split(',').slice(-4), names);
    assert.ok(call.args.includes('--strict-mcp-config'));
    assert.equal(call.args.includes('--add-dir'), false);
    assert.deepEqual(active.enforcedSurface.mcpTools, names);
    assert.equal(active.operatorTools.contextDigest, context.contextDigest);
    const config = JSON.parse(await readFile(flag('--mcp-config'), 'utf8'));
    assert.deepEqual(Object.keys(config.mcpServers), ['operator']);
    assert.equal(config.mcpServers.operator.command, process.execPath);
    assert.deepEqual(config.mcpServers.operator.args.slice(1),
      ['--stdio', active.operatorTools.contextPath, active.operatorTools.inputDigest]);
    const envelope = JSON.parse(await readFile(active.operatorTools.contextPath, 'utf8'));
    assert.equal(envelope.analysisEndpoint, 'http://127.0.0.1:4295/api/operator-tests/analysis');
    assert.equal(active.operatorTools.toolNames.length, 4);
    const settings = JSON.parse(await readFile(flag('--settings'), 'utf8'));
    assert.deepEqual(settings.claudeMdExcludes, ['**']);
    assert.equal(settings.disableAllHooks, true);
    assert.equal(settings.permissions.blockReadsOutsideWorkingDirectories, true);
    assert.ok(settings.permissions.deny.includes('Edit(' + claudeRulePath(call.env.CLAUDE_CONFIG_DIR) + '/**)'));
    await writeFile(active.operatorTools.submissionPath, '{}');
    assert.equal((await client.readRun(runId)).candidateSubmissionError, undefined, 'active process cannot expose even a malformed handoff');
    call.child.stdout.end();
    call.child.emit('close', 0, null);
    const released = await waitFor(() => client.readRun(runId), isExecutionReleased);
    assert.equal(released.candidateSubmissionError.code, 'AGENT_TOOL_SUBMISSION_INVALID');
    assert.equal(released.candidateSubmission, undefined);
    const spawnCount = spawnCalls.length;
    await assert.rejects(client.start({ runId: 'claude_WRONG', missionId, workspace, candidateTools: context }),
      error => error.code === 'AGENT_TOOL_CONTEXT_CONFLICT');
    assert.equal(spawnCalls.length, spawnCount, 'foreign context fails before provider launch');
    const oldClient = createClaudeClient({ command: 'claude-old', fenceRegistryDir, bridgeDir: path.join(root, 'old-bridge'),
      hostConfigDir: path.join(root, 'missing-host'), spawnImpl,
      execFileImpl: (command, args, options, callback) => args[0] === '--help'
        ? callback(null, '--safe-mode --tools', '') : execFileImpl(command, args, options, callback) });
    await assert.rejects(oldClient.start({ runId, missionId, workspace, candidateTools: context }),
      error => error.code === 'CLAUDE_CANDIDATE_TOOLS_UNSUPPORTED');
    assert.equal(spawnCalls.length, spawnCount, 'unsupported CLI cannot launch the model with unavailable tools');
  }

  console.log('[claude-runtime] CLI lifecycle, permission denial retention, boundary and managed authentication projection passed');
} finally {
  // Windows 上未结束的运行仍可能在写 run 记录/事件文件，与清理抢跑会抛 ENOTEMPTY，
  // 把真正的断言失败盖成一条目录报错。重试让失败信息始终是断言本身。
  await rm(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 50 });
}
