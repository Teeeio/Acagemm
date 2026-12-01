# Agent Round Service Contract

Optional injected `assertTargetReady` runs before the canonical round budget
and all preparation/Agent effects. Nested admission uses `refresh:false` to reuse
only the existing bounded environment resolver; the outer explicit/new-round
entry refreshes it. Target failure does not reset clocks or candidate identity.

Automatic experience-read failures retain the bound status and emit
`generation.experience_read_failed` before propagating. Runtime Advance returns
that diagnosed failure for persistence and pauses further automatic work.

Automatic start freezes `generationOrigin` at the pre-generation checkpoint and
retains it plus preparation timestamps on the returned Agent, including when the
Provider returns another state object. Parent binding requires a same-Mission
checkpoint whose digest matches current best; otherwise ancestry remains unknown.
See [generation-origin.md](../generation-origin.md).

## Purpose / Responsibilities

Starts one iteration Agent round after preflight/recovery. It records the shared round budget before effects, collects prior verified observations, archives the latest round facts, freezes experience, restores fixture workspaces or records managed checkpoints, then delegates to the existing Agent runtime. No second workflow, HTTP, persistence or hardware execution.

## Public API / Inputs

`createAgentRoundService({...existingPorts,roundExperience,nowMs})` returns `{startRound}`. Existing reset/workspace/checkpoint/Agent/event/capability ports remain required. New required ports are `roundExperience.prepare/collect` and `nowMs:()=>number` in epoch milliseconds; no default effect implementation.

`startRound({state,mission,goal,workspace,runtimeMode})` returns the resulting state. mission must identify its project and active Mission. The canonical `ensureRoundBudgetStarted` owns roundId/start/deadline; this service never derives a second identity or renews same-round retry time.

## Outputs / Invariants

Order: capture continuation → ensure budget → collect old Benchmark → reset/archive latest facts → prepare context → verify budget/context → fixture workspace or managed checkpoint → verify budget → Agent start. Initial CPU generation has no completed prior round to archive; it retains prepare → fresh source verification → reset so source changes during retrieval cannot enter generation. Experience calls are capped at 3000 ms and remaining round time. A retrieval/verification/storage failure or expired budget prevents subsequent Agent dispatch; it is not an empty-context fallback.

`agentRuntime.startRun` receives existing parameters plus `{roundId,experienceContext,resumeThreadId,resumeSourceRunId}`. The public [session selector](../agent-session.md) selects the established same-Mission/runtime/Workspace session before reset. Every invocation still has a new run identity and current frozen context; reference fixtures and explicitly fresh-session experiments retain their fresh policy. A missing or conflicting established session propagates a typed error for the existing pause path, never silently starts a replacement session. The same validated experience object is stored in `state.iterationStats.roundExperience`; the returned state's iterationStats retains it and the admitted roundBudget. Runtime prompt formatting uses the public experience-contract formatter, owned outside this service.

Managed checkpoint history remains capped at five. Reference-fixture `handled:false` still uses startAgentRun and the existing mission.run_started event; it receives the same persisted context through state. This service does not promote fixture/CPU observations or change Gate/Profile semantics.

The reset step also produces the versioned archived-round facts snapshot in
`state.iterationStats.roundFacts` (see
[mission-project-state](../mission-project-state.md)). No new port or parameter is
involved: this service passes `state`/`mission` and preserves a deep copy of the
facts on the returned state's iterationStats. Ordinary continuation prepares
knowledge after this archival so its query sees the just-finished test, while
same-Round knowledge remains frozen under the existing experience contract. The Agent
Runtime projects the snapshot into `iterationContext` only when it is bound to the
active Mission and admitted Round. Facts are therefore available to the automatic
round exactly like the manual command path, and a Mission switch or newer Round
cannot deliver stale facts.

The same round `roundExperience.prepare` produces the selection-audit sidecar in
`state.iterationStats.roundExperienceSelection` (see
[round-experience-service](round-experience-service.md)). This service
deep-copies it immediately after prepare and returns it in the result
`iterationStats` alongside `roundBudget`, `roundExperience` and `roundFacts`, so a
runtime that returns a different state object cannot drop the sidecar. The
returned object and the caller's state never share a mutable selection reference;
the automatic path adds no second retrieval and no selection policy of its own.

## Dependencies / Side Effects

