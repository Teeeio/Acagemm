Connection setup uses agent-connections-service.md with injected credential-store/catalog/identity/clock ports. Agent settings prepareApplication confirms a completely empty Runtime under the existing writer and opens bounded restart admission; it does not stop a process or mutate a Mission.

# Application Module Contract

`agent-directed-v1` is an opt-in policy on the existing Mission path. The runtime
pipeline advances original candidate receipts even while the device queue is busy;
only new device preparation waits for the shared resource guard. CPU candidate
freezing and bounded next-generation commands keep the existing journal and
single Agent writer. Automatic generation honors `NO_AUTO_LOOP`, pause, finite
generation count, original wall clocks and resource-release barriers. Candidate
CPU priority also checks that actual generation starts remain below that count;
an exhausted cap must leave frozen candidates in the ordinary device pass.
evidence is isolated by manifest and task; legacy singleton state is not reused
for a late result. Mission control cancels all candidate-owned tests and waits
for their original physical release. See `pending-test-progress-service.md`,
`autopilot-service.md` and `../agent-directed-iteration.md`.

Completed task-contract-unmet generations without a frozen candidate receive one
same-round corrective Run through the existing journal. The round-bound intent,
actual generation cap, original clocks, test reserve and async drain rules are
specified in `pending-test-progress-service.md`. A second empty result is explicit
failure, including when it consumes the final authorized generation.

An agent-directed unusable baseline preserves its original terminal task receipt
until identity-checked, released baseline feedback settles blocked/null. Its owner
then pauses as `needs_human/baseline_test_failed`, without another generation or
measurement; already-submitted candidate observations can still drain. Manual
baseline re-measurement behavior and all measurement thresholds stay unchanged.

`node tests/agent-directed-run-entry-test.mjs` checks the real `runs` command,
Agent Runtime, round recovery, temporary Git Workspace checkpoint/restore,
immutable candidate store and durable journal. A running V1 CPU-fixture receipt
coexists with V2 generation from the original checkpoint; the test verifies its
frozen feedback snapshot, preserved clocks and prepared replay without another
Provider start or restoration. Provider/device receipts are CPU fixtures: no
model, operator test or hardware/performance evidence is produced.

Automatic and manual main-Agent continuations use the pure `agent-session.mjs`
selector before reset. Same-Mission runs resume the recorded conversation and
append the current-round delta after the initial full prompt. Complete frozen
feedback/knowledge, current source/tool bindings and original clocks are retained.
The runs command freezes the source run
and session in its existing journal intent; replay does not reselect a newer
session. Fixed-round arming retains that pair while awaiting generation. Latest
terminal round facts are frozen before knowledge retrieval. Typed resume failures
pause with `agent_session_resume_failed`, preserving original clocks and evidence.

Frozen candidate preparation rejection uses `start-benchmark`'s journaled
`preparationRejection` payload and the existing pending-feedback commands.
Only the injected host preparation port supplies diagnostics; request bodies
cannot. Recovery replays the retained rejection without another prepare/submit.
Preparation-only settlement writes no verified experience or benchmark result.

`mission-continuation-service.mjs` creates a new paused, linked Mission from an
exact retained-best or generation-only frozen source after goal editing. The
journaled command reuses isolated Workspace publication and original reference
bytes, never old measurement verdicts or clocks. The existing Run entry starts
the child explicitly. See [goal continuation](mission-continuation-service.md).

`execution-settings-service.mjs` owns backend/Python configuration and optimistic
saves outside Mission state. Fixed CPU metadata checks reject CPU-only Torch for
GPU configuration; host disable and pending application are explicit errors. Ordinary
iterate reference preparation and Run admission check effective configuration
before Agent effects. Original target qualification still applies; no metadata
result grants hardware readiness. Generate-only and saved drafts need no GPU.
`discoverBackends({pythonExecutable})` combines injected device metadata with up
to eight Python metadata inspections. It recommends only a CUDA environment on
an enabled NVIDIA host and leaves storage, Missions and qualification unchanged.
An injected `applySettings` port applies saved settings to an idle target backend.
Busy targets retain their effective configuration and return a pending reason;
other backend tasks do not require a Runtime restart. No port retains legacy
restart behavior. Reads do not apply configuration.

`reference-preparation-service.mjs` prepares and validates an ordinary
fresh paused draft's independent semantic reference. Its journal command lives
in `reference-preparation-command.mjs`; it reuses Baseline Materializer with a
frozen run identity, isolated workspace and original eight minute deadline.
New preparation bindings freeze the metadata-only package inventory and an
ordered backend/semantic provider selection. Matching open-source providers
precede the target PyTorch framework; actual version-bound performance exports
are shared by NVIDIA/MACA and Ascend runners. Source declarations survive
Materializer reports and frozen export/continuation without claiming execution.
`baseline-source-service` applies that policy only to a fresh ordinary automatic
source selection. Explicit user references, retained sources, fixed Profiles
and inherited frozen bytes keep their original policy. See
[`reference-preparation.md`](../reference-preparation.md).
Preparation and reference binding do not start Mission/round clocks or hardware
measurement. Run admission binds a new snapshot version to exact reference bytes
and preserves the original semantics and testSpec. An explicit `continueOnReady`
request permits one automatic continuation through that same Run service after
release. Pause cancels it; failures never automatically retry. Unknown provider
effects retain journal recovery barriers. Reads and projection never start work.

The existing Operator Test analysis API supports explicit `released-reference/v1`
diagnostics of an exact completed/released PyTorch reference after its Mission
has stopped. It requires original result/source/package/semantic identity,
confirmed release and an independently bound diagnostic-only admission. The
same source/mode gets one fixed request and clock; no Agent, Mission restart,
state update or graded evidence is created. See [Operator Test service](operator-test-service.md).

`createAgentSettingsService({store,effective,disabledReason,discoverBackends})` exposes `read()`
and `save({settings,expectedRevision})`. It validates the closed settings DTO,
serializes optimistic revision writes through the injected store, and projects
current versus pending settings without changing the running Agent or Missions.
An optional metadata discovery port adds backend availability to the DTO and
rejects switching to an uninstalled CLI; it never checks login or invokes a model.
See [Agent settings service](agent-settings-service.md).

