// Pure CPU receipt builder shared only by the two feedback integration tests.
// It describes injected historical effects, not real GPU measurements. Actual
// source/HEAD reads remain in each caller; no queue, provider or filesystem runs here.
import assert from 'node:assert/strict';
import { canonicalJson, contentDigest } from '../client-runtime/execution-package-contract.mjs';
import { freezeSemanticSnapshot, semanticTestSpecDigest } from '../client-runtime/semantic-snapshot.mjs';
import { benchmarkComparisonFor, EVIDENCE_DECISION_POLICY_VERSION } from '../client-runtime/evidence-decision.mjs';
import { bindRetainedBestCandidate } from '../client-runtime/best-candidate-export.mjs';
import { selectMeasuredCandidateParent } from '../client-runtime/candidate-generation/index.mjs';

export function measuredParentFixture({ state, mission, source, patchDigest, now, oracleRunPy = null }) {
  const original = canonicalJson({ state, mission });
  const matrix = structuredClone(state.testMatrix);
  assert.deepEqual(matrix, mission.testMatrix, 'the original feedback matrix is authoritative');
  assert.equal(matrix.environments.length, 1);
  const spec = matrix.testSpec, count = spec.correctness.requestedCases;
  assert.equal(count, matrix.correctnessCases);
  const best = structuredClone(state.currentBest);
  assert.ok(best.candidateId && best.status === 'active');
  const oracle = oracleRunPy ?? 'def run(x):\n    return x * 1.0 + 0.0\n';
  const oracleDigest = contentDigest(oracle), sourceDigest = contentDigest(source);
  const snapshot = structuredClone(mission.semanticSnapshot);
  snapshot.digest = null;
  snapshot.correctnessContract.oracleDigest = oracleDigest;
  snapshot.benchmarkContract.baselineDigest = oracleDigest;
  const semanticSnapshot = freezeSemanticSnapshot(snapshot, { now });
  assert.deepEqual(semanticSnapshot.testSpec, spec);
  const specDigest = semanticTestSpecDigest(spec);
  const baseline = { ...structuredClone(state.baseline), status: 'complete', oracleRunPy: oracle,
    evidence: { runId: 'fixture-parent-baseline', testTaskId: 'fixture-parent-baseline-queue',
      liveHardware: true, testSpecDigest: specDigest } };
  const candidate = { id: best.candidateId, digest: patchDigest, sourceRunId: 'fixture-retained-parent' };
  const binding = { missionId: mission.id, candidateId: candidate.id, candidateDigest: patchDigest,
    sourceRunId: candidate.sourceRunId, runId: 'fixture-parent-test', taskId: 'fixture-parent-backend',
    semanticDigest: semanticSnapshot.digest };
  const semanticBinding = { semanticSnapshotId: semanticSnapshot.snapshotId, semanticDigest: semanticSnapshot.digest,
    testSpecDigest: specDigest, oracleDigest, baselineDigest: oracleDigest };
  const executionPackage = { workspaceId: mission.id, packageDigest: contentDigest('fixture-parent-package'),
    environmentDigest: contentDigest('fixture-parent-environment'), acceptanceDigest: contentDigest('fixture-parent-acceptance') };
  const measurementBinding = { binding, candidateSourceDigest: sourceDigest, oracleDigest };
  const rows = spec.benchmark.requiredProfiles.map(profile => ({ profile, environment: matrix.environments[0],
    metric: 'latency p50', unit: 'us', value: Number(best.value), settled: true, comparisonUsable: true,
    referenceMeasurement: { p50Us: Number(best.value) * 2, settled: true },
    measurementEvidence: { pairing: { method: 'interleaved-abba', withinPairAgreement: true } } }));
  const comparisons = rows.map(row => benchmarkComparisonFor(row, { requirePairing: true, purpose: 'candidate',
    expectedBinding: binding, runId: binding.runId, candidateSourceDigest: sourceDigest, semanticBinding,
    actualSemanticBinding: semanticBinding, semanticSnapshot, testSpecDigest: specDigest,
    frozenTestSpecDigest: specDigest, measurementBinding, executionPackage, actualExecutionPackage: executionPackage }));
  assert.ok(comparisons.every(row => row.usable && row.candidateOverReference === 0.5));
  const diagnostic = { schemaValid: false, available: false, evidenceEligible: false, reasons: ['fixture.not_collected'] };
  const decision = { schemaVersion: 'operator-studio.evidence-decision/v1', policyVersion: EVIDENCE_DECISION_POLICY_VERSION,
    binding, execution: { kind: 'live', liveHardware: true, source: 'local-shared-gpu' },
    correctness: { passed: true }, benchmark: { valid: true, comparisonUsable: true, comparisons },
    diagnostics: { tracer: structuredClone(diagnostic), profiler: structuredClone(diagnostic) },
    adoption: { status: 'reference', reasons: ['adoption.performance_target_not_met'] },
    progress: { status: 'improved_current_best', retainable: true },
    publication: { status: 'blocked', reasons: ['publication.restricted_environment'] } };
  const frozen = { schemaVersion: 'operator-studio.pending-candidate/v1', status: 'awaiting_backend',
    missionId: mission.id, candidateId: candidate.id, sourceRunId: candidate.sourceRunId,
    patchDigest, roundId: mission.id + ':round:1', semanticDigest: semanticSnapshot.digest,
    testSpecDigest: specDigest, baselineDigest: oracleDigest, artifactPath: '/cpu-fixture/retained-parent.json',
    files: [{ path: 'run.py', digest: sourceDigest, size: Buffer.byteLength(source) }] };
  frozen.manifestDigest = contentDigest(canonicalJson(frozen));
  const categories = spec.correctness.requiredCategories;
  const names = Array.from({ length: count }, (_, index) => categories[index] || 'case-' + index);
  const benchmark = { status: 'complete', purpose: 'candidate', candidate,
    runId: binding.runId, testTaskId: 'fixture-parent-queue', remoteTaskId: binding.taskId,
    semanticBinding, matrix, automaticFrozenCandidate: frozen, comparisonBaseline: { runId: baseline.evidence.runId },
    resourceRelease: { confirmed: true }, executionPackage, evidenceDecision: decision,
    result: { semanticBinding, measurementBinding, executionPackage, environment: { liveHardware: true }, benchmark: rows,
      correctness: { status: 'passed', passed: true, total: count, passedCases: count, executedCases: count,
        categories: structuredClone(categories), caseNames: names, caseResults: names.map(name => ({ case: name, passed: true })),
        coverage: { complete: true, requiredCases: count, plannedCases: count, executedCases: count, passedCases: count, skippedCases: 0 } } } };
  const decisionReview = { status: 'resolved', candidateId: candidate.id, gate: { decision } };
  const history = { runId: candidate.sourceRunId, roundId: frozen.roundId, candidateId: candidate.id,
    candidateDigest: patchDigest, candidateSourceRunId: candidate.sourceRunId, benchmark, decisionReview };
  const retained = { baseline, benchmark, decisionReview, currentBest: { ...best, candidateDigest: patchDigest,
    evidenceRunId: binding.runId, liveHardware: true, retainedAs: 'progress', evidenceDecision: decision,
    benchmarkComparisons: comparisons } };
  assert.equal(bindRetainedBestCandidate(retained, frozen, { settledAt: now }), true,
    'the existing public best-source binding must accept the complete CPU fixture');
  const query = { ...binding, projectId: mission.projectId, queueTaskId: benchmark.testTaskId, manifestDigest: frozen.manifestDigest };
  const selection = selectMeasuredCandidateParent({ state: { ...state, baseline, currentBest: retained.currentBest, benchmark: { status: 'idle' },
    runHistory: [...(state.runHistory || []), history] }, mission: { ...mission, semanticSnapshot }, binding: query });
  assert.equal(selection.status, 'selected', JSON.stringify(selection));
  assert.equal(canonicalJson({ state, mission }), original, 'the shared builder is pure');
  return { semanticSnapshot, baseline, currentBest: retained.currentBest, history,
    parent: { status: 'measured', kind: 'accepted_best', binding: selection.binding,
      sourceSetDigest: contentDigest(canonicalJson([{ path: 'run.py', sourceDigest }])),
      limitation: 'Qualified historical measurement plus actual captured source identity; not semantic single-variable or causal proof.' } };
}
