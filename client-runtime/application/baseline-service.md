# Baseline Service Contract

## Purpose

Coordinates the command that expands an authoritative Baseline source into the single-file `run.py` form used by production validation.

The same existing `materialize` entry also accepts an explicit independent file
declaration for an already saved fresh paused Mission. It does not start a
materializer or claim a completed test.

## Public API

| Export | Input | Output | Errors |
|---|---|---|---|
| `materialize(body)` | optional `baselineSource`/`source`, matrix, and materializer command fields | command result containing persisted state and materializer run ID | workflow guard errors, `BASELINE_SOURCE_REQUIRED`, `STATE_VERSION_CONFLICT` |
| `buildDeclaredIndependentArtifact(state, mission, {runPy, source})` | stored state/Mission and the same five-field source declaration below | complete independent-artifact baseline value, without mutating inputs | artifact input/source and frozen-spec identity errors |

The public builder is pure. It shares the original bounded Python validator,
captured Project/source checks, independent-oracle restrictions, recomputed
digests and frozen-semantic/spec identity checks with declaration. It constructs
the existing complete `user-provided-file` baseline shape, including its report.
It neither checks lifecycle freshness nor grants execution, measurement or
authority; callers must retain their own freshness, retirement, resource and
policy admission. The declaration entry retains those guards and its original
input-error priority, then applies the built value, event and single persist.

## Independent file declaration

`POST /api/actions/materialize-baseline` accepts the alternative body
`{independentArtifact:{runPy,source:{repository,commit,path,revisionKind,contentDigest}}}`.
These are exact field sets; evidence, verification, status, run IDs, budgets,
replacement specifications and authority claims are not accepted. `runPy` must be
nonempty UTF-8 text of at most 200000 bytes and pass the existing independent
Python file validator with generated case/profile functions required.

Only the active, ready, non-fixed, non-strict Mission may declare an artifact.
Both saved and active views must be fresh and paused, with explicitly unstarted
clocks, no prior baseline declaration/evidence, and released resources. The
service shares Run Service's public `assertFreshPausedDraft` and
`assertDraftTestSpec` checks, disables the preparation-retry exception, and
requires matching frozen semantics. It neither normalizes missing test facts
nor edits the frozen snapshot or testSpec.

The repository must match the Mission and active Project. The Project must have
the retained `working-tree-snapshot` source import, original repository and
captured Git `importedHead`; the supplied commit must equal that HEAD. A content
SHA does not substitute for this captured revision. The path must name the
single declared oracle `.py`, be separate from every other source role, and not
belong to the implementation's writable files. `revisionKind` is exactly
`working-tree-file`; `contentDigest` must equal the recomputed source digest.
Any oracle/baseline digest already frozen in the semantic contract must match.
These are declaration checks, not a fresh observation of Git HEAD or disk bytes;
the execution admission still verifies the actual source and original package.

The Product clones before changing state and persists once. It reuses the
existing `user-provided-file` import semantics: baseline status remains
`missing`, evidence remains null, resolution remains `unresolved`, and the
source explicitly skips upstream authority. Its source policy is
`requireAuthority:false`, `requireSingleFileExpansion:true`,
`allowGeneratedV0:false`. The materializer view has `status:completed`,
`mode:user-provided-file` and `runId:null`; completion denotes only the independent
file artifact. No Agent completion or execution receipt is invented. The normal
`baseline.independent_artifact_declared` event records that materialization,
measurement and hardware qualification have not occurred.

The original `/runs {startDraft:true}` artifact, resource, preflight and budget
admission then applies unchanged. A real baseline must still pass the shared
queue, correctness and performance contracts before Candidate testing.

Malformed inputs return `BASELINE_ARTIFACT_INPUT_INVALID` (400). Conflicting
source identity returns `BASELINE_ARTIFACT_SOURCE_MISMATCH` (409). Existing
baseline state returns `BASELINE_ARTIFACT_ALREADY_DECLARED` (409); strict/fixed
Missions return `BASELINE_ARTIFACT_DECLARATION_UNAVAILABLE` (409). Freshness,
testSpec, retirement and resource errors retain their original contracts.

## Invariants

- Materialization is allowed only during diagnosis, Candidate, or validation.
- Fixed Profile matrices, shapes, dtypes, and correctness cases are not altered.
- A materialized Baseline is not Candidate evidence and cannot make simulation evidence publishable.
- Idempotency and persisted state transitions remain command-registry responsibilities.

## Dependencies And Side Effects

The service depends on injected state, persistence, command, and guard ports.
The ordinary command retains all prior effects. Independent declaration uses
public pure Run admission, semantic, language, baseline-file, Profile and source
policies, plus the existing runtime event helper; it writes only through the
injected persistence port. It accesses no files, directories, Agent, provider,
device or queue and does not select upstream authority.

## Verification

```bash
npm run test:baseline-service
npm run test:baseline-materializer-agent
npm run test:module-boundary
```
