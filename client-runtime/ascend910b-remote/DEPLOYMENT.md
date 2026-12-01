# Deployment evidence and boundary

This contract gates the dedicated worker before service launch or any package/
device effect. It creates no container, directory, mount, connection or device
permission. Any mismatch is blocked with a typed error. Do not weaken admission
to fit a pre-existing container; report the mismatch for an explicitly approved
operator decision.

Default requirements below describe the restricted-container policy. The explicit
[approved-existing-instance policy](PRODUCTION.md#approved-existing-container)
can instead admit the exact existing instance for trusted preflight/recovery,
with candidate execution blocked and actual risks exposed. It is not equivalent
to the restricted policy and does not alter host/container permissions.

## Current authorized target, configurable product

This work item names container
`8e134b328e21945c0fedd0bf92350ee9d07c1d791485b596fb40da031d90ae88`,
name `acagemm-tilelang-replica-20261011-0713`. The complete ID, exact name and
observed image ID are deployment inputs, not hardcoded validator constants.
A different deployment needs its own authorization and pinned inspection.

The approved host write parent for this deployment is `/public-flash/wzp`.
Choose a fresh child, not that parent or an existing runtime. It must have
the same canonical path inside the container and be a private bind of exactly
that host child. The [example](deployment.example.json) is a review template,
not a performed deployment; image and UID are unknown until inspected.

## Config and trust inputs

Config schema: `operator-studio.ascend-deployment/v1`. Only these keys are
accepted: schema, workerId, controllerId, container{id,name,image},
approvedHostRoot, hostProjectRoot, projectRoot, uid,
readOnlyBinds[{source,destination}], transport{kind,state}, optional
policy{kind,snapshotDigest,candidateExecution}. The optional policy is defined in
PRODUCTION.md; unknown policy kinds or candidateExecution other than blocked fail.
Paths are canonical absolute ASCII Linux paths. Full 64-hex container ID and
sha256 image ID are required. UID must be a nonnegative integer. Unknown keys
including commands are rejected.

The operator pins the exact SHA256 of config and inspection bytes independently
of the candidate/package. A digest checks integrity, not authorship: candidate
JSON, an untrusted caller's `verified=true`, or a fixture is not inspection.
Under the default restricted policy, both bounded regular files must be under the separately mounted read-only
`control` directory, with no symlinks or hard links. Production loads through
`loadDeploymentGuard`; observation injection is a trusted testing seam.

The guard requires an inspection no more than five minutes old at startup;
the inspection's absolute lease must be at most one hour. Each RPC reads native
process/mount/path state again. Lease expiration stops new execution; recovery
operations retain original identities and still recheck boundaries. No renewal endpoint or stale-owner deletion is supplied. Stdio reconnect can
resume only a matching v2 owner after fresh inspection and an exclusive process
lock; see STDIO.md.

## Required trusted inspection

Inspection schema: `operator-studio.ascend-inspection/v1`.

| Field | Required evidence |
| --- | --- |
| inspectedAt / expiresAt | Actual collection time and finite lease, ISO timestamps. |
| inspect | Actual exact-target Docker inspect object: Id, Name, Image, State.Running/Pid, HostConfig and complete Mounts. Do not replace it with a model-generated summary. |
| host.bootId | Host `/proc/sys/kernel/random/boot_id`. |
| host.namespaces | Host `/proc/self/ns/{mnt,pid,net}` link identities from the same collection. |
| namespaces | Target init process `/proc/<inspect.State.Pid>/ns/{mnt,pid,net}`; must differ from host namespaces. |
| containerInitStartTicks | Field 22 of host `/proc/<inspect.State.Pid>/stat`, as a decimal string, used with boot ID to detect PID reuse. |
| host.project | path, realPath, covering mountPoint, mountinfo root, device major:minor, statDevice decimal st_dev, fsType and source for the actual host project child. |
| transport | Confirmed route: verified=true and SHA256 receiptDigest of independently reviewed successful route evidence. Socket routes pin socketPath. Stdio routes pin containerId and framing=length-prefixed-json/v1, with stdinRoundTrip/stderrSeparate/nonzeroExit/twoChannels/shareOnly all true. Unconfirmed routes need no fabricated receipt. |

Collection belongs to the authorized host operator/inspection channel. This
worker has no Docker socket, Docker CLI, host shell or inspection collector.
Read-only host inventory, if separately authorized, must select the complete
container ID and capture realpath/stat/mountinfo/namespaces in one bounded
observation. Never substitute the name of whichever container happens to match
a loose search. Protect the collected evidence and digests from candidate writes.

## Enforced comparisons

The worker requires Linux and the configured UID in all four real/effective/
saved/filesystem UID fields. Host and container boot IDs, init start time and
live mount/PID/network namespaces must match the inspection. Docker inspect
must show running=true, PID>1, read-only rootfs, private PID/IPC, network=none,
Privileged=false, CapDrop=ALL, no added capability, no-new-privileges and no
unconfined security option. Live capabilities Eff/Prm/Bnd must be zero,
NoNewPrivs=1 and Seccomp=2.

Only the exact project bind is writable in inspect Mounts; all other binds
must be explicitly allowlisted read-only. Anonymous volumes, parent-wide binds,
shared propagation and Docker sockets are rejected. Source and control require
separate read-only binds at their exact project paths. Live mountinfo must
agree: rootfs read-only, exact project mount writable, source/control read-only.
Writable /dev, /dev/shm, /tmp, /etc/hosts and any other regular-file storage
outside the project fail. Only proc at /proc and devpts at /dev/pts are exempt
kernel interfaces. The checks do not claim these interfaces are immutable.

For physical binding, compute
`host.project.root + relative(host.project.mountPoint, hostProjectRoot)`.
The container mount's root, major:minor, source and filesystem type must match.
Mutable directory st_dev must match the host project's decimal st_dev and
each must resolve onto that exact container mount. This prevents merely naming
a path under the right prefix while mapping a different export or filesystem.

Every ancestor is lstat-checked before realpath; symlinks, non-directories,
foreign owners and escaped realpaths fail. Project and worker directories must
be private (no group/other mode bits). On initial guard creation all mutable
role directories must already exist and be empty. The root may contain these
role directories and read-only source/control material. Used task/owner state
is retained. Fresh startup refuses it; stdio reconnect requires the same pinned
v2 owner plus fresh native checks and process lock, never a reset.

These are admission and recurring observation checks, not a kernel sandbox by
themselves or proof against a compromised host administrator. The host must
actually enforce the pinned mount/capability/network policy. A concurrent
privileged remount and paths changed after an observation remain OS-boundary
concerns; CPU port tests do not certify hostile-code containment. Actual NPU
device-node exposure and compatible driver mounts also need operator inspection.

## Derived directories and environment

All roots are fixed children of projectRoot:

| Child | Use |
| --- | --- |
| work | Worker cwd and Ascend work path |
| worker | Durable owner record, Unix socket, runtime directory |
| packages | Existing immutable package store and prepared adapter artifacts |
| tasks | Existing serialized backend/supervisor task files |
| logs | Ascend process logs |
| tmp | TMPDIR/TMP/TEMP |
| home | HOME and XDG config/data/state |
| cache | XDG/npm/Torch extensions/Torch/Ascend compiler caches |
| source | Read-only full repository used by composition |
| control | Read-only deployment config and trusted inspection |

Caches and environment redirection are defense in depth. The read-only
filesystem and enforced mount boundary are required even if a dependency
ignores these variables. No version pin, PATH, compiler or driver setting is
invented. The existing accelerator resolver still requires explicit permission
and actually observed compatible versions.

## Transport and acceptance

`transport={kind:"ssh-exec-stdio",state:"unconfirmed"}` keeps the implemented
stdio transport disabled until actual route acceptance. Its execution check
returns ASCEND_REMOTE_TRANSPORT_UNVERIFIED. Changing state alone cannot pass:
the exact container, framing and all channel checks must be present in the
independently pinned inspection receipt. See [stdio guide](STDIO.md).

The older private Unix-socket HTTP route can only launch if explicitly selected
and backed by a pinned successful receipt. Such a receipt has not been
collected. Generic SSH TCP forwarding support does not prove stream-local
forwarding, socket reachability or installed Koko compatibility.

After a real boundary check, separate acceptance must verify channel semantics,
read-only source identity, installed Node/Python/CANN/torch_npu/toolchain,
actual NPU enumeration and qualification, supervised compile/load, independent
oracle correctness, NPU event timing, cancel/release and full Mission/Gate.
Never promote CPU observations into live or publishable evidence.
