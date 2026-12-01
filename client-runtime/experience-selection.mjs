// Phase 3 A: deterministic optimization-hypothesis selection (TEAM_HANDOFF §6 方案 D,
// PHASE3_WIKI_CONTRACT.md "A: metadata and selector API").
//
// This module is pure: no imports, no clock, no storage, no provider, no model. It must
// NOT import experience-contract.mjs — the contract imports this module, so importing back
// would create a cycle and violate the state-domain boundary. Selection metadata is
// provenance and relevance signal only; it is never evidence and never grants access.

export const WIKI_SELECTION_POLICY_VERSION = 'operator-studio.optimization-hypothesis-selection/v1';

const LIMITS = Object.freeze({
  entries: 32,
  entryLength: 160,
  features: 8,
  featuresPerKind: 2,
  value: 160,
  basis: 1000,
  preferredIds: 20,
  repeatedAttempts: 20,
  attemptKey: 160,
  identifier: 160,
  sourcePath: 240,
});

const METADATA_FIELDS = ['source', 'sourceCommit', 'sourcePath', 'pageId', 'sourceDigest', 'unitDigest', 'type', 'topics', 'symptoms', 'candidateTechniques', 'architectures', 'applicability'];
const APPLICABILITY_FIELDS = ['mode', 'reviewId', 'hardware', 'architectures', 'requiredCapabilities', 'software'];
const APPLICABILITY_MODES = ['unreviewed', 'architecture-specific', 'reviewed-transfer'];
const FEATURE_KINDS = ['structure', 'failure', 'symptom', 'technique'];
const OPTION_FIELDS = ['features', 'target', 'preferredIds', 'repeatedAttempts'];
const TARGET_FIELDS = ['hardware', 'architecture', 'capabilities', 'software'];
const IDENTIFIER = /^[A-Za-z0-9][A-Za-z0-9_.:@-]*$/u;
const WIKI_PATH = /^wiki\/(?:[A-Za-z0-9._-]+\/)*[A-Za-z0-9._-]+\.md$/u;

const hasControl = (value) => {
  for (const character of value) {
    const code = character.codePointAt(0);
    if (code <= 8 || (code >= 11 && code <= 12) || (code >= 14 && code <= 31) || code === 127) return true;
  }
  return false;
};
const invalid = (message) => { throw Object.assign(new Error(message), { code: 'EXPERIENCE_SELECTION_INVALID', status: 400 }); };
const plain = (value, allowed, label) => {
  if (!value || typeof value !== 'object' || Array.isArray(value) || ![Object.prototype, null].includes(Object.getPrototypeOf(value))) invalid(`${label} must be a plain object`);
  for (const key of Reflect.ownKeys(value)) {
    const descriptor = Object.getOwnPropertyDescriptor(value, key);
    if (typeof key !== 'string' || ['__proto__', 'constructor', 'prototype'].includes(key) || !descriptor.enumerable || !('value' in descriptor) || (allowed && !allowed.includes(key))) invalid(`${label} contains an unsupported field`);
  }
  return value;
};
const bounded = (value, label, max) => {
  if (typeof value !== 'string' || !value.trim() || value.length > max || hasControl(value)) invalid(`${label} must be a bounded nonempty string`);
  return value.trim();
};
const digest = (value, label) => {
  if (typeof value !== 'string' || !/^[a-f0-9]{64}$/u.test(value)) invalid(`${label} must be a 64 character lowercase SHA-256 digest`);
  return value;
};
const identifier = (value, label) => {
  const result = bounded(value, label, LIMITS.identifier);
  if (!IDENTIFIER.test(result) || result.includes('..')) invalid(`${label} is not a safe identifier`);
  return result;
};
const positiveInteger = (value, label) => {
  if (!Number.isSafeInteger(value) || value < 1) invalid(`${label} must be a positive integer`);
  return value;
};
const choice = (value, allowed, label) => {
  if (!allowed.includes(value)) invalid(`${label} must be one of ${allowed.join(', ')}`);
  return value;
};
const array = (value, label, max, normalize) => {
  if (!Array.isArray(value) || value.length > max) invalid(`${label} must be a bounded array`);
  for (const key of Reflect.ownKeys(value)) {
    if (key !== 'length' && (typeof key !== 'string' || !/^(0|[1-9][0-9]*)$/u.test(key) || !('value' in Object.getOwnPropertyDescriptor(value, key)))) invalid(`${label} contains unsupported array properties`);
  }
  const result = [];
  for (let index = 0; index < value.length; index++) {
    if (!Object.hasOwn(value, index)) invalid(`${label} cannot contain holes`);
    const item = normalize(value[index]);
    if (!result.includes(item)) result.push(item);
  }
  return result;
};
const strings = (value, label, { max = LIMITS.entries, itemMax = LIMITS.entryLength, lowercase = false } = {}) => array(value, label, max, (item) => {
  const result = bounded(item, label, itemMax);
  return lowercase ? result.toLowerCase() : result;
});

// Metadata is a bounded canonical object. Applicability dimensions are machine facing and
// are lowercased like scope; raw topics/symptoms/techniques/architectures stay as provenance.
function normalizeApplicability(value) {
  plain(value, APPLICABILITY_FIELDS, 'selectionMetadata.applicability');
  const mode = choice(value.mode, APPLICABILITY_MODES, 'selectionMetadata.applicability.mode');
  const reviewId = mode === 'unreviewed'
    ? (value.reviewId === undefined || value.reviewId === null ? null : invalid('selectionMetadata.applicability.reviewId must be null for unreviewed'))
    : identifier(value.reviewId, 'selectionMetadata.applicability.reviewId');
  const architectures = strings(value.architectures ?? [], 'selectionMetadata.applicability.architectures', { lowercase: true });
  // 两个经审查模式都必须在规范化阶段就声明非空的目标架构列表：空列表只能表示「未声明」，
  // 而未经声明的架构绝不允许被当成跨硬件通用（历史/原始页仍可保留空 architectures，
  // 但它们只能是 unreviewed，永不自动注入）。
  if (mode !== 'unreviewed' && !architectures.length) invalid('selectionMetadata.applicability.architectures must be a nonempty reviewed architecture list for ' + mode);
  return {
    mode,
    reviewId,
    hardware: strings(value.hardware ?? [], 'selectionMetadata.applicability.hardware', { lowercase: true }),
    architectures,
    requiredCapabilities: strings(value.requiredCapabilities ?? [], 'selectionMetadata.applicability.requiredCapabilities', { lowercase: true }),
    software: strings(value.software ?? [], 'selectionMetadata.applicability.software', { lowercase: true }),
  };
}

export function normalizeSelectionMetadata(value) {
  plain(value, METADATA_FIELDS, 'selectionMetadata');
  if (value.source !== 'kernel-wiki') invalid('selectionMetadata.source must be kernel-wiki');
  if (typeof value.sourceCommit !== 'string' || !/^[a-f0-9]{40}$/u.test(value.sourceCommit)) invalid('selectionMetadata.sourceCommit must be 40 lowercase hex characters');
  if (typeof value.sourcePath !== 'string' || value.sourcePath.length > LIMITS.sourcePath || !WIKI_PATH.test(value.sourcePath) || value.sourcePath.split('/').includes('..')) invalid('selectionMetadata.sourcePath must be a safe relative wiki/*.md path');
  return {
    source: 'kernel-wiki',
    sourceCommit: value.sourceCommit,
    sourcePath: value.sourcePath,
    pageId: identifier(value.pageId, 'selectionMetadata.pageId'),
    sourceDigest: digest(value.sourceDigest, 'selectionMetadata.sourceDigest'),
    unitDigest: digest(value.unitDigest, 'selectionMetadata.unitDigest'),
    type: bounded(value.type, 'selectionMetadata.type', LIMITS.entryLength),
    topics: strings(value.topics ?? [], 'selectionMetadata.topics'),
    symptoms: strings(value.symptoms ?? [], 'selectionMetadata.symptoms'),
    candidateTechniques: strings(value.candidateTechniques ?? [], 'selectionMetadata.candidateTechniques'),
    architectures: strings(value.architectures ?? [], 'selectionMetadata.architectures'),
    applicability: normalizeApplicability(value.applicability),
  };
}

function normalizeFeatures(value) {
  if (!Array.isArray(value) || value.length > LIMITS.features) invalid('features must be an array of at most 8 entries');
  const counts = Object.fromEntries(FEATURE_KINDS.map((kind) => [kind, 0]));
  return value.map((entry) => {
    plain(entry, ['kind', 'value', 'basis'], 'feature');
    const kind = choice(entry.kind, FEATURE_KINDS, 'feature.kind');
    counts[kind] += 1;
    if (counts[kind] > LIMITS.featuresPerKind) invalid('features allow at most two entries per kind');
    return { kind, value: bounded(entry.value, 'feature.value', LIMITS.value), basis: bounded(entry.basis, 'feature.basis', LIMITS.basis) };
  });
}

function normalizeTarget(value) {
  plain(value, TARGET_FIELDS, 'target');
  return {
    hardware: strings(value.hardware ?? [], 'target.hardware', { lowercase: true }),
    architecture: strings(value.architecture ?? [], 'target.architecture', { lowercase: true }),
    capabilities: strings(value.capabilities ?? [], 'target.capabilities', { lowercase: true }),
    software: strings(value.software ?? [], 'target.software', { lowercase: true }),
  };
}

const normalizeIds = (value, label) => value === undefined ? [] : array(value, label, LIMITS.preferredIds, (item) => identifier(item, label));

const normalizeRepeated = (value) => value === undefined ? [] : array(value, 'repeatedAttempts', LIMITS.repeatedAttempts, (entry) => {
  plain(entry, ['id', 'version', 'attemptKey'], 'repeatedAttempt');
  return { id: identifier(entry.id, 'repeatedAttempt.id'), version: positiveInteger(entry.version, 'repeatedAttempt.version'), attemptKey: bounded(entry.attemptKey, 'repeatedAttempt.attemptKey', LIMITS.attemptKey) };
});

const intersects = (left, right) => left.some((item) => right.includes(item));
const subsetOf = (left, right) => left.every((item) => right.includes(item));

