# Operator Studio

Operator Studio 是面向异构算子优化的开发工作台。当前生产客户端是 TUI；后续 GUI
将复用同一个 HTTP API、应用编排、工作区、测试队列、Gate 和经验库，不再建立第二套流程。

Windows 本机界面预览直接双击项目根 `start.cmd`，加载当前源码并沿用试用版
数据与设置。界面修改后退出重开即可；仅在用户明确确认后生成新的试用包。

当前开发入口：`npm run tui`。启动先选择进入已有 Mission 或创建新 Mission，再进入任务工作台；打开与保存任务不要求本地 GPU。通用创建默认使用分组交互表单，无需 JSON；任务规格文件可选导入，C550 固定模板为可选示例。工作台按 M 或 Esc 返回任务列表。Windows 分发包尚未完成。发布顺序为本地 NVIDIA → 沐曦和昇腾实机验证 → 云测试后端 → 产品发布；最新计划见 [Windows / TUI 发布计划](docs/development/WINDOWS_TUI_RELEASE_PLAN.md)。下方历史验收仅在原版本和原范围内有效。

摩尔线程 MTT S4000 使用 Linux 上的 `npm run tester:musa`。镜像版本、设备检查和两轮算子样例见 [S4000 使用说明](manual-examples/musa-s4000/README.md)。

> **最新入口（2026-09-15，Phase 3 软件批次）**：Phase 3（KernelWiki 导入器 + 确定性选择 +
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
> [experience-study-20260915/status.json](docs/development/evidence/experience-study-20260915/status.json)
> 与 [study runner 说明](scripts/run-experience-condition-study.md)。
> 读者说明与必要 CLI/HTTP 用法见
> [Phase 3 验收说明](docs/development/PHASE3_WIKI_ACCEPTANCE.md)；
> 单一事实源、全部计数与失败细节见
> [status.json](docs/development/evidence/p3-wiki-20260915/status.json)。
>
> **此前的实机验收入口（2026-09-15 UTC，仅对冻结源 `21c6d78` 有效，不适用于当前 HEAD）**：冻结生产源码
> `21c6d7868bd3c5aa74dfcc098f87e3ad4236f948`（git clean）。本批真实回归在本机共享 NVIDIA GPU
> （`sm86`、`publishable=false`）上完成并通过独立验收：
> affine smoke 1 次运行 / 2 候选 / 2 次实际模型观测；**严格 N20 20/20 `full_success`、
> 20/20 独立验证且可比、44/44 实际模型观测（`deepseek-v4-flash`）、40 个不同候选**，
> 队列任务全部终态释放、`workflowWritesAfterStart=0`；另做**单独** reduction / normalization
> 两家族覆盖（每族两轮）4 个不同候选、4/4 实际模型观测，不计入 N20。
> 权威事实：[canonical 验收 JSON](docs/development/evidence/run-diagnostics-20260914/acceptance.json)；
> 原件 reader/diagnostics 见
> [n20-recovered-20260915](docs/development/evidence/run-diagnostics-20260914/n20-recovered-20260915/reader.json)
> 与 [coverage-recovered-20260915](docs/development/evidence/run-diagnostics-20260914/coverage-recovered-20260915/reader.json)；
> smoke / N20 / coverage 原件归档 SHA-256 分别为 `f519a0cc…ca045`、`ccd79f93…92aca`、`fe88c8f0…603d7`
> （逐项核验，索引见同目录 `originals-manifest.json`）。本轮范围与冻结输入见
> [closeout 验收](docs/development/evidence/closeout-20260915/ACCEPTANCE.md)；交付状态与离线复核
> 结果以 [closeout.json](docs/development/evidence/closeout-20260915/closeout.json) 为单一事实源，
> 便携交付包的操作说明见
> [PORTABLE.md](docs/development/evidence/closeout-20260915/PORTABLE.md)。**边界**：结论只覆盖该冻结源码、本机共享 GPU 与既定矩阵，`publishable=false`，
> 不外推为所有场景、所有 provider 或发布级硬件结论；历史失败/unknown（旧 `83b91d6` 严格 N20
> 19 可比 + 1 unknown、无响应与代理重试失败、被拒绝的外发请求等）在原证据中**原样保留**，
> 未回填、未替换样本。该批止于上述实机回归，未涉及 Phase 3；Phase 3 的最新状态见上方入口；
> 旧实机结论不能因为工作树 git clean 或后续无生产变更就当成新 HEAD 的实机证据。
> 本批无生产代码变更、未推送远端。术语：**「下游」只指 dispatch 平台 agent**，
> 被测的 Acagemm 运行 agent 不是下游。
>
> 以下交接分支 / P1 / Phase 2 条目（2026-09-12）**均为历史记录**，最新状态以上方入口为准。

