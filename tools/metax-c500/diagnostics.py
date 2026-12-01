"""Bounded, out-of-band C500 diagnostics. No process or GPU work at import."""
import datetime
from decimal import Decimal, localcontext
import copy
import ctypes
import hashlib
import importlib.util
import json
import math
import os
from pathlib import Path
import re
import shlex
import shutil
import signal
import subprocess
import sys
import time
import uuid

METRICS = ("Total Cycles", "Achieved waves", "AP MMA Duty ratio")
CLEANUP_SECONDS = 5
MARKER_NAMES = {phase: "phase_" + phase + "_7fb4915d4131" for phase in ("before_range", "inside_range", "after_range")}
MARKER_LAUNCH_COUNTS = {"before_range": 2, "inside_range": 3, "after_range": 4}
MARKER_REPORT_COUNTS = {"before_range": 0, "inside_range": 3, "after_range": 0}
MARKER_SCHEMA = "operator-studio.metax-profiler-range-markers/v1"
MAX_REPORT_JSON_FILES = 64 + 2 * MARKER_REPORT_COUNTS["inside_range"]
SELECTOR_PROTOCOL = "literal-argv-no-comma-escaping"
SELECTOR_UNSUPPORTED = "METAX_PROFILER_SELECTOR_UNSUPPORTED"


class DiagnosticError(RuntimeError):
    def __init__(self, code, message):
        super().__init__(message)
        self.code = code


def digest(file):
    return "sha256:" + hashlib.sha256(Path(file).read_bytes()).hexdigest()


def load_json(file):
    return json.loads(Path(file).read_text(encoding="utf-8"))


def parse_trace(file):
    raw = load_json(file)
    events = []
    for event in raw.get("traceEvents", []):
        args = event.get("args", {})
        # API calls also have X phases; only dispatch records carry kernel resources.
        if event.get("ph") != "X" or not isinstance(args.get("mem"), dict) or not args.get("grid") or not args.get("block"):
            continue
        if not event.get("name") or not all(isinstance(event.get(key), (int, float)) and not isinstance(event[key], bool) and math.isfinite(event[key]) for key in ("ts", "dur")) or event["dur"] < 0:
            raise DiagnosticError("METAX_DIAGNOSTIC_TRACE_INVALID", "Invalid kernel event timing.")
        # This producer does not declare its timestamp unit. Do not assume Chrome us.
        events.append({**event, "timeUnit": "unknown", "sourceFile": Path(file).name})
    if not events:
        raise DiagnosticError("METAX_DIAGNOSTIC_TRACE_EMPTY", "Trace contains no kernel dispatch with resource evidence.")
    return events


def verify_trace_window(events, report, phase, receipt_file, adapter_digest, roles, *, role=None):
    """Bound dispatch starts only; unknown ts/dur units forbid interval arithmetic."""
    def unknown(message):
        raise DiagnosticError("METAX_DIAGNOSTIC_TRACE_PHASE_UNKNOWN", message)
    if (phase.get("status") != "unknown" or phase.get("mechanism") != "same-invocation-kernel-markers"
            or phase.get("warmupCalls") != 5 or phase.get("sampleCalls") != 5):
        unknown("Trace requires this target's exact five-warmup/five-sample marker protocol.")
    roles = tuple(roles)
    if roles not in (("candidate",), ("baseline",), ("candidate", "baseline")):
        unknown("Trace role order must be one role or candidate then baseline.")
    role = role or (roles[0] if len(roles) == 1 else None)
    if role not in roles:
        unknown("The requested trace role is missing from this invocation.")
    validate_phase_evidence(phase, (role,), False)
    receipt_hash = digest(receipt_file)
    receipt = load_json(receipt_file)
    receipt_phases = receipt.get("rolePhaseEvidence", {})
    phase_without_hash = {key: value for key, value in phase.items() if key != "receiptHash"}
    if receipt_phases.get(role) != phase_without_hash or phase.get("receiptHash") != receipt_hash:
        unknown("Trace phase witness does not match this invocation's target receipt.")
    if len(roles) == 2:
        if receipt.get("traceRoleOrder") != list(roles) or set(receipt_phases) != set(roles):
            unknown("A combined trace requires both ordered role receipts.")
        previous_end = None
        for current in roles:
            observed_phase = receipt_phases[current]
            validate_phase_evidence(observed_phase, (current,), False)
            sequence = observed_phase["targetSequence"]
            if previous_end is not None and sequence[0]["monotonicNs"] < previous_end:
                unknown("Trace role windows overlap or contradict the target role order.")
            previous_end = sequence[-1]["monotonicNs"]
    markers = phase.get("markerWitness") or {}
    if markers.get("adapterSourceDigest") != adapter_digest:
        unknown("Trace marker source differs from this invocation's adapter.")
    if events != parse_trace(report):
        unknown("Dispatch records differ from this invocation's exact raw report.")
    domains = set()
    for event in events:
        args = event.get("args") or {}
        domain = (event.get("pid"), event.get("cat"), args.get("device_id"))
        if (event.get("sourceFile") != Path(report).name or event.get("timeUnit") != "unknown"
                or not isinstance(event.get("ts"), int) or isinstance(event["ts"], bool)
                or not isinstance(domain[0], int) or isinstance(domain[0], bool)
                or not isinstance(domain[1], str) or not domain[1]
                or not isinstance(domain[2], int) or isinstance(domain[2], bool) or domain[2] < 0):
            unknown("All dispatches must share an explicit same-report device clock domain and exact integer ts starts.")
        domains.add(domain)
    if len(domains) != 1:
        unknown("A trace with different device/process/category clock domains cannot supply one sampling window.")
    observed = {key: [event for event in events if event["name"] == name] for key, name in MARKER_NAMES.items()}
    counts = {key: len(rows) for key, rows in observed.items()}
    expected_counts = {key: count * len(roles) for key, count in MARKER_LAUNCH_COUNTS.items()}
    if counts != expected_counts:
        unknown("This invocation requires a complete before=2, inside=3, after=4 marker window per role; observed " + str(counts))
    ordered = sorted((event for rows in observed.values() for event in rows), key=lambda event: event["ts"])
    one_window = [name for key, name in MARKER_NAMES.items() for _ in range(MARKER_LAUNCH_COUNTS[key])]
    expected = one_window * len(roles)
    starts = [event["ts"] for event in ordered]
    if [event["name"] for event in ordered] != expected or len(set(starts)) != len(starts):
        unknown("Trace marker starts are missing strict, complete role window order.")
    windows, marker_ranges = {}, []
    for index, current in enumerate(roles):
        group = ordered[index * len(one_window):(index + 1) * len(one_window)]
        inside = max(event["ts"] for event in group if event["name"] == MARKER_NAMES["inside_range"])
        after = min(event["ts"] for event in group if event["name"] == MARKER_NAMES["after_range"])
        windows[current] = (inside, after)
        marker_ranges.extend(((group[0]["ts"], inside), (after, group[-1]["ts"])))
    start, end = windows[role]
    sample, names = [], []
    for event in events:
        if event["name"] in MARKER_NAMES.values():
            continue
        # Synchronized marker groups contain only controls. An interleaved
        # workload dispatch is ambiguous even though duration units are unknown.
        if any(low <= event["ts"] <= high for low, high in marker_ranges):
            unknown("A workload dispatch starts on or inside a synchronized marker group.")
        if start < event["ts"] < end:
            sample.append(event)
            if event["name"] not in names: names.append(event["name"])
    if not valid_workload_names(names):
        raise DiagnosticError("METAX_DIAGNOSTIC_KERNEL_UNKNOWN", "The verified sample window must contain one to eight complete workload names; no truncation or frequency fallback is allowed.")
    for event in events:
        event["phase"] = ("marker" if event["name"] in MARKER_NAMES.values() else
                          "sample" if start < event["ts"] < end else "outside-sample")
    pid, category, device = next(iter(domains))
    return {"status": "sample_window_verified", "mechanism": "same-invocation-kernel-markers", "timeUnit": "unknown",
        "sourceFile": Path(report).name, "reportSha256": digest(report), "receiptHash": receipt_hash,
        "adapterSourceDigest": adapter_digest, "markerNames": dict(MARKER_NAMES), "observedCounts": counts,
        "role": role, "roleOrder": list(roles), "roleWindowIndex": roles.index(role),
        "boundary": {"start": start, "end": end}, "sampleDispatchCount": len(sample), "excludedDispatchCount": len(events) - len(sample),
        "scope": "marker-bracketed-dispatches-not-exclusive-role-attribution",
        "orderingWitness": {"field": "ts", "comparison": "integer-ts-start-order-only", "deviceId": device,
            "pid": pid, "category": category, "hostSequence": "same-receipt-synchronized-markers",
            "limitation": "same-report-device-start-order-only; no-duration-arithmetic-no-overlap-or-exclusive-attribution"}}, names


