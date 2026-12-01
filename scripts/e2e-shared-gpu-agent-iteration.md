# Shared-GPU Agent iteration driver (`e2e-shared-gpu-agent-iteration.mjs`)

Status: the single live shared-GPU acceptance driver. It is a setup + read-only
observer: it starts the **production** Runtime, lets the production autopilot run,
and records what actually happened. It never injects a candidate, fakes a
provider, overrides the Gate, starts a second scheduler or mutates Runtime state
directly. Authority: `docs/development/REAL_GPU_REGRESSION.md`,
`docs/development/P2_EVIDENCE_ACCEPTANCE.md`,
`docs/development/MODEL_OBSERVATION_ACCEPTANCE.md`,
`docs/development/TEAM_HANDOFF.md` §6/§10/§12 and
`scripts/shared-gpu-acceptance.md`.

## What one invocation does

1. Reserves a loopback port, creates a fresh `mkdtemp` run root and writes a
   `running` `attempt.json` **before** the Runtime starts, so a killed attempt is
   still visible in the ledger instead of vanishing.
2. Spawns `client-runtime/local-server.mjs` with an isolated
   `OPERATOR_DATA_DIR` / `OPERATOR_RUNTIME_DIR` / `OPERATOR_BRIDGE_DIR` /
   `OPERATOR_EXECUTION_PACKAGE_DIR` / `OPERATOR_LOCAL_C500_DIR` under the run root.
3. For each family: creates a project, commits an independently written baseline
   `run.py`, creates the Mission, runs the naive baseline, then observes the
   production autopilot producing real candidate diffs through the shared GPU
   queue until the frozen budgets stop it.
4. Verifies each family through the pure helpers in
   `scripts/shared-gpu-acceptance.mjs` (family outcome, budget-safe terminal,
   response-model evidence, stop receipt) and writes the terminal
   `attempt.json` / `summary.json` / `runtime.log`.

Every wait is bounded by `E2E_GPU_TIMEOUT_MS`; the driver asserts real evidence
at each step and throws rather than reporting an unproven success.

## Observation-ready break and early production stop

Authority: `docs/development/EXPERIENCE_STUDY_STOP_CONTRACT.md` §S1.

The success polling loop leaves as soon as the round's experience is **durably
collected**, which the pure `hasDurableCollectedExperience`
(`scripts/shared-gpu-acceptance.mjs`) decides: `recorded` (created now) and
`existing` (this round's inspection idempotently matched an already-durable
record) are the same durable fact, so waiting for `recorded > 0` alone is wrong.
In the real slot-02 run two candidates completed with `recorded: 0, existing: 1`;
the recorded-only wait ran through a collect timeout/recovery and a third Agent
start that was cancelled without a response model, which made the whole
invocation non-comparable. The predicate is only an observation-ready signal — it
replaces none of the completed-candidate, unique-source-archive, continuation,
queue/correctness/profile/digest/rollback/condition/prompt/model or stop checks,
and it never upgrades an outcome.

Leaving the loop is also the stop point. The driver requests the existing
production stop **immediately**, before any further experience/audit filesystem or
API read, so the live loop cannot start another Agent round while the harness
validates; the bridge record sweep for all real started runs still happens after
the stop and before Runtime teardown. Two invariants hold on this path:

- Every candidate/audit/rollback binding stays on the **pre-stop** observation
  state captured when the loop left. States returned by the stop are only ever
  read for additional model-run observations; they never overwrite the binding
  state (`continuedRun` and the source-round/rollback lookups included).
- Releasing ownership is not the same as losing identity. The stop request uses
  the **cleanup-ownership** token, which is cleared once the stop is confirmed so
  the `finally` teardown cannot stop the same Mission twice. The Mission id every
  later consumer binds evidence to is a separate **immutable** identity captured
  at Mission creation and never cleared: the retained pre-send audit lookup, the
  continuation / study-condition verification, the per-invocation
  `study-audit.json` and `summaries[].missionId` all use it. A successful early
  stop therefore cannot leave a post-stop verification reading a null Mission id
  and silently missing the already-retained audit.
