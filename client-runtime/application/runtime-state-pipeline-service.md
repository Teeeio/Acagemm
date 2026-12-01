# Runtime State Pipeline Service Contract
# Runtime State Pipeline Contract

The pipeline projects observations before effects and uses one shared device
resource guard. Legacy maintenance, adoption and advancement retain their
existing order. Read-only projection does not dispatch new work.

For `agent-directed-v1`, committed tests in `candidateRuns` keep queue advancement
eligible even if the Mission is paused. The pending-test progress service
projects each candidate in its original evidence view while the device is busy.
`allowStart` permits device preparation only on an available device turn;
`allowGeneration` honors pause, release, budget and `NO_AUTO_LOOP`. Runtime
Advance then applies an already released CPU candidate without entering legacy
adoption or research. This module does not persist state or implement a second
test queue. Regression: `tests/agent-directed-runtime-integration-test.mjs`.
The legacy `advance({ state, runtime })` entry runs runtime maintenance, compatibility migration,
Baseline failure projection, workflow/Agent projection, serialized test processing,
Benchmark projection, repository adoption, then automatic iteration advancement.
It returns `{ state, changed }` and is never called by snapshot queries or SSE.

The pipeline receives all effects through ports. The required
`runtimeAdvanceService.canStartNewWork(state)` port is checked before maintenance
and repository adoption. Pause, budget exhaustion or an outstanding
resource-release barrier suppresses new Agent/iteration work across the entire
pipeline, not only the final Autopilot step. A benchmark already committed in
`state.benchmark.testTaskId` remains dispatchable/pollable while paused so its
frozen queue task can reach a terminal outcome; this does not admit adoption or
the next round.
An optional `pendingTests` port runs after active Benchmark projection. It projects
inactive frozen tests and continues a committed baseline-to-candidate submission.
Committed inactive frozen tasks also allow queue dispatch. The port may persist
journaled commands through the existing writer scope; it never selects a Mission.
`processTests({ allowStart })` is bound to non-blocking Queue dispatch; with
`allowStart: false` it only observes/drains existing work. Backend waits do not
hold the State Repository lock. It may report
`OPERATOR_TEST_QUEUE_BUSY`; in that case it still projects the last atomic queue
snapshot. Other processing errors propagate. Benchmark projection receives a
read-only queue port and does not dispatch a second time in the same tick.

The pipeline itself does not load, persist or lock state. Runtime Lifecycle coordinates
recovery and persistence; the composition root supplies the outer State Repository
exclusive scope. There is no nested lock and no second workflow for manual advance.

`project({state,runtime})` performs reference-fixture in-memory observation,
migration, baseline failure and live Agent/workflow observation without device
preparation. The optional maintenance `project` port supports legacy injected
services; production binds the split maintenance service. Reference observation
continues when a Mission is paused or the shared device is busy, without invoking
Knowledge maintenance, policy adoption or source binding. The optional `canUseTestResources` port
is checked before policy maintenance and after queue dispatch. If shared resources are
busy, terminal Benchmark/experience collection, pending preparation, adoption
and initial Agent/test effects defer. Already collected resolved rounds may
count and generate their next candidate through Runtime Advance without device
preparation. Original budget/release guards still run, and
`allowCandidateApply:true` admits only the already verified candidate's CPU patch
command through Runtime Advance. This does not grant a device probe or queue
submission.
`advance({projected:true})` reuses the committed projection and limits
pendingTests to that owner. Legacy callers keep their original combined entry.
Optional `referencePreparation.advance` runs only in this effect entry after
projection, before the ordinary paused-work tail. A preparation's explicit
one-shot continuation may cross its initial preparation pause, but a user pause
cancels that intent. A changed continuation ends this owner's turn. Iterate
starts require the existing device scheduling ceiling; generate-only keeps its
CPU-only admission. `project` and read paths never call the continuation port.

The all-Mission observation pass requests `observeBenchmarks:true`; it uses `allowCollection:false` so every terminal queue outcome can be committed while another owner runs. The later guarded phase resumes only deferred collection. This avoids device initialization during observation.

Policy maintenance cannot adopt a terminal observation while its guarded
experience collection is pending. Collection runs in the existing resource-safe
phase, and subsequent advancement retains the original adoption eligibility.


The busy Runtime Advance tail can also close the original clock of an already
resolved, released, correctness-passed evidence round. It does not count or finish
the round before pending experience collection and maintenance. Original guards
remain authoritative; no new test or Agent is admitted by clock closure itself.

After `project({observeBenchmarks:true})` observes terminal evidence, it calls
Runtime Advance's synchronous `closeResolvedRoundBudget({state})` in the same
observation turn. Its `changed` result joins the projection result, so Lifecycle
commits every eligible completed clock before effectful preparation for any owner.
This step never queries resource availability or collects experience. Legacy
injected Runtime Advance stubs may omit the port; production supplies it.
Original budget guards reject truly late or unbound results. A strictly bound
live result that completed before its original active deadline may close after
late observation, with actual and observed timestamps kept separate. Counters and
pending collection remain unchanged.

## Shared queue entry

`canAdvanceQueue(state)` is the existing pure admission check for new-work
eligibility or an already committed Benchmark, including inactive pending tests.
It receives an actual owner view, so original round/Mission identity and budgets
remain authoritative. The Lifecycle combines this result across its scoped owner
views; an inactive committed Benchmark remains dispatchable while paused.

`advanceQueue({state,allowStart=canAdvanceQueue(state),alreadyAdvanced=false})`
performs at most one existing `processTests` call, preserves its busy/error
handling, then returns `{resourceAvailable}` from the shared resource guard.
This dispatches only existing queue tasks, never a Mission. `alreadyAdvanced:true`
reuses the composition's confirmed independent-analysis dispatch.

The production Lifecycle calls this after all-owner observations commit and
before effect ordering.
Its later `advance` calls pass `queueAlreadyAdvanced:true` and a call-local
`allowDeviceWork` ceiling. A false ceiling takes the original busy-resource path
throughout the pass, including when a backend release arrives mid-pass. A true
ceiling still requires live `canUseTestResources` checks. These internal options
are not accepted by HTTP callers and grant no new evidence or admission rights.
Direct/legacy callers omit them and preserve the combined entry. A newly queued
task is progressed by the next ordinary shared queue advance.

The pure canStartCpuGeneration(state) port forwards Runtime Advance's collected
result predicate; legacy injected ports without it return false. Lifecycle uses
the real scoped owner view. Its CPU prefix calls the existing advance entry with
projected:true, queueAlreadyAdvanced:true and allowDeviceWork:false: no
maintenance, collection, pending test, adoption, resource probe or queue dispatch
occurs. Only the existing guarded Runtime Advance CPU tail runs.
