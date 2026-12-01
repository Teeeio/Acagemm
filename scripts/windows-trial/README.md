# Windows 内部试用启动模板合同

本目录仅保存分发包根目录的启动模板；构建脚本将模板复制到包根，产品源码和生产依赖位于 `app/`，Windows x64 Node 位于 `runtime/node.exe`。最终用户阅读 `使用说明.txt`；本合同不进入包根。

## 输入与输出

- 分发包只提供 `start.cmd` 一个 CMD 入口，调用内置 Node 的 `trial.mjs start`，保留退出码并在退出前等待按键，不转发任意 shell 参数。
- `trial.mjs` 仅接受 `start`（默认，可加 `--snapshot`）和维护用 `check`；单独 `--snapshot` 等同于 `start --snapshot`。旧 `codex`、`local-gpu`、`demo` 模式拒绝，不展示模拟入口。
- `check` 先验证构建产物 `manifest.json` 中每个文件的相对路径、字节数与 SHA-256，再显示内置 Node、外部 Git、Claude 与 Codex 入口是否存在。缺文件或摘要不符返回非零；缺外部 Git/Agent 显示未安装，不等同于分发包损坏。
- 使用固定 Windows `where.exe` 查询 Git 以及 Claude/Codex 的 `.exe`、`.cmd` 入口。显式 `CLAUDE_COMMAND`、`CODEX_COMMAND` 保留，不读取凭据、不执行 Agent 版本、登录或模型请求。
- 默认数据目录仍为 `%LOCALAPPDATA%/Acagemm/internal-trial-v1`，端口仍为 4278；`ACAGEMM_TRIAL_HOME` 和 `ACAGEMM_TRIAL_PORT` 可覆盖，不改历史数据。
- 统一入口发现两种 Agent 的可执行路径，首次默认 Claude；正常生产启动优先使用 TUI 已保存的 Agent 和执行设置。首页/列表按 S，工作台按 Ctrl+S 配置；保存后退出重开同一入口生效。

## 边界与副作用

启动仅通过内置 Node 调用已有 `app/tools/local-c500-tester/launcher.cjs`。统一入口指定 `local-shared-gpu` 适配器、`OPERATOR_HARDWARE_DISABLED=0`，首次默认执行策略为 `generate-only`；保存的 TUI 执行设置正常优先，不必换启动文件即可选择本机 GPU。维护 `check` 禁用硬件且不启动 Runtime。模板不改旧 Mission、创建新任务或直接提交执行。正式运行仍由生产准入决定，不安装依赖、不自动清理数据。

切换设置前须退出旧窗口。通过 `S → Shift+E` 配置执行后端和实际 CUDA Python，保存后重开 `start.cmd`；CPU 版 PyTorch 会被 GPU 配置准入拒绝，Triton 还需要对应依赖和既有资格检查。软件元数据检查不等于设备可用或测试通过。打开入口本身不调用模型或启动 GPU 测试；任务只沿原生产命令及其已有状态规则推进。

启动器只创建自己的数据目录并启动生产程序。使用独立存储配置，清除继承的 attach-only 身份；只向子进程 PATH 添加包内 Node，合并并去除 Windows PATH 键的大小写重复。检查模式不启动产品后端、Agent 或硬件；包内文件完整性通过不代表登录可用、模型可调用或硬件已验证。

没有独立基线的普通任务可在生产 TUI 显式选择自动准备参考。用户须填写明确计算语义、输入输出与测试规格，并选择“仅生成”；既有 Agent 在隔离目录准备参考。任务保持暂停，完成后 `V` 查看说明及假设、`Y` 确认冻结后才允许候选生成。准备结构检查不提供正确性、性能或发布证明，仍需要本机 Git、Agent CLI 和模型连接。失败记录及原任务状态保留，已指定的上游基线不得被自动参考替换。启动模板仅分发该生产能力，不增加另一条任务或测试路径。

准备请求受理不表示参考完成；失败说明通过 `H` 显示具体原因。对于已有工件的 validation 失败，`G` 仅复核保留文件，不调用模型；复核成功仍须 `V` 查看、`Y` 人工确认。参考允许独立的 `from __future__ import annotations` 指令，外部依赖和候选引用限制继续生效。报告中的对象形式或非空 `unsupported` 保留为拒绝原因，不自动转换为空数组放行。复核及打包均不改写用户原工件。

新建通用任务显示持续的 `* 必填` 标记，并填入可修改的推荐配置：24 例、minimal/representative/boundary/ragged 四类、按输出 dtype 的容差，以及标准 50 次预热/200 次测量/2% 收敛/8 次上限。具体 shape 仍须用户确认。测试页“补齐推荐配置”仅填空，不改已有值；已有草稿不自动回填，固定 Profile 保留原矩阵。说明只介绍生产 TUI 行为，启动模板不填补或改写持久化任务规范。

普通新建直接使用通用配置，不再选择 C550 固定示例。新 Mission 的前两项为执行后端与模型/Agent，复用原设置页；Esc 返回时保留输入。高级参数默认折叠，摘要区分当前生效与待重开配置。新建默认 NVIDIA GPU 目标、PyTorch、仅生成、持续优化延迟（maximize）和 60 分钟预算；均可修改，旧草稿按保存值重开，不覆盖自定义值或空项。计算语义、张量与具体性能 shape 仍须明确填写及确认，固定 Profile 和历史证据身份不变。

首页/任务列表使用轻量操作行和焦点分页。工作台优先保留当前步骤、实际错误/资源/参考提示、真实目标与验收策略、基线和执行来源证据、当前可用操作；已有候选、活跃任务和事件仅在空间足够时出现，不显示空面板。底栏只重排和缩短已允许的按键，原操作与 H 详情仍可访问。软件配置与界面检查均不能代替真实设备准入或正确性、性能验证。

## 验证

源码可运行 `node tests/windows-local-gpu-entry-test.mjs`，检查唯一 CMD、解析、环境、保存设置优先级、数据路径及固定引号，不启动模型或 GPU。维护检查保留 `runtime\node.exe trial.mjs check` 和 `runtime\node.exe trial.mjs start --snapshot`；快照必须使用无已保存设置/任务的临时 `ACAGEMM_TRIAL_HOME`，保持默认仅生成，不启动正式生成。包路径需覆盖中文与空格；校验还须覆盖缺文件、内容改变及清单路径越界的拒绝分支。

Key 向导：S 打开模型与服务，选择服务商、粘贴遮罩 Key、读取目录后 Enter 使用模型。内置地址自动填写，空白自有 Runtime 自动应用。已有任务只保存待生效；凭据在用户数据目录，永不进入构建包。A 保留高级 Claude/Codex 配置。