Explicit pending continuation with an accepted best now reuses the existing
rejected-round recovery port after verifying the original pending source and
freezing intent. Its original checkpoint must match the best's Diff before
restoration; Runtime still verifies the actual measured-parent source before
launch. Prepared replay records the recovery receipt without repeating effects;
unknown restoration/start failures remain journal barriers. First starts and
automatic-round ordering are unchanged. See [Agent commands](agent-commands.md).

Target admission derives implementation language from the actual Mission,
including after a Doctor checked a different language. Generate-only skips this
start probe but cannot authorize later device execution: the package preparer
and store still bind and qualify explicit Triton. Qualification owns no Mission
clock, candidate change, formal verdict or publication authority. See
[target start admission](target-start-admission.md).

The local shared package preparer starts one absolute allowance before assembly,
passes it through the existing assembly options to environment qualification,
and retains it through prepare and reconciliation. No material digest contains
that execution deadline; historical one-argument remote assembly behavior is
unchanged. See [package preparation](benchmark-package-preparation-service.md).

Fresh round retrieval marks explicit task and display/goal background separately.
It uses the same source-aware query, selection and frozen evidence formatter;
same-round contexts and old prompts retain their original identity. See
[round experience](round-experience-service.md).
New unified retrieval also receives bound post-measure compilation resources as
ordinary feedback from the existing planning advisory. These values are neither
current-problem diagnoses nor graded facts; source/binary scope and unknowns
remain attached, with no new observation or device call.

Round knowledge selection accepts bounded explicit task-state declarations via
the same `buildQuery`/`prepare` path used by retrieval probes. Validated frozen
semantic task constraints may be projected automatically, but their sourceDigest
cannot identify a Workspace restored later in startup. Exact current-source
binding therefore remains unavailable unless the host explicitly supplies it.
Method/change labels cannot hard-exclude knowledge. The asynchronous
`buildQueryWithSource` adds bounded source observations through an injected
read-only port and committed latest-round feedback; both remain search data.
Error search prose excludes IDs/paths/JSON keys, and a newer committed success
does not promote historical failures as the current problem. Original history
and provenance remain intact. See round-experience-service.md.
Same-round input and
selection-sidecar changes are rejected; old contexts are reused unchanged.

Explicit candidate Benchmark diagnostics can compare one additional captured Project source in the same bounded observer process. `readDiagnosticComparisonSource` resolves immutable blobs through the injected Workspace reader and verifies the source closure and identical independent Oracle. This observation-only path does not extend Agent-only request_analysis or alter formal measurement/Gate behavior. See candidate-validation-service.md and benchmark-command.md.

The existing `candidates/import-source` admits explicit `project-import` for
zero-model validation of the captured Project source. Host declarations determine
all paths; the adapter reads the registered immutable commit. Source/oracle/spec,
Workspace, own raw baseline and original finite clock are rechecked on admission
and submission. It imports no old task, Agent or measurement. See
[candidate validation](candidate-validation-service.md).

Explicit pending candidate tests retain their verified immutable source reference
in the existing Benchmark `automaticFrozenCandidate` field through journal replay.
This lets the unchanged measured-parent reader inspect complete source and test
identity after feedback. Baseline identity, automatic-round origin, original
clocks and all selection/measurement rules remain unchanged. See
[Benchmark commands](benchmark-command.md).

`candidates/import-source` also accepts the `frozen-candidate` source selector.
The host-only reader resolves the exact retained reference and original released
queue task in the same Project; HTTP cannot supply source bytes or a verdict.
The existing baseline, Workspace, journal, queue and target-clock checks remain
mandatory. Historical source-run identity stays in `sourceOrigin`, while the
target has no model run. See [candidate commands](candidate-commands.md).

Agent startup can persist a closed pre-Provider planning-context or prompt failure through its existing
prepared diagnostic payload. The command verifies the host-marked original Error,
returned checkpoint/reference receipts, source, released resources and original
identities before preparation and again before apply/replay. It pauses without a
generation, new clock or repeated effects. Historical unprepared unknowns are not
backfilled; see [Agent commands](agent-commands.md).

The existing Baseline materialization entry also registers an explicitly
declared independent file for an active fresh paused, non-strict, non-fixed
Mission. It shares Run Service's public read-only freshness/testSpec assertions,
checks the Project's captured source import and sole independent oracle role,
clones state and persists once. The original user-provided-file source remains
unverified and unresolved; completed means only the file artifact, with no Agent
run or clock. Baseline evidence still requires the common queue. See
[Baseline Service](baseline-service.md) and [Run Service](run-service.md).

The existing MetaX experience verifier imports the public pure
`metaxArchitectureMatchesProbe` from `../operator-test-evidence.mjs`, following the
application-to-domain dependency direction. It validates optional device-reported
label mirrors and separately their exact presence/value in the independently
verified original admission probe. Full queue/result, source/specification,
prepared-artifact and admission checks remain required. Missing legacy fields are
not populated, and a label grants no capability, Gate or publication authority.
See [the verifier contract](shared-gpu-experience-verifier.md).

Fresh independent source validation freezes the verified reference closure and
trusted package preparer's manifest on the existing Benchmark. The public pure
binding reader qualifies exact null Agent provenance only for this complete
reference-reuse proof. Body/result fields cannot supply host expectations and
old receipts are never backfilled. See [Benchmark commands](benchmark-command.md)
and [package preparation](benchmark-package-preparation-service.md).

`advance({observeOnly:true})` first refreshes already admitted queue receipts with `allowStart:false`, then projects them without starting tests, generation, preparation, independent analysis or collection.

Lifecycle reuses its all-owner projection to record call-local CPU eligibility
hints. A false hint skips redundant full Mission scope construction; a true hint
still rechecks the original isolated view and all guards before CPU work. Hints
are neither persisted nor device admission. A newly admitted test receives one
extra existing-queue kick only after command/state persistence, then device work
stays disabled for the rest of that pass even after fast release. No result or
dependent generation is advanced by this kick. See [Lifecycle](runtime-lifecycle-service.md).

