Semantic-reference preparation may pass requestedRunId and preparationBinding to startBaselineMaterialization. The host validates run/workspace/mission and the retained eight minute execution deadline. Projection validates original snapshot/testSpec and five-function artifact, preserves assumptions and records no upstream authority or measurement. The Mission stays paused pending application confirmation.

# Agent Runtime Lifecycle Contract

Main `startRun` accepts host-selected `resumeSourceRunId` with `resumeThreadId`.
Each resume creates a distinct run and appends a `continuation-delta` prompt.
The first conversation turn retains its complete task, oracle and schema examples;
later turns retain complete frozen feedback/knowledge and refresh current source,
best, contract/catalog/tool identities and Workspace controls. Static oracle bytes
and schema tutorials are not repeated. The prompt audit records `promptMode` and
`operator-studio.iteration-prompt/v2`. New tool/catalog
bindings, measured feedback, Workspace restoration, knowledge and deadlines remain
fresh. Requested resume identity is recorded separately from observed thread
identity. Typed `AGENT_SESSION_RESUME_*` failures pause automatic work; no fallback
session or candidate salvage is authorized by a failed resume.

Every managed main prompt includes `HOST ROUND CONTROL (JSON)` with the observed
time, current run/round, original effective execution deadline, remaining
generation/round/Mission allowances and metadata-only flag. Unknown allowances
remain null. This is a snapshot of existing clocks, never a new budget. Read-only
metadata repair retains its frozen source/catalog/knowledge; explicit fresh-session
experiments continue to receive the complete initial prompt.

`revalidateBaselineMaterialization({state,mission})` reads the retained isolated
`run.py` and report as ordinary non-symlink files, validates original admission,
source/workspace/contract identity and existing artifact rules, and returns the
standard materialized result. It never calls a Provider, cancellation, Python,
hardware or persistence port. Original bytes are not rewritten. Report protocol
instructions explicitly require string-array assumptions/unsupported, with an
empty unsupported array only when declared semantics are implemented.
For performance-baseline policies the final report-file instruction also requires
the complete top-level `performanceBaseline`; mentioning it in source comments
or the final Agent response does not satisfy the report protocol.

Managed main starts pass one host-frozen `executionDeadlineAt` to the Provider:
the earliest existing Agent allowance, original Mission clock and active round
clock. The same timestamp is retained in Agent state and candidate tool context;
preparation never renews it. Deadline-capable existing process supervisors cancel
their bound execution independently of Runtime projection. A verified supervisor
budget cancellation enters the existing generation-timeout path even when no
previous projection set `timedOut`; execution status remains cancelled and release
still requires the original receipt. Providers without that supervisor capability
retain their prior projection path and are not described as independently bounded.

Controlled experiment composition supplies `experimentIsolation`. `startRun`
validates the Mission's trusted memory binding before effects. The managed CLI
path verifies context/selection and mandatory prior-round facts against the exact
outgoing prompt; existing prompt audits and archived run metadata retain
`memoryUse`. Failure prevents provider start. See [experiment-memory.md](experiment-memory.md).

Provider-neutral main Agent, Research and Baseline Materializer lifecycle.
Main Agent snapshots preserve `executionStatus` separately from workflow readiness
and a bounded `providerRetries` count/last HTTP status. A salvaged candidate or
completed workflow projection does not turn a timed-out execution into success.
Provider retries remain diagnostics; successful recovery is not a terminal failure.
Consumes runtime registry/provider ports and isolated Workspace adapters; exposes
describe, preflight, startRun, startResearch, startBaselineMaterialization,
cancelRun and projectState. It does not persist the Mission or decide Gate outcomes.

## Closed failure before Provider startup

Managed `startRun` accepts an optional `startupCommandBinding` from the command
consumer: `commandId`, `effectId`, `missionId`, `projectId`, `roundId`,
`semanticDigest`, previous `sourceRunId` (or null), original
`missionBudgetStartedAt`, and exact `workspace`. Only a synchronous exception
from `buildIterationPlanningContext` or `buildCandidateGenerationPrompt` can mark its original Error through the
shared pre-Provider failure helper. A complete actual starting Diff and source
observation are required. The flat observation adds schema
`operator-studio.pre-provider-startup-failure/v1`, phase `planning-context` or `prompt-render`,
`providerStarted:false`, the unstarted `attemptId`, `workspaceDigest` and
`sourceSetDigest`. The Error's cause/stack are preserved. No prompt audit or
Provider invocation has happened at that boundary; earlier checkpoint/context
effects are not described as absent or rolled back. Missing bindings or source
proof leave the original exception unbranded.
The 32 KiB planning contract and complete feedback remain unchanged: overflow is
a paused preparation failure, never a generation or permission to trim errors.

