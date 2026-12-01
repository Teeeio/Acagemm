# MTT S4000 PyTorch execution adapter

The Linux MUSA runner implements the protected probe, prepared Python loading,
device placement and MUSA Event sampling for the production backend
`local-musa`. It reuses the existing fixed correctness and benchmark engine,
execution supervisor and serialized queue. Results describe development
measurements and carry `publishable=false`.

## Integration contract

The explicit probe is `python -I -B tools/musa/runner.py --preflight --probe-device`.
It requires `OPERATOR_ALLOW_SHARED_ACCELERATOR=1` and the exact observed
`OPERATOR_MUSA_VERSIONS_JSON` keys `python`, `torch`, `torch_musa`, `musa` and
`driver`. The GMI driver and toolkit version are separate observations. An
optional `OPERATOR_MUSA_DEVICE_INDEX` selects the logical visible device.
`OPERATOR_HARDWARE_DISABLED=1` blocks the probe. Success returns a bounded
`ready` JSON record with `targetProbe` and the measured MUSA Event identity.
A failed probe returns a bounded `blocked` JSON record and exits nonzero.

The execution supervisor launches the same file without probe arguments.
It supplies the existing `OPERATOR_LOCAL_C500_TASK_DIR`,
`OPERATOR_LOCAL_C500_RUN_PY`, `OPERATOR_LOCAL_C500_ORACLE_RUN_PY` and
`OPERATOR_LOCAL_C500_RESULT_JSON`. The exact prepared task, target
`musa-mtt/gpu`, adapter `python-local-musa` and frozen source bytes must match.
The oracle supplies `reference`, `get_test_cases`, and `get_benchmark_inputs`.
The untimed `reference` may compute on CPU, for example in float64. The
runner times `run` when provided, then `benchmark_reference`, then `reference`.
The selected timed reference must return MUSA tensors.

The candidate supplies `run`. The runner transfers CPU input tensors to the
selected MUSA device while preserving strides and checks the candidate's
output device for each correctness case and timed sample. Correctness diagnostics
compare values on CPU outside the scored interval. Benchmark settlements use
`torch.musa.Event` for the actual invocation samples.

The runner emits `operator-studio.musa-result/v1` with runtime
`musa-runner/v1` and source `local-musa`. It preserves the existing Task package
bindings and correctness artifacts. A failed correctness case retains
`runner-status.json` stage `correctness_failed`, the named case and partial
coverage, and an empty benchmark. Optional trace and profiler artifacts report
unavailable. Hardware or contract failures never make a scored measurement.

Run `python -B tests/musa/test_runner.py` for the CPU-backed fixture checks.
The fixture does not supply device or timing qualification.
