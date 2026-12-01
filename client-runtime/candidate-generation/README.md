# Candidate Generation Module

## Opt-in Agent-directed iteration

`mission.iterationPolicy = {kind:'agent-directed-v1', scheduling:'sync'|'async',
maxInFlight:1|2|3}` selects a concise proposal contract. Mission admission owns
the allowed scheduling/window combinations; this module does not schedule work.
An absent policy retains the existing prompt, planning contract and source rules.
The main Agent owns the optimization hypothesis in this mode. A separate research
Agent, fixed phase schedule, numeric single-variable experiment or per-guidance
use/non-use declaration is not required.

When Runtime supplies `generationSnapshot.evidenceIndex`, the renderer uses
`agent-directed-index/v1`: compact parent/source/tool bindings and a read-only
file index. The Agent first reads task.json and contract.txt, then selects frozen
history/details as needed. Full test semantics and errors remain in those files;
neither the 32 KiB cap nor fixed tests are weakened. Previously frozen unindexed
catalogs retain their old renderer. Metadata-only repair retains original files.
This changes context delivery, not conversation compaction or scheduling.

The proposal is exactly:

```json
{
  "schemaVersion": "operator-studio.agent-directed-candidate/v1",
  "parent": {"sourceRunId": "original-generation-id", "patchDigest": "sha256:<64 hex characters>"},
  "hypothesis": "One concrete optimization hypothesis, up to 1200 UTF-16 units.",
  "testReason": "What the fixed tests will resolve, up to 800 UTF-16 units."
}
```

The host restores and captures the selected parent before generation. The
proposal must match that actual parent; metadata cannot select a different source
mid-generation. A correctly measured branch may remain eligible after missing the
performance target. The host owns parent qualification and selection. Admission
accepts `measured_branch` as well as `accepted_best`/`verified_reference`, retaining
the exact Mission, source-run, source-set, semantic and measurement bindings.
Only an initial/repair start without a measured parent accepts `parent:null`.

`buildIterationPlanningContext` accepts the optional host `generationSnapshot`
with `knownFeedback` and `pendingCandidates`; it clones that snapshot and the
Mission policy into the original catalog digest. Each known feedback row retains
its manifest/candidate/source-run identity, status, outcome, settlement time and
original preparation/test errors, correctness summary
and every available profile's performance values. The snapshot declares omitted
audit subtrees; complete evidence remains in `iterationStats.candidateRuns`.
Pending identities are unverified context, never a valid measured parent.
The prompt uses this generation-start cutoff for both new and continued sessions;
later feedback belongs to the next generation. This renderer does not authorize
restarting, changing an active candidate or exceeding a run/window budget.
After the existing optional-fact trimming, the builder checks the final digest-bound
catalog against the original 32 KiB contract. Remaining overflow throws
`CANDIDATE_PLANNING_CONTEXT_TOO_LARGE` (409, actual/max bytes) before provider
startup; it never returns an invalid catalog, drops iteration rows or truncates
an original error merely to fit the limit.

The concise fields are model proposals only. Existing source capture derives the
file list, patch digest and source observation. For measured-parent optimization,
the validator derives the changed-file scope from actual bytes, requires the same
complete source closure, and preserves protected oracle/acceptance files. It does
not claim single-variable isolation, semantic adoption, correctness or performance.
Final admission still runs the existing language/file, repeated-source and Gate
boundaries. `check_candidate` is optional; `submit_candidate` independently checks
fresh source and the concise contract before publishing one immutable receipt.
The JSON result fallback uses the same proposal schema and final admission.

Local coverage: `tests/agent-directed-prompt-test.mjs` exercises both prompt paths,
frozen feedback, direct tool submission, actual parent binding, source changes,
parser/final admission and opt-in compatibility. These are CPU contract checks,
not model, device, scheduling or performance evidence.

Search feedback also accepts the explicitly bound `kernel_sum_mean_us` metric.
It reads the reference's `valueUs` and the host's qualified paired comparison;
secondary P50 fields do not steer mean direction or current-best ordering.
The existing source/spec/environment bindings and advisory-only boundary remain.
Measured-parent and reference-start selection also accept this exact metric after
`benchmarkComparisonFor` validates its native mean recipe and ordered paired
evidence. Unknown metrics, incomplete sampling, unusable comparisons, conflicting
bindings and unconfirmed release remain ineligible. Candidate-history CPU tests
cover the qualified mean parent and these refusals; they grant no new live result.

Exact retained-best parent lookup reuses the public
`assertRetainedBestEvidence` from `best-candidate-export.mjs`. When a later
candidate has measured the same frozen oracle again, only the exact best's
immutable acceptance may supply its original baseline receipt. Its full stored
Benchmark, reference and decision must match the inspected historical entry;
current semantic/oracle/specification and environment checks and all original
correctness/paired-profile checks remain mandatory. Current baseline/history
are never rewritten. Arbitrary older history and ordinary reference ranking
retain their existing baseline-run identity rule. This grants a generation
starting source, not fresh performance or causal evidence.

An explicit `selectMeasuredCandidateParent` binding searches the complete stored
`runHistory`, so a qualified first-round parent remains selectable after more
than 20 later attempts. Every original identity, release, correctness, profile
and environment check still applies. Automatic `selectReferenceCandidateStart`
ranking retains its newest-20 history window; bounded prompt history is unchanged.
`tests/candidate-history-test.mjs` covers both paths and an older retained best
whose original baseline receipt differs from the current baseline run.

## Conditional knowledge use (P4)

iterationPlan v1 adds optional knowledgeUse (0..7): each entry has exactly
{knowledge:{id,version},action,singleVariableIntent:{factor,parameters},
expectedObservation,failureCondition,implementation:{changeScopeIndex,experimentFactor,sourceRange?}}.
Optional `sourceRange:{startLine,endLine}` names a 1-based inclusive range of the
actual candidate file. Both are positive safe integers and endLine >= startLine.
Safe bounded IDs, positive safe versions, prose max1200, factors max240;
parameters max16 safe keys with finite number/boolean/nonempty string(max160).
Index is integer 0..7 addressing this changeScope. Exact duplicate refs reject.
Optional `knowledgeNotUsed` has 0..7 exact
`{knowledge:{id,version},reason}` entries, with the same reference rules and a
nonempty reason of at most 600 UTF-16 code units. Its presence requires an explicit
`knowledgeUse` array, which may be empty. A non-use reason is a declaration, not
source adoption or evidence that the method is ineffective.
Host context optionally adds knowledgeCatalog {contextId,repositoryRevision,
roundId,items:[{id,version,useAs,restrictedView?}]}, only from validated frozen
guidance. Old absent fields/digests stay unchanged. Unknown/new refs without
catalog reject CANDIDATE_KNOWLEDGE_REFERENCE_UNKNOWN. Mapping conflicts reject
CANDIDATE_KNOWLEDGE_MAPPING_CONFLICT. Intent/implementation factors must agree,
and with experiment.factor when present; mapped file must equal edit.file.
The same rejection code distinguishes a missing changeScope index, unequal
intent/implementation factors, an unequal experiment factor and a different
mapped edit file. Its detail names the exact knowledgeUse index and conflicting
field paths without echoing source or generating replacement metadata. Check
receipts expose original planned-use/source-mapping facts; passing a check is
not applied use. Correct an actual mapping conflict without deleting genuine
source proof merely to obtain a passing check. Honest non-use and unavailable
proof retain their original meanings.
`buildIterationPlanningContext` defaults `requireKnowledgeDisposition` to false.
Fresh AgentRuntime starts pass true; only a nonempty guidance catalog then gains
`dispositionRequired:true` inside its original digest. Every exact catalog
reference must occur once in either use or non-use. Missing coverage rejects
`CANDIDATE_KNOWLEDGE_DISPOSITION_REQUIRED`, overlap rejects
`CANDIDATE_KNOWLEDGE_DISPOSITION_CONFLICT`, and foreign ID/version retains
`CANDIDATE_KNOWLEDGE_REFERENCE_UNKNOWN`. This requires a decision, not adoption.
For `useAs:suggestion`, choosing advice to motivate a concrete change and
falsifiable test is planned use; prior measured effectiveness is not required.
Unmeasured effects stay assumptions. Original applicability, restricted views
and source/safety preconditions still apply. Mere consultation or repetition of
existing constraints may honestly be declared unused. Prompt clarification does
not alter admission, source proof or historical use declarations.
The fresh flag also prevents workspace-observed fallback without a structured
plan (`CANDIDATE_ITERATION_PLAN_REQUIRED`). Metadata repair reuses the original
frozen catalog and never adds the flag retrospectively. Legacy catalogs and
empty use arrays keep their original bytes and unknown adoption status.
Without a verified explicit original source edit, use stays planned. Initial and
repair modes may provide the existing experiment.before/after declaration against
the actual captured start. The same reconstruction checks require a unique edit,
the complete original file set and exact remaining source bytes; contradictory
explicit claims reject rather than silently becoming planned. Successful source
usage is recorded separately as sourceEdit.authority=source_reconstruction_only,
never controlledExperiment. It can support applied usage only; parameterIdentity,
measured control and causal isolation remain unknown. Old plans without experiment
stay planned, and no historical record is backfilled. Controlled v2 numeric,
qualified-parent/liveHardware and Gate requirements are unchanged.
For an initial/repair start whose original host-observed patch is the empty HEAD
Diff, a fresh sourceRange can instead map an Agent-associated changed range.
`observeWorkspaceDiff({manifest,plan})` derives its added lines and digest from
the actual hash-matched host Git Diff; `validateIterationPlan` checks the complete
current source observation, file digest, exact range contents and original start.
Only an observed range with added lines yields knowledgeUse.sourceApplication
with authority `host_diff_source_range`. A large initial rewrite needs no source
copy in metadata. Absent ranges, unchanged/context-only lines, unsupported Diff
formats and dirty/unknown starts remain planned. Contradictory range bounds,
current source or host range digests reject
`CANDIDATE_KNOWLEDGE_SOURCE_MAPPING_CONFLICT`. Input still requires a real action,
falsifiable expectation, rejection condition and exact frozen knowledge reference.
This observation proves only that the range the Agent associates with its
declaration changed. It does not verify semantic adoption, branch execution,
correctness, single-variable isolation or benefit. parameterIdentity and causal
isolation stay unknown. It cannot replace a required controlled experiment or
its exact v2 numeric/remaining-byte checks. No historical use is upgraded.
The named comparison-bound parser accepts a Python if-expression's `else` after
its numeric bound. Branch-result numbers, variable-to-literal changes, multiple
changed numbers, ambiguous bindings and other-byte changes retain their refusals.
The prompt explicitly distinguishes `knowledgeUse` from source evidence: a
genuine selected method can supply the existing `experiment` with the frozen
start digest and literal bounded before/after bytes. Missing proof remains planned;
the prompt does not require adoption or fabricate reconstruction metadata. The
existing check/submit tools expose only bounded proof summaries. Repeating the
same failure calls for diagnosis; an unavailable admissible change may end in
the existing no-proposal result without renewed budget or forced adoption.
workspaceDiffWitness comes from original host manifest only when raw diff hash
matches manifest.digest. actualDiffDigest hashes canonical {schemaVersion:
'operator-studio.workspace-diff/v1',changedFiles,diff}, not renamed Candidate
hash. Admission binds source/candidate/plan. Applied source facts are not causal
proof. Numeric parameters bind only with exactly observed symbol and numeric after
value; otherwise parameter identity unknown. NUMBER token is not hardware effect.


