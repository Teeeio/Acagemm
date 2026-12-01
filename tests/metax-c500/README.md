# MetaX C500 CPU contract verification

This directory owns CPU-only tests for the new C500 adapter. No model, GPU, SMI,
compiler build, live Runtime or platform installation is started. Probe/Event/native
loader/build-load/release ports are explicit doubles. Numeric test values such as
two microseconds are synthetic fixtures, never C500 performance data.

`python -B tests/metax-c500/funnel-test.py` exercises the real shared engine,
C500 measurement adapter and coordinator through CPU probe/timer/process ports.
It checks passed-prefix screening without rerunning cases, all-selected-Profile
rejection, uncertain promotion, unchanged full counts and baseline/absent-config
behavior, typed correctness/timing/native failures, exact separate raw sample
containers, and release/binding/evidence gates. A controlled CPU clock checks
separate prefix, screening, remaining-correctness and full-benchmark elapsed
times, persisted observations, and omission of stages not executed. These clock
values are fixtures, not measured hardware costs. Native fixtures deliberately give
different Event and kernel-mean ratios, so Event fallback cannot pass the native
screening test. These observations establish stage and evidence semantics, not
screening quality, vendor timing stability or measured runtime savings.

`python -B tests/metax-c500/native-activity-test.py` exercises the real Python
native collector with explicit scalar library ports. Setup and batch artifacts
must declare zero flush flags and `complete-records-only/v1`; legacy/forced or
conflicting policies cannot produce a score. Complete 50/200 coverage passes,
while a zero-duration scored call, reversed duration and actual batch overrun
remain distinct failures, with no retry or sample replacement. Existing loss,
correlation, ordinary-launch, exact mean and auxiliary-cost checks remain active.
These fixtures do not compile the native helper or establish live MCPTI behavior.

`python -B tests/metax-c500/runner-test.py` checks exact timing invocation counts,
synchronization, units and original settlement rules; verifies one Event pair is
prepared before warmup and re-recorded only after synchronization, with unchanged
workload counts and individual sample intervals. A single-use Event is refused by
the existing capability probe. These doubles do not prove MACA latency or stability.

Owned-output finalizer fixtures call the real `benchmark_one` entry for warmup
zero/one and native/non-native candidates. They verify that prior outputs are
released before each scored start Event, while current invocation allocation,
call counts, synchronization and output checks retain their original boundaries.
Ordinary and typed invocation errors retain their cause or object identity; a
timed native-loader refusal still fails without another load. These CPU object
lifetime observations are not measurements of a GPU allocator or a noise remedy.

The raw-sample CPU regressions compare the complete Event/invocation sequence
with capture disabled and enabled, retain unsorted existing per-invocation values,
and verify unchanged formal statistics. The private measurement child is exercised
through the real run_task entry with 24 correctness cases, three profiles, 50
warmup calls, 200 samples, 2% tolerance and eight settlements per role. Tests check
RC/CR batch identities and frozen bounds, partial invocation and invalid-timer
failures, count-overflow refusal, and preservation of previous terminal bytes.
Coordinator success and failure paths use that producer through the execute
port; only observation summaries and a private-result path/hash reach the public
record. Unconfirmed release keeps the public observation unvalidated and its
counts explicitly null; it never converts unverified counts to zero. Missing or
mismatched fresh sample evidence cannot qualify a successful measurement. These checks establish capture and isolation behavior only: they
do not establish cross-process stability, timer resolution, distribution modes
or lower hardware overhead. All process release receipts remain CPU doubles.

The real `run_task` CPU fixture also witnesses the internal null-stopping option
through the existing per-profile wrapper. Only actual equal source bytes,
baseline payload purpose and exact host run/run/shared-input facts enable it.
Candidate, missing purpose, distinct bytes, different callable and non-boolean
shared-input facts keep it disabled; submitted opposite flags cannot override
the host. The original 24 cases, three profiles, 50/200 counts, eight-settlement
cap and task deadline are retained. This is not a live A/A stability claim.
The suite uses the existing real
correctness engine for all 24 scalar fixture cases; preserves both required
benchmark profiles; verifies candidate versus Oracle failure attribution,
independent Oracle/source drift, CPU-only benchmark refusal, no native fallback,
Oracle-native-load exclusion, terminal replay and nonpublishable fixture records.
Every runner test scopes an explicit Triton module double, so an installed vendor
Triton cannot initialize its driver or depend on MACA_PATH. Matching/mismatching
Triton pins and optional ImportError behavior are still checked; the missing-module
case uses `sys.modules['triton'] = None`, never the host package. The ABBA suite
injects Torch and workload ports and does not call the live runtime probe.

`node tests/metax-c500/adapter-test.mjs` checks exact version/device/vendor/timer
admission, refreshed environment drift, actual package store and Python AST
materialization, bound preparation receipts and immutable source verification.
Native/compiler receipts are labelled fixtures; no GPU compilation occurs.
Missing/foreign/unknown worker release stays quarantined.
The same CPU suite checks explicit native-mean timer selection, complete observed
library identity in the environment digest and immutable store preparation with
the exact frozen measurement descriptor. Event/native contract mixtures start no
build/load work. These are admission doubles, not MCPTI hardware verification.

Temporary files are created exclusively below `tools/metax-c500`; cleanup checks
the resolved root before removing the test's own directory. Override
`OPERATOR_C500_TEST_PYTHON` with the existing CPU Python interpreter on another host;
no dependency installation is performed.

These suites establish software behavior only. Real C500 qualification and
performance, MetaX fork compatibility and Linux lifecycle acceptance remain separate.

