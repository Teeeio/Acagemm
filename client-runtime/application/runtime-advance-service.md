# Runtime Advance Service Contract

Opt-in agent-directed Missions retain stop, pause, original budget and release
handling, then enter only the narrow CPU freeze action. They do not enter the
legacy iteration/research/adoption loop. CPU scheduling eligibility permits
older candidate tests only when window capacity remains, the actual generation
starts are below the explicit `testScenario.fixedRounds` cap, and `NO_AUTO_LOOP`
is not set. It uses the same `generationStartRunIds` count and historical
candidate-run fallback as pending-test progress; failed starts still consume the
cap. A missing or exhausted cap leaves the Mission in the ordinary device pass
so already frozen candidates can drain. Pending-test progress performs continuation through the original Run
command; this service introduces no new queue or scheduler.

`AGENT_SESSION_RESUME_*` startup failures pause both the working snapshot and
owning Mission with `loopStatus=needs_human` and
`loopStatusReason=agent_session_resume_failed`. This includes busy-queue
metadata-only repair. The old session, best and original clocks remain;
subsequent ticks do not start a replacement conversation. Provider-observed
resume failures are paused by Agent Runtime projection under the same policy.

A newly diagnosed experience-read failure from automatic round preparation is
returned as `changed:true`, `iteration:experience_read_failed`, with the Mission
paused, so Runtime Lifecycle commits the original failure and clocks. The status
must be new in this advance and match Mission/Project/round/error identity. Stale
diagnostics and unrelated/unknown effect errors still propagate. Pausing prevents
automatic retries; an explicit resume retains all ordinary limits.

Exposes pure `canStartNewWork(state)` so the outer pipeline applies the same
pause, resource-release and loop/budget guards before any new dispatch or adoption.
`advance({ state })` also checks those guards itself. A paused Mission does not
run Autopilot or normal Iteration effects. Expired total/round wall-clock budgets
still release active resources and settle termination while paused; pausing is not
a way to extend the budget or leave old workers running. Checks resource-release barriers and loop/budget guards before dispatch. Exhausted guards call injected releaseResources(state, {reason}) for active resources and then settle Iteration without running Autopilot. Otherwise runs Autopilot, Iteration and final workflow reconciliation in order. Input is `{ state }`; output is `{ state, changed, actions }`. It does not persist state; callers retain the repository transaction boundary.
Guard-only advancement compares the resulting snapshot; an unchanged budget
terminal does not produce a new persisted version on every tick.

Explicit `loopStatus: 'stopped'` is stronger than pause and denies
`canStartNewWork` even if a stale `missionPaused` flag is false. After the release
barrier, advancement may only release an as-yet-active owner using
`releaseResources(state, {reason: 'mission_stop'})`; it never runs Autopilot,
adoption or a new budget settlement. Already-confirmed stops are unchanged with
`iteration: 'stopped'`. Pending/quarantined release retains its barrier and
original stopped intent. No budget, timestamp or test limit is renewed.
`pendingValidation` also denies `canStartNewWork` even if a stale pause flag is
false; a frozen untested candidate cannot trigger maintenance, adoption or another
dispatch. Its original budget may expire while the artifact remains exportable.
Regression: `node tests/runtime-advance-service-test.mjs` composes the real
iteration/release/stop-receipt policies through pending, quarantine and confirmed
projections, and checks ordinary pauses still terminate on budget expiry.

`advance({state,allowNewWork:false})` still processes existing release, stopped
intent and original budget guards, then returns `shared_test_resources_busy`
before device-dependent Autopilot/Iteration effects. The optional
`allowCandidateApply:true` permits only `autopilot.applyReadyCandidate(state)`
after those same guards. It reconciles and returns that CPU patch outcome without
calling broad Autopilot, baseline, test or adoption. A separately admitted
collected evidence round may enter the CPU-only iteration path described below. The default
is false, and older injected Autopilot ports without this method retain the
busy-only outcome. Optional `isResourceDeferred(error)` is a
trusted in-process composition port: resource occupancy defers without changing
the Mission to an environment failure or renewing any clock.


While the device is busy, a released, resolved, correctness-passed evidence round
may close its original active clock through `completeResolvedIterationRoundBudget`
after pause, stop, release, pending-validation and original-clock guards.
`NO_AUTO_LOOP=1` also suppresses this step. A changed clock returns
`round_budget_completed`. No counter, verdict, experience record, candidate
binding or new clock changes. Pending collection remains pending; ordinary
resource-safe collection and maintenance still precede counting and final Mission
completion. Repeated ticks are idempotent; an already expired round stays expired.

