# Main Round Orchestration Service Contract

Starts one main Agent round in fixed order: runtime capability description, preflight, rejected-candidate workspace recovery, strict artifact admission, recovery event/audit projection, then Agent round launch.

Input is `{ state, goal, retryMode? }`; output is the updated state. A blocked preflight returns the original state without recovery or launch. Runtime, workspace, event, audit, and Agent effects are injected; the service does not persist state or depend on HTTP/TUI modules.

## Research advisory delivery

`start` accepts the selected advisory material and its injection identity. When preflight blocks the
start it emits `research.advisory_preflight_blocked` and returns the state unchanged: the material is not
consumed, not marked submitted, and remains available for a later attempt. On success the advisory travels
to the Agent round, which renders it through the untrusted-advisory boundary and binds its digest to the
new Agent run; only that binding counts as a submission.

The internal `candidateGenerationOnly` option is forwarded only to Round
Preflight and Agent Round. These services require a resolved result with completed
experience collection. Recovery, artifact admission and checkpoint preparation
remain in their original order. The flag never enters Agent/model input and
never changes Mission execution mode or test admission.


After rejected-source rollback, the existing recovery service may restore a
qualified correct reference source when no accepted best exists. It verifies the
immutable source before the Agent baseline checkpoint. The resulting reference
selection and actual runtime Agent budget cap are passed to AgentRound; no new
round or Mission clock is allocated by restoration.
