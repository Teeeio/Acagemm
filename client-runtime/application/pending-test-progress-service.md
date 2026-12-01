# Pending test progress

For agent-directed Missions, progress may reuse an earlier complete baseline
qualification with matching frozen oracle/source/specification/measurement and
confirmed original release. It persists the original run/task reference before
calling the same candidate command. No matching qualification keeps the initial
baseline path. Each candidate still runs its full paired reference recipe; the
benchmark command verifies the newly prepared actual environment before admission.

`createPendingTestProgressService({missionState,benchmarkProjection,executeCommand,
journal,registry,persistState}).advance({state})` continues previously submitted
frozen candidates in the production advancement pipeline. Baseline completion
admits a candidate command through the same registry/journal; no new queue exists.
Budget/release admission failure records a blocked submission. Errors after command
preparation propagate to journal recovery rather than being treated as absent work.

Inactive Missions use `createMissionRuntimeView` / `mergeMissionRuntimeView` from
the Mission domain. Projection and command persistence preserve visible selection,
other Mission slots, global journal sequence and trace outbox. All operations run
under the existing writer scope, with no nested repository lock. Queries never call
this service. Queue dispatch is nonblocking; already committed inactive test tasks
remain dispatchable. No Agent, repository adoption or generation is started.

Before preparing the candidate command, the service commits the projected baseline
and reopens the owning view at that committed version. A crash during submission
therefore cannot discard the evidence that admitted the candidate. The frozen
Benchmark command opts into Mission-scoped journal recovery. Tests cover loss
before/after queue submission and failure saving candidate state, preserving the
visible Mission, baseline identity, original deadline and exactly one queue task.

Optional `missionId` restricts advancement to the owner of an enclosing runtime
scope. Omitting it preserves the existing all-pending-Mission behavior. Scoped
progress must not save other Mission views through that owner's persistence.

## Agent-directed iteration

The opt-in candidateRuns branch projects each original task through its candidate evidence view, advances original baseline-to-candidate submission, and settles original released results through the journal. `allowStart=false` defers only new device preparation; candidate observation/settlement remain available. `allowGeneration=false` suppresses automatic next Run. Otherwise one next Run is allowed only after source Agent release, available candidate capacity, original Mission time, and explicit fixedRounds actual generation cap; unknown/failed start pauses visibly and is not retried by timer.

At the actual generation cap, all candidate feedbacks and original releases must be confirmed before the scope becomes completed and pauses. Completion does not claim a performance target. A released failed generation consumes its actual-start entry and becomes needs_human if further authorized attempts remain; it is not silently restarted.

A completed but unusable baseline retains its original task and release identity.
Only the existing feedback command, after matching the terminal receipt and
confirmed release, settles it as blocked `baseline_test_failed` with null outcome
and accounting. The owning Mission then pauses as `needs_human`; it starts no new
generation or measurement. Other already-submitted candidate receipts continue
to be observed and settled. Missing or unconfirmed release remains blocking.
Original round/Mission clocks and baseline stability requirements are unchanged.

A normally completed, uncaptured `CLAUDE_CANDIDATE_NOT_PROPOSED` result classified
`task_contract_unmet` admits at most one corrective `runs` command in its original
round. The round-bound retry intent is persisted before the existing journaled
Provider effect. The original goal is retained with corrective context; every
actual start consumes the fixed generation cap and existing request allowance.
Round and Mission clocks are unchanged. Admission retains the larger existing
test reserve and at least five minutes plus one second. Pause, generation disable,
capacity, original Agent release and unknown-command barriers remain authoritative.
A second empty result, an exhausted cap or insufficient reserve records an explicit
`no_candidate_*` failure. Previously frozen async work is observed and drained
under its original identities and deadlines before `needs_human`; it is not
cancelled, re-submitted, graded as zero or converted into successful cap completion.
Legacy and actual failed/upstream generations do not enter this retry branch.

Each advance admits at most one new test, while continuing to observe and settle all candidates. An expired frozen round may retire with advisory `deferred/candidate_round_expired` feedback only before a new command, with no unknown journal effect, and either no submitted task or an identity-matched terminal, released baseline. It has null outcome/accounting and preserves the original deadline, freeze-to-observation time, and available baseline queue-wait duration. Invalid identity or unconfirmed release cannot free capacity. A remaining interval below submission allowance waits for the original deadline; it does not manufacture a new clock or a permanent blocked candidate. Expiry observation also runs with `allowStart=false`, since it submits no device work.
