# Operator Test Service Contract

## Purpose

Exposes read/cancellation and standalone diagnostic requests through the existing
serialized Operator Test Queue. It owns no Agent, hardware executor or second queue.

## Public API

| Export | Input | Output | Errors |
|---|---|---|---|
| `list()` | none | `{ tasks, queueFile }` | queue errors |
| `get(taskId)` | queue task ID | task view | `OPERATOR_TEST_QUEUE_NOT_FOUND` |
| `cancel(taskId)` | queue task ID | terminal or cancel-requested task view | queue/cancellation errors |
| `requestAnalysis(input)` | `{binding,sourceTaskId,tools,reason,metrics?}` | bounded analysis summary | `ANALYSIS_REQUEST_INVALID`, `ANALYSIS_BACKEND_UNSUPPORTED`, `ANALYSIS_BINDING_MISMATCH`, `ANALYSIS_SOURCE_INVALID`, `ANALYSIS_SOURCE_CHANGED`, `ANALYSIS_DEADLINE_EXPIRED`, port errors |
| `getAnalysis(input)` | `{binding,taskId}` | bounded analysis summary | request/binding/result errors; queue not found |

### Released reference diagnostic

The same request API also accepts the closed explicit input
`{mode:'released-reference/v1',sourceTaskId,binding,reason}`. Its binding has
exactly `missionId`, `projectId`, `semanticDigest`, `sourceResultDigest`; the last
is `contentDigest(canonicalJson(originalSource.result))`. Status uses
`{mode:'released-reference/v1',taskId,binding}` with the exact original binding.
The existing Agent mode and its current-context rules are unchanged.

This mode requires a paused terminal Mission (including a stopped loop), no
active Agent or other pending resource, and confirmed release. It does not
resume the Mission, create an Agent, update state, or change old wall clocks.
The source must be a completed, released real MetaX `baseline/pytorch_reference`
task with full original matrix correctness coverage, exact original result,
source/package/admission/semantic/specification identity and a same-source
`run/run` shared-input measurement. Unsettled measurements remain unsettled;
their existence grants diagnostic source identity, not an accepted reference.

The immutable source port additionally returns
`entrypoints:{candidate,acceptance}`. Both names must be nonempty and different;
the two verified UTF-8 source texts must equal the original Oracle bytes. The
service never reads mutable Workspace files or substitutes an Agent candidate.

One deterministic request ID covers only source queue ID and this mode. An
existing task is returned only when its exact requester and normalized reason
match; changing binding or reason conflicts instead of creating another task.
Concurrent submissions use the original queue idempotency. Old status and
replay remain readable after expiry and perform no new preparation or renewal.

Only this mode uses `prepareReferenceAnalysis({request,sourceTask})`. The port
issues or returns the separately bound diagnostic-only package admission;
it never renews the original admission. Its closed return is
`{admissionId,preparedArtifactDigest,deadline,timeoutSeconds}`. Cached preparation
retains its first deadline. The service rejects unknown/expanded/expired
allowances and rechecks the released owner and source after preparation.
Unknown submission outcomes are propagated, not retried internally.

The payload retains the original matrix, candidate identity and package, sets
`mode:'released-reference/v1'`, `purpose:'analysis'`, `analysisOnly:true` and
`checks:['diagnostics']`. `analysisSource` has exactly `queueTaskId`,
`backendTaskId`, `candidateSourceDigest`, `sourcePurpose:'baseline'` and
`sourceResultDigest`; `analysisRequester` is `{mode,...binding}`. Its new
diagnostic deadline is at most 180 seconds from this preparation, independent
of expired source/Mission clocks. The fixed plan selects the original primary
profile, no tracer/profiler tools, `baselineComparison:false`, and
`reproducibility:{enabled:true,mode:'released-reference/v1',order:'ABBA',budgetMs:45000}`.
No graded correctness, Benchmark, Gate or adoption result can be produced.

The response retains only a bounded `measurementAudit` summary and explicit
unknown/error fields; raw samples, source, reports and unbounded structures are
not exposed. It always returns `benchmark:[]`, `publishable:false` and
`usableForOptimization:false`. Missing audit details stay unknown.

Valid timing summaries contain only per-role sample count and P50/P95 Event
microseconds and host-call nanoseconds, plus runtime/device/correlation counts.
They retain the exact ABBA role order and timer units. Host-call duration covers
`run(inputs)` and is not labelled runtime enqueue time; no clock subtraction or
overhead correction is inferred. Non-finite values, incomplete summaries, or
changed timer semantics are reported as unknown without exposing raw samples.

### Current Agent diagnostic

