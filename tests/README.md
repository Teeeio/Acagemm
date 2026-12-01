Session continuation: `agent-session-test.mjs` checks same-Mission selection and
identity failures; `session-resume-pause-test.mjs` checks durable-state pause
projection and no automatic restart. `claude-session-resume-test.mjs` uses the
installed CLI against a loopback scripted provider to prove prior conversation
content reaches the second request alongside fresh tool context. No paid model
or GPU runs are used. `round-feedback-integration-test.mjs` composes production
feedback/knowledge preparation with provider fixtures and checks the same session
but distinct run IDs and current-round prompt audits.

No-candidate correction: `agent-directed-no-candidate-retry-test.mjs` checks one
same-round retry, actual generation caps, test reserve boundaries, JSON restart,
pause/release/unknown-effect barriers and immutable asynchronous task draining.
`agent-directed-no-candidate-retry-runtime-test.mjs` drives the real journaled
`runs` command, Agent Runtime and temporary Git Workspace to a CPU Provider
fixture. Prepared replay preserves the original session and clocks, consumes one
actual start, and never starts a third generation after a second empty result.
These checks do not establish live model or target hardware success.

`agent-directed-baseline-failure-settlement-test.mjs` composes the actual test
projection, pending progress service, feedback command and durable journal with
CPU queue receipts. Unsettled or comparison-unusable baselines retain their
original task/run/result/release, wait for original release, then settle as
blocked/null and stop new generation without renewing clocks. It also checks
JSON replay, existing manual remeasurement behavior, and asynchronous isolation
while another immutable candidate task remains owned. It starts no Provider,
Runtime or device task and makes no hardware stability or performance claim.

Reference preparation checks: reference-preparation-test verifies frozen identity, retained receipt and retry history; reference-preparation-tui-test drives real Ink creation, optional viewing and direct Run ordering; reference-preparation-integration-test uses loopback HTTP, real journal and AgentRuntime with a fake CPU provider. They cover exact reference admission, resource release and artifact/spec drift. No real model or hardware qualification is claimed.

Candidate preparation recovery: `metax-c500/runner-test.py` checks actual invoke
role attribution; `metax-c500/adapter-test.mjs` checks immutable diagnostic/release
binding and no repeated prepare on recovery; `pending-feedback-test.mjs` drives
rejection -> journal replay -> advisory feedback -> bounded original-clock Agent
repair -> ordinary queue test/release. It checks unknown/wrong evidence rejection,
no fabricated candidate measurement, unchanged baseline evidence and no verified
experience from preparation. All effect ports in these tests are CPU fixtures.
The agent-directed case also drives the journaled Run through Agent Runtime to a
CPU provider fixture, verifying that the actual prompt contains the settled
candidate's original preparation error and source binding. Unbound/unsettled
diagnostics are excluded; missing historical errors stay unknown and later
observations cannot rewrite the captured prompt. No preparation advice becomes
a measured outcome or retained best.
The same provider path checks a settled candidate correctness failure, including
its typed error, failed case and partial coverage. Missing historical details
stay null and rendering feedback does not resubmit the failed task.
`agent-directed-prompt-test.mjs` carries fourth-round-shaped feedback and an
18- and 24-round native-mean curves through the real planning builder and candidate-tool
factory. It checks all round identities/values and source-bound errors survive
the compact snapshot, original records remain unchanged, and residual overflow
is a typed builder failure before tool/provider startup. Raw Gate/case/sample
subtrees are intentionally omitted from this model context, not from audit data.

Reference continuation now removes the manual UI confirmation stop. The TUI tests
check optional viewing, no Y action, backend-owned automatic continuation and direct
Space/Run reuse after revalidation. `reference-continuation-test.mjs` composes real
Run, pipeline and Mission scope with CPU effect ports: one automatic attempt,
release/pause/stop guards, frozen identity drift, iterate arming, multi-Mission
isolation, and original unknown-effect journal recovery. Structural reference
admission does not replace correctness or performance acceptance.

Provider wizard verification uses agent-connections-test, agent-connections-tui-test and agent-connections-integration-test. They cover loopback HTTP, masked Ink input, model search, exact file preservation on failure, empty-Runtime application, occupied-Runtime refusal and cold process persistence. Fixture credentials stay on loopback; these are not real model or hardware acceptance.

# Test Module Contract

`continuation-prompt-test.mjs` checks that resumed prompts omit static oracle and
schema tutorials while retaining complete feedback, knowledge, current source and
tool bindings. Provider-capture checks in `prompt-audit-test.mjs` and
`round-feedback-integration-test.mjs` verify initial/delta modes, current run/round
and original deadline, plus byte-identical write-before-send auditing. These are
software contracts; real model delivery is verified separately through the CPU
four-round Product API harness.

`performance-baseline-test.mjs` executes accepted wrapper bytes with real Python
and stub Torch/FlashAttention/Liger/TorchNPU APIs to prove actual loading,
version drift rejection, shared performance exports and independent oracle use.
It checks semantic/backend/package selection and preserves v1 artifacts.
`baseline-materializer-test.mjs` covers selected provider imports and exact
frozen library metadata reuse. `reference-preparation-integration-test.mjs`
covers the host policy through loopback HTTP, journal, Provider prompt, report
retention and exact source binding. Inventory is read once; a prepared replay
keeps its original selection even after the target inventory changes.
Invalid declarations cannot start a candidate.
These tests do not claim real PyTorch/CUDA performance or model execution.

`baseline-source-tui-test.mjs` checks the source declaration from materializer
reports, truthful legacy semantic/user-file provenance, the existing H details
and actual wide/narrow Ink Dashboard frames. Generic CUDA/Triton/Ascend declarations
keep their concise library/language label and full entrypoint/revision/version in
H details; new-form help does not hardcode PyTorch source priority. Source labels do not create an
execution verdict or change missing measurement state. These CPU fixtures start
no Runtime, model or GPU and preserve the input Mission/reference.

`mission-continuation-test.mjs` verifies associated goal continuation with real
Git, HTTP loopback, immutable source/reference bytes, journal recovery and Run
admission using CPU effect ports. It checks old-record preservation, child
objective/acceptance consistency, origin, release and identity failures.
`mission-goal-continuation-tui-test.mjs` exercises actual Ink C/edit/submit,
cancel, same-request retry, corrected-goal identity and Mission-switch refusal.
`export-feedback-tui-test.mjs` covers E/B paths, long-location paging and Esc/H
round trips. These fixtures invoke no real model or GPU and make no hardware
performance or optimization claims.

Structured Mission startup is covered by `mission-intent-test.mjs` and
`run-service-test.mjs`: real form serialization, frozen operator context, saved
default/custom goals, unchanged reference/specification, and refusal of missing
actions, free overrides or unsafe/out-of-scope input. CPU command ports replace
Agent effects. `mission-configuration-simple-test.mjs` and
`mission-simple-flow-tui-test.mjs` cover four-category navigation and independent
advanced folding without writing presentation state into Mission/draft data.

Backend hot-plug checks: `queue-backend-hotplug-test.mjs` verifies persisted
backend routing, independent register/unregister, busy and late-I/O ownership,
restart recovery and legacy compatibility. `gpu-execution-context-test.mjs`
checks per-instance Python/argv/environment with CPU process fixtures.
`execution-backend-slot-test.mjs` checks atomic context replacement and cache
invalidation. `execution-settings-hot-apply-test.mjs`,
`execution-settings-hot-apply-client-test.mjs` and `execution-hot-apply-tui-test.mjs`
cover saved/applied/pending DTOs, client identity/Doctor and real Ink input.
`execution-hot-apply-integration-test.mjs` uses the real Production API/HTTP in an
isolated hardware-disabled home, changes Python twice while retaining Runtime
PID and queue, and checks unchanged host policy. No model or GPU workload runs.

`local-c500-tui-viewport-test.mjs` preserves the original wide workspace's main
column, fact sidebar, workflow panel and home cards while checking bounded
spacing. Narrow frames retain current actions, reference failures/confirmation,
evidence, paging and navigation without a scrolling repaint. These are injected
Ink rendering checks; they start no Runtime, model or GPU task.

`tui-small-viewport-test.mjs` checks real TTY component frames down to 20×8,
multiline status projection, focused settings and essential navigation.
`tui-terminal-frame-output-test.mjs` checks the Ink frame transport, ANSI,
backpressure, resize ordering, mount cursor writes and cleanup.
`tui-terminal-repaint-test.mjs` uses the actual interactive entry with a bounded
VT surface, live resizing and animated iteration snapshots. These CPU fixtures
check terminal rendering and input, not hardware or model execution.

Pointwise knowledge recall uses `node tests/elementwise-guidance-recall-test.mjs --output output/agent-capability-20261025/pointwise-knowledge-1/<new-report>.json`.
It imports the five source-bound materials into an isolated in-memory store and replays pinned C6/C7 inputs through the existing query/prepare/retrieve/formatter path.
It checks actual portable prompt parts, exact excerpts, independent applicability conditions, original records, three applicable inputs and two unmeasured fused-source refusals.
Synthetic future stages stay explicitly labelled. No Product Runtime, model, GPU, queue or E2E starts; see `elementwise-guidance-recall-test.md`.

`node tests/round-experience-service-test.mjs --recall-only` uses an explicit
callback-name allowlist for the existing query/prepare/retrieve, context freeze,
JSON recovery, task-state refusal, scope and formatter checks, plus the six P3
public retrieval checks. It skips unrelated preflight/record/collect callbacks
and both complete P4 collection/original-Git-source groups before their setup.
The final summary reports selected/passed/skipped callback counts and skipped
group identities. It starts no Runtime, Provider, device task, Git command or
end-to-end flow. Omitting the option retains the original full-suite groups.
The P3 version/freeze positive uses a declared existing parameterized CPU source,
its exact full-file digest, explicit frozen structure, matching reviewed original
passage and same-Mission prior facts; those facts establish retrieval phase only,
not execution success. Old background-only intent and unbound method claims now
assert explicit guidance exclusion while retaining query/context/sidecar and
tamper/refusal checks. No production admission is relaxed to keep an old fixture
nonempty. The real historical recall replay remains `recall-guidance-test.mjs`.

`mission-configuration-simple-test.mjs` checks the backend-first common form,
collapsed advanced navigation and bounded Ink rendering. `mission-simple-flow-tui-test.mjs`
drives real App input through Mission/settings round trips, advanced edits and
draft persistence; new technical defaults do not invent operator semantics or
replace legacy blanks. These checks use injected services and no model/GPU.

