"""CPU-only contract tests. All CUDA/SMI/native loaders below are labelled doubles."""
import argparse
import copy
import datetime
import importlib.util
import io
import json
import hashlib
import math
import os
import platform
import sys
import tempfile
import types
import unittest
from pathlib import Path
from contextlib import redirect_stdout, redirect_stderr
from unittest.mock import patch

ROOT = Path(__file__).resolve().parents[2]
sys.dont_write_bytecode = True
spec = importlib.util.spec_from_file_location("c500_under_test", ROOT / "tools/metax-c500/runner.py")
runner = importlib.util.module_from_spec(spec)
spec.loader.exec_module(runner)
base = runner._base()


class Event:
    def __init__(self, owner, **kwargs):
        self.owner = owner
        assert kwargs == {"enable_timing": True}

    def record(self):
        self.owner.recorded += 1

    def synchronize(self):
        self.owner.end_sync += 1

    def elapsed_time(self, end):
        return self.owner.elapsed


class CudaDouble:
    def __init__(self, name="MetaX C500", elapsed=.002):
        self.name, self.elapsed = name, elapsed
        self.recorded = self.end_sync = self.sync = 0

    def is_available(self): return True
    def current_device(self): return 0
    def get_device_name(self, _): return self.name
    def synchronize(self): self.sync += 1
    def Event(self, **kwargs): return Event(self, **kwargs)


class DeviceTensorDouble:
    device = types.SimpleNamespace(type="cuda")
    dtype = "int64"
    shape = (1,)
    def is_floating_point(self): return False


def torch_double(name="MetaX C500"):
    def close(actual, expected, atol, rtol):
        if not math.isclose(actual, expected, abs_tol=atol, rel_tol=rtol):
            raise AssertionError(f"{actual} != {expected}")
    return types.SimpleNamespace(__version__="fixture+metax", cuda=CudaDouble(name),
                                 version=types.SimpleNamespace(maca="fixture-maca"),
                                 Tensor=DeviceTensorDouble, testing=types.SimpleNamespace(assert_close=close))


POLICY = {"python": platform.python_version(), "torch": "fixture+metax",
          "maca": "fixture-maca", "driver": "fixture-driver"}
SMI = "MetaX C500\nDriver Version: fixture-driver\nMACA Version: fixture-maca"


def probe(torch=None, **kwargs):
    return runner.probe_runtime(torch or torch_double(), version_policy=kwargs.get("version_policy", POLICY),
        mx_smi="/fixture/mx-smi", run=lambda *a, **k: types.SimpleNamespace(returncode=0, stdout=SMI, stderr=""),
        system=lambda: "Linux")


