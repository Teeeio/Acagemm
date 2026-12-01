# local-c500-runner diagnostics contract

An explicitly frozen `testSpec.funnel` may screen candidate tasks before full
measurement. Its shape is `{schemaVersion: 'operator-studio.test-funnel/v1',
lightPerformance: {profiles, warmup, repeats, maxCandidateOverReference}}`.
There is no default enablement. `profiles` contains unique fixed required Profile
names; invocation counts are explicit integers within the full recipe, and the
candidate/reference latency threshold is finite and greater than one. Baseline
tasks always run the full matrix. The existing package/static admission still
precedes this runner and does not generate a verdict.

The candidate first runs the enabled, nonempty frozen `correctness.prefix`, which
must be smaller than the full correctness set. A prefix failure remains the
original typed correctness failure. After a passed prefix, the same loaded
candidate and Oracle execute two interleaved RC/CR pairs per selected Profile,
using the adapter's protected timer and the separately declared light counts.
Only when **every selected Profile** has stable reference, candidate and ordered
ratio readings and both candidate/reference ratios strictly exceed the threshold
does the runner return `status=screened_out`. Valid but unstable/inconclusive
screening promotes to full testing. Nonpositive or incomplete measurements remain
typed invalid failures, without retry or timer fallback.

`screened_out` carries `correctness.status=partial`, `passed=false`, actual passed
prefix coverage, `failure=null`, `error=null`, `benchmark=[]`, and
`publishable=false`. It is not a correctness failure or a scored performance
result. `funnel` records the recipe, passed prefix, per-Profile paired evidence,
ratios, screening decision and durations as advisory observations. Promotion
continues the remaining correctness cases exactly once, then every original full
Profile with its original sampling/settlement recipe. The prefix is not rerun;
screening measurements cannot replace full measurements. Prefix/performance/full
work stays in the existing measurement process and original task deadline, with
no extra preparation, compilation process, queue task or agent wait between stages.
The `_screening_sample` adapter port isolates light sampling from formal counts.

Funnel wall times use `time.perf_counter()` and milliseconds: the existing
`quickCorrectness.durationMs` covers the passed prefix; `lightPerformance.durationMs`
covers Profile preparation and all screening pairs; `remainingCorrectness.durationMs`
covers only the subsequent correctness cases; `fullBenchmark.durationMs` covers
the original full benchmark call, including its input preparation, warmup and
settlements. Screening is excluded from the original `correctness.durationMs`.
Existing per-Profile screening durations remain available. These are elapsed
process wall times, not native kernel sums or speedup estimates. A stage is recorded
only after its call returns (including a returned correctness failure); stages not
run or interrupted before return have no duration field, rather than a fabricated
zero.

After all formal benchmark profiles finish, the shared engine atomically writes
`benchmark.json` (`operator-studio.benchmark-observations/v1`) before optional
diagnostics. It contains the actual correctness/benchmark readings, task binding
and environment, plus the same optional funnel observations and elapsed times,
with `status=observed` and `publishable=false`. This preserves
observations if later replay fails or the supervisor times out; it is not a
terminal task verdict and cannot bypass cancellation/release qualification.

The dedicated MetaX C500 adapter replaces the analysis and projection ports with
its bounded on-demand collector/parser. Its contract is in
`tools/metax-c500/README.md`; the legacy/shared-GPU collection behavior described
below is unchanged. Only the C500 adapter parses real vendor kernel metrics.

Reference-cache and mutation fingerprints copy tensor values into canonical
contiguous CPU storage before reading a flattened byte view. This supports
size-one strided tensors (where `contiguous()` can be a no-op), scalar and empty
inputs without modifying the original storage or shape. Shape/dtype metadata and
logical-value byte digests retain their existing meaning; cache identity and
correctness thresholds are not relaxed. Real CPU PyTorch regression coverage is
in `tests/runner-input-signature-test.py`, including cold/hit cache execution,
input-mutation rejection and explicit backend cache failure.

