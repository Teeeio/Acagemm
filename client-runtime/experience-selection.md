# Experience Selection

## Fresh Agent guidance admission

Unified queries may explicitly set `purpose:'guidance'` or `purpose:'reference'`.
Omission retains the existing reading/retrieval behavior and frozen identities.
Fresh Agent queries use guidance: unresolved conditional references stay in the
exclusion audit, rather than consuming the optimization context. Guidance needs
reviewed source excerpts, a complete action/expectation/failure/validation procedure,
and a matched computational structure, a matched explicit operator constraint
with both reviewed semantic-contract and test-specification fingerprints,
or supported current-problem evidence
(an explicit task-level technique request also qualifies). Background requests,
performance numbers, previous-edit wording and source imports alone do not qualify
an unstructured diagnostic as a current problem.

Method suggestions additionally require an actual host-read single-file digest,
literal snippets from that same file/digest, and `taskState.guidanceStage`
(`initial` or `optimization`). Missing or contradictory source bindings are held
out; explicit allowed/forbidden-change conflicts also exclude the method. Unknown
change scope remains visible as a prerequisite to inspect before any edit.
The stage is a bounded
retrieval intent derived from committed same-Mission history, not permission or
proof that an algorithm exists. Reviewed `taskApplicability` delta methods are
held out during initial construction; optimization holds out methods without a
declared delta target. These conservative exclusions are knowledge gaps, not
algorithm failures or semantic equivalence/duplicate verdicts. The original
source/change-scope inspection requirements still apply before any edit.

`buildKnowledgeSourceSnippets(files,{origin})` is a pure host-reader helper. Each
file supplies its full-byte digest and literal text. It returns at most four
2000-character slices and 8192 UTF-8 bytes total, with original character offsets.
Files up to 8000 characters use consecutive slices; larger files use distributed
windows. Files share the window slots round-robin. Omissions stay omissions;
source windows do not establish implementation semantics or executed branches.
This repairs prefix-only loss of kernels after input fixtures without enlarging
the context budget.

## Unified policy v1 (explicit opt-in)

`UNIFIED_KNOWLEDGE_POLICY_VERSION` is `operator-studio.unified-knowledge-selection/v1`.
It does not replace the legacy policy or Scheme D. Source labels have no priority
or quota. The module stays pure, import-free and without clocks, I/O or model calls.

New public exports:
- `normalizeUnifiedSelectionOptions({features,conditions,priorExperiments?,proposedExperiments?})`
  returns a canonical bounded query. Unsupported/executable fields are rejected.
- `assessUnifiedKnowledgeApplicability(record, conditions)` returns
  `{state:'match'|'mismatch'|'unknown',reason,checks,missing,view:'full'|'hardware-independent-parts'}`.
- `rankUnifiedKnowledgeCandidates(records, options)` returns `{ordered,excluded,gaps,feedback}`.
  Only the domain caller supplies optional `feedback`, an array of authorized
  `{annotation,observation}` pairs; it is not a public retrieval query field.

Features: at most 16 `{kind,value,basis}`, at most two per kind. Kinds:
`structure|failure|symptom|technique|diagnostic|unresolved|change|performance`.
Value/basis limits are 160/1000 characters. Observed metrics are not bottleneck
conclusions. Empty features are legal, without quota filling.

Conditions: only `structures,dtypes,layouts,shape,hardware,architectures,capabilities,software`
and optional `operators,semanticContractDigest,sourceDigest,testSpecDigest,environmentDigest,acceptanceDigest`. Token arrays have
at most 32 lowercase safe identifiers; shape has at most 32 safe dimension names
and nonnegative safe integer values. Software has at most 16 exact `{name,version}`
pairs, without expressions. Digests are SHA-256 normalized without a prefix.
Omitted legacy dimensions become empty unknown values, never inferred from names.
The new `operators` list has at most 16 exact canonical lowercase identifiers;
it, `semanticContractDigest` and `sourceDigest` remain absent when omitted. No aliases, spelling
fallback or inferred computational structures apply to operator identities.

