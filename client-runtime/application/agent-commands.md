# createAgentCommands

An explicitly bound experience-read failure before checkpoint/Provider effects
returns a prepared diagnostic payload and no run ID. Apply pauses the Mission
and retains the read status, original clocks and event without resetting run
state or consuming feedback. Subsequent explicit preparation reuses its admitted
round deadline. See [generation-preparation](../generation-preparation.md).

A live managed Runtime's branded synchronous planning-context, prompt-render or budget-admission failure can also
produce a prepared diagnostic after preparation effects. The command passes its
original `startupCommandBinding` (command/effect, Mission/Project/round, semantic
digest, original source run and Mission start, Workspace) to `startRun`. Only
`inspectPreProviderStartupFailure` can recognize the original Error. Ordinary
code/providerStarted fields and old orphaned effects never qualify.

This path additionally requires a completed reference-start receipt, the complete
returned agent-run-baseline checkpoint matching the observed Workspace digest,
released resources and `agentRuntime.verifyStartupFailure` read-only approval
against the original state. Its content-addressed `startupSettlement` preserves
the observation, attempt, checkpoint and reference receipts. The failure records
`phase:agent-startup`, `effectsStarted:true`, `providerStarted:false`; no run ID is
created. Apply preserves the original Agent, oracle/spec, run history and Mission
clock, retains the checkpoint and frozen context/selection/facts, and pauses.
The existing failure payload retains the original error name and stack (at most
8192 JavaScript code units, with explicit `stackTruncated`), so transport rethrow
does not discard the original prompt source location. No extra log is created.
`validateApply` rechecks the exact settlement identity and current Workspace via
the same read-only Runtime port before both initial application and prepared
replay. A prepared payload can therefore use existing advance/reconciliation
without preparation, Provider, restoration or checkpoint effects. Missing proof,
source/identity drift or an unverifiable receipt fails closed. Existing pending
commands without this production-time prepared proof, owner/version conflicts
and all unknown effects retain the original journal barrier; no retroactive
settlement or new recovery API is introduced.

The validation context's actual journal `commandId/effectId` must match the
settlement; a rehashed payload cannot transplant a receipt into another command.
Its frozen `intent.roundBudget` must deeply equal the payload and failure budget,
including the original deadline. Read-only Runtime verification receives this
explicit budget during prepare and replay; a first-start persisted state need
not already contain the just-admitted round. No clock is allocated or renewed
by verification.
For a directed next generation, the original state may still hold the previous
generation's clock. Verification recomputes the admitted round with the existing
pure allocator at the frozen intent's original start, then requires exact budget
equality. It never allocates a replacement clock or accepts an arbitrary mismatch.
Diagnostic payloads omit `runId` while their result reports `runId:null`.
They are idempotently applied only while the identical failure remains paused.
After an explicit resume/repair, an ordinary same-goal request can prepare again
with the retained round clock; the old diagnostic is not mistaken for a started
Agent or an already completed repair request. A nullable Project remains null.

The frozen-feedback wrapper can pass internal `admittedContinuation:true` after
domain admission. It reuses `runs` plan/prepare/apply; no HTTP body sets this flag.
Optional `verifyBeforeEffects` runs after context preparation and before checkpoint
or provider effects, so feedback continuation rechecks source identity at startup.

For an admitted managed pending continuation with a retained measured best and a
non-adopted Gate result for a different candidate, the injected `restoreRejectedRound` runs after that
verification and frozen intent, before reference selection and the next baseline
checkpoint. It receives the original pre-reset feedback/checkpoint view. The
checkpoint must belong to this Mission and match the retained best's exact Diff;
the existing recovery port verifies the restored Diff, and Runtime still verifies
the complete measured-parent source identity before Provider dispatch. First runs
and ordinary automatic iteration keep their existing recovery order.
A current candidate retained as progress keeps its current source even when its
Gate result remains `reference`; it is not rolled back merely for missing the target.

