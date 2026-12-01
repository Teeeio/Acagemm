import importlib.util
import itertools
import json
import os
import sys
import tempfile
import threading
import time
from pathlib import Path
from types import SimpleNamespace
from unittest.mock import patch


runner_path = Path(__file__).resolve().parents[1] / "tools" / "local-c500-runner.py"
assert "contentDigest" in runner_path.read_text(encoding="utf-8")
spec = importlib.util.spec_from_file_location("local_c500_runner", runner_path)
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)


class FakeCuda:
    @staticmethod
    def synchronize():
        return None


class FakeTesting:
    @staticmethod
    def assert_close(actual, expected, atol, rtol):
        assert actual == expected


class FakeTorch:
    cuda = FakeCuda()
    testing = FakeTesting()


class GeneratedOperator:
    @staticmethod
    def get_inputs():
        return {"value": 1}

    @staticmethod
    def get_test_cases():
        return [
            {"name": "minimal", "category": "minimal", "inputs": {"value": 1}},
            {"name": "representative", "category": "representative", "inputs": {"value": 2}},
            {"name": "boundary", "category": "boundary", "inputs": {"value": 3}},
            {"name": "ragged", "category": "ragged", "inputs": {"value": 4}},
        ]

    @staticmethod
    def get_benchmark_inputs():
        return [
            {"name": "primary", "inputs": {"value": 2}},
            {"name": "small", "inputs": {"value": 1}},
            {"name": "boundary", "inputs": {"value": 4}},
        ]

    @staticmethod
    def run(inputs):
        return inputs["value"]

    reference = run


test_spec = {
    "correctness": {"requiredCategories": ["minimal", "representative", "boundary", "ragged"]},
    "benchmark": {"requiredProfiles": ["primary", "small", "boundary"], "primaryProfile": "primary"},
}
correctness = runner._run_correctness(GeneratedOperator, FakeTorch, 4, 1e-3, 1e-3, test_spec)
assert correctness["passed"] is True
assert correctness["caseNames"] == ["minimal", "representative", "boundary", "ragged"]
profiles = runner._named_benchmark_profiles(GeneratedOperator, test_spec)
assert [profile["name"] for profile in profiles] == ["primary", "small", "boundary"]


# Declared benchmark shapes are enforced on the materialized inputs: a matching
# profile passes (factories are evaluated once, here), a wrong or missing tensor
# is an oracle contract failure rather than a candidate verdict.
class Shaped:
    def __init__(self, *dims):
        self.shape = tuple(dims)


class ShapedOperator:
    @staticmethod
    def get_benchmark_inputs():
        return [
            {"name": "large", "make_inputs": lambda: {"a": Shaped(4096, 64), "scale": 2.0}},
            {"name": "small", "inputs": {"a": Shaped(128, 64), "scale": 2.0}},
        ]


shaped_spec = {"benchmark": {"requiredProfiles": ["large", "small"], "primaryProfile": "large", "shapes": [
    {"name": "large", "dims": {"N": 4096}, "inputShapes": {"a": [4096, 64]}},
    {"name": "small", "dims": {"N": 128}, "inputShapes": {"a": [128, 64]}},
]}}
shaped_profiles = runner._named_benchmark_profiles(ShapedOperator, shaped_spec)
assert [profile["name"] for profile in shaped_profiles] == ["large", "small"]
assert shaped_profiles[0]["inputs"]["a"].shape == (4096, 64), "the checked inputs are the measured inputs"
wrong_spec = json.loads(json.dumps(shaped_spec))
wrong_spec["benchmark"]["shapes"][1]["inputShapes"]["a"] = [256, 64]
try:
    runner._named_benchmark_profiles(ShapedOperator, wrong_spec)
    raise AssertionError("a benchmark input with an undeclared shape must be rejected")
except runner.BenchmarkShapeError as error:
    assert "small" in str(error) and "[128, 64]" in str(error) and "[256, 64]" in str(error), error
missing_spec = json.loads(json.dumps(shaped_spec))
missing_spec["benchmark"]["shapes"][0]["inputShapes"] = {"b": [4096, 64]}
try:
    runner._named_benchmark_profiles(ShapedOperator, missing_spec)
    raise AssertionError("a declared tensor absent from the inputs must be rejected")
except runner.BenchmarkShapeError as error:
    assert "missing declared input b" in str(error), error


def settlement(value):
    return {"p50Us": value, "p95Us": value, "minUs": value, "maxUs": value}


def settling(*values):
    """A sampler that yields one settlement per call, in order."""
    return iter([settlement(value) for value in values]).__next__


def repeating(*values):
    """A sampler that cycles its settlements forever, for never-settling runs."""
    return itertools.cycle([settlement(value) for value in values]).__next__


# The settling rule is what makes the scored profile reproducible: the Gate must read
# a number that a later full settlement repeated, not the first one the process
# happened to produce. This is the observed shape — a boosted first reading, a slow
# second one, then the steady value — and the scored value is the last one taken.
stats, settled, settlements = runner._settle_measurements(settling(9.216, 17.408, 9.216, 9.216), 0.02, 8)
assert settled is True and settlements == 4 and stats["p50Us"] == 9.216, (settled, settlements, stats)
evidence = stats["measurementEvidence"]
assert evidence["schemaVersion"] == runner.MEASUREMENT_EVIDENCE_SCHEMA
assert evidence["method"] == "consecutive-settlement-p50"
assert evidence["tolerance"] == 0.02 and evidence["maxSettlements"] == 8
assert evidence["scoredSettlement"] == 4 and evidence["withinRunAgreement"] is True
assert evidence["crossRunComparability"] == "unknown"
assert [item["p50Us"] for item in evidence["settlements"]] == [9.216, 17.408, 9.216, 9.216]
assert evidence["settlements"][-1] == settlement(stats["p50Us"])

