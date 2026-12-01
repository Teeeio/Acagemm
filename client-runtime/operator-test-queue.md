# Operator Test Queue

## Boundary

Owns serialized admission, persistent request identity, bounded backend I/O and
atomic task snapshots. It owns neither Mission/Gate policy nor backend processes.
One unresolved execution owns the slot, including submitting, cancel_requested
and quarantined tasks. Fixed Profile matrices and caller retry budgets are not
rewritten. Metadata locks contain no backend await and never expire solely by age;
only a valid, proven-dead owner PID permits automatic stale-lock removal.

## Public API

`createOperatorTestQueue({serviceClient,backendId='legacy',filePath,maxAttempts=3,ioTimeoutMs=5000,
submitTimeoutMs=ioTimeoutMs,taskTimeoutMs=120000,onIoTiming?})` returns:

- `submit(payload,{backendId=defaultBackendId}={})`: validate and freeze JSON content before the first await;
  generate requestId if absent; persist waiting task. Same requestId/Mission and
  different content or backend binding throws OPERATOR_TEST_REQUEST_CONFLICT.
  The backend must be registered for a new request. Backend identity belongs to
  the queue task, outside the frozen execution payload.
- `registerBackend({backendId,serviceClient})`: attach or replace one process-local
  backend port under the queue lock. Replacing an attached port requires that
  backend to be idle. First attachment may recover persisted tasks for that ID;
  unresolved original I/O for the same queue file still prevents attachment.
- `unregisterBackend({backendId})`: detach one idle backend under the same lock;
  retained task snapshots and other registered ports remain unchanged.
- `readBackends()`: return registered entries
  `{backendId,busy,taskIds,inFlight}` under the queue lock. `taskIds` names that
  backend's unresolved tasks; `inFlight` counts original adapter operations and
  receipt settlement, including operations whose bounded wrapper timed out.
- `dispatch({allowStart=true}={})`: atomically claim one operation, then start I/O
  outside the lock and return its snapshot without awaiting the backend.
  allowStart=false never claims waiting work and uses read-only backend get,
  not worker-starting advance, for existing remote tasks. Cancel/reconcile remain
  available behind this new-work barrier.
- `process()`: compatibility driver; await that one bounded dispatched operation.
- `get(id)` / `list()`: legacy effectful process-then-read compatibility APIs.
  Do not bind them to HTTP inspection.
- `readTask(id)` / `readTasks()` / `findByRequestId(id,missionId,expectedPayload?)`:
  strictly read-only committed snapshots, without repair, locks or backend calls.
- `cancel(id,{reason='user'}={})`: an optional reason string also remains accepted.
  Persist intent promptly; dispatch cancellation
  outside the lock. Waiting/unsubmitted work cancels immediately. Started or
  ambiguous work remains occupied until an explicit backend release confirmation.
- `dispose()`: stop this process's deadline scheduling and await bounded I/O
  wrappers during teardown. It does not cancel workers or confirm release.
- `path`: resolved JSONL persistence path.

Backend ports are submit(payload,options), get(id,options), optional advance,
cancel and findByRequestId(requestId,missionId,expectedPayload,options). Options
carry AbortSignal, an I/O deadline and cancellation reason. An adapter that ignores
abort cannot hold the queue lock or extend the wrapper deadline.

Optional `onIoTiming` receives original task/request/Mission/backend/claim IDs,
lane/deadline and monotonic stage durations. Queue claim persistence, deadline
and true raw settlement (including late replies) share the original identity.
The internal options callback `ioTiming(stage)` labels awaited adapter stages.
Observer exceptions are ignored; no extra polling or timer is introduced.
Timeout details include the current stage only when enabled. Observations never
grant release or change samples, retry limits or any configured time allowance.

The constructor's original serviceClient is registered under backendId, which is
also the default for submissions and old rows without backendId. Every new task
persists its binding. Dispatch, poll, cancellation, reconciliation and submit
continuations use that task's registered port; they never fall back to another
backend. A missing port rejects new submissions or dispatch with
OPERATOR_TEST_BACKEND_UNAVAILABLE (409, details.backendId). Replaying an existing
same-backend request and reading retained history do not require the port.

Recovery prefers existing active tasks whose backend is registered. If another
active task has a missing backend, the registered task may only get, reconcile
or cancel: its claim has allowStart=false and cannot call worker-starting advance.
The unresolved missing backend still blocks all waiting work. When no active
backend is registered, dispatch retains the typed unavailable error. Waiting-task
FIFO selection and the global execution-release barrier are unchanged.

Waiting, running, quarantined and release-unconfirmed tasks all prevent replacing
or detaching their own backend. They permit the first attachment of a missing
port after restart, preserving their original routing. An original adapter operation also retains this
barrier until it settles and its late receipt is handled, even if cancellation
has already recorded confirmed termination through another lane. These operations
fail with OPERATOR_TEST_BACKEND_BUSY (409, details.backendId); another backend's
tasks do not block attachment or detachment. A timeout, abort or dispose is never
proof that original I/O or worker resources were released. Registration does not
move tasks, renew deadlines or retry submissions. Execution still owns one shared
serial slot across all registered backends.

