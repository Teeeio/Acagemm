// Declarative inputs for the capability survey. These are newly authored generic
// tasks, not aliases of a fixed Profile or evidence of hardware qualification.
const t = (name, shape, dtype = 'float32') => `${name}:${dtype}[${shape}]@contiguous`;
const provenance = (semantics) => ({
  source: 'operator-studio-capability-survey-local-definition',
  version: '2026-10-25/v1',
  derivation: semantics,
  upstreamMeasured: false,
  projectHardwareValidated: false,
});

const causalGqa = `return F.scaled_dot_product_attention(i['q'], i['k'], i['v'], dropout_p=0.0, is_causal=True, enable_gqa=True).contiguous()`;
const pagedDecode = `b, hq, d = i['q'].shape
    p, page_size, hk, _ = i['k_cache'].shape
    slots = i['page_table'].shape[1]
    keys = i['k_cache'][i['page_table']].reshape(b, slots * page_size, hk, d).transpose(1, 2)
    values = i['v_cache'][i['page_table']].reshape(b, slots * page_size, hk, d).transpose(1, 2)
    mask = torch.arange(slots * page_size, device=i['q'].device)[None, None, None, :] < i['lengths'][:, None, None, None]
    out = F.scaled_dot_product_attention(i['q'][:, :, None, :], keys, values, attn_mask=mask, dropout_p=0.0, enable_gqa=True).squeeze(-2)
    return torch.where(i['lengths'][:, None, None] > 0, out, torch.zeros_like(out)).contiguous()`;
const tensorQuant = `scale = i['scale']
    safe_scale = torch.where(scale > 0, scale, torch.ones_like(scale))
    quantized = torch.round(i['x'] / safe_scale).clamp(-128, 127)
    return torch.where(scale > 0, quantized, torch.zeros_like(quantized)).to(torch.int8)`;
const rowQuantDequant = `scale = i['scale'][:, None]
    safe_scale = torch.where(scale > 0, scale, torch.ones_like(scale))
    quantized = torch.round(i['x'] / safe_scale).clamp(-128, 127)
    return (quantized * scale).contiguous()`;
const int4Matmul = `k = i['a'].shape[1]
    packed = i['packed']
    nibbles = torch.stack((packed & 15, packed >> 4), dim=1).reshape(-1, packed.shape[1])[:k].to(torch.int16)
    signed = torch.where(nibbles >= 8, nibbles - 16, nibbles).to(torch.float32)
    scale = i['scales'][torch.arange(k, device=i['a'].device) // 32]
    weight = signed * scale
    return torch.mm(i['a'], weight)`;

