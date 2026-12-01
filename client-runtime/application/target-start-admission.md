# Target Start Admission Contract

An explicit Mission's canonical implementation language reaches the trusted
qualifier. A prior Doctor cannot override it. Generate-only still skips startup
qualification; subsequent real package admission does not. The existing
`POST /api/runtime/target/preflight` accepts optional boolean `refresh` and
optional canonical `implementationLanguage`. Language selects a fixed probe;
it supplies no qualification. Aliases, unknown values, source, ready flags and
caller evidence are rejected. Omitted language keeps old caller behavior;
shared-runtime composition may derive the active Mission language. No endpoint
is added.

`createTargetStartAdmission({qualify?,now?,isResourceDeferred?})` returns the injected application port
`assertTargetReady({state,mission?,refresh=true,signal?})`. The composition root supplies
the existing exact-device environment resolver; absence of `qualify` preserves
legacy backend behavior. Generate-only skips this device port. It does not own
budgets, persistence, candidate projection or execution.

For an iterate Mission, confirmed resource release precedes qualification. A
fresh explicit/new-work admission refreshes the resolver before new budget or
Agent effects. Nested preparation uses `refresh:false` and only the resolver's
existing bounded cache. The port does not mutate state or renew old clocks.

The optional `isResourceDeferred(error)` port defaults to false. Production
binds the shared resource guard's in-process `isBusyError`. A recognized busy
Error is rethrown unchanged, with its original retryability, and is not marked
as a target-admission failure. It grants no qualification, state mutation or
work; the caller may wait and retry normal admission. Serialized codes or
caller-created lookalikes do not establish this identity.

Other failure retains the backend error, adds the bounded operator `nextAction`, marks
that exact Error in an in-process WeakSet and throws. Only
`isTargetAdmissionFailure(error)` can recognize the mark for Runtime Advance's
durable pause. A JSON code, role, phase or driver status cannot reproduce it.
State/task reads, saved configuration and terminal feedback settlement do not
invoke this port. Qualification is a target API initialization check, not an
operator correctness or performance test and never publishable evidence.


Qualification receives the earliest original Mission deadline and active/expired
round deadline, when present, plus the caller abort signal. Completed rounds do
not constrain a newly admitted round. The port only reads these clocks; it does
not start or renew them. `now` is an injectable clock for contract verification.

`createTargetQualificationService({qualify})` accepts only `{refresh?:boolean,implementationLanguage?:canonicalId}`
and delegates explicit Doctor checks to the composition-owned resolver. Empty
body uses its bounded current qualification; `refresh:true` forces a new probe.
The production Run and automatic Baseline entries use `refresh:false`, so an
unexpired Doctor observation is reused. Missing/expired observations still
require a real probe under the shared resource guard. Other explicit resume
entries retain their refresh policy. This creates no budget or operator verdict.
