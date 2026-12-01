"""CPU integration fixtures only: no MCPTI library, GPU, model or child process.

Exercise the real MetaX runner, shared mean scheduler and private-result verifier.
Reuse the existing Event/native-loader doubles without running their test suite.
"""
import argparse
import copy
import importlib.util
import json
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("metax_runner_cpu_fixtures", Path(__file__).with_name("runner-test.py"))
fixtures = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixtures)
runner, base, ROOT = fixtures.runner, fixtures.base, fixtures.ROOT

TIMER = {"kind": "maca-mcpti-kernel-mean-v1", "validated": True,
         "statistic": "arithmetic-mean", "timeScope": "kernel-duration-sum-per-invocation",
         "reportedUnit": "us", "repeatsUnit": "count", "warmupUnit": "count",
         "testDouble": "CPU-only native activity fixture, not qualification"}


def activity_double(fail_at=None):
    """A native port double with exact integer inputs and bound inert raw files."""
    state = types.SimpleNamespace(batches=[], instances=[], inside=False, successful_calls=0)

    class NativeActivityError(RuntimeError):
        code = "METAX_C500_NATIVE_ACTIVITY_INVALID"
        details = {"fixture": True, "cause": "injected incomplete native activity"}

    class NativeTimer:
        def __init__(self, output):
            self.output = Path(output)
            self.output.mkdir(parents=True, exist_ok=True)
            state.instances.append(self)

        def begin(self, warmup, repeats):
            self.batch = {"ordinal": len(state.batches) + 1, "warmup": warmup,
                          "repeats": repeats, "attempts": 0, "calls": 0, "finished": False}
            state.batches.append(self.batch)

        def invoke(self, function):
            self.batch["attempts"] += 1
            if fail_at == (self.batch["ordinal"], self.batch["attempts"]):
                raise NativeActivityError("CPU fixture: native activity became incomplete")
            state.inside = True
            try:
                result = function()
                self.batch["calls"] += 1
                state.successful_calls += 1
                return result
            finally:
                state.inside = False

        def finish(self):
            warmup, repeats = self.batch["warmup"], self.batch["repeats"]
            assert self.batch["calls"] == warmup + repeats
            assert repeats == 200
            # A/B both average exactly 2001 ns; medians move by ~50%. Thus an
            # Event or median-based scheduler cannot accidentally satisfy this test.
            integer_sums = ([1001] * 150 + [5001] * 50 if (self.batch["ordinal"] - 1) // 2 % 2 == 0
                            else [1501] * 150 + [3501] * 50)
            values = [value / 1000 for value in integer_sums]
            raw = self.output / f"cpu-batch-{self.batch['ordinal']:02d}.jsonl"
            raw.write_text(json.dumps({"fixture": True, "notMCPTI": True, "integerSumsNs": integer_sums}) + "\n",
                           encoding="utf-8")
            artifacts = {}
            for field, suffix in (("artifact", ""), ("setupArtifact", "-setup"),
                                  ("callBindingArtifact", "-binding")):
                path = raw if not suffix else self.output / f"cpu-batch-{self.batch['ordinal']:02d}{suffix}.jsonl"
                if suffix:
                    path.write_text(json.dumps({"fixture": True, "kind": field, "calls": self.batch["calls"]}) + "\n",
                                    encoding="utf-8")
                artifacts[field] = {"path": f"native-activity/{path.name}", "sha256": runner._sha(path),
                                    "bytes": path.stat().st_size}
            self.batch["finished"] = True
            return {"valueUs": sum(integer_sums) / repeats / 1000, "p50Us": values[99],
                    "p95Us": values[189], "minUs": min(values), "maxUs": max(values),
                    "samples": repeats, "warmup": warmup, "measurement": dict(runner.NATIVE_MEASUREMENT),
                    "timing": dict(TIMER), "integerSampleSumsNs": [str(value) for value in integer_sums],
                    "valuesUs": values,
                    "activityEvidence": {"fixture": True, "measuredTotalKernelNs": str(sum(integer_sums)),
                        "complete": True, "reasons": [], "warmup": warmup, "samples": repeats,
                        "callCount": self.batch["calls"], **artifacts}}

    return types.SimpleNamespace(NativeTimer=NativeTimer, NativeActivityError=NativeActivityError,
                                 probe_identity=lambda: dict(TIMER)), state


