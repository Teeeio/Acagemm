# Test queue trust contract

**Scope.** Every stage that produces, records or consumes a test outcome for a
candidate: package assembly and admission (`execution-package-contract.mjs`,
`execution-package-store.mjs`), the queue port (`local-c500-service-client.mjs`),
the runner that executes the candidate (`tools/local-*-runner.py`), and the
collection that consumes the result (`application/round-experience-service.mjs`,
`application/shared-gpu-experience-verifier.mjs`).

These rules constrain **how the queue may be changed**. They add no stage, no
service and no schema. They exist because the queue is the only place some facts
exist at all — whether a compiler ran, which artefact loaded, what the toolchain
was — and everything downstream reasons from the queue's record.

## Why this contract exists

A record that cannot answer "what actually ran" forces every consumer to derive
the answer itself: later, under a tighter budget, from less evidence. The queue
is then trusted less than it should be, and the cost of that distrust lands in
the consumer, where the evidence has already gone cold.

The recurring defect behind this is not "we check too late". It is a **check
whose stated strength exceeds what it enforces** — a pattern match downstream
reads as an execution, a hand-written literal in a test stands in for a string
no producer writes. Both directions have burned real runs in this repository.

## 1. The record carries its evidence

1. **A verdict names what it judged.** A terminal record identifies the admitted
   package, the candidate, the frozen test spec, the environment the run executed
   under, and which artefacts were actually loaded or built. A consumer must be
   able to answer "what ran" from the record alone.
   *Test:* if a consumer must read the filesystem, re-probe the machine, or
   re-resolve an environment to understand a record, that record is incomplete.

2. **A field never reads stronger than the mechanism that produced it.** Every
   derived field says what it was derived from. A syntactic or pattern-level
   conclusion is labelled as such — the generation-side language contract
   labelling its own answer `contentEvidence: 'pattern_only'` is the model.
   *Forbidden:* a pattern match recorded under a name that reads as execution.

3. **A fact needed twice is recorded once, where it is freshest.** When two
   stages need the same fact, the earlier — which holds more evidence — records
   it and the later reads the record.
   *Exception:* re-derivation is permitted only to defend against a **named**
   risk (environment drift, tampering, expiry), and that risk is named in the
   code and in the owning README. Unexplained re-derivation is a defect, not a
   safety margin.

4. **A deadline is not narrower than the work it contains.** When a stage bounds
   sub-steps, its budget accounts for them, or each sub-step surfaces its own
   budget. A parent capped below its children reports every slow child as the
   *parent's* timeout, and the child's diagnosis is lost with it.

## 2. Witnessing

5. **A fact is witnessed where it happens.** An effect inside a process is
   witnessed in that process, or out of band from it (the filesystem, a
   subprocess). It is never reconstructed downstream from a summary, and never
   inferred from a verdict that other causes also satisfy.

6. **No stale witness.** Every piece of evidence originates in the run being
   judged: artefact timestamps inside that run, the probe taken for that run, no
   leftover result file from an earlier one. A pre-existing file is never a
   witness, however well it matches.

7. **Absence of a required witness is a failure, not a pass.** When a required
   observation is missing and the run carries no failure of its own, the outcome
   is a typed failure. Silence is never success, and an unobserved run is never
   an improvement.

## 3. What may be concluded

8. **A weak check may gate admission; it may never produce a verdict.** Static,
   syntactic and pattern checks may refuse a submission cheaply, before it costs
   a run. They may not substitute for the behavioural check.

9. **A verdict may be added, never overwritten.** An already-typed failure is
   preserved verbatim, including its partial results and its real error strings.
   Readings that were taken are kept and labelled with what they are *not*.
   Normalization never downgrades a real typed failure into a generic one.

10. **The queue observes; it does not act for the candidate.** Wrappers wrap,
    they do not replace: an exception the candidate raised still reaches the
    candidate. The queue never repairs, retries inside, or substitutes a
    fallback, and a candidate's own contract breach is classified as the
    candidate's — not laundered into an environment finding, and not the
    reverse.

11. **Every path terminates in a durable, typed record.** Preflight, probe and
    load failures included. No polling loop may depend on a record that might
    never be written.

## 4. Cost

12. **Expensive witnessing is out of band.** An observation that costs
    materially — a replay, a rebuild, a second compile — runs outside the graded
    path and cannot move the measured readings. An observer that perturbs timing
    is not an observer.

13. **No new moving parts.** No new service, queue, daemon or model-review
    chain. Recording what the queue already knows is preferred to computing
    something new, and a change that adds a resident component is out of scope
    for a queue optimisation.

14. **No cost claim without a like-for-like comparison.** No change is described
    as saving time, GPU or tokens without a same-method comparison. A change that
    raises per-run cost states the magnitude before it is made.

## 5. Boundaries that may not move

15. **Frozen contracts stay frozen.** Shapes, dtypes, correctness cases,
    benchmark profiles, retry budgets, and the digest-bound task payload are not
    weakened to make a check easier. Deriving a rule from the candidate is
    preferred to plumbing a new parameter through a frozen payload.

16. **Isolation and publication are unchanged.** Shared-host evidence stays
    non-publishable; observation must not add capability to the observed; a
    check must not become a bypass; an unknown stays unknown. Anything that moves
    this boundary is an operator decision, not an implementation choice.

## 6. How a queue rule is settled

17. **Replay retained real runs — every shape the rule judges, including the
    shape it exists to catch.** Unit cases and fixtures agreeing with the
    assertion is not evidence; that is exactly how a check guarded on a string no
    producer writes passed 28 cases and never fired.

18. **A check asserts against the producer's own literal**, not a hand-written
    copy of it. If a literal must appear in a test, that test also reads it from
    the producing module.

## Open

- Rule 3 flags one live case: the environment re-resolution performed when a
  run's evidence is collected names no risk in its own documentation. Whether it
  defends against drift or is a legacy of an earlier shape is not established.
  Until it is, it may not be removed — and it may not be cited as the cause of a
  collection timeout either.
