# Round Experience Service

Unified `buildQuery` and `prepare` accept optional host `taskState`, freeze it with
the selected context and reject conflicting same-round or inflight inputs. The
selection sidecar must match the same canonical task state. Same-round reuse
retains its original selection, including across JSON reload, without a new read.

Fresh U query construction marks explicit operator/frozen structures as task
features and Mission goal/title/topic excerpts as background. Optional feature
`role/origin` are query provenance only. Display names cannot supply the primary
request route or change applicability/measurement facts. Current committed errors,
source windows and feedback keep the existing public preparation path. Frozen
same-round contexts never receive a new query or evidence-packing projection.

Fresh unified queries may project optional `conditions.operators` and
`semanticContractDigest` only from a validated frozen same-Mission snapshot whose
canonical `semanticContract.operator` strictly equals the formal Mission scope
operator. The list is exactly that single declared operator. The fingerprint is
`contentDigest(canonicalJson(snapshot.semanticContract))`, excluding snapshot and
Mission identity; the existing validated frozen test-specification digest branch
is unchanged. No operator alias, filename, source token or guessed structure can
supply these fields. When the declaration or strict binding is unavailable, both
fields are omitted, rather than filled with an empty list or guessed digest.
Old frozen contexts and original semantic/specification bytes remain unchanged.

The five new pointwise knowledge records use reviewed exact operator and both
semantic-contract/test-specification fingerprints plus reviewed exact parent
source-file fingerprints as applicability constraints.
When no computational structure is known, a separately declared operator identity
can qualify guidance only when both reviewed semantic/specification fingerprints
match. Source relevance, reviewed procedure, actual source binding, stage and
change-scope checks still apply. Contract, specification or source revisions
require review of new fingerprints. This is a bounded
declaration match, not general semantic understanding, proof of current source
implementation, hardware validation or authorization to modify source.

Only `buildQueryWithSource` copies a verified host-read single-file
`taskState.sourceDigest` into optional `conditions.sourceDigest`; an explicit
different condition fails closed. No reader, multiple files, missing snippets or
ambiguous file identity leave this new condition absent. The frozen context must
bind this condition to the same task-state source digest. This allows reviewed
source-version applicability without inferring whether source implements a method.
An unmeasured changed source does not receive invented committed history or an
optimization stage, and its former initial-construction advice no longer matches
the reviewed seed version. Old frozen conditions remain unchanged.

Fresh unified production/probe queries now explicitly set `purpose:'guidance'`.
The source-aware normalization retains that purpose, and the selection sidecar's
`query.purpose` must equal the frozen context's optional `selectionPurpose`.
Old same-round contexts without either field retain their original identity and
are reused without a new selection or purpose backfill. The purpose grants no
source, execution or measurement authority.

Each fresh unified query also retains `taskState.guidanceStage`: `initial` when
the existing committed same-Mission facts reader has no latest round, otherwise
`optimization`. An explicit host stage conflicting with that history is rejected
before retrieval; a frozen semantic declaration cannot supply this stage. This
is a conservative retrieval phase filter, not proof of an implemented method,
an allowed source change, a usable control or a single-factor experiment. The
guidance selector may withhold reviewed parameter/scheduling methods before an
optimization stage and may exclude unclassified methods from optimization
guidance as `delta-prerequisites-missing`. That exclusion does not mean the method
is invalid, already implemented or ineffective. Source windows still need their
own independent semantic review. Old frozen stages/contexts are never backfilled.

When no explicit semantic structure is declared, a fresh unified query can
project `matrix-multiplication` from one deliberately narrow frozen mathematical
declaration. Only the already digest-validated same-Mission semantic snapshot
whose operator agrees with the Mission qualifies. The formula must contain one
standalone simple `output=left@right` statement, with no comments, quotations,
negation, examples, conditional matrix statement or compound matrix expression. The statement
may retain the literal `no bias` / `no TF32` qualifiers. Output and at least one
operand must have identical two-dimensional shape/dtype/layout declarations in
both `semanticContract` and the frozen correctness tensor specification. An
undeclared intermediate operand needs one preceding indexed two-dimensional
assignment in the same formula; each index must resolve, by case folding, to
exactly one declared dimension name. Conflicting assignments, tensor declarations,
case-fold collisions or incompatible matrix dimensions leave structure unknown.
The feature basis identifies the exact formula character ranges and tensor
declaration paths. This is a query projection of explicit mathematical intent,
not proof that the current or future source implements that operation. It does
not change the original semantic/specification bytes, digest, oracle, Gate or
clock. No operator-name aliases, source-pattern recognizer, inferred absence of
reduction or executed-source validation is introduced; unsupported mathematical
notation remains unknown rather than receiving a guessed structure.

`buildQueryWithSource` is the shared asynchronous source-aware projection for
fresh preparation and the ordinary Mission probe. Its optional injected
`readKnowledgeSource` port returns bounded `{path,sourceDigest,text}` snippets.
The composition root uses existing read-only Workspace capture, falling back to
the registered immutable Project import only when no Workspace exists. Paths
identify `observed-workspace` or `project-import`. The existing composition reader
now reuses `buildKnowledgeSourceSnippets(files,{origin})` and hashes every full
UTF-8 file before requesting literal `#chars-start-end` source windows. The same
four-snippet, 2000-character-per-snippet and total 8192 UTF-8 byte bounds remain.
This can include a later kernel after lengthy fixture/input code without changing
the Workspace capture or immutable-import read. The file digest covers the full
observed file, not merely the excerpt. Normalized snippets with exactly one file
stem (removing a `#chars-start-end` or historical `#prefix` suffix) and exactly one
full-file digest supply `taskState.sourceDigest`. A conflicting explicit host
digest fails closed, and multiple files/digests do not create an inferred binding
or a fictitious bundle digest. Missing windows do not prove an absent method. A read
does not establish which bytes startup will restore later. Missing declaration
or import leaves missing-source gaps; invalid/changing source fails explicitly.
Source reads use the existing bounded read deadline. No code is executed.
Committed latest-round failures and planning facts also enter `taskState.feedback`
as retrieval text; their observed/unknown classification is not promoted.
Fresh unified queries extract error codes/messages/reasons/stderr through bounded
existing error containers. IDs, JSON member names and artifact paths remain in
the original round facts or provenance, not the search prose. Observation text
contains only its recorded name/value/unit; fact IDs stay in basis. Only the
latest committed round contributes current failure intent, so a newer success
does not promote an older failure as current. Full history and legacy D remain
unchanged. These fields still cannot establish a bottleneck or a root cause.

