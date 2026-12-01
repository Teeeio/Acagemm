# Reference Revalidation TUI Test

## Scope

`reference-revalidation-tui-test.mjs` drives the real Ink App with injected
Runtime/client ports. It checks a released reference validation failure, the
original run's revalidation command and the resulting review-only state.

## Invariants

- Current materializer validation errors remain visible in the Dashboard and H
  details while the iteration is paused and unstarted. A foreign preparation
  cannot supply current-run authority.
- Asynchronous preparation messages follow the current Mission/run snapshot.
  Request submission and HTTP 200 never become a successful reference verdict.
- Initial preparations do not claim that unstarted Mission/round clocks run.
- G reuses the original reference and sends its exact run, semantic and test
  specification identity. Provider/cancel/release failures do not use this path.
- Failed revalidation stays failed. Success shows V/Y without automatic
  confirmation, Mission resume, candidate generation, clock start or evidence.

## Verification

Run `node tests/reference-revalidation-tui-test.mjs`. All HTTP/model/process ports
are injected; the test performs no actual model call or hardware execution.
Server-side re-reading and artifact validation belong to the separate backend
integration check. `local-c500-tui-refresh-test.mjs` retains the existing refresh
ordering, no-op suppression and unmount lifecycle checks.
