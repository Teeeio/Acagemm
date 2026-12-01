#!/usr/bin/env python3
"""CPU-only fixtures. No device, network, model, or output artifact is created."""
import importlib.util
import io
import json
from pathlib import Path
import subprocess
from types import SimpleNamespace
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location("telemetry", Path(__file__).resolve().parents[1] / "scripts" / "metax-utilization.py")
t = importlib.util.module_from_spec(spec)
spec.loader.exec_module(t)

# Observed final-preparation-receipts.json /receipts/0/.../targetProbe/rawMxSmi.
RAW = """mx-smi  version: 2.3.1
| MX-SMI 2.3.1                       Kernel Mode Driver Version: 3.9.35           |
| MACA Version: 3.7.1.5              BIOS Version: 1.35.2.0                       |
| Board       Name | GPU   Persist-M | Bus-id              | GPU-Util      sGPU-M |
| Pwr:Usage/Cap    | Temp       Perf | Memory-Usage        | GPU-State            |
|==================+=================+=====================+======================|
| 0     MetaX C500 | 0           Off | 0000:45:00.0        | 0%          Disabled |
| 41W / 350W       | 38C          P0 | 860/65536 MiB       | Available            |
"""
NS = 1_000_000_000
IDENTITY = t.parse_mx_smi(RAW)["identity"]


def capture(values, times=None):
    times = times or list(range(len(values)))
    rows = [{"type": "capture", "schemaVersion": "acagemm.mx-smi-telemetry/v1", "periodNs": str(NS),
             "startedMonotonicNs": "0", "startedWallNs": "0"}]
    for i, (value, when) in enumerate(zip(values, times)):
        row = {"type": "sample", "sequence": i, "observedMonotonicNs": str(round(when * NS)),
               "valid": value is not None, "utilizationPercent": value, "identity": IDENTITY if value is not None else None}
        for prefix in ("queryStart", "queryEnd"):
            row[prefix + "WallNs"] = str(round(when * NS))
            row[prefix + "MonotonicNs"] = str(round(when * NS))
        rows.append(row)
    rows.append({"type": "capture_end", "endedMonotonicNs": str(round(times[-1] * NS))})
    return rows


