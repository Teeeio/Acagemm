# Acagemm 可用性迭代 v1 — 实现与测试所有者

对应计划 `.dev_plan/Acagemm_Iteration_Plan_v1.md`。基线事实见同目录 `BASELINE.json`。
本文件只回答一件事：**每个待办落在哪个模块、由哪个测试管住、现在是什么状态**。

核查基线：`handoff/codex-job-supervisor-p1` @ `ce563f3e885992f9b759da451979e6151b54e160`。

---

## 1. 正式入口现状（P1-1 的前提）

```text
npm run tester:c500        （C550 兼容默认，语义未变）
npm run tester:local-gpu   （--backend local-shared-gpu）
  → tools/local-c500-tester/launcher.cjs   （后端可继承；未指定时仍是 local-c500）
  → tools/local-c500-tester/tui.mjs        （启动即 assertProductionPreflight）
  → client-runtime/local-server.mjs        （真正的 API 进程）
```

`client-runtime/start.mjs` 与 `client-runtime/dev.mjs` 是 Web 客户端，README 明确 `src/` 为开发客户端、
不是当前生产操作入口。

**结论（2026-09-21 更新）：正式入口现已可到达真实 NVIDIA 后端。** 上表第 22-24 行记录的「没有正式入口
能到达」已在 P1-1 修好，修法与两侧一致性要求见 §4。E2E driver 不再是唯一途径。

**但本机能力本身已被证明可行**：`e2e:shared-gpu-agent-iteration` 有 38 次真实运行记录，最近 8 次
全部 `status:'passed'` / `outcome:'full_success'`，设备为 RTX 3060、runtime 为 claude-code，最新一次
`modelSource:'observed'`；2026-09-21 04:12 那次 `EXIT=0`。全部 `publishable:false`（共享 GPU 开发证据）。
所以缺口在**入口**，不在能力——不要把这两件事混为一谈。

按计划 P1-1：**保留 `tester:c500` 作为历史 C500/C550 兼容命令，不把它改称通用**；新通用入口复用同一个
Application（`local-server.mjs` 及其后的 application 层），不另造流程。

---

## 2. 已存在、不要重建的能力

| 能力 | 所有者 | 证据 | 状态 |
|---|---|---|---|
| 统一研究策略（phase / 预算 / 默认关联网） | `client-runtime/research-policy.mjs` | `tests/research-policy-test.mjs` | 保留原样 |
| 运行故障识别与临时克隆残骸区分 | `client-runtime/source-registry-integrity.mjs`、`workspace-manager.mjs`、`agent-runtime.mjs` | `tests/source-registry-integrity-test.mjs` | 已修，回归保护 |
| 指定来源不可被语义来源顶替 | `client-runtime/mission-project-state.mjs`、`evidence-state.mjs` | `tests/research-policy-test.mjs` | 已修，回归保护 |
| 材料交付协议 available/selected/submitted | `client-runtime/iteration-loop.mjs:120-123`、`application/run-service.mjs:108` | — | 扩展它，不新建队列 |
| advisoryInstruction 注入 | `candidate-generation/prompt.mjs:61,96`、`agent-runtime.mjs:937` | `tests/prompt-audit-test.mjs` | 补安全消费/过期/归因，不重复加字符串 |
| 执行包领域（语言中立、内容寻址、独立验收） | `client-runtime/execution-package-contract.mjs`、`application/benchmark-package-preparation-service.mjs` | `tests/execution-package-*-test.mjs` | 不新建插件框架 |
| 统一决策所有者（采用 vs 发布分离，容忍未达标但更优的候选） | `client-runtime/accept-gate.mjs:323-342` | `tests/muxi-device-test.mjs`、accept-gate 系列 | **已满足 P1-7，不要重做** |
| 取消 / 释放屏障 / 恢复 | `client-runtime/agent-runtime.mjs` | `tests/agent-cancellation-liveness-test.mjs` 等 | 新并发只能在其内扩展 |
| 边界与工具说明一致性 | `client-runtime/agent-boundary.mjs:27-30,46` | `tests/agent-boundary-test.mjs` | **已满足 P1-3，不要重做** |

---

## 3. 批次 → 所有者 → 状态

| 批次 | 目标 | 实现所有者 | 测试所有者 | 状态 |
|---|---|---|---|---|
| P0 | 基线与故障目录 | — | — | **本文件与 `BASELINE.json`** |
| P1-1 | 正式入口能选到真实 NVIDIA 后端 | `tools/local-c500-tester/launcher.cjs`、`production-api.mjs`、`tui.mjs`、`client-runtime/local-server.mjs` | `tests/local-c500-launch-mode-test.mjs`、`tests/muxi-device-test.mjs`、`tests/local-c500-production-tui-test.mjs` | **已实现并已验证**（含 runtime 后端继承；C550 默认无回归） |
| P1-2 | 严格解析实现语言与实际 target，修 C550 泄漏 | `client-runtime/operator-language.mjs` | `tests/operator-language-test.mjs` | **已实现并已验证**（见 §4 F5） |
| P1-3 | Prompt 工具说明与运行 Provider 一致 | `client-runtime/agent-boundary.mjs`、`candidate-generation/prompt.mjs` | `tests/agent-boundary-test.mjs` | **已实现并已验证**（组合后的提示不再出现绝对化的 shell/apply_patch 禁令） |
| P1-1a | Materializer「暴露本地命令执行」定性 | `scripts/e2e-local-c500-cold-start.mjs` | 同上 | **already_done（D6，断言口径而非越界）** |
| P1-4 | 冻结语义/Oracle/验收与候选输入核对 | `candidate-generation/admission.mjs`、`accept-gate.mjs` | 语义快照系列测试 | **已实现并已验证**（见 §4 F12） |
| P1-5 | 首轮空 diff / 无候选但有 diff / 编译失败 / 正确性失败 / 无收益 / 取消恢复 | `candidate-generation/classification.mjs`（已备七类根因码）、`admission.mjs`、`operator-test-evidence.mjs`、`iteration-loop.mjs` | `tests/candidate-generation-test.mjs`、`tests/loop-test.mjs`、`tests/round-settlement-interleaving-test.mjs`、`tests/generic-runtime-safety-test.mjs` | **取消路径、等待期 deadline、无声明但有 diff 的分类方向已修**（见 §4 F9/F10）；**首轮无实现文件已修**（见 §4 F13） |
| P1-6 | required-existing 与 required-changed 的区分 | `fixed-operator-profiles.mjs`、`operator-language.mjs` | `tests/operator-language-test.mjs` | **已实现并已验证**（见 §4 F6） |
| P1-7 | 分离当前最佳 / 最终目标 / 发布资格 | `accept-gate.mjs`、`knowledge-state.mjs` | `tests/accept-gate-test.mjs`、`tests/knowledge-state-test.mjs` | **已实现并已验证**（含 §9 局部修正：保留轮次内改进不等于采纳或发布） |
| P1-8 | 中止/恢复不改同轮冻结输入 | `agent-runtime.mjs`、`application/*round-service.mjs`、`mission-project-state.mjs`、`iteration-loop.mjs` | `tests/agent-runtime-timeout-recovery-test.mjs`、`tests/round-feedback-integration-test.mjs` | **已核查完毕**（见 §4 F11）：冻结事实、研究材料、未知执行三项都已有实现与测试 |
| P2 | 快速必测前缀 + coverage manifest + experimentBrief + 重复 Diff 例外 | `fixed-operator-profiles.mjs`、`test-spec.mjs`、`accept-gate.mjs`、`correctness-coverage.mjs`、`experiment-brief.mjs`、`operator-test-evidence.mjs`、`candidate-generation/admission.mjs`、`tools/local-c500-runner.py`、`tools/local-shared-gpu-runner.py`、`tools/local-cpu-runner.py` | `tests/correctness-prefix-test.py`、`tests/experiment-brief-test.mjs`、`tests/accept-gate-test.mjs`、`tests/candidate-generation-test.mjs`、`tests/local-cpu-runner-test.mjs` | **item 1–9 全部完成**：item 1–8 已实现并有测试，item 9 已在本机真实 GPU 实测（见 §4bis） |
| P3 | 旁路快照在冻结边界注入 | `research-policy.mjs`、`iteration-loop.mjs`、`agent-boundary.mjs`、`claude-client.mjs`、`experience-contract.mjs` | `tests/injection-applicability-test.mjs`、`tests/claude-workflow-compat-test.mjs`、`tests/claude-runtime-test.mjs`、`tests/loop-test.mjs` | **1/2/3/5 已实现并已验证**（见 §4 F14）；4/6/7/8 已核查成立 |
| P4 | 统一适配接缝（去掉写死的 Python/NVIDIA） | `benchmark-package-preparation-service.mjs`、`execution-package-contract/store`、`target-capability-registry.mjs`、`local-shared-gpu-package-adapter.mjs` | `tests/package-port-test.mjs`、`tests/target-capability-test.mjs`、`tests/target-adapter-contract-test.mjs` | **1–5 全部完成**（见 §4 F7、F15、F16） |
| P5 | 目标机真实可用 | 待目标机资源 | — | 阻塞（无设备） |
| P6 | 双候选并行 | — | `tests/round-settlement-interleaving-test.mjs` 等 | **本批不做** |
| G-LOCAL-CORE | 本机十二个冻结 Mission 整批过闸 | `scripts/run-g-local-core-batch.mjs` | `tests/run-g-local-core-batch-test.mjs` | **本机两次整批运行均 `gateMet: true`**（见 §4ter） |
| §15.2-5 NVIDIA-NATIVE-COVERAGE | 真实自定义 kernel 链（元素级/归约/GEMM） | `.operator-studio-local/cuda-kernel-probe/native-coverage.py` | 同上（自带独立 torch 参考） | **已实测覆盖**（见 §4ter 与 `docs/development/NVIDIA_NATIVE_COVERAGE.md`；能力证据，不可发布） |

