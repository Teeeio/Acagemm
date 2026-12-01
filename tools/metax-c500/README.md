# MetaX C500 runner contract

During `prepare-package`, exceptions at the actual candidate `run(inputs)` and
its device synchronization become `METAX_C500_CANDIDATE_PREPARATION_FAILED`,
`phase=build`, `role=candidate`. Oracle input construction/probe failures keep
their original roles. This attribution supplies advisory diagnostics only;
benchmark methods and correctness/Gate semantics are unchanged.

`runner.py` is the C500-only execution adapter. It reuses `tools/local-c500-runner.py`
by importing its correctness, shape/dtype, prefix, reference-cache, settlement,
diagnostic projection and atomic-result engine. The shared source persists raw
benchmark observations before optional analysis;
these helper calls are an explicitly documented adapter dependency. It does not
implement a separate Mission, queue, Gate or iteration workflow.

Modes: `--stage probe` returns observed Linux/SMI/MetaX Torch/MACA/driver versions and
checks Event/record/synchronize/elapsed_time. `--stage prepare-package` loads the
frozen independent Oracle and candidate and invokes one Oracle-owned benchmark input
to force lazy build/load. It issues no correctness verdict and no release receipt.
During this stage, Python stdout from probing, imports and the first candidate call
is redirected to stderr and retained by the supervisor. Stdout contains only the
single terminal JSON record. Exceptions keep the existing failure record and
nonzero exit; log text, including JSON-looking library output, cannot become success.
The optional host-owned fd3 observation remains separate and unchanged.
Normal `run` uses the existing owned-task environment variables and base full runner.
The production `run` entry is a lightweight coordinator that never imports Torch.
It first launches `--stage measurement` in the same supervisor-owned process tree.
That child performs the full correctness/benchmark matrix, or the optional
candidate funnel described below, and writes its
terminal record to the private `measurement-phase/result.json`. Only its zero exit,
confirmed subtree release, completed measurements and exact source/Oracle/task
binding permit diagnostics. The child process exits before a diagnostic target
loads Torch, avoiding simultaneous measurement and profiling Torch allocations.
The final public result is atomically written by the coordinator; private raw
readings never substitute for a successful child exit. Every phase uses the same
original task deadline; no extra queue or supervisor is introduced.

Optional candidate screening uses the shared engine's explicit
`testSpec.funnel` contract in `tools/local-c500-runner.md`. The static/AST package
check and existing supervised prepare/build admission are reused unchanged.
Inside the measurement child, passed prefix -> light performance -> remaining
correctness -> full benchmark uses the same loaded package and process. There is
no extra prepare, compile/load child or agent pause between light and full stages.
The existing prepare-to-measurement process boundary remains; this does not claim
that all vendor compile caches are shared between those original processes.

The dedicated `_screening_sample` port uses `benchmark_one` with exact light
invocation counts and the **same** protected Event/native MCPTI timer selection.
Formal `_benchmark_one` still enforces the original matrix counts. The single
native timer writes distinct batch artifacts across both stages; private
`screeningSamples` (`scope=screening-only-not-gate`) and `measurementSamples`
containers retain separate bounds and samples. Screening cannot consume or
replace the formal per-role settlement allowance. Both containers are validated
against their own original recipe, exact integer/native evidence where selected,
source/package/task binding and paired ordering. Public records contain bounded
counts plus the private result path/SHA, not raw sample arrays.

Only all selected Profiles stably exceeding the frozen candidate/reference
threshold on both RC/CR pairs may produce `screened_out`. This terminal keeps
partial passed correctness, an empty benchmark and `publishable=false`; it does
not emit experience success evidence or run optional diagnostics. The coordinator
requires child exit zero, confirmed original process release, exact immutable
source binding and validated screening evidence before returning it. Missing
release or changed evidence remains a typed failure. Agent policy and synchronous
versus asynchronous scheduling do not alter these runner rules. CPU fixtures
cover the contract; this code change alone is not a live-hardware result.

Tasks with `payload.purpose=analysis`, `analysisOnly=true` and exactly
`checks=['diagnostics']` take an observation-only branch in this same coordinator.
They retain the admitted candidate/package, original matrix and semantic binding,
and `analysisSource={queueTaskId,backendTaskId,candidateSourceDigest}` names the
previously completed, released source test. The application checks that prior
terminal test; this adapter checks nonempty source identities and exact candidate
source bytes again to defend against staged-source drift. Independent Oracle and
frozen payload bytes remain mandatory. The existing `probe` stage runs as a
supervisor-owned child and confirms actual runtime/version/Event identity before
any tool starts. Probe stdout contains one terminal JSON; library logs go to stderr.
The coordinator itself still never imports Torch, and confirmed probe subtree
release is required before diagnostic targets load Torch.

Analysis-only tasks call the existing Collector and report projection only for
the requested tracer/profiler tools. They execute neither full correctness, graded
Benchmark nor the ABBA observer. Their terminal record always carries
`analysisOnly=true`, the unchanged `analysisSource`, `benchmark=[]`,
`correctness.status='not_run'` with zero attempted cases and `publishable=false`.
`measurementBinding` is retained solely as exact source/task identity and is
explicitly labelled `measurementBindingScope='source-identity-only-not-measurement'`;
it supplies no measurement or adoption evidence. Probe and tools share the
original task/payload deadlines and bounded analysis clock. Requested tool or
baseline-comparison failure makes this analysis task fail with the original
diagnostic code/message and retained partial reports. Unconfirmed subprocess
release prevents any later tool and leaves the same existing quarantine barrier.

### Released-reference observation

The same analysis path additionally accepts the explicit
`payload.mode=diagnosticsPlan.reproducibility.mode=released-reference/v1`.
This is an observation of an already completed and released reference; it does
not resume its Mission, reuse its clock or produce a new graded measurement.
The application admits the original complete coverage/package/result/release.
The worker requires `analysisSource` to contain exactly queueTaskId,
backendTaskId, candidateSourceDigest, sourcePurpose=`baseline`, sourceResultDigest.
The result digest binds the prior result; it does not itself grant release or
measurement validity. Frozen runPy/oracleRunPy must have identical bytes and
separate regular paths. A null sourceRunId is permitted only within this explicit
mode (the previously supported interleaved mode retains its own contract).

The trusted package-resolution port also freezes diagnosticExecutionBinding with
sourceEnvironmentDigest, diagnosticEnvironmentDigest and the complete currently
admitted observed environment. Both digests are strict SHA-256 identities. After
the owned probe, every observed field must match exactly except rawMxSmi text.
An extra, missing or changed field rejects execution before the observer. The
application/package layer admits only the explicitly allowed diagnostic runner
change; this adapter never relaxes normal package/environment admission. The
terminal diagnosticExecutionBinding is advisory and does not claim a new build,
load or qualification of the original package under the diagnostic environment.