class RunnerTests(unittest.TestCase):
    def setUp(self):
        # A real installed Triton may initialize its vendor driver at import.
        # CPU fixtures must not import that package or depend on MACA_PATH.
        triton = types.ModuleType('triton')
        triton.__version__ = 'fixture-triton'
        imports = patch.dict(sys.modules, {'triton': triton})
        imports.start()
        self.addCleanup(imports.stop)

    def test_identity_version_and_timer_probe(self):
        result = probe()
        self.assertEqual(result["deviceName"], "MetaX C500")
        self.assertEqual(result["versions"]["maca"], "fixture-maca")
        self.assertEqual(result["versions"]["triton"], "fixture-triton")
        self.assertTrue(result["timer"]["validated"])
        self.assertEqual(result["timer"]["eventUnit"], "ms")
        self.assertTrue(result["runnerDigest"].startswith("sha256:"))

    def test_timer_probe_refuses_event_that_cannot_be_recorded_again(self):
        torch = torch_double()
        class SingleUse(Event):
            seen = False
            def record(self):
                if self.seen: raise RuntimeError('CPU double refuses second record')
                self.seen = True
                super().record()
        torch.cuda.Event = lambda **kwargs: SingleUse(torch.cuda, **kwargs)
        with self.assertRaises(runner.C500Error) as failure: probe(torch)
        self.assertEqual(failure.exception.record['code'], 'METAX_C500_TIMER_UNSUPPORTED')

    def test_triton_version_pin_and_optional_import_failure(self):
        policy = {**POLICY, 'triton': 'fixture-triton'}
        self.assertEqual(probe(version_policy=policy)['versions']['triton'], policy['triton'])
        with self.assertRaises(runner.C500Error) as failure:
            probe(version_policy={**policy, 'triton': 'wrong-version'})
        self.assertEqual(failure.exception.record['code'], 'METAX_C500_VERSION_MISMATCH')
        self.assertEqual(failure.exception.record['details']['key'], 'triton')
        # None deliberately makes import raise ModuleNotFoundError without
        # consulting installed packages or initializing a vendor backend.
        with patch.dict(sys.modules, {'triton': None}):
            self.assertIsNone(probe()['versions']['triton'])
            with self.assertRaises(runner.C500Error) as failure:
                probe(version_policy=policy)
        self.assertEqual(failure.exception.record['code'], 'METAX_C500_VERSION_MISMATCH')
        self.assertEqual(failure.exception.record['details']['key'], 'triton')
        self.assertIsNone(failure.exception.record['details']['actual'])

    def test_other_devices_and_unpinned_versions_refused(self):
        for name in ("C550", "C5000", "NVIDIA RTX", "Moore Threads MUSA"):
            with self.subTest(name=name), self.assertRaises(runner.C500Error) as failure:
                probe(torch_double(name))
            self.assertEqual(failure.exception.record["code"], "METAX_C500_DEVICE_MISMATCH")
        with self.assertRaises(runner.C500Error) as failure:
            probe(version_policy={**POLICY, "driver": "wrong"})
        self.assertEqual(failure.exception.record["code"], "METAX_C500_VERSION_MISMATCH")
        with self.assertRaises(runner.C500Error):
            runner.probe_runtime(version_policy={}, system=lambda: "Linux")

    def test_unknown_fork_and_missing_metadata_refused(self):
        torch = torch_double()
        torch.cuda.Event = None
        with self.assertRaises(runner.C500Error) as failure:
            probe(torch)
        self.assertEqual(failure.exception.record["code"], "METAX_C500_TIMER_UNSUPPORTED")
        torch = torch_double()
        torch.__version__ = "fixture-cuda"
        torch.version.maca = None
        with self.assertRaises(runner.C500Error) as failure:
            probe(torch)
        self.assertEqual(failure.exception.record["code"], "METAX_C500_FRAMEWORK_UNKNOWN")
        with self.assertRaises(runner.C500Error) as failure:
            runner.probe_runtime(torch_double(), version_policy=POLICY, mx_smi="/fixture/mx-smi",
                run=lambda *a, **k: types.SimpleNamespace(returncode=0, stdout="C500", stderr=""),
                system=lambda: "Linux")
        self.assertEqual(failure.exception.record["code"], "METAX_C500_VERSION_MISMATCH")

    def test_counts_units_sync_and_settlement_use_actual_calls(self):
        calls = []
        torch = torch_double()
        stats = runner.benchmark_one(types.SimpleNamespace(run=lambda x: calls.append(x)),
                                     torch, {"x": 1, "gpu": DeviceTensorDouble()}, 3, 7, max_settlements=3)
        self.assertTrue(stats["settled"])
        self.assertEqual(stats["settlements"], 2)
        self.assertEqual(len(calls), 2 * (3 + 7))
        self.assertEqual(stats["samples"], 7)
        self.assertEqual(stats["p50Us"], 2)
        self.assertEqual(torch.cuda.end_sync, 15)
        self.assertEqual(torch.cuda.sync, 17)
        self.assertEqual(runner._TIMINGS[-1]["measuredInvocations"], 14)
        evidence = stats["measurementEvidence"]
        self.assertEqual(evidence["scoredSettlement"], 2)
        self.assertEqual(len(evidence["settlements"]), 2)
        self.assertEqual(evidence["crossRunComparability"], "unknown")
        self.assertTrue(evidence["withinRunAgreement"])
        self.assertEqual(sum(item["samples"] for item in evidence["settlements"]), len(calls) - 2 * 3)
        self.assertTrue(all(item["timing"]["samplesUnit"] == "count" for item in evidence["settlements"]))

    def test_bad_time_and_invalid_count_never_produce_measurement(self):
        for value in (float("nan"), -1, 0):
            torch = torch_double(); torch.cuda.elapsed = value
            with self.subTest(value=value), self.assertRaises(runner.C500Error):
                runner.benchmark_one(types.SimpleNamespace(run=lambda _: None), torch, {"gpu": DeviceTensorDouble()}, 0, 2)
        for count in (0, -1, True, 1.5):
            with self.subTest(count=count), self.assertRaises(runner.C500Error):
                runner.benchmark_one(types.SimpleNamespace(run=lambda _: None), torch_double(), {}, 0, count)

    def test_timer_initialization_precedes_warmup_and_reuses_synchronized_events(self):
        order, events = [], []
        class Timer(CudaDouble):
            def Event(self, **kwargs):
                owner = self
                class PreparedEvent(Event):
                    def record(self):
                        order.append(('record', events.index(self)))
                    def synchronize(self):
                        order.append(('end-sync', events.index(self)))
                event = PreparedEvent(owner, **kwargs)
                events.append(event)
                return event
            def synchronize(self): order.append(('device-sync',))
        torch = torch_double(); torch.cuda = Timer()
        stats = runner.benchmark_one(types.SimpleNamespace(run=lambda _: order.append(('invoke',))),
                                    torch, {'gpu': DeviceTensorDouble()}, 3, 7, max_settlements=2)
        self.assertEqual(len(events), 2, 'only one timer pair is prepared for this sampler')
        self.assertEqual(order[:4], [('record',0),('record',1),('end-sync',1),('device-sync',)])
        self.assertEqual(order.count(('invoke',)), 2 * (3 + 7))
        self.assertEqual(order.count(('record',0)), 1 + 2 * 7)
        self.assertEqual(order.count(('record',1)), 1 + 2 * 7)
        for index, item in enumerate(order[4:], 4):
            if item == ('record',0):
                self.assertEqual(order[index:index+5], [('record',0),('invoke',),('record',1),('end-sync',1),('device-sync',)])
        self.assertEqual(stats['samples'], 7)
        self.assertEqual(stats['settlements'], 2)

    def test_original_full_correctness_and_oracle_exception_roles(self):
        cases = [{"name": f"c{i}", "category": "representative", "inputs": {"x": i}} for i in range(24)]
        calls = []
        oracle = types.SimpleNamespace(get_test_cases=lambda: cases, reference=lambda x: x["x"] + 1)
        candidate = types.SimpleNamespace(run=lambda x: calls.append(x["x"]) or x["x"] + 1)
        result = base._run_correctness(candidate, torch_double(), 24, 1e-5, 1e-5, {}, oracle)
        self.assertEqual(result["executedCases"], 24)
        self.assertEqual(result["passedCases"], 24)
        self.assertEqual(calls, list(range(24)))
        candidate.run = lambda x: x["x"] + (2 if x["x"] == 23 else 1)
        result = base._run_correctness(candidate, torch_double(), 24, 1e-5, 1e-5, {}, oracle)
        self.assertEqual(result["failure"]["role"], "candidate")
        self.assertEqual(result["failedCase"], 24)
        def broken_reference(_): raise RuntimeError("oracle fixture fault")
        oracle.reference = broken_reference
        result = base._run_correctness(candidate, torch_double(), 24, 1e-5, 1e-5, {}, oracle)
        self.assertEqual(result["failure"]["role"], "oracle")

    def test_original_required_profiles_not_reduced(self):
        oracle = types.SimpleNamespace(get_benchmark_inputs=lambda: [
            {"name": "large", "inputs": {"x": 1}}, {"name": "small", "inputs": {"x": 2}}])
        spec = {"benchmark": {"requiredProfiles": ["large", "small"], "primaryProfile": "large"}}
        profiles = base._named_benchmark_profiles(oracle, spec)
        self.assertEqual([p["name"] for p in profiles], ["large", "small"])
        oracle.get_benchmark_inputs = lambda: [{"name": "large", "inputs": {}}]
        with self.assertRaises(Exception):
            base._named_benchmark_profiles(oracle, spec)

    def task_fixture(self, directory, candidate="def run(x): return x['x'] + 1\n"):
        root = Path(directory)
        oracle = "import torch\ndef run(x): return x['x'] + 1\nreference = run\ndef get_test_cases(): return [{'name': f'c{i}', 'category': 'representative', 'inputs': {'x': i, 'gpu': torch.Tensor()}} for i in range(24)]\ndef get_benchmark_inputs(): return [{'name': 'large', 'inputs': {'x': 1, 'gpu': torch.Tensor()}}, {'name': 'small', 'inputs': {'x': 2, 'gpu': torch.Tensor()}}]\n"
        (root / "run.py").write_bytes(candidate.encode("utf-8"))
        (root / "oracle.py").write_bytes(oracle.encode("utf-8"))
        task = {"hardware": ["C500"], "candidate": {"digest": "sha256:" + "a"*64},
                "matrix": {"environments": ["C500"], "correctnessCases": 24, "warmup": 0, "repeats": 3,
                           "testSpec": {"correctness": {}, "benchmark": {"requiredProfiles": ["large", "small"], "primaryProfile": "large"}}},
                "payload": {"runPy": candidate, "oracleRunPy": oracle, "packageDigest": "sha256:"+"b"*64}}
        (root / "task.json").write_text(json.dumps(task), encoding="utf-8")
        environment = {"OPERATOR_LOCAL_C500_TASK_DIR": str(root), "OPERATOR_LOCAL_C500_RUN_PY": str(root/"run.py"),
            "OPERATOR_LOCAL_C500_ORACLE_RUN_PY": str(root/"oracle.py"), "OPERATOR_LOCAL_C500_RESULT_JSON": str(root/"result.json"),
            base.DIAGNOSTICS_MODE_ENV: "mock"}
        args = argparse.Namespace(run_py=None, result_json=None, versions_json=json.dumps(POLICY), mx_smi=None,
                                  compiler=None, atol=1e-3, rtol=1e-3)
        return root, environment, args

    def test_wrapper_full_run_and_failed_candidate_return_bound_results(self):
        for bad in (False, True):
            with tempfile.TemporaryDirectory(dir=ROOT/"tools/metax-c500") as directory:
                candidate = "def run(x): return x['x'] + 99\n" if bad else "def run(x): return x['x'] + 1\n"
                root, env, args = self.task_fixture(directory, candidate)
                with patch.dict(os.environ, env), patch.dict(sys.modules, {"torch": torch_double()}):
                    status = runner.run_task(args, probe=lambda *a, **kw: {**probe(torch_double()), "testDouble": True})
                result = json.loads((root/"result.json").read_text("utf-8"))
                self.assertEqual(status, 1 if bad else 0)
                self.assertFalse(result["publishable"])
                self.assertFalse(result["environment"]["publishable"])
                self.assertFalse(result["environment"]["liveHardware"])
                self.assertEqual(result["environment"]["hardware"], "C500")
                self.assertEqual(result["executionPackage"]["packageDigest"], "sha256:"+"b"*64)
                if bad:
                    self.assertEqual(result["error"]["role"], "candidate")
                    self.assertEqual(result["benchmark"], [])
                else:
                    self.assertEqual(result["correctness"]["executedCases"], 24)
                    self.assertEqual([b["profile"] for b in result["benchmark"]], ["large", "small"])
                    self.assertTrue(all(b["samples"] == 3 and b["warmup"] == 0 for b in result["benchmark"]))
                    for row in result["benchmark"]:
                        self.assertEqual(row["min"], row["value"])
                        self.assertEqual(row["max"], row["value"])
                        self.assertEqual(row["measurementEvidence"]["scoredSettlement"], row["settlements"])
                        self.assertEqual(row["measurementEvidence"]["crossRunComparability"], "unknown")
                        self.assertTrue(row["comparisonUsable"])
                        self.assertEqual(row["referenceMeasurement"]["p50Us"], row["referenceValue"])
                        self.assertTrue(row["referenceMeasurement"]["settled"])
                        self.assertEqual(row["referenceMeasurement"]["measurementEvidence"]["scoredSettlement"], 2)
                    self.assertEqual(result["oracleDigest"], runner._sha(root/"oracle.py"))

    def test_benchmark_failure_preserves_full_correctness_and_candidate_role(self):
        candidate = "COUNT = 0\ndef run(x):\n global COUNT\n COUNT += 1\n if COUNT > 24: raise RuntimeError('benchmark fixture fault')\n return x['x'] + 1\n"
        with tempfile.TemporaryDirectory(dir=ROOT/"tools/metax-c500") as directory:
            root, env, args = self.task_fixture(directory, candidate)
            with patch.dict(os.environ, env), patch.dict(sys.modules, {"torch": torch_double()}):
                self.assertEqual(runner.run_task(args, probe=lambda *a, **kw: {**probe(torch_double()), "testDouble": True}), 1)
            result = json.loads((root/"result.json").read_text("utf-8"))
            self.assertEqual(result["correctness"]["passedCases"], 24)
            self.assertEqual(result["error"]["phase"], "benchmark")
            self.assertEqual(result["error"]["role"], "candidate")
            self.assertEqual(result["benchmark"], [])

    def test_missing_or_changed_oracle_fails_before_probe(self):
        for condition in ("missing", "same", "changed"):
            with tempfile.TemporaryDirectory(dir=ROOT/"tools/metax-c500") as directory:
                root, env, args = self.task_fixture(directory)
                if condition == "missing": env["OPERATOR_LOCAL_C500_ORACLE_RUN_PY"] = ""
                if condition == "same": env["OPERATOR_LOCAL_C500_ORACLE_RUN_PY"] = str(root/"run.py")
                if condition == "changed": (root/"oracle.py").write_text("raise RuntimeError('must not execute')", encoding="utf-8")
                calls = []
                with patch.dict(os.environ, env):
                    self.assertEqual(runner.run_task(args, probe=lambda *a, **kw: calls.append(1)), 1)
                result = json.loads((root/"result.json").read_text("utf-8"))
                self.assertEqual(calls, [])
                self.assertEqual(result["correctness"]["status"], "not_run")
                self.assertEqual(result["benchmark"], [])

    def test_cpu_only_benchmark_and_existing_result_replay_refused(self):
        with self.assertRaises(runner.C500Error) as failure:
            runner.benchmark_one(types.SimpleNamespace(run=lambda _: 1), torch_double(), {"x": 1}, 0, 2)
        self.assertEqual(failure.exception.record["code"], "METAX_C500_INPUT_DEVICE_MISMATCH")
        with tempfile.TemporaryDirectory(dir=ROOT/"tools/metax-c500") as directory:
            root, env, args = self.task_fixture(directory)
            old = b'{"status":"completed","oldEvidence":true}'
            (root/"result.json").write_bytes(old)
            with patch.dict(os.environ, env):
                self.assertEqual(runner.run_task(args, probe=lambda *a, **kw: self.fail("must not probe")), 1)
            self.assertEqual((root/"result.json").read_bytes(), old)

    def test_native_fallback_and_oracle_load_do_not_count(self):
        with tempfile.TemporaryDirectory(dir=ROOT/"tools/metax-c500") as directory:
            root = Path(directory); artifact = root/"fixture.so"; artifact.write_bytes(b"not a real extension: CPU fixture")
            module = types.SimpleNamespace(__file__=str(artifact))
            extension = types.ModuleType("torch.utils.cpp_extension")
            extension.load = lambda *a, **kw: module
            utility = types.ModuleType("torch.utils"); utility.cpp_extension = extension
            torch = types.ModuleType("torch"); torch.utils = utility
            with patch.dict(sys.modules, {"torch": torch, "torch.utils": utility, "torch.utils.cpp_extension": extension}):
                observer = runner.NativeLoadObserver(root, True); observer.install()
                extension.load()  # oracle side, deliberately outside observer.call
                self.assertFalse(observer.receipt()["satisfied"])
                observer.call(extension.load)
                self.assertTrue(observer.receipt()["satisfied"])
                self.assertEqual(observer.receipt()["artifacts"][0]["digest"], runner._sha(artifact))
                observer.close()


    def test_coordinator_keeps_observed_candidate_exception_after_confirmed_release(self):
        candidate = "def run(x): raise NameError('CPU fixture: candidate compiler rejected a global constant')\n"
        with tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500') as directory:
            root, env, args = self.task_fixture(directory, candidate)
            task = json.loads((root/'task.json').read_text('utf-8'))
            task['deadlineAt'] = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=5)).isoformat()
            (root/'task.json').write_text(json.dumps(task), encoding='utf-8')
            observed = []
            def execute(argv, cwd, stdout, stderr, timeout):
                private = Path(argv[argv.index('--result-json') + 1])
                measurement_args = argparse.Namespace(**{**vars(args), 'result_json': str(private)})
                with patch.dict(sys.modules, {'torch': torch_double()}):
                    exit_code = runner.run_task(measurement_args,
                        probe=lambda *a, **kw: {**probe(torch_double()), 'testDouble': True}, collect_diagnostics=False)
                observed.append(json.loads(private.read_text('utf-8')))
                return {'exitCode':exit_code, 'timedOut':False, 'resourceRelease':{'confirmed':True}}
            def no_diagnostics(*args): self.fail('Failed correctness must not construct a diagnostic collector')
            with patch.dict(os.environ, env):
                status = runner.run_coordinated(args, execute=execute, collector_type=no_diagnostics)
            result = json.loads((root/'result.json').read_text('utf-8'))
            self.assertEqual(status, 1)
            self.assertEqual(result['status'], 'failed')
            self.assertEqual(result['error'], observed[0]['error'])
            self.assertEqual(result['error'], observed[0]['correctness']['failure'])
            self.assertEqual(result['error']['role'], 'candidate')
            self.assertIn('compiler rejected a global constant', result['error']['message'])
            self.assertEqual(result['correctness'], observed[0]['correctness'])
            self.assertEqual(result['correctness']['executedCases'], 1)
            self.assertEqual(result['correctness']['passedCases'], 0)
            self.assertEqual(result['benchmark'], [])
            self.assertFalse(result['publishable'])
            self.assertTrue(json.loads((root/'measurement-phase/execution.json').read_text('utf-8'))['resourceRelease']['confirmed'])

    def test_coordinator_releases_measurement_before_diagnostics_and_rejects_bad_evidence(self):
        for condition in ('success', 'exit137', 'missing', 'wrong-binding', 'unreleased', 'failed-unreleased'):
            with self.subTest(condition=condition), tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500') as directory:
                root, env, args = self.task_fixture(directory)
                task = json.loads((root/'task.json').read_text('utf-8'))
                task['deadlineAt'] = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=5)).isoformat()
                (root/'task.json').write_text(json.dumps(task), encoding='utf-8')
                calls = []
                def execute(argv, cwd, stdout, stderr, timeout):
                    self.assertIn('measurement', argv)
                    self.assertFalse((root/'result.json').exists())
                    self.assertGreater(timeout, 0)
                    calls.append('measurement-exited')
                    private = Path(argv[argv.index('--result-json') + 1])
                    self.assertTrue(private.is_relative_to(root/'measurement-phase'))
                    measurement_args = argparse.Namespace(**{**vars(args), 'result_json': str(private)})
                    with patch.dict(sys.modules, {'torch': torch_double()}):
                        code = runner.run_task(measurement_args,
                            probe=lambda *a, **kw: {**probe(torch_double()), 'testDouble': True}, collect_diagnostics=False)
                    self.assertEqual(code, 0)
                    record = json.loads(private.read_text('utf-8'))
                    if condition == 'wrong-binding': record['measurementBinding']['candidateSourceDigest'] = 'wrong'
                    if condition == 'failed-unreleased': record.update({'status':'failed', 'error':{'code':'ORIGINAL_CANDIDATE_FAILURE','message':'preserve original measured failure','phase':'correctness','role':'candidate','details':{'case':7}}})
                    if condition != 'missing': base._write_json_atomic(private, record)
                    else: private.unlink()
                    return {'exitCode':137 if condition == 'exit137' else 0, 'timedOut':False, 'resourceRelease':{'confirmed':condition not in ('unreleased', 'failed-unreleased')}}
                class CollectorDouble:
                    def __init__(self, *a): pass
                    def collect(self, kind):
                        self_outer.assertEqual(calls[0], 'measurement-exited')
                        calls.append(kind)
                        return {'status':'not_requested','source':'unavailable','real':False,'simulated':False,'attempted':False,'code':'fixture'}
                self_outer = self
                with patch.dict(os.environ, env), patch.dict(sys.modules, {'torch': None}):
                    status = runner.run_coordinated(args, execute=execute, collector_type=CollectorDouble)
                result = json.loads((root/'result.json').read_text('utf-8'))
                if condition == 'success':
                    self.assertEqual(status, 0, result)
                    self.assertEqual(calls, ['measurement-exited','tracer','profiler'])
                    self.assertTrue(result['measurementProcess']['torchReleasedBeforeDiagnostics'])
                    self.assertEqual(result['measurementAudit']['status'], 'not_requested')
                    self.assertFalse(result['measurementAudit']['attempted'])
                    self.assertFalse(result['measurementAudit']['usableForOptimization'])
                    self.assertFalse(result['measurementAudit']['publishable'])
                else:
                    self.assertEqual(status, 1, result)
                    self.assertEqual(calls, ['measurement-exited'])
                    self.assertEqual(result['benchmark'], [])
                    self.assertEqual(result['status'], 'failed')
                    if condition == 'failed-unreleased':
                        self.assertEqual(result['error']['code'], 'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED')
                        self.assertEqual(result['error']['details']['originalFailure'], {'code':'ORIGINAL_CANDIDATE_FAILURE','message':'preserve original measured failure','phase':'correctness','role':'candidate','details':{'case':7}})



