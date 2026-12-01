"""Hardware-free acceptance for the deterministic correctness prefix and coverage manifest.

Authority: docs/development/acagemm-usability-v1/IMPLEMENTATION_MAP.md section 4bis (P2).

This test drives the real ``main`` entry point of ``tools/local-c500-runner.py`` with
real temporary candidate/oracle module files. Only the hardware boundaries are
doubles: ``torch``/CUDA and the ``mx-smi`` probe (module attribute doubles, the same
technique as ``tests/shared-gpu-failure-result-test.py``). No GPU, driver, mx-smi,
nvidia-smi, triton or network call is executed.

What it locks down (P2 items 1-4, 7):

* a frozen prefix is a **reordering only** — every requested case is still planned,
  executed, and required for a pass;
* a prefix failure aborts the remaining planned cases immediately, and the record says
  so (``coverage.skippedReason == 'prefix_failed'``);
* a prefix that passes never shortens the run: the remaining cases still execute, and
  a failure after the prefix is reported as ``suffix_failed``;
* coverage is measured against the contract's required set, never against the set that
  happened to run (``requiredCases`` stays the requested count while ``executedCases``
  is the real attempted count);
* an absent prefix keeps the pre-prefix execution order exactly (the rollback path);
* a prefix naming a case the trusted oracle does not provide is a typed ``role: oracle``
  contract failure with zero cases attempted — never a candidate failure, so it can
  never consume a candidate repair attempt or become learnable operator evidence.

HARDWARE DOUBLE, not live evidence: the probe values below are inputs to the runner's
real probe parser. They are not a GPU sample, a driver observation or a stability claim.
"""

from __future__ import annotations

import contextlib
import json
import math
import os
import subprocess
import sys
import tempfile
import types
from pathlib import Path

# The test is run as a script; never leave __pycache__ behind anywhere.
sys.dont_write_bytecode = True

ROOT = Path(__file__).resolve().parents[1]
BASE_RUNNER_PATH = ROOT / "tools" / "local-c500-runner.py"

MISSION_ID = "MIS_PREFIX_ACCEPTANCE"
CANDIDATE_ID = "candidate-prefix"
REQUEST_ID = "request-prefix"
PATCH_DIGEST = "1" * 64
CORRECTNESS_CASES = 4
REQUIRED_CATEGORIES = ["minimal", "representative", "boundary", "ragged"]

CASE_NAMES = ["case-1", "case-2", "case-3", "case-4"]
CASE_INPUTS = {
    "case-1": [1.0, 2.0],
    "case-2": [3.0, 4.0],
    "case-3": [5.0, 6.0],
    "case-4": [7.0, 8.0],
}
CASE_CATEGORIES = {
    "case-1": "minimal",
    "case-2": "representative",
    "case-3": "boundary",
    "case-4": "ragged",
}

# HARDWARE DOUBLE (not a live sample): recorded real-world values used only so the
# runner's real mx-smi parser is exercised.
MX_SMI_LINE = "mx-smi version: test-double\nDriver Version: 000.000"


# ---------------------------------------------------------------------------
# Hardware doubles: torch/CUDA and the driver probe.
# ---------------------------------------------------------------------------


class FakeTensor:
    """Minimal tensor double covering exactly the numeric calls the runner makes."""

    def __init__(self, values, dtype="torch.float32"):
        self._values = [float(value) for value in values]
        self.dtype = dtype
        self.shape = (len(self._values),)

    def tolist(self):
        return list(self._values)

    def is_floating_point(self):
        return self.dtype.startswith("torch.float")

    def float(self):
        return FakeTensor(self._values)

    def double(self):
        return FakeTensor(self._values, dtype="torch.float64")

    def flatten(self):
        return FakeTensor(self._values)

    def abs(self):
        return FakeTensor([abs(value) for value in self._values])

    def square(self):
        return FakeTensor([value * value for value in self._values])

    def numel(self):
        return len(self._values)

    def item(self):
        if len(self._values) != 1:
            raise RuntimeError("item() requires a single element")
        return self._values[0]

    def max(self):
        return FakeTensor([max(self._values)] if self._values else [0.0])

    def __sub__(self, other):
        return FakeTensor([left - right for left, right in zip(self._values, other._values)])

    def __truediv__(self, scalar):
        return FakeTensor([value / scalar for value in self._values])


def _fake_sqrt(tensor):
    return FakeTensor([math.sqrt(value) for value in tensor.tolist()])


def _fake_mean(tensor):
    values = tensor.tolist()
    return FakeTensor([sum(values) / len(values)] if values else [0.0])


def _fake_cosine_similarity(left, right, dim=0, eps=1e-8):
    left_values, right_values = left.tolist(), right.tolist()
    dot = sum(a * b for a, b in zip(left_values, right_values))
    left_norm = math.sqrt(sum(a * a for a in left_values))
    right_norm = math.sqrt(sum(b * b for b in right_values))
    cosine = dot / (max(left_norm, eps) * max(right_norm, eps))
    return FakeTensor([cosine])


