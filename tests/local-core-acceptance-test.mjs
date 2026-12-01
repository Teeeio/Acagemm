import assert from 'node:assert/strict';
import test from 'node:test';
import {
  LOCAL_CORE_ACCEPTANCE_SCHEMA_VERSION, LOCAL_CORE_OUTCOMES, evaluateLocalCoreMission, summarizeLocalCoreBatch,
} from '../scripts/local-core-acceptance.mjs';
import {
  G_LOCAL_CORE_MISSIONS, G_LOCAL_CORE_NOISE_RULE, G_LOCAL_CORE_TARGET_RELATIVE_IMPROVEMENT, localCoreMissionForEntry,
} from '../scripts/g-local-core-missions.mjs';

// The frozen matrix asks for four correctness cases; `total` defaults to that so
// a fixture that only ran three reads as a partial run.
const correctness = (passed, total = 4) => ({ passed: passed === total, passedCases: passed, total });

const task = ({ digest, value, unit = 'us', primary = 4, small = 4, candidateId = 'candidate-01' }) => ({
  taskId: 'task-' + digest,
  payload: { candidate: { id: candidateId, digest, sourceRunId: 'run-' + digest }, requestId: 'req-' + digest },
  result: {
    environment: { source: 'local-shared-gpu', publishable: false, candidateDigest: digest },
    benchmark: [
      { environment: 'shared-gpu', metric: 'latency_p50', profile: 'primary', value, unit, correctness: correctness(primary) },
      { environment: 'shared-gpu', metric: 'latency_p50', profile: 'small', value, unit, correctness: correctness(small) },
    ],
  },
});

const decision = (digest, adoptionStatus, progressStatus = 'improved_current_best') => ({
  candidateDigest: digest, adoptionStatus, progressStatus,
});

const evaluate = (overrides = {}) => evaluateLocalCoreMission({
  missionId: 'affine@32x256', headroom: 'calibrated', baselinePrimaryValue: 100,
  stopConfirmed: true, ...overrides,
});

test('a fully-correct adopted candidate is delivered', () => {
  const verdict = evaluate({
    completedTasks: [task({ digest: 'a1', value: 70 })],
    decisions: [decision('a1', 'allowed')],
  });
  assert.equal(verdict.outcome, 'delivered');
  assert.equal(verdict.newCandidateFullyCorrect, true);
  assert.equal(verdict.adopted, true);
  assert.equal(verdict.beyondNoise, true);
  assert.deepEqual(verdict.reasons, []);
  assert.equal(verdict.bestImprovement.toFixed(2), '0.30');
});

test('a candidate inside the frozen noise rule leaves the old version retained', () => {
  const verdict = evaluate({
    completedTasks: [task({ digest: 'a1', value: 96 })],
    decisions: [decision('a1', 'reference', 'no_improvement')],
  });
  assert.equal(verdict.outcome, 'retained_no_gain');
  assert.equal(verdict.adopted, false);
  assert.equal(verdict.beyondNoise, false);
  // The candidate is still fully correct: the gate's §15.2 item 4 answer is yes
  // and only item 6's answer is "no measurable gain".
  assert.equal(verdict.newCandidateFullyCorrect, true);
});

test('a beyond-noise gain below the mission target is reported as not adopted, never as retained-no-gain', () => {
  const verdict = evaluate({
    completedTasks: [task({ digest: 'a1', value: 88 })],
    decisions: [decision('a1', 'reference')],
  });
  assert.equal(verdict.outcome, 'improved_not_adopted');
  assert.equal(verdict.beyondNoise, true);
  assert.equal(verdict.adopted, false);
});

test('a candidate whose correctness did not pass in full is not a delivered candidate', () => {
  const verdict = evaluate({
    completedTasks: [task({ digest: 'a1', value: 40, primary: 3 })],
    decisions: [decision('a1', 'allowed')],
  });
  assert.equal(verdict.newCandidateFullyCorrect, false);
  assert.equal(verdict.adopted, false);
  assert.equal(verdict.outcome, 'failure');
  assert.ok(verdict.reasons.includes('candidate_not_fully_correct'));
  assert.ok(verdict.reasons.includes('no_fully_correct_new_candidate'));
});

test('a correct candidate with no production decision is unproven, not adopted', () => {
  const verdict = evaluate({ completedTasks: [task({ digest: 'a1', value: 70 })], decisions: [] });
  assert.equal(verdict.adopted, false);
  assert.equal(verdict.outcome, 'improved_not_adopted');
  assert.ok(verdict.reasons.includes('candidate_decision_missing'));
});

