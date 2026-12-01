# createCandidateCommands

## Generate-only freeze port

Optional constructor port `freezePendingCandidate({state,mission,candidate,workspace,diff})`
is required when applying a generate-only candidate. `workspace` is the real
absolute managed workspace path and `diff` the complete `captureDiff` result.
The port owns immutable byte storage; it must return a durable DTO:

```text
{ schemaVersion:'operator-studio.pending-candidate/v1', status:'awaiting_backend',
  missionId, candidateId, sourceRunId, roundId, patchDigest, manifestDigest,
  artifactPath, createdAt, files:[{path,digest,size}],
  baselineDigest, semanticDigest, testSpecDigest }
```

Admission requires the original release barrier to clear, the generating Agent
to be completed/awaiting_action with explicit confirmed release, no other active
Mission resources, and the captured diff to match the admitted candidate/run.
Missing port returns `PENDING_CANDIDATE_FREEZER_UNAVAILABLE` before effects;
identity/digest/DTO failures return `PENDING_CANDIDATE_BINDING_INVALID` (409).
The freezer runs inside `runEffect`, with its DTO copied into the prepared
journal payload. A failed effect remains subject to normal journal recovery,
not automatic rollback or repeated freezing.

`apply` copies the DTO into `iterationStats.pendingValidation`, pauses the Mission,
sets loop `blocked/awaiting_backend`, and marks only the Agent generation as
`completed` with no next action. The Mission remains blocked and untested.
`isApplied` requires the persisted pending DTO and pause, not merely an applied
patch. A prepared replay uses the saved DTO without calling the freezer.
Candidate sourceRunId comes from the frozen payload (legacy payloads may use
their saved candidate identity), never the current Agent during replay.
No baseline, Gate, test result, current best or budget is synthesized.

Ordinary test-plan labels use the Mission/testMatrix environments and correctness
case count. This module does not own reconnecting a backend or admitting a later
test of the stored candidate.

Application command handlers for `apply-patch`, `rollback-stage`.

## Public API

The factory receives injected domain functions and effect ports and returns a command registry fragment. Dependencies: `addAuditEvent`, `agentRuntime`, `appendRuntimeEvent`, `applyCandidatePatch`, `artifactDirForMission`, `createDecisionReviewState`, `createWorkspaceCheckpoint`, `ensureMissionWorkspace`, `isManagedWorkspaceRuntimeMode`, `mkdir`, `path`, `restoreWorkspaceCheckpoint`, `rootDir`, `workspaceManager`, `writeFile`, `now`. The clock is optional.

The fragment implements the [command journal protocol](../command-journal.md). External mutations in prepare pass through runEffect; apply changes only the supplied state. HTTP, persisted Mission state access and queue scheduling remain outside this module. Fixed Profile, evidence binding, Baseline oracle, retry limits and Gate requirements retain their existing semantics.

`PatchPolicyCheckError` is the exported admission error type, emitted only before
`runEffect`. Its HTTP fields remain `status=409`, `code=PATCH_POLICY_CHECK_FAILED`
and `details=policyChecks`. Automatic candidate orchestration consumes this type;
an arbitrary error carrying the same string code is not an effect-free outcome.

## Verification

`apply-patch` declares `mission-runtime` journal scope. The journal freezes the
owner Mission and state version before effects. Prepared replay restores that
owner through injected runtime view/merge ports without changing UI selection.
Missing owners/ports and changed versions block replay. Unknown effects without a
prepared payload remain blocked; scope never authorizes another patch/freezer
call. Scope is factory-owned, not request input. Legacy active-Mission entries and
`rollback-stage` retain their old guard. Original Mission/round clocks are retained.

`node tests/multi-mission-command-recovery-test.mjs` checks inactive-owner replay,
failed saves, identity/version guards and unknown effects with CPU ports.

`npm run test:workflow-commands`, `npm run test:command-recovery`, `npm run test:journal`, and the release gates.

## Exact retained source reuse

The same entry also admits `from:'project-import'` with exactly
`sourceProjectId,importedHead,snapshotDigest,sourceDigest`. Injected
`readProjectImport(state,selector)` resolves the current Project's immutable
captured import. HTTP supplies no source bytes, paths, oracle override or Agent.
The full declared source closure, independent oracle, semantic/test contracts,
Workspace and own raw baseline are checked before preparation and replay.
The target remains fresh/paused with its own finite original clock. The new
origin has no old Mission/candidate/run/round/verdict; journal identity includes
Project, imported commit, snapshot digest and source digest. Existing sources,
queue, budgets and Gate retain their contracts.

`import-source-candidate` uses the same Mission-scoped journal. Its injected
`verifySourceReuse` resolves the exact retained source reference and validates the
new paused target, immutable source/spec/oracle, own raw released baseline and
complete existing Workspace before preparation and prepared apply. It has no
filesystem effect, Agent start, pending-generation DTO or round allocation.
The host records `sourceOrigin.kind=reference-reuse`, `digestKind=source-content`
and exact source bytes identity. A clean actual Workspace diff stays clean;
it is never relabeled as the historical Agent patch.

Exported `verifyReferenceReuse` consumes read-only `readBestCandidate`, optional
`readFrozenCandidate(state,sourceMissionId,manifestDigest)`, `readTask`
and `observeWorkspace(missionId,document,state)` ports. The latter must use the
existing Mission Workspace path and read-only capture, never ensure/init/recover.
Raw baseline source, semantic binding, full matrix, execution-package receipt
when present, and its ordinary `buildBaselineEvidence` JSON projection must agree.

The exact selector accepts `from:'current-best'` or `from:'frozen-candidate'`,
with the same required `sourceMissionId` and `manifestDigest`. The new branch
uses only its host frozen-source reader and pure reusable-source contract;
absence of that reader fails closed. Its original terminal/released source
receipt supplies lineage, never a historical Gate, correctness or performance
verdict. Source run identity remains in `sourceOrigin`; the target candidate
keeps null Agent provenance. Current-best qualification is unchanged. Neither
branch copies source clocks, verdicts or evidence into the new target.
The returned document schema must match the selected mode exactly; frozen-source
journal keys append `:frozen-candidate`, while current-best keys remain unchanged.

All fresh admissions/submissions require the target's original live deadline.
After expiry only an already recorded submission can be inspected: the original
queue task must be terminal and explicitly released, match the complete journaled
request hash, Mission/run/candidate and unchanged target clock, and have been
submitted before that clock expired. Source and Workspace are still read-only
rechecked. This path only permits prepared state projection; it grants no time,
submission, retry, advance or new execution. Missing/foreign/active/unknown tasks
remain blocked. The source's old clocks and decisions are provenance, not budgets.

`node tests/automatic-best-candidate-test.mjs` is an additional nearest CPU
combination check, separate from the existing release-gate list.

Opt-in agent-directed freezing permits an independently owned immutable test to remain active after the generating Agent is released. Cancel-requested or unknown release still blocks. Freeze journal identity includes sourceRunId, and recovery detects an already captured manifest independently of the newer active Workspace. Candidate patch/manifest sidecars use a per-manifest directory; legacy paths remain unchanged.
