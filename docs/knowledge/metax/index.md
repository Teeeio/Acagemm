# 沐曦 C500 开发与优化知识补充

已整合 [沐曦官方文档中心](https://developer.metax-tech.com/doc)：建立 **66 个文档入口**的目录，选读 **9 个章节页面及 1 个目录页面**，整理 **6 篇主题指导**和 **4 条 C500 GEMM 经验**。整理日期：2026-10-12。

此补充由本项目维护，独立于 NVIDIA KernelWiki；保留官方来源、文档版本、获取时间和页面 SHA-256。原始手册在官方网站，不复制全文。

## 主题

- [版本与硬件边界](wiki/version-boundary.md)
- [GEMM 流水线与调参](wiki/gemm-tuning.md)
- [FP32 精度与库基线](wiki/precision-baseline.md)
- [Autotune 缓存与环境变量](wiki/autotune-cache.md)
- [区分提交开销与核内瓶颈](wiki/performance-diagnostics.md)
- [接入下一轮 C500 GEMM 迭代](wiki/experiment-use.md)

## 来源与使用

- [全部 66 个官方文档入口](catalog.md) / [机器可读目录](sources/catalog.json)
- [已选读页面与 SHA-256](sources/manifest.json)
- [可导入经验包](experience-pack.json) / [验证和 API 导入方法](tools.md)
- [模块维护约定](README.md)

本次远端测试环境实验环境为 MACA 3.7.1.5、mcTriton 3.0.0；已选读文档包含 3.7.0.x 和 3.9.1。3.9.1 的 C50X FP32 MMA 说明不能替代本次远端测试环境编译验证。适用范围在各条指导中标明。

经验包使用产品现有普通 Experience API。导入记录是 **未验证指导**，不构成硬件性能证据，也不改变既有轮次。实际入库状态以 API 导入回执为准；离线检查不代表已经入库。

## 维护

更新官方来源后，保留新的获取时间和原始字节摘要；复核版本与相关章节，再执行 `python docs/knowledge/metax/build-supplement.py` 重建索引和经验包。用 `node docs/knowledge/metax/verify-pack.mjs --verify` 检查真实经验契约和目标隔离。目录只是导航；未读条目不得标成已验证经验。
