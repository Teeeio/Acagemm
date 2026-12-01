import { canonicalJson, contentDigest } from './execution-package-contract.mjs';
import { assertSemanticSnapshot, createSemanticSnapshot, freezeSemanticSnapshot, semanticSnapshotDigest, semanticSourceDigest, semanticTestSpecDigest } from './semantic-snapshot.mjs';
import { describeMissionGoal, normalizeMissionObjective } from './mission-objective.mjs';
import { normalizeAcceptancePolicy } from './business-acceptance.mjs';
import { assertMissionIntent } from './mission-intent.mjs';
import { assertResourcesReleased, pendingMissionResources } from './cancellation-contract.mjs';
import { appendRuntimeEvent } from './runtime-events.mjs';

export const MISSION_CONTINUATION_SCHEMA = 'operator-studio.mission-continuation/v1';
const fail = (code, message, status = 409) => Object.assign(new Error(message), { code, status });
const digest = value => contentDigest(canonicalJson(value));
const sourceIdentity = source => Object.fromEntries(['authority', 'repository', 'commit', 'path', 'operator'].map(key => [key, source?.[key] ?? null]));

// Inheritance is a new artifact declaration, never a new reference-generation
// receipt or a copy of the parent's measured result.
export const hasInheritedMissionReference = (mission, source = mission?.baseline?.source) => {
  const origin = mission?.continuationOrigin, baseline = mission?.baseline;
  const inherited = baseline?.materializer?.inheritance;
  const snapshot = mission?.semanticSnapshot;
  const oracleDigest = semanticSourceDigest(baseline?.oracleRunPy);
  return origin?.schemaVersion === MISSION_CONTINUATION_SCHEMA
    && inherited?.schemaVersion === 'operator-studio.inherited-reference/v1'
    && mission.sourcePolicy?.referenceInheritance === 'frozen-artifact-v1'
    && baseline.materializer.mode === 'artifact-import' && baseline.materializer.status === 'completed'
    && baseline.materializer.result?.runPy === baseline.oracleRunPy && Boolean(oracleDigest)
    && inherited.missionId === mission.id && inherited.parentMissionId === origin.missionId
    && inherited.manifestDigest === origin.manifestDigest && inherited.parentSemanticDigest === origin.semanticDigest
    && inherited.oracleDigest === oracleDigest
    && snapshot?.status === 'frozen' && snapshot.missionId === mission.id && snapshot.digest === semanticSnapshotDigest(snapshot)
    && inherited.semanticContractDigest === digest(snapshot.semanticContract)
    && inherited.testSpecDigest === semanticTestSpecDigest(mission.testMatrix?.testSpec)
    && inherited.testSpecDigest === semanticTestSpecDigest(snapshot.testSpec)
    && snapshot.correctnessContract?.oracleDigest === oracleDigest
    && snapshot.benchmarkContract?.baselineDigest === oracleDigest
    && digest(sourceIdentity(source)) === inherited.sourceIdentityDigest;
};

export const assertMissionContinuationOwner = (state, missionId, expectedSemanticDigest) => {
  const mission = state.missions?.find(item => item.id === missionId);
  if (!mission) throw fail('MISSION_NOT_FOUND', '原 Mission 不存在。', 404);
  if (state.activeMissionId !== missionId) throw fail('MISSION_CONTINUATION_NOT_ACTIVE', '请先选择要修改目标的原 Mission。');
  assertResourcesReleased(state);
  if (pendingMissionResources(state).length) throw fail('MISSION_CONTINUATION_RESOURCE_ACTIVE', '请等待原任务的执行资源释放。');
  const owners = [state.agent, state.researchAgent, state.baseline?.materializer, state.benchmark];
  if (owners.some(owner => (owner?.runId || owner?.testTaskId) && owner.resourceRelease?.confirmed !== true)) {
    throw fail('MISSION_CONTINUATION_RESOURCE_ACTIVE', '原任务仍有未确认释放的执行记录，请先核对资源状态。');
  }
  if (state.workflowRecovery?.commandRecovery?.status === 'blocked') throw fail('COMMAND_RECOVERY_BLOCKED', '请先处理原任务未完成的命令。');
  const frozenPending = mission.executionMode === 'generate-only' && state.iterationStats?.pendingValidation;
  if (!frozenPending && !['completed', 'published', 'stopped'].includes(mission.status)
    && !['completed', 'stopped'].includes(state.iterationStats?.loopStatus)) {
    throw fail('MISSION_CONTINUATION_NOT_FINISHED', '任务完成或停止后才能修改目标；请先暂停并停止当前迭代。');
  }
  const snapshot = assertSemanticSnapshot(mission.semanticSnapshot, { requireFrozen: true });
  if (snapshot.missionId !== missionId || snapshot.digest !== expectedSemanticDigest
    || snapshot.digest !== state.semanticSnapshot?.digest
    || semanticTestSpecDigest(snapshot.testSpec) !== semanticTestSpecDigest(mission.testMatrix?.testSpec)
    || canonicalJson(state.testMatrix) !== canonicalJson(mission.testMatrix)) {
    throw fail('MISSION_CONTINUATION_STALE', '原任务的冻结语义或测试配置已变化，请重新打开目标编辑。');
  }
  return mission;
};