`verifyStartupFailure({state,mission,observation,roundBudget})` is a read-only source/release
port. The state is the original persisted view, before the command reset its
working Agent. An optional `roundBudget` supplies the admitted frozen intent's
raw active clock when the first budget is absent from that original state;
omission uses the state's existing budget. Its explicit identity and fixed
timing must pass the public round-budget contract. The consumer separately
requires exact equality with the frozen journal intent. Verification creates
or renews no clock and does not project a later expiry or publication.
It compares Mission/Project/round/semantic/previous-run/clock and
Workspace identity, then recaptures source with the existing read-only Workspace
port and checks exact Diff/source digests and release barriers. Conflicts,
new untracked files or missing evidence return false. This check can revalidate
an already prepared journal observation after Runtime restart; it cannot infer
historical Provider absence from logs or a missing run ID. The consumer must
first possess the live original Error brand to mint that prepared diagnostic.
This port never creates an execution, changes a clock, persists state, or grants
recovery of a legacy command lacking that original proof. In Agent-directed mode,
an active test may continue only when it belongs to a retained immutable candidate
of the same Mission. Current Agent, Workspace/source and cancellation/unknown-release
barriers remain mandatory; the test is neither cancelled nor declared released.

Managed terminal projection retains the backend's explicit completion timestamp
as `agent.generationCompletedAt` after confirmed resource release. It never uses
the projection clock to invent generation duration. Missing timestamps remain null;
orchestration-owned generation origin and preparation timing survive projection.

Managed Claude/Codex tool-event replay retains an existing string `version`
(including the `runtime` unknown label) by exact event ID only within the current
Agent snapshot. Its run ID and expected Mission must match the read run; an
explicit provider must match the selected runtime. Legacy Codex records may omit
the provider because the selected provider port and Agent runtimeKind own it.
Missing/conflicting identity cannot borrow a prior version. A newly observed
terminal event without that history remains `runtime`; the current CLI descriptor
cannot establish its historical version. New starts replace toolCalls, and no
version is pulled from another run or history. Status, summary and release
observations continue to project normally. This preserves existing metadata;
it does not repair earlier descriptor contamination or prove its original value.
CPU replay coverage lives in `tests/agent-runtime-timeout-recovery-test.mjs`.

Managed generation prompts include inherited changed files only from the latest
same-Mission `agent-run-baseline` checkpoint. Missing, foreign or other-stage
checkpoints render an unknown inventory, never a fabricated empty list or a
fallback to older metadata. The full candidate manifest is relative to Workspace
Git HEAD; a turn's edit list is not sufficient. Prompt audits preserve this exact
input. Final Diff equality, resource barriers and retry policies are unchanged.

Managed CLI projection retains the orchestration-owned `needs_human` status,
phase and action for `patch_policy_rejected` while its rejection matches the
active Mission and Agent run. Provider completion/model observations continue
to be projected; a later observation cannot silently reopen the same rejected
candidate. A foreign-run rejection does not activate this overlay.

## Frozen experience input

startRun optionally receives experienceContext from the admitted round service.
It validates project/Mission/round identity, content digest, provenance and limits
through the pure Experience contract. Managed CLI/OpenCode prompts render it as
untrusted JSON advice; the CLI bridge carries the same frozen DTO and instruction.
Experience cannot replace Profile/Gate/oracle/retry or Workspace boundaries. The
provider does not query the experience repository or create observations itself.

## Research phases, budgets and result location

`startResearch` requires an explicit `runPhase` from `RESEARCH_PHASES`
(`advisory` / `experience` / `acquire` / `synthesize`). A missing or unknown phase is rejected
(`RESEARCH_PHASE_REQUIRED` / `RESEARCH_PHASE_UNKNOWN`) — there is no default phase. It also refuses to
start (`RESEARCH_DISABLED_BY_POLICY`) unless the caller states `origin: 'manual'` or the Mission sets
`sourcePolicy.webResearchEnabled: true` (default off), so no future call site can bypass it.

