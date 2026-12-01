# Execution package storage and admission adapter

A timely host-created candidate `preparationDiagnostic` is persisted with the
original full release proof in a rejected preparation. Identical package retries
return that original error before environment/preparation work. Reconciliation
can restore the same diagnostic from its adapter-owned failed claim; it never
rebuilds that failed candidate. Changed bytes/environment require a new package.
Late/quarantined outcomes remain outside this path and grant no admission.

An optional `build.implementationLanguage` uses the already content-bound build
object. The store forwards that exact language during assembly and every current
environment validation. A language requiring dynamic qualification is rejected
without its matching released proof; a PyTorch/default environment cannot stand
in for Triton. Changes in runtime/probe identity change the environment digest;
a fresh same-environment qualification keeps it stable. Old manifests lacking
this field retain their existing resolver options and identities.

`contentDigest` remains exported here as a compatibility alias only: it is the
same binding as the canonical pure function in
[execution-package-contract](execution-package-contract.md), which owns the
implementation. The store imports it for its own use and adds no wrapper or
duplicate algorithm.

createExecutionPackageStore accepts a private cache root, a trusted environment
registry and language adapters. assemble produces a canonical immutable manifest
and content-addressed blobs; validate rechecks all bytes, layers and the current
environment identity. File content supports UTF-8 and base64, without archive
extraction or any online dependency installation.

`assemble(materialInput, {deadline?})` optionally bounds both existing environment
inspection ports by the earlier of that original absolute deadline and the normal
inspection limit. Expiry starts no fresh qualification. The execution deadline
does not enter the material input or manifest identity; old one-argument calls
retain their existing inspection limit. `reconcilePreparation` also accepts this
optional absolute deadline and passes its minimum to the owning inspector.
The local shared Runtime preparer supplies one allowance before assembly and
retains it through prepare and reconciliation. Historical single-argument remote
assembly proxies do not thereby gain the same deadline-forwarding guarantee.

prepare requires an OS-enforced container/namespace/AppContainer/Windows Sandbox
environment. A plain host Python subprocess is explicitly unavailable. The MVP
also admits an explicitly registered `shared-host-gpu` environment when the
target is a GPU, `policy.allowSharedHostGpu=true`, and
`policy.packageBoundary=adapter-enforced`. This shared, non-isolated
development mode is never publishable evidence. The
trusted adapter must perform target build/load checks within its deadline and
return matching content identities plus resourceRelease.confirmed=true.
Admission records are stored outside the Mission Workspace and cannot be replaced
with caller validated flags. Submission and execution must call verifyAdmission.

Preparation intent precedes external work. Timeout aborts the adapter and retains
a durable quarantined claim; a restart cannot retry unknown preparation. A late
result is discarded and only explicit resource-release confirmation enables a new
preparation. Returning/rejecting a Promise is not proof of worker termination.

The store does not install runtimes, implement an OS sandbox or own the test
queue. Environment.resolve is responsible for inspecting actual locked runtime
and transitive dependency layers. An adapter supplied by untrusted task content
is forbidden. Tests use contract doubles and do not prove sandbox enforcement.

The cache root has one owning Runtime process; its short metadata transactions
serialize instances within that process, including Windows case aliases. It is
not a cross-process writer lock or a hostile concurrent-filesystem sandbox.
Admission TTL is a positive integer, default one hour and maximum one day.

`execution-package-import.mjs` is the application-facing ingestion adapter for
unpacked source directories and tar/tar.gz/zip archives (using the host `tar`
reader). It recursively collects
regular files (or reads archive members without extracting them), normalizes
portable POSIX paths, rejects symlinks/devices/hardlinks and requires explicit
candidate and independent acceptance entrypoints. All bytes are passed to
`assemble` as content-addressed data; no dependency is installed and no source
is executed during import. The caller must still provide the trusted
environment, adapter, Mission/Workspace/Candidate binding and frozen test spec,
then call `prepare` before submitting a test request.

Verification: node tests/execution-package-store-test.mjs

