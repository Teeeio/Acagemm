"""Uninstrumented ABBA observation; never produces a graded benchmark verdict."""
import hashlib
from contextlib import contextmanager
import importlib.util
import json
import math
import os
from pathlib import Path
import re
import sys
import time
import uuid

SCHEMA = "operator-studio.measurement-audit/v1"
ORDER = ("baseline", "candidate", "candidate", "baseline")
INTERLEAVED_MODE = "candidate-interleaved/v1"
REFERENCE_MODE = "released-reference/v1"
INTERLEAVED_ORDER = ("comparison", "candidate", "candidate", "comparison",
                     "candidate", "comparison", "comparison", "candidate")
COMPARISON_SCHEMA = "operator-studio.diagnostic-comparison-source/v1"
MAX_PROFILES = 8
MAX_SOURCE_BYTES = 1024 * 1024


class AuditError(RuntimeError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def digest(path):
    return "sha256:" + hashlib.sha256(Path(path).read_bytes()).hexdigest()


def load(path):
    return json.loads(Path(path).read_text(encoding="utf-8"))


def module(path, name):
    spec = importlib.util.spec_from_file_location(name, path)
    value = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(value)
    return value


def error_code(error, fallback):
    return getattr(error, "code", None) or (getattr(error, "record", None) or {}).get("code") or fallback


def task_inputs_digest(task):
    # task.json is a live supervisor record. Only frozen inputs, not status,
    # progress, logs, resource-release receipts or activity times bind a replay.
    keys = ("taskId", "purpose", "operator", "hardware", "candidate", "matrix", "metric",
            "deadlineAt", "runPyDigest", "runPySource", "semanticSnapshot", "semanticBinding", "payload")
    frozen = {key: task[key] for key in keys if key in task}
    encoded = json.dumps(frozen, sort_keys=True, separators=(",", ":"), ensure_ascii=True, allow_nan=False).encode("utf-8")
    return "sha256:" + hashlib.sha256(encoded).hexdigest()


def requested(task):
    payload = task.get("payload") or {}
    plan = payload.get("diagnosticsPlan") or {}
    return task.get("purpose") != "baseline" and payload.get("purpose") != "baseline" and (plan.get("reproducibility") or {}).get("enabled") is True


def interleaved(task):
    return (((task.get("payload") or {}).get("diagnosticsPlan") or {}).get("reproducibility") or {}).get("mode") == INTERLEAVED_MODE


def released_reference(task):
    payload = task.get("payload") or {}
    audit = (payload.get("diagnosticsPlan") or {}).get("reproducibility") or {}
    return payload.get("mode") == REFERENCE_MODE or audit.get("mode") == REFERENCE_MODE


def validate_reference(task, expected):
    """Host admits the prior result/release; worker rebinds its frozen identity."""
    payload = task.get("payload") or {}
    plan, matrix = payload.get("diagnosticsPlan") or {}, task.get("matrix") or {}
    source, audit = payload.get("analysisSource"), plan.get("reproducibility")
    execution_binding = payload.get("diagnosticExecutionBinding")
    primary = ((matrix.get("testSpec") or {}).get("benchmark") or {}).get("primaryProfile") or "primary"
    valid = (payload.get("purpose") == "analysis" and payload.get("analysisOnly") is True
             and payload.get("checks") == ["diagnostics"] and payload.get("mode") == REFERENCE_MODE
             and task.get("purpose", "analysis") == "analysis"
             and isinstance(source, dict)
             and set(source) == {"queueTaskId", "backendTaskId", "candidateSourceDigest", "sourcePurpose", "sourceResultDigest"}
             and all(isinstance(source.get(k), str) and source[k].strip() for k in ("queueTaskId", "backendTaskId"))
             and source.get("sourcePurpose") == "baseline"
             and re.fullmatch(r"sha256:[a-f0-9]{64}", str(source.get("sourceResultDigest", "")))
             and source.get("candidateSourceDigest") == expected.get("candidateSourceDigest") == expected.get("oracleDigest")
             and (expected.get("binding") or {}).get("candidateDigest") == expected.get("oracleDigest")
             and isinstance(payload.get("runPy"), str) and payload["runPy"] == payload.get("oracleRunPy")
             and "sha256:" + hashlib.sha256(payload["runPy"].encode("utf-8")).hexdigest() == expected.get("oracleDigest")
             and plan.get("schemaVersion") == "operator-studio.diagnostic-plan/v1"
             and plan.get("policy") == "on-demand" and plan.get("profile") == primary
             and isinstance(plan.get("reason"), str) and bool(plan["reason"].strip())
             and plan.get("tools") == [] and plan.get("budgetMs") == 180000
             and plan.get("baselineComparison") is False
             and audit == {"enabled": True, "mode": REFERENCE_MODE, "order": "ABBA", "budgetMs": 45000})
    valid = (valid and isinstance(execution_binding, dict)
             and set(execution_binding) == {"sourceEnvironmentDigest", "diagnosticEnvironmentDigest", "observed"}
             and all(re.fullmatch(r"sha256:[a-f0-9]{64}", str(execution_binding.get(k, "")))
                     for k in ("sourceEnvironmentDigest", "diagnosticEnvironmentDigest"))
             and isinstance(execution_binding.get("observed"), dict) and bool(execution_binding["observed"]))
    if not valid:
        raise AuditError("METAX_MEASUREMENT_AUDIT_REFERENCE_INVALID", "Released-reference observation requires exact prior-result/source binding and its bounded analysis-only plan.")
    return source


def comparison_source(task):
    value = (((task.get("payload") or {}).get("diagnosticsPlan") or {}).get("reproducibility") or {}).get("comparisonSource")
    if not isinstance(value, dict) or set(value) != {"schemaVersion", "runPy", "sourceDigest", "origin"}:
        raise AuditError("METAX_MEASUREMENT_AUDIT_COMPARISON_INVALID", "A frozen host-admitted comparison source is required.")
    source, origin = value.get("runPy"), value.get("origin")
    if (value.get("schemaVersion") != COMPARISON_SCHEMA or not isinstance(source, str)
            or not source.strip() or len(source.encode("utf-8")) > MAX_SOURCE_BYTES
            or value.get("sourceDigest") != "sha256:" + hashlib.sha256(source.encode("utf-8")).hexdigest()
            or not isinstance(origin, dict)
            or set(origin) != {"sourceProjectId", "importedHead", "snapshotDigest", "sourceDigest"}
            or any(not isinstance(v, str) or not v.strip() for v in origin.values())):
        raise AuditError("METAX_MEASUREMENT_AUDIT_COMPARISON_INVALID", "Comparison source bytes, digest or host origin are incomplete.")
    # The host owns origin admission. Never fabricate or reinterpret a Project,
    # imported revision or complete-closure digest as this single-file digest.
    return value


def source_summary(value):
    return {key: value[key] for key in ("schemaVersion", "sourceDigest", "origin")}


def _plain(value):
    """Only serialize concrete compiler fields; never stringify live handles."""
    if value is None or isinstance(value, (str, bool, int)):
        return value
    if isinstance(value, float) and math.isfinite(value):
        return value
    if hasattr(value, "_asdict"):
        return _plain(value._asdict())
    if isinstance(value, (tuple, list)):
        return [_plain(v) for v in value]
    if isinstance(value, dict):
        return {str(k): _plain(v) for k, v in value.items()}
    if hasattr(value, "__dict__"):
        return _plain(vars(value))
    raise AuditError("METAX_MEASUREMENT_AUDIT_COMPILER_IDENTITY_INVALID", "Unsupported compiler metadata field: " + type(value).__name__)


class TritonLoadWitness:
    """Owned-process observer of actual loads and launches, never a cache scan.

    CPU tests may inject ports={utils,jit_class,compiled_class}. The production
    port is loaded lazily; no Triton/GPU activity occurs on module import.
    """
    def __init__(self, *, source_paths, clock_ns=time.perf_counter_ns, ports=None):
        self.source_paths = {role: Path(path).resolve() for role, path in source_paths.items()}
        self.clock_ns, self.ports = clock_ns, ports
        self.active = None
        self.loads, self.compiled, self.pending = {}, {}, []
        self.originals = None
        self.refusal = None
        self.load_capture_errors, self.invocation_errors = [], []
        self.load_capture_active = False

    def fail(self, code, message):
        failure = AuditError(code, message)
        self.refusal = self.refusal or failure
        raise failure

    def _ports(self):
        if self.ports is None:
            try:
                from triton.runtime import driver
                from triton.runtime.jit import JITFunction
                from triton.compiler.compiler import CompiledKernel
                self.ports = {"utils": driver.active.utils, "jit_class": JITFunction, "compiled_class": CompiledKernel}
            except Exception as error:
                raise AuditError("METAX_MEASUREMENT_AUDIT_TRITON_UNAVAILABLE", str(error)) from error
        return self.ports

    def _record_load(self, name, binary, shared, device, result):
        if not isinstance(binary, bytes):
            self.fail("METAX_MEASUREMENT_AUDIT_COMPILER_IDENTITY_INVALID", "The actual loader did not receive binary bytes.")
        if not isinstance(result, (list, tuple)) or len(result) != 4 or not isinstance(result[1], int) or isinstance(result[1], bool) or not result[1]:
            self.fail("METAX_MEASUREMENT_AUDIT_COMPILER_IDENTITY_INVALID", "The actual loader returned no concrete function handle.")
        function = result[1]
        entry = {"loadId": "load-" + str(len(self.loads) + 1), "function": str(function),
                 "device": _plain(device), "name": name, "binarySha256": "sha256:" + hashlib.sha256(binary).hexdigest(),
                 "binaryBytes": len(binary), "shared": shared, "registers": result[2], "spills": result[3],
                 "scope": "actual-load-binary-return-and-launch-handle", "bindings": []}
        previous = self.loads.get(function)
        if previous and any(previous[k] != entry[k] for k in ("device", "name", "binarySha256", "binaryBytes", "shared")):
            self.fail("METAX_MEASUREMENT_AUDIT_COMPILER_IDENTITY_INVALID", "One function handle was rebound to a different binary.")
        if previous is None:
            self.loads[function] = entry

    @contextmanager
    def capture_loads(self):
        """Observe real pre-measurement loads without installing launch/JIT hooks.

        Recording errors never change the loader's own return or exception. The
        caller must close this context before formal sampling; later launches
        can then be observed against these exact bytes in a separate phase.
        """
        utils = self._ports()["utils"]
        if self.originals or self.load_capture_active:
            raise AuditError("METAX_MEASUREMENT_AUDIT_HOOK_CONFLICT", "An owned observer is already active.")
        compiled = self.ports["compiled_class"]
        if compiled.launch_enter_hook is not None or compiled.launch_exit_hook is not None:
            raise AuditError("METAX_MEASUREMENT_AUDIT_HOOK_CONFLICT", "Existing launch hooks cannot be replaced by observation.")
        original = utils.load_binary

        def observed(name, binary, shared, device):
            result = original(name, binary, shared, device)
            try:
                self._record_load(name, binary, shared, device, result)
            except Exception as error:
                self.load_capture_errors.append({"code": error_code(error, "TRITON_LOAD_OBSERVATION_FAILED"), "message": str(error)})
            return result

        try:
            utils.load_binary = observed
            self.load_capture_active = True
            yield self
        finally:
            utils.load_binary = original
            if utils.load_binary is not original:
                raise AuditError("METAX_MEASUREMENT_AUDIT_HOOK_CONFLICT", "Original binary loader could not be restored.")
            self.load_capture_active = False

    def __enter__(self):
        self._ports()
        if self.load_capture_active:
            raise AuditError("METAX_MEASUREMENT_AUDIT_HOOK_CONFLICT", "Pre-measurement load capture must be restored first.")
        utils, jit, compiled = (self.ports[key] for key in ("utils", "jit_class", "compiled_class"))
        if compiled.launch_enter_hook is not None or compiled.launch_exit_hook is not None:
            raise AuditError("METAX_MEASUREMENT_AUDIT_HOOK_CONFLICT", "Existing Triton hooks cannot be replaced by this observation.")
        original_load, original_run = utils.load_binary, jit.run
        self.originals = (utils, jit, compiled, original_load, original_run,
                          compiled.launch_enter_hook, compiled.launch_exit_hook)

        def load_binary(name, binary, shared, device):
            if self.active and self.active["phase"] in ("sample", "instrumented"):
                self.fail("METAX_MEASUREMENT_AUDIT_LATE_LOAD", "A new Triton binary load was attempted after warmup.")
            if not isinstance(binary, bytes):
                self.fail("METAX_MEASUREMENT_AUDIT_COMPILER_IDENTITY_INVALID", "The actual loader did not receive binary bytes.")
            result = original_load(name, binary, shared, device)
            self._record_load(name, binary, shared, device, result)
            return result

        def jit_run(instance, *args, **kwargs):
            try:
                result = original_run(instance, *args, **kwargs)
            except Exception as error:
                self.invocation_errors.append({"api": "JITFunction.run", "type": type(error).__name__, "message": str(error)})
                raise
            if self.active and not kwargs.get("warmup", False):
                self._register(instance, result)
            return result

        try:
            utils.load_binary = load_binary
            jit.run = jit_run
            compiled.launch_enter_hook = self._enter_launch
            compiled.launch_exit_hook = self._exit_launch
        except Exception:
            self.__exit__(None, None, None)
            raise
        return self

    def __exit__(self, kind, error, traceback):
        if self.originals:
            utils, jit, compiled, loader, run, enter, exit_hook = self.originals
            utils.load_binary, jit.run = loader, run
            compiled.launch_enter_hook, compiled.launch_exit_hook = enter, exit_hook
            self.originals = None
        return False

    def _register(self, instance, kernel):
        identity = id(kernel)
        role = self.active["role"]
        if identity in self.compiled:
            if role not in self.compiled[identity]["roles"]:
                self.fail("METAX_MEASUREMENT_AUDIT_COMPILER_IDENTITY_INVALID", "A compiled object crossed the frozen source-role boundary.")
            return
        if self.active["phase"] in ("sample", "instrumented"):
            self.fail("METAX_MEASUREMENT_AUDIT_UNWITNESSED_LAUNCH", "An unregistered compiled object appeared after warmup.")
        function = getattr(kernel, "function", None)
        loaded = self.loads.get(function)
        source = getattr(getattr(instance, "fn", None), "__code__", None)
        if loaded is None or source is None or Path(source.co_filename).resolve() != self.source_paths[role]:
            self.fail("METAX_MEASUREMENT_AUDIT_COMPILER_IDENTITY_INVALID", "A real loaded function is not bound to the frozen single-file source.")
        binary = getattr(kernel, "kernel", None)
        if not isinstance(binary, bytes) or "sha256:" + hashlib.sha256(binary).hexdigest() != loaded["binarySha256"]:
            self.fail("METAX_MEASUREMENT_AUDIT_COMPILER_IDENTITY_INVALID", "CompiledKernel bytes differ from the actual load argument.")
        src = getattr(kernel, "src", None)
        code = getattr(instance, "src", None)
        if not isinstance(code, str) or src is None or not isinstance(getattr(kernel, "hash", None), str):
            self.fail("METAX_MEASUREMENT_AUDIT_COMPILER_IDENTITY_INVALID", "CompiledKernel source/signature identity is unavailable.")
        binding = {"role": role, "sourceFile": str(self.source_paths[role]), "compiledHash": kernel.hash,
                   "kernelSourceSha256": "sha256:" + hashlib.sha256(code.encode("utf-8")).hexdigest(),
                   "kernelStartingLine": getattr(instance, "starting_line_number", None),
                   "signature": _plain(src.signature), "constants": _plain(src.constants),
                   "metadata": _plain(kernel.metadata),
                   "irSha256": {key: "sha256:" + hashlib.sha256(value.encode("utf-8")).hexdigest()
                                for key, value in getattr(kernel, "asm", {}).items() if key in ("ttir", "ttgir") and isinstance(value, str)}}
        loaded["bindings"].append(binding)
        self.compiled[identity] = {"roles": {role}, "function": function, "kernel": kernel}

    @staticmethod
    def _metadata(value):
        # Reading LazyDict.data does not execute candidate-provided lazy extras.
        raw = value if isinstance(value, dict) else getattr(value, "data", None)
        return raw if isinstance(raw, dict) else {}

    def _enter_launch(self, metadata):
        if self.active is None:
            return
        raw = self._metadata(metadata)
        function = raw.get("function")
        loaded = self.loads.get(function)
        strict = self.active["phase"] in ("sample", "instrumented")
        if strict and (loaded is None or not any(b["role"] == self.active["role"] for b in loaded["bindings"])):
            self.fail("METAX_MEASUREMENT_AUDIT_UNWITNESSED_LAUNCH", "The actual submitted function was not registered during source warmup.")
        if strict and (raw.get("name") != loaded["name"] or not isinstance(raw.get("stream"), int) or isinstance(raw.get("stream"), bool)):
            self.fail("METAX_MEASUREMENT_AUDIT_COMPILER_IDENTITY_INVALID", "Actual launch name/stream does not match the registered function.")
        record = {"loadId": loaded["loadId"] if loaded else None,
                  "function": str(function) if function is not None else None,
                  "stream": str(raw.get("stream")), "name": raw.get("name"),
                  "role": self.active["role"], "profile": self.active["profile"],
                  "phase": self.active["phase"], "ordinal": self.active["ordinal"]}
        self.active["launches"].append(record)
        self.pending.append((id(metadata), record))
        record["hostStartNs"] = self.clock_ns()

    def _exit_launch(self, metadata):
        ended = self.clock_ns()
        if self.active is None:
            return
        if not self.pending or self.pending[-1][0] != id(metadata):
            self.fail("METAX_MEASUREMENT_AUDIT_LAUNCH_SEQUENCE_INVALID", "Triton launch hooks were not paired.")
        _, record = self.pending.pop()
        duration = ended - record["hostStartNs"]
        if not isinstance(duration, int) or isinstance(duration, bool) or duration < 0:
            self.fail("METAX_MEASUREMENT_AUDIT_TIMING_INVALID", "Host launch clock did not advance monotonically.")
        record.update(hostEndNs=ended, hostSubmitNs=duration)

    def invoke(self, role, profile, phase, ordinal, function, inputs):
        if self.active is not None or self.pending:
            self.fail("METAX_MEASUREMENT_AUDIT_LAUNCH_SEQUENCE_INVALID", "Overlapping observer invocation.")
        current = {"role": role, "profile": profile, "phase": phase, "ordinal": ordinal, "launches": []}
        self.active = current
        try:
            output = function(inputs)
            if self.refusal:
                raise self.refusal
            if self.pending:
                self.fail("METAX_MEASUREMENT_AUDIT_LAUNCH_SEQUENCE_INVALID", "A launch has no successful exit hook.")
            if phase in ("sample", "instrumented") and not current["launches"]:
                self.fail("METAX_MEASUREMENT_AUDIT_UNWITNESSED_LAUNCH", "The frozen implementation submitted no witnessed Triton kernel.")
            return output, current["launches"]
        finally:
            self.active = None

    def records(self):
        return list(self.loads.values())


def initial(expected, profile):
    return {"schemaVersion": SCHEMA, "status": "not_requested", "attempted": False,
            "advisoryOnly": True, "publishable": False, "usableForOptimization": False,
            **expected, "profile": profile, "order": list(ORDER), "segments": [],
            "inputs": [], "comparison": None, "error": None}


def validate_config(config, runner):
    task = load(config["task"])
    expected = config["expected"]
    if task_inputs_digest(task) != config["taskInputsDigest"]:
        raise AuditError("METAX_MEASUREMENT_AUDIT_TASK_DRIFT", "Frozen task inputs changed before or during observation.")
    if digest(config["candidate"]) != expected["candidateSourceDigest"] or digest(config["oracle"]) != expected["oracleDigest"]:
        raise AuditError("METAX_MEASUREMENT_AUDIT_SOURCE_DRIFT", "Frozen observation source changed.")
    binding = runner._base()._diagnostics_binding(task)
    new_mode, reference_mode = interleaved(task), released_reference(task)
    valid_binding = all((key == "sourceRunId" and value is None and (new_mode or reference_mode))
                        or (isinstance(value, str) and bool(value)) for key, value in binding.items())
    if binding != expected["binding"] or not valid_binding:
        raise AuditError("METAX_MEASUREMENT_AUDIT_BINDING_INVALID", "All five task binding fields must match the frozen measurement.")
    matrix = task.get("matrix") or {}
    plan = (task.get("payload") or {}).get("diagnosticsPlan") or {}
    audit = plan.get("reproducibility") or {}
    primary = ((matrix.get("testSpec") or {}).get("benchmark") or {}).get("primaryProfile") or "primary"
    if reference_mode:
        validate_reference(task, expected)
        if config["profile"] != primary or Path(config["candidate"]).samefile(config["oracle"]):
            raise AuditError("METAX_MEASUREMENT_AUDIT_REFERENCE_INVALID", "Only the original primary and two independent source paths are allowed.")
    elif new_mode:
        comparison_source(task)
        if (not requested(task) or plan.get("schemaVersion") != "operator-studio.diagnostic-plan/v1"
                or plan.get("policy") != "on-demand" or plan.get("profile") != primary
                or config["profile"] != primary or audit.get("order") != "ABBA-BAAB"
                or audit.get("budgetMs") != 45000):
            raise AuditError("METAX_MEASUREMENT_AUDIT_PLAN_INVALID", "Interleaved observation requires its exact frozen plan and budget.")
        if config.get("comparison"):
            file = Path(config["comparison"])
            if file.is_symlink() or not file.is_file() or file.read_bytes() != comparison_source(task)["runPy"].encode("utf-8"):
                raise AuditError("METAX_MEASUREMENT_AUDIT_SOURCE_DRIFT", "Staged comparison source differs from the host-admitted bytes.")
    elif not requested(task) or plan.get("schemaVersion") != "operator-studio.diagnostic-plan/v1" or plan.get("policy") != "on-demand" or plan.get("profile") != primary or config["profile"] != primary or audit.get("order") != "ABBA" or audit.get("budgetMs") != 45000 or audit.get("mode") is not None:
        raise AuditError("METAX_MEASUREMENT_AUDIT_PLAN_INVALID", "Only the frozen primary-profile ABBA observation is supported.")
    return task


def observe(config, runner, *, torch=None, load_operator=None, clock_ns=time.perf_counter_ns,
            correctness_runner=None, input_fingerprinter=None, witness_factory=None, device_activity=None):
    """Executed in the owned child; uses the formal timer and settling engine."""
    task = validate_config(config, runner)
    if released_reference(task):
        return observe_reference(config, runner, task, torch=torch, load_operator=load_operator,
                                 clock_ns=clock_ns, input_fingerprinter=input_fingerprinter,
                                 device_activity=device_activity)
    if interleaved(task):
        return observe_interleaved(config, runner, task, torch=torch, load_operator=load_operator,
                                   clock_ns=clock_ns, correctness_runner=correctness_runner,
                                   input_fingerprinter=input_fingerprinter, witness_factory=witness_factory,
                                   device_activity=device_activity)
    base, matrix = runner._base(), task.get("matrix") or {}
    if torch is None:
        import torch
    loader = load_operator or runner.load_operator
    root = Path(config["packageRoot"])
    oracle = loader(config["oracle"], root, oracle=True)
    candidate = loader(config["candidate"], root)
    profiles = base._named_benchmark_profiles(oracle, matrix.get("testSpec") or {})
    matching = [item for item in profiles if item["name"] == config["profile"]]
    if len(matching) != 1:
        raise AuditError("METAX_MEASUREMENT_AUDIT_PROFILE_INVALID", "Primary profile must be unique in the frozen Oracle.")
    profile = matching[0]
    inputs = profile["inputs"] if "inputs" in profile else profile["make_inputs"]()
    metadata = []
    def visit(value, name):
        if isinstance(value, torch.Tensor):
            metadata.append({"name": name, "shape": list(value.shape), "dtype": str(value.dtype), "device": str(value.device)})
        elif isinstance(value, dict):
            for key, child in value.items():
                visit(child, name + "." + str(key))
        elif isinstance(value, (tuple, list)):
            for index, child in enumerate(value):
                visit(child, name + "." + str(index))
    visit(inputs, "inputs")
    # Match the C500 formal wrapper's exact matrix counts and fixed-engine defaults.
    warmup = matrix.get("warmup", 50)
    repeats = matrix.get("repeats", 200)
    tolerance = matrix.get("settleTolerance")
    tolerance = float(tolerance) if isinstance(tolerance, (int, float)) and 0 < float(tolerance) < 1 else base.DEFAULT_SETTLE_TOLERANCE
    settlements = matrix.get("maxSettlements")
    settlements = int(settlements) if isinstance(settlements, (int, float)) and int(settlements) > 0 else base.DEFAULT_MAX_SETTLEMENTS
    result = initial(config["expected"], config["profile"])
    result.update({"status": "running", "attempted": True, "inputs": metadata,
                   "taskInputsDigest": config["taskInputsDigest"],
                   "settings": {"warmup": warmup, "repeats": repeats, "settleTolerance": tolerance, "maxSettlements": settlements},
                   "inputScope": "one Oracle-owned input object reused across all four segments",
                   "timing": {"kind": "maca-torch-event", "unit": "us", "instrumented": False}})
    base._write_json_atomic(Path(config["receipt"]), result)
    for index, role in enumerate(ORDER):
        stats = runner.benchmark_one(oracle if role == "baseline" else candidate, torch, inputs, warmup, repeats,
                                     settle_tolerance=tolerance, max_settlements=settlements)
        result["segments"].append({"index": index, "role": role, **stats})
        base._write_json_atomic(Path(config["receipt"]), result)
    validate_config(config, runner)  # Named risk: source/task mutation during replay.
    first_a, first_b, last_b, last_a = [item["p50Us"] for item in result["segments"]]
    result["comparison"] = {"referenceRepeatChangePct": 100 * (last_a / first_a - 1),
                            "candidateRepeatChangePct": 100 * (last_b / first_b - 1),
                            "firstPairSpeedup": first_a / first_b, "lastPairSpeedup": last_a / last_b}
    result.update({"status": "completed", "usableForOptimization": True})
    base._write_json_atomic(Path(config["receipt"]), result)
    return result


def collect_device_activity(functions, inputs, witness, torch, profile, clock_ns):
    """Separate instrumented invocation; ns come from Kineto's device API.

    A host hook, Event interval or unknown-unit vendor trace is never substituted
    for a missing device activity. Host and Kineto clocks are not subtracted.
    """
    result = {"status": "unknown", "instrumented": True, "profile": profile, "roles": [],
              "scope": "separate-kineto-device-activity-not-formal-or-ordinary-samples",
              "timeUnit": None, "unknownReason": None}
    try:
        profiler = torch.profiler
        cuda = profiler.ProfilerActivity.CUDA
        cpu = profiler.ProfilerActivity.CPU
        if cuda not in profiler.supported_activities():
            result["unknownReason"] = "Installed Torch does not advertise CUDA device activities."
            return result
    except Exception as error:
        result["unknownReason"] = "Kineto device-activity API unavailable: " + str(error)
        return result
    calls, launches = [], []
    result.update(calls=calls, order=list(INTERLEAVED_ORDER), cycles=2, callsPerRole=8)
    try:
        with profiler.profile(activities=[cpu, cuda], record_shapes=False,
                              profile_memory=False, with_stack=False) as capture:
            for ordinal, role in enumerate(INTERLEAVED_ORDER * 2):
                output = None
                started = clock_ns()
                try:
                    output, submitted = witness.invoke(role, profile, "instrumented", ordinal, functions[role], inputs)
                except AuditError:
                    raise
                except Exception as error:
                    raise AuditError("METAX_MEASUREMENT_AUDIT_INSTRUMENTED_INVOCATION_FAILED", str(error)) from error
                ended = clock_ns()
                calls.append({"ordinal": ordinal, "cycle": ordinal // 8, "orderIndex": ordinal % 8,
                              "role": role, "hostStartNs": started, "hostEndNs": ended,
                              "hostCallNs": ended - started, "launches": submitted})
                launches.extend(submitted)
            try:
                torch.cuda.synchronize()
            except Exception as error:
                raise AuditError("METAX_MEASUREMENT_AUDIT_INSTRUMENTED_INVOCATION_FAILED", str(error)) from error
        native = getattr(getattr(capture, "profiler", None), "kineto_results", None)
        if native is None or not callable(getattr(native, "events", None)):
            raise ValueError("The profiler returned no raw Kineto event API.")
        events = []
        for event in native.events():
            device_type = event.device_type()
            if getattr(device_type, "name", None) != "CUDA" and str(device_type) != "DeviceType.CUDA":
                continue
            has_duration = callable(getattr(event, "duration_ns", None))
            has_end = callable(getattr(event, "end_ns", None))
            if not callable(getattr(event, "start_ns", None)) or not (has_duration or has_end):
                raise ValueError("Device activities expose no explicit nanosecond API.")
            start = event.start_ns()
            end = event.end_ns() if has_end else None
            duration = event.duration_ns() if has_duration else end - start
            if (not isinstance(start, int) or isinstance(start, bool) or not isinstance(duration, int)
                    or isinstance(duration, bool) or start < 0 or duration <= 0):
                raise ValueError("Device activity timestamps are not positive integer nanoseconds.")
            if has_end and (not isinstance(end, int) or isinstance(end, bool) or end - start != duration):
                raise ValueError("Device activity's explicit nanosecond endpoints and duration disagree.")
            row = {"name": event.name(), "startNs": start, "endNs": end if has_end else start + duration,
                   "durationNs": duration, "timeUnit": "ns",
                   "unitAuthority": "torch Kineto event.start_ns()/duration_ns()" if has_duration else "torch Kineto event.start_ns()/end_ns()"}
            for field, method in (("correlationId", "correlation_id"), ("deviceIndex", "device_index"), ("deviceResourceId", "device_resource_id")):
                if callable(getattr(event, method, None)):
                    row[field] = _plain(getattr(event, method)())
            events.append(row)
        events.sort(key=lambda item: item["startNs"])
        result["rawDeviceEvents"] = events
        if (not events or len(events) != len(launches)
                or [event["name"] for event in events] != [launch["name"] for launch in launches]
                or len({launch["stream"] for launch in launches}) != 1
                or len({event["startNs"] for event in events}) != len(events)
                or any(events[i]["startNs"] + events[i]["durationNs"] > events[i + 1]["startNs"] for i in range(len(events) - 1))):
            raise ValueError("The isolated interleaved workload did not yield an exact nonoverlapping single-stream device-activity/launch sequence.")
        for event, launch in zip(events, launches):
            event.update(loadId=launch["loadId"], function=launch["function"], stream=launch["stream"],
                         role=launch["role"], ordinal=launch["ordinal"])
        for role in functions:
            result["roles"].append({"role": role, "calls": [call for call in calls if call["role"] == role],
                "deviceEvents": [event for event in events if event["role"] == role],
                "activityBinding": "isolated-interleaved-workload-and-exact-single-stream-launch-sequence-not-native-handle-correlation"})
    except AuditError:
        raise
    except Exception as error:
        result["unknownReason"] = "Device activity collection did not provide trustworthy explicit-unit events: " + str(error)
        return result
    result.update(status="observed", timeUnit="ns", unknownReason=None,
                  limitation="Instrumented kernel activity elapsed time can include device scheduling/preemption; not exclusive SM busy time, not a formal performance verdict.")
    return result


REFERENCE_RAW_SCHEMA = "operator-studio.kineto-raw-events/v1"
REFERENCE_RAW_MAX_EVENTS = 4096
REFERENCE_RAW_MAX_BYTES = 2 * 1024 * 1024
JS_SAFE_INTEGER = 2 ** 53 - 1


def _reference_decimal(value, *, signed=False):
    pattern = r"(?:0|-[1-9][0-9]*|[1-9][0-9]*)" if signed else r"(?:0|[1-9][0-9]*)"
    if not isinstance(value, str) or re.fullmatch(pattern, value) is None:
        raise ValueError("Timestamp/integer evidence is not a canonical decimal string.")
    return int(value)


def _reference_safe(value, *, positive=False):
    if isinstance(value, bool) or not isinstance(value, int) or not (0 < value <= JS_SAFE_INTEGER if positive else 0 <= value <= JS_SAFE_INTEGER):
        raise ValueError("Diagnostic duration/count is outside the JavaScript safe-integer range.")
    return value


def _reference_host_interval(start, end):
    if any(isinstance(v, bool) or not isinstance(v, int) or v < 0 for v in (start, end)):
        raise ValueError("Host clock did not return nonnegative integer nanoseconds.")
    return {"hostStartNs": str(start), "hostEndNs": str(end), "hostCallNs": _reference_safe(end - start)}


def _reference_host_valid(row):
    try:
        return (_reference_decimal(row.get("hostEndNs")) - _reference_decimal(row.get("hostStartNs"))
                == _reference_safe(row.get("hostCallNs")))
    except (ValueError, TypeError):
        return False


def snapshot_reference_events(events, *, target=None):
    """Keep bounded original fields before interpreting any event's role."""
    snapshot = target if target is not None else {}
    snapshot.update({"schemaVersion": REFERENCE_RAW_SCHEMA, "maxEvents": REFERENCE_RAW_MAX_EVENTS,
                "maxBytes": REFERENCE_RAW_MAX_BYTES, "eventCountSeen": 0, "retainedEvents": 0,
                "retainedBytes": 2, "complete": True, "truncated": False,
                "truncationReason": None, "events": []})
    for ordinal, event in enumerate(events):
        snapshot["eventCountSeen"] += 1
        if ordinal >= REFERENCE_RAW_MAX_EVENTS:
            snapshot.update(complete=False, truncated=True, truncationReason="event_limit")
            break
        row = {"ordinal": ordinal, "name": None, "deviceType": {"name": None, "text": None, "value": None},
               "readErrors": [], "missingAPIs": []}
        def read(name):
            try:
                method = getattr(event, name, None)
                if not callable(method):
                    row["missingAPIs"].append(name)
                    return None
                return method()
            except Exception as error:
                row["readErrors"].append(name + ": " + type(error).__name__ + ": " + str(error)[:256])
                return None
        def text(value, field, limit):
            if value is None:
                return None
            if not isinstance(value, str):
                row["readErrors"].append(field + ": non-string value")
                return None
            if len(value) > limit:
                snapshot.update(complete=False, truncated=True, truncationReason="field_limit")
                row["readErrors"].append(field + ": truncated")
            return value[:limit]
        def integer(value, field):
            if value is None:
                return None
            if isinstance(value, bool) or not isinstance(value, int):
                row["readErrors"].append(field + ": non-integer value")
                return None
            return str(value)
        row["name"] = text(read("name"), "name", 4096)
        device = read("device_type")
        if device is not None:
            for key, getter in (("name", lambda: getattr(device, "name", None)),
                                ("text", lambda: str(device)), ("value", lambda: getattr(device, "value", None))):
                try:
                    value = getter()
                    row["deviceType"][key] = integer(value, "deviceType.value") if key == "value" else text(value, "deviceType." + key, 256)
                except Exception as error:
                    row["readErrors"].append("deviceType." + key + ": " + type(error).__name__ + ": " + str(error)[:256])
        for field, method in (("startNs", "start_ns"), ("endNs", "end_ns"), ("durationNs", "duration_ns"),
                              ("correlationId", "correlation_id"), ("linkedCorrelationId", "linked_correlation_id"),
                              ("deviceIndex", "device_index"), ("deviceResourceId", "device_resource_id")):
            row[field] = integer(read(method), method)
        encoded_bytes = len(json.dumps(row, ensure_ascii=True, separators=(",", ":")).encode("utf-8"))
        added = encoded_bytes + bool(snapshot["events"])
        if snapshot["retainedBytes"] + added > REFERENCE_RAW_MAX_BYTES:
            snapshot.update(complete=False, truncated=True, truncationReason="byte_limit")
            break
        snapshot["events"].append(row)
        snapshot["retainedBytes"] += added
        snapshot["retainedEvents"] += 1
        if row["readErrors"]:
            snapshot["complete"] = False
    return snapshot


def classify_reference_events(snapshot, labels):
    """Only explicit CPU spans own calls; GPU annotations never become kernels."""
    rows = snapshot.get("events") or []
    if (snapshot.get("schemaVersion") != REFERENCE_RAW_SCHEMA or snapshot.get("complete") is not True
            or snapshot.get("truncated") is not False or snapshot.get("truncationReason") is not None
            or snapshot.get("maxEvents") != REFERENCE_RAW_MAX_EVENTS or snapshot.get("maxBytes") != REFERENCE_RAW_MAX_BYTES
            or snapshot.get("eventCountSeen") != len(rows) or snapshot.get("retainedEvents") != len(rows)
            or not rows or len(rows) > REFERENCE_RAW_MAX_EVENTS
            or snapshot.get("retainedBytes") != len(json.dumps(rows, ensure_ascii=True, separators=(",", ":")).encode("utf-8"))
            or snapshot["retainedBytes"] > REFERENCE_RAW_MAX_BYTES):
        raise ValueError("Raw Kineto snapshot is incomplete, truncated or inconsistent.")
    output = {"annotations": [], "gpuAnnotations": [], "runtimeApis": [], "deviceEvents": [], "correlations": []}
    api_name = re.compile(r"^(?:cuda|cu|maca|mc|hip)(?:Launch\w*|ModuleLaunchKernel|Memcpy\w*|Memset\w*)(?:_v\d+)?$")
    for ordinal, raw in enumerate(rows):
        if raw.get("ordinal") != ordinal or raw.get("readErrors") or not isinstance(raw.get("name"), str):
            raise ValueError("Raw Kineto event fields were unavailable or invalid.")
        name, device = raw["name"], raw.get("deviceType") or {}
        kinds = set()
        if device.get("name") in ("CPU", "CUDA"):
            kinds.add(device["name"])
        if device.get("text") in ("DeviceType.CPU", "DeviceType.CUDA"):
            kinds.add(device["text"].split(".")[-1])
        if (len(kinds) != 1 or device.get("name") not in (None, "CPU", "CUDA")
                or device.get("text") not in ("DeviceType.CPU", "DeviceType.CUDA")):
            raise ValueError("Raw Kineto event has an unknown or inconsistent device type.")
        kind = next(iter(kinds))
        if kind == "CPU" and name not in labels and not api_name.fullmatch(name):
            continue
        start = _reference_decimal(raw.get("startNs"))
        end = _reference_decimal(raw["endNs"]) if raw.get("endNs") is not None else None
        duration = _reference_decimal(raw["durationNs"], signed=True) if raw.get("durationNs") is not None else None
        if end is None and duration is not None:
            end = start + duration
        if duration is None and end is not None:
            duration = end - start
        _reference_safe(duration, positive=True)
        if end is None or end - start != duration:
            raise ValueError("Explicit activity endpoints and duration are inconsistent.")
        row = {"rawOrdinal": ordinal, "name": name, "startNs": str(start), "endNs": str(end), "durationNs": duration,
               "timeUnit": "ns", "clockDomain": "single-kineto-capture", "unitAuthority": "torch Kineto explicit *_ns APIs"}
        if name in labels:
            row.update(ordinal=labels.index(name), role=ORDER[labels.index(name)])
            if kind == "CPU":
                output["annotations"].append(row)
            else:
                row["eventClass"] = "device_annotation"
                output["gpuAnnotations"].append(row)
            continue
        correlation = _reference_safe(_reference_decimal(raw.get("correlationId")), positive=True)
        row["correlationId"] = correlation
        for key, field in (("linked_correlation_id", "linkedCorrelationId"), ("device_index", "deviceIndex"), ("device_resource_id", "deviceResourceId")):
            if raw.get(field) is not None:
                # Identity metadata is preserved losslessly; a negative native
                # device index is evidence, not an admission of a GPU device.
                _reference_decimal(raw[field], signed=True)
                row[key] = raw[field]
        output["deviceEvents" if kind == "CUDA" else "runtimeApis"].append(row)
    annotations, apis, devices = (output[key] for key in ("annotations", "runtimeApis", "deviceEvents"))
    annotations.sort(key=lambda x: x["ordinal"])
    if (len(annotations) != 4 or [a["name"] for a in annotations] != labels
            or any(_reference_decimal(annotations[i]["endNs"]) > _reference_decimal(annotations[i + 1]["startNs"]) for i in range(3))):
        raise ValueError("The four owned CPU call annotations are missing or duplicated.")
    if not apis or not devices or len({a["correlationId"] for a in apis}) != len(apis):
        raise ValueError("No unique runtime API/device activity correlation is available.")
    for api in apis:
        matches = [a for a in annotations if _reference_decimal(a["startNs"]) <= _reference_decimal(api["startNs"])
                   and _reference_decimal(api["endNs"]) <= _reference_decimal(a["endNs"])]
        if len(matches) != 1:
            raise ValueError("Runtime API is outside a unique owned annotation.")
        api.update(ordinal=matches[0]["ordinal"], role=matches[0]["role"])
    for device in devices:
        matches = [a for a in apis if a["correlationId"] == device["correlationId"]]
        if len(matches) != 1 or _reference_decimal(device["startNs"]) < _reference_decimal(matches[0]["startNs"]):
            raise ValueError("Device activity has no unique same-clock runtime correlation.")
        api = matches[0]
        device.update(ordinal=api["ordinal"], role=api["role"])
        output["correlations"].append({"correlationId": device["correlationId"], "ordinal": api["ordinal"],
            "role": api["role"], "runtimeApi": api["name"], "deviceActivity": device["name"],
            "binding": "exact-raw-Kineto-correlation_id-within-owned-call-annotation"})
    if set(d["ordinal"] for d in devices) != set(range(4)):
        raise ValueError("At least one A/A invocation lacks correlated device activity.")
    return output


def collect_reference_activity(functions, inputs, torch, profile, clock_ns):
    """One bounded instrumented A/A observation, using raw Kineto correlations.

    Runtime API intervals and device activities share one Kineto capture. The
    separately recorded perf_counter_ns hostCall is never a launch measurement.
    """
    result = {"status": "unknown", "instrumented": True, "attempted": False, "profile": profile,
              "scope": "released-reference-kineto-observation-only", "timeUnit": None,
              "clockDomain": "single-kineto-capture", "calls": [], "runtimeApis": [],
              "deviceEvents": [], "gpuAnnotations": [], "correlations": [], "unknownReason": None}
    snapshot_captured = False
    try:
        profiler = torch.profiler
        cpu, gpu = profiler.ProfilerActivity.CPU, profiler.ProfilerActivity.CUDA
        if gpu not in profiler.supported_activities() or not callable(getattr(profiler, "record_function", None)):
            raise ValueError("Installed Torch lacks device activity or owned record_function support.")
        labels = ["operator_studio.released_reference." + str(i) + "." + role for i, role in enumerate(ORDER)]
        result["attempted"] = True
        with profiler.profile(activities=[cpu, gpu], record_shapes=False, profile_memory=False, with_stack=False) as capture:
            for ordinal, (role, label) in enumerate(zip(ORDER, labels)):
                output = None
                with profiler.record_function(label):
                    start = clock_ns()
                    output = functions[role](inputs)
                    end = clock_ns()
                    torch.cuda.synchronize()
                    _check_output(output, torch)
                result["calls"].append({"ordinal": ordinal, "role": role, "annotation": label,
                                        **_reference_host_interval(start, end)})
        native = getattr(getattr(capture, "profiler", None), "kineto_results", None)
        if native is None or not callable(getattr(native, "events", None)):
            raise ValueError("No raw Kineto event API was returned.")
        result["rawSnapshot"] = {}
        snapshot_reference_events(native.events(), target=result["rawSnapshot"])
        snapshot_captured = True
        result.update(classify_reference_events(result["rawSnapshot"], labels))
        result.update(status="observed", timeUnit="ns", unknownReason=None)
    except AuditError:
        raise
    except Exception as error:
        if result.get("rawSnapshot") and not snapshot_captured:
            result["rawSnapshot"]["complete"] = False
        result["unknownReason"] = str(error)
    return result


def observe_reference(config, runner, task, *, torch=None, load_operator=None,
                      clock_ns=time.perf_counter_ns, input_fingerprinter=None, device_activity=None):
    """Primary-only A/A, no formal engine, Triton witness or Gate."""
    if torch is None:
        import torch
    base, root = runner._base(), Path(config["packageRoot"])
    loader = load_operator or runner.load_operator
    oracle = loader(config["oracle"], root, oracle=True)
    candidate = loader(config["candidate"], root)
    matrix = task.get("matrix") or {}
    spec = matrix.get("testSpec") or {}
    seed = (spec.get("generation") or {}).get("seed")
    if isinstance(seed, int) and not isinstance(seed, bool):
        torch.manual_seed(seed)
    profiles = base._named_benchmark_profiles(oracle, spec)
    selected = [p for p in profiles if p["name"] == config["profile"]]
    if len(selected) != 1:
        raise AuditError("METAX_MEASUREMENT_AUDIT_PROFILE_INVALID", "Original primary profile must be unique.")
    inputs = selected[0]["inputs"] if "inputs" in selected[0] else selected[0]["make_inputs"]()
    if not any(getattr(getattr(v, "device", None), "type", None) == "cuda" for v in _device_tensors(inputs, torch)):
        raise AuditError("METAX_MEASUREMENT_AUDIT_INPUT_INVALID", "Reference primary has no device tensor.")
    fingerprint = input_fingerprinter or runner._diagnostics_module().input_fingerprint
    before, metadata = fingerprint(inputs, torch)
    warmup, repeats = _counts(matrix)
    functions = {"baseline": oracle.run, "candidate": candidate.run}
    result = initial(config["expected"], config["profile"])
    result.update(mode=REFERENCE_MODE, status="running", attempted=True,
        sourceIdentityScope="source-identity-only-not-measurement", analysisSource=validate_reference(task, config["expected"]),
        taskInputsDigest=config["taskInputsDigest"], inputFingerprint=before, inputs=metadata,
        settings={"warmup": warmup, "repeats": repeats, "callsPerCycle": 4, "formalSettlementPolicyUnchanged": True},
        samples=[], loadedBinary={"status": "unknown", "reason": "Ordinary Torch runtime; no loaded-binary witness requested or inferred."},
        unknownReason=None,
        timing={"event": {"kind": "maca-torch-event", "unit": "us"},
                "hostCall": {"kind": "perf_counter_ns", "unit": "ns", "scope": "host run(inputs), not runtime enqueue/API"},
                "subtractionOrOverheadCorrection": False},
        deviceActivity={"status": "not_started"})
    persist = lambda: base._write_json_atomic(Path(config["receipt"]), result)
    persist()
    try:
        start, end = torch.cuda.Event(enable_timing=True), torch.cuda.Event(enable_timing=True)
        start.record(); end.record(); end.synchronize(); torch.cuda.synchronize()
        for function in functions.values():
            for _ in range(warmup):
                output = function(inputs)
                _check_output(output, torch)
            torch.cuda.synchronize()
            if fingerprint(inputs, torch)[0] != before:
                raise AuditError("METAX_MEASUREMENT_AUDIT_INPUT_MUTATED", "Reference warmup changed original input.")
        for cycle in range(repeats):
            for position, role in enumerate(ORDER):
                output = None
                start.record(); host_start = clock_ns()
                output = functions[role](inputs)
                host_end = clock_ns(); end.record()
                end.synchronize(); torch.cuda.synchronize()
                _check_output(output, torch)
                elapsed = float(start.elapsed_time(end)) * 1000.0
                if not math.isfinite(elapsed) or elapsed <= 0 or host_end < host_start:
                    raise AuditError("METAX_MEASUREMENT_AUDIT_TIMING_INVALID", "Invalid Event or host-call duration.")
                result["samples"].append({"ordinal": len(result["samples"]), "cycle": cycle, "orderIndex": position,
                    "role": role, "wholeRunEventUs": elapsed, **_reference_host_interval(host_start, host_end)})
            if (cycle + 1) % 25 == 0:
                persist()
        if fingerprint(inputs, torch)[0] != before:
            raise AuditError("METAX_MEASUREMENT_AUDIT_INPUT_MUTATED", "Reference observation changed original input.")
        result["summary"] = {role: {"samples": len(values), "p50EventUs": base._percentile(values, .5),
                                    "p95EventUs": base._percentile(values, .95),
                                    "p50HostCallNs": base._percentile([s["hostCallNs"] for s in result["samples"] if s["role"] == role], .5),
                                    "p95HostCallNs": base._percentile([s["hostCallNs"] for s in result["samples"] if s["role"] == role], .95)}
            for role in functions for values in [[s["wholeRunEventUs"] for s in result["samples"] if s["role"] == role]]}
        persist()
        result["deviceActivity"] = (device_activity or collect_reference_activity)(functions, inputs, torch, config["profile"], clock_ns)
        result["summary"]["activity"] = {"status": result["deviceActivity"].get("status"),
            "runtimeApiCount": len(result["deviceActivity"].get("runtimeApis") or []),
            "deviceActivityCount": len(result["deviceActivity"].get("deviceEvents") or []),
            "correlationCount": len(result["deviceActivity"].get("correlations") or [])}
        if fingerprint(inputs, torch)[0] != before:
            raise AuditError("METAX_MEASUREMENT_AUDIT_INPUT_MUTATED", "Instrumented observation changed original input.")
        validate_config(config, runner)
        result.update(status="completed" if result["deviceActivity"].get("status") == "observed" else "unknown",
            comparison={"sourceEffect": "not_measured", "knowledgeEffect": "not_measured", "gateVerdict": "not_produced",
                        "physicalCause": "unknown", "clockDomains": "Host perf_counter and Kineto remain separate; no Event-host subtraction."})
        if result["status"] == "unknown":
            result["unknownReason"] = result["deviceActivity"].get("unknownReason") or "Correlated runtime/device activities unavailable."
            result["error"] = {"code": "METAX_MEASUREMENT_AUDIT_ACTIVITY_UNAVAILABLE", "message": result["deviceActivity"].get("unknownReason") or "Correlated runtime/device activities unavailable."}
        persist()
        return result
    except Exception as error:
        result.update(status="failed", error={"code": error_code(error, "METAX_MEASUREMENT_AUDIT_FAILED"), "message": str(error)})
        persist()
        raise


def validate_reference_receipt(receipt, task, config):
    """No verdict: verify the owned child's exact scope, counts and raw identity."""
    def require(value):
        if not value:
            raise AuditError("METAX_MEASUREMENT_AUDIT_RECEIPT_INVALID", "Released-reference receipt changed source, scope, counts or timing identity.")
    warmup, repeats = _counts(task.get("matrix") or {})
    require(receipt.get("mode") == REFERENCE_MODE and receipt.get("status") in ("completed", "unknown")
        and receipt.get("advisoryOnly") is True and receipt.get("publishable") is False
        and receipt.get("usableForOptimization") is False and receipt.get("analysisSource") == validate_reference(task, config["expected"])
        and receipt.get("sourceIdentityScope") == "source-identity-only-not-measurement"
        and receipt.get("order") == list(ORDER) and receipt.get("settings") == {"warmup": warmup, "repeats": repeats, "callsPerCycle": 4, "formalSettlementPolicyUnchanged": True})
    samples = receipt.get("samples") or []
    require(len(samples) == repeats * 4 and bool(re.fullmatch(r"sha256:[a-f0-9]{64}", str(receipt.get("inputFingerprint", ""))))
            and not any(key in receipt for key in ("benchmark", "correctness", "experienceEvidence"))
            and (receipt.get("loadedBinary") or {}).get("status") == "unknown"
            and receipt.get("timing") == {"event": {"kind": "maca-torch-event", "unit": "us"},
                "hostCall": {"kind": "perf_counter_ns", "unit": "ns", "scope": "host run(inputs), not runtime enqueue/API"},
                "subtractionOrOverheadCorrection": False})
    for i, sample in enumerate(samples):
        require(sample.get("ordinal") == i and sample.get("cycle") == i // 4 and sample.get("orderIndex") == i % 4
            and sample.get("role") == ORDER[i % 4] and isinstance(sample.get("wholeRunEventUs"), (int, float))
            and not isinstance(sample.get("wholeRunEventUs"), bool) and math.isfinite(sample["wholeRunEventUs"]) and sample["wholeRunEventUs"] > 0
            and _reference_host_valid(sample))
    percentile = lambda values, fraction: sorted(values)[math.floor((len(values) - 1) * fraction)]
    summary = {role: {"samples": len(values), "p50EventUs": percentile(values, .5), "p95EventUs": percentile(values, .95),
                     "p50HostCallNs": percentile([s["hostCallNs"] for s in samples if s["role"] == role], .5),
                     "p95HostCallNs": percentile([s["hostCallNs"] for s in samples if s["role"] == role], .95)}
        for role in ("baseline", "candidate") for values in [[s["wholeRunEventUs"] for s in samples if s["role"] == role]]}
    activity = receipt.get("deviceActivity") or {}
    summary["activity"] = {"status": activity.get("status"), "runtimeApiCount": len(activity.get("runtimeApis") or []),
        "deviceActivityCount": len(activity.get("deviceEvents") or []), "correlationCount": len(activity.get("correlations") or [])}
    require(receipt.get("summary") == summary)
    require(activity.get("profile") == config["profile"] and activity.get("instrumented") is True)
    require((receipt["status"] == "completed" and activity.get("status") == "observed" and activity.get("timeUnit") == "ns"
             and bool(activity.get("correlations")))
            or (receipt["status"] == "unknown" and activity.get("status") == "unknown" and bool(activity.get("unknownReason"))))
    raw = activity.get("rawSnapshot")
    if raw is not None:
        require(isinstance(raw, dict) and raw.get("schemaVersion") == REFERENCE_RAW_SCHEMA
                and raw.get("maxEvents") == REFERENCE_RAW_MAX_EVENTS and raw.get("maxBytes") == REFERENCE_RAW_MAX_BYTES
                and isinstance(raw.get("events"), list) and len(raw["events"]) <= REFERENCE_RAW_MAX_EVENTS
                and raw.get("retainedEvents") == len(raw["events"])
                and isinstance(raw.get("eventCountSeen"), int) and raw["eventCountSeen"] >= len(raw["events"])
                and raw.get("retainedBytes") == len(json.dumps(raw["events"], ensure_ascii=True, separators=(",", ":")).encode("utf-8"))
                and raw["retainedBytes"] <= REFERENCE_RAW_MAX_BYTES)
    if activity.get("status") == "observed":
        require(activity.get("attempted") is True and activity.get("clockDomain") == "single-kineto-capture"
                and len(activity.get("calls") or []) == 4)
        labels = ["operator_studio.released_reference." + str(i) + "." + role for i, role in enumerate(ORDER)]
        try:
            classified = classify_reference_events(raw or {}, labels)
        except (ValueError, TypeError, KeyError):
            require(False)
        require(all(activity.get(key) == value for key, value in classified.items()))
        for i, (annotation, call) in enumerate(zip(classified["annotations"], activity["calls"])):
            require(call.get("annotation") == annotation["name"] and call.get("ordinal") == i
                    and call.get("role") == ORDER[i] and _reference_host_valid(call))

def _counts(matrix):
    warmup, repeats = matrix.get("warmup", 50), matrix.get("repeats", 200)
    if (isinstance(warmup, bool) or not isinstance(warmup, int) or warmup < 0
            or isinstance(repeats, bool) or not isinstance(repeats, int) or repeats < 1):
        raise AuditError("METAX_MEASUREMENT_AUDIT_PLAN_INVALID", "Frozen warmup/repeats must be invocation counts.")
    return warmup, repeats


def _device_tensors(value, torch):
    if isinstance(value, torch.Tensor):
        yield value
    elif isinstance(value, dict):
        for child in value.values():
            yield from _device_tensors(child, torch)
    elif isinstance(value, (tuple, list)):
        for child in value:
            yield from _device_tensors(child, torch)


def _check_output(output, torch):
    if any(getattr(getattr(value, "device", None), "type", None) != "cuda" for value in _device_tensors(output, torch)):
        raise AuditError("METAX_MEASUREMENT_AUDIT_OUTPUT_INVALID", "Observed implementation returned a CPU/foreign tensor.")


def observe_interleaved(config, runner, task, *, torch=None, load_operator=None,
                        clock_ns=time.perf_counter_ns, correctness_runner=None,
                        input_fingerprinter=None, witness_factory=None, device_activity=None):
    base, matrix = runner._base(), task.get("matrix") or {}
    source = comparison_source(task)
    receipt = Path(config["receipt"])
    owned = Path(config["task"]).resolve().parent / "analysis"
    if receipt.parent.is_symlink() or not receipt.parent.resolve().is_relative_to(owned):
        raise AuditError("METAX_MEASUREMENT_AUDIT_OWNERSHIP_INVALID", "Comparison source must be materialized in this task's owned analysis directory.")
    comparison = receipt.parent / "comparison.py"
    encoded = source["runPy"].encode("utf-8")
    if comparison.exists() or comparison.is_symlink():
        if comparison.is_symlink() or not comparison.is_file() or comparison.read_bytes() != encoded:
            raise AuditError("METAX_MEASUREMENT_AUDIT_SOURCE_DRIFT", "Owned comparison input already differs from frozen bytes.")
    else:
        with comparison.open("xb") as stream:
            stream.write(encoded)
    config["comparison"] = str(comparison)
    validate_config(config, runner)
    if source["sourceDigest"] == config["expected"]["oracleDigest"]:
        raise AuditError("METAX_MEASUREMENT_AUDIT_COMPARISON_INVALID", "The comparison implementation cannot substitute for the independent Oracle.")
    if torch is None:
        import torch
    loader = load_operator or runner.load_operator
    root = Path(config["packageRoot"])
    oracle = loader(config["oracle"], root, oracle=True)
    modules = {"comparison": loader(comparison, receipt.parent), "candidate": loader(config["candidate"], root)}
    warmup, repeats = _counts(matrix)
    spec = matrix.get("testSpec") or {}
    cases = matrix.get("correctnessCases")
    if isinstance(cases, bool) or not isinstance(cases, int) or cases < 1:
        raise AuditError("METAX_MEASUREMENT_AUDIT_PLAN_INVALID", "The original full correctness case count is required.")
    correctness_spec = spec.get("correctness") or {}
    defaults = config.get("correctnessDefaults") or {}
    tolerances = {key: correctness_spec.get(key, defaults.get(key)) for key in ("atol", "rtol")}
    if any(isinstance(v, bool) or not isinstance(v, (int, float)) or not math.isfinite(v) or v < 0 for v in tolerances.values()):
        raise AuditError("METAX_MEASUREMENT_AUDIT_PLAN_INVALID", "Exact frozen/runner correctness tolerances are required.")
    fingerprint = input_fingerprinter or runner._diagnostics_module().input_fingerprint
    run_correctness = correctness_runner or (lambda implementation, runtime, count, atol, rtol, test_spec, reference:
        base._run_correctness(implementation, runtime, count, atol, rtol, test_spec, reference, None, True))
    factory = witness_factory or TritonLoadWitness
    activity = device_activity or collect_device_activity
    result = initial(config["expected"], config["profile"])
    result.update({"mode": INTERLEAVED_MODE, "status": "running", "attempted": True,
                   "taskInputsDigest": config["taskInputsDigest"], "comparisonSource": source_summary(source),
                   "order": list(INTERLEAVED_ORDER), "settings": {"warmup": warmup, "repeats": repeats,
                       "cyclesPerProfile": repeats, "callsPerCycle": len(INTERLEAVED_ORDER),
                       "correctnessCases": cases, "correctnessTolerances": tolerances,
                       "formalSettlementPolicyUnchanged": True},
                   "correctness": {}, "profiles": [], "loadedKernels": [],
                   "deviceActivity": {"instrumented": True, "status": "not_started", "profiles": []},
                   "timing": {"wholeRun": {"kind": "maca-torch-event", "unit": "us", "scope": "entire-run-with-launch-witness-hooks"},
                              "hostCall": {"kind": "perf_counter_ns", "unit": "ns", "scope": "entire-host-run-call-including-observer"},
                              "hostSubmit": {"kind": "perf_counter_ns", "unit": "ns", "scope": "Triton-launch-enter-to-exit-not-device-execution"},
                              "profilerInstrumented": False, "launchHookInstrumented": True,
                              "subtractionOrOverheadCorrection": False},
                   "inputScope": "one Oracle-owned input object per profile, reused by both frozen implementations",
                   "comparison": None, "usableForOptimization": False})
    seed = (spec.get("generation") or {}).get("seed")
    def reset_seed():
        if isinstance(seed, int) and not isinstance(seed, bool):
            torch.manual_seed(seed)
    def persist():
        base._write_json_atomic(receipt, result)
    persist()
    witness = None
    try:
        with factory(source_paths={"comparison": comparison, "candidate": Path(config["candidate"])}, clock_ns=clock_ns) as witness:
            # All loads and byte hashes occur before sampling. Correctness remains
            # the fixed engine's full independent-Oracle path, not a new test.
            for role, implementation in modules.items():
                reset_seed()
                checked, _ = witness.invoke(role, "correctness", "warmup", -1,
                    lambda unused, implementation=implementation: run_correctness(implementation, torch, cases,
                        tolerances["atol"], tolerances["rtol"], spec, oracle), None)
                result["correctness"][role] = checked
                persist()
                if checked.get("status") != "passed" or checked.get("passed") is not True or checked.get("passedCases") != cases or checked.get("executedCases") != cases:
                    raise AuditError("METAX_MEASUREMENT_AUDIT_CORRECTNESS_FAILED", "The full Oracle correctness check failed for " + role)
            reset_seed()
            profiles = base._named_benchmark_profiles(oracle, spec)
            if not 1 <= len(profiles) <= MAX_PROFILES or len({p["name"] for p in profiles}) != len(profiles):
                raise AuditError("METAX_MEASUREMENT_AUDIT_PROFILE_INVALID", "One to eight unique frozen Oracle profiles are required.")
            result["profileNames"] = [item["name"] for item in profiles]
            functions = {role: implementation.run for role, implementation in modules.items()}
            ordinal = 0
            for profile in profiles:
                name = profile["name"]
                inputs = profile["inputs"] if "inputs" in profile else profile["make_inputs"]()
                if not any(getattr(getattr(value, "device", None), "type", None) == "cuda" for value in _device_tensors(inputs, torch)):
                    raise AuditError("METAX_MEASUREMENT_AUDIT_INPUT_INVALID", "Oracle profile has no MACA device tensor.")
                before, metadata = fingerprint(inputs, torch)
                record = {"name": name, "inputFingerprint": before, "inputs": metadata, "samples": [],
                          "checkpoints": [], "status": "warming"}
                result["profiles"].append(record)
                start, end = torch.cuda.Event(enable_timing=True), torch.cuda.Event(enable_timing=True)
                start.record(); end.record(); end.synchronize(); torch.cuda.synchronize()
                for role, function in functions.items():
                    for index in range(warmup):
                        output, _ = witness.invoke(role, name, "warmup", index, function, inputs)
                        _check_output(output, torch)
                    torch.cuda.synchronize()
                    if fingerprint(inputs, torch)[0] != before:
                        raise AuditError("METAX_MEASUREMENT_AUDIT_INPUT_MUTATED", "Warmup changed the Oracle-owned profile input.")
                result["loadedKernels"] = witness.records()
                record["status"] = "sampling"
                persist()
                for cycle in range(repeats):
                    for order_index, role in enumerate(INTERLEAVED_ORDER):
                        output = None  # Release prior result before both timers.
                        start.record()
                        host_start = clock_ns()
                        output, launches = witness.invoke(role, name, "sample", ordinal, functions[role], inputs)
                        host_end = clock_ns()
                        end.record()
                        end.synchronize(); torch.cuda.synchronize()
                        _check_output(output, torch)
                        elapsed, host = float(start.elapsed_time(end)) * 1000.0, host_end - host_start
                        if not math.isfinite(elapsed) or elapsed <= 0 or not isinstance(host, int) or isinstance(host, bool) or host < 0:
                            raise AuditError("METAX_MEASUREMENT_AUDIT_TIMING_INVALID", "Observed Event/host sample is invalid.")
                        record["samples"].append({"ordinal": ordinal, "cycle": cycle, "orderIndex": order_index,
                            "role": role, "wholeRunEventUs": elapsed, "hostStartNs": host_start,
                            "hostEndNs": host_end, "hostCallNs": host, "launches": launches})
                        ordinal += 1
                    if (cycle + 1) % 25 == 0 and cycle + 1 < repeats:
                        checkpoint = {"afterCycle": cycle, "nextCycle": cycle + 1, "startedNs": clock_ns(),
                                      "endedNs": None, "scope": "host-receipt-I/O-outside-all-sample-intervals"}
                        record["checkpoints"].append(checkpoint)
                        persist()
                        checkpoint["endedNs"] = clock_ns()
                if fingerprint(inputs, torch)[0] != before:
                    raise AuditError("METAX_MEASUREMENT_AUDIT_INPUT_MUTATED", "Sampling changed the Oracle-owned profile input.")
                record["status"] = "completed"
                record["summary"] = {role: {"samples": len(values), "p50Us": base._percentile(values, .5),
                                             "p95Us": base._percentile(values, .95)}
                    for role in functions for values in [[s["wholeRunEventUs"] for s in record["samples"] if s["role"] == role]]}
                # Separate short profiling invocation; no activity duration enters
                # the Event sample list or formal evidence/Gate.
                if any(item.get("status") == "unknown" for item in result["deviceActivity"]["profiles"]):
                    observed = {"status": "unknown", "instrumented": True, "profile": name, "roles": [],
                                "unknownReason": "A preceding profile lacked trustworthy device-activity capability; not retried."}
                else:
                    observed = activity(functions, inputs, witness, torch, name, clock_ns)
                result["deviceActivity"]["profiles"].append(observed)
                if fingerprint(inputs, torch)[0] != before:
                    raise AuditError("METAX_MEASUREMENT_AUDIT_INPUT_MUTATED", "Instrumented observation changed the Oracle-owned input.")
                validate_config(config, runner)
                persist()
            result["loadedKernels"] = witness.records()
        validate_config(config, runner)
        result["deviceActivity"]["status"] = "observed" if all(item.get("status") == "observed" for item in result["deviceActivity"]["profiles"]) else "unknown"
        result.update(status="completed", comparison={"kind": "descriptive-interleaved-source-observation",
            "sourceEffect": "unknown", "knowledgeEffect": "not_measured", "gateVerdict": "not_produced",
            "clockDomains": "Host monotonic and Kineto timestamps are distinct; no cross-clock subtraction."})
        persist()
        return result
    except Exception as error:
        if witness is not None:
            result["loadedKernels"] = witness.records()
        result.update(status="failed", usableForOptimization=False,
                      error={"code": error_code(error, "METAX_MEASUREMENT_AUDIT_FAILED"), "message": str(error)})
        persist()
        raise


def validate_interleaved_receipt(receipt, task, config):
    """Coordinator-side structural checks; no device/module loading or verdict."""
    def require(condition, message):
        if not condition:
            raise AuditError("METAX_MEASUREMENT_AUDIT_RECEIPT_INVALID", message)
    matrix = task.get("matrix") or {}
    warmup, repeats = _counts(matrix)
    require(receipt.get("mode") == INTERLEAVED_MODE and receipt.get("status") == "completed"
            and receipt.get("advisoryOnly") is True and receipt.get("publishable") is False
            and receipt.get("usableForOptimization") is False
            and receipt.get("comparisonSource") == source_summary(comparison_source(task))
            and receipt.get("order") == list(INTERLEAVED_ORDER), "Interleaved source/role/scope identity is invalid.")
    settings = receipt.get("settings") or {}
    cases = matrix.get("correctnessCases")
    require(settings.get("warmup") == warmup and settings.get("repeats") == repeats
            and settings.get("cyclesPerProfile") == repeats and settings.get("callsPerCycle") == 8
            and settings.get("correctnessCases") == cases, "Observation changed frozen counts.")
    tolerances = (matrix.get("testSpec") or {}).get("correctness") or {}
    defaults = config.get("correctnessDefaults") or {}
    require(settings.get("correctnessTolerances") == {key: tolerances.get(key, defaults.get(key)) for key in ("atol", "rtol")},
            "Observation changed correctness tolerances.")
    for role in ("comparison", "candidate"):
        checked = (receipt.get("correctness") or {}).get(role) or {}
        require(checked.get("status") == "passed" and checked.get("passed") is True
                and checked.get("executedCases") == cases and checked.get("passedCases") == cases,
                "The full independent Oracle correctness result is missing.")
    profiles = receipt.get("profiles") or []
    names = [p.get("name") for p in profiles if isinstance(p, dict)]
    benchmark = ((matrix.get("testSpec") or {}).get("benchmark") or {})
    require(1 <= len(profiles) <= MAX_PROFILES and len(names) == len(profiles)
            and all(isinstance(name, str) and name for name in names) and len(set(names)) == len(names)
            and receipt.get("profileNames") == names and names[0] == config["profile"]
            and set(benchmark.get("requiredProfiles") or []).issubset(names), "Frozen profile observations are incomplete.")
    loads = receipt.get("loadedKernels") or []
    require(isinstance(loads, list) and bool(loads), "Actual compiled-load evidence is absent.")
    by_id = {}
    for loaded in loads:
        require(isinstance(loaded, dict) and isinstance(loaded.get("loadId"), str)
                and loaded["loadId"] not in by_id and bool(re.fullmatch(r"sha256:[a-f0-9]{64}", str(loaded.get("binarySha256", ""))))
                and isinstance(loaded.get("binaryBytes"), int) and loaded["binaryBytes"] > 0
                and loaded.get("scope") == "actual-load-binary-return-and-launch-handle", "Compiled-load identity is invalid.")
        by_id[loaded["loadId"]] = loaded
    ordinal = 0
    for profile in profiles:
        samples = profile.get("samples") or []
        require(profile.get("status") == "completed" and len(samples) == repeats * len(INTERLEAVED_ORDER)
                and isinstance(profile.get("inputFingerprint"), str) and bool(profile["inputFingerprint"]),
                "Interleaved raw observations or input bytes are missing.")
        for index, sample in enumerate(samples):
            role = INTERLEAVED_ORDER[index % 8]
            value, host = sample.get("wholeRunEventUs"), sample.get("hostCallNs")
            require(sample.get("role") == role and sample.get("ordinal") == ordinal
                    and sample.get("cycle") == index // 8 and sample.get("orderIndex") == index % 8
                    and isinstance(value, (int, float)) and not isinstance(value, bool) and math.isfinite(value) and value > 0
                    and isinstance(host, int) and not isinstance(host, bool) and host >= 0
                    and isinstance(sample.get("hostStartNs"), int) and isinstance(sample.get("hostEndNs"), int)
                    and sample["hostEndNs"] - sample["hostStartNs"] == host,
                    "Raw sample order or Event/host clock values are invalid.")
            launches = sample.get("launches") or []
            require(isinstance(launches, list) and bool(launches), "A sample has no actual launch witness.")
            for launch in launches:
                loaded = by_id.get(launch.get("loadId")) or {}
                require(loaded and launch.get("function") == loaded.get("function") and launch.get("name") == loaded.get("name")
                        and launch.get("role") == role and launch.get("profile") == profile["name"]
                        and launch.get("phase") == "sample" and launch.get("ordinal") == ordinal
                        and any(b.get("role") == role for b in loaded.get("bindings", []))
                        and isinstance(launch.get("hostSubmitNs"), int) and launch["hostSubmitNs"] >= 0
                        and isinstance(launch.get("hostStartNs"), int) and isinstance(launch.get("hostEndNs"), int)
                        and launch["hostEndNs"] - launch["hostStartNs"] == launch["hostSubmitNs"],
                        "A sample's actual loaded function/submit interval is unbound.")
            ordinal += 1
    activity = receipt.get("deviceActivity") or {}
    require(activity.get("instrumented") is True and activity.get("status") in ("observed", "unknown")
            and [item.get("profile") for item in activity.get("profiles", [])] == names,
            "Separate device-activity observations are incomplete.")
    for observation in activity["profiles"]:
        require(observation.get("instrumented") is True and observation.get("status") in ("observed", "unknown"),
                "Device-activity scope is invalid.")
        if observation["status"] == "unknown":
            require(isinstance(observation.get("unknownReason"), str) and bool(observation["unknownReason"]), "Unknown activity has no reason.")
            continue
        require(observation.get("timeUnit") == "ns" and observation.get("cycles") == 2
                and observation.get("callsPerRole") == 8
                and [call.get("role") for call in observation.get("calls", [])] == list(INTERLEAVED_ORDER * 2)
                and [r.get("role") for r in observation.get("roles", [])] == ["comparison", "candidate"],
                "Instrumented activities lack exact role/explicit-unit identity.")
        for role in observation["roles"]:
            events = role.get("deviceEvents") or []
            require(bool(events) and len(role.get("calls", [])) == 8, "Observed device activity has no events or complete fixed calls.")
            for event in events:
                require(event.get("loadId") in by_id and event.get("timeUnit") == "ns"
                        and event.get("unitAuthority") in ("torch Kineto event.start_ns()/duration_ns()", "torch Kineto event.start_ns()/end_ns()")
                        and isinstance(event.get("durationNs"), int) and not isinstance(event["durationNs"], bool) and event["durationNs"] > 0
                        and event.get("role") == role["role"] and isinstance(event.get("startNs"), int) and isinstance(event.get("endNs"), int)
                        and event["endNs"] - event["startNs"] == event["durationNs"],
                        "Device activity lacks concrete loaded binary and duration_ns evidence.")


def collect(task, task_dir, candidate, oracle, expected, collector, runner, *, execute, correctness_defaults=None):
    """Coordinator-side bounded collection. No Torch import in this process."""
    plan = (task.get("payload") or {}).get("diagnosticsPlan") or {}
    result = initial(expected, plan.get("profile"))
    new_mode, reference_mode = interleaved(task), released_reference(task)
    if new_mode:
        result.update(mode=INTERLEAVED_MODE, order=list(INTERLEAVED_ORDER), profiles=[], loadedKernels=[])
    if reference_mode:
        result.update(mode=REFERENCE_MODE, analysisSource=(task.get("payload") or {}).get("analysisSource"),
                      sourceIdentityScope="source-identity-only-not-measurement", unknownReason=None, summary=None, timing=None)
    if not requested(task):
        return result
    base = runner._base()
    attempt = None
    try:
        if os.environ.get("OPERATOR_DIAGNOSTICS_MODE") == "mock":
            raise AuditError("METAX_MEASUREMENT_AUDIT_SIMULATED", "Explicit mock mode cannot execute a real observation.")
        if collector.started is None:
            collector.started = time.monotonic()
        timeout = min(45.0, collector.remaining())
        if timeout <= 0:
            raise AuditError("METAX_MEASUREMENT_AUDIT_BUDGET_INSUFFICIENT", "Original shared analysis budget or deadline has expired.")
        attempt = Path(task_dir) / "analysis" / ("reproducibility-" + uuid.uuid4().hex)
        attempt.mkdir(parents=True, exist_ok=False)
        config = {"task": str(Path(task_dir) / "task.json"), "taskDigest": digest(Path(task_dir) / "task.json"),
                  "taskInputsDigest": task_inputs_digest(task),
                  "candidate": str(candidate), "oracle": str(oracle), "expected": expected, "profile": plan.get("profile"),
                  "packageRoot": os.environ.get("OPERATOR_PREPARED_PACKAGE_ROOT", str(task_dir)),
                  "receipt": str(attempt / "receipt.json")}
        if new_mode and correctness_defaults is not None:
            config["correctnessDefaults"] = correctness_defaults
        if new_mode:
            config["comparison"] = str(attempt / "comparison.py")
            with Path(config["comparison"]).open("xb") as stream:
                stream.write(comparison_source(task)["runPy"].encode("utf-8"))
        validate_config(config, runner)
        result["taskInputsDigest"] = config["taskInputsDigest"]
        config_path = attempt / "config.json"
        base._write_json_atomic(config_path, config)
        result["attempted"] = True
        result["artifacts"] = {"directory": str(attempt), "receipt": config["receipt"]}
        outcome = execute([sys.executable, str(Path(__file__).resolve()), "--target", str(config_path)],
                          task_dir, attempt / "stdout.txt", attempt / "stderr.txt", timeout)
        result["execution"] = outcome
        result["resourceRelease"] = outcome.get("resourceRelease")
        base._write_json_atomic(attempt / "execution.json", outcome)
        if not (outcome.get("resourceRelease") or {}).get("confirmed"):
            raise AuditError("METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED", "Observation process release is unconfirmed.")
        receipt_path = Path(config["receipt"])
        receipt = load(receipt_path) if receipt_path.is_file() and not receipt_path.is_symlink() else None
        if receipt and all(receipt.get(k) == v for k, v in expected.items()) and receipt.get("profile") == config["profile"]:
            keys = ("segments", "inputs", "settings", "timing", "inputScope")
            if new_mode:
                keys += ("mode", "comparisonSource", "correctness", "profileNames", "profiles", "loadedKernels", "deviceActivity")
            if reference_mode:
                keys += ("mode", "sourceIdentityScope", "analysisSource", "inputFingerprint", "samples", "loadedBinary", "deviceActivity", "summary", "unknownReason")
            result.update({k: receipt[k] for k in keys if k in receipt})
        if outcome.get("timedOut"):
            raise AuditError("METAX_MEASUREMENT_AUDIT_TIMEOUT", "ABBA observation exceeded the remaining shared budget.")
        if outcome.get("exitCode") != 0:
            failure = (receipt or {}).get("error") or {}
            raise AuditError(failure.get("code") or "METAX_MEASUREMENT_AUDIT_PROCESS_FAILED", failure.get("message") or "Observation process exited unsuccessfully.")
        validate_config(config, runner)
        if not receipt or any(receipt.get(k) != v for k, v in expected.items()) or receipt.get("profile") != config["profile"] or receipt.get("schemaVersion") != SCHEMA or receipt.get("taskInputsDigest") != config["taskInputsDigest"]:
            raise AuditError("METAX_MEASUREMENT_AUDIT_BINDING_INVALID", "Observation receipt does not match this task and sources.")
        if reference_mode:
            validate_reference_receipt(receipt, task, config)
        elif new_mode:
            validate_interleaved_receipt(receipt, task, config)
        else:
            segments = receipt.get("segments") or []
            if receipt.get("status") != "completed" or [s.get("role") for s in segments] != list(ORDER) or any(not isinstance(s.get("p50Us"), (int, float)) or not math.isfinite(s["p50Us"]) or s["p50Us"] <= 0 for s in segments):
                raise AuditError("METAX_MEASUREMENT_AUDIT_RECEIPT_INVALID", "Completed finite ABBA observations are missing.")
        result.update({"status": receipt["status"] if reference_mode else "completed",
                       "usableForOptimization": not (new_mode or reference_mode), "comparison": receipt["comparison"]})
        if reference_mode:
            result["error"] = receipt.get("error")
        result["artifacts"]["receiptDigest"] = digest(receipt_path)
    except Exception as error:
        code = error_code(error, "METAX_MEASUREMENT_AUDIT_FAILED")
        if result["attempted"] and not result.get("resourceRelease"):
            # An interrupted execution call gives no process-release witness.
            code = "METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED"
            result["resourceRelease"] = {"confirmed": False, "scope": "diagnostic-subtree"}
        result.update({"status": "timeout" if code == "METAX_MEASUREMENT_AUDIT_TIMEOUT" else "failed",
                       "usableForOptimization": False, "error": {"code": code, "message": str(error)}})
    if attempt:
        base._write_json_atomic(attempt / "collection.json", result)
    return result


if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[1] != "--target":
        raise SystemExit("Expected --target owned-config.json")
    config = load(sys.argv[2])
    runner = module(Path(__file__).with_name("runner.py"), "metax_reproducibility_runner")
    try:
        observe(config, runner)
    except Exception as error:
        receipt = Path(config["receipt"])
        result = load(receipt) if receipt.is_file() else initial(config["expected"], config["profile"])
        result.update({"status": "failed", "attempted": True, "usableForOptimization": False,
                       "error": {"code": error_code(error, "METAX_MEASUREMENT_AUDIT_TARGET_FAILED"), "message": str(error)}})
        runner._base()._write_json_atomic(receipt, result)
        raise SystemExit(1)
