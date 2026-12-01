# Shared GPU Experience Verifier

The MetaX success path imports the public pure
`metaxArchitectureMatchesProbe(environment, evidence?)` reader from
`../operator-test-evidence.mjs`. Its exact optional reported-label provenance and
mirrors must agree or verification returns `EXECUTION_PACKAGE_EVIDENCE_MISMATCH`.
After trusted package verification, both optional probe fields must also have the
same presence and full value as `verified.environment.observed` from the original
admission. Self-consistent result, observation and queue copies cannot supply a
label missing from that original protected probe. Genuinely absent legacy fields
stay absent. Full source/package, queue/result, prepared artifact, original probe
and admission checks remain independent and unchanged. No target is inferred,
historical record repaired, or observation authority upgraded.

`createSharedGpuExperienceVerifier({ executionPackageStore, packageAdapter, now })`
is a composition-root adapter for shared-host GPU development evidence. It
ignores worker-provided verification flags and revalidates the durable package
admission, prepared-artifact digest, Mission/Workspace/Candidate binding and
terminal result identity. It returns a trusted observation proof or an explicit
non-verified code; successful proofs remain non-publishable development
evidence.

Successful proofs may additionally carry
`scopeSource={evidence,packageDigest,acceptance,testSpec}`. These values come from
the already verified original `verifyRecordedExecution` / `verifyAdmission`
result, never the current Mission or a retrieval query. The verifier recomputes
the full original manifest digest and test-spec digest, binds them to the whole
evidence and original acceptance digest, and requires the manifest's semantic
digest to match any original queue semantic binding. A conflict rejects with
`EXECUTION_PACKAGE_SCOPE_CONFLICT`. Missing legacy source facts omit this
optional receipt; they do not manufacture a task. The round service then may
recover an exact existing observation, but skips an unscoped new observation.
The original `evidence`, `summary`, failure-detail text and refs retain their byte
semantics for strict idempotency. This receipt adds no Gate or publication
authority and does not alter raw queue/task/result facts.

Evidence equality is a full structural value comparison over the authorized
receipt, not a serialized string comparison. The runner appends `architecture`
after `liveHardware`, while the canonical recorded evidence places it among the
declared fields, so equal values with different key order must verify. Digests
are still normalized (case and `sha256:` prefix) before comparison. Evidence
`hardware` uses the same trim and lowercase spelling as `experience-contract`,
for both the target check and receipt equality. This changes no hardware aliases:
`c550`, `ascend910b`, `metax-c500` and `nvidia-gpu` cannot stand in for `c500`.
Raw result/environment/queue receipts are not rewritten. Environment fields and
whole-result comparisons remain exact. Every declared or unknown extra field
must otherwise match exactly: an explicit `sm100` is not
the same as `sm86`, an omitted `architecture` is not equivalent to a declared
one, and worker-added fields such as `verified: true` still fail. The
comparison does not relax prepared-artifact, admission, candidate, workspace or
queue-result validation.

## Failed candidate observations

`benchmark.status='failed'` (or a failed `result.status` / `observation` outcome)
selects an explicit strict path instead of the completed-only success checks; a
contradictory status therefore fails closed rather than falling through to the
legacy branch. It verifies, through the same trusted store/adapter ports:

- `benchmark` is a released `purpose=candidate` failed task and `result` is
  `status=failed`, `publishable=false`; the observation is `outcome=failed`,
  `operation=test`, `liveHardware=true`.
- The result environment is the real shared-GPU identity: `source='local-shared-gpu'`,
  `hardware='nvidia-gpu'`, `executionMode='gpu'`, no explicit
  `liveHardware=false`/`publishable=true` conflict, and a real `targetProbe` with
  nonempty `deviceName`/`driverVersion`. A mock/cpu/simulated source, hardware or
  mode and a probe-less environment are rejected on those declared fields (no
  free-text scanning).
- Top-level `result.correctness` is `status=failed`, `passed=false`, integer
  `total>=1`, `1<=executedCases<=total`, `caseResults.length=executedCases`,
  `passedCases=executedCases-1`, `failedCase=executedCases`, every preceding case
  passed with a nonempty real case name and the named final case failed.
  `result.error` / `correctness.failure` / the final case failure are the same
  typed value (`phase=correctness`, `role=candidate`, code one of
  `OPERATOR_CORRECTNESS_MISMATCH` / `OPERATOR_CANDIDATE_EXCEPTION`) with a
  nonempty `message`, `retryable=false` and a plain-object `details` as in the
  frozen producer DTO; `correctness.error` and each case `error` keep the real
  `error.message` string.
