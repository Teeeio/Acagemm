# Evidence Decision Contract

Explicit MCPTI mean comparisons use Mission/row metric `kernel_sum_mean_us` and
`operator-studio.measurement-evidence/v2`, method
`consecutive-settlement-arithmetic-mean`. Both sides retain the exact frozen
`operator-studio.benchmark-measurement/v1` descriptor: backend `mcpti`, unit `us`,
statistic `arithmetic-mean`, scope `kernel-duration-sum-per-invocation`.
`valueUs` supplies settlement, ordered sequence and reference scalars. Optional
P50 distribution fields cannot replace them. Every settlement binds the new timer,
frozen warmup/repeats and the existing tolerance/cap. Ordered windows still stop
at the first fully usable RC/CR window, including the bound baseline null rule.
Missing or mixed version/scope/statistic evidence is unusable. Mean baseline
projection additionally preserves its descriptor and actual package environment
digest; subsequent comparison requires exact metric/spec/environment identity.
Legacy P50 receipts retain their original path. This contract adds no sample,
queue, deadline, Gate threshold or hardware qualification.

Null-generation binding additionally supports host-admitted `project-import`.
Its exact receipt must name the current Mission's registered Project/import,
entrypoint and complete file descriptors. Origin/receipt digests and current
registration must match; old source Mission/candidate/run/round/verdict fields
are forbidden. Existing immutable package/admission, semantic, full closure and
independent oracle checks still qualify the expected candidate source digest.
Worker result fields cannot supply this expectation; no Gate is weakened.

## Purpose and boundary

`evidence-decision.mjs` is the I/O-free shared contract, using only the pure execution-package contract, for
diagnostic qualification and the versioned evidence decision. It owns no
workflow, storage, provider, queue or hardware behavior; it never mutates the
envelopes, bindings or state it reads. `accept-gate.mjs` consumes it and produces
the single decision object; consumers project flat Gate fields from that object
instead of re-deriving truth from a boolean.

The existing `buildExpectedDiagnosticBinding` also projects optional
`sourceIdentity:{kind:'reference-reuse',candidateSourceDigest}` from a new
Benchmark's host-frozen sourceIdentity and sourceOrigin. It verifies the original
source-manifest closure hash, independent Oracle, trusted execution-manifest and original-admission hashes,
all mapped candidate/dependency files, candidate/Mission/Workspace, admission and
prepared artifact identities, frozen semantic/testSpec and environment. Original
admission timestamps are checked for valid ordering, never against the present
time. A current
candidate record, when present, must agree with the frozen candidate metadata.
The worker result is never an expectation source.

Reference closure mapping uses the shared `sourceFilesForRole` projection over
all accepted frozen declaration locations, including top-level Mission
`sourceFiles`. Explicit oracle roles are checked against the independent baseline
digest and acceptance layer instead of being counted again as implementation
files. String-only declarations and filenames never invent oracle roles; package
identity, path-collision and source-integrity requirements remain unchanged.

Only that complete existing reference-reuse/source-content proof permits exact
null sourceRunId on both expected and actual formal measurement bindings. Its
expected entrypoint SHA is mandatory and must equal the actual measurement SHA.
Ordinary Agent candidates still require their nonempty sourceRunId. Generation
sourceObservation and its nonempty source-run contract do not change. Missing or
conflicting historical host proof remains paired_candidate_binding_unavailable;
no old decision is rewritten or upgraded. The ordinary reference/spec/package,
ABBA, baseline A/A, direction, business Gate and nonpublication rules still apply.

## Public API

For host-admitted `reference-reuse` from `frozen-candidate`, `sourceIdentity`
additionally carries the closed `sourceReceipt` summary. The decision reader
requires its exact shape, original identities, terminal released status,
timestamps and digest to match the source origin, and still checks every
prepared package/admission/source/semantic binding. This permits exact null
current Agent provenance for an independently tested source; it imports no old
correctness, performance or adoption verdict. The current-best proof shape and
all ordinary generated-candidate requirements remain unchanged.

