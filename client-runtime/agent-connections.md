# Agent connection contracts

Pure closed contracts for `deepseek`, `anthropic` and `anthropic-compatible`.
`agentConnectionProviders` supplies `id`, `name`, default `baseUrl`,
`customBaseUrl` and its adapter alias `requiresBaseUrl`. Fixed Providers cannot
change endpoints. Custom URLs require HTTPS or loopback HTTP, with no userinfo,
query, fragment, whitespace or backslash. Credentials are nonempty printable
ASCII strings up to 4096 characters and cannot occur inside a public base URL.

`normalizeAgentConnectionRequest({providerId,apiKey,baseUrl?})` returns the
validated private request. `normalizeAgentConnectionModel({id,name})` validates
IDs of at most 128 characters using letters, numbers, `.`, `_`, `:`, `/`, `-`.
The model-list contract is nonempty, unique and limited to 200 entries. Display
names are bounded and cannot contain control characters.

Private records contain `id`, `providerId`, `name`, `baseUrl`, `apiKey`, `models`
and ISO `lastCheckedAt`. Versioned documents contain `schemaVersion:1`, a safe
nonnegative `revision`, and at most 32 connections with unique IDs and routes.
`publicAgentConnection(record)` constructs a fresh explicit allowlist DTO with
`hasApiKey:true`; it never returns the key, its suffix, or a masked fragment.
Keys echoed by model IDs or names are rejected. `agentConnectionCatalogFailure`
maps upstream failures to fixed Chinese messages without retaining their bodies.

These functions perform no I/O. A directory read proves only that the directory
was readable; it grants no generation, tool, model-availability or hardware verdict.
Targeted verification: `node tests/agent-connections-test.mjs`.