---

## 4. 首批待修（P1 顺序，只列必要项）

### F1 / F2 — 正式入口可达真实 NVIDIA 后端（P1-1）

**实现落点**

- `tools/local-c500-tester/launcher.cjs:41` — `OPERATOR_TEST_BACKEND: 'local-c500'` 为直接覆盖而非继承；
  同时 `delete OPERATOR_MUXI_DEVICE` / `OPERATOR_LOCAL_C500_COMMAND`。
- `tools/local-c500-tester/production-api.mjs:786-793` — 实机分支硬要求 `mx-smi`、C550 设备、
  C550 软件栈、C550 CUDA smoke。
- `tools/local-c500-tester/production-api.mjs:658,684,757` — Python 探测用 `process.env.PYTHON || 'python'`，
  未走 `resolvePythonExecutable`。
- `tools/local-c500-tester/tui.mjs:253` — 启动即调用上述预检。

**可复现失败判据**

1. `npm run tester:c500` 在本机无法启动到可运行状态（预检 4 项硬失败）。
2. `resolveLocalC500LaunchMode({})` 返回 `id:'real-c550'`，即无环境变量时默认就选实机 C550 分支。
3. 对 `local-server.mjs` 设 `OPERATOR_TEST_BACKEND=local-shared-gpu` 后，`backend.executionMode === 'shared-host-gpu'`
   `liveHardware === true` `publishable === false`，但预检仍按 C550 判失败。

**验收**

- 正式入口存在一条不经过 E2E driver 的路径能选到 `local-shared-gpu`，且预检对 NVIDIA 目标给出与其
  真实能力一致的结论（设备型号、torch/CUDA、是否可发布）。
- `tester:c500` 的 C550 语义不变：对真正的 C550 机器，原有硬判据一条都不放宽。
- 不得把共享 GPU 证据标为可发布（`publishable:false` 保持）。

**已完成（2026-09-21）**

实现后复核发现上表第 92 条判据描述的正是**未修完时**的状态：`production-api.mjs` 启动 client runtime 时
把 `OPERATOR_TEST_BACKEND` 硬写成 `'local-c500'`，所以 TUI 进程按 `local-shared-gpu` 起，runtime 子进程
却仍宣告 `kind:'local-c500'` / `device:'C550'` / `executionMode:'real-c550'` / `publishable:true`。TUI 启动
必过的 `assertProductionPreflight` 读的正是 runtime 的这份描述，因此当时预检仍会拒绝启动——只改 TUI 侧
的 launch mode 并不足以让入口可用。现在由 `expectedBackendKind` 单点决定该值，并由预检强制两侧一致：

- runtime 描述现在为 `kind:'local-shared-gpu'` / `device:'NVIDIA GPU'` / `executionMode:'shared-host-gpu'` /
  `publishable:false` / `bundledRunner:tools/local-shared-gpu-runner.py`；预检通过。
- 预检新增 `backend.kind !== 'local-shared-gpu'` 一条 fail-closed 判据，专门捕捉「TUI 与 runtime 不一致」。
- `compatibleRuntime` 增加 `testBackend.kind === expectedBackendKind`：旧实例后端种类不同时不再被当作
  可连接实例复用（否则 Mission 会跑在操作者没选的后端上，证据也会被标成那个后端）。
- 等待 runtime 就绪的轮询同样要求 kind 相符，并对共享 GPU 额外要求 `publishable === false`。

**验证方式（注意 `doctor` 不足以验证此项）**

`tui.mjs` 的 `doctor` 分支只调用 `runDoctor()`，**不调用 `assertProductionPreflight`**，因此
`npm run tester:local-gpu:doctor` 退出码 0 只说明 doctor 命令跑完，不说明 TUI 能启动。实际判据是探针
在 `OPERATOR_TEST_BACKEND=local-shared-gpu` 下调用 `runDoctor()` + `assertProductionPreflight()`：
共享 GPU 路径 `PREFLIGHT=PASS`；对照组（不设该变量）runtime 描述与预检失败原因与改动前逐字一致
（`mx-smi 不可用；未实际探测到目标 C550 设备；C550 Python 软件栈版本不匹配；C550 CUDA 运行时 smoke test 失败`）。

### F3 — 已定性并已修，不需要再做（原列为 P1 首项，已撤销）

`codex_materializer_<runId> exposed local command execution` 是 `scripts/e2e-local-c500-cold-start.mjs`
一条**陈旧断言**：它要求 `boundary.enforcement === 'local-shell-disabled'`，而 `8e6d711` 已把运行时实际
写出的标签改成更诚实的 `'workspace-sandbox-and-workflow-diff'`（shell 并未关掉，只是被沙箱限制写），
断言没跟着改，此后每次运行都在此处失败。`b5ca09e` 修好了断言，并删掉了「事件流里没有本地命令」这条
本就不成立的断言。**边界从未被突破**：该 materializer 以 `workspace-write` 运行、`boundary.roots` 仅
`['workspace']`、`additionalDirectories` 为空，且它确实会在沙箱内执行 python 校验产出——E2E 对这三项
仍然断言。时间线亦吻合：`b5ca09e` 为 `2026-09-21 06:32:35Z`，晚于出错的 materializer 运行（`03:50:41Z`），
且是 HEAD 的祖先。

### 观测缺口 — 只有两条成立（P1 的观测前提）

**修正 r2 的结论**：`loopStatus` / `loopStatusReason` **存在且取值具体**（
`baseline_materializer_failed` / `round_budget` / `mission_completed` / `source_root_modified`），
且确实流到界面与导出（`tui-state.mjs:456` 的 ACTION REQUIRED 横幅、`workflow-summary.mjs:320`、
`src/App.jsx:869` 的人话映射）。终态并非只能靠读散文。

真正成立的是：

1. **两次以 BLOCKED 收尾的运行（`11-40-48`、`01-39-48`）`loopStatus` 停在 `running`、
   `loopStatusReason` 为 `null`** —— 异常在记账之前抛出，于是每 tick 重来、终态永不写入。
   `01-39-48` 属此形态且已由 D2/`5fbf644` 修；`11-40-48`（Baseline materializer 结果校验失败）
   **归因已查（2026-09-21），不是缺分支**：
   - 该 run 的最后一次持久化是 `11:48:16.707Z` 的 `baseline.materializer_failed`，`mock-db.json` 的
     mtime 为 `11:48:16.713Z`（6 ms 后），此后进程再无写入。
   - 下一次 tick 会走 `baseline-orchestration-service.mjs:27` 的
     `materializerRecovery.recover()`；该函数在恢复预算耗尽时**已经**写入
     `loopStatus:'needs_human'` / `loopStatusReason:'baseline_materializer_failed'`
     （`baseline-materializer-recovery-service.mjs:7-10`），所以「永不写终态」不成立。
   - 真实原因是 E2E driver 自己的墙钟 deadline（`11:40:48` 起跑、约 7.5 分钟后收尾，汇总写的是
     「Cold-start workflow did not complete: 研究员整理笔记中」）把进程杀掉，failure 投影后的
     下一 tick 从未发生。**属环境/驱动超时，不是循环缺陷**；不动代码。
