"""CPU-only r2 per-call lifecycle proof, not GPU stability or performance."""
import gc
import importlib.util
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


def load(name, filename):
    spec = importlib.util.spec_from_file_location(name, filename)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


root = Path(__file__).resolve().parents[1]
base = load("sampler_lifecycle_base", root / "tools/local-c500-runner.py")
shared = load("sampler_lifecycle_shared", root / "tools/local-shared-gpu-runner.py")
shared._BASE_RUNNER = base


class State:
    @classmethod
    def reset(cls, readings=(.1, .1), barrier_error=None, elapsed_error=None, fixed_elapsed=None):
        cls.readings, cls.batch, cls.calls = readings, 0, 0
        cls.events, cls.end_syncs, cls.cuda_syncs = [], [], 0
        cls.open, cls.window_has_run, cls.live_outputs = False, False, 0
        cls.hooks, cls.graded_runs, cls.violations = 0, 0, []
        cls.batch_runs, cls.batch_reads, cls.completed = {}, {}, set()
        cls.barrier_error = barrier_error
        cls.elapsed_error, cls.fixed_elapsed = elapsed_error, fixed_elapsed


class Tensor:
    def __init__(self, tracked=False, device="cuda"):
        self.device = SimpleNamespace(type=device, index=0 if device == "cuda" else None)
        self.tracked = tracked
        if tracked:
            State.live_outputs += 1

    def __del__(self):
        if self.tracked:
            if State.open:
                State.violations.append("output destroyed inside an Event interval")
            State.live_outputs -= 1


class Event:
    def __init__(self, enable_timing=False):
        assert enable_timing
        if State.open:
            State.violations.append("Event created inside an Event interval")
        self.side = "start" if len(State.events) % 2 == 0 else "end"
        self.initialized, self.records = False, 0
        self.batch = State.batch
        State.events.append(self)

    def record(self):
        self.records += 1
        if not self.initialized and State.open and State.window_has_run:
            State.violations.append("Event first initialized after graded work began")
        if State.hooks != State.batch:
            State.violations.append("Event recorded before the existing before-samples hook")
        if self.side == "start":
            if State.live_outputs:
                State.violations.append("previous output retained at next start.record")
            assert not State.open
            State.open, State.window_has_run = True, False
        else:
            assert State.open
            State.open = False
        self.initialized = True

    def synchronize(self):
        assert self.side == "end" and self.initialized and not State.open
        events = [event for event in State.events if event.batch == self.batch]
        assert len(events) == 2, "Only one initialized Event pair per full settlement."
        runs = State.batch_runs.get(self.batch, 0)
        assert all(event.records == runs + 1 for event in events), "Every call retains its own end synchronization."
        if State.barrier_error is not None and (self.batch, runs) == State.barrier_error[:2]:
            raise State.barrier_error[2]
        State.completed.add((self.batch, runs))
        State.end_syncs.append((self.batch, runs))

    def elapsed_time(self, other):
        assert not State.open and self.side == "start" and other.side == "end"
        assert self.batch == other.batch and self.records == other.records
        runs = State.batch_runs[self.batch]
        assert self.records == runs + 1
        assert (self.batch, runs) in State.completed, "Each elapsed-time read follows its own end synchronization."
        if State.elapsed_error is not None and self.batch == State.elapsed_error[0]:
            raise State.elapsed_error[1]
        State.batch_reads[self.batch] = State.batch_reads.get(self.batch, 0) + 1
        if State.fixed_elapsed is not None:
            return State.fixed_elapsed
        return State.readings[min(self.batch - 1, len(State.readings) - 1)] + (runs - 1) * .001


class Cuda:
    Event = Event

    @staticmethod
    def current_device():
        return 0

    @staticmethod
    def synchronize():
        assert not State.open
        State.batch += 1
        State.cuda_syncs += 1


Torch = SimpleNamespace(Tensor=Tensor, cuda=Cuda)


class Operator:
    @staticmethod
    def run(inputs):
        assert inputs is input_object
        if State.open:
            State.window_has_run = True
            State.graded_runs += 1
            State.batch_runs[State.batch] = State.batch_runs.get(State.batch, 0) + 1
        State.calls += 1
        return {"y": Tensor(tracked=True)}


def before_samples():
    assert not State.open
    if State.live_outputs:
        State.violations.append("warmup output retained at before-samples hook")
    State.hooks += 1


input_object = {"x": Tensor()}
gc_before = gc.isenabled()
State.reset()
scored = shared._benchmark_one(Operator, Torch, input_object, 50, 200,
                               settle_tolerance=.02, max_settlements=8, _before_samples=before_samples)
