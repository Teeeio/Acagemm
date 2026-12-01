const fresh = () => ({ resumeThreadId: null, resumeSourceRunId: null });
const reject = (code, message) => { throw Object.assign(new Error(message), { code, status: 409, retryable: false }); };

// Select before resetting the previous run. Session history is conversational
// context only; every continuation still receives a new run and frozen facts.
export function selectIterationResume({ state, mission, runtimeMode, workspace }) {
  if (!['claude-code', 'codex-cli'].includes(runtimeMode)
    || mission.experiment?.memory?.agentPolicy === 'claude-controlled-confined-fresh-session-v3') return fresh();
  const belongs = row => row?.missionId === mission.id || row?.roundFacts?.previous?.missionId === mission.id;
  const current = belongs(state.agent) && (state.agent.runId || state.agent.resumeSourceRunId) ? state.agent : null;
  const history = (state.runHistory || []).filter(belongs);
  const previous = current || history.find(row => row.runId);
  if (!previous) return fresh();
  const sourceRunId = previous.runId || previous.resumeSourceRunId;
  const sessionId = previous.threadId || previous.sessionId || previous.resumeThreadId;
  const neverStarted = previous.status === 'failed' && previous.startedAt === null
    || previous.resourceRelease?.source === 'not_started' || previous.primaryFailure?.providerStarted === false;
  if (!sessionId && neverStarted && !history.some(row => row.threadId || row.sessionId)) return fresh();
  if (!sessionId) reject('AGENT_SESSION_RESUME_MISSING', '上一轮未记录可恢复的会话，已暂停；不会自动新开对话。');
  // Legacy state snapshots omitted Workspace; the provider still verifies the
  // source run's persisted Workspace before resuming that exact session.
  if (previous.runtimeKind !== runtimeMode || previous.workspace != null && previous.workspace !== workspace
    || previous.threadId && previous.sessionId && previous.threadId !== previous.sessionId) {
    reject('AGENT_SESSION_RESUME_CONFLICT', '原会话的运行时、工作区或会话身份不一致，已暂停续接。');
  }
  return { resumeThreadId: sessionId, resumeSourceRunId: sourceRunId };
}
