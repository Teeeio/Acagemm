# 模块归属与功能索引

`client-runtime/mission-target-profile.mjs` owns pure validation of optional,
versioned user-declared target architecture. It must not probe hardware, grant
capability or mutate execution evidence. See [contract](../../client-runtime/mission-target-profile.md).
`target-capability-registry.mjs` exposes a detached, content-addressed catalog
snapshot; round-experience application orchestration freezes it for attribution.

本文用于多人和 AI 协作开发时快速判断“代码应该放在哪里”。这里的“主责角色”是建议的
代码所有权，不对应具体成员；实际负责人可以在团队分工时填写。

## 判断顺序

新增行为前依次判断：

1. 是否只是展示或用户交互？放入 TUI，未来 GUI 也只调用 HTTP API。
2. 是否只是 URL、JSON、SSE 或 HTTP 状态码转换？放入 HTTP Transport。
3. 是否在协调多个领域能力完成一个用户用例？放入 Application。
4. 是否是可纯计算的 workflow、Gate、Profile 或证据规则？放入 Domain Contract。
5. 是否涉及状态原子写入、Git、进程、网络或硬件？通过端口进入对应 Adapter。
6. 是否只是组装依赖和进程生命周期？只允许放入 Composition Root。

依赖只能沿以下方向前进：

```text
TUI / GUI
  -> HTTP Transport
  -> Application Use Cases
  -> Domain Contracts
  -> Ports
  -> Adapters
```

## 一级模块归属

`scripts/local-nvidia-harness/` 是本地验证输入与批次准入工具：冻结源码/任务/经验
身份，以既有 Production API 保存 Mission、驱动 TUI 已有的生成/提交/反馈操作、
读取评价，不能改写 Runtime 状态或另造队列/Gate 结论。时钟、调用意图与执行互斥
只属于验证驱动自身；公开入口与验证范围见其 README。

迭代轨迹的纯投影与截断前 outbox 属于 `client-runtime/iteration-trace.mjs`；
不可变历史存储及提交索引读取属于 `iteration-trace-store.mjs`。应用查询通过
`application/iteration-trace-service.mjs` 注入只读端口，HTTP 只转发请求。
状态提交由 state-store 组装，事实记录不承担 Gate 或评价规则。
详细接口见 [轨迹合同](../../client-runtime/iteration-trace.md)。
轨迹的只读评价属于 `client-runtime/iteration-evaluation.mjs`，合同见
[iteration-evaluation.md](../../client-runtime/iteration-evaluation.md)；生成起点与实验身份见
[generation-origin.md](../../client-runtime/generation-origin.md)。评价不产生新 Gate 判决或发布资格。

`generation-preparation.mjs` 是生成准备故障的纯身份与错误合同，供应用层和 TUI
共用。Agent 命令保存诊断，Run/Candidate Validation 在提交后报告错误；TUI 不直接
修改状态。自动轮次故障通过 Runtime Advance/Lifecycle 保留，见
[generation-preparation.md](../../client-runtime/generation-preparation.md)。

实验经验身份与发送前审计属于纯领域模块
[`experiment-memory.mjs`](../../client-runtime/experiment-memory.mjs)，合同见
[experiment-memory.md](../../client-runtime/experiment-memory.md)。存储适配器提供可信启动信息，
Mission 应用服务负责创建时绑定，Agent Runtime 负责发送前核对；评价只读取轨迹。

