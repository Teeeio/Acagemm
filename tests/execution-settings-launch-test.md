# Execution settings launch identity

`node tests/execution-settings-launch-test.mjs` cold-starts real Runtime children
through the Production API with isolated temporary homes, hardware disabled and
deliberately unavailable Agent/Python/device commands. It calls the actual UI
service `client.loadExecutionSettings()` and the real HTTP settings endpoint.

Normal shared NVIDIA startup must be editable without a parent MUXI variable;
the default legacy C550 label must not leak into its child. Legacy C550, dedicated
C500/Ascend, explicit fixed parent context and an attached client remain read-only.
Attached/fixed preference writes are rejected before HTTP. Every owned Runtime
is stopped before its temporary home is removed. No model, Python metadata
inspection, hardware task or credentials are used.

The normal trial also rejects a GPU save with `EXECUTION_HARDWARE_DISABLED`
before metadata, then saves generate-only with a different absolute Python
path. The running instance keeps its original effective settings. After a
normal same-owner stop/ensure, the real UI reads the saved revision, selected
Python, cleared restart flag and matching Runtime configuration digest. Hardware
remains disabled throughout; this is configuration persistence evidence, not a
GPU qualification result.

The nearest `local-c500-production-tui-test.mjs` separately evaluates the actual
spawn-environment construction for all four backend identities, including an
inherited MUXI value, without changing the parent object.