// Cross-dimension AND; hardware/architecture OR inside the dimension; capabilities/software subset.
// Missing target dimensions fail: nothing is inferred from device names, sm80 or model labels.
function appliesTo(metadata, target) {
  const applicability = metadata.applicability;
  if (applicability.mode === 'unreviewed') return { ok: false, reason: 'unreviewed' };
  if (!applicability.architectures.length) return { ok: false, reason: 'applicability-architecture-undeclared' };
  if (!target.architecture.length) return { ok: false, reason: 'applicability-target-architecture-missing' };
  if (!intersects(applicability.architectures, target.architecture)) return { ok: false, reason: 'applicability-architecture' };
  if (applicability.hardware.length && (!target.hardware.length || !intersects(applicability.hardware, target.hardware))) return { ok: false, reason: 'applicability-hardware' };
  if (!subsetOf(applicability.requiredCapabilities, target.capabilities)) return { ok: false, reason: 'applicability-capabilities' };
  if (!subsetOf(applicability.software, target.software)) return { ok: false, reason: 'applicability-software' };
  return { ok: true };
}

// Topical match over tokens, never a numeric score. Symptoms remain hypotheses, so matching
// is a relevance hint only; the selector never claims a measured bottleneck.
const tokens = (value) => value.toLowerCase().split(/[^a-z0-9]+/u).filter(Boolean);
const topical = (needle, values) => {
  const lower = needle.toLowerCase();
  const wanted = tokens(needle).filter((token) => token.length >= 3);
  return values.some((value) => {
    if (value.toLowerCase() === lower) return true;
    if (!wanted.length) return false;
    const have = tokens(value);
    return wanted.some((token) => have.includes(token));
  });
};
const matchesAny = (features, ...groups) => features.some((feature) => topical(feature.value, groups.flat()));

// KernelWiki 的 type=pattern 就是症状页（TEAM_HANDOFF §8.3）：症状 → 可能原因 → 候选手法。
// 它必须进 symptom 桶（≤2 配额、参与一跳展开），不能落到 guidance 桶。
const SYMPTOM_TYPES = Object.freeze(['symptom', 'pattern']);
const TECHNIQUE_TYPES = Object.freeze(['technique']);
const typeKey = (type) => type.trim().toLowerCase();
const bucketFor = (type) => SYMPTOM_TYPES.includes(typeKey(type)) ? 'symptom' : TECHNIQUE_TYPES.includes(typeKey(type)) ? 'technique' : 'guidance';
const BUCKET_ORDER = { symptom: 0, technique: 1, guidance: 2 };
// 四档都是正向的主题命中（feature 的 failure/structure 两类 + 症状 + 手法）。
// 没有「无主题命中的兜底档」：仅通过适用范围校验的单元不满足相关性阈值，直接排除。
const RANK_REASONS = ['failure-match', 'structure-match', 'symptom-match', 'technique-match'];
const identity = (entry) => `${entry.id}@${entry.version}`;

// 本地条件的取值面：保留算子、dtype、shape、环境与测试绑定（scope 全量 + 执行证据的实际条件）。
const localValues = (record) => {
  const scope = record.scope ?? {};
  const evidence = record.evidence ?? {};
  return [
    record.title, scope.operator, ...(scope.tags ?? []), ...(scope.dtype ?? []), ...(scope.hardware ?? []), ...(scope.architecture ?? []),
    evidence.operation, evidence.outcome, evidence.hardware, evidence.architecture,
  ].filter((value) => typeof value === 'string');
};

// 「当前失败观察」= 与本轮特征或显式 preferred 相关的失败记录。不相关的旧失败只是本地
// 历史：它不能恒定压过当前的 preferred/相关失败，因此退回 last 的 local-guidance 组。
const localReason = (entry, features, preferredIds) => {
  const record = entry.record;
  const preferred = preferredIds.includes(entry.id);
  const failure = record.source === 'execution' && record.evidence && record.evidence.outcome === 'failed';
  const relevant = preferred || matchesAny(features, localValues(record));
  if (failure && relevant) return 'local-failure-observation';
  if (preferred) return 'preferred';
  return relevant ? 'feature-match' : 'local-guidance';
};
const LOCAL_ORDER = { 'local-failure-observation': 0, preferred: 1, 'feature-match': 2, 'local-guidance': 3 };

export function rankExperienceCandidates(records, options) {
  plain(options, OPTION_FIELDS, 'selection options');
  if (!Array.isArray(records)) invalid('records must be an array');
  const features = normalizeFeatures(options.features);
  const target = normalizeTarget(options.target);
  const preferredIds = normalizeIds(options.preferredIds, 'preferredIds');
  const repeatedAttempts = normalizeRepeated(options.repeatedAttempts);

  const prepared = records.map((record) => {
    plain(record, null, 'experience candidate');
    return {
      record,
      id: identifier(record.id, 'candidate.id'),
      version: positiveInteger(record.version, 'candidate.version'),
      metadata: record.selectionMetadata === undefined ? null : normalizeSelectionMetadata(record.selectionMetadata),
    };
  });
  const excluded = new Map();
  const exclude = (entry, reason) => {
    const key = identity(entry);
    if (!excluded.has(key)) excluded.set(key, { id: entry.id, version: entry.version, reason });
  };

  // 只对精确给出的 ID+version 降权（不封禁方法类别）；本地与 Wiki 用同一套降权规则。
  const repeated = new Set(repeatedAttempts.map((attempt) => `${attempt.id}@${attempt.version}`));
  const demoted = (entry) => (repeated.has(identity(entry)) ? 1 : 0);

  // Local execution records and current-project guidance stay first: current failure
  // observations, explicit preferred IDs, matching features, then recent local guidance with
  // full scope retained. Exact repeated attempts are demoted inside their own group.
  const localEntries = prepared.filter((entry) => !entry.metadata).map((entry) => ({ entry, reason: localReason(entry, features, preferredIds) }));
  localEntries.sort((left, right) => LOCAL_ORDER[left.reason] - LOCAL_ORDER[right.reason]
    || demoted(left.entry) - demoted(right.entry)
    || (left.reason === 'local-guidance' ? String(right.entry.record.updatedAt ?? '').localeCompare(String(left.entry.record.updatedAt ?? '')) : 0)
    || left.entry.id.localeCompare(right.entry.id)
    || right.entry.version - left.entry.version);

  // Applicability is re-applied before ranking; unreviewed wiki units are never auto-injected.
  const applicable = [];
  for (const entry of prepared) {
    if (!entry.metadata) continue;
    const verdict = appliesTo(entry.metadata, target);
    if (!verdict.ok) { exclude(entry, verdict.reason); continue; }
    applicable.push(entry);
  }

  const wiki = new Map();
  const noMatch = [];
  for (const entry of applicable) {
    // 主题命中只看内容线索（topics/symptoms/candidateTechniques/architectures）。type 只决定
    // bucket，不作为内容参与匹配，否则「hardware/kernel」这类类别名会无意命中大批页面。
    const direct = matchesAny(features.filter((feature) => feature.kind === 'failure'), entry.metadata.symptoms, entry.metadata.topics) ? 0
      : matchesAny(features.filter((feature) => feature.kind === 'structure'), entry.metadata.topics, entry.metadata.architectures) ? 1
        : matchesAny(features.filter((feature) => feature.kind === 'symptom'), entry.metadata.symptoms) ? 2
          : matchesAny(features.filter((feature) => feature.kind === 'technique'), entry.metadata.candidateTechniques, entry.metadata.topics) ? 3
            : null;
    const bucket = bucketFor(entry.metadata.type);
    // 相关性阈值：只有正向命中的 wiki 单元才进入候选。通过适用范围校验（appliesTo）不等于相关
    // ——已审查的指导页也不再兜底，无主题命中一律排除，不补名额（一跳展开仍可能认领它们，
    // 且同一条目不会同时出现在 ordered 与 excluded）。
    if (direct === null) { noMatch.push(entry); continue; }
    wiki.set(identity(entry), { entry, rank: direct, reason: RANK_REASONS[direct], bucket });
  }

  // One hop only: matching symptom/pattern pages expand their candidateTechniques by an EXACT
  // reference — the entry must equal the target unit's pageId or one of the target's topics after
  // trim+lowercase. Token/substring similarity is deliberately NOT used here: it made
  // 'tech-hop' and 'tech-deep' one edge through the shared token 'tech'. The target's own
  // candidateTechniques are outgoing edges, not identity, so they are never matched either.
  // The target of an expansion must itself be a technique unit; expanding into another symptom
  // page and then walking further would be indirect recursion. Applicability was already
  // re-applied (only `applicable` candidates are considered) and `related` is never followed.
  for (const entry of applicable) {
    if (bucketFor(entry.metadata.type) !== 'symptom' || !wiki.has(identity(entry))) continue;
    for (const technique of entry.metadata.candidateTechniques) {
      const reference = technique.trim().toLowerCase();
      for (const candidate of applicable) {
        if (candidate === entry || wiki.has(identity(candidate))) continue;
        const metadata = candidate.metadata;
        if (bucketFor(metadata.type) !== 'technique') continue;
        const byPageId = metadata.pageId.trim().toLowerCase() === reference;
        const byTopic = metadata.topics.some((topic) => topic.trim().toLowerCase() === reference);
        if (!byPageId && !byTopic) continue;
        wiki.set(identity(candidate), { entry: candidate, rank: 3, reason: 'technique-one-hop', bucket: 'technique' });
      }
    }
  }

  for (const entry of noMatch) if (!wiki.has(identity(entry))) exclude(entry, 'no-topic-match');

  const wikiEntries = [...wiki.values()].sort((left, right) => left.rank - right.rank
    || demoted(left.entry) - demoted(right.entry)
    || BUCKET_ORDER[left.bucket] - BUCKET_ORDER[right.bucket]
    || left.entry.id.localeCompare(right.entry.id)
    || right.entry.version - left.entry.version);

  const ordered = [];
  const seen = new Set();
  const accept = (entry, reason, bucket) => {
    // Deduplicate content and unit identity; only the exact supplied ID/version is demoted,
    // a technique category is never banned.
    const keys = [entry.metadata ? `unit:${entry.metadata.unitDigest}` : null,
      typeof entry.record.content === 'string' ? `content:${entry.record.content}` : null].filter(Boolean);
    if (!entry.metadata) keys.push(`record:${identity(entry)}`);
    if (keys.some((key) => seen.has(key))) { exclude(entry, 'duplicate-unit'); return; }
    keys.forEach((key) => seen.add(key));
    ordered.push({ id: entry.id, version: entry.version, reason: repeated.has(identity(entry)) ? 'repeated-attempt' : reason, bucket });
  };
  for (const item of localEntries) accept(item.entry, item.reason, 'local');
  for (const item of wikiEntries) accept(item.entry, item.reason, item.bucket);

  return {
    ordered,
    excluded: [...excluded.values()].sort((left, right) => left.id.localeCompare(right.id) || right.version - left.version),
  };
}