class NativeTimingBoundaryTests(unittest.TestCase):
    setUp = RunnerTests.setUp

    class BoundaryCuda(CudaDouble):
        def __init__(self):
            super().__init__()
            self.inside_event = False
        def Event(self, **kwargs):
            owner = self
            class BoundaryEvent(Event):
                def record(self):
                    super().record()
                    owner.inside_event = not owner.inside_event
            return BoundaryEvent(owner, **kwargs)

    @staticmethod
    def native_call_in_stack():
        frame = sys._getframe()
        while frame:
            if frame.f_code is runner.NativeLoadObserver.call.__code__:
                return True
            frame = frame.f_back
        return False

    def test_non_native_load_preserves_original_run_on_both_timed_paths(self):
        source = ('def run(inputs):\n    record_boundary()\n    return inputs["gpu"]\n'
                  'original_run = run\nreference = run\n'
                  'def get_test_cases(): return []\ndef get_benchmark_inputs(): return []\n')
        with tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500') as directory:
            root = Path(directory)
            (root/'run.py').write_text(source, encoding='utf-8')
            (root/'oracle.py').write_text(source, encoding='utf-8')
            observer = runner.NativeLoadObserver(root, False)
            torch = torch_double(); torch.cuda = self.BoundaryCuda()
            timed = []
            for is_oracle, filename in ((False, 'run.py'), (True, 'oracle.py')):
                module = runner.load_operator(root/filename, root, oracle=is_oracle, observer=observer)
                self.assertIs(module.run, module.original_run)
                module.record_boundary = lambda: timed.append((torch.cuda.inside_event, self.native_call_in_stack()))
                runner.benchmark_one(module, torch, {'gpu':DeviceTensorDouble()}, 1, 2, max_settlements=1)
            self.assertEqual([native for inside,native in timed if inside], [False]*4)
            self.assertEqual(observer.calls, [])


    def owned_output_case(self, warmup, native, fault=None):
        # CPU doubles witness object lifetime through the real sampler entry.
        # No tensor finalizer, allocator cost or fake Event value is GPU evidence.
        events, invocations, prior_released_at_fault, original_errors = [], [], [], []
        with tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500') as directory:
            root, artifact, extension, utility, torch = self.native_fixture(directory)
            observer = runner.NativeLoadObserver(root, native)
            source = ('from torch.utils.cpp_extension import load\nload(name="cpu-import-witness")\n'
                      if native else '')
            source += 'def run(inputs): return make_output(inputs)\n'
            (root/'run.py').write_text(source, encoding='utf-8')
            modules = {'torch':torch, 'torch.utils':utility, 'torch.utils.cpp_extension':extension}
            class OwnedOutput(DeviceTensorDouble):
                def __init__(self, number): self.number = number
                def __del__(self):
                    events.append(('release', self.number, torch.cuda.inside_event))
            with patch.dict(sys.modules, modules):
                if native: observer.install()
                try:
                    module = runner.load_operator(root/'run.py', root, observer=observer)
                    def make_output(_):
                        number = len(invocations) + 1
                        invocations.append(torch.cuda.inside_event)
                        if fault and number == warmup + 1:
                            prior_released_at_fault.append(
                                any(e[:2] == ('release', warmup) and e[2] is False for e in events))
                            try:
                                if fault == 'native-load': module.load(name='cpu-timed-refusal')
                                elif fault == 'typed':
                                    raise runner.C500Error('CPU_TYPED_INVOCATION', 'keep original typed error',
                                                           phase='benchmark', role='candidate')
                                else: raise ValueError('keep original ordinary error')
                            except Exception as error:
                                original_errors.append(error)
                                raise
                        events.append(('allocation', number, torch.cuda.inside_event))
                        return OwnedOutput(number)
                    module.make_output = make_output
                    caught, stats = None, None
                    try:
                        stats = runner.benchmark_one(module, torch, {'gpu':DeviceTensorDouble()},
                                                     warmup, 3, max_settlements=1)
                    except runner.C500Error as error:
                        caught = error
                    return {'events':events, 'invocations':invocations, 'stats':stats, 'error':caught,
                            'originalErrors':original_errors, 'priorReleasedAtFault':prior_released_at_fault,
                            'records':torch.cuda.recorded, 'endSync':torch.cuda.end_sync,
                            'deviceSync':torch.cuda.sync, 'native':observer.receipt()}
                finally:
                    observer.close()

    def test_previous_output_release_is_outside_every_scored_event_pair(self):
        for native in (False, True):
            for warmup in (0, 1):
                with self.subTest(native=native, warmup=warmup):
                    case = self.owned_output_case(warmup, native)
                    self.assertIsNone(case['error'])
                    self.assertEqual(case['invocations'], [False]*warmup + [True]*3)
                    allocations = [e for e in case['events'] if e[0] == 'allocation']
                    releases = [e for e in case['events'] if e[0] == 'release']
                    self.assertEqual(len(allocations), warmup+3)
                    self.assertEqual(sorted(e[1] for e in releases), list(range(1, warmup+4)))
                    self.assertFalse(any(e[2] for e in releases),
                                     'The sampler must release its prior output before the next start Event')
                    self.assertEqual(case['stats']['samples'], 3)
                    self.assertEqual(case['stats']['settlements'], 1)
                    self.assertEqual((case['records'], case['endSync'], case['deviceSync']), (8, 4, 5))
                    self.assertTrue(case['native']['satisfied'])
                    if native: self.assertEqual(len(case['native']['artifacts']), 1)

    def test_previous_output_release_preserves_invocation_errors_and_native_refusal(self):
        cases = [(native, fault) for native in (False, True) for fault in ('ordinary', 'typed')]
        cases.append((True, 'native-load'))
        for native, fault in cases:
            with self.subTest(native=native, fault=fault):
                case = self.owned_output_case(1, native, fault)
                error = case['error']
                self.assertIsNotNone(error)
                self.assertIsNone(case['stats'])
                self.assertEqual(case['invocations'], [False, True])
                self.assertEqual(case['priorReleasedAtFault'], [True])
                self.assertFalse(any(e[2] for e in case['events'] if e[0] == 'release'))
                if fault == 'ordinary':
                    self.assertEqual(error.record['code'], 'METAX_C500_BENCHMARK_INVOCATION_FAILED')
                    self.assertIs(error.__cause__, case['originalErrors'][0])
                else:
                    self.assertIs(error, case['originalErrors'][0])
                    self.assertEqual(error.record['code'], 'CPU_TYPED_INVOCATION' if fault == 'typed'
                                     else 'METAX_C500_NATIVE_LOAD_DURING_BENCHMARK')
                if native: self.assertEqual(len(case['native']['artifacts']), 1)

    def native_fixture(self, directory):
        root = Path(directory)
        artifact = root/'fixture.so'; artifact.write_bytes(b'CPU native-loader artifact, not executable')
        native = types.SimpleNamespace(__file__=str(artifact))
        extension = types.ModuleType('torch.utils.cpp_extension')
        extension.load = lambda *a, **kw: native
        utility = types.ModuleType('torch.utils'); utility.cpp_extension = extension
        torch = types.ModuleType('torch'); torch.utils = utility
        torch.cuda = self.BoundaryCuda(); torch.Tensor = DeviceTensorDouble
        return root, artifact, extension, utility, torch

    def test_lazy_native_warmup_is_witnessed_but_timed_run_uses_host_binding(self):
        source = ('from torch.utils.cpp_extension import load\nloaded = False\n'
                  'def run(inputs):\n    global loaded\n'
                  '    if not loaded:\n        load(name="cpu-fixture")\n        loaded = True\n'
                  '    record_boundary()\n    return inputs["gpu"]\n')
        with tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500') as directory:
            root, artifact, extension, utility, torch = self.native_fixture(directory)
            (root/'run.py').write_text(source, encoding='utf-8')
            modules={'torch':torch,'torch.utils':utility,'torch.utils.cpp_extension':extension}
            with patch.dict(sys.modules, modules):
                observer=runner.NativeLoadObserver(root, True); observer.install()
                try:
                    module=runner.load_operator(root/'run.py', root, observer=observer)
                    # Candidate-controlled attributes cannot choose the timed implementation.
                    module._measured_run = lambda _: self.fail('forged candidate timing port')
                    module._operator_studio_measured_run = module._measured_run
                    timed=[]
                    module.record_boundary=lambda: timed.append((torch.cuda.inside_event,self.native_call_in_stack()))
                    runner.benchmark_one(module, torch, {'gpu':DeviceTensorDouble()}, 1, 2, max_settlements=1)
                    self.assertTrue(observer.receipt()['satisfied'])
                    self.assertEqual(observer.receipt()['artifacts'][0]['digest'],runner._sha(artifact))
                    self.assertEqual(timed,[(False,True),(True,False),(True,False)])
                finally: observer.close()

    def test_missing_native_witness_is_refused_before_first_timed_call(self):
        for warmup, source in ((0, 'from torch.utils.cpp_extension import load\ndef run(i):\n    load(name="late")\n    return i["gpu"]\n'),
                               (1, 'def run(i): return i["gpu"]\n')):
            with self.subTest(warmup=warmup), tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500') as directory:
                root, artifact, extension, utility, torch = self.native_fixture(directory)
                (root/'run.py').write_text(source, encoding='utf-8')
                with patch.dict(sys.modules, {'torch':torch,'torch.utils':utility,'torch.utils.cpp_extension':extension}):
                    observer=runner.NativeLoadObserver(root, True); observer.install()
                    try:
                        module=runner.load_operator(root/'run.py',root,observer=observer)
                        with self.assertRaises(runner.C500Error) as failure:
                            runner.benchmark_one(module,torch,{'gpu':DeviceTensorDouble()},warmup,2,max_settlements=1)
                        self.assertEqual(failure.exception.record['code'],'METAX_C500_NATIVE_BUILD_MISSING')
                        self.assertEqual(failure.exception.record['role'],'candidate')
                        self.assertFalse(observer.receipt()['satisfied'])
                        self.assertEqual(torch.cuda.recorded,2)  # Timer preparation only; no workload sample.
                    finally: observer.close()

    def test_native_loader_alias_in_timed_call_fails_without_new_load_or_hash(self):
        source='from torch.utils.cpp_extension import load\ndef run(i):\n    load(name="per-call")\n    return i["gpu"]\n'
        with tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500') as directory:
            root, artifact, extension, utility, torch = self.native_fixture(directory)
            (root/'run.py').write_text(source,encoding='utf-8')
            with patch.dict(sys.modules,{'torch':torch,'torch.utils':utility,'torch.utils.cpp_extension':extension}):
                observer=runner.NativeLoadObserver(root,True); observer.install()
                try:
                    module=runner.load_operator(root/'run.py',root,observer=observer)
                    with self.assertRaises(runner.C500Error) as failure:
                        runner.benchmark_one(module,torch,{'gpu':DeviceTensorDouble()},1,2,max_settlements=1)
                    self.assertEqual(failure.exception.record['code'],'METAX_C500_NATIVE_LOAD_DURING_BENCHMARK')
                    self.assertEqual(failure.exception.record['role'],'candidate')
                    self.assertEqual(len(observer.receipt()['artifacts']),1)  # Warmup only.
                finally: observer.close()


    def test_run_task_swallowed_timed_native_load_refusal_still_fails(self):
        source=('from torch.utils.cpp_extension import load\ndef run(i):\n'
                '    try:\n        load(name="per-call")\n    except Exception:\n        pass\n'
                '    return i["x"] + 1\n')
        with tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500') as directory:
            root, artifact, extension, utility, torch = self.native_fixture(directory)
            for name,value in vars(torch_double()).items(): setattr(torch,name,value)
            root, env, args = RunnerTests.task_fixture(self,directory,source)
            (root/'operator.cpp').write_text('// CPU native declaration',encoding='utf-8')
            task=json.loads((root/'task.json').read_text(encoding='utf-8'))
            task['matrix']['warmup']=1
            (root/'task.json').write_text(json.dumps(task),encoding='utf-8')
            args.versions_json=json.dumps({**POLICY,'compiler':'CPU compiler fixture'})
            modules={'torch':torch,'torch.utils':utility,'torch.utils.cpp_extension':extension}
            with patch.dict(os.environ,env), patch.dict(sys.modules,modules):
                code=runner.run_task(args,probe=lambda *a,**kw:{**probe(torch_double()),'testDouble':True},collect_diagnostics=False)
            result=json.loads((root/'result.json').read_text(encoding='utf-8'))
            self.assertEqual(code,1,result.get('error'))
            self.assertEqual(result['error']['code'],'METAX_C500_NATIVE_LOAD_DURING_BENCHMARK')
            self.assertEqual(result['error']['role'],'candidate')
            self.assertEqual(result['correctness']['passedCases'],24)
            self.assertEqual(result['benchmark'],[])
            self.assertTrue(result['nativeBuild']['satisfied'])
            self.assertEqual(len(result['nativeBuild']['artifacts']),25)

    def test_output_device_observation_occurs_after_end_event_and_keeps_role(self):
        torch=torch_double(); torch.cuda=self.BoundaryCuda()
        observed=[]
        class CheckedTensor(DeviceTensorDouble):
            @property
            def device(self):
                observed.append(torch.cuda.inside_event)
                return types.SimpleNamespace(type='cuda')
        for role in ('candidate','oracle'):
            module=types.SimpleNamespace(run=lambda _:CheckedTensor(),_operator_studio_role=role)
            runner.benchmark_one(module,torch,{'gpu':DeviceTensorDouble()},0,2,max_settlements=1)
        self.assertTrue(observed)
        self.assertFalse(any(observed))
        class ForeignTensor(DeviceTensorDouble):
            device=types.SimpleNamespace(type='cpu')
        for role in ('candidate','oracle'):
            module=types.SimpleNamespace(run=lambda _:ForeignTensor(),_operator_studio_role=role)
            with self.assertRaises(runner.C500Error) as failure:
                runner.benchmark_one(module,torch,{'gpu':DeviceTensorDouble()},0,1,max_settlements=1)
            self.assertEqual(failure.exception.record['code'],'METAX_C500_OUTPUT_DEVICE_MISMATCH')
            self.assertEqual(failure.exception.record['role'],role)
            self.assertFalse(torch.cuda.inside_event)


