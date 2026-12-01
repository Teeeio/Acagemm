# Round Preflight Service Contract

Optional injected `assertTargetReady` runs before generation settlement and
workspace preflight. It reuses only the existing bounded environment resolver
(`refresh:false`). Generate-only does not require device qualification.

Combines generation-attempt settlement and runtime workspace preflight before starting an iteration round. Inputs are `{ state, goal, retryMode }`; output is `{ blocked, state, mission, preflight }`. It performs no persistence or HTTP work and delegates policy and preflight decisions to injected functions.


`prepare` also accepts optional `metadataRepair` and otherwise reads the Agent's
candidate-validation repair. The public `metadataRepairMatchesContext` helper
checks the complete source/catalog DTO against the active Mission, active Round
and current planning context. A bound same-round, read-only metadata repair skips
only `assertTargetReady`; the existing generation settlement and workspace
preflight still run. A supplied mismatch raises
`CANDIDATE_METADATA_REPAIR_CONTEXT_MISMATCH` (409, retryable=false), never a
fallback to ordinary generation. This port grants no new round, deadline, attempt
or hardware permission; the launch service still checks the original CPU budgets.

Internal automatic calls may pass `candidateGenerationOnly:true` after a resolved
evidence round has `experienceCollectionPending:false` and terminal collection
status (`recorded`, `mixed`, or `skipped`). Missing/pending/failed collection raises
`CANDIDATE_GENERATION_COLLECTION_REQUIRED` (409, retryable=false). The option
skips target qualification and asks runtime preflight to omit backend readiness;
workspace/source/Agent checks and generation settlement remain. It is not an HTTP
parameter and never authorizes hardware admission. The bound initial path below
is the only additional CPU case.

## Bound first generation

The internal CPU option also accepts an armed first generation when optional
`assertCpuGenerationReady({state,mission})` verifies its actual historical
baseline through Round Artifact Guard. The guard runs before settlement or
workspace/Agent preflight. No port still means collected evidence only; a bare
baseline-complete flag is insufficient. A failure never falls back to target
qualification. All ordinary source/workspace checks remain, and subsequent
package preparation/testing still requires its current device admission.
