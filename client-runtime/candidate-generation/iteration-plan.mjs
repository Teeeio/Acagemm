import { canonicalJson, contentDigest, sourceFilesForRole } from '../execution-package-contract.mjs';
import { sourceObservationMatches, pythonCommentFeature } from './source-observation.mjs';
import { buildBoundIterationHistory } from './history.mjs';
import { validateExperienceContext } from '../experience-contract.mjs';

export const ITERATION_PLAN_SCHEMA = 'operator-studio.iteration-plan/v1';
export const AGENT_DIRECTED_CANDIDATE_SCHEMA = 'operator-studio.agent-directed-candidate/v1';
export const ITERATION_PLANNING_VERSION = 'operator-studio.iteration-planning/v2';
const LEGACY_PLANNING_VERSION = 'operator-studio.iteration-planning/v1';
const supportedPlanningVersion = value => value === ITERATION_PLANNING_VERSION || value === LEGACY_PLANNING_VERSION;
const freeze = v => { if (v && typeof v === 'object') { Object.values(v).forEach(freeze); Object.freeze(v); } return v; };
const stringRule = maxLength => ({ type: 'string', nonempty: true, maxLength });
const objectRule = (properties, optional = []) => ({ type: 'object', additionalProperties: false, required: Object.keys(properties).filter(k => !optional.includes(k)), properties });
const arrayRule = (items, maxItems, minItems = 0) => ({ type: 'array', minItems, maxItems, items });
export const AGENT_DIRECTED_CANDIDATE_CONSTRAINTS = freeze(objectRule({
  schemaVersion: { const: AGENT_DIRECTED_CANDIDATE_SCHEMA },
  parent: { anyOf: [{ type: 'null' }, objectRule({ sourceRunId: stringRule(160), patchDigest: stringRule(96) })] },
  hypothesis: stringRule(1200), testReason: stringRule(800),
}));
/** Shared existing format limits; string lengths use JavaScript UTF-16 code units. */
export const ITERATION_PLAN_CONSTRAINTS = freeze({ ...objectRule({
 schemaVersion: { const: ITERATION_PLAN_SCHEMA }, hypothesis: stringRule(1200),
 changeScope: arrayRule(objectRule({ file: { ...stringRule(240), format: 'portable-relative-file', forbiddenSeparator: '\\', absolutePrefix: '/', forbiddenPrefixPattern: '^[A-Za-z]:', separator: '/', forbiddenSegments: ['', '.', '..'] }, symbol: stringRule(160), change: stringRule(600) }, ['symbol']), 8, 1),
 evidenceRefs: arrayRule(objectRule({ factId: stringRule(100), claimedValue: { type: 'fact-value', stringMaxLength: 240, arrayMinItems: 1, arrayMaxItems: 8, primitiveTypes: ['finite-number', 'boolean', 'nonempty-string'], nestedArraysAllowed: false } }), 8),
 expectedEffect: objectRule({ metric: stringRule(120), direction: { enum: ['decrease', 'increase'] }, reason: stringRule(600) }),
 falsification: stringRule(800), priorAttempts: arrayRule(objectRule({ sourceRunId: stringRule(160), candidateDigest: stringRule(96), difference: stringRule(800) }), 12), assumptions: arrayRule(stringRule(600), 8),
 experiment: objectRule({ parentPatchDigest: stringRule(96), parentSourceRunId: stringRule(160), factor: stringRule(240),
   edit: objectRule({ file: { ...stringRule(240), format: 'portable-relative-file', forbiddenSeparator: '\\', absolutePrefix: '/', forbiddenPrefixPattern: '^[A-Za-z]:', separator: '/', forbiddenSegments: ['', '.', '..'] }, before: stringRule(4096), after: stringRule(4096) }) }, ['parentSourceRunId']),
  knowledgeUse: arrayRule(objectRule({knowledge: objectRule({id:stringRule(160),version:{type:'integer',minimum:1}}),
    action:stringRule(1200),singleVariableIntent:objectRule({factor:stringRule(240),parameters:{type:'object',additionalProperties:true}}),
    expectedObservation:stringRule(1200),failureCondition:stringRule(1200),
    implementation:objectRule({changeScopeIndex:{type:'integer',minimum:0,maximum:7},experimentFactor:stringRule(240),
      sourceRange:objectRule({startLine:{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER},endLine:{type:'integer',minimum:1,maximum:Number.MAX_SAFE_INTEGER}})},['sourceRange'])}),7),
  knowledgeNotUsed: arrayRule(objectRule({knowledge:objectRule({id:stringRule(160),version:{type:'integer',minimum:1}}),reason:stringRule(600)}),7),
}, ['experiment','knowledgeUse','knowledgeNotUsed']), stringLengthUnit: 'JavaScript UTF-16 code units', conditionalRules: [
  { when: 'evidenceRefs is empty', require: 'at least one assumptions item' },
  { when: 'knowledgeNotUsed is present', require: 'explicit knowledgeUse array' },
] });
const FORMAT = ITERATION_PLAN_CONSTRAINTS.properties;

const LIMITS = Object.freeze({ facts: 64, rounds: 12, bytes: 32 * 1024 });
const object = value => value !== null && typeof value === 'object' && !Array.isArray(value);
const text = (value, max = 1200) => typeof value === 'string' && value.trim().length > 0 && value.length <= max;
const exactKeys = (value, keys) => object(value) && Object.keys(value).every(key => keys.includes(key));
const primitive = value => typeof value === 'boolean' || (typeof value === 'number' && Number.isFinite(value)) || text(value, FORMAT.evidenceRefs.items.properties.claimedValue.stringMaxLength);
const factValue = value => primitive(value) || (Array.isArray(value) && value.length > 0 && value.length <= FORMAT.evidenceRefs.items.properties.claimedValue.arrayMaxItems && value.every(primitive));
const digestEqual = (a, b) => text(a, 96) && text(b, 96) && a.replace(/^sha256:/, '') === b.replace(/^sha256:/, '');
const fileRule = FORMAT.changeScope.items.properties.file;
const relativeFile = value => text(value, fileRule.maxLength) && !value.includes(fileRule.forbiddenSeparator)
  && !value.startsWith(fileRule.absolutePrefix) && !new RegExp(fileRule.forbiddenPrefixPattern).test(value)
  && !value.split(fileRule.separator).some(part => fileRule.forbiddenSegments.includes(part));
const clone = value => structuredClone(value);
const safeKnowledgeId = value => text(value,160) && /^[A-Za-z0-9][A-Za-z0-9_.:@-]*$/u.test(value) && !value.includes('..');
const declaredParameters = value => object(value) && Object.keys(value).length <=16 && Object.entries(value).every(([key,item]) =>
  /^[A-Za-z][A-Za-z0-9_.:-]{0,79}$/u.test(key) && !key.includes('..') && !['__proto__','prototype','constructor'].includes(key)
  && (typeof item==='boolean' || typeof item==='number' && Number.isFinite(item) || text(item,160)));
const knowledgeUsesValid = value => Array.isArray(value) && value.length<=7 && value.every(item =>
  exactKeys(item,['knowledge','action','singleVariableIntent','expectedObservation','failureCondition','implementation'])
  && exactKeys(item.knowledge,['id','version']) && safeKnowledgeId(item.knowledge.id) && Number.isSafeInteger(item.knowledge.version) && item.knowledge.version>0
  && text(item.action,1200) && text(item.expectedObservation,1200) && text(item.failureCondition,1200)
  && exactKeys(item.singleVariableIntent,['factor','parameters']) && text(item.singleVariableIntent.factor,240) && declaredParameters(item.singleVariableIntent.parameters)
  && exactKeys(item.implementation,['changeScopeIndex','experimentFactor','sourceRange']) && Number.isSafeInteger(item.implementation.changeScopeIndex)
  && item.implementation.changeScopeIndex>=0 && item.implementation.changeScopeIndex<=7 && text(item.implementation.experimentFactor,240)
  && (!Object.hasOwn(item.implementation,'sourceRange') || exactKeys(item.implementation.sourceRange,['startLine','endLine'])
    && Number.isSafeInteger(item.implementation.sourceRange.startLine) && item.implementation.sourceRange.startLine>0
    && Number.isSafeInteger(item.implementation.sourceRange.endLine) && item.implementation.sourceRange.endLine>=item.implementation.sourceRange.startLine))
  && new Set(value.map(item=>item.knowledge.id+'@'+item.knowledge.version)).size===value.length;
const knowledgeNotUsedValid = value => Array.isArray(value) && value.length<=7 && value.every(item =>
  exactKeys(item,['knowledge','reason']) && exactKeys(item.knowledge,['id','version'])
  && safeKnowledgeId(item.knowledge.id) && Number.isSafeInteger(item.knowledge.version) && item.knowledge.version>0 && text(item.reason,600))
  && new Set(value.map(item=>item.knowledge.id+'@'+item.knowledge.version)).size===value.length;


