"""PyTorch execution port for a qualified Moore Threads MTT S4000."""

import argparse
from collections.abc import Mapping
from contextlib import redirect_stdout
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import platform
import re
import shutil
import subprocess
import sys
from types import SimpleNamespace


BASE_SOURCE = Path(__file__).resolve().parents[1] / "local-c500-runner.py"
TARGET = {"platform": "musa-mtt", "device": "gpu"}
ADAPTER_ID = "python-local-musa"
HARDWARE = "MTT S4000"
TIMER = "musa-event"
PIN_KEYS = {"python", "torch", "torch_musa", "musa", "driver"}


class MusaError(RuntimeError):
    def __init__(self, code, message, phase="probe", role="backend"):
        super().__init__(message)
        self.record = {"code": code, "message": str(message)[:1000], "phase": phase,
                       "role": role, "retryable": False}


def load_module(name, path):
    spec = importlib.util.spec_from_file_location(name, path)
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def version_policy():
    try:
        pins = json.loads(os.environ.get("OPERATOR_MUSA_VERSIONS_JSON", "null"))
    except ValueError as error:
        raise MusaError("MUSA_VERSION_POLICY_INVALID", "Expected JSON version pins.") from error
    if not isinstance(pins, dict) or set(pins) != PIN_KEYS or any(
        not isinstance(value, str) or not value.strip() for value in pins.values()
    ):
        raise MusaError("MUSA_VERSION_POLICY_INVALID", "Pin python, torch, torch_musa, musa and driver.")
    return pins


def runtime_versions(torch, torch_musa):
    def command_output(command):
        return subprocess.run([command], check=True, capture_output=True, text=True, timeout=10).stdout

    gmi = shutil.which("mthreads-gmi")
    if not gmi:
        raise MusaError("MUSA_VERSION_TOOL_UNAVAILABLE", "mthreads-gmi was not found in PATH.")
    driver = re.search(r"\bDriver Version:\s*([0-9][\w.+-]*)", command_output(gmi))
    sdk = str(getattr(torch.version, "musa", ""))
    query = shutil.which("musa_version_query") or shutil.which(
        str(Path(os.environ.get("MUSA_HOME", "/usr/local/musa")) / "bin/musa_version_query"))
    if query:
        toolkit = re.search(r'musa_toolkits\s*:\s*\{\s*"version"\s*:\s*"(\d+\.\d+\.\d+)"',
                            command_output(query))
        if toolkit:
            sdk = toolkit.group(1)
    if not re.fullmatch(r"\d+\.\d+\.\d+", sdk):
        sdk = None
    return {
        "python": platform.python_version(), "torch": str(torch.__version__),
        "torch_musa": str(torch_musa.__version__), "musa": sdk,
        "driver": driver.group(1) if driver else None,
    }


def elapsed_us(start, end):
    end.synchronize()
    value = float(start.elapsed_time(end)) * 1000.0
    if not math.isfinite(value) or value <= 0:
        raise MusaError("MUSA_EVENT_INVALID", "The MUSA event elapsed time must be finite and positive.", "benchmark")
    return value


