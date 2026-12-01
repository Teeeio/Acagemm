# Ascend attempt isolation: fixed CPU feasibility probe

## Delivery r2: independent-review repair, pending re-review

Revision r1 Library file `libfile_7921d07055e48191a993c566d115fd07` is retained
but must not be executed. Its direct-parent-only permission check allowed a
root-owned 0755 parent beneath a higher non-sticky 0777 ancestor. That higher
ancestor could permit directory replacement before ordinary-path writes.

Revision r2 checks the complete existing chain **from / downward**, before any
source read, directory creation or child launch: each component must be a real
nonsymlink directory owned by UID 0 with no group/other write bits. Sticky 1777,
group-writable 0775, non-root-owned read-only directories, missing/unreadable
components and symlinks are rejected. Private setup checks again, through the
created run directory, before reading its before.json or mounting. Observed
path/device/inode/owner/mode records are included in a successful probe report.
A failing ancestor is reported; no existing permissions are repaired.

This is the full-trusted-ancestor-chain strategy, not an FD-anchored filesystem.
It assumes root/privileged administrators do not replace directories or mounts
concurrently. It does not defend against hostile privileged peers. The existing
private propagation, nonrecursive binds and bind-readonly remount remain unchanged.
No deletion or parent-namespace unmount is added.

The r2 private ZIP freezes the runtime script, original CPU test sources, this
review guide, commands, SHA256SUMS and local verification. Protocol schema remains
v1; deliveryRevision is r2. The native target directory/command stays the explicitly
approved one. If r1 staging already occupies it, stop without replacement or
cleanup; a different destination would require a newly reviewed, pinned revision.

Parent-process exit cleanup, namespace-wide release, syscall/namespace escape,
NPU access and arbitrary-candidate confinement still lack native acceptance.
Neither this repair nor passing fixed-checker CPU tests enables candidates.


Status: **implemented locally; native probe not executed**. This is a diagnostic,
not an execution backend or a candidate admission receipt. Production keeps the
approved-existing-instance candidate path blocked. No new queue or scheduler is
introduced; no shared supervisor/composition file changes in this increment.

## Existing implementation and observed prerequisites

The repository's Linux path in `local-c500-service-client.mjs` uses the existing
supervisor with a detached process group. Its task preparation executor shares
that lifecycle. `posix-process-supervisor.md` explicitly excludes filesystem and
network isolation. `experiment-storage.mjs` provides path checks, not a kernel
boundary. A scoped source search found no existing unshare/setpriv, mount namespace
or equivalent Linux filesystem backend to reuse.

Parent-supplied native **read-only** inventory reports:
util-linux 2.37.2 at /usr/bin/{unshare,setpriv,mount,prlimit};
Python 3.11.15 at /usr/local/python3.11.15/bin/python3;
kernel 5.15.0-25-generic aarch64; bwrap absent; root effective identity;
CapPrm/CapEff/CapBnd=000001ffffffffff, CapInh/CapAmb=0;
NoNewPrivs=0, Seccomp=0, AppArmor unconfined; user namespaces enabled.
Evidence supplied by the parent:
`attempt-tools-readonly-20261011-1025/tool-state.json`,
`container-config.log`, `exit.status=0`.
These facts are attributed to that inventory, not a probe executed by this task.
Tool presence and generous privileges do not establish candidate confinement.

## Public diagnostic interfaces

- `inspect-attempt-prerequisites.py --project-root PATH`: read-only stdlib
  metadata inventory, always isolationProven=false and ready=false. Does not
  execute utilities, import torch or open accelerator devices.
- `attempt-cpu-probe.py --probe-root PATH`: pure dry plan, including exact
  structured unshare and setpriv argv; no filesystem effects.
- Add `--execute-cpu-probe` only for separately approved native execution.
  Requires the already observed Linux/root/Python path and version. It accepts
  no candidate, shell, tool path, environment override, device or custom command.
- `--_stage` is private to the fixed probe. It refuses a matching parent
  namespace or shared/slave propagation before its first mount.

The probe now accepts exactly one run path supplied by the parent:
`/public-flash/wzp/acagemm-ascend910b-20261010-1146/tilelang-replica-20261011-0713/attempt-isolation-probe-20261011-01/attempt-cpu-probe-run-01`.
Its complete existing ancestor chain, from / through its deployment parent,
must consist of root-owned real directories with no group/world write bit.
Sticky directories are not exempt. The run directory must not exist. Every other
run path is rejected, including siblings. Missing prerequisites fail; the probe
never fixes existing directory permissions, installs software, edits accounts,
or changes the existing container's settings.

