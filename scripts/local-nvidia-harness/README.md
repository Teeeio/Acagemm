# Local NVIDIA harness inputs and API admission

## Capability task materials (CA01–CA24)

`prepare.mjs <new-absolute-root> --suite capability --target C500
--time-budget-ms 3600000 [CAxx ...]` uses the same exclusive preparation entry.
It writes `tasks.json` with `entries` and the ordinary per-task
`run.py`, `oracle.py`, `mission.json` files. It never starts a Runtime, Mission,
model or device. Original invocation without `--suite capability` still prepares
the unchanged OP01–OP20 definitions; target/budget overrides cannot alter those.

`capability-tasks.mjs` and `capability-advanced.mjs` are declarative materials for
eight categories, each ordered basic/medium/hard: elementwise fusion, layout and
indexing, reduction and scan, normalization, matrix multiply, convolution,
attention, and quantization. CA03/08/12/15/21/24 are the preselected repeat set.
Each fresh seed is ordinary PyTorch; the requested candidate language is Triton.
Historical optimized candidates and the original native-CUDA seeds are not used.
The category/difficulty labels express task structure, not a measured difficulty
ranking or a claim that task sizes cover every production workload.

The capability suite primarily covers float32. Quantization explicitly declares
INT8 ties-to-even rounding, saturation, zero-scale behavior and INT4 signed
nibble packing, group sizes and tails; metadata uses the declared integer or
Boolean types. This is not FP16/BF16 coverage. Independent references do not call
the candidate or performance baseline. Original reused semantics and source
definitions are recorded per entry, including explicit intermediate rounding.

Every task retains 24 correctness cases (four categories, six deterministic
patterns), three benchmark profiles, 50 warmups, 200 samples and the existing
settling limits. Floating output tolerance remains atol/rtol 1e-3 and cosine
difference below 1e-5; INT8 output is exact. CA inputs and references are new
generic task material, not replacements or reduced matrices for any fixed
operator Profile. Target readiness is still unknown until qualification.

CA19 input construction explicitly materializes contiguous q/k/v after scaling,
as required by its existing tensor declaration. Shapes, values, seeds, cases,
profiles, independent reference and baseline are unchanged. This affects newly
prepared Oracle bytes only: existing frozen inputs and their failed evidence
must remain intact, and a new source manifest and hardware qualification are
required. The CPU regression `tests/local-nvidia-capability-attention-layout-test.py`
checks all 24 cases and three profiles with ordinary and noncontiguous input
storage; it does not establish behavior or performance of a MACA device.

Use the existing `check-inputs.py <root> --device cpu --report <new-file.json>`
for preparation. It now calls the unchanged production tensor-contract helpers,
so derived output dimensions such as stride-2 convolution OH/OW are admitted
consistently; output equality is still checked against the independent oracle.
CPU preparation is never a queue verdict or evidence of GPU correctness or speed.
The task manifest records the approved maximum of ten candidate attempts and
1/3/5/10 checkpoints as metadata; the actual execution entry must enforce its
own frozen limits and record failures. Preparing a task does not start its clock.

`start-approved-attention-host.mjs <reviewed-preparation.json>` is a manual
ordinary-PowerShell entry for one reviewed independent experiment. It checks
frozen source/input identity and an unused attempt, selects the existing approved
provider in memory only after fresh CPU supervisor admission, then calls the
public `tools/local-c500-tester/stable-runtime-host.mjs` port to show the original
TUI. That TUI owns the existing loopback Runtime. Startup itself performs no model
or GPU task and writes `manual-host-ready.json`; keep the original terminal open.
The user must not reuse a preparation whose source changed or whose run began.
The bootstrap supplies the existing Node/Git tool paths in its process
environment; users need no separate PowerShell environment-assignment line.

`run-approved-attention.mjs --run <preparation.json> --attach-host
<manual-host-ready.json>` uses that exact Runtime through the existing Production
API. It never reads provider credentials in the connected tool process, changes
Runtime ownership, creates a fallback service, or transfers a CPU receipt into
live permission. The original Runtime still checks each real provider supervisor
before target resume. Model count, matrix, clocks, evidence limits, queue
serialization and effect-intent recovery retain their existing contracts.
The driver cleans up only its Mission, records `runtimeRetained:true` when the
same manual host remains alive, and releases its lease only after actual Mission
resources are confirmed released. A retained Runtime is distinct from a stopped
Runtime; batch continuation still requires the original stopped-Runtime contract.
Replaying an already started attempt remains refused. This is not a persistent
task broker or a service for unrelated experiments.