Its original primary profile, tools=[], baselineComparison=false, 180000 ms plan,
and reproducibility={enabled:true,mode:"released-reference/v1",order:"ABBA",
budgetMs:45000} are mandatory. The existing owned probe must succeed and release
before the existing owned observer child starts. Probe doubles, source drift,
mock mode, timeout and unconfirmed release cannot become successful observations.
The observer shares the original deadline/analysis budget and is capped at45 s;
no retry, second queue, tool process or new formal correctness/benchmark is added.

The observer invokes only the original primary input. Both roles call the same
frozen ordinary Torch source, using ABBA cycles and original warmup/repeats.
It records per-invocation Event elapsed microseconds and separate host run-call
nanoseconds. The latter includes host dispatch/allocation; it is **not** an API
enqueue duration. A separate four-call instrumented A/A section uses the installed
Torch profiler/Kineto port. Owned record_function annotations bind the role/call;
raw runtime launch/copy/set API and CUDA-compatible device events require explicit
nanosecond APIs and exact correlation_id equality in the same Kineto capture.
Missing, ambiguous, foreign or inconsistent correlation/units remains unknown;
there is no name-only device matching, Event-host subtraction, or cross-clock
subtraction. Host perf_counter and Kineto clocks stay separate. Runtime/API names
outside the known CUDA/MACA-compatible API families are unsupported, not guessed.

Released-reference absolute timestamps (`samples[].hostStartNs/hostEndNs`,
`deviceActivity.calls[]` host endpoints, and classified Kineto startNs/endNs)
are canonical nonnegative decimal **strings**. Host-call and event durations
remain numbers; hostCallNs/durationNs must fit JavaScript's safe-integer range.
No consumer may round-trip those strings through Number before comparison.
This prevents epoch nanoseconds from losing precision in the existing queue/API
JSON transport. No earlier task or timestamp is migrated or reinterpreted.

Before classifying any native event, the observer stores `deviceActivity.rawSnapshot`
(`operator-studio.kineto-raw-events/v1`). Its `events` contain ordinal, name,
deviceType `{name,text,value}`, startNs/endNs/durationNs, correlationId,
linkedCorrelationId, deviceIndex/deviceResourceId, readErrors and missingAPIs.
Raw native integers use signed canonical decimal strings, including negative
device indexes; absence is null. Missing optional methods are named in missingAPIs
and do not alone invalidate an unrelated CPU event. An existing method that
throws is a readError. Required names/type/time APIs and relevant API/device
correlation are still checked before any successful result.
Unrelated CPU events remain in the raw snapshot but do not enter derived
measurement admission or acquire timing/correlation requirements.

The snapshot retains at most 4096 events and 2097152 bytes of its compact ASCII
JSON events array; retainedBytes, retainedEvents and eventCountSeen expose that
boundary. The count seen is a lower bound if reading stops at a limit. Names are
bounded to 4096 characters; device-type text/name to 256. complete, truncated
and truncationReason distinguish a complete capture from field/event/byte limits.
Read errors or any truncation forbid successful classification. The complete
bounded snapshot is retained when later classification rejects an event, so its
actual name, native type representation, timing and correlation are inspectable.

Only explicitly classified CPU events with the exact four owned labels may own
host call spans. A CUDA event carrying an owned label is retained separately in
gpuAnnotations with eventClass=`device_annotation`; it is neither a CPU owner nor
a kernel/deviceEvents record. Every derived row includes rawOrdinal. Unknown or
conflicting type representations remain unknown; neither a label nor an integer
enum value guesses CPU. Missing/duplicate CPU spans and incomplete correlations
still reject the observation. The original failure did not retain its rejected
type, so these local rules do not establish which native representation caused
that failure or claim new hardware compatibility. The collector verifies the
classified arrays against the bounded raw snapshot and lossless endpoints.

These observations do not prove pure device busy time, exclusivity, physical
contention, or a performance cause. Ordinary Torch needs no Triton binary witness;
loadedBinary remains unknown. The existing candidate/Triton witness is unchanged.
`measurementAudit` always has advisoryOnly=true, publishable=false and
usableForOptimization=false, the old result/source identity, raw private samples,
and a bounded summary of separate Event/hostCall medians plus activity counts.
An unavailable activity capability yields an unknown audit and failed analysis
with its original typed reason; prior results and gates remain untouched.

Required normal-task inputs:
- `OPERATOR_LOCAL_C500_TASK_DIR`: owned task root with immutable `task.json`.
- candidate `--run-py` or `OPERATOR_LOCAL_C500_RUN_PY`; independent
  `OPERATOR_LOCAL_C500_ORACLE_RUN_PY`; result via `--result-json` or existing result
  environment variable, strictly inside the task root.
- optional `OPERATOR_PREPARED_PACKAGE_ROOT` for nested immutable package entrypoints.
- `--versions-json` or `OPERATOR_METAX_C500_VERSIONS_JSON`: exact actual-image pins.
- `--mx-smi` (otherwise PATH lookup); compiler via `--compiler` or
  `OPERATOR_METAX_C500_COMPILER`, configured explicitly when native source is used.
- task `hardware` and `matrix.environments` both exactly `['C500']`.
  Existing payload/matrix testSpec, candidate/package/acceptance bindings are retained.
  Staged run.py/oracle.py bytes must match the frozen payload when it supplies them.
- `payload.candidateNativeSources` is derived by the trusted host from candidate-layer
  manifest paths. Legacy tasks without roles conservatively scan native source.
  Entrypoints and native source paths must stay inside the owned package root.

No missing Oracle fallback, device-name default, CPU clock, NVIDIA/MUSA substitution,
invented SDK version or old result replay is allowed. A successful probe precedes
candidate imports. Results use `operator-studio.metax-c500-result/v1`, source
`metax-c500`, hardware `C500`, independent oracleDigest and `publishable=false`.
Failed preflight/candidate/Oracle/build/benchmark produces typed failure, real
correctness coverage when attempted, and an empty graded benchmark list. Existing
terminal result bytes are preserved on replay. The process owner decides release.

Benchmark warmup/repeats are invocation counts. Each sampler allocates one device
Event pair, records and synchronizes an empty interval before workload warmup to
prepare lazy Event resources, then reuses the pair only after the prior end has
synchronized. The existing probe validates repeated record on the actual fork.
Each scored call still has its own start/end interval and end/device synchronization;
elapsed milliseconds are converted to microseconds. Before each scored start Event,
the sampler releases its own reference to the prior warmup or scored output. This
keeps prior-result destruction outside the next invocation's Event interval; all
allocations and work performed by the current `run(inputs)` remain measured.
The native timing guard, original exceptions, output checks and both synchronization
calls are unchanged. CPU finalizer-order fixtures establish this boundary only;
they do not establish reduced C500 noise or latency. The empty preparation invokes
no operator and adds no sample or settlement. Implementation-owned Python dispatch
and allocation remain inside the original run(inputs) interval; no graph, batching
or host-overhead subtraction is used. Samples
records the actual number in the final full settlement; total invocation counts
and settlement count are retained separately. The original 2% / bounded settlement
policy is reused without weaker probes. Inputs must contain device tensors;
CPU/foreign output tensors are rejected. Candidate kernels on other streams must
join the measured current stream. The target fork's stream/timer behavior requires
real-machine acceptance; interface preflight alone cannot prove timing accuracy.
Triton is not required for a Python/Event runner, but a Triton candidate must have
its actual fork in the pinned environment.