/** Bounded model proposal only. No field supplied here can create observed evidence. */
export function normalizeIterationPlan(value) {
  if (value?.schemaVersion === AGENT_DIRECTED_CANDIDATE_SCHEMA) {
    if (!exactKeys(value, Object.keys(AGENT_DIRECTED_CANDIDATE_CONSTRAINTS.properties))
      || !text(value.hypothesis, 1200) || !text(value.testReason, 800)
      || !(value.parent === null || exactKeys(value.parent, ['sourceRunId', 'patchDigest'])
        && text(value.parent.sourceRunId, 160) && /^sha256:[a-f0-9]{64}$/.test(value.parent.patchDigest || ''))) return null;
    return clone(value);
  }
  if (!exactKeys(value, Object.keys(FORMAT))
    || value.schemaVersion !== ITERATION_PLAN_SCHEMA || !text(value.hypothesis, FORMAT.hypothesis.maxLength)
    || !Array.isArray(value.changeScope) || !value.changeScope.length || value.changeScope.length > FORMAT.changeScope.maxItems
    || value.changeScope.some(item => !exactKeys(item, Object.keys(FORMAT.changeScope.items.properties)) || !relativeFile(item.file)
      || (item.symbol !== undefined && !text(item.symbol, FORMAT.changeScope.items.properties.symbol.maxLength)) || !text(item.change, FORMAT.changeScope.items.properties.change.maxLength))
    || !Array.isArray(value.evidenceRefs) || value.evidenceRefs.length > FORMAT.evidenceRefs.maxItems
    || value.evidenceRefs.some(item => !exactKeys(item, Object.keys(FORMAT.evidenceRefs.items.properties)) || !text(item.factId, FORMAT.evidenceRefs.items.properties.factId.maxLength) || !factValue(item.claimedValue))
    || !exactKeys(value.expectedEffect, Object.keys(FORMAT.expectedEffect.properties)) || !text(value.expectedEffect.metric, FORMAT.expectedEffect.properties.metric.maxLength)
    || !FORMAT.expectedEffect.properties.direction.enum.includes(value.expectedEffect.direction) || !text(value.expectedEffect.reason, FORMAT.expectedEffect.properties.reason.maxLength)
    || !text(value.falsification, FORMAT.falsification.maxLength) || !Array.isArray(value.priorAttempts) || value.priorAttempts.length > FORMAT.priorAttempts.maxItems
    || value.priorAttempts.some(item => !exactKeys(item, Object.keys(FORMAT.priorAttempts.items.properties))
      || !text(item.sourceRunId, FORMAT.priorAttempts.items.properties.sourceRunId.maxLength) || !text(item.candidateDigest, FORMAT.priorAttempts.items.properties.candidateDigest.maxLength) || !text(item.difference, FORMAT.priorAttempts.items.properties.difference.maxLength))
    || !Array.isArray(value.assumptions) || value.assumptions.length > FORMAT.assumptions.maxItems || value.assumptions.some(item => !text(item, FORMAT.assumptions.items.maxLength))
    || (value.experiment !== undefined && (!exactKeys(value.experiment, ['parentPatchDigest','parentSourceRunId','factor','edit'])
      || !/^sha256:[a-f0-9]{64}$/.test(value.experiment.parentPatchDigest || '')
      || (value.experiment.parentSourceRunId !== undefined && !text(value.experiment.parentSourceRunId,160))
      || !text(value.experiment.factor, 240) || !exactKeys(value.experiment.edit, ['file','before','after'])
      || !relativeFile(value.experiment.edit.file) || !text(value.experiment.edit.before,4096)
      || !text(value.experiment.edit.after,4096) || value.experiment.edit.before === value.experiment.edit.after))
    || (Object.hasOwn(value,'knowledgeUse') && !knowledgeUsesValid(value.knowledgeUse))
    || (Object.hasOwn(value,'knowledgeNotUsed') && (!knowledgeNotUsedValid(value.knowledgeNotUsed) || !Array.isArray(value.knowledgeUse)))
    || (!value.evidenceRefs.length && !value.assumptions.length)) return null;
  return clone(value);
}

/** Bounded host diagnostics only; never repairs the proposal or echoes its free text. */
export function inspectIterationPlan(value) {
 const plan = normalizeIterationPlan(value);
 if (plan) return { plan, errors: [] };
 const errors = [], maxErrors = 16;
 const add = (path, rule, metadata = {}) => { if (errors.length < maxErrors) errors.push({ path, rule, ...metadata }); };
 const field = (path, key) => `${path}.${String(key).replace(/[\r\n\t]/g, '?').slice(0,80)}`.slice(0,240);
 const inspect = (item, rule, path) => {
  if (errors.length >= maxErrors) return;
  if (rule.anyOf) { if (item !== null) inspect(item, rule.anyOf.find(option => option.type !== 'null'), path); return; }
  if (rule.const !== undefined) { if (item !== rule.const) add(path,'const',{expected:rule.const}); return; }
  if (rule.enum) { if (!rule.enum.includes(item)) add(path,'enum',{allowed:rule.enum}); return; }
  if (rule.type === 'object') {
   if(rule.additionalProperties===true && !rule.properties) {if(!declaredParameters(item))add(path,'bounded_typed_parameter_map');return;}
   if (!object(item)) { add(path,'object_required'); return; }
   for (const key of Object.keys(item).slice(0,maxErrors)) if (!Object.hasOwn(rule.properties,key)) add(field(path,key),'unknown_field');
   for (const [key,child] of Object.entries(rule.properties)) {
    if (item[key] === undefined) { if (rule.required.includes(key)) add(field(path,key),'required_field'); }
    else inspect(item[key],child,field(path,key));
   }
  } else if (rule.type === 'array') {
   if (!Array.isArray(item)) { add(path,'array_required'); return; }
   if (item.length < rule.minItems) add(path,'min_items',{limit:rule.minItems,actualLength:item.length});
   if (item.length > rule.maxItems) add(path,'max_items',{limit:rule.maxItems,actualLength:item.length});
   item.slice(0,rule.maxItems).forEach((entry,index)=>inspect(entry,rule.items,`${path}[${index}]`));
  } else if (rule.type === 'integer') {
   if(!Number.isSafeInteger(item))add(path,'safe_integer_required');
   else if(rule.minimum!==undefined && item<rule.minimum || rule.maximum!==undefined && item>rule.maximum)add(path,'integer_range');
  } else if (rule.type === 'string') {
   if (typeof item !== 'string') { add(path,'string_required'); return; }
   if (!item.trim().length) add(path,'nonempty_string',{actualLength:item.length});
   if (item.length > rule.maxLength) add(path,'max_length',{limit:rule.maxLength,actualLength:item.length});
   if (rule.format === 'portable-relative-file' && !relativeFile(item)) add(path,'portable_relative_file');
  } else if (rule.type === 'fact-value') {
   const scalar = (entry,p) => { if (typeof entry === 'string') inspect(entry,stringRule(rule.stringMaxLength),p);
    else if (typeof entry !== 'boolean' && !(typeof entry === 'number' && Number.isFinite(entry))) add(p,'finite_primitive_value'); };
   if (Array.isArray(item)) {
    if (item.length < rule.arrayMinItems) add(path,'min_items',{limit:rule.arrayMinItems,actualLength:item.length});
    if (item.length > rule.arrayMaxItems) add(path,'max_items',{limit:rule.arrayMaxItems,actualLength:item.length});
    item.slice(0,rule.arrayMaxItems).forEach((entry,index)=>scalar(entry,`${path}[${index}]`));
   } else scalar(item,path);
  }
 };
 inspect(value,value?.schemaVersion === AGENT_DIRECTED_CANDIDATE_SCHEMA ? AGENT_DIRECTED_CANDIDATE_CONSTRAINTS : ITERATION_PLAN_CONSTRAINTS,'$');
 if (value?.schemaVersion === AGENT_DIRECTED_CANDIDATE_SCHEMA && value.parent !== null
   && !/^sha256:[a-f0-9]{64}$/.test(value.parent?.patchDigest || '')) add('$.parent.patchDigest','source_digest_required');
 if (object(value) && Array.isArray(value.evidenceRefs) && Array.isArray(value.assumptions) && !value.evidenceRefs.length && !value.assumptions.length)
  add('$.assumptions','unmeasured_assumption_required',{limit:1,actualLength:0});
 if (object(value) && Object.hasOwn(value,'knowledgeNotUsed') && !Array.isArray(value.knowledgeUse))
  add('$.knowledgeUse','explicit_array_required_with_knowledge_not_used');
 return { plan:null, errors:errors.length ? errors : [{path:'$',rule:'invalid_format'}] };
}

function sourceBound(round, mission) {
  const candidate = round.candidate;
  return round.previous?.missionId === mission.id && round.previous?.projectId === mission.projectId
    && candidate?.identityStatus === 'bound' && text(candidate.sourceRunId, 160)
    && sourceObservationMatches(candidate.sourceObservation, { mission, candidateDigest: candidate.digest, sourceRunId: candidate.sourceRunId });
}

function measurementBound(round, mission) {
  if (!sourceBound(round, mission)) return false;
  const candidate = round.candidate, benchmark = round.benchmark, binding = benchmark?.sourceBinding?.binding;
  const files = candidate.sourceObservation.files;
  return benchmark?.status === 'observed' && files.length === 1 && files[0].path === 'run.py'
    && text(mission.semanticSnapshot?.digest, 160) && benchmark.semanticDigest === mission.semanticSnapshot.digest
    && text(benchmark.runId, 160) && text(benchmark.backendTaskId, 160) && text(benchmark.semanticDigest, 160)
    && binding?.runId === benchmark.runId && binding?.taskId === benchmark.backendTaskId
    && binding?.semanticDigest === benchmark.semanticDigest && binding?.candidateDigest === candidate.digest
    && binding?.sourceRunId === candidate.sourceRunId
    && digestEqual(benchmark.sourceBinding.candidateSourceDigest, files[0].sourceDigest)
    && digestEqual(benchmark.sourceBinding.oracleDigest, benchmark.oracleDigest);
}

function roundBinding(round) {
  return { candidateDigest: round.candidate.digest, sourceRunId: round.candidate.sourceRunId,
    runId: round.benchmark?.runId || null, taskId: round.benchmark?.backendTaskId || null,
    semanticDigest: round.benchmark?.semanticDigest || null };
}

function diagnosticBound(round, tool, role) {
  const expected = roundBinding(round), context = tool?.diagnosticContext;
  const source = round.candidate.sourceObservation.files.find(file => file.path === 'run.py');
  if (tool?.usableForOptimization !== true || tool?.bound !== true || !context
    || !Object.entries(expected).every(([key, value]) => text(value, 160) && tool.binding?.[key] === value)
    || !Object.entries(expected).every(([key, value]) => round.diagnostics?.binding?.[key] === value)
    || context.role !== role || !text(context.profile, 160) || !text(context.inputFingerprint, 160)
    || !(round.benchmark?.profiles || []).some(profile => profile.profile === context.profile)
    || !source || !digestEqual(context.candidateSourceDigest, source.sourceDigest)
    || !digestEqual(context.oracleDigest, round.benchmark?.oracleDigest)
    || !digestEqual(context.executedSourceDigest, role === 'candidate' ? context.candidateSourceDigest : context.oracleDigest)) return false;
  return true;
}