Public `approvedAttentionEnvironment` and `readApprovedProvider` are shared
bootstrap adapters for the original bounded driver and manual host. The latter
keeps the existing provider ID/service/model/read-only database contract and
never serializes credentials into the host record.
`assertApprovedAttentionBootstrap` checks every original approved budget, the
exact registered provider, frozen matrix and Mission wall limit before either
manual startup or attached execution. It changes no Profile semantics.

`retirement-queue-scope.mjs` verifies the frozen independent experiment through
the public storage port, then exposes only that Runtime's production queue read
port. Explicit data/runtime roots disable legacy migration. Every unknown or
unreleased task in the current queue still blocks, including foreign Missions;
corrupt queues or manifest drift fail. Historical queues in other stores remain
separate audit observations, never rewritten as released or silently merged into
this experiment's scheduling authority. Physical sharing requires an actual
backend/resource binding, not a shared repository path or an old missing field.

The [stable-host recovery procedure](STABLE_HOST_RECOVERY.md) provides the exact
operator CPU entry and read-only status command. `inspect-recovery.mjs
<reviewed-decision.json> [--api-url http://127.0.0.1:PORT]` pins the original run
and lease digests/identities, reports the retained clock and recent preflight
caller/timestamp identities, and optionally GETs an explicit loopback health
endpoint without following redirects. It never imports the auto-starting
production client, starts/replaces a Runtime, writes state/leases, authenticates
a provider, or runs a model/GPU. Recorded preflight success is diagnostic only;
future execution must prove its own caller. The existing old resource barrier
remains intact; an explicit retirement approval does not itself execute it.

`preflight-supervisor.mjs` is an operator-invoked CPU-only entry for checking a
stable caller before any live work. It calls the public strict supervisor
preflight, retains an exclusive UTF-8 receipt under
`.tmp-real-agent/supervisor-host-preflight`, and exits 2 when independence cannot
be proven. It never creates/resumes a Mission, starts a provider/GPU, retires a
run or removes a lease. Run it from the operator's existing ordinary terminal
outside the tool session; that is a different caller lifetime, not changed Job
limits/ACLs. A positive result must be observed, never assumed from the launcher.

This directory prepares and drives the local task set in
`docs/development/LOCAL_NVIDIA_HARNESS_TODO.md`. Preparation/admission never launch
models or tests. The explicit run entries call the production API; no tool here
implements workflow/Gate rules or writes Runtime state.

`batch-plan.mjs` prepares exclusive batch/experiment directories, verifies every
declared input exists and matches its digest, and binds task, repeat, condition,
initial memory and exact system source to each manifest. Foundation has five
tasks and fifteen held out; coverage has twenty; repeats have six times three;
memory comparison pairs OP01/OP09/OP14 under local-only and facts-only conditions.
Failed samples remain in their original directory. Continuous chains are separate.
The batch stops for attention when no response model was observed, including a
provider timeout with a clean driver exit; it does not repeat the same channel
failure across every operator. Ordinary failed candidate outcomes remain records.
`prepare-batch.mjs <request.json>` accepts the explicit arguments of `prepareBatch`;
`inspectBatch` refuses drift instead of silently adopting a newer source version.

`admit-experiment.mjs <batch-root> <experiment-id>` is a save-only production API
client. It creates the managed project through `/api/projects`, seeds only its
initial source files, then imports the ordinary Mission specification and reads
the evaluation export. It verifies identity, matrix, initial store and absence of
Agent/test runs. Repeating admission reopens the same paused Mission. It uses the
official TUI runtime launcher and stops its own service on completion. It writes
an exclusive admission receipt, never a workflow snapshot, queue verdict or
optimization success. Run `npm run test:local-nvidia-harness` for real HTTP
admission with fixture preparation metadata; that test does not call models/GPUs.

