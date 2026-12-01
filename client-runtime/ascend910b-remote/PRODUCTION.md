# Production Runtime opt-in

The existing Production API now selects these remote ports before constructing a
local adapter/backend when both explicit settings are present:

```powershell
$env:OPERATOR_TEST_BACKEND = 'local-ascend910b'
$env:OPERATOR_ASCEND_REMOTE_CONFIG = '<absolute local configuration JSON>'
$env:OPERATOR_ASCEND_REMOTE_CONFIG_SHA256 = 'sha256:<digest of exact local bytes>'
npm run tester:ascend910b
```

Do not run this command until the authorized shared login and native deployment
receipts exist. No SSH was run by the CPU verification. Without the remote config,
the existing local selection remains unchanged. Conflicting mock/simulation/CPU
or arbitrary-runner switches are rejected, not silently preferred.

Local JSON schema is `operator-studio.ascend-remote-runtime/v1`, with only:
- `schema`;
- `connection`: the existing explicit PuTTY connection object documented in CONNECTION.md;
- `deployment`: exact complete deployment config, including any approved-instance policy;
- `nodeExecutable`: observed absolute container Node executable;
- `configDigest`, `inspectionDigest`: independently pinned SHA-256 of the remote
  `control/deployment.json` and `control/inspection.json` bytes.

The local JSON has its own SHA-256 setting. The deployment object selects the
fixed worker command, while the worker validates the independently pinned remote
files and identities. This configuration is authority supplied by the operator;
a candidate must not author or refresh it.

Runtime startup, health/runtime GETs and Mission preflight GETs open no channel.
They report cached target readiness (maximum 30 seconds), invalidate it after
channel closure, and do not manufacture qualification from configuration.
Explicit Doctor calls `POST /api/runtime/target/preflight` with `{}`. The response
is `{targetQualification}`, including exact-device qualification and the inspected
`isolation` policy; its failure remains ready=false. The endpoint cannot submit a
candidate or advance a Mission. OPERATOR_HARDWARE_DISABLED=1 blocks connection and
qualification before spawning Plink.

The normal start admission, package preparer, package import routes and existing
operator-test queue use remote environment/package/service ports. Candidate
execution remains guarded on the worker for every effect. A generate-only
Mission skips test-backend readiness. There is no alternate workflow, scheduler,
budget, Gate or publication authority.

The Runtime can create a new channel on the next explicit port call after closure.
It never replays the failed RPC. Reconcile the original request/payload/task and
deadline using the original queue. Closing the Runtime/channel is not cancellation
or resource-release evidence. Doctor/runtime reuse also distinguishes local and
remote descriptors and the exact local remoteConfigDigest.

## Approved existing container

A separate deployment policy supports the already approved container without
falsely describing it as unprivileged/read-only:

```json
{
  "kind": "approved-existing-instance",
  "snapshotDigest": "sha256:<independently approved actual instance snapshot>",
  "candidateExecution": "blocked"
}
```

This object is the optional deployment `policy`. It cannot enable candidate code.
Omitting policy keeps the existing restricted-container requirements.

`approved-instance.mjs: approvedInstanceDigest({config,inspection,observation})`
hashes the complete actual Docker HostConfig/Mounts, exact container identity/UID
and native process capabilities/no-new-privileges/seccomp. The operator must
review actual observations before pinning this value. Also pin
`inspection.nativeMountinfoDigest` to SHA-256 of the exact native mountinfo bytes.
Every admission rechecks live namespaces, capabilities, mount table, real paths
and physical host project mapping. Namespace pins must be actual host/container
identities; if PID namespace is shared, the live check reads the inspected Docker
init PID instead of pretending container PID 1 is its init.

The policy can accept a broader existing parent bind, but only reports it as
observed configuration. It still verifies that project directories physically map
to the approved host child and are private, non-symlinked and owner-matched.
Source/control are byte/path-pinned under this policy, not claimed to be mounted
read-only. Config/digest pins and path validation are not OS isolation.

Trusted transport, qualification, package ingestion, reads, cancel and recovery
are available. Compile/load/test/advance/admission effects return
`ASCEND_CANDIDATE_WRITE_BOUNDARY_UNENFORCED`. Doctor exposes enforced=false,
candidateExecutionAllowed=false and risks including privileged-container,
writable-container-rootfs, nonzero-process-capabilities, outside-project writable
storage and host namespaces when actually observed.

A privileged process may remount filesystems or access host devices; a writable
rootfs or broad writable host mount permits writes beyond the experiment root.
HOME/cache redirection does not prevent that. The current implementation cannot
execute arbitrary candidates in such an instance while claiming project-only
writes. The feasible current boundary is trusted preflight/recovery only.
Candidate execution needs a separately authorized, actually enforced process
write boundary. This change does not install one, change container settings,
expand host authorization, or mark the blocked state as ready.

## Remaining native sequence (not performed)

1. Read the exact approved container ID/name/image and actual Docker HostConfig,
   mounts, host/container namespaces, init start, physical project and process
   security. Do not synthesize missing values.
2. Reuse the already authorized shared PuTTY login. Run the harmless two-channel
   probe described in STDIO.md, then pin its real receipt. No fallback login.
3. In that exact container with pre-existing project directories and source:
   `node source/client-runtime/ascend910b-remote/serve.mjs --check CONFIG_PATH CONFIG_SHA256 INSPECTION_PATH INSPECTION_SHA256`.
   ready=false is expected: boundary/channel checks alone are not NPU qualification.
4. Pin the local Runtime JSON; launch the existing product entry above; run Doctor.
   It reports observed CANN/torch_npu/toolchain/device qualification or the exact
   dependency/device failure. Under the unconfined approved policy it remains
   blocked for candidate execution even if the trusted device probe succeeds.
5. Native flock/NFS behavior, SSH/Koko stdin/stderr/exit semantics, actual NPU
   compile/load/correctness/synchronized timing, running recovery/cancel/release
   and the full original Mission/Gate remain acceptance work after their
   prerequisites are satisfied.

CPU verification covers actual Production API selection, injected Doctor,
slow-frame total and idle deadlines, exact-instance drift, and actual Windows
CPU process-tree disconnect/reconnect/cancel with original supervisor exit
receipts. It proves neither Linux locks nor Koko nor hardware compatibility.
