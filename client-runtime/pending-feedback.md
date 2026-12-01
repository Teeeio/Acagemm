# Frozen Candidate Feedback Contract

The existing settlement also accepts the internally retained, released candidate
preparation rejection with a null queue snapshot. It sets pendingTest status to
`preparation_settled` and feedback to `{source:'preparation',advisoryOnly:true,
status:'ready',preparationId,taskId:null,testRunId:null,outcome:null}` (stopped
Missions remain blocked). Accounting is `generation_attempt_counted`, idempotent
by sourceRunId; there is no correctness/performance/evidence-round increment.
The bounded advisory enters ordinary failureRecords/roundFacts, never verified
experience. Continue retains original clocks and fixed attempt limits. Its run
projection/archival clears the preceding baseline benchmark view so a rejected
candidate cannot inherit baseline measurements; baseline.evidence and the
original baseline queue receipt remain intact. Caller/experiment generation caps
remain caps on actual runs, independent of evidence-round counters.

`assertPendingFeedbackContract` also compares optional `targetProfile` against
the frozen manifest. Changing architecture or its provenance cannot reuse a prior
candidate's feedback contract. Absent fields on legacy Missions remain compatible.

`pending-feedback.mjs` is pure domain logic. Application code supplies verified
immutable bundles, queue snapshots and workspace bindings.

- `assertPendingFeedbackContract(state,bundle)` binds frozen semantics, matrix,
  objective, Profile, hardware, metric, language and source policy.
- `pendingExperienceBinding(state,mission)` admits only explicitly received,
  settled generation-only feedback with matching source/test identities and
  confirmed resource release. Unknown status or conflicting identity rejects
  with `ROUND_EXPERIENCE_PENDING_CONFLICT`. It grants verification admission only;
  the application service still verifies evidence before any observation write.
- `settlePendingFeedback(state,snapshot,workspaceBinding,{nowMs})` requires released
  resources and matching Mission/round/generation/candidate/test identities. It
  reuses ordinary receipt projection, Accept Gate, current-best policy and round
  accounting. It records `iterationStats.pendingFeedback` once while preserving
  the original pending DTO and paused state. No repository write, publication or
  generation occurs. Infrastructure failures and cancellations do not count as
  candidate failures or authorize regeneration.
- `preparePendingContinuation(state,identity,{nowMs})` returns an admitted clone.
  Stopped Missions, recovery blocks, unreleased resources, fixed limits and expired
  clocks prevent continuation. A correctness repair retains its 15-minute clock;
  completed evidence can admit a new round within the unchanged Mission budget.
  Preflight does not clear the original pending state.

Generation-only mode remains unchanged: the next candidate freezes again and
requires explicit test submission. Optional memory is independent of mandatory
prior-round facts. Feedback `ready` does not promise budget remains at a later click.
Cancelled, infrastructure and external-verification results require separate
explicit retry/recovery; these APIs do not silently regenerate them.

## Agent-directed iteration

Agent-directed callers supply an isolated candidate evidence view with its original Agent and round clock; their merge boundary cannot overwrite current generation state. A released `snapshot.result.status=screened_out` creates advisory terminal feedback only: no graded verdict, best-candidate promotion or verified experience. Feedback retains `snapshot.result.funnel` verbatim, including the quick profile, ratio and correctness prefix.

In this mode a terminal, released baseline failure records `baseline_test_failed` with no candidate outcome or round performance credit. It releases that candidate's window slot without inventing a candidate measurement. A successful baseline remains a prerequisite and cannot be settled as a failed candidate.

The existing Gate evaluates each late result against the latest retained best. New-mode adoption requires `progress.retainable=true` or `progress.status=no_current_best`; target attainment alone cannot replace a better existing result. Each candidate keeps its own Gate even when it is not retained.
