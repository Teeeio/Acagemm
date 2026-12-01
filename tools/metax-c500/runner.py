"""C500 runner. Import starts no hardware, compiler, process or Torch import."""
import argparse
from contextlib import contextmanager, nullcontext, redirect_stdout
import datetime
import hashlib
import importlib.util
import json
import math
import os
import platform
import re
import shutil
import subprocess
import sys
import time
import weakref
from pathlib import Path

BASE_SOURCE = Path(__file__).resolve().parents[1] / "local-c500-runner.py"
_BASE = None
_TIMINGS = []
# Host-owned bindings; candidate module attributes cannot select the timed callable.
_NATIVE_RUNS = weakref.WeakKeyDictionary()
_ACTIVITY_MODULE = None
NATIVE_MEASUREMENT = {"schemaVersion": "operator-studio.benchmark-measurement/v1",
                      "timeScope": "kernel-duration-sum-per-invocation", "statistic": "arithmetic-mean",
                      "unit": "us", "backend": "mcpti"}


class C500Error(RuntimeError):
    def __init__(self, code, message, *, phase="preflight", role="backend", details=None):
        super().__init__(message)
        self.record = {"code": code, "message": message, "phase": phase, "role": role,
                       "retryable": False, "details": details or {}}


def _native_timer_selected():
    selected = os.environ.get("OPERATOR_METAX_C500_TIMER", "")
    if selected not in ("", "mcpti-kernel-mean-v1"):
        raise C500Error("METAX_C500_TIMER_SELECTION_INVALID", "Unknown protected C500 timer selection.")
    return selected == "mcpti-kernel-mean-v1"


def _activity_module():
    global _ACTIVITY_MODULE
    if _ACTIVITY_MODULE is None:
        spec = importlib.util.spec_from_file_location("metax_c500_native_activity", Path(__file__).with_name("native_activity.py"))
        module = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(module)
        _ACTIVITY_MODULE = module
    return _ACTIVITY_MODULE


def _base():
    global _BASE
    if _BASE is None:
        spec = importlib.util.spec_from_file_location("metax_c500_fixed_engine", BASE_SOURCE)
        _BASE = importlib.util.module_from_spec(spec)
        spec.loader.exec_module(_BASE)
    return _BASE


def _sha(path):
    return "sha256:" + hashlib.sha256(Path(path).read_bytes()).hexdigest()


def _version_policy(policy):
    if not isinstance(policy, dict):
        raise C500Error("METAX_C500_VERSION_POLICY_REQUIRED", "Supply actual C500 vendor-image versions.")
    for key in ("python", "torch", "maca", "driver"):
        if not isinstance(policy.get(key), str) or not policy[key].strip():
            raise C500Error("METAX_C500_VERSION_POLICY_REQUIRED", "Pin python, torch, maca and driver.", details={"missing": key})
    for key, value in policy.items():
        if key not in ("python", "torch", "maca", "driver", "triton", "compiler") or not isinstance(value, str) or not value.strip():
            raise C500Error("METAX_C500_VERSION_POLICY_INVALID", "Unknown or empty version pin.", details={"key": key})
    return policy


def _label_version(raw, label):
    match = re.search(r"\b" + re.escape(label) + r"\s*Version\s*:\s*([^\s|]+)", raw, re.I)
    return match.group(1) if match else None


def _reported_architecture(torch, device):
    """Optional same-device API label; never an ISA or capability inference."""
    if isinstance(device, bool) or not isinstance(device, int) or not 0 <= device <= 9007199254740991:
        return {}
    try:
        properties = torch.cuda.get_device_properties(device)
        try:
            value = getattr(properties, "mxArchName")
            field = "mxArchName"
        except AttributeError:
            value = getattr(properties, "gcnArchName")
            field = "gcnArchName"
    except Exception:
        return {}
    if not isinstance(value, str) or not re.fullmatch(r"[A-Za-z][A-Za-z0-9._-]*", value):
        return {}
    architecture = "metax-reported-" + field.lower() + "-" + value.lower()
    if len(architecture) > 64:
        return {}
    return {"architecture": architecture, "architectureObservation": {
        "schemaVersion": "operator-studio.metax-reported-architecture/v1",
        "source": "torch.cuda.get_device_properties", "deviceIndex": device,
        "field": field, "value": value}}


def probe_runtime(torch=None, device=None, *, version_policy, mx_smi=None, compiler=None,
                  run=subprocess.run, system=platform.system):
    policy = _version_policy(version_policy)
    if system() != "Linux":
        raise C500Error("METAX_C500_PLATFORM_UNSUPPORTED", "C500 live execution requires Linux; CPU tests do not establish hardware support.")
    if torch is None:
        try:
            import torch
        except Exception as error:
            raise C500Error("METAX_C500_TORCH_UNAVAILABLE", str(error)) from error
    cuda = getattr(torch, "cuda", None)
    if cuda is None or not callable(getattr(cuda, "is_available", None)) or not cuda.is_available():
        raise C500Error("METAX_C500_RUNTIME_UNAVAILABLE", "MetaX Torch CUDA-compatible runtime is unavailable.")
    device = cuda.current_device() if device is None else device
    name = str(cuda.get_device_name(device))
    if not re.search(r"\bC500\b", name, re.I):
        raise C500Error("METAX_C500_DEVICE_MISMATCH", "Actual Torch device must be C500.", details={"deviceName": name})
    executable = mx_smi or shutil.which("mx-smi")
    if not executable:
        raise C500Error("METAX_C500_SMI_UNAVAILABLE", "mx-smi is required; a label is not hardware provenance.")
    result = run([executable], capture_output=True, text=True, timeout=20, check=False)
    raw = str(result.stdout or "").strip()
    if result.returncode != 0 or not re.search(r"\bC500\b", raw, re.I):
        raise C500Error("METAX_C500_SMI_INVALID", "mx-smi did not confirm C500.", details={"exitCode": result.returncode, "stderr": str(result.stderr or "")[:1000]})
    torch_version = str(getattr(torch, "__version__", ""))
    torch_maca = getattr(getattr(torch, "version", None), "maca", None)
    maca = _label_version(raw, "MACA") or (str(torch_maca) if torch_maca else None)
    if "metax" not in torch_version.lower() and not torch_maca:
        raise C500Error("METAX_C500_FRAMEWORK_UNKNOWN", "Torch lacks observed MetaX/MACA identity; NVIDIA/MUSA is not C500.")
    versions = {"python": platform.python_version(), "torch": torch_version,
                "maca": maca, "driver": _label_version(raw, "Driver"), "triton": None, "compiler": None}
    try:
        import triton
        versions["triton"] = str(triton.__version__)
    except ImportError:
        pass
    if "compiler" in policy:
        if not compiler:
            raise C500Error("METAX_C500_COMPILER_REQUIRED", "Configure the actual C500 compiler executable; its name/version is not guessed.")
        reply = run([compiler, "--version"], capture_output=True, text=True, timeout=20, check=False)
        if reply.returncode != 0:
            raise C500Error("METAX_C500_COMPILER_UNAVAILABLE", "Configured compiler version query failed.")
        versions["compiler"] = str(reply.stdout or reply.stderr or "").strip()
    for key, expected in policy.items():
        if versions.get(key) != expected:
            raise C500Error("METAX_C500_VERSION_MISMATCH", "Observed runtime differs from C500 pin.", details={"key": key, "expected": expected, "actual": versions.get(key)})
    for api in ("synchronize", "Event"):
        if not callable(getattr(cuda, api, None)):
            raise C500Error("METAX_C500_TIMER_UNSUPPORTED", "Unknown MACA fork: required Event/synchronize API is missing.", details={"api": api})
    try:
        start, end = cuda.Event(enable_timing=True), cuda.Event(enable_timing=True)
        cuda.synchronize()
        for _ in range(2):
            # Admission checks the re-recording used by the sampler; this empty
            # interval never invokes a candidate and is not performance evidence.
            start.record(); end.record(); end.synchronize(); cuda.synchronize()
            elapsed = float(start.elapsed_time(end))
            if not math.isfinite(elapsed) or elapsed < 0:
                raise ValueError("non-finite or negative Event duration")
    except Exception as error:
        raise C500Error("METAX_C500_TIMER_UNSUPPORTED", "MACA Event preflight failed; no CPU-clock fallback.", details={"cause": str(error)}) from error
    timer = {"kind": "maca-torch-event", "validated": True,
             "eventUnit": "ms", "reportedUnit": "us", "repeatsUnit": "count", "warmupUnit": "count"}
    if _native_timer_selected():
        activity = _activity_module()
        try:
            timer = {**activity.probe_identity(), "eventProbe": timer}
        except activity.NativeActivityError as error:
            raise C500Error(error.code, str(error), details=error.details) from error
    return {"vendor": "metax", "deviceIndex": int(device), "deviceName": name,
            "versions": versions, "pythonExecutable": str(Path(sys.executable).resolve()),
            "mxSmiExecutable": str(executable), "rawMxSmi": raw[:16000],
            "compilerExecutable": compiler, "timer": timer,
            "runnerDigest": _sha(__file__), "fixedEngineDigest": _sha(BASE_SOURCE),
            **_reported_architecture(torch, device)}


