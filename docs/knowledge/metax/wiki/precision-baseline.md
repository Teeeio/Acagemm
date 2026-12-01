# FP32 精度与库基线

状态：文档指导，未做硬件验证；整理日期：2026-10-12。

mcBLAS 的 GEMM 接口需核对矩阵存储布局、转置标志和 leading dimension。FP32 输入/输出类型不等于整个计算过程保持完整 FP32 精度；FAST 类计算模式可能允许降低精度。

本项目比较要求：对候选与基线核对相同输入、布局、输出、累加及精度策略。继续使用冻结测试的 IEEE 要求；不得为了曲线更好看而改成 TF32/FP16。mcBLAS 3.9.1 文档不能证明当前 PyTorch 或已安装 3.7.x 库实际选择了哪种数学模式。

成熟库值得作为同口径参照。参考实现性能较低时，先证明基线调用和计时正确，再讨论优化上限。此页未运行 mcBLAS 对照。

## 来源

- [1. 简介 — 沐曦通用GPU mcBLAS API参考](https://developer.metax-tech.com/api/client/document/preview/API%20%E5%8F%82%E8%80%83/mcBLAS%20API%E5%8F%82%E8%80%83/%E6%9B%A6%E4%BA%91C500%E7%B3%BB%E5%88%97/3.9.1/split_files/%E7%AE%80%E4%BB%8B.html)（3.9.1；来源 ID：`mcblas-c500-3.9.1-overview`）
- [2. 使用mcBLAS API — 沐曦通用GPU mcBLAS API参考](https://developer.metax-tech.com/api/client/document/preview/API%20%E5%8F%82%E8%80%83/mcBLAS%20API%E5%8F%82%E8%80%83/%E6%9B%A6%E4%BA%91C500%E7%B3%BB%E5%88%97/3.9.1/split_files/%E4%BD%BF%E7%94%A8mcblas_api.html)（3.9.1；来源 ID：`mcblas-c500-3.9.1-api`）

页面字节摘要见 [来源清单](../sources/manifest.json)。[返回索引](../index.md)。
