# GEMM 流水线与调参

状态：文档指导，未做硬件验证；整理日期：2026-10-12。

mcTriton 提供 `pipeline` 与 `scenario` 编译配置。`basic` 和 `cpasync` 的缓冲位置及资源代价不同；`num_stages` 增大不保证加速。Triton 3.0 的扩展参数放在 `triton.Config` 的配置字典中，与 2.1 的写法不同。

对现有 GEMM 的建议搜索轴：tile M/N/K、warp、stage、pipeline，再按适用条件比较 `storeCoalesce` 等 scenario。每个候选记录完整配置；先检查编译和正确性，再测三个既定 profile。搜索集合是后续实验计划，不是已验证最优参数。

先建立单因素对照，再扩大组合；保留边界 mask、stride 和 IEEE 约束。只有 dispatcher 变化而核内代码、编译配置未变时，不能把收益描述成核内计算优化。

## 来源

- [3. 功能支持 — 沐曦通用GPU mcTriton用户指南](https://developer.metax-tech.com/api/client/document/preview/AI%20%E5%BA%94%E7%94%A8%E5%BC%80%E5%8F%91%E5%8F%82%E8%80%83/mcTriton%E7%94%A8%E6%88%B7%E6%8C%87%E5%8D%97/%E6%9B%A6%E4%BA%91C500%E7%B3%BB%E5%88%97/3.7.0.x/split_files/%E5%8A%9F%E8%83%BD%E6%94%AF%E6%8C%81.html)（3.7.0.x；来源 ID：`mctriton-370-features`）

页面字节摘要见 [来源清单](../sources/manifest.json)。[返回索引](../index.md)。
