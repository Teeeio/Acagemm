# 开发文档入口

2026-10-28：[多算子异步优化实验计划与验收标准](ACAGEMM_ASYNC_PAPER_EXPERIMENT_PLAN_20261027.md)已修订：八算子分两个四任务工作集，固定候选真机回放十配对、真实模型闭环六配对，明确利用率采样、完整工作量、统计、消融和阶段机时上限。旧三组预实验零组完成全部工作量，保留为诊断证据；新计划及实施前置尚未通过实机验收。

2026-10-12 最新 C500 接管：[GEMM 根因、逐算子历史结果与接续矩阵](../../output/c500-iteration-takeover-20261012/REPORT.md)。后续原件已证明 C500 实测运行发生；下方“本地准备/等待认证”是早期阶段记录，不能覆盖较新的六轮 Mission、冻结候选复验和量化证据。本次新实机优化仍受现有 MX 密码认证阻塞，尚未取得新性能收益。

2026-10-12：昇腾暂时不可用，已暂停其连接与执行，优先接续沐曦 C500；恢复身份、证据边界与待补信息见 [暂停与恢复记录](ASCEND_PAUSE_C500_RESUME_20261012.md)。 完整入口、机器用法与云端原件索引见 [昇腾机器恢复 runbook](ASCEND_MACHINE_RECOVERY_RUNBOOK_20261012.md)；其中命令当前不执行。 [C500 本地准备与验证](C500_OFFLINE_PREPARATION_20261012.md)已完成，实机资格待核验。

2026-10-08 后续 P0（目标配置与首轮经验检索）已完成软件验收；当前状态与使用入口见 [P0 清单](LOCAL_NVIDIA_HARNESS_TODO.md)。此项不改写下述报告中的历史实测失败，也不授予产品发布资格。

本地 NVIDIA Harness 的计划、逐项状态与验证证据见 [开发与验证清单](LOCAL_NVIDIA_HARNESS_TODO.md)，当前进度以该清单为准。能力、实测结果与发布边界汇总在 [阶段交接](LOCAL_NVIDIA_HARNESS_HANDOFF.md)，其中标注待完成的工作不算已验收。

本次 Goal 的演示汇报见 [33 页离线 HTML](LOCAL_NVIDIA_HARNESS_GOAL_REPORT.html)，包含产品目标、系统建设、算子与经验实测、保留限制及发布路线。支持翻页、目录、讲解备注和证据索引；结论截至 2026-10-05，编制于 2026-10-06。

> **历史入口（2026-09-15，Phase 3 软件批次）**：Phase 3（KernelWiki 导入器 + 确定性选择 +
> 现有生产 API/prepare 集成）的**软件实现**已独立验收并集成，生产实现提交
> `bb3ddd5dfbe9285ec982c795ede04595edcf69cf`（其后仅由 Root 补充 review 主题词，生产代码未再改动，
> `status.json` 已锁定）：新增 31 个用例（import 8 / selection 16 / runtime 7）通过，
> `release 147 / non-hardware 44`，exit 0；固定源 KernelWiki `b6b4301f…369e6` 实际 52 页 / 54 单元，
> 幂等导入 54/54（第二次 `unchanged`），两条 sm86 已审查建议进入最终 prompt，其中经验注入区块
> `renderedBytes` 为 6 383 UTF-8 字节（**不是**完整 prompt 长度），
> `publishable=false`。**本批无新的实机模型/GPU 运行**：新生产版本没有新增实机 E2E 或 N20，
> 三条件（无经验 / 仅本地经验 / 本地+已审查 Wiki）收益**仍待验证**，本批不宣称性能或发布能力。
> **2026-09-16 后续**：九个 slot 的受控实机研究已完成（九 slot 全部 `full_success` 且可比、
> 19/19 模型观测、独立产物核验通过、`strictN20Passed=false`），三条件的**描述性** latency 排序
> 已记录——**尚未验证的是收益的显著性，不是「跑过没有」**，该批次不要重跑。见
> [`evidence/experience-study-20260915/status.json`](evidence/experience-study-20260915/status.json)
> 与 [study runner 说明](../../scripts/run-experience-condition-study.md)。
> 读者说明与必要 CLI/HTTP 用法见
> [`PHASE3_WIKI_ACCEPTANCE.md`](PHASE3_WIKI_ACCEPTANCE.md)；单一事实源、全部计数与失败细节见
> [`evidence/p3-wiki-20260915/status.json`](evidence/p3-wiki-20260915/status.json)。
>
> **此前的实机验收入口（2026-09-15 UTC，仅对冻结源 `21c6d78` 有效，不适用于当前 HEAD）**：冻结生产源码
> `21c6d7868bd3c5aa74dfcc098f87e3ad4236f948`（git clean）。affine smoke 1 次运行 / 2 候选 /
> 2 次实际模型观测；**严格 N20 20/20 `full_success`、20/20 独立验证且可比、44/44 实际模型观测
> （`deepseek-v4-flash`）、40 个不同候选**；另做**单独** reduction / normalization 两家族覆盖
> （每族两轮）4 个不同候选、4/4 实际模型观测，不计入 N20。权威事实见
> [`evidence/run-diagnostics-20260914/acceptance.json`](evidence/run-diagnostics-20260914/acceptance.json)，
> 原件 reader/diagnostics 见
> [`n20-recovered-20260915/reader.json`](evidence/run-diagnostics-20260914/n20-recovered-20260915/reader.json)、
> [`coverage-recovered-20260915/reader.json`](evidence/run-diagnostics-20260914/coverage-recovered-20260915/reader.json)；
> 范围与冻结输入见 [`evidence/closeout-20260915/ACCEPTANCE.md`](evidence/closeout-20260915/ACCEPTANCE.md)；
> 交付状态与离线复核结果以
> [`evidence/closeout-20260915/closeout.json`](evidence/closeout-20260915/closeout.json) 为单一事实源，
> 便携交付包的操作说明见
> [`evidence/closeout-20260915/PORTABLE.md`](evidence/closeout-20260915/PORTABLE.md)。
> 结论限定该冻结源码、本机共享 GPU 与既定矩阵，
> `publishable=false`；历史失败/unknown 原样保留；该批止于上述实机回归，未涉及 Phase 3，
> Phase 3 的最新状态见上方入口；旧实机结论不能因为工作树 git clean 或后续无生产变更就当成
> 新 HEAD 的实机证据。本批无生产代码变更、未推送远端。术语：「下游」仅指 dispatch 平台 agent，
> 被测的 Acagemm 运行 agent 不是下游。
>
> 下方 2026-09-12 的「当前状态入口」「Phase 2 当前入口」**均为历史**，最新状态以上方入口为准。