def _profiler_display_unit(name, display, value):
    """Require a known display format and the raw value at its shown precision."""
    def invalid():
        raise DiagnosticError("METAX_DIAGNOSTIC_METRIC_INVALID", "Profiler display value/unit differs from raw metric: " + name)

    if isinstance(display, (int, float)) and not isinstance(display, bool):
        if name != "Achieved waves" or not math.isfinite(display) or display != value:
            invalid()
        return "count"
    if not isinstance(display, str):
        invalid()
    if name == "Total Cycles" and display.endswith("(Kcycles)"):
        number, unit = display[:-len("(Kcycles)")], "Kcycles"
    elif name == "AP MMA Duty ratio" and display.endswith("%"):
        number, unit = display[:-1], "percent"
    elif name == "Achieved waves":
        number, unit = display, "count"
    else:
        invalid()
    match = re.fullmatch(r"[+-]?(?:[0-9]+|[1-9][0-9]{0,2}(?:,[0-9]{3})+)(?:\.([0-9]+))?", number)
    if not match:
        invalid()
    normalized = number.replace(",", "")
    # Real reports round display decimals (e.g. 1942.841 -> 1,942.84).
    # Compare only within half the last shown decimal place, never a relative tolerance.
    with localcontext() as context:
        context.prec = max(28, len(normalized), len(str(value))) + 2
        tolerance = Decimal("0.5").scaleb(-len(match[1] or ""))
        if abs(Decimal(str(value)) - Decimal(normalized)) > tolerance:
            invalid()
    return unit


def parse_profiler(directory, expected_names, requested_metrics=METRICS):
    kernels = []
    for file in sorted(Path(directory).glob("[0-9]*_dumped_result.json")):
        match = re.fullmatch(r"\d+_(.+)_dumped_result\.json", file.name)
        if not match or match[1] not in expected_names:
            continue
        display_file = file.with_name(file.name.replace("_dumped_result.json", ".txt.json"))
        displays = {item["name"]: item.get("value") for group in load_json(display_file).values() for item in group}
        values = []
        for group in load_json(file).values():
            for item in group:
                if item.get("name") not in requested_metrics:
                    continue
                value, name = item.get("data"), item["name"]
                if item.get("isError") is not False or not isinstance(value, (int, float)) or isinstance(value, bool) or not math.isfinite(value):
                    raise DiagnosticError("METAX_DIAGNOSTIC_METRIC_INVALID", str(item))
                display = displays.get(name)
                unit = _profiler_display_unit(name, display, value)
                values.append({"name": name, "value": value, "unit": unit, "displayValue": display, "sourceFile": file.name})
        if set(item["name"] for item in values) != set(requested_metrics):
            raise DiagnosticError("METAX_DIAGNOSTIC_METRIC_MISSING", "Per-kernel report lacks requested metrics.")
        kernels.append({"kernelName": match[1], "metrics": values})
    if not kernels or set(item["kernelName"] for item in kernels) != set(expected_names):
        raise DiagnosticError("METAX_DIAGNOSTIC_PROFILE_EMPTY", "Fresh per-kernel reports do not cover requested kernels.")
    return {"kernels": kernels}


def valid_workload_names(names):
    return (isinstance(names, list) and 0 < len(names) <= 8
        and all(isinstance(name, str) and name and len(name) <= 2048 and not name.startswith("-")
            and not any(ord(char) < 32 for char in name) for name in names)
        and len(set(names)) == len(names) and not set(names).intersection(MARKER_NAMES.values()))


def selector_capability(names, tool_version, hardware):
    """Keep full identities. Installed 3.8.1.4 has no witnessed comma escape."""
    if not valid_workload_names(names):
        raise DiagnosticError("METAX_DIAGNOSTIC_KERNEL_UNKNOWN", "Profiler requires at most eight bounded, unique non-marker workload names.")
    selectors = sorted(list(names) + list(MARKER_NAMES.values()))
    encoded = json.dumps(selectors, ensure_ascii=False, separators=(",", ":")).encode("utf-8")
    unsupported = [name for name in names if "," in name]
    identity = {"schemaVersion": "operator-studio.profiler-selector-failure/v1",
        "toolVersion": tool_version, "selectorProtocol": SELECTOR_PROTOCOL,
        "selectorDigest": "sha256:" + hashlib.sha256(encoded).hexdigest(),
        "deviceIdentity": {"vendor": hardware.get("vendor"), "deviceIndex": hardware.get("deviceIndex"),
            "deviceName": hardware.get("deviceName"), "driver": (hardware.get("versions") or {}).get("driver"),
            "maca": (hardware.get("versions") or {}).get("maca")},
        "unsupportedKernelNames": unsupported}
    for key in ("slice", "target"):
        if key in hardware: identity["deviceIdentity"][key] = copy.deepcopy(hardware[key])
    capability = {"protocol": SELECTOR_PROTOCOL, "toolVersion": tool_version,
        "status": "unsupported" if unsupported else ("observed-literal-protocol" if tool_version == "3.8.1.4" else "literal-report-validation-required"),
        "kernelNames": list(names), "unsupportedKernelNames": unsupported,
        "selectorDigest": identity["selectorDigest"],
        "scope": "full-exact-kernel-names-no-splitting-alias-or-witnessed-native-escaping"}
    return capability, identity


def unsupported_profile(names, context):
    capability, identity = selector_capability(names, context.get("toolVersion"), context.get("hardware") or {})
    role_context = {key: context.get(key) for key in ("profile", "candidateSourceDigest", "oracleDigest", "toolVersion", "hardware")}
    role_context.update(role="baseline", executedSourceDigest=context.get("oracleDigest"),
        collectionScope="candidate_only", comparisonUsable=False, warmStateVerified=False, selectorCapability=capability)
    return {"tool": "mcProfiler", "status": "not_supported", "source": "unavailable", "real": False,
        "simulated": False, "attempted": False, "code": SELECTOR_UNSUPPORTED,
        "error": "The full baseline selectors contain commas; no reliable exact native selector escape is witnessed. Candidate-only counters cannot provide a paired profile comparison.",
        "collectionScope": "candidate_only", "comparisonUsable": False,
        "failureClassification": "structural", "retryable": False,
        "retryCondition": "selector_protocol_or_tool_version_changed", "selectorFailureIdentity": identity,
        "diagnosticContext": role_context}


def process_snapshot():
    """Linux pid/start ticks identities; no process group escape from supervisor."""
    result = {}
    for file in Path("/proc").glob("[0-9]*/stat"):
        try:
            raw = file.read_text(); fields = raw[raw.rfind(")") + 2:].split()
            result[int(file.parent.name)] = (int(fields[1]), fields[19], fields[0])
        except (OSError, ValueError, IndexError):
            pass
    return result


def descendants(root, snapshot):
    found = {root}
    while True:
        added = {pid for pid, (parent, _, _) in snapshot.items() if parent in found}
        if added <= found:
            return found
        found.update(added)


def _owned_identity(pid, identity, snapshot):
    """A missing census row is not proof that an already-owned process exited."""
    row = snapshot.get(pid)
    if row is None:
        try:
            raw = Path("/proc", str(pid), "stat").read_text()
            fields = raw[raw.rfind(")") + 2:].split()
            row = (int(fields[1]), fields[19], fields[0])
        except (FileNotFoundError, ProcessLookupError):
            return {"status": "gone", "state": None}
        except (OSError, ValueError, IndexError) as error:
            return {"status": "unknown", "state": None, "error": type(error).__name__}
    return {"status": "matching" if row[1] == identity else "replaced", "state": row[2]}


def run_owned(argv, cwd, stdout_path, stderr_path, timeout):
    if not Path("/proc").is_dir():
        raise DiagnosticError("METAX_DIAGNOSTIC_PLATFORM_UNSUPPORTED", "Owned diagnostic subprocesses require Linux /proc.")
    # If a vendor launcher exits before the first poll, its grandchildren must
    # remain attributable here rather than silently becoming PID 1's children.
    libc = ctypes.CDLL(None, use_errno=True)
    previous = ctypes.c_int()
    if libc.prctl(37, ctypes.byref(previous), 0, 0, 0) != 0 or libc.prctl(36, 1, 0, 0, 0) != 0:
        raise DiagnosticError("METAX_DIAGNOSTIC_OWNER_UNAVAILABLE", "Cannot establish temporary child-subreaper ownership.")
    try:
        return _run_owned_subreaper(argv, cwd, stdout_path, stderr_path, timeout)
    finally:
        if libc.prctl(36, previous.value, 0, 0, 0) != 0:
            raise DiagnosticError("METAX_DIAGNOSTIC_OWNER_RESTORE_FAILED", "Cannot restore child-subreaper state.")