test('the same digest in its two production string forms is the same Candidate', () => {
  // Production records carry one SHA-256 two ways: the driver's own normalized
  // fields use bare lowercase hex, the state records it reads keep the `sha256:`
  // prefix. Comparing the forms directly reported a delivered Candidate as
  // `candidate_decision_missing` plus two binding conflicts.
  const digest = 'sha256:7F135E7350EDABF5D21792AB9DDB8C795991CAC5B8D8E86E95A02B593C27D07A';
  const bare = '7f135e7350edabf5d21792ab9ddb8c795991cac5b8d8e86e95a02b593c27d07a';
  const verdict = evaluate({
    completedTasks: [task({ digest: bare, value: 70 })],
    decisions: [{ candidateDigest: digest, adoptionStatus: 'allowed', progressStatus: 'new' }],
  });
  assert.equal(verdict.outcome, 'delivered');
  assert.equal(verdict.adopted, true);
  assert.ok(!verdict.reasons.includes('candidate_decision_missing'));
  // ...and a genuinely different digest is still a different Candidate.
  const other = evaluate({
    completedTasks: [task({ digest: bare, value: 70 })],
    decisions: [{ candidateDigest: 'sha256:' + 'a'.repeat(64), adoptionStatus: 'allowed' }],
  });
  assert.equal(other.adopted, false);
  assert.ok(other.reasons.includes('candidate_decision_missing'));
});

test('a missing baseline is unmeasured, never a zero or a pass', () => {
  const verdict = evaluate({
    completedTasks: [task({ digest: 'a1', value: 70 })],
    decisions: [decision('a1', 'allowed')],
    baselinePrimaryValue: null,
  });
  assert.equal(verdict.baselinePrimaryValue, null);
  assert.equal(verdict.bestImprovement, null);
  assert.equal(verdict.beyondNoise, false);
  assert.ok(verdict.reasons.includes('baseline_measurement_missing'));
});

test('an unconfirmed release, a failed candidate or a binding conflict can never be a pass', () => {
  const base = { completedTasks: [task({ digest: 'a1', value: 70 })], decisions: [decision('a1', 'allowed')] };
  for (const overrides of [
    { stopConfirmed: false },
    { completedTasks: [] },
    { bindingConflicts: ['candidate_digest_mismatch'] },
  ]) {
    const verdict = evaluateLocalCoreMission({
      missionId: 'affine@32x256', baselinePrimaryValue: 100, stopConfirmed: true, ...base, ...overrides,
    });
    assert.equal(verdict.outcome, 'failure', JSON.stringify(overrides));
  }
});

test('an adopted candidate does not hide a sibling that never became correct', () => {
  const verdict = evaluate({
    completedTasks: [task({ digest: 'a1', value: 70 }), task({ digest: 'a2', value: 30, small: 2, candidateId: 'candidate-02' })],
    decisions: [decision('a1', 'allowed')],
  });
  assert.equal(verdict.outcome, 'delivered');
  assert.equal(verdict.completedCandidates, 2);
  assert.equal(verdict.correctCandidates, 1);
  assert.ok(verdict.reasons.includes('candidate_not_fully_correct'));
});

test('an unsettled reading is undecided, not a gain and not a no-gain', () => {
  // The scored profile's reading is only a measurement if the runner settled it. A
  // Mission whose only candidate came back unsettled has not reached a terminal
  // outcome: reporting `retained_no_gain` would claim a decision that was never made.
  const base = task({ digest: 'a1', value: 70 });
  const unsettled = {
    ...base,
    result: {
      ...base.result,
      benchmark: base.result.benchmark.map((row) => (
        row.profile === 'primary' ? { ...row, settled: false, settlements: 8 } : row
      )),
    },
  };
  const verdict = evaluate({ completedTasks: [unsettled], decisions: [decision('a1', 'reference', 'not_measured')] });
  assert.equal(verdict.outcome, 'failure');
  assert.equal(verdict.measuredCandidates, 0);
  assert.equal(verdict.bestImprovement, null, '未稳定的读数不得成为提升数字');
  assert.equal(verdict.beyondNoise, false);
  assert.ok(verdict.reasons.includes('candidate_measurement_unsettled'));
  assert.ok(verdict.reasons.includes('no_decidable_measurement'));
  assert.equal(verdict.candidates[0].settled, false);
  assert.equal(verdict.candidates[0].settlements, 8);
  // A settled sibling still decides the Mission on its own reading.
  const withSettledSibling = evaluate({
    completedTasks: [unsettled, task({ digest: 'a2', value: 70, candidateId: 'candidate-02' })],
    decisions: [decision('a1', 'reference', 'not_measured'), decision('a2', 'allowed')],
  });
  assert.equal(withSettledSibling.outcome, 'delivered');
  assert.equal(withSettledSibling.measuredCandidates, 1);
  assert.ok(withSettledSibling.reasons.includes('candidate_measurement_unsettled'), '未稳定的候选仍要被点名');
  // A record that does not declare the field at all reads as settled, so old
  // records and other backends keep their previous verdict exactly.
  const undeclared = evaluate({ completedTasks: [task({ digest: 'a1', value: 70 })], decisions: [decision('a1', 'allowed')] });
  assert.equal(undeclared.candidates[0].settled, true);
  assert.equal(undeclared.measuredCandidates, 1);
});

