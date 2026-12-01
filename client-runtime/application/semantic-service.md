# Semantic Service Contract

Owns the Mission Semantic Snapshot freeze command. It validates through the canonical semantic-snapshot module, updates the Mission projection, appends a runtime event and audit record, then persists state.

Input: missionId and optional semanticDraft/snapshot. Output: frozen snapshot and saved state. Unknown Missions fail first with `MISSION_NOT_FOUND` (404). A known non-active Mission fails with `SEMANTIC_MISSION_NOT_ACTIVE` (409). Neither path calls the active execution guard or changes another Mission's budget. Semantic validation failures use `SEMANTIC_FREEZE_BLOCKED` and expose `issues`.

The active Mission has one narrow first-execution metadata preparation path. It
requires explicit ready/diagnosis state, an original valid version-1 draft owned
by that Mission, matching original test specs, equal pause/budget configuration
and explicit null budget starts in both the Mission and active projections.
Ordinary iterate and unstarted generate-only Missions use the same rule; no
operator or device label grants admission.

Both runtime views must match the existing domain initializers: idle Agent and
research records, missing/unresolved baseline with no source/evidence/materializer,
the initial idle benchmark, initial iteration counters and null round budget,
empty usage ledger and current best, clean recovery without checkpoints or pending
recovery, idle decision/knowledge maintenance, and empty candidate/history/failure/
knowledge/context records. The normal creation selection audit is retained.
Missing initialization facts, extra execution/attempt/preparation/feedback markers,
history, frozen contexts or conflicting views do not qualify. A supplied snapshot
override must equal the original draft.

Initial data identity uses a local pure recursive comparison of plain records and
arrays, without importing a runtime builtin or serializing JSON. It retains exact
own-key presence, scalar types and `Object.is` values, including explicit undefined,
non-finite numbers and signed zero. Array holes differ from explicit undefined.
Prototypes must match; accessors, symbols, non-data objects and cycles fail closed.
This keeps the application dependency boundary and does not relax admission.

`selectMission` historically leaves the top-level semantic display mirror on the
previous owner. The draft on the requested Mission remains the source of truth.
The mirror may be absent, equal that draft, or exactly equal the snapshot of another
registered Mission. An unbound or changed mirror does not qualify. This service
does not repair selection or alter the other Mission; successful freeze updates
the active mirror through its existing projection.

This metadata path directly calls the existing
`assertMissionExecutionNotRetired(state, missionId)` and
`assertResourcesReleased(state)`. It skips the execution mutation guard because
that guard rejects paused Missions and can start an unpaused Mission's budget.
The path preserves pause, limits, original clocks and test specs; it only creates
the frozen snapshot, existing event/audit, and one persisted state. It does not
resume a Mission or allocate a logical round. Every other active case retains
the original `guardMutation` path, including historical/frozen/started Missions,
partial preparation, pending tests, retired execution and recovery barriers.

The former semantic-service unit fixture used the default no-op mutation guard
and incomplete Mission data. It proved projection and route wiring, but could not
detect the real paused Product rejection or the execution guard's first-clock
side effect. Initial admission must be checked using real initialization shapes
and the production workflow guard; a no-op guard is not Product admission evidence.

The service does not parse HTTP or emit SSE, and never starts Agent, test, or hardware work.

## Explicit independent-reference binding

The same freeze entry accepts the exact alternative body
`{rebindIndependentArtifact:true,expectedSnapshotDigest,expectedSnapshotVersion}`.
It does not accept a replacement snapshot, draft, source, evidence or clock.
This path handles an original frozen version-one contract that was prepared
before the independent baseline file was declared. Both reference digests must
still be absent; an already bound contract cannot be overwritten by this path.

Both active and saved views must be the same complete frozen snapshot and match
the expected digest/version. The original testSpec and semantic contracts stay
unchanged. Retirement/release assertions and Run Service's public fresh-paused
and unchanged-spec assertions run without the execution mutation guard. The
preparation-retry exception is disabled. Fixed and strict Missions retain their
original authoritative preparation path.

The service reuses Baseline Service's pure artifact constructor to recompute
the entire unmeasured declaration from its independent bytes and captured
Project source. Both persisted baseline views must equal that declaration.
The source HEAD, import mode/original repository, sole oracle path, implementation
write separation, static file validation and digest checks are not replaced by
the presence of a declaration event. Only the existing first freeze and file
declaration events, with the original selection/freeze audits, qualify as
preparation history. Other initial domain facts must remain unchanged.

Success creates version two under the same snapshotId. It preserves createdAt
and all contract fields, adds the oracleDigest/baselineDigest of the declared
file, and recomputes the semantic digest. The existing semantic.snapshot_frozen
event retains the full original snapshot as previousSnapshot and records
supersedes:{version,digest} and rebindIndependentArtifact:true. The old version
is never edited or backfilled. There is one normal event/audit and one persisted
state, while pause, budgets, original clocks and all execution records stay
unchanged. State is cloned before this path checks or changes it; refusal cannot
modify even a shared loaded object. The command supplies no test evidence or
device qualification.

Malformed alternative bodies return SEMANTIC_REFERENCE_INPUT_INVALID (400).
Stale expected identity or inconsistent persisted semantic views return
SEMANTIC_REFERENCE_STALE (409). A non-v1/already-bound snapshot returns
SEMANTIC_REFERENCE_ALREADY_BOUND (409). Invalid declaration/source and original
freshness/spec/resource/retirement failures remain explicit 409 errors. This
entry is not a way to revise a started Mission or reset an experiment.
