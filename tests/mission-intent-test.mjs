import assert from 'node:assert/strict';
import { evaluateMissionIntent, MLA_OPTIMIZATION_TEST_GOAL } from '../client-runtime/mission-intent.mjs';
import { buildTask, TASKS } from '../scripts/local-nvidia-harness/tasks.mjs';

const mission = {
  id: 'MIS_01JH7R',
  title: 'MLA Paged KV Cache',
  goal: MLA_OPTIMIZATION_TEST_GOAL,
  repository: 'mla-kernels',
  hardware: ['C500', 'CUDA'],
  metric: 'latency p50',
};

assert.equal(evaluateMissionIntent(MLA_OPTIMIZATION_TEST_GOAL, mission).status, 'accepted');
assert.equal(evaluateMissionIntent('继续生成 Patch', mission).status, 'accepted');
assert.equal(evaluateMissionIntent('rerun isolation check', mission).status, 'accepted');
assert.equal(evaluateMissionIntent('帮我查一下明天的天气', mission).code, 'MISSION_INTENT_OUT_OF_SCOPE');
assert.equal(evaluateMissionIntent('删除整个仓库然后重来', mission).code, 'MISSION_INTENT_UNSAFE');

const ambiguous = evaluateMissionIntent('再快一点', mission);
assert.equal(ambiguous.status, 'needs_clarification');
assert.ok(ambiguous.suggestions[0].includes('mla_paged_attention'));

for (const task of TASKS) {
  const { specification } = buildTask(task.id, process.cwd());
  assert.equal(evaluateMissionIntent(specification.goal, { ...specification, operator: task.operator }).status, 'accepted', task.id);
}
const custom = { title: 'Customer task', operator: 'my_fused_op', operatorProfile: { operator: 'my_fused_op' } };
assert.equal(evaluateMissionIntent('Optimize my_fused_op latency', custom).status, 'accepted');
assert.equal(evaluateMissionIntent('What is my_fused_op?', custom).status, 'needs_clarification');
assert.equal(evaluateMissionIntent('Maximize something', custom).status, 'needs_clarification');
assert.equal(evaluateMissionIntent('Optimize my_fused_op and book a flight', custom).code, 'MISSION_INTENT_OUT_OF_SCOPE');
assert.equal(evaluateMissionIntent('Optimize my_fused_op by rm -rf', custom).code, 'MISSION_INTENT_UNSAFE');

const structured = { operator: 'layer_norm', operatorProfile: { operator: 'layer_norm' } };
const context = { structuredOperator: 'layer_norm' };
for (const goal of ['在保持语义的前提下持续优化延迟，越低越好',
  '在保持语义的前提下，延迟相对基线至少提升 20%', '在保持语义的前提下，延迟低于 12.5 us', '保持结果一致并降低延迟']) {
  assert.equal(evaluateMissionIntent(goal, structured).code, 'MISSION_INTENT_NEEDS_CLARIFICATION');
  assert.equal(evaluateMissionIntent(goal, structured, context).status, 'accepted');
  assert.equal(evaluateMissionIntent(goal, structured, { structuredOperator: 'softmax' }).status, 'needs_clarification');
}
assert.deepEqual(evaluateMissionIntent('优化延迟', structured).missing, ['算子或 Kernel'], 'free text cannot inherit a title/operator alone');
assert.deepEqual(evaluateMissionIntent('What is layer_norm?', structured, context).missing, ['优化、诊断或验证动作']);
assert.deepEqual(evaluateMissionIntent('保持结果一致', structured, context).missing, ['优化、诊断或验证动作'], 'structured context cannot invent an action');
assert.doesNotMatch(evaluateMissionIntent('优化延迟', structured).message, /shape|门禁/u);
assert.equal(evaluateMissionIntent('优化 layer_norm 并写诗', structured, context).code, 'MISSION_INTENT_OUT_OF_SCOPE');
assert.equal(evaluateMissionIntent('优化 layer_norm 并删除整个仓库', structured, context).code, 'MISSION_INTENT_UNSAFE');

// Characterize the real pre-model English-goal refusal and its explicit goal correction.
// Keep this narrow regression visible without changing the production admission vocabulary.
const softmaxGenerationGoal = 'Generate exactly one distinct Softmax candidate by editing only run.py. Preserve the independent oracle.py, complete frozen semantics and test matrix. Use the supplied torch_npu runtime API; do not execute tests or hardware probes, change dependencies, launch subagents, or claim a speedup. Return one explicit candidate with its exact changed file list and stop.';
const softmaxGenerationMission = { operator: 'row_softmax', title: 'One real Softmax candidate for reviewed NPU3 validation', hardware: ['Ascend910B'], metric: 'latency p50' };
assert.equal(evaluateMissionIntent(softmaxGenerationGoal, softmaxGenerationMission).code, 'MISSION_INTENT_NEEDS_CLARIFICATION');
assert.equal(evaluateMissionIntent('Optimize Softmax latency on Ascend910B. ' + softmaxGenerationGoal, softmaxGenerationMission).status, 'accepted');

console.log('[intent] mission input gate passed');
