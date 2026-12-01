# Development Architecture

Opt-in `iterationPolicy.kind=agent-directed-v1` keeps the same Mission, Run
command journal, immutable candidate store, serialized test queue and Accept Gate.
One writing Agent chooses an independent branch while older immutable candidates
are tested. Candidate-run evidence views bind every result to its original source,
feedback cutoff and clock; they never restore a late result over the current
Workspace or Agent. The existing pending-test progress service schedules bounded
continuations. Sync uses a window of one; async supports two or three. Legacy
Missions remain on their original path. See
[`agent-directed-iteration.md`](../../client-runtime/agent-directed-iteration.md).

The optional candidate test funnel is part of the same runner invocation and
frozen test specification. Partial correctness and light performance can screen
out a candidate but cannot produce a complete verdict, retained best or publication
evidence. Promotion continues into the unchanged full matrix. See
[`tools/local-c500-runner.md`](../../tools/local-c500-runner.md).

## Production Path

已完成任务修改目标通过 TUI → continuation API → journal 创建关联的新暂停
Mission；复用精确冻结源码和原独立参考字节，不继承旧成绩、不续期旧预算。
创建后由既有 Run 入口显式启动。见
[目标续接合同](../../client-runtime/application/mission-continuation-service.md)。

过期候选的显式新尝试同样经过 TUI → API → journal：纯领域规划新 Mission，
注入的工作区端口拷贝冻结字节并原子发布，纯状态转换保存/选中新任务。
新任务保持暂停，另行显式启动；原任务预算和回执保留，轨迹关联父子来源。
见 [新尝试合同](../../client-runtime/pending-attempt.md)。

冻结候选通过现有测试队列返回后，显式反馈命令核对源文件和任务身份，复用
Accept Gate、current best 与轮次结算。继续命令复用 journaled Agent 启动及
`roundFacts` 提示词入口；每个新候选仍先冻结、后测试。见
[反馈领域合同](../../client-runtime/pending-feedback.md)。工作区冲突保留双方证据，
不自动恢复文件、不重置失败轮次预算，也不因接收结果自动启动 Agent。

```text
Ink TUI
  -> Production API client
  -> Client Runtime HTTP API
  -> Mission and iteration orchestration
  -> Agent Runtime / Workspace / Operator Test Queue
  -> local shared NVIDIA GPU runner (real local measurement, nonpublishable
     live development evidence) or CPU E2E runner
  -> Accept Gate
  -> adoption or rollback
```

The current development and acceptance execution backend is the local shared NVIDIA GPU
(`OPERATOR_TEST_BACKEND=local-shared-gpu`, implemented by `tools/local-shared-gpu-runner.py`)
or the hardware-free CPU E2E runner. Shared-GPU runs perform real correctness and benchmark
measurement on the local development host, so they are usable for local development
measurement; they are **nonpublishable live development evidence** (`publishable=false`).
A real source does not grant publication authority. The dedicated MACA C500, Ascend910B and MTT S4000 adapters use the same execution-package,
local supervisor and serialized queue ports. They remain machine-unverified and
nonpublishable until explicit target qualification. `C550` local runners remain
retained compatibility/historical adapters; their state and evidence keep their original
target and version identity, and whether a given record passes a current Gate is judged from
that target/version/evidence qualification rather than from the label alone. They are not the
current development backend and must not be inferred from the shared-GPU path.

The removed standalone local CLI workflow is not a supported architecture. New command-line interfaces must call the production HTTP API instead of implementing Mission, Candidate, Gate, or iteration rules again.

## Module Boundaries

