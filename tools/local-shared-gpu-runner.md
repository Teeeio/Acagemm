# Local shared GPU runner

## Fixed Triton admission probe

The existing runner has an explicit `--qualify-triton` weak-preflight branch.
Only the trusted composition selects it through the original supervisor with a
`target-qualification` binding, not invented package/Mission identities. It uses
an empty owned cache and the existing TritonLoadWitness for actual binary bytes,
function handles and matched launch enter/exit; synchronization and a fixed small
output check must succeed. There is no candidate fallback, operator case, Oracle
matrix, timing benchmark, Gate verdict or publishable result in this branch.
Its JSON is insufficient alone: the resolver also rechecks CPU/runtime/probe
identity and the supervisor's exact original exit/release receipt. Unknown release
keeps the same durable preparation/resource barrier. The ordinary Python package
runner, complete independent Oracle matrix and formal thresholds are unchanged.

`local-shared-gpu-runner.py` is the MVP NVIDIA adapter. It reuses the existing
Correctness/Benchmark contract and process supervisor while replacing the C550
probe with `nvidia-smi` and CUDA event timing. It requires a CUDA-enabled Python
runtime (the repository setup uses `.gpu-venv`) and executes the candidate and
independent oracle from the task-owned directory. `nvcc` is only required when
the selected language adapter needs CUDA compilation; Python/Torch execution
can use a driver-visible GPU without a compiler installation.

The adapter is selected by `OPERATOR_TEST_BACKEND=local-shared-gpu` and can be
used through the existing `local-c500-service-client` queue port. It does not
create a second scheduler. `OPERATOR_GPU_PYTHON` can point to another CUDA
Python installation on the same drive. Without that override, the runtime picks
`.gpu-venv/bin/python` on Linux/POSIX or `.gpu-venv/Scripts/python.exe` on
Windows, then falls back to `python3` or `python` from `PATH` respectively.
On WSL, set `OPERATOR_GPU_NVIDIA_SMI=/usr/lib/wsl/lib/nvidia-smi` when that
directory is not already on `PATH`. The production Python adapter passes
`requireCudaToolkit=false`; compile-time adapters should opt into the stricter
probe with `OPERATOR_GPU_REQUIRE_NVCC=1`.

This is a shared, non-isolated development backend. Package admission must
declare `isolation.kind=shared-host-gpu`, `policy.allowSharedHostGpu=true`, and
`policy.packageBoundary=adapter-enforced`. Results carry
`source=local-shared-gpu`, `executionMode=gpu`, and `publishable=false`; they do
not satisfy a formal C550/C550 publication Gate. Cancellation and terminal
resource release still use the existing durable supervisor.

The adapter derives the execution target from the driver instead of hardcoding
it. `_probe_nvidia` queries `name,driver_version,memory.total` and separately
runs the optional `--query-gpu=compute_cap` probe implemented by
`_resolve_architecture`, which reports `sm86` for `compute_cap=8.6`. The
architecture is **never inferred from the device name**: when the driver does
not expose `compute_cap`, or returns an empty, non-numeric or non-`major.minor`
value, the architecture stays undeclared and `architectureNote` records why.
Normalization keeps the authoritative probe under `environment.targetProbe` and
derives two independent scope dimensions from it: `hardware` remains the vendor
category `nvidia-gpu` while `architecture`, `device` and `driverVersion` are
copied when resolved. `experienceEvidence` receives `architecture` only when the
driver confirmed one. `publishable` stays `false`.

The declared tensor contract (`correctness.tensors`) and per-dtype tolerance are
enforced by the base runner exactly as described in `tools/local-c500-runner.md`;
this runner adds no weaker path.

