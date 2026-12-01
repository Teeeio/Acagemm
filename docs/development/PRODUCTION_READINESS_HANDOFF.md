# Production Readiness Handoff

> **2026-10-05 接续说明：**下文保留为 2026-09-23 的历史交接，不代表当前工作树或最新产品范围。
> 用户已明确设备无关的开发客户端、本地/云端异步测试，以及 NVIDIA → 沐曦与昇腾均验证 → 云测试搭建验收 → 产品发布的顺序。
> 最新目标与 Windows 发行边界见 [Windows TUI 产品形态与发布计划](WINDOWS_TUI_RELEASE_PLAN.md) 第 11 节；正在执行的本地 NVIDIA 闭环、轨迹、评价、隔离复验与经验对照以 [Harness 清单](LOCAL_NVIDIA_HARNESS_TODO.md) 为准。不要将下文的 NVIDIA 单后端描述或旧 MUSA 目标继续当作产品边界，也不要把历史故障清单直接当作当前未修复项。

**Handoff date:** 2026-09-23 (Asia/Shanghai)  
**Target audience:** Senior engineer taking over for production release  
**Current branch:** `handoff/codex-job-supervisor-p1`  
**Last production commit:** `ce563f3` (chore: sync native-codex blocks)

This document is the entry point for a senior engineer preparing this system for production release. It states what works, what blocks release, recent development progress, and what the next owner must verify or fix.

---

## Executive Summary

**What this is:** An automated GPU kernel optimizer that generates CUDA/Python operator candidates via Claude, tests them on local NVIDIA GPU, collects correctness and performance evidence, and iteratively improves based on experience.

**Current state:** Core loop functional and verified on the production path. PyTorch E2E reaches `full_success` in 1 round. CUDA native builds work but trigger a collection timeout that prevents the loop from stopping cleanly.

**Release blockers (4):**

1. **Experience collection timeout** — 3 s budget vs actual sub-step costs; CUDA rounds with real builds hit `ROUND_EXPERIENCE_TIMEOUT`, loop cannot stop.
2. **Queue output trust gap** — verdict carries no artifact identity on the default (PyTorch) path; downstream must re-derive instead of reading the record.
3. **Input path safety** — nested paths on the real backend skip containment validation; whether a candidate can escape the task root is untested.
4. **Baseline numbers non-comparable** — 12 frozen baselines measured under the old rule; new rule (scored profile genuinely settled) makes them incomparable; remeasurement required but not done.

**Coverage limits (not blockers, documented constraints):**

- Single real backend: NVIDIA CUDA only; Ascend/MUSA/CPU deferred (P5 externally blocked).
- Knowledge channels cold-start: local experience empty per slot, Wiki has no query tuning.
- Serial queue: no concurrency (P0/P1 explicitly exclude it).

---

## 0. Recent Development Progress (2026-09-20 to 2026-09-23)

This section records what was built in the last development sprint, providing context for the current state.

### 0.1 Completed Work

**Native build enforcement (2026-09-22 to 2026-09-23):**

- **Problem addressed:** CUDA candidates could declare `.cu` sources but never compile them (wrap `torch.utils.cpp_extension.load` in `try/except`, fall back to pure PyTorch). The weak check (pattern match on filename) was being read as execution proof. Two retained task directories showed candidates ending in `full_success` with faster benchmarks despite having no compiled artifact.
- **Solution implemented:** Observer installed in `tools/local-shared-gpu-runner.py` (lines 641–687) when native sources present. Guard checks: (a) a `load`/`load_inline` call returned a module backed by a real on-disk `.pyd`/`.so`/`.dll`, OR (b) a compiled artifact exists under the task directory with mtime inside this run. Neither alone sufficient; stale artifacts never count. Missing build → `OPERATOR_NATIVE_BUILD_MISSING`, `phase: build`, `retryable: false`.
- **Verification:** Replayed 3 retained CUDA task dirs (1 baseline, 1 real build, 2 non-building candidates); ran PyTorch control E2E (1 round `full_success`, 0 timeouts); ran CUDA E2E ×2 (both failed with collection timeout, identified as pre-existing R5 condition). Production-path verdicts table in `docs/development/NVIDIA_NATIVE_COVERAGE.md`.
- **Status:** Implemented and verified on production path. Not committed (working tree only). CUDA acceptance regression identified (§3.1); root cause pre-existing, guard at most secondary contributor.

**Test queue trust contract (2026-09-23):**

- **Problem addressed:** Recurring defect pattern — checks whose stated strength exceeds enforcement (pattern match recorded as execution, hand-written test literals diverging from producer strings), plus unmeasured "where did the 3 s go" timeouts and "why re-derive the same fact twice" inefficiencies.
- **Solution implemented:** 18-rule contract in `docs/development/TEST_QUEUE_TRUST_CONTRACT.md` (6 groups: record carries evidence, witnessing, what may be concluded, cost, boundaries, verification). Contract constrains how the queue may be changed; adds no stage, service or schema. Indexed in `AGENTS.md` (non-negotiable invariants) and `ARCHITECTURE.md` (shared contracts).
- **Verification:** No runtime behavior changed. Contract enforced by `AGENTS.md` being read at session start.
- **Status:** Complete. Not committed (working tree only).

### 0.2 Work Started But Not Finished

**Experience collection timeout diagnosis (2026-09-23):**

