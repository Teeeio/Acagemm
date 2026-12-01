export const LEGACY_PERFORMANCE_BASELINE_POLICY = 'open-source-first-v1';
export const PERFORMANCE_BASELINE_POLICY = 'open-source-first-v2';
export const isPerformanceBaselinePolicy = value => [LEGACY_PERFORMANCE_BASELINE_POLICY, PERFORMANCE_BASELINE_POLICY].includes(value);

const repository = 'https://github.com/pytorch/pytorch';
const coreFunctions = new Set([
  'matmul', 'mm', 'bmm', 'addmm', 'baddbmm', 'einsum', 'add', 'sub', 'mul', 'div',
  'sum', 'mean', 'prod', 'max', 'min', 'amax', 'amin', 'maximum', 'minimum',
  'softmax', 'log_softmax', 'sigmoid', 'tanh', 'relu', 'exp', 'log', 'sqrt',
  'rsqrt', 'pow', 'abs', 'neg', 'clamp', 'where', 'norm', 'cumsum', 'cumprod',
]);
const invalid = message => Object.assign(new Error(message), {
  code: 'BASELINE_PERFORMANCE_SOURCE_INVALID', status: 422, retryable: false,
});
const text = value => typeof value === 'string' && value.trim().length > 0;
const publicEntrypoint = value => typeof value === 'string' && (
  /^torch\.(?:nn\.functional|linalg)\.[A-Za-z][A-Za-z0-9_]*$/u.test(value)
  || value.startsWith('torch.') && coreFunctions.has(value.slice('torch.'.length))
);

const legacyInstruction = source => source?.performanceBaselinePolicy ? [
  'Performance baseline policy: open-source-first-v1.',
  'When the user has not selected a reference, benchmark a mature open-source operator already available in PyTorch, rather than a deliberately naive eager reimplementation.',
  'Choose an API only when its complete semantics match the frozen contract: shapes, dtype, device, layout, masks, dropout, epsilon, scaling and all acceptance cases remain unchanged.',
  'Examples only when semantics match: attention -> torch.nn.functional.scaled_dot_product_attention; LayerNorm -> torch.nn.functional.layer_norm; GEMM -> torch.matmul.',
  'Use a public torch.nn.functional or torch.linalg function, or a standard torch core operator. Do not install undeclared third-party packages or silently replace a user-selected reference.',
  'Keep reference(inputs) as an independent, clear mathematical oracle. It must not call run(), _baseline_arguments(), or the selected performance API directly.',
  'Define _baseline_arguments(inputs) to return the exact positional args tuple and kwargs dict for the selected API. Define run(inputs) with exactly these two statements, using the fully qualified declared API:',
  '    args, kwargs = _baseline_arguments(inputs)',
  '    return torch.nn.functional.SELECTED_PUBLIC_API(*args, **kwargs)',
  'Only when the frozen output contract explicitly requires contiguous layout, the return expression may append .contiguous(). No other postprocessing is allowed in this wrapper.',
  'Replace the example API path with the actual selected torch API. The benchmark must actually call that API; an eager rewrite may not claim its provenance.',
  `Add report.performanceBaseline = {"kind":"framework","library":"PyTorch","entrypoint":"ACTUAL_FULLY_QUALIFIED_API","repository":"${repository}","revision":null,"version":null,"reason":"Explain why this API matches the frozen semantics"}. The existing runner records the observed installed framework version; do not invent a version or commit.`,
  'Only when no available public API matches the complete contract, retain a semantic-reference baseline and explain the concrete mismatch in reason. Its performanceBaseline must set kind="semantic-reference", library=null, entrypoint=null, repository=null, revision=null and version=null. This fallback is a naive semantic reference, not a competitive implementation.',
  'This source declaration and static admission are not correctness, benchmark or publication evidence. Preserve the original independent reference, frozen tests and measurement gates.',
].join('\n') : '';