Both roles use the same direct `run(inputs)` invocation inside each device Event
pair. Non-native candidate loading does not wrap `run`. For native candidates,
the adapter holds the original callable and observer in a host-owned weak mapping;
candidate-defined timing attributes cannot replace this binding. The candidate's
import, correctness calls and untimed warmup retain the actual extension-load
witness. Timed calls bypass `NativeLoadObserver.call`, and output tensor/device
traversal runs after the end Event and device synchronization for both roles.
No timing value is corrected by subtracting estimated Python overhead.

A required native load must already be witnessed before the first scored sample,
including when warmup is zero. A missing witness keeps
`METAX_C500_NATIVE_BUILD_MISSING`; it is not inferred from passing correctness.
A call to the observed native loader during timed sampling (including a cached
loader alias) fails with `METAX_C500_NATIVE_LOAD_DURING_BENCHMARK` before loading
or hashing an artifact. The host retains the first refusal and rethrows it after
the sampling interval even if the candidate catches it; an uncaught original
exception is not replaced. A caught refusal still produces no graded benchmark. These checks neither
build for the candidate nor add a replay, process, queue or performance verdict.
They establish software timing boundaries; live-device validation remains required.

Native compilation remains candidate-owned. The adapter observes successful
MetaX-compatible `torch.utils.cpp_extension.load/load_inline` calls made by the
candidate, hashes loaded extension files inside its owned package, and rejects pure
PyTorch fallback. Oracle loads do not count. An unrecognized native loader (including
a CMake-only flow without a trusted load witness) is explicitly unsupported.
Optional C500 diagnostics are implemented by `diagnostics.py`, with command and
parser compatibility witnessed by retained C500 mcTracer 3.7.1.5 / mcProfiler
3.8.1.4 smoke reports. This does not qualify all versions or publish the results.
Legacy C550 diagnostic commands are not silently launched for this target.

## Private original sample observations

The existing measurement child additionally retains already-taken Event elapsed
values in `measurement-phase/result.json.measurementSamples`. This is an
observation-only field, never a Gate or adoption predicate. No separate service,
queue, sampler, file or replay is introduced. Capture requires both measurement
mode (collect_diagnostics=False) and this exact private result path. Legacy direct
run_task calls using a public result path keep their original behavior, including
when diagnostics are disabled, and never expose raw samples.

The adapter wraps the documented base `_benchmark_inputs` port one original
profile at a time, retaining its order, whole-call exception behavior and result
list aggregation. The original shared engine still owns ABBA/BAAB, the first
qualifying window, 2% tolerance and the original settlement cap. Host module
object identity binds reference/candidate roles; candidate attributes cannot
select the role. Each sampler keeps its original `values` list before sorting,
with no extra per-sample clock, Event, hash, dispatch or filesystem operation.
The optional `sample_sink(record)` is called once before batch warmup; it records
context and bounds only. All serialization and checks against formal summaries
occur after formal sampling finishes or fails, including partial batches.

The private `operator-studio.measurement-samples/v1` record carries the original
measurement binding, backend taskId, semanticBinding and executionPackage, plus
`scope: observation-only-not-gate`, `advisoryOnly: true`, `publishable: false`.
Its `bounds` names the validated profiles, both roles, original warmup/repeats and
maxSettlementsPerRole. The bounds are derived, not a new configurable budget:
three profiles x two roles x eight settlements x 200 samples permits at most
9,600 existing values. Each batch retains profile, role, global ordinal,
per-profile/role settlementOrdinal, warmup, repeats and invocation-ordered
valuesUs. Completed batches retain their original summary; a partial batch keeps
all prior valid elapsed readings and the original error. An invalid elapsed value
is retained as a string in invalidValue and never counted as a valid sample.
Whole-record status is complete, partial or not_run. Unstable complete batches
and earlier failed ABBA windows are retained; no selection, trimming or rescoring
is performed. The record cannot establish a timing resolution or multimodality
without subsequent analysis.

A missing or mismatched observation on an otherwise completed fresh measurement
fails with METAX_C500_SAMPLE_EVIDENCE_INVALID; a per-batch or matrix overrun uses
METAX_C500_SAMPLE_EVIDENCE_LIMIT. These failures do not overwrite an existing
candidate/backend failure or erase already collected private values. Existing
terminal replay refusal remains byte-preserving. There is no backfill of old runs.

The coordinator always removes the private arrays immediately after reading the
child result, including every failure path. Only after confirmed child release
may it validate role/order/source/bounds and exact coverage of all formal paired
summaries, defending against truncated, changed or foreign child artifacts. The public `measurementSamples` contains only the observation scope,
status, batchCount/sampleCount and a relative artifact path plus SHA-256 of the
whole private result file. Unreleased or not-yet-validated observations have
status unvalidated and null counts; a failure before capture is unavailable
with null counts, not a fabricated empty sample set. Only a verified not_run
record with no batches has zero counts. The public record never carries batches or
valuesUs, so the existing Agent context receives no full arrays. The artifact
hash binds bytes, not performance validity or process release. Analysis-only
runs do not sample or create this observation.

## On-demand diagnostics

The frozen task payload accepts `diagnosticsPlan` with schema
`operator-studio.diagnostic-plan/v1`, `policy=on-demand`, a `reason`, an Oracle
benchmark `profile`, `tools` (`tracer`, `profiler`, either or neither), and
`budgetMs` (capped at 180000). Optional `baselineComparison=true` enables an advisory Oracle-run comparison.
Optional `reproducibility={enabled:true,order:"ABBA",budgetMs:45000}` enables
the bounded uninstrumented observer described below for preexisting frozen plans.
New candidate policy plans disable this extra observer, including tracer-only and
no-request rounds; full formal ABBA still runs unchanged. Each runner follows its
frozen plan without retroactive rewriting; baseline-purpose tasks enable neither. Optional `metrics` selects a subset of Total Cycles,
Achieved waves and AP MMA Duty ratio; an absent/empty list selects those three,
and unknown/duplicate values are rejected. Optional `kernelNames` are bounded profiler-only
hints; a fresh per-kernel report must confirm those exact names. Each requested
tool also needs its existing payload `tracer.enabled` / `profiler.enabled` flag
to be true. Missing plans and disabled flags yield `not_requested` without
spawning a collection. Existing explicit mock mode still executes no tools.

