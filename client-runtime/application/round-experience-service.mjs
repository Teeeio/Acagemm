import { createHash } from 'node:crypto';
import { inspectRoundBudget } from '../round-budget-contract.mjs';
import { remainingMissionBudgetMs } from '../iteration-loop.mjs';
import { appendExperience, emptyExperienceStore, experienceError, formatExperienceContext, validateExperienceContext, EXPERIENCE_CONDITIONS, EXPERIENCE_LIMITS, EXPERIENCE_SELECTION_POLICY_VERSION, EXPERIENCE_SELECTION_SCHEMA_VERSION, KNOWLEDGE_FEEDBACK_SCHEMA_VERSION } from '../experience-contract.mjs';
import { isBackendTargetName, isInfrastructureTestFailure } from '../operator-test-evidence.mjs';
// 方案 D 的冻结策略版本来自纯选择模块：静态导入保证未组合/缺失时直接失败，
// 依赖该轮知识的新 Agent 不会被静默放行（不设按需加载或空知识回退）。
import { WIKI_SELECTION_POLICY_VERSION, UNIFIED_KNOWLEDGE_POLICY_VERSION, normalizeUnifiedSelectionOptions } from '../experience-selection.mjs';
import { buildIterationPlanningContext, normalizeIterationPlan } from '../candidate-generation/iteration-plan.mjs';
import { sourceObservationMatches } from '../candidate-generation/source-observation.mjs';
import { selectMeasuredCandidateParent } from '../candidate-generation/history.mjs';
import { benchmarkComparisonFor, benchmarkDirectionFor, buildExpectedDiagnosticBinding } from '../evidence-decision.mjs';
import { pendingExperienceBinding } from '../pending-feedback.mjs';
import { canonicalJson, contentDigest } from '../execution-package-contract.mjs';
import { targetCapabilityCatalogSnapshot, TARGET_CAPABILITY_CATALOG_SCHEMA } from '../target-capability-registry.mjs';
import { normalizeMissionTargetProfile } from '../mission-target-profile.mjs';
import { SEMANTIC_SNAPSHOT_SCHEMA, semanticSnapshotIssues } from '../semantic-snapshot.mjs';

const requiredEvidence = ['missionId', 'candidateId', 'runId', 'patchDigest', 'packageDigest', 'environmentDigest', 'acceptanceDigest', 'hardware', 'executionMode', 'outcome'];
const preparingRounds = new WeakMap();
const fail = (code, message, details = {}) => Object.assign(experienceError(code, message, 409), { retryable: false, ...details });
const safeId = (value) => typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9_.:@-]{0,159}$/u.test(value) && !value.includes('..');
const timeoutValue = (value) => {
  if (!Number.isFinite(value) || value <= 0 || value > 120000) throw new TypeError('timeoutMs must be positive, finite, and no greater than 120000');
  return value;
};
const targetValues = (value) => {
  const items = Array.isArray(value) ? value : value == null ? [] : [value];
  const result = [];
  for (const item of items) {
    if (typeof item !== 'string') continue;
    const normalized = item.trim().toLowerCase();
    if (!normalized || result.includes(normalized)) continue;
    result.push(normalized);
    if (result.length >= 16) break;
  }
  return result;
};
const declaredValues = (value, label) => {
  if (value == null) return [];
  if (!Array.isArray(value) || value.length > 16 || value.some((item) => typeof item !== 'string' || !item.trim() || item.trim().length > 8000)) {
    throw experienceError('EXPERIENCE_INVALID', `${label} must be a bounded array of non-empty strings`, 400);
  }
  return targetValues(value);
};
const sameValues = (left, right) => left.length === right.length && left.every((item) => right.includes(item));
// Mission 只固定 operator/tags；hardware 与 architecture 是「本轮实际执行目标」，必须来自同 Mission
// 的 resolvedTarget（执行结果投影），不能拿 backend 名冒充，也不能拿声明值覆盖实际值。
const missionScope = (mission) => ({
  ...((mission.operatorProfile?.operator || mission.operator) ? { operator: mission.operatorProfile?.operator || mission.operator } : {}),
  tags: mission.tags ?? [],
});
const boundTargetFor = (state, mission) => {
  const target = state?.iterationStats?.resolvedTarget;
  if (!target || typeof target !== 'object' || Array.isArray(target) || target.missionId !== mission.id) return null;
  const hardware = targetValues(target.hardware);
  const architecture = targetValues(target.architecture);
  if (!hardware.length || hardware.some(isBackendTargetName) || architecture.some(isBackendTargetName)) {
    throw fail('ROUND_EXPERIENCE_TARGET_INVALID', 'The Mission-bound execution target has no valid hardware identity');
  }
  return { hardware, architecture };
};
const rejectBackend = (values, where) => {
  const backend = values.find((item) => isBackendTargetName(item));
  if (backend) throw fail('ROUND_EXPERIENCE_TARGET_INVALID', `Execution backend "${backend}" cannot be used as ${where}; it must not be retrieved as hardware`);
};
// 读键来自哪里必须能被看见。resolvedTarget 是「实际执行观测到的目标」；没有绑定目标时回退用的
// mission.hardware 是「声明值」，而本项目里它声明的通常是 backend 而不是硬件目标。
// 两者的零命中含义完全不同：观测目标的零命中是「确实没有可复用经验」，声明值的零命中可能只是
// 「键对不上」——记录一律以观测硬件写入，声明值只有在恰好等于观测值时才能命中。
// 所以这里如实标注来源，不改变查询内容，也不把回退路径变成错误：在观测到目标之前，声明值是
// 唯一可用的近似，直接拒绝会让首轮永远拿不到任何经验。
const retrievalTargetFor = (state, mission) => {
  const observed = boundTargetFor(state, mission);
  const profile = normalizeMissionTargetProfile(mission.targetProfile, mission.hardware);
  if (observed && profile && (!sameValues(observed.hardware, [profile.hardware])
    || (observed.architecture.length && !sameValues(observed.architecture, [profile.architecture])))) {
    throw fail('ROUND_EXPERIENCE_TARGET_CONFLICT', '目标配置与本 Mission 实测身份冲突；请核对目标后另建任务，不能用配置覆盖实际观察。', { targetProfile: profile, observedTarget: observed });
  }
  if (observed) return { ...observed, basis: 'observed', profile };
  if (profile) return { hardware: [profile.hardware], architecture: [profile.architecture], basis: 'configured', profile };
  rejectBackend(targetValues(mission.hardware), 'a hardware target');
  return { hardware: declaredValues(mission.hardware, 'mission.hardware'), architecture: [], basis: 'declared', profile: null };
};
const factObject = (value) => value && typeof value === 'object' && !Array.isArray(value)
  && [Object.prototype, null].includes(Object.getPrototypeOf(value));
// Recognize concrete contract spellings, not device support or dtype aliases.
const concreteInputDtype = (value) => typeof value === 'string'
  && /^(?:bool|uint8|int(?:8|16|32|64)|bfloat16|float(?:16|32|64)|complex(?:64|128))$/u.test(value);
const knownDimension = (value) => Number.isSafeInteger(value) && value >= 0;
// Shared conservative projection. The caller must prove the original source;
// this parser grants no execution, observation or all-profile authority.
const taskSpecScope = (spec) => {
  try {
    const inputs = spec?.correctness?.tensors?.inputs;
    if (spec?.schemaVersion !== 'operator-studio.test-spec/v1' || !Array.isArray(inputs) || !inputs.length
      || !inputs.every((input) => factObject(input) && typeof input.name === 'string' && input.name.length)
      || new Set(inputs.map((input) => input.name)).size !== inputs.length) return {};
    const dtype = inputs[0].dtype;
    const result = concreteInputDtype(dtype) && inputs.every((input) => input.dtype === dtype) ? { dtype: [dtype] } : {};
    const benchmark = spec.benchmark;
    if (typeof benchmark?.primaryProfile !== 'string' || !benchmark.primaryProfile.trim()
      || !Array.isArray(benchmark.shapes)) return result;
    const primary = benchmark.shapes.filter((shape) => shape?.name === benchmark.primaryProfile);
    if (primary.length !== 1) return result;
    const { dims, inputShapes } = primary[0];
    if (!factObject(dims) || !Object.keys(dims).length || Object.keys(dims).length > 32
      || !Object.entries(dims).every(([key, value]) => safeId(key) && knownDimension(value))
      || !factObject(inputShapes) || Object.keys(inputShapes).length !== inputs.length) return result;
    const symbols = new Set();
    for (const input of inputs) {
      const shape = inputShapes[input.name];
      if (!Object.hasOwn(inputShapes, input.name) || !Array.isArray(shape) || !shape.every(knownDimension)
        || !Array.isArray(input.shape) || input.shape.length !== shape.length) return result;
      for (const [index, dimension] of input.shape.entries()) {
        if (knownDimension(dimension)) { if (dimension !== shape[index]) return result; }
        else if (typeof dimension === 'string' && safeId(dimension) && Object.hasOwn(dims, dimension)
          && dims[dimension] === shape[index]) symbols.add(dimension);
        else return result;
      }
    }
    if (Object.keys(dims).length !== symbols.size) return result;
    // This is the primary workload's lookup scope, never an all-profile verdict.
    return { ...result, shape: { ...dims } };
  } catch {
    // Malformed optional facts cannot grant broader applicability. The owning
    // semantic/workflow validators retain their existing failure authority.
    return {};
  }
};
// Optional lookup facts come only from the original, digest-validated frozen
// task. Normalization must not manufacture a missing schema/version/digest.
const frozenTaskScope = (mission) => {
  const snapshot = mission.semanticSnapshot;
  if (!factObject(snapshot) || Object.hasOwn(snapshot, 'snapshot') || snapshot.schemaVersion !== SEMANTIC_SNAPSHOT_SCHEMA
    || snapshot.status !== 'frozen' || snapshot.missionId !== mission.id || !safeId(snapshot.snapshotId)
    || !Number.isInteger(snapshot.version) || snapshot.version < 1
    || typeof snapshot.digest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(snapshot.digest)) return {};
  try {
    if (semanticSnapshotIssues(snapshot, { requireFrozen: true }).length) return {};
    const operator = missionScope(mission).operator;
    if (typeof operator !== 'string' || typeof snapshot.semanticContract?.operator !== 'string'
      || operator.trim().toLowerCase() !== snapshot.semanticContract.operator.trim().toLowerCase()) return {};
    return taskSpecScope(snapshot.testSpec);
  } catch { return {}; }
};
const completeTaskScope = (scope) => Array.isArray(scope?.dtype) && scope.dtype.length === 1
  && concreteInputDtype(scope.dtype[0]) && factObject(scope.shape) && Object.keys(scope.shape).length > 0;
const observationTaskScope = (proof, evidence) => {
  if (proof.scopeSource == null) return {};
  const source = proof.scopeSource;
  try {
    const acceptance = source.acceptance;
    const prefixed = (value) => `sha256:${value}`;
    if (!factObject(source) || !factObject(acceptance)
      || canonicalJson(source.evidence) !== canonicalJson(evidence)
      || source.packageDigest !== prefixed(evidence.packageDigest)
      || acceptance.digest !== prefixed(evidence.acceptanceDigest)
      || typeof acceptance.semanticDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(acceptance.semanticDigest)
      || typeof acceptance.testSpecDigest !== 'string' || !/^sha256:[a-f0-9]{64}$/u.test(acceptance.testSpecDigest)
      || contentDigest(canonicalJson(source.testSpec)) !== acceptance.testSpecDigest) throw Error('scope binding');
    return taskSpecScope(source.testSpec);
  } catch {
    throw fail('ROUND_EXPERIENCE_SCOPE_CONFLICT', 'Observation scope differs from its verified original package specification');
  }
};
// 默认/显式 scope 都不得绕过 Mission 已绑定的执行目标：无解析目标才回退 Mission 明确 hardware
// （backend 名必须显式报错，不能悄悄退化成正常零命中）；显式 scope 与绑定目标冲突同样拒绝。
const queryScope = (state, mission, scope, target = retrievalTargetFor(state, mission)) => {
  const base = missionScope(mission);
  const bound = target.basis === 'declared' ? null : target;
  if (scope === undefined) {
    if (bound) return { ...base, hardware: bound.hardware, ...(bound.architecture.length ? { architecture: bound.architecture } : {}) };
    return { ...base, hardware: target.hardware };
  }
  if (!scope || typeof scope !== 'object' || Array.isArray(scope)) throw fail('ROUND_EXPERIENCE_TARGET_INVALID', 'Explicit experience scope must be a plain object');
  const merged = { ...base, ...scope };
  rejectBackend(targetValues(merged.hardware), 'a hardware target');
  rejectBackend(targetValues(merged.architecture), 'an architecture target');
  const explicitHardware = declaredValues(merged.hardware, 'scope.hardware');
  const explicitArchitecture = declaredValues(merged.architecture, 'scope.architecture');
  if (bound) {
    if (explicitHardware.length && !sameValues(explicitHardware, bound.hardware)) throw fail('ROUND_EXPERIENCE_TARGET_INVALID', 'Explicit scope hardware conflicts with the Mission-bound execution target');
    if (explicitArchitecture.length && !sameValues(explicitArchitecture, bound.architecture)) throw fail('ROUND_EXPERIENCE_TARGET_INVALID', 'Explicit scope architecture conflicts with the Mission-bound execution target');
    merged.hardware = bound.hardware;
    if (bound.architecture.length) merged.architecture = bound.architecture;
  }
  return merged;
};
// 执行记录始终保存「实际执行目标」，绝不因查询目标而改写证据。
const recordScope = (mission, evidence) => ({
  ...missionScope(mission),
  hardware: [evidence.hardware],
  ...(evidence.architecture !== undefined ? { architecture: [evidence.architecture] } : {}),
});
const targetMismatch = (bound, evidence) => {
  const issues = [];
  if (bound.hardware.length && !bound.hardware.includes(evidence.hardware)) issues.push({ field: 'hardware', expected: bound.hardware, actual: evidence.hardware });
  if (bound.architecture.length && !bound.architecture.includes(evidence.architecture)) {
    issues.push({ field: 'architecture', expected: bound.architecture, actual: evidence.architecture ?? null });
  }
  return issues.length ? issues : null;
};
const canonicalEvidence = (evidence) => appendExperience(emptyExperienceStore(), {
  projectId: 'validation', title: 'Execution evidence', content: 'Validation only.', author: 'validator', evidence,
}, { id: 'validation', now: '1970-01-01T00:00:00.000Z', source: 'execution' }).result.experience.evidence;

