# Execution settings service

`createExecutionSettingsService({store,effective,disabledReason?,inspect,discover,
detectDevice?,capabilities,applySettings?})` exposes read/save/inspect/discoverBackends and
assertForMission. Configuration lives outside Mission state; serialized
optimistic saves never change Missions, clocks, source, queue, hardware policy or
a running interpreter. Composition injects the metadata-only detectDevice port;
an omitted port reports device discovery unavailable.

With optional `applySettings(settings)`, save first completes the original atomic
file write, then awaits backend application in the same serialized save chain.
The port returns `{applied:true,effective:{backendId,pythonExecutable,
hardwareDisabled,configurationDigest}}` after its backend-local idle/release
checks, or `{applied:false,reason}` when that backend is busy. Success replaces
the complete active snapshot; busy leaves it unchanged and is a successful
saved-but-pending response. An unexpected exception still propagates after the
saved document has changed; it does not roll back that file or claim application.
The composition root supplies queue/backend effects. This service neither
restarts the Runtime nor changes unrelated backend instances.

Only a service with this port adds `hotApplySupported:true` and
`application:{status:'applied'|'pending',reason:null|string}` to read/save. Status
compares saved backend/Python with the active snapshot; pending retains the last
busy reason. Its `restartRequired` is false, and unapplied Mission admission uses
`EXECUTION_CONFIGURATION_PENDING_APPLY`, naming the pending target backend. Read,
inspection and admission do not call the application port. Without the port,
the old DTO and `EXECUTION_CONFIGURATION_PENDING_RESTART` behavior are unchanged.

Read preserves settings/revision/effective/editable/disabledReason/restartRequired,
candidate Python paths, static capabilities and optional inspection. Its existing
path-only discover call does not execute Python or query devices. Save still
accepts exactly `{settings,expectedRevision}`: GPU configuration requires enabled
host policy and readable CUDA-built Torch metadata. Triton absence does not block
PyTorch GPU configuration. Inspect accepts exactly `{pythonExecutable}` and uses
only the existing fixed CPU metadata reader.

DiscoverBackends accepts exactly `{pythonExecutable:string}`, with the same
closed absolute-path grammar. It combines the current selection and one path
discovery, canonical-path deduplicates and inspects at most eight candidates.
The current selection precedes project/venv/PATH suggestions; an existing CUDA
candidate is recommended over CPU-only candidates. A missing current executable
remains visible with its inspection failure. Metadata inspections and the fixed
device query may run concurrently, bounded independently by the process ports.
No setting is read or saved by this operation.

The result is `{schemaVersion:1,checkedAt,metadataOnly:true,backends,environments,
device,truncated}`. Backends contain only always-available generate-only and
local-shared-gpu; GPU availability requires enabled host policy, device metadata
and at least one readable CUDA-built Torch environment. Its pythonExecutable is
the recommended candidate or empty. Each environment includes label,
pythonExecutable, the original inspection, available and reason. GPU-unavailable
reasons distinguish disabled host, missing driver/device, missing Python and
CPU-only/missing/unreadable Torch metadata. Triton/compiler status remains in
inspection. Truncated records that more than eight unique candidates existed.
Availability supplies configuration choices, never ready, live-hardware evidence,
a Gate verdict or publication authority; formal target admission is unchanged.

AssertForMission retains its existing generate-only skip and refuses disabled,
unapplied, CPU-only or unsupported language configuration before paid Agent
effects. Triton Missions still need Triton/compiler metadata followed by the
original device qualification. Frozen Missions are never converted implicitly.

The Windows trial retains one start.cmd. Disabled-host diagnostics point to this
entry and execution settings; host disable remains an independent policy.