// This limited source check admits an explicit wrapper, not arbitrary Python
// provenance. The existing independent correctness and measurement path still
// decides semantics and performance; no call graph or security verdict is built.
const assertLegacyPerformanceBaseline = ({ source, runPy, report } = {}) => {
  if (!source?.performanceBaselinePolicy) return null;
  if (source.performanceBaselinePolicy !== LEGACY_PERFORMANCE_BASELINE_POLICY) throw invalid('Unknown performance baseline policy.');
  const metadata = report?.performanceBaseline;
  if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)
    || !['framework', 'semantic-reference'].includes(metadata.kind) || !text(metadata.reason)) {
    throw invalid('The performance baseline report requires a source kind and an explicit selection reason.');
  }
  const fields = ['library', 'entrypoint', 'repository', 'revision', 'version'];
  if (metadata.kind === 'semantic-reference') {
    if (!fields.every(field => metadata[field] === null)) {
      throw invalid('A semantic-reference fallback must not claim framework or upstream provenance.');
    }
  } else {
    if (metadata.library !== 'PyTorch' || metadata.repository !== repository || !publicEntrypoint(metadata.entrypoint)
      || !['revision', 'version'].every(field => metadata[field] === null || text(metadata[field]))) {
      throw invalid('The framework baseline must name a supported public PyTorch API and its real repository.');
    }
    if (typeof runPy !== 'string') throw invalid('The framework baseline requires its original Python source.');
    const lines = runPy.replace(/\r\n?/gu, '\n').split('\n');
    const functions = new Map();
    for (let index = 0; index < lines.length; index += 1) {
      const match = /^def\s+(\w+)\s*\(/u.exec(lines[index]);
      if (!match) continue;
      if (functions.has(match[1])) throw invalid('Baseline entrypoints must have one top-level definition.');
      const body = [];
      let end = index + 1;
      while (end < lines.length && (!lines[end].trim() || /^\s|^#/u.test(lines[end]))) body.push(lines[end++]);
      functions.set(match[1], { header: lines[index], body: body.join('\n') });
      index = end - 1;
    }
    const run = functions.get('run'), reference = functions.get('reference');
    const statements = run?.body.split('\n').map(line => line.replace(/#.*$/u, '').trim()).filter(Boolean);
    if (!functions.has('_baseline_arguments') || !run || !/^def\s+run\(\s*inputs\s*\)\s*:\s*$/u.test(run.header)
      || statements.length !== 2 || statements[0] !== 'args, kwargs = _baseline_arguments(inputs)'
      || ![`return ${metadata.entrypoint}(*args, **kwargs)`, `return ${metadata.entrypoint}(*args, **kwargs).contiguous()`].includes(statements[1]) || !reference) {
      throw invalid('run(inputs) must directly call the declared API through the canonical two-statement wrapper and retain an independent reference(inputs).');
    }
    const aliases = new Map();
    for (const line of lines) {
      const imported = /^import\s+(torch(?:\.[\w]+)*)(?:\s+as\s+(\w+))?\s*(?:#.*)?$/u.exec(line);
      if (imported) aliases.set(imported[2] || imported[1].split('.')[0], imported[2] ? imported[1] : 'torch');
      const from = /^from\s+(torch(?:\.[\w]+)*)\s+import\s+(\w+)(?:\s+as\s+(\w+))?\s*(?:#.*)?$/u.exec(line);
      if (from) aliases.set(from[3] || from[2], `${from[1]}.${from[2]}`);
    }
    const referenceCode = reference.body.replace(/"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/gu, '').replace(/#.*$/gmu, '');
    for (const call of referenceCode.matchAll(/\b([A-Za-z_]\w*(?:\.\w+)*)\s*\(/gu)) {
      const [first, ...rest] = call[1].split('.');
      const qualified = [aliases.get(first) || first, ...rest].join('.');
      if (['run', '_baseline_arguments'].includes(call[1]) || qualified === metadata.entrypoint) {
        throw invalid('The independent oracle must not directly reuse the performance wrapper or selected framework API.');
      }
    }
  }
  return Object.fromEntries(['kind', ...fields, 'reason'].map(field => [field, metadata[field]]));
};

const targets = new Map([
  ['local-shared-gpu', 'nvidia-cuda'], ['nvidia-cuda', 'nvidia-cuda'],
  ['local-metax-c500', 'metax-maca'], ['metax-maca', 'metax-maca'],
  ['local-ascend910b', 'ascend-cann'], ['ascend-cann', 'ascend-cann'],
  ['local-musa', 'musa-mtt'], ['musa-mtt', 'musa-mtt'],
  ['cpu', 'cpu'], ['local-cpu-e2e', 'cpu'],
]);
const hardwareTarget = value => {
  const label = String(value).toLowerCase();
  if (/ascend|910b|昇腾|升腾/u.test(label)) return 'ascend-cann';
  if (/metax|maca|c500|沐曦/u.test(label)) return 'metax-maca';
  if (/nvidia|cuda|英伟达/u.test(label)) return 'nvidia-cuda';
  if (/\bcpu\b/u.test(label)) return 'cpu';
  return null;
};
const noFeatures = value => value == null || value === false || value === 0
  || typeof value === 'string' && /^(?:none|no|false|disabled|无|无掩码)?$/iu.test(value.trim())
  || Array.isArray(value) && value.every(noFeatures)
  || typeof value === 'object' && Object.values(value).every(noFeatures);

// Selection narrows available providers; it never grants semantic or device
// acceptance. The original frozen tests still validate the actual selected API.
export const buildPerformanceBaselineSelection = ({ mission = {}, snapshot = {}, environment = {} } = {}) => {
  const hardware = snapshot.projection?.hardware ?? mission.hardware ?? [];
  const hardwareTargets = new Set((Array.isArray(hardware) ? hardware : [hardware]).map(hardwareTarget).filter(Boolean));
  const executionTarget = targets.get(environment?.backendId);
  const frozenTarget = hardwareTargets.size === 1 ? [...hardwareTargets][0] : null;
  const target = hardwareTargets.size > 1 || executionTarget && frozenTarget && executionTarget !== frozenTarget
    ? 'unknown' : executionTarget || frozenTarget || 'unknown';
  const contract = snapshot.semanticContract || {};
  const inputs = contract.inputs || [], outputs = contract.outputs || [];
  const complete = text(contract.math?.formula) && inputs.length > 0 && outputs.length > 0
    && [...inputs, ...outputs].every(item => text(item?.name) && text(item?.dtype) && Array.isArray(item?.shape) && item.shape.length > 0);
  const providers = [];
  const add = (id, library, module, distribution, repository, entrypoints, implementationLanguage, adapter = 'tensor') => {
    const version = environment?.packages == null ? null : environment.packages[distribution];
    if (environment?.packages != null && !text(version)) return;
    providers.push({ id, target, library, module, repository, distribution, version: version || null,
      entrypoints, implementationLanguage, adapter });
  };
  if (complete && target !== 'unknown') {
    const operator = String(contract.operator || mission.operator || '').toLowerCase();
    const formula = contract.math.formula.toLowerCase();
    const specification = JSON.stringify(contract.math).toLowerCase();
    const axes = contract.math.axes ?? contract.math.axis ?? contract.math.dim;
    const lastAxis = axes === -1 || Array.isArray(axes) && axes.length === 1 && axes[0] === -1
      || /last(?:\s+(?:axis|dimension))?|末(?:轴|维)|最后一维|(?:dim|axis)\s*[=:]\s*-1/u.test(specification);
    const lowPrecision = inputs.every(item => /^(?:float16|fp16|half|bfloat16|bf16)$/iu.test(item.dtype));
    const floating = [...inputs, ...outputs].every(item => /^(?:float16|fp16|half|bfloat16|bf16|float32|fp32)$/iu.test(item.dtype));
    const attention = /attention|sdpa/u.test(operator) && /softmax/u.test(formula)
      && /(?:@|matmul|einsum)/u.test(formula) && inputs.length === 3
      && inputs.every(item => item.shape.length === 4) && outputs.length === 1 && outputs[0].shape.length === 4
      && noFeatures(contract.masks) && noFeatures(contract.cache)
      && !/mask|causal|dropout|rope|rotary|alibi|cache|paged/u.test(formula.replace(/(?:无|没有|no|without)\s*(?:mask|dropout|cache)/gu, ''));
    const norm = /(?:layer.?norm|rms.?norm)/u.test(operator) && lastAxis && floating
      && noFeatures(contract.masks) && noFeatures(contract.cache) && outputs.length === 1
      && inputs.slice(1).every(item => item.shape.length === 1 && item.shape[0] === inputs[0].shape.at(-1));
    const layerNorm = norm && inputs.length === 3 && /layer/u.test(operator) && /mean|平均|均值|var|variance/u.test(formula);
    const rmsNorm = norm && inputs.length === 2 && /rms/u.test(operator) && /sqrt|rsqrt|平方根/u.test(formula);
    const softmax = /softmax/u.test(operator) && /softmax|exp/u.test(formula) && lastAxis && inputs.length === 1
      && floating && noFeatures(contract.masks) && noFeatures(contract.cache);
    if (target === 'nvidia-cuda') {
      if (attention && lowPrecision) add('flash-attention-2', 'FlashAttention', 'flash_attn', 'flash-attn',
        'https://github.com/Dao-AILab/flash-attention', ['flash_attn.flash_attn_func'], 'cuda-cpp-extension');
      const ligerEntrypoints = [layerNorm && 'liger_layer_norm', rmsNorm && 'liger_rms_norm', softmax && 'liger_softmax'].filter(Boolean);
      if (ligerEntrypoints.length) add('liger-kernel', 'Liger Kernel', 'liger_kernel.transformers.functional', 'liger-kernel',
        'https://github.com/linkedin/Liger-Kernel', ligerEntrypoints.map(name => 'liger_kernel.transformers.functional.' + name), 'triton');
      if (rmsNorm && inputs[0].shape.length === 2) add('flashinfer-rms-norm', 'FlashInfer', 'flashinfer.norm', 'flashinfer-python',
        'https://github.com/flashinfer-ai/flashinfer', ['flashinfer.norm.rmsnorm'], 'cuda-cpp-extension');
    }
    if (target === 'ascend-cann') {
      if (attention) add('ascend-fusion-attention', 'TorchNPU', 'torch_npu', 'torch-npu', 'https://gitee.com/ascend/pytorch',
        ['torch_npu.npu_fusion_attention'], 'ascend-cpp-extension', 'tuple-first');
      if (rmsNorm) add('ascend-rms-norm', 'TorchNPU', 'torch_npu', 'torch-npu', 'https://gitee.com/ascend/pytorch',
        ['torch_npu.npu_rms_norm'], 'ascend-cpp-extension', 'tuple-first');
    }
    const frameworkEntrypoints = /attention|sdpa/u.test(operator) ? ['torch.nn.functional.scaled_dot_product_attention']
      : /layer.?norm/u.test(operator) ? ['torch.nn.functional.layer_norm']
        : /rms.?norm/u.test(operator) ? ['torch.nn.functional.rms_norm']
          : /softmax/u.test(operator) ? ['torch.softmax', 'torch.nn.functional.softmax']
            : [...coreFunctions].map(name => 'torch.' + name);
    add('pytorch', target === 'metax-maca' ? 'PyTorch MACA' : 'PyTorch', 'torch', 'torch', repository,
      frameworkEntrypoints, 'pytorch-python');
  }
  return { schemaVersion: 'operator-studio.performance-baseline-selection/v2', target,
    semanticDigest: snapshot.digest || null, providers };
};

export const renderPerformanceBaselineEntrypoints = (metadata, provider) => {
  if (!provider?.entrypoints.includes(metadata?.entrypoint) || !text(metadata.version)) throw invalid('A selected public API and observed package version are required.');
  let operation = '_baseline_module';
  for (const part of metadata.entrypoint.slice(provider.module.length + 1).split('.')) operation = `getattr(${operation}, ${JSON.stringify(part)})`;
  return [
    'import importlib as _baseline_importlib',
    'import importlib.metadata as _baseline_metadata',
    `if _baseline_metadata.version(${JSON.stringify(provider.distribution)}) != ${JSON.stringify(metadata.version)}:`,
    '    raise RuntimeError("BASELINE_PACKAGE_VERSION_MISMATCH")',
    `_baseline_module = _baseline_importlib.import_module(${JSON.stringify(provider.module)})`,
    `_baseline_operation = ${operation}`,
    '',
    'def _baseline_performance(inputs):',
    '    args, kwargs = _baseline_arguments(inputs)',
    '    output = _baseline_operation(*args, **kwargs)',
    '    return _baseline_output(output, inputs, args, kwargs)',
    '',
    'def run(inputs):',
    '    return _baseline_performance(inputs)',
    '',
    'def benchmark_reference(inputs):',
    '    return _baseline_performance(inputs)',
  ].join('\n');
};

const functionsIn = source => {
  const lines = source.replace(/\r\n?/gu, '\n').split('\n'), functions = new Map();
  for (let index = 0; index < lines.length; index++) {
    const match = /^def\s+(\w+)\s*\(/u.exec(lines[index]);
    if (!match) continue;
    if (functions.has(match[1])) throw invalid('Baseline functions must have one top-level definition.');
    let end = index + 1;
    while (end < lines.length && (!lines[end].trim() || /^\s|^#/u.test(lines[end]))) end++;
    functions.set(match[1], lines.slice(index + 1, end).join('\n'));
    index = end - 1;
  }
  return functions;
};

export const performanceBaselineImportRoots = (source, report) => {
  if (source?.performanceBaselinePolicy !== PERFORMANCE_BASELINE_POLICY) return [];
  const providers = source.performanceBaselineSelection?.providers || [];
  const provider = providers.find(item => item.id === report?.performanceBaseline?.providerId)
    || (!Object.hasOwn(report || {}, 'performanceBaseline') ? providers[0] : null);
  // importlib is the standard library used by every v2 canonical block.
  // Missing report fields must not turn it into an undeclared dependency.
  return ['importlib', ...(provider ? [provider.module.split('.')[0]] : []),
    ...(source.performanceBaselineSelection?.target === 'ascend-cann' && provider?.module.split('.')[0] !== 'torch_npu' ? ['torch_npu'] : [])];
};

export const performanceBaselineInstruction = source => {
  if (!source?.performanceBaselinePolicy) return '';
  if (source.performanceBaselinePolicy === LEGACY_PERFORMANCE_BASELINE_POLICY) return legacyInstruction(source);
  const selection = source.performanceBaselineSelection;
  if (source.performanceBaselinePolicy !== PERFORMANCE_BASELINE_POLICY || !selection) throw invalid('Unknown or missing performance baseline selection.');
  const examples = selection.providers.map(provider => {
    const metadata = { kind: provider.id === 'pytorch' ? 'framework' : 'upstream', providerId: provider.id,
      library: provider.library, entrypoint: provider.entrypoints[0], repository: provider.repository, revision: null,
      version: provider.version || 'REPLACE_WITH_OBSERVED_TARGET_VERSION', implementationLanguage: provider.implementationLanguage, reason: 'Explain the exact frozen semantic match.' };
    return JSON.stringify(metadata) + '\n' + renderPerformanceBaselineEntrypoints(metadata, provider);
  });
  return [
    'Performance baseline policy: open-source-first-v2. Select by the frozen operator semantics AND target hardware, never by the candidate implementation language alone.',
    'The following ordered selection contains only target-compatible installed providers, or possible providers when target inventory is unknown:',
    JSON.stringify(selection),
    'Prefer the first provider whose complete semantics match: shapes, dtype, device, layout, axes, masks, cache, dropout, epsilon, scale, output structure and all frozen tests. Do not install packages or download code. Do not invent a version, commit or hardware capability.',
    'For inventory version=null, inspect the ACTUAL target Python package metadata first. Fill the observed nonempty version and render the same canonical block with that version. Local Agent Python metadata is not remote target metadata.',
    'Record report.performanceBaseline with kind framework (PyTorch) or upstream, providerId, library, entrypoint, repository, revision (null unless verified), version, implementationLanguage and a concrete reason. A skipped earlier provider requires skippedProviders:[{providerId,reason}], including concrete semantic or dependency mismatches.',
    'Define _baseline_arguments(inputs) returning (args tuple, kwargs dict); define _baseline_output(output, inputs, args, kwargs) preserving the exact frozen result/layout. Copy the canonical block exactly. Both run(inputs) AND benchmark_reference(inputs) must call the same selected performance implementation. Input layout adaptation and result conversion belong inside these measured helpers.',
    'FlashAttention takes B,S,H,D; enforce supported architecture, fp16/bf16, head dimension<=256, exact masks and scale. Liger normalization is last-axis; set RMSNorm in_place=False and match casting_mode. FlashInfer RMSNorm input is two-dimensional. TorchNPU APIs return tuples: select output[0] and keep input_layout, head_num, scale and keep_prob exact. No silent fallback after an import, ABI or runtime failure.',
    'Keep reference(inputs) as an independent, clear mathematical oracle. It and its helper call graph must not call run, benchmark_reference, _baseline_arguments, _baseline_output, _baseline_performance, _baseline_operation or the selected provider API.',
    ...examples,
    'If no provider matches, report kind="semantic-reference", all provenance fields and providerId/implementationLanguage=null, reason with the concrete mismatch, and skippedProviders covering every listed provider. Label this as a naive semantic reference, never a competitive baseline.',
    'This source declaration and static admission are not correctness, benchmark or publication evidence. Preserve frozen semantics, original test matrices, measurement gates, user-selected sources and existing frozen references.',
  ].join('\n');
};

export const assertPerformanceBaseline = ({ source, runPy, report } = {}) => {
  if (!source?.performanceBaselinePolicy) return null;
  if (source.performanceBaselinePolicy === LEGACY_PERFORMANCE_BASELINE_POLICY) return assertLegacyPerformanceBaseline({ source, runPy, report });
  if (source.performanceBaselinePolicy !== PERFORMANCE_BASELINE_POLICY) throw invalid('Unknown performance baseline policy.');
  const selection = source.performanceBaselineSelection;
  let metadata = report?.performanceBaseline;
  if (!Object.hasOwn(report || {}, 'performanceBaseline') && typeof runPy === 'string') {
    const provider = selection?.providers?.[0];
    if (text(provider?.version)) {
      const matches = provider.entrypoints.map(entrypoint => ({ kind: provider.id === 'pytorch' ? 'framework' : 'upstream',
        providerId: provider.id, library: provider.library, entrypoint, repository: provider.repository, revision: null,
        version: provider.version, implementationLanguage: provider.implementationLanguage,
        reason: '宿主从原冻结选源和逐字匹配的标准入口恢复缺失来源字段；未重新生成代码，未验证正确性或性能。' }))
        .filter(candidate => runPy.replace(/\r\n?/gu, '\n').includes(renderPerformanceBaselineEntrypoints(candidate, provider)));
      if (matches.length === 1) metadata = matches[0];
    }
  }
  if (selection?.schemaVersion !== 'operator-studio.performance-baseline-selection/v2' || !Array.isArray(selection.providers)
    || !metadata || !['framework', 'upstream', 'semantic-reference'].includes(metadata.kind) || !text(metadata.reason)) {
    throw invalid('性能基线缺少有效来源声明；只有原冻结首选来源、已知固定版本和完整标准入口唯一匹配时才能恢复缺项。原工件已保留。');
  }
  const fields = ['providerId', 'library', 'entrypoint', 'repository', 'revision', 'version', 'implementationLanguage'];
  const index = selection.providers.findIndex(provider => provider.id === metadata.providerId);
  const skipped = metadata.skippedProviders || [];
  if (!Array.isArray(skipped) || skipped.some(item => !text(item?.providerId) || !text(item?.reason))) throw invalid('Skipped providers require concrete mismatch reasons.');
  const earlier = metadata.kind === 'semantic-reference' ? selection.providers : selection.providers.slice(0, Math.max(0, index));
  if (earlier.some(provider => !skipped.some(item => item.providerId === provider.id))) throw invalid('Earlier providers cannot be bypassed without an explicit reason.');
  if (metadata.kind === 'semantic-reference') {
    if (!fields.every(field => metadata[field] === null)) throw invalid('A naive semantic fallback cannot claim upstream provenance.');
  } else {
    const provider = selection.providers[index];
    if (!provider || selection.target === 'unknown' || provider.target !== selection.target || !provider.entrypoints.includes(metadata.entrypoint)
      || metadata.kind !== (provider.id === 'pytorch' ? 'framework' : 'upstream')
      || !['library', 'repository', 'implementationLanguage'].every(field => metadata[field] === provider[field])
      || !text(metadata.version) || metadata.version === 'REPLACE_WITH_OBSERVED_TARGET_VERSION'
      || provider.version !== null && metadata.version !== provider.version
      || metadata.revision !== null && !text(metadata.revision)) throw invalid('The declared API, target and version must match the frozen provider selection.');
    const block = renderPerformanceBaselineEntrypoints(metadata, provider);
    if (typeof runPy !== 'string' || !runPy.replace(/\r\n?/gu, '\n').includes(block)) {
      throw invalid('The original source must contain the exact version-bound performance entrypoint block.');
    }
    const remaining = runPy.replace(/\r\n?/gu, '\n').replace(block, '');
    if (/^\s*(?:run|benchmark_reference|_baseline_(?:importlib|metadata|module|operation|performance))\s*(?:=|:=)/mu.test(remaining)) {
      throw invalid('The canonical performance exports cannot be replaced by another implementation.');
    }
    const functions = functionsIn(runPy);
    if (!['reference', '_baseline_arguments', '_baseline_output', '_baseline_performance', 'run', 'benchmark_reference'].every(name => functions.has(name))) {
      throw invalid('Both performance entries, measured adapters and an independent oracle are required.');
    }
    const aliases = new Map();
    for (const line of runPy.split(/\r?\n/u)) {
      const imported = /^import\s+([\w.]+)(?:\s+as\s+(\w+))?\s*(?:#.*)?$/u.exec(line);
      if (imported) aliases.set(imported[2] || imported[1].split('.')[0], imported[2] ? imported[1] : imported[1].split('.')[0]);
      const from = /^from\s+([\w.]+)\s+import\s+(\w+)(?:\s+as\s+(\w+))?\s*(?:#.*)?$/u.exec(line);
      if (from) aliases.set(from[3] || from[2], from[1] + '.' + from[2]);
    }
    const pending = ['reference'], checked = new Set();
    while (pending.length) {
      const name = pending.pop();
      if (checked.has(name)) continue;
      checked.add(name);
      const code = functions.get(name).replace(/"""[\s\S]*?"""|'''[\s\S]*?'''|"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/gu, '').replace(/#.*$/gmu, '');
      for (const call of code.matchAll(/\b([A-Za-z_]\w*(?:\.\w+)*)\s*\(/gu)) {
        const [first, ...rest] = call[1].split('.'), qualified = [aliases.get(first) || first, ...rest].join('.');
        if (['run', 'benchmark_reference'].includes(first) || first.startsWith('_baseline_') || qualified === metadata.entrypoint) {
          throw invalid('The correctness oracle must not reuse the selected performance implementation.');
        }
        if (functions.has(call[1])) pending.push(call[1]);
      }
    }
  }
  return { kind: metadata.kind, ...Object.fromEntries(fields.map(field => [field, metadata[field]])), reason: metadata.reason,
    ...(skipped.length ? { skippedProviders: skipped.map(item => ({ providerId: item.providerId, reason: item.reason })) } : {}) };
};
