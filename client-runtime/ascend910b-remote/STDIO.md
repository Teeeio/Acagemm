# Stdio worker handoff

## Transport and durable recovery

Wire format is four-byte unsigned big-endian length followed by exact UTF-8 JSON.
Zero, oversized, malformed, truncated and unsolicited/wrong-identity frames fail.
Maximum payload is 16 MiB; I/O deadlines are bounded to 120 seconds. Partial
request frames have an independent total deadline of 30 seconds and idle timeout
of 10 seconds. The total clock starts at the first byte and is never reset by
subsequent chunks; both reset only after a complete frame. Only one call is outstanding per client.
The server applies transport backpressure without introducing a test scheduler.

Each envelope retains protocol/workerId/controllerId/callId/method/args.
Submit additionally requires original requestId and missionId. Effect RPCs
fsync a project-owned intent before dispatch, then atomically publish a bounded
response. Same callId+bytes can read a settled response; different bytes conflict.
An intent without a response returns ASCEND_RPC_OUTCOME_UNKNOWN, never executes
again. Read-only RPCs create no journal or task state.

New client/worker processes load the same original package/task files. After
lost submit: call findByRequestId(originalRequestId, originalMissionId,
originalPayload). A matching task is the continuation; an absent task is not
proof that an unclosed earlier process cannot still submit. Confirm channel
process-lock admission and reconcile unresolved journal/backend evidence before
an explicitly authorized retry. No automatic replay is supplied. Existing
backend idempotency remains an additional safeguard.

A persisted owner pins config digest, exact container/image, project root and
worker/controller identity. A fresh inspection may renew the evidence lease
without changing config. Existing matching state is resumed, never reset.
Malformed/partial/legacy/foreign owner records fail closed.