def _run_owned_subreaper(argv, cwd, stdout_path, stderr_path, timeout):
    started = time.monotonic()
    known = {}
    timed_out = False
    owner = os.getpid()
    before = process_snapshot()
    previous_children = {pid: before[pid][1] for pid in descendants(owner, before) if pid in before}
    with open(stdout_path, "w", encoding="utf-8") as out, open(stderr_path, "w", encoding="utf-8") as err:
        process = subprocess.Popen(argv, cwd=cwd, stdout=out, stderr=err)
        direct = {"pid": process.pid, "startTicks": None, "firstObservedState": None, "lastObservedState": None}
        signals, descendant_evidence = [], {}
        def observe():
            snap = process_snapshot()
            if process.pid in snap:
                row = snap[process.pid]
                if direct["startTicks"] is None:
                    direct.update(startTicks=row[1], firstObservedState=row[2])
                direct["lastObservedState"] = row[2]
            owned = descendants(owner, snap)
            for old_pid, old_identity in previous_children.items():
                if old_pid != owner and old_pid in snap and snap[old_pid][1] == old_identity:
                    owned.difference_update(descendants(old_pid, snap))
            # Never signal the coordinator, even if its first /proc read failed.
            known.update({pid: snap[pid][1] for pid in owned if pid != owner and pid in snap and previous_children.get(pid) != snap[pid][1]})
            return snap
        while True:
            observe()
            if process.poll() is not None:
                break
            if time.monotonic() - started >= timeout:
                timed_out = True
                break
            time.sleep(.05)
        # A successful launcher may leave a helper behind. It is still ours.
        def remaining_descendants():
            snap = observe()
            remaining = []
            for pid, identity in known.items():
                if pid == process.pid:
                    continue
                if descendant_evidence.get(pid, {}).get("status") == "reaped" and descendant_evidence[pid]["startTicks"] == identity:
                    continue
                record = {"pid": pid, "startTicks": identity, **_owned_identity(pid, identity, snap)}
                if record["status"] == "matching" and record["state"] == "Z":
                    # A leader can be Z while another thread still runs. Reap an
                    # adopted child, rather than treating its leader state as exit.
                    try:
                        reaped, _ = os.waitpid(pid, os.WNOHANG)
                        if reaped == pid:
                            record["status"] = "reaped"
                    except ChildProcessError:
                        pass  # Not adopted yet; the matching identity stays owned.
                    except OSError as error:
                        record.update(status="unknown", error=type(error).__name__)
                descendant_evidence[pid] = record
                if record["status"] in ("matching", "unknown"):
                    remaining.append(record)
            return remaining

        def signal_owned(pid, identity, sig, scope):
            record = {"pid": pid, "startTicks": identity, "signal": signal.Signals(sig).name, "scope": scope}
            try:
                if scope == "direct-child":
                    # Popen retains direct-child ownership even when /proc omits
                    # the PID or reports Z before waitpid can confirm its exit.
                    process.send_signal(sig)
                    record["outcome"] = "requested"
                else:
                    os.kill(pid, sig)
                    record["outcome"] = "sent"
            except ProcessLookupError:
                record["outcome"] = "gone"
            except OSError as error:
                record.update(outcome="error", error=type(error).__name__)
            signals.append(record)

        for sig, wait in ((signal.SIGTERM, 1.0), (signal.SIGKILL, 2.0)):
            if process.poll() is None:
                signal_owned(process.pid, direct["startTicks"], sig, "direct-child")
            for record in remaining_descendants():
                if record["status"] == "matching":
                    signal_owned(record["pid"], record["startTicks"], sig, "descendant")
            stop = time.monotonic() + wait
            while time.monotonic() < stop:
                remaining = remaining_descendants()
                if process.poll() is not None and not remaining:
                    break
                time.sleep(.03)
        try:
            direct["wait"] = {"status": "exited", "exitCode": process.wait(timeout=.5)}
        except subprocess.TimeoutExpired:
            direct["wait"] = {"status": "timeout", "exitCode": None}
        except OSError as error:
            direct["wait"] = {"status": "unknown", "exitCode": None, "error": type(error).__name__}
        remaining = remaining_descendants()
        released = direct["wait"]["status"] == "exited" and not remaining
    return {"exitCode": process.returncode, "durationMs": round((time.monotonic() - started) * 1000), "timedOut": timed_out,
            "resourceRelease": {"confirmed": released, "scope": "diagnostic-subtree"},
            "processEvidence": {"ownerPid": owner, "timeoutSeconds": timeout, "directChild": direct, "signals": signals,
                                "descendants": list(descendant_evidence.values()), "remainingDescendants": remaining}}


def fresh_file(file, directory, started_ns):
    file, directory = Path(file), Path(directory).resolve()
    if file.is_symlink() or not file.resolve().is_relative_to(directory) or not file.is_file() or file.stat().st_mtime_ns < started_ns:
        raise DiagnosticError("METAX_DIAGNOSTIC_STALE_REPORT", "Report is absent, outside its owned directory, or predates this attempt: " + str(file))
    if file.stat().st_size > 32 * 1024 * 1024:
        raise DiagnosticError("METAX_DIAGNOSTIC_REPORT_TOO_LARGE", "Report exceeds the bounded parser size.")


def create_start_marker(directory):
    """Use the filesystem's timestamp precision, not a finer wall-clock sample.

    The directory is a new exclusive attempt. Equal timestamps are valid on a
    coarse filesystem; attempt ownership and unique profiler casename are still
    required independently, so timestamp equality never admits an old directory.
    """
    marker = Path(directory) / "collection-start.json"
    with marker.open("x", encoding="utf-8") as stream:
        json.dump({"attempt": Path(directory).name}, stream)
        stream.flush()
        os.fsync(stream.fileno())
    return marker.stat().st_mtime_ns


def retain_owned_profiler_reports(output, case, attempt, started_ns):
    """Retain fresh case-owned raw evidence; this does not admit its conditions."""
    paths = re.findall(r"(?:output path is:|perf done, please check report file)\s*([^\r\n]+)", output)
    if not paths or len(set(path.strip() for path in paths)) != 1:
        raise DiagnosticError("METAX_DIAGNOSTIC_REPORT_PATH_UNKNOWN", "Tool did not identify one report directory.")
    source = Path(paths[0].strip())
    if not source.is_absolute() or source.is_symlink() or not source.is_dir() or source.stat().st_mtime_ns < started_ns:
        raise DiagnosticError("METAX_DIAGNOSTIC_STALE_REPORT", "Profiler directory is not new for this attempt.")
    fresh_file(source / (case + ".json"), source, started_ns)
    fresh_file(source / "mcProfiler.json", source, started_ns)
    files = sorted(source.glob("*.json"))
    if len(files) > MAX_REPORT_JSON_FILES or sum(file.stat().st_size for file in files) > 128 * 1024 * 1024:
        raise DiagnosticError("METAX_DIAGNOSTIC_REPORT_TOO_LARGE", "Profiler JSON reports exceed bounded archive size.")
    for file in files:
        fresh_file(file, source, started_ns)
    destination = Path(attempt) / "reports"
    destination.mkdir(exist_ok=True)
    reports = []
    for file in files:
        shutil.copy2(file, destination / file.name)
        reports.append(destination / file.name)
    return source, destination, reports


def archive_profiler_reports(output, case, names, attempt, started_ns):
    """Retain owned bytes before strict selector admission; config is not a range witness."""
    source, destination, reports = retain_owned_profiler_reports(output, case, attempt, started_ns)
    config = load_json(destination / "mcProfiler.json").get("conditions", {})
    if config.get("is_perkernel") is not True or set(config.get("kernelnames", [])) != set(names):
        raise DiagnosticError("METAX_DIAGNOSTIC_REPORT_MISMATCH", "Profiler report conditions differ from this command.")
    return source, destination, reports


def verify_marker_reports(directory, selector_names, requested_metrics):
    """Same-invocation per-launch evidence, not a cached calibration exemption."""
    launches, index_names = {}, {}
    for file in sorted(Path(directory).glob("*.json")):
        match = re.fullmatch(r"(\d+)_(.+?)(_dumped_result|\.txt)\.json", file.name)
        if not match:
            continue
        index, name, representation = int(match[1]), match[2], match[3]
        if re.fullmatch(r"period\d+", name):
            continue  # Producer period aggregates are not per-kernel launches.
        if index < 1 or name not in selector_names or (index in index_names and index_names[index] != name):
            raise DiagnosticError("METAX_DIAGNOSTIC_MARKER_REPORT_INVALID", "Per-kernel index or selector is ambiguous.")
        index_names[index] = name
        row = launches.setdefault((index, name), {})
        if representation in row:
            raise DiagnosticError("METAX_DIAGNOSTIC_MARKER_REPORT_INVALID", "Duplicate per-launch representation or index alias.")
        row[representation] = file
    counts, witnesses = {}, []
    for phase, name in MARKER_NAMES.items():
        selected = [(key, files) for key, files in launches.items() if key[1] == name]
        counts[phase] = len(selected)
        for (index, _), files in selected:
            if set(files) != {"_dumped_result", ".txt"}:
                raise DiagnosticError("METAX_DIAGNOSTIC_MARKER_REPORT_INVALID", "Marker launch lacks its raw/display pair.")
            witnesses.append({"index": index, "kernelName": name,
                "sourceFiles": [{"path": "reports/" + file.name, "sha256": digest(file)} for file in files.values()]})
    if counts != MARKER_REPORT_COUNTS:
        raise DiagnosticError("METAX_DIAGNOSTIC_REPORT_PHASE_MISMATCH", "Same-invocation marker reports must be before=0, inside=3, after=0; observed " + str(counts))
    # Check actual finite, non-error metric reports, not filenames alone. The
    # paired display/raw files are two representations of one indexed launch.
    marker_metrics = parse_profiler(directory, [MARKER_NAMES["inside_range"]], requested_metrics)
    if len(marker_metrics["kernels"]) != MARKER_REPORT_COUNTS["inside_range"]:
        raise DiagnosticError("METAX_DIAGNOSTIC_MARKER_REPORT_INVALID", "Marker metric reports do not match the indexed launches.")
    return {"schemaVersion": MARKER_SCHEMA, "status": "same-invocation-marker-counts-verified",
        "markerNames": dict(MARKER_NAMES), "expectedReportCounts": dict(MARKER_REPORT_COUNTS),
        "observedReportCounts": counts, "launchReports": witnesses, "selectorNames": list(selector_names),
        "workloadKernelNames": [name for name in selector_names if name not in MARKER_NAMES.values()],
        "scope": "selected-marker-inclusion-and-exclusion-not-timestamp-or-exclusive-role-attribution"}


