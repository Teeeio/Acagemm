# Agent candidate tools contract

## Agent-directed proposal mode

When the original planning context binds a Mission policy with
`kind:'agent-directed-v1'`, check/submit tool discovery uses
`operator-studio.agent-directed-candidate/v1`: exactly `schemaVersion`, `parent`,
`hypothesis` (1..1200 UTF-16 units) and `testReason` (1..800). `parent` is the
host-captured `{sourceRunId,patchDigest}`, or null only for an initial/repair start
without a measured parent. The Agent cannot supply a candidate/run identity,
declare a different parent, certify pending work or invent a measurement verdict.
The original context carries the cloned policy and generation-start feedback;
`read_context` returns only that frozen view.

The main Agent may directly call `submit_candidate`; `check_candidate` is optional.
Submission always captures fresh source, validates the proposal against its
original context, and checks the original deadline. Passing a previous check does
not authorize later source edits. Actual changed files produce the candidate file
list and change summary; the existing source observation and immutable/readback
receipt contract remain unchanged. Source-bound admission verifies measured-parent
lineage and exact changed bytes even when that parent's performance target was
not met. Parent eligibility is decided by the host, not by model prose.

The concise schema is accepted only with this explicit policy. Without it the
existing long plan rules below remain unchanged. The pure receipt verifier checks
integrity/scope for either schema; actual tool and final admission separately
enforce the policy and source contract. Neither schema grants tests, publication,
hardware access, cancellation/release authority or a new execution window.

`createAgentCandidateTools({context,captureSource,readSubmission,writeSubmission,requestAnalysis?,statusAnalysis?,now?})`
returns `{listTools(),call(name,args)}`. It uses only the injected ports and pure
candidate-generation APIs. It imports no provider, filesystem, runtime storage,
HTTP route, hardware adapter or queue implementation.

## Frozen context and identity

The host supplies finite plain JSON with exactly `schemaVersion`, `runId`,
`missionId`, `projectId`, `roundId`, `semanticDigest`, `contextDigest`,
`planningContext`, `deadlineAt`, `requiredFiles` and `sections`.
The schema is `operator-studio.agent-tools/v1`; sections are exactly `task`,
`evidence`, `experience`, `method`. `contextDigest` is SHA-256 of canonical JSON
without that field. The planning context is the existing digest-bound catalog
for the same Mission, Project, source run, round and semantic snapshot. Both
frozen planning v1 and current v2 are accepted with their original catalog hash.
No tool rebuilds or upgrades a frozen catalog: the existing plan validator applies
v1 bounded replacement or v2 exact numeric source-parameter rules as recorded.
Context
is cloned at creation and returned data cannot mutate it. No active-Mission lookup
or model-supplied identity selects another scope. Generic Missions retain null
Project, round and semantic bindings exactly as the existing planning contract;
run and Mission IDs and the context digest are required. A present semantic digest
must be a real SHA-256 digest, and null never matches a known identity.

`deadlineAt` is the original valid timestamp. Every mutating/source operation and the final write
boundary checks the injected host clock. There is no deadline or round reset.
The host is responsible for trusted immutable context, provider cancellation and
whole Agent/MCP process-group resource release.

## Tools and results

`listTools()` returns three ordinary JSON-Schema descriptors, plus `request_analysis`
only when both trusted analysis ports are injected. Every argument
object rejects unknown keys; existing plan and analysis-request validators remain
authoritative. Free-text hypotheses are not proven or semantically repaired.
The existing optional knowledge implementation.sourceRange is checked against
`observeWorkspaceDiff` from this same captured manifest and actual source files.
The check reports its host range summary separately from a controlled experiment.
This only associates the Agent's declared range with a real source change; it
does not establish semantic use, execution or gain. No source is copied into the
range metadata. Dirty/unknown original starts remain unproven. Repeated identical
failures should be diagnosed or end in the existing no-proposal format; neither
tool creates another attempt or changes the original deadline.

- `read_context({section})` returns `{section,binding,value}` for one frozen section.
- `check_candidate({iterationPlan,analysisRequest?})` returns
  `{passed,planning,patchDigest,sourceObservation,workspaceChange,candidate?}`. A rejected plan also
  has the existing typed `code` and bounded `detail`. `candidate` exists only on
  success. This is structural/reference validation, not Gate admission, correctness,
  performance, tool availability or a measurement verdict. It does not write candidate\n  content or a submission; the existing Git capture adapter may mark new files\n  with intent-to-add to obtain the complete Diff.
- `submit_candidate` takes the same input and returns
  `{accepted:true,idempotent,receipt}` after exclusive publication and bound readback.
  A plan failure throws its existing validator code. Other failures throw `Error`
  with stable `code`, `details` and `retryable:false`. They are not business verdicts.

Analysis requests reuse `normalizeAnalysisRequest`: only `tracer`/`profiler`,
a nonempty reason up to 600 UTF-16 units and existing optional metric names.
They propose future diagnostics and cannot execute commands or change timeouts.
Caller-supplied titles, candidate IDs, status, files or management/Gate fields
are rejected. Candidate metadata is generated deterministically from the plan
and the actual changed-file set.

## Independent analysis port

