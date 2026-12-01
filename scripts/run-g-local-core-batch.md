# G-LOCAL-CORE batch dispatcher (`run-g-local-core-batch.mjs`)

Status: the batch entry point for the G-LOCAL-CORE gate
(`.dev_plan/Acagemm_Iteration_Plan_v1.md` §15.2/§15.4). It answers one question:
*can the production workflow, started from the official entry on this local NVIDIA
machine, settle fully-correct new Candidates on the twelve frozen Missions, with
every Mission reaching an explainable terminal and confirming its resource release?*

It defines no second driver, scheduler, provider, Gate, matrix or verdict rule.
Each Mission runs the unchanged driver
`scripts/e2e-shared-gpu-agent-iteration.mjs` as a child process, and each Mission's
verdict is that child's own `summary.json`, read verbatim.

## Scope

* One child per Mission, `E2E_GPU_MISSION_SET=g-local-core` and
  `E2E_GPU_LAUNCH_MODE=production-entry` — the Mission set requires the official
  TUI → Production API → Runtime entry, not a harness-spawned server.
* Strictly serial. The local GPU is a single resource, so parallel children would
  measure each other; and a Mission that crashes its Runtime must not take the
  other eleven with it.
* The roll-up is the unchanged pure `summarizeLocalCoreBatch` from
  `scripts/local-core-acceptance.mjs`; the dispatcher adds no counting of its own.
* The roll-up input is **exit-aware**. A Mission's retained verdict is passed to the
  aggregate only when that child exited with code 0 and no signal; an abnormal exit
  (`code != 0`, or any signal such as `SIGTERM`) is projected as the conservative
  failure shape — outcome `failure`, every success/adoption/gain/release flag false,
  family preserved, reason `child_exit_unsuccessful` — and a clean exit with no
  verdict keeps the reason `no_local_core_verdict`. A success summary written before
  a child died therefore stays diagnostic evidence and cannot be counted as a
  successful Mission. The raw summary bytes, the result's real exit code/signal and
  its `report.missions` verdict entry are all preserved verbatim, and the recovery
  ledger is never rewritten to match the projection. This holds identically on a
  fresh run and on `--resume`, which reuses the settled evidence without
  re-executing the Mission.

## CLI

```bash
node scripts/run-g-local-core-batch.mjs                     # the full frozen twelve
node scripts/run-g-local-core-batch.mjs --missions=<id,...>  # a subset (a smoke)
node scripts/run-g-local-core-batch.mjs --resume=<batchRoot> # reuse settled Missions
node scripts/run-g-local-core-batch.mjs --budget-ms=<n>      # per-Mission budget
node scripts/run-g-local-core-batch.mjs --runtime=<name>     # provider runtime
node scripts/run-g-local-core-batch.mjs --batch-root=<dir>   # new batch evidence directory
node scripts/run-g-local-core-batch.mjs --plan-only           # preview the resolved plan, run nothing
```

`--plan-only` is a **boolean**, not a sixth value flag: it takes no `=`, carries no
value, and may appear at most once. `--plan-only=true`, `--plan-only=1` and an empty
`--plan-only=` are refused rather than guessed at, and a repeated `--plan-only` is an
error. When the flag is absent the parsed result is exactly the old one, so existing
invocations are unaffected.

Five value flags are supported: `--missions`, `--resume`, `--budget-ms`, `--runtime`
and `--batch-root`. Every one of them takes its value through a **mandatory `=`**,
and the value's trimmed form must be non-empty. A bare `--missions`, a bare
`--batch-root`, or any `--flag=` / `--flag=   ` is rejected before planning, so a
half-typed flag can never fall back to the full frozen twelve. The value is kept
verbatim, trailing and leading whitespace included, and an embedded `=` belongs to
the value (`--runtime=a=b` is the value `a=b`). Repeating the same flag in one
invocation is also an error, even when both values are identical: the second
occurrence would otherwise silently win. Arguments are processed in order:
`--help` / `-h` prints usage and exits when encountered; an earlier malformed
argument still fails (for example, `--missions --help` is rejected).

* `--missions` defaults to all twelve. An unknown, misspelled or **explicitly
  empty** list is an error before anything is spawned — an empty list must never
  silently expand to the full set, because that spends twelve GPU runs on a typo.
  Ids are trimmed, and a Mission may not be dispatched twice in one batch. Because
  the value is mandatory, `--missions` with no `=` is refused too; the full twelve is
  selected only by omitting the flag entirely.