For ordinary production calls without a host task state, a validated frozen
`semanticContract.execution.knowledgeTaskState` supplies declared task constraints
and method claims. Its top-level sourceDigest is deliberately removed: retrieval
precedes Workspace restore/checkpoint, so the semantic declaration, independent
oracle and previous candidate cannot identify the imminent source. Unbound claims
remain audit data and produce unknown source gaps. Even bound method/change labels
never hard-exclude records. There is no automatic source-pattern recognizer or
Agent declaration promotion. Explicit probe text remains caller-supplied data;
only the ordinary Mission projection reads through the host source port.

## Conditional use/effect collection (P4)

prepareRecord optionally freezes knowledgeFeedback {templates,gaps,audit}. It
requires original verifyObservationEvidence and verified scopeSource spec/acceptance.
Bindings separate plan/testSpec/environment/candidate/acceptance/actualDiff digests.
No identity guessing from current query or legacy plan. collect/record/pending use
same path; feedback adds no GPU probe. Recalled/injected refs, planned actions,
applied source edit, usable observation and attribution are distinct. ID is not
use. Effect groups all applied refs once, never whole gain per knowledge.
Facts only use original raw-bound Gate/comparison/stability, never speedup/free
text. Multiple refs, unstable/unknown control or causal isolation => inconclusive.
NUMBER token alone is no causal proof. The composition root may inject the
fixed real CPU verifier documented in ../cpu-execution-evidence.md; mock/custom
and missing-original-proof results remain unavailable. CPU fixtures prove
software behavior only.
Fresh AgentRuntime catalogs may require exact use/non-use declarations. The
feedback service reads that original host-bound plan/catalog; it does not infer
use from prose or add a declaration to an old plan. Optional
`knowledgeNotUsed:[{knowledge:{id,version},reason}]` remains a declaration layer
separate from the existing source mapping and result qualification below.
Applied usage accepts the original controlledExperiment witness or the separately
admitted initial/repair sourceEdit with source_reconstruction_only authority,
matching captured mode/parent, exact-byte whole-source controls and actual
Candidate/Diff/plan identity. This only proves mapped source adoption. A sourceEdit
cannot supply a measured parent or numeric parameter qualification; control,
causal isolation and unqualified performance stay unknown. Original immutable
Candidate reading, execution verification and idempotent annotation writes remain
required. Historical plans without this witness are not upgraded.
Fresh `knowledgeUse.sourceApplication` with `host_diff_source_range` also permits
an applied source-association annotation when its original clean initial/repair
start, plan/range, complete file/source-set digest, current candidate and original
host Diff witness all match. The annotation says only that the Agent-associated
range changed; semantic adoption, executed branch and causal benefit remain
unknown. Its audit adds `sourceMappingScope=agent-associated-changed-range-not-semantic-adoption`.
It grants no controlled/numeric parameter authority, qualified control or method
gain. Missing, altered or historical range proof retains the old unknown gap.
Optional pending knowledgeFeedback freezes annotation templates in journal intent.
Write observation first then bind its exact ref into templates. Recovery inspects
all expected annotations: any missing => {status:'absent',progress}, even when
observation exists. Progress lists recorded/absent; exact retry fills suffix without
duplicates. Old plans lacking templates stay observation-only; no backfill. Errors
remain blocking. No new execution state, clock, queue or service.


## Purpose / Responsibilities

在既有轮次启动路径冻结可审计经验，并把经可信验证的执行观察追加到经验服务。不是第二条 workflow；不运行 Agent、测试、GPU 或网络，也不授予发布权限。

## Public API / Inputs

`createRoundExperienceService({experienceService,resolveAccess,verifyObservationEvidence,prepareObservationEvidence?,nowMs?,timers,timeoutMs=3000,preflightTimeoutMs=30000,experienceCondition?})` 返回冻结的 `{preflightCollection,prepare,collect,record,preparePendingCollection,writePendingCollection,inspectPendingCollection}`。

- experienceService：注入公开 retrieve/recordObservation API，不默认导入 repository。存在可选 `retrieveWithSelection` 时一次调用取得内容和审计清单；仅缺少该端口时用原 retrieve 并派生明确标记的清单。旧 retrieve-only 注入签名与返回形状不变；其新 context 同样必须通过 fresh 准入重验。
- experienceCondition（可选，构造期）：受控经验条件，只能是 [经验契约](../experience-contract.md) 的冻结枚举 `EXPERIENCE_CONDITIONS` 之一（`facts-only`/`local-only`/`local-and-wiki`）。**省略即当前行为**，不新增任何查询键。显式给出时构造期同步校验：未知/`null`/空串/非字符串值、或注入的 experienceService 没有 `retrieveWithSelection`（旧 retrieve-only 注入无法表达条件），都在任何有副作用操作之前以 `TypeError`+`EXPERIENCE_INVALID` 失败，绝不静默退回未过滤的经验。显式条件在每**新**轮作为 `query.selection.experienceCondition` 原样下发，绝不改 rank/配额/预算。
- resolveAccess({state,mission})：可信同步授权端口，返回 `{projectId,allowedProjectIds:[]}`；必须与 activeMissionId、mission.id/projectId 一致。组合根负责确认本地 Project 存在，不从正文推断权限。
- verifyObservationEvidence({state,mission,observation,signal})：只读可信验证，返回 `{verified:true,evidence,summary?,scopeSource?}` 或 `{verified:false,code?}`。true 必须建立真实执行回执与完整凭据绑定；不能只是转发调用者 verified 字段。可选 `scopeSource={evidence,packageDigest,acceptance:{digest,testSpecDigest,semanticDigest},testSpec}` 只来自同一次原执行包验证；原 manifest 内容摘要、acceptance、原 testSpec/semantic 摘要及完整 evidence 必须绑定一致。它不来自 Agent、查询或当前 Mission 的替代规格。
- timers：显式 setTimeout/clearTimeout。timeoutMs 为正有限值，最大 120000 ms；方法可指定更短 deadline。

`prepare({state,mission,roundId,scope?,timeoutMs?})` 返回校验过的冻结 context。roundId 由原轮预算提供，已有预算时必须匹配。默认 operator/tags 来自 Mission；硬件/架构优先消费同 Mission 的实际 `resolvedTarget`，否则使用经过校验的可选 `mission.targetProfile`，最后回退 Mission 声明 hardware（架构未知）。全新轮的默认查询仅从同 Mission、原 schema/version/digest 完整且通过既有语义校验的 frozen semanticSnapshot.testSpec 投影 dtype/primary shape，规则见下文；未冻结、无身份、错误摘要或不能确认的事实不补造。后端名称不得作为硬件或架构；配置和已知实测身份冲突以 `ROUND_EXPERIENCE_TARGET_CONFLICT` 阻止读取，持久化读取失败状态，不覆盖观察。显式 scope 不得绕过配置或实测目标。

