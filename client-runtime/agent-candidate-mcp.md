# Candidate tool transport

This is a per-Agent stdio adapter, not a product service or test backend.
Its base surface exposes three application operations: read_context, check_candidate and
submit_candidate. Context is the existing frozen planning/experience/feedback
selection; no new experience store or Mission entity is introduced.

The host pins the context digest, run/Mission/round identity, original deadline
and method digest before CLI startup. MCP configuration and the submission
sidecar live in the existing private per-run CLI directory, outside the writable
Mission Workspace. Only the host-selected stdio command and the declared tool names are
enabled. No arbitrary path, shell, URL, GPU or queue operation is exposed.

Source capture reuses Workspace admission's Git view (including intent-to-add
for new files), reads bounded UTF-8 source, rejects escaped paths and detects
source changes. Submission records a proposal and exact source identity;
it is not a test, a Gate verdict or permission to modify production state.
A repeated identical submission is idempotent; replacement is refused.

After Agent/process-tree release, the normal Runtime admission rechecks the
submission against its trusted context and actual Workspace bytes. The
existing application pipeline then freezes/applies/tests through its one
shared queue. Final prose cannot replace an accepted tool handoff. Invalid
sidecars and post-submission edits fail closed.

The transport adds no npm dependency or listening port. It exits with stdin
closure and is owned by the existing Agent process supervisor. Provider Skill commands remain disabled; the small product method is explicitly
available through read_context and is audited by content digest.

The MCP wire response is a compact view of the application result. A check returns
passed/code/detail, patchDigest/sourceSetDigest and planning status/errors. A
submission returns accepted/idempotent with receipt binding, digests and timestamp.
It does not echo the plan, source excerpts or resolved fact catalog. Full evidence
remains in the same host sidecar and is consumed only by host admission.

When the original check observation owns knowledgeUse, planning also returns at
most seven entries containing only knowledge id/version, original stage, file,
sourceEditMapped, parameterIdentity, causalIsolation and reason. A present
sourceApplication retains only the host-derived file/range/digest/change-count
summary and its explicit semantic/branch/causal limitation, never the source text.
It means that the range associated by the Agent changed, not that the method was
semantically adopted or executed. Existing sourceEdit
is summarized by authority and optional original mode; existing controlledExperiment
is summarized by authority only. These are bounded projections of the host's
original observation, not inferred application, correctness or measured effect.
The check never promotes stage to applied. Legacy observations without knowledgeUse
gain no invented empty list or unknown-use record. Submission receipts are unchanged.

## Optional independent analysis

`prepareAgentCandidateMcp({directory,workspace,context,analysisEndpoint?})` adds
`request_analysis` only when the host supplies the existing product API endpoint.
The URL must be HTTP on literal loopback (`127.0.0.1` or `[::1]`) with exact path
`/api/operator-tests/analysis`, without credentials, query or fragment. It is
stored in the protected envelope under the pinned input digest, never accepted
as a tool argument. Legacy callers without it retain exactly three tools.

Submission POSTs `{binding,sourceTaskId,tools,reason,metrics?}` to that fixed URL;
read-only status POSTs `{binding,taskId}` to its `/status` path. Binding is rebuilt
from frozen context, not model input. Redirects are refused, total I/O is bounded
to 5 seconds and request/response bodies to 256 KiB. HTTP application errors keep
their code. A transport timeout reports unknown outcome and never retries.

The adapter validates returned analysis purpose, Mission, source/task identity and
requester. New submissions require exact requester binding. Reads may return an
older requester from the same Mission/Project/semantic scope, preserving that old
identity explicitly. Results require `analysisOnly:true`, `publishable:false`
and empty benchmark rows; no arbitrary performance score becomes a Gate result.
The response is the application's compact task/diagnostic DTO. Source capture,
submission sidecar and benchmark behavior remain untouched by this operation.

CPU verification includes actual stdio-to-loopback HTTP requests, no Workspace
change or candidate submission, expired read-only status, argument and response
scope conflicts, endpoint rejection, byte bounds, preserved HTTP failures and
unknown timeout with exactly one request. It performs no external model/GPU call.