- 交接分支：`handoff/codex-job-supervisor-p1`；P1 §14.1–§14.5 已验收，基线与原件见
  [P1 轮次反馈闭环验收](docs/development/P1_FEEDBACK_ACCEPTANCE.md)（2026-09-12）。
- Phase 2（`§14.6`）诊断资格 + 版本化统一决策与治理已按劳务任务集成，对应冻结契约
  [Phase 2 证据治理验收](docs/development/P2_EVIDENCE_ACCEPTANCE.md)；**无硬件验收通过：
  release 136 / non-hardware 38，exit 0**。此结果不构成 N=20 或真实发布。当前证据索引见
  [Phase 2 证据归档](docs/development/evidence/p2-evidence-20260912/README.md)，实机观察/台账规则见
  [真实共享 GPU 回归](docs/development/REAL_GPU_REGRESSION.md)；Phase 3（KernelWiki）当时尚未开始
  （最新状态见顶部入口）。
- 兼容 TUI 入口 `npm run tester:c500` 是保留的 C500/C550 launcher：`tools/local-c500-tester/launcher.cjs`
  无条件写入 `OPERATOR_TEST_BACKEND=local-c500`，**不能**用它选择当前共享 GPU 后端。
- 当前共享 GPU 真实 E2E 入口（PowerShell；显式选择已验证的 Claude 路径）：
  `$env:E2E_AGENT_RUNTIME='claude-code'; npm run e2e:shared-gpu-agent-iteration`。
- 实际执行后端：本地共享 NVIDIA GPU（`OPERATOR_TEST_BACKEND=local-shared-gpu`，真实本地开发测量、
  `publishable=false`）与 CPU E2E；`C500` / `C550` 是保留的兼容/历史标识，**不是当前唯一目标真机**

## 当前状态（2026-09-12 历史，最新见顶部入口）

- TUI 已接入生产 HTTP API，不直接修改持久化状态。
- Claude Code 是 TUI 默认 Agent Runtime；Codex CLI 可显式选择。
- Candidate 只允许写入当前 Mission Workspace，并由 Git Diff 和摘要准入。
- Baseline 与 Candidate 通过串行 Operator Test Queue 执行 Correctness 和 Benchmark。
- Accept Gate 自动决定采用、保留参考、拒绝或进入人工处理。
- 未达到目标的已结算轮次会自动回滚并开始下一轮，不需要用户逐轮点击继续。
- 经验查询、草稿生成和经验沉淀已进入生产 workflow；仿真证据不能发布为真机经验。
- P1 轮次反馈闭环（`TEAM_HANDOFF.md` §14 第 1–5 项）已验收：经验回流、轮次事实冻结、
  发送前 prompt/selection 审计和一次真实两轮生产路径。验收基线见
  [P1 反馈闭环验收](docs/development/P1_FEEDBACK_ACCEPTANCE.md)，原件与边界见
  [P1 证据归档](docs/development/evidence/p1-feedback-20260912/README.md)。
- Phase 2 诊断资格与统一决策/治理已集成；**最终 release 136 / non-hardware 38 均通过**，
  485 个代码与测试文件在运行前后 SHA256 一致。真实共享 GPU 结果保留 development 分类，
  无绑定历史经验保持 `unknown`，治理重复执行与 JSON 恢复不重复写入。
  预检失败和精确迁移记录、最终日志及证明范围见
  [Phase 2 证据归档](docs/development/evidence/p2-evidence-20260912/README.md)。
- P1 当时的最终门禁为 release `132 checks` / non-hardware `34 checks`，exit 0（归档日志
  [final-gates.log](docs/development/evidence/p1-feedback-20260912/final-gates.log)）。
  P1 验收对新版 E2E driver 的 observer 做了真实原件只读回放，**未**重跑整段实机；单次真实两轮
  **不构成 N=20 稳定性**。§14 第 6 项现由 Phase 2 无硬件验收覆盖，第 7 项当时仍待开发
  （Phase 3 软件批次的最新状态见顶部入口）；
  第 8 项文档订正已完成。
