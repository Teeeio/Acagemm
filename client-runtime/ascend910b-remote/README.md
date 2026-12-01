# Ascend910B remote execution port

This module owns bounded RPC transport, dedicated Linux worker composition and
mandatory deployment admission. It reuses the existing execution-package store,
accelerator adapter, operator-test tool and supervised backend. Mission, fixed
Profiles, queue, Gate, model calls, scheduling and publication stay on the
production path.

**SSH exec/stdio is implemented. Actual deployment remains unverified.**
No native SSH/PuTTY, worker, container or NPU was started in this change.
Missing shared login, route receipt, deployment evidence or dependencies block
launch. Neither CPU tests nor channel probes make hardware ready/publishable.

## Public contract

| API | Contract |
| --- | --- |
| `client.mjs: createAscend910bRemoteClient({baseUrl,workerId,controllerId,fetchImpl?,timeoutMs?,maxBytes?})` | Retained numeric-loopback HTTP client; needs a separately verified private socket route. |
| `stdio.mjs: createAscend910bStdioClient({workerId,controllerId,readable,writable,stderr?,channel?,close?,timeoutMs?,maxBytes?})` | Binary pipe client; no spawn/reconnect/retry. Same package/service/environment ports plus connected getter and close(). |
| `putty-stdio.mjs: connectSharedStdio({connection,deployment,nodeExecutable,configDigest,inspectionDigest,spawnImpl?,readDefaults?,timeoutMs?})` | Explicit Windows Plink launch over an existing shared direct-asset login; returns the stdio client. Never invokes an interactive login or changes saved settings. |
| `putty-stdio.mjs: probeSharedStdio({connection,deployment,pythonExecutable,spawnImpl?,readDefaults?})` | Two harmless explicit channels; verifies binary stdin/stdout, separate stderr and exit 23. Returns a non-hardware receipt and transport fields for trusted inspection. |
| `framing.mjs` | `length-prefixed-json/v1`: four-byte big-endian byte length plus exact UTF-8 JSON, bounded to 16 MiB before allocation. |
| `production-runtime.mjs: createConfiguredAscendRemoteRuntime({environment?,connect?,readConfig?,now?})` | Explicit pinned opt-in; lazy connection, original ports, cached readiness, trusted preflight and close. No local fallback/replay. |
| `createAscendRemoteRuntimeRoutes({remote,json,readJson})` | POST /api/runtime/target/preflight accepts only {}; no Mission mutation. |
| `approved-instance.mjs: approvedInstanceDigest({config,inspection,observation})` | Hash actual approved-instance config for operator review; not an authorization or containment grant. |
| `ports.mjs: createRemotePorts(invoke)` | Shared mapping for both transports: packages, serviceClient, packageAdapter, packagePort, environmentResolver and describe. |
| `deployment-boundary.mjs: loadDeploymentGuard({configPath,configDigest,inspectionPath,inspectionDigest,allowResume?})` | Pinned inspection, exact native container/physical path observations, fresh or matching persisted owner. Read-only admission; see DEPLOYMENT.md. |
| `createDeploymentGuard({configBytes,configDigest,inspectionBytes,inspectionDigest,observe?,now?,resumeOwner?})` | Guard with explicit CPU seams; production uses native loader. Injected observations are not OS isolation. |
| `worker.mjs: createAscend910bWorker({workerId,controllerId,packages,backend,environments,deploymentGuard})` | Returns admit(envelope) and dispatch(envelope). Both enforce identities/allowlist/current deployment. Journal replay also calls admit. |
| `rpc-journal.mjs: createRpcJournal({root,workerId,controllerId,maxBytes?})` | Durable effect intent before execution, atomic response after settlement. Unknown intent is never replayed; observations do not write. Requires the caller's process lock. |
| `owner-state.mjs` / `stdio-lock.py` | Exact deployment owner plus Linux whole-file flock lease, verified through inherited descriptor fdinfo. No PID-only lock deletion or task cleanup. |
| `composition.mjs: createAscend910bWorkerComposition({deploymentGuard})` | Dedicated Linux process; exact source/backend/task paths before backend singleton import. |
| `serve.mjs: runWorker(args)` | --check, --stdio, or retained --serve, with pinned config/inspection files and digests. |

