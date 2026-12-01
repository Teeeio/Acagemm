# Ascend910B Softmax acceptance material

Use this directory in the existing TUI generic Mission source-import flow with
hardware `Ascend910B`, implementation `pytorch-python`, entrypoint `run.py`,
oracle `oracle.py`, and independent baseline file `oracle.py`. Import the exact
`test-spec.json`; create the Mission paused. The original NVIDIA example remains
in `../softmax/` with unchanged bytes.

## Public contract

- `run.py`: initial subtract-max / exp / sum candidate; identical to the NVIDIA seed.
- `oracle.py`: deterministic input factories, independent correctness reference,
  and native NPU performance baseline. `OPERATOR_ASCEND_DEVICE_INDEX=3` is required
  by the worker/launcher; the runner checks tensor placement and all inputs are
  allocated on logical `npu:3`. The oracle needs no `os` import, so the existing
  strict baseline import validator accepts its five-function contract. No
  device remapping, CUDA path, or CPU fallback is supplied.
- `reference(inputs)`: copies inputs to CPU float64, computes exp/logsumexp,
  then returns float32 expected output. It does not call the candidate or
  `torch.softmax`; this work stays outside NPU event timing.
- `benchmark_reference(inputs)`: calls `torch.softmax(x, dim=-1)` on existing NPU
  tensors. `run(inputs)` delegates to it for the product's explicit baseline task.
  The Ascend adapter must support the optional `benchmark_reference` contract;
  legacy adapter snapshots must be replaced and their source pins regenerated.
- `test-spec.json`: unchanged full acceptance matrix and timing policy. 24 cases,
  four categories, six input patterns, seed 10409, contiguous float32. atol/rtol
  0.001 and cosine difference below 0.00001. Profiles: primary 512x2048,
  small 16x64, boundary 127x1025. Warmup 50, repeats 200, settling tolerance 0.02,
  maximum settlements 8. All three profiles are protected, maximum regression
  fraction 0.03, success requires strict improvement.

Inputs must not be mutated. The package preparer and supervisor retain frozen
source identity, serialized execution and terminal resource-release ownership.
The expected CPU output is allowed only for correctness; timed outputs must
remain on the selected NPU. The baseline does not claim improvement.

## Verification and live entry

Nearest local check (CPU-only, injected NPU event/runtime interfaces):

```powershell
./.gpu-venv/Scripts/python.exe -I -B tools/ascend910b/test_runner.py
```

This checks the separate timing callback and all 24 Softmax cases using actual
CPU tensors, with a test-only in-memory device override. It does not establish
NPU correctness, event timing, kernel dispatch, or settled performance.

The default remote guard still rejects arbitrary candidate execution. The separately
reviewed opt-in integration is restricted to this exact baseline only; see
[the boundary contract](../../tools/ascend910b/FILE_BOUNDARY.md). A v3 diagnostic
alone does not establish new product readiness.

For a baseline-only acceptance, use the existing Production API server with
`OPERATOR_AUTO_TICK=0` and the frozen package's `PRODUCT_RUN_AND_VERIFY.md`.
The normal TUI launcher forces auto-tick on, so it is not the documented
baseline-only command. Preserve the existing immutable package, serialized queue,
native result and both supervisor release receipts. No model run or subsequent
candidate is authorized by this baseline-only procedure.

The actual import validator must be called with `allowExternalImports:false`
and `requireGeneratedTests:true`; Mission normalization alone is insufficient.
The base runner's existing cosine metric is `1 - abs(cos)`, which has a sign
blind spot. Current positive Softmax outputs also undergo elementwise tolerance
checks; cosine alone is not proof of arbitrary future candidate correctness.
