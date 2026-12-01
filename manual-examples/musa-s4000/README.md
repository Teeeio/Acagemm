# MTT S4000 实机两轮样例

用 Acagemm 的 Production API、Mission、串行队列和 Accept Gate 在 MTT S4000 上测试 FP32 affine_relu。样例的目标是验证两轮闭环，可读到每个候选的正确性、测量与反馈。延迟由该机实测，能否加速以回执为准。

## 模力方舟镜像

平台选择器中的镜像为 `TileLang 0.1.8 / Python 3.10 / MUSA 4.3.5`。
本次实机准入读取到 Python 3.10.12、PyTorch 2.9.0、Torch MUSA
2.9.0+8432052、MUSA 工具包 4.3.6 和驱动 3.3.5-server。相同镜像启动后可用
以下设置跑设备准入。使用其他镜像时，填入该实例的实测版本。

```bash
export OPERATOR_MUSA_VERSIONS_JSON='{"python":"3.10.12","torch":"2.9.0","torch_musa":"2.9.0+8432052","musa":"4.3.6","driver":"3.3.5-server"}'
```

## 运行

在有 Node.js 20+、npm、Git、Claude Code 和可用 PyTorch/MUSA 的 Linux S4000 容器中，从仓库根执行。先按 [MUSA Runner 环境说明](../../tools/musa/README.md) 选中该机的 Python 和精确版本配置。运行时状态和证据写入新目录。

```bash
npm ci
export OPERATOR_GPU_PYTHON="$(command -v python)"
export OPERATOR_ALLOW_SHARED_ACCELERATOR=1
npm run tester:musa -- doctor --json  # 需要先设置 OPERATOR_MUSA_VERSIONS_JSON
attempt="$(mktemp -d "${TMPDIR:-/tmp}/acagemm-musa.XXXXXXXX")/trial"
node manual-examples/musa-s4000/prepare.mjs "$attempt"
node scripts/run-lean-iteration.mjs --check-config "$attempt/lean.json"
export LOCAL_C500_TESTER_HOME="$attempt/runtime-home"
export LOCAL_C500_API_PORT=4275
```

**固定候选短测。** 使用本机 Claude Code CLI 与回环上的脚本响应。无需模型账户和 API 密钥。首轮读取源后移除多余的 clone。第二轮先读取首轮冻结反馈，再提交使用 scaled-add 的不同源码。测试、计时和反馈走真实的 MUSA 生产路径。样例用 Claude Code 原生 Read、Write 和产品的 submit_candidate 记录两次真实源码提交。验证脚本核对提交回执与第二轮冻结的首轮反馈。模型生成或优化能力须另行实测。

```bash
node manual-examples/musa-s4000/fixture.mjs "$attempt/lean.json"
node manual-examples/musa-s4000/verify-run.mjs "$attempt/evidence"
```

**使用自己的模型。** 用自己的本机 Claude Code 登录，或在当前会话配置已授权的 Anthropic 兼容服务。新建一次独立的 attempt，重新运行准备步骤。账户由组员自己配置。保留本次 runtime-home，验证脚本会从中读取第二轮冻结的反馈。

```bash
export OPERATOR_RUNTIME_MODE=claude-code
export OPERATOR_TEST_BACKEND=local-musa
export OPERATOR_AUTO_TICK=1
node scripts/run-lean-iteration.mjs "$attempt/lean.json"
node manual-examples/musa-s4000/verify-run.mjs "$attempt/evidence"
```

样例冻结 4 个正确性类和 2 个基准形状。正确性由 CPU float64 独立计算；输入由 runner 搬到 MUSA，性能基线和候选都使用设备张量与 MUSA Event。预热 3 次、计时 10 次是本样例的短测口径。两轮候选不得修改输入、独立参考或冻结规格。回执中保留各场景延迟与收敛状态，结果为开发证据。