| 归属模块 | 代码位置 | 功能 | 主要输入 | 主要输出 | 建议主责角色 |
|---|---|---|---|---|---|
| TUI 客户端 | `tools/local-c500-tester/` | 终端交互、只读状态展示、生产 API 调用、启动和环境诊断 | 键盘输入、HTTP snapshot、启动参数 | HTTP command、Ink UI、诊断报告 | 客户端开发 |
| TUI 展示组件 | `tools/local-c500-tester/components/` | 无副作用地渲染 Dashboard、表单、流程状态和活动指示 | ViewModel、viewport、本地表单状态 | Ink element tree | 客户端开发 |
| HTTP Transport | `client-runtime/server/` | 路由匹配、JSON/SSE、请求限制和 HTTP 错误映射 | HTTP request、注入的应用服务 | HTTP response、handled boolean | API/协议开发 |
| Application Use Cases | `client-runtime/application/` | 协调 Mission、Agent、Baseline、测试、Gate、采用和经验治理 | command/query DTO、领域函数、注入端口 | 应用结果、更新后的 state、稳定错误 | 工作流开发 |
| Domain Contracts | `client-runtime/*.mjs` 中的纯规则模块 | 定义 workflow、迭代、Profile、语义绑定、测试规格和错误规则 | 领域状态和不可变输入 | 决策、规范化 DTO、不变量结果 | 领域规则开发 |
| 状态与持久化 | `state-store.mjs`、`state-snapshot-storage.mjs`、`state-repository.mjs`、`command-journal.mjs` | 兼容组装、快照读写/恢复、串行写入、版本检查和命令幂等 | state snapshot、mutation、expected version | 原子持久化状态、冲突或恢复结果 | 状态平台开发 |
| Agent Runtime | `agent-runtime.mjs`、`agent-runtime/`、Provider clients | 能力发现、逻辑操作分发、Provider 生命周期和 usage 归一化 | runtime ID、operation、Mission context | 统一事件、Agent 结果、token usage | Agent 集成开发 |
| Candidate Generation（03） | `candidate-generation/` | 在冻结 Round Context 下渲染 Agent 候选 Prompt，并以 Workspace Diff、语言契约和重复摘要完成候选准入 | frozen Mission round context、Agent result、Workspace manifest | Candidate Plan、verified candidate、稳定准入错误 | Agent/工作流边界开发 |
| Candidate Generation Evaluation（03 开发工具） | `tools/candidate-generation-eval/`、`scripts/eval-candidate-generation.mjs` | 以生产 HTTP API 驱动一次可配置的 03 生成/队列评估，并汇总耗时、token、correctness、benchmark | semanticDraft、baseline oracle、testSpec、Agent/后端配置 | 非发布评估报告和原始观察 | Agent/工作流边界开发 |
| Workspace 与 Source | `workspace-manager.mjs`、`baseline-resolver.mjs`、`baseline-materializer.mjs`、`source-mirror-policy.mjs` | 隔离工作区、Diff/Checkpoint、Baseline 来源和材料化 | Mission、仓库、Source Registry、Candidate | Workspace identity、Diff、Baseline artifact | 工具链开发 |
| 测试队列 | `operator-test-queue.mjs` | 串行测试生命周期、轮询、取消和终态持久化 | 参数化 test payload、执行端口 | task snapshot、terminal outcome | 执行平台开发 |
| C550 执行适配器 | `local-c500-service-client.mjs`、`tools/local-c500-runner.py` | 把统一测试任务转换为本地 C550 执行和证据 | Candidate 工件、Baseline oracle、固定矩阵 | correctness、benchmark、环境和诊断工件 | 后端/算子开发 |
| CPU 开发证据 | `cpu-execution-evidence.mjs`、同一 `local-c500-service-client.mjs` 与 `tools/local-cpu-runner.py` | 纯证据派生、注入验证与适配器原件复核；复用原队列和经验服务 | 原始任务字节、源码、独立 oracle、规格、结果和已释放执行所有者 | 非发布型 `observed/cpu-development`；稳定性和因果效果保留未知 | 后端/领域规则开发 |
| 平台运行时适配器 | `platform-runtime.mjs` | 解析本地 Python 环境布局及跨平台命令参数 | 平台、环境变量、仓库根目录 | 可执行路径和 shell-safe 参数 | 执行平台开发 |
| Composition Root | `local-server.mjs`、`start.mjs`、`dev.mjs` | 构造服务、注入端口、绑定 HTTP、管理进程生命周期 | 环境变量和模块构造器 | 可运行的本地后端进程 | 平台集成开发 |
| Tests 与 Fixtures | `tests/`、`test-fixtures/`、`test-service/` | 保护模块合同、极端状态和端到端路径 | 测试输入、隔离运行目录 | 断言、fixture evidence、门禁结果 | 各模块主责共同维护 |

`local-c500`、`tester:c500` 和 `OPERATOR_LOCAL_C500_*` 是兼容接口名；执行模块的当前硬件
归属是 C550。C500 与 C550 是不同 Runner 身份，历史 C500 证据不能满足 C550 Gate。

候选工具属于既有 Agent/候选边界：应用层
[agent-candidate-tools.md](../../client-runtime/application/agent-candidate-tools.md)
只复用计划和源码验证，副作用由端口注入；Agent Runtime 的
[agent-candidate-mcp.md](../../client-runtime/agent-candidate-mcp.md)
实现每次运行的 stdio 适配与受保护交接。它们不拥有新的业务状态机或队列。

## Application 子域归属

