# Execution Settings Component

`ExecutionSettings.mjs` renders an injected settings document, local editing
state, optional CPU metadata inspection and viewport. It performs no HTTP,
filesystem, process, model or device operations; App owns those service calls.

The panel separates current effective configuration from pending settings.
Opening the configuration triggers App's bounded metadata discovery. Backend
arrows cycle only available choices; selecting NVIDIA fills the recommended CUDA
Python and Python arrows cycle only usable environments. An explicit path requires
fresh discovery before saving GPU settings. Unavailable reasons remain visible,
and an unavailable saved choice is preserved until the user changes it. A failed
refresh discards stale availability while retaining edits. Software inspection reports
CPU-only Torch, CUDA build metadata, Triton/compiler availability and host hardware
policy without granting device qualification. PgUp/PgDn exposes details in a
small viewport. Enter invokes the selected inspect action or saves settings;
Ctrl+S saves from any field, consistently with Agent and Mission configuration.
uppercase I is available outside the Python text row.
Short windows show only the focused field; Tab/arrow navigation still reaches all
four rows. The key bar reserves Enter/save and Esc before secondary hints, and
PgUp/PgDn retains access to metadata notes. Single-line projections remove terminal
controls and fold line breaks without changing saved settings or source details.

Save failures preserve edits. A document declaring `hotApplySupported: true`
shows “保存并应用”; its `application.status` reports `applied` or `pending`.
An applied save updates the current effective row from the returned DTO and
requires no restart. A pending save preserves the requested settings, displays
the target backend's busy reason, and asks for another save after release; other
backends' active work does not imply this target is busy. Documents without
this capability keep their existing restart wording. Saving does not change
existing Mission mode or start generation. Host hardware disable
policy stays read-only. Mission configuration can open this page directly as its
first action and return with its draft and focus unchanged. New-Mission defaults
are provided by the form; existing Mission/draft values are not changed here.

Verification: `node tests/execution-settings-tui-test.mjs`,
`node tests/execution-backend-selection-tui-test.mjs`, and
`node tests/execution-hot-apply-tui-test.mjs` use fake services and real
Ink input. They do not install packages or run hardware/model checks.