All target prompts explain that a source-namespaced device-reported architecture
label identifies only its API/field value. It supplies no physical ISA, alias,
capability or performance equivalence; those require separate matched evidence.
This is one generic prompt rule, with no vendor/operator branch or new tool/skill.
Existing untrusted experience, frozen facts and planning admission remain unchanged.

Resumed prompts carry archived benchmark profile values with their comparison-baseline run identity. Missing measurements remain unknown; a failed Gate or an empty proposal cannot establish a global performance ceiling. Returning no candidate remains valid when no distinct defensible edit is proposed.

The prompt includes an optional normalized `mission.targetProfile` as explicitly
user-declared optimization intent (including its contract version), never as
observed hardware or executor availability. Absent configuration stays unspecified.
Frozen experience retains the existing bounded, untrusted context.

Prompt construction uses the canonical `isFixedOperatorMission` predicate before
rendering a fixed Profile. Generic `operatorProfile` metadata (operator/version)
is not a fixed Profile and must not inject fixed rounds, matrices or C550 text.
Generic Missions use their declared semantic snapshot, language and test contract.

模块归属：03 候选生成｜Agent 与 Mission 工作区。本目录提供候选生成阶段的纯契约和适配器边界，
便于 Agent、Workspace、测试队列和工作流负责人并行开发。

## Purpose

把 Agent 的候选 Prompt、Workspace Diff 准入、语言契约检查和候选身份分配从
agent-runtime.mjs 的 provider 生命周期中抽出。模块只定义候选生成阶段的输入输出，
不拥有 Mission 持久化、Queue、Gate、采纳或下一轮决策。

## Public API

| Export | Input | Output |
|---|---|---|
| buildCandidateGenerationPrompt() | Mission、目标、Workspace 清单、Baseline、测试规格、边界指令 | provider 可消费的候选生成 Prompt |
| selectMeasuredCandidateParent() | state、Mission、精确测量候选 binding | 只读父本资格；复用 reference 的完整正确性、配对 Profile 和来源/环境检查，不采纳、不恢复、不改 best |
| buildCandidateSearchStrategy() | 已检查的 Round/预算、冻结 planningContext、同 Mission roundFacts 与 Baseline | 有界搜索建议或 null；无执行和状态变更 |
| inspectCandidateDiff() | Agent 结果、Workspace Diff manifest、稳定检查点摘要、provider 元数据 | 候选准入结果和候选列表 |
| candidateWorkspaceRequirements() | Mission | required workspace/content files |
| finalizeCandidateAdmission() | 准入结果、Mission、Workspace 文件/内容、历史摘要、轮次号 | 语言检查、重复 Diff 检查和候选 ordinal 结果 |
| CANDIDATE_OUTCOME / CANDIDATE_GENERATION_PATH / CANDIDATE_PARSE_CLASSIFICATION | — | 冻结的分类枚举（空候选七类、生成路径三类、解析层六类） |
| classifyEmptyCandidateOutcome() / classifyParsedCandidateGeneration() | Provider 终结事实、候选声明与丢弃计数、编辑工具状态、patch 结果 | 唯一根因分类（固定优先级，纯函数） |
| editToolSignal() | Provider 事件流 | `failed` / `succeeded` / `absent`（只读事件类型与名称字段，从不读命令正文） |
| describeGenerationPath() | 生成路径、编辑工具状态、降级原因 | `candidateGenerationPath` / `degraded` / `degradationReason` / `editToolStatus` 标记 |

## Responsibilities

- 将固定 Profile、语言契约和测试规格拼成 Agent 输入。
- 只接受真实 Workspace Diff 作为候选准入权威。
- 检查 Agent 声明的文件清单与实际 Diff 是否一致。
- 检查语言契约、必需文件和候选 Diff 是否已经在历史轮次使用。
- 生成稳定的 candidateId/version，保留 Agent 原始身份。
- 对 `candidates: []` 给出唯一根因分类，不留下无因标签。
- 对 patch 回退等非结构化生成路径显式标记降级，但绝不因此放宽准入标准。

## Non-Responsibilities

- 不启动或取消 Agent。
- 不读写文件、不调用 Git、不创建 Workspace。
- 不提交 Operator Test Queue。
- 不执行 Correctness/Benchmark。
- 不计算 Accept Gate，不决定 adopt、rollback 或 next round。
- 不改变 fixed-operator-profiles.mjs 中的 shape、dtype、测试矩阵和重试预算。

## Input and output contracts

The optional `continuation:{sessionId,sourceRunId,currentBest,metadataOnly}` renders
`HOST ITERATION CONTINUATION (delta/v1)` for an already resumed provider session.
It carries current Workspace inventory/inherited Diff/base, source and best
summaries, baseline evidence and source digest, semantic/test-spec identities,
the unchanged current planning catalog, experience/advisory text and complete
bounded iteration facts/diagnostics/decisions. It repeats current language,
boundary, one-candidate, controlled-proof and knowledge-disposition requirements,
but omits baseline source, the full semantic/test specification and large format
examples. Current tool bindings require a new method read and apply only to this
run. With `metadataOnly:true`, source bytes and Diff stay frozen; only the reported
metadata errors may be corrected under the original catalog and proof mode.
No continuation preserves the full first-run renderer unchanged. The caller
owns session selection, round clocks and metadata-only overrides; rendering does
not retrieve context, mutate state or renew a budget.

Mission `executionMode: generate-only` renders one-candidate storage/export intent:
do not run tests, require a local backend, or claim correctness/performance/adoption.
The inline baseline remains an independent supplied/materialized artifact unless
`baseline.status=complete` and recorded evidence exist. Prompt text no longer
unconditionally claims Materializer provenance or successful measurement; a
user-provided oracle is never renamed upstream authority. Frozen semantic,
language, correctness and benchmark requirements are unchanged. Lifecycle pause
and immutable artifact persistence belong to the existing application commands.