`run-experiment.mjs <batch-root> <experiment-id>` starts actual Claude/NVIDIA
work using the same TUI API helpers and `deriveTuiViewModel` action eligibility.
It only chooses start/submit/settle/continue; original server clocks, frozen
Candidate identity, queue serialization, Gate and collection remain server-owned.
`run-batch.mjs <batch-root>` invokes these workers in the frozen sequence. It
retains failed samples and stops on unknown outcomes, source/model identity drift
or unconfirmed resource release. No speedup verdict is assigned by the driver.

On Windows, this execution entry first runs the CPU-only
`preflightIndependentSupervisor` port and requires strict independent supervision
through `OPERATOR_REQUIRE_INDEPENDENT_SUPERVISOR=1`. It uses existing Job breakaway
permission without changing host limits or ACLs. An ancestor Job that still
contains the suspended supervisor blocks before provider/GPU work; no compatibility
fallback is allowed for this controlled run. The result retains the preflight
diagnosis and original clocks. Failed/uncertain CPU admission also retains the
experiment lease for inspection. This does not retire or release a previously
interrupted Mission; its resource barrier and lease still apply. Non-Windows
execution and ordinary Runtime transport remain unchanged.

Cleanup inspects the official read-only queue list as well as Mission resource
projections. It cancels unresolved tasks belonging to this exact Mission through
the existing API, including effects not yet projected by the command journal;
foreign tasks are untouched. Only terminal tasks with explicit release confirmation
permit lease release. Cancellation requests/receipts enter the client event log;
lost responses fail closed. Queue identity changes or missing tasks also fail closed.
The saved result includes queue cleanup facts and an identity audit against the
canonical test export. Missing projections stop the batch even after safe release;
the original report is preserved, never padded with invented test evidence.

The driver records `attentionRequired` and structured `stopFailure` provenance.
Infrastructure classification reuses the public production evidence predicate;
blocked tests/feedback, interrupted runs and human-action stops cannot advance the
batch just because the executor exited cleanly. No-feedback outcomes and legacy
records without an explicit stop assessment require review. Ordinary settled
candidate failures remain eligible for continued coverage; neither a safe stop
nor batch continuation asserts an optimization gain.

`execution-records.mjs` keeps original batch/Mission deadlines, fsynced client
intents, receipts, per-feedback canonical evaluation exports and immutable result
files outside Runtime state. A lost response is reconciled against the server's
recorded transition; an unproven request is not automatically sent again. The
exact response model is required before tests/continuation and held fixed within
an experiment; configured aliases never replace observed metadata. Unknown cost
remains null. Agent budget comes from the frozen config; evidence count is capped
without changing any production retry/round contract.

`execution-lease.mjs` excludes other harness workers in this checkout. Only a
verified release frees it; hard watchdog termination leaves it for investigation.
`run-experiment.mjs ... --recover` can claim a dead executor's lease only for the
same experiment. It reconnects to the persisted port and original clock; live
owners and other experiments are refused. Other shared-host GPU workloads are
outside this lease, so results remain nonpublishable. The installed runner still
owns execution-level release/cancellation truth.

`npm run test:local-nvidia-harness-driver` checks orchestration with actual TUI
eligibility/model contracts and fixture HTTP effects, plus real durable records
and live/dead lease ownership. Real model/GPU closure is a separate acceptance.

`tasks.mjs` exposes the twenty task definitions and `buildTask(id, repository)`.
It returns ordinary generic-Mission specifications and source text. The caller
must exclusively materialize them in a fresh directory. The baseline's `run`
is a competitive PyTorch primitive/expression; `reference` is independently
written, usually in float64; editable `run.py` is the initial implementation.
OP01 and OP07 start with simple native CUDA kernels; other tasks start in PyTorch.
No redundant copies or unreachable performance target are added to force gains.

All tasks currently declare float32 arithmetic, int64 indices and bool masks as
applicable. Inputs are finite; invalid indices and NaN/Inf are outside this
version's domain. Their boundaries, layouts, reductions and all-masked semantics
are explicit. This is a first local harness set, not general dtype coverage.
The exact GELU baseline uses the stable erfc expression: the standard float32
erf-based primitive rounds negative tails to zero, conflicting with the declared
cosine criterion on small outputs. This is required numerical work, not added
copy overhead. Matmul and convolution disable TF32 in the frozen oracle.
Twenty-four deterministic cases cover four categories and six input patterns;
three benchmark profiles use 50 warmups, 200 samples and the production settling
contract. A faster initial implementation alone is not competitive speedup.
Conv2D and prefix-sum start from normal library calls and deliberately contain no
manufactured optimization margin. The split-channel Conv2D candidate failed the
exact-zero cancellation case on CUDA; the standard full convolution passed.
Those failed preparations are retained separately, without changing the cases.
The attention baseline materializes its output when CUDA SDPA returns a strided
tensor, as required by the unchanged contiguous-output contract.

