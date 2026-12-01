# Real CPU Development Evidence

`cpu-execution-evidence.mjs` is a pure projection and injected verification
contract. It owns no files, subprocess, scheduler, HTTP authority, hardware
qualification or Gate. It reuses `operator-execution-package/v1` and existing
execution observations; it introduces no Knowledge record type or admission.

`deriveCpuExecutionProof({task,originalTask,inputDigest,rawResult,config,claim,
receipt,files,runnerDigest,expectedArgv})` accepts adapter-read original facts.
The local adapter must independently read regular single-link files, compare
every candidate/oracle/implementation byte with its frozen submission, and
provide actual byte sizes and SHA-256 digests. It validates the original task
payload, testSpec/semantic/oracle binding, fixed runner argv/digest, original
process claim/exit/boundary, terminal outcome and confirmed resource release.
Only completed correctness or an executed candidate correctness failure can
produce a proof. Old tasks without the exact retained input remain unavailable.

The four existing evidence digests bind the original host Candidate patch,
the derived layered execution manifest, observed CPU/Python/runner environment,
and independent acceptance files plus original testSpec/semantic identity.
The manifest describes that original execution; it is not a package admission
or permission to execute another task. Current Mission fields cannot repair
missing original facts.

`createCpuExperienceVerifier({readTask,verifyRecordedCpuExecution})` returns the
existing round verification port. It additionally checks the original serial
queue task, local task, Mission/Candidate/run, matrix, semantic binding and exact
full result mirrors. Success returns `{verified:true,evidence,summary,
scopeSource,resultSource}`. `resultSource` binds the queue task and canonical
result digest. Missing/inconsistent evidence returns
`CPU_EXECUTION_EVIDENCE_UNVERIFIED`; cancellation retains its normal exception.

The existing round service records only `observed/cpu-development`,
`hardware=cpu`, `executionMode=cpu`, `liveHardware=false`, `publishable=false`.
The runner's single batch keeps cross-run comparability unknown. No stable
paired comparison, causal attribution, GPU correctness/performance or release
authority follows from this proof. Existing plan/Diff/feedback checks apply
unchanged; absent knowledge-use proof is not manufactured.

Run `node tests/cpu-execution-evidence-test.mjs` for actual Python execution,
native process owner, serial queue, public collect, idempotence and source,
input/spec/result/identity/owner/release tampering negatives. No Agent, model,
GPU or network is used. This is a service integration check, not HTTP or real
Agent acceptance.
