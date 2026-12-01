# GPU execution context checks

Run `node tests/gpu-execution-context-test.mjs`.

The test prepares immutable package files through an injected AST subprocess
port and proves two adapter instances retain their selected Python after global
environment changes. It also checks that an omitted Python captures the original
default once at construction.

An intercepted Node spawn port captures three task-supervisor launches from two
service instances. Their persisted command/argv, child Python, PATH and marker
must retain the instance snapshot after caller/global mutation. The fixed runner
and task-local control paths remain unchanged. CPU and custom-command composition
reject explicit shared-GPU snapshots. No supervisor, candidate, model or GPU work
is executed; these checks establish configuration binding, not device qualification.