The Benchmark command freezes the [on-demand diagnostic plan](../diagnostic-policy.md) alongside its candidate request. It does not execute tools or weaken benchmark admission.

[Semantic freeze](semantic-service.md) admits only the active Mission. Unknown or
non-active targets fail before the execution mutation guard. Its narrow initial
draft path requires both complete, matching domain-initial runtime views and
explicit unstarted clocks; it calls the existing retirement/release assertions
without resuming a paused Mission or starting a budget. A stale semantic display
mirror is allowed only when it exactly belongs to another registered Mission;
the new Mission's original draft/spec remain authoritative. All other active
cases keep the original execution guard. No round, provider or test is started.
Initial data equality stays local and pure: exact own keys and scalar values are
compared recursively, preserving missing/undefined, array holes, NaN/null and
signed-zero distinctions. It imports no extra runtime builtin; non-data objects,
accessors and cycles do not qualify.

The same freeze entry has an explicit expected-digest/version command to bind a
fresh paused Mission's original unbound frozen v1 to its independently declared
baseline file. It reuses the Baseline Service pure declaration constructor and
Run freshness/spec assertions, preserves the complete v1 in the existing event,
and freezes v2 with only the two reference digests added. No source, semantics,
testSpec, execution evidence or original clock is replaced. See
[Semantic Service](semantic-service.md).


Target start admission is the injected `assertTargetReady({state,mission?,refresh?})`
port, implemented by [target-start-admission.mjs](target-start-admission.mjs).
The composition root supplies the existing exact-device environment resolver.
Explicit run and resume entries refresh qualification before mutation, new budget
allocation or Agent calls. Nested run plans/preparation and automatic round
preflight reuse only that resolver's bounded qualification (at most 30 seconds);
there is no persisted boolean admission or management-tool-health shortcut.
Generate-only skips the device port; save and terminal feedback settlement do not
call it. Original clocks and fixed limits remain authoritative. A trusted port
failure during automatic work pauses the Mission with `targetAdmission` diagnostics
before a new round budget; later ticks stay paused until explicit retry.
`isTargetAdmissionFailure` recognizes only errors marked in-process by this port,
never a serialized candidate code/role/phase. The composition also injects the
shared guard's `isBusyError`: that original busy Error passes through unchanged
without a target-failure mark. Explicit callers receive its retry policy;
automatic advancement keeps its existing resource deferral. No qualification,
budget or start is granted while the resource is held.

The existing Round Artifact Guard also admits the first baseline-ready CPU
generation through injected `readBaselineTask`, `inspectPackageSource` and the
composition-selected backend identity. Structural eligibility only schedules a
visit; the raw released task, immutable source/spec/environment and existing
baseline Gate rules must match before Provider effects. History does not renew
qualification or permit device work. Ineligible records retain the full idle
admission path; an eligible raw rejection never falls back. Original clocks and
budget termination remain authoritative. See [the guard contract](round-artifact-guard.md).

Round experience freezes target attribution and a content-addressed static
capability-catalog snapshot with each fresh selection. Same-Mission observation
has priority over a declared Mission target profile; conflicting known identities
fail explicitly. Frozen context and original budgets remain unchanged during
repair/restart. Fresh default lookups additionally project a uniform concrete
input dtype and the unique primary profile shape only from the original valid
frozen task, with dimensions checked against declared tensor inputs. Unknown or
conflicting dimensions remain absent. Existing round scopes, including legacy
empty task dimensions, retain their context IDs on default retry; primary lookup
advice never replaces all-profile acceptance. See [round experience](round-experience-service.md).

Fresh retrieval results, including shared in-flight results, explicitly use
the domain contract's fresh-context validation before persistence. Existing
same-round contexts retain historical identity validation and are never
reselected or rewritten to satisfy a new eligibility rule.

New execution observations additionally require complete dtype/primary-shape
conditions from the trusted original package verifier receipt. They reuse the
same conservative parser, without copying a current lookup or changing Gate
facts. Missing original conditions skip a new write; strict canonical recovery
may return an existing old empty-scope record unchanged. No execution update or
historical backfill is added. See [verifier](shared-gpu-experience-verifier.md)
and [round experience](round-experience-service.md).

[Pending attempt commands](pending-attempt-command.md) coordinate explicit
new-Mission creation from an expired frozen candidate. They use injected frozen
storage, task inspection and workspace ports; no implicit Agent/test launch.

模块归属：后端 Application Use Cases。完整的子域分组和建议主责角色见
[`docs/development/MODULE_OWNERSHIP.md`](../../docs/development/MODULE_OWNERSHIP.md)。

## Purpose

`application/` contains use-case orchestration between HTTP routes and domain or adapter modules. Each service exposes commands and queries without depending on HTTP request/response objects.

## Responsibilities

- Missions service also stores versioned preparation configurations separately
  from runnable Missions; see `missions-service.md`. Saving one has no execution
  side effects. Project imports with `activate:false` preserve active selection.
  Its optional experiment-binding port admits controlled Missions before
  workspace/persistence effects; trusted storage configuration supplies the policy.

- Validate use-case input that is independent of transport.
- Coordinate state snapshots, domain mutations, filesystem ports, and workspace ports.
- Return transport-neutral result objects.
- Iteration trace queries validate Mission existence and consume committed state
  and history read ports only; see [the trace contract](../iteration-trace.md).
- Manual/automatic generation entry points freeze [generation origin](../generation-origin.md)
  before Provider effects and preserve it through journal replay/state replacement.
- Preserve domain errors and stable application error codes.
- Same-round experience reuse tolerates a first Mission-bound architecture
  observation in the default query without changing the frozen retrieval or its
  attribution. Known dimensions, explicit queries and authorization remain strict;
  the next logical round queries the observed target normally.