def benchmark_one(module, torch, inputs, warmup, repeats, *, settle_tolerance=None, max_settlements=None, sample_sink=None,
                  activity=None):
    # Exact counts, not Triton do_bench(rep=milliseconds). Each Event pair measures
    # one invocation on the current stream. Cross-stream kernels must join it.
    if isinstance(warmup, bool) or not isinstance(warmup, int) or warmup < 0 or isinstance(repeats, bool) or not isinstance(repeats, int) or repeats < 1:
        raise C500Error("METAX_C500_BENCHMARK_COUNTS_INVALID", "Warmup/repeats must be nonnegative/positive integer invocation counts.", phase="benchmark")
    tensor_type = getattr(torch, "Tensor", ())
    def tensors(value):
        if tensor_type and isinstance(value, tensor_type):
            yield value
        elif isinstance(value, dict):
            for item in value.values():
                yield from tensors(item)
        elif isinstance(value, (list, tuple)):
            for item in value:
                yield from tensors(item)
    if not any(getattr(getattr(t, "device", None), "type", None) == "cuda" for t in tensors(inputs)):
        raise C500Error("METAX_C500_INPUT_DEVICE_MISMATCH", "Benchmark inputs contain no MACA CUDA-compatible device tensor; CPU work cannot be labelled C500 performance.", phase="benchmark", role="oracle")
    try:
        native_binding = _NATIVE_RUNS.get(module)
    except TypeError:  # CPU port doubles need not support weak references.
        native_binding = None
    run, observer = native_binding if native_binding else (module.run, None)
    def invoke():
        try:
            return run(inputs)
        except C500Error:
            raise
        except Exception as error:
            raise C500Error("METAX_C500_BENCHMARK_INVOCATION_FAILED", str(error), phase="benchmark", role=getattr(module, "_operator_studio_role", "candidate")) from error
    def check_output(output):
        if any(getattr(getattr(t, "device", None), "type", None) != "cuda" for t in tensors(output)):
            raise C500Error("METAX_C500_OUTPUT_DEVICE_MISMATCH", "Operator returned a CPU/foreign-device tensor.", phase="benchmark", role=getattr(module, "_operator_studio_role", "candidate"))
    # Prepare lazy Event resources before any workload warmup or scored call.
    # Re-record only after the previous end has synchronized. Each invocation
    # still has its own Event interval; no batching or host-time subtraction.
    start, end = torch.cuda.Event(enable_timing=True), torch.cuda.Event(enable_timing=True)
    start.record(); end.record(); end.synchronize(); torch.cuda.synchronize()
    def settle_once():
        # Keep the original list in invocation order; no extra per-sample work.
        values = []
        record = {"status": "started", "warmup": warmup, "repeats": repeats,
                  "valuesUs": [] if activity is not None else values} if sample_sink else None
        if record is not None and activity is not None:
            record.update(measurement=NATIVE_MEASUREMENT, eventValuesUs=values)
        if record is not None:
            sample_sink(record)  # Host context/bounds only, before workload warmup.
        try:
            if activity is not None:
                activity.begin(warmup, repeats)
            submit_values, completion_values = [], []
            for _ in range(warmup):
                call = (lambda: activity.invoke(invoke)) if activity is not None else invoke
                output = observer.call(call) if observer else call()
                check_output(output)
            torch.cuda.synchronize()
            if observer and not observer.receipt()["satisfied"]:
                raise C500Error("METAX_C500_NATIVE_BUILD_MISSING", "Native source loaded no owned extension before timed sampling.",
                                phase="build", role="candidate", details=observer.receipt())
            # Native witnessing and output traversal are outside the device Event pair.
            # A load attempted inside this scope fails; it cannot become a scored sample.
            with observer.timing_scope() if observer else nullcontext():
                for _ in range(repeats):
                    # Drop the prior result outside this invocation's Event interval.
                    # Allocations and all other work in invoke() remain measured.
                    output = None
                    if activity is None:
                        start.record(); output = invoke(); end.record()
                    else:
                        completion_start = time.perf_counter_ns()
                        start.record()
                        submit_start = time.perf_counter_ns()
                        output = activity.invoke(invoke)
                        submit_values.append((time.perf_counter_ns() - submit_start) / 1000)
                        end.record()
                    end.synchronize(); torch.cuda.synchronize()
                    if activity is not None:
                        completion_values.append((time.perf_counter_ns() - completion_start) / 1000)
                    check_output(output)
                    value = float(start.elapsed_time(end)) * 1000.0
                    if not math.isfinite(value) or value <= 0:
                        if record is not None:
                            record["invalidValue"] = repr(value)
                        raise C500Error("METAX_C500_TIMING_INVALID", "Invocation must have a positive finite device Event duration.", phase="benchmark")
                    values.append(value)
            if observer and observer.timed_load_refusal is not None:
                # A candidate may catch a loader exception; it cannot turn that
                # observed refusal into a valid graded batch. Uncaught errors pass through.
                raise observer.timed_load_refusal
            ordered = sorted(values)
            percentile = lambda fraction: ordered[int((len(ordered) - 1) * fraction)]
            stats = {"p50Us": percentile(.5), "p95Us": percentile(.95), "minUs": ordered[0], "maxUs": ordered[-1],
                     "samples": len(values), "warmup": warmup, "timing": {"kind": "maca-torch-event", "samplesUnit": "count", "warmupUnit": "count"}}
            if activity is not None:
                event_stats, event_values = stats, list(values)
                native = activity.finish()
                values[:] = native.pop("valuesUs")
                integer_sums = native.pop("integerSampleSumsNs")
                stats = native
                stats["eventObservation"] = event_stats
                host = {"clock": "time.perf_counter_ns", "instrumented": True,
                        "submissionScope": "wrapped invocation including MCPTI correlation push/pop",
                        "completionScope": "Event start through original end and device synchronization"}
                for name, readings in (("submission", submit_values), ("completion", completion_values)):
                    ordered_host = sorted(readings)
                    host[name] = {"p50Us": ordered_host[int((len(readings) - 1) * .5)],
                                  "p95Us": ordered_host[int((len(readings) - 1) * .95)],
                                  "minUs": ordered_host[0], "maxUs": ordered_host[-1], "samples": len(readings)}
                stats["hostObservation"] = host
                if record is not None:
                    record.update(valuesUs=values, measurement=NATIVE_MEASUREMENT, integerSampleSumsNs=integer_sums,
                                  eventValuesUs=event_values, hostSubmissionValuesUs=submit_values,
                                  hostCompletionValuesUs=completion_values)
        except Exception as error:
            if record is not None:
                record.update(status="partial", error={"code": getattr(error, "record", {}).get("code"), "message": str(error)})
            raise
        if record is not None:
            record.update(status="completed", summary=stats)
        return stats
    base = _base()
    options = {"measurement": NATIVE_MEASUREMENT} if activity is not None else {}
    try:
        stats, settled, settlements = base._settle_measurements(settle_once,
            base.DEFAULT_SETTLE_TOLERANCE if settle_tolerance is None else settle_tolerance,
            base.DEFAULT_MAX_SETTLEMENTS if max_settlements is None else max_settlements, **options)
    except Exception as error:
        if activity is not None and isinstance(error, _activity_module().NativeActivityError):
            raise C500Error(error.code, str(error), phase="benchmark", details=error.details) from error
        raise
    _TIMINGS.append({"samplesPerSettlement": repeats, "warmupPerSettlement": warmup,
                     "settlements": settlements, "measuredInvocations": repeats * settlements})
    return {**stats, "settled": settled, "settlements": settlements}


def _inside(root, file):
    root, original = Path(root).resolve(), Path(file)
    if original.is_symlink():
        raise C500Error("METAX_C500_PACKAGE_PATH_INVALID", "Entrypoints cannot be symlinks.")
    file = original.resolve()
    if not file.is_relative_to(root) or not file.is_file():
        raise C500Error("METAX_C500_PACKAGE_PATH_INVALID", "Entrypoints must be regular files inside prepared package.")
    return file


class NativeLoadObserver:
    """Only candidate-owned extension loads count; oracle loads are excluded."""
    def __init__(self, root, required):
        self.root, self.required, self.calls = Path(root).resolve(), required, []
        self.originals, self.active, self.measuring = [], False, False
        self.timed_load_refusal = None

    def install(self):
        if not self.required:
            return
        try:
            import torch.utils.cpp_extension as extension
            for name in ("load", "load_inline"):
                original = getattr(extension, name, None)
                if not callable(original):
                    continue
                def observed(*args, _original=original, _api=name, **kwargs):
                    if self.measuring:
                        error = C500Error("METAX_C500_NATIVE_LOAD_DURING_BENCHMARK", "Native loader calls must finish before timed sampling.",
                                          phase="benchmark", role="candidate", details={"api": _api})
                        if self.timed_load_refusal is None:
                            self.timed_load_refusal = error
                        raise error
                    if not self.active:
                        return _original(*args, **kwargs)
                    call = {"api": _api, "outcome": "raised"}
                    try:
                        module = _original(*args, **kwargs)
                        path = Path(getattr(module, "__file__", "") or ".").resolve()
                        if path.suffix.lower() in (".so", ".pyd", ".dll") and path.is_file() and path.is_relative_to(self.root):
                            call.update({"outcome": "loaded", "path": str(path), "digest": _sha(path)})
                        else:
                            call["outcome"] = "unverified_artifact"
                        self.calls.append(call)
                        return module
                    except Exception as error:
                        call["error"] = str(error); self.calls.append(call); raise
                self.originals.append((extension, name, original))
                setattr(extension, name, observed)
        except ImportError as error:
            raise C500Error("METAX_C500_NATIVE_LOADER_UNSUPPORTED", "Native source needs the actual MetaX extension loader.", phase="build", details={"cause": str(error)}) from error
        if not self.originals:
            raise C500Error("METAX_C500_NATIVE_LOADER_UNSUPPORTED", "Unknown MACA loader API; no fallback is admitted.", phase="build")

    def call(self, function, *args):
        self.active = True
        try:
            return function(*args)
        finally:
            self.active = False

    @contextmanager
    def timing_scope(self):
        self.measuring = True
        try:
            yield
        finally:
            self.measuring = False

    def receipt(self):
        artifacts = [call for call in self.calls if call.get("outcome") == "loaded"]
        return {"required": self.required, "loadedExtension": bool(artifacts), "satisfied": not self.required or bool(artifacts), "artifacts": artifacts, "calls": self.calls}

    def close(self):
        for module, name, original in self.originals:
            setattr(module, name, original)


