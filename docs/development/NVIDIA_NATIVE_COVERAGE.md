# NVIDIA-NATIVE-COVERAGE — local custom-kernel chain (§15.2 item 5)

Status (2026-09-22): a **real custom CUDA kernel chain runs on the local machine**.
nvcc 12.4 and MSVC 14.44 build a CUDA extension from source, Python loads it, it
executes on the RTX 3060 Laptop GPU, and its results are numerically correct
against an independent torch reference in all three families the plan names —
elementwise, reduction and GEMM.

This is reported **separately from `G-LOCAL-CORE`**, as the plan requires. It is
**capability evidence only**: it produces no candidate, exercises no Mission, is
not an input to any Gate, and is not publishable.

## What was run

[`.operator-studio-local/cuda-kernel-probe/native-coverage.py`](../../.operator-studio-local/cuda-kernel-probe/native-coverage.py)
(git-ignored) compiles one extension holding three hand-written kernels and checks
each against a torch reference computed a different way:

| Family | Kernel | Shape | Reference | Max abs diff | Result |
| --- | --- | --- | --- | --- | --- |
| elementwise | `out = x*y + x` | 2²⁰ | torch elementwise | 9.5e-07 | correct |
| reduction | double-accumulated block sum + `atomicAdd(double)` | 2²⁰ | `x.double().sum()` | 0.0 | correct |
| GEMM | 32×32 shared-memory tile | 256×256×256 | `a @ b` | 4.6e-05 | correct |

The GEMM tolerance is 1e-4 relative: fp32 accumulation over K=256 lands near
√K·eps ≈ 2e-6, while a wrong tile or a missing bounds check would be O(1). The
reduction is asserted at 1e-12 relative against torch's double sum, and in this
run it matched exactly — the kernel accumulates in double precisely so the result
does not depend on atomic order.

One correction worth recording, because it is the project's usual failure shape:
the first run reported the reduction as **incorrect** at 5.7e-06. The kernel was
not at fault — the probe wrapped the returned Python float with `torch.tensor(...)`,
which defaults to float32 and rounded the value before comparing. A single-variable
re-check (same tensor, three different references) showed the kernel equal to
torch's double sum exactly and the error entirely in the wrapper. The comparison
was fixed; no tolerance was loosened to make it pass.

## The environment recipe

Four environment facts make the difference between a working build and
`nvcc fatal` / `C1083` / `Ninja is required`. The first three are about the Chinese
locale and this repository's non-ASCII path; the fourth is about how the production
path launches its interpreter. None is about CUDA, and none is a change to any
frozen contract:

1. `TMP`/`TEMP` must be an ASCII path. The user profile is `C:\Users\棉被暖人心`,
   and nvcc's own MSVC bootstrap fails on its non-ASCII short name.
2. `PYTHONUTF8=1` must be set **before the interpreter starts**. torch writes
   `build.ninja` in the locale encoding (cp936 here) while ninja reads UTF-8, so
   the include paths reach `cl.exe` garbled.
3. A `build.ninja` written before fix 2 must be deleted once; afterwards builds
   are repeatable with no cleanup.
4. The interpreter's own virtualenv directory must be on `PATH`. torch resolves
   `ninja` through `PATH` alone (`verify_ninja_availability` runs
   `ninja --version`), and the production path launches
   `.gpu-venv/Scripts/python.exe` **by absolute path** — a venv that was never
   activated. So `ninja.exe` is invisible even though it sits in the same directory
   as `python.exe`, and the build stops before `build.ninja` is written at all.

Fact 4 is not a quirk of this machine. Any host whose `ninja` is installed only
into the virtualenv — the normal case — fails identically, and it fails **silently**
if the candidate wraps its extension build in a `try`/`except` and falls back to
pure PyTorch: the correctness cases and the timings all still pass, with no kernel
running. Nor is fact 4 special in that respect: a candidate that guards the call
swallows *every* one of these failures, plus its own mistakes, and the verdict
cannot tell the difference. All four are needed together — measured, not inferred:
with `PATH` alone fixed, the candidate's own `load()` still failed; with all four,
it compiled and loaded.

