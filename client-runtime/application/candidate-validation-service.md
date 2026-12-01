# Candidate Validation Service Contract

`startBenchmark` additionally accepts `diagnosticComparison={sourceProjectId,importedHead,snapshotDigest,sourceDigest}` for a real MetaX candidate test. This is a source selector, never caller-supplied code or an Oracle override. Exported read-only `readDiagnosticComparisonSource({state,selector,oracleRunPy},readImportedSource)` resolves a registered immutable Project through the existing Workspace reader. It uses the active Mission's bounded declarations, currently exactly one Python bridge and one independent Oracle, checks all source bytes and the closure digest, and requires the captured Oracle to equal the current independent reference. Multi-file implementation closures are explicitly unsupported. The compared Project supplies source only, no previous verdict, Agent identity, clock or test. The original journaled Benchmark freezes it for post-measurement observation.

Continuation reports a diagnosed experience-read error after its diagnostic
payload commits. It returns no run receipt and retains pending feedback for
explicit retry; see [generation-preparation](../generation-preparation.md).

Owns orchestration for applying a generated Candidate patch, submitting baseline or candidate Benchmark work, and rolling validation/evidence back to the Candidate stage.

An ordinary fresh paused `iterate` draft may explicitly submit the exact body
`{purpose:"baseline"}` after its original semantic reference is confirmed. The
service reuses fresh-draft, frozen-spec, confirmed-source, retirement and release
admission. It keeps the Mission paused and both clocks unstarted, then uses the
same journaled Benchmark, package admission and serialized GPU queue. No Provider
or Run is started. Request overrides, fixed Profiles, unconfirmed/changed sources
and non-fresh drafts are rejected; other submissions retain their normal guards.

## Public API

| Method | Input | Output |
|---|---|---|
| `applyPatch(body)` | required Candidate ID and command fields | command result with workspace and policy-check metadata |
| `startBenchmark(body)` | purpose, Candidate, matrix, and runner options | command result or stable validation response |
| `rollbackStage()` | none | command result with recovery metadata |
| `getPendingCandidate(missionId)` | existing Mission ID | verified frozen pending-candidate bundle and its persisted identity, through `readPendingCandidate` |
| `submitPendingCandidate(missionId,{manifestDigest})` | active frozen candidate identity only | existing journaled Benchmark command receipt, or idempotent receipt |
| `settlePendingCandidate(missionId,{manifestDigest})` | active frozen identity | workspace-bound feedback through the journal |
| `continuePendingCandidate(missionId,{manifestDigest})` | settled frozen identity | one Agent run, or its original committed receipt |
| `newPendingAttempt(missionId,{manifestDigest})` | expired frozen identity | one new paused Mission with source lineage, or its original committed receipt; see `pending-attempt-command.md` |

Pending export is a snapshot query for either the active or a saved Mission. It
never advances the workflow, probes hardware, or reads the mutable workspace.
Missing Missions/candidates are 404; corrupt artifact errors remain explicit.
The bundle contains untested source bytes, not an execution admission or verdict.

Explicit submit applies [frozen test admission](../pending-test-contract.md), not
the ordinary paused-Mission mutation guard. It starts the frozen baseline, then
the production pipeline admits its candidate. Repeated submissions return the
existing receipt; generic `startBenchmark` refuses `pendingManifestDigest`.

Candidate Benchmark submission requires an applied patch, a valid matrix, and a Candidate identity. Baseline submission is allowed from diagnosis, Candidate, or validation. Rollback is blocked while a human review is pending.

The service does not inspect or modify files, create checkpoints, submit hardware tasks, build evidence, or mutate workflow state. Those effects belong to the Candidate and Benchmark command modules and their injected ports. Fixed profile matrices and retry budgets must not be weakened here.

## Retained source validation

The entry also accepts exactly
`{from:'project-import',sourceProjectId,importedHead,snapshotDigest,sourceDigest}`.
Project/import identities come from the existing import response.
`projectImportSourcePaths(mission)` and `projectImportSourceDigest({entrypoint,files})`
in `best-candidate-export.mjs` expose the bounded declared closure and its source
digest over ordered `{path,digest,size}` descriptors. Exported
`readProjectImportSourceReference(state,selector,readImportedSource)` resolves only
the active Mission's registered Project. Its read-only adapter takes `{project,paths}`
from host state, never client paths. It invents no generation or historical result.
Own measured baseline, exact Workspace/oracle/spec, fresh paused target and original
clock remain mandatory. Missing readers or changed identities fail closed.

`importSourceCandidate(missionId,{from,sourceMissionId,manifestDigest})`
accepts only this exact source selector, with `from:'current-best'` or
`from:'frozen-candidate'`. The host resolves a verified immutable
source reference; callers cannot supply sourceOrigin, bytes, verdicts or budgets.
The target must be selected, paused, fresh (no Agent/round/candidate history),
and already have its own complete released baseline and finite original clock.
Its existing Workspace must contain the exact source closure. No source is applied
or generated by this entry. It journals `import-source-candidate` and returns
`candidateId,sourceOrigin,started:false` with committed state.

For that admitted candidate only, `startBenchmark` accepts
`{purpose:'candidate',candidate?}` and uses the existing Benchmark command/queue.
Every entry rechecks the host source, target contracts, raw baseline and Workspace.
The paused-Mission exception grants no Agent action. Normal generated and pending
entries keep their existing guards. Public `getBestCandidate` remains strict;
`readCurrentBestSourceReference` is an application composition helper, not a new
HTTP export granting historical evidence a current verdict.

Exported read-only
`readFrozenCandidateSourceReference(state,missionId,manifestDigest,readPendingCandidate,readTask)`
resolves only an exact persisted `benchmark.automaticFrozenCandidate` or
`iterationStats.pendingValidation` for that source Mission. The new branch
requires the same Project, unchanged source semantic/matrix/declarations,
current candidate and generation identities, released source resources and no
blocked recovery. Its candidate Benchmark and original queue payload must name
the same Mission, run, candidate, patch and generation. The pure frozen-source
constructor checks the complete terminal/released original task and builds the
source receipt. The reader never reads a mutable source Workspace or task result,
and cannot turn failed/cancelled source tests into verdicts. The HTTP body cannot
supply a reference object, task, receipt, bytes, verdict or budget. Existing
current-best guards and the target's independent baseline, exact Workspace,
original budget and new shared-queue measurement requirements remain unchanged.
