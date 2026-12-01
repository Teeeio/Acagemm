# Execution Settings Storage And Launch

`createExecutionSettingsStore({file})` exposes `read()` and `write(document)` for
the exact document `{schemaVersion:1,revision,settings}`. Revision is a nonnegative
safe integer. Writes use a private exclusive temporary file, fsync and atomic
rename, with bounded Windows sharing retries. Corrupt or non-ordinary retained
files are never replaced. Optimistic revision admission belongs to the calling
application service; this adapter owns atomic file replacement only.

`resolveExecutionSettingsLaunch({file,environment=process.env,rootDir})` returns
`{environment,settings,revision,configurationDigest}`. Fixed contexts ignore the
saved file. Missing/fixed documents return the original environment, revision zero
and null digest. Only a saved ordinary document applies preferences and injects
`OPERATOR_EXECUTION_CONFIG_DIGEST`, binding backend, resolved Python and retained
hardware-disable status. Old no-document instances keep their original identity.
No launch preference mutates a Mission, clears hardware disable or proves a GPU.