class PreparationStdoutTests(unittest.TestCase):
    def invoke_preparation(self, failure=None):
        # Real prepare/load/first-call path; only target probe and Torch are CPU doubles.
        with tempfile.TemporaryDirectory(dir=ROOT / "tools/metax-c500") as directory:
            root = Path(directory)
            oracle_source = "print('CPU oracle import noise')\n"
            if failure == "oracle_import":
                oracle_source += "raise RuntimeError('CPU oracle import fault')\n"
            oracle_source += ("def run(inputs): return inputs\nreference = run\n"
                              "def get_test_cases(): return []\n"
                              "def get_benchmark_inputs():\n"
                              "    print('CPU oracle inputs noise')\n"
                              "    return [{'name': 'primary', 'inputs': {'token': 'oracle-owned'}}]\n")
            candidate_source = ("print('[Note] No specialized common operators were found for the metax, generic common operators will be used by default.')\n"
                                "print('{\"status\": \"ready\", \"buildLoad\": {\"status\": \"passed\"}}')\n")
            if failure == "candidate_import":
                candidate_source += "raise RuntimeError('CPU candidate import fault')\n"
            candidate_source += ("def run(inputs):\n"
                                 "    print('CPU candidate invocation noise')\n"
                                 "    assert inputs == {'token': 'oracle-owned'}\n")
            if failure == "call":
                candidate_source += "    raise RuntimeError('CPU candidate invocation fault')\n"
            else:
                candidate_source += "    return inputs\n"
            (root / "oracle.py").write_text(oracle_source, encoding="utf-8")
            (root / "run.py").write_text(candidate_source, encoding="utf-8")
            observed = {"vendor": "metax", "deviceName": "MetaX C500 CPU fixture", "versions": POLICY,
                        "timer": {"validated": True}, "testDouble": True}
            def noisy_probe(**kwargs):
                print("CPU probe noise")
                if failure == "probe":
                    raise runner.C500Error("CPU_PROBE_FAILED", "CPU probe fault")
                return observed
            stdout, stderr = io.StringIO(), io.StringIO()
            argv = ["runner.py", "--stage", "prepare-package", "--package-root", str(root),
                    "--run-py", str(root / "run.py"), "--oracle-py", str(root / "oracle.py"),
                    "--versions-json", json.dumps(POLICY)]
            with patch.object(sys, "argv", argv), patch.dict(os.environ, {}, clear=True), \
                 patch.object(runner, "probe_runtime", side_effect=noisy_probe), \
                 patch.dict(sys.modules, {"torch": torch_double()}), \
                 redirect_stdout(stdout), redirect_stderr(stderr):
                status = runner.main()
                self.assertIs(sys.stdout, stdout)
                self.assertIs(sys.stderr, stderr)
            # One parse consumes the complete protocol stream; never salvage a trailing JSON.
            record = json.loads(stdout.getvalue())
            self.assertEqual(stdout.getvalue().count("\n"), 1)
            self.assertIn("CPU probe noise", stderr.getvalue())
            self.assertNotIn("CPU probe noise", stdout.getvalue())
            if failure != "probe":
                self.assertIn("CPU oracle import noise", stderr.getvalue())
            if failure not in ("probe", "oracle_import"):
                self.assertIn("[Note] No specialized common operators", stderr.getvalue())
                self.assertIn('{"status": "ready", "buildLoad": {"status": "passed"}}', stderr.getvalue())
            if failure not in ("probe", "oracle_import", "candidate_import"):
                self.assertIn("CPU oracle inputs noise", stderr.getvalue())
                self.assertIn("CPU candidate invocation noise", stderr.getvalue())
            return status, record, observed

    def test_noisy_probe_import_and_first_call_leave_one_success_json(self):
        status, record, observed = self.invoke_preparation()
        self.assertEqual(status, 0)
        self.assertEqual(record["status"], "ready")
        loaded = record["buildLoad"]
        self.assertEqual(loaded["status"], "passed")
        self.assertTrue(loaded["candidateLoaded"])
        self.assertTrue(loaded["oracleLoaded"])
        self.assertTrue(loaded["independentOracle"])
        self.assertEqual(loaded["targetProbe"], observed)
        self.assertNotIn("correctness", record)
        self.assertNotIn("resourceRelease", record)

    def test_noisy_failures_preserve_nonzero_and_never_emit_ready(self):
        for failure, code, role in [("probe", "CPU_PROBE_FAILED", "backend"),
                ("oracle_import", "METAX_C500_ENTRYPOINT_LOAD_FAILED", "oracle"),
                ("candidate_import", "METAX_C500_ENTRYPOINT_LOAD_FAILED", "candidate"),
                ("call", "METAX_C500_CANDIDATE_PREPARATION_FAILED", "candidate")]:
            with self.subTest(failure=failure):
                status, record, _ = self.invoke_preparation(failure)
                self.assertEqual(status, 1)
                self.assertEqual(record["status"], "failed")
                self.assertEqual(record["error"]["code"], code)
                self.assertEqual(record["error"]["role"], role)
                self.assertIn("fault", record["error"]["message"])
                self.assertNotIn("buildLoad", record)
                self.assertNotIn("correctness", record)
                self.assertNotIn("benchmark", record)