class Collector:
    def __init__(self, task, task_dir, candidate, oracle, hardware, atomic_write, *, execute=run_owned):
        self.task, self.root = task, Path(task_dir)
        self.candidate, self.oracle = Path(candidate), Path(oracle)
        self.hardware, self.write, self.execute = hardware, atomic_write, execute
        self.plan = (task.get("payload") or {}).get("diagnosticsPlan") or {}
        self.started = None
        self.kernels = []
        self.kernel_selection = None
        self.release_unconfirmed = False
        self.role_kernels = {}
        self.role_selections = {}
        self.trace_contexts = {}

    def remaining(self):
        budget = self.plan.get("budgetMs", 0)
        if isinstance(budget, bool) or not isinstance(budget, (int, float)) or not math.isfinite(budget) or budget <= 0:
            return 0
        remaining = min(budget, 180000) / 1000 - (time.monotonic() - self.started)
        # This is the supervisor's original task deadline, never a renewed clock.
        try:
            deadline = datetime.datetime.fromisoformat(self.task["deadlineAt"].replace("Z", "+00:00")).timestamp()
            payload_deadline = (self.task.get("payload") or {}).get("deadline")
            if payload_deadline:
                deadline = min(deadline, datetime.datetime.fromisoformat(payload_deadline.replace("Z", "+00:00")).timestamp())
            remaining = min(remaining, deadline - time.time())
        except (KeyError, ValueError, TypeError):
            return 0
        return remaining - CLEANUP_SECONDS

    def collect(self, kind):
        paired = self.plan.get("baselineComparison") is True and not (
            kind == "profiler" and self.plan.get("role") == "candidate")
        if kind not in self.plan.get("tools", []) or ((self.task.get("payload") or {}).get(kind) or {}).get("enabled") is not True:
            result = self._collect(kind)
            if paired: result["baseline"] = copy.deepcopy(result)
            return result
        if not paired:
            return self._collect(kind)
        if kind == "tracer":
            # A single owned target loads Torch once. Role identity comes from
            # two complete synchronized marker windows, never kernel-name guesses.
            collection = self._collect(kind, "combined")
            result, baseline = copy.deepcopy(collection), copy.deepcopy(collection)
            for item, role in ((result, "candidate"), (baseline, "baseline")):
                context = item.get("diagnosticContext")
                if context:
                    traces = context.pop("roleTraceEvidence", {})
                    phases = context.pop("rolePhaseEvidence", {})
                    context.update(role=role,
                        executedSourceDigest=context["candidateSourceDigest"] if role == "candidate" else context["oracleDigest"],
                        collectionSharing="single-process-sequential-marker-bracketed-role-windows")
                    if item.get("status") == "completed":
                        role_trace = traces[role]
                        item["events"] = role_trace["events"]
                        context.update({key: value for key, value in role_trace.items() if key != "events"})
                        context["phaseEvidence"] = phases[role]
            result["baseline"] = baseline
            return result
        # One profiler process avoids creating two Torch contexts concurrently and
        # shares the original 180-second budget with both traces and observation.
        left, right = self.role_kernels.get("candidate", []), self.role_kernels.get("baseline", [])
        if left and valid_workload_names(right) and any("," in name for name in right):
            # Do not repeat a known native-selector failure or silently narrow
            # the candidate selector set. Only the candidate target executes.
            result = self._collect(kind, "candidate", unsupported_baseline_names=right)
            context = result.get("diagnosticContext") or {}
            if context.get("phaseControlCapability"):
                result["baseline"] = unsupported_profile(right, context)
            else:
                result["baseline"] = {"tool": "mcProfiler", "status": "skipped", "source": "unavailable",
                    "real": False, "simulated": False, "attempted": False, "collectionScope": "candidate_only",
                    "comparisonUsable": False, "code": result.get("code"),
                    "error": "The candidate-only profile did not reach a confirmed profiler capability; no baseline collector was started."}
            return result
        if left and right and not set(left).intersection(right) and len(left) + len(right) <= 8:
            collection = self._collect(kind, "combined")
            result = copy.deepcopy(collection)
            baseline = copy.deepcopy(collection)
            for item, role, names in ((result, "candidate", left), (baseline, "baseline", right)):
                context = item.get("diagnosticContext")
                if context:
                    context["role"] = role
                    context["collectionScope"] = "paired"
                    context["comparisonUsable"] = item.get("status") == "completed"
                    context["executedSourceDigest"] = context["candidateSourceDigest"] if role == "candidate" else context["oracleDigest"]
                    context["kernelSelection"] = self.role_selections.get(role)
                    context["collectionSharing"] = "single-process-disjoint-observed-kernel-names-not-exclusive-attribution"
                    context["phaseEvidence"] = (context.get("rolePhaseEvidence") or {}).get(role)
                    context.pop("rolePhaseEvidence", None)
                if item.get("metrics"):
                    item["metrics"]["kernels"] = [kernel for kernel in item["metrics"]["kernels"] if kernel["kernelName"] in names]
            result["baseline"] = baseline
            return result
        result = self._collect(kind, "candidate")
        overlap = bool(set(left).intersection(right))
        budget_missing = result.get("code") == "METAX_DIAGNOSTIC_BUDGET_INSUFFICIENT"
        result["baseline"] = {
            "collectionScope": "candidate_only", "comparisonUsable": False,
            "tool": "mcProfiler", "status": "skipped", "source": "unavailable", "real": False,
            "simulated": False, "attempted": False,
            "code": "METAX_DIAGNOSTIC_BUDGET_INSUFFICIENT" if budget_missing else ("METAX_DIAGNOSTIC_KERNEL_ATTRIBUTION_AMBIGUOUS" if overlap else "METAX_DIAGNOSTIC_BASELINE_KERNEL_UNKNOWN"),
            "error": "A combined profile requires fresh, disjoint candidate and baseline trace kernel names (at most eight total).",
            "diagnosticContext": {"role": "baseline", "profile": self.plan.get("profile"),
                "candidateSourceDigest": digest(self.candidate), "oracleDigest": digest(self.oracle),
                "executedSourceDigest": digest(self.oracle)},
        }
        return result

    def _collect(self, kind, role="candidate", unsupported_baseline_names=None):
        tool_name = "mcTracer" if kind == "tracer" else "mcProfiler"
        if kind == "tracer":
            for target_role in (("candidate", "baseline") if role == "combined" else (role,)):
                self.role_kernels.pop(target_role, None)
                self.role_selections.pop(target_role, None)
                self.trace_contexts.pop(target_role, None)
                if target_role == "candidate": self.kernels, self.kernel_selection = [], None
        result = {"tool": tool_name, "status": "not_requested", "source": "unavailable", "real": False, "simulated": False,
                  "attempted": False, "code": "METAX_DIAGNOSTIC_NOT_REQUESTED"}
        if kind == "profiler":
            result.update(collectionScope="paired" if role == "combined" else "candidate_only", comparisonUsable=False)
        payload = self.task.get("payload") or {}
        if kind not in self.plan.get("tools", []) or (payload.get(kind) or {}).get("enabled") is not True:
            return result
        if os.environ.get("OPERATOR_DIAGNOSTICS_MODE") == "mock":
            return {**result, "status": "mocked", "source": "mock", "simulated": True,
                    "code": "METAX_DIAGNOSTIC_SIMULATED", "error": "Explicit mock mode; no real diagnostic process was started."}
        if self.release_unconfirmed:
            return {**result, "status": "skipped", "code": "METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED",
                    "resourceRelease": {"confirmed": False, "scope": "diagnostic-subtree"},
                    "error": "A preceding diagnostic did not confirm process release; no further tool may run."}
        if self.started is None:
            self.started = time.monotonic()
        attempt = self.root / "analysis" / (kind + "-" + role + "-" + uuid.uuid4().hex)
        attempt.mkdir(parents=True, exist_ok=False)
        result["artifactDir"] = str(attempt)
        case, names, started_ns = None, None, None
        try:
            if self.plan.get("schemaVersion") != "operator-studio.diagnostic-plan/v1" or self.plan.get("policy") != "on-demand" or not isinstance(self.plan.get("profile"), str):
                raise DiagnosticError("METAX_DIAGNOSTIC_PLAN_INVALID", "A frozen on-demand diagnostic plan and named profile are required.")
            if self.remaining() < 10:
                raise DiagnosticError("METAX_DIAGNOSTIC_BUDGET_INSUFFICIENT", "Original task/diagnostic budget has no sampling and cleanup allowance.")
            tool = shutil.which(tool_name)
            if not tool:
                raise DiagnosticError("METAX_DIAGNOSTIC_TOOL_UNAVAILABLE", tool_name + " is not on PATH.")
            version_argv = [tool, "--help"] if kind == "tracer" else [tool, "version"]
            version = self.execute(version_argv, attempt, attempt / "version.stdout.txt", attempt / "version.stderr.txt", min(10, self.remaining()))
            result["versionProbe"] = version
            if not version.get("resourceRelease", {}).get("confirmed"):
                self.release_unconfirmed = True
                result["resourceRelease"] = version.get("resourceRelease", {"confirmed": False})
                raise DiagnosticError("METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED", "Version probe did not release its subtree.")
            if version.get("timedOut") or version["exitCode"] != 0 or not version.get("resourceRelease", {}).get("confirmed"):
                raise DiagnosticError("METAX_DIAGNOSTIC_VERSION_FAILED", "Tool version probe failed or did not release its subtree.")
            raw_version = (attempt / "version.stdout.txt").read_text(encoding="utf-8", errors="replace") + (attempt / "version.stderr.txt").read_text(encoding="utf-8", errors="replace")
            found = re.search(r"(?:version\s*:\s*[^\n]*\n[^\n]*?\*+\s*)?(\d+\.\d+\.\d+\.\d+(?:-[a-z0-9]+)?)", raw_version, re.I)
            if not found:
                raise DiagnosticError("METAX_DIAGNOSTIC_VERSION_UNKNOWN", "Tool emitted no parseable version.")
            context = {"profile": self.plan["profile"], "candidateSourceDigest": digest(self.candidate), "oracleDigest": digest(self.oracle),
                       "toolVersion": found[1], "hardware": self.hardware, "planReason": self.plan.get("reason"), "reportHashes": [],
                       "role": role, "executedSourceDigest": digest(self.oracle if role == "baseline" else self.candidate)}
            result["diagnosticContext"] = context
            if kind == "profiler":
                context.update(collectionScope=result["collectionScope"], comparisonUsable=False, warmStateVerified=False)
            target = {"candidate": str(self.candidate), "oracle": str(self.oracle), "task": str(self.root / "task.json"),
                      "profile": self.plan["profile"], "role": role, "candidateDigest": context["candidateSourceDigest"], "oracleDigest": context["oracleDigest"],
                      "receipt": str(attempt / "target-receipt.json")}
            if kind == "profiler":
                if self.remaining() < 10:
                    raise DiagnosticError("METAX_DIAGNOSTIC_BUDGET_INSUFFICIENT", "No original budget remains for the profiler capability probe.")
                capability = self.execute([tool, "--help"], attempt, attempt / "capability.stdout.txt", attempt / "capability.stderr.txt", min(10, self.remaining()))
                result["capabilityProbe"] = capability
                if not capability.get("resourceRelease", {}).get("confirmed"):
                    self.release_unconfirmed = True
                    result["resourceRelease"] = capability.get("resourceRelease", {"confirmed": False})
                    raise DiagnosticError("METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED", "Capability probe did not release its subtree.")
                help_text = (attempt / "capability.stdout.txt").read_text(encoding="utf-8", errors="replace")
                if capability.get("timedOut") or capability.get("exitCode") != 0 or not all(flag in help_text for flag in ("--custom", "--counts 0", "mcProfilerStart", "mcProfilerStop")):
                    raise DiagnosticError("METAX_DIAGNOSTIC_PHASE_CONTROL_UNAVAILABLE", "Installed profiler does not witness explicit API range control and unlimited kernel counters.")
                context["phaseControlCapability"] = {"mechanism": "mcprofiler-custom-runtime-api", "helpSha256": digest(attempt / "capability.stdout.txt"),
                    "arguments": ["--custom", "--counts", "0"], "workloadBound": "five-warmup-and-five-sample-calls-per-role-plus-fixed-nine-marker-launches"}
                if unsupported_baseline_names:
                    unavailable = unsupported_profile(unsupported_baseline_names, context)
                    context["unsupportedBaseline"] = {"code": SELECTOR_UNSUPPORTED,
                        "explanation": unavailable["error"], "selectorFailureIdentity": unavailable["selectorFailureIdentity"]}
                target["phaseControl"] = "mcprofiler-custom-runtime-api"
            target["markerAdapterDigest"] = digest(__file__)
            if kind == "tracer": target["traceMarkers"] = True
            target_argv = [sys.executable, str(Path(__file__).resolve()), "--target", str(attempt / "target.json")]
            if kind == "tracer":
                argv = [tool, "--odname", "trace", "--name", role, *target_argv]
            else:
                names = (self.role_kernels.get("candidate", []) + self.role_kernels.get("baseline", [])) if role == "combined" else (self.role_kernels.get(role) or self.kernels or self.plan.get("kernelNames") or [])
                selected_metrics = self.plan.get("metrics") or list(METRICS)
                if not isinstance(selected_metrics, list) or len(selected_metrics) > len(METRICS) or not selected_metrics or any(metric not in METRICS for metric in selected_metrics) or len(set(selected_metrics)) != len(selected_metrics):
                    raise DiagnosticError("METAX_DIAGNOSTIC_METRICS_INVALID", "Only the bounded supported metric subset is allowed.")
                if not valid_workload_names(names):
                    raise DiagnosticError("METAX_DIAGNOSTIC_KERNEL_UNKNOWN", "Profiler requires bounded, unique non-marker kernel names from this trace or the frozen plan.")
                selector_names = names + list(MARKER_NAMES.values())
                context["profilerSelectors"] = selector_names
                context["profiledWorkloadKernelNames"] = list(names)
                context["kernelSelection"] = self.kernel_selection or {"policy": "explicit-frozen-kernel-hints", "names": names,
                    "attribution": "report-confirms-name-not-exclusive-candidate-attribution"}
                if role == "combined":
                    context["kernelSelection"] = {"policy": "fresh-disjoint-role-traces", "names": names,
                        "attribution": "disjoint-observed-name-groups-not-exclusive-role-attribution"}
                context["requestedMetrics"] = selected_metrics
                capability, identity = selector_capability(names, context["toolVersion"], self.hardware)
                context["selectorCapability"] = capability
                if identity["unsupportedKernelNames"]:
                    result.update(failureClassification="structural", retryable=False,
                        retryCondition="selector_protocol_or_tool_version_changed", selectorFailureIdentity=identity)
                    raise DiagnosticError(SELECTOR_UNSUPPORTED, "Full kernel names contain commas; no reliable exact native selector escape is witnessed. No profiler collector was started.")
                case = "operator_" + uuid.uuid4().hex
                argv = [tool, "perf_exec", "--cmdline", shlex.join(target_argv), "--casename", case, "--cwd", str(attempt),
                        "--kernelnames", *selector_names, "--counts", "0", "--per-kernel", "--custom", "--metrics", *selected_metrics]
            self.write(attempt / "target.json", target)
            if self.remaining() < 10:
                raise DiagnosticError("METAX_DIAGNOSTIC_BUDGET_INSUFFICIENT", "No remaining sampling allowance after version probe.")
            result.update({"attempted": True, "real": True, "source": "tool", "command": argv,
                           "stdoutPath": str(attempt / "stdout.txt"), "stderrPath": str(attempt / "stderr.txt")})
            started_ns = create_start_marker(attempt)
            context["freshness"] = {"source": "exclusive-filesystem-start-marker", "path": "collection-start.json", "mtimeNs": started_ns}
            outcome = self.execute(argv, attempt, attempt / "stdout.txt", attempt / "stderr.txt", min(60 if kind == "tracer" else 120, self.remaining()))
            result.update(outcome)
            output = (attempt / "stdout.txt").read_text(encoding="utf-8", errors="replace")
            errors = (attempt / "stderr.txt").read_text(encoding="utf-8", errors="replace")
            if not outcome.get("resourceRelease", {}).get("confirmed"):
                self.release_unconfirmed = True
                raise DiagnosticError("METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED", "Diagnostic process subtree did not confirm exit.")
            if outcome.get("timedOut"):
                raise DiagnosticError("METAX_DIAGNOSTIC_TIMEOUT", "Diagnostic sampling exceeded its original remaining budget.")
            if outcome["exitCode"] != 0 or re.search(r"\bFATAL\b|Traceback \(most recent call last\)", output + errors):
                error_file = attempt / "target-error.json"
                if error_file.exists():
                    fresh_file(error_file, attempt, started_ns)
                    failure = load_json(error_file)
                    if failure.get("candidateDigest") == target["candidateDigest"] and failure.get("oracleDigest") == target["oracleDigest"] and failure.get("role") == role and failure.get("profile") == target["profile"] and str(failure.get("code", "")).startswith("METAX_DIAGNOSTIC_"):
                        raise DiagnosticError(failure["code"], failure.get("message", "Diagnostic target failed."))
                raise DiagnosticError("METAX_DIAGNOSTIC_EXECUTION_FAILED", "Tool or target failed; inspect retained stdout/stderr.")
            receipt_file = attempt / "target-receipt.json"
            fresh_file(receipt_file, attempt, started_ns)
            receipt = load_json(receipt_file)
            if receipt.get("candidateDigest") != context["candidateSourceDigest"] or receipt.get("oracleDigest") != context["oracleDigest"] or receipt.get("profile") != context["profile"] or receipt.get("role") != role:
                raise DiagnosticError("METAX_DIAGNOSTIC_TARGET_MISMATCH", "Target receipt does not match this frozen diagnostic.")
            context["inputs"] = receipt["inputs"]
            fingerprint = receipt.get("inputFingerprint")
            if not isinstance(fingerprint, str) or not re.fullmatch(r"sha256:[a-f0-9]{64}", fingerprint):
                raise DiagnosticError("METAX_DIAGNOSTIC_INPUT_UNWITNESSED", "Target did not witness actual input bytes.")
            context["inputFingerprint"] = fingerprint
            phases = receipt.get("rolePhaseEvidence", {})
            expected_roles = ("candidate", "baseline") if role == "combined" else (role,)
            if kind == "tracer" and role == "combined":
                expected_sources = {"candidate": context["candidateSourceDigest"], "baseline": context["oracleDigest"]}
                if (receipt.get("traceRoleOrder") != list(expected_roles)
                        or receipt.get("roleSourceDigests") != expected_sources
                        or receipt.get("roleInputFingerprints") != {name: fingerprint for name in expected_roles}):
                    raise DiagnosticError("METAX_DIAGNOSTIC_INPUT_MISMATCH", "Both trace roles must witness the same inputs and their exact executed source.")
            for target_role in expected_roles:
                phase = phases.get(target_role, {})
                expected_status = "api_range_observed" if kind == "profiler" else "unknown"
                expected_mechanism = "mcprofiler-custom-runtime-api" if kind == "profiler" else "same-invocation-kernel-markers"
                if phase.get("status") != expected_status or phase.get("mechanism") != expected_mechanism or phase.get("warmupCalls") != 5 or phase.get("sampleCalls") != 5 or not phase.get("targetSequence"):
                    raise DiagnosticError("METAX_DIAGNOSTIC_PHASE_UNWITNESSED", "Target phase sequence is absent; raw tool success cannot prove warmed sampling.")
                validate_phase_evidence(phase, (target_role,) if kind == "tracer" else expected_roles, kind == "profiler")
                if (phase.get("markerWitness") or {}).get("adapterSourceDigest") != target["markerAdapterDigest"]:
                    raise DiagnosticError("METAX_DIAGNOSTIC_PHASE_UNWITNESSED", "Marker target source does not match this adapter invocation.")
                prior = self.trace_contexts.get(target_role)
                if prior and prior.get("inputFingerprint") != fingerprint:
                    raise DiagnosticError("METAX_DIAGNOSTIC_INPUT_MISMATCH", "Profile input bytes differ from this role's trace.")
                phase["receiptHash"] = digest(receipt_file)
            if role == "combined":
                context["rolePhaseEvidence"] = phases
            else:
                context["phaseEvidence"] = phases[role]
            context["warmStateVerified"] = False
            context["phaseVerificationScope"] = "runtime-api-range-witness-not-independent-counter-range-validation" if kind == "profiler" else "host-phase-sequence-only"
            reports = []
            if kind == "tracer":
                events = []
                for file in sorted((attempt / "trace").glob(role + "-*.json")):
                    fresh_file(file, attempt, started_ns); reports.append(file); events.extend(parse_trace(file))
                if not events:
                    raise DiagnosticError("METAX_DIAGNOSTIC_TRACE_EMPTY", "Tool produced no fresh kernel trace.")
                context["reportHashes"] = [{"path": file.relative_to(attempt).as_posix(), "sha256": digest(file)} for file in reports]
                context["tracePhase"] = {"status": "unknown", "mechanism": "same-invocation-kernel-markers", "timeUnit": "unknown"}
                if len(reports) != 1:
                    raise DiagnosticError("METAX_DIAGNOSTIC_TRACE_PHASE_UNKNOWN", "Sampling window requires exactly one fresh same-device trace report; multiple report clocks cannot be merged.")
                traces = {}
                source_file = reports[0].relative_to(attempt).as_posix()
                for target_role in expected_roles:
                    role_events = copy.deepcopy(events)
                    trace_phase, names_for_role = verify_trace_window(role_events, reports[0], phases[target_role], receipt_file,
                                                                      target["markerAdapterDigest"], expected_roles, role=target_role)
                    trace_phase["sourceFile"] = source_file
                    for event in role_events: event["sourceFile"] = source_file
                    traces[target_role] = {"events": role_events, "tracePhase": trace_phase,
                        "kernelSelection": {"policy": "sample-window-all-dispatch-names", "names": names_for_role,
                                            "attribution": "marker-bracketed-dispatches-not-exclusive-role-attribution"}}
                # Commit role selectors only after both complete windows pass.
                context["eventScope"] = "diagnostic-workload-including-input-setup-with-verified-marker-sample-window"
                context["warmStateVerified"] = True
                context["phaseVerificationScope"] = "same-report-device-integer-start-order-and-synchronized-marker-sequence-not-duration-or-exclusive-attribution"
                if role == "combined":
                    context["roleTraceEvidence"] = traces
                else:
                    result["events"] = traces[role]["events"]
                    context.update({key: value for key, value in traces[role].items() if key != "events"})
                for target_role, trace in traces.items():
                    self.role_kernels[target_role] = trace["kernelSelection"]["names"]
                    self.role_selections[target_role] = trace["kernelSelection"]
                    self.trace_contexts[target_role] = {"inputFingerprint": fingerprint}
                    if target_role == "candidate":
                        self.kernels, self.kernel_selection = self.role_kernels[target_role], trace["kernelSelection"]
            else:
                source, destination, reports = archive_profiler_reports(output, case, selector_names, attempt, started_ns)
                context["reportedPhaseCondition"] = {"status": "observed-not-range-authority", "profileFromStart": load_json(destination / "mcProfiler.json").get("conditions", {}).get("profile_from_start"),
                    "sourceFile": "reports/mcProfiler.json", "sha256": digest(destination / "mcProfiler.json")}
                context["markerRangeVerification"] = verify_marker_reports(destination, selector_names, selected_metrics)
                context["markerRangeVerification"].update(targetReceiptHash=digest(receipt_file), adapterSourceDigest=target["markerAdapterDigest"])
                context["warmStateVerified"] = True
                context["phaseVerificationScope"] = "runtime-api-and-same-invocation-marker-counts-not-timestamp-or-exclusive-role-attribution"
                result["metrics"] = parse_profiler(destination, names, selected_metrics)
                context["selectorCapability"]["reportIdentityVerified"] = True
                result["comparisonUsable"] = context["comparisonUsable"] = role == "combined"
                context["toolOutputDirectory"] = str(source)
            context["reportHashes"] = [{"path": file.relative_to(attempt).as_posix(), "sha256": digest(file)} for file in reports]
            result.update({"status": "completed", "code": "METAX_DIAGNOSTIC_COLLECTED"})
        except Exception as error:
            code = getattr(error, "code", "METAX_DIAGNOSTIC_COLLECTION_FAILED")
            result.update({"status": "not_supported" if code == SELECTOR_UNSUPPORTED else ("failed" if result["attempted"] else "skipped"), "code": code, "error": str(error)})
            if kind == "tracer" and result.get("diagnosticContext"):
                context = result["diagnosticContext"]
                context["warmStateVerified"] = False
                context["tracePhase"] = {**context.get("tracePhase", {}), "status": "unknown", "code": code}
            if kind == "profiler":
                result.pop("metrics", None)
                result["comparisonUsable"] = False
                if result.get("diagnosticContext"):
                    result["diagnosticContext"].update(warmStateVerified=False, comparisonUsable=False)
            # Release must precede copying. Partial evidence never changes the
            # original failure and is never parsed or projected as metrics.
            if kind == "profiler" and case and names and started_ns is not None and result.get("resourceRelease", {}).get("confirmed"):
                try:
                    output = (attempt / "stdout.txt").read_text(encoding="utf-8", errors="replace")
                    source, destination, reports = retain_owned_profiler_reports(output, case, attempt, started_ns)
                    conditions = load_json(destination / "mcProfiler.json").get("conditions", {})
                    result["diagnosticContext"].update(toolOutputDirectory=str(source),
                        reportHashes=[{"path": file.relative_to(attempt).as_posix(), "sha256": digest(file)} for file in reports])
                    result["diagnosticContext"]["reportedPhaseCondition"] = {"status": "not_accepted",
                        "profileFromStart": conditions.get("profile_from_start"),
                        "sourceFile": "reports/mcProfiler.json", "sha256": digest(destination / "mcProfiler.json")}
                    result["rawReportRetention"] = {"status": "retained", "scope": "failed-collection-raw-evidence-only"}
                except Exception as archive_error:
                    result["rawReportRetention"] = {"status": "unavailable", "code": getattr(archive_error, "code", "METAX_DIAGNOSTIC_ARCHIVE_FAILED"), "error": str(archive_error)}
        self.write(attempt / "collection.json", result)
        return result


