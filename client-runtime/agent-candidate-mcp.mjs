// Ephemeral stdio adapter for the existing per-run candidate handoff. No listener,
// device execution, Mission store, queue or experience database is created here.
import { readFile, writeFile, mkdir, lstat, realpath, link, unlink } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomUUID } from 'node:crypto';
import { canonicalJson, contentDigest } from './execution-package-contract.mjs';
import { workspaceManager } from './workspace-manager.mjs';
import { createAgentCandidateTools, verifyAgentCandidateSubmission } from './application/agent-candidate-tools.mjs';

export const CANDIDATE_TOOL_NAMES = Object.freeze(['read_context', 'check_candidate', 'submit_candidate']);
const MAX_JSON_BYTES = 256 * 1024;
const fail = (code, message) => Object.assign(new Error(message), { code });
const inside = (root, target) => {
  const relative = path.relative(root, target);
  return relative === '' || (!path.isAbsolute(relative) && relative !== '..' && !relative.startsWith(`..${path.sep}`));
};
const boundedJson = async file => {
  const info = await lstat(file);
  if (!info.isFile() || info.isSymbolicLink() || info.size > MAX_JSON_BYTES) throw fail('AGENT_TOOL_ARTIFACT_INVALID', 'Expected a bounded regular JSON artifact.');
  const bytes = await readFile(file);
  if (bytes.length > MAX_JSON_BYTES) throw fail('AGENT_TOOL_ARTIFACT_INVALID', 'JSON artifact grew beyond its byte bound.');
  const text = bytes.toString('utf8');
  if (!bytes.equals(Buffer.from(text, 'utf8'))) throw fail('AGENT_TOOL_ARTIFACT_INVALID', 'JSON artifact must be UTF-8.');
  return JSON.parse(text);
};
const expectedBinding = context => Object.fromEntries(
  ['runId', 'missionId', 'projectId', 'roundId', 'semanticDigest', 'contextDigest', 'deadlineAt'].map(key => [key, context[key] ?? null]));

