// Declarative task materials only. No provider, execution, queue or workflow code.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { missionSpecificationFromForm } from '../../tools/local-c500-tester/mission-spec.mjs';
import { TASKS as ORIGINAL_TASKS } from './tasks.mjs';
import { ADVANCED_TASKS } from './capability-advanced.mjs';

const template = readFileSync(fileURLToPath(new URL('./capability-oracle-template.py', import.meta.url)), 'utf8');
const py = value => value === null ? 'None' : value === true ? 'True' : value === false ? 'False'
  : Array.isArray(value) ? `[${value.map(py).join(', ')}]`
    : typeof value === 'object' ? `{${Object.entries(value).map(([k, v]) => `${JSON.stringify(k)}: ${py(v)}`).join(', ')}}`
      : JSON.stringify(value);
const t = (name, shape, dtype = 'float32', layout = 'contiguous') => `${name}:${dtype}[${shape}]@${layout}`;
const matrixProfiles = { primary: { M: 512, N: 2048 }, small: { M: 16, N: 64 }, boundary: { M: 127, N: 1025 } };
const matrixCases = { minimal: { M: 1, N: 1 }, representative: { M: 32, N: 256 }, boundary: { M: 2, N: 4097 }, ragged: { M: 7, N: 33 } };
const floatBoundaries = 'Finite float32 inputs; positive tensor dimensions unless a metadata length explicitly permits zero. Fresh contiguous output, no input mutation, no retained outputs or test/benchmark detection. Arithmetic is float32 unless the formula specifies otherwise. Correctness reference may evaluate in float64, with explicit float32 rounding at declared intermediate boundaries.';
const definition = (id, operator, category, difficulty, input, output, formula, initial, reference, extra = {}) => ({
  id, operator, category, difficulty, kind: operator, input, output, formula,
  initial, baseline: initial, reference, profiles: matrixProfiles, cases: matrixCases,
  inputs: "return {'x': _t((dims['M'], dims['N']), variant)}",
  boundaries: floatBoundaries, provenance: ['New capability task; ordinary PyTorch initial implementation and independently expressed correctness reference.'],
  ...extra,
});

const reusedInputs = task => {
  if (['matrix', 'bias', 'norm', 'residual'].includes(task.kind)) {
    return `m, n = dims['M'], dims['N']
    result = {'x': _t((m, n), variant)}
    ${task.kind === 'residual' ? "result['y'] = _t((m, n), variant, 7)" : ''}
    ${['norm', 'residual'].includes(task.kind) ? "result['weight'] = _t((n,), 0, 11) * 0.25 + 1" : ''}
    ${task.kind === 'bias' ? "result['bias'] = _t((n,), 0, 11) * 0.25 + 1" : ''}
    ${task.layernorm ? "result['bias'] = _t((n,), 0, 19) * 0.1" : ''}
    return result`;
  }
  if (task.kind === 'gemm') return `m, n, k = dims['M'], dims['N'], dims['K']
    return {'a': _t((m, k), variant), 'b': _t((k, n), variant, 7)}`;
  if (task.kind === 'conv') return `b, c, h, w, o = (dims[key] for key in ('B', 'C', 'H', 'W', 'O'))
    return {'x': _t((b, c, h, w), variant), 'weight': _t((o, c, 3, 3), variant, 7) * 0.1}`;
  if (task.kind === 'attention') return `b, h, n, d = (dims[key] for key in ('B', 'H', 'N', 'D'))
    return {name: (_t((b, h, n, d), variant, salt) * 0.25).contiguous() for name, salt in [('q', 0), ('k', 7), ('v', 11)]}`;
  throw new Error(`No capability input mapping for original kind ${task.kind}`);
};
const reuse = (sourceId, id, category, difficulty, changes = {}) => {
  const source = ORIGINAL_TASKS.find(task => task.id === sourceId);
  if (!source) throw new Error(`Missing original task ${sourceId}`);
  // Reuse the ordinary library baseline, never an old optimized candidate or a
  // deliberately slower chunked/native initial implementation.
  const { native, language, ...original } = source;
  return { ...original, id, category, difficulty, initial: source.baseline,
    inputs: reusedInputs(source),
    provenance: [`scripts/local-nvidia-harness/tasks.mjs ${sourceId}: frozen semantic formula, independent reference, cases and profiles; ordinary PyTorch baseline becomes this fresh seed.`],
    boundaries: `${source.boundaries} ${floatBoundaries}`, ...changes };
};