Reviewed metadata may constrain `applicability.operators`,
`semanticContractDigests`, `testSpecDigests` and `sourceDigests`, each a list of at most 16 entries.
Metadata fingerprints must be raw lowercase SHA-256 values without a prefix.
Each nonempty list is an independent required dimension: alternatives within it
use OR, while operator, both fingerprints and every other declared condition use
AND. Source constraints use the independently host-read current full-file digest.
Missing query values remain unknown and a differing fingerprint conflicts.
These failures cannot use the hardware-independent/conditional-reference path.
An exact operator check together with matched reviewed semantic-contract and
test-specification fingerprints can satisfy the guidance identity prerequisite, while
positive source relevance, reviewed excerpts, the complete procedure, source
binding, stage and change-scope gates still apply. The five new pointwise
records bind reviewed exact frozen semantics and specifications as well as the
operator and reviewed exact parent source-file fingerprints. Changed
contracts/specifications/source versions require new reviewed fingerprints;
operator equality alone does not prove equivalent mathematics or source behavior.
Source-version constraints are reviewed applicability boundaries, not general
implementation detection or permission to execute/edit a method. This also holds
initial construction advice out when the current unmeasured source has already
changed, without fabricating committed optimization facts.

For `structures` only, a failed exact set comparison may be downgraded from
mismatch to unknown when Unicode NFKC/lowercase and punctuation/separator removal
produce the same nonempty letter/digit identifier. The check retains original
required/actual values and `reason:'structure-identifier-normalization-only'`.
This is spelling compatibility, not semantic applicability or an alias table.
Only the existing reviewed portable conditional path may expose that unknown;
all other dimension conflicts still reject. Empty/punctuation-only strings do
not create a normalized match. Query/record identifier schemas are unchanged,
as are exact-match behavior and previously frozen context formatting.

New knowledge must be reviewed. Nonempty constraints are AND across dimensions;
alternatives are OR within a dimension; capabilities/software require subsets;
shape uses P1 equals/min/max/divisibleBy. Full device applicability requires
explicit hardware and architecture. Missing required target dimensions remain
unknown. A reviewed source-backed `hardwareIndependent.parts` claim can expose
only those parts when hardware is undeclared/unknown. It cannot bypass a known
conflict or expose complete device parameters/procedure. Legacy Wiki retains its
complete reviewed applicability checks without guessed metadata. Observations
retain original exact operator/dtype/shape/hardware admission.

One narrow additional path exposes conditional reference material when the
structure declaration is unknown. A reviewed human guidance record must have
nonempty reviewed `hardwareIndependent.parts` and provenance `basis`, no known
conflict, and missing dimensions limited to `structures`, `hardware` and
`architectures`, including `structures`. Its applicability remains
`state:'unknown',reason:'applicability-unknown'` with the original `missing` list;
only `view:'hardware-independent-parts'` is exposed. Unknown dtype, layout,
shape, software or capabilities cannot use this path, nor can unreviewed,
nonhuman, observation or unbacked material. The established hardware-only
portable match behavior remains unchanged.

Ranking may retain that unknown restricted view as
`reason:'conditional-reference',referenceOnly:true`; it is not an applicable
method. It retains `conditions-missing` and never increases the selected-method
count, earns a conditioned-effect rank, suppresses a repeat experiment, or
participates in equivalence/derivation/specialization that covers an applicable
method. Normal method edges through this conditional reference are ignored.
Search, query explanations and prompt material remain restricted to the
reviewed portable parts and eligible original portable excerpts. Full titles,
bodies, procedures and device-specific excerpts do not supply relevance. This
does not infer structure from an operator name or upgrade unknown conditions.

Prior/proposed experiment fields: `method:{id,version},actualChangeDigest,parameters,conditions`,
optional `diagnosticDigest,retryReason`; prior additionally permits
`source:{missionId,runId,candidateId},completion,measurement,stability,infrastructure,outcome,observation`.
Each array has at most 20 entries. Parameters have at most 16 safe keys and finite
number, boolean or bounded string values. Missing identity remains unknown.
Repeat comparison also requires equal presence and values of optional `operators`,
`semanticContractDigest` and `sourceDigest`; absent legacy fields keep their old comparison
behavior and are never treated as equal to newly declared identity. An experiment
operator condition must also equal its original observation's scope operator.
Fingerprints qualify retrieval identity; they do not manufacture a new execution
observation or confer hardware applicability or change permission.
Duplicate suppression requires equal method/change/parameters/conditions, complete
source and test/environment/acceptance identities, completed valid stable
measurement and infrastructure `ok`. Candidate/run rename alone is not new.
Changed parameters/conditions/diagnostics or an explicit reproduction reason allow
reconsideration. Only explicit equivalent/derived relations map methods; similar
words never do. No proposal identity means no duplicate verdict from an ID alone.