// Explicit unified policy. The legacy selector above is deliberately unchanged.
export const UNIFIED_KNOWLEDGE_POLICY_VERSION = 'operator-studio.unified-knowledge-selection/v1';
const U_FEATURE_KINDS = [...FEATURE_KINDS, 'diagnostic', 'unresolved', 'change', 'performance'];
const U_CONDITION_FIELDS = ['structures','dtypes','layouts','shape','hardware','architectures','capabilities','software','testSpecDigest','environmentDigest','acceptanceDigest','operators','semanticContractDigest','sourceDigest'];
const uStable = value => JSON.stringify(value, (_key, item) => item && !Array.isArray(item) && typeof item === 'object' ? Object.fromEntries(Object.keys(item).sort().map(key => [key,item[key]])) : item);
const uTokens = (value, label, max=32) => array(value === undefined ? [] : value, label, max, item => {
  const result=identifier(item,label).toLowerCase();
  if (result !== item) invalid(label+' must contain canonical lowercase identifiers');
  return result;
});
const uDigest = (value,label) => {
  if(typeof value !== 'string') invalid(label+' must be a SHA-256 digest');
  return digest(value.replace(/^sha256:/u,''),label);
};
const uShape = value => {
  const shape=value === undefined ? {} : value;
  plain(shape,null,'conditions.shape');
  const entries=Object.entries(shape);
  if(entries.length>32) invalid('conditions.shape exceeds 32 dimensions');
  return Object.fromEntries(entries.map(([key,item])=> {
    if(identifier(key,'shape dimension')!==key || !Number.isSafeInteger(item) || item<0) invalid('shape must contain safe nonnegative integer dimensions');
    return [key,item];
  }));
};
const uConditions = value => {
  plain(value,U_CONDITION_FIELDS,'conditions');
  const result={};
  for(const key of ['structures','dtypes','layouts','hardware','architectures','capabilities']) result[key]=uTokens(value[key],'conditions.'+key);
  result.shape=uShape(value.shape);
  result.software=array(value.software === undefined ? [] : value.software,'conditions.software',16,item=>{
    plain(item,['name','version'],'conditions.software item');
    const name=identifier(item.name,'software.name');
    const version=bounded(item.version,'software.version',160);
    if(name!==item.name || !/^[A-Za-z0-9][A-Za-z0-9._+:-]*$/u.test(version) || version!==item.version) invalid('software needs an exact version');
    return {name,version};
  });
  if(new Set(result.software.map(item=>item.name)).size!==result.software.length) invalid('software names must be unique');
  for(const key of ['testSpecDigest','environmentDigest','acceptanceDigest','semanticContractDigest','sourceDigest']) if(Object.hasOwn(value,key)) result[key]=uDigest(value[key],'conditions.'+key);
  if(Object.hasOwn(value,'operators')) result.operators=uTokens(value.operators,'conditions.operators',16);
  return result;
};
const uFeatures = value => {
  const counts=new Map();
  return array(value,'features',16,item=>{
    plain(item,['kind','value','basis','role','origin'],'feature');
    const kind=choice(item.kind,U_FEATURE_KINDS,'feature.kind');
    counts.set(kind,(counts.get(kind) ?? 0)+1);
    if(counts.get(kind)>2) invalid('features permit at most two per kind');
    return {kind,value:bounded(item.value,'feature.value',160),basis:bounded(item.basis,'feature.basis',1000),
      ...(Object.hasOwn(item,'role')?{role:choice(item.role,['task','background'],'feature.role')}:{ }),
      ...(Object.hasOwn(item,'origin')?{origin:bounded(item.origin,'feature.origin',160)}:{ })};
  });
};
const uRef = (value,label) => {plain(value,['id','version'],label);return {id:identifier(value.id,label+'.id'),version:positiveInteger(value.version,label+'.version')};};
const uParameters = value => {
  plain(value,null,'experiment.parameters');
  if(Object.keys(value).length>16) invalid('experiment.parameters exceeds 16 fields');
  return Object.fromEntries(Object.entries(value).map(([key,item])=>{
    if(identifier(key,'parameter key')!==key) invalid('parameter keys must be canonical');
    if(typeof item==='boolean' || typeof item==='number' && Number.isFinite(item)) return [key,item];
    return [key,bounded(item,'parameter',160)];
  }));
};
const uExperiment = (value,prior) => {
  plain(value,['method','actualChangeDigest','parameters','conditions','diagnosticDigest','retryReason',...(prior?['source','completion','measurement','stability','infrastructure','outcome','observation']:[])],'experiment');
  const result={method:uRef(value.method,'experiment.method')};
  if(Object.hasOwn(value,'actualChangeDigest')) result.actualChangeDigest=uDigest(value.actualChangeDigest,'actualChangeDigest');
  if(Object.hasOwn(value,'parameters')) result.parameters=uParameters(value.parameters);
  if(Object.hasOwn(value,'conditions')) result.conditions=uConditions(value.conditions);
  if(Object.hasOwn(value,'diagnosticDigest')) result.diagnosticDigest=uDigest(value.diagnosticDigest,'diagnosticDigest');
  if(Object.hasOwn(value,'retryReason')) result.retryReason=bounded(value.retryReason,'retryReason',800);
  if(prior) {
    if(Object.hasOwn(value,'source')) {
      plain(value.source,['missionId','runId','candidateId'],'experiment.source');
      result.source=Object.fromEntries(['missionId','runId','candidateId'].filter(key=>Object.hasOwn(value.source,key)).map(key=>[key,identifier(value.source[key],'source.'+key)]));
    }
    for(const [key,allowed] of Object.entries({completion:['completed','not-executed','unknown'],measurement:['valid','invalid','unknown'],stability:['stable','unstable','unknown'],infrastructure:['ok','failed','unknown'],outcome:['improved','regressed','unchanged','unknown']}))
      if(Object.hasOwn(value,key)) result[key]=choice(value[key],allowed,'experiment.'+key);
    if(Object.hasOwn(value,'observation')) result.observation=uRef(value.observation,'experiment.observation');
  }
  return result;
};
const uTaskState = value => {
  plain(value,['sourceDigest','implementedMethods','allowedChanges','forbiddenChanges','scopeBasis','sourceSnippets','feedback','guidanceStage'],'taskState');
  const result={implementedMethods:array(value.implementedMethods === undefined ? [] : value.implementedMethods,'taskState.implementedMethods',32,item=>{
    plain(item,['method','sourceDigest','basis'],'implemented method');
    if(['method','sourceDigest','basis'].some(key=>!Object.hasOwn(item,key))) invalid('implemented method is missing a required field');
    const method=identifier(item.method,'implemented method.method');
    if(method!==item.method || method!==method.toLowerCase()) invalid('implemented method.method must be a canonical lowercase identifier');
    return {method,sourceDigest:uDigest(item.sourceDigest,'implemented method.sourceDigest'),basis:bounded(item.basis,'implemented method.basis',1000)};
  })};
  if(new Set(result.implementedMethods.map(item=>item.method)).size!==result.implementedMethods.length) invalid('implemented methods must be unique by method');
  if(Object.hasOwn(value,'sourceDigest')) result.sourceDigest=uDigest(value.sourceDigest,'taskState.sourceDigest');
  if(Object.hasOwn(value,'guidanceStage')) result.guidanceStage=choice(value.guidanceStage,['initial','optimization'],'taskState.guidanceStage');
  for(const key of ['allowedChanges','forbiddenChanges']) if(Object.hasOwn(value,key)) result[key]=uTokens(value[key],'taskState.'+key,16);
  if(result.allowedChanges?.some(change=>result.forbiddenChanges?.includes(change))) invalid('taskState allowed and forbidden changes must not overlap');
  if(Object.hasOwn(value,'allowedChanges') || Object.hasOwn(value,'forbiddenChanges')) {
    result.scopeBasis=bounded(value.scopeBasis,'taskState.scopeBasis',1000);
  } else if(Object.hasOwn(value,'scopeBasis')) result.scopeBasis=bounded(value.scopeBasis,'taskState.scopeBasis',1000);
  if(Object.hasOwn(value,'sourceSnippets')) {
    result.sourceSnippets=array(value.sourceSnippets,'taskState.sourceSnippets',4,item=>{
      plain(item,['path','sourceDigest','text'],'source snippet');
      bounded(item.text,'source snippet.text',2000);
      return {path:bounded(item.path,'source snippet.path',240),sourceDigest:uDigest(item.sourceDigest,'source snippet.sourceDigest'),text:item.text};
    });
    if(result.sourceSnippets.reduce((total,item)=>total+uUtf8Bytes(item.text),0)>8192) invalid('source snippet text exceeds 8192 UTF-8 bytes');
  }
  if(Object.hasOwn(value,'feedback')) result.feedback=array(value.feedback,'taskState.feedback',4,item=>{
    plain(item,['text','basis'],'task feedback');
    bounded(item.text,'task feedback.text',1000);
    return {text:item.text,basis:bounded(item.basis,'task feedback.basis',500)};
  });
  return result;
};
export function normalizeUnifiedSelectionOptions(value) {
  plain(value,['features','conditions','priorExperiments','proposedExperiments','taskState','purpose'],'unified selection options');
  return {features:uFeatures(value.features === undefined ? [] : value.features),conditions:uConditions(value.conditions === undefined ? {} : value.conditions),
    priorExperiments:array(value.priorExperiments === undefined ? [] : value.priorExperiments,'priorExperiments',20,item=>uExperiment(item,true)),
    proposedExperiments:array(value.proposedExperiments === undefined ? [] : value.proposedExperiments,'proposedExperiments',20,item=>uExperiment(item,false)),
    ...(Object.hasOwn(value,'taskState')?{taskState:uTaskState(value.taskState)}:{}),
    ...(Object.hasOwn(value,'purpose')?{purpose:choice(value.purpose,['reference','guidance'],'selection purpose')}:{})};
}