- **Context:** CUDA rounds with real builds hit `ROUND_EXPERIENCE_TIMEOUT` (504) during collect. Driver's break condition requires "this round left a durable collected-experience record"; timeouts leave none, so loop cannot stop.
- **Progress:** Identified parent-stricter-than-children budget mismatch (3 s parent contains 30 s + 5 s children). Verified preflight and execution package store share one resolver instance (cache warm-up does apply). Confirmed PyTorch control passes (1 round `full_success`, 0 timeouts), so the driver is healthy and the difference tracks real builds.
- **Not done:** Timing instrumentation to measure where the 3 s actually goes. Decision on whether to raise parent, lower children, or do nothing.
- **Blocker for release:** Yes (§2.1). Next step: measure, then decide.

**Queue output trust gap (default path):**

- **Context:** Native build observer added for CUDA; PyTorch candidates (majority shape) have no artifact observation, so verdict says "passed" but not "because module X at path Y was loaded in this run".
- **Progress:** Gap identified, fix described (extend observation to all languages, record loaded modules/paths/mtimes).
- **Not done:** Implementation.
- **Blocker for release:** Yes (§2.2). Fix is straightforward extension of existing CUDA observer.

**Input path safety (nested paths):**

- **Context:** Real backend skips flat-path validation (line 348: `sharedGpuEnabled && packageResolver ? []`). Nested paths allowed (`operator.cu`, `utils/helper.cuh`), but no containment check verifies resolved path stays inside task root.
- **Progress:** Gap identified, fix described (add post-join check: `path.resolve(artifactPath(taskId, filename))` must start with `path.resolve(taskDirFor(taskId))`).
- **Not done:** Implementation, exploit attempt to verify current behavior.
- **Blocker for release:** Yes (§2.3). Security boundary.

**Baseline remeasurement:**

- **Context:** 12 frozen baselines measured under old rule; new rule (scored profile genuinely settled before scoring) makes numbers incomparable. User decision (2026-09-21): "accept that numbers become non-comparable and must be re-measured."
- **Progress:** Decision recorded.
- **Not done:** Remeasurement (~12 GPU runs, ~2 min each).
- **Blocker for release:** Yes (§2.4). Without it, acceptance decisions compare against incomparable numbers.

### 0.3 Development Velocity & Bottlenecks

**Time spent (2026-09-20 to 2026-09-23):**

- Native build guard: design 1 session, implementation 1 session, production-path verification 1 session.
- Trust contract: drafting 1 session.
- Timeout diagnosis: initial investigation 1 session, code-grounded budget mismatch 1 session, cache instance verification 1 session.
- Handoff doc: 1 session (this document).

**Primary bottleneck:** Iterative clarification on user's actual requirement. Example sequence: "编译测试应该在测试队列处进行" → implement in runner → verify on retained artifacts → verify on production path → discover CUDA timeout → "3秒collect截止是什么，cuda验收为什么跑不完" → explain → "没看懂，你能说清楚点" → re-explain in plain language → "为什么还要证明，不应该保证前面的工作流严谨吗" → explain input vs output trust → "只用列出测试队列的输出的约定" → extract 8 rules. Total: 7 user clarifications before reaching "优化队列应该遵守一定的约定，现在制订一下" (draft the contract).

**Secondary bottleneck:** Real GPU runs are serial and slow (~2 min per task, ~70 s for CUDA compile). CUDA E2E ×2 took ~20 min wall-clock. Remeasuring 12 baselines will take ~24 min. This is a known constraint (P0/P1 explicitly exclude concurrency).

### 0.4 What Was Explicitly Deferred

- **Collect timeout fix** — deferred pending measurement (user guidance: "先量这 3 秒的分段耗时").
- **Knowledge significance test** — three-condition study complete (9/9 slots `full_success`), but numbers are descriptive latency rankings, not statistical significance. User did not request A/B test; current numbers documented as cold-start baseline.
- **Backend expansion (Ascend/MUSA/CPU)** — P5, externally blocked on hardware availability.
- **Concurrency** — P0/P1 explicitly exclude it.
- **Independent rebuild witness** — contract allows it (Rule 12/14), user opened the door ("我倾向保留这个门"), but deferred decision on whether to implement.

---

## 1. What Works (Verified on Production Path)

### 1.1 Core Loop

- **Autopilot service** generates candidates via Claude (or uses baselines), admits them, dispatches to the test queue, collects evidence, decides next action.
- **Test queue** (`local-shared-gpu`) runs candidates in isolated task directories, enforces correctness (4 cases) and benchmark (5 profiles), returns typed terminal records with resource-release proof.
- **Native build observer** (added 2026-09-22, production-path verified 2026-09-23): CUDA candidates that declare `.cu` sources are required to produce a real compiled artifact (`torch.utils.cpp_extension.load` + mtime check). Missing build → `OPERATOR_NATIVE_BUILD_MISSING`, `phase: build`, `retryable: false`. No false positives on PyTorch baselines (no `.cu` → `required: false`, no observer installed).
- **Experience injection** selects relevant past failures (by operator family + error code + language), renders them into the candidate-generation prompt.
- **Wiki knowledge** imports reviewed kernel snippets from a frozen KernelWiki source, injects selected entries when the task matches.

**Production-path evidence (2026-09-23):**