// Pure construction through the existing creation transition. Only the goal and
// its success target change; source bytes are prepared by the injected adapter.
export const prepareMissionContinuation = (state, bundle, reference, body, { missionState, missionId, initialSource, now }) => {
  const parent = assertMissionContinuationOwner(state, body.missionId, body.expectedSemanticDigest);
  const snapshot = assertSemanticSnapshot(parent.semanticSnapshot, { requireFrozen: true });
  const declaredOperator = String(parent.operatorProfile?.operator || parent.operator || '').trim();
  assertMissionIntent(body.goal, parent, { structuredOperator: declaredOperator });
  if (/(?:改(?:为|成)|换(?:为|成)|替换(?:为|成)|change\s+(?:the\s+)?(?:operator|semantics)|(?:修改|改变|更改|调整|change|replace)[^\n]{0,24}(?:算子|语义|shape|dtype|公式|参考|正确性|保护场景|测试矩阵))/iu.test(body.goal)) {
    throw fail('MISSION_CONTINUATION_SEMANTICS_CHANGED', '这里只能修改优化目标；算子、语义、测试矩阵和独立参考保持冻结。', 422);
  }
  if (bundle.manifestDigest !== body.manifestDigest || bundle.manifest.missionId !== parent.id
    || bundle.manifest.semanticDigest !== snapshot.digest || bundle.manifest.baselineDigest !== semanticSourceDigest(state.baseline?.oracleRunPy
      || state.baseline?.materializer?.result?.runPy)
    || semanticTestSpecDigest(bundle.manifest.testSpec) !== semanticTestSpecDigest(snapshot.testSpec)) {
    throw fail('MISSION_CONTINUATION_SOURCE_CHANGED', '续接来源与原任务的冻结候选、独立参考或测试合同不一致。');
  }
  const target = describeMissionGoal({ goal: body.goal, metric: parent.metric });
  if (target.absoluteThreshold === null && target.relativeTarget === null
    && /\d+(?:\.\d+)?\s*(?:%|μs\b|µs\b|us\b|ms\b)/iu.test(body.goal)) {
    throw fail('MISSION_CONTINUATION_GOAL_INVALID', '未能识别数值目标。请使用“延迟至少提升 30%”或“延迟 ≤ 7 us”等明确写法。', 422);
  }
  if (target.absoluteThreshold !== null && target.relativeTarget !== null) throw fail('MISSION_CONTINUATION_GOAL_INVALID', '请为续接任务选择一个明确的达标目标。', 422);
  if ((target.absoluteThreshold !== null && (!Number.isFinite(target.absoluteThreshold) || target.absoluteThreshold <= 0))
    || (target.relativeTarget !== null && (!Number.isFinite(target.relativeTarget) || target.relativeTarget <= 0 || target.relativeTarget >= 1))) {
    throw fail('MISSION_CONTINUATION_GOAL_INVALID', '延迟目标必须大于 0；相对提升目标必须大于 0% 且小于 100%。', 422);
  }
  const objective = normalizeMissionObjective({
    mode: target.absoluteThreshold !== null || target.relativeTarget !== null ? 'threshold' : target.mode,
    metric: parent.metric, direction: parent.objective?.direction || 'minimize',
    ...(target.absoluteThreshold !== null ? { targetLatencyUs: target.absoluteThreshold } : {}),
    ...(target.relativeTarget !== null ? { targetRelativeImprovement: target.relativeTarget } : {}),
  }, { ...parent, goal: body.goal });
  const matrix = structuredClone(parent.testMatrix);
  if (matrix.testSpec.acceptancePolicy) matrix.testSpec.acceptancePolicy = normalizeAcceptancePolicy({
    ...matrix.testSpec.acceptancePolicy,
    successTarget: target.absoluteThreshold !== null ? { mode: 'latency-limit', value: target.absoluteThreshold }
      : target.relativeTarget !== null ? { mode: 'relative-improvement', value: target.relativeTarget }
        : { mode: 'strict-improvement' },
  }, matrix.testSpec.benchmark);
  const metadata = bundle.manifest.baseline?.metadata;
  if (!metadata?.kind || !metadata.source) throw fail('MISSION_CONTINUATION_REFERENCE_MISSING', '原候选未保留独立参考的来源，不能自动续接。');
  const oracleRunPy = Buffer.from(bundle.baseline.content, 'base64').toString('utf8');
  if (!Buffer.from(oracleRunPy).equals(Buffer.from(bundle.baseline.content, 'base64'))) throw fail('MISSION_CONTINUATION_REFERENCE_INVALID', '独立参考必须是原有效的 UTF-8 文件。');
  const origin = { schemaVersion: MISSION_CONTINUATION_SCHEMA, requestId: body.requestId,
    missionId: parent.id, experimentId: parent.experiment?.id || null,
    semanticDigest: snapshot.digest, manifestDigest: bundle.manifestDigest,
    candidateId: bundle.manifest.candidateId, sourceRunId: bundle.manifest.sourceRunId,
    oldGoal: parent.goal, newGoal: body.goal, createdAt: now, initialSource };
  const sourcePolicy = { ...structuredClone(parent.sourcePolicy || {}), referenceInheritance: 'frozen-artifact-v1' };
  delete sourcePolicy.referencePreparation;
  // The inherited artifact has already been prepared. Research-only is a
  // preparation path, so the continuation uses ordinary source iteration.
  if (sourcePolicy.mode === 'agent-research-only' || sourcePolicy.strictZeroSource === true) {
    sourcePolicy.mode = 'existing-source-project'; sourcePolicy.strictZeroSource = false;
  }
  const input = { title: body.goal.slice(0, 80), goal: body.goal, projectId: parent.projectId,
    repository: parent.repository, projectRoot: parent.projectRoot, sourceRoot: parent.sourceRoot,
    runtimeRoot: parent.runtimeRoot, hardware: structuredClone(parent.hardware),
    ...(parent.targetProfile ? { targetProfile: structuredClone(parent.targetProfile) } : {}),
    metric: parent.metric, implementation: structuredClone(parent.implementation), operator: parent.operator,
    operatorProfile: structuredClone(parent.operatorProfile), sourceFiles: structuredClone(parent.sourceFiles),
    upstream: structuredClone(parent.upstream), testScenario: structuredClone(parent.testScenario), sourcePolicy,
    executionMode: parent.executionMode || 'iterate', missionPaused: true,
    missionBudgetMs: parent.missionBudgetMs, objective, testMatrix: matrix,
    experiment: { id: `experiment_${missionId}` },
    baseline: { required: true, kind: metadata.kind, status: 'missing', evidence: null,
      description: '继承原冻结独立参考；本任务尚未进行正确性和性能测试。',
      source: structuredClone(metadata.source), sourcePolicy: structuredClone(metadata.sourcePolicy), oracleRunPy,
      materializer: { status: 'completed', mode: 'artifact-import', source: structuredClone(metadata.source),
        result: { runPy: oracleRunPy, source: structuredClone(metadata.source),
          ...(metadata.source.performanceBaseline ? { report: { performanceBaseline: structuredClone(metadata.source.performanceBaseline) } }
            : parent.baseline?.materializer?.result?.runPy === oracleRunPy && parent.baseline.materializer.result.report
              ? { report: structuredClone(parent.baseline.materializer.result.report) } : {}) } } } };
  input.semanticSnapshot = createSemanticSnapshot({ mission: { ...input, id: missionId }, snapshot: {
    ...structuredClone(snapshot), missionId, snapshotId: `SEM_${missionId}`, version: 1, status: 'draft', digest: null,
    rawIntent: { goal: body.goal }, projection: { ...snapshot.projection, id: missionId, title: input.title, goal: body.goal },
    testSpec: structuredClone(matrix.testSpec),
    correctnessContract: { ...structuredClone(snapshot.correctnessContract), testSpec: structuredClone(matrix.testSpec) },
    createdAt: now, updatedAt: now,
  } });
  input.semanticSnapshot = freezeSemanticSnapshot(input.semanticSnapshot, { now });
  const planned = missionState.createMission(structuredClone(state), input, { missionId });
  const mission = structuredClone(planned.missions.find(item => item.id === missionId));
  mission.continuationOrigin = origin;
  mission.baseline.materializer.inheritance = { schemaVersion: 'operator-studio.inherited-reference/v1',
    missionId, parentMissionId: parent.id, manifestDigest: bundle.manifestDigest, parentSemanticDigest: snapshot.digest,
    oracleDigest: bundle.manifest.baselineDigest, sourceIdentityDigest: digest(sourceIdentity(metadata.source)),
    semanticContractDigest: digest(mission.semanticSnapshot.semanticContract), testSpecDigest: semanticTestSpecDigest(matrix.testSpec) };
  return { mission, pending: structuredClone(reference), origin, parentDigest: digest(parent) };
};

export const applyMissionContinuation = (state, payload, missionState) => {
  const parent = state.missions.find(item => item.id === payload.origin.missionId);
  if (!parent || digest(parent) !== payload.parentDigest) throw fail('MISSION_CONTINUATION_STALE', '原任务记录在续接准备期间发生变化。');
  if (state.missions.some(item => item.id === payload.mission.id)) throw fail('MISSION_CONTINUATION_ID_CONFLICT', '续接任务身份已存在。');
  const unchanged = structuredClone(parent);
  state.missions.unshift(structuredClone(payload.mission));
  missionState.selectMission(state, payload.mission.id);
  // Selection projects the previous active record. Preserve its original
  // completed evidence and display metadata byte-for-byte as well.
  state.missions[state.missions.findIndex(item => item.id === parent.id)] = unchanged;
  appendRuntimeEvent(state, 'mission.goal_continuation_created', payload.origin, { kind: 'mission', mode: 'client' });
  return state;
};