Adapter registration declares supported languages and exact version, plus
verifyPreparedArtifact for real immutable build/runtime output revalidation.
Read-only environment/artifact inspections are bounded and receive AbortSignal.
reconcilePreparation uses authoritative adapter.inspectPreparation; unknown or
malformed resource state stays quarantined. Every late/recovery write compares
preparationId before mutation. Admission verification also checks the current
ready preparation record, so superseded or discarded admission IDs cannot run.

The distinct `shared-host-accelerator` development policy requires trusted
`allowSharedHostAccelerator=true`, `publishable=false`, enforced=false and
adapter-enforced package boundaries, and only matches the exact C500/910B
registered environment/target pairs. It never admits another target or CPU.

prepare(packageDigest, {timeoutMs, deadline?}) preserves an optional original absolute execution deadline. Validation consumes that same budget; no claim or adapter effect starts after it expires. The default 30-second preparation limit and 120-second maximum remain unchanged.

The abort timer uses only the remaining time after validation/claim writes. The adapter entry rechecks the same deadline; expiry before any adapter call records a known not-started release, while expiry after entry keeps the existing quarantine until an authoritative release receipt.


Reconciliation passes the original validated manifest `environmentDigest` with
the package/preparation identities to the owning adapter. The trusted owner may
corroborate an old unknown claim using its original bound terminal receipt. Only
confirmed release changes the old preparation to rejected, never ready.


An optional trusted environment registry may expose
`capturePreparationObservationContext(binding)` and
`acceptPreparedObservation(token, verifiedWitness)`. After writing preparation
intent, the store keeps the opaque context locally and sends the adapter only an
opt-in boolean `capturePreparationObservation`. For a released ready result it
first verifies the prepared artifact, then passes that verifier's bound
`preparationObservation` to the environment port, then runs the existing complete
`validate` before issuing admission. A cache observation never bypasses content,
manifest, environment, boundary, original-deadline or `verifyAdmission` checks.
Rejected/missing observations leave the ordinary validation/probe path in place.

`inspectSource(packageDigest)` rechecks manifest, layers, blob bytes and frozen
test specification without resolving the device environment or running an adapter.
It returns `{manifest,testSpec}` for CPU-only analysis submission while another
Mission owns the shared resource. `validate` reuses it before the existing current
environment resolution. This is not admission: dispatch still uses
`verifyAdmission` to reject expiry, environment drift or changed prepared output.


## Recorded execution inspection

New admissions include `environmentSnapshot`, the complete trusted environment
used to validate and prepare the package, inside the admission content digest.
It is copied from the validated resolver result, never reconstructed from worker
`result.environment`. Existing admissions are not migrated.

`verifyRecordedExecution({task})` is a read-only, trusted composition port for
historical development evidence. The caller must supply the durable Task from
the shared queue reader, not an Agent DTO. It requires a released completed or
failed candidate Task with no live dispatch/cancel claim, backend identity,
original `executionStartedAt` and `completedAt`. It rechecks the immutable
manifest, all source/spec blobs, original payload and result/evidence bindings,
the SHA-protected admission and its full original environment, and the same
released ready preparation and adapter-verified artifact. Declared entrypoint
and dependency text and measured source/backend identities must match. The
original matrix testSpec must equal the frozen package testSpec. When the trusted
snapshot contains `observed`, every declared original observation field must
equal the result targetProbe; raw extra observations are not synthesized or used
as a replacement snapshot.

Admission `issuedAt` must precede the original execution start; the existing pure
admission rules are applied at that start with the original deadline and limits.
Missing/unknown clocks, expired-at-execution admission, missing snapshot,
superseded preparation or changed bytes reject. Old admissions without a full
snapshot return `PACKAGE_RECORDED_ENVIRONMENT_UNAVAILABLE`; no current device
probe or inferred snapshot is a fallback. Inspections retain their bounded CPU /
artifact deadline but create no execution window, admission or persistent write.

This port neither calls `validate` / `verifyAdmission` nor resolves the current
environment. It grants no current target readiness, Gate, publication or new
execution permission. Current device/runtime/Python/compiler changes remain
subject to the unchanged current-environment and TTL checks in `prepare` and
`verifyAdmission`; historical proof cannot authorize submit.