- [Pending test progress](pending-test-progress-service.md) connects explicit frozen
  submissions to the existing Benchmark command/queue and background projections.
  Candidate Validation exposes `submitPendingCandidate(missionId,{manifestDigest})`;
  it accepts no code/matrix overrides and does not resume generation.
  It commits baseline evidence before the next submission; frozen commands opt
  into owner-scoped journal recovery without changing the visible Mission.
- [Pending feedback commands](pending-feedback-commands.md) verify current source
  bytes, settle through the original Gate/accounting and explicitly continue via
  the existing Agent command. Settlement never starts a provider. It freezes the
  verified observation before the existing experience writer, queries unknown
  outcomes on recovery, and preserves the collection receipt for continuation.
- Projects `importSource({sourceRepository, root, name?})` imports a bounded local Git working-tree snapshot through the workspace port, then registers the managed project; see `projects-service.md`.

## Non-Responsibilities

- Match URLs, parse HTTP bodies, or write HTTP responses.
- Render TUI output.
- Reimplement state-store, workflow, Gate, Agent, or hardware rules.
- Import server route modules.

## Public API

| Module | Input | Output |
|---|---|---|
| `projects-service.mjs` | Project queries and commands | Project DTOs, saved state, and stable application errors |
| `missions-service.mjs` | Mission list and creation use cases | Mission list or saved state |
| `mission-query-service.mjs` | Mission selection and event queries | saved state or event DTO |
| `iteration-trace-service.mjs` | Mission-scoped committed trace query/evaluation/export | coverage, deduplicated facts or revisions, stable cursor, reproducible report and original facts |
| `semantic-service.mjs` | Semantic Snapshot freeze command | frozen snapshot and saved state |
| `research-service.mjs` | Mission research start/cancel commands | command result or saved state |
| `run-service.mjs` | Mission run start orchestration | armed, research, or Agent run outcome |
| `review-action-service.mjs` | Resume and decision-review request/cancel/resolve actions | command result or resolved outcome |
| `decision-service.mjs` | Candidate adoption, rejection, and adoption reversal | command result and recovery metadata |
| `candidate-validation-service.mjs` | Patch application, Benchmark submission, and stage rollback | command result or stable validation response |
| `candidate-validation-service.mjs#getPendingCandidate` | Mission ID and injected frozen-artifact reader | verified untested candidate export without workflow advancement |
| `baseline-service.mjs` | Authoritative Baseline single-file materialization | command result and materializer run ID |
| `operator-test-service.mjs` | Operator Test Queue queries and cancellation | task DTOs and queue path |
| `execution-package-import-service.mjs` | source import and trusted preparation through injected ports | immutable manifest and admission DTO |
| `mission-control-service.mjs` | Agent cancellation, human feedback, and Mission stop | persisted state and control result |
| `experience-api-service.mjs` | Project-scoped human experience CRUD plus KernelWiki snapshot import (`{snapshot,author}` only, owning Project checked first) | versioned guidance DTOs, import result, and conflicts |
| `round-experience-service.mjs` | Frozen per-round experience, selection-audit sidecar, verified observations, and the explicit `experienceCondition` study input applied before ranking/quota | frozen context, selection sidecar, and record status through injected ports |
| `shared-gpu-experience-verifier.mjs` | Revalidate shared-GPU package receipts at the composition boundary, including the strict released failed-candidate correctness path (real shared-GPU environment/probe, queue payload target/build/adapter and whole result agreement) | trusted verified observation (success or bounded failed summary) or explicit skip |
| `knowledge-service.mjs` | Knowledge draft editing, asset references, and retired manual publication | persisted state or governance response |
| `runtime-query-service.mjs` | Runtime state, preflight, and active workspace queries | state/workspace query | transport-neutral query DTOs |
| `runtime-state-service.mjs` | TUI state patch, budget validation, and pause/resume command | state command body | persisted state or stable validation error |
| `reset-service.mjs` | Runtime capability guard and test-fixture reset orchestration | reset command | reset fixture state |
| `source-service.mjs` | Git source registration and source counting | `{ state, mission }` | source references/count |
| `iteration-research-service.mjs` | Agent/Workspace research lifecycle coordination | research start/cancel input | updated state |
| `round-recovery-service.mjs` | rejected iteration checkpoint restoration | round state/workspace | recovery metadata |
| `agent-round-service.mjs` | Agent round reset, checkpoint, and launch | round input | updated state |
| `round-preflight-service.mjs` | generation settlement and runtime preflight composition | round input | round context |
| `round-artifact-guard.mjs` | strict baseline artifact admission | mission/state | pass or stable error |
| `baseline-source-service.mjs` | baseline source policy selection; a Mission that declares its own source never receives a semantic source | mission/state | source selection |
| `materializer-policy-service.mjs` | baseline materializer state policy | materializer state | policy action |
| `baseline-failure-projection.mjs` | idempotent baseline failure projection | benchmark state | changed flag |
| `benchmark-projection-service.mjs` | Operator Test queue snapshot and artifact projection | benchmark state | changed state |
| `benchmark-package-preparation-service.mjs` | Shared-GPU execution package assembly, oracle admission, and trusted `preparedArtifactDigest` binding through injected store/adapter ports | request, mission, frozen matrix, mission run.py | admission-bound Benchmark request |
| `repository-adoption-service.mjs` | managed runtime candidate repository adoption | projected state | changed state |
| `autopilot-candidate-service.mjs` | automatic candidate priority selection | state | candidate DTO |
| `autopilot-context-service.mjs` | auto-tick context preparation | state | autopilot context |
| `autopilot-candidate-action-service.mjs` | candidate patch apply and recovery | candidate state | updated state, including typed admission rejection paused for human intervention |
| `autopilot-validation-service.mjs` | candidate benchmark start | candidate state | updated state |
| `autopilot-service.mjs` | automatic iteration progression, plus `applyReadyCandidate` for a released verified CPU patch while the shared device is busy | runtime state | state/action result |
| `autopilot-fixed-profile-service.mjs` | fixed Profile post-baseline progression | Mission state | state/action result |
| `autopilot-strict-source-service.mjs` | strict source autopilot progression; returns `needs_human(baseline_source_unresolved)` instead of a semantic source when the Mission mandates its source | Mission state | state/action result |
| `autopilot-candidate-baseline-service.mjs` | ordinary candidate baseline progression | Mission state | state/action result |
| `baseline-benchmark-service.mjs` | baseline benchmark command submission | baseline context | updated state |
| `baseline-materializer-command-service.mjs` | baseline materializer command submission | baseline context | updated state |
| `baseline-source-inspection-service.mjs` | strict baseline source verification | baseline context | validation/state |
| `baseline-materializer-recovery-service.mjs` | materializer failure recovery and research redirect | materializer state | state/action |
| `baseline-source-failure.mjs` | pure projection of an unresolved Baseline source research into an actionable `workflowFailure` (frozen identity, full original error, deep-cloned source constraints, non-retrying `phase=baseline.source`); `failed` keeps the real error code/message/category (never a blanket one), any terminal status without an original error uses `BASELINE_SOURCE_UNRESOLVED`, status overrides only the category, `details.researchDir=research.researchDir||null` (never invented), and `occurredAt` reuses the recorded time only for the identical run; never resolves a source or changes the workflow decision | state/mission/clock | serialized workflow error |
| `iteration-service.mjs` | formal iteration dependency boundary | iteration ports | immutable iteration API |
| `runtime-projection-service.mjs` | workflow and Agent state projection | state/runtime | projected state |
| `runtime-advance-service.mjs` | Autopilot, iteration, and reconcile tail | projected state | advanced state |
| `baseline-orchestration-service.mjs` | complete Baseline workflow orchestration | baseline command | updated state |
| `runtime-state-pipeline-service.mjs` | ordered explicit advancement pipeline | state/runtime snapshot | advanced state and changed flag |
| `runtime-lifecycle-service.mjs` | separate snapshot reads, all-owner observation and fair admission order after each new test claim | state/descriptor/pipeline ports | isolated state or advanced state with UI selection preserved |
| `runtime-maintenance-service.mjs` | runtime-specific policy and fixture progression | state/runtime mode and domain ports | changed state |
| `main-round-orchestration-service.mjs` | complete main Agent round orchestration | round command | updated state |

