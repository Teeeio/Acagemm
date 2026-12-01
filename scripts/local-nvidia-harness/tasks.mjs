import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { missionSpecificationFromForm } from '../../tools/local-c500-tester/mission-spec.mjs';

const template = readFileSync(fileURLToPath(new URL('./oracle-template.py', import.meta.url)), 'utf8');
const pythonLiteral = value => value === null ? 'None' : value === true ? 'True' : value === false ? 'False'
  : Array.isArray(value) ? `[${value.map(pythonLiteral).join(', ')}]`
    : typeof value === 'object' ? `{${Object.entries(value).map(([key, item]) => `${JSON.stringify(key)}: ${pythonLiteral(item)}`).join(', ')}}`
      : JSON.stringify(value);
const t = (name, shape, dtype = 'float32', layout = 'contiguous') => `${name}:${dtype}[${shape}]@${layout}`;
const matrix = { primary: { M: 512, N: 2048 }, small: { M: 16, N: 64 }, boundary: { M: 127, N: 1025 } };
const matrixCases = { minimal: { M: 1, N: 1 }, representative: { M: 32, N: 256 }, boundary: { M: 2, N: 4097 }, ragged: { M: 7, N: 33 } };
const definition = (id, operator, kind, input, output, formula, initial, baseline, reference, extra = {}) => ({
  id, operator, kind, input, output, formula, initial, baseline, reference,
  profiles: matrix, cases: matrixCases, language: 'pytorch-python',
  boundaries: 'Finite float32 inputs only. Positive reduction dimensions. Output preserves the declared shape and dtype. No input mutation or retained output cache.',
  ...extra,
});
const x = "i['x']";
const y = "i['y']";
const stableSoftmax = `z = ${x} - ${x}.amax(-1, keepdim=True)\n    e = torch.exp(z)\n    return e / e.sum(-1, keepdim=True)`;
const rms = `return ${x} * torch.rsqrt(${x}.square().mean(-1, keepdim=True) + 1e-5) * i['weight']`;
const gemmProfiles = { primary: { M: 512, N: 512, K: 512 }, small: { M: 32, N: 64, K: 32 }, boundary: { M: 127, N: 257, K: 129 } };
const gemmCases = { minimal: { M: 1, N: 1, K: 1 }, representative: { M: 64, N: 96, K: 128 }, boundary: { M: 2, N: 7, K: 2049 }, ragged: { M: 17, N: 33, K: 65 } };
const convProfiles = { primary: { B: 4, C: 32, H: 64, W: 64, O: 64 }, small: { B: 1, C: 4, H: 8, W: 8, O: 8 }, boundary: { B: 2, C: 7, H: 31, W: 33, O: 13 } };
const convCases = { minimal: { B: 1, C: 1, H: 1, W: 1, O: 1 }, representative: { B: 2, C: 4, H: 16, W: 16, O: 8 }, boundary: { B: 1, C: 3, H: 1, W: 17, O: 5 }, ragged: { B: 1, C: 7, H: 13, W: 19, O: 11 } };
const convReference = (depthwise) => `x = F.pad(i['x'], (1, 1, 1, 1))\n    b, c, h, w = i['x'].shape\n    out = torch.zeros((b, ${depthwise ? 'c' : "i['weight'].shape[0]"}, h, w), dtype=torch.float64, device=x.device)\n    for r in range(3):\n        for s in range(3):\n            patch = x[:, :, r:r+h, s:s+w]\n            out += ${depthwise ? "patch * i['weight'][:, 0, r, s][None, :, None, None]" : "torch.einsum('bchw,oc->bohw', patch, i['weight'][:, :, r, s])"}\n    return out.float()`;

