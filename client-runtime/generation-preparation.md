# Generation preparation diagnostics

## Closed pre-Provider startup failure

`markPreProviderStartupFailure(error, observation)` marks the original Error in a
process-local WeakMap only at Runtime's synchronous planning-context or prompt-render boundary, before
prompt audit or Provider invocation. Missing command/effect/Mission/round/Workspace,
source observation or original-clock identity grants no mark.
`inspectPreProviderStartupFailure(error, expected)` returns a deep copy only for
that Error and every exact expected binding; copied JSON and error-code or
`providerStarted:false` claims return null.

An Agent command can turn that marked failure into its ordinary prepared diagnostic
only after it has complete returned preparation receipts, a matching checkpoint,
released resources and a read-only Runtime source verification. The failure has
`phase:agent-startup`, `effectsStarted:true`, `providerStarted:false` and a digested
`operator-studio.agent-startup-failure-settlement/v1`. These describe completed
local preparation and a failed startup, never a successful generation or a claim
that the whole command did not start. The payload retains original command/effect,
Workspace, source and budget bindings and the original error.

The existing journal/advance prepared replay verifies the source again, pauses the
Mission and retains the diagnostic without restoring/checkpointing/starting again.
`generationPreparationFailureFor` recognizes only a bound settlement and its original
admitted round; `throwPreparationFailure` reports the actual effectsStarted flag.
This is not the fresh-draft read retry allowance.

Unprepared historical commands have no such original mark or durable payload.
Logs, an empty Agent run ID, later matching files or a new approval cannot manufacture
the missing receipt. They retain the ordinary unknown-effect, owner and state-version
barriers. No new public API, service, queue or clock is introduced.

`generation-preparation.mjs` is a pure shared contract. It validates a persisted
`iterationStats.generationPreparationFailure` against its Mission, Project,
source run, semantic digest, feedback manifest and original Mission clock.
`isDraftPreparationRetry` identifies only a failed first draft read with no run
or feedback. It grants no budget, resource, semantic or workspace exemption.
`throwPreparationFailure` converts a committed command diagnostic into the
original application error after persistence, keeping HTTP formatting outside.

The Agent command catches only an explicitly bound `roundExperienceStatus`
read failure before checkpoint/Provider effects. It returns a prepared diagnostic
payload and no run ID. Journal apply pauses the Mission, retains the failure and
read status, and emits `generation.preparation_failed`. Journal recovery replays
that payload without querying a repaired store or starting work. Ordinary
unknown-effect recovery and admission failures keep their existing behavior.

The next round's admitted budget stays inside the diagnostic while existing
pending feedback, test receipts, facts, counters and their completed round stay
unchanged. Explicit retry uses the same admitted deadline and Mission clock.
After a successful start the active diagnostic is cleared; its runtime event
remains in durable history. A read failure is not a model execution or test result.

TUI imports only these pure identity predicates. It shows bound next-round read
failure even while the old test's round remains active in the saved view, and
sends an explicit draft retry through the existing production API.

## Generation start feasibility

`inspectGenerationStartBudget({state,mission,nowMs,runtimeMode,metadataOnly=false,
preparationStartedAt=null,agentBudgetMs=null,startingNewRound=false})` is a pure
host-side estimate. `assertGenerationStartBudget` returns that estimate or throws
`GENERATION_START_BUDGET_INSUFFICIENT` (409, non-retryable) with the estimate in
`details`. `providerStarted:false` describes this attempted start only; it does
not deny earlier checkpoint/journal effects. Neither function changes a clock,
allocates a round, publishes evidence or grants queue admission.

For iterate, use the latest at most three released complete cycles with matching
Mission/project, generation-origin digest, semantics, implementation/target/test
matrix, candidate/source run, formal measurement binding and backend task. A
cycle spans host preparation start through final test completion, including
admission/queue/setup time. Use the median plus the existing 5-second cleanup
allowance. Missing or conflicting identity is excluded, not a zero duration.
Only the current host invocation's preparation time can be deducted, capped by
the median preparation duration from those same cycles. If a preparation end
was not observed, its duration and the deduction allowance stay null; the policy
deducts zero. A long prepare cannot consume the estimated future model/test cost.

