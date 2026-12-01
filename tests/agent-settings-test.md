# Agent settings verification

Run `node tests/agent-settings-test.mjs`. The suite uses owned temporary files,
an ephemeral loopback HTTP listener and the actual settings contract, adapter,
service and route. It covers next-launch persistence, unchanged current effective
configuration, malformed input without input echo, corruption preservation,
stale concurrent revisions, empty-model clearing, read-only launch and query
isolation from both corrupt and ordinary retained preferences, 403 save refusal,
manifest-only experiment protection,
and GET/PATCH DTO routing. It never reads real credentials or invokes a Provider,
CLI or hardware. These checks do not establish model availability or successful
generation on another machine.