Optional diagnostics reuse the base runner's collection path and follow
`tools/local-c500-runner.md`. `OPERATOR_DIAGNOSTICS_MODE` defaults to
`unavailable`: a real mcTracer/mcProfiler command or binary is still invoked
when present, a missing tool is reported as `unavailable`, and explicit `mock`
mode only ever emits `status=mocked` / `source=mock` / `simulated=true` without
executing anything. The projected binding carries the queue run identity from
`task.payload.requestId` (never the backend `taskId`) and leaves unknown
observations `null`; a record without a source is conservatively `unknown` and
mock/simulated provenance always wins over a contradictory `completed` status.
Diagnostics are never derived from benchmark timings.

The runner requires a distinct prepared oracle file and writes a structured
`status=failed` result (including phase, role, and error code) even when
preflight or module loading fails before normal artifacts exist. This keeps
queue polling finite and diagnosable. Candidate code may import modules from
the prepared package root; it cannot resolve host paths.

The adapter prepares oracle-produced inputs recursively before correctness or
benchmark execution: CPU tensors move to the current CUDA device once, while
already-correct CUDA tensors keep their identity. Mapping/list/tuple containers,
tensor aliases, scalar metadata, dtype, shape, layout and strides are preserved.
The reference-cache lookup uses these prepared inputs and their CUDA device.
Transfers and their synchronization occur before the timed paired schedule;
candidate and reference share exactly the same prepared profile object.

The Event sampler checks input devices before warmup and output devices outside
the Event interval. No tensor, residual CPU tensors, foreign CUDA devices or
CPU-only outputs fail closed as `OPERATOR_INPUT_DEVICE_INVALID` or
`OPERATOR_OUTPUT_DEVICE_INVALID`, role `backend`. Device presence in the host
alone cannot make CPU operator work into GPU measurement. Failed transfers or
unsupported layouts never fall back to CPU timing. Existing CPU-generated
oracle files do not need modification.

The adapter replaces the timing primitive without replacing the settling rule. The settling rule that decides
which reading is scored (`_settle_measurements`, its tolerance and its cap) is
the base runner's, so both backends score readings taken under one contract; see
the "Settled scored reading" section of `tools/local-c500-runner.md`.

Production sampling is restored to the exact frozen r2 runner
(`80b69d4fac7b7515ef9be932b90756e64b1af411f9f19a12b72feff1b0f038b4`).
Each full settlement creates one pair of timing Events after the existing
`_before_samples` hook and synchronization. An empty record/end synchronization
initializes their lazy CUDA resources outside scoring, without invoking the
operator. The declared samples reuse this pair; every sample contains exactly
one `run`, its own end synchronization, then an elapsed-time read. Warmup and
sampled outputs are checked and explicitly released outside scored intervals,
before the next start record. Event setup and a previous output's destruction
cannot enter a later sample. Warmup/repeat counts, full-settlement cap, p50
statistic, ABBA schedule and agreement/acceptance thresholds are unchanged.
There is no CUDA Graph, cache flush, GC disabling or frequency lock. The r2
result metadata remains unchanged; no later protocol identity is backfilled.

The r3 `batched-per-call-events/v1` experiment was not accepted for production.
It retained 200 distinct Event pairs with only a final scored synchronization;
the observed small-profile measurements failed the original comparability
rule. Its exact sampler, CPU tests and documentation are retained under
`release/local-gpu-timing-20261026-campaign/inputs-r3-retained`, with original
packages and failed hardware evidence left unchanged. Its readings must not
be mixed with r2 baselines. Returning to r2 does not establish timing stability
or attainment of the optimization target; the shared-host measurement admission
remains unproven under the unchanged acceptance rules.

`tests/shared-gpu-sampler-lifecycle-test.py` proves r2 Event initialization/reuse,
per-call synchronization and percentile readings, untimed output release,
exact 50/200/8 calls and original hook ordering with CPU-only doubles.
Final per-call synchronization or elapsed-time failures cannot return a prior
settlement as a successful score. Non-finite/non-positive observations fail
the original paired agreement rule. These checks do not run GPU work or prove
hardware timing stability; correct operator stream ordering remains required.

