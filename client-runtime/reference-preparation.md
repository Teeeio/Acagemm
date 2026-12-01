# Reference Preparation Contract

Explicit `sourcePolicy.referencePreparation='agent-semantic-v1'` selects preparation
from a complete frozen Mission semantic/test contract. It applies only to ordinary
active, paused, unstarted Missions with no declared upstream reference or oracle.
It never interprets a name alone as complete semantics or supplies test defaults.

`assertReferencePreparationRequest` validates the exact prepare body
`{requestId,expectedSemanticDigest,expectedSnapshotVersion,expectedTestSpecDigest,
continueOnReady?}`. The optional continuation flag must be boolean, defaults to
false, and is retained in the host binding only when true. Reusing the same
request with a different continuation intent is a conflict.
`assertReferencePreparationAdmission(state,mission,body,{repeat})` checks original
contracts, source choice and retained attempts. Application callers also use the
shared fresh-draft, released-resource and retirement assertions. Exact repeated
requests may observe their existing run; new attempts require a failed, explicitly
released result and a new request identity.

`buildReferencePreparationSource` labels the source `agent-semantic`, embeds the
complete original frozen snapshot and testSpec plus the host preparation binding,
and retains generated repository/commit/path provenance. It claims no upstream
authority. Preparation metadata lives under `baseline.materializer.preparation`
so ordinary baseline normalization preserves it.

New host bindings include `performanceBaselinePolicy='open-source-first-v2'`
and `performanceBaselineSelection`. The injected `readBaselineEnvironment`
metadata port is read once before recording a new intent; replay uses only the
retained selection. Target backend and complete frozen formula/tensor semantics
narrow available providers. Specialized FlashAttention/Liger/FlashInfer or
TorchNPU implementations precede the matching target PyTorch framework.
Missing installed packages are excluded; unknown remote inventory remains
explicitly unknown and never uses the local machine as evidence.

The Materializer supplies independent `reference()` and argument/output adapters.
It copies the selected canonical import/version check and performance exports:
`run()` and `benchmark_reference()` call the same `_baseline_performance()`.
NVIDIA/MACA time `run`; Ascend times `benchmark_reference`. All argument/layout
adaptation is inside that measured call. The independent oracle stays outside
scored timing. Required package-version drift fails instead of silently changing
implementations. The source report includes providerId, library, entrypoint,
repository, revision/version, implementationLanguage, reason and optional
`skippedProviders`; earlier candidates cannot be bypassed without a reason.
Admission allows only selected import roots, importlib and the existing standard
reference dependencies. No package is installed automatically.
An absent top-level `performanceBaseline` may be reconstructed from the first
original frozen provider only when its fixed version is known and exactly one
complete canonical block matches the original source. This retains source bytes
and records `performanceBaselineRecovery`; it does not accept an explicit invalid
declaration, invent a target version or bypass skipped-provider reasons.

The exact provider metadata is retained in baseline source for immutable package
export and associated goal continuation. Existing correctness and timing Gates
decide execution; static admission and installed-package metadata prove neither
semantic equivalence, target availability nor speed. `semantic-reference`
fallback requires explicit mismatch reasons and displays as a naive comparator.

Old v1 bindings and bindings without a policy, explicit user references, fixed Profiles and
inherited frozen files retain their original identity and behavior. They are
never upgraded or replaced by reading a snapshot or continuing a Mission.

`validateReferencePreparationResult({state,mission,materializer,runPy,report})`
rechecks the run, isolated workspace, original snapshot/version and specification.
The independent source is bounded to 200000 UTF-8 bytes, must contain all five
baseline/test functions, and must pass the bounded selected-import validator.
The actual Agent report must explicitly contain the same testSpec, an empty
`unsupported` array and a string-array `assumptions`; missing facts never inherit
a successful fallback report. Success is structural preparation, not execution.

`buildConfirmedPreparedReference(state,mission,body,{now})` is pure and returns
`{state,snapshot,baseline,confirmation}` for the exact confirmation body
`{expectedRunId,expectedRunPyDigest,expectedSemanticDigest,expectedSnapshotVersion}`.
It requires complete released artifacts and creates a new snapshot version under
the same snapshotId. Only oracle/baseline digests change; original semantics,
testSpec, createdAt and the previous snapshot are retained. Pause and both clocks
remain unchanged. Baseline status stays missing and evidence stays null.

`hasConfirmedPreparedReference(mission,source)` recomputes the retained host
binding receipt, actual independent bytes and original/new snapshots. The
receipt remains named confirmation for compatibility; normal Run admission now
creates it after automatic structural/report/frozen-identity validation, without
a mandatory human review stop. This check does not prove mathematical equivalence;
the existing correctness and performance gates still apply. It provides only the
narrow source-admission exception for a validated semantic preparation.
Declared upstream references and oracle files cannot be
replaced. Subsequent generation/test/publication retain their normal admission.

This module performs no filesystem, provider, queue, device or persistence work.
`assertReferenceRevalidationRequest` accepts the exact original run/semantic
version/testSpec identity. `assertReferenceRevalidationAdmission` restricts
revalidation to the original released, unconfirmed, fresh paused draft and
checks both source and workspace bindings. `REFERENCE_REVALIDATION_ERROR_CODES`
is the shared closed set of recheckable validation failures; execution retries
are excluded. Report `unsupported` must be an empty array for admission; an
object produces a specific field/type error without discarding its disclosures.
`node tests/reference-preparation-test.mjs` checks CPU domain/application fixtures;
those fixtures grant no actual model or hardware acceptance.