Cosine error uses float64 norm accumulation and first scales each nonzero vector
by its maximum absolute value, retaining the existing absolute-cosine convention.
Float32 norm rounding can otherwise exceed the fixed 1e-5 limit on long identical
vectors. A pair of all-zero
outputs has zero error; exactly one zero vector has error one. This avoids the
fixed epsilon's false failures on identical tiny values. Non-finite outputs fail
the diagnostic rather than yielding an ungraded NaN. Allclose, dtype/shape checks
and frozen cosine thresholds are unchanged. No case or Profile is removed.
`tests/runner-numeric-metrics-test.py` uses real CPU PyTorch to validate this;
the release failure-result suite also covers it with faithful epsilon fixtures.

The task preparation checker may call `_assert_output_close` and the read-only
tensor/shape validation helpers through a direct module load. That checks generated
inputs against this same numeric rule; it cannot mint a queue execution verdict.

New generic forms set `correctness.toleranceScope=output-dtype`: dict/list/tuple
outputs are compared leaf by leaf using each reference output's dtype override
(or frozen global atol/rtol), including the cosine limit on every tensor leaf.
Missing scope keeps legacy/fixed Profile case-dtype comparison unchanged.
Optional tensor `layout` is enforced for correctness and benchmark inputs and
candidate correctness outputs: contiguous, strided (any stride), channels_last
(rank 4), scalar (rank 0). Legacy declarations without layout are unchanged.

Runner progress records remain temporary-file + atomic replacement writes.
On Windows, `_write_runner_status` retries replacement denied with WinError
5/32/33 for at most one monotonic second, sleeping up to 25 ms between attempts.
The old complete JSON stays visible until the replacement succeeds. Persistent
denials and all other errors still propagate; there is no direct-write fallback,
success fabrication or budget renewal. The wait consumes the existing task and
Mission deadlines. Shared-GPU execution inherits this same progress writer.
`tests/local-c500-runner-contract-test.py` covers real Windows handles with and
without timely release, and unclassified errors on every platform.

`local-c500-runner.py` owns the fixed Correctness/Benchmark matrix and the
optional mcTracer/mcProfiler diagnostic collection. `local-shared-gpu-runner.py`
reuses the same `_run` path and replaces the hardware probe, input-device
preparation and benchmark timer, so this diagnostic contract applies to both backends. The
existing real tool invocation entry points
(`OPERATOR_LOCAL_C500_MCTRACER_COMMAND` / `OPERATOR_LOCAL_C500_MCPROFILER_COMMAND`
and the `mctracer` / `mcProfiler` binaries on `PATH`) are preserved unchanged.

The adapter port `_prepare_inputs(inputs, torch)` is identity by default. The
correctness engine calls it once after each trusted case factory and before
reference-cache lookup; the benchmark engine calls it once after each profile
factory and before its shared candidate/reference settling schedule. The same
prepared profile object reaches both timed roles and all settlements. Device
preparation failures produce `OPERATOR_INPUT_DEVICE_INVALID`, role `backend`;
the original cases, shape/dtype checks, cache identity and sampling budgets are
unchanged. A trusted adapter `DeviceContractError` during benchmark preserves
passed correctness and writes a typed backend failure, never a timing verdict.

## `OPERATOR_DIAGNOSTICS_MODE`

Accepted values: `unavailable` (default) and `mock`. Any other non-empty value
raises an explicit error before correctness or benchmark work starts; an unset
or empty value is the default `unavailable`. The value is recorded as
`environment.diagnosticsMode`.

Exact priority when collecting one diagnostic:

1. `mock`: produce a simulated record only. No process is spawned, even when a
   command is configured or the tool is on `PATH`.
2. a command is configured via `OPERATOR_LOCAL_C500_MCTRACER_COMMAND` /
   `OPERATOR_LOCAL_C500_MCPROFILER_COMMAND`, or the tool is on `PATH`: keep the
   real invocation.
3. neither exists: return `unavailable` without inventing content.

`mock` is therefore never a downgrade of a real run, and `unavailable` never
suppresses a real tool that is actually present.

## Collection record (`_analysis_tool`)

| status | source | meaning |
|---|---|---|
| `completed` | `tool` | a real process ran and exited 0 |
| `failed` | `tool` | a real process ran and exited non-zero, or invocation failed |
| `unavailable` | `unavailable` | no command configured and no tool on `PATH` |
| `mocked` | `mock` | simulation only; `simulated=true`, `real=false`, no process |