const pagedProfiles = { primary: { B: 8, P: 131, T: 16, S: 16, L: 256, D: 64 }, small: { B: 2, P: 11, T: 4, S: 4, L: 16, D: 16 }, boundary: { B: 3, P: 24, T: 8, S: 7, L: 53, D: 33 } };
const pagedCases = { minimal: { B: 1, P: 2, T: 1, S: 1, L: 1, D: 1 }, representative: { B: 3, P: 17, T: 8, S: 5, L: 40, D: 16 }, boundary: { B: 2, P: 9, T: 4, S: 3, L: 11, D: 7 }, ragged: { B: 4, P: 25, T: 8, S: 6, L: 43, D: 33 } };
const conv1Profiles = { primary: { B: 4, C: 32, H: 64, W: 64, O: 64 }, small: { B: 1, C: 4, H: 8, W: 8, O: 8 }, boundary: { B: 2, C: 7, H: 31, W: 33, O: 13 } };
const conv1Cases = { minimal: { B: 1, C: 1, H: 1, W: 1, O: 1 }, representative: { B: 2, C: 4, H: 16, W: 16, O: 8 }, boundary: { B: 1, C: 3, H: 1, W: 17, O: 5 }, ragged: { B: 1, C: 7, H: 13, W: 19, O: 11 } };