# A run that never repeats itself is reported at the cap instead of quietly scoring
# its last number: 2% of 9.216us is below one timer tick (~1.024us), so two
# consecutive settlements must land on the same tick to count as agreement.
stats, settled, settlements = runner._settle_measurements(
    settling(9.216, 10.240, 11.264, 12.288, 13.312, 14.336, 15.360, 16.384), 0.02, 8)
assert settled is False and settlements == 8 and stats["p50Us"] == 16.384, (settled, settlements, stats)
assert stats["measurementEvidence"]["withinRunAgreement"] is False
assert stats["measurementEvidence"]["scoredSettlement"] == len(stats["measurementEvidence"]["settlements"]) == 8

# A cap of one can never observe agreement: one reading is not two that match.
stats, settled, settlements = runner._settle_measurements(settling(12.288), 0.02, 1)
assert settled is False and settlements == 1 and stats["p50Us"] == 12.288, (settled, settlements, stats)

# Settling stops at the first agreement; it does not keep measuring past it.
consumed = []
spare = iter([settlement(value) for value in (9.216, 9.216, 9.216, 9.216, 9.216)]).__next__
stats, settled, settlements = runner._settle_measurements(lambda: consumed.append(1) or spare(), 0.02, 8)
assert settled is True and settlements == 2 and len(consumed) == 2, (settled, settlements, len(consumed))

# The tolerance is inclusive, and it is relative: 10.000 -> 10.200 is exactly 2%.
assert runner._settle_measurements(settling(10.0, 10.2), 0.02, 8)[1] is True
assert runner._settle_measurements(settling(10.2, 10.0), 0.02, 8)[1] is True
# ... and symmetrically, so a pair straddling the band is judged the same either way
# round rather than settling only because the larger reading was measured first.
assert runner._settle_measurements(repeating(10.0, 10.201), 0.02, 8)[1] is False
assert runner._settle_measurements(repeating(10.201, 10.0), 0.02, 8)[1] is False
# A zero reading is never "settled by agreeing with zero": the comparison is
# relative, so a degenerate baseline cannot manufacture agreement.
assert runner._settle_measurements(repeating(0.0), 0.02, 8)[1] is False
# Existing p50 agreement does not prove tight tails or cross-process agreement.
wide = {"p50Us": 10., "p95Us": 15., "minUs": 8., "maxUs": 21., "samples": 7, "warmup": 3}
wide_calls = []
stats, settled, count = runner._settle_measurements(lambda: wide_calls.append(1) or dict(wide), .02, 8)
assert settled is True and count == len(wide_calls) == 2
assert stats["measurementEvidence"]["settlements"] == [wide, wide]
assert stats["measurementEvidence"]["crossRunComparability"] == "unknown"
assert stats["p95Us"] == 15.  # No new p95 threshold or rescoring.

# CPU timing fixtures exercise the real shared scheduler, not live GPU evidence.
def paired_readings(reference_values, candidate_values, cap=8):
    oracle, candidate = object(), object()
    values = {oracle: iter(reference_values), candidate: iter(candidate_values)}
    calls = []
    def sample(module, torch, inputs, warmup, repeats, **options):
        assert options == {"settle_tolerance": .02, "max_settlements": 1}
        assert warmup == 3 and repeats == 7 and inputs == {"value": 1}
        calls.append("reference" if module is oracle else "candidate")
        return {**settlement(next(values[module])), "samples": repeats, "warmup": warmup,
                "settled": False, "settlements": 1}
    with patch.object(runner, "_benchmark_one", side_effect=sample):
        row = runner._benchmark_inputs(candidate, FakeTorch,
            [{"name": "primary", "inputs": {"value": 1}}], 3, 7,
            oracle_module=oracle, settle_tolerance=.02, max_settlements=cap)[0]
    return row, calls

# Diagnostic-shaped CPU sequence: the observed old RMS run stays unchanged.
# The formerly omitted [2,3] window is C2 R2 R3 C3, not another R C C R block.
row, calls = paired_readings([96., 98.56, 98.816], [99.072, 98.816, 98.56], cap=3)
assert calls == ["reference", "candidate", "candidate", "reference", "reference", "candidate"]
assert row["comparisonUsable"] is True and row["settlements"] == 3
assert row["p50Us"] == 98.56 and row["referenceP50Us"] == 98.816
pairing = row["measurementEvidence"]["pairing"]
assert pairing["windowing"] == "rolling-consecutive-pairs"
assert [item["settlements"] for item in pairing["blocks"]] == [[1,2],[2,3]]
assert [item["comparisonUsable"] for item in pairing["blocks"]] == [False,True]
assert [item["side"] for item in pairing["sequence"][2:6]] == ["candidate","reference","reference","candidate"]
# Direction names describe actual RC / CR order, not older / newer positions.
assert pairing["blocks"][-1]["forwardSpeedup"] == 98.816 / 98.56
assert pairing["blocks"][-1]["reverseSpeedup"] == 98.56 / 98.816
assert pairing["blocks"][-1]["speedupRelativeDrift"] <= .02
assert row["measurementEvidence"]["scoredSettlement"] == 3
assert row["measurementEvidence"]["crossRunComparability"] == "unknown"

