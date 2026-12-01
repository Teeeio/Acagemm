import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const [directory, ...extra] = process.argv.slice(2);
if (!directory || extra.length) throw new Error('Usage: node manual-examples/musa-s4000/verify-run.mjs <attempt>/evidence');
const readJson = async name => JSON.parse(await readFile(path.join(directory, name), 'utf8'));
const digest = source => 'sha256:' + createHash('sha256').update(source, 'utf8').digest('hex');
const [run, final, fixture] = await Promise.all([
  readJson('result.json'), readJson('final-state.json'),
  readJson('fixture.json').catch(error => { if (error.code === 'ENOENT') return null; throw error; }),
]);
assert.equal(run.status, 'scope_completed');
assert.equal(run.runtimeStopped, true);
if (fixture) {
  assert.equal(fixture.firstSourceRead, true);
  assert.equal(fixture.secondFeedbackRead, true);
  assert.deepEqual(fixture.submittedRounds, [1, 2]);
}
const mission = final.state.activeMissionId === run.missionId ? final.state
  : final.state.missions.find(item => item.id === run.missionId);
const records = mission.iterationStats.candidateRuns;
assert.equal(records.length, 2);
const queue = final.tasks.filter(task => task.payload.missionId === run.missionId);
const baseline = queue.find(task => task.payload.purpose === 'baseline');
assert(baseline, 'No independent baseline task was retained.');
assert.equal(queue.filter(task => task.payload.purpose === 'candidate').length, 2);
const assertMeasured = task => {
  assert.equal(task.status, 'completed');
  assert.equal(task.resourceRelease.confirmed, true);
  const reading = task.result;
  assert.equal(reading.environment.source, 'local-musa');
  assert.equal(reading.environment.hardware, 'MTT S4000');
  assert.equal(reading.environment.liveHardware, true);
  assert.equal(reading.environment.publishable, false);
  assert.equal(reading.environment.targetProbe.timer, 'musa-event');
  assert.equal(reading.correctness.passed, true);
  assert.equal(reading.correctness.passedCases, 4);
  assert.deepEqual(reading.benchmark.map(row => row.profile), ['primary', 'small']);
  for (const row of reading.benchmark) {
    assert.equal(row.unit, 'us');
    assert.equal(row.samples, 10);
    assert(Number.isFinite(row.value) && row.value > 0, 'Missing positive latency for ' + row.profile);
  }
  return reading;
};
assertMeasured(baseline);
const rows = records.map((record, index) => {
  const { manifestDigest, frozenCandidate, pendingFeedback, benchmark } = record;
  if (fixture) {
    const submitted = fixture.rounds[index];
    assert.equal(submitted.sourceRunId, record.sourceRunId);
    assert.equal(submitted.patchDigest, frozenCandidate.patchDigest);
    assert.equal(submitted.receiptDigest, record.originalAgent.candidateSubmission.receiptDigest);
    const parent = record.parentBinding && {
      sourceRunId: record.parentBinding.sourceRunId,
      patchDigest: record.parentBinding.candidateDigest,
    };
    assert.deepEqual(submitted.parent, parent || null);
  }
  const task = queue.find(item => item.taskId === benchmark.testTaskId);
  assert(task, 'Missing queue task for ' + record.sourceRunId);
  const reading = assertMeasured(task);
  const { binding, candidateSourceDigest, oracleDigest } = reading.measurementBinding;
  assert.equal(pendingFeedback.status, 'ready');
  assert.equal(pendingFeedback.taskId, task.taskId);
  assert.equal(pendingFeedback.testRunId, binding.runId);
  assert.equal(pendingFeedback.sourceRunId, record.sourceRunId);
  assert.equal(pendingFeedback.manifestDigest, manifestDigest);
  assert.equal(pendingFeedback.patchDigest, frozenCandidate.patchDigest);
  assert.equal(binding.sourceRunId, record.sourceRunId);
  assert.equal(binding.taskId, task.remoteTaskId);
  assert.equal(candidateSourceDigest, digest(task.payload.runPy));
  assert.equal(oracleDigest, digest(baseline.payload.oracleRunPy));
  return { sourceRunId: record.sourceRunId, sourceDigest: candidateSourceDigest,
    queueTaskId: task.taskId, manifestDigest, outcome: pendingFeedback.outcome,
    measurements: reading.benchmark.map(({ profile, value, unit, settled }) => ({ profile, value, unit, settled })) };
});
assert.equal(new Set(rows.map(row => row.sourceDigest)).size, 2, 'Candidates did not differ.');
const cutoff = records[1].feedbackCutoff;
assert.equal(cutoff?.projection?.kind, 'generation-evidence-index/v1');
if (fixture) assert.deepEqual(cutoff.evidenceIndex, fixture.rounds[1].evidenceIndex);
assert.equal(cutoff.evidenceIndex.runId, records[1].sourceRunId);
assert.equal(cutoff.evidenceIndex.feedbackCount, 1);
const indexPath = fixture ? path.join(directory, 'round-2-evidence-index.md') : cutoff.evidenceIndex.path;
const feedbackPath = path.join(path.dirname(indexPath), fixture ? 'round-2-feedback-1.json' : 'feedback-1.json');
const [indexSource, feedbackSource] = await Promise.all([readFile(indexPath, 'utf8'), readFile(feedbackPath, 'utf8')]);
assert.equal(digest(indexSource), cutoff.evidenceIndex.digest);
assert(indexSource.split('\n').some(line => line.startsWith(
  '- feedback-1.json | ' + Buffer.byteLength(feedbackSource) + ' bytes | ' + digest(feedbackSource) + ' | ')),
  'Round 1 feedback bytes do not match the frozen Round 2 index.');
const firstFeedback = JSON.parse(feedbackSource);
for (const field of ['sourceRunId', 'manifestDigest', 'patchDigest', 'taskId', 'testRunId']) {
  assert.equal(firstFeedback[field], records[0].pendingFeedback[field], 'Unbound Round 1 feedback field ' + field);
}
console.log(JSON.stringify({ missionId: run.missionId, baselineTaskId: baseline.taskId, candidates: rows }, null, 2));
