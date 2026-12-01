# Runtime Lifecycle Service Contract

Separates committed-state inspection from explicit runtime advancement.

- `read()`: calls the injected snapshot reader with `recover: false`, attaches
  the runtime descriptor, and returns an isolated snapshot. It never invokes the
  pipeline, repairs storage, acknowledges a journal entry, or persists state.
- `advance()`: checks the runtime owner, reads with `recover: true`, skips all
  progression when command recovery is blocked, then runs the advance pipeline.
  It persists the returned state only when the pipeline reports a change.
- Ports: `readState(options)`, `persistState(state)`, `describeRuntime()`,
  `pipeline.advance({ state, runtime })`, and optional `canAdvance()`.
- Owner loss rejects advancement with `RUNTIME_OWNER_UNAVAILABLE` (409) but does
  not prevent read-only inspection. Storage and recovery errors are preserved.

The caller holds the State Repository exclusive lock around the entire operation.
The service does not acquire another lock, cache snapshots, or share in-flight
advancement with readers. Command-level commits and recovery commits still follow
their existing atomic persistence protocol.

Verification: `test:runtime-lifecycle-service`, `test:runtime-read-isolation`.

With optional `missionScope`, the production lifecycle advances the selected
Mission and every Mission with an existing run, original clock or committed test.
It first calls `pipeline.project` for all owners and commits changed observations
as global state. It then calls `pipeline.advance({projected:true})` per owner in
the same writer scope. Command saves return owner views; the public response
retains the original selection. Unstarted inactive drafts do not auto-start.
Blocked command recovery still stops the whole effect pass before projection.

The effect pass rotates after a newly admitted test: if an owner's pipeline
returns a new `running` benchmark `testTaskId`, the next pass starts with that
owner's successor in the eligible Mission list. Busy polling, observations, UI
selection and CPU patch application do not move this cursor. This process-local
hint resets on Runtime restart and falls back to list order if its next owner
was removed. It changes neither the persisted Mission order nor the shared
queue's FIFO/exclusive execution, deadlines, recovery or evidence. The complete
all-owner observation pass still commits before effectful preparation, and each
owner still receives its budget/release check while resources are busy.


Within that rotated order, already-started automatic Missions whose baseline
is complete and whose first Agent has not launched receive a scheduling priority.
The stable partition preserves rotation within each group. It only changes visit
order: the same pipeline still enforces resource availability, target admission,
pause, release and original clocks. An occupied queue never allows a foreign
device probe. Started Agents lose this priority; no new scheduler state is added.

The observation commit includes the eligible resolved-round clock closure from
the pipeline. Thus another owner's long or failed preparation cannot prevent an
already observed, released result from closing its clock before the deadline.
No clock is extended or backdated, and collection/counting remain effectful turns.

An owner with `loopStatus:stopped`, no `pendingMissionResources`, and no
`resourceReleaseBarrier` is excluded from both passes, even when selected. Its
old record (including deferred collection and clocks) remains unchanged. Eligibility
uses the selected top-level view for the active Mission and each saved view for
inactive Missions. Stopped owners with pending or unknown release still enter the
ordinary observation/release path. Paused and unstarted-Mission behavior is unchanged.

A failure in a Mission's scoped `project` or `advance` is rethrown with the
Lifecycle-owned `details.runtimeMissionId` and `details.runtimePhase` (`project`
or `advance`). These overwrite nested claims and preserve the original code,
message, status and other error fields/details. Non-object details are retained
as `details.originalDetails`; the original thrown value is also the cause. A
compatibility turn without a known active owner uses a null Mission identity.
The exception still stops advancement: unknown effects are not retried, swallowed
or converted into test failures. Global load/persist errors carry no inferred owner.

Resolved terminal rounds awaiting experience collection or accounting have higher
effect priority than first generation or new tests. Rotation remains stable within
each priority class. Collection retains the existing idle resource qualification;
this change prevents new device preparation from continually taking the idle slot
before a completed owner can settle. Collected CPU generation may then progress
through Runtime Advance while another Mission's test runs.

`advance({observeOnly:true})` loads without command recovery, projects every
eligible owner with `observeBenchmarks:true`, persists changed observations, and
returns before all effect ordering/preparation. The single-owner compatibility
branch also calls only `pipeline.project`. It never collects experience, starts
a provider/test, probes hardware or allocates a new clock. It may acknowledge an
original active clock's strictly bound on-time completed live test after a delay,
recording actual completion and observation timestamps separately. Expired or
stopped clocks remain closed to admission.

A terminal live Gate with `auto_ready`, `requiresApproval:false`, an allowed rich
adoption decision and the exact released Agent `adoption.decision` action also
receives terminal observation/settlement priority. Strict bound-result clock
closure leaves that action and review untouched: adoption remains an ordinary
effect after collection. This local closure check ignores only the confirmed
Agent's pending product action; other Agent/research/materializer/test resources
and unknown release barriers still block it. A lone `passed` boolean is insufficient.

## Ready candidates before newer device work

After terminal settlement priority, released source-bound `candidate.plan` and
`test.plan` owners are visited before baseline-ready first generations and other
work. Selection uses the existing pure `selectAutopilotCandidate` API. Its source
run must match the settled Agent; current action/stage, applied identity, complete
baseline, pending validation, pause and resource barriers retain their meanings.
This is scheduling eligibility only, never candidate validation or admission.

