# Pointwise guidance recall acceptance

`elementwise-guidance-recall-test.mjs` independently replays selected C6/C7 historical
inputs through the production knowledge import, fresh query, prepare, retrieval and
prompt formatter ports. The only repository mutation is an injected in-memory import.
No model, cloud connection, GPU, Runtime, Agent, queue or end-to-end test is started.

The old 18-item library and prior `recall-guidance-test.mjs` results stay intact. Five
new source-bound pointwise entries are imported into each isolated project store.
The complete original small source is recovered from a frozen bundle, a complete
seed snippet, or one exact successful Write in retained bounded JSONL. Text is never
executed. Each original input has a fixed byte count and SHA-256; all input and
production identities are read again before the unique report is written.

Acceptance has three real positive cases: current SiLU single-tile optimization,
initial exact bias GELU fusion and initial float32-rounded gated residual fusion.
Every selected identity must match an independent semantic expectation. The actual
formatted prompt must contain complete reviewed action/precondition/refusal/precision
parts and unchanged original source excerpts, within the existing 24 KiB prompt,
64 KiB context and 8192-byte/four-window source budgets.

Two real current fused GELU/gated sources have no measured committed candidate facts.
Their fresh stage must remain initial. Seed reconstruction refuses because the exact
source is different; future delta methods refuse because optimization is not yet
established. These zero-selection cases are reported as source-observation-only
unmet prerequisites, not usable current optimization. Explicit synthetic domain
phase fixtures separately check the two delta entries, without creating facts.

Counterfactuals test cross-operator identity, unknown/mismatching formula/spec/source,
approximate GELU, missing gated rounding, incompatible dtype and frozen layout,
broadcast/axis changes, conflicting source windows, unknown/repeated phase and
forbidden tile edits. A matching operator token never overrides another condition.
The material is explicitly hardware-portable; it gives no target qualification and
does not invent a hardware mismatch where no hardware condition was declared.
GELU's block-size-dependent warp threshold must remain an explicit tile-test
prerequisite. No recalled advice proves Agent adoption, device correctness or speedup.

After production and material identities are frozen, run one new report:

```text
node tests/elementwise-guidance-recall-test.mjs --output output/agent-capability-20261025/pointwise-knowledge-1/actual-pointwise-recall-1.json
```

The output uses exclusive creation and never overwrites an earlier attempt. Failed
assertions are preserved in that canonical JSON and produce exit code 1.