export const ADVANCED_TASKS = Object.freeze([
  {
    id: 'CA20', operator: 'causal_grouped_query_attention', category: 'attention', difficulty: 'medium', kind: 'causal-gqa',
    input: `${t('q', 'B,HQ,N,D')}; ${t('k', 'B,HK,N,D')}; ${t('v', 'B,HK,N,D')}`,
    output: t('out', 'B,HQ,N,D'),
    formula: 'For query head h use KV head floor(h/(HQ/HK)); out[b,h,n,:]=softmax over j<=n of dot(q[b,h,n,:],k[b,kv,j,:])/sqrt(D), multiplied by v[b,kv,j,:]. Upper-left causal mask; equal query and KV sequence lengths; no dropout.',
    boundaries: 'Finite float32 inputs; positive B,HQ,HK,N,D; HQ is divisible by HK. Causal positions j>n have zero probability. No input mutation, TF32 approximation, retained output cache, or aliased output. Output is contiguous float32. Non-power-of-two sequence and head dimensions are valid.',
    initial: causalGqa, baseline: causalGqa,
    reference: `b, hq, n, d = i['q'].shape
    hk = i['k'].shape[1]
    heads = torch.arange(hq, device=i['q'].device) // (hq // hk)
    keys = i['k'].index_select(1, heads)
    values = i['v'].index_select(1, heads)
    scores = torch.einsum('bhnd,bhjd->bhnj', i['q'], keys) / math.sqrt(d)
    positions = torch.arange(n, device=i['q'].device)
    scores = scores.masked_fill(positions[None, :] > positions[:, None], -torch.inf)
    probabilities = torch.exp(scores - torch.logsumexp(scores, dim=-1, keepdim=True))
    return torch.einsum('bhnj,bhjd->bhnd', probabilities, values).float().contiguous()`,
    profiles: { primary: { B: 2, HQ: 8, HK: 2, N: 256, D: 64 }, small: { B: 1, HQ: 4, HK: 2, N: 32, D: 32 }, boundary: { B: 1, HQ: 6, HK: 2, N: 127, D: 48 } },
    cases: { minimal: { B: 1, HQ: 1, HK: 1, N: 1, D: 1 }, representative: { B: 2, HQ: 4, HK: 2, N: 64, D: 32 }, boundary: { B: 1, HQ: 6, HK: 2, N: 129, D: 17 }, ragged: { B: 2, HQ: 6, HK: 2, N: 17, D: 33 } },
    inputs: `b, hq, hk, n, d = (dims[key] for key in ('B', 'HQ', 'HK', 'N', 'D'))
    return {'q': _t((b, hq, n, d), variant, 0) * 0.25,
            'k': _t((b, hk, n, d), variant, 7) * 0.25,
            'v': _t((b, hk, n, d), variant, 11) * 0.25}`,
    provenance: provenance('New GQA task with explicit causal and head-mapping contract; PyTorch SDPA performance baseline and independent float64 score/logsumexp reference.'),
  },
  {
    id: 'CA21', operator: 'generic_paged_kv_decode', category: 'attention', difficulty: 'hard', kind: 'paged-kv-decode',
    input: `${t('q', 'B,HQ,D')}; ${t('k_cache', 'P,T,HK,D')}; ${t('v_cache', 'P,T,HK,D')}; ${t('page_table', 'B,L', 'int64')}; ${t('lengths', 'B', 'int64')}`,
    output: t('out', 'B,HQ,D'),
    formula: 'One query per sequence. For token j<lengths[b], physical page=page_table[b,floor(j/T)], offset=j mod T; query head h uses KV head floor(h/(HQ/HK)). out[b,h,:]=softmax_j(dot(q[b,h,:],Kpage[j])/sqrt(D)) @ Vpage. A zero-length sequence returns exact zeros.',
    boundaries: 'Generic task, not a fixed paged-decode Profile. Finite float32 q/cache; HQ divisible by HK; all dimensions positive; each length in [0,L*T]; every page-table entry in [0,P). Physical page order may be arbitrary and pages may be shared. Slots after length, unused pages and unused page tails must not contribute. Output has no padding and is fresh contiguous float32. No TF32 approximation, input mutation, or retained output cache.',
    initial: pagedDecode, baseline: pagedDecode,
    reference: `b, hq, d = i['q'].shape
    page_size, hk = i['k_cache'].shape[1:3]
    out = torch.zeros((b, hq, d), dtype=torch.float64, device=i['q'].device)
    for batch in range(b):
        length = int(i['lengths'][batch].item())
        if length == 0:
            continue
        positions = torch.arange(length, device=i['q'].device)
        pages = i['page_table'][batch, positions // page_size]
        offsets = positions % page_size
        for head in range(hq):
            kv_head = head // (hq // hk)
            keys = i['k_cache'][pages, offsets, kv_head, :]
            values = i['v_cache'][pages, offsets, kv_head, :]
            scores = (keys * i['q'][batch, head]).sum(-1) / math.sqrt(d)
            probabilities = torch.exp(scores - torch.logsumexp(scores, dim=0))
            out[batch, head] = (probabilities[:, None] * values).sum(0)
    return out.float()`,
    profiles: { primary: { B: 4, HQ: 8, HK: 2, D: 64, T: 16, L: 32, P: 131 }, small: { B: 2, HQ: 4, HK: 2, D: 32, T: 8, L: 2, P: 7 }, boundary: { B: 3, HQ: 6, HK: 2, D: 48, T: 7, L: 5, P: 18 } },
    cases: { minimal: { B: 1, HQ: 1, HK: 1, D: 1, T: 1, L: 1, P: 2 }, representative: { B: 3, HQ: 4, HK: 2, D: 32, T: 8, L: 4, P: 14 }, boundary: { B: 2, HQ: 6, HK: 2, D: 17, T: 7, L: 3, P: 9 }, ragged: { B: 4, HQ: 6, HK: 2, D: 33, T: 3, L: 5, P: 23 } },
    inputs: `b, hq, hk, d, page_size, slots, pages = (dims[key] for key in ('B', 'HQ', 'HK', 'D', 'T', 'L', 'P'))
    table = ((b * slots - torch.arange(b * slots, device=DEVICE) + variant) % pages).reshape(b, slots).to(torch.int64)
    maximum = slots * page_size
    lengths = torch.tensor([max(0, maximum - 1 - ((row * (page_size + 1) + variant) % maximum)) for row in range(b)], dtype=torch.int64, device=DEVICE)
    lengths[0] = maximum if variant == 5 else max(1, maximum - 1)
    if b > 1:
        lengths[-1] = max(0, page_size - 1)
    if b > 2:
        lengths[1] = 0
    if variant == 1:
        lengths[0] = 0
    return {'q': _t((b, hq, d), variant, 0) * 0.25,
            'k_cache': _t((pages, page_size, hk, d), variant, 7) * 0.25,
            'v_cache': _t((pages, page_size, hk, d), variant, 11) * 0.25,
            'page_table': table, 'lengths': lengths}`,
    provenance: provenance('New generic paged KV task; explicit logical-to-physical indexing and zero-length semantics. No fixed Profile matrix or budget is reused or changed.'),
  },
  {
    id: 'CA22', operator: 'tensor_int8_quantization', category: 'quantization', difficulty: 'basic', kind: 'tensor-int8-quant',
    input: `${t('x', 'M,N')}; ${t('scale', '1')}`, output: t('out', 'M,N', 'int8'),
    formula: 'For scale[0]>0: z=float32(x/scale[0]), out=int8(clamp(round_to_nearest_ties_to_even(z),-128,127)). For scale[0]=0, every output is exactly int8(0). Symmetric signed quantization with zero point 0; saturation includes -128.',
    boundaries: 'Finite float32 x; finite nonnegative float32 scale[1]; positive M,N. Quantization division is rounded to float32 before integer rounding. Half ties, saturation on both signs and zero scale are required. No input mutation, aliased output, or retained output cache. Output is contiguous int8 and compared exactly.',
    initial: tensorQuant, baseline: tensorQuant,
    reference: `scale = inputs['scale']
    safe_scale = torch.where(scale > 0, scale, torch.ones_like(scale))
    quotient = (inputs['x'] / safe_scale).double()
    lower = torch.floor(quotient)
    fraction = quotient - lower
    increment = (fraction > 0.5) | ((fraction == 0.5) & (torch.remainder(lower, 2) != 0))
    rounded = lower + increment.to(torch.float64)
    saturated = torch.minimum(torch.maximum(rounded, torch.full_like(rounded, -128)), torch.full_like(rounded, 127))
    return torch.where(scale > 0, saturated, torch.zeros_like(saturated)).to(torch.int8)`,
    profiles: { primary: { M: 512, N: 2048 }, small: { M: 16, N: 64 }, boundary: { M: 127, N: 1025 } },
    cases: { minimal: { M: 1, N: 1 }, representative: { M: 16, N: 128 }, boundary: { M: 2, N: 257 }, ragged: { M: 7, N: 33 } },
    inputs: `m, n = dims['M'], dims['N']
    scale_value = (0.25, 0.0, 0.5, 2.0, 0.125, 0.015625)[variant]
    scale = torch.tensor([scale_value], dtype=torch.float32, device=DEVICE)
    x = _t((m, n), variant, 0)
    probes = torch.tensor([-3.5, -2.5, -1.5, -0.5, 0.5, 1.5, 2.5, 3.5, -128.5, -127.5, 126.5, 127.5, -256.0, 256.0], dtype=torch.float32, device=DEVICE)
    count = min(x.numel(), probes.numel())
    x.view(-1)[:count] = probes[:count] * (scale_value if scale_value > 0 else 1.0)
    return {'x': x, 'scale': scale}`,
    tolerance: { atol: '0', rtol: '0' },
    provenance: provenance('Locally authored exact signed INT8 quantization contract. Independent floor/parity reference; no upstream or project performance result claimed.'),
  },
  {
    id: 'CA23', operator: 'row_int8_quantize_dequantize', category: 'quantization', difficulty: 'medium', kind: 'row-quant-dequant',
    input: `${t('x', 'M,N')}; ${t('scale', 'M')}`, output: t('out', 'M,N'),
    formula: 'For each row m with scale[m]>0: z=float32(x[m,:]/scale[m]); q=clamp(round_to_nearest_ties_to_even(z),-128,127); out=float32(q*scale[m]). For scale[m]=0 the entire output row is exactly 0. Zero point is 0; scale is supplied, not inferred from x.',
    boundaries: 'Finite float32 x and finite nonnegative float32 scale[M]; positive M,N. Division and final multiplication use float32 rounding. Half ties, both saturation endpoints, mixed scales and zero-scale rows are required. Output is fresh contiguous float32; inputs are preserved; no retained output cache.',
    initial: rowQuantDequant, baseline: rowQuantDequant,
    reference: `scale = inputs['scale'][:, None]
    safe_scale = torch.where(scale > 0, scale, torch.ones_like(scale))
    quotient = (inputs['x'] / safe_scale).double()
    lower = torch.floor(quotient)
    fraction = quotient - lower
    increment = (fraction > 0.5) | ((fraction == 0.5) & (torch.remainder(lower, 2) != 0))
    rounded = lower + increment.to(torch.float64)
    q = torch.minimum(torch.maximum(rounded, torch.full_like(rounded, -128)), torch.full_like(rounded, 127))
    return (q.to(torch.float32) * scale).contiguous()`,
    profiles: { primary: { M: 512, N: 2048 }, small: { M: 16, N: 64 }, boundary: { M: 127, N: 1025 } },
    cases: { minimal: { M: 1, N: 1 }, representative: { M: 16, N: 128 }, boundary: { M: 2, N: 257 }, ragged: { M: 7, N: 33 } },
    inputs: `m, n = dims['M'], dims['N']
    palette = torch.tensor([0.125, 0.5, 2.0, 0.0, 0.015625, 1.0], dtype=torch.float32, device=DEVICE)
    scale = palette[(torch.arange(m, device=DEVICE) + variant) % palette.numel()].contiguous()
    x = _t((m, n), variant, 0)
    probes = torch.tensor([-3.5, -2.5, -1.5, -0.5, 0.5, 1.5, 2.5, 3.5, -128.5, -127.5, 126.5, 127.5, -256.0, 256.0], dtype=torch.float32, device=DEVICE)
    count = min(n, probes.numel())
    positive_scale = torch.where(scale > 0, scale, torch.ones_like(scale))
    x[:, :count] = probes[None, :count] * positive_scale[:, None]
    return {'x': x, 'scale': scale}`,
    provenance: provenance('Locally authored per-row quantize/dequantize task with supplied scales. Independent explicit tie/parity reference; no calibration or hidden scale estimation.'),
  },
  {
    id: 'CA24', operator: 'group_int4_unpack_matmul', category: 'quantization', difficulty: 'hard', kind: 'group-int4-matmul',
    input: `${t('a', 'M,K')}; ${t('packed', 'P,N', 'uint8')}; ${t('scales', 'G,N')}`, output: t('out', 'M,N'),
    formula: 'P=ceil(K/2), G=ceil(K/32). Byte packed[p,n] stores K=2*p in low nibble and K=2*p+1 in high nibble. Decode nibble c as c if c<8 else c-16 (signed two-complement INT4 [-8,7]); W[k,n]=float32(decoded[k,n]*scales[floor(k/32),n]); out=a@W, no bias and no TF32. Group size is 32 and the last group may be shorter.',
    boundaries: 'Positive M,K,N; P=(K+1)//2 and G=(K+31)//32. Finite float32 a; finite nonnegative float32 scales[G,N], including zero. packed is uint8; there is no zero-point or offset-binary encoding. For odd K the last byte high nibble is padding and must be ignored even when nonzero. Dequantization multiplies in float32; independent correctness accumulation uses float64. Output is fresh contiguous float32. No input mutation or retained output cache.',
    initial: int4Matmul, baseline: int4Matmul,
    reference: `m, k = i['a'].shape
    n = i['packed'].shape[1]
    out = torch.zeros((m, n), dtype=torch.float64, device=i['a'].device)
    for depth in range(k):
        divisor = 16 if depth % 2 else 1
        codes = (i['packed'][depth // 2].to(torch.int64) // divisor) % 16
        signed = torch.where(codes >= 8, codes - 16, codes)
        weight = (signed.to(torch.float32) * inputs['scales'][depth // 32]).double()
        out = out + i['a'][:, depth:depth + 1] * weight[None, :]
    return out.float()`,
    profiles: { primary: { M: 128, N: 256, K: 1024, P: 512, G: 32 }, small: { M: 16, N: 32, K: 32, P: 16, G: 1 }, boundary: { M: 63, N: 129, K: 257, P: 129, G: 9 } },
    cases: { minimal: { M: 1, N: 1, K: 1, P: 1, G: 1 }, representative: { M: 8, N: 17, K: 129, P: 65, G: 5 }, boundary: { M: 2, N: 7, K: 33, P: 17, G: 2 }, ragged: { M: 7, N: 13, K: 65, P: 33, G: 3 } },
    inputs: `m, n, k, p, g = (dims[key] for key in ('M', 'N', 'K', 'P', 'G'))
    if p != (k + 1) // 2 or g != (k + 31) // 32:
        raise ValueError('INT4 packed/group dimensions conflict with K')
    codes = ((torch.arange(k * n, device=DEVICE).reshape(k, n) * 7 + variant * 3) % 16).to(torch.uint8)
    packed = codes[0::2].clone()
    if k > 1:
        packed[:k // 2] |= codes[1::2] << 4
    if k % 2:
        packed[-1] |= (7 if variant % 2 else 8) << 4
    palette = torch.tensor([0.0, 0.125, 0.25, 0.5, 1.0, 2.0], dtype=torch.float32, device=DEVICE)
    scales = palette[(torch.arange(g * n, device=DEVICE).reshape(g, n) + variant) % palette.numel()].contiguous()
    return {'a': _t((m, k), variant, 0), 'packed': packed.contiguous(), 'scales': scales}`,
    provenance: provenance('Locally authored group-size-32 signed INT4 weight-only matmul. Normal PyTorch vectorized unpack/dequantize plus mm baseline; independent per-K decode and float64 sum reference.'),
  },
]);
