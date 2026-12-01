# Experience Contract

Fresh unified Agent retrieval may carry `selection.purpose:'guidance'`. Its frozen
context records `selectionPurpose`, validates that identity, and rejects unresolved
conditional references. Omitted purpose and existing frozen contexts retain their
original bytes and reference-reading behavior. In guidance mode, applicable
same-Mission execution observations receive packing space before optional advice;
their original content, verification status and evidence remain unchanged. Packing
priority is not a new verdict, useful-method count or performance attribution.
The existing 24 KiB rendered and 64 KiB context limits remain fixed.

Unified knowledge applicability may additionally declare optional `operators`,
`semanticContractDigests`, `testSpecDigests` and `sourceDigests`. Each list has at most 16 entries;
operators are exact canonical lowercase identifiers, and fingerprints are raw
64-character lowercase SHA-256 values without a prefix. Omitted fields stay
absent, preserving old record/context canonical bytes. Alternatives within one
list use OR; every declared dimension is AND with all other conditions. Missing
query identity is unknown and a differing fingerprint is a conflict; neither can
be waived by portable parts or an operator match.

The optional query `selection.conditions.operators` must equal exactly the
single-element `[scope.operator]` in both fresh selection and context validation.
When optional `selection.conditions.sourceDigest` is present, it must equal the
frozen `selectionTaskState.sourceDigest`; absent task source identity is rejected.
`semanticContractDigest` identifies only canonical validated frozen semantic
contract bytes; `testSpecDigest` keeps its existing specification binding. These
identities do not prove implementation semantics, hardware applicability or edit
permission. Existing frozen contexts are not migrated. The five new pointwise
knowledge records require reviewed exact operator, semantic-contract fingerprint
and test-specification fingerprint bindings, plus the reviewed exact parent
source-file fingerprint. A contract/specification/source revision
requires review of its new fingerprints before those records apply; this route
does not provide general mathematical or source-code understanding. Source
fingerprints bind reviewed version applicability; they do not detect whether a
method is implemented or grant execution permission.

## Purpose

纯领域经验契约：保存人工建议与绑定执行凭据的观察，执行版本、适用范围和检索规则。经验不是 Profile、测试结果或发布授权。

## Responsibilities / Non-Responsibilities

- 负责输入白名单、规范化、追加版本、证据幂等、项目与 scope 过滤、冻结轮次 context。
- 不负责身份认证、证明输入凭据真实、读取凭据文件、运行测试/模型、Mission 工作流或 GPU 发布 Gate。

## Public API

| 导出 | 输入 / 输出 |
|---|---|
| `EXPERIENCE_SCHEMA_VERSION` / `EXPERIENCE_LIMITS` | schema 1 和冻结的大小上限 |
| `experienceError(code,message,status=400)` | 带 `code/status` 的 Error |
| `emptyExperienceStore()` | 新 `{schemaVersion,revision:0,records:[]}` |
| `validateExperienceStore(store)` | 校验规范值、连续历史与证据键；返回原引用 |
| `appendExperience(store,input,{id,now,source='human'})` | 修改传入草稿；返回 `{changed,result:{experience,created}}` |
| `updateExperience(store,id,patch,options,{now})` | 同上；追加版本，`created:false` |
| `readExperiences(store,id,options)` | 独立副本 `{repositoryRevision,experience}` 或 `{repositoryRevision,experiences}` |
| `retrieveExperienceContext(store,query,{now})` | 递归冻结的轮次快照（无 `query.selection` 时返回契约不变）；带 `query.selection` 时走方案 D 选择 |
| `retrieveExperienceSelection(store,query,{now})` | `{context,selection}`：同一次遍历产出的冻结 context 与审计选择清单 |
| `EXPERIENCE_SELECTION_SCHEMA_VERSION` / `EXPERIENCE_SELECTION_POLICY_VERSION` | 旧审计选择清单 schema 与策略版本常量 |
| `EXPERIENCE_CONDITIONS` | 冻结的只读受控条件枚举，顺序为 `facts-only`、`local-only`、`local-and-wiki` |
| [experience-selection.mjs](experience-selection.mjs) | 方案 D 纯选择器：`WIKI_SELECTION_POLICY_VERSION`、`normalizeSelectionMetadata`、`rankExperienceCandidates` |
| `validateExperienceContext(context,expected={},options?)` | 校验绑定/来源/版本/摘要，原地递归冻结并返回同一对象 |
| `formatExperienceContext(context,{projectId,missionId,roundId})` | 校验后生成有界不可信 JSON 数据提示词片段 |

## Inputs