The base runner invokes diagnostics only after passed correctness and completed
formal benchmarking. Before this replay, `benchmark.json` atomically retains
the actual uninstrumented readings and their binding. It is an observation,
not a terminal success receipt, and cannot override supervisor timeout/cancel.

Each tool runs in a unique task-owned analysis directory under the existing
supervisor process group: no detached process/session is created. A Linux
`/proc` identity check tracks child PID/start-time pairs. The runner temporarily
enables Linux child-subreaper ownership, restoring the original flag afterwards;
this also captures children from a launcher that exits before the first poll.
Pre-existing child identities and their subtrees are excluded. Timeout or normal
launcher exit terminates remaining new children. Unconfirmed cleanup blocks the
second tool. The directly launched child is signalled through its retained `Popen`
ownership and must complete `poll`/`wait`; a missing `/proc` row or a `Z` leader
state cannot skip that cleanup. Other children are signalled only while their
PID/start-time identity matches. An unreadable owned identity remains unknown;
an adopted zombie must be reaped, since its leader state alone cannot prove all
threads exited. Existing children and the coordinator are never signalled.
`run_owned` retains its exit/duration/timeout/release fields and adds
`processEvidence` to each private execution receipt: owner PID, original timeout,
direct-child PID/start ticks and first/last observed state, signal requests and
errors, direct-child wait result, and remaining descendant identities. Null start
ticks/state mean unobserved. A direct-child signal is recorded as `requested`
because `Popen` may observe a racing exit before issuing it. This evidence does
not override an unconfirmed release or create correctness/performance success.
The original task and
payload deadlines both constrain execution. Tracer has a 60-second maximum,
profiler 120 seconds, the combined original plan budget is shared, and five
seconds are reserved for cleanup. Missing deadlines/budget, unavailable tools,
timeout, nonzero exit, FATAL output, stale/empty/error reports and unconfirmed
subtree release receive explicit codes. Optional diagnostic failure preserves
formal scores; the supervisor remains authoritative for whole-task release.

The target reloads the same frozen candidate and independent Oracle, checks
both source digests, validates profiles through the fixed engine and invokes only
the selected profile. The baseline uses **Oracle.run**, matching formal timing;
it does not use the correctness-only Oracle.reference. Input generation uses the
frozen generation seed when present. Each process records actual shape/dtype/device
metadata and a SHA-256 over input metadata and exact tensor bytes (at most 64 MiB);
a missing or changed input-byte witness forbids comparable diagnostic output.
Candidate get_inputs and candidate reference/allclose are never used.

With baselineComparison, collect(tracer) runs one owned target with candidate then
baseline in two complete sequential marker windows. Torch and source modules load
once. Each role retains five warmup calls and five sample calls, with its own
synchronized before=2, inside=3, after=4 marker launches and 128-element FP32 scratch.
The target checks the same input fingerprint before and after each role and retains
its exact source digest, role order and phase receipt. A changed input prevents the
next role. Both role windows must pass; missing or conflicting role evidence fails
the whole collection with the original typed error, without a fallback collection.
The single trace still uses its original 60-second maximum and the shared 180-second
clock. Insufficient budget or unconfirmed release stays typed and cannot extend
either clock. Runtime savings and stability require a same-method hardware test.
mcTracer uses the existing relative output directory with a combined output prefix.

Full raw events remain available. `diagnosticContext.tracePhase` verifies the exact
adapter source and target-receipt hashes, complete 2/3/4 compiled-name witness,
ordered synchronized host sequence, one fresh raw report and all its marker
counts. A paired trace requires two exact 2/3/4 groups in canonical role order,
non-overlapping host phase sequences, and complete receipt/source/input identities.
Both role projections retain the same immutable report hash and separate sample
boundaries; another role's events stay outside that projection's sample window.
All dispatches must have the same explicit pid/category/device_id domain
and exact integer `ts` fields. The sample window uses dispatch **start order**
between the last inside-marker start and first after-marker start. Unknown units
forbid adding ts+dur, calculating overlap, converting duration or claiming exclusive
role attribution. A non-marker dispatch starting within either synchronized marker
group, a missing/duplicate/reordered marker, conflicting domain, multiple report
clocks or missing source/receipt proof produces typed unknown evidence. No frequency
or historical selector fallback is allowed. `phaseEvidence.status=unknown` remains
the host-only fact; only the separate complete trace proof yields
`tracePhase.status=sample_window_verified` and `warmStateVerified=true`.

After proof, each event is labelled `sample`, `outside-sample` or `marker` without
calling all excluded events setup. `kernelSelection.policy=sample-window-all-dispatch-names`
selects every complete non-marker name in that verified sample window, including
real helper kernels. An empty set or more than eight names fails without truncation.
This replaces the ten-dispatch frequency heuristic, which could select high-frequency
tuning helpers. A real sample helper with a comma still receives the existing exact
selector unsupported result; names are never silently discarded. A paired profiler
can share one process only when both fresh traces provide disjoint name groups,
with at most eight names in total. Missing or overlapping role names remain typed
baseline skips, never baseline performance counters.

`mcProfiler perf_exec --cmdline ... --per-kernel --counts 0 --custom`
requests Total Cycles, Achieved waves and AP MMA Duty ratio. The installed tool's
--help must confirm the no-argument --custom flag, --counts 0 and
mcProfilerStart/mcProfilerStop. The retained 3.8.1.4 help explicitly documents
--custom as the API-control flag. Numeric --profile-from-start 0 produced a
contradictory profile_from_start=true in the actual report, so that spelling is
no longer sent. This change is supported by the installed CLI help; it is not
evidence that a new hardware collection has succeeded.
Unlimited counter count prevents an early global count limit from excluding the
second role. The workload remains bounded: five warmup and five sample calls per
role, sequential execution, the existing per-tool timeout and original shared
180-second analysis budget. The target reads and
hashes the installed `MACA_PATH/include/mcr/mc_runtime_api.h`, requires the
`mcError_t mcProfilerStart(void)` and `mcProfilerStop(void)` declarations, and
loads those exact symbols from `MACA_PATH/lib/libmcruntime.so`. No CUDA API mapping
is guessed. This ABI was independently observed on the authorized C500's installed
header and exported library; a missing header/library/symbol gives a typed failure.