## Command prepared for independent review — do not execute automatically

The parent identified the existing project root as `/public-flash/wzp/acagemm-ascend910b-20261010-1146/tilelang-replica-20261011-0713`.
The older `product-native-20261011-0817/src` has only three earlier files and
must not be treated as a deployment of this module. A private Library ZIP stages
only the standalone probe and review metadata in the new directory
`/public-flash/wzp/acagemm-ascend910b-20261010-1146/tilelang-replica-20261011-0713/attempt-isolation-probe-20261011-01`. It has no repository, Node, model, accelerator or Python-package
dependency. Existing directories and files must not be overwritten or deleted.

After staging and hash verification, the exact proposed CPU command is:

```sh
/usr/local/python3.11.15/bin/python3 -I -S -B '/public-flash/wzp/acagemm-ascend910b-20261010-1146/tilelang-replica-20261011-0713/attempt-isolation-probe-20261011-01/attempt-cpu-probe.py' --probe-root '/public-flash/wzp/acagemm-ascend910b-20261010-1146/tilelang-replica-20261011-0713/attempt-isolation-probe-20261011-01/attempt-cpu-probe-run-01' --execute-cpu-probe
```

Removing `--execute-cpu-probe` produces a dry plan only. Staging and native
execution have not occurred here. The full command, pinned file hashes, expected
write scope, dependency prerequisites and exit codes are packaged in the Library
archive's README.md and MANIFEST.json. Independent safety review and any required
approval still precede native execution; do not infer them from this delivery.
The parent must use only its already authorized existing container channel.

The command makes persistent writes only in that exclusive fresh child directory:
a source copy, before/result JSON, parent sentinel, bounded child logs, an empty
rootfs mountpoint and one private work directory. It retains these files on
success/failure and never overwrites or recursively removes an existing directory.
The work directory alone is chowned to numeric UID/GID 65534 **for the probe**.
No existing account or device permissions change.

## Child-only operations and expected proof

The parent takes its identity/capability/namespace/mount snapshot, then starts a
new owned session with the fixed unshare argv. unshare makes new mount, PID, IPC,
network and UTS namespaces and sets private propagation. The setup child verifies
this before mounting. Inside that namespace it builds a small tmpfs root, binds
system resources read-only (non-recursively), mounts a fresh read-only proc, binds
only its private work directory writable and remounts the root read-only.

CPU-only resources are /usr and existing /bin, /sbin, /lib, /lib64 (or their
original symlinks), plus /etc/ld.so.cache if present. This intentionally conservative
diagnostic allows the known Python and util-linux dynamic dependencies without
guessing the actual loader layout; missing nested mounts/dependencies fail.
It exposes no /public-flash, /run, /home, /root, /sys or host /dev.
The new /dev is empty. /tmp points into private /work.
Mount uses internal operations and -n to disable mount-table updates.

The child chroots, changes cwd to /work, closes inherited setup descriptors,
applies CPU/file/descriptor limits, then uses setpriv to drop all real/effective/
saved IDs to 65534, clear supplementary groups, drop inheritable/ambient/bounding
capabilities, set no-new-privs and restore the parent-death KILL signal after
credential changes. It execs only the embedded fixed stdlib checker with -I -S -B.
The parent remains root for the existing trusted worker/driver preflight.

Expected native checks:
1. All four UID/GID values 65534, empty groups, all five capability sets zero,
   NoNewPrivs=1.
2. Five namespace identities differ from the parent; checker is PID 1 in its
   private PID namespace.
3. Root and read-only sentinel reject writes with EROFS; DAC deliberately permits
   those test writes. The only writable visible mount is private /work.
4. Private work write succeeds; host control/project trees and devices are absent.
5. Parent identity/capabilities/namespaces/mount digest and parent sentinel remain
   unchanged after the child exits.

The parent waits up to 45 seconds. Timeout signals only the verified group of its
new session with KILL, then waits at most five more seconds. This fixed diagnostic
is not a general supervisor or hostile-descendant release receipt. Unknown release
or failure never grants candidate admission. Result remains ready=false,
publishable=false, hardwareProbed=false, isolationProven=false even if
probePassed=true. Mount namespaces disappear when their last member exits; no
parent-namespace unmount/cleanup command is issued.