创建必填 `projectId/title/content/author`；可选 `visibility=project|shared`（默认 project）、`confidence=low|medium|high`（默认 low）、scope、字符串数组 evidenceRefs、expiresAt。人工仅 `source=human,kind=guidance`；执行仅 `source=execution,kind=observation`。不接受调用者指定 id/version/timestamps/verification。id 与 now 为工厂端口值。

人工 guidance 另可带**可选 `selectionMetadata`**（KernelWiki 出处/相关性元数据，形状与边界见 [experience-selection.md](experience-selection.md)）：缺省时该属性完全省略，历史记录与冻结 context **零迁移**；同一 ID 的更新可推进元数据版本。**执行记录永不接受该属性**（输入白名单与规范形状校验都会拒绝）。通用 HTTP 创建/更新必须拒绝该属性，唯一入口是显式导入 API（B 的 `kernel-wiki-import`）；原始 topics **绝不复制进 `scope.tags`**，元数据也不改变 scope 语义。

scope 为 `{operator?,tags?,hardware?,architecture?,dtype?,shape?}`；列表值及 operator 规范为小写。匹配要求 operator 一致、所有经验 tags 存在、shape 对象字段子集一致；hardware、architecture、dtype 是**相互独立的维度，跨维度取 AND**，仅在维度内部取 OR（交集）。厂商与架构绝不合并进同一个数组，否则查询 `nvidia-gpu`+`sm86` 会假命中 `nvidia-gpu`+`sm100`。数组精确比较，保留重复维度；历史 scope 匹配及人工建议中，某维度未声明表示该维度不构成约束。不解释 shape 范围或语言语法。

新 context 的两条检索入口对 `source=execution`、`evidenceClass=hardware-observation` 共用额外准入：记录和查询均须有显式且相同的 operator、单一具体 dtype、非空 flat primary shape（各值为非负安全整数）；dtype 与 shape 的完整键值必须相同，不用 dtype 交集或 shape 子集代替任务身份。dtype 拼写与原任务投影一致，仅识别合同值，不推断设备支持。缺记录条件为 `observation-scope-unavailable`，缺查询条件为 `query-scope-unavailable`，完整条件的已知不匹配为 `scope`。先执行授权、状态/过期和版本检查，再判断条件缺失或不匹配；未知不能被旧 scope 匹配先当成已知冲突。人工 guidance 与 CPU/仿真记录保持原来源与 scope 语义。此规则不比较当前环境摘要、软件版本、切片或 layout，不能授予跨环境性能适用性。

执行 evidence 必填 `missionId/candidateId/runId/patchDigest/packageDigest/environmentDigest/acceptanceDigest/hardware/executionMode/outcome`，可选 `architecture`、`operation='test'`、一致的 liveHardware。摘要为 SHA-256 十六进制，可带 `sha256:`；executionMode 为 cpu/gpu/simulation，outcome 为 passed/failed/cancelled。CPU 的 hardware 必须 cpu；执行 scope.hardware 必须只包含实际 hardware，省略时补入。执行 scope.architecture 同样只能由该次执行的 evidence.architecture 盖章；**证据未声明 architecture 时，调用方用 scope.architecture 声明会被明确拒绝 `EXPERIENCE_INVALID`**，不得用调用方 scope 补造证据从未确认的架构。历史记录（scope 与 evidence 均无 architecture）形状不变、零迁移可读，matching 时不因当前目标架构而补造或改写。

update options 必填 `{projectId,expectedVersion}`；人工可更新内容、标题、作者、scope、confidence、visibility、status、refs、expiresAt；执行仅可更新 status。status 为 active/archived/invalidated/conflicted。项目与来源不可改。

read options 必填 projectId，可选 allowedProjectIds/version。query 必填 projectId/missionId/roundId，可选 scope、allowedProjectIds、limit（最大 20；默认值：无 `selection` 的旧检索 8，带 `selection` 的方案 D 为 7 = 本地 ≤4 + Wiki ≤3，否则默认上限会先于配额把建议名额截断）、versions（id → 当前版本约束）、`selection`（方案 D，见下）。跨项目读取要求记录 shared 且其 projectId 在调用者显式白名单；共享不授予更新权。