> **历史状态入口（2026-09-12，已被上方 2026-09-15 入口取代）**：交接分支 `handoff/codex-job-supervisor-p1`；实际执行后端是
> 本地共享 NVIDIA GPU（真实本地开发测量、不可发布）与 CPU E2E；Claude Code 是 TUI 默认 Agent
> Runtime，Codex CLI 走显式路径，当前共享 GPU 真实 E2E 入口须显式 `E2E_AGENT_RUNTIME=claude-code`
> 。P1 轮次反馈闭环（`TEAM_HANDOFF.md` §14 第 1–5 项）已验收，
> 验收基线见 [`P1_FEEDBACK_ACCEPTANCE.md`](P1_FEEDBACK_ACCEPTANCE.md)，原件与边界见
> [`evidence/p1-feedback-20260912/README.md`](evidence/p1-feedback-20260912/README.md)。
> 第一阶段的验收**不等于** N=20 稳定性结论，也**不表示** §14 第 6–7 项（Phase 2/3）已完成。
> `TEAM_HANDOFF.md` §3 指出的 README / GOAL / 旧 handoff 反向描述已按本节口径订正（即 §14 第 8 项），
> 历史运行记录（含 C500/C550 历史身份）保持原样。
>
> **Phase 2 历史入口（2026-09-12，最新状态见上方 2026-09-15 入口）**：诊断资格 → 版本化统一决策与治理已按劳务任务集成
> （diagnostic predicate + versionedGate + production/adoption/governance/facts/prompt/UI +
> unknown/binding），对应冻结契约 [`P2_EVIDENCE_ACCEPTANCE.md`](P2_EVIDENCE_ACCEPTANCE.md)；
> **Phase 2 无硬件验收通过：release 136 / non-hardware 38，exit 0**；485 个代码与测试文件
> 运行前后哈希一致。没有新实机运行，**不构成 N=20 或真实发布**。当前证据索引与边界见
> [`evidence/p2-evidence-20260912/README.md`](evidence/p2-evidence-20260912/README.md)；
> 实机回归的观察/台账规则见 [`REAL_GPU_REGRESSION.md`](REAL_GPU_REGRESSION.md)。
> Phase 3（KernelWiki 导入器 + 确定性选择器）**当时尚未开始**（最新状态见上方 2026-09-15 入口）。

本目录是多人开发时的文档入口。开始修改代码前，按以下顺序阅读：

