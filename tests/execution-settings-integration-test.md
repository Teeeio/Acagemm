# Execution Settings Integration Test

Run `node tests/execution-settings-integration-test.mjs`.

The test composes the real execution-settings store, application service and
loopback HTTP routes. Injected inspection/discovery ports return CPU metadata
fixtures only. It verifies unconfigured reads, canonical automatic Python
selection, CUDA-build requirements, missing Triton remaining separate, exact
revision persistence, closed request bodies and byte preservation after failures.

Hardware-disabled GPU saves must fail before inspection; generate-only settings
need no Python inspection. Saved choices remain pending until restart and keep
the effective configuration and an existing Mission snapshot unchanged. Launch
projection adds a configuration digest only for a saved document, preserves the
hardware-disable flag, and ignores preference files for a pinned old Runtime.

The actual reference service and route also consume an explicit execution-start
guard. An iterate request must fail that guard before command execution or state
persistence; generation-only skips it. This proves application ordering, not
target qualification: a CUDA-enabled Torch build remains metadata, and the host
still owns actual GPU admission.

The test does not start or restart a Runtime, run Python, import Torch, query a
GPU, install dependencies, call a model or change user Mission records. It does
not establish real NVIDIA/Triton readiness or operator performance.
