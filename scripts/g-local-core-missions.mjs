// Frozen Mission content for the local production-usability gate
// (`.dev_plan/Acagemm_Iteration_Plan_v1.md` §15.2, "G-LOCAL-CORE").
//
// G-LOCAL-CORE asks a different question than the default shared-GPU regression
// fixture in `scripts/e2e-shared-gpu-agent-iteration.mjs`. That default set is a
// control-flow fixture for the controlled experience study: its deliberately
// unreachable 99.9999% target keeps every round `reference`/`reject` and is what
// drives the automatic second round. G-LOCAL-CORE instead asks whether the
// production workflow — started from the official entry — can settle
// fully-correct new candidates on this machine, so its Missions need their own
// identities and reachable targets. The default set is not touched by any of
// this and stays byte-identical.
//
// This module is CONTENT ONLY, and pure: no I/O, no clock, no provider, no GPU.
// It defines which non-preset Missions the gate runs and what "beyond the frozen
// noise rule" means when the run is reported. Correctness matrices, the Gate,
// budgets, evidence and publication rules live where they already live and are
// not restated or relaxed here.
//
// Six operator families, two distinct specifications each — a specification is a
// different shape (and, for the reduction family, a different axis), never the
// same operator renamed.

export const G_LOCAL_CORE_MISSIONS_SCHEMA_VERSION = 'operator-studio.g-local-core-missions/v1';

// ---------------------------------------------------------------------------
// The frozen noise rule
// ---------------------------------------------------------------------------
//
// The measurement contract itself is frozen elsewhere (3 warmup + 10 repeats per
// settlement, primary metric `latency p50`, p50/p95 reported per profile). What it
// did not have is an explicit statement of how large a difference this machine can
// actually resolve. Plan §9.3 requires that rule to be frozen from the baseline's
// own repeated measurement BEFORE optimization starts, and never adjusted after
// seeing candidate results.
//
// So it was measured from production settlements that already existed at the
// time of freezing — same artifact, same runner, same shapes, no candidate
// involved. Two spreads matter and they are not the same number:
//
//   * within a settlement, p95/p50 of the same artifact: median 6.5%, p90 7.1%,
//     worst 20.0% over 98 retained baseline settlements. This is the floor for
//     "the candidate is distinguishable from itself".
//   * across settlements of the identical artifact: 14.3% max/min on the affine
//     32x256 baseline over 44 settlements. Comparing a candidate against a
//     baseline measured in a different settlement pays this too.
//
// 10% is frozen as the rule: above the p90 of the within-settlement spread,
// below the cross-settlement worst case, and far below the Mission target below.
// It is used for REPORTING the gate's result. It deliberately does not enter the
// accept gate: changing adoption semantics is a default-behavior change and is
// not this batch's business.
//
// The settling rule added on 2026-09-22 changes WHICH settlement of the scored
// profile is scored — whole settlements are retaken until two consecutive ones
// agree — and not the resolution of a settlement, which is what both spreads above
// were measured from. So the rule stays where it was frozen: still above the same
// within-settlement p90 (7.1%), and now conservative rather than tight on the
// across-settlement side, since the across-settlement component is what settling
// exists to remove. It is deliberately NOT reduced to match: lowering a frozen
// reporting threshold after seeing which way the settling rule moved the numbers
// is exactly the adjustment §9.3 forbids.
export const G_LOCAL_CORE_NOISE_RULE = Object.freeze({
  schemaVersion: 'operator-studio.g-local-core-noise-rule/v1',
  relativeImprovement: 0.10,
  basis: 'same-artifact p95/p50 within one settlement (3 warmup + 10 repeats, unchanged by settling), measured in retained production settlements before any candidate was judged',
  acrossSettlementBasis: 'measured under the pre-settling contract (first settlement of a fresh process); retained as an upper bound on "unresolvable", not as the current expectation',
  observedWithinSettlementSpread: Object.freeze({ settlements: 98, median: 0.0647, p90: 0.0714, max: 0.2 }),
  observedAcrossSettlementSpread: Object.freeze({ settlements: 44, maxOverMin: 0.1429 }),
  // Why the spread above is mostly not thermal noise: the reported p50 is
  // quantized. Repeated runs of the SAME affine artifact land on exactly 14.336
  // and 15.360 microseconds, i.e. on a ~1.024 microsecond timer tick, so one tick
  // is 7.14% of 14.336 — which is the p90 within-settlement spread itself. The
  // rule is therefore set above a resolution floor, not above a fuzzy bound, and
  // it is a reporting threshold only: it never enters the accept Gate's decision.
  quantumNote: 'reported p50 quantized to ~1.024us; one tick = 7.14% of 14.336us = the observed p90 spread',
});