class PreparationObservationTests(unittest.TestCase):
    def test_probe_frame_is_written_and_closed_before_either_frozen_entry_import(self):
        with tempfile.TemporaryDirectory(dir=ROOT / 'tools/metax-c500') as directory:
            root = Path(directory)
            (root / 'run.py').write_text('def run(x): return x', encoding='utf-8')
            (root / 'oracle.py').write_text('def run(x): return x', encoding='utf-8')
            binding = {'preparationId': 'CPU-fixture', 'packageDigest': 'sha256:CPU-package',
                       'environmentDigest': 'sha256:CPU-environment', 'deadline': '2099-01-01T00:00:00Z'}
            events, writes = [], []
            class Stream:
                def __enter__(self): return self
                def write(self, data): writes.append(data); events.append('frame')
                def flush(self): events.append('flush')
                def __exit__(self, *args): events.append('closed')
            def load(file, *args, **kwargs):
                self.assertIn('closed', events)
                self.assertNotIn('OPERATOR_PREPARATION_OBSERVATION_FD', os.environ)
                self.assertNotIn('OPERATOR_PREPARATION_OBSERVATION_BINDING', os.environ)
                events.append(file.name)
                return types.SimpleNamespace(run=lambda inputs: None, get_benchmark_inputs=lambda: [{'inputs': {}}])
            args = argparse.Namespace(versions_json=json.dumps(POLICY), mx_smi=None, compiler=None,
                package_root=str(root), run_py=str(root / 'run.py'), oracle_py=str(root / 'oracle.py'), native_sources_json=None)
            observer = types.SimpleNamespace(install=lambda: None, receipt=lambda: {'satisfied': True}, close=lambda: None)
            with patch.dict(os.environ, {'OPERATOR_PREPARATION_OBSERVATION_FD': '3', 'OPERATOR_PREPARATION_OBSERVATION_BINDING': json.dumps(binding)}), \
                 patch.object(runner, 'probe_runtime', return_value={'CPU-fixture': True}), \
                 patch.object(runner.os, 'fdopen', return_value=Stream()), patch.object(runner.os, 'close'), \
                 patch.object(runner, 'NativeLoadObserver', return_value=observer), patch.object(runner, 'load_operator', side_effect=load), \
                 patch.dict(sys.modules, {'torch': types.SimpleNamespace(cuda=types.SimpleNamespace(synchronize=lambda: None))}):
                result = runner.prepare_package(args)
            self.assertEqual(result['status'], 'passed')
            self.assertEqual(events, ['frame', 'flush', 'closed', 'oracle.py', 'run.py'])
            self.assertEqual(len(writes), 1)
            record = json.loads(writes[0])
            self.assertEqual({key: record[key] for key in binding}, binding)
            self.assertEqual(record['targetProbe'], {'CPU-fixture': True})
            self.assertEqual(record['format'], 'operator-preparation-observation/v1')
            self.assertIsNotNone(datetime.datetime.fromisoformat(record['observedAt']))

    def test_absent_invalid_and_oversized_observations_never_write_stdout_or_keep_fd_open(self):
        for descriptor, raw, observation in [(None, None, {}), ('3', 'invalid', {}),
                ('3', json.dumps({'preparationId':'p','packageDigest':'p','environmentDigest':'e','deadline':'d'}), {'rawMxSmi': 'x' * 32768})]:
            with self.subTest(descriptor=descriptor), patch.dict(os.environ, {}, clear=True), \
                 patch.object(runner.os, 'fdopen') as opened, patch.object(runner.os, 'close') as closed:
                if descriptor is not None: os.environ['OPERATOR_PREPARATION_OBSERVATION_FD'] = descriptor
                if raw is not None: os.environ['OPERATOR_PREPARATION_OBSERVATION_BINDING'] = raw
                runner._write_preparation_observation(observation)
                opened.assert_not_called()
                if descriptor == '3': closed.assert_called_once_with(3)
                else: closed.assert_not_called()


class PreparationExpectedEnvironmentTests(unittest.TestCase):
    """Full pre-import identity protocol; every target/device operation is a CPU double."""
    def observed_fixture(self):
        return {"vendor":"metax", "deviceIndex":0, "deviceName":"MetaX C500 CPU fixture",
                "versions":dict(POLICY), "pythonExecutable":"/CPU/python", "mxSmiExecutable":"/CPU/mx-smi",
                "compilerExecutable":None, "timer":{"kind":"maca-torch-event", "validated":True},
                "runnerDigest":"sha256:"+"1"*64, "fixedEngineDigest":"sha256:"+"2"*64,
                "extraIdentity":{"number":1, "flag":True}, "rawMxSmi":"CPU load text, deliberately unbound"}

    def invoke(self, expected_json, observed=None, via_cli=False):
        observed = self.observed_fixture() if observed is None else observed
        events=[]
        with tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500') as directory:
            root=Path(directory)
            for name in ('run.py','oracle.py'):
                (root/name).write_text('def run(inputs): return inputs\n',encoding='utf8')
            def observed_probe(**kwargs): events.append('probe'); return observed
            def frame(value): self.assertEqual(value,observed); events.append('frame')
            def load(file,*args,**kwargs):
                events.append(file.name)
                def smoke(inputs): events.append('smoke'); return inputs
                def inputs(): events.append('inputs'); return [{'name':'primary','inputs':{}}]
                return types.SimpleNamespace(run=smoke,get_benchmark_inputs=inputs)
            observer=types.SimpleNamespace(install=lambda:events.append('install'),receipt=lambda:{'satisfied':True,'required':False,'artifacts':[]},close=lambda:events.append('close'))
            args=argparse.Namespace(versions_json=json.dumps(POLICY),mx_smi=None,compiler=None,package_root=str(root),run_py=str(root/'run.py'),oracle_py=str(root/'oracle.py'),native_sources_json=None,expected_environment_observation_json=expected_json)
            with patch.dict(os.environ,{},clear=True),patch.object(runner,'probe_runtime',side_effect=observed_probe), \
                 patch.object(runner,'_write_preparation_observation',side_effect=frame),patch.object(runner,'NativeLoadObserver',return_value=observer), \
                 patch.object(runner,'load_operator',side_effect=load),patch.dict(sys.modules,{'torch':types.SimpleNamespace(cuda=types.SimpleNamespace(synchronize=lambda:events.append('sync')))}):
                if via_cli:
                    argv=['runner.py','--stage','prepare-package','--package-root',str(root),'--run-py',str(root/'run.py'),'--oracle-py',str(root/'oracle.py'),'--versions-json',json.dumps(POLICY),'--expected-environment-observation-json',expected_json]
                    stdout,stderr=io.StringIO(),io.StringIO()
                    with patch.object(sys,'argv',argv),redirect_stdout(stdout),redirect_stderr(stderr): status=runner.main()
                    self.assertEqual(status,0,stderr.getvalue()); record=json.loads(stdout.getvalue())
                else:
                    try:record={'status':'ready','buildLoad':runner.prepare_package(args)}
                    except runner.C500Error as error:record={'status':'failed','error':error.record}
        return record,events

    def test_full_matching_identity_probes_then_frames_before_original_import_and_smoke(self):
        expected={k:v for k,v in self.observed_fixture().items()if k!='rawMxSmi'}
        record,events=self.invoke(json.dumps(expected),via_cli=True)
        self.assertEqual(record['status'],'ready')
        self.assertEqual(events,['probe','frame','install','oracle.py','run.py','inputs','smoke','sync','close'])
        self.assertEqual(record['buildLoad']['targetProbe']['rawMxSmi'],'CPU load text, deliberately unbound')

    def test_every_nonvolatile_identity_field_must_match_before_any_frame_or_entry_import(self):
        original=self.observed_fixture();expected={k:v for k,v in original.items()if k!='rawMxSmi'}
        cases={
          'vendor':{**expected,'vendor':'foreign'},'deviceIndex':{**expected,'deviceIndex':1},
          'deviceName':{**expected,'deviceName':'different C500 identity'},
          'versions':{**expected,'versions':{**POLICY,'driver':'different'}},
          'python':{**expected,'pythonExecutable':'/different/python'},'smi':{**expected,'mxSmiExecutable':'/different/smi'},
          'compiler':{**expected,'compilerExecutable':'/different/compiler'},
          'timer':{**expected,'timer':{**expected['timer'],'kind':'foreign-event'}},
          'runner':{**expected,'runnerDigest':'sha256:'+'3'*64},'engine':{**expected,'fixedEngineDigest':'sha256:'+'4'*64},
          'extraNested':{**expected,'extraIdentity':{'number':2,'flag':True}},
          'boolIsNotNumber':{**expected,'timer':{'kind':'maca-torch-event','validated':1}},
          'numberIsNotBool':{**expected,'extraIdentity':{'number':True,'flag':True}},
          'missingField':{k:v for k,v in expected.items()if k!='pythonExecutable'},'extraField':{**expected,'unknownIdentity':True},
        }
        for name,wanted in cases.items():
            with self.subTest(field=name):
                record,events=self.invoke(json.dumps(wanted),copy.deepcopy(original))
                self.assertEqual(record['status'],'failed')
                self.assertEqual(record['error']['code'],'PACKAGE_ENVIRONMENT_CHANGED')
                self.assertEqual(events,['probe'],'environment rejection precedes frame and both frozen entry imports')

    def test_invalid_expected_json_is_rejected_and_raw_load_text_is_the_only_excluded_field(self):
        for expected in ('invalid','[]','null'):
            with self.subTest(expected=expected):
                record,events=self.invoke(expected)
                self.assertEqual(record['status'],'failed');self.assertEqual(record['error']['code'],'PACKAGE_ENVIRONMENT_CHANGED');self.assertEqual(events,['probe'])
        observed=self.observed_fixture();expected={k:v for k,v in observed.items()if k!='rawMxSmi'}
        observed['rawMxSmi']='different CPU load noise'
        record,events=self.invoke(json.dumps(expected),observed)
        self.assertEqual(record['status'],'ready');self.assertEqual(events[0:2],['probe','frame'])