def _fake_assert_close(actual, expected, atol, rtol):
    if not isinstance(actual, FakeTensor) or not isinstance(expected, FakeTensor):
        raise AssertionError("the tensor double only compares FakeTensor values")
    if actual.shape != expected.shape:
        raise AssertionError(f"shape mismatch: {actual.shape} vs {expected.shape}")
    for index, (left, right) in enumerate(zip(actual.tolist(), expected.tolist())):
        if abs(left - right) > atol + rtol * abs(right):
            raise AssertionError(
                f"Tensor-likes are not close at element {index}: {left} vs {right} (atol={atol}, rtol={rtol})"
            )


class FakeEvent:
    def __init__(self, enable_timing=False):
        self.enable_timing = enable_timing

    def record(self):
        return None

    def synchronize(self):
        return None

    def elapsed_time(self, other):
        return 0.5


def _build_torch_double():
    module = types.ModuleType("torch")
    module.__version__ = "2.6.0-test-double"
    module.version = types.SimpleNamespace(cuda="12.4")
    module.Tensor = FakeTensor
    module.uint8 = "uint8"
    module.sqrt = _fake_sqrt
    module.mean = _fake_mean
    module.tensor = lambda values: FakeTensor(values)
    module.testing = types.SimpleNamespace(assert_close=_fake_assert_close)
    module.nn = types.SimpleNamespace(functional=types.SimpleNamespace(cosine_similarity=_fake_cosine_similarity))
    module.cuda = types.SimpleNamespace(
        is_available=lambda: True,
        current_device=lambda: 0,
        synchronize=lambda: None,
        get_device_name=lambda device=0: "MetaX C550",
        Event=FakeEvent,
    )
    return module


TORCH_DOUBLE = _build_torch_double()
sys.modules["torch"] = TORCH_DOUBLE
sys.modules["_prefix_fake_torch"] = TORCH_DOUBLE


def fake_probe(torch_double, device):
    return {
        "tool": "/fake/mx-smi",
        "deviceIndex": int(device),
        "deviceName": "MetaX C550",
        "torchVersion": torch_double.__version__,
        "mxSmi": MX_SMI_LINE,
    }


def fake_benchmark(module, torch_double, inputs, warmup, repeats, *,
                   settle_tolerance=None, max_settlements=None):
    """Double for the real `_benchmark_one`, signature and report included.

    It replaces the settling loop, so it declares the reading's own settlement
    rather than leaving the fields absent.
    """
    return {"p50Us": 100.0, "p95Us": 120.0, "minUs": 80.0, "maxUs": 130.0,
            "warmup": warmup, "samples": repeats, "settled": True, "settlements": 1}


def _completed(command, returncode, stdout, stderr):
    return subprocess.CompletedProcess(args=command, returncode=returncode, stdout=stdout, stderr=stderr)


def fake_probe_run(command, **kwargs):
    return _completed(command, 0, MX_SMI_LINE + "\n", "")


# ---------------------------------------------------------------------------
# Real temporary candidate/oracle modules and task fixture.
# ---------------------------------------------------------------------------

ORACLE_TEMPLATE = '''\
from _prefix_fake_torch import tensor

CASES = __CASES__


def get_test_cases():
    return [
        {"name": case["name"], "category": case["category"], "inputs": {"value": tensor(case["inputs"])}}
        for case in CASES
    ]


def get_inputs():
    return {"value": tensor(CASES[0]["inputs"])}


def get_benchmark_inputs():
    return [{"name": "primary", "inputs": {"value": tensor([1.0, 2.0])}}]


def reference(inputs):
    return tensor([value * 2.0 for value in inputs["value"].tolist()])


def run(inputs):
    # A prepared oracle is a full operator module and must satisfy the same load
    # contract as the candidate; the runner never calls it.
    return reference(inputs)
'''

CANDIDATE_TEMPLATE = '''\
from _prefix_fake_torch import tensor

MISMATCH_ON = __MISMATCH_ON__


def run(inputs):
    values = inputs["value"].tolist()
    if MISMATCH_ON is not None and values == MISMATCH_ON:
        return tensor([-value for value in values])
    return tensor([value * 2.0 for value in values])


def get_inputs():
    return {"value": tensor([1.0, 2.0])}


def reference(inputs):
    return tensor([value * 2.0 for value in inputs["value"].tolist()])
'''


def oracle_source(case_names=None):
    names = list(case_names if case_names is not None else CASE_NAMES)
    cases = [{"name": name, "category": CASE_CATEGORIES[name], "inputs": CASE_INPUTS[name]} for name in names]
    return ORACLE_TEMPLATE.replace("__CASES__", repr(cases))


def candidate_source(*, mismatch_on=None):
    return CANDIDATE_TEMPLATE.replace("__MISMATCH_ON__", repr(mismatch_on))