默认任务 scope 的两个维度分别判断：全部非空输入合同的 dtype 必须是相同的具体规范拼写，才带单元素 dtype；mixed、缺失、unknown/符号或当前无法确认的类型保持空，不把多个类型拼成 OR。具体拼写识别仅用于保守投影，不代表设备支持或精度转换。shape 只取 benchmark.primaryProfile 唯一命名条目的 dims，并核对其非负安全整数维度与每个输入的符号/常量 shape、该 profile 的 inputShapes 完整一致；缺失、重名、符号值、额外未使用维度或冲突均省略 shape。不调用 factory，不取首 profile，不合并各 profile，也不从目标正文或源码猜值。

投影表示冻结任务声明，仅供该 primary 工作负载的建议检索；不是硬件观察或全 profile 适用证明。每条经验仍携带原 scope，全部正确性、required/protected profiles、Gate 和原时钟保持原规则。显式 scope 沿用原语义，不自动补任务维度；执行观察也不从新查询条件补写 dtype/shape。

新读取的 status 与 selection.targetAttribution 一并冻结 `targetBasis`（observed/configured/declared/explicit-scope）、实际检索 hardware/architecture、可选规范化 targetProfile 和静态能力目录 snapshot（schemaVersion、完整 entries、内容摘要 revision）。配置版本与目录版本是不同身份。未知架构带 `ROUND_EXPERIENCE_TARGET_UNRESOLVED`，即使已观测 hardware 也不编造 architecture。目录不供给设备 features/software，这些维度仍只能来自同 Mission 实际观察。

新检索返回的 context 和同次 in-flight 检索的共享结果，均调用 `validateExperienceContext(context, expected, {fresh:true})`，在 ready/context 写入前检查硬件执行观察的完整 operator/dtype/primary shape 身份。注入 retrieve-only 或 retrieveWithSelection 返回摘要有效但条件不完整的观察时，也明确拒绝；不裁剪其 items 或重算 context 来掩盖错误。统一规则由经验领域契约负责，不在本服务复制选择器。

同轮重开/修复不重新检索、不升级经验或能力目录版本、不改变原预算。默认重入优先沿用已冻结 context.scope 的 dtype/shape，旧空维度跨版本也保持原 contextId，不因当前已知任务规格补字段；下一新轮才使用投影。此兼容分支仍校验原 context/selection 摘要、授权、operator/tags、目标和条件，显式增加/修改/删除冻结 scope 仍拒绝。首次实测补全原未知架构仍沿用原无架构快照；新增/替换任务配置、改变已知目标或篡改审计 scope/目录摘要均拒绝。旧无 profile/无归属扩展的记录按原冻结语义恢复。

`record({state,mission,observation,timeoutMs?,signal?})` 接收 `{evidence,evidenceRefs?}`；evidence 沿用 [经验契约](../experience-contract.md) 完整字段。缺 Mission/Candidate/run 或四类摘要/硬件/模式/结果时返回 `{status:'skipped',code:'EXPERIENCE_BINDING_MISSING',missing}`，不调用验证器或写入。合法完整字段还必须经可信端口验证，且回执规范化后逐字段一致；内容仍仅由原绑定结果与可信 summary 构造，summary、正文及 refs 不为 typed scope 改写。scope 保留 Mission operator/tags 和证据实际 hardware/architecture，仅从可信 `scopeSource` 的原包 testSpec 复用上文保守解析，补统一具体 dtype 与唯一 primary dims。二者必须都完整，才允许新观察写入；缺失时明确 `ROUND_EXPERIENCE_SCOPE_UNAVAILABLE`，不创建任意 dtype/shape 的观察。原包证据/摘要冲突以 `ROUND_EXPERIENCE_SCOPE_CONFLICT` 拒绝。主形状仅界定整项任务的检索范围，不把正确性 case、失败 case 或全部 profile 变成该主形状的性能结论。

执行观察 scope 仍为 immutable，公有 update 仍仅允许 status。已 typed 的重复观察沿用原严格 append 幂等；遇 evidence conflict 仅允许调用既有 `inspectObservation`，按原 input 只将 dtype/shape 恢复旧空 `[]/{}`，其余所有字段原样，由原 canonical identity 严格确认旧记录。匹配时返回原 head/status/version，不回填、不新增版本；未匹配或其他冲突照常拒绝。缺原规格的旧回执也只能按完全相同 input 查询已存在旧记录，absent 时 skip。缺失恢复查询端口显式失败，不回退新写空 scope。原 frozen pending plan 的 input 不改；旧空计划不存在记录时也不会新建泛化观察。实际目标冲突的 `resolvedTargetMismatch` 原行为不变，目标状态仍无跨 Mission 泄漏。

`collect({state,mission,observations?,timeoutMs?})` 最多处理 20 个 observation。省略列表时仅检查终态 `state.benchmark.result.experienceEvidence`，refs 来自 experienceEvidenceRefs；旧 runner 不具备该字段或包摘要就显式 skipped，不改造/伪造旧结果。共享 GPU 组合根会重新验证执行包 admission、prepared artifact、Mission/Workspace/Candidate 绑定后才返回 verified；worker 自带的 verified 标志不具授权力。共享 GPU 经验始终 `publishable=false`。返回 `{status,recorded,existing,skipped,records}`。record 返回 recorded/existing 时含 experience/created；幂等由已绑定 evidence key 保证。

Mission 的 `executionMode` 由上游准入冻结为 `generate-only` 或 `iterate`，缺省为 `iterate`。三个观察入口先验证 active Mission/Project 授权；显式 `generate-only` 时，`preflightCollection` 和直接 `record` 返回 `{status:'skipped',code:'ROUND_EXPERIENCE_GENERATE_ONLY'}`，不调用预热、证据验证或观察写入端口。`collect` 保留最多 20 项的输入约束，返回同一 code、零 recorded/existing/skipped 和空 records，并用该跳过状态替换旧 `iterationStats.experienceCollection`，不把旧收集成功算作本轮证据。即使保留了终态 GPU 结果或显式传入 observations，也不能绕过此屏障。策略只看已授权的 active Mission，不根据设备探测失败或观察内的 executionMode 自动降级。

`generate-only` 的首次生成、同轮重试和新轮准备仍调用原 `prepare`：真实检索、来源/版本/摘要校验、选择清单及同轮冻结均不变，检索错误仍传播，不制造空 context 或执行观察。无实际目标时沿用 declared 标记，不伪造 resolvedTarget。`iterate` 与缺省模式保留原观察验证和预热预算；默认 collect 在无终态结果证据时不会触发 verifier。此服务不决定 Agent 重试或 Queue 调度，调用签名不变。

## Outputs / Invariants

### 显式接收异步测试的观察

三个 Pending 方法只供已有反馈命令使用。`preparePendingCollection({state,mission})` 通过纯 `pendingExperienceBinding` 核对已接收、资源已释放的冻结候选测试，并按原可信验证器生成 `operator-studio.pending-experience-plan/v1`。该计划冻结完整写入内容与 Mission/Project、manifest、Candidate、生成 run/round、测试 task/run 身份。取消、基础设施故障等 blocked 反馈返回明确 skipped；缺证据或验证不通过不写库。未接收、未知状态和身份冲突以 `ROUND_EXPERIENCE_PENDING_CONFLICT` 拒绝。