| Module | Owns | Must not own |
|---|---|---|
| `tools/local-c500-tester` | Ink UI, production API client, launcher, environment preflight | persisted state mutation, workflow rules |
| `client-runtime/agent-runtime` | runtime definitions, capabilities, dispatch contracts | Mission persistence, TUI rendering |
| `client-runtime/agent-runtime.mjs` | Agent use-case lifecycle and provider coordination | HTTP routing, hardware execution |
| `client-runtime/candidate-generation/` | pure Candidate prompt rendering and Workspace Diff/language/repeat admission | Agent process/provider lifecycle, Queue, Gate, adoption, iteration persistence |
| `client-runtime/iteration-loop.mjs` | iteration decisions and bounded loop transitions | filesystem persistence, TUI |
| `client-runtime/workflow-kernel.mjs` | workflow outcomes, invariants, recovery projection | provider or hardware calls |
| `client-runtime/state-store.mjs` | compatibility assembly, snapshot schema/version and recovery coordination | domain-rule bodies, new pure-policy consumers, HTTP formatting |
| `client-runtime/mission-project-state.mjs` | injected-path Mission/Project normalization and transitions | storage or Agent execution |
| `client-runtime/knowledge-state.mjs` | adoption and source-aware in-memory governance | external publication, workspace changes |
| `client-runtime/mission-state-shapes.mjs` | budget/Agent/Research/Iteration records | execution |
| `client-runtime/state-initialization.mjs` | seed/product construction from a Mission domain port | storage initialization |
| `client-runtime/state-reference-data.mjs`, `state-reference-runtime.mjs` | legacy fixture records and in-memory progression | live evidence or real execution |
| `client-runtime/accept-gate.mjs` | acceptance rules and Baseline evidence | I/O, test execution, adoption |
| `client-runtime/operator-test-evidence.mjs` | in-memory test evidence and decision projection | persistence, queue/provider execution |
| `client-runtime/state-workspace.mjs` | layout, fixture and checkpoint adapter | Gate rules, state-store imports |
| `client-runtime/state-snapshot-storage.mjs` | raw snapshot I/O and injected storage bootstrap | schema/version policy, workflow decisions |
| `client-runtime/iteration-trace.mjs` | pure history projection and pre-truncation outbox | storage, evaluation, execution |
| `client-runtime/iteration-evaluation.mjs` | deterministic descriptive evaluation of committed history | new Gate verdicts, workflow effects, storage, developer-tool dependencies |
| `client-runtime/experiment-memory.mjs` | pure trusted experiment binding and prepared memory-use audit | storage, Provider effects, queue/Gate verdicts |
| `client-runtime/iteration-trace-store.mjs` | content-addressed history and committed-head queries | workflow/Gate rules, hardware execution |
| `client-runtime/operator-test-queue.mjs` | serialized task lifecycle and queue persistence | Mission policy and UI |
| `client-runtime/pending-test-contract.mjs` | frozen candidate admission, original-clock and source/provenance binding | queue execution, workspace mutation, new Gate verdicts |
| `client-runtime/local-c500-service-client.mjs` | retained C500/C550 compatibility task-execution adapter and artifacts; the shared-GPU runner reuses this queue port | Mission iteration decisions |
| `client-runtime/platform-runtime.mjs` | platform-neutral executable/path and shell-argument resolution for local adapters | workflow policy, queue ownership, hardware decisions |
| `tools/local-shared-gpu-runner.py` | opt-in shared-host NVIDIA execution adapter and GPU timing | Mission policy, queue ownership, publication decisions |
| `client-runtime/workspace-manager.mjs` | isolated workspace, Diff, checkpoint and restore | Gate decisions |
| `client-runtime/local-server.mjs` | API bootstrap and application orchestration | duplicated domain rules |
| `client-runtime/application` | transport-neutral use-case orchestration and injected effect ports | HTTP formatting, TUI rendering |
| `client-runtime/server` | HTTP helpers and thin route adapters | workflow rules, persisted state mutation |

`local-server.mjs` is the process composition root: it may construct services, bind effect ports, own process lifecycle, and wrap mutations/explicit advancement in the State Repository lock. Snapshot reads observe atomic committed state without waiting on that lock. Workflow decisions and multi-step use cases belong in focused application/domain modules with local contracts. `iteration-loop.mjs` is an I/O-free policy boundary with injected execution ports.
`state-store.mjs` is a compatibility assembly/storage boundary, not a pure domain
module. Mission/Project and Knowledge rules now live in canonical modules.
The Mission/Project factory receives root/workspace strings and two path-query
ports; it imports neither storage configuration nor workspace implementations.
Initial-state construction consumes this domain factory, never the reverse.
The facade retains incoming snapshot schema/version policy and recovery ordering.

Command handlers and admission policy are application-owned:
`application/{candidate-commands,benchmark-command,decision-commands,agent-commands,workflow-command-policy}.mjs`.
The composition root registers their command definitions; it does not implement
their preparation or state-application bodies. The command journal persists intent
before effects and prepared results before state.

The production arrows describe runtime calls. Source dependencies on implementations
are bound at the composition root: application/domain code consumes pure contracts
and injected ports; adapters implement those ports. A runtime call to an adapter does
not authorize a direct import of its implementation into a domain module.

## Shared Contracts

- Test queue trust rules: `docs/development/TEST_QUEUE_TRUST_CONTRACT.md`
- Language-neutral package/admission: `client-runtime/execution-package-contract.mjs`
- Optional declared architecture: `client-runtime/mission-target-profile.mjs`; frozen static capability catalog identity: `client-runtime/target-capability-registry.mjs` (neither probes a client GPU nor supplies observed evidence)
- Source ingestion: `client-runtime/execution-package-import.mjs` (directory/archive -> immutable package input)
- Resource-release barriers: `client-runtime/cancellation-contract.mjs`
- Versioned development experience: `client-runtime/experience-contract.mjs`
- Original local CPU development evidence: `client-runtime/cpu-execution-evidence.mjs`;
  the local execution adapter revalidates retained task/source/oracle/specification,
  result and released process owner. Only the fixed built-in CPU runner provides
  this port; custom, mock, simulation and historical missing-proof tasks do not.
  The existing round service records `observed/cpu-development`, never live GPU
  or publishable evidence. Single-batch stability and causal effect stay unknown.
