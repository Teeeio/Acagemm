# Agent settings HTTP adapter

`createAgentSettingsRoutes({json,readJson,agentSettings})` registers only
`GET /api/agent-settings` and `PATCH /api/agent-settings`. GET calls `read()`;
PATCH passes the existing bounded JSON body unchanged to `save()`. Both return
200 `{agentSettings: <application DTO>}`. Other methods and paths remain
unhandled. The composition root retains common HTTP errors and mutation locking.

This route has no filesystem, Provider, authentication, or workflow dependency.
Configuration validation, revision checks and read-only policy are application
and pure-contract responsibilities.

POST /api/agent-settings/apply-admission accepts an empty body and forwards prepareApplication. It returns {application:{ready,pendingReason?}} under the existing Mission writer. Only the owning client may decide to stop and relaunch its empty Runtime.
