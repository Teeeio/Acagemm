# JumpServer connection prerequisites (not executed)

No PuTTY window, connection profile, worker, SSH channel or forwarding rule was
started/configured during this boundary change. The current transport stays
blocked. Browser login does not provide a reusable native PuTTY SSH connection.

## Nonsecret fields

| Field | Current evidence / missing value |
| --- | --- |
| Bastion endpoint | bastion.aiops.baai.ac.cn, SSH port 2224; earlier approved credential-disabled handshake reached JumpServer and stopped at strict host-key trust. |
| Asset | Parent ordinary Web UI observation: bm-ctyun-wq-zone1-d-910b4-64g-0-10, IP 10.0.0.10. |
| Asset account | Parent UI displays new-root(root); actual username root. Automatic direct-account authorization remains to be verified. |
| JumpServer username | Unknown here; the user supplies their own ordinary login name locally. No password or token is needed in chat. |
| Bastion SSH public hostkey | Independently trusted algorithm + SHA256 fingerprint for this exact endpoint are still missing. |
| Native client | Earlier local audit found PuTTY/Plink 0.80. No native upstream was running at that time; that is a timestamped observation, not current connection proof. |
| Server version | UI reported v4.10.18; the deployed Koko binary/version and its effective policy have not been established. |
| Container | Full ID/name in DEPLOYMENT.md; actual image/UID/mount evidence is still required for the new boundary. |

The parent stopped after a tool denied access to the account menu. This module
does not retry that action or use another route to obtain credentials.

## Correct identity and sharing limitation

JumpServer documents direct asset login as a compound SSH username
`JMS_USER@ASSET_ACCOUNT@ASSET_IP`. A duplicate asset IP can require an
interactive selection, and an account requiring manual target credentials does
not establish an unattended exec route.
[Official direct-login guide](https://www.jumpserver.com/blog/connecting-via-ssh-terminal).

Use the same direct-asset identity for upstream and downstream. Do not assume
a prior interactive menu selection carries into each new exec channel.
Upstream Koko source is a reference, not installed-version proof:
[v4.10.14 SSH handler](https://github.com/jumpserver/koko/blob/v4.10.14/pkg/handler/server_ssh.go#L348-L532)
and [v3.10.22 handler](https://github.com/jumpserver/koko/blob/v3.10.22/pkg/handler/server_ssh.go#L398-L466).
Actual installed channel behavior must be tested.

After hostkey verification and a separate decision to connect, this is a
one-time interactive login **template only**:

```powershell
$jmsUser = Read-Host 'JumpServer login name'
& 'C:\Program Files\PuTTY\putty.exe' -ssh -P 2224 -l "${jmsUser}@root@10.0.0.10" -share -a -x -noagent bastion.aiops.baai.ac.cn
```

Enter credentials/MFA only in the normal authentication UI. This template has
no password argument, persistent saved session, agent forwarding or X11
forwarding. It has not been run.

The implemented downstream uses the same logical host/port and compound
username, checks -shareexists, then applies the fail-closed sharing parameters
in [STDIO.md](STDIO.md). Its raw endpoint is deliberately unusable loopback:0,
with an exit-only proxy; no new bastion connection/authentication is allowed
if sharing vanishes. This phase did not invoke it or modify saved settings.

## Trustworthy first hostkey verification

Obtain the SSH **public** key algorithm and SHA256 fingerprint independently
from the bastion operator/provider for bastion.aiops.baai.ac.cn:2224. A trusted,
already authenticated HTTPS administration page is usable only if it clearly
identifies that exact bastion SSH service and supplies operator-controlled key
data. The asset page's hostkey for 10.0.0.10 is a different SSH endpoint and
cannot establish this bastion's key. Availability of such a page is not known;
do not seek a restricted account menu or export login cookies.

An administrator can compute a fingerprint from the actual bastion SSH
public-key file with `ssh-keygen -lf <public-key-file>.pub -E sha256` and convey
the public result over an authenticated channel. The file path and key are not
known here. No private key should be read or transmitted.

Compare algorithm and full fingerprint to PuTTY's first-connection prompt,
then accept/cache only if they match. A mismatch or unavailable trusted
fingerprint remains blocked. An unauthenticated ssh-keyscan or the
fingerprint observed in a failed handshake is not an independent trust anchor.
See [PuTTY hostkey verification](https://the.earth.li/~sgtatham/putty/0.80/htmldoc/Chapter2.html#gs-hostkey).

## Required harmless route acceptance before deployment

The preferred future shape is
`SSH remote exec -> docker exec -i <exact full container ID> -> node worker --stdio`.
The --stdio worker and bounded client are implemented. This route must not be replaced by
a public TCP listener or an assumed Unix-socket-forwarding capability. Do not
use `docker exec -t` or request an SSH PTY for a framed data protocol.

With the exact authorized route/container and after deployment inspection,
record all of these outcomes using a fixed harmless probe (no arbitrary-command
RPC exposed to candidate callers):

1. Compound username resolves uniquely to the intended asset/account for each
   exec channel, under the installed Koko binary and actual permissions.
2. Non-PTY stdin bytes round-trip exactly, including multiple chunks and EOF.
3. stdout and stderr stay separate; remote nonzero exit status is preserved.
4. Two sequential shared exec channels target the same intended asset/container.
5. Upstream loss fails closed; no fresh authentication, fallback route or second
   task is silently started.
6. Disconnect/cancel/reconnect preserve original requestId and supervisor
   release semantics; channel closure alone cannot settle a running task.

A successful echo is insufficient for stream framing, stderr and exit-status
claims. Only after these probes and exact container admission can worker launch and
real device acceptance proceed. No such native probe was run in this
boundary phase.

The single prepared two-channel command and nonsecret connection-file fields
are in [STDIO.md](STDIO.md). It has not been run.
