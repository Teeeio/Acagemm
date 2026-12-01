# Independent CPU-float64 correctness reference and NPU3-only performance baseline.
# The reviewed worker/launcher pins logical3; input allocation below is npu:3.
import math
import torch
import torch.nn.functional as F

CONFIG = {"kind": "matrix", "seed": 10409, "cases": {"minimal": {"M": 1, "N": 1}, "representative": {"M": 32, "N": 256}, "boundary": {"M": 2, "N": 4097}, "ragged": {"M": 7, "N": 33}}, "profiles": [{"name": "primary", "dims": {"M": 512, "N": 2048}}, {"name": "small", "dims": {"M": 16, "N": 64}}, {"name": "boundary", "dims": {"M": 127, "N": 1025}}], "layernorm": False}
DEVICE = 'npu:3'




def _tensor(shape, variant, salt=0):
    generator = torch.Generator(device='cpu').manual_seed(CONFIG['seed'] + 101 * variant + salt)
    count = math.prod(shape)
    x = torch.randn(shape, generator=generator, dtype=torch.float32)
    if variant == 1:
        x.zero_()
    elif variant == 2:
        x.fill_(0.25)
    elif variant == 3:
        x = ((torch.arange(count).reshape(shape) % 2) * 2 - 1).float() * 0.5
    elif variant == 4:
        # Finite high-dynamic-range rows, avoiding undefined inf/NaN inputs.
        x = x * 20.0
    elif variant == 5:
        x = x * 0.0001
    return x.to(DEVICE)


def inputs_for(dims, variant=0):
    kind = CONFIG['kind']
    if kind in ('matrix', 'pair', 'bias', 'norm', 'residual', 'strided', 'masked'):
        m, n = dims['M'], dims['N']
        x = _tensor((m, n), variant)
        if kind == 'strided':
            backing = _tensor((m, n * 2), variant)
            x = backing[:, ::2]
        result = {'x': x}
        if kind in ('pair', 'residual'):
            result['y'] = _tensor((m, n), variant, 7)
        if kind in ('bias', 'norm', 'residual'):
            result['weight' if kind != 'bias' else 'bias'] = _tensor((n,), 0, 11) * 0.25 + 1
        if CONFIG.get('layernorm'):
            result['bias'] = _tensor((n,), 0, 19) * 0.1
        if kind == 'masked':
            mask = (torch.arange(m * n, device=DEVICE).reshape(m, n) % 3) != 0
            if m:
                mask[0] = False  # all-masked row is defined to return zeros
            if m > 1:
                mask[1] = True
            result['mask'] = mask
        return result
    if kind == 'gather':
        m, n, j = dims['M'], dims['N'], dims['J']
        x = _tensor((m, n), variant)
        index = (torch.arange(m * j, device=DEVICE).reshape(m, j) * 7) % n
        if j:
            index[:, 0] = n - 1
        if j > 1:
            index[:, 1] = index[:, 0]  # repeated legal indices
        return {'x': x, 'index': index}
    if kind in ('gemm', 'bmm', 'gemm_bias'):
        m, n, k = dims['M'], dims['N'], dims['K']
        batch = (dims['B'],) if kind == 'bmm' else ()
        result = {'a': _tensor(batch + (m, k), variant), 'b': _tensor(batch + (k, n), variant, 7)}
        if kind == 'gemm_bias':
            result['bias'] = _tensor((n,), 0, 11)
        return result
    if kind in ('conv', 'depthwise'):
        b, c, h, w = (dims[key] for key in ('B', 'C', 'H', 'W'))
        o = c if kind == 'depthwise' else dims['O']
        weight = _tensor((o, 1 if kind == 'depthwise' else c, 3, 3), variant, 7) * 0.1
        return {'x': _tensor((b, c, h, w), variant), 'weight': weight}
    if kind == 'attention':
        b, h, n, d = (dims[key] for key in ('B', 'H', 'N', 'D'))
        return {name: _tensor((b, h, n, d), variant, salt) * 0.25
                for name, salt in [('q', 0), ('k', 7), ('v', 11)]}
    raise ValueError('Unknown task input kind: ' + kind)


def get_inputs():
    return inputs_for(CONFIG['profiles'][0]['dims'])


def get_test_cases():
    # Factories prevent the entire correctness matrix from staying on the GPU.
    return [dict(name=f'{category}-pattern-{variant}', category=category,
                 make_inputs=lambda dims=dims, variant=variant: inputs_for(dims, variant))
            for category, dims in CONFIG['cases'].items() for variant in range(6)]


def get_benchmark_inputs():
    return [dict(name=item['name'], inputs=inputs_for(item['dims'])) for item in CONFIG['profiles']]


def reference(inputs):
    # Never call or import candidate.run or the performance baseline.
    # CPU high precision is correctness-only; it is never the event-timed baseline.
    i = {key: value.detach().to(device='cpu', dtype=torch.float64) if value.is_floating_point()
         else value.detach().cpu() for key, value in inputs.items()}
    return torch.exp(i['x'] - torch.logsumexp(i['x'], -1, keepdim=True)).float()


def benchmark_reference(i):
    # Inputs are already NPU3 float32. The adapter checks input/output placement.
    return torch.softmax(i['x'], dim=-1)


def run(i):
    # The product's explicit baseline task loads this file as its candidate too.
    return benchmark_reference(i)
