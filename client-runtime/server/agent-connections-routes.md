# Agent connection HTTP routes

`createAgentConnectionsRoutes({json,readJson,agentConnections})` adapts an injected
application service and returns an async route handler with the standard
`{request,response,url}` context and handled boolean.

- `GET /api/agent-connections` returns `{agentConnections: DTO}`.
- `POST /api/agent-connections/connect` accepts `{providerId,apiKey,baseUrl?}`
  and returns `{connection: publicDTO}` after a successful directory read/save.
- `POST /api/agent-connections/:id/models` accepts `{}` and returns the refreshed
  `{connection: publicDTO}`. It starts no generation.

All successes use 200. Validation, fixed-context refusal, directory I/O, secret
projection, and storage are owned by the application/adapter layers. The
composition root must keep existing local Host/Origin, mutation and bounded
body protections before dispatch. Public responses contain neither credentials
nor credential suffixes. Targeted verification: `node tests/agent-connections-test.mjs`.
