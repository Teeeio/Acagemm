# Execution Settings TUI Test

This targeted test drives real S/Shift+E keyboard navigation with injected model and
execution services. It covers backend/Python selection, metadata-only inspection,
CPU-only and hardware-policy failures, preserved edits, revision conflict refresh,
pending-versus-effective display and read-only small viewports. E remains normal
credential input on the provider connection form.

The production-client admission fixture supplies fake API ports and a frozen
hardware-disabled launch environment. An iterate request must fail before intake
or reference dispatch; generation-only reaches only the reference endpoint and
does not call Doctor. Existing Mission execution mode remains unchanged when a
new form receives a generation-only default.

Run `node tests/execution-settings-tui-test.mjs`. No real Runtime, provider,
hardware, model call or package installation is required. Backend software
inspection, configuration storage and cold-start identity have separate targeted
tests at their owning modules.