- CPU 端到端测试会真实执行轻量算子，用于验证无真实 GPU 环境下的完整迭代闭环。

### 硬件与后端命名（兼容/历史身份）

- 当前开发与验收后端是本地共享 NVIDIA GPU（`local-shared-gpu`）和 CPU E2E；两者都产出
  开发证据，不能直接发布为真机证据。
- `C550` 是保留的沐曦兼容/历史目标标识，不再声称是当前唯一目标。共享 GPU 的开发运行
  不得回填或冒充 `C550` 证据。
- 固定 Profile 语义（`client-runtime/fixed-operator-profiles.mjs`）仍以 `C550` 作为保留的
  Profile/设备标识，测试矩阵 `environments` 与旧执行证据沿用该标识；这是兼容身份，不表示
  当前开发或验收运行在 C550 真机上。
- `tester:c500`、`local-c500`、`LOCAL_C500_*`、`OPERATOR_LOCAL_C500_*` 和
  `LOCAL_C500_*` 错误码是稳定的兼容接口，暂不重命名；其中的 `c500` 不表示任务会在
  C500 上执行。
- C500 与 C550 是不同设备，Runner 匹配时不会视为同一后端。旧状态或历史证据中真实的
  `C500` / `C550` 标签必须原样保留；某条记录能否通过当前 Gate，要按它的目标、版本与证据
  资格逐项判定，**不**按标签一概放行或一概拒绝。
- 当前验收没有可发布的 C550 真机证据。P1 真实 GPU 结果来自
  `source=local-shared-gpu` / `publishable=false`；真实执行与发布资格分别判定。

## 系统边界

```mermaid
flowchart LR
  TUI[TUI 当前客户端] --> API[Production HTTP API]
  GUI[GUI 规划中] -.复用同一后端.-> API

  API --> APP[Application Orchestration]
  APP --> DOMAIN[Workflow / Gate / Profile / Knowledge Rules]
  DOMAIN --> PORTS[Ports]

  PORTS --> AGENT[Agent Runtime Adapters]
  PORTS --> WS[Mission Workspace]
  PORTS --> QUEUE[Serialized Operator Test Queue]
  PORTS --> STORE[State / Events / Knowledge]

  AGENT --> CLAUDE[Claude Code]
  AGENT --> CODEX[Codex CLI]
  AGENT --> OPENCODE[OpenCode 实验适配器]

  QUEUE --> GPU[本地共享 NVIDIA GPU Runner]
  QUEUE --> CPU[CPU E2E Runner]
  QUEUE --> C550[C500 / C550 兼容/历史适配器]
  QUEUE --> MOCK[Mock / Reference Fixture]
```

依赖方向固定为：

```text
TUI / future GUI
  -> HTTP API
  -> application orchestration
  -> domain rules
  -> ports
  -> adapters
```

Domain 不得依赖 TUI、HTTP、Claude、Codex、硬件适配器或文件系统实现。HTTP Route 不得复制
workflow、Gate、Profile 或硬件规则。

## 生产 Workflow

```text
创建/选择 Project
-> 创建 Mission 并冻结目标、shape、dtype、指标和测试矩阵
-> 解析或生成 Baseline
-> 在同一执行后端实测 Baseline
-> 查询与当前任务相关的经验
-> Agent 在隔离 Mission Workspace 生成 Candidate
-> Git Diff、文件范围和 Candidate 摘要准入
-> 串行提交 Correctness
-> Correctness 通过后执行 Benchmark
-> Accept Gate 对比 Baseline、目标和证据来源
   -> 达标：采用 Candidate -> 更新仓库 -> 生成经验草稿 -> 经验治理
   -> 未达标：保留弱候选证据或生成失败记录 -> 恢复稳定工作区 -> 自动进入下一轮
   -> 基础设施或契约失败：按统一错误契约重试、停止或请求人工处理
```

Baseline oracle 会独立持久化。Candidate 测试必须使用该 oracle 的 correctness cases 和
benchmark profiles，不能用 Candidate 自己提供的 `reference()` 或输入替换验收标准。