Raw `stdout.txt` / `stderr.txt` and the artifact directory are always written
under `analysis/<tool>/` and their paths stay in the record for a future real
parser. The record also carries `tool`, `attempted`, `command`, `exitCode`,
`durationMs` and byte counts.

`_analysis_tool(..., mode=...)` validates an explicit optional `mode` against
the same `unavailable|mock` allow-list as the environment variable; an illegal
mode raises instead of silently falling through to a real invocation.

## Result projection (`_diagnostic_result(kind, collection, binding)`)

Pure, testable projection. `kind` is `tracer` or `profiler`; `collection` is an
`_analysis_tool` record; `binding` is
`{candidateDigest, runId, taskId, sourceRunId, semanticDigest}`.

- `format`: `operator-trace/v1` for tracer, `operator-profile/v1` for profiler.
- `status` / `source` / `simulated`: copied from the collection, with two
  conservative rules. (1) Mock provenance wins over a contradictory status: an
  explicit `source=mock` or `simulated=true` is always normalized to
  `status=mocked` / `source=mock` / `simulated=true`, whatever the incoming
  status was. (2) A `completed`/`failed` record without a `source` cannot prove
  a real collection, so it is reported as `source=unknown` rather than promoted
  to `tool`; only a real record that explicitly declares `source=tool` is a real
  tool execution. `mocked` is never rewritten to `completed`.
- `binding`: projected verbatim from the task's real fields
  (`task.candidate.digest`, `task.payload.requestId`, `task.taskId`,
  `task.candidate.sourceRunId`, `task.semanticSnapshot.digest` or
  `payload.semanticBinding.semanticDigest`). `runId` is the benchmark-command
  `requestId` (the queue run identity); the backend `taskId` is a different
  identity and is never substituted for it. A missing field stays `null`;
  nothing is filled from the current time, a benchmark number or a guessed
  default.
- `events` (tracer) / `metrics` (profiler): always `[]` / `{}` until a real
  parser consumes the retained raw output. A successful tool exit only proves
  the collection command ran. Tool-process events and benchmark `p50`/`p95` are
  never written as diagnostic content; benchmark timings stay in `benchmark[]`.
- `diagnostics`: the collection error plus an explicit note for
  `mocked` / `unavailable` / `unknown` / `completed` / `failed` explaining what
  the status does and does not prove.
- `artifacts`: the raw collection record (tool, command, artifactDir, raw
  stdout/stderr paths, exit code, duration); its `simulated` flag is kept
  consistent with the normalized verdict.

## Settled scored reading

A warmup count alone does not make the scored profile reproducible. The scored
profile is measured first in a fresh process, so its reading depends on whether
that process caught a boosted clock: the same frozen artifact was observed
reading anywhere from 9.216 to 17.376 microseconds across identical fresh
processes, while the second profile read bit-identically every time. Two
artifacts that are reproducibly ~40% apart were therefore recorded as an
identical tie, and a real gain was reported as no gain.

`_settle_measurements(sample_settlement, tolerance, max_settlements)` takes whole
settlements of one profile — each with its own warmup and the declared repeats —
until two consecutive ones agree within `tolerance` relative to the smaller of
the two, then scores the last one. The tolerance is relative to the smaller
reading so that agreement does not depend on which was measured first, and a
non-positive reading never settles. The policy comes from the frozen test matrix
(`matrix.settleTolerance`, `matrix.maxSettlements`, defaulting to `0.02` and `8`;
the contract that declares them is `client-runtime/test-spec.mjs`) and only the
declared settlement is ever scored — the loop never scores a cheaper probe.

Reaching the cap without agreement is not a pass and not a failure: it is the
runner reporting that the reading did not settle. Each `benchmark[]` row carries
`settled` and `settlements` so that a consumer cannot read the number as if it
had. The Accept Gate refuses to render a performance verdict on `settled=false`,
and the baseline recording refuses to anchor a Mission to one. Cost: a scored
profile normally takes two settlements (worst case `maxSettlements`) instead of
one.

