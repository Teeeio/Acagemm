# Agent backend inspector

`createAgentBackendInspector({environment,platform,statImpl,realpathImpl,whereImpl,nodeExecutable})`
returns `{discover}`. `discover()` asynchronously returns both supported entries:

```js
{id, label, available, reason, command, authenticationChecked: false}
```

IDs are `claude-code` and `codex-cli`; labels are `Claude Code` and `Codex CLI`.
An unavailable entry has a specific reason and `command:null`. An available entry
has a physical absolute path and `reason:null`. For the npm Codex JS layout,
`command` identifies the JS entry after both the Node launcher and script have
been checked. This display value does not rewrite the execution configuration.

Explicit `CLAUDE_COMMAND` / `CODEX_COMMAND` overrides take precedence. Invalid
explicit paths never fall back to a different default CLI. Otherwise discovery
checks PATH files and Windows `.exe` / `.cmd` entries. Windows npm resolution
reuses the public `resolveCliInvocation` contract. File stat and physical-path
ports are synchronous metadata operations. The default path port uses native
realpath normalization, including Windows short-path aliases.

Only file metadata and bounded Windows `where.exe` lookup are allowed. Lookup
uses an absolute system executable, no shell, a 2-second timeout, a 64-KiB output
limit, and a minimal PATH/system environment. It never runs a CLI command,
reads credential files or model keys, calls a network service, authenticates,
or starts an inference. `authenticationChecked` is always false. Entry presence
is installation metadata, not proof of authentication or successful model use.

The composition root injects `inspector.discover` into the Agent settings
service's optional `discoverBackends` port. Without the port, the old DTO is
unchanged. With it, unavailable entries are not selectable; switching to one
is rejected before persistence. A saved unavailable mode remains visible and
may still receive model-field edits without silently changing the mode.

Necessary checks:

- `node tests/agent-backend-discovery-test.mjs`
- `node tests/agent-settings-test.mjs`
- `node tests/agent-settings-tui-test.mjs`

The composition's real App selection path is additionally covered by
`tests/execution-backend-selection-tui-test.mjs`. These checks use temporary
metadata, injected services and bounded Ink rendering; no model or GPU is used.