// Retain the producer's phase/receipt scope so resource facts cannot silently
// lose whether they came from the sampled window or the surrounding process.
// This projection does not verify markers or derive timing/overlap/attribution.
const scopeText = (value, max = 320) => text(value, max) ? value : null;
const tracePhaseScope = value => object(value) ? {
  status: scopeText(value.status, 80) || 'unknown', timeUnit: scopeText(value.timeUnit, 80) || 'unknown',
  scope: scopeText(value.scope), receiptHash: scopeText(value.receiptHash, 96),
  reportSha256: scopeText(value.reportSha256, 96), sourceFile: scopeText(value.sourceFile),
  orderingWitness: object(value.orderingWitness) ? {
    field: scopeText(value.orderingWitness.field, 80), comparison: scopeText(value.orderingWitness.comparison, 160),
    limitation: scopeText(value.orderingWitness.limitation, 600),
  } : null,
} : null;

const diagnosticScope = (kind, tool, candidateTool) => {
  const dc = tool.diagnosticContext;
  return { tool: kind, toolVersion: dc.toolVersion || 'unknown', eventScope: dc.eventScope || 'unknown',
    warmupRangeObserved: tool.warmupRangeObserved === true, comparisonUsable: candidateTool.comparisonUsable === true,
    warmStateVerified: typeof dc.warmStateVerified === 'boolean' ? dc.warmStateVerified : null,
    phaseVerificationScope: scopeText(dc.phaseVerificationScope, 600) || 'unknown',
    phaseReceiptHash: scopeText(dc.phaseEvidence?.receiptHash, 96), tracePhase: tracePhaseScope(dc.tracePhase),
    kernelAttribution: dc.kernelSelection?.attribution || 'unknown' };
};
const traceEventScope = (scope, event, index) => ({ ...scope, kernelName: event.name || 'unknown',
  eventIndex: index, timeUnit: event.timeUnit || 'unknown',
  eventPhase: ['sample', 'outside-sample', 'marker'].includes(event.phase) ? event.phase : 'unknown' });

/** Freeze only existing, identity-bound observations; never infer launch resources from source. */
export function buildIterationPlanningContext({ mission = {}, baseline = {}, roundFacts = null, runId, roundId = null, requireValidatedPlan = false, requireKnowledgeDisposition = false, experimentStart = null, experienceContext = null, generationSnapshot = null } = {}) {
  const agentDirected = mission.iterationPolicy?.kind === 'agent-directed-v1';
  const observedStart = experimentStart?.sourceObservation;
  const strictPythonStart = Boolean(sourceObservationMatches(observedStart, { mission,
    candidateDigest: experimentStart?.patchDigest, sourceRunId: observedStart?.binding?.sourceRunId })
    && observedStart.files.length && observedStart.files.every(file => file.path.endsWith('.py')));
  const context = { contractVersion: strictPythonStart ? ITERATION_PLANNING_VERSION : LEGACY_PLANNING_VERSION, required: true,
    missionId: mission.id || null, projectId: mission.projectId || null, runId: runId || null,
    semanticDigest: mission.semanticSnapshot?.digest || null, facts: [], priorAttempts: [], requiredFactIds: [],
    ...(roundId != null ? { roundId } : {}),
    ...(requireValidatedPlan === true ? { requireValidatedPlan: true } : {}),
    ...(experimentStart ? { experimentStart: clone(experimentStart) } : {}),
    ...(agentDirected ? { iterationPolicy: clone(mission.iterationPolicy),
      ...(generationSnapshot ? { generationSnapshot: clone(generationSnapshot) } : {}) } : {}),
    history: { availableRounds: 0, omittedRounds: 0, excludedUnboundRecords: 0, maxRounds: LIMITS.rounds, omittedFacts: false },
    limitations: [
      agentDirected ? 'Agent-directed admission binds the actual generation parent and candidate source; the concise hypothesis is not semantic, causal or performance proof.'
        : strictPythonStart ? 'The captured Python start supports v2 exact numeric source-parameter admission; this is not semantic or causal proof.'
        : 'Strict numeric source-parameter admission is unsupported for this missing, invalid or non-Python source observation; this new catalog retains v1 bounded-source rules.',
      ...(!agentDirected && experimentStart?.mode === 'optimization' ? ['General optimization binds changed source to the qualified measured parent without single-variable or causal authority. An explicit experiment opts into the original controlled source rules and cannot fall back on failure.'] : []),
      'A fact is one recorded observation with its original source and scope; it is not a bottleneck conclusion.',
      'Source excerpts and declared target profiles are not evaluated hardware facts. Missing observations remain unknown.',
      'Diagnostic counters and instrumented durations cannot replace formal benchmark values or grant a Gate verdict.',
      'The bounded history is not a complete search space. A failed attempt does not establish a performance ceiling.',
    ] };
  const scoped = roundFacts?.target?.missionId === mission.id && roundFacts?.target?.projectId === mission.projectId
    && roundFacts?.previous?.missionId === mission.id && roundFacts?.previous?.projectId === mission.projectId;
  const history = scoped ? roundFacts.history?.schemaVersion === 'operator-studio.bound-iteration-history/v1'
    && roundFacts.history.missionId === mission.id && roundFacts.history.projectId === mission.projectId
    ? roundFacts.history : buildBoundIterationHistory({}, mission, roundFacts) : null;
  const rounds = (Array.isArray(history?.rounds) ? history.rounds : []).slice(0, LIMITS.rounds);
  context.history.availableRounds = rounds.length;
  context.history.omittedRounds = Number.isSafeInteger(history?.omittedRounds) ? history.omittedRounds : 0;
  context.history.excludedUnboundRecords = Number.isSafeInteger(history?.excludedUnboundRecords) ? history.excludedUnboundRecords : 0;
  const add = ({ kind, name, value, unit = 'unknown', binding, scope = {} }) => {
    if (!factValue(value)) return;
    if (context.facts.length >= LIMITS.facts) { context.history.omittedFacts = true; return; }
    const fact = { kind, name, value: clone(value), unit, binding: clone(binding), scope: clone(scope) };
    fact.id = `fact:${contentDigest(canonicalJson(fact)).replace(/^sha256:/, '')}`;
    if (context.facts.some(item => item.id === fact.id)) return fact.id;
    if (Buffer.byteLength(canonicalJson({ ...context, facts: [...context.facts, fact] })) > LIMITS.bytes - 1024) { context.history.omittedFacts = true; return; }
    context.facts.push(fact);
    return fact.id;
  };
  const requireFact = fact => {
    const id = add(fact);
    if (id && context.requiredFactIds.length < 4 && !context.requiredFactIds.includes(id)) context.requiredFactIds.push(id);
  };
  // A semantic source identity, not a claim that recorded hardware executed
  // these bytes. A baseline run ID alone cannot supply that missing witness.
  const oracle = baseline.oracleRunPy || baseline.materializer?.result?.runPy;
  const semantic = mission.semanticSnapshot;
  const materializedOracle = baseline.materializer?.result?.runPy;
  const sourceConflict = typeof baseline.oracleRunPy === 'string' && baseline.oracleRunPy.length
    && typeof materializedOracle === 'string' && materializedOracle.length && baseline.oracleRunPy !== materializedOracle;
  if (!sourceConflict && typeof oracle === 'string' && oracle.length && semantic?.status === 'frozen'
    && text(semantic.digest, 160) && digestEqual(contentDigest(oracle), semantic.correctnessContract?.oracleDigest)
    && digestEqual(contentDigest(oracle), semantic.benchmarkContract?.baselineDigest)) {
    requireFact({ kind: 'source_identity', name: 'baseline.oracle.sourceDigest', value: contentDigest(oracle),
      binding: { missionId: mission.id, projectId: mission.projectId, semanticDigest: semantic.digest, role: 'baseline' },
      scope: { authority: 'frozen_formal_oracle_identity_only', entrypoint: 'run(inputs)',
        measurementSourceBinding: 'not_recorded', sourcePath: scopeText(baseline.source?.path, 240),
        limitation: 'Full supplied oracle bytes match both frozen semantic digests. Not a measured launch count, cost, source-execution witness or performance verdict; the Workspace seed is separate.' } });
  }
  for (const round of rounds) {
    if (!sourceBound(round, mission)) continue;
    const candidate = round.candidate;
    if (!context.priorAttempts.some(item => item.sourceRunId === candidate.sourceRunId && item.candidateDigest === candidate.digest)) {
      context.priorAttempts.push({ sourceRunId: candidate.sourceRunId, candidateDigest: candidate.digest,
        hypothesis: typeof candidate.hypothesis === 'string' ? candidate.hypothesis.slice(0, 600) : null,
        change: typeof candidate.change === 'string' ? candidate.change.slice(0, 600) : null,
        planningStatus: candidate.iterationPlanning?.status || 'not_recorded',
        decision: typeof round.decision?.outcome === 'string' ? round.decision.outcome.slice(0, 120) : null,
        correctness: round.correctness?.status || 'not_observed' });
    }
    if (!measurementBound(round, mission)) continue;
    const binding = roundBinding(round);
    // Preserve one unambiguous retained sample observation, not an exclusive
    // workload claim over omitted events, before optional counters
    // consume the bounded catalog. Do not substitute an older source or setup.
    const tracer = round.diagnostics?.tracer, dc = tracer?.diagnosticContext;
    const primary = mission.semanticSnapshot?.testSpec?.benchmark?.primaryProfile || 'primary';
    if (round === rounds[0] && diagnosticBound(round, tracer, 'candidate') && dc.profile === primary
      && dc.warmStateVerified === true && dc.tracePhase?.status === 'sample_window_verified') {
      const samples = (tracer.events || []).map((event, index) => ({ event, index })).filter(item => item.event.phase === 'sample');
      if (samples.length === 1) {
        const { event, index } = samples[0];
        const scope = { ...traceEventScope(diagnosticScope('tracer', tracer, tracer), event, index),
          eventSelectionScope: 'retained_event_projection_not_exclusive_workload',
          eventCoverageStatus: scopeText(tracer.eventCoverage?.status, 80) || 'unknown',
          omittedEvents: Number.isSafeInteger(tracer.omittedEvents) && tracer.omittedEvents >= 0 ? tracer.omittedEvents : null };
        for (const axis of ['x', 'y', 'z']) if (Number.isSafeInteger(event.args?.block?.[axis]) && event.args.block[axis] > 0)
          requireFact({ kind: 'trace_observation', name: `trace.block.${axis}`, value: event.args.block[axis],
            binding: { ...binding, role: 'candidate', profile: dc.profile,
              executedSourceDigest: dc.executedSourceDigest, inputFingerprint: dc.inputFingerprint }, scope });
      }
    }
    for (const profile of round.benchmark.profiles || []) {
      if (!text(profile.profile, 160) || !text(profile.unit, 80)) continue;
      for (const key of ['value', 'p95', 'min', 'max', 'samples']) {
        if (typeof profile[key] !== 'number' || !Number.isFinite(profile[key])) continue;
        add({ kind: 'benchmark_observation', name: `benchmark.${key}`, value: profile[key],
          unit: key === 'samples' ? profile.timing?.samplesUnit || 'unknown' : profile.unit, binding: { ...binding, profile: profile.profile, role: 'candidate' },
          scope: { metric: profile.metric || 'unknown', comparisonBaselineRunId: round.benchmark.comparisonBaselineRunId || null,
            settled: typeof profile.settled === 'boolean' ? profile.settled : null } });
      }
    }
    for (const kind of ['profiler', 'tracer']) {
      const candidateTool = round.diagnostics?.[kind];
      for (const [role, tool] of [['candidate', candidateTool], ['baseline', candidateTool?.baseline]]) {
        if (role === 'baseline' && (candidateTool?.comparisonUsable !== true
          || candidateTool.warmupRangeObserved !== true || tool?.warmupRangeObserved !== true
          || candidateTool.diagnosticContext?.profile !== tool?.diagnosticContext?.profile
          || candidateTool.diagnosticContext?.inputFingerprint !== tool?.diagnosticContext?.inputFingerprint)) continue;
        if (!diagnosticBound(round, tool, role)) continue;
        const dc = tool.diagnosticContext;
        const bound = { ...binding, role, profile: dc.profile, executedSourceDigest: dc.executedSourceDigest, inputFingerprint: dc.inputFingerprint };
        const scope = diagnosticScope(kind, tool, candidateTool);
        // Preserve requested counters before optional hardware and trace metadata.
        if (kind === 'profiler') for (const [index, kernel] of (tool.kernels || []).slice(0, 8).entries())
          for (const metric of (kernel.metrics || []).slice(0, 8)) if (text(metric.name, 240))
            add({ kind: 'counter_observation', name: metric.name, value: metric.value, unit: metric.unit || 'unknown', binding: bound,
              scope: { ...scope, kernelName: kernel.kernelName || 'unknown', kernelIndex: index } });
        for (const key of ['vendor', 'deviceName', 'deviceIndex']) if (primitive(dc.hardware?.[key]))
          add({ kind: 'hardware_observation', name: `hardware.${key}`, value: dc.hardware[key], binding: bound, scope });
        for (const [key, value] of Object.entries(dc.hardware?.versions || {})) if (text(key, 80))
          add({ kind: 'hardware_observation', name: `hardware.versions.${key}`, value, binding: bound, scope });
        if (kind === 'tracer') for (const [index, event] of (tool.events || []).slice(0, 8).entries()) {
          for (const key of ['grid', 'block', 'mem', 'mtreg_occupancy(%)', 'shared_memeory_occupancy(%)', 'max_block_size']) {
            const observed = event.args?.[key];
            // Real trace DTOs carry block/grid axes and memory resources as objects.
            // Preserve their literal scalar fields; never derive total threads or units.
            const leaves = object(observed) ? Object.entries(observed).slice(0, 12)
              .filter(([field]) => text(field, 80)).map(([field, value]) => [`${key}.${field}`, value]) : [[key, observed]];
            for (const [name, value] of leaves) {
              // The priority block fact already carries this exact observation
              // plus its retained-event limitation; do not duplicate it without scope.
              if (context.facts.some(fact => context.requiredFactIds.includes(fact.id) && fact.name === `trace.${name}`
                && fact.scope.eventIndex === index && canonicalJson(fact.binding) === canonicalJson(bound))) continue;
              add({ kind: 'trace_observation', name: `trace.${name}`, value, binding: bound,
                scope: traceEventScope(scope, event, index) });
            }
          }
        }

      }
    }
  }
  // A post-measure compiled artifact can challenge a resource estimate, but it
  // cannot become a measured-window fact or an evidenceRefs/Gate authority.
  // Only the newest round may supply this advisory; never borrow an older load.
  const latest = rounds[0], executionObservation = latest?.diagnostics?.executionObservation;
  if (latest && measurementBound(latest, mission) && executionObservation?.bound === true
    && executionObservation.usableForHypothesis === true && executionObservation.advisoryOnly === true
    && executionObservation.usableForOptimization === false && executionObservation.publishable === false
    && executionObservation.scope === 'post-measure-calls-only-not-formal-branch-proof'
    && executionObservation.formalBranch === 'unknown'
    && Object.entries(roundBinding(latest)).every(([key, value]) => executionObservation.binding?.[key] === value
      && latest.diagnostics.binding?.[key] === value)
    && digestEqual(executionObservation.candidateSourceDigest, latest.benchmark.sourceBinding.candidateSourceDigest)
    && digestEqual(executionObservation.oracleDigest, latest.benchmark.oracleDigest)
    && (latest.benchmark.profiles || []).some(profile => profile.profile === executionObservation.profile)
    && Array.isArray(executionObservation.loadedKernels) && executionObservation.loadedKernels.length) {
    const advisory = { kind: 'post_measure_compiled_resources',
      authority: 'bound_post_measure_observation_only', observation: clone(executionObservation) };
    if (Buffer.byteLength(canonicalJson(advisory)) <= 6144
      && Buffer.byteLength(canonicalJson({ ...context, advisories: [advisory] })) <= LIMITS.bytes - 1024)
      context.advisories = [advisory];
    else context.history.omittedAdvisories = true;
  }
  if (experienceContext != null) {
    validateExperienceContext(experienceContext,{projectId:mission.projectId,missionId:mission.id,roundId});
    context.knowledgeCatalog={contextId:experienceContext.contextId,repositoryRevision:experienceContext.repositoryRevision,roundId,
      items:experienceContext.items.filter(item=>item.kind==='guidance').slice(0,7).map(item=>({id:item.id,version:item.version,useAs:item.useAs,
        ...(experienceContext.knowledgeViews?.some(view=>view.id===item.id && view.version===item.version)?{restrictedView:'hardware-independent-parts'}:{})}))};
    if(!agentDirected && requireKnowledgeDisposition===true && context.knowledgeCatalog.items.length) context.knowledgeCatalog.dispositionRequired=true;

  }
  // Prior attempt rows are independently bounded, and source strings never enter the catalog.
  while (Buffer.byteLength(canonicalJson(context)) > LIMITS.bytes - 128 && context.facts.length) {
    const removed = context.facts.pop();
    context.requiredFactIds = context.requiredFactIds.filter(id => id !== removed.id);
    context.history.omittedFacts = true;
  }
  const catalog = { ...context, catalogDigest: contentDigest(canonicalJson(context)) };
  const bytes = Buffer.byteLength(canonicalJson(catalog));
  if (bytes > LIMITS.bytes) throw Object.assign(new Error('Frozen generation context exceeds the 32 KiB planning contract.'),
    { code: 'CANDIDATE_PLANNING_CONTEXT_TOO_LARGE', status: 409, details: { bytes, maxBytes: LIMITS.bytes } });
  return catalog;
}

