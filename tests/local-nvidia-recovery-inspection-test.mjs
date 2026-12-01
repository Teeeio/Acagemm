import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir, mkdtemp, readFile, writeFile, readdir } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import http from 'node:http';
import { inspectRecoveryDecision, validateRecoveryApiUrl } from '../scripts/local-nvidia-harness/inspect-recovery.mjs';

const digest = text => createHash('sha256').update(text).digest('hex');
async function fixture() {
  const root = await mkdtemp(path.join(process.cwd(), '.tmp-real-agent/acagemm-assessment-20261009/recovery-inspection-'));
  const evidence = path.join(root, 'evidence'), experimentRoot = path.join(evidence, 'experiment');
  const runtimeDir = path.join(experimentRoot, 'runtime');
  const runFile = path.join(runtimeDir, 'agent-bridge/claude-runs/claude_FIXTURE.json');
  const leaseFile = path.join(root, '.operator-studio-local/harness-execution-lease.json');
  const hostRoot = path.join(root, '.tmp-real-agent/supervisor-host-preflight');
  for (const dir of [path.dirname(runFile), path.dirname(leaseFile), hostRoot]) await mkdir(dir, { recursive: true });
  const identity = { experimentId: 'EXPERIMENT_FIXTURE', manifestDigest: 'f'.repeat(64) };
  const run = { runId: 'claude_FIXTURE', missionId: 'MIS_FIXTURE', threadId: 'SESSION', sessionId: 'SESSION',
    workspace: path.join(experimentRoot, 'workspace'), process: { jobName: 'Local\\FIXTURE', pid: 23, processCreatedAt: '2026-10-09T10:00:00Z' } };
  const runBytes = JSON.stringify(run), leaseBytes = JSON.stringify({ identity, pid: 22, acquiredAt: '2026-10-09T10:00:00Z' });
  await writeFile(runFile, runBytes); await writeFile(leaseFile, leaseBytes);
  await writeFile(path.join(experimentRoot, 'execution-clock.json'), JSON.stringify({ identity, startedAt: '2026-10-09T10:00:00Z', deadlineAt: '2026-10-09T10:01:00Z' }));
  const decisionFile = path.join(evidence, 'decision.json');
  const decision = { schemaVersion: 'acagemm.job-loss-retirement-decision/v1', mode: 'dry_run',
    scope: { ...run, experimentId: identity.experimentId, jobName: run.process.jobName, targetPid: 23, targetCreatedAt: run.process.processCreatedAt },
    pinnedInputs: { runFile, leaseFile, runSha256: digest(runBytes), leaseSha256: digest(leaseBytes), leaseIdentity: identity } };
  await writeFile(decisionFile, JSON.stringify(decision));
  return { root, runtimeDir, experimentRoot, runFile, leaseFile, runBytes, leaseBytes, hostRoot, decision, decisionFile,
    options: { decisionFile, repositoryRoot: root, now: new Date('2026-10-09T13:00:00Z') } };
}

test('read-only inspection preserves original bytes and unknown release while showing expired clock', async () => {
  const f = await fixture(); const before = await readdir(path.dirname(f.runFile));
  const r = await inspectRecoveryDecision(f.options);
  assert.equal(r.recordMatches, true); assert.equal(r.lease.unchanged, true); assert.equal(r.clock.expired, true);
  assert.equal(r.executionAllowed, false); assert.equal(r.retirementApplied, false); assert.equal(r.originalTreeExitConfirmed, false);
  assert.equal(r.positiveRecordedPreflight, false); assert.equal(r.api.checked, false);
  assert.equal(await readFile(f.runFile, 'utf8'), f.runBytes); assert.equal(await readFile(f.leaseFile, 'utf8'), f.leaseBytes);
  assert.deepEqual(await readdir(path.dirname(f.runFile)), before);
  await writeFile(f.runFile, f.runBytes + ' ');
  assert.equal((await inspectRecoveryDecision(f.options)).recordMatches, false);
});

test('a recorded successful CPU proof never authorizes this or a future execution caller', async () => {
  const f = await fixture(); const file = path.join(f.hostRoot, 'host-1791540000000-123.json');
  const receipt = { ready: true, observedAt: '2026-10-09T12:00:00Z', hostCallerPid: 123,
    supervisionRequired: true, supervision: { outsideInheritedJobs: true, checkedBeforeResume: true },
    paidProviders: 0, gpuTasks: 0, retirementApplied: false };
  await writeFile(file, JSON.stringify(receipt));
  const r = await inspectRecoveryDecision(f.options);
  assert.equal(r.positiveRecordedPreflight, true); assert.equal(r.executionAllowed, false);
  assert.equal(r.archivedPreflightIsNotCurrentCallerAdmission, true);
  for (const altered of [{ ...receipt, hostCallerPid: 999 }, { ...receipt, observedAt: '2026-10-10T12:00:00Z' },
    { ...receipt, supervision: { outsideInheritedJobs: true } }, { ...receipt, gpuTasks: 1 }]) {
    await writeFile(file, JSON.stringify(altered));
    assert.equal((await inspectRecoveryDecision(f.options)).positiveRecordedPreflight, false);
  }
});

test('optional API inspection only GETs health and rejects foreign Runtime identity', async () => {
  const f = await fixture(); const requests = []; let foreign = false;
  const server = http.createServer((req, res) => {
    requests.push({ method: req.method, url: req.url });
    res.setHeader('content-type', 'application/json');
    res.end(JSON.stringify({ service: 'operator-studio-client-runtime', __bridge: { runtimeContractVersion: 9,
      pid: 12, runtimeDir: foreign ? path.join(f.root, 'foreign') : f.runtimeDir, dataDir: path.join(f.experimentRoot, 'data') } }));
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const apiUrl = `http://127.0.0.1:${server.address().port}`;
    const r = await inspectRecoveryDecision({ ...f.options, apiUrl });
    assert.equal(r.api.identityMatches, true); assert.equal(r.runtimeStarted, false);
    foreign = true;
    assert.equal((await inspectRecoveryDecision({ ...f.options, apiUrl })).api.identityMatches, false);
    assert.deepEqual(requests, [{ method: 'GET', url: '/api/health' }, { method: 'GET', url: '/api/health' }]);
    assert.equal(await readFile(f.leaseFile, 'utf8'), f.leaseBytes);
  } finally { await new Promise(resolve => server.close(resolve)); }
});

test('external origins, credentials, paths and foreign read scopes are refused', async () => {
  for (const value of ['https://127.0.0.1:58225', 'http://example.com:58225', 'http://localhost:58225',
    'http://name:secret@127.0.0.1:58225', 'http://127.0.0.1:58225/api/state', 'http://127.0.0.1:58225/?q=1']) {
    assert.throws(() => validateRecoveryApiUrl(value));
  }
  const f = await fixture();
  f.decision.pinnedInputs.runFile = path.join(f.root, 'foreign.json');
  await writeFile(f.decisionFile, JSON.stringify(f.decision));
  await assert.rejects(inspectRecoveryDecision(f.options), /scope/);
});