class TelemetryTests(unittest.TestCase):
    def test_finite_capture_writes_original_samples_and_end(self):
        class Buffer(io.StringIO):
            def __exit__(self, *args):
                return False
        stream = Buffer()
        args = SimpleNamespace(mx_smi="mx-smi", output="unused-cpu.jsonl", duration=0.035, period=0.01,
                               query_timeout=0.01, device=0, expected_bus_id="0000:45:00.0", stop_file=None,
                               target_id="cpu-fixture", metric_scope="unknown", require_first_valid=True)
        with patch.object(t.shutil, "which", return_value="/fake/mx-smi"), patch.object(t.Path, "mkdir"), \
                patch.object(t.Path, "open", return_value=stream), patch.object(t.signal, "signal"), \
                patch.object(t.subprocess, "run", return_value=subprocess.CompletedProcess(["mx-smi"], 0, RAW.encode(), b"")) as run:
            result = t.sample(args)
        rows = [json.loads(line) for line in stream.getvalue().splitlines()]
        self.assertGreaterEqual(result["samples"], 1)
        self.assertEqual(rows[0]["type"], "capture")
        self.assertEqual(rows[-1]["type"], "capture_end")
        self.assertEqual(rows[-1]["reason"], "duration_limit")
        self.assertEqual(rows[1]["stdout"], RAW)
        self.assertEqual(run.call_args.args[0], ["/fake/mx-smi"])

    def test_observed_zero_and_versions(self):
        parsed = t.parse_mx_smi(RAW)
        self.assertEqual(parsed["utilizationPercent"], 0)
        self.assertEqual(parsed["identity"]["busId"], "0000:45:00.0")
        self.assertEqual(parsed["identity"]["mxSmiVersion"], "2.3.1")
        self.assertEqual(t.parse_mx_smi(RAW.replace("0%", "0.02%"))["utilizationPercent"], 0.02)

    def test_first_invalid_sample_blocks_readiness(self):
        class Buffer(io.StringIO):
            def __exit__(self, *args):
                return False
        stream, stdout = Buffer(), io.StringIO()
        args = SimpleNamespace(mx_smi="mx-smi", output="unused-cpu.jsonl", duration=1, period=0.01,
                               query_timeout=0.01, device=0, expected_bus_id="0000:45:00.0", stop_file=None,
                               target_id="cpu-fixture", metric_scope="unknown", require_first_valid=True)
        with patch.object(t.shutil, "which", return_value="/fake/mx-smi"), patch.object(t.Path, "mkdir"), \
                patch.object(t.Path, "open", return_value=stream), patch.object(t.signal, "signal"), \
                patch.object(t.sys, "stdout", stdout), \
                patch.object(t.subprocess, "run", side_effect=subprocess.TimeoutExpired(["mx-smi"], 0.01)) as run:
            result = t.sample(args)
        self.assertEqual(result["status"], "capture_not_ready")
        self.assertEqual(run.call_count, 1)
        self.assertEqual(json.loads(stdout.getvalue())["status"], "capture_not_ready")

    def test_missing_not_zero_and_invalid_range(self):
        for raw in (RAW.replace("0%", "N/A"), RAW.replace("0%", "101%"), "no process found"):
            with self.assertRaises(ValueError):
                t.parse_mx_smi(raw)

    def test_device_selection_not_first_percent(self):
        two = RAW + RAW.replace("0     MetaX", "1     MetaX").replace("0           Off", "1           Off").replace("45:00.0", "46:00.0").replace("0%", "37%")
        self.assertEqual(t.parse_mx_smi(two, 1)["utilizationPercent"], 37)
        with self.assertRaises(ValueError):
            t.parse_mx_smi(RAW + RAW)

    def test_query_nonzero_timeout_identity(self):
        with patch.object(t.subprocess, "run", return_value=subprocess.CompletedProcess(["mx-smi"], 0, RAW.encode(), b"")):
            result = t.query(["mx-smi"], 1, 0, "0000:45:00.0")
            self.assertTrue(result["valid"])
            self.assertEqual(result["stdout"], RAW)
            self.assertFalse(t.query(["mx-smi"], 1, 0, "0000:46:00.0")["valid"])
        with patch.object(t.subprocess, "run", return_value=subprocess.CompletedProcess(["mx-smi"], 2, RAW.encode(), b"bad")):
            self.assertIsNone(t.query(["mx-smi"], 1, 0)["utilizationPercent"])
        with patch.object(t.subprocess, "run", side_effect=subprocess.TimeoutExpired(["mx-smi"], 1, output=b"partial")):
            row = t.query(["mx-smi"], 1, 0)
            self.assertEqual(row["error"], "query_timeout")
            self.assertEqual(row["stdout"], "partial")

    def test_weighted_not_arithmetic(self):
        result = t.summarize(capture([0, 100, 0], [0, 0.5, 2]))
        self.assertEqual(result["wholeWindowMeanPercent"], 75)
        self.assertTrue(result["coverageQualificationPassed"])

    def test_missing_bounds_not_zero_fill(self):
        result = t.summarize(capture([20, None, 80, 0]))
        self.assertAlmostEqual(result["coverageFraction"], 2 / 3)
        self.assertEqual(result["observedTimeWeightedMeanPercent"], 50)
        self.assertIsNone(result["wholeWindowMeanPercent"])
        self.assertAlmostEqual(result["missingBoundsPercent"]["lower"], 100 / 3)
        self.assertAlmostEqual(result["missingBoundsPercent"]["upper"], 200 / 3)
        self.assertFalse(result["coverageQualificationPassed"])

    def test_gap_over_two_periods_not_bridged(self):
        result = t.summarize(capture([100, 100, 100], [0, 3, 4]))
        self.assertEqual(result["missingSeconds"], 3)
        self.assertEqual(result["maxIntersectingSampleSpacingSeconds"], 3)
        self.assertFalse(result["coverageQualificationPassed"])
        self.assertTrue(t.summarize(capture([100, 100], [0, 2]))["coverageQualificationPassed"])

    def test_boundaries_and_no_tail_extrapolation(self):
        result = t.summarize(capture([0, 100, 0]), NS // 2, NS * 3)
        self.assertEqual(result["missingSeconds"], 1)
        self.assertAlmostEqual(result["observedTimeWeightedMeanPercent"], 100 / 1.5)

    def test_all_missing(self):
        result = t.summarize(capture([None, None]))
        self.assertEqual(result["missingBoundsPercent"], {"lower": 0, "upper": 100})
        self.assertIsNone(result["observedTimeWeightedMeanPercent"])
        self.assertFalse(result["coverageQualificationPassed"])

    def test_utc_mapping_and_jump(self):
        rows = capture([25, 25, 25])
        window = ["1970-01-01T00:00:00Z", "1970-01-01T00:00:02Z"]
        self.assertTrue(t.summarize(rows, utc_window=window)["coverageQualificationPassed"])
        rows[2]["queryEndWallNs"] = str(NS * 2)
        self.assertFalse(t.summarize(rows, utc_window=window)["coverageQualificationPassed"])
        with self.assertRaises(ValueError):
            t.summarize(rows, utc_window=["1970-01-01T00:00:00", "1970-01-01T00:00:02"])

    def test_duplicate_time_and_identity_change(self):
        with self.assertRaises(ValueError):
            t.summarize(capture([0, 0], [1, 1]))
        rows = capture([0, 0, 0])
        rows[2]["identity"] = {**IDENTITY, "busId": "0000:46:00.0"}
        self.assertFalse(t.summarize(rows)["coverageQualificationPassed"])

    def test_pool_time_weighting_grouping_missing_and_binding(self):
        def run(mid, mean, seconds, condition="sync-max-inflight-1"):
            rows = capture([mean] * (seconds + 1))
            rows[0].update(targetId="cpu-fixture", metricScope="unknown")
            endpoints = ["1970-01-01T00:00:00Z", f"1970-01-01T00:00:{seconds:02d}Z"]
            summary = t.summarize(rows, utc_window=endpoints)
            return {"schemaVersion": "acagemm.lean-run-utilization/v1", "binding": {
                "missionId": mid, "condition": condition, "targetId": "cpu-fixture", "metricScope": "unknown",
                "startUtc": endpoints[0], "endUtc": endpoints[1], "originalStatus": "failed_or_unknown"},
                "collector": {"exitCode": 0, "releaseConfirmed": True}, "summary": summary}
        a, b = run("a", 20, 10), run("b", 80, 30)
        pooled = t.aggregate([a, b])
        self.assertEqual(pooled["groups"][0]["wholeWindowMeanPercent"], 65)
        self.assertTrue(pooled["overallCoverageQualified"])
        self.assertEqual(len(t.aggregate([a, run("c", 30, 10, "async-max-inflight-2")])["groups"]), 2)
        missing = run("d", 100, 10)
        missing["summary"]["identityConsistent"] = False
        pooled = t.aggregate([a, b, missing, None])
        # Invalid identity is segregated; it cannot contaminate the original device's mean.
        self.assertFalse(pooled["overallCoverageQualified"])
        self.assertEqual(pooled["unrecordedRuns"][0]["meanPercent"], None)
        missing = run("e", 0, 10)
        missing["summary"].update(coveredSeconds=0, observedTimeWeightedMeanPercent=None, coverageQualificationPassed=False)
        group = t.aggregate([a, b, missing])["groups"][0]
        self.assertEqual(group["observedTimeWeightedMeanPercent"], 65)
        self.assertIsNone(group["wholeWindowMeanPercent"])
        self.assertEqual(group["missingBoundsPercent"], {"lower": 52, "upper": 72})
        with self.assertRaises(ValueError):
            t.aggregate([a, a])
        b["binding"]["targetId"] = "wrong"
        with self.assertRaises(ValueError):
            t.aggregate([b])


if __name__ == "__main__":
    unittest.main()