For formal reference/candidate comparisons, `_benchmark_pair` schedules fixed
RC, CR, RC, CR pairs (R=reference, C=candidate). After each complete pair from the
second onward, it checks the latest two consecutive settlements on each side:
[1,2], [2,3], and so on. Each four-batch window is ABBA or BAAB; neither invocation
order is omitted. Each existing hardware sampler still receives
`max_settlements=1`, with its full warmup, repeats and units unchanged. The two
reference p50s, two candidate p50s and RC/CR speedup ratios must all agree within
the same frozen tolerance, relative to their smaller positive value. Nonfinite
or nonpositive values cannot qualify. The first acceptable window stops sampling,
regardless of its speedup magnitude; there is no best-ratio or nearest-to-one
selection. Each side's last complete batch remains its score, not an average of
batch percentiles.

This uses two batches per side at minimum, and at most the existing per-side
`maxSettlements`. Odd caps such as 3/5/7 are used without rounding or enlargement;
a cap of one cannot qualify. The maximum sampling cost is unchanged. Drift
rejection may consume more of the existing allowance than independent settlement
did; no latency/cost saving is claimed. All earlier failed windows remain in
evidence. A backend exception propagates immediately, with no scheduler retry
or candidate fallback. The standalone sampler/diagnostic policy is unchanged.
Rolling adds checks omitted by the former disjoint windows. This conditional
local stopping rule is not a confidence test or cross-run stability guarantee;
historical records retain their original protocol and verdicts.

## Terminal correctness and result persistence

`_run` persists a structured terminal state for every outcome instead of leaving
only stderr. `correctness.json` and `result.json` are each written with a
temporary file plus `os.replace` in the destination directory; a direct write of
either final path (including an atomic replace followed by a plain overwrite) is
not allowed. A failed execution carries `status=failed`, `benchmark=[]`,
`publishable=false`, the retained `environment` and, when the task provides it,
the admitted `executionPackage` binding.

`_run_correctness` returns the typed correctness contract
(`docs/development/FAILED_EXECUTION_FEEDBACK_ACCEPTANCE.md`):

- `status=passed|failed`, `passed=true|false`; `total` stays the requested case
  count and is never lowered to the attempted prefix.
- `executedCases`/`passedCases` count real attempted/passed cases;
  `caseResults` is the actual early-stop prefix, `failedCase` is one-based and
  `failedCaseName`/`failedCaseCategory` identify the real case.
- Each failed case carries `error` (the real message string) and `failure` (the
  typed first failure); `correctness.failure` and `result.error` are that same
  typed value, and preceding successful cases stay in `caseResults`.

Frozen neutral codes for this base path: `OPERATOR_CORRECTNESS_MISMATCH`
(phase `correctness`, role `candidate`) for an oracle comparison mismatch
including an output shape/type/numeric/cosine failure, `OPERATOR_CANDIDATE_EXCEPTION`
(phase `correctness`, role `candidate`) when `candidate.run` throws (the case was
attempted, never `not_run`), and `OPERATOR_ORACLE_EXCEPTION` (phase
`correctness`, role `oracle`) when oracle input generation (including a throwing
`make_inputs`) or `reference` throws. A reference-cache failure is backend
infrastructure, not an operator failure: it keeps the passed prefix with
`OPERATOR_REFERENCE_CACHE_FAILURE` at role `backend`.

Declared tensor contract (`correctness.tensors`, frozen from the mission's
semantic inputs/outputs): every generated case's inputs must match the declared
names, dtypes and ranks, with integer dims exact and each named dim one value
across the case (a Python number satisfies a declared 0-d tensor). A mismatch
in what the independent baseline generates is a baseline contract error,
`OPERATOR_INPUT_CONTRACT_MISMATCH` at role `oracle`. A candidate that modifies
its inputs, or whose outputs miss the declared count, names, dtypes or dim
bindings, fails `OPERATOR_CORRECTNESS_MISMATCH` at role `candidate` with the
message prefixed `input_mutated:` or `output_contract:`. Benchmark profile
inputs are checked the same way and a mismatch raises the benchmark shape error
(`OPERATOR_BENCHMARK_SHAPE_MISMATCH`, role `oracle`). A malformed tensor spec is refused in
preflight. Per-dtype `dtypeTolerance` and `requireCosDiffBelow` are passed
through from the fixed profile or mission spec unchanged.

Each stage of a selected named case preserves that case's index and the
already-observed prefix. Input generation and dtype resolution run under the
oracle role; output diagnostics and the comparison run under the candidate role,
so a shape/type error in the numeric difference is a candidate correctness
mismatch and never a generic outer `OPERATOR_ORACLE_EXCEPTION` or `not_run`.
Numeric diagnostics that were not really computed stay `null`, never a
fabricated `0`; only a known empty tensor pair keeps its actual zero difference.

