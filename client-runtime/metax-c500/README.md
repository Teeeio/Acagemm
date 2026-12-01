# MetaX C500 execution adapter contract

An original released, bound candidate build/import failure may return the thrown
error's host-created `preparationDiagnostic` (v1). Candidate role comes from the
fixed runner invocation boundary; message matching is not used. The diagnostic
binds manifest layers, semantics/spec, environment, preparation and release digest.
Missing/foreign release, oracle/backend errors and late outcomes are ineligible.
It is advisory only and cannot create an admission or environment qualification.
Failed claims retain it for original-receipt recovery.

This module owns C500 runtime inspection and immutable execution-package preparation.
It owns no Mission, Gate, queue, publication or target-registry policy. Imports from
application code must use `index.mjs`. Current status: software implementation and
CPU contract verification only; no C500 supported-version or performance claim.

## Public interface

- `METAX_C500_PACKAGE_ADAPTER`: `python-metax-c500@1`, package languages `['python']`.
- `METAX_C500_PACKAGE_PORT`: environment `metax-c500`, candidate `run.py`,
  independent acceptance `oracle.py`, correctness and benchmark checks.
- `METAX_C500_TARGET`: `{ platform: 'metax-maca', device: 'gpu' }`.
- `METAX_C500_RUNNER`: absolute path to `tools/metax-c500/runner.py`.
- `probeMetaxC500Runtime({ python, versionPolicy, timeoutMs?, signal?, deadline?, environment?, mxSmi?, compiler?, run? })`
  returns `{ environment, capabilities }`. Default probe runs the Python probe only
  when called; importing the module has no hardware effect. `run` is an injected
  read-only execFile-shaped port used by CPU tests.
- `createMetaxC500EnvironmentResolver({ probe?, probeOptions?, cacheTtlMs? })`
  exposes `resolve(id, {refresh?,signal?,deadline?})` and `clear()`. No vendor fallback.
- `createMetaxC500PackageAdapter({rootDir, execFileImpl?, prepareLoad, inspectPrepareLoad?})`
  implements package-store `prepare`, `verifyPreparedArtifact`, `inspectPreparation`.
- `readMetaxC500PreparedArtifact({rootDir,preparedArtifactDigest})` reads the bound
  build/load receipt. The root belongs exclusively to this adapter.

Version policy requires exact `python`, `torch`, `maca`, `driver` strings from the
actual vendor image. `triton` and `compiler` pins are optional for plain Python;
native source requires the configured compiler executable and exact `--version`
output pin. There is no default version or C550 compatibility whitelist. MACA is
observed from SMI or `torch.version.maca`, never guessed from the Torch suffix.
Failed metadata parsing, foreign hardware, missing interfaces and version drift fail
closed. Moore Threads MUSA is another vendor, not an alias for MACA.

The locked environment binds device index/name, framework/runtime/driver/compiler,
Python executable, runner and reused engine digests, and validated timer interface.
Changing SMI utilization is retained as diagnostic text and does not change identity.
No architecture, UUID, firmware or compatible fork version is invented when absent.
The environment is explicitly shared-host GPU, not OS isolation, and all output is
`publishable=false`. A target probe is not target-platform qualification.

The protected host selection `OPERATOR_METAX_C500_TIMER=mcpti-kernel-mean-v1`
admits only `maca-mcpti-kernel-mean-v1`, with microsecond units, count-based
warmup/repeats, arithmetic mean and `kernel-duration-sum-per-invocation` scope.
An absent selection retains the Event timer. Actual helper, library and SDK
observations participate in the complete environment digest. Probe `validated`
qualifies the interface only; it proves no stability or performance.
Preparation requires the matching frozen `testSpec.benchmark.measurement`
descriptor (`operator-studio.benchmark-measurement/v1`, backend `mcpti`, unit
`us`, arithmetic mean and the same scope). Event/native mixtures fail before
build/load. The existing package store supplies the immutable testSpec; no
request flag can relabel a prepared Event package as native mean.

## Supervised preparation port

Reuse the existing supervised execution owner at the composition root; do not spawn
an unsupervised build worker. Missing `prepareLoad` fails before source execution with
`METAX_C500_PREPARATION_PORT_REQUIRED`.

`prepareLoad(input)` receives preparationId, packageDigest, environmentDigest,
target, root, manifest, environment, original AbortSignal/deadline and
`command: {executable, argv}`. The fixed command runs `runner.py --stage prepare-package`.
The owner executes it within the original deadline, reads its JSON `buildLoad`, and
pairs that output with its original process-tree exit/absence evidence:

