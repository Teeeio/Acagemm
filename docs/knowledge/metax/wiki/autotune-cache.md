# Autotune 缓存与环境变量

状态：文档指导，未做硬件验证；整理日期：2026-10-12。

指南提供 `TRITON_ENABLE_PERSISTENT_AUTOTUNE_CONFIGS` 与 `TRITON_AUTOTUNE_CONFIG_PATH`，用于持久化调优结果。它们与 GPU 上常驻执行的 persistent kernel 是不同概念。

本项目建议将设备/切片、软件版本、dtype、shape、layout、内核源码及配置摘要纳入缓存隔离与记录，避免跨环境复用结果。首次调参时间与稳态计时分开；正式数据沿用固定 warmup 和采样数。

`TRITON_DISABLE_SWIZZLE=1` 会关闭共享内存 swizzle。只能作为有假设的受控诊断变量，不能把“关闭”当成通用加速建议。任何环境变量变化都应进入候选记录。

## 来源

- [3. 功能支持 — 沐曦通用GPU mcTriton用户指南](https://developer.metax-tech.com/api/client/document/preview/AI%20%E5%BA%94%E7%94%A8%E5%BC%80%E5%8F%91%E5%8F%82%E8%80%83/mcTriton%E7%94%A8%E6%88%B7%E6%8C%87%E5%8D%97/%E6%9B%A6%E4%BA%91C500%E7%B3%BB%E5%88%97/3.7.0.x/split_files/%E5%8A%9F%E8%83%BD%E6%94%AF%E6%8C%81.html)（3.7.0.x；来源 ID：`mctriton-370-features`）
- [4. 常用环境变量 — 沐曦通用GPU mcTriton用户指南](https://developer.metax-tech.com/api/client/document/preview/AI%20%E5%BA%94%E7%94%A8%E5%BC%80%E5%8F%91%E5%8F%82%E8%80%83/mcTriton%E7%94%A8%E6%88%B7%E6%8C%87%E5%8D%97/%E6%9B%A6%E4%BA%91C500%E7%B3%BB%E5%88%97/3.7.0.x/split_files/%E5%B8%B8%E7%94%A8%E7%8E%AF%E5%A2%83%E5%8F%98%E9%87%8F.html)（3.7.0.x；来源 ID：`mctriton-370-env`）

页面字节摘要见 [来源清单](../sources/manifest.json)。[返回索引](../index.md)。
