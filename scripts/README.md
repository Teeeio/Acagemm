# 项目脚本合同

本目录保存项目内环境准备、既有产品入口的包装和验证脚本。涉及 Mission、
Agent、队列或 Gate 的行为复用生产路径；Node bootstrap 只准备运行时并转发命令。

## 有限单算子迭代入口

`node scripts/run-lean-iteration.mjs <绝对配置路径>` 拥有一个原 Production
Runtime，使用 `production-api.mjs` 的保存、查询和关闭能力：新建 `start:false`
Mission、只发一次 `/missions/:id/runs` `{goal,startDraft:true}`，由该产品入口
原子准入暂停草稿并冻结语义；不先解暂停或另调 semantic/freeze。后续生成、串行测试、反馈和 fixedRounds 完成均由产品
自动推进；脚本不逐轮发 runs、不提交 benchmark、不写 runtime state。

配置为 JSON，字段必须显式给出：

```json
{
  "schemaVersion": "acagemm.lean-iteration-run/v1",
  "missionSpecPath": "/absolute/mission-spec.json",
  "runRoot": "/absolute/new-attempt",
  "ownerDeadlineAt": "2026-11-01T12:00:00.000Z",
  "pollIntervalMs": 10000,
  "requestTimeoutMs": 120000,
  "releaseTimeoutMs": 180000
}
```

时间和路径仅为格式示例，不是实验预算。Mission 规格必须包含
`iterationPolicy.kind=agent-directed-v1`、正整数 `testScenario.fixedRounds`
和有限 `missionBudgetMs`。`runRoot` 的父目录须存在，目录自身须全新；存在即拒绝，
不能以重跑脚本恢复旧尝试。`--check-config <绝对配置路径>` 只读配置和 Mission
规格并按现有入口规则校验，不导入 production-api、不建目录、不启动服务。

调用者显式提供 `LOCAL_C500_TESTER_HOME`、`LOCAL_C500_API_PORT`、
`OPERATOR_RUNTIME_MODE`、`OPERATOR_TEST_BACKEND` 及目标设备、Python、模型/relay
环境；要求 `OPERATOR_AUTO_TICK=1`，不允许 `NO_AUTO_LOOP=1` 或 attach-only。
脚本不选择模型、不读凭据、不保存环境变量，也不提供预算或硬件授权。
Runtime 必须归本进程所有；已有待释放资源会阻止创建。观察阶段只 GET 原
state/queue/health 并核原 bridge，不因失联重新 ensure 或另起服务。

输出保留 input、Runtime 身份、创建/启动意图和原回执；`events.jsonl`
仅在轻量状态变化时追加，闭合时保存完整 `final-state.json` 和 `result.json`。
正常完成要求产品 fixed-generation 终态、真实 `generationStartRunIds` 恰好达到
cap、所有候选反馈及原 Agent/队列资源释放；不以 goalSatisfied 或性能达标代替。
这是收集范围完成，不是每个候选成功或论文目标达成。

请求超时或创建/启动响应未知时先查原 Mission，不重发请求。截止、信号、
needs_human 或错误只调用一次原 `/missions/:id/stop`，在独立有限清理窗口内
只读确认原释放，之后才调用 `stopProductionRuntime`。停止响应未知也不重发。
释放或关闭未确认则非零退出并保留错误、最后观察与 unknown；有限 owner 退出
及 Runtime 的既有 owner-exit 行为不构成设备释放证据。强制杀进程、断电或
无法写盘不能保证最后回执存在，缺失闭合始终未知。

本入口做语法、纯配置与完成判据检查，并复用 `tests/run-service-test.mjs`
验证暂停草稿经原 runs 入口冻结、单次启动和重复启动拒绝；
服务、模型、GPU 及真实关闭路径仍须在已批准实例上独立验证。

### 后续批次连续利用率采样

有限迭代配置可显式增加 `telemetry`；旧配置不自动执行探针。后续需要利用率的
批次必须冻结此配置及新版 harness、`lean-run-telemetry.mjs`、`metax-utilization.py`
的 SHA，不能用旧 harness 补件覆盖。`--check-config` 和 `input.json` 返回实际
`harnessSha256`，配置检查不执行 Python 或 mx-smi。

