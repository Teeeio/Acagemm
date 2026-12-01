# C500 固定只读环境检查（待主对话审查）

仅供用户在**已经正常登录的终端**手动启动。当前未发起新连接或认证，未在 C500 执行。它是一次性的本地观察脚本，不接收远程命令、不上传输出；不包含密码、token 或登录代码。

## 最短命令

Python 3.8+；在已有项目目录执行：

```sh
python3 -I -S -B scripts/inspect-c500-environment.py
```

也可只把 [`inspect-c500-environment.py`](../../scripts/inspect-c500-environment.py) 保存到已获准工作目录，再执行 `python3 -I -S -B inspect-c500-environment.py`。不要求重新登录、不需要安装依赖。当前环境若只有别名或另一已知 Python 路径，用该已安装解释器替换 `python3`，保留 `-I -S -B`；脚本不枚举其他 Python 环境。

stdout 只有一行紧凑 JSON，可人工查看或复制给主对话；没有文件输出或自动上传。`status=observation_only` 的 exit 0 只表示观察流程结束，**始终 `ready=false`、`publishable=false`**。缺工具/元数据等在对应字段记录，不能当作设备不可用或实际计算通过。参数错误、缺隔离参数、非 Linux 或顶层检查失败为 `status=blocked` / exit 1。

## 固定读取范围

- Linux 内核/架构/主机名、当前 uid/euid/gid、cwd；容器线索仅 `/.dockerenv`、`/run/.containerenv`、`/proc/self/cgroup` 和自身 mnt/pid/user namespace。没有 Docker daemon、容器列表、其他进程/用户目录扫描；未检测到线索时 container.detected 为 null。
- PATH 中已有 `mx-smi`：只接受 root 属主、非 group/other 可写的普通 ELF 文件；固定无参数状态查询，8 秒超时，绝不传用户命令。仅提取 C 型号、MACA/Driver Version，不输出进程/用户名行、原 stdout/stderr。找不到或非原生/不受信工具则标未查；不找替代命令或安装软件。仅转发 MACA/库查找变量与固定 locale/PATH，不转发整套环境。
- 当前所选 Python 的标准 distribution metadata：torch、torch-musa、torch-npu、triton、mcoplib、ninja。虚拟环境仅按其现有 pyvenv.cfg 的 system-site 策略读取目录；不扫描 user site，不输出整个配置/环境。包不存在用空列表表示。
- `-I -S -B` 禁止用户 site/PYTHONPATH 注入、site/.pth 启动钩子和 Python bytecode 写入；从 dist-info 读取版本，不 import Torch、Triton 或 MCOP。复用现有 `preflight-accelerator.mjs` 的包元数据方法和 C500 runner 的版本标签解析规则，独立脚本不依赖整个仓库部署。

本脚本不创建目录/容器、安装软件、修改配置、读凭据、运行算子/模型或打开网络通道。可能触发框架缓存的 import、torch.version.maca、设备/Event smoke、编译、MCOP unit_test/trace 均明确列入 `unqueried`。MACA 若无法从 mx-smi 读取则保留 null，不为补数据启动框架。mx-smi 是唯一外部程序，调用范围仅厂商管理工具的状态查询；没有为其内部实现建立 OS 文件写沙箱或宣称驱动级无副作用。

`torch.cuda` / `cuda:0` 不能单独判定 NVIDIA。本观察不会根据 API 拼写认证厂商，也不运行现有真实设备 probe；后续 C500 准入仍需实际型号、MetaX/MACA 框架、精确版本、执行目录边界及独立复审，见 [本地准备记录](C500_OFFLINE_PREPARATION_20261012.md)。

## 本地检查

Python AST 编译及 Git Bash 对上述单行命令的 `-n` 语法检查通过；6 个 stdlib mock 用例通过，覆盖摘要去除任意/进程文本、固定 native 管理查询与环境 allow-list、不受信/脚本工具跳过、只读元数据不导入框架、完整 mock JSON 永不 ready，以及拒绝任意参数。没有实际 Linux / C500 / mx-smi / 框架调用。源码与结果见项目 `.tmp-real-agent/c500-readonly-check-20261012-01/`。
