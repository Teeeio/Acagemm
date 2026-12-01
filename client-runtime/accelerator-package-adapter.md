# Dedicated accelerator package composition

A failed probe child's stdout is parsed only as a bounded JSON `blocked` or `failed` report
(up to 32 KiB). Code/message/phase/role are allowlisted and length-limited under
`details.cause`; exit code and bounded stderr remain diagnostic. The original
backend message and a controlled-environment `nextAction` survive child exit 1.
Driver status values (including 87/507899) are never translated to system errno.

The resolver also exposes `inspectFailure()`: it refreshes its own pinned probe
and returns a backend-owned environment failure, or null after successful
qualification. This effect port is used only after a supervised failed task has
confirmed release; candidate output is never input to that independent probe.
A management-tool health observation alone cannot produce qualification.

The pure accelerator-backends module declares local-metax-c500,
local-ascend910b and local-musa, their exact targets, runner paths, adapter identities and package
ports. No import probes a device. Static capability entries remain unverified,
available=false and publishable=false; implementedLanguages describes software
only and does not replace verified languages.

The production composition root reuses execution-package-store, benchmark
preparation, local-c500-service-client, its original supervisor and the serialized
Operator Test Queue. The C550 compatibility backend remains separate. No
existing fixed Profile matrix or historical hardware evidence is renamed.

probeAcceleratorRuntime({backendId,rootDir,python?,probeDevice?,environment?,
run?,timeoutMs?,signal?,deadline?}) defaults to isolated distribution metadata inspection. It never
imports torch in that mode, and returns ready=false. Windows/missing packages
return blocked; Linux metadata_only remains inspection, not admission.
Its existing `packages` map also observes flash-attn, flashinfer-python,
liger-kernel, nvidia-cutlass, nvidia-cutlass-dsl and triton-ascend distribution
versions, in addition to torch/torch-npu/triton/ninja. Missing distributions are
null. These CPU metadata fields do not import third-party modules, change device
qualification, extend its cache or establish an executable performance baseline.

Actual qualification is explicit and requires:
- Hardware not disabled and OPERATOR_ALLOW_SHARED_ACCELERATOR=1 in trusted host
  configuration. This opts into development execution on a shared accelerator;
  it does not grant OS access or claim an isolation boundary.
- C500: OPERATOR_METAX_C500_VERSIONS_JSON pins python, torch, maca, driver.
  Native compiler/Triton use adds actual compiler/triton pins, not guessed names.
  OPERATOR_METAX_C500_COMPILER identifies the installed compiler when pinned.
- 910B: OPERATOR_ASCEND910B_VERSIONS_JSON pins python, torch, torch_npu, cann,
  driver. Missing actual CANN/driver observations fail closed; a release lacking
  the worker's supported observation API needs an explicit observation adapter.
- MTT S4000: OPERATOR_MUSA_VERSIONS_JSON pins python, torch, torch_musa, musa
  and driver. The worker checks both a real MUSA tensor operation and positive
  device Event timing before admitting the musa-mtt environment.
- The dedicated worker's actual exact-device/API probe, exact version comparison,
  Python executable and both runner/base-engine byte digests.

createAcceleratorEnvironmentResolver refreshes bounded qualification, caches at
most 30 seconds and clears stale state after failure. It never substitutes
NVIDIA/C550/MUSA/CPU for another target. Selection alone does not run a probe.
When a qualification probe is already pending, `refresh:true` joins that same
probe without invalidating its generation or starting another device process.
With no pending probe, refresh checks the resource guard before invalidating a
warm cache and starting qualification. A guard rejection with
`OPERATOR_TEST_QUEUE_BUSY` starts no device probe and preserves the existing cache,
its original TTL and captured preparation observation contexts. It neither renews
readiness nor overrides source/configuration checks. A caller rechecks for a shared
pending probe after the asynchronous guard, so concurrent refreshes launch at most
one probe. Each waiter retains its original deadline, cancellation and exact-target
checks. Explicit `clear()` still invalidates an in-flight result.
CPU regression: `node --test tests/accelerator-environment-refresh-test.mjs`.

createAcceleratorPackageAdapter delegates C500 to the public metax-c500 module
(`python-metax-c500@1`, environment `metax-c500`); its backend selector is
`local-metax-c500`. C500 preparation requires the injected supervised build/load
port and its bound release receipt. Native candidate .cu/.cpp files remain in the
candidate layer. Unknown release retains a persistent barrier and prevents queue
dispatch; it never supplies a verdict.

Ascend910B uses immutable staging, Python AST/local-import validation, per-file
digests and preparation-release checks with `python-local-ascend910b@1`. This
preparation proves syntax/materialization; native compilation/load and device
correctness happen in the supervised runner. MUSA uses the same Python staging
contract with `python-local-musa@1` for the `musa-mtt/gpu` target, with
`pytorch-python` as its only supported implementation. All three paths use the
existing supervisor and queue.

The store admits the explicit shared-host-accelerator development policy only
for these exact environment/target pairs, enforced=false, adapter-enforced package
boundary and publishable=false. Plain host CPU/unregistered/mismatched/publishable
policies remain rejected. The workers preserve independent oracle binding and
typed terminal failures. Only the supervisor proves execution resource release.
No new target experienceEvidence is minted or fed to the NVIDIA verifier.

Public verification: npm run test:accelerator-integration tests metadata/disabled
paths, version/device mismatches, failed refresh, exact Mission intake, Doctor
refusal, immutable package preparation and test-tool submission through injected
CPU ports. Those tests provide no real performance/device evidence.