```json
{
  "telemetry": {
    "kind": "mx-smi-v1",
    "python": "/opt/conda/bin/python",
    "mxSmi": "/opt/maca/bin/mx-smi",
    "deviceIndex": 0,
    "expectedBusId": "0000:10:00.0",
    "periodMs": 1000,
    "queryTimeoutMs": 2000,
    "targetId": "explicit-host-and-partition-id",
    "metricScope": "unknown"
  }
}
```

路径、Bus-id 和目标名称是格式示例，使用前按批准目标冻结。采样器先取得一条
有效默认表 GPU-Util，之后才启动 Runtime；0% 有效，缺字段、设备不符或首次
查询失败均阻止业务启动。采样截止绑定原 owner 截止加原 release 预算，不延长
Mission、Agent、round 或 I/O 原钟；原 Runtime 收尾后写 stop 文件，等待原
采样进程实际退出，再保存 SHA 和汇总。中途采样退出不会重启业务或采样器，
原业务终态保留，覆盖率单独反映缺失；采样资源释放未确认时 owner 非零退出。
启用采样时 `businessStatus/businessFailure` 固定保留原产品结论，采样收尾问题
单独记录，不以 owner 总体退出码追认产品失败或成功。停止文件异常或有界等待
超时只向原 child handle 发 SIGTERM 并等待退出，不重找 PID；被信号直接终止
不能证明查询后代已释放，仍保留 release unknown，不强杀后追认物理闭包。

每次 `runRoot/telemetry/` 保留 `raw.jsonl`（原输出、设备/工具版本、UTC、
单调时钟、查询耗时及错误）、`collector.json`（原 PID/退出码）、stdout/stderr
及 `summary.json`。汇总窗口是原 Mission 起点到 Runtime 收尾结束；stop 后
在原有限预算内追加一次真实查询以夹住尾部，不外推未观测时间。采集目录在
runRoot 内，后续完整 raw 归档必须包含它及成员 SHA。

离线批次清单格式是 `{"schemaVersion":"acagemm.utilization-series/v1","runs":
[{"path":"/absolute/runRoot/telemetry/summary.json","sha256":"..."},null]}`。
每个计划内运行都应列入，未记录的旧批次以 null 保留，不能挑选成功运行。
执行 `python scripts/metax-utilization.py aggregate --manifest <清单> --output <新文件>`，
按同步/异步在途配置、target、指标口径、设备身份分组，使用
`sum(每次观测均值 × 有效秒数) / sum(有效秒数)`，同时报告覆盖率、缺口和
总体覆盖资格。完整窗口有缺口时均值为 null，提供缺失时间取 0..100 的界限；
旧批缺失不填 0。采样覆盖门槛为至少 99%、最大间隔不超过两个周期，UTC
映射偏差不超过 100ms；这些门槛只评估数据覆盖，不证明硬件归属或无扰动。

默认表可能报告共享物理板，`metricScope` 只是冻结的声明；尚未实机确认刷新
周期、分区归属和与 MCPTI 并用的扰动前，`partitionAttributionQualified` 和
`publishable` 始终 false。软件测试窗口占比不能代替 GPU 利用率。CPU 检查为
`python -B tests/metax-utilization-test.py`、`node tests/lean-run-telemetry-test.mjs`
及受影响的 `node tests/loop-test.mjs`；CPU 夹具通过不代表目标实机采样已通过。

本机界面预览使用项目根 `start.cmd` → `start-local-tui.mjs` → 原生产 TUI
launcher，直接加载当前源码，不生成分发包。环境复用试用入口的公开
`createTrialEnvironment`，沿用其数据目录、端口、默认执行方式和已保存设置，
避免预览切换到另一份任务数据。打包须等待用户明确确认。

## Windows 内部开发验证包