With a bound baseline, cold-start Provider work requires min(15 minutes,
configured Agent cap (default existing 10 minutes) + bound baseline host
materialization-to-completion envelope + 5 seconds). The envelope is accepted
only from completed live, settled baseline evidence with the same source and
testSpec digest. Its observed duration is returned as testAllowanceMs.

Without a trusted complete cycle or valid baseline duration, testAllowanceMs
stays null and estimateScope is partial. The required lower bound is the
configured Agent cap plus the existing 5-second cleanup allowance, without
clipping it to fit remaining time. The unknown test cost is not observed zero:
this condition reserves Provider/cleanup time only and cannot guarantee that
the later test fits. Original queue admission and clocks remain authoritative.
Cold estimates do not deduct elapsed CPU preparation from future work.

This corrects the earlier inferred pre-baseline full-round reservation: generic
workflows support generating before a baseline is available. A missing
preparationStartedAt or startingNewRound flag does not identify a baseline-first
phase. Requiring all 15 minutes after an existing clock has elapsed would reject
every such Provider start, even after one millisecond. This helper therefore
does not infer a separate 15-minute reservation from those fields; it reports
the partial estimate instead. This is an admission-contract correction, not
evidence of improved hardware or model performance.

Available time is the minimum of original Mission and Round remaining time. An
admitted next round may inspect a prospective 15-minute capacity after a completed
old clock; this does not mint an admission token. A persisted roundBudget with
status completed cannot authorize a Provider start when startingNewRound is false.
This checks the raw clock, not the completed view inferred from an old published
workflow stage: a new intent's persisted active clock remains usable. The pure
prediction never changes startedAt, deadlineAt or clock status.
Metadata-only and generate-only retain their existing Agent cap and original deadlines without a GPU-cycle
reservation. Only explicit `reference-fixture` skips paid-cycle reservation; an
unknown mode remains conservative. Runtime's final pre-Provider check is
authoritative. The result includes basis, selected cycles, baseline observation,
remaining/required time and bounded preparation deduction for audit. These are
estimates, not promises that a candidate finishes or improves performance.

Tests: `node tests/round-budget-test.mjs`, `node tests/agent-round-service-test.mjs`,
`node tests/agent-start-context-test.mjs`, `node tests/runtime-advance-service-test.mjs`.

Budget observations require a nonempty known matrix/testSpec and observed
string environment identities. Equal missing/null specifications are not a
shared specification. Baseline evidence.environment is a string and the current
matrix.environments is a nonempty string array; their match reuses the existing
public runnerMatches normalization used by Gate/baseline policy. No independent
vendor alias or inferred hardware identity is introduced. A missing, malformed
or conflicting environment makes the baseline duration unknown and selects the
explicit partial unknown-test estimate. This is label-scope consistency, not physical
device qualification. The audit retains both observed and requested labels.

An explicit Mission must match state.activeMissionId and, when present, the
active Mission's project. Identity mismatch returns allowed=false under the
existing GENERATION_START_BUDGET_INSUFFICIENT error, basis=mission-identity-conflict,
with null estimate/required duration and no selected observations. Simulation
or metadata-only mode cannot waive that identity boundary. Original state and
clocks remain untouched; the audit separates active and requested Mission IDs.

## Directed generation test reserve

Agent-directed automatic tests reserve at least 300000ms after generation for
preparation, queueing and complete testing. The last three identity-qualified
post-generation cycles can raise this to their maximum plus 5000ms. This is an
admission policy, not proof that every operator finishes within it. Metadata-only
repairs and other provider-only workflows retain their existing policy.
The actual managed Provider deadline subtracts this reserve from the minimum of
the original round and Mission remainder, still capped by the configured Agent
limit. A later check may reject but never renew the frozen deadline. A branded
budget-admission failure before Provider invocation uses the existing source- and
command-bound prepared failure settlement; unknown effects stay blocked.
