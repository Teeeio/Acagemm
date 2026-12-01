"""Build local navigation and guidance from reviewed source identities.

Does not download manuals, edit Runtime state, or run a model/benchmark.
"""
import json
from pathlib import Path

ROOT = Path(__file__).resolve().parent


def read(name):
    return json.loads((ROOT / name).read_text(encoding='utf-8-sig'))


def write(name, value):
    dest = ROOT / name
    dest.parent.mkdir(parents=True, exist_ok=True)
    if not isinstance(value, str):
        value = json.dumps(value, ensure_ascii=False, indent=2) + '\n'
    dest.write_text(value, encoding='utf-8')


sources = [read(f'source-reviews/{key}.json') for key in (
    'mctriton-370-features', 'mctriton-370-env', 'mctriton-391-features', 'mcpytorch-391-index')]
sources[-1]['reviewStatus'] = 'reviewed-navigation-only'
sources[-1]['reviewedSections'] = ['Table of contents only; no PyTorch backend behavior inferred']
tooling = read('source-reviews/tooling.json')
sources.extend(page for doc in tooling['documents'] for page in doc['pages'])
by_id = {source['id']: source for source in sources}
assert len(by_id) == 10
write('sources/manifest.json', {
    'schema': 'operator-studio.metax-reviewed-sources/v1',
    'officialCatalog': 'https://developer.metax-tech.com/doc',
    'reviewedOn': '2026-10-12',
    'hashScope': 'SHA-256 of fetched raw public response bytes; manuals are not redistributed',
    'hardwareValidated': False, 'publishable': False,
    'sources': sources,
})


def refs(*ids):
    return '\n'.join(f"- [{by_id[key]['title']}]({by_id[key]['url']})（{by_id[key]['version']}；来源 ID：`{key}`）" for key in ids)