`package-windows-trial.mjs --output release/<新目录> --license-dir <许可证目录>`
在 Windows x64、Node 20+ 上生成独立目录。它打包当前工作树的产品运行源、
固定测试模板、与锁文件版本一致的已安装生产依赖、当前 Node 可执行文件，
以及 [启动模板](windows-trial/README.md)。调用方随后将完整目录压缩为 ZIP。
许可证目录须提供 `NODE-LICENSE.txt`、`YOGA-LICENSE.txt` 和
`ANSI-TOKENIZE-LICENSE.txt`；应从对应官方来源准备并核对版本。

文件复制使用允许目录和类型，拒绝链接，不递归复制仓库、历史运行状态、
用户配置或依赖中的本地链接。当前开发锁文件中的自引用不会进入包；包内
package/lock 仅描述分发的生产依赖。现有输出不覆盖，失败目录保留供检查。
复制结束重新核对所有源字节，manifest 保存每个产物的 SHA-256、Node 版本、
依赖版本及源集合摘要；Git HEAD 不代替未提交工作树的真实身份。

分发包只提供 `start.cmd` 一个启动入口，统一读取 TUI 保存的 Agent 与执行设置。
新启动默认仅生成；通过 TUI 选择本机 NVIDIA GPU 和 CUDA 版 PyTorch 的 Python，
保存后重开同一入口生效，仍须通过原设备准入。启动环境不再固定禁用硬件；
默认执行策略仍禁止未配置的真实测试。打开界面不要求 GPU，入口不自动安装
依赖或创建任务，不改已有 Mission。正式素材导入与生成仍要求安装 Git 和配置 Agent。
本包不新增 workflow、设备适配或模型权限，也不内置凭据。验证须针对实际打包目录
核验 manifest、依赖加载、无硬件启动和数据重开；模型生成和干净机验证单独
记录，不能用缺 Agent 的拒绝测试替代成功生成。

## 离线 Node bootstrap

- `install-bundled-node.sh` 输入本机 Linux 架构、`vendor/node` 固定官方包和
  可选 `OPERATOR_BUNDLED_NODE_HOME`；校验 SHA-256、ELF 架构、Node/npm 后
  在项目内安装。x64 保留 v24.19.0，ARM64 使用 v24.21.0；固定文件、校验值及
  中文补包步骤见 [离线运行时说明](../vendor/node/README.md)。
- `OPERATOR_BUNDLED_NODE_HOME` 的相对路径按项目根解析，与调用方 cwd 无关；
  绝对路径也须在项目物理根内。写入和执行前用 `realpath` 校验边界，拒绝越界
  父目录链接及安装目录、bin、Node 链接；官方 npm/npx 内部链接可保留，
  bin/npm 和 bin/npx 必须完整、可执行，目标须位于同一安装目录；缺失时拒绝，
  wrapper 不会通过 PATH 使用系统后备版本。原环境变量名和默认目录保持，外部安装根现明确拒绝。
- `--print-install-dir` 执行同样校验/安装，stdout 仅输出已校验目录；
  `--help` 不安装。未知系统/架构、缺包、坏校验、错架构和不完整安装均失败。
- `with-bundled-node.sh` 复用同一 installer 选择并验证运行时，设置子命令
  PATH、在仓库根执行原命令并保留退出码，不重复配置 Mission/后端。
- 不自动联网或修改系统 Node，不执行不匹配的 ELF；现有安装不自动删除。
  仅清理自身临时目录，清理失败保留路径和原错误。910B 的运行时、HOME、
  临时目录和 npm 缓存仍须在获准实验根内。

定向检查：`npm run test:bundled-node-package`。它验证真实 x64 归档和依赖包，
并用 Bash 工具替身检查双架构选择、缺包/坏校验/ELF拒绝、wrapper 和清理。
这些分支检查不算原生 ARM64 安装成功；Linux Node 执行须在对应架构容器验证。
Windows 可用 `OPERATOR_TEST_BASH` 指向已安装 Git Bash，不安装或更换系统工具。

## C500 固定只读观察

