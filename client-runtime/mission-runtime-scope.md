# Mission Runtime Scope Contract

`createMissionRuntimeScope({missionState,persistState})` is an infrastructure adapter
bound by the composition root. `run({state,missionId},operation)` supplies the
owner runtime view and returns its merged global state. `persist(view)` saves that
global state and returns the same owner's newly committed view to command callers.
Outside a scope, persistence keeps its original behavior.
`current()` returns the same owner's newest committed view, or null outside a
scope. Automatic reference startup uses it after a failed command response so
retained run/diagnostic/journal state is not overwritten by an older view.

The existing State Repository writer lock encloses every scope. The adapter adds
no scheduler or process. UI selection is preserved by the documented domain
view/merge ports; workspace, journal effects, evidence and original clocks stay
bound to the owner. Nested, closed or mismatched scopes fail with
`MISSION_RUNTIME_SCOPE_INVALID`. A late asynchronous save cannot borrow a later
Mission's context. Reads do not enter or mutate a scope.

Regression: `tests/multi-mission-runtime-test.mjs` combines real Agent parsing,
Git workspace, command journal, runtime pipeline and the shared CPU queue.
