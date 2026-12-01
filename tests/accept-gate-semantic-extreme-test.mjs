import assert from 'node:assert/strict';
import { evaluateAcceptGate } from '../client-runtime/accept-gate.mjs';
import { createSemanticSnapshot, createSemanticTaskBinding, freezeSemanticSnapshot } from '../client-runtime/semantic-snapshot.mjs';
import { completeCorrectness } from '../client-runtime/correctness-coverage.mjs';

const source = {
  authority: 'upstream',
  repository: 'https://example.test/operator.git',
  commit: 'a'.repeat(40),
  path: 'reference/run.py',
  expandedSingleFile: true,
};
const mission = {
  id: 'MIS_GATE_SEMANTIC',
  title: 'Semantic gate operator',
  goal: 'optimize operator latency p50',
  metric: 'latency p50',
  hardware: ['C500'],
  testMatrix: {
    correctnessCases: 24,
    environments: ['C500'],
    testSpec: {
      schemaVersion: 'operator-studio.test-spec/v1',
      correctness: { requestedCases: 24, requiredCategories: ['minimal'] },
      benchmark: { requiredProfiles: ['primary'], primaryProfile: 'primary' },
    },
  },
  baseline: {
    required: true,
    kind: 'pytorch_reference',
    status: 'complete',
    source,
    evidence: { kind: 'pytorch_reference', status: 'complete', environment: 'C500', value: 100, unit: 'us', shapeKey: JSON.stringify({ correctnessCases: 24 }), liveHardware: true, source },
  },
};
const snapshot = freezeSemanticSnapshot(createSemanticSnapshot({ mission, semanticDraft: { operator: 'semantic-gate-operator' } }));
const binding = createSemanticTaskBinding(snapshot, { testSpec: snapshot.testSpec, oracleDigest: 'sha256:oracle', baselineDigest: 'sha256:baseline' });
const result = {
  semanticBinding: binding,
  benchmark: [{ environment: 'C500', value: 80, unit: 'us', profile: 'primary', correctness: completeCorrectness(24) }],
  tracer: { format: 'operator-trace/v1', events: [{ name: 'kernel' }] },
  profiler: { format: 'operator-profile/v1', metrics: { kernelDurationUs: 20 } },
  environment: { liveHardware: true, service: 'local-c500-adapter' },
};
const state = {
  activeMissionId: mission.id,
  missions: [{ ...mission, semanticSnapshot: snapshot }],
  mission,
  semanticSnapshot: snapshot,
  baseline: mission.baseline,
  testMatrix: mission.testMatrix,
  benchmark: { purpose: 'candidate', matrix: { correctnessCases: 24 }, semanticBinding: binding },
  currentBest: { candidateId: null, value: '--' },
  iterationStats: {},
};

const accepted = evaluateAcceptGate(state, result);
assert.equal(accepted.passed, true);
assert.ok(accepted.passedRules.includes('semantic.snapshot_binding'));
// P2_EVIDENCE_ACCEPTANCE.md: a frozen semantic binding makes the comparison
// trustworthy, it is not publication authority. This result is format-only
// with an explicit liveHardware boolean and no diagnostic status/source
// content, so it may drive development but must stay nonpublishable.
assert.equal(accepted.decision.execution.source, 'local-c500-adapter');
assert.equal(accepted.publishable, false);
assert.notEqual(accepted.decision.publication.status, 'allowed');

const missing = evaluateAcceptGate({ ...state, benchmark: { ...state.benchmark, semanticBinding: null } }, { ...result, semanticBinding: null });
assert.equal(missing.passed, false);
assert.ok(missing.failedRules.includes('semantic.snapshot_binding'));

const tampered = evaluateAcceptGate(state, { ...result, semanticBinding: { ...binding, semanticDigest: 'sha256:tampered' } });
assert.equal(tampered.passed, false);
assert.ok(tampered.failedRules.includes('semantic.snapshot_binding'));

const staleSpec = evaluateAcceptGate(state, { ...result, semanticBinding: { ...binding, testSpecDigest: 'sha256:stale' } });
assert.equal(staleSpec.passed, false);
assert.ok(staleSpec.failedRules.includes('semantic.snapshot_binding'));

const semanticRuleOf = (outcome) => outcome.rules.find((rule) => rule.id === 'semantic.snapshot_binding');
// P1-4: the rule must compare the run's test spec against the *frozen snapshot's* own
// test spec, not against a digest read back off the same binding. A binding that
// agrees with itself is not evidence, so the two cases below keep state and result
// consistent with each other — the old check passed both of them.
const divergentSpec = { ...snapshot.testSpec, correctness: { requestedCases: 12, requiredCategories: ['minimal'] } };
const divergentBinding = createSemanticTaskBinding(snapshot, { testSpec: divergentSpec });
const divergent = evaluateAcceptGate(
  { ...state, benchmark: { ...state.benchmark, semanticBinding: divergentBinding } },
  { ...result, semanticBinding: divergentBinding },
);
assert.equal(divergent.passed, false, 'a run submitted under a different test spec must not pass as using the frozen contract');
assert.ok(divergent.failedRules.includes('semantic.snapshot_binding'));
assert.match(semanticRuleOf(divergent).actual, /testSpec 与冻结语义快照不一致/);

const unboundBinding = createSemanticTaskBinding(snapshot, {});
const unbound = evaluateAcceptGate(
  { ...state, benchmark: { ...state.benchmark, semanticBinding: unboundBinding } },
  { ...result, semanticBinding: unboundBinding },
);
assert.equal(unbound.passed, false, 'a frozen snapshot that declares a test spec must not accept a run that bound none');
assert.ok(unbound.failedRules.includes('semantic.snapshot_binding'));
assert.match(semanticRuleOf(unbound).actual, /没有绑定任何 testSpec/);
// The passing case says which contract was actually compared: the digest is computed
// from the snapshot, and the check must not be reported as covering what it never read.
assert.match(semanticRuleOf(accepted).actual, /testSpec 已核对/);
assert.match(semanticRuleOf(accepted).actual, /oracle\/baseline digest 未绑定/);

// Unknown is not filled with a fabricated expectation: with no test spec on either
// side the identity check still runs, and the rule reports the comparison as not made
// rather than passing it off as verified.
const specFreeMission = { ...mission, testMatrix: { correctnessCases: 24, environments: ['C500'] } };
const specFreeSnapshot = freezeSemanticSnapshot(createSemanticSnapshot({ mission: specFreeMission, semanticDraft: { operator: 'semantic-gate-operator' } }));
assert.equal(specFreeSnapshot.testSpec, null);
const specFreeBinding = createSemanticTaskBinding(specFreeSnapshot, {});
const specFree = evaluateAcceptGate(
  { ...state, missions: [{ ...specFreeMission, semanticSnapshot: specFreeSnapshot }], semanticSnapshot: specFreeSnapshot, benchmark: { ...state.benchmark, semanticBinding: specFreeBinding } },
  { ...result, semanticBinding: specFreeBinding },
);
assert.equal(semanticRuleOf(specFree).passed, true, 'no declared test spec means nothing to compare, not a failure');
assert.match(semanticRuleOf(specFree).actual, /未声明 testSpec/);

console.log('[accept-gate-semantic-extreme] frozen snapshot binding is required, tamper resistant, and checked against the frozen test spec');