/** Frozen source/catalog advisory for the host's same-round, read-only metadata recovery.
 * This DTO grants no tools, hardware admission, extra attempt or renewed deadline.
 */
export function buildCandidateMetadataRepair({ mission = {}, candidate = {}, sourceObservation = null,
  planningContext = null, planning = null } = {}) {
  if (planning?.passed !== false || !text(planning.code, 100) || !planningContext
    || !sourceObservationMatches(sourceObservation, { mission, candidateDigest: candidate.patchDigest,
      sourceRunId: candidate.sourceRunId })) return null;
  const { catalogDigest, ...catalog } = planningContext;
  const roundPrefix = `${mission.id}:round:`;
  const roundNumber = typeof planningContext.roundId === 'string' && planningContext.roundId.startsWith(roundPrefix)
    ? Number(planningContext.roundId.slice(roundPrefix.length)) : NaN;
  if (!supportedPlanningVersion(planningContext.contractVersion) || planningContext.required !== true
    || planningContext.missionId !== mission.id || planningContext.projectId !== (mission.projectId || null)
    || planningContext.runId !== candidate.sourceRunId
    || planningContext.semanticDigest !== (mission.semanticSnapshot?.digest || null)
    || !text(planningContext.semanticDigest, 160) || !Number.isSafeInteger(roundNumber) || roundNumber < 1
    || planningContext.roundId !== `${roundPrefix}${roundNumber}`
    || !Array.isArray(planningContext.facts) || !Array.isArray(planningContext.priorAttempts)
    || catalogDigest !== contentDigest(canonicalJson(catalog))
    || Buffer.byteLength(canonicalJson(planningContext)) > LIMITS.bytes + 128
    || !text(candidate.id, 160) || !text(candidate.files, 2048)) return null;
  return {
    schemaVersion: 'operator-studio.candidate-metadata-repair/v1', authority: 'metadata_repair_advisory_only',
    binding: { missionId: mission.id, projectId: mission.projectId || null,
      sourceRunId: candidate.sourceRunId, candidateDigest: candidate.patchDigest,
      sourceSetDigest: sourceObservation.sourceSetDigest, semanticDigest: planningContext.semanticDigest,
      catalogDigest, roundId: planningContext.roundId },
    candidate: { id: candidate.id, files: candidate.files, patchDigest: candidate.patchDigest,
      sourceRunId: candidate.sourceRunId },
    sourceObservation: clone(sourceObservation), planningContext: clone(planningContext),
    failure: { code: planning.code, detail: planning.detail || null,
      errors: clone(planning.observation?.errors || []) },
    instruction: 'Return genuine candidate metadata and a valid iterationPlan for these unchanged source files and exact frozen catalog. Read only; do not edit, apply a patch, invent evidence, copy foreign history or renew the original round. This advisory is not source admission, correctness or a performance verdict.',
  };
}

/** Match the frozen repair to host-owned Mission and active round identity.
 * The caller still enforces the original deadline, attempt limit and source re-read.
 */
