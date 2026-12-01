# Local Execution Adapter

Dedicated accelerator composition requires
`inspectEnvironmentFailure:()=>Promise<failure|null>` alongside `packageResolver`.
Every failed dedicated supervised execution with confirmed release crosses
`verifyAcceleratorExecutionFailure(error,inspectEnvironmentFailure)`, regardless
of reported code, role, category, source or diagnostic text. Only a failure returned
by the separate qualification port yields `category=environment` and
`infrastructureVerified=true`. The adapter owns `source=local-accelerator-execution`;
bounded original code/message/role/phase/category live under `details.reported`.
Raw runner fields cannot select or bypass this boundary or mint its classification.
A healthy qualification cannot establish the historical fault or candidate
correctness. The adapter first validates the existing frozen runner's failed
correctness sidecar against its result, actual executed-prefix coverage, failed
case, admitted package/acceptance/environment binding, unchanged candidate/oracle
bytes, dedicated command argv, and `correctness_failed` progress receipt. An exact
match for the runner's mismatch/candidate-exception codes yields a candidate
correctness failure with `correctnessVerified=true`, retaining case and coverage
for ordinary repair. Its internal proof uses object identity; a third argument
to `verifyAcceleratorExecutionFailure` supplied by raw JSON cannot mint it.
Without that proof, the outcome is `ACCELERATOR_EXECUTION_UNOBSERVED`, `category=unobserved`
and `infrastructureVerified=false`. Port exceptions also remain unobserved.
Projection keeps the candidate, pauses automatic work, and requests explicit
same-candidate retry without an algorithm failure record or new budget clock.
Completed graded results retain their existing correctness/Gate path. During a
cancellation refresh, no new qualification is started; a racing failed receipt
uses the same unobserved outcome. GET remains read-only.

The dedicated C500 candidate funnel may finish with `result.status=screened_out`.
It is a **completed non-graded task**, not failed correctness or a complete test
pass. Recovery checks the frozen `testSpec.funnel` and prefix, unchanged source
bytes, task/request/candidate/semantic and admitted-package bindings, fixed runner
argv, `screened_out` progress, and the original measurement-child execution
receipt. The outer owner claim/exit and both resource releases must be confirmed.
The actual partial correctness sidecar has passed prefix cases, no failed case or
failure, `passed=false`, and incomplete coverage with `funnel_screened_out` as the
skip reason. Its `benchmark=[]` and `publishable=false` remain unchanged.

To detect post-execution drift, the adapter checks the public screening/formal
sample summaries against the SHA of the retained `measurement-phase/result.json`
and its original bindings, distinct scopes and counts. Sampling validity and the
two interleaved pair decision are witnessed by the measurement/coordinator path;
this adapter does not rerun sampling or turn its observations into a Gate score.
Every selected profile must retain the frozen threshold, stable two-pair slow
result and original profile order. Public readback retains the complete `funnel`,
partial `correctness`, source/package identity, original release and artifact
summaries; it never publishes private sample arrays. Missing or changed evidence
returns `LOCAL_C500_SCREENING_RESULT_INVALID` without a candidate correctness
verdict or a new qualification run. Unknown outer release stays quarantined.
`tests/local-c500-screening-result-test.mjs` composes production submit/recovery
with the real runner/coordinator entrypoints and explicit CPU device/process
doubles to verify this boundary; it is not live-hardware qualification.

With explicit `OPERATOR_PROCESS_BOUNDARY=appcontainer`, the default runner uses
direct Python argv through the shared [execution adapter](appcontainer-execution.md).
The selected boundary cannot fall back to the legacy shell when its supervisor,
plan or structured argv is unavailable. Startup token evidence is persisted in
the claim and terminal receipt; recovery rejects a mismatched boundary. Custom
shell command templates remain a shared-host feature. Existing queue, budgets,
environment declarations and nonpublishable shared-GPU evidence stay unchanged.

## Boundary and compatibility

This adapter owns local C550 / CPU command tasks and their artifacts. It does not
own Mission policy, queue scheduling, execution-package admission or Gate rules.
The stable local-c500 and OPERATOR_LOCAL_C500_* names remain unchanged. CPU keeps
source=cpu-e2e/liveHardware=false; mock results remain simulation. Fixed Profile
mock sequences, matrix content and correctness budgets are unchanged.

