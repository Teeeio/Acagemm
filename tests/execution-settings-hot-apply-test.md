# Execution settings hot application checks

Run `node tests/execution-settings-hot-apply-test.mjs`.

CPU-only injected storage, metadata and application ports cover immediate idle
application, saved-but-pending busy application, explicit retry, unchanged clock
fixtures, pending GPU selection from generate-only, serialization through the
application effect, legacy DTO compatibility, host disable and unexpected hook
failure after the original save. Read and admission never call the application
port. This is service-contract verification; no model, Runtime, supervisor,
device qualification or GPU task starts.
