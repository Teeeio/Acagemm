# Shared Test Resource Guard Contract

`createTestResourceGuard({readTasks,hasPreparationBarrier?})` observes the existing
product queue and supervised preparation barrier. `available()` permits new
work only when every queued task has a released terminal receipt and preparation
has no retained owner. Waiting work is a reservation; it is not GPU execution.
`beforeProbe()` blocks a new device probe with a marked
`OPERATOR_TEST_QUEUE_BUSY` error while those resources are occupied.

The trusted supervised-preparation composition also receives
`beforePreparation()`. It reuses exactly the same queue and AsyncLocalStorage
owner checks, with no caller-supplied owner or ignored task ID. Only the executor
uses this queue-only port: that executor separately checks its durable barrier,
active executions and its own reservation token before spawning. Calling the
full `beforeProbe` there would incorrectly block that same reservation. This
port grants no release or dispatch permission and has no HTTP counterpart.

`wrapBackend(backend)` retains all backend methods. It scopes submit and advance
qualification to their exact request/Mission owner. Submit can qualify before
launch; advance receives that permission only from the trusted backend's queued,
not-started, released receipt. Running, unknown, cancelling and quarantined
receipts grant no such permission. Once the shared queue has recorded a finite
`executionStartedAt`, advance denies qualification directly and skips its extra
backend GET. The actual backend advance still reads/reconciles the execution.
Missing or unknown start evidence retains the original GET and prelaunch checks;
this shortcut cannot grant permission or produce a terminal verdict. It excludes foreign active owners and closes
the permission when that backend call returns. It never releases, dispatches,
repairs or changes a task. `isBusyError(error)` recognizes only its own in-process
Error objects; copied codes cannot grant deferral authority.

The composition root injects `beforeProbe` into the dedicated resolver, whose
fresh cache lookup is CPU-only, and `available` into the application pipeline.
Backend calls still run outside queue/state locks through the original queue
claim. Public qualification and Mission advancement share the product writer.
The conditional prelaunch GET forwards the same options object as advance,
including original deadline, AbortSignal, retained settlement and optional
internal stage callback. It never creates a fresh timeout or an extra poll.
No second queue, per-Mission test service or publication authority is added.
Regression: `tests/test-resource-guard-test.mjs` uses the actual file-backed queue
with explicit CPU backend ports, including returned-call, running and unknown
receipt denial.