## Durable command handlers

| Module | Input | Output |
|---|---|---|
| `candidate-commands.mjs` | Candidate and workspace ports | Patch / rollback command definitions |
| `benchmark-command.mjs` | frozen test input and queue recovery port | recoverable Benchmark command |
| `decision-commands.mjs` | review, adoption and budget policy ports | decision command definitions |
| `agent-commands.mjs` | Agent and workspace ports | run, research and materializer commands |
| `workflow-command-policy.mjs` | state rules, capabilities and clock | command admission and adoption policy |

These handlers implement [the command journal protocol](../command-journal.md).
Bound pre-effect experience-read failures use prepared diagnostic payloads;
Run and Candidate Validation report the original error only after committing
the diagnostic. See [generation-preparation](../generation-preparation.md).
Automatic rounds keep their bound read-failure event; Runtime Advance returns
the paused state as changed for the existing Lifecycle persistence boundary.
The composition root binds their ports. Preparation records external mutations through
`runEffect`; application changes only the provided state. Benchmark recovery queries
the queue using its frozen request ID and never processes tasks while looking them up.

Generation-only Missions reuse `runs` and `apply-patch`; the latter freezes source
bytes through `freezePendingCandidate` inside the journal effect and projects the
returned pending identity on replay. Ordinary Autopilot cannot submit an unadmitted
waiting candidate. Explicit frozen submission and its baseline-to-candidate
progress service use the original contract/budget; feedback and continuation are
separate commands. Expiration requires an explicit new attempt, never renewal.

## Dependency Direction

```text
server routes -> application services -> domain functions / injected ports
```

Application services may import pure domain/state transition functions. Filesystem, Git workspace, persistence, clocks, and other effects must be injected at construction time.

Gate/evidence/objective consumers use their canonical domain modules or injected
functions. Do not import state-workspace or state-snapshot-storage, including only
for a path helper: Projects receives workspaceDirForMission as a required port.
Mission/Project transition ports are required at construction time: Projects
receives projectState; Missions, Mission Query, Research and Run receive
missionState. Production supplies the canonical mission-project-state factory
bound to existing path queries. Missing transition methods fail construction;
there is no state-store default. Pure Research shapes come from
mission-state-shapes. The recursive import gate covers every Application module
and rejects direct or transitive storage/facade dependencies.

## Verification

```bash
npm run test:projects-service
npm run test:module-boundary
npm run test:smoke
```

## Generic iteration safety and experience ports

[experience-service.mjs](experience-service.md) provides project-scoped versioned
human guidance, execution observations and frozen retrieval contexts through
injected repository/clock/ID ports. Its public `retrieveWithSelection(query)`
returns the frozen context plus the audited selection sidecar from one repository
read; when only `retrieve` is supplied, round-experience-service derives an
explicitly marked context-derived sidecar without changing the injected set.
`importKernelWiki(snapshot, { projectId, author })` wraps the pure apply API in one
repository transaction using the injected clock, so a KernelWiki snapshot is
imported atomically through the same store; the HTTP route
`POST /api/projects/:projectId/experiences/import-kernel-wiki` precedes the generic
ID matcher and accepts only `{snapshot,author}` within the existing body-size bound.
Production supplies it to
[round-experience-service.mjs](round-experience-service.md) and the project-scoped
human Experience API. Agent commands and automatic rounds persist one frozen
context; the Provider receives it as untrusted, attributed data. Terminal
collection requires a trusted package-execution verification receipt: the current
legacy backend has none, so it is explicitly skipped, not upgraded into evidence.