* `--budget-ms` may tighten the driver's own frozen bound
  (30 s – 30 min) but never widen it.
* `--resume` reuses only ledger-bound, validated settlements. It dispatches a
  Mission only when the ledger and its directory show that it never started.
  It does not retry failed or interrupted execution automatically.

## Preview: `--plan-only`

A batch is hours long, so the resolved plan is worth reading before spending it.
`--plan-only` prints the resolved plan as JSON and exits `0` **before any child is
spawned**: no batch root, no lock, no ledger, no report. Planning itself is delegated
entirely to the unchanged pure planner, so a preview cannot disagree with what
`--missions`, `--resume`, `--batch-root`, `--budget-ms` and `--runtime` would actually
resolve to.

The JSON document is exactly this shape (field order included):

```jsonc
{
  "schemaVersion": "operator-studio.g-local-core-plan/v1",
  "mode": "plan-only",
  "executionStarted": false,
  "executionOrder": "serial",
  "missions": [ { "id": "affine@32x256", "family": "affine" }, /* …in requested order… */ ],
  "total": 12,
  "fullGate": true,                 // the full twelve were selected — NOT a success claim
  "batchRoot": "…",                  // resolved output location
  "runsDir": "…/runs",
  "resumeRequested": false,         // the operator asked to resume
  "resumeValidated": false,         // never validated at preview time (see below)
  "runtimeOverride": null,          // the CLI value, or null when not overridden
  "runtimeSource": "driver-default-or-environment",
  "perMissionBudgetMs": 1800000,
  "serialMissionBudgetSumMs": 21600000,
  "thresholds": { "terminal": 12, "resourceReleased": 12, "fullyCorrect": 11, "beyondNoise": 3, "families": 6 }
}
```

Five facts about that document are easy to misread, so they are stated rather than
implied:

* **`fullGate` selects the full set; it is not a success claim.** `true` means the
  requested Mission list is the full frozen twelve — nothing more. The preview never
  reports `gateMet`, because no Mission has run and no gate was measured. A subset
  preview is `fullGate: false` and carries the subset's own scaled thresholds.
* **`resumeValidated` is always `false`.** Deciding whether a resume is legal means
  reading the batch ledger, and a preview performs no I/O. Approval of a resume — or a
  `G_LOCAL_RESUME_*` refusal — happens when the batch actually runs.
* **`runtimeOverride` / `runtimeSource`.** A runtime is known to the preview only when
  the operator passed `--runtime`, which is shown as `runtimeOverride` with
  `runtimeSource: "cli"`. With no override the runtime is `null` and the source reads
  `driver-default-or-environment`: the driver's own default is read from the
  environment at dispatch time and is deliberately not guessed here.
* **`serialMissionBudgetSumMs` is the sum of the per-Mission budgets** — it is *not*
  an estimated wall time and *not* a strict total deadline. A Mission normally
  finishes well inside its budget, and a resume is **not** discounted for the Missions
  it would reuse. Read it as a ceiling on budget across the serial order, not as a
  promise of runtime.
* **The preview checks no readiness.** It does not probe recovery state, the GPU, or
  any provider — those are checked when the batch runs.

Three previews, one per scenario:

```bash
node scripts/run-g-local-core-batch.mjs --plan-only
```

```bash
node scripts/run-g-local-core-batch.mjs --plan-only --missions=affine@32x256,softmax@64x512 --budget-ms=60000
```

```bash
node scripts/run-g-local-core-batch.mjs --plan-only --resume=.operator-studio-local/recovery-example
```

All three are read-only: they print the plan and exit, and none of them creates or
modifies any batch directory.

## Recovery safety

`scripts/g-local-core-recovery.mjs` holds an exclusive `.batch-run.lock` through
report writing, persists `started` before invoking a child, and records `settled`
only after checking the actual exit receipt and retained evidence. A known
nonzero exit stays a failure when reused, including failures with no summary.

Resume binds the project root, driver, runtime, ordered Mission definitions,
budget and thresholds. It checks the exact summary SHA-256, its batch family,
and its derived result fields; unchanged summaries cannot justify a changed
verdict. Platform Mission IDs (`MIS_…`) and batch family IDs are separate.
All existing entries are checked before continuation, and old settlements remain
in the ledger when a later Mission starts. Ledger replacement is atomic.

