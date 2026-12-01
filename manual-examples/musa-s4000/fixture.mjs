// Scripted Anthropic Messages responses for the installed Claude Code and
// product MCP tools. The product queue, MUSA device, sources and feedback are real.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createServer } from 'node:http';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { readLeanRunConfiguration, runLeanIteration } from '../../scripts/run-lean-iteration.mjs';

const [configPath, ...extra] = process.argv.slice(2);
if (!configPath || extra.length) throw new Error('Usage: node manual-examples/musa-s4000/fixture.mjs <absolute lean.json>');
const { config } = await readLeanRunConfiguration(configPath);
const contextTool = 'mcp__operator__read_context';
const submitTool = 'mcp__operator__submit_candidate';
const model = 'claude-sonnet-4-5-20250929';
const proposals = [
  {
    source: 'import torch\n\n\ndef run(inputs):\n    return torch.relu(inputs["x"] * 1.25 + inputs["y"] * 0.75 - 0.125)\n',
    hypothesis: 'The redundant output clone costs a device copy. Remove it while retaining identical elementwise arithmetic.',
    testReason: 'Exercise the same FP32 oracle and both unchanged measurement profiles after removing the output copy.',
  },
  {
    source: 'import torch\n\n\ndef run(inputs):\n    value = torch.add(inputs["x"].mul(1.25), inputs["y"], alpha=0.75)\n    return value.sub_(0.125).relu_()\n',
    hypothesis: 'A scaled add can combine the y multiplication and the add. Reuse its temporary for bias and ReLU.',
    testReason: 'Check the reassociated FP32 arithmetic and unchanged inputs against the independent oracle, then measure both profiles.',
  },
];
const seen = { firstSourceRead: false, secondFeedbackRead: false, submittedRounds: [], rounds: [] };
const hash = value => createHash('sha256').update(value).digest('hex');
const textContent = content => typeof content === 'string' ? content
  : (content || []).filter(block => block.type === 'text').map(block => block.text).join('\n');
let sequence = 0;

function respond(response, data, id, block) {
  const usage = { input_tokens: 1, output_tokens: 1 };
  const stop = block.type === 'tool_use' ? 'tool_use' : 'end_turn';
  const message = { id, type: 'message', model: data.model || model, role: 'assistant', content: [block],
    stop_reason: stop, stop_sequence: null, usage };
  if (!data.stream) {
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(message));
    return;
  }
  response.writeHead(200, { 'content-type': 'text/event-stream', 'cache-control': 'no-cache' });
  const emit = (type, fields) => response.write('event: ' + type + '\ndata: ' + JSON.stringify({ type, ...fields }) + '\n\n');
  emit('message_start', { message: { ...message, content: [], stop_reason: null } });
  const start = block.type === 'tool_use' ? { ...block, input: {} } : { type: 'text', text: '' };
  const delta = block.type === 'tool_use' ? { type: 'input_json_delta', partial_json: JSON.stringify(block.input) }
    : { type: 'text_delta', text: block.text };
  emit('content_block_start', { index: 0, content_block: start });
  emit('content_block_delta', { index: 0, delta });
  emit('content_block_stop', { index: 0 });
  emit('message_delta', { delta: { stop_reason: stop, stop_sequence: null }, usage: { output_tokens: 1 } });
  emit('message_stop', {}); response.end();
}

// Claude Code appends a system reminder after the canonical MCP JSON line.
const structuredReceipt = text => JSON.parse(text.trimStart().split(/\r?\n/u, 1)[0]);

