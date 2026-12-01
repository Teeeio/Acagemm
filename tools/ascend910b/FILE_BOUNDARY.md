# Fixed Softmax baseline file boundary

This is an explicit Linux Ascend adapter option, not a new workflow or a generic
candidate sandbox. TUI -> Production API -> immutable package/admission ->
serialized queue -> remote worker -> existing local execution supervisor remains
the execution path. Ordinary NVIDIA, Windows and default approved-instance
behavior is unchanged.

## Selection and admission

Keep policy.candidateExecution set to "blocked". An independently reviewed
deployment may additionally select policy.fixedBaseline:

    {
      "kind": "ascend-softmax-file-boundary/v1",
      "sourcesDigest": "sha256:<exact fixed-baseline-sources.json bytes>",
      "v3Receipt": "<projectRoot>/control/v3-result.json"
    }

Only original container
8e134b328e21945c0fedd0bf92350ee9d07c1d791485b596fb40da031d90ae88,
root, original mount namespace mnt:[4026548028], Linux 5.15.0-25-generic /
AArch64 and /usr/local/python3.11.15/bin/python3 are supported. Fresh source and
task directories must reside under /public-flash/wzp on that container's root
overlay; no new bind, namespace, host permission or credential is introduced.

The existing deployment/transport inspection, configuration digest and owner
lock remain mandatory. The fixed selection also verifies all manifest-pinned
source files and the actual reviewed v3 result (267690 bytes,
SHA256 17e2ea9f0145bd7154b57103f378e0072859fb658f3a56aa1f165e3e8d934271).
This native receipt is historical fixed-payload evidence, not new task readiness.

The backend accepts only purpose=baseline, the exact reviewed Softmax oracle
bytes in both distinct run.py and oracle.py files, no implementation dependencies,
the full unchanged testSpec, target Ascend910B, and the original nonexpired
deadline. Source, matrix, purpose or deadline substitution fails before launch.
Generated candidates and native compilation are outside this option.

The product descriptor may report executionScope=reviewed-softmax-baseline-only
only after the bound remote description and real target/environment qualification.
Generic isolation.candidateExecutionAllowed remains false. No ready flag is read
from a file or supplied by the candidate. An absent/mismatched driver/CANN version
from the installed probe remains a qualification failure; expected version pins
are not substituted for observed values.

## Directory and process contract

For task ID T:

- tasks/T/ contains run.py, oracle.py, a runner-only task.json snapshot, result,
  correctness, progress and .ascend-cache. Only this subtree is ordinarily writable.
- tasks/control/T/ contains authoritative task.json, metadata.lock,
  execution-config/claim/exit, cancellation, supervisor source, logs, launch plan,
  original parent identity and boundary-ready/exit receipts.

The existing service maps its control artifacts to the sibling directory.
The runner keeps the same TASK_DIR/result protocol and cannot write supervisor
control files via ordinary filesystem access. Filesystem reads retain original
container DAC. The v3 Landlock ABI1 policy and exact87 ioctl deny values are
reused unchanged, with only the new task write root and the same13 registered character devices
with12 WRITE_FILE grants (/dev/urandom remains read-only). All32 resource identities are checked together before child launch.
No broad ioctl type-byte deny, device remap or CPU fallback is added.

The Node supervisor launches the pinned Python helper with structured argv and
shell:false. The helper checks source/task/resource identities, enables its own
subreaper, creates one child in a separate session/process group using -I -S -B for
both Python levels, and the child
installs the file policy before importing oracle/candidate code. Original
UID/GID/groups/capabilities/namespaces/mount table remain checked.

Readiness precedes a fixed admission line on pipe stdin. The child then executes
the existing Ascend runner. Closing external descriptors prevents a candidate
from inheriting an ordinary writable control FD. Parent-controlled receipts live
outside the write grant. Parent failure details and original stderr remain intact.

Cancellation signals the trusted helper, which terminates only its owned child
group, directly waits that child and collects only its adopted descendants.
It rechecks PID/startTicks/parent identity before signaling individual children.
The Node supervisor never SIGKILLs this reaper to manufacture release.
An unreaped zombie, foreign receipt, unreadable census or missing child wait
keeps release unconfirmed and the queue quarantined. Old3424/Z is not this task's
child and is never cleaned up. The generic all-Z compatibility rule is bypassed
for this option; other backends keep their prior behavior.

## Public adapter APIs

client-runtime/ascend910b-remote/fixed-baseline-boundary.mjs exports:

- validateFixedBaselineSelection(selection, config): validates narrow configuration.
- verifyFixedBaselinePolicy(config, paths): reads exact source/native evidence bytes.
- createFixedBaselineBoundary({config, paths, configDigest, inspectionDigest}):
  constructs the trusted object-identity port; assertPayload and prepare bind the task.
- assertFixedBaselineBoundary(port): rejects arbitrary objects supplied as ports.
- assertFixedSoftmaxPayload(payload, {oracleBytes, testSpec}): pure scope checks.
- validFixedBaselineRelease(receipt, launch, wrapperPid): strict receipt validation.

The remote composition injects that port into
createLocalC500ServiceClient({fileBoundary,...}). This documented adapter-to-adapter
import owns no domain/queue rule. The existing supervisor dynamically imports
only its pinned receipt validator. No arbitrary path/command RPC is added.

## Checks and limits

Nearest checks:

    python -I -B tools/ascend910b/test_file_boundary.py
    node --test tests/ascend910b-remote/fixed-baseline-boundary-test.mjs

These are Windows CPU function/contract tests, not native Linux policy, process
or NPU proof. Existing remote/API/queue suites cover unchanged default behavior.
A native run of this new integrated launch remains required after independent
review. The earlier v3 result does not prove this new launcher, Softmax performance,
or unrestricted hostile-code containment.


## In-container product entry

The optional local adapter reuses the identical boundary port. A pinned
`operator-studio.ascend-in-container/v1` configuration selects the exact original
container and a fresh root under /public-flash/wzp, with source digest, local
loopback port and original lease (startup within five minutes, at most one hour).
The actual v3 receipt binds boot ID, six namespaces, credentials/caps and mounts;
all32 resource metadata are collected together before any target probe or launch.
The local adapter rechecks native/source/lease admission before package resolution
and boundary.prepare. The new optional createFixedBaselineBoundary argument
assertBeforePrepare supplies this local admission callback; omitted remote callers
retain the original behavior. Full product sources are checked separately.

Automatic advancement is off. The Agent port refuses generation, research and
materialization and does not probe model/credential state. The existing HTTP API,
immutable package store, queue and supervisor remain the only execution path.
Qualification and AST validation also suppress Python site/.pth startup. The
execution child adds only the registered site-packages path after file policy
installation. Atomic READY persistence is followed by a final original-deadline
and cancellation check before any GO bytes.

This validates the in-container product core when run natively. It does not
validate SSH, Windows-to-container transport or publication. No native run is
claimed from Windows checks. Exact commands and artifact checklist are provided
in the frozen package's RUN_IN_CONTAINER.md.

The product importer adds only its standard metadata defaults (named cases, metric
labels and generation metadata). Fixed admission compares the complete payload
testSpec to either the exact source JSON or the exact output of the existing
normalizeMissionTestMatrix API; it never normalizes arbitrary incoming payloads
or drops unknown fields. The launch plan binds that admitted exact representation.
The paused import creates a semantic draft. The fixed HTTP client explicitly
qualifies, briefly unpauses with automatic work disabled, calls the existing
semantic/freeze API, submits baseline, and restores pause in finally.