buildCandidateGenerationPrompt 的 boundaryInstruction、Workspace inventory 和
Baseline 内容必须由应用层/Workspace 端口提供。该函数只渲染字符串，不读取路径。
可选的 `workspaceChangedFiles` 来自本次生成前、同 Mission 的稳定检查点，说明相对
Workspace Git HEAD 已有的完整改动。`null` 表示未提供，`[]` 表示已观测无改动。
Prompt 明确区分本轮编辑与完整候选：`candidates[].files` 必须包括仍保留的前轮改动，
恢复到 HEAD 的文件则移出清单；`change` 描述本轮编辑。提示不能自动补全模型漏报，
最终准入仍只比较真实完整 Diff，不能改为与前一候选的增量比较。
当 Mission 带有 `semanticSnapshot` 时，Prompt 会显式渲染其 snapshot identity/digest、
semantic/correctness/benchmark contracts、raw intent 及未解决冲突/unknowns；这些字段是
算子语义的权威事实，Agent 不得自行弱化或猜测。若 Mission 或 Baseline 带有可选的
`iterationContext`/`iterationEvidence`，Prompt 会将它们标记为不可信的历史证据，供下一轮
定位失败 case、benchmark profile、候选 digest 和已尝试方向；它们不能覆盖冻结契约，也不能
触发 Queue/Gate 决策。字段缺失时不生成对应段落，保持通用 Mission 的 Prompt 简洁。
生产流程现在会实际填充 `iterationContext`：Agent Runtime 在托管模式下调用
`selectRoundFactsForPrompt`，把归档轮次的事实快照（上一轮 candidate/digest/
generationPath、Correctness 结果、失败分类、Gate、Decision、回滚真实性、
currentBest 与资产状态）深拷贝进 `mission.iterationContext` 后渲染。快照来自
`resetMissionRunState` 的生产观测，独立于经验库预算，且只在本轮 Round 与当前
Mission 匹配时投递；它同样是不可信历史证据，不能覆盖冻结契约或触发 Queue/Gate 决策。
生产流程中的上一轮经验优先来自应用层冻结的 `experienceContext`：
`roundExperienceService` 按 Project、Mission、Round 和 Scope 检索并绑定人工指导、已验证
的执行观察与版本摘要，再由 Agent Runtime 以 `experienceInstruction` 传入 Prompt。它与
`iterationContext`/`iterationEvidence` 是不同层次：前者是受 Project/版本约束的经验上下文，
后者是本轮或上一轮的局部诊断快照。两者都只是不可信事实，不能替代 Semantic Snapshot、
独立 oracle、固定测试矩阵或 Gate；执行观察必须来自已验证的测试队列终态，不能由普通经验
写入 API 伪造。
inspectCandidateDiff 的 manifest 至少包含 dirty、diff、digest 和 changedFiles。
返回的 candidateValidation 是策略结果；调用方仍需通过命令日志保存外部效果和状态应用。
当 Provider 没有可用的文件编辑工具时，Prompt 允许返回顶层统一 Git Patch；Patch 的路径
校验与应用属于 Agent Runtime/Workspace 适配器，本模块仍只以最终 Workspace Diff 作为准入权威。
但明确的工具权限拒绝是上游准入阻断：Provider/Agent Runtime 必须先保留该失败并停止检查，
不能通过返回的 Patch 或部分工作区 Diff 绕过拒绝；普通编辑内容不匹配等失败仍可按原合同回退。

finalizeCandidateAdmission 不修改任何输入对象。它要求 workspaceFiles 和 entryContent
已由 Workspace 端口读取，并通过 validateOperatorLanguageCandidate 执行当前语言契约。

## Adding test inputs for another operator

新增算子类型时只增加 Mission 的语义与测试数据，不复制候选生成流程。先冻结一个
`semanticSnapshot`，至少填写：

```json
{
  "semanticContract": {
    "operator": "vector_add",
    "inputs": [{"name":"x","shape":["B","N"],"dtype":["float16","float32"],"layout":"contiguous"}],
    "outputs": [{"shape":["B","N"],"dtype":"same-as-x"}],
    "math": {"formula":"y = x + bias"},
    "edgeCases": ["N=1", "N not divisible by tile"],
    "invariants": ["不修改输入", "输出 shape 与 x 相同"]
  },
  "correctnessContract": {"requiredCategories":["minimal","representative","boundary"]},
  "benchmarkContract": {"primaryProfile":"primary","metric":"latency_p50"}
}
```

然后在冻结 `testSpec` 中声明 correctness 类别、容差、benchmark profiles、warmup 和
repeats；由 Baseline Oracle 实现 `get_test_cases()` 与 `get_benchmark_inputs()`，每个
输入都应是确定性的、具名的、可序列化的包内数据。Candidate 只能修改实现路径，不能
修改这些输入工厂或 `reference(inputs)`。Python/Triton 使用 `run.py` bridge；C++/CUDA
等语言通过对应 language adapter 声明入口和允许文件，测试输入结构保持不变。

推荐为每种算子至少覆盖：最小规模、代表规模、非整除/边界规模、不同 dtype，以及与
生产最接近的 primary benchmark。新增 case 后必须同步更新 semantic snapshot digest、
Baseline oracle 和 testSpec，避免 Agent 看到的语义与队列实际执行的输入不一致。

## Dependencies

允许依赖纯契约：operator-language.mjs、test-spec.mjs、fixed-operator-profiles.mjs，
以及 evidence-decision.mjs 的公共 bestBenchmarkComparison 配对比较读取函数。
禁止依赖 HTTP/TUI、state-store、持久化、Workspace 实现、Queue、Provider client、
Agent runtime facade 和 Node effectful builtins。

## Error and evidence rules

准入失败使用现有稳定错误码（*_CANDIDATE_DIFF_EMPTY、*_CANDIDATE_FILES_MISMATCH、
CANDIDATE_LANGUAGE_CONTRACT_FAILED、CANDIDATE_WORKSPACE_CONTRACT_UNMET 和
*_CANDIDATE_DIFF_REPEATED），由应用层映射为有限终态。最后两个契约码归属方不同：Diff 不满足
契约是候选质量问题；工作区本身缺少契约要求存在的文件（首轮常见于 Baseline 物化结果）带
`workspaceOwned: true`、`missingWorkspaceFiles`，不写 `classification`，也不改变重试策略。
三处必需文件清单（提示词、清单收集、准入校验）同源于
`operatorLanguageWorkspaceRequirement()`。
Candidate 的 patchDigest 必须来自实际 Workspace manifest；Agent 自报的来源只作信息标记。
`classification.mjs` 提供的分类常量（`CANDIDATE_OUTCOME`、`CANDIDATE_GENERATION_PATH`、
`CANDIDATE_PARSE_CLASSIFICATION`）是这些终态的语义载体：`*_CANDIDATE_NOT_PROPOSED` 承载
空候选七类之一，`*_CANDIDATE_INSPECTION_SKIPPED` 表示 Provider 未正常终结因而声明候选
全部丢弃，`*_CANDIDATE_UPSTREAM_FAILURE` 表示这不是候选生成失败。降级标记
（`degraded` / `degradationReason` / `candidateGenerationPath` / `editToolStatus` /
`patchValidation` / `workspaceAdmission`）只描述生成路径，不参与任何 `passed` 判定。

`editToolStatus` 由 `editToolSignal()` 产出，**必须分两个字段通道**判定工具身份，命令正文永远不参与匹配：

| Provider | 结构化编辑 | shell / 只读工具 | 身份来源 |
|---|---|---|---|
| Codex | `item.type: 'file_change'` | `item.type: 'command_execution'` | `item.type` |
| Claude Code | `item.name: 'Write' / 'Edit'` | `item.name: 'Bash' / 'Read'` | `item.name`（`item.type` 恒为 `command_execution`） |

工具名优先于事件类型，否则 Claude 那条 `item.type: 'command_execution'` 的 `Write` 会被 shell 分支排除。
`absent`（编辑工具从未出现）永不判降级——Agent 用普通 shell 写盘是合法的生成路径；只有出现且失败才是
`failed`，且首个失败即定调，后续 shell 写盘成功不给它翻案。回归夹具使用真实采集到的事件形状，
不是推断的 schema。

## Verification

~~~bash
npm run test:candidate-generation
npm run test:agent-runtime-candidate-admission
npm run test:round-settlement-interleaving
npm run test:agent-runtime
npm run test:module-boundary
~~~

## Known limitations

当前 Prompt 仍包含固定的 run.py bridge 说明，这是现有 Python/Triton Profile 的兼容要求。
未来 C++/CUDA/Rust 适配器应通过语言契约提供对应 entrypoint 说明，不应在本模块重新复制
Workflow 或 Gate 规则。

One-off probes: prefer stdin/in-memory execution. Temporary files inside the granted Workspace must be removed before final candidate declaration unless they are real declared dependencies. No extra filesystem grant, implicit ignore, allowlist weakening or silent candidate bundling is introduced. Baseline recovery forwards the exact previous admission error via its ordinary continuation goal.


## Optional analysis requests and diagnostic feedback

The prompt consumes the archived, bounded `iterationContext.diagnostics` produced
by [diagnostic-feedback](../diagnostic-feedback.md). It explicitly separates
optimization feedback from Gate/publication eligibility, the previous candidate
from the next candidate, and instrumented measurements from formal benchmark p50.
Missing data remains unknown; raw trace units and tool-specific counter names
are preserved. First-round hypotheses may use frozen experience without claiming
a measured bottleneck.