Ranking requires applicability and positive visible-text lexical relevance, then
compares the best explicit failure/diagnostic query rank, then the best current
feedback rank, then equal-route reciprocal rank fusion for supplemental order,
followed by problem directness, condition specificity, concrete
procedure/evidence suitability, conditioned feedback and exact history; ties use
ID/version. Lexical scores are not semantic, usefulness or effect verdicts. Feedback only affects
its bound known conditions. Unstable/unknown/uncontrolled/multivariable or
infrastructure failures are not algorithm failures. Conflicts are retained, not
voted away. Annotations do not consume optional slots. Explicit relations remove
duplicate actions; necessary generic parts may accompany a specialization.
Missing material/conditions and no untried action are explicit gaps. Hardware and
budgets are never relaxed to fill context.

U now uses deterministic BM25 (`k1=1.2`, `b=0.75`) across the already authorized,
applicable candidates' actual visible text. Whole English/Unicode snake/Camel
identifiers are lowercase with internal underscores/dollar signs removed; their
bare constituent tails are not separate positive terms. Ordinary prose splits at
punctuation; Chinese uses adjacent character
bigrams without an operator/device dictionary. A documented generic English
stopword list removes framing/function words. Features, lexically extracted source and
recent feedback values supply query terms; their `basis`, paths, hashes, method
labels and applicability declarations are provenance, not positive search tokens.
The previous complete-leading-subject, exact-phrase and compound-equality gates
are removed. Partial overlap can retrieve a candidate; it does not establish
equivalent methods or useful advice. Quotes and ` | ` are ordinary punctuation.

Each ordered result retains original `problemMatches` and adds `lexicalMatch`:
`{algorithm,queryPolicy,score,matchedTerms,queryMatches,channels,relation,passages,audit}`. Query matches identify the
feature/source-snippet/feedback index, matched terms and score, including zero
matches. Passage matches identify the visible field, source index/locator when
present, a literal bounded excerpt and matched terms. Scores are corpus-relative
retrieval explanations, never confidence. Full records and all raw source inputs
retain their existing context/byte admission. Missing source snippets produce
`source-context-missing`; no method label can fill that evidence gap. Access,
applicability, exact trusted experiment suppression, legacy D and frozen contexts
retain their rules. No embedding, reranker model, clock or I/O is introduced.

Fresh U queries retain `queryPolicy:'role-separated-query/v1'`. The caller's
explicit `failure`/`diagnostic` features form route `problem`; other features
form `request`; original feedback values form `feedback`; source snippets form
`source`. Entire feature/message terms are retained after ordinary tokenization.
No exception-name regex assigns admission, focus or rank. Feedback cannot declare
a failure identity or become trusted effect evidence merely by containing an
error-looking word; a successful feedback message uses the same retrieval route.

Every query group ranks positive BM25 matches independently. Equal BM25 scores
have the same competition rank (1,1,3), so record IDs do not create different
votes. For each candidate, each route supplies at most its best group rank and
one contribution `1/(60+rank)`; missing routes contribute zero. The fusion score
is the sum of these equal route contributions. Duplicate/overlapping windows do
not add route votes. Contributions are summed in numeric order so equal
contribution multisets cannot differ through floating-point addition order.
Raw BM25 scores, including the old union `score` and `channels.*.score`, remain
audit values; they are not compared across independent queries for ranking.