- The real stop receipt is retained even when a validation *after* the stop
  throws, both per family in `summaries[].stopReceipt` / `cleanup.stopReceipts`
  and via the untouched `finally` teardown. An unconfirmed or unreadable stop is
  still a hard failure (`MISSION_STOP_UNCONFIRMED`) and can never be a
  `full_success`.

This shortens an unnecessary overrun. It does not claim an atomic server-side
two-round limit and does not change any deadline, provider, matrix, source
identity rule or runtime autopilot behavior.

### Durable experience after the latest collection was replaced

The collection counters describe only the latest collection, which a later
cancelled test can overwrite with `skipped/0`. When all other observation-ready
conditions hold but that fast signal is absent, the driver reads the Project
Experience API and calls the pure
`hasDurableCandidateExperience({experiences, task, missionId, projectId})` in
`shared-gpu-acceptance.mjs`. Budget-terminal admission always uses this exact
binding rather than counters, even if the latest counters are positive.

The helper requires a completed real shared-GPU candidate task and exactly one
active, versioned, observed hardware execution record with the same Project,
Mission, candidate id, normalized SHA-256 patch digest and queue request id. The
record must describe a passed GPU execution; Agent run ids, prompt context,
baseline/human records, missing identities, simulation and ambiguous matches
cannot substitute. The repository read supplies persistence evidence; the helper
does not perform I/O or create records. No historical record is inferred from a
count. Normal positive-counter readiness still stops immediately before extra
reads; after stopping, every default-mode path (including one-task mode) must
pass the same durable task binding check on a fresh Project API read. All final
candidate/continuation/rollback/stop checks remain mandatory.

Fallback reads are needed before readiness can be established; once established,
the driver stops immediately and preserves the pre-stop state as before. A safe
budget termination remains `budget_terminal`, never `full_success`. Regression:
`node tests/shared-gpu-observer-stop-test.mjs` persists and reopens a real
Experience repository, rejects foreign/missing/conflicting identities and runs
the actual observer against inert local HTTP fixtures for both fallback paths.
No model, GPU or budget override is used.

## Configuration

| Variable | Default | Meaning |
| --- | --- | --- |
| `E2E_AGENT_RUNTIME` | `claude-code` | provider (`codex-cli` is an explicit override) |
| `E2E_AGENT_MODEL` | — | declared model label; stays `declared` provenance, never `observed` |
| `OPERATOR_CODEX_MODEL` | `gpt-5.6-sol` | codex-only tier; ignored by other providers |
| `E2E_GPU_FAMILIES` | `affine,reduction,normalization` | families to run (entries are trimmed) |
| `E2E_GPU_MISSION_SET` | `default` | `default` \| `g-local-core` (see below) |
| `E2E_GPU_CANDIDATE_TASKS` | `2` | candidate tasks per family (1–3); **default set only** |
| `E2E_GPU_IMPLEMENTATION` | `pytorch-python` | implementation language the Mission declares; **default set only** |
| `E2E_GPU_LAUNCH_MODE` | `runtime` | `runtime` \| `production-entry` (see below) |
| `E2E_GPU_TIMEOUT_MS` | `720000` | mission budget (30 s – 30 min) |
| `OPERATOR_MAIN_AGENT_BUDGET_MS` | `180000` | main-agent budget |
| `OPERATOR_CODEX_LOGICAL_CLEANUP_MS` | `60000` | logical cleanup budget |
| `E2E_GPU_ARTIFACT_DIR` | `<repo>/.tmp-real-agent` | artifact parent override |

`E2E_GPU_ARTIFACT_DIR` only redirects the **parent**: every run still gets its own
`mkdtemp` run root below it, so large raw run directories/logs can live in the
private scratch/external directory outside the repository snapshot. The matrix,
test spec, task timeout, candidate-task count and all budgets are fixed in the
driver and are not affected by the override.

The declared model is never promoted to an observation. The responding model is
read only from provider-reported `assistant.message.model` in the current
attempt's own `bridge` records, and only that fully observed value can make a run
comparable.

### `E2E_GPU_MISSION_SET=g-local-core`

The default Mission set is a control-flow fixture for the controlled experience
study: its target is deliberately unreachable so every round settles as
`reference`/`reject` and automatically starts the next round. G-LOCAL-CORE asks a
different question — can the production workflow, started from the official entry,
settle *fully-correct new Candidates* on this machine — so it needs its own Mission
identities and reachable targets.

