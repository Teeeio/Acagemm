import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';

const [directory, ...extra] = process.argv.slice(2);
if (!directory || extra.length) throw new Error('Usage: node manual-examples/musa-s4000/verify-run.mjs <attempt>/evidence');
const readJson = async name => JSON.parse(await readFile(path.join(directory, name), 'utf8'));
const digest = source => 'sha256:' + createHash('sha256').update(source, 'utf8').digest('hex');
const [run, final] = await Promise.all([readJson('result.json'), readJson('final-state.json')]);
assert.equal(run.status, 'scope_completed');
assert.equal(run.runtimeStopped, true);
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
const rows = records.map(record => {
  const { manifestDigest, frozenCandidate, pendingFeedback, benchmark } = record;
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
const firstFeedback = records[1].feedbackCutoff?.knownFeedback?.find(item => item.sourceRunId === records[0].sourceRunId);
assert.equal(firstFeedback?.manifestDigest, records[0].manifestDigest, 'Round 2 had no bound Round 1 feedback at generation start.');
console.log(JSON.stringify({ missionId: run.missionId, baselineTaskId: baseline.taskId, candidates: rows }, null, 2));