The runner applies all four itself (`tools/local-shared-gpu-runner.py`): facts 1–2
through the re-exec bootstrap, fact 3 through one clean build, and fact 4 through
`_ensure_toolchain_path()`, which leads `PATH` with the interpreter's own directory
and is a no-op when the operator already activated the venv.

The diagnosis behind facts 1–3, including the single-variable proofs and the
`subst`-drive and non-ASCII-path hypotheses that turned out to be wrong, is in
[`run-g-local-core-batch.md`](../../scripts/run-g-local-core-batch.md).

### How fact 4 was found

Not by reading the code. A `cuda-cpp-extension` Mission ran end to end with
`full_success`, 4/4 correctness cases and a benchmark reading **faster** than the
baseline — all of it produced without a single kernel executing. What exposed it was
the **filesystem**, not the verdict: the two candidate extension directories
(`…/torch_extensions/…/affine_relu_ext_c02`, `…/operator_studio_affine_relu`)
contained no files at all — the signature of `verify_ninja_availability()` raising
before `build.ninja` is written. The identical unguarded build then compiled
(`nvcc … operator.cu → operator.cuda.o → affine_relu_ext_probe.pyd`, ~64 s cold)
the moment the only difference was `Scripts` on `PATH`, and the same invocation
through the real runner reproduced it end to end.

The lesson is the one this repository keeps relearning: a passing verdict is not
evidence about *what ran*. Correctness and timing cannot distinguish "the kernel
executed" from "the kernel never built", so a language contract that only checks
that the diff *touches* `operator.cu` is checking the wrong thing.

## What the run after the fix proved

The same diagnostic was re-run after fact 4 was applied, one `affine` Mission,
`E2E_GPU_IMPLEMENTATION=cuda-cpp-extension`, production autopilot. It reported
`full_success` again — and this time the kernel was real, established from the
artifacts rather than from the verdict:

* the candidate's own `build_directory` holds `build.ninja` (13:53:37),
  `operator.cuda.o` and `affine_relu_ext.pyd` (13:54:48) — **71 s** cold, inside the
  runner, inside the run;
* replaying the candidate's `load()` unguarded returns the module, and `_ext_op` is
  not `None`;
* its fused kernel reads **5.12 µs** p50 against the candidate's own pure-PyTorch
  fallback at **14.34 µs** — the same process, the same inputs, identical
  correctness (9.5e-07 against the torch reference). The graded reading for that
  candidate was 4.096 µs, and for the fallback candidate in the same run 10.24 µs,
  so the two verdicts *were* measuring different things — but only the artifacts
  could say which.

## The check that was missing, and where it now lives

Fixing the environment made a build *possible*; it did not make anyone ask whether one
*happened*. Neither existing check could: the generation side's language contract only
matches a pattern in the entry text and reports its own answer as `pattern_only`, and
the execution side reads correctness and timings, which a pure-PyTorch fallback
satisfies at least as well. The forcing point therefore belongs to the **test queue**,
not to candidate generation — and concretely to the runner, because the candidate's
`run.py` is executed inside the runner's own process, so the compile happens there and
is observable nowhere else.

`tools/local-shared-gpu-runner.py` now requires, for any candidate whose task directory
contains native source, that either an extension load returned a module backed by a real
on-disk compiled artifact, or a compiled artifact was written under the task directory
during this run. When neither holds, a run that carries no failure of its own becomes
`status=failed` with `OPERATOR_NATIVE_BUILD_MISSING` at `phase=build`, `role=candidate`;
the observation is recorded under `nativeBuild` on successful runs too. The
toolchain-less fallback that this document describes would now be a failure rather than
a `full_success`, and the exception the candidate swallowed is preserved in the record
as the diagnosis.

