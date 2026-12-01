# Experience Service

## Internal application annotations (P4)

recordVerifiedAnnotation(input,{allowedProjectIds?}) and
inspectVerifiedAnnotation(input,{allowedProjectIds?}) are application-only ports,
never HTTP actions. P1 appendVerifiedExperienceAnnotation runs in existing
repository transaction; inspect uses clone, no write. Caller must verify original
execution first. Body flags/manual annotations grant no authority. Exact canonical
retry reuses even archived record, conflicting content is409; ACL rechecked.


## Purpose

把经验领域规则接到注入的 repository、时钟和 ID 端口，供既有应用流程记录/查询经验。它不是第二条 workflow，也不会触发 Agent 或测试。

## Responsibilities / Non-Responsibilities

- 负责 read/create/update/recordObservation/retrieve 的应用 API 与事务边界。
- 不负责创建默认 adapter、加载 runtime state、生成执行凭据、认证用户、修改 Knowledge 发布状态或运行任务。

## Public API

`createExperienceService({repository,now,createId})` 返回冻结的服务对象。三个端口必须显式注入，无默认 FS、状态或时钟实现。

| 方法 | 输入 | Promise 输出 |
|---|---|---|
| `read(id=null,options)` | options: projectId、allowedProjectIds?、version? | `{repositoryRevision,experience}` 或 `{repositoryRevision,experiences}` |
| `create(input)` | 人工经验字段 | `{experience,created:true}` |
| `update(id,patch,options)` | options: projectId、expectedVersion | `{experience,created:false}`，追加版本 |
| `recordObservation(input)` | 执行经验与绑定 evidence | `{experience,created}`；同证据重试 false |
| `inspectObservation(input)` | 已冻结的同一观察输入 | `{status:'absent'}` 或 `{status:'recorded',experience}`；只读恢复查询 |
| `retrieve(query)` | projectId、missionId、roundId、scope?、limit?、versions?、allowedProjectIds? | 递归冻结 context |
| `retrieveWithSelection(query)` | 同 retrieve | `{context,selection}`：同一遍历产出的 context 与审计选择清单 |
| `importKernelWiki(snapshot,{projectId,author})` | 冻结的 KernelWiki 导入快照与作者 | 纯 apply 的结果 `{created,updated,unchanged,records,sourceCommit,snapshotDigest}` |

## Inputs

字段白名单与完整约束见 [experience-contract.md](../experience-contract.md)。`repository` 提供异步 read()/transact(mutator)，后者接受同步领域草稿变更；`now()` 返回 ISO 时间字符串，`createId()` 返回不含路径的安全标识符。写操作在事务队列内取时间/ID；幂等重试仍可能调用 ID/时间端口，但不产生存储变化。retrieve 在读取完成后获取 asOf。

调用者必须提供可信 projectId 与 allowedProjectIds；用户输入不能自授跨项目白名单。共享记录仍仅在授权项目范围可见，更新严格属于当前项目。read(null) 返回可见最新记录（包含非 active，便于治理）；read(id,{version}) 可查历史，但不能绕过当前头版本的共享权限。

`importKernelWiki` 把纯导入模块的 `applyKernelWikiSnapshot(store,snapshot,{projectId,now,author})` 包在**唯一一次** `repository.transact` 里，时间取注入时钟；快照/摘要/幂等/版本推进/全量校验由纯模块负责，本服务不新增 repository、side-index 文件或第二套存储事务。纯模块是静态导入的普通依赖（不是域应用的第二套加载器/回退路径）；模块缺失或未导出 `applyKernelWikiSnapshot` 时按原样失败，不静默跳过导入。返回值即纯模块的 `result`；同快照重复导入为 no-op（记录与 revision 不变），内容变化经 expectedVersion 推进同一 ID，旧版本保留。

`selectionMetadata` 只能经 `importKernelWiki` 写入。通用 `create`/`update` 显式拒绝该字段（`EXPERIENCE_INVALID`，400），且拒绝发生在进入事务之前——被拒的写入既不追加记录也不产生新版本，执行观察同样不接受它。导入路径在同一个事务内直接调用纯 apply，不受该拦截影响。

recordObservation 的包、环境、验收和 Candidate 摘要必须来自上游已绑定执行结果。本模块仅验证字段一致性，不证明这些值真实。人工与执行分别固定 guidance/observation；人工内容不接收 verification，执行内容只允许追加状态修订。

`inspectObservation` 在同一存储串行队列中查询，等待本进程尚未完成的写入后才能返回 absent。它在独立草稿上复用 append 的证据键和内容冲突规则，事务自身不变更原库、不创建文件、不推进 revision；已归档或失效的记录不会被恢复为 active。损坏、读取失败或冲突原样报错，不能据此重写。服务不提供跨进程锁。

## Outputs / Invariants

read 和写返回独立可变副本；retrieve 返回不可变、带版本/来源/凭据的 context。旧 context 不受随后 update 影响；调用者应每轮取得一次并持有该对象，重启恢复时自行持久化该 context。本服务不缓存 roundId，相同轮次再次调用可能取得新 repositoryRevision。retrieveWithSelection 复用同一选择逻辑并返回递归冻结的 `{context,selection}`；selection 是审计旁路（版本/来源/选择与排除原因/策略版本/快照 revision/UTF-8 字节），未授权项目只保留计数，不暴露 ID 或内容。

