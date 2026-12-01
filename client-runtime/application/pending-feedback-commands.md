# Pending Feedback Commands Contract

Preparation-only settlement records `{feedbackPayload,preparationOnly:true}`
with a null snapshot and bypasses queue result/verified-experience collection.
It still verifies the immutable candidate, current workspace and original
contract. Recovery applies the same payload with no preparation/test/generation.
Explicit continuation uses the existing Run command and clears only the stale
baseline benchmark view before candidate facts/archival; baseline evidence stays.

P4 optional annotation templates share original journal experience intent.
Recovery requires observation plus every expected annotation. Partial success is
not_started with recorded/absent progress; retry uses original canonical input.
Observation existence alone is insufficient. Old no-template plans stay unchanged.


A committed pre-effect read failure retains every pending slot and old test
round; it never appends a continued-run link. Explicit retry reuses the failed
preparation's admitted deadline through `runs.plan`. See
[generation-preparation](../generation-preparation.md).

`createPendingFeedbackCommands` supplies `settle-pending-candidate` and
`continue-pending-candidate`, each accepting only `manifestDigest` through the
Candidate Validation service. Results are committed feedback or a new generation
run. Injected ports: existing `runs` command, read-only queue lookup, immutable
store read/verification, trusted workspace resolution, read-only diff, clock and
the existing round-experience service's three Pending collection methods.

Settlement reads a committed queue result, verifies current sources and contract,
then prepares the shared domain settlement on a clone. It freezes the verified
experience plan and feedback payload in journal intent before writing an
observation through the existing experience service. Recovery only queries the
same evidence key; confirmed absence allows an identical retry, while a recorded
observation replays state without rewriting. Unknown/store errors block recovery.
`validateApply` rechecks files on replay; a previous read cannot authorize later
edits. No Agent/test starts or workspace file changes occur. File conflicts
preserve current edits, the original receipt and any already verified observation.
The apply function itself remains a deterministic state mutation without I/O.
It retains collection identity/counts under feedback and emits a durable event;
continuation preserves that receipt after the generic generate-only collection
skip. Legacy committed feedback without a collection remains unknown.

Continuation calls the existing Agent command's plan/prepare/apply. It checks
sources again before checkpoint/provider effects, freezes the admitted round and
prior facts in the original intent, and archives through `resetMissionRunState`.
Commit clears old pending slots, stores `lastPendingContinuation`, and appends the
durable previous-test/next-run link. Prepared recovery replays state only; unknown
provider effects retain the journal's fail-closed behavior.

`admittedContinuation` is internal context, never a body field. Ordinary Run and
Resume cannot restart frozen or previously started generation-only Missions.
Repeated HTTP continuation returns the original committed run receipt.

## P4 recovery result contract

The command's existing prepare records `{feedbackPayload,experiencePlan}` in
intent before writer effects. experiencePlan is exactly the public round service
plan, including optional templates without invented observation refs. Recover
calls public inspectPendingCollection with that same plan. Its outcomes map:

- `{status:'absent'}` -> `{status:'not_started'}`.
- `{status:'absent',progress}` -> `{status:'not_started',progress}`; progress has
  one existing observation ref and all expected annotation key/status/ref rows.
- `{status:'recorded',collection}` -> original `{status:'prepared',prepared}`
  settlement projection with that exact collection.
- Any unknown/error -> original unknown/blocking error path; never new writes.

The retry prepare reuses `intent.experiencePlan` rather than recomputing templates,
uses recordObservation's original key, then idempotently writes every original
annotation input. A completed observation plus missing suffix is never final
prepared/success. Existing validateApply rechecks workspace bytes after replay;
no legacy intent receives knowledgeFeedback during recovery.

## Frozen original Candidate after Gate rejection (P4 repair3)

The same verify helper already reads/validates the original immutable bundle and
workspace. Settlement prepare uses its internal optional originalCandidate return
to call preparePendingCollection({...settlementView,originalCandidate:
bundle.manifest.candidate}). It does not read the bundle twice. The Gate/settlement
clone can remove a hard-rejected active candidate before collection; this payload
comes from the independently verified original store, never Agent/HTTP body. No
Candidate is restored to candidateEvaluations, no Gate disposition or clock changes.
Existing verify callers still receive workspaceBinding. Recovery reuses saved
intent.experiencePlan and never re-derives annotations from the original candidate.

## Agent-directed iteration

Agent-directed settlement verifies the immutable bundle through the store rather than requiring the editable Workspace to still equal an older tested candidate. The exact candidate/round/source identity view feeds the same settlement and experience pipeline. Historical effects cannot change the current Agent, Workspace or round clock. `screened_out` skips verified experience and Gate adoption. Legacy settlement still rechecks current Workspace equality.