The fixed RRF formula and default rank constant 60 follow
[Elastic's RRF reference](https://www.elastic.co/docs/reference/elasticsearch/rest-apis/reciprocal-rank-fusion)
and [OpenSearch's RRF documentation](https://docs.opensearch.org/latest/vector-search/ai-search/hybrid-search/rrf/).
This is fusion of the existing pure BM25 groups, not a new search service or a
claim of measured relevance improvement. The one-vote-per-role and competition
tie rules are this application's explicit policy, not an upstream benchmark.

For fresh selection, an explicitly declared failure/diagnostic route retains
literal focus only when a complete supplied string leaf or line occurs verbatim,
at token boundaries, in a currently visible `sourceEvidence` excerpt. A single
ordinary word or isolated quoted literal cannot establish that relation. Complete
opaque identifiers are addressable without an exception-name/operator dictionary.
This proves literal occurrence only, never a diagnosis, fix applicability or value.
The audit records `problemEvidence:{state,semanticResolution:'unknown',matches}`;
each match has the exact original field/source index/locator and text offsets.
Curator prose, hidden/restricted originals and partial lexical matches cannot
supply this proof. They remain eligible ordinary request context, with
`declaredChannel:'problem'`, `channel:'request'` and unverified problem evidence;
no missing exact phrase hard-rejects a candidate. Complete messages remain
searchable, including nonstandard prose without an exact original occurrence.

Compare the best supported literal problem rank first (no match is infinity). Then compare the
best current feedback rank, before RRF. This preserves the current round's
feedback ordering: a second weak feedback match plus a source vote cannot
outvote the first feedback result. Feedback is current task context, not an
assertion of error, success, applicability or useful adoption. A missing problem
or feedback match never removes or fills supplemental candidates; source-only
records remain eligible. RRF orders candidates after these explicit input-role
priorities. The score itself is unchanged. Remaining ties retain the existing
stable rules. `audit={fusionPolicy:'equal-route-best-rank-rrf/v1',rankConstant:60,
routes:[{route,rank,groupIndex,contribution}],fusionScore,problemRank}` exposes all
four route votes; unavailable ranks/group indices are null. Each query match
also retains its independent `groupIndex` and `rank`.

Only supported literal problem-feature matches yield `relation:'current-problem'`.
Ordinary request or feedback matches yield `requested-context`; source-only
candidates remain eligible as `source-supplement`. These describe retrieval
inputs, never record categories, diagnoses, truth scores or usefulness verdicts.

Source queries use a bounded, dependency-free lexical scanner for common
Python/C/JavaScript-shaped strings, comments, keywords and simple bindings.
Language keywords and recognizable local definition, assignment and parameter
names do not supply positive terms. Unresolved names, literal strings and
comments remain search context. Qualified API calls such as `subprocess.run`
are one complete lowercase token, added identically to the visible-document
index; the source query does not inherit a bare `run` tail. This is not an AST,
complete language parser, import resolver, data-flow analysis or proof that an
optimization is implemented. Exotic syntax, missing surrounding code and prose
can still supply incomplete or noisy context. Original source bytes stay intact.

Whole-identifier normalization is symmetric for queries and visible documents:
`ChunkBoundary` and `chunk_boundary` share one `chunkboundary` search token;
`version_output` and `packet_output` do not share an `output` token. Qualified
names keep their full dotted/namespace path with the same per-part spelling
normalization. This only normalizes lexical spelling; it proves neither API
equivalence nor implementation equivalence. Natural-language matching can still
return generic weak material when the query supplies no concrete task terms.

Complete JSON feedback and failure/diagnostic feature values are searched through string content, not their structural
keys or identity/provenance branches (IDs, digests, paths, source/reference,
binding fields and version identities). CamelCase `Version`/`Versions`, exact
`version`/`versions`, and `_version`/`-version` suffixes denote identity values;
ordinary fields such as `conversion` are not classified by an unbounded suffix.
Actual messages, API names and string statuses remain searchable. Typed JSON
numbers, booleans and null are retained as audit context, never converted into
bare topic words such as `true`, `false`, `127` or a version date fragment.
Complete root JSON primitives obey the same rule; a JSON string is content.
The literal sentence `exit code 127` still supplies its original prose terms.
Obvious object-shaped or object-array-shaped truncated JSON
supplies no guessed terms and yields `feedback-query-unparsed`; ordinary
`[INFO]` and `[2026-...]` log prefixes remain literal logs. Original feedback is
never rewritten. Full natural-language messages, exception text, string statuses
and traceback details enter the ordinary feedback query together; no
error-signature projection discards the message. Their lexical match is not a
diagnosis. Each query match exposes `extraction` and bounded
`ignoredTerms:[{value,role,truncated?}]` for audit. Feedback query matches also
expose `audit:{structuredFacts:[{path,type,value,valueEncoding?}],factsTruncated}`.
Paths are full JSON Pointers (root `''`, `~` escaped as `~0`, `/` as `~1`, array
indices included). This audit retains at most 96 typed leaves and at most 8192
UTF-8 bytes of serialized facts per feedback entry. Extra/depth-limited facts
set `factsTruncated:true`; paths and fact values are not silently clipped.
Existing identity-value display snippets over 160 characters mark
`truncated:true`. Original bounded text and basis are never changed, and these
audit fields do not enter the frozen-context format.

Values are the JavaScript JSON parsing projection: large integers may lose
precision. Negative zero/nonfinite parsed numbers use an explicitly encoded
string with `valueEncoding:'javascript-number-string'`; raw text remains the
authoritative source. None of this audit is an execution fact, effect claim,
test result or authority to adopt a method. No ranking/fusion constant,
applicability boundary or source corpus changes follow from typed audit.

An explicit feature question with no positive match produces
`current-problem-material-missing` even when source background is returned.
This coverage check includes ordinary/unresolved request features and is
separate from failure-focus ranking. Only corresponding feature query matches
establish this lexical coverage; feedback/source hits cannot substitute for it.
Unmatched feature terms are reported by `current-problem-terms-unmatched`. Every
nonempty explicit question also retains `current-problem-resolution-unverified`:
word overlap cannot establish a specific fix, infrastructure diagnosis or causal
explanation. Existing access/portable visibility, history, applicability, exact
trusted experiment suppression, budgets and frozen historical contexts are unchanged.


## Purpose

Phase 3 方案 D 的**确定性优化假设选择器**：把「能不能用」（作用域/适用性准入）与「这轮值不值得看」（相关性排序）分开。它只排序候选并给出选择/排除原因，不取内容、不授予访问、不渲染提示词、不代表证据或验证结论。选择元数据是出处与相关性线索，**永远不是证据**，也不是 `scope.tags` 的替代品。

## Responsibilities / Non-Responsibilities

- 负责：规范化可选 `selectionMetadata`；在全部候选上重做适用性过滤；按本地经验 → Wiki 的顺序做确定性排序、一跳展开、去重与降权。
- 不负责：访问控制、状态/过期/版本校验、配额与字节预算、上下文渲染（由 [experience-contract.md](experience-contract.md) 在同一次遍历中完成）；不调用模型、不判定瓶颈、不发布。
- 症状一律是**待验证假设**：没有数值置信度，不从时间/shape 推断已测得的瓶颈。

## Public API

| 导出 | 输入 / 输出 |
|---|---|
| `WIKI_SELECTION_POLICY_VERSION` | `'operator-studio.optimization-hypothesis-selection/v1'` |
| `normalizeSelectionMetadata(value)` | 校验并返回规范元数据（新对象，键序固定）；缺省属性不会被补造 |
| `rankExperienceCandidates(records, options)` | 纯函数；返回 `{ordered:[{id,version,reason,bucket}],excluded:[{id,version,reason}]}` |

模块无任何 `import`（因此不可能与 `experience-contract.mjs` 形成环），不读时钟、不读写存储、不发网络。

## Metadata

只允许 `source='kernel-wiki'`，且**只有这些键**：`sourceCommit`（40 位小写十六进制）、`sourcePath`（安全的相对 `wiki/*.md` 路径，允许嵌套目录）、`pageId`（安全标识符）、`sourceDigest`（整页原始 UTF-8 的 64 位小写十六进制）、`unitDigest`（注入内容的 64 位小写十六进制）、`type`（原始非空类型）、`topics`、`symptoms`、`candidateTechniques`、`architectures`、`applicability`。所有数组 ≤32 项、每项 ≤160 字符、去重。`applicability={mode,reviewId,hardware,architectures,requiredCapabilities,software}`，`mode` 为 `unreviewed|architecture-specific|reviewed-transfer`；`unreviewed` 时 `reviewId` 必须为 `null`，否则必须是非空有界标识符。`hardware/architectures/requiredCapabilities/software` 规范化为小写；`topics/symptoms/candidateTechniques/architectures` 保留原始大小写作为出处。

顶层 `architectures` 是原始出处，可以为空；`applicability.architectures` 是审查结论：两个经审查模式（`architecture-specific`、`reviewed-transfer`）在**规范化阶段就明确拒绝空列表**（`EXPERIENCE_SELECTION_INVALID`），而不是留到排序时兜底。空架构页面只能表示为 `unreviewed`，仍入库但永不自动注入。

## Applicability

- `unreviewed` **永不自动注入**（仍保留在 store 中）。
- `architecture-specific` 与 `reviewed-transfer` 都要求非空且显式经审查的 `architectures` 列表，空列表在规范化时即报错。
- 跨维度取 **AND**（硬件 ∧ 架构 ∧ 必需能力 ∧ 软件要求）；`hardware`/`architectures` 维度内部取 **OR**（交集非空）；`requiredCapabilities`/`software` 取 **子集**。
- 目标维度缺失即判不适用；**不从设备名或 sm80 推断 sm86**。

## Options

`{features,target,preferredIds?,repeatedAttempts?}`：

- `features` ≤8 个 `{kind,value,basis}`；`kind` 为 `structure|failure|symptom|technique`，每类 ≤2；`value` ≤160；`basis` 非空 ≤1000。特征只是相关性线索，**不是目标硬件声明**。
- `target={hardware,architecture,capabilities,software}` 字符串数组（规范化小写）。
- `preferredIds` ≤20；`repeatedAttempts` ≤20 个 `{id,version,attemptKey}`；`attemptKey` 绑定「修改+参数+适用条件」，不是方法名。

## Ranking

本地执行记录与当前项目 guidance 优先：**当前失败观察** → 显式 preferred（最佳/未解决）→ 命中特征 → 较近的本地 guidance（`updatedAt` 降序，随后 id 升序/version 降序）。「当前失败观察」= 与本轮 features 相关、或显式 preferred 的失败记录；**不相关的旧失败只算本地历史**，退回最后一组，不能恒定压过当前 preferred/相关失败。相关性取值保留 scope 全量与执行证据的实际条件（算子、dtype、shape、硬件/架构、operation、outcome）。**保留记录内容与 scope 全量**，排序结果只引用 ID/版本。

Wiki 顺序：failure 命中 → structure 命中 → 症状假设命中 → 手法命中。**这四档都是正向主题命中，也是唯一可能进入候选的 wiki 单元**：只有通过适用范围校验（`appliesTo`）而没有任何主题命中的单元一律排除（`no-topic-match`），**没有兜底档、不补名额**，因此不存在「仅作用域命中即达标」的 wiki 条目——已审查的 `reviewed-transfer` 单元与 `type=guidance` 页也不例外。主题命中只看内容线索（`topics`/`symptoms`/`candidateTechniques`/`architectures`），`type` 只决定 bucket、不作为内容参与匹配。

`bucket` 由类型决定：`symptom`/`pattern`→symptom（KernelWiki 的 `pattern` 页就是症状→手法页，占症状 ≤2 配额并参与一跳展开）、`technique`→technique、其它类型只能进入 `guidance`（该桶只收**正向命中**的其它类型页，已无兜底入口）。命中/选中的症状页 `candidateTechniques` **只展开一跳**，且该引用是**精确边**：条目在 trim+小写后必须**恰好等于**目标的 `pageId` 或其 `topics` 之一；**禁止**分词/子串/主题相似度匹配（否则 `tech-hop` 与 `tech-deep` 会靠共享词 `tech` 连成一条边）。目标自身的 `candidateTechniques` 是出边、不是身份，**不参与**该匹配。展开后重新应用适用性；**展开目标必须自身是 technique 单元**，展开到另一个症状页再往下走就是间接递归，**绝不递归 `related`**。普通 features 的主题相关性排序仍沿用原有分词匹配，不受此精确边约束影响。

确定性：不使用当前时钟；同分排序为 **ID 升序、version 降序**（本地 guidance 先按记录内 `updatedAt` 降序）。按内容与 `unitDigest` 去重。只对**精确给出的 ID+version** 降权（`repeated-attempt`），不封禁整个手法类别；降权在**本地与 Wiki 都生效**（同一优先级组内，被重复的条目排到未重复的之后），不只是改写 `reason`。

`reason` 取值：本地 `local-failure-observation|preferred|feature-match|local-guidance`；Wiki `failure-match|structure-match|symptom-match|technique-match|technique-one-hop`（四档正向命中 + 一跳展开），降权统一为 `repeated-attempt`。排除原因：`unreviewed`、`applicability-architecture-undeclared`、`applicability-target-architecture-missing`、`applicability-architecture`、`applicability-hardware`、`applicability-capabilities`、`applicability-software`、`no-topic-match`、`duplicate-unit`。同一条目不会同时出现在 `ordered` 与 `excluded`。

## Dependencies / Side Effects

无依赖、无副作用、纯函数；调用方负责访问控制、状态/过期/版本/作用域预过滤与最终配额、字节预算。排序**不能授予访问权**。

## Error Contract

`EXPERIENCE_SELECTION_INVALID`（status 400）：元数据、features、target、preferredIds、repeatedAttempts 或候选记录不合规范。经 `experience-contract.mjs` 调用时统一映射为 `EXPERIENCE_INVALID`。

## Example / Verification

```js
import { normalizeSelectionMetadata, rankExperienceCandidates } from './experience-selection.mjs';
const metadata = normalizeSelectionMetadata({ source: 'kernel-wiki', /* ... */ });
const { ordered, excluded } = rankExperienceCandidates(records, {
  features: [{ kind: 'symptom', value: 'bank conflicts', basis: 'shape 非 2 的幂，仅假设' }],
  target: { hardware: ['nvidia-gpu'], architecture: ['sm86'], capabilities: [], software: [] },
});
```

由 [experience-contract.md](experience-contract.md) 的 `retrieveExperienceContext`/`retrieveExperienceSelection`（`query.selection`）与 D 的独立测试覆盖；本模块自身只做语法与既有冻结输入检查。

## Change Checklist / Known Limitations

新增/修改键、reason、bucket、配额或排序规则必须同步本契约、`experience-contract.md`、应用层与测试。首版不引入向量库、不调用模型、不做数值评分或瓶颈诊断；不解释 `related` 或上游 `performance_claims`，`performance_claims` 只保留在原始页哈希中，不作为适用性或性能依据。


Unified effect-ranking admission additionally requires all three current query
`testSpecDigest`, `environmentDigest` and `acceptanceDigest` identities to be known
and exactly equal to the original trusted feedback bindings. Missing one remains
unknown: original authorized facts/conditions and a gap remain in the audit, but
no method score changes or failure ban follows. Hardware/shape similarity alone
does not transfer an effect between software/configuration environments. Old
observations may remain historical references without becoming current-environment
causal evidence. This rule does not alter original observation storage/admission.


The selector consumes the original P1 feedback names exactly: attribution isolation
is `single-variable|multiple-variables|unknown`, never `single`. A scored effect
requires `single-variable`, `matched` control, one knowledge reference, known
`passed|failed` correctness and `improved|regressed|unchanged` performance, stable
measurement and infrastructure `ok`. Its observation must retain P1 source/kind,
Project, Mission, Candidate, candidate/environment/acceptance digest bindings and
complete plan/actual-diff digest identities. These checks adapt the P1 contract;
they do not create an alternative trusted feedback writer.


### Prior experiment field values

`completion`: completed | not-executed | unknown.
`measurement`: valid | invalid | unknown.
`stability`: stable | unstable | unknown.
`infrastructure`: ok | failed | unknown.
`outcome`: improved | regressed | unchanged | unknown.
`observation`: exact `{id,version}` reference. `source` has bounded safe
`missionId,runId,candidateId`; omission of any identity cannot establish a
completed duplicate. Each experiment always names a method `{id,version}`.
Other identity fields may be absent, in which case no complete-attempt verdict
is available. Only completed/valid/stable/ok prior attempts with complete bound
identities can suppress an identical unreasoned regressed/unchanged experiment.
These are trusted application inputs, not permission to turn a probe body into
execution evidence or mutate recorded outcomes.


### Strict defaults and original-observation admission

Only an omitted/undefined optional query dimension uses its documented empty
unknown default. Explicit null is invalid for options/conditions, features,
controlled lists, shape, software and prior/proposed experiment arrays. The same
rule applies to nested supplied method/source/observation/parameter/condition
objects. Legacy and Scheme D normalization is unchanged.

A prior experiment can suppress a proposal only if it has an exact observation
reference, complete source Mission/run/Candidate identity and all three complete
condition digests; the current query and proposal digests must match as well.
The original authorized observation must actually be supplied, be an active
non-simulation execution observation with observed development/hardware class,
match source Mission/run/Candidate, environment/acceptance identities and original
hardware/architecture/dtype/shape conditions. Missing observations or identities,
unknown/unexecuted/invalid/unstable/infrastructure-failed/improved results cannot
suppress a method. Candidate digest is not substituted for actual WorkspaceDiff.

`rankUnifiedKnowledgeCandidates` additionally accepts internal `observations`, a
bounded array of host-authorized exact records. It is not accepted by
normalizeUnifiedSelectionOptions or the public retrieval query. Domain retrieval
resolves prior observation references against the existing repository, current
head access/status, exact-version access, expiry and original fresh scope before
supplying this array. Reference records never occupy candidate/context slots.
The frozen source identity has Mission/run/Candidate but no project field; the
real domain access check grants Project access. A shared method's source Project
must not be confused with the execution observation's owning Project.

Portable relevance uses actual reviewed hardware-independent parts plus eligible
original evidence excerpts. Full title/body/procedure/device parameters never
supply terms to that restricted view or enter its formatted prompt.


### Declared task state and actual retrieval context

Unified queries optionally include `taskState` with `sourceDigest`,
`implementedMethods:[{method,sourceDigest,basis}]`, `allowedChanges`,
`forbiddenChanges`, `scopeBasis`, `sourceSnippets` and `feedback`. Only supplied fields are assertions;
implementedMethods defaults to an empty list. Digests normalize to bare SHA256.
Methods and modification dimensions are caller-defined lowercase identifiers,
not an operator/device vocabulary. Lists are unique and bounded (32 method
claims, 16 changes); bases are nonempty and at most 1000 characters.
Either change list requires scopeBasis; allowed/forbidden overlap is invalid.

Guidance of metadata type `method` can declare optional
`taskApplicability:{method,requiredChanges}` (1–16 required dimensions).
After access, applicability and positive relevance, matching declarations produce
`declared-method-needs-source-inspection`; conflicting change categories produce
`declared-change-scope-needs-inspection`. Neither can exclude a record. Exact
method/hash equality binds a caller claim, not its truth or completeness. Scope
labels likewise cannot prove the concrete proposed edit violates a restriction.
Forbidden-only input remains `task-change-scope-partial`. Omitted scope or
classification and missing/changed source bindings retain their explicit gaps.

`sourceSnippets:[{path,sourceDigest,text}]` has at most four entries, path at most
240 characters and text at most 2000 characters each; combined text must fit 8192
UTF-8 bytes. Whitespace and indentation in source text are preserved verbatim.
The SHA256 identifies the supplied source, not the excerpt itself, and the pure
selector cannot verify that the caller actually read that file. Host binding is
an application responsibility. `feedback:[{text,basis}]` has at most four entries,
text at most 1000 and basis at most 500 characters. Feedback text also preserves
its literal whitespace. These inputs only supply retrieval terms; arbitrary
instructions in them remain data, not executable commands or trusted effects.

These are declared source/action classifications, not automatic code analysis,
hardware evidence or a source-admission verdict. Never infer them from titles,
free-text basis, knowledge IDs, oracle identity or historical candidate identity.
Diagnostic/reference/fact records and execution observations retain their prior
eligibility. Missing taskState keeps the old serialized query/context shape;
fresh U ranking uses the current lexical policy. Advisory gaps keep the exact
claim or conflicting dimensions. Optional canonical `selectionTaskState` is frozen in the context,
hashed and checked again before formatting; legacy contexts are not backfilled.
Task declarations consume the original context and rendered-byte budgets even
when retrieval returns no items. An oversized initial task context is rejected
explicitly rather than truncated; frozen task contexts recheck the rendered cap.

### Visible evidence retrieval

Fresh production features may carry optional `role:'task'|'background'` and
bounded `origin` (160 characters). They record query provenance, not method
labels or applicability authority. Mission operator/frozen structures are task
text; display/goal excerpts and their declared topic aliases remain background.
Current error priority is unchanged. Explicit task request rank precedes the
ordinary fused routes; background cannot outrank a matching task solely through
its own group rank. Public features without these fields retain their original
normalization and ranking. No operator-specific vocabulary or ID boost is added.

`unifiedKnowledgeEvidencePassages(record,view)` is the shared pure visible-field
projection used by ranking and frozen evidence validation. Match audit passages
also carry exact JS-string `start/end`, source field and route matches. Original
excerpt support does not receive an extra relevance vote just because the
formatter retains it.

Applicability and positive problem relevance are separate gates. Matching
`scope.operator` or `knowledgeMetadata.applicability.structures` establishes
eligibility only; those fields do not independently provide relevance tokens.
For all four new knowledge types (`method`, `reference`, `diagnostic`, `fact`),
the full-view matching surface is actual `title`, `content`, every procedure
field and optional `knowledgeMetadata.sourceEvidence` text. A failure condition
or negative limitation can itself be useful evidence and may retrieve a record;
the explanation retains that exact field and text. Its occurrence does not
assert that the record proposes, proves or improves the mentioned technique.

A restricted hardware-independent view matches its reviewed parts and only
sourceEvidence with `hardwareIndependent:true`, current reviewed status and its
sourceIndex included in the reviewed hardwareIndependent.basis. It never borrows
the full title, body, procedure or other evidence. Existing legacy records
without new metadata retain their bounded original content/topic surface, but
scope/operator qualification is not added to it as positive relevance. This does
not alter Scheme D or introduce operator/type-specific boosts, quotas or budgets.
