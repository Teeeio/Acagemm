# Ascend remote worker CPU contracts

Owned tests for `client-runtime/ascend910b-remote`.

```sh
node --test tests/ascend910b-remote/deployment-boundary-test.mjs tests/ascend910b-remote/remote-worker-test.mjs tests/ascend910b-remote/stdio-test.mjs
```

The transport uses an in-memory Node HTTP request/response bridge. No listener,
SSH, browser, model, accelerator, compiler, accelerator execution child or native target-host
probe is started. Stdio tests start two fresh local Node CPU fixture processes
over real pipes; these only submit/read/reconcile/pre-start-cancel the original
durable backend, with execution/qualification forbidden. Package AST validation, environment qualification and
executing-task results use explicit CPU ports. One case uses the real durable
backend only for admitted submission, read/reconciliation and cancellation
before any execution claim.

Deployment tests inject fake Linux/Docker/mount observations. They cover exact
container/name/image/namespace/boot/PID/UID binding, privilege and process flags,
physical export/device identity, extra writable mounts, path and symlink escape,
owner/private mode, fresh roots, input hashes/lease expiry, mandatory guard and
unverified or mismatched transport receipts. The fixture's image, namespaces, UID,
filesystem and route receipt are invented test data, never inspection evidence.
A second explicitly pinned container proves the product is configurable.

Existing remote contracts cover target/worker/controller identity, forbidden
RPCs, qualification versus query, package/candidate/oracle/native/deadline
binding, changed bytes, lost reply and requestId conflict reconciliation,
bounded time/size, abort/no retries, malformed responses, browser rejection,
cancellation/release and original queue quarantine. New guards preserve
recovery/cancellation after lease expiry only while the live boundary matches.

Filesystem fixtures are fresh retained `.cache/` children of this test module;
no existing Runtime or Mission is reused/reset. Cached TAP output is retained.
[BOUNDARY_VERIFICATION.json](BOUNDARY_VERIFICATION.json) records the latest
boundary suite; [VERIFICATION.json](VERIFICATION.json) is the earlier historical
13-case port and package/queue/runner validation record, not current source
verification. Neither is live-hardware, Linux isolation or publication evidence.

Run native boundary and device acceptance separately after approved route and
trusted inspection. Full repository release validation belongs to shared
integration and is not invoked by this suite.

Stdio coverage also includes binary chunk framing/limits/UTF-8/truncation,
timeout/abort/zero-exit uncertainty, stderr limits, durable call replay/conflict,
missing settlement, exact deployment owner and process-lock proof, missing
shared upstream, loss after precheck and two-channel byte/stderr/exit probes
through injected Plink ports. No native Plink, Docker or Linux flock runs.
Latest evidence is [STDIO_VERIFICATION.json](STDIO_VERIFICATION.json); the older
verification files retain their historical source hashes and outcomes.

PuTTY defaults admission uses an explicit injected read port in CPU tests; no
registry query or settings change runs during these tests.

## Attempt isolation diagnostic tests

```sh
python -I -B tests/ascend910b-remote/attempt-prerequisites-test.py
python -I -B tests/ascend910b-remote/attempt-cpu-probe-test.py
```

These cover read-only inventory redaction/path handling, fixed argument scope,
namespace/propagation refusal before mount, native-platform refusal, explicit
CPU metadata positives and capability/mount/control-tree negatives, command
failure and an actual local dry-plan CLI process. Mount/drop/namespace effects
are never executed by these tests. The positive checker inputs are simulated
and do not prove Linux containment. Native probe approval/execution and NPU
acceptance remain separate; see the module's ATTEMPT_ISOLATION.md.

[ATTEMPT_ISOLATION_PROBE_VERIFICATION.json](ATTEMPT_ISOLATION_PROBE_VERIFICATION.json)
records this increment. Earlier receipts retain their historical hashes.

The private-delivery revision pins the exact approved deployment/run paths and
adds wrong-project, deployment-parent and sibling-run rejection to the existing
CPU path test. All native calls remain mocked or excluded by the dry-plan flag.

The private delivery receipt is retained with its original handoff. Earlier probe receipts are historical source snapshots.

Revision r2 closes the reviewed high-ancestor replacement gap: every existing
component from / down is checked for real directory type, UID 0 and absence of
group/other write permission before effects. Sticky directories are rejected as
well. Setup independently rechecks its created run chain. CPU regressions cover
the high non-sticky 0777 counterexample, group/sticky writes, non-root ownership,
symlink/non-directory and missing metadata, root-first ordering and before-effect
refusal. Root/privileged administrators remain trusted; native parent-death,
namespace release, syscall escape and NPU/candidate proof remain outstanding.
The r1 Library file is retained but blocked from execution. The r2 receipt is retained with its original handoff.

## In-container initial attachment regression

`node --test tests/ascend910b-remote/in-container-attachment-test.mjs` starts with
all expected identity pins absent, reproduces the old first-request conflict,
and runs the product attachment bootstrap through real loopback HTTP and the
unchanged Production API client / ensure / attachment / instance-header path.
Only Linux /proc identity observations are injected on Windows; endpoint health
metadata is a protocol fixture, not native readiness or an NPU result. Refusals
include PID/process drift, health identity changes, redirects and non200 status.

Reviewed candidate tests use real temporary Git repositories, source bytes, frozen
store, intake command and original apply-patch. Provider events are explicit CPU
fixtures, not real generations. `reviewed-candidate-native-test.py` checks actual
temporary task/run/oracle files through the Python guard; it does not execute
Landlock/seccomp, a model, or NPU.

`baseline-cli-outcome-test.mjs` documents the unchanged original baseline projection: successful baseline registration resets benchmark to idle. It changes no CLI or product behavior and runs no queue or hardware.

reviewed-feedback-test.mjs exercises actual temporary Git/source files, frozen store, original result projection, command journal and thin HTTP route. It verifies negative-performance round accounting, exact baseline preservation, repeated settlement, source/receipt/release refusal, expiry and zero next-work calls. All measurements/provider histories are CPU fixtures, not actual generation or NPU evidence.
