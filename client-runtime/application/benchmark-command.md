# createBenchmarkCommands

An agent-directed candidate evidence view may carry `baselineQualification`
referencing its Mission's earlier complete, released independent baseline.
The original baseline run/task must match the evidence. After trusted package
preparation, the actual environment must match that qualification; missing or
changed environment raises `BASELINE_QUALIFICATION_ENVIRONMENT_CHANGED` before
queue submission. The journal retains the reference in `comparisonBaseline`.
No own-baseline task is fabricated. Legacy candidates keep their own-baseline
requirement, and the full candidate matrix, paired reference, Gate and original
deadlines remain unchanged.

For a frozen pending candidate, a host preparation rejection is checked against
Mission/Workspace/candidate/source/oracle/spec/semantic identity and original
deadline/release. Its `preparationRejection` journal intent returns
`{preparationRejected:true,preparationId,manifestDigest}` and sets
`pendingTest.status=preparation_rejected` with `preparationDiagnostic`. No queue
submission, candidate benchmark or Gate is created. Intent/prepared recovery
replays this payload rather than rerunning preparation. Baseline failures retain
the existing blocking behavior; body diagnostics are never accepted.

Explicit `diagnosticComparison` is resolved by injected `readDiagnosticComparison` before preparation, only for real MetaX candidate submissions. Baselines and frozen pending submissions reject it. The original journaled request freezes `diagnosticsPlan.reproducibility` with mode `candidate-interleaved/v1`, order `ABBA-BAAB`, and the existing 45-second observer limit inside the original 180-second diagnostic/task clocks. Independent Oracle and graded correctness/benchmark/Gate inputs stay unchanged. This explicit observation adds no tracer/profiler replay; its instrumented device-activity phase shares the observer limit. Preparation must preserve the complete plan. The selector enters the idempotency key; recovery uses its recorded request without rereading source or renewing time. Observation cannot produce adoption or graded evidence.

The `project-import` reference source uses this same command and serial queue.
Its host-only `sourceIdentity.sourceReceipt` binds the original registered
Project import and complete declared source closure. Candidate `sourceRunId`
stays null; no generation or historical result is fabricated. Independent oracle,
original deadline, complete matrix, package admission and Gate are unchanged.
The receipt is frozen before submission, rechecked on replay, and never accepted
from or dispatched to a worker.

C500 requests include a frozen on-demand diagnosticsPlan, selected from committed same-Mission round facts and a normalized current candidate analysisRequest. Baseline flags are off; candidate flags follow the plan. Intent replay preserves the exact original plan. See ../diagnostic-policy.md.


Application command handlers for `start-benchmark`.

Fresh admitted `reference-reuse` submissions additionally freeze optional
`benchmark.sourceIdentity={executionManifest,executionAdmission,sourceManifest}`.
The execution members come only from the trusted package preparer; the last contains the already
verified bundle's entrypoint, exact file descriptors and baselineDigest. Request
run.py, Oracle and every implementation file must still equal that verified
closure after preparation. Request run/purpose/Mission/null-source identity and
the complete matrix are unchanged from before preparation. The public expected-binding builder checks the
manifest hash, candidate/Mission/Workspace, semantic/spec, environment/admission
and complete mapped source closure before this proof can be recorded. It
recomputes the original admission ID from its frozen receipt and compares its
manifest/environment/acceptance/prepared-artifact identities. Issued/expiry
times retain their original identity and ordering; completed records are never
requalified against the current time.
The existing sourceOrigin and existing candidate source metadata are frozen with
the same journaled Benchmark. Host manifest/proof fields are removed from the
worker request. Neither body nor result can supply them. Missing historical proof
is never reconstructed during replay; old records keep their prior qualification.

For `sourceOrigin.from:'frozen-candidate'` only, the host proof additionally
retains `sourceIdentity.sourceReceipt` copied from the validated frozen-source
document. This is the original terminal/released task summary, with its request
digest and exact source identities. It is lineage and release evidence, not a
prior correctness, Gate or performance verdict. The current-best proof keeps
its original three members. This receipt is never dispatched to the worker or
accepted from the request body/result; both branches use the new target's own
baseline, package admission, original deadline and shared queue.