Prepare with `node scripts/local-nvidia-harness/prepare.mjs <new-absolute-root>`.
Optional trailing task IDs prepare only those changed tasks. Validate with
`python scripts/local-nvidia-harness/check-inputs.py <root> --device cpu|cuda
--report <new-report.json>`. Reports describe only the tasks actually checked;
prior failures remain evidence. CUDA native preparation uses the same UTF-8,
ASCII temporary-directory and venv Scripts PATH requirements as the production
runner. A combined acceptance must verify every selected row and its source hashes.

`oracle-template.py` is a source template, not directly executable. The generated
oracle fixes CUDA as its execution device and embeds a literal configuration
without environment/JSON imports. The explicit CPU preparation checker changes
only its loaded module's device; a CPU check must never be recorded as a GPU queue
verdict or operator-optimization run. Seed and benchmark dimensions are embedded
in each generated file and are preserved by the preparation checker.

Readiness comes from frozen evidence, not the presence of these source files.
Native compilation, all generated
contracts, input/oracle agreement and resource bounds must be checked before any
task is marked ready. Actual optimization, repeats and isolation remain H16–H23.

## Exact approved execution sealing

node scripts/local-nvidia-harness/retire-execution.mjs <reviewed-host-config.json> verifies the frozen experiment and exact authorized run/lease inputs, starts the existing production API in retirement-only maintenance mode, and calls its empty-body Mission route. The adapter repeats fresh process/Job absence checks and current queue/other-resource reads before commit. The driver preserves a raw state backup, verifies raw execution artifacts, histories/budgets/best/clock and unrelated queue hashes, rejects old start/session/resume, checks late event quarantine, then stops only its own API child and saves a new immutable receipt report. No provider, GPU or security change is performed. See [the public adapter contract](../../client-runtime/claude-job-loss-retirement.md).

execution-lease.mjs imports the adapter public assertHarnessIdentityNotRetired before claiming: the retired experiment is permanently refused even with --recover. Fresh experiment identities retain all existing serialized lease and current queue barriers. A future live run still requires actual independent-host CPU readiness; maintenance success is not live/hardware acceptance.

## Approved stable-shell OP20 entry

run-approved-attention.mjs --prepare <host-proof.json> verifies the user-supplied CPU supervisor/target receipt and freezes a new independent OP20 input/store/source version from the already approved inputs. It starts no Runtime, provider or GPU. The preparation preserves all matrices/tolerances and a 25-minute Mission budget, at most two model executions/two received evidence rounds and two baseline/two candidate serialized formal tasks. Historical proposals are explicit context only, never inherited evidence.

New preparations explicitly carry the existing generic TUI default policy:
protect every required profile (`primary`, `small`, `boundary`) with zero allowed
regression, and derive the success target from the unchanged goal using the
domain parsers. `attentionSpecificationWithTUIDefaultPolicy(specification)` is
pure and leaves its input untouched. Historical primary-only experiments and
their verdicts retain their original contract. The correctness matrix, benchmark
settings, execution budgets and product defaults are unchanged.

Preparation also stages `tui-source` using the public workspace snapshot port,
including a Git baseline only in that new private directory, and writes
`tui-mission.json` for the existing TUI specification-file import. It records the
intake hash and source root; it never commits or stages the main checkout.
Start `start-approved-attention-host.mjs <preparation.json>` once in an ordinary
PowerShell terminal and keep that owner terminal and computer awake. After
strict caller admission and Runtime ownership, the wrapper automatically saves
the hash-bound `tui-mission.json` through the existing Production API Mission
form adapter with the default Save action. It verifies paused/no-Agent/no-test
state, writes `manual-prepared-mission.json`, emits
`prepared_Mission_saved_paused`, then opens the original TUI. No manual import or
configuration keys are required. An existing Mission collection or changed
intake is refused before saving; unknown partial outcomes are inspected rather
than replayed. The public `saveApprovedAttentionPreparedMission({client,
experiment, prepared})` owns this bounded adapter call and receipt, never domain
state mutation, provider invocation or testing.

