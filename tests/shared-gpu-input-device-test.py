"""CPU-only device doubles: no torch, GPU, model or native process is loaded."""
import importlib.util
from collections import OrderedDict, defaultdict, namedtuple
from pathlib import Path
from tempfile import TemporaryDirectory
from types import MappingProxyType, SimpleNamespace
from unittest.mock import patch


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


root = Path(__file__).resolve().parents[1]
base = load("input_device_base", root / "tools/local-c500-runner.py")
shared = load("input_device_shared", root / "tools/local-shared-gpu-runner.py")
shared._BASE_RUNNER = base


class Device:
    def __init__(self, kind, index=None):
        if isinstance(kind, Device):
            self.type, self.index = kind.type, kind.index
        else:
            parts = str(kind).split(":")
            self.type = parts[0]
            self.index = int(parts[1]) if len(parts) > 1 else index

    def __str__(self):
        return self.type if self.index is None else f"{self.type}:{self.index}"


transfers, strided_allocations = [], []


class Tensor:
    def __init__(self, values=(1., 2.), *, device="cpu", dtype="torch.float32", shape=None, stride=None):
        self.values = tuple(values)
        self.device, self.dtype, self.layout = Device(device), dtype, "strided"
        self.shape = tuple(shape) if shape is not None else (len(self.values),)
        self._stride = tuple(stride) if stride is not None else (() if not self.shape else (1,))

    def stride(self):
        return self._stride

    def is_floating_point(self):
        return self.dtype.startswith("torch.float")

    def to(self, *, device):
        assert not Cuda.timing_open, "Host-to-device copies must stay outside Events."
        transfers.append(self)
        # Model Tensor.to's densification of non-dense views. The adapter must
        # restore the declared stride outside the timed path.
        return Tensor(self.values, device=device, dtype=self.dtype, shape=self.shape)

    def copy_(self, source):
        assert not Cuda.timing_open
        self.values = source.values
        return self


class Event:
    def __init__(self, enable_timing=False):
        assert enable_timing

    def record(self):
        Cuda.timing_open = not Cuda.timing_open

    def synchronize(self):
        assert not Cuda.timing_open

    def elapsed_time(self, other):
        return .1


class Cuda:
    timing_open, syncs = False, 0
    Event = Event

    @staticmethod
    def current_device():
        return 0

    @staticmethod
    def synchronize():
        assert not Cuda.timing_open
        Cuda.syncs += 1


def empty_strided(shape, stride, *, dtype, device):
    assert not Cuda.timing_open
    strided_allocations.append((shape, stride, dtype, str(device)))
    return Tensor(device=device, dtype=dtype, shape=shape, stride=stride)


def assert_close(actual, expected, *, atol, rtol):
    assert actual.values == expected.values
    assert str(actual.device) == str(expected.device) == "cuda:0"


Torch = SimpleNamespace(Tensor=Tensor, device=Device, cuda=Cuda, strided="strided", empty_strided=empty_strided,
                        testing=SimpleNamespace(assert_close=assert_close))


def rejected(call, expected="OPERATOR_INPUT_DEVICE_INVALID"):
    try:
        call()
    except base.DeviceContractError as error:
        assert error.code == expected, (error.code, expected)
    else:
        raise AssertionError("Invalid device evidence was accepted.")


# Aliases, mapping/list/tuple/namedtuple containers, scalar metadata and exact
# dtype/shape/layout/stride survive one preparation. Correct CUDA tensors are
# the original objects; source CPU objects are not changed.
cpu = Tensor(dtype="torch.float16", shape=(2,), stride=(3,))
gpu = Tensor(device="cuda:0")
Pair = namedtuple("Pair", "tensor flag")
source = OrderedDict(x=cpu, nested=[(cpu, gpu, 7, "meta", None), Pair(cpu, True)],
                     defaults=defaultdict(int, one=cpu), immutable=MappingProxyType({"x": gpu}))
prepared = shared._prepare_inputs(source, Torch)
assert isinstance(prepared, OrderedDict) and isinstance(prepared["defaults"], defaultdict)
assert prepared["defaults"].default_factory is int and isinstance(prepared["immutable"], type(source["immutable"]))
assert isinstance(prepared["nested"], list) and isinstance(prepared["nested"][0], tuple) and isinstance(prepared["nested"][1], Pair)
assert prepared["x"] is prepared["nested"][0][0] is prepared["nested"][1].tensor is prepared["defaults"]["one"]
assert prepared["nested"][0][1] is prepared["immutable"]["x"] is gpu
assert prepared["nested"][0][2:] == (7, "meta", None)
assert str(cpu.device) == "cpu" and source["x"] is cpu
assert prepared["x"].dtype == cpu.dtype and prepared["x"].shape == cpu.shape and prepared["x"].layout == cpu.layout
assert prepared["x"].stride() == cpu.stride() == (3,)
assert transfers == [cpu] and len(strided_allocations) == 1 and Cuda.syncs == 1
before = len(transfers)
assert shared._prepare_inputs({"x": gpu}, Torch)["x"] is gpu
assert len(transfers) == before
assert base._prepare_inputs(source, Torch) is source, "Legacy adapter port remains identity."