`binding` contains exactly `runId`, `missionId`, `projectId`, `roundId`,
`semanticDigest`, `contextDigest`, `deadlineAt`. The submission must match the
owning Mission's current host `agent.operatorTools` audit. It never chooses its
owner from UI selection. `missionView` supplies the existing owner-scoped view;
without that port only the already-active Mission is supported.

A source must be a same-Mission, completed, released candidate task with the full
fixed correctness coverage, actual C500 GPU provenance, exact candidate/run/backend
measurement binding, the current frozen semantic/test specification and matching
package/admission result. The trusted `validateAnalysisSource` port reads the
admitted immutable package and returns `{verified:true,runPy,oracleRunPy}`. The
service compares exact UTF-8 digests to the measurement and any retained inline
source. This revalidation defends named package/source tampering or drift; it
neither re-prepares a package nor probes a device. Missing bytes or qualification
fail closed. Execution still uses the existing admission/runtime verification.

The new queue payload copies the source's frozen matrix, package, prepared artifact
and source bytes. It sets `purpose:'analysis'`, `analysisOnly:true`,
`checks:['diagnostics']`, `analysisRequester` and
`analysisSource:{queueTaskId,backendTaskId,candidateSourceDigest}`. A profiler
request also includes tracer. Its plan reuses the primary profile and existing
parsers; reproducibility benchmarking is disabled. Only the existing
`local-metax-c500` backend currently implements diagnostic-only execution; other
backends return `ANALYSIS_BACKEND_UNSUPPORTED` before submission.

The new absolute deadline is the minimum of the frozen requester deadline,
remaining Mission/round wall clocks and 180 seconds. It does not change or resume
the old source task deadline. The deterministic request ID covers the exact
requester, source queue ID and normalized diagnostic request. Queue persistence
provides idempotency; repeated requests return the same task and never renew its
clock. No new journal, Mission state mutation or performance verdict is added.

New submissions additionally require an unpaused/uncompleted Mission, no stopped
loop or unconfirmed durable stop intent, a current running/executing Agent and no
existing resource-release barrier. The ordinary Agent's active resource is not a
release barrier. These checks run after existing-request lookup and again after
source inspection. Thus an old Agent HTTP request queued behind Mission stop
cannot create a task after cancellation's resource snapshot. A confirmed earlier
stop summary does not block a later normally resumed Agent. Existing task
idempotency and read-only status keep their original behavior.


## Read-only feedback

`getAnalysis` only calls the read-only queue port. It never processes, dispatches,
repairs, cancels or saves. The task's original exact requester may read a completed
record after its deadline. A new current requester from the same Mission may read
an earlier analysis; the returned `requester` remains the original requester.
Cross-Mission reads fail. Status reads do not grant additional execution budget.

The summary contains task/source/Mission identity, status, original requester,
error/release and optional result. The result always has `analysisOnly:true`,
`publishable:false`, `benchmark:[]` and the frozen source identity. Existing
`buildRoundDiagnosticFacts` provides bounded tracer/profiler feedback, explicit
omission counts and unknown/unusable diagnostics. Source code, environment dumps,
whole payloads and raw reports are not returned in the Agent summary. A result
without its actual diagnostic-only marker/source or with formal readings is
rejected as `ANALYSIS_RESULT_INVALID` when the task claims completion, never relabelled.
An early failed/cancelled/quarantined task may lack a valid analysis envelope;
status preserves its real typed queue error and resource state, returns
`result:null` and `resultUnavailableReason:'ANALYSIS_RESULT_ENVELOPE_UNAVAILABLE'`,
and exposes no diagnostics from the invalid result.

## Dependencies And Side Effects

Injected queue ports are `path`, `list`, `get`, `cancel`, and for standalone
submission `submit`, `findByRequestId`. `list/get` must bind Queue
`readTasks/readTask`. Legacy effectful Queue `list/get` must not be injected.
Optional analysis dependencies are `readState`, `missionView`, `backend`,
`validateAnalysisSource`, `now`. Admission writes only the existing queue through
`submit`; cancellation retains its original effect. Explicit advancement owns
queue processing. Terminal writes/resource release stay queue-owned and atomic.

## Verification

```bash
npm run test:operator-test-service
npm run test:queue
npm run test:module-boundary
```

The service test uses the real durable queue with two Mission owners and an
ordinary candidate between their standalone requests. It checks one execution
slot, idempotency, exact source/context, budgets, rejection paths and read-only
status. Optional `--retained-analysis-root <shared-evidence-directory>` performs
CPU-only replay from `owned-queue.json` and `owned-state.json`, including
an explicitly identified package-reference-only variation. The retained final
Mission snapshots must reject new analysis with zero queue writes; they are never
relabelled running. It injects historical host clocks without changing retained
bytes and executes no GPU or model work.