人工始终 unverified 建议；CPU/仿真只供开发记录；GPU 观察仍 `publishable:false`。任何来源都不授予正式发布权。retrieve 只选最新有效且匹配 scope 的记录，不复活归档/冲突/失效或旧 pin 版本。外部建议正文应作为带来源的数据注入，而非可信系统指令。

## Dependencies / Side Effects

仅导入公开 experience-contract API 与纯 KernelWiki 导入模块（无默认 FS/Provider/第二 workflow，无动态加载器）。禁止 state-store、文件适配器默认导入、HTTP、Provider 和固定 Profile 实现。副作用仅通过 repository/now/createId 端口；不写 Mission、Candidate、Knowledge，不启动模型、进程、测试或硬件。

## Error Contract

缺端口为 TypeError；领域与 repository 稳定错误原样传播（见相应契约）。调用者区分 400 输入、404 无记录/无权限、409 版本或证据冲突、503 存储故障；不可把写失败当成功记录或把损坏当空库。

## Example

```js
const service = createExperienceService({ repository, now, createId });
await service.create({ projectId, author: 'reviewer', title: 'Bounds',
  content: 'Check the tail before attempting vectorization.', scope: { operator } });
const context = await service.retrieve({ projectId, missionId, roundId,
  scope: { operator, hardware: ['cpu'] } });
```

## Verification

`node tests/experience-service-test.mjs`；覆盖纯规则、真实临时文件 adapter 以及故障注入，无外部网络、真实模型或硬件。公共命令、归属索引及既有流程集成由组合根维护者配置。

## Change Checklist / Known Limitations

API/端口/错误/schema 变化同步领域和 repository 契约、调用者及测试。不提供租户认证、向量排序、语义冲突检测、跨文件事务或 Agent 提示词拼装；状态与版本冲突是显式字段/乐观锁规则。所有语言、工具链和 GPU 发布验收仍由原有执行包与 Gate 约束。


## Unified maintenance extensions (P2)

Optional constructor verifySharedMaterials({record,materials}) is the only trusted
sharing-review port. It must return explicit true synchronously, and request options
cannot replace it. Missing review fails closed for new shared knowledge/annotations.
Existing project-private and legacy compositions remain supported.
recordObservation(input) and inspectObservation(input) pass that same constructor
review port into the domain append, including shared reference-bearing observations
and their canonical retries. Their existing one-input signatures and empty
allowed-project list remain unchanged. Observation input, worker fields and
request options cannot supply a reviewer or grant cross-project access. No ordinary
HTTP observation write action is added.

create(input,options?) and update(id,patch,options) accept trusted allowedProjectIds
alongside their existing identities. Ordinary CRUD rejects selectionMetadata and
reserved import ownership references. An imported record's existing ownership marker
survives an evidenceRefs edit. P1 knowledgeMetadata remains permitted unverified advice.

previewImport(material,{projectId,author,allowedProjectIds?}) reads one snapshot;
applyImport(material,preview,options) rechecks and applies in one existing transaction.
Both use the injected clock and constructor review port. No-op import does not write.
See ../kernel-wiki-import.md for canonical material, stable source ownership and 409
preview identity conflicts. annotateManual(input,options?) calls only P1 manual append
with host ID/clock/access. No verified-effect writer is exposed. probe(query) aliases
retrieveWithSelection; it creates no Mission, Agent, test, hardware probe or queue.
Same-round freezing remains owned by the existing round service.

## P4 internal writer call example

These methods are on the existing createExperienceService return object. The
constructor still injects repository/now/createId/optional verifySharedMaterials.
Only trusted application code receives these ports; ordinary API adapters expose
annotateManual, never recordVerifiedAnnotation. Method arguments are the P1
annotation payload, not `{verified:true}` and not a worker result.

```js
const service=createExperienceService({repository,now,createId});
const input={projectId,visibility:'project',title:'Knowledge usage',
 content:'One structured original action.',scope,author:'Operator Studio execution verifier',
 confidence:'medium',feedback:{schemaVersion:'operator-studio.knowledge-feedback/v1',
 type:'usage',knowledge:[{id:knowledgeId,version:1}],stage:'planned',
 reason:'Original action bound to frozen plan.',bindings:{missionId,roundId,
 planDigest,testSpecDigest,environmentDigest,candidateId,candidateDigest,
 acceptanceDigest,observation:{id:observationId,version:1}}}};
const written=await service.recordVerifiedAnnotation(input,{allowedProjectIds});
// Existing append result: {created:boolean,experience:<exact application annotation>}.
const inspected=await service.inspectVerifiedAnnotation(input,{allowedProjectIds});
// {status:'recorded',experience} or {status:'absent'}; inspect writes no revision.
```

The example requires the existing exact guidance and observation already in the
repository and an upstream trusted evidence check; it grants no API caller
permission. Current head and exact referenced version permissions are rechecked
on write/inspect. Same canonical evidence key/content is an existing result;
conflicting canonical content throws EXPERIENCE_EVIDENCE_CONFLICT (409).