The agent can read back and drive this same saved Mission through the existing
API while the original terminal stays open. Actual manual TUI Save/details is a
separate acceptance item. If explicitly exercised later, its ordinary path is
`n`, Tab to Input, Right to specification-file, Tab to the absolute intake path,
Enter Save, then `h` details. API configuration and automated Ink checks must not
be labeled physical human TUI observation.

`inspectApprovedAttentionSavedMission({client, experiment, prepared,
savedMissionId})` uses only Production API reads, writes no receipt, and verifies
the same active paused Mission (saved by the wrapper or TUI), policy, goal, bounded repository, frozen source
and independent reference hashes, experiment identity, original budget and zero
generation/tests. The driver can then use `--run <preparation.json> --attach-host
<manual-host-ready.json> --mission <saved-Mission-id>`. Its shared admission stage
reuses that exact saved Mission without creating/importing a duplicate. The
original Runtime continues to own execution and each provider-start admission.
API read-back alone is not evidence that a human exercised the TUI; retain the
observed save/details interaction separately.

Run the complete --run <preparation.json> command from the ordinary PowerShell path that passed preflight and keep it running through cleanup. Before credential reads, Runtime, model or GPU work, that actual caller repeats strict independent supervision. Every managed Claude start inherits OPERATOR_REQUIRE_INDEPENDENT_SUPERVISOR=1 and verifies its own supervisor before resume. The earlier short CPU receipt is completed history with no transferable live admission or arbitrarily extended validity. The entry uses only the already registered DeepSeek provider/service/model, with credentials read in memory from SQLite in read-only/query-only mode; no switch, proxy, persistent credential edit or security change is allowed. Auth/access/risk failure stops the bounded attempt.

The driver calls the existing Production API and drive-experiment/TUI eligibility for generation, frozen test submission, feedback settlement and continuation; it never writes runtime state. Final evaluation, real queue traces, accepted best evidence and resource cleanup determine the outcome. Unknown release preserves the operational lease. A run-started marker prevents replay of the same attempt. Old sealed identities and their unknown physical/remote facts remain preserved; shared-host measurements remain nonpublishable.

### Canonical admission comparison and real CPU regression

The public assertApprovedAttentionMatrix uses the authoritative client-runtime/test-spec.mjs normalizeMissionTestMatrix for both sides, checks every explicitly declared expected value survives, and requires actual API output itself to be exactly canonical. Unknown fields and all shape/dtype/tolerance/profile/count/measurement drift remain conflicts. New preparations retain rawMatrix provenance and freeze the canonical matrix.

The public admitApprovedAttention is the single shared live and diagnostic create/seed/import/save/read-back or existing-saved-Mission stage. It verifies paused/no-Agent/no-test state, canonical matrix, source policy, experiment identity, original budget, independent baseline bytes and actual canonical evaluation. check-approved-attention-admission.mjs <preparation.json> runs that exact helper against a fresh real production HTTP server, with auto ticks off and actual shared-GPU backend configuration, without calling Doctor, provider prompts, credential configuration, GPU probes or test submission. It reproduces the old raw comparison failure on the real returned object, proves the corrected comparison, rejects in-memory negative mutations, and verifies failed evidence/input hashes were preserved. Its evidence is CPU admission evidence only, never live or hardware acceptance. Use a separate fresh diagnostic preparation; the failed live attempt remains immutable and is not replayed.

Admission verifies both saved draft reference digests against the imported
independent baseline bytes. Its receipt includes the actual saved draft and a
prospective frozen snapshot/task binding produced by the same pure contract used
in the supported `/runs {startDraft:true}` transition. That transition owns actual
freezing before provider start; the preview does not persist state or bypass the
generate-only draft guard. These are admission facts, not measured evidence.
Fresh OP20 preparations name the reference/feedback repair being checked.
The ordinary PowerShell `--run` command performs its own fresh strict supervisor
preflight before any provider/GPU work; no separate user preflight is required.
At most two model executions and two feedback rounds permit at most two baseline
and two candidate tasks, serialized by the existing queue. The unchanged limits
are 25 minutes overall, 15 minutes per round, 6 minutes per model execution,
5 minutes stall, 120 seconds per GPU task and 30 seconds for cleanup. No second
candidate or performance improvement is promised. New Missions currently have no
zero-model import-and-test entry for archived candidates; preparation does not
add such a product API or fabricate generation provenance.
# Paused host recovery