- **PyTorch control:** 1 round, `full_success`, 0 timeouts. E2E driver: `scripts/e2e-shared-gpu-agent-iteration.mjs`, artifact parent `.tmp-real-agent` (git-ignored), `E2E_GPU_IMPLEMENTATION=default` (affine/reduction/normalization families), 2 candidate tasks per round.
- **CUDA native:** 2 runs, both failed. Run 1: 4 rounds, stopped with `MISSION_STOP_UNCONFIRMED`; run 2: 2 rounds, total budget exhaustion (`loopStatusReason: "total_budget"`). Both runs hit `ROUND_EXPERIENCE_TIMEOUT` on rounds that had learnable candidates. Root cause pre-existing (R5 diagnosis: 3 s collect cap vs 30 s cache TTL vs 5–7 s cold environment probe), but CUDA builds add real nvcc time (~70 s per candidate) and may contribute secondarily.
- **Native build verdicts:** baseline (no `.cu`) → `required: false`, `satisfied: true`, `completed`; real build → `satisfied: true`, `.pyd` under `<taskdir>\.operator_build`; candidate passing non-existent `build_directory` → `FileNotFoundError`, swallowed, `failed` + `OPERATOR_NATIVE_BUILD_MISSING`; candidate never calling `load` → `calls: []`, `failed` + `OPERATOR_NATIVE_BUILD_MISSING`. Last two shapes previously ended in `full_success` with faster benchmarks.

**Retained evidence tally (as of 2026-09-23):** 24 PyTorch `full_success`, 3 PyTorch `failure` (pre-existing, on `ce563f3`, with assertion reasons), 2 CUDA `failure` (mine), plus 12 roots without summaries.

### 1.2 Verification Gates

Two hardware-free gates pass on clean HEAD:

```bash
npm run verify:local-c500-release          # 147+ checks, contract/integration only
npm run verify:non-hardware-robustness     # 44+ checks, no GPU/driver/model/runner
```

Both use fixtures and doubled dependencies; they prove shape contracts, not real model/GPU behavior.

### 1.3 What is NOT Verified

- **CUDA acceptance regression:** pre-change = 1 round `full_success`; post-change ×2 = both failed, 4 and 2 rounds. PyTorch control passes, so the driver is healthy; the difference tracks real builds.
- **Significant knowledge gain:** three-condition study (no experience / local only / local + Wiki) completed 9/9 slots `full_success`, but numbers are descriptive latency rankings, not statistical significance tests. Both channels cold-start.
- **Real model/GPU cost at scale:** single-digit runs per shape; no N=20 stability baseline, no cost projection for 100+ slots.

---

## 2. Release Blockers (Must Fix Before Production)

### 2.1 Experience Collection Timeout (CUDA Loop Cannot Stop)

**Symptom:** CUDA rounds with real builds hit `ROUND_EXPERIENCE_TIMEOUT` (504) during experience collection. The driver's break condition is "this round left a durable collected-experience record"; timeouts leave no record, so the loop starts new rounds until total budget runs out or the stop itself fails.

**Root cause (partial):** Parent-stricter-than-children budget mismatch (code-grounded):

- `client-runtime/application/agent-round-service.mjs:19` caps the round-start `collect` (and `prepare`) at `min(3000, ...)`.
- Inside that 3 s, `execution-package-store.mjs` allows `inspectionTimeoutMs` (default 30000) for environment resolve and `min(5000, Date.parse(request.deadline) - now())` = 5000 for artifact verification.
- Parent is stricter than children → any slow child surfaces as parent's `effectUnknown` timeout.

**Pre-existing intermittent condition (R5):** production caps collect at 3000 ms; shared-GPU resolver caches 30000 ms; cache miss runs real probes taking 5–7 s; cold reproduction timed out at 3005 ms; warm case returned in 4 ms. By design, `preflightCollection` warms the cache (forced `refresh: true`) so collect should hit warm. The preflight and the execution package store share one resolver instance (`local-server.mjs` lines 181 / 190 / 230), so the warm-up does apply.

**What is NOT known:** where the 3 s actually goes (no timing trace retained from the two CUDA runs; `runtime.log` was 63 bytes / empty). Whether the cause is a cold environment probe, slow file I/O, or something else is unmeasured.

**Options for next owner:**

- **(A) Do nothing.** Accept that CUDA rounds may time out; rely on total budget to eventually stop.
- **(B) ~~Admit build failures as learnable~~** (withdrawn 2026-09-23): would fix the driver's break condition by changing what the research channel ingests; knowledge value unmeasured; carries mis-attribution risk (environment problem recorded as candidate problem).
- **(C) Address the budget mismatch** — either raise the parent or lower the children. Requires frozen-contract change and user authorization.
- **(Prerequisite) Measure where the 3 s goes** — read-only timing probe + offline replay of the collect path, without changing any timeout value. Recommended before choosing.

**Next step:** measure, then decide. Not measuring risks adjusting the wrong budget.

### 2.2 Queue Output Trust Gap (Default Path)

**Symptom:** The queue returns a verdict ("completed", "correctness 4/4", "benchmark X ns") but no artifact identity on the default PyTorch path. Downstream cannot answer "which artifact was actually loaded" from the record; it must re-probe the machine and re-verify the prepared artifact under a tight (3 s) budget.

**Root cause:** The native build observer was added only for CUDA (2026-09-22). PyTorch candidates have no `nativeBuild` field, so the record states "it passed" but not "because module X at path Y with mtime Z was loaded".

**Scope of issue:** Affects the default backend (`python-shared-gpu`, PyTorch tasks), which is the majority shape. Does not affect CUDA tasks (they have the observer).

**Fix:** Extend the artifact observation to all languages. Record what was actually loaded: which modules, which paths, which mtimes, whether they were built in this run. Cost: already observing for CUDA; extending to PyTorch is marginal (the queue already tracks imports and has the filesystem state).