pages = [
    ('version-boundary', '版本与硬件边界', ['mctriton-370-features', 'mctriton-391-features'], '''本次机器记录为 C500 计算切片（25% 算力、16000 MiB）、MACA 3.7.1.5、mcTriton 3.0.0。文档站的 mcTriton 历史入口为 3.7.0.x，当前入口为 3.9.1；历史入口接近当前软件家族，但不是 3.7.1.5 的精确兼容声明。

使用建议：先核对安装包、编译器后端和实际编译产物，再选用文档参数。3.9.1 的 C50X 数据类型表注明 FP32 `tl.dot` 支持 MMA；不能据此证明本次远端测试环境 3.7.1.5 的某个候选已经生成 MMA，也不能反向断言 C500 的 FP32 必然走普通 FMA。

不要将 SM90/SM100 的 TMA、WGMMA、tcgen05、warp 数量或共享内存数值当成 C500 硬件事实。当前资料没有给出该切片可直接使用的最佳 tile 配置。'''),
    ('gemm-tuning', 'GEMM 流水线与调参', ['mctriton-370-features'], '''mcTriton 提供 `pipeline` 与 `scenario` 编译配置。`basic` 和 `cpasync` 的缓冲位置及资源代价不同；`num_stages` 增大不保证加速。Triton 3.0 的扩展参数放在 `triton.Config` 的配置字典中，与 2.1 的写法不同。

对现有 GEMM 的建议搜索轴：tile M/N/K、warp、stage、pipeline，再按适用条件比较 `storeCoalesce` 等 scenario。每个候选记录完整配置；先检查编译和正确性，再测三个既定 profile。搜索集合是后续实验计划，不是已验证最优参数。

先建立单因素对照，再扩大组合；保留边界 mask、stride 和 IEEE 约束。只有 dispatcher 变化而核内代码、编译配置未变时，不能把收益描述成核内计算优化。'''),
    ('precision-baseline', 'FP32 精度与库基线', ['mcblas-c500-3.9.1-overview', 'mcblas-c500-3.9.1-api'], '''mcBLAS 的 GEMM 接口需核对矩阵存储布局、转置标志和 leading dimension。FP32 输入/输出类型不等于整个计算过程保持完整 FP32 精度；FAST 类计算模式可能允许降低精度。

本项目比较要求：对候选与基线核对相同输入、布局、输出、累加及精度策略。继续使用冻结测试的 IEEE 要求；不得为了曲线更好看而改成 TF32/FP16。mcBLAS 3.9.1 文档不能证明当前 PyTorch 或已安装 3.7.x 库实际选择了哪种数学模式。

成熟库值得作为同口径参照。参考实现性能较低时，先证明基线调用和计时正确，再讨论优化上限。此页未运行 mcBLAS 对照。'''),
    ('autotune-cache', 'Autotune 缓存与环境变量', ['mctriton-370-features', 'mctriton-370-env'], '''指南提供 `TRITON_ENABLE_PERSISTENT_AUTOTUNE_CONFIGS` 与 `TRITON_AUTOTUNE_CONFIG_PATH`，用于持久化调优结果。它们与 GPU 上常驻执行的 persistent kernel 是不同概念。

本项目建议将设备/切片、软件版本、dtype、shape、layout、内核源码及配置摘要纳入缓存隔离与记录，避免跨环境复用结果。首次调参时间与稳态计时分开；正式数据沿用固定 warmup 和采样数。

`TRITON_DISABLE_SWIZZLE=1` 会关闭共享内存 swizzle。只能作为有假设的受控诊断变量，不能把“关闭”当成通用加速建议。任何环境变量变化都应进入候选记录。'''),
    ('performance-diagnostics', '区分提交开销与核内瓶颈', ['mcprofiler-c500-3.9.1-overview', 'mcprofiler-c500-3.9.1-usage', 'mctracer-c500-3.9.1-overview', 'mctracer-c500-3.9.1-usage'], '''mcTracer 的时间线可关联 Runtime API 与 GPU kernel，适合观察主机提交间隙。mcProfiler 的资源和性能指标用于分析访存、计算与调度。先确认目标版本的工具、权限及采样条件，再决定诊断命令。

本项目计时建议：CPU 调用耗时、Event 包围整个 run 的时间和 GPU kernel 时间分别记录。Event 区间可能包含提交间隙，不能自动标成纯核时间；仅凭 CPU 时间降低也不能证明核函数加速。

插桩或采样用于解释瓶颈。正式迭代数据仍使用原来的无插桩测试；诊断结果不能替换正确性判定和正式性能证据。3.9.1 工具在本次远端测试环境 3.7.1.5 环境的安装和兼容性尚未核验。'''),
    ('experiment-use', '接入下一轮 C500 GEMM 迭代', ['mctriton-370-features', 'mctriton-391-features'], '''本次整合补充可执行的调参方向与诊断方法，没有新增硬件测量。现有三轮追加实验保持原始数据，不回填或改写收益。

下一轮使用顺序：核对版本和基线口径 → 用当前 seed 作为对照 → 选择一个核内调参假设 → 编译并通过原有正确性矩阵 → 按原有三个 profile 计时 → 保存源码、配置、证据和结论。若条件允许，再用工具解释瓶颈。

四条机器可读建议限定 `operator=gemm`、`hardware=c500`，以普通人工指导类型入库。它们保持 unverified、publishable=false，不冒充自动采集的成功经验。经验配额、相关性和轮次冻结仍由产品决定；过去已冻结轮次不会因导入而改变。'''),
]
for slug, title, ids, body in pages:
    write(f'wiki/{slug}.md', f'# {title}\n\n状态：文档指导，未做硬件验证；整理日期：2026-10-12。\n\n{body}\n\n## 来源\n\n{refs(*ids)}\n\n页面字节摘要见 [来源清单](../sources/manifest.json)。[返回索引](../index.md)。\n')

