# Baseline Materializer Contract

`validateBaselineRunPy(runPy,{allowExternalImports=false,requireGeneratedTests=false})`
performs the existing static reference structure and import checks. It requires
`get_inputs`, `run` and `reference`, plus `get_test_cases` and
`get_benchmark_inputs` when generated tests are required. Candidate references,
FlashInfer imports and undeclared runtime dependencies retain their refusals.

The complete standalone directive `from __future__ import annotations` is an
explicit exception to the runtime import check. Horizontal token spacing, an
optional trailing comment and LF/CRLF line endings are accepted. Other future
names, aliases, name lists, parenthesized forms, ordinary `import __future__`,
and appended statements do not receive this exception. The module is not added
to the general import allowlist. Other source lines still pass through the same
dependency check.

Validation creates a local scan string only; `runPy` is never changed.
`materializeBaselineSource({mission,source,matrix,body})` retains the complete
supplied/Agent-produced source and its existing materialization report/provenance.
Syntax execution, byte limits, original semantic/test binding, resource release,
correctness, measurement and publication remain their existing caller contracts.
This static exception neither calls a model nor establishes execution evidence.

Nearest verification: `node tests/baseline-materializer-test.mjs`. Its retained
failure header, unchanged-byte assertion and negative import/function/candidate
cases execute no Python, Agent, model or hardware.