The CLI's fixed Python stdlib helper uses flock(LOCK_EX|LOCK_NB), keeps that
descriptor across exec into Node, and never deletes the lock file. Node verifies
the exact file/inode, whole-file exclusive lock and owning PID in Linux fdinfo
at startup and each RPC admission. No general command is accepted by RPC.
Kernel/source reference: [Linux fdinfo lock records](https://docs.kernel.org/filesystems/proc.html).
Actual kernel/NFS lock behavior still needs native verification; an unsupported
or unverifiable lock blocks. A supervisor/task may outlive the channel; that
does not change resourceRelease.

## Sharing without another authentication

The interactive upstream login remains the user's normal PuTTY login using
JMS_USER@root@10.0.0.10 at bastion.aiops.baai.ac.cn:2224. Do not export browser
sessions, passwords or hostkeys. See CONNECTION.md.

Before each launch it reads only three nonsecret settings flags: whether
Default Settings contains port forwarding or logging, and whether a saved
127.0.0.1 session could replace the raw target. Unknown/unsafe flags block
without modifying settings. This also prevents inherited defaults from opening
unrequested listeners or log files. No hostkey, keyfile or credential is read.

The downstream adapter uses -- no saved-profile mutation:

- -shareexists for the exact logical host/port and compound username.
- -share -batch -T -noagent -a -x for the subsequent non-PTY channel.
- -loghost pins the existing bastion sharing identity; the raw endpoint is
  deliberately 127.0.0.1 port 0, never the bastion.
- -proxycmd is fixed to `cmd.exe /d /c exit 125`. A new transport exits locally.
  Even a pre-existing proxy exclusion can only bypass it toward unusable
  loopback port 0; it cannot reach the bastion or authenticate again.

This closes the gap where upstream disappears after a successful precheck.
Missing sharing returns ASCEND_SSH_SHARED_CONNECTION_MISSING. Changed defaults
that prevent sharing result in failure; the module never repairs settings or
tries another client/route. It opens no local/server listener.

This ordering was checked in the official
[PuTTY 0.80 source archive](https://the.earth.li/~sgtatham/putty/0.80/putty-src.zip):
ssh/ssh.c uses ssh_hostport_setup (including loghost) for sharing before
name_lookup/new_connection; cmdline.c assigns PROXY_CMD; proxy/proxy.c can bypass
a proxy for excluded destinations, hence the separate unusable raw endpoint.
The source was read, not executed/installed. Installed-client behavior is still
an explicit acceptance item.
[PuTTY loghost/proxy options](https://the.earth.li/~sgtatham/putty/0.80/htmldoc/Chapter3.html).

## One harmless probe after login and target inventory

Prepare a local nonsecret connection JSON:

```json
{
  "plinkPath": "C:\\Program Files\\PuTTY\\plink.exe",
  "host": "bastion.aiops.baai.ac.cn",
  "port": 2224,
  "jmsUser": "REPLACE_WITH_YOUR_LOGIN_NAME",
  "assetUser": "root",
  "assetIp": "10.0.0.10"
}
```

Prepare the reviewed deployment JSON from deployment.example.json using actual
container image and UID observations. Use the actually observed absolute
Python executable path inside the container. No password, key or token goes
into either JSON.

**Template only, not run here:**

```powershell
node client-runtime/ascend910b-remote/channel-probe.mjs ./connection.local.json ./deployment.reviewed.json /observed/python
```

That one invocation opens two sequential shared exec channels. Each invokes
only `docker exec -i --user <UID> <full pinned ID> <observed Python> -I -B -c <fixed probe>`.
No PTY, worker, model, GPU or NPU is started. It sends binary stdin including
NUL/non-UTF8 bytes, checks exact stdout echo, independent known stderr and remote
exit 23. A banner, transformed byte, merged stderr, dropped stdin, wrong exit or
second-channel failure blocks. Success emits the complete receipt and derived
transport fields to stdout with ready/deviceProbed/liveHardware/publishable=false.

The operator independently reviews and pins this receipt into fresh trusted
inspection; the probe does not modify inspection/config or turn on a worker.
A successful stream test does not inspect the container's filesystem boundary.
Its exact-target Docker operation depends on the independently inspected target.

## Worker startup and composition

Requires existing Linux Node and Python (with fcntl), reviewed source mounted
read-only at project/source, control files mounted read-only, and all required
project directories. No dependency is downloaded or installed. The container's
actual environment still needs the original explicit accelerator permission and
observed compatible version pins. Do not invent versions to make admission pass.

Inside that already authorized/inspected container, the CLI contract is:

```sh
node "$PROJECT/source/client-runtime/ascend910b-remote/serve.mjs" --check \
  "$PROJECT/control/deployment.json" "$CONFIG_SHA256" \
  "$PROJECT/control/inspection.json" "$INSPECTION_SHA256"

node "$PROJECT/source/client-runtime/ascend910b-remote/serve.mjs" --stdio \
  "$PROJECT/control/deployment.json" "$CONFIG_SHA256" \
  "$PROJECT/control/inspection.json" "$INSPECTION_SHA256"
```

--stdio emits only framed responses on stdout, no startup JSON or banner.
The parent bootstrap and lock helper preserve all three streams. stderr contains
bounded codes; the client drains it up to 64 KiB and fails on overflow. EOF,
timeout or any child exit is channel state, never correctness/success/release.

For Windows integration, call connectSharedStdio with connection/deployment,
the observed absolute nodeExecutable, and SHA256 pins for the actual config
and inspection bytes. It builds only the fixed exact-container worker command,
then returns the existing package/service ports. User-supplied command strings,
alternate container names, interactive authentication, tunneling and TCP
listeners are not accepted. Shared composition can use the README snippet.

Native acceptance must still test process lock release/reconnect, lost-channel
reconciliation and real supervisor cancellation in addition to device
qualification. Current CPU evidence includes two fresh Node processes over real
OS pipes and original durable backend task files, but no Linux flock, SSH,
container, compiler or accelerator execution.
