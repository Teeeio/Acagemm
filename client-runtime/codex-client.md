# Codex CLI Client Contract

Main iteration starts may pass `resumeSourceRunId` with `resumeThreadId`.
The source run must be released and match the Mission, Workspace and session.
Requested identity is stored separately; only stream events set observed
`threadId`. A missing/different resumed identity yields
`AGENT_SESSION_RESUME_*`, never a silent fresh start. Runtime pauses the Mission.
The existing Mission-scoped Codex home preserves native conversation files.

Adapter for the locally configured Codex CLI. It owns CLI probes, process startup,
JSONL event capture, atomic per-run records and bounded process-tree cancellation.
It does not own Mission persistence, candidate adoption, Gate or hardware tests.

## Public API

`createCodexClient(options)` returns describe, preflight, start, readRun,
readEvents, cancel, eventText and configuration metadata. Existing start inputs
and provider CLI arguments remain compatible. Records now use schemaVersion 2
and preserve runId, missionId, workspace, threadId and event path, adding
`process.{pid,ownerPid,instanceId,exitedAt,exitCode,signal}` and resourceRelease.

- start creates a process in the requested isolated workspace. On Unix it creates
  a dedicated process group; Windows processes remain hidden.
- Optional `executionDeadlineAt` is the host's frozen absolute UTC deadline. Invalid
  or expired values reject before provider startup; null/absent preserves legacy
  behavior. Run/process records retain the original timestamp. The existing Windows
  Job supervisor receives it and checks it independently of Runtime projection;
  matching ready/terminal receipts are verified with `assertJobDeadlineEvidence`.
  A verified `deadlineCancellation` supplies `cancelReason=budget_exceeded` and
  the existing `diagnostics.cancellation.context`, including the actual trigger time.
  Explicit cancellation, owner loss and earlier provider failures retain priority;
  a successful turn remains logically completed. Release still requires the Job's
  actual process census, independently of the deadline trigger.
  The legacy POSIX Codex process-group path retains the timestamp but has no
  independent supervisor deadline loop: cancellation there still needs the Runtime
  owner to run its existing budget check. This change does not claim parity there.
- Each run is pointed at a Codex home the adapter owns
  (`<bridgeDir>/codex-home/<missionId>`), scoped to the Mission so `exec resume`
  still finds the home that created its thread. Codex assembles a run's
  instructions from that home as well as from the workspace, and
  `--ignore-user-config` covers `config.toml` only: measured on codex-cli 0.155.0
  a run carrying that flag still received the host home's `AGENTS.md` verbatim.
  A Mission Agent must read its own workspace's conventions, so the isolated home
  carries the provider credential and nothing else — no host `AGENTS.md`, config,
  skills or plugins. Records expose `codexHome`, `codexHomeIsolated` and
  `codexHomeSeededCredentials` so the inheritance question is auditable.
  `OPERATOR_CODEX_ISOLATE_HOME=0` (or `createCodexClient({ isolateCodexHome: false })`)
  runs against the host home unchanged; a per-run `environment.CODEX_HOME` names an
  operator-owned home that this adapter neither seeds nor cleans.
- Model selection is explicit and does not edit host configuration: `createCodexClient({ model })`
  wins over `OPERATOR_CODEX_MODEL`, which wins over legacy `CODEX_MODEL`. The
  shared-GPU acceptance harness defaults to `gpt-5.6-sol`; set
  `OPERATOR_CODEX_MODEL=gpt-5.5` when that lower-cost model is preferred.
- readRun/readEvents inspect records only. They never start, kill, repair or
  rewrite a run. An active record without this adapter's live owner is projected
  as cancel_requested / CODEX_EXECUTION_OWNER_UNAVAILABLE. It is unsafe to signal
  a persisted PID that may have been reused; such recovery requires inspection.
- turn.completed records logical completion, not process release. Only child
  close and any required cancellation cleanup publish completed/cancelled/failed.
- `classifyCodexFailure` keeps upstream causes explicit: provider capacity is a
  bounded retryable condition (`CODEX_PROVIDER_CAPACITY`), while certificate
  trust failures are non-retryable under the same configuration
  (`CODEX_TLS_TRUST_FAILED`). The Agent Runtime stores this as
  `primaryFailure`; it never replaces the separate resource-release status.
- cancel(runId) persists intent before termination. Windows uses bounded taskkill
  /T, escalating to /F; if taskkill is denied, the live ChildProcess handle may
  receive a best-effort parent stop, but this never counts as tree termination.
  Unix sends SIGTERM then SIGKILL to the process group. Confirmed cancellation
  requires child close and process-tree cleanup evidence; an unverified Windows
  descendant remains quarantined as `CODEX_PROCESS_TREE_UNVERIFIED`.
  Failure to confirm before the deadline returns cancel_requested with explicit
  unconfirmed reason/nextAction and keeps the workspace blocked.
- Late events cannot overwrite an already confirmed process exit with a running
  snapshot. Writes are serialized and atomically renamed.

Cancellation grace/force waits default to 2 and 5 seconds; CLI termination requests
also have a force-wait timeout. logicalCleanupMs defaults to 15 seconds after a
turn.completed event so short-lived Windows PowerShell/tool descendants can drain
before cancellation is classified as unconfirmed. Options cancelGraceMs, cancelForceMs, logicalCleanupMs and
terminateProcessTree support bounded contract testing. Injected termination
returning success still requires an actual close event; a timeout is never proof.

Credential handling: errors and records use the existing redaction, and no
credential value is ever written to a record or a log. Isolation does place a
copy of the host home's `auth.json` (`HOST_CREDENTIAL_FILES`) inside the
adapter-owned home for as long as a run needs it, because Codex reads that
credential from `$CODEX_HOME` and has no environment equivalent. The file is
removed when the last live run of that Mission settles; the home itself stays,
because its session rollouts record what instructions a run actually received.
`hostCodexHome` (default `$CODEX_HOME`, else `~/.codex`) names the source and is
how a test keeps the developer's real credential out of the run.
The test-owned Node process tree is only a cancellation test, not a Codex/model run.

Tests:
`node tests/codex-runtime-test.mjs`
`node tests/codex-cancellation-test.mjs`
`node tests/codex-home-isolation-test.mjs`.
# Shared process boundary

Explicit AppContainer selection requires the shared Windows Job supervisor and
an operator-owned [execution plan](appcontainer-execution.md); disabling the Job
does not permit an ordinary-process fallback. Native argv and observed token
evidence pass through the same lower execution adapter as Claude and local tests.
Codex's own sandbox remains an additional provider boundary. No security settings
or historical evidence are upgraded by this configuration support.


Explicit reasoningEffort/serviceTier options (or OPERATOR_CODEX_REASONING_EFFORT /
OPERATOR_CODEX_SERVICE_TIER) become CLI -c values even with --ignore-user-config.
Run records retain modelRequest alongside raw provider events. Requested settings
are not evidence of actual provider routing. Missing options preserve defaults.