- `evaluateDiagnosticEvidence(kind, evidence, expectedBinding = {})` for
  `tracer | profiler`. Returns `{ schemaValid, available, evidenceEligible,
  reasons }`. The three predicates are independent:
  - `schemaValid`: the envelope has the documented format and field types.
  - `available`: a real collection actually completed. Only an explicit
    `completed` status counts; `ok`/`success`/`succeeded` are not completion and
    mock/simulated provenance always wins over a contradictory completed status.
    A missing or explicitly unknown source never proves availability, and a
    top-level `tool` name or artifact path may not backfill a missing
    `source`/`metricsSource`/`provenance`. Explicit simulation metadata is
    detected at any declared provenance location (`source`, `artifacts`,
    `metadata`, `provenance`, `metrics`, `metricsSource`, `metricsProvenance`)
    whether the container is an object or an array, so an array wrapper or
    nesting cannot hide a simulated/mock source.
  - `evidenceEligible`: the envelope is available, bound to the expected
    candidate/run identities, and its content satisfies the measurement rule.
- `projectDiagnosticBinding(evidence)`: pure extraction of the identity an
  envelope claims (`candidateDigest`, `runId`, backend `taskId`, `sourceRunId`,
  `semanticDigest`). It never reads queue task identities.
- `buildExpectedDiagnosticBinding(state)`: pure projection of the expected
  identity from `state.benchmark.candidate.digest` (or the applied candidate
  `patchDigest`), `state.benchmark.runId`, `state.benchmark.remoteTaskId`
  (backend task identity; the queue `testTaskId` is not a substitute),
  `candidate.sourceRunId` (falling back to the applied candidate record) and the
  frozen Mission `semanticDigest`. Unknown observations stay `null`. When the
  benchmark candidate and applied candidate disagree on id, digest or source run
  the projection reports `conflict: true` with `conflictReasons` instead of
  silently preferring one side. For the explicit `benchmark.purpose ===
  'baseline'` role, the measured source is the independent baseline rather than
  the applied optimization candidate. Its candidate id, digest and source run
  come only from the host's frozen benchmark candidate, with no applied-candidate
  fallback or cross-role conflict. Missing baseline identity remains unknown;
  original backend task, run, semantic, source, package and A/A checks still
  reject missing or mismatched evidence. When the host's frozen baseline
  candidate digest names the same single file as the bound oracle, the actual
  candidateSourceDigest must also match that file. Different-source comparisons
  retain their existing source checks; an optimization candidate's
  sourceObservation cannot backfill an independent baseline source.
  Candidate and omitted-purpose legacy
  projections retain all original applied-candidate conflict checks. No old
  result or clock is rewritten.
- `classifyExecution(environment, result)`: returns `{ kind: 'live' |
  'simulation' | 'cpu' | 'unknown', liveHardware, source }`. Explicit
  simulation/mock/fixture/scripted and CPU signals are fail-closed and outrank a
  contradictory `liveHardware=true`; unmarked data stays `unknown` and is never
  publishable.
- `hasPublicationRestriction(environment)`: true for explicit development,
  shared-host, simulation/mock/fixture/scripted or CPU execution
  (`publishable:false`, `local-shared-gpu`, `shared-host-gpu`,
  `allowSharedHostGpu`, mock service/runtime names, etc.). Backend
  `publishable=true` is never required and never authorization.
- `classifyDiagnosticReasons(reasons)`: splits stable reason codes into
  `blocking` (malformed, fabricated or wrongly bound evidence) and `recoverable`
  (missing/unfinished real capability).
- Frozen constants: `EVIDENCE_DECISION_SCHEMA_VERSION`
  (`operator-studio.evidence-decision/v1`), `EVIDENCE_DECISION_POLICY_VERSION`,
  `DIAGNOSTIC_REASONS`, `DECISION_REASONS`.

## Content rules

Every supplied metric alias is checked; a valid alias cannot hide an invalid
second alias. Top-level metricsSource/provenance participates in metric-source
validation. Mock provenance in artifacts or metrics can veto eligibility but
cannot fill a missing source, and that veto is recursive over the declared
provenance containers above (objects or arrays). The scan is bounded by a
visited set and a depth cap, so cyclic or over-deep input cannot crash it. It
rejects metadata beyond the supported depth as invalid instead of skipping a
possible source restriction. A source explicitly declaring benchmark/latency
does not prove diagnostic collection. Missing profiler duration is recoverable;
a supplied invalid duration is malformed and blocking.

The scan
only honours explicit boolean markers and declared provenance-kind fields: raw
`path`/`name` values are never read, so an artifact path that merely contains
"mock" neither vetoes nor qualifies evidence. Unmarked liveHardware booleans
remain unknown; device-name substrings do not create a development restriction.

- Tracer: at least one event explicitly categorised `kernel`, named, with finite
  nonnegative `startUs` and finite positive `durationUs`. Runtime/tool events and
  events without a kernel category never qualify. Every kernel event must be
  well-formed: one invalid/unnamed/timeless kernel event fails the tracer and
  cannot be masked by another valid event. Missing measurements and
  string/NaN/Infinity/zero/negative values do not qualify.