entries = [
    ('gemm-config-search', 'GEMM 的 MetaX 编译配置搜索', ['mctriton-370-features'],
     '文档指导，未实测。mcTriton 3.7.0.x 描述 pipeline/basic/cpasync 与 scenario；Triton 3.0 扩展参数写入 Config 配置字典。C500 GEMM 可按 tile、warp、stage、pipeline、适用 scenario 做受控比较；更大 tile/stage 不保证加速。保持 Mission 冻结的 shape、dtype、精度、边界 mask 和性能 profile，先正确性再计时。当前 MACA 3.7.1.5 与文档不是精确版本匹配；先验证编译支持。只改 dispatcher 不能称核内优化。'),
    ('gemm-precision-layout', 'GEMM 精度、布局与库基线', ['mcblas-c500-3.9.1-api', 'mctriton-391-features'],
     '文档指导，未实测。mcBLAS 3.9.1 需核对转置、leading dimension、计算类型和数学模式；FP32 存储不能证明全程 FP32，FAST 模式可能降精度。若 Mission 固定 FP32/IEEE，则双方保持该约束，不得改用 TF32/FP16；其他 dtype 遵守各自冻结语义。mcTriton 3.9.1 表明 C50X FP32 tl.dot 支持 MMA；这不证明当前 3.7.1.5 候选的实际 lowering，需检查编译产物。不得从 NVIDIA SM90/SM100 推断 C500 指令能力。'),
    ('gemm-measurement', 'GEMM 提交开销和核内诊断', ['mcprofiler-c500-3.9.1-overview', 'mcprofiler-c500-3.9.1-usage', 'mctracer-c500-3.9.1-overview', 'mctracer-c500-3.9.1-usage'],
     '文档指导，未实测。mcTracer 可关联主机 API 与 kernel 时间线；mcProfiler 可分析资源、访存、计算和调度。先确认当前版本安装、权限及采样条件。CPU 提交、Event 包围 run 的区间和 kernel 时间应区分；CPU 变快不等于 kernel 变快。诊断与正式无插桩测试分开，原有 warmup、采样数和正确性矩阵不变。所阅工具文档是 3.9.1，未验证其在 MACA 3.7.1.5 的兼容性。'),
    ('gemm-version-cache', 'C500 版本和 autotune 缓存隔离', ['mctriton-370-features', 'mctriton-370-env'],
     '文档指导，未实测。3.7.0.x 提供 TRITON_ENABLE_PERSISTENT_AUTOTUNE_CONFIGS、TRITON_AUTOTUNE_CONFIG_PATH；这指调参结果落盘，不是 persistent kernel。本项目建议按设备/切片、软件版本、dtype、shape、layout 和源码/配置摘要隔离缓存，并将首次调参时间与稳态计时分开。TRITON_DISABLE_SWIZZLE=1 关闭 swizzle，只宜受控诊断，不作为默认优化。25% C500 切片不能直接套用整卡或 NVIDIA 的最优配置。'),
]
records = []
for key, title, ids, content in entries:
    evidence = []
    for source_id in ids:
        evidence.extend([by_id[source_id]['url'], 'sha256:' + by_id[source_id]['sha256']])
    records.append({'key': key, 'request': {'title': f'[MetaX:{key}] {title}', 'content': content,
        'scope': {'operator': 'gemm', 'hardware': ['c500'], 'tags': [], 'dtype': [], 'shape': {}},
        'author': 'Codex assistant — synthesis of MetaX official documentation',
        'confidence': 'medium', 'evidenceRefs': evidence}})
write('experience-pack.json', {'schema': 'operator-studio.metax-document-guidance/v1',
    'sourceManifest': 'sources/manifest.json', 'records': records})

catalog = read('sources/catalog.json')['documents']
lines = ['# 沐曦官方文档目录', '', '2026-10-12 从官方文档站页面观察到 66 个入口。此目录只登记链接，不代表已逐篇审阅。已选读来源见 [manifest.json](sources/manifest.json)。', '']
for category in dict.fromkeys(doc['category'] for doc in catalog):
    lines.extend([f'## {category}', '', '| 文档 | 文档版本 | 产品路径 |', '|---|---|---|'])
    for doc in catalog:
        if doc['category'] == category:
            lines.append(f"| [{doc['title']}]({doc['url']}) | {doc['version']} | {doc['productPath']} |")
    lines.append('')
write('catalog.md', '\n'.join(lines))
navigation = '\n'.join(f'- [{title}](wiki/{slug}.md)' for slug, title, _, _ in pages)
write('index.md', f'''# 沐曦 C500 开发与优化知识补充

已整合 [沐曦官方文档中心](https://developer.metax-tech.com/doc)：建立 **66 个文档入口**的目录，选读 **9 个章节页面及 1 个目录页面**，整理 **6 篇主题指导**和 **4 条 C500 GEMM 经验**。整理日期：2026-10-12。

此补充由本项目维护，独立于 NVIDIA KernelWiki；保留官方来源、文档版本、获取时间和页面 SHA-256。原始手册在官方网站，不复制全文。

## 主题

{navigation}

## 来源与使用

- [全部 66 个官方文档入口](catalog.md) / [机器可读目录](sources/catalog.json)
- [已选读页面与 SHA-256](sources/manifest.json)
- [可导入经验包](experience-pack.json) / [验证和 API 导入方法](tools.md)
- [模块维护约定](README.md)

本次远端测试环境实验环境为 MACA 3.7.1.5、mcTriton 3.0.0；已选读文档包含 3.7.0.x 和 3.9.1。3.9.1 的 C50X FP32 MMA 说明不能替代本次远端测试环境编译验证。适用范围在各条指导中标明。

经验包使用产品现有普通 Experience API。导入记录是 **未验证指导**，不构成硬件性能证据，也不改变既有轮次。实际入库状态以 API 导入回执为准；离线检查不代表已经入库。

## 维护

更新官方来源后，保留新的获取时间和原始字节摘要；复核版本与相关章节，再执行 `python docs/knowledge/metax/build-supplement.py` 重建索引和经验包。用 `node docs/knowledge/metax/verify-pack.mjs --verify` 检查真实经验契约和目标隔离。目录只是导航；未读条目不得标成已验证经验。
''')
print('Built 66-entry catalog, 10-source manifest, 6 wiki topics and 4 guidance records')
