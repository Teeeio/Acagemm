// CPU-only lifecycle fixture: Node stands in for the collector, Python only summarizes fixtures.
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, mkdir, readFile, writeFile, readdir, access, rm } from 'node:fs/promises';
import { spawn, execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { startLeanTelemetry, validateLeanTelemetry } from '../scripts/lean-run-telemetry.mjs';
import { readLeanRunConfiguration, runLeanIteration } from '../scripts/run-lean-iteration.mjs';
import { genericMissionSpecExample } from '../tools/local-c500-tester/mission-spec.mjs';

const root = await mkdtemp(path.join(os.tmpdir(), 'acagemm-utilization-cpu-'));
const options = { kind: 'mx-smi-v1', python: process.env.ACAGEMM_TEST_PYTHON || 'F:/anaconda/python.exe',
  mxSmi: path.resolve(root, 'never-executed-mx-smi'), deviceIndex: 0, expectedBusId: '0000:10:00.0',
  periodMs: 10, queryTimeoutMs: 20, targetId: 'cpu-fixture', metricScope: 'unknown' };
const binding = { missionId: 'CPU_ONLY', condition: 'async-max-inflight-2', originalStatus: 'failed_or_unknown',
  startUtc: '1970-01-01T00:00:00Z', endUtc: '1970-01-01T00:00:02Z' };
const fixture = `
const fs = require('node:fs');
const [raw, stop, mode] = process.argv.slice(1);
const identity = { deviceIndex:0, busId:'0000:10:00.0' };
const rows = [{type:'capture',schemaVersion:'acagemm.mx-smi-telemetry/v1',periodNs:'1000000000',
  startedMonotonicNs:'0',startedWallNs:'0',targetId:'cpu-fixture',metricScope:'unknown'}];
for (let i=0; i<3; i++) rows.push({type:'sample',valid:true,identity,utilizationPercent:[20,80,0][i],
  observedMonotonicNs:String(i*1e9),queryStartMonotonicNs:String(i*1e9),queryEndMonotonicNs:String(i*1e9),
  queryStartWallNs:String(i*1e9),queryEndWallNs:String(i*1e9)});
fs.writeFileSync(raw, rows.map(x=>JSON.stringify(x)).join('\\n')+'\\n',{flag:'wx'});
if (mode === 'bad') { console.log(JSON.stringify({status:'capture_not_ready',error:'fixture_query_timeout'})); process.exitCode=1; }
else {
  console.log(JSON.stringify({status:'capture_ready',identity}));
  if (mode === 'early') process.exitCode=1;
  else { const timer=setInterval(()=>{ if(fs.existsSync(stop)) {
    fs.appendFileSync(raw,JSON.stringify({type:'capture_end',endedMonotonicNs:'2000000000'})+'\\n');
    clearInterval(timer);
  } },10); }
}
`;
let launches = 0;
const launchFixture = mode => (python, args, childOptions) => {
  launches++;
  assert.equal(python, options.python);
  assert.ok(args.includes('--require-first-valid'));
  assert.ok(args.includes('--expected-bus-id'));
  return spawn(process.execPath, ['-e', fixture, args[args.indexOf('--output') + 1], args[args.indexOf('--stop-file') + 1], mode], childOptions);
};
try {
  validateLeanTelemetry(undefined);
  validateLeanTelemetry(options);
  for (const changed of [{ ...options, expectedBusId: 'wrong' }, { ...options, periodMs: 0 },
    { ...options, metricScope: 'made-up' }, { ...options, extra: true }])
    assert.throws(() => validateLeanTelemetry(changed));
  assert.equal(launches, 0); // Configuration validation never executes a probe.
  for (const mode of ['normal', 'bad', 'early', 'stop-write-failure']) {
    const runRoot = path.join(root, mode);
    await mkdir(runRoot);
    const config = { runRoot, ownerDeadlineAt: new Date(Date.now() + 10000).toISOString(), releaseTimeoutMs: 5000, telemetry: options };
    const owner = await startLeanTelemetry(config, { spawn: launchFixture(mode === 'stop-write-failure' ? 'normal' : mode) });
    let businessStarts = 0;
    if (mode === 'bad') await assert.rejects(owner.ready, /Initial sample invalid/);
    else { await owner.ready; if (mode === 'normal') { owner.assertRunning(); businessStarts++; } }
    if (mode === 'stop-write-failure') await writeFile(path.join(runRoot, 'telemetry/stop.json'), '{}');
    const result = await owner.close(binding);
    if (mode === 'stop-write-failure') {
      assert.equal(result.collector.parentExited, true);
      assert.ok(result.collector.controlErrors.length);
      if (result.collector.signal) assert.equal(result.collector.releaseConfirmed, false);
      continue;
    }
    assert.equal(result.collector.releaseConfirmed, true);
    assert.equal(result.binding.originalStatus, 'failed_or_unknown');
    assert.match(result.rawSha256, /^[a-f0-9]{64}$/);
    const saved = JSON.parse(await readFile(path.join(runRoot, 'telemetry/summary.json'), 'utf8'));
    assert.deepEqual(saved, result);
    if (mode === 'normal') {
      assert.equal(businessStarts, 1);
      assert.equal(result.collector.exitCode, 0);
      assert.equal(result.summary.wholeWindowMeanPercent, 50);
      assert.equal(result.summary.captureEndPresent, true);
      assert.equal(result.summary.coverageQualificationPassed, true);
    } else {
      assert.equal(businessStarts, 0);
      assert.equal(result.collector.exitCode, 1);
      assert.equal(result.summary.captureEndPresent, false);
      assert.throws(() => owner.assertRunning(), /exited/);
    }
  }
  const runRoot = path.join(root, 'missing-executable');
  await mkdir(runRoot);
  const owner = await startLeanTelemetry({ runRoot, ownerDeadlineAt: new Date(Date.now()+10000).toISOString(),
    releaseTimeoutMs: 1000, telemetry: { ...options, python: path.join(root, 'absent-python') } });
  await assert.rejects(owner.ready, /could not start/);
  assert.equal((await owner.close({ ...binding, startUtc: null })).collector.releaseConfirmed, true);
  // The actual CLI check path does not spawn even when the executable is absent.
  const specPath = path.join(root, 'spec.json'), configPath = path.join(root, 'config.json');
  const config = { schemaVersion: 'acagemm.lean-iteration-run/v1', missionSpecPath: specPath,
    runRoot: path.join(root, 'harness-attempt'), ownerDeadlineAt: new Date(Date.now()+30000).toISOString(),
    pollIntervalMs: 10, requestTimeoutMs: 1000, releaseTimeoutMs: 1000,
    telemetry: { ...options, python: path.join(root, 'absent-python') } };
  await writeFile(specPath, JSON.stringify({ ...genericMissionSpecExample, repository: root, projectRoot: root,
    missionBudgetMs: 10000, iterationPolicy: { kind: 'agent-directed-v1', scheduling: 'async', maxInFlight: 2 },
    testScenario: { fixedRounds: 2 } }));
  await writeFile(configPath, JSON.stringify(config));
  const prepared = await readLeanRunConfiguration(configPath);
  assert.match(prepared.harnessSha256, /^[a-f0-9]{64}$/);
  const check = await promisify(execFile)(process.execPath, ['scripts/run-lean-iteration.mjs', '--check-config', configPath], { windowsHide: true });
  assert.equal(JSON.parse(check.stdout).effectsStarted, false);
  await assert.rejects(access(config.runRoot));
  const environment = { LOCAL_C500_TESTER_HOME: path.join(root, 'never-started-runtime'), LOCAL_C500_API_PORT: '54321',
    OPERATOR_RUNTIME_MODE: 'cpu-fixture-never-reached', OPERATOR_TEST_BACKEND: 'cpu-fixture-never-reached',
    OPERATOR_AUTO_TICK: '1', OPERATOR_RUNTIME_CONNECTION_MODE: 'owned', NO_AUTO_LOOP: '0' };
  const previous = Object.fromEntries(Object.keys(environment).map(key => [key, process.env[key]]));
  Object.assign(process.env, environment);
  try {
    const failed = await runLeanIteration(configPath);
    assert.equal(failed.failure.phase, 'telemetry');
    assert.equal(failed.exitCode, 1);
    assert.equal(failed.missionId, null);
    assert.equal(failed.runtimeStopped, false);
    assert.equal(failed.businessStatus, 'failed_or_unknown');
    assert.deepEqual(failed.businessFailure, failed.failure);
    const files = await readdir(config.runRoot);
    assert.ok(!files.includes('runtime-ready.json') && !files.includes('create-intent.json'));
    assert.equal(failed.ownerDeadlineAt, config.ownerDeadlineAt);
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
  }
  console.log('lean telemetry CPU: config has no probes; ready/stop/original exit/SHA/summary, failed and early capture, absent executable passed');
} finally {
  assert.ok(path.resolve(root).startsWith(path.resolve(os.tmpdir()) + path.sep));
  await rm(root, { recursive: true, force: true });
}