With OPERATOR_TEST_BACKEND=local-c500 and OPERATOR_LOCAL_CPU=1, the built-in
runner is tools/local-cpu-runner.py, using the existing Python resolver and native
supervisor with structured argv. Hardware-disabled mode permits this CPU runner.
Without a custom command, mock or simulation flag, the adapter additionally
exposes read-only verifyRecordedCpuExecution({taskId}). It re-reads the retained
execution-input-task.json, actual run/oracle/implementation bytes, raw result,
fixed runner digest/argv and original matching claim/exit/boundary with confirmed
release. The pure [CPU evidence contract](cpu-execution-evidence.md) derives the
existing four evidence digests and result.experienceEvidence. This does not mint
a package admission. Missing or changed original facts remain unavailable.
Custom CPU commands retain execution compatibility and gain no verifier. Neither
HTTP fields nor result flags can select this capability. All CPU configuration
and projected results are publishable=false; GPU behavior and thresholds stay
unchanged.

`createLocalC500ServiceClient({root,cancelStepMs=500,cancelTimeoutMs=3000,executionEnvironment?})`
returns submit, get, advance, cancel, events and findByRequestId. root must match
the startup-configured task directory. `localC500Config` and the pure
`reconcileLocalTaskSnapshot(stored,incoming)` remain exported.

`get` and `advance` accept the queue's internal `ioTiming(stage)` observation
port. It labels existing awaits for preparation barrier, task/claim/exit/result
reads, qualification, previous writes, metadata lock and atomic task write.
It adds no I/O or observer task and never interrupts the original operation.
The queue retains the actual Promise and late receipt after a wrapper timeout.
Preparation barrier/reservation checks apply only before admitting a task with
no original execution claim. Terminal and already-claimed observations do not
scan unrelated preparation history or start another runner. An unchanged running
snapshot returns the current durable read without taking a metadata write lock;
new claim/progress, owner-unknown and original terminal/exit receipts still use
the existing locked reconciliation. This changes no five-second I/O deadline,
clock, result binding, serialized execution lane or release proof. The CPU
counterexamples in `tests/local-c500-observation-admission-test.mjs` retain both
the observation path and the blocked-new-admission/foreign-owner negative paths.
`tests/operator-test-io-timing-test.mjs` exercises a real CPU filesystem lock,
same-claim timeout and late terminal receipt without spawning an execution.

For the fixed NVIDIA shared-GPU runner only, the composition root may supply
`executionEnvironment:{python,environment}`. Construction copies and freezes the
environment and captures the Python, fixed command and argv as one instance
snapshot. `advance` passes that snapshot to the task supervisor; later global
environment changes cannot change this instance's Python, command, argv or child
environment. Child `PYTHON` and `OPERATOR_GPU_PYTHON` both match the selected
Python. Task-local control paths still come from the existing task binding.
The composition root owns idle/release checks before replacing its selected
instance; this adapter adds no queue, setter, scheduling rule or qualification.
Other backend modes and custom-command composition reject this optional input
with `LOCAL_GPU_EXECUTION_CONTEXT_INVALID`. Omitting it preserves the existing
CPU, dedicated, mock, simulation and custom-command behavior.

`createPosixGroupReleaseObserver({probeGroup,readGroupMembers})` is a synchronous
adapter observation port, reused verbatim by the task-owned supervisor. Its
`observe()` returns true only for a kernel `ESRCH` or a complete nonempty census
containing only zombies. An empty census requires a second group probe returning
`ESRCH`; an existing group, `EPERM`, unreadable/invalid census or other probe error
remains unconfirmed. It performs no signalling, task mutation or queue action.

## Inputs and public operations

- `submit(payload)` freezes requestId/Mission and all JSON content. Missing IDs
  receive a generated local identity; queue callers supply a stable requestId.
  Identity derives the durable task path. Concurrent/restarted submissions return
  the same task; changed content returns OPERATOR_TEST_REQUEST_CONFLICT.
  run.py, optional independent oracle.py and allowed implementation filenames are
  materialized before waiting status. Reserved backend files, Windows aliases and
  traversal paths cannot be supplied as implementation artifacts.
- `get(id)`, `events(id)` and `findByRequestId(id,missionId,expectedPayload?)` are
  read-only. They never start a worker, refresh progress or recover a task.