## 经验生命周期

经验不是 Agent 的自由文本缓存，而是受 evidence 和 Gate 约束的资产：

1. **查询经验**：目标解析、瓶颈诊断和 Candidate 生成前，按算子、Profile、硬件、shape、
   dtype、历史失败与已尝试方向查询。
2. **生成草稿或失败记录**：通过候选准入和证据条件的结果，根据 Candidate Diff、测试证据、
   环境指纹和 Gate 结论生成经验草稿；硬门禁失败生成 Failure Record，并提取负向经验边界。
   弱候选只保留为参考，不要求每份证据都转成知识草稿。
3. **沉淀经验**：只有来源、语义绑定、Candidate 摘要和证据等级满足治理规则的草稿才可进入
   正式经验库；需要审核的保留为草稿，重复项合并，低价值项不发布。
4. **证据隔离**：`simulation` 只做流程仿真；`cpu-e2e` 真实执行但只用于验证闭环；共享 GPU
   开发证据是真实的本地 correctness/benchmark 测量，可用于本机开发判定。三者都不能升级或
   冒充为可发布的真机 `liveHardware` 经验——真实来源不自动带来发布权。

## 在线研究（Research）

研究是**只读侦察**：它产出的永远是不可信的建议或参考资料，不能修改固定契约（Profile、测试矩阵、
baseline、oracle、工具权限）。研究与候选验证路径完全隔离——研究产物结构里不存在 `candidates`。

### 谁触发什么

| 触发 | 自动化 | 阶段 | 默认预算 |
|---|---|---|---|
| 连续停滞 / 方向审视（隧道视野） | 自动 | `advisory`（建议型：只找一张可行动建议卡片） | 90 s（60–120 s 量级，可配置） |
| 固定 Profile 经验调研 | 自动，非阻塞 | `experience` | 90 s |
| 必要 baseline 来源解析（严格零来源 / 候选 baseline） | 自动，来源门禁驱动 | `acquire` → `synthesize` | 采集 10 min；综合用 session 剩余预算；session 总预算 12 min |
| materializer 拒绝来源后的改选 | 自动 | `acquire` | 同上 |
| 操作员显式调研 `POST /api/missions/:id/research` | 手动 | 默认 `acquire`（可用 body `runPhase` 覆盖） | 同上 |

已有有效 baseline、固定测试契约和运行证据时，停滞升级**默认只做建议型研究**，不会再默认进入
`acquire` 去重新寻找/克隆 baseline 仓库。每个入口都必须显式声明阶段；缺失阶段会被拒绝
（`RESEARCH_PHASE_REQUIRED`），不再回落到任何默认值。

### 自动联网研究（默认关闭）

```json
{ "sourcePolicy": { "webResearchEnabled": true } }
```

- `webResearchEnabled` 只控制**自动联网研究入口**：建议型研究、经验调研、来源采集与综合。
  **默认关闭**——只有显式 `true` 才开启。固定 Profile、通用停滞升级、严格来源路径、候选 baseline、
  materializer 恢复分支都受同一开关约束，不会从别的分支悄悄启动采集或综合。
- 它**不影响**本地经验与已审查 KernelWiki 的检索（那条路径属于 `round-experience-service`，与本开关无关）。
  这正是它不叫 `researchEnabled` 的原因：旧名会让人以为它覆盖全部研究，把非联网的本地经验/Wiki
  检索也算进去。硬改名，不读旧字段、不做别名回退——已持久化的 `sourcePolicy.researchEnabled`
  一律按未开启处理。
- 它**不放宽来源门禁**。关闭研究后如果仍需可验证来源，系统返回显式状态
  （`needs_human` + `loopStatusReason = research_disabled_source_unresolved`），
  既不隐式开启研究，也不会启用 semantic fallback。
- **显式手动调研不受 `webResearchEnabled` 约束**（那是操作员的主动指令），由 `researchPolicy.manualEnabled`
  （默认 `true`）单独控制，并遵守同一总预算。

### 预算、重试、取消与 fallback