`application/` 不是一个可以任意放逻辑的公共目录。每个服务必须归属下列一个业务子域，
并通过构造参数接收副作用端口。

### 项目、Mission 与用户命令

| 服务合同 | 功能 | 输入 | 输出 |
|---|---|---|---|
| `agent-settings-service.md` | 查询和保存下次启动的 Agent 后端、模型及推理强度 | settings DTO、expectedRevision、配置存储端口、固定当前配置 | 当前/待生效设置、版本冲突或只读拒绝；不修改任务 |
| `execution-settings-service.md` | 配置执行后端和精确 Python，付费前软件准入 | 独立配置存储、CPU元数据端口、固定宿主策略 | 当前/待生效设置、版本拒绝和执行前配置检查；不修改 Mission 或授予硬件资格 |
| agent-connections-service.md | 连接 Anthropic 兼容服务并获取模型目录 | Provider 请求、独立凭据存储和目录端口 | 不含密钥的连接和模型 DTO；不生成算子 |
| `projects-service.md` | Project 创建、迁移、归档和删除 | Project command/query | Project DTO、saved state |
| `missions-service.md` | Mission 列表和创建 | Mission input、workspace port | Mission list、saved state |
| `mission-query-service.md` | Mission 选择和事件查询 | Mission ID、event cursor | selected state、event DTO |
| `semantic-service.md` | 冻结 Semantic Snapshot | Mission semantic draft | frozen snapshot、saved state |
| `run-service.md` | 启动 Mission 生产流程 | Mission ID、run command | armed/research/Agent outcome |
| `mission-control-service.md` | 取消 Agent、追加反馈、停止 Mission | Mission ID、feedback/control command | persisted terminal/control state |
| `review-action-service.md` | 恢复和人工审查生命周期 | review request/cancel/resolve command | review outcome、saved state |
| `reset-service.md` | 受保护的测试 fixture 重置 | reset command、runtime capability | reset state |

### Source、Research 与 Baseline

| 服务合同 | 功能 | 输入 | 输出 |
|---|---|---|---|
| `source-service.md` | 注册 Git Source、统计来源 | source root、Mission state | source reference/count |
| `source-acquisition-service.md` | 在迭代推进路径执行受控来源获取 | Source Registry、researchRun 事件 | 来源清单/失败原因 |
| `research-service.md` | 显式启动或取消 Research | Mission ID、research command | command result、saved state |
| `iteration-research-service.md` | 迭代中的 Research Agent 协调 | round research input | updated state |
| `baseline-service.md` | Baseline 材料化入口 | source、matrix command | materializer run ID、state |
| `reference-preparation-service.md` | 准备和确认独立语义参考 | 暂停草稿、冻结语义与规格、工件身份 | 原命令回执、未测量参考、显式确认 |
| `baseline-source-service.md` | 选择 Baseline 来源策略 | Mission/state | source selection |
| `baseline-source-inspection-service.md` | 严格校验 Baseline 来源 | baseline context | validation/state |
| `source-registry-integrity-service.md` | 来源根完整性闸门：被改动或无法核验则停自动流转 | 来源根、Mission/state | needs_human 升级 + 持久事件 |
| `round-artifact-guard.md` | Baseline 工件准入 | Mission/state | pass 或稳定错误 |
| `materializer-policy-service.md` | 决定 Materializer 当前动作 | materializer state | policy action |
| `baseline-materializer-command-service.md` | 提交 Materializer 命令 | baseline context | updated state |
| `baseline-materializer-recovery-service.md` | Materializer 失败恢复和 Research 重定向 | failed materializer state | recovery action/state |
| `baseline-source-failure.md` | 把无法解析 Baseline 来源的 Research 纯投影为可执行的 `workflowFailure`（冻结身份、原始错误、深拷贝来源约束、非重试的 `phase=baseline.source`） | state/mission/clock | 序列化 workflow error |
| `baseline-benchmark-service.md` | 提交 Baseline Benchmark | baseline context、fixed matrix | updated state |
| `baseline-failure-projection.md` | 投影 Baseline 测试失败 | benchmark state | changed flag |
| `baseline-orchestration-service.md` | 串联完整 Baseline 流程 | `{ state, mission, reason }` | updated state |

### Candidate、测试与采用

