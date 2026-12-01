# 昇腾暂停与沐曦 C500 接续记录（2026-10-12）

## 当前决定与信息来源

用户因昇腾机器暂不可用，要求先完成沐曦 C500 测试。立即停止昇腾连接、探针、服务启动和算子执行；保留旧容器、目录、服务、任务、时钟与证据。MAKE_SOCK 未获批准，不应用。

本记录根据主对话执行者 2026-10-12 的交接和本地冻结文件编制。以下远端结果是执行者报告，本文编写者没有重新连接或复跑。执行者随后补齐入口、精确原件位置与 r2 探针摘要，详见 [机器恢复 runbook](ASCEND_MACHINE_RECOVERY_RUNBOOK_20261012.md)。未知项不得以本地包摘要代替。

## 昇腾机器与使用边界

- 容器名：`acagemm-tilelang-replica-20261011-0713`。
- 完整容器 ID：`8e134b328e21945c0fedd0bf92350ee9d07c1d791485b596fb40da031d90ae88`。
- 原 mount namespace：`mnt:[4026548028]`；保持原全部 namespace。
- 实验仅在该容器内的 `/public-flash/wzp`；仅逻辑 NPU 3。不换卡、不 reset、不碰他人任务。
- Python：`/usr/local/python3.11.15/bin/python3`；原环境 torch `2.9.0+cpu`、torch_npu `2.9.0.post2`，CANN `9.0.0`、driver `25.2.0`。恢复时需只读核验，不把历史版本当作当前发现。
- 远端由主对话指定的云浏览器执行者经已有 JumpServer 会话操作。本地 Windows 任务仅准备源码、验证与打包。正式入口与资产见机器恢复 runbook；本文件不保存密码、token 或会话凭据。
- 旧 H 目录 0700 保持；旧容器、任务目录、服务和旧 Z 进程保留。不能清理容器或把 Z 当作已释放。
- Landlock ABI1 与既有 seccomp 文件读写边界、13 个单独授权设备保持。此前新增 mount namespace 导致 HAL rc87；不能重新引入。

## 已有实测结果及其限制

| 批次 | 已知结果 | 不能声称 |
| --- | --- | --- |
| Softmax 03 | 完整真实单轮，实际使用同实现 | 没有可靠优化收益 |
| MatMul 04 | 基线 24/24；候选没有性能结果 | 候选优化或性能验证通过 |
| LayerNorm 07 | 基线 24/24；候选导入 EPERM，未产出性能 | 候选性能或整轮通过 |
| LayerNorm 08 | 基线 24/24；候选在 SyncManager 的 AF_UNIX bind 因路径过长失败 | 不能把基线通过当候选通过 |
| a9 / p9 短路径 | a9 源码已 ready；p9 temp 73 bytes，direct bind / forkserver EACCES 13；TBE 导入通过；探针及任务已释放 | p9 未通过，不是 NPU 或候选性能证据 |

08 原 task 工作路径 111 bytes，原 `.ascend-cache/tmp` 路径 129 bytes。短路径方案为新项目 `/public-flash/wzp/a9`、任务内 `.t`，保持 43 字符 task ID；临时目录 73 bytes，标准 CPython 3.11 listener 路径预期 105 bytes。p9 是独立同长度诊断目录 `/public-flash/wzp/p9`，不进入 graded 证据。

现有 `WORK_FS` 排除了 `1 << 9`（LANDLOCK_ACCESS_FS_MAKE_SOCK）。短路径之后实测仍因 Unix socket 创建权限失败。用户尚未批准该权限变更；不能凭 TBE 导入通过或缩短路径继续正式 attempt。

## 冻结身份与保留项

- 08 Mission：`MIS_ATTEMPT_C2DD671B70F46B43E57619CB`。
- 08 原执行时钟：`2026-10-12T00:33:01.237Z` 至 `2026-10-12T01:03:01.237Z`。不得改写、续时或重跑旧 attempt。
- 08 项目目录：`/public-flash/wzp/acagemm-layernorm-trusted-reuse-20261012-08`。
- 短路径 full manifest：`94469991510ce201be29fbccf4967c0555a35691e12117dd5c44c3f66ff34f64`；boundary manifest：`738bd2be2de8403355ce04c7c698d0bad521ff6a991d44695866e0a0503cb7f4`，267 / 63 项。执行者确认 a9 实际 267 / 63 项逐文件通过；原件位置见机器恢复 runbook。
- 本地短路径 r2：`.tmp-real-agent/ascend-short-task-temp-20261012-01-r2/`。
- r2 ZIP Library ID：`libfile_4b8d85ce5e248191b85c354f3d1c3083`，58,775 bytes，SHA256 `fd93569f6bbdf23046b8e77d522b9c7fd0f941dcb0c02f8ff961324c8fcc0476`。
- r2 探针交付 SHA256：`7e2b2d1713b599563a652d7a38b15099e7ba8de8161fceda591d912d0b3dc0a8`。执行者后续确认 p9 使用 r2，实际日志与归档摘要见机器恢复 runbook。
- r2 仅修正探针 45 秒超时的 BaseException 传播与外层回收，六个本地故障注入检查通过；没有改变 MAKE_SOCK 或产品源码。短路径产品最近 30 个 CPU 模块测试通过，不能替代实机。
- 固定可信 LN / MatMul 的 recvmsg 212、recvmmsg 243 放行已获原授权，且明确不声称恶意 SCM_RIGHTS 文件描述符写隔离；其他规则未因此扩大。
- 保留用户 dirty 代码、Git index、旧证据及所有历史失败。不得删除、reset、公开 push 或用新 home 绕过旧状态。

## 以后恢复昇腾的最短流程

1. 先由主对话确认机器恢复和恢复范围，读取已补齐的机器恢复 runbook；当前不执行任何连接命令。
2. 只读核验原容器 / namespace / 路径 / 环境身份，以及 08 和 p9 的终态与真实释放证据；不改变旧记录。
3. MAKE_SOCK 仍未获准；需要先解决该明确权限决策。不能把诊断失败解释为授权。
4. 对新探针及精确摘要独立复审，再在新的独立目录进行一次真实 Manager / forkserver / TBE 验证，保留 stdout、stderr、exit 和自身子进程释放证据。旧 p9 不重跑。
5. 新探针全部通过、实际 source-ready 和独立复审成立后，经既有 Production API 创建新的 execution attempt。使用新原始时钟；不生成新候选、不续写 08 时钟。
6. 正式基线与候选继续沿 TUI -> Production API -> Client Runtime -> serialized queue / Gate。原失败帧透传，观察结果不得进入 graded 路径。

## 沐曦 C500 当前接续范围

先检查已有 MUSA / MetaX / C500 实现与本地可验证合同，复用生产路径。并行只读助手负责非秘密连接配置与历史实测梳理；本任务不重复扫描凭据。主对话最新确认：C500 密码认证需用户参与，实机暂停；不寻找替代登录、不提交聊天密码。正常认证与环境资格未确认前，不运行新模型、硬件探针或算子，不宣称实机通过。

本地检查已完成，现有能力、最小缺口与 focused 验证见 [C500 本地准备](C500_OFFLINE_PREPARATION_20261012.md)。运行时代码未修改；临时材料只放项目 `.tmp-real-agent/c500-local-preparation-20261012-01/`。机器入口与认证由主对话指定的只读助手核验，不在此保存凭据。
