# Experience Routes

Thin transport for GET/POST /api/projects/:projectId/experiences and
GET/PATCH /api/projects/:projectId/experiences/:id. Optional GET version is a
number. PATCH uses expectedVersion for optimistic concurrency; archival uses
status=archived instead of deleting history. Routes decode identifiers, reuse
the bounded cached JSON reader, and forward application outcomes. No project,
experience verification, authorization or storage rules are implemented here.

POST /api/projects/:projectId/experiences/import-kernel-wiki is matched **before**
the generic experience ID matcher, so "import-kernel-wiki" is never treated as an
experience ID and the import never falls through to the collection POST. Only POST is
the import verb; GET/PATCH/DELETE on that path are not handled here. The body is read
with the existing bounded reader (default 1 MB): oversized snapshots fail explicitly
instead of the server disabling its request limit.

Verification: node tests/experience-api-service-test.mjs


## Unified knowledge routes (P2)

POST /api/projects/:projectId/experiences/import/preview, /import/apply, /annotations
and /probe precede generic id matching and forward the existing bounded JSON body.
Other verbs at those reserved paths are not handled. GET collection passes only
source/type/status/hardware query filters to the application. Existing import-kernel-wiki
and versioned CRUD remain supported. Transport adds no permission, selection, sharing,
evidence, state, Agent, test, queue or hardware rules; these remain application/domain
responsibilities. Probe creates no Mission or run and is read-only.


### Preview response round-trip

The existing HTTP JSON responder adds top-level __bridge to every response. On POST
import/apply only, the route removes exactly preview.__bridge before forwarding the
business preview to the API. It does not inspect or trust any decorator value and
does not accept auth, verification, evidence or access rights from it. Unknown body
fields and other preview fields remain intact for ordinary strict rejection. The
pure preview digest excludes HTTP decoration and its canonical binding is unchanged.
Other API methods, responses and the shared HTTP responder are not modified.