rejected(lambda: shared._prepare_inputs({"shape": (1, 2), "flag": True}, Torch))
rejected(lambda: shared._prepare_inputs({"x": Tensor(device="cuda:1")}, Torch))
rejected(lambda: shared._prepare_inputs({"x": Tensor(device="meta")}, Torch))
broken = Tensor()
broken.to = lambda **_options: broken
rejected(lambda: shared._prepare_inputs({"x": broken}, Torch))

# The real base scheduler calls the adapter once after a CPU profile factory,
# then gives both roles the very same prepared object across all full batches.
factory_calls, samples = [], []
benchmark_cpu = Tensor()
def factory():
    factory_calls.append(1)
    return {"x": benchmark_cpu, "nested": [benchmark_cpu, 3]}

def sample(module, torch, inputs, warmup, repeats, **settings):
    assert warmup == 50 and repeats == 200 and settings == {"settle_tolerance": .02, "max_settlements": 1}
    assert str(inputs["x"].device) == "cuda:0" and inputs["nested"][0] is inputs["x"]
    samples.append((module, inputs))
    return {"p50Us": 10., "p95Us": 11., "minUs": 9., "maxUs": 12., "samples": repeats, "warmup": warmup,
            "settled": False, "settlements": 1}

with patch.object(base, "_prepare_inputs", shared._prepare_inputs), patch.object(base, "_benchmark_one", side_effect=sample):
    row = base._benchmark_inputs(object(), Torch, [{"name": "primary", "make_inputs": factory}], 50, 200,
                                 oracle_module=object(), settle_tolerance=.02, max_settlements=8)[0]
assert factory_calls == [1] and transfers.count(benchmark_cpu) == 1
assert len(samples) == 4 and all(inputs is samples[0][1] for _module, inputs in samples)
assert row["comparisonUsable"] is True and row["settlements"] == 2

# Correctness and reference-cache lookup see CUDA inputs, not the CPU factory
# object. Device preparation failures are typed backend failures.
case_cpu = Tensor()
class Operator:
    @staticmethod
    def get_test_cases():
        return [{"name": "cpu-factory", "category": "representative", "make_inputs": lambda: {"x": case_cpu}}]

    @staticmethod
    def run(inputs):
        assert str(inputs["x"].device) == "cuda:0"
        return inputs["x"]

    reference = run

metrics = {"maxDiff": 0., "rmse": 0., "cosDiff": 0.}
with patch.object(base, "_prepare_inputs", shared._prepare_inputs), patch.object(base, "_case_metrics", return_value=(metrics, None)):
    correctness = base._run_correctness(Operator, Torch, 1, 1e-3, 1e-3,
                                        {"correctness": {"requiredCategories": ["representative"]}})
assert correctness["passed"] is True and transfers.count(case_cpu) == 1, correctness
with TemporaryDirectory(prefix="shared-gpu-input-cache-") as directory:
    cache_file = Path(directory) / "ca" / "cached.pt"
    cache_file.parent.mkdir()
    cache_file.write_bytes(b"CPU-only fixture, not a Torch file")
    def cache_key(case, inputs, torch, context):
        assert str(inputs["x"].device) == "cuda:0"
        return "cached"
    def cache_load(torch, filename, device):
        assert filename == cache_file and str(device) == "cuda:0"
        return Tensor(device="cuda:0")
    with patch.object(base, "_prepare_inputs", shared._prepare_inputs), patch.object(base, "_case_metrics", return_value=(metrics, None)), \
         patch.object(base, "_reference_cache_key", side_effect=cache_key), patch.object(base, "_load_reference_cache", side_effect=cache_load):
        cached = base._run_correctness(Operator, Torch, 1, 1e-3, 1e-3, reference_cache={"root": directory})
    assert cached["passed"] is True and cached["referenceCache"]["hits"] == 1
with patch.object(base, "_prepare_inputs", side_effect=base.DeviceContractError("residual CPU")):
    invalid = base._run_correctness(Operator, Torch, 1, 1e-3, 1e-3)
assert invalid["failure"]["code"] == "OPERATOR_INPUT_DEVICE_INVALID" and invalid["failure"]["role"] == "backend"

# The real Event sampler rejects invalid inputs before executing the module and
# rejects CPU/scalar-only outputs outside Events. No timing can grade CPU work.
calls = []
class Echo:
    @staticmethod
    def run(inputs):
        calls.append(1)
        return inputs["x"]

for inputs in ({"x": Tensor()}, {"x": Tensor(device="cuda:1")}, {"shape": (2,)}):
    rejected(lambda: shared._benchmark_one(Echo, Torch, inputs, 2, 3, max_settlements=2))
assert calls == []
copies_before = len(transfers)
scored = shared._benchmark_one(Echo, Torch, {"x": gpu}, 2, 3, max_settlements=2)
assert scored["settled"] is True and scored["samples"] == 3 and len(calls) == 10
assert len(transfers) == copies_before and Cuda.timing_open is False
for output in (Tensor(), 1.):
    bad_output = SimpleNamespace(run=lambda _inputs, value=output: value)
    rejected(lambda: shared._benchmark_one(bad_output, Torch, {"x": gpu}, 2, 3, max_settlements=2), "OPERATOR_OUTPUT_DEVICE_INVALID")
assert Cuda.timing_open is False
print("[shared-gpu-input-device] CPU factories, nested/aliased exact layout, paired shared inputs, CUDA cache device, typed device/output refusal and untimed transfer passed; no torch/GPU/model loaded")
