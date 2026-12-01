# Reference Preparation Command

`createReferencePreparationCommands({agentRuntime,artifactDirForMission,mkdir,path,
newId,readBaselineEnvironment?,now?,appendEvent?})` returns the `prepare-semantic-reference` registry entry.
It uses `tracksEffects:true`, `scope:'mission-runtime'`, and Mission/request identity
for existing journal idempotency.

Before any effect, `recordIntent` retains the original frozen snapshot, testSpec,
matrix, host command/effect IDs, unique runId, isolated artifact directory and one
absolute eight-minute preparation deadline. The existing Materializer starts with
`{state,mission,source,matrix,workspace,requestedRunId,preparationBinding}`. Its state
argument is a clone. The command owns no alternate Provider or workflow engine.
New intents read the injected metadata-only environment port once and freeze
`performanceBaselinePolicy='open-source-first-v2'` and the backend/semantic/
installed-provider selection in both binding and source. Prepared replay neither
rechecks inventory nor reselects providers. Canonical dual performance exports
keep one implementation across runners, independent of the correctness oracle.
Old v1 or policy-free intents replay unchanged; user references are excluded by admission.
Optional `continueOnReady:true` is frozen in that original binding and adds
`preparation.continuation:{status:'pending'}`. Omitted/false requests preserve
prepare-only behavior. Neither replay nor a repeated request can add permission.

Apply/replay revalidates original admission and immutable input, projects the
Materializer identity and explicit non-authoritative source, and records a start
event. It never changes Mission pause, main Agent state, testSpec, measurement,
candidate, original Mission clock or round clock. A failed released preparation
may be retried only under a new explicit request, retaining old attempt records.

The normal journal persists intent before effects and prepared payload before
state. A prepared replay does not rerun mkdir or Provider start. An unknown effect
without a prepared receipt retains the existing recovery barrier and is never
silently restarted; this module does not manufacture a not-started observation.

CPU verification uses `node tests/reference-preparation-test.mjs`; actual journal
recovery is also covered by the separate integration test, not by a model call.
