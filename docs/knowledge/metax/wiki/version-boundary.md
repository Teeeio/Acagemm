# 版本与硬件边界

状态：文档指导，未做硬件验证；整理日期：2026-10-12。

本次机器记录为 C500 计算切片（25% 算力、16000 MiB）、MACA 3.7.1.5、mcTriton 3.0.0。文档站的 mcTriton 历史入口为 3.7.0.x，当前入口为 3.9.1；历史入口接近当前软件家族，但不是 3.7.1.5 的精确兼容声明。

使用建议：先核对安装包、编译器后端和实际编译产物，再选用文档参数。3.9.1 的 C50X 数据类型表注明 FP32 `tl.dot` 支持 MMA；不能据此证明本次远端测试环境 3.7.1.5 的某个候选已经生成 MMA，也不能反向断言 C500 的 FP32 必然走普通 FMA。

不要将 SM90/SM100 的 TMA、WGMMA、tcgen05、warp 数量或共享内存数值当成 C500 硬件事实。当前资料没有给出该切片可直接使用的最佳 tile 配置。

## 来源

- [3. 功能支持 — 沐曦通用GPU mcTriton用户指南](https://developer.metax-tech.com/api/client/document/preview/AI%20%E5%BA%94%E7%94%A8%E5%BC%80%E5%8F%91%E5%8F%82%E8%80%83/mcTriton%E7%94%A8%E6%88%B7%E6%8C%87%E5%8D%97/%E6%9B%A6%E4%BA%91C500%E7%B3%BB%E5%88%97/3.7.0.x/split_files/%E5%8A%9F%E8%83%BD%E6%94%AF%E6%8C%81.html)（3.7.0.x；来源 ID：`mctriton-370-features`）
- [3. 功能支持 — 沐曦通用GPU mcTriton用户指南](https://developer.metax-tech.com/api/client/document/preview/AI%20%E5%BA%94%E7%94%A8%E5%BC%80%E5%8F%91%E5%8F%82%E8%80%83/mcTriton%E7%94%A8%E6%88%B7%E6%8C%87%E5%8D%97/%E6%9B%A6%E4%BA%91C500%E7%B3%BB%E5%88%97/3.9.1/split_files/%E5%8A%9F%E8%83%BD%E6%94%AF%E6%8C%81.html)（3.9.1；来源 ID：`mctriton-391-features`）

页面字节摘要见 [来源清单](../sources/manifest.json)。[返回索引](../index.md)。
