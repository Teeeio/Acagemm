import assert from 'node:assert/strict';
import { createAutopilotCandidateBaselineService } from '../client-runtime/application/autopilot-candidate-baseline-service.mjs';
const service = createAutopilotCandidateBaselineService({ isManagedWorkspaceRuntimeMode: () => true, startBaseline: async ({ state }) => state, startResearch: async ({ state }) => ({ ...state, researched: true }), researchDirForMission: () => '/r', agentRuntime: { describe: async () => ({ mode: 'managed' }) }, appendRuntimeEvent: () => {}, addAuditEvent: () => {} });
const result = await service.advance({ state: { stage: 'candidate', agent: { status: 'awaiting_action' }, researchAgent: {}, activeMissionId: 'm' }, mission: { id: 'm', goal: 'g', sourcePolicy: { webResearchEnabled: true } } });
assert.equal(result.action, 'baseline_research_started');
assert.equal(result.state.researched, true);
// 缺省即关闭：没有开关时必须给显式状态，不能悄悄启动联网研究。
const disabled = await service.advance({ state: { stage: 'candidate', agent: { status: 'awaiting_action' }, researchAgent: {}, activeMissionId: 'm' }, mission: { id: 'm', goal: 'g' } });
assert.equal(disabled.action, 'needs_human');
assert.equal(disabled.state.iterationStats.loopStatusReason, 'research_disabled_source_unresolved');
assert.equal(disabled.state.researched, undefined);

// --- terminal managed-runtime research projects an actionable failure --------
let clockCalls = 0;
const terminalService = createAutopilotCandidateBaselineService({
  isManagedWorkspaceRuntimeMode: () => true,
  startBaseline: async ({ state }) => state,
  startResearch: async ({ state }) => ({ ...state, researched: true }),
  researchDirForMission: () => '/r',
  agentRuntime: { describe: async () => ({ mode: 'managed' }) },
  appendRuntimeEvent: (state, type) => { (state.runtimeEvents ||= []).push({ type }); },
  addAuditEvent: () => {},
  now: () => { clockCalls += 1; return '2026-09-01T00:00:00.000Z'; },
});
const missionFor = { id: 'm', goal: 'g', sourcePolicy: { webResearchEnabled: true } };
const rejected = [{ repository: 'upstream/old', commit: 'cafebabe' }];
const originalError = { code: 'RESEARCH_NO_SOURCE', message: 'no pinned source found', retryable: true };
const originalErrorBefore = structuredClone(originalError);
const terminalState = {
  stage: 'candidate',
  agent: { status: 'awaiting_action' },
  activeMissionId: 'm',
  baseline: { rejectedSources: rejected },
  researchAgent: {
    runId: 'research-9', missionId: 'm', startedAt: '2026-08-31T09:00:00.000Z',
    status: 'failed', runPhase: 'synthesize', completedAt: '2026-08-31T09:10:00.000Z', error: originalError,
  },
};
const failed = await terminalService.advance({ state: terminalState, mission: missionFor });
assert.equal(failed.action, 'needs_human');
const failure = failed.state.workflowFailure;
assert.equal(failure.phase, 'baseline.source');
assert.equal(failure.source, 'baseline-source');
assert.equal(failure.retryable, false);
assert.equal(failure.stopPolicy, 'needs_human');
assert.equal(failure.code, 'RESEARCH_NO_SOURCE');
assert.equal(failure.message, 'no pinned source found');
assert.equal(failure.occurredAt, '2026-08-31T09:10:00.000Z');
assert.equal(failure.details.runId, 'research-9');
assert.equal(failure.details.startedAt, '2026-08-31T09:00:00.000Z');
assert.equal(failure.details.researchStatus, 'failed');
assert.equal(failure.details.runPhase, 'synthesize');
assert.equal(failure.details.researchDir, null, 'a missing researchDir is never invented from the mission workspace helper');
assert.deepEqual(failure.details.originalError, originalError);
assert.notEqual(failure.details.originalError, originalError, 'originalError must be cloned');
assert.deepEqual(failure.details.sourceConstraints.rejectedSources, rejected);
assert.notEqual(failure.details.sourceConstraints.rejectedSources, rejected, 'constraints must be deep-cloned');
assert.equal(failure.details.sourceConstraints.baselineSource, null);
assert.deepEqual(terminalState.researchAgent.error, originalErrorBefore, 'the input error must not be mutated');
assert.equal(failed.state.iterationStats.loopStatusReason, 'baseline_source_unresolved');
assert.deepEqual(failed.state.runtimeEvents.map((event) => event.type), ['baseline.source_unresolved'], 'existing events stay unchanged');

