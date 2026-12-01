import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { createAgentRuntime } from '../client-runtime/agent-runtime.mjs';

const workspace = await mkdtemp(path.join(os.tmpdir(), 'agent-timeout-recovery-'));
const execFileAsync = promisify(execFile);
await execFileAsync('git', ['init'], { cwd: workspace });
await execFileAsync('git', ['config', 'user.name', 'Timeout Test'], { cwd: workspace });
await execFileAsync('git', ['config', 'user.email', 'timeout@test.invalid'], { cwd: workspace });
await execFileAsync('git', ['commit', '--allow-empty', '-m', 'baseline'], { cwd: workspace });

const runtime = createAgentRuntime({
  mode: 'claude-code',
  claudeClient: {
    describe: async () => ({ installed: true, loggedIn: true, version: 'test' }),
    readRun: async () => ({
      runId: 'claude_TIMEOUT',
      status: 'cancelled',
      workspace,
      threadId: 'thread-timeout',
      diagnostics: { events: { thinkingTokens: 38, assistant: 5 }, cancellation: { context: { trigger: 'budget_exceeded', budgetMs: 180000, elapsedMs: 181000 } } },
      lastActivityAt: new Date().toISOString(),
    }),
    readEvents: async () => [{ type: 'thread.started', thread_id: 'thread-timeout', provider: 'claude-code' }],
    eventText: () => '',
  },
});

const state = {
  activeMissionId: 'MIS_TIMEOUT',
  missions: [{ id: 'MIS_TIMEOUT', title: 'Timeout recovery', status: 'running' }],
  stage: 'diagnosis',
  runtimeEvents: [],
  candidateEvaluations: [],
  tokenUsage: { runs: {} },
  agent: {
    status: 'completed',
    phase: 'Claude Code 单轮停滞，已收敛为无候选',
    runId: 'claude_TIMEOUT',
    runtimeKind: 'claude-code',
    startedAt: new Date(Date.now() - 301_000).toISOString(),
    eventCount: 1,
    lastEventAt: Date.now() - 301_000,
    timedOut: true,
    messages: [],
    artifacts: [],
  },
};