- `advance(id)` is the explicit execution/recovery operation. It creates at most
  one durable execution claim, starts a supervisor, refreshes progress or recovers
  a matching exit receipt. Existing claims are never spawned again.
- `cancel(id,{reason='user'}={})` persists the request before sending a task-local
  cancellation marker. It waits only to its bounded cancellation deadline.
  Unclaimed tasks cancel without starting a worker. Unknown/unfinished workers
  remain quarantined rather than reporting cancelled.

The default command remains the bundled C550 runner, or the explicitly configured
command. For the shared-GPU backend, `platform-runtime.mjs` resolves
`OPERATOR_GPU_PYTHON` (or `PYTHON`), then `.gpu-venv`/`.venv` using the native layout
(`Scripts/python.exe` on Windows, `bin/python` on Linux/POSIX), and finally the
platform PATH fallback (`python` or `python3`). This keeps the task contract and
package boundary identical across hosts. `OPERATOR_HARDWARE_DISABLED` blocks the
default hardware executable but allows an explicit test command. Existing
run/oracle/task/result/progress paths and environment variables are preserved for
the strict CPU runner.

## Durable execution and cancellation

All shared execution backends cap each new task at the earlier of its validated
absolute `payload.deadline` and the local `limits.timeoutSeconds` allowance.
Queue waiting and package resolution do not renew the absolute cap. Invalid
non-null deadlines are rejected; absent/null legacy deadlines retain the local
timeout behavior. A repeated request returns its original task and clocks.
The same task deadline reaches `execution-config.json` and the existing process
supervisor. Artifact preparation only writes frozen files; if that preparation
uses the remaining allowance, the supervisor refuses to start a candidate after
the original deadline. Cancellation and confirmed resource release remain required.

An exclusive execution-claim.json precedes any spawn. It records owner identity,
owner PID, supervisor PID, runner PID, platform/process-group identity and
timestamps. A detached, task-owned Node
supervisor executes the configured command, captures bounded output, enforces the
total task deadline and writes execution-exit.json. The supervisor remains able
to finish after the Runtime owner exits. Claim creation and cancellation use the
same short metadata lock; neither can authorize a post-cancellation duplicate.

The current owner uses the Windows Job Object adapter for new executions, or a
detached POSIX process group/session with negative-PID signals on Unix, then
verifies the whole group. POSIX cancellation remains valid after the group
leader exits so an orphaned descendant is still reaped; the durable claim
records `processGroupId`, `sessionId` and `processGroupSignal`. The legacy
Windows taskkill/WMI path is retained only when the Job Object helper is
unavailable; every fallback PID must match its captured CreationDate before and
after termination. Missing, mismatched, or unreadable identities fail closed
and leave release unconfirmed. A Runtime never sends signals to a
PID loaded from an old claim: cancellation is handled by the original
supervisor through the durable marker. Unknown orphan claims have no automatic
restart or force-release path. A stored result alone never proves process exit.

On Linux/WSL, the supervisor also treats a process group whose members are all
zombies as released: those processes cannot execute or retain worker resources,
while any live or unreadable member still keeps the task quarantined.
Each terminal receipt derives its confirmation and reason from the same
observation. After the leader closes, POSIX cancellation still waits for the
whole group within the existing two `cancelStepMs` periods and any earlier
explicit cancellation deadline. Internal task-deadline cleanup retains that
original bounded grace without extending `deadlineAt`. The original supervisor's
existing final receipt update remains; an exited leader alone is not release proof.

An explicit `advance` may settle a Linux cancellation whose original matching
claim/exit is closed and cancelled but release remained unconfirmed. The original
supervisor and runner numeric PIDs must be absent; a reused live PID blocks it.
The adapter itself checks the original group/session is empty using kernel probes
and a readable `/proc` census after the cancellation deadline. Unknown reads,
conflicting identities and the existing diagnostic-release veto keep quarantine.
It appends `execution-late-release.json`, binding original task/claim/exit/cancel
bytes by SHA-256, original deadlines/error and the current observation, then
atomically closes only that task. Claim, failed exit, cancel marker and source
files are not changed; no new signal, submission or worker is issued. The proof
is `current-physical-release-only` with `originalCancellationRelease:unconfirmed`:
missing historical boot/start ticks stay null, and the later completion time is
not original deadline success. `currentCancelRequest` binds the current cancel
file, which automatic deadline handling may have replaced; the first cancellation
deadline remains null rather than being inferred from that file. GET/request
lookup remains read-only. Repeated advance preserves the confirmed terminal task
and its independent follow-up proof.