- Complete round wall clock: `client-runtime/round-budget-contract.mjs`
- Runtime and audit events: `client-runtime/runtime-events.mjs`
- Generation origin, experiment identity and observed stage timing: `client-runtime/generation-origin.mjs`
- Gate rules and evidence projection: `client-runtime/accept-gate.mjs`, `client-runtime/operator-test-evidence.mjs`
- Evidence state shapes and Mission objectives: `client-runtime/evidence-state.mjs`, `client-runtime/mission-objective.mjs`
- Stable legacy identifier formatting: `client-runtime/state-identifiers.mjs`
- Mission shapes and transitions: `client-runtime/mission-state-shapes.mjs`, `client-runtime/mission-project-state.mjs`
- Knowledge adoption/governance: `client-runtime/knowledge-state.mjs`
- Default records, initial snapshots and fixture projections: `client-runtime/state-reference-data.mjs`, `client-runtime/state-initialization.mjs`, `client-runtime/state-reference-runtime.mjs`
- Agent capability definitions: `client-runtime/agent-runtime/definitions.mjs`
- Agent capability queries: `client-runtime/agent-runtime/capabilities.mjs`
- Candidate generation contract: `client-runtime/candidate-generation/README.md`,
  `client-runtime/candidate-generation/CONSTRAINTS.md`
- Workflow outcome and invariant rules: `client-runtime/workflow-kernel.mjs`
- Workflow error normalization: `client-runtime/workflow-error.mjs`
- Fixed operator semantics: `client-runtime/fixed-operator-profiles.mjs`
- Semantic evidence binding: `client-runtime/semantic-snapshot.mjs`

The release gate checks the full static dependency graph of Gate, evidence,
objective, Mission/Project, Knowledge, initialization, shared-state and iteration
modules, including re-exports. Every Application module is checked transitively
as well; Mission/Project services require explicit transition ports, with no
state-store default. Declarative Agent capabilities and pure usage normalization
are shared contracts, not Provider execution. It rejects
concrete storage/workspace/provider dependencies and effectful Node builtins.
Storage initializer factories and Workspace initialization are injected to avoid
adapter-to-facade cycles. Legacy state-store exports remain compatible; no new
snapshot schema or hardware policy is introduced by these extractions. The
execution record and compatibility findings are in [the state domain Goal](STATE_DOMAIN_GOAL.md).

## State Mutation Rule

`state-repository.mjs` is the process-local coordination boundary. Mutating API commands and auto tick share its exclusive queue. Bounded request-body parsing occurs before it; snapshot GET/SSE do not enter it. New independent command-style state changes should use `update()` with an expected state version. Projection code that already runs inside `runExclusive()` must use the loaded snapshot plus `persist()`; calling `update()` there would recursively enter the queue and deadlock. Do not add direct `loadState()` or `saveState()` calls to HTTP, TUI, Agent, or hardware adapter code.


## Query and advancement boundary

Snapshot GET/SSE and task inspection use read-only ports. They do not repair
storage, recover commands, project running Agents, dispatch tests, adopt Candidates
or persist state. Queries read atomic committed snapshots without waiting for
external work under the mutation lock. Commands still use the process-local
exclusive queue. Operator tests dispatch by a short durable queue claim; backend
I/O runs outside the queue/state locks and cannot turn a query into execution.

Background tick and `POST /api/runtime/advance` call the same
`application/runtime-lifecycle-service.mjs` advancement entry. Initialization and
journal recovery precede the ordered application pipeline. An unresolved recovery
blocks all automatic effects. Default tick is enabled; deterministic harnesses set
`OPERATOR_AUTO_TICK=0` and POST explicit advancement instead of relying on GET.
This compatibility setting also disables automatic Candidate actions; explicit
advancement still runs recovery, projection and iteration settlement.

## Documentation Rule

Every module directory has a `README.md`. A new directory must include one based on `MODULE_CONTRACT_TEMPLATE.md`. Contract changes and their documentation belong in the same pull request.

The Chinese module ownership and onboarding index is maintained in
[`MODULE_OWNERSHIP.md`](MODULE_OWNERSHIP.md). Update it whenever responsibility moves between
modules or a new first-class module is introduced.

Started Missions are advanced by one product lifecycle independently of the
visible Mission. Agent observations commit first; effectful turns use the
composition-owned Mission scope and existing owner-aware journal recovery.
A single shared test resource guard observes queue/preparation ownership and
prevents foreign device probes during execution. Agent Runtime identifies the
provider layer; Agent Runs retain per-Mission workspace isolation. This adds no
per-Mission product backend or test queue.


部署位置与后端归属：`local` 相对于产品后端 Runtime 所在主机。产品部署在
云端测试机时，直接通过既有本地适配器使用该机 CPU/GPU；这不表示已经实现
分布式云端测试队列。所有 Mission 仍共用该产品后端的同一个串行测试队列。
Agent Runtime 负责规划与候选生成，不因部署在云端而成为另一个产品后端，
也不拥有单独的设备测试队列。普通 CPU 软件检查与真实设备效果验收分别记录。