assert State.violations == [], State.violations[:6]
assert scored["settled"] is True and scored["settlements"] == 2
assert scored["warmup"] == 50 and scored["samples"] == 200
assert abs(scored["p50Us"] - 199.) < 1e-9 and abs(scored["p95Us"] - 289.) < 1e-9
assert abs(scored["minUs"] - 100.) < 1e-9 and abs(scored["maxUs"] - 299.) < 1e-9
assert "timing" not in scored, "Restored exact r2 bytes must not claim the unaccepted r3 timing identity."
assert State.calls == 2 * (50 + 200) and State.graded_runs == 2 * 200
assert len(State.events) == 2 * 2
assert all(event.records == 201 for event in State.events), "One empty initialization, then exactly 200 per-call samples."
assert State.end_syncs == [(batch, call) for batch in (1, 2) for call in range(201)]
assert State.batch_reads == {1: 200, 2: 200} and State.cuda_syncs == State.hooks == 2
assert State.live_outputs == 0 and not State.open and gc.isenabled() == gc_before

# Nonagreement still consumes exactly the existing eight full batches and scores
# the last batch. It never creates extra warmup/operator calls for Event setup.
State.reset(tuple(.1 + index * .01 for index in range(8)))
unstable = shared._benchmark_one(Operator, Torch, input_object, 50, 200,
                                 settle_tolerance=.02, max_settlements=8, _before_samples=before_samples)
assert unstable["settled"] is False and unstable["settlements"] == 8
assert abs(unstable["p50Us"] - 269.) < 1e-9
assert State.calls == 8 * (50 + 200) and State.graded_runs == 8 * 200
assert len(State.events) == 8 * 2 and len(State.end_syncs) == 8 * 201
assert State.batch_reads == {batch: 200 for batch in range(1, 9)}
assert State.violations == [] and State.live_outputs == 0 and not State.open
assert gc.isenabled() == gc_before

# The existing hook still runs after exactly 50 warmups and before any Event.
# A typed hook failure propagates; no fabricated score or graded call is made.
State.reset()
sentinel = base.DeviceContractError("observer restoration failed")
def failed_hook():
    assert State.calls == 50 and not State.events and State.live_outputs == 0
    raise sentinel
try:
    shared._benchmark_one(Operator, Torch, input_object, 50, 200, _before_samples=failed_hook)
except base.DeviceContractError as error:
    assert error is sentinel
else:
    raise AssertionError("A failed before-samples hook produced a score.")
assert State.graded_runs == 0 and not State.open and gc.isenabled() == gc_before

State.reset()
bad = SimpleNamespace(run=lambda _inputs: Tensor(device="cpu"))
try:
    shared._benchmark_one(bad, Torch, input_object, 50, 200)
except base.DeviceContractError as error:
    assert error.code == "OPERATOR_OUTPUT_DEVICE_INVALID"
else:
    raise AssertionError("A CPU output produced a score.")
assert not State.events and not State.open
# A failed final per-call synchronization cannot return an earlier settlement.
State.reset(barrier_error=(2, 200, sentinel))
try:
    shared._benchmark_one(Operator, Torch, input_object, 50, 200, _before_samples=before_samples)
except base.DeviceContractError as error:
    assert error is sentinel
else:
    raise AssertionError("A failed per-call barrier returned an earlier score.")
assert State.calls == 500 and State.batch_reads == {1: 200, 2: 199}
sentinel.__traceback__ = None  # Release the failed call's retained Python frame.
assert State.live_outputs == 0

# A later elapsed-time failure must not return the previous valid settlement.
State.reset(elapsed_error=(2, sentinel))
try:
    shared._benchmark_one(Operator, Torch, input_object, 50, 200, _before_samples=before_samples)
except base.DeviceContractError as error:
    assert error is sentinel
else:
    raise AssertionError("An elapsed-time failure returned an earlier score.")
assert State.calls == 301 and State.batch_reads == {1: 200}
sentinel.__traceback__ = None
assert State.live_outputs == 0

# Non-finite/non-positive Event observations cannot produce a comparable
# baseline or speedup under the existing paired agreement rule.
def paired_sampler(module, torch, inputs, warmup, repeats, **settings):
    return shared._benchmark_one(module, torch, inputs, warmup, repeats,
                                 _before_samples=before_samples, **settings)

for invalid in (float("nan"), 0., -1.):
    State.reset(fixed_elapsed=invalid)
    with patch.object(base, "_benchmark_one", side_effect=paired_sampler):
        row = base._benchmark_inputs(Operator, Torch, [{"name": "primary", "inputs": input_object}],
                                     50, 200, oracle_module=Operator,
                                     settle_tolerance=.02, max_settlements=2)[0]
    assert row["comparisonUsable"] is False and row["speedup"] is None
    assert row["measurementEvidence"]["pairing"]["withinPairAgreement"] is False
    assert "timing" not in row and "timing" not in row["referenceMeasurement"]

assert gc.isenabled() == gc_before
print("[shared-gpu-sampler-lifecycle] restored r2 initialized/reused pair, per-call sync/read/p50, untimed output release, 50/200/8 and failed-score refusal passed; CPU-only, GPU stability unverified")