const analysisUrl = value => {
  let url;
  try { url = new URL(value); } catch { throw fail('AGENT_ANALYSIS_ENDPOINT_INVALID', 'Expected a host-configured loopback analysis endpoint.'); }
  if (typeof value !== 'string' || url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname)
    || url.username || url.password || url.search || url.hash || url.pathname !== '/api/operator-tests/analysis')
    throw fail('AGENT_ANALYSIS_ENDPOINT_INVALID', 'Only the fixed loopback HTTP analysis endpoint is allowed.');
  return url.href;
};
const boundedResponse = async response => {
  const reader = response.body?.getReader();
  if (!reader) throw fail('AGENT_ANALYSIS_RESPONSE_INVALID', 'Analysis response has no JSON body.');
  const parts = []; let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      if ((size += value.byteLength) > MAX_JSON_BYTES) {
        await reader.cancel(); throw fail('AGENT_ANALYSIS_RESPONSE_LIMIT', 'Analysis response exceeds its byte limit.');
      }
      parts.push(value);
    }
  } finally { reader.releaseLock(); }
  try { return JSON.parse(Buffer.concat(parts).toString('utf8')); }
  catch { throw fail('AGENT_ANALYSIS_RESPONSE_INVALID', 'Analysis response must be JSON.'); }
};
const analysisTransport = (endpoint, context) => async (args, statusOnly = false) => {
  const binding = expectedBinding(context);
  const { runId, missionId, projectId, roundId, semanticDigest, contextDigest, deadlineAt, ...input } = args;
  const body = canonicalJson({ binding, ...input });
  if (Buffer.byteLength(body) > MAX_JSON_BYTES) throw fail('AGENT_ANALYSIS_REQUEST_LIMIT', 'Analysis request exceeds its byte limit.');
  const controller = new AbortController(), timer = setTimeout(() => controller.abort(), 5000);
  let value, response;
  try {
    response = await fetch(endpoint + (statusOnly ? '/status' : ''), { method: 'POST',
      headers: { 'Content-Type': 'application/json' }, body, signal: controller.signal, redirect: 'error' });
    value = await boundedResponse(response);
  } catch (error) {
    if (typeof error.code === 'string' && error.code.startsWith('AGENT_ANALYSIS_')) throw error;
    throw Object.assign(fail('AGENT_ANALYSIS_OUTCOME_UNKNOWN',
      'Analysis request outcome is unknown. Do not blindly repeat submission; inspect the existing task or host records.'),
      { details: { outcome: 'unknown', retryable: false } });
  } finally { clearTimeout(timer); }
  if (!response.ok) {
    const error = value?.error && typeof value.error === 'object' && !Array.isArray(value.error) ? value.error : value;
    const message = typeof error?.message === 'string' ? error.message : typeof value?.error === 'string' ? value.error : null;
    throw Object.assign(fail(typeof error?.code === 'string' ? error.code : 'AGENT_ANALYSIS_HTTP_FAILED',
      message ? message.slice(0, 1000) : 'Analysis endpoint rejected the request.'),
      { details: { httpStatus: response.status, ...(error?.details ? { application: error.details } : {}) } });
  }
  if (!value || typeof value !== 'object' || Array.isArray(value) || value.purpose !== 'analysis'
    || value.missionId !== binding.missionId || typeof value.taskId !== 'string' || !value.taskId || value.taskId.length > 160
    || typeof value.status !== 'string' || !value.status
    || (statusOnly ? value.taskId !== input.taskId : value.sourceTaskId !== input.sourceTaskId)
    || !value.requester || value.requester.missionId !== binding.missionId
    || value.requester.projectId !== binding.projectId || value.requester.semanticDigest !== binding.semanticDigest
    || (!statusOnly && canonicalJson(value.requester) !== canonicalJson(binding))
    || (value.result && (value.result.analysisOnly !== true || value.result.publishable !== false
      || !Array.isArray(value.result.benchmark) || value.result.benchmark.length)))
    throw fail('AGENT_ANALYSIS_RESPONSE_SCOPE', 'Analysis result does not match this Mission, task or analysis-only scope.');
  return value;
};

export async function prepareAgentCandidateMcp({ directory, workspace, context, analysisEndpoint = null }) {
  const endpoint = analysisEndpoint === null ? null : analysisUrl(analysisEndpoint);
  const { contextDigest, ...body } = context || {};
  if (contextDigest !== contentDigest(canonicalJson(body))) throw fail('AGENT_TOOL_CONTEXT_INVALID', 'Frozen tool context digest differs.');
  await mkdir(directory, { recursive: true });
  const root = await realpath(workspace), privateRoot = await realpath(directory);
  if (inside(root, privateRoot) || inside(privateRoot, root)) throw fail('AGENT_TOOL_CONTEXT_SCOPE', 'Tool configuration must be separate from the writable Workspace.');
  const contextPath = path.join(privateRoot, 'operator-context.json');
  const submissionPath = path.join(privateRoot, 'operator-candidate.json');
  const envelope = { workspace: root, context, ...(endpoint ? { analysisEndpoint: endpoint } : {}) };
  const text = canonicalJson(envelope);
  if (Buffer.byteLength(text) > MAX_JSON_BYTES) throw fail('AGENT_TOOL_CONTEXT_LIMIT', 'Frozen tool context exceeds its bounded size.');
  // Each run has its own config directory. Existing input cannot silently change.
  try { await writeFile(contextPath, text, { encoding: 'utf8', flag: 'wx' }); }
  catch (error) {
    if (error.code !== 'EEXIST' || await readFile(contextPath, 'utf8') !== text) throw error;
  }
  const inputDigest = contentDigest(text);
  const configPath = path.join(privateRoot, 'operator-mcp.json');
  await writeFile(configPath, JSON.stringify({ mcpServers: { operator: {
    type: 'stdio', command: process.execPath,
    args: [fileURLToPath(import.meta.url), '--stdio', contextPath, inputDigest],
  } } }), 'utf8');
  return { configPath, audit: { schemaVersion: context.schemaVersion, ...expectedBinding(context),
    contextPath, submissionPath, inputDigest, toolNames: [...CANDIDATE_TOOL_NAMES, ...(endpoint ? ['request_analysis'] : [])],
    methodDigest: context.sections?.method?.digest ?? null } };
}