- Profiler: finite positive `kernelDurationUs` from a real tool collection.
  Provenance is judged from an explicit `source`/`metricsSource`/`provenance`;
  a benchmark/latency metric source is explicit misuse. Durations are never
  rejected merely because a value equals a benchmark latency or tool duration
  (units differ and value equality proves nothing). Optional `occupancy`
  (`occupancy`/`occupancyRatio`/`achievedOccupancy`) must be finite in `[0,1]`;
  optional `bandwidth` (`bandwidth`/`bandwidthGBps`/`dramBandwidthGbps`) must be
  finite and nonnegative. Raw artifact paths prove no measurement content.
- Binding: a candidate digest or run mismatch, a source-run/backend-task
  mismatch, a missing expected semantic digest, or a contradictory
  benchmark/applied candidate projection is a blocking reason.

## Decision contract

`accept-gate.mjs` emits `decision` with schemaVersion
`operator-studio.evidence-decision/v1`, a fixed policyVersion and independently
inspectable fields: `binding`, `execution`, `correctness`, `benchmark`,
`diagnostics`, `adoption` and `publication`. Adoption status is one of
`allowed | reference | blocked | waiting_external_verification`; publication
status is one of `allowed | blocked | waiting_external_verification`. A malformed
benchmark core, failed correctness, an incomplete fixed-profile matrix, a
contradictory candidate binding or a failed frozen semantic binding blocks.
Missing required real diagnostics is tracked separately from a malformed core:
it pauses with `waiting_external_verification` (not a candidate hard error) and
still appears as a failed `evidence.complete`/`diagnostics.required` rule, so
format presence alone never reads as "evidence complete". Publication
additionally requires a passed adoption, live execution, no explicit
development/shared-host restriction and two eligible real diagnostics bound to
this candidate/run; backend `publishable=true` and service names are not
authorization.

## Verification

`npm run test:state-domain-boundary` checks this module stays inside the pure
domain graph (no storage/provider/application imports, no effectful builtins).
`npm run test:gate`, `npm run test:strict-zero-source` and
`npm run test:accept-gate-semantic-extreme` exercise Gate consumers. Reason codes
are stable contract; adding or renaming one requires updating this document and
the callers together.

`isDevelopmentAcceleratorCoreEvidence(environment)` is a pure local protocol check for the dedicated MACA C500 and Ascend910B identities. It requires the exact source/service/hardware pair, explicit live nonpublishable result and populated target probe (vendor/timer/driver for C500; NPU API/device/driver for 910B). It grants no device qualification or publication authority. These development source/service namespaces remain publication-restricted even if a result falsely claims publishable=true.

The dedicated development helper uses the unchanged execution classifier: explicit CPU/simulation/mock/provider markers outrank a contradictory live flag and refuse this helper.


Formal comparison readers: `benchmarkComparisonFor(row, context)` and
`bestBenchmarkComparison(currentBest, comparison)` are pure public helpers. The
first reads explicit `comparisonUsable=false` as unavailable. New
`measurementEvidence.pairing` requires method `interleaved-abba`, true pair/row
agreement, both settled positive readings and actual oracle/run/semantic/testSpec
and expected/actual environment/acceptance bindings. Missing witnesses stay
unavailable. Legacy absence remains compatible and labelled `legacy`; it never
claims new paired verification. Qualified facts keep raw reference latency and
unitless `candidateOverReference`, with the frozen reference and comparison
conditions. The second reads only matching ratios from the bound existing
`currentBest.evidenceDecision.benchmark.comparisons`; raw best labels cannot
backfill proof. These readers do not execute, remeasure, or grant a Gate verdict.

The context additionally carries the existing expected candidate/run/backend-task/
source-run/semantic binding, the separately recomputed frozen testSpec digest, and
expected/actual package/workspace identities. A missing or conflicting actual
measurement binding is unavailable. `candidateSourceDigest` is the actual run.py
SHA, not the multi-file candidate patch digest; it must be valid and also match an
already-bound source observation when supplied by the caller. No filesystem read
is performed by these pure readers.


