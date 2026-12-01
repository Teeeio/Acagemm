# Provider model-directory adapter

`createAgentProviderCatalog({fetchImpl?,timeoutMs?})` exposes `discover(privateRequest)`
and returns only normalized `{id,name}` models. DeepSeek uses the fixed
`GET https://api.deepseek.com/models` endpoint with Bearer authentication;
Anthropic uses `GET https://api.anthropic.com/v1/models`, `x-api-key`, and
`anthropic-version:2023-06-01`. Custom Anthropic routes append `/v1/models`, or
only `/models` when the base already ends in `/v1`.

One deadline, at most 10 seconds, covers both response headers and the complete
body. `redirect:error` prevents forwarding credentials to a redirect target.
Decoded body input is bounded to 256 KiB, directories to 200 unique models;
empty, malformed, oversized or credential-echoing responses fail closed. No
remote body, status text, network error detail, credential or key suffix enters
errors. Every outgoing failure has a fixed Chinese message and typed code.

Anthropic display names use `display_name`, then `name`, then ID. DeepSeek uses
`name` first, following its [official model-directory schema](https://api-docs.deepseek.com/api/list-models/).
No model IDs are hardcoded. Per-model protocol metadata is not a generation
qualification and does not change the directory-only result contract. This
adapter starts no completion, Agent session, subprocess, Mission or device work.

Targeted verification uses fake fetch and local HTTP fixtures only:
`node tests/agent-connections-test.mjs`.
