#!/usr/bin/env python3
"""Read-only mx-smi sampling and offline, explicitly bounded utilization estimates."""
import argparse
from datetime import datetime, timezone
import hashlib
import json
import math
from pathlib import Path
import re
import shutil
import signal
import subprocess
import sys
import time


def utc(ns):
    return datetime.fromtimestamp(ns / 1e9, timezone.utc).isoformat(timespec="microseconds").replace("+00:00", "Z")


def parse_mx_smi(raw, device=0):
    """Parse only the observed MetaX default table, never NVIDIA query switches."""
    lines = raw.splitlines()
    header = next((i for i, line in enumerate(lines) if all(s in line for s in ("Board", "Bus-id", "GPU-Util"))), None)
    if header is None:
        raise ValueError("default mx-smi GPU-Util table missing")
    versions = {}
    for key, pattern in {
        "mxSmiVersion": r"MX-SMI\s+([\w.\-]+)",
        "driverVersion": r"Kernel Mode Driver Version:\s*([^|\s]+)",
        "macaVersion": r"MACA Version:\s*([^|\s]+)",
    }.items():
        match = re.search(pattern, raw)
        versions[key] = match.group(1) if match else None
    devices = []
    for line in lines[header + 1:]:
        cells = [cell.strip() for cell in line.strip().strip("|").split("|")]
        if len(cells) != 4:
            continue
        board = re.fullmatch(r"(\d+)\s+(MetaX\s+\S+)", cells[0])
        gpu = re.fullmatch(r"(\d+)\s+(\S+)", cells[1])
        if not board or not gpu or int(gpu.group(1)) != device:
            continue
        if not re.fullmatch(r"[0-9a-fA-F]{4}:[0-9a-fA-F]{2}:[0-9a-fA-F]{2}\.\d", cells[2]):
            raise ValueError("selected device Bus-id is unsupported")
        utilization = re.fullmatch(r"(\d+(?:\.\d+)?)%\s+(\S+)", cells[3])
        if not utilization or not 0 <= float(utilization.group(1)) <= 100:
            raise ValueError("selected device GPU-Util is missing or outside [0,100]")
        devices.append({"utilizationPercent": float(utilization.group(1)), "identity": {
            "deviceIndex": device, "boardIndex": int(board.group(1)), "boardName": board.group(2),
            "busId": cells[2].lower(), "persistenceMode": gpu.group(2),
            "sgpuMode": utilization.group(2), **versions}})
    if len(devices) != 1:
        raise ValueError("selected device is absent or ambiguous")
    return devices[0]


