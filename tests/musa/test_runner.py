"""Hardware-free checks of the actual MUSA wrapper and frozen runner ABI."""

from contextlib import redirect_stdout
import importlib.util
import io
import json
import os
from pathlib import Path
import tempfile
from types import SimpleNamespace
import unittest
from unittest.mock import patch


ROOT = Path(__file__).resolve().parents[2]
SPEC = importlib.util.spec_from_file_location("acagemm_musa_runner", ROOT / "tools/musa/runner.py")
runner = importlib.util.module_from_spec(SPEC)
SPEC.loader.exec_module(runner)


class VersionsAndTimer(unittest.TestCase):
    @patch.object(runner.shutil, "which", side_effect=lambda command: command)
    @patch.object(runner.subprocess, "run")
    def test_sdk_and_driver_are_independent(self, command, _which):
        reports = {
            "mthreads-gmi": "mthreads-gmi:2.3.2       Driver Version:3.3.5-server",
            "musa_version_query": 'musa_toolkits:\n{\n  "version": "4.3.5",\n  "git branch": "release"\n}',
        }
        command.side_effect = lambda argv, **_: SimpleNamespace(stdout=reports[argv[0]])
        torch = SimpleNamespace(__version__="2.9.0", version=SimpleNamespace(musa="4.3.0"))
        observed = runner.runtime_versions(torch, SimpleNamespace(__version__="2.9.0"))
        self.assertEqual(observed["musa"], "4.3.5")
        self.assertEqual(observed["driver"], "3.3.5-server")

    @patch.dict(os.environ, {"OPERATOR_HARDWARE_DISABLED": "1"})
    def test_failed_preflight_is_nonzero_and_not_live(self):
        stdout = io.StringIO()
        with redirect_stdout(stdout):
            self.assertEqual(runner.preflight(), 1)
        report = json.loads(stdout.getvalue())
        self.assertEqual(report["error"]["code"], "MUSA_HARDWARE_DISABLED")
        self.assertEqual(report["status"], "blocked")
        self.assertFalse(report["liveHardware"])
        self.assertFalse(report["publishable"])

    def test_event_timing_never_substitutes_host_elapsed_time(self):
        for invalid in (0, float("nan"), float("inf")):
            with self.subTest(event_ms=invalid), self.assertRaises(runner.MusaError):
                runner.elapsed_us(SimpleNamespace(elapsed_time=lambda _: invalid),
                                  SimpleNamespace(synchronize=lambda: None))

    def test_pins_require_all_exact_version_fields(self):
        with patch.dict(os.environ, {"OPERATOR_MUSA_VERSIONS_JSON": '{"musa":"4.3.5"}'}):
            with self.assertRaisesRegex(runner.MusaError, "Pin python"):
                runner.version_policy()


class FixtureEvent:
    def __init__(self, *, enable_timing):
        assert enable_timing
        self.stream = None
        self.done = False

    def record(self, stream):
        self.stream = stream
        self.done = False

    def synchronize(self):
        assert self.stream is not None
        self.done = True

    def elapsed_time(self, end):
        assert end.stream is self.stream and end.done
        return 0.05


class FixtureMusa:
    def __init__(self):
        self.stream = object()

    def current_stream(self, _device):
        return self.stream

    def synchronize(self, _device):
        pass

    Event = FixtureEvent


ORACLE = """import torch

def cases(name):
    return {"name": name, "category": "representative", "inputs": {"x": torch.ones(8)}}

def get_test_cases():
    return [cases("fixed")]

def get_benchmark_inputs():
    return [cases("primary")]

def reference(inputs):
    return inputs["x"] + 1

def run(inputs):
    return inputs["x"] + 1
"""

GOOD = 'def run(inputs):\n    return inputs["x"] + 1\n'
WRONG = 'def run(inputs):\n    return inputs["x"] + 2\n'