`writePendingCollection({state,mission,plan})` 重新核对计划与当前证据，经原 recordObservation 写入，返回带 binding 的 recorded/existing/skipped 摘要；目标不符保留实际证据及 targetMismatch。`inspectPendingCollection` 只调用经验服务的 `inspectObservation`，返回 absent 或已有 collection；缺恢复查询端口抛 `ROUND_EXPERIENCE_RECOVERY_UNAVAILABLE`，查询失败不视为空库。观察始终不可发布。

计划由命令日志在写入前保存；恢复先查询，明确 absent 才以原内容幂等补写，已有记录只重放状态。接收晚到的已完成结果不续期执行或模型预算：只读 GPU 环境预检限时 30 秒，验证、写入、查询分别受 timeoutMs 约束；已开始写入的超时保留 effectUnknown。原 generate-only 的通用 collect/record/preflight 屏障保持不变；只有明确接收已测反馈的入口允许收集，不要求继续生成。历史已接收但未收集的反馈不自动补造经验。

Mission and explicit query hardware lists retain strict input validation: scalar,
non-string, oversized and empty-string entries are errors rather than silently
filtered conditions. An explicit architecture cannot fill an undeclared resolved
architecture. Omitted or empty explicit dimensions use the bound target. Actual
execution observations may report a mismatch, but cannot rewrite its provenance.

context 只存 `state.iterationStats.roundExperience`，利用既有 Mission 投影/恢复保留；无顶层 context。来源、versions、scopeDigest、contextId 均可核查。同轮已有 context 只校验/冻结/复用，不重新查询人工更新；不同轮才取得新快照。恢复对象也必须摘要有效，不能用当前最新经验悄悄替换。进程内同一 state 对象的并发准备共享 Promise。

同轮冻结的审计清单保存在 `state.iterationStats.roundExperienceSelection`（与 `roundExperience` 同 round 的 sidecar）：含选中/排除记录的 ID/version/source/reason、策略版本、repositoryRevision/contextId、`contextBytes` 与 `renderedBytes`（均按 UTF-8 `Buffer.byteLength` 实测）。内容和清单来自同一次仓库读取，严格核对 contextId/revision/scopeDigest、身份、选中记录的顺序/版本/来源；审计端口返回不一致时以 `ROUND_EXPERIENCE_SELECTION_CONFLICT` 阻止本轮准备，存储错误不吞掉。旧结构/旧 retrieve-only 注入仍可读，其清单标记 `auditSource:context-derived`、`exclusionReasonsRecorded:false`、原因 `frozen-context`，不编造排除原因。同轮恢复不重查、不刷新清单。显式条件时清单按检索端口原样保留 `experienceCondition`；省略模式不写该字段（旧清单零迁移）。全新轮的检索同样受条件冻结约束：返回审计里的条件必须**严格等于**构造期配置，清单漏条件或条件不同都在写回 ready/冻结 context 之前按 `ROUND_EXPERIENCE_SELECTION_CONFLICT` 拒绝，绝不落盘一份与配置不符、看起来正常的冻结上下文；省略模式（`undefined`）保持兼容——清单本来就不带该字段时严格相等成立，不要求补写新字段。

同轮冻结同时冻结条件：以同一 roundId 复用既有冻结 context 时，配置的 `experienceCondition` 必须与冻结清单记录的条件**完全一致**；冻结清单缺该条件（旧清单、`context-derived` 清单或被换掉的清单）与条件不同一样按 `ROUND_EXPERIENCE_CONTEXT_CONFLICT` 拒绝——绝不重新选择、不给旧清单补写它从未使用过的条件、也不改标签。只有全新逻辑轮才按配置条件选择。校验发生在写回任何状态之前。进程内同一 state 对象的并发准备共享 Promise（模块级 pending），但去重只对**同一冻结条件**成立：claim 携带构造期条件，复用前严格比对，不同条件的实例并发准备同一轮按 `ROUND_EXPERIENCE_CONTEXT_CONFLICT` 拒绝，绝不把先到条件的 context 当成本轮结果；同条件仍照旧去重。

存在真实 `retrieveWithSelection` 端口时，prepare 传 `query.selection={policyVersion,features,target,preferredIds?,repeatedAttempts?}`（方案 D 选择）：策略版本静态取自 [experience-selection](../experience-selection.md) 的冻结导出 `WIKI_SELECTION_POLICY_VERSION`，模块缺失即加载失败并阻止依赖该轮知识的新 Agent 启动，不静默退回无知识。

`features` 至多 8 条、每类（structure/failure/symptom/technique）至多 2 条，0 条合法。来源只有两类：Mission 显式字段与已提交事实。structure 仅取 Mission 显式声明的算子身份；symptom/technique 由 Mission goal/title 原文经固定词表映射为可匹配 wiki topic 的假设；failure 与"上一轮已尝试的改动"由已提交同 Mission 事实映射。**候选文件名/产物路径不是结构证据，指标名与耗时数值不是症状**——它们只是测量名，不能当作已观测瓶颈，因此不进入特征。失败特征先判定 infrastructure/provider 分类并整条排除，只保留正确性/编译/算子失败。每条特征都带非空 basis（≤1000），不产生硬件能力、不猜根因、不带数值置信度。

事实只来自已提交、已归档且绑定同一 Mission 与 Project 的轮次事实：归档 `runHistory.roundFacts` 与 `iterationStats.roundFacts` 合并后按各自 `recordedAt` 排序，**旧快照不得遮蔽更新的归档事实**。归属必须双向已知且一致——`previous.missionId` 与 `target.missionId` 都必须等于本 Mission，`previous.projectId` 与 `target.projectId` 都必须存在且都等于本 Mission 的 Project；Mission 没有已知 projectId、owner 缺失或两个归属字段互相矛盾时整条排除，不互补、不取其一、不拿别 Project 事实凑数。缺 run 身份、别 Mission、别 Project 的条目一律不参与。未提交对象与别 Mission 的 benchmark 不能造出任何事实。

`target` 的 hardware/architecture 与规范 scope 一致；capabilities/software 只在 `resolvedTarget` 显式为同一 Mission 提供时读取，未知维度保持空数组（不从 goal、tags、backend 名或硬件字符串反推）。

`preferredIds` 只绑定能由既有证据指认候选的经验 ID：候选身份以已提交事实的真实字段 `candidate.id` 为先，`previous.candidateId` 只是历史兼容字段、仅在其缺失时回退（previous 未必是候选身份）；当前最佳取 `state.currentBest.candidateId`。冻结 context 中的执行记录必须同时满足 `evidence.missionId` 等于本 Mission、`projectId` 等于本 Mission 的 Project，且 `evidence.candidateId` 等于上一失败候选、当前最佳或本轮执行候选之一；绑定不上就整体省略，不给全部收集记录套同一个偏好。