Budget, experience, generation-origin and public candidate-generation helpers are pure imports. Workspace, Agent, runtime events and experience effects are injected. Persistence and initial HTTP-run command replay remain composition-root/command-journal responsibilities.

## Error Contract

Missing ports are TypeError. Budget, context, experience, workspace and Agent errors propagate without silently retrying. An already-started external operation's uncertainty is handled by its owning port, not inferred as released here.

## Verification / Change Checklist / Limitations

Run `node tests/agent-round-service-test.mjs` and `node tests/round-experience-service-test.mjs`; all Agent/workspace effects are fakes. Update this contract, constructor callers and tests when ports/order change. The service does not persist a failed attempt itself, authorize projects, verify evidence receipts, or format provider prompts. Initial HTTP commands use the same budget/context through their existing journal path.

## Environment preflight ordering (2026-09-16)

When supplied, `roundExperience.preflightCollection` runs after the persisted
budget starts and before collect. It owns the bounded environment query. Both
round and Mission time are rechecked after preflight and before subsequent Agent
or workspace effects; collection/retrieval caps include remaining Mission time.
The optional port preserves legacy injected callers. Failure prevents collect,
reset, checkpoint and Agent launch. No same-round retry renews a clock.

## Same-round candidate metadata repair

`startRound` optionally accepts `metadataRepair`, otherwise reads
`state.agent.candidateValidation.metadataRepair`. The public
`metadataRepairMatchesContext` helper must match its full source/catalog DTO,
active Mission, active Round and current planning context. A supplied mismatch
raises `CANDIDATE_METADATA_REPAIR_CONTEXT_MISMATCH` (409, retryable=false) before
any device, experience, reset or Agent effect; it does not become ordinary generation.
Only that bound repair skips `assertTargetReady`. The original round and Mission
budget checks still run, with no new deadline or attempt allowance.

Before reset, the service clones the repair, original generationOrigin and
checkpoint history. It reuses the existing checkpoint without creating a new
`agent-run-baseline` containing the candidate Diff, and skips fixture workspace
reset. Checkpoints survive a runtime that returns a replacement state. The same
frozen `roundExperience` is validated and reused with its selection sidecar;
experience preflight/collect/prepare are not repeated. Missing or foreign frozen
experience blocks launch. Original attempt counters remain on the returned state.
`agentRuntime.startRun` receives the cloned `metadataRepair`; its owner enforces
read-only execution and exact Diff/sourceSet equality before launch and after the
result. This service neither creates an iterationPlan nor validates source bytes
through a second filesystem workflow. With no repair, the existing path is unchanged.

Internal `candidateGenerationOnly:true` requires the same resolved/collected
round predicate as Round Preflight. It skips repeated target qualification and
old-result preflight/collection; it still prepares and validates fresh new-round
experience, checks original budgets, recovers/checkpoints the workspace and starts
the existing Agent. The scheduling flag is not passed to `agentRuntime.startRun`.
Pending or failed collection refuses with
`CANDIDATE_GENERATION_COLLECTION_REQUIRED`; unknown effects still propagate.

`startRound` also accepts an optional host `agentBudgetMs`. Before new round
allocation and at the final Provider boundary it applies the shared
[generation start estimate](../generation-preparation.md), with the actual
runtime mode and this invocation's preparation start. It passes that host
timestamp to Agent Runtime for the last authoritative check. Metadata recovery
keeps its original independent budget/deadline rules. A budget rejection cannot
reset clocks, decrement retries or claim a released Provider was started.


`referenceStart` is an optional host-only restoration receipt from Round Recovery.
It is passed unchanged to the existing Runtime start after the new agent-run-baseline
checkpoint. Runtime captures actual source and checks that the verified reference
patch still matches before projecting its identity into planningContext. No field
grants acceptance or changes the existing currentBest policy.

## Bound first generation

Optional `assertCpuGenerationReady({state,mission})` extends the internal CPU
option to a verified baseline-first generation, in addition to collected rounds.
For that first generation the shared guard runs at entry and again after
experience retrieval, before reset can erase the initial state. This catches
source/owner/clock changes during preparation. The existing budget estimate,
experience context validation, checkpoint, generation origin and final Agent
Runtime dispatch checks remain. No missing-port caller gains initial CPU
permission; no historical environment refreshes current qualification.
