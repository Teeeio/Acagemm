# Reference Revalidation Integration Test

Run `node tests/reference-revalidation-integration-test.mjs`.

The test embeds exact retained LayerNorm `run.py` and report bytes from the
`MIS_MVP5PRJ8` / `reference_14882df4-dba7-4791-8829-0762c27169c9` validation
failure. It checks their SHA-256 values before use. It never reads or changes the
user's live directory when run, and never executes Python or imports Torch.

The actual Agent Runtime reads the isolated copied files. Real loopback HTTP,
reference service, domain-created state and atomic test snapshot persistence
exercise revalidation. Every Provider method and the command-execution port
throws if called; the test requires zero such calls and an empty command journal.

The positive software fixture retains the original source bytes, including
`from __future__ import annotations`, but supplies an explicitly complete report
with `unsupported: []`. This is a separate validation fixture. The original
retained report has an unsupported-object field and is checked as a continued
failure; it is not relabelled as a successful user artifact.

Assertions cover original validation-failure history, same run/workspace/binding
and original deadline, unchanged main clocks and semantic/test contracts,
unconfirmed and unmeasured baseline state, source/report byte preservation,
undeclared imports and report-spec failures, and refusal of foreign identities,
source/workspace paths, contract drift, unreleased resources or extra payload keys.
These are CPU software checks, not model, operator-correctness or hardware evidence.
