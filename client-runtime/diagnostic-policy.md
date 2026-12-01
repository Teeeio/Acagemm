# Diagnostic scheduling contract

`planCandidateDiagnostics` is a pure same-Mission policy called by the existing
Benchmark command. It returns no plan for other backends. C500 baselines remain
uninstrumented; mock, simulation and disabled execution collect nothing. Dedicated
C500 liveHardware=false is publication qualification, not execution permission.
The existing coordinator must finish full correctness and formal benchmarks before
any optional diagnostics. All fixed matrices, formal interleaved ABBA, 50 warmup,
200 repeats, 2%/eight-settlement limits and acceptance remain unchanged.

The first valid candidate requests tracer only: observe actual sample kernels and
launch resources so the next experiment can distinguish a witnessed launch choice
from an unmeasured bottleneck hypothesis. Failed generation/correctness is not a
measured candidate. Later rounds need a normalized request from the current
generation. Past regression, raw-p50 stagnation and cooldown do not automatically
collect tools or start the separate reproducibility observer.

`analysisRequest.reason` states the unanswered question. The existing admitted
`iterationPlan.hypothesis`, `expectedEffect` and `falsification` describe how the
answer could change the next choice. This policy checks the current validated
planning/source binding and nonempty fields, not the truth or usefulness of prose.
Profiler additionally needs an explicit nonempty supported `metrics` subset.
Missing metrics or planning binding removes only optional profiler, retains an
explicit refusal in plan.reason and leaves the candidate's formal test unchanged.
A requested tracer or first-candidate trace can still run. Omit a request when
formal measurements, source reasoning or existing historical observations suffice;
an effective experiment does not require diagnostic evidence.

Candidate requests optionally declare `role: 'candidate' | 'paired'` for profiler.
Omission remains omitted in persisted requests and keeps original paired meaning.
Only explicit role is frozen as plan.role. baselineComparison=true retains the
fresh paired prerequisite tracer; Collector interprets role only for profiler.
That flag is not proof of paired counters: actual role/context/comparisonUsable
decide availability. Candidate-only counters remain useful advisory evidence when
baseline selectors are unsupported. Missing/unknown role never authorizes a
paired claim without its ordinary evidence. Independent request_analysis retains
its existing separate request contract and is not changed by this policy.

Plans keep operator-studio.diagnostic-plan/v1, the frozen primary profile, optional
kernel-name hints and the 180000 ms upper bound. Every new candidate plan disables
the extra reproducibility observer; this does not disable formal ABBA. The old
observer remains available for already frozen plans. Journal recovery replays old
plan bytes without retroactive scheduling or clock changes. Original task, round
and Mission deadlines always win.

History remains source-bound advice, not a cache. No prior report supplies fresh
candidate metrics or skips collection by source similarity. A claim of identical
conditions would require source/environment/testSpec/profile/toolVersion/input/
role identity; unavailable fields remain unknown. Planning cannot know a new
candidate's selectors/current tool version. Scoped structural failure is not a
hardware-wide ban: the existing adapter verifies fresh selectors and returns its
typed unavailable/partial result. Neither stale failure nor historical success
supplies current comparison authority.

Verification: node tests/diagnostic-policy-test.mjs covers optional refusal,
history/current-plan identity, role omission, unchanged full queue request and
frozen intent replay. See [feedback](diagnostic-feedback.md) and the existing
[adapter](../tools/metax-c500/README.md). No queue, service or workflow was added.

For a new automatic candidate only, the Benchmark command may pass
`knownTerminalAutomaticRound:true` after binding its internal Autopilot origin,
current candidate/source/patch, validated plan, immutable candidate and active
original round. It uses the shared fixed evidence-round completion rule. The
plan then has `tools:[]` and reason
`automatic_final_round_no_next_generation`: there is no next automatic
implementation choice to consume optional inline diagnostics. Full correctness
and formal ABBA remain unchanged. Manual tests, unknown horizons, explicit
pending submissions and independent `request_analysis` keep their original
behavior. Existing intent requests replay their original plan before this rule.