`python -B tests/metax-c500/diagnostics-test.py` replays retained real mcTracer and
mcProfiler reports with provenance hashes. It checks raw timestamp preservation,
resource fields, Kcycles/percent units, error and empty report rejection, frozen
on-demand flags, original deadlines, FATAL with exit zero, fresh-report ownership
and unique profiler casename. Process doubles never establish current C500
results. On Linux a real child/grandchild timeout check verifies owned process
cleanup without creating a detached session; this check is skipped on Windows.
CPU process doubles also cover a missing direct-child census entry, a zombie
leader whose `Popen` has not exited, denied signals, and live/unknown/unreaped
descendants. The direct child must be signalled and waited independently of its
census state; owner and pre-existing subtrees must not be signalled. Private
process evidence preserves unknown identities and failed cleanup. These doubles
do not establish which condition occurred in a retained hardware failure.
The runner suite passes a real correctness-engine candidate `NameError` through
the measurement coordinator with an explicitly doubled confirmed release: the
original error and partial coverage survive, diagnostics do not start, and no
benchmark or success is fabricated.

The diagnostic-release-test.mjs suite exercises real local service advance/cancel and the serial queue with CPU receipts: unconfirmed diagnostic ownership keeps the lane quarantined, preserves formal measurements and cannot be cleared by parent group exit or cancellation. Other backends retain their existing behavior.

An explicit CPU clock double also consumes the original 50ms cancellation wait
during metadata persistence. It checks prior committed and direct-cancel negative
receipts, unchanged cancel-marker deadlines, retained formal rows and no
qualification. Late positive, missing, foreign and boundary-mismatched receipts
remain quarantined; the suite does not increase the budget or infer release.

The diagnostic suite also checks two-role input/source attribution, one combined
trace with two complete ordered marker windows plus one combined profiler,
missing role/window/source/fingerprint refusal and shared original budget/release.
A CPU invocation of diagnostic_target proves ten calls per role and that candidate
input mutation prevents baseline execution. Synthetic marker controls remain
labelled CPU fixtures around retained real resources, never live-device evidence.
It also covers overlapping kernel-name refusal and retained unknown
trace phases, witnessed mcProfiler runtime API ranges and runtime ABI discovery.
It requires explicit --profile-from-start 0 / --counts 0 capability and command
arguments; a custom-only help witness is rejected. Timed-out profiler raw reports
are retained only after release and exact owner validation, never as accepted
metrics; a failed archive cannot replace the original execution error. CPU
callables witness warmup of both roles before Start and synchronization before Stop;
these doubles do not establish device counter interval correctness. Missing/reordered
phase receipts, original-budget exhaustion and a baseline's unconfirmed release
are negative paths, not accepted diagnostic evidence.

`python -B tests/metax-c500/reproducibility-test.py` exercises the bounded ABBA
observer with explicit Event/workload doubles. It checks retained frozen settings,
observation-only output, source drift, role errors and the shared original clock.
Coordinator fixtures use the real private measurement producer before injecting
observer failures; they preserve its complete formal results and release boundary.
No observed numbers in this CPU suite are live-hardware measurements.

The same suite covers the explicit `candidate-interleaved/v1` observation with
two frozen implementations and a separate Oracle. CPU ports exercise both full
24-case correctness results, every frozen profile, and each original-repeat
cycle's `comparison,candidate,candidate,comparison,candidate,comparison,comparison,candidate`
order. Raw Event microseconds, host-call nanoseconds, actual-load identifiers and
host-submit intervals remain distinct. Source/task drift, invalid identity or
counts, input mutation and tampered receipts cannot produce a successful
observation. Only this mode admits an explicitly null source-run identity;
the other four identities and legacy observer behavior stay strict.

Default `TritonLoadWitness` tests inject compiler/runtime ports without importing
a driver: actual doubled `load_binary` return handles bind CompiledKernel objects
and launches even when symbol names match. They check binary/source/handle
conflicts, unwitnessed or foreign launches, hook restoration, and refusal before
new loader/hash work during scored calls. Default activity-reader doubles require
explicit Kineto nanosecond APIs, exact workload/stream ordering and eight calls
per role; missing capability or units remains unknown. These instrumented device
activities never replace ordinary Event samples or establish exclusive GPU busy
time. The runner suite separately checks original correctness-default forwarding
and refusal of this candidate-only mode through `analysisOnly`. All such values,
function handles, binaries and process releases are labelled CPU fixtures; real
Triton-fork compatibility and measurement reproducibility still require hardware.

`python -B tests/metax-c500/analysis-runner-test.py` checks the observation-only
coordinator branch using explicit owned-probe and Collector doubles. Tracer-only,
profiler-only and combined requests invoke only the requested tools after probe
release. The full correctness engine, graded measurement stage, candidate import
and ABBA are forbidden. Records preserve exact source/package identities while
marking correctness not run, benchmark empty and publication false. Negative
cases cover prior-source identity/digest, staged byte drift, independent Oracle,
target, check/analysisOnly contract, disabled/duplicate tools, original deadline,
typed or malformed/nonzero/timed-out probe, tool failures, simulated diagnostics
and unconfirmed process release. Unconfirmed ownership blocks later tools and
preserves the original error. These doubles establish routing and terminal
semantics, not a current hardware collection or previous-test release proof.

The diagnostic CPU suite also exercises explicit candidate-only profiler with a
paired tracer, unchanged default paired behavior, real collector-to-public cost
projection, shared invocation deduplication, probe-only failure cost, actual zero
and missing/invalid duration handling. No timing or hardware acceptance follows
from these synthetic process receipts.