Device qualification uses the shared `accelerator-probe-policy.mjs` policy:
`OPERATOR_ACCELERATOR_PROBE_TIMEOUT_MS` defaults to 30000 ms and accepts only
integer 1..120000 ms. An explicit `timeoutMs` takes precedence. Metadata-only
inspection retains its 30000 ms default. Python stays isolated with `-I -B`.
The subprocess allowance is capped by the caller's original inspection/Mission
deadline and abort signal. Expired or cancelled calls cannot consume cached
readiness; completion after that deadline is rejected before caching/admission.
The server defaults package inspection to the selected device allowance; explicit
`OPERATOR_PACKAGE_INSPECTION_TIMEOUT_MS` remains an independent outer cap.
Probe failures retain killed, signal, timeoutMs, elapsedMs, timedOut and cancelled
alongside bounded transport diagnostics. These are diagnostics, never verdicts.


`createAcceleratorPackageAdapter` forwards the optional trusted
`inspectPrepareLoad` port to C500 for recovery of unknown build/load claims.
The store supplies the original manifest environment identity. Materializer
completion, current process absence and late worker success cannot grant release
or admission; the original supervisor's matching terminal receipt is required.


The resolver accepts an optional trusted `beforeProbe({backendId, environmentId,
signal, deadline, timeoutMs})` composition port. It awaits that port immediately
before a new device probe, after cache lookup. The root uses the shared queue and
preparation barrier; a busy port error is preserved and `inspectFailure()` returns
null for `OPERATOR_TEST_QUEUE_BUSY`, without inventing an environment failure.

C500 preparation can reuse its actual pre-import observation. After preparation
intent, `capturePreparationObservationContext({preparationId,packageDigest,
environmentDigest,deadline})` returns an opaque, one-use, process-local token.
The token never enters a worker, request or persisted artifact. Clear, failed
qualification and a new probe admitted by the resource guard invalidate older
token generations. Joining an existing probe or a pre-probe busy rejection does
not create a generation.
`acceptPreparedObservation(token, verifiedWitness)` accepts only the adapter's
reverified content-bound supervisor witness, matching that original environment,
package, preparation and deadline. The original supervisor identities and timestamps
must establish claimedAt <= spawnedAt <= observedAt <= completedAt <= deadline.
Cache freshness still lasts only 30 seconds from the actual observedAt; acceptance
does not reset that clock. It updates cache only and grants no admission/verdict.
Missing, stale, malformed or conflicting witnesses return false, so subsequent
ordinary validation falls back to its original probe. Final candidate stdout cannot
supply this witness. Windows currently lacks this fd3 port and keeps that fallback.


Observation reuse also binds current trusted host qualification inputs separately
from the environment digest. With production `probeOptions.rootDir`, the default
CPU reader hashes the fixed runner and reused base-engine bytes and records exact
configured version pins, Python executable, compiler and shared/disabled policy.
Reads before and after qualification must agree for that generation to create a
reusable context. Async `acceptPreparedObservation` rereads the same inputs;
source/configuration drift or unreadable evidence clears that qualification and
returns false, forcing ordinary validation back through the existing probe. CPU
reads consume the same original deadline and observedAt TTL. The environment
digest is unchanged. The optional trusted `fingerprintQualificationInputs` CPU port
supports explicit test fixtures; production uses the default source reader. A
probe double with neither real source inputs nor an explicit fingerprint cannot
create reusable contexts. No fingerprint or opaque token is passed to workers/API.

A cache hit with a trusted qualification fingerprint rereads those same CPU
source/configuration inputs. Drift or an unreadable fingerprint invalidates that
entry and uses the existing guarded device probe. After the asynchronous read,
the resolver rechecks the caller deadline/abort, cache TTL and generation before
returning any cached value. Backends without a trusted fingerprint retain only
their existing bounded TTL contract; they do not claim source verification.
These checks do not renew the TTL or change environment identity.

## Preparation identity reader

`readPreparationEnvironment(environmentId,{signal,deadline,forPreparation})` is an
optional registry port returning an expected environment or `null`. Its default
identity read is CPU-only and performs no resource-busy check. It reads only the existing
successful qualification cache and requires its trusted source/configuration
fingerprint, no pending probe, and the same generation before/after the asynchronous
fingerprint read. Missing evidence returns `null`; drift/unreadable inputs invalidate
the cache. Clear, refresh and failed qualification continue to invalidate it. The
caller deadline/abort is checked on both sides of the read.

Only `forPreparation: true` also awaits the existing trusted `beforeProbe` shared
queue/preparation guard. It preserves the exact guard error, and rechecks the
original deadline/abort, generation and source/configuration fingerprint after
that asynchronous boundary. The store requests this check before writing any
preparation intent and again in its pre-adapter revalidation. A known foreign
owner therefore defers through the original guard identity; CPU assembly remains
ungated. This read guard neither reserves the device nor proves readiness or
release. A later race remains subject to the existing durable supervisor and its
unchanged fail-closed receipt rules. Missing capabilities retain the old path.

An observation older than the normal 30-second TTL may constrain a new supervised
preparation, but this reader does not claim readiness, write cachedAt, renew TTL,
probe a device or accept any caller/historical snapshot. Ordinary `resolve` remains
unchanged. The current implementation returns an expected identity only for the
registered C500 observation protocol; other backends retain ordinary resolution.
The store additionally requires the trusted adapter's matching preparation capability.
Its existing one-use context and full original owner/frame/fingerprint/observedAt
checks still decide whether the preparation's fresh observation can refresh the cache.
