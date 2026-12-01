import { canonicalJson, contentDigest, assertPackagePath } from '../execution-package-contract.mjs';
import { normalizeAnalysisRequest, ANALYSIS_METRICS } from '../diagnostic-feedback.mjs';
import { ITERATION_PLAN_CONSTRAINTS, AGENT_DIRECTED_CANDIDATE_SCHEMA, AGENT_DIRECTED_CANDIDATE_CONSTRAINTS, normalizeIterationPlan, validateIterationPlan,
  observeCandidateSource, observeWorkspaceDiff, sourceObservationMatches } from '../candidate-generation/index.mjs';

const CONTEXT_SCHEMA = 'operator-studio.agent-tools/v1';
const SUBMISSION_SCHEMA = 'operator-studio.agent-candidate-submission/v1';
const BINDING_KEYS = ['runId', 'missionId', 'projectId', 'roundId', 'semanticDigest', 'contextDigest'];
const SECTIONS = ['task', 'evidence', 'experience', 'method'];
const MAX_FILES = 32, MAX_BYTES = 1024 * 1024;
const plain = value => value !== null && typeof value === 'object'
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
const keys = (value, required, optional = []) => plain(value)
  && required.every(key => Object.hasOwn(value, key))
  && Object.keys(value).every(key => [...required, ...optional].includes(key));
const text = (value, max = 160) => typeof value === 'string' && Boolean(value.trim()) && value.length <= max;
const digest = value => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value);
const timestamp = value => typeof value === 'string' && Number.isFinite(Date.parse(value));
const validBinding = value => plain(value) && text(value.runId) && text(value.missionId)
  && digest(value.contextDigest) && (value.projectId === null || text(value.projectId))
  && (value.roundId === null || text(value.roundId))
  && (value.semanticDigest === null || digest(value.semanticDigest));
const clone = value => JSON.parse(canonicalJson(value));
const same = (left, right) => canonicalJson(left) === canonicalJson(right);
const withoutDigest = (value, field) => Object.fromEntries(Object.entries(value).filter(([key]) => key !== field));
const fail = (code, message, details = {}) => {
  throw Object.assign(new Error(message), { code, details, retryable: false });
};
const requireJson = (value, code) => {
  try { return clone(value); } catch { fail(code, 'Input must be finite, acyclic plain JSON.'); }
};
const safePath = value => {
  try { assertPackagePath(value); } catch { return false; }
  return !value.includes(',') && !value.split('/').some(part => part.toLowerCase() === '.git');
};
const fileList = (value, { empty = false } = {}) => Array.isArray(value)
  && (empty || value.length > 0) && value.length <= MAX_FILES
  && value.every(safePath) && new Set(value.map(path => path.toLowerCase())).size === value.length
  && !value.some(path => value.some(other => other !== path && other.toLowerCase().startsWith(path.toLowerCase() + '/')));
const candidateFor = (files, plan, analysisRequest) => ({
  files: files.join(', '), title: 'Agent tool candidate', hypothesis: plan.hypothesis,
  change: plan.schemaVersion === AGENT_DIRECTED_CANDIDATE_SCHEMA ? files.join(', ')
    : plan.changeScope.map(item => `${item.file}: ${item.change}`).join('\n'),
  iterationPlan: clone(plan), ...(analysisRequest ? { analysisRequest: clone(analysisRequest) } : {}),
});
const missionFor = binding => ({ id: binding.missionId, projectId: binding.projectId,
  semanticSnapshot: { digest: binding.semanticDigest } });
const observationCandidate = (candidate, binding, patchDigest) => ({ ...candidate,
  patchDigest, sourceRunId: binding.runId });