Both directions were then settled by replaying the two retained candidates from that
diagnostic through the real runner (fresh copies under
`.operator-studio-local/native-build-check-replay/`), which is what the unit cases could
not answer:

* the candidate whose kernel is real reports `completed` with `satisfied: true`, its
  load recorded as returning the `.pyd` inside its own build directory;
* the candidate that swallowed a `FileNotFoundError` and fell back reports
  `status: failed`, `OPERATOR_NATIVE_BUILD_MISSING`, `build`/`candidate` — with the
  swallowed exception in the record verbatim.

That replay also found a defect in the check itself: it had been guarded on
`status === "passed"`, but a successful shared-GPU run is `"completed"` — `"passed"` is
the correctness sub-record's status. The check therefore never fired, exactly the defect
shape it exists to catch. `tests/shared-gpu-build-env-test.py` now asserts against the
string the runner actually writes.

It was then exercised on the production path itself (2026-09-23, an `affine` Mission with
`E2E_GPU_IMPLEMENTATION=cuda-cpp-extension`, run twice). Every candidate got the right
verdict, and the two shapes that used to end in `full_success` — with a *faster* benchmark
— now end in `OPERATOR_NATIVE_BUILD_MISSING`:

| Candidate | What it did | Verdict |
| --- | --- | --- |
| baseline (`python-shared-gpu`, no `.cu`) | nothing to build | `required: false`, no observer installed, `completed` |
| candidate | built for real | `required: true`, `satisfied: true`, `load` returned the `.pyd` in its own `.operator_build` |
| candidate | passed a `build_directory` it never created | `failed`, `OPERATOR_NATIVE_BUILD_MISSING`; the `FileNotFoundError` it swallowed is in the record |
| candidate | never called `load` at all | `failed`, `OPERATOR_NATIVE_BUILD_MISSING` |

Neither of those two Missions reached `full_success`, where the pre-change run of the same
Mission had. The blocker was `ROUND_EXPERIENCE_TIMEOUT` in both, on the rounds that *did*
have a learnable candidate — a pre-existing condition (collect is capped at 3 s while a
cold environment-resolver query takes 5–7 s; see the R5 diagnosis in
`docs/development/evidence/experience-study-20260915/status.json`) that this change does
not touch. The change can only be a secondary contributor: a round whose candidate fails
at build leaves no learnable evidence, because the failed-observation rule admits only
`phase=correctness`/`role=candidate`, so the driver's observation-ready break waits
through further rounds. The driver is not stable in general — three of the 27 retained
pre-change PyTorch runs failed too — and it is not part of the release gate, which passes.

A second candidate in that run read 1.49× faster **with no kernel at all**: it passed
a `build_directory` it never created, and torch's `file_baton` opens
`<build_directory>/lock` with `O_CREAT | O_EXCL` before creating the directory, so
`load()` raises `FileNotFoundError` immediately. That is a candidate-side mistake, not
a runner gap — but it is swallowed by the same guard and produces the same
indistinguishable "improvement".

## Reproduce

One command. The probe checks facts 1 and 2 itself and re-executes itself once when
they are missing, rather than building something that fails for a reason the
operator cannot see:

```bash
.gpu-venv/Scripts/python.exe .operator-studio-local/cuda-kernel-probe/native-coverage.py
```

It exits 0 only when all three families built, executed and matched. The build
root is `C:\nvcc-tmp` (an ASCII temp outside the repository, which is unavoidable
— the repository path itself is not ASCII) and the build directory is
`.operator-studio-local/cuda-kernel-probe/build-native/`, both git-ignored.

## Boundary

This proves the **compile / load / execute / verify** chain and the three operator
families on this machine. It does not prove a Mission can produce such a candidate
end to end, does not measure performance, and does not establish ABI or
custom-compile coverage for any other target — `G-TARGET` still has to close that
against real custom kernels on Ascend/MUSA, as the plan states. Triton remains
absent from this venv. Nothing here is live-hardware Mission evidence, and
`publishable` stays false.
