# Baseline Resolver

The resolver retains authoritative/fixed/strict-source admission, materialization,
matrix matching and generated-source provenance rules. A Mission that declared an
upstream baseline or reference cannot replace it with a semantic source.

`requireTrustedBaselineSource` has one narrow ordinary-Mission exception: the
public pure `hasConfirmedPreparedReference(mission,source)` must verify an explicit
`agent-semantic-v1` preparation's host receipt, original and confirmed snapshots,
unchanged specification and actual independent reference bytes. Source labels or
an `allowSemanticFallback` flag alone never grant this exception. It does not grant
correctness, performance, device or publication evidence.

Goal-continuation Missions may instead satisfy the pure
`hasInheritedMissionReference(mission,source)` contract. It binds the exact parent
frozen manifest/source/oracle bytes to the child's immutable semantic and test
contract through a completed `artifact-import` declaration. It is a reuse of the
existing independent artifact, not a generated replacement, new preparation
receipt or inherited measured verdict. Unbound semantic sources remain rejected.