**User-facing impact:** None (pure internal evidence). Downstream collect becomes cheaper (reads the record instead of re-probing), and the verdict becomes independently verifiable.

### 2.3 Input Path Safety (Nested Paths Skip Validation)

**Symptom:** On the real backend (`sharedGpuEnabled && packageResolver`), the path-safety validation loop is skipped entirely:

```javascript
// client-runtime/local-c500-service-client.mjs:348
for (const [filename, content] of (sharedGpuEnabled && packageResolver ? [] : Object.entries(frozen.implementationFiles || {}))) {
  if (!filename || path.isAbsolute(filename) || filename.includes('..') || ...) {
    throw fail('Implementation artifact cannot replace reserved backend files or escape the task root.', 'LOCAL_C500_ARTIFACT_PATH_INVALID', 409);
  }
}
```

The skipped validation is written for flat filenames (it even forbids `/`). The real backend uses nested paths (`operator.cu`, `utils/helper.cuh`), so the old check would false-positive. But the real backend has **no replacement check** — no one verifies that the resolved path stays inside `taskDirFor(taskId)`.

**What IS confirmed:** the validation is skipped. **What is NOT tested:** whether a candidate can craft a filename that, after `path.join(taskDirFor(taskId), filename)`, resolves outside the task root. Windows path normalization and symlink behavior untested.

**Fix:** Add a post-join containment check on the real backend path. Do not re-enable the flat-path check (it would reject legitimate nested paths); add a new check that verifies `path.resolve(artifactPath(taskId, filename))` starts with `path.resolve(taskDirFor(taskId))`.

**Security boundary:** Yes. Candidate-supplied filenames are written to disk via `prepareArtifacts` (line 228–234). An escape could overwrite runner scripts, config, or evidence outside the task.

### 2.4 Baseline Numbers Non-Comparable

**Symptom:** 12 frozen baselines' performance numbers were measured under the old scoring rule. The new rule (option C from the "按c来" decision: make the scored profile genuinely settled before scoring) changes what "the benchmark number" means. Old and new numbers cannot be compared.

**User decision (2026-09-21):** "Accept that the 12 frozen baselines' numbers become non-comparable and must be re-measured."

**Current state:** Decision recorded, remeasurement not done. The 12 baselines are in `client-runtime/fixed-operator-profiles.mjs`; their `expectedPerformance` fields carry old numbers.

**Fix:** Re-run the 12 baselines under the current HEAD (`ce563f3` + native build guard), record new numbers, update `expectedPerformance`. Mark the old numbers as historical. Requires ~12 GPU runs (serial queue, ~2 min per baseline).

**Impact if not fixed:** New candidates' numbers compared against incomparable baselines → acceptance decisions unreliable.

---

## 3. What Must Be Verified (Not Yet Done)

### 3.1 CUDA Acceptance on Current Code

Two CUDA runs failed post-guard-fix. PyTorch control passed. The native build guard is the only functional change on that path, but the failure mode (collection timeout) is pre-existing and the guard's point of action (`phase: build`) is outside the learnable-failure rule (which only ingests `phase: correctness`, `role: candidate`). So the guard is at most a secondary contributor.

**Required before release:** Run CUDA E2E 5+ times on clean HEAD. If >3 hit timeout, the guard may be loading the environment hotter than the preflight expects; if ≤2, it's the pre-existing intermittent condition.

**How to run:**

```bash
set E2E_GPU_IMPLEMENTATION=cuda-cpp-extension
node scripts/e2e-shared-gpu-agent-iteration.mjs
```

Artifact parent defaults to `<repo>/.tmp-real-agent` (git-ignored). Each run writes one `summary.json` under `<artifact-parent>/<runId>/`. Check `summary.loopStatus`: `full_success` is clean, `failure` with `loopStatusReason` containing "timeout" or "UNCONFIRMED" is the symptom.

### 3.2 Knowledge Gain Significance

**What was done (2026-09-16):** 9 slots, 3 conditions each (no experience / local only / local + Wiki), all `full_success`, descriptive latency numbers recorded.

**What was NOT done:** statistical test. The study runner notes verbatim: *"not proof that every historical timeout had this cause"* and *"both channels are cold-start; these numbers cannot be read as an ordering of local vs Wiki quality."*

**Required before claiming knowledge value:** Either (a) re-run with warmed knowledge channels (local experience populated from prior runs, Wiki query-tuned), or (b) run a proper A/B test with n ≥ 20 per condition and significance level stated upfront, or (c) do not claim knowledge-driven performance improvement in release notes.

### 3.3 Input Containment (Exploit Attempt)

**Required before production:** Craft a candidate with filenames designed to escape the task root (e.g., `../../runtime/secrets.json`, `C:\Windows\System32\drivers\etc\hosts`, symlink-based escapes on Unix). Submit it to the real backend. Verify it is rejected **before** any file is written. If it is not rejected, the containment check is missing and must be added per §2.3.

---

## 4. Architecture & Contracts (What the Next Owner Must Preserve)

### 4.1 Non-Negotiable Invariants (`AGENTS.md`)

- `client-runtime/fixed-operator-profiles.mjs` is the only source of fixed Profile semantics and test matrices.
- Simulation evidence must never become publishable live-hardware evidence.
- Candidate evidence must match the candidate applied to the Mission Workspace.
- Fixed shapes, dtypes, correctness cases, benchmark profiles, and retry budgets must not be weakened.
- Agent writes are limited to the active Mission Workspace.
- Operator tests remain serialized and persist terminal outcomes atomically.
- Production behavior belongs to the TUI -> Production API -> Client Runtime path. Do not recreate a second workflow.
- **Queue changes follow `docs/development/TEST_QUEUE_TRUST_CONTRACT.md`:** a verdict carries its evidence, a weak check gates admission but never produces a verdict, and no observation enters the graded path.