def _json_exact_integers(value):
    """JSON has no integer type width; do not round raw ns-like values in JS."""
    if isinstance(value, int) and not isinstance(value, bool) and abs(value) > 2**53 - 1:
        return str(value)
    if isinstance(value, dict): return {key: _json_exact_integers(item) for key, item in value.items()}
    if isinstance(value, (list, tuple)): return [_json_exact_integers(item) for item in value]
    return value


def _collection_cost(collection):
    def duration(value):
        return value if isinstance(value, int) and not isinstance(value, bool) and 0 <= value <= 9007199254740991 else None
    collection_ms = duration(collection.get("durationMs"))
    probes = [collection[key] for key in ("versionProbe", "capabilityProbe") if key in collection]
    values = [duration(probe.get("durationMs")) if isinstance(probe, dict) else None for probe in probes]
    probe_ms = sum(values) if values and all(value is not None for value in values) else None
    probe_ms = duration(probe_ms)
    total_ms = duration(collection_ms + probe_ms) if collection_ms is not None and probe_ms is not None else None
    return {"collectionMs": collection_ms, "probeMs": probe_ms, "totalMs": total_ms, "sharedWith": None}


def project(kind, collection, binding, base_projection):
    result = base_projection(kind, collection, binding)
    result["code"] = collection.get("code")
    result["cost"] = _collection_cost(collection)
    result["diagnosticContext"] = copy.deepcopy(collection.get("diagnosticContext"))
    if isinstance(result["diagnosticContext"], dict):
        result["diagnosticContext"]["integerEncoding"] = "safe-number-or-decimal-string"
    for key in ("collectionScope", "comparisonUsable", "failureClassification", "retryable", "retryCondition", "selectorFailureIdentity"):
        if key in collection: result[key] = copy.deepcopy(collection[key])
    if kind == "profiler" and "comparisonUsable" in result:
        result["comparisonUsable"] = (result["comparisonUsable"] is True and result.get("status") == "completed"
            and result.get("source") == "tool" and result.get("simulated") is False and collection.get("real") is True)
    result["artifacts"]["resourceRelease"] = collection.get("resourceRelease")
    if isinstance(collection.get("baseline"), dict):
        baseline = collection["baseline"]
        result["baseline"] = project(kind, baseline, binding, base_projection)
        # Combined role envelopes are copies of one invocation, not two costs.
        if (isinstance(collection.get("artifactDir"), str) and collection["artifactDir"]
                and collection["artifactDir"] == baseline.get("artifactDir")
                and all(collection.get(key) == baseline.get(key) for key in ("durationMs", "versionProbe", "capabilityProbe"))):
            result["baseline"]["cost"] = {"collectionMs": None, "probeMs": None, "totalMs": None, "sharedWith": "candidate"}
    if result.get("status") == "completed" and result.get("source") == "tool" and result.get("simulated") is False and collection.get("real") is True:
        key = "events" if kind == "tracer" else "metrics"
        result[key] = collection[key]
        result["diagnostics"] = ["Real parsed kernel diagnostics; collected out of band and excluded from graded benchmark timing."]
    return _json_exact_integers(result)