def query(command, timeout, device, expected_bus_id=None, pinned_identity=None):
    start_wall, start_mono = time.time_ns(), time.monotonic_ns()
    row = {"type": "sample", "queryStartUtc": utc(start_wall), "queryStartWallNs": str(start_wall),
           "queryStartMonotonicNs": str(start_mono), "stdout": "", "stderr": "", "returnCode": None,
           "valid": False, "utilizationPercent": None, "identity": None, "error": None}
    try:
        result = subprocess.run(command, capture_output=True, timeout=timeout, check=False)
        row.update(stdout=result.stdout.decode("utf-8", errors="replace"), stderr=result.stderr.decode("utf-8", errors="replace"), returnCode=result.returncode)
        if result.returncode != 0:
            raise ValueError("mx-smi returned nonzero")
        parsed = parse_mx_smi(row["stdout"], device)
        row.update(parsed)
        if expected_bus_id and parsed["identity"]["busId"] != expected_bus_id.lower():
            raise ValueError("device_identity_mismatch: expected Bus-id")
        if pinned_identity and parsed["identity"] != pinned_identity:
            raise ValueError("device_identity_mismatch: identity changed during capture")
        row["valid"] = True
    except subprocess.TimeoutExpired as error:
        # subprocess.run kills and waits for this mx-smi child on timeout.
        row.update(stdout=(error.stdout or b"").decode("utf-8", errors="replace"),
                   stderr=(error.stderr or b"").decode("utf-8", errors="replace"), error="query_timeout")
    except (OSError, ValueError) as error:
        row["error"] = str(error)
    end_mono, end_wall = time.monotonic_ns(), time.time_ns()
    row.update(queryEndUtc=utc(end_wall), queryEndWallNs=str(end_wall), queryEndMonotonicNs=str(end_mono),
               observedMonotonicNs=str((start_mono + end_mono) // 2), queryDurationMs=(end_mono - start_mono) / 1e6)
    return row


def sample(args):
    executable = shutil.which(args.mx_smi)
    if executable is None:
        raise ValueError("mx-smi executable not found")
    output = Path(args.output)
    output.parent.mkdir(parents=True, exist_ok=True)
    if args.stop_file and Path(args.stop_file).exists():
        raise ValueError("stop file already exists; use a new capture and stop-file path")
    period_ns = round(args.period * 1e9)
    started_wall, started_mono = time.time_ns(), time.monotonic_ns()
    deadline = started_mono + round(args.duration * 1e9)
    stopped = []
    for sig in (signal.SIGINT, signal.SIGTERM):
        signal.signal(sig, lambda number, frame: stopped.append(number))
    metadata = {"type": "capture", "schemaVersion": "acagemm.mx-smi-telemetry/v1", "command": [executable],
                "deviceIndex": args.device, "expectedBusId": args.expected_bus_id,
                "periodNs": str(period_ns), "maxGapPeriods": 2, "queryTimeoutSeconds": args.query_timeout,
                "durationLimitSeconds": args.duration, "startedUtc": utc(started_wall),
                "startedWallNs": str(started_wall), "startedMonotonicNs": str(started_mono),
                "vendorRefreshWindow": "unknown; requires target qualification", "stopFile": args.stop_file,
                "targetId": args.target_id, "metricScope": args.metric_scope}
    sequence, next_slot, identity = 0, started_mono, None
    with output.open("x", encoding="utf-8", newline="\n") as stream:
        def emit(value):
            stream.write(json.dumps(value, ensure_ascii=False) + "\n")
            stream.flush()
        emit(metadata)
        while time.monotonic_ns() < deadline and not stopped:
            if args.stop_file and Path(args.stop_file).exists():
                stopped.append("stop_file")
                break
            remaining = deadline - time.monotonic_ns()
            if remaining <= 0:
                break
            row = query([executable], min(args.query_timeout, remaining / 1e9), args.device, args.expected_bus_id, identity)
            row["sequence"] = sequence
            row["scheduledMonotonicNs"] = str(next_slot)
            if row["valid"] and identity is None:
                identity = row["identity"]
            emit(row)
            if sequence == 0:
                print(json.dumps({"status": "capture_ready" if row["valid"] else "capture_not_ready",
                                  "identity": row["identity"], "error": row["error"]}), flush=True)
            sequence += 1
            if sequence == 1 and args.require_first_valid and not row["valid"]:
                stopped.append("initial_sample_invalid")
                break
            # Do not issue catch-up bursts when a query takes longer than a period.
            now = time.monotonic_ns()
            next_slot = started_mono + ((now - started_mono) // period_ns + 1) * period_ns
            while not stopped and time.monotonic_ns() < min(next_slot, deadline):
                if args.stop_file and Path(args.stop_file).exists():
                    stopped.append("stop_file")
                    break
                time.sleep(max(0, min(0.1, (min(next_slot, deadline) - time.monotonic_ns()) / 1e9)))
        # A final real query brackets the owner's end time; never extrapolate a tail.
        remaining = (deadline - time.monotonic_ns()) / 1e9
        if stopped and "initial_sample_invalid" not in stopped and remaining > 0:
            scheduled = time.monotonic_ns()
            row = query([executable], min(args.query_timeout, remaining), args.device, args.expected_bus_id, identity)
            row["sequence"] = sequence
            row["scheduledMonotonicNs"] = str(scheduled)
            emit(row)
            sequence += 1
        end_mono, end_wall = time.monotonic_ns(), time.time_ns()
        emit({"type": "capture_end", "endedUtc": utc(end_wall), "endedWallNs": str(end_wall),
              "endedMonotonicNs": str(end_mono), "samples": sequence, "identity": identity,
              "reason": str(stopped[0]) if stopped else "duration_limit"})
    return {"status": "capture_not_ready" if "initial_sample_invalid" in stopped else "capture_finished",
            "output": str(output.resolve()), "samples": sequence, "identity": identity}


def summarize(records, start_ns=None, end_ns=None, utc_window=None):
    if not records:
        raise ValueError("empty capture")
    metadata = records[0]
    if metadata.get("type") != "capture" or metadata.get("schemaVersion") != "acagemm.mx-smi-telemetry/v1":
        raise ValueError("unsupported capture schema")
    samples = [row for row in records if row.get("type") == "sample"]
    ends = [row for row in records if row.get("type") == "capture_end"]
    period_ns = int(metadata["periodNs"])
    if period_ns <= 0 or len(ends) > 1:
        raise ValueError("invalid period or duplicate capture_end")
    anchor_mono, anchor_wall = int(metadata["startedMonotonicNs"]), int(metadata["startedWallNs"])
    if utc_window:
        endpoints = []
        for value in utc_window:
            parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
            if parsed.tzinfo is None:
                raise ValueError("UTC window endpoints require Z or an explicit timezone offset")
            delta = parsed - datetime(1970, 1, 1, tzinfo=timezone.utc)
            wall_ns = ((delta.days * 86400 + delta.seconds) * 1_000_000 + delta.microseconds) * 1000
            endpoints.append(anchor_mono + wall_ns - anchor_wall)
        start_ns, end_ns = endpoints
    start_ns = anchor_mono if start_ns is None else start_ns
    end_ns = int(ends[0]["endedMonotonicNs"]) if end_ns is None and ends else end_ns
    if end_ns is None or end_ns <= start_ns:
        raise ValueError("a finite increasing window is required; interrupted captures need explicit endpoints")
    times = [int(row["observedMonotonicNs"]) for row in samples]
    if any(b <= a for a, b in zip(times, times[1:])):
        raise ValueError("sample monotonic timestamps must be strictly increasing")
    identities = [row["identity"] for row in samples if row.get("valid")]
    identity = identities[0] if identities else None
    identity_consistent = bool(identity) and all(value == identity for value in identities)
    identity_errors = sum("device_identity_mismatch" in str(row.get("error")) for row in samples)
    supported, weighted, max_spacing = [], 0.0, 0
    for i, row in enumerate(samples[:-1]):
        left, right = max(start_ns, times[i]), min(end_ns, times[i + 1])
        if right <= left:
            continue
        gap = times[i + 1] - times[i]
        max_spacing = max(max_spacing, gap)
        value = row.get("utilizationPercent")
        valid = row.get("valid") is True and isinstance(value, (float, int)) and not isinstance(value, bool) and math.isfinite(value) and 0 <= value <= 100
        # Never interpolate across a gap over two periods or beyond the last sample.
        if valid and gap <= 2 * period_ns:
            supported.append((left, right))
            weighted += value * (right - left)
    missing, cursor = [], start_ns
    for left, right in supported:
        if left > cursor:
            missing.append([str(cursor), str(left)])
        cursor = right
    if cursor < end_ns:
        missing.append([str(cursor), str(end_ns)])
    window_ns = end_ns - start_ns
    missing_ns = sum(int(right) - int(left) for left, right in missing)
    covered_ns = window_ns - missing_ns
    max_missing = max((int(right) - int(left) for left, right in missing), default=0)
    clock_deviations = [abs((int(row[key + "WallNs"]) - anchor_wall) - (int(row[key + "MonotonicNs"]) - anchor_mono)) / 1e6
                        for row in samples for key in ("queryStart", "queryEnd")]
    max_clock_deviation = max(clock_deviations, default=None)
    coverage = covered_ns / window_ns
    timing_mapping_ok = not utc_window or (max_clock_deviation is not None and max_clock_deviation <= 100)
    passed = coverage >= 0.99 and max(max_spacing, max_missing) <= 2 * period_ns and identity_consistent and not identity_errors and timing_mapping_ok
    return {"schemaVersion": "acagemm.mx-smi-utilization-summary/v1", "metric": "vendor_reported_GPU-Util_percent",
            "targetId": metadata.get("targetId"), "metricScope": metadata.get("metricScope", "unknown"),
            "window": {"startMonotonicNs": str(start_ns), "endMonotonicNs": str(end_ns), "durationSeconds": window_ns / 1e9,
                       "utcRequested": utc_window, "mapping": "capture wall/monotonic anchor" if utc_window else "explicit or capture monotonic clock"},
            "identity": identity, "identityConsistent": identity_consistent, "identityMismatchSamples": identity_errors,
            "periodSeconds": period_ns / 1e9, "sampleCount": len(samples), "validSampleCount": len(identities),
            "zeroSampleCount": sum(row.get("valid") and row.get("utilizationPercent") == 0 for row in samples),
            "captureEndPresent": bool(ends), "coverageFraction": coverage, "coveredSeconds": covered_ns / 1e9,
            "missingSeconds": missing_ns / 1e9, "maxMissingGapSeconds": max_missing / 1e9,
            "maxIntersectingSampleSpacingSeconds": max_spacing / 1e9,
            "observedTimeWeightedMeanPercent": weighted / covered_ns if covered_ns else None,
            "wholeWindowMeanPercent": weighted / window_ns if not missing_ns else None,
            "missingBoundsPercent": {"lower": weighted / window_ns, "upper": (weighted + 100 * missing_ns) / window_ns},
            "missingIntervalsMonotonicNs": missing, "maxWallMonotonicDeviationMs": max_clock_deviation,
            "utcMappingWithin100ms": timing_mapping_ok if utc_window else None,
            "coverageQualificationPassed": passed,
            "estimator": "left-sample hold between adjacent query midpoints, only when spacing <=2 periods; no tail extrapolation",
            "limitations": ["Vendor refresh window is unverified unless separately qualified on the target.",
                            "This is a sampled vendor metric, not exact kernel busy time or theoretical compute utilization.",
                            "Missing bounds vary only missing time over 0..100; they do not bound sampling/model error.",
                            "Coverage qualification does not establish telemetry perturbation, exclusive device use, or causal benefit."]}


def aggregate(runs):
    """Pool observed time, never fill missing runs or combine different conditions/devices."""
    groups, absent = {}, []
    seen = set()
    for run in runs:
        if run is None:
            absent.append({"reason": "not_recorded", "meanPercent": None})
            continue
        if run.get("schemaVersion") != "acagemm.lean-run-utilization/v1":
            raise ValueError("unsupported run summary")
        binding, summary = run["binding"], run.get("summary")
        if not binding.get("missionId") or binding["missionId"] in seen:
            raise ValueError("missing or duplicate original Mission")
        seen.add(binding["missionId"])
        if summary and (summary.get("schemaVersion") != "acagemm.mx-smi-utilization-summary/v1"
                        or summary.get("targetId") != binding["targetId"]
                        or summary.get("metricScope") != binding["metricScope"]
                        or summary["window"].get("utcRequested") != [binding["startUtc"], binding["endUtc"]]):
            raise ValueError("summary and original run binding differ")
        identity = summary.get("identity") if summary else None
        key = json.dumps([binding["condition"], binding["targetId"], binding["metricScope"], identity], sort_keys=True)
        group = groups.setdefault(key, {"condition": binding["condition"], "targetId": binding["targetId"],
            "metricScope": binding["metricScope"], "identity": identity, "runs": [],
            "coveredSeconds": 0., "windowSeconds": 0., "integralPercentSeconds": 0.,
            "allCoverageQualified": True, "unknownWindowRuns": 0})
        valid = bool(summary and summary.get("identityConsistent") and not summary.get("identityMismatchSamples")
                     and summary.get("utcMappingWithin100ms") is not False)
        duration = summary["window"]["durationSeconds"] if summary else None
        if duration is None:
            group["unknownWindowRuns"] += 1
        else:
            if not isinstance(duration, (int, float)) or not math.isfinite(duration) or duration <= 0:
                raise ValueError("invalid original window")
            group["windowSeconds"] += duration
        covered = summary["coveredSeconds"] if valid else 0.
        mean = summary["observedTimeWeightedMeanPercent"] if valid else None
        if not isinstance(covered, (int, float)) or isinstance(covered, bool) or not math.isfinite(covered) or covered < 0:
            raise ValueError("invalid covered time")
        if covered and (duration is None or not isinstance(mean, (int, float)) or isinstance(mean, bool)
                        or not math.isfinite(mean) or not 0 <= mean <= 100 or covered > duration):
            raise ValueError("invalid covered time or percent")
        group["coveredSeconds"] += covered
        group["integralPercentSeconds"] += mean * covered if covered else 0.
        qualified = bool(valid and run["collector"]["exitCode"] == 0 and run["collector"].get("releaseConfirmed") is True
                         and summary["captureEndPresent"] and summary["coverageQualificationPassed"])
        group["allCoverageQualified"] &= qualified
        group["runs"].append({"missionId": binding["missionId"], "originalStatus": binding["originalStatus"],
            "observedMeanPercent": mean, "windowSeconds": duration, "coveredSeconds": covered,
            "coverageQualified": qualified})
    for group in groups.values():
        area, covered, duration = (group[k] for k in ("integralPercentSeconds", "coveredSeconds", "windowSeconds"))
        missing = duration - covered
        group.update(observedTimeWeightedMeanPercent=area / covered if covered else None,
                     wholeWindowMeanPercent=area / duration if duration and not missing and not group["unknownWindowRuns"] else None,
                     coverageFraction=covered / duration if duration else None, missingSeconds=missing,
                     missingBoundsPercent={"lower": area / duration, "upper": (area + 100 * missing) / duration}
                         if duration and not group["unknownWindowRuns"] else None,
                     partitionAttributionQualified=False, publishable=False)
    return {"schemaVersion": "acagemm.grouped-utilization/v1", "groups": list(groups.values()),
            "unrecordedRuns": absent, "unrecordedRunsFilledWithZero": False,
            "attemptedRuns": len(runs), "overallCoverageQualified": bool(runs) and not absent
                and all(group["allCoverageQualified"] and not group["unknownWindowRuns"] for group in groups.values()),
            "estimator": "sum(meanPercent * coveredSeconds) / sum(coveredSeconds), grouped by condition, target, scope and identity",
            "limitation": "A sampled vendor field does not prove partition attribution, exact kernel busy time or causal benefit."}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    commands = parser.add_subparsers(dest="operation", required=True)
    collect = commands.add_parser("sample", aliases=["start"], help="foreground, finite capture; SIGTERM or stop-file ends cleanly")
    collect.add_argument("--output", required=True)
    collect.add_argument("--duration", type=float, required=True)
    collect.add_argument("--period", type=float, default=1.0)
    collect.add_argument("--query-timeout", type=float, default=2.0)
    collect.add_argument("--mx-smi", default="mx-smi")
    collect.add_argument("--device", type=int, default=0)
    collect.add_argument("--expected-bus-id")
    collect.add_argument("--stop-file")
    collect.add_argument("--require-first-valid", action="store_true")
    collect.add_argument("--target-id", required=True)
    collect.add_argument("--metric-scope", choices=("physical-board", "partition", "unknown"), required=True)
    stop = commands.add_parser("stop", help="write cooperative stop file; never signal an unchecked PID")
    stop.add_argument("--stop-file", required=True)
    summary = commands.add_parser("summarize")
    summary.add_argument("--input", required=True)
    summary.add_argument("--output")
    summary.add_argument("--start-monotonic-ns", type=int)
    summary.add_argument("--end-monotonic-ns", type=int)
    summary.add_argument("--start-utc")
    summary.add_argument("--end-utc")
    pool = commands.add_parser("aggregate", help="offline SHA-bound run summaries; null entries remain unrecorded")
    pool.add_argument("--manifest", required=True)
    pool.add_argument("--output", required=True)
    args = parser.parse_args()
    if args.operation in ("sample", "start"):
        if not all(math.isfinite(x) and x > 0 for x in (args.duration, args.period, args.query_timeout)) or args.period < 0.001 or args.device < 0:
            parser.error("duration/period/query-timeout must be positive and finite; period >=0.001; device >=0")
        result = sample(args)
        if result["status"] == "capture_not_ready":
            print(json.dumps(result))
            return 1
    elif args.operation == "stop":
        with Path(args.stop_file).open("x", encoding="utf-8") as stream:
            json.dump({"requestedUtc": utc(time.time_ns())}, stream)
        result = {"status": "stop_requested", "stopFile": args.stop_file, "releaseConfirmed": False}
    elif args.operation == "aggregate":
        manifest = json.loads(Path(args.manifest).read_text(encoding="utf-8-sig"))
        if manifest.get("schemaVersion") != "acagemm.utilization-series/v1":
            raise ValueError("unsupported series manifest")
        runs = []
        for item in manifest["runs"]:
            if item is None:
                runs.append(None)
                continue
            source = Path(item["path"]).read_bytes()
            if hashlib.sha256(source).hexdigest() != item["sha256"]:
                raise ValueError("run summary SHA mismatch")
            runs.append(json.loads(source))
        result = aggregate(runs)
        with Path(args.output).open("x", encoding="utf-8") as stream:
            json.dump(result, stream, ensure_ascii=False, indent=2)
            stream.write("\n")
    else:
        if bool(args.start_utc) != bool(args.end_utc) or (args.start_utc and (args.start_monotonic_ns is not None or args.end_monotonic_ns is not None)):
            parser.error("use both UTC endpoints or monotonic endpoints, not both coordinate systems")
        records = [json.loads(line) for line in Path(args.input).read_text(encoding="utf-8").splitlines() if line.strip()]
        result = summarize(records, args.start_monotonic_ns, args.end_monotonic_ns, [args.start_utc, args.end_utc] if args.start_utc else None)
        if args.output:
            with Path(args.output).open("x", encoding="utf-8") as stream:
                json.dump(result, stream, ensure_ascii=False, indent=2)
                stream.write("\n")
    print(json.dumps(result, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    try:
        sys.exit(main())
    except (OSError, ValueError, KeyError) as error:
        print(json.dumps({"status": "error", "error": str(error)}), file=sys.stderr)
        sys.exit(1)