A benchmark-stage exception after correctness passed preserves the passed
correctness (`correctness.failure`/`correctness.error` stay `null`) and records a
`phase=benchmark`, `role=backend` error; it is never relabeled as a correctness
mismatch. The passed `correctness.json` is written atomically as soon as
correctness completes, before any benchmark work starts, so the observed facts
survive a later benchmark failure. Preflight, task/matrix (including a malformed
`testSpec`/tolerance), module-load and hardware-probe failures persist a
structured failed record with an accurate phase/role and a `not_run` correctness
(requested total when matrix metadata was parsed); a missing probe is never
replaced by current-host/default metadata.

## Evidence rule

`format` validity does not imply `available`, and `available` does not imply
`evidenceEligible`. A rule that requires real diagnostic evidence must check
that the status is a real completion, the source is not `mock`, the binding
matches the current candidate and run, and the actual content satisfies that
diagnostic rule. Values that arrive with `simulated=true` / `source=mock`
never qualify, regardless of their content.

## Retained measurement evidence

The opt-in MCPTI channel selects `task.metric=kernel_sum_mean_us` together with
the exact `testSpec.benchmark.measurement` descriptor:
`{schemaVersion:"operator-studio.benchmark-measurement/v1",
timeScope:"kernel-duration-sum-per-invocation",statistic:"arithmetic-mean",
unit:"us",backend:"mcpti"}`. Task preflight rejects either half without the
other or a different descriptor. The protected MetaX adapter must independently
select and supply this timer; a task declaration cannot convert Event results.

This channel uses `_settle_measurements(..., measurement=descriptor)` and the
same optional keyword through `_benchmark_inputs` / `_benchmark_pair`.
The adapter's actual 200 per-invocation integer kernel-duration sums produce
`valueUs=sum(sumNs)/(200*1000)`. The shared engine uses that explicit scalar for
settling, RC/CR ratios, baseline-null consistency and the last scored batch.
It does not recompute the native activity, nor label a mean as `p50Us`.
Secondary `p50Us/p95Us/minUs/maxUs` remain truthful kernel-sum distribution
statistics. Mean evidence is `operator-studio.measurement-evidence/v2`, method
`consecutive-settlement-arithmetic-mean`, with the exact `measurement` descriptor;
each settlement and pairing sequence uses `valueUs`. A reference keeps its own
`valueUs` and complete evidence. `_benchmark_inputs` names the intermediate
reference scalar `referenceValueUs`; final public `value/referenceValue` use it
and the candidate mean, with an explicit top-level `measurement`.

`_measurement_summary(stats, measurement)` is the compact trusted adapter
boundary: it rejects mixed legacy/native descriptors, timer kinds and evidence
versions/methods. Native summaries preserve the original distribution fields,
`valueUs`, `measurement`, `timing`, `eventObservation`, `hostObservation` and
`activityEvidence`. Event and full invocation host-wall observations are
separate from the score; large arrays and raw API/activity records stay in the
adapter's private artifacts. Missing or conflicting native data never falls
back to an Event/P50 score. Native completeness, integer mean reconstruction and
original resource release remain adapter/coordinator checks, not a new workflow.

Unset measurement keeps the original v1 P50 fields and public row shape. Both
channels retain the existing alternating order, first complete usable rolling
window, exact tolerance, per-role cap, same-source null rule, warmup/repeats and
deadline. This implementation is not native timer or hardware qualification.
Targeted CPU verification on 2026-10-29 uses
`python -B tests/local-c500-runner-contract-test.py`: explicit mean versus P50,
first-window/null stopping, mismatched-channel refusal, the real task-to-public
result producer and legacy row regression. Existing correctness/profile and
atomic status tests run in the same module; no GPU/model/API is called.

Legacy benchmark rows retain min, max and measurementEvidence using the existing
operator-studio.measurement-evidence/v1 schema. Every full batch retains p50Us,
p95Us, minUs, maxUs, samples, warmup and supplied timing metadata. The 1-based
scoredSettlement still identifies the last complete batch, not an average of
batch percentiles. CrossRunComparability remains unknown: local agreement does
not establish cross-process reproducibility, narrow tails or stable causal gain.
The legacy Triton sampler uses milliseconds for warmup/repeats; device Event
samplers retain their existing invocation-count units.