def discover_runtime():
    if os.environ.get("OPERATOR_HARDWARE_DISABLED") == "1":
        raise MusaError("MUSA_HARDWARE_DISABLED", "Hardware execution is disabled.")
    if os.environ.get("OPERATOR_ALLOW_SHARED_ACCELERATOR") != "1":
        raise MusaError("EXECUTION_ISOLATION_UNAVAILABLE", "MUSA requires explicit shared accelerator development policy.")
    if platform.system() != "Linux":
        raise MusaError("MUSA_PLATFORM_UNSUPPORTED", "The MUSA adapter requires Linux.")
    pins = version_policy()
    import torch
    import torch_musa
    musa = torch.musa
    if not musa.is_available():
        raise MusaError("MUSA_DEVICE_UNAVAILABLE", "torch.musa.is_available() is false.")
    try:
        index = int(os.environ.get("OPERATOR_MUSA_DEVICE_INDEX", musa.current_device()))
    except ValueError as error:
        raise MusaError("MUSA_DEVICE_INDEX_INVALID", "The MUSA logical device index must be an integer.") from error
    if not 0 <= index < musa.device_count():
        raise MusaError("MUSA_DEVICE_INDEX_INVALID", f"Logical device index {index} is not visible.")
    musa.set_device(index)
    device_name = str(musa.get_device_name(index))
    if device_name != HARDWARE:
        raise MusaError("MUSA_DEVICE_MISMATCH", f"Expected {HARDWARE}, observed {device_name!r}.")
    versions = runtime_versions(torch, torch_musa)
    for key, expected in pins.items():
        if versions[key] != expected:
            raise MusaError("MUSA_VERSION_MISMATCH", f"{key}: expected {expected}, observed {versions[key]!r}.")
    device = torch.device("musa", index)
    sample = torch.ones(4096, dtype=torch.float32, device=device)
    stream = musa.current_stream(index)
    start, end = musa.Event(enable_timing=True), musa.Event(enable_timing=True)
    start.record(stream)
    output = sample.add(1)
    end.record(stream)
    elapsed_us(start, end)
    if output.device != device or not torch.equal(output.cpu(), torch.full((4096,), 2.0, dtype=torch.float32)):
        raise MusaError("MUSA_PROBE_OUTPUT_MISMATCH", "The MUSA tensor operation did not return the expected device result.")
    return SimpleNamespace(torch=torch, musa=musa, device=device, live=True, probe={
        "vendor": "moore-threads", "deviceName": device_name, "deviceIndex": index,
        "driverVersion": versions["driver"], "pythonVersion": versions["python"],
        "torchVersion": versions["torch"], "torchMusaVersion": versions["torch_musa"],
        "musaVersion": versions["musa"], "timer": TIMER,
    })


def preflight():
    report = {"status": "ready", "ready": True, "deviceProbed": True, "liveHardware": True, "publishable": False}
    try:
        with redirect_stdout(sys.stderr):
            runtime = discover_runtime()
        report["targetProbe"] = runtime.probe
    except Exception as error:
        normalized = error if isinstance(error, MusaError) else MusaError("MUSA_PROBE_FAILED", str(error))
        report.update(status="blocked", ready=False, deviceProbed=False, liveHardware=False,
                      error=normalized.record)
    print(json.dumps(report), flush=True)
    return 0 if report["ready"] else 1


def digest(content):
    return "sha256:" + hashlib.sha256(content).hexdigest()