def task_fixture(*, prefix=None, correctness_cases=CORRECTNESS_CASES, test_spec=None):
    matrix = {
        "profileId": "prefix-acceptance-profile",
        "correctnessCases": correctness_cases,
        "warmup": 1,
        "repeats": 2,
        "environments": ["C550"],
        "testSpec": test_spec if test_spec is not None else {
            "correctness": {"requiredCategories": list(REQUIRED_CATEGORIES), "atol": 1e-3, "rtol": 1e-3},
            "benchmark": {"requiredProfiles": ["primary"], "primaryProfile": "primary"},
        },
    }
    if prefix is not None:
        matrix["testSpec"]["correctness"]["prefix"] = list(prefix)
    candidate = {"id": CANDIDATE_ID, "digest": PATCH_DIGEST, "sourceRunId": "candidate-source-run"}
    return {
        "taskId": "benchmark-task-prefix-acceptance",
        "requestId": REQUEST_ID,
        "missionId": MISSION_ID,
        "candidate": dict(candidate),
        "hardware": ["C550"],
        "metric": "latency_p50",
        "runPySource": CANDIDATE_ID,
        "matrix": matrix,
        "payload": {"missionId": MISSION_ID, "requestId": REQUEST_ID, "candidate": dict(candidate)},
    }


def prepare_task(task_dir, *, mismatch_on=None, prefix=None, case_names=None,
                 correctness_cases=CORRECTNESS_CASES, test_spec=None, oracle_text=None):
    task_dir = Path(task_dir)
    oracle_path = task_dir / "oracle_prepared.py"
    candidate_path = task_dir / "candidate_prepared.py"
    oracle_path.write_text(
        oracle_text if oracle_text is not None else oracle_source(case_names), encoding="utf-8")
    candidate_path.write_text(candidate_source(mismatch_on=mismatch_on), encoding="utf-8")
    (task_dir / "task.json").write_text(
        json.dumps(task_fixture(prefix=prefix, correctness_cases=correctness_cases, test_spec=test_spec),
                   ensure_ascii=False, indent=2) + "\n",
        encoding="utf-8")
    return {"task_dir": task_dir, "oracle": oracle_path, "candidate": candidate_path}


# ---------------------------------------------------------------------------
# Harness helpers.
# ---------------------------------------------------------------------------

ENV_KEYS = [
    "OPERATOR_LOCAL_C500_TASK_DIR",
    "OPERATOR_LOCAL_C500_RESULT_JSON",
    "OPERATOR_LOCAL_C500_RUN_PY",
    "OPERATOR_LOCAL_C500_ORACLE_RUN_PY",
    "OPERATOR_LOCAL_C500_TASK_JSON",
    "OPERATOR_LOCAL_C500_REFERENCE_CACHE_DIR",
    "OPERATOR_DIAGNOSTICS_MODE",
    "OPERATOR_C550_SMI",
    "OPERATOR_TEST_PRETEST",
]


def load_module(name, path):
    import importlib.util

    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    sys.modules[name] = module
    spec.loader.exec_module(module)
    return module


@contextlib.contextmanager
def run_environment(paths, pretest=None):
    saved = {key: os.environ.get(key) for key in ENV_KEYS}
    task_dir = paths["task_dir"]
    os.environ["OPERATOR_LOCAL_C500_TASK_DIR"] = str(task_dir)
    os.environ["OPERATOR_LOCAL_C500_TASK_JSON"] = str(task_dir / "task.json")
    os.environ["OPERATOR_LOCAL_C500_RESULT_JSON"] = str(task_dir / "result.json")
    os.environ["OPERATOR_LOCAL_C500_RUN_PY"] = str(paths["candidate"])
    os.environ["OPERATOR_LOCAL_C500_ORACLE_RUN_PY"] = str(paths["oracle"])
    # An explicit mock mode guarantees no real diagnostic tool is invoked.
    os.environ["OPERATOR_DIAGNOSTICS_MODE"] = "mock"
    os.environ.pop("OPERATOR_LOCAL_C500_REFERENCE_CACHE_DIR", None)
    if pretest is None:
        os.environ.pop("OPERATOR_TEST_PRETEST", None)
    else:
        os.environ["OPERATOR_TEST_PRETEST"] = str(pretest)
    try:
        yield
    finally:
        for key, value in saved.items():
            if value is None:
                os.environ.pop(key, None)
            else:
                os.environ[key] = value


@contextlib.contextmanager
def argv(values):
    saved = sys.argv
    sys.argv = list(values)
    try:
        yield
    finally:
        sys.argv = saved


def run_base(paths, *, module_name="prefix_runner_under_test", pretest=None):
    base = load_module(module_name, BASE_RUNNER_PATH)
    base._probe_c550 = fake_probe
    base._benchmark_one = fake_benchmark
    with run_environment(paths, pretest=pretest), argv(["local-c500-runner.py"]):
        return base.main()