`repeatedAttempts` 的尝试身份 = 修改内容（patch/package 摘要）+ 参数与环境（environment 摘要）+ 验收条件（acceptance 摘要）+ 实际执行条件（hardware/architecture/executionMode/operation），用递归键排序的 SHA-256 得到有界 `attempt_<64hex>` 身份。**刻意不含 candidateId/runId**：同一修改在全新 candidate 身份下重提仍可判定为重复；但完整来源身份（`evidence.missionId`/`runId`/`candidateId` 三者都非空）是声明重复的前提，缺任一必需摘要、执行条件或来源身份即不声明（保留 unknown）。当前尝试与其归档对照都必须来自**终态** benchmark（沿用既有生产状态集合 `complete`/`failed`/`cancelled`）：running/idle/queued 的执行可能已缓存 `experienceEvidence` 但尚未结算，不得据此声明重复；归档条目还必须在已给出的 `roundFacts` 项目归属与 Mission 矛盾时排除。重复成立后，只有冻结 context 中能逐条重算、确认同一身份**且** `evidence.missionId` 等于本 Mission、`projectId` 等于本 Mission 的 Project 的执行记录才被降权（精确 id/version）；别 Mission/别 Project 的同 digest 记录不得降权，只有 id/version 的收集摘要不足以判定即不声明——绝不把同一 key 套给所有收集记录，也不因一次重复封禁整类技术。旧 retrieve-only 注入不传任何新增参数。审计 sidecar 保留检索端口实际使用的策略版本，不用旧 retrieve-only 版本号覆盖 D 选择。

roundExperienceStatus 记录 preparing/ready/failed；experienceCollection 记录有界的计数、ID/version/evidenceKey 或 skipped 原因。迟到检索结果不写状态，也不替换别的 Mission。读取人工 advice 不会调用任何 Agent 端口。

CPU/仿真保持 development-record，所有写回观察必须 publishable=false。验证失败返回明确 skipped；摘要冲突、存储/超时错误不吞掉。batch deadline 传递到 record 和 verify 的组合 signal，截止后不再发起新写入；已经开始的存储写可能无法物理取消，超时保留 effectUnknown，后续以同证据键显式核实/幂等重试。

## Dependencies / Side Effects

仅导入 round-budget-contract 的只读 inspectRoundBudget、iteration-loop 的原 Mission 剩余时间纯函数、experience-contract 的公开纯 API、operator-test-evidence 的失败分类/backend 判定、静态导入的纯选择策略模块、pending-feedback 的纯身份规则、execution-package-contract 的规范化 JSON 与 `node:crypto`（尝试身份摘要）；没有动态加载器或域应用的旁路。计时、授权、验证与经验存储均由端口提供。内存变更仅 iterationStats 的冻结 context、选择清单 sidecar 与两个状态记录。无 state-store、FS/HTTP/Provider 实现、发布 Gate 或硬件依赖。

任务 scope 投影还只读依赖 semantic-snapshot 的公开纯校验 API；原始身份字段先检查，并拒绝工厂式 snapshot 包装，避免校验嵌套快照后误读未验证的外层 testSpec 或补造缺失来源。可选事实不可用时不新增 scope 条件，原语义/工作流错误仍由原入口负责。

## Error Contract

ROUND_EXPERIENCE_ACCESS_INVALID、CONTEXT_CONFLICT、EVIDENCE_CONFLICT、LIMIT_EXCEEDED、TARGET_INVALID 为 409；ROUND_EXPERIENCE_TIMEOUT 为 504，带 stage/effectUnknown。TARGET_INVALID 覆盖：未解析 hardware 位置出现 backend 名、显式 scope 与已绑定执行目标冲突、显式 scope 非普通对象。领域及存储错误原样传播。缺端口/非法时间为 TypeError；非法 `experienceCondition`、或显式条件缺少 `retrieveWithSelection` 端口，为构造期 `TypeError` + `EXPERIENCE_INVALID`（400），在任何副作用之前同步失败。失败必须阻止依赖该步骤的新 Agent 启动，不回退为空上下文。

## Example / Verification

```js
await roundExperience.collect({ state, mission });
const context = await roundExperience.prepare({ state, mission, roundId });
// Existing Agent start receives experienceContext: context.
```

`node tests/round-experience-service-test.mjs`、`node tests/agent-round-service-test.mjs`、`node tests/experience-service-test.mjs`；纯内存/注入假端口，无真实 Agent。

## Change Checklist / Known Limitations

字段/端口变化同步此契约、AgentRound、经验纯契约及测试。`experienceCondition` 是冻结的可选构造参数：默认省略，仅在受控实验里显式给出；显式条件与冻结清单的一致性检查不得放宽，也不得把条件写进冻结 context、轮次必需事实或任何 Agent/GPU 端口。context 64 KiB/20 项上限沿用领域。默认检索仅保守投影已验证冻结任务的统一 dtype 与 primary shape，未知维度不猜；未接完整包验证的旧结果不会自动成为观察。状态跨对象/进程的串行持久化由既有 Repository/command journal 负责；本服务不提供第二套事务恢复。

## GPU observation preflight (2026-09-16)

Same-round repair preserves the original frozen context when the Mission-bound
test target first supplies an architecture that was unknown at retrieval time.
Only this addition in the default scope is compatible: hardware, operator, tags,
known architecture, caller-supplied scope, ownership, authorization, condition and
digest checks remain strict. No new record is retrieved, and the original
selection and declared/observed attribution stay unchanged. A new logical round
retrieves using the newly observed architecture; repair does not renew its clock.

The optional `prepareObservationEvidence` port and injected `nowMs` clock add
`preflightCollection({state,mission})`. For a terminal GPU observation it warms
and checks the trusted environment before `collect`. It grants no verification
proof and writes no experience. Missing/non-GPU observations skip the query;
legacy callers without the port retain their behavior.

This is a separate read-only stage. `preflightTimeoutMs` defaults to 30000 ms
and must be finite, positive and no greater than 120000 ms. Composition may bind
it to the already configured adapter probe limit. The effective limit is the
minimum of that cap, original Mission remaining time and, for an active clock,
original round remaining time. Only `inspectRoundBudget` reads the clock;
preflight never creates, reopens, completes or renews one. Invalid and expired
clocks reject before the query. A completed clock with terminal GPU evidence
permits bounded read-only verification under remaining Mission time, including
after the completed clock's original deadline. An absent clock remains absent.
The original absolute ISO deadline and AbortSignal reach
`prepareObservationEvidence({state,mission,observation,signal,deadline})` and its
resolver. A timeout aborts that signal and throws ROUND_EXPERIENCE_TIMEOUT
(stage=preflight, effectUnknown=false). A late result is rejected even if the
timer callback has not run. Query errors and environment drift propagate without
fallback. New Agent admission still uses its original round/Mission guards.
The explicit pending-feedback preflight retains its existing 30000-ms read-only
window and now passes that window's absolute deadline and signal as well.
The original collect/record/prepare timers remain at most 3000 ms. Thus total
startup may include a longer preflight; this is not a claim that all startup work
still fits within three seconds. Original admission/artifact/queue/evidence and
fresh-environment checks still run inside collect.


