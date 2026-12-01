// One owned Production Runtime, one saved Mission, one explicit Run request.
// Generation, testing, feedback and fixed-round completion remain product-owned.
import path from 'node:path';
import { readFile, writeFile, appendFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import { normalizeGenericMissionSpecification } from '../tools/local-c500-tester/mission-spec.mjs';
import { isExecutionReleased, pendingMissionResources, resourceReleaseBarrier } from '../client-runtime/cancellation-contract.mjs';
import { validateLeanTelemetry, startLeanTelemetry } from './lean-run-telemetry.mjs';

const fail = (code, message) => Object.assign(new Error(message), { code });
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const sleep = ms => new Promise(resolve => setTimeout(resolve, ms));
const errorRecord = error => ({ code: error.code || 'LEAN_RUN_FAILED', message: error.message, status: error.status || null });

export async function readLeanRunConfiguration(filename, now = Date.now()) {
  if (!path.isAbsolute(filename)) throw fail('CONFIG_PATH_REQUIRED', 'Configuration path must be absolute.');
  const bytes = await readFile(filename), config = JSON.parse(bytes);
  const keys = ['schemaVersion', 'missionSpecPath', 'runRoot', 'ownerDeadlineAt', 'pollIntervalMs', 'requestTimeoutMs', 'releaseTimeoutMs', 'telemetry'];
  if (!config || typeof config !== 'object' || Array.isArray(config) || Object.keys(config).some(key => !keys.includes(key))
    || config.schemaVersion !== 'acagemm.lean-iteration-run/v1'
    || !path.isAbsolute(config.missionSpecPath || '') || !path.isAbsolute(config.runRoot || '')
    || !Number.isFinite(Date.parse(config.ownerDeadlineAt)) || Date.parse(config.ownerDeadlineAt) <= now
    || !['pollIntervalMs', 'requestTimeoutMs', 'releaseTimeoutMs'].every(key => Number.isSafeInteger(config[key]) && config[key] > 0)
    || config.pollIntervalMs > config.releaseTimeoutMs)
    throw fail('CONFIG_INVALID', 'Explicit absolute paths, future owner deadline and positive polling/request/release bounds are required.');
  validateLeanTelemetry(config.telemetry);
  const specBytes = await readFile(config.missionSpecPath);
  const spec = normalizeGenericMissionSpecification({ ...JSON.parse(specBytes), start: false });
  if (spec.iterationPolicy?.kind !== 'agent-directed-v1' || !spec.missionBudgetMs)
    throw fail('LEAN_SPEC_REQUIRED', 'The specification must declare agent-directed iteration, fixedRounds and a finite Mission budget.');
  return { config, spec, configSha256: sha256(bytes), specSha256: sha256(specBytes),
    harnessSha256: sha256(await readFile(fileURLToPath(import.meta.url))) };
}

// Read-only evidence assessment, stricter than terminal labels alone.
export function inspectLeanRun(snapshot, missionId, generationLimit) {
  const mission = snapshot.state.missions?.find(item => item.id === missionId);
  const view = snapshot.state.activeMissionId === missionId ? snapshot.state : mission;
  if (!mission || !view) throw fail('MISSION_IDENTITY_LOST', 'The original Mission is absent from the returned state.');
  const stats = view.iterationStats || {}, starts = stats.generationStartRunIds || [];
  const records = stats.candidateRuns || [];
  const tasks = snapshot.tasks.filter(task => (task.payload?.missionId || task.missionId) === missionId);
  const agents = [view.agent, view.researchAgent, view.baseline?.materializer,
    ...(view.runHistory || []).map(run => run.agent), ...records.map(run => run.originalAgent)].filter(Boolean);
  const generationsReleased = starts.every(id => agents.some(agent => agent.runId === id
    && agent.resourceRelease?.confirmed === true && isExecutionReleased(agent)));
  const resourcesReleased = generationsReleased && !pendingMissionResources(view).length && !resourceReleaseBarrier(view)
    && agents.filter(agent => agent.runId).every(agent => agent.resourceRelease?.confirmed === true && isExecutionReleased(agent))
    && tasks.every(task => task.resourceRelease?.confirmed === true && isExecutionReleased(task));
  const feedbacksReleased = records.every(run => run.pendingFeedback
    && (run.benchmark?.resourceRelease?.confirmed === true
      || run.pendingTest?.preparationDiagnostic?.resourceRelease?.confirmed === true
      || run.pendingFeedback.reason === 'candidate_round_expired' && run.pendingFeedback.resourceRelease?.confirmed === true));
  const completed = stats.loopStatus === 'completed' && stats.loopStatusReason === 'generation_limit_reached'
    && mission.status === 'completed' && view.missionPaused === true && starts.length === generationLimit
    && new Set(starts).size === starts.length && resourcesReleased && feedbacksReleased;
  const blocked = starts.length > generationLimit || ['failed', 'stopped', 'needs_human'].includes(stats.loopStatus)
    || ['failed', 'stopped'].includes(mission.status) || view.workflowRecovery?.commandRecovery?.status === 'blocked';
  return { missionId, completed, blocked, resourcesReleased, feedbacksReleased, generationStarts: starts,
    missionStatus: mission.status, missionPaused: view.missionPaused, loopStatus: stats.loopStatus,
    loopStatusReason: stats.loopStatusReason, missionBudgetStartedAt: view.missionBudgetStartedAt,
    agent: { runId: view.agent?.runId, status: view.agent?.status, error: view.agent?.error, resourceRelease: view.agent?.resourceRelease },
    candidates: records.map(run => ({ sourceRunId: run.sourceRunId, manifestDigest: run.manifestDigest,
      status: run.status, taskId: run.benchmark?.testTaskId, testStatus: run.benchmark?.status,
      feedbackStatus: run.pendingFeedback?.status, feedbackReason: run.pendingFeedback?.reason,
      error: run.benchmark?.error || run.pendingTest?.error, resourceRelease: run.benchmark?.resourceRelease })),
    tasks: tasks.map(task => ({ id: task.id, status: task.status, remoteTaskId: task.remoteTaskId,
      error: task.error, resourceRelease: task.resourceRelease })),
    currentBest: { candidateId: view.currentBest?.candidateId, candidateDigest: view.currentBest?.candidateDigest,
      value: view.currentBest?.value, evidenceRunId: view.currentBest?.evidenceRunId },
    workflowRecovery: view.workflowRecovery?.commandRecovery || null };
}

export async function runLeanIteration(filename) {
  const prepared = await readLeanRunConfiguration(filename), { config, spec } = prepared;
  for (const name of ['LOCAL_C500_TESTER_HOME', 'LOCAL_C500_API_PORT', 'OPERATOR_RUNTIME_MODE', 'OPERATOR_TEST_BACKEND'])
    if (!process.env[name]) throw fail('EXPLICIT_RUNTIME_ENV_REQUIRED', `${name} must be explicitly supplied by the owner.`);
  if (!path.isAbsolute(process.env.LOCAL_C500_TESTER_HOME) || process.env.OPERATOR_RUNTIME_CONNECTION_MODE === 'attach-only'
    || process.env.OPERATOR_AUTO_TICK !== '1' || process.env.NO_AUTO_LOOP === '1')
    throw fail('OWNED_AUTOMATIC_RUNTIME_REQUIRED', 'Use an explicit owned Runtime home with product auto-tick enabled.');
  await mkdir(config.runRoot); // Exclusive attempt claim: never resume by rerunning this script.
  const save = (name, value) => writeFile(path.join(config.runRoot, name), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  const event = (kind, value) => appendFile(path.join(config.runRoot, 'events.jsonl'), JSON.stringify({ at: new Date().toISOString(), kind, ...value }) + '\n');
  await save('input.json', prepared); // Never records process.env, relay sessions or credentials.
  let client, telemetry;
  const ownerDeadline = Date.parse(config.ownerDeadlineAt), pendingEffects = new Set();
  let runtime, missionId = null, initialIds = [], latest = null, assessment = null, lastObservation = null;
  let failure = null, runtimeStopped = false, interrupted = null, phase = 'runtime';
  const onSignal = signal => { interrupted = signal; };
  const signals = ['SIGINT', 'SIGTERM', 'SIGHUP'].map(signal => [signal, () => onSignal(signal)]);
  for (const [signal, handler] of signals) process.on(signal, handler);
  const bounded = async (operation, deadline, effect = false) => {
    const remaining = Math.min(config.requestTimeoutMs, deadline - Date.now());
    if (remaining <= 0) throw fail('OWNER_DEADLINE', 'The original owner deadline has been reached.');
    const promise = Promise.resolve().then(operation);
    if (effect) { pendingEffects.add(promise); promise.then(() => pendingEffects.delete(promise), () => pendingEffects.delete(promise)); }
    let timer;
    try { return await Promise.race([promise, new Promise((_, reject) => { timer = setTimeout(() => reject(fail('HTTP_OUTCOME_UNKNOWN', 'Request exceeded its wait bound; do not resubmit.')), remaining); })]); }
    finally { clearTimeout(timer); }
  };
  const observe = async deadline => {
    const [{ state }, { tasks }, health] = await bounded(() => Promise.all([
      client.api.get('/api/state'), client.api.get('/api/operator-tests'), client.api.get('/api/health'),
    ]), deadline);
    if (health.__bridge?.pid !== runtime.__bridge.pid || health.__bridge?.ownerPid !== process.pid
      || health.__bridge?.startedAt !== runtime.__bridge.startedAt || !Array.isArray(tasks))
      throw fail('RUNTIME_IDENTITY_CHANGED', 'Observation does not belong to the original owned Runtime.');
    latest = { state, tasks, health };
    if (missionId) {
      assessment = inspectLeanRun(latest, missionId, spec.testScenario.fixedRounds);
      const signature = JSON.stringify(assessment);
      if (signature !== lastObservation) { await event('observation', assessment); lastObservation = signature; }
    }
    return latest;
  };
  const mutate = async (name, body, action) => {
    if (interrupted) throw fail('OWNER_INTERRUPTED', interrupted);
    await save(`${name}-intent.json`, { at: new Date().toISOString(), missionId, body });
    const receipt = await bounded(action, ownerDeadline, true);
    await save(`${name}-receipt.json`, receipt);
    return receipt;
  };
  try {
    if (config.telemetry) {
      phase = 'telemetry';
      telemetry = await startLeanTelemetry(config);
      await save('telemetry-ready.json', await telemetry.ready);
      telemetry.assertRunning();
      if (interrupted) throw fail('OWNER_INTERRUPTED', interrupted);
    }
    phase = 'runtime';
    client = await import('../tools/local-c500-tester/production-api.mjs');
    runtime = await bounded(() => client.ensureProductionRuntime({ existingRuntimePolicy: 'cancel' }), ownerDeadline, true);
    if (runtime.__bridge?.ownerPid !== process.pid) throw fail('RUNTIME_OWNER_MISMATCH', 'This process must own the Runtime.');
    await save('runtime-ready.json', runtime);
    await observe(ownerDeadline);
    initialIds = (latest.state.missions || []).map(mission => mission.id);
    await save('initial-state.json', latest);
    if (pendingMissionResources(latest.state).length || resourceReleaseBarrier(latest.state)
      || latest.tasks.some(task => task.resourceRelease?.confirmed !== true || !isExecutionReleased(task)))
      throw fail('EXISTING_RESOURCES_PENDING', 'Existing resources must be independently released before this new Mission.');
    phase = 'create';
    const saved = await mutate('create', spec, () => client.importMissionSpecification(spec, { preservePausedMission: true }));
    missionId = saved.missionId;
    if (!missionId || initialIds.includes(missionId) || saved.runId || saved.started)
      throw fail('SAVED_MISSION_IDENTITY_INVALID', 'Creation did not return a new paused Mission.');
    await observe(ownerDeadline);
    const mission = latest.state.missions.find(item => item.id === missionId);
    if (latest.state.activeMissionId !== missionId || !assessment.missionPaused || assessment.generationStarts.length
      || mission.iterationPolicy?.kind !== 'agent-directed-v1' || mission.testScenario?.fixedRounds !== spec.testScenario.fixedRounds)
      throw fail('SAVED_MISSION_CONFLICT', 'Read-back differs from the new paused fixed-generation Mission.');
    // The product admits the paused draft and freezes its semantics in this single launch.
    phase = 'launch';
    telemetry?.assertRunning();
    await mutate('launch', { goal: spec.goal, startDraft: true }, () => client.api.post(`/api/missions/${encodeURIComponent(missionId)}/runs`, { goal: spec.goal, startDraft: true }));
    phase = 'observe';
    for (;;) {
      if (interrupted) throw fail('OWNER_INTERRUPTED', interrupted);
      await observe(ownerDeadline);
      if (assessment.completed) break;
      if (assessment.blocked) throw fail('MISSION_NEEDS_ATTENTION', assessment.loopStatusReason || assessment.missionStatus);
      await sleep(Math.min(config.pollIntervalMs, Math.max(0, ownerDeadline - Date.now())));
    }
  } catch (error) {
    failure = { phase, ...errorRecord(error) };
    await event('failure', failure);
  } finally {
    const releaseDeadline = Date.now() + config.releaseTimeoutMs;
    if (runtime?.__bridge?.ownerPid === process.pid) {
      try {
        // A missing create/launch response is inspected, never sent a second time.
        await observe(releaseDeadline);
        if (!missionId && phase === 'create') {
          const created = latest.state.missions.filter(item => !initialIds.includes(item.id)
            && item.title === spec.title && item.goal === spec.goal);
          if (created.length === 1) { missionId = created[0].id; assessment = inspectLeanRun(latest, missionId, spec.testScenario.fixedRounds); }
          await save('unknown-create-observation.json', latest);
        }
        if (failure && missionId) {
          await save('stop-intent.json', { at: new Date().toISOString(), missionId, reason: failure });
          try {
            const stopped = await bounded(() => client.api.post(`/api/missions/${encodeURIComponent(missionId)}/stop`, {}), releaseDeadline, true);
            await save('stop-receipt.json', stopped);
          } catch (error) { await save('stop-unknown.json', errorRecord(error)); }
        }
        do {
          await observe(releaseDeadline);
          const released = missionId ? assessment.resourcesReleased : !pendingMissionResources(latest.state).length
            && !resourceReleaseBarrier(latest.state) && latest.tasks.every(task => task.resourceRelease?.confirmed === true && isExecutionReleased(task));
          const queueReleased = latest.tasks.every(task => task.resourceRelease?.confirmed === true && isExecutionReleased(task));
          if (released && queueReleased && !pendingMissionResources(latest.state).length
            && !resourceReleaseBarrier(latest.state) && pendingEffects.size === 0) {
            await save('final-state.json', latest);
            runtimeStopped = await bounded(() => client.stopProductionRuntime(), releaseDeadline);
            break;
          }
          await sleep(Math.min(config.pollIntervalMs, Math.max(0, releaseDeadline - Date.now())));
        } while (Date.now() < releaseDeadline);
        if (!runtimeStopped) throw fail('RELEASE_OR_SHUTDOWN_UNCONFIRMED', 'Original release or owned Runtime shutdown remains unconfirmed.');
      } catch (error) {
        await save('closure-error.json', errorRecord(error));
        failure ||= { phase: 'closure', ...errorRecord(error) };
        if (latest) await save('last-observation.json', latest);
      }
    }
  }
  const result = { endedAt: new Date().toISOString(), missionId, failure, runtimeStopped,
    ownerDeadlineAt: config.ownerDeadlineAt, assessment, goalAchieved: null,
    status: !failure && assessment?.completed && runtimeStopped ? 'scope_completed' : 'failed_or_unknown',
    limitation: 'Fixed-generation scope completion is not correctness, performance benefit or publication qualification.' };
  if (telemetry) { result.businessStatus = result.status; result.businessFailure = result.failure; }
  if (telemetry) {
    try {
      const receipt = await telemetry.close({ missionId, originalStatus: result.status,
        condition: `${spec.iterationPolicy.scheduling}-max-inflight-${spec.iterationPolicy.maxInFlight}`,
        startUtc: assessment?.missionBudgetStartedAt || null, endUtc: result.endedAt });
      result.telemetry = { path: 'telemetry/summary.json', releaseConfirmed: receipt.collector.releaseConfirmed,
        coverageQualified: receipt.collector.exitCode === 0 && receipt.summary?.captureEndPresent === true
          && receipt.summary?.coverageQualificationPassed === true };
      if (!receipt.collector.releaseConfirmed) {
        result.failure ||= { phase: 'telemetry_closure', code: 'TELEMETRY_UNCONFIRMED', message: receipt.summaryError };
        result.status = 'failed_or_unknown';
      }
    } catch (error) {
      await save('telemetry-closure-error.json', errorRecord(error));
      result.failure ||= { phase: 'telemetry_closure', ...errorRecord(error) };
      result.status = 'failed_or_unknown';
    }
  }
  for (const [signal, handler] of signals) process.removeListener(signal, handler);
  await save('result.json', result);
  return { ...result, exitCode: result.status === 'scope_completed' ? 0 : 1 };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2), checkOnly = args[0] === '--check-config';
  if (args.length !== (checkOnly ? 2 : 1)) throw new Error('Usage: node scripts/run-lean-iteration.mjs [--check-config] <absolute-config.json>');
  const result = checkOnly ? await readLeanRunConfiguration(args[1]) : await runLeanIteration(args[0]);
  const output = checkOnly ? { status: 'configuration_valid', configSha256: result.configSha256,
    specSha256: result.specSha256, harnessSha256: result.harnessSha256,
    generationLimit: result.spec.testScenario.fixedRounds, effectsStarted: false }
    : { status: result.status, missionId: result.missionId, runtimeStopped: result.runtimeStopped, exitCode: result.exitCode };
  await new Promise(resolve => process.stdout.write(JSON.stringify(output) + '\n', resolve));
  // An unresponsive HTTP request must not extend this finite owner indefinitely.
  // Failure closure remains unknown; owner exit is never a device-release proof.
  if (!checkOnly) process.exit(result.exitCode);
}