2. `workflowFailure` 全为 null、`failureRecords` 全为 `[]` —— 只有原因码，没有结构化失败记录
   （哪一轮 / 哪个候选 / 哪次运行 / 哪件证据）。
   **部分澄清（2026-09-21）**：候选侧其实有结构化记录——`operator-test-evidence.mjs:239`、`:492`
   与 `iteration-loop.mjs:1233` 都会写 `failureRecords`（含 candidateId / code / message / 时间）。
   `11-40-48` 的 `[]` 是**正确的**：那次失败发生在 baseline materializer 阶段，从未产生候选。
   仍然成立的缺口是：**非候选阶段**（baseline 来源、materializer、队列/后端）的失败只有
   `loopStatusReason` 一个原因码，身份信息只散在 `runtimeEvents` 里，没有同构的结构化记录。

所以 P1 要补的不是「加终态字段」，而是**保证异常路径也把终态写进去**，并给失败补结构化记录。

### F5 — 严格解析语言与 target，修 C550 泄漏（P1-2）— **已完成**

**修法**：`operator-language.mjs` 里未知语言不再静默落回 `adapters[0]`，而是显式解析为
`unknown` 适配器（空文件契约 + 拒绝候选）；投影层仍容忍历史记录（不抛错），严格拒绝只放在
**导入/创建**处。别名表只有这一份所有者，`mission-spec.mjs` 不再自带第二份拷贝——两份拷贝会让
API 刚规范化过的语言被 store 拒绝。triton 提示去掉 C550/MXMACA 字样（设备目标记在
`hardware`/`testMatrix`，语言适配器只说语言）；`mxmaca-cpp-extension` 自己的身份保留。

**一个关键的分裂（否则会大面积回归）**：「没声明语言」与「声明了但不认识」必须走不同分支。前者
（内部创建、历史记录）保持历史的 PyTorch 默认值——它没有做过选择，也就无所谓对错；后者才拒绝。
把 `undefined` 一律当未知会让每个省略 `implementation` 的旧调用方拿到空 allow-list，
把原本合法的候选全部拒掉。

**C550 内置 Profile 合同没有被放宽**：`tests/operator-language-test.mjs` 现在逐个断言每个内置
Profile 仍然要求改动后的 `run.py`。

**实现落点**：`client-runtime/operator-language.mjs:19`（triton 提示写死 C550/MXMACA）、`:45-50`
（未知 id 静默落回 `adapters[0]`）。

**可复现失败判据**：`normalizeOperatorLanguage('unknown').id === 'pytorch-python'`（现被
`tests/operator-language-test.mjs:15` 断言为契约）；triton 提示文本含 `C550` 与 `MXMACA`。

**约束**

- 旧指定 C550/MXMACA 的任务不能被破坏——`mxmaca-cpp-extension` 的语义保持。
- import 不是自定义 kernel 真执行证明：仅凭 `requiredContent` 正则不得宣称自定义 kernel 链成立。
- **严格解析的位置很关键**：只能放在**导入/创建**处，并且**投影层必须容忍历史值**、显式显示为
  「未知语言」而不是在加载时抛错。理由是本机状态里已存在被写入任意字符串的历史记录（非适配器取值），
  收紧投影会在打开旧 Mission 时直接失败。这会改变 `tests/operator-language-test.mjs:15` 的现有断言
  （该行目前把「未知 → pytorch」断言为契约），属收紧而非放宽。
- **已判定（r3）：是潜在缺陷，不是已经发生过的错误改写。** 实现语言与设备目标是两条独立轴——设备目标记在
  `hardware` / `testMatrix.environments`，`implementation` 记的是写代码用的语言。`mission-spec.mjs:39-50`
  的 `languageAliases` 只接受 8 个词条（python / pytorch / pytorch-python / triton / cuda / cuda-cpp /
  cuda-cpp-extension / mxmaca-cpp-extension），**没有 Iluvatar/Ascend/MUSA**，未知值在该处直接 400
  （`GENERIC_MISSION_LANGUAGE_UNSUPPORTED`），所以那些 Mission 的 `pytorch-python` 只能是请求方真的选了
  Python/PyTorch。跨 60+ 个持久化 Mission 逐个枚举 `implementation`，取值无一例外是 `pytorch-python`，
  没有任何 triton/cuda/mxmaca 记录，也没有任何由非适配器值改写而来的痕迹。
  （r2 曾据 `missions[3].upstream.implementation = "csrc/batch_decode.cu"` 声称「导入路径会写入任意字符串」——
  **该字段认错了**：那是「上游参考实现自称用了什么」的记录字段，不是 Mission 自身的 `implementation`。）
- **真正未验证的口子只剩一处**：`mission-spec` 这条入口严格，但 `mission-project-state.mjs:714` 的 store 级
  create 直接调 `normalizeOperatorLanguage(input.implementation)`，对未知 id 静默落回 `adapters[0]`。
  凡不经 `mission-spec` 直接调 store 的调用方都拿不到那条 400。**这是收紧点，不是已发生的改写。**

### F6 — wrapper 不应被迫每轮修改（P1-6）— **已完成**

**实现落点**：`client-runtime/operator-language.mjs` 的 `operatorLanguageChangedRequirement`
（`required-existing` 与 `required-changed` 分成两个字段）；`fixed-operator-profiles.mjs:127,197` 的合同。

**可复现失败判据**：合同 `requiredChangedFiles:['run.py']` 下，只改 kernel 文件的合法候选被判
`missing:['run.py']`。

**修法**：入口文件是 build/load 桥——它必须在每个完整候选工作区**存在**（`requiredWorkspaceFiles`），
但**改动**要求落在适配器指定的工作文件上。原生扩展语言因此允许「只改 `operator.cu`、不动 wrapper」
的合法候选通过。**内置 C550 Profile 合同逐条不变**（Profile 提供自己的合同，永远优先），
`tests/operator-language-test.mjs` 断言每个 Profile 仍拒绝未改动 `run.py` 的候选。

### F9 — 取消与等待期超时的正式路径（P1-5）— **已完成**

**取消**（`iteration-loop.mjs`）：一次运行被取消时，`completed`/`failed` 两个分类器都不匹配，
于是每 tick 都落到 `{action:'none'}`，**永远不写 `loopStatus`/`loopStatusReason`**——Mission 空转、
没有终态原因、界面上看不到任何解释。现在取消被显式分类为有限终态：
- 不重启该轮（取消是人的指令，自动续跑会覆盖它——`round-settlement-interleaving-test.mjs`
  原本就断言「已取消且已确认释放的 Round 不得被重新启动」，这条不变）；
- 不消耗候选生成预算（取消不是生成失败）；
- 写入 `loopStatus:'needs_human'` / `loopStatusReason:'candidate_generation_cancelled'` 并留下审计与事件，
  重复 tick 幂等（不重复公告）。
已产生候选的取消**不**走这条终态：那一轮还有证据要处理。

**等待期超时**（`operator-test-evidence.mjs` 的 `isInfrastructureTestFailure`）：队列等待阶段的
deadline（`phase:'operator-test.waiting'`）意味着任务从未提交到后端——没有跑过任何东西，也就没有
任何关于候选的观测。此前它被判为候选失败，于是「排队等太久」被记成代码错误、消耗一次修复预算，
模型被叫去改一个根本没执行过的实现。现在按基础设施失败处理（保留候选、等待重试）。
**执行阶段的 deadline 故意不在此列**：那时任务确实跑了并超出允许时间，是关于候选的真实观测。

**失败叙述**（同一处）：编译失败、runner 崩溃、执行超时都会计入一次 correctness 预算，但此前一律被
叙述成「correctness 未通过」。判据改成固定 runner 真正写下的阶段标记
（`phase:'correctness'` + `role:'candidate'`）；未跑到该阶段时叙述为「未得出 correctness 结论」并指向
编译/加载/执行/超时，不再冒充正确性结论。**预算不变**——这是叙述诚实化，不是策略放宽。