Formal reference/candidate comparison uses _benchmark_pair with fixed alternating
RC/CR pairs. Each call uses the existing sampler with max_settlements=1 and
unchanged full warmup/repeats. Every complete pair n>=2 checks [n-1,n], an ABBA
or BAAB window. Qualification still requires positive finite p50s and agreement
between reference batches, candidate batches and forward/reverse speedup ratios,
all under the frozen settleTolerance relative to the smaller value. A side can
be settled while the pair is unusable. The earliest qualifying window stops
sampling and scores the latest actual batch on each side.

measurementEvidence.pairing retains method=interleaved-abba and adds
windowing=rolling-consecutive-pairs. sequence records actual ordered batches;
blocks records every tested [n-1,n] window (n-1 entries after n pairs), including
all earlier failed windows. forwardSpeedup always means the actual RC pair and
reverseSpeedup the CR pair, including when the CR pair came first. The remaining
tolerance, withinPairAgreement and failureReason fields keep their meanings.
referenceMeasurement retains its full batch history. comparisonUsable=true
requires this pair witness; otherwise speedup=null while raw readings remain.
Historical records are neither backfilled nor promoted to this protocol.

Sampling cost: two full batches per side minimum, at most the existing
maxSettlements (default eight). Odd caps are fully available but never enlarged;
a cap of one yields one reading per side and cannot qualify. More rolling
windows may admit an accidental local agreement; this is not a confidence bound,
a cross-run stability claim or a choice of the most favorable ratio. Backend
exceptions propagate without retry/fallback. Standalone/diagnostic settlement,
frozen baseline identity, matrices, retry budgets, publication constraints and
the shared serialized queue remain unchanged.

The formal producer adds `measurementBinding` after the unchanged common
`_benchmark_inputs` path completes: actual candidate/oracle SHA256 digests, the
existing `_diagnostics_binding(task)`, and `benchmarkEntrypoints` with exactly
`candidate`, `reference`, `sharedInputs`. The small trusted adapter port
`_benchmark_entrypoints()` defaults to `{candidate: "run", reference: "run",
sharedInputs: true}`. Adapters that map the reference callable must override this
port using their host-owned selected function name; task fields and operator
module attributes do not supply the statement. The common engine supplies the
same checked profile input object to both roles. The formal result and the
pre-diagnostic benchmark observation retain the same binding.

Fresh `payload.purpose=baseline` measurements with equal actual entrypoint-file
SHA256 and exact trusted `{candidate:"run",reference:"run",sharedInputs:true}`
add the existing public reader's null-consistency condition to stopping.
`_run` derives the internal `require_null_comparison` argument from those host
facts before the existing `_benchmark_inputs` pass; submitted flags and operator
attributes do not select it. Its default is false. Actual different reference
entrypoints and different source bytes retain the original stopping rule.

Only this branch emits `pairing.stoppingRule=
baseline-null-consistent-first-window/v1`. Each rolling window must satisfy the
original three drift conditions and both actual candidate/reference ratios r
must satisfy `abs(r-1)/min(r,1) <= settleTolerance`, without an epsilon. Stable
but biased A/A windows remain in sequence/blocks with comparisonUsable=false;
the first fully qualified window stops the same sampler. No fastest/nearest
historical window is chosen. A remaining biased final window at the original
cap stays unusable, with paired_baseline_null_inconsistent when its drift alone
agreed. Warmup, repeats, per-role cap, task deadline and last-batch scoring do
not change. The existing MetaX wrapper forwards this option through `**opts`;
it adds no sampler or workflow. This does not establish that real-device noise
will recover inside the allowance. Unmarked historical evidence retains its
old stopping and consumer rejection semantics, without backfill or regrading.

This is an identity fact, not an additional sampler, null test or Gate. Original
RC/CR order, first agreement stopping, tolerance/default, max settlements and
sampling remain unchanged. Failure before formal completion does not manufacture
this fact. Whether a same-source/same-entrypoint baseline is null-consistent is
read by the public evidence decision after all original identity checks.