# The first acceptable rolling window stops sampling, even with spare allowance.
row, calls = paired_readings([96.,98.56,98.816], [99.072,98.816,98.56], cap=8)
assert len(calls) == 6 and row["settlements"] == 3
assert len(row["measurementEvidence"]["pairing"]["blocks"]) == 2

# Odd caps are usable as declared, never rounded down or enlarged. The only
# acceptable window is the final one; its actual 2x score is retained.
for cap in (3,5,7):
    reference = [20. if n % 2 == 0 else 30. for n in range(cap - 2)] + [40.,40.]
    row, calls = paired_readings(reference, [20.] * cap, cap=cap)
    assert len(calls) == 2 * cap and row["settlements"] == cap
    assert row["comparisonUsable"] is True and row["speedup"] == 2.
    pair = row["measurementEvidence"]["pairing"]
    assert len(pair["blocks"]) == cap - 1 and pair["maxSettlementsPerSide"] == cap
    assert [block["settlements"] for block in pair["blocks"]] == [[n-1,n] for n in range(2,cap+1)]
    assert [block["comparisonUsable"] for block in pair["blocks"]] == [False]*(cap-2)+[True]
    assert row["measurementEvidence"]["scoredSettlement"] == cap
    assert row["p50Us"] == 20. and row["referenceP50Us"] == 40.
    # A permanently noisy side consumes the odd allowance too, without a score.
    reference = [20. if n % 2 == 0 else 30. for n in range(cap)]
    row, calls = paired_readings(reference, [10.] * cap, cap=cap)
    assert len(calls) == 2 * cap and row["settlements"] == cap
    assert row["comparisonUsable"] is False and row["speedup"] is None
    assert len(row["measurementEvidence"]["pairing"]["blocks"]) == cap - 1

# No preferred speedup or nearest-to-one window: stop at the earliest agreement.
row, calls = paired_readings([22.,22.,20.,20.],[10.,10.,10.,10.])
assert len(calls) == 4 and row["speedup"] == 2.2 and row["settlements"] == 2

row, calls = paired_readings([20., 20.], [10., 10.])
assert calls == ["reference", "candidate", "candidate", "reference"]
assert row["comparisonUsable"] is True and row["speedup"] == 2.
assert row["settled"] is True and row["referenceMeasurement"]["settled"] is True
assert row["samples"] == 7 and row["warmup"] == 3 and row["settlements"] == 2
pairing = row["measurementEvidence"]["pairing"]
assert pairing["method"] == "interleaved-abba" and pairing["withinPairAgreement"] is True
assert [item["side"] for item in pairing["sequence"]] == calls
assert pairing["blocks"][0]["forwardSpeedup"] == pairing["blocks"][0]["reverseSpeedup"] == 2.
assert pairing["failureReason"] is None
assert row["measurementEvidence"]["crossRunComparability"] == "unknown"

# Keep the last complete batch p50, never an average disguised as a percentile.
row, calls = paired_readings([20., 20.2], [10., 10.1])
assert row["p50Us"] == 10.1 and row["referenceP50Us"] == 20.2
assert row["measurementEvidence"]["scoredSettlement"] == 2
assert row["measurementEvidence"]["settlements"][-1]["p50Us"] == row["p50Us"]

# Failed agreement retains eight batches on each side, but no derived ratio.
for reference, candidate in [([20., 30.] * 4, [10., 10.] * 4),
                             ([20., 20.] * 4, [10., 15.] * 4)]:
    row, calls = paired_readings(reference, candidate)
    assert len(calls) == 16 and row["settlements"] == 8
    assert row["comparisonUsable"] is False and row["speedup"] is None
    pair = row["measurementEvidence"]["pairing"]
    assert len(pair["blocks"]) == 7 and pair["failureReason"] == "paired_measurement_unstable"
    assert [item["p50Us"] for item in row["measurementEvidence"]["settlements"]] == candidate
    assert [item["p50Us"] for item in row["referenceMeasurement"]["measurementEvidence"]["settlements"]] == reference

# Individual settlement alone misses opposite drift across the pair.
row, calls = paired_readings([20., 20.3] * 4, [10.15, 10.] * 4)
assert row["settled"] is True and row["referenceMeasurement"]["settled"] is True
assert row["comparisonUsable"] is False and row["speedup"] is None
assert row["measurementEvidence"]["pairing"]["blocks"][-1]["speedupRelativeDrift"] > .02

# Recovery consumes only the existing cap and retains all earlier failed blocks.
row, calls = paired_readings([20., 30., 21., 21.], [10., 10., 10.5, 10.5])
assert len(calls) == 8 and row["settlements"] == 4 and row["speedup"] == 2.
assert [item["comparisonUsable"] for item in row["measurementEvidence"]["pairing"]["blocks"]] == [False, False, True]
row, calls = paired_readings([20.], [10.], cap=1)
assert len(calls) == 2 and row["comparisonUsable"] is False
assert row["measurementEvidence"]["pairing"]["failureReason"] == "insufficient_paired_settlements"
row, calls = paired_readings([20., 30., 20.], [10., 10., 10.], cap=3)
assert len(calls) == 6 and row["settlements"] == 3 and row["comparisonUsable"] is False
for invalid in (0., -1., float("inf"), float("nan")):
    row, _ = paired_readings([invalid] * 2, [10.] * 2, cap=2)
    assert row["comparisonUsable"] is False and row["speedup"] is None