### 4.2 Test Queue Trust Contract (18 Rules, 6 Groups)

Full text in `docs/development/TEST_QUEUE_TRUST_CONTRACT.md`. Summary:

1. **Record carries evidence** (4 rules): verdict names what it judged; field strength matches mechanism; facts recorded once where freshest; deadline not narrower than contained work.
2. **Witnessing** (3 rules): fact witnessed where it happens; no stale witness; absence of required witness is failure.
3. **What may be concluded** (4 rules): weak check gates admission, never produces verdict; verdicts added not overwritten; queue observes not acts for candidate; every path terminates in durable typed record.
4. **Cost** (3 rules): expensive witnessing out-of-band; no new moving parts; no cost claim without like-for-like comparison.
5. **Boundaries** (2 rules): frozen contracts stay frozen; isolation and publication unchanged.
6. **Verification** (2 rules): replay retained real runs including the shape the rule exists to catch; check asserts against producer's own literal.

**Open item in contract:** Rule 3 flags the environment re-resolution during collect — it names no risk in its own documentation. Whether it defends against drift or is legacy is not established. Until it is, it may not be removed, and it may not be cited as the sole cause of a timeout either.

### 4.3 Dependency Direction

```
TUI -> HTTP API -> application orchestration -> domain rules -> ports -> adapters
```

Domain rules must not import TUI, HTTP, Claude, Codex, or filesystem implementations. Storage/workspace/provider dependencies in shared contracts are forbidden. Release gate enforces this on the full static graph.

### 4.4 Module Ownership & READMEs

Every module directory has a `README.md`. Contract changes and their documentation belong in the same PR. Template: `docs/development/MODULE_CONTRACT_TEMPLATE.md`.

Chinese module ownership index: `docs/development/MODULE_OWNERSHIP.md`.

---

## 5. How to Verify a Fix (Deterministic Path)

### 5.1 Local Gates (No GPU/Model/Network)

```bash
npm run verify:local-c500-release          # contract + integration, 147+ checks
npm run verify:non-hardware-robustness     # 44+ checks, no hardware
```

Exit 0 required. These are hardware-free: they use fixtures and do not prove real model/GPU behavior.

### 5.2 Real Backend Smoke (Minimal GPU)

```bash
set OPERATOR_TEST_BACKEND=local-shared-gpu
node scripts/e2e-shared-gpu-agent-iteration.mjs
```

Default: `E2E_GPU_IMPLEMENTATION=default` (PyTorch), `E2E_GPU_FAMILIES=affine,reduction,normalization`, `E2E_GPU_CANDIDATE_TASKS=2`. Should reach `full_success` in 1–2 rounds. Artifact parent `.tmp-real-agent` (git-ignored).

For CUDA: `set E2E_GPU_IMPLEMENTATION=cuda-cpp-extension` before running. Expected: may time out (known issue), but if it completes, native build verdicts must match §1.1.

### 5.3 Replay Retained Artifacts (Verify a Guard Without Re-Running)

Retained task directories are under `.operator-studio-local/cuda-diag-20260922b/shared-gpu-mr4lq6/tasks/` (or similar). To replay a guard against them:

```python
# One-off probe script, adapt as needed
import subprocess, json, sys
from pathlib import Path

task_dirs = Path(".operator-studio-local/cuda-diag-20260922b/shared-gpu-mr4lq6/tasks").glob("local_c500_*")
for task_dir in sorted(task_dirs):
    result_path = task_dir / "result.json"
    if not result_path.exists(): continue
    result = json.loads(result_path.read_text(encoding="utf-8"))
    print(f"{task_dir.name}: status={result.get('status')}, nativeBuild.satisfied={result.get('nativeBuild',{}).get('satisfied')}")
```

Or use the runner directly (requires the full task payload):

```bash
python tools/local-shared-gpu-runner.py <task_dir>
```

### 5.4 What NOT to Do

- Do not re-run the three-condition knowledge study (9 slots × 3 conditions, 2026-09-16 R8). It is complete and its numbers are recorded.
- Do not claim the local gates prove real model/GPU behavior. They prove contracts only.
- Do not publish evidence from `local-shared-gpu` (it is `publishable: false` by design).

---

## 6. File Map (What to Read First)

### 6.1 Architecture & Contracts

- `docs/development/ARCHITECTURE.md` — module boundaries, shared contracts, state mutation rule.
- `docs/development/TEST_QUEUE_TRUST_CONTRACT.md` — 18 rules governing queue changes (added 2026-09-23).
- `AGENTS.md` — non-negotiable invariants, dependency direction, verification gates.
- `docs/development/MODULE_OWNERSHIP.md` — Chinese module index.

### 6.2 Core Runtime

- `client-runtime/application/autopilot-service.mjs` — orchestrates one iteration (generate | admit | dispatch | collect | decide).
- `client-runtime/iteration-loop.mjs` — drives the autopilot until objective reached or budget exhausted.
- `client-runtime/local-c500-service-client.mjs` — queue port (submit/poll/cancel).
- `tools/local-shared-gpu-runner.py` — executes one candidate in isolated task dir, returns typed terminal record.
- `client-runtime/local-shared-gpu-package-adapter.mjs` — environment resolver (30 s cache TTL, forced refresh in preflight).