Legacy data without a recovery ledger returns `G_LOCAL_RESUME_LEGACY`;
an unfinished intent or orphan evidence returns `G_LOCAL_RESUME_UNSETTLED`;
identity drift returns `G_LOCAL_RESUME_IDENTITY_MISMATCH`; malformed, changed or
linked evidence returns `G_LOCAL_RESUME_INVALID`. An existing lock returns
`G_LOCAL_BATCH_BUSY` and is never automatically deleted. Diagnose unknown exits,
stale locks and incompatible evidence manually before any new run. This guard
does not recover processes, authenticate an externally rewritten ledger, or
prove power-loss durability of the filesystem.

### Paired example: a fresh batch, then a safe resume

Two separate invocations, **not** one shell chain — run them one at a time and read
each result before deciding on the next:

```bash
node scripts/run-g-local-core-batch.mjs --missions=affine@32x256 --budget-ms=60000 --runtime=claude-code --batch-root=.operator-studio-local/recovery-example
```

```bash
node scripts/run-g-local-core-batch.mjs --missions=affine@32x256 --budget-ms=60000 --runtime=claude-code --resume=.operator-studio-local/recovery-example
```

Both lines are **documentation examples**: they may start real GPU/provider work and spend local resources; a fully settled resume only reuses validated outcomes. Do not run them as a
drill, and do not run them while another batch holds the lock.

`--resume` does **not** load the original CLI options automatically. The resume
invocation above repeats them on purpose, because resume only reuses ledger-bound,
validated settlements — it must reproduce the same ordered Mission list, the same
per-Mission budget, and the same resolved runtime; the project and driver identity
are bound by the ledger check and cannot be swapped. A resume whose options differ
from the recorded identity is refused (`G_LOCAL_RESUME_IDENTITY_MISMATCH`) rather
than reinterpreted. Failed settlements remain failures on reuse; only work that
never started can be dispatched by a resume.

### Operator actions for recovery codes

Read the code, then act only on the evidence it names:

| Code | What it means | Required operator action |
| --- | --- | --- |
| `G_LOCAL_RESUME_LEGACY` | Missing or legacy ledger: no recovery ledger covers this batch root. | Preserve the existing history as-is; do not upgrade legacy data into valid resume proof. |
| `G_LOCAL_RESUME_UNSETTLED` | Started or orphan evidence: an intent was persisted but no settled outcome exists. | Determine the original execution and resource status before touching anything downstream. |
| `G_LOCAL_RESUME_IDENTITY_MISMATCH` | The invocation does not match the ledger-bound identity. | Restore the exact original arguments; do not edit the ledger identity to fit the new command. |
| `G_LOCAL_RESUME_INVALID` | Malformed, linked or changed evidence failed validation. | Inspect the evidence; do not rewrite its verdicts to make it validate. |
| `G_LOCAL_BATCH_BUSY` | An existing `.batch-run.lock` blocks entry; existence alone does not prove a live owner. | Verify the original execution identity and resource-release evidence before an operator decides how to recover; do not infer liveness from the lock or PID alone, and never automatically delete it. |
| `G_LOCAL_BATCH_EXISTS` | A fresh run would target an existing batch directory. | Start the fresh run in an approved separate new batch directory; a fresh run cannot overwrite history. |

There is deliberately no supported command that deletes locks, started entries or
evidence, rewrites a failure as a success, or retries work whose original outcome
is unknown.

## Thresholds

Scaled to the set actually requested, so a subset's numbers are its own:

| Threshold | Full twelve | Meaning |
| --- | --- | --- |
| `terminal` | 12 | §15.2 item 1: an explainable terminal per Mission |
| `resourceReleased` | 12 | §15.2 item 1: confirmed resource release per Mission |
| `fullyCorrect` | ceil(n × 11/12) | §15.2 item 4: fully-correct new Candidate, no hand-fixing |
| `beyondNoise` | ceil(n × 3/12) | §15.2 item 6: improvement beyond the frozen noise rule |
| `families` | distinct families in the set | §15.2 item 3: operator-family coverage |

`gateMet` is true only for the **full** twelve-Mission run with no unmet threshold
and no violated `near-optimal` specification. A Mission frozen as `near-optimal`
that got **adopted** is reported as `headroomViolations`: it means that baseline
was not near-optimal, which is a finding about the frozen set rather than a pass.