with patch.object(runner, "_benchmark_one", side_effect=RuntimeError("backend timer failed")) as sampler:
    try:
        runner._benchmark_inputs(object(), FakeTorch, [{"name": "primary", "inputs": {}}], 3, 7,
                                 oracle_module=object())
        raise AssertionError("backend exception was hidden")
    except RuntimeError as error:
        assert str(error) == "backend timer failed" and sampler.call_count == 1

# Explicit mean fixtures exercise the same scheduler, not a second benchmark.
mean_measurement = dict(runner.KERNEL_MEAN_MEASUREMENT)


def mean_batch(value, median=5.0):
    return {"valueUs": value, "p50Us": median, "p95Us": value * 2,
            "minUs": 1., "maxUs": value * 3, "samples": 200, "warmup": 50,
            "measurement": dict(mean_measurement),
            "timing": {"kind": "maca-mcpti-kernel-mean-v1"},
            "eventObservation": {"p50Us": 123.}, "hostObservation": {"meanUs": 234.},
            "activityEvidence": {"rawSha256": "cpu-fixture-only", "invocations": 200}}


# Stable means qualify even when the truthful secondary medians differ. The
# scalar and method stay explicit and compact auxiliary observations survive.
stats, settled, count = runner._settle_measurements(
    iter([mean_batch(10., 4.), mean_batch(10.1, 8.), mean_batch(100.)]).__next__,
    .02, 8, measurement=mean_measurement)
assert settled and count == 2 and stats["valueUs"] == 10.1 and stats["p50Us"] == 8.
assert stats["measurementEvidence"]["schemaVersion"] == runner.MEAN_MEASUREMENT_EVIDENCE_SCHEMA
assert stats["measurementEvidence"]["method"] == "consecutive-settlement-arithmetic-mean"
assert stats["measurementEvidence"]["measurement"] == mean_measurement
assert stats["measurementEvidence"]["settlements"] == [mean_batch(10., 4.), mean_batch(10.1, 8.)]
# Stable medians do not rescue unstable means.
_, settled, count = runner._settle_measurements(
    iter([mean_batch(10.), mean_batch(12.)] * 4).__next__, .02, 8, measurement=mean_measurement)
assert not settled and count == 8


def paired_means(reference_values, candidate_values, *, cap=8, require_null=False):
    oracle, candidate = object(), object()
    values = {oracle: iter(reference_values), candidate: iter(candidate_values)}
    calls = []
    def sample(module, torch, inputs, warmup, repeats, **options):
        assert options == {"settle_tolerance": .02, "max_settlements": 1}
        assert (warmup, repeats) == (50, 200) and inputs == {"value": 1}
        calls.append("reference" if module is oracle else "candidate")
        raw = mean_batch(next(values[module]), 4. if len(calls) % 2 else 8.)
        stats, settled, count = runner._settle_measurements(lambda: raw, .02, 1, measurement=mean_measurement)
        return {**stats, "settled": settled, "settlements": count}
    with patch.object(runner, "_benchmark_one", side_effect=sample):
        row = runner._benchmark_inputs(candidate, FakeTorch,
            [{"name": "primary", "inputs": {"value": 1}}], 50, 200, oracle_module=oracle,
            settle_tolerance=.02, max_settlements=cap, require_null_comparison=require_null,
            measurement=mean_measurement)[0]
    return row, calls


row, calls = paired_means([20., 30., 30.3], [10., 15., 15.1])
assert calls == ["reference", "candidate", "candidate", "reference", "reference", "candidate"]
assert row["comparisonUsable"] and row["settlements"] == 3
assert row["valueUs"] == 15.1 and row["referenceValueUs"] == 30.3
assert "referenceP50Us" not in row and row["speedup"] == 30.3 / 15.1
pair = row["measurementEvidence"]["pairing"]
assert [block["comparisonUsable"] for block in pair["blocks"]] == [False, True]
assert [item["valueUs"] for item in pair["sequence"]] == [20., 10., 15., 30., 30.3, 15.1]
assert all("p50Us" not in item for item in pair["sequence"])
assert row["referenceMeasurement"]["measurementEvidence"]["measurement"] == mean_measurement
assert row["measurementEvidence"]["settlements"][-1]["valueUs"] == row["valueUs"]
assert row["eventObservation"]["p50Us"] == 123.

# Same-source null consistency uses means, not either retained median. A biased
# locally stable window remains unusable; recovery stops at the first null window.
row, calls = paired_means([10.] * 8, [11.] * 8, require_null=True)
assert len(calls) == 16 and not row["comparisonUsable"] and row["speedup"] is None
assert row["measurementEvidence"]["pairing"]["failureReason"] == "paired_baseline_null_inconsistent"
row, calls = paired_means([10.] * 4, [11., 11., 10., 10.], require_null=True)
assert len(calls) == 8 and row["comparisonUsable"] and row["settlements"] == 4
assert row["measurementEvidence"]["pairing"]["stoppingRule"] == runner.BASELINE_NULL_STOPPING_RULE
row, calls = paired_means([20.], [10.], cap=1)
assert len(calls) == 2 and not row["comparisonUsable"]

