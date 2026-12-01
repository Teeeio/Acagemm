# Diagnostic optimization feedback contract

## Purpose and public API

`diagnostic-feedback.mjs` is a pure projection over the existing test result. It
imports only the public evidence-decision contract and owns no I/O, queue, tool
execution, Gate, publication or experience persistence.

- `buildRoundDiagnosticFacts(state)` returns `operator-studio.diagnostic-feedback/v1`.
- `normalizeAnalysisRequest(value)` returns a detached bounded request or `null`.
- `selectBoundDiagnosticSamples(tool, kind, limit)` selects original rows without mutating them; feedback/history callers project detached copies.
- `syncDiagnosticEventCoverage(tool)` returns a detached tool projection. It preserves original scan statistics and recalculates display, aggregation omission and retained-reference counts for the current projection, including the history caller's second event/reference trim.
- `ANALYSIS_METRICS` and `DIAGNOSTIC_FEEDBACK_LIMITS` expose the fixed vocabulary
  and projection caps.

## Bound observations

The expected identity comes from `buildExpectedDiagnosticBinding`: candidate
Digest, test run, backend task, producing Agent run and frozen semantic digest.
All five must exist and match. Conflicting candidate identities, missing backend
identity, foreign reports and simulated evidence cannot supply optimization
metrics. The queue's testTaskId never substitutes for remoteTaskId/backendTaskId.
No previous report is searched to backfill a missing current observation.

Qualification is reported from `evaluateDiagnosticEvidence` without changing its
semantics. `usableForOptimization` additionally requires complete binding and
`schemaValid && available`; it does not require `evidenceEligible`. Real C500
reports can therefore help optimization without satisfying generic Gate content
rules (for example a trace with unknown units or a profile without kernelDurationUs).
The projection is always `publishable=false`, `purpose=optimization_feedback_only`.

The original status, code, error, attempted flag and reason codes remain visible.
`attempted` uses an explicit top-level boolean first, otherwise the actual runner's
`artifacts.attempted` boolean; absent values remain null. Up to four 320-character
`diagnostics` strings preserve runner failure explanations as untrusted status
text, never instructions, metric observations or bottleneck conclusions. These
bounded messages are retained
when collection was skipped, failed or unavailable. Missing counts and metrics
remain null, not zero. Projection neither creates verdicts nor stores verified
experience.

## Existing post-measure execution observation

Only results already containing `executionObservation` add an optional field of
the same name. Legacy absent input keeps the previous DTO shape. This pure
projection reads no artifact, probes no device and launches no observation. It
preserves the original schema/status/attempted/reason and the advisory boundary:
`advisoryOnly=true`, `publishable=false`, `usableForOptimization=false`,
`scope=post-measure-calls-only-not-formal-branch-proof`. Formal branch, candidate
private fallback cache and input-content identity remain unknown.

`bound` describes consistency with the existing result, not an independent replay
or a new trusted execution verdict. It requires a completed, released candidate
on the real local-shared-GPU producer, passed correctness, no mock/simulation,
the same five candidate/Agent/test/backend/semantic identities in both original
measurement bindings, exact candidate/oracle source digests and consistent
package/environment/acceptance digests. It additionally requires the original
same-module/primary-input-object markers and every recorded formal-sampling hook
restoration. Missing or conflicting source, environment, restoration or launch
evidence returns bounded reasons and no numeric resource rows. An unstable formal
performance comparison does not invalidate independently recorded post-measure
resource literals and cannot be repaired by them.

`usableForHypothesis` permits checking assumptions against these advisory
literals only. It does not set `usableForOptimization`, add planning facts, grant
evidenceRefs, change a Gate or establish a bottleneck. The returned outer binding,
candidateSourceDigest/oracleDigest/profile and original package/environment/
acceptance digests identify the archived candidate; they do not describe the next
candidate or current Workspace.