class ExperienceEvidenceTests(unittest.TestCase):
    def test_bound_success_and_conflicts(self):
        # Explicit CPU records: this tests producer identity, not live hardware.
        payload = {"purpose": "candidate", "missionId": "MIS", "requestId": "RUN",
                   "candidate": {"id": "CAND", "digest": "sha256:" + "a" * 64}}
        package = {key: "sha256:" + value * 64 for key, value in
                   (("packageDigest", "b"), ("environmentDigest", "c"), ("acceptanceDigest", "d"))}
        result = {"status": "completed", "correctness": {"status": "passed", "passed": True}, "benchmark": [{}],
                  "environment": {"liveHardware": True, "targetProbe": {"vendor": "metax", "deviceName": "CPU C500 fixture",
                      "versions": {"driver": "fixture-driver", "maca": "fixture-maca"}}}}
        evidence = runner._experience_evidence(result, payload, package)
        self.assertEqual(evidence["hardware"], "C500")
        self.assertEqual(evidence["patchDigest"], payload["candidate"]["digest"])
        self.assertNotIn("verified", evidence)
        self.assertNotIn("architecture", evidence)
        import copy
        for key, value in (("status", "failed"), ("benchmark", [])):
            changed = copy.deepcopy(result); changed[key] = value
            self.assertIsNone(runner._experience_evidence(changed, payload, package))
        changed = copy.deepcopy(result); changed["environment"]["targetProbe"]["testDouble"] = True
        self.assertIsNone(runner._experience_evidence(changed, payload, package))
        self.assertIsNone(runner._experience_evidence(result, {**payload, "purpose": "baseline"}, package))
        self.assertIsNone(runner._experience_evidence(result, payload, {**package, "packageDigest": "missing"}))



