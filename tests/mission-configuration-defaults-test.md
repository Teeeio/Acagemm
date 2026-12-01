# Mission configuration recommendations verification

Runs the real compact configuration action and form serializer. Checks that
explicit recommendation fills only blanks, preserves invalid and custom inputs,
does not invent semantics/shapes, and puts concrete defaults into the original
testSpec. Review must show actual values and only declared output dtype entries.
CPU only; no runtime, model, or hardware call. Run
`node tests/mission-configuration-defaults-test.mjs`.