The explicit study condition is a frozen per-round input: `createRoundExperienceService({
..., experienceCondition })` accepts exactly `facts-only`, `local-only` or
`local-and-wiki` and applies it before ranking and quota, and the Runtime composition root
reads `OPERATOR_EXPERIENCE_CONDITION`. `facts-only` injects zero optional records while still
collecting the round's execution observation and mandatory round facts; `local-only` keeps
applicable local and execution records and excludes every
`selectionMetadata.source=kernel-wiki` unit; `local-and-wiki` keeps the unchanged D
selection. Unknown, null, empty or non-string values fail with `EXPERIENCE_INVALID` before any
state change, and a frozen same-round context cannot switch condition. The exact condition and
policy version are recorded in the persisted selection sidecar and the pre-send prompt audit,
so a receipt can be verified from retained originals. The study orchestration contract lives in
`scripts/experience-condition-study.mjs` and `scripts/run-experience-condition-study.mjs`
(nine-slot schedule, condition receipts, read-only report reader); the condition matrix has
independent acceptance in `tests/experience-condition-runtime-test.mjs` and
`tests/experience-condition-study-test.mjs`, registered once each in the release gate. Study results are exploratory only and are never
N20 — the report always states `strictN20Passed=false`.
Mutation/resume paths enforce [resource-release barriers](../cancellation-contract.md).
Runtime advancement checks budget guards before Autopilot and uses the injected
Mission control releaseResources port for budget shutdown. A pending release
prevents new dispatch, workspace mutation and adoption; an exhausted release
becomes an explicit `needs_human`/`blocked`/`quarantined` outcome while the
barrier remains fail-closed. `primaryFailure` (Provider/Agent cause) and
`releaseFailure` (cancellation/ownership cause) are persisted separately.
Snapshot queries remain read-only. Candidate Benchmark requests carry the
candidate's `sourceRunId`, so recovery attempts cannot be confused with the
run that actually produced the tested workspace. Baseline CPU requests include
their own separate frozen oracle.

Run Service receives an explicit nowMs clock. Fixed-Profile arming uses the
canonical iteration guards and freezes a permitted round before persistence;
exhausted limits are rejected synchronously, never cleared by manual start.
Only an explicitly admitted new round can replace a settled budget. Autopilot,
Agent preparation and replay consume that frozen active identity.


Legacy GPU experience startup calls `round-experience-service.preflightCollection`
before collect in both `agent-round-service` and the manual runs command. The
trusted port is `createSharedGpuExperiencePreflight` from the documented
[shared-GPU verifier](shared-gpu-experience-verifier.md); failures block launch.
The read-only stage uses the configured probe cap and remaining Mission/active
round time, independently of the unchanged short collect timer. A completed
round is inspected, never reopened by collection. The original signal/deadline
reach the resolver, which may reuse its existing 30-second qualification TTL;
the expected environment digest and durable admission remain mandatory.

Imported-source draft starts freeze their complete semantic/testSpec contract before the journaled Agent effect. Automatic Benchmark preparation freezes released candidate source through the injected store port, records the full immutable identity before queue effects, and binds accepted current best before archival. Baseline evidence preserves the matching completed generation provider identity so repository adoption remains reachable. See run-service.md, benchmark-command.md and runtime-maintenance-service.md; live evidence remains scoped to the selected environment.

Legacy local Claude host recovery uses the immutable [host recovery contract](../claude-host-recovery.md). Capture never releases resources; recovery requires independently verified later same-host Windows boot and leaves remote result/cost unknown.

The empty-body retire-execution Mission route delegates native transport absence plus permanent identity fencing to [execution retirement](../claude-execution-retirement.md). It never confirms original exit or remote completion; other unconfirmed queue resources remain barriers.

## Exact approved Job loss retirement ports

Mission control optionally receives prepareJobLossRetirement from the composition root, never from an HTTP body. The existing empty-body retirement route remains serialized and reads the actual queue and other resources again through fresh trusted ports during the adapter commit. Durable retirement can seal the exact formerly unpaused active Mission; pause and receipt persistence occur only after the adapter succeeds. Workflow mutation/generation guards and runtime unpause/budget/workspace/test-matrix updates reject a retired Mission. The original execution release truth stays false. See [the adapter contract](../claude-job-loss-retirement.md).

Benchmark package preparation accepts the C500/910B package ports. It rejects
languages outside their implemented software set; actual device/version admission
belongs to the injected trusted environment resolver. Static hardware coverage
remains unverified. Existing fixed contracts and workflow remain unchanged.

Benchmark package preparation freezes the original request deadline before effects and passes it through store preparation and queue submission. Preparation cannot renew the execution budget. Native source extensions declared by the injected port are included in the candidate layer, while helper dependencies remain separate.

### Remote target readiness observation

`createRuntimeQueryService` accepts optional `inspectTestBackend()` returning a
cached target readiness DTO. The preflight includes `testBackendCheck` and requires
its ready=true for executable Missions; generate-only skips it. This is an
observation port and must never connect, probe, advance, or mutate target state.
Omission preserves the original local preflight contract.

The optional [reviewed candidate command](reviewed-candidate-command.md) consumes
a startup-pinned intake port and reuses original candidate/patch/benchmark flows.
Missions service accepts a trusted `creationIdentity({state,input})` port returning
`{missionId}`; production supplies it only for one fresh reviewed deployment. It
is not an HTTP identity override. Defaults retain ordinary generated Mission IDs.

`reviewed-feedback-command.mjs` exposes the optional journaled settle-reviewed-candidate command. It verifies the exact paused Mission, raw projected queue snapshot, release, baseline and frozen Workspace; then reuses runAutomaticAdoption, bindAutomaticBestCandidate and settleIterationEvidenceRound. It persists reviewedFeedback and blocks at reviewed_candidate_limit. No model, queue, repository writeback or next-round port is exposed. Non-settled, expired, cancelled and infrastructure outcomes remain blocked, never reported as roundClosed.


Target start admission forwards original Mission/active-round deadlines and an
optional abort signal to the trusted qualification port; it never renews clocks.
See [target-start-admission.md](target-start-admission.md).


Benchmark package preparation accepts a composition-owned 30-second default
allowance, bounded at 120 seconds and by the original execution/Mission/round
deadline. Same-package unknown preparation can be reconciled once using only its
trusted owner release receipt, then freshly prepared inside the same allowance.
See `benchmark-package-preparation-service.md` and `benchmark-command.md`.

