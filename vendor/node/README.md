# Bundled Node Runtime

复用 `scripts/install-bundled-node.sh` 和 `scripts/with-bundled-node.sh`，
按本机 Linux 架构选择固定官方包，不替换系统 Node。

| 本机 `uname -m` | 固定版本 / 文件 | SHA-256 |
| --- | --- | --- |
| `x86_64` / `amd64` | `v24.19.0` / `node-v24.19.0-linux-x64.tar.xz` | `14b342e71204f811bde6153be8e04b62aef63c236fef92b55f9c83154b409647` |
| `aarch64` / `arm64` | `v24.21.0` / `node-v24.21.0-linux-arm64.tar.xz` | `6ad1325edbdb5649c379b75a237147a666c95d4f9ae8d340fef2d1575d289ad2` |

x64 继续使用仓库已有包及原 `SHASUMS256.txt`。ARM64 包目前未随本地主树
提供；在可联网环境下载 [官方固定版本包](https://nodejs.org/dist/v24.21.0/node-v24.21.0-linux-arm64.tar.xz)
（30,843,004 bytes），按 [官方校验表](https://nodejs.org/dist/v24.21.0/SHASUMS256.txt)
核验上表 SHA-256，再把原始压缩包传入本目录。不要改名替换另一架构的包，
也不要复制 Windows/x64 的 `node_modules` 到 ARM64。

```bash
# Linux ARM64 获准容器内；vendor/node 中已有对应包后执行
bash scripts/install-bundled-node.sh
bash scripts/with-bundled-node.sh npm ci --ignore-scripts --include=dev --include=optional --no-audit --fund=false
bash scripts/with-bundled-node.sh npm run verify:linux-compatibility
```

Node 解包到项目内 `.local-c500-node/node-v<version>-linux-<arch>`；
`OPERATOR_BUNDLED_NODE_HOME` 可指定新的项目内安装根；相对路径始终基于项目根，
绝对路径也须位于项目物理根内。需有 `realpath`；写入前拒绝父目录链接越界，
执行前拒绝安装目录/bin/Node 链接及 npm/npx 外部链接，保留官方内部 npm 链接。
bin/npm、bin/npx 必须完整、可执行且目标在同一安装内；缺失入口会使 wrapper
失败，现有安装保留，不退到系统 PATH 的 npm/npx。
原环境变量名和默认目录保持，不再接受项目外安装根。在 910B 实验环境将它、
HOME、TMPDIR 和 npm 缓存放在获准的 `/public-flash/wzp` 实验根。
installer 在解包前校验压缩包，并在任何 Node 执行前检查 ELF 64 位、小端和
机器类型；已有安装也接受同样检查，再核对版本与 npm。
`--print-install-dir` 同样校验/安装，只将已校验路径写到 stdout，供 wrapper 复用。

缺包或不匹配时显示中文原因、对应官方地址/校验值和下一步，未登记的架构
保持拒绝。脚本不自动联网、不跨架构 fallback；现有不完整安装会保留，
可选新项目目录重试。仅清理本次创建的临时目录；清理失败显示路径并保留，
不掩盖原错误。

`node-modules-linux-x64.tar.gz` 仍仅供原 x64 launcher 路线使用。ARM64 需在
ARM64 环境按锁文件准备依赖；910B launcher 要求项目本地 Ink 和
`@esbuild/linux-arm64`。Node/npm 可运行及 Linux CPU 检查通过不代表 NPU
就绪；设备、Agent、独立 oracle 和正式算子准入通过后，才使用现有
`npm run tester:ascend910b` 产品入口。