A structured candidate may propose optional
`analysisRequest: {tools: ['tracer'|'profiler'], reason: string, metrics?: string[], role?: 'candidate'|'paired'}`.
The shared pure `normalizeAnalysisRequest` accepts only the documented tool and
metric vocabulary and bounded reason; extra keys or command/path/timeout overrides
are rejected. This is a request only. Existing application policy owns execution,
budget and serialized queue admission. Candidate generation never invokes tools.
The provider result parser owns retaining this optional field; Diff admission
retains it with the verified candidate and never reads requests from free text.


## Bound multi-round history and source similarity

`source-observation.mjs` exports `observeCandidateSource`, `sourceObservationMatches`
and the narrow `pythonCommentFeature` lexer. The Runtime supplies UTF-8 bytes read
from admitted Workspace files, never provider-supplied configuration. The resulting
candidate `sourceObservation` binds Mission/Project, patch digest and source run,
records exact per-file SHA-256, and retains bounded literal configuration excerpts
with source line numbers. Excerpts are not evaluated launch parameters. The source
set is limited to 32 files and 1 MiB; missing/unsafe/non-UTF-8/oversized input stays
unknown. The Runtime checks physical Workspace containment and recaptures the Diff
after reading to defend against source drift during admission.

For Python only, source similarity removes lexically known comments/blank lines;
strings, executable line boundaries, indentation, encoding and tool directives stay
significant. Complex formatted-string expressions, unknown syntax and other
languages retain exact byte features. This is explicitly a weak syntactic admission
check, never behavioral equivalence, correctness or a performance verdict. A new
candidate with the same feature is rejected with the existing `*_DIFF_REPEATED`
code and `repeatEvidence=source_lexical_feature`; old records without the feature
are not reconstructed. The existing two-attempt unobserved-only retest exception
applies to the whole matched feature group, so editing comments does not refresh
that allowance. Exact Diff duplicate behavior is unchanged.

`history.mjs` exports pure `buildBoundIterationHistory`. The existing
`selectRoundFactsForPrompt` attaches its projection to `iterationContext.history`:
up to 12 same-Mission/Project rounds, 96 KiB, newest first, with explicit omitted
and excluded counts. Source, each profile value/baseline identity, correctness,
failure, decision, rollback and diagnostics remain in the same candidate/source-run
record. No goal/title/hypothesis scalar is promoted to measured configuration.
Legacy missing source identity stays unknown; frozen archives are never backfilled.
Full source-to-measurement binding currently requires the single `run.py` source,
its exact hash, all five measurement identities and the oracle hash; multi-file
measurements without source witnesses remain unknown. Diagnostic samples in history
are bounded to two events/kernels/reports per tool while preserving source/role,
warmup-range, baseline and ABBA audit fields. The previous-round detailed facts
remain available through the original channel.

Run `node tests/candidate-history-test.mjs` in addition to the checks above.
The test covers source/configuration/value pairing, string/comment separation,
conservative fallbacks, bounded unobserved retries, foreign identities, old unknown
records and immutable prompt projection. The actual Runtime admission suite also
reads two real Git Workspace versions and rejects the comment-only second version.

The optional trusted `adoptionBase` prompt input renders only Workspace HEAD, inherited stable Diff digest and Repository HEAD. Runtime captures these identities before provider invocation. They identify the cumulative patch base and current source; they grant no Git/Repository write permission and do not replace the existing full-file manifest or history bindings.


## Source-bound iteration planning

`iteration-plan.mjs` is the pure public planning contract. It exports
`ITERATION_PLAN_SCHEMA`, `ITERATION_PLANNING_VERSION`, `normalizeIterationPlan`,
`buildIterationPlanningContext` and `validateIterationPlan`. The Runtime freezes
`buildIterationPlanningContext({mission, baseline, roundFacts, runId})` before Provider
invocation, renders that exact catalog through the optional `planningContext`
prompt argument, and persists it with the source run. Final admission receives
that same `planningContext`; a different Mission, Project, source run, semantic
identity or catalog digest is a conflict, never a legacy fallback.

The catalog contains at most 64 facts, 12 source-bound prior attempts and 32 KiB.
New catalogs may additionally contain one optional `advisories` entry of kind
`post_measure_compiled_resources`, at most 6144 bytes and still inside the same
32 KiB cap. It carries only the newest source/measurement-bound round's
`diagnostics.executionObservation`. Its `usableForHypothesis=true` permits
checking resource estimates for the exact binary/configuration; the original
`usableForOptimization=false`, post-measure scope and unknown formal branch are
retained. These are not `facts`, cannot supply `evidenceRefs`, and do not prove
occupancy, resident CTAs, sampled execution or performance. Oversize additions
are omitted explicitly; no older load is substituted. History retains the same
bounded subtree, and old frozen catalogs are never backfilled.
Required oracle/trace-block facts and the current round's formal Profile values
precede optional diagnostics. Bound numeric profiler counters are inserted before
optional trace expansion and repeated hardware/version metadata so those fields
cannot consume the catalog first. The existing byte/fact caps still apply; this
order does not promise that every counter fits. Counter IDs, units, full source,
role, profile and phase scope remain unchanged. Cold or unknown phase stays so;
candidate-only counters cannot become baseline comparisons or Gate evidence.
No counter becomes a mandatory reference. Old frozen catalogs are validated as
stored and never rebuilt or backfilled with the new insertion order.

It uses the existing bounded history and preserves omitted/unknown boundaries.
A benchmark fact requires the recorded source, oracle, task, run and semantic
binding and an exact match to the current frozen semantic digest. Old attempts
remain history after a semantic change but cannot supply current measured facts.
Diagnostic facts additionally require the tool's usable binding, actual
executed role/source, profile and input identity. Baseline diagnostic facts require
the existing comparison and warmup-range conditions. Source excerpts, model
claims and declared architecture never become measured resource values. Real
trace object fields are retained as literal leaves such as `trace.block.x` and
`trace.mem.registers_per_thread`; no total thread count, occupancy interpretation
or missing unit is inferred. `benchmark.samples` uses a recorded `timing.samplesUnit`
or `unknown`, because some backends record a duration rather than a sample count.

When a frozen planning context is present, the standalone plan example and the
complete final Agent-result JSON render the same plan object. The example names
only its declared candidate file and copies any latest prior-attempt identity from
the supplied catalog. A nonempty catalog also supplies one real `facts[].id` and
that same fact's exact `value` solely to show the two-key reference encoding; an
empty catalog keeps `evidenceRefs:[]` and explicit assumptions. The example's
hypothesis, change and difference are proposals to replace, not measured evidence
of the new candidate or proof that the copied fact supports that hypothesis.
Without a planning context the final JSON keeps the legacy shape without a plan.

New structured generations must return `candidates[].iterationPlan`:

```json
{
  "schemaVersion": "operator-studio.iteration-plan/v1",
  "hypothesis": "Reusing input values may reduce repeated reads.",
  "changeScope": [{"file":"run.py","symbol":"run","change":"Reuse loaded values."}],
  "evidenceRefs": [],
  "expectedEffect": {"metric":"latency_p50","direction":"decrease","reason":"Fewer loads may reduce latency."},
  "falsification": "Reject if the qualified comparison does not improve or correctness fails.",
  "priorAttempts": [],
  "assumptions": ["Memory traffic is an unmeasured hypothesis."]
}
```

`evidenceRefs` entries are objects with **exactly** the two keys
`{factId, claimedValue}`: copy `factId` from one frozen catalog fact's `id` and
explicitly copy `claimedValue` from the same fact's `value`, preserving the JSON
type and exact value. The Prompt describes this schema for every managed
generation and renders a nonempty example when the supplied catalog has facts.
Bare ID strings and catalog-shaped `{id,name,claimedValue,unit}` objects are
invalid. Catalog metadata such as name/unit/role/profile remains outside the
reference object. The renderer does not repair a model's plan; normalizer and
exact-value/reference admission remain unchanged. References must exactly match a frozen
catalog value. Without any evidence reference, at least one explicit assumption
is required. `changeScope` must refer to the actual admitted Diff files. When a
source-bound prior attempt exists, `priorAttempts` must cite its latest identity
as `{sourceRunId, candidateDigest, difference}`; all cited attempts must exist in
the catalog. This checks acknowledgment and identity, not the truth or quality of
the explanation. The existing exact/lexical source duplicate guard remains the
only repeated-implementation admission policy. Same-direction experiments are
not rejected by text similarity or an inferred performance ceiling.