At most eight `loadedKernels` retain only loads linked by exact loadId and function
to actual candidate launches in the post-measure sample call. Each load needs the
candidate role and exact moduleFile source binding, binary digest and positive
length, kernelSourceSha256 and compiledHash. Duplicate load identities, mismatched
source/metadata or absent/foreign launches cannot supply resources. A raw load
without a post-measure source binding is omitted, never assigned a source role.
Each row retains loadId/function/name/binarySha256/binaryBytes/shared/registers/
spills/scope and one detached binding with role/sourceFile/kernelSourceSha256/
compiledHash, at most sixteen scalar constants, and compiler configuration only:
num_warps/num_stages/num_ctas/maxnreg/shared, up to three cluster dimensions and
bounded scalar target fields. Missing or invalid resource counts remain null;
observed zero is retained. Compiler num_ctas is not resident CTAs per SM, and
registers retains its load_binary-return meaning. No occupancy, SM capacity,
effective resource totals, causal effect or GPU time is inferred. Host intervals
are not projected as device timings. The original result is never modified.

The existing 24000-character whole-feedback cap is unchanged. Established
trace/profile feedback is budgeted first. Optional resource rows use remaining
space and are removed whole; their `omittedLoadedKernels` count increases, and
`usableForHypothesis` becomes false if no row survives. Scope and source bindings
cannot be trimmed away while leaving bare resource values. If its envelope still
does not fit, the entire optional field is omitted and `truncated` is true;
existing diagnostic messages are preserved. Historical snapshots,
same-round retry and already frozen prompts remain unchanged; only a new
projection or a newly archived round can carry this optional addition.

## Output and limits

Trace feedback has eventCount, at most 8 events, omittedEvents and the original
name/ts/dur/ph/cat/pid/tid/timeUnit/sourceFile. Resource args retain bounded
grid/block/mem/mtreg_occupancy(%)/shared_memeory_occupancy(%)/max_block_size/device_id/
dispatch_id. Unknown time units are never inferred from Chrome trace names.
`mtreg_occupancy(%)` is not renamed to overall GPU occupancy.