`inspect-c500-environment.py` 以 `python3 -I -S -B` 运行，不接收参数，仅读当前 Linux/容器线索、固定 mx-smi 状态摘要及当前解释器 distribution metadata；不导入框架、安装、联网、读凭据或写文件。stdout 为紧凑 JSON，始终 ready=false / publishable=false；非 Linux、缺启动参数或顶层错误 exit 1，缺失字段原样标未查。不作为设备准入或执行证据。输入/输出、工具边界和最短命令见 [说明](../docs/development/C500_READONLY_CHECK.md)。

Release 验证包含 candidate-history 与 metax-diagnostic-contract：跨轮来源/成绩绑定、重复准入、独立 ABBA 观察和暖机 API 区间/基线诊断均通过 CPU 端口验证；不将 CPU 替身测试视为真实 C500 性能证据。

Release 验证包含 `test:iteration-plan`：检查通用规划事实与来源准入；配套 Runtime 回归覆盖计划缺失、矛盾、旧记录兼容和退化状态。不增加硬件执行或授予性能资格。

The release gate includes `test:candidate-search-strategy` for the pure bounded
search policy; hardware and model improvement require separate real evidence.

`e2e:cpu-iteration` uses the fixed built-in CPU runner through the Product HTTP
API and existing serial queue. It checks source/oracle identity, an observed
nonpublishable CPU development record, ordinary-HTTP forgery refusal, and exact
record/terminal-task recovery after restarting the same home. Its Agent remains
a deterministic fixture; this check does not establish real model adoption or
GPU performance.

On failure it saves read-only state, public queue outcomes and its owned Runtime
log under `output/e2e-cpu-iteration-failures/` before cleanup. This preserves the
Gate and iteration evidence without advancing the Runtime or changing any test
threshold, timeout or success assertion.

Release 验证包含 `test:iteration-plan-diagnostics`：以保留的真实拒收计划验证字段级反馈与严格格式合同一致，格式错误仍拒收；不执行模型或硬件。

## 显式有界真实 CPU 知识链路验收

`e2e-cpu-agent-iteration.mjs` 默认 E2E 行为不变。只有设置
`E2E_BOUNDED_KNOWLEDGE_ACCEPTANCE=1` 才进入独立有界绑定；不生成授权、
不重置旧窗口、不操作旧 Mission。新模式仍只调用现有 Product HTTP API，
使用内置 CPU runner、真实 Linux Claude CLI 与原串行队列，不建立新服务。

执行入口为已核验 Linux Node 运行 `scripts/e2e-cpu-agent-iteration.mjs`。
父进程必须提供 `E2E_BOUNDED_AUTHORIZATION`（绝对 JSON 路径）、
`E2E_BOUNDED_AUTHORIZATION_SHA256`。设置 `E2E_BOUNDED_PREFLIGHT_ONLY=1`
只校验，必须在 mkdir、单次 claim、spawn 和 HTTP 前返回；CLI 仅核验文件，
不运行版本/登录/模型探针。没有有效明确新授权，或窗口过期，一律拒绝。

授权结构为 `operator-studio.bounded-knowledge-acceptance-authorization/v1`：
`status=approved`、`source=direct-user`、原始 `userResponse`、`approvedAt`；
`clock:{startedAt,deadlineAt}` 必须是同一个已开始、恰好 2400000ms 的新窗口。
`limits` 固定为 `{missions:1,generations:2,referenceTests:1,candidateTests:2,wallTimeMs:2400000}`；
`model=deepseek-flash`、`destination=api.deepseek.com`。
`inputs` 和 `sourceFreeze` 都是 `{path,sha256}`；源码 manifest 的每项实际
字节摘要都校验，并须包含本脚本。`runtime.node/python/claude` 各含 Linux
绝对 `path` 与 `sha256`，Node 必须等于当前进程；`artifactsRoot` 必须是
项目内、父目录已存在的全新目录。metadata 自身不授予执行权限。

