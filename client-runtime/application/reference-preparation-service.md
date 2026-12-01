# Reference Preparation Service

`createReferencePreparationService({loadState,persistState,executeCommand,journal,
registry,now?,appendEvent?})` exposes `prepare(missionId,body)` and
`confirm(missionId,body)`. The default clock returns an ISO timestamp.

Prepare validates the explicit ordinary source choice and frozen identities,
retirement, released resources, unchanged testSpec and the shared never-started
paused-draft contract. It submits `prepare-semantic-reference` through the existing
command journal. Exact request repeats return the same run through ordinary
idempotency; they never restart the Provider. An already confirmed request may be
read again only while its complete confirmation remains valid. A reused request
identity with different contract identity is a conflict.

Confirm uses the same fresh/release assertions and pure result/receipt builder.
It records `baseline.semantic_reference_confirmed`, retains the original frozen
snapshot and persists once. Repeated confirmation is idempotent. It creates no
Agent or queue task, no Mission/round clock and no measured baseline evidence.
Loaded state is cloned before mutation, including when the injected load port
returns a shared object. Neither path uses the execution mutation guard.

Dependencies are public pure semantic/reference/cancellation contracts, shared
Run admission and injected persistence/journal/event ports. There are no concrete
storage, Agent, workspace or hardware imports. The enclosing Runtime writer lock
still serializes calls. CPU verification: `node tests/reference-preparation-test.mjs`.

Injected `guardExecutionStart(state,mission)` runs for each new iterate preparation
request after fresh-contract admission and before journal commands or Provider
effects. It checks effective execution configuration and the original target port.
Repeated receipts and generate-only preparation skip this guard. Revalidation and
reference confirmation never invoke it or silently change the Mission mode.

Optional `revalidateMaterializer({state,mission})` is a read-only artifact port.
`revalidate(missionId,{expectedRunId,expectedSemanticDigest,expectedSnapshotVersion,
expectedTestSpecDigest})` checks admission before reading files and persists the
validation outcome under the existing writer. It never executes a command or
Provider call. `preparation.revalidations` retains each previous error/status,
original completion time and artifact digest, plus the new outcome and explicit
`modelInvoked:false/providerStarted:false`. The original run, deadline, bytes,
clocks, semantic snapshot and confirmation remain unchanged. Both success and
artifact failure return committed state; failure is not converted into success.

`advance({state,allowStart=true})` is an internal effect-pass port. Only the exact
original `binding.continueOnReady:true` with continuation `pending` may start.
It waits for confirmed resource release and the ordinary scheduling ceiling,
persists `attempted` before any startup, then calls the injected shared Run entry
with the owning state. Success records `started` and its run/arming identity;
preparation or startup failure records `failed` with the original error. Neither
failed nor attempted work retries automatically, including after restart.
Explicit pause records `cancelled`; stopped/retired owners cannot start.
If the journal still has an uncommitted preparing/prepared effect, startup errors
propagate to its existing recovery path without another state save. The retained
attempted marker and exact original recovery version are preserved.

`startRun({state,missionId,goal})` and `readCurrentState()` are required only for
automatic continuation. The latter reads the newest committed owner view after
a startup error, preserving a command's committed diagnostic/run and journal
barrier instead of overwriting it with the pre-start snapshot. The enclosing
writer and Mission scope remain authoritative. No GET or projection invokes
this effect port. Revalidation remains file-only and never auto-resumes a
previously failed attempt; an explicit Run may reuse the verified original.
