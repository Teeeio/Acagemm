# Mission Control Routes Contract

Thin HTTP mapping to the injected Mission Control service. The composition root
owns request validation and the state writer lock; routes do not select Missions,
mutate persisted state or implement resource-release policy.

`POST /api/missions/:id/stop` decodes the ID and accepts an empty JSON object only
(an empty HTTP body is parsed by the existing JSON reader as `{}`). Null, arrays,
scalar bodies and objects with keys return `400 MISSION_STOP_BODY_INVALID` before
calling the service. It delegates `stopMission(id)` and returns the service's
status and `{state, resourceRelease}`, or its error payload. State retains the
original active Mission. The service owns ID/existence and cancellation rules.

`POST /api/actions/stop-mission` retains its existing active-Mission behavior and
response shape; it calls `stopMission()` without an ID. Run cancellation,
retirement, local-host recovery and human-feedback routes remain unchanged.
Unmatched routes return false. Errors from JSON parsing, ID decoding and the
application service propagate through the existing server error boundary.

Verification: `node tests/mission-control-service-test.mjs` exercises both real
route branches with injected resource ports, including an isolated active
Mission, background stop, invalid bodies, absent IDs and preserved budgets.