Successful natural exit, or confirmed cancellation cleanup, permits a matching
receipt to settle exactly one atomic terminal task. Result written before exit
remains nonterminal. Metadata reconciliation preserves the first confirmed terminal
outcome and cancellation intent. After that same locked read/reconciliation, an
exactly unchanged JSON snapshot skips atomic file replacement. There is no cache:
progress changes, claim/receipt changes and concurrent cancellation or terminal
writes still cross reconciliation. Poll I/O and execution deadlines are unchanged.
On Windows, exclusive lock creation and contended lock reads retry only
transient EPERM/EBUSY within the same original two-second lock allowance.
Ownership starts only after successful exclusive creation; denied creation
cannot remove another owner's lock. Other errors are returned. Live or malformed
metadata locks are not stolen by age. Read-only inspection cannot create/repair
these artifacts.

## Output and errors

Snapshots preserve taskId/status/progress/timestamps/logs/result/error and add
requestId, deadlineAt, executionClaim, cancellation reason and resourceRelease:
`{confirmed,status,reason,deadline,nextAction}`. Only confirmed ended work becomes
completed, failed or cancelled; unconfirmed termination stays quarantined.

Exit-1 CPU results retain structured code/category/phase/role/retryable/details
and correctness, including candidate kernel errors rather than generic infra
errors. Invalid/missing result, task deadline, unknown execution owner, receipt
mismatch and unconfirmed cancellation have distinct LOCAL_C500_* codes. Matching
exit receipts are checked before orphan recovery and cannot be replaced by a
success-looking result.json. Signal failures remain in the receipt diagnostics.

On Windows, newly started executions use `windows-job-object.mjs` when the
helper is available. It creates a named Job Object, starts the command
suspended, applies `JOB_OBJECT_LIMIT_KILL_ON_JOB_CLOSE`, assigns the process,
and resumes it. Cancellation calls `TerminateJobObject`; closing the helper
also tears down descendants. New cancel markers carry the same absolute
`deadlineAt` used by the cancel caller and pending release, capped by the
original task deadline. After a successful Windows Job termination request,
the supervisor waits for the original complete Job result within that cap,
without starting a second forceful termination merely because the short step
elapsed. An acknowledgement is never release: closed state and the bound
zero-member terminal receipt are still required. Missing/invalid marker
deadlines and failed first termination keep the original strict escalation
path. A late or unknown result still leaves the caller quarantined. The durable claim records `jobName` and
`jobObject=true`. Names are unique per task, and the native helper rejects a
collision instead of opening another task's Job. Helper startup, receipt parsing,
assignment, or termination failures are surfaced to the supervisor; the task
remains quarantined rather than reporting a false release.

## Limitations and verification

This process supervisor is not an OS security sandbox, package verifier, or
Windows process owner. The backend admission/allowlist must prevent unauthorized
daemonization, escaping process groups and mutation of adapter-owned control
artifacts. It does not guarantee recovery of pre-supervisor legacy executions;
missing receipt/unknown ownership remains a visible, occupied quarantine.

Run local-c500-service-async, local-c500-recovery, operator-test-queue,
queue-stop-race, queue-liveness, local-c500-mock-sequence,
local-c500-no-hardware-guard and local-c500-simulation-artifact tests. The recovery
test uses real bounded Node CPU workers, a descendant tree and actual parent
process exit; it invokes no Python/GPU/Agent. CPU fixture E2E separately exercises
the strict Python runner through the production queue.

When the runtime selects `local-shared-gpu`, the composition root injects a
trusted package resolver. Submissions must carry a current package admission;
the resolver verifies the prepared artifact digest and materializes only files
from that adapter-owned package directory into the task workspace. Raw host
paths are never passed to the runner. Shared-GPU results are live development
evidence and remain non-publishable because the host GPU is shared.
C500/910B composition keeps this supervisor and serialized port. The new backend
IDs select dedicated runners and require packageResolver admission; capabilities
carry distinct adapter/target identities. The historical `local-c500` C550 path
is retained. New descriptors are non-publishable and qualificationRequired; actual
liveHardware belongs to device-qualified worker results, not configuration.