def execute(root, candidate, oracle, result_path, *, discover=discover_runtime):
    base = load_module("acagemm_musa_engine", BASE_SOURCE)
    task, runtime, final = {}, None, None
    matrix = {}

    def environment_record(*args, **kwargs):
        record = original_environment(*args, **kwargs)
        probe = runtime.probe if runtime and runtime.live else None
        record.update(runtime="musa-runner/v1", service=ADAPTER_ID, source="local-musa",
                      liveHardware=bool(probe), hardware=HARDWARE if probe else None,
                      executionMode="gpu" if probe else None, targetProbe=probe, publishable=False)
        return record

    original_environment = base._environment_record
    write_json = base._write_json_atomic

    def write_artifact(path, value):
        nonlocal final
        if Path(path) == result_path:
            final = value
        else:
            write_json(path, value)

    def checked_path(path):
        source = path.resolve()
        if not source.is_relative_to(root) or not source.is_file():
            raise MusaError("MUSA_PACKAGE_INPUT_INVALID", f"Missing or unowned package source {path.name!r}.", "preflight", "contract")
        return source

    def check_files(sources):
        for source, expected in sources.items():
            if not source.is_file() or source.read_bytes() != expected:
                raise MusaError("MUSA_PACKAGE_FILE_CHANGED", f"Prepared source {source.name!r} differs from the frozen payload.", "preflight", "contract")

    status = 1
    try:
        result_path.unlink(missing_ok=True)
        task = json.loads((root / "task.json").read_text(encoding="utf-8"))
        if not isinstance(task, dict):
            task = {}
            raise MusaError("MUSA_TASK_INVALID", "Expected a prepared Task object.", "preflight", "contract")
        payload = task.get("payload")
        if not isinstance(payload, dict) or not isinstance(task.get("matrix"), dict):
            raise MusaError("MUSA_TASK_INVALID", "Expected a frozen payload and test matrix.", "preflight", "contract")
        matrix = task["matrix"]
        if (payload.get("target") != TARGET or payload.get("adapter", {}).get("id") != ADAPTER_ID
                or matrix != payload.get("matrix") or payload.get("purpose") not in {"baseline", "candidate"}):
            raise MusaError("MUSA_PACKAGE_TARGET_INVALID", "Expected a frozen MUSA baseline or candidate package.", "preflight", "contract")
        candidate, oracle = checked_path(candidate), checked_path(oracle)
        if candidate.samefile(oracle):
            raise MusaError("MUSA_ORACLE_NOT_INDEPENDENT", "The prepared oracle and candidate must be separate files.", "preflight", "oracle")
        sources = {
            checked_path(root / name): content.encode("utf-8")
            for name, content in payload.get("implementationFiles", {}).items()
        }
        entrypoints = {candidate: payload["runPy"].encode("utf-8"), oracle: payload["oracleRunPy"].encode("utf-8")}
        if sources.keys() & entrypoints.keys() or task.get("runPyDigest") != digest(entrypoints[candidate]):
            raise MusaError("MUSA_PACKAGE_DIGEST_MISMATCH", "The candidate digest or entrypoint differs from the frozen payload.", "preflight", "contract")
        sources.update(entrypoints)
        check_files(sources)
        runtime = discover()
        original_metrics, original_close = base._case_metrics, base._assert_close
        entrypoint_names = {"candidate": "run", "reference": "run", "sharedInputs": True}

        def checked_tensors(value, *, output=False):
            count = 0

            def visit(item):
                nonlocal count
                if isinstance(item, runtime.torch.Tensor):
                    if item.device != runtime.device:
                        raise device_error(f"Expected a tensor on {runtime.device}, observed {item.device}.", output=output)
                    count += 1
                elif isinstance(item, (Mapping, list, tuple)):
                    for child in item.values() if isinstance(item, Mapping) else item:
                        visit(child)

            visit(value)
            if not count:
                raise device_error("MUSA execution requires at least one tensor.", output=output)

        def device_error(message, output=False):
            return base.DeviceContractError(message, "OPERATOR_OUTPUT_DEVICE_INVALID" if output else "OPERATOR_INPUT_DEVICE_INVALID")

        def map_tensors(value, convert):
            if isinstance(value, runtime.torch.Tensor):
                return convert(value)
            if isinstance(value, Mapping):
                return {key: map_tensors(item, convert) for key, item in value.items()}
            if isinstance(value, list):
                return [map_tensors(item, convert) for item in value]
            if isinstance(value, tuple):
                return tuple(map_tensors(item, convert) for item in value)
            return value

        def prepare_inputs(inputs, torch):
            transferred = {}

            def move(tensor):
                if tensor.device == runtime.device:
                    return tensor
                if tensor.device.type != "cpu":
                    raise device_error(f"Cannot move {tensor.device} input to {runtime.device}.")
                if id(tensor) not in transferred:
                    value = tensor.to(device=runtime.device)
                    if tensor.layout == torch.strided and tuple(tensor.stride()) != tuple(value.stride()):
                        value = torch.empty_strided(tuple(tensor.shape), tuple(tensor.stride()), dtype=tensor.dtype,
                                                    device=runtime.device)
                        value.copy_(tensor)
                    transferred[id(tensor)] = value
                return transferred[id(tensor)]

            inputs = map_tensors(inputs, move)
            checked_tensors(inputs)
            return inputs

        def cpu(value):
            return map_tensors(value, lambda tensor: tensor.detach().cpu())

        def checked_call(call):
            def run(inputs):
                output = call(inputs)
                checked_tensors(output, output=True)
                return output
            return run

        def load_operator(path):
            is_oracle = path == oracle
            role = "oracle" if is_oracle else "candidate"
            module = load_module(f"acagemm_musa_{role}", path)
            required = ("reference", "get_test_cases", "get_benchmark_inputs") if is_oracle else ("run",)
            if any(not callable(getattr(module, name, None)) for name in required):
                raise MusaError("MUSA_ENTRYPOINT_INVALID", f"{role} requires {', '.join(required)}.", "preflight", role)
            view = SimpleNamespace(**vars(module))
            view._operator_studio_source_root = str(root)
            if is_oracle:
                name = next((entry for entry in ("run", "benchmark_reference") if callable(getattr(module, entry, None))), "reference")
                entrypoint_names["reference"] = name
                view.timed_run = getattr(module, name)
            else:
                view.run = checked_call(module.run)
                view.timed_run = module.run
            return view

        def benchmark_one(module, torch, inputs, warmup, repeats, *, settle_tolerance=None, max_settlements=None):
            checked_tensors(inputs)

            def sample_settlement():
                for _ in range(warmup):
                    checked_tensors(module.timed_run(inputs), output=True)
                runtime.musa.synchronize(runtime.device)
                stream = runtime.musa.current_stream(runtime.device)
                start = runtime.musa.Event(enable_timing=True)
                end = runtime.musa.Event(enable_timing=True)
                start.record(stream)
                end.record(stream)
                end.synchronize()
                samples = []
                for _ in range(repeats):
                    start.record(stream)
                    output = module.timed_run(inputs)
                    end.record(stream)
                    elapsed = elapsed_us(start, end)
                    checked_tensors(output, output=True)
                    samples.append(elapsed)
                    del output
                return {"p50Us": base._percentile(samples, 0.5), "p95Us": base._percentile(samples, 0.95),
                        "minUs": min(samples), "maxUs": max(samples), "warmup": warmup, "samples": repeats,
                        "timing": {"kind": TIMER, "eventUnit": "ms", "samplesUnit": "us"}}

            stats, settled, count = base._settle_measurements(
                sample_settlement,
                base.DEFAULT_SETTLE_TOLERANCE if settle_tolerance is None else settle_tolerance,
                base.DEFAULT_MAX_SETTLEMENTS if max_settlements is None else max_settlements,
            )
            return {**stats, "settled": settled, "settlements": count}

        base._environment_record = environment_record
        base._write_json_atomic = write_artifact
        base._load_operator = load_operator
        base._torch_and_device = lambda: (runtime.torch, runtime.device)
        base._probe_c550 = lambda *_: runtime.probe
        base._sync = lambda _: runtime.musa.synchronize(runtime.device)
        base._prepare_inputs = prepare_inputs
        base._case_metrics = lambda torch, actual, expected: original_metrics(torch, cpu(actual), cpu(expected))
        base._assert_close = lambda torch, actual, expected, atol, rtol: original_close(torch, cpu(actual), cpu(expected), atol, rtol)
        base._benchmark_entrypoints = lambda: entrypoint_names.copy()
        base._benchmark_one = benchmark_one
        base._diagnostics_mode = lambda: "unavailable"
        base._analysis_tool = lambda *_args, **_kwargs: {"status": "unavailable", "source": "unavailable"}
        # The retained base's cache key contains no MUSA runtime/driver identity.
        os.environ.pop("OPERATOR_LOCAL_C500_REFERENCE_CACHE_DIR", None)
        sys.path.insert(0, str(root))
        try:
            base._run(SimpleNamespace(run_py=str(candidate), result_json=str(result_path), atol=1e-3, rtol=1e-3))
        finally:
            sys.path.remove(str(root))
        status = 0
    except Exception as error:
        if final is None:
            normalized = error if isinstance(error, MusaError) else MusaError("MUSA_RUNNER_FAILED", str(error), "preflight")
            terminal = base._not_run_correctness(matrix.get("correctnessCases", 0))
            final = base._failed_result(task, normalized.record, terminal, environment_record(task, matrix))
            write_json(root / "correctness.json", terminal)
    if runtime:
        try:
            check_files(sources)
        except MusaError as error:
            final = base._failed_result(task, error.record, final["correctness"], final["environment"])
            final["inputIntegrity"] = {"status": "failed"}
            status = 1
    final.update(schemaVersion="operator-studio.musa-result/v1", publishable=False)
    write_json(result_path, final)
    return status


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--preflight", action="store_true")
    parser.add_argument("--probe-device", action="store_true")
    args = parser.parse_args()
    if args.preflight != args.probe_device:
        parser.error("the explicit device preflight requires --preflight --probe-device")
    if args.preflight:
        return preflight()
    try:
        root = Path(os.environ["OPERATOR_LOCAL_C500_TASK_DIR"]).resolve()
        candidate = Path(os.environ["OPERATOR_LOCAL_C500_RUN_PY"])
        oracle = Path(os.environ["OPERATOR_LOCAL_C500_ORACLE_RUN_PY"])
        result = Path(os.environ["OPERATOR_LOCAL_C500_RESULT_JSON"]).resolve()
        if result != root / "result.json" or not root.is_dir():
            raise ValueError("Expected an existing Task directory and its result.json.")
    except (KeyError, ValueError) as error:
        print(f"MUSA_RUNNER_CONFIG_INVALID: {error}", file=sys.stderr)
        return 1
    return execute(root, candidate, oracle, result)


if __name__ == "__main__":
    raise SystemExit(main())