In a paired profile, **both roles warm up before one Start call**. The process
then samples candidate and baseline sequentially, synchronizes completion, and
calls Stop. Start/Stop must return mcSuccess (0); Stop also runs on a sample
exception without hiding that exception. Per-role phaseEvidence records the
actual ordered monotonic host sequence, successful API returns, installed ABI
witness and receipt hash. status=api_range_observed witnesses the runtime API calls. warmStateVerified=true
additionally requires **this invocation's** fresh, indexed per-kernel marker
reports: before=0, inside=3, after=0. conditions.profile_from_start is retained
verbatim as observed-not-range-authority; it is not an admission condition. The
installed 3.8.1.4 emitted true for both a wide 2/3/4 marker collection and a narrow
0/3/0 collection with successful Start/Stop. Those retained calibrations explain
the adapter rule; they never exempt a subsequent invocation from its own proof.
The existing mechanism identifier mcprofiler-custom-runtime-api is retained.
phaseVerificationScope limits the conclusion to selected-marker inclusion and
exclusion, not timestamps, exclusive role attribution or every device event.
Three fixed, host-owned Triton kernels use a separate 128-element FP32 scratch
buffer: phase_before_range_7fb4915d4131, phase_inside_range_7fb4915d4131 and
phase_after_range_7fb4915d4131. All roles first finish their original five warmup
calls. Then before runs twice, Start succeeds, inside runs three times, each role
runs its original five sample calls, Stop succeeds, and after runs four times.
Each marker launch synchronizes and witnesses CompiledKernel.name exactly; no
compile-only API or hidden launch is used. Lazy Triton imports occur only in the
diagnostic target. First JIT, allocation, nine launches and their synchronization
consume the unchanged diagnostic budget, and are never formal benchmark readings.
The precise extra wall time is unmeasured; an insufficient window remains a typed
skip, and the original 180-second shared clock/per-tool limit is not extended.

The original workload admission remains at most eight unique names, disjoint
from reserved marker names. The exact profiler selector union includes those
names **and all three markers**, at most eleven names. Full names are never
split on commas, shortened or replaced with aliases. Installed 3.8.1.4 witnesses
only `literal-argv-no-comma-escaping`: its help gives no reliable complete native
selector escape protocol, and retained real reports split C++ template commas.
Any comma in the complete candidate selector set returns
`status=not_supported` / `METAX_PROFILER_SELECTOR_UNSUPPORTED`, `attempted=false`;
version/help probes may run but `perf_exec` and its GPU target do not start.
The adapter never silently profiles a supported subset of candidate names.
Unknown versions can attempt comma-free literals, but their capability remains
`literal-report-validation-required` until this invocation's strict report
identity check; no native escaping support is inferred from a new version.
Same-index txt/dumped files are two
representations of one launch; a missing pair, duplicate index alias, conflicting
name, invalid metric or marker count mismatch fails closed and retains raw evidence.
Producer periodN aggregates are not counted as kernel launches. Both phaseEvidence
and markerRangeVerification carry source/receipt/report hashes. Only workload
names feed metrics.kernels; marker counters do not enter candidate/baseline
metrics, correctness, benchmark profiles or Gate.

Tracer proof is independently established as above; profiler still requires its
separate same-invocation 0/3/0 counter-range proof.
When both complete role name sets are representable, selected counters come from
one fresh combined report with `collectionScope=paired`, labelled as disjoint
observed name groups rather than proven exclusive role attribution. If fresh
baseline names contain commas and all candidate names are representable, the
profiler instead runs a single **candidate-only target** with its full candidate
selectors and all three original markers. Its top-level envelope and context
have `collectionScope=candidate_only` and `comparisonUsable=false`; this does not
claim paired profile success. Only successful same-invocation 0/3/0 marker and
strict workload report checks can give candidate `status=completed` and counters.
The baseline envelope has `status=not_supported`,
`code=METAX_PROFILER_SELECTOR_UNSUPPORTED`, `attempted=false`, `source=unavailable`
and no accepted metrics. The candidate context's `unsupportedBaseline` retains
that explanation and the baseline's full selector failure identity. Baseline
Oracle/source bindings remain visible, but no baseline target executes in this
mode. Missing capability, budget or release evidence keeps its existing typed
failure/skip and cannot manufacture a selector capability or metrics.
More metrics are not silently
requested, because their report representation and extra passes remain unverified.

The historical explicit-zero probe wrote profile_from_start=true and omitted
counts; its old record is retained and does not qualify the new phase rule.
A config boolean and successful API calls alone cannot establish counter range.
The same-invocation marker proof tests only the explicitly selected controls; it
does not establish timestamp units or exclusive candidate/baseline attribution. The
global report directory must be named by this invocation's stdout, be newly
written, contain the unique casename counters, and confirm the requested kernel
names/per-kernel configuration. Only fresh regular JSON files are copied to the
owned task directory and hashed; the collector never selects a latest directory.
The archive retains the original 64-JSON workload allowance plus the fixed six
inside-marker raw/display files (70 total); 71 files fail closed. The original
128 MiB byte cap is unchanged.
Fresh case-owned JSON bytes are copied before selector/phase admission. Selector
matching remains exact: the actual 3.8.1.4 producer split commas inside a full
Softmax template name even when names were separate argv entries. No reliable
escaping mechanism was verified; split tokens do not count as an exact match.
After a failed profiler process has confirmed subtree release, the same ownership,
freshness and size checks may retain partial raw reports **without** admitting their
selector or phase conditions. rawReportRetention marks
them as failed-collection evidence. The original failure stays unchanged, and
failed reports are never parsed or projected as accepted metrics. Historical
comma-split failures remain failed raw evidence, including the 10-to-135 selector
negative; the new pre-execution guard does not re-label those records as success.
Unsupported envelopes expose `failureClassification=structural`, `retryable=false`
and `retryCondition=selector_protocol_or_tool_version_changed`. Their bounded
`selectorFailureIdentity` (`operator-studio.profiler-selector-failure/v1`) includes
toolVersion, selectorProtocol, unsupportedKernelNames as full original strings,
and selectorDigest over UTF-8 JSON of sorted full role workload names plus the
three marker names (`ensure_ascii=false`, compact separators). deviceIdentity
copies vendor/deviceIndex/deviceName and observed driver/MACA versions, plus
slice/target only when already present. Nothing is inferred for absent fields.
These advisory fields survive final projection (also on baseline envelopes) and
are not executable instructions or Gate evidence. Fresh trace names and current
version/help still determine collection; history cannot authorize selectors.
An unavailable archive records its own reason without replacing the execution failure. The
original mcProfiler.json, per-file hashes and reportedPhaseCondition remain bound
to that failed collection; warmStateVerified is false and no metrics are projected.
The freshness lower bound comes from an exclusively created, flushed start
marker on the task filesystem, not `time.time_ns()`: a coarse filesystem can
give both a new report and its marker the same timestamp. Exclusive attempt
directories, missing-before-execution targets and unique profiler casenames
still establish ownership; older timestamps and mismatched reports still fail.
Successful parsing requires each requested per-kernel report and all selected
finite, `isError=false` values. Displayed Kcycles, count and percent units stay
distinct; Cycles are never represented as duration. Each requested display must
match its raw `data`: native numeric Achieved waves displays must be finite,
non-boolean and equal; decimal strings allow only ordinary ASCII digits or
correctly grouped thousands (for example `"2,048.0"`). Total Cycles requires the
exact `(Kcycles)` suffix, AP MMA Duty ratio requires `%`, and Achieved waves
requires a unitless numeric display. Text decimals may differ from raw data by
at most half the last shown decimal place, preserving producer rounding without
changing the raw value. Missing displays, unknown units, malformed grouping,
nonfinite/bool values and inconsistent raw/display pairs fail with
`METAX_DIAGNOSTIC_METRIC_INVALID`; no unknown display is assumed to mean count.
The diagnostic CPU replay includes the exact retained RMS raw/display pair and
its SHA-256 identities; it does not create new live qualification evidence.