```js
{
  preparationId, packageDigest, environmentDigest,
  buildLoad: { status: 'passed', candidateLoaded: true, oracleLoaded: true,
    independentOracle: true, targetProbe, nativeBuild,
    candidateRunPyDigest, oracleDigest },
  resourceRelease: { confirmed: true, evidenceRef: 'owned original receipt reference' }
}
```

The Python child cannot attest its own resource release. A Promise, exit callback,
kill request or timeout alone is insufficient. Foreign/missing receipts or thrown
ports leave the durable preparation unknown and unreleased. The adapter persists
its claim before work and atomically persists terminal receipts. Explicit bound
release after a failed/late preparation permits recovery; no automatic replay.

Read-only `inspectPreparation({preparationId, packageDigest, environmentDigest})`
requires the original package-store manifest binding. New adapter claims include
the environment digest. An unresolved `preparing`/`unknown` claim may call the
optional trusted `inspectPrepareLoad` port with those same three fields. Only a
matching `completed`/`failed`/`cancelled` supervisor result with confirmed release
and a nonempty original `evidenceRef` releases it; `receiptDigest` is preserved.
Legacy claims without an environment field use the store's original manifest
digest as the additional required binding. Missing/conflicting evidence, thrown
ports or a successful materializer alone remain unknown. Valid missing claims
retain the pre-launch `not_started` result. Inspection changes no claim or artifact
and returns no build/load output or admission. The package store may mark the old
preparation rejected; late successful output never admits that old preparation.
The adapter verifies entrypoint digests and native artifact bytes and rechecks the
source through the existing materializer before every admission/submission.

Source materialization and Python AST validation reuse the documented public
`createSharedGpuPackageAdapter` / `readSharedGpuPreparedArtifact` APIs. Their storage
and process-close checks are reused; NVIDIA probe, registry and timer are not.
Build/load is an admission check only and never produces a correctness verdict.

## Composition-root integration (owned by the coordinating task)

1. Register this identity/port and C500 target separately from historical C550 and
   MUSA. Keep hardware verification pending until real C500 acceptance. No relabel.
2. Construct the resolver with an operator-provided version policy and the actual
   Python/SMI/compiler paths; construct the package adapter with the supervised
   preparation port. Register both with the existing execution package store.
3. Reuse the existing serialized operator-test queue and supervised task executor.
   Select `METAX_C500_RUNNER`; preserve original clocks and release barriers.
4. Verify admission, then reverify the prepared artifact. Read frozen entries through
   its returned root/entrypoints. Derive `candidateNativeSources` from candidate-layer
   manifest files, never from untrusted UI/request text. Supply task hardware and
   matrix environments as `['C500']` plus the existing frozen testSpec/payload.
5. Pass the version JSON and tool paths to execution. Preserve candidate/package/
   acceptance identity, independent reference digest, raw failure and environment
   into the existing evidence/Gate path. Never turn probe success or CPU doubles
   into verified capability or publishable hardware evidence.

The shared composition root, registry, protocol types, launcher and package scripts
are intentionally outside this change's write ownership.

## Verification and remaining target-machine acceptance

`node tests/metax-c500/adapter-test.mjs` uses actual immutable storage and Python AST
validation with injected, explicitly labelled CPU probe/build/load/release doubles.
`python -B tests/metax-c500/runner-test.py` exercises reused complete correctness,
all required profiles, exact Event counts/synchronization, failure provenance,
independent Oracle, native fallback refusal and replay preservation using doubles.
Tests create temporary files only beneath `tools/metax-c500` and remove their own roots.

Real Linux C500 acceptance must verify the actual vendor image and compiler/fork,
GPU stream/Event units against the SDK's timer, compilation/loading, full correctness
and all benchmark profiles, result return, at least two real Agent feedback rounds,
cancel/deadline release and restart. Fixed Profiles retain their original 24 cases,
both required BF16 profiles and three-round requirements. Unknown versions stay
unknown; local CPU checks cannot replace these target-machine checks.


The direct probe shares `accelerator-probe-policy.mjs`: device timeout defaults
to 30000 ms, `OPERATOR_ACCELERATOR_PROBE_TIMEOUT_MS` or an explicit `timeoutMs`
may select 1..120000 ms, capped by the original caller deadline. The child uses
`-I -B`; cancellation, timeout and `killed`/`signal` remain visible diagnostics.
No late or cancelled probe result grants an environment or refreshes a budget.


