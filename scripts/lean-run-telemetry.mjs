// Optional observation owned by the existing lean harness; never admits or grades a test.
import path from 'node:path';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';

const script = fileURLToPath(new URL('./metax-utilization.py', import.meta.url));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const fault = message => Object.assign(new Error(message), { code: 'TELEMETRY_UNCONFIRMED' });

export function validateLeanTelemetry(value) {
  if (value === undefined) return;
  const keys = ['kind', 'python', 'mxSmi', 'deviceIndex', 'expectedBusId', 'periodMs', 'queryTimeoutMs', 'targetId', 'metricScope'];
  if (!value || Array.isArray(value) || Object.keys(value).some(key => !keys.includes(key))
    || value.kind !== 'mx-smi-v1' || !path.isAbsolute(value.python || '') || !path.isAbsolute(value.mxSmi || '')
    || !Number.isSafeInteger(value.deviceIndex) || value.deviceIndex < 0
    || !/^[\da-f]{4}:[\da-f]{2}:[\da-f]{2}\.\d$/i.test(value.expectedBusId || '')
    || !['periodMs', 'queryTimeoutMs'].every(key => Number.isSafeInteger(value[key]) && value[key] > 0)
    || typeof value.targetId !== 'string' || !value.targetId.trim()
    || !['physical-board', 'partition', 'unknown'].includes(value.metricScope))
    throw fault('Telemetry requires explicit executables, device identity, positive bounds, target and metric scope.');
}

// Returning ownership before awaiting ready ensures failed starts also reach close().
export async function startLeanTelemetry(config, ports = {}) {
  const options = config.telemetry, root = path.join(config.runRoot, 'telemetry');
  await mkdir(root);
  const save = (name, value) => writeFile(path.join(root, name), JSON.stringify(value, null, 2) + '\n', { flag: 'wx' });
  const raw = path.join(root, 'raw.jsonl'), stop = path.join(root, 'stop.json');
  const duration = (Date.parse(config.ownerDeadlineAt) + config.releaseTimeoutMs - Date.now()) / 1000;
  if (duration <= 0) throw fault('Original telemetry owner bound expired before launch.');
  const args = [script, 'sample', '--output', raw, '--stop-file', stop, '--duration', String(duration),
    '--period', String(options.periodMs / 1000), '--query-timeout', String(options.queryTimeoutMs / 1000),
    '--mx-smi', options.mxSmi, '--device', String(options.deviceIndex), '--expected-bus-id', options.expectedBusId,
    '--target-id', options.targetId, '--metric-scope', options.metricScope, '--require-first-valid'];
  const scriptSha256 = sha256(await readFile(script));
  const child = (ports.spawn || spawn)(options.python, args, { stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true });
  const startedAt = new Date().toISOString();
  let stdout = '', stderr = '', firstLine = false, closed = false, readyResolve, readyReject;
  const controlErrors = [];
  let readySettled = false;
  const settleReady = (error, value) => {
    if (readySettled) return;
    readySettled = true;
    clearTimeout(readyTimer);
    if (error) readyReject(error); else readyResolve(value);
  };
  const ready = new Promise((resolve, reject) => { readyResolve = resolve; readyReject = reject; });
  const readyTimer = setTimeout(() => settleReady(fault('No valid initial sample before the bounded readiness deadline.')),
    options.queryTimeoutMs + options.periodMs + 5000);
  child.stdout.on('data', bytes => {
    stdout += bytes.toString();
    if (!firstLine && stdout.includes('\n')) {
      firstLine = true;
      let value;
      try { value = JSON.parse(stdout.slice(0, stdout.indexOf('\n'))); }
      catch { settleReady(fault('Collector readiness receipt is invalid.')); return; }
      if (value.status !== 'capture_ready') settleReady(fault(`Initial sample invalid: ${value.error || value.status}`));
      else settleReady(null, value);
    }
  });
  child.stderr.on('data', bytes => { stderr += bytes.toString(); });
  const exit = new Promise(resolve => {
    child.on('error', error => {
      controlErrors.push(error.message);
      settleReady(fault(`Collector could not start: ${error.message}`));
      if (!child.pid) {
        closed = true;
        resolve({ pid: null, exitCode: null, signal: null, error: error.message, parentExited: true, releaseConfirmed: true });
      }
    });
    child.once('close', (exitCode, signal) => {
      closed = true;
      settleReady(fault('Collector exited before initial readiness.'));
      resolve({ pid: child.pid || null, exitCode, signal, error: null, parentExited: true, releaseConfirmed: signal === null });
    });
  });
  const waitExit = async () => {
    let timer;
    const result = await Promise.race([exit, new Promise(resolve => {
      timer = setTimeout(() => resolve(null), options.queryTimeoutMs + options.periodMs + 5000);
    })]);
    clearTimeout(timer);
    return result;
  };
  const terminateOwned = () => {
    // Use the original child handle, never rediscover or signal a numeric PID.
    try { child.kill('SIGTERM'); } catch (error) { controlErrors.push(error.message); }
  };
  return { ready, assertRunning() { if (closed) throw fault('Collector exited before business launch.'); }, async close(binding) {
    if (!closed) {
      try { await writeFile(stop, JSON.stringify({ requestedAt: new Date().toISOString() }) + '\n', { flag: 'wx' }); }
      catch (error) { controlErrors.push(error.message); terminateOwned(); }
    }
    let collector = await waitExit();
    if (!collector && !closed) { terminateOwned(); collector = await waitExit(); }
    collector ||= { pid: child.pid || null, exitCode: null, signal: null, error: 'collector_release_unconfirmed',
      parentExited: false, releaseConfirmed: false };
    const originalCollector = { ...collector, startedAt, observedAt: new Date().toISOString(),
      scriptSha256, durationLimitSeconds: duration, controlErrors };
    await save('collector.json', originalCollector);
    await writeFile(path.join(root, 'stdout.log'), stdout, { flag: 'wx' });
    await writeFile(path.join(root, 'stderr.log'), stderr, { flag: 'wx' });
    let summary = null, rawSha256 = null, summaryError = null;
    if (collector.releaseConfirmed) {
      try {
        rawSha256 = sha256(await readFile(raw));
        if (binding.startUtc && binding.endUtc) {
          const result = await (ports.execFile || promisify(execFile))(options.python, [script, 'summarize', '--input', raw,
            '--start-utc', binding.startUtc, '--end-utc', binding.endUtc],
          { timeout: 30000, maxBuffer: 8 * 1024 * 1024, windowsHide: true });
          summary = JSON.parse(result.stdout);
        } else summaryError = 'original_mission_window_unavailable';
      } catch (error) { summaryError = error.message; }
    } else summaryError = 'collector_release_unconfirmed';
    const receipt = { schemaVersion: 'acagemm.lean-run-utilization/v1', binding: {
      ...binding, targetId: options.targetId, metricScope: options.metricScope },
    collector: originalCollector, rawSha256, summary, summaryError,
    partitionAttributionQualified: false, publishable: false };
    await save('summary.json', receipt);
    return receipt;
  } };
}
