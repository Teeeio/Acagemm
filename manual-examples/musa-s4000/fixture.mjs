// Scripted Anthropic Messages responses for the real Claude Code and product
// MCP tools. The test queue, MUSA device, sources and feedback are real.
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { readLeanRunConfiguration, runLeanIteration } from '../../scripts/run-lean-iteration.mjs';

const [configPath, ...extra] = process.argv.slice(2);
if (!configPath || extra.length) throw new Error('Usage: node manual-examples/musa-s4000/fixture.mjs <absolute lean.json>');
const { config } = await readLeanRunConfiguration(configPath);
const tool = {
  read: 'mcp__operator__read_material',
  write: 'mcp__operator__write_candidate',
};
const proposals = {
  1: {
    source: 'import torch\n\n\ndef run(inputs):\n    return torch.relu(inputs["x"] * 1.25 + inputs["y"] * 0.75 - 0.125)\n',
    hypothesis: 'The redundant output clone costs a device copy. Remove it while retaining identical elementwise arithmetic.',
    testReason: 'Exercise the same FP32 oracle and both unchanged measurement profiles after removing the output copy.',
  },
  2: {
    source: 'import torch\n\n\ndef run(inputs):\n    value = torch.add(inputs["x"].mul(1.25), inputs["y"], alpha=0.75)\n    return value.sub_(0.125).relu_()\n',
    hypothesis: 'A scaled add can combine the y multiplication and the add. Reuse its temporary for bias and ReLU.',
    testReason: 'Check the reassociated FP32 arithmetic and unchanged inputs against the independent oracle, then measure both profiles.',
  },
};
const feedbackName = 'evidence:feedback-1.json';
const seen = { firstSourceRead: false, secondFeedbackRead: false, submittedRounds: [] };
let sequence = 0;

function respond(response, data, id, block) {
  const usage = { input_tokens: 1, output_tokens: 1 };
  const stop = block.type === 'tool_use' ? 'tool_use' : 'end_turn';
  const message = { id, type: 'message', model: data.model, role: 'assistant', content: [block],
    stop_reason: stop, stop_sequence: null, usage };
  if (!data.stream) {
    response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(message));
    return;
  }
  response.writeHead(200, { 'content-type': 'text/event-stream' });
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
    let block = { type: 'text', text: 'Local verification fixture.' };
    const available = new Map((data.tools || []).map(item => [item.name, item]));
    if (available.has(tool.write)) {
      const materials = available.get(tool.read)?.input_schema?.properties?.name?.enum || [];
      const round = materials.includes(feedbackName) ? 2 : 1;
      const resultFor = id => (data.messages || []).flatMap(item => Array.isArray(item.content) ? item.content : [])
        .findLast(item => item.type === 'tool_result' && item.tool_use_id === id);
      const readId = 'toolu_saj_read_' + round, writeId = 'toolu_saj_write_' + round;
      const readReceipt = resultFor(readId), writeReceipt = resultFor(writeId);
      if (!readReceipt) {
        const name = round === 2 ? feedbackName : 'source:run.py';
        assert(materials.includes(name), 'Bound source or feedback tool was absent.');
        block = { type: 'tool_use', id: readId, name: tool.read, input: { name } };
      } else if (!writeReceipt) {
        assert(!readReceipt.is_error, 'The bound source/feedback read failed.');
        if (round === 2) {
          const feedback = JSON.stringify(readReceipt.content);
          assert(feedback.includes('sourceRunId') && feedback.includes('patchDigest'), 'First-round feedback lacked candidate identity.');
          seen.secondFeedbackRead = true;
        } else {
          assert(JSON.stringify(readReceipt.content).includes('def run'), 'The original source was absent from the tool receipt.');
          seen.firstSourceRead = true;
        }
        if (!seen.submittedRounds.includes(round)) seen.submittedRounds.push(round);
        block = { type: 'tool_use', id: writeId, name: tool.write, input: proposals[round] };
      } else {
        assert(!writeReceipt.is_error, 'The bound candidate submission failed.');
      }
    }
    respond(response, data, 'msg_saj_' + ++sequence, block);
  } catch (error) {
    response.writeHead(400, { 'content-type': 'application/json' }).end(JSON.stringify({
      type: 'error', error: { type: 'invalid_request_error', message: error.message },
    }));
  }
});

await new Promise((resolve, reject) => server.once('error', reject).listen(0, '127.0.0.1', resolve));
delete process.env.ANTHROPIC_API_KEY;
delete process.env.CLAUDE_CODE_OAUTH_TOKEN;
Object.assign(process.env, {
  OPERATOR_RUNTIME_MODE: 'claude-code',
  OPERATOR_TEST_BACKEND: 'local-musa',
  OPERATOR_AUTO_TICK: '1',
  OPERATOR_COMPACT_AGENT: '1',
  OPERATOR_FIRST_SUBMISSION_ONLY: '1',
  ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + server.address().port,
  ANTHROPIC_AUTH_TOKEN: 'loopback-fixture-only',
  ANTHROPIC_MODEL: 'claude-sonnet-4-6',
  ANTHROPIC_DEFAULT_SONNET_MODEL: 'claude-sonnet-4-6',
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1',
  DISABLE_AUTOUPDATER: '1',
});
try {
  const result = await runLeanIteration(configPath);
  await writeFile(path.join(config.runRoot, 'fixture.json'), JSON.stringify(seen, null, 2) + '\n', { flag: 'wx' });
  assert.equal(result.status, 'scope_completed', JSON.stringify(result.failure));
  assert.deepEqual(seen, { firstSourceRead: true, secondFeedbackRead: true, submittedRounds: [1, 2] });
  console.log(JSON.stringify({ missionId: result.missionId, status: result.status, ...seen }));
} finally {
  server.closeAllConnections();
  await new Promise(resolve => server.close(resolve));
}