Execution configuration is covered by `execution-settings-test.mjs` (closed
settings, atomic storage, launch digest and exact automatic Python resolution),
`execution-settings-integration-test.mjs` (real HTTP/storage plus metadata and
pre-Provider admission ports), and `execution-settings-tui-test.mjs` (real Ink
backend/Python selection, pending settings, host restrictions and early checks).
`execution-backend-discovery-test.mjs` checks bounded discovery, driver and
CPU/CUDA selection through the real loopback HTTP route.
`execution-backend-selection-tui-test.mjs` drives automatic discovery and CUDA
recommendation through real Ink input, including unavailable choices, retained
edits after failed refresh, and narrow viewport bounds.
It also checks App's installed Agent backend selection/save path.
`execution-settings-launch-test.mjs` checks the real Production API cold-start
composition: an ordinary NVIDIA launch exposes editable execution settings,
while fixed deployments and attached clients retain their read-only guards.
It uses isolated homes, disabled hardware and no model credentials.
`windows-local-gpu-entry-test.mjs` verifies the single `start.cmd` entry, rejected
legacy modes, generation-only defaults and saved Agent/GPU settings taking effect
through the same entry. `product-identity-tui-test.mjs` verifies Acagemm branding,
production-only configuration choices, target-specific hints, preserved historical
hardware/evidence identities and Ctrl+E diagnostics without triggering export.
Fixture metadata grants no GPU qualification;
these checks do not call a model, install packages or launch a kernel.

`mission-form-recommendations-test.mjs` checks concrete generic defaults, preserved
custom/invalid inputs and canonical fixed Profile isolation.
`mission-configuration-defaults-test.mjs` checks explicit blank-fill action,
the original serializer and truthful review values.
`mission-form-clarity-tui-test.mjs` verifies visible required/recommended/optional
markers in real Ink, including narrow and color-free terminal output.
These are affected form checks only; they call no model or hardware.

Agent settings tests cover closed validation, atomic versioned storage,
read-only isolation, HTTP errors and launch environment clearing.
`agent-settings-tui-test.mjs` drives the real Ink keyboard interface with injected
services, including failed saves and conflict refresh. The integration test uses
real HTTP and separate client processes to verify saved settings apply only on
restart, override environment defaults, and clear models without creating work.
These checks make no real model or device call.
`agent-backend-discovery-test.mjs` checks installed CLI metadata, unavailable
switch refusal and TUI selection without executing a CLI or reading credentials.

Diagnostic feedback, iteration-plan and round-experience tests cover optional
post-measure compiled-resource delivery, exact source/task/binary scope, null
versus zero, conflicting identity, no older-specialization borrowing, unchanged
fact/Gate authority, ordinary-feedback retrieval and old frozen-context reuse.
These CPU DTO fixtures prove wiring and refusal boundaries, not new hardware
measurement, occupancy, Agent decision quality or knowledge performance benefit.

Explicit Triton weak admission is checked through existing shared-runtime,
target-start/Doctor, package-port and supervisor-inspection suites. CPU ports
cover installed-only/ready-only reports, absent launch/output/release, wrong
language/runtime/source/owner, shared-queue exclusion, immutable build binding,
generate-only followed by real package admission, and TTL requalification with
stable environment identity. These tests grant no real GPU qualification. The
actual installed Triton JIT decoration check calls no kernel or CUDA API; real
target qualification remains an independent production-path operation.
The original queue submit/advance fixtures also exercise the exact preparation
owner while its own reservation is present, plus outsider denial. Store/preparer
fixtures bind one absolute assembly/prepare/reconciliation allowance, including
expiry before a new inspection. Supervisor fixtures preserve complete new
no-child qualification receipts and reject unchanged old incomplete receipts.
Headless Doctor retains the original 10s exit0/1 assertions and must not load Ink;
real App tests import `app.mjs`, with refresh, unmount and Runtime cleanup checks
unchanged.

Task-aware knowledge selection is covered in the existing experience-selection
suite: exact declared source/action identity, generic modification dimensions,
partial forbidden ranges, unknown preservation, source changes, malformed inputs,
ACL-first behavior, frozen context and production formatter. Round-experience
checks exercise the actual buildQuery/prepare path, explicit host input, frozen
semantic projection without current-source authority, retry and sidecar conflicts.
These are software checks; they do not prove automatic source understanding,
Agent adoption or GPU benefit. Existing historical scenarios and gold remain frozen.

The existing iteration-plan, candidate MCP and pending-feedback suites cover
host-associated source ranges, including a >4KiB initial rewrite without copying
it into metadata, unchanged/context-only ranges, dirty starts, changed source or
proof and original identity tampering. They retain strict controlled-v2 numeric
and non-target-byte checks, including Python if-expression bounds and rejected
branch-result edits. Mapping a declared range proves a source change only;
semantic adoption, actual branch execution and knowledge benefit stay unknown.

The same suites protect role-separated retrieval: source syntax and local names
do not supply problem evidence; complete identifiers and calls are searchable.
Full declared problem text and feedback values stay searchable without an
exception-name gate. Each query group ranks independently; each input route
contributes at most one RRF vote. Duplicated feedback windows cannot add votes.
Only explicit failure/diagnostic features establish the current-problem route;
ordinary feedback remains context, even when it contains an exception name.
Independent heldout quality results remain separate from these development tests;
weak lexical matches and missing diagnostic material cannot establish next-step
value, a diagnosis, or successful knowledge use.

Research tests use fake Provider clients to check the existing advisory phase's
host-bound knowledge/source/feedback prompt, unavailable reads, identity refusal
and original budget. They prove input delivery only. No fixture output establishes
semantic usefulness, real Agent adoption or device benefit.

Conditional-reference checks distinguish material visibility from applicability:
unknown structure can expose only reviewed portable excerpts with exact missing
conditions; it cannot turn into a suggestion or a verified method. Known conflicts,
unknown dtype/shape/software/capabilities, unreviewed or execution records retain
their old refusal. Public API tests re-sign tampered context hashes to exercise
the actual role/view revalidation, not only digest mismatch.

`node tests/cpu-execution-evidence-test.mjs` runs actual Python CPU code and an
independent oracle through the existing native supervisor and serial queue,
then calls the public round collect service with an explicit null sourceRunId,
idle Agent, empty generation history and no round budget. It checks observed/cpu-development,
idempotence, original input/source/oracle/dependency/specification/result and
identity tampering, missing old snapshots, linked files, owner/release conflicts
and rejection of mock/simulation/custom-command trust. It uses its own temporary
runtime, no Agent/model/GPU/network, and proves service integration rather than
HTTP or Agent acceptance. `local-cpu-runner-test.mjs` additionally checks exact
input retention and pre-import refusal of occupied snapshots and linked tasks.

Owned fixture cleanup resolves the same native `os.tmpdir()` used by fixture
creation. It does not require Windows `TEMP`/`TMP` on Linux. The MCP integration
test also rejects the temporary root itself, its parent and a sibling path;
cleanup remains limited to a child of the native temporary directory.

`stable-runtime-host-api-test.mjs` waits for the complete ready event from its
owned host before strictly reading the attachment receipt. File visibility alone
does not prove that writing has completed. The event binds the owner PID, receipt
path and Product runtime PID; the original readiness deadline and permanent
corruption rejection remain unchanged. These are CPU Product lifecycle checks,
not hardware cancellation or performance evidence.

`node tests/automatic-best-candidate-test.mjs` additionally combines the real
source-import HTTP adapter, source-reuse journal, immutable CAS/preparer and
serialized queue with the shared Python formal sampler. Timing, execution and
preparation device ports are explicit CPU doubles. The source tests retain 24
correctness cases, three profiles, 50 warmup, 200 repeats, 2% and max eight
settlements. They assert fully bound null provenance, refusal of a 20% regression,
host-fact and source/Oracle/spec/package/Mission/origin tampering, identical
trace evaluation, no invented generation round and restart identity. Missing old
host proof stays unavailable. This is an additional nearest check; the original
release-gate list and thresholds do not change. It proves software binding, not
operator correctness, hardware performance or model benefit.

`python -B tests/shared-gpu-sampler-lifecycle-test.py` checks the shared runner's
restored frozen r2 timing with CPU-only Event/output doubles: one empty-initialized
pair per settlement, exactly 50 warmups and 200 individually synchronized calls,
per-call percentiles, untimed output deletion, original hook order and unchanged
eight-settlement cap. It also checks synchronization/elapsed failures cannot
reuse an earlier score, invalid output rejection, and original paired refusal
of non-finite/non-positive observations. `shared-gpu-input-device-test.py` and
`shared-gpu-failure-result-test.py` cover device metadata and failed-result
preservation through the same sampler using CPU doubles. The r3 batched protocol
was not accepted; its exact inputs/tests/docs remain in the campaign's
`inputs-r3-retained` alongside unchanged packages and failed hardware evidence.
These tests do not run Torch/GPU/model, prove timing stability or establish an
operator speedup. Restoring r2 does not change the failed performance admission.

The same check admits an exact `frozen-candidate` source whose original queue
task was cancelled before dispatch and released. It retains the original two
current-best cases and negatives, then exercises a separate paused target's
own baseline, source-import route/journal, CAS and new queued measurement.
Unknown, active, unreleased, foreign and tampered source/receipt identities
reject; source admission imports no measurement or verdict. The new target has
no Agent run or generation round. Its formal timing remains an explicit double;
the separate CPU execution evidence check proves actual zero-Agent feedback
collection without inventing adoption or causal benefit.

The same check now imports a real temporary Git repository through the existing
Project importer, admits its exact `project-import` source through the public
candidate HTTP route and journal, then uses the original CAS, serial queue and
evidence reader with explicit CPU timing/backend doubles. It checks own-Project
identity, immutable commit and closure, independent oracle and own baseline,
finite original clock, no generation history, changed/missing/extra Workspace
source, Git symlink objects, idempotent revalidation and null-Agent provenance.
Later edits to the original input repository cannot replace captured Git blobs.
Host-proof tampering and the existing 20% regression remain rejected; source
admission imports no old verdict, generation or clock. This verifies the
software path only and supplies no live correctness or performance evidence.

`best-candidate-export-test.mjs` additionally checks source-only frozen exports
against full original terminal queue tasks, exact receipt identity and digest,
closed claims and release. Failed/cancelled source access has no historical
measurement or verdict authority. The original current-best export negatives
remain unchanged.

`node tests/typed-observation-test.mjs` composes the public round service,
canonical in-memory Experience repository and real execution-package CAS with
synthetic CPU adapter ports. It covers original-package typed scope, new writes
skipped when dtype or unique primary shape is unavailable, exact legacy identity
recovery without scope/version changes, immutable frozen contexts/pending inputs,
and success/failure source conflicts. The C500 case explicitly declares C500 and
uses its public verifier; no Python/kernel/GPU executes and no current-device
probe or replacement admission is allowed. These tests do not qualify hardware
correctness, performance, recall or historical scope repairs. Failed C500
observations remain unsupported by the existing verifier. Downgrading direct
collection to F11 may fail closed on a newly typed same-key record; the original
frozen pending input is retained. This is not complete rollback safety.

The repeated-attempt case in `kernel-wiki-runtime-test.mjs` uses explicitly
declared CPU synthetic operator, dtype and concrete shape for the original
observations and both fresh queries. `experience-architecture-test.mjs` retains
historical canonical bytes and direct readability, while fresh retrieval rejects
hardware observations missing those typed conditions and retains eligible human
guidance. Neither fixture backfills history or relaxes frozen-context checks.

Iteration planning keeps exact frozen v1 catalogs and their bounded-source
fixtures. Bound all-Python starts use v2 numeric source-parameter locations,
with assignment/call/comparison positive cases and exact-byte, factor, identity,
ambiguous-site and structural-edit negatives. Mixed/non-Python or unavailable
source observation keeps v1 and cannot claim strict parameter proof. MCP tool
and Runtime tests use actual named-scalar Workspace edits for new v2 handoff;
explicit historical metadata recovery preserves v1. These CPU fixtures prove
no model behavior, operator correctness, hardware gain or semantic causality.