def load_operator(path, root, *, oracle=False, observer=None):
    file = _inside(root, path)
    sys.path.insert(0, str(Path(root).resolve()))
    spec = importlib.util.spec_from_file_location(f"metax_c500_{'oracle' if oracle else 'candidate'}_{time.time_ns()}", file)
    module = importlib.util.module_from_spec(spec)
    try:
        if observer and observer.required and not oracle:
            observer.call(spec.loader.exec_module, module)
        else:
            spec.loader.exec_module(module)
    except C500Error:
        raise
    except Exception as error:
        raise C500Error("METAX_C500_ENTRYPOINT_LOAD_FAILED", str(error), phase="build", role="oracle" if oracle else "candidate") from error
    module._operator_studio_role = "oracle" if oracle else "candidate"
    required = ("run", "reference", "get_test_cases", "get_benchmark_inputs") if oracle else ("run",)
    for name in required:
        if not callable(getattr(module, name, None)):
            raise C500Error("METAX_C500_ENTRYPOINT_INVALID", f"{'Oracle' if oracle else 'Candidate'} lacks {name}.", role="oracle" if oracle else "candidate")
    if observer and observer.required and not oracle:
        original = module.run
        _NATIVE_RUNS[module] = (original, observer)
        module.run = lambda inputs: observer.call(original, inputs)
    return module


def _native_required(root, task=None):
    payload = (task or {}).get("payload", task or {})
    declared = payload.get("candidateNativeSources")
    if declared is not None:
        if not isinstance(declared, list) or any(not isinstance(p, str) for p in declared):
            raise C500Error("METAX_C500_NATIVE_CONTRACT_INVALID", "candidateNativeSources must list frozen candidate paths.")
        for path in declared:
            _inside(root, Path(root) / path)
        return bool(declared)
    return any(p.suffix.lower() in (".cu", ".cpp") for p in Path(root).rglob("*") if p.is_file())


def _environment(task, matrix, hardware=None, **kwargs):
    return {"requested": task.get("hardware") or matrix.get("environments") or ["C500"],
            "runtime": "metax-c500-runner/v1", "service": "python-metax-c500", "source": "metax-c500",
            "hardware": "C500", "executionMode": "gpu", "target": {"platform": "metax-maca", "device": "gpu"},
            "liveHardware": bool(hardware) and not bool(hardware.get("testDouble")), "targetProbe": hardware, "publishable": False,
            "candidateDigest": (task.get("candidate") or {}).get("digest"),
            "diagnosticsMode": kwargs.get("diagnostics_mode"),
            "optionalDiagnostics": {"mctracer": kwargs.get("tracer_status"), "mcProfiler": kwargs.get("profiler_status")},
            **({"architecture": hardware["architecture"]} if isinstance(hardware, dict) and "architecture" in hardware else {})}



def _measurement_sample_summary(samples, measured, task, expected, path, *, screening=False):
    """Check private observations after sampling; return no sample arrays."""
    scope = "screening-only-not-gate" if screening else "observation-only-not-gate"
    funnel = measured.get("funnel") or {}
    complete = funnel.get("decision") in ("promoted", "screened_out") if screening else measured.get("status") == "completed"
    summary = {"scope": scope, "advisoryOnly": True, "publishable": False,
               "status": "unavailable", "artifact": {"path": "measurement-phase/result.json", "sha256": _sha(path)},
               "batchCount": None, "sampleCount": None}
    if samples is None and not complete:
        return summary
    def invalid(message, limit=False):
        raise C500Error("METAX_C500_SAMPLE_EVIDENCE_LIMIT" if limit else "METAX_C500_SAMPLE_EVIDENCE_INVALID",
                       message, phase="benchmark", role="backend")
    payload = task.get("payload") or {}
    measurement = ((task.get("matrix") or {}).get("testSpec") or {}).get("benchmark", {}).get("measurement")
    native = measurement == NATIVE_MEASUREMENT
    sample_schema = "operator-studio.measurement-samples/v2" if native else "operator-studio.measurement-samples/v1"
    if (not isinstance(samples, dict) or samples.get("schemaVersion") != sample_schema
            or samples.get("measurement") != measurement
            or (measurement is not None and not native)):
        invalid("Private measurement sample evidence is missing or malformed.")
    if (samples.get("binding") != expected or samples.get("taskId") != task.get("taskId")
            or samples.get("semanticBinding") != payload.get("semanticBinding")
            or samples.get("executionPackage") != _base()._execution_package(payload)
            or samples.get("advisoryOnly") is not True or samples.get("publishable") is not False
            or samples.get("scope") != scope):
        invalid("Private samples differ from the original task, sources or package.")
    batches, bounds = samples.get("batches"), samples.get("bounds")
    if not isinstance(batches, list) or samples.get("status") not in ("complete", "partial", "not_run"):
        invalid("Unknown sample observation state.")
    if bounds is None:
        if batches or samples["status"] != "not_run" or complete:
            invalid("Missing bounds cannot describe completed sampling.")
        return {**summary, "status": "not_run", "batchCount": 0, "sampleCount": 0}
    matrix = task.get("matrix") or {}; cap = matrix.get("maxSettlements")
    cap = int(cap) if isinstance(cap, (int, float)) and int(cap) > 0 else _base().DEFAULT_MAX_SETTLEMENTS
    warmup = matrix.get("warmup", 50); repeats = matrix.get("repeats", 200)
    light = ((matrix.get("testSpec") or {}).get("funnel") or {}).get("lightPerformance") or {}
    if screening:
        warmup, repeats, cap = light.get("warmup"), light.get("repeats"), 2
    profiles = bounds.get("profiles") if isinstance(bounds, dict) else None
    if (not isinstance(profiles, list) or not profiles or any(not isinstance(x, str) or not x for x in profiles)
            or len(set(profiles)) != len(profiles) or (screening and profiles != light.get("profiles"))
            or bounds != {"profiles": profiles, "roles": ["reference", "candidate"], "warmup": warmup,
                          "repeats": repeats, "maxSettlementsPerRole": cap,
                          "maxBatches": len(profiles) * 2 * cap, "maxSamples": len(profiles) * 2 * cap * repeats}):
        invalid("Sample bounds differ from fixed profiles and original sampling limits.")
    if len(batches) > bounds["maxBatches"]:
        invalid("More batches than the original matrix allows.", True)
    counts, per_profile, total = {}, {}, 0
    for ordinal, batch in enumerate(batches, 1):
        if not isinstance(batch, dict):
            invalid("Malformed private sample batch.")
        profile, role = batch.get("profile"), batch.get("role")
        if profile not in profiles or role not in bounds["roles"]:
            invalid("Unknown sample profile or role.")
        key = (profile, role); counts[key] = counts.get(key, 0) + 1
        prior = per_profile.get(profile, 0); per_profile[profile] = prior + 1
        order = ("reference", "candidate") if (prior // 2) % 2 == 0 else ("candidate", "reference")
        if (batch.get("ordinal") != ordinal or batch.get("settlementOrdinal") != counts[key]
                or role != order[prior % 2] or batch.get("warmup") != warmup or batch.get("repeats") != repeats):
            invalid("Sample identity/order differs from the original paired sampler.")
        values = batch.get("valuesUs")
        if not isinstance(values, list) or counts[key] > cap or len(values) > repeats:
            invalid("Samples exceed the original per-role batch bounds.", True)
        if any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or v <= 0 for v in values):
            invalid("Invalid elapsed readings cannot be recorded as valid samples.")
        total += len(values)
        if batch.get("status") == "completed":
            if len(values) != repeats:
                invalid("Completed batch is missing original samples.")
            ordered = sorted(values)
            stats = {"p50Us": ordered[int((repeats - 1) * .5)], "p95Us": ordered[int((repeats - 1) * .95)],
                     "minUs": ordered[0], "maxUs": ordered[-1], "samples": repeats, "warmup": warmup,
                     "timing": {"kind": "maca-torch-event", "samplesUnit": "count", "warmupUnit": "count"}}
            if native:
                integer_sums = batch.get("integerSampleSumsNs")
                if (batch.get("measurement") != measurement or not isinstance(integer_sums, list)
                        or len(integer_sums) != repeats
                        or any(not isinstance(v, str) or not v.isdecimal() or int(v) <= 0 for v in integer_sums)
                        or values != [int(v) / 1000 for v in integer_sums]):
                    invalid("Native samples do not match their exact per-invocation integer kernel sums.")
                timer = dict((measured.get("environment") or {}).get("targetProbe", {}).get("timer") or {})
                timer.pop("eventProbe", None)
                if (timer.get("kind") != "maca-mcpti-kernel-mean-v1"
                        or timer.get("statistic") != "arithmetic-mean"
                        or timer.get("timeScope") != "kernel-duration-sum-per-invocation"):
                    invalid("Native samples have no matching protected timer identity.")
                event_values = batch.get("eventValuesUs")
                submission = batch.get("hostSubmissionValuesUs")
                completion = batch.get("hostCompletionValuesUs")
                for readings in (event_values, submission, completion):
                    if (not isinstance(readings, list) or len(readings) != repeats
                            or any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or v <= 0 for v in readings)):
                        invalid("Native auxiliary observations are incomplete or invalid.")
                host = {"clock": "time.perf_counter_ns", "instrumented": True,
                        "submissionScope": "wrapped invocation including MCPTI correlation push/pop",
                        "completionScope": "Event start through original end and device synchronization"}
                event = None
                for name, readings in (("event", event_values), ("submission", submission), ("completion", completion)):
                    ordered_observation = sorted(readings)
                    observation = {"p50Us": ordered_observation[int((repeats - 1) * .5)],
                                   "p95Us": ordered_observation[int((repeats - 1) * .95)],
                                   "minUs": ordered_observation[0], "maxUs": ordered_observation[-1], "samples": repeats}
                    if name == "event":
                        event = {**observation, "warmup": warmup, "timing": {
                            "kind": "maca-torch-event", "samplesUnit": "count", "warmupUnit": "count"}}
                    else:
                        host[name] = observation
                activity = (batch.get("summary") or {}).get("activityEvidence") or {}
                if (activity.get("complete") is not True or activity.get("reasons") != []
                        or activity.get("warmup") != warmup or activity.get("samples") != repeats
                        or activity.get("callCount") != warmup + repeats):
                    invalid("Completed native measurement lacks complete exact invocation coverage.")
                for field in ("artifact", "setupArtifact", "callBindingArtifact"):
                    artifact = activity.get(field) or {}
                    relative = Path(artifact.get("path", ""))
                    raw = path.parent / relative
                    if (relative.is_absolute() or not raw.resolve().is_relative_to((path.parent / "native-activity").resolve())
                            or not raw.is_file() or artifact.get("sha256") != _sha(raw)
                            or artifact.get("bytes") != raw.stat().st_size):
                        invalid("Native activity artifact is not bound to the owned measurement.")
                if activity.get("measuredTotalKernelNs") != str(sum(int(v) for v in integer_sums)):
                    invalid("Native integer total differs from the original per-invocation sums.")
                stats.update(valueUs=sum(int(v) for v in integer_sums) / repeats / 1000,
                             measurement=measurement, timing=timer, eventObservation=event,
                             hostObservation=host, activityEvidence=activity)
            if batch.get("summary") != stats:
                invalid("Original sample values disagree with their batch summary.")
        elif batch.get("status") != "partial" or ordinal != len(batches) or complete:
            invalid("Only a failed measurement can end with a partial batch.")
    if total > bounds["maxSamples"]:
        invalid("Sample count exceeds the original matrix.", True)
    if complete:
        expected_batches = []
        rows = (funnel.get("lightPerformance") or {}).get("profiles", []) if screening else measured.get("benchmark", [])
        for row in rows:
            for item in row.get("measurementEvidence", {}).get("pairing", {}).get("sequence", []):
                role = item["side"]
                evidence = row["measurementEvidence"] if role == "candidate" else row["referenceMeasurement"]["measurementEvidence"]
                expected_batches.append((row["profile"], role, item["settlement"], evidence["settlements"][item["settlement"] - 1]))
        actual_batches = [(x["profile"], x["role"], x["settlementOrdinal"], x.get("summary")) for x in batches]
        if (samples["status"] != "complete" or not expected_batches or expected_batches != actual_batches
                or profiles != [x["profile"] for x in rows]):
            invalid("Private samples do not exactly cover every formal paired batch.")
    elif samples["status"] == "complete":
        invalid("Failed measurement cannot claim complete sampling.")
    return {**summary, "status": samples["status"], "batchCount": len(batches), "sampleCount": total}