class RawSampleEvidenceTests(unittest.TestCase):
    """CPU observations; no synthetic value establishes device stability."""
    setUp = RunnerTests.setUp
    task_fixture = RunnerTests.task_fixture

    def assert_no_samples(self, value):
        if isinstance(value, dict):
            self.assertNotIn('valuesUs', value)
            for child in value.values(): self.assert_no_samples(child)
        elif isinstance(value, list):
            for child in value: self.assert_no_samples(child)

    def trajectory(self, capture, failure=None):
        events, records, positions = [], [], []
        class Timer(CudaDouble):
            def __init__(self): super().__init__(); self.count=0; self.sample=0
            def Event(self, **kwargs):
                owner=self; ordinal=self.count; self.count+=1
                events.append(('created',ordinal))
                class Recorded(Event):
                    def record(self): events.append(('record',ordinal))
                    def synchronize(self): events.append(('end-sync',ordinal))
                    def elapsed_time(self,end):
                        events.append(('elapsed',ordinal)); owner.sample+=1
                        if failure=='invalid' and owner.sample==2: return float('nan')
                        return (.003,.001,.002)[(owner.sample-1)%3]
                return Recorded(owner,**kwargs)
            def synchronize(self): events.append(('device-sync',))
        torch=torch_double(); torch.cuda=Timer(); calls=0
        def invoke(inputs):
            nonlocal calls
            calls+=1; events.append(('invoke',calls))
            if failure=='invoke' and calls==4: raise RuntimeError('CPU partial sample fault')
            return inputs['gpu']
        def sink(record):
            self.assertEqual(record['status'],'started'); self.assertEqual(record['valuesUs'],[])
            self.assertNotIn('summary',record); records.append(record); positions.append(len(events))
        warmup,repeats=(2,3) if failure else (50,200)
        result,error=None,None
        try:
            result=runner.benchmark_one(types.SimpleNamespace(run=invoke),torch,{'gpu':DeviceTensorDouble()},
                warmup,repeats,max_settlements=2,**({'sample_sink':sink} if capture else {}))
        except runner.C500Error as caught: error=caught.record
        return result,error,events,records,positions

    def test_sink_preserves_every_event_invocation_and_unsorted_values(self):
        plain,plain_error,expected,_,_=self.trajectory(False)
        actual,error,events,records,positions=self.trajectory(True)
        self.assertIsNone(plain_error); self.assertIsNone(error)
        self.assertEqual(actual,plain); self.assertEqual(events,expected)
        self.assertEqual(len(records),2)
        self.assertEqual(sum(e[0]=='invoke' for e in events),500)
        self.assertEqual(sum(e[0]=='created' for e in events),2)
        for n,(record,position) in enumerate(zip(records,positions)):
            self.assertEqual(events[position][0],'invoke')
            self.assertEqual(record['status'],'completed')
            self.assertEqual((record['warmup'],record['repeats']),(50,200))
            self.assertEqual(record['valuesUs'],[(3.,1.,2.)[(n*200+j)%3] for j in range(200)])
            self.assertNotEqual(record['valuesUs'],sorted(record['valuesUs']))
            self.assertEqual(record['summary'],actual['measurementEvidence']['settlements'][n])
        self.assert_no_samples(actual)

    def test_partial_invalid_keep_original_error_and_trajectory(self):
        for failure in ('invoke','invalid'):
            with self.subTest(failure=failure):
                _,expected_error,expected,_,_=self.trajectory(False,failure)
                actual,error,events,records,_=self.trajectory(True,failure)
                self.assertIsNone(actual); self.assertEqual(error,expected_error); self.assertEqual(events,expected)
                self.assertEqual(len(records),1); record=records[0]
                self.assertEqual(record['status'],'partial'); self.assertEqual(record['valuesUs'],[3.])
                self.assertEqual(record['error']['code'],error['code'])
                self.assertEqual(record['error']['message'],error['message'])
                self.assertNotIn('summary',record)
                if failure=='invalid': self.assertIsInstance(record['invalidValue'],str)

    def full_fixture(self,directory,candidate=None):
        root,env,args=self.task_fixture(directory,candidate or "def run(x): return x['x'] + 1\n")
        task=json.loads((root/'task.json').read_text('utf-8'))
        oracle=task['payload']['oracleRunPy'].replace(
            "{'name': 'small', 'inputs': {'x': 2, 'gpu': torch.Tensor()}}]",
            "{'name': 'small', 'inputs': {'x': 2, 'gpu': torch.Tensor()}}, {'name': 'boundary', 'inputs': {'x': 3, 'gpu': torch.Tensor()}}]")
        task['taskId']='CPU-raw-sample-task'
        task['deadlineAt']=(datetime.datetime.now(datetime.timezone.utc)+datetime.timedelta(minutes=5)).isoformat()
        task['matrix'].update(warmup=50,repeats=200,settleTolerance=.02,maxSettlements=8)
        task['matrix']['testSpec']['benchmark']['requiredProfiles']=['large','small','boundary']
        task['payload']['oracleRunPy']=oracle
        task['payload']['semanticBinding']={'CPU':'immutable-task-fixture'}
        (root/'oracle.py').write_bytes(oracle.encode())
        (root/'task.json').write_text(json.dumps(task),encoding='utf-8')
        return root,env,args,task

    def run_private(self,args,path):
        private_args=argparse.Namespace(**{**vars(args),'result_json':str(path)})
        with patch.dict(sys.modules,{'torch':torch_double()}):
            return runner.run_task(private_args,probe=lambda *a,**kw:{**probe(torch_double()),'testDouble':True},
                collect_diagnostics=False)

    def test_null_stopping_policy_uses_actual_host_role_bytes_and_entrypoints(self):
        # Real run_task -> shared _run -> existing profile wrapper. All device
        # ports remain CPU doubles; submitted flags never choose the policy.
        cases = [
            ('baseline', True, {'candidate':'run','reference':'run','sharedInputs':True}, True),
            ('candidate', True, {'candidate':'run','reference':'run','sharedInputs':True}, False),
            (None, True, {'candidate':'run','reference':'run','sharedInputs':True}, False),
            ('baseline', False, {'candidate':'run','reference':'run','sharedInputs':True}, False),
            ('baseline', True, {'candidate':'run','reference':'reference','sharedInputs':True}, False),
            ('baseline', True, {'candidate':'run','reference':'run','sharedInputs':1}, False),
        ]
        for purpose, same_source, entrypoints, expected in cases:
            with self.subTest(purpose=purpose,same_source=same_source,entrypoints=entrypoints), \
                    tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500') as directory:
                root,env,args,task=self.full_fixture(directory)
                if same_source:
                    task['payload']['runPy']=task['payload']['oracleRunPy']
                    (root/'run.py').write_bytes(task['payload']['runPy'].encode())
                if purpose is not None: task['payload']['purpose']=purpose
                task['payload']['require_null_comparison']=not expected
                task['payload']['sameImplementation']=not expected
                task['payload']['measurementBinding']={'benchmarkEntrypoints':{
                    'candidate':'run','reference':'run','sharedInputs':not expected}}
                (root/'task.json').write_text(json.dumps(task),encoding='utf-8')
                deadline=task['deadlineAt'];observed=[];original=base._benchmark_inputs
                (root/'measurement-phase').mkdir()
                def capture(module,runtime,profiles,warmup,repeats,oracle_module=None,**opts):
                    observed.append(dict(opts))
                    return original(module,runtime,profiles,warmup,repeats,oracle_module,**opts)
                with patch.dict(os.environ,env),patch.dict(sys.modules,{'torch':torch_double()}), \
                        patch.object(base,'_benchmark_inputs',side_effect=capture), \
                        patch.object(base,'_benchmark_entrypoints',return_value=entrypoints):
                    code=self.run_private(args,root/'measurement-phase/result.json')
                self.assertEqual(len(observed),3)
                self.assertTrue(all(x['require_null_comparison'] is expected for x in observed))
                self.assertTrue(all(x['settle_tolerance']==.02 and x['max_settlements']==8 for x in observed))
                result=json.loads((root/'measurement-phase/result.json').read_text('utf-8'))
                actual_run_entrypoints=entrypoints == {'candidate':'run','reference':'run','sharedInputs':True}
                self.assertEqual(code,0 if actual_run_entrypoints else 1)
                if code == 0:
                    self.assertEqual(result['correctness']['executedCases'],24)
                    self.assertEqual(len(result['measurementSamples']['batches']),12)
                    for row in result['benchmark']:
                        self.assertEqual(row['samples'],200);self.assertEqual(row['warmup'],50)
                        self.assertEqual(row['settlements'],2)
                        self.assertEqual('stoppingRule' in row['measurementEvidence']['pairing'],expected)
                self.assertEqual(json.loads((root/'task.json').read_text('utf-8'))['deadlineAt'],deadline)

    def test_private_capture_formal_equality_and_abba_identity(self):
        with tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500') as directory:
            root,env,args,task=self.full_fixture(directory)
            task['payload']['measurementBinding']={'benchmarkEntrypoints':{'candidate':'reference','reference':'forged','sharedInputs':False}}
            task['payload']['sameImplementation']=True
            (root/'task.json').write_text(json.dumps(task),encoding='utf-8')
            with patch.dict(os.environ,env),patch.dict(sys.modules,{'torch':torch_double()}), \
                    patch.object(base.time,'perf_counter',return_value=100.):
                self.assertEqual(runner.run_task(args,probe=lambda *a,**kw:{**probe(torch_double()),'testDouble':True}),0)
                ordinary=json.loads((root/'result.json').read_text('utf-8'))
                (root/'measurement-phase').mkdir()
                self.assertEqual(self.run_private(args,root/'measurement-phase/result.json'),0)
            private=json.loads((root/'measurement-phase/result.json').read_text('utf-8'))
            self.assert_no_samples(ordinary); self.assertNotIn('measurementSamples',ordinary)
            for key in ('correctness','benchmark','timing','measurementBinding'):
                self.assertEqual(private[key],ordinary[key],key)
            raw=private['measurementSamples']
            self.assertEqual(raw['schemaVersion'],'operator-studio.measurement-samples/v1')
            self.assertTrue(raw['advisoryOnly']); self.assertFalse(raw['publishable'])
            self.assertEqual(raw['status'],'complete')
            self.assertEqual(raw['binding'],private['measurementBinding'])
            self.assertEqual(private['measurementBinding']['benchmarkEntrypoints'],
                {'candidate':'run','reference':'run','sharedInputs':True})
            self.assertEqual(private['measurementBinding'], {
                'candidateSourceDigest':runner._sha(root/'run.py'), 'oracleDigest':runner._sha(root/'oracle.py'),
                'binding':base._diagnostics_binding(task),
                'benchmarkEntrypoints':{'candidate':'run','reference':'run','sharedInputs':True}})
            self.assertEqual(raw['taskId'],task['taskId'])
            self.assertEqual(raw['semanticBinding'],task['payload']['semanticBinding'])
            self.assertEqual(raw['executionPackage'],private['executionPackage'])
            self.assertEqual(raw['bounds'],{'profiles':['large','small','boundary'],'roles':['reference','candidate'],
                'warmup':50,'repeats':200,'maxSettlementsPerRole':8,'maxBatches':48,'maxSamples':9600})
            self.assertEqual(len(raw['batches']),12)
            for n,b in enumerate(raw['batches']):
                self.assertEqual(b['profile'],('large','small','boundary')[n//4])
                self.assertEqual(b['role'],('reference','candidate','candidate','reference')[n%4])
                self.assertEqual(b['ordinal'],n+1); self.assertEqual(b['settlementOrdinal'],(1,1,2,2)[n%4])
                self.assertEqual(b['status'],'completed'); self.assertEqual(b['valuesUs'],[2.]*200)
                self.assertEqual((b['warmup'],b['repeats']),(50,200))
                self.assertEqual(b['summary']['samples'],200)
            self.assertEqual(sum(len(b['valuesUs']) for b in raw['batches']),2400)

    def test_private_terminal_replay_is_byte_preserving(self):
        with tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500') as directory:
            root,env,args,_=self.full_fixture(directory)
            private=root/'measurement-phase/result.json'; private.parent.mkdir()
            old=b'{"status":"failed","measurementSamples":{"status":"partial","valuesUs":[7]}}'
            private.write_bytes(old)
            private_args=argparse.Namespace(**{**vars(args),'result_json':str(private)})
            with patch.dict(os.environ,env):
                code=runner.run_task(private_args,probe=lambda *a,**kw:self.fail('replay must not probe'),collect_diagnostics=False)
            self.assertEqual(code,1); self.assertEqual(private.read_bytes(),old)

    def test_capture_bound_rejects_extra_recorded_values(self):
        original=runner.benchmark_one
        def corrupt(module,torch,inputs,warmup,repeats,**options):
            records=[]; sink=options.get('sample_sink')
            self.assertIsNotNone(sink,'private measurement must attach capture sink')
            def capture(record): records.append(record); sink(record)
            stats=original(module,torch,inputs,warmup,repeats,**{**options,'sample_sink':capture})
            records[-1]['valuesUs'].append(2.)  # CPU port corruption; no extra device invocation.
            return stats
        with tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500') as directory:
            root,env,args,_=self.full_fixture(directory)
            private=root/'measurement-phase/result.json'; private.parent.mkdir()
            with patch.dict(os.environ,env),patch.object(runner,'benchmark_one',side_effect=corrupt):
                self.assertEqual(self.run_private(args,private),1)
            result=json.loads(private.read_text('utf-8'))
            self.assertEqual(result['error']['code'],'METAX_C500_SAMPLE_EVIDENCE_LIMIT')
            self.assertEqual(result['benchmark'],[])

    def test_coordinator_only_projects_private_observation_on_all_terminal_paths(self):
        broken=("COUNT = 0\ndef run(x):\n global COUNT\n COUNT += 1\n"
                " if COUNT > 81: raise RuntimeError('CPU partial benchmark fault')\n return x['x'] + 1\n")
        for condition in ('success','partial','not_run','failed_missing_raw','exit137','unreleased','missing_raw','wrong_binding'):
            candidate=broken if condition=='partial' else (
                "def run(x): raise NameError('CPU correctness fault')\n" if condition in ('not_run','failed_missing_raw') else None)
            with self.subTest(condition=condition),tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500') as directory:
                root,env,args,task=self.full_fixture(directory,candidate); seen=[]
                def execute(argv,cwd,stdout,stderr,timeout):
                    private=Path(argv[argv.index('--result-json')+1])
                    code=self.run_private(args,private); record=json.loads(private.read_text('utf-8'))
                    if condition in ('missing_raw','failed_missing_raw'): record.pop('measurementSamples',None)
                    if condition=='wrong_binding': record['measurementSamples']['binding']['candidateSourceDigest']='wrong'
                    if condition in ('missing_raw','failed_missing_raw','wrong_binding'): base._write_json_atomic(private,record)
                    seen.append(record)
                    return {'exitCode':137 if condition=='exit137' else code,'timedOut':False,
                        'resourceRelease':{'confirmed':condition!='unreleased'}}
                class Collector:
                    def __init__(self,*args): pass
                    def collect(self,kind):
                        return {'status':'not_requested','source':'unavailable','real':False,'simulated':False,
                            'attempted':False,'code':'CPU fixture'}
                with patch.dict(os.environ,env),patch.dict(sys.modules,{'torch':None}):
                    code=runner.run_coordinated(args,execute=execute,collector_type=Collector)
                result=json.loads((root/'result.json').read_text('utf-8'))
                self.assertEqual(code,0 if condition=='success' else 1,result.get('error')); self.assert_no_samples(result)
                if condition=='success':
                    self.assertEqual(result['measurementBinding'],seen[0]['measurementBinding'])
                    self.assertEqual(result['measurementBinding']['benchmarkEntrypoints'],
                        {'candidate':'run','reference':'run','sharedInputs':True})
                elif condition in ('partial','not_run','failed_missing_raw'):
                    self.assertNotIn('benchmarkEntrypoints',result.get('measurementBinding',{}),
                        'partial/correctness-only observations cannot mint formal entrypoint facts')
                public=result['measurementSamples']
                self.assertTrue(public['advisoryOnly']); self.assertFalse(public['publishable'])
                self.assertEqual(public['scope'],'observation-only-not-gate'); self.assertNotIn('batches',public)
                self.assertEqual(public['artifact'],{'path':'measurement-phase/result.json',
                    'sha256':runner._sha(root/'measurement-phase/result.json')})
                if condition in ('missing_raw','wrong_binding'):
                    self.assertEqual(result['error']['code'],'METAX_C500_SAMPLE_EVIDENCE_INVALID')
                    self.assertEqual(result['benchmark'],[]); continue
                if condition=='unreleased':
                    self.assertEqual(public['status'],'unvalidated')
                    self.assertIsNone(public['batchCount']); self.assertIsNone(public['sampleCount'])
                    self.assertEqual(result['error']['code'],'METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED')
                    self.assertEqual(result['benchmark'],[])
                    continue
                if condition=='failed_missing_raw':
                    self.assertEqual(public['status'],'unavailable')
                    self.assertIsNone(public['batchCount']); self.assertIsNone(public['sampleCount'])
                    self.assertEqual(result['error'],seen[0]['error'])
                    self.assertEqual(result['benchmark'],[])
                    continue
                raw=seen[0]['measurementSamples']
                self.assertEqual(public['batchCount'],len(raw['batches']))
                self.assertEqual(public['sampleCount'],sum(len(b['valuesUs']) for b in raw['batches']))
                if condition=='partial':
                    self.assertEqual(result['error'],seen[0]['error'])
                    self.assertIn('CPU partial benchmark fault',result['error']['message'])
                    self.assertEqual(raw['status'],'partial'); self.assertEqual(raw['batches'][-1]['role'],'candidate')
                    self.assertEqual(raw['batches'][-1]['status'],'partial')
                    self.assertEqual(raw['batches'][-1]['valuesUs'],[2.]*7)
                    self.assertEqual(public['sampleCount'],207); self.assertEqual(result['correctness']['passedCases'],24)
                elif condition=='not_run':
                    self.assertEqual(result['error'],seen[0]['error'])
                    self.assertEqual(raw['status'],'not_run'); self.assertEqual(raw['batches'],[])
                    self.assertEqual(public['status'],'not_run')
                    self.assertEqual((public['batchCount'],public['sampleCount']),(0,0))
                else:
                    self.assertEqual(raw['status'],'complete'); self.assertEqual(public['sampleCount'],2400)



class ReportedArchitectureTests(unittest.TestCase):
    """Frozen contract CPU ports: a namespaced API label proves no ISA or capability."""
    setUp = RunnerTests.setUp
    task_fixture = RunnerTests.task_fixture

    def with_properties(self, properties, device=3):
        torch = torch_double()
        calls = []
        torch.cuda.current_device = lambda: self.fail('explicit device must not switch to current device')
        torch.cuda.get_device_name = lambda index: calls.append(('name', index)) or 'MetaX C500'
        torch.cuda.get_device_properties = lambda index: calls.append(('properties', index)) or properties
        result = runner.probe_runtime(torch, device=device, version_policy=POLICY, mx_smi='/fixture/mx-smi',
            run=lambda *a, **k: types.SimpleNamespace(returncode=0, stdout=SMI, stderr=''), system=lambda: 'Linux')
        return result, calls

    def test_same_device_exact_raw_value_and_mx_priority(self):
        alias_reads = []
        class Properties:
            @property
            def mxArchName(self): return 'Xcore_15.0-A'
            @property
            def gcnArchName(self):
                alias_reads.append('gcn')
                return 'IgnoredAliasMustNotBeRead'
        observed, calls = self.with_properties(Properties())
        self.assertEqual(calls, [('name', 3), ('properties', 3)])
        self.assertEqual(alias_reads, [], 'preferred mx presence must not inspect the alias at all')
        self.assertEqual(observed['architecture'], 'metax-reported-mxarchname-xcore_15.0-a')
        self.assertEqual(observed['architectureObservation'], {
            'schemaVersion': 'operator-studio.metax-reported-architecture/v1',
            'source': 'torch.cuda.get_device_properties', 'deviceIndex': 3,
            'field': 'mxArchName', 'value': 'Xcore_15.0-A'})
        self.assertEqual(observed['deviceIndex'], 3)
        self.assertEqual(observed['versions']['driver'], POLICY['driver'])
        self.assertNotIn('capabilities', observed)
        self.assertNotEqual(observed['architecture'], 'sm86')

    def test_fallback_only_when_mx_attribute_is_absent(self):
        class Missing:
            @property
            def mxArchName(self): raise AttributeError('this SDK does not expose mxArchName')
            gcnArchName = 'GCN_9.0'
        observed, _ = self.with_properties(Missing())
        self.assertEqual(observed['architecture'], 'metax-reported-gcnarchname-gcn_9.0')
        self.assertEqual(observed['architectureObservation']['field'], 'gcnArchName')
        for failure in (None, '', ' invalid', 86, False, ['Xcore'], RuntimeError('unavailable')):
            alias_reads = []
            class Invalid:
                @property
                def mxArchName(self):
                    if isinstance(failure, Exception): raise failure
                    return failure
                @property
                def gcnArchName(self):
                    alias_reads.append('gcn')
                    return 'ValidFallbackMustNotBeRead'
            with self.subTest(failure=repr(failure)):
                result, _ = self.with_properties(Invalid())
                self.assertNotIn('architecture', result)
                self.assertNotIn('architectureObservation', result)
                self.assertEqual(alias_reads, [], 'invalid present mx cannot hide its failure by reading the other field')

    def test_whole_ascii_token_and_label_bound_not_sanitized(self):
        # Prefix length is part of the public contract; both exact-bound fields are exercised.
        for field in ('mxArchName', 'gcnArchName'):
            available = 64 - len('metax-reported-' + field.lower() + '-')
            good = 'A' + 'b' * (available - 1)
            observed, _ = self.with_properties(types.SimpleNamespace(**{field: good}))
            self.assertEqual(len(observed['architecture']), 64)
            for value in ('A' + 'b' * available, ' Xcore', 'Xcore ', 'Xcore\n', 'Xcore/15',
                          'Xcore:15', '_Xcore', '15Xcore', 'Xcore中', 'Xcore\x00', '', None, 15):
                with self.subTest(field=field, value=repr(value)):
                    observed, _ = self.with_properties(types.SimpleNamespace(**{field: value}))
                    self.assertNotIn('architecture', observed)
                    self.assertNotIn('architectureObservation', observed)

    def test_property_api_failure_and_missing_never_infer_from_other_facts(self):
        for mode in ('missing', 'raises', 'not-callable', 'unreported'):
            torch = torch_double()
            torch.cuda.get_device_capability = lambda *_: self.fail('capability is not an architecture field')
            torch.cuda.get_device_name = lambda *_: 'MetaX C500 XCORE1500'
            if mode == 'raises':
                def unavailable(_): raise RuntimeError('SDK property API unavailable')
                torch.cuda.get_device_properties = unavailable
            elif mode == 'not-callable': torch.cuda.get_device_properties = 'xcore1500'
            elif mode == 'unreported':
                torch.cuda.get_device_properties = lambda _: types.SimpleNamespace(major=15, minor=0, name='xcore1500')
            with self.subTest(mode=mode):
                result = probe(torch)
                self.assertNotIn('architecture', result)
                self.assertNotIn('architectureObservation', result)
        torch = torch_double(); torch.cuda.Event = None
        torch.cuda.get_device_properties = lambda *_: self.fail('optional field cannot replace primary timer failure')
        with self.assertRaises(runner.C500Error) as caught: probe(torch)
        self.assertEqual(caught.exception.record['code'], 'METAX_C500_TIMER_UNSUPPORTED')

    def test_wrapper_environment_mirror_preserves_full_probe_and_no_authority_upgrade(self):
        observed, _ = self.with_properties(types.SimpleNamespace(mxArchName='Xcore_15.0-A'))
        for bad in (False, True):
            with tempfile.TemporaryDirectory(dir=ROOT/'tools/metax-c500') as directory:
                candidate = "def run(x): return x['x'] + 99\n" if bad else "def run(x): return x['x'] + 1\n"
                root, env, args = self.task_fixture(directory, candidate)
                with patch.dict(os.environ, env), patch.dict(sys.modules, {'torch': torch_double()}):
                    status = runner.run_task(args, probe=lambda *a, **kw: {**observed, 'testDouble': True})
                result = json.loads((root/'result.json').read_text('utf-8'))
                self.assertEqual(status, 1 if bad else 0)
                self.assertEqual(result['environment']['architecture'], observed['architecture'])
                self.assertEqual(result['environment']['targetProbe'], {**observed, 'testDouble': True})
                self.assertFalse(result['environment']['liveHardware'])
                self.assertFalse(result['publishable'])
                self.assertNotIn('experienceEvidence', result, 'CPU double cannot acquire live experience authority')
        payload = {'purpose': 'candidate', 'missionId': 'MIS_ARCH', 'requestId': 'RUN_ARCH',
                   'candidate': {'id': 'CAND_ARCH', 'digest': 'sha256:' + 'a'*64}}
        package = {key: 'sha256:' + value*64 for key, value in
                   (('packageDigest','b'), ('environmentDigest','c'), ('acceptanceDigest','d'))}
        result = {'status':'completed', 'correctness':{'status':'passed','passed':True}, 'benchmark':[{}],
                  'environment':{'liveHardware':True, 'architecture':observed['architecture'], 'targetProbe':observed}}
        evidence = runner._experience_evidence(result, payload, package)
        self.assertEqual(evidence['architecture'], observed['architecture'])
        self.assertNotIn('verified', evidence)
        for mutate in (lambda value: value.update(status='failed'), lambda value: value.update(benchmark=[]),
                       lambda value: value['environment']['targetProbe'].update(testDouble=True)):
            changed=copy.deepcopy(result); mutate(changed)
            self.assertIsNone(runner._experience_evidence(changed, payload, package))

class InterleavedCoordinatorContractTests(unittest.TestCase):
    """Observation routing uses owned-process doubles, never a GPU/Agent."""

    setUp = RunnerTests.setUp
    task_fixture = RunnerTests.task_fixture

    def prepare_task(self, root, *, analysis=False):
        task = json.loads((root / 'task.json').read_text('utf-8'))
        deadline = (datetime.datetime.now(datetime.timezone.utc) + datetime.timedelta(minutes=5)).isoformat()
        task.update(taskId='interleaved-coordinator-fixture', deadlineAt=deadline)
        source = "# CPU fixture comparison\ndef run(x): return x['x'] + 1\n"
        task['payload'].update(purpose='analysis' if analysis else 'candidate', deadline=deadline,
            tracer={'enabled': analysis}, profiler={'enabled': False}, diagnosticsPlan={
                'schemaVersion': 'operator-studio.diagnostic-plan/v1', 'policy': 'on-demand',
                'profile': 'large', 'tools': ['tracer'] if analysis else [], 'budgetMs': 180000,
                'reproducibility': {'enabled': True, 'mode': 'candidate-interleaved/v1',
                    'order': 'ABBA-BAAB', 'budgetMs': 45000, 'comparisonSource': {
                        'schemaVersion': 'operator-studio.diagnostic-comparison-source/v1',
                        'runPy': source, 'sourceDigest': 'sha256:' + hashlib.sha256(source.encode()).hexdigest(),
                        'origin': {'sourceProjectId': 'fixture-project', 'importedHead': 'a' * 40,
                                   'snapshotDigest': 'sha256:' + 'b' * 64,
                                   'sourceDigest': 'sha256:' + 'c' * 64}}}})
        if analysis:
            task['payload'].update(analysisOnly=True, checks=['diagnostics'], analysisSource={
                'queueTaskId': 'retained-queue-fixture', 'backendTaskId': 'retained-backend-fixture',
                'candidateSourceDigest': runner._sha(root / 'run.py')})
        base._write_json_atomic(root / 'task.json', task)
        return task

    def test_analysis_only_cannot_enable_candidate_interleaved_mode(self):
        with tempfile.TemporaryDirectory(dir=ROOT / 'tools/metax-c500') as directory:
            root, env, args = self.task_fixture(directory)
            self.prepare_task(root, analysis=True)
            def execute(*args): self.fail('analysis-only comparison must be refused before any owned execution')
            with patch.dict(os.environ, env), patch.dict(sys.modules, {'torch': None}):
                self.assertEqual(runner.run_coordinated(args, execute=execute), 1)
            result = json.loads((root / 'result.json').read_text('utf-8'))
            self.assertTrue(result['analysisOnly'])
            self.assertEqual(result['benchmark'], [])
            self.assertEqual(result['correctness']['status'], 'not_run')
            self.assertEqual(result['error']['code'], 'METAX_C500_ANALYSIS_CONTRACT_INVALID')

    def test_post_measurement_observer_receives_original_runner_correctness_defaults(self):
        with tempfile.TemporaryDirectory(dir=ROOT / 'tools/metax-c500') as directory:
            root, env, args = self.task_fixture(directory)
            self.prepare_task(root)
            args.atol, args.rtol = .0003, .0004
            forwarded, formal = [], []
            def collect(task, task_dir, candidate, oracle, expected, collector, runner_port, *, execute, correctness_defaults):
                forwarded.append(correctness_defaults)
                self.assertTrue((root / 'measurement-phase' / 'execution.json').exists())
                self.assertNotEqual(candidate, oracle)
                return {'status': 'not_requested', 'attempted': False, 'advisoryOnly': True,
                        'publishable': False, 'usableForOptimization': False}
            observer = types.SimpleNamespace(requested=lambda task: True, collect=collect)
            def execute(argv, cwd, stdout, stderr, timeout):
                self.assertIn('--stage', argv, 'this fixture permits only the formal measurement child')
                private = Path(argv[argv.index('--result-json') + 1])
                child_args = argparse.Namespace(**{**vars(args), 'result_json': str(private)})
                with patch.dict(os.environ, {base.DIAGNOSTICS_MODE_ENV: 'unavailable'}), patch.dict(sys.modules, {'torch': torch_double()}):
                    self.assertEqual(runner.run_task(child_args,
                        probe=lambda *a, **kw: {**probe(torch_double()), 'testDouble': True}, collect_diagnostics=False), 0)
                formal.extend(json.loads(private.read_text('utf-8'))['benchmark'])
                return {'exitCode': 0, 'timedOut': False, 'resourceRelease': {'confirmed': True}}
            with patch.dict(os.environ, env), patch.dict(sys.modules, {'torch': None}), \
                    patch.object(runner, '_reproducibility_module', return_value=observer):
                self.assertEqual(runner.run_coordinated(args, execute=execute), 0)
            result = json.loads((root / 'result.json').read_text('utf-8'))
            self.assertEqual(forwarded, [{'atol': .0003, 'rtol': .0004}])
            self.assertEqual(result['benchmark'], formal)
            self.assertEqual(result['correctness']['passedCases'], 24)
            self.assertFalse(result['publishable'])


if __name__ == "__main__":
    unittest.main()
