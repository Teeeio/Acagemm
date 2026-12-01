# Queue backend hotplug behavior check

Run `node tests/queue-backend-hotplug-test.mjs`.

This CPU-only check uses the real file-backed operator queue with injected backend
ports. It covers independent idle-backend replacement/removal during another
backend's active task, target-backend busy refusals, unsettled raw I/O after a
terminal reconciliation, released-backend replacement, persisted backend routing
across restart, missing-backend refusal, and legacy rows. It also binds original
payloads/deadlines and keeps terminal history after removal.

All tasks retain the existing single global execution slot. The test starts no
Runtime, Agent CLI, model, device process, or GPU work and grants no hardware or
performance qualification.