def _validate_funnel_result(result, task):
    """Screening is an admission observation; it can never carry a full verdict."""
    funnel = result.get("funnel") or {}
    matrix = task.get("matrix") or {}
    recipe = (matrix.get("testSpec") or {}).get("funnel") or {}
    light = recipe.get("lightPerformance") or {}
    rows = (funnel.get("lightPerformance") or {}).get("profiles") or []
    prefix = list(dict.fromkeys((matrix.get("testSpec") or {}).get("correctness", {}).get("prefix") or []))
    correctness = result.get("correctness") or {}
    def invalid(message):
        return C500Error("METAX_C500_FUNNEL_RESULT_INVALID", message, phase="benchmark", role="contract")
    if ((task.get("payload") or {}).get("purpose") != "candidate"
            or recipe.get("schemaVersion") != _base().FUNNEL_SCHEMA
            or funnel.get("schemaVersion") != _base().FUNNEL_SCHEMA
            or funnel.get("advisoryOnly") is not True or funnel.get("publishable") is not False
            or funnel.get("decision") not in ("promoted", "screened_out")
            or [row.get("profile") for row in rows] != light.get("profiles")
            or any(funnel.get("lightPerformance", {}).get(key) != light.get(key)
                   for key in ("warmup", "repeats", "maxCandidateOverReference"))
            or funnel.get("quickCorrectness", {}).get("caseNames") != prefix
            or funnel.get("quickCorrectness", {}).get("executedCases") != len(prefix)):
        raise invalid("Funnel metadata differs from its frozen candidate recipe or passed prefix.")
    scalar = "valueUs" if ((matrix.get("testSpec") or {}).get("benchmark") or {}).get("measurement") else "p50Us"
    rejected = []
    for row in rows:
        evidence = row.get("measurementEvidence") or {}
        pairing = evidence.get("pairing") or {}
        reference = (row.get("referenceMeasurement") or {}).get("measurementEvidence") or {}
        c, r = evidence.get("settlements") or [], reference.get("settlements") or []
        if len(c) != 2 or len(r) != 2:
            raise invalid("Screening must contain exactly two complete interleaved pairs.")
        values = [batch.get(scalar) for batch in c + r]
        if any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or v <= 0 for v in values):
            raise invalid("Screening contains an invalid device measurement.")
        ratios = [cv[scalar] / rv[scalar] for cv, rv in zip(c, r)]
        tolerance = matrix.get("settleTolerance", _base().DEFAULT_SETTLE_TOLERANCE)
        agree = lambda a, b: abs(a - b) <= tolerance * min(a, b)
        stable = (agree(c[0][scalar], c[1][scalar]) and agree(r[0][scalar], r[1][scalar])
                  and agree(r[0][scalar] / c[0][scalar], r[1][scalar] / c[1][scalar]))
        over = stable and all(value > light["maxCandidateOverReference"] for value in ratios)
        if (row.get("candidateOverReference") != ratios or row.get("stable") is not stable
                or row.get("overThreshold") is not over or pairing.get("withinPairAgreement") is not stable):
            raise invalid("Screening decision differs from its actual paired readings.")
        rejected.append(over)
    screened = all(rejected)
    if (funnel["decision"] == "screened_out") != screened:
        raise invalid("Only all selected profiles stably beyond the threshold may screen out.")
    if result.get("status") == "screened_out":
        coverage = correctness.get("coverage") or {}
        if (not screened or correctness.get("status") != "partial" or correctness.get("passed") is not False
                or correctness.get("executedCases") != len(prefix) or correctness.get("passedCases") != len(prefix)
                or [row.get("case") for row in correctness.get("caseResults", [])] != prefix
                or any(row.get("passed") is not True for row in correctness.get("caseResults", []))
                or correctness.get("failure") is not None or correctness.get("failedCase") is not None
                or coverage.get("complete") is not False or coverage.get("skippedReason") != "funnel_screened_out"
                or result.get("benchmark") != [] or result.get("publishable") is not False or result.get("error") is not None):
            raise invalid("Screened-out result must retain partial passed coverage without a full verdict.")
    elif screened:
        raise invalid("Screened-out decision cannot become a completed measurement.")


def _experience_evidence(result, payload, package):
    """Bound producer observation, never a verification or publication grant."""
    environment = result.get("environment") or {}
    probe = environment.get("targetProbe") or {}
    versions = probe.get("versions") or {}
    correctness = result.get("correctness") or {}
    candidate = payload.get("candidate") or {}
    if (payload.get("purpose") != "candidate" or result.get("status") != "completed"
            or correctness.get("status") != "passed" or correctness.get("passed") is not True
            or not result.get("benchmark") or environment.get("liveHardware") is not True
            or probe.get("testDouble") or probe.get("vendor") != "metax"
            or not probe.get("deviceName") or not versions.get("driver") or not versions.get("maca")
            or not package or not payload.get("missionId") or not payload.get("requestId")
            or not candidate.get("id")):
        return None
    values = {"missionId": payload["missionId"], "candidateId": candidate["id"],
              "runId": payload["requestId"], "patchDigest": candidate.get("digest"),
              **{key: package.get(key) for key in ("packageDigest", "environmentDigest", "acceptanceDigest")},
              "hardware": "C500", "executionMode": "gpu", "outcome": "passed",
              "operation": "test", "liveHardware": True}
    if any(not isinstance(values[key], str) or not re.fullmatch(r"(?:sha256:)?[a-fA-F0-9]{64}", values[key])
           for key in ("patchDigest", "packageDigest", "environmentDigest", "acceptanceDigest")):
        return None
    if "architecture" in probe:
        values["architecture"] = probe["architecture"]
    return values