`iteration-plan-test.mjs` also covers fresh guidance disposition: explicit full
non-use and mixed use/non-use pass; consultation prose plus empty mappings,
partial coverage, overlap, foreign versions and invalid reasons reject. The
fresh catalog flag cannot be bypassed through workspace-observed fallback.
Default helper calls, old catalog bytes and absent declaration fields retain
legacy behavior; actual source proof keeps its existing causal limits. Runtime
and round-experience checks cover new-catalog enablement, frozen metadata repair
and separate declaration audit. None of these software fixtures proves model
adoption or performance benefit, or backfills old unknown use.

The round artifact, preflight, Agent round, Autopilot, Runtime Advance and
lifecycle checks replay `fixtures/initial-baseline-records.json` through the real
baseline projection and CPU orchestration. They cover first-generation source
admission, expiry during read-only inspection, idle legacy compatibility and
cross-Mission busy scheduling. The fixture preserves archived task/spec bytes;
its injected store response does not prove remote blobs or hardware performance.
Iteration-plan pressure checks retain bound counters within the existing catalog
limits and preserve old frozen catalogs; they do not prove model use or gains.

`test:local-c500-recovery` also binds a shorter absolute deadline across the real
shared queue, delayed package resolver, task, execution config and native CPU
supervisor. It removes queue polling/cancellation before expiry, checks actual
worker-tree release, and checks expired preparation starts no candidate. Invalid
deadlines, shorter local caps, legacy absence and idempotent original clocks have
separate assertions. These CPU checks do not execute a GPU or model.
Its Linux late-cancellation case uses an actual detached CPU child: a negative
exit cannot release the live group; after the child exits, the real adapter appends
one SHA-bound follow-up proof without rewriting the failed exit/cancel/source.
Claim conflicts, absent cancellation, a live/reused supervisor PID and unreadable
OS observations retain quarantine. Historical missing identities stay unknown.


If an immediate worker-exit assertion in either deadline case fails, the test
retains the original expression, short-circuit evaluation and thrown error. Only
after that failure it emits one read-only diagnostic on the existing stderr:
owned PID hints, Linux PID/PPID/state/start ticks and the original exit receipt.
There is no second liveness check, wait, signal or relaxed verdict. A later
missing PID does not prove its state at the failed assertion, and absent prior
start ticks keep PID-reuse attribution unknown. The supervisor's independently
retained process/reaping evidence is required for a stronger conclusion.

`test:claude-process-supervisor` and `test:windows-job-object` include native
owned CPU processes that expire without Runtime polling, retain original deadline
identity, prove whole-tree release and preserve earlier natural/explicit exits.
Claude recovery checks .NET/Python UTC timestamp precision. POSIX supervision has
equivalent Linux process-group fixtures. AppContainer deadline checks use CPU
ports and do not claim provisioned hardware or sandbox acceptance. Shared lifecycle
tests cover all-owner observation commit, one queue refresh, and asynchronous
resource release without admission priority inversion. These checks establish
protocol behavior, not live operator speedup or broad performance stability.

The local-c500-runner-contract Python test exercises the shared rolling ABBA/BAAB
scheduler with controlled CPU sequences: fixed RC/CR order, recovery in the
previously omitted [2,3] window, correct RC/CR ratio labels, full batch arguments,
3/5/7 odd caps, noisy cap exhaustion, last-batch scores, true 2x ratios, earliest
agreement without favorable-ratio selection, one-sided/opposite drift, all failed
windows, insufficient allowance and immediate exception propagation. A sequence
shaped like the retained RMS observation is diagnostic CPU input only; it does
not change that hardware record's verdict. These fixtures establish no live GPU
performance or cross-run stability. All samplers keep the existing shared queue.

`test:iteration-plan` checks bounded observed-fact catalogs, contradictory
resource claims, plan scope and prior-attempt identity. It parses the production
renderer final JSON through the real result parser/admission for all four generic
operators, including a nonempty exact catalog reference and immutable catalog.
R2 bare-ID and catalog-shaped `{id,name,claimedValue,unit}` references, missing
claims and contradictory values remain rejected; no catalog fills model output. The real Runtime/parser
integration in `test:agent-runtime-candidate-admission` checks new-contract
missing/malformed plans, stale context, legacy/degraded compatibility and both
managed provider start paths, including the exact two-key reference contract in
the actual Provider `start.goal` and identical persisted prompt audit. `test:diagnostic-feedback` checks plan and full
measurement summary retention through archive/JSON restore. These are CPU
regressions, not evidence of improved model or hardware performance.

`node tests/loop-test.mjs` includes the C500 six-round/no-current-best completion
regression. This checks truthful status text without model or hardware execution.

Diagnostic scheduling/production command replay: node tests/diagnostic-policy-test.mjs. Bound advisory round feedback and prompt delivery: node tests/diagnostic-feedback-test.mjs. Neither test uses a GPU or model.


`node tests/target-start-admission-test.mjs` exercises the real POST run route,
resume state service, automatic iteration, evidence projection and Doctor CLI
with explicit CPU device/provider ports. Assertions cover zero budget/model
mutation on blocked admission, retention of the candidate and old clock, paused
later ticks, generate-only bypass, independent qualification versus forged
role/phase/code/text, historical failure with currently healthy qualification,
candidate retention and paused ticks without correctness evidence, actual adapter
advance/cancellation-race receipts, bounded original diagnostics, and CLI exit
codes. The real queue guard also covers ownership appearing after an idle read:
only its original Error defers admission, before a Mission/round clock or journal
mutation; explicit retry after release admits the same Mission and preserves the
other owner clock. Forged busy codes and unknown/device errors stay blocked.
`generic-tui-production-api-test.mjs` separately composes real CPU HTTP system
routes, workflow-error normalization, the default Doctor target request and public
resume. It checks HTTP metadata, original-Error provenance, cloned/injected Doctor
rejection, independent preflight failures and no hidden request retry. Interpreter
and device effects are explicit CPU ports. These fixtures provide no real target
or model acceptance evidence.

`node tests/accelerator-failure-provenance-test.mjs` contrasts a real frozen
runner correctness mismatch on injected CPU tensors with unbound role/code/text
claims and missing/drifted sidecars or package/input bindings. Actual local adapter
advance and projection preserve the failed case and repair only the bound
observation. It invokes no model, driver or GPU/NPU; simulation stays nonpublishable.

`node --test tests/same-mission-recovery-test.mjs` checks the immutable same-Mission
preparation, full original/current source review, pinned digest, recovery adapter
receipt, live attachment/owner reservation and GET-only execution preflight using
explicitly injected CPU ports. It rejects unknown source changes, edited scope/
provider/budgets/matrix, inherited approval, live/foreign owners, missing/changed/
closed receipts, fixture supervisor evidence, output/lease/clock reuse and missing
recovery arguments. Two clean recoveries retain the same paused Mission and old
evidence. Credential selection is an injected metadata port; actual credential,
model and GPU calls are zero. No positive real paid execution path is called.

`node --test tests/stable-runtime-host-recovery-test.mjs` exercises the actual
host/recovery adapters with injected CPU lifecycle and read-only Mission ports.
It covers normal/exception/catchable-signal logging, unknown trigger and failed
cleanup, AbortSignal unmount of the existing TUI, two clean recoveries with the
same paused Mission and unchanged old data/evidence, live/unknown owner refusal,
output/source/run replay refusal, competing fresh-record owners and retained
reservations after unknown release. No real host, provider, credential or GPU
starts. `stable-runtime-host-test.mjs` and `stable-runtime-host-api-test.mjs`
remain the separate real CPU Runtime/HTTP/Ink checks with injected supervisor
admission; neither fixture proves live supervisor or hardware acceptance.

The CPU E2E, command-journal and smoke workflow fixtures use
`owned-fixture-lifecycle.mjs` and the guarded `reference-runtime-cpu-loader.mjs`.
The loader replaces only the local-server composition root's AgentRuntime port
when both hardware-disabled and reference-fixture mode are explicit. Its test
adapter retains reference display progression but owns an actual Node CPU worker
in a Windows Job. Display readiness keeps resource release unconfirmed; explicit
HTTP advancement releases the worker and admits subsequent benchmark commands
only after the PID/creation-time/Job-bound zero-member receipt is available. The
test logs retain that complete receipt. No model, GPU, AppContainer or ACL effect
is involved; compatibility Job transport here is not strict live admission.

The fixtures also freeze their existing normalized matrix and completed baseline
oracle through the public semantic-freeze HTTP API before candidate submission;
they assert the exact testSpec and reference digests instead of bypassing the
frozen candidate's Semantic Snapshot requirement.
The simulated journal/smoke baseline strings declare named case and profile
functions matching their original 24-case/default-profile testSpec; those data
remain simulation fixtures and do not claim executed CUDA correctness.
Cancellation terminates only the fixture's known Job and also requires its real
receipt. These helpers do not change the production release barrier or create
live/publishable evidence from reference records.
The execution-backed fixture selects the existing Windows Job adapter on Windows.
POSIX uses `reference-runtime-cpu-posix.mjs`: a dedicated CPU transport configures
the public Local Execution Adapter with the same fixed Node worker and private
task root. The original supervisor owns detached group/session creation, bounded
cancellation and group-absence observation. The transport binds owner, supervisor,
PID/group/session and raw execution-exit receipt; unstarted/quarantined tasks or a
missing receipt stay rejected. It does not emit a Windows zero-member count or a
benchmark verdict. Generic workflow suites remain enabled on both platforms.
Windows is reverified here; POSIX execution is implemented but not OS-tested in
this environment. No WSL or new system environment is installed or changed.
`node --test tests/reference-runtime-cpu-posix-test.mjs` validates receipt binding
and rejects foreign/unknown group evidence using explicitly labelled port doubles;
its success does not claim kernel-level POSIX execution.

`trackOwnedFixtureChild` registers the close event immediately after spawn;
`stopOwnedFixtureChild` signals that owned handle and requires close within the
existing three-second cleanup deadline. Unknown close preserves the temporary
directory. Cleanup asserts the exact root is inside the configured temporary
directory. Migration fixtures finish their public workspace initialization before
the unchanged five-second HTTP readiness window, avoiding an aborted Git child
and cleanup error hiding the primary startup failure.