The observed `roundRollback` prepared payload binds the original pending manifest,
candidate/source run, Workspace and restored checkpoint. Apply/replay record its
recovery event without restoring files again. Earlier frozen round facts retain
their original unknown/not-recorded rollback fields; this later receipt does not
rewrite them. A recovery failure or failure after restoration but before a prepared
run remains an unknown-effect journal barrier. In particular, the old prompt-error
settlement cannot grant a retry whose pending source no longer occupies the
Workspace. No new recovery API, source-verification exemption or budget is added.

Generation-only `runs.plan/prepare` enforce original resource ownership and
single-generation admission through `assertGenerationOnlyAction`. The journal
intent freezes `executionMode` and, for generate-only, `generationAdmission`
containing the validated frozen semantic snapshot and admitted Mission start
time. `prepare` uses that exact snapshot for the Agent, rejects mode/semantic
drift, and copies the admission into the payload. `apply` restores the snapshot,
unpaused admission and original Mission clock before applying the existing run
state; it never assigns a fresh clock on replay. Experience retrieval, round
budgets, workspace checkpoints and Provider effects retain their existing path.
No test verdict or baseline completion is produced here.

Application command handlers for `runs`, `research`, `materialize-baseline`.

`runs.prepare` selects the established conversation through the public
[session selector](../agent-session.md) before resetting the previous run. It
freezes `resumeThreadId/resumeSourceRunId` in the same journal intent as round
facts and knowledge, and passes those values to Runtime. Prepared payloads retain
both fields. A replay keeps explicit nulls and the original selection instead of
looking up a newer session; request-body resume IDs cannot select a conversation.
Ordinary same-Mission runs continue by default. Reference fixtures and explicitly
fresh-session experiments retain their existing policy. Missing or conflicting
established sessions fail before Provider effects; uncertain effects retain the
existing journal recovery barrier and never append the Prompt again automatically.

`runs.prepare` captures `generationOrigin` after checkpoint creation and before
Provider start. It is an observed effect result, persisted in the **prepared
payload**, not a second input intent after effects have begun. Prepared replay
retains the origin and preparation times without recomputation or another launch.
A crash before the prepared payload remains an unknown-effect recovery blocker;
this metadata does not relax that barrier. When an explicit previously frozen
origin is supplied, conflicting workspace/conditions fail before Provider start.
See [generation-origin.md](../generation-origin.md).

## Public API

The factory receives injected domain functions and effect ports and returns a command registry fragment. Dependencies: `addAuditEvent`, `agentRuntime`, `appendRuntimeEvent`, `artifactDirForMission`, `baselineDirForMission`, `buildRuntimePreflight`, `createWorkspaceCheckpoint`, `hashKey`, `isManagedWorkspaceRuntimeMode`, `isStrictZeroSourceMission`, `mkdir`, `path`, `researchDirForMission`, `resetMissionRunState`, `resetMissionWorkspace`, `selectResearchBaselineSource`, `selectResearchDirection`, `startAgentRun`, `now`. The clock is optional. Production also supplies roundExperience.prepare.
The initial runs plan freezes a complete-round deadline. Prepare retrieves the
frozen round experience before checkpoint/Agent effects and records both in the
journal intent. Prepared payload/apply retain these values; neither recovery nor
same-round retries can refresh the deadline or silently select newer experience
versions. Budget is rechecked before launching the Agent.
The same freeze applies to the archived-round facts snapshot
(`iterationStats.roundFacts`, see
[mission-project-state](../mission-project-state.md)): the first prepare captures
it after reset, records it in the journal intent, and returns it in the payload;
payload/apply and intent replay reuse the frozen snapshot instead of re-reading
facts that may already describe a newer round. A replay therefore receives the
same previous run/candidate/correctness/Gate/rollback/current-best facts even
while the containing state has advanced.
The per-round selection-audit sidecar
(`iterationStats.roundExperienceSelection`, see
[round-experience-service](round-experience-service.md)) is frozen with the same
discipline. The intent's field is deep-copied onto the clone before prepare, and
immediately after `roundExperience.prepare` the value is frozen again into one
local variable and written back to the clone, so a real prepare cannot leave a
context-derived selection paired with replay-frozen content. Journal intent,
prepared payload and the value seen by the Agent Provider are all deep copies of
that single frozen variable; an explicit `null` is preserved as `null` instead of
being refreshed. `apply` restores the payload value after reset, `null` included;
a missing field means an older intent/payload and keeps the compatibility
fallback to the current prepare product. Frozen contexts, budgets and facts keep
their existing guarantees.

