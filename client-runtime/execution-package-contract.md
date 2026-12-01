# Execution package domain contract

This module contains pure, language-neutral rules and canonical JSON encoding.
It neither reads files nor imports concrete queues, compilers, or runtimes.
It is also the canonical owner of the pure `contentDigest(bytes)` helper
(`sha256:` + SHA-256 hex over the given bytes); it needs only `node:crypto` and
performs no I/O. Application and persistence modules that need content identity
import this function here rather than through the package store.

`sourceFilesForRole(mission, role, candidate?)` projects explicitly declared role
records from already-verified frozen `mission.sourceFiles`,
`mission.sourcePolicy.sourceFiles`, `mission.implementation.sourceFiles`, and
`candidate.sourceFiles`, matching the source store's accepted declaration locations.
String-only declarations have no inferred role. This helper does not validate
paths or bundles, infer filenames, read sources, or grant execution admission.
Frozen test assembly, source reuse and reference-evidence mapping share it so
independent oracle files stay out of implementation layers consistently.

A v1 manifest identifies candidate, offline dependency and independent acceptance
layers by content digest. Each regular file has a portable relative path, byte
size and digest. Symlinks, traversal, Windows device/ADS paths and case collisions
are forbidden. Entrypoints are adapter-specific paths, not a universal run.py.

The environment is a locked registry identity; it is not permission to read an
ambient developer virtualenv. A target and explicit build settings are mandatory.
Candidate/Mission/Workspace binding is distinct from package and acceptance
digests. Acceptance specs and semantic identity are frozen independently.

validateExecutionManifest checks structure and invariants, not file contents.
Only a trusted package adapter may issue an admission after content checks and
target prepare/build/load. assertAdmissionBinding checks a trusted admission
against the complete submission and its finite deadline. A caller-supplied
validated boolean is not an admission. Runtime revalidation remains mandatory.
When a manifest explicitly binds `build.implementationLanguage`, the submitted
`request.build` must exactly match the trusted admission's build settings.
Historical manifests without this field retain their original request shape.

Python/CPU is the first planned adapter. Other language adapters obey these same
envelope rules. CPU evidence is not GPU publication authority.

Verification: node tests/execution-package-contract-test.mjs

Independent `purpose: analysis` admissions retain the same package, candidate,
acceptance, environment, prepared artifact and original request-deadline checks.
They require `analysisOnly:true`, exactly `checks:['diagnostics']` and an
`analysisSource` containing the original queue/backend IDs and measured candidate
source digest. This purpose produces no graded evidence. Baseline/candidate
requests still require the full correctness-before-benchmark checks unchanged.

`mode: released-reference/v1` is a distinct diagnostic scope. Its analysisSource
has exactly the preceding three fields plus `sourcePurpose: baseline` and the
canonical complete `sourceResultDigest`. Its protected admission binds one
source Task snapshot, original admission, fixed request ID, request digest,
prepared artifact, and a nonrenewable absolute deadline of at most 180 seconds.
It cannot authorize baseline/candidate tests or ordinary candidate analysis.
The original environment remains the manifest identity; a separately protected
diagnostic environment records the current observer. Ordinary expiry and
environment checks are unchanged. `referenceAnalysisRequestDigest` omits only
the minted admission ID, deadline and timeout, which the scope binds separately.