`node --test tests/stable-runtime-host-test.mjs` checks denied bootstrap before
provider access, immutable record replay refusal, loopback-only identities,
read-only reconnect backoff, actual Production Runtime ownership and attached
client exit, duplicate-owner refusal, bootstrap precondition rejection before
project mutation, real TUI snapshot attachment, owner close and absent-Runtime
refusal. Its positive supervisor admission and terminal UI lifetime are injected
CPU ports; it claims neither kernel independence nor live model/GPU acceptance.
`stable-runtime-host-api-test.mjs` uses the actual manual-host bootstrap and
Production HTTP client against a fresh controlled OP20 store. Actual Ink keys
open the specification-file form, enter the staged source, confirm Save and
inspect the saved policy. Read-only admission rejects foreign identity and
policy drift; the driver reuses that same paused Mission without HTTP mutations
or a duplicate. It verifies all frozen correctness cases, required profiles,
the TUI default zero-regression protection, independent reference hashes,
same Runtime/owner retention and original-attempt replay refusal. A policy
regression also rejects primary speedup with a slower protected small profile.
Positive supervision remains injected; keys are automated, not physical human
input. Model/GPU/auth effects are absent.
The prepared auto-save regression uses a fresh Node fixture because the actual
Production client captures its independent tester-home at module load. It calls
the same helper used by the approved host wrapper against real HTTP, checks the
paused save/receipt and zero generation/tests, refuses changed intake and replay
before mutation, and opens the saved Mission in actual Ink for policy details.
`stable-runtime-host-native-test.mjs` checks actual CPU target/creation identity
and zero-member receipts after normal cancellation and an original CPU deadline.
These owned tool-Job fixtures explicitly use compatibility transport; they do
not waive or claim the strict admission required by a future real manual host.
Native supervision/cancellation and original-budget/unknown-intent coverage remain
in the existing supervisor, Job, harness-driver and cancellation suites.

node tests/ux-tui-recovery-test.mjs reads the archived MIS_MV16STI2 production
DTO and renders/operates actual Ink at 80x16/24 without a listener, model or GPU.
It verifies normal no-candidate versus failure, 2 recorded generations versus
1 measured candidate, candidate/baseline binding drift, unchanged pause clocks,
blocked release, long error/Doctor paging and saved-Mission navigation/retry.
The service methods are injected: this does not verify a real HTTP rejection,
live launch recovery or actual resource release. OPERATOR_UX_REVIEW_SOURCE_ROOT
can select the read-only archive root for an independent candidate checkout.
OPERATOR_UX_REVIEW_CAPTURE_FILE writes actual rendered frames for review.
--baseline imports the original modules from that source root solely to reproduce
the reported display regression; it intentionally fails on the original code.

The generic TUI's real-directory source-confirmation fixture initializes its own
temporary Git repository so a repository-local TEMP cannot inherit the parent's
.gitignore. Actual Ink keys verify ordinary two-file confirmation, cancel/error
recovery, nested baseline binding/removal, default exclusion and explicit per-file
opt-in. The test retains the source-review digest and rejects duplicate React keys
between generated and excluded rows. OPERATOR_UX_REVIEW_SOURCE_CAPTURE_FILE saves
these actual frames and the resulting fixture draft, without Runtime/model/GPU.

UX recovery rendering also reads archived MIS_MV1CFMBU to show its frozen
primary-only policy at 80x16/24 and in save/start review. Required profiles do not
become protected profiles; its original accepted outcome and bytes stay intact.
An explicitly labelled synthetic 3% policy checks display separation only and
does not provide hardware/adoption evidence or modify the real Mission.

`reference-feedback-regression-test.mjs` covers prospective independent-reference hashes, frozen legacy preservation, rejection before queue submission, Gate rejection when state/result agree on a drifted digest, bound benchmark feedback and unknown measurements. It runs on CPU with queue/source-reader doubles. `pending-test-submission-test.mjs` additionally checks the real Production HTTP read-back and persisted reference binding in a waiting queue request, without executing the backend.

`retirement-queue-scope-test.mjs` verifies frozen independent queue ownership:
sibling historical queues are preserved, foreign tasks inside the bound queue
still block, and corrupted current queues/manifest drift fail. It uses only
fixture storage and the actual read-only production preview, without a Runtime,
model, GPU, ACL or retirement effect.

`local-nvidia-recovery-inspection-test.mjs` verifies byte-preserving read-only
recovery inspection, recorded-preflight versus current-caller admission, explicit
loopback GET-only health identity, and refusal of foreign scopes/credentialed or
external origins. Fixtures use their own repository temporary directories and
HTTP server; no Runtime, provider, GPU, ACL or retirement effect is performed.

`claude-process-supervisor-test.mjs` includes a deterministic live-client race:
a successful result is written, natural exit publishes its bound zero-member
receipt, then termination reports OpenJobObject failure. Recovery must pass the
same receipt checks; foreign run/Mission/Job/PID/creation time, nonzero members
and missing receipts retain the original error. No model or GPU is involved.

`node --test tests/appcontainer-execution-test.mjs` covers plan/scope/hash admission,
provider refusal before authentication, missing or mismatched token evidence and
restart receipt drift. These are software fixtures: no AppContainer profile,
ACL, GPU or model is created. Live product/private-write/network acceptance is
separate from these checks and the previously completed version-query probe.

Provider and managed-Runtime preflight share launch admission, preserve blocking
resource details and give operator actions before any CLI/authentication probe.

The same suite covers actual Windows Temp short/long path canonicalization,
resource lease/receipt drift, host provisioning authority versus child grants,
and both providers refusing expired/missing resources before inspection/auth.
`python -I -B tests/appcontainer-provisioning-test.py` covers the narrow UAC/ACL
caller with fake ports and real temporary journals: timeout still alive despite
a result, UAC cancel, wait/exit failure, partial rollback, explicit revocation
recovery and whole-batch cleanup barriers. No real security setting is changed.

Generic TUI form tests combine actual Ink keys with real temporary directory
previews: common locations, visible folder confirmation, cancellation, read-error
recovery, explicit single-file baseline binding, nested relative identity and
source removal. Candidate run.py remains disabled; multiple baseline files are
never chosen implicitly. Picker buttons remain visible at 80x12/16/24. These
checks do not execute a model or GPU test.

P0 target/profile coverage: `mission-target-profile-test.mjs` composes Mission
creation, scope selection, application start and the final prompt. A prior Mission's
architecture-specific observation reaches a new Mission's first input with no
client GPU observation. Cases cover target conflicts, frozen restore, catalog
hashes, and unknown/no-match/read-failure separation. Actual Ink rendering covers
80x12/80x30. Production HTTP saves/restarts profiles with missing hardware/provider
binaries. Pending-attempt tests verify real frozen bundles and copied profiles.
These are software fixtures, not new live GPU/model or speedup evidence.

Round-experience and composed pending-feedback tests freeze retrieval before the
first test reveals an architecture, then continue a failed candidate in the same
round. They retain the exact context/selection, original clock and failure prompt;
known-architecture/hardware/explicit-scope changes and tampering still fail. A new
round retrieves architecture-specific advice. Previous failure fixtures omitted
the pre-test frozen context and did not cover this transition. Backend/model
effects remain fixtures, not live NVIDIA or model-repair evidence.

Candidate-generation and managed-runtime admission tests reproduce inherited
multi-file candidates where only the kernel changes in the next generation.
Real temporary Git workspaces plus provider doubles verify the pre-send inherited
manifest, strict rejection of partial declarations, complete admission and removal
of files restored to HEAD. Prompt audit tests reject foreign/stale checkpoint
metadata. These are software checks, not evidence of live model compliance.

Generic TUI integration also renders multiline learned observations through the
actual K panel at 110x30 and 80x12. Every page retains its title and return hint,
the final content line is reachable, and Esc returns to the dashboard. Empty
experience fixtures alone do not cover physical-line overflow.

State-domain/storage tests cover empty product normalization, explicit legacy
identity recovery, no goal-triggered template insertion, preserved existing C550
Missions and no implicit workspace. Generic production API tests start and restart
an empty Runtime, then save exactly one device-independent Mission with Agent/GPU
executables unavailable. Corrupt snapshots retain their global human-recovery
barrier without manufacturing a replacement Mission. Historical scenarios create
their own explicit fixtures instead of depending on production demo data.
The same generic API suite drives real Ink at 80×12 through the empty home,
empty existing-Mission list, new-Mission form, back and quit. No hardware is used.

Generic runtime safety and pending-feedback regressions cover real OP01's
compiler-log misclassification: PyTorch thread-local-storage header names cannot
turn a typed candidate exception into a network failure. The composed queue,
journal and feedback test admits explicit repair, preserves the original clock,
and carries the compiler error into the next prompt. Backend/model effects here
are fixtures; actual NVIDIA experiments are recorded separately.

The execution-package-store suite composes the real queue, package store and test
tool for user cancellation and a natural queue deadline. It compares the backend
cancellation context with the persisted queue cause and verifies unchanged input,
deadline and terminal identity. Prior queue-only and tool-only fixtures missed
the reason lost between those layers; this remains software, not GPU evidence.

Pending-test submission includes a declared oracle in the immutable bundle and
composes the real package preparer/store after candidate submission. It checks
that frozen oracle roles stay out of implementation dependencies, the independent
acceptance digest stays intact, and genuine dependency/acceptance collisions still
fail. Environment and adapter execution are fixtures, not hardware evidence.

Run-service tests cover committed pre-effect read failure, explicit retry,
unchanged budgets, mismatched identity rejection and prepared diagnostic replay
after a failed state save. Pending-feedback tests corrupt the real experience
store after settlement, reload persisted state, repair bytes and verify exactly
one Provider start with original feedback and deadline. Provider/GPU effects
remain fixtures; these checks are not actual optimization results.
Runtime-advance tests compose actual AgentRound, RoundExperience and Lifecycle
services for both automatic entry paths: durable failure, no background retry,
explicit recovery retaining clocks, and propagation of unrelated stale errors.

The generic TUI suites exercise I history with canonical report facts through real
Ink at 80×12: categories, scrolling beyond recent records, unknown measurements,
generation failure, failed refresh retention and exact snapshot export. The
Production API suite also reads actual HTTP history and verifies two independent
JSON exports and foreign-Mission refusal. Fixtures make no model/GPU claims.

`test:local-nvidia-harness-driver` checks API automation against actual TUI action
eligibility: start/submit/receive/continue order, lost-response reconciliation,
unknown-request refusal, original clocks, model/resource/identity guards and
canonical export retention. HTTP effects are fixtures; file journals, deadlines
and executor leases use real storage/process liveness. It makes no model/GPU call.
Cleanup additionally composes real queue files and production HTTP task routes:
unprojected waiting effects are cancelled without dispatch, foreign Missions remain
untouched, and unconfirmed/lost cancellations cannot release the lease. Missing
queue/trace identities block batch continuation while keeping the original export.

`test:local-nvidia-harness` validates every generated task's declared source paths,
batch/repeat/control membership, frozen input drift, and native/Python save-only
import/restart through real production HTTP. Its task-preparation acceptance is
fixture metadata, not a GPU claim; no Agent or operator execution occurs.

`test:experiment-launcher` uses the official TUI Production API startup with real
Runtime processes and HTTP stores: exact experiment reuse, restart retaining
learned records, A/B separation, foreign-service replacement refusal, and invalid
home/queue/mock-mode admission. No Agent generation or GPU execution is performed.

`python tests/runner-numeric-metrics-test.py` is a real CPU PyTorch check for
zero/tiny/large/empty outputs and direction/nonfinite failures. Run with the GPU
venv's Python when system Python lacks Torch; it does not execute a GPU. The
ordinary shared-GPU failure-result suite adds zero/tiny regressions and faithful
epsilon behavior to its hardware-free tensor fixture. The prior fixture ignored
epsilon and only exercised ordinary nonzero outputs, missing the false rejection.

