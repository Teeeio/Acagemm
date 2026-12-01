# Agent credential persistence and launch projection

`createAgentConnectionsStore({file})` provides private `read()` and
`write(document)` ports for the versioned connection document. Only adapters
and the injected application service may consume its credential-bearing output.
The file is separate from Mission state and nonsecret Agent preferences. The
normal location is `<testerHome>/data/agent-connections.json`.

Missing files read as null. Invalid JSON/schema, symlinks, non-files, files over
8 MiB and read failures produce fixed `AGENT_CONNECTION_STORAGE_INVALID` errors.
Writes validate current retained data before replacing it through a unique
same-directory temporary file created with `mode:0600`, `flag:wx`, then atomic
rename. Windows access failures receive bounded retries. Node file modes do not
claim Windows ACL isolation. Corrupt retained files are never automatically
repaired or overwritten. One Runtime serializes writes; no Mission Repository
lock, cross-process credential manager, or host Agent configuration edit is added.

`resolveAgentConnectionEnvironment({file,environment,connectionId,model})`
returns only an environment object. An absent selection and existing fixed or
simulation contexts preserve the input object without credential I/O. Ordinary
selection validates connection/model membership in the retained directory,
forces `claude-code`, and projects the fixed base URL, model and selected key
in memory. DeepSeek uses `ANTHROPIC_AUTH_TOKEN` with empty `ANTHROPIC_API_KEY`;
other routes use the inverse. OAuth is explicitly empty, default Opus/Sonnet/Haiku
mappings equal the selected model, and Bedrock/Vertex/Foundry switches equal `0`.
This prevents unrelated host routes from supplying fallback configuration.

Call projection before Provider client construction, and never log, serialize or
return the resulting environment through HTTP. No network or model probe occurs.
Targeted verification: `node tests/agent-connections-test.mjs`.
