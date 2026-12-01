import assert from 'node:assert/strict';
import { createAutopilotStrictSourceService } from '../client-runtime/application/autopilot-strict-source-service.mjs';
import { buildBaselineSourceFailure } from '../client-runtime/application/baseline-source-failure.mjs';
const service = createAutopilotStrictSourceService({ isStrictZeroSourceMission: () => true, isResearchAgentActive: () => false, selectResearchBaselineSource: () => null, buildSemanticBaselineSource: () => null, startResearch: async ({ state }) => ({ ...state, started: true }), startBaseline: async ({ state }) => ({ ...state, baseline: { status: 'running' } }), startMainRound: async ({ state }) => ({ ...state, agentStarted: true }), researchDirForMission: () => '/r' });
// 自动联网研究默认关闭，所以这个 fixture 必须显式开启，否则测的就不是"来源解析会启动研究"。
const enabled = { id: 'm', goal: 'g', sourcePolicy: { webResearchEnabled: true } };
const result = await service.advance({ state: { activeMissionId: 'm', researchAgent: {} }, mission: enabled, candidate: null });
assert.equal(result.action, 'baseline_research_started');
// 缺省（无 sourcePolicy）必须走显式状态而不是隐式开启研究——默认关闭是行为改变，不是文档措辞。
const disabled = await service.advance({ state: { activeMissionId: 'm', researchAgent: {} }, mission: { id: 'm', goal: 'g' }, candidate: null });
assert.equal(disabled.action, 'needs_human', 'a mission without the switch must not silently start web research');
assert.equal(disabled.state.iterationStats.loopStatusReason, 'research_disabled_source_unresolved');
assert.equal(disabled.state.started, undefined, 'the disabled path must not have invoked startResearch');

// --- terminal unresolved source research projects an actionable failure -------
const withResearch = (research) => ({ state: { activeMissionId: 'm', researchAgent: research }, mission: enabled, candidate: null });
const researchDir = () => '/r';
let clockCalls = 0;
const terminalService = createAutopilotStrictSourceService({
  isStrictZeroSourceMission: () => true,
  isResearchAgentActive: () => false,
  selectResearchBaselineSource: () => null,
  buildSemanticBaselineSource: () => null,
  startResearch: async ({ state }) => ({ ...state, started: true }),
  startBaseline: async ({ state }) => state,
  startMainRound: async ({ state }) => state,
  researchDirForMission: researchDir,
  now: () => { clockCalls += 1; return '2026-09-01T00:00:00.000Z'; },
});
const originalError = { code: 'UPSTREAM_UNREACHABLE', message: 'official repository unreachable', retryable: true, statusCode: 503 };
const errorSnapshot = structuredClone(originalError);
const rejected = [{ repository: 'upstream/old', commit: 'deadbeef' }];
const stateWithError = {
  activeMissionId: 'm',
  baseline: { rejectedSources: rejected },
  researchAgent: {
    runId: 'research-1', missionId: 'm', threadId: 'thread-1', startedAt: '2026-08-31T10:00:00.000Z',
    completedAt: '2026-08-31T10:05:00.000Z', researchStatus: 'failed', status: 'failed', runPhase: 'synthesize',
    error: originalError,
  },
};
const failedResearch = await terminalService.advance({ ...withResearch(stateWithError.researchAgent), state: stateWithError });
assert.equal(failedResearch.action, 'needs_human');
const failedFailure = failedResearch.state.workflowFailure;
assert.equal(failedFailure.phase, 'baseline.source', 'strict terminal branch must project phase baseline.source');
assert.equal(failedFailure.source, 'baseline-source');
assert.equal(failedFailure.retryable, false, 'a nested retryable=true must not override the frozen classification');
assert.equal(failedFailure.stopPolicy, 'needs_human');
assert.equal(failedFailure.terminal, true);
assert.equal(failedFailure.code, 'UPSTREAM_UNREACHABLE', 'the original error code is preserved');
assert.equal(failedFailure.message, 'official repository unreachable');
assert.equal(failedFailure.status, 503, 'standard HTTP status remains available without reading originalError');
assert.equal(failedFailure.occurredAt, '2026-08-31T10:05:00.000Z', 'completedAt wins over the clock');
assert.equal(clockCalls, 0, 'a completed research never consults now()');
assert.equal(failedFailure.details.missionId, 'm');
assert.equal(failedFailure.details.runId, 'research-1');
assert.equal(failedFailure.details.threadId, 'thread-1');
assert.equal(failedFailure.details.researchDir, null, 'a missing researchDir is never invented from the mission workspace helper');
assert.deepEqual(failedFailure.details.originalError, errorSnapshot);
assert.notEqual(failedFailure.details.originalError, originalError, 'originalError must be a clone');
assert.notEqual(failedFailure.details.sourceConstraints.rejectedSources, stateWithError.baseline.rejectedSources, 'constraints must be a clone');
assert.deepEqual(failedFailure.details.sourceConstraints.rejectedSources, rejected);
assert.equal(failedFailure.details.sourceConstraints.baselineSource, null, 'no source may be synthesized');
const errorAfterRun = structuredClone(originalError);
assert.deepEqual(errorAfterRun, errorSnapshot, 'the helper must not mutate the input error');