// Translate the existing contract's presentation annotations, not its semantics,
// to standard JSON Schema for tool discovery. The existing validator is authoritative.
const jsonSchema = rule => {
  if (rule.anyOf) return { anyOf: rule.anyOf.map(jsonSchema) };
  if (rule.type === 'fact-value') {
    const scalar = [{ type: 'number' }, { type: 'boolean' },
      { type: 'string', minLength: 1, maxLength: rule.stringMaxLength }];
    return { anyOf: [...scalar, { type: 'array', minItems: rule.arrayMinItems,
      maxItems: rule.arrayMaxItems, items: { anyOf: scalar } }] };
  }
  const output = {};
  for (const field of ['type', 'const', 'enum', 'additionalProperties', 'required', 'maxLength', 'minItems', 'maxItems'])
    if (Object.hasOwn(rule, field)) output[field] = clone(rule[field]);
  if (rule.nonempty) output.minLength = 1;
  if (rule.properties) output.properties = Object.fromEntries(Object.entries(rule.properties)
    .map(([key, child]) => [key, jsonSchema(child)]));
  if (rule.items) output.items = jsonSchema(rule.items);
  return output;
};
const requestSchema = { type: 'object', additionalProperties: false, required: ['tools', 'reason'], properties: {
  tools: { type: 'array', minItems: 1, maxItems: 2, items: { enum: ['tracer', 'profiler'] } },
  reason: { type: 'string', minLength: 1, maxLength: 600 },
  metrics: { type: 'array', maxItems: ANALYSIS_METRICS.length, items: { enum: [...ANALYSIS_METRICS] } },
} };
const candidateArgsSchema = { type: 'object', additionalProperties: false, required: ['iterationPlan'],
  properties: { iterationPlan: jsonSchema(ITERATION_PLAN_CONSTRAINTS), analysisRequest: {
    ...requestSchema, properties: { ...requestSchema.properties, role: { enum: ['candidate', 'paired'] } },
  } } };
const analysisArgsSchema = { type: 'object', additionalProperties: false, properties: {
  sourceTaskId: { type: 'string', minLength: 1, maxLength: 160 },
  ...requestSchema.properties, taskId: { type: 'string', minLength: 1, maxLength: 160 },
}, oneOf: [
  { required: ['sourceTaskId', 'tools', 'reason'], not: { required: ['taskId'] } },
  { required: ['taskId'], not: { anyOf: ['sourceTaskId', 'tools', 'reason', 'metrics'].map(key => ({ required: [key] })) } },
] };
const ANALYSIS_TOOL = { name: 'request_analysis',
  description: 'Queue separate diagnostics for a frozen existing candidate, or read its analysis task status. Uses the shared serial queue; never analyzes the mutable Workspace.',
  inputSchema: analysisArgsSchema };
const TOOL_DEFINITIONS = [
  { name: 'read_context', description: 'Read one frozen section for this run. No global Mission lookup.',
    inputSchema: { type: 'object', additionalProperties: false, required: ['section'],
      properties: { section: { enum: SECTIONS } } } },
  { name: 'check_candidate', description: 'Check the real Workspace source and existing structured plan contract. No Gate or test.',
    inputSchema: candidateArgsSchema },
  { name: 'submit_candidate', description: 'Record one source-bound candidate for post-exit host admission. No apply, test or verdict.',
    inputSchema: candidateArgsSchema },
];

function validSourceObservation(observation, { candidate, binding, patchDigest }) {
  if (!keys(observation, ['schemaVersion', 'status', 'binding', 'files', 'sourceSetDigest',
    'implementationFeatureDigest', 'authority', 'limitation'])
    || !keys(observation.binding, ['missionId', 'projectId', 'candidateDigest', 'sourceRunId'])
    || !sourceObservationMatches(observation, { mission: missionFor(binding), candidateDigest: patchDigest,
      sourceRunId: binding.runId }) || !text(observation.limitation, 500)) return false;
  const names = observation.files.map(file => file.path);
  if (!fileList(names) || !same(names, [...names].sort())) return false;
  const changed = candidate.files.split(', ');
  if (!fileList(changed) || !same(changed, [...changed].sort()) || !changed.every(path => names.includes(path))) return false;
  let bytes = 0;
  for (const file of observation.files) {
    if (!keys(file, ['path', 'sourceDigest', 'bytes', 'featureMethod', 'featureDigest', 'configurationEvidence'])
      || !digest(file.sourceDigest) || !digest(file.featureDigest)
      || !Number.isSafeInteger(file.bytes) || file.bytes < 0
      || (file.featureMethod === 'exact_utf8_bytes' && file.featureDigest !== file.sourceDigest)) return false;
    bytes += file.bytes;
    const excerpt = file.configurationEvidence;
    if (!keys(excerpt, ['kind', 'interpretation', 'lines', 'truncated'])
      || excerpt.kind !== 'source_excerpt' || excerpt.interpretation !== 'not_evaluated'
      || typeof excerpt.truncated !== 'boolean' || !Array.isArray(excerpt.lines) || excerpt.lines.length > 48
      || excerpt.lines.some(line => !keys(line, ['line', 'text', 'truncated'])
        || !Number.isSafeInteger(line.line) || line.line < 1 || typeof line.text !== 'string'
        || line.text.length > 320 || typeof line.truncated !== 'boolean')
      || excerpt.lines.reduce((total, line) => total + Buffer.byteLength(JSON.stringify(line)), 0) > 5000) return false;
  }
  return bytes <= MAX_BYTES;
}

