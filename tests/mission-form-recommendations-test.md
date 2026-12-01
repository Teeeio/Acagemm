# Mission Form Recommendations Test

## Scope

`mission-form-recommendations-test.mjs` verifies the pure generic form contract:
new drafts receive editable test recommendations; existing drafts and imported
specifications receive no implicit backfill. The explicit recommendation action
fills empty test inputs while preserving nonempty and invalid user values.

## Inputs and Outputs

Inputs are in-memory form drafts and canonical fixed operator matrices. The test
checks frozen generic specification output, output-dtype tolerance selection,
required/recommended row metadata and unchanged semantic and shape validation.
It prints one success line or fails with an assertion.

## Invariants

- New defaults retain 24 cases and minimal, representative, boundary and ragged
  coverage, with deterministic generation and the existing standard measurement
  values: 50 warmups, 200 samples, 0.02 settling tolerance and at most 8 settlements.
- Recommendations never invent semantics, tensor identities, concrete benchmark
  shapes or a primary profile. Only declared output dtypes enter the frozen
  per-dtype tolerance map.
- Explicit per-dtype inheritance and user edits are preserved. Invalid input
  stays invalid. A standard label requires matching measurement values.
- Required markers are semantic metadata independent of current validity;
  fixed Profile matrices and spec-file inputs keep their original values.

## Verification

Run `node tests/mission-form-recommendations-test.mjs`. This test performs no
filesystem mutation, HTTP, model, process or hardware execution. Ink rendering
and keyboard integration remain covered by the nearest TUI form tests.