# Missing, mixed or conflicting channels are refused at the adapter boundary;
# a good Event/P50 cannot become a fallback score or restart the sampler.
conflicting = [settlement(10.),
    {**mean_batch(10.), "measurement": {**mean_measurement, "statistic": "median"}},
    {**mean_batch(10.), "timing": {"kind": "maca-torch-event"}},
    {**mean_batch(10.), "measurementEvidence": {"schemaVersion": runner.MEASUREMENT_EVIDENCE_SCHEMA}},
    {**mean_batch(10.), "measurementEvidence": {"schemaVersion": runner.MEAN_MEASUREMENT_EVIDENCE_SCHEMA,
        "method": "consecutive-settlement-p50", "measurement": mean_measurement}},
    {key: value for key, value in mean_batch(10.).items() if key != "valueUs"}]
for bad in conflicting:
    with patch.object(runner, "_benchmark_one", return_value=bad) as sampler:
        try:
            runner._benchmark_pair(object(), object(), FakeTorch, {}, 50, 200,
                settle_tolerance=.02, max_settlements=8, measurement=mean_measurement)
            raise AssertionError("mixed mean/legacy batch passed")
        except ValueError:
            assert sampler.call_count == 1
try:
    runner._settle_measurements(lambda: mean_batch(10.), .02, 8)
    raise AssertionError("legacy path consumed native mean")
except ValueError:
    pass

# Exercise the actual task -> scalar selection -> public result path, including
# host-derived same-source null stopping. CPU fixtures do not qualify hardware.
with tempfile.TemporaryDirectory() as mean_directory:
    directory = Path(mean_directory)
    source, result_file = directory / "run.py", directory / "result.json"
    source.write_text("# identical source fixture\n", encoding="utf-8")
    native_spec = json.loads(json.dumps(test_spec))
    native_spec["benchmark"]["measurement"] = mean_measurement
    task = {"metric": "kernel_sum_mean_us", "payload": {"purpose": "baseline"},
            "matrix": {"correctnessCases": 4, "warmup": 50, "repeats": 200,
                       "settleTolerance": .02, "maxSettlements": 8, "testSpec": native_spec}}
    (directory / "task.json").write_text(json.dumps(task), encoding="utf-8")
    arguments = SimpleNamespace(run_py=str(source), result_json=str(result_file), atol=.001, rtol=.001)
    sample_calls = []
    def native_sample(module, torch, inputs, warmup, repeats, **options):
        assert (warmup, repeats, options) == (50, 200, {"settle_tolerance": .02, "max_settlements": 1})
        sample_calls.append(inputs)
        stats, settled, count = runner._settle_measurements(lambda: mean_batch(10., 8.), .02, 1,
                                                          measurement=mean_measurement)
        return {**stats, "settled": settled, "settlements": count}
    with patch.dict(os.environ, {"OPERATOR_LOCAL_C500_TASK_DIR": str(directory),
            "OPERATOR_LOCAL_C500_ORACLE_RUN_PY": str(source), "OPERATOR_LOCAL_C500_REFERENCE_CACHE_DIR": "",
            "OPERATOR_DIAGNOSTICS_MODE": "mock", "OPERATOR_TEST_PRETEST": "off"}), \
         patch.object(runner, "_load_operator", return_value=GeneratedOperator), \
         patch.object(runner, "_torch_and_device", return_value=(FakeTorch, 0)), \
         patch.object(runner, "_probe_c550", return_value={"deviceName": "CPU fixture"}), \
         patch.object(runner, "_benchmark_one", side_effect=native_sample):
        runner._run(arguments)
        result = json.loads(result_file.read_text(encoding="utf-8"))
        assert result["status"] == "completed" and len(sample_calls) == 12
        assert result["correctness"]["passed"] and len(result["benchmark"]) == 3
        for public in result["benchmark"]:
            assert public["metric"] == "kernel_sum_mean_us" and public["measurement"] == mean_measurement
            assert public["value"] == public["referenceValue"] == 10. and public["p50"] == 8.
            assert public["comparisonUsable"] and public["speedup"] == 1.
            assert public["eventObservation"]["p50Us"] == 123.
            assert public["measurementEvidence"]["pairing"]["stoppingRule"] == runner.BASELINE_NULL_STOPPING_RULE
        # An old Mission metric cannot be relabelled by a new descriptor.
        task["metric"] = "latency p50"
        (directory / "task.json").write_text(json.dumps(task), encoding="utf-8")
        try:
            runner._run(arguments)
            raise AssertionError("metric/descriptor conflict passed preflight")
        except ValueError:
            failed = json.loads(result_file.read_text(encoding="utf-8"))
            assert failed["error"]["code"] == "OPERATOR_MATRIX_INVALID" and failed["benchmark"] == []
            assert len(sample_calls) == 12
        # The reverse mismatch fails before a sampler call as well.
        task["metric"] = "kernel_sum_mean_us"
        del task["matrix"]["testSpec"]["benchmark"]["measurement"]
        (directory / "task.json").write_text(json.dumps(task), encoding="utf-8")
        try:
            runner._run(arguments)
            raise AssertionError("new metric accepted absent measurement descriptor")
        except ValueError:
            assert len(sample_calls) == 12
        # Reuse the actual producer to check its complete legacy row contract.
        task["metric"] = "latency p50"
        (directory / "task.json").write_text(json.dumps(task), encoding="utf-8")
        def legacy_sample(module, torch, inputs, warmup, repeats, **options):
            assert (warmup, repeats, options) == (50, 200, {"settle_tolerance": .02, "max_settlements": 1})
            raw = {**settlement(10.), "samples": repeats, "warmup": warmup}
            stats, settled, count = runner._settle_measurements(lambda: raw, .02, 1)
            return {**stats, "settled": settled, "settlements": count}
        with patch.object(runner, "_benchmark_one", side_effect=legacy_sample) as legacy_sampler:
            runner._run(arguments)
            legacy_result = json.loads(result_file.read_text(encoding="utf-8"))
            assert legacy_sampler.call_count == 12
            for public in legacy_result["benchmark"]:
                assert set(public) == {"environment", "metric", "profile", "value", "unit", "samples", "warmup",
                    "p95", "min", "max", "measurementEvidence", "referenceMeasurement", "comparisonUsable",
                    "settled", "settlements", "referenceValue", "speedup", "correctness"}
                assert public["value"] == public["referenceValue"] == 10. and public["speedup"] == 1.
                assert public["measurementEvidence"]["schemaVersion"] == runner.MEASUREMENT_EVIDENCE_SCHEMA
                assert public["measurementEvidence"]["method"] == "consecutive-settlement-p50"
                assert "valueUs" not in public["referenceMeasurement"]