- 一份研究 session 只有一个总 deadline：采集与综合共享它，子阶段不会各拿一份完整预算。
  可配置项：`sourcePolicy.researchBudgetMs`（建议型，默认 90 s）、`sourcePolicy.acquisitionBudgetMs`
  （采集，默认 10 min）、`sourcePolicy.researchSessionBudgetMs`（session 总预算，默认 12 min）、
  `sourcePolicy.synthesizeBudgetMs`（无 session deadline 时的综合兜底，默认 5 min）。
  综合阶段是真正写笔记的一步：它拿 session 剩余预算，不会被压成建议型研究的 90 s 短预算。
- 阶段预算与 session deadline 双重约束；任一命中即终止该阶段并请求取消。
- 来源获取（clone/fetch）**只在迭代推进路径执行，不在状态投影路径执行**，状态查询与正常迭代
  不会被获取流程拖住。单次尝试有超时上限，只有临时网络错误才会在剩余预算内有限退避；
  认证/权限/schema/来源策略错误不机械重试。
- 超时或取消会终止相关子进程并释放资源，不只是标记结束。
- 研究员判定「没有有效建议」是正常结束，不是协议失败，也不会通过重试去修。

### 材料交付状态

「通过价值筛选」不等于「已注入」。交付阶段可核验：

| 状态 | 含义 |
|---|---|
| `available` | 材料可用（已通过价值筛选），尚未被任何轮次选择 |
| `selected` | 已被某个轮次选择，等待提交 |
| `prepared` | 已进入该轮次冻结后的 prompt（审计件记录材料 identity + digest） |
| `submitted` | 执行端真实 run 已绑定该 material digest |
| `uncertain` | 提交结果不确定：先核对既有运行记录，不盲目再启动一轮 |
| `discarded` | 过期或不适用，保留原因，不静默丢失 |

preflight 阻止启动、资源门禁未通过或启动抛错时，**材料不会被提前永久消费**：它以 `uncertain`
状态保留，可再次提交。研究材料经不可信上下文边界（UNTRUSTED DATA + identity + digest）进入目标轮次
的 prompt，`goal` 只带可核验身份，不再拼裸文本；prompt 审计件与之一致。

### 「无有效建议」与「协议失败」的区别

- **无有效建议**（`no_material` / `transport_failure_only`）：研究正常结束，没有可注入材料。
  循环继续主候选路径，不重试研究。
- **协议失败**（`RESEARCH_RESULT_NOT_FOUND` / `RESEARCH_SCHEMA_MISMATCH` / `RESEARCH_RESULT_AMBIGUOUS` /
  `RESEARCH_RUN_MISMATCH`）：结果定位或分期 schema 校验失败。`RESEARCH_SOURCE_SELECTION_INVALID`
  作为粗粒度码保留兼容，细分原因在 `error.reasonCode` 与 `error.details` 中。

### 来源可见性

采集 prompt 里写明的**允许主机就是策略真正接受的主机**（默认仅 `github.com` / `gitlab.com`；
Mission 显式开启 `sourcePolicy.allowDiscoveredSources` 时才接受其它免凭据 HTTPS 主机）。
告诉研究员一个策略必然拒绝的主机，等于浪费整次采集。

采集阶段由**平台**提供 Source Registry 的只读清单（目录名，上限 40 条），研究员不必猜注册表里有什么，
也不必触碰 sandbox 之外的目录。sandbox 边界与 prompt 必须一致：授予了 Source Registry 就如实说明它是
只读参考根，未授予时保持"只有 workspace"的原文。放开整个文件系统不是解决可见性的方式。

### 规定了来源 vs 零来源

来源约束按 Mission 是否**预先声明了来源**分两种，不是按运行时解析出了什么：

- **规定了来源**（`mission.baseline.source` / `mission.upstream.baselineSource` /
  `mission.upstream.reference`）：不允许用语义来源顶替。拿不到可核验来源时系统停下并请求人工
  （`needs_human` + `loopStatusReason = baseline_source_unresolved`），不改成"以 Mission 描述为
  正确性判据"。选源与自动流转两条入口都会拒绝语义来源，直接调用也返回
  `BASELINE_MANDATED_SOURCE_NO_SUBSTITUTE`。
- **零来源**：允许在拿不到可核验来源时跳过权威要求，baseline 由 Mission 语义与材料化 Agent 生成。
  跳过必须可见：`resolution` 记为 `strategy: semantic_fallback`、`skippedAuthority: true` 并带原因，
  TUI 用独立的「已跳过权威来源（语义 baseline）」标记展示，与 `needs_human` 告警区分开。

