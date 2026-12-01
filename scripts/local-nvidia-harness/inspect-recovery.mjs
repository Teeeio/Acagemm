// Read-only recovery diagnostics. No Runtime launch/import, POST, lease or state write.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { readFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import { isCurrentLocalC500Runtime } from '../../client-runtime/local-c500-runtime-contract.mjs';

const repository = fileURLToPath(new URL('../../', import.meta.url));
const hash = bytes => createHash('sha256').update(bytes).digest('hex');
const inside = (root, file) => {
  const relative = path.relative(root, path.resolve(file));
  return relative !== '' && relative !== '..' && !relative.startsWith(`..${path.sep}`) && !path.isAbsolute(relative);
};
const readJson = async file => {
  const bytes = await readFile(file);
  if (bytes.length > 1024 * 1024) throw new Error('Diagnostic input exceeds 1 MiB.');
  return { bytes, value: JSON.parse(bytes.toString('utf8')) };
};
const errorCode = error => error.code || error.cause?.code || error.name || 'READ_FAILED';

export const validateRecoveryApiUrl = value => {
  const url = new URL(value);
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]'].includes(url.hostname)
    || url.username || url.password || url.search || url.hash || url.pathname !== '/'
    || !/^\d+$/.test(url.port) || Number(url.port) < 1 || Number(url.port) > 65535) {
    throw new Error('Only an explicit HTTP loopback origin and port are allowed.');
  }
  return url.origin;
};