class FrozenExecution(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import torch
        selected = torch.device("privateuseone", 0)
        original_to = torch.Tensor.to

        class FixtureTensor(torch.Tensor):
            @property
            def device(self):
                return selected

            def cpu(self):
                return self.as_subclass(torch.Tensor)

        def transfer(tensor, *args, **kwargs):
            if kwargs.get("device") == selected:
                return tensor.as_subclass(FixtureTensor)
            return original_to(tensor, *args, **kwargs)

        cls.transfer = staticmethod(transfer)
        cls.fixture = SimpleNamespace(torch=torch, device=selected, musa=FixtureMusa(), live=False, probe={
            "vendor": "moore-threads", "deviceName": "MTT S4000", "deviceIndex": 0,
            "driverVersion": "fixture", "timer": "musa-event",
        })

    def execute(self, candidate_code, *, oracle_code=ORACLE, mutate=None):
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            candidate, oracle, result_path = (root / name for name in ("run.py", "oracle.py", "result.json"))
            candidate.write_bytes(candidate_code.encode())
            oracle.write_bytes(oracle_code.encode())
            test_spec = {
                "correctness": {"requestedCases": 1, "requiredCategories": ["representative"], "requireNamedCases": True},
                "benchmark": {"requiredProfiles": ["primary"], "primaryProfile": "primary", "warmup": 2, "repeats": 3},
            }
            matrix = {"environments": ["MTT S4000"], "correctnessCases": 1, "warmup": 2, "repeats": 3,
                      "maxSettlements": 2, "testSpec": test_spec}
            candidate_binding = {"id": "candidate-fixture", "digest": "sha256:candidate"}
            package = {key: key for key in ("packageDigest", "admissionId", "preparedArtifactDigest",
                                           "acceptanceDigest", "environmentDigest")}
            task = {
                "matrix": matrix, "hardware": ["MTT S4000"], "metric": "p50_us", "candidate": candidate_binding,
                "runPyDigest": runner.digest(candidate_code.encode()),
                "payload": {"target": runner.TARGET, "adapter": {"id": runner.ADAPTER_ID}, "purpose": "candidate",
                            "matrix": matrix, "candidate": candidate_binding,
                            "runPy": candidate_code, "oracleRunPy": oracle_code, **package},
            }
            (root / "task.json").write_text(json.dumps(task), encoding="utf-8")
            if mutate:
                candidate.write_bytes(mutate.encode())

            def qualify():
                self.assertIsNone(mutate, "frozen source must be checked before the device")
                return self.fixture

            with patch.dict(os.environ, {"OPERATOR_LOCAL_C500_TASK_DIR": str(root),
                                         "OPERATOR_LOCAL_C500_ORACLE_RUN_PY": str(oracle)}), \
                    patch.object(self.fixture.torch.Tensor, "to", self.transfer):
                exit_code = runner.execute(root, candidate, oracle, result_path, discover=qualify)
            result = json.loads(result_path.read_text(encoding="utf-8"))
            correctness = json.loads((root / "correctness.json").read_text(encoding="utf-8"))
            progress_path = root / "runner-status.json"
            progress = json.loads(progress_path.read_text(encoding="utf-8")) if progress_path.exists() else None
            self.assertEqual(result["correctness"], correctness)
            for key, value in package.items():
                self.assertEqual(result["executionPackage"][key], value)
            self.assertEqual(result["environment"]["candidateDigest"], candidate_binding["digest"])
            self.assertFalse(result["publishable"])
            self.assertFalse(result["environment"]["liveHardware"])
            self.assertEqual(result["environment"]["runtime"], "musa-runner/v1")
            return exit_code, result, progress

    def test_success_uses_frozen_matrix_and_takes_device_events(self):
        exit_code, result, progress = self.execute(GOOD)
        self.assertEqual(exit_code, 0)
        self.assertEqual(progress["stage"], "complete")
        self.assertTrue(result["correctness"]["coverage"]["complete"])
        row, = result["benchmark"]
        self.assertEqual((row["warmup"], row["samples"], row["value"]), (2, 3, 50.0))
        self.assertEqual(row["measurementEvidence"]["settlements"][0]["timing"]["kind"], "musa-event")
        self.assertTrue(row["comparisonUsable"])
        self.assertEqual(result["profiler"]["status"], "unavailable")

    def test_untimed_cpu_reference_and_timed_device_reference(self):
        oracle = ORACLE.replace('    return inputs["x"] + 1\n\ndef run(inputs):',
                                '    return (inputs["x"].cpu().double() + 1).float()\n\ndef benchmark_reference(inputs):')
        exit_code, result, _ = self.execute(GOOD, oracle_code=oracle)
        self.assertEqual(exit_code, 0)
        self.assertTrue(result["correctness"]["coverage"]["complete"])
        self.assertEqual(result["measurementBinding"]["benchmarkEntrypoints"]["reference"], "benchmark_reference")

    def test_cpu_timed_reference_cannot_produce_benchmark_evidence(self):
        oracle = ORACLE.replace('def run(inputs):\n    return inputs["x"] + 1',
                                'def run(inputs):\n    return inputs["x"].cpu() + 1')
        exit_code, result, _ = self.execute(GOOD, oracle_code=oracle)
        self.assertEqual(exit_code, 1)
        self.assertTrue(result["correctness"]["coverage"]["complete"])
        self.assertEqual(result["error"]["code"], "OPERATOR_OUTPUT_DEVICE_INVALID")
        self.assertEqual(result["benchmark"], [])

    def test_numeric_failure_preserves_formal_correctness_records(self):
        exit_code, result, progress = self.execute(WRONG)
        self.assertEqual(exit_code, 1)
        self.assertEqual(progress["stage"], "correctness_failed")
        self.assertEqual(result["error"]["code"], "OPERATOR_CORRECTNESS_MISMATCH")
        self.assertEqual(result["correctness"]["failedCaseName"], "fixed")
        self.assertEqual(result["benchmark"], [])

    def test_changed_bytes_are_rejected_before_qualifying(self):
        exit_code, result, _ = self.execute(GOOD, mutate=WRONG)
        self.assertEqual(exit_code, 1)
        self.assertEqual(result["error"]["code"], "MUSA_PACKAGE_FILE_CHANGED")
        self.assertFalse(result["environment"]["liveHardware"])
        self.assertEqual(result["correctness"]["executedCases"], 0)


if __name__ == "__main__":
    unittest.main()