The admitted candidate retains its normalized `iterationPlan` and producer-owned
`iterationPlanning`, bound to the actual patch, source run and available source-set
digest. Status is `validated` for structural/reference checks; it does not mean a
hypothesis is proven or all natural-language reasoning is sound. Failed checks
use `CANDIDATE_ITERATION_PLAN_*` or `CANDIDATE_PLANNING_CONTEXT_CONFLICT` and expose
no admitted candidate. Explicit malformed plans are rejected even on legacy paths.
Older in-flight/imported candidates without a frozen planning context remain
compatible with `status: not_recorded`. The pre-existing Workspace-observed
fallback remains allowed but explicitly records `status: unavailable`; the host
does not manufacture a plan for an undeclared candidate. These are visible
coverage gaps, not validated planning.

Round facts and bounded history retain `hypothesis`, `change`, `iterationPlan`
and `iterationPlanning` under the same candidate/source-run identity. Old archives
are not backfilled. Experience and Wiki content keep their original conditions;
transfer to another hardware/software/dtype/shape remains an assumption until
measured. `settled` or `withinRunAgreement` cannot establish cross-run comparability,
and a favorable final batch cannot erase earlier observations.

This module does not request another model, run profiling, alter budgets, change
fixed Profiles, execute a plan, or create a Gate/performance/publication verdict.
Run `node tests/iteration-plan-test.mjs` with the existing candidate/history and
Runtime admission tests. Coverage includes real trace DTO shapes, incorrect 256
versus recorded 512 claims, foreign source/task/profile references, unknown legacy
observations, bounded history, immutable projection and generic operator inputs.

## Bounded candidate search advice

`search-strategy.mjs` is a documented pure public API within this module. It exports
`candidateSearchRoundLimit(mission)` and
`buildCandidateSearchStrategy({mission, roundBudget, remainingMissionMs,
agentBudgetMs, planningContext, roundFacts, baseline, currentBest, nowMs})`. The application
supplies the existing `inspectRoundBudget` result, the original Mission/Agent
budget observations and the same frozen planning catalog used by admission.
The helper performs no execution, mutation, clock renewal, queue work or Gate
evaluation. `nowMs` is supplied by the caller; unknown budget values remain
`null`, while an observed zero remains zero.

The helper returns `null` for generate-only, absent/invalid/foreign round
identity, non-active or expired round metadata, rounds outside the frozen Mission
advisory horizon, or an invalid/foreign planning catalog. The horizon follows the
selected Mission iteration policy (scenario before operator profile) and the
fixed-round bound, takes the smaller valid bound, and caps advice at five rounds.
Missing bounds retain the legacy three-round advice; the helper never changes
actual limits. Renderer rejects a horizon that does not match the current Mission. Ending this advice does not stop or extend
the existing loop. A valid result is an
`operator-studio.candidate-search-strategy/v1` advisory with a digest and:
Mission/Project/Round/source-run/semantic/catalog bindings, the original budget
snapshot, bounded baseline source/type, latest source-bound mechanism,
comparison where actually comparable, and compact existing catalog facts.
The round number comes only from the persisted round clock, never from provider
request counts or generation/correctness retry counts. Same-round retries keep
their stage and deadline.

Stages are R1 reference/algorithm choice, intermediate rounds one controlled
mechanism each, and the final advised round measurement-based convergence. The phase is selected from bound observations:

- `seed`: first round with no bound prior experiment.
- `repair_correctness`: the latest source-bound candidate actually failed
  correctness; failed compilation or missing observation is not a correctness
  verdict.
- `measure_unknown`: no current, settled, comparable hardware result exists.
  Missing performance is unknown rather than zero gain.
- `change_direction`: a correct candidate's settled same-task paired latency
  ratio is no better than its frozen reference, or than the bound retained best.
- `refine`: bound retainable Gate progress, or a correct comparable result that
  supports one bounded refinement.

Hardware observation uses the existing, identity-bound
`gate.evidenceDecision.execution.liveHardware` field; simulation or absent
identity cannot create a measured phase. A comparison additionally requires the
current semantic identity, a matching settled catalog measurement and the
`interleaved-abba` comparison already emitted by the public
`evidence-decision.mjs:benchmarkComparisonFor` reader into round facts and the
bound Gate decision. Both projections must agree exactly. The local consistency
checks defend against named source/run/profile swaps and stale projections:
source observation and measurement binding, candidate and same-task reference
settling, candidate/reference values, profile/metric/unit/environment, oracle
and frozen test-spec digest must match that witness. They do not recreate the
Gate or infer a pair from historical numbers. A missing, legacy, unsettled,
ambiguous or conflicting comparison selects `measure_unknown`.

Direction uses only `candidateOverReference`. `candidateValue` and historical
`baselineValue` remain display fields; missing historical profile values are
`null`, and historical raw speed/order cannot override the paired direction.
Existing baseline completion/run identity and optional semantic/oracle/test-spec
conflict checks remain provenance guards. Unusable comparisons retain explicit
`history.latest.comparisonIssues`. A numeric comparison remains advice; it cannot
supply a new Gate verdict or replace best.
The source-bound latest observation and at most three prior mechanism summaries
come from the existing round facts and planning history. At most 12 unchanged
catalog facts and 8 KiB of those facts are prioritized: profile values, profiler
counters, trace observations, then other measurements. Omission counts remain
explicit. Original round facts and the full planning catalog are still rendered;
this is a focus summary, not a replacement for experiment-memory's exact full
facts audit contract.

`buildCandidateGenerationPrompt` accepts optional
`searchStrategyContext=null`. It renders only a same-Mission/source-run/catalog,
digest-consistent advisory. It requests exactly one candidate and permits at most
two explicitly unexecuted alternatives as text in existing
`iterationPlan.assumptions`. Algorithm choice, the changed factor, fixed controls,
cost calculations/unknowns and prior mechanism differences use the existing
v1 `hypothesis`, `changeScope`, `expectedEffect.reason`,
`priorAttempts[].difference` and `assumptions` fields. No new model-result or
iteration-plan keys are introduced. Only actual supplied references belong in
`sourceReferences`; missing version/compatibility/measurement is not invented.

The prompt forbids hidden trials, candidate sweeps, added autotune decorators and
remote timing. Fixed harness warmup/repeats remain unchanged. Tests, retry
limits, the serialized product queue, best retention, stop rules and Gate stay
owned by their existing modules. The bounded round horizon is an optimization
guide, not a promise of performance gain. Cost reasoning must compare against
the declared measured baseline: seed Workspace code can be different, and
removing seed-only work does not establish a gain over the measured baseline. The application freezes and audits the same
advisory with the provider run.

Verification: `node tests/candidate-search-strategy-test.mjs` covers source/scope/
baseline conflicts, missing hardware/performance, same-round retries, nullable
budgets, repair/change/refine decisions, frozen three/five-round limits and
actual renderer/v1 output compatibility. It is CPU fixture verification, not measured performance evidence.

Iteration-plan format diagnostics use the exported immutable
`ITERATION_PLAN_CONSTRAINTS` for field sets, text/array limits, enums, primitive
claims and the empty-evidence assumption rule. String lengths retain JavaScript
UTF-16 code units. `inspectIterationPlan(value)` returns `{plan, errors}`; invalid
plans still normalize to null and are never repaired. At most 16 errors carry
bounded field paths/rules and numeric limit/actualLength metadata; proposal free
text is not echoed. The Agent-result adapter records producer-derived
`iterationPlanErrors`, ignoring a model's diagnostic claims. Admission retains
these under `iterationPlanning.errors` and its existing failure `detail`, so the
automatic recovery goal forwards the same field error through the existing
interface. Prompt renders the same frozen format constraints. Fact/catalog/history
validation, candidate rejection, Gate, retry counts and budgets are unchanged.

## Concise output and explicit planning policy

The renderer repeats the frozen hard limits and provides shorter writing targets
with headroom. Detailed calculations/unknowns and fixed controls belong in bounded
assumptions, not one oversized `expectedEffect.reason`. The exact current-history
identity allowlist is rendered from the frozen catalog. An empty list requires
`priorAttempts:[]`; historical reference-file identities are not current attempts.
Baseline and current-best comparisons remain separate, source/profile bound and
unknown when missing. No numerical resource conclusion is inferred from code.

`buildIterationPlanningContext` accepts the trusted optional input
`requireValidatedPlan=false`. Only explicit true adds the digest-bound policy
field. A Workspace-observed candidate under that policy is source-observed but
rejected with `CANDIDATE_ITERATION_PLAN_REQUIRED`; no plan is fabricated. Existing
contexts without the policy retain the documented unavailable-plan compatibility.
Application rollout owns enabling this flag after an actual recovery path exists.
`candidateValidation.sourceAdmission` records source observation separately from
`planAdmission`, which retains the actual planning observation. Neither is a Gate.
The public `index.mjs` exports `buildCandidateMetadataRepair` and
`metadataRepairMatchesContext`. `buildIterationPlanningContext` also accepts a
trusted original `roundId`, included in its catalog digest. On planning failure
only, admission attaches `candidateValidation.metadataRepair` when source
observation, the entire catalog and Mission/source-run/semantic/original-round
identities match. The DTO carries original minimal candidate fields, detached
source/catalog snapshots and actual host failure diagnostics; it never supplies a
plan, changes files, admits hardware or grants an attempt/deadline. Missing round
identity means no repair DTO. The application owns the actual same-round retry,
original checkpoint, source re-read and remaining attempt/time guards. The public
matcher validates the frozen DTO and active round; optional fresh source/catalog
inputs must be exactly equal. It does not replace those lifecycle guards.