Protocol remains `operator-studio.ascend910b-worker/v1`. Fixed method allowlist:
describe/capabilities, explicit qualify, package assemble/prepare/validate/
verifyAdmission/reconcilePreparation/readBlob and original submit/get/advance/
cancel/findByRequestId. There is no arbitrary command/path/container RPC.

## Invariants and effects

Exact candidate/oracle/native file bytes and original admission/deadlines remain
bound. Fixed matrices/retry budgets are unchanged. Task reads neither probe nor
advance. One RPC may be outstanding per stdio channel; the original serialized
queue still owns execution order.

There is no transport retry. Lost effects stay unknown even when Plink exits
zero. Reconnect explicitly, then findByRequestId with original Mission/payload,
or get/cancel the original task. Existing backend task records, not connection
memory, establish that lookup. Channel closure is never supervisor release.

Persistent owner identity binds full config digest, worker/controller,
container/image and project root. A matching owner permits a new process to
resume existing stores after fresh native inspection and process-lock admission.
Foreign/legacy owner, malformed state, changed boundary or occupied lock fails.
Linux flock releases on process exit; its file and original tasks are retained.
Inspection lease expiry blocks new effects while admitted observations/cancel/
reconciliation remain possible. No automatic lease renewal is supplied.

stdout in --stdio is protocol only; console output is suppressed and transport
stderr contains bounded error codes. The client limits stderr to 64 KiB.
An operation timeout preserves its journal intent and does not settle a task
or release a still-running backend. Active operations may keep their process
lock until that process exits.

Deployment directories and physical mapping remain mandatory. The default
restricted-container policy requires read-only source/control and an enforced
mount/capability boundary. Explicit approved-existing-instance policy can admit
trusted preflight/recovery in an exactly pinned existing container, but blocks
candidate execution because path checks do not enforce its write scope.

## Production integration

The original local-server composition now selects remote ports using the explicit
pinned configuration. Doctor calls the remote Production API preflight; runtime
GETs read cached status only. Default local behavior is unchanged. Configuration,
side effects, approved-instance policy, risks and commands: [PRODUCTION.md](PRODUCTION.md).

Documented imports: execution-package-store/contract, accelerator-package-adapter,
operator-test-tool, platform-runtime.resolvePythonExecutable and the dynamically
loaded local-c500-service-client. Shared changes are limited to local-server,
optional runtime-query test-backend observation, and the TUI Production API Doctor
and reuse checks. No registry, package.json, protocol types or runner changes.

## Verification and deployment

```sh
node --test tests/ascend910b-remote/deployment-boundary-test.mjs tests/ascend910b-remote/remote-worker-test.mjs tests/ascend910b-remote/stdio-test.mjs tests/ascend910b-remote/review-fixes-test.mjs tests/ascend910b-remote/running-recovery-test.mjs tests/ascend910b-remote/production-entry-test.mjs
```

[Stdio launch/reconnect and harmless probe guide](STDIO.md),
[deployment evidence](DEPLOYMENT.md), [login/hostkey prerequisites](CONNECTION.md).
The [deployment example](deployment.example.json) remains deliberately invalid
until real image and UID values are supplied; it does not authorize launch.

Latest: [PRODUCTION_VERIFICATION.json](../../tests/ascend910b-remote/PRODUCTION_VERIFICATION.json).
STDIO_VERIFICATION.json, BOUNDARY_VERIFICATION.json and VERIFICATION.json are retained historical records.
Remaining native acceptance: exact inspected container/isolation, installed
Koko/Plink stream behavior, Python flock/NFS fdinfo semantics, observed Node/
Python/CANN/torch_npu/toolchain, actual NPU correctness/timing/release and a full
Mission through the original Gate. CPU process recovery is not hardware proof.

## Candidate child isolation feasibility

[ATTEMPT_ISOLATION.md](ATTEMPT_ISOLATION.md) documents the parent-supplied Linux
capability inventory and the fixed unshare/setpriv CPU probe. Public diagnostics:
`inspect-attempt-prerequisites.py --project-root PATH` reads metadata only;
`attempt-cpu-probe.py --probe-root PATH` prints a dry plan. Only the separately
approved `--execute-cpu-probe` flag creates the exclusive probe directory and
performs child-namespace mounts/drop plus fixed CPU checks. The production
candidate guard is unchanged. No native probe was run by this task; successful
local tests or a future CPU probe cannot qualify NPU or hostile candidate execution.