def validate_phase_evidence(phase, roles, controlled):
    sequence = phase.get("targetSequence", [])
    has_markers = bool(phase.get("markerWitness"))
    expected = [(event, role) for role in roles for event in ("warmup-start", "warmup-synchronized")]
    if has_markers:
        expected.extend([("marker-start", "before_range"), ("marker-synchronized", "before_range")])
    if controlled: expected.append(("profiler-start-returned", None))
    if has_markers:
        expected.extend([("marker-start", "inside_range"), ("marker-synchronized", "inside_range")])
    expected.extend((event, role) for role in roles for event in ("sample-start", "sample-synchronized"))
    if controlled: expected.append(("profiler-stop-returned", None))
    if has_markers:
        expected.extend([("marker-start", "after_range"), ("marker-synchronized", "after_range")])
    observed = [(item.get("event"), item.get("role")) for item in sequence if isinstance(item, dict)]
    times = [item.get("monotonicNs") for item in sequence if isinstance(item, dict)]
    if observed != expected or len(times) != len(expected) or any(not isinstance(value, int) or isinstance(value, bool) or value < 0 for value in times) or times != sorted(times):
        raise DiagnosticError("METAX_DIAGNOSTIC_PHASE_UNWITNESSED", "Target phase sequence is absent, reordered or not monotonic.")
    if controlled:
        witness = phase.get("apiWitness") or {}
        if phase.get("startedAfterWarmup") is not True or phase.get("stoppedAfterSynchronization") is not True or phase.get("apiReturnCodes") != {"start": 0, "stop": 0} or not witness.get("libraryPath") or not re.fullmatch(r"sha256:[a-f0-9]{64}", str(witness.get("headerSha256", ""))) or witness.get("symbols") != ["mcProfilerStart", "mcProfilerStop"]:
            raise DiagnosticError("METAX_DIAGNOSTIC_PHASE_UNWITNESSED", "Custom profile lacks successful runtime API and ABI witnesses.")
    if controlled or has_markers:
        markers = phase.get("markerWitness") or {}
        if markers.get("schemaVersion") != MARKER_SCHEMA or markers.get("markerNames") != MARKER_NAMES or markers.get("launchCounts") != MARKER_LAUNCH_COUNTS or markers.get("scratchScope") != "host-owned-separate-128-fp32-buffer" or not re.fullmatch(r"sha256:[a-f0-9]{64}", str(markers.get("adapterSourceDigest", ""))) or markers.get("compiledNames") != {key: [name] * MARKER_LAUNCH_COUNTS[key] for key, name in MARKER_NAMES.items()}:
            raise DiagnosticError("METAX_DIAGNOSTIC_PHASE_UNWITNESSED", "Target lacks exact same-invocation marker launch and compiled-name witnesses.")