`tests/shared-gpu-input-device-test.py` covers CPU factories, nested aliases and
layout, shared paired inputs, cache device, untimed copies and typed refusal
using CPU-only device doubles. The optional real GPU smoke now also starts with
CPU factories and asserts CUDA inputs in both roles; it is not run by the CPU
regression. Historical timings produced without this device check stay in their
original records and do not become verified GPU correctness or latency.

## Post-measure Triton execution observation

Real candidate tasks attach an advisory `executionObservation` after the fixed
runner has completed. No new API, Agent, Mission or diagnostics selector is
required: existing source admission and candidate submission through the same
public queue reach this runner. `diagnosticComparison` remains MetaX-only and is
not used or relabelled as NVIDIA support.

The runner reuses `TritonLoadWitness` from `metax-c500/reproducibility.py`.
Before measurement and during each candidate sampler's untimed warmup it observes
only actual `load_binary` input bytes and returned function handles. Recording
errors preserve the original loader return or exception. The load wrapper is
restored after warmup and before the first Event is recorded in every sampler;
reference warmup does not enable it. No observer JIT or launch hook is installed
in the graded sampling path. Failed or unconfirmed restoration blocks the
sampler rather than allowing an instrumented value to be scored. Merely failing
to record optional evidence still leaves the original formal call unchanged.

After successful formal execution, the runner retains the exact measured
candidate module and first primary input object, then performs one registration
call and one observed call using Triton's JIT and launch hooks. Loaded bytes,
function handle, kernel source, compiler metadata and launch submission intervals
are bound by the existing witness. All hooks are restored afterwards. Only the
original task deadline is available; an absent or expired deadline skips calls.
The original supervisor still owns the entire process and its resource release.

The receipt is saved at `analysis/triton-execution-observation.json` and attached
to the result. It is `advisoryOnly=true`, `publishable=false`, and
`usableForOptimization=false`; optional observation errors never replace the
formal correctness, benchmark or verdict. Post-measure launches prove only those
calls. The earlier formal branch and any candidate-private fallback cache remain
unknown. Retaining an input object does not prove its contents were unchanged.
Uncaptured loads, unsupported hooks, conflicting hooks, no witnessed Triton launch,
source drift and partial records remain unknown, without a cache-directory scan.
Raw pre-measure loads have no inferred source role: a source role is assigned
only when an actual post-measure launch is bound to the corresponding JIT source.

Host submission intervals include observation overhead and are not device kernel
time. No device time, GPU busy time or correction by subtraction is fabricated.
The existing CUDA Event measurements remain the original whole-call measurements.
CPU injection tests verify wiring and noninterference only; installed Triton 3.2
compatibility and actual device evidence still require a public-queue execution.

Nearest CPU checks are `tests/shared-gpu-build-env-test.py` and
`tests/metax-c500/reproducibility-test.py`. Hardware-disabled, mock, simulation and
baseline tasks do not activate this observer.

## Build environment bootstrap

A custom CUDA-kernel candidate can only build when three things hold, so the runner
applies all three itself:

| Requirement | Value | Why |
|---|---|---|
| `TMP` / `TEMP` | an ASCII directory | On a profile whose 8.3 short name is non-ASCII, nvcc's own MSVC bootstrap fails with `nvcc fatal : Could not set up the environment for Microsoft Visual Studio`. Fixed before the interpreter starts |
| `PYTHONUTF8` | `1` | torch writes `build.ninja` in the locale codec (cp936 here) while ninja reads UTF-8. CPython's UTF-8 mode is fixed at startup (`sys.flags.utf8_mode`), so it cannot be fixed in-process |
| the interpreter's own directory on `PATH` | derived from `sys.executable` | torch resolves `ninja` through `PATH` alone (`verify_ninja_availability`), and the production path starts the venv interpreter by absolute path — a venv that was never activated. `ninja.exe` beside `python.exe` is otherwise invisible, and the build stops before `build.ninja` exists with `RuntimeError: Ninja is required to load C++ extensions`. `_ensure_toolchain_path()` leads `PATH` with that directory and is a no-op when it is already present, so an operator who activated the venv keeps their order |