/** Pure integrity/scope check; neither a signature nor a source-byte/Gate verdict. */
export function verifyAgentCandidateSubmission({ submission, expected } = {}) {
  try {
    canonicalJson(submission);
    if (!plain(expected) || !timestamp(expected.deadlineAt)
      || !validBinding(expected)
      || !keys(submission, ['schemaVersion', 'binding', 'candidate', 'sourceObservation', 'patchDigest', 'submittedAt', 'receiptDigest'])
      || submission.schemaVersion !== SUBMISSION_SCHEMA || !digest(submission.patchDigest)
      || !digest(submission.receiptDigest) || !timestamp(submission.submittedAt)
      || Date.parse(submission.submittedAt) > Date.parse(expected.deadlineAt)
      || !keys(submission.binding, BINDING_KEYS)
      || !BINDING_KEYS.every(key => submission.binding[key] === expected[key])
      || submission.receiptDigest !== contentDigest(canonicalJson(withoutDigest(submission, 'receiptDigest')))
      || !keys(submission.candidate, ['files', 'title', 'hypothesis', 'change', 'iterationPlan'], ['analysisRequest'])) return false;
    const candidate = submission.candidate, plan = normalizeIterationPlan(candidate.iterationPlan);
    const request = Object.hasOwn(candidate, 'analysisRequest') ? normalizeAnalysisRequest(candidate.analysisRequest) : null;
    if (!plan || typeof candidate.files !== 'string' || !same(plan, candidate.iterationPlan)
      || (Object.hasOwn(candidate, 'analysisRequest') && (!request || !same(request, candidate.analysisRequest)))
      || !same(candidate, candidateFor(candidate.files.split(', '), plan, request))
      || (plan.schemaVersion !== AGENT_DIRECTED_CANDIDATE_SCHEMA
        && !plan.changeScope.every(item => candidate.files.split(', ').includes(item.file)))) return false;
    return validSourceObservation(submission.sourceObservation, { candidate, binding: submission.binding,
      patchDigest: submission.patchDigest });
  } catch { return false; }
}