Latest diagnostic-only evidence:
[ATTEMPT_ISOLATION_PROBE_VERIFICATION.json](../../tests/ascend910b-remote/ATTEMPT_ISOLATION_PROBE_VERIFICATION.json).
The prior production receipt remains a historical record of its pinned source.

The CPU probe's run path is now pinned to the explicitly approved native project
and new `attempt-isolation-probe-20261011-01` deployment child. It accepts only
that child's fresh `attempt-cpu-probe-run-01`; no generic or sibling destination.
The private Library handoff contains one standalone stdlib runtime script plus
review metadata. Native staging/execution still requires separate review.

The private delivery receipt is retained with its original handoff. Earlier probe receipts are historical source snapshots.

Revision r2 closes the reviewed high-ancestor replacement gap: every existing
component from / down is checked for real directory type, UID 0 and absence of
group/other write permission before effects. Sticky directories are rejected as
well. Setup independently rechecks its created run chain. CPU regressions cover
the high non-sticky 0777 counterexample, group/sticky writes, non-root ownership,
symlink/non-directory and missing metadata, root-first ordering and before-effect
refusal. Root/privileged administrators remain trusted; native parent-death,
namespace release, syscall escape and NPU/candidate proof remain outstanding.
The r1 Library file is retained but blocked from execution. The r2 receipt is retained with its original handoff.

## Narrow fixed baseline selection

The default approved-instance guard still blocks candidates. A pinned optional `policy.fixedBaseline` admits only the reviewed Softmax baseline through the existing supervisor, with generic `candidateExecutionAllowed=false`. The explicit product readiness scope is `reviewed-softmax-baseline-only` after real target qualification. Exact source/v3 receipt pins, sibling control directories, inherited file policy and strict own-descendant release are required. New public adapter APIs and deployment limits: [fixed baseline contract](../../tools/ascend910b/FILE_BOUNDARY.md). No new remote execution has been performed for this integration.

## Original-container product option

`in-container-runtime.mjs` exposes `createConfiguredAscendInContainer`,
`validateInContainerConfig`, `inContainerEnvironment`, `validateInContainerEnvironment`,
`readNativeInContainer`, `verifyInContainerSources`, and `restrictFixedBaselineAgent`.
The local-server composition injects its fileBoundary, native admission callback,
real environment resolver and isolated AST-validation process into existing ports.
This path uses no SSH transport and makes no SSH validation claim. Its native
collector compares current boot ID, all six namespaces, credentials/capabilities
and mount digest with exact independently reviewed v3 bytes, then checks all32
registered resources. The full product source closure is pinned by an additional
manifest which is itself pinned in fixed-baseline-sources.json.
The read-only collector is a trusted adapter subprocess (-I -S -B), not a candidate
runner. No model operation is supported. Local HTTP binds only127.0.0.1.

## Optional single reviewed Softmax candidate

The in-container config may additionally pin `reviewedCandidate` with exact
missionId/candidateId/sourceRunId and envelopeDigest/patchDigest/runDigest/oracleDigest.
No optional value means baseline-only. The generic approved-instance default still
blocks candidates. Both JS and Python guards check the complete tuple and distinct
run.py/oracle.py digests while retaining the complete frozen matrix, original
namespace, device/file policy, deadlines and own-process release.

`createReviewedCandidateIntake` in reviewed-candidate-intake.mjs reads only the
pinned control/reviewed-candidate.json and receives injected workspace/checkpoint
ports. It imports pure validation from the documented candidate-generation index
and reviewed-candidate-contract; application state changes stay in its command.
The provider remains disabled in the container. Scope is advertised explicitly as
reviewed-softmax-one-candidate after real qualification, never generic execution.

Reviewed intake verification also requires ordinary single-link Workspace files and the pinned independent oracle bytes. Explicit feedback rechecks the source and original frozen store after queue completion; neither a matching patch nor a completed test alone establishes a settled round.
