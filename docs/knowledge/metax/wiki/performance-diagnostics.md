# 区分提交开销与核内瓶颈

状态：文档指导，未做硬件验证；整理日期：2026-10-12。

mcTracer 的时间线可关联 Runtime API 与 GPU kernel，适合观察主机提交间隙。mcProfiler 的资源和性能指标用于分析访存、计算与调度。先确认目标版本的工具、权限及采样条件，再决定诊断命令。

本项目计时建议：CPU 调用耗时、Event 包围整个 run 的时间和 GPU kernel 时间分别记录。Event 区间可能包含提交间隙，不能自动标成纯核时间；仅凭 CPU 时间降低也不能证明核函数加速。

插桩或采样用于解释瓶颈。正式迭代数据仍使用原来的无插桩测试；诊断结果不能替换正确性判定和正式性能证据。3.9.1 工具在本次远端测试环境 3.7.1.5 环境的安装和兼容性尚未核验。

## 来源

- [1. 概述 — 沐曦通用GPU mcProfiler用户手册](https://developer.metax-tech.com/api/client/document/preview/%E6%80%A7%E8%83%BD%E6%B5%8B%E8%AF%95%E5%8F%8A%E5%88%86%E6%9E%90%E5%B7%A5%E5%85%B7/mcProfiler%E4%BD%BF%E7%94%A8%E6%89%8B%E5%86%8C/%E6%9B%A6%E4%BA%91C500%E7%B3%BB%E5%88%97/3.9.1/split_files/%E6%A6%82%E8%BF%B0.html)（3.9.1；来源 ID：`mcprofiler-c500-3.9.1-overview`）
- [2. mcProfiler — 沐曦通用GPU mcProfiler用户手册](https://developer.metax-tech.com/api/client/document/preview/%E6%80%A7%E8%83%BD%E6%B5%8B%E8%AF%95%E5%8F%8A%E5%88%86%E6%9E%90%E5%B7%A5%E5%85%B7/mcProfiler%E4%BD%BF%E7%94%A8%E6%89%8B%E5%86%8C/%E6%9B%A6%E4%BA%91C500%E7%B3%BB%E5%88%97/3.9.1/split_files/mcprofiler.html)（3.9.1；来源 ID：`mcprofiler-c500-3.9.1-usage`）
- [1. 概述 — 沐曦通用GPU mcTracer用户手册](https://developer.metax-tech.com/api/client/document/preview/%E6%80%A7%E8%83%BD%E6%B5%8B%E8%AF%95%E5%8F%8A%E5%88%86%E6%9E%90%E5%B7%A5%E5%85%B7/mcTracer%E4%BD%BF%E7%94%A8%E6%89%8B%E5%86%8C/%E6%9B%A6%E4%BA%91C500%E7%B3%BB%E5%88%97/3.9.1/split_files/%E6%A6%82%E8%BF%B0.html)（3.9.1；来源 ID：`mctracer-c500-3.9.1-overview`）
- [2. mcTracer — 沐曦通用GPU mcTracer用户手册](https://developer.metax-tech.com/api/client/document/preview/%E6%80%A7%E8%83%BD%E6%B5%8B%E8%AF%95%E5%8F%8A%E5%88%86%E6%9E%90%E5%B7%A5%E5%85%B7/mcTracer%E4%BD%BF%E7%94%A8%E6%89%8B%E5%86%8C/%E6%9B%A6%E4%BA%91C500%E7%B3%BB%E5%88%97/3.9.1/split_files/mctracer.html)（3.9.1；来源 ID：`mctracer-c500-3.9.1-usage`）

页面字节摘要见 [来源清单](../sources/manifest.json)。[返回索引](../index.md)。
