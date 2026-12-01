# 接入下一轮 C500 GEMM 迭代

状态：文档指导，未做硬件验证；整理日期：2026-10-12。

本次整合补充可执行的调参方向与诊断方法，没有新增硬件测量。现有三轮追加实验保持原始数据，不回填或改写收益。

下一轮使用顺序：核对版本和基线口径 → 用当前 seed 作为对照 → 选择一个核内调参假设 → 编译并通过原有正确性矩阵 → 按原有三个 profile 计时 → 保存源码、配置、证据和结论。若条件允许，再用工具解释瓶颈。

四条机器可读建议限定 `operator=gemm`、`hardware=c500`，以普通人工指导类型入库。它们保持 unverified、publishable=false，不冒充自动采集的成功经验。经验配额、相关性和轮次冻结仍由产品决定；过去已冻结轮次不会因导入而改变。

## 来源

- [3. 功能支持 — 沐曦通用GPU mcTriton用户指南](https://developer.metax-tech.com/api/client/document/preview/AI%20%E5%BA%94%E7%94%A8%E5%BC%80%E5%8F%91%E5%8F%82%E8%80%83/mcTriton%E7%94%A8%E6%88%B7%E6%8C%87%E5%8D%97/%E6%9B%A6%E4%BA%91C500%E7%B3%BB%E5%88%97/3.7.0.x/split_files/%E5%8A%9F%E8%83%BD%E6%94%AF%E6%8C%81.html)（3.7.0.x；来源 ID：`mctriton-370-features`）
- [3. 功能支持 — 沐曦通用GPU mcTriton用户指南](https://developer.metax-tech.com/api/client/document/preview/AI%20%E5%BA%94%E7%94%A8%E5%BC%80%E5%8F%91%E5%8F%82%E8%80%83/mcTriton%E7%94%A8%E6%88%B7%E6%8C%87%E5%8D%97/%E6%9B%A6%E4%BA%91C500%E7%B3%BB%E5%88%97/3.9.1/split_files/%E5%8A%9F%E8%83%BD%E6%94%AF%E6%8C%81.html)（3.9.1；来源 ID：`mctriton-391-features`）

页面字节摘要见 [来源清单](../sources/manifest.json)。[返回索引](../index.md)。