### F10 — 分类码不得描述相反方向的状态（P1 收尾）— **已完成**

`inspectCandidateDiff` 的观测分支（Agent 未声明候选、工作区却有真实 Diff、准入 `passed: true`）
此前把这个**已准入**的候选标成 `workspace_capture_gap`。该码在 `CONSTRAINTS.md` 的既定含义是
「声明了候选、但工作区没有真实 Diff，或声明文件与实际 Diff 不一致」——即「声明 ⊃ 观测」；观测分支
是「观测 ⊃ 声明」，方向恰好相反。后果不是数据丢失，而是**诊断说谎**：一个可用的候选带着「工作区
捕获失败」的标签流进 `loop.needs_human` 载荷与决策记录（`iteration-loop.mjs` 两个记录点）。

同一处还有第二个混用：该分支曾用 `structuredEditFailed` 把分类改写成 `tool_failed_patch_pending`
（一个空候选根因码，含义是「patch 回退仍待处理」）——但候选既非空、patch 也已在工作区里被观测到。
分类只回答「候选去哪了」，工具状态回答「怎么生成的」，两者不该互相覆盖。

现在观测分支恒为新增的第十个码 `workspace_observed_candidate`，工具状态仍由描述符的
`editToolStatus` 如实透传，准入结论不变（该分支的降级标记、语言契约、重复守卫、固定测试矩阵
与 Gate 全部不动）。声明分支的两个 `workspace_capture_gap` 保持原样——那里它说的是实话。

### F11 — 中止/恢复不改同轮冻结输入（P1-8）— **已核查，无需改动**

P1-8 是三条独立要求，逐条核查后的结论：

**冻结输入**（`mission-project-state.mjs` 的 `roundFacts` 写入点）：同一轮的 reset/重放**复用首次冻结的
来源事实**（深拷贝 `priorFacts`），只有投递目标跟随当前已准入 Round；归档条目保存首次写入内容且不与
运行态共用引用。读取侧 `selectRoundFactsForPrompt` 是 fail-closed 的：Mission、Project、Round 任一
绑定不符即返回 `null`，宁可没有事实也不泄漏旧事实。`tests/round-feedback-integration-test.mjs` 断言
「restored round facts must not be refreshed」直接覆盖这条。

**研究材料**（`iteration-loop.mjs` 的交付三阶段）：只有执行端真实 run 绑定到该 material digest 才算
`submitted`；启动抛错、结果不确定、同一轮已启动过，三种情况都**保留材料**并写下原因，不提前永久消费。
自动重投有上界（`MAX_INJECTION_ATTEMPTS`），用尽后停止自动重投但材料仍在、原因可见、人工仍可交付。

**未知执行**：分发前必须确认前一次运行的资源释放（`runtime-advance-service` 先 `releaseResources`
再决定是否推进；`guardMutation` 在未确认时抛 `MISSION_RESOURCE_RELEASE_PENDING`），
`generic-runtime-safety-test.mjs` 覆盖「未确认释放 ⇒ 不推进、不派发」。

**核查中澄清的一点**：每轮重试的**指令叙述**（如 correctness 重试提示）确实是按最新观测重建的。这不是
冻结输入——叙述本就该反映最新一次真实失败（否则会拿上一轮的原因去指导本轮修复）。冻结的是**契约**
（mission/operator/test matrix/baseline/Oracle/roundFacts），这部分在重试之间不变。故此项无需改动。

### F12 — 冻结语义与真实测试契约的核对（P1-4）— **已完成**

**问题**：`semantic.snapshot_binding` 的期望值原本取自持久化 binding 自身的 `testSpecDigest`——
等于拿 binding 核对 binding。只要状态与结果里的 binding 是同一个对象，任何在**另一个 testSpec** 下
提交的运行都会以「使用冻结语义快照」通过；而快照本身从不说出它期望的 testSpec 摘要。

**现状**：期望值改为从冻结快照自身的 `testSpec` 重算（`semanticTestSpecDigest()`，与 binding 创建同一
canonical hash，单点实现，不再是两份逻辑）。于是两种偏离都会失败：

- 快照声明了 testSpec，本次运行**没有绑定任何** testSpec ⇒ `SEMANTIC_TEST_SPEC_UNBOUND`；
- 运行绑定的 testSpec 与冻结快照**不一致** ⇒ `SEMANTIC_TEST_SPEC_MISMATCH`。

两者都落在同一条 `semantic.snapshot_binding` 规则上，并进入 `SEMANTIC_BINDING_FAILED` 决策理由。
原有「结果 binding ≠ 持久化 binding」的篡改检测保留——两者回答不同问题（中途换 binding / 提交时就不是
冻结契约）。

**未知不自动补假值**：两侧都没有 testSpec 时该规则仍通过（无可比对象不是失败），但 `actual` 明写
「快照未声明 testSpec：测试契约未核对，未补默认值」。Oracle/baseline digest 目前提交路径根本不写
（`benchmark-command.mjs` 只传 `testSpec`），所以 `actual` 如实标为「未绑定：未核对」，不把它当作已核对。

**验证**：`tests/accept-gate-semantic-extreme-test.mjs` 增加「契约分歧」「未绑定」「两侧都未声明」三类，
并断言通过路径的 `actual` 说明了核对范围；`tests/evidence-decision-test.mjs` 不变仍通过。

### F13 — 首轮工作区缺件不是候选根因（P1-5 收尾）— **已完成**

**问题**：同一份「必需文件」清单在三个地方各自为政——提示词用 adapter 默认值、准入校验用 `[]`、工作区
清单收集写死 `['run.py']`。后果有两层：通用 Mission（无固定 Profile 合同）被提示词要求「必须存在某文件」
却从不被强制；而首轮工作区（Baseline 物化结果）真的缺件时，失败被记成**候选生成**根因码，流进
`loop.needs_human` 与决策记录——描述了一个候选根本没做过的错。

**现状**：`operatorLanguageWorkspaceRequirement()` 成为唯一来源，提示词、清单收集、准入校验三处同源。
工作区缺件改判 `CANDIDATE_WORKSPACE_CONTRACT_UNMET`，带 `workspaceOwned: true` 与 `missingWorkspaceFiles`，
**不写 `classification`**（分类只回答「候选去哪了」）；重试策略不变，Agent 下一轮仍可创建该文件。

**验证**：`tests/operator-language-test.mjs`、`tests/candidate-generation-test.mjs` 增加正反例（工作区缺件
判工作区所有、候选自身不合契约仍判语言契约失败）；契约写入 `candidate-generation/CONSTRAINTS.md` 与模块 README。

### F14 — 旁路的写边界与阻塞（P3-2 / P3-3）— **已完成**

**问题（P3-2）**：提示词对研究员写着「You may write ONLY inside the research directory」，但这句话在
claude 侧没有任何强制点。advisory / synthesize / experience 三个阶段的 `readOnlyDirectories` 为空，
于是写工具留在工具面里、deny 规则为空——研究员既能写自己的调研目录，也能写**同级目录**里的候选
工作区、基线与 Source Registry。codex 侧由沙箱挡住了写，所以这个缺口只在一侧出现：典型的
「声明了边界、实际没人强制」。读侧两侧都没有边界（实测），因此本项只声称挡住写。

**现状**：`prepareAgentBoundary` 新增 `protectSiblings`，按**实际存在的同级目录**计算受保护集合
（不硬编码 `repository`/`baseline`/`sources` 这些今天的名字，布局改名不会让边界静默失效），并把这
份清单同时写进提示词与运行下发参数。claude 侧把它变成与被拒路径同形的 `Edit(<dir>/**)` 规则，
登记进运行记录的 `protectedDirectories` 与实际写出的 settings；对持有写工具的研究运行而言，这条
规则**就是**它的写边界，不是纵深防御。两条自相矛盾的处理都是显式的：同目录既授可写又列受保护 →
`CLAUDE_DIRECTORY_GRANT_CONFLICT`；规则会包含 workspace 自身（前缀匹配会把 agent 锁在门外）→
跳过并登记 `protectedDirectoriesSkipped: [{directory, reason: 'contains_workspace'}]`。codex 侧只
登记 `protectedEnforcement: 'sandbox-writable-roots'`，不把沙箱顺带挡住说成额外强制。