// completed-without-source is a configuration outcome and needs no original error.
const completedResearch = { ...stateWithError.researchAgent, status: 'completed', researchStatus: 'completed', error: null, completedAt: null };
const completed = await terminalService.advance({ ...withResearch(completedResearch), state: { ...stateWithError, researchAgent: completedResearch } });
assert.equal(completed.action, 'needs_human');
assert.equal(completed.state.workflowFailure.category, 'configuration');
assert.equal(completed.state.workflowFailure.code, 'BASELINE_SOURCE_UNRESOLVED');
assert.equal(completed.state.workflowFailure.message, 'No verifiable baseline source was resolved by research; an explicit human decision is required.');
assert.equal(completed.state.workflowFailure.retryable, false);
assert.equal(completed.state.workflowFailure.occurredAt, '2026-09-01T00:00:00.000Z', 'a missing completedAt falls back to now()');
assert.equal(completed.state.workflowFailure.details.originalError, null);

// cancelled / timed_out keep their own classification even when the original
// error claims a conflicting category and retryable=true.
const cancelledResearch = { ...stateWithError.researchAgent, status: 'cancelled', researchStatus: 'cancelled', runPhase: 'synthesize', error: { code: 'TIMEOUT_X', message: 'conflicting', category: 'timeout', retryable: true } };
const cancelled = await terminalService.advance({ ...withResearch(cancelledResearch), state: { ...stateWithError, researchAgent: cancelledResearch } });
assert.equal(cancelled.action, 'needs_human', 'a cancelled research reaches the terminal projection when no source was resolved');
assert.equal(cancelled.state.workflowFailure.category, 'user_cancel');
assert.equal(cancelled.state.workflowFailure.stopPolicy, 'stopped');
const timedOutResearch = { ...stateWithError.researchAgent, status: 'timed_out', researchStatus: 'timed_out', error: { code: 'CANCELLED_X', message: 'conflicting', category: 'user_cancel', retryable: true } };
const timedOut = await terminalService.advance({ ...withResearch(timedOutResearch), state: { ...stateWithError, researchAgent: timedOutResearch } });
assert.equal(timedOut.state.workflowFailure.category, 'timeout');
assert.equal(timedOut.state.workflowFailure.stopPolicy, 'needs_human');
assert.equal(timedOut.state.workflowFailure.retryable, false);

// Missing completedAt retains time only for the same recorded execution.
const clockBeforeIdentityCases = clockCalls;
const previousFailure = structuredClone(failedFailure);
const unknownTimeState = {
  ...stateWithError,
  workflowFailure: previousFailure,
  researchAgent: { ...stateWithError.researchAgent, completedAt: null },
};
const unknownTime = await terminalService.advance({ ...withResearch(unknownTimeState.researchAgent), state: unknownTimeState });
assert.equal(unknownTime.state.workflowFailure.occurredAt, '2026-08-31T10:05:00.000Z', 'the same identity without completedAt retains the recorded time');
const newRunState = {
  ...stateWithError,
  workflowFailure: previousFailure,
  researchAgent: { ...stateWithError.researchAgent, runId: 'research-2', completedAt: null },
};
const newRun = await terminalService.advance({ ...withResearch(newRunState.researchAgent), state: newRunState });
assert.equal(newRun.state.workflowFailure.occurredAt, '2026-09-01T00:00:00.000Z', 'a new research run is never the previous execution');
assert.equal(clockCalls - clockBeforeIdentityCases, 1, 'only the new run identity consulted now()');