export const TASKS = Object.freeze([
  definition('OP01', 'affine_relu', 'pair', `${t('x', 'M,N')}; ${t('y', 'M,N')}`, t('out', 'M,N'),
    'out = max(1.25*x + 0.75*y - 0.125, 0)', '',
    `return torch.relu(${x} * 1.25 + ${y} * 0.75 - 0.125)`,
    `z = 1.25 * ${x} + 0.75 * ${y} - 0.125\n    return torch.where(z > 0, z, 0).float()`, { language: 'cuda-cpp-extension', native: 'affine' }),
  definition('OP02', 'bias_gelu', 'bias', `${t('x', 'M,N')}; ${t('bias', 'N')}`, t('out', 'M,N'),
    'z=x+bias; out=0.5*z*(1+erf(z/sqrt(2))) (exact GELU)',
    `z = ${x} + i['bias']\n    return z * (0.5 * torch.erfc(-z / math.sqrt(2)))`,
    `z = ${x} + i['bias']\n    return 0.5 * z * torch.erfc(-z * (1 / math.sqrt(2)))`,
    `z = ${x} + i['bias']\n    return (z * torch.special.ndtr(z)).float()`),
  definition('OP03', 'silu_gate', 'pair', `${t('x', 'M,N')}; ${t('y', 'M,N')}`, t('out', 'M,N'),
    'out = x*sigmoid(x)*y', `return ${x} * torch.sigmoid(${x}) * ${y}`, `return F.silu(${x}) * ${y}`,
    `return (${x} * ${y} / (1 + torch.exp(-${x}))).float()`),
  definition('OP04', 'transpose_materialize', 'matrix', t('x', 'M,N'), t('out', 'N,M'),
    'out[j,i]=x[i,j]; contiguous independent output storage', `return ${x}.transpose(0, 1).clone(memory_format=torch.contiguous_format)`,
    `return ${x}.t().clone(memory_format=torch.contiguous_format)`,
    `m, n = ${x}.shape\n    indices = torch.arange(m*n, device=${x}.device).reshape(m, n).t().reshape(-1)\n    return ${x}.reshape(-1)[indices].reshape(n, m).float()`),
  definition('OP05', 'strided_copy', 'strided', t('x', 'M,N', 'float32', 'strided'), t('out', 'M,N'),
    'out[i,j]=x[i,j]; handle positive nonunit column stride; contiguous independent storage',
    `out = torch.empty(${x}.shape, dtype=${x}.dtype, device=${x}.device)\n    out.copy_(${x})\n    return out`,
    `return ${x}.clone(memory_format=torch.contiguous_format)`, `return torch.stack([${x}[:, j] for j in range(${x}.shape[1])], dim=1).float()`),
  definition('OP06', 'row_gather', 'gather', `${t('x', 'M,N')}; ${t('index', 'M,J', 'int64')}`, t('out', 'M,J'),
    'out[m,j]=x[m,index[m,j]]; duplicate and last-column indices allowed',
    `rows = torch.arange(${x}.shape[0], device=${x}.device)[:, None]\n    return ${x}[rows, i['index']]`,
    `return torch.gather(${x}, 1, i['index'])`,
    `return torch.stack([${x}[r].index_select(0, i['index'][r]) for r in range(${x}.shape[0])]).float()`,
    { profiles: Object.fromEntries(Object.entries(matrix).map(([k,v]) => [k, {...v,J: Math.max(1, Math.floor(v.N / 2))}])),
      cases: Object.fromEntries(Object.entries(matrixCases).map(([k,v]) => [k, {...v,J: k === 'minimal' ? 1 : 13}])) }),
  definition('OP07', 'row_sum', 'matrix', t('x', 'M,N'), t('out', 'M'),
    'out[m]=sum_n x[m,n]', '', `return ${x}.sum(-1)`, `return ${x}.sum(-1).float()`,
    { language: 'cuda-cpp-extension', native: 'sum' }),
  definition('OP08', 'row_max', 'matrix', t('x', 'M,N'), t('out', 'M'),
    'out[m]=max_n x[m,n]; equal maxima return the value only', `return ${x}.max(-1).values`,
    `return ${x}.amax(-1)`, `return torch.stack([torch.sort(row).values[-1] for row in ${x}]).float()`),
  definition('OP09', 'row_softmax', 'matrix', t('x', 'M,N'), t('out', 'M,N'),
    'out[m,n]=exp(x[m,n]-logsumexp(x[m,:]))', stableSoftmax, `return torch.softmax(${x}, dim=-1)`,
    `return torch.exp(${x} - torch.logsumexp(${x}, -1, keepdim=True)).float()`),
  definition('OP10', 'inclusive_prefix_sum', 'matrix', t('x', 'M,N'), t('out', 'M,N'),
    'out[m,n]=sum_{j=0..n} x[m,j]; inclusive scan on last axis', `return torch.cumsum(${x}, -1)`,
    `return torch.cumsum(${x}, -1)`,
    `out = torch.zeros_like(${x})\n    carry = torch.zeros(${x}.shape[0], dtype=torch.float64, device=${x}.device)\n    for j in range(${x}.shape[1]):\n        carry = carry + ${x}[:, j]\n        out[:, j] = carry\n    return out.float()`),
  definition('OP11', 'rms_norm', 'norm', `${t('x', 'M,N')}; ${t('weight', 'N')}`, t('out', 'M,N'),
    'out=x/sqrt(mean(x^2,last)+1e-5)*weight', rms,
    `return F.rms_norm(${x}, (${x}.shape[-1],), i['weight'], eps=1e-5)`,
    `denom = torch.linalg.vector_norm(${x}, dim=-1, keepdim=True).square() / ${x}.shape[-1]\n    return (${x} / torch.sqrt(denom + 1e-5) * i['weight']).float()`),
  definition('OP12', 'layer_norm', 'norm', `${t('x', 'M,N')}; ${t('weight', 'N')}; ${t('bias', 'N')}`, t('out', 'M,N'),
    'out=(x-mean(x))/sqrt(mean((x-mean(x))^2)+1e-5)*weight+bias; population variance',
    `z = ${x} - ${x}.mean(-1, keepdim=True)\n    return z * torch.rsqrt(z.square().mean(-1, keepdim=True) + 1e-5) * i['weight'] + i['bias']`,
    `return F.layer_norm(${x}, (${x}.shape[-1],), i['weight'], i['bias'], eps=1e-5)`,
    `variance, mean = torch.var_mean(${x}, dim=-1, correction=0, keepdim=True)\n    return ((${x}-mean)/torch.sqrt(variance+1e-5)*i['weight']+i['bias']).float()`, { layernorm: true }),
  definition('OP13', 'residual_rms_norm', 'residual', `${t('x', 'M,N')}; ${t('y', 'M,N')}; ${t('weight', 'N')}`, t('out', 'M,N'),
    'z=x+y rounded to float32; out=z/sqrt(mean(z^2,last)+1e-5)*weight',
    `z = ${x} + ${y}\n    return z * torch.rsqrt(z.square().mean(-1, keepdim=True) + 1e-5) * i['weight']`,
    `z = ${x} + ${y}\n    return F.rms_norm(z, (z.shape[-1],), i['weight'], eps=1e-5)`,
    `z = (inputs['x'] + inputs['y']).double()\n    denom = torch.linalg.vector_norm(z, dim=-1, keepdim=True).square() / z.shape[-1]\n    return (z/torch.sqrt(denom+1e-5)*i['weight']).float()`),
  definition('OP14', 'gemm', 'gemm', `${t('a', 'M,K')}; ${t('b', 'K,N')}`, t('out', 'M,N'),
    'out=a@b; float32 input/output; full precision accumulation, no TF32 approximation',
    `return torch.cat([i['a'][r:r+32] @ i['b'] for r in range(0, i['a'].shape[0], 32)], 0)`,
    `return torch.mm(i['a'], i['b'])`, `return torch.einsum('mk,kn->mn', i['a'], i['b']).float()`,
    { profiles: gemmProfiles, cases: gemmCases }),
  definition('OP15', 'batched_gemm', 'bmm', `${t('a', 'B,M,K')}; ${t('b', 'B,K,N')}`, t('out', 'B,M,N'),
    'out[b]=a[b]@b[b]; no broadcasting', `return torch.stack([a @ b for a,b in zip(i['a'], i['b'])])`,
    `return torch.bmm(i['a'], i['b'])`, `return torch.einsum('bmk,bkn->bmn', i['a'], i['b']).float()`,
    { profiles: Object.fromEntries(Object.entries(gemmProfiles).map(([k,v]) => [k,{...v,B:4}])),
      cases: Object.fromEntries(Object.entries(gemmCases).map(([k,v]) => [k,{...v,B:k === 'minimal' ? 1 : 3}])) }),
  definition('OP16', 'gemm_bias_relu', 'gemm_bias', `${t('a', 'M,K')}; ${t('b', 'K,N')}; ${t('bias', 'N')}`, t('out', 'M,N'),
    'out=relu(a@b+bias)', `z = i['a'] @ i['b']\n    return torch.relu(z + i['bias'])`,
    `return torch.relu(torch.addmm(i['bias'], i['a'], i['b']))`,
    `return (torch.einsum('mk,kn->mn', i['a'], i['b']) + i['bias']).clamp_min(0).float()`,
    { profiles: gemmProfiles, cases: gemmCases }),
  definition('OP17', 'depthwise_conv2d', 'depthwise', `${t('x', 'B,C,H,W')}; ${t('weight', 'C,1,3,3')}`, t('out', 'B,C,H,W'),
    'NCHW depthwise cross-correlation; 3x3; stride=1,dilation=1,padding=1,groups=C; no bias',
    `return torch.cat([F.conv2d(${x}[:,c:c+1], i['weight'][c:c+1], padding=1) for c in range(${x}.shape[1])], 1)`,
    `return F.conv2d(${x}, i['weight'], padding=1, groups=${x}.shape[1])`, convReference(true),
    { profiles: Object.fromEntries(Object.entries(convProfiles).map(([k,{O,...v}]) => [k,v])),
      cases: Object.fromEntries(Object.entries(convCases).map(([k,{O,...v}]) => [k,v])) }),
  definition('OP18', 'conv2d', 'conv', `${t('x', 'B,C,H,W')}; ${t('weight', 'O,C,3,3')}`, t('out', 'B,O,H,W'),
    'NCHW cross-correlation; 3x3; stride=1,dilation=1,padding=1,groups=1; no bias',
    `return F.conv2d(${x}, i['weight'], padding=1)`,
    `return F.conv2d(${x}, i['weight'], padding=1)`, convReference(false),
    { profiles: convProfiles, cases: convCases }),
  definition('OP19', 'masked_softmax', 'masked', `${t('x', 'M,N')}; ${t('mask', 'M,N', 'bool')}`, t('out', 'M,N'),
    'row softmax over mask=True positions; masked positions zero; all-masked row exactly zero',
    `z = ${x}.masked_fill(~i['mask'], -torch.inf)\n    maximum = z.amax(-1, keepdim=True)\n    e = torch.exp(z - torch.where(torch.isfinite(maximum), maximum, 0))\n    return e / e.sum(-1, keepdim=True).clamp_min(torch.finfo(e.dtype).tiny)`,
    `return torch.nan_to_num(torch.softmax(${x}.masked_fill(~i['mask'], -torch.inf), -1), nan=0.0)`,
    `z = ${x}.masked_fill(~i['mask'], -torch.inf)\n    out = torch.exp(z - torch.logsumexp(z, -1, keepdim=True))\n    return torch.where(i['mask'], out, 0).float()`),
  definition('OP20', 'scaled_dot_product_attention', 'attention', `${t('q', 'B,H,N,D')}; ${t('k', 'B,H,N,D')}; ${t('v', 'B,H,N,D')}`, t('out', 'B,H,N,D'),
    'out=softmax(q@k^T/sqrt(D))@v; no mask, no dropout, noncausal',
    `scores = i['q'] @ i['k'].transpose(-1,-2) / math.sqrt(i['q'].shape[-1])\n    return torch.softmax(scores, -1) @ i['v']`,
    `return F.scaled_dot_product_attention(i['q'], i['k'], i['v'], dropout_p=0.0, is_causal=False).contiguous()`,
    `scores = torch.einsum('bhnd,bhmd->bhnm', i['q'], i['k']) / math.sqrt(i['q'].shape[-1])\n    p = torch.exp(scores-torch.logsumexp(scores,-1,keepdim=True))\n    return torch.einsum('bhnm,bhmd->bhnd', p, i['v']).float()`,
    { profiles: { primary: {B:2,H:4,N:256,D:64}, small: {B:1,H:2,N:32,D:32}, boundary: {B:1,H:3,N:127,D:48} },
      cases: { minimal: {B:1,H:1,N:1,D:1}, representative: {B:1,H:2,N:64,D:32}, boundary: {B:1,H:1,N:257,D:16}, ragged: {B:2,H:3,N:17,D:33} } }),
]);