print("[local-c500-runner-contract] explicit mean/v2, ABBA/null, mixed-channel rejection and public result passed")

# The frozen tensor declaration is enforced at test time: a baseline case that
# contradicts it is an oracle contract error; a candidate that mutates its
# inputs or returns an undeclared dtype/shape fails correctness as a candidate.
class Tensor:
    def __init__(self, dtype, *dims):
        self.dtype, self.shape = dtype, tuple(dims)

    def __eq__(self, other):
        return isinstance(other, Tensor) and (self.dtype, self.shape) == (other.dtype, other.shape)


# Dimension symbols constrain sizes, including repeated axes of one tensor.
square_contract = {
    'inputs': [{'name': 'x', 'dtype': 'float32', 'shape': ['N', 'N']}],
    'outputs': [{'name': 'y', 'dtype': 'float32', 'shape': ['N']}],
}
square_bound = runner._check_case_inputs({'x': Tensor('float32', 4, 4)}, square_contract)
assert square_bound == {'N': 4}
assert runner._output_contract_problem(Tensor('float32', 4), square_contract, square_bound) is None
assert 'N=5, but N=4' in runner._output_contract_problem(Tensor('float32', 5), square_contract, square_bound)
try:
    runner._check_case_inputs({'x': Tensor('float32', 4, 5)}, square_contract)
    raise AssertionError('[N,N] must reject a rectangular input')
except runner.InputContractError as error:
    assert 'N=5, but N=4' in str(error), error
transpose_contract = {
    'inputs': [{'name': 'x', 'dtype': 'float32', 'shape': ['M', 'N']}],
    'outputs': [{'name': 'y', 'dtype': 'float32', 'shape': ['N', 'M']}],
}
transpose_bound = runner._check_case_inputs({'x': Tensor('float32', 3, 5)}, transpose_contract)
assert runner._output_contract_problem(Tensor('float32', 5, 3), transpose_contract, transpose_bound) is None
assert runner._output_contract_problem(Tensor('float32', 3, 5), transpose_contract, transpose_bound) is not None
case_sensitive = {'inputs': [{'name': 'x', 'dtype': 'float32', 'shape': ['N', 'n']}], 'outputs': square_contract['outputs']}
assert runner._check_case_inputs({'x': Tensor('float32', 3, 5)}, case_sensitive) == {'N': 3, 'n': 5}


def tensor_operator(case_inputs, run):
    class Operator:
        @staticmethod
        def get_test_cases():
            return [{"name": f"case{i}", "category": "minimal", "inputs": inputs} for i, inputs in enumerate(case_inputs)]

        @staticmethod
        def reference(inputs):
            return Tensor("float16", inputs["a"].shape[0], 8)

    Operator.run = staticmethod(run)
    return Operator


tensor_spec = {"correctness": {"requiredCategories": ["minimal"], "tensors": {
    "inputs": [{"name": "a", "dtype": "float16", "shape": ["M", 64]}, {"name": "scale", "dtype": "float32", "shape": []}],
    "outputs": [{"name": "out", "dtype": "float16", "shape": ["M", 8]}],
}}}
good_inputs = [{"a": Tensor("float16", 4, 64), "scale": 2.0, "meta": [1]}, {"a": Tensor("float16", 9, 64), "scale": 1.0, "meta": [1]}]
honest = tensor_operator(good_inputs, lambda inputs: Tensor("float16", inputs["a"].shape[0], 8))
assert runner._validate_tensor_spec(tensor_spec["correctness"]) is not None
assert runner._run_correctness(honest, FakeTorch, 2, 1e-3, 1e-3, tensor_spec)["passed"] is True

# The real correctness entry compares each leaf of mixed-dtype outputs with
# its own tolerance. The legacy fixed contract still makes one comparison.
class MixedOutputs(GeneratedOperator):
    @staticmethod
    def get_test_cases():
        return [{"name": "mixed", "category": "minimal", "inputs": {"value": 1}}]

    @staticmethod
    def run(inputs):
        return {"half": Tensor("float16", 4), "full": [Tensor("float32", 4)]}

    reference = run


comparisons = []
def record_comparison(actual, expected, atol, rtol):
    comparisons.append((getattr(expected, "dtype", "container"), atol, rtol))
    assert actual == expected


