# Agent settings persistence and launch adapter

`createAgentSettingsStore({file})` provides asynchronous `read()` and
`write(document)` for `{schemaVersion:1, revision, settings}`. Revision is a
nonnegative safe integer. Missing files read as `null`; invalid, oversized or
non-file data produces `AGENT_SETTINGS_STORAGE_INVALID`. Reads do not repair
or overwrite retained data. Writes validate current data before writing a unique
same-directory temporary file and atomically renaming it. Windows access errors
receive bounded retries. No credentials belong in this closed document schema.

The application serializes revision checks and writes. This adapter does not
import Mission storage or acquire a State Repository lock. One product Runtime
owns a configured settings file; cross-process writers are not supported.

`resolveAgentSettingsLaunch({file,environment})` returns
`{environment,settings,revision}`. Ordinary launches read retained settings and
apply them before the child Runtime imports Provider clients. Missing settings
retain the input environment. A selected connectionId is resolved through agent-connections-store before launch; credentials remain in memory and in their separate user-owned file. Read-only modes ignore the file entirely and keep
their original environment. Invalid stored data blocks ordinary launch.

The adapter performs only bounded configuration filesystem work. It never
probes CLI authentication, calls a provider, or starts or stops a process.