One research session has one deadline. `sessionDeadlineAt` is opened on the first phase and carried
into later phases; a later phase gets `min(phaseBudget, remaining session)` and is rejected outright
(`RESEARCH_BUDGET_EXHAUSTED`) once the session deadline has passed. `advisory` research additionally
terminates on event stagnation, event budget or its short wall clock.

The researcher result is located by `extractResearchResult` in `agent-result.mjs`: only
`agent_message` role events are candidates, and a candidate must satisfy the schema declared for the
current phase. Bare JSON, fenced JSON and JSON embedded in prose are all supported; unrelated tool JSON
after the real result never replaces it; conflicting candidates return `RESEARCH_RESULT_AMBIGUOUS`.
Extraction and validation are separate: `acquireSelectedSources` still enforces the source policy and
still reports `RESEARCH_SOURCE_SELECTION_INVALID` as its coarse code, with the fine-grained cause in
`error.reasonCode` (`RESEARCH_RESULT_NOT_FOUND`, `RESEARCH_JSON_EXTRACT_FAILED`,
`RESEARCH_SCHEMA_MISMATCH`, `RESEARCH_RESULT_AMBIGUOUS`, `RESEARCH_RUN_MISMATCH`,
`RESEARCH_SOURCE_POLICY_REJECTED`, `RESEARCH_SOURCE_FETCH_FAILED`, `RESEARCH_BUDGET_EXHAUSTED`).

Research notes carry their Mission, phase, run identity, derived scope, protocol outcome and an
`advisory` action card (`problem` / `scope` / `evidence` / `hypothesis` / `nextChange` / `verification` /
`stopCondition`). Machine research is never `verified` and never presented as human experience.

### Host-bound knowledge for advisory Research

`createAgentRuntime` accepts optional trusted read-only
`readResearchExperience({state,mission,roundId,signal})`. A supplied non-function
throws `TypeError` at construction. The port returns the existing frozen
ExperienceContext DTO directly, not `{context,selection}`. Only an existing
`startResearch` with `runPhase:'advisory'` invokes it, once. The generated Research
run ID is its context `roundId` label; it does not create a Mission, generation
round or a new budget. Other Research phases do not read this port. Omitting the
port keeps the prior Provider argument/state shapes and performs no knowledge
read. Probe remains a model/network-free retrieval operation.

The existing phase/session allowance is admitted first. The read is bounded by
the smaller of 3000 ms and that allowance's remaining time, with an AbortSignal.
State and Mission inputs are cloned so a late read cannot mutate the active
snapshot. The port must remain read-only even after cancellation; late results
are discarded, not accepted as a later successful read. Reading, validation,
boundary preparation and prompt construction consume the original allowance.
Before Provider startup, Runtime recomputes the remaining `budgetMs`, records and
passes that value, and passes the already-supported `executionDeadlineAt` at the
earlier original phase/session deadline. It never renews `sessionDeadlineAt`.
Expiry prevents Provider startup with the existing `RESEARCH_BUDGET_EXHAUSTED`
error, rather than inventing a started, recovered or successful Research run.

Success is validated/rendered by `formatExperienceContext` using the exact
Project, Mission and Research-run-as-round identities. This read path requires a
nonempty `mission.projectId`; an active-Project fallback cannot grant
knowledge access for an unbound Mission. Missing ownership is unavailable and
does not call the read port. The actual advisory prompt
receives that same restricted-view-aware untrusted context, including original
source excerpts and `selectionTaskState` source/feedback text. No summary replaces
the original input. Source snippets are bounded windows, not a full-code or live
execution observation; hashes and lexical hits do not prove implementation,
relevance, a bottleneck or knowledge adoption.

The new `researchAgent.knowledgeContext` audit contains only
`{status:'ready',contextId,roundId,elapsedMs}` or
`{status:'unavailable',roundId,elapsedMs,errorCode}`. Read failure, abort, timeout,
invalid context or foreign identity produce unavailable material, never a
fabricated empty successful context. The advisory may still start within its
remaining original allowance and explicitly states that material is missing.
Error messages, foreign content and the complete context are not copied into this
audit. A valid empty context remains a genuine empty retrieval, retaining its
existing gaps.

Advisory instructions no longer assume that a baseline is verified or that real
execution evidence exists merely because the phase was selected. They first ask
for current correctness/measurement gaps and preserve recorded successes. A
source-change card must connect actual original evidence, a concrete source
difference, a hypothesis, verification and a stop condition. When the material
only supports a check, or no specific change is justified, findings and
suggestedDirections may describe that check while `advisory:null` remains valid.
These are instructions for the existing output schema, not a text classifier,
new adoption rule, automatic semantic verdict or permission to edit/test.

