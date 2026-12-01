# Reviewed single-candidate intake

`createReviewedCandidateCommands({intake,now})` returns the journaled
`import-reviewed-candidate` command. The injected intake is absent by default.
Its startup-pinned authorization binds one target Mission, candidate, source run,
original envelope, patch, run.py and independent oracle digests. The HTTP body
contains only the envelope digest; transport supplies the active Mission ID.

The command requires released resources, no retired execution, a completed target
baseline, unchanged frozen semantic/test/language/source contracts and no previous
candidate. It reads original Codex record/JSONL bytes and the verified pending
bundle through a trusted adapter. Candidate provenance remains the source Mission
and sourceRunId, never a claimed local model execution. Raw evidence remains in the
pinned control file. Requested model parameters are not proof of provider routing.

Preparation checkpoints and applies only the reviewed existing run.py text edit
inside the active Mission Workspace. The adapter reuses Workspace Manager and
candidate-generation public admission APIs. Both file SHA and Git Diff SHA must
match. `validateApply` rereads authorization and workspace before journal replay;
uncertain effects without a prepared payload remain blocked by the original
journal, never blindly reapplied. Changed/user files are not restored or deleted.

Apply projects one awaiting-action candidate and its real source generation
identity. The existing apply-patch, start-benchmark, queue, Gate and feedback own
subsequent work. No verdict, test evidence or current best is imported. Source
round times survive the transfer; only its Mission-derived round ID changes. An
existing target round can be retained only when its deadline is no later. Neither
source nor target expired clocks are renewed. Target Mission clocks are unchanged.

Verification: `node --test tests/ascend910b-remote/reviewed-candidate-test.mjs`.
CPU/provider fixtures are labeled and do not establish genuine generation or NPU
execution. Model invocation waits until the receiver and deployment review are
ready, because the unchanged round deadline includes transport and verification.

Explicit post-test settlement is owned by reviewed-feedback-command.mjs. Its paused command rechecks the original raw snapshot fingerprint and immutable candidate/current Workspace, preserves the real baseline, and calls original adoption, best-source binding and round accounting once. reviewedFeedback distinguishes roundClosed from a blocked/cancelled/infrastructure/expired outcome. The authorized single candidate ends in a paused blocked loop at reviewed_candidate_limit, with no next-generation/round entry. It does not synthesize pendingValidation or pendingTest.