With a PyTorch-capable interpreter, `python tests/runner-input-signature-test.py`
checks real CPU tensor fingerprints and the complete reference-cache correctness
path. It covers size-one strided, scalar, empty, expanded and channels-last values,
dtype/shape identity, cold-cache and cache hits, unchanged input storage, mutation
rejection and typed cache I/O failure. The prior preparation/numeric checks skipped
this cache path; tensor doubles did not reproduce PyTorch singleton stride rules.
The generic safety, experiment brief, pending feedback and harness driver suites
also cover backend cache provenance, no candidate regeneration, and stopping the
batch after typed or unknown blocked outcomes without suppressing candidate errors.

The generic TUI form suite also renders the actual Ink K panel at 80 columns /
12 rows for empty, inapplicable, facts-only, read-failed and feedback-recovery
states. It rejects foreign Mission/Project/round status and mismatched collection
identities. These injected snapshots validate presentation, not live storage.

`test:experiment-memory` checks trusted binding, store reuse and pre-run learning
refusal, same-Project chain membership, real file-backed round retrieval and the
exact prompt audit read inside a Provider start fixture. Both optional retrieval
conditions preserve mandatory feedback; mismatch stops before send. Trace/export
reconstruction retains selected versions and classifies missing/conflicting audits.
`test:experiment-storage` additionally covers real HTTP Mission binding/restart
and separate chain creation. No live optimization evidence is claimed.

`test:experiment-storage` uses real snapshot/store files and production HTTP to
verify A/B isolation and A restart retention. It rejects changed inputs, missing
stores and mismatched deployment roots before startup. Claude invocation checks
use a spawn fixture: fresh session, safe mode, managed read confinement and
foreign-root refusal. No real CLI/model/GPU execution is claimed by this test.

Ordinary Claude spawn mocks and CPU Job-receipt doubles inject
`fenceRegistryDir` below their own temporary
root. Isolating only bridge/run files does not isolate the permanent registry:
`start` checks it before provider/boundary admission, including each original
archive path. These fixtures must not inspect the user's historical fences.
Dedicated retirement tests retain their explicit populated fixture registry and
all original retirement assertions; production defaults and fences are unchanged.

`verify:claude-experiment-isolation` is an opt-in installed-Claude-CLI check.
An in-process local HTTP fixture sends actual Read/Edit calls through the CLI.
It checks local reads/creates, refusal of outside reads/creates and absence of
workspace/ancestor CLAUDE.md canaries in outgoing prompts. Expected permission
denial remains a failed Agent run, while the boundary check passes. Evidence is
retained under `OPERATOR_ISOLATION_EVIDENCE_DIR` (absolute) or the system temp
directory. The default release gate does not require an installed provider CLI.
This is real CLI enforcement with fixture model replies, not GPU/model optimization.

`test:pending-attempt` checks frozen-byte copying, strict baseline-source
preservation, fresh explicit start admission, original budget/release barriers,
lineage, snapshot/response-loss replay and intervening edits with real Git/journal
storage. `test:pending-tui-restart` exercises actual Ink chooser/open/Q/reopen/A
input, two owned production Runtime processes and real HTTP: one original test,
unchanged frozen bytes/deadline, and one new paused linked Mission. Hardware and
model execution are disabled, so neither test grants optimization evidence.

`test:pending-feedback` uses real Git workspaces, frozen storage, queue, journal,
domain Gate/accounting, archive and provider prompt preparation. Only the backend,
checkpoint and provider ports are fixtures: no model/GPU execution is claimed.
It verifies file conflicts, foreign/late/duplicate receipts, next-prompt feedback,
unchanged repair clocks, state-save recovery, stopped/budget/fixed/release limits,
and infrastructure/cancel behavior. A real file-backed experience repository
checks feedback reception before generation, next-prompt selection, verified
failure learning, rejected evidence and pre/post-write interruption recovery.
Fixture CPU artifacts also pass through the pure `deriveCpuExecutionProof` verifier
and receipt projection: canonical bare SHA-256 reaches `results_ready`, while
different or malformed evidence digests are rejected without state mutation.
Corrupt storage blocks recovery without rewriting. The execution verifier remains
a fixture, so this is software integration evidence. TUI logic covers F/R actions.

`test:pending-test-submission` composes real immutable files, journal, serialized
queue, production pipeline and HTTP server. It checks edited-workspace isolation,
baseline-to-candidate binding, repeated submission, snapshot-write interruption,
identity/override/budget/release rejection, detached failures and normal background
completion with another Mission selected. Fixture receipts grant no GPU evidence.
Background crash cases also verify the durable baseline precondition, scoped
inspection/replay, missing owner/ports and changed-version rejection. Lost queue
responses do not duplicate tasks. `test:queue-liveness` checks absolute deadline
caps, atomic expiration and restart of older rows without renewing their budget.
Its competing-submit fixture publishes each adversarial durable snapshot by
same-directory rename. The changed-request, competing-claim and terminal-state
checks keep their original assertions and deadlines; concurrent readers must not
see a fixture-only truncate/write gap. Production queue behavior is unchanged.
The frozen submission test also composes the Mission stop route and control
service: waiting cancellation, stop at baseline completion, running cancellation
with unconfirmed release, a second serialized task, late backend completion and
an actual absolute-deadline expiration. Stop persists before cancellation; the
next task waits for release. Late completion retains both backend truth and the
stop intent, without adopting or restarting the Mission. Hardware ports remain
fixtures; physical GPU fault injection belongs to the live fault campaign.
TUI logic covers explicit submission and phase labels without blocking navigation;
device preflight distinguishes frozen testing from Agent generation availability.

The short-lived recovery-test worker publishes its PID hint atomically. A 300 ms
deadline may kill it during writing; retrying reads of a permanently torn fixture
file cannot repair it. Deadline and process-tree release assertions remain unchanged.

`test:iteration-evaluation` covers distinct reliability/efficiency/performance,
unknown Token/cost/timing, complete correctness and receipt-bound comparisons,
baseline freezing through actual command prepare/apply/recovery, deduplication,
scope conflicts and reconstructible pinned export. `test:runtime-read-isolation`
checks both evaluation endpoints through real HTTP and unchanged state/queue bytes.
These reports/tests grant no live evidence. Reusing a later baseline, incomplete
coverage and treating unavailable zeros as usage are explicit negative cases.

`test:generation-origin` exercises actual manual and automatic entry services,
pre-generation ancestry binding, journal replay/input-drift refusal, independent
experiment identities and missing/negative timing observations. Queue/admission
tests verify backend timestamps survive terminal projection without clock fallback.
The real command journal is composed for managed and reference-fixture starts,
snapshot-write interruption, prepared replay and unknown Provider effects. This
catches intent writes after checkpoint effects that passthrough runEffect doubles
missed; input-intent immutability and unknown-effect recovery remain enforced.

`test:iteration-trace` verifies real snapshot/restart history beyond the 500/30/20
display windows, including multiple transitions within one commit, cross-Mission
scope, revision deduplication, pinned pages, write/commit failures, unreachable
prepared artifacts and corruption. `test:runtime-read-isolation` covers the real
trace HTTP route and unchanged snapshot/queue bytes. The trace test is registered
in the release gate; neither test starts a model or GPU optimization run.

Iteration progress: `loop-test.mjs` covers consecutive retained improvements,
legacy/live history recovery, interrupted duplicate st…19093 tokens truncated…ction in a fresh logical round,
complete mandatory round facts in the FINAL assembled prompt even when the
selection is empty (the formatter's always-present untrusted block then renders
zero items, and the mandatory facts stay outside it), a mandatory fact never
moving inside that block, an infrastructure failure never becoming an operator
symptom, backend-as-hardware rejected with `ROUND_EXPERIENCE_TARGET_INVALID`, a
retrieve-only legacy port still preparing without additional arguments, and a
selection error blocking the dependent Agent start instead of silently injecting
no knowledge. Two further prepare scenarios pin the committed-fact rules: the
newest committed same-Mission run history wins over a stale `iterationStats`
snapshot, freshness there only orders features of the same kind — the freshest
one must come first inside its kind and each kind stays capped, while an older
committed same-Mission fact may legally remain — and foreign-Mission,
foreign-Project and identity-less facts (even newer ones) never become selection
features. The committed `iterationStats` snapshot itself is produced by a run
that really exists in the newest-first archive, so the mandatory `run-previous`
round fact still names a committed run.

The repeat scenario is built from real transactions instead of a hand-written
attempt: both observations are written through the real repository, the previous
logical round's frozen context is produced by the real retrieval (and is asserted
to contain both records before any demotion is claimed), the current round id
differs so `prepare` runs a fresh selection, the already-finished `run-old`/
`candidate-old` attempt sits in the newest-first run history and the live
benchmark carries the current `run-new`/`candidate-new` attempt. An exact
completed attempt then demotes only the one experience record bound to its own
modification+parameters+conditions — identical four digests and execution
conditions with a different candidate/run still counts as the same attempt and is
audited with the `repeated-attempt` reason on that record alone — while a changed
digest, a changed execution condition, a missing candidate/run id or a
running/idle attempt claims no repeat and changes nothing; the control record and
an identical-digest record bound to another Mission are never demoted, and an
ordering assertion is only made where the records really share a tier. No model,
provider, network, Python or GPU process is started.

## Naming

- `*-test.mjs`: Node unit/contract/integration test.
- `*-test.py`: Python runner contract test.
- `e2e-*`: full production-path scenario.
- `*-extreme-test.mjs`: generated or adversarial state-space coverage.

## Verification Entry Points

```bash
npm run verify:local-c500-release
npm run verify:non-hardware-robustness
```

`npm run e2e:cpu-iteration` is the deterministic full-workflow E2E. It uses the
Reference Fixture for Candidate generation and executes lightweight Correctness
and Benchmark work in the standard-library CPU runner. The result is always
`source=cpu-e2e` and `liveHardware=false` and cannot prove C550 correctness or
performance. The non-hardware verification entry point includes this E2E.

`npm run e2e:cpu-agent-iteration` is the opt-in acceptance test that uses a real
local Agent plus actual CPU correctness and benchmark execution. It verifies
that an unmet Accept Gate closes the current round and starts the next Agent
round without harness intervention. It is excluded from routine verification
because it consumes a live Agent session.

On Windows the harness run root defaults to `os.tmpdir()`, which may use an 8.3 short
alias containing `~` followed by a digit. Claude can require manual approval for that
path. An observed permission rejection must now stop candidate admission and result-patch
recovery, even if the provider later emits a successful result or exits with zero.
Production roots inherited the same alias before storage-root canonicalization, so this
is not limited to the acceptance harness. New roots resolve their existing parent before
any Agent grant; the tests verify that this identifies the same directory without guessing
or changing permissions. Existing refused runs are not relocated or retried.
The printed `summary` carries `candidateGenerationPath`, `editToolStatus`,
`degradedGeneration` and `degradationReason`. Ordinary edit failures without a permission
rejection retain their existing patch-recovery behavior.

## Generic execution foundations