// Relative improvement a Mission must reach to be adopted. It sits above the
// frozen noise rule (0.10) so that a distinguishable gain and an adoptable gain
// are two separate, separately reported facts.
export const G_LOCAL_CORE_TARGET_RELATIVE_IMPROVEMENT = 0.2;

// ---------------------------------------------------------------------------
// Families
// ---------------------------------------------------------------------------

// Every baseline is an honestly naive v0 for its family: it computes the right
// answer with the obvious PyTorch expression. The ones marked with a redundant
// device copy also do one avoidable full-tensor `clone()`, which is the headroom
// the Mission is pre-calibrated to have. The two `near-optimal` specifications
// deliberately omit it: their baseline already is the expression a reasonable
// implementation would write, which is what makes them the "no gain is the
// correct answer" cases.
const FAMILIES = {
  affine: {
    title: 'elementwise affine + ReLU',
    inputs: `def inputs_for(rows, cols):
    value = _x(rows, cols)
    return {'x': value, 'y': value.flip(-1)}`,
    expression: () => "torch.relu(inputs['x'] * 1.25 + inputs['y'] * 0.75 - 0.125)",
  },
  reduction: {
    title: 'product reduction over one axis',
    inputs: `def inputs_for(rows, cols):
    value = _x(rows, cols)
    return {'x': value, 'y': value.flip(-1)}`,
    expression: (spec) => `(inputs['x'] * inputs['y']).sum(dim=${spec.axis})`,
  },
  normalization: {
    title: 'root-mean-square normalization over the last axis',
    inputs: `def inputs_for(rows, cols):
    value = _x(rows, cols)
    return {'x': value}`,
    expression: () => "inputs['x'] * torch.rsqrt((inputs['x'] * inputs['x']).mean(dim=-1, keepdim=True) + 1e-5)",
  },
  softmax: {
    title: 'row-wise softmax',
    inputs: `def inputs_for(rows, cols):
    value = _x(rows, cols)
    return {'x': value}`,
    expression: () => "torch.softmax(inputs['x'], dim=-1)",
  },
  gemm: {
    title: 'matrix multiply with bias',
    inputs: `def inputs_for(rows, cols):
    weight = torch.linspace(-1.0, 1.0, _K * cols, device='cuda', dtype=torch.float32).reshape(_K, cols)
    return {'x': _x(rows, _K), 'w': weight, 'b': torch.linspace(-0.5, 0.5, cols, device='cuda', dtype=torch.float32)}`,
    prelude: (spec) => `\n_K = ${spec.k}\n`,
    expression: () => "inputs['x'] @ inputs['w'] + inputs['b']",
  },
  transpose: {
    title: 'transpose and materialize',
    inputs: `def inputs_for(rows, cols):
    value = _x(rows, cols)
    return {'x': value}`,
    expression: () => "inputs['x'].transpose(0, 1).contiguous()",
  },
};

const SPECS = [
  { id: 'affine@32x256', family: 'affine', rows: 32, cols: 256, headroom: 'calibrated' },
  { id: 'affine@256x512', family: 'affine', rows: 256, cols: 512, headroom: 'calibrated' },
  { id: 'reduction@64x256-dim1', family: 'reduction', rows: 64, cols: 256, axis: 1, headroom: 'calibrated' },
  { id: 'reduction@128x64-dim0', family: 'reduction', rows: 128, cols: 64, axis: 0, headroom: 'calibrated' },
  { id: 'normalization@64x256', family: 'normalization', rows: 64, cols: 256, headroom: 'calibrated' },
  { id: 'normalization@256x128', family: 'normalization', rows: 256, cols: 128, headroom: 'near-optimal' },
  { id: 'softmax@64x512', family: 'softmax', rows: 64, cols: 512, headroom: 'calibrated' },
  { id: 'softmax@512x64', family: 'softmax', rows: 512, cols: 64, headroom: 'calibrated' },
  { id: 'gemm@m64-k128-n128', family: 'gemm', rows: 64, cols: 128, k: 128, headroom: 'calibrated' },
  { id: 'gemm@m256-k64-n256', family: 'gemm', rows: 256, cols: 256, k: 64, headroom: 'calibrated' },
  { id: 'transpose@64x128', family: 'transpose', rows: 64, cols: 128, headroom: 'calibrated' },
  { id: 'transpose@16x1024', family: 'transpose', rows: 16, cols: 1024, headroom: 'near-optimal' },
];