The complete same-Mission flow uses `same-mission-recovery.mjs --prepare
<request.json>` to write a fresh preparation, `.identity.json` and complete
`.source-review.json`. The request pins the original preparation, confirmed closed
host, same Mission, fresh future host record, reviewed current source digest and
retained original bytes for every modified source. Only the explicit repair paths
in `RECOVERY_CHANGE_PATHS` are accepted; every changed/added file carries full
before/after text and digests. Unknown changes and deletions require review.
Original preparation/evidence remain immutable. All Mission/provider/budget/matrix,
source-policy, oracle and input values remain exact; the current source snapshot is
separate. Authorization is reset to pending direct human confirmation, preserving
the original scope digest rather than inheriting old startup approval.

`restore-approved-attention-host.mjs <new-preparation.json>
--preparation-digest <reviewed-sha256>` is the single ordinary-terminal restoration
command. It derives the exact Mission/record/source from the sealed preparation,
repeats validation before startup, uses existing strict CPU admission, and selects
only the original registered provider after that admission. Credential values stay
in memory and out of reports. It starts no model/GPU or Doctor, leaves the same
Mission paused and opens the existing TUI. A fresh record binds actual current
source plus original preparation lineage; the recovery receipt pins the real
Runtime bridge, provider selection, old evidence and paused readback.

`same-mission-recovery.mjs --preflight <new-preparation.json> --digest <sha256>`
only reads the recorded new Runtime through its pinned GET attachment and existing
Mission inspection API. It rejects missing/closed/changed host receipts, fixture
supervisor evidence, changed owner reservation, exact source drift, Mission drift,
existing leases/claims and any execution clock/start marker. It never creates a
lease/clock or calls provider, Doctor, advancement, resume or test commands. Positive
preflight still reports pending direct confirmation and no execution.

After direct human execution confirmation, the unchanged bounded execution core is
`run-approved-attention.mjs --run <new-preparation.json> --attach-host <new-host.json>
--mission <same-id> --preparation-digest <sha256>`. Before any effects it adds the
same recovery verification, then retains every original exact-source/owner/manifest,
supervisor, environment, lease, clock, queue, candidate and budget check. Recovered
hosts cannot accept edited legacy preparation files or omit the saved Mission.
This flow changes no OS permissions or approval system and supplies no approval
flag. The caller still needs direct confirmation through the existing action
approval path; preparation and CPU receipts never authorize paid/hardware startup.

`restore-approved-attention-host.mjs <preparation.json> --previous-host <closed-host.json>
--mission <saved-id> --record <fresh-host.json> --source-digest <reviewed-current-sha256>`
is an explicit ordinary-terminal host-only entry. It preserves the existing
experiment, sole active unstarted Mission, data, original preparation and old host
records. The previous host must have confirmed closure and absent owner/Runtime
PIDs; an alive PID recorded for the same home also blocks recovery. Every output
must be fresh and directly inside that experiment. A per-home exclusive recovery
reservation prevents two new owners; uncertain release retains the reservation
for inspection rather than automatically deleting it. Clean closure permits a
later recovery using its newly closed host record.

The entry uses the existing strict CPU supervisor admission and
`startStableRuntimeHost`, then inspects the same paused Mission through the existing
read-only Production API before opening the existing TUI. It never replays the
preparation save/import, runs Doctor, resumes iteration or
starts a model/GPU task. Automatic ticking is disabled for the recovered owner.
Missing closure, changed Mission/source, already-started execution and existing
outputs fail closed. It does not pause an active Mission on the caller's behalf.

The caller pins the reviewed current system source digest explicitly. Recovery
records retain the original prepared digest separately from the current digest;
they are host connection evidence, **not execution admission**. The original live
driver's source/preparation checks remain unchanged and reject source drift.
Any later paid/hardware execution requires direct approval and a valid current
source binding; this recovery command supplies neither. Keep the owner terminal
open. `<new-host>.recovery.json`, `.lifecycle.jsonl` and `.closed.json` retain the
readback and lifecycle facts without overwriting old evidence.