`query.selection={policyVersion,features,target,preferredIds?,repeatedAttempts?,experienceCondition?}`（形状与规则见 [experience-selection.md](experience-selection.md)）。提供时必须匹配 `WIKI_SELECTION_POLICY_VERSION`，`target.hardware/architecture` 必须与规范 scope 一致（target 不能声明 scope 之外的目标来放宽准入）。选择流程：先对**全部**候选（不做「最近 N 条」预截断）校验授权、最新状态/过期/版本与 scope，再交给纯选择器排序，然后按 **ID+版本**取回并重新校验 scope/状态/版本后渲染。**排序不能授予访问权**；未授权记录只累计 `excludedUnauthorized` 计数，绝不在排除详情里泄露其 ID/版本/内容。默认配额：本地 ≤4、Wiki ≤3（其中症状 ≤2、手法 ≤3、指导 ≤1，分项仍是各自上限、不随总数重分配），都是上限、不补齐；Wiki 候选还必须**达到相关性阈值**（只收正向主题命中，仅通过适用范围校验的单元不注入——见 [experience-selection.md](experience-selection.md)）。提供既往尝试时最多再引入一个未尝试过的手法。保留既有 20 项 / 64 KiB / 单条 8000 字符硬上限，`query.limit` 仍是进一步上限；软预算 **24 KiB** 按 formatter **实际 UTF-8 输出**计算（轮次必需事实在该预算之外）；超预算的可选记录跳过并继续考虑后续更小的候选。选择清单审计：策略版本、`features`、规范化 `target`、配额、实际 context/渲染字节、选中原因与有界排除原因、快照身份（`repositoryRevision` 加选中 Wiki 单元的 `sourceCommit/sourceDigest/unitDigest`）。快照身份按**每个选中记录**逐条列出：`sources[{recordId,version,pageId,sourceCommit,sourcePath,sourceDigest,unitDigest}]`，同一 `pageId` 的原始单元与 `reviewed-transfer` 单元各有自己的 ID/版本/`unitDigest`，不得按 `pageId` 合并而互相覆盖。**不得**把旧策略版本盖到 D 选择上。无 `selection` 时排序、配额及返回形状保持原契约，fresh 硬件观察准入与方案 D 共用同一规则。

`query.selection.experienceCondition` 是**可选**的受控研究条件，取值只能是冻结枚举 `facts-only | local-only | local-and-wiki`（导出常量 `EXPERIENCE_CONDITIONS`）：未知、`null`、空串或非字符串的**显式**值一律 `EXPERIENCE_INVALID`，绝不回退成默认选择；省略该键时保持既有方案 D 行为，旧调用方无需改动。条件是**额外资格过滤**，位置固定在授权/状态/过期/版本/作用域校验**之后**、排序与配额**之前**，不改排序算法、不改配额、不改 formatter 与字节预算：`facts-only` 不选任何可选经验（本地与 Wiki 都不选，仍产出合法但为空的冻结 context/审计）；`local-only` 排除 `selectionMetadata.source=kernel-wiki` 的记录，其余适用的本地人工/执行记录仍走不变的 D 排序；`local-and-wiki` 使用不变的 D 选择。被条件排除的**已授权**记录只记原因 `experience-condition`（仍受 50 条上限与 `excludedOmitted` 约束）；未授权记录依旧只累计 `excludedUnauthorized`，绝不披露 ID/版本。显式条件时审计带 `experienceCondition`（原样记录）；省略时不加该字段，旧 context/store/审计零迁移。条件**不进入**冻结 context 的字段集或摘要算法，也不影响采集、轮次必需事实、正确性/Gate/恢复与任何预算。

## Outputs / Invariants

store 保留全部平铺版本。幂等键绑定项目、Mission、Candidate、run、operation；同键同规范内容不变更，不同摘要或内容报冲突。已归档观察重试返回当前版本，不重新激活。

所有 `verification.publishable=false`。人工为 unverified/human-guidance；CPU 为 observed/cpu-development；仿真为 unverified/simulation；GPU 仅 observed/hardware-observation，绝不代表正式验证。置信度不会提升证据等级。

context 含 schemaVersion/contextId/projectId/missionId/roundId/asOf/repositoryRevision/items，以及 scope、scopeDigest、allowedProjectIds、versions（id → version）。scopeDigest 和整个 contextId 使用本模块唯一的规范 JSON/SHA-256 算法；来源、版本、授权快照及 evidence 全在摘要内。人工 useAs=suggestion，CPU/仿真为 development-record，GPU 为 observation。只选最新 active、未过期、版本匹配且适用的记录；按更新时间降序、id 排序。旧 context 不随后续写入变化。

selection（无 `query.selection` 时为旧的 `operator-studio.experience-selection/v1` 审计旁路；带 `query.selection` 时为方案 D 清单，`policyVersion` 为 `operator-studio.optimization-hypothesis-selection/v1`）与冻结 context 由**同一次遍历**产出，因此选中集合、顺序、20 项/64 KiB 硬限完全一致；它不参与 context 校验，也不能替代 context。旧清单字段：`policyVersion`（如实标注当前策略：Mission scope 匹配 + 既有 updatedAt 降序/id 升序，**不是 Phase 3 动态选择器**）、`projectId/missionId/roundId`、`repositoryRevision`、`contextId`、`scopeDigest`、`scope`、`requestedLimit/itemLimit/byteLimit`、`contextBytes`（`Buffer.byteLength` UTF-8 实测）、`selected[{id,version,source,useAs,reason}]`、`excluded[{id,version,reason}]`、`excludedUnauthorized`（计数）、`excludedOmitted`（超过 50 条上限的计数）。排除原因是实际命中的 `inactive/expired/version-pinned/observation-scope-unavailable/query-scope-unavailable/scope/limit/budget`；**未授权项目的记录只计入 `excludedUnauthorized`，绝不出现其 ID、版本或内容**。