`buildCandidateSearchStrategy` accepts host-owned `currentBest`. The retained
`best-candidate-source/v1` reference/identity/evidence digest, retained decision
and exact source-bound current Mission history must agree on candidate/source
run/test run/task/semantic/oracle and settled same-profile environment/metric/unit
values. Best ordering reuses the public `bestBenchmarkComparison` reader,
matching reference/environment/acceptance/test-spec identities and comparing
each run's two ordered `candidateOverReference` observations; raw cross-run latency never orders best.
The retained historical paired projection must also agree with the retained
bound decision and source measurement. Task namespaces are not interchangeable:
`frozenCandidate.identity.taskId`, `acceptance.benchmark.testTaskId` and the
bound history `benchmark.taskId` must name the same queue task; decision
`binding.taskId`, history `benchmark.backendTaskId` and both accepted/historical
measurement bindings must name the same backend task. The accepted measurement
binding is immutable under the original evidence digest and must exactly match
the historical source binding. No prefix conversion or either-ID fallback is
allowed; absent, swapped or conflicting mappings remain unknown. Display labels and missing/legacy/
unsettled/conflicting or omitted history produce an explicit unknown comparison.
This is advice only; it does not verify an export, execute hardware or create a
verdict. A distinct candidate whose ordered range is strictly worse than the bound
best selects `change_direction`, even when it beats baseline; the last
advised round selects `converge`. A missing bound comparison selects
`measure_unknown`, rather than interpreting baseline gain as best gain. Normal
product retention/rollback, fixed Profile matrix, original rounds and clocks are
unchanged. The bounded history can omit old records; omission remains unknown.

Planning resource facts retain the producer's `warmStateVerified` (missing is
`null`), phase verification scope and receipt identity. Trace facts also retain
`eventPhase` (`sample`, `outside-sample`, `marker`, or `unknown`) and a compact
`tracePhase` with status, scope, report/receipt/source-file identity and the
producer's ordering witness. Verified marker windows describe integer `ts`
start order only: they do not establish duration units, non-overlap or exclusive
kernel attribution. Missing phase evidence stays absent/unknown; surrounding
process events are not relabelled as known setup. This is a bounded projection,
not a new marker verifier or tool. Candidate-only profiler output still cannot
supply baseline counter facts. The existing catalog byte/fact limits apply.

Diagnostic history uses the documented pure
`diagnostic-feedback.mjs:selectBoundDiagnosticSamples` public function to retain
selected workload events before setup events under its existing bounds. Complete
kernel-name hashes survive truncation; ordering is advice and proves neither
exclusive kernel attribution nor timing units. Structural unsupported-selector
identity is capability feedback, never a measured counter or paired comparison.

可选 candidateTools 使 Prompt 改用明确的工具交接说明，避免再要求最终回复
携带整份候选 JSON。计划约束由工具 schema 和原 validator 共同提供；
事实目录、原经验和预算仍绑定当前轮次。无该能力的入口保持原协议。
[SKILL.md](SKILL.md)是随产品版本交付的短方法资源，按需读取并记录内容摘要；
不依赖 Claude 原生 Skill 自动发现，不创建新的经验包实体。
纯公开导出另含 validateIterationPlan、normalizeIterationPlan、
ITERATION_PLAN_CONSTRAINTS、observeCandidateSource、sourceObservationMatches，
供应用工具复用原准入语义。history 的二次显示裁剪使用
syncDiagnosticEventCoverage，保留完整已扫描统计与原档引用。


Planning catalogs may carry `requiredFactIds`, at most four unique existing fact
IDs under the same catalog digest. Old catalogs without the field retain their
original optional-reference semantics. The Agent Runtime passes its already
selected baseline to the existing pure builder; no extra I/O or provider call is
introduced. Full oracle bytes matching both frozen semantic oracle/baseline
digests create one `source_identity` fact. It is explicitly not a direct
measurement-to-source witness: a baseline run ID cannot establish which bytes
ran. The initial prompt supplies the complete oracle and identifies `run(inputs)` as its
entrypoint, separately from the Workspace seed and retained best; it does not
parse implementation semantics or infer kernel counts from library names.

Before optional observations consume the 32 KiB catalog, the builder preserves
up to three literal block axes from exactly one latest source-bound primary
retained sample observation, requiring the existing diagnostic binding, verified
warm state and sample window. Multiple retained sample observations are ambiguous.
This selection does not assert a unique workload event in the full trace: the
fact scope identifies the retained projection and its recorded omission count,
without exclusive attribution. Missing dimensions remain
missing; setup/marker events or older source records never fill them. No thread
product, warp width, occupancy or new-source resource prediction is derived.
These facts keep the same source/profile/phase/receipt scope and content hashes.
The fact count/byte bounds still apply; no required ID may outlive an omitted
fact. Required IDs plus source identity total at most four of the existing eight
plan evidence references.

`validateIterationPlan` and existing `check_candidate` reject missing required
references with `CANDIDATE_ITERATION_PLAN_EVIDENCE_REQUIRED`; incorrect values use
the existing `CANDIDATE_ITERATION_PLAN_FACT_CONFLICT`. No plan field, tool, skill
or service is added. This acknowledges selected facts only: arbitrary prose can
still contradict them, and structural acceptance does not validate all reasoning,
prove a bottleneck, grant a performance verdict or change queue/budget policy.

When the host marks `candidateTools.analysisEnabled`, the same prompt and existing
operator-experiment method describe a fourth tool, `request_analysis`. Frozen
`read_context` evidence contains available existing candidate queue-task IDs and
source identities. The Agent can request separate diagnostics using
`{sourceTaskId,tools,reason,metrics?}`, then read `{taskId}` later, without source
edits, a new candidate or plan. Pending/unknown results remain unknown, and busy
polling is discouraged under the unchanged generation clock. The existing optional
candidate `analysisRequest` is backward compatible. Diagnostic results are not
benchmark scores; the shared product queue and backend remain execution owners.

The host also freezes a bounded `evidence.analysisTasks` discovery list so the
next run can read earlier independent analysis results despite isolated provider
sessions. Unknown discovery is explicit. An analysis-only turn may finish with
`candidates:[]` and a reason naming the task/status when it makes no new source
change; this reuses existing honest-empty handling and never weakens the required
submission receipt for nonempty/new candidates.

## Correct reference starting source

`selectReferenceCandidateStart({state,mission})` is a pure, bounded reader of the current completed candidate and at most 20 existing `runHistory` entries. When `currentBest.candidateId` exists it returns `current_best_preserved`. Otherwise it requires the frozen semantic/test contract, complete named correctness coverage, every required settled paired profile, exact candidate/manifest/source/run/backend identities and the original Gate comparison projection. It uses the public `benchmarkComparisonFor` reader and ranks the formal primary `candidateOverReference`, with round number/source-run ties; raw displayed latency never ranks history. Current expected/actual environment and acceptance digests anchor compatibility; if absent, the newest complete historical cohort is used and is explicitly not fresh target qualification. Multiple target environments, incomplete legacy records and contradictory identities remain unavailable.

A selected result contains `binding`, the existing `frozenCandidate` DTO (including file hashes), all `comparisons`, and `selectionDigest`; `authority` is always `reference_start_only`. It never modifies inputs, currentBest, Gate or budgets. Only application restoration and full frozen-source verification can establish that these historical bytes actually became the next input. Existing accepted-best and duplicate-candidate policies are unchanged.


## Controlled source experiments

Fresh managed starts from a qualified measured parent now freeze
`experimentStart.mode=optimization`. The Runtime keeps the original measured
parent selection, complete starting-source capture and parent/source checks;
being measured does not require every later implementation change to be a numeric
experiment. Existing frozen `controlled` catalogs are read and validated exactly
as before. No caller/model metadata can downgrade one of those catalogs.

In a new optimization catalog, an explicit `iterationPlan.experiment` selects the
original controlled admission, including the exact v2 numeric/remaining-byte
rules for Python. Any strict failure is returned; it cannot fall back to general
admission. The existing plan schema and HTTP entry points are unchanged.

Without experiment, general optimization requires the qualified parent, its
actual captured starting source and the freshly observed candidate source bound
to the same Mission/Project/current generation. Their complete file sets must
match, every current source byte must match its observed hash, and changeScope
must contain every and only file actually changed from that captured start.
Absent/foreign parent, incomplete source sets, source drift, unchanged source,
scope conflicts and changes to declared oracle/acceptance source fail closed.
Normal complete Git Diff, language/protected-source, repeated-candidate, frozen
oracle, queue, Gate and budget admission remain in force.