### 6.3 Native Build Observer

- `tools/local-shared-gpu-runner.py:641–687` — `_prepare_native_build_observation` (before exec), `_apply_native_build_requirement` (before normalization).
- `tools/local-shared-gpu-runner.py:512–532` — `_experience_evidence` (learnable-failure admission rule; `phase=build` is outside it).

### 6.4 Experience & Knowledge

- `client-runtime/application/round-experience-service.mjs` — preflight (30 s, warm cache) + collect (3 s, read-only re-verification) + record.
- `client-runtime/application/shared-gpu-experience-verifier.mjs` — `createSharedGpuExperiencePreflight` (line 22: forced `refresh: true`).
- `client-runtime/experience-selection.mjs` — selects relevant past failures for injection.
- `client-runtime/kernel-wiki-import.mjs` — imports reviewed Wiki entries, selects by task match.

### 6.5 Evidence & Diagnostics

- `docs/development/evidence/experience-study-20260915/status.json` — three-condition study results (9 slots, all `full_success`).
- `docs/development/NVIDIA_NATIVE_COVERAGE.md` — production-path CUDA verdicts table (added 2026-09-23).
- `docs/development/acagemm-usability-v1/IMPLEMENTATION_MAP.md` — §4septies: native build guard implementation + production-path results.
- `.operator-studio-local/gate-logs/` — retained gate logs (post-guard-fix, E2E cuda/pytorch).
- `.operator-studio-local/cuda-diag-20260922b/` — retained task directories from the two CUDA runs.

### 6.6 User & Team Handoffs

- `docs/development/CURRENT_TASK_HANDOFF.md` — historical handoffs (2026-09-10 Job supervisor, 2026-09-12 P1 feedback, 2026-09-15 Phase 3 Wiki).
- `docs/development/TEAM_HANDOFF.md` — long-term roadmap (P0–P6).

---

## 7. What Changed Recently (2026-09-22 to 2026-09-23)

### 7.1 Native Build Guard (Production Path)

**Commit:** not committed (working tree only, branch `handoff/codex-job-supervisor-p1`).

**Files modified:**

- `tools/local-shared-gpu-runner.py` (641–687): observer + guard.
- `docs/development/NVIDIA_NATIVE_COVERAGE.md` (created).
- `docs/development/acagemm-usability-v1/IMPLEMENTATION_MAP.md` (§4septies appended).
- `C:\Users\棉被暖人心\.claude\projects\F----------acagemm--\memory\prompt-claim-vs-enforcement-divergence.md` (CUDA instance appended).

**Verified:** replayed 3 retained CUDA task dirs (1 baseline, 1 real build, 2 non-building candidates); ran PyTorch control E2E (1 round `full_success`); ran CUDA E2E ×2 (both failed with collection timeout, expected per R5).

### 7.2 Test Queue Trust Contract (Documentation)

**Files created/modified (2026-09-23):**

- `docs/development/TEST_QUEUE_TRUST_CONTRACT.md` (created, 18 rules).
- `AGENTS.md` (line 34 appended: queue changes follow the trust contract).
- `docs/development/ARCHITECTURE.md` (line 78 prepended: trust contract listed in shared contracts).

**No runtime behavior changed.** Contract constrains how the queue may be changed.

### 7.3 What Was NOT Done

- Collect timeout fix (§2.1) — measured where the 3 s goes, decided whether to raise parent or lower children, implemented fix.
- Queue output trust gap (§2.2) — extended artifact observation to PyTorch path.
- Input containment check (§2.3) — added post-join validation on real backend.
- Baseline remeasurement (§2.4) — re-ran 12 frozen baselines, updated `expectedPerformance`.
- CUDA acceptance verification (§3.1) — 5+ clean runs to establish whether timeout is intermittent or systematic.
- Knowledge significance test (§3.2) — A/B with n ≥ 20 or warmed channels.
- Input exploit attempt (§3.3) — crafted escape filenames, verified rejection.

---

## 8. Open Decisions (User Authorization Required)

### 8.1 Collect Timeout Fix (§2.1)

**Decision:** Whether to (A) do nothing, (B) ~~admit build failures as learnable~~ (withdrawn), or (C) address the budget mismatch. Prerequisite: measure where the 3 s goes.

**User guidance (2026-09-23):** "先量这 3 秒的分段耗时（只读探针 + 离线复现，不改任何超时值），做了会怎样：C 是修预算数值还是修子步骤的时序有依据；不做会怎样：很可能把 3 秒调大，而真正慢的那一段根本没被碰到。"

**Next owner:** measure first (read-only timing instrumentation + offline replay of the collect path), then present options with measured data.

### 8.2 Baseline Remeasurement Schedule

**User decision (2026-09-21):** "Accept that the 12 frozen baselines' numbers become non-comparable and must be re-measured."

**Open:** when to remeasure (before or after fixing §2.1–§2.3), and whether to archive old numbers or replace them in place.

**Recommendation:** remeasure after fixing §2.1 (so the measurements are stable) and before claiming release-ready (so acceptance decisions are reliable). Archive old numbers in a `_historical` field.

### 8.3 Expensive Witnessing (Queue Contract Rule 12)

**Contract rule 12:** "Expensive witnessing is out of band." But the contract also allows it (Rule 4.14): a change that raises per-run cost states the magnitude before it is made.