Outputs retain `operator-trace/v1` / `operator-profile/v1` and the existing five
binding fields. A paired result adds one `baseline` envelope in the same format
and with the same task-binding fields; its role=baseline and executedSourceDigest
is the Oracle SHA, while candidateSourceDigest still identifies the task candidate.
Candidate context has role=candidate and executedSourceDigest=candidateSourceDigest.
Both roles retain inputFingerprint, phaseEvidence and warmStateVerified. A
baseline's unconfirmed resource release also propagates to the top-level envelope,
so it cannot evade the existing queue quarantine. The original 180-second analysis
clock is shared by observation, the paired trace, capability probes and one profiler;
there is no per-role reset. A timeout/skip remains visible and no new Torch context
starts until the preceding owned subtree confirms release. `diagnosticContext` adds the actual profile, inputs, candidate
and Oracle digests, tool version, hardware observation and report hashes. Trace
events are in `events`; profile results are `metrics.kernels[].metrics[]`, with
name/value/unit/displayValue/sourceFile. Raw reports, stdout, stderr, target
receipt and typed collection record remain available for audit. These diagnostic
records carry no Gate verdict and do not change publishability.

At the final `project()` boundary, every integer outside JavaScript's exact
`[-(2^53-1), 2^53-1]` range becomes an exact decimal string recursively, including
trace ts/resource timestamps, marker boundaries, receipts and baseline envelopes.
Safe integers remain numbers; booleans and finite floating metrics retain their
types. `diagnosticContext.integerEncoding=safe-number-or-decimal-string` declares
that representation. Original raw tool reports and private collection JSON keep
their original bytes/numeric representation. This prevents Node JSON parsing from
rounding epoch-scale integers; it does not establish a time unit.