// Strict unhandled acquire keeps returning none; a running research still waits.
const unhandledAcquire = { ...stateWithError.researchAgent, status: 'failed', runPhase: 'acquire', acquireHandled: false, completedAt: null };
const priorDiagnostic = structuredClone(failedFailure);
const acquireResult = await terminalService.advance({ ...withResearch(unhandledAcquire), state: { ...stateWithError, researchAgent: unhandledAcquire, workflowFailure: priorDiagnostic } });
assert.equal(acquireResult.action, 'none', 'an unhandled acquire terminal state must not become needs_human');
assert.deepEqual(acquireResult.state.workflowFailure, priorDiagnostic, 'the none branch neither projects nor clears the prior diagnostic');
const runningResult = await terminalService.advance({ ...withResearch({ ...stateWithError.researchAgent, status: 'running' }), state: { ...stateWithError, researchAgent: { ...stateWithError.researchAgent, status: 'running' }, workflowFailure: null } });
assert.equal(runningResult.action, 'wait_research');
assert.equal(runningResult.state.workflowFailure, null, 'a running research is not a terminal failure');
console.log('[autopilot-strict-source-service] terminal baseline source failure projection passed');
console.log('[autopilot-strict-source-service] strict source research contract passed');

// Pure-helper boundaries that the guarded services intentionally never enter.
const pureInput = {
  state: {
    activeMissionId: 'm', baseline: { rejectedSources: [{ path: 'old', metadata: { rejected: true } }] },
    researchAgent: { missionId: 'm', runId: 'pure-1', startedAt: 'start-1', status: 'failed', runPhase: 'synthesize',
      researchDir: '/actual/research', error: { error: { code: 'REMOTE_UNAVAILABLE', message: 'service unavailable', httpStatus: 503, retryable: true, details: { remote: 'official' } } } },
  },
  mission: { id: 'm', sourcePolicy: { nested: { allow: false } }, baseline: { source: { commit: 'abc' } },
    upstream: { baselineSource: { path: 'kernel' }, reference: { revision: 'frozen' } } },
};
const pureBefore = structuredClone(pureInput);
const pureFailure = buildBaselineSourceFailure({ ...pureInput, now: () => 'time-1' });
assert.deepEqual(pureInput, pureBefore, 'projection is pure');
assert.equal(pureFailure.code, 'REMOTE_UNAVAILABLE');
assert.equal(pureFailure.message, 'service unavailable');
assert.equal(pureFailure.category, 'dependency');
assert.equal(pureFailure.status, 503);
assert.equal(pureFailure.retryable, false);
assert.equal(pureFailure.details.researchDir, '/actual/research');
const saved = structuredClone(pureFailure);
pureInput.state.researchAgent.error.error.details.remote = 'changed';
pureInput.state.baseline.rejectedSources[0].metadata.rejected = false;
pureInput.mission.sourcePolicy.nested.allow = true;
pureInput.mission.baseline.source.commit = 'changed';
pureInput.mission.upstream.baselineSource.path = 'changed';
pureInput.mission.upstream.reference.revision = 'changed';
assert.deepEqual(pureFailure, saved, 'all retained error and constraint fields are deep snapshots');
for (const [key, value] of [['runId', 'pure-2'], ['startedAt', 'start-2'], ['missionId', 'other'], ['status', 'timed_out'], ['runPhase', 'other'], ['runId', null]]) {
  const input = structuredClone(pureBefore);
  input.state.workflowFailure = saved;
  input.state.researchAgent[key] = value;
  assert.equal(buildBaselineSourceFailure({ ...input, now: () => 'time-2' }).occurredAt, 'time-2', `${key} mismatch cannot borrow a timestamp`);
}
const missionOnly = buildBaselineSourceFailure({ state: {}, mission: { researchAgent: pureBefore.state.researchAgent }, now: () => 'time-3' });
assert.equal(missionOnly.details.runId, null, 'projection follows the state record used by both services');
console.log('[baseline-source-failure] nested status, pure snapshots and complete identity boundaries passed');
