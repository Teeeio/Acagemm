# 昇腾测试恢复说明

记录时间：2026-10-12 02:54 UTC。用户已通知昇腾机器暂不可用，暂停全部连接、探测与重试，先转沐曦。本文依据云端执行者已取得的原件整理，未重新访问机器。不含密码、登录 token 或 API 凭证。以下命令只作恢复记录，本次没有执行。

## 1. 入口与操作边界

- 正式 JumpServer Luna：https://bastion.aiops.baai.ac.cn/luna/
- 资产：`bm-ctyun-wq-zone1-d-910b4-64g-0-10`，地址 `10.0.0.10`。
- 唯一使用的原容器：`acagemm-tilelang-replica-20261011-0713`。
- 完整 ID：`8e134b328e21945c0fedd0bf92350ee9d07c1d791485b596fb40da031d90ae88`。
- 所有实验写入仅在该容器内 `/public-flash/wzp`。仅 NPU 3；其他卡、容器与任务不碰。
- 原 mount namespace：`mnt:[4026548028]`。重启后若变化，必须重新核验实际身份与准入，不能手改已有 pins。
- 镜像历史名称（主对话另行提供）：`harbor.baai.ac.cn/flagtree/flagtree-ascend3.5-910b-py311-cann9.0.0-ubuntu22.04-aarch64:202606-torch2.9.0-base`。这不是本次重新 inspect 的结果；镜像 ID 未可靠记录。恢复后仅用下列 `docker inspect` 复核，不猜测、不拉取或替换镜像。
- 已核安装：Python `/usr/local/python3.11.15/bin/python3`；torch `2.9.0+cpu`、torch_npu `2.9.0.post2`、CANN `9.0.0`。
- 每个实验的 Node 为本目录 `toolchain/node`；122893672 bytes，SHA256 `0f8949d1028f6d61506b2d5bc57e7e6fe893d7b1997509b7847294fc9c616584`。

正常重连流程（仅机器恢复可用后）：打开上述正式入口，正常登录；搜索资产 `910b4-64g`，核完整名称/IP，打开 Web 终端；在宿主终端只做必要的 Docker 身份查询与进入原容器。然后核 mount、用户与容器身份，才可做项目操作。旧浏览器 tab ID 不稳定，不能依赖；会话不永久有效，凭证到期需正常登录，不能修改服务端策略或绕过登录。

```sh
# 宿主：仅查询指定原容器，然后进入。不要在宿主运行实验。
docker inspect --format '{{.Id}} {{.Name}} {{.Config.Image}} {{.Image}} {{.State.Status}}' 8e134b328e21
docker exec -it 8e134b328e21 bash

# 以下均在原容器内执行；先核身份。
id
readlink /proc/self/ns/mnt
pwd
date -u +%FT%TZ

# 常用只读观察：完整 npu-smi 输出中只判断 NPU 3，不操作其他卡。
npu-smi info
# 不用 npu-smi info -i 3：该版本无 -t 参数会只返回用法。
ss -ltnp
# 仅指定目录读原件；勿打印包含认证配置的整个 control 目录。
cat /public-flash/wzp/p9/probe.exit.txt
cat /public-flash/wzp/p9/probe.stdout.jsonl
cat /public-flash/wzp/p9/probe.stderr.log
```

不要执行 prune/rm/stop/kill 清理旧容器、服务或任务。不得手改时钟、准入 pins、回执、原任务结果；不得用 CLI exit 0 代替正确性、性能稳定性和释放证据。

## 2. 已有真实算子结果