Within the ready group, the product-observed `agent.generationCompletedAt` orders
older candidates first. Candidate-authored submission times are not used. Equal
times and legacy missing/invalid times preserve the rotated order; unknown times
follow known completions. Original list/UI selection and the single shared queue
remain unchanged. A pending candidate is not promised completion before its clock.

A successful same-source `candidate.plan` -> applied `test.plan` transition first
persists. Only then may the same owner receive at most one more ordinary pipeline
turn. Candidate id/digest/source, the complete original round clock, test task id
and confirmed release must still match. That turn rechecks resource ownership,
budget and pause; it cannot bypass another owner's newly claimed slot. It never
loops through a result, a new round or another generation. Failed application,
changed identity, new test/task or paused/unreleased state gets no continuation.

`test:runtime-lifecycle-service` covers these paths through the real scoped
Pipeline/RuntimeAdvance/Autopilot with CPU single-slot ports, including terminal
priority, older ready work, stable unknown ordering, committed apply, expiry during
apply, external slot acquisition and repeated-call idempotence.

Optional `processIndependentTasks()` advances already-admitted analysis in the
same global queue after command recovery and before per-Mission turns. It runs
only on explicit/background advance, never read or observe-only, and remains
available when every Mission is released/stopped. Composition injects the
existing queue dispatch and returns `true` only when it dispatched. Lifecycle
then reuses that result for the ordinary shared queue entry, preventing a second
dispatch. An omitted/false result retains ordinary queue advancement. This adds
no scheduler, queue, clock or state slot.

## One queue observation before each effect pass

When the injected pipeline supplies `advanceQueue`, Lifecycle calls it after
all-owner observations commit and before priority ordering. Existing queue backend
I/O therefore cannot precede committed Agent observations. During projection, the
pure `canAdvanceQueue` policy receives each real scoped owner view; Lifecycle
combines those booleans and passes `allowStart` to the shared entry. It never calls
budget guards on raw inactive Mission records or constructs a second view format.
Independent analysis runs after the same observation commit and shares this one
dispatch. Single-owner compatibility keeps the original combined Pipeline entry.
Legacy injected pipelines without the new ports retain their old entry. Reads,
`observeOnly` and blocked recovery invoke neither queue entry.

The returned `resourceAvailable` is a call-local ceiling, not release evidence or
an admission token. If false, every owner in that effect pass takes the existing
busy-resource path, even if an asynchronous backend receipt releases the queue
mid-pass. The next advance observes that release and ranks all owners again.
If true, each owner still checks the current resource guard; another owner's new
claim immediately prevents further device preparation. CPU candidate application,
original budget/release handling and already-collected CPU generation retain
their ordinary guarded paths. No state field, clock, queue or cursor is added.

A new test identity admitted during an owner effect gets one extra invocation of
that same queue after the existing command/state persistence succeeds. No new
identity, unchanged state, observation-only or failed persistence grants this kick.
The queue keeps FIFO, claims and original deadlines; the kick does not inspect a
test result, account a round or start dependent generation. After it returns,
Lifecycle forces the remaining effect pass onto its busy-device path even if the
backend released immediately. The next pass observes and ranks owners again.
Failures retain the admitted owner's identity with phase `queue`. Legacy pipelines
without the queue port retain their old entry. Ordinary passes still advance the
queue once; independent analysis is not separately repeated. Tests cover the real
durable queue with a CPU backend, commit ordering, fast release, no new identity,
repeat visits, paused/expired owners, busy passes, observe-only and queue errors.

## Collected CPU work before device effects

After all-owner projections commit, before independent analysis/shared queue I/O
or ordinary device effects, Lifecycle checks the optional pipeline
canStartCpuGeneration on each actual scoped owner view. The all-owner projection
records a call-local boolean hint from its real result view. False skips the
otherwise redundant CPU scope construction; true still enters the original scope
and rechecks eligibility before any effect. The hint cannot authorize work or
replace current budget/release guards. Observe-only does not compute these hints;
missing legacy fields retain the existing isolated-view normalization. A ready owner receives
one existing CPU-only pipeline turn with projected:true,
queueAlreadyAdvanced:true and allowDeviceWork:false. The original iteration
domain either accounts the completed round or admits its next generation; the
prefix never loops through both. A call-local visited set excludes that owner
from the later ordinary effect pass, regardless of whether the CPU turn changed
state. Thus the same pass cannot count/start/open a clock twice.

Eligibility is the Runtime Advance policy, not baseline status or a UI flag.
Pending/failed collection, unresolved adoption, active resources, pause/stop and
original budgets remain barriers. The state repository lock, FIFO queue and
ordinary queue refresh and bounded post-admission kick retain that queue. Observe-only returns before the prefix;
legacy pipelines lacking the predicate keep their prior behavior. Single-owner
compatibility remains on its existing combined pipeline entry.

Fully completed owners are excluded before constructing a Mission scope when
the loop is completed and the existing round-clock contract validates a completed
original clock, stage is published, knowledge maintenance
is completed, and resource release is confirmed by the existing resource guards.
Pending tests, validation, Agent actions or experience collection keep the owner
eligible. The selected owner uses its top-level view. This avoids repeated full
state clones without changing stored history, original clocks, UI selection or
queue ownership. The shared queue and already admitted independent tasks still
advance when every owner is settled. Unknown or contradictory terminal state is
never treated as settled completion.
# Agent-directed completion

An agent-directed Mission completed at its explicit generation limit leaves the
automatic owner scan only after all retained candidate feedbacks and original
resource releases are present. This is completion of the finite experiment,
not publication or proof of the optimization goal. Uncertain release remains
eligible for its ordinary observation/release path.
