"""Real CPU tensor regression. Requires PyTorch; never GPU/optimization evidence."""
import importlib.util
from pathlib import Path
import torch

spec = importlib.util.spec_from_file_location('runner', Path(__file__).resolve().parents[1]/'tools'/'local-c500-runner.py')
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)

for values in ([0., 0.], [1e-12, -2e-12], [1e-35, -2e-35], [1e30, -2e30], [1., 2.], []):
    x = torch.tensor(values, dtype=torch.float32)
    metrics, error = runner._case_metrics(torch, x, x.clone())
    assert error is None, error
    assert metrics['cosDiff'] < 1e-5, (values, metrics)
    runner._assert_output_close(torch, x, x.clone(), 1e-3, 1e-3, {}, 1e-5)
for a, b in [([0., 0.], [1e-12, 0.]), ([1e-12, 0.], [0., 1e-12])]:
    actual, expected = torch.tensor(a), torch.tensor(b)
    try:
        runner._assert_output_close(torch, actual, expected, 1e-3, 1e-3, {}, 1e-5)
    except AssertionError:
        pass
    else:
        raise AssertionError('wrong direction / missing output cannot pass via absolute tolerance')
for value in (float('inf'), float('nan')):
    metrics, error = runner._case_metrics(torch, torch.tensor([value]), torch.tensor([value]))
    assert error is not None
    assert 'cosDiff' not in metrics
long_rows = ((torch.arange(8194).reshape(2, 4097) % 2) * 2 - 1).float() * 0.5
probabilities = torch.softmax(long_rows, -1)
reference = torch.softmax(long_rows.double(), -1).float()
for expected in (probabilities.clone(), reference):
    runner._assert_output_close(torch, probabilities, expected, 1e-3, 1e-3, {}, 1e-5)
print('PASS real CPU tensors: zero/tiny/large/empty matches, distinct zero/direction failures and nonfinite diagnostics')