def input_fingerprint(inputs, torch):
    """Hash exact diagnostic input bytes; never confuse metadata with equality."""
    hashed = hashlib.sha256()
    metadata, bytes_seen = [], 0
    def add(value):
        hashed.update(json.dumps(value, sort_keys=True, separators=(",", ":"), allow_nan=False).encode("utf-8"))
        hashed.update(b"\x00")
    def visit(value, name):
        nonlocal bytes_seen
        if torch.is_tensor(value):
            item = {"name": name, "shape": list(value.shape), "dtype": str(value.dtype), "device": str(value.device)}
            metadata.append(item); add(item)
            size = value.numel() * value.element_size(); bytes_seen += size
            if bytes_seen > 64 * 1024 * 1024:
                raise DiagnosticError("METAX_DIAGNOSTIC_INPUT_TOO_LARGE", "Input byte witness exceeds 64 MiB diagnostic bound.")
            hashed.update(value.detach().contiguous().reshape(-1).view(torch.uint8).cpu().numpy().tobytes())
        elif isinstance(value, dict):
            if any(not isinstance(key, str) for key in value):
                raise DiagnosticError("METAX_DIAGNOSTIC_INPUT_UNSUPPORTED", "Diagnostic dictionary keys must be strings.")
            add(["dict", name, sorted(value)])
            for key in sorted(value): visit(value[key], name + "." + key)
        elif isinstance(value, (tuple, list)):
            add([type(value).__name__, name, len(value)])
            for index, child in enumerate(value): visit(child, name + "." + str(index))
        elif value is None or isinstance(value, (str, int, float, bool)):
            add([name, type(value).__name__, value])
        else:
            raise DiagnosticError("METAX_DIAGNOSTIC_INPUT_UNSUPPORTED", "Cannot witness diagnostic input type: " + type(value).__name__)
    visit(inputs, "inputs")
    return "sha256:" + hashed.hexdigest(), metadata


def profiler_control(maca_root=None):
    """Use only the installed, header-declared MetaX runtime ABI; no CUDA guess."""
    root = Path(maca_root or os.environ.get("MACA_PATH", "/opt/maca"))
    header, library = root / "include/mcr/mc_runtime_api.h", root / "lib/libmcruntime.so"
    types_header = root / "include/mcr/mc_runtime_types.h"
    try:
        if header.stat().st_size > 4 * 1024 * 1024:
            raise ValueError("Runtime header exceeds bounded witness size.")
        declaration = header.read_text(encoding="utf-8", errors="replace")
        if types_header.stat().st_size > 4 * 1024 * 1024:
            raise ValueError("Runtime types header exceeds bounded witness size.")
        types = types_header.read_text(encoding="utf-8", errors="replace")
        if not re.search(r"typedef\s+enum\s+_mcError_t\s*\{.*?mcSuccess\s*=\s*0\s*,.*?\}\s*mcError_t\s*;", types, re.S):
            raise ValueError("Installed runtime types do not witness mcError_t enum and mcSuccess=0.")
        for symbol in ("mcProfilerStart", "mcProfilerStop"):
            if not re.search(r"mcError_t\s+(?:[A-Z_]+\s+)?" + symbol + r"\s*\(\s*void\s*\)", declaration):
                raise ValueError("Installed header lacks expected signature for " + symbol)
        lib = ctypes.CDLL(str(library.resolve(strict=True)))
        start, stop = lib.mcProfilerStart, lib.mcProfilerStop
        for function in (start, stop): function.argtypes = []; function.restype = ctypes.c_int
    except (OSError, AttributeError, ValueError) as error:
        raise DiagnosticError("METAX_DIAGNOSTIC_PHASE_CONTROL_UNAVAILABLE", str(error)) from error
    return {"start": start, "stop": stop, "witness": {"libraryPath": str(library.resolve()),
            "headerPath": str(header.resolve()), "headerSha256": digest(header),
            "typesHeaderPath": str(types_header.resolve()), "typesHeaderSha256": digest(types_header), "abi": "mcError_t enum function(void)",
            "symbols": ["mcProfilerStart", "mcProfilerStop"]}}


def phase_before_range_7fb4915d4131(X):
    i = tl.arange(0, 128); tl.store(X + i, 1.0)


def phase_inside_range_7fb4915d4131(X):
    i = tl.arange(0, 128); tl.store(X + i, 2.0)


def phase_after_range_7fb4915d4131(X):
    i = tl.arange(0, 128); tl.store(X + i, 3.0)