Repository adoption requires a Mission/source-run-bound `candidate.adoptionBase` and forwards the authoritative candidate patch digest to the Workspace port. This fixes cumulative second-round adoption while preserving existing passed-Gate eligibility. Missing legacy metadata is an explicit blocked recovery, never silently inferred. See [repository-adoption-service.md](repository-adoption-service.md).

Runtime Lifecycle uses the optional composition-owned Mission scope to project
and commit every started Mission, then advances the one shared queue once before
effect ordering. Queue admission combines the policy result from real scoped
owner views, preserving their original budget identities.
The effect pass uses a call-local device-work ceiling: if the queue began busy,
a mid-pass release waits for the next full owner ordering; if it began idle, every
owner still rechecks the live resource guard. Independent-analysis dispatch is
reused, and new queue tasks progress on the next ordinary tick. No persisted
scheduler state or additional queue is introduced. See
[runtime-lifecycle-service.md](runtime-lifecycle-service.md). Runtime Pipeline
exposes `project` (reference-fixture in-memory observation, migration, baseline
failure and live Agent/workflow observation) separately from `advance`; reference
Agent/Benchmark observation remains available during shared-resource occupancy,
while Knowledge maintenance, adoption and source binding retain admission guards; a shared-resource busy turn still settles budgets and
release but defers new effects and terminal experience preflight. Scoped pending
test progress handles only its owner, avoiding cross-Mission merges.

`createTargetQualificationService` delegates explicit Doctor qualification to the
existing resolver. Its body accepts only optional boolean `refresh`; no caller
may supply device evidence. Run and baseline admission reuse the same bounded
qualification. `POST /api/missions/:id/stop` delegates owner-scoped stopping without
selecting that Mission or changing another Mission's quarantine.

Policy adoption and Knowledge maintenance wait while a terminal Benchmark has
deferred experience collection. Terminal observations are still committed; the
resource-safe collection phase settles before later policy adoption.


Shared-device occupancy does not block closing the original clock of a released,
resolved and correctness-passed evidence round. Runtime Advance reuses the pure
`completeResolvedIterationRoundBudget` helper after original control/budget guards.
Counters and final Mission completion still follow resource-safe collection and
maintenance, so the last round cannot finish before its feedback is saved. No
verdict, GPU execution lane or new clock is created.

C500 successful candidate experience collection is bound through
`createMetaxC500ExperienceVerifier` in the existing package-experience verifier
module. It requires the same independent queue receipt, real MetaX probe, exact
candidate/package/result and released resource identities; it does not reuse or
relabel NVIDIA hardware. See `shared-gpu-experience-verifier.md`. Failed C500
collection remains unavailable, and every accepted observation is nonpublishable.

Bounded automatic fresh drafts (`testScenario.fixedRounds` positive) arm the
baseline-first workflow via Run Service and the existing Autopilot. Bound
metadata repair reuses existing iteration/preflight/AgentRound ports, preserving
the source checkpoint and frozen experience, while allowing read-only CPU/provider
work during a foreign shared test claim. No new hardware or research effect is
permitted from that busy-resource repair turn.

[候选工具](agent-candidate-tools.md)把当前 run 的冻结上下文和既有计划/源码观察
包装为 read_context、check_candidate、submit_candidate，以及按宿主能力启用的
request_analysis。前三者仍不提交测试；request_analysis 通过注入端口为既有候选
申请独立诊断或只读查询状态。独立分析复用 Operator Test Service 和公共串行队列，
不改变 Mission、Gate、候选采纳或正式成绩。文件、HTTP 和队列实现仍由组合根注入。


The lifecycle gives already-started, baseline-ready first generations their
ordinary admission turn before the next test claim. It preserves fair order
within both groups and retains every shared-resource and budget guard. This
ordering adds no queue, persisted state or Agent tool.

The existing candidate check returns a bounded, digest-bound actual Workspace Diff
separately from plan claims; see [candidate tools](agent-candidate-tools.md). It
adds no tool, queue or submission schema, and does not infer source inheritance.
Optional knowledge source ranges reuse that captured Diff and source observation
to record an Agent-associated changed range from a verified clean starting HEAD.
This is separate from controlled/numeric experiment proof, semantic adoption,
branch execution and benefit. The round experience service rechecks the original
range/plan/source/Diff bindings before annotating it; old unknowns remain.

The all-Mission observation pass closes eligible resolved/released round clocks
through Runtime Advance's existing domain policy before any owner begins an
effectful turn. It does not count rounds or consume deferred experience. Lifecycle
preserves released stopped Mission records by excluding them from both passes;
unconfirmed release retains its ordinary turn. Scoped failures carry the actual
Lifecycle-owned Mission and phase in error details, independently of UI selection.
See [Runtime Advance](runtime-advance-service.md) and
[Runtime Lifecycle](runtime-lifecycle-service.md) for guards and failure semantics.

Automatic post-evidence CPU generation may overlap another Mission's shared test
slot only after the prior result is resolved and terminal experience collection
has completed. The internal `candidateGenerationOnly` service option skips only
repeated target qualification, backend readiness and old-result collection. New
round experience lookup, workspace recovery, source guards and all original
budgets remain. Initial run/resume and every test/package admission still qualify
the target. The flag is neither HTTP/model input nor Mission execution mode.

Lifecycle gives resolved pending collection/accounting priority at idle, ahead of
new device preparations. `advance({observeOnly:true})` only projects and commits
all eligible owners. It performs no command replay or effect pass; the existing
POST endpoint exposes this restrictive option for deadline observation.

Ready candidate scheduling remains inside `runtime-lifecycle-service`: after
terminal settlement, source-bound released candidate/test actions use host Agent
completion order before new baseline/generation work. A committed same-candidate
apply may receive one ordinary follow-on admission turn with all original guards.
`benchmark-command` rechecks the original absolute deadline after preparation and
before first submission; recorded-request recovery remains unchanged. These changes
add no queue/service, fixed minimum execution allowance or performance verdict.