// Legacy method/change labels remain declared metadata. Neither a matching
// source hash nor category equality proves implementation or modification scope.
// Keep conflicts visible for inspection instead of excluding possible evidence.
export function assessUnifiedKnowledgeTaskState(record,taskState) {
  if(taskState===undefined || record.kind!=='guidance' || record.knowledgeMetadata?.type!=='method') return {exclusion:null,gaps:[]};
  const gaps=[], identity={id:record.id,version:record.version}, classification=record.knowledgeMetadata.taskApplicability;
  if(!classification) return {exclusion:null,gaps:[{code:'task-applicability-missing',...identity}]};
  const {method,requiredChanges}=classification;
  const claim=taskState.implementedMethods.find(item=>item.method===method);
  if(!taskState.sourceDigest) gaps.push({code:'task-source-binding-missing',...identity,method});
  else if(claim && claim.sourceDigest!==taskState.sourceDigest) gaps.push({code:'task-source-binding-mismatch',...identity,method,sourceDigest:taskState.sourceDigest,claimSourceDigest:claim.sourceDigest});
  if(claim) gaps.push({code:'declared-method-needs-source-inspection',...identity,method,
    claim:{...claim},sourceBinding:taskState.sourceDigest===claim.sourceDigest?'same-declared-source':'unconfirmed'});
  if(!Object.hasOwn(taskState,'allowedChanges') && Object.hasOwn(taskState,'forbiddenChanges')) gaps.push({code:'task-change-scope-partial',...identity,method,forbiddenChanges:[...taskState.forbiddenChanges]});
  const conflictingChanges=requiredChanges.filter(change=>taskState.forbiddenChanges?.includes(change));
  const missingChanges=Object.hasOwn(taskState,'allowedChanges')?requiredChanges.filter(change=>!taskState.allowedChanges.includes(change)):[];
  if(conflictingChanges.length || missingChanges.length) gaps.push({code:'declared-change-scope-needs-inspection',...identity,method,
    requiredChanges:[...requiredChanges],conflictingChanges,missingChanges,scopeBasis:taskState.scopeBasis});
  else if(!Object.hasOwn(taskState,'allowedChanges') && !Object.hasOwn(taskState,'forbiddenChanges')) gaps.push({code:'task-change-scope-unknown',...identity,method});
  return {exclusion:null,gaps};
}

export function assessUnifiedKnowledgeApplicability(record, input) {
  const conditions=uConditions(input), checks=[], missing=[];
  const check=(field,required,actual,state,reason)=>{checks.push({field,required,actual,state,...(reason?{reason}:{})});if(state==='unknown') missing.push(field);};
  const testList=(field,required,actual,{subset=false,requireDeclared=false}={})=>{
    if(!required.length) {if(requireDeclared) check(field,[],actual,'unknown');return;}
    const state=!actual.length?'unknown':(subset?subsetOf(required,actual):intersects(required,actual))?'match':'mismatch';
    if(field==='structures' && state==='mismatch') {
      // Spelling compatibility is not semantic equivalence. Keep the original
      // identifiers and require applicability confirmation before any use.
      const spelling=value=>{
        if(typeof value!=='string')return '';
        const token=value.normalize('NFKC').toLowerCase().replace(/[\p{P}\p{Z}\s]/gu,'');
        return /[\p{L}\p{N}]/u.test(token) && /^[\p{L}\p{N}\p{M}]+$/u.test(token)?token:'';
      };
      const variants=new Set(actual.map(spelling).filter(Boolean));
      if(required.some(value=>{const token=spelling(value);return token && variants.has(token);})) {
        check(field,required,actual,'unknown','structure-identifier-normalization-only');return;
      }
    }
    check(field,required,actual,state);
  };
  if(record.kind==='annotation') return {state:'mismatch',reason:'annotation',checks,missing,view:'full'};
  const metadata=record.knowledgeMetadata;
  if(metadata) {
    if(metadata.review.status!=='reviewed') return {state:'mismatch',reason:'unreviewed',checks,missing,view:'full'};
    const a=metadata.applicability;
    for(const key of ['structures','dtypes','layouts','hardware','architectures']) testList(key,a[key],conditions[key],{requireDeclared:['hardware','architectures'].includes(key)});
    if(Object.hasOwn(a,'operators')) testList('operators',a.operators,conditions.operators ?? []);
    for(const [requiredKey,actualKey] of [['semanticContractDigests','semanticContractDigest'],['testSpecDigests','testSpecDigest'],['sourceDigests','sourceDigest']]) {
      const required=a[requiredKey];
      if(required?.length) {
        const actual=conditions[actualKey];
        check(actualKey,required,actual ?? null,actual===undefined?'unknown':required.includes(actual)?'match':'mismatch');
      }
    }
    testList('capabilities',a.capabilities,conditions.capabilities,{subset:true});
    for(const item of a.software) {
      const actual=conditions.software.find(other=>other.name===item.name);
      check('software.'+item.name,[item],actual?[actual]:[],!actual?'unknown':actual.version===item.version?'match':'mismatch');
    }
    for(const item of a.shape) {
      const value=conditions.shape[item.dimension];
      const matches=(item.equals===undefined || value===item.equals) && (item.min===undefined || value>=item.min) && (item.max===undefined || value<=item.max) && (item.divisibleBy===undefined || value%item.divisibleBy===0);
      check('shape.'+item.dimension,item,value===undefined?null:value,value===undefined?'unknown':matches?'match':'mismatch');
    }
    if(checks.some(item=>item.state==='mismatch')) return {state:'mismatch',reason:'applicability-conflict',checks,missing,view:'full'};
    if(missing.length && a.hardwareIndependent?.parts?.length && a.hardwareIndependent?.basis?.length
      && missing.every(field=>['hardware','architectures'].includes(field))) return {state:'match',reason:'hardware-independent-parts',checks,missing:[],view:'hardware-independent-parts'};
    if(record.source==='human' && record.kind==='guidance' && missing.includes('structures')
      && a.hardwareIndependent?.parts?.length && a.hardwareIndependent?.basis?.length
      && missing.every(field=>['structures','hardware','architectures'].includes(field)))
      return {state:'unknown',reason:'applicability-unknown',checks,missing,view:'hardware-independent-parts'};
  } else if(record.selectionMetadata) {
    const m=normalizeSelectionMetadata(record.selectionMetadata), a=m.applicability;
    if(a.mode==='unreviewed') return {state:'mismatch',reason:'unreviewed',checks,missing,view:'full'};
    testList('hardware',a.hardware,conditions.hardware);
    testList('architectures',a.architectures,conditions.architectures,{requireDeclared:true});
    testList('capabilities',a.requiredCapabilities,conditions.capabilities,{subset:true});
    const software=conditions.software.map(item=>item.name+'@'+item.version);
    testList('software',a.software,software,{subset:true});
  } else {
    const scope=record.scope ?? {};
    testList('hardware',scope.hardware ?? [],conditions.hardware,{requireDeclared:true});
    testList('architectures',scope.architecture ?? [],conditions.architectures,{requireDeclared:record.source!=='execution'});
    testList('dtypes',scope.dtype ?? [],conditions.dtypes);
    for(const [dimension,value] of Object.entries(scope.shape ?? {})) check('shape.'+dimension,value,conditions.shape[dimension] ?? null,
      !Object.hasOwn(conditions.shape,dimension)?'unknown':value===conditions.shape[dimension]?'match':'mismatch');
  }
  const state=checks.some(item=>item.state==='mismatch')?'mismatch':missing.length?'unknown':'match';
  return {state,reason:state==='match'?'conditions-match':state==='mismatch'?'applicability-conflict':'applicability-unknown',checks,missing,view:'full'};
}


// Standard lexical BM25 over visible text. Language stopwords contain no
// operator/device concepts. A score measures text relevance, never truth,
// adoption, performance, or the value of a possible source change.
const U_STOP_WORDS=new Set(('a an the and or for with this that from into only same when then than while have has had are was were will shall should could would can may might must about above across after against along among around before behind below between beyond during inside outside through throughout under until upon within without also any both each either every neither other another otherwise such these those their there they them which whose what where whether does not cannot need needs new old first last next previous following existing original additional already use uses using used provide provides providing ensure ensures ensuring require requires required requiring allow allows allowed allowing retain retains retaining preserve preserves preserving independent available investigate diagnose inspect analyze analyse examine evaluate review check validate measure benchmark optimize optimise improve test implement change tune compare please to is be it as of in on at by').split(' '));
const uUtf8Bytes=value=>Array.from(value).reduce((total,character)=>total+(character.codePointAt(0)<0x80?1:character.codePointAt(0)<0x800?2:character.codePointAt(0)<0x10000?3:4),0);
const uLexicalTerms=value=>{
  const text=String(value).replace(/(\p{Script=Han}+)/gu,' $1 '), terms=[];
  for(const segment of text.match(/[\p{Script=Han}]+|[\p{L}_$][\p{L}\p{N}_$]*|[\p{N}]+/gu) ?? []) {
    if(/^\p{Script=Han}+$/u.test(segment)) {
      // Character bigrams handle unsegmented Chinese without a technical lexicon.
      const characters=Array.from(segment);
      for(let index=0;index<characters.length-1;index++) terms.push(characters[index]+characters[index+1]);
    } else {
      // Whole snake/Camel identifiers share a canonical spelling. Components
      // are not emitted: qkv_output is not a request for version_output.
      const term=segment.replace(/[_$]/gu,'').toLowerCase();
      if(term.length>1 && !U_STOP_WORDS.has(term)) terms.push(term);
    }
  }
  return terms;
};
// Keep qualified calls addressable as one token on both sides. A query for
// subprocess.run must not become a query for an unrelated local function run.
const uQualifiedTerms=value=>[...String(value).matchAll(/[\p{L}_$][\p{L}\p{N}_$]*(?:\s*(?:\.|::)\s*[\p{L}_$][\p{L}\p{N}_$]*)+/gu)]
  .map(match=>match[0].replace(/[\s_$]+/gu,'').toLowerCase());
