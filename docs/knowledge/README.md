# 本地冷启动知识资料

本目录保存可通过现有 Knowledge Import 预览、应用入口导入的资料包。
首批按沐曦官方 → Triton → CUTLASS → KernelWiki 的顺序整理，不运行模型或 GPU。

知识库落地的验收范围、真实闭环和接手边界见 [落地指导](LANDING_GUIDE.md)。
原始结果仍以该指导链接的既有 JSON 记录和冻结归档为准。

| 资料包 | 条数 | 内容 |
|---|---:|---|
| `cold-start-metax.json` | 7 | RMSNorm、RoPE、融合/量化、结果审读、mcTlass 协议、mcTriton 环境身份、C500 上游基准引用 |
| `cold-start-triton.json` | 4 | Softmax 融合、GEMM 分组复用、基础分块 GEMM 构造与精度/尾部边界、LayerNorm 归约 |
| `cold-start-cutlass.json` | 4 | tile 资源权衡、双缓冲、Split-K 总成本、基准解释 |
| `cold-start-kernelwiki.json` | 3 | SM90/SM100 访存、寄存器和流水线诊断 |
| `cold-start-pointwise.json` | 5 | SiLU 单块增量、Bias GELU 初建/列块增量、门控残差初建/单块增量 |

`sources-manifest.json` 记录固定提交、文件 SHA256、获取时间及许可和证据边界。
正文为机器整理的摘要；来源和适用条件已经核对，reviewed 不代表人工审核或设备验证。
`knowledgeMetadata.sourceEvidence` 另存固定版本原文摘录，含 `sourceIndex`、文件行号
`locator`、逐字 `text` 和 `hardwareIndependent`。摘录至多 4 项，每项不超过
1600 字符，定位不超过 200 字符；原文与摘要分开，不将摘要或本地推断标成引用。
首批原文文件均与既有 provenance 的 SHA256 一致，逐条摘录、行号与完整原文缓存
保存在 `output/knowledge-cold-start-20261022/local-evidence-retrieval-20261023-1/source-evidence-audit.json`。
后来补齐的两份量化 runner 原文及7段修订条目的逐字核对结果，保存在
`output/knowledge-cold-start-20261022/local-research-binding-20261023-1/evidence-coverage/`；
核对文件为 `source-excerpt-verification.json`。旧原文归档保持原样。
原文片段可能不完整，不能当作独立可运行 kernel、当前任务适用性或收益证明。

新增的 `triton-gemm-basic-blocked-construction` 独立补齐官方教程的基础输出块、寻址、K 迭代/点积和尾部写回；原 3 条 Triton 资料不变。教程是 FP16 示例，不能授权当前 float32 任务采用默认 TF32 或 FP16 输出。本机安装的 Triton 3.2.0 `dot` 精度原文另以安装包身份固定，未声称与上游 Git 字节相同；平台相关精度片段不作跨硬件原文投递。完整算法替换仅在现有修改合同允许时适用，不保证单因素隔离、Agent 采用或收益，不附带 grouping、split-K 或硬件调参。逐字核对、来源摘要及未验证边界在 `output/knowledge-cold-start-20261022/local-autonomous-20261024-1/source-construction-evidence/receipt.json`；这里只准备资料，未入库、未执行测试。

来源冲突也应保留在实际投递的原文中。RMSNorm 条目同时提供固定提交的乘
`rsqrt` 与除 `rsqrt` 两段，供核对差异；有疑点的参考不成为推荐公式或当前 oracle。
融合／量化条目分别交付动态 INT8 的输出 scale 数据流与 SiLU 的外部 scale
数据流；变量同名不证明来源或乘除约定相同。原文事实、整理者推论和当前任务
尚缺的契约分别表述，不用来源链接代替具体建议所需的原文，也不强制采用。
所有入库记录均为 human/guidance、unverified/human-guidance、publishable=false。
上游报告、测试代码存在和本项目实测分别表述；缺失条件保持未知。

设备无关内容只通过明确的 `hardwareIndependent.parts` 参与跨硬件召回；
不会同时带入设备参数或上游计时。KernelWiki 完整条目限定 NVIDIA SM90/SM100，
C500 上游基准引用不因设备名一致就取得当前测量资格。
跨硬件原文还须显式标为 `sourceEvidence[].hardwareIndependent=true`，且其
`sourceIndex` 已在 `applicability.hardwareIndependent.basis` 中；该标记只允许已审查
的抽象算法和机制片段，不放入专有编译参数或上游性能数。硬件专属片段保留原限制，
没有合适原文时保留缺口，不将整理者摘要补写成原文。

导入沿用 `POST /api/projects/:projectId/experiences/import/preview` 与
`import/apply`，请求分别为 `{material,author}` 和 `{material,preview,author}`。
使用原预览、原仓库 revision 和原 author 原子应用；相同内容再次预览应全为 unchanged。
TUI 的知识导入页可逐个选择上述 JSON。不要直接编辑运行时 experiences.json。