## Proposed production connection after native CPU proof

Reuse the original queue, execution package, independent oracle, test tool and
supervisor. The next narrow adapter must wrap the existing supervisor's Linux
child launch with **structured argv**, not an arbitrary shell runner environment.
It needs exact package/admission digest, attempt identity/deadline and verified
per-attempt namespace/drop configuration; it must supply a kernel-observed launch
receipt to the existing admission and release logic.

The trusted worker and driver qualification remain outside the candidate child.
Expose the frozen runner, candidate and oracle package bytes read-only. Make only
a dedicated per-attempt scratch/output/cache tree writable. Keep task.json,
claims, exit records, execution journal, package admission files and all other
Mission workspaces outside the child. Trusted parent validation must ingest the
result after execution; do not let the candidate forge the supervisor receipt.
Workspace/candidate evidence bindings and the existing Gate remain mandatory.

This probe does not implement that production launch adapter. Before enabling it,
resolve namespace re-entry/new user-namespace and mount escape restrictions,
same-UID interference, writable code loading, syscall policy, driver ioctl access,
bounded logs/resources and namespace-wide cancellation/release. The existing
process-group assumption alone does not prove containment of arbitrary candidates.

## NPU resource requirements still to verify

For the selected physical NPU, the official Ascend Docker Runtime guide lists the
selected /dev/davinciX and manager resources /dev/davinci_manager,
/dev/devmm_svm and /dev/hisi_hdc. Their actual presence, major/minor, ownership,
mode and any required supplementary groups must be read from this exact container.
Map only the allocated device and demonstrated necessary control nodes, not the
entire host /dev. NPU opens/ioctls may require read-write access; calling devices
“read-only resources” would be misleading. No chmod, mknod or broad privileged
grant is proposed.

Read-only userspace dependencies must be resolved from the installed interpreter,
torch/torch_npu, selected CANN/toolkit/OPP and compiler versions: Python prefix,
actual package location, dynamic libraries, toolkit/OPP/config files and driver
libraries. The guide identifies /usr/local/Ascend/driver/{lib64,include},
/usr/local/dcmi and npu-smi as driver resources; not every candidate needs every
listed utility. Do not guess version compatibility or copy all of /usr into the
production boundary solely because the CPU diagnostic uses it.
Redirect proven runtime/compile caches and logs to private attempt paths.
Existing device permissions must support the chosen non-root identity; probe UID
65534 is not a selected NPU identity. If access fails, report the missing grant.

After a separately approved CPU probe passes, further native acceptance still
requires actual confined torch_npu initialization, frozen correctness matrices
against the independent oracle, synchronized NPU timing, environment manifest,
cancellation/release and the original full Mission/Gate path. No simulated result
substitutes for those checks.

## Primary API sources checked

- [util-linux v2.37.2 unshare](https://raw.githubusercontent.com/util-linux/util-linux/v2.37.2/sys-utils/unshare.1.adoc):
  namespace/propagation/fork/kill-child behavior; waiting unshare ignores TERM.
- [util-linux v2.37.2 setpriv](https://raw.githubusercontent.com/util-linux/util-linux/v2.37.2/sys-utils/setpriv.1.adoc):
  capability/credential options and restoring parent-death signal after changes.
- [util-linux v2.37.2 mount](https://raw.githubusercontent.com/util-linux/util-linux/v2.37.2/sys-utils/mount.8.adoc)
  and [libmount context](https://raw.githubusercontent.com/util-linux/util-linux/v2.37.2/libmount/src/context.c):
  nonrecursive binds, VFS read-only remount, no helper and no mount-table updates.
- [Linux no_new_privs](https://www.kernel.org/doc/html/latest/userspace-api/no_new_privs.html):
  privilege restriction survives exec; it alone is not a filesystem boundary.
- [Ascend Docker Runtime 5.0.0.2 guide, table 8-6](https://www.hiascend.com/doc_center/source/zh/mindx-dl/500/dockerruntime/dockerruntimeug/MindX%20DL%205.0.0.2%20Ascend%20Docker%20Runtime%20%E7%94%A8%E6%88%B7%E6%8C%87%E5%8D%97%2001.pdf):
  device and driver resource baseline, subject to the actual installed stack.