API semantics checked against [Triton do_bench](https://triton-lang.org/main/python-api/generated/triton.testing.do_bench.html)
(rep/warmup are milliseconds) and [PyTorch Event](https://docs.pytorch.org/docs/2.14/generated/torch.cuda.Event.html)
(Event duration is milliseconds). These upstream documents do not establish MetaX
fork compatibility. The MetaX official home/developer endpoints timed out during
the 2026-10-10 check; C500 supported-version declarations remain empty pending actual
vendor documentation/image and real-machine verification. No C550 version or
measurement is copied into C500.

## Uninstrumented repeatability observation

`reproducibility.py` runs only for a non-baseline task with the frozen
reproducibility plan enabled. After the formal measurement process exits, a new
owned child executes Oracle.run/candidate.run/candidate.run/Oracle.run on the
same Oracle profile inputs. It preserves the frozen warmup, repeats and settlement
settings. The observer has at most 45 seconds and shares the original 180-second
analysis clock with any tools enabled in the same frozen plan. New candidate
policy plans disable this extra observer; already frozen plans keep their original
request. Disabled observation produces a not_requested, attempted=false envelope
with usableForOptimization=false, never a successful measurement. It never changes
the formal benchmark or Gate.
`measurementAudit` is advisoryOnly and nonpublishable, carries the five task
bindings plus source/Oracle/input/settings evidence, and records four segments,
actual p50/p95/sample/settlement values, repeated-readings differences and paired
ratios. Its taskInputsDigest guards frozen payload/matrix/hardware/candidate/
deadline/source input drift; legitimate status/progress/log updates do not change
that identity. The original task file hash remains an audit field. Timeout and other observer failures stay typed; unconfirmed release
quarantines the task while preserving already recorded formal measurements.

### Frozen implementation interleaving

The same observer additionally supports the explicit, host-admitted
`reproducibility={enabled:true,mode:"candidate-interleaved/v1",order:"ABBA-BAAB",budgetMs:45000,comparisonSource:...}`.
This is an advisory diagnostic mode, not a replacement benchmark, Gate, Mission,
queue or command-line workflow. The old Oracle/candidate ABBA mode remains unchanged.
The 45-second subprocess limit still shares the existing analysis clock and original
task deadline; confirmed process release is required before any subsequent tool.

`comparisonSource` is the exact object admitted by the application:
`{schemaVersion:"operator-studio.diagnostic-comparison-source/v1",runPy,sourceDigest,origin}`.
Its `sourceDigest` hashes the UTF-8 `runPy` bytes. `origin` retains
`{sourceProjectId,importedHead,snapshotDigest,sourceDigest}` without inventing or
rewriting that registered Project's identity; its closure digest is not replaced by
the single-file digest. The adapter validates bytes and shape again, and materializes
only those bytes as `comparison.py` inside its owned analysis attempt. This is the
frozen single-file Python/Triton input, not a generated wrapper. The independent
Oracle remains a separate source and is never substituted by the comparison input.
Only this mode permits a genuinely null `binding.sourceRunId`; the other four
original binding fields and complete frozen task identity remain mandatory.

Both implementations first run the base `_run_correctness` engine against the
independent Oracle, with all original cases, prefix, tensor/dtype tolerances and
correctness thresholds. Frozen `testSpec.correctness.atol/rtol` take precedence;
if absent, the coordinator supplies the actual runner defaults in
`collect(...,correctness_defaults={atol,rtol})`. Missing exact tolerances fail instead
of being guessed. A failed correctness result stops this observation and remains in
its receipt; these diagnostic checks do not create a new formal verdict.

All Oracle benchmark profiles are visited in their frozen order (one to eight).
One Oracle-owned input object per profile is shared by both implementations;
content fingerprints before/after warmup, sampling and instrumented activity detect
mutation. A is the comparison source and B is the candidate. Each profile warms
both sources with the original `warmup` count, then executes
`A,B,B,A,B,A,A,B` for each of the original `repeats` cycles. No settlement is selected
or discarded and no formal settlement/Gate policy is changed. Each actual call
retains its role, cycle/order/ordinal, full-run Event microseconds, host
`perf_counter_ns` endpoints and launch-hook submission intervals. Previous output
release is outside both call timers. These observations explicitly include host
launch-witness overhead; they are not relabelled as uninstrumented formal samples.
Receipt checkpoints occur after each 25 cycles, outside every timed interval, with
the host I/O pause and following cycle identified. Final/failed state retains the
available raw sequence; termination may leave a partial checkpoint, never a success.

`TritonLoadWitness` temporarily observes the installed `utils.load_binary` return,
the real `JITFunction.run` returned `CompiledKernel`, and actual
`CompiledKernel.launch_enter_hook/launch_exit_hook` calls. Pre-sampling records bind
the loader's exact binary bytes and function handle to source file, kernel source,
signature, constexpr constants, compiler metadata and retained IR digests. Binary/IR
hashing happens only before sampling. A new binary load, unknown function, conflicting
hook, mismatched source role or incomplete launch pair fails explicitly. The first
lazy launch may have a null metadata function and is accepted only during warmup;
every observed sample must use a registered function. Original methods and hooks are
restored in `finally`. The target fork/API must still pass real-device validation;
no cache filename, mtime or matching kernel name is a loaded-artifact witness.

Device activity is a separate instrumented phase in the same observer process:
one `torch.profiler` context per profile, with two further ABBA-BAAB cycles (eight
calls per source). Only advertised CUDA activity with raw Kineto
`start_ns` plus `duration_ns` or `end_ns` supplies nanosecond device intervals.
The complete nonoverlapping device-event sequence must exactly match the witnessed
launch sequence on one stream. This is explicitly an ordered, closed-workload
association, not a native activity-to-function-handle correlation claim. Device
events retain raw endpoints, duration, available correlation/device IDs and the
actual loader identity. Unsupported APIs, missing/mismatched events or unavailable
units remain `unknown`; an unknown capability is not repeatedly attempted on later
profiles. A failed source invocation or resource release remains a failure.

Host submit intervals, whole-run Events and instrumented device activity are distinct
clock scopes. They are never subtracted or corrected by assumed overhead. Device
activity elapsed time can include device scheduling/preemption and is not exclusive
SM busy time. Neither this diagnostic nor a relative Oracle/PyTorch speedup measures
the causal value of knowledge retrieval.

The existing `operator-studio.measurement-audit/v1` receipt adds `mode`,
`comparisonSource` (identity only, without duplicating source text), `correctness`,
`profileNames`, `profiles[].samples`, `loadedKernels` and `deviceActivity`.
It remains `advisoryOnly=true`, `publishable=false`, `usableForOptimization=false`:
completion means the bounded observations were retained, not a new performance or
knowledge-benefit verdict. The coordinator verifies exact identity, counts, schedule,
actual loaded-function references and explicit-unit device records before accepting
the receipt. Partial records and their original errors survive unsuccessful exits.

CPU injection ports are keyword arguments on `observe`: `torch`, `load_operator`,
`clock_ns`, `correctness_runner`, `input_fingerprinter`, `witness_factory` and
`device_activity`. The correctness port takes
`(module,torch,cases,atol,rtol,test_spec,oracle_module)`; the fingerprinter returns
`(digest,metadata)`; the witness factory takes `source_paths` and `clock_ns`, returns
a context manager exposing `invoke(role,profile,phase,ordinal,function,inputs)` and
`records()`. `TritonLoadWitness` also accepts injected
`ports={utils,jit_class,compiled_class}`. The device-activity port takes
`(functions,inputs,witness,torch,profile,clock_ns)`. These test doubles prove contract
behavior only; they never establish real C500 timing or loaded-kernel evidence.

Local CPU command: `python -B tests/metax-c500/runner-test.py`.
The same witness exposes `capture_loads()` for shared-GPU pre-measurement load
observation. This context wraps only the real binary loader, installs no JIT or
launch hooks, and restores the loader on exit. A recording failure cannot change
the loader's own return or exception. Retained bytes/handles may be bound to
later explicitly instrumented calls; they do not identify an earlier measured
branch. Existing MetaX interleaved observation keeps its original strict hooks,
input/source contracts, budgets and advisory status.

Observer CPU contract: `python -B tests/metax-c500/reproducibility-test.py`.
Diagnostic CPU replay: `python -B tests/metax-c500/diagnostics-test.py` (actual
subprocess timeout and fast-launcher orphan checks run on Linux only; no GPU or
model is required).
Production ports and integration guide: `client-runtime/metax-c500/README.md`.

The shared engine now retains all already-taken settlement summaries in
`benchmark[].measurementEvidence`, final `min`/`max`, and the full immediate
`referenceMeasurement`. The contract is documented in
`tools/local-c500-runner.md` (Retained measurement evidence). It adds no device
call, tool replay or measurement threshold. Local p50 agreement does not establish
cross-run stability (`crossRunComparability=unknown`); an unsettled immediate
reference/candidate pair cannot supply a `speedup`, while formal readings and
existing Gate rules remain unchanged.


Optional preparation observation channel: trusted host variables
`OPERATOR_PREPARATION_OBSERVATION_FD=3` and
`OPERATOR_PREPARATION_OBSERVATION_BINDING` enable a single pre-import frame.
Immediately after successful `prepare-package` probe and before candidate/Oracle
imports, the fixed runner writes at most 32 KiB of UTF-8 newline-delimited JSON
with format `operator-preparation-observation/v1`, original preparationId,
packageDigest, environmentDigest, deadline, actual observedAt and targetProbe.
It removes both variables and closes fd3 before source import. Missing/invalid
bindings, unavailable pipes and oversized observations emit no replacement stdout
witness; the host falls back to its original probe. The frame grants no verdict
or resource release and does not change build/load, test matrix or timing policy.

Successful candidate measurement also emits a source/package-bound
`experienceEvidence` observation (`hardware=C500`, `executionMode=gpu`) only after
passed correctness and benchmark results with the real MetaX probe. It contains
no verification or publication grant and no inferred architecture. The product
composition independently verifies the queue receipt, immutable package and
prepared artifact before recording it in the existing experience repository.
Baselines, probe doubles, missing digest bindings and failed executions produce
no successful experience. Original formal measurement and diagnostic budgets
are unchanged. CPU producer regression is in `tests/metax-c500/runner-test.py`.


Optional candidate-plan role=candidate selects candidate-only profiler; role=paired
or omission retains paired collection. The paired tracer still uses
baselineComparison=true and complete two-role marker windows. That plan flag is
not counter-comparison proof; actual role/context/comparisonUsable remains decisive.
No hardware-wide unsupported cache is added. Public diagnostic cost projects only
top-level collection durationMs and recorded version/capability probe durations.
Missing/invalid receipts are null, including attempted=false probe failures.
Combined role copies of one artifactDir/receipt are charged once: the baseline
cost has null numbers and sharedWith=candidate. Separate invocations keep separate
costs. These are observation-only process times, not formal benchmark values.

## Expected preparation observation

The internal optional `--expected-environment-observation-json` applies only to
`prepare-package`. The trusted adapter supplies its complete expected observation;
it is not a current qualification receipt. After the existing real `probe_runtime`
and before either Oracle/candidate import or input construction, the worker compares
the entire actual identity (excluding only the existing rawMxSmi diagnostic text)
with that object. Canonical JSON comparison preserves field/type identity, including
device index/name, executable paths, versions, timer and runner/base-engine digests.
Invalid or conflicting input fails with `PACKAGE_ENVIRONMENT_CHANGED`; no frozen
entry is loaded and no admission/verdict is produced. A match follows the original
fd3 observation, build/load and single smoke invocation, without a second probe in
this worker. Without the optional argument the previous preparation path is retained.
Host-side fingerprint, original clock, frame/TTL and supervisor release validation
remain required; this worker never attests its own release.

Completed formal measurement bindings retain the common producer's exact
`benchmarkEntrypoints={candidate: "run", reference: "run", sharedInputs: true}`.
Both C500 roles time their actual run callable on the common profile inputs;
correctness still uses the independent reference. The measurement child checks
the full producer binding against its actual frozen source/task identity. Its
completed private sample binding, public result and coordinator full expected
binding must match, including this fact. No extra key is silently stripped.

Before formal completion, partial/not-run samples remain source-only and keep
original failures. Analysis-only remains source-identity-only-not-measurement;
it gains no formal callable fact. The advisory replay may retain a successfully
validated full binding but supplies no formal verdict. Existing child exit,
release, source-drift and diagnostic guards remain mandatory. No timed work,
settlement stopping, queue, deadline or threshold changes are introduced.

## Optional device-reported architecture label

The original successful `probe_runtime` may read the same explicit device through
`torch.cuda.get_device_properties(device)`, after its existing version and Event
checks. It first reads `mxArchName`; only an absent attribute (`AttributeError`)
permits `gcnArchName`. A present but invalid/empty value or another error does not
fall through. Missing APIs, property errors, malformed or oversized values leave
both new keys absent. They do not replace a primary failure or require Triton.

A complete ASCII token `[A-Za-z][A-Za-z0-9._-]*` produces the at-most-64-character
label `metax-reported-<lowercase field>-<lowercase value>`. No stripping, character
replacement, truncation, device-name mapping or compute-capability inference is
performed. `targetProbe.architectureObservation` retains exactly schemaVersion
`operator-studio.metax-reported-architecture/v1`, source
`torch.cuda.get_device_properties`, the same deviceIndex, the exact field name and
the complete original value. The original SDK, Torch and driver versions remain
in that protected observation. This is an API-reported label, not proof of physical
ISA, an alias between fields, hardware capabilities or performance.

When present, the same probe label is mirrored to `environment.architecture` and
to an otherwise eligible successful candidate `experienceEvidence.architecture`.
All original qualification, source/package, correctness, benchmark and publication
conditions remain required. Old or unresolved observations keep their original
shape; no history is backfilled. The existing full environment digest, preparation
comparison and host-owned observation channel bind the new fields. Consumer mirror
checks remain necessary; a label grants no admission, verdict or release by itself.
The read runs only within the original Product backend probe/preparation/task
ownership, never in Agent runtime or a separate device-query path. No process,
compile, native helper, queue or service is added.

## Explicit MCPTI kernel mean channel

`OPERATOR_METAX_C500_TIMER=mcpti-kernel-mean-v1` selects the versioned native
channel. It requires Mission metric `kernel_sum_mean_us` and the exact frozen
`benchmark.measurement` definition (`backend=mcpti`,
`timeScope=kernel-duration-sum-per-invocation`, `statistic=arithmetic-mean`,
`unit=us`, schema `operator-studio.benchmark-measurement/v1`). An absent selection
retains Event/P50. A conflicting selection/specification fails before source load.

Build `native_activity.cpp` with the installed SDK before enabling the channel:
`g++ -std=c++17 -O2 -shared -fPIC -pthread -I/opt/maca-3.7.1/include -I/opt/maca-3.7.1/include/mcpti -I/opt/maca-3.7.1/include/mcr native_activity.cpp -L/opt/maca-3.7.1/lib -Wl,-rpath,/opt/maca-3.7.1/lib -lmcpti -o libacagemm_mcpti.so`.
The library stays beside the Python module. Import performs no compilation,
Torch import or device work. The protected probe binds the actual helper, binary,
SDK header/library hashes and MCPTI version; probe admission grants no stability.

Each original invocation, including native-extension callables, receives an exact
external correlation ID. After the original synchronization, native API/activity
records bind all kernels to that invocation. The scored `valueUs` is the integer
sum of the measured invocations' kernel durations divided by the invocation
count and 1000. True kernel-sum P50/P95, original instrumented Events, submission
wall time and synchronized wall time remain separate. Cumulative kernel work is
not end-to-end latency or GPU utilization; overlap, copies, memset and API costs
are retained independently. No duration subtraction or Event score fallback occurs.

Private `measurement-samples/v2` retains integer sample sums and auxiliary arrays;
public results retain compact v2 settlement evidence and SHA-bound native JSONL
artifacts. The coordinator rechecks exact means, original counts and owned artifact
bytes after the measurement child exits. ABBA order, null-baseline rule, thresholds,
whole settlements, original deadlines and serialized queue are unchanged.

The installed SDK's ordinary runtime launch APIs 56/60 have been observed with
`graphNodeId=0` and `graphId=UINT32_MAX`, contrary to the header's zero description.
This bounded path retains an explicit metadata warning and requires exact successful
ordinary API correlation. Actual GraphLaunch 333, other graph metadata, unsupported
launches, ambiguous/missing activities or recorder loss yield no native score.
Graph and cross-thread execution are not qualified by this channel.

The same installed trace includes an exact external/API/device correlation for
runtime `mcMemset` (kind 5, cbid 146). `ActivityAPI` documents either API domain,
while `Memset4` describes only driver correlation. The adapter therefore admits
only this observed successful runtime memset API, retaining its bytes and time
separately from the kernel score. Its observed zero node / UINT32_MAX graph ID
receives a separate metadata warning under the same no-GraphLaunch restriction.
Other runtime memset APIs remain unqualified; no timestamp-based ownership or
discarding of unmatched device records is used.

Normal setup and batch capture call `mcptiActivityFlushAll(0)`. The installed
`mcpti.h` contract says default flush returns only buffers with complete records;
forced flush may include incomplete records and is intended for session exit.
Every raw/v2 header declares `flushFlags=0` and
`flushPolicy="complete-records-only/v1"`. Setup and batch admission require both
fields exactly. Undeclared historical or forced-flush artifacts cannot enter this
new collection path; retained historical outcomes are not regraded.
Source/helper/binary hashes continue to separate the observed environment identity.
No drain loop, repeated flush, sample replacement, or Event fallback is added.
Missing activity still fails exact invocation coverage. Zero/reversed device
duration (`device_duration_nonpositive`), missing timestamps and actual timestamps
outside the batch are reported separately and remain score-blocking conditions.
This policy correction does not establish the cause of a prior zero-duration
record or prove live completeness with the new collector.

CPU checks validate the sampler and evidence contracts only. Full correctness,
three-profile hardware smoke and fresh qualification remain required before use
in a formal experiment.