**问题（P3-3）**：停滞升级用 `synchronous: true` 启动研究，主线 `wait_research` 空等它。但停滞在
`phaseForTrigger` 里映射的是 `advisory`——短预算、无前置来源解析。同步等待是旧阶段映射的遗留：
真正需要等的是 `acquire`（它的结果是后续轮次的输入）。

**现状**：`synchronous = resolution.phase === 'acquire'`。建议型旁路（停滞、视野审视、经验）不再
阻塞主线；材料仍在轮次冻结边界注入，晚到的留给下一轮。

**验证**：`tests/claude-workflow-compat-test.mjs` 断言研究运行真的收到受保护清单（含 Mission
工作区与 Source Registry、不含调研目录，且提示词声明与下发一致）；`tests/claude-runtime-test.mjs`
断言规则形态、settings 与记录一致、冲突失败、祖先跳过被登记；`tests/loop-test.mjs` 断言停滞升级
不再同步等待。`tests/research-policy-test.mjs`、`tests/research-delivery-test.mjs`、
`tests/round-settlement-interleaving-test.mjs`、`tests/generic-runtime-safety-test.mjs` 无回归。

**残留（未修，已确认不影响本轮结论）**：`agent-commands.mjs` 的研究 apply 用 prepare 时的快照整体
替换 `state.researchAgent`；`POST /api/missions/:id/research` 的暂停拦截在 service 边界
（`research-service.mjs` 的 `guardMutation`）而不在命令内部，两个入口行为一致。

### F7 — 准备层不再写死语言与后端（P4-1/2）— 已完成

**原实现落点**：`benchmark-package-preparation-service.mjs:19` 的 `language: 'python'` /
`environmentId: 'local-shared-gpu'` 与两个入口文件名，改为由适配器提供。

**做法**：适配器模块导出两个冻结常量，**身份**与**接线**分开——
`SHARED_GPU_PACKAGE_ADAPTER`（`id`/`version`/`languages`，进 manifest、进 digest）与
`SHARED_GPU_PACKAGE_PORT`（`language`/`environmentId`/两个入口文件名/`checks`，只用于组装）。
合在一起会静默平移每个包的 digest，包括重启后仍在引用的已准备工件，所以不能合。

准备层的端口映射是**必需**输入，且**没有缺省值**：缺映射、映射属于另一个适配器、映射字段为空，
三者都在组合期失败（`PACKAGE_PORT_MISSING` / `PACKAGE_PORT_MISMATCH` / `PACKAGE_PORT_INVALID`）。
有了缺省值，「兼容」就等于回落到 Python，而那正是这一层要拆掉的东西。

**验证**：`tests/package-port-test.mjs` 用同一个冻结 factory 驱动**真实**包存储，跑通两套完全不同的
端口映射（冻结的 shared-GPU 与一套合成的非 Python：不同语言、不同环境、不同入口文件名），并断言
端口映射不进适配器身份、不进 digest；只读样例包也被真正组装一次。四个站点逐一反向验证过：把任一
字段改回写死值，该套件都失败。

**验收**：NVIDIA 旧生产路径回归通过（`tests/queue-prepared-binding-test.mjs` 原有断言未改口径）；
准备层源码里不再出现任何厂商/语言字面量；不存在写死厂商的通用提示。

### F15 — Ascend/MUSA 以同一契约登记为未验证能力（P4-3）— 已完成

**做法**：新增 `client-runtime/target-capability-registry.mjs`，是「这个后端能不能在这台机器上真跑」
的唯一声明点。`local-shared-gpu` 登记为 `verified`；`ascend-npu` 与 `musa-mtt` 登记为 `unverified`，
`adapterId` 为 `null`（没有实现就没有身份，编一个会让人以为已经有实现）。

关键性质是 `available` 是**派生值**（`verification === 'verified'`），不是可声明字段——写成字段就会
有人手滑标成 `true`；派生出来，未验证能力不可能返回虚假的 `available`。

**强制点**：环境解析器（把 id 变成可信环境的唯一入口，也是包组装/预检/准入的共同上游）在探测前
查登记表。已登记但未验证 → `PACKAGE_ENVIRONMENT_UNVERIFIED`，带 `capabilityId`/`verification`/`reason`，
**且不启动任何运行时探测**。刻意不叫 `PACKAGE_ENVIRONMENT_UNKNOWN`：混在一起会让人以为是「名字写错」，
于是换个名字再试，最后可能落到别的能力上——用 NVIDIA 冒充 Ascend 记录比直接失败坏得多。

**验证**：`tests/target-capability-test.mjs` 断言派生值、未验证能力永不 available、解析器拒绝且
探测次数为 0、包存储在 assemble 阶段就拒绝。

### F16 — 统一的无目标硬件契约套件（P4-4/5）— 已完成

**做法**：`tests/target-adapter-contract-test.mjs` 经**真实** `createOperatorTestTool` 与**真实**
`assertAdmissionBinding` 覆盖五类场景：目标错配、适配器/验证器版本漂移、提交不明（回执不可用或
超时 → `executionUncertain: true` 且不重发，按冻结请求身份对账）、取消无回执（只到
`cancel_requested`、或 `confirmed: false`，都不是已释放设备）、坏证据（调用方自带的
preparedArtifactDigest 被可信准入覆盖、target 与准入不一致、已准备工件失效）。

此前**没有任何断言测试**的两处强制点就在这里：`operator-test-tool.mjs` 的
`TEST_BACKEND_TARGET_UNSUPPORTED`（提交前的目标/适配器复核）与 `TEST_BACKEND_RESULT_INVALID` 的
`executionUncertain` 路径。两处都反向验证过。

**配套只读资料**：`docs/development/adapter-onboarding/`（新后端的接入说明 + 最小样例包 +
来源/许可/引用版本表）。样例包是只读参考而非运行时输入，且被 `package-port-test` 真正组装一次，
不会悄悄烂掉。写这份资料的目的是让人和模型**引用**它，而不是把整仓资料塞进每一轮 prompt。

**残留**：本地经验/Wiki 的通道选择未动；P5 仍需真实目标机才能把任何 `unverified` 升级。

### F8 — 克隆超时重试（本批不动）

单次 180s，放开即三倍墙钟。属成本决定，等用户点头；本批只保留已修好的失败原因可读性。

---

## 4bis. P2 设计（快速必测前缀 + coverage manifest + experimentBrief）

**既有事实（先查后设计，避免重复造）**：case 列表由**可信侧**拥有——`_run_correctness` 用
`_named_cases(oracle, ...)`，即冻结 oracle（`oracle.py`，固定基线的 run.py）的 `get_test_cases()`
顺序，不是候选自报顺序；`len(generated) != count` 直接抛错。固定 Profile 的 case 名就是
`fixed-operator-profiles.mjs` 里 `dtypeCases` 展开出的 `${id}-${dtype}`（例如 `mqa_s1-bfloat16`），
共 24 个，顺序即 profile 声明顺序。runner 已经在**首个失败 case 处 early-return**，并且
`total` 始终是请求数、`executedCases/passedCases/failedCase/caseResults` 记录的就是这个前缀。

**所以缺的不是「终止」，而是三件事**：前缀顺序的确定性来源、对「覆盖 = 原合同」的显式声明、
以及全量通过后的覆盖率强制。

**协议（不改 `checks`，不新增采纳入口）**：
- 前缀由**冻结侧**声明：`testSpec.correctness.prefix`（固定 Profile 写在
  `fixedOperatorTestMatrix` 里，名字取自冻结 case 名）。它是**重排**不是筛选：前缀 case 先跑，
  其余仍按 oracle 顺序全跑。前缀为空/缺省/开关关闭 ⇒ 顺序与今天完全一致。
- runner 侧：若 `prefix` 非空，先在 oracle 列表中定位这些名字（缺失 ⇒ 类型化失败
  `OPERATOR_PREFIX_CASE_MISSING`，`role: 'oracle'`——这是可信侧没提供冻结 case，不是候选失败，
  不消耗修复预算），然后按 `前缀 + 其余` 执行；首个失败即返回，并带上 coverage manifest。
- coverage manifest（每个终态 correctness 记录都有）：
  `{schemaVersion, requiredCases, plannedCases, executedCases, passedCases, skippedCases,
  skippedReason: 'prefix_failed'|'suffix_failed'|null, prefix: {size, source, passed}, complete}`。
  `complete === true` 仅当全部必需 case 都执行且通过——**覆盖对着合同算，不是对着跑过的集合算**。