// 选择清单 sidecar 只做审计，不参与 context 校验，也不得改变注入集合。字节一律按
// UTF-8 实测（Buffer.byteLength），不用字符数估算。
const utf8Bytes = (value) => Buffer.byteLength(value, 'utf8');
const selectionEvidence = (context, { projectId, missionId, roundId }) => ({
  schemaVersion: EXPERIENCE_SELECTION_SCHEMA_VERSION,
  policyVersion: EXPERIENCE_SELECTION_POLICY_VERSION,
  projectId, missionId, roundId,
  repositoryRevision: context.repositoryRevision,
  contextId: context.contextId,
  scopeDigest: context.scopeDigest,
  itemLimit: EXPERIENCE_LIMITS.contextItems,
  byteLimit: EXPERIENCE_LIMITS.contextBytes,
  contextBytes: utf8Bytes(JSON.stringify(context)),
  renderedBytes: utf8Bytes(formatExperienceContext(context, { projectId, missionId, roundId })),
});
// 只有 retrieve 端口（旧 retrieve-only 注入）时如实标注"未记录排除原因"，绝不编造。
const contextDerivedSelection = (context, identity) => ({
  ...selectionEvidence(context, identity),
  selected: context.items.map((record) => ({ id: record.id, version: record.version, source: record.source, useAs: record.useAs, reason: 'frozen-context' })),
  excluded: [],
  excludedUnauthorized: 0,
  excludedOmitted: 0,
  exclusionReasonsRecorded: false,
  auditSource: 'context-derived',
});
// 内容与选择必须来自同一次读取，包含 asOf 的 contextId 必须完全一致。
const auditSelection = (raw, context, identity) => {
  if (raw == null) return contextDerivedSelection(context, identity);
  const aligned = raw && raw.schemaVersion === EXPERIENCE_SELECTION_SCHEMA_VERSION
    && raw.projectId === identity.projectId && raw.missionId === identity.missionId && raw.roundId === identity.roundId
    && raw.contextId === context.contextId && raw.repositoryRevision === context.repositoryRevision && raw.scopeDigest === context.scopeDigest
    && Array.isArray(raw.selected) && raw.selected.length === context.items.length
    && raw.selected.every((item, index) => item?.id === context.items[index].id && item?.version === context.items[index].version
      && item?.source === context.items[index].source && item?.useAs === context.items[index].useAs);
  if (!aligned) throw fail('ROUND_EXPERIENCE_SELECTION_CONFLICT', 'Experience selection does not match its frozen context');
  if(raw.policyVersion===UNIFIED_KNOWLEDGE_POLICY_VERSION || context.selectionPolicyVersion===UNIFIED_KNOWLEDGE_POLICY_VERSION) {
    if(raw.policyVersion!==UNIFIED_KNOWLEDGE_POLICY_VERSION || context.selectionPolicyVersion!==UNIFIED_KNOWLEDGE_POLICY_VERSION
      || canonicalJson(raw.conditions)!==canonicalJson(context.selectionConditions)
      || raw.query?.policyVersion!==UNIFIED_KNOWLEDGE_POLICY_VERSION
      || raw.query?.purpose!==context.selectionPurpose
      || canonicalJson(normalizeUnifiedSelectionOptions({features:raw.query.features,conditions:raw.query.conditions}).conditions)!==canonicalJson(context.selectionConditions)
      || canonicalJson(normalizeUnifiedSelectionOptions(Object.hasOwn(raw.query,'taskState')?{taskState:raw.query.taskState}:{}).taskState ?? null)!==canonicalJson(context.selectionTaskState ?? null))
      throw fail('ROUND_EXPERIENCE_SELECTION_CONFLICT','Unified selection query/conditions differ from the frozen context');
  }

  if (raw.targetAttribution) {
    const attribution = raw.targetAttribution;
    const catalog = attribution.capabilityCatalog;
    if (!['declared', 'configured', 'observed', 'explicit-scope'].includes(attribution.targetBasis)
      || !Array.isArray(attribution.target?.hardware) || !Array.isArray(attribution.target?.architecture)
      || !sameValues(attribution.target.hardware, targetValues(context.scope.hardware))
      || !sameValues(attribution.target.architecture, targetValues(context.scope.architecture))
      || (attribution.targetBasis === 'configured' && (!attribution.targetProfile
        || !sameValues([attribution.targetProfile.hardware], context.scope.hardware)
        || !sameValues([attribution.targetProfile.architecture], context.scope.architecture)))
      || (catalog && (catalog.schemaVersion !== TARGET_CAPABILITY_CATALOG_SCHEMA
        || !Array.isArray(catalog.entries) || catalog.revision !== contentDigest(canonicalJson(catalog.entries))))) {
      throw fail('ROUND_EXPERIENCE_SELECTION_CONFLICT', 'Frozen target attribution differs from its scope or capability catalog.');
    }
  }
  if (raw.auditSource === 'context-derived') return { ...structuredClone(raw), ...selectionEvidence(context, identity) };
  // 审计保留检索端口实际使用的策略版本：D 选择不得被旧 retrieve-only 版本号覆盖。
  const policyVersion = typeof raw.policyVersion === 'string' && raw.policyVersion ? raw.policyVersion : EXPERIENCE_SELECTION_POLICY_VERSION;
  return { ...structuredClone(raw), ...selectionEvidence(context, identity), policyVersion, requestedLimit: raw.requestedLimit, exclusionReasonsRecorded: true, auditSource: 'retrieve-with-selection' };
};

// ---------------------------------------------------------------------------
// prepare 的选择输入派生（方案 D）
//
// 只读既有、已提交的同 Mission 事实（roundFacts / runHistory / benchmark / 冻结
// context），缺失的维度保持空。绝不把自由文本变成硬件能力，不猜测量瓶颈，不为
// 未知字段编造 ID/版本绑定；派生的症状/技术词表是固定且可审计的假设。
// ---------------------------------------------------------------------------
const SELECTION_FEATURE_LIMIT = 8;
const SELECTION_FEATURE_PER_KIND = 2;
const SELECTION_FEATURE_VALUE = 160;
const SELECTION_FEATURE_BASIS = 1000;
const SELECTION_PREFERRED_LIMIT = 20;
const SELECTION_REPEATED_LIMIT = 20;
const SELECTION_TARGET_LIMIT = 16;
const SELECTION_FACTS_LIMIT = 20;
// 已提交（终态）benchmark 沿用既有生产状态集合（同 collect 与 operator-test-evidence）：
// running/idle/queued 的执行可能已缓存 experienceEvidence，但尚未结算，不能当事实或重复证据。
const TERMINAL_BENCHMARK_STATUSES = ['complete', 'failed', 'cancelled'];

const selectionText = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
const selectionRecord = (value) => (value && typeof value === 'object' && !Array.isArray(value) ? value : null);
// 稳定 JSON（递归键排序）保证同一尝试身份不因对象构造顺序不同而得到不同摘要。
const stableSelectionValue = (value) => JSON.stringify(value, (_key, item) => (item && typeof item === 'object' && !Array.isArray(item)
  ? Object.fromEntries(Object.keys(item).sort().map((key) => [key, item[key]]))
  : item));
const selectionDigest = (value) => createHash('sha256').update(stableSelectionValue(value)).digest('hex');
const selectionList = (value, max = SELECTION_TARGET_LIMIT) => {
  const items = Array.isArray(value) ? value : value == null ? [] : [value];
  const result = [];
  for (const item of items) {
    const text = selectionText(item, SELECTION_FEATURE_VALUE).toLowerCase();
    if (!text || result.includes(text)) continue;
    result.push(text);
    if (result.length >= max) break;
  }
  return result;
};
// 固定词表：只把 Mission 自己写明的词映射为可匹配 wiki topic 的假设标签，不带数值
// 置信度，不推断瓶颈。候选文件名/产物路径不是结构证据，指标名或耗时数值也不是症状
// ——它们只是测量名，不能当作已观测瓶颈。
const SYMPTOM_HYPOTHESES = [
  { pattern: /tail|尾块|余数|partial\s+block/iu, value: 'tail/partial-block handling' },
  { pattern: /unalign|misalign|非对齐|不对齐/iu, value: 'unaligned access' },
  { pattern: /small[-\s]?batch|小\s*batch|小批量/iu, value: 'small-batch workload' },
  { pattern: /memory[-\s]?bound|访存|带宽受限/iu, value: 'memory-bound workload' },
];
const TECHNIQUE_HYPOTHESES = [
  { pattern: /vectoriz|向量化/iu, value: 'vectorization' },
  { pattern: /fusion|fuse|融合/iu, value: 'operator fusion' },
  { pattern: /tiling|tile|分块/iu, value: 'tiling' },
  { pattern: /pipelin|流水线/iu, value: 'software pipelining' },
];
// 失败词表同样固定：把已提交失败记录映射为可匹配 wiki topic 的算子级类型，不猜根因。
const FAILURE_LESSONS = [
  { pattern: /compil|nvcc|toolchain|编译/iu, value: 'compiler/toolchain failure' },
  { pattern: /correct|accuracy|mismatch|assert|数值|精度|正确性/iu, value: 'correctness failure' },
  { pattern: /operator|kernel|launch|算子/iu, value: 'operator/kernel failure' },
];
const featureCollector = () => {
  const features = [];
  const counts = new Map();
  return {
    add(kind, value, basis) {
      const text = selectionText(value, SELECTION_FEATURE_VALUE);
      const why = selectionText(basis, SELECTION_FEATURE_BASIS);
      if (!text || !why || features.length >= SELECTION_FEATURE_LIMIT) return;
      if ((counts.get(kind) || 0) >= SELECTION_FEATURE_PER_KIND) return;
      if (features.some((item) => item.kind === kind && item.value === text)) return;
      counts.set(kind, (counts.get(kind) || 0) + 1);
      features.push({ kind, value: text, basis: why });
    },
    values: () => features,
  };
};
// 已提交的同 Mission/同 Project 轮次事实：归档 runHistory（新→旧）与
// iterationStats.roundFacts 一起按各自 recordedAt 排序，旧快照不得遮蔽更新的归档事实。
// 只有带真实 run 身份、Mission/Project 都一致的事实才参与派生；未提交对象、别 Mission
// 或别 Project 的 benchmark 一律不造事实。
const factsRecency = (facts) => selectionText(facts?.recordedAt, 40);
const committedFacts = (state, mission) => {
  const projectId = selectionText(mission?.projectId, 160);
  const missionId = selectionText(mission?.id, 160);
  // 归属未知就连事实都读不出来：绝不按「另一方一致」互补所有权，也不拿别 Project 的
  // 事实凑数（missing owner 与矛盾同样排除）。
  if (!projectId || !missionId) return [];
  const seen = new Set();
  const collected = [];
  const push = (value) => {
    const facts = selectionRecord(value);
    if (!facts) return;
    // 只有当投递目标与来源 run 都明确属于同一 Mission 时才是本轮可用的事实。
    if (selectionText(facts.previous?.missionId, 160) !== missionId) return;
    if (selectionText(facts.target?.missionId, 160) !== missionId) return;
    // 两个项目归属字段都必须已知且都等于本 Mission 的 Project；任一缺失或矛盾即排除。
    const previousProject = selectionText(facts.previous?.projectId, 160);
    const targetProject = selectionText(facts.target?.projectId, 160);
    if (!previousProject || !targetProject || previousProject !== projectId || targetProject !== projectId) return;
    const sourceRunId = selectionText(facts.previous?.runId, 160);
    if (!sourceRunId) return;
    const identity = `${factsRecency(facts)}|${sourceRunId}`;
    if (seen.has(identity)) return;
    seen.add(identity);
    collected.push(facts);
  };
  const history = Array.isArray(state?.runHistory) ? state.runHistory.slice(0, SELECTION_FACTS_LIMIT) : [];
  for (const round of history) push(round?.roundFacts);
  push(state?.iterationStats?.roundFacts);
  collected.sort((left, right) => factsRecency(right).localeCompare(factsRecency(left)));
  return collected;
};
// 冻结 context 是本轮之前已提交的投影；其中执行记录带完整 evidence，可逐条重算尝试身份。
const frozenExecutionItems = (state) => {
  const items = selectionRecord(state?.iterationStats?.roundExperience)?.items;
  return (Array.isArray(items) ? items : []).filter((item) => item?.source === 'execution'
    && selectionText(item?.id, 160) && Number.isInteger(item?.version) && item.version >= 1);
};
const goalSelectionText = (mission) => [mission.goal, mission.title].filter((item) => typeof item === 'string' && item.trim()).join('\n');
const vocabularyMatches = (collector, text, kind, vocabulary, basisFor) => {
  for (const entry of vocabulary) if (entry.pattern.test(text)) collector.add(kind, entry.value, basisFor(entry));
};
// 已提交事实里的失败类型：infrastructure/provider 失败必须先被识别，绝不能变成算子优化
// 线索；正确性/编译/算子失败才映射为有据的失败特征。
const failureFeatures = (collector, facts, describe) => {
  const failure = selectionRecord(facts?.failure);
  const correctness = selectionRecord(facts?.correctness);
  const failed = correctness?.status === 'failed';
  if (!failure && !failed) return;
  // isInfrastructureTestFailure 只接受对象，缺记录时保持「不是基础设施失败」的保守判断。
  const infrastructure = failure?.classification === 'infrastructure'
    || (failure ? isInfrastructureTestFailure(failure) : false)
    || (correctness ? isInfrastructureTestFailure(correctness) : false);
  if (infrastructure) return;
  const detail = failed ? selectionText(correctness.failedCaseCategory || correctness.failedCaseName || correctness.failedCase || correctness.error, 160) : '';
  // classification 只是粗粒度归类（operator/infrastructure），本身不是症状词，不参与词表匹配。
  const text = [
    selectionText(failure?.code, 160),
    selectionText(failure?.message, 240),
    selectionText(failure?.source, 80),
    detail,
  ].filter(Boolean).join(' ');
  if (!text) return;
  const code = selectionText(failure?.code, 120) || detail || 'correctness';
  const matched = FAILURE_LESSONS.filter((entry) => entry.pattern.test(text));
  if (matched.length) {
    for (const entry of matched) collector.add('failure', entry.value, describe(code));
    return;
  }
  const fallback = selectionText(failure?.code || detail, SELECTION_FEATURE_VALUE);
  if (fallback) collector.add('failure', fallback, describe(code));
};
const selectionFeatures = (state, mission, { includeMissionTechniques = true } = {}) => {
  const collector = featureCollector();
  // 结构线索只有 Mission 显式声明的算子身份：候选文件名/产物路径不是结构证据。
  const operator = selectionText(mission.operatorProfile?.operator || mission.operator, SELECTION_FEATURE_VALUE);
  if (operator) collector.add('structure', operator, 'explicit Mission operator identity (never inferred from file names, metrics or backend names)');
  // 症状/技术线索只来自 Mission 明确写下的目标语义，经固定词表映射成可匹配 wiki topic 的假设。
  const goal = goalSelectionText(mission);
  if (goal) {
    vocabularyMatches(collector, goal, 'symptom', SYMPTOM_HYPOTHESES,
      (entry) => `Mission goal/title states "${entry.value}" as a symptom hypothesis, never as a measured bottleneck`);
    if (includeMissionTechniques) vocabularyMatches(collector, goal, 'technique', TECHNIQUE_HYPOTHESES,
      (entry) => `Mission goal/title names "${entry.value}" as an intended technique`);
  }
  // 已提交的同 Mission 事实（最新在前）补充失败类型与上一轮实际尝试过的改动方向。
  const factsList = committedFacts(state, mission);
  for (const [index, facts] of factsList.entries()) {
    const age = index === 0 ? 'latest committed round' : `committed round #${index + 1}`;
    failureFeatures(collector, facts, (code) => `${age} facts report failure "${code}" as a correctness/compiler/operator failure (infrastructure failures are excluded)`);
    const attempted = [facts.candidate?.title, facts.candidate?.direction].filter((item) => typeof item === 'string' && item.trim()).join('\n');
    if (attempted) vocabularyMatches(collector, attempted, 'technique', TECHNIQUE_HYPOTHESES,
      (entry) => `${age} facts describe "${entry.value}" as the already attempted change`);
  }
  return collector.values();
};
// capabilities/software 只在 resolvedTarget 显式为同一 Mission 提供时读取；否则保持空数组。
const selectionTarget = (state, mission, scope) => {
  const bound = selectionRecord(state?.iterationStats?.resolvedTarget);
  const sameMission = bound && selectionText(bound.missionId, 160) === mission.id;
  return {
    hardware: selectionList(scope?.hardware),
    architecture: selectionList(scope?.architecture),
    capabilities: sameMission ? selectionList(bound.capabilities) : [],
    software: sameMission ? selectionList(bound.software) : [],
  };
};
// 尝试身份 = 修改内容（patch/package 摘要）+ 参数与环境（environment 摘要）+ 验收条件
// （acceptance 摘要）+ 实际执行条件（hardware/architecture/executionMode/operation）。
// 刻意不含 candidateId/runId：同一修改在全新 candidate 身份下重提也必须能判定为重复；
// 但完整来源身份（mission/run/candidate）必须存在，否则不构成可归属的尝试。缺任一必需
// 摘要、执行条件或来源身份即不声明重复（保留 unknown），绝不用猜测补齐。
const ATTEMPT_DIGEST_KEYS = ['patchDigest', 'packageDigest', 'environmentDigest', 'acceptanceDigest'];
const attemptBinding = (value) => {
  const evidence = selectionRecord(value);
  if (!evidence) return null;
  const missionId = selectionText(evidence.missionId, 160);
  const runId = selectionText(evidence.runId, 160);
  const candidateId = selectionText(evidence.candidateId, 160);
  if (!missionId || !runId || !candidateId) return null;
  const digests = ATTEMPT_DIGEST_KEYS.map((key) => {
    const digest = selectionText(evidence[key], 80).toLowerCase().replace(/^sha256:/u, '');
    return /^[a-f0-9]{64}$/u.test(digest) ? digest : '';
  });
  const hardware = selectionText(evidence.hardware, SELECTION_FEATURE_VALUE).toLowerCase();
  const executionMode = selectionText(evidence.executionMode, SELECTION_FEATURE_VALUE).toLowerCase();
  const operation = selectionText(evidence.operation, SELECTION_FEATURE_VALUE).toLowerCase();
  if (digests.some((item) => !item) || !hardware || !executionMode || !operation) return null;
  const identity = {
    patchDigest: digests[0],
    packageDigest: digests[1],
    environmentDigest: digests[2],
    acceptanceDigest: digests[3],
    hardware,
    architecture: selectionText(evidence.architecture, SELECTION_FEATURE_VALUE).toLowerCase(),
    executionMode,
    operation,
  };
  return { key: 'attempt_' + selectionDigest(identity), missionId, runId, candidateId, identity };
};
// 当前尝试只认绑定本 Mission 且已结算（终态）的执行证据：running/idle/queued 的
// benchmark 可能已缓存 experienceEvidence，但尚未提交，不得据此声明重复。
const currentAttempt = (state, mission) => {
  const benchmark = selectionRecord(state?.benchmark);
  if (!benchmark || !TERMINAL_BENCHMARK_STATUSES.includes(benchmark.status)) return null;
  const binding = attemptBinding(selectionRecord(benchmark.result)?.experienceEvidence);
  return binding && binding.missionId === mission.id ? binding : null;
};
// 归档尝试同样只看终态 benchmark：归档里的 running 条目只是未结算快照。
const archivedAttempts = (state, mission) => {
  const history = Array.isArray(state?.runHistory) ? state.runHistory.slice(0, SELECTION_FACTS_LIMIT) : [];
  const projectId = selectionText(mission?.projectId, 160);
  const bindings = [];
  for (const round of history) {
    const benchmark = selectionRecord(round?.benchmark);
    if (!benchmark || !TERMINAL_BENCHMARK_STATUSES.includes(benchmark.status)) continue;
    const binding = attemptBinding(selectionRecord(benchmark.result)?.experienceEvidence);
    if (!binding || binding.missionId !== mission.id) continue;
    // 归档事实已给出项目归属且与本 Mission 矛盾时排除；归属缺失不据此造事实。
    const owner = selectionText(round?.roundFacts?.previous?.projectId, 160);
    if (owner && projectId && owner !== projectId) continue;
    bindings.push(binding);
  }
  return bindings;
};
// 只有同一「修改+参数+条件」在另一个 run 上真实发生过才算重复；本轮自己的归档条目不算。
const repeatedAttempt = (state, mission) => {
  const current = currentAttempt(state, mission);
  if (!current) return null;
  return archivedAttempts(state, mission).some((item) => item.key === current.key && item.runId !== current.runId) ? current : null;
};
// 只有能由完整证据逐条重算、确认是同一「修改+条件」且归属同一 Mission/Project 的经验
// 记录才降权：别 Mission/别 Project 的同 digest 记录不能被降权。只有 id/version 的收集
// 摘要不足以判定，一律不声明重复；绝不把同一个 key 套给所有收集记录，也不因一次重复
// 封禁整类技术。
const repeatedAttemptsFor = (state, mission, current) => {
  if (!current) return [];
  const projectId = selectionText(mission?.projectId, 160);
  const attempts = [];
  for (const item of frozenExecutionItems(state)) {
    if (selectionText(item.evidence?.missionId, 160) !== mission.id) continue;
    if (selectionText(item.projectId, 160) !== projectId) continue;
    const binding = attemptBinding(item.evidence);
    if (!binding || binding.key !== current.key) continue;
    attempts.push({ id: item.id, version: item.version, attemptKey: current.key });
    if (attempts.length >= SELECTION_REPEATED_LIMIT) break;
  }
  return attempts;
};
// preferred 只认能被既有证据绑定到本轮目标候选（上一失败候选/当前最佳/本轮执行候选）且
// 归属同一 Mission/Project 的执行记录；真实候选身份取已提交事实的 candidate.id，历史兼容的
// previous.candidateId 只在其缺失时回退（previous 未必是候选身份）。绑定不上就整体省略，
// 不给全部收集记录套上同一个偏好。
const preferredIdsFor = (state, mission, current, excluded) => {
  const facts = committedFacts(state, mission)[0] || null;
  const projectId = selectionText(mission?.projectId, 160);
  const factsCandidateId = selectionText(facts?.candidate?.id, 160) || selectionText(facts?.previous?.candidateId, 160);
  const best = selectionRecord(state?.currentBest);
  const bound = new Set([
    factsCandidateId,
    selectionText(best?.candidateId, 160),
    selectionText(current?.candidateId, 160),
  ].filter(Boolean));
  if (!bound.size) return [];
  const preferred = [];
  for (const item of frozenExecutionItems(state)) {
    if (excluded.has(item.id) || preferred.includes(item.id)) continue;
    if (selectionText(item.evidence?.missionId, 160) !== mission.id) continue;
    if (selectionText(item.projectId, 160) !== projectId) continue;
    if (!bound.has(selectionText(item.evidence?.candidateId, 160))) continue;
    preferred.push(item.id);
    if (preferred.length >= SELECTION_PREFERRED_LIMIT) break;
  }
  return preferred;
};
const selectionQueryFor = (state, mission, scope) => {
  const repeat = repeatedAttempt(state, mission);
  const repeatedAttempts = repeatedAttemptsFor(state, mission, repeat);
  const preferredIds = preferredIdsFor(state, mission, repeat, new Set(repeatedAttempts.map((item) => item.id)));
  return {
    policyVersion: WIKI_SELECTION_POLICY_VERSION,
    features: selectionFeatures(state, mission),
    target: selectionTarget(state, mission, scope),
    ...(preferredIds.length ? { preferredIds } : {}),
    ...(repeatedAttempts.length ? { repeatedAttempts } : {}),
  };
};


