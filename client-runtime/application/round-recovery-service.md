# Round Recovery Service Contract

Validates restoration of a rejected iteration checkpoint before a new Agent round. It returns recovery metadata or `null`; mismatched workspace digests raise `ROUND_ROLLBACK_WORKSPACE_DIRTY`. Runtime and workspace operations are injected, with no HTTP or persistence access.

The returned shape and its recovery criteria are unchanged. Archived round facts
read rollback truth from the persisted `workflowRecovery.lastRecovery` and the
checkpoint matched by `lastRecovery.checkpointId` (`stableDigest` included), rather than extending this service's
return value, so a caller cannot mistake checkpoint metadata for a performed
rollback.


`restoreRejectedRound` also accepts `mission` and `metadataRepair`, with active
state fallbacks. A repair must pass the public `metadataRepairMatchesContext`
helper for the active Mission, active Round, original planning context and full
source/catalog DTO. It then returns `null` without restoring a checkpoint or
capturing a replacement Diff: the source candidate remains available for
read-only metadata recovery. Runtime owns exact source/Diff rechecks before and
after that recovery. No rollback record is manufactured. A supplied mismatch
raises `CANDIDATE_METADATA_REPAIR_CONTEXT_MISMATCH` (409, retryable=false) before
workspace effects. Without a repair, rejected-round restoration is unchanged.

## Verified historical reference start

`restoreReferenceStart({state,mission,workspace,runtimeMode,metadataRepair?})` runs after ordinary rejected-round rollback and before the next existing `agent-run-baseline` checkpoint. It uses the public pure `selectReferenceCandidateStart`; unmanaged/metadata-repair paths return null, and unavailable/existing-best results have no source effects. Selected recovery requires the active unpaused Mission, no pending validation and released execution resources.

Optional injected ports are `createWorkspaceCheckpoint`, `readPendingCandidate`, `verifyPendingCandidateWorkspace`, and `replaceWorkspaceDiff`. They are required only for a selected recovery. The service reads the existing immutable Mission bundle, binds its full Diff and identity, creates a `reference-start-protection` checkpoint, replaces the current cumulative Diff, and calls the store's full-file verification. Only then it returns `verified:true`, the selection, protection checkpoint id, `startingDigest`, `sourceFiles` and verification receipt. `restored` denotes whether replacement changed files; an already matching source is still verified.

A replacement or verification failure restores the protection checkpoint, rebuilds intent-to-add for restored additions, checks the original full Diff and HEAD, and throws `REFERENCE_START_RESTORE_FAILED` with `restoredOriginal:true`. Failed recovery throws `REFERENCE_START_ROLLBACK_FAILED` and preserves both causes/checkpoint identity. Neither failure starts a provider or falls back silently. Read/checkpoint identity failures occur before replacement. The service does not mutate state, select budgets, update currentBest/Gate, or read backend task directories. The caller persists successful reference-start metadata and creates the ordinary next baseline checkpoint; it must keep the original budget/admission guards around these effects.

## Agent-directed iteration

`restoreReferenceStart` additionally accepts `parentBinding` for agent-directed Missions. Exact measured history and immutable source verification remain mandatory; a normal active frozen test does not own the editable Workspace. If no measured parent exists, an available first-generation parent checkpoint can be restored for independent initial exploration, with `verified:false` and no performance-parent claim. Unknown release or a still-running Workspace writer remains blocking.