新窗口可在已批准输入声明 `project.reuse:{homeRoot,projectId,priorState:{path,sha256},
priorQueue:{path,sha256}}`，与 `recovery` 互斥。预检只读核对旧状态已暂停、无 Agent、
资源已释放、同 Project 的声明源码原字节一致，以及全部旧队列任务终态并释放。
新 artifactsRoot 必须是原 home 下的全新子目录；mkdir 后、启动 Product 前直接
保存两个 pin 的 Buffer 为 `prior-state.raw.json` 和 `prior-queue.raw.jsonl`，不做
JSON重排或脱敏改写。Product 继续同 home；通过 GET/projects 核对 Project 身份，
跳过 source-input Git、Project导入及 guide创建，仅创建一个新的独立 Mission。
计数从0开始，新 Mission 的 v1/独立声明/v2流程照旧；复用 Project 不恢复旧预算。

有界候选测试只等待本次提交返回的持久队列任务ID，并核对该任务的源码摘要与
来源run。不同生成可以复用显示候选ID；旧任务的同名ID不能结束本次等待。
取消和失败仍保留其终态，不计作测试通过，也不自动追加请求或预算。
新目标直接采用冻结输入的完整澄清文本，不由控制器推断或拼接；仍须新明确授权。

显式新窗口也可绑定 `sharedQueue:{file:{path,sha256,bytes},taskRoot}`，仅用于全新全局
Runtime home，与 Project reuse/recovery 互斥。预检要求项目内真实现存队列和原
后端 taskRoot，精确核验原始队列 pin、所有旧任务终态/已释放/无 dispatch/cancel claim，
并核对原 remoteTaskId 目录。创建新 home 后、启动 Product 前，原字节归档为
`shared-queue.raw.jsonl`；既有 `OPERATOR_TEST_QUEUE_FILE` / `OPERATOR_LOCAL_C500_DIR`
绑定该原队列及 taskRoot，其余 data/journal/Agent 目录使用新 home。通过既有
`/api/operator-tests` 核对旧 task IDs/status/释放保留，不另建队列，不写旧 data/journal，
不把旧 unknown 判为成功。新 Project/Mission 仍各一，新预算只来自明确新授权；
同一时刻只能运行一个活动 Product 后端，父进程负责确认旧进程已释放。

输入复用已准备的通用 `sourceFiles/knowledgeCreateBody/missionBody/baselineRequest`。
启动 Product 后先读取其公共状态；存在未决命令恢复屏障时，在创建 Mission、
写入元数据或提交测试前失败退出。静态预检只核对输入和文件，不能证明该运行时屏障已解除。
必须显式给出独立 oracle、经过真实审核身份记录的建议、完整 semanticDraft、
testSpec.generation 的 deterministic/seed。控制器不推断算子语义、标签或审核，
不改规格/容差，不强迫实际采用。使用已实测的 restricted 候选工具面及 dontAsk
模式，只自动批准声明工作区的写入。父进程在内存提供 loopback relay URL/token
及 `ANTHROPIC_MODEL=deepseek-flash`；不记录认证环境或密钥。