def profiler_markers(torch):
    """Lazy target-only Triton loading; nine launches, no compile-only guess."""
    import triton
    global tl
    import triton.language as tl
    functions = (phase_before_range_7fb4915d4131, phase_inside_range_7fb4915d4131, phase_after_range_7fb4915d4131)
    kernels = {phase: triton.jit(function) for phase, function in zip(MARKER_NAMES, functions)}
    scratch = torch.empty(128, device="cuda", dtype=torch.float32)
    witness = {"schemaVersion": MARKER_SCHEMA, "markerNames": dict(MARKER_NAMES),
        "launchCounts": {key: 0 for key in MARKER_NAMES}, "compiledNames": {key: [] for key in MARKER_NAMES},
        "scratchScope": "host-owned-separate-128-fp32-buffer", "adapterSourceDigest": digest(__file__),
        "overheadScope": "nine-fixed-launches-and-first-JIT-within-original-diagnostic-budget-not-formal-performance"}
    def launch(phase):
        for _ in range(MARKER_LAUNCH_COUNTS[phase]):
            compiled = kernels[phase][(1,)](scratch, num_warps=4)
            if compiled.name != MARKER_NAMES[phase]:
                raise DiagnosticError("METAX_DIAGNOSTIC_MARKER_NAME_MISMATCH", "Compiled marker name differs from its exact selector.")
            torch.cuda.synchronize()
            witness["compiledNames"][phase].append(compiled.name)
            witness["launchCounts"][phase] += 1
    return {"launch": launch, "witness": witness}


def observe_workload(functions, inputs, synchronize, control=None, markers=None):
    """Warm all roles before one API range; actual counters remain advisory."""
    phases, sequence, returns = {}, [], {}
    if control and not markers:
        raise DiagnosticError("METAX_DIAGNOSTIC_PHASE_UNWITNESSED", "A controlled profiler target requires same-invocation markers.")
    def witness(event, role=None): sequence.append({"event": event, "role": role, "monotonicNs": time.monotonic_ns()})
    def marker(phase):
        witness("marker-start", phase); markers["launch"](phase); witness("marker-synchronized", phase)
    for role, function in functions:
        witness("warmup-start", role)
        for _ in range(5): function(inputs)
        synchronize(); witness("warmup-synchronized", role)
    if markers: marker("before_range")
    if control:
        returns["start"] = control["start"]()
        witness("profiler-start-returned")
        if returns["start"] != 0:
            raise DiagnosticError("METAX_DIAGNOSTIC_PHASE_CONTROL_FAILED", "mcProfilerStart returned " + str(returns["start"]))
    try:
        if markers: marker("inside_range")
        for role, function in functions:
            witness("sample-start", role)
            for _ in range(5): function(inputs)
            synchronize(); witness("sample-synchronized", role)
    finally:
        if control:
            # Stop also runs on a candidate exception, without swallowing it.
            returns["stop"] = control["stop"]()
            witness("profiler-stop-returned")
    if control and returns["stop"] != 0:
        raise DiagnosticError("METAX_DIAGNOSTIC_PHASE_CONTROL_FAILED", "mcProfilerStop returned " + str(returns["stop"]))
    if markers: marker("after_range")
    for role, _ in functions:
        phases[role] = {
            "status": "api_range_observed" if control else "unknown",
            "mechanism": "mcprofiler-custom-runtime-api" if control else ("same-invocation-kernel-markers" if markers else "whole-process-tool-collection"),
            "warmupCalls": 5, "sampleCalls": 5,
            "startedAfterWarmup": bool(control), "stoppedAfterSynchronization": bool(control),
            "targetSequence": sequence,
            "apiReturnCodes": returns if control else None,
            "apiWitness": control["witness"] if control else None,
            "markerWitness": markers["witness"] if markers else None,
            "limitationCode": "METAX_DIAGNOSTIC_COUNTER_RANGE_NOT_INDEPENDENTLY_VALIDATED" if control else "METAX_DIAGNOSTIC_PHASE_CONTROL_UNVERIFIED",
            "limitation": "Custom mode and successful runtime API calls witness the requested range; no independent device counter interval validation." if control else "Tool events include setup and warmup; host phase witnesses do not isolate trace events.",
        }
    return phases


def diagnostic_target(config_file):
    config = load_json(config_file)
    if digest(config["candidate"]) != config["candidateDigest"] or digest(config["oracle"]) != config["oracleDigest"]:
        raise DiagnosticError("METAX_DIAGNOSTIC_SOURCE_DRIFT", "Frozen diagnostic source changed.")
    if config.get("role") not in ("candidate", "baseline", "combined"):
        raise DiagnosticError("METAX_DIAGNOSTIC_ROLE_INVALID", "Frozen target role is required.")
    def module(file, name):
        sys.path.insert(0, str(Path(file).parent))
        spec = importlib.util.spec_from_file_location(name, file)
        value = importlib.util.module_from_spec(spec); sys.modules[name] = value; spec.loader.exec_module(value)
        return value
    base = module(Path(__file__).resolve().parents[1] / "local-c500-runner.py", "diagnostic_fixed_engine")
    oracle = module(config["oracle"], "diagnostic_frozen_oracle")
    candidate = module(config["candidate"], "diagnostic_frozen_candidate") if config["role"] != "baseline" else None
    task = load_json(config["task"])
    import torch
    seed = task.get("matrix", {}).get("testSpec", {}).get("generation", {}).get("seed")
    if isinstance(seed, int) and not isinstance(seed, bool): torch.manual_seed(seed)
    profiles = base._named_benchmark_profiles(oracle, task.get("matrix", {}).get("testSpec", {}))
    matches = [profile for profile in profiles if profile["name"] == config["profile"]]
    if len(matches) != 1:
        raise DiagnosticError("METAX_DIAGNOSTIC_PROFILE_UNKNOWN", "Diagnostic profile absent from frozen Oracle.")
    profile = matches[0]; inputs = profile["inputs"] if "inputs" in profile else profile["make_inputs"]()
    fingerprint, metadata = input_fingerprint(inputs, torch)
    # Formal benchmark compares oracle.run, not oracle.reference (correctness).
    functions = []
    if config["role"] in ("candidate", "combined"): functions.append(("candidate", candidate.run))
    if config["role"] in ("baseline", "combined"): functions.append(("baseline", oracle.run))
    control = profiler_control() if config.get("phaseControl") == "mcprofiler-custom-runtime-api" else None
    if (control or config.get("traceMarkers") is True) and config.get("markerAdapterDigest") != digest(__file__):
        raise DiagnosticError("METAX_DIAGNOSTIC_SOURCE_DRIFT", "Diagnostic marker adapter differs from this invocation's source.")
    paired_trace = config.get("traceMarkers") is True and config["role"] == "combined"
    role_fingerprints = {}
    if paired_trace:
        phases = {}
        for role, function in functions:
            before, _ = input_fingerprint(inputs, torch)
            if before != fingerprint:
                raise DiagnosticError("METAX_DIAGNOSTIC_INPUT_MUTATED", "Trace role started with changed frozen inputs.")
            phases.update(observe_workload([(role, function)], inputs, torch.cuda.synchronize,
                                          markers=profiler_markers(torch)))
            after, _ = input_fingerprint(inputs, torch)
            if after != fingerprint:
                raise DiagnosticError("METAX_DIAGNOSTIC_INPUT_MUTATED", "Trace role changed input bytes; no paired observation is available.")
            role_fingerprints[role] = before
    else:
        markers = profiler_markers(torch) if control or config.get("traceMarkers") is True else None
        phases = observe_workload(functions, inputs, torch.cuda.synchronize, control, markers)
        after, _ = input_fingerprint(inputs, torch)
        if after != fingerprint:
            raise DiagnosticError("METAX_DIAGNOSTIC_INPUT_MUTATED", "Diagnostic workload changed input bytes; paired attribution is unavailable.")
    if digest(config["candidate"]) != config["candidateDigest"] or digest(config["oracle"]) != config["oracleDigest"]:
        raise DiagnosticError("METAX_DIAGNOSTIC_SOURCE_DRIFT", "Diagnostic source changed during this target invocation.")
    base._write_json_atomic(Path(config["receipt"]), {
        "candidateDigest": config["candidateDigest"], "oracleDigest": config["oracleDigest"],
        "profile": config["profile"], "role": config["role"], "inputs": metadata,
        "inputFingerprint": fingerprint, "inputSeed": seed,
        "warmupCalls": 5, "sampleCalls": 5, "rolePhaseEvidence": phases,
        **({"traceRoleOrder": [role for role, _ in functions], "roleInputFingerprints": role_fingerprints,
            "roleSourceDigests": {"candidate": config["candidateDigest"], "baseline": config["oracleDigest"]}}
           if paired_trace else {}),
    })


if __name__ == "__main__":
    if len(sys.argv) != 3 or sys.argv[1] != "--target":
        raise SystemExit("Expected --target owned-config.json")
    try:
        diagnostic_target(sys.argv[2])
    except Exception as error:
        config = load_json(sys.argv[2])
        # Independent target failure survives the vendor launcher's generic exit.
        failure = {key: config.get(key) for key in ("candidateDigest", "oracleDigest", "profile", "role")}
        failure.update(code=getattr(error, "code", "METAX_DIAGNOSTIC_TARGET_FAILED"), message=str(error))
        destination = Path(config["receipt"]).with_name("target-error.json")
        temporary = destination.with_suffix(".tmp")
        temporary.write_text(json.dumps(failure), encoding="utf-8"); temporary.replace(destination)
        raise
