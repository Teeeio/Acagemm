# Runtime Maintenance Service Contract

Owns the runtime-mode-dependent state policy formerly hidden in state-store loading.
`project({ state, runtimeMode })` returns `{ state, changed }` using only the
reference-fixture Benchmark/Agent in-memory projection. It does not run Knowledge
maintenance, adoption, source binding or workspace/device effects. A real `cli_`
run and a task-backed Benchmark remain excluded from fixture simulation.

`advance({ state, runtimeMode, projected = false })` returns `{ state, changed }`.
`projected: true` skips reference observation already committed by the lifecycle;
the default preserves the original combined entry and ordering.

It preserves the existing order: Knowledge maintenance, eligible policy adoption,
reference-fixture Benchmark projection, then reference-fixture Agent projection.
Managed three-layer Projects remain owned by repository adoption; fixture projection
must never advance a real `cli_` run. Fixed Profile, Gate and evidence rules are
unchanged and delegated to the injected domain operations.

All dependencies are state-only ports: `isManagedWorkspaceRuntimeMode`,
`runKnowledgeMaintenance`, `runAutomaticAdoption`, `isMaximizeMission`,
`refreshReferenceBenchmark`, and `refreshReferenceAgent`. The service does not
load/save state, operate workspaces or launch Agents. Both entries are invoked only by the explicit/background advancement pipeline,
never a snapshot query. The pipeline may always observe reference progression,
including paused or shared-device busy turns; it gates the policy `advance` entry
with original budget/release and shared-resource admission.

Verification: `test:runtime-maintenance-service`, `test:smoke`, `test:journal`.

Best source binding runs through pure `bindAutomaticBestCandidate(state)` after policy adoption and before reference Benchmark projection. Its return value contributes to `changed`; rebinding the same manifest/test run is a no-op. The local server wraps the repository and policy adoption ports too, so same-tick round archival cannot discard the source reference. No filesystem reader is added to this service.

A terminal Benchmark observed with `experienceCollectionPending: true` cannot
trigger policy adoption or Knowledge maintenance. The guarded Benchmark phase
settles collection first; a later advancement may adopt using the unchanged Gate.
This keeps the completed evidence stage observable instead of publishing during
the same observation pass. Source binding remains a pure state operation.