现有 Runtime 的默认选择器保留历史行为，读取新元数据时须使用已实现的统一选择策略。
本地资料维护配置保存在 `local-runtime.env`，用现有入口启动：

```bash
node --env-file=docs/knowledge/local-runtime.env client-runtime/local-server.mjs
```

该配置只启用统一知识选择并关闭自动推进；不启动 Mission、模型或设备测试。
本批写入原本地管理目录 `.operator-studio-local/runtime/experiences/`，
项目 `PRJ_6D6C612D6B65726E`（mla-kernels），没有新建项目或 Mission。

现有 `metax/` 四条历史 GEMM 资料及其入口保留；本批没有替换它们，也没有改旧实验归档。
本次本地执行及回读证据位于 `output/knowledge-cold-start-20261022/`。

方法条目可补充 `knowledgeMetadata.taskApplicability:{method,requiredChanges}`，
保留整理者的分类供查询提示和历史审计，不能提升来源验证等级，也不能证明当前
源码已经实现该建议。方法标识相同或修改维度相交，不作为语义硬排除依据。
当前源码和最近反馈用于寻找有关证据；源码摘要用于绑定版本，不能证明实现语义。
修改限制应与具体计划及实际变更核对，分类或自然语言判断不确定时保留说明。
诊断与前轮执行经验继续保留，召回为空也不要求强行采用。

范围仅为资料和数据；不新增服务、存储协议、测试队列或包装脚本。

允许投递的设备无关摘要应同时保留可检验的方法、必要前提和失败条件，
不能只剩禁止或安全提醒。待测建议不是当前设备的已验证事实；其计划使用、
实际源码应用和测量效果分别记录。仅重复冻结约束或未影响本轮变更时，
仍可明确声明未采用。资料修订沿用同一 key 的版本更新，不追改历史实验。

本地可行动性检查应先冻结场景，再调用现有 probe，并审读
`formatExperienceContext` 的实际投递内容。跨硬件视图只投递 `parts`，
不能用原条目的完整正文或 `procedure` 代替 Agent 实际收到的内容。
摘要应写明：适用及拒用条件、最小源码动作、可观察机制、否定条件与未知。
算子主题应有明确分隔（例如 `GEMM：`），避免中英文连写造成词匹配遗漏。
已有等价实现、前提不足和可信无收益都允许不改，不要求为验收采用资料。

正例应能指出值得验证的具体差异；负例应能解释为何不应重复同一改动。
逐条区分可执行假设、诊断价值、背景材料和误导内容；同主题命中不算收益。
当前 probe 不会从 `features[].basis` 自动理解源码：它使用显式特征和条件选择，
场景语义判断来自后续审读。该检查不调用模型或设备，不能证明实际 Agent
采用、编译结果或性能收益；只将有依据的假设交给后续实机验收。


本轮 pointwise 资料通过可选 `operators` 与 semanticContract/testSpec/source 摘要精确限定适用范围，算子同名不能替代公式、dtype、广播轴、舍入链与源码版本审查。字段缺席不迁移旧上下文，也不猜测计算结构。新 Mission 可复用相同语义/规格/源码；合同或源码变化后需重新审查，不把原条目自动扩展到其他变体。

SiLU 已融合父本只建议单个 BLOCK_SIZE 试验；Bias GELU 保留 exact erf/erfc，按 N 广播且不把 oracle 的 double z 误写为强制 float32；门控残差保留 s/p/out 的 float32 边界，FMA 是否吞舍入需独立编译/原 oracle 证据。初建材料绑定原 seed；未测试的已有融合候选拒绝重复初建，也不虚构优化轮或已提交测量事实。GELU 列块与 warps 的阈值联动须固定或避免跨越，不混作单因素。

官方原文、MIT/BSD 许可、20 段逐字核对及原任务身份保存在 `output/agent-capability-20261025/pointwise-knowledge-1/`。PyTorch 原文固定 tag v2.8.0，Triton 固定 c1641abbb17a80b8c9cad1fa05b4c70d6ac260ab；不声称与目标安装版字节或执行能力相同。知识整理和独立召回测试均不构成 Agent 采用、性能收益、知识因果或端到端批准。

本轮5条已通过现有 Experience API Service 的 preview/apply 在原本地目录入库：revision21→22、60→65个历史版本、17→22个当前项，原60版本逐项保留。持久库只读 probe 与独立回放的适用集合一致；DB/journal保持原摘要。入库和逐项审读证据见 `pointwise-knowledge-1/local-import-readback.json` 与该目录验收汇总。仅本地资料更新，云端旧库未部署，端到端继续暂缓。