- 门禁：通过路径新增两条（强化，不放宽）——`coverage.complete === true`，且声明了
  `executedCases` 时必须 `executedCases === total`。既有的 `total >= expectedCases` 地板不动。
- 开关与回滚：`OPERATOR_TEST_PRETEST=0`（客户端配置）+ `testSpec.correctness.prefix` 缺省
  ⇒ 老顺序、全量正确性、判据不变。runner 对缺省 `prefix` 天然回落到老顺序。
- **实现修正（开关在 runner 侧，不在客户端）**：开关读的是 `OPERATOR_TEST_PRETEST`，由
  `tools/local-c500-runner.py` 自己解析。放在客户端会改变冻结 `testSpec` 的摘要，而该摘要绑定
  语义快照与包验收摘要——同一个 Mission 会因为部署环境不同而产出不同的 digest。runner 侧解析
  则 digest 不动，开关只影响执行顺序。未知取值是配置错误（`OPERATOR_PRETEST_CONFIG_INVALID`），
  不是静默降级。关闭时 manifest 记 `prefix.source: 'disabled'`，缺省/为空记 `'none'`。
- CPU runner（`tools/local-cpu-runner.py`）同样写 manifest（它先跑完全部 case 再判定，所以失败
  不等于跳过），但它**不实现前缀重排**，声明了前缀时记 `prefix.source: 'not_evaluated'`。
- **实际选定的前缀**（每个固定 Profile 两条及以下，`fixed-operator-profiles.mjs`）：取最便宜且
  互不重复的组，dtype 优先 bfloat16（单位成本下最敏感），语义分支优先于规模。前缀只缩短
  *time-to-failure*：通过路径仍然全量跑满。
- **实现修正（manifest 是共享契约）**：Python 侧权威写入者是 `tools/local-c500-runner.py`，
  JS 侧读取与构造集中在 `client-runtime/correctness-coverage.mjs`（`coverageIsComplete` 是门禁
  规则本身）。脚本化/夹具结果也必须带 manifest，否则「真实运行必须证明覆盖、脚本结果不需要」
  就成了一条谁都能走的旁路。脚本证据的可信度仍由它自己的 `simulated`/`source` 承担，不由缺失
  的字段承担。
- experimentBrief（最小）：失败快照上记录
  `{stage, failedCase, suspectedCause, nextAction, coverage}`，`stage` 取自固定 runner 的
  `failure.phase`，`nextAction` 依 `isInfrastructureTestFailure` 分流（infra ⇒ 保留候选重测；
  候选失败 ⇒ 修该 case）。旧记录无 brief、无 coverage 时按既有一致性处理，不追溯伪造。
  落在两处：候选被判定失败时写进 `failureRecords[0].experimentBrief`，两种失败分支都写进
  `benchmark.experimentBrief`（infra 失败不写 failureRecord，但仍要能说明下一轮该做什么）。
  词表（`nextAction` 取值、schema id）在叶子模块 `experiment-brief.mjs`，生产端与消费端共用。
- **重复 Diff 拒绝的例外（P2 item 7）**：同一个 Diff 仍然不许再买一个硬件测量序号——**前提是
  它已经产生了对候选的观测**。环境杀掉的尝试没有观测，重测同一工件是同一实验的续跑，不是第二个
  实验。放行条件三者同时成立：该 digest 至少有一次前序尝试、每一次前序尝试的 brief 都是
  `retest_same_candidate`、前序次数 < 上界（`MAX_UNOBSERVED_RETESTS = 2`）。缺 brief 的旧轮次
  不算「无观测」，否则每个历史轮次都会重新开放自己的 digest。放行时仍分配新的测量序号。
  脚本化 MLA 场景的 `LOCAL_C500_SCENARIO_RUN_PY_REPEATED` 不动：该场景在进程内伪造结果，没有
  runner 可失败，重复拒绝挡的不是基础设施抖动。

**验收（P2）**：通过 / 前缀失败 / 后缀失败 / 超时 / 外部 OOM / 缺标签 / 极小测试集都有测试；
被采纳候选的必需集合完整（`complete === true` 且 `executedCases === total`）；预测试是否节约设备时间
以真实 GPU 实测记录，未实测不宣称。

**覆盖情况（诚实版）**：`tests/correctness-prefix-test.py`（15 例，硬件无关）覆盖通过 / 前缀失败 /
后缀失败 / 缺标签 / 极小测试集 / 前缀覆盖全集 / 重复前缀名 / 无前缀回落 / not_run 终态 /
共享 GPU 预检终态 / 开关关闭 / 开关关闭仍全量通过 / 开关取值非法。
`tests/experiment-brief-test.mjs` 覆盖 stage、失败 case、suspectedCause、nextAction 分流与投影。
`tests/accept-gate-test.mjs` 末尾新增 7 个反例，锁住「total 达标但实际只跑了 6 个」不再算通过。
**超时与外部 OOM 没有被专门新增的用例覆盖**：它们走的是既有的 `*_failed_result` / `not_run`
路径（`tests/shared-gpu-failure-result-test.py` 与 `tests/local-c500-runner-contract-test.py` 已覆盖），
本轮只保证这些终态现在也带 coverage，没有为它们单独伪造 OOM/超时场景。

### item 9：预测试的设备时间节省，真实 GPU 实测（2026-09-21）

在本机真实后端上实测，不是模拟：`flash-mla-decode-triton-v01` 的**真实 24 个 correctness
case 与真实声明前缀**（`mla_s2-bfloat16`、`mla_norope-bfloat16`、`mla_sq4-bfloat16`，自然序位置
6 / 9 / 12），oracle 由 `buildFixedOperatorBaselineRunPy` 生成，逐次调用真实
`tools/local-shared-gpu-runner.py`（结果自带 `liveHardware: true`、`publishable: false`：
NVIDIA GeForce RTX 3060 Laptop GPU、驱动 551.78、torch 2.6.0+cu124、sm86）。每种配置 3 轮，
轮间交替顺序以抵消「空闲后首跑」偏置。候选由同一 baseline 追加一个只改单个 case 输出的注入缺陷
构成——缺陷是注入的，因此这些数字只支撑**时长**结论，不支撑「真实缺陷分布」。

| 配置（同一缺陷、同一 Profile） | 执行 case | correctness 阶段中位数 | 该配置执行的 case 工作量 |
|---|---|---|---|
| 缺陷落**在**前缀内 · 预测试开 | 3 | 499 ms | 3.2 ms |
| 缺陷落**在**前缀内 · 预测试关 | 12 | 560 ms | 10.3 ms |
| 缺陷落在前缀**外**（末位 case）· 开 | 24 | 620 ms | 25.9 ms |
| 缺陷落在前缀**外** · 关 | 24 | 621 ms | 25.9 ms |
| 通过路径 · 开 | 24 | 617 ms | 25.9 ms |
| 通过路径 · 关 | 24 | 600 ms | 25.9 ms |

结论（只到这为止）：预测试确实省设备时间，但**只在该轮被拒且缺陷落在前缀里时**才有收益；
缺陷在前缀之外时一分不省（620 vs 621 ms），通过路径开销相同（617 vs 600 ms，噪声内）——
即重排语义在真实硬件上成立。幅度上，本机这个 Profile 的 24 个 case 总工作量只有 25.9 ms
（单 case 0.45–2.9 ms），所以省下的是 3.2/10.3 ms 的 case 工作，阶段时长上体现为 499 vs 560 ms
（约 11%），而整轮进程墙钟只从 4490 ms 降到 4412 ms（约 1.7%）——因为一次 correctness 阶段
的 ~0.5 s 里绝大多数是固定开销（解释器与模块加载、CUDA 上下文预热），而通过轮次还要跑
benchmark（本机约 11.5 s）。**不外推**：不在本机之外宣称任何比例，也不宣称 case 成本占主导的
器件上有同样幅度。

原始记录（本机，非仓库内容）：`.operator-studio-local/pretest-device-time/record.json`
（每轮 `durationMs`、`executedCases`、`deviceWorkMs`、`skippedReason`、设备身份），
逐轮原始结果在 `runs/<配置>/round-N/result.json`。复测命令：
`.gpu-venv/Scripts/python.exe .operator-studio-local/pretest-device-time/probe.py`
（先 `node .operator-studio-local/pretest-device-time/prepare.mjs` 重新物化 Profile）。
该探针依赖本机 GPU 与 `.gpu-venv`，因此**不进**发布门禁；`tests/correctness-prefix-test.py`
仍是硬件无关的权威断言。