validate 的第三参数 options 必须为普通对象，只接受可选布尔 `fresh`。仅未提供第三参数时默认 `{}`；显式提供第三参数 undefined/null 均拒绝。省略 fresh 或指定 false 按历史冻结契约校验，true 额外应用与新检索相同的准入谓词。未知键、非普通对象或显式非布尔 fresh（含 undefined/null）均拒绝。旧 formatter、read/version 与同轮冻结复用不启用 fresh，不改记录、context 字段或摘要；新读取的 context 必须在持久化前显式 fresh 重验。新规则通过冻结源码身份区分，ranker/query policyVersion 不变，不新增持久字段。validate 的 expected 可提供 projectId/missionId/roundId/scope/allowedProjectIds；检查记录的全部规范字段、版本、适用范围和冻结时授权，不允许用其他 Project/Mission/轮次的 context 替代。已有上下文缺少完整字段或摘要时明确失败，不静默重建。摘要用于一致性校验，不是签名或认证；调用者仍须提供可信权限。formatter 必须传三个身份，只输出 UNTRUSTED JSON，并声明不能覆盖 Profile、Gate、独立 oracle、预算或文件边界；其最大字节数为 context 上限加固定说明（小于 2 KiB）。

## Dependencies / Side Effects

仅依赖 `node:crypto` 计算摘要，以及纯模块 [experience-selection.mjs](experience-selection.mjs)（其自身无导入，方向为 contract → selection，不成环）；无 FS/HTTP/Provider/state-store 导入。now 必须显式传入，不读取系统时钟。append/update 仅修改调用者提供的内存草稿；无其他副作用。read 是可变副本，只有 context 递归冻结。

## Error Contract

`EXPERIENCE_INVALID`=400；`EXPERIENCE_NOT_FOUND`=404（包括无权访问）；版本、证据或 ID 冲突及容量限制为 409。`EXPERIENCE_CONTEXT_INVALID`=409，禁止启动依赖该 context 的 Agent。调用者应修正输入/重新读取版本，不覆盖冲突。摘要仅绑定声明，不能凭空验证真实性。

## Example / Verification

应用入口见 [experience-service.md](application/experience-service.md) 和 [轮次集成](application/round-experience-service.md)。运行 `node tests/experience-service-test.mjs`、`node tests/round-experience-service-test.mjs`、`node tests/experience-architecture-test.mjs`；覆盖规则、上下文篡改/恢复、architecture 跨维度 AND、执行盖章与历史零迁移，以及临时目录适配器，无硬件/模型。

## Change Checklist / Known Limitations

API/schema 变更同步此契约、`experience-selection.md`、应用契约、测试及调用者。受控条件 `experienceCondition` 的枚举与过滤位置属于冻结接口：新增/改序必须同时更新此契约与 [轮次集成](application/round-experience-service.md)，且不得改变省略模式下的默认 D 选择、排序、配额与字节预算。最多 2048 条历史、8 MiB store、32 KiB 单记录（含可选 `selectionMetadata`）、8000 字符正文、64 KiB context；shape 深度 4、256 节点。达到上限明确失败，不自动删除历史。`selectionMetadata` 只描述出处与相关性，不提升证据等级、不改变 scope 语义、不授予访问或发布权。无向量检索、授权推断、签名验证或自动冲突合并；冻结 context 的每轮持有/复用由调用者负责，同一轮重试/恢复复用既有冻结选择，全新逻辑轮才重新选择。

## Unified knowledge P1 contract (2026-10-20)

Additive task-state contract: method knowledge can carry optional
`taskApplicability:{method,requiredChanges}`. Other knowledge types cannot carry
this action classification. Unified query `selection.taskState` and optional
frozen context `selectionTaskState` follow [selection](experience-selection.md).
The context hash binds the canonical task state. Method/change labels are audit
hints only and cannot exclude records or prove implementation. Omitted fields retain historical hashes and
shapes; no store migration occurs. An exact declared source digest is an identity
binding, not independent proof that the method executes or improves performance.

