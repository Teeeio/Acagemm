import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const root = await mkdtemp(path.join(os.tmpdir(), 'operator-state-store-'));
try {
  process.env.OPERATOR_STORAGE_ROOT = root;
  process.env.OPERATOR_DATA_DIR = path.join(root, 'data');
  process.env.OPERATOR_RUNTIME_DIR = path.join(root, 'runtime');
  const { createSeedState, loadState, saveState, readState } = await import('../client-runtime/state-store.mjs');

  const state = createSeedState();
  state.stage = 'candidate';
  state.patchApplied = false;
  state.agent = {
    ...(state.agent || {}),
    status: 'awaiting_action',
    phase: 'Candidate Plan 已生成',
    currentAction: null,
  };
  const missionGoal = state.missions.find((mission) => mission.id === state.activeMissionId).goal;
  state.agent.goal = '本轮诊断建议：连续两轮改善低于 3% 时停止此方向。';
  assert.ok(Array.isArray(state.candidateEvaluations) && state.candidateEvaluations.length > 0);

  await saveState(state);
  const reloaded = await loadState({ ensureWorkspace: false });
  assert.equal(reloaded.stage, 'candidate');
  assert.equal(reloaded.agent.status, 'awaiting_action');
  assert.equal(reloaded.agent.currentAction.type, 'candidate.plan');
  assert.match(reloaded.agent.currentAction.title, /测试/);
  assert.equal(
    reloaded.missions.find((mission) => mission.id === reloaded.activeMissionId).goal,
    missionGoal,
    '保存执行状态不能用 Agent 的轮次简报覆盖 Mission 目标',
  );


  const { createCommandJournal, executeCommand } = await import('../client-runtime/command-journal.mjs');
  const { statePath, writeStateSnapshot } = await import('../client-runtime/state-snapshot-storage.mjs');
  const old = { ...createSeedState(), commandJournalSeq: 75, stateVersion: 4492, workflowFailure: null, missionPaused: false };
  old.workflowRecovery = { ...old.workflowRecovery, commandRecovery: null };
  old.iterationStats = { ...old.iterationStats, loopStatus: 'running', loopStatusReason: null };
  const calls = { prepare: 0, apply: 0, recover: 0 };
  const registry = { 'start-benchmark': {
    scopeFor: () => 'mission-runtime', tracksEffects: true,
    prepare: async ({ runEffect }) => { calls.prepare++; return runEffect(async () => ({ payload: { taskId: 'queue_cpu_read_cut' } })); },
    apply: (next, payload) => { calls.apply++; next.benchmark = { ...next.benchmark, status: 'queued', testTaskId: payload.taskId }; },
    recover: async () => { calls.recover++; return { status: 'unknown' }; },
  } };
  const journal = createCommandJournal({ filePath: path.join(root, 'read-cut', 'journal.jsonl') });
  await journal.append({ schemaVersion: 2, seq: 75, commandId: 'cmd_75_fixture', idempotencyKey: 'prior', type: 'prior', status: 'applied' });
  await writeStateSnapshot(old);
  let committedSnapshot, committedJournal, cutReads = 0;
  // R4 cmd76: finish save4493/applied76/clearActive at the journal read
  // boundary. Reading an old state first must not manufacture needs_human.
  const concurrent = await readState({ commandJournal: {
    isActive: seq => journal.isActive(seq),
    entriesAfter: async cursor => {
      cutReads++;
      await executeCommand({ journal, registry, state: structuredClone(old), type: 'start-benchmark',
        body: {}, idempotencyKey: 'read-cut-76', saveState: next => writeStateSnapshot({ ...next, stateVersion: next.stateVersion + 1 }) });
      committedSnapshot = await readFile(statePath, 'utf8');
      committedJournal = await readFile(journal.filePath, 'utf8');
      return journal.entriesAfter(cursor);
    },
  }, applyRegistry: registry });
  assert.equal(concurrent.workflowFailure, null, 'completed concurrent cmd76 must not become COMMAND_PENDING_RECOVERY on GET');
  assert.equal(concurrent.workflowRecovery?.commandRecovery ?? null, null);
  assert.equal(concurrent.commandJournalSeq, 76); assert.equal(concurrent.stateVersion, 4493);
  assert.equal(concurrent.benchmark.testTaskId, 'queue_cpu_read_cut');
  assert.equal(cutReads, 1, 'one journal cut, no command retry');
  assert.equal(await readFile(statePath, 'utf8'), committedSnapshot, 'query does not save synthetic pause');
  assert.equal(await readFile(journal.filePath, 'utf8'), committedJournal, 'query does not acknowledge journal');
  const retained = { schemaVersion: 2, seq: 76, commandId: 'cmd_76_start-benchmark', effectId: 'retained-effect',
    idempotencyKey: 'retained-effect', missionId: old.activeMissionId, type: 'start-benchmark', scope: 'mission-runtime',
    body: {}, stateVersionBefore: 4492, stateVersionAfter: null, effectStarted: true,
    status: 'prepared', payload: { taskId: 'unresolved-task' }, result: null };
  const controls = [
    ['prepared orphan', {}, registry, 'COMMAND_PENDING_RECOVERY'],
    ['applied beyond cursor', { status: 'applied', stateVersionAfter: 4493 }, registry, 'COMMAND_PENDING_RECOVERY'],
    ['unknown effect', { status: 'preparing' }, { 'start-benchmark': { ...registry['start-benchmark'], recover: undefined } }, 'COMMAND_EFFECT_OUTCOME_UNKNOWN'],
    ['version mismatch', { stateVersionBefore: 4491 }, registry, 'COMMAND_RECOVERY_STATE_CHANGED'],
    ['missing owner', { missionId: 'MIS_MISSING' }, registry, 'COMMAND_RECOVERY_MISSION_MISSING'],
    ['owner mismatch', { scope: 'active-mission', missionId: 'MIS_OTHER' }, registry, 'COMMAND_RECOVERY_MISSION_MISMATCH'],
  ];
  for (const [label, fields, handlers, code] of controls) {
    await writeStateSnapshot(old); const before = await readFile(statePath, 'utf8');
    const controlJournal = createCommandJournal({ filePath: path.join(root, 'read-controls', label.replace(/\W/g, '_'), 'journal.jsonl') });
    await controlJournal.append({ ...retained, ...fields });
    const beforeJournal = await readFile(controlJournal.filePath, 'utf8');
    const result = await readState({ commandJournal: controlJournal, applyRegistry: handlers });
    assert.equal(result.workflowRecovery?.commandRecovery?.failure?.code, code, label);
    assert.equal(await readFile(statePath, 'utf8'), before, `${label}: GET must not write`);
    assert.equal(await readFile(controlJournal.filePath, 'utf8'), beforeJournal, `${label}: GET must not acknowledge/recover`);
  }
  await writeStateSnapshot(old); let activeChecks = 0;
  const live = await readState({ commandJournal: {
    entriesAfter: async cursor => [retained].filter(entry => entry.seq > cursor),
    isActive: () => ++activeChecks === 1,
  }, applyRegistry: registry });
  assert.equal(live.workflowRecovery?.commandRecovery ?? null, null);
  assert.equal(activeChecks, 1, 'capture active identity once before snapshot I/O');
  assert.deepEqual(calls, { prepare: 1, apply: 1, recover: 0 }, 'queries never call command callbacks');

  // The row read can finish after a same-process prepare failed before any
  // effect. Its unchanged state cursor cannot cover the stale preparing row.
  // Capture must retain ownership across the whole asynchronous read window.
  await writeStateSnapshot(old);
  const failingJournal = createCommandJournal({ filePath: path.join(root, 'failed-prepare-cut', 'journal.jsonl') });
  await failingJournal.append({ schemaVersion: 2, seq: 75, commandId: 'prior', idempotencyKey: 'prior', status: 'applied' });
  let releasePrepare, enterPrepare;
  const enteredPrepare = new Promise(resolve => { enterPrepare = resolve; });
  const failRegistry = { 'start-benchmark': { ...registry['start-benchmark'],
    prepare: async () => { enterPrepare(); await new Promise(resolve => { releasePrepare = resolve; }); throw new Error('controlled prepare failed before effect'); },
  } };
  const failure = executeCommand({ journal: failingJournal, registry: failRegistry, state: structuredClone(old), type: 'start-benchmark',
    body: {}, idempotencyKey: 'failing-76', saveState: next => writeStateSnapshot(next) }).then(
      () => { throw new Error('prepare failure was required'); }, error => error);
  await enteredPrepare;
  const durableEntries = failingJournal.entriesAfter;
  failingJournal.entriesAfter = async cursor => {
    const rows = await durableEntries(cursor);
    assert.equal(rows.find(entry => entry.seq === 76).status, 'preparing');
    assert.equal(rows.find(entry => entry.seq === 76).effectStarted, false);
    releasePrepare(); assert.match((await failure).message, /controlled prepare failed/);
    return rows;
  };
  const failedRead = await readState({ commandJournal: failingJournal, applyRegistry: failRegistry });
  assert.equal(failedRead.workflowRecovery?.commandRecovery ?? null, null, 'known same-process pre-effect failure cannot become a synthetic pending recovery');
  assert.equal(failedRead.commandJournalSeq, 75);
  const terminal = (await failingJournal.readAll()).find(entry => entry.seq === 76);
  assert.equal(terminal.status, 'failed'); assert.equal(terminal.failurePhase, 'prepare'); assert.equal(terminal.effectStarted, false);

  // Capture is optional only on injected legacy ports; null inputs retain the
  // prior no-journal semantics and must not consult a supplied unused port.
  const unused = { captureInspection: () => { throw new Error('unused journal queried'); } };
  assert.equal((await readState({ commandJournal: unused })).workflowFailure, null);
  assert.equal((await readState({ applyRegistry: registry })).workflowFailure, null);
  const corruptJournal = createCommandJournal({ filePath: path.join(root, 'corrupt-journal.jsonl') });
  await writeFile(corruptJournal.filePath, '{bad journal}\n');
  await assert.rejects(readState({ commandJournal: corruptJournal, applyRegistry: registry }), error => error.code === 'COMMAND_JOURNAL_CORRUPT');
  await rm(statePath);
  await assert.rejects(readState({ commandJournal: corruptJournal, applyRegistry: registry }), error => error.code === 'STATE_SNAPSHOT_UNAVAILABLE' && error.status === 503);
  await writeFile(statePath, '{bad snapshot}');
  await assert.rejects(readState({ commandJournal: corruptJournal, applyRegistry: registry }), error => error.code === 'STATE_SNAPSHOT_CORRUPT' && error.status === 503);
  await writeStateSnapshot(old);
  // A rejected read port may reject with any JavaScript value. Preserve the
  // rejection instead of turning an unknown inspection outcome into a clean read.
  for (const rejectedValue of [undefined, null, false, 0, '']) {
    let rejected = false;
    try {
      await readState({ commandJournal: { entriesAfter: async () => { throw rejectedValue; } }, applyRegistry: registry });
    } catch (error) {
      rejected = true;
      assert.equal(error, rejectedValue, 'preserve the original inspection rejection');
    }
    assert.equal(rejected, true, 'an inspection rejection must never authorize a clean snapshot');
  }

  console.log('[state-store] candidate projection; cmd76 and pre-effect failure ownership windows; orphan/unknown/version/owner/read-only/null/error controls passed');



} finally {
  await rm(root, { recursive: true, force: true });
}
