# Reviewed candidate terminal feedback

`createReviewedFeedbackCommands({intake, readTask, verifyFrozen, now})` returns the journaled `settle-reviewed-candidate` command. The intake is startup-pinned and absent by default. Inputs are the exact active Mission, envelope digest, queue task and test run. It accepts only the original paused, released ordinary candidate flow; pending workflows and stopped Missions are refused.

Before preparation and commit, it rereads the original queue snapshot, checks its exact projection fingerprint and all candidate/generation/round/baseline identities, and verifies source bytes plus frozen semantics through injected read-only ports. The composition root binds those ports to the existing queue, intake, frozen store and Workspace Manager. Original baseline evidence and source round times remain intact. If preparation crosses the original deadline, commit fails without renewing it.

The command calls `runAutomaticAdoption`, `bindAutomaticBestCandidate`, and `settleIterationEvidenceRound`; it creates no second Gate, test or workflow loop. Successful evidence accounting completes the original round clock and stores `iterationStats.reviewedFeedback`. Rejected performance may close a round without adoption. Cancelled, infrastructure, unobserved, unresolved-review, expired or incomplete outcomes remain explicit blocked feedback; they never claim `roundClosed`.

Persistence uses the existing command journal/state lock, with identity-bound idempotent replay. It leaves the Mission paused and the loop blocked at `reviewed_candidate_limit` after closure. That is the end of the authorized one-candidate iteration, not publication or completion of every possible Mission goal. No provider, next-round, queue-submission, rollback, workspace writeback or publication port is available. Ordinary result projection already owns experience collection; this command does not synthesize a learning receipt.

Verification: `node --test tests/ascend910b-remote/reviewed-feedback-test.mjs`. CPU fixtures run real Git/frozen-file/projection/journal/route behavior, not model generation or NPU execution.

Raw queue identity uses the production Benchmark request field `payload.requestId` (matching the test run). An optional legacy `payload.runId` must equal requestId; conflicting IDs are refused. Regression requests are built by original Benchmark preparation and the durable queue, not hand-built payload fixtures.