Optional `knowledgeMetadata.sourceEvidence` holds at most four verbatim excerpts:
`{sourceIndex,locator,text,hardwareIndependent}` (1600 text / 200 locator characters).
The index references the existing fixed provenance source. Portable evidence
requires reviewed metadata and membership in `hardwareIndependent.basis`; only
these excerpts join the restricted prompt projection. Full device-specific text
cannot affect portable retrieval or leak into its prompt. Excerpts remain
untrusted source material, not project execution or performance evidence.
The import workflow preserves old versions; no historical record is backfilled.

Fresh unified contexts also pin `retrievalNotes:{policy,items,gaps}` from the same
selection pass. Items identify lexical `current-problem`, `requested-context`
or `source-supplement` relationships, not semantic diagnoses or adoption. Notes
must describe exactly the selected IDs/versions in order, share the context hash
and existing byte budget, and carry current-problem/feedback parsing gaps to the
actual prompt. Source-only background cannot masquerade as a current-error
solution. This field is absent from historical contexts, whose bytes and prompt
format stay unchanged; validation never adds it on reload.

Fresh selection does not promote a partial failure/diagnostic word match to
`current-problem`. Structured problem values use the existing feedback string-leaf
parser, excluding JSON member names and provenance identities. Complete ordinary
messages remain searchable. Literal focus requires an entire supplied leaf or
line in a currently visible original `sourceEvidence` excerpt at token boundaries;
a single ordinary word or isolated quoted literal is insufficient. Matching only
curator advice or hidden originals cannot supply this proof. Exact occurrence is
not semantic diagnosis or evidence that a remedy applies. Selection audit retains
the declared channel and exact original span with `semanticResolution:'unknown'`.
Unverified partial matches remain ordinary request context and may still be useful;
missing exact wording never becomes a hard relevance rejection. The policy and
relation enums stay unchanged. Previously frozen contexts retain their stored
order/relations and formatter bytes; validation does not rerank or relabel them.

Fresh notes may additionally contain
`items[].evidence:{schemaVersion:'operator-studio.retrieval-evidence/v1',passages}`.
Each passage is `{field,start,end,text,sourceIndex?,locator?}`. Offsets use JS
string indices. Validation resolves the fixed visible field of the same frozen
ID/version and requires exact `text === source.slice(start,end)`. Original source
excerpts keep their complete text, source index and locator; curator prose cannot
acquire original-source provenance. Restricted views cannot reference full body,
title, procedure or nonportable evidence, including after context rehashing.

The same selection pass first admits a minimal source-backed view for each ranked
record, then adds supplementary visible passages within the remaining original
24KiB rendered/64KiB context budgets. Complete frozen records are retained.
Reviewed portable parts, applicable conditions, verification, provenance/version,
and full-view content/procedure (including refusal/validation conditions) remain
intact. The prompt distinguishes verbatim sources from curator advice and lists
omitted original excerpt pointers; omission cannot establish applicability.
The selection audit records rank, minimal admission byte cost and final passage
pointers; top-level byte counts measure the actual final context and prompt.
Formatter consumes this frozen view without choosing a second set or order.
For new evidence-view contexts only, the prompt omits duplicate top-level
`knowledgeViews` and per-note evidence offsets, and omits portable provenance's
curator `processing` history. These complete indexes and history remain in the
validated, digest-bound frozen context and selection audit. The prompt retains
each item's view, source `basis` and missing conditions, retrieval relation and gaps, complete
source references/versions/digests, exact selected original excerpts/locators,
applicability, refusal conditions and verification. This changes neither ranking
nor the 24KiB/64KiB budgets and starts no additional model or Research phase.
Full-view prompt records retain the original `knowledgeMetadata` object shape,
including `knowledgeMetadata.sourceEvidence`. Selected original excerpts preserve
their exact whitespace and provenance; only the quoted-field set may be narrowed.
The established portable projection keeps its separate top-level `sourceEvidence`
and cannot acquire the hidden full metadata/body/procedure through this rule.
Old U contexts without evidence views take the exact previous formatter branch;
no old context, digest, prompt audit, clock or store record is backfilled.

New unified contexts can carry `useAs:'conditional-reference'` for reviewed human
guidance whose only unresolved conditions are structures/hardware/architectures
and include an unknown structure. The original applicability remains `unknown`;
no method, execution, or effect qualification follows. Only the already reviewed
hardware-independent parts and eligible source excerpts are searchable/rendered.
The restricted `knowledgeViews` entry and prompt item carry exact derived
`missingConditions`; formatting recomputes them and rejects a forged suggestion
role or missing-condition list, even after a caller recomputes the context hash.
Known conflicts and other missing execution dimensions remain excluded. The
existing device-only portable view is unchanged. Historical contexts gain no
fields or new prompt lines; this is not a record migration or weakened test Gate.