实际执行先原子独占 `output/.bounded-knowledge-<授权hash>.claim`；失败也保留，
同一授权不能重跑。总截止始终取原授权，预留 15 秒清理，不在基线/重启后续钟。
仅初次意图澄清 422、尚无任何 generation/test 且原 Product/owned parent 均证实
释放时，允许显式同窗口 `recovery` 绑定：`priorAuthorization/priorResult/
priorOwnedProcess/priorState/priorClaim` 均为精确 `{path,sha256}`，另有原 `homeRoot`、
`missionId/projectId` 和本次澄清 `goal`。原授权 clock/limits/inputs/runtime/批准文字
必须逐项相同；只允许一次恢复 claim，失败仍保留，继承原 1/0/0/0 计数。
新 `artifactsRoot` 只存原 home 下新回执，data/runtime/taskRoot 继续使用原 home。
恢复仅 PATCH `/api/state {missionPaused:false}`，保留 budget/start/既有 v2；不再
import/create/guide/materialize/freeze/startDraft。随后独立参考测试和普通 `/runs`
仍受原截止约束，参考 timeout 裁剪到原窗口剩余量，不修改 Mission goal metadata。
若首次 422 未持久化内部 Mission 起点，后续公共 guard 的正常起表不构成授权续钟；
控制器和 owned parent 始终以原绝对截止清理、停止及确认释放。
若用户随后明确批准同窗口额外一次参考请求，原 `recovery` 可增加
`referenceRetry:{rootAuthorization:{path,sha256},approval:{source:'direct-user',
userResponse,approvedAt,additionalReferenceTests:1}}`，同时顶层 `approvedAt/userResponse`
绑定这次新答复，`limits.referenceTests=2`；其他 limits、clock、inputs、runtime
均保持原值。`priorAuthorization/result/ownedProcess/claim` 改绑第一次恢复的工件，
`priorState` 仍指原 home 的当前状态；另须 `priorQueue:{path,sha256}` 绑定原 home
队列。只有原参考唯一失败且已释放、继承计数 1/0/1/0、v2/源码/goal 不变才能继续。
rootAuthorization 必须就是前次恢复绑定的原授权。专用 root-hash 原子 claim
只允许这一次追加请求，保留旧 failed task；观察总计 cap2，并仅以新 taskId
判断本次参考失败。不生成批准，不删除旧记录，不通过重置内部钟延长原截止。
Mission 预算取原窗口剩余时间、fixedRounds=2；Agent 原有 180 秒预算保留。
autoTick=0、NO_AUTO_LOOP=1，生成、应用、测试均由有界客户端显式请求，
只有客户端可在原计数/截止内推进队列。先在 owned `source-inputs` 固定声明文件、
初始化 Git 并提交，再调用 `/api/projects/import` 到本轮 `project`，保留公共导入
返回的 working-tree-snapshot/importedHead。新暂停 Mission 先显式冻结其 v1；
随后声明独立文件（working-tree-file、捕获的 importedHead），再以原 snapshot
digest/version 调用既有 rebindIndependentArtifact，明确冻结新 Mission 的 v2。
这是新任务两个不同的必要动作；不重放旧任务元数据、不制造 v3。然后 startDraft
arm 并测试独立参考。基线调用使用实际 state.baseline.source、pytorch_reference、
独立 oracle 字节（公共字段 runPy）及同一 matrix，不携旧 naive_v0/generated 声明，
不在测量后重复冻结。所有请求/响应和原失败保留。

候选队列终态且释放后，若 `experienceCollectionPending=true`，控制器沿同一
截止和等待循环继续普通 `POST /api/runtime/advance {}`，由已有可信收集端口消费
pending 后才保存反馈或停止。observeOnly、GET experiences 和重启不代替收集。
收集仍 defer 时等待原截止；failed、skipped、missing 等结果保留，不补造采用
或效果。NO_AUTO_LOOP 加 autoTick=0 保持自动生成关闭，不为收集新增 Agent。

反馈收集后不以 `stage=evidence` 提前停止；最多两次已有显式 `/runs` 均检查
原截止、释放及公共准入。后续生成属于同 Mission、同原 round，既有 run命令
将上一真实测试事实送入下一 context；这不表示已结算新 round，不续钟，也不
保证采用或改进。实际反馈影响必须由下一真实 plan/Diff 审计，投递本身不是收益。

NO_AUTO_LOOP 也禁用自动轮次结算。因此若普通 iterate 公共入口没有形成
可信反馈，结果必须保留为实际接口缺口，不能在脚本伪造 settlement、观察或
因果结论。结果记录真实 context/plan/candidate、queue/feedback、停止和同 HOME
重启回读；不采用、失败和 unknown 都保留，不以性能过门或引用 ID 当采用。
停止后必须核对现有 release barrier、资源及队列，再关闭本轮 Product；无法
确认时 exit 1 并保留 unknown。结果不自动完成任何 Goal。

无付费静态预检可用 `status=test-only,testOnly=true,clock=null` 的临时合成输入，
其余输入/运行时/源码 pin 与正式模式相同，只能在 preflight 模式返回只读就绪
结果，不产生授权或窗口。若提供 clock，仍校验并拒绝已过期窗口。去掉 preflight
开关时 test-only 一律拒绝。普通文件上限 128MiB，只有三个运行时二进制 pin
允许至 512MiB；真实路径、普通文件和摘要要求不放宽。