execution-package-contract-test and execution-package-store-test cover portable
multi-language envelopes, offline blobs, content/admission conflicts, directory
junctions, environment/artifact changes, preparation deadlines and recovery races.
execution-package-contract-test additionally pins the pure `contentDigest` helper
with literal SHA-256 vectors for empty and `abc` input, asserts the canonical
contract export and the legacy store re-export are the identical function, checks
UTF-8 string/Buffer and binary Uint8Array/Buffer equivalence, requires binary
bytes not to be stringified, verifies inputs are not mutated, and retains native
invalid-input rejection. The unchanged state-domain-boundary test remains the
authoritative transitive dependency check for the store-free preparer import.
execution-package-import-test and execution-package-import-service-test cover
directory/tar archive ingestion, complete dependency closure, explicit entrypoint
presence, unsafe source rejection and the application import→prepare boundary.
Their adapters are contract doubles, not evidence of an actual OS sandbox.
experience-service-test checks immutable versions, project scope and non-publishable
observations. codex-cancellation-test uses short-lived Node process trees, not a
model. agent-cancellation-liveness-test and generic-runtime-safety-test enforce
resource barriers and budget-before-dispatch behavior. HTTP request/client tests
use memory streams and loopback servers only.

`generic-iteration-fault-injection-test` integrates these boundaries through the
production queue/tool contracts. It injects package-inspection timeout, lost
submit response, structured runner failure, cancellation without release proof,
and command-journal acknowledgement loss; every case must converge without
duplicate execution or false terminal evidence.

local-cpu-runner-test executes bounded Python CPU subprocesses. It runs explicitly
in non-hardware verification, not as GPU or strong-isolation evidence. CPU fixtures
must provide a separate oracle and a complete exact testSpec; malformed matrices
cannot be normalized into success. Real Codex acceptance remains opt-in and is not
satisfied by these fixtures.

`windows-job-object-test.mjs` covers the Windows process-ownership adapter used by
the local C500 supervisor. It starts both a direct worker and a worker with a real
descendant, asserts that `TerminateJobObject` releases the complete tree, and
checks invalid executable/helper results fail closed. The adapter also rejects
named-Job collisions rather than attaching a new task to an existing owner. The
test is skipped on non-Windows hosts and does not constitute OS sandbox or GPU
evidence. `local-c500-recovery-test.mjs` exercises the same Job Object path in the
production adapter for parent restart, deadline, cancellation races and durable
single-launch recovery. On POSIX it additionally verifies detached
process-group/session identity and reaps a descendant after the group leader
exits; a fast POSIX supervisor may reap that descendant before the read-only
observation, in which case the terminal release receipt remains the assertion.
This case is skipped on Windows where Job Objects provide the equivalent
ownership guarantee.

`shared-gpu-runtime-test` is a read-only capability/policy contract test.
`e2e:shared-gpu` and `e2e:shared-gpu-service` are opt-in checks for the local
NVIDIA adapter and its production queue supervisor. They require the F-drive
CUDA environment, execute real GPU correctness/benchmark work, and mark every
observation non-publishable. They are intentionally excluded from hardware-free
release gates.


2026-09-16 environment-preflight coverage: round-experience-service exercises
separate timers, skipped non-GPU inputs, query failures, Mission/round limits and
late aborts; shared-gpu-experience-verifier tests digest drift and cancellation;
shared-gpu-runtime tests forced refresh, coalesced readers and no stale fallback;
automatic agent-round and manual agent-start-context tests assert ordering and
that preflight/budget failure causes no provider start. These additions are by
the primary agent under the user's direct-work authorization.

## 2026-09-21 P4 适配接缝

`package-port-test` 断言准备层的语言/环境/入口文件名来自适配器端口映射：缺映射、映射属于别的
适配器、映射字段为空都在组合期失败；同一个 factory 用非 Python 的第二套端口映射驱动真实包存储
而不改服务；端口映射不进适配器身份，因此不会平移包 digest；只读样例包会被真正组装一次，避免
参考实现烂掉。

`target-capability-test` 断言能力登记表里 `available` 是派生值、未验证能力永不返回 available；
真实环境解析器对未验证环境给出 `PACKAGE_ENVIRONMENT_UNVERIFIED` 且**不启动任何探测**，包存储
在 assemble 阶段就拒绝它。

`target-adapter-contract` 是统一的无目标硬件契约套件，经真实 `createOperatorTestTool` 与真实
准入合同覆盖目标错配、适配器/验证器版本漂移、提交不明（回执不可用或超时 → `executionUncertain`
且不重发）、取消无回执与坏证据；其中 `TEST_BACKEND_TARGET_UNSUPPORTED` 与
`TEST_BACKEND_RESULT_INVALID` 此前没有任何断言测试。三个套件全部走声明式替身，不启动 GPU、
驱动、Provider 或 runner。

## 2026-09-21 G-LOCAL-CORE 判定与批处理

`local-core-acceptance-test` 覆盖 §15.2 判定模块：只有「全用例正确 + 停机确认 + 无绑定冲突」的
候选才算交付；候选在噪声带内或低于目标时分别落到 `retained_no_gain` / `improved_not_adopted`，
而不是伪装成失败；缺基线是「没测到」而不是 0 微秒；缺生产决策是「未证实」而不是已采纳；一条被采纳
的候选不能掩盖同批里没跑全正确性的兄弟候选；冻结任务集必须是六族各两个不同规格，未知/拼错的任务
id 必须解析失败。噪声规则的上下界也被钉住：它高于实测结算内离散度、低于任务目标，且是只读报告阈值，
不进入采纳判定。

`run-g-local-core-batch-test` 用注入端口（`invokeMission`/`emit`/`now`）无 GPU 地覆盖批处理：未知、
重复或**显式为空**的任务列表都在派生任何子进程之前失败（空列表绝不静默展开成完整 12 个任务）；阈值
按实际请求的任务集缩放，子集在报告里如实写成子集而不会拿 12 去比；子进程的运行目录只认它自己那行
`retained artifacts`，没打印过的任务记作它自己的失败而不是借邻居的判定；被冻结为 `near-optimal` 的
规格一旦被采纳就记成发现而非通过。导入该模块本身无副作用，第一条用例直接断言这一点。

摘要比较按语义归一：同一条 SHA-256 在生产记录里有两种写法（驱动自己的字段是裸小写十六进制，它读的状态
记录带 `sha256:` 前缀），直接比较会把已交付的候选误报成 `candidate_decision_missing` 加两条绑定冲突；
真正不同的摘要仍然不匹配。

`e2e-shared-gpu-agent-iteration.mjs` 的 G-LOCAL-CORE 分支改为绑定**生产 Gate 自己记录的证据绑定**
（`decisionReview.gate.decision.binding`）：轮次归档由下一轮的 reset 写入，而达到目标的任务不会开启
下一轮，采纳路径的 `runHistory` 天然为空，所以归档在本地不能作为要求，只能作为交叉核对。身份不一致
（复核指向别的候选、Gate 绑到别的摘要或任务、基准指向别的候选、现场观测与记录不符）按任务各自上报为
绑定冲突；**缺**决策不是冲突，判定模块已把它答成未证实。两个套件都注册进 `package.json` 和两道验证门。

2026-09-22 recovery regression: `npm run test:run-g-local-core-batch` runs both
`run-g-local-core-batch-test.mjs` and `run-g-local-core-resume-test.mjs` (36 cases).
The suite covers durable start/settlement, actual exit reuse, frozen identity,
summary/result consistency, unknown and legacy refusal, lock ownership, orphan
files, junctions and preservation of earlier settlements after interruption.
Every invocation is injected; no model, GPU or production child is started.
The permanent resume suite was adapted by the upstream agent from its independent
acceptance checks after the bounded downstream authoring trial failed. The failed
candidate was not accepted or integrated. The existing release gate invokes this
same package script; do not run a second overlapping gate for the same change.

2026-09-22 count-integrity regression: `test:gate` checks malformed and conflicting
coverage counts through both the shared predicate and the real Accept Gate, plus
legacy omitted counters and numeric strings. `test:claude` preserves the inherited
PATH value using Windows-insensitive and POSIX-sensitive key lookup. These repairs
were completed by the upstream agent after the bounded downstream trial failed;
the failed attempts remain in the market history. No model/GPU runs are required.

Automatic best-source binding: node tests/automatic-best-candidate-test.mjs exercises the real immutable store, journal and serialized queue with synthetic backend receipts. It proves recovery/source identity without model or GPU calls. node tests/generic-runtime-safety-test.mjs additionally verifies released generation provenance across settled/unsettled Baseline projection, rejects foreign source attribution and preserves unconfirmed owners. Actual DeepSeek/shared-GPU results and all failed/zero-gain attempts are separate task evidence; neither these module checks nor shared-desktop GPU readings replace the full release gate or cross-device validation.

2026-10-08 automatic continuation checks: loop-test.mjs verifies accurate adopted-round text and exact undeclared-probe rejection in the next injected Agent goal. round-feedback-integration-test.mjs verifies source-admission facts survive normal round archival and JSON restoration. These local contract checks use injected providers and no GPU; the interrupted real attention trial remains one GPU acceptance round with three rejected generations, not proof of two unattended GPU rounds.

## Durable Job loss retirement checks

node --test tests/claude-job-loss-retirement-test.mjs tests/claude-execution-retirement-test.mjs tests/claude-job-loss-preview-test.mjs tests/retirement-queue-scope-test.mjs verifies exact approval/digests, fresh ordered absence, immutable original/lease archives, pending-commit reconciliation, idempotence, current queue barriers, permanently refused old Mission/session/experiment recovery, late success/event quarantine, and canonical state recovery before candidate admission. Fixtures use isolated directories and injected provider ports; no model/GPU is started. Legacy durable-Job eligibility is not broadened. Maintenance endpoint rejection and live artifact preservation are also checked by the retirement driver during the exact authorized operation; these checks never produce a queue verdict or publication evidence.

## Accelerator composition and Linux Agent lifecycle

`npm run test:accelerator-integration` verifies both dedicated adapters through the
same immutable store/admission/test-tool path with CPU doubles, plus metadata,
disabled/device/version errors and TUI/Doctor intake. No hardware is probed.
`npm run test:posix-process-supervisor` covers identity/release/cancellation negative
protocols; native Linux additionally runs real CPU group fixtures. Windows skips
those fixtures explicitly. `verify:linux-compatibility` is the target Linux entry.

Accelerator integration fixtures use the real package store, test-tool and serialized queue with explicit CPU service doubles. They cover completed simulation results, typed build failure, unconfirmed terminal release blocking the next task, immutable bytes, native candidate-layer mapping and original deadline preservation. Supervised preparation tests bind original receipt identities and retain foreign-release quarantine. The Production API fixtures start only hardware-disabled reference servers and verify no target task starts.

The command-recovery concurrent-inspection fixture waits for its injected prepare port to enter the suspended effect. A durable journal intent alone does not establish that readiness; the fixture does not alter production deadlines or recovery rules.

Preparation timeout fixtures use the existing injected store clock to distinguish expiry during validation from expiry after the adapter entered. They retain real abort timers, durable quarantine, authoritative release and stale-preparation rejection; filesystem scheduling does not decide which scenario was reached.

The final Ink experience/Doctor fixture waits for the response frame and for dashboard return. A completed API read alone does not prove React/Ink has rendered its result; existing bounded readiness waits replace those timing assumptions without changing product deadlines.