语义 baseline 不含上游权威，**不能作为上游算子的证据**：它上面的正确性与性能结论只说明
"这版实现满足 Mission 描述"，不能当作上游算子的对照结果。判定只读 Mission 自身的声明，
不读运行时 `state.baseline.source`——后者可能正是解析出来的语义来源，用它做判据会自我印证。

### 结果定位规则

研究员正式结果只来自 `agent_message` 角色事件，且必须满足当前阶段声明的 schema：
裸 JSON、Markdown 围栏 JSON、带少量说明文字的 JSON 都能定位；正确结果之后出现的无关工具 JSON
不会覆盖它；存在多个互相冲突的候选时返回明确诊断而不是随意猜一个。
绝不从任意工具输出里捞取相似 JSON 冒充正式结果，也不取「最后一条能 parse 的事件」。
唯一允许的一次「仅修格式」是确定性的本地修复（剥围栏、剥说明文字），不重试搜索、不补造证据。

### 后续收益评估方法（尚未执行）

本次改造没有做同预算对照实验，也**不宣称在线研究已经提升优化效果**。后续建议在相同墙钟预算下比较：

- A：本地经验 + 已审查 Wiki，关闭在线 research；
- B：相同基础能力 + 按知识缺口触发的短预算 research。

比较指标用「最佳可靠结果、首个正确候选耗时、研究成本、无材料比例」，**不把笔记数量或注入数量
当作性能收益**。

## 快速启动

### 兼容 TUI（`tester:c500`，固定 C500 后端）

`npm run tester:c500` 是保留的 C500/C550 兼容 launcher：`tools/local-c500-tester/launcher.cjs`
在不指定后端时默认 `OPERATOR_TEST_BACKEND=local-c500`，语义未变。目标机先完成所选 Agent 的登录，
然后运行：

```bash
npm ci
npm run tester:c500
```

### 本地共享 NVIDIA GPU（`tester:local-gpu`，开发证据、不可发布）

同一条 launcher 路径也可以显式选到本地共享 NVIDIA GPU，不需要经过 E2E driver：

```bash
npm run tester:local-gpu          # TUI
npm run tester:local-gpu:doctor   # 机器可读预检（doctor --json）
```

后端选择可继承，等价写法是 `--backend local-shared-gpu` 或预先设置
`OPERATOR_TEST_BACKEND=local-shared-gpu`。启动前预检按所选后端判定：这条分支要求后端显式声明
`publishable=false`（未标记按失败处理），并要求一条厂商中立的 CUDA smoke 通过，但**不要求**
`mx-smi`、C550 软件栈或 C550 smoke。共享 GPU 结果始终不可发布。

Linux 目标机使用保留的 C500/C550 兼容脚本：

```bash
bash scripts/c500-test.sh verify
bash scripts/c500-test.sh doctor
bash scripts/c500-test.sh start
```

默认 Agent 是 Claude Code。显式切换到 Codex：

```bash
export OPERATOR_RUNTIME_MODE=codex-cli
npm run tester:c500
```

详细部署、环境检查、端口和 TUI 操作见
[`tools/local-c500-tester/README.md`](tools/local-c500-tester/README.md)。

### 当前共享 GPU 真实 E2E（PowerShell，已验证入口）

当前实际后端是本地共享 NVIDIA GPU。它的真实入口是共享 GPU E2E driver
（`scripts/e2e-shared-gpu-agent-iteration.mjs`）。显式选择 P1 已验收的 Claude 路径：

```powershell
$env:E2E_AGENT_RUNTIME = 'claude-code'
npm run e2e:shared-gpu-agent-iteration
```

它会启动已登录的 Claude Code 并消耗真实 Agent 会话，因此默认不进门禁。结果标记为
`source=local-shared-gpu`、`publishable=false`：这是真实的本地 correctness/benchmark 测量，
可用于本机开发判定，但**不能**作为真机发布证据。

### 无硬件体验

完整界面与状态机仿真，不调用模型、Python 或硬件：

```bash
npm run tester:c500:simulation
```

仿真结果始终是 `liveHardware=false`，不得作为真机发布验收证据。

### Web 开发客户端