// Called only after the owning Agent/process tree has been released. A broken
// sidecar is an explicit rejection, never a reason to trust final prose instead.
export async function readAgentCandidateSubmission(audit) {
  try {
    const submission = await boundedJson(audit.submissionPath);
    if (!verifyAgentCandidateSubmission({ submission, expected: audit }))
      throw fail('AGENT_TOOL_SUBMISSION_INVALID', 'Candidate handoff does not match this frozen run.');
    return { candidateSubmission: submission };
  } catch (error) {
    if (error.code === 'ENOENT') return {};
    return { candidateSubmissionError: { code: error.code || 'AGENT_TOOL_SUBMISSION_INVALID',
      message: 'Candidate handoff is unreadable or does not match its original run.' } };
  }
}

export async function createAgentCandidateMcpSession(contextPath, inputDigest) {
  const envelope = await boundedJson(contextPath);
  if (contentDigest(canonicalJson(envelope)) !== inputDigest)
    throw fail('AGENT_TOOL_CONTEXT_CHANGED', 'Pinned tool input changed.');
  const { workspace, context } = envelope;
  const endpoint = envelope.analysisEndpoint === undefined ? null : analysisUrl(envelope.analysisEndpoint);
  const root = await realpath(workspace), privateRoot = await realpath(path.dirname(contextPath));
  if (root !== workspace || inside(root, privateRoot) || inside(privateRoot, root))
    throw fail('AGENT_TOOL_CONTEXT_SCOPE', 'Pinned Workspace/configuration paths changed.');
  const submissionPath = path.join(privateRoot, 'operator-candidate.json');
  const captureSource = async () => {
    if (await realpath(workspace) !== root) throw fail('AGENT_TOOL_SOURCE_CHANGED', 'Workspace root changed.');
    return workspaceManager.captureCandidateSource({ workspace: root, requiredFiles: context.requiredFiles || [] });
  };
  const readSubmission = async () => {
    try { return await boundedJson(submissionPath); }
    catch (error) { if (error.code === 'ENOENT') return null; throw error; }
  };
  const writeSubmission = async receipt => {
    const text = canonicalJson(receipt);
    if (Buffer.byteLength(text) > MAX_JSON_BYTES) throw fail('AGENT_TOOL_SUBMISSION_LIMIT', 'Candidate handoff exceeds its byte limit.');
    const temporary = `${submissionPath}.${randomUUID()}.tmp`;
    try {
      await writeFile(temporary, text, { encoding: 'utf8', flag: 'wx' });
      // Atomic create, not replacement: a reconnect cannot overwrite a submission.
      try { await link(temporary, submissionPath); }
      catch (error) {
        if (error.code !== 'EEXIST' || canonicalJson(await readSubmission()) !== text) throw error;
      }
    } finally { await unlink(temporary).catch(() => {}); }
  };
  const transport = endpoint ? analysisTransport(endpoint, context) : null;
  const tools = createAgentCandidateTools({ context, captureSource, readSubmission, writeSubmission,
    ...(transport ? { requestAnalysis: args => transport(args), statusAnalysis: args => transport(args, true) } : {}) });
  let initialized = false;
  return async request => {
    const id = request?.id;
    if (request?.jsonrpc !== '2.0' || typeof request?.method !== 'string'
      || (id !== undefined && typeof id !== 'string' && typeof id !== 'number'))
      return { jsonrpc: '2.0', id: id ?? null, error: { code: -32600, message: 'Invalid request' } };
    if (id === undefined) return null;
    const ok = result => ({ jsonrpc: '2.0', id, result });
    if (request.method === 'initialize') {
      initialized = true;
      const versions = ['2024-11-05', '2025-03-26', '2025-06-18', '2025-11-25'];
      return ok({ protocolVersion: versions.includes(request.params?.protocolVersion) ? request.params.protocolVersion : '2025-03-26',
        capabilities: { tools: {} }, serverInfo: { name: 'operator-candidate', version: '1.0.0' },
        instructions: 'Use the existing Mission contract. Tools validate candidate proposals and may queue separate diagnostics through the host. They never execute GPU work or approve a Gate.' });
    }
    if (request.method === 'ping') return ok({});
    if (!initialized) return { jsonrpc: '2.0', id, error: { code: -32002, message: 'Initialize first' } };
    if (request.method === 'tools/list') return ok({ tools: tools.listTools() });
    if (request.method !== 'tools/call') return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found' } };
    try {
      const name = request.params?.name;
      const result = await tools.call(name, request.params?.arguments ?? {});
      // The host keeps full evidence. Do not echo source excerpts, plans and
      // resolved facts back into the model context after each check/submit.
      const output = name === 'check_candidate' ? {
        passed: result.passed, ...(result.code ? { code: result.code, detail: result.detail } : {}),
        patchDigest: result.patchDigest, sourceSetDigest: result.sourceObservation.sourceSetDigest,
        planning: { status: result.planning?.status ?? null,
          ...(result.planning?.errors ? { errors: result.planning.errors } : {}),
          ...(Array.isArray(result.planning?.knowledgeUse) ? { knowledgeUse: result.planning.knowledgeUse.slice(0, 7).map(use => ({
            knowledge: { id: use.knowledge.id, version: use.knowledge.version }, stage: use.stage, file: use.file,
            sourceEditMapped: use.sourceEditMapped, parameterIdentity: use.parameterIdentity,
            ...(use.sourceApplication ? { sourceApplication: use.sourceApplication } : {}),
            causalIsolation: use.causalIsolation, reason: use.reason,
          })) } : {}),
          ...(result.planning?.sourceEdit ? { sourceEdit: { authority: result.planning.sourceEdit.authority,
            ...(Object.hasOwn(result.planning.sourceEdit, 'mode') ? { mode: result.planning.sourceEdit.mode } : {}) } } : {}),
          ...(result.planning?.controlledExperiment ? { controlledExperiment: { authority: result.planning.controlledExperiment.authority } } : {}),
        },
      } : name === 'submit_candidate' ? {
        accepted: result.accepted, idempotent: result.idempotent,
        receipt: { binding: result.receipt.binding, receiptDigest: result.receipt.receiptDigest,
          patchDigest: result.receipt.patchDigest, sourceSetDigest: result.receipt.sourceObservation.sourceSetDigest,
          submittedAt: result.receipt.submittedAt },
      } : result;
      return ok({ content: [{ type: 'text', text: JSON.stringify(output) }] });
    } catch (error) {
      return ok({ isError: true, content: [{ type: 'text', text: JSON.stringify({
        code: error.code || 'AGENT_TOOL_CALL_FAILED', message: error.message,
        ...(error.details ? { details: error.details } : {}),
      }) }] });
    }
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url) && process.argv[2] === '--stdio') {
  try {
    const handle = await createAgentCandidateMcpSession(process.argv[3], process.argv[4]);
    let pending = '';
    process.stdin.setEncoding('utf8');
    for await (const chunk of process.stdin) {
      pending += chunk;
      if (Buffer.byteLength(pending) > MAX_JSON_BYTES) throw fail('AGENT_TOOL_INPUT_LIMIT', 'Input exceeds its byte limit.');
      let newline;
      while ((newline = pending.indexOf('\n')) >= 0) {
        const line = pending.slice(0, newline); pending = pending.slice(newline + 1);
        if (!line.trim()) continue;
        let response;
        try { response = await handle(JSON.parse(line)); }
        catch { response = { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }; }
        if (response) process.stdout.write(JSON.stringify(response) + '\n');
      }
    }
  } catch (error) {
    process.stderr.write((error.code || 'AGENT_TOOL_SERVER_FAILED') + '\n');
    process.exitCode = 1;
  }
}
