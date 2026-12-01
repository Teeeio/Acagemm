import assert from 'node:assert/strict';
import { createBaselineMaterializerRecoveryService } from '../client-runtime/application/baseline-materializer-recovery-service.mjs';
import { consumeWorkflowRecoveryBudget } from '../client-runtime/workflow-kernel.mjs';
import { deriveTuiViewModel } from '../tools/local-c500-tester/tui-state.mjs';
const service = createBaselineMaterializerRecoveryService({ consumeWorkflowRecoveryBudget: () => ({ allowed: true, attempt: 1, component: 'baseline-materializer', limit: 1 }), startResearch: async ({ state }) => ({ ...state, redirected: true }), researchDirForMission: () => '/r', appendRuntimeEvent: () => {} });
const result = await service.recover({ state: { activeMissionId: 'm' }, mission: { title: 'op', sourcePolicy: { webResearchEnabled: true } }, baselineSource: { repository: 'r', commit: 'c', path: 'p' }, materializer: { status: 'failed' } });
assert.equal(result.action, 'research_redirected');
assert.equal(result.state.redirected, true);
// 缺省即关闭：没有开关时改选也必须停成显式状态，不能悄悄启动联网研究。
const disabled = await service.recover({ state: { activeMissionId: 'm' }, mission: { title: 'op' }, baselineSource: { repository: 'r', commit: 'c', path: 'p' }, materializer: { status: 'failed' } });
assert.equal(disabled.action, 'needs_human');
assert.equal(disabled.state.iterationStats.loopStatusReason, 'research_disabled_source_unresolved');
assert.equal(disabled.state.redirected, undefined);
assert.equal(result.state.workflowFailure, undefined);
assert.equal(disabled.state.workflowFailure, undefined);

let clockCalls = 0;
const terminalService = createBaselineMaterializerRecoveryService({
  consumeWorkflowRecoveryBudget,
  startResearch: async () => { throw new Error('A terminal run must not restart research'); },
  researchDirForMission: () => { throw new Error('No new workspace for a terminal run'); },
  appendRuntimeEvent: () => { throw new Error('Repeated projection must not append history'); },
  now: () => `observation-${++clockCalls}`,
});
const source = { repository: 'upstream', commit: 'frozen-commit', path: 'kernel.py' };
const originalError = { code: 'BASELINE_MATERIALIZER_VALIDATION_FAILED', message: 'Missing reference function', retryable: true, details: { missing: ['reference'] } };
const makeTerminal = (status, overrides = {}) => {
  const materializer = { missionId: 'm', runId: 'run-1', threadId: 'thread-1', status, source: structuredClone(source), materializationDir: '/existing/baseline', startedAt: '2026-09-23T00:00:00Z', completedAt: '2026-09-23T00:01:00Z', error: structuredClone(originalError), ...overrides };
  const state = { activeMissionId: 'm', baseline: { materializer }, workflowKernel: { recoveryAttempts: { 'baseline-materializer': 1 } }, failureRecords: [], iterationStats: { round: 3 } };
  return { state, mission: { id: 'm' }, baselineSource: source, materializer };
};
for (const [status, category, stopPolicy] of [['failed', 'validation', 'needs_human'], ['cancelled', 'user_cancel', 'stopped'], ['timed_out', 'timeout', 'needs_human']]) {
  const input = makeTerminal(status);
  const recovered = await terminalService.recover(input);
  const failure = input.state.workflowFailure;
  assert.equal(recovered.action, 'needs_human');
  assert.equal(failure.phase, 'baseline.materializer');
  assert.equal(failure.source, 'baseline-materializer');
  assert.equal(failure.code, originalError.code);
  assert.equal(failure.message, originalError.message);
  assert.equal(failure.category, category);
  assert.equal(failure.stopPolicy, stopPolicy);
  assert.equal(failure.retryable, false);
  assert.equal(failure.terminal, true);
  assert.equal(failure.occurredAt, input.materializer.completedAt);
  assert.equal(failure.details.missionId, 'm');
  assert.equal(failure.details.runId, 'run-1');
  assert.equal(failure.details.threadId, 'thread-1');
  assert.equal(failure.details.materializerStatus, status);
  assert.equal(failure.details.materializationDir, '/existing/baseline');
  assert.deepEqual(failure.details.originalError, originalError);
  assert.deepEqual(failure.details.source, source);
  assert.notEqual(failure.details.originalError, input.materializer.error);
  assert.equal(input.materializer.error.retryable, true);
  assert.equal(input.state.iterationStats.round, 3);
  assert.equal(input.state.iterationStats.loopStatusReason, 'baseline_materializer_failed');
  const once = structuredClone(input.state);
  await terminalService.recover(input);
  assert.deepEqual(input.state, once);
  assert.deepEqual(input.state.failureRecords, []);
  assert.equal(deriveTuiViewModel({ state: input.state, mission: input.mission }).failure.code, originalError.code);
  input.state.iterationStats.loopStatus = 'running';
  assert.equal(deriveTuiViewModel({ state: input.state, mission: input.mission }).failure, null);
  input.state.iterationStats.loopStatus = 'needs_human';
  input.materializer.runId = 'run-2';
  assert.equal(deriveTuiViewModel({ state: input.state, mission: input.mission }).failure, null);
}
const cancelled = makeTerminal('cancelled');
cancelled.state.workflowKernel.recoveryAttempts = {};
await terminalService.recover(cancelled);
const cancellationRecord = structuredClone(cancelled.state.workflowFailure);
await terminalService.recover(cancelled);
assert.deepEqual(cancelled.state.workflowFailure, cancellationRecord);
assert.equal(cancelled.state.workflowKernel.recoveryAttempts['baseline-materializer'], 1);

const undated = makeTerminal('failed', { completedAt: null });
await terminalService.recover(undated);
const firstObservation = undated.state.workflowFailure.occurredAt;
await terminalService.recover(undated);
assert.equal(undated.state.workflowFailure.occurredAt, firstObservation);
undated.materializer.runId = 'run-next';
await terminalService.recover(undated);
assert.notEqual(undated.state.workflowFailure.occurredAt, firstObservation);

const unknown = makeTerminal('failed', { runId: null, threadId: null, startedAt: null, completedAt: null, error: null, source: null, materializationDir: null });
unknown.baselineSource = null;
await terminalService.recover(unknown);
assert.equal(unknown.state.workflowFailure.code, 'BASELINE_MATERIALIZER_FAILED');
assert.equal(deriveTuiViewModel({ state: unknown.state, mission: unknown.mission }).failure, null, 'Unknown run identity cannot turn a retained diagnostic into a current failure');
for (const key of ['runId', 'threadId', 'startedAt', 'source', 'materializationDir', 'originalError']) assert.equal(unknown.state.workflowFailure.details[key], null);
const unknownTime = unknown.state.workflowFailure.occurredAt;
await terminalService.recover(unknown);
assert.notEqual(unknown.state.workflowFailure.occurredAt, unknownTime, 'Missing run identity must not be treated as the same execution');
for (const status of ['running', 'completed', 'idle']) {
  const input = makeTerminal(status);
  const before = structuredClone(input.state);
  assert.equal(await terminalService.recover(input), null);
  assert.deepEqual(input.state, before);
}
const unrelated = { code: 'COMMAND_EFFECT_OUTCOME_UNKNOWN', message: 'Existing command recovery diagnostic', phase: 'command.recovery' };
assert.equal(deriveTuiViewModel({ state: { workflowFailure: unrelated } }).failure.code, unrelated.code);
console.log('[baseline-materializer-recovery-service] redirect and recovery contract passed');