The existing findings distinguish task-known facts, original-passage-supported
new facts and missing applicability conditions; suggestedDirections describe a
falsifiable next step. Already supplied axes, formulas and error locations cannot
be presented again as a knowledge increment. Whether a response meets that
instruction still requires task-specific evidence; prompt wording proves no value.

`parseResearchResult` records `advisoryExplicitlyDeclined:true` only when the
accepted structured result owns an `advisory` field whose exact value is null.
Missing fields, normalized empty/invalid objects, prose and a producer-supplied
marker do not establish that decision. Projection retains the marker on the note
and in `researchNoteDigest`; absence preserves existing note digests. Findings
and suggested inspection directions remain intact. The iteration loop honors
this explicit no-change decision without synthesizing or delivering a change
card from those notes. This is protocol fidelity, not a conclusion that the
findings or source material have no informational value.

## Source Registry visibility

In the `acquire` phase the platform — not the researcher — supplies the Source Registry inventory:
`readSourceRegistryInventory` lists child directory names (bounded at
`SOURCE_REGISTRY_INVENTORY_LIMIT`) and the prompt states that a local selection must use one of those
exact names. An unreadable registry degrades to an explicit "inventory could not be read" line so the
researcher prefers a remote source or the semantic fallback instead of guessing. In-flight or leftover
temporary clone directories (`isAcquiringSourceDirectory`) are never listed: they are not registered
sources, and offering one would invite a selection that cannot be verified.

A clone failure must name a real cause. `execFile` kills the child on timeout and reports
`{ code: null, killed: true, stderr: '' }`, so an unannotated throw leaves the failure record with no
reason at all. `annotateCloneFailure` turns that into `RESEARCH_SOURCE_CLONE_TIMEOUT` plus the attempt
number and the configured bound; other failures keep `RESEARCH_SOURCE_CLONE_FAILED` and their real
stderr. A timeout is deliberately **not** transient: `SOURCE_CLONE_TIMEOUT_MS` is 180s per attempt, so
retrying would spend three times the wall clock inside the acquisition budget. Enabling that retry is a
cost decision, not a diagnostic one.

The sandbox boundary and the prompt now agree. `prepareAgentBoundary` renders the roots it actually
grants: with only `workspace` the instruction is unchanged, and when `sourceRoot` is granted it is
listed by name as a READ-ONLY reference root with the workspace named as the only writable root.
The previous unconditional "the only filesystem root is your workspace" contradicted the
`--add-dir <sourceRoot>` grant, so a researcher could neither read the registry legitimately nor tell
whether it was allowed to.

## Prompt statements must match the enforced policy

Both the sandbox boundary and the acquisition prompt are derived from what the platform actually
enforces, never from a fixed sentence. `prepareAgentBoundary` lists the roots it really grants, and the
`acquire` prompt states the hosts that are really allowed for this Mission via
`describeAllowedSourceHosts({ allowDiscoveredSources })` — `github.com, gitlab.com` only, unless the
Mission sets `sourcePolicy.allowDiscoveredSources`. The previous fixed wording advertised Gitee and
"other credential-free HTTPS Git hosts" while `validateCanonicalRepository` accepts only GitHub/GitLab,
which steered the researcher into a selection the source policy always refuses and wasted the whole
acquisition. Telling the researcher about a host the policy refuses is a prompt bug, not a research bug.

## Source acquisition is not a projection concern

State projection observes and displays state; it must not perform long-retrying clone/fetch. When an
`acquire` run terminates successfully, projection only records `acquisitionStatus: 'pending'` and emits
`research.acquire_candidate_ready`. The iteration-advance path then runs the injected
`deps.acquireSources` port (`application/source-acquisition-service.mjs`), which reads the run events,
locates the acquisition result by schema, verifies and fetches sources, and reports this run's own
harvest — never the Source Registry directory count.

## Archived round facts input