| 服务合同 | 功能 | 输入 | 输出 |
|---|---|---|---|
| `candidate-validation-service.md` | Patch 应用、Benchmark 启动和阶段回滚 | candidate/benchmark command | validation result、state |
| `operator-test-service.md` | 查询和取消串行测试任务 | task ID、queue port | task DTO、queue metadata |
| `benchmark-projection-service.md` | 将 Queue snapshot 投影到 workflow | benchmark/task state | changed state |
| `benchmark-package-preparation-service.md` | 组装共享 GPU 执行包、校验 oracle、按登记表拒绝后端不支持的实现语言，并写入可信准入摘要 | execution package store、adapter、冻结 testSpec、target capability registry、Mission 实现语言 | 带 admission 绑定的 Benchmark 请求 |
| `decision-service.md` | 采用、拒绝和撤销采用 | decision command | decision result、recovery metadata |
| `repository-adoption-service.md` | 将通过 Gate 的 Candidate 写回仓库 | projected state、workspace port | changed state |
| `experience-api-service.md` | 正式人工经验 API 的项目范围和输入边界，含 KernelWiki 快照导入（`importKernelWiki`，仅接受 `{snapshot,author}`） | 只读状态、Experience service ports | 版本化人工经验 DTO、导入结果 |
| `round-experience-service.md` | 主轮冻结经验引用、选择审计清单与可信执行观察 | 经验服务、轮状态、验证端口 | 冻结上下文、审计清单、可追踪记录结果 |
| `experience-service.md` | 版本化开发经验、人工注入、KernelWiki 快照原子导入（`importKernelWiki`）、冻结检索上下文与选择审计清单（`retrieveWithSelection`） | 受信项目授权、repository/clock/ID ports | 非发布型经验、引用上下文与审计清单 |
| `shared-gpu-experience-verifier.md` | 共享 GPU 执行包回执的准入、产物和候选绑定复核 | execution package store、adapter、terminal benchmark state | verified 或显式 skipped 的开发观察 |
| `knowledge-service.md` | 编辑经验草稿和引用经验资产 | draft/reference command | governed state 或稳定错误 |

### 单轮迭代与自动推进

| 服务合同 | 功能 | 输入 | 输出 |
|---|---|---|---|
| `iteration-service.md` | 暴露稳定的迭代领域接口 | iteration ports | immutable iteration API |
| `main-round-orchestration-service.md` | 主 Agent 单轮的预检、恢复和启动 | `{ state, goal, retryMode? }` | updated state |
| `target-start-admission.md` | 新工作前的注入式目标准入和可信失败身份 | state、mission、qualification port | admission / blocking error |
| `round-preflight-service.md` | 候选生成结算和 Runtime 预检 | round input | round context/blocker |
| `round-recovery-service.md` | 恢复被拒候选的 checkpoint | round state、workspace | recovery metadata |
| `agent-round-service.md` | 初始化并启动 Agent round | round input | updated state |
| `autopilot-context-service.md` | 组装自动推进上下文 | runtime state | autopilot context |
| `autopilot-candidate-service.md` | 选择下一候选 | state | candidate DTO |
| `autopilot-candidate-action-service.md` | 自动应用候选或恢复 | candidate state | updated state |
| `autopilot-validation-service.md` | 自动启动 Candidate Benchmark | candidate state | updated state |
| `autopilot-fixed-profile-service.md` | 固定 Profile 的 Baseline 后推进 | Mission state | state/action result |
| `autopilot-strict-source-service.md` | 严格 Source 路径推进 | Mission state | state/action result |
| `autopilot-candidate-baseline-service.md` | 普通候选的 Baseline 路径推进 | Mission state | state/action result |
| `autopilot-service.md` | 汇总自动推进分支 | runtime state | state/action result |
| `runtime-projection-service.md` | 投影 workflow 和 Agent 状态 | state/runtime snapshot | projected state |
| `runtime-advance-service.md` | 执行 Autopilot、Iteration、Reconcile 尾段 | projected state | advanced state |
| `runtime-state-pipeline-service.md` | 编排显式推进时的维护、投影、测试处理与迭代顺序 | state/runtime snapshot | advanced state、changed flag |

### Runtime 查询与状态控制

| 服务合同 | 功能 | 输入 | 输出 |
|---|---|---|---|
| `runtime-query-service.md` | 查询状态、preflight 和活动 Workspace | Mission ID/query | state/readiness/workspace DTO |
| `iteration-trace-service.md` | 查询和评价已提交的 Mission 历史，不推进工作流 | Mission ID、kind/view/limit/cursor、只读端口 | 历史事实、覆盖范围、分页游标、可重建评价与导出 |
| `runtime-lifecycle-service.md` | 分离只读快照与显式推进 | state/descriptor/pipeline 端口 | snapshot 或 advanced state |
| `runtime-maintenance-service.md` | 原 loadState 中的模式策略与 fixture 推进 | state/runtime mode/领域端口 | changed state |
| `runtime-state-service.md` | 处理 TUI patch、暂停/恢复和预算 | state command body | persisted state 或稳定错误 |