This additive contract keeps store/context schema 1 and all old serialized records,
digests and return shapes. No old record is backfilled. Metadata occurs only when
explicitly supplied. P1 stores and reads it. The separately versioned P3 policy
will select it. Both old selectors exclude new-metadata guidance with
`knowledge-policy-required`, and exclude annotations with `annotation`.
Old records keep their ranking, quotas and research-condition behavior.

### Guidance metadata

`guidance` may carry optional `knowledgeMetadata` with exactly:
`{schemaVersion,type,provenance,review,applicability,procedure,relations}`.

- schemaVersion: `operator-studio.knowledge-metadata/v1`.
- type: `fact|method|diagnostic|reference`.
- provenance: `{sourceType,sources,processing}`; sourceType is
  `official-document|community-code|wiki|human-curation|runtime-distillation`.
  sources is 1..8 `{reference,version,digest}` (512/160 characters and SHA-256).
  processing is 1..8 `{method:'human'|'machine',actor,reference?,digest?}`
  (actor <=160, reference <=512). Across revisions, sourceType is immutable and
  sources/processing are append-only prefixes. Machine origin survives review.
- review: exactly `{status:'unreviewed'}`, or
  `{status:'reviewed',reviewer,reviewedAt}`. Review grants no hardware proof.
- applicability: required arrays `structures,dtypes,layouts,hardware,
  architectures,capabilities,software,shape`; optional `hardwareIndependent`.
  Token arrays contain lowercase safe identifiers, max16 (structures/layouts32).
  Software is max16 exact `{name,version}` strings, not version expressions.
  Shape is max16 `{dimension,equals?,min?,max?,divisibleBy?}`: safe dimension,
  >=1 constraint, nonnegative safe integers, positive divisor, min<=max, and
  equality satisfying supplied constraints. Dimensions/predicates are AND;
  tokens within one dimension are OR. Scripts/free expressions are forbidden.
  Missing conditions mean unknown, not generic. Optional hardwareIndependent is
  `{parts,basis}`: 1..8 prose parts <=512 and 1..8 zero-based provenance source
  indices. It declares only those hardware-independent parts, never device
  parameters or measurements.
- procedure: required `{action,expectedObservation,failureCondition,
  validationMethod}`, each nonempty <=1200.
- relations: max8 explicit `{type,id,version,reason}`;
  type=`derived|specialized|replaces|equivalent`, reason<=512. Exact target
  guidance must already exist. No self-link, duplicate or guessed equivalence.

Human append options and update options accept optional trusted
`allowedProjectIds` only for reference validation, and optional function port
`verifySharedMaterials({record,materials})` for controlled sharing. Reference targets require
current-head visibility and exact-version access. Shared guidance cannot point
to private records even in its own project. New metadata may be added to old
guidance; once present it cannot be removed, and provenance prefixes stay.
New metadata guidance and annotations default to project-private: any shared
write fails closed without the trusted synchronous verifySharedMaterials port.
The same review is required for every new shared write with nonempty evidenceRefs,
including legacy guidance without knowledgeMetadata. A status-only transition
from non-active to active rechecks that review for guarded shared records;
archiving, invalidation and other deactivation remain available without review.
Cached execution/annotation retries recheck the current shared-material guard.
Reference-free legacy shared guidance retains its original write compatibility;
this exception does not establish independent authorization of copied body text.
It must return exactly true after the application has independently checked
the whole record (including its content) and every material through existing
material/evidence access ports. materials includes source reference/version/digest,
processing references and evidenceRefs, recursively from exact referenced
record versions. The argument is an independent frozen snapshot; a Promise,
non-function or false result cannot authorize sharing. It is an injected
application port, not a JSON body public/trusted flag. P2 binds this review to
the preview content and repository revision before transaction; a URL scheme,
human label, confidence or shared current head cannot prove original material
public. No new persistence field or sharing entity is added. Existing records,
including legacy shared records, remain unchanged.
Current ACL is checked only on writes and new reads, never when validating
canonical historical structure. A target later becoming private/archived does
not corrupt the old store or rewrite prior records. New unauthorized reads hide
referencing records; historical frozen contexts retain their exact original
identity and authorization snapshot. CPU fixture callbacks prove only software
behavior, never real material authorization. HTTP bodies must never map to
the trusted review function.
Original observation scope/admission rules are unchanged.

### Feedback annotations

The only new kind is `annotation`. It uses existing base/version/status/store/ACL
and size limits, adds required `feedback`, and never has knowledgeMetadata,
selectionMetadata or execution evidence. It is immutable except status;
new explanations are new annotations.

