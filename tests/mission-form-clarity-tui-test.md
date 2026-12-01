# Mission Form Clarity TUI Test

Run `node tests/mission-form-clarity-tui-test.mjs`.

The test renders the actual `CreateMissionForm` with real Ink and the existing
`mission-form` / `mission-configuration` projections. It checks:

- Required labels keep `* 必填` after filling and outside focus. Missing and
  invalid required values retain visible `待填` / `无效` text without ANSI color.
- Optional material input shows `可选` and never acquires a required marker.
- Actual recommended seed/case values show `推荐`; focused detail says they are
  editable. A custom seed is not labelled as a recommendation.
- The fill-missing action and test summary use their own help text. The action's
  key bar says `[Enter] 补齐推荐`, and neither row becomes a required input.
- Physical frames and key bars fit 80×24, 100×30 and the tested 48×24 narrow
  viewport. An explicitly blank legacy fixture remains blank.

This is a rendering and projection check. It does not start a Runtime, call HTTP,
write persisted application state, fill a user's saved draft, invoke a model or
execute operator code on hardware. It does not establish model or operator
quality. Actual publication of the default test specification is covered by the
separate immutable Windows bundle smoke.
