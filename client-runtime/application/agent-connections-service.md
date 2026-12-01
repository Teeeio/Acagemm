# Agent connections application service

`createAgentConnectionsService({store,catalog,disabledReason,newId,now?})`
provides `read()`, `connect(body)` and `refresh(id,{})`. `newId` is a host-injected
identity factory; `now` returns a canonical UTC ISO timestamp and defaults to
the current time. No storage, HTTP, Provider implementation, Mission state or
credential manager is imported by this module.

Reads return `{providers,connections,editable,disabledReason}` with public
connection DTOs only. A read-only context returns no saved connections and
rejects writes before body validation, storage or network calls. Normal commands
are serialized within one service instance, independently of Mission locks.

Connect accepts only `{providerId,apiKey,baseUrl?}`. It validates retained storage,
reads the Provider model directory, and only then persists the credential and
directory. Successful reconnection to the same Provider/base route retains its
ID. A failed connection or refresh preserves all prior credential/file bytes and
the last successful directory. Refresh accepts an existing ID and an empty body,
reusing its private key without exposing it. Every persistence increments the
revision. Directory errors are normalized again at the service boundary.

Success means the directory read passed; it does not mark generation usable,
start or stop an Agent, select an active connection, change a Mission, or grant
hardware access. Targeted verification: `node tests/agent-connections-test.mjs`.