The result is separate `sourceChange.authority=captured_source_change_only`,
with exact changed-file before/after digests and parent/current source-set
digests. It is never `controlledExperiment` or `sourceEdit`; parameterIdentity
and causalIsolation remain unknown. It neither upgrades knowledge use nor proves
semantic adoption, executed branch, correctness, performance or causal benefit.
check_candidate, submit_candidate and final admission use this same pure checker;
submit and final admission recapture actual source rather than trusting a check.
The existing frozen-candidate/oracle/public serial queue/feedback path then runs
unchanged. A justified empty proposal is still valid.

The existing planning catalog optionally carries host-owned `experimentStart`:
mode (`initial`, `repair`, `controlled`, `optimization`), actual starting patch digest and bounded
per-file source/lexical hashes. Runtime and the existing MCP share
`workspaceManager.captureCandidateSource`; no candidate code is executed while
capturing. A controlled start requires a qualified measured parent plus matching
observed source, not merely an earlier round. Runtime records `parent` with the
exact candidate/source-run/manifest/queue/backend binding. The existing pure
`selectMeasuredCandidateParent({state,mission,binding})` queries that identity
through the same complete correctness and all-profile settled paired validation
as reference selection; it never ranks away from the requested retained parent,
changes currentBest or restores files. Its result reuses the existing selection
DTO and `reference_start_only` authority, not a new Gate verdict.

No declared qualified parent uses `initial` (including reconstruction after
rollback to an initial seed), or the existing explicit correctness `repair`.
Unstable/incomplete historical measurements cannot label that seed controlled.
A declared best/reference with unavailable qualification or mismatching actual
patch/source bytes blocks before the Provider; it cannot silently become initial.
Captured executable-source hashes are checked against the frozen candidate DTO;
this does not claim that uncaptured oracle/dependency bytes were reread. Metadata-only
recovery keeps its original starting controls and original clock.

New catalogs use `operator-studio.iteration-planning/v2` only when the actual
host-captured start passes the existing source-observation binding and every
observed source file is Python. Missing/invalid or mixed/non-Python observations
retain v1 with an explicit unsupported strict-parameter limitation; CUDA, MACA
and Ascend source edits retain their prior admission behavior. The plan
schema remains `operator-studio.iteration-plan/v1`. Existing v1 frozen catalogs
are validated with their original identity/digest and bounded replacement rules,
including the earlier conservative Python comment/whitespace feature. Neither
reading nor metadata recovery recomputes an old catalog with new requirements.

For a v2 controlled round, `iterationPlan.experiment` still contains
`parentPatchDigest`, qualified `parentSourceRunId` and one unique bounded
`{file,before,after}` edit. Its `factor` must identify the actual reconstructed
parent binding as `<file>:L<1-based-parent-line>:<symbol>`; for `num_warps = 4`
at run.py line 23, use `run.py:L23:num_warps`. The pure conservative scanner
supports Python source and one finite numeric literal at a standalone named
assignment, call keyword, or named comparison bound (`identifier < <= > >=
number`). For example, the last `4096` in `while block < n and block < 4096:`
may change with factor using that line and `block`. The identifier, operator,
boolean condition and every other source byte must remain exact. Same-line
multiple numeric sites for the same symbol, expressions, dispatch tables,
string/comment matches and unsupported lexical forms are rejected. No candidate
code is executed and no parser service or dependency is introduced.

`check_candidate`, submit and final admission all reconstruct the actual parent,
check its existing source/run/manifest binding and complete source file set,
then require precisely one numeric token change and its exact factor location.
The v2 result authority is `single_source_numeric_parameter`; the recorded
parameter contains file, parent line, symbol, kind and original/new literal.
A v1 result remains `bounded_source_replacement_only`. Initial construction and
correctness repair keep their existing exceptions and cannot be called strict
parameter experiments. A supplied experiment must still match the actual parent.

Host-controlled catalogs must pass plan/source admission even when roundId or
requireValidatedPlan is absent. Non-controlled degraded compatibility is unchanged.
New catalogs cannot be downgraded by model metadata. Source numeric isolation
does not prove semantic independence, runtime branch execution, causality,
correctness or a performance result. Structural algorithm rewrites are not
certified strict source-parameter experiments. Queue, Gate, shape/dtype/cases,
Profiles, budgets and shared serial scheduling are unchanged.

`tests/iteration-plan-test.mjs` retains explicit v1 fixtures and exercises v2
named assignment/call/comparison locations, exact remaining bytes, ambiguous
sites, strings/comments, multi-edits and source/parent identities. Managed Runtime
CPU tests use real Git Workspaces for v2 handoff and retain explicitly frozen v1
metadata recovery. Hardware effects and actual model compliance require separate
real receipts; these CPU checks do not establish optimization gains.


The shared direction reader distinguishes missing proof and overlapping ordered
ranges from a measured direction. Such current-best uncertainty selects the
existing `measure_unknown` advice, with `improvesBest=null`; identity may still be
`bound`. Baseline-direction uncertainty is used when no current best exists and
does not override independently established current-best progress. This is only
two order observations, not statistical confidence, and keeps the retained best,
original search horizon and clocks. A scalar-only old paired decision remains
unknown without migration or an automatic extra measurement/model call.

`history.mjs` preserves correct/reference starting-source compatibility only for
the known old decision policy `operator-studio.evidence-policy/2026-09-12` whose
stored comparison has no own `orderObservations` field. It omits only that new
reader field before exact comparison of all original fields, with every existing
source, correctness, profile and environment guard unchanged. It returns the
original stored comparison under `reference_start_only`, never backfilled new
direction or best authority. Missing/unknown policy or a conflicting present
ordered field cannot use this compatibility branch; old best state is not cleared.

Candidate role is profiler-only; omission remains the original paired request.
Explicit supported metrics and the existing current validated iterationPlan are
optional-profiler prerequisites, not new candidate correctness conditions. Reuse
reason as the question and hypothesis/expectedEffect/falsification as its decision
context. After observation, cite actual bound facts for the next choice or keep
the answer unknown; required acknowledgement alone is not proven benefit. No new
decision entity or model reviewer is used. Without diagnostics, source reasoning,
formal pairing and clearly labelled unmeasured hypotheses still support valid
experiments. Historical answers keep their original source/environment/spec/
profile/toolVersion/input/role; absent identities cannot establish identical
conditions or new-candidate metrics. Independent request_analysis is unchanged.

Optional scenario feedback never enters mandatory planning facts. New unified
context AgentRuntime appends at most eight feedback summaries/4KiB inside the
same untrusted experienceInstruction, after checking formatter block plus feedback
UTF8 bytes <=24KiB. No space means skip, preserve context/contextId, and record
actual injected/omitted counts and bytes in original promptAudit.selection.promptFeedback.
Old context/default/D remain unchanged. knowledgeCatalog is identity metadata only.

## P4 public call and identity examples

### Planning catalog entry

The public export in iteration-plan.mjs is:

```js
buildIterationPlanningContext({
  mission = {}, baseline = {}, roundFacts = null, runId, roundId = null,
  requireValidatedPlan = false, requireKnowledgeDisposition = false, experimentStart = null,
  experienceContext = null,
})
```

There is deliberately no `selection` or `experienceSelection` argument. Selection
is not an authority to add references. AgentRuntime reads the existing frozen
`state.iterationStats.roundExperienceSelection` for optional prompt feedback;
only experienceContext supplies the plan's reference catalog.

When experienceContext is supplied, the function invokes the existing public
validateExperienceContext with exactly `{projectId:mission.projectId,
missionId:mission.id,roundId}`. Missing/wrong identity or digest rejects with the
existing EXPERIENCE_CONTEXT_INVALID contract; it is not treated as empty.
Result has the following optional field inside its original catalogDigest:

```js
knowledgeCatalog: {
  contextId: experienceContext.contextId,
  repositoryRevision: experienceContext.repositoryRevision,
  roundId,
  // dispositionRequired:true only for explicitly enabled nonempty guidance.
  items: [
    { id, version, useAs },
    // restrictedView:'hardware-independent-parts' appears only when this exact
    // id/version has such an entry in experienceContext.knowledgeViews.
  ],
}
```

Items retain source order, select guidance only, and stop at seven. A valid empty
context produces `items:[]`, with its real contextId/repositoryRevision. Omitted
or null experienceContext produces no knowledgeCatalog property at all. The
original facts/history/required references remain subject to their 32KiB bound.
Optional scenario-feedback content is not in this catalog. A legacy invocation
without experienceContext keeps its original identity; it is never upgraded.
The flag defaults to false for direct helper callers; a valid empty guidance
catalog never gains it. Fresh AgentRuntime preparation enables it, while
metadata-only repair preserves the captured catalog unchanged.

Minimal public use, given context returned by the existing experience service:

