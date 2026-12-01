# 手工测试素材

从 TUI 的“项目目录”进入 `manual-examples/softmax`。

- `run.py`：可优化的初始实现。
- `oracle.py`：独立正确性参考、固定测试输入和 PyTorch 性能基线。
- `配置说明.txt`：Mission 字段及手动迭代步骤。

这两个 Python 文件是现有 OP09 素材的原样副本，不含测试回执、经验库或凭据。
TUI 提交 Mission 时复制素材，Agent 只改 Mission 工作区。

## Ascend910B Softmax

`softmax-ascend910b/` 是单独的 NPU3 素材入口，见其 [README](softmax-ascend910b/README.md)。
正确性使用独立 CPU float64 参考；性能基线在 NPU 输入上调用 `torch.softmax`。
原 `softmax/` NVIDIA 素材保持不变。新素材仅完成本地 CPU 接口与数值检查，尚未完成 NPU 实测。
