# Asynchronous operator test tool

createOperatorTestTool accepts one queue backend and a trusted package admission
port. It exposes capabilities, prepare, submit, read-only get, cancel and
read-only findByRequestId. It does not add a scheduler or await a whole test.

Backends must declare targets, language adapters, idempotent submission and
read-only query semantics. Submit verifies admission before enqueueing.
Capabilities and requests are bounded and receive AbortSignal. An uncertain
submit/cancel timeout is not a failed operator result or permission to retry;
the queue backend must retain ownership and reconcile stable identities.

`submit(request,{deadline,signal}={})` accepts the queue's original absolute
submit-claim deadline. When present it is capped by the frozen request deadline;
first admission, capabilities and nested backend submission never renew it.
After either precheck, an expired deadline or aborted signal prevents a new
backend submit. The nested submit call uses only the remaining original allowance
instead of the ordinary read-request cap, and forwards that deadline/AbortSignal.
Invalid explicit deadlines fail closed. Direct calls without a supplied operation
deadline retain the existing `requestTimeoutMs` behavior. Standalone capabilities,
get, advance, cancel and reconciliation keep their ordinary short request budgets.
Neither timeout nor abort proves the absence of a backend task: ignored signals
and late acceptance still require stable-request reconciliation and release proof.
The frozen task payload and its execution deadline are unchanged.

The existing queue passes internal `retainIoSettlement:true` with its original
claim deadline and AbortSignal to submit, advance, get, cancel and request-ID
reconciliation. In that mode the queue owns timeout/abort and the tool returns
the actual backend Promise without another race. All five methods forward that
same deadline and signal; an already expired/aborted claim starts no backend I/O.
The queue's raw-flight barrier therefore remains until real I/O settlement, and
a late original terminal/release receipt can be collected without replacement.
Standalone calls without this explicit ownership flag retain their existing
timeout and abort behavior. Package admission and submit identity checks remain.
Queue-owned calls also forward an optional internal `ioTiming(stage)` callback.
It is observation only and never enters a task payload or external request.

When deadline, admission or capability checks reject before the tool calls backend
submit, the original error additionally carries
`submission={status:'not_started',confirmed:true,requestId}` and a confirmed
`resourceRelease` scoped to this unsubmitted request. The request ID is captured
before the first await. Missing request identity or an explicit unconfirmed
precheck resource prevents this receipt. Error code, details and retryability are
preserved; the queue alone applies its existing retry limit and original deadline.
Backend submit remains outside this error-annotation region: backend rejection,
timeout, abort, lost response or invalid response remains uncertain unless the
backend itself proves otherwise. This does not recover or force-release any old
quarantine, bypass admission, or certify correctness or device readiness.

`cancel(taskId,{reason,deadline}={})` passes the queue's cancellation reason and
bounded cancellation request deadline to the backend unchanged. In particular,
an expired task must not become a user cancellation in the worker's exit receipt.
Standalone cancellation retains its own request timeout and AbortSignal; the context does not
change the frozen task payload or extend the original execution deadline.

Local and future cloud queue adapters share this contract. Preparing/building a
package is distinct from testing it; a ready package is not correctness evidence.
The backend must recheck admission and content immediately before execution.

Verification: node tests/execution-package-store-test.mjs. This composes the real
queue, package store and tool with a backend fixture for both user cancellation
and natural queue timeout; queue-only fixtures cannot check this forwarding seam.
It also runs real first/nested package verification with delayed CPU ports,
original-deadline consumption, expiry/abort before submission, cancellation
signal forwarding, and direct/default/other-operation timeout compatibility.
`node --test tests/operator-test-tool-submission-test.mjs` verifies the real
tool-to-queue path for pre-submit refusal, bounded retries and retained uncertain
outcomes, using CPU ports without starting a worker, GPU or model.