The production TUI architecture check preserves dedicated accelerator identity
precedence before the existing shared-GPU/C550 fallbacks. It verifies the exact
C500, Ascend910B and legacy C550 launcher scripts without performing discovery
or starting hardware. Behavioral backend/HTTP selection remains covered by the
accelerator production API and generic TUI production API tests.

The queue prepared-binding composition check verifies that accelerator identity
and port mapping come from the same selected backend, with the original frozen
shared-GPU constants as fallbacks. It retains instance/borrowed/inline mapping
refusals and all trusted-digest behavior and corruption cases.

The historical 2026-09-13 queue prepared-binding acceptance document and its
shared-GPU failed-experience behavioral contract remain unchanged. This target
integration extends only the supplementary source-wiring assertions to the
documented selected-backend identity/port variables; independent review of that
extension remains outstanding and is not implied by these local checks.

Bundled Node bootstrap: `test:bundled-node-package` retains real x64 archive/dependency SHA and member checks, then injects isolated Bash uname/checksum/ELF/tar ports and shell Node fixtures for x64/ARM64 selection, missing-package guidance, checksum/wrong-ELF/non-Linux rejection before execution, existing-install preservation, wrapper forwarding and retained failed cleanup. These are simulated architecture checks, not native Linux Node execution. Bash is required; Windows may set `OPERATOR_TEST_BASH` to existing Git Bash. Fixtures stay under the configured temporary root; no network, GPU, model or system setting is used. Runtime contracts and engineer steps are in `scripts/README.md` and `vendor/node/README.md`.

Bundled Node path checks use real filesystem canonicalization and external canaries: relative homes remain project-rooted from a foreign cwd, external absolute homes and escaping parent/bin links fail before write/execute. A literal external bin/node symlink is also checked when the host allows it (Windows EPERM is explicit); the ARM64 native verifier requires that case and accepts official internal npm/npx links. These additions do not change the simulated architecture classification or claim native Node execution on Windows.

Bundled Node npm/npx completeness checks remove each required local entry independently and put an executable fallback sentinel on PATH. The wrapper must fail with the missing-entry diagnostic and leave the fallback marker absent. The native ARM64 verifier repeats both cases with real Node and valid internal npm links; no network or hardware is needed.


Accelerator probe timeout coverage: `accelerator-integration-test.mjs`,
`metax-c500/adapter-test.mjs` and `target-start-admission-test.mjs` verify the
shared bounded timeout, isolated child arguments, original deadline propagation,
cancelled/expired cache rejection, and killed/signal/C500 failed diagnostics.
Injected CPU ports provide no real hardware or performance evidence.


Accelerator integration also verifies bounded package-preparation configuration,
single same-identity reconciliation, unchanged absolute deadlines, and refusal of
unknown/foreign/late recovery. Benchmark command coverage binds preparation to
the original Mission/round deadline. All use explicit CPU ports, not a live device.

`test:candidate-history` 验证跨轮源码与成绩绑定、历史隔离和重复实现准入；`test:metax-diagnostic-contract` 验证 ABBA 观察、候选/基线诊断配对、暖机 API 范围、共享预算和进程释放。两项均纳入 `verify:local-c500-release`，CPU 测试不证明真机性能收益。

`node tests/repository-adoption-service-test.mjs` includes `repository-adoption-replay-test.mjs`: two genuine local Git adoptions through the production application port, an injected CPU-only managed Agent start/projection, inherited-file removal, exact candidate bytes, idempotency, and refusal of missing base, patch/source drift, dirty user files and changed HEAD. It produces no model/GPU evidence. Temporary fixture repositories use `os.tmpdir()`; set TEMP/TMP to a project directory for local audits.

Shared Mission regressions:
- `multi-mission-runtime-test.mjs`: real Agent parsing/Git/journal with owner views,
  committed observations before held effects, shared CPU queue occupancy, original
  clocks, ordinary iteration and generate-only freezing.
- `multi-mission-command-recovery-test.mjs`: owner-scoped prepared/save-failure and
  ordinary Benchmark reconciliation, preserving selection and unknown outcomes.
- `test-resource-guard-test.mjs`: exact prelaunch owner, running/unknown barriers,
  closed permission and explicit Doctor route; no model or GPU execution.

`test:preparation-observation` replays host-only environment observations, first-frame sealing, actual immutable artifact/admission validation, TTL and resolver invalidation with CPU ports. A simulated 40-second preparation is a timing-contract check, not a hardware cost measurement.
R8 also checks read-only expired expected identities without TTL renewal, generation/
fingerprint/abort/deadline races, one owned CPU protocol observation instead of an
independent probe, and complete ordinary CAS/artifact/admission validation. Missing,
foreign, stale or invalidated frames fail closed after the worker; unconfirmed
release remains quarantined. Trusted adapter and resolver capability absence keeps
the legacy full-probe path; caller metadata grants no capability. The actual C500
adapter/CAS/resolver success composition is POSIX-only and explicitly skipped on
Windows, where the actual capability refusal and a labelled generic CPU protocol
port are checked separately. No global platform override or GPU claim is made.
The C500 Python runner tests check the entire target observation identity except
rawMxSmi, including executable/digest/timer/extra and bool-versus-number drift, before
any frame or entry import, then the original load/smoke order. CPU doubles prove
protocol behavior only; native POSIX process release and hardware qualification
remain separate checks.

`test:runtime-maintenance-service` covers pure reference observation separately
from policy adoption, real `cli_` exclusion and the compatible combined entry.
`test:runtime-state-pipeline-service` uses the actual reference projection to
verify busy/paused all-Mission observation and budget settlement without device,
Knowledge, pending preparation or adoption effects. `test:runtime-read-isolation`
retains the real HTTP GET/SSE non-mutation and explicit-advance assertions. These
are CPU regressions and provide no live C500 evidence.

The maintenance/pipeline CPU regressions also enforce terminal observation ->
guarded collection -> policy adoption ordering. The original journal integration
assertion observes completed evidence before automatic publication and is kept
unchanged.

## Shared-device admission regression

`test:runtime-lifecycle-service` covers four already-started Mission owners across
repeated serial test admissions through the real Lifecycle, Mission scope and
application pipeline with explicit CPU backend ports. New test claims rotate the
next admission owner; busy polling and UI selection do not. Original clocks and
selected-Mission state remain unchanged. `test:runtime-advance-service` checks the
narrow CPU patch allowance after stop/pause/release/budget guards, including
expired-clock denial. `test:autopilot-candidate-action-service` checks the real
Autopilot ready-candidate entry and existing journal/Git policy path. These
regressions neither call a model nor establish hardware performance gains.

`test:candidate-search-strategy` verifies bounded search decisions, unknown
budgets, same-round repair identity and source/measurement isolation. The real
managed start path in `test:prompt-audit` checks that both provider modes receive
the exact frozen strategy recorded before send. These checks prove policy and
delivery behavior, including three/five-round advice bound to the frozen Mission,
not bounded-round model success or hardware performance.


`test:iteration-plan-diagnostics` replays the retained OP12 and GEMM R2 malformed
plans through the real parser, admission and automatic recovery feedback. It
checks bounded field errors, unknown fields, original string/array limits and
unchanged acceptance. The shared format contract is rendered in the generation
prompt. `test:runtime-advance-service` also checks resolved-test clock closure
while another Mission owns the device: no early count/completion, new effect,
altered verdict or renewed deadline; unresolved, paused, expired and unreleased inputs
remain blocked. These checks do not assert model or hardware performance gains.

候选工具的 CPU 合同检查为 test:agent-candidate-tools 和 test:agent-candidate-mcp：
覆盖当前轮绑定、计划校验、真实 Git 源码与 stdio 交接、不可替换提交及原时钟。
Claude 生命周期与 Runtime 候选准入原检查覆盖接入后的配置和释放后准入。
这些检查不调用模型或 GPU，不能证明算子收益。

已安装 CLI 的隔离检查可用 OPERATOR_ISOLATION_CANDIDATE_TOOLS=1 启用同一
claude-experiment-isolation-test.mjs 的工具分支。仅本地 HTTP 脚本响应，验证
实际工具列表、方法交付、Bearer 认证、隐式上下文不加载及越界拒绝；不请求真实模型。
它是显式资格检查，不要求每台 CPU 门禁主机安装 Claude。

The runtime lifecycle regression also uses the real autopilot/pipeline to check
that baseline-ready first generations precede a new test claim while shared
resource, pause and original-clock guards remain effective. Round experience
and resolver regressions cover completed-clock collection, propagated probe
deadlines/cancellation and bounded qualification reuse; these are CPU contract
checks, not evidence of additional hardware speedup.

### Standalone analysis application/API

`operator-test-service-test.mjs` covers source-bound standalone diagnostics, exact
frozen Agent context, original Mission/round clocks, concurrent durable
idempotency, read-only bounded feedback, source/simulation/unsupported-backend
rejections and thin HTTP forwarding. Two Mission owners plus an ordinary candidate
use the same real queue and must observe one backend execution slot. Optional
`--retained-analysis-root <shared-evidence-directory>` replays retained queue and
Mission records on CPU with historical clocks; it is not hardware evidence.


The Gate, business-conditions, candidate-search-strategy and reference-feedback
regressions use the unchanged shared Python pair producer with CPU sampler ports
to exercise ordered-window projection: sequence/settlement/scored identity,
direction crossing, exact suite ties, separated improvements/regressions, unknown
overlap and legacy scalar-only best evidence. They keep raw final values and
baseline/correctness usability separate from directional claims. Absolute-us,
legacy/CPU and frozen all-profile non-regression rules remain covered. These
contracts do not establish GPU gains or statistical/cross-run confidence.


The throughput scheduling regressions compare the same resolved, collected state
with an idle and busy shared device. Both use the existing CPU generation path;
initial generation and pending experience collection retain target admission.
A real Lifecycle/Pipeline/RuntimeAdvance composition holds another owner device
effect unresolved and checks that the ready CPU turn commits first. Per-pass
accounting/start/clock limits, original budgets, observe-only and release guards
remain covered. These CPU checks establish call ordering, not hardware speedup.

Workflow summary and dashboard checks consume current Gate-produced policy
identities while retaining the explicitly supported old policy and refusing
unknown versions. This read-only compatibility does not migrate old decisions.


Question-driven optional diagnostic regressions preserve the complete formal
correctness and interleaved benchmark matrix. They decline missing-metric or
unbound profiler requests without rejecting the candidate; verify omitted-role
legacy receipts and frozen plans, candidate-only counters with paired tracing,
and real bound process costs with shared-role deduplication. Missing cost stays
unknown and simulated costs are excluded. CPU checks establish these contracts,
not hardware savings or model decision benefit.


The existing runtime-read-isolation suite also enables host-owned runtime timing
in the real server composition. It verifies bounded log-only stage records and
unchanged GET/SSE/queue inspection isolation, then checks the ordinary disabled
log path during autonomous advancement. These CPU spans are not GPU performance.