// Select only already-admitted facts from the latest original measurement group.
// Planning priority is not retrieval priority: preserve counter/trace diversity.
const diagnosticQueryFeatures = (catalog, roundFacts) => {
  const expected = { candidateDigest: roundFacts?.candidate?.digest,
    sourceRunId: roundFacts?.candidate?.sourceRunId, runId: roundFacts?.benchmark?.runId,
    taskId: roundFacts?.benchmark?.backendTaskId, semanticDigest: roundFacts?.benchmark?.semanticDigest };
  if (Object.values(expected).some(value => typeof value !== 'string' || !value)) return [];
  const buckets = ['counter_observation', 'trace_observation'].map(kind => (catalog.facts ?? [])
    .filter(fact => fact.kind === kind && Object.entries(expected).every(([key, value]) => fact.binding?.[key] === value))
    .map(fact => {
      const unit = fact.unit, suffix = typeof unit === 'string' && unit.trim() && unit.trim().toLowerCase() !== 'unknown' ? ' ' + unit : '';
      const value = fact.name + '=' + String(fact.value) + suffix;
      if (!value.trim() || value.length > 160) return null;
      return { value, basis: 'Bound planning fact ' + fact.id + '; role=' + fact.binding.role
        + '; profile=' + fact.binding.profile + '; tool=' + fact.scope.tool + '; unit=' + unit
        + '; original source/measurement scope retained in mandatory round facts; no inferred bottleneck.' };
    }).filter(Boolean));
  const result = [];
  while (buckets.some(bucket => bucket.length)) for (const bucket of buckets) if (bucket.length) result.push(bucket.shift());
  return result;
};

// Compilation resources are contextual observations, not a diagnosed problem.
// Keep them on the ordinary feedback route so they cannot outrank real errors
// as current-problem evidence. The catalog retains their complete bound scope.
const compilationQueryFeedback = catalog => {
  const result = [];
  for (const advisory of catalog?.advisories ?? []) {
    const observation = advisory?.observation;
    if (advisory.kind !== 'post_measure_compiled_resources' || observation?.usableForHypothesis !== true
      || observation.advisoryOnly !== true || observation.usableForOptimization !== false) continue;
    for (const kernel of (observation.loadedKernels ?? []).slice(0, 2)) {
      const values = [['compiled shared memory', kernel.shared, 'bytes'], ['reported registers', kernel.registers, ''],
        ['reported spills', kernel.spills, ''], ['compiler num_stages', kernel.bindings?.[0]?.metadata?.num_stages, '']]
        .filter(([, value]) => Number.isSafeInteger(value) && value >= 0)
        .map(([name, value, unit]) => [name, value, unit].filter(value => value !== '').join(' '));
      const text = values.join('; ');
      const basis = 'Bound post-measure compilation advisory only; candidate=' + observation.binding.candidateDigest
        + '; source=' + observation.candidateSourceDigest + '; run=' + observation.binding.runId
        + '; backendTask=' + observation.binding.taskId + '; binary=' + kernel.binarySha256
        + '; no inferred bottleneck, occupancy, formal branch or performance verdict.';
      if (text && text.length <= 1000 && basis.length <= 500) result.push({ text, basis });
    }
  }
  return result.slice(0, 2);
};

// U-only topic aliases preserve declared intent, never target or diagnostic facts.
// English aliases require complete words; embedded identifiers are not topics.
// Keep the legacy D tables and committed-history interpretation unchanged.
const UNIFIED_INTENT_TOPICS = [
  { value: 'vectorization', pattern: /(?<![a-z0-9_])(?:vectorization|vectorisation|vectorize|vectorise|vectorizing|vectorising|vectorized|vectorised)(?![a-z0-9_])|向量化/iu },
  { value: 'operator fusion', pattern: /(?<![a-z0-9_])(?:fusion|fuse|fused|fusing)(?![a-z0-9_])|融合/iu },
  { value: 'tiling', pattern: /(?<![a-z0-9_])(?:tiling|tile|tiles)(?![a-z0-9_])|分块/iu },
  { value: 'software pipelining', pattern: /(?<![a-z0-9_])(?:pipelining|pipeline|pipelines)(?![a-z0-9_])|流水线/iu },
  { value: 'cache', pattern: /(?<![a-z0-9_])(?:cache|caches|cached|caching)(?![a-z0-9_])|缓存/iu },
  { value: 'tuning', pattern: /(?<![a-z0-9_])tuning(?![a-z0-9_])|(?<!自动)调参/iu },
  { value: 'autotuning', pattern: /(?<![a-z0-9_])(?:autotune|autotuning)(?![a-z0-9_])|自动调参|自动调优/iu },
  { value: 'compiler', pattern: /(?<![a-z0-9_])(?:compiler|compilers|compile|compilation|compiling|compiled)(?![a-z0-9_])|编译/iu },
  { value: 'version', pattern: /(?<![a-z0-9_])versions?(?![a-z0-9_])|版本/iu },
  { value: 'artifact', pattern: /(?<![a-z0-9_])artifacts?(?![a-z0-9_])|产物/iu },
  { value: 'stdout', pattern: /(?<![a-z0-9_])(?:stdout|standard\s+output)(?![a-z0-9_])|标准输出/iu },
  { value: 'protocol', pattern: /(?<![a-z0-9_])protocols?(?![a-z0-9_])|协议/iu },
];
const unifiedMissionIntentFeatures = (mission) => {
  const sources = ['goal', 'title'].map(field => ({ field, text: typeof mission[field] === 'string' ? mission[field].trim() : '' }))
    .filter(source => source.text);
  const topics = [];
  for (const topic of UNIFIED_INTENT_TOPICS) {
    for (const source of sources) {
      const match = topic.pattern.exec(source.text);
      if (!match) continue;
      const leading = mission[source.field].length - mission[source.field].trimStart().length;
      topics.push({ value: topic.value, field: source.field, literal: match[0], start: leading + match.index });
      break;
    }
  }
  if (!topics.length) return [
    { value: mission.goal, basis: 'Mission.goal explicitly states this requested optimization topic; user-declared retrieval intent, not an observed bottleneck, hardware identity or capability.' },
    { value: mission.title, basis: 'Mission.title explicitly names this requested topic; user-declared retrieval intent, not an observed bottleneck, hardware identity or capability.' },
  ];
  const boundary = 'User-declared retrieval intent only; not a measured diagnosis, hardware identity or capability. ';
  const summary = sources.length === 2 ? sources.map(source => source.text.slice(0, 79)).join('\n') : sources[0].text.slice(0, 160);
  return [
    { value: topics.map(topic => /\s/u.test(topic.value)?`"${topic.value}"`:topic.value).join(' | '),
      basis: boundary + topics.map(topic => `${topic.value}:Mission.${topic.field}`
        + (topic.literal.length <= 32 ? '=' + JSON.stringify(topic.literal) : `[${topic.start}:${topic.start + topic.literal.length}]`)).join('; ') },
    { value: summary, basis: boundary + 'Original excerpts from ' + sources.map(source => 'Mission.' + source.field).join(' and ')
      + '; two present fields retain at most 79 characters each, otherwise at most 160.' },
  ];
};

