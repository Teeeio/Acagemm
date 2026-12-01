# 沐曦 C500 本地准备（2026-10-12）

当前只完成软件与本地合同验证，没有连接 C500、运行新模型或执行硬件。昇腾仍暂停；其旧容器、服务、时钟和探针不变。只读助手确认当前实机停在需要用户参与的密码认证步骤；在用户完成正常认证前保持暂停，不寻找替代登录、不提交聊天密码。本记录不保存连接密码或 token。

## 已有能力：复用现有生产路径

C500 使用 **MetaX MACA 与 MetaX Torch 的 `torch.cuda` 兼容接口**。`torch_musa` 属于另一厂商的运行时，现有代码明确拒绝将 MUSA/NVIDIA/C550 冒充 C500。机器配置必须取实际观察值。

| 能力 | 现有入口 / 约束 |
| --- | --- |
| TUI / Production API | `npm run tester:metax-c500`；`tester:c500` 已指向相同 backend |
| 目标与 adapter | `local-metax-c500`，`python-metax-c500@1`，environment `metax-c500`，target `metax-maca/gpu` |
| 仅元数据预检 | `node scripts/preflight-accelerator.mjs local-metax-c500`；不 import torch、不访问设备；metadata_only 不能作为 ready |
| 真实设备准入 | 同入口显式 `--probe-device`；要求 Linux、实际 C500 + mx-smi、完整精确版本和 Event/synchronize 接口 |
| Python 算子 | `tools/metax-c500/runner.py`；复用原 correctness、oracle、shape/dtype、完整 profiles、settlement 与原子结果引擎 |
| Triton / native | 软件声明含 Triton、mxmaca-cpp-extension；须实际 fork/compiler。native 必须候选自己的 load/load_inline 与加载产物见证，不能用 PyTorch 回退冒充编译成功 |
| 准备与执行 | immutable package -> supervised build/load admission -> 原 serialized queue -> correctness/benchmark -> 原 Gate；build/load 不产生 verdict |
| 故障与释放 | 错误角色/原始结果保留；缺失、外来或未知 release 继续阻断；不重用或覆盖终态结果 |
| 证据 | `publishable=false`；本地 doubles、metadata 或设备 probe 都不能替代真实正确性/性能 |

公开合同：[`client-runtime/metax-c500/README.md`](../../client-runtime/metax-c500/README.md)、[`tools/metax-c500/README.md`](../../tools/metax-c500/README.md)、[组合接口](../../client-runtime/accelerator-package-adapter.md)。本次没有修改任何运行时代码或新增执行工作流。

## 官方参考（2026-10-12 查阅）

