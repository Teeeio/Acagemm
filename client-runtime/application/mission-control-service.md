# Mission Control Service Contract

Resource enumeration includes each immutable candidate-run test, deduplicated
by original task identity. Cancellation updates the matching candidate record
and any matching legacy singleton only. A newer Agent or another candidate's
benchmark is not overwritten. Terminal status alone does not release a slot:
the original owner must confirm physical release.

Coordinates explicit Agent-run cancellation, human feedback injection, and
stopping the active or explicitly identified Mission. Provider/process and queue internals are injected.

Human feedback shares `workflow-command-policy.assertGenerationOnlyAction`:
generation-only/pending Missions cannot use feedback as an implicit resume or
new-generation authorization. Stopping remains available and retains artifacts.

| Method | Input | Output | Stable errors |
|---|---|---|---|
| cancelRun(missionId, runId) | decoded IDs | persisted state and runtime result | AGENT_MISSION_MISMATCH |
| addHumanFeedback(body) | note with at least two trimmed characters | persisted state and feedback DTO | HUMAN_FEEDBACK_REQUIRED, MISSION_RESOURCE_RELEASE_PENDING |
| stopMission(missionId?) | optional nonempty exact Mission ID | full persisted state and target resourceRelease; 200 when released, 202 while unconfirmed | MISSION_NOT_FOUND, MISSION_ID_INVALID, MISSION_STOP_SCOPE_UNAVAILABLE |
| releaseResources(state, options) | loaded mutable state; optional reason | resourceRelease summary, state updated in memory | cancellation errors preserved per resource |

stopMission persists the paused/stopped intent before external cancellation,
then calls releaseResources and persists the result. A stopped Mission means no
further advancement is allowed; it does not assert that every worker has exited.

The optional injected `missionState` port provides `createMissionRuntimeView` and
`mergeMissionRuntimeView`; both are required for an explicit Mission ID. The
composition root calls this service inside the existing state writer lock. Every
scoped stop persists its durable intent and final cancellation result by merging
the isolated target view into the full state. Its response is the full state,
not a target-selected view. Active selection, other Missions' resource barriers
and runtime slots, and original Mission/round clocks remain unchanged. No
`selectMission`, resume, generation, test submission or release override occurs.
Invalid IDs and absent Missions fail before persistence or cancellation.
Without an ID the original active-Mission behavior remains compatible, including
instances constructed without runtime-view ports. The domain may derive the
Mission display status from remaining Agent state; stop truth is
`missionPaused=true`, `iterationStats.loopStatus='stopped'` and the recorded
resource-release result, not the display-status string alone.


releaseResources covers main Agent, Research, Baseline Materializer and queued/
running/cancel-pending Operator Tests. It does not load/persist state or change
missionPaused/loopStatus, so budget/error shutdown can reuse the same resource
enumeration without creating another workflow. Cancellation calls run concurrently
with a bounded per-port acknowledgement wait (cancellationTimeoutMs, default
5 seconds). Each Agent receives an isolated snapshot; late port completion cannot
change the returned state. Timeout is an unconfirmed barrier, never a false
cancelled outcome.

workflowRecovery.resourceRelease and per-role resourceRelease expose confirmed,
status, blocked/quarantined, reason, deadline, nextAction, resources with
kind/id, and stable error codes. `primaryFailure` records the upstream Agent
or Provider cause when one is known; `releaseFailure`/`error` records the
separate cancellation or process-release failure. A failure cancelling one
role does not prevent attempts for other roles.
For Operator Tests, cancellation must return the exact queue task ID, a terminal
status and explicit `resourceRelease.confirmed=true`. The matching terminal
receipt also updates the Benchmark lifecycle status (`completed` becomes
`complete`), completion time, result and failure fields. This handles completion
racing with stop without leaving `running` paired with confirmed release. It
does not evaluate a Gate, adopt a candidate or change an original clock. Missing
or different task identity, a nonterminal response, and absent/false release
proof remain unconfirmed; existing failure evidence is retained.
Unconfirmed cancellation prevents feedback from silently resuming the Mission;
explicit advancement or another cancellation can later establish release.
A repeated stop/release cannot erase an unresolved resource whose kind/id no
longer matches a current snapshot. Such resources (including legacy summaries
without ownership metadata) remain unconfirmed with
MISSION_RESOURCE_IDENTITY_UNAVAILABLE until their original owner is verified;
no stale PID or replacement run is treated as proof of release.
The application records canonical runtime/audit events through injected ports.
It does not implement process-tree killing, hardware execution or queue locking.

Verification:
`npm run test:mission-control-service`
`node tests/agent-cancellation-liveness-test.mjs`
`npm run test:smoke`
`npm run test:module-boundary`.

Mission stop also discovers that Mission's non-released independent analysis
records through the existing queue read port. Durable stop intent records their
test-resource IDs before cancellation. Confirmed/unknown releases join the ordinary
resource summary without overwriting Benchmark or candidate evidence. Analysis
owned by another Mission is untouched; no second resource tracker is created.