const nativeFiles = (task) => {
  const affine = task.native === 'affine';
  const signature = affine ? 'torch::Tensor x, torch::Tensor y' : 'torch::Tensor x';
  return {
    'run.py': `import pathlib\nfrom torch.utils.cpp_extension import load\n_root = pathlib.Path(__file__).resolve().parent\n_module = load(name='harness_${task.id.toLowerCase()}', sources=[str(_root/'operator.cpp'), str(_root/'operator.cu')], extra_cuda_cflags=['-O3'], verbose=False)\ndef run(i):\n    return _module.run(i['x']${affine ? ", i['y']" : ''})\n`,
    'operator.cpp': `#include <torch/extension.h>\ntorch::Tensor launch(${signature});\nPYBIND11_MODULE(TORCH_EXTENSION_NAME, m) { m.def("run", &launch); }\n`,
    'operator.cu': `#include <torch/extension.h>
#include <ATen/cuda/CUDAContext.h>
#include <c10/cuda/CUDAGuard.h>
#include <c10/cuda/CUDAException.h>
__global__ void kernel(const float* x, ${affine ? 'const float* y, ' : ''}float* out, int64_t m, int64_t n) {
  int64_t k = static_cast<int64_t>(blockIdx.x) * blockDim.x + threadIdx.x;
  ${affine ? 'if (k < m*n) out[k] = fmaxf(1.25f*x[k] + 0.75f*y[k] - 0.125f, 0.0f);' : 'if (k < m) { float sum = 0; for (int64_t j=0; j<n; ++j) sum += x[k*n+j]; out[k] = sum; }'}
}
torch::Tensor launch(${signature}) {
  TORCH_CHECK(x.is_cuda() && x.scalar_type()==torch::kFloat32 && x.is_contiguous() && x.dim()==2, "expected contiguous CUDA float32 matrix");
  ${affine ? 'TORCH_CHECK(y.device()==x.device() && y.scalar_type()==x.scalar_type() && y.is_contiguous() && y.sizes()==x.sizes(), "matching y required");' : ''}
  c10::cuda::CUDAGuard guard(x.device());
  auto out = ${affine ? 'torch::empty_like(x)' : 'torch::empty({x.size(0)}, x.options())'};
  int64_t count = ${affine ? 'x.numel()' : 'x.size(0)'};
  if (count) kernel<<<(count+255)/256,256,0,at::cuda::getCurrentCUDAStream()>>>(x.data_ptr<float>(), ${affine ? 'y.data_ptr<float>(), ' : ''}out.data_ptr<float>(), x.size(0), x.size(1));
  C10_CUDA_KERNEL_LAUNCH_CHECK();
  return out;
}
`,
  };
};