Exports:
`KNOWLEDGE_METADATA_SCHEMA_VERSION`, `KNOWLEDGE_FEEDBACK_SCHEMA_VERSION`,
`appendManualExperienceAnnotation(store,input,{id,now,allowedProjectIds?,verifySharedMaterials?})`,
`appendVerifiedExperienceAnnotation(store,input,{id,now,allowedProjectIds?,verifySharedMaterials?})`.
Both return the existing `{changed,result:{experience,created}}`.
Both use normal projectId/title/content/author/scope and optional
visibility/confidence/evidenceRefs/expiresAt, plus feedback. Optional kind must
be annotation; optional source must match fixed human/application respectively.
Generic appendExperience still rejects annotation. Ordinary input cannot
supply `trusted:true` or a verification object to select a trusted entry.

Feedback always requires schemaVersion
`operator-studio.knowledge-feedback/v1`, type and knowledge:
1..8 unique exact `{id,version}` guidance references with the same ACL rules.

Manual feedback has only those keys plus
`category:limitation|explanation|proposal|conflict`. Its source is human and
verification is fixed `unverified/human-annotation/publishable:false`.

Usage feedback adds `stage:planned|applied|not-used`, reason<=1200 and bindings.
Bindings require `missionId,roundId,planDigest,testSpecDigest,environmentDigest`;
optional `candidateId,candidateDigest,acceptanceDigest,actualDiffDigest,
observation:{id,version}`. Only planned usage may omit candidateId/candidateDigest;
these two are supplied together. Applied usage requires all four candidate/diff/
acceptance fields. Any observation reference requires candidateId, candidateDigest
and acceptanceDigest. These are separate identities: candidateDigest matches
observation.evidence.patchDigest, acceptanceDigest matches its acceptanceDigest;
actualDiffDigest is the actual WorkspaceDiff, not the overall Candidate digest.
Plan/specification/diff identities require independent application verification,
never substitution with patchDigest or acceptanceDigest. These are references,
not an independent execution state or evidence of effective adoption.

Effect feedback adds bindings (all its optional fields become required), facts
and attribution. Facts:
`{correctness:passed|failed|unknown,
performance:improved|regressed|unchanged|unknown,
stability:stable|unstable|unknown,infrastructure:ok|failed|unknown}`.
Attribution:
`{conclusion:supported|opposed|inconclusive,
control:matched|missing|unknown,
changeIsolation:single-variable|multiple-variables|unknown,reason}` (<=1200).
Non-inconclusive attribution requires matched control, stable measurements,
infrastructure ok, known correctness/performance, one actual variable and
exactly one knowledge reference. Otherwise only inconclusive is valid.
Infrastructure failure cannot be algorithm failure. No votes/counts are stored.

Usage/effect are application-only, after the existing application evidence
verifier. Their source is application and verification is fixed
`unverified/application-feedback/publishable:false`. This pure entry checks
bindings, not external authenticity; it is not a public HTTP trust grant.
Observation references require existing non-simulation execution observations
in the same project; Mission, Candidate ID, candidateDigest, acceptanceDigest and environment match exactly.
The current observation head must be active and accessible; a cancelled
observation cannot support effect feedback. The application independently
verifies plan/specification identities and actual modification boundaries.
Citing an ID or declaring single-variable does not establish either fact.

Application annotation evidenceKey is SHA256 of
`{projectId,type,stage?,knowledge,bindings}` with knowledge sorted by id/version
only for the key. Original observation/plan/diff/spec/environment identities
therefore bind the experiment and conditions. Same key/same canonical content
returns the current version created:false; same key/different content gives
EXPERIENCE_EVIDENCE_CONFLICT=409. Archived annotations never reactivate on retry.
Manual annotations have no experiment key. Old execution keys remain unchanged.

Malformed/unknown keys, null optional metadata, entry/source mismatch, scripts,
fake manual effects, unapproved sharing or mismatched bindings give EXPERIENCE_INVALID=400.
Inaccessible references give safe EXPERIENCE_NOT_FOUND=404 without private
details. Version/ID/evidence conflicts retain the existing 409 codes.

P1 fixed cases: old stores/contexts keep exact identity; machine provenance
survives human review; shape bounds work but scripts fail; private references
cannot leak through shared records; two conditions retain opposite feedback;
instability/multiple variables force inconclusive; ordinary/manual entry cannot
mint effect; experiment retries are no-op or conflict, not duplicated; annotations
and new metadata never spend slots in old contexts. Repository implementation
needs no new persistence path: existing append-only atomic transactions apply.

## Untrusted research advisory envelope

`formatUntrustedAdvisory(envelope, { missionId, roundId })` renders machine research advice with the same
isolation contract as frozen experience: explicit identity (`advisoryId`, `noteId`, `researchRunId`,
`missionId`, `roundId`), a canonical SHA-256 `digest`, the UNTRUSTED DATA boundary, and the explicit
statement that it cannot override the Mission goal, allowed edit scope, fixed test matrix, baseline,
oracle, or tool permissions. `validateAdvisoryEnvelope` rejects a missing identity, a foreign Mission, or
a non-`machine-research` provenance.