New semantic task bindings hash the actual independent oracle/performance-baseline
bytes selected after immutable source preparation. They never hash the candidate
as its own reference. A declared frozen reference mismatch fails before queue
submission. Recovery uses the recorded request, including these hashes; older
recorded intents remain unchanged. This content identity grants neither upstream
source authority nor publication eligibility.

An internal `pendingManifestDigest` comes only from the explicit pending-candidate
service/pipeline. The injected `readPendingCandidate` port supplies immutable bytes;
[pending-test-contract](../pending-test-contract.md) supplies admission and inputs.
Request overrides cannot replace the frozen matrix, sources or oracle. Apply stores
`pendingTest` separately from the immutable DTO and keeps generation paused.
For candidate-purpose explicit submissions, the existing journal payload also
retains the verified `frozen.pending` as `automaticFrozenCandidate`. Apply/recovery
preserve that exact reference on Benchmark for the unchanged strict history and
measured-parent readers. Baseline submissions gain no optimization reference.
The field carries immutable source identity, not automatic iteration origin;
diagnostic admission still uses its original internal automatic-round check.
Historical missing fields and failed continuation journals are not backfilled.

## Public API

The factory receives injected domain functions and effect ports and returns a command registry fragment. Dependencies: `addAuditEvent`, `appendRuntimeEvent`, `baselineMatchesMatrix`, `createSemanticTaskBinding`, `hashKey`, `isFixedOperatorMission`, `localC500Config`, `missionShapeKeyFor`, `normalizeBaselineKind`, `operatorTestQueue`, `timeoutSeconds`, `readMissionRunPy`, `resolveBaselineRunPlan`, `now`. The clock is optional.

The fragment implements the [command journal protocol](../command-journal.md). External mutations in prepare pass through runEffect; apply changes only the supplied state. HTTP, persisted Mission state access and queue scheduling remain outside this module. Fixed Profile, evidence binding, Baseline oracle, retry limits and Gate requirements retain their existing semantics.

## Recovery contract

`plan` allocates a stable run ID from the journal effect ID. `prepare` freezes the
complete queue request and state-application payload through `recordIntent` before
submission. The request includes Candidate digest, independent oracle, matrix and
implementation files. Recovery uses `findByRequestId` with the expected frozen request.
For candidate tests, `payload.comparisonBaseline` freezes the selected baseline
run ID, kind and source before submission. Apply/replay preserve this identity even
if current baseline changes. It is reporting provenance, not new queue admission
or Gate policy; legacy commands without it report comparison provenance unknown.
A missing task permits submission of that same request; an existing task reconstructs
the result without re-reading the workspace. Queue lookup errors do not prove absence.
Both frozen and ordinary submissions declare `mission-runtime` journal scope.
The journal's frozen Mission and state version select the owning runtime view;
merge preserves UI selection. Missing owners/ports, changed versions and unknown
effects retain the existing recovery barriers. Scope is factory-owned, not request
input; legacy active-Mission entries keep their original guard. Frozen submissions'
idempotency predicate also checks exact task/run IDs. An expired frozen request is recorded by the queue
as terminal without starting the backend; recovery never renews its deadline.

## Verification

`node tests/multi-mission-command-recovery-test.mjs` checks ordinary inactive-owner
prepared-save failure and lost queue acknowledgement with the real journal/queue.
Recovery retains original sources, matrix, deadlines and task identity without
selecting the owner or dispatching hardware.

`npm run test:workflow-commands`, `npm run test:command-recovery`, `npm run test:journal`, and the release gates.

Mission/operator Profile identity is preserved in both Baseline and Candidate
requests. Baseline also receives an explicit frozen oracleRunPy copy; Candidate
continues to use the stored Baseline oracle. CPU diagnostics default disabled and
liveHardware uses the actual backend capability (CPU cannot become live evidence).

## Automatic immutable source preparation

