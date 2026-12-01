# Agent-directed same-operator iteration

Opt-in Mission `iterationPolicy` is `{kind:'agent-directed-v1', scheduling:'sync'|'async', maxInFlight:1|2|3}`. Sync requires 1; async requires 2 or 3. Omission preserves the legacy workflow. The Mission uses `executionMode:'generate-only'`; the existing Production Run command, immutable candidate store, journal, pending-test progress and serial queue remain authoritative.

`normalizeIterationPolicy` validates configuration at its external boundary. `captureCandidateRun` retains immutable pending identity, original Agent, original round clock, candidate, baseline, parent checkpoint and generation feedback cutoff in `iterationStats.candidateRuns`. The window counts distinct generating or unsettled source runs; unknown device release continues to occupy capacity.

`createCandidateEvidenceView` projects one record into the legacy command contract. `wrapCandidateCommand` uses that view for prepare, recovery, validation and application of existing benchmark and settlement commands. `mergeCandidateEvidenceView` writes only that candidate's evidence, additive counters, retained best and history/events. It never merges a historical Agent, editable Workspace, pause flag or round clock into a newer generation. Gate evaluates against the current best; screening outcomes have no graded verdict.

`reuseCandidateBaseline(state, manifestDigest)` selects an already complete,
comparison-usable, physically released baseline from this Mission's existing
candidate records. Exact frozen oracle bytes, source, test specification and
measurement contract must match. Source identity uses the public
`normalizeBaselineSource` from `baseline-resolver.mjs` on both frozen and measured
records: canonical/default fields do not change identity, while repository,
commit, path and authority still match. Exact oracle bytes remain independently
bound by digest; missing historical qualification/environment
fields do not qualify. The target retains its frozen oracle/source and stores
`baselineQualification={missionId,sourceManifestDigest,runId,taskId}` with the
original evidence. It does not invent a `pendingTest.baseline` or a new test.
The evidence view carries this reference to the existing benchmark command,
which checks the newly prepared actual environment before queue submission.
First baseline and every candidate's full paired reference measurements remain unchanged.

`prepareAgentDirectedRound` allocates the next generation clock while every prior frozen record retains its original deadline. Mission elapsed time and each queue request's absolute deadline remain unchanged. `generationSnapshot` is captured once at Run planning and supplies only feedback known then.

Settled preparation feedback includes that candidate's original
`pendingTest.preparationDiagnostic` in `knownFeedback`. The existing settlement
boundary verifies its candidate/source and release binding. The snapshot retains
the exact error, package/environment/source/spec identities and advisory-only
scope; `outcome` stays null. Pending or later diagnostics are not added to an
already captured prompt. Missing historical diagnostics remain null.
Feedback bound to an original queue task also carries `testObservation` with its
recorded status, original typed error, failed case/details, correctness counts
and completeness, and experiment brief. Each measured candidate retains all its
profile/metric/unit/value/referenceValue/comparisonUsable rows for the iteration
curve; missing values are not reconstructed from P50 or inferred as passes.
Identical metric/unit labels appear once per candidate's performance summary;
mixed labels remain on their profile rows. Passed counts already equal to coverage
are not duplicated at the top level, and an empty experiment brief is omitted.
The snapshot explicitly lists omitted experience-collection bookkeeping, Gate
rule trees, successful case rows/prefix lists and raw performance details. The
original feedback outcome replaces the duplicate decision-review tree; failed
case errors and metrics remain available. Full original candidate records,
source bindings, diagnostics and clocks remain unchanged in `candidateRuns`.
The cutoff is still immutable and neither partial/advisory feedback nor an
unmeasured preparation candidate acquires a graded performance outcome.

The existing pending progress service projects and settles candidates even when new device preparation is disabled. Its `allowStart` controls new test preparation; `allowGeneration` controls automatic next Run. Automatic generation requires a released prior Agent, capacity, remaining Mission time and an explicit positive `testScenario.fixedRounds` generation cap. `generationStartRunIds` counts actual starts, including later failed generations. Missing cap exposes `awaiting_generation_limit`. A failed or ambiguous start becomes visible `needs_human`; its original journal entry remains authoritative and timer ticks never retry it.

Once the actual generation cap is reached and every candidate feedback and original resource release is confirmed, the scope records `completed/generation_limit_reached` and pauses new work. This is scope completion, not proof of the optimization target (`goalAchieved:null`). A released generation failure before the cap becomes `needs_human` without restarting that run. Screening feedback preserves the complete `result.funnel` record. A late measured result replaces retained best only when the existing Gate reports a retainable improvement (or no prior best); meeting the target alone cannot replace a better result.

Run accepts `parentBinding` selecting a fully measured, correct, released historical candidate. Default is retained best. Existing immutable-source restoration and measured-parent validation enforce the binding. Before a qualified parent exists, the original first generation checkpoint is restored for another independent initial branch; it is not labeled a measured optimized parent. New results never rewrite a running Agent's planning snapshot.

A frozen candidate whose original round expires before candidate submission receives non-graded expiry feedback only if no test was submitted or its original baseline is terminal, released and identity-matched, with no unknown command effect. The candidate retains its original clock and wait measurements, consumes its actual generation attempt, and releases only its logical window slot. Mission time and generation limits continue to govern any next branch; unknown release remains occupied.

Validation is CPU-only: `tests/agent-directed-iteration-test.mjs` checks isolation/capacity/clocks and command views; `tests/pending-feedback-test.mjs` exercises actual immutable files, journal recovery and serial queue with synthetic backend receipts while another Agent/workspace version exists. These checks do not establish model or GPU performance.
