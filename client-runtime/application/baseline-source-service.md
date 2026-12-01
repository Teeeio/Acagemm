# Baseline Source Service Contract

Selects authoritative, researched, or semantic-fallback baseline sources according to fixed-profile and strict-zero-source policy. Input `{ state, mission, reason }`; output `{ source, semanticFallback }`. Pure strategy only; no filesystem, persistence, or HTTP effects.

Fresh ordinary automatic selections include
`source.performanceBaselinePolicy='open-source-first-v2'` and a selection narrowed
by frozen semantics and hardware. This pure service has no target package inventory;
availability stays unknown until target metadata or actual version checks exist.
The declared selected library must supply the real performance operation.
Explicit Mission/upstream/oracle sources, fixed or strict
Profiles, and any already selected source retain their original policy.
The policy does not upgrade provenance, replace frozen bytes, or grant measured
correctness/performance evidence. See [`reference-preparation.md`](../reference-preparation.md).
