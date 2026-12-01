# Unified Windows Entry Verification

`node tests/windows-local-gpu-entry-test.mjs` imports only the launcher's pure
argument/environment helpers. It proves start.cmd is the only CMD template and
the only one selected for distribution. Unified start defaults to generate-only,
permits saved TUI GPU preferences without another entry, and retains ordinary
Agent settings precedence. Old codex/local-gpu/demo modes are rejected, and the
maintenance check still disables hardware without starting a Runtime;
home, port, retained interpreter and storage identities stay unchanged. It checks
bounded argument refusal, case-insensitive PATH deduplication, the CMD's quoted
bundled executable and absence of arbitrary shell-argument forwarding. No product
Runtime, model, Python, GPU, task, user artifact or dependency installation runs.
