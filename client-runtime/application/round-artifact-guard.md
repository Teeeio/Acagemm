# Round Artifact Guard Contract

Ensures strict-zero-source Missions have a Materializer-produced `baseline.run.py` before an Iteration Agent starts. Non-strict Missions pass through. Missing artifacts raise `ITERATION_BASELINE_ARTIFACT_MISSING` with HTTP status 409. The strict artifact check is pure and does not access persistence or HTTP; optional initial-generation verification uses injected read-only ports.

## Initial CPU generation provenance

The factory optionally takes `readBaselineTask(taskId)`,
`inspectPackageSource(packageDigest)`, `initialGenerationBinding` containing the
composition-selected `{environmentId,target,adapter}`, and an injected `nowMs`.
Both read ports must be CPU/file-only. The existing package store's `inspectSource`
validates immutable manifest/layers/blobs/spec; `verifyAdmission`, environment
resolution and preparation must not be used here.

`canStartInitialGeneration(state)` is synchronous scheduling eligibility, never
execution authority. It requires wired ports and the exported pure
`isInitialBaselineGenerationState(state)`: an armed, unpaused baseline-first
iterate Mission before its first Agent/candidate, with no pending resources,
validation, test or injection. Missing ports return false.

`assertCpuGenerationReady({state,mission})` keeps collected-round compatibility.
For an initial round it checks original active Mission/round limits, raw completed
and explicitly released baseline queue ownership/run/workspace, current frozen
semantic/test-spec/oracle bytes, immutable package entrypoints and the selected
backend identity. It compares the complete reconstructed `buildBaselineEvidence`
projection with the recorded evidence. The raw result may omit semanticBinding,
as the current producer adds the payload binding only during projection; a
present raw binding must match. Measurement task identity is the backend
`remoteTaskId`, never the public queue ID. Nullable display packageId is not
identity. The workspace's initial candidate seed need not equal the oracle.

It reads the public pure `evaluateAcceptGate` rules `correctness.complete`,
`benchmark.profiles_complete`, `evidence.candidate_binding`, `evidence.complete`,
`semantic.snapshot_binding`, `baseline.current_reference`,
`performance.comparable`, `performance.settled`, and `decision.execution.kind`.
These established rule results check historical baseline core evidence; the
whole Gate need not pass a performance target against itself. The temporary view
has no current best or applied candidate. It saves no Gate/decision, counter,
clock, environment cache or ready token. History is generation context only,
never current device qualification or authority to prepare/submit a test.

The guard checks the existing `detectLoopGuard` at entry and immediately after
each awaited read. A newly active guard raises the in-process
`INITIAL_GENERATION_LOOP_GUARD` with its unchanged reason; it is not an identity
failure. Runtime Advance rechecks the current guard and enters its existing
release/termination path, without renewing clocks or launching a Provider.
An inconsistent injected guard/clock propagates rather than becoming a binding
verdict. The guard also rechecks state/source after reads. Identity rejections raise `INITIAL_GENERATION_BASELINE_MISMATCH` (409); existing semantic
and package validation errors keep their codes. Only errors observed by this
in-process guard satisfy `isCpuGenerationAdmissionFailure(error)`. Unknown I/O
errors propagate. No retry renews a budget. Runtime Advance pauses bound
rejections; missing ports retain the ordinary legacy path.

Verification: `tests/round-artifact-guard-test.mjs` replays retained raw R4 H03/H04
baselines and the real baseline projection producer, then mutates owner/run,
source/spec/environment, correctness/profile, release and clock identities.
The archive lacks original store blobs: the test inspection port returns the
archived manifest and the digest-checked raw payload testSpec. It does not claim
to revalidate absent remote files or execute hardware.