def _diagnostics_module():
    spec = importlib.util.spec_from_file_location("metax_c500_diagnostics", Path(__file__).with_name("diagnostics.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def _reproducibility_module():
    spec = importlib.util.spec_from_file_location("metax_c500_reproducibility", Path(__file__).with_name("reproducibility.py"))
    module = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(module)
    return module


def run_task(args, *, probe=probe_runtime, collect_diagnostics=True):
    base = _base()
    original_ports = {name: getattr(base, name) for name in ("_probe_c550", "_environment_record", "_load_operator", "_benchmark_one", "_benchmark_inputs", "_screening_sample", "_screen_performance", "_analysis_tool", "_diagnostic_result")}
    task_dir = Path(os.environ.get("OPERATOR_LOCAL_C500_TASK_DIR", "")).resolve()
    result_path = Path(args.result_json or os.environ.get("OPERATOR_LOCAL_C500_RESULT_JSON", str(task_dir / "result.json"))).resolve()
    task, observer, hardware = {}, None, None
    result_owned, execution_started = False, False
    samples, screening_samples = None, None
    _TIMINGS.clear()
    try:
        if not os.environ.get("OPERATOR_LOCAL_C500_TASK_DIR") or not task_dir.is_dir() or not result_path.is_relative_to(task_dir):
            raise C500Error("METAX_C500_TASK_CONFIG_INVALID", "Owned task root and in-root result path required.", role="contract")
        if result_path.exists():
            raise C500Error("METAX_C500_RESULT_REPLAY", "Existing terminal bytes cannot be reused or overwritten by a new execution.", role="contract")
        result_owned = True
        task = json.loads((task_dir / "task.json").read_text(encoding="utf-8"))
        payload = task.get("payload", task)
        measurement = ((task.get("matrix") or {}).get("testSpec") or {}).get("benchmark", {}).get("measurement")
        native_selected = _native_timer_selected()
        if ((measurement is not None and measurement != NATIVE_MEASUREMENT)
                or native_selected != (measurement == NATIVE_MEASUREMENT)
                or (task.get("metric") == "kernel_sum_mean_us") != native_selected):
            raise C500Error("METAX_C500_MEASUREMENT_CONTRACT_CONFLICT",
                            "Protected timer, Mission metric and frozen measurement definition must agree.", role="contract")
        if task.get("hardware") != ["C500"] or task.get("matrix", {}).get("environments") != ["C500"]:
            raise C500Error("METAX_C500_TARGET_MISMATCH", "Task hardware and matrix must both be exactly C500.", role="contract")
        root = Path(os.environ.get("OPERATOR_PREPARED_PACKAGE_ROOT", str(task_dir))).resolve()
        candidate = _inside(root, args.run_py or os.environ.get("OPERATOR_LOCAL_C500_RUN_PY", str(task_dir / "run.py")))
        oracle_value = os.environ.get("OPERATOR_LOCAL_C500_ORACLE_RUN_PY")
        if not oracle_value:
            raise C500Error("METAX_C500_ORACLE_REQUIRED", "Separate frozen oracle.py is mandatory.", role="oracle")
        oracle = _inside(root, oracle_value)
        if candidate == oracle or os.path.samefile(candidate, oracle):
            raise C500Error("METAX_C500_ORACLE_INVALID", "Candidate cannot be its own oracle.", role="oracle")
        for file, field in ((candidate, "runPy"), (oracle, "oracleRunPy")):
            if isinstance(payload.get(field), str) and file.read_bytes() != payload[field].encode("utf-8"):
                raise C500Error("METAX_C500_SOURCE_CHANGED", "Staged source differs from frozen payload.", role="contract", details={"field": field})
        if not collect_diagnostics and result_path == task_dir / "measurement-phase" / "result.json":
            samples = {"schemaVersion": "operator-studio.measurement-samples/v2" if native_selected else "operator-studio.measurement-samples/v1", "scope": "observation-only-not-gate",
                       "advisoryOnly": True, "publishable": False, "status": "not_run", "taskId": task.get("taskId"),
                       "binding": {"candidateSourceDigest": _sha(candidate), "oracleDigest": _sha(oracle), "binding": base._diagnostics_binding(task)},
                       "semanticBinding": payload.get("semanticBinding"), "executionPackage": base._execution_package(payload),
                       "bounds": None, "batches": []}
            if native_selected:
                samples["measurement"] = NATIVE_MEASUREMENT
            if payload.get("purpose") == "candidate" and ((task.get("matrix") or {}).get("testSpec") or {}).get("funnel") is not None:
                screening_samples = {**samples, "scope": "screening-only-not-gate", "batches": []}
        policy = _version_policy(json.loads(args.versions_json or os.environ.get("OPERATOR_METAX_C500_VERSIONS_JSON", "null")))
        import torch
        hardware = probe(torch, version_policy=policy, mx_smi=args.mx_smi, compiler=args.compiler or os.environ.get("OPERATOR_METAX_C500_COMPILER"))
        required = _native_required(root, task)
        if required and not policy.get("compiler"):
            raise C500Error("METAX_C500_COMPILER_REQUIRED", "Native source needs an explicit compiler pin.", phase="build")
        observer = NativeLoadObserver(root, required); observer.install()
        base._probe_c550 = lambda _torch, _device: hardware
        base._environment_record = _environment
        diagnostics = _diagnostics_module()
        collector = diagnostics.Collector(task, task_dir, candidate, oracle, hardware, base._write_json_atomic)
        if not collect_diagnostics:
            collector.plan = {}
        def collect_c500(name, *analysis_args, **analysis_kwargs):
            kind = "tracer" if name == "mctracer" else "profiler"
            requested = kind in collector.plan.get("tools", []) and (payload.get(kind) or {}).get("enabled") is True
            if analysis_kwargs.get("mode") == "mock" and requested:
                return original_ports["_analysis_tool"](name, *analysis_args, **analysis_kwargs)
            return collector.collect(kind)
        base._analysis_tool = collect_c500
        base._diagnostic_result = lambda kind, collection, binding: diagnostics.project(kind, collection, binding, original_ports["_diagnostic_result"])
        base._load_operator = lambda file: load_operator(file, root, oracle=Path(file).resolve() == oracle, observer=observer)
        matrix = task.get("matrix") or {}
        context, counts = {}, {}
        native_activity = None
        def benchmark_sample(module, runtime, inputs, warmup, repeats, *, screening_stage=False, profile=None, **opts):
            nonlocal native_activity
            sink = None
            target = screening_samples if screening_stage else samples
            if target is not None:
                def sink(record):
                    role = "candidate" if module is context.get("candidate") else "reference" if module is context.get("reference") else None
                    bounds = target["bounds"]; name = profile if screening_stage else context.get("profile")
                    if role is None or bounds is None or name not in bounds["profiles"]:
                        raise C500Error("METAX_C500_SAMPLE_EVIDENCE_INVALID", "No host-bound profile/role for sample batch.", phase="benchmark")
                    key = (screening_stage, name, role); number = counts.get(key, 0) + 1
                    if number > bounds["maxSettlementsPerRole"] or len(target["batches"]) >= bounds["maxBatches"]:
                        raise C500Error("METAX_C500_SAMPLE_EVIDENCE_LIMIT", "Original per-role batch allowance exceeded.", phase="benchmark")
                    if record["warmup"] != bounds["warmup"] or record["repeats"] != bounds["repeats"]:
                        raise C500Error("METAX_C500_SAMPLE_EVIDENCE_INVALID", "Sample counts differ from original matrix.", phase="benchmark")
                    counts[key] = number
                    record.update(profile=name, role=role, ordinal=len(target["batches"]) + 1, settlementOrdinal=number)
                    target["batches"].append(record)
            if native_selected and native_activity is None:
                activity_module = _activity_module()
                try:
                    native_activity = activity_module.NativeTimer(result_path.parent / "native-activity")
                except activity_module.NativeActivityError as error:
                    raise C500Error(error.code, str(error), phase="benchmark", details=error.details) from error
            return benchmark_one(module, runtime, inputs, warmup if screening_stage else matrix.get("warmup", warmup),
                                 repeats if screening_stage else matrix.get("repeats", repeats),
                                 sample_sink=sink, activity=native_activity, **opts)
        base._benchmark_one = benchmark_sample
        base._screening_sample = lambda *a, **kw: benchmark_sample(*a, screening_stage=True, **kw)
        def screening_profiles(module, runtime, profiles, oracle_module, recipe, **opts):
            context.update(candidate=module, reference=oracle_module)
            if screening_samples is not None:
                light = recipe["lightPerformance"]; names = light["profiles"]
                screening_samples["bounds"] = {"profiles": names, "roles": ["reference", "candidate"],
                    "warmup": light["warmup"], "repeats": light["repeats"], "maxSettlementsPerRole": 2,
                    "maxBatches": len(names) * 4, "maxSamples": len(names) * 4 * light["repeats"]}
                screening_samples["status"] = "partial"
            return original_ports["_screen_performance"](module, runtime, profiles, oracle_module, recipe, **opts)
        base._screen_performance = screening_profiles
        if samples is not None:
            def benchmark_profiles(module, runtime, profiles, warmup, repeats, oracle_module=None, **opts):
                # Original engine owns all profile work and ABBA stopping; only
                # its outer list aggregation is repeated here to bind context.
                if samples["bounds"] is not None or oracle_module is None:
                    raise C500Error("METAX_C500_SAMPLE_EVIDENCE_INVALID", "Expected one fixed paired profile pass.", phase="benchmark")
                names = [profile["name"] for profile in profiles]
                cap = opts.get("max_settlements", base.DEFAULT_MAX_SETTLEMENTS)
                actual_repeats = matrix.get("repeats", repeats)
                samples["bounds"] = {"profiles": names, "roles": ["reference", "candidate"], "warmup": matrix.get("warmup", warmup),
                                     "repeats": actual_repeats, "maxSettlementsPerRole": cap,
                                     "maxBatches": len(names) * 2 * cap, "maxSamples": len(names) * 2 * cap * actual_repeats}
                samples["status"] = "partial"
                results = []
                for profile in profiles:
                    context.update(profile=profile["name"], candidate=module, reference=oracle_module)
                    results.extend(original_ports["_benchmark_inputs"](module, runtime, [profile], warmup, repeats, oracle_module, **opts))
                return results
            base._benchmark_inputs = benchmark_profiles
        execution_started = True
        base._run(args)
        result = json.loads(result_path.read_text(encoding="utf-8"))
        native = observer.receipt()
        if not native["satisfied"]:
            raise C500Error("METAX_C500_NATIVE_BUILD_MISSING", "Native source loaded no owned extension; PyTorch fallback is not native execution.", phase="build", role="candidate", details=native)
        expected_binding = {"candidateSourceDigest": _sha(candidate), "oracleDigest": _sha(oracle),
                            "binding": base._diagnostics_binding(task),
                            "benchmarkEntrypoints": {"candidate": "run", "reference": "run", "sharedInputs": True}}
        if result.get("measurementBinding") != expected_binding:
            raise C500Error("METAX_C500_MEASUREMENT_BINDING_MISMATCH", "Formal producer binding differs from the actual C500 call path.", role="contract")
        result.update({"schemaVersion": "operator-studio.metax-c500-result/v1", "publishable": False,
                       "oracleDigest": _sha(oracle), "nativeBuild": native, "timing": list(_TIMINGS)})
        if result.get("funnel") is not None:
            _validate_funnel_result(result, task)
        for reading in result.get("benchmark", []):
            reading["timing"] = reading["measurementEvidence"]["settlements"][-1]["timing"] if native_selected else {
                "kind": "maca-torch-event", "samplesUnit": "count", "warmupUnit": "count"}
        result["environment"]["oracleDigest"] = _sha(oracle)
        package = base._execution_package(payload)
        if package:
            result["executionPackage"] = package
            result["environment"]["executionPackage"] = package
        evidence = _experience_evidence(result, payload, package)
        if evidence:
            result["experienceEvidence"] = evidence
        if samples is not None:
            # Before formal completion, sample metadata stays source-only. The
            # completed raw/public bindings share the producer's actual fact.
            samples["binding"] = result["measurementBinding"]
            samples["status"] = "complete" if result.get("status") == "completed" else "partial" if samples["bounds"] else "not_run"
            result["measurementSamples"] = samples
            _measurement_sample_summary(samples, result, task, result["measurementBinding"], result_path)
        if screening_samples is not None:
            screening_samples["binding"] = result["measurementBinding"]
            screening_samples["status"] = "complete" if (result.get("funnel") or {}).get("decision") in ("promoted", "screened_out") else "not_run"
            result["screeningSamples"] = screening_samples
            _measurement_sample_summary(screening_samples, result, task, result["measurementBinding"], result_path, screening=True)
        base._write_json_atomic(result_path, result)
        return 0
    except Exception as error:
        existing = {}
        if execution_started:
            try:
                existing = json.loads(result_path.read_text(encoding="utf-8"))
            except (OSError, ValueError):
                pass
        total = (task.get("matrix") or {}).get("correctnessCases", 0)
        record = existing.get("error")
        if isinstance(error, C500Error) and (not record or record.get("code") in ("OPERATOR_MODULE_LOAD_FAILURE", "OPERATOR_BENCHMARK_FAILURE")):
            record = error.record
        if not record:
            record = {"code": "METAX_C500_RUNNER_FAILED", "message": str(error), "phase": "runner", "role": "backend", "retryable": False, "details": {}}
        correctness = existing.get("correctness") or base._not_run_correctness(total)
        result = {**existing, "schemaVersion": "operator-studio.metax-c500-result/v1", "status": "failed", "error": record,
                  "correctness": correctness, "benchmark": [], "publishable": False,
                  "environment": _environment(task, task.get("matrix") or {}, hardware)}
        if observer:
            result["nativeBuild"] = observer.receipt()
        package = base._execution_package(task)
        if package:
            result["executionPackage"] = package; result["environment"]["executionPackage"] = package
        if samples is not None:
            samples["status"] = "partial" if samples["bounds"] else "not_run"
            result["measurementSamples"] = samples
            result.setdefault("measurementBinding", samples["binding"])
        if screening_samples is not None:
            screening_samples["status"] = "complete" if (existing.get("funnel") or {}).get("decision") in ("promoted", "screened_out") else "partial" if screening_samples["bounds"] else "not_run"
            result["screeningSamples"] = screening_samples
        if result_owned and task_dir.is_dir() and result_path.is_relative_to(task_dir):
            base._write_json_atomic(result_path, result)
        else:
            print(json.dumps(record), file=sys.stderr)
        return 1
    finally:
        if observer:
            observer.close()
        for name, port in original_ports.items():
            setattr(base, name, port)


def _run_analysis(task, task_dir, candidate, oracle, expected, args, result, *, execute, collector_type, remaining):
    """Observe an already-tested frozen candidate; never produce graded evidence."""
    base, diagnostics = _base(), _diagnostics_module()
    payload, matrix = task.get("payload") or {}, task.get("matrix") or {}
    reproducibility = (payload.get("diagnosticsPlan") or {}).get("reproducibility") or {}
    audit = _reproducibility_module()
    reference_mode = audit.released_reference(task)
    if reference_mode:
        try:
            audit.validate_reference(task, expected)
        except audit.AuditError as error:
            raise C500Error(error.code, str(error), role="contract") from error
    if payload.get("mode") == "candidate-interleaved/v1" or reproducibility.get("mode") == "candidate-interleaved/v1":
        raise C500Error("METAX_C500_ANALYSIS_CONTRACT_INVALID", "Interleaved comparison requires the original candidate measurement path.", role="contract")
    if payload.get("analysisOnly") is not True or payload.get("checks") != ["diagnostics"]:
        raise C500Error("METAX_C500_ANALYSIS_CONTRACT_INVALID", "Analysis-only tasks must request exactly the diagnostics check.", role="contract")
    source = payload.get("analysisSource")
    if (not isinstance(source, dict)
            or any(not isinstance(source.get(key), str) or not source[key].strip() for key in ("queueTaskId", "backendTaskId"))
            or not re.fullmatch(r"sha256:[a-f0-9]{64}", str(source.get("candidateSourceDigest", "")))
            or source["candidateSourceDigest"] != expected["candidateSourceDigest"]):
        raise C500Error("METAX_C500_ANALYSIS_SOURCE_INVALID", "Analysis must identify the ended source test and the exact frozen candidate bytes.", role="contract")
    if task.get("hardware") != ["C500"] or matrix.get("environments") != ["C500"]:
        raise C500Error("METAX_C500_TARGET_MISMATCH", "Task hardware and matrix must both be exactly C500.", role="contract")
    if candidate == oracle or os.path.samefile(candidate, oracle):
        raise C500Error("METAX_C500_ORACLE_INVALID", "Analysis requires an independent frozen Oracle.", role="oracle")
    for file, field in ((candidate, "runPy"), (oracle, "oracleRunPy")):
        if isinstance(payload.get(field), str) and file.read_bytes() != payload[field].encode("utf-8"):
            raise C500Error("METAX_C500_SOURCE_CHANGED", "Staged source differs from frozen payload.", role="contract", details={"field": field})
    plan = payload.get("diagnosticsPlan") or {}
    tools = plan.get("tools")
    budget = plan.get("budgetMs")
    if (plan.get("schemaVersion") != "operator-studio.diagnostic-plan/v1" or plan.get("policy") != "on-demand"
            or not isinstance(plan.get("profile"), str) or not plan["profile"].strip()
            or not isinstance(tools, list) or (not tools and not reference_mode) or any(not isinstance(kind, str) or kind not in ("tracer", "profiler") for kind in tools)
            or len(set(tools)) != len(tools)
            or any((payload.get(kind) or {}).get("enabled") is not True for kind in tools)
            or isinstance(budget, bool) or not isinstance(budget, (int, float)) or not math.isfinite(budget) or budget <= 0):
        raise C500Error("METAX_DIAGNOSTIC_PLAN_INVALID", "Analysis requires a frozen on-demand plan and enabled requested tools.", role="contract")
    policy = _version_policy(json.loads(args.versions_json or os.environ.get("OPERATOR_METAX_C500_VERSIONS_JSON", "null")))
    if _native_required(Path(os.environ.get("OPERATOR_PREPARED_PACKAGE_ROOT", str(task_dir))), task) and not policy.get("compiler"):
        raise C500Error("METAX_C500_COMPILER_REQUIRED", "Native analysis needs the actual compiler pin.", phase="build")
    # The version/Event probe is an owned child too: no Torch import or allocation
    # survives in this coordinator when a diagnostic target starts.
    started = time.monotonic()
    private = task_dir / "analysis-preflight"
    private.mkdir(exist_ok=False)
    argv = [sys.executable, str(Path(__file__).resolve()), "--stage", "probe", "--versions-json", json.dumps(policy)]
    for name in ("mx_smi", "compiler"):
        value = getattr(args, name, None) or (os.environ.get("OPERATOR_METAX_C500_COMPILER") if name == "compiler" else None)
        if value:
            argv.extend(["--" + name.replace("_", "-"), str(value)])
    allowance = min(remaining, min(budget, 180000) / 1000 - diagnostics.CLEANUP_SECONDS)
    if allowance <= 0:
        raise C500Error("METAX_DIAGNOSTIC_BUDGET_INSUFFICIENT", "Original analysis budget has no probe and cleanup allowance.")
    stdout, stderr = private / "stdout.txt", private / "stderr.txt"
    base._write_runner_status(task_dir, 5, "analysis_preflight", "Checking the actual C500 runtime before requested analysis.")
    outcome = execute(argv, task_dir, stdout, stderr, allowance)
    base._write_json_atomic(private / "execution.json", outcome)
    result["analysisPreflightProcess"] = {**outcome, "stdoutPath": str(stdout), "stderrPath": str(stderr)}
    if not outcome.get("resourceRelease", {}).get("confirmed"):
        raise C500Error("METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED", "Analysis preflight subprocess release is unconfirmed; no tool may start.")
    try:
        reply = json.loads(stdout.read_text(encoding="utf-8"))
    except (OSError, ValueError) as error:
        raise C500Error("METAX_C500_ANALYSIS_PREFLIGHT_INVALID", "Probe did not produce one terminal JSON record.", details={"cause": str(error), "execution": outcome}) from error
    if isinstance(reply, dict) and isinstance(reply.get("error"), dict) and reply["error"].get("code"):
        error = C500Error(reply["error"]["code"], str(reply["error"].get("message", "Analysis preflight failed.")))
        error.record = reply["error"]
        raise error
    if outcome.get("timedOut") or outcome.get("exitCode") != 0:
        raise C500Error("METAX_C500_ANALYSIS_PREFLIGHT_FAILED", "Analysis preflight subprocess did not exit successfully.", details=outcome)
    hardware = reply.get("observed") if isinstance(reply, dict) else None
    if (not isinstance(reply, dict) or reply.get("status") != "ready" or not isinstance(hardware, dict) or hardware.get("vendor") != "metax"
            or not re.search(r"\bC500\b", str(hardware.get("deviceName", "")), re.I)
            or any((hardware.get("versions") or {}).get(key) != value for key, value in policy.items())):
        raise C500Error("METAX_C500_ANALYSIS_PREFLIGHT_INVALID", "Probe lacks the requested actual runtime identity.")
    if reference_mode and hardware.get("testDouble") is True:
        raise C500Error("METAX_MEASUREMENT_AUDIT_SIMULATED", "A probe double cannot authorize a released-reference observation.")
    if reference_mode:
        execution_binding = payload["diagnosticExecutionBinding"]
        observation = lambda value: json.dumps({key: item for key, item in value.items() if key != "rawMxSmi"},
                                                sort_keys=True, separators=(",", ":"), allow_nan=False)
        if observation(hardware) != observation(execution_binding["observed"]):
            raise C500Error("METAX_C500_ANALYSIS_ENVIRONMENT_CHANGED", "Owned probe differs from the host-admitted diagnostic environment.", role="contract")
        result["diagnosticExecutionBinding"] = {**execution_binding, "advisoryOnly": True, "publishable": False,
            "scope": "diagnostic-observation-only-not-new-build-or-load"}
    result["environment"] = _environment(task, matrix, hardware)
    result["environment"]["oracleDigest"] = expected["oracleDigest"]
    if result.get("executionPackage"):
        result["environment"]["executionPackage"] = result["executionPackage"]
    if _sha(candidate) != expected["candidateSourceDigest"] or _sha(oracle) != expected["oracleDigest"]:
        raise C500Error("METAX_C500_ANALYSIS_SOURCE_CHANGED", "Frozen analysis source changed during preflight.", role="contract")
    collector = collector_type(task, task_dir, candidate, oracle, hardware, base._write_json_atomic)
    collector.started = started  # Probe and tools share the original analysis clock.
    if reference_mode:
        result["measurementAudit"] = audit.collect(task, task_dir, candidate, oracle, expected, collector,
                                                    argparse.Namespace(_base=_base), execute=execute)
        observed = result["measurementAudit"]
        if observed.get("status") != "completed":
            failure = observed.get("error") or {}
            raise C500Error(failure.get("code") or "METAX_MEASUREMENT_AUDIT_FAILED",
                            failure.get("message") or "Released reference observation is unknown or incomplete.", phase="analysis")
    failure = None
    for kind in ("tracer", "profiler"):
        if kind not in tools:
            continue
        base._write_runner_status(task_dir, 50 if kind == "tracer" else 75, "analysis", "Collecting requested " + kind + " without formal measurements.")
        collection = collector.collect(kind)
        result[kind] = diagnostics.project(kind, collection, expected["binding"], base._diagnostic_result)
        records = [(kind, collection)]
        if plan.get("baselineComparison") is True:
            records.append((kind + ".baseline", collection.get("baseline") or {}))
        for role, record in records:
            if (record.get("resourceRelease") or {}).get("confirmed") is False:
                raise C500Error("METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED", "Requested analysis did not confirm subprocess release; no further tool may start.",
                                details={"tool": role, "originalFailure": record.get("error"), "collectionCode": record.get("code")})
            if (record.get("status") != "completed" or record.get("source") != "tool"
                    or record.get("real") is not True or record.get("simulated") is True):
                failure = failure or C500Error(record.get("code") or "METAX_DIAGNOSTIC_ANALYSIS_FAILED",
                    str(record.get("error") or "Requested analysis did not produce real parsed diagnostic evidence."), phase="analysis",
                    details={"tool": role, "collectionStatus": record.get("status")})
    result["environment"]["optionalDiagnostics"] = {"mctracer": (result.get("tracer") or {}).get("status", "not_requested"),
                                                       "mcProfiler": (result.get("profiler") or {}).get("status", "not_requested")}
    if failure:
        raise failure
    if _sha(candidate) != expected["candidateSourceDigest"] or _sha(oracle) != expected["oracleDigest"]:
        raise C500Error("METAX_C500_ANALYSIS_SOURCE_CHANGED", "Frozen analysis source changed during collection.", role="contract")
    result["status"] = "completed"
    return result


def run_coordinated(args, *, execute=None, collector_type=None):
    """One task, sequential process phases. The coordinator never imports Torch.

    A measured child exits and releases its allocations before a diagnostic
    target imports Torch. Its private result cannot be mistaken for task success.
    """
    base, diagnostics = _base(), _diagnostics_module()
    execute = execute or diagnostics.run_owned
    collector_type = collector_type or diagnostics.Collector
    task_dir = Path(os.environ.get("OPERATOR_LOCAL_C500_TASK_DIR", "")).resolve()
    final = Path(args.result_json or os.environ.get("OPERATOR_LOCAL_C500_RESULT_JSON", str(task_dir / "result.json"))).resolve()
    task, measured, owned, measurement_validated = {}, {}, False, False
    try:
        if not os.environ.get("OPERATOR_LOCAL_C500_TASK_DIR") or not task_dir.is_dir() or not final.is_relative_to(task_dir):
            raise C500Error("METAX_C500_TASK_CONFIG_INVALID", "Owned task root and in-root result path required.", role="contract")
        if final.exists():
            raise C500Error("METAX_C500_RESULT_REPLAY", "Existing terminal bytes cannot be overwritten.", role="contract")
        owned = True
        task = json.loads((task_dir / "task.json").read_text(encoding="utf-8"))
        payload = task.get("payload") or {}
        if payload.get("purpose") == "analysis":
            # Admission/path/deadline failures still belong to an analysis task.
            # Initialize only task metadata here; no source or probe is witnessed yet.
            measured = {"schemaVersion": "operator-studio.metax-c500-result/v1", "status": "running", "analysisOnly": True,
                        "analysisSource": payload.get("analysisSource"), "benchmark": [], "publishable": False,
                        "correctness": base._not_run_correctness((task.get("matrix") or {}).get("correctnessCases", 0), skipped_reason="analysis_only"),
                        "environment": _environment(task, task.get("matrix") or {})}
            package = base._execution_package(payload)
            if package:
                measured["executionPackage"] = package
        package_root = Path(os.environ.get("OPERATOR_PREPARED_PACKAGE_ROOT", str(task_dir))).resolve()
        candidate = _inside(package_root, args.run_py or os.environ.get("OPERATOR_LOCAL_C500_RUN_PY", str(task_dir / "run.py")))
        oracle_value = os.environ.get("OPERATOR_LOCAL_C500_ORACLE_RUN_PY")
        if not oracle_value:
            raise C500Error("METAX_C500_ORACLE_REQUIRED", "Separate frozen oracle.py is mandatory.", role="oracle")
        oracle = _inside(package_root, oracle_value)
        expected = {"candidateSourceDigest": _sha(candidate), "oracleDigest": _sha(oracle), "binding": base._diagnostics_binding(task)}
        if payload.get("purpose") == "analysis":
            measured.update(oracleDigest=expected["oracleDigest"], measurementBinding=expected,
                            measurementBindingScope="source-identity-only-not-measurement")
        deadlines = [datetime.datetime.fromisoformat(task["deadlineAt"].replace("Z", "+00:00")).timestamp()]
        if payload.get("deadline"):
            deadlines.append(datetime.datetime.fromisoformat(payload["deadline"].replace("Z", "+00:00")).timestamp())
        remaining = min(deadlines) - time.time() - diagnostics.CLEANUP_SECONDS
        if remaining <= 0:
            if payload.get("purpose") == "analysis":
                raise C500Error("METAX_DIAGNOSTIC_BUDGET_INSUFFICIENT", "Original task deadline expired before analysis.")
            raise C500Error("METAX_C500_MEASUREMENT_DEADLINE", "Original task deadline expired before measurement.")
        if payload.get("purpose") == "analysis":
            _run_analysis(task, task_dir, candidate, oracle, expected, args, measured,
                          execute=execute, collector_type=collector_type, remaining=remaining)
            base._write_json_atomic(final, measured)
            base._write_runner_status(task_dir, 100, "complete", "Requested analysis completed without formal correctness or benchmark execution.")
            return 0
        formal_expected = {**expected, "benchmarkEntrypoints": {"candidate": "run", "reference": "run", "sharedInputs": True}}
        private = task_dir / "measurement-phase"
        private.mkdir(exist_ok=False)
        measured_path = private / "result.json"
        argv = [sys.executable, str(Path(__file__).resolve()), "--stage", "measurement", "--result-json", str(measured_path),
                "--atol", str(args.atol), "--rtol", str(args.rtol)]
        for name in ("run_py", "versions_json", "mx_smi", "compiler"):
            value = getattr(args, name, None)
            if value:
                argv.extend(["--" + name.replace("_", "-"), str(value)])
        outcome = execute(argv, task_dir, private / "stdout.txt", private / "stderr.txt", remaining)
        base._write_json_atomic(private / "execution.json", outcome)
        if measured_path.is_file():
            measured = json.loads(measured_path.read_text(encoding="utf-8"))
            # Remove private arrays before any public success or failure path.
            private_samples = measured.pop("measurementSamples", None)
            private_screening = measured.pop("screeningSamples", None)
            measured["measurementSamples"] = {"scope": "observation-only-not-gate", "advisoryOnly": True,
                                             "publishable": False, "status": "unvalidated", "batchCount": None, "sampleCount": None,
                                             "artifact": {"path": "measurement-phase/result.json", "sha256": _sha(measured_path)}}
            if private_screening is not None:
                measured["screeningSamples"] = {"scope": "screening-only-not-gate", "advisoryOnly": True,
                    "publishable": False, "status": "unvalidated", "batchCount": None, "sampleCount": None,
                    "artifact": {"path": "measurement-phase/result.json", "sha256": _sha(measured_path)}}
        if not outcome.get("resourceRelease", {}).get("confirmed"):
            raise C500Error("METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED", "Measurement subprocess release is unconfirmed; diagnostics did not start.")
        if measured_path.is_file():
            sample_expected = formal_expected if measured.get("status") in ("completed", "screened_out") else expected
            measured["measurementSamples"] = _measurement_sample_summary(private_samples, measured, task, sample_expected, measured_path)
            if private_screening is not None or measured.get("funnel") is not None:
                measured["screeningSamples"] = _measurement_sample_summary(private_screening, measured, task, sample_expected, measured_path, screening=True)
        if outcome.get("timedOut") or outcome.get("exitCode") != 0:
            raise C500Error("METAX_C500_MEASUREMENT_PROCESS_FAILED", "Measurement subprocess did not exit successfully.", details=outcome)
        if measured.get("measurementBinding") != formal_expected or _sha(candidate) != expected["candidateSourceDigest"] or _sha(oracle) != expected["oracleDigest"]:
            raise C500Error("METAX_C500_MEASUREMENT_BINDING_MISMATCH", "Measurement result or immutable sources differ from this task.", role="contract")
        if measured.get("funnel") is not None or measured.get("status") == "screened_out":
            _validate_funnel_result(measured, task)
        if measured.get("status") == "screened_out":
            measured["measurementProcess"] = {**outcome, "resultPath": str(measured_path), "torchReleasedBeforeDiagnostics": True}
            base._write_json_atomic(final, measured)
            base._write_runner_status(task_dir, 100, "screened_out", "Screening completed and its measurement process released; no full verdict.")
            return 0
        if measured.get("status") != "completed" or measured.get("correctness", {}).get("status") != "passed" or not measured.get("benchmark"):
            raise C500Error("METAX_C500_MEASUREMENT_RESULT_INVALID", "Measurement child did not produce completed correctness and benchmark evidence.")
        measurement_validated = True
        expected = formal_expected
        collector = collector_type(task, task_dir, candidate, oracle, measured.get("environment", {}).get("targetProbe"), base._write_json_atomic)
        binding = base._diagnostics_binding(task)
        audit = _reproducibility_module()
        if audit.requested(task):
            # Start the one analysis clock before ABBA. Tools consume only the
            # remaining original allowance; none of the formal timers change.
            collector.started = time.monotonic()
            base._write_runner_status(task_dir, 91, "optional_diagnostics", "Observing primary-profile ABBA reproducibility outside formal measurements.")
            measured["measurementAudit"] = audit.collect(task, task_dir, candidate, oracle, expected, collector,
                                                         argparse.Namespace(_base=_base), execute=execute,
                                                         correctness_defaults={"atol": args.atol, "rtol": args.rtol})
            if (measured["measurementAudit"].get("error") or {}).get("code") == "METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED":
                raise C500Error("METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED", "ABBA observation release is unconfirmed; no analysis tool may start.")
        else:
            measured["measurementAudit"] = audit.initial(expected, (payload.get("diagnosticsPlan") or {}).get("profile"))
        for kind in ("tracer", "profiler"):
            base._write_runner_status(task_dir, 92 if kind == "tracer" else 94, "optional_diagnostics", "Collecting requested " + kind + " after measurement process exit.")
            collection = collector.collect(kind)
            measured[kind] = diagnostics.project(kind, collection, binding, base._diagnostic_result)
        measured["environment"]["optionalDiagnostics"] = {"mctracer": measured["tracer"]["status"], "mcProfiler": measured["profiler"]["status"]}
        measured["measurementProcess"] = {**outcome, "resultPath": str(measured_path), "torchReleasedBeforeDiagnostics": True}
        base._write_json_atomic(final, measured)
        base._write_runner_status(task_dir, 100, "complete", "Measurement and requested diagnostics completed in sequential subprocesses.")
        return 0
    except Exception as error:
        if isinstance(error, C500Error) and error.record.get("code") == "METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED":
            # Resource ownership gates release even when measurement has already
            # produced another typed failure. Retain that verdict, never hide the
            # release blocker behind it.
            failure = {**error.record, "details": {**error.record.get("details", {}),
                       "originalFailure": measured.get("error") or error.record.get("details", {}).get("originalFailure")}}
        else:
            failure = measured.get("error") or (error.record if isinstance(error, C500Error) else {
                "code": "METAX_C500_COORDINATION_FAILED", "message": str(error), "phase": "execution", "role": "backend", "retryable": False, "details": {}})
        result = {**measured, "schemaVersion": "operator-studio.metax-c500-result/v1", "status": "failed", "error": failure,
                  "correctness": measured.get("correctness") or base._not_run_correctness((task.get("matrix") or {}).get("correctnessCases", 0)),
                  "benchmark": measured.get("benchmark", []) if measurement_validated else [], "publishable": False,
                  "environment": measured.get("environment") or _environment(task, task.get("matrix") or {})}
        if (task.get("payload") or {}).get("purpose") == "analysis":
            result.update(analysisOnly=True, analysisSource=(task.get("payload") or {}).get("analysisSource"), benchmark=[])
        if owned:
            base._write_json_atomic(final, result)
        else:
            print(json.dumps(failure), file=sys.stderr)
        return 1



def _write_preparation_observation(observed):
    # The optional descriptor is owned by the host and is closed before any
    # candidate or Oracle import. stdout cannot substitute for this frame.
    descriptor = os.environ.pop("OPERATOR_PREPARATION_OBSERVATION_FD", None)
    raw_binding = os.environ.pop("OPERATOR_PREPARATION_OBSERVATION_BINDING", None)
    if descriptor != "3":
        return
    try:
        binding = json.loads(raw_binding or "null")
        if not isinstance(binding, dict) or set(binding) != {"preparationId", "packageDigest", "environmentDigest", "deadline"}:
            return
        if not all(isinstance(value, str) and value for value in binding.values()):
            return
        observed_at = datetime.datetime.now(datetime.timezone.utc).isoformat(timespec="milliseconds")
        frame = {"format": "operator-preparation-observation/v1", **binding,
                 "observedAt": observed_at, "targetProbe": observed}
        data = (json.dumps(frame, separators=(",", ":")) + "\n").encode("utf-8")
        if len(data) > 32768:
            return
        with os.fdopen(3, "wb", closefd=True) as stream:
            stream.write(data)
            stream.flush()
    except (OSError, ValueError, TypeError):
        # Missing/invalid observation falls back to the host's original probe.
        pass
    finally:
        try:
            os.close(3)
        except OSError:
            pass


def prepare_package(args):
    policy = _version_policy(json.loads(args.versions_json or "null"))
    observed = probe_runtime(version_policy=policy, mx_smi=args.mx_smi, compiler=args.compiler)
    expected_json = getattr(args, "expected_environment_observation_json", None)
    if expected_json is not None:
        try:
            expected = json.loads(expected_json)
            identity = {key: value for key, value in observed.items() if key != "rawMxSmi"}
            # Compare the complete existing observation identity, not a second list
            # of version/device rules. No task code has been imported at this point.
            same = isinstance(expected, dict) and json.dumps(identity, sort_keys=True, separators=(",", ":"), allow_nan=False) == json.dumps(expected, sort_keys=True, separators=(",", ":"), allow_nan=False)
        except (TypeError, ValueError) as error:
            raise C500Error("PACKAGE_ENVIRONMENT_CHANGED", "Expected preparation observation is invalid.") from error
        if not same:
            raise C500Error("PACKAGE_ENVIRONMENT_CHANGED", "Current preparation observation differs from its trusted expected environment.")
    _write_preparation_observation(observed)
    root = Path(args.package_root).resolve()
    candidate, oracle = _inside(root, args.run_py), _inside(root, args.oracle_py)
    if candidate == oracle or os.path.samefile(candidate, oracle):
        raise C500Error("METAX_C500_ORACLE_INVALID", "Build/load requires an independent oracle.", role="oracle")
    declaration = {"candidateNativeSources": json.loads(args.native_sources_json)} if args.native_sources_json else None
    required = _native_required(root, declaration)
    if required and not policy.get("compiler"):
        raise C500Error("METAX_C500_COMPILER_REQUIRED", "Native build/load needs actual compiler pin.", phase="build")
    observer = NativeLoadObserver(root, required); observer.install()
    try:
        reference = load_operator(oracle, root, oracle=True)
        module = load_operator(candidate, root, observer=observer)
        profiles = reference.get_benchmark_inputs()
        if not isinstance(profiles, list) or not profiles:
            raise C500Error("METAX_C500_PREPARATION_INPUTS_INVALID", "Oracle must provide build/load smoke input.", role="oracle")
        first = profiles[0]
        inputs = first["inputs"] if "inputs" in first else first["make_inputs"]()
        # Attribute only this actual candidate invocation (including its async
        # device completion) to the candidate. Probe/oracle failures stay out.
        try:
            module.run(inputs)
            import torch
            torch.cuda.synchronize()
        except Exception as error:
            raise C500Error("METAX_C500_CANDIDATE_PREPARATION_FAILED", str(error),
                            phase="build", role="candidate") from error
        native = observer.receipt()
        if not native["satisfied"]:
            raise C500Error("METAX_C500_NATIVE_BUILD_MISSING", "Native candidate loaded no owned extension.", phase="build", role="candidate", details=native)
        # Admission only; no correctness verdict and no process-release claim.
        return {"status": "passed", "candidateLoaded": True, "oracleLoaded": True,
                "independentOracle": True, "targetProbe": observed, "nativeBuild": native,
                "oracleDigest": _sha(oracle), "candidateRunPyDigest": _sha(candidate)}
    finally:
        observer.close()


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("--stage", choices=("run", "measurement", "probe", "prepare-package"), default="run")
    for name in ("run-py", "result-json", "oracle-py", "package-root", "versions-json", "mx-smi", "compiler", "native-sources-json", "expected-environment-observation-json"):
        parser.add_argument("--" + name)
    parser.add_argument("--atol", type=float, default=1e-3)
    parser.add_argument("--rtol", type=float, default=1e-3)
    args = parser.parse_args()
    if args.stage == "run":
        return run_coordinated(args)
    if args.stage == "measurement":
        return run_task(args, collect_diagnostics=False)
    try:
        if args.stage == "prepare-package":
            # Keep third-party probe/import/first-call logs out of the JSON protocol.
            # Exceptions restore stdout before the existing failure record is emitted.
            with redirect_stdout(sys.stderr):
                loaded = prepare_package(args)
            record = {"status": "ready", "buildLoad": loaded}
        else:
            with redirect_stdout(sys.stderr):
                observed = probe_runtime(version_policy=json.loads(args.versions_json or "null"), mx_smi=args.mx_smi, compiler=args.compiler)
            record = {"status": "ready", "observed": observed}
        print(json.dumps(record)); return 0
    except Exception as error:
        print(json.dumps({"status": "failed", "error": error.record if isinstance(error, C500Error) else {"code": "METAX_C500_PREPARATION_FAILED", "message": str(error), "phase": "build", "role": "backend", "retryable": False, "details": {}}})); return 1


if __name__ == "__main__":
    raise SystemExit(main())