## Expected identity for supervised preparation

An adapter instance may declare `preparationEnvironmentObservationVersion: 1`.
This trusted capability is separate from its immutable manifest identity. Together
with registry `readPreparationEnvironment(id,{signal,deadline,forPreparation})`, capture and accept
ports, it allows assembly to bind an existing expected environment without claiming
current readiness. Caller fields and historical Mission/admission snapshots cannot
supply this capability or identity. Missing capabilities/expected identity retain
ordinary current resolution; public `validate` and `verifyAdmission` remain current
environment checks.

Preparation still rehashes every source/layer/spec blob, matches the manifest target
and environment, and preserves the admitted boundary policy and original deadline.
Before preparation intent and again before the adapter effect, the store reads
that identity with `forPreparation: true`. The resolver reuses its existing shared
`beforeProbe` guard and preserves the original busy error for runtime deferral.
Deadline/abort and source/configuration identity must still match across this
asynchronous guard. Ordinary CPU assembly does not request the guard. This is
not a durable resource claim; later competing work remains governed by the
unchanged supervisor and unknown-release quarantine. The existing opaque context
is captured after preparation intent. A missing context falls back
to current resolution only before the worker; a context invalidated during work
cannot authorize admission. The capable adapter receives the internal
`requirePreparationObservation: true` alongside the existing environment and
capture flag, and must compare its full actual probe with that expected observation
before either frozen entry is imported.

This path requires a reverified artifact and its original fresh, bound, released
supervisor observation. Missing, conflicting, stale or late evidence throws
`PACKAGE_PREPARATION_OBSERVATION_INVALID`; it cannot be repaired with the old
identity or a post-failure probe. Existing unknown-release quarantine is retained.
Only successful observation acceptance precedes full current source/environment
validation and normal admission creation. Pre-effect fallback and final validation
are capped by the same absolute preparation deadline. The legacy optional-observation
path keeps its existing fallback, and every later submission/execution still uses
unchanged `verifyAdmission` rules. No new queue, persistent identity cache or worker
service is created.

## Released reference diagnostic admission

`prepareReferenceAnalysis({request,sourceTask})` is an internal trusted port;
sourceTask comes from the durable shared queue. It returns exactly
`{admissionId,preparedArtifactDigest,deadline,timeoutSeconds}`. The source must
be a completed, released baseline with original execution timestamps, full
result/measurement identities and frozen package, oracle and test specification.
Its old admission must have been valid at the actual execution start; the same
original ready preparation and immutable prepared output must still exist.
The port does not call prepare, build/load or create a device task.

The store writes a new diagnostics-only admission and a content-addressed source
snapshot. A source+mode claim preserves the first deadline before read-only
environment inspection, including after failure or restart. Repeated requests
must retain the complete content and can only receive the original allowance.
The old admission, preparation and Task are never modified or renewed. Expired
ordinary admissions still fail; public verifyRecordedExecution remains limited
to its existing candidate evidence contract.

Every diagnostic dispatch rechecks the protected source and old preparation,
current environment and original prepared artifact. A capable trusted adapter
may prove its exact released-reference observer transition; otherwise the full
original environment digest must match. The C500 port permits only the observed
repository runner digest to change, with fixed engine, device, libraries and all
other fields identical. The new admission stores both environment snapshots and
runner identities. verifyAdmission returns `environment` for the original
artifact and `diagnosticEnvironment` for the actual observer; this is not a new
build/load claim. Composition must bind the latter to the actual analysis
execution. No graded evidence or Mission clock is produced by this port.

Automatic Benchmark preparation passes retryReleasedFailure=false. Once the exact
package's original technical preparation has failed and its owner has confirmed
release, this returns PACKAGE_PREPARATION_REJECTED without spawning a new attempt.
A prelaunch OPERATOR_TEST_QUEUE_BUSY remains a deferral. Candidate compile
diagnostics retain their existing advisory settlement. Other callers keep the
explicit/default retry API. Late timeout completion and reconciliation preserve
the original error, preparation identity and deadline, adding release evidence
without granting late admission or overwriting reconciledAt.