/** Per-run application boundary using controlled read and exclusive sidecar ports. */
export function createAgentCandidateTools({ context, captureSource, readSubmission, writeSubmission, requestAnalysis = null, statusAnalysis = null, now = Date.now } = {}) {
  const snapshot = requireJson(context, 'AGENT_TOOLS_CONTEXT_INVALID');
  if (!keys(snapshot, ['schemaVersion', ...BINDING_KEYS, 'planningContext', 'deadlineAt', 'sections', 'requiredFiles'])
    || snapshot.schemaVersion !== CONTEXT_SCHEMA || !validBinding(snapshot) || !timestamp(snapshot.deadlineAt)
    || !keys(snapshot.sections, SECTIONS) || !fileList(snapshot.requiredFiles, { empty: true })
    || snapshot.contextDigest !== contentDigest(canonicalJson(withoutDigest(snapshot, 'contextDigest'))))
    fail('AGENT_TOOLS_CONTEXT_INVALID', 'Frozen tool context or its digest is invalid.');
  const planningContext = snapshot.planningContext;
  if (!plain(planningContext) || !['operator-studio.iteration-planning/v1', 'operator-studio.iteration-planning/v2'].includes(planningContext.contractVersion)
    || planningContext.required !== true || planningContext.runId !== snapshot.runId
    || planningContext.missionId !== snapshot.missionId || planningContext.projectId !== snapshot.projectId
    || (planningContext.roundId ?? null) !== snapshot.roundId || planningContext.semanticDigest !== snapshot.semanticDigest
    || !Array.isArray(planningContext.facts) || !Array.isArray(planningContext.priorAttempts)
    || planningContext.catalogDigest !== contentDigest(canonicalJson(withoutDigest(planningContext, 'catalogDigest')))
    || Buffer.byteLength(canonicalJson(planningContext)) > 32 * 1024 + 128)
    fail('AGENT_TOOLS_CONTEXT_INVALID', 'Planning catalog does not match this frozen run and round.');
  if (![captureSource, readSubmission, writeSubmission, now].every(port => typeof port === 'function'))
    fail('AGENT_TOOLS_PORT_INVALID', 'Controlled source and sidecar ports are required.');
  if ((requestAnalysis !== null || statusAnalysis !== null)
    && ![requestAnalysis, statusAnalysis].every(port => typeof port === 'function'))
    fail('AGENT_TOOLS_PORT_INVALID', 'Independent analysis requires both submission and read-only status ports.');
  const analysisEnabled = typeof requestAnalysis === 'function';
  const binding = Object.fromEntries(BINDING_KEYS.map(key => [key, snapshot[key]]));
  const agentDirected = planningContext.iterationPolicy?.kind === 'agent-directed-v1';
  const mission = { ...missionFor(binding), ...(agentDirected ? { iterationPolicy: clone(planningContext.iterationPolicy) } : {}) };
  const toolDefinitions = agentDirected ? TOOL_DEFINITIONS.map(tool => ['check_candidate', 'submit_candidate'].includes(tool.name)
    ? { ...tool, inputSchema: { ...candidateArgsSchema, properties: { ...candidateArgsSchema.properties,
      iterationPlan: jsonSchema(AGENT_DIRECTED_CANDIDATE_CONSTRAINTS) } } } : tool) : TOOL_DEFINITIONS;
  const expected = { ...binding, deadlineAt: snapshot.deadlineAt };
  const clock = () => {
    const value = now();
    if (!Number.isFinite(value)) fail('AGENT_TOOLS_CLOCK_INVALID', 'Host clock is not finite.');
    if (value >= Date.parse(snapshot.deadlineAt)) fail('AGENT_TOOLS_DEADLINE_EXPIRED', 'The original run deadline has expired.');
    return value;
  };
  const capture = async () => {
    const value = requireJson(await captureSource(), 'AGENT_CANDIDATE_SOURCE_INVALID');
    const manifest = value?.manifest, sourceFiles = value?.sourceFiles;
    if (!plain(manifest) || manifest.dirty !== true || !text(manifest.diff, 8 * MAX_BYTES)
      || !digest(manifest.digest) || manifest.digest !== contentDigest(manifest.diff)
      || !fileList(manifest.changedFiles) || !plain(sourceFiles))
      fail('AGENT_CANDIDATE_SOURCE_INVALID', 'A complete, real Workspace Diff is required.');
    const changed = [...manifest.changedFiles].sort();
    const names = Object.keys(sourceFiles).sort();
    const required = [...new Set([...changed, ...snapshot.requiredFiles])].sort();
    if (!fileList(names) || !same(names, required)
      || names.some(path => typeof sourceFiles[path] !== 'string')
      || names.reduce((total, path) => total + Buffer.byteLength(sourceFiles[path]), 0) > MAX_BYTES)
      fail('AGENT_CANDIDATE_SOURCE_INVALID', 'Controlled source bytes are incomplete or exceed the source limits.');
    return { manifest, sourceFiles, changed, names };
  };
  const inspect = async args => {
    const input = requireJson(args, 'AGENT_TOOLS_ARGUMENT_INVALID');
    if (!keys(input, ['iterationPlan'], ['analysisRequest']))
      fail('AGENT_TOOLS_ARGUMENT_INVALID', 'Only iterationPlan and optional analysisRequest are accepted.');
    const request = Object.hasOwn(input, 'analysisRequest') ? normalizeAnalysisRequest(input.analysisRequest) : null;
    if (Object.hasOwn(input, 'analysisRequest') && !request)
      fail('AGENT_TOOLS_ARGUMENT_INVALID', 'Analysis request must use the existing bounded proposal contract.');
    const source = await capture();
    clock();
    const identity = { files: source.changed.join(', '), patchDigest: source.manifest.digest, sourceRunId: binding.runId };
    identity.workspaceDiffWitness = observeWorkspaceDiff({ manifest: source.manifest, plan: input.iterationPlan });
    const sourceObservation = observeCandidateSource({ mission, candidate: identity, sourceFiles: source.sourceFiles,
      requiredFiles: source.names });
    if (sourceObservation.status !== 'observed') fail('AGENT_CANDIDATE_SOURCE_INVALID', 'Source observation is incomplete.');
    const planning = validateIterationPlan({ plan: input.iterationPlan, planningContext, mission, candidate: identity,
      sourceObservation, sourceFiles: source.sourceFiles });
    return { passed: planning.passed, ...(planning.passed ? {} : { code: planning.code, detail: planning.detail }),
      planning: planning.observation, patchDigest: source.manifest.digest, sourceObservation,
      workspaceChange: { basis: 'workspace_git_HEAD', patchDigest: source.manifest.digest,
        startingPatch: digest(snapshot.sections.evidence?.workspaceStart?.patchDigest) ? {
          patchDigest: snapshot.sections.evidence.workspaceStart.patchDigest,
          status: snapshot.sections.evidence.workspaceStart.status || 'unknown',
          relation: snapshot.sections.evidence.workspaceStart.patchDigest === source.manifest.digest
            ? 'same_patch_digest' : 'different_patch_digest',
          limitation: 'Patch identity comparison only; not proof of source inheritance, novelty or semantic change.' } : null,
        changedFiles: [...source.changed], diffExcerpt: source.manifest.diff.slice(0, 6000),
        totalChars: source.manifest.diff.length, truncated: source.manifest.diff.length > 6000,
        parentIdentity: 'not_observed', authority: 'text_diff_only_not_semantic_change_verdict',
        limitation: 'Diff is relative to Workspace Git HEAD. Plan prior-attempt references do not prove source inheritance or current-best identity.' },
      ...(planning.passed ? { candidate: candidateFor(source.changed, planning.plan, request) } : {}) };
  };
  const submit = async args => {
    clock();
    const checked = await inspect(args);
    if (!checked.passed) fail(checked.code, checked.detail, { planning: checked.planning });
    const existing = await readSubmission();
    if (existing != null) {
      if (!verifyAgentCandidateSubmission({ submission: existing, expected }))
        fail('AGENT_CANDIDATE_SUBMISSION_INVALID', 'Existing submission is invalid; it cannot be replaced.');
      if (existing.patchDigest !== checked.patchDigest || !same(existing.sourceObservation, checked.sourceObservation)
        || !same(existing.candidate, checked.candidate))
        fail('AGENT_CANDIDATE_SUBMISSION_CONFLICT', 'A valid submission already exists for different source or metadata.');
      clock();
      return { accepted: true, idempotent: true, receipt: clone(existing) };
    }
    const receipt = { schemaVersion: SUBMISSION_SCHEMA, binding: clone(binding), candidate: checked.candidate,
      sourceObservation: checked.sourceObservation, patchDigest: checked.patchDigest, submittedAt: new Date(clock()).toISOString() };
    receipt.receiptDigest = contentDigest(canonicalJson(receipt));
    if (!verifyAgentCandidateSubmission({ submission: receipt, expected }))
      fail('AGENT_CANDIDATE_SUBMISSION_INVALID', 'Host-generated submission failed its integrity check.');
    clock(); // Last original-deadline check immediately before the injected write.
    await writeSubmission(clone(receipt));
    const stored = await readSubmission();
    if (!verifyAgentCandidateSubmission({ submission: stored, expected }) || !same(stored, receipt))
      fail('AGENT_CANDIDATE_SUBMISSION_NOT_CONFIRMED', 'Submission write could not be confirmed by a bound readback.');
    return { accepted: true, idempotent: false, receipt: clone(stored) };
  };
  // Serialize only competing sidecar submissions in this factory. This is not
  // a Mission scheduler, resource queue, retry loop or cross-run state store.
  let submissionTail = Promise.resolve();
  return {
    listTools: () => clone(analysisEnabled ? [...toolDefinitions, ANALYSIS_TOOL] : toolDefinitions),
    async call(name, args) {
      if (name === 'request_analysis' && analysisEnabled) {
        const input = requireJson(args, 'AGENT_TOOLS_ARGUMENT_INVALID');
        if (keys(input, ['taskId']) && text(input.taskId))
          return requireJson(await statusAnalysis({ ...expected, taskId: input.taskId }), 'AGENT_ANALYSIS_RESPONSE_INVALID');
        if (!keys(input, ['sourceTaskId', 'tools', 'reason'], ['metrics']) || !text(input.sourceTaskId))
          fail('AGENT_TOOLS_ARGUMENT_INVALID', 'Use exactly sourceTaskId/tools/reason/optional metrics, or taskId alone.');
        const { sourceTaskId, ...proposal } = input, request = normalizeAnalysisRequest(proposal);
        if (!request) fail('AGENT_TOOLS_ARGUMENT_INVALID', 'Analysis request must use the existing bounded proposal contract.');
        clock();
        return requireJson(await requestAnalysis({ ...expected, sourceTaskId, ...request }), 'AGENT_ANALYSIS_RESPONSE_INVALID');
      }
      clock();
      if (name === 'read_context') {
        const input = requireJson(args, 'AGENT_TOOLS_ARGUMENT_INVALID');
        if (!keys(input, ['section']) || !SECTIONS.includes(input.section))
          fail('AGENT_TOOLS_ARGUMENT_INVALID', 'read_context requires one declared section.');
        return { section: input.section, binding: clone(binding), value: clone(snapshot.sections[input.section]) };
      }
      if (name === 'check_candidate') return inspect(args);
      if (name === 'submit_candidate') {
        const result = submissionTail.then(() => submit(args));
        submissionTail = result.catch(() => {});
        return result;
      }
      fail('AGENT_TOOLS_UNKNOWN_TOOL', 'Unknown Agent candidate tool.');
    },
  };
}
