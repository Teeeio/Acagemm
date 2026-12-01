import assert from 'node:assert/strict';
import { projectBaselineFailure } from '../client-runtime/application/baseline-failure-projection.mjs';
const events = [];
const state = { benchmark: { purpose: 'baseline', status: 'failed', lastServiceError: { code: 'E' } }, runtimeEvents: [] };
assert.equal(projectBaselineFailure({ state, appendRuntimeEvent: (...args) => events.push(args) }), true);
assert.equal(state.baseline.status, 'failed');
assert.equal(projectBaselineFailure({ state, appendRuntimeEvent: (...args) => events.push(args) }), false);
assert.equal(events.length, 1);
for (const confirmed of [false, true]) {
  const cancelled = { baseline: { status: 'running', source: { digest: 'frozen' } }, benchmark: { purpose: 'baseline', status: 'cancelled', runId: 'baseline-A', testTaskId: 'task-A', resourceRelease: { confirmed } }, runtimeEvents: [] };
  const originalSource = structuredClone(cancelled.baseline.source);
  const emitted = [];
  assert.equal(projectBaselineFailure({ state: cancelled, appendRuntimeEvent: (...args) => emitted.push(args) }), confirmed);
  assert.equal(cancelled.baseline.status, confirmed ? 'cancelled' : 'running');
  assert.deepEqual(cancelled.baseline.source, originalSource);
  if (confirmed) {
    assert.equal(cancelled.baseline.error.code, 'BASELINE_TEST_CANCELLED');
    assert.equal(emitted[0][1], 'baseline.cancellation_projected');
    assert.equal(emitted[0][2].runId, 'baseline-A');
    assert.equal(projectBaselineFailure({ state: cancelled, appendRuntimeEvent: () => { throw Error('Must remain idempotent'); } }), false);
  }
}
assert.equal(projectBaselineFailure({ state: { benchmark: { purpose: 'candidate', status: 'cancelled' } }, appendRuntimeEvent: () => { throw Error('Candidate must not change baseline'); } }), false);
console.log('[baseline-failure-projection] idempotent projection contract passed');