- **02 固定 Softmax 基线**：真实24/24、3 profiles、双释放；无模型优化。
- **03 Softmax 一轮**：真实模型生成并经产品 Mission/queue 测量，baseline/candidate 均24/24、各3稳定 profiles、共4份释放回执；round closed、产品采纳/currentBest冻结。候选仍是与基线相同的 `torch.softmax`，不能将差异称为可靠优化收益。primary p50 baseline 114.7599965 μs / candidate 112.8999963 μs；primary p95 反而 +7.00%。publication blocked，experienceCollection skipped。
- **04 MatMul**：baseline24/24且3稳定 profiles；候选对两FP32输入 format_cast(29) 后 torch.mm，首例失败，`ModuleNotFoundError: tbe`；1执行/0通过/23跳过，无候选性能。settle执行且round_counted=1，但roundClosed=false；4份回执释放。
- **05 LayerNorm**：源码就绪；原生成候选完成后的 harness cleanup 合同修正已审，但原时间窗到期，未 prepare/未运行NPU。原生成证据完整保留。
- **07 严格 LayerNorm 复用 attempt**：baseline24/24、3稳定 profiles；候选首例因 TBE 初始化中 psutil 网络接口读取 EPERM 失败；无候选性能，4份释放回执；未完成round closure。
- **08 受信固定 LayerNorm 复用 attempt**：baseline24/24；仅原固定候选按用户许可放开 recvmsg/recvmmsg。候选首例失败，外层 EC0009/Manager instantiation failed，完整内层为 `OSError: AF_UNIX path too long`。原 work111字节，运行源映射 TMPDIR129字节。1执行/0通过/23跳过，无候选性能；settle reject/evidence_not_settled、roundClosed=false；4份回执释放，candidate receipt 明确 `receivedFdWriteIsolation=not-claimed`。
- **06 Attention**：仅源码预部署，无模型/prepare/NPU数据。

所有旧 attempt 时钟均已到期。08 Mission `MIS_ATTEMPT_C2DD671B70F46B43E57619CB`，原窗口00:33:01.237→01:03:01.237 UTC，不能续钟或原地重测。

## 3. 兼容性诊断与最后阻塞

1. 镜像实际安装 TBE。原 `-I -S` runner 遗漏 CANN Python 路径，后已修路径可见性。
2. 私有 HOME/TVM 缓存路径解决只读初始化目录问题。
3. 用户已明确许可仅固定 LN/MatMul 候选放开 recvmsg212/recvmmsg243；仅此范围，其他任务与默认严格模式不变。相应独立 TBE 导入探针成功。
4. 08遇 Unix socket 路径过长。短路径修订改为 task/.t，在新短根 a9/p9 做等价小探针。
5. **p9 短路径探针真实失败**：TMPDIR73字节，预计 listener105字节；direct bind及forkserver均 `PermissionError EACCES13`，Manager子进程exit1导致EOFError；TBE导入成功。实际 Landlock workFs5554，`makeSockAllowed=false`。这支持现有路径 socket 创建权限阻塞，不是继续猜测其他 syscall。
6. p9 exit1；PID9603已不存在，namespacesUnchanged=true，release.released=true，children/unknown为空，自己的残留子进程已回收。未执行candidate/NPU、未创建新attempt。

**MAKE_SOCK 尚未获用户批准。** 先前 recvmsg/recvmmsg 许可不能自动覆盖它。依赖的新探针与正式执行暂停。a9源码就绪不等于运行准入通过。

## 4. 目录、源码与原包

所有下列根均位于容器 `/public-flash/wzp/`，原样保留：

| 根目录名 | 最后状态 / 端口 |
|---|---|
| acagemm-in-container-baseline-20261011-02 | 固定基线，旧服务42851，曾PID5316 |
| acagemm-softmax-one-round-20261011-03 | 一轮完成，旧服务42853，曾PID6120 |
| acagemm-matmul-one-round-20261011-04 | 候选失败，旧服务42855，曾PID7273 |
| acagemm-layernorm-one-round-20261011-05 | 未启动源码及过期生成证据，拟42857 |
| acagemm-attention-one-round-20261011-06 | 未启动源码，拟42859 |
| acagemm-layernorm-reuse-20261012-07 | 严格候选失败，旧服务42861，曾PID8197 |
| acagemm-layernorm-trusted-reuse-20261012-08 | 受信候选失败，旧服务42863；最后现场观察00:53 UTC时PID8919存活 |
| a9 | 新短路径源码，拟42865；无control/tasks/runtime/Mission，未prepare/serve |
| p9 | 单次短路径探针及原日志，已失败并释放，不重跑 |
| acagemm-short-temp-delivery-20261012-01 | r2的7个原文件子集、原压缩传输包与stage日志 |
| acagemm-cann-path-check-20261011-01 / -02 | 早期只读/私有work失败探针，保留 |
| acagemm-cann-path-check-20261012-03 | recvmsg对照TBE导入通过，保留 |

以上 PID/端口是历史观测，机器恢复后不能假定仍活着或端口空闲。其他 delivery、源码备份与旧日志也不删除。

