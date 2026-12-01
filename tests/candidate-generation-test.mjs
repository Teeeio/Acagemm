import assert from 'node:assert/strict';
import {
  buildCandidateGenerationPrompt,
} from '../client-runtime/candidate-generation/prompt.mjs';
import {
  candidateWorkspaceRequirements,
  finalizeCandidateAdmission,
  inspectCandidateDiff,
} from '../client-runtime/candidate-generation/admission.mjs';
import {
  CANDIDATE_OUTCOME,
  classifyEmptyCandidateOutcome,
  editToolSignal,
} from '../client-runtime/candidate-generation/classification.mjs';
import { parseAgentResult } from '../client-runtime/agent-result.mjs';
import { operatorLanguageWorkspaceRequirement } from '../client-runtime/operator-language.mjs';
import { genericMissionSpecExample, normalizeGenericMissionSpecification } from '../tools/local-c500-tester/mission-spec.mjs';
import { fixedOperatorProfiles } from '../client-runtime/fixed-operator-profiles.mjs';

const provider = { slug: 'codex', name: 'Codex' };
const digest = 'sha256:0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef';
const mission = {
  id: 'MIS_CANDIDATE_GENERATION',
  goal: 'reduce latency',
  hardware: ['local-gpu'],
  metric: 'latency_p50',
  implementation: null,
  operatorProfile: null,
};

const prompt = buildCandidateGenerationPrompt({
  mission,
  goal: mission.goal,
  workspace: 'C:/workspace/MIS_CANDIDATE_GENERATION',
  baseline: { status: 'ready', oracleRunPy: 'def reference(inputs): return inputs' },
  testMatrix: { environments: ['local-gpu'] },
  workspaceInventory: ['run.py', 'kernel.py'],
  boundaryInstruction: 'BOUNDARY',
});
assert.match(prompt, /Mission ID: MIS_CANDIDATE_GENERATION/);
assert.match(prompt, /run\.py/);
// A resumed candidate includes inherited edits even when this turn touches only
// one of them. The prompt must describe the same file set admission validates.
const resumedPrompt = buildCandidateGenerationPrompt({
  mission, goal: mission.goal, workspace: '/workspace',
  workspaceInventory: ['operator.cpp', 'operator.cu', 'run.py'],
  workspaceChangedFiles: ['operator.cu', 'run.py'],
});
assert.match(resumedPrompt, /Candidate files are the complete final Workspace Diff relative to Git HEAD/);
assert.match(resumedPrompt, /Changed files inherited at generation start \(JSON\): \["operator.cu","run.py"\]/);
assert.match(resumedPrompt, /include inherited changes even if you did not edit those files in this turn/);
assert.match(resumedPrompt, /omit a file if you restore it exactly to HEAD/);
assert.match(prompt, /Changed files inherited at generation start: not supplied/);
const cleanPrompt = buildCandidateGenerationPrompt({ mission, goal: mission.goal, workspace: '/workspace', workspaceChangedFiles: [] });
assert.match(cleanPrompt, /Changed files inherited at generation start \(JSON\): \[\]/);
const independentAnalysisPrompt = buildCandidateGenerationPrompt({ mission, goal: mission.goal, workspace: '/workspace',
  candidateTools: { analysisEnabled: true, runId: 'current-run' } });
assert.match(independentAnalysisPrompt, /four host-scoped tools/);
assert.match(independentAnalysisPrompt, /mcp__operator__request_analysis/);
assert.match(independentAnalysisPrompt, /sourceTaskId/);
assert.match(independentAnalysisPrompt, /without editing or submitting a new candidate or iterationPlan/);
assert.match(independentAnalysisPrompt, /Do not busy-poll/);
assert.doesNotMatch(prompt, /mcp__operator__request_analysis/);
// The actual generic intake carries a small operatorProfile metadata object.
// Earlier tests used null and never exercised it through provider prompt build.
const genericInput = normalizeGenericMissionSpecification(genericMissionSpecExample);
const genericPrompt = buildCandidateGenerationPrompt({ mission: { ...genericInput, id: 'generic-form', hardware: ['ascend-npu'] },
  goal: genericInput.goal, workspace: 'C:/generic-workspace', baseline: { status: 'missing', materializer: { result: { runPy: 'def run(inputs): return inputs' } } }, testMatrix: genericInput.testMatrix });
assert.match(genericPrompt, /Target hardware: ascend-npu/);
assert.match(genericPrompt, /no successful baseline measurement is established/);
assert.doesNotMatch(genericPrompt, /Fixed operator profile:|Exactly three candidate rounds|undefined/);
const fixedPrompt = buildCandidateGenerationPrompt({ mission: { ...mission, operatorProfile: fixedOperatorProfiles[0] },
  goal: mission.goal, workspace: 'C:/fixed-workspace', baseline: { status: 'missing' }, testMatrix: {} });
assert.match(fixedPrompt, /Fixed operator profile:/);
assert.match(prompt, /BOUNDARY/);
assert.match(prompt, /Return one JSON object/);
assert.doesNotMatch(prompt, /Frozen Semantic Snapshot/);
assert.doesNotMatch(prompt, /measured by the fixed workflow/);
assert.match(prompt, /no successful baseline measurement is established/);
const generateOnlyPrompt = buildCandidateGenerationPrompt({
  mission: { ...mission, executionMode: 'generate-only' }, goal: mission.goal, workspace: '/workspace',
  baseline: { status: 'missing', source: { authority: 'user-provided' }, materializer: { status: 'completed', result: { runPy: 'declared oracle' } } },
});
assert.match(generateOnlyPrompt, /Execution mode: generate-only/);
assert.match(generateOnlyPrompt, /declared oracle/);
assert.match(generateOnlyPrompt, /Report it as untested/);
assert.doesNotMatch(generateOnlyPrompt, /has recorded measurement evidence|measured by the fixed workflow/);