try {
  const autonomousState = structuredClone(state);
  autonomousState.agent.status = 'running';
  delete autonomousState.agent.timedOut;
  const autonomous = (await runtime.projectState(autonomousState)).state;
  assert.equal(autonomous.agent.primaryFailure?.code, 'AGENT_GENERATION_BUDGET_EXCEEDED', 'trusted independent deadline cancellation does not require a prior projection to mark timedOut');
  assert.equal(autonomous.agent.timedOut, true);
  assert.equal(autonomous.agent.executionStatus, 'cancelled');
  assert.equal(autonomous.agent.candidateValidation.classification, 'upstream_failure_no_candidate');
  const projection = await runtime.projectState(state);
  assert.equal(projection.state.agent.status, 'completed');
  assert.equal(projection.state.agent.timedOut, true);
  assert.equal(projection.state.stage, 'diagnosis');
  assert.equal(projection.state.candidateEvaluations.length, 0);
  assert.ok(projection.state.runtimeEvents.some((event) => event.type === 'agent.generation_interrupted' && event.payload?.recoverable === true));
  assert.equal(projection.state.agent.primaryFailure.category, 'generation_timeout');
  assert.equal(projection.state.agent.primaryFailure.code, 'AGENT_GENERATION_BUDGET_EXCEEDED');
  assert.match(projection.state.agent.primaryFailure.detail, /180s/);
  assert.match(projection.state.agent.primaryFailure.detail, /38/);
  assert.match(projection.state.agent.primaryFailure.detail, /5 条模型输出事件/);
  assert.equal(projection.state.agent.candidateValidation.classification, 'upstream_failure_no_candidate');
  assert.match(projection.state.agent.phase, /生成超时/);
  assert.ok(!projection.state.runtimeEvents.some(event => event.type === 'candidate.not_proposed'));
  assert.notEqual(projection.state.iterationStats?.loopStatus, 'running', 'runtime projection must not create an unowned running loop');
  const completedRuntime = createAgentRuntime({
    mode: 'claude-code',
    claudeClient: {
      describe: async () => ({ installed: true, loggedIn: true, version: 'test' }),
      readRun: async () => ({ runId: 'claude_DONE', status: 'completed', workspace, threadId: 'thread-done' }),
      readEvents: async () => [{ type: 'turn.completed' }], eventText: () => '',
    },
  });
  const completedState = structuredClone(state);
  completedState.agent.runId = 'claude_DONE';
  completedState.agent.primaryFailure = null;
  completedState.agent.timedOut = true;
  const done = (await completedRuntime.projectState(completedState)).state;
  assert.equal(done.agent.timedOut, undefined, 'an already completed receipt cannot time out when read later');
  assert.equal(done.agent.primaryFailure, null);
  assert.notEqual(done.agent.candidateValidation.classification, 'upstream_failure_no_candidate');
  // Re-project the same actual managed run under a different current CLI
  // descriptor. These are CPU bridge ports, not a provider/model execution.
  for (const mode of ['claude-code', 'codex-cli']) {
    const missionId = 'MIS_TOOL_VERSION', runId = 'run-tool-version-' + mode;
    let version = '2.1.296';
    let record = { runId, missionId, provider: mode, status: 'completed', workspace,
      threadId: 'thread-tool-version', completedAt: '2026-10-01T00:00:00.000Z',
      resourceRelease: { confirmed: true, status: 'confirmed' } };
    let events = [
      { type: 'item.completed', item: { id: 'known-tool', type: 'command_execution', status: 'completed', aggregated_output: 'first result' } },
      { type: 'item.completed', item: { id: 'unknown-tool', type: 'command_execution', status: 'completed' } },
      { type: 'item.completed', item: { id: 'new-terminal-tool', type: 'command_execution', status: 'completed' } },
    ];
    const makeProjectionRuntime = () => createAgentRuntime({ mode, [mode === 'claude-code' ? 'claudeClient' : 'codexClient']: {
      describe: async () => ({ installed: true, loggedIn: true, version }),
      readRun: async () => structuredClone(record), readEvents: async () => structuredClone(events),
      eventText: event => event.item?.aggregated_output || '',
    } });
    let runtime = makeProjectionRuntime();
    const seed = () => ({ activeMissionId: missionId, missions: [{ id: missionId, status: 'ready' }],
      stage: 'evidence', patchApplied: true, runtimeEvents: [], candidateEvaluations: [], tokenUsage: { runs: {} },
      agent: { missionId, runId, runtimeKind: mode, status: 'completed', phase: 'retained terminal',
        startedAt: '2026-10-01T00:00:00.000Z', messages: [], artifacts: [],
        toolCalls: [{ id: 'known-tool', version: 'v2.1.296' }, { id: 'unknown-tool', version: 'runtime' }] } });
    const retained = (await runtime.projectState(seed())).state;
    assert.equal(retained.agent.toolCalls.find(call => call.id === 'unknown-tool').version, 'runtime');
    assert.equal(retained.agent.toolCalls.find(call => call.id === 'new-terminal-tool').version, 'runtime', 'a newly observed terminal event has no historical CLI version');
    const originalAgent = structuredClone(retained.agent);
    version = '2.1.156';
    runtime = makeProjectionRuntime(); // A new Runtime reads the saved run under its own descriptor cache.
    const replayed = (await runtime.projectState(retained)).state;
    assert.deepEqual(replayed.agent, originalAgent, 'current CLI descriptor must not rewrite the old managed run');
    assert.equal(replayed.runtime.version, '2.1.156', 'current runtime metadata may still report the current descriptor');
    events[0].item.status = 'failed'; events[0].item.aggregated_output = 'new failure receipt';
    const updated = (await runtime.projectState(replayed)).state;
    assert.equal(updated.agent.toolCalls.find(call => call.id === 'known-tool').version, 'v2.1.296');
    assert.equal(updated.agent.toolCalls.find(call => call.id === 'known-tool').status, 'failed');
    assert.equal(updated.agent.toolCalls.find(call => call.id === 'known-tool').summary, 'new failure receipt');
    assert.equal(updated.agent.resourceRelease.confirmed, true, 'terminal projection continues to consume release evidence');

    // New starts replace their enclosing Agent snapshot and toolCalls array.
    // A repeated event ID in a new run cannot pull a version from old history.
    record = { ...record, runId: runId + '-next' };
    const fresh = seed(); fresh.agent.runId = record.runId; fresh.agent.toolCalls = [];
    fresh.runHistory = [{ agent: structuredClone(originalAgent) }];
    const next = (await runtime.projectState(fresh)).state;
    assert.ok(next.agent.toolCalls.every(call => call.version === 'runtime'));
    for (const identity of ['run', 'mission', 'provider', 'active-mission']) {
      record = { ...record, runId, missionId, provider: mode };
      const foreign = seed();
      if (identity === 'run') record.runId = 'foreign-run';
      if (identity === 'mission') record.missionId = 'foreign-mission';
      if (identity === 'provider') record.provider = mode === 'claude-code' ? 'codex-cli' : 'claude-code';
      if (identity === 'active-mission') foreign.activeMissionId = 'foreign-active-mission';
      const projected = (await runtime.projectState(foreign)).state;
      assert.equal(projected.agent.toolCalls.find(call => call.id === 'known-tool').version, 'runtime', identity + ' mismatch cannot borrow a historical version');
    }
    for (const terminalStatus of ['completed', 'failed', 'cancelled']) {
      record = { ...record, runId, missionId, provider: mode, status: terminalStatus };
      const withoutHistory = seed(); withoutHistory.agent.toolCalls = [];
      assert.ok((await runtime.projectState(withoutHistory)).state.agent.toolCalls.every(call => call.version === 'runtime'),
        terminalStatus + ' cannot take the replay-time CLI version');
    }
    record.status = 'completed';
    // Codex legacy records do not have a provider field. The selected provider
    // port and Agent runtimeKind still fix provider identity; explicit conflicts
    // above never inherit the version. Missing Mission identity stays unknown.
    record = { ...record, runId, missionId }; delete record.provider;
    assert.equal((await runtime.projectState(seed())).state.agent.toolCalls[0].version, 'v2.1.296');
    delete record.missionId;
    assert.equal((await runtime.projectState(seed())).state.agent.toolCalls[0].version, 'runtime');
  }
  console.log('[agent-runtime-timeout-recovery] timeout-triggered cancellation converges to a retryable terminal projection');
} finally {
  await rm(workspace, { recursive: true, force: true });
}