`request_analysis` has exactly two argument forms:
`{sourceTaskId,tools,reason,metrics?}` submits diagnostics for an existing frozen
candidate; `{taskId}` reads one analysis task. Mixing forms, extra management
fields, commands, URLs, paths, deadlines or candidate plans is rejected.
Requests reuse `normalizeAnalysisRequest`. The host appends frozen run/Mission/
Project/round/semantic/context/deadline identity before calling the injected
`requestAnalysis` or `statusAnalysis` port. Model arguments cannot override it.
The application revalidates immutable candidate and task ownership. The original
queue ID is distinct from the backend task ID.

Submitting checks the unchanged original deadline and never captures or edits the
mutable Workspace, creates a candidate receipt or requires `iterationPlan`.
Status is a read-only port and remains readable after that deadline; it cannot
renew a clock, submit, advance or execute work. A returned task/result remains
analysis-only and does not settle a Gate or add benchmark evidence. The backend
runs it through the same serial queue. Unknown outcomes are not automatically
retried. Neither analysis port creates a scheduler, Agent or listening service.

## Controlled source port

`captureSource()` returns `{manifest,sourceFiles}`. The host adapter must capture
one stable controlled Workspace snapshot without following unsafe links or
running candidate code. `manifest` supplies real `digest`, `dirty`, `diff`,
`changedFiles`; its digest must equal SHA-256 of the exact Diff. `sourceFiles`
contains UTF-8 text for exactly changed files union host `requiredFiles` (the
existing candidate content-file requirement). Both the source map and file sets
are bounded to 32 safe, unique portable relative paths and 1 MiB total UTF-8.
Missing/deleted/unreadable content, collisions, `.git`, commas and boundary escapes
are rejected. `candidate.files` contains only sorted changed paths; observation
covers the complete source map, including unchanged required entry files.

`observeCandidateSource` supplies existing source and lexical-feature digests.
These remain syntactic observations and source excerpts, not behavior or measured
launch-resource evidence. Source limits do not grant editable-file permission;
the host retains that existing Workspace/permission policy.

`check_candidate.workspaceChange` exposes the captured Diff relative to Workspace
Git HEAD, its exact patch digest, changed files, original character count and a
maximum 6000-character excerpt with explicit truncation. It is a text observation,
not proof that a free-text plan accurately describes the change. Prior-attempt
plan references do not prove inherited source or current-best identity; absent
parent evidence is explicit. When the frozen evidence section supplies a valid
starting patch digest, `startingPatch` reports same/different patch digest,
without claiming a parent-relative Diff, source inheritance or semantic novelty.
This advisory field is not added to the submission
receipt, does not change admission, and never runs candidate code.

## Submission sidecar and verification

`readSubmission()` returns null when absent, or the actual stored receipt JSON.
`writeSubmission(receipt)` must atomically publish exclusively, never overwrite.
Calls competing within one factory serialize only that sidecar operation; this
is not a second Mission scheduler or test queue. There is no automatic write retry.
A valid existing receipt is returned unchanged for the same source, plan and
analysis request. Different bytes or metadata are rejected; corrupt or foreign
receipts are preserved and rejected. A port success without a matching stored
receipt is not confirmed success.

The receipt schema is `operator-studio.agent-candidate-submission/v1` with exactly
`binding`, `candidate`, `sourceObservation`, `patchDigest`, `submittedAt`,
`receiptDigest` and `schemaVersion`. Binding carries all six run/context IDs.
Candidate contains `files,title,hypothesis,change,iterationPlan,analysisRequest?`.
`receiptDigest` hashes canonical JSON without itself.

`verifyAgentCandidateSubmission({submission,expected})` is pure and returns boolean.
Expected fields are `runId,missionId,projectId,roundId,semanticDigest,contextDigest,
deadlineAt`. It checks exact scope, schema, receipt integrity, canonical candidate
metadata, plan shape, source-observation internal digests/file bindings/limits and
submission timestamp within the original deadline. It cannot authenticate a writer,
reconstruct absent source bytes or re-resolve facts without the frozen catalog.
Host protection of the sidecar/context and later exact source-byte re-read are
required. It is not a cryptographic signature or Gate verdict.

After the Agent exits and all resources release, the host must compare final
Workspace `patchDigest` and `sourceSetDigest`, then reuse original candidate
admission/freeze/application/test guards. A final assistant reply cannot replace
a valid tool submission. Tool registration never applies a patch, starts a test,
changes budgets, creates a Runtime entity or bypasses release/queue guards.

## Verification

`node tests/agent-candidate-tools-test.mjs` covers source plus unchanged-entry
binding, historical malformed plans, exact fact/history checks, strict proposals,
context tampering, one effective/idempotent submission, conflicts/concurrency,
readback failure, original-deadline boundaries and pure-verifier negative cases.


Candidate check/submit analysisRequest accepts optional profiler-only
role=candidate|paired; absence remains absent in receipts and retains the original
paired interpretation. Its discovery schema is separate from request_analysis,
whose independent submission/status contract remains unchanged. Missing metrics
does not reject a candidate submission: the existing diagnostic policy may skip
optional profiler after admission while preserving full formal testing.
