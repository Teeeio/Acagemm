# Mission Goal Continuation

`createMissionContinuationService({loadState,persistState,executeCommand,journal,registry})`
exposes `create(missionId,{requestId,goal,expectedSemanticDigest,manifestDigest})`.
The request is closed: UUID request identity, bounded nonempty goal and exact
frozen source identities are required. Budget, test-spec, source bytes and other
overrides are refused. The result is the normal command result with
`result:{missionId,origin,started:false}`. Repeating the same request remains
idempotent after the child is selected; changing its body is a 409 conflict.

The command first checks a selected completed/published/stopped parent, or an
explicit generation-only frozen pending candidate. Active owners, unresolved
commands, drifted semantics and unfinished queue receipts block creation before
Workspace effects. It reads the verified retained-best source through
`readCurrentBestSourceReference`; generation-only without a retained best uses
its exact immutable pending bundle and original contract checks. Current mutable
Workspace files are never used as a substitute.

`mission-continuation.mjs` is the pure construction/application boundary. It
uses `missionState.createMission` to create a new paused Mission with a fresh
experiment/snapshot identity and the parent's configured budget value. The
parent's actual clocks, counters, evidence and source records stay unchanged.
When the frozen baseline source contains selected open-source provider metadata,
the child retains that declaration in its Materializer report. Legacy reports
are copied only when their retained run.py bytes equal the imported oracle.
No new library selection, model call or reference rewrite occurs during reuse.
`child.continuationOrigin` records schema `operator-studio.mission-continuation/v1`,
the request, parent Mission/experiment/semantic/manifest/candidate/run identities,
old and new goals, creation time and initial source kind. Trace and generation
origin retain this lineage. This is a new task, not a renewal of the old budget.

Goal admission reuses Mission intent checks plus rejects explicit requests to
replace the operator, semantics or frozen test/reference constraints. It does
not claim general natural-language semantic understanding. The executable
contract is copied unchanged; the new objective and acceptance-policy
`successTarget` follow the edited goal. Correctness cases/tolerances, benchmark
profiles and sampling, protected scenarios, no-regression setting and retry
limits remain unchanged. Absolute latency and relative-improvement targets cannot
be mixed in one request.

The independent reference is inherited as exact artifact bytes with its original
source provenance. It has `status:missing`, `evidence:null`, a completed
`artifact-import` materializer and an explicit inheritance declaration bound to
the child, parent manifest, source identity, oracle digest and new frozen
semantic/test contract. Old generation/confirmation receipts and measurement
results are not copied. `hasInheritedMissionReference` permits only this bound
artifact in the existing semantic-source admission; it does not grant measured
correctness, performance, upstream authority or publication. A child does not
enter the reference-generation path again.

The injected `createPendingAttemptWorkspace` port copies the verified bundle
files into a new isolated, raw-byte Git baseline and publishes atomically.
Journal `prepare/recover/validateApply` inspect that exact directory. Interrupted
publication/save replays one child; changed files remain intact and block apply.
The composition's optional `assertCreationAllowed` and `bindExperiment` ports
retain reviewed single-Mission deployment restrictions and controlled experiment
memory admission. Ordinary deployments add no new restriction.
The existing pending-attempt expiration policy is unchanged. Creation invokes
neither Agent nor hardware. The client may subsequently call the existing Run
entry with `startDraft:true`, which retains normal start and runtime gates.

Verification: `node tests/mission-continuation-test.mjs` exercises real local Git,
HTTP loopback, journal recovery and Run Service admission with CPU fixtures.
It does not establish model, GPU or optimization evidence.