const U_SOURCE_KEYWORDS=new Set(('False None True and as assert async await break case class continue def del elif else except finally for from global if import in is lambda match nonlocal not or pass raise return try while with yield abstract alignas alignof auto bool boolean byte catch char const constexpr continue debugger decimal default delete do double dynamic enum explicit export extends extern false final float fn function goto implements instanceof int interface internal let long namespace native new noexcept null nullptr object operator out override package private protected public readonly ref register restrict short signed sizeof static string struct super switch synchronized template this throw throws transient true try typedef typename uint union unsigned var virtual void volatile wchar_t when where while yield').split(' '));
const uSourceQuery=text=>{
  // A bounded lexer, not an AST or implementation detector. Strings/comments
  // retain prose. Simple declaration/assignment/parameter bindings are ignored
  // throughout this snippet; unresolved names remain lexical context.
  const lexical=/#[^\r\n]*|\/\/[^\r\n]*|\/\*[\s\S]*?(?:\*\/|$)|"""[\s\S]*?(?:"""|$)|'''[\s\S]*?(?:'''|$)|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|`(?:\\.|[^`\\])*`|[\p{L}_$][\p{L}\p{N}_$]*|:=|=>|==|!=|<=|>=|\+=|-=|\*=|\/=|[^\s]/gu;
  const items=[...text.matchAll(lexical)].map(match=>({value:match[0],offset:match.index}));
  const isName=value=>/^[\p{L}_$][\p{L}\p{N}_$]*$/u.test(value ?? '');
  const isProse=value=>/^(?:#|\/\/|\/\*|["'`])/u.test(value);
  const code=items.map(item=>isProse(item.value)?' ':item.value), bound=new Set(), ignored=[];
  const ignore=(value,role)=>{if(ignored.length<96 && !ignored.some(item=>item.value===value && item.role===role)) ignored.push({value,role});};
  for(let index=0;index<code.length;index++) {
    const name=code[index], previous=code[index-1], next=code[index+1];
    if(!isName(name)) continue;
    if(U_SOURCE_KEYWORDS.has(name)) {ignore(name,'language-keyword');continue;}
    if(['def','class','function','fn','let','const','var','for','as'].includes(previous)
      || ['=',':=','+=','-=','*=','/='].includes(next) && !['.','::'].includes(previous)
      || U_SOURCE_KEYWORDS.has(previous) && [';',',','=','['].includes(next)) bound.add(name);
    const declaration=['def','function','fn'].includes(previous);
    if(next!=='(') continue;
    let close=index+2,depth=1;
    for(;close<code.length && depth;close++) {if(code[close]==='(') depth++;else if(code[close]===')') depth--;}
    // C/JS-shaped definitions end in a body; Python def is explicit. An
    // incomplete parameter list can only be recognized from explicit syntax.
    if(!declaration && code[close]!=='{') continue;
    bound.add(name);
    for(let cursor=index+2;cursor<(depth?code.length:close-1);cursor++) if(isName(code[cursor])
      && (cursor===index+2 || [',','*','**'].includes(code[cursor-1]) || U_SOURCE_KEYWORDS.has(code[cursor-1]))) bound.add(code[cursor]);
  }
  const terms=[];
  for(let index=0;index<items.length;index++) {
    const value=items[index].value;
    if(isProse(value)) {terms.push(...uLexicalTerms(value),...uQualifiedTerms(value));continue;}
    if(!isName(value)) continue;
    if(['.','::'].includes(code[index-1])) continue;
    let end=index,qualified=value;
    while(['.','::'].includes(code[end+1]) && isName(code[end+2])) {qualified+=code[end+1]+code[end+2];end+=2;}
    if(end>index) {
      // Only qualified calls are search evidence, not arbitrary local member
      // access. A whole API name does not inherit its tail's alleged meaning.
      if(code[end+1]==='(' || code[end+1]==='[') terms.push(qualified.replace(/[_$]/gu,'').toLowerCase());
      else ignore(qualified,'non-call-member-access');
      index=end;continue;
    }
    if(U_SOURCE_KEYWORDS.has(value)) continue;
    if(bound.has(value)) {ignore(value,'local-binding');continue;}
    terms.push(...uLexicalTerms(value));
  }
  return {terms:[...new Set(terms)],ignoredTerms:ignored,extraction:'bounded-source-lexer/v1'};
};
const uFeedbackQuery=text=>{
  const trimmed=text.trim(), ignoredTerms=[];
  const structuredFacts=[];let factsTruncated=false,factBytes=2;
  const audit=()=>({structuredFacts,factsTruncated});
  const literal=()=>({terms:[...new Set([...uLexicalTerms(text),...uQualifiedTerms(text)])],literalValues:[text],ignoredTerms,extraction:'literal-feedback/v1',audit:audit()});
  let value;
  try {value=JSON.parse(trimmed);} catch {
    // A timestamp or [INFO] prefix is ordinary log text, not broken JSON.
    const structured=/^(?:\{\s*"(?:\\.|[^"\\])*"\s*:|\[\s*\{)/u.test(trimmed);
    return structured?{terms:[],literalValues:[],ignoredTerms,extraction:'unparseable-structured-feedback',audit:audit()}:literal();
  }
  const values=[];
  const fact=(path,item)=>{
    const type=item===null?'null':typeof item;
    const specialNumber=type==='number' && (!Number.isFinite(item) || Object.is(item,-0));
    const entry={path,type,value:specialNumber?String(Object.is(item,-0)?'-0':item):item,
      ...(specialNumber?{valueEncoding:'javascript-number-string'}:{})};
    const bytes=uUtf8Bytes(JSON.stringify(entry))+(structuredFacts.length?1:0);
    if(structuredFacts.length>=96 || factBytes+bytes>8192) {factsTruncated=true;return;}
    structuredFacts.push(entry);factBytes+=bytes;
  };
  const pointer=(path,key)=>path+'/'+String(key).replace(/~/gu,'~0').replace(/\//gu,'~1');
  const visit=(item,depth=0,path='',metadata=false)=>{
    if(depth>16) {factsTruncated=true;return;}
    if(Array.isArray(item)) {for(const [index,child] of item.entries()) visit(child,depth+1,pointer(path,index),metadata);return;}
    if(item && typeof item==='object') {
      for(const [key,child] of Object.entries(item)) {
        if(ignoredTerms.length<96) ignoredTerms.push({value:key,role:'json-key'});
        if(metadata || /^(?:id|ids|digest|hash|sha256|path|uri|url)$/iu.test(key)
          || /(?:Id|Ids|Digest|Hash|SHA256|Path|URI|URL)$/u.test(key)
          || /[_-](?:id|ids|digest|hash|sha256|path|uri|url)$/iu.test(key)
          || /Versions?$/u.test(key) || /[_-]versions?$/iu.test(key)
          || /^(?:basis|bindings?|knowledge|provenance|references?|sources?|schemaVersion|versions?)$/iu.test(key)) {
          visit(child,depth+1,pointer(path,key),true);
          continue;
        }
        visit(child,depth+1,pointer(path,key));
      }
    } else if(typeof item==='string') {
      if(metadata) {if(ignoredTerms.length<96) ignoredTerms.push({value:item.slice(0,160),role:'metadata-value',...(item.length>160?{truncated:true}:{})});}
      else values.push(item);
    }
    else if(item===null || typeof item==='number' || typeof item==='boolean') fact(path,item);
  };
  visit(value);
  return {terms:[...new Set(values.flatMap(item=>[...uLexicalTerms(item),...uQualifiedTerms(item)]))],literalValues:values,ignoredTerms,extraction:'structured-feedback-values/v1',audit:audit()};
};
const uVisiblePassages=(record,view)=>{
  const meta=record.knowledgeMetadata, passages=[];
  const add=(field,text,more={})=>{if(typeof text==='string' && text.trim()) passages.push({field,text,...more});};
  if(view==='hardware-independent-parts') {
    for(const [index,text] of (meta?.applicability.hardwareIndependent?.parts ?? []).entries()) add('hardwareIndependent.parts.'+index,text);
  } else {
    add('title',record.title); add('content',record.content);
    for(const [key,text] of Object.entries(meta?.procedure ?? {})) add('procedure.'+key,text);
    if(!meta) for(const key of ['topics','symptoms','candidateTechniques']) for(const [index,text] of (record.selectionMetadata?.[key] ?? []).entries()) add('selectionMetadata.'+key+'.'+index,text);
  }
  for(const [index,evidence] of (meta?.sourceEvidence ?? []).entries()) {
    if(view==='hardware-independent-parts' && !(meta.review?.status==='reviewed' && evidence.hardwareIndependent===true && meta.applicability.hardwareIndependent?.basis.includes(evidence.sourceIndex))) continue;
    add('sourceEvidence.'+index,evidence.text,{sourceIndex:evidence.sourceIndex,locator:evidence.locator});
  }
  return passages;
};
// Shared by ranking and frozen-context validation. A restricted view cannot
// acquire a different matching/rendering surface at a later boundary.
export function unifiedKnowledgeEvidencePassages(record,view='full') {
  plain(record,null,'evidence record');choice(view,['full','hardware-independent-parts'],'evidence view');
  return uVisiblePassages(record,view);
}

// Literal source windows for the existing host reader. A full-file digest binds
// each slice; neither a window nor its omissions prove a method is implemented.
// Small single-file operators now retain their kernel after input fixtures.
export function buildKnowledgeSourceSnippets(files,{origin}={}) {
  origin=bounded(origin,'source origin',120);
  const inputs=array(files,'source files',32,file=>{
    plain(file,['path','sourceDigest','text'],'source file');
    if(typeof file.text!=='string') invalid('source file text must be a string');
    return {path:bounded(file.path,'source file path',120),sourceDigest:uDigest(file.sourceDigest,'source file digest'),text:file.text};
  }).filter(file=>file.text.trim()).slice(0,4);
  const queues=inputs.map(file=>{
    const count=Math.min(4,Math.ceil(file.text.length/2000));
    return Array.from({length:count},(_,index)=>{
      // Files <=8000 characters are covered contiguously. Larger files retain
      // distributed literal windows, with precise offsets rather than a claim
      // of complete source coverage.
      let start=file.text.length<=8000?index*2000:Math.floor(index*(file.text.length-2000)/Math.max(1,count-1));
      if(start>0 && /[\uDC00-\uDFFF]/u.test(file.text[start])) start++;
      let end=Math.min(file.text.length,start+2000);
      if(end<file.text.length && /[\uD800-\uDBFF]/u.test(file.text[end-1])) end--;
      return {start,end};
    });
  });
  const snippets=[];let remaining=8192;
  for(let window=0;window<4 && snippets.length<4;window++) for(let fileIndex=0;fileIndex<inputs.length && snippets.length<4;fileIndex++) {
    const range=queues[fileIndex][window];if(!range)continue;
    const file=inputs[fileIndex];let {start,end}=range;
    while(end>start && uUtf8Bytes(file.text.slice(start,end))>remaining) end--;
    if(end>start && /[\uD800-\uDBFF]/u.test(file.text[end-1]))end--;
    const text=file.text.slice(start,end);if(!text.trim())continue;
    remaining-=uUtf8Bytes(text);
    snippets.push({path:bounded(origin+'/'+file.path+'#chars-'+start+'-'+end,'source snippet.path',240),sourceDigest:file.sourceDigest,text});
  }
  return snippets;
}
const uQueryGroups=options=>[
  ...options.features.map((feature,index)=>{
    const problem=['failure','diagnostic'].includes(feature.kind),query=problem?uFeedbackQuery(feature.value):{
      terms:[...new Set([...uLexicalTerms(feature.value),...uQualifiedTerms(feature.value)])],ignoredTerms:[],extraction:'literal-feature/v1'};
    return {source:'feature',index,text:feature.value,feature,...query,
      channel:problem?'problem':feature.role==='background'?'background':'request',
      extraction:query.extraction==='literal-feedback/v1'?'literal-feature/v1':query.extraction};
  }),
  ...(options.taskState?.sourceSnippets ?? []).map((snippet,index)=>({source:'source-snippet',channel:'source',index,text:snippet.text,path:snippet.path,sourceDigest:snippet.sourceDigest,...uSourceQuery(snippet.text)})),
  ...(options.taskState?.feedback ?? []).map((item,index)=>({source:'feedback',channel:'feedback',index,text:item.text,basis:item.basis,...uFeedbackQuery(item.text)})),
];
const uProblemEvidence=(group,passages)=>{
  // This can prove only literal occurrence, not semantic relevance or a cause.
  // A partial BM25 hit, a curator claim or an isolated quoted field name cannot
  // establish this relation. All of their ordinary lexical matches are retained.
  const matches=[];
  for(const value of group.literalValues ?? []) for(const line of value.split(/\r?\n/u)) {
    const text=line.trim(),words=text.match(/[\p{L}\p{N}_$]+/gu) ?? [];
    if(!text || /^["'`]/u.test(text) || !uLexicalTerms(text).length) continue;
    // A complete opaque identifier is addressable without an exception-name or
    // operator dictionary. One ordinary word remains unresolved context.
    if(words.length<2 && !/[\p{L}]\p{N}|\p{N}[\p{L}]|[\p{L}\p{N}][_$][\p{L}\p{N}]|[a-z][A-Z]/u.test(text)) continue;
    for(const passage of passages) {
      if(passage.sourceIndex===undefined) continue;
      let start=passage.text.indexOf(text);
      while(start!==-1) {
        const end=start+text.length,word=character=>Boolean(character && /[\p{L}\p{N}_$]/u.test(character));
        if(!(word(text[0]) && word(passage.text[start-1])) && !(word(text.at(-1)) && word(passage.text[end]))) {
          if(matches.length<4 && !matches.some(match=>match.field===passage.field && match.start===start && match.end===end))
            matches.push({field:passage.field,sourceIndex:passage.sourceIndex,locator:passage.locator,start,end,text});
          break;
        }
        start=passage.text.indexOf(text,start+1);
      }
    }
  }
  return {state:matches.length?'exact-original-text':'unverified',semanticResolution:'unknown',matches};
};
const uExcerpt=(text,terms)=>{
  // Keep an actual bounded source substring; never synthesize quoted evidence.
  let normalized='';const offsets=[];
  for(let index=0;index<text.length;index++) if(!/[_$]/u.test(text[index])) {const lower=text[index].toLowerCase();normalized+=lower;for(let offset=0;offset<lower.length;offset++) offsets.push(index);}
  const starts=terms.map(term=>normalized.indexOf(term)).filter(index=>index>=0).map(index=>offsets[index]);
  const start=Math.max(0,(starts.length?Math.min(...starts):0)-80);
  return text.slice(start,start+480);
};
const uApplyBm25=(entries,groups)=>{
  const queryTerms=[...new Set(groups.flatMap(group=>group.terms))], frequency=new Map();
  for(const entry of entries) {
    entry.passages=uVisiblePassages(entry.record,entry.applicability.view);
    entry.termCounts=new Map(); entry.documentLength=0;
    for(const passage of entry.passages) {
      const terms=[...uLexicalTerms(passage.text),...uQualifiedTerms(passage.text)]; passage.terms=new Set(terms);
      for(const term of terms) entry.termCounts.set(term,(entry.termCounts.get(term) ?? 0)+1),entry.documentLength++;
    }
    for(const term of queryTerms) if(entry.termCounts.has(term)) frequency.set(term,(frequency.get(term) ?? 0)+1);
  }
  const count=entries.length, average=entries.reduce((total,entry)=>total+entry.documentLength,0)/Math.max(1,count) || 1;
  for(const entry of entries) {
    const termScores=new Map();
    for(const term of queryTerms) {
      const tf=entry.termCounts.get(term) ?? 0; if(!tf) continue;
      const df=frequency.get(term), idf=Math.log(1+(count-df+0.5)/(df+0.5));
      termScores.set(term,idf*tf*2.2/(tf+1.2*(0.25+0.75*entry.documentLength/average)));
    }
    const queryMatches=groups.map((group,groupIndex)=>{
      const matchedTerms=group.terms.filter(term=>termScores.has(term));
      const problemEvidence=group.channel==='problem'?uProblemEvidence(group,entry.passages):null;
      const channel=problemEvidence?.state==='unverified'?'request':group.channel;
      return {source:group.source,channel,...(problemEvidence?{declaredChannel:group.channel,problemEvidence}:{}),index:group.index,groupIndex,rank:null,...(group.path?{path:group.path,sourceDigest:group.sourceDigest}:{}),...(group.basis?{basis:group.basis}:{}),
        tokenCount:group.terms.length,matchedTerms,score:matchedTerms.reduce((total,term)=>total+termScores.get(term),0),
        extraction:group.extraction,ignoredTerms:group.ignoredTerms,...(group.audit?{audit:group.audit}:{})};
    });
    const routes=['problem','request','feedback','source',...(groups.some(group=>group.channel==='background')?['background']:[])];
    const channels=Object.fromEntries(routes.map(channel=>[channel,{score:Math.max(0,...queryMatches.filter(match=>match.channel===channel).map(match=>match.score)),
      matchedTerms:[...new Set(queryMatches.filter(match=>match.channel===channel).flatMap(match=>match.matchedTerms))]}]));
    entry.lexicalMatch={algorithm:'bm25-visible-text/v1',queryPolicy:'role-separated-query/v1',score:[...termScores.values()].reduce((total,value)=>total+value,0),matchedTerms:[...termScores.keys()],queryMatches,channels,
      relation:channels.problem.score>0?'current-problem':channels.request.score>0 || channels.feedback.score>0 || channels.background?.score>0?'requested-context':'source-supplement',
      passages:entry.passages.map(passage=>{
        const matchedTerms=[...termScores.keys()].filter(term=>passage.terms.has(term));
        const excerpt=uExcerpt(passage.text,matchedTerms),start=passage.text.indexOf(excerpt);
        return {field:passage.field,...(passage.sourceIndex!==undefined?{sourceIndex:passage.sourceIndex,locator:passage.locator}:{}),excerpt,start,end:start+excerpt.length,matchedTerms,
          queryMatches:queryMatches.map(match=>({channel:match.channel,groupIndex:match.groupIndex,matchedTerms:match.matchedTerms.filter(term=>passage.terms.has(term))})).filter(match=>match.matchedTerms.length)};
      }).filter(passage=>passage.matchedTerms.length).sort((left,right)=>Number(right.sourceIndex!==undefined)-Number(left.sourceIndex!==undefined)
        || right.matchedTerms.length-left.matchedTerms.length || left.field.localeCompare(right.field)).slice(0,8)};
    entry.matches=groups.filter(group=>group.feature
      && queryMatches.some(match=>match.source==='feature' && match.index===group.index && match.matchedTerms.length)).map(group=>({...group.feature}));
  }
  // BM25 scores are only comparable within one query group. Competition ranks
  // preserve equal scores without inventing an ID-based vote advantage.
  for(let groupIndex=0;groupIndex<groups.length;groupIndex++) {
    const matches=entries.map(entry=>entry.lexicalMatch.queryMatches[groupIndex]).filter(match=>match.score>0).sort((left,right)=>right.score-left.score);
    let previousScore=null,rank=0;
    for(const [position,match] of matches.entries()) {
      if(match.score!==previousScore) rank=position+1;
      match.rank=rank;previousScore=match.score;
    }
  }
  for(const entry of entries) {
    const routes=['problem','request','feedback','source',...(groups.some(group=>group.channel==='background')?['background']:[])].map(route=>{
      const best=entry.lexicalMatch.queryMatches.filter(match=>match.channel===route && match.rank!==null)
        .sort((left,right)=>left.rank-right.rank || left.groupIndex-right.groupIndex)[0];
      return {route,rank:best?.rank ?? null,groupIndex:best?.groupIndex ?? null,contribution:best?1/(60+best.rank):0};
    });
    // A fixed value order prevents route permutations from changing addition
    // roundoff. Repeated windows still contribute at most once per route.
    const fusionScore=routes.map(route=>route.contribution).sort((left,right)=>left-right).reduce((total,value)=>total+value,0);
    const taskRanks=entry.lexicalMatch.queryMatches.filter(match=>groups[match.groupIndex].feature?.role==='task' && match.channel==='request' && match.rank!==null).map(match=>match.rank);
    entry.lexicalMatch.audit={fusionPolicy:'equal-route-best-rank-rrf/v1',rankConstant:60,routes,fusionScore,
      problemRank:routes.find(route=>route.route==='problem').rank,
      ...(groups.some(group=>group.feature?.role==='task')?{taskRank:taskRanks.length?Math.min(...taskRanks):null}:{})};
  }
};
const uRelationKey=ref=>ref.id+'@'+ref.version;
const uExperimentComplete=entry=>Boolean(entry.actualChangeDigest && entry.parameters && entry.conditions
  && ['testSpecDigest','environmentDigest','acceptanceDigest'].every(key=>entry.conditions[key]));
const uValidPrior=(entry,observations)=>{
  if(!uExperimentComplete(entry) || !entry.observation || !['missionId','runId','candidateId'].every(key=>entry.source?.[key])
    || entry.completion!=='completed' || entry.measurement!=='valid' || entry.stability!=='stable' || entry.infrastructure!=='ok'
    || !['regressed','unchanged'].includes(entry.outcome)) return false;
  const observation=observations.find(record=>record.id===entry.observation.id && record.version===entry.observation.version);
  const evidence=observation?.evidence;
  return observation?.source==='execution' && observation.kind==='observation' && observation.status==='active'
    && ['cpu-development','hardware-observation'].includes(observation.verification?.evidenceClass)
    && observation.verification?.status==='observed' && observation.verification?.publishable===false
    && evidence && ['cpu','gpu'].includes(evidence.executionMode) && ['passed','failed'].includes(evidence.outcome)
    && ['missionId','runId','candidateId'].every(key=>evidence[key]===entry.source[key])
    && ['environmentDigest','acceptanceDigest'].every(key=>evidence[key]===entry.conditions[key])
    && uObservationConditions(observation,entry.conditions);
};
const uExperimentKey=(entry,method)=>uStable({method,actualChangeDigest:entry.actualChangeDigest,parameters:entry.parameters,conditions:entry.conditions});
const uObservationConditions=(observation,conditions)=>{
  const scope=observation?.scope, evidence=observation?.evidence;
  if(!scope || !evidence || evidence.executionMode==='simulation' || evidence.outcome==='cancelled') return false;
  if(Object.hasOwn(conditions,'operators') && (conditions.operators.length!==1 || conditions.operators[0]!==scope.operator)) return false;
  if(!scope.hardware?.length || !conditions.hardware.length || !sameSet(scope.hardware,conditions.hardware)) return false;
  if(!scope.architecture?.length || !conditions.architectures.length || !sameSet(scope.architecture,conditions.architectures)) return false;
  if(!scope.dtype?.length || !conditions.dtypes.length || !sameSet(scope.dtype,conditions.dtypes)) return false;
  if(!Object.keys(scope.shape ?? {}).length || uStable(scope.shape)!==uStable(conditions.shape)) return false;
  return ['environmentDigest','acceptanceDigest'].every(key=>!conditions[key] || evidence[key]===conditions[key]);
};
const sameSet=(left,right)=>left.length===right.length && left.every(item=>right.includes(item));
const sameOptionalCondition=(left,right,key)=>Object.hasOwn(left,key)===Object.hasOwn(right,key)
  && (!Object.hasOwn(left,key) || uStable(left[key])===uStable(right[key]));

export function rankUnifiedKnowledgeCandidates(records, rawOptions) {
  plain(rawOptions,['features','conditions','priorExperiments','proposedExperiments','taskState','purpose','feedback','observations'],'unified rank options');
  if(!Array.isArray(records)) invalid('records must be an array');
  const {feedback:rawFeedback=[],observations:rawObservations=[],...query}=rawOptions;
  const options=normalizeUnifiedSelectionOptions(query), excluded=[], gaps=[], feedback=[];
  if(!Array.isArray(rawFeedback) || rawFeedback.length>2048) invalid('feedback must be a bounded array');
  if(!Array.isArray(rawObservations) || rawObservations.length>2048) invalid('observations must be a bounded authorized-record array');
  const observations=[...records,...rawObservations,...rawFeedback.map(pair=>pair?.observation)].filter(record=>record?.kind==='observation');
  const entries=[], byKey=new Map(), applicable=[];
  if(!options.taskState?.sourceSnippets?.length) gaps.push({code:'source-context-missing'});
  for(const record of records) {
    plain(record,null,'unified candidate');
    const entry={record,id:identifier(record.id,'candidate.id'),version:positiveInteger(record.version,'candidate.version')};
    entry.applicability=assessUnifiedKnowledgeApplicability(record,options.conditions);
    entry.referenceOnly=entry.applicability.state==='unknown' && entry.applicability.view==='hardware-independent-parts';
    if(entry.applicability.state==='unknown') gaps.push({code:'conditions-missing',id:entry.id,version:entry.version,fields:entry.applicability.missing});
    // A reading probe may expose an unknown conditional reference. A fresh
    // Agent guidance query must resolve prerequisites before spending its budget.
    if(options.purpose==='guidance' && entry.referenceOnly) {
      excluded.push({id:entry.id,version:entry.version,reason:'guidance-applicability-unresolved',applicability:entry.applicability});
      continue;
    }
    if(entry.applicability.state!=='match' && !entry.referenceOnly) {
      excluded.push({id:entry.id,version:entry.version,reason:entry.applicability.reason,applicability:entry.applicability});
      continue;
    }
    applicable.push(entry);
  }
  const queryGroups=uQueryGroups(options);
  uApplyBm25(applicable,queryGroups);
  for(const group of queryGroups) {
    if(group.extraction==='unparseable-structured-feedback') gaps.push({code:'feedback-query-unparsed',source:group.source,index:group.index});
    if(group.source==='source-snippet' && !group.terms.length) gaps.push({code:'source-query-no-searchable-terms',index:group.index});
  }
  // Coverage is about the explicit question, including ordinary/unresolved
  // requests. Feedback/source matches cannot stand in for feature coverage.
  const problemTerms=[...new Set(queryGroups.filter(group=>group.source==='feature').flatMap(group=>group.terms))];
  if(problemTerms.length) {
    gaps.push({code:'current-problem-resolution-unverified'});
    const unmatchedTerms=problemTerms.filter(term=>!applicable.some(entry=>entry.lexicalMatch.queryMatches.some(match=>match.source==='feature' && match.matchedTerms.includes(term))));
    if(unmatchedTerms.length) gaps.push({code:'current-problem-terms-unmatched',terms:unmatchedTerms});
    if(!applicable.some(entry=>entry.lexicalMatch.queryMatches.some(match=>match.source==='feature' && match.score>0))
      || queryGroups.some(group=>group.channel==='problem') && !applicable.some(entry=>entry.lexicalMatch.channels.problem.score>0)) gaps.push({code:'current-problem-material-missing'});
  }
  for(const entry of applicable) {
    const {record}=entry, meta=record.knowledgeMetadata;
    if(!(entry.lexicalMatch.score>0)) {excluded.push({id:entry.id,version:entry.version,reason:'no-positive-problem-match',applicability:entry.applicability,lexicalMatch:entry.lexicalMatch});continue;}
    if(options.purpose==='guidance' && record.kind==='guidance') {
      const hasStructure=entry.applicability.checks.some(check=>check.field==='structures' && check.state==='match' && check.required.length);
      const hasOperator=['operators','semanticContractDigest','testSpecDigest'].every(field=>entry.applicability.checks.some(check=>check.field===field && check.state==='match' && check.required.length));
      // A performance number, previous edit or generic source import is not an
      // ABI/compiler problem. Unstructured diagnostic advice needs a supported
      // current problem, or an explicit task-level technique request.
      const direct=entry.lexicalMatch.channels.problem.score>0 || entry.lexicalMatch.queryMatches.some(match=>match.score>0
        && match.source==='feature' && options.features[match.index]?.role==='task'
        && options.features[match.index]?.kind==='technique');
      const procedure=meta?.procedure;
      if(!procedure || !meta?.sourceEvidence?.length || !['action','expectedObservation','failureCondition','validationMethod'].every(key=>typeof procedure[key]==='string' && procedure[key].trim())
        || (!hasStructure && !hasOperator && !direct)) {
        excluded.push({id:entry.id,version:entry.version,reason:'guidance-action-prerequisites-missing',applicability:entry.applicability,lexicalMatch:entry.lexicalMatch});
        continue;
      }
      if(meta.type==='method') {
        const stage=options.taskState?.guidanceStage, delta=meta.taskApplicability;
        const snippets=options.taskState?.sourceSnippets ?? [];
        const sourceFiles=snippets.map(snippet=>snippet.path.replace(/#(?:chars-[0-9]+-[0-9]+|prefix)$/u,''));
        const sourceBound=snippets.length && snippets.every(snippet=>snippet.sourceDigest===options.taskState?.sourceDigest)
          && sourceFiles.every(file=>!file.includes('#')) && new Set(sourceFiles).size===1;
        const conflict=delta?.requiredChanges?.some(change=>options.taskState?.forbiddenChanges?.includes(change)
          || Object.hasOwn(options.taskState ?? {},'allowedChanges') && !options.taskState.allowedChanges.includes(change));
        const reason=!options.taskState?.sourceDigest || !snippets.length?'guidance-source-binding-missing'
          :!sourceBound?'guidance-source-binding-conflict'
          :conflict?'guidance-change-scope-conflict'
          :stage===undefined?'guidance-stage-unresolved'
          :stage==='initial' && delta?'guidance-needs-existing-implementation'
          :stage==='optimization' && !delta?'guidance-delta-prerequisites-missing':null;
        if(reason) {
          excluded.push({id:entry.id,version:entry.version,reason,applicability:entry.applicability,lexicalMatch:entry.lexicalMatch});
          continue;
        }
      }
    }
    const taskAssessment=assessUnifiedKnowledgeTaskState(record,options.taskState);
    gaps.push(...taskAssessment.gaps);
    const order={failure:0,diagnostic:0,unresolved:0,technique:1,symptom:2,structure:3,change:4,performance:4};
    entry.directness=Math.min(4,...entry.matches.map(feature=>order[feature.kind]));
    entry.specificity=entry.applicability.checks.filter(check=>check.state==='match').length
      + (meta?.applicability.shape ?? []).reduce((total,predicate)=>total+(predicate.equals!==undefined?2:1),0);
    entry.suitability=meta?.procedure?0:record.source==='execution'?1:2;
    entry.feedback=[]; entry.effect=1;
    entries.push(entry); byKey.set(uRelationKey(entry),entry);
  }
  // Explicit relation graph only. No textual similarity supplies an identity edge.
  const referenceOnlyKeys=new Set(applicable.filter(entry=>entry.referenceOnly).map(uRelationKey));
  const methodEntries=entries.filter(entry=>!entry.referenceOnly);
  const parents=new Map(methodEntries.map(entry=>[uRelationKey(entry),uRelationKey(entry)]));
  for(const entry of methodEntries) for(const relation of entry.record.knowledgeMetadata?.relations ?? []) if(['equivalent','derived'].includes(relation.type)) {
    const target=uRelationKey(relation); if(!referenceOnlyKeys.has(target) && !parents.has(target)) parents.set(target,target);
  }
  const find=key=>{let current=key;const seen=new Set();while(parents.has(current) && parents.get(current)!==current && !seen.has(current)){seen.add(current);current=parents.get(current);}return current;};
  for(const entry of methodEntries) for(const relation of entry.record.knowledgeMetadata?.relations ?? []) {
    const target=uRelationKey(relation); if(!['equivalent','derived'].includes(relation.type) || referenceOnlyKeys.has(target)) continue;
    const left=find(uRelationKey(entry)), right=find(target); if(left!==right) parents.set(left,[left,right].sort()[0]),parents.set(right,[left,right].sort()[0]);
  }
  const methodKey=method=>find(uRelationKey(method));
  for(const pair of rawFeedback) {
    plain(pair,['annotation','observation'],'authorized feedback');
    const annotation=pair.annotation, value=annotation?.feedback;
    if(annotation?.kind!=='annotation' || !value || !Array.isArray(value.knowledge)) continue;
    const referredMethods=new Set(value.knowledge.map(reference=>methodKey(reference)));
    const refs=methodEntries.filter(entry=>referredMethods.has(methodKey(entry))).map(uRelationKey);
    if(!refs.length) continue;
    let state='reference-only', conclusion='inconclusive';
    if(value.type==='effect' && annotation.source==='application') {
      const bound=pair.observation?.source==='execution' && pair.observation.kind==='observation'
        && pair.observation.projectId===annotation.projectId
        && value.bindings?.observation?.id===pair.observation.id
        && value.bindings.observation.version===pair.observation.version
        && value.bindings.missionId===pair.observation.evidence?.missionId
        && value.bindings.candidateId===pair.observation.evidence?.candidateId
        && value.bindings.candidateDigest===pair.observation.evidence?.patchDigest
        && value.bindings.environmentDigest===pair.observation.evidence?.environmentDigest
        && value.bindings.acceptanceDigest===pair.observation.evidence?.acceptanceDigest
        && /^[a-f0-9]{64}$/u.test(value.bindings.actualDiffDigest ?? '')
        && /^[a-f0-9]{64}$/u.test(value.bindings.planDigest ?? '');
      const sameConditions=bound && uObservationConditions(pair.observation,options.conditions)
        && ['testSpecDigest','environmentDigest','acceptanceDigest'].every(key=>options.conditions[key] && value.bindings[key]===options.conditions[key]);
      const valid=sameConditions && value.facts?.stability==='stable' && value.facts.infrastructure==='ok'
        && ['passed','failed'].includes(value.facts.correctness) && ['improved','regressed','unchanged'].includes(value.facts.performance)
        && value.attribution?.control==='matched' && value.attribution.changeIsolation==='single-variable' && value.knowledge.length===1;
      if(valid && ['supported','opposed'].includes(value.attribution.conclusion)) {state='conditioned-effect';conclusion=value.attribution.conclusion;}
      else state=sameConditions?'inconclusive':'conditions-unknown-or-different';
    }
    const pointer={id:annotation.id,version:annotation.version,type:value.type,state,conclusion,
      ...(value.bindings?.observation?{observation:value.bindings.observation}:{}),knowledge:value.knowledge,
      ...(value.type==='effect'?{facts:value.facts,originalConditions:{scope:pair.observation?.scope ?? null,
        testSpecDigest:value.bindings.testSpecDigest,environmentDigest:value.bindings.environmentDigest,acceptanceDigest:value.bindings.acceptanceDigest}}:{})};
    feedback.push(pointer);
    if(value.type==='effect' && state==='conditions-unknown-or-different') gaps.push({code:'feedback-current-conditions-unconfirmed',feedback:{id:annotation.id,version:annotation.version},
      missing:['testSpecDigest','environmentDigest','acceptanceDigest'].filter(key=>!options.conditions[key])});
    for(const key of refs) byKey.get(key).feedback.push(pointer);
  }
  for(const entry of entries) {
    if(entry.referenceOnly) {entry.repeat=false;continue;}
    const effects=new Set(entry.feedback.filter(item=>item.state==='conditioned-effect').map(item=>item.conclusion));
    entry.effect=effects.size!==1?1:effects.has('supported')?0:2;
    if(effects.size>1) gaps.push({code:'conflicting-conditioned-feedback',id:entry.id,version:entry.version});
    const proposed=options.proposedExperiments.filter(item=>methodKey(item.method)===methodKey(entry));
    const repeat=proposed.find(proposal=>uExperimentComplete(proposal) && !proposal.retryReason
      && ['structures','dtypes','layouts','hardware','architectures','capabilities'].every(key=>sameSet(proposal.conditions[key],options.conditions[key]))
      && ['operators','semanticContractDigest','sourceDigest'].every(key=>sameOptionalCondition(proposal.conditions,options.conditions,key))
      && uStable(proposal.conditions.shape)===uStable(options.conditions.shape) && uStable(proposal.conditions.software)===uStable(options.conditions.software)
      && ['testSpecDigest','environmentDigest','acceptanceDigest'].every(key=>options.conditions[key] && proposal.conditions[key]===options.conditions[key])
      && options.priorExperiments.some(prior=>uValidPrior(prior,observations)
        && uExperimentKey(prior,methodKey(prior.method))===uExperimentKey(proposal,methodKey(proposal.method))
        && prior.diagnosticDigest===proposal.diagnosticDigest && ['regressed','unchanged'].includes(prior.outcome)));
    entry.repeat=Boolean(repeat);
    if(proposed.some(proposal=>!uExperimentComplete(proposal))) gaps.push({code:'experiment-identity-incomplete',id:entry.id,version:entry.version});
    if(options.priorExperiments.some(prior=>methodKey(prior.method)===methodKey(entry) && !uValidPrior(prior,observations))) gaps.push({code:'prior-experiment-not-qualified',id:entry.id,version:entry.version});
  }
  entries.sort((left,right)=>(left.lexicalMatch.audit.problemRank ?? Infinity)-(right.lexicalMatch.audit.problemRank ?? Infinity)
    || (left.lexicalMatch.audit.routes.find(route=>route.route==='feedback').rank ?? Infinity)-(right.lexicalMatch.audit.routes.find(route=>route.route==='feedback').rank ?? Infinity)
    || (left.lexicalMatch.audit.taskRank ?? Infinity)-(right.lexicalMatch.audit.taskRank ?? Infinity)
    || right.lexicalMatch.audit.fusionScore-left.lexicalMatch.audit.fusionScore
    || left.directness-right.directness || right.specificity-left.specificity
    || left.suitability-right.suitability || left.effect-right.effect || left.id.localeCompare(right.id) || left.version-right.version);
  const ordered=[], seenMethods=new Set(), selectedMethods=new Set();
  for(const entry of entries) {
    if(entry.referenceOnly) {
      ordered.push({id:entry.id,version:entry.version,reason:'conditional-reference',referenceOnly:true,
        applicability:entry.applicability,problemMatches:entry.matches,lexicalMatch:entry.lexicalMatch,feedback:entry.feedback,view:entry.applicability.view});
      continue;
    }
    if(entry.repeat && entry.record.knowledgeMetadata?.type==='method') {excluded.push({id:entry.id,version:entry.version,reason:'identical-completed-ineffective-experiment',applicability:entry.applicability});continue;}
    const group=methodKey(entry);
    const specialized=methodEntries.find(other=>other!==entry && other.record.knowledgeMetadata?.type==='method'
      && (other.record.knowledgeMetadata.relations ?? []).some(relation=>relation.type==='specialized' && uRelationKey(relation)===uRelationKey(entry)));
    if(specialized && entry.record.knowledgeMetadata?.type==='method' && !specialized.repeat) {
      excluded.push({id:entry.id,version:entry.version,reason:'covered-by-applicable-specialization',related:{id:specialized.id,version:specialized.version},applicability:entry.applicability});continue;
    }
    if(seenMethods.has(group)) {excluded.push({id:entry.id,version:entry.version,reason:'explicit-related-duplicate',applicability:entry.applicability});continue;}
    seenMethods.add(group); if(entry.record.knowledgeMetadata?.type==='method') selectedMethods.add(group);
    ordered.push({id:entry.id,version:entry.version,reason:entry.applicability.view==='hardware-independent-parts'?'relevant-hardware-independent-parts':'positive-problem-match',
      applicability:entry.applicability,problemMatches:entry.matches,lexicalMatch:entry.lexicalMatch,feedback:entry.feedback,view:entry.applicability.view});
  }
  if(!ordered.length) gaps.push({code:'no-applicable-knowledge'});
  if(!selectedMethods.size) gaps.push({code:'no-applicable-new-method'});
  return {ordered,excluded:excluded.sort((left,right)=>left.id.localeCompare(right.id)||left.version-right.version),gaps,feedback};
}