A fully bound same-round metadata repair may advance through the existing iteration
loop while another Mission owns the test resource. Original stop/pause/release/
budget/attempt checks apply; baseline and research effect ports are denied in this
narrow turn. Unverified initial generation and all device/test preparation remain subject to the
original resource guard. No extra product Runtime or per-Mission queue is created.

`closeResolvedRoundBudget({state})` is the synchronous CPU-only observation port.
It applies the shared stop/pause/release/validation policy, `pendingMissionResources` and the domain
`completeResolvedIterationRoundBudget`; `NO_AUTO_LOOP`, stop, pause,
pending-validation, release and original budget guards remain authoritative.
The all-Mission benchmark observation pass and the busy-resource advance tail
call this same method. It returns `{state,changed}` without counting a round,
collecting experience, reconciling workflow, or calling a provider/device/queue.
At/after deadline, only a still-active original clock with strictly bound live
evidence completed before its deadline can close. Actual completion and late
observation are recorded separately; stopped/expired/unknown/late inputs cannot
reopen. All original starts/deadlines remain unchanged.

After explicit terminal collection, an idle or busy turn may run ordinary round accounting
and subsequent candidate generation with `candidateGenerationOnly:true`. The
existing iteration loop owns counting, limits and next-round allocation. Target
qualification and duplicate old-result collection are omitted only in this CPU
mode; main preflight, recovery, new experience lookup and source guards remain.
Baseline/research ports defer by an in-process error identity; broad Autopilot and
test admission are never called. Newly bound experience-read failures retain the
existing pause/persist behavior. The flag is internal, not HTTP/model input.

A terminal live Gate with `auto_ready`, `requiresApproval:false`, an allowed rich
adoption decision and the exact released Agent `adoption.decision` action also
receives terminal observation/settlement priority. Strict bound-result clock
closure leaves that action and review untouched: adoption remains an ordinary
effect after collection. This local closure check ignores only the confirmed
Agent's pending product action; other Agent/research/materializer/test resources
and unknown release barriers still block it. A lone `passed` boolean is insufficient.

A bound `GENERATION_START_BUDGET_INSUFFICIENT` start refusal pauses the existing
Mission with `loopStatus=needs_human`,
`loopStatusReason=generation_start_budget_insufficient`, an audited
`iterationStats.generationStartBudget`, and one runtime event. Original clocks,
round counts, prior evidence and current best remain. Later ticks stay paused;
they cannot reinterpret refusal as published success. Pending resource release
retains priority. An explicit user retry still passes ordinary admission.

The pure canStartCpuGeneration(state) scheduling predicate requires
isCollectedEvidenceRound, the original canStartNewWork policy, no pending Mission
resources and enabled automatic iteration. It grants neither a result nor a new
clock. Runtime Advance rechecks it after ordinary stop/release/budget guards.
Unverified baseline-first generation remains outside this predicate; the bound
initial entry below is the only additional case.

## Baseline-ready first CPU generation

`canStartCpuGeneration` also accepts the wired Autopilot's pure
`canStartInitialGeneration` after the same stop/pause/resource/original-budget
and NO_AUTO_LOOP guards. The existing all-owner CPU prefix can therefore start
an independent first provider before another owner's device work, whether the
queue is idle or held. This branch calls only Autopilot.startInitialGeneration
and returns; it does not call advanceIteration, whose initial-state answer is
wait_main. Collected evidence retains its existing iteration route and one
visited owner per pass; dependent next candidates are never generated early.

For a trusted Round Artifact Guard rejection, Runtime Advance first rechecks
the existing loop guard. If a read consumed the original budget, it re-enters
the same `allowNewWork:false` guard/release path: round expiry, invalid round
clock and total exhaustion retain their domain reason and termination policy.
No source-failure pause or Provider launch is fabricated. A guard signal without
a current guard propagates; identity failures otherwise pause with existing
needs_human/loopStatusReason/Agent error fields, preserving baseline and clocks.
Unknown read errors propagate. Structurally ineligible initial states retain
ordinary full admission on idle turns; busy turns cannot enter that route.
No extra queue, timer, persisted qualification or scheduling entity is introduced.