## Explicit unified round preparation

Construction accepts optional `selectionPolicyVersion`, either the original
`WIKI_SELECTION_POLICY_VERSION` or `UNIFIED_KNOWLEDGE_POLICY_VERSION`; omission
retains Scheme D. Unified mode requires retrieveWithSelection at construction and
never falls back. Same-round reuse/concurrent claims freeze policy as well as
condition; mismatch fails before mutation or reselection. Old default snapshots
remain readable without newly inserted fields.

A new logical round projects typed conditions only from the digest-validated
frozen semantic task, explicitly declared task structure/layout, same-Mission
resolved target and committed/bound history. Missing software/capability/structure
or environment identity remains unknown. No hardware probe is added. The public
pure buildIterationPlanningContext from candidate-generation/iteration-plan.mjs
reuses existing source/measurement/diagnostic identity checks. Its bounded facts
provide diagnostic/performance features with their exact basis; they do not turn
counters into bottleneck claims. Bound infrastructure faults may request diagnostic
knowledge but never form an algorithm failure. Original mandatory round facts stay
on their existing prompt path, outside optional knowledge limits.

Only complete existing trusted experiment projections populate prior/proposed
identities. Missing original actual-change/parameter/condition identity reports a
gap, not an ID-based method ban. No dependent next-round candidate is generated
early. Preparation/retrieval does not start an Agent, queue job or device operation.


`buildQuery({state,mission,roundId,scope?})` is a synchronous read-only public
projection. It reuses the synchronous trusted access port and returns the exact
query used by new-round preparation. A safe probe round label is legal even when
an existing round budget has another ID. It does not read the repository, change
iterationStats, freeze context, allocate budget, start an Agent, or probe hardware.
Only prepare enforces the admitted round-budget ID. The product host owns the
read-only Mission view and cannot replace its project/access identity from a body.

For new unified queries, the latest source-bound planning catalog's optional
post-measure compiled-resource advisory contributes at most two ordinary
`taskState.feedback` rows, within the existing four-row limit. Literal shared
memory, loader-reported register/spill counts and compiler stage configuration
retain their candidate/source/backend-task/binary provenance. They are not
`failure` or `diagnostic` features and cannot establish the current-problem route
or an inferred bottleneck. A real failure remains first; missing or conflicting
observations add no resource value. This path neither changes Scheme D nor
rebuilds same-round frozen queries, and starts no device, model or measurement.

Existing plans without explicit knowledge/method plus independently checked actual
change and parameter identity do not produce prior/proposed experiment claims.
They may provide bounded change context only. The P4 trusted plan/diff feedback
projection must supply complete identities before production duplicate avoidance
can claim coverage; synthetic/public-query tests are distinct from that evidence.

The existing experienceCollection receipt retains a bounded derived priorExperiments
projection with original observation references. A subsequent unified buildQuery
uses only a receipt whose source run/candidate and actualDiffDigest match the
same Mission/Project archived original source proof. Parameters must have bound
actual numeric symbol/value identity; incomplete/missing history is unknown.
No future proposed edit is invented before generation; absence cannot produce an
ID-only duplicate verdict. Existing repeated-Diff admission remains authoritative.
Templates max15 and64KiB; counts of original observations keep their old meaning.

## P4 exact collection shapes and recovery examples

`prepareRecord` and `prepareKnowledgeFeedback` are private implementation helpers.
Public callers use existing `preparePendingCollection({state,mission})` to freeze
and inspect templates, `writePendingCollection({state,mission,plan})` to write,
`inspectPendingCollection({state,mission,plan})` to recover, or `record/collect`
for ordinary validated execution collection. No new HTTP effect writer is added.

Original pending plan shape stays schemaVersion
`operator-studio.pending-experience-plan/v1`, binding from original
pendingExperienceBinding, status ready|skipped, input the original observation
append input, optional targetMismatch/code/missing. Only a valid current plan
owning knowledgeUse can add optional `knowledgeFeedback`:

```js
knowledgeFeedback: {
  templates: [
    {key:'planned:'+id,input:annotationInput},
    {key:'applied:'+id,input:annotationInput},
    {key:'effect',input:groupedEffectInput},
  ],
  gaps: ['knowledge-complete-result-proof-unavailable'], // zero or more safe codes
  audit: {
    recalled:[{id,version}], injected:[{id,version}],
    planned:[{id,version}], applied:[{id,version}],
    // Optional: only an explicit knowledgeNotUsed field or original fresh flag.
    declaredNotUsed:[{knowledge:{id,version},reason}],
    declarationStatus:'declared-not-used', // or 'complete' / 'partial'
    actualUse:'unknown' /* or 'source-mapped' */,
    resultUsable:'unknown' /* or 'usable' */,
    attribution:'inconclusive',
    priorExperiments:[], // the complete typed original identities below, max7
  },
}
```

Arrays are bounded by original seven-reference plan. At most15 templates and
64KiB canonical frozen knowledgeFeedback. Templates are in original plan order,
planned then applied for each eligible item, followed by one grouped effect.
Legacy no-knowledgeUse plans produce no property; failure of new optional proof
produces templates:[] plus explicit gaps rather than guessing old adoption.
`declaredNotUsed` is cloned only after the original plan/catalog/source binding
passes. Complete declarations with no used items report `declared-not-used`;
complete coverage including use reports `complete`. `partial` is retained only
for an explicitly declared, non-required legacy catalog. Foreign, duplicate or
incomplete required declarations produce `knowledge-disposition-proof-unavailable`.
These fields do not create usage/effect annotations. All-declined guidance keeps
planned/applied empty, `actualUse` and `resultUsable` unknown and attribution
inconclusive. A declared use still needs the existing source proof to become
source-mapped, and that proof does not establish a causal benefit. Old empty use
arrays without the new field or flag retain their original audit shape.

Each annotationInput is exactly the existing P1 append payload:

