# Agent settings application service

`createAgentSettingsService({store,effective,disabledReason,discoverBackends})` receives the
startup-frozen nonsecret effective configuration and a persistence port.
`read()` returns `{settings,revision,effective,restartRequired,editable,disabledReason}`.
No saved file uses the effective configuration as the editable default;
unsupported read-only runtime modes use `claude-code` in that default while
retaining their real mode in `effective`. Restart requirement compares the four
requested configuration fields for editable deployments; read-only deployments
always report `restartRequired:false` and do not read stored preferences. Invalid
or older ordinary-mode preferences therefore cannot change a fixed run's display.
With optional `discoverBackends`, `read()` and successful `save()` also return fresh `backends` installation metadata. The composition root owns the inspector injection. Without that port the original DTO is unchanged. Entry discovery never runs a CLI, reads credentials or verifies authentication.

`save({settings,expectedRevision})` fully replaces the saved configuration.
Unknown fields, invalid settings and malformed revisions return 400. A stale
revision returns 409 `AGENT_SETTINGS_REVISION_CONFLICT`; a read-only deployment
returns 403 `AGENT_SETTINGS_READ_ONLY`. Save operations share an internal Promise
queue so revision checking and persistence remain ordered, independently of the
composition root's existing HTTP lock. There is no nested State Repository lock.

Saving never changes the effective configuration, runtime mode, task, Agent,
Mission clock, hardware or credentials. Only a later ordinary startup applies
the new settings. Query and save results return fresh DTO copies.

prepareApplication({}) uses injected readRuntime/readTasks/beginApplication ports. Only a completely empty Runtime admits automatic restart; any Mission or task yields a pending reason. The HTTP composition holds the existing writer for this check and temporarily rejects subsequent writes. Read-only contexts reject before these ports run.

The optional backend inspector is `createAgentBackendInspector({environment,platform,statImpl,realpathImpl,whereImpl,nodeExecutable})` in `agent-backend-inspector.mjs`. `discover()` returns Claude Code and Codex CLI entries with `{id,label,available,reason,command,authenticationChecked:false}`. It uses file metadata and bounded Windows where.exe lookup, then the public CLI invocation resolver. Explicit invalid commands do not fall back to another PATH command. Native or shim paths are physical paths; npm JS launchers expose their JS entry only after checking both Node and JS exist.

With discovery, switching the saved mode to an unavailable entry returns 400 `AGENT_BACKEND_UNAVAILABLE` before persistence. Changing model fields while retaining the current saved mode is allowed even when that CLI is now missing; the saved unavailable mode is never silently replaced. Revision, running mode and Mission clocks remain untouched on refusal. Discovery results affect available form choices, not authentication or model-service setup.