output_contract = {"correctness": {"toleranceScope": "output-dtype", "dtypeTolerance": {
    "float16": {"atol": 1e-2, "rtol": 2e-2}, "float32": {"atol": 1e-5, "rtol": 2e-5}
}}}
with patch.object(FakeTesting, "assert_close", side_effect=record_comparison):
    assert runner._run_correctness(MixedOutputs, FakeTorch, 1, 0, 0, output_contract)["passed"] is True
    assert comparisons == [("float16", 1e-2, 2e-2), ("float32", 1e-5, 2e-5)]
    comparisons.clear()
    legacy_contract = json.loads(json.dumps(output_contract))
    del legacy_contract["correctness"]["toleranceScope"]
    assert runner._run_correctness(MixedOutputs, FakeTorch, 1, 0, 0, legacy_contract)["passed"] is True
    assert comparisons == [("container", 0, 0)]


class LaidOut(Tensor):
    layout = "torch.strided"
    def is_contiguous(self, **kwargs):
        return self.contiguous


layout_contract = json.loads(json.dumps(tensor_spec))
layout_contract["correctness"]["tensors"]["inputs"][0]["layout"] = "contiguous"
layout_contract["correctness"]["tensors"]["outputs"][0]["layout"] = "contiguous"
laid_in, laid_out = LaidOut("float16", 4, 64), LaidOut("float16", 4, 8)
laid_in.contiguous, laid_out.contiguous = True, True
laid_operator = tensor_operator([{"a": laid_in, "scale": 2.0}], lambda inputs: laid_out)
assert runner._run_correctness(laid_operator, FakeTorch, 1, 0, 0, layout_contract)["passed"] is True
laid_in.contiguous = False
bad_layout = runner._run_correctness(laid_operator, FakeTorch, 1, 0, 0, layout_contract)
assert bad_layout["failure"]["role"] == "oracle" and "contiguous" in bad_layout["error"]
laid_in.contiguous, laid_out.contiguous = True, False
bad_layout = runner._run_correctness(laid_operator, FakeTorch, 1, 0, 0, layout_contract)
assert bad_layout["failure"]["role"] == "candidate" and "contiguous" in bad_layout["error"]
layout_contract["correctness"]["tensors"]["outputs"][0]["layout"] = "strided"
assert runner._run_correctness(laid_operator, FakeTorch, 1, 0, 0, layout_contract)["passed"] is True


def first_failure(operator):
    result = runner._run_correctness(operator, FakeTorch, len(operator.get_test_cases()), 1e-3, 1e-3, tensor_spec)
    assert result["passed"] is False
    return result["failure"]


for bad_input, fragment in [
    ({"a": Tensor("float32", 4, 64), "scale": 2.0}, "dtype float32, declared float16"),
    ({"a": Tensor("float16", 4, 32), "scale": 2.0}, "declared [" + "'M', 64]"),
    ({"scale": 2.0}, "declared input a is missing"),
]:
    failure = first_failure(tensor_operator([bad_input], honest.run))
    assert (failure["code"], failure["role"]) == ("OPERATOR_INPUT_CONTRACT_MISMATCH", "oracle"), failure
    assert fragment in failure["message"], failure


def mutating(inputs):
    inputs["meta"].append(2)
    return Tensor("float16", inputs["a"].shape[0], 8)


failure = first_failure(tensor_operator([dict(good_inputs[0], meta=[1])], mutating))
assert (failure["code"], failure["role"]) == ("OPERATOR_CORRECTNESS_MISMATCH", "candidate"), failure
assert failure["message"].startswith("input_mutated:"), failure
for wrong_output, fragment in [
    (lambda inputs: Tensor("float32", inputs["a"].shape[0], 8), "dtype float32, declared float16"),
    (lambda inputs: Tensor("float16", inputs["a"].shape[0] + 1, 8), "M=5, but M=4"),
    (lambda inputs: 1.0, "is float, declared tensor"),
]:
    failure = first_failure(tensor_operator(good_inputs, wrong_output))
    assert (failure["code"], failure["role"]) == ("OPERATOR_CORRECTNESS_MISMATCH", "candidate"), failure
    assert failure["message"].startswith("output_contract:") and fragment in failure["message"], failure
for malformed in [
    {"dtypeTolerance": {"float16": {"atol": -1, "rtol": 0}}},
    {"requireCosDiffBelow": 0},
    {"tensors": {"inputs": [{"name": "a", "dtype": "float16", "shape": [-1]}], "outputs": [{"name": "o", "dtype": "float16", "shape": []}]}},
    {"tensors": {"inputs": [], "outputs": [{"name": "o", "dtype": "float16", "shape": []}]}},
]:
    try:
        runner._validate_tensor_spec(malformed)
        raise AssertionError(f"malformed contract accepted: {malformed}")
    except ValueError:
        pass
# Benchmark profile inputs are held to the same declaration (an oracle contract error).
class TensorBench:
    @staticmethod
    def get_benchmark_inputs():
        return [{"name": "primary", "inputs": {"a": Tensor("float32", 4, 64), "scale": 1.0}}]


try:
    runner._named_benchmark_profiles(TensorBench, {"correctness": tensor_spec["correctness"],
                                                   "benchmark": {"requiredProfiles": ["primary"], "primaryProfile": "primary"}})
    raise AssertionError("a benchmark input contradicting the tensor declaration must be rejected")
except runner.BenchmarkShapeError as error:
    assert "benchmark profile primary" in str(error) and "dtype float32" in str(error), error