Main Agent startup also uses the existing shared
[generation preparation contract](../generation-preparation.md) to reject a
cycle that cannot fit the original Mission/Round remainder. Planning, automatic
round startup and final Runtime dispatch check the same estimate. History is
bound full-cycle host evidence; cold-start baseline timing is a conservative
envelope, never kernel latency. The application pauses an automatic refusal
without publication or counter/clock reset. This adds no queue, service, skill
or independent budget; all test admission still uses the shared serial backend.


Without an accepted currentBest, round recovery can use public
selectReferenceCandidateStart to select the fastest comparable complete correct
reference from this Mission. Existing immutable source storage, Workspace diff
replacement, a protection checkpoint and full source verification establish the
next input. Only verified:true may identify the reference start; failure restores
and blocks. This reference is not currentBest, never produces Gate evidence and
does not change budgets or serial queue ownership. Metadata repair, active resource
owners and existing best policy retain their own paths. Manual command preparation
uses its already-admitted local unpaused view for restoration; persisted pause state
and clocks change only through the original command apply path.

Collected post-evidence CPU preparation is independent of device availability.
Runtime Advance exposes the pure canStartCpuGeneration predicate through the
existing Pipeline; Lifecycle uses actual scoped owner views for one CPU-only
prefix after all-owner observations, before device effects. A call-local visited
set gives each eligible owner at most one turn in that pass: accounting alone
cannot immediately launch a dependent next round. Pending collection and initial
baseline-first generation keep their existing target qualification. No new queue,
service, persisted scheduling field or clock is introduced.

The lifecycle excludes a completed owner before constructing its Mission view
only when publication/maintenance, the original completed round clock and all
resource guards are settled. Pending actions, collection, tests, validation and
unknown release remain observable. Shared queue and independent task advancement
continue with no active Mission. Experience evidence hardware spelling follows
the existing canonical trim/lowercase contract; raw environment and queue
receipts keep their exact original identity.

Automatic candidate tests pass their origin through internal command dependencies.
Only a fully bound current candidate/Agent/original clock and the shared fixed
evidence-round completion rule can suppress optional final-round diagnostics.
Manual tests, unknown bindings and independent analysis retain their behavior;
journal recovery replays already frozen diagnostic plans. Formal correctness,
paired benchmark acceptance and original budgets are unchanged.


An explicitly wired package `verifyRecordedExecution` port replaces current
execution admission only for released terminal experience audit. The verifier
requires the trusted persisted Task and checks full original payload/result
agreement. That composition omits the device warm preflight; unavailable original
snapshot/clock/bytes/artifact rejects without legacy fallback. Stores without the
capability retain their original admission/preflight contract. This historical,
nonpublishable proof cannot authorize a new test or renew an old clock. See
[shared GPU experience verifier](shared-gpu-experience-verifier.md).

Current-best source validation uses the existing Candidate Validation service,
Mission-scoped journal and Benchmark command. The host verifies a historical
source-only reference and a fresh paused target's own raw baseline/Workspace;
no Agent, pending generation or optimization round is invented. See
[candidate commands](candidate-commands.md). All tests still share one queue.
Baseline evidence revalidation maps the already-checked original task's `completed` status to `complete` and preserves its original `resourceRelease`; missing or unconfirmed release remains rejected.


统一知识维护沿用 [experience-service](experience-service.md) 的预览、应用、修订及人工注释入口。共享材料审核仅从构造器可信端口取得；请求正文不能授权材料。
[round-experience-service](round-experience-service.md) 从原任务、可信结果及冻结候选形成条件反馈，复用相同仓储和注释版本；Gate 淘汰不删除原冻结证明。[pending-feedback-commands](pending-feedback-commands.md) 将原模板保存在同一 journal 意图中，观察存在但注释不全仍不算恢复完成。没有可验证的原候选、规格、环境或对照时保留未知；CPU 软件夹具不授予生产 CPU 或真实硬件效果证据。

Fresh AgentRuntime preparation enables `requireKnowledgeDisposition:true` only
when building a new planning catalog. Each visible guidance reference must have
an exact-version use declaration or optional `knowledgeNotUsed` reason; non-use
is valid and does not force adoption. Metadata repair retains the original frozen
catalog. Feedback keeps `declaredNotUsed` and `declarationStatus` at the declaration
layer, separately from `actualUse:unknown|source-mapped` and causal attribution.
Old empty use arrays are not backfilled as refusals or source adoption. See
[candidate generation](../candidate-generation/README.md) and
[round experience](round-experience-service.md).

New-round explicit unified experience queries reuse the existing planning catalog
and preserve diagnostic tool diversity within the original two slots: one bound
counter, then one bound trace, followed by remaining facts in round-robin order.
Only the latest complete candidate/source/benchmark-task/semantic group is eligible;
older history stays in the full catalog. Infrastructure diagnosis retains priority,
overlong complete literals are skipped, and original role/profile/tool/unit/factId
stay in basis. Default D, frozen same-round context/query/selection/catalog and
clocks are unchanged. No selector, queue, schema or tool is added. See
[Round Experience Service](round-experience-service.md).

Fresh explicit unified queries also project twelve fixed generic English/Chinese
topics from complete Mission.goal/title text into one existing technique slot,
using ` | ` between complete alternative topics and quoting multiword topics for new queries,
with balanced original excerpts in the other. Basis retains the source field and
matched literal or original character span as user-declared retrieval intent,
never a measured diagnosis, hardware identity or capability. Whole-word English matching blocks embedded
identifiers; plain tuning does not imply autotuning. With no topic, the original
separate raw hints remain. Only U disables the legacy Mission technique scan;
default D, committed facts, typed conditions, ACL, ranking, context bounds and
same-round frozen reuse remain unchanged. No module, service or tool is added.

Directed progress blocks the exact candidate after a released technical package
preparation failure and pauses new automatic starts. Already submitted tasks can
still project and settle. If the next generation cannot preserve test time, new
generation stops, existing candidates drain under their original clocks, and
needs_human records generation_test_reserve_exhausted after verified release. It
retains actual starts and the original limit; it is not generation-limit success.