---

## 4ter. G-LOCAL-CORE 与 §15.2-5 覆盖（2026-09-22）

两条结论都是**分类器级/能力级**的，不是可发布证据。

**G-LOCAL-CORE（§15.2 整批过闸）**：本机真实 NVIDIA 后端上跑完整十二个冻结 Mission，
两次独立整批运行均 `gateMet: true`——每个 Mission 都有可解释终态、都确认释放资源、都落定
全对的新候选，六个算子家族全覆盖，`unmet` 为空、无 `headroomViolations`。两次之间只有
`normalization@64x256` 一个 Mission 的判定不同（`retained_no_gain` → `delivered`），属候选侧
方差，不是读数不稳。读数按 §9 的测量契约在评分前先收敛（连续两次收敛一致，上限 8；实测
2–5 次即收敛）。**边界**：两次整批只是本机 smoke 级样本，不是 N=20 稳定性主张，共享 GPU
证据仍不可发布。命令与产物见 `scripts/run-g-local-core-batch.md`。

**§15.2-5 NVIDIA-NATIVE-COVERAGE**：三个家族的手写 CUDA kernel（元素级 `x*y+x`、double 累加
＋`atomicAdd(double)` 的块内归约、32×32 共享内存分块 GEMM）全部编译、加载、在 RTX 3060
Laptop 上真执行，且对独立 torch 参考数值正确（归约族与 torch 的 double 和逐位相等）。首跑把
归约族报成 incorrect（5.7e-06），复核后确认是探针把返回的 Python float 用默认 float32 包回
所致，改的是比较口径、没有为通过而放宽容差。**边界**：不产生候选、不进任何 Gate、不可发布、
不含性能结论；`G-TARGET` 仍须在 Ascend/MUSA 上关闭 ABI 与自定义编译覆盖。Triton 仍缺席。
诊断与一条命令的复现方式见 `docs/development/NVIDIA_NATIVE_COVERAGE.md`。

## 4quater. 让「声明」与「强制」对齐（2026-09-22）

§4ter 证明的是**能力**：这台机器真的能编、能跑手写 CUDA kernel。但能力证据本身不会让产品路径
变得可用——`cuda-cpp-extension` 在适配表里是一等语言，Agent 被明确告知去写 `operator.cu`，
而三台已登记的后端**全都只声明 `languages: ['python']`**，唯一能发现这处不符的函数
（`capabilitySupportsLanguage`）在生产里**没有任何调用点**。这是本项目的高发缺陷类别：声明、
日志或测试断言说得比代码强制点更多。本轮把这个差补上，两步：

1. **构建环境**。运行器现在自举：`TMP`/`TEMP` 指向仓外 ASCII 目录（默认
   `%SystemDrive%\acagemm-build-tmp`，可用 `OPERATOR_GPU_BUILD_TMP` 覆盖），并在解释器启动前
   设 `PYTHONUTF8=1`，两者都是 native 构建的硬前提。放在运行器而不是 Node 派生处，是因为
   Windows job-object 那条派生分支不接受 env 参数，而生产走的正是那条。自举失败**照常继续**，
   不把便利变成新的失败模式。
2. **语言准入**。准备路径在 Mission 被接受之前问一句「这个后端支持这个 Mission 的实现语言吗」，
   不支持即以 `PACKAGE_LANGUAGE_UNSUPPORTED` 干净拒绝。词汇表是**实现语言**（适配器 id），
   不是包的语言；判据是登记表，且只对已登记且已验证的后端生效，未登记的环境仍由环境解析器负责。

连带的两处更正：登记表 `local-shared-gpu` 的覆盖集合改为 `['pytorch-python', 'cuda-cpp-extension']`
（Triton 与 mxmaca **不在**其中——`.gpu-venv` 里没有 triton，运行器也没有 Triton 代码路径，与
§4ter 的「Triton 仍缺席」一致）；未验证能力的 `languages` 改为空数组，没有实现就覆盖不了任何语言。
`capabilitySupportsLanguage` 现在也要求 `available`——「支持这个语言」必须蕴含「这台机器真能跑」。

**仍未验证的部分**：本机确实跑通了自定义 kernel 链，但**没有**任何 Mission 以
`cuda-cpp-extension` 走完过一轮完整迭代。准入与构建环境现在是通的，端到端收益尚未验证。
另有一个成本事实：一次冷启动 `load()` 构建实测约 **64–66 秒**（四次测量），而运行器默认
deadline 是 **120 秒**——可行，但单轮占用过半预算，比 PyTorch 候选（约 12 秒）慢约 6 倍。

## 4quinquies. 批次结算的身份判据（2026-09-22）

§4quater 的两步做完后，用两个冻结 Mission 的子集跑了一次真实生产路径，确认既有路径行为没变。
跑出来的是另一件事：`affine@32x256` 正常走完（候选被采纳、队列释放），但整批在汇总时以
`Summary entry belongs to another Mission` 中止，第二个 Mission 根本没被派发。

原因是批次工具把两个**不同的 id 命名空间**当成了同一个。批次侧 `mission.id` 是集合内的
`family@spec`（`affine@32x256`），它才是「这份 summary 属于哪个 Mission」的绑定；而
`localCore.missionId` 是运行时现铸的平台 Mission id（`MIS_…`），批次计划不可能事先知道。
两者直接比相等，就拒绝了**每一份**真实 summary——本机保留下来的 14 份（两次整批 + 本次）全部
带着 `MIS_…`，无一例外。之所以没被测试挡住，是因为 fixture 把 `localCore.missionId` 填成了
family id，正好满足那条断言：又是「fixture 与真实产出不一致」这一类。

改法：身份绑定继续由 `families`/`family` 负责，`localCore.missionId` 只查形状（存在且非空白）；
fixture 改为填平台风格的 id，并补两条用例——属于别的 Mission 的 summary 必须被拒且什么都不结算，
空白平台 id 必须被拒。

## 4sexies. 「构建环境已通」是假的（2026-09-22）

§4quater 第 1 步说构建环境已经自举完成。接上准入后用一个 `cuda-cpp-extension` Mission 走真实
生产路径，结果 `full_success`、4/4 正确性用例、基准还比 baseline 快——**而一个 kernel 都没有跑**。

真实原因是第四个前提，也是唯一真正卡住的那个：**torch 只在 `PATH` 上找 `ninja`**
（`verify_ninja_availability` 直接跑 `ninja --version`），而生产是用绝对路径拉起
`.gpu-venv\Scripts\python.exe` 的——一个从未 activate 过的 venv。于是 `ninja.exe` 虽然就躺在
`python.exe` 旁边，却永远看不见，构建停在写 `build.ninja` **之前**，报
`RuntimeError: Ninja is required to load C++ extensions`。

这条与前三条不同：它**不是**本机中文区域/非 ASCII 路径的怪癖，任何把 ninja 只装进 venv 的机器
都一样；而且它是唯一能被候选自己藏起来的一条——候选把 `load()` 包在
`try: ... except Exception: _EXT = None` 里退回纯 PyTorch，正确性和计时便全都照过。

暴露它的不是判决，是**文件系统**：候选留下的两个扩展目录
（`…\torch_extensions\…\affine_relu_ext_c02`、`…\operator_studio_affine_relu`）里**一个文件都没有**
——正是 `verify_ninja_availability()` 在写 `build.ninja` 之前抛出的签名。随后同一份未加保护的
构建，唯一变量是 `PATH` 里有没有 `Scripts`，就编出了
`nvcc … operator.cu → operator.cuda.o → affine_relu_ext_probe.pyd`（冷启动 64 秒），并经**真实
运行器入口**复现。

修法：运行器新增 `_ensure_toolchain_path()`，把解释器自身所在目录放到 `PATH` 最前面（已在则不动，
不改变 operator 自己 activate 过的顺序），在自举**之前**调用——自举复制的是当前 `os.environ`。
`tests/shared-gpu-build-env-test.py` 从 12 条增到 17 条；两个门禁都跑这条测试（non-hardware 49、
release 162）。