Optional port `freezeCandidateSource({state,mission,candidate})` prepares a content-addressed source bundle. Ordinary candidate tests require confirmed Agent/resource release, freeze the original candidate and use the same immutable test inputs as explicit pending submissions. The request and application payload retain `automaticFrozenCandidate`; recovery never reads the current workspace. This non-executable immutable preparation (like execution-package preparation) precedes `recordIntent`; only queue submission enters `runEffect` after the complete intent has been recorded. Starting an effect earlier makes the journal intent immutable and prevents durable request preparation.


Before package preparation, the command binds `request.deadline` to the earliest
execution limit, frozen pending-input deadline, remaining original Mission budget
and active round deadline. Invalid or expired clocks prevent preparation. Package
assembly, reconciliation, build/load and queue execution keep that same absolute
execution deadline; this does not alter profiles, retries or correctness rules.

Before a newly prepared request records its submission intent, and again after
that persistence but before its first queue effect, the command rechecks the
original absolute request deadline. Invalid/expired time rejects with
`BENCHMARK_SUBMISSION_DEADLINE_EXCEEDED` (409, non-retryable), including candidate,
source, deadline and observation identity and `measured:false`. It neither starts
the queue nor changes the candidate, matrix or original clocks. The journal marks
a known pre-effect failure through its existing prepare protocol.

An already recorded `intent.request` continues through the unchanged recovery
branch: it may have an unknown prior effect and must use the queue's idempotent
lookup/expiry handling with the exact old bytes. No recovery request is renewed.
No universal minimum runtime/reserve or completion estimate is introduced; a
still-live short allowance remains admissible and may expire under the original
queue/runner clock. This guard only rejects known expired first submissions.
Regression: `tests/accelerator-integration-test.mjs`.

New ordinary automatic submissions receive the internal
`deps.automaticIteration` origin from Autopilot Validation. The HTTP body cannot
provide it. Optional final-round diagnostics are omitted only when the current
validated candidate/source/patch, immutable automatic candidate, Agent round and
original tracked active clock all agree, and the shared
`fixedIterationRoundsComplete` rule projects completion after this correct
evidence round. Both the original clock status and its validated inspection must
be active. Missing origin/binding or an unknown horizon preserves scheduling.
Explicit pending tests, generate-only Missions and independent analysis are not
classified as automatic final rounds. No formal matrix, ABBA, budget or Gate is
changed. The existing `intent.request` fast replay returns before inspecting
current origin, counters or policy, preserving old tool flags and deadlines.

## Source/reference reuse

A host-admitted reference candidate uses `verifySourceReuse` and immutable source
bytes with its independent oracle. It reuses package preparation, full matrix,
formal measurement, original deadline and the one shared queue. It does not
freeze a fictitious new Agent candidate or allocate an iteration round.
Both this source-reuse branch and ordinary automatic freezing exclude explicit
frozen oracle roles using the shared `sourceFilesForRole` projection, including
top-level Mission source declarations. Other dependencies remain in the package;
no filename exception or relaxed cross-layer collision check is introduced.
Source/Workspace are rechecked before intent persistence and before the first
queue effect. The journal payload stores host `sourceOrigin` and
`sourceReuseSubmission={requestDigest,targetClock}`; projection retains the origin
in Benchmark while Agent remains idle with no run ID and the Mission stays paused.

Recovery first finds the exact original request through `findByRequestId`.
An expired source-reuse request can only project a matching terminal, released
original task after the candidate-command verifier proves all bindings. A
missing task or recorded-request re-submit remains subject to the original live
deadline. Other generation/pending/replay rules remain unchanged. Unknown effects
never authorize another submission or a renewed clock.

## Agent-directed iteration

With `mission.iterationPolicy.kind=agent-directed-v1`, the existing handler is wrapped by `wrapCandidateCommand`: all prepare/recover/validate/apply phases operate on the exact manifest candidate view. Request IDs, frozen bytes, serial queue and journal keys are unchanged. Only candidate-owned evidence is merged; test submission cannot mark a newer Agent complete or pause its Workspace.