Optional preparation observation reuse: store input `capturePreparationObservation`
is forwarded to the existing supervisor. Before either frozen entry import, the
fixed Python runner writes one bounded `operator-preparation-observation/v1` frame
with the actual successful targetProbe, observedAt and the original preparation/
package/environment/deadline binding to host-owned fd3, then closes it. The owner
seals its first frame independently from stdout and binds it to its original
process identities, claim/spawn/exit timestamps, deadline and release receipt.
Later candidate output cannot replace that frame. The optional
`preparationObservation` is included in the content-addressed C500 artifact
identity and returned only by `verifyPreparedArtifact` after its existing source
and native-byte checks. It is cache evidence only, never correctness, performance,
release or publishability evidence. Missing/invalid/expired observations preserve
original probing. Current Windows Job supervision provides no fd3 channel; it
retains the original probe path and release requirements.
CPU regression: `node --test tests/preparation-observation-test.mjs`.

## Qualification within the existing preparation worker

The trusted adapter instance exposes `preparationEnvironmentObservationVersion: 1`
only on POSIX with a bound `prepareLoad` port. Windows and missing preparation ports
do not declare it. This capability is not part of `METAX_C500_PACKAGE_ADAPTER`, the
manifest identity or a caller-supplied flag.

When the store supplies internal `requirePreparationObservation: true`, the adapter
requires its capability and the original capture flag, and passes the complete
trusted `environment.observed` through fixed argv
`--expected-environment-observation-json`. The pinned worker performs its normal
actual probe once, compares the entire observation identity (excluding only rawMxSmi)
before Oracle/candidate import, then follows the unchanged frame/build/load/smoke path.
Mismatch is `PACKAGE_ENVIRONMENT_CHANGED`, with no frozen entry loaded. The existing
supervisor still owns release; stdout cannot substitute for its sealed pre-import
frame. Store admission additionally requires that fresh bound witness and complete
source/artifact revalidation. Legacy preparation without this internal requirement
retains its original current-resolution and optional-observation behavior.

## Optional device-reported architecture label

The original successful `probe_runtime` may read the same explicit device through
`torch.cuda.get_device_properties(device)`, after its existing version and Event
checks. It first reads `mxArchName`; only an absent attribute (`AttributeError`)
permits `gcnArchName`. A present but invalid/empty value or another error does not
fall through. Missing APIs, property errors, malformed or oversized values leave
both new keys absent. They do not replace a primary failure or require Triton.

A complete ASCII token `[A-Za-z][A-Za-z0-9._-]*` produces the at-most-64-character
label `metax-reported-<lowercase field>-<lowercase value>`. No stripping, character
replacement, truncation, device-name mapping or compute-capability inference is
performed. `targetProbe.architectureObservation` retains exactly schemaVersion
`operator-studio.metax-reported-architecture/v1`, source
`torch.cuda.get_device_properties`, the same deviceIndex, the exact field name and
the complete original value. The original SDK, Torch and driver versions remain
in that protected observation. This is an API-reported label, not proof of physical
ISA, an alias between fields, hardware capabilities or performance.

When present, the same probe label is mirrored to `environment.architecture` and
to an otherwise eligible successful candidate `experienceEvidence.architecture`.
All original qualification, source/package, correctness, benchmark and publication
conditions remain required. Old or unresolved observations keep their original
shape; no history is backfilled. The existing full environment digest, preparation
comparison and host-owned observation channel bind the new fields. Consumer mirror
checks remain necessary; a label grants no admission, verdict or release by itself.
The read runs only within the original Product backend probe/preparation/task
ownership, never in Agent runtime or a separate device-query path. No process,
compile, native helper, queue or service is added.

`verifyReferenceAnalysisArtifact({manifest,sourceEnvironment,diagnosticEnvironment,
preparedArtifactDigest})` is a read-only package-store port used exclusively by
the released-reference diagnostic admission. It reconstructs the original
environment digest from the protected build/load probe and original policy,
then verifies all source/native bytes using that original environment. The
current environment may differ only in `observed.runnerDigest`; fixedEngineDigest,
versions, device, paths, timer and all other fields must match exactly. Both
digests are recomputed; no caller-provided equality flag is trusted.
It returns the ordinary artifact verification plus sourceEnvironmentDigest,
diagnosticEnvironmentDigest and runnerDigests `{source,current}`. This does not
run preparation or claim that the new observer performed the old build/load.
Ordinary verifyPreparedArtifact still rejects every environment digest change.