All three are needed together: with `PATH` alone fixed, a candidate's own `load()`
still failed. The third is not a quirk of this host — any machine whose `ninja` is
installed only into the virtualenv fails the same way — and, like the other two, it is
invisible in the verdict when the candidate wraps its build in `try`/`except` and falls
back to pure PyTorch: correctness and the benchmark both pass with no kernel running.

`_ensure_toolchain_path()` runs **before** the re-exec bootstrap, because the bootstrap
copies the current `os.environ` into the child.

The ASCII root is `OPERATOR_GPU_BUILD_TMP` when set, otherwise
`%SystemDrive%\acagemm-build-tmp`. An explicit override is exclusive: when its
resolved path is not ASCII, bootstrap is skipped and the caller's TEMP/TMP
remain in effect; it never falls back to another drive. Native builds still
require a suitable ASCII path and their existing build evidence checks apply.
The re-exec is idempotent: a sentinel variable
(`OPERATOR_SHARED_GPU_ENV_RELAUNCHED`) makes it happen at most once, and the
child's exit code becomes the runner's.

Bootstrap failure is **soft**: if no ASCII root is available or it cannot be
created, the runner continues in-process exactly as before. These variables
decide whether a native build can succeed — they are not a precondition of any
Mission, so a convenience must not become a new failure mode. Python/Torch
Missions are unaffected either way: the runner's own file I/O is explicit UTF-8
and the frozen generated `run.py` performs no file I/O at all.

`OPERATOR_TEST_BACKEND=local-shared-gpu` is not the only entry point: the same
bootstrap covers both Node spawn branches, including the Windows job-object
branch, which accepts no environment option at all.

## Native build requirement

A working toolchain is only half of it. Both checks that already existed pass a
candidate that never compiled anything: the generation side asks whether the diff
touched `operator.cu` — it labels its own answer `contentEvidence: 'pattern_only'`,
because a pattern match shows the language was *declared* — and the execution side
reads correctness and timings, which a pure-PyTorch fallback satisfies as well as, or
better than, a real kernel. A candidate that wraps its build in `try`/`except` and
falls back therefore reported `full_success` with an empty build directory. Nothing
asked whether a build happened. The runner is the only place that can be asked: the
candidate's `run.py` is executed **in the runner's own process**, so the compile
happens there and nowhere else.

The rule is derived from the candidate, not from a new parameter. The language
adapter declares `sourceExtensions: ['.cu', '.cpp']` and requires `operator.cu` in the
workspace, and preparation writes `implementationFiles` verbatim into the task
directory — so *native source is present in the task directory* is exactly the
statement "this candidate is expected to compile". No language id is plumbed through
the frozen task payload, which is digest-bound and compared verbatim on replay.

Two pieces of evidence are accepted, either one sufficient:

| Evidence | Covers |
|---|---|
| a `torch.utils.cpp_extension.load` / `load_inline` call that returned a module backed by a real on-disk `.pyd`/`.so`/`.dll` | the normal route, including a torch cache hit that writes nothing new |
| a `.pyd`/`.so`/`.dll` under the task directory with an mtime inside this run | a build route that does not go through torch — the adapter allows `CMakeLists.txt` |

Neither is sufficient alone: grading on files alone would fail a legitimate cache hit,
and grading on `load` alone would fail a non-torch build. Both are needed to be
unsatisfied before the run is failed. A stale artifact from an earlier run never
counts, so the mtime test is what stops a leftover file from standing in for a build.

When neither holds and the run carries no failure of its own, the result becomes
`status=failed` with `code=OPERATOR_NATIVE_BUILD_MISSING`, `phase=build`,
`role=candidate`. The observation is always recorded under `nativeBuild`, on successful
runs too, so the evidence trail says what was built rather than only that something
was.