- **mcPytorch / CUDA 兼容接口**：官方 README 的安装验证使用 `torch.ones(2).cuda()`，结果标记 `cuda:0`。因此 `torch.cuda`、`.cuda()` 或 `cuda:0` 本身不能判定 NVIDIA；应结合真实型号与 MetaX/MACA 栈身份。[MetaX mcPytorch 官方 README](https://github.com/MetaX-MACA/mcPytorch/blob/2.4/README.md)
- **MCOP 定点诊断**：官方仓库含 `unit_test`。`MCOP_DEBUG_TRACE` 打印参数，`MCOP_DEBUG_FILTER` 选择算子；没有 FILTER 时不会触发。JSON 落盘另需 `MCOP_DEBUG_PARAMS_DUMP`，`MCOP_DEBUG_DUMP_DIR` 指定输出目录，单设目录不启用 dump。仅供后续已安装且版本匹配的环境诊断，输出须落在获准任务目录；本次不安装、不运行。[MCOP 官方 README](https://github.com/MetaX-MACA/mcoplib#动态控制算子入参信息终端输出或参数dump到本地磁盘)

已复核现有 [`probe_runtime`](../../tools/metax-c500/runner.py)：同时要求 Torch 读到 C500、`mx-smi` 成功且报告 C500、MetaX/MACA 框架身份，以及实际 MACA / driver / Python / Torch 与精确 pins 匹配。MACA 来自 SMI 或 `torch.version.maca`，driver 来自 SMI；没有按设备 API 的拼写把目标判为 NVIDIA。此为代码检查，不能证明尚未认证的机器已满足准入，也没有新增 UUID / 物理卡映射验证结论。

## focused 本地验证

使用既有 `F:/anaconda/python.exe`、`F:/Node/node.exe`，本地检查环境设置 `OPERATOR_HARDWARE_DISABLED=1`，无依赖安装。所有临时材料位于项目 `.tmp-real-agent/c500-local-preparation-20261012-01/`。

| 检查 | 结果 | 证明范围 |
| --- | --- | --- |
| `python -B tests/metax-c500/runner-test.py` | 12/12，exit 0 | 计数/单位/同步合同、完整 correctness 路径、必测 profiles、故障归属、重放拒绝；设备/Event 为 doubles |
| `node tests/metax-c500/adapter-test.mjs` | 7/7，exit 0 | 真实不可变文件与 AST materialization、版本/设备合同、原准备回执和源码漂移；probe/build/load 为 doubles |
| `node --test tests/accelerator-integration-test.mjs` | 13/13，exit 0 | 两种 accelerator 的纯 CPU 协议 fixture、准入/queue/Gate；没有昇腾或 C500 连接 |
| `node --test --test-name-pattern=local-metax-c500 tests/accelerator-production-api-test.mjs` | 1/1，exit 0 | 实际本地 API 子进程；禁硬件时健康/只读空队列，package admission 拒绝，子进程实际 close 后清理自己的 fixture |
| `node tests/local-c500-environment-entry-test.mjs` | exit 0 | 现有启动入口合同 |
| `node scripts/preflight-accelerator.mjs local-metax-c500` | 预期 exit 1，blocked / ready=false / deviceProbed=false | 当前 Windows 仅元数据，不构成设备准入 |

合计 33 个具名 CPU 合同用例，加入口脚本检查；不以数量替代实机。原固定 Profile 语义、shape/dtype、容差、case/profile、retry/settlement/budget 未改变。源码快照与 Git index 前后 SHA 一致。

证据：[运行结果](../../.tmp-real-agent/c500-local-preparation-20261012-01/focused-results.json)、[源码完整性](../../.tmp-real-agent/c500-local-preparation-20261012-01/source-integrity.json)、[离线就绪记录](../../.tmp-real-agent/c500-local-preparation-20261012-01/OFFLINE_READY.json)。完整 stdout/stderr 与命令列表在同目录。本次仅文档变化，未运行跨模块发布 gate，不声称当前全仓 release 验收。

## 最小缺口与机器接续

当前未观察到必须修代码才能继续的本地合同失败；先补实际环境证据，不猜版本或扩大兼容范围。

1. **连接与身份**：由已分配的只读执行者确认授权端点、Linux/容器、指定 C500、可用工作路径及现有依赖。不得用历史 C550 或昇腾结果代替。
2. **精确版本**：实际 Python、Torch、MACA、driver；如使用 native/Triton，再核实际 compiler/fork。填写 `OPERATOR_GPU_PYTHON` 与 `OPERATOR_METAX_C500_VERSIONS_JSON`；compiler 有真实观察值才配置 `OPERATOR_METAX_C500_COMPILER`。现有 worker 从 SMI 的 MACA/Driver Version 或 `torch.version.maca` 读取，不从 Torch suffix 猜 MACA。若实际 image 缺观察接口，保留真实输出，才决定最小 release-specific 适配。
3. **执行目录与文件边界**：现有 C500 标注 shared-host accelerator，`isolation.enforced=false`；immutable package 校验不等于 OS 文件写沙箱。需要和用户授权的目录/候选信任范围相匹配。昇腾 AArch64 Landlock/seccomp 策略不能直接当作 C500 已验证边界。本次未开启共享执行 opt-in、未配置宽权限或移植沙箱。
4. **真实最小验证**：机器连接与执行范围确认后，先沿现有 metadata -> 显式 exact-device/Event probe -> supervised preparation -> 同一 Mission 独立 baseline -> frozen candidate 的路线。使用新任务与原始时钟，保持全矩阵与释放证据；不可把本地检查直接作为 source-ready/设备 ready。
5. **随后验收**：实际 stream/Event 单位与计时、选定设备 placement、native compile/load（若用）、完整正确性/稳定 profiles、超时/取消与 Linux 回收、产品反馈/冻结 best 分别以实机证据成立。失败保留原件，不能靠换 home、改旧时钟或重新生成候选绕过。

当前明确阻塞为 C500 密码认证需用户参与，硬件执行 ready=false；本任务新模型调用 0、硬件执行 0、昇腾连接 0。用户完成正常认证后再接续指定执行者，不寻找替代入口。后续机器结果到达后更新本记录，不预先宣称通过。

补充：已准备供主对话审查的 [固定只读检查脚本与命令](C500_READONLY_CHECK.md)，可在现有已登录终端人工启动；当前未在目标机运行，也不是新的登录或控制通道。
