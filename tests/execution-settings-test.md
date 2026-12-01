# Execution Settings Targeted Verification

`node tests/execution-settings-test.mjs` checks the closed nonsecret DTO, immutable
hardware restriction, exact versioned atomic storage, corrupt-file preservation,
saved-only launch digest and fixed-context isolation. Injected CPU process ports
verify the isolated fixed script, CPU versus CUDA Torch metadata, absent Triton,
timeouts, bounded/redacted failures and no device-ready claim. Temporary ordinary
files verify bounded venv/PATH discovery and canonical deduplication without
executing them. No model, GPU, dependency installation or current Mission is used.

The baseline-package inventory test also executes the fixed script in isolated
Python using only stdlib metadata doubles and a third-party import tripwire.
It checks provider versions/missing-package nulls, forbids dotted find_spec,
retains metadata-only status and rejects malformed external inventory fields.