The guard is written as "not already `failed`" rather than "is `completed`" on
purpose: the base runner's success status is `completed` (`local-c500-runner.py`) while
`passed` is the *correctness sub-record's* status, and an earlier version of this check
tested for `passed` — so it never fired. A replay of the real fallback candidate
recorded `satisfied: false` and still reported `completed`. That is the same defect
shape this check exists to catch, which is why `tests/shared-gpu-build-env-test.py`
asserts against the string the runner actually writes, and why the check was settled by
replaying retained candidates rather than by unit cases alone.

Details that matter:

* The verdict is applied **before** normalization, because normalization decides
  whether the run leaves learnable evidence from the final status — and a run whose
  kernel never built must not enter the experience store.
* An already-failed result is never relabelled: this adds a verdict, it does not
  overwrite one.
* Observed correctness and benchmark readings are kept, not erased. They happened;
  the point is that they happened *without a kernel*, and `error.details.note` says
  they are not this language's readings.
* The observer records the exception a candidate swallowed. That is the only
  remaining evidence of *why* nothing was built, and it is what makes an environment
  regression distinguishable from a candidate that never called `load` — which is why
  `role` stays `candidate` for the candidate's own bridge failing its contract.
* `load()` is wrapped, never replaced: an exception the candidate raised still
  propagates to the candidate. The runner observes; it does not decide for it.

This is scoped to the shared-GPU runner. The same defect class exists for any native
language on any backend, but the C550/MXMACA path has no adapter on this machine and
is not changed here.

## Failed result normalization

Normalization never downgrades a real typed failure. It adds
`schemaVersion=operator-studio.shared-gpu-result/v1`, forces
`publishable=false`, and rewrites `result.json` atomically (temporary file +
`os.replace`). A base correctness failure whose typed `failure` has
`phase=correctness` and `role=candidate` is preserved verbatim, including its
attempted `caseResults` prefix, counts and real error strings; it is never
replaced by a generic `not_run` record. That preservation covers every base
correctness stage: a throwing oracle input generation (`role=oracle`), a
candidate output shape/type error or candidate `run` throw (`role=candidate`),
and a reference-cache failure (`role=backend`) each keep the real earlier passed
cases instead of collapsing to `not_run`. Metrics that were never computed stay
`null`. Any stale `result.json` already in the task directory is dropped before
the run, so a preflight, probe or backend failure can never be masked by a
previous successful result.

`environment.targetProbe` keeps the authoritative driver probe. `hardware`
stays the vendor category `nvidia-gpu`, while `architecture`, `device` and
`driverVersion` are copied only when the driver confirmed them. Without a real
probe (preflight/probe failure) `liveHardware=false`, `targetProbe=null` and no
GPU identity is claimed.

`experienceEvidence` compatibility for successful executions is unchanged. A
failed `experienceEvidence` is attached only for a genuine candidate
correctness failure — `status=failed`, `benchmark=[]`, a real probe, and a typed
`OPERATOR_CORRECTNESS_MISMATCH` / `OPERATOR_CANDIDATE_EXCEPTION` at
`phase=correctness`, `role=candidate` with a consistent attempted prefix — and
is bound from `payload.requestId`, `payload.missionId`, `payload.candidate`
and the admitted package digests, never from a backend task id or active state.
Oracle, probe, preflight and benchmark failures carry no eligible failed
operator observation.

Run the real smoke and production queue checks with:

```powershell
npm run e2e:shared-gpu
npm run e2e:shared-gpu-service
```

The checks are opt-in and are not part of hardware-free release verification.

The shared engine now retains all already-taken settlement summaries in
`benchmark[].measurementEvidence`, final `min`/`max`, and the full immediate
`referenceMeasurement`. The contract is documented in
`tools/local-c500-runner.md` (Retained measurement evidence). It adds no device
call, tool replay or measurement threshold. Local p50 agreement does not establish
cross-run stability (`crossRunComparability=unknown`); an unsettled immediate
reference/candidate pair cannot supply a `speedup`, while formal readings and
existing Gate rules remain unchanged.
