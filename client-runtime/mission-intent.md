# Mission Intent Contract

`evaluateMissionIntent(goal, mission, options?)` and
`assertMissionIntent(goal, mission, options?)` are pure input classification.
They recognize operator optimization and workflow actions; unsafe and clearly
unrelated text is rejected before acceptance. Missing-input errors name only
the absent operator or workflow action. They do not require duplicate shape,
metric or Gate declarations and do not replace their actual admission checks.

Free text must still establish both object and action using its text and the
existing declared-operator matching rule. A Mission title, operator field or
inferred objective alone cannot grant acceptance.

An optional `{structuredOperator}` is supplied only by Run Service after frozen
Mission/testSpec admission. It must match the Mission's declared operator and
supplies the operator object omitted by recommended or custom saved form goals,
without changing their original text. The workflow action must still appear in
the original goal; structured context cannot supply or infer an action.
Run Service additionally requires the effective goal to equal the saved goal;
arbitrary run overrides receive no context. Historical callers omitting options
retain free-text behavior, including the narrow English-generation refusal.

This module does not run an Agent, inspect a device, read a reference, persist a
Mission, validate semantics or change a Gate. `tests/mission-intent-test.mjs`
checks pure classification. `tests/run-service-test.mjs` checks the production
structured-draft orchestration with actual form serialization and CPU effect
ports; neither test invokes a model or a GPU workload.