test('the batch roll-up keeps every §15.2 threshold as its own count', () => {
  const verdicts = [
    { ...evaluate({ completedTasks: [task({ digest: 'a1', value: 70 })], decisions: [decision('a1', 'allowed')] }), family: 'affine' },
    { ...evaluate({ completedTasks: [task({ digest: 'b1', value: 96 })], decisions: [decision('b1', 'reference')] }), family: 'normalization' },
    { ...evaluate({ completedTasks: [], decisions: [] }), family: 'softmax' },
  ];
  const batch = summarizeLocalCoreBatch(verdicts);
  assert.equal(batch.schemaVersion, LOCAL_CORE_ACCEPTANCE_SCHEMA_VERSION);
  assert.equal(batch.missions, 3);
  assert.equal(batch.terminal, 2);
  assert.equal(batch.fullyCorrect, 2);
  assert.equal(batch.adopted, 1);
  assert.equal(batch.beyondNoise, 1);
  assert.equal(batch.retainedNoGain, 1);
  assert.equal(batch.failures, 1);
  assert.equal(batch.resourceReleased, 3);
  assert.deepEqual(batch.familiesWithFullyCorrectCandidate, ['affine', 'normalization']);
  assert.deepEqual(batch.perFamily.map((item) => item.family), ['affine', 'normalization', 'softmax']);
});

test('the frozen mission set is two distinct specifications per family', () => {
  assert.equal(G_LOCAL_CORE_MISSIONS.length, 12);
  const ids = new Set(G_LOCAL_CORE_MISSIONS.map((mission) => mission.id));
  assert.equal(ids.size, 12);
  const sources = new Set(G_LOCAL_CORE_MISSIONS.map((mission) => mission.source));
  assert.equal(sources.size, 12, 'two specifications of one family may not share a source');
  for (const mission of G_LOCAL_CORE_MISSIONS) {
    assert.equal(localCoreMissionForEntry(mission.id), mission);
    assert.equal(mission.targetRelativeImprovement, G_LOCAL_CORE_TARGET_RELATIVE_IMPROVEMENT);
    assert.ok(mission.goal.includes(`${Number((G_LOCAL_CORE_TARGET_RELATIVE_IMPROVEMENT * 100).toFixed(4))}%`),
      `${mission.id}: the goal and the objective must not be able to disagree`);
    assert.ok(mission.source.includes('def reference(inputs):'), mission.id);
  }
  assert.equal(localCoreMissionForEntry('affine@999x999'), null);
  assert.equal(localCoreMissionForEntry('affine'), null);
  assert.equal(localCoreMissionForEntry(undefined), null);
});

test('the frozen noise rule sits above the measured within-settlement spread and below the mission target', () => {
  assert.equal(G_LOCAL_CORE_NOISE_RULE.relativeImprovement, 0.10);
  assert.ok(G_LOCAL_CORE_NOISE_RULE.relativeImprovement > G_LOCAL_CORE_NOISE_RULE.observedWithinSettlementSpread.p90);
  assert.ok(G_LOCAL_CORE_NOISE_RULE.relativeImprovement < G_LOCAL_CORE_NOISE_RULE.observedAcrossSettlementSpread.maxOverMin);
  assert.ok(G_LOCAL_CORE_TARGET_RELATIVE_IMPROVEMENT > G_LOCAL_CORE_NOISE_RULE.relativeImprovement);
  assert.ok(LOCAL_CORE_OUTCOMES.includes('retained_no_gain'));
  // The rule is a reporting threshold, not an adoption rule: it must never enter
  // the accept gate's decision, which this module only reads.
  assert.equal(Object.isFrozen(G_LOCAL_CORE_NOISE_RULE), true);
});