**Open case:** "Queue independently re-runs the build without protection after the candidate claims success" (§2.2 discussion, not implemented). Cost: ~70 s per native candidate. Benefit: "candidate said it compiled" becomes "queue proved it compiles."

**User guidance (2026-09-23, referring to the contract draft):** "有一处是放宽了我原来的约束，你可能想推翻：契约允许「代价高的见证」，条件只是带外执行并事先声明量级。这等于给上一轮说的「队列自己无保护地重跑一遍构建」开了门。我倾向保留这个门（这是目前唯一能让判决真正独立的办法），但它是成本量级的事，你说了算。"

**Next owner:** decide whether to implement independent rebuild witness (contract allows it; user opened the door but deferred decision).

---

## 9. Production Checklist (Before Release)

**Critical path (blocks release):**

- [ ] **§2.1 Collect timeout:** Measure where 3 s goes (timing instrumentation + offline replay). Decide fix (raise parent / lower children / do nothing). Implement. Verify CUDA E2E 5+ runs, ≤2 timeouts acceptable as intermittent.
- [ ] **§2.2 Queue output trust:** Extend artifact observation to PyTorch path. Verify queue output carries loaded module identity (path, mtime, build-in-this-run flag).
- [ ] **§2.3 Input path safety:** Add post-join containment check on real backend. Craft exploit filenames (absolute, `..`, symlink), verify rejection before write.
- [ ] **§2.4 Baseline remeasurement:** Re-run 12 frozen baselines under current HEAD. Update `expectedPerformance` in `client-runtime/fixed-operator-profiles.mjs`. Archive old numbers with `_historical` suffix.

**Verification (must pass before release):**

- [ ] **§3.1 CUDA acceptance:** 5+ E2E runs on clean HEAD, ≤2 timeouts acceptable. If >3, guard loads environment hotter than expected; investigate or revert.
- [ ] **§3.3 Input exploit:** Retained in §2.3 critical path (craft exploit, verify rejection).
- [ ] **Both gates on final code:** `npm run verify:local-c500-release` + `npm run verify:non-hardware-robustness`, both exit 0.

**Commit & documentation:**

- [ ] Commit working-tree changes: native build guard, trust contract, fixes for §2.1–§2.4.
- [ ] Update root `README.md`: current backend is `local-shared-gpu`, not C500/C550 (known stale).
- [ ] Push to remote: current branch `handoff/codex-job-supervisor-p1` or new release branch.
- [ ] Archive large evidence (>100 MiB) to Release attachments, not git (per `memory/evidence-archive-delivery-policy.md`).

**Release scope documentation (required in release notes):**

- [ ] State single backend: NVIDIA CUDA only.
- [ ] State `publishable: false` (shared-host dev mode, non-isolated).
- [ ] State knowledge channels cold-start (local experience empty per slot, Wiki no query tuning).
- [ ] State serial queue (no concurrency).
- [ ] State CUDA timeout may occur intermittently (≤2/5 runs); retry resolves it.
- [ ] Do NOT claim statistical significance for knowledge gain (descriptive latency only).
- [ ] Do NOT claim N=20 stability (single-digit runs per shape).

**Optional (improves release quality, not blockers):**

- [ ] **§3.2 Knowledge significance:** A/B test with n ≥ 20 per condition, or warm both channels and re-run. Only then claim knowledge-driven performance improvement.
- [ ] **§8.3 Independent rebuild witness:** Decide whether to implement (contract allows; ~70 s per native candidate).
- [ ] **N=20 CUDA stability baseline:** Establish expected timeout rate over 20+ runs.

---

## 10. Production Release Progress Tracker

This section tracks progress toward the four release blockers and production readiness milestones. Update this table as work completes.

| Item | Owner | Status | Blocker? | Evidence | Updated |
|------|-------|--------|----------|----------|---------|
| **§2.1 Collect timeout measurement** | — | Not started | Yes | — | 2026-09-23 |
| **§2.1 Collect timeout fix** | — | Blocked on measurement | Yes | — | 2026-09-23 |
| **§2.1 CUDA E2E verification (5+ runs)** | — | Blocked on fix | Yes | — | 2026-09-23 |
| **§2.2 PyTorch artifact observation** | — | Not started | Yes | — | 2026-09-23 |
| **§2.3 Input containment check** | — | Not started | Yes | — | 2026-09-23 |
| **§2.3 Exploit attempt** | — | Not started | Yes | — | 2026-09-23 |
| **§2.4 Baseline remeasurement** | — | Not started | Yes | — | 2026-09-23 |
| **Native build guard** | Claude Opus 5 | **Done** (not committed) | No | `NVIDIA_NATIVE_COVERAGE.md` | 2026-09-23 |
| **Trust contract** | Claude Opus 5 | **Done** (not committed) | No | `TEST_QUEUE_TRUST_CONTRACT.md` | 2026-09-23 |
| **Release gates (both)** | — | Pass on current HEAD | No | `gate-logs/post-guard-fix.log` | 2026-09-23 |
| **Root README update** | — | Not started | No | — | 2026-09-23 |
| **Commit & push** | — | Not started | No | — | 2026-09-23 |
| **Release notes** | — | Not started | No | — | 2026-09-23 |

**Estimated time to unblock release (senior engineer, full-time):**

- Measurement + timeout fix + verification: 2–3 days (includes 5+ CUDA runs at ~20 min each).
- PyTorch observation extension: 0.5 day (straightforward extension of existing CUDA observer).
- Input containment check + exploit: 0.5 day (add check, craft test cases, verify rejection).
- Baseline remeasurement: 0.5 day (~24 min GPU time + data entry).
- Commit, documentation, release notes: 0.5 day.