**修完之后重跑了同一条诊断**（同一个 `affine` Mission、同一个语言；启动方式是默认的 `runtime`
而不是上一次的 `production-entry`——运行器那条路两者完全相同，但这一处差异不假装不存在）。这次
`full_success` 背后是真的 kernel：候选自己的 `build_directory` 里躺着 `build.ninja`(13:53:37) →
`operator.cuda.o` → `affine_relu_ext.pyd`(13:54:48)，冷启动 **71 秒**；未加保护重放它的 `load()`
返回真模块；它的融合 kernel 实测 **5.12 µs** p50，同一进程里候选自带的纯 PyTorch 回退是
**14.34 µs**，两者正确性完全一样（对 torch 参考 9.5e-07）。该候选在评定里读 4.096 µs，同一轮里
走回退的那个候选读 10.24 µs——两次判决确实在量不同的东西，**而只有产物能说清是哪一次**。

同一轮还暴露了一个候选侧（不是运行器侧）的同类失败：另一个候选传了一个自己从未创建的
`build_directory`，torch 的 `file_baton` 会在建目录之前 `O_CREAT|O_EXCL` 打开
`<build_directory>/lock`，于是 `load()` 立刻 `FileNotFoundError`。它被同一个 `except Exception`
吞掉，读出「1.49 倍加速」，同样一个 kernel 都没跑。

**这轮最该记住的一条**：通过的判决不是「什么真的跑了」的证据。正确性与计时无法区分「kernel 跑了」
和「kernel 根本没编出来」——两者正确性一模一样，速度差 2.8 倍却都自称「更快」。语言契约只检查
diff 碰到了 `operator.cu`，检查的是错的东西。未验证的部分见 §5。

---

## 4septies. 编译要求落在测试队列（2026-09-22）

§4sexies 把环境修通了，但**没有人问过编译有没有发生**。两侧各自的检查都成立：生成侧的语言契约只
对入口文本做模式匹配（它自己把答案标成 `contentEvidence: 'pattern_only'`），执行侧只读正确性和计时，
而纯 PyTorch 回退在这两项上不比真 kernel 差。所以强制点属于**测试队列**，不属于算子生成；具体落在
运行器里——候选的 `run.py` 是在运行器自己的进程内被 exec 的，编译就发生在那里，别处看不见。

判据不再新增参数：适配器声明 `sourceExtensions: ['.cu', '.cpp']` 并要求工作区里有 `operator.cu`，
准备阶段又把 `implementationFiles` 原样写进任务目录，所以「任务目录里有原生源文件」等价于「这个候选
应当被编译」。任务负载是冻结且按摘要逐字比对的，不往里加字段。

两条证据取并集，缺一不满足：

| 证据 | 覆盖 |
| --- | --- |
| 一次 `torch.utils.cpp_extension.load` / `load_inline` 返回了背后有真实 `.pyd`/`.so`/`.dll` 的模块 | 常规路线，**含命中 torch 缓存、不再写盘的那次** |
| 任务目录下出现了 mtime 落在本次运行内的编译产物 | 不经 torch 的构建路线（适配器允许 `CMakeLists.txt`） |

只看文件会误判缓存命中，只看 `load` 会漏掉非 torch 路线；旧文件一律不算，所以陈旧产物顶替不了本次
编译。两条都不成立、而结果本身没有失败时，改判 `status=failed` + `OPERATOR_NATIVE_BUILD_MISSING`
（`phase=build`、`role=candidate`）；观察本身**始终**记进 `nativeBuild`，成功的运行也记，这样证据链
回答的是「编了什么」而不只是「过了」。守卫写的是「不是已 failed」而不是「是 completed」——成功状态
是基础运行器的 `completed`，而 `passed` 是 correctness 子记录的状态。

**判据是靠重放保留的真实候选定下来的，不是靠单元用例。** 把 2026-09-22 那两个候选（一个是真
kernel，一个吞掉 `FileNotFoundError` 退回纯 PyTorch）复制一份、喂给完整运行器，两个方向都验到了：
真 kernel 那个 `completed` + `satisfied: true`（`load` 记到返回自身 `.build` 里的 `.pyd`）；退回那个
`status: failed` + `OPERATOR_NATIVE_BUILD_MISSING` + `build`/`candidate`，被吞掉的异常原样留在记录里。

这次重放同时抓出了检查自己的缺陷：最初守卫写的是 `status === "passed"`，于是**永不触发**——正是它
要防的那类缺陷。所以用例现在改成对生产者真正写的字面值断言，而不是我假设的那个。

**生产链路上的实测（2026-09-23）。** 重放之外，把一个 `E2E_GPU_IMPLEMENTATION=cuda-cpp-extension`
的 `affine` Mission 走真实生产路径跑了两遍，涉及的候选**全部**拿到正确判决：baseline
（`python-shared-gpu`、无 `.cu`）记 `required: false`、不装观察器、`completed`——**默认路径既不误判也
不为此 import torch**；真编出来的候选记 `required: true` + `satisfied: true`，`load` 返回的是它自己
`.operator_build` 里的 `.pyd`；没编出来的候选记 `failed` + `OPERATOR_NATIVE_BUILD_MISSING`——一种是
传了从未创建的 `build_directory` 被 `load` 的 `FileNotFoundError` 挡住，另一种是压根没调 `load`。
**后两种形状在改动前都会以 `full_success` 收场，而且基准还更快。**

但这两次 Mission 都**没有**跑到 `full_success`（一次 `MISSION_STOP_UNCONFIRMED`，一次总预算耗尽），
而改动前同一 Mission 是 1 轮 `full_success`。两次的阻塞点都是 `ROUND_EXPERIENCE_TIMEOUT`，**且都落在
有可学候选的那一轮**；根因是既存的——collect 截止 3 秒而冷缓存的环境解析查询要 5～7 秒（见
`docs/development/evidence/experience-study-20260915/status.json` 的 R5 诊断），本改动没有触碰解析器、
预检、缓存或任何截止时间。本改动最多是次要因素：构建失败的那几轮因为 `phase=build` 不在「可学失败
观察」的准入范围内（该规则只收 `phase=correctness`、`role=candidate`），不会留下证据，于是驱动的
「观测就绪即跳出」等不到东西、继续开新轮。这个驱动本来就会红：改动前保留的 27 次 pytorch 运行里有
3 次失败。这**不是发布门禁的事**——它不跑这条 E2E，且门禁通过。

三条边界：判据在归一化**之前**跑（归一化按最终 status 决定留不留经验证据，而 kernel 从未编出来的
运行不该进经验库）；已有的 typed failure 一律不动（这是加判据，不是改判别人的结论）；正确性与计时
数字保留不删——它们确实发生过，只是**没有 kernel 参与**，`error.details.note` 写明了这一点。观察器
记录候选吞掉的那个异常，那既是「为什么没编出来」唯一还能拿到的现场，也是把环境回归与「候选压根没调
`load`」区分开的依据。`load` 是被包装而不是被替换，候选抛出的异常照旧抛回给候选。

范围限在共享 GPU 运行器。同类缺陷对任何后端的任何原生语言都存在，但本机没有 MXMACA 适配器路径，
C550 那条未改。硬件无关验证：`npm run test:shared-gpu-build-env`（28 例，其中 11 例锁这条判据）。
集成重放脚本在 `.operator-studio-local/native-build-check-replay.py`（git-ignored，一次性探针，
不是测试套件）。

---

## 5. 明确不做

- 不重构 Planner（START_HERE 禁止先做）。
- 不做 P6 双候选并行，不「只加 `Promise.all`」（§10.2）。
- 不新建消息队列、向量库、常驻服务或专门的模型评审链。
- 不新建第二个 workflow / 调度器 / 证据仓。
- 不改 Oracle、容差、困难 case、固定 Profile 矩阵、重试预算或证据发布规则。
- 不擅自安装 WSL / 驱动 / SDK；自定义 kernel 工具链缺口（F4）如实保留。（r4 复核：该「缺口」的归因是错的，缺口实际不存在——真因是本机中文区域设置与仓库非 ASCII 路径，与 CUDA 无关。§15.2 第 5 条已由元素级/归约/GEMM 三个家族的手写 kernel 实测覆盖，见 `docs/development/NVIDIA_NATIVE_COVERAGE.md` 与 BASELINE.json 的 D7。仍**不**安装 WSL/驱动/SDK，r4 只往已忽略的 `.gpu-venv` 补装了 ninja。）
- 不重跑旧 R8 研究，不重做 Wiki 排序研究。