`src/` 中现有 Web 界面是开发客户端，不是当前生产操作入口：

```powershell
npm install
npm run dev
```

- Web：`http://127.0.0.1:5173`
- Client Runtime：`http://127.0.0.1:4174`
- Mock Test Service：`http://127.0.0.1:4180`

后续 GUI 应继续调用 Production HTTP API，不得直接读取状态文件或复制 workflow。

## 状态查询与自动推进

`GET /api/state`、Mission 事件/SSE 和测试任务查询只读取快照，不再驱动流程。
Runtime 默认开启后台 tick，生产 TUI 的自动推进保持不变。确定性测试可设置
`OPERATOR_AUTO_TICK=0`，并通过 `POST /api/runtime/advance` 显式推进一次。该兼容开关也会
关闭自动 Candidate 动作，但显式推进仍负责恢复、投影和轮次结算。该入口与
后台 tick 共用应用服务和状态锁，不是第二套 workflow。

## Agent Runtime

| Runtime | 状态 | 用途与限制 |
|---|---|---|
| `claude-code` | 生产可用，TUI 默认 | Candidate、Research、Baseline Materializer、结构化事件和取消 |
| `codex-cli` | 生产可用，可选 | 复用本机 Codex 配置，通过 JSONL 投影运行过程 |
| `opencode-server` | 实验 | 当前缺少完整 Patch/Decision 动作桥，不满足生产验收 |
| `cli-file` | 兼容 | 只保留已验证的旧文件协议边界，不是新功能扩展目标 |
| `reference-fixture` | 仅测试 | 生成确定性参考数据，不能产生可发布证据 |

Operator Studio 不保存或注入 Agent Provider 的 API key、模型地址和登录凭据。认证与模型配置
由对应的本机 Agent CLI 管理。

## 执行后端

| 后端 | 是否真实执行 | Evidence | 用途 |
|---|---:|---|---|
| 本地共享 NVIDIA GPU runner（`local-shared-gpu`） | 是（真实 GPU 测量） | `source=local-shared-gpu`, `publishable=false` | 当前开发用的真实 Correctness、Benchmark；本地开发可用，不可发布 |
| CPU E2E runner | 是 | `source=cpu-e2e`, `liveHardware=false` | 开发机端到端流程验证 |
| C500/C550 local runner | 保留兼容/历史 | 按目标/版本/证据资格逐项判定 | 兼容旧状态与历史证据，不作为当前开发后端 |
| Hardware Mock | 否 | `liveHardware=false` | 真实 Agent + 可重复多轮工作流测试 |
| Full Simulation | 否 | `liveHardware=false` | TUI/API/状态机快速检查 |
| `test-service` Mock/remote adapter | 兼容路径 | 取决于适配器返回 | 旧 HTTP 测试服务契约与远端联调 |

通用异步测试工具、内容寻址执行包与可信准入、版本化开发经验已建立独立模块和契约测试；
共享 GPU MVP 已接入生产组合根，提交前会完成包组装、语法校验、准备和 admission，Runner
只读取已准备包目录。共享主机 GPU 结果是真实的本地开发测量（nonpublishable live
development evidence），可用于本机开发判定，但不能直接发布为真机经验。强隔离
环境与真实 Agent 多算子验收（provider 中立，验收须按 provider 分别成立）仍属于后续扩展，
当前范围和进展见 [通用算子 Goal](docs/development/GENERIC_OPERATOR_GOAL.md)。

## 核心模块

| 目录 | 职责 |
|---|---|
| `tools/local-c500-tester/` | Ink TUI、Production API Client、启动器和保留的 C500/C550 兼容环境预检 |
| `client-runtime/server/` | HTTP、SSE 和静态资源的薄适配层 |
| `client-runtime/application/` | 与传输无关的用例编排 |
| `client-runtime/` | Workflow、Agent、Workspace、Queue、Gate、Knowledge 和持久化边界 |
| `test-service/` | 旧 HTTP Operator Test Service 契约的 Mock/remote compatibility adapter |
| `test-fixtures/` | Reference Fixture 使用的隔离样例，不是产品数据源 |
| `src/` | Web 开发客户端；未来 GUI 可复用 Production API |
| `tests/` | 单元、契约、集成、鲁棒性和端到端测试 |
| `docs/development/` | 当前架构图、团队讲稿和开发约束 |