以上合同均位于 `client-runtime/application/`。修改某个服务时，必须同时更新同名 `.md` 和
对应 `tests/<name>-test.mjs`。

## 命令处理器与恢复归属

| 服务合同 | 功能 | 输入 | 输出 |
|---|---|---|---|
| `candidate-commands.md` | Candidate 准入、Patch 工件和阶段回滚 | Candidate、Workspace 端口 | 命令定义及捕获的效果 |
| `benchmark-command.md` | 冻结测试提交与恢复查询 | 测试输入、Queue 端口 | 可恢复的 Benchmark 命令 |
| `decision-commands.md` | 审查、采用、撤销与预算恢复 | 决策、领域和 Workspace 端口 | 决策命令定义 |
| `agent-commands.md` | Run、Research、Materializer 启动 | Agent 与 Workspace 端口 | Agent 命令定义 |
| `reference-preparation-command.md` | 日志化参考准备，保留身份和未知效果屏障 | 冻结语义、规格、隔离工作区端口 | Materializer 命令与可恢复回执 |
| `workflow-command-policy.md` | 预算、阶段、能力准入与采用状态 | 状态规则、能力端口、时钟 | 准入函数与状态转换 |

以上合同位于 `client-runtime/application/`。命令日志平台拥有“意图 → 效果 →
结果 → 状态”的恢复协议；应用命令拥有业务语义；Queue 拥有串行执行。新命令需明确
`plan/prepare/recover/apply` 边界及未知副作用的处理方式。
验证入口为 `npm run test:workflow-commands` 和 `npm run test:command-recovery`。

## 核心领域与基础设施文件