Only explicit runs.plan may allocate a new monotonic budget identity after a
persisted completed budget and published/completed knowledge maintenance. This
manual new run does not require or modify legacy evidence/performance/retry
counters, and does not renew the total Mission budget. Active/expired rounds,
repair and pause/resume never gain time through this permission. Prepare/replay
has no new-round permission: it validates the raw frozen intent even while the
containing state still describes the previous published round. The new identity
selects new round experience; retries and replay keep that identity's context.

The fragment implements the [command journal protocol](../command-journal.md). External mutations in prepare pass through runEffect; apply changes only the supplied state. HTTP, persisted Mission state access and queue scheduling remain outside this module. Fixed Profile, evidence binding, Baseline oracle, retry limits and Gate requirements retain their existing semantics.

## Verification

`runs`, `research` and `materialize-baseline` declare `mission-runtime` journal
scope. The journal freezes the owner Mission and state version before effects;
prepared replay restores that owner's payload through injected runtime view/merge
ports without selecting it. Missing owners/ports and changed versions block
replay. No Provider recovery query is added: interrupted effects without a prepared
payload remain unknown and never start another Agent Run. Scope is factory-owned,
not request input; legacy active-Mission entries keep their original guard.
Prepared replay does not renew the Mission or round budget.

`node tests/multi-mission-command-recovery-test.mjs` checks prepared inactive-owner
replay and unknown-effect refusal with CPU Provider ports.

`npm run test:workflow-commands`, `npm run test:command-recovery`, `npm run test:journal`, and the release gates.

## Environment preflight (2026-09-16)

The runs command invokes optional `roundExperience.preflightCollection` on its
private state clone, after restoring the frozen intent budget and before collect.
The preflight is read-only and bounded by the existing round/Mission deadlines.
Failure prevents new intent recording, workspace effects and provider start.
Collect/prepare receive at most 3000 ms and remaining round/Mission time; budgets
are checked again before checkpoint and launch. Explicit budget-resume remains
the operation that can renew a Mission clock, not an ordinary start or replay.

Run planning checks [generation start feasibility](../generation-preparation.md)
before returning a new round intent. It first validates the old clock contract
on a clone, retaining original invalid/expired/completed-admission errors.
Prepare rechecks after frozen intent restoration and immediately before
`agentRuntime.startRun`, passing the current host `preparationStartedAt`.
An early budget refusal creates no Provider effect. A refusal after checkpoint
creation keeps the command journal's existing effect/unknown-recovery semantics;
`providerStarted:false` must never be interpreted as `effectsStarted:false`.


The optional injected `restoreReferenceStart` runs inside the existing command
effect journal before agent-run-baseline checkpoint creation. Already-admitted
manual preparation passes a local unpaused input view; it does not persist a pause
change or alter clocks. A verified restoration receipt goes to Runtime, where the
actual starting patch/source is reobserved. Unknown/failed effects retain journal
recovery behavior rather than silently starting from another source.

## Agent-directed iteration

Opt-in agent-directed Missions use the same `runs` journal command. Its intent freezes `parentBinding`, `generationSnapshot`, and a new per-generation round clock while prior candidate clocks stay in `candidateRuns`. The prepare path restores the qualified selected parent (or original initial checkpoint), skips recollecting the unrelated mutable current test slot, and preserves candidate records across reset. `generationStartRunIds` records actual started run identities. Target-device readiness is not a CPU generation prerequisite in this mode; resource-release barriers remain authoritative.