```js
const { context, selection } = await experiences.retrieveWithSelection(query);
const catalog = buildIterationPlanningContext({
  mission, runId:'RUN_KNOWLEDGE_1', roundId:query.roundId,
  requireValidatedPlan:true, experienceContext:context,
});
// catalog.knowledgeCatalog.items contains only context guidance identities.
// Keep selection separately in the existing iterationStats sidecar.
const cited = catalog.knowledgeCatalog.items[0];
const knowledgeUse = cited ? [{
  knowledge:{id:cited.id,version:cited.version},
  action:'Change the one mapped source parameter.',
  singleVariableIntent:{factor:'run.py:L1:BLOCK',parameters:{BLOCK:512}},
  expectedObservation:'The qualified paired latency decreases.',
  failureCondition:'Correctness fails or a usable comparison does not improve.',
  implementation:{changeScopeIndex:0,experimentFactor:'run.py:L1:BLOCK'},
}] : [];
// Attach knowledgeUse to an otherwise valid existing iterationPlan. The example
// factor/line/value must be replaced with actual Workspace/experiment values.
```

validateIterationPlan retains its existing public argument object and validates
knowledgeUse against this catalog. An absent catalog with nonempty knowledgeUse
is CANDIDATE_KNOWLEDGE_REFERENCE_UNKNOWN, including legacy/no-context calls.
A mapped index out of this plan's changeScope, unequal intent/implementation
factor, or an experiment factor/file mismatch is
CANDIDATE_KNOWLEDGE_MAPPING_CONFLICT. No textual action is evidence of execution.
The validated observation optionally carries `knowledgeUse:[{knowledge,stage:
'planned',file,sourceEditMapped:boolean,parameterIdentity:'bound'|'unknown',
causalIsolation:'unknown',reason}]`. finalizeCandidateAdmission changes stage to
applied only for an admitted source reconstruction or controlled edit with the
host Diff proof below.
When the plan owns `knowledgeNotUsed`, the observation clones that declaration;
otherwise the field remains absent. Non-use declarations never create applied
usage, measured effects or causal evidence. Existing initial/repair source
reconstruction and controlled-source qualification keep their separate limits.

### Original host Diff proof

The property is named `workspaceDiffWitness`, not rawDiffWitness. The existing
public inspectCandidateDiff consumes original Workspace adapter input:

```js
const manifest = {
  workspace, dirty:true, changedFiles:['run.py'], diff:actualGitDiff,
  digest:contentDigest(actualGitDiff), // exact sha256: prefix + 64 lowercase hex
};
const checked = inspectCandidateDiff({
  agentResult:{candidates:[candidateWithValidPlan],recommendedCandidate:candidateWithValidPlan.id},
  manifest, provider:{slug:'fixture',name:'Fixture'}, runId:'RUN_KNOWLEDGE_1',
});
const witness = checked.verifiedCandidates[0]?.workspaceDiffWitness;
```

Original candidate file declarations and normal admission must still pass.
Only an admitted candidate whose iterationPlan owns knowledgeUse can receive
this optional witness. Manifest diff must be a nonempty string, changedFiles an
array of at most256 names, and `contentDigest(manifest.diff)===manifest.digest`.
When that proof is unavailable, a provider-supplied workspaceDiffWitness is
removed; no witness is guessed and existing admission is not renamed success.
The supplied Workspace adapter remains responsible for safe relative file paths.

Exact output:

```js
workspaceDiffWitness: {
  schemaVersion:'operator-studio.workspace-diff/v1',
  authority:'host-workspace-manifest',
  actualDiffDigest:contentDigest(canonicalJson({
    schemaVersion:'operator-studio.workspace-diff/v1',
    changedFiles:manifest.changedFiles.map(file=>file.replaceAll('\\','/')),
    diff:manifest.diff,
  })),
  rawDiffDigest:contentDigest(manifest.diff),
  diffBytes:Buffer.byteLength(manifest.diff,'utf8'),
  changedFiles:normalizedChangedFiles,
}
```

`actualDiffDigest` and `rawDiffDigest` have distinct input definitions even though
both are prefixed SHA256. The former cannot be computed by renaming patchDigest.
After finalizeCandidateAdmission, the original iterationPlanning may add:

```js
knowledgeUseBinding: {
  planDigest:contentDigest(canonicalJson(normalizedIterationPlan)),
  actualDiffDigest:workspaceDiffWitness.actualDiffDigest,
  candidateDigest:candidate.patchDigest, sourceRunId:candidate.sourceRunId,
  sourceSetDigest:sourceObservation.sourceSetDigest,
  contextId:planningContext.knowledgeCatalog?.contextId ?? null,
  roundId:planningContext.roundId ?? null,
}
```

Current raw witness requires rawDiffDigest exactly equal candidate.patchDigest.
The original source observation and controlled experiment proof remain required
for applied mapping. Numeric parameterIdentity is bound only when there is
exactly one declared key equal the observed numeric symbol and its number equals
the actual signed source value after the edit. String values or unrelated keys
remain unknown. causalIsolation is always unknown for this source-only proof.

### Actual optional prompt composition boundary

No new public formatter/helper export was added. The tested production boundary
is existing `createAgentRuntime(options).startRun(input)` in agent-runtime.mjs.
It calls public formatExperienceContext first, then appends optional scenario
feedback in that same experienceInstruction for the unified policy only.
Public buildCandidateGenerationPrompt receives experienceInstruction but does
not independently fetch/append feedback. Tests must inspect actual injected
Provider text and the original saved prompt audit, not a duplicate formatter.

The existing sidecar must match context/project/Mission/round and selected
item order/source/id/version. It supplies feedback[] from the authorized selector.
Only feedback whose every knowledge ref is in selected guidance is considered.
Each injected row is exactly `{id,version,type,state,conclusion,knowledge,
facts?,originalConditions?,observation?}` from that authorized pointer. At most
8rows/4096UTF8 bytes including the feedback delimiters/wrapper; total original
formatExperienceContext block plus appended feedback is at most24576UTF8 bytes.
The original frozen block is never shortened. If no row fits, appendix is absent.
The wrapper is explicitly UNTRUSTED JSON DATA with original condition limitations.
Old/default/D context adds no appendix or promptFeedback field.

The existing saved audit at `<bridgeDir>/prompt-audits/<runId>.json` includes
`selection.promptFeedback` exactly:

```js
{
  available: selection.feedback.length, injected: includedRows.length,
  omitted: numberOfRowsNotInjected,
  baseBytes: Buffer.byteLength(originalExperienceInstruction,'utf8'),
  feedbackBytes: Buffer.byteLength(actualAppendix,'utf8'),
  renderedBytes: baseBytes + feedbackBytes, softByteLimit:24576,
  gaps: omitted ? ['optional-feedback-not-injected-within-context-or-budget'] : [],
  authority:'optional-untrusted-advice-not-adoption',
}
```

`available` is0 if feedback is absent/nonarray. Invalid/not-selected rows and rows
over the eight/4096/24576 cap count omitted. Rows after the first100 count omitted
without inspection. This is injection audit, not adoption or causal effectiveness.
The audit's top-level prompt is the actual complete text, promptBytes is its UTF8
size, and promptDigest hashes exactly that text. `state.agent.promptAudit.path`
identifies the saved file; it is not a second feedback ledger.

Minimal no-network observation of the real startRun prompt boundary can reuse
the existing injected OpenCode planning transport; this proves prompt delivery,
not candidate generation/GPU execution or a managed-runtime planning catalog:

```js
let sent;
const fakeClient = {
  baseUrl:'fixture://no-network',
  health:async()=>({healthy:true,version:'cpu-fixture'}),
  providers:async()=>({connected:[]}),
  createSession:async()=>({id:'ses_KNOWLEDGE_PROBE',title:'CPU fixture'}),
  promptAsync:async(_id,payload)=>{sent=payload.text;},
};
const runtime=createAgentRuntime({mode:'opencode-server',opencodeClient:fakeClient,
  bridgeDir:temporaryDirectory,mainAgentBudgetMs:1000});
const state={activeMissionId:mission.id,activeProjectId:mission.projectId,
  missions:[mission],runtimeEvents:[],iterationStats:{}};
ensureRoundBudgetStarted(state); // a fresh fixture only; never reset a real clock
// Retrieve query/context/selection with exactly this admitted roundId.
state.iterationStats.roundExperience=context;
state.iterationStats.roundExperienceSelection=selection;
await runtime.startRun({state,mission,goal:'Inspect frozen knowledge only',
  roundId:context.roundId,experienceContext:context});
const audit=JSON.parse(await readFile(state.agent.promptAudit.path,'utf8'));
// Compare sent===audit.prompt, the actual appendix, and promptFeedback byte fields.
```

The sample uses existing pure budget and temporary-file APIs. The fixture context
must match the admitted fresh roundId; no hand-relabelled context is valid.
The OpenCode path owns planning only. Managed candidate generation uses the same
startRun experienceInstruction and additionally calls buildIterationPlanningContext
with experienceContext; its existing provider/workspace/budget guards still apply.