## Artifacts

Written under the batch root (`.operator-studio-local/g-local-core-batch-<ts>/`
unless `--resume`/`--batch-root` says otherwise). Only the default
`.operator-studio-local` location is covered by the repository's existing
git-ignore rule; an arbitrary custom root may not be, so verify the ignore status
of any directory you pass to `--batch-root` or `--resume` before it accumulates
evidence:

```
batch.json                incremental ledger, rewritten after every Mission
g-local-core-batch.json   terminal report: thresholds, observed, gateMet, per-Mission verdicts
children.json             child exit codes, run roots and stderr tails
runs/<mission>/           that Mission's own driver run root (attempt/summary/state)
```

The reported **unit is the Mission**. The run root of a child is taken only from
that child's single `[gpu-agent-e2e] retained artifacts: <path>` line, never
guessed and never scanned for. A Mission whose child never printed one is recorded
as a failure carrying its own stderr, never backfilled from a neighbouring Mission.

Two id namespaces meet in the settlement check and are deliberately not
interchangeable. The **batch-scoped** id (`affine@32x256`) is what binds a retained
summary to the Mission it is settled for, carried on `families`/`family`.
`localCore.missionId` is the **platform-created** Mission id (`MIS_…`), minted by
the Runtime at run time — no batch plan can know it in advance, so it is checked
for shape (present and non-blank), never for equality with the batch id. Reading
the two as one namespace refuses every real summary; a summary that names another
Mission's batch family is still refused, and a refused summary settles nothing.

**A subset run is a smoke, not the gate.** The report says so in `note`, and
`gateMet` is false for any subset regardless of its numbers. The exit status
follows `gateMet`, so a subset smoke exits non-zero **even when every Mission it
ran delivered** — read `unmet` (empty means nothing was missed) rather than the
exit code when the run was a slice.

## Reported status (2026-09-22)

Two full twelve-Mission runs were executed on this local NVIDIA machine under the
settled measurement contract (the scored Profile is re-settled until two
consecutive settlements agree within the frozen tolerance, capped at eight). Both
runs reported `gateMet: true`: terminal 12, `resourceReleased` 12, `fullyCorrect`
12, families 6, `unmet` empty and no `headroomViolations`. `beyondNoise` was 9 and
10 across the two runs. Every scored reading settled well inside the cap
(settlements 2–5; the cap of 8 was never reached). The only per-Mission verdict
that differed between the two runs was `normalization@64x256`
(`retained_no_gain` → `delivered`), which is candidate-side variance, not an
unstable reading. Both batch roots are retained under `.operator-studio-local/`
(git-ignored); each is a smoke-grade local sample, not the N=20 stability claim
and not publishable evidence.

## Local build environment

A real custom CUDA kernel chain **does** work on this machine, and it takes four
environment facts to get there — three about this machine's Chinese locale and this
repository's non-ASCII path, one about how the runner launches its interpreter, and
none of them about CUDA. They are recorded
with the coverage results in
[`docs/development/NVIDIA_NATIVE_COVERAGE.md`](../docs/development/NVIDIA_NATIVE_COVERAGE.md);
what follows is the diagnosis, because it is the reason a naive run looks like a
broken toolchain.

1. **`%TEMP%` must be ASCII.** The user profile is `C:\Users\棉被暖人心`, so the
   default temp directory has a non-ASCII short name, and nvcc's own MSVC bootstrap
   fails on it — `nvcc fatal : Could not set up the environment for Microsoft
   Visual Studio using …vcvars64.bat`. Holding the source, compiler, working
   directory and flags fixed and varying **only** `TMP`/`TEMP` flips the same
   invocation between that fatal error and a real object file.
2. **`PYTHONUTF8=1` must be set, before the interpreter starts.** torch writes
   `build.ninja` using the locale encoding, which here is cp936; ninja reads it as
   UTF-8. The include paths then reach `cl.exe` garbled and it fails with
   `C1083: cannot open torch/extension.h` even though the directory exists — and
   nvcc happily reads that same CJK path when it is given it directly, which is
   what makes this failure so easy to misread as "non-ASCII paths cannot compile".
3. **A `build.ninja` written before fix 2 must be deleted once.** torch reads the
   stale cp936 file back and raises `UnicodeDecodeError`. After one clean build the
   file is UTF-8 and later runs are repeatable without cleanup.