// completed-without-source with no original error is a configuration outcome.
const completedState = { ...terminalState, researchAgent: { ...terminalState.researchAgent, status: 'completed', error: null, completedAt: null } };
const completed = await terminalService.advance({ state: completedState, mission: missionFor });
assert.equal(completed.state.workflowFailure.category, 'configuration');
assert.equal(completed.state.workflowFailure.code, 'BASELINE_SOURCE_UNRESOLVED');
assert.equal(completed.state.workflowFailure.message, 'No verifiable baseline source was resolved by research; an explicit human decision is required.');
assert.equal(completed.state.workflowFailure.retryable, false);
assert.equal(completed.state.workflowFailure.occurredAt, '2026-09-01T00:00:00.000Z');

// cancelled wins over a conflicting original category/retryable.
const cancelledState = { ...terminalState, researchAgent: { ...terminalState.researchAgent, status: 'cancelled', runPhase: 'synthesize', error: { code: 'TIMEOUT_Y', message: 'conflicting', category: 'timeout', retryable: true } } };
const cancelled = await terminalService.advance({ state: cancelledState, mission: missionFor });
assert.equal(cancelled.action, 'needs_human', 'a cancelled research reaches the terminal projection when no source was resolved');
assert.equal(cancelled.state.workflowFailure.category, 'user_cancel');
assert.equal(cancelled.state.workflowFailure.stopPolicy, 'stopped');
const timedOutState = { ...terminalState, researchAgent: { ...terminalState.researchAgent, status: 'timed_out', error: { code: 'CANCELLED_Y', message: 'conflicting', category: 'user_cancel', retryable: true } } };
const timedOut = await terminalService.advance({ state: timedOutState, mission: missionFor });
assert.equal(timedOut.state.workflowFailure.category, 'timeout');
assert.equal(timedOut.state.workflowFailure.stopPolicy, 'needs_human');
assert.equal(timedOut.state.workflowFailure.retryable, false);

// Repeat identity: the same execution keeps its original occurredAt, while an
// unknown-time or new-run identity must fall back to now().
const repeatMission = { id: 'm', goal: 'g', title: 't', sourcePolicy: null, baseline: null, upstream: null };
const record = (overrides = {}, previousFailure = null) => {
  const researchAgent = { ...terminalState.researchAgent, completedAt: null, ...overrides };
  return { state: { stage: 'candidate', agent: { status: 'awaiting_action' }, activeMissionId: 'm', baseline: { rejectedSources: [] }, workflowFailure: previousFailure, researchAgent }, mission: repeatMission };
};
let before = clockCalls;
const first = await terminalService.advance(record());
assert.equal(first.action, 'needs_human');
assert.equal(first.state.workflowFailure.occurredAt, '2026-09-01T00:00:00.000Z');
assert.equal(clockCalls - before, 1, 'a fresh unknown-time failure consults now() exactly once');
before = clockCalls;
const repeated = await terminalService.advance(record({}, structuredClone(first.state.workflowFailure)));
assert.equal(repeated.state.workflowFailure.occurredAt, '2026-09-01T00:00:00.000Z');
assert.equal(clockCalls - before, 0, 'a matching identity retains the previous occurredAt without consulting now()');
before = clockCalls;
const newRun = await terminalService.advance(record({ runId: 'research-10' }, structuredClone(first.state.workflowFailure)));
assert.equal(newRun.state.workflowFailure.occurredAt, '2026-09-01T00:00:00.000Z');
assert.equal(clockCalls - before, 1, 'a new run identity is never treated as the same execution');

// Candidate acquire, running research and disabled automatic research keep their
// existing behavior without projecting a failure.
const priorDiagnostic = structuredClone(failed.state.workflowFailure);
const acquireState = { stage: 'candidate', agent: { status: 'awaiting_action' }, activeMissionId: 'm', workflowFailure: priorDiagnostic, researchAgent: { runId: 'r', status: 'failed', runPhase: 'acquire' } };
const acquire = await terminalService.advance({ state: acquireState, mission: missionFor });
assert.equal(acquire.action, 'none', 'an unhandled acquire terminal state never projects a failure');
assert.deepEqual(acquire.state.workflowFailure, priorDiagnostic, 'the none branch neither projects nor clears the prior diagnostic');
const runningState = { ...structuredClone(terminalState), researchAgent: { ...terminalState.researchAgent, status: 'running' } };
const diagnosticBeforeRunning = structuredClone(runningState.workflowFailure);
const running = await terminalService.advance({ state: runningState, mission: missionFor });
assert.deepEqual(running.state.workflowFailure, diagnosticBeforeRunning, 'a running research leaves the retained diagnostic unchanged');
console.log('[autopilot-candidate-baseline-service] terminal baseline source failure projection passed');
console.log('[autopilot-candidate-baseline-service] baseline research contract passed');