```js
{
  projectId:mission.projectId,visibility:'project',
  title:'Knowledge '+type+': '+templateKey,
  content:boundedCanonicalActionOrEffectText,
  scope:originalVerifiedObservationInput.scope,
  author:'Operator Studio execution verifier',confidence:'medium',
  feedback:{
    schemaVersion:'operator-studio.knowledge-feedback/v1',
    type:'usage' /* or 'effect' */,knowledge:[{id,version}],
    // usage only: stage:'planned'|'applied',reason:string,
    // effect only: facts:{correctness,performance,stability,infrastructure},
    // attribution:{conclusion:'inconclusive',control,changeIsolation:'unknown',reason},
    bindings:{
      missionId,roundId,planDigest,testSpecDigest,environmentDigest,
      candidateId,candidateDigest,acceptanceDigest,
      // applied/effect additionally actualDiffDigest
    },
  },
}
```

There is no fake observation ID/null/string placeholder in a frozen template:
`feedback.bindings.observation` is absent. After recordObservation returns the
actual exact record, the existing writer clones each original template and inserts
only `observation:{id:record.id,version:record.version}` into those bindings.
Inspect uses the same actual existing observation identity and original template.
It does not create a new ID/content or derive a new plan from current knowledge.

Planned content retains action, factor, parametersDigest, expectedObservation,
failureCondition, implementation; original planDigest retains full parameters.
Applied content retains action/sourceEdit/parameterIdentity and source-only limit.
Effect content retains facts and the original frozen paired oracle/reference
comparison label, explicitly separated from causal attribution. All applied refs
share this one effect, including the multi-knowledge inconclusive case.

Required original host-plan proof: exact normalized plan digest; original source
observation/candidate/sourceRun/sourceSet binding; validated admission; unchanged
host planning catalog digest/contextId/round; exact catalog refs. Applied additionally
requires original workspaceDiffWitness and mapped controlledExperiment. Typed
numeric parameters alone never grant causal isolation. The existing independent
verifier must provide original spec/acceptance scopeSource before any templates.

Optional priorExperiments entry is the existing P3 typed query shape:

```js
{method:{id,version},actualChangeDigest,parameters,conditions,
 source:{missionId,runId,candidateId},completion:'completed',
 measurement:'valid'|'invalid',stability:'stable'|'unstable'|'unknown',
 infrastructure:'ok'|'failed'|'unknown',outcome:'improved'|'regressed'|'unchanged'|'unknown'}
```

The prepared entry has no observation ref until the successful observation write.
Its receipt adds exact `observation:{id,version}`. conditions retain original
verified dtype/primary shape/hardware/architecture/testSpec/environment/acceptance;
unsupported structure/layout/capability/software dimensions stay empty unknown.
Only matching actual numeric symbol/value mappings produce this projection. It
is not an assertion that a future proposed edit exists or failed method is banned.

Public write result keeps original observation count semantics:

```js
{
 status:'recorded'|'skipped',source:'pending-feedback',binding,
 recorded:0|1,existing:0|1,skipped:0|1,
 records:[{status:'recorded'|'existing'|'skipped',id?,version?,evidenceKey?,code?,missing?}],
 // optional code/targetMismatch unchanged
 knowledgeFeedback:{
   gaps,audit:{...preparedAudit,observation:{id,version},priorExperiments:[/* now refs bound */]},
   records:[{key,status:'recorded'|'existing',id,version,evidenceKey}],
 },
}
```

The returned knowledgeFeedback has no templates property. Its annotation records
are separate from the original single-observation count. record() instead keeps
its original `{status,created,experience,...}` shape plus the same optional
knowledgeFeedback receipt; collect() preserves it per original observation in
`state.iterationStats.experienceCollection.records[].knowledgeFeedback`. On a
skipped observation it retains gaps plus knowledge-observation-not-recorded and
no invented observation/prior refs. Current original generate-only behavior stays.

Public inspection cases:

```js
// Original observation itself absent, no template lookup possible:
{status:'absent'}
// Observation exists but some frozen expected annotations absent:
{status:'absent',progress:{
 observation:{status:'recorded',id:observationId,version:observationVersion},
 annotations:[
   {key:'planned:k',status:'recorded',id:annotationId,version:annotationVersion},
   {key:'applied:k',status:'absent'},
   {key:'effect',status:'absent'},
 ],
}}
// Observation and every expected annotation exists:
{status:'recorded',collection:pendingSummary}
```

Full inspect's pendingSummary has observation `existing:1`, recorded:0, and its
knowledgeFeedback.records have status recorded (read outcome), not new writes.
A skipped frozen plan returns recorded with its original skipped collection.
Legacy ready plans without knowledgeFeedback inspect only the original observation.
Inspection is one original timeout window over all records, not a renewed timer
per annotation. Unknown/repository/ACL/conflict errors throw, never become absent.
Missing inspect method is ROUND_EXPERIENCE_RECOVERY_UNAVAILABLE. The original
pending command maps any absent result to `{status:'not_started',progress?}`;
exact retry reuses the saved plan and repairs only missing canonical records.

Minimal existing-port sequence (fixture supplies released test and original
trusted CPU verifier; this is software behavior, not hardware evidence):

```js
const plan=await rounds.preparePendingCollection({state,mission});
// Save exactly this plan in original journal intent before any write.
const first=await rounds.writePendingCollection({state,mission,plan});
const second=await rounds.writePendingCollection({state,mission,plan});
const recovered=await rounds.inspectPendingCollection({state,mission,plan});
// second is existing, same observation/annotation IDs, no new repository revision.
// For interruption, fault-inject the existing repository/annotation write lane,
// then inspect the same saved plan before retrying it. Do not re-prepare a plan.
```

Stable gap codes currently emitted by this path:
knowledge-original-plan-proof-unavailable;
knowledge-original-spec-or-round-unavailable;
knowledge-application-writer-unavailable;
knowledge-reference-not-in-original-context;
knowledge-actual-source-adoption-unproven;
knowledge-infrastructure-failure-not-algorithm-failure;
knowledge-qualified-control-unavailable;
knowledge-complete-comparison-unavailable;
knowledge-complete-result-proof-unavailable;
knowledge-measurement-stability-unconfirmed;
knowledge-observation-not-recorded (write receipt only).
These are unknown/coverage explanations, not algorithm failure classifications.

## Original frozen Candidate input (P4 repair3)

Public existing preparePendingCollection now accepts optional application-only
originalCandidate=null: preparePendingCollection({state,mission,originalCandidate}).
Only the pending command's already verified immutable bundle supplies it. It is
not an HTTP parameter, worker-result field or permission to restore the active pool.
When supplied, id/patchDigest/sourceRunId must exactly equal original
pendingExperienceBinding candidateId/patchDigest/sourceRunId or throw
ROUND_EXPERIENCE_PENDING_CONFLICT before optional preparation effects. Existing
P4 planDigest/sourceSet/sourceObservation/context/catalog/round and controlled Diff
proof checks still apply; changed proofs yield original explicit gaps, never applied.
The source candidate is used only to freeze the original annotation templates.
Write/recovery use that saved plan and original observation identity, not a new
lookup or repaired source. Null/omitted retains existing active-candidate behavior.
If ordinary collect has no same-identity trusted original Candidate but a new
knowledge catalog exists, it returns templates:[] with
knowledge-original-candidate-unavailable and unknown adoption, not inferred use
from an Agent proposal or a resurrected failed candidate. Legacy catalogs/plans
without the optional knowledge fields keep their original observation-only shape.