def read_json(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def expect(condition, message):
    if not condition:
        raise AssertionError(message)


# ---------------------------------------------------------------------------
# Cases.
# ---------------------------------------------------------------------------

RESULTS = []


def record(name, detail=""):
    RESULTS.append({"name": name, "passed": True, "detail": detail})


def correctness_of(task_dir):
    return read_json(Path(task_dir) / "correctness.json")


def terminal_of(task_dir):
    """The typed terminal failure of a no-case-attempted run.

    A ``not_run`` correctness record keeps ``failure: None`` by contract (no case was
    attempted, so no case carries the failure); the typed error belongs to the result
    record. Both are read together so neither can be silently assumed.
    """
    result = read_json(Path(task_dir) / "result.json")
    expect(result.get("status") == "failed", f"result.status: {result.get('status')}")
    expect(result.get("publishable") is False, "a failed run is never publishable")
    error = result.get("error")
    expect(isinstance(error, dict), f"a terminal failure must carry a typed error object: {error}")
    return result, error


def executed_names(correctness):
    return [str(item.get("case")) for item in correctness.get("caseResults") or []]


def prefix_of(correctness):
    coverage = correctness.get("coverage")
    expect(isinstance(coverage, dict), "every terminal correctness record must carry a coverage manifest")
    prefix = coverage.get("prefix")
    expect(isinstance(prefix, dict), "coverage.prefix must be an object")
    return coverage, prefix


def case_prefix_pass():
    """A frozen prefix reorders the run; it never shortens it and every case still passes."""
    with tempfile.TemporaryDirectory(prefix="prefix-acceptance-") as root:
        paths = prepare_task(root, prefix=["case-3", "case-1"])
        status = run_base(paths)
        expect(status == 0, f"a fully passing prefixed run must exit 0, got {status}")
        correctness = correctness_of(paths["task_dir"])
        coverage, prefix = prefix_of(correctness)
        expect(correctness.get("status") == "passed", f"correctness.status: {correctness.get('status')}")
        expect(correctness.get("passed") is True, "correctness.passed must be True")
        expect(correctness.get("total") == CORRECTNESS_CASES, f"total must stay requested: {correctness.get('total')}")
        expect(correctness.get("executedCases") == CORRECTNESS_CASES, "all requested cases must execute")
        expect(executed_names(correctness) == ["case-3", "case-1", "case-2", "case-4"],
               f"prefix cases must run first, then the remaining cases in oracle order: {executed_names(correctness)}")
        expect(prefix == {"size": 2, "source": "frozen", "names": ["case-3", "case-1"], "passed": True},
               f"prefix plan: {prefix}")
        expect(coverage.get("schemaVersion") == "operator-studio.correctness-coverage/v1",
               f"coverage.schemaVersion: {coverage.get('schemaVersion')}")
        expect(coverage.get("requiredCases") == CORRECTNESS_CASES, "coverage must state the contract's required count")
        expect(coverage.get("plannedCases") == CORRECTNESS_CASES, "coverage must state the planned count")
        expect(coverage.get("executedCases") == CORRECTNESS_CASES, "coverage must state the executed count")
        expect(coverage.get("passedCases") == CORRECTNESS_CASES, "coverage must state the passed count")
        expect(coverage.get("skippedCases") == 0, "a complete run skips nothing")
        expect(coverage.get("skippedReason") is None, "a complete run has no skip reason")
        expect(coverage.get("complete") is True, "coverage.complete must be True only for full coverage")
        record("prefix-pass-full-pass")


def case_prefix_failure_aborts_remaining():
    """A prefix failure aborts the remaining planned cases and reports the real coverage."""
    with tempfile.TemporaryDirectory(prefix="prefix-acceptance-") as root:
        paths = prepare_task(root, mismatch_on=CASE_INPUTS["case-3"], prefix=["case-3", "case-1"])
        status = run_base(paths)
        expect(status != 0, "a prefix failure must exit nonzero")
        correctness = correctness_of(paths["task_dir"])
        coverage, prefix = prefix_of(correctness)
        expect(correctness.get("status") == "failed", f"correctness.status: {correctness.get('status')}")
        expect(correctness.get("passed") is False, "correctness.passed must be False")
        expect(correctness.get("failedCaseName") == "case-3", f"failedCaseName: {correctness.get('failedCaseName')}")
        expect(correctness.get("executedCases") == 1, f"only the failing case may execute: {correctness.get('executedCases')}")
        expect(correctness.get("passedCases") == 0, "no case passed before the prefix failure")
        expect(executed_names(correctness) == ["case-3"], f"attempted cases: {executed_names(correctness)}")
        failure = correctness.get("failure") or {}
        expect(failure.get("code") == "OPERATOR_CORRECTNESS_MISMATCH", f"failure.code: {failure.get('code')}")
        expect(failure.get("phase") == "correctness" and failure.get("role") == "candidate",
               f"a prefix numeric mismatch is a candidate correctness failure: {failure}")
        expect(coverage.get("requiredCases") == CORRECTNESS_CASES, "coverage must keep the required count at 4")
        expect(coverage.get("executedCases") == 1, "coverage.executedCases must be the real attempted count")
        expect(coverage.get("skippedCases") == CORRECTNESS_CASES - 1, "the skipped cases must be reported")
        expect(coverage.get("skippedReason") == "prefix_failed", f"skippedReason: {coverage.get('skippedReason')}")
        expect(coverage.get("complete") is False, "an aborted run is never complete coverage")
        expect(prefix.get("passed") is False, "the prefix itself failed")
        result = read_json(Path(paths["task_dir"]) / "result.json")
        expect(result.get("benchmark") == [], "a failed prefix must never reach the benchmark stage")
        expect(result.get("status") == "failed", f"result.status: {result.get('status')}")
        record("prefix-fail-aborts-remaining")


def case_suffix_failure_after_prefix_passed():
    """A passing prefix never shortens the run: the remaining cases still execute."""
    with tempfile.TemporaryDirectory(prefix="prefix-acceptance-") as root:
        paths = prepare_task(root, mismatch_on=CASE_INPUTS["case-4"], prefix=["case-3", "case-1"])
        status = run_base(paths)
        expect(status != 0, "a suffix failure must exit nonzero")
        correctness = correctness_of(paths["task_dir"])
        coverage, prefix = prefix_of(correctness)
        expect(correctness.get("status") == "failed", f"correctness.status: {correctness.get('status')}")
        expect(correctness.get("failedCaseName") == "case-4", f"failedCaseName: {correctness.get('failedCaseName')}")
        expect(correctness.get("executedCases") == CORRECTNESS_CASES,
               f"the full planned set must run when the prefix passes: {correctness.get('executedCases')}")
        expect(executed_names(correctness) == ["case-3", "case-1", "case-2", "case-4"],
               f"execution order: {executed_names(correctness)}")
        expect(coverage.get("skippedCases") == 0, "the last planned case failed, so nothing was skipped")
        expect(coverage.get("skippedReason") == "suffix_failed", f"skippedReason: {coverage.get('skippedReason')}")
        expect(coverage.get("complete") is False, "a failed case means incomplete coverage")
        expect(prefix.get("passed") is True, "the prefix itself passed")
        record("suffix-fail-after-prefix-passed")


def case_tiny_test_set():
    """A one-case contract is fully covered by a one-case prefix."""
    with tempfile.TemporaryDirectory(prefix="prefix-acceptance-") as root:
        paths = prepare_task(root, prefix=["case-1"], case_names=["case-1"], correctness_cases=1,
                             test_spec={"correctness": {"requiredCategories": ["minimal"], "atol": 1e-3, "rtol": 1e-3},
                                        "benchmark": {"requiredProfiles": ["primary"], "primaryProfile": "primary"}})
        status = run_base(paths)
        expect(status == 0, f"a one-case prefixed run must exit 0, got {status}")
        correctness = correctness_of(paths["task_dir"])
        coverage, prefix = prefix_of(correctness)
        expect(correctness.get("total") == 1 and correctness.get("executedCases") == 1, "one required case, one executed")
        expect(coverage.get("requiredCases") == 1 and coverage.get("plannedCases") == 1, "coverage must not invent cases")
        expect(coverage.get("skippedCases") == 0, "nothing is skipped in a one-case contract")
        expect(coverage.get("complete") is True, "a one-case contract can be fully covered")
        expect(prefix.get("size") == 1, f"prefix.size: {prefix.get('size')}")
        record("tiny-test-set")


def case_prefix_covering_every_case():
    """A prefix that names every case is still only a reordering."""
    with tempfile.TemporaryDirectory(prefix="prefix-acceptance-") as root:
        paths = prepare_task(root, mismatch_on=CASE_INPUTS["case-2"],
                             prefix=["case-4", "case-3", "case-2", "case-1"])
        status = run_base(paths)
        expect(status != 0, "the mismatch must still be observed")
        correctness = correctness_of(paths["task_dir"])
        coverage, prefix = prefix_of(correctness)
        expect(executed_names(correctness) == ["case-4", "case-3", "case-2"],
               f"a full-set prefix must still execute in prefix order: {executed_names(correctness)}")
        expect(correctness.get("executedCases") == 3, f"executedCases: {correctness.get('executedCases')}")
        expect(coverage.get("skippedCases") == 1, "the one unrun case must be reported as skipped")
        expect(coverage.get("skippedReason") == "prefix_failed", f"skippedReason: {coverage.get('skippedReason')}")
        expect(prefix.get("size") == CORRECTNESS_CASES, f"prefix.size: {prefix.get('size')}")
        record("prefix-covering-every-case")


def case_duplicate_prefix_names():
    """A repeated prefix name is deduplicated, never executed twice."""
    with tempfile.TemporaryDirectory(prefix="prefix-acceptance-") as root:
        paths = prepare_task(root, prefix=["case-2", "case-2", "case-1"])
        status = run_base(paths)
        expect(status == 0, f"a passing run must exit 0, got {status}")
        correctness = correctness_of(paths["task_dir"])
        coverage, prefix = prefix_of(correctness)
        expect(executed_names(correctness) == ["case-2", "case-1", "case-3", "case-4"],
               f"a duplicate prefix entry must not execute a case twice: {executed_names(correctness)}")
        expect(prefix.get("size") == 2, f"prefix.size must count distinct names: {prefix.get('size')}")
        expect(coverage.get("executedCases") == CORRECTNESS_CASES, "every case still runs exactly once")
        record("duplicate-prefix-names")


def case_no_prefix_keeps_old_order():
    """Without a prefix the execution order is exactly the pre-prefix order."""
    with tempfile.TemporaryDirectory(prefix="prefix-acceptance-") as root:
        paths = prepare_task(root, mismatch_on=CASE_INPUTS["case-3"])
        status = run_base(paths)
        expect(status != 0, "the mismatch must still be observed")
        correctness = correctness_of(paths["task_dir"])
        coverage, prefix = prefix_of(correctness)
        expect(executed_names(correctness) == ["case-1", "case-2", "case-3"],
               f"the rollback path must keep the oracle order: {executed_names(correctness)}")
        expect(prefix.get("size") == 0, f"prefix.size: {prefix.get('size')}")
        expect(prefix.get("source") == "none", f"prefix.source: {prefix.get('source')}")
        expect(prefix.get("passed") is None, "an absent prefix has no pass state")
        expect(coverage.get("skippedReason") == "suffix_failed",
               f"without a prefix the whole planned set is the suffix: {coverage.get('skippedReason')}")
        expect(coverage.get("complete") is False, "a failure is never complete coverage")
        record("no-prefix-keeps-old-order")


def case_no_prefix_full_pass():
    """The rollback path still reaches complete coverage."""
    with tempfile.TemporaryDirectory(prefix="prefix-acceptance-") as root:
        paths = prepare_task(root)
        status = run_base(paths)
        expect(status == 0, f"a passing run must exit 0, got {status}")
        correctness = correctness_of(paths["task_dir"])
        coverage, prefix = prefix_of(correctness)
        expect(executed_names(correctness) == CASE_NAMES, f"execution order: {executed_names(correctness)}")
        expect(prefix.get("source") == "none", f"prefix.source: {prefix.get('source')}")
        expect(coverage.get("complete") is True, "the rollback path covers the contract in full")
        expect(coverage.get("skippedReason") is None, "a complete run has no skip reason")
        record("no-prefix-full-pass")


def case_missing_prefix_label_is_oracle_contract_failure():
    """A prefix naming an absent case is a trusted-side contract failure, not a candidate failure."""
    with tempfile.TemporaryDirectory(prefix="prefix-acceptance-") as root:
        paths = prepare_task(root, prefix=["case-1", "case-absent", "case-2"])
        status = run_base(paths)
        expect(status != 0, "a missing frozen case must exit nonzero")
        correctness = correctness_of(paths["task_dir"])
        result, failure = terminal_of(paths["task_dir"])
        coverage, prefix = prefix_of(correctness)
        expect(correctness.get("status") == "not_run", f"no case may be attempted: {correctness.get('status')}")
        expect(correctness.get("executedCases") == 0, f"executedCases: {correctness.get('executedCases')}")
        expect(correctness.get("caseResults") == [], "a missing frozen case attempts nothing")
        expect(correctness.get("passed") is None, "an unrun contract is neither passed nor failed")
        expect(correctness.get("failure") is None, "no case carries the failure, because no case was attempted")
        expect(failure.get("code") == "OPERATOR_PREFIX_CASE_MISSING", f"failure.code: {failure.get('code')}")
        expect(failure.get("phase") == "correctness", f"failure.phase: {failure.get('phase')}")
        expect(failure.get("role") == "oracle",
               f"the trusted oracle owns the frozen case list, so this is never a candidate failure: {failure.get('role')}")
        expect(failure.get("retryable") is False, "the same frozen contract cannot be retried into success")
        expect("case-absent" in str(failure.get("message") or ""), f"the real missing name must be reported: {failure.get('message')}")
        expect(coverage.get("requiredCases") == CORRECTNESS_CASES, "coverage must still state the required count")
        expect(coverage.get("executedCases") == 0, "nothing ran")
        expect(coverage.get("skippedCases") == CORRECTNESS_CASES, "every required case is unrun")
        expect(coverage.get("skippedReason") == "prefix_case_missing", f"skippedReason: {coverage.get('skippedReason')}")
        expect(coverage.get("complete") is False, "an unrun contract is never complete coverage")
        expect(prefix.get("source") == "frozen", f"prefix.source: {prefix.get('source')}")
        expect(prefix.get("passed") is None, "a prefix that never ran has no pass state")
        expect(result.get("benchmark") == [], "the benchmark stage must not run")
        expect(result.get("correctness") == correctness, "the result must embed the same correctness record")
        record("missing-prefix-label-is-oracle-contract-failure")


def case_prefix_spec_not_a_list():
    """A malformed prefix spec is a typed preflight failure, not a silent fallback."""
    with tempfile.TemporaryDirectory(prefix="prefix-acceptance-") as root:
        paths = prepare_task(root, test_spec={"correctness": {"requiredCategories": list(REQUIRED_CATEGORIES),
                                                             "atol": 1e-3, "rtol": 1e-3, "prefix": "case-1"},
                                             "benchmark": {"requiredProfiles": ["primary"], "primaryProfile": "primary"}})
        status = run_base(paths)
        expect(status != 0, "a malformed prefix must exit nonzero")
        correctness = correctness_of(paths["task_dir"])
        result, failure = terminal_of(paths["task_dir"])
        coverage, _ = prefix_of(correctness)
        expect(failure.get("code") == "OPERATOR_CORRECTNESS_PREFIX_INVALID",
               f"failure.code: {failure.get('code')}")
        expect(failure.get("phase") == "preflight", f"failure.phase: {failure.get('phase')}")
        expect(failure.get("role") == "contract", f"failure.role: {failure.get('role')}")
        expect(correctness.get("status") == "not_run", f"correctness.status: {correctness.get('status')}")
        expect(coverage.get("executedCases") == 0 and coverage.get("complete") is False,
               "a malformed prefix proves no coverage")
        expect(coverage.get("skippedReason") == "prefix_invalid", f"skippedReason: {coverage.get('skippedReason')}")
        expect(result.get("benchmark") == [], "the benchmark stage must not run")
        record("prefix-spec-not-a-list")


def case_not_run_terminal_carries_coverage():
    """Every terminal no-case-attempted record states its (absent) coverage.

    A candidate module that cannot be imported is the same terminal shape an external
    OOM or an execution timeout produces: ``persist_failure`` writes a ``not_run``
    correctness record. Coverage must never be silently implied as complete there.
    """
    with tempfile.TemporaryDirectory(prefix="prefix-acceptance-") as root:
        paths = prepare_task(root, prefix=["case-1"])
        paths["candidate"].write_text("raise RuntimeError('simulated unimportable candidate')\n", encoding="utf-8")
        status = run_base(paths)
        expect(status != 0, "an unimportable candidate must exit nonzero")
        correctness = correctness_of(paths["task_dir"])
        result, failure = terminal_of(paths["task_dir"])
        coverage, prefix = prefix_of(correctness)
        expect(correctness.get("status") == "not_run", f"correctness.status: {correctness.get('status')}")
        expect(failure.get("code") == "OPERATOR_MODULE_LOAD_FAILURE", f"failure.code: {failure.get('code')}")
        expect(coverage.get("requiredCases") == CORRECTNESS_CASES, "coverage must state the required count")
        expect(coverage.get("plannedCases") == CORRECTNESS_CASES, "the plan existed even though nothing ran")
        expect(coverage.get("executedCases") == 0, "nothing ran")
        expect(coverage.get("skippedCases") == CORRECTNESS_CASES, "every required case is unrun")
        expect(coverage.get("skippedReason") == "not_run", f"skippedReason: {coverage.get('skippedReason')}")
        expect(coverage.get("complete") is False, "an unrun contract is never complete coverage")
        expect(prefix.get("source") == "not_evaluated",
               f"the prefix was never evaluated, and that must be stated rather than guessed: {prefix.get('source')}")
        expect(result.get("correctness") == correctness, "the result must embed the same correctness record")
        record("not-run-terminal-carries-coverage")


def case_shared_runner_preflight_terminal_carries_coverage():
    """The shared-GPU adapter's own preflight terminal states its (absent) coverage too.

    The adapter writes this record itself when the reused runner never starts, so it
    cannot rely on the reused runner having produced one. It must not restate the
    coverage rule either: the record is built by the reused runner's own builder.
    """
    with tempfile.TemporaryDirectory(prefix="prefix-acceptance-") as root:
        task_dir = Path(root)
        (task_dir / "task.json").write_text(
            json.dumps(task_fixture(prefix=["case-1"]), ensure_ascii=False), encoding="utf-8")
        result_path = task_dir / "result.json"
        shared = load_module("prefix_shared_runner_under_test", ROOT / "tools" / "local-shared-gpu-runner.py")
        status = shared._failure_result(task_dir, result_path, {
            "code": "SHARED_GPU_RUNNER_CONFIG_INVALID", "message": "task/result paths are required",
            "phase": "preflight", "role": "contract", "retryable": False, "details": {}})
        expect(status == 1, f"a preflight failure must report a nonzero status: {status}")
        result = read_json(result_path)
        correctness = result.get("correctness") or {}
        coverage = correctness.get("coverage")
        expect(isinstance(coverage, dict), "the adapter's terminal must carry a coverage manifest")
        expect(correctness.get("status") == "not_run", f"correctness.status: {correctness.get('status')}")
        expect(coverage.get("schemaVersion") == "operator-studio.correctness-coverage/v1",
               f"coverage.schemaVersion: {coverage.get('schemaVersion')}")
        expect(coverage.get("requiredCases") == CORRECTNESS_CASES,
               f"the adapter must read the required count from the frozen matrix: {coverage.get('requiredCases')}")
        expect(coverage.get("executedCases") == 0, "nothing ran")
        expect(coverage.get("skippedCases") == CORRECTNESS_CASES, "every required case is unrun")
        expect(coverage.get("complete") is False, "a preflight failure proves no coverage")
        expect(coverage.get("prefix", {}).get("source") == "not_evaluated",
               f"the prefix was never evaluated: {coverage.get('prefix')}")
        record("shared-runner-preflight-terminal-carries-coverage")


def case_pretest_switch_restores_old_order():
    """The rollback switch restores the pre-prefix order and still runs every case."""
    with tempfile.TemporaryDirectory(prefix="prefix-acceptance-") as root:
        paths = prepare_task(root, mismatch_on=CASE_INPUTS["case-3"], prefix=["case-3", "case-1"])
        status = run_base(paths, pretest="0")
        expect(status != 0, "the mismatch must still be observed with the pre-test off")
        correctness = correctness_of(paths["task_dir"])
        coverage, prefix = prefix_of(correctness)
        expect(executed_names(correctness) == ["case-1", "case-2", "case-3"],
               f"the rollback path must keep the oracle order: {executed_names(correctness)}")
        expect(correctness.get("failedCaseName") == "case-3", f"failedCaseName: {correctness.get('failedCaseName')}")
        expect(prefix.get("source") == "disabled",
               f"a declared but suppressed prefix must say so rather than look absent: {prefix.get('source')}")
        expect(prefix.get("size") == 0, f"a suppressed prefix plans nothing: {prefix.get('size')}")
        expect(coverage.get("skippedReason") == "suffix_failed", f"skippedReason: {coverage.get('skippedReason')}")
        expect(coverage.get("complete") is False, "a failure is never complete coverage")
        record("pretest-switch-restores-old-order")


def case_pretest_switch_full_pass_still_complete():
    """With the pre-test off a passing run covers the whole contract."""
    with tempfile.TemporaryDirectory(prefix="prefix-acceptance-") as root:
        paths = prepare_task(root, prefix=["case-3", "case-1"])
        status = run_base(paths, pretest="false")
        expect(status == 0, f"a passing run must exit 0, got {status}")
        correctness = correctness_of(paths["task_dir"])
        coverage, prefix = prefix_of(correctness)
        expect(executed_names(correctness) == CASE_NAMES, f"execution order: {executed_names(correctness)}")
        expect(prefix.get("source") == "disabled", f"prefix.source: {prefix.get('source')}")
        expect(coverage.get("complete") is True, "the rollback path still covers the contract in full")
        expect(coverage.get("skippedReason") is None, "a complete run has no skip reason")
        record("pretest-switch-full-pass-still-complete")


def case_pretest_switch_rejects_unknown_value():
    """An unknown switch value is a typed configuration error, never a silent default."""
    with tempfile.TemporaryDirectory(prefix="prefix-acceptance-") as root:
        paths = prepare_task(root, prefix=["case-1"])
        status = run_base(paths, pretest="maybe")
        expect(status != 0, "an unknown switch value must exit nonzero")
        correctness = correctness_of(paths["task_dir"])
        coverage, _ = prefix_of(correctness)
        result, failure = terminal_of(paths["task_dir"])
        expect(failure.get("code") == "OPERATOR_PRETEST_CONFIG_INVALID", f"failure.code: {failure.get('code')}")
        expect(failure.get("phase") == "preflight", f"failure.phase: {failure.get('phase')}")
        expect(correctness.get("status") == "not_run", f"correctness.status: {correctness.get('status')}")
        expect(coverage.get("complete") is False, "no case ran, so nothing is covered")
        expect(result.get("benchmark") == [], "the benchmark stage must not run")
        record("pretest-switch-rejects-unknown-value")


CASES = [
    case_prefix_pass,
    case_prefix_failure_aborts_remaining,
    case_suffix_failure_after_prefix_passed,
    case_tiny_test_set,
    case_prefix_covering_every_case,
    case_duplicate_prefix_names,
    case_no_prefix_keeps_old_order,
    case_no_prefix_full_pass,
    case_missing_prefix_label_is_oracle_contract_failure,
    case_prefix_spec_not_a_list,
    case_not_run_terminal_carries_coverage,
    case_shared_runner_preflight_terminal_carries_coverage,
    case_pretest_switch_restores_old_order,
    case_pretest_switch_full_pass_still_complete,
    case_pretest_switch_rejects_unknown_value,
]


def main():
    failures = []
    for case in CASES:
        try:
            case()
        except Exception as error:  # noqa: BLE001 - a red case is a reported result, not a crash
            failures.append({"name": case.__name__, "detail": f"{type(error).__name__}: {error}"})
    for entry in RESULTS:
        print(f"  ok   {entry['name']}")
    for entry in failures:
        print(f"  FAIL {entry['name']}: {entry['detail']}")
    print(f"[correctness-prefix] {len(RESULTS)}/{len(CASES)} cases passed")
    return 1 if failures else 0


if __name__ == "__main__":
    sys.exit(main())