class NativeMeanIntegrationTests(unittest.TestCase):
    setUp = fixtures.RunnerTests.setUp
    task_fixture = fixtures.RunnerTests.task_fixture

    def fixture(self, directory):
        candidate = "import torch\ndef run(x):\n torch.candidate_calls += 1\n return x['x'] + 1\n"
        root, env, args, task = fixtures.RawSampleEvidenceTests.full_fixture(self, directory, candidate)
        oracle = task["payload"]["oracleRunPy"].replace("def run(x): return x['x'] + 1",
            "def run(x):\n torch.oracle_calls += 1\n return x['x'] + 1").replace("'large'", "'primary'")
        task["payload"]["oracleRunPy"] = oracle
        task["metric"] = "kernel_sum_mean_us"
        task["matrix"]["testSpec"]["benchmark"].update(
            requiredProfiles=["primary", "small", "boundary"], primaryProfile="primary",
            measurement=dict(runner.NATIVE_MEASUREMENT))
        (root / "oracle.py").write_bytes(oracle.encode("utf-8"))
        (root / "task.json").write_text(json.dumps(task), encoding="utf-8")
        env.update(OPERATOR_METAX_C500_TIMER="mcpti-kernel-mean-v1",
                   OPERATOR_LOCAL_C500_REFERENCE_CACHE_DIR="", OPERATOR_TEST_PRETEST="off")
        torch = fixtures.torch_double()
        torch.cuda.elapsed = .019  # 19 us Event, distinct from kernel median/mean.
        torch.candidate_calls = torch.oracle_calls = 0
        return root, env, args, task, torch

    def coordinated(self, directory, *, fail_at=None, released=True, mutate=None):
        root, env, args, task, torch = self.fixture(directory)
        activity, state = activity_double(fail_at)
        seen, diagnostic_calls = [], []

        def execute(argv, cwd, stdout, stderr, timeout):
            self.assertIn("measurement", argv)
            self.assertGreater(timeout, 0)
            private = Path(argv[argv.index("--result-json") + 1])
            child_args = argparse.Namespace(**{**vars(args), "result_json": str(private)})
            with patch.dict(sys.modules, {"torch": torch}):
                code = runner.run_task(child_args, probe=lambda *a, **kw: {
                    **fixtures.probe(torch), "testDouble": True}, collect_diagnostics=False)
            observed = json.loads(private.read_text(encoding="utf-8"))
            seen.append(copy.deepcopy(observed))
            if mutate:
                mutate(observed, private)
                base._write_json_atomic(private, observed)
            return {"exitCode": code, "timedOut": False,
                    "resourceRelease": {"confirmed": released, "testDouble": True}}

        class Collector:
            def __init__(collector, *args):
                self.assertTrue(seen and released, "diagnostics preceded original release")
            def collect(collector, kind):
                diagnostic_calls.append(kind)
                return {"status": "not_requested", "source": "unavailable", "real": False,
                        "simulated": False, "attempted": False, "code": "CPU fixture"}

        with patch.dict(fixtures.os.environ, env), patch.dict(sys.modules, {"torch": None}), \
             patch.object(runner, "_ACTIVITY_MODULE", activity):
            code = runner.run_coordinated(args, execute=execute, collector_type=Collector)
        public = json.loads((root / "result.json").read_text(encoding="utf-8"))
        return code, public, seen[0], state, torch, task, root, diagnostic_calls

    def test_real_producer_three_profiles_mean_and_private_integer_reconstruction(self):
        with tempfile.TemporaryDirectory(dir=ROOT / "tools/metax-c500") as directory:
            code, public, private, state, torch, task, root, diagnostics = self.coordinated(directory)
            self.assertEqual(code, 0, public.get("error"))
            self.assertEqual(public["correctness"]["passedCases"], 24)
            self.assertEqual([row["profile"] for row in public["benchmark"]], ["primary", "small", "boundary"])
            self.assertEqual(len(state.instances), 1)
            self.assertEqual(len(state.batches), 12)
            self.assertEqual(state.successful_calls, 12 * (50 + 200))
            self.assertTrue(all((batch["warmup"], batch["repeats"], batch["calls"], batch["finished"])
                                == (50, 200, 250, True) for batch in state.batches))
            self.assertEqual((torch.candidate_calls, torch.oracle_calls), (24 + 1500, 24 + 1500))
            self.assertFalse(public["publishable"])
            self.assertFalse(public["environment"]["liveHardware"])
            self.assertEqual(diagnostics, ["tracer", "profiler"])
            self.assertTrue(public["measurementProcess"]["resourceRelease"]["confirmed"])
            self.assertEqual(public["measurementSamples"]["sampleCount"], 2400)
            self.assertNotIn("batches", public["measurementSamples"])
            raw = private["measurementSamples"]
            self.assertEqual(raw["schemaVersion"], "operator-studio.measurement-samples/v2")
            for row in public["benchmark"]:
                self.assertEqual(row["value"], 2.001)
                self.assertEqual(row["referenceValue"], 2.001)
                self.assertEqual(row["speedup"], 1.)
                self.assertTrue(row["comparisonUsable"])
                self.assertEqual(row["settlements"], 2)
                self.assertNotEqual(row["p50"], row["value"])
                self.assertEqual(row["eventObservation"]["p50Us"], 19.)
                evidence = row["measurementEvidence"]
                self.assertEqual(evidence["schemaVersion"], "operator-studio.measurement-evidence/v2")
                self.assertEqual([entry["valueUs"] for entry in evidence["pairing"]["sequence"]], [2.001] * 4)
                self.assertTrue(all("p50Us" not in entry for entry in evidence["pairing"]["sequence"]))
                self.assertNotEqual(evidence["settlements"][0]["p50Us"], evidence["settlements"][1]["p50Us"])
            for batch in raw["batches"]:
                integers = batch["integerSampleSumsNs"]
                self.assertTrue(all(isinstance(value, str) for value in integers))
                self.assertEqual(sum(map(int, integers)), 400200)
                self.assertEqual(batch["summary"]["valueUs"], sum(map(int, integers)) / 200 / 1000)
                self.assertEqual(batch["valuesUs"], [int(value) / 1000 for value in integers])
                self.assertEqual(batch["eventValuesUs"], [19.] * 200)
            # Mutate each independent channel of the real private artifact. The
            # verifier must reject it; no extra device/fixture executions needed.
            path = root / "measurement-phase/result.json"
            for field in ("integer", "value", "event", "host", "raw_sha", "mean"):
                with self.subTest(corruption=field):
                    altered = copy.deepcopy(raw)
                    batch = altered["batches"][0]
                    if field == "integer": batch["integerSampleSumsNs"][0] = "1002"
                    elif field == "value": batch["valuesUs"][0] = 99.
                    elif field == "event": batch["eventValuesUs"][0] = 99.
                    elif field == "host": batch["hostSubmissionValuesUs"][0] = -1.
                    elif field == "raw_sha": batch["summary"]["activityEvidence"]["artifact"]["sha256"] = "sha256:" + "0" * 64
                    else: batch["summary"]["valueUs"] = batch["summary"]["p50Us"]
                    with self.assertRaises(runner.C500Error) as failure:
                        runner._measurement_sample_summary(altered, private, task, private["measurementBinding"], path)
                    self.assertEqual(failure.exception.record["code"], "METAX_C500_SAMPLE_EVIDENCE_INVALID")

    def test_coordinator_refuses_changed_raw_file_even_after_child_success(self):
        def corrupt(observed, path):
            artifact = observed["measurementSamples"]["batches"][0]["summary"]["activityEvidence"]["artifact"]
            (path.parent / artifact["path"]).write_bytes(b"CPU fixture: changed after producer success\n")
        with tempfile.TemporaryDirectory(dir=ROOT / "tools/metax-c500") as directory:
            code, public, private, _, _, _, _, diagnostics = self.coordinated(directory, mutate=corrupt)
            self.assertEqual(private["status"], "completed")
            self.assertEqual(code, 1)
            self.assertEqual(public["error"]["code"], "METAX_C500_SAMPLE_EVIDENCE_INVALID")
            self.assertEqual(public["benchmark"], [])
            self.assertEqual(diagnostics, [])

    def test_native_failure_keeps_partial_and_original_release_barrier(self):
        for batch, released in ((2, True), (3, True), (2, False)):
            with self.subTest(batch=batch, released=released), \
                 tempfile.TemporaryDirectory(dir=ROOT / "tools/metax-c500") as directory:
                code, public, private, state, _, _, root, diagnostics = self.coordinated(
                    directory, fail_at=(batch, 53), released=released)
                self.assertEqual(code, 1)
                self.assertEqual(public["benchmark"], [])
                self.assertEqual(public["correctness"]["passedCases"], 24)
                self.assertEqual(diagnostics, [])
                self.assertEqual(len(state.batches), batch, "failure retried or fell back to Event")
                raw = private["measurementSamples"]
                self.assertEqual(raw["status"], "partial")
                self.assertEqual(len(raw["batches"]), batch)
                self.assertEqual(raw["batches"][-1]["status"], "partial")
                self.assertEqual(raw["batches"][-1]["eventValuesUs"], [19.] * 2)
                self.assertEqual(raw["batches"][-1]["valuesUs"], [], "incomplete native data invented a score")
                self.assertNotIn("summary", raw["batches"][-1])
                self.assertEqual(private["error"]["code"], "METAX_C500_NATIVE_ACTIVITY_INVALID")
                execution = json.loads((root / "measurement-phase/execution.json").read_text(encoding="utf-8"))
                self.assertIs(execution["resourceRelease"]["confirmed"], released)
                if released:
                    self.assertEqual(public["error"], private["error"])
                    self.assertEqual(public["measurementSamples"]["status"], "partial")
                else:
                    self.assertEqual(public["error"]["code"], "METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED")
                    self.assertEqual(public["error"]["details"]["originalFailure"], private["error"])
                    self.assertEqual(public["measurementSamples"]["status"], "unvalidated")
                    self.assertIsNone(public["measurementSamples"]["sampleCount"])

    def test_metric_timer_conflict_rejected_before_source_import(self):
        for conflict in ("old_metric", "event_flag", "missing_descriptor"):
            with self.subTest(conflict=conflict), tempfile.TemporaryDirectory(dir=ROOT / "tools/metax-c500") as directory:
                root, env, args, task, _ = self.fixture(directory)
                if conflict == "old_metric": task["metric"] = "latency p50"
                elif conflict == "event_flag": env["OPERATOR_METAX_C500_TIMER"] = ""
                else: task["matrix"]["testSpec"]["benchmark"].pop("measurement")
                (root / "task.json").write_text(json.dumps(task), encoding="utf-8")
                with patch.dict(fixtures.os.environ, env), patch.dict(sys.modules, {"torch": None}), \
                     patch.object(runner, "load_operator", side_effect=AssertionError("must not import source")) as load:
                    code = runner.run_task(args, probe=lambda *a, **kw: self.fail("must not probe"), collect_diagnostics=False)
                result = json.loads((root / "result.json").read_text(encoding="utf-8"))
                self.assertEqual(code, 1)
                self.assertEqual(result["error"]["code"], "METAX_C500_MEASUREMENT_CONTRACT_CONFLICT")
                self.assertEqual(load.call_count, 0)
                self.assertEqual(result["correctness"]["status"], "not_run")

    def test_captured_native_callable_keeps_activity_and_loader_timing_scope(self):
        with tempfile.TemporaryDirectory(dir=ROOT / "tools/metax-c500") as directory:
            root = Path(directory)
            artifact = root / "fixture.so"
            artifact.write_bytes(b"inert CPU loader fixture")
            extension = types.ModuleType("torch.utils.cpp_extension")
            loads = []
            extension.load = lambda **kwargs: loads.append(kwargs) or types.SimpleNamespace(__file__=str(artifact))
            utility = types.ModuleType("torch.utils"); utility.cpp_extension = extension
            torch = types.ModuleType("torch"); torch.utils = utility
            torch.cuda = fixtures.NativeTimingBoundaryTests.BoundaryCuda()
            torch.cuda.elapsed = .019
            torch.Tensor = fixtures.DeviceTensorDouble
            source = ("from torch.utils.cpp_extension import load\nloaded = False\n"
                "def run(inputs):\n global loaded\n if not loaded:\n  load(name='CPU-only')\n  loaded = True\n"
                " record_boundary()\n return inputs['gpu']\n")
            (root / "run.py").write_text(source, encoding="utf-8")
            activity, state = activity_double()
            records, boundaries = [], []
            with patch.dict(sys.modules, {"torch": torch, "torch.utils": utility,
                                         "torch.utils.cpp_extension": extension}), \
                 patch.object(runner, "_ACTIVITY_MODULE", activity):
                observer = runner.NativeLoadObserver(root, True)
                observer.install()
                try:
                    module = runner.load_operator(root / "run.py", root, observer=observer)
                    module.record_boundary = lambda: boundaries.append(
                        (state.inside, observer.active, observer.measuring, torch.cuda.inside_event))
                    module.run = lambda _: self.fail("timed path bypassed original host-captured callable")
                    stats = runner.benchmark_one(module, torch, {"gpu": fixtures.DeviceTensorDouble()},
                        50, 200, max_settlements=1, sample_sink=records.append,
                        activity=activity.NativeTimer(root / "native-activity"))
                    self.assertEqual(boundaries, [(True, True, False, False)] * 50 +
                                     [(True, False, True, True)] * 200)
                    self.assertEqual(len(loads), 1)
                    self.assertTrue(observer.receipt()["satisfied"])
                    self.assertEqual(stats["valueUs"], 2.001)
                    self.assertEqual(stats["p50Us"], 1.001)
                    self.assertEqual(records[0]["summary"], stats["measurementEvidence"]["settlements"][0])
                    self.assertFalse(observer.active)
                    self.assertFalse(observer.measuring)
                finally:
                    observer.close()


if __name__ == "__main__":
    unittest.main()