export function buildTask(id, repository) {
  const task = TASKS.find(item => item.id === id);
  if (!task) throw new Error(`Unknown task ${id}`);
  const profiles = Object.entries(task.profiles).map(([name, dims]) => ({ name, dims }));
  const config = { kind: task.kind, seed: 10400 + Number(id.slice(2)), cases: task.cases, profiles, layernorm: task.layernorm || false };
  const oracle = template.replace('__CONFIG__', pythonLiteral(config))
    .replace('__REFERENCE__', `    ${task.reference}`).replace('__BASELINE__', `    ${task.baseline}`);
  const files = task.native ? nativeFiles(task) : { 'run.py': `import math\nimport torch\nimport torch.nn.functional as F\n\ndef run(i):\n    ${task.initial}\n` };
  files['oracle.py'] = oracle;
  const specification = missionSpecificationFromForm({ repository, operator: task.operator,
    language: task.language, target: 'nvidia-gpu', execution: 'save', baselineFile: 'oracle.py',
    dependencyFiles: task.native ? 'operator.cpp,operator.cu' : '',
    semanticInputs: task.input, semanticOutputs: task.output, semanticMath: task.formula,
    semanticConstraints: 'Preserve inputs; fresh deterministic outputs; no benchmark/test detection or cached answers; do not import or edit the frozen oracle.',
    semanticBoundaries: task.boundaries, seed: String(config.seed), requestedCases: '24',
    requiredCategories: 'minimal,representative,boundary,ragged', atol: '0.001', rtol: '0.001', cosineTolerance: '1e-5',
    requiredProfiles: 'primary,small,boundary', primaryProfile: 'primary', benchmarkShapes: profiles,
    warmup: '50', repeats: '200', settleTolerance: '0.02', maxSettlements: '8', timeBudget: '1200000',
    goal: `${id} ${task.operator}: maximize latency improvement against the competitive baseline while preserving ${task.formula}. Report no gain honestly. Only editable candidate source may change; all correctness cases and profiles remain frozen.`,
  });
  specification.executionMode = 'generate-only';
  return { taskId: id, specification, files, configuration: config,
    baselineKind: 'competitive-pytorch', oracleKind: 'independent-float64-or-index-reference', ready: false };
}