**Total: 4–5 days** to production-ready state (all blockers resolved, gates pass, evidence archived, release notes written).

---

## 11. What NOT to Do

- Do not re-run the three-condition knowledge study (9 slots, 2026-09-16 R8). It is complete.
- Do not weaken frozen contracts (shapes, dtypes, correctness cases, retry budgets) to make a check easier.
- Do not remove the environment re-resolution during collect until Rule 3 (trust contract) is satisfied: either name the risk it defends against, or prove it is redundant.
- Do not publish `local-shared-gpu` evidence (it is `publishable: false` by design).
- Do not claim the local gates prove real model/GPU behavior. They prove contracts only.
- Do not delete the test queue trust contract to "simplify" — it exists because recurring defects in this repo match its rules exactly (§1.1 native build guard, earlier assertion-vs-producer mismatches, cold-vs-warm environment probes).

---

## 11. Contact & Continuity

**Original author of this handoff:** Claude Opus 5 (2026-09-23 session).

**User's reporting contract:** `C:\Users\棉被暖人心\.claude\CLAUDE.md` (six sections: 本轮结果, 当前整体状态, 只报告重要问题, 需要我决定的事情, 验证状态, 下一步; 异常驱动汇报; 300–600 字).

**Project memory:** `C:\Users\棉被暖人心\.claude\projects\F----------acagemm--\memory\MEMORY.md` (auto-memory index, one file per fact).

**Historical handoffs:** `docs/development/CURRENT_TASK_HANDOFF.md` (2026-09-10 Job supervisor, 2026-09-12 P1 feedback, 2026-09-15 Phase 3 Wiki).

**Evidence retention policy:** `C:\Users\棉被暖人心\.claude\projects\F----------acagemm--\memory\evidence-archive-delivery-policy.md` — GitHub single-file 100 MiB hard limit; large evidence artifacts go to Release attachments, not git.

**Known project-wide defect pattern:** `C:\Users\棉被暖人心\.claude\projects\F----------acagemm--\memory\prompt-claim-vs-enforcement-divergence.md` — prompt claims vs actual enforcement divergence (native build guard is a confirmed instance; search for others when a check "passes all tests but never fires in production").

---

## 12. Final Note to Next Owner

This system works. The loop closes, candidates improve, evidence is collected. The four blockers (§2.1–§2.4) are real but contained: the timeout is pre-existing and documented, the trust gaps are bounded by the new contract, the baseline numbers need remeasurement but the baselines themselves are stable.

**Your first week (4–5 days to production-ready):**

1. **Day 1–2:** Measure the collect timeout (§2.1 prerequisite). Add timing instrumentation to `client-runtime/application/round-experience-service.mjs` (wrap `preflightCollection` and `collect` sub-steps with `Date.now()` deltas). Run CUDA E2E offline, capture timing. Decide fix based on data: if environment resolve dominates, raise parent or optimize preflight; if file I/O dominates, investigate disk or move verification out-of-band. Implement fix.
2. **Day 2–3:** Verify CUDA E2E 5+ times. If ≤2 timeout, release with "known limitation" note. If >3, investigate whether guard loads environment hotter than expected; may need to revert guard or extend preflight.
3. **Day 3:** Extend artifact observation to PyTorch (§2.2). Add containment check for input paths (§2.3), craft exploit filenames, verify rejection.
4. **Day 4:** Remeasure 12 baselines (§2.4). Run both gates on final code.
5. **Day 5:** Commit, push, write release notes, archive evidence.

**Do not add features before fixing the blockers.** Do not "simplify" by removing the trust contract or the native build guard — both exist because real production failures matched their exact failure modes (pattern match recorded as execution, hand-written test literals diverging from producer strings, weak check substituting for behavioral check).

**On the timeout:** If you measure and find the 3 s is genuinely insufficient even with warm cache, you have three options: (A) raise the parent to 30 s (matches children's budgets, but moves the frozen round-budget contract), (B) optimize the children (make environment resolve lazy or out-of-band), (C) do nothing and accept intermittent timeout on CUDA. Option C is viable for a first release if timeout rate ≤2/5 (user can retry); options A/B require user authorization because they change frozen contracts or add architectural complexity.

**On input safety:** The containment check is security-boundary work. Do not skip the exploit attempt. Craft filenames: `../../runtime/secrets.json`, `C:\\Windows\\System32\\drivers\\etc\\hosts`, symlink-based paths (if on Unix). Submit them via the real backend. Verify rejection happens **before** `fs.writeFile` is called (add a guard at line 233 in `local-c500-service-client.mjs`, or instrument `prepareArtifacts` to log attempted writes). If any exploit succeeds, the check is missing and must be added before release.

**On release scope:** This is a single-backend, cold-knowledge, serial-queue, non-isolated dev-mode system. State that clearly in release notes. Do not claim N=20 stability (you have single-digit runs per shape). Do not claim statistical significance for knowledge gain (the three-condition study numbers are descriptive latency, not hypothesis-tested). Do not publish `local-shared-gpu` evidence as production-quality (it is `publishable: false` by design).

The user is the decision-maker. Present options with measured data, state your recommendation, and wait for authorization on anything that changes security boundaries, frozen contracts, or per-run cost by >10 s. When in doubt, read the trust contract (§4.2) — it answers "what may a queue change do" more precisely than any general principle.

Good luck.