const CORE_TASKS = [
  definition('CA01', 'silu', 'elementwise-fusion', 'basic', t('x', 'M,N'), t('out', 'M,N'),
    'out = x * sigmoid(x)', "return F.silu(i['x'])", "return (i['x'] / (1 + torch.exp(-i['x']))).float()",
    { provenance: ['New unfused SiLU task; scalar formula shared with original OP03, no old candidate source reused.'] }),
  reuse('OP02', 'CA02', 'elementwise-fusion', 'medium'),
  definition('CA03', 'silu_gate_residual', 'elementwise-fusion', 'hard', `${t('x', 'M,N')}; ${t('gate', 'M,N')}; ${t('residual', 'M,N')}`, t('out', 'M,N'),
    's = float32(x*sigmoid(x)); p = float32(s*gate); out = float32(p+residual)',
    "return F.silu(i['x']) * i['gate'] + i['residual']",
    "s = (i['x'] / (1 + torch.exp(-i['x']))).float().double()\n    p = (s * i['gate']).float().double()\n    return (p + i['residual']).float()",
    { inputs: "shape = (dims['M'], dims['N'])\n    return {'x': _t(shape, variant), 'gate': _t(shape, variant, 7), 'residual': _t(shape, variant, 19) * 0.25}",
      provenance: ['Original OP03 SiLU-gate formula extended with explicit residual and float32 intermediate rounding; new independent reference.'] }),
  reuse('OP04', 'CA04', 'layout-index', 'basic'),
  definition('CA05', 'strided_row_gather', 'layout-index', 'medium', `${t('x', 'M,N', 'float32', 'strided')}; ${t('index', 'M,J', 'int64')}`, t('out', 'M,J'),
    'out[m,j]=x[m,index[m,j]]; x has nonunit positive column stride and nonzero storage offset; indices may repeat',
    "return torch.gather(i['x'], 1, i['index'])",
    "return torch.stack([i['x'][r].index_select(0, i['index'][r]) for r in range(i['x'].shape[0])]).float()",
    { profiles: { primary: { M: 512, N: 2048, J: 1024 }, small: { M: 16, N: 64, J: 32 }, boundary: { M: 127, N: 1025, J: 513 } },
      cases: { minimal: { M: 1, N: 1, J: 1 }, representative: { M: 32, N: 256, J: 127 }, boundary: { M: 2, N: 4097, J: 13 }, ragged: { M: 7, N: 33, J: 19 } },
      inputs: "m, n, j = dims['M'], dims['N'], dims['J']\n    backing = _t((m, n * 3 + 2), variant)\n    index = (torch.arange(m*j, device=DEVICE).reshape(m, j) * 7 + variant) % n\n    index[:, 0] = n-1\n    if j > 1:\n        index[:, 1] = index[:, 0]\n    return {'x': backing[:, 1:1+3*n:3], 'index': index}",
      provenance: ['Combines original OP05 positive-stride storage with OP06 legal gather semantics; retains duplicates, final index and noncontiguous input.'] }),
  definition('CA06', 'paged_variable_gather', 'layout-index', 'hard', `${t('cache', 'P,T,D')}; ${t('table', 'B,S', 'int64')}; ${t('lengths', 'B', 'int64')}`, t('out', 'B,L,D'),
    'L=maximum logical capacity for the frozen case; out[b,j]=cache[table[b,j//T],j%T] for j<lengths[b], else zero; output logical length L is supplied by positions input',
    "positions = i['positions']\n    page = i['table'][:, positions // i['cache'].shape[1]]\n    gathered = i['cache'][page, positions[None, :] % i['cache'].shape[1]]\n    return torch.where((positions[None, :] < i['lengths'][:, None])[:, :, None], gathered, 0)",
    "out = torch.zeros((i['table'].shape[0], i['positions'].numel(), i['cache'].shape[-1]), dtype=torch.float32, device=i['cache'].device)\n    for b in range(out.shape[0]):\n        for j in range(int(i['lengths'][b])):\n            page = int(i['table'][b, j // i['cache'].shape[1]])\n            out[b, j] = i['cache'][page, j % i['cache'].shape[1]].float()\n    return out",
    { input: `${t('cache', 'P,T,D')}; ${t('table', 'B,S', 'int64')}; ${t('lengths', 'B', 'int64')}; ${t('positions', 'L', 'int64')}`,
      profiles: pagedProfiles, cases: pagedCases,
      inputs: "b, p, t, s, length, d = (dims[k] for k in ('B','P','T','S','L','D'))\n    generator = torch.Generator(device='cpu').manual_seed(CONFIG['seed'] + variant)\n    table = torch.randperm(p, generator=generator)[:b*s].reshape(b, s).to(DEVICE)\n    choices = [length, 0, 1, min(length,t-1), min(length,t), min(length,t+1)]\n    lengths = torch.tensor([choices[(r+variant)%6] for r in range(b)], dtype=torch.int64, device=DEVICE)\n    return {'cache': _t((p,t,d), variant), 'table': table, 'lengths': lengths, 'positions': torch.arange(length, dtype=torch.int64, device=DEVICE)}",
      boundaries: `${floatBoundaries} Metadata is legal: table values index physical pages; positions is the contiguous logical position vector 0..L-1; lengths in [0,L]; S*T>=L. Page tables are shuffled. Zero-length output rows and invalid tail positions are exactly zero. This is a new generic gather task, not any fixed attention Profile.`,
      provenance: ['New standalone paged-gather task; page/offset indexing semantics reviewed against client-runtime/fixed-operator-profiles.mjs pagedDecodePython; no fixed Profile matrix or old kernel reused.'] }),
  reuse('OP07', 'CA07', 'reduction-scan', 'basic'),
  reuse('OP09', 'CA08', 'reduction-scan', 'medium'),
  definition('CA09', 'segmented_inclusive_scan', 'reduction-scan', 'hard', `${t('x', 'M,N')}; ${t('starts', 'M,N', 'bool')}`, t('out', 'M,N'),
    'Inclusive sum within each row segment; starts[m,j]=True starts a new segment at j, starts[:,0] is always True; output[m,j]=sum x[m,k] since the last start through j',
    "out = torch.empty_like(i['x'])\n    for r in range(i['x'].shape[0]):\n        boundaries = torch.nonzero(i['starts'][r], as_tuple=False).flatten().tolist() + [i['x'].shape[1]]\n        for left, right in zip(boundaries, boundaries[1:]):\n            out[r, left:right] = torch.cumsum(i['x'][r, left:right], 0)\n    return out",
    "out = torch.empty(i['x'].shape, dtype=torch.float32, device=i['x'].device)\n    carry = torch.zeros(i['x'].shape[0], dtype=torch.float64, device=i['x'].device)\n    for j in range(i['x'].shape[1]):\n        carry = torch.where(i['starts'][:, j], 0, carry) + i['x'][:, j]\n        out[:, j] = carry.float()\n    return out",
    { inputs: "m, n = dims['M'], dims['N']\n    positions = torch.arange(n, device=DEVICE)[None,:]\n    rows = torch.arange(m, device=DEVICE)[:,None]\n    starts = ((positions + rows) % (variant * 7 + 3)) == 0\n    if variant == 1:\n        starts = torch.ones((m,n), dtype=torch.bool, device=DEVICE)\n    elif variant == 2:\n        starts = torch.zeros((m,n), dtype=torch.bool, device=DEVICE)\n    starts[:,0] = True\n    return {'x': _t((m,n), variant), 'starts': starts}",
      provenance: ['Original OP10 float64 sequential scan reference extended with independently applied per-row reset masks; PyTorch baseline uses one cumsum per actual segment.'] }),
  reuse('OP11', 'CA10', 'normalization', 'basic'),
  reuse('OP12', 'CA11', 'normalization', 'medium'),
  definition('CA12', 'residual_bias_layer_norm', 'normalization', 'hard', `${t('x', 'M,N')}; ${t('residual', 'M,N')}; ${t('bias', 'N')}; ${t('weight', 'N')}; ${t('offset', 'N')}`, t('out', 'M,N'),
    'z=float32(float32(x+residual)+bias); out=(z-mean(z))/sqrt(mean((z-mean(z))^2)+1e-5)*weight+offset; population variance',
    "z = (i['x'] + i['residual']) + i['bias']\n    return F.layer_norm(z, (z.shape[-1],), i['weight'], i['offset'], eps=1e-5)",
    "z = ((inputs['x'] + inputs['residual']) + inputs['bias']).double()\n    mean = z.sum(-1, keepdim=True) / z.shape[-1]\n    centered = z - mean\n    variance = (centered * centered).sum(-1, keepdim=True) / z.shape[-1]\n    return (centered / torch.sqrt(variance + 1e-5) * i['weight'] + i['offset']).float()",
    { inputs: "m,n=dims['M'],dims['N']\n    return {'x': _t((m,n),variant), 'residual': _t((m,n),variant,7), 'bias': _t((n,),0,11)*0.1, 'weight': _t((n,),0,19)*0.25+1, 'offset': _t((n,),0,29)*0.1}",
      provenance: ['Original OP12 population-variance LayerNorm semantics and OP13 explicit residual-rounding contract; new bias/residual fusion, independent sums-of-centered-values reference.'] }),
  reuse('OP14', 'CA13', 'matrix-multiply', 'basic'),
  definition('CA14', 'batched_gemm_relu', 'matrix-multiply', 'medium', `${t('a', 'B,M,K')}; ${t('b', 'B,K,N')}`, t('out', 'B,M,N'),
    'out[b]=relu(a[b]@b[b]); no broadcasting; full float32 multiplication, no TF32',
    "return torch.relu(torch.bmm(i['a'], i['b']))",
    "return torch.einsum('bmk,bkn->bmn', i['a'], i['b']).clamp_min(0).float()",
    { profiles: { primary: { B: 4, M: 256, N: 256, K: 256 }, small: { B: 2, M: 32, N: 64, K: 32 }, boundary: { B: 3, M: 127, N: 257, K: 129 } },
      cases: { minimal: { B: 1, M: 1, N: 1, K: 1 }, representative: { B: 3, M: 32, N: 48, K: 64 }, boundary: { B: 2, M: 2, N: 7, K: 2049 }, ragged: { B: 3, M: 17, N: 33, K: 65 } },
      inputs: "b,m,n,k=(dims[s] for s in ('B','M','N','K'))\n    return {'a': _t((b,m,k),variant), 'b': _t((b,k,n),variant,7)}",
      provenance: ['Original OP15 batched GEMM plus OP16 ReLU semantics; independent double einsum reference, ordinary bmm/relu seed.'] }),
  definition('CA15', 'grouped_variable_gemm', 'matrix-multiply', 'hard', `${t('a', 'G,M,K')}; ${t('b', 'G,K,N')}; ${t('sizes', 'G,3', 'int64')}`, t('out', 'G,M,N'),
    'sizes[g]=(m_g,n_g,k_g); out[g,:m_g,:n_g]=a[g,:m_g,:k_g]@b[g,:k_g,:n_g]; all padded output entries exactly zero; groups may have zero k',
    "out = torch.zeros((i['a'].shape[0],i['a'].shape[1],i['b'].shape[-1]), device=i['a'].device, dtype=i['a'].dtype)\n    for g in range(out.shape[0]):\n        m,n,k = i['sizes'][g].tolist()\n        out[g,:m,:n] = torch.mm(i['a'][g,:m,:k], i['b'][g,:k,:n])\n    return out",
    "out = torch.zeros((i['a'].shape[0],i['a'].shape[1],i['b'].shape[-1]), device=i['a'].device, dtype=torch.float32)\n    for g in range(out.shape[0]):\n        m,n,k = i['sizes'][g].tolist()\n        out[g,:m,:n] = torch.einsum('mk,kn->mn', i['a'][g,:m,:k], i['b'][g,:k,:n]).float()\n    return out",
    { profiles: { primary: { G: 8, M: 256, N: 256, K: 256 }, small: { G: 3, M: 16, N: 32, K: 16 }, boundary: { G: 5, M: 127, N: 129, K: 65 } },
      cases: { minimal: { G: 1, M: 1, N: 1, K: 1 }, representative: { G: 4, M: 32, N: 48, K: 64 }, boundary: { G: 3, M: 2, N: 7, K: 513 }, ragged: { G: 5, M: 17, N: 33, K: 65 } },
      inputs: "g,m,n,k=(dims[s] for s in ('G','M','N','K'))\n    sizes = [[max(1,m-r*3%m), max(1,n-r*5%n), max(1,k-r*7%k)] for r in range(g)]\n    if variant == 5:\n        sizes[-1][2] = 0\n    return {'a': _t((g,m,k),variant), 'b': _t((g,k,n),variant,7), 'sizes': torch.tensor(sizes, dtype=torch.int64, device=DEVICE)}",
      boundaries: `${floatBoundaries} Metadata sizes obey 1<=m_g<=M,1<=n_g<=N,0<=k_g<=K. Padding storage is arbitrary and must not contribute. Full float32 arithmetic, no TF32. Group lengths are input values rather than compile-time task labels.`,
      provenance: ['New variable-size grouped GEMM task with padded tensor ABI, independent double einsum reference, no optimized seed.'] }),
  definition('CA16', 'conv2d_1x1', 'convolution', 'basic', `${t('x', 'B,C,H,W')}; ${t('weight', 'O,C,1,1')}`, t('out', 'B,O,H,W'),
    'NCHW cross-correlation; 1x1 kernel, stride=1,padding=0,dilation=1,groups=1; no bias; no TF32',
    "return F.conv2d(i['x'], i['weight'])", "return torch.einsum('bchw,oc->bohw', i['x'], i['weight'][:,:,0,0]).float().contiguous()",
    { profiles: conv1Profiles, cases: conv1Cases,
      inputs: "b,c,h,w,o=(dims[s] for s in ('B','C','H','W','O'))\n    return {'x': _t((b,c,h,w),variant), 'weight': _t((o,c,1,1),variant,7)*0.1}",
      provenance: ['Original OP18 Conv2D conventions; new 1x1 task, independent double einsum reference.'] }),
  reuse('OP18', 'CA17', 'convolution', 'medium'),
  definition('CA18', 'grouped_stride2_conv2d', 'convolution', 'hard', `${t('x', 'B,C,H,W')}; ${t('weight', 'O,CG,3,3')}`, t('out', 'B,O,OH,OW'),
    'NCHW grouped cross-correlation; groups=C/CG; O divisible by groups; kernel3x3,stride2,padding1,dilation1; OH=ceil(H/2),OW=ceil(W/2); no bias, no TF32',
    "return F.conv2d(i['x'], i['weight'], stride=2, padding=1, groups=i['x'].shape[1] // i['weight'].shape[1])",
    "b,c,h,w=i['x'].shape\n    o,cg=i['weight'].shape[:2]\n    groups=c//cg\n    og=o//groups\n    oh,ow=(h+1)//2,(w+1)//2\n    padded=F.pad(i['x'],(1,1,1,1))\n    out=torch.zeros((b,o,oh,ow), dtype=torch.float64, device=i['x'].device)\n    for g in range(groups):\n        for r in range(3):\n            for s in range(3):\n                patch=padded[:,g*cg:(g+1)*cg,r:r+2*oh:2,s:s+2*ow:2]\n                out[:,g*og:(g+1)*og] += torch.einsum('bchw,oc->bohw',patch,i['weight'][g*og:(g+1)*og,:,r,s])\n    return out.float()",
    { profiles: { primary: { B: 4, C: 32, CG: 8, H: 64, W: 64, O: 64, OH: 32, OW: 32 }, small: { B: 1, C: 4, CG: 2, H: 8, W: 8, O: 8, OH: 4, OW: 4 }, boundary: { B: 2, C: 14, CG: 2, H: 31, W: 33, O: 21, OH: 16, OW: 17 } },
      cases: { minimal: { B: 1, C: 1, CG: 1, H: 1, W: 1, O: 1, OH: 1, OW: 1 }, representative: { B: 2, C: 8, CG: 2, H: 16, W: 16, O: 12, OH: 8, OW: 8 }, boundary: { B: 1, C: 6, CG: 2, H: 1, W: 17, O: 9, OH: 1, OW: 9 }, ragged: { B: 1, C: 14, CG: 2, H: 13, W: 19, O: 21, OH: 7, OW: 10 } },
      inputs: "b,c,cg,h,w,o=(dims[s] for s in ('B','C','CG','H','W','O'))\n    return {'x': _t((b,c,h,w),variant), 'weight': _t((o,cg,3,3),variant,7)*0.1}",
      provenance: ['Original OP17/18 group/cross-correlation conventions extended to arbitrary legal groups and stride2; independent explicit spatial shifts plus double einsum reference.'] }),
  reuse('OP20', 'CA19', 'attention', 'basic'),
];