createSupervisedPreparationExecutor({root,isBlocked,spawnImpl?,environment?}) supplies the C500 admission build/load port using the original task supervisor. It accepts only a structured command and original deadline, persists a private claim before launch, and binds the original close/release receipt. A missing/foreign receipt or unreadable claim keeps the preparation lane occupied across restart. It creates no graded task or verdict. Windows release requires the bound Job zero-member receipt; Linux zombie release requires a complete census. Queue admission and preparation share the same execution reservation.

## Fixed Ascend baseline opt-in

`createLocalC500ServiceClient` additionally accepts an optional trusted `fileBoundary` port from `ascend910b-remote/fixed-baseline-boundary.mjs`. The default is null. For this fixed baseline only, supervisor control artifacts use the sibling `tasks/control/<taskId>/`, runner artifacts remain `tasks/<taskId>/`, and the original absolute deadline cannot be extended by preparation. The existing supervisor uses the pinned launcher and validates direct wait plus zero remaining descendants; its legacy all-Z release rule is not used. See [full contract](../tools/ascend910b/FILE_BOUNDARY.md).

`inspect({preparationId,packageDigest,environmentDigest})` on the preparation executor
reads the same hashed private directory as `execute`. It returns the original
binding, a terminal process status (`completed`, `failed`, or `cancelled`), and
`resourceRelease.evidenceRef` plus `receiptDigest` only when the durable claim
and original close receipt agree. Binding, owner, worker/supervisor PID, platform,
close timestamp, process-group identity and release must match; Windows additionally
requires the same named Job and its bound zero-member terminal proof. Missing,
unreadable or foreign evidence returns `unknown` and unconfirmed release. An
explicit no-target receipt is valid only for a claim with no created process.
Inspection does not spawn, signal, write metadata, clear reservations or turn a
process exit into build/correctness admission; explicit store recovery owns any
later reconciliation. It never infers release from current PID absence or returns
raw worker output. `node --test tests/preparation-supervisor-inspection-test.mjs`
checks these read-only positive/negative protocols with labelled CPU fixtures.


## C500 diagnostic release veto

For the dedicated `local-metax-c500` backend, a tracer/profiler result with
`code=METAX_DIAGNOSTIC_RELEASE_UNCONFIRMED` or
`artifacts.resourceRelease.confirmed=false` keeps the task quarantined with
`resourceRelease.confirmed=false`. This negative veto is checked before ordinary
completion, failure and cancellation settlement. The original formal benchmark
rows and diagnostic result remain in `task.result`; the typed diagnostic error
and its blocked tool identities are retained. Repeated refresh and cancellation
cannot clear this uncertainty merely because the outer supervisor reports its
process group gone. It requires explicit reconciliation of original diagnostic
ownership; this change introduces no automatic force-release operation.

The original cancellation deadline includes metadata persistence. If those writes
consume the wait allowance before the first refresh, the final locked quarantine
write still retains an already committed diagnostic veto. For a direct cancellation
before refresh, that same write may read an existing result only after its original
claim/exit owner and optional execution boundary match, and only to retain this
negative release evidence. It does not poll, start qualification, renew the deadline
or accept a late positive receipt as release. Missing/foreign/boundary-mismatched
receipts keep ordinary cancellation unconfirmed.

Positive diagnostic metadata never authorizes release: the original matching
supervisor receipt and boundary identity remain mandatory. Other backends retain
their previous behavior. The existing serialized queue consequently retains this
occupied task and cannot submit the next task.

`node tests/metax-c500/diagnostic-release-test.mjs` verifies the actual local service
refresh/cancel and queue paths using labelled CPU receipt fixtures, including
formal row retention, repeated refresh, foreign/absent/unconfirmed supervisor
receipts, and other-backend compatibility. It starts no hardware, model or tool.

The lightweight C500 coordinator can report the same typed release failure at
`result.error.code` when its formal execution child has unknown termination.
This top-level negative signal also keeps the task quarantined before the normal
failed/cancelled settlement, with `error.phase=execution` and
`details.stage=formal-execution`. The complete original result and any formal
rows remain retained. Neither an outer group-exit receipt nor a cancellation
changes it to successful release or a correctness verdict.


