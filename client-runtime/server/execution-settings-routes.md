# Execution settings HTTP transport

GET/PATCH `/api/execution-settings` returns `{executionSettings}`.
PATCH forwards exactly `{settings,expectedRevision}` to the service.
POST `/api/execution-settings/inspect` forwards `{pythonExecutable}` and returns
`{inspection}`.

POST `/api/execution-settings/discover` forwards the closed
`{pythonExecutable:string}` body and returns `{availability}`. This explicit
operation discovers selectable backends using bounded CPU/NVML metadata only.
GET does not call this operation, inspect Python, or query a device. Unsupported
methods remain unhandled.

Routes require read/save/inspect/discoverBackends service ports and contain no
hardware, Runtime or Mission rules. Existing host/origin/body protections apply.
Configuration storage is independently serialized; bounded metadata I/O does not
hold the Mission writer or create a test-queue/Gate result.