export async function inspectRecoveryDecision({ decisionFile, apiUrl = null, repositoryRoot = repository, now = new Date() }) {
  const decisionPath = path.resolve(decisionFile);
  const decision = (await readJson(decisionPath)).value;
  if (decision.schemaVersion !== 'acagemm.job-loss-retirement-decision/v1' || decision.mode !== 'dry_run') {
    throw new Error('Expected the reviewed dry-run decision packet.');
  }
  const pins = decision.pinnedInputs;
  if (!pins || !inside(path.dirname(decisionPath), pins.runFile)
    || path.resolve(pins.leaseFile) !== path.join(path.resolve(repositoryRoot), '.operator-studio-local/harness-execution-lease.json')
    || !/^[a-f0-9]{64}$/.test(pins.runSha256) || !/^[a-f0-9]{64}$/.test(pins.leaseSha256)) {
    throw new Error('Read scope or reviewed input digest is invalid.');
  }
  const runInput = await readJson(pins.runFile);
  const run = runInput.value;
  const scope = decision.scope;
  const recordMatches = hash(runInput.bytes) === pins.runSha256
    && run.runId === scope.runId && run.missionId === scope.missionId
    && run.threadId === scope.threadId && run.sessionId === scope.sessionId
    && run.workspace === scope.workspace && run.process?.jobName === scope.jobName
    && run.process?.pid === scope.targetPid && run.process?.processCreatedAt === scope.targetCreatedAt;
  let lease;
  try {
    const input = await readJson(pins.leaseFile);
    lease = { present: true, unchanged: hash(input.bytes) === pins.leaseSha256,
      identityMatches: isDeepStrictEqual(input.value.identity, pins.leaseIdentity),
      originalOwnerPid: input.value.pid, acquiredAt: input.value.acquiredAt };
  } catch (error) {
    lease = { present: error.code === 'ENOENT' ? false : null, unchanged: false, identityMatches: false, error: errorCode(error) };
  }
  const runtimeDir = path.dirname(path.dirname(path.dirname(path.resolve(pins.runFile))));
  const experimentRoot = path.dirname(runtimeDir);
  let clock;
  try {
    const value = (await readJson(path.join(experimentRoot, 'execution-clock.json'))).value;
    clock = { startedAt: value.startedAt, deadlineAt: value.deadlineAt,
      identityMatches: isDeepStrictEqual(value.identity, pins.leaseIdentity),
      expired: Number.isFinite(Date.parse(value.deadlineAt)) ? Date.parse(value.deadlineAt) <= now.getTime() : null,
      originalClockRetained: true };
  } catch (error) { clock = { error: errorCode(error), expired: null }; }

  const preflightRoot = path.join(repositoryRoot, '.tmp-real-agent/supervisor-host-preflight');
  const preflights = [];
  try {
    const names = (await readdir(preflightRoot)).filter(name => /^host-\d+-\d+\.json$/.test(name))
      .sort((a, b) => Number(b.split('-')[1]) - Number(a.split('-')[1]));
    for (const name of names.slice(0, 30)) {
      const file = path.join(preflightRoot, name);
      try {
        const value = (await readJson(file)).value;
        const timestamp = Date.parse(value.observedAt);
        const pid = Number(name.match(/-(\d+)\.json$/)[1]);
        const identityValid = value.hostCallerPid === pid && Number.isFinite(timestamp)
          && timestamp <= now.getTime() && value.paidProviders === 0 && value.gpuTasks === 0 && value.retirementApplied === false;
        preflights.push({ file, observedAt: value.observedAt, hostCallerPid: value.hostCallerPid, identityValid,
          recordedReady: identityValid && value.ready === true && value.supervisionRequired === true
            && value.supervision?.outsideInheritedJobs === true && value.supervision?.checkedBeforeResume === true,
          code: value.code || null });
      } catch (error) { preflights.push({ file, identityValid: false, recordedReady: false, error: errorCode(error) }); }
    }
  } catch (error) { preflights.push({ identityValid: false, recordedReady: false, error: errorCode(error) }); }

  let api = { checked: false, reachable: null, startedByInspector: false };
  if (apiUrl) {
    const origin = validateRecoveryApiUrl(apiUrl);
    try {
      const response = await fetch(`${origin}/api/health`, { method: 'GET', redirect: 'error', signal: AbortSignal.timeout(2000) });
      const health = response.ok ? await response.json() : null;
      api = { checked: true, origin, reachable: response.ok, httpStatus: response.status, startedByInspector: false,
        identityMatches: isCurrentLocalC500Runtime(health)
          && health.__bridge?.runtimeDir && path.resolve(health.__bridge.runtimeDir) === runtimeDir
          && health.__bridge?.dataDir && path.resolve(health.__bridge.dataDir) === path.join(experimentRoot, 'data'),
        runtimePid: health?.__bridge?.pid || null };
    } catch (error) { api = { checked: true, origin, reachable: false, error: errorCode(error), startedByInspector: false }; }
  }
  return { schemaVersion: 'acagemm.recovery-inspection/v1', observedAt: now.toISOString(), mode: 'read-only',
    scope: { missionId: scope.missionId, runId: scope.runId, sessionId: scope.sessionId, experimentId: scope.experimentId },
    recordMatches, lease, clock, preflights, api,
    positiveRecordedPreflight: preflights.some(value => value.recordedReady),
    archivedPreflightIsNotCurrentCallerAdmission: true,
    executionAllowed: false, runtimeStarted: false, retirementApplied: false, newModels: 0, gpuTasks: 0,
    originalTreeExitConfirmed: false, remoteOutcomeAndCost: 'unknown',
    nextAction: preflights.some(value => value.recordedReady)
      ? 'Keep the successful ordinary host; still require fresh execution preflight and explicit retirement resolution.'
      : 'Run preflight-supervisor.mjs in an ordinary operator PowerShell outside the tool Job; require an actual ready=true receipt.',
  };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const [decisionFile, option, apiUrl, ...extra] = process.argv.slice(2);
    if (!decisionFile || extra.length || (option && (option !== '--api-url' || !apiUrl))) {
      throw new Error('Usage: inspect-recovery.mjs <reviewed-decision.json> [--api-url http://127.0.0.1:PORT]');
    }
    console.log(JSON.stringify(await inspectRecoveryDecision({ decisionFile, apiUrl: apiUrl || null }), null, 2));
  } catch (error) {
    console.error(JSON.stringify({ mode: 'read-only', code: errorCode(error), message: error.message, executionAllowed: false }));
    process.exitCode = 2;
  }
}