export function metadataRepairMatchesContext({ metadataRepair, mission = {}, roundBudget = null,
  sourceObservation = null, planningContext = null } = {}) {
  if (metadataRepair?.schemaVersion !== 'operator-studio.candidate-metadata-repair/v1'
    || metadataRepair.authority !== 'metadata_repair_advisory_only'
    || roundBudget?.status !== 'active' || !Number.isSafeInteger(roundBudget.roundNumber)
    || roundBudget.roundNumber < 1 || roundBudget.roundId !== `${mission.id}:round:${roundBudget.roundNumber}`
    || metadataRepair.binding?.roundId !== roundBudget.roundId) return false;
  const rebuilt = buildCandidateMetadataRepair({ mission, candidate: metadataRepair.candidate,
    sourceObservation: metadataRepair.sourceObservation, planningContext: metadataRepair.planningContext,
    planning: { passed: false, code: metadataRepair.failure?.code, detail: metadataRepair.failure?.detail,
      observation: { errors: metadataRepair.failure?.errors } } });
  return Boolean(rebuilt && canonicalJson(rebuilt) === canonicalJson(metadataRepair)
    && (!sourceObservation || canonicalJson(sourceObservation) === canonicalJson(metadataRepair.sourceObservation))
    && (!planningContext || canonicalJson(planningContext) === canonicalJson(metadataRepair.planningContext)));
}

