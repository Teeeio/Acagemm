import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { execFile, spawn } from 'node:child_process';
import { mkdtemp, mkdir, readFile, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { prepareAgentCandidateMcp, readAgentCandidateSubmission, CANDIDATE_TOOL_NAMES } from '../client-runtime/agent-candidate-mcp.mjs';
import { verifyAgentCandidateSubmission } from '../client-runtime/application/agent-candidate-tools.mjs';
import { canonicalJson, contentDigest } from '../client-runtime/execution-package-contract.mjs';
import { observeCandidateSource } from '../client-runtime/candidate-generation/index.mjs';
import { buildIterationPlanningContext } from '../client-runtime/candidate-generation/iteration-plan.mjs';
import { buildBoundIterationHistory } from '../client-runtime/candidate-generation/history.mjs';
import { emptyExperienceStore, appendExperience, retrieveExperienceContext } from '../client-runtime/experience-contract.mjs';
import { workspaceManager } from '../client-runtime/workspace-manager.mjs';
import { trackOwnedFixtureChild, stopOwnedFixtureChild, assertOwnedTemporaryRoot } from './owned-fixture-lifecycle.mjs';

// Real Git and actual JSON-RPC stdio children. Historical numbers below are
// explicit CPU synthetic catalog fixtures, never GPU observations or verdicts.
const execFileAsync = promisify(execFile);
const sha = contentDigest;
const code = n => `def run(inputs):\n    return inputs * ${n}\n`;
const method = 'Use one source-bound plan. Unknown counters stay unknown; all tests belong to the existing product queue.';
let checks = 0, childrenStarted = 0, childrenClosed = 0, symlinkSkips = 0, loopbackHttpRequests = 0;
const started = performance.now();
const signContext = body => ({ ...body, contextDigest: sha(canonicalJson(body)) });
const bindingKeys = ['runId', 'missionId', 'projectId', 'roundId', 'semanticDigest', 'contextDigest'];
const toolValue = response => {
  assert.equal(response.error, undefined, JSON.stringify(response));
  assert.equal(response.result.content.length, 1);
  assert.equal(response.result.content[0].type, 'text');
  return JSON.parse(response.result.content[0].text);
};
const succeeds = response => { assert.notEqual(response.result?.isError, true, JSON.stringify(response)); return toolValue(response); };
const compact = value => {
  assert.doesNotMatch(JSON.stringify(value), /"(?:candidate|configurationEvidence|sourceObservation|resolvedEvidence|iterationPlan)"/,
    'Successful check/submit wire must not echo the host source/plan evidence.');
  return value;
};
const receiptSummary = receipt => ({ binding: receipt.binding, receiptDigest: receipt.receiptDigest,
  patchDigest: receipt.patchDigest, sourceSetDigest: receipt.sourceObservation.sourceSetDigest, submittedAt: receipt.submittedAt });
const fails = (response, expected) => {
  assert.equal(response.result?.isError, true, JSON.stringify(response));
  const value = toolValue(response); assert.equal(value.code, expected); return value;
};
async function runGit(workspace, args) {
  return execFileAsync('git', args, { cwd: workspace, windowsHide: true, timeout: 10_000,
    encoding: 'utf8', env: { ...process.env, GIT_TERMINAL_PROMPT: '0' } });
}
async function fixture({ deadlineAt = new Date(Date.now() + 60_000).toISOString(), requiredFiles = ['run.py', 'helper.py'], analysisEndpoint = null, knowledgeMode = null } = {}) {
  const root = await mkdtemp(path.join(os.tmpdir(), 'agent-candidate-mcp-'));
  const workspace = path.join(root, 'workspace'), directory = path.join(root, 'cli');
  const clients = [];
  const sourceCode = knowledgeMode ? n => `BLOCK = ${n}\n${code(1)}` : code;
  try {
    await mkdir(workspace); await mkdir(directory);
    await runGit(workspace, ['init', '-q']);
    await runGit(workspace, ['config', 'user.name', 'Candidate MCP CPU Test']);
    await runGit(workspace, ['config', 'user.email', 'candidate-mcp@test.invalid']);
    await runGit(workspace, ['config', 'core.autocrlf', 'false']);
    await runGit(workspace, ['config', 'core.quotePath', 'false']);
    await writeFile(path.join(workspace, 'run.py'), sourceCode(1));
    await writeFile(path.join(workspace, 'helper.py'), '# unchanged required CPU source\n');
    await writeFile(path.join(workspace, '.gitignore'), 'linked/\n');
    await runGit(workspace, ['add', '.']); await runGit(workspace, ['commit', '-qm', 'CPU baseline']);
    const physical = await realpath(workspace);
    const mission = { id: 'mission-mcp-cpu', projectId: 'project-mcp-cpu', semanticSnapshot: { digest: sha('CPU frozen semantics') } };
    const runId = 'generation-mcp-current', roundId = `${mission.id}:round:2`, priorRunId = 'generation-mcp-prior';
    await writeFile(path.join(workspace, 'run.py'), sourceCode(2));
    const priorManifest = await workspaceManager.captureDiff(physical);
    const prior = { id: 'candidate-cpu-prior', files: 'run.py', patchDigest: priorManifest.digest, sourceRunId: priorRunId };
    const observation = observeCandidateSource({ mission, candidate: prior,
      sourceFiles: { 'run.py': await readFile(path.join(workspace, 'run.py'), 'utf8') }, requiredFiles: ['run.py'] });
    assert.equal(observation.status, 'observed');
    const bound = { candidateDigest: prior.patchDigest, sourceRunId: priorRunId,
      runId: 'measurement-cpu-fixture', taskId: 'task-cpu-fixture', semanticDigest: mission.semanticSnapshot.digest };
    const oracleDigest = sha('CPU independent oracle fixture');
    const facts = { schemaVersion: 'operator-studio.round-facts/v1',
      previous: { missionId: mission.id, projectId: mission.projectId, runId: priorRunId,
        candidateDigest: prior.patchDigest, candidateSourceRunId: priorRunId, roundId: `${mission.id}:round:1` },
      target: { missionId: mission.id, projectId: mission.projectId, roundId },
      candidate: { id: prior.id, digest: prior.patchDigest, sourceRunId: priorRunId, sourceObservation: observation,
        hypothesis: 'CPU fixture prior hypothesis', change: 'CPU fixture prior source', iterationPlanning: { status: 'validated' } },
      benchmark: { status: 'observed', runId: bound.runId, backendTaskId: bound.taskId,
        semanticDigest: bound.semanticDigest, oracleDigest, comparisonBaselineRunId: 'baseline-cpu-fixture',
        profiles: [{ profile: 'primary', value: 52, unit: 'us', metric: 'latency_p50', settled: true, samples: 200,
          timing: { samplesUnit: 'count' } }], sourceBinding: { binding: bound,
          candidateSourceDigest: observation.files[0].sourceDigest, oracleDigest } },
      correctness: { status: 'not_observed' }, decision: { outcome: 'CPU fixture only' } };
    facts.history = buildBoundIterationHistory({}, mission, facts);
    let experienceContext = null, experimentStart = null, knowledgeIdentity = null;
    if (knowledgeMode) {
      const store = emptyExperienceStore(), now = new Date().toISOString();
      const guidance = appendExperience(store, { projectId: mission.projectId, title: 'CPU source-mapping guidance',
        content: 'GUIDANCE_MUST_NOT_BE_ECHOED_IN_CHECK', author: 'CPU tool fixture' }, { id: 'knowledge-mcp-fixture', now }).result.experience;
      knowledgeIdentity = { id: guidance.id, version: guidance.version };
      experienceContext = retrieveExperienceContext(store, { projectId: mission.projectId, missionId: mission.id, roundId }, { now });
      if (knowledgeMode === 'range') await writeFile(path.join(workspace, 'run.py'), sourceCode(1));
      const startingPatch = knowledgeMode === 'range' ? await workspaceManager.captureDiff(physical) : priorManifest;
      const sourceFiles = { 'run.py': sourceCode(knowledgeMode === 'range' ? 1 : 2), 'helper.py': await readFile(path.join(workspace, 'helper.py'), 'utf8') };
      experimentStart = { mode: knowledgeMode === 'range' ? 'initial' : knowledgeMode, patchDigest: startingPatch.digest,
        sourceObservation: observeCandidateSource({ mission, candidate: { patchDigest: startingPatch.digest, sourceRunId: runId },
          sourceFiles, requiredFiles: Object.keys(sourceFiles) }) };
    }
    const planningContext = buildIterationPlanningContext({ mission, roundFacts: facts, runId, roundId, requireValidatedPlan: true,
      ...(knowledgeMode ? { experienceContext, experimentStart } : {}) });
    const fact = planningContext.facts.find(item => item.name === 'benchmark.value');
    assert.ok(fact, 'Public builder must produce an actually resolvable bound catalog fact.');
    assert.equal(fact.value, 52); assert.equal(planningContext.priorAttempts.length, 1);
    await writeFile(path.join(workspace, 'run.py'), sourceCode(3));
    const context = signContext({ schemaVersion: 'operator-studio.agent-tools/v1', runId,
      missionId: mission.id, projectId: mission.projectId, roundId, semanticDigest: mission.semanticSnapshot.digest,
      planningContext, deadlineAt, requiredFiles,
      sections: { task: { title: 'CPU candidate handoff', entryFile: 'run.py' }, evidence: { planningContext },
        experience: { authority: 'frozen_untrusted_guidance', records: [] },
        method: { id: 'operator-experiment', version: 1, digest: sha(method), content: method } } });
    const args = () => ({ iterationPlan: { schemaVersion: 'operator-studio.iteration-plan/v1',
      hypothesis: 'Reuse input loads; this is an unmeasured optimization hypothesis.',
      changeScope: [{ file: 'run.py', symbol: knowledgeMode ? 'BLOCK' : 'run', change: knowledgeMode ? 'Change only BLOCK from 2 to 3 in this CPU source fixture.' : 'Reuse input values.' }],
      evidenceRefs: [{ factId: fact.id, claimedValue: fact.value }],
      expectedEffect: { metric: 'latency_p50', direction: 'decrease', reason: 'Fewer input loads may improve latency.' },
      falsification: 'Reject on correctness failure or no qualified latency improvement.',
      priorAttempts: [{ sourceRunId: priorRunId, candidateDigest: prior.patchDigest, difference: 'Change reuse instead of the prior layout.' }],
      assumptions: ['The bottleneck is not measured by this CPU test.'],
      ...(knowledgeMode ? { ...(knowledgeMode === 'range' ? {} : { experiment: { parentPatchDigest: priorManifest.digest, factor: 'run.py:L1:BLOCK',
        edit: { file: 'run.py', before: 'BLOCK = 2', after: 'BLOCK = 3' } } }), knowledgeUse: [{ knowledge: knowledgeIdentity,
        action: 'Use the supplied advice to choose one source-parameter experiment.',
        singleVariableIntent: { factor: 'run.py:L1:BLOCK', parameters: { BLOCK: 3 } },
        expectedObservation: 'Observe the qualified result; this fixture makes no device measurement.',
        failureCondition: 'Reject incorrect or slower results.',
        implementation: { changeScopeIndex: 0, experimentFactor: 'run.py:L1:BLOCK',
          ...(knowledgeMode === 'range' ? { sourceRange: { startLine: 1, endLine: 1 } } : {}) } }] } : {}) } });
    const prepared = await prepareAgentCandidateMcp({ directory, workspace: physical, context, analysisEndpoint });
    return { root, workspace: physical, directory, context, args, prepared, clients, knowledgeIdentity };
  } catch (error) {
    assertOwnedTemporaryRoot(root); await rm(root, { recursive: true, force: true }); throw error;
  }
}
async function withFixture(action, options) {
  const f = await fixture(options);
  try { return await action(f); }
  finally {
    for (const client of f.clients) await stopOwnedFixtureChild(client.child);
    assertOwnedTemporaryRoot(f.root); await rm(f.root, { recursive: true, force: true });
  }
}
async function stdio(f) {
  const config = JSON.parse(await readFile(f.prepared.configPath, 'utf8')).mcpServers.operator;
  assert.equal(config.type, 'stdio'); assert.equal(config.command, process.execPath);
  const environment = Object.fromEntries(['PATH', 'SystemRoot', 'WINDIR', 'TEMP', 'TMP', 'HOME', 'USERPROFILE', 'COMSPEC', 'PATHEXT', 'LANG']
    .filter(key => process.env[key] !== undefined).map(key => [key, process.env[key]]));
  environment.OPERATOR_HARDWARE_DISABLED = '1'; environment.GIT_TERMINAL_PROMPT = '0';
  const child = trackOwnedFixtureChild(spawn(config.command, config.args, {
    cwd: f.directory, env: environment, stdio: ['pipe', 'pipe', 'pipe'], windowsHide: true }));
  childrenStarted++;
  let stdout = '', stderr = '', pending = '', nextId = 0;
  const waiting = new Map();
  const closed = new Promise(resolve => child.once('close', (code, signal) => {
    childrenClosed++;
    for (const entry of waiting.values()) { clearTimeout(entry.timer); entry.reject(Error(`Owned MCP child closed (${code}, ${signal}): ${stderr}`)); }
    waiting.clear(); resolve({ code, signal });
  }));
  child.on('error', error => { for (const entry of waiting.values()) entry.reject(error); });
  child.stdin.on('error', () => {});
  child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
  child.stderr.on('data', data => { stderr += data; });
  child.stdout.on('data', data => {
    stdout += data; pending += data;
    let newline;
    while ((newline = pending.indexOf('\n')) >= 0) {
      const line = pending.slice(0, newline); pending = pending.slice(newline + 1);
      if (!line.trim()) continue;
      let response;
      try { response = JSON.parse(line); } catch (error) { for (const entry of waiting.values()) entry.reject(error); continue; }
      const entry = waiting.get(response.id);
      if (entry) { waiting.delete(response.id); clearTimeout(entry.timer); entry.resolve(response); }
    }
  });
  const exchange = (text, id, fragmented = false) => new Promise((resolve, reject) => {
    const timer = setTimeout(() => { waiting.delete(id); reject(Error(`Bounded CPU JSON-RPC request ${id} did not return.`)); }, 15_000);
    waiting.set(id, { resolve, reject, timer });
    if (fragmented) { const split = Math.floor(text.length / 2); child.stdin.write(text.slice(0, split)); child.stdin.write(text.slice(split) + '\n'); }
    else child.stdin.write(text + '\n');
  });
  const request = (method, params, fragmented = false) => {
    const id = ++nextId; return exchange(JSON.stringify({ jsonrpc: '2.0', id, method, ...(params ? { params } : {}) }), id, fragmented);
  };
  const client = { child, closed, request, raw: (text, id) => exchange(text, id),
    call: (name, args = {}) => request('tools/call', { name, arguments: args }),
    initialize: () => request('initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'cpu-test', version: '1' } }, true),
    async finish() {
      child.stdin.end(); let timer;
      try { return await Promise.race([closed, new Promise((_, reject) => { timer = setTimeout(() => reject(Error('Owned MCP child failed to exit after stdin closed.')), 3000); })]); }
      finally { clearTimeout(timer); }
    }, output: () => ({ stdout, stderr }) };
  f.clients.push(client); return client;
}
async function check(label, action) { await action(); checks++; console.log(`PASS ${label}`); }

await check('owned temporary cleanup uses the native temp root and refuses parent or sibling paths', () => {
  const temporary = os.tmpdir();
  assertOwnedTemporaryRoot(path.join(temporary, 'owned-cleanup-contract'));
  for (const outside of [temporary, path.dirname(temporary), `${temporary}-outside`]) {
    assert.throws(() => assertOwnedTemporaryRoot(outside), /cleanup must remain inside the owned temporary root/);
  }
});

await check('actual stdio initialize/list/frozen sections and a real Git candidate check', () => withFixture(async f => {
  const c = await stdio(f);
  assert.equal((await c.request('tools/list')).error.code, -32002);
  const initialized = await c.initialize(); assert.equal(initialized.result.protocolVersion, '2025-06-18');
  assert.deepEqual(initialized.result.capabilities, { tools: {} });
  const list = (await c.request('tools/list')).result.tools;
  assert.deepEqual(list.map(tool => tool.name), [...CANDIDATE_TOOL_NAMES]);
  assert.ok(list.every(tool => tool.inputSchema.additionalProperties === false));
  assert.equal((await c.request('arbitrary/command')).error.code, -32601);
  assert.equal((await c.raw('{', null)).error.code, -32700);
  for (const section of ['task', 'evidence', 'experience', 'method']) {
    const read = succeeds(await c.call('read_context', { section }));
    assert.equal(read.section, section); assert.deepEqual(read.value, f.context.sections[section]);
    assert.deepEqual(read.binding, Object.fromEntries(bindingKeys.map(key => [key, f.context[key]])));
  }
  assert.equal(f.prepared.audit.methodDigest, sha(method));
  fails(await c.call('read_context', { section: 'task', path: '../outside' }), 'AGENT_TOOLS_ARGUMENT_INVALID');
  fails(await c.call('run_test'), 'AGENT_TOOLS_UNKNOWN_TOOL');
  const before = await workspaceManager.captureDiff(f.workspace), value = succeeds(await c.call('check_candidate', f.args()));
  assert.equal(value.passed, true); assert.equal(value.patchDigest, before.digest);
  compact(value); assert.equal(value.planning.status, 'validated');
  for (const field of ['knowledgeUse', 'sourceEdit', 'controlledExperiment'])
    assert.equal(Object.hasOwn(value.planning, field), false, 'Legacy checks gain no fabricated usage or proof summary.');
  assert.match(value.sourceSetDigest, /^sha256:[a-f0-9]{64}$/);
  assert.equal((await c.finish()).code, 0);
  assert.deepEqual(await readAgentCandidateSubmission(f.prepared.audit), {});
}));
await check('actual stdio check exposes original planned source mapping and proof authority without echoing plans', async () => {
  for (const knowledgeMode of ['initial', 'controlled']) await withFixture(async f => {
    const c = await stdio(f); await c.initialize();
    const conflict = f.args();
    conflict.iterationPlan.knowledgeUse[0].singleVariableIntent.factor = 'EXACT_TILE bounds-mask selection for full-tile rows';
    const rejected = compact(succeeds(await c.call('check_candidate', conflict)));
    assert.equal(rejected.passed, false); assert.equal(rejected.code, 'CANDIDATE_KNOWLEDGE_MAPPING_CONFLICT');
    assert.equal(rejected.detail, 'knowledgeUse[0].singleVariableIntent.factor must exactly equal knowledgeUse[0].implementation.experimentFactor.');
    const checked = compact(succeeds(await c.call('check_candidate', f.args())));
    assert.equal(checked.passed, true); assert.equal(checked.planning.status, 'validated');
    assert.deepEqual(checked.planning.knowledgeUse, [{ knowledge: f.knowledgeIdentity, stage: 'planned', file: 'run.py',
      sourceEditMapped: true, parameterIdentity: knowledgeMode === 'controlled' ? 'bound' : 'unknown',
      causalIsolation: 'unknown', reason: 'Mapped source replacement; runtime causal isolation is unproven.' }]);
    assert.deepEqual(checked.planning[knowledgeMode === 'controlled' ? 'controlledExperiment' : 'sourceEdit'],
      knowledgeMode === 'controlled' ? { authority: 'single_source_numeric_parameter' } : { authority: 'source_reconstruction_only', mode: 'initial' });
    assert.equal(Object.hasOwn(checked.planning, knowledgeMode === 'controlled' ? 'sourceEdit' : 'controlledExperiment'), false);
    const withoutProof = f.args(); delete withoutProof.iterationPlan.experiment;
    const unproven = compact(succeeds(await c.call('check_candidate', withoutProof)));
    if (knowledgeMode === 'initial') {
      assert.equal(unproven.passed, true);
      assert.deepEqual(unproven.planning.knowledgeUse, [{ knowledge: f.knowledgeIdentity, stage: 'planned', file: 'run.py',
        sourceEditMapped: false, parameterIdentity: 'unknown', causalIsolation: 'unknown', reason: 'No verified original source edit proof.' }]);
      assert.equal(Object.hasOwn(unproven.planning, 'sourceEdit'), false);
    } else {
      assert.equal(unproven.passed, false); assert.equal(unproven.code, 'CANDIDATE_EXPERIMENT_REQUIRED');
    }
    for (const output of [checked, unproven, rejected]) {
      const wire = JSON.stringify(output);
      assert.doesNotMatch(wire, /BLOCK =|GUIDANCE_MUST_NOT_BE_ECHOED|Reuse input loads/u);
      assert.doesNotMatch(wire, /"(?:changeScope|evidenceRefs|facts|singleVariableIntent|implementation|parameters|before|after|controls|measuredParent)"/u);
    }
    assert.equal((await c.finish()).code, 0);
    assert.deepEqual(await readAgentCandidateSubmission(f.prepared.audit), {}, 'Checks never submit or promote a candidate.');
  }, { knowledgeMode });
});
await check('stdio range check and submission retain host change evidence without scalar or semantic authority', () => withFixture(async f => {
  const c = await stdio(f); await c.initialize();
  const checked = compact(succeeds(await c.call('check_candidate', f.args())));
  assert.equal(checked.passed, true);
  const use = checked.planning.knowledgeUse[0];
  assert.equal(use.sourceEditMapped, true); assert.equal(use.parameterIdentity, 'unknown');
  assert.equal(use.sourceApplication.authority, 'host_diff_source_range');
  assert.equal(use.sourceApplication.startLine, 1); assert.equal(use.sourceApplication.endLine, 1);
  assert.match(use.reason, /semantic adoption, branch execution and causal benefit remain unknown/);
  assert.doesNotMatch(JSON.stringify(checked), /BLOCK =|GUIDANCE_MUST_NOT_BE_ECHOED/);
  assert.equal(Object.hasOwn(checked.planning, 'controlledExperiment'), false);
  assert.equal(Object.hasOwn(checked.planning, 'sourceEdit'), false);
  const submitted = succeeds(await c.call('submit_candidate', f.args()));
  assert.equal(submitted.accepted, true);
  assert.equal((await c.finish()).code, 0);
  const receipt = await readAgentCandidateSubmission(f.prepared.audit);
  assert.equal(receipt.candidateSubmission.candidate.iterationPlan.knowledgeUse[0].implementation.sourceRange.startLine, 1);
}, { knowledgeMode: 'range' }));
await check('submit survives process exit with no final Agent JSON, and reconnect is idempotent', () => withFixture(async f => {
  const c = await stdio(f); await c.initialize();
  const submitted = succeeds(await c.call('submit_candidate', f.args()));
  assert.equal(submitted.accepted, true); assert.equal(submitted.idempotent, false);
  compact(submitted);
  const repeated = succeeds(await c.call('submit_candidate', f.args()));
  assert.equal(repeated.idempotent, true); assert.deepEqual(repeated.receipt, submitted.receipt);
  const changed = f.args(); changed.iterationPlan.hypothesis = 'A different metadata proposal.';
  fails(await c.call('submit_candidate', changed), 'AGENT_CANDIDATE_SUBMISSION_CONFLICT');
  assert.equal((await c.finish()).code, 0);
  const host = await readAgentCandidateSubmission(f.prepared.audit);
  assert.equal(host.candidateSubmissionError, undefined);
  assert.equal(verifyAgentCandidateSubmission({ submission: host.candidateSubmission, expected: f.prepared.audit }), true);
  assert.deepEqual(receiptSummary(host.candidateSubmission), submitted.receipt);
  assert.equal(host.candidateSubmission.candidate.files, 'run.py');
  assert.deepEqual(host.candidateSubmission.sourceObservation.files.map(file => file.path), ['helper.py', 'run.py']);
  assert.deepEqual(host.candidateSubmission.candidate.iterationPlan, f.args().iterationPlan);
  assert.ok(c.output().stdout.trim().split('\n').every(line => JSON.parse(line).jsonrpc === '2.0'), 'Only MCP responses exist; no provider final JSON is supplied.');
  const reconnect = await stdio(f); await reconnect.initialize();
  assert.deepEqual(succeeds(await reconnect.call('submit_candidate', f.args())), repeated);
  assert.equal((await reconnect.finish()).code, 0);
  assert.deepEqual((await readAgentCandidateSubmission({ ...f.prepared.audit, runId: 'foreign-run' })).candidateSubmissionError.code, 'AGENT_TOOL_SUBMISSION_INVALID');
  for (const key of ['acceptGate', 'correctness', 'benchmark', 'status']) assert.equal(host.candidateSubmission.candidate[key], undefined);
}));
await check('catalog conflict is refused and caller cannot add a path, deadline or executable tool', () => withFixture(async f => {
  const c = await stdio(f); await c.initialize();
  const invalid = f.args(); invalid.iterationPlan.evidenceRefs[0].claimedValue = 99;
  const checked = succeeds(await c.call('check_candidate', invalid));
  assert.equal(checked.passed, false); assert.equal(checked.code, 'CANDIDATE_ITERATION_PLAN_FACT_CONFLICT');
  fails(await c.call('submit_candidate', invalid), 'CANDIDATE_ITERATION_PLAN_FACT_CONFLICT');
  for (const extra of [{ path: '../outside.py' }, { deadlineAt: '2999-01-01T00:00:00Z' }, { command: 'shell' }])
    fails(await c.call('submit_candidate', { ...f.args(), ...extra }), 'AGENT_TOOLS_ARGUMENT_INVALID');
  fails(await c.call('submit_candidate', { ...f.args(), analysisRequest: { tools: ['shell'], reason: 'run code' } }), 'AGENT_TOOLS_ARGUMENT_INVALID');
  assert.equal((await c.finish()).code, 0);
  assert.deepEqual(await readAgentCandidateSubmission(f.prepared.audit), {});
}));
await check('pinned context changed before startup cannot initialize or create a sidecar', () => withFixture(async f => {
  const envelope = JSON.parse(await readFile(f.prepared.audit.contextPath, 'utf8'));
  envelope.context.sections.method.content = 'Changed method outside the pinned run.';
  await writeFile(f.prepared.audit.contextPath, canonicalJson(envelope));
  const c = await stdio(f); childEnd(c);
  const exit = await c.closed; assert.equal(exit.code, 1); assert.match(c.output().stderr, /AGENT_TOOL_CONTEXT_CHANGED/);
  assert.equal(c.output().stdout, ''); assert.deepEqual(await readAgentCandidateSubmission(f.prepared.audit), {});
}));
function childEnd(client) { client.child.stdin.end(); }
await check('configuration overlap and nonportable required paths fail before candidate publication', () => withFixture(async f => {
  await assert.rejects(prepareAgentCandidateMcp({ directory: path.join(f.workspace, 'private'), workspace: f.workspace, context: f.context }), { code: 'AGENT_TOOL_CONTEXT_SCOPE' });
  const body = structuredClone(f.context); delete body.contextDigest; body.requiredFiles = ['../outside.py'];
  const context = signContext(body), directory = path.join(f.root, 'unsafe-cli');
  const prepared = await prepareAgentCandidateMcp({ directory, workspace: f.workspace, context });
  const other = { ...f, directory, context, prepared }, c = await stdio(other); childEnd(c);
  const exit = await c.closed; assert.equal(exit.code, 1); assert.match(c.output().stderr, /AGENT_TOOLS_CONTEXT_INVALID/);
  assert.deepEqual(await readAgentCandidateSubmission(prepared.audit), {});
}));
await check('the original expired deadline rejects all tool work without renewing a receipt', () => withFixture(async f => {
  const c = await stdio(f); await c.initialize();
  for (const [name, args] of [['read_context', { section: 'task' }], ['check_candidate', f.args()], ['submit_candidate', f.args()]])
    fails(await c.call(name, args), 'AGENT_TOOLS_DEADLINE_EXPIRED');
  assert.equal((await c.finish()).code, 0);
  assert.deepEqual(await readAgentCandidateSubmission(f.prepared.audit), {});
}, { deadlineAt: new Date(Date.now() - 1000).toISOString() }));
await check('submission rereads changed source and never replaces an earlier source-bound receipt', () => withFixture(async f => {
  const c = await stdio(f); await c.initialize();
  const checked = succeeds(await c.call('check_candidate', f.args()));
  await writeFile(path.join(f.workspace, 'run.py'), code(4));
  const submitted = succeeds(await c.call('submit_candidate', f.args()));
  compact(checked); compact(submitted); assert.notEqual(submitted.receipt.patchDigest, checked.patchDigest);
  assert.equal((await c.finish()).code, 0);
  const host = await readAgentCandidateSubmission(f.prepared.audit);
  assert.deepEqual(receiptSummary(host.candidateSubmission), submitted.receipt);
  assert.equal(host.candidateSubmission.sourceObservation.files.find(file => file.path === 'run.py').sourceDigest, sha(code(4)));
  const stored = await readFile(f.prepared.audit.submissionPath, 'utf8');
  await writeFile(path.join(f.workspace, 'run.py'), code(5));
  const reconnect = await stdio(f); await reconnect.initialize();
  fails(await reconnect.call('submit_candidate', f.args()), 'AGENT_CANDIDATE_SUBMISSION_CONFLICT');
  assert.equal(await readFile(f.prepared.audit.submissionPath, 'utf8'), stored);
  assert.equal((await reconnect.finish()).code, 0);
}));
await check('host receipt integrity rejects tampering and preserves invalid existing submissions', () => withFixture(async f => {
  const c = await stdio(f); await c.initialize();
  const submitted = succeeds(await c.call('submit_candidate', f.args()));
  compact(submitted); assert.equal((await c.finish()).code, 0);
  const corrupt = structuredClone((await readAgentCandidateSubmission(f.prepared.audit)).candidateSubmission);
  corrupt.candidate.title = 'Untrusted approved winner';
  delete corrupt.receiptDigest; corrupt.receiptDigest = sha(canonicalJson(corrupt));
  const bytes = canonicalJson(corrupt); await writeFile(f.prepared.audit.submissionPath, bytes);
  const reconnect = await stdio(f); await reconnect.initialize();
  fails(await reconnect.call('submit_candidate', f.args()), 'AGENT_CANDIDATE_SUBMISSION_INVALID');
  assert.equal(await readFile(f.prepared.audit.submissionPath, 'utf8'), bytes);
  assert.equal((await reconnect.finish()).code, 0);
  assert.equal((await readAgentCandidateSubmission(f.prepared.audit)).candidateSubmissionError.code, 'AGENT_TOOL_SUBMISSION_INVALID');
}));
await check('intent-to-add new files are included without executing candidate code', () => withFixture(async f => {
  await writeFile(path.join(f.workspace, 'extra.py'), 'raise RuntimeError("CPU fixture must never execute this source")\n');
  const args = f.args(); args.iterationPlan.changeScope.push({ file: 'extra.py', change: 'Add an implementation helper.' });
  const c = await stdio(f); await c.initialize();
  const submitted = succeeds(await c.call('submit_candidate', args));
  compact(submitted); assert.equal((await c.finish()).code, 0);
  const host = await readAgentCandidateSubmission(f.prepared.audit);
  assert.deepEqual(receiptSummary(host.candidateSubmission), submitted.receipt);
  assert.equal(host.candidateSubmission.candidate.files, 'extra.py, run.py');
  assert.deepEqual(host.candidateSubmission.sourceObservation.files.map(file => file.path), ['extra.py', 'helper.py', 'run.py']);
}));
await check('actual UTF-8 byte and file-count limits reject source before publication', async () => {
  for (const [fault, expected] of [['encoding', 'AGENT_TOOL_SOURCE_ENCODING'], ['bytes', 'AGENT_TOOL_SOURCE_SCOPE'], ['files', 'AGENT_TOOL_SOURCE_LIMIT'], ['comma', 'AGENT_TOOL_SOURCE_SCOPE']]) {
    await withFixture(async f => {
      if (fault === 'encoding') await writeFile(path.join(f.workspace, 'run.py'), Buffer.from([0xff, 0xfe]));
      if (fault === 'bytes') {
        // A changed 1-MiB file can hit Git's existing stdout limit first. Keep
        // the real Diff small so this case reaches the adapter's source-union cap.
        await writeFile(path.join(f.workspace, 'helper.py'), '#'.repeat(1024 * 1024 + 1));
        await runGit(f.workspace, ['add', 'helper.py']); await runGit(f.workspace, ['commit', '-qm', 'CPU oversized required source']);
      }
      if (fault === 'files') for (let i = 0; i < 33; i++) await writeFile(path.join(f.workspace, `f${i}.py`), '# CPU count limit\n');
      if (fault === 'comma') await writeFile(path.join(f.workspace, 'a,b.py'), '# invalid portable candidate name\n');
      const c = await stdio(f); await c.initialize(); fails(await c.call('submit_candidate', f.args()), expected);
      assert.equal((await c.finish()).code, 0); assert.deepEqual(await readAgentCandidateSubmission(f.prepared.audit), {});
    });
  }
});
await check('real linked required source cannot escape the Workspace', () => withFixture(async f => {
  const outside = path.join(f.root, 'outside'); await mkdir(outside); await writeFile(path.join(outside, 'external.py'), '# outside source canary\n');
  try { await symlink(outside, path.join(f.workspace, 'linked'), process.platform === 'win32' ? 'junction' : 'dir'); }
  catch (error) {
    if (process.platform === 'win32' && ['EPERM', 'EACCES'].includes(error.code)) { symlinkSkips++; console.log(`SKIP real link creation denied: ${error.code}`); return; }
    throw error;
  }
  const body = structuredClone(f.context); delete body.contextDigest; body.requiredFiles.push('linked/external.py');
  const context = signContext(body), directory = path.join(f.root, 'link-cli');
  const prepared = await prepareAgentCandidateMcp({ directory, workspace: f.workspace, context });
  const c = await stdio({ ...f, directory, context, prepared }); await c.initialize();
  fails(await c.call('submit_candidate', f.args()), 'AGENT_TOOL_SOURCE_SCOPE');
  assert.equal((await c.finish()).code, 0); assert.deepEqual(await readAgentCandidateSubmission(prepared.audit), {});
  assert.equal(await readFile(path.join(outside, 'external.py'), 'utf8'), '# outside source canary\n');
}));
await check('oversized stdio input exits typed and cannot fabricate a host submission', () => withFixture(async f => {
  const c = await stdio(f); await c.initialize();
  c.child.stdin.end(JSON.stringify({ jsonrpc: '2.0', id: 999, method: 'tools/call', params: { name: 'submit_candidate', arguments: { text: 'x'.repeat(256 * 1024 + 1) } } }) + '\n');
  const exit = await c.closed; assert.equal(exit.code, 1); assert.match(c.output().stderr, /AGENT_TOOL_INPUT_LIMIT/);
  assert.deepEqual(await readAgentCandidateSubmission(f.prepared.audit), {});
}));
// A real loopback HTTP endpoint stands in for the existing product API. It
// never executes candidate code or creates a second queue/listening service.
async function withAnalysisApi(action) {
  const calls = [], state = { transform: value => value, httpStatus: 200, rawBody: null, delayMs: 0 };
  const server = createServer(async (request, response) => {
    let raw = ''; for await (const chunk of request) raw += chunk;
    const input = JSON.parse(raw); calls.push({ method: request.method, path: request.url, input }); loopbackHttpRequests++;
    const isStatus = request.url.endsWith('/status');
    const value = { taskId: isStatus ? input.taskId : 'analysis-queue-one',
      sourceTaskId: input.sourceTaskId || 'original-queue-task', missionId: input.binding.missionId,
      purpose: 'analysis', status: isStatus ? 'complete' : 'queued', requester: input.binding,
      result: isStatus ? { analysisOnly: true, analysisSource: { sourceTaskId: 'original-queue-task' },
        tracer: { status: 'complete' }, profiler: null, publishable: false, benchmark: [] } : null };
    if (state.delayMs) await new Promise(resolve => setTimeout(resolve, state.delayMs));
    response.writeHead(state.httpStatus, { 'Content-Type': 'application/json' });
    response.end(state.rawBody === null ? JSON.stringify(state.transform(value)) : state.rawBody);
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve); });
  const endpoint = `http://127.0.0.1:${server.address().port}/api/operator-tests/analysis`;
  try { return await action({ endpoint, calls, state }); }
  finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
}
await check('independent analysis uses fixed real loopback POST, host binding and unchanged Workspace', () => withAnalysisApi(api => withFixture(async f => {
  const c = await stdio(f); await c.initialize();
  assert.deepEqual((await c.request('tools/list')).result.tools.map(t => t.name), [...CANDIDATE_TOOL_NAMES, 'request_analysis']);
  const before = await workspaceManager.captureDiff(f.workspace);
  const value = succeeds(await c.call('request_analysis', { sourceTaskId: 'original-queue-task', tools: ['profiler'], reason: ' inspect counters ', metrics: ['Total Cycles'] }));
  assert.equal(value.taskId, 'analysis-queue-one'); assert.equal(value.status, 'queued');
  assert.deepEqual(api.calls[0], { method: 'POST', path: '/api/operator-tests/analysis', input: {
    binding: Object.fromEntries([...bindingKeys, 'deadlineAt'].map(key => [key, f.context[key]])),
    sourceTaskId: 'original-queue-task', tools: ['profiler'], reason: 'inspect counters', metrics: ['Total Cycles'] } });
  for (const extra of [{ binding: { missionId: 'foreign' } }, { deadlineAt: '2999-01-01T00:00:00Z' }, { url: api.endpoint }, { iterationPlan: f.args().iterationPlan }])
    fails(await c.call('request_analysis', { sourceTaskId: 'original-queue-task', tools: ['tracer'], reason: 'inspect', ...extra }), 'AGENT_TOOLS_ARGUMENT_INVALID');
  const done = succeeds(await c.call('request_analysis', { taskId: value.taskId }));
  assert.equal(done.result.analysisOnly, true); assert.equal(api.calls.length, 2);
  assert.equal(api.calls[1].path, '/api/operator-tests/analysis/status');
  assert.deepEqual(api.calls[1].input, { binding: api.calls[0].input.binding, taskId: value.taskId });
  assert.equal((await workspaceManager.captureDiff(f.workspace)).digest, before.digest);
  assert.deepEqual(await readAgentCandidateSubmission(f.prepared.audit), {});
  assert.equal((await c.finish()).code, 0);
}, { analysisEndpoint: api.endpoint })));
await check('analysis status remains a read after original deadline while new request is rejected', () => withAnalysisApi(api => withFixture(async f => {
  const c = await stdio(f); await c.initialize();
  fails(await c.call('request_analysis', { sourceTaskId: 'original-queue-task', tools: ['tracer'], reason: 'inspect' }), 'AGENT_TOOLS_DEADLINE_EXPIRED');
  assert.equal(succeeds(await c.call('request_analysis', { taskId: 'analysis-old-run' })).status, 'complete');
  assert.equal(api.calls.length, 1); assert.equal((await c.finish()).code, 0);
}, { analysisEndpoint: api.endpoint, deadlineAt: new Date(Date.now() - 1000).toISOString() })));
await check('host endpoint rejects nonloopback and redirected paths before tool registration', () => withFixture(async f => {
  for (const endpoint of ['https://127.0.0.1/api/operator-tests/analysis', 'http://example.com/api/operator-tests/analysis',
    'http://localhost/api/operator-tests/analysis', 'http://127.0.0.1/api/other', 'http://127.0.0.1/api/operator-tests/analysis?url=evil',
    'http://user:password@127.0.0.1/api/operator-tests/analysis'])
    await assert.rejects(prepareAgentCandidateMcp({ directory: f.directory, workspace: f.workspace, context: f.context, analysisEndpoint: endpoint }), { code: 'AGENT_ANALYSIS_ENDPOINT_INVALID' });
}));
await check('analysis result cannot substitute foreign Mission, task purpose, source or benchmark', () => withAnalysisApi(api => withFixture(async f => {
  const c = await stdio(f); await c.initialize();
  for (const transform of [value => ({ ...value, missionId: 'foreign' }), value => ({ ...value, purpose: 'benchmark' }),
    value => ({ ...value, sourceTaskId: 'backend-id' }), value => ({ ...value, requester: { ...value.requester, runId: 'foreign' } }),
    value => ({ ...value, result: { analysisOnly: true, publishable: false, benchmark: [{ value: 1 }] } })]) {
    api.state.transform = transform;
    fails(await c.call('request_analysis', { sourceTaskId: 'original-queue-task', tools: ['tracer'], reason: 'inspect' }), 'AGENT_ANALYSIS_RESPONSE_SCOPE');
  }
  api.state.transform = value => ({ ...value, taskId: 'foreign-task' });
  fails(await c.call('request_analysis', { taskId: 'analysis-queue-one' }), 'AGENT_ANALYSIS_RESPONSE_SCOPE');
  api.state.transform = value => ({ ...value, requester: { ...value.requester, runId: 'earlier-run', roundId: 'earlier-round', contextDigest: sha('earlier') } });
  assert.equal(succeeds(await c.call('request_analysis', { taskId: 'analysis-old-run' })).requester.runId, 'earlier-run');
  assert.equal((await c.finish()).code, 0);
}, { analysisEndpoint: api.endpoint })));
await check('HTTP errors preserve application code and oversized replies stay bounded', () => withAnalysisApi(api => withFixture(async f => {
  const c = await stdio(f); await c.initialize();
  api.state.httpStatus = 409;
  // Production local-server emits a top-level code and a string error; retain
  // compatibility with an object-shaped application error as well.
  for (const body of [
    { error: 'Frozen source unavailable.', code: 'ANALYSIS_SOURCE_UNAVAILABLE', workflowError: { code: 'ANALYSIS_SOURCE_UNAVAILABLE' } },
    { error: { code: 'ANALYSIS_SOURCE_UNAVAILABLE', message: 'Frozen source unavailable.' } },
  ]) {
    api.state.rawBody = JSON.stringify(body);
    const failure = fails(await c.call('request_analysis', { sourceTaskId: 'original-queue-task', tools: ['tracer'], reason: 'inspect' }), 'ANALYSIS_SOURCE_UNAVAILABLE');
    assert.equal(failure.message, 'Frozen source unavailable.'); assert.equal(failure.details.httpStatus, 409);
  }
  api.state.httpStatus = 200; api.state.rawBody = ' '.repeat(256 * 1024 + 1);
  fails(await c.call('request_analysis', { taskId: 'analysis-queue-one' }), 'AGENT_ANALYSIS_RESPONSE_LIMIT');
  assert.equal((await c.finish()).code, 0);
}, { analysisEndpoint: api.endpoint })));
await check('a five-second unknown request does not blindly retry', () => withAnalysisApi(api => withFixture(async f => {
  const c = await stdio(f); await c.initialize(); api.state.delayMs = 5500;
  const failed = fails(await c.call('request_analysis', { sourceTaskId: 'original-queue-task', tools: ['tracer'], reason: 'inspect' }), 'AGENT_ANALYSIS_OUTCOME_UNKNOWN');
  assert.equal(failed.details.outcome, 'unknown'); assert.equal(failed.details.retryable, false);
  assert.equal(api.calls.length, 1); assert.equal((await c.finish()).code, 0);
}, { analysisEndpoint: api.endpoint })));
assert.equal(childrenClosed, childrenStarted, 'Every actual owned stdio child must close before fixture cleanup.');
console.log(JSON.stringify({ schemaVersion: 'operator-studio.agent-candidate-mcp-cpu-test/v1', checks,
  childrenStarted, childrenClosed, symlinkSkips, elapsedMs: Math.round(performance.now() - started),
  modelCalls: 0, gpuCalls: 0, externalNetworkCalls: 0, loopbackHttpRequests, finalAgentJsonSupplied: false }));