R7 recorded-experience coverage uses the existing package-store,
shared-gpu-experience-verifier and round-experience-service suites. A real
private temporary CAS composes the public store, terminal verifier and collection
service with a CPU adapter/file witness. Resolver or current verifyAdmission
calls fail the record-only positive; package bytes and original clocks remain
unchanged. Missing legacy snapshot, expired/unknown/pre-admission original start,
foreign source/spec/backend, superseded preparation, unreleased ownership and
native artifact tampering reject. New current-environment drift still rejects
execution admission. These are CPU contract checks, not GPU or timing evidence;
all legacy rejection assertions remain in place.

R8 preparation-observation 组合还用现有 `createTestResourceGuard`、真实 CAS store 与 `createSupervisedPreparationExecutor` 检查外部 Mission 队列及准备屏障：忙时不得创建 worker、不得无故 quarantine，错误仍须被原 guard 识别为延后。实际 C500 适配器的此组合仅在 POSIX 执行；Windows 使用明确的 CPU 协议端口，不声称已验证 POSIX 或 GPU。


The existing Accept Gate and Agent round suites cover current same-source baseline
A/A admission using the shared CPU ABBA producer: both ordered ratios must remain
within the frozen matrix tolerance, after source/semantic/package binding and exact
trusted timing-entrypoint facts. Missing facts remain unknown; body flags cannot
supply them, and partial/analysis evidence cannot become a formal observation.
The small literal R6 replay preserves its original raw-source SHA and missing
entrypoint metadata. A separately labelled current CPU replay of its approximately
9% discrepancy is refused without replacing the raw values or resetting Mission/
round clocks. Public buildBaselineEvidence -> applyOperatorTestSnapshot -> real
round guard refuses provider/reset/queue effects. Current derived CPU receipts
keep the prior source-drift regression on its second-read branch; the archived
initial-baseline fixture is unchanged. Ordinary optimized candidates, distinct
actual oracle timing entrypoints and legacy unpaired readings keep their original
comparison path. Exact binary tolerance boundaries and adjacent 2% values retain
the original no-epsilon relative formula. C500 private/public/coordinator receipts
must agree on run/run/shared inputs; Ascend CPU execution records its actual
reference or benchmark_reference choice. These tests do not establish hardware
stability, causal noise attribution, or performance improvement.

The reference-feedback regression additionally exercises the shared CPU
producer's host-selected same-source/run baseline stopping rule: stable biased
early windows consume only the remaining original allowance, first full null
agreement is retained, and a persistent bias exhausts eight without a verdict.
The public reader/collector chain checks its bound marker and rejects role,
source, callable, marker and already-qualified-earlier-window conflicts.
Unmarked biased rows retain their original rejection. These synthetic sequences
do not append observations to an old hardware run or prove hardware recovery.


`node tests/local-c500-recovery-test.mjs` also replays selected immutable R9 JSON
sidecars and the R10 complete census through the host-selected cancellation
verifier. Its temporary CPU store rebinds paths/inventory pins explicitly. A
trusted CPU census port proves verifier and existing cancel behavior on Windows;
it is not actual Linux process-release acceptance. Tests retain the original
physical `confirmed=false`, task error, source identity and deadlines; reject
missing/foreign bindings, incomplete parent/census and live identities; refuse
unknown/conflicting append receipts; and prevent caller-forged authorization or
restarting the terminal task. Original archive bytes are only read and remain
unchanged. No model, GPU, external network or historical operator code runs.
The legacy 13-case recovery group has a 60-second aggregate CPU test container;
its measured first 12 cases consumed 28.450 seconds before the old 30-second
container cancelled the final race check. All per-operation observation windows,
original task deadlines, cancellation limits and release assertions are unchanged.
The lock-read regression uses six concurrent real adapter submits and injects
exactly two EPERM/EBUSY reads for that task's metadata.lock on Windows. Admission
still finishes within the original two seconds; EACCES and the non-Windows branch
propagate the exact injected error. Windows branch simulation is not Linux kernel
or real maintenance acceptance. No execution is advanced by this lock fixture.

The independent experiment storage HTTP fixture allows 15 seconds for its POST
mutations with a body, which can execute several real Git and workspace steps.
GET requests retain three seconds. This CPU fixture transport allowance does not
define a product latency SLA; all isolation assertions, the five-second stop
limit, operator budgets, correctness and performance thresholds remain unchanged.
The original project/Mission mutation timeouts remain in release failure evidence.
Git/workspace work can explain transport cost, but its contribution to the failed
Mission request is unmeasured; this test change makes no performance claim.

`node tests/automatic-best-candidate-test.mjs` is an additional nearest CPU
combination check (not added to the existing full release-gate list). It covers
source-only historical policy integrity, real HTTP route/application/journal
commands, immutable source and real temporary Git observation, two candidate
Missions waiting on one real queue, serial software-backend completion, current
Gate projection, no Agent/round creation, normal stop and persisted readback.
It also checks exact terminal/released post-deadline replay without new effects,
unknown/foreign/active rejection, raw baseline/source tamper and forged provenance.
Synthetic baseline/backend receipts are fixtures, not hardware or model evidence.
The original automatic-adoption fixture explicitly supplies its required
Mission/source-run adoptionBase; existing A/B retention assertions remain.

The experience-service and round-experience-service suites cover both public
retrieval ports with legacy and selection policies: hardware execution records
need matching explicit operator, one concrete dtype and exact flat safe-integer
nonnegative primary dimensions for fresh use. Missing/unknown/mixed/nested,
unsafe, partial or mismatched conditions cannot fill quotas. Authorization,
status, expiry and version pins precede these checks; human/CPU/simulation useAs
and nonpublication remain unchanged. Getter and provenance guards are retained.
`fixtures/historical-untyped-hardware-selection.json` is static synthetic data
once generated by the pinned pre-eligibility pure contract/selector; its source
hashes are embedded. Tests do not load old output code. Default validation,
formatter and same-round restored bytes remain valid without retrieval; fresh
single/inflight retrieval rejects them before ready or context writes, and a new
round uses the current filter. Explicit undefined/null options are rejected.
Inflight rejection covers shared error propagation; it does not isolate the
waiter's post-success fresh check. These CPU contracts do not establish actual
GPU evidence, environment equivalence, recall benefit or performance gains.


The existing MetaX runner, typed-observation, shared-GPU experience-verifier and
candidate-generation suites also cover the frozen reported-target-label contract.
Explicit CPU property ports prove same-device API reads, mx-field priority and
absence-only fallback, complete raw ASCII tokens, derived bounds, full environment
mirrors and unchanged failure/authority rules. The public target helper and snapshot
projection reject malformed, extra, missing and inconsistent fields; legacy absence
and NVIDIA/Ascend projection remain covered. A real temporary CAS protects the
original property observation against self-consistent result, queue and evidence
rewrites without fresh admission or a current device probe. Actual in-memory Wiki
import and round preparation require a newly reviewed exact label and explicit
capabilities; no compatibility alias, unknown architecture or inferred capability
can fill eligibility. The generic source-label limitation reaches all target and
Agent tool prompt paths. These CPU fixtures prove no physical ISA, actual hardware
property, useful Wiki source review, operator correctness or performance benefit.
The author phase uses syntax checks only; behavior requires the combined release.


统一知识库的新增验收沿用既有测试入口：experience-service 覆盖共享材料审核、缓存重试和历史兼容；experience-selection 覆盖显式版本策略及可注入片段；round-experience-service 与 pending-feedback 覆盖原候选、条件反馈和 journal 部分写恢复；generic-tui-form 覆盖真实按键和反馈身份显示。以上为软件检查，注入的 CPU 证据端口不表示 CPU 产品后端已具备可信执行包，也不证明 Agent 采用或性能提升。完整发布仍运行既有 local-c500-release 与包含它的 non-hardware-robustness。


`test:shared-material-review` uses owned temporary source/rights snapshots and a
host-selected review file through the existing Experience Service and HTTP
ports. It checks exact record/version and complete material identity, revocation,
expiry, unsafe files, dynamic Workspace exclusion and ordinary-request spoofing.
These controlled CPU fixtures prove software authorization behavior only; they
grant no real material rights, operator correctness or performance conclusion.

Its real Product composition case uses a legal persisted snapshot larger than
64 MiB, with the complete Project and Mission catalogs after that boundary.
Sharing must succeed, and a newly committed overlapping Workspace must still
deny reactivation. The original request, startup and cleanup deadlines remain;
there is no catalog truncation or cached permission decision. This is a controlled
CPU software check, not approval of actual shared source materials.

The round-experience-service suite also checks new-U diagnostic counter/trace
diversity under the original two slots, single-tool fallback, infrastructure
priority, exact units and basis identity, overlong complete-literal rejection,
foreign/unbound source rejection and no borrowing from older measurement groups.
Public source-observation/history/catalog producers feed explicit CPU fixtures;
no helper export or Product/hardware authority is supplied. An old trace-only U
query/context/selection/catalog survives same-round retry and JSON reload with
the original public round clock. Default D remains exact. These checks establish
software projection and compatibility, not retrieval benefit or Agent/GPU gains.

The round-experience-service suite also exercises the public unified problem-intent
projection with independently declared English, Chinese and mixed CPU scenarios.
It checks own-topic aliases, complete goal/title scanning and balanced bounded
excerpts, fixed topic order, version-only and ordinary-tuning limits, and embedded
identifiers after the complete public feature merge. Candidate paths and unbound
metric prose cannot supply intent or target facts; adding declared topics preserves
the existing bound counter/trace/performance facts and their source/unit basis.
Real in-memory create, prepare,
retrieveWithSelection and formatter calls admit only applicable reviewed parts;
unrelated, wrong-scope, conflicting-hardware, unknown-required and private records
remain excluded. Existing default-D output and old same-round raw-intent contexts
survive retry/JSON reload without renewed clocks. The default request remains 7
items, with the unchanged global hard cap of 20; UTF-8 and character caps remain
unchanged. No old gold/heldout or retrieval results are used; these CPU
software fixtures prove no Agent adoption, actual device applicability or gains.
The experience API checks include verbatim source-excerpt preservation through
create/import/probe/formatter, invalid source indexes and portable-basis rejection,
hardware-specific excerpt isolation, old frozen-context preservation and the
host-resolved source/feedback identity boundary. Round checks verify shared
source-aware query preparation, bounded read failures and no reread after freeze.
These are software contracts; lexical hits do not establish useful advice,
implementation, Agent adoption or hardware benefit.
Role-separated retrieval checks additionally exercise local-binding/syntax
noise, full qualified-call matching, current errors versus long source context,
structured/log feedback, visible retrieval gaps and source-only background in
the actual frozen prompt. Newer success versus historical failure is checked
at the existing round query entry, without rewriting original facts.
# Lean same-operator iteration checks

The targeted `agent-directed-iteration`, `agent-directed-runtime-integration`,
`agent-directed-prompt` and `mission-lean-configuration` tests cover opt-in
candidate isolation, original command recovery, automatic continuation, source
selection, CPU freeze while tests run, cancellation release and the actual Ink
configuration form. `local-c500-screening-result-test.mjs` checks runner/service
screening evidence binding; `metax-c500/funnel-test.py` checks staged execution.
CPU provider/device doubles do not establish live C500 performance or model
optimization benefit. Existing legacy regressions remain separate.