const sourceFor = (spec) => {
  const family = FAMILIES[spec.family];
  const expression = family.expression(spec);
  const redundantCopy = spec.headroom === 'calibrated';
  const runBody = redundantCopy
    ? `    # Initial implementation deliberately does one redundant device copy.\n    value = ${expression}\n    return value.clone()`
    : `    return ${expression}`;
  return `import torch

${family.prelude ? family.prelude(spec).trim() + '\n\n' : ''}def _x(rows, cols):
    return torch.linspace(-2.0, 2.0, rows * cols, device='cuda', dtype=torch.float32).reshape(rows, cols) + 3.0


${family.inputs}


def get_inputs():
    return inputs_for(${spec.rows}, ${spec.cols})


def get_test_cases():
    return [
        {'name': 'minimal', 'category': 'minimal', 'inputs': inputs_for(1, 1)},
        {'name': 'representative', 'category': 'representative', 'inputs': get_inputs()},
        {'name': 'boundary', 'category': 'boundary', 'inputs': inputs_for(2, 32)},
        {'name': 'ragged', 'category': 'ragged', 'inputs': inputs_for(3, 17)},
    ]


def get_benchmark_inputs():
    return [{'name': 'primary', 'inputs': get_inputs()}, {'name': 'small', 'inputs': inputs_for(2, 32)}]


def reference(inputs):
    return ${expression}


def run(inputs):
${runBody}
`;
};

// The percent shown in the goal is derived from the frozen target so the two can
// never disagree.
const targetPercent = (value) => `${Number((value * 100).toFixed(4))}%`;

const goalFor = (spec) => `优化 ${spec.family} GPU 算子 run.py 的 run(inputs)，FP32，shape=${spec.rows}x${spec.cols}，latency p50 相对 baseline 提升至少 ${targetPercent(G_LOCAL_CORE_TARGET_RELATIVE_IMPROVEMENT)}，通过 4/4 Correctness 和 Full Benchmark。只修改 run.py 中的实现，不改 reference/get_test_cases/get_benchmark_inputs，不改测试矩阵；禁止本地跑测试、安装依赖、使用网络、修改工作区外文件。候选必须是有界真实 Diff，由系统统一 GPU 队列验证。达到目标即应被采纳；没有真实收益时保持不变也是正确结果。`;

const build = (spec) => Object.freeze({
  id: spec.id,
  family: spec.family,
  spec: spec.id.slice(spec.id.indexOf('@') + 1),
  title: `${spec.family} ${FAMILIES[spec.family].title} ${spec.rows}x${spec.cols}`,
  operator: `generic_${spec.family}`,
  rows: spec.rows,
  cols: spec.cols,
  axis: spec.axis ?? null,
  k: spec.k ?? null,
  headroom: spec.headroom,
  targetRelativeImprovement: G_LOCAL_CORE_TARGET_RELATIVE_IMPROVEMENT,
  goal: goalFor(spec),
  source: sourceFor(spec),
});

export const G_LOCAL_CORE_MISSIONS = Object.freeze(SPECS.map(build));

export const G_LOCAL_CORE_FAMILIES = Object.freeze([...new Set(SPECS.map((spec) => spec.family))]);
export const G_LOCAL_CORE_SPECS_PER_FAMILY = 2;
export const G_LOCAL_CORE_MISSION_COUNT = G_LOCAL_CORE_MISSIONS.length;

const BY_ID = new Map(G_LOCAL_CORE_MISSIONS.map((mission) => [mission.id, mission]));

// A driver family entry is `family@spec` exactly as frozen above: an unknown or
// misspelled entry is an error, never a silently different Mission.
export const localCoreMissionForEntry = (entry) => BY_ID.get(String(entry ?? '').trim()) || null;

export const localCoreObjective = (mission) => Object.freeze({
  mode: 'threshold',
  metric: 'latency p50',
  direction: 'minimize',
  targetRelativeImprovement: mission.targetRelativeImprovement,
});

// `observed` improvement of a candidate against the baseline it was measured
// against, as a relative fraction. `minimize` direction only, matching every
// Mission in this set.
export const relativeImprovement = (candidateValue, baselineValue) => {
  const candidate = Number(candidateValue);
  const baseline = Number(baselineValue);
  if (!Number.isFinite(candidate) || !Number.isFinite(baseline) || baseline <= 0) return null;
  return (baseline - candidate) / baseline;
};

export const isBeyondNoise = (improvement) => Number.isFinite(improvement)
  && improvement > G_LOCAL_CORE_NOISE_RULE.relativeImprovement;