Policy `operator-studio.evidence-policy/2026-10-18` adds `orderObservations` to
qualified comparisons without changing schemaVersion, `usable`, or the original
last-settlement scalar. Status is `observed`, `unknown`, or `not_applicable`
(legacy). The reader verifies the original RC/CR sequence, both sides' settlement
p50 values and scoredSettlement, and the rolling blocks through the final first
accepted window. `forwardCandidateOverReference`, `reverseCandidateOverReference`
and `settlements` describe those two actual orders. Missing or conflicting proof
does not invalidate otherwise usable baseline/correctness evidence under that
policy; the later same-source baseline exception is specified below.

`benchmarkDirectionFor(comparison, reference=1, {minimizesMetric=true,
inclusive=false, epsilon=0})` is a pure public condition reader. It returns
`satisfied | not_satisfied | unknown | legacy`, a reason, and the two observed
min/max ranges. These ranges are not confidence intervals and establish no
statistical significance or cross-run stability. A numeric condition needs both
orders on its same side, with equality and the existing arithmetic epsilon set
by the original caller policy. A strict current-best comparison needs separated
observed ranges; overlap is unknown. Inclusive no-regression still permits an
exact equal point, preserving the fixed suite rule. No new noise threshold,
sampling, retry, shape, or settlement limit is introduced.

Gate reasons `adoption.measurement_direction_unknown` and
`progress.measurement_direction_unknown` explain withheld directional claims;
they do not say the candidate has no gain. They reuse existing reference and
not_measured outcomes. Old persisted decisions and best records are not rewritten
or cleared. A paired best with only the historical scalar has unknown direction;
even if older raw arrays exist, this policy does not backfill its decision or
start a remeasurement. New same-condition evidence is needed for a new ordering.
Legacy/CPU records retain their original policy and explicitly lack ordered proof.

Policy `operator-studio.evidence-policy/2026-10-19` additionally checks baseline
null consistency after all existing paired source/run/task/semantic/package/
environment/testSpec bindings. Only `context.purpose === 'baseline'` with equal
actual candidateSourceDigest and oracleDigest requires the producer-owned
`measurementBinding.benchmarkEntrypoints` object. Its exact keys are
`candidate`, `reference`, `sharedInputs`: candidate is `run`, reference is the
actual `run`, `reference`, or `benchmark_reference`, and sharedInputs must be
true. Missing/malformed proof is `paired_baseline_entrypoints_unavailable`;
source equality alone never establishes equal timed callables. Different actual
entrypoints retain the original comparison without claiming an A/A control.

For equal entrypoints, `context.expectedMatrix` is the submitted host matrix.
Its root settleTolerance follows the existing sampler rule: a finite numeric
value strictly between 0 and 1, otherwise the existing 0.02 default. Pairing and
both side evidence tolerances must equal it or the reason is
`paired_baseline_tolerance_conflict`; a result cannot widen its own allowance.
A complete observed final ordered window is required, otherwise the reason is
`paired_baseline_null_witness_unavailable`. Both candidate/reference ratios r
must satisfy `abs(r - 1) / min(r, 1) <= tolerance`, using the original floating
point comparison without an added epsilon. Failure is
`paired_baseline_null_inconsistent`. All four reasons set usable=false and keep
the raw observations unchanged. The existing baseline projection withholds
completion and offers its existing retry action.

This exception tightens newly consumed paired same-source baselines, including
old raw evidence missing the new producer fact; no historical record or current
best is rewritten or backfilled. Other candidates, different-source comparisons
and no-pairing legacy behavior are unchanged. The field records callable and
shared profile input identity, not statistical confidence, source purity or a
claim that arbitrary code cannot inspect module state. No bias subtraction,
Gate threshold, settlement cap or budget changes.

Fresh producers may declare
`pairing.stoppingRule=baseline-null-consistent-first-window/v1` only when the
host derives baseline purpose, equal actual candidate/Oracle source digests and
exact `run/run/sharedInputs=true` timing facts. The reader requires the same
already-bound purpose/source/entrypoint proof before honoring that marker. An
unknown marker or a marker on another role/source rejects with the existing
paired_witness_unavailable; a different actual callable rejects with
paired_baseline_entrypoints_unavailable. The marker alone grants no authority.

For that branch only, every retained rolling block is recomputed using the
original three drift checks plus both null ratios under the same no-epsilon
tolerance. Earlier drift-only agreements can remain unqualified; the first
fully-qualified window must be the scored final window. Continuing after one,
altering prior summaries or stripping the marker from such a new sequence
leaves ordered evidence unavailable. All original per-side bounds, exact batch
statistics and last-batch scoring remain in force. Unmarked records retain the
original first-drift-agreement stopping rule and final-window A/A rejection,
including old failures; no archive is rewritten or newly qualified.