# An undeclared tolerance falls back to the frozen default rather than to "always settled".
assert runner._settle_measurements(settling(10.0, 10.199), None, 8)[1] is True


class SelfConsistentButWrongCandidate(GeneratedOperator):
    @staticmethod
    def run(inputs):
        return -1

    reference = run


caught = runner._run_correctness(SelfConsistentButWrongCandidate, FakeTorch, 4, 1e-3, 1e-3, test_spec, GeneratedOperator)
assert caught["passed"] is False
assert caught["failedCaseName"] == "minimal"

cache_context = {
    "profileId": "paged-mqa-logits-triton-v01",
    "testSpec": test_spec,
    "seed": 20260827,
    "oracleDigest": "a" * 64,
    "pythonVersion": "3.12.11",
    "torchVersion": "2.8.0+metax3.3.0.2",
    "deviceName": "MetaX C550",
}
cache_case = {"name": "mqa_s1-float32", "category": "fixed-profile"}
cache_key = runner._reference_cache_key(cache_case, {"value": 1}, FakeTorch, cache_context)
assert cache_key == runner._reference_cache_key(cache_case, {"value": 1}, FakeTorch, cache_context)
assert cache_key != runner._reference_cache_key(cache_case, {"value": 1}, FakeTorch, {**cache_context, "oracleDigest": "b" * 64})
assert cache_key != runner._reference_cache_key(cache_case, {"value": 1}, FakeTorch, {**cache_context, "deviceName": "MetaX C500"})

with tempfile.TemporaryDirectory() as temporary_directory:
    missing = runner._analysis_tool(
        "definitely-missing-analysis-tool",
        "OPERATOR_TEST_MISSING_TOOL_COMMAND",
        '"{tool}"',
        {},
        Path(temporary_directory) / "missing",
    )
    assert missing["status"] == "unavailable"
    assert missing["attempted"] is True

    os.environ["OPERATOR_TEST_FAILING_TOOL_COMMAND"] = f'"{sys.executable}" -c "import sys; sys.exit(7)"'
    failed = runner._analysis_tool(
        "definitely-missing-analysis-tool",
        "OPERATOR_TEST_FAILING_TOOL_COMMAND",
        '"{tool}"',
        {},
        Path(temporary_directory) / "failed",
    )
    assert failed["status"] == "failed"
    assert failed["exitCode"] == 7
    del os.environ["OPERATOR_TEST_FAILING_TOOL_COMMAND"]

with tempfile.TemporaryDirectory() as status_directory:
    directory = Path(status_directory)
    runner._write_runner_status(directory, 10, "before", "complete old record")
    target = directory / "runner-status.json"
    original = target.read_bytes()
    # Unclassified permission failures are not silently retried or swallowed.
    error = PermissionError("not a classified Windows sharing error")
    with patch.object(runner.os, "replace", side_effect=error) as replace, patch.object(runner.time, "sleep", side_effect=AssertionError("unexpected retry")):
        try:
            runner._write_runner_status(directory, 20, "after", "complete new record")
        except PermissionError as caught:
            assert caught is error
        else:
            raise AssertionError("Expected the original write error")
        assert replace.call_count == 1
    assert target.read_bytes() == original

    if os.name == "nt":
        import ctypes
        from ctypes import wintypes

        kernel = ctypes.WinDLL("kernel32", use_last_error=True)
        kernel.CreateFileW.argtypes = [wintypes.LPCWSTR, wintypes.DWORD, wintypes.DWORD, ctypes.c_void_p, wintypes.DWORD, wintypes.DWORD, wintypes.HANDLE]
        kernel.CreateFileW.restype = wintypes.HANDLE
        kernel.CloseHandle.argtypes = [wintypes.HANDLE]
        kernel.CloseHandle.restype = wintypes.BOOL

        def deny_replace():
            # Share reads/writes, but not deletion/replacement. No GPU/Agent.
            handle = kernel.CreateFileW(str(target), 0x80000000, 3, None, 3, 128, None)
            if handle == ctypes.c_void_p(-1).value:
                raise ctypes.WinError(ctypes.get_last_error())
            return handle

        handle = deny_replace()
        observed = []

        def release_later():
            try:
                time.sleep(0.12)
                observed.append(target.read_bytes())
            finally:
                kernel.CloseHandle(handle)

        thread = threading.Thread(target=release_later)
        thread.start()
        try:
            runner._write_runner_status(directory, 20, "after", "complete new record")
        finally:
            thread.join(timeout=5)
        assert not thread.is_alive()
        assert observed == [original], "the old complete JSON survives until replacement"
        assert json.loads(target.read_text(encoding="utf-8"))["progress"] == 20

        # A permanent lock must still fail within the bounded retry window.
        original = target.read_bytes()
        handle = deny_replace()
        started = time.monotonic()
        try:
            try:
                runner._write_runner_status(directory, 30, "blocked", "must not appear")
            except PermissionError as caught:
                assert caught.winerror in (5, 32, 33)
            else:
                raise AssertionError("A persistent sharing violation must fail closed")
        finally:
            kernel.CloseHandle(handle)
        assert 0.9 <= time.monotonic() - started < 5
        assert target.read_bytes() == original
        print("[local-c500-runner-contract] real Windows short/permanent locks and atomic status passed")

print("[local-c500-runner-contract] generated correctness, benchmark profiles and status failure boundaries passed")