`startRun` may receive an explicit `roundId`; the effective round identity is
`roundId || state.iterationStats.roundBudget.roundId` and is persisted as
`state.agent.roundId` at start. Managed CLI branches (Claude Code, Codex) bind
archived round facts through the existing `iterationContext` input:
`selectRoundFactsForPrompt(state, mission)` (see
[mission-project-state](mission-project-state.md#round-facts-snapshot)) is deep-copied
into a local `{ ...mission, iterationContext: roundFacts }` projection, so the stored
Mission object is never mutated, and `buildCandidateGenerationPrompt` renders it as
`MISSION ITERATION CONTEXT`. The snapshot itself is produced by the production
archive (`resetMissionRunState`), never by Mission declarations or the current,
already-advanced round budget.

Delivery is fail-closed by binding. `selectRoundFactsForPrompt` returns `null` — no
facts are delivered — unless the schema matches
`operator-studio.round-facts/v1`, `target.missionId` and `previous.missionId` equal
the supplied Mission, the current `roundBudget.roundId` exists and equals
`target.roundId`, and target/previous Project bindings agree with the Mission when
present. A Mission switch, an advanced Round, or an old snapshot therefore cannot
leak another Mission's or Round's facts into the prompt. The OpenCode and cli-file
branches do not render round facts; their audits record `roundFacts: null`.

## Pre-send prompt audit

Every `startRun` branch that dispatches to a provider writes `writePromptAudit`
**before** invoking the provider port (the `reference-fixture` branch returns without
a provider call and writes none). The artifact is the provider-neutral authority for
what the boundary prepared;
it is not rebuilt from state afterwards. Schema is
`operator-studio.prompt-audit/v1` with `deliveryStage: 'prepared-before-send'`, at
`<bridgeDir>/prompt-audits/<runId>.json`. `runId` must be a safe file name (rejected
with `PROMPT_AUDIT_RUN_ID_INVALID` otherwise). Fields: `prompt`, `promptDigest`
(`sha256:<hex>` over the UTF-8 bytes), `promptBytes`
(`Buffer.byteLength(prompt, 'utf8')`, never a character count), Mission/Project/Round/
Run bindings, `runtimeMode`, `createdAt`, `roundFacts` and `selection` (each `null`
when absent). The file is written to a temporary sibling and atomically renamed, with
bounded retries for the Windows `EPERM`/`EBUSY`/`EACCES` rename races; any other write
failure throws `PROMPT_AUDIT_WRITE_FAILED` and the provider `start` is never called.
Claude Code and Codex share the helper and audit exactly the string later passed as
`start.goal`; OpenCode audits the text handed to its prompt port and cli-file audits
the delivered `request.goal`. `state.agent.promptAudit` keeps only the
`{ schemaVersion, path, digest, bytes }` reference, and `resetMissionRunState` retains
it as `runHistory[].promptAudit`.

## Selection snapshot compatibility

The audit's `selection` is a clone of `state.iterationStats.roundExperienceSelection`
and is included only when it belongs to this exact delivery: same
`missionId`/`projectId`/`roundId`, the same `contextId` as the injected
`experienceContext`, and an index-wise match of every selected `id`/`version`/`source`
against `experienceContext.items`. Otherwise `selection` is `null`, so another Round's
or Mission's audit metadata never leaks into this prompt. The sidecar is audit-only:
it does not change the frozen context, its selection, its ordering, or the 20-item /
64 KiB limits (see [round-experience-service](application/round-experience-service.md)).
A retrieve-only experience port still yields a compatible context-derived selection
marked `auditSource: 'context-derived'`, `exclusionReasonsRecorded: false` and reason
`frozen-context`, without fabricating exclusion reasons.

## Evidence boundary

These audit assertions prove what the production boundary prepared and handed to the
provider port; they do **not** prove what a live provider process received or
followed. The only observation of the exact string passed to provider `start` is
`tests/prompt-audit-test.mjs`, where an injected provider double reads the audit file
inside its own `start()` call (proving write-before-send ordering). The optional
`scripts/e2e-shared-gpu-agent-iteration.mjs` continuation assertion reads the same
audit artifact and does not claim `audit.prompt === provider start.goal` against a
live provider. This contract makes no real-GPU, real-Agent, long-run or N=20
stability claim.

## Response-model observation projection

For the managed Claude Code branch, `projectState` reads the current run record
and projects only an exact current provider/run/mission/session-bound DTO via the
shared `bindModelObservation` authority (see
[model-observation](model-observation.md)) to `state.agent.modelObservation`. The
expected identity comes from the current agent + active Mission, never from the
run record: a record that claims another run, Mission or provider is foreign and
is rejected rather than re-labelled. The expected Mission must agree with both
`state.activeMissionId` and `state.agent.missionId` when both are present. The
expected session is an independent run-record identity compared byte-exactly
(never trimmed): the record's actual `sessionId`, or its compatible `threadId`
when no session was recorded, and the two must agree when both are present. The
DTO's own `sessionId` is never an authority — there is no cancellation
self-binding fallback, so a DTO whose session disagrees with the record is
refused even when the run is cancelled. A missing,
foreign, malformed or stale observation clears the value instead of keeping an old
one, and a failed run read clears it too; the projected value is a deep-detached
copy, and a metadata-only change (for example new `usageModels`) sets
`changed=true` without touching status or event count. Cancellation settlement —
including the early `settleCancellation` return — preserves the pre-settlement
exact binding when the release receipt carries no DTO, and never widens status or
resource release. The observation is diagnostic metadata: it never gates
candidates, Gate decisions, workflow advancement or resource release.

## Cancellation and projection

All three start methods enforce the shared cancellation resource barrier.
cancelRun routes by the active role's runId and records release truth separately
from logical workflow status. Provider cancellation is single-flight per run and
bounded (cancellationTimeoutMs, default 5 seconds). A late provider result cannot
mutate a Mission snapshot; an unanswered cancellation remains unconfirmed.

## Cancellation diagnostics context

The first actual provider cancel call supplies a detached-scalar diagnostics
context through the existing port: `cancel(runId, context?)`. Only the Claude Code
provider receives the second argument; Codex and OpenCode keep the legacy
single-argument call shape, and a direct legacy `cancel(runId)` legitimately
yields `context: null` client-side. The exact keys are
`operator-studio.cancellation-context/v1`: `runId`, `missionId`, `role`
(`main`/`research`/`materializer`), `trigger`, `triggeredAt`, `budgetMs`,
`elapsedMs`, `stallTimeoutMs`, `idleMs`. Unknown numbers are `null`, never a
guessed zero, and the factory closes over immutable scalars only — it never
captures a mutable state reference and creates no persisted copy, Mission DTO or
new cancellation path.

`triggeredAt` is generated when a genuinely new provider call is created, so a
single-flight reuse neither calls the provider again nor generates replacement
context. Triggers reuse the existing branch booleans without recomputing policy:
main expiry records `budget_and_stall` when both the stall and budget booleans are
true, otherwise the true one of `budget_exceeded`/`stall_timeout`; research and
materializer expiry record `budget_exceeded`; explicit cancelRun records
`explicit_cancel` for its selected role and leaves timing/budget values `null`
because it evaluates no expiry. Automatic settlement without expiry chooses
`logical_completion`, then `prior_cancel_requested`, then `terminal_unreleased`,
then `release_pending`, in that order over the existing conditions. An already
released run returns early and makes no cancellation request or context. Main
expiry reports the effective main budget, elapsed, main stall timeout and
measured idle at that branch; research/materializer report their effective
existing budget/elapsed with `stallTimeoutMs`/`idleMs` null. Deadline, retry
limit, pending/quarantine and late-result behavior are unchanged.

Deadline/stall, owner loss, or inability to read a live run must never become a
successful terminal projection. While release is unconfirmed the role remains
cancel_requested, has no next Candidate action, and exposes reason/deadline/
nextAction. Main Diff capture, research-note extraction, materializer artifact
admission, rollback and the next round are not permitted under this barrier.

A Materializer may request cancellation after its logical completion event, but
must wait for confirmed process exit before consuming workspace artifacts.
After confirmed exit, existing candidate/materializer salvage and timeout recovery
remain available. Source-backed correctness and fixed Profile rules are unchanged.

Legacy Provider/fixture terminal statuses without resourceRelease retain their
old terminal contract; new Codex records always carry explicit release evidence.
Queries at the Production API still use committed state; projectState is an
explicit advancement effect, not a snapshot GET.

Tests:
`node tests/agent-cancellation-liveness-test.mjs`
`node tests/agent-runtime-timeout-recovery-test.mjs`
`node tests/codex-runtime-test.mjs`
`node tests/research-test.mjs`
`node tests/baseline-materializer-agent-test.mjs`
`node tests/prompt-audit-test.mjs`
`node tests/round-feedback-integration-test.mjs`.

Generation interruption diagnosis (2026-10-08): confirmed budget/stall cancellation without an admitted candidate projects a typed generation_timeout primaryFailure and upstream_failure_no_candidate classification. It emits agent.generation_interrupted rather than candidate.not_proposed. The phase says generation timed out before operator acceptance. Original cancellation-context trigger/budget/elapsed and bounded event counts explain why; output-token-limit notices remain distinct evidence. Existing resource release, salvage admission, retry limits, round/Mission budgets and successful receipt authority are unchanged. tests/agent-runtime-timeout-recovery-test.mjs covers recorded budget cause, old receipt re-projection and completed receipt immunity.

Generation-timeout diagnostics retain the original cancellation cause, effective budget and elapsed time as generation_timeout, distinct from candidate correctness failure. The detail uses the larger of normalized assistant events and the retained provider assistant-event counter to avoid reporting no model activity after recovery loses normalized projection. Thinking output counts are event counts, not billed tokens. An existing completed provider receipt is never timed out by the current projection clock; release barriers and candidate salvage rules remain unchanged. See tests/agent-runtime-timeout-recovery-test.mjs.

Legacy native Claude runs can use [task-level retirement](claude-execution-retirement.md), which preserves unknown historical exit while independently proving transport absence and permanently fencing original execution identities.


Managed terminal candidate admission reads the actual admitted changed files plus
language content files into the pure source-observation port. Reads require physical
Workspace containment, regular non-symlink files, valid UTF-8 and per-file size
bounds. The source feature is computed only for a complete bounded set. Language-contract
content reads retain their existing semantics independently: an oversized or
non-UTF-8 source feature stays unknown without substituting empty language content. A second
Diff capture defends against an external edit during source observation; drift
returns `CANDIDATE_WORKSPACE_CHANGED_DURING_ADMISSION` and admits no candidate.
Provider-supplied source/configuration fields are replaced by this observation.
The resulting candidate record and normal round archive carry its identities;
there is no extra queue or model call. Existing language checks remain authoritative
and unknown source observations cannot produce normalized duplicate rejections.

Managed project generation captures `agent.adoptionBase` before invoking Claude/Codex, includes its Workspace HEAD/stable digest/Repository HEAD in the audited prompt, and copies the same run-bound object into admitted candidates. The Workspace remains cumulative against its initial HEAD; models still edit only the active Workspace. Repository drift fails before provider invocation. This identity adds no Gate or execution authority.

## Bounded search guidance at managed start

Managed iteration starts also freeze `searchStrategyContext` from the matching
original round clock, registered Mission clock and source-bound planning facts.
The exact advisory object is rendered before provider invocation and retained on
`state.agent`; prompt audit still records the exact delivered bytes. An absent or
invalid clock stays unknown, and same-round repair does not advance the round.
This three-round search guidance does not allocate attempts, run benchmarks,
change deadlines, select a different oracle or grant a performance verdict.
The existing candidate-generation contract owns its pure projection.

## Same-round metadata repair

Managed starts accept an internal `metadataRepair` advisory only when its full
Mission/catalog/source/active-round binding matches. The Runtime rereads Diff and
regular source bytes before provider dispatch; Claude receives only Read and
Codex receives read-only sandbox mode. Metadata repair preserves frozen facts and
history, rebinding only the new provider run id and catalog digest. Prompt audit
records the exact repair instruction. Returned patches or changed Diff/source-set
bytes reject before candidate admission; a valid plan still passes the original
language/source/repetition and semantic checks. This grants no new deadline,
provider budget, hardware task or Gate verdict. New managed starts request valid
structured plans; legacy persisted planning catalogs retain their compatibility.

## Scoped candidate tools

Managed runtimes that declare candidateTools receive an immutable per-run context
under the original Agent/round/Mission deadline. The product method resource is
bounded to 8 KiB and content-addressed. Existing experience selection and feedback
are reused, not retrieved into another store. Claude currently implements this
capability; other runtimes keep their existing result path.

A valid host submission takes precedence over final prose after process release.
Invalid receipts, a different Diff or different complete source bytes reject
admission; permissions and terminal-failure rules still apply. Candidate read/check/submit
do not queue a test, run code, choose a Gate or advance a Mission. The optional
request_analysis operation queues diagnostics through the existing product API;
it never executes GPU work itself or creates benchmark/Gate evidence. In an operatorTools-enabled
run, nonempty candidates require a verified same-run submit_candidate receipt.
Without it, final candidate JSON, a final Patch and a newly observed Workspace
Diff reject with AGENT_TOOL_SUBMISSION_REQUIRED; no final Patch is applied and
no metadata repair is fabricated. Honest empty output with no new Diff or only
the same Mission's inherited agent-run-baseline Diff is not a missing submission.
Original permission/provider failures retain precedence. Historical runs without
operatorTools and other providers retain their existing result path, including
source-bound same-round recovery. No budget, Grade or queue rule changes. See
[adapter](agent-candidate-mcp.md).


The existing candidate-tool evidence section also freezes `workspaceStart` from
a fresh Workspace Diff. `checkpoint_patch_verified` requires the latest same-Mission
agent-run-baseline checkpoint digest and changed-file set to agree. Metadata-only
repair is explicit and does not overwrite its original checkpoint. This proves
only a matching starting patch, not complete parent source/HEAD or current-best
inheritance; `parentBestIdentity` remains unknown. The candidate check compares
actual patch digests and exposes its real bounded Diff, not a semantic verdict.
No new tool, storage entity, queue or budget is introduced.

Unavailable starting patch evidence (including an unborn Git HEAD) is advisory
unknown with WORKSPACE_START_PATCH_UNAVAILABLE; it does not add a startup Gate.
The existing final source capture and admission remain mandatory and unchanged.

## Optional analysis entry

`createAgentRuntime({analysisEndpoint})` accepts a composition-owned endpoint for
the existing product API. For supported main iteration tool runs it passes this
value outside model context to the Claude adapter. Generate-only and metadata
repair runs do not get independent analysis. No new Agent or service is created.

The frozen evidence section includes `analysisCandidates`, at most 12 exact
original queue-task IDs from the same-Mission/Project/semantic, source-bound
history, with candidate/source digests and source run. Backend task IDs never fill
missing queue identity. This is a display list, not admission: the analysis
application independently verifies the original immutable execution package.
Missing/truncated history remains absent. `read_context` exposes those choices;
the prompt explains separate submission and task-status reading without waiting
away the original generation clock. The endpoint itself is not in model context.

Optional `readAnalysisTasks(missionId)` is a read-only composition port over the
same existing queue. When independent analysis is enabled, at most eight compact
`{taskId,sourceTaskId,status}` entries are frozen into `evidence.analysisTasks` for
the next Agent run. This discovers older independent tasks without relying on
provider chat history. A missing/failed/malformed read records explicit unknown
status and no invented report. The port must filter same-Mission analysis purpose;
the application still revalidates actual task ownership on status reads. Disabled
analysis never calls this port. An honest analysis-only empty candidate result
retains the existing no-new-Diff empty-result path; no receipt/Gate rule changes.

When analysis is not configured/enabled, operatorTools retains its original audit
shape without an analysisEnabled key. Enabled runs add only analysisEnabled:true.


Before a provider effect, Runtime rechecks the existing generation-start budget
with the actual configured mainAgentBudgetMs and this preparation's host timestamp.
describe() exposes that same cap to existing orchestration. Slow context/source
preparation cannot bypass the final check. Original round/Mission deadlines and
paid-generation accounting remain unchanged.

Managed starts capture bounded actual source through the existing Workspace
captureCandidateSource port. The existing planningContext freezes these starting
hashes, controlled/initial/repair scope and verified reference identity. A reference
must still match at capture. Metadata-only repair reuses its original catalog.


Managed experiment mode is based on measured-parent qualification, not round
number. An immutable retained-best identity or the verified reference-start
selection must resolve through `selectMeasuredCandidateParent` to complete
correctness and all required settled paired profiles under the same frozen
semantic/oracle/spec/environment conditions. Runtime then matches its actual
captured patch and executable source hashes against that frozen DTO. Queue IDs
and backend IDs retain their separate exact owners. A declared parent with
unknown qualification or source drift fails before Provider dispatch; no initial
mode fallback hides that conflict. Historical records without a qualified parent
use existing `initial` reconstruction, or existing correctness `repair`, even in
later rounds. The catalog records `parent` qualification/reason and measured
identity when present; metadata repair reuses its original catalog unchanged.

This adds no adoption, restoration, clock, queue or performance verdict. Captured
source identity is not a full uncaptured-package reread or proof of semantic
single-factor isolation. Original prompt/admission source controls remain; a
plan's `parentSourceRunId` is checked structurally when the new parent is present.

## Agent-directed iteration

`startRun` accepts optional host-frozen `generationSnapshot`, passed to planning context unchanged. A verified exact selected historical parent uses `parent.kind=measured_branch`; the same complete measured-parent/source equality checks still apply. Pending/unmeasured candidates never satisfy that parent qualification.
