# Immutable inputs, independent correctness reference and ordinary PyTorch baseline.
# This template is rendered by capability-tasks.mjs; it never executes a candidate.
import math
import torch
import torch.nn.functional as F

CONFIG = __CONFIG__
DEVICE = 'cuda'
torch.backends.cuda.matmul.allow_tf32 = False
torch.backends.cudnn.allow_tf32 = False


def _t(shape, variant, salt=0):
    generator = torch.Generator(device='cpu').manual_seed(CONFIG['seed'] + 101 * variant + salt)
    x = torch.randn(shape, generator=generator, dtype=torch.float32)
    if variant == 1:
        x.zero_()
    elif variant == 2:
        x.fill_(0.25)
    elif variant == 3:
        x = ((torch.arange(math.prod(shape)).reshape(shape) % 2) * 2 - 1).float() * 0.5
    elif variant == 4:
        x = x * 20.0
    elif variant == 5:
        x = x * 0.0001
    return x.to(DEVICE)


def inputs_for(dims, variant=0):
__INPUTS__


def get_inputs():
    return inputs_for(CONFIG['profiles'][0]['dims'])


def get_test_cases():
    return [dict(name=f'{category}-pattern-{variant}', category=category,
                 make_inputs=lambda dims=dims, variant=variant: inputs_for(dims, variant))
            for category, dims in CONFIG['cases'].items() for variant in range(6)]


def get_benchmark_inputs():
    return [dict(name=item['name'], inputs=inputs_for(item['dims'])) for item in CONFIG['profiles']]


def reference(inputs):
    # Independent from run.py and run(); integer and Boolean inputs keep their dtype.
    i = {key: value.double() if value.is_floating_point() else value for key, value in inputs.items()}
__REFERENCE__


def run(i):
__BASELINE__
