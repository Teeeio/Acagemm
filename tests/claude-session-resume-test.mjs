import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdir, mkdtemp, realpath, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { randomUUID } from 'node:crypto';
import { setTimeout as delay } from 'node:timers/promises';
import { createClaudeClient } from '../client-runtime/claude-client.mjs';
import { canonicalJson, contentDigest } from '../client-runtime/execution-package-contract.mjs';
import { buildIterationPlanningContext } from '../client-runtime/candidate-generation/iteration-plan.mjs';

// Installed CLI + real session persistence/MCP. All model responses come from
// this loopback fixture; no provider credential, model request or GPU is used.
const evidenceParent = process.env.OPERATOR_ISOLATION_EVIDENCE_DIR || os.tmpdir();
if (!path.isAbsolute(evidenceParent)) throw new Error('Evidence directory must be absolute');
await mkdir(evidenceParent, { recursive: true });
const root = await realpath(await mkdtemp(path.join(evidenceParent, 'claude-session-resume-')));
const workspace = path.join(root, 'workspace'), bridgeDir = path.join(root, 'bridge');
await mkdir(workspace);
const nonce = randomUUID(), firstUser = 'FIRST_USER_' + nonce, firstAnswer = 'FIRST_ANSWER_' + nonce;
const nextUser = 'SECOND_USER_' + nonce, methods = ['FIRST_METHOD_' + nonce, 'SECOND_METHOD_' + nonce];
const missionId = 'session-resume-fixture', bodies = [];
let round = 0, stage = 0;
const server = createServer(async (req, res) => {
  let raw = ''; for await (const chunk of req) raw += chunk;
  const body = raw ? JSON.parse(raw) : {};
  if (req.url?.includes('count_tokens')) { res.writeHead(200, { 'content-type': 'application/json' }); res.end('{"input_tokens":100}'); return; }
  if (!req.url?.startsWith('/v1/messages')) { res.writeHead(404); res.end('{}'); return; }
  bodies.push({ round, body });
  const tool = stage++ === 0;
  const blocks = tool ? [{ type: 'tool_use', id: 'method_round_' + round, name: 'mcp__operator__read_context', input: { section: 'method' } }]
    : [{ type: 'text', text: round === 0 ? firstAnswer : 'RESUMED_WITH_CURRENT_CONTEXT' }];
  const message = { id: 'msg_fixture_' + bodies.length, type: 'message', role: 'assistant', model: 'claude-sonnet-4-5-20250929',
    content: blocks, stop_reason: tool ? 'tool_use' : 'end_turn', stop_sequence: null, usage: { input_tokens: 10, output_tokens: 10 } };
  if (!body.stream) { res.writeHead(200, { 'content-type': 'application/json' }); res.end(JSON.stringify(message)); return; }
  res.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const event = (type, data) => res.write(`event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`);
  event('message_start', { message: { ...message, content: [], stop_reason: null } });
  blocks.forEach((block, index) => {
    event('content_block_start', { index, content_block: tool ? { ...block, input: {} } : { type: 'text', text: '' } });
    event('content_block_delta', { index, delta: tool ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) } : { type: 'text_delta', text: block.text } });
    event('content_block_stop', { index });
  });
  event('message_delta', { delta: { stop_reason: message.stop_reason, stop_sequence: null }, usage: { output_tokens: 10 } });
  event('message_stop', {}); res.end();
});
await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
const client = createClaudeClient({ experimentIsolation: true, experimentRoot: root, bridgeDir,
  hostConfigDir: path.join(root, 'empty-host'), fenceRegistryDir: path.join(root, 'retirement-fences') });
const environment = { ANTHROPIC_BASE_URL: `http://127.0.0.1:${server.address().port}`, ANTHROPIC_API_KEY: '',
  ANTHROPIC_AUTH_TOKEN: 'local-fixture-not-a-secret', CLAUDE_CODE_OAUTH_TOKEN: '', ANTHROPIC_MODEL: 'claude-sonnet-4-5-20250929',
  ANTHROPIC_DEFAULT_OPUS_MODEL: 'claude-sonnet-4-5-20250929', ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-sonnet-4-5-20250929',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1', OPERATOR_AGENT_ROLE: 'iteration', OPERATOR_AGENT_ROOTS: JSON.stringify({ workspace }) };