// Tools reuse the same frozen inputs but remove final-JSON/schema duplication.
{
  const input = { mission, goal: mission.goal, workspace: '/workspace',
    planningContext: { facts: [], priorAttempts: [] }, experienceInstruction: 'EXISTING_SELECTED_EXPERIENCE' };
  const legacy = buildCandidateGenerationPrompt(input);
  const scoped = buildCandidateGenerationPrompt({ ...input, candidateTools: {
    runId: 'run', missionId: mission.id, contextDigest: digest, methodDigest: digest,
    deadlineAt: '2026-10-14T00:00:00.000Z' } });
  assert.match(scoped, /mcp__operator__read_context/);
  assert.match(scoped, /mcp__operator__check_candidate/);
  assert.match(scoped, /mcp__operator__submit_candidate/);
  assert.match(scoped, /do not edit source afterward/);
  assert.match(scoped, /EXISTING_SELECTED_EXPERIENCE/);
  assert.match(scoped, /complete final Workspace Diff relative to Git HEAD/);
  assert.doesNotMatch(scoped, /Return one JSON object and no Markdown fences|Iteration plan format constraints \(JSON\)/);
  assert.ok(Buffer.byteLength(scoped) < Buffer.byteLength(legacy), 'tool mode must remove duplicate schema/protocol text');
}
const semanticPrompt = buildCandidateGenerationPrompt({
  mission: {
    ...mission,
    semanticSnapshot: {
      snapshotId: 'SEM_INPUTS_01', status: 'frozen', digest: 'sha256:semantic-digest',
      semanticContract: {
        operator: 'vector_add',
        inputs: [{ name: 'lhs', shape: ['N', 16], dtype: 'float16', device: 'cuda' }],
        outputs: [{ name: 'out', dtype: 'float16' }],
        math: { equation: 'out = lhs + rhs' },
        immutableRules: ['preserve dtype'],
      },
      correctnessContract: { requiredCategories: ['exact', 'edge'], uncovered: [] },
      benchmarkContract: { primaryProfile: 'small', profiles: [{ name: 'small', shape: [1, 16] }] },
      rawIntent: { operator: 'vector_add', goal: 'elementwise addition' },
      conflicts: [], unknowns: [],
    },
    iterationEvidence: {
      roundId: 'MIS_CANDIDATE_GENERATION:round:2',
      candidateDigest: digest,
      correctness: { passed: false, failures: [{ case: 'empty_input', reason: 'shape mismatch' }] },
      benchmark: { profiles: [{ name: 'small', value: 12.5, unit: 'us' }] },
      attemptedDirection: 'shared memory tiling',
    },
  },
  goal: 'reduce latency',
  workspace: 'C:/workspace/MIS_CANDIDATE_GENERATION',
  baseline: {
    status: 'ready',
    oracleRunPy: 'def reference(inputs): return inputs',
    iterationEvidence: { priorCandidateDigest: 'sha256:prior', decision: 'discard', reason: 'correctness_failed' },
  },
  testMatrix: { environments: ['local-gpu'] },
});
assert.match(semanticPrompt, /Frozen Semantic Snapshot \(authoritative contract/);
assert.match(semanticPrompt, /SEM_INPUTS_01/);
assert.match(semanticPrompt, /sha256:semantic-digest/);
assert.match(semanticPrompt, /vector_add/);
assert.match(semanticPrompt, /Correctness contract \(JSON\)/);
assert.match(semanticPrompt, /Benchmark contract \(JSON\)/);
assert.match(semanticPrompt, /MISSION ITERATION EVIDENCE/);
assert.match(semanticPrompt, /empty_input/);
assert.match(semanticPrompt, /shared memory tiling/);
assert.match(semanticPrompt, /BASELINE ITERATION EVIDENCE/);
assert.match(semanticPrompt, /correctness_failed/);

const context = { mission, runHistory: [] };
const matching = inspectCandidateDiff({
  agentResult: {
    candidates: [{ id: 'agent-candidate', files: 'run.py', sourceReferences: [] }],
    recommendedCandidate: 'agent-candidate',
    summary: 'candidate summary',
    sourceReferences: [],
  },
  manifest: { dirty: true, diff: 'diff --git a/run.py b/run.py', digest, changedFiles: ['run.py'] },
  provider,
  runId: 'codex-run-1',
});
assert.equal(matching.candidateValidation.passed, true);
assert.equal(matching.verifiedCandidates[0].patchDigest, digest);
assert.equal(matching.verifiedCandidates[0].sourceRunId, 'codex-run-1');

const mismatch = inspectCandidateDiff({
  agentResult: { candidates: [{ id: 'agent-candidate', files: 'run.py' }], recommendedCandidate: 'agent-candidate' },
  manifest: { dirty: true, diff: 'diff', digest, changedFiles: ['kernel.py'] },
  provider,
  runId: 'codex-run-2',
});
assert.equal(mismatch.candidateValidation.code, 'CODEX_CANDIDATE_FILES_MISMATCH');
assert.equal(mismatch.verifiedCandidates.length, 0);

const empty = inspectCandidateDiff({
  agentResult: { candidates: [{ id: 'agent-candidate', files: 'run.py' }], recommendedCandidate: 'agent-candidate' },
  manifest: { dirty: false, diff: '', digest, changedFiles: [] },
  provider,
  runId: 'codex-run-3',
});
assert.equal(empty.candidateValidation.code, 'CODEX_CANDIDATE_DIFF_EMPTY');

const observed = inspectCandidateDiff({
  agentResult: { candidates: [], summary: 'workspace changed', sourceReferences: [] },
  manifest: { dirty: true, diff: 'diff', digest, changedFiles: ['run.py'] },
  provider,
  runId: 'codex-run-4',
});
assert.equal(observed.candidateValidation.code, 'CODEX_CANDIDATE_DIFF_OBSERVED');
assert.equal(observed.verifiedCandidates[0].patchDigest, digest);

assert.deepEqual(candidateWorkspaceRequirements(mission), { requiredWorkspaceFiles: ['run.py'], contentFiles: ['run.py'] });
const finalized = finalizeCandidateAdmission({
  admission: matching,
  mission,
  workspaceFiles: ['run.py'],
  entryContent: 'def run(inputs): return inputs',
  runHistory: [],
  round: 0,
  provider,
});
assert.equal(finalized.candidateValidation.passed, true);
assert.equal(finalized.verifiedCandidates[0].id, 'candidate-01');
assert.equal(finalized.verifiedCandidates[0].agentOriginalId, 'agent-candidate');

const repeated = finalizeCandidateAdmission({
  admission: matching,
  mission,
  workspaceFiles: ['run.py'],
  entryContent: 'def run(inputs): return inputs',
  runHistory: [{ candidateDigest: digest }],
  round: 1,
  provider,
});
assert.equal(repeated.candidateValidation.code, 'CODEX_CANDIDATE_DIFF_REPEATED');
assert.equal(repeated.verifiedCandidates.length, 0);
assert.equal(context.runHistory.length, 0);

// P2 item 7: the repeat rejection protects a hardware measurement slot from being
// spent twice on one artifact — but an attempt the environment killed never observed
// the artifact, so retrying the identical artifact resumes the same experiment.
// Only the recorded brief may say that, and only within a small bound.
const withAttempts = (attempts) => finalizeCandidateAdmission({
  admission: matching,
  mission,
  workspaceFiles: ['run.py'],
  entryContent: 'def run(inputs): return inputs',
  runHistory: attempts.map((brief) => ({ candidateDigest: digest, benchmark: { experimentBrief: brief } })),
  round: 1,
  provider,
});
const noObservation = { nextAction: 'retest_same_candidate', stage: 'not_run' };
const confirmedFailure = { nextAction: 'fix_failed_case', stage: 'correctness' };

const retestAfterOutage = withAttempts([noObservation]);
assert.equal(retestAfterOutage.candidateValidation.passed, true, 'an attempt the environment killed does not consume the artifact');
assert.equal(retestAfterOutage.verifiedCandidates.length, 1);
assert.equal(retestAfterOutage.verifiedCandidates[0].id, 'candidate-02', 'the retest still takes its own measurement ordinal');

const retestOfConfirmedFailure = withAttempts([confirmedFailure]);
assert.equal(retestOfConfirmedFailure.candidateValidation.code, 'CODEX_CANDIDATE_DIFF_REPEATED', 'a confirmed failure has already judged this artifact');
assert.equal(retestOfConfirmedFailure.candidateValidation.priorAttemptCount, 1);

const retestAfterOutageAndFailure = withAttempts([noObservation, confirmedFailure]);
assert.equal(retestAfterOutageAndFailure.candidateValidation.code, 'CODEX_CANDIDATE_DIFF_REPEATED', 'one real observation is enough to close the digest');

const retestBeyondBound = withAttempts([noObservation, noObservation]);
assert.equal(retestBeyondBound.candidateValidation.code, 'CODEX_CANDIDATE_DIFF_REPEATED', 'a chronically flaky environment is not a licence to loop on one artifact');
assert.equal(retestBeyondBound.candidateValidation.priorAttemptCount, 2);

// A round archived before briefs existed carries no brief. Absence must not be read as
// "no observation", or every legacy round would re-open its digest.
const legacyAttempt = withAttempts([null]);
assert.equal(legacyAttempt.candidateValidation.code, 'CODEX_CANDIDATE_DIFF_REPEATED');
assert.equal(legacyAttempt.candidateValidation.priorAttemptCount, 1);
// --- 生成路径与降级标记 ------------------------------------------------------
// 「编辑工具失败」与「编辑工具缺失」必须区分：缺失（Agent 用普通 shell 写盘）
// 从来不判降级。工具身份只看类型/名称字段，绝不看命令文本正文。
assert.equal(editToolSignal([]), 'absent');
assert.equal(editToolSignal([{ item: { type: 'command_execution', command: 'git apply apply_patch.diff', status: 'failed' } }]), 'absent');
assert.equal(editToolSignal([{ item: { type: 'apply_patch', status: 'failed' } }]), 'failed');
assert.equal(editToolSignal([{ item: { type: 'apply_patch', status: 'completed' } }]), 'succeeded');
assert.equal(editToolSignal([{ item: { type: 'apply_patch', status: 'completed' } }, { item: { type: 'apply_patch', status: 'failed' } }]), 'failed');
// 以下形状逐字取自真实采集的 run 事件流，不是推断出来的 schema。回归价值就在这里：
// 旧实现只认 `apply_patch`，而它在 78 个真实 Codex run 里从未作为 item.type 出现过，
// 于是两个 Provider 在生产里都恒定落回 'absent' —— 编辑工具的"失败"全被读成"缺失"。
//   - Codex: .operator-studio-local/runtime/agent-bridge/codex-runs/codex_MTUULWMN_40A19CE7.jsonl
//     真实序列 item.type === 'file_change'，status: in_progress -> failed
//   - Claude Code: claude-client 把每个 tool_use 规范化成
//     { type: 'item.completed', item: { type: 'command_execution', name, status } }，
//     工具名是唯一身份来源（item.type 恒为 command_execution）。
const codexFileChange = (status) => ({ type: 'item.completed', item: { type: 'file_change', status } });
const claudeTool = (name, status) => ({ type: 'item.completed', item: { type: 'command_execution', name, command: name, status } });
assert.equal(editToolSignal([codexFileChange('completed')]), 'succeeded');
assert.equal(editToolSignal([codexFileChange('failed')]), 'failed');
// 「编辑工具存在且正常」必须与「缺失」区分开：下面两条在旧实现下都会得到 'absent'。
assert.equal(editToolSignal([claudeTool('Edit', 'completed')]), 'succeeded');
assert.equal(editToolSignal([claudeTool('Write', 'failed')]), 'failed');
// Claude 的每条工具都是 command_execution，所以工具名必须优先于事件类型判定：
// shell 与只读工具都不是编辑工具。
assert.equal(editToolSignal([claudeTool('Bash', 'completed')]), 'absent');
assert.equal(editToolSignal([claudeTool('Read', 'completed')]), 'absent');
// 首个失败的编辑工具即定调：随后 shell 正常写盘不能给一次工具失败翻案
// （专家 §三.4 的真实样本：结构化编辑失败后改走 patch）。
assert.equal(editToolSignal([codexFileChange('failed'), claudeTool('Bash', 'completed')]), 'failed');
assert.equal(editToolSignal([codexFileChange('completed'), codexFileChange('failed')]), 'failed');

// 空候选七类：固定优先级。
assert.equal(classifyEmptyCandidateOutcome({ providerFinishedNormally: false }), CANDIDATE_OUTCOME.UPSTREAM_FAILURE_NO_CANDIDATE);
assert.equal(classifyEmptyCandidateOutcome({ providerFinishedNormally: true }), CANDIDATE_OUTCOME.NO_CANDIDATE_GENERATED);
assert.equal(classifyEmptyCandidateOutcome({ providerFinishedNormally: true, droppedCandidateCount: 2 }), CANDIDATE_OUTCOME.PARSE_MAPPING_LOSS);
assert.equal(classifyEmptyCandidateOutcome({ providerFinishedNormally: true, structuredEditFailed: true }), CANDIDATE_OUTCOME.TOOL_FAILED_PATCH_PENDING);
assert.equal(classifyEmptyCandidateOutcome({ providerFinishedNormally: true, patchRejected: true }), CANDIDATE_OUTCOME.PATCH_ADMISSION_FAILED);
assert.equal(classifyEmptyCandidateOutcome({ providerFinishedNormally: true, textOnly: true }), CANDIDATE_OUTCOME.TASK_CONTRACT_UNMET);
assert.equal(
  classifyEmptyCandidateOutcome({ providerFinishedNormally: false, droppedCandidateCount: 9, structuredEditFailed: true, textOnly: true }),
  CANDIDATE_OUTCOME.UPSTREAM_FAILURE_NO_CANDIDATE,
  'upstream failure outranks every downstream symptom',
);
assert.equal(
  classifyEmptyCandidateOutcome({ providerFinishedNormally: true, droppedCandidateCount: 1, structuredEditFailed: true }),
  CANDIDATE_OUTCOME.PARSE_MAPPING_LOSS,
  'parse-mapping loss outranks structured-edit failure',
);

// 解析层证据：声明了什么、映射丢了多少，都要有迹可循。
const droppedCandidates = parseAgentResult([
  { item: { type: 'agent_message', text: JSON.stringify({ summary: 's', candidates: ['x', null, 3] }) } },
]);
assert.equal(droppedCandidates.candidateGeneration.rawCandidatesType, 'array');
assert.equal(droppedCandidates.candidateGeneration.rawCandidateCount, 3);
assert.equal(droppedCandidates.candidateGeneration.normalizedCandidateCount, 0);
assert.equal(droppedCandidates.candidateGeneration.droppedCandidateCount, 3);
assert.equal(droppedCandidates.candidateGeneration.classification, 'parse_mapping_loss');
const nonArrayCandidates = parseAgentResult([
  { item: { type: 'agent_message', text: JSON.stringify({ summary: 's', candidates: 'x' }) } },
]);
assert.equal(nonArrayCandidates.candidateGeneration.rawCandidatesType, 'non-array');
assert.equal(nonArrayCandidates.candidateGeneration.rawCandidateCount, null);
assert.equal(nonArrayCandidates.candidateGeneration.classification, 'parse_mapping_loss');

// 通过分支：候选只需如实携带生成路径，不需要降级就不标降级。
assert.equal(matching.candidateValidation.classification, CANDIDATE_OUTCOME.CANDIDATE_VERIFIED);
assert.equal(matching.candidateValidation.candidateGenerationPath, 'structured_edit');
assert.equal(matching.candidateValidation.degraded, false);
assert.equal(matching.candidateValidation.patchValidation, 'passed');
assert.equal(matching.candidateValidation.workspaceAdmission, 'passed');
assert.equal(matching.verifiedCandidates[0].candidateGenerationPath, 'structured_edit');
assert.equal(matching.verifiedCandidates[0].degraded, false);
assert.equal(matching.verifiedCandidates[0].patchValidation, 'passed');
assert.equal(matching.verifiedCandidates[0].workspaceAdmission, 'passed');

// 声明了候选但没有真实 Diff：区分「工作区捕获缺口」与「patch 不合法」。
assert.equal(empty.candidateValidation.classification, CANDIDATE_OUTCOME.WORKSPACE_CAPTURE_GAP);
const rejectedPatch = inspectCandidateDiff({
  agentResult: { candidates: [{ id: 'agent-candidate', files: 'run.py' }], recommendedCandidate: 'agent-candidate' },
  manifest: { dirty: false, diff: '', digest, changedFiles: [] },
  provider,
  runId: 'codex-run-3b',
  generationPath: { path: 'patch_fallback', editToolStatus: 'failed', degraded: true, degradationReason: 'structured_edit_failed', patchRejected: true },
});
assert.equal(rejectedPatch.candidateValidation.code, 'CODEX_CANDIDATE_DIFF_EMPTY');
assert.equal(rejectedPatch.candidateValidation.classification, CANDIDATE_OUTCOME.PATCH_ADMISSION_FAILED);
assert.equal(rejectedPatch.candidateValidation.editToolStatus, 'failed');
assert.equal(rejectedPatch.candidateValidation.patchValidation, 'rejected');
assert.equal(mismatch.candidateValidation.classification, CANDIDATE_OUTCOME.WORKSPACE_CAPTURE_GAP);
assert.equal(mismatch.candidateValidation.workspaceAdmission, 'failed');

// 第二条曾静默的降级路径：模型没返回候选、工作区却有真实 Diff。
// 这一支不得复用 workspace_capture_gap：那个码说的是「声明了候选却看不见 Diff」，
// 方向恰好相反，而这里的准入是 passed。已准入的候选带着「捕获失败」的诊断流进
// loop.needs_human 与决策记录，就是声明与强制点不符。
assert.equal(observed.candidateValidation.classification, CANDIDATE_OUTCOME.WORKSPACE_OBSERVED_CANDIDATE);
assert.notEqual(observed.candidateValidation.classification, CANDIDATE_OUTCOME.WORKSPACE_CAPTURE_GAP);
assert.equal(observed.candidateValidation.passed, true);
assert.equal(observed.candidateValidation.workspaceAdmission, 'passed');
assert.equal(observed.candidateValidation.candidateGenerationPath, 'workspace_observed');
assert.equal(observed.candidateValidation.degraded, true);
assert.equal(observed.candidateValidation.degradationReason, 'candidates_absent_but_diff_observed');
assert.equal(observed.verifiedCandidates[0].candidateGenerationPath, 'workspace_observed');
assert.equal(observed.verifiedCandidates[0].degraded, true);
assert.equal(observed.verifiedCandidates[0].degradationReason, 'candidates_absent_but_diff_observed');
assert.equal(observed.verifiedCandidates[0].patchValidation, 'not_applicable');
assert.equal(observed.verifiedCandidates[0].workspaceAdmission, 'passed');

// 观测分支里「编辑工具失败」不能把已准入的候选改写成空候选根因码：工具状态是事实
// 标记（editToolStatus），随记录透传即可，准入结论不变。
const observedAfterToolFailure = inspectCandidateDiff({
  agentResult: { candidates: [], summary: 'workspace changed', sourceReferences: [] },
  manifest: { dirty: true, diff: 'diff', digest, changedFiles: ['run.py'] },
  provider,
  runId: 'codex-run-4b',
  generationPath: { path: 'patch_fallback', editToolStatus: 'failed', degraded: true, degradationReason: 'structured_edit_failed' },
});
assert.equal(observedAfterToolFailure.candidateValidation.classification, CANDIDATE_OUTCOME.WORKSPACE_OBSERVED_CANDIDATE);
assert.equal(observedAfterToolFailure.candidateValidation.editToolStatus, 'failed');
assert.equal(observedAfterToolFailure.candidateValidation.passed, true);
assert.equal(observedAfterToolFailure.candidateValidation.workspaceAdmission, 'passed');
assert.equal(observedAfterToolFailure.verifiedCandidates[0].editToolStatus, 'failed');

// patch 回退 + 结构化编辑工具失败：降级的是生成路径，不是准入结果。
const degradedAdmission = inspectCandidateDiff({
  agentResult: { candidates: [{ id: 'agent-candidate', files: 'run.py' }], recommendedCandidate: 'agent-candidate' },
  manifest: { dirty: true, diff: 'diff --git a/run.py b/run.py', digest, changedFiles: ['run.py'] },
  provider,
  runId: 'codex-run-5',
  generationPath: { path: 'patch_fallback', editToolStatus: 'failed', degraded: true, degradationReason: 'structured_edit_failed', patchRejected: false },
});
assert.equal(degradedAdmission.candidateValidation.classification, CANDIDATE_OUTCOME.CANDIDATE_VERIFIED);
assert.equal(degradedAdmission.candidateValidation.candidateGenerationPath, 'patch_fallback');
assert.equal(degradedAdmission.candidateValidation.degraded, true);
assert.equal(degradedAdmission.verifiedCandidates[0].candidateGenerationPath, 'patch_fallback');
assert.equal(degradedAdmission.verifiedCandidates[0].degradationReason, 'structured_edit_failed');

// 降级不降标（专家硬要求）：degraded 只是透传标记，语言契约、重复 digest 与
// 准入标准一律不变。降级候选照样会被语言契约拒绝。
const tritonMission = { ...mission, implementation: 'triton' };
const degradedButOffContract = finalizeCandidateAdmission({
  admission: degradedAdmission,
  mission: tritonMission,
  workspaceFiles: ['run.py'],
  entryContent: 'def run(inputs): return inputs',
  runHistory: [],
  round: 0,
  provider,
});
assert.equal(degradedButOffContract.candidateValidation.code, 'CANDIDATE_LANGUAGE_CONTRACT_FAILED');
assert.equal(degradedButOffContract.verifiedCandidates.length, 0);
const degradedAndOnContract = finalizeCandidateAdmission({
  admission: degradedAdmission,
  mission: tritonMission,
  workspaceFiles: ['run.py'],
  entryContent: 'import triton\n\n@triton.jit\ndef kernel(): pass',
  runHistory: [],
  round: 0,
  provider,
});
assert.equal(degradedAndOnContract.candidateValidation.passed, true);
assert.equal(degradedAndOnContract.verifiedCandidates[0].id, 'candidate-01');
assert.equal(degradedAndOnContract.verifiedCandidates[0].degraded, true, 'degradation marker must survive admission unchanged');
assert.equal(degradedAndOnContract.verifiedCandidates[0].candidateGenerationPath, 'patch_fallback');

// P1-5 首轮无实现文件：工作区本身缺少契约要求的文件，与「候选没改对应文件」是两回事，
// 归属方不同，不能共用一个根因码。工作区缺件不套候选生成根因码，也不新增分类值。
const workspaceGap = finalizeCandidateAdmission({
  admission: degradedAdmission,
  mission: tritonMission,
  workspaceFiles: [],
  entryContent: 'import triton\n\n@triton.jit\ndef kernel(): pass',
  runHistory: [],
  round: 0,
  provider,
});
assert.equal(workspaceGap.candidateValidation.passed, false);
assert.equal(workspaceGap.candidateValidation.code, 'CANDIDATE_WORKSPACE_CONTRACT_UNMET');
assert.equal(workspaceGap.candidateValidation.workspaceOwned, true);
assert.deepEqual(workspaceGap.candidateValidation.missingWorkspaceFiles, ['run.py']);
assert.equal(workspaceGap.candidateValidation.classification, null, '工作区缺件不是候选生成根因，不能占用分类值');
assert.equal(workspaceGap.verifiedCandidates.length, 0);
assert.match(workspaceGap.candidateValidation.detail, /run\.py/);
// 同一批输入，只要工作区里该文件在，就仍然是候选自己的问题（内容不符契约）。
const candidateGap = finalizeCandidateAdmission({
  admission: degradedAdmission,
  mission: tritonMission,
  workspaceFiles: ['run.py'],
  entryContent: 'def run(inputs): return inputs',
  runHistory: [],
  round: 0,
  provider,
});
assert.equal(candidateGap.candidateValidation.code, 'CANDIDATE_LANGUAGE_CONTRACT_FAILED');
assert.equal(candidateGap.candidateValidation.workspaceOwned, false);
// 收集清单与校验清单必须同源：读一个没人收集的列表会把每个必需文件都报成缺失。
assert.deepEqual(candidateWorkspaceRequirements(tritonMission).requiredWorkspaceFiles, ['run.py']);
assert.deepEqual(candidateWorkspaceRequirements({ implementation: 'unknown' }).requiredWorkspaceFiles, [], '未知语言没有可强制的文件契约');
assert.deepEqual(
  candidateWorkspaceRequirements(tritonMission).requiredWorkspaceFiles,
  operatorLanguageWorkspaceRequirement(tritonMission.implementation),
);

console.log('[candidate-generation] prompt, diff admission, language contract, repeat guard, and generation-path classification passed');


// One generic warning must survive every target and tool path, without a vendor-only branch.
{
  const cases = ['C500', 'nvidia-gpu', 'Ascend910B', 'cpu'];
  const warnings = [];
  for (const hardware of cases) for (const toolMode of [false, true]) {
    const rendered = buildCandidateGenerationPrompt({ mission: { ...mission, hardware: [hardware] },
      goal: 'Inspect an observed target label without assuming capabilities', workspace: '/workspace',
      ...(toolMode ? { candidateTools: { runId: 'label-run', missionId: mission.id, contextDigest: digest,
        methodDigest: digest, deadlineAt: '2026-10-20T02:00:00.000Z' } } : {}) });
    const lines = rendered.split('\n').filter(line => /source.namespaced|device.reported architecture/iu.test(line));
    assert.ok(lines.length >= 1, 'generic target-label limitation must reach the actual generated prompt');
    const warning = lines.join('\n');
    assert.match(warning, /API/iu);
    assert.match(warning, /physical ISA/iu);
    assert.match(warning, /alias/iu);
    assert.match(warning, /capabilit/iu);
    assert.match(warning, /performance/iu);
    warnings.push(warning);
  }
  assert.equal(new Set(warnings).size, 1, 'architecture-source limitation is unconditional across vendor and Agent tool modes');
}

// P4 independent host-witness tests; provider metadata never supplies the proof.
{
  const { canonicalJson, contentDigest } = await import('../client-runtime/execution-package-contract.mjs');
  const { ITERATION_PLAN_SCHEMA } = await import('../client-runtime/candidate-generation/iteration-plan.mjs');
  const failures = [];
  const check = async (name, body) => { try { await body(); console.log('[p4-host-diff] PASS ' + name); }
    catch (error) { failures.push({ name, error }); console.error('[p4-host-diff] FAIL ' + name + ': ' + error.stack); } };
  const plan = { schemaVersion: ITERATION_PLAN_SCHEMA, hypothesis: 'One explicit parameter hypothesis.',
    changeScope: [{ file: 'run.py', change: 'One numeric source edit.' }], evidenceRefs: [], priorAttempts: [],
    expectedEffect: { metric: 'latency_p50', direction: 'decrease', reason: 'Unmeasured hypothesis.' },
    falsification: 'Wrong result or no qualified gain.', assumptions: ['No gain established.'],
    knowledgeUse: [{ knowledge: { id: 'k-p4-host', version: 1 }, action: 'Change BLOCK.',
      singleVariableIntent: { factor: 'run.py:L1:BLOCK', parameters: { BLOCK: 32 } }, expectedObservation: 'Qualified comparison.',
      failureCondition: 'Incorrect or slower.', implementation: { changeScopeIndex: 0, experimentFactor: 'run.py:L1:BLOCK' } }] };
  const rawDiff = 'diff --git a/run.py b/run.py\n--- a/run.py\n+++ b/run.py\n@@ -1 +1 @@\n-BLOCK = 64\n+BLOCK = 32\n';
  const manifest = { dirty: true, diff: rawDiff, digest: contentDigest(rawDiff), changedFiles: ['run.py'] };
  const forged = { schemaVersion: 'operator-studio.workspace-diff/v1', authority: 'host-workspace-manifest',
    actualDiffDigest: contentDigest('worker fake actual diff'), rawDiffDigest: manifest.digest, diffBytes: 0, changedFiles: ['fake.py'] };
  const inspect = (input = manifest, declared = plan) => inspectCandidateDiff({ agentResult: { candidates: [{ id: 'host-proof', files: 'run.py',
    iterationPlan: declared, workspaceDiffWitness: forged }], recommendedCandidate: 'host-proof' }, manifest: input, provider, runId: 'host-proof-run' });
  await check('only exact original raw manifest produces separately defined actual Diff identity', () => {
    const result = inspect(), observed = result.verifiedCandidates[0]; assert.equal(result.candidateValidation.passed, true);
    assert.deepEqual(observed.workspaceDiffWitness, { schemaVersion: 'operator-studio.workspace-diff/v1', authority: 'host-workspace-manifest',
      actualDiffDigest: contentDigest(canonicalJson({ schemaVersion: 'operator-studio.workspace-diff/v1', changedFiles: ['run.py'], diff: rawDiff })),
      rawDiffDigest: contentDigest(rawDiff), diffBytes: Buffer.byteLength(rawDiff, 'utf8'), changedFiles: ['run.py'] });
    assert.equal(observed.patchDigest, manifest.digest);
    assert.notEqual(observed.workspaceDiffWitness.actualDiffDigest, observed.patchDigest);
    assert.notEqual(observed.workspaceDiffWitness.actualDiffDigest, forged.actualDiffDigest);
  });
  await check('wrong raw digest and legacy/no-use plans cannot preserve provider proof', () => {
    for (const altered of [{ ...manifest, digest: contentDigest('foreign raw diff') }, { ...manifest, diff: '' }]) {
      const result = inspect(altered);
      for (const candidate of result.verifiedCandidates) assert.equal(Object.hasOwn(candidate, 'workspaceDiffWitness'), false);
    }
    const legacy = structuredClone(plan); delete legacy.knowledgeUse;
    const result = inspect(manifest, legacy); assert.equal(result.candidateValidation.passed, true);
    assert.equal(Object.hasOwn(result.verifiedCandidates[0], 'workspaceDiffWitness'), false);
  });
  if (failures.length) { process.exitCode = 1; console.error(new AggregateError(failures.map(value => value.error), 'P4 host Diff failures: ' + failures.map(value => value.name).join('; '))); }
}

// P4 actual Provider prompt + durable audit. Transport/session/device ports are
// explicit local CPU doubles. They prove injection only, never Agent adoption.
{
  const c = await import('../client-runtime/experience-contract.mjs');
  const { createAgentRuntime } = await import('../client-runtime/agent-runtime.mjs');
  const { contentDigest: p4PromptDigest } = await import('../client-runtime/execution-package-contract.mjs');
  const { ensureRoundBudgetStarted } = await import('../client-runtime/round-budget-contract.mjs');
  const { mkdtemp, readFile, rm } = await import('node:fs/promises');
  const path = await import('node:path'), os = await import('node:os');
  const U = 'operator-studio.unified-knowledge-selection/v1', NOW = '2026-10-20T12:00:00.000Z';
  const failures = [];
  const check = async (name, body) => { try { await body(); console.log('[p4-feedback-prompt] PASS ' + name); }
    catch (error) { failures.push({ name, error }); console.error('[p4-feedback-prompt] FAIL ' + name + ': ' + error.stack); } };
  const directory = await mkdtemp(path.join(os.tmpdir(), 'p4-feedback-prompt-'));
  try {
    let session = 0;
    const launch = async ({ fill = 1, legacy = false, many = false, targetBytes = null } = {}) => {
      const owner = { id: 'p4-prompt-' + (++session), projectId: 'p4-prompt-project', title: 'Tile parameter', goal: 'Inspect tile parameter advice',
        operator: 'identity', hardware: ['cpu'], metric: 'latency_p50', tags: [] };
      const state = { activeMissionId: owner.id, activeProjectId: owner.projectId, missions: [owner], runtimeEvents: [], iterationStats: {} };
      ensureRoundBudgetStarted(state);
      const roundId = state.iterationStats.roundBudget.roundId;
      const metadata = { schemaVersion: 'operator-studio.knowledge-metadata/v1', type: 'method',
        provenance: { sourceType: 'human-curation', sources: [{ reference: 'source://p4/prompt', version: '1', digest: '1'.repeat(64) }],
          processing: [{ method: 'human', actor: 'p4-independent-fixture' }] },
        review: { status: 'reviewed', reviewer: 'maintainer', reviewedAt: NOW },
        applicability: { structures: ['pointwise'], dtypes: ['float32'], layouts: ['contiguous'], shape: [{ dimension: 'N', equals: 32 }],
          hardware: ['cpu'], architectures: ['x86_64'], capabilities: [], software: [] },
        procedure: { action: 'Change one tile parameter.', expectedObservation: 'Observe qualified same-condition comparison.',
          failureCondition: 'Incorrect or slower.', validationMethod: 'Keep original oracle and specification.' }, relations: [] };
      const query = { projectId: owner.projectId, missionId: owner.id, roundId,
        scope: { operator: 'identity', hardware: ['cpu'], architecture: ['x86_64'], dtype: ['float32'], shape: { N: 32 } },
        ...(legacy ? {} : { selection: { policyVersion: U, features: [{ kind: 'technique', value: 'tile', basis: 'Explicit fixture hypothesis.' }],
          conditions: { structures: ['pointwise'], dtypes: ['float32'], layouts: ['contiguous'], shape: { N: 32 }, hardware: ['cpu'],
            architectures: ['x86_64'], capabilities: [], software: [] } } }) };
      const build = count => {
        const store = c.emptyExperienceStore();
        c.appendExperience(store, { projectId: owner.projectId, title: 'Tile parameter advice', content: '材'.repeat(count),
          author: 'fixture', ...(legacy ? {} : { knowledgeMetadata: metadata }) }, { id: 'P4_PROMPT_METHOD', now: NOW });
        return c.retrieveExperienceSelection(store, query, { now: NOW });
      };
      let selected = build(fill);
      if (targetBytes !== null) {
        const base = Buffer.byteLength(c.formatExperienceContext(selected.context, { projectId: owner.projectId, missionId: owner.id, roundId }), 'utf8');
        fill = Math.floor((targetBytes - (base - 3 * fill)) / 3);
        assert.ok(fill >= 1 && fill <= 8000, 'near-limit fixture stays inside original per-record limit');
        selected = build(fill);
      }
      assert.equal(selected.context.items.length, 1, 'real selection must admit the fixture guidance');
      const feedback = Array.from({ length: many ? 12 : 1 }, (_, i) => ({ id: 'p4-feedback-' + i, version: 1, type: 'effect', state: 'qualified',
        conclusion: 'inconclusive', knowledge: [{ id: 'P4_PROMPT_METHOD', version: 1 }],
        facts: { correctness: 'passed', performance: 'unknown', stability: 'unknown', infrastructure: 'ok' },
        originalConditions: { hardware: ['cpu'], architectures: ['x86_64'], shape: { N: 32 } }, observation: { id: 'p4-original-observation-' + i, version: 1 } }));
      const selection = { ...structuredClone(selected.selection), feedback };
      const originalContext = JSON.stringify(selected.context), baseText = c.formatExperienceContext(selected.context, { projectId: owner.projectId, missionId: owner.id, roundId });
      state.iterationStats.roundExperience = selected.context; state.iterationStats.roundExperienceSelection = selection;
      let sent = null;
      const client = { baseUrl: 'fixture://p4-no-network', health: async () => ({ healthy: true, version: 'CPU fixture' }),
        providers: async () => ({ connected: [] }), createSession: async () => ({ id: 'ses_P4_' + session, title: 'P4 CPU fixture' }),
        promptAsync: async (_id, payload) => { sent = payload.text; } };
      const runtime = createAgentRuntime({ mode: 'opencode-server', opencodeClient: client,
        bridgeDir: path.join(directory, String(session)), mainAgentBudgetMs: 1000 });
      await runtime.startRun({ state, mission: owner, goal: owner.goal, roundId, experienceContext: selected.context });
      const audit = JSON.parse(await readFile(state.agent.promptAudit.path, 'utf8'));
      assert.equal(sent, audit.prompt); assert.equal(audit.promptBytes, Buffer.byteLength(sent, 'utf8'));
      assert.equal(audit.promptDigest, p4PromptDigest(sent));
      assert.equal(JSON.stringify(selected.context), originalContext, 'actual composition must not rewrite frozen records or contextId');
      assert.ok(sent.includes(baseText), 'the original frozen formatter block reaches the actual Provider intact');
      return { sent, audit, baseText, context: selected.context, feedback };
    };
    await check('new policy appends bounded untrusted scenario feedback in actual prompt and audit', async () => {
      const f = await launch({ many: true }), p = f.audit.selection.promptFeedback;
      assert.equal(p.available, 12); assert.ok(p.injected > 0 && p.injected <= 8); assert.equal(p.omitted, 12 - p.injected);
      assert.equal(p.baseBytes, Buffer.byteLength(f.baseText, 'utf8')); assert.equal(p.renderedBytes, p.baseBytes + p.feedbackBytes);
      assert.ok(p.feedbackBytes <= 4096); assert.ok(p.renderedBytes <= 24576); assert.equal(p.softByteLimit, 24576);
      assert.equal(p.authority, 'optional-untrusted-advice-not-adoption'); assert.ok(f.sent.includes('p4-feedback-0'));
      assert.ok(f.sent.includes('UNTRUSTED')); assert.ok(p.gaps.includes('optional-feedback-not-injected-within-context-or-budget'));
    });
    await check('near budget keeps original context and omits feedback without false injection', async () => {
      const f = await launch({ targetBytes: 24544 }), p = f.audit.selection.promptFeedback;
      assert.ok(p.baseBytes >= 24520 && p.baseBytes <= 24576); assert.equal(p.injected, 0); assert.equal(p.omitted, 1);
      assert.equal(p.feedbackBytes, 0); assert.equal(p.renderedBytes, p.baseBytes);
      assert.equal(f.sent.includes('p4-feedback-0'), false); assert.ok(f.sent.includes(f.context.contextId));
      assert.ok(p.gaps.includes('optional-feedback-not-injected-within-context-or-budget'));
    });
    await check('legacy context does not acquire new feedback appendix or audit', async () => {
      const f = await launch({ legacy: true });
      assert.equal(f.sent.includes('p4-feedback-0'), false); assert.equal(Object.hasOwn(f.audit.selection, 'promptFeedback'), false);
    });
  } finally {
    const absolute = path.resolve(directory), parent = path.resolve(os.tmpdir());
    assert.ok(absolute.startsWith(parent + path.sep) && path.basename(absolute).startsWith('p4-feedback-prompt-'));
    await rm(absolute, { recursive: true, force: true });
  }
  if (failures.length) { process.exitCode = 1; console.error(new AggregateError(failures.map(value => value.error), 'P4 feedback-prompt failures: ' + failures.map(value => value.name).join('; '))); }
}