Each `E2E_GPU_FAMILIES` entry is then a frozen Mission id (`family@spec`, e.g.
`affine@32x256`), resolved in `scripts/g-local-core-missions.mjs`. An unknown or
misspelled entry is an error, never a silently different Mission. In this mode the
driver:

* takes each Mission's source, goal, title, operator and objective from that
  module instead of the historical fixture values;
* records `missionSet` and `noiseRule` in `config`, so a fingerprint can say which
  set produced it. The default set's `config` is unchanged and its fingerprints are
  not retired;
* settles **one Candidate per Mission**. Reaching the target ends the Mission after
  a single round, so waiting for the default two completed Candidates (or for the
  rollback that only an unmet target produces) would time out on exactly the
  Missions this gate exists to observe. `E2E_GPU_CANDIDATE_TASKS` is refused here;
* replaces the two-round continuation verification with a §15.2 verdict from
  `scripts/local-core-acceptance.mjs`, reported per Mission on
  `summaries[].localCore` and rolled up on `localCoreBatch`. The verdict never
  decides adoption — it reads the Gate's own `adoption.status` and only reports it.
  A fully-correct Candidate the Gate kept as a reference is `improved_not_adopted`
  or `retained_no_gain`, not a failure; a Mission with no fully-correct new
  Candidate is `failure`;
* binds the settlement to the **production Gate's own recorded evidence binding**
  (`decisionReview.gate.decision.binding`), not to a round archive. A round is
  archived by the *next* round's `resetMissionRunState`, and a reached target ends
  the Mission with no next round — so an adopted Mission has an empty `runHistory`
  by construction, and requiring an archive here would fail exactly the Missions
  this gate exists to observe. What the production record said is retained on
  `summaries[].localCoreBinding` (including `roundArchived`, so a missing round id
  is never ambiguous). Identity mismatches — a review naming another Candidate, a
  Gate bound to another digest or Mission, a benchmark naming another Candidate, a
  live observation disagreeing with the record — are reported as binding conflicts
  on that Mission. An *absent* decision is not a conflict: the verdict already
  answers "no production decision" as an unproven Candidate. A round archive, when
  one does exist, is cross-checked and must agree, but is never required;
* reports violated evidence bindings on the Mission they belong to instead of
  aborting the whole set. The default set still fails on the first violation.

`E2E_GPU_MISSION_SET=g-local-core` cannot be combined with
`E2E_EXPERIENCE_CONDITION`: the study's `full_success` requires a clean rollback,
which an adopted round never produces. Both combinations are rejected before any
process is spawned.

The batch dispatcher for the full 12-Mission gate is
`scripts/run-g-local-core-batch.mjs` (one child per Mission, strictly serial; the
GPU is the scarce resource, and a crashed Mission must not take the other eleven
with it). See its `--help` header for `--missions`, `--resume` and `--budget-ms`.

### `E2E_GPU_IMPLEMENTATION`

Which implementation language the created Mission declares. Unset means
`pytorch-python` — what every previous run created — so the default path is
unchanged and no existing fingerprint is retired: the value enters `config` only
when it is not the default, exactly like `missionSet`.

A diagnostic may name any registered adapter id from
`client-runtime/operator-language.mjs` (`triton`, `cuda-cpp-extension`,
`mxmaca-cpp-extension`) to exercise that language through the real path: the
Mission's prompt, its candidate file contract, its package and its runner are all
chosen from the language. An unknown id is refused before any process is spawned.
An id the bound backend does not cover is **not** refused here — the preparation
admission owns that, so the refusal comes from the product path with
`PACKAGE_LANGUAGE_UNSUPPORTED` rather than from the harness.

Two fixtures may not be re-labelled, and both are refused up front: the frozen
G-LOCAL-CORE set (its recorded numbers describe PyTorch Missions) and the
controlled experience study (whose Mission is part of its recorded identity).

### `E2E_GPU_LAUNCH_MODE=production-entry`

