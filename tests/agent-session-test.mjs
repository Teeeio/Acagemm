import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { selectIterationResume } from '../client-runtime/agent-session.mjs';

// Pure selection checks. No provider, filesystem, model or device is started.
const mission = { id: 'MIS_SESSION_A' };
const workspace = path.join(os.tmpdir(), 'operator-session-a');
const empty = { resumeThreadId: null, resumeSourceRunId: null };
const agent = (overrides = {}) => ({
  missionId: mission.id, runId: 'run-latest', threadId: 'session-a',
  runtimeKind: 'claude-code', workspace, status: 'completed',
  startedAt: '2026-10-29T09:59:00.000Z', generationCompletedAt: '2026-10-29T10:00:00.000Z', ...overrides,
});
const archived = (overrides = {}) => ({
  runId: 'run-archived', threadId: 'session-archived', runtimeKind: 'claude-code', workspace,
  roundFacts: { previous: { missionId: mission.id, runId: 'run-archived' } },
  ...overrides,
});
const select = (state, overrides = {}) => selectIterationResume({
  state: { activeMissionId: mission.id, ...state }, mission, runtimeMode: 'claude-code', workspace,
  ...overrides,
});
const rejects = (state, code, overrides) => assert.throws(() => select(state, overrides), error => error.code === code);

assert.deepEqual(select({ agent: { missionId: mission.id, status: 'idle', runId: null }, runHistory: [] }), empty);
assert.deepEqual(select({ agent: agent(), runHistory: [archived()] }), {
  resumeThreadId: 'session-a', resumeSourceRunId: 'run-latest',
}, 'the current same-Mission run takes precedence over archived sessions');
assert.deepEqual(select({ agent: { missionId: mission.id, status: 'idle' }, runHistory: [
  archived({ runId: 'run-newer', threadId: 'session-newer' }), archived(),
] }), { resumeThreadId: 'session-newer', resumeSourceRunId: 'run-newer' }, 'history is newest first');

const foreign = agent({ missionId: 'MIS_SESSION_OTHER', workspace: path.join(os.tmpdir(), 'operator-session-other') });
const foreignArchive = archived({ roundFacts: { previous: { missionId: 'MIS_SESSION_OTHER', runId: 'run-other' } } });
assert.deepEqual(select({ agent: foreign, runHistory: [foreignArchive] }), empty);
assert.deepEqual(select({ agent: foreign, runHistory: [foreignArchive, archived()] }), {
  resumeThreadId: 'session-archived', resumeSourceRunId: 'run-archived',
}, 'foreign Mission records cannot mask an owned archived session');

rejects({ agent: agent({ threadId: null }), runHistory: [archived()] }, 'AGENT_SESSION_RESUME_MISSING');
rejects({ agent: { missionId: mission.id, status: 'idle' }, runHistory: [archived({ threadId: null })] }, 'AGENT_SESSION_RESUME_MISSING');
rejects({ agent: agent({ runtimeKind: 'codex-cli' }), runHistory: [archived()] }, 'AGENT_SESSION_RESUME_CONFLICT');
rejects({ agent: agent({ workspace: path.join(workspace, 'another-workspace') }), runHistory: [archived()] }, 'AGENT_SESSION_RESUME_CONFLICT');
rejects({ agent: agent({ sessionId: 'different-session' }), runHistory: [] }, 'AGENT_SESSION_RESUME_CONFLICT');
rejects({ agent: { missionId: mission.id, status: 'idle' }, runHistory: [archived({ runtimeKind: 'codex-cli' })] }, 'AGENT_SESSION_RESUME_CONFLICT');
rejects({ agent: { missionId: mission.id, status: 'idle' }, runHistory: [archived({ workspace: path.join(workspace, 'another-workspace') })] }, 'AGENT_SESSION_RESUME_CONFLICT');
assert.deepEqual(select({ agent: { missionId: mission.id, status: 'idle' }, runHistory: [archived({ workspace: null })] }), {
  resumeThreadId: 'session-archived', resumeSourceRunId: 'run-archived',
}, 'legacy Workspace omission is checked against the original persisted provider run');
assert.deepEqual(select({ agent: agent({ threadId: null, sessionId: 'observed-session' }), runHistory: [] }), {
  resumeThreadId: 'observed-session', resumeSourceRunId: 'run-latest',
}, 'the actual observed session alias is accepted without inventing a session');

assert.deepEqual(select({ agent: agent({ status: 'failed', threadId: null, startedAt: null, generationCompletedAt: null }), runHistory: [] }), empty,
  'a first startup failure which never established a session is not a discontinuity');
rejects({ agent: agent({ status: 'failed', threadId: null, generationCompletedAt: null }), runHistory: [] }, 'AGENT_SESSION_RESUME_MISSING');
for (const notStarted of [{ resourceRelease: { source: 'not_started' } }, { primaryFailure: { providerStarted: false } }]) {
  assert.deepEqual(select({ agent: agent({ status: 'failed', threadId: null, generationCompletedAt: null, ...notStarted }), runHistory: [] }), empty);
}
assert.deepEqual(select({ agent: agent({ status: 'failed' }), runHistory: [] }), {
  resumeThreadId: 'session-a', resumeSourceRunId: 'run-latest',
}, 'a failed run with a real session must still preserve its history');
const armed = agent({ runId: null, threadId: null, resumeSourceRunId: 'run-before-arming', resumeThreadId: 'session-before-arming' });
assert.deepEqual(select({ agent: armed, runHistory: [] }), {
  resumeThreadId: 'session-before-arming', resumeSourceRunId: 'run-before-arming',
}, 'fixed-Mission arming retains the previous real session when it clears runId');
rejects({ agent: { ...armed, workspace: path.join(workspace, 'another-workspace') }, runHistory: [] }, 'AGENT_SESSION_RESUME_CONFLICT');
rejects({ agent: { ...armed, runtimeKind: 'codex-cli' }, runHistory: [] }, 'AGENT_SESSION_RESUME_CONFLICT');

assert.deepEqual(select({ agent: agent({ runtimeKind: 'codex-cli' }), runHistory: [] }, { runtimeMode: 'codex-cli' }), {
  resumeThreadId: 'session-a', resumeSourceRunId: 'run-latest',
});
for (const runtimeMode of ['reference-fixture', 'cli-file', 'opencode-server']) {
  assert.deepEqual(select({ agent: agent(), runHistory: [archived()] }, { runtimeMode }), empty);
}
assert.deepEqual(select({ agent: agent(), runHistory: [] }, {
  mission: { ...mission, experiment: { memory: { agentPolicy: 'claude-controlled-confined-fresh-session-v3' } } },
}), empty, 'the explicitly declared independent experiment retains its fresh-session contract');

const state = { agent: agent(), runHistory: [archived()] };
const before = structuredClone(state);
select(state);
assert.deepEqual(state, before, 'selecting a session does not alter retained state');

console.log('[agent-session] owned current/history selection, missing/conflicting sessions, first-start failure and explicit fresh experiment passed');