## Ordinary collection original-source reader (P4 repair4)

The existing constructor adds optional readPendingCandidate(reference), an injected
function or omitted. Invalid non-function values throw TypeError at construction.
It is the existing pendingCandidateStore.read; no new store or reader service.
After original verifyObservationEvidence succeeds and scopeSource is validated,
prepareRecord reads original source only when all are true: originalCandidate was
not supplied by pending settlement, host planningContext.knowledgeCatalog exists,
and no active candidate exactly matches the observed Candidate ID and patch digest.

Only state.iterationStats.pendingValidation or state.benchmark.automaticFrozenCandidate
whose Mission/Candidate/patch match the original verified observation can be used.
One original DTO is read once. Both eligible DTOs must name the same manifest, or
ROUND_EXPERIENCE_ORIGINAL_CANDIDATE_CONFLICT; no silent selection by freshness.
Read result must have exact manifestDigest and manifest Mission/Candidate/patch/
sourceRunId/round identity, matching original DTO, state.benchmark.candidate.sourceRunId and frozen
state.agent.planningContext.runId. The field is not benchmark.sourceRunId or
benchmark.runId (the latter identifies the test, not generation). Minimal source
input is benchmark.candidate={id,digest,sourceRunId}, with the original generating
run as sourceRunId. The nested manifest.candidate must agree. Its semanticDigest and
testSpecDigest must equal original verified scopeSource.acceptance; full frozen
spec content must have that exact digest and equal scopeSource.testSpec.
Existing knowledge plan/source/context/Diff checks still decide usage; none are
replaced by the existence of a bundle. No active candidate is restored.

No matching DTO or no configured reader retains unknown adoption and
knowledge-original-candidate-unavailable. Missing original verified scopeSource
cannot authorize a source read. Wrong identity, conflicting references or malformed
bundle throws ROUND_EXPERIENCE_ORIGINAL_CANDIDATE_CONFLICT; original store/ACL/
corrupt-file errors propagate unchanged, never become empty knowledge. Read starts
and completes inside the original record/collect AbortSignal/deadline window;
a late result is rejected and adds no clock/probe or read retry. Pending settlement
already supplying originalCandidate never calls this reader.

Composition uses the original store instance, for example:
readPendingCandidate: reference => pendingCandidateStore.read(reference).
A restarted collect re-reads the original bound bundle, not Agent result prose or
new Workspace bytes. Legacy calls with no reader and no knowledge catalog retain
their observation-only behavior and original default/D interpretation.


## Unified explicit Mission relevance intent

Only unifiedQueryFor scans the complete original Mission.goal and Mission.title
for a fixed generic English/Chinese topic vocabulary before bounding output.
The twelve topics are vectorization, operator fusion, tiling, software pipelining,
cache, tuning, autotuning, compiler, version, artifact, stdout and protocol.
Each literal alias adds only its own topic; version cannot imply compiler or
artifact, and plain tuning/调参 cannot imply automation. English aliases require
whole-word boundaries, excluding embedded identifiers such as showcase,
confusion, tilefish, versioned and cache_status. Candidate names, artifact paths,
uncommitted metrics and hardware labels are not intent sources.

When a topic is declared, one `technique` feature contains the deduplicated topics
in fixed order, separated by ` | ` to declare alternatives. Each alternative
quotes a multiword canonical topic so it stays a complete phrase even when it
is the only topic. Bare legacy keyword fields keep their original alternative
meaning; a canonical list does not depend on that ambiguous whitespace syntax.
Each alternative requires its complete topic; the list is not an ordered phrase and an arbitrary
shared word in a procedural tail is not a positive match. This representation
applies only to new queries; frozen contexts retain their original bytes and
identity. Its basis records each topic's Mission.goal/title source and the
actual matched literal, or its original character span when the literal exceeds 32
characters. The other feature retains original excerpts: at most 79
characters from each field joined by one newline when both are present, otherwise
the existing 160-character limit. Keywords after the first 160 source characters
can therefore remain represented without discarding the title. If no topic is
found, the original separate goal/title hints and basis strings are retained.
Identical hints remain deduplicated; empty/non-string values add no hint.

The private selectionFeatures option includeMissionTechniques defaults to true;
only U passes false to skip the old Mission TECHNIQUE_HYPOTHESES scan. This prevents
partial legacy matches from refilling a free technique slot. Scheme D's original
tables and default call remain unchanged, as do symptoms, explicit operator
identity and committed history. Value/basis limits remain 160/1000 characters,
the technique maximum remains two and the total maximum remains sixteen.

The basis identifies user-declared retrieval intent. It is not an observed
bottleneck, proven method, hardware identity, capability or environmental fact.
These texts only participate in positive topic matching after original access and
applicability gates; they never populate typed conditions or bypass missing target
identities. Scheme D's projection and conditions remain unchanged.
The existing same-round frozen reuse branch does not query again, so intent hints
affect only a fresh logical round or read-only buildQuery probe. No source-feedback
reader, budget, test queue or observation qualification changes.

## New unified-query diagnostic projection

Only a new logical round under the explicit unified policy projects diagnostics
with tool diversity. The public planning catalog and its required source/block
facts keep their original order, contents, limits and authority. A private
projection takes only already-admitted counter/trace facts whose candidate digest,
source run, benchmark run/task and semantic digest exactly match the latest
committed round. Missing latest identity never borrows an older measurement.
Within that group, original catalog order is retained in two buckets: one counter
then one trace, with remaining facts offered round-robin only while the existing
diagnostic quota permits. An infrastructure diagnostic still has first priority.

The value is the original name, literal value and original known unit. Unknown
units get no suffix. A complete literal longer than160 UTF-16 code units is
skipped rather than turned into a false truncated observation; its full fact
stays in the mandatory catalog. Basis includes original factId, role, profile,
tool and unit. No delta, bottleneck, capability or cross-round causal conclusion
is derived. There is no hardware/operator/metric-name branch. The existing total
16/per-kind2/value160/basis1000 and context7/24KiB/64KiB bounds do not change.

Default D and its conditions are unchanged. Same-round prepare/retry/JSON restore
returns the old frozen query/context/selection/catalog and clock without rebuilding
the query or backfilling counters; only a fresh logical round uses the projection.
A standalone buildQuery probe is a current read-only projection, not permission
to replace a frozen round. The two retained real observations establish query
sensitivity only; ranking, Agent adoption, causal diagnosis and gains need their
own evidence. CPU coverage is in round-experience-service-test.mjs.