`runtime` (default) spawns `client-runtime/local-server.mjs` directly.
`production-entry` instead launches the Runtime through the production TUI's own
`tools/local-c500-tester/production-api.mjs` — the exact
`ensureProductionRuntime` + `assertProductionPreflight` pair `tui.mjs` runs at
startup, under the env contract the launcher exports — into a run-scoped tester
home. G-LOCAL-CORE requires this mode: a harness that spawns the server itself is
not the official entry.

Only how the Runtime process comes up changes; Mission setup, the observation
loop, every assertion, the Gate and the evidence are identical in both modes. The
value is recorded on `attempt.launch` and in the summary, and deliberately **not**
in `config`: a fingerprint that differed only by launch path would retire every
retained audit for a reason that is not a measurement condition.

## Artifacts

Retained under the run root:

```
attempt.json                  terminal attempt (config, family outcomes, cleanup, evidence)
summary.json                  driver summary (per-family summaries, model observation)
runtime.log                   merged Runtime stdout/stderr
<family>-state.json           retained state + task projection per family
bridge/prompt-audits/*.json   production prepared-before-send prompt audits
study-audit.json              study mode only (see below)
```

The driver prints its retained run root on one `[gpu-agent-e2e] retained
artifacts: <path>` line; the batch runner takes the run root only from that line
and never guesses it.

`config.promptPolicy.experienceSelectionPolicyVersion` always records the
production D selection policy version that actually governed the round (never the
obsolete retrieve-only constant), so a fingerprint can never describe a policy
that did not run.

## Opt-in controlled experience-condition study

Two environment variables turn this driver into an explicit study invocation:

| Variable | Meaning |
| --- | --- |
| `E2E_EXPERIENCE_CONDITION` | exactly `facts-only` \| `local-only` \| `local-and-wiki` |
| `E2E_KERNEL_WIKI_SNAPSHOT` | absolute path to an existing KernelWiki snapshot; required with any condition, rejected without one |

Both are validated at startup, **before** any CLI/model/GPU/Runtime process is
spawned. An explicit but empty/unknown condition is invalid and never falls back
to the default; a snapshot without a condition is rejected, so a study result can
never be silently produced or labeled as an ordinary run. The snapshot is parsed
and its digest recomputed before anything starts.

Study mode changes exactly four things:

1. **Condition to the Runtime** — the condition is passed as
   `OPERATOR_EXPERIENCE_CONDITION`. In default mode the ambient variable is
   **deleted** rather than inherited, so an operator shell can never silently
   change the strict oracle's selection.
2. **Snapshot import** — immediately after project creation and before the
   Mission exists or any baseline can auto-start, the fixed snapshot is imported
   through the existing production HTTP API
   (`POST /api/projects/:id/experiences/import-kernel-wiki`). All three conditions
   import the same source, so only selection changes; the import result is
   retained verbatim. The default driver never touches experiences.
3. **Goal** — the fixed study-only suffix is appended to the goal. The
   unconfigured default goal stays byte-identical.
4. **Verification** — `verifyExperienceConditionAudit` (see
   `scripts/experience-condition-study.md`) replaces the strict continuation
   verifier for this invocation only. Every other mode keeps the original
   `verifyContinuationAudit`.

`config.promptPolicy` additionally records `experienceCondition`,
`wikiSnapshotDigest` and `studyGoalPolicyVersion`
(`operator-studio.experience-study-goal/v1`). These fields enter the standard
fingerprint like every other configuration value; only `experienceCondition` is
removed when computing the shared design identity used to check that the nine
slots are comparable.

Study mode also retains `runRoot/study-audit.json`: the explicit condition, the
fixed snapshot identity, the candidate binding, the verbatim import result and
the **pure** condition receipt. That file is a sidecar — the read-only study
verifier recomputes the receipt from the raw artifacts and refuses any
disagreement.

The candidate set, test matrix, correctness/Gate/recovery rules, stop/release
barrier, budgets and model-observation invariants are identical in all modes. A
study invocation is not strict N20 evidence: the batch runner rejects the study
environment for `--mode n20` before it spawns anything, and the study report
always reports `strictN20Passed: false`.

## Verification

```bash
node --check scripts/e2e-shared-gpu-agent-iteration.mjs
node tests/shared-gpu-acceptance-test.mjs
```

The driver itself needs a real shared GPU and provider route; all of its decision
logic lives in the pure modules above, which are exercised without hardware.