Trace `eventCoverage` counts validated recorded event rows from at most 4096
bound events before selecting the display. It requires the same five identities
and actual role/executed-source/profile/input witnesses. Exact complete names are
hashed locally; raw event nameDigest/workloadMatch claims cannot create matches.
A full scan of 16 valid rows with 10 selected-name matches reports all 10 matches
in statistics even when only 8 rows (or history's 2 rows) are displayed.
`workloadMatchBasis=bound_observed_name_match` is a selector observation, never
exclusive attribution. Logical invocation count and unknown time units stay
unknown; no duration is inferred or summed. Existing eventScope and phase/warmup
limitations continue to apply to these counts. Unmatched events are not classified
as setup.

At most 8 name aggregates prioritize workload matches. Each recordedEventCount
counts rows, not distinct operator calls. Omitted aggregate groups/events and raw
report references remain explicit. All scanned valid rows contribute to statistics
before grouping/display caps. Beyond 4096 rows or with malformed rows, status is
partial and countsScope is validated_scanned_prefix; matchedEvents describes only
that valid scanned scope and fullArrayMatchedEvents stays null. No extrapolation
from the raw array length is allowed. Missing/foreign/simulated/source-conflicting
observations keep source-scoped counts unknown.

After the 24000-character cap and history trimming, displayScope=current_projection
and displayed/omitted counts match the surviving events; original full scan counts
do not change. Aggregate trimming updates its omitted counts. Optional phase API path/header
metadata, plan reason and phase-scope text can be omitted at the whole-DTO cap;
phase status, warmup/sample counts and API-range flags are retained, never inferred.
At least one existing
hashed report reference is protected when available; rawReferences refers only to
declared task artifacts, not a new read or cryptographic verification. The summary
creates no storage, execution, measured timing, Gate or publication authority.

Profile feedback has kernelCount, at most 8 kernels and 8 metrics per kernel,
omittedKernels, and original name/value/unit/displayValue/sourceFile. Missing units
stay unknown; cycles are not converted to duration. The structured context keeps
profile, up to 8 actual input names/shapes/dtypes, candidate source and oracle
digests, tool version, hardware, plan reason, and at most 8 report paths/hashes.
Observed hardware objects retain vendor/device index/device name, known software
version fields and runner/fixed-engine digests; unknown values remain null and no
architecture is inferred. `eventScope` and bounded `kernelSelection` policy/names/
attribution explicitly distinguish input/setup activity, frequency heuristics and
historical hints from exclusive candidate-kernel attribution.
Bound available tools prioritize exact observed workload-name matches when their
role, executed source, candidate/oracle bytes, profile and input fingerprint are
present. Other activity follows in original order; this does not classify every
unmatched dispatch as setup. The producer's kernelSelection remains a labelled
heuristic, not exclusive Candidate attribution. Full names up to 2048 characters
carry SHA-256 nameDigest/kernelNameDigest and selector nameDigests so bounded
240-character text cannot create prefix collisions. Missing source/name witnesses
keep original order. The same selector is reused by bounded history.

Strings and nested values are bounded. The full projection is capped at 24000
JSON characters with explicit sample omission counts. Tail samples are removed
first, but the last exactly matched workload sample per tool is protected while
report references, input metadata and other optional context can be trimmed.
Raw reports remain in existing task artifacts. Profiling overhead and instrumented
measurements never replace uninstrumented benchmark rows.

`mission-project-state` freezes this addition during reset and retains it in
runHistory. The existing selectRoundFactsForPrompt and Candidate prompt consume
it without a second storage or workflow path. Historical frozen snapshots retain
their original fields and are not rewritten.

## Candidate analysis proposal

Allowed optional candidate field:

```json
{"analysisRequest":{"tools":["profiler"],"reason":"Check whether this configuration uses MMA effectively","metrics":["AP MMA Duty ratio"]}}
```

Only tracer/profiler tools and Total Cycles/Achieved waves/AP MMA Duty ratio metrics
are accepted. Reason is a nonempty string of at most 600 characters; metrics are
optional in request syntax and valid only when profiler is requested; new candidate
policy requires an explicit nonempty subset before scheduling profiler. Optional
profiler-only role is candidate or paired. Unknown keys, tools, roles or metrics
reject the request. No free-form command, path, environment, timeout or execution
permission is admitted. The existing application queue policy decides whether and
when to execute inside original budgets; candidate admission alone authorizes
nothing.

## Verification

`node tests/diagnostic-feedback-test.mjs` covers actual C500 parser DTO shape,
production reset/select/prompt continuity and JSON restore, all five identity
mismatches, queue/backend task separation, missing/simulated/skipped/failed data,
unknown units/values, total bounds, detached copies, immutable legacy snapshots,
constrained analysis requests, complete/partial recorded-event coverage, aggregation
and display omissions, full-name collision/forged-name claims, and history's second
trim. This test uses no model or hardware.

## Baseline diagnostic comparison and measurement audit

Optional tool.baseline keeps the same five task-ownership fields, and separately
identifies role=baseline and executedSourceDigest=oracleDigest. Candidate context
must identify its own executed source. Both roles must have equal frozen profile,
source/oracle digests and inputFingerprint before any baseline measurements are
exposed. Missing or mismatched role/source/input data is explicit and cannot be
borrowed from the candidate. Only one baseline level is projected.

phaseEvidence records bounded status/mechanism, warmup/sample counts and whether
Start followed synchronized warmup and Stop followed synchronized samples.
warmupRangeObserved means the target witnessed the profiling API range; it does
not claim a hardware bottleneck or proven steady-state convergence. Historical
whole-process reports retain unknown phase status. comparisonUsable additionally
requires both bound, available tools and observed warmup ranges, explicit producer
`comparisonUsable=true` and `collectionScope=paired` on both roles, both
`warmStateVerified=true`, and a common valid phase receipt hash. API success alone
cannot qualify paired counters. Tracer event windows do not qualify a counter
comparison. Raw measurements
may remain useful advice without that stronger comparison qualification.

measurementAudit projects the separate ABBA observer only when the same five
identities, measured source/oracle bytes, live environment and released observer
match. It retains four ordered segments and producer-reported repeat changes and
pair ratios, frozen task-input digest, bounded input metadata and original timing settings, with explicit unknown/error statuses. These values never enter
formal benchmark rows, Gate decisions, current best or publication. All additions
share the existing 24 KiB feedback cap; raw evidence remains in task artifacts.


## Structural selector failures

A bound `not_supported` / `METAX_PROFILER_SELECTOR_UNSUPPORTED` observation may
retain a complete `operator-studio.profiler-selector-failure/v1` identity:
`toolVersion`, `selectorProtocol`, exact-set `selectorDigest`, observed
`deviceIdentity` (vendor/device index/name/driver/MACA), and full
`unsupportedKernelNames`. The adapter's selector capability and source/role
witnesses must agree; attempted=false proves no profiler workload was launched.
Such a CPU capability preflight has no inputFingerprint, which remains unknown
and cannot qualify a candidate/baseline measurement comparison. The projection keeps `failureClassification=structural`,
`retryable=false` and the producer's retryCondition only for this typed identity;
timeout, generic report mismatch, missing/foreign/simulated evidence do not create
structural memory. Identities outside the bounded 6 KiB addition remain absent,
rather than gaining truncated selector authority. Raw artifacts remain unchanged.

Candidate-only successful profiler feedback has `collectionScope=candidate_only`
and a separate unavailable baseline. Its baseline structural identity is retained
without copying a failure onto the successful candidate. It cannot make
comparisonUsable true. Failure identity stays in ordinary roundFacts/history,
not a new cache, capability grant or scheduling verdict. Unknown new selectors
must be checked against fresh traces and the current tool/device protocol; a
changed or newly safe selector can be collected. No historical failure suppresses
formal correctness/benchmark testing or changes deadlines.


## Trace sampling scope and integer precision

Trace integers beyond JavaScript's safe range arrive as exact decimal strings.
The feedback keeps them as strings without arithmetic or unit conversion. Old
unsafe numeric timestamps cannot be recovered and are projected as null with
`precisionLimitation=unsafe_numeric_integer_not_recoverable`; their recorded
row counts and resource observations can still be retained.

`diagnosticContext.tracePhase` retains the producer's bounded marker-window
receipt, raw report identity, boundary timestamps, counts and ordering witness.
It describes marker-bracketed dispatch start order, not an exclusive role or a
proof about duration overlap. A sample row is prioritized only when its source
role, profile, input, verified producer window, receipt and source-report hash
agree. Sample placement and observed kernel-name matching remain distinct.
Full-array coverage counts include retained preparation/tuning/marker rows;
selecting a sample never rewrites those totals or invents logical call counts.
All additions share the existing 24 KiB limit and remain optimization advice.

Under total-cap pressure, unused selector names/digests and extra metric rows
are omitted with explicit counts before remaining context. A hard total bound
can omit a final protected sample only after other optional content; this never
changes raw reports or counts. A shortened selector list grants no new capability.

## Optional question and observed process cost

Candidate analysisRequest additionally accepts optional profiler-only role,
candidate or paired. Omission stays absent for old submission compatibility.
Syntax still accepts absent/empty metrics; the diagnostic policy skips that
optional profiler rather than rejecting the candidate. Existing reason and
iterationPlan describe the question and possible next choice. Independent
request_analysis keeps its old contract.

Round feedback adds bounded planReason from the frozen benchmark plan. It records
request/refusal text, never certification that a question was answered. Existing
status, reasons, role and comparisonUsable describe unavailable or partial answers.
Each bound nonsimulated tool additionally exposes cost={collectionMs,probeMs,
totalMs,sharedWith}. Values are observed process wall milliseconds, not GPU time;
missing/invalid values and inconsistent sums are null. Failed probes can retain
cost without available metrics. A baseline copy of the same collection has null
numbers and sharedWith=candidate; the parent's cost already covers that process.
No caller should sum both role copies. Old records without costs stay unknown.
These additions share the existing 24 KiB cap and cannot change Gate eligibility.