Prose fields carry Chinese or English model-written sentences, so their length is bounded in two tiers
rather than rejected: at or below `ADVISORY_PROSE_SOFT_LIMIT` (2000) a value passes untouched; between the
soft and hard limit it still passes untouched and the producer records it as oversized; above
`ADVISORY_PROSE_HARD_LIMIT` (8000) it is truncated to the hard limit and the truncation is recorded. A
truncation never splits a surrogate pair. This is the opposite of `kernel-wiki-import`, which refuses
oversized content instead of truncating it: that content is a reviewed claim, and half a reviewed claim is
a different, unreviewed statement. An advisory item is declared untrusted and unverified, so shortening it
cannot manufacture a false statement. Identity-bearing fields (`identifier`, `choice`, scope values,
`phase`) are still rejected when out of bounds and are never truncated — a shortened `researchRunId` would
invent the identity of a different run. Rejection is survivable because the caller degrades a failed
envelope to "no material this round" instead of stopping the iteration loop.

Provenance is fixed and honest: the schema version is `operator-studio.research-advisory/v1`,
`provenance` is always `machine-research`, and `verified` is always `false`. Research advice is never
represented as human guidance and never as an observed execution record, so no second bypass that pastes
research text into the goal is needed. `advisoryDigest(envelope)` uses the same stable serialization as
`researchNoteDigest`, so delivery stage, prompt audit and Agent run can all be checked against one identity.


## Explicit unified selection and frozen views

New selection is explicitly requested with
`query.selection.policyVersion = UNIFIED_KNOWLEDGE_POLICY_VERSION`; fields are
`features,conditions,priorExperiments?,proposedExperiments?,experienceCondition?`
as specified in experience-selection.md. Old selection and old research condition
meanings are unchanged (local-only still excludes only legacy KernelWiki units).

Only this policy adds context fields `selectionPolicyVersion,selectionConditions,knowledgeViews`.
They are all required together and enter the existing context digest. Old contexts
have none and retain their exact digest, historical validator and formatter.
`knowledgeViews` contains `{id,version,mode:'hardware-independent-parts',parts,basis}`
for restricted records only. Parts/basis must exactly equal the pinned reviewed
metadata. New-policy formatting injects only these parts and source/version/review
provenance for a restricted record, with `useAs:'suggestion'`; original full content,
procedure and device parameters remain absent from the actual prompt. Full source
records stay in the frozen storage context for identity validation.

In the outgoing unified prompt projection without new evidence views, each restricted record's reviewed
text appears once in `items[].parts`. `knowledgeViews[]` retains its identity,
version, mode, basis and any missingConditions while omitting only that identical
`parts` copy. Original source excerpts, provenance, review, verification and
refusal conditions remain intact. The 24 KiB check measures this exact rendering;
the 64 KiB storage-context limit, ranking and eligibility are unchanged.
New evidence-view prompts carry `basis` with the item's reviewed parts instead
of repeating the top-level view index, as specified above.

The frozen context DTO still contains the complete `knowledgeViews.parts`, uses
the same existing digest and is validated before projection. The prompt projection
is not a replacement persisted DTO. Legacy and D formatting are byte-identical.
Previously prepared prompt strings/digests remain authoritative in their original
audits and are never rewritten. A DTO without the optional evidence view retains
the pre-evidence formatter projection; it does not reconstruct sends made before
that earlier portable-payload deduplication change.

Domain admission checks authorized current heads/exact versions and references,
status, expiry, legacy scope and original hard observation identities before
ranking. Feedback annotations are authorized separately and never context items.
Selection and context derive from one repository read. The audit retains bounded
selected/excluded applicability checks, provenance and feedback pointers, safe
unauthorized counts, gaps, exact item versions and actual formatted UTF-8 bytes.
The default remains 7 optional items, 24KiB rendered soft and 64KiB context hard;
8000-character per-item limits and original Gate/queue rules remain unchanged.


Prior-experiment observation qualification uses existing authorized stored
execution observations as reference-only inputs to the pure unified selector.
The public selection query cannot provide observation objects or self-authorize
Project access. Exact reference version and current active head, access, expiry
and unchanged fresh observation scope all remain required. An absent or
unqualified original observation cannot suppress an experiment; it returns an
prior-experiment-not-qualified gap rather than a failed-method conclusion.

共享材料审核接收本次即将追加的完整条目投影，包括新版本和最终状态；审核后不再改变语义身份。仅停用条目的既有免审规则不变，重新激活仍须对拟追加版本重新审核。历史版本和冻结上下文不迁移。