function candidateReply(data) {
  const messages = data.messages || [];
  const prompt = messages.filter(message => message.role === 'user').map(message => textContent(message.content))
    .findLast(text => text.includes('HOST ROUND CONTROL (JSON):'));
  assert(prompt, 'Missing the original controlled generation prompt.');
  const control = JSON.parse(prompt.match(/^HOST ROUND CONTROL \(JSON\): ([^\r\n]+)$/m)?.[1]);
  const workspace = prompt.match(/^Workspace: ([^\r\n]+)$/m)?.[1];
  assert(workspace && path.isAbsolute(workspace), 'Missing the owned Workspace identity.');
  const tools = new Set((data.tools || []).map(item => item.name));
  assert(tools.has(contextTool) && tools.has('Read') && tools.has('Write'), 'Missing native Read/Write or the bound context tool.');
  const blocks = messages.flatMap(message => Array.isArray(message.content) ? message.content : []);
  const identity = hash(control.runId).slice(0, 16);
  const idFor = operation => 'toolu_saj_' + operation + '_' + identity;
  const use = (operation, name, input) => ({ type: 'tool_use', id: idFor(operation), name, input });
  const result = operation => {
    const block = blocks.findLast(item => item.type === 'tool_result' && item.tool_use_id === idFor(operation));
    if (!block) return null;
    assert(!block.is_error, operation + ' tool failed: ' + textContent(block.content).slice(0, 1000));
    return textContent(block.content);
  };
  const contextText = result('context');
  if (contextText == null) return use('context', contextTool, { section: 'evidence' });
  const context = structuredReceipt(contextText);
  const index = context.value?.evidenceIndex;
  assert.equal(context.section, 'evidence');
  assert.equal(context.binding.runId, control.runId);
  assert.equal(context.binding.roundId, control.roundId);
  assert.equal(index?.runId, context.binding.runId);
  assert.equal(index?.missionId, context.binding.missionId);
  assert.equal(index?.roundId, context.binding.roundId);
  const round = index.feedbackCount + 1;
  assert(round === 1 || round === 2, 'Unexpected number of original feedback records.');
  const runPy = path.join(workspace, 'run.py');
  const source = result('source');
  if (source == null) return use('source', 'Read', { file_path: runPy });
  assert(source.includes('def run'), 'The owned source was absent from native Read.');
  if (round === 1) seen.firstSourceRead = true;
  if (round === 2) {
    const feedback = result('feedback');
    if (feedback == null) return use('feedback', 'Read', { file_path: path.join(path.dirname(index.path), 'feedback-1.json') });
    const prior = seen.rounds[0];
    assert(prior && feedback.includes(prior.sourceRunId) && feedback.includes(prior.patchDigest),
      'Second round did not read the first submitted candidate feedback.');
    seen.secondFeedbackRead = true;
  }
  const start = context.value.workspaceStart?.experimentStart;
  const parent = start?.parent?.status === 'measured'
    ? { sourceRunId: start.parent.binding.sourceRunId, patchDigest: start.patchDigest } : null;
  const { source: content, hypothesis, testReason } = proposals[round - 1];
  const wrote = result('write');
  if (wrote == null) return use('write', 'Write', { file_path: runPy, content });
  const submitted = result('submit');
  if (submitted == null) return use('submit', submitTool, { iterationPlan: {
    schemaVersion: 'operator-studio.agent-directed-candidate/v1', parent, hypothesis, testReason,
  } });
  const { accepted, receipt } = structuredReceipt(submitted);
  assert.equal(accepted, true);
  assert.equal(receipt.binding.runId, context.binding.runId);
  assert.equal(receipt.binding.contextDigest, context.binding.contextDigest);
  assert.match(receipt.patchDigest, /^sha256:[a-f0-9]{64}$/);
  if (!seen.submittedRounds.includes(round)) {
    seen.submittedRounds.push(round);
    seen.rounds.push({ sourceRunId: receipt.binding.runId, roundId: receipt.binding.roundId,
      patchDigest: receipt.patchDigest, receiptDigest: receipt.receiptDigest, parent,
      evidenceIndex: index });
  }
  return { type: 'text', text: 'Candidate submitted. The product will run its original frozen tests.' };
}

const server = createServer(async (request, response) => {
  try {
    const route = new URL(request.url, 'http://127.0.0.1').pathname;
    if (request.method !== 'POST' || !['/v1/messages', '/v1/messages/count_tokens'].includes(route)) {
      response.writeHead(404).end(); return;
    }
    let body = '';
    for await (const chunk of request) body += chunk;
    const data = JSON.parse(body);
    if (route.endsWith('/count_tokens')) {
      response.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":1}'); return;
    }
    const hasSubmit = (data.tools || []).some(item => item.name === submitTool);
    const block = hasSubmit ? candidateReply(data) : { type: 'text', text: 'Local verification fixture.' };
    respond(response, data, 'msg_saj_' + ++sequence, block);
  } catch (error) {
    response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({
      type: 'error', error: { type: 'invalid_request_error', message: error.message },
    }));
  }
});

await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
Object.assign(process.env, {
  OPERATOR_RUNTIME_MODE: 'claude-code',
  OPERATOR_TEST_BACKEND: 'local-musa',
  OPERATOR_AUTO_TICK: '1',
  ANTHROPIC_API_KEY: '',
  CLAUDE_CODE_OAUTH_TOKEN: '',
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + server.address().port,
  ANTHROPIC_AUTH_TOKEN: 'loopback-fixture-only',
  ANTHROPIC_MODEL: model,
  ANTHROPIC_DEFAULT_OPUS_MODEL: model,
  ANTHROPIC_DEFAULT_SONNET_MODEL: model,
  ANTHROPIC_DEFAULT_HAIKU_MODEL: model,
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_AUTOUPDATER: '1',
});
try {
  const result = await runLeanIteration(configPath);
  const retain = (name, bytes) => writeFile(path.join(config.runRoot, name), bytes, { flag: 'wx' });
  await retain('fixture.json', JSON.stringify(seen, null, 2) + '\n');
  assert.equal(result.status, 'scope_completed', JSON.stringify(result.failure));
  assert.equal(seen.firstSourceRead, true);
  assert.equal(seen.secondFeedbackRead, true);
  assert.deepEqual(seen.submittedRounds, [1, 2]);
  const index = seen.rounds[1].evidenceIndex;
  const indexBytes = await readFile(index.path);
  assert.equal('sha256:' + hash(indexBytes), index.digest);
  const feedbackBytes = await readFile(path.join(path.dirname(index.path), 'feedback-1.json'));
  await Promise.all([
    retain('round-2-evidence-index.md', indexBytes),
    retain('round-2-feedback-1.json', feedbackBytes),
  ]);
  console.log(JSON.stringify({ missionId: result.missionId, status: result.status, ...seen }));
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