// Preserve original roundFacts separately. Search only actual error prose, not
// JSON member names, artifact paths or IDs. Traversal is bounded and follows
// existing nested error containers; it does not infer a root cause.
const failureQueryProse = failure => {
  const values=[],seen=new Set();let visited=0;
  const visit=(value,depth)=>{
    if(!factObject(value) || depth>4 || visited++>=32 || seen.has(value)) return;
    seen.add(value);
    for(const key of ['code','message','reason','stderr']) {
      if(typeof value[key]==='string' && value[key].trim()) values.push(value[key]);
    }
    for(const key of ['cause','error','details','failure']) visit(value[key],depth+1);
  };
  visit(failure,0);
  return [...new Set(values)].join('\n');
};
// A query may project a declared mathematical structure, but cannot infer the
// executed algorithm from an operator name or source token. This deliberately
// recognizes one small declaration grammar, not arbitrary mathematical prose.
const declaredMatrixStructure = snapshot => {
  const semantic=snapshot.semanticContract,formula=semantic?.math?.formula;
  if(typeof formula!=='string' || !formula.trim() || formula.length>8192
    || (formula.match(/@/gu) ?? []).length!==1 || /["'`#\\]|\/\/|\/\*|\*\//u.test(formula)
    || /\b(?:not|never|avoid|example|examples|instead|unless|optional|maybe)\b|(?:不是|并非|不要|例如|示例|假设)/iu.test(formula)) return null;
  const tensorSets=[semantic.inputs,semantic.outputs,snapshot.testSpec?.correctness?.tensors?.inputs,snapshot.testSpec?.correctness?.tensors?.outputs];
  const validDimension=value=>knownDimension(value) || typeof value==='string' && /^[A-Za-z][A-Za-z0-9_]*$/u.test(value);
  if(tensorSets.some(items=>!Array.isArray(items) || !items.length || items.length>32
    || items.some(item=>!factObject(item) || typeof item.name!=='string' || !/^[A-Za-z][A-Za-z0-9_]*$/u.test(item.name)
      || !Array.isArray(item.shape) || item.shape.length>8 || !item.shape.every(validDimension))
    || new Set(items.map(item=>item.name)).size!==items.length)) return null;
  const [semanticInputs,semanticOutputs,specInputs,specOutputs]=tensorSets;
  if(new Set([...semanticInputs,...semanticOutputs].map(item=>item.name)).size!==semanticInputs.length+semanticOutputs.length) return null;
  const dimensionNames=[...new Set([...semanticInputs,...semanticOutputs].flatMap(item=>item.shape).filter(value=>typeof value==='string'))];
  const foldedDimensions=new Map();
  for(const name of dimensionNames) {
    const folded=name.toLowerCase();
    if(foldedDimensions.has(folded)) return null;
    foldedDimensions.set(folded,name);
  }
  const declared=(name,role)=>{
    const semanticItems=role==='input'?semanticInputs:semanticOutputs,specItems=role==='input'?specInputs:specOutputs;
    const tensor=semanticItems.find(item=>item.name===name),spec=specItems.find(item=>item.name===name);
    return tensor && spec && tensor.shape.length===2 && canonicalJson(tensor.shape)===canonicalJson(spec.shape)
      && concreteInputDtype(tensor.dtype) && tensor.dtype===spec.dtype
      && typeof tensor.layout==='string' && tensor.layout.length>0 && tensor.layout===spec.layout ? tensor : null;
  };
  // Output assignment must start its own mathematical statement. A prose
  // mention, conditional, composite expression or second @ is not a declaration.
  // The two optional negative precision/epilogue qualifiers do not add structure.
  const assignment=/(^|[;.\n])\s*([A-Za-z][A-Za-z0-9_]*)\s*=(?!=)\s*([A-Za-z][A-Za-z0-9_]*)\s*@\s*([A-Za-z][A-Za-z0-9_]*)(?:\s*,\s*no\s+(?:bias|TF32)(?:\s+and\s+no\s+(?:bias|TF32))?)?\s*(?=$|[;.\n])/giu;
  const matches=[...formula.matchAll(assignment)];
  if(matches.length!==1) return null;
  const match=matches[0],[,prefix,out,left,right]=match;
  if(out===left || out===right) return null;
  const output=declared(out,'output');
  if(!output || !declared(left,'input') && !declared(right,'input')) return null;
  const declarations=[...formula.matchAll(/\b([A-Za-z][A-Za-z0-9_]*)(?:\s*\[[^\]\n]*\])?\s*=(?!=)/gu)];
  if(declarations.filter(item=>item[1]===out).length!==1) return null;
  const evidence=[];
  const operand=name=>{
    const input=declared(name,'input');
    if(input) {
      if(declarations.some(item=>item[1]===name)) return null;
      evidence.push(`semanticContract.inputs[${semanticInputs.indexOf(input)}].shape=${canonicalJson(input.shape)} matches testSpec.correctness.tensors.inputs`); return input.shape;
    }
    // A declared but conflicting tensor cannot be replaced by an equation hint.
    if([...semanticInputs,...semanticOutputs,...specInputs,...specOutputs].some(item=>item.name===name)) return null;
    const definitions=[...formula.matchAll(/(^|[;.\n])\s*([A-Za-z][A-Za-z0-9_]*)\s*\[\s*([A-Za-z][A-Za-z0-9_]*)\s*,\s*([A-Za-z][A-Za-z0-9_]*)\s*\]\s*=(?!=)\s*([^;\n]+)/gu)]
      .filter(item=>item[2]===name);
    if(definitions.length!==1) return null;
    const definition=definitions[0],rhs=definition[5].trim();
    if(definition.index>=match.index || !/^[A-Za-z0-9_\s()[\],.+*/%-]+$/u.test(rhs)
      || /\b(?:if|else|when|for|not|example)\b/iu.test(rhs)) return null;
    const dims=[definition[3],definition[4]].map(index=>foldedDimensions.get(index.toLowerCase()));
    if(dims.some(value=>!value)) return null;
    // Count every assignment to this same symbol, including another rank or a
    // scalar assignment, so a later/conflicting declaration cannot be ignored.
    if(declarations.filter(item=>item[1]===name).length!==1) return null;
    evidence.push(`semanticContract.math.formula[${definition.index+definition[1].length}:${definition.index+definition[0].length}] declares ${name}[${definition[3]},${definition[4]}]; unique declared dimensions ${canonicalJson(dims)}`);
    return dims;
  };
  const leftShape=operand(left),rightShape=operand(right);
  if(!leftShape || !rightShape || leftShape[0]!==output.shape[0] || leftShape[1]!==rightShape[0] || rightShape[1]!==output.shape[1]) return null;
  const start=match.index+prefix.length,end=match.index+match[0].length;
  return {value:'matrix-multiplication',basis:`Validated frozen declaration only, not executed-source verification: semanticContract.math.formula[${start}:${end}]=${JSON.stringify(formula.slice(start,end))}; `
    +evidence.join('; ')+`; semanticContract.outputs[${semanticOutputs.indexOf(output)}].shape=${canonicalJson(output.shape)} matches testSpec.correctness.tensors.outputs.`,
    origin:'frozen-semantic.math.formula'};
};
const unifiedQueryFor = (state,mission,scope,roundId,taskState) => {
  const features=[];
  const add=(kind,value,basis,source)=>{
    const text=selectionText(value,160),why=selectionText(basis,1000);
    if(!text || !why || features.length>=16 || features.filter(item=>item.kind===kind).length>=2 || features.some(item=>item.kind===kind && item.value===text)) return;
    features.push({kind,value:text,basis:why,...source});
  };
  // Scan complete requests before bounding output; canonical topics and original
  // excerpts share the existing two slots. Without a topic, retain old raw hints.
  for(const feature of unifiedMissionIntentFeatures(mission)) add('technique',feature.value,feature.basis,
    {role:'background',origin:'mission.intent-and-display'});
  // Historical failures remain in memory, but cannot masquerade as the current
  // problem after a newer committed success. Legacy D keeps its old projection.
  for(const feature of selectionFeatures(state,mission,{includeMissionTechniques:false})) if(feature.kind!=='failure') add(feature.kind,feature.value,feature.basis,
    feature.kind==='structure'?{role:'task',origin:'mission.operator'}:undefined);
  const facts=committedFacts(state,mission),latest=facts[0] ?? null;
  const failureText=failureQueryProse(latest?.failure);
  if(failureText) add('failure',failureText,'Latest committed same-Mission error prose; classification and root cause are not inferred.');
  else if(latest?.correctness?.status==='failed') add('failure',latest.correctness.error || latest.correctness.failedCaseCategory || latest.correctness.failedCaseName,
    'Latest committed correctness failure; no older failure is promoted to current.');
  if(latest?.failure && (latest.failure.classification==='infrastructure' || isInfrastructureTestFailure(latest.failure))) {
    add('diagnostic',[latest.failure.code,latest.failure.message].filter(value=>typeof value==='string').join(' '),
      'Committed same-Mission infrastructure failure requests diagnosis; it is not an algorithm failure.');
  }
  const snapshot=mission.semanticSnapshot;
  const validSnapshot=factObject(snapshot) && !Object.hasOwn(snapshot,'snapshot') && snapshot.schemaVersion===SEMANTIC_SNAPSHOT_SCHEMA
    && snapshot.status==='frozen' && snapshot.missionId===mission.id && typeof snapshot.digest==='string'
    && /^sha256:[a-f0-9]{64}$/u.test(snapshot.digest) && semanticSnapshotIssues(snapshot,{requireFrozen:true}).length===0;
  const semantic=validSnapshot?snapshot.semanticContract:null;
  const safeTokens=value=>Array.isArray(value) && value.length<=32 && value.every(item=>typeof item==='string' && /^[a-z0-9][a-z0-9_.:@-]*$/u.test(item) && !item.includes('..'))?[...new Set(value)]:[];
  const operatorBound=typeof semantic?.operator==='string' && safeTokens([semantic.operator]).length===1
    && semantic.operator===missionScope(mission).operator;
  const declaredStructures=semantic?.structures ?? semantic?.execution?.structures;
  const structures=safeTokens(declaredStructures);
  for(const structure of structures.slice(0,2)) add('structure',structure,'Explicit structure in the validated frozen semantic contract.',{role:'task',origin:'frozen-semantic.structures'});
  if(validSnapshot && !structures.length && (declaredStructures===undefined || Array.isArray(declaredStructures) && !declaredStructures.length)
    && typeof missionScope(mission).operator==='string' && typeof semantic.operator==='string'
    && missionScope(mission).operator.trim().toLowerCase()===semantic.operator.trim().toLowerCase()) {
    const projected=declaredMatrixStructure(snapshot);
    if(projected) { structures.push(projected.value); add('structure',projected.value,projected.basis,{role:'task',origin:projected.origin}); }
  }
  const inputs=validSnapshot?snapshot.testSpec?.correctness?.tensors?.inputs:null;
  const layouts=Array.isArray(inputs) && inputs.length && inputs.every(item=>typeof item?.layout==='string' && item.layout===inputs[0].layout)
    ?safeTokens([inputs[0].layout]):safeTokens(semantic?.execution?.layouts);
  const target=state.iterationStats?.resolvedTarget;
  const bound=target?.missionId===mission.id?target:null;
  const software=Array.isArray(bound?.software) && bound.software.length<=16 && bound.software.every(item=>factObject(item)
    && typeof item.name==='string' && typeof item.version==='string')?bound.software.map(item=>({name:item.name,version:item.version})):[];
  const conditions={structures,dtypes:scope.dtype ?? [],layouts,shape:scope.shape ?? {},hardware:scope.hardware ?? [],architectures:scope.architecture ?? [],
    capabilities:safeTokens(bound?.capabilities),software,
    ...(operatorBound?{operators:[semantic.operator],semanticContractDigest:contentDigest(canonicalJson(semantic))}:{}),
    ...(validSnapshot && snapshot.testSpec?{testSpecDigest:contentDigest(canonicalJson(snapshot.testSpec))}:{})};
  const evidence=state.benchmark?.result?.experienceEvidence;
  if(validSnapshot && bound && ['complete','failed'].includes(state.benchmark?.status) && evidence?.missionId===mission.id
    && state.benchmark?.semanticBinding?.semanticDigest===snapshot.digest && conditions.hardware.includes(evidence.hardware)
    && (!conditions.architectures.length || conditions.architectures.includes(evidence.architecture))) {
    for(const key of ['environmentDigest','acceptanceDigest']) if(/^(?:sha256:)?[a-f0-9]{64}$/u.test(evidence[key] ?? '')) conditions[key]=evidence[key];
  }
  const catalog=latest?buildIterationPlanningContext({mission,roundFacts:latest,roundId}):null;
  if(catalog) {
    for(const feature of diagnosticQueryFeatures(catalog,latest)) add('diagnostic',feature.value,feature.basis);
    for(const fact of catalog.facts ?? []) {
      if(fact.kind==='benchmark_observation') add('performance',fact.name+'='+String(fact.value)+' '+(fact.unit ?? ''),
        'Bound planning fact '+fact.id+' is a benchmark observation, not a bottleneck or causal verdict.');
    }
    for(const prior of catalog.priorAttempts ?? []) if(prior.change) add('change',prior.change,'Bound prior source '+prior.sourceRunId+' / '+prior.candidateDigest+'; not proof that an identical method was ineffective.');
  }
  if(validSnapshot) for(const unknown of snapshot.unknowns ?? []) {
    const value=typeof unknown==='string'?unknown:unknown?.description ?? unknown?.reason;
    if(value) add('unresolved',value,'Unresolved item retained in the validated frozen semantic contract.');
  }
  const priorExperiments=[];
  const collection=state.iterationStats?.experienceCollection;
  const receipts=[collection?.knowledgeFeedback,...(collection?.records ?? []).map(item=>item.knowledgeFeedback)].filter(Boolean);
  for(const receipt of receipts) for(const experiment of receipt.audit?.priorExperiments ?? []) {
    if(priorExperiments.length>=20 || experiment.source?.missionId!==mission.id || !experiment.observation
      || !safeId(experiment.source?.runId) || !safeId(experiment.source?.candidateId)) continue;
    const source=state.runHistory?.find(item=>item.benchmark?.runId===experiment.source.runId && item.candidateId===experiment.source.candidateId
      && item.candidateSummary?.iterationPlanning?.knowledgeUseBinding?.actualDiffDigest===experiment.actualChangeDigest);
    if(!source || source.roundFacts?.previous?.projectId!==mission.projectId || source.roundFacts?.previous?.missionId!==mission.id)continue;
    if(!priorExperiments.some(item=>canonicalJson(item)===canonicalJson(experiment)))priorExperiments.push(structuredClone(experiment));
  }
  // A frozen semantic declaration can constrain this task, but cannot identify
  // the Workspace that will be restored after retrieval. Retain its claims for
  // audit without granting their sourceDigest authority over the current start.
  // An explicit taskState is an internal host input for this preparation only.
  const declaredTask=validSnapshot?semantic?.execution?.knowledgeTaskState:undefined;
  const hostTask=taskState===undefined?undefined:normalizeUnifiedSelectionOptions({taskState}).taskState;
  const projectedTask=hostTask!==undefined?hostTask:!factObject(declaredTask)?declaredTask:
    Object.fromEntries(Object.entries(declaredTask).filter(([key])=>!['sourceDigest','guidanceStage'].includes(key)));
  // This stage is a conservative retrieval phase hint only. A committed prior
  // round does not prove any method is implemented or authorize a source edit.
  const guidanceStage=latest?'optimization':'initial';
  if(hostTask?.guidanceStage!==undefined && hostTask.guidanceStage!==guidanceStage)
    throw fail('ROUND_EXPERIENCE_CONTEXT_CONFLICT','Explicit guidance stage conflicts with committed same-Mission round history.');
  const normalized=normalizeUnifiedSelectionOptions({purpose:'guidance',features,conditions,...(priorExperiments.length?{priorExperiments}:{}),
    taskState:{...(projectedTask ?? {}),guidanceStage,
      ...(latest ? {feedback:[
        ...(failureText ? [{text:selectionText(failureText,1000),basis:'Latest committed same-Mission failure; original classification retained, not an inferred bottleneck.'}] : []),
        ...compilationQueryFeedback(catalog),
        ...(catalog?.facts ?? [])
          .filter(fact=>['benchmark_observation','counter_observation','trace_observation','hardware_observation'].includes(fact.kind))
          .slice(0,3).map(fact=>({
            text:selectionText([fact.name,typeof fact.value==='object'?canonicalJson(fact.value):String(fact.value),fact.unit].filter(Boolean).join(' '),1000),
            basis:'Bound latest-round planning fact '+fact.id+'; an observation, not a causal conclusion.'})),
      ].slice(0,4)} : {})}});
  return {policyVersion:UNIFIED_KNOWLEDGE_POLICY_VERSION,...normalized};
};