4. **The interpreter's own venv directory must be on `PATH`.** torch finds `ninja`
   through `PATH` only, and the production path starts `.gpu-venv/Scripts/python.exe`
   by absolute path, so `ninja.exe` sitting beside `python.exe` is invisible and the
   build dies at `RuntimeError: Ninja is required to load C++ extensions` — before
   `build.ninja` exists. This one is **not** a quirk of this machine: any host whose
   `ninja` lives only in the venv fails the same way. It is also the only one a
   candidate can hide, by catching the exception and falling back to pure PyTorch.

Two hypotheses that a partial diagnosis suggests and that are **wrong**, recorded
so they are not re-run: the non-ASCII *source* path is not the cause (a non-ASCII
`-I` and a non-ASCII source both compile once the temp path is ASCII), and a
`subst` drive does not help, because it resolves straight back to the same
non-ASCII path. Only Triton is genuinely absent from this venv.

These are environment settings for the local runner, not changes to any frozen
contract, and they change no gate. Making a build *possible* is only half of it:
since 2026-09-22 the runner also refuses to call a native-source candidate passed
when no compiled extension was produced, so a toolchain-less fallback can no longer
report `full_success`. That rule, and why it lives in the runner rather than in
candidate generation, is in `tools/local-shared-gpu-runner.md`.

## Boundary

This tool does not decide adoption, does not re-derive a verdict, does not grade
its own Missions, and does not convert a failed child into a pass. `passed` means
the batch's own frozen checks were met on this machine at this time — it is not a
stability, N=20, cross-platform or publishability claim, and shared-GPU evidence
stays non-publishable. Reading a Mission's verdict is the driver's job; reading
the batch is this tool's.

## Exported API contract

A successful preview only means argument validation and pure planning succeeded;
it does not verify directory permissions or hardware/provider readiness. When both
`--resume` and `--batch-root` are supplied, the existing `--resume` precedence is
preserved, and the preview shows that selected root without validating its ledger.

The module is importable with **no side effects** — importing it never spawns, writes
or reads the environment. The existing planner and two new exports make the CLI path testable:

* `planLocalCoreBatch(options, { now, root })` → the resolved plan (pure, unchanged).
* `describeLocalCoreBatchPlan(plan)` → the pure preview projection described above
  (`operator-studio.g-local-core-plan/v1`, mode `plan-only`). It performs **no I/O and
  no environment reading**, invents no runtime default and reports no `gateMet`; its
  `missions` are reduced to `{ id, family }` in plan order, and
  `serialMissionBudgetSumMs` is `total × perMissionBudgetMs`.
* `runBatchCli(argv, ports = {})` → `Promise<number>`, the CLI's numeric exit code.
  It is the whole entry path — parse, help, plan, preview, execute, report, exit code —
  factored out of `main` so it can be exercised without a shell. `argv` is the argument
  list (`process.argv.slice(2)` at the real entry point, which assigns
  `process.exitCode = await runBatchCli(process.argv.slice(2))`). Ports:
  * `runBatch` (default `runLocalCoreBatch`) — **the only path that can execute**; it is
    never called for `--help`, `--plan-only` or any invalid invocation;
  * `log` (default `console.log`) and `error` (default `console.error`).

  Return codes: `0` for `--help` and for `--plan-only`; `0`/`1` from `gateMet` for a
  real run; `1` for an argument/planning error or a throwing dispatcher.

```js
import { planLocalCoreBatch, describeLocalCoreBatchPlan, runBatchCli } from './scripts/run-g-local-core-batch.mjs';

const code = await runBatchCli(['--plan-only', '--missions=affine@32x256'], { log, error, runBatch });
```

## Hardware-free verification

```bash
npm run test:run-g-local-core-batch
```

This names all four files in the existing package command:
`tests/run-g-local-core-batch-test.mjs`, `tests/run-g-local-core-resume-test.mjs`,
`tests/run-g-local-core-exit-receipt-test.mjs` and
`tests/run-g-local-core-failure-classification-test.mjs`. They run against injected ports
(`invokeMission`, `emit`, `now`) — no GPU, no provider, no child process — so no real GPU/provider work runs. The suite deliberately exercises the documented error cases through isolated fixtures.
Importing the module has no side effects, which the first case asserts directly.