| 文件 | 归属 | 功能 | 不允许承担 |
|---|---|---|---|
| `workflow-kernel.mjs` | Domain / Workflow | outcome、不变量、恢复 effect 和一致性投影 | Provider、硬件、HTTP 调用 |
| `iteration-loop.mjs` | Domain / Iteration | 有界轮次和下一步决策 | 持久化、UI、文件操作 |
| `research-policy.md` | 研究策略单一裁决点：自动入口、阶段、预算、故障分类 | Mission source/research policy | 研究裁决与说明 |
| `fixed-operator-profiles.mjs` | Domain / Profile | 固定算子语义和测试矩阵唯一来源 | 运行硬件、动态弱化 Profile |
| `semantic-snapshot.mjs` | Domain / Evidence | 将 Mission/Profile/Test 绑定为不可变摘要 | 修改 Workspace 或提交任务 |
| `test-spec.mjs` | Domain / Test Contract | 测试规格默认值和规范化 | 执行 Correctness/Benchmark |
| `workflow-error.mjs` | Shared Contract | 错误分类、重试性、序列化和恢复动作 | 直接改变 workflow state |
| [`runtime-events.mjs`](../../client-runtime/runtime-events.md) | Shared Contract | 生成统一 Mission 和 audit 事件 | 持久化、HTTP/SSE 输出 |
| [`state-store.mjs`](../../client-runtime/state-store.md) | Compatibility Facade | 兼容导出、领域组装、schema/version 和存储恢复协调 | 领域规则实体、HTTP/TUI |
| [`mission-project-state.mjs`](../../client-runtime/mission-project-state.md) | Domain / Mission & Project | 注入路径的规范化、投影、切换、CRUD 和轮次状态转换 | 持久化、真实 Agent 执行 |
| [`mission-state-shapes.mjs`](../../client-runtime/mission-state-shapes.md) | Shared State Contract | 预算、Research/Iteration/Agent 基础状态 | 存储、能力执行 |
| [`knowledge-state.mjs`](../../client-runtime/knowledge-state.md) | Domain / Knowledge | 内存采用/治理、来源降级和资产格式化 | 发布授权替代、仓库写入 |
| [`state-reference-data.mjs`](../../client-runtime/state-reference-data.md) | Reference Data | 保留旧默认记录与展示元数据 | 真机证据、运行时权限 |
| [`state-initialization.mjs`](../../client-runtime/state-initialization.md) | Domain / Initial State | 通过注入 Mission 工厂构造 seed/product snapshot | 存储初始化、迁移执行 |
| [`state-reference-runtime.mjs`](../../client-runtime/state-reference-runtime.md) | Reference State Projection | 现有 fixture 进度、日志和内存事件 | 真机/Agent 执行 |
| [`accept-gate.mjs`](../../client-runtime/accept-gate.md) | Domain / Gate | 接受规则、Baseline 证据构造与单一版本化证据决策 | 测试执行、持久化、采用 |
| [`evidence-decision.mjs`](../../client-runtime/evidence-decision.md) | Domain / Evidence | 诊断三判定（仅 completed+显式真实来源+绑定内核内容）、失败关闭执行分类、候选/运行绑定与冲突投影、发布限制 | I/O、存储、Provider、队列、硬件执行 |
| [`source-registry-integrity.mjs`](../../client-runtime/source-registry-integrity.md) | Domain / Source Integrity | 来源级错误码归类：被改动（未提交变更 / tree pin 偏离）与无法核验分开，引用级错误一律忽略 | I/O、升级动作、修复来源根 |
| [`model-observation.mjs`](../../client-runtime/model-observation.md) | Domain / Runtime Observation | 无 I/O 的响应模型 DTO（`assistant.message.model`）、按原始字节精确匹配的 provider/run/mission/session 绑定（不 trim、拒绝 cancelled 自绑定）与必需 run 汇总；unknown/conflict 不阻 workflow | 环境/标签伪造观测、把 init/usage 当响应身份、以观测做候选/Gate/释放门禁、I/O |
| [`operator-test-evidence.mjs`](../../client-runtime/operator-test-evidence.md) | Domain / Evidence | 队列快照、候选处置和事件的内存投影 | 文件系统、队列执行 |
| [`evidence-state.mjs`](../../client-runtime/evidence-state.md) | Shared State Contract | Review/Baseline 状态工厂 | 验收授权、I/O |
| [`mission-objective.mjs`](../../client-runtime/mission-objective.md) | Domain / Objective | 目标模式推断与规范化 | 迭代执行、持久化 |
| [`state-identifiers.mjs`](../../client-runtime/state-identifiers.md) | Shared Contract | 保持旧 ID/名称格式 | 路径授权或防碰撞保证 |
| [`state-workspace.mjs`](../../client-runtime/state-workspace.md) | Workspace Adapter | 布局、Fixture 与检查点副作用 | Gate 规则、反向导入 state-store |
| [`state-snapshot-storage.mjs`](../../client-runtime/state-snapshot-storage.md) | Snapshot Adapter | 原始读取、原子替换、隔离备份与注入式初始化 | schema/version 和 workflow 策略 |
| `state-repository.mjs` | Persistence Port | 排他队列、乐观版本和原子 persist | workflow 决策 |
| `command-journal.mjs` | Persistence | 幂等 command journal | 业务分支选择 |
| `agent-runtime.mjs` | Agent Adapter Facade | Agent 用例生命周期和 Provider 协调 | Mission 持久化、硬件执行 |
| `workspace-manager.mjs` | Git Adapter | Workspace、Diff、checkpoint、restore、adoption | Gate 结论 |
| `candidate-generation/README.md`、`candidate-generation/CONSTRAINTS.md` | Candidate Generation Contract | 03 候选生成输入、输出、确定性步骤和职责边界 | Provider 生命周期、Queue/Gate/采用/下一轮决策 |
| [`execution-package-contract.mjs`](../../client-runtime/execution-package-contract.md) | Domain / Package | 语言无关闭包、摘要与准入绑定 | I/O、环境执行 |
| [`cancellation-contract.mjs`](../../client-runtime/cancellation-contract.md) | Domain / Liveness | 资源释放屏障与匹配身份的确认 | 终止进程、持久化 |
| [`experience-contract.mjs`](../../client-runtime/experience-contract.md) | Domain / Experience | 版本、来源、范围和非发布观察；可选选择元数据与上下文硬上限 | 发布授权、存储 |
| [`experience-selection.mjs`](../../client-runtime/experience-selection.md) | Domain / Experience Selection | 选择元数据规范化、确定性优化假设排序（`WIKI_SELECTION_POLICY_VERSION`）、配额与选择清单 | I/O、Provider、硬件执行、发布授权 |
| [`kernel-wiki-import.mjs`](../../client-runtime/kernel-wiki-import.md) | Domain / Experience Import | KernelWiki 页面解析、确定性快照构建、原子经验导入 | 网络/模型调用、直接写 Runtime 存储 |
| [`scripts/import-kernel-wiki.mjs`](../../scripts/import-kernel-wiki.md) | Dev Tool / Import CLI | 固定 commit 的只读 Git blob 导入为快照文件（`--source/--commit/--out/--reviews`） | 检出/修改来源、写 live Runtime 存储、实现 workflow |
| `scripts/experience-condition-study.mjs` | Domain / Experience Condition Study | 纯九槽位平衡调度（facts-only/local-only/local-and-wiki）、条件枚举与 `verifyExperienceConditionAudit` 条件收据 | 启动 Provider/GPU/子进程、写 Runtime 存储、把研究结果升级为 N20 或发布证据 |
| `scripts/run-experience-condition-study.mjs` | Dev Tool / Study CLI | 严格参数解析、九槽位编排（每个槽位只经既有 smoke CLI 子进程）、先于副作用落盘九槽位 study.json、只读 `verifyStudyReport` 报告复核 | 复刻 smoke workflow/分类/发布屏障、允许 CLI 启用 mock、复核模式启动 model/GPU/进程、改写原始工件 |
| [`experience-repository.mjs`](../../client-runtime/experience-repository.md) | Experience Adapter | 原子版本存储 | Mission 决策 |
| [`execution-package-store.mjs`](../../client-runtime/execution-package-store.md) | Package Adapter | CAS、受信准入与准备恢复 | 另建测试队列、假定宿主机隔离 |
| [`pending-candidate-store.mjs`](../../client-runtime/pending-candidate-store.md) | Source Artifact Adapter | 无硬件冻结完整声明源码、独立基线、语义与测试合同；校验并导出原字节 | 执行包准入、测试结论、预算续期 |
| [`pending-test-contract.mjs`](../../client-runtime/pending-test-contract.md) | Frozen Test Domain | 冻结身份、来源和原预算准入；派生不可变测试输入 | 硬件执行、工作区修改、产生 Gate 结论 |
| [`pending-feedback.mjs`](../../client-runtime/pending-feedback.md) | Frozen Feedback Domain | 绑定回执与工作区，复用 Gate/当前最佳/轮次结算，校验继续准入 | 文件写入、新建测试或 Agent、重置失败预算 |
| [`pending-attempt.mjs`](../../client-runtime/pending-attempt.md) | Attempt Domain | 过期准入、新暂停 Mission 规划、父子来源与纯状态转换 | 文件或队列执行、续期旧任务、继承旧证据 |
| [`pending-attempt-workspace.mjs`](../../client-runtime/pending-attempt.md) | Workspace Adapter | 冻结字节复制、独立 Git 基线、原子目录发布和只读核实 | 工作流决策、覆盖用户编辑、启动 Agent |
| [`pending-attempt-command.mjs`](../../client-runtime/application/pending-attempt-command.md) | Application | 日志化另建尝试、准备/恢复/应用前核对 | 第二套生成测试流程、隐式执行 |
| [`pending-feedback-commands.mjs`](../../client-runtime/application/pending-feedback-commands.md) | Application | 只读核对、反馈命令与复用 Agent 命令继续；日志幂等 | 第二套生成流程、覆盖后续编辑、隐式发布 |
| [`pending-test-progress-service.mjs`](../../client-runtime/application/pending-test-progress-service.md) | Application | 已提交冻结测试的基线→候选推进和非活动 Mission 投影 | 新队列、自动生成、直接采纳 |
| [`execution-package-import.mjs`](../../client-runtime/execution-package-import.md) | Package Import Adapter | 目录/归档读取、依赖闭包与路径安全 | 安装依赖、执行源码、绕过准入 |
| [`execution-package-import-service.md`](../../client-runtime/application/execution-package-import-service.md) | Application / Package | 导入后 prepare 并返回可提交 admission | HTTP 路由、直接写状态 |
| [`operator-test-tool.mjs`](../../client-runtime/operator-test-tool.md) | Test Tool Port | 单一队列的异步调用边界 | 等待完整执行、重复调度 |
| `operator-test-queue.mjs` | Execution Port | 串行任务、poll/cancel、终态持久化 | Mission 推进和采用 |
| `local-c500-service-client.mjs` | C550 Adapter | 本地 C550 任务与工件适配 | Gate 和迭代决策 |
| `platform-runtime.mjs` | Platform Adapter | Windows/Linux 可执行路径与命令参数解析 | workflow、queue、硬件策略 |
| `local-server.mjs` | Composition Root | 组装模块、注入依赖、进程生命周期 | 新增领域规则 |

