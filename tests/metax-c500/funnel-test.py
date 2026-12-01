"""CPU-only funnel entry tests. Device/probe ports are explicit doubles."""
import argparse
import datetime
import importlib.util
import json
import os
import sys
import tempfile
import types
import unittest
from pathlib import Path
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("c500_funnel_fixtures", Path(__file__).with_name("runner-test.py"))
fixtures = importlib.util.module_from_spec(spec)
spec.loader.exec_module(fixtures)
runner, base = fixtures.runner, fixtures.base


class FunnelTests(unittest.TestCase):
    setUp = fixtures.RunnerTests.setUp
    task_fixture = fixtures.RunnerTests.task_fixture

    def fixture(self, directory, *, profiles=None, purpose="candidate", candidate=None):
        candidate = candidate or "import funnel_observed\ndef run(x):\n funnel_observed.calls.append(x['x'])\n return x['x'] + 1\n"
        root, env, args = self.task_fixture(directory, candidate)
        task = json.loads((root / "task.json").read_text("utf-8"))
        task.update(taskId="CPU-funnel-task", deadlineAt=(datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=5)).isoformat())
        task["payload"]["purpose"] = purpose
        oracle = task["payload"]["oracleRunPy"].replace("'x': 1,", "'x': 1001,").replace("'x': 2,", "'x': 1002,")
        task["payload"]["oracleRunPy"] = oracle
        (root / "oracle.py").write_bytes(oracle.encode("utf-8"))
        task["matrix"].update(warmup=2, repeats=4, settleTolerance=.02, maxSettlements=8)
        task["matrix"]["testSpec"]["correctness"]["prefix"] = ["c0", "c2"]
        task["matrix"]["testSpec"]["funnel"] = {
            "schemaVersion": base.FUNNEL_SCHEMA,
            "lightPerformance": {"profiles": profiles or ["large"], "warmup": 0,
                                 "repeats": 2, "maxCandidateOverReference": 1.5}}
        (root / "task.json").write_text(json.dumps(task), encoding="utf-8")
        env["OPERATOR_METAX_C500_TIMER"] = ""
        return root, env, args, task

    def run_private(self, root, env, args, candidate_times=(.004, .004), *, path=None, clock=None):
        private = path or root / "measurement-phase" / "result.json"
        private.parent.mkdir(exist_ok=True)
        runtime = fixtures.torch_double()
        observed = types.SimpleNamespace(calls=[], samples=[], clock=clock)
        original = runner.benchmark_one
        counts = {}
        def sample(module, torch, inputs, warmup, repeats, **options):
            role = module._operator_studio_role
            key = (inputs["x"], role, repeats)
            ordinal = counts.get(key, 0)
            counts[key] = ordinal + 1
            values = candidate_times.get(inputs["x"], (.004, .004)) if isinstance(candidate_times, dict) else candidate_times
            torch.cuda.elapsed = values[min(ordinal, len(values) - 1)] if role == "candidate" else .002
            observed.samples.append((inputs["x"], role, warmup, repeats))
            if clock is not None:
                clock[0] += .5
            return original(module, torch, inputs, warmup, repeats, **options)
        private_args = argparse.Namespace(**{**vars(args), "result_json": str(private)})
        with patch.dict(os.environ, env), patch.dict(sys.modules, {"torch": runtime, "funnel_observed": observed}), \
                patch.object(runner, "benchmark_one", sample):
            status = runner.run_task(private_args, probe=lambda *a, **kw: {**fixtures.probe(runtime), "testDouble": True}, collect_diagnostics=False)
        return status, json.loads(private.read_text("utf-8")), observed

    def test_reject_keeps_partial_prefix_and_separate_samples(self):
        with tempfile.TemporaryDirectory(dir=ROOT / "tools/metax-c500") as directory:
            root, env, args, task = self.fixture(directory)
            status, result, observed = self.run_private(root, env, args)
            self.assertEqual(status, 0, result)
            self.assertEqual(result["status"], "screened_out")
            self.assertEqual([x for x in observed.calls if x < 1000], [0, 2])
            self.assertEqual(result["correctness"]["status"], "partial")
            self.assertFalse(result["correctness"]["passed"])
            self.assertIsNone(result["correctness"]["failure"])
            self.assertEqual(result["correctness"]["coverage"]["skippedCases"], 22)
            self.assertEqual(result["benchmark"], [])
            self.assertFalse(result["publishable"])
            self.assertNotIn("experienceEvidence", result)
            self.assertEqual(result["measurementSamples"]["status"], "not_run")
            self.assertEqual(result["screeningSamples"]["status"], "complete")
            self.assertEqual(len(result["screeningSamples"]["batches"]), 4)
            self.assertEqual([x["role"] for x in result["screeningSamples"]["batches"]], ["reference", "candidate", "candidate", "reference"])
            self.assertTrue(all(x[2:] == (0, 2) for x in observed.samples))

    def test_stage_wall_times_follow_actual_work_and_omit_unexecuted_stages(self):
        candidate = ("import funnel_observed\ndef run(x):\n"
                     " funnel_observed.calls.append(x['x'])\n"
                     " if x['x'] < 1000: funnel_observed.clock[0] += .1\n"
                     " return x['x'] + 1\n")
        for screen_out in (True, False):
            with self.subTest(screen_out=screen_out), tempfile.TemporaryDirectory(dir=ROOT / "tools/metax-c500") as directory:
                root, env, args, task = self.fixture(directory, candidate=candidate)
                clock = [0.0]
                with patch.object(base.time, "perf_counter", lambda: clock[0]):
                    status, result, observed = self.run_private(root, env, args,
                        (.004, .004) if screen_out else (.002, .002), clock=clock)
                self.assertEqual(status, 0, result)
                funnel = result["funnel"]
                self.assertEqual(funnel["quickCorrectness"]["durationMs"], 200)
                self.assertEqual(funnel["lightPerformance"]["durationMs"], 2000)
                self.assertEqual(funnel["lightPerformance"]["profiles"][0]["durationMs"], 2000)
                if screen_out:
                    self.assertNotIn("remainingCorrectness", funnel)
                    self.assertNotIn("fullBenchmark", funnel)
                    self.assertEqual(result["benchmark"], [])
                else:
                    self.assertEqual(funnel["remainingCorrectness"]["durationMs"], 2200)
                    self.assertEqual(result["correctness"]["durationMs"], 2400)
                    self.assertEqual(funnel["fullBenchmark"]["durationMs"], 4000)
                    persisted = json.loads((root / "benchmark.json").read_text("utf-8"))
                    self.assertEqual(persisted["funnel"], funnel)

    def test_promoted_runs_every_case_once_and_original_full_recipe(self):
        for timings in ((.002, .002), (.004, .006)):
            with self.subTest(timings=timings), tempfile.TemporaryDirectory(dir=ROOT / "tools/metax-c500") as directory:
                root, env, args, task = self.fixture(directory)
                status, result, observed = self.run_private(root, env, args, timings)
                self.assertEqual(status, 0, result)
                self.assertEqual(result["status"], "completed")
                self.assertEqual(result["funnel"]["decision"], "promoted")
                cases = [x for x in observed.calls if x < 1000]
                self.assertEqual(cases[:2], [0, 2])
                self.assertEqual(sorted(cases), list(range(24)))
                self.assertEqual(len(cases), 24)
                self.assertTrue(result["correctness"]["coverage"]["complete"])
                self.assertEqual([x["profile"] for x in result["benchmark"]], ["large", "small"])
                self.assertTrue(all(x["warmup"] == 2 and x["repeats"] == 4 for x in result["measurementSamples"]["batches"]))
                self.assertTrue(all(x["warmup"] == 0 and x["repeats"] == 2 for x in result["screeningSamples"]["batches"]))

    def test_every_selected_profile_must_fail_screen(self):
        with tempfile.TemporaryDirectory(dir=ROOT / "tools/metax-c500") as directory:
            root, env, args, task = self.fixture(directory, profiles=["small", "large"])
            status, result, observed = self.run_private(root, env, args, {1001: (.004, .004), 1002: (.002, .002)})
            self.assertEqual(status, 0, result)
            self.assertEqual(result["status"], "completed")
            self.assertEqual([row["profile"] for row in result["funnel"]["lightPerformance"]["profiles"]], ["small", "large"])
            self.assertEqual([row["overThreshold"] for row in result["funnel"]["lightPerformance"]["profiles"]], [False, True])

    def test_baseline_and_absent_funnel_keep_full_path(self):
        for absent in (False, True):
            with self.subTest(absent=absent), tempfile.TemporaryDirectory(dir=ROOT / "tools/metax-c500") as directory:
                root, env, args, task = self.fixture(directory, purpose="candidate" if absent else "baseline")
                if absent:
                    del task["matrix"]["testSpec"]["funnel"]
                    (root / "task.json").write_text(json.dumps(task), encoding="utf-8")
                status, result, observed = self.run_private(root, env, args)
                self.assertEqual(status, 0, result)
                self.assertEqual(result["status"], "completed")
                self.assertNotIn("funnel", result)
                self.assertNotIn("screeningSamples", result)
                self.assertEqual(len([x for x in observed.calls if x < 1000]), 24)

    def test_bad_prefix_and_nonpositive_timer_keep_typed_failures(self):
        with tempfile.TemporaryDirectory(dir=ROOT / "tools/metax-c500") as directory:
            root, env, args, task = self.fixture(directory, candidate="def run(x): return x['x'] + 99\n")
            status, result, observed = self.run_private(root, env, args)
            self.assertEqual(status, 1)
            self.assertEqual(result["error"]["code"], "OPERATOR_CORRECTNESS_MISMATCH")
            self.assertEqual(result["correctness"]["executedCases"], 1)
            self.assertEqual(observed.samples, [])
        with tempfile.TemporaryDirectory(dir=ROOT / "tools/metax-c500") as directory:
            root, env, args, task = self.fixture(directory)
            status, result, observed = self.run_private(root, env, args, (0, 0))
            self.assertEqual(status, 1)
            self.assertEqual(result["error"]["code"], "METAX_C500_TIMING_INVALID")
            self.assertEqual(result["correctness"]["status"], "partial")
            self.assertEqual(result["correctness"]["passedCases"], 2)
            self.assertEqual(result["funnel"]["decision"], "invalid")
            self.assertNotIn("lightPerformance", result["funnel"])
            self.assertNotIn("remainingCorrectness", result["funnel"])
            self.assertNotIn("fullBenchmark", result["funnel"])
            self.assertEqual(result["measurementSamples"]["status"], "not_run")
            self.assertEqual(result["screeningSamples"]["status"], "partial")

    def test_recipe_missing_prefix_or_overlarge_counts_cannot_run(self):
        for mutation in ("prefix", "counts"):
            with self.subTest(mutation=mutation), tempfile.TemporaryDirectory(dir=ROOT / "tools/metax-c500") as directory:
                root, env, args, task = self.fixture(directory)
                if mutation == "prefix":
                    task["matrix"]["testSpec"]["correctness"]["prefix"] = []
                else:
                    task["matrix"]["testSpec"]["funnel"]["lightPerformance"]["repeats"] = 5
                (root / "task.json").write_text(json.dumps(task), encoding="utf-8")
                status, result, observed = self.run_private(root, env, args)
                self.assertEqual(status, 1)
                self.assertEqual(result["error"]["code"], "OPERATOR_MATRIX_INVALID")
                self.assertEqual(observed.calls, [])

    def test_coordinator_requires_release_and_retains_public_screen_evidence(self):
        for released in (True, False):
            with self.subTest(released=released), tempfile.TemporaryDirectory(dir=ROOT / "tools/metax-c500") as directory:
                root, env, args, task = self.fixture(directory)
                def execute(argv, cwd, stdout, stderr, timeout):
                    path = Path(argv[argv.index("--result-json") + 1])
                    code, _, _ = self.run_private(root, env, args, path=path)
                    return {"exitCode": code, "timedOut": False, "resourceRelease": {"confirmed": released, "pid": 101, "startTicks": 202}}
                with patch.dict(os.environ, env):
                    status = runner.run_coordinated(args, execute=execute, collector_type=lambda *a, **kw: self.fail("screening must not start diagnostics"))
                result = json.loads((root / "result.json").read_text("utf-8"))
                self.assertEqual(status, 0 if released else 1, result)
                self.assertEqual(result["status"], "screened_out" if released else "failed")
                if released:
                    self.assertEqual(result["screeningSamples"]["batchCount"], 4)
                    self.assertEqual(result["screeningSamples"]["sampleCount"], 8)
                    self.assertNotIn("batches", result["screeningSamples"])
                    self.assertEqual(result["measurementProcess"]["resourceRelease"]["startTicks"], 202)
                else:
                    self.assertEqual(result["error"]["code"], "METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED")

    def test_coordinator_refuses_changed_ratio_or_missing_screen_samples(self):
        for tamper in ("ratio", "samples"):
            with self.subTest(tamper=tamper), tempfile.TemporaryDirectory(dir=ROOT / "tools/metax-c500") as directory:
                root, env, args, task = self.fixture(directory)
                def execute(argv, cwd, stdout, stderr, timeout):
                    path = Path(argv[argv.index("--result-json") + 1])
                    code, result, _ = self.run_private(root, env, args, path=path)
                    self.assertEqual(code, 0, result)
                    if tamper == "ratio":
                        result["funnel"]["lightPerformance"]["profiles"][0]["candidateOverReference"][0] = 8
                    else:
                        result.pop("screeningSamples")
                    path.write_text(json.dumps(result), encoding="utf-8")
                    return {"exitCode": code, "timedOut": False, "resourceRelease": {"confirmed": True}}
                with patch.dict(os.environ, env):
                    status = runner.run_coordinated(args, execute=execute)
                result = json.loads((root / "result.json").read_text("utf-8"))
                self.assertEqual(status, 1)
                self.assertEqual(result["status"], "failed")
                self.assertEqual(result["benchmark"], [])

    def test_native_funnel_uses_kernel_mean_and_keeps_incomplete_activity_invalid(self):
        native_spec = importlib.util.spec_from_file_location("c500_funnel_native_fixtures", Path(__file__).with_name("native-mean-runner-test.py"))
        native_fixtures = importlib.util.module_from_spec(native_spec)
        native_spec.loader.exec_module(native_fixtures)
        for fail_at in (None, (2, 1)):
            with self.subTest(fail_at=fail_at), tempfile.TemporaryDirectory(dir=ROOT / "tools/metax-c500") as directory:
                root, env, args, task = self.fixture(directory)
                task["metric"] = "kernel_sum_mean_us"
                task["matrix"].update(warmup=50, repeats=200)
                task["matrix"]["testSpec"]["benchmark"]["measurement"] = dict(runner.NATIVE_MEASUREMENT)
                task["matrix"]["testSpec"]["funnel"]["lightPerformance"]["repeats"] = 200
                (root / "task.json").write_text(json.dumps(task), encoding="utf-8")
                env["OPERATOR_METAX_C500_TIMER"] = "mcpti-kernel-mean-v1"
                activity, activity_state = native_fixtures.activity_double(fail_at)
                with patch.object(runner, "_ACTIVITY_MODULE", activity):
                    status, result, observed = self.run_private(root, env, args)
                if fail_at:
                    self.assertEqual(status, 1, result)
                    self.assertEqual(result["error"]["code"], "METAX_C500_NATIVE_ACTIVITY_INVALID")
                    self.assertEqual(result["correctness"]["passedCases"], 2)
                    self.assertEqual(result["funnel"]["decision"], "invalid")
                    self.assertEqual(result["measurementSamples"]["batches"], [])
                else:
                    self.assertEqual(status, 0, result)
                    self.assertEqual(result["status"], "completed")
                    # Event says 2x slower, native means are equal. Only native
                    # means may decide promotion when the protected timer is native.
                    self.assertEqual(result["funnel"]["lightPerformance"]["profiles"][0]["candidateOverReference"], [1, 1])
                    self.assertEqual(len(activity_state.instances), 1)
                    self.assertEqual(len(result["screeningSamples"]["batches"]), 4)
                    self.assertEqual(len(result["measurementSamples"]["batches"]), 8)
                    self.assertTrue(all(row["warmup"] == 0 for row in result["screeningSamples"]["batches"]))
                    self.assertTrue(all(row["warmup"] == 50 for row in result["measurementSamples"]["batches"]))


if __name__ == "__main__":
    unittest.main()
