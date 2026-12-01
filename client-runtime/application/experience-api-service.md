# Experience API Service

Wraps the versioned Experience service for the local Production API. Requires
read-only loadState and experiences.read/create/update ports. list/get/create/update
take a project ID from the route and return statusCode/payload. The project must
exist in the current Runtime's Project catalog; each read is limited to that
project, regardless of caller-provided sharing flags. This is a single-user local
API, not multi-tenant authentication.

Create accepts human guidance only. Update requires expectedVersion and preserves
immutable history. The body cannot assign projectId, allowedProjectIds, evidence,
verification, source, kind or selectionMetadata: the provenance metadata has exactly
one entry point, the explicit import API below, so the generic CRUD surface stays
closed. There is no public execution-observation write API.

Only read/create/update are required ports, so an existing read/create/update-only
composition keeps working; an absent import port fails at the import call, not at
construction.
Missing projects produce EXPERIENCE_PROJECT_NOT_FOUND (404); domain/storage/version
errors propagate unchanged. No Runtime mutation, Agent execution, queue execution
or publication occurs. Only the injected Experience repository is written.

`importKernelWiki(projectId,body)` is the only entry for KernelWiki snapshots. It
resolves the owning Project first (same EXPERIENCE_PROJECT_NOT_FOUND rule), accepts
only `{snapshot,author}` — any other key is EXPERIENCE_INVALID — and returns
`{statusCode:200,payload}` with the domain import result. It never writes on GET and
adds no second storage transaction; the bounded request reader is retained, so callers
import bounded snapshots rather than raising the server body limit.

Verification: node tests/experience-api-service-test.mjs


## Unified knowledge API (P2)

Optional constructor resolveAccess({state,project}) is a trusted host port returning
only {allowedProjectIds}: at most 100 canonical IDs in the current Project catalog.
It cannot replace the route project. Without it, access stays in the owning project.
The body cannot inject this port, allowlist or sharing review. This is controlled
local configuration, not tenant authentication.

previewImport(projectId,{material,author}), applyImport(projectId,{material,preview,author}),
annotate(projectId,manualInput) and probe(projectId,{query}) return 200 with payload.
Only read/create/update ports remain construction requirements; new ports are required
when called. Exact import body keys reject extras. Ordinary bodies cannot assign
projectId, allowedProjectIds, evidence, verification, source, kind, selectionMetadata,
verified or effect. Create/update reject feedback; annotate requires feedback.type=manual.
Guidance knowledgeMetadata is permitted and stays P1-controlled unverified advice.

Probe stamps route project and trusted allowlist. Caller project/access fields fail.
Bounded missionId/roundId labels are permitted, default knowledge-probe/probe; they
are labels and do not assert a real Mission. Probe only calls retrieveWithSelection,
without model, hardware, network, queue or advancement work. Selector owns policy.

list(projectId,filters?) supports exact source/type/status/hardware filters after the
authorized read. Source matches record source, metadata provenance sourceType or
retained Wiki source; type matches metadata type or kind; hardware uses explicit
knowledge applicability or legacy scope. No filters retain the original list shape.
History remains get(id,{version}). Shared writes require the separate service reviewer.


Optional trusted `resolveProbeQuery({projectId,query})` prepares an existing Mission
query from read-only bound product state. Returned project/Mission/round identities
must agree with the request. Route access always overwrites any returned allowlist;
request bodies never acquire the port. Omission retains explicit-query behavior.
It must not persist a round context, create a Mission, allocate budgets or probe a
device. The composition root reuses Round Experience's pure buildQuery projection.
An explicit resolveAccess allowlist is used exactly (own-project access is already
inherent in the domain); the historical no-port default keeps its old own-project
entry. This preserves the100-source bound without silently adding a101st entry.
