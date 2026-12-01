# Operator Studio Development Contract

This repository uses module contracts to support parallel and AI-assisted development.

## Read Before Editing

1. Read `docs/development/ARCHITECTURE.md`.
2. Read the nearest `README.md` in the directory being changed.
3. Keep changes inside that module's responsibilities and public contract.
4. Update the module README when inputs, outputs, invariants, side effects, or public APIs change.

## Dependency Direction

The allowed direction is:

```text
TUI -> HTTP API -> application orchestration -> domain rules -> ports -> adapters
```

- Domain rules must not import TUI, HTTP, Claude, Codex, C550, or filesystem implementations.
- TUI code must not mutate persisted runtime state directly.
- HTTP routes must not duplicate workflow, Gate, Profile, or hardware rules.
- Cross-module imports should target documented public APIs. Do not add a deep import without documenting it.

## Non-Negotiable Invariants

- `client-runtime/fixed-operator-profiles.mjs` is the only source of fixed Profile semantics and test matrices.
- Simulation evidence must never become publishable live-hardware evidence.
- Candidate evidence must match the candidate applied to the Mission Workspace.
- Fixed shapes, dtypes, correctness cases, benchmark profiles, and retry budgets must not be weakened.
- Agent writes are limited to the active Mission Workspace.
- Operator tests remain serialized and persist terminal outcomes atomically.
- Production behavior belongs to the TUI -> Production API -> Client Runtime path. Do not recreate a second workflow.
- Queue changes follow `docs/development/TEST_QUEUE_TRUST_CONTRACT.md`: a verdict carries its evidence, a weak check gates admission but never produces a verdict, and no observation enters the graded path.

## Required Verification

Run the nearest module tests while developing. Before merging a cross-module change, run:

```bash
npm run verify:local-c500-release
```

Hardware-free changes should also run `npm run verify:non-hardware-robustness` when time permits.

<!-- llm-market:dsh BEGIN sha256=79b7028c1fcbeee9a7c71a4755a40e50e875cdf4828278cf56b31fb643fcf73f -->
### DSH LLM 劳务市场接入

“委派”仅指 market_* MCP；旧 dispatch_*、原生 subagent、另起 Codex CLI 无平台记录，不得替代。工具缺失或 lane 未 ready，停止派发并查连接。

先 market_readiness 核对 profile、检查列表、apiVersion/schemaDigest/buildId 和单请求预留，再 market_project 接续任务、capacity 与 guidance。项目、资源、grant、provider、预算由 operator 登记；卡片不授权或提额。execution.providerProfile 原样用 readiness ID；卡片限额覆盖预留及已结算费用。费用是本地估计，未知不算零；平台权限不替代宿主审批。

短小改动、逐条复杂语义审阅可直接完成；优先委派有现成权限与检查、可独立交付且能一次验收的完整工作项。若新增授权、验收副本或任务卡准备已接近直接完成工作本身，就直接完成；不为并发拆碎任务。上游冻结唯一路线、接口、错误行为、关键正反例、验收；下游只执行。前提冲突或需扩范围时返回 decision，不另选方案或再派 agent。

每卡填 goal、steps、expectedOutputs、acceptance、stopConditions、精确 allowedPaths、inputs、permissionGrantId、dependsOn、reviewDependsOn、verification、时长/费用/空间限额及阶段/workItem。区分必读与仅检查使用的输入。开工依赖用 dependsOn；验收依赖用 reviewDependsOn。同文件单 writer，由开工依赖排序；沿用 milestoneId/title/order，追加换 batchId。

优先选已登记等级 observe（查阅及新建报告）、develop（开发）、maintain（含删除/移动）。market_project({path,preparationLevel}) 或 preparationGrantId 取目录和 resourceSnapshotDigest，再 market_submit_plan({permissionLevel,plan}) 或 permissionGrantId。items 可省略同 grant ID；平台填任务 ID/输入身份，不代写语义。缺配置/多匹配报错；摘要变化重新核对。同批依赖用 dependsOnKeys/reviewDependsOnKeys；同 batch/key 改语义冲突。异质/多 grant/command 用 market_submit 或 market_submit_batch；未知提交先核实。

下游无通用 shell。新文件用 market_create_file；已有候选用 market_patch_candidate 携当前摘要。删除/移动须 maintain、共享模式、预先冻结 fileOperations，移动两端都在 allowedPaths；仅普通文件，不覆盖目的、不递归删目录。等级不扩大任务范围。隔离模式改已有文件需独立只读原版，初次用 market_patch_file；patch_only 不准整文件覆盖或删除/移动。

共享模式复用 cwd/依赖，只备份实际修改原件，验收前修改已可见。projectReadPaths 只缩小 grant 读范围。按读写冲突预约，不冲突可并发至项目上限；上游勿改预约范围。operator 用 concurrentReadPaths 声明检查完整读取范围，未知则整项目互斥。待审/失败保留预约；shared_changes_resolution_required 交 operator 按当前身份与 inspectionDigest 保留或恢复再 retry，不自动 reset。验收依赖与预约形成死锁会拒绝；不继承 Codex 会话或审批。