export const CAPABILITY_REPEATS = Object.freeze(['CA03', 'CA08', 'CA12', 'CA15', 'CA21', 'CA24']);
export const CAPABILITY_TASKS = Object.freeze([...CORE_TASKS, ...ADVANCED_TASKS].map(task => ({ ...task, language: 'triton', seedLanguage: 'pytorch-python' })));
if (CAPABILITY_TASKS.length !== 24 || CAPABILITY_TASKS.some((task, index) => task.id !== `CA${String(index + 1).padStart(2, '0')}`)) {
  throw new Error('Capability suite must contain exactly CA01 through CA24 in frozen category order.');
}

export function buildCapabilityTask(id, repository, { target = 'C500', missionBudgetMs = 3600000 } = {}) {
  const task = CAPABILITY_TASKS.find(item => item.id === id);
  if (!task) throw new Error(`Unknown capability task ${id}`);
  const profiles = Object.entries(task.profiles).map(([name, dims]) => ({ name, dims }));
  const config = { kind: task.kind, seed: 12500 + Number(id.slice(2)), cases: task.cases, profiles };
  const oracle = template.replace('__CONFIG__', py(config)).replace('__INPUTS__', `    ${task.inputs}`)
    .replace('__REFERENCE__', `    ${task.reference}`).replace('__BASELINE__', `    ${task.baseline}`);
  const files = { 'run.py': `import math\nimport torch\nimport torch.nn.functional as F\n\ndef run(i):\n    ${task.initial}\n`, 'oracle.py': oracle };
  const symbols = new Set([...`${task.input};${task.output}`.matchAll(/\[([^\]]*)\]/gu)]
    .flatMap(match => match[1].split(',').filter(value => /^[A-Za-z_]\w*$/u.test(value))));
  const specification = missionSpecificationFromForm({ repository, operator: task.operator,
    language: 'triton', target, execution: 'save', baselineFile: 'oracle.py',
    semanticInputs: task.input, semanticOutputs: task.output, semanticMath: task.formula,
    semanticConstraints: 'Implement the actual GPU computation in Triton. PyTorch may allocate outputs and describe shapes but cannot perform the operator as a candidate fallback. Preserve inputs; fresh deterministic contiguous output; no test/benchmark detection or cached answers; do not import or edit the immutable oracle.',
    semanticBoundaries: task.boundaries, seed: String(config.seed), requestedCases: '24',
    requiredCategories: 'minimal,representative,boundary,ragged',
    atol: task.tolerance?.atol || '0.001', rtol: task.tolerance?.rtol || '0.001', cosineTolerance: '1e-5',
    requiredProfiles: 'primary,small,boundary', primaryProfile: 'primary',
    benchmarkShapes: profiles.map(({ name, dims }) => ({ name, dims: Object.fromEntries(Object.entries(dims).filter(([key]) => symbols.has(key))) })),
    warmup: '50', repeats: '200', settleTolerance: '0.02', maxSettlements: '8', timeBudget: String(missionBudgetMs),
    goal: `${id} ${task.category}/${task.difficulty}: generate a correct Triton implementation of ${task.formula}, then improve stable latency against the ordinary PyTorch baseline. Report failure/no gain honestly. All cases, tolerances and profiles are immutable. Candidate limit and 1/3/5/10 checkpoints are owned by the frozen execution budget.`,
  });
  specification.executionMode = 'generate-only';
  return { taskId: id, specification, files, configuration: config,
    category: task.category, difficulty: task.difficulty, boundaries: task.boundaries, provenance: task.provenance,
    baselineKind: 'ordinary-pytorch', oracleKind: 'independent-expression-reference', ready: false };
}
