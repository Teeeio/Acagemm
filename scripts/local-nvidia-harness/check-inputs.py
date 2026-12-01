"""Task preparation, NOT a queue verdict, live optimization or performance result."""
import argparse
import hashlib
import importlib.util
import json
import os
import sys
from pathlib import Path
import time

parser = argparse.ArgumentParser()
parser.add_argument('root', type=Path)
parser.add_argument('--device', choices=['cpu', 'cuda'], required=True)
parser.add_argument('--report', type=Path, required=True)
args = parser.parse_args()
sys.dont_write_bytecode = True
if args.report.exists():
    raise FileExistsError('Preserve the previous preparation report; choose a fresh filename.')
import torch

torch.set_num_threads(4)
if args.device == 'cuda' and not torch.cuda.is_available():
    raise RuntimeError('CUDA unavailable; no automatic CPU fallback.')


def load(filename, label):
    spec = importlib.util.spec_from_file_location(label, filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def tensor_contract(inputs, output, contract):
    # Use the unchanged production contract, including output-only dimensions
    # (e.g. a stride-2 convolution's OH/OW). Numerical comparison below still
    # requires the candidate/baseline shape to equal the independent reference.
    bound = runner._check_case_inputs(inputs, contract)
    problem = runner._output_contract_problem(output, contract, bound)
    assert problem is None, problem


start = time.monotonic()
runner = load(Path(__file__).resolve().parents[2]/'tools'/'local-c500-runner.py', 'task_numeric_contract')
report = dict(schemaVersion='operator-studio.harness-input-check/v1', device=args.device,
              scope='task-input-preparation', optimizationRuns=0, queueVerdict=False, tasks=[],
              torchVersion=torch.__version__,
              runnerDigest=hashlib.sha256(Path(runner.__file__).read_bytes()).hexdigest(),
              checkerDigest=hashlib.sha256(Path(__file__).read_bytes()).hexdigest(),
              inputManifestDigest=hashlib.sha256((args.root/'tasks.json').read_bytes()).hexdigest())
try:
    manifest = json.loads((args.root/'tasks.json').read_text(encoding='utf-8'))
    for task in manifest['entries']:
        row = dict(taskId=task['taskId'], status='running', cases=0, baselineCases=0, initialCases=0)
        report['tasks'].append(row)
        directory = args.root / task['taskId']
        for name, digest in task['files'].items():
            assert hashlib.sha256((directory/name).read_bytes()).hexdigest() == digest, name
        specification = json.loads((directory/'mission.json').read_text(encoding='utf-8'))
        ts = specification['testMatrix']['testSpec']
        oracle = load(directory/'oracle.py', task['taskId']+'_oracle')
        # Preparation-only CPU inspection changes the loaded module, never the
        # immutable artifact. Production executes its fixed CUDA device.
        oracle.DEVICE = args.device
        native = task['language'] == 'cuda-cpp-extension'
        initial = None if native and args.device == 'cpu' else load(directory/'run.py', task['taskId']+'_initial')
        row['initialStatus'] = 'skipped_native_requires_cuda' if initial is None else 'checking'
        cases = oracle.get_test_cases()
        assert len(cases) == ts['correctness']['requestedCases'] == 24
        assert len({c['name'] for c in cases}) == 24
        assert set(c['category'] for c in cases) == set(ts['correctness']['requiredCategories'])
        for case in cases:
            row['currentCase'] = case['name']
            inputs = case['make_inputs']()
            originals = {k:v.clone() for k,v in inputs.items()}
            expected = oracle.reference(inputs)
            assert torch.isfinite(expected).all()
            tensor_contract(inputs, expected, ts['correctness']['tensors'])
            for name, module in [('baseline', oracle), ('initial', initial)]:
                if module is None:
                    continue
                row['currentImplementation'] = name
                actual = module.run(inputs)
                if args.device == 'cuda':
                    torch.cuda.synchronize()
                tensor_contract(inputs, actual, ts['correctness']['tensors'])
                runner._assert_output_close(torch, actual, expected, ts['correctness']['atol'],
                                            ts['correctness']['rtol'], {}, ts['correctness']['requireCosDiffBelow'])
                for key, original in originals.items():
                    assert torch.equal(original, inputs[key]), 'input mutated'
                    assert actual.untyped_storage().data_ptr() != inputs[key].untyped_storage().data_ptr(), 'output aliases input'
                row[name+'Cases'] += 1
            row['cases'] += 1
        profiles = oracle.get_benchmark_inputs()
        assert [p['name'] for p in profiles] == ts['benchmark']['requiredProfiles']
        for profile, shape in zip(profiles, ts['benchmark']['shapes']):
            for name, expected_shape in shape['inputShapes'].items():
                assert list(profile['inputs'][name].shape) == expected_shape
        row['inputBytesAcrossProfiles'] = sum(t.numel()*t.element_size() for p in profiles for t in p['inputs'].values())
        row['initialStatus'] = 'passed' if initial else 'skipped_native_requires_cuda'
        row['status'] = 'passed'
        print(json.dumps(row), flush=True)
    report['status'] = 'passed'
except Exception as error:
    report['status'] = 'failed'
    if report['tasks']:
        report['tasks'][-1]['status'] = 'failed'
    report['error'] = dict(type=type(error).__name__, message=str(error))
    raise
finally:
    report['durationMs'] = round((time.monotonic()-start)*1000)
    args.report.write_text(json.dumps(report, indent=2)+'\n', encoding='utf-8')