// 显式经验条件是构造期配置，不是每轮参数：一旦确定就不能在轮内切换，也不能静默回退。
// 未知/空/null/非字符串值必须在任何有副作用操作之前同步失败。
const invalidCondition = (message) => { throw Object.assign(new TypeError(message), { code: 'EXPERIENCE_INVALID', status: 400 }); };

export const createRoundExperienceService = ({ experienceService, resolveAccess, verifyObservationEvidence, prepareObservationEvidence, readPendingCandidate, readKnowledgeSource, nowMs = Date.now, timers, timeoutMs = 3000, preflightTimeoutMs = 30000, experienceCondition, selectionPolicyVersion = WIKI_SELECTION_POLICY_VERSION } = {}) => {
  if (typeof experienceService?.retrieve !== 'function' || typeof experienceService?.recordObservation !== 'function') throw new TypeError('experienceService.retrieve and recordObservation are required');
  if (typeof resolveAccess !== 'function') throw new TypeError('resolveAccess is a required trusted synchronous authority port');
  if (typeof verifyObservationEvidence !== 'function') throw new TypeError('verifyObservationEvidence is a required trusted evidence port');
  if (typeof timers?.setTimeout !== 'function' || typeof timers?.clearTimeout !== 'function') throw new TypeError('timers.setTimeout and timers.clearTimeout are required');
  timeoutValue(timeoutMs);
  timeoutValue(preflightTimeoutMs);
  if (prepareObservationEvidence !== undefined && typeof prepareObservationEvidence !== 'function') throw new TypeError('prepareObservationEvidence must be a function');
  if(readPendingCandidate!==undefined && typeof readPendingCandidate!=='function')throw new TypeError('readPendingCandidate must be an injected function');
  if(readKnowledgeSource!==undefined && typeof readKnowledgeSource!=='function')throw new TypeError('readKnowledgeSource must be an injected read-only function');
  if (typeof nowMs !== 'function') throw new TypeError('nowMs must be a function');
  if (experienceCondition !== undefined && !EXPERIENCE_CONDITIONS.includes(experienceCondition)) {
    invalidCondition(`experienceCondition must be one of ${EXPERIENCE_CONDITIONS.join(', ')} when it is provided`);
  }
  // 显式条件必须由真正的方案 D 端口承载：旧 retrieve-only 注入无法表达条件，必须显式失败，
  // 绝不静默搜出一份看起来正常、实际未按条件过滤的经验。
  if (experienceCondition !== undefined && typeof experienceService?.retrieveWithSelection !== 'function') {
    invalidCondition('experienceService.retrieveWithSelection is required when experienceCondition is explicit');
  }
  if(![WIKI_SELECTION_POLICY_VERSION,UNIFIED_KNOWLEDGE_POLICY_VERSION].includes(selectionPolicyVersion)) invalidCondition('selectionPolicyVersion is unsupported');
  if(selectionPolicyVersion===UNIFIED_KNOWLEDGE_POLICY_VERSION && typeof experienceService?.retrieveWithSelection!=='function') invalidCondition('unified selection requires retrieveWithSelection');
  const policyVersion=selectionPolicyVersion;
  const condition = experienceCondition;
  const pending = preparingRounds;
  const accessFor = ({ state, mission }) => {
    if (!state || !mission || !safeId(mission.id) || !safeId(mission.projectId) || state.activeMissionId !== mission.id) throw fail('ROUND_EXPERIENCE_ACCESS_INVALID', 'Experience use requires the active Mission and its owning Project');
    const access = resolveAccess({ state, mission });
    if (!access || typeof access.then === 'function' || access.projectId !== mission.projectId || !Array.isArray(access.allowedProjectIds) || access.allowedProjectIds.length > 100 || access.allowedProjectIds.some((id) => !safeId(id))) throw fail('ROUND_EXPERIENCE_ACCESS_INVALID', 'Trusted project authorization is missing or does not match the Mission');
    return { projectId: access.projectId, allowedProjectIds: [...new Set(access.allowedProjectIds)] };
  };
  // Read-only public projection shared by fresh preparation and product retrieval probe.
  const buildQuery = ({state,mission,roundId,scope,taskState}) => {
    const access=accessFor({state,mission});
    if(!safeId(roundId)) throw fail('ROUND_EXPERIENCE_CONTEXT_CONFLICT','An explicit query roundId is required');
    const target=retrievalTargetFor(state,mission);
    const resolved=queryScope(state,mission,scope,target);
    if(scope===undefined) Object.assign(resolved,frozenTaskScope(mission));
    const query={...access,missionId:mission.id,roundId,scope:resolved};
    if(typeof experienceService.retrieveWithSelection==='function') {
      query.selection=policyVersion===UNIFIED_KNOWLEDGE_POLICY_VERSION?unifiedQueryFor(state,mission,resolved,roundId,taskState):selectionQueryFor(state,mission,resolved);
      if(condition!==undefined) query.selection.experienceCondition=condition;
    }
    return query;
  };
  // The ordinary read-only probe and a fresh round use this same host source
  // reader. Source text supplies lexical evidence only, never implementation or
  // hardware authority. Frozen rounds return before reading new source bytes.
  const buildQueryWithSource = async input => {
    const query=buildQuery(input);
    if(policyVersion!==UNIFIED_KNOWLEDGE_POLICY_VERSION || !readKnowledgeSource) return query;
    const snippets=await bounded('source-read',()=>readKnowledgeSource({state:input.state,mission:input.mission,roundId:input.roundId}),timeoutMs);
    if(!Array.isArray(snippets)) throw fail('ROUND_EXPERIENCE_SOURCE_INVALID','The host source reader must return source snippets.');
    const taskState=normalizeUnifiedSelectionOptions({taskState:{...(query.selection.taskState ?? {}),sourceSnippets:snippets}}).taskState;
    const observed=taskState.sourceSnippets;
    if(taskState.sourceDigest!==undefined && observed.some(item=>item.sourceDigest!==taskState.sourceDigest))
      throw fail('ROUND_EXPERIENCE_SOURCE_CONFLICT','Explicit source digest differs from source observed by the host source reader.');
    const conditions={...query.selection.conditions};
    const fileStems=observed.map(item=>item.path.replace(/#(?:chars-[0-9]+-[0-9]+|prefix)$/u,''));
    if(observed.length && fileStems.every(stem=>!stem.includes('#')) && new Set(fileStems).size===1
      && new Set(observed.map(item=>item.sourceDigest)).size===1) {
      const sourceDigest=observed[0].sourceDigest;
      if(Object.hasOwn(conditions,'sourceDigest') && conditions.sourceDigest!==sourceDigest)
        throw fail('ROUND_EXPERIENCE_SOURCE_CONFLICT','Explicit source condition differs from source observed by the host source reader.');
      taskState.sourceDigest=sourceDigest;
      conditions.sourceDigest=sourceDigest;
    }
    query.selection={...query.selection,...normalizeUnifiedSelectionOptions({purpose:query.selection.purpose,features:query.selection.features,
      conditions,taskState,
      priorExperiments:query.selection.priorExperiments,proposedExperiments:query.selection.proposedExperiments})};
    return query;
  };
  const bounded = async (stage, operation, limit, effectUnknown = false, parentSignal) => {
    timeoutValue(limit);
    const controller = new AbortController();
    let timer;
    let rejectDeadline;
    const abort = (error) => { if (!controller.signal.aborted) { controller.abort(error); rejectDeadline(error); } };
    const onParentAbort = () => abort(parentSignal.reason || fail('ROUND_EXPERIENCE_ABORTED', 'Round experience operation was cancelled'));
    const deadline = new Promise((_, reject) => {
      rejectDeadline = reject;
      timer = timers.setTimeout(() => {
        const error = Object.assign(fail('ROUND_EXPERIENCE_TIMEOUT', `Round experience ${stage} exceeded its deadline`, { stage, effectUnknown }), { status: 504 });
        abort(error);
      }, limit);
    });
    if (parentSignal?.aborted) onParentAbort();
    else parentSignal?.addEventListener('abort', onParentAbort, { once: true });
    try {
      return await Promise.race([Promise.resolve().then(() => {
        if (controller.signal.aborted) throw controller.signal.reason;
        return operation(controller.signal);
      }), deadline]);
    } finally { timers.clearTimeout(timer); parentSignal?.removeEventListener('abort', onParentAbort); }
  };
  const preflightCollection = async ({ state, mission }) => {
    accessFor({ state, mission });
    if (mission.executionMode === 'generate-only') return { status: 'skipped', code: 'ROUND_EXPERIENCE_GENERATE_ONLY' };
    const observation = state.benchmark?.result?.experienceEvidence;
    if (!prepareObservationEvidence || !['complete', 'failed', 'cancelled'].includes(state.benchmark?.status)
      || observation?.executionMode !== 'gpu') return { status: 'skipped' };
    const remaining = (currentTime = nowMs()) => {
      // Collection observes a received test; it must not admit or reopen a round.
      // A completed test clock can outlive its original deadline for this bounded
      // read-only check, while the original Mission clock remains authoritative.
      const budget = inspectRoundBudget(state, { nowMs: currentTime });
      if (budget.status === 'invalid') throw fail(budget.code, budget.reason);
      if (budget.expired || state.iterationStats?.roundBudget?.status === 'expired') {
        throw fail('ROUND_BUDGET_EXCEEDED', 'Expired round evidence cannot start environment preflight');
      }
      const missionRemaining = remainingMissionBudgetMs(state, { nowMs: currentTime });
      if (!Number.isFinite(missionRemaining) || missionRemaining <= 0) {
        throw fail('ROUND_EXPERIENCE_BUDGET_EXCEEDED', 'Mission budget cannot admit environment preflight');
      }
      return Math.min(preflightTimeoutMs, budget.status === 'active' ? budget.remainingMs : Infinity, missionRemaining);
    };
    const startedAt = nowMs();
    const limit = remaining(startedAt);
    const deadlineMs = startedAt + limit;
    const deadline = new Date(deadlineMs).toISOString();
    await bounded('preflight', (signal) => prepareObservationEvidence({ state, mission, observation, signal, deadline }), limit, false);
    remaining(); // A late read-only result cannot authorize a new Agent.
    if (nowMs() >= deadlineMs) throw Object.assign(fail('ROUND_EXPERIENCE_TIMEOUT', 'Round experience preflight exceeded its deadline',
      { stage: 'preflight', effectUnknown: false }), { status: 504 });
    return { status: 'ready' };
  };
  const prepare = async ({ state, mission, roundId, scope, taskState, timeoutMs: limit = timeoutMs }) => {
    const access = accessFor({ state, mission });
    if (!safeId(roundId)) throw fail('ROUND_EXPERIENCE_CONTEXT_CONFLICT', 'An explicit admitted roundId is required');
    if (state.iterationStats?.roundBudget && state.iterationStats.roundBudget.roundId !== roundId) throw fail('ROUND_EXPERIENCE_CONTEXT_CONFLICT', 'Experience roundId must match the admitted round budget');
    const existing = state.iterationStats?.roundExperience;
    let retrievalTarget, resolvedScope;
    try {
      retrievalTarget = retrievalTargetFor(state, mission);
      resolvedScope = queryScope(state, mission, scope, retrievalTarget);
      if (scope === undefined) Object.assign(resolvedScope, existing?.roundId === roundId
        ? { dtype: existing.scope?.dtype ?? [], shape: existing.scope?.shape ?? {} }
        : frozenTaskScope(mission));
    } catch (error) {
      if (state.activeMissionId === mission.id) state.iterationStats = { ...(state.iterationStats || {}),
        roundExperienceStatus: { status: 'failed', projectId: access.projectId, missionId: mission.id, roundId,
          error: { code: error.code || 'ROUND_EXPERIENCE_FAILED', message: error.message } } };
      throw error;
    }
    // 与 resolvedScope 同一时刻判定：冻结的 scope 与标注的来源必须描述同一次读取。
    const targetBasis = scope !== undefined && retrievalTarget.basis === 'declared' ? 'explicit-scope' : retrievalTarget.basis;
    const targetAttribution = { targetBasis,
      target: { hardware: targetValues(resolvedScope.hardware), architecture: targetValues(resolvedScope.architecture) },
      capabilityCatalog: targetCapabilityCatalogSnapshot(),
      ...(retrievalTarget.profile ? { targetProfile: retrievalTarget.profile } : {}),
      ...(!targetValues(resolvedScope.architecture).length ? { reasonCode: 'ROUND_EXPERIENCE_TARGET_UNRESOLVED' } : {}) };
    const expected = { ...access, missionId: mission.id, roundId, scope: resolvedScope };
    const identity = { projectId: access.projectId, missionId: mission.id, roundId };
    if (existing?.roundId === roundId) {
      if(taskState!==undefined && canonicalJson(normalizeUnifiedSelectionOptions({taskState}).taskState)!==canonicalJson(existing.selectionTaskState ?? null))
        throw fail('ROUND_EXPERIENCE_CONTEXT_CONFLICT','Task state cannot change inside a frozen round');
      if (existing.projectId !== access.projectId || existing.missionId !== mission.id) throw fail('ROUND_EXPERIENCE_CONTEXT_CONFLICT', 'A round context cannot change owning Project or Mission');
      // A first test may resolve a previously unknown architecture during repair.
      // Reuse the original retrieval without adding records or relabelling its
      // scope. Explicit scope changes and changes to known dimensions stay strict.
      const reuseScope = { ...resolvedScope };
      if (scope === undefined && !existing.scope?.architecture?.length
        && boundTargetFor(state, mission)?.architecture.length) delete reuseScope.architecture;
      const existingSelection = state.iterationStats?.roundExperienceSelection;
      // An immutable Mission profile cannot be silently added/replaced during a
      // frozen round, even if the resulting scope would happen to be identical.
      const frozenProfile = existingSelection?.targetAttribution?.targetProfile ?? null;
      if (canonicalJson(frozenProfile) !== canonicalJson(retrievalTarget.profile)) throw fail('ROUND_EXPERIENCE_CONTEXT_CONFLICT', '本轮目标配置已冻结；不能在修复或恢复时替换其来源。');
      const frozen = validateExperienceContext(existing, { ...expected, scope: reuseScope });
      const frozenSelection = existingSelection && existingSelection.roundId === roundId && existingSelection.missionId === mission.id
        && existingSelection.projectId === access.projectId && existingSelection.contextId === frozen.contextId ? existingSelection : null;
      // 同轮冻结同时冻结条件：配置的显式条件必须与冻结审计里记录的条件完全一致。冻结审计缺条件
      // （旧清单、context-derived 清单或已被换掉的清单）与条件不同一样是冲突，绝不静默重选、
      // 也不给旧清单补写一个它从未使用过的条件。
      if (frozenSelection?.experienceCondition !== condition) throw fail('ROUND_EXPERIENCE_CONTEXT_CONFLICT', 'A frozen round experience condition cannot be added, changed or dropped within the same round');
      const frozenPolicy=frozenSelection?.policyVersion ?? WIKI_SELECTION_POLICY_VERSION;
      if((policyVersion===UNIFIED_KNOWLEDGE_POLICY_VERSION || frozenPolicy===UNIFIED_KNOWLEDGE_POLICY_VERSION) && frozenPolicy!==policyVersion) throw fail('ROUND_EXPERIENCE_CONTEXT_CONFLICT','A frozen round selection policy cannot change');
      if (!frozenSelection) {
        state.iterationStats = { ...state.iterationStats, roundExperienceSelection: contextDerivedSelection(frozen, identity) };
      } else {
        auditSelection(frozenSelection, frozen, identity);
      }
      return frozen;
    }
    const inflight = pending.get(state);
    const queryTask=policyVersion===UNIFIED_KNOWLEDGE_POLICY_VERSION
      ?await buildQueryWithSource({state,mission,roundId,scope:resolvedScope,taskState}):null;
    if (inflight) {
      if (inflight.roundId !== roundId) throw fail('ROUND_EXPERIENCE_CONTEXT_CONFLICT', 'Another round is still retrieving its experience context');
      // 模块级 pending 按 state 共享，可能被不同条件的 service 实例共用：同轮去重只对同一冻结
      // 条件成立，复用前必须严格比对，否则会把另一条件的冻结 context 静默当成本轮结果。
      if (inflight.condition !== condition) throw fail('ROUND_EXPERIENCE_CONTEXT_CONFLICT', 'A concurrent retrieval of this round uses a different experience condition');
      if(inflight.policyVersion!==policyVersion) throw fail('ROUND_EXPERIENCE_CONTEXT_CONFLICT','A concurrent retrieval uses a different selection policy');
      if(canonicalJson(inflight.taskState ?? null)!==canonicalJson(queryTask?.selection?.taskState ?? null))
        throw fail('ROUND_EXPERIENCE_CONTEXT_CONFLICT','A concurrent retrieval uses a different task state');
      return validateExperienceContext(await inflight.promise, expected, { fresh: true });
    }
    state.iterationStats = { ...(state.iterationStats || {}), roundExperienceStatus: { status: 'preparing', projectId: access.projectId, missionId: mission.id, roundId, ...targetAttribution } };
    const claim = { roundId, condition, policyVersion, taskState:queryTask?.selection?.taskState, promise: null };
    const operation = (async () => {
      try {
        const query = policyVersion===UNIFIED_KNOWLEDGE_POLICY_VERSION
          ? queryTask : { ...access, missionId: mission.id, roundId, scope: resolvedScope };
        // Original D/retrieve-only query bytes remain unchanged.
        if (policyVersion!==UNIFIED_KNOWLEDGE_POLICY_VERSION && typeof experienceService.retrieveWithSelection === 'function') {
          query.selection = selectionQueryFor(state, mission, resolvedScope);
          if (condition !== undefined) query.selection.experienceCondition = condition;
        }
        // 一次仓库读取同时取得冻结内容和选注清单；旧 retrieve-only 注入按原端口运行。
        const retrieved = await bounded('retrieve', async (signal) => {
          if (typeof experienceService.retrieveWithSelection === 'function') {
            const audited = await experienceService.retrieveWithSelection(query, { signal });
            if (!audited?.selection) throw fail('ROUND_EXPERIENCE_SELECTION_CONFLICT', 'Audited retrieval returned no selection');
            return { context: audited.context, rawSelection: audited.selection };
          }
          return { context: await experienceService.retrieve(query, { signal }), rawSelection: null };
        }, limit);
        const context = retrieved.context;
        validateExperienceContext(context, expected, { fresh: true });
        if (state.activeMissionId !== mission.id || (state.iterationStats.roundBudget && state.iterationStats.roundBudget.roundId !== roundId)) throw fail('ROUND_EXPERIENCE_CONTEXT_CONFLICT', 'Mission or round changed while experience retrieval was pending');
        const selection = { ...auditSelection(retrieved.rawSelection, context, identity), targetAttribution: structuredClone(targetAttribution) };
        // fresh 检索与同轮复用一样冻结条件：返回审计里的条件必须严格等于构造期配置。清单漏条件
        // 或条件不同，都在写 ready/context 之前拒绝，绝不落盘一份与配置不符、看起来正常的冻结
        // 上下文。省略模式（undefined）保持兼容：清单本来就不带该字段时严格相等成立。
        if (selection.experienceCondition !== condition) throw fail('ROUND_EXPERIENCE_SELECTION_CONFLICT', 'Audited retrieval did not apply the configured experience condition');
        if(policyVersion===UNIFIED_KNOWLEDGE_POLICY_VERSION && selection.policyVersion!==policyVersion) throw fail('ROUND_EXPERIENCE_SELECTION_CONFLICT','Audited retrieval did not use the configured unified policy');
        state.iterationStats = {
          ...state.iterationStats,
          roundExperience: context,
          roundExperienceSelection: selection,
          roundExperienceStatus: { status: 'ready', projectId: access.projectId, missionId: mission.id, roundId, contextId: context.contextId, repositoryRevision: context.repositoryRevision, ...targetAttribution },
        };
        return context;
      } catch (error) {
        if (state.activeMissionId === mission.id && state.iterationStats?.roundExperienceStatus?.roundId === roundId) {
          const failedStats = { ...(state.iterationStats || {}) };
          if (failedStats.roundExperienceSelection?.roundId === roundId) delete failedStats.roundExperienceSelection;
          failedStats.roundExperienceStatus = { status: 'failed', projectId: access.projectId, missionId: mission.id, roundId, ...targetAttribution, error: { code: error.code || 'ROUND_EXPERIENCE_FAILED', message: error.message } };
          state.iterationStats = failedStats;
        }
        throw error;
      } finally { if (pending.get(state) === claim) pending.delete(state); }
    })();
    claim.promise = operation;
    pending.set(state, claim);
    return operation;
  };
  const prepareKnowledgeFeedback = ({state,mission,evidence,proof,input,originalCandidate=null}) => {
    const candidate=originalCandidate ?? (state.candidateEvaluations ?? []).find(item=>item.id===evidence.candidateId
      && item.patchDigest?.replace(/^sha256:/u,'')===evidence.patchDigest);
    const plan=normalizeIterationPlan(candidate?.iterationPlan), admission=candidate?.iterationPlanning;
    // Absent legacy adoption fields remain absent; no historical feedback is guessed.
    if(!plan || !Object.hasOwn(plan,'knowledgeUse')) {
      if(!candidate && state.agent?.planningContext?.knowledgeCatalog) return {templates:[],gaps:['knowledge-original-candidate-unavailable'],
        audit:{recalled:[],injected:[],planned:[],applied:[],actualUse:'unknown',resultUsable:'unknown',attribution:'inconclusive',priorExperiments:[]}};
      return null;
    }
    const output={templates:[],gaps:[],audit:{recalled:[],injected:[],planned:[],applied:[],actualUse:'unknown',resultUsable:'unknown',attribution:'inconclusive',priorExperiments:[]}};
    const gap=code=>{if(!output.gaps.includes(code))output.gaps.push(code);};
    const useBinding=admission?.knowledgeUseBinding, context=state.agent?.planningContext;
    const hostPlanBound=admission?.status==='validated' && useBinding
      && useBinding.planDigest===contentDigest(canonicalJson(plan))
      && useBinding.candidateDigest===candidate.patchDigest && useBinding.sourceRunId===candidate.sourceRunId
      && useBinding.sourceSetDigest===candidate.sourceObservation?.sourceSetDigest
      && sourceObservationMatches(candidate.sourceObservation,{mission,candidateDigest:candidate.patchDigest,sourceRunId:candidate.sourceRunId})
      && context?.runId===candidate.sourceRunId && context.missionId===mission.id && context.projectId===mission.projectId
      && context.knowledgeCatalog?.contextId===useBinding.contextId && Array.isArray(context.knowledgeCatalog.items) && context.roundId===useBinding.roundId
      && contentDigest(canonicalJson(Object.fromEntries(Object.entries(context).filter(([key])=>key!=='catalogDigest'))))===context.catalogDigest;
    if(!hostPlanBound) {gap('knowledge-original-plan-proof-unavailable');return output;}
    output.audit.recalled=context.knowledgeCatalog.items.map(({id,version})=>({id,version}));
    output.audit.injected=structuredClone(output.audit.recalled);
    // Preserve a host-bound declaration separately from proof of source adoption.
    // Old empty knowledgeUse arrays remain unknown; never backfill a refusal.
    if(Object.hasOwn(plan,'knowledgeNotUsed') || context.knowledgeCatalog.dispositionRequired===true) {
      const key=ref=>canonicalJson({id:ref.id,version:ref.version});
      const allowed=new Set(output.audit.recalled.map(key)), seen=new Set();
      const declarations=[...plan.knowledgeUse.map(use=>use.knowledge),...(plan.knowledgeNotUsed ?? []).map(item=>item.knowledge)];
      const valid=declarations.every(ref=>{const id=key(ref);if(!allowed.has(id)||seen.has(id))return false;seen.add(id);return true;});
      const complete=valid && seen.size===allowed.size;
      if(!valid || (context.knowledgeCatalog.dispositionRequired===true && !complete)) {
        gap('knowledge-disposition-proof-unavailable');return output;
      }
      output.audit.declaredNotUsed=structuredClone(plan.knowledgeNotUsed ?? []);
      output.audit.declarationStatus=complete ? (plan.knowledgeUse.length ? 'complete' : 'declared-not-used') : 'partial';
    }
    const originalSpec=proof.scopeSource?.acceptance?.testSpecDigest;
    if(!/^sha256:[a-f0-9]{64}$/u.test(originalSpec ?? '') || !safeId(useBinding.roundId)) {
      gap('knowledge-original-spec-or-round-unavailable');return output;
    }
    if(typeof experienceService.recordVerifiedAnnotation!=='function' || typeof experienceService.inspectVerifiedAnnotation!=='function') {
      gap('knowledge-application-writer-unavailable');return output;
    }
    const baseBindings={missionId:mission.id,roundId:useBinding.roundId,planDigest:useBinding.planDigest,
      testSpecDigest:originalSpec,environmentDigest:evidence.environmentDigest,candidateId:evidence.candidateId,
      candidateDigest:evidence.patchDigest,acceptanceDigest:evidence.acceptanceDigest};
    const witness=candidate.workspaceDiffWitness;
    const mappedDiff=witness?.authority==='host-workspace-manifest' && witness.schemaVersion==='operator-studio.workspace-diff/v1'
      && witness.rawDiffDigest===candidate.patchDigest && witness.actualDiffDigest===useBinding.actualDiffDigest
      && /^sha256:[a-f0-9]{64}$/u.test(witness.actualDiffDigest ?? '') && Number.isSafeInteger(witness.diffBytes) && witness.diffBytes>0
      && canonicalJson(witness.changedFiles)===canonicalJson(String(candidate.files).split(',').map(file=>file.trim()));
    const add=(key,feedback,content)=>output.templates.push({key,input:{projectId:mission.projectId,visibility:'project',
      title:'Knowledge '+feedback.type+': '+key,content,scope:structuredClone(input.scope),author:'Operator Studio execution verifier',confidence:'medium',
      feedback:{schemaVersion:KNOWLEDGE_FEEDBACK_SCHEMA_VERSION,...feedback,bindings:{...baseBindings,...feedback.bindings}}}});
    const applied=[];
    const sourceEdit=admission.controlledExperiment || (admission.sourceEdit?.authority==='source_reconstruction_only'
      && ['initial','repair'].includes(admission.sourceEdit.mode)
      && admission.sourceEdit.mode===context.experimentStart?.mode
      && admission.sourceEdit.parentPatchDigest===context.experimentStart?.patchDigest
      && admission.sourceEdit.controls?.length>0 && admission.sourceEdit.controls.every(item=>item.sourceControl==='exact_bytes')
      ? admission.sourceEdit : null);
    for(const [useIndex,use] of plan.knowledgeUse.entries()) {
      if(!context.knowledgeCatalog.items.some(item=>item.id===use.knowledge.id && item.version===use.knowledge.version)) {
        gap('knowledge-reference-not-in-original-context');continue;
      }
      output.audit.planned.push(structuredClone(use.knowledge));
      add('planned:'+use.knowledge.id,{type:'usage',knowledge:[use.knowledge],stage:'planned',reason:'Structured action bound to the original plan and injected exact knowledge version.'},
        canonicalJson({action:use.action,factor:use.singleVariableIntent.factor,parametersDigest:contentDigest(canonicalJson(use.singleVariableIntent.parameters)),expectedObservation:use.expectedObservation,failureCondition:use.failureCondition,implementation:use.implementation}));
      const observed=(admission.knowledgeUse ?? []).find(item=>item.knowledge?.id===use.knowledge.id && item.knowledge.version===use.knowledge.version);
      const application=observed?.sourceApplication, range=use.implementation.sourceRange;
      const rangeProof=Array.isArray(witness?.sourceRanges)?witness.sourceRanges.filter(item=>item.useIndex===useIndex):[];
      const file=plan.changeScope[use.implementation.changeScopeIndex]?.file;
      const sourceRangeMapped=application?.authority==='host_diff_source_range' && range
        && ['initial','repair'].includes(context.experimentStart?.mode)
        && context.experimentStart.patchDigest===contentDigest('') && application.parentPatchDigest===context.experimentStart.patchDigest
        && sourceObservationMatches(context.experimentStart.sourceObservation,{mission,candidateDigest:application.parentPatchDigest,sourceRunId:candidate.sourceRunId})
        && application.candidatePatchDigest===candidate.patchDigest && application.actualDiffDigest===witness?.actualDiffDigest
        && application.sourceSetDigest===candidate.sourceObservation.sourceSetDigest && application.file===file
        && application.sourceDigest===candidate.sourceObservation.files.find(item=>item.path===file)?.sourceDigest
        && application.startLine===range.startLine && application.endLine===range.endLine
        && rangeProof.length===1 && rangeProof[0].status==='observed' && rangeProof[0].file===file
        && rangeProof[0].startLine===range.startLine && rangeProof[0].endLine===range.endLine
        && rangeProof[0].rangeDigest===application.rangeDigest && rangeProof[0].changedLines===application.changedLines
        && /^sha256:[a-f0-9]{64}$/u.test(application.rangeDigest ?? '') && Number.isSafeInteger(application.changedLines) && application.changedLines>0;
      if(mappedDiff && observed?.stage==='applied' && observed.sourceEditMapped===true
        && (sourceEdit?.candidatePatchDigest===candidate.patchDigest && sourceEdit.file===file || sourceRangeMapped)) {
        applied.push({use,observed});output.audit.applied.push(structuredClone(use.knowledge));
        if(sourceRangeMapped)output.audit.sourceMappingScope='agent-associated-changed-range-not-semantic-adoption';
        add('applied:'+use.knowledge.id,{type:'usage',knowledge:[use.knowledge],stage:'applied',reason:sourceRangeMapped
          ?'Original host Diff and source observation prove changes in the Agent-associated range; semantic adoption, branch execution and causal effect remain unknown.'
          :'Original host Diff and source-control reconstruction match the declared source edit; causal effect is unknown.',bindings:{actualDiffDigest:witness.actualDiffDigest}},
          canonicalJson({action:use.action,...(sourceRangeMapped?{sourceApplication:application}:{sourceEdit}),parameterIdentity:observed.parameterIdentity,
            limitation:sourceRangeMapped?'Applied range mapping is not proof of semantic adoption, executed branch or method causality.':'Applied source mapping is not proof of executed branch or method causality.'}));
      } else gap('knowledge-actual-source-adoption-unproven');
    }
    if(!applied.length) return output;
    output.audit.actualUse='source-mapped';
    const result=state.benchmark?.result;
    const rawResultBound=proof.resultSource && safeId(state.benchmark?.testTaskId) && factObject(result)
      && proof.resultSource.taskId===state.benchmark.testTaskId && proof.resultSource.resultDigest===contentDigest(canonicalJson(result));
    const facts={correctness:'unknown',performance:'unknown',stability:'unknown',infrastructure:'unknown'};
    let control='unknown',comparisons=[],decision=state.benchmark?.evidenceDecision;
    if(rawResultBound) {
      const expected=buildExpectedDiagnosticBinding(state), binding=decision?.binding;
      const hostDecisionBound=expected.conflict!==true && binding && ['missionId','candidateId','candidateDigest','sourceRunId','runId','taskId','semanticDigest']
        .every(key=>expected[key] && binding[key]===expected[key]);
      const failure=result?.error;
      facts.infrastructure=failure && isInfrastructureTestFailure(failure)?'failed':['complete','failed'].includes(state.benchmark.status)?'ok':'unknown';
      if(facts.infrastructure==='failed')gap('knowledge-infrastructure-failure-not-algorithm-failure');
      else if(hostDecisionBound && decision.correctness?.passed===true && result?.correctness?.passed===true)facts.correctness='passed';
      else if(result?.correctness?.passed===false && failure?.role==='candidate'
        && ['OPERATOR_CORRECTNESS_MISMATCH','OPERATOR_CANDIDATE_EXCEPTION'].includes(failure.code))facts.correctness='failed';
      const rows=Array.isArray(result?.benchmark)?result.benchmark:[], required=proof.scopeSource.testSpec?.benchmark?.requiredProfiles ?? [];
      const profilesComplete=required.length>0 && rows.length===required.length && required.every(profile=>rows.filter(row=>row.profile===profile).length===1);
      if(profilesComplete) {
        const originalSource=candidate.sourceObservation.files?.find(file=>file.path==='run.py');
        comparisons=rows.map(row=>benchmarkComparisonFor(row,{requirePairing:true,purpose:state.benchmark.purpose || 'candidate',
          expectedBinding:expected,candidateSourceDigest:originalSource?.sourceDigest,expectedMatrix:state.benchmark.matrix,
          semanticSnapshot:mission.semanticSnapshot,semanticBinding:state.benchmark.semanticBinding,actualSemanticBinding:result.semanticBinding,
          measurementBinding:result.measurementBinding,runId:state.benchmark.runId,executionPackage:state.benchmark.executionPackage,
          actualExecutionPackage:result.executionPackage,testSpecDigest:originalSpec,frozenTestSpecDigest:mission.semanticSnapshot?.testSpec?contentDigest(canonicalJson(mission.semanticSnapshot.testSpec)):null}));
        facts.stability=rows.some(row=>row.settled===false || row.referenceMeasurement?.settled===false)?'unstable'
          :comparisons.every(item=>item.usable===true && item.method==='interleaved-abba')?'stable':'unknown';
        const primary=proof.scopeSource.testSpec?.benchmark?.primaryProfile;
        const compared=comparisons.find(item=>item.profile===primary);
        const direction=compared && benchmarkDirectionFor(compared,1,{minimizesMetric:!String(mission.metric || '').toLowerCase().includes('throughput')});
        if(facts.infrastructure==='ok' && facts.stability==='stable') {
          if(direction?.status==='satisfied')facts.performance='improved';
          else if(direction?.status==='not_satisfied')facts.performance=compared.orderObservations.forwardCandidateOverReference===1
            && compared.orderObservations.reverseCandidateOverReference===1?'unchanged':'regressed';
        }
        const parent=admission.controlledExperiment?.measuredParent;
        if(parent?.status==='measured') {
          const checked=selectMeasuredCandidateParent({state,mission,binding:parent.binding});
          if(checked.status==='selected' && comparisons.length && comparisons.every(item=>item.usable && checked.comparisons.some(previous=>
            ['referenceDigest','environmentDigest','acceptanceDigest','testSpecDigest','profile','environment','unit','metric'].every(key=>item[key] && item[key]===previous[key]))))control='matched';
          else gap('knowledge-qualified-control-unavailable');
        } else gap('knowledge-qualified-control-unavailable');
      } else gap('knowledge-complete-comparison-unavailable');
      output.audit.resultUsable=facts.correctness!=='unknown' && facts.performance!=='unknown' && facts.stability==='stable'?'usable':'unknown';
    } else gap('knowledge-complete-result-proof-unavailable');
    const refs=applied.map(item=>item.use.knowledge);
    const reason=refs.length>1?'Multiple knowledge actions share one experiment; the full outcome is not assigned to each method.'
      :'Host source mapping does not establish semantic single-variable causality; original conditions and measured facts are retained separately.';
    add('effect',{type:'effect',knowledge:refs,bindings:{actualDiffDigest:witness.actualDiffDigest},facts,
      attribution:{conclusion:'inconclusive',control,changeIsolation:'unknown',reason}},
      canonicalJson({facts,comparisonReference:'original frozen paired oracle/reference; not causal attribution',reason}));
    if(facts.stability!=='stable')gap('knowledge-measurement-stability-unconfirmed');
    // A complete identity may inform the next query; it cannot by itself assert
    // that a method was ineffective or infer proposed future edits.
    for(const {use,observed} of applied) if(observed.parameterIdentity==='bound') {
      const scope=input.scope;
      const conditions={structures:[],dtypes:scope.dtype ?? [],layouts:[],shape:scope.shape ?? {},hardware:scope.hardware ?? [],
        architectures:scope.architecture ?? [],capabilities:[],software:[],testSpecDigest:originalSpec,
        environmentDigest:evidence.environmentDigest,acceptanceDigest:evidence.acceptanceDigest};
      output.audit.priorExperiments.push({method:use.knowledge,actualChangeDigest:witness.actualDiffDigest,
        parameters:use.singleVariableIntent.parameters,conditions,source:{missionId:mission.id,runId:evidence.runId,candidateId:evidence.candidateId},
        completion:'completed',measurement:output.audit.resultUsable==='usable'?'valid':'invalid',stability:facts.stability,
        infrastructure:facts.infrastructure,outcome:facts.performance});
    }
    if(output.templates.length>15 || Buffer.byteLength(canonicalJson(output))>64*1024) throw fail('ROUND_EXPERIENCE_LIMIT_EXCEEDED','Frozen knowledge feedback exceeds its bounded journal template budget.');
    return output;
  };
  // Reuse only a host-frozen immutable source. A removed active Candidate is
  // not reconstructed from Agent prose, current Workspace bytes or feedback IDs.
  const readOriginalCandidate = async ({state,mission,evidence,proof,signal,originalCandidate}) => {
    if(originalCandidate!==null || !state.agent?.planningContext?.knowledgeCatalog
      || (state.candidateEvaluations ?? []).some(item=>item.id===evidence.candidateId
        && typeof item.patchDigest==='string' && item.patchDigest.replace(/^sha256:/u,'')===evidence.patchDigest)
      || typeof readPendingCandidate!=='function')return originalCandidate;
    const context=state.agent.planningContext, acceptance=proof.scopeSource?.acceptance;
    if(!acceptance || !/^sha256:[a-f0-9]{64}$/u.test(acceptance.testSpecDigest ?? '')
      || !/^sha256:[a-f0-9]{64}$/u.test(acceptance.semanticDigest ?? ''))return null;
    const references=[state.iterationStats?.pendingValidation,state.benchmark?.automaticFrozenCandidate].filter(reference=>
      factObject(reference) && reference.missionId===mission.id && reference.candidateId===evidence.candidateId
      && typeof reference.patchDigest==='string' && reference.patchDigest.replace(/^sha256:/u,'')===evidence.patchDigest);
    if(!references.length)return null;
    const conflict=()=>{throw fail('ROUND_EXPERIENCE_ORIGINAL_CANDIDATE_CONFLICT','Original frozen source differs from the verified observation, catalog or task specification.');};
    const expectedRun=state.benchmark?.candidate?.sourceRunId;
    if(!safeId(context.runId) || !safeId(context.roundId) || context.missionId!==mission.id || context.projectId!==mission.projectId
      || expectedRun!==context.runId || context.semanticDigest!==acceptance.semanticDigest)conflict();
    for(const reference of references)if(reference.schemaVersion!=='operator-studio.pending-candidate/v1'
      || !/^sha256:[a-f0-9]{64}$/u.test(reference.manifestDigest ?? '') || reference.sourceRunId!==context.runId
      || reference.roundId!==context.roundId || reference.semanticDigest!==acceptance.semanticDigest
      || reference.testSpecDigest!==acceptance.testSpecDigest)conflict();
    if(references.some(reference=>reference.manifestDigest!==references[0].manifestDigest))conflict();
    if(signal.aborted)throw signal.reason;
    const reference=structuredClone(references[0]);
    const bundle=await readPendingCandidate(reference);
    if(signal.aborted)throw signal.reason;
    const manifest=bundle?.manifest, candidate=manifest?.candidate;
    if(!factObject(manifest) || !factObject(candidate) || bundle.manifestDigest!==reference.manifestDigest
      || manifest.missionId!==mission.id || manifest.mission?.id!==mission.id || manifest.candidateId!==evidence.candidateId
      || manifest.patchDigest!==reference.patchDigest || manifest.sourceRunId!==context.runId || manifest.roundId!==context.roundId
      || candidate.id!==manifest.candidateId || candidate.patchDigest!==manifest.patchDigest || candidate.sourceRunId!==manifest.sourceRunId
      || manifest.semanticDigest!==acceptance.semanticDigest || manifest.testSpecDigest!==acceptance.testSpecDigest
      || !factObject(manifest.testSpec) || contentDigest(canonicalJson(manifest.testSpec))!==acceptance.testSpecDigest
      || canonicalJson(manifest.testSpec)!==canonicalJson(proof.scopeSource.testSpec))conflict();
    return structuredClone(candidate);
  };
  const prepareRecord = async ({ state, mission, observation, signal, originalCandidate = null }) => {
    const access = accessFor({ state, mission });
    const raw = observation?.evidence;
    const missing = requiredEvidence.filter((key) => raw?.[key] == null || raw[key] === '');
    if (missing.length) return { status: 'skipped', code: 'EXPERIENCE_BINDING_MISSING', missing };
    const evidence = canonicalEvidence(raw);
    if (evidence.missionId !== mission.id) throw fail('ROUND_EXPERIENCE_EVIDENCE_CONFLICT', 'Execution evidence belongs to a different Mission');
    const proof = await verifyObservationEvidence({ state, mission, observation: { evidence, evidenceRefs: observation.evidenceRefs ?? [] }, signal });
    if (proof?.verified !== true) return { status: 'skipped', code: typeof proof?.code === 'string' ? proof.code : 'EXPERIENCE_EVIDENCE_UNVERIFIED' };
    if (signal.aborted) throw signal.reason;
    const verifiedEvidence = canonicalEvidence(proof.evidence);
    if (JSON.stringify(verifiedEvidence) !== JSON.stringify(evidence)) throw fail('ROUND_EXPERIENCE_EVIDENCE_CONFLICT', 'Verification receipt does not match the complete execution binding');
    if (proof.summary != null && typeof proof.summary !== 'string') throw fail('ROUND_EXPERIENCE_EVIDENCE_CONFLICT', 'Verified observation summary must be text');
    // Only the trusted package receipt supplies original task conditions. The
    // current Mission/query is never a source for a historical measurement.
    const projectedScope = observationTaskScope(proof, evidence);
    const taskScope = completeTaskScope(projectedScope) ? projectedScope : {};
    const content = [
      `Bound execution ${evidence.operation}: ${evidence.outcome}; hardware=${evidence.hardware}; mode=${evidence.executionMode}.`,
      `Mission=${evidence.missionId}; Candidate=${evidence.candidateId}; run=${evidence.runId}.`,
      proof.summary || '',
    ].filter(Boolean).join('\n');
    // 查询目标与实际执行目标冲突时保留实际证据并留下可审计 mismatch，绝不把证据改成预期值。
    const profile = normalizeMissionTargetProfile(mission.targetProfile, mission.hardware);
    const declaredArchitecture = profile ? [profile.architecture] : targetValues(mission.architecture);
    const declaredHardware = targetValues(mission.hardware).filter((item) => !isBackendTargetName(item));
    const bound = boundTargetFor(state, mission) || (declaredHardware.length || declaredArchitecture.length ? { hardware: declaredHardware, architecture: declaredArchitecture } : null);
    const mismatch = bound ? targetMismatch(bound, evidence) : null;
    if (mismatch) {
      state.iterationStats = {
        ...(state.iterationStats || {}),
        resolvedTargetMismatch: {
          missionId: mission.id, operation: evidence.operation, runId: evidence.runId,
          detectedAt: state.benchmark?.completedAt || new Date().toISOString(), issues: mismatch,
        },
      };
    }
    const prepared = { status: 'ready', input: {
      projectId: access.projectId, visibility: 'project', title: `${evidence.operation}: ${evidence.outcome}`,
      content, author: 'Operator Studio execution verifier', confidence: 'medium',
      scope: { ...recordScope(mission, evidence), ...taskScope }, evidence: verifiedEvidence, evidenceRefs: observation.evidenceRefs ?? [],
    }, ...(mismatch ? { targetMismatch: { missionId: mission.id, runId: evidence.runId, issues: mismatch } } : {}) };
    const verifiedOriginal=await readOriginalCandidate({state,mission,evidence,proof,signal,originalCandidate});
    const knowledgeFeedback=prepareKnowledgeFeedback({state,mission,evidence,proof,input:prepared.input,originalCandidate:verifiedOriginal});
    return {...prepared,...(knowledgeFeedback?{knowledgeFeedback}: {})};
  };
  const inspectInput = async (input, signal) => {
    if (typeof experienceService.inspectObservation !== 'function') throw fail('ROUND_EXPERIENCE_RECOVERY_UNAVAILABLE', 'Observation recovery query is unavailable.');
    if (signal?.aborted) throw signal.reason;
    const observed = await experienceService.inspectObservation(input);
    if (signal?.aborted) throw signal.reason;
    if (observed?.status !== 'absent' && (observed?.status !== 'recorded' || !observed.experience
      || observed.experience.verification?.publishable !== false)) throw fail('ROUND_EXPERIENCE_EVIDENCE_CONFLICT', 'Observation query returned an unknown outcome.');
    return observed;
  };
  // Compatibility is deliberately one exact old identity, not a key-only read.
  // No other field is changed, and the domain's canonical append comparison is
  // still the authority. Archived/invalidated heads are returned as they are.
  const inspectLegacyInput = async (input, signal, originalConflict) => {
    if (!completeTaskScope(input.scope)) throw originalConflict;
    const legacy = { ...input, scope: { ...input.scope, dtype: [], shape: {} } };
    const observed = await inspectInput(legacy, signal);
    if (observed.status !== 'recorded') throw originalConflict;
    return observed;
  };
  const inspectCompatibleInput = async (input, signal) => {
    try { return await inspectInput(input, signal); }
    catch (error) {
      if (error.code !== 'EXPERIENCE_EVIDENCE_CONFLICT') throw error;
      return inspectLegacyInput(input, signal, error);
    }
  };
  const writeRecord = async (prepared, signal) => {
    if (prepared.status !== 'ready') return prepared;
    if (signal.aborted) throw signal.reason;
    let result;
    if (!completeTaskScope(prepared.input.scope)) {
      // An old frozen plan/receipt can recover an existing exact record, but
      // missing original conditions cannot create an arbitrary-shape record.
      const observed = await inspectInput(prepared.input, signal);
      if (observed.status === 'absent') return { status: 'skipped', code: 'ROUND_EXPERIENCE_SCOPE_UNAVAILABLE',
        ...(prepared.targetMismatch ? { targetMismatch: prepared.targetMismatch } : {}) };
      result = { created: false, experience: observed.experience };
    } else {
      try { result = await experienceService.recordObservation(prepared.input, { signal }); }
      catch (error) {
        if (error.code !== 'EXPERIENCE_EVIDENCE_CONFLICT') throw error;
        const observed = await inspectLegacyInput(prepared.input, signal, error);
        result = { created: false, experience: observed.experience };
      }
    }
    if (signal.aborted) throw signal.reason;
    if (!result?.experience || result.experience.verification?.publishable !== false) throw fail('ROUND_EXPERIENCE_EVIDENCE_CONFLICT', 'Experience repository returned an invalid or publishable observation');
    return { status: result.created ? 'recorded' : 'existing', ...result, ...(prepared.targetMismatch ? { targetMismatch: prepared.targetMismatch } : {}) };
  };
  const boundAnnotation = (template,observation)=>({...structuredClone(template.input),feedback:{...structuredClone(template.input.feedback),
    bindings:{...structuredClone(template.input.feedback.bindings),observation:{id:observation.id,version:observation.version}}}});
  const annotationSummary = (feedback,observation,records) => ({...Object.fromEntries(Object.entries(structuredClone(feedback)).filter(([key])=>key!=='templates')),
    records:records.map(item=>({key:item.key,status:item.status,...(item.experience?{id:item.experience.id,version:item.experience.version,evidenceKey:item.experience.evidenceKey}:{})})),
    audit:{...structuredClone(feedback.audit),...(observation?{observation:{id:observation.id,version:observation.version}}:{}),
      priorExperiments:observation?(feedback.audit?.priorExperiments ?? []).map(item=>({...structuredClone(item),observation:{id:observation.id,version:observation.version}})):[]}});
  const writeKnowledgeFeedback = async (prepared,result,access,signal) => {
    if(!prepared.knowledgeFeedback)return result;
    if(!result.experience) return {...result,knowledgeFeedback:annotationSummary({...prepared.knowledgeFeedback,gaps:[...prepared.knowledgeFeedback.gaps,'knowledge-observation-not-recorded']},null,[])};
    const records=[];
    for(const template of prepared.knowledgeFeedback.templates) {
      if(signal?.aborted)throw signal.reason;
      if(typeof experienceService.recordVerifiedAnnotation!=='function')throw fail('ROUND_EXPERIENCE_RECOVERY_UNAVAILABLE','Application annotation writer is unavailable.');
      const value=await experienceService.recordVerifiedAnnotation(boundAnnotation(template,result.experience),access);
      if(!value?.experience || value.experience.kind!=='annotation' || value.experience.source!=='application' || value.experience.verification?.publishable!==false)
        throw fail('ROUND_EXPERIENCE_EVIDENCE_CONFLICT','Application feedback writer returned invalid evidence.');
      records.push({key:template.key,status:value.created?'recorded':'existing',experience:value.experience});
    }
    return {...result,knowledgeFeedback:annotationSummary(prepared.knowledgeFeedback,result.experience,records)};
  };
  const record = async ({ state, mission, observation, timeoutMs: limit = timeoutMs, signal: parentSignal }) => {
    accessFor({ state, mission });
    if (mission.executionMode === 'generate-only') return { status: 'skipped', code: 'ROUND_EXPERIENCE_GENERATE_ONLY' };
    return bounded('record', async (signal) => {
      const prepared = await prepareRecord({ state, mission, observation, signal });
      const result=await writeRecord(prepared,signal);
      return writeKnowledgeFeedback(prepared,result,accessFor({state,mission}),signal);
    }, limit, true, parentSignal);
  };

  const pendingPlanSchema = 'operator-studio.pending-experience-plan/v1';
  const assertPendingPlan = (state, mission, plan) => {
    accessFor({ state, mission });
    const binding = pendingExperienceBinding(state, mission);
    if (plan?.schemaVersion !== pendingPlanSchema || canonicalJson(plan.binding) !== canonicalJson(binding)
      || !['ready', 'skipped'].includes(plan.status)) throw fail('ROUND_EXPERIENCE_PENDING_CONFLICT', 'Frozen experience plan belongs to another test.');
    if (plan.status === 'ready' && (plan.input?.projectId !== mission.projectId
      || canonicalJson(plan.input?.evidence) !== canonicalJson(canonicalEvidence(state.benchmark.result?.experienceEvidence)))) {
      throw fail('ROUND_EXPERIENCE_PENDING_CONFLICT', 'Frozen observation differs from the received test.');
    }
  };
  const pendingSummary = (plan, result) => ({
    status: result.status === 'skipped' ? 'skipped' : 'recorded', source: 'pending-feedback', binding: structuredClone(plan.binding),
    recorded: result.status === 'recorded' ? 1 : 0, existing: result.status === 'existing' ? 1 : 0,
    skipped: result.status === 'skipped' ? 1 : 0,
    ...(result.code ? { code: result.code } : {}),
    ...(plan.targetMismatch ? { targetMismatch: structuredClone(plan.targetMismatch) } : {}),
    ...(result.knowledgeFeedback?{knowledgeFeedback:structuredClone(result.knowledgeFeedback)}:{}),
    records: [{ status: result.status, ...(result.code ? { code: result.code } : {}),
      ...(result.missing ? { missing: result.missing } : {}),
      ...(result.experience ? { id: result.experience.id, version: result.experience.version, evidenceKey: result.experience.evidenceKey } : {}) }],
  });
  const preparePendingCollection = async ({ state, mission, originalCandidate = null }) => {
    accessFor({ state, mission });
    const binding = pendingExperienceBinding(state, mission);
    const plan = { schemaVersion: pendingPlanSchema, binding };
    if(originalCandidate!==null && (!factObject(originalCandidate) || originalCandidate.id!==binding.candidateId
      || originalCandidate.patchDigest!==binding.patchDigest || originalCandidate.sourceRunId!==binding.sourceRunId))
      throw fail('ROUND_EXPERIENCE_PENDING_CONFLICT','Original frozen Candidate differs from the received pending source identity.');
    if (binding.feedbackStatus !== 'ready') return { ...plan, status: 'skipped', code: 'ROUND_EXPERIENCE_FEEDBACK_BLOCKED' };
    const observation = { evidence: state.benchmark.result?.experienceEvidence, evidenceRefs: state.benchmark.result?.experienceEvidenceRefs ?? [] };
    if (!observation.evidence) return { ...plan, status: 'skipped', code: 'EXPERIENCE_BINDING_MISSING' };
    const evidence = canonicalEvidence(observation.evidence);
    if (evidence.missionId !== binding.missionId || evidence.candidateId !== binding.candidateId
      || evidence.runId !== binding.testRunId || evidence.patchDigest !== binding.patchDigest.replace(/^sha256:/, '')) {
      throw fail('ROUND_EXPERIENCE_PENDING_CONFLICT', 'Observation does not describe the received candidate.');
    }
    // A completed test may be received after its execution deadline. This bounded
    // read-only verification does not allocate or renew an execution/Agent clock.
    if (prepareObservationEvidence && evidence.executionMode === 'gpu') {
      const deadline = new Date(nowMs() + 30000).toISOString();
      await bounded('pending-preflight', signal => prepareObservationEvidence({ state, mission, observation: evidence, signal, deadline }), 30000, false);
    }
    const prepared = await bounded('pending-verify', signal => prepareRecord({ state, mission, observation, signal, originalCandidate }), timeoutMs, false);
    return { ...plan, ...prepared };
  };
  const writePendingCollection = async ({ state, mission, plan }) => {
    assertPendingPlan(state, mission, plan);
    const result = await bounded('pending-write', async signal => {
      const observed=await writeRecord(plan,signal);
      return writeKnowledgeFeedback(plan,observed,accessFor({state,mission}),signal);
    }, timeoutMs, true);
    return pendingSummary(plan, result);
  };
  const inspectPendingCollection = async ({ state, mission, plan }) => {
    assertPendingPlan(state, mission, plan);
    if (plan.status === 'skipped') return { status: 'recorded', collection: pendingSummary(plan, plan) };
    const inspectAll=async signal=>{
    const observed = await inspectCompatibleInput(plan.input,signal);
    if (observed.status === 'absent') return observed;
    if (observed.status !== 'recorded' || !observed.experience) throw fail('ROUND_EXPERIENCE_EVIDENCE_CONFLICT', 'Observation query returned an unknown outcome.');
    const records=[];
    if(plan.knowledgeFeedback) {
      if(!Array.isArray(plan.knowledgeFeedback.templates) || plan.knowledgeFeedback.templates.length>15)throw fail('ROUND_EXPERIENCE_PENDING_CONFLICT','Frozen feedback templates are invalid.');
      for(const template of plan.knowledgeFeedback.templates) {
        if(typeof experienceService.inspectVerifiedAnnotation!=='function')throw fail('ROUND_EXPERIENCE_RECOVERY_UNAVAILABLE','Application feedback inspection is unavailable.');
        if(signal.aborted)throw signal.reason;
        const value=await experienceService.inspectVerifiedAnnotation(boundAnnotation(template,observed.experience),accessFor({state,mission}));
        if(signal.aborted)throw signal.reason;
        if(!['absent','recorded'].includes(value?.status) || value.status==='recorded' && value.experience?.kind!=='annotation')
          throw fail('ROUND_EXPERIENCE_EVIDENCE_CONFLICT','Application feedback inspection returned an unknown outcome.');
        records.push({key:template.key,status:value.status,...(value.experience?{experience:value.experience}:{})});
      }
      if(records.some(item=>item.status==='absent')) return {status:'absent',progress:{observation:{status:'recorded',id:observed.experience.id,version:observed.experience.version},
        annotations:records.map(item=>({key:item.key,status:item.status,...(item.experience?{id:item.experience.id,version:item.experience.version}:{})}))}};
    }
    const recovered={status:'existing',experience:observed.experience,...(plan.knowledgeFeedback?{knowledgeFeedback:annotationSummary(plan.knowledgeFeedback,observed.experience,records)}:{})};
    return { status: 'recorded', collection: pendingSummary(plan,recovered) };
    };
    return bounded('pending-inspect',inspectAll,timeoutMs,false);
  };
  const collect = async ({ state, mission, observations, timeoutMs: limit = timeoutMs }) => {
    accessFor({ state, mission });
    if (observations === undefined) {
      observations = ['complete', 'failed', 'cancelled'].includes(state.benchmark?.status)
        ? [{ evidence: state.benchmark.result?.experienceEvidence, evidenceRefs: state.benchmark.result?.experienceEvidenceRefs ?? [] }]
        : [];
    }
    if (!Array.isArray(observations) || observations.length > 20) throw fail('ROUND_EXPERIENCE_LIMIT_EXCEEDED', 'One collection may inspect at most 20 observations');
    const result = { status: 'skipped', recorded: 0, existing: 0, skipped: 0, records: [] };
    if (mission.executionMode === 'generate-only') {
      result.code = 'ROUND_EXPERIENCE_GENERATE_ONLY';
      state.iterationStats = { ...(state.iterationStats || {}), experienceCollection: structuredClone(result) };
      return result;
    }
    try {
      // One deadline bounds the whole batch, not a fresh budget for each record.
      await bounded('collect', async (signal) => {
        for (const observation of observations) {
          if (signal.aborted) throw signal.reason;
          const outcome = await record({ state, mission, observation, timeoutMs: limit, signal });
          if (signal.aborted) throw signal.reason;
          result.records.push(outcome); result[outcome.status]++;
        }
      }, limit, true);
      result.status = result.recorded || result.existing ? (result.skipped ? 'mixed' : 'recorded') : 'skipped';
      state.iterationStats = { ...(state.iterationStats || {}), experienceCollection: {
        status: result.status, recorded: result.recorded, existing: result.existing, skipped: result.skipped,
        records: result.records.map((item) => ({ status: item.status, ...(item.code ? { code: item.code } : {}), ...(item.missing ? { missing: item.missing } : {}), ...(item.experience ? { id: item.experience.id, version: item.experience.version, evidenceKey: item.experience.evidenceKey } : {}), ...(item.knowledgeFeedback?{knowledgeFeedback:structuredClone(item.knowledgeFeedback)}:{}) })),
      } };
      return result;
    } catch (error) {
      state.iterationStats = { ...(state.iterationStats || {}), experienceCollection: { status: 'failed', recorded: result.recorded, existing: result.existing, skipped: result.skipped, error: { code: error.code || 'ROUND_EXPERIENCE_FAILED', message: error.message, effectUnknown: Boolean(error.effectUnknown) } } };
      throw error;
    }
  };
  return Object.freeze({ buildQuery, buildQueryWithSource, preflightCollection, prepare, collect, record, preparePendingCollection, writePendingCollection, inspectPendingCollection });
};