- `readTask` is mandatory. The queue task must be the failed, released
  `testTaskId`; its payload Mission/Workspace/candidate/digests/admission must
  agree with the evidence and active binding, a declared payload `purpose` must be
  `candidate`, and payload `target`/`build`/`adapter` must equal the selected
  package by full value. Its whole
  `experienceEvidence`/`correctness`/`error`/`executionPackage`/`environment`
  must equal the projection, so the real probe is taken from both sides rather
  than a one-sided projection.

A verified failed proof keeps the success proof shape (`verified`, `evidence`,
`summary`); its deterministic summary keeps the trusted-admission explanation and
appends a failed-correctness detail suffix capped at 2000 characters that carries
the typed code, phase/role, failed case name/category (each also bounded), total/
executed/passed counts and the real error prefix. Verified failed development
evidence stays non-publishable. Rejections are read-only: neither the projected
result, the observation evidence nor the queue receipt is rewritten.

## Environment preflight

`createSharedGpuExperiencePreflight({environmentResolver,environmentId})` returns
an async `{observation,signal,deadline}` port. It queries admission's existing
trusted resolver with `resolve(id, {refresh: false, signal, deadline})`. The
resolver may reuse only its still-valid bounded qualification (the existing
30-second TTL); this port adds no cache and does not force a second fresh probe
after a successful preflight. Cancellation and the original absolute deadline
reach any required fresh probe. The returned id and normalized digest must still
match the bound observation, and abort is checked before and after the query.
Drift or missing digest throws PACKAGE_ENVIRONMENT_CHANGED; query failures
propagate. Cache reuse grants no observation or Gate authority. Its return value
is only `{environmentDigest}`, never a trusted observation proof. The existing
verifier and its admission/artifact/queue checks remain unchanged.

## C500 success observations

`createMetaxC500ExperienceVerifier` reuses the same package admission and prepared
artifact ports, with a required independent queue reader. Raw C500 environment
identity stays `C500` / `metax-c500` / `metax-maca`; its experience evidence
canonicalizes to `c500`. Both raw and canonical evidence spellings compare
through that same contract, without mutating either receipt. No NVIDIA target
or architecture is inferred.
Only released completed candidate measurements with passed correctness, benchmark
rows, a real MetaX version probe, exact queue payload and whole result equality
can produce a verified development observation. The runner emits a bound producer
`experienceEvidence` without verification authority; the composition root supplies
this verifier and environment preflight to the existing experience service.
Failed C500 observations remain explicitly unavailable in this path. CPU doubles,
baselines, changed targets/packages, missing probes and unreleased tasks reject.
The observation remains nonpublishable and cannot change a Gate verdict.
CPU regression: existing `tests/shared-gpu-experience-verifier-test.mjs` and
`tests/metax-c500/runner-test.py`.


## Historical terminal audit

When the trusted store explicitly exposes `verifyRecordedExecution`, the verifier
requires `readTask` and supplies that exact released terminal Task to the recorded
inspection port. The success path checks full payload and raw result agreement,
including only the existing host-owned semanticBinding projection. This branch
never constructs a replacement execution request or calls current
`verifyAdmission`; the store verifies the original admission time, full protected
environment snapshot, frozen source/specification and adapter artifact once.
Missing proof rejects without a fallback or migration. Legacy stores lacking
this capability keep their existing current-admission and artifact checks.

The composition root omits `prepareObservationEvidence` only for this explicit
recorded capability, so terminal experience collection performs no device warm
preflight. Legacy composition retains `createSharedGpuExperiencePreflight` and
its existing resolver/TTL/deadline contract. New submit/prepare/current admission
remain unchanged. Historical proof remains development-only and cannot grant
fresh execution permission, target readiness, Gate or publication authority.

## Optional complete result proof (P4)

Only the MetaX/recorded success path, after independent whole projected durable
queue result equals consumed result, returns resultSource:{taskId,resultDigest}.
resultDigest is contentDigest(canonicalJson(result)), bound to that same persisted
task. It is not patch/spec/acceptance identity. Application rechecks both taskId
and consumed result digest before deriving any comparison/stability facts.
Old weak success verified:true proves only its original observation binding,
not complete raw-result equality; it receives no invented resultSource. Existing
verification qualification, failures, original clocks and no-probe behavior remain.
