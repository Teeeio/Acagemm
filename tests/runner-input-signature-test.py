"""Real CPU PyTorch input fingerprints and reference-cache path; no GPU calls."""
import hashlib
import importlib.util
import tempfile
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch
import torch

ROOT = Path(__file__).resolve().parents[1]
spec = importlib.util.spec_from_file_location('runner_signature', ROOT/'tools/local-c500-runner.py')
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)

def strided_singleton():
    return torch.tensor([[1.0, 99.0]])[:, ::2]

x = strided_singleton()
assert x.is_contiguous() and x.stride() == (2, 2)
for value in [x, torch.arange(6.).reshape(2, 3).t(), torch.tensor(2.),
              torch.empty((0, 2)), torch.ones(1, 2).expand(4, 2),
              torch.arange(12.).reshape(3, 4)[:, 1:2],
              torch.ones(2, 3, 4, 5).to(memory_format=torch.channels_last)]:
    before, stride, offset = value.clone(), value.stride(), value.storage_offset()
    signature = runner._input_signature(value, torch)
    assert signature == {'kind': 'tensor', 'shape': list(value.shape), 'dtype': 'float32',
                         'contentDigest': hashlib.sha256(value.numpy().tobytes(order='C')).hexdigest()}
    assert torch.equal(value, before) and value.stride() == stride and value.storage_offset() == offset
for dtype in [torch.float16, torch.bfloat16, torch.float64, torch.int64, torch.bool]:
    sliced = torch.ones((1, 2), dtype=dtype)[:, ::2]
    assert runner._input_signature(sliced, torch) == runner._input_signature(torch.ones((1, 1), dtype=dtype), torch)
assert runner._input_signature(torch.tensor([1.]), torch) != runner._input_signature(torch.tensor([2.]), torch)
assert runner._input_signature(torch.tensor(1.), torch) != runner._input_signature(torch.tensor([1.]), torch)
assert runner._input_signature(torch.ones(1, dtype=torch.float32), torch) != runner._input_signature(torch.ones(1, dtype=torch.int32), torch)

test_spec = {'correctness': {'requiredCategories': ['minimal', 'ragged'], 'requireCosDiffBelow': 1e-5,
    'tensors': {'inputs': [{'name': 'x', 'dtype': 'float32', 'shape': ['M', 'N'], 'layout': 'strided'}],
                'outputs': [{'name': 'y', 'dtype': 'float32', 'shape': ['M', 'N'], 'layout': 'contiguous'}]}}}
reference_calls = []
def reference(inputs):
    reference_calls.append(1)
    return inputs['x'].clone(memory_format=torch.contiguous_format)
oracle = SimpleNamespace(get_test_cases=lambda: [
    {'name': 'singleton-stride-two', 'category': 'minimal', 'make_inputs': lambda: {'x': strided_singleton()}},
    {'name': 'ragged-stride-two', 'category': 'ragged', 'make_inputs': lambda: {'x': torch.arange(30.).reshape(3, 10)[:, ::2]}},
], reference=reference)
honest = SimpleNamespace(run=lambda inputs: inputs['x'].clone(memory_format=torch.contiguous_format))
with tempfile.TemporaryDirectory(prefix='operator-tensor-cache-') as directory, patch.object(runner, '_sync', lambda _torch: None):
    cache = {'root': directory, 'profileId': 'cpu-signature-regression', 'testSpec': test_spec,
             'oracleDigest': 'a'*64, 'deviceName': 'cpu', 'torchVersion': torch.__version__}
    def check(candidate):
        return runner._run_correctness(candidate, torch, 2, 0, 0, test_spec,
                                       oracle_module=oracle, reference_cache=cache)
    cold = check(honest)
    assert cold['passed'], cold
    assert cold['executedCases'] == cold['passedCases'] == 2
    assert cold['referenceCache']['misses'] == 2 and len(reference_calls) == 2
    warm = check(honest)
    assert warm['passed'] and warm['referenceCache']['hits'] == 2 and len(reference_calls) == 2
    def mutate(inputs):
        inputs['x'].add_(1)
        return inputs['x'].clone(memory_format=torch.contiguous_format)
    bad = check(SimpleNamespace(run=mutate))
    assert not bad['passed'] and bad['failure']['role'] == 'candidate'
    assert bad['failure']['code'] == 'OPERATOR_CORRECTNESS_MISMATCH' and 'input_mutated' in bad['error']
    # Storage errors remain explicit infrastructure outcomes, not disabled cache.
    with patch.object(runner, '_save_reference_cache', side_effect=OSError('cache store unavailable')):
        changed = {**cache, 'oracleDigest': 'b'*64}
        broken = runner._run_correctness(honest, torch, 2, 0, 0, test_spec, oracle_module=oracle, reference_cache=changed)
    assert not broken['passed'] and broken['failure']['code'] == 'OPERATOR_REFERENCE_CACHE_FAILURE'
    assert broken['failure']['role'] == 'backend'
print('PASS real CPU fingerprints, unchanged inputs, scalar/empty/strided/dtype identity, cache cold/hit, mutation rejection and cache failure provenance')