const runs = [], contexts = [], started = Date.now();
let activeRunId = null;
try {
  for (round = 0; round < 2; round++) {
    stage = 0;
    const runId = 'claude_SESSION_' + round, roundId = missionId + ':round:' + (round + 1);
    const context = { schemaVersion: 'operator-studio.agent-tools/v1', runId, missionId, projectId: null, roundId,
      semanticDigest: null, deadlineAt: new Date(Date.now() + 90000).toISOString(), requiredFiles: [],
      planningContext: buildIterationPlanningContext({ mission: { id: missionId }, runId, roundId, requireValidatedPlan: true }),
      sections: { task: {}, evidence: {}, experience: {}, method: { id: 'operator-experiment', version: 2,
        content: methods[round], digest: contentDigest(methods[round]) } } };
    context.contextDigest = contentDigest(canonicalJson(context)); contexts.push(context);
    activeRunId = runId;
    await client.start({ runId, missionId, workspace, environment, candidateTools: context,
      goal: round === 0 ? firstUser : nextUser,
      ...(round ? { resumeThreadId: runs[0].sessionId, resumeSourceRunId: runs[0].runId } : {}) });
    const deadline = Date.now() + 90000;
    let record;
    while (Date.now() < deadline) {
      record = await client.readRun(runId);
      if (record.diagnostics?.close?.at) break;
      await delay(100);
    }
    assert.ok(record?.diagnostics?.close?.at, 'Installed CLI did not finish its local scripted turn');
    assert.equal(record.status, 'completed', JSON.stringify(record.error));
    assert.equal(record.resourceRelease?.confirmed, true);
    runs.push(record); activeRunId = null;
  }
  assert.ok(runs[0].sessionId);
  assert.equal(runs[1].sessionId, runs[0].sessionId, 'Resume must preserve the actually observed session identity');
  assert.equal(runs[1].requestedResumeThreadId, runs[0].sessionId);
  assert.equal(runs[1].resumeSourceRunId, runs[0].runId);
  assert.equal(runs[1].claudeConfigDir, runs[0].claudeConfigDir);
  assert.notEqual(runs[1].settingsPath, runs[0].settingsPath);
  assert.notEqual(runs[1].operatorTools.contextPath, runs[0].operatorTools.contextPath);
  const continued = bodies.filter(item => item.round === 1);
  assert.ok(continued.length >= 2);
  const inherited = JSON.stringify(continued[0].body.messages);
  assert.ok(inherited.includes(firstUser), 'First user turn must survive in the native session');
  assert.ok(inherited.includes(firstAnswer), 'First assistant turn must survive in the native session');
  assert.ok(inherited.includes(nextUser), 'The new round prompt must be appended to the resumed history');
  const returned = continued.flatMap(item => item.body.messages || []).flatMap(item => Array.isArray(item.content) ? item.content : [])
    .find(item => item.type === 'tool_result' && item.tool_use_id === 'method_round_1');
  assert.ok(returned && !returned.is_error, 'The resumed process must execute its current MCP server');
  const result = JSON.stringify(returned);
  assert.ok(result.includes(methods[1]) && result.includes(contexts[1].contextDigest) && result.includes(runs[1].runId));
  assert.ok(!result.includes(methods[0]), 'Old method output must not answer the new tool call');
  for (const [index, run] of runs.entries()) {
    const frozen = JSON.parse(await readFile(run.operatorTools.contextPath, 'utf8'));
    assert.equal(frozen.context.contextDigest, contexts[index].contextDigest, 'A later run cannot overwrite an earlier MCP context');
  }
  const report = { status: 'passed', root, durationMs: Date.now() - started, source: 'installed-cli-loopback-protocol-fixture',
    cliVersion: (await client.describe()).version, runs: runs.map(({ runId, sessionId, requestedResumeThreadId, resumeSourceRunId, claudeConfigDir, settingsPath }) =>
      ({ runId, sessionId, requestedResumeThreadId, resumeSourceRunId, claudeConfigDir, settingsPath })),
    nativeHistoryPreserved: true, nextPromptAppended: true, currentMcpContextObserved: true,
    previousContextUnchanged: true, localFixtureRequests: bodies.length, paidModelRequests: 0, gpuRuns: 0 };
  await writeFile(path.join(root, 'report.json'), JSON.stringify(report, null, 2));
  console.log(JSON.stringify(report));
} finally {
  if (activeRunId) await client.cancel(activeRunId).catch(() => {});
  await writeFile(path.join(root, 'request-bodies.json'), JSON.stringify(bodies, null, 2));
  server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
}