每个模块目录的 README 定义模块功能、输入、输出、不变量、副作用和公开接口。修改契约时必须
同步更新对应 README。

## 不可破坏的约束

- `client-runtime/fixed-operator-profiles.mjs` 是固定 Profile 和测试矩阵的唯一语义来源。
- Simulation evidence 不能变成可发布的真机 evidence。
- Candidate evidence 必须匹配实际应用到 Mission Workspace 的 Candidate。
- 固定 shape、dtype、correctness cases、benchmark profiles 和重试预算不得弱化。
- Agent 写入范围仅限当前 Mission Workspace。
- Operator tests 必须串行执行并原子持久化终态。
- 生产行为只能走客户端 -> Production API -> Client Runtime，不得建立第二套 workflow。
- 外部失败必须通过统一错误契约归一化。

## 数据目录

普通 Client Runtime 默认写入：

```text
.operator-studio-local/
  data/mock-db.json
  runtime/
```

保留的 C500/C550 兼容 TUI 默认写入：

```text
.local-c500-production/
  data/
  runtime/
  local-c500-tasks/
```

可通过 `OPERATOR_STORAGE_ROOT`、`OPERATOR_DATA_DIR`、`OPERATOR_RUNTIME_DIR` 或
`LOCAL_C500_TESTER_HOME` 覆盖。运行时目录不应提交到 Git。

## 验证

跨模块修改必须运行：

```bash
npm run verify:local-c500-release
```

无硬件改动还应运行：

```bash
npm run verify:non-hardware-robustness
```

CPU 流程测试：

```bash
npm run e2e:cpu-iteration        # Reference Fixture + 实际 CPU 执行
npm run e2e:cpu-agent-iteration  # 真实 Agent + 实际 CPU 执行，手动验收
```

Linux x86_64 兼容性验收（需在 Linux 主机执行；Windows 上会明确跳过 Linux 专属检查）：

```bash
npm run verify:linux-compatibility
```

该命令覆盖原生 Python 路径解析、tar/ZIP 执行包导入以及 POSIX 进程组在 leader
提前退出后的 descendant 回收；它不把 Linux 通过外推为真机发布证据。

真实 Agent E2E 会消耗真实 Agent 会话，因此不加入日常验证套件：`e2e:cpu-agent-iteration`
默认使用已登录的 Claude Code（`E2E_AGENT_RUNTIME=codex-cli` 可切到 Codex）；共享 GPU driver
`e2e:shared-gpu-agent-iteration` 走已验证的 Claude 路径时显式设置
`E2E_AGENT_RUNTIME=claude-code`（见「当前共享 GPU 真实 E2E」）。

## 开发文档

- [产品规格书](docs/原型文档.md)
- [CLI 系统对接需求模板](docs/CLI系统对接需求文档.md)
- [天数 Runner 操作手册（历史接口）](docs/天数Runner算子测试操作手册.md)
- [TUI 分支交接（2026-09-03 历史记录）](docs/development/handoffTUI.md)
- [开发文档入口](docs/development/README.md)
- [历史交接文档归档](docs/archive/README.md)
- [模块归属与功能索引](docs/development/MODULE_OWNERSHIP.md)
- [开发架构与依赖方向](docs/development/ARCHITECTURE.md)
- [Client Runtime 模块契约](client-runtime/README.md)
- [Application 编排模块契约](client-runtime/application/README.md)
- [Server 传输模块契约](client-runtime/server/README.md)
- [TUI 模块契约（C500/C550 兼容入口）](tools/local-c500-tester/README.md)
- [测试模块契约](tests/README.md)
- [当前模块与 Workflow 可视化](docs/development/operator-studio-module-workflow.html)
- [15 分钟团队讲稿](docs/development/operator-studio-team-briefing-15min.md)

C500 and Ascend910B development adapters now use the existing Production API and
queue. Start with [machine handoff](docs/development/ACCELERATOR_MACHINE_HANDOFF.md)
and its metadata-only preflight; actual device qualification and publication
remain separate. Historical C550 evidence/Profile contracts retain their identity.

The `scripts/c500-test.sh` start/doctor modes select the MACA C500 adapter. Its mock/simulation modes explicitly select the retained C550 compatibility entry; they do not qualify C500 hardware.