// Conservative Python tokens only: strings/comments are opaque, not candidate code.
// Position capture is local to this pure admission check, never a new catalog/entity.
function parameterTokens(source) {
  const tokens = [], stack = [];
  let offset = 0, line = 1;
  const notCall = new Set(['def', 'class', 'if', 'elif', 'while', 'for', 'with', 'return', 'yield', 'assert', 'except', 'lambda', 'match', 'case']);
  while (offset < source.length) {
    const char = source[offset];
    if (/\s/.test(char)) { if (char === '\n') line++; offset++; continue; }
    if (char === '#') { while (offset < source.length && source[offset] !== '\n') offset++; continue; }
    const start = offset, startLine = line;
    const string = /^(?:rf|fr|br|rb|r|u|b|f)?(['"])/i.exec(source.slice(offset));
    if (string) {
      const quote = string[1], quoteOffset = offset + string[0].length - 1;
      const triple = source.slice(quoteOffset, quoteOffset + 3) === quote.repeat(3);
      const delimiter = quote.repeat(triple ? 3 : 1);
      offset = quoteOffset + delimiter.length;
      let closed = false;
      while (offset < source.length) {
        if (source[offset] === '\\') {
          if (source[offset + 1] === '\n') line++;
          offset += 2; continue;
        }
        if (source.slice(offset, offset + delimiter.length) === delimiter) { offset += delimiter.length; closed = true; break; }
        if (source[offset] === '\n') { if (!triple) return null; line++; }
        offset++;
      }
      if (!closed) return null;
      tokens.push({ type: 'string', value: source.slice(start, offset), start, end: offset, line: startLine });
      continue;
    }
    const name = /^[A-Za-z_][A-Za-z0-9_]*/.exec(source.slice(offset));
    const number = /^(?:\d(?:_?\d)*(?:\.(?:\d(?:_?\d)*)?)?|\.\d(?:_?\d)*)(?:[eE][+-]?\d(?:_?\d)*)?/.exec(source.slice(offset));
    let type, value;
    if (name) { type = 'name'; value = name[0]; }
    else if (number) { type = 'number'; value = number[0]; }
    else {
      value = /^(?:\*\*=|\/\/=|<<=|>>=|==|!=|<=|>=|:=|\*\*|\/\/|<<|>>|->|[+\-*/%@&|^]=|[()\[\]{},.:;=+\-*/%@&|^~<>!\\])/.exec(source.slice(offset))?.[0];
      if (!value) return null;
      type = 'operator';
    }
    offset += value.length;
    const token = { type, value, start, end: offset, line: startLine, call: stack.at(-1)?.call === true };
    if ('([{'.includes(value)) {
      const previous = tokens.at(-1), beforePrevious = tokens.at(-2);
      const call = value === '(' && ((previous?.type === 'name' && !notCall.has(previous.value)
        && !['def', 'class'].includes(beforePrevious?.value)) || [')', ']'].includes(previous?.value));
      stack.push({ opener: value, call });
    } else if (')]}'.includes(value)) {
      const opened = stack.pop();
      if (!opened || '([{'.indexOf(opened.opener) !== ')]}'.indexOf(value)) return null;
    }
    tokens.push(token);
  }
  return stack.length ? null : tokens;
}

function numericBinding(tokens, index) {
  const number = tokens[index];
  if (number?.type !== 'number' || !Number.isFinite(Number(number.value.replaceAll('_', '')))) return null;
  const literal = number.value.replaceAll('_', '');
  if (/^0[0-9]+$/.test(literal) && !/^0+$/.test(literal)) return null; // Invalid Python decimal integer.
  const signed = ['+', '-'].includes(tokens[index - 1]?.value);
  const valueIndex = index - (signed ? 1 : 0), operator = tokens[valueIndex - 1], symbol = tokens[valueIndex - 2];
  if (symbol?.type !== 'name' || symbol.line !== number.line || tokens[valueIndex - 3]?.value === '.') return null;
  const next = tokens[index + 1];
  let kind = null;
  if (operator?.value === '=') {
    if (symbol.call && ['(', ','].includes(tokens[valueIndex - 3]?.value) && [',', ')'].includes(next?.value))
      return { kind: 'call_keyword', symbol: symbol.value, line: symbol.line,
        value: (signed && tokens[index - 1].value === '-' ? -1 : 1) * Number(number.value.replaceAll('_', '')) };
    const onLine = tokens.filter(token => token.line === number.line);
    const expected = signed ? [symbol, operator, tokens[index - 1], number] : [symbol, operator, number];
    if (onLine.length === expected.length && onLine.every((token, i) => token === expected[i])) kind = 'named_assignment';
  } else if (['<', '<=', '>', '>='].includes(operator?.value)
    && (!tokens[valueIndex - 3] || tokens[valueIndex - 3].line < symbol.line
      || ['if', 'elif', 'while', 'and', 'or', 'not', 'assert', 'return', 'yield', '(', '[', ',', ':', '='].includes(tokens[valueIndex - 3].value))
    && (!next || next.line > number.line || ['and', 'or', 'else', ':', ')', ']', '}', ','].includes(next.value))) kind = 'comparison_bound';
  if (!kind) return null;
  return { kind, symbol: symbol.value, line: symbol.line,
    value: (signed && tokens[index - 1].value === '-' ? -1 : 1) * Number(number.value.replaceAll('_', '')) };
}

function inspectNumericParameter({ file, parentSource, candidateSource, factor }) {
  const fail = detail => ({ passed: false, code: 'CANDIDATE_EXPERIMENT_PARAMETER_CONFLICT', detail });
  if (!file.endsWith('.py')) return fail('The v2 numeric source-parameter grammar currently supports Python source only.');
  const parent = parameterTokens(parentSource), candidate = parameterTokens(candidateSource);
  if (!parent || !candidate || parent.length !== candidate.length) return fail('Unsupported source syntax or more than one numeric token changed.');
  const changes = parent.flatMap((token, i) => token.type === candidate[i].type && token.value === candidate[i].value ? [] : [i]);
  if (changes.length !== 1) return fail('Change exactly one finite numeric literal in a named assignment, call keyword or named comparison bound.');
  const index = changes[0], oldToken = parent[index], newToken = candidate[index];
  const oldBinding = numericBinding(parent, index), newBinding = numericBinding(candidate, index);
  if (oldToken.type !== 'number' || newToken.type !== 'number' || !oldBinding || !newBinding
    || oldBinding.kind !== newBinding.kind || oldBinding.symbol !== newBinding.symbol || oldBinding.line !== newBinding.line
    || oldBinding.value === newBinding.value) return fail('The changed literal must retain its uniquely identified named scalar binding.');
  if (parentSource.slice(0, oldToken.start) !== candidateSource.slice(0, newToken.start)
    || parentSource.slice(oldToken.end) !== candidateSource.slice(newToken.end))
    return fail('All source bytes outside the one numeric token must remain exactly unchanged.');
  const sites = parent.flatMap((token, i) => token.line === oldBinding.line && token.type === 'number' ? [numericBinding(parent, i)] : [])
    .filter(binding => binding?.symbol === oldBinding.symbol && binding.line === oldBinding.line);
  if (sites.length !== 1) return fail('Multiple numeric sites for the same symbol on one parent line are ambiguous.');
  const expectedFactor = `${file}:L${oldBinding.line}:${oldBinding.symbol}`;
  if (factor !== expectedFactor) return fail(`factor must equal the actual parent source location ${expectedFactor}.`);
  return { passed: true, parameter: { file, line: oldBinding.line, symbol: oldBinding.symbol, kind: oldBinding.kind,
    before: oldToken.value, after: newToken.value, factor: expectedFactor } };
}

// Reconstruct one explicitly declared edit against the captured whole source.
// Controlled qualification and initial/repair source usage are separate facts.
function inspectSourceExperiment({ plan, start, mission, candidate, sourceFiles, strictParameter = false }) {
  const reject = (code, detail) => ({ passed: false, code, detail });
  // Even reconstruction may not name a different source as its actual parent.
  if (start && plan.experiment && (plan.experiment.parentPatchDigest !== start.patchDigest
    || (plan.experiment.parentSourceRunId !== undefined
      && plan.experiment.parentSourceRunId !== start.parent?.binding?.sourceRunId)))
    return reject('CANDIDATE_EXPERIMENT_PARENT_CONFLICT', 'The declared experiment parent differs from the actual host-captured starting source.');
  const controlled = start?.mode === 'controlled';
  if (!controlled && !plan.experiment) return { passed: true, observation: null };
  if (!controlled && !['initial', 'repair'].includes(start?.mode))
    return reject('CANDIDATE_EXPERIMENT_SOURCE_REQUIRED', 'An explicit source edit requires its actual captured initial or repair start.');
  const exactSources = strictParameter || !controlled;
  const parent = start.sourceObservation;
  if (!/^sha256:[a-f0-9]{64}$/.test(start.patchDigest || '')
    || !sourceObservationMatches(parent, { mission, candidateDigest: start.patchDigest,
      sourceRunId: controlled ? parent?.binding?.sourceRunId : candidate.sourceRunId }))
    return reject('CANDIDATE_EXPERIMENT_PARENT_CONFLICT', controlled ? 'A controlled experiment requires the actual host-captured starting source.'
      : 'The declared source edit requires the actual host-captured original source.');
  const experiment = plan.experiment;
  if (!experiment) return reject('CANDIDATE_EXPERIMENT_REQUIRED', 'Declare one factor and one bounded before/after edit against the captured starting patch.');
  if (experiment.parentPatchDigest !== start.patchDigest)
    return reject('CANDIDATE_EXPERIMENT_PARENT_CONFLICT', 'The experiment parent differs from the actual starting Workspace patch.');
  if (controlled && start.parent && (start.parent.status !== 'measured' || !start.parent.binding?.sourceRunId
    || experiment.parentSourceRunId !== start.parent.binding.sourceRunId))
    return reject('CANDIDATE_EXPERIMENT_PARENT_CONFLICT', 'Copy parentSourceRunId from this catalog’s qualified measured parent; historical prose is not the starting source.');
  const { file, before, after } = experiment.edit;
  if (plan.changeScope.some(scope => scope.file !== file))
    return reject('CANDIDATE_EXPERIMENT_SCOPE_CONFLICT', controlled ? 'A controlled experiment changes one file; all changeScope entries must name it.'
      : 'The declared source edit changes one file; all changeScope entries must name it.');
  if (!object(sourceFiles) || typeof sourceFiles[file] !== 'string')
    return reject('CANDIDATE_EXPERIMENT_SOURCE_REQUIRED', controlled ? 'Actual candidate source is required to verify the controlled edit.'
      : 'Actual candidate source is required to verify the original source edit.');
  const names = Object.keys(sourceFiles).sort(), expected = parent.files.map(item => item.path).sort();
  if (canonicalJson(names) !== canonicalJson(expected) || !expected.includes(file))
    return reject('CANDIDATE_EXPERIMENT_CONTROLS_CHANGED', controlled ? 'Controlled source files must exactly match the captured starting file set.'
      : 'Original source edit files must exactly match the captured starting file set.');
  const actual = sourceFiles[file];
  if (actual.split(after).length !== 2)
    return reject('CANDIDATE_EXPERIMENT_EDIT_AMBIGUOUS', 'The declared replacement must occur exactly once in the actual candidate.');
  const reconstructed = actual.replace(after, () => before);
  if (reconstructed.split(before).length !== 2)
    return reject('CANDIDATE_EXPERIMENT_EDIT_AMBIGUOUS', 'The declared original fragment must identify one starting location.');
  const controls = [];
  for (const original of parent.files) {
    const content = original.path === file ? reconstructed : sourceFiles[original.path];
    if (typeof content !== 'string') return reject('CANDIDATE_EXPERIMENT_SOURCE_REQUIRED', 'A starting source control is missing.');
    const lexical = original.featureMethod === 'python_comment_whitespace_lexical/v1'
      ? pythonCommentFeature(content) : null;
    const matched = contentDigest(content) === original.sourceDigest
      || (!exactSources && lexical !== null && contentDigest(lexical) === original.featureDigest);
    if (!matched) return reject('CANDIDATE_EXPERIMENT_CONTROLS_CHANGED', 'Executable source changed outside the declared edit: ' + original.path);
    controls.push({ file: original.path, sourceControl: contentDigest(content) === original.sourceDigest ? 'exact_bytes' : 'existing_python_lexical_feature' });
  }
  const parameter = strictParameter && controlled ? inspectNumericParameter({ file, parentSource: reconstructed, candidateSource: actual, factor: experiment.factor }) : null;
  if (parameter && !parameter.passed) return parameter;
  return { passed: true, observation: { authority: !controlled ? 'source_reconstruction_only' : strictParameter ? 'single_source_numeric_parameter' : 'bounded_source_replacement_only',
    ...(!controlled ? { mode: start.mode } : {}),
    ...(parameter ? { parameter: parameter.parameter } : {}),
    parentPatchDigest: start.patchDigest, candidatePatchDigest: candidate.patchDigest,
    ...(controlled && start.parent ? { measuredParent: clone(start.parent) } : {}),
    factor: experiment.factor, file, beforeDigest: contentDigest(before), afterDigest: contentDigest(after), controls,
    limitation: !controlled ? 'Captured initial or repair source reconstructed with exact remaining bytes; parameter identity, measured control and causal isolation remain unknown.'
      : strictParameter ? 'One source numeric parameter and exact remaining bytes; this does not prove semantic independence, runtime branch execution, correctness or improvement.'
      : 'One bounded text replacement and preserved controls; this does not prove one semantic variable, runtime branch execution, correctness or improvement.' } };
}

// General optimization is source lineage, not a controlled experiment. The
// host-frozen start and the freshly captured candidate supply both sides; a
// model's changeScope cannot stand in for either source observation.
function inspectOptimizationSourceChange({ plan, start, mission, candidate, sourceObservation, sourceFiles, agentDirected = false }) {
  const reject = (code, detail) => ({ passed: false, code, detail });
  const parent = start?.parent, binding = parent?.binding, original = start?.sourceObservation;
  const digest = value => typeof value === 'string' && /^sha256:[a-f0-9]{64}$/.test(value);
  if (parent?.status !== 'measured' || !['accepted_best', 'verified_reference', ...(agentDirected ? ['measured_branch'] : [])].includes(parent.kind)
    || !binding || binding.missionId !== mission.id || binding.projectId !== (mission.projectId || null)
    || binding.semanticDigest !== mission.semanticSnapshot?.digest || binding.candidateDigest !== start.patchDigest
    || !digest(start.patchDigest) || !digest(binding.manifestDigest)
    || !['candidateId', 'sourceRunId', 'runId', 'taskId', 'queueTaskId'].every(key => text(binding[key], 160))
    || binding.sourceRunId === candidate.sourceRunId
    || !sourceObservationMatches(original, { mission, candidateDigest: start.patchDigest, sourceRunId: candidate.sourceRunId })
    || parent.sourceSetDigest !== original.sourceSetDigest)
    return reject('CANDIDATE_SOURCE_CHANGE_PARENT_CONFLICT', 'General optimization requires the qualified measured parent and this generation’s exact host-captured starting source.');
  if (!object(sourceFiles) || !sourceObservationMatches(sourceObservation, { mission,
    candidateDigest: candidate.patchDigest, sourceRunId: candidate.sourceRunId }) || !digest(candidate.patchDigest))
    return reject('CANDIDATE_SOURCE_CHANGE_SOURCE_CONFLICT', 'General optimization requires an actual current candidate source observation bound to this Mission and generation.');
  const names = Object.keys(sourceFiles).sort(), expected = original.files.map(file => file.path).sort();
  if (new Set(expected).size !== expected.length || expected.some(file => !relativeFile(file))
    || canonicalJson(names) !== canonicalJson(expected)
    || canonicalJson(sourceObservation.files.map(file => file.path).sort()) !== canonicalJson(expected))
    return reject('CANDIDATE_SOURCE_CHANGE_SOURCE_CONFLICT', 'General optimization must preserve the complete captured source file set; missing or additional files are not admitted.');
  const changedFiles = [];
  for (const file of expected) {
    const before = original.files.find(item => item.path === file), after = sourceObservation.files.find(item => item.path === file), content = sourceFiles[file];
    if (typeof content !== 'string' || !Number.isSafeInteger(before.bytes) || before.bytes < 0
      || after.sourceDigest !== contentDigest(content) || after.bytes !== Buffer.byteLength(content))
      return reject('CANDIDATE_SOURCE_CHANGE_SOURCE_CONFLICT', 'Current source bytes differ from the actual captured candidate observation: ' + file);
    if (before.sourceDigest !== after.sourceDigest) changedFiles.push({ file, beforeDigest: before.sourceDigest, afterDigest: after.sourceDigest });
  }
  const scoped = [...new Set(plan.changeScope.map(item => item.file))].sort();
  if (!changedFiles.length || start.patchDigest === candidate.patchDigest
    || canonicalJson(scoped) !== canonicalJson(changedFiles.map(item => item.file)))
    return reject('CANDIDATE_SOURCE_CHANGE_SCOPE_CONFLICT', 'changeScope must name every and only source file changed from the actual captured parent; an unchanged implementation is not a general source change.');
  const protectedPaths = new Set(['oracle', 'acceptance'].flatMap(role => sourceFilesForRole(mission, role).map(file => file.path)));
  if (changedFiles.some(item => protectedPaths.has(item.file)))
    return reject('CANDIDATE_SOURCE_CHANGE_PROTECTED_SOURCE', 'General optimization cannot change the declared independent oracle or acceptance source.');
  return { passed: true, observation: { authority: 'captured_source_change_only',
    parentPatchDigest: start.patchDigest, candidatePatchDigest: candidate.patchDigest,
    parentSourceSetDigest: original.sourceSetDigest, candidateSourceSetDigest: sourceObservation.sourceSetDigest,
    measuredParent: clone(parent), changedFiles, parameterIdentity: 'unknown', causalIsolation: 'unknown',
    limitation: 'Exact source identity and changed-file scope from the qualified captured parent only; not single-variable isolation, semantic knowledge adoption, executed branch, correctness or performance benefit.' } };
}

function inspectSourceApplication({ use, useIndex, plan, start, mission, candidate, sourceObservation, sourceFiles }) {
  const range = use.implementation.sourceRange;
  const unavailable = reason => ({ passed: true, observation: null, reason });
  const conflict = detail => ({ passed: false, code: 'CANDIDATE_KNOWLEDGE_SOURCE_MAPPING_CONFLICT', detail });
  if (!range) return unavailable('No verified original source edit proof.');
  const file = plan.changeScope[use.implementation.changeScopeIndex].file, actual = sourceFiles?.[file];
  if (typeof actual !== 'string') return conflict('The declared source range requires the actual captured candidate file.');
  const lines = actual.split(/\r?\n/);
  if (range.endLine > lines.length) return conflict('The declared source range exceeds the actual candidate file.');
  const sourceFile = sourceObservation?.files?.find(item => item.path === file);
  if (!sourceObservationMatches(sourceObservation, { mission, candidateDigest: candidate.patchDigest, sourceRunId: candidate.sourceRunId })
    || sourceFile?.sourceDigest !== contentDigest(actual))
    return conflict('The source range does not match the original candidate source observation.');
  // The current Git Diff is relative to HEAD. Only an actually clean captured
  // start can use it as evidence of this generation's changes. Dirty starts
  // retain the existing exact reconstruction/controlled experiment path.
  if (!['initial', 'repair'].includes(start?.mode) || start.patchDigest !== contentDigest('')
    || !sourceObservationMatches(start.sourceObservation, { mission, candidateDigest: start.patchDigest, sourceRunId: candidate.sourceRunId }))
    return unavailable('Source-range change relative to the captured start is unproven; the starting patch is not a verified clean HEAD.');
  const parentFile = start.sourceObservation.files.find(item => item.path === file);
  if (parentFile?.sourceDigest === sourceFile.sourceDigest) return unavailable('The captured file has no source change.');
  const witness = candidate.workspaceDiffWitness;
  if (witness?.authority !== 'host-workspace-manifest' || witness.schemaVersion !== 'operator-studio.workspace-diff/v1'
    || witness.rawDiffDigest !== candidate.patchDigest || !/^sha256:[a-f0-9]{64}$/.test(witness.actualDiffDigest ?? '')
    || !Number.isSafeInteger(witness.diffBytes) || witness.diffBytes <= 0 || !witness.changedFiles?.includes(file))
    return unavailable('Original host Diff range evidence is unavailable.');
  const matches = (Array.isArray(witness.sourceRanges) ? witness.sourceRanges : []).filter(item => item.useIndex === useIndex);
  if (!matches.length) return unavailable('Original host Diff range evidence is unavailable.');
  const observed = matches[0];
  if (matches.length !== 1 || observed.file !== file || observed.startLine !== range.startLine || observed.endLine !== range.endLine)
    return conflict('The original host Diff range differs from this exact plan reference.');
  if (observed.status !== 'observed') return unavailable('The declared range has no complete host-observed added Diff lines.');
  const rangeDigest = contentDigest(canonicalJson(lines.slice(range.startLine - 1, range.endLine)));
  if (observed.rangeDigest !== rangeDigest || !Number.isSafeInteger(observed.changedLines) || observed.changedLines <= 0
    || observed.changedLines > range.endLine - range.startLine + 1)
    return conflict('The current source range differs from the actual host Diff content.');
  return { passed: true, observation: { authority: 'host_diff_source_range', file, ...range,
    rangeDigest, changedLines: observed.changedLines, sourceDigest: sourceFile.sourceDigest,
    sourceSetDigest: sourceObservation.sourceSetDigest, parentPatchDigest: start.patchDigest,
    candidatePatchDigest: candidate.patchDigest, actualDiffDigest: witness.actualDiffDigest,
    limitation: 'The Agent-associated range contains source changes from the captured clean start. Semantic adoption, executed branch and causal benefit remain unknown.' } };
}

/** Admission metadata only: never changes correctness, benchmark or Gate evidence. */
export function validateIterationPlan({ plan, planInvalid = false, planningContext = null,
  mission = {}, candidate = {}, sourceObservation = null, sourceFiles = null, workspaceObserved = false } = {}) {
  const binding = { missionId: mission.id || null, projectId: mission.projectId || null,
    candidateDigest: candidate.patchDigest || null, sourceRunId: candidate.sourceRunId || null,
    sourceSetDigest: sourceObservation?.status === 'observed' ? sourceObservation.sourceSetDigest : null };
  const rejected = (code, detail) => ({ passed: false, code, detail,
    observation: { status: 'rejected', contractVersion: planningContext?.contractVersion || null, binding } });
  const inspected = inspectIterationPlan(plan), normalized = inspected.plan;
  if (planInvalid || (plan != null && !normalized)) {
    const supplied = Array.isArray(candidate.iterationPlanErrors) ? candidate.iterationPlanErrors : inspected.errors;
    const errors = supplied.slice(0,16).filter(e => object(e) && text(e.path,240) && text(e.rule,80)).map(e => ({ path:e.path, rule:e.rule,
      ...(Number.isSafeInteger(e.limit) && e.limit >= 0 ? {limit:e.limit}:{}),
      ...(Number.isSafeInteger(e.actualLength) && e.actualLength >= 0 ? {actualLength:e.actualLength}:{}),
      ...(text(e.expected,100) ? {expected:e.expected}:{}),
      ...(Array.isArray(e.allowed) && e.allowed.length <= 8 && e.allowed.every(v=>text(v,80)) ? {allowed:clone(e.allowed)}:{}) }));
    const diagnostics = errors.length ? errors : [{path:'$',rule:'invalid_format'}];
    const detail = 'Candidate supplied an invalid structured iteration plan. Format errors: ' + diagnostics.map(e =>
      `${e.path}: ${e.rule}${e.limit !== undefined ? ` (limit=${e.limit}, actualLength=${e.actualLength ?? 'unknown'})`:''}${e.expected ? ` expected=${e.expected}`:''}${e.allowed ? ` allowed=${JSON.stringify(e.allowed)}`:''}`).join('; ');
    const result = rejected('CANDIDATE_ITERATION_PLAN_INVALID', detail);
    result.observation.errors = diagnostics;
    return result;
  }
  if ((normalized?.knowledgeUse?.length || normalized?.knowledgeNotUsed?.length) && !planningContext?.knowledgeCatalog) return rejected('CANDIDATE_KNOWLEDGE_REFERENCE_UNKNOWN', 'Knowledge use requires an exact host-frozen visible catalog.');
  const agentDirected = mission.iterationPolicy?.kind === 'agent-directed-v1';
  if (normalized?.schemaVersion === AGENT_DIRECTED_CANDIDATE_SCHEMA && !agentDirected)
    return rejected('CANDIDATE_ITERATION_POLICY_CONFLICT', 'The concise candidate contract requires an explicit agent-directed Mission policy.');
  if (agentDirected && !planningContext)
    return rejected('CANDIDATE_PLANNING_CONTEXT_CONFLICT', 'Agent-directed generation requires the original frozen context.');
  if (planningContext == null) return { passed: true, plan: normalized,
    observation: { status: 'not_recorded', contractVersion: null, binding, reason: 'planning_context_not_recorded' } };
  const { catalogDigest, ...catalog } = planningContext;
  if (!supportedPlanningVersion(planningContext.contractVersion) || planningContext.required !== true
    || planningContext.missionId !== mission.id || planningContext.projectId !== (mission.projectId || null)
    || !candidate.sourceRunId || planningContext.runId !== candidate.sourceRunId
    || planningContext.semanticDigest !== (mission.semanticSnapshot?.digest || null)
    || !Array.isArray(planningContext.facts) || !Array.isArray(planningContext.priorAttempts)
    || catalogDigest !== contentDigest(canonicalJson(catalog)))
    return rejected('CANDIDATE_PLANNING_CONTEXT_CONFLICT', 'The frozen planning catalog does not match this Mission, source run or contract.');
  if (agentDirected) {
    if (canonicalJson(planningContext.iterationPolicy ?? null) !== canonicalJson(mission.iterationPolicy))
      return rejected('CANDIDATE_ITERATION_POLICY_CONFLICT', 'The generation policy must match its original frozen context.');
    if (normalized?.schemaVersion !== AGENT_DIRECTED_CANDIDATE_SCHEMA)
      return rejected('CANDIDATE_ITERATION_PLAN_REQUIRED', 'Supply the concise parent, optimization hypothesis and test reason for this generation.');
    if (!object(sourceFiles) || !sourceObservationMatches(sourceObservation, { mission,
      candidateDigest: candidate.patchDigest, sourceRunId: candidate.sourceRunId }))
      return rejected('CANDIDATE_SOURCE_CHANGE_SOURCE_CONFLICT', 'Candidate identity must come from captured Workspace bytes.');
    const start = planningContext.experimentStart;
    let sourceChange = null;
    if (start?.parent?.status === 'measured') {
      if (normalized.parent?.sourceRunId !== start.parent.binding?.sourceRunId
        || normalized.parent?.patchDigest !== start.patchDigest)
        return rejected('CANDIDATE_SOURCE_CHANGE_PARENT_CONFLICT', 'The candidate must name the measured parent actually captured at generation start.');
      const changed = (start.sourceObservation?.files || []).filter(before =>
        sourceObservation.files.some(after => after.path === before.path && after.sourceDigest !== before.sourceDigest));
      const inspected = inspectOptimizationSourceChange({ plan: { changeScope: changed.map(file => ({ file: file.path })) },
        start, mission, candidate, sourceObservation, sourceFiles, agentDirected: true });
      if (!inspected.passed) return rejected(inspected.code, inspected.detail);
      sourceChange = inspected.observation;
    } else if (normalized.parent !== null || !['initial', 'repair'].includes(start?.mode)) {
      return rejected('CANDIDATE_SOURCE_CHANGE_PARENT_CONFLICT', 'Only an initial or repair generation without a measured parent may use parent:null.');
    }
    return { passed: true, plan: normalized, observation: { status: 'validated',
      contractVersion: planningContext.contractVersion, catalogDigest, binding,
      ...(sourceChange ? { sourceChange } : {}), parent: clone(normalized.parent),
      authority: 'source_identity_and_candidate_contract_only',
      limitation: 'A bound parent and testable proposal do not establish correctness, performance improvement or a Gate verdict.' } };
  }
  const requiredFactIds = planningContext.requiredFactIds ?? [];
  if (!Array.isArray(requiredFactIds) || requiredFactIds.length > 4 || new Set(requiredFactIds).size !== requiredFactIds.length
    || requiredFactIds.some(id => !text(id, 100) || planningContext.facts.filter(fact => fact.id === id).length !== 1))
    return rejected('CANDIDATE_PLANNING_CONTEXT_CONFLICT', 'Required references must be at most four unique facts in this exact frozen catalog.');
  // Host-controlled source admission applies even to a compatible direct
  // Runtime entry without a tracked round or requireValidatedPlan flag.
  const controlledSourceRequired = ['controlled', 'optimization'].includes(planningContext.experimentStart?.mode);
  const knowledgeDispositionRequired = planningContext.knowledgeCatalog?.dispositionRequired === true;
  if (workspaceObserved && (planningContext.requireValidatedPlan === true || controlledSourceRequired || knowledgeDispositionRequired) && !normalized)
    return rejected('CANDIDATE_ITERATION_PLAN_REQUIRED', 'The frozen current-generation policy requires candidate metadata and a validated structured plan. Workspace source was observed, but no plan was supplied; retain that source for bounded metadata recovery, never invent a plan or a new deadline.');
  if (workspaceObserved && planningContext.requireValidatedPlan !== true && !controlledSourceRequired && !knowledgeDispositionRequired
    && !normalized?.experiment && !Object.hasOwn(normalized ?? {},'knowledgeNotUsed')) return { passed: true, plan: null, observation: { status: 'unavailable',
    contractVersion: planningContext.contractVersion, catalogDigest, binding, reason: 'workspace_observed_without_structured_plan',
    limitation: 'Workspace admission survives the existing degraded fallback; no validated iteration plan was recorded.' } };
  if (!normalized) return rejected('CANDIDATE_ITERATION_PLAN_REQUIRED', 'This generation requires a structured iteration plan with evidence or explicit assumptions, expected effect and a falsification condition.');
  const changed = String(candidate.files || '').split(',').map(value => value.trim());
  if (normalized.changeScope.some(item => !changed.includes(item.file)))
    return rejected('CANDIDATE_ITERATION_PLAN_SCOPE_MISMATCH', 'Iteration plan changeScope must name files in the admitted complete Workspace Diff.');
  const resolvedEvidence = [];
  for (const reference of normalized.evidenceRefs) {
    const matches = planningContext.facts.filter(item => item.id === reference.factId);
    if (matches.length !== 1) return rejected('CANDIDATE_ITERATION_PLAN_EVIDENCE_UNKNOWN', 'Iteration plan refers to a fact absent from the frozen, bound observation catalog.');
    if (canonicalJson(matches[0].value) !== canonicalJson(reference.claimedValue))
      return rejected('CANDIDATE_ITERATION_PLAN_FACT_CONFLICT', 'Iteration plan claimedValue differs from the recorded observation; do not replace measured facts with a hardware assumption.');
    resolvedEvidence.push(clone(matches[0]));
  }
  const missingRequired = requiredFactIds.filter(id => !normalized.evidenceRefs.some(reference => reference.factId === id));
  if (missingRequired.length) return rejected('CANDIDATE_ITERATION_PLAN_EVIDENCE_REQUIRED',
    'Acknowledge these frozen source/resource facts with exact evidenceRefs factId and claimedValue: ' + missingRequired.map(id => {
      const fact = planningContext.facts.find(item => item.id === id);
      return `${id} (${fact.name}=${canonicalJson(fact.value)})`;
    }).join('; ') + '. Preserve their source/profile/phase scope; acknowledgement does not prove the hypothesis or free-text reasoning.');
  for (const attempt of normalized.priorAttempts) if (!planningContext.priorAttempts.some(item => item.sourceRunId === attempt.sourceRunId && item.candidateDigest === attempt.candidateDigest))
    return rejected('CANDIDATE_ITERATION_PLAN_HISTORY_CONFLICT', 'Iteration plan references a prior attempt absent from this bounded, source-bound Mission history.');
  const latest = planningContext.priorAttempts[0];
  if (latest && !normalized.priorAttempts.some(item => item.sourceRunId === latest.sourceRunId && item.candidateDigest === latest.candidateDigest))
    return rejected('CANDIDATE_ITERATION_PLAN_HISTORY_REQUIRED', 'Explain the concrete difference from the latest source-bound attempt; a rollback does not erase its outcome.');
  const knowledgeCatalog = planningContext.knowledgeCatalog;
  for(const disposition of [...(normalized.knowledgeUse ?? []),...(normalized.knowledgeNotUsed ?? [])]) {
    if(!knowledgeCatalog || knowledgeCatalog.roundId!==planningContext.roundId || !text(knowledgeCatalog.contextId,160)
      || !Array.isArray(knowledgeCatalog.items) || !knowledgeCatalog.items.some(item=>item.id===disposition.knowledge.id && item.version===disposition.knowledge.version))
      return rejected('CANDIDATE_KNOWLEDGE_REFERENCE_UNKNOWN','Knowledge reference is absent from the exact visible frozen catalog.');
  }
  const used = new Set((normalized.knowledgeUse ?? []).map(item=>item.knowledge.id+'@'+item.knowledge.version));
  const notUsed = new Set((normalized.knowledgeNotUsed ?? []).map(item=>item.knowledge.id+'@'+item.knowledge.version));
  if([...notUsed].some(key=>used.has(key)))
    return rejected('CANDIDATE_KNOWLEDGE_DISPOSITION_CONFLICT','An exact knowledge version cannot be both used and not used.');
  if(knowledgeDispositionRequired && (!Array.isArray(normalized.knowledgeUse) || !Array.isArray(knowledgeCatalog.items)
    || knowledgeCatalog.items.some(item=>!used.has(item.id+'@'+item.version) && !notUsed.has(item.id+'@'+item.version))))
    return rejected('CANDIDATE_KNOWLEDGE_DISPOSITION_REQUIRED','Explicitly declare use or a non-use reason for every exact reference in this fresh frozen knowledge catalog.');
  for(const [index,use] of (normalized.knowledgeUse ?? []).entries()) {
    const scopeIndex=use.implementation.changeScopeIndex, scope=normalized.changeScope[scopeIndex];
    if(!scope)
      return rejected('CANDIDATE_KNOWLEDGE_MAPPING_CONFLICT',`knowledgeUse[${index}].implementation.changeScopeIndex must select an existing changeScope entry; changeScope[${scopeIndex}] is absent.`);
    if(use.singleVariableIntent.factor!==use.implementation.experimentFactor)
      return rejected('CANDIDATE_KNOWLEDGE_MAPPING_CONFLICT',`knowledgeUse[${index}].singleVariableIntent.factor must exactly equal knowledgeUse[${index}].implementation.experimentFactor.`);
    if(normalized.experiment && use.implementation.experimentFactor!==normalized.experiment.factor)
      return rejected('CANDIDATE_KNOWLEDGE_MAPPING_CONFLICT',`knowledgeUse[${index}].implementation.experimentFactor must exactly equal experiment.factor and knowledgeUse[${index}].singleVariableIntent.factor.`);
    if(normalized.experiment && scope.file!==normalized.experiment.edit.file)
      return rejected('CANDIDATE_KNOWLEDGE_MAPPING_CONFLICT',`knowledgeUse[${index}].implementation.changeScopeIndex maps to changeScope[${scopeIndex}].file, which must exactly equal experiment.edit.file.`);
  }
  const start = planningContext.experimentStart, optimization = start?.mode === 'optimization'
    ? inspectOptimizationSourceChange({ plan: normalized, start, mission, candidate, sourceObservation, sourceFiles }) : null;
  if (optimization && !optimization.passed) return rejected(optimization.code, optimization.detail);
  const explicitControlled = Boolean(optimization && normalized.experiment);
  // An explicit experiment is never retried as a general change on failure.
  // Use a local view, keeping the exact original host catalog untouched.
  const controlled = inspectSourceExperiment({ plan: normalized, start: explicitControlled ? { ...start, mode: 'controlled' } : start,
    mission, candidate, sourceFiles, strictParameter: planningContext.contractVersion === ITERATION_PLANNING_VERSION });
  if (!controlled.passed) return rejected(controlled.code, controlled.detail);
  const sourceApplications = [];
  for (const [useIndex, use] of (normalized.knowledgeUse ?? []).entries()) {
    const application = inspectSourceApplication({ use, useIndex, plan: normalized, start: planningContext.experimentStart,
      mission, candidate, sourceObservation, sourceFiles });
    if (!application.passed) return rejected(application.code, application.detail);
    sourceApplications.push(application);
  }
  return { passed: true, plan: normalized, observation: { status: 'validated', contractVersion: planningContext.contractVersion,
    catalogDigest, binding, resolvedEvidence, priorAttempts: clone(normalized.priorAttempts),
    ...(controlled.observation ? { [explicitControlled || start.mode === 'controlled' ? 'controlledExperiment' : 'sourceEdit']: controlled.observation } : {}),
    ...(optimization && !explicitControlled ? { sourceChange: optimization.observation } : {}),
    ...(Object.hasOwn(normalized,'knowledgeUse') ? {knowledgeUse:normalized.knowledgeUse.map((use,useIndex)=>{
      const parameter=controlled.observation?.parameter, values=use.singleVariableIntent.parameters;
      const tokens=parameter && typeof sourceFiles?.[parameter.file]==='string'?parameterTokens(sourceFiles[parameter.file]):null;
      const actualParameters=tokens?.flatMap((token,index)=>{const site=token.type==='number'?numericBinding(tokens,index):null;
        return site?.line===parameter.line && site.symbol===parameter.symbol?[site.value]:[];}) ?? [];
      const parameterBound=parameter && actualParameters.length===1 && Object.keys(values).length===1 && Object.hasOwn(values,parameter.symbol)
        && typeof values[parameter.symbol]==='number' && values[parameter.symbol]===actualParameters[0];
      const application = sourceApplications[useIndex];
      return {knowledge:clone(use.knowledge),stage:'planned',file:normalized.changeScope[use.implementation.changeScopeIndex].file,
        sourceEditMapped:Boolean(controlled.observation || application.observation),parameterIdentity:parameterBound?'bound':'unknown',
        ...(application.observation ? {sourceApplication:clone(application.observation)} : {}),
        causalIsolation:'unknown',reason:controlled.observation?'Mapped source replacement; runtime causal isolation is unproven.'
          :application.observation?'The Agent-associated range contains actual source changes; semantic adoption, branch execution and causal benefit remain unknown.':application.reason};
    })}:{}),
    ...(Object.hasOwn(normalized,'knowledgeNotUsed') ? {knowledgeNotUsed:clone(normalized.knowledgeNotUsed)}:{}),
    authority: 'structural_and_reference_validation_only',
    limitation: 'Checks source scope, exact cited values and history identities; it does not prove the hypothesis, inspect all free-text reasoning or grant a performance verdict.' } };
}