1. [`ARCHITECTURE.md`](ARCHITECTURE.md)：生产链路、依赖方向和不可破坏的边界。
2. [`MODULE_OWNERSHIP.md`](MODULE_OWNERSHIP.md)：模块归属、功能、输入输出和建议主责角色。
3. 待修改目录最近的 `README.md` 或同名模块合同，例如
   `client-runtime/application/foo-service.md`。
4. [`MODULE_CONTRACT_TEMPLATE.md`](MODULE_CONTRACT_TEMPLATE.md)：新增模块文档模板。

## 文档分工

| 文档 | 回答的问题 | 更新时机 |
|---|---|---|
| [产品规格书](../原型文档.md) | 产品目标、原型范围与完整闭环 | 产品范围改变 |
| [CLI 系统对接需求模板](../CLI系统对接需求文档.md) | 外部 CLI 的能力、接口与接入信息 | 接入资料补充 |
| [天数 Runner 操作手册](../天数Runner算子测试操作手册.md) | 2026-08-17 历史接口与操作步骤 | 保留历史口径，当前接口另行验证 |
| [旧 TUI 分支交接](handoffTUI.md) | 2026-09-03 TUI 分支的交接状态 | 历史记录，不作为当前分支操作要求 |
| [历史交接文档归档](../archive/README.md) | 早期开发交接、设计与接口记录 | 收拢已有历史资料；当前实现另见本目录 |
| `LOCAL_NVIDIA_HARNESS_TODO.md` | 本地 Harness 工作项、算子覆盖、独立复验与经验对照的当前状态 | 工作项状态或证据变化 |
| `LOCAL_NVIDIA_HARNESS_HANDOFF.md` | 本阶段实际能力、优化与搜索效率、经验机制结论及其他平台前置条件 | 阶段结果与限制核对后 |
| `ARCHITECTURE.md` | 系统如何分层，依赖可以指向哪里 | 生产链路或模块边界改变 |
| `MODULE_OWNERSHIP.md` | 功能属于哪个模块，应该由谁主责 | 新增、拆分、合并或转移职责 |
| `GENERIC_OPERATOR_GOAL.md` | 通用算子闭环、执行包与隔离环境的范围和验证记录 | 本轮实施/阻塞/验收变化 |
| `P1_FEEDBACK_ACCEPTANCE.md` | P1 §14.1–§14.5 轮次反馈闭环的验收命题、证据类型与结果边界 | 轮次反馈闭环验收变化 |
| `P2_EVIDENCE_ACCEPTANCE.md` | Phase 2 §14.6 诊断资格/统一决策/治理的冻结验收命题与结果边界 | Phase 2 实现或验收变化 |
| `evidence/p2-evidence-20260912/README.md` | Phase 2 证据原件、预检失败根因、最终门禁与实机边界 | Phase 2 证据或最终门禁结果变化 |
| `REAL_GPU_REGRESSION.md` | 真实共享 GPU 回归的观察/台账规则（配置指纹、预算终态、N 语义） | 观察契约或台账规则变化 |
| `STATE_DOMAIN_GOAL.md` | 当前状态领域解耦的范围、决策、风险和验收记录 | 实施阶段或验证结果改变 |
| `CODEX_AGENT_DIAGNOSTIC_HANDOFF.md` | 真实 Codex Agent 闭环的证据、复现命令、开放问题和专家交接 | Agent/CLI/网络/进程生命周期诊断变化 |
| `CURRENT_TASK_HANDOFF.md` | 当前主线的提交状态、P0/P1 进度、短期/长期任务、验收和接手步骤 | 任务转交、工作树或主线阶段变化 |
| 模块 `README.md` | 目录公开合同是什么 | 输入、输出、API、不变量或副作用改变 |
| `application/*.md` | 单个应用服务如何调用 | 服务参数、返回值、错误或依赖改变 |
| `operator-studio-module-workflow.html` | 模块如何参与完整 workflow | 状态、调用关系或数据流改变 |
| `operator-studio-team-briefing-15min.md` | 如何向团队讲解和分工 | 架构或近期任务发生明显变化 |

本轮通用算子的机器可读验证摘要与完整门禁日志由 `GENERIC_OPERATOR_GOAL.md` 链接索引；
这些回归产物不能替代真实隔离后端或真实 Agent 的产品验收（provider 中立，验收须按 provider
分别成立，不能用一个 provider 的结果覆盖另一个）。

03 候选生成的开发伙伴应先阅读
`MODULE_03_CANDIDATE_GENERATION_HANDOFF.md`，再进入
`client-runtime/candidate-generation/CONSTRAINTS.md` 和对应模块 README。

历史方案位于 `docs/superpowers/`，用于追溯设计过程，不代表当前生产合同。