检查仅下游 market_run_check({checkId}) 执行：operator 配置、grant 允许且卡片选定；模型不能改 argv/环境/时限，verification.commands 只是计划。每 attempt 至多三次实际检查，同指纹第二次失败升级；修改使旧通过失效。共享检查复用依赖，须声明无项目写副作用；Windows partial 不能全面限制测试代码读写/网络。崩溃无退出证据保留 unknown，不按纯 broker 释放或抹掉费用。

组合验证用独立 command，candidateInputs 钉住已 submitted 且资源释放的 taskId/attemptId/artifactDigest；operator 登记 profile/候选授权，私有目录按配额叠加并检查，结果仍须验收。含删除的交付暂仅共享检查，不能静默丢弃删除语义。

保存固定 taskIds；无独立上游工作时一次 market_wait，进度交面板，不轮询。独立待审可设 reviewBatchWindowMs=30000；决策/故障/关键依赖不凑批。处理 action 后再等原范围；scope_completed/scope_cancelled/empty_scope 结束。取消等待不取消业务；market_cancel 取消业务但不回滚共享文件。wait.tasks 省略不代表丢任务；用户询问或故障才按需 market_status。

待审一次 market_delivery({items}) 取差异、reviewPacket；fileOffset 翻页，分块不等于整对象验真。隔离候选的 reviewPacket.candidatePreparation 给本地 market-materialize 命令模板，需自填数据根与已标记验收副本，并将返回身份与 expectedIdentity 对照；它不是 MCP nextAction，也不自动验收。independentVerification.plannedCommands 只是卡片计划，不是已批准或已执行的检查。上游只语义验收，不例行重跑下游检查。平台接受时核对真实回执及当前候选/输入/配置，不重启测试；verified_at_submission 仅表示提交时有效。缺证据/漂移/新验收要求才补详情或检查，不降低要求。

market_review 钉住 taskId/attemptId/version/artifactDigest 与真实 evidenceRef，最多五项。accepted=true 默认集成并正常清理，无需再 integrate/人工收尾；每项 integrateOnAcceptance=false 才暂缓。拒收 accepted=false，原因写 evidenceRef；market_retry.resolutions.note 用真实 issue ID/version。最多一次上游返修，再失败升级。未知集成先 reconcile，必要时 abandon；清理失败仍阻断，不盲重发。nextActions 给精确参数，批准依据由上游填。

失败按需 market_attempt_evidence 查精确历史 attempt（七天），候选不算交付；共享备份不随证据过期删除。新 check 默认关闭；回滚先排空/处置或保留新版恢复器。未经同口径对照不称节流。详情用 market_project.guidance.documentation 平台路径；安装器更新规则后刷新会话，磁盘更新不等于会话已加载。
<!-- llm-market:dsh END -->

## DeepSeek 实测调用偏好（2026-10-13）

用户明确授权：准备完成后可调用 DeepSeek V4.1 Flash 做实际算子迭代测试，以后不再重复询问这一模型调用授权。

- 用户要求开展算子实测时，直接使用本机 CC Switch 的 DeepSeek 凭据；当前 V4.1 Flash 官方 API 模型 ID 为 `deepseek-flash`。
- 已约定的数据发送范围为任务算子源码、测试规格、错误日志、性能及分析反馈，目的地为 `api.deepseek.com`；真实 API 密钥保留本机，不写日志、源码包或远端机器。
- 沿用当前任务已有的轮数、时间和数据范围上限。已有范围内的新批次或修复后重跑无需重复询问模型使用授权；使用新 Mission 和新授权记录，保留旧任务、失败记录及原时钟。
- 此偏好不自动启动任务，也不授权无限预算、扩大数据外发范围或使用劳务平台。

## 测试机上传授权偏好（2026-10-20）

用户明确要求：“后续上传都默认批准”。本项目后续向当前已授权的 Febu 测试机
`root+vm-Febu5bmuV0AjJMTG@140.207.205.81:32222` 上传任务所需的源码、知识资料、
部署及验证工件，沿用该授权直接执行，不因新文件清单而重复询问上传许可。
上传前继续核对目标和文件身份；密码、私钥及模型凭据不放入上传材料。
这项上传授权不改变任务预算、模型调用范围、公共串行队列、历史证据或发布验收要求。


## 增量验证与快速交付偏好（2026-10-26）

用户明确要求：“以后不需要每次都跑全量检查，只用检查必要模块并快速交付修改”。

- 普通修改默认只运行受影响模块及必要接口的最小验证；不因跨模块就自动扩展为全量发布或稳健性检查。
- 同一代码、配置和环境下已通过的相关检查直接复用；只有新增改动、失败或明确疑点才补测。检查通过后立即交付，不额外扩大测试、研究或报告范围。
- 全量检查仅在用户明确要求，或当前任务确实包含不可替代的正式发布/合并门禁时运行，并说明原因。本条优先于普通开发修改默认全量验证的旧约定。