**08源码**：full `ea9548590e3288183c80b6c11a8467484008b5b498b972bfd08974134bde6da5`；boundary `2031d9da26d68abd369fff51feb229503d2c1f3039fd100911df5d40109d702c`。
受信固定模式包 Library `libfile_c569b7c4d1f48191b6c69095e254ed30`，144697bytes，ZIP SHA `9715bc16070c6ec207b9af22fa18cc596ef1e926f46ee134381f48071eb3f8e3`。

**a9源码（267/63 manifest逐文件通过）**：full `94469991510ce201be29fbccf4967c0555a35691e12117dd5c44c3f66ff34f64`；boundary `738bd2be2de8403355ce04c7c698d0bad521ff6a991d44695866e0a0503cb7f4`。
短路径 **r2** Library `libfile_4b8d85ce5e248191b85c354f3d1c3083`，58775bytes，ZIP SHA `fd93569f6bbdf23046b8e77d522b9c7fd0f941dcb0c02f8ff961324c8fcc0476`。probe.py SHA `7e2b2d1713b599563a652d7a38b15099e7ba8de8161fceda591d912d0b3dc0a8`。只修总超时，MAKE_SOCK仍禁；不要误用r1。

**06未启动源码**：full `683914d7e7e6cc2fb3f48c60dff47b113ad6bb67869270ce3e1487ecf9092198`；boundary `732dbf33848c377ce44c2c79f808f7f5c73efef37efe7604c195b7c088213fee`。不是a9短路径/受信配置，不可混用。

## 5. 云端已核证据位置

以下相对于云工作区 `/workspace/scratch/3ddadbbc7e34`，用于恢复工程工作，不是远端昇腾路径：

- `one-round-03-exact/original/`、`one-round-04-exact/original/`、`one-round-07-exact/original/`：完整真实结果、回执与日志。
- `one-round-08-exact/original/`：34个原件，含双方result、4receipt、ready/plan/config、完整runner/CLI日志；`remote-sha256.json`逐文件核验。原归档107404bytes，SHA `b305873c1d2bde4e62c730ade8364ec2d48e3033e57598bb5f4d7ec77d39b374`。
- `short-temp-probe-exact/`：p9 stdout/stderr/exit/PID/起止时间/post与stage原回执；归档3296bytes，SHA `4ae41484fdb4a68318708b5cdccd5059641640331aa344c6bef38ce202642a81`。
- `cann-recvmsg-import-exact/`：受限TBE导入通过原件。
- `review-short-temp-r2/`：正式r2原ZIP与解包文件；`review-fixed-trusted-reuse/`：08源码原包/合成源码。
- `one-round-04-exact/environment-diagnostic-2236.json` 及同目录各NPU API文档：安装包静态信息，无需恢复时重新执行计算。

## 6. 下次最小恢复顺序

1. 等用户确认昇腾可用；当前停止，不自动重连。
2. 通过正式入口正常认证，核原资产/容器/镜像/目录身份；凭证失效正常登录。只读核现有进程、端口和NPU3；不停止旧服务。
3. 先解决 **MAKE_SOCK 明确批准** 和对应新最小补丁独立审查。当前未授权，不提前放宽。若批准，仅新fresh诊断副本/私有任务目录范围，保留其他策略，不动08/p9原件。
4. 固定小探针必须同时证明短路径bind、Manager、forkserver、TBE通过、实际PID/自有后代释放、命名空间不变。失败即保留原错误并停，不盲目扩大权限。
5. 通过后再验证新源码pins、接收端与端口，提交真实sourceReady。由正式产品API创建合法新execution attempt复用原冻结候选（maxModel0）；不再生成模型、不改旧clock，不把诊断当性能证据。
6. 新envelope/approval原字节窄审通过后，按新审定root/port的生产 prepare-trusted-reviewed-operator → serve → 同Mission独立baseline → 核24/24、稳定profile及双release → candidate一次自动settle。沿用原生产门禁，任何一步失败停留证；一次性后台脚本须独占标记，避免WebSocket重连造成重复提交。
7. 回收原result/4receipt/feedback/round/currentBest/Gate/日志，区分计算通过、稳定性能、产品采纳和可发布数据。Softmax同实现差异不可包装成优化收益；MatMul/LN至此仍无候选优化数据。
