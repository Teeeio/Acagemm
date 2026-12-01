# Execution Settings Contract

`normalizeExecutionSettings` accepts exactly
`{backendId:'generate-only'|'local-shared-gpu',pythonExecutable:string}`. An empty
Python selection means automatic resolution. Explicit paths must be ordinary
absolute executable paths, with `.exe` on Windows; quoted commands, command
arguments, control characters, namespaces and streams are refused. This pure
syntax validator performs no filesystem or executable inspection.

`executionSettingsFromEnvironment` projects only these nonsecret choices.
Explicit execution policy takes precedence; hardware-disabled defaults use
generate-only when no policy exists. Otherwise existing local NVIDIA
configuration is retained. Legacy command-name Python overrides are not persisted
as absolute paths. `applyExecutionSettingsEnvironment` returns a new environment,
sets `OPERATOR_EXECUTION_BACKEND`, sets `OPERATOR_TEST_BACKEND=local-shared-gpu`
only for that explicit choice, and sets/clears `OPERATOR_GPU_PYTHON`. It never
changes `OPERATOR_HARDWARE_DISABLED`, starts work or changes existing Missions.

`executionSettingsDisabledReason` freezes simulation, attach-only, controlled
experiments and fixed non-NVIDIA deployments. Hardware disable is an independent
capability limit and does not itself make preferences read-only. No preference
grants device admission or bypasses the existing qualification/queue.