The optional positive finite `submitTimeoutMs` covers the submit port, including
its package admission. Omitting it retains the ordinary I/O allowance. The
persisted submit claim is capped by the original task deadline; its wrapper
uses that same absolute deadline, including time spent persisting the claim.
Repeated dispatch never renews a live claim. Poll/reconcile/cancel keep
`ioTimeoutMs`, and cancellation can still use that cleanup allowance after the
task deadline. A submit timeout remains an unknown outcome, not a release proof
or permission to retry; a late identity remains available for cancellation.
No Mission, round, task deadline, verdict or retry budget changes.

A successful bounded submit may immediately continue once through the same poll
lane when its remote identity has settled durably as running without an error
and the backend supports advance. It inherits the original claim's allowStart
and reuses ordinary deadline, cancellation, claim and adapter admission checks.
The private continuation rechecks queue taskId, original requestId and remoteTaskId
after locked selection; a terminal task, identity change or either live claim makes
it a no-op. It never selects the next waiting task. Poll/reconcile replies, failed
or unsupported submissions and raw replies lost to the I/O deadline cannot start
this continuation. Existing submit-after-cancel cleanup is equally identity-bound
and cancel-only; it cannot fall through to worker-starting poll. No new timer,
queue, retry, backend port or public option is introduced.

## Ownership and recovery

Trace timing retains `submittedAt` and `submissionStartedAt` as local queue
observations. `executionStartedAt` is copied only from a backend `startedAt`,
including a first terminal reply; missing later timestamps never erase it. No
fallback clock is used for `executionStartedAt`. Deadlines retain their existing
semantics and do not derive from these new timing observations.

Task snapshots expose frozen payload/requestId, total deadlineAt, dispatchClaim /
cancelClaim owner and deadline, attempts/failures, logs, structured errors and
resourceRelease `{confirmed,status,reason,deadline,nextAction}`. The total deadline
uses positive payload.limits.timeoutSeconds, or taskTimeoutMs, and requests
cancellation independently of polling, including tasks still waiting for a slot.
An optional absolute `payload.deadline` caps that deadline; invalid timestamps are
rejected. An expired request is persisted atomically as a released timeout failure,
without a backend call. Same-ID replay returns that terminal record. Dispatch also
caps older persisted rows by their frozen request deadline, never by restart time.
Confirmed deadline termination is an explicit timeout failure. Cancel has a separate operation lane so
a stalled get cannot block termination.

Submitting persists before calling the backend. Lost/late responses reconcile the
same request ID; this queue never automatically repeats an ambiguous submit.
Only an explicit error.submission `{status:'not_started',confirmed:true,requestId}`
matching the frozen request, together with resourceRelease.confirmed=true, permits
a normal bounded submit retry. HTTP status/error wording alone is not proof.
Even authoritative lookup returning null remains unresolved rather than granting
permission to resubmit. Late acceptance retains the remote ID for cancellation.
Queue-to-tool calls pass internal `retainIoSettlement:true` with the original
claim deadline and AbortSignal. The tool must preserve the true backend Promise;
its own timeout race must not detach underlying I/O, clear the raw-flight barrier
or discard a late original receipt. The queue's response deadline stays unchanged.

Only completed/failed/cancelled plus resourceRelease.confirmed=true is terminal.
A missing confirmation, exhausted poll budget, timeout or unknown owner remains
quarantined and occupies the slot. maxAttempts bounds failed-operation retries;
exhaustion is visible as needs_human, not false proof of termination. Terminal
records reject stale progress, cancellation and late-I/O overwrites. Backend CPU
category/phase/role and correctness failure detail are preserved.

The first implementation requires explicit reconciliation for uncertain requests;
it provides no remote exactly-once guarantee or manual force-release API. Request
idempotency and process identity remain backend responsibilities. dispose is a
process teardown API, not a resource recovery operation.

After cancellation quarantine, a stale poll/reconcile response cannot reopen the
task as running; only an explicit cancellation/reconciliation result with
confirmed release can clear that barrier. Other quarantines (for example an
unknown owner during restart) remain pollable for authoritative recovery.

## Verification

Run `node tests/operator-test-queue-test.mjs`, `node tests/queue-stop-race-test.mjs`,
`node tests/queue-liveness-test.mjs`, `node tests/local-c500-recovery-test.mjs` and
the command-recovery/runtime-read-isolation tests. Fault probes cover hung submit /
get, read isolation, late responses, independent cancellation, total deadlines,
new-work barriers and shared claims. Delayed package admission exercises the
real test-tool wrapper with CPU ports; submit-specific/default/short budgets,
original deadline caps, unchanged cleanup lanes and late identities are covered.
The production TUI wiring test evaluates the existing queue construction with
and without a package store; it is a composition check, not a server/GPU run.
No real Agent or GPU is used.
