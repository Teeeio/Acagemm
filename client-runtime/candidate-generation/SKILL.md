---
name: operator-experiment
description: Submit one bounded operator optimization experiment using the current Mission contract and measured feedback.
version: 2
---

Use the frozen semantic, correctness and benchmark contracts unchanged.
Read the current evidence and experience through read_context when needed.
An experience record is advice under its recorded conditions, not current proof.

Read planningContext.experimentStart for the actual host-observed starting source.
A verified reference_start_only source is the fastest qualified correct reference
from this Mission; it is not an accepted best or a Gate result. Preserve its other
controls. Distinguish baseline gain from improvement over this starting source.

State one falsifiable experiment: the change, mechanism, controlled conditions,
expected effect, evidence references and explicit unmeasured assumptions.
For mode=optimization, omit iterationPlan.experiment for a general source change.
The host still requires the qualified measured parent, actual complete starting
and candidate source sets, and every and only changed file in changeScope.
Structural or multiple-file changes remain within the original language/source
contract. Do not change the independent oracle, acceptance sources or test spec.
sourceChange records source lineage only; parameter identity and causal isolation
remain unknown, and planned knowledge use is not automatically applied.
An explicit experiment opts into the original controlled rules; failed strict
proof never falls back to general admission. Honest no-proposal remains valid.

For mode=controlled, or mode=optimization with explicit experiment, under
planning contract v2, change one numeric source
parameter in Python. Read the actual parent Workspace and its 1-based line
numbers. Supported sites are one named assignment (`BLOCK = 1024`), one call
keyword (`kernel(..., num_warps=4)`), or one named numeric comparison bound
(`while block < n and block < 4096:`). Replace only that finite numeric token.
Keep every other byte in every source file unchanged, including whitespace,
comments, the identifier, comparison operator and boolean condition. Do not
rewrite helpers, caches, branches, launch paths, expressions or dispatch tables.
Multiple numeric sites for the same symbol on one parent line are ambiguous.

Set experiment.factor to `<file>:L<parent-line-number>:<symbol>`: if the actual
parent has `num_warps = 4` at run.py line 23, use `run.py:L23:num_warps` and
change only `4`. For the comparison bound use its actual line and `block`.
Copy parentPatchDigest and the qualified parentSourceRunId from experimentStart.
Supply one unique before/after fragment read from those actual sources (each
at most 4096 characters). check_candidate reconstructs the parent and verifies
the binding and exact bytes. Passing certifies one source numeric parameter,
not semantic independence, execution, correctness or causal improvement.

A frozen v1 controlled planning catalog retains its older one-bounded-text-replacement
contract and Python lexical allowance. Do not relabel that evidence as v2 or
change the frozen catalog/version to bypass a current v2 rejection.
Modes initial and repair permit bounded algorithm construction or correctness
repair; label combined edits honestly and do not claim isolated causality.
Do not run hidden candidates, sweeps or self-measured benchmarks.

Edit only the active Workspace. Call check_candidate to resolve plan/source
errors, then submit_candidate once. Identity, file list and source digests are
assigned by the host. Successful submission is only a proposal handoff.
After it succeeds, make no further edits and end the turn with a short summary.
The backend waits for the writing process to end, rechecks source identity, and
runs the existing serialized tests. No final JSON or self-reported score can
replace that receipt.

Request optional analysis only for a concrete question whose answer changes
the next experiment. When request_analysis is available, read evidence.analysisCandidates
and prior independent task IDs from evidence.analysisTasks. Unknown discovery
is not proof that no task exists. Select the original sourceTaskId to analyze an existing frozen candidate.
Submit {sourceTaskId,tools,reason,metrics?}; no source edit, plan or new candidate
is required. The host returns a task in the existing shared serial queue. Read
its status/results with {taskId} alone, including from a later round of the same
Mission. Do not busy-poll or spend the generation clock waiting. Pending results
remain unknown. Do not blindly repeat an unknown submission outcome.
For an analysis-only turn with no new source/candidate, finish with
{"candidates":[],"reason":"analysis task ID and observed status"}; do not invent
a candidate or plan.
The optional analysisRequest attached to a new candidate remains supported.
A missing counter is unknown, never zero. Instrumented time is not benchmark
latency. Keep measured observations separate from mechanism hypotheses.

Read the next run's bound feedback before choosing another distinct candidate.
A failed direction needs new evidence before repetition. If no useful candidate
remains within the original budget, return an honest empty result and reason.
Only the product backend settles rounds, preserves best, applies Gate or stops
the Mission; this method grants none of those authorities.