## 客户端文件归属

| 文件 | 功能 | 允许调用 | 禁止行为 |
|---|---|---|---|
| `launcher.cjs` | 准备 Node/依赖并启动 TUI | 子进程、环境变量 | 实现 workflow |
| `production-api.mjs` | Runtime 生命周期、HTTP client、用户规范读取、按执行端预检 | Production HTTP API、`mission-spec`、`operator-language`、`target-capability-registry` 的公共只读 API | 直接写 persisted state |
| `mission-form.mjs` | 本地表单字段、显示和输入 | 纯 draft、固定示例公共声明 | 文件/网络/执行副作用 |
| `mission-spec.mjs` | 通用规范 DTO 校验 | `operator-language` 公共声明 | 自动弱化测试、伪造基线 |
| `tui.mjs` | 键盘交互和页面组合 | `production-api.mjs`、纯 ViewModel | 调用 Agent/Runner |
| `tui-state.mjs` | Runtime state 到 ViewModel 的纯投影 | 共享 label/format helper | 网络、文件和进程副作用 |
| `mission-history.mjs` / `components/MissionHistory.mjs` | 正式评价快照的身份校验、分类和有界轨迹展示 | Production API evaluation/export DTO | 重新计算 Gate/评价、修改 Runtime 状态 |
| `tui-layout.mjs` | 终端尺寸到布局 DTO | 纯计算 | 修改状态 |
| `tui-refresh.mjs` | 并发刷新结果仲裁 | snapshot | 发起业务决策 |
| `terminal-screen.mjs` | alternate-screen 生命周期 | stdout | workflow/state 逻辑 |
| `components/` | Ink 展示组件 | ViewModel | HTTP、文件、进程和持久化 |
| `workflow-summary.mjs` | E2E/冷启动报告 | state/tasks | 修改运行状态 |