Preparation execution optionally accepts `capturePreparationObservation=true`.
On POSIX, only that preparation launches its structured argv with a private fd3
pipe and host-provided original binding. The supervisor seals at most the first
newline-delimited 32 KiB JSON frame in its own terminal receipt. Invalid/oversized
first frames and later frames cannot replace it. Its optional returned
`preparationObservation` requires a matching successful original exit/release and
claimedAt <= spawnedAt <= observedAt <= completedAt <= the original deadline.
The owner identity and original release receipt digest accompany that frame.
Final stdout is never read as observation authority. This channel changes no
release proof, cancellation behavior or graded result. Windows Job execution has
no fd3 transport and omits the witness, retaining ordinary environment probing.

Independent analysis uses the same owned task/supervisor and queue port, with
`purpose:analysis`. Only the MetaX adapter currently implements this execution
mode; other adapters return `ANALYSIS_BACKEND_UNSUPPORTED` before execution.
Completed analysis must carry its original source binding, `analysisOnly:true`,
`publishable:false`, `correctness.status:not_run` and an empty benchmark list.
Typed analysis failures retain their actual diagnostic code and partial reports;
they do not enter the graded correctness/environment reclassification path.
Unconfirmed preflight/tool ownership retains the same quarantine barrier.

## Explicit cancellation closure recovery

`createLocalC500ServiceClient` accepts a trusted optional `verifyCancellationRecovery`
port. With no port the original submit, refresh, cancel and quarantine semantics
are unchanged. The port is used only by cancel for an already cancelled task with
unconfirmed release. It cannot be selected by a task payload or HTTP body.

`createLocalC500CancellationRecoveryVerifier({file,sha256,root,inspectProcesses})`
is a read-only host-evidence verifier. Both configuration fields are required;
missing or conflicting evidence rejects without changing native artifacts.
`root` defaults to this module's application root. It can be explicitly bound by
a trusted offline maintenance importer; `inspectProcesses` defaults to a complete,
stable Linux `/proc` census. The injectable census port exists for CPU contract
tests and is not installed by the Product Runtime. References use canonical
absolute ordinary-file paths and exact bytes/SHA256. The input schema is
`operator-studio.local-c500-cancellation-recovery-input/v1`; its 18 role descriptors
are task, claim, exit, executionConfig, cancel, ownedQueue, summary, startup,
ownerInput, ownerResult, config, manifest, sourceFreeze, sshReceipt, extraction,
index, bootAnchor and census. `payloadSha256` hashes the Node `JSON.stringify`
bytes of the original native `submissionPayload`, which must exactly equal the
original queue payload; prepared payload additions cannot replace that identity.
The original task reference must be an immutable archived copy, not live task.json.

The verifier checks the complete original owned-parent release receipt and every
original PID/start-tick identity, the native owner/claim/exit/config/cancel chain,
source/run/archive/extraction bindings and original deadline. A prior boot anchor
and both a selected stable census and a freshly collected complete kernel census
must match; old identities and the native PGID/SID must be absent. Permission,
missing-field, unknown, reused-group or incomplete-census cases reject. An old
snapshot, process-health response or absent three selected PIDs is insufficient.
Formal/diagnostic release failures and existing result/measurement execution
sidecars cannot use this route. No probe, execution admission, TTL renewal, model
call, clock reset, measurement, grading or adoption is produced.

Only backend.cancel appends `execution-release-recovery.json` with exclusive
creation after successful verification and unchanged native bytes. It then closes
the same task as cancelled, preserving result=null, the original error and deadline.
The receipt binds the original quarantined task bytes and keeps
`originalPhysicalRelease=unconfirmed`; the original claim, exit (including
release=false), config and cancellation sidecars remain byte-exact. A conflicting
receipt rejects. A matching receipt can finish a crash gap after fresh verification;
terminal request idempotence prevents submit/advance/cancel from relaunching it.
Existing queue cancellation-intent/failure audit is retained even when this
verification rejects; rejected evidence writes no native recovery receipt or task.

An in-memory preparation reservation retains its original binding and owner token.
Barrier checks inspect that exact claim/exit/process group before clearing it.
A foreign owner, missing receipt or unknown release retains the barrier. Advance
and execute reconcile this barrier before treating the reservation as busy; the
inspection is read-only and cannot restart preparation or revise its deadline.