## 跨模块改动规则

- UI 新功能：先确认已有 HTTP API；没有时增加 `server route -> application service`，不要在
  TUI 中访问状态文件。
- 新 workflow 状态：先修改 Domain Contract，再由 Application 协调，最后补 Transport 和 UI
  投影。
- 新 Agent 后端：在 `agent-runtime/definitions.mjs` 注册能力并实现 Provider client，不在业务
  服务中按 Provider 名称分支。
- 新执行后端：实现统一执行端口；不得复制 Queue、Profile、Gate 或 Mission 推进逻辑。
- 新持久化字段：更新状态兼容/迁移、语义摘要影响分析、模块合同和恢复测试。
- 任意跨模块 API 改动：同一提交更新调用方、模块文档和契约测试。

## 分工验收

模块负责人交付前至少确认：

- 修改只落在本模块职责内，跨模块调用经过公开 API 或注入端口。
- 同名模块合同已更新，输入、输出、错误、副作用和不变量没有遗漏。
- 最近的模块测试通过。
- 跨模块变更通过 `npm run verify:local-c500-release`。
- 无硬件变更在条件允许时通过 `npm run verify:non-hardware-robustness`。
- 研究条件（`facts-only`/`local-only`/`local-and-wiki`）与九槽位编排的独立验收是
  `tests/experience-condition-runtime-test.mjs` 与 `tests/experience-condition-study-test.mjs`
  （已注册进 release 门禁各一次）；两者只面向公开入口/端口与真实生产路径 fixture，
  不得以实现文本匹配代替契约验收。研究结果恒为 `strictN20Passed=false`，任何槽位、
  条件或报告都不得被表述为 N20、稳定性或发布证据。

## Accelerator and Linux lifecycle adapter ownership

`client-runtime/accelerator-backends.mjs` owns pure target descriptors. The composition adapter injects exact target resolvers and public `metax-c500/index.mjs` preparation into the existing package/queue path. Dedicated `tools/metax-c500` and `tools/ascend910b` runners own device APIs and timing; they do not own Mission or Gate rules. `posix-process-supervisor.mjs` owns Linux Claude lifecycle and original process-group receipts, separate from OS security provisioning.

| `reviewed-candidate-command.md` | Reviewed single generated candidate intake via injected ports | pinned generation envelope and active Mission | journaled candidate identity, no test verdict |

Reviewed single-candidate terminal settlement stays in application orchestration: [reviewed-feedback-command.md](../../client-runtime/application/reviewed-feedback-command.md). It reuses original Gate/adoption/round accounting and exposes no next-generation or next-round effects.
