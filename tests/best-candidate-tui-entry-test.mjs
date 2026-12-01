// Actual Ink key -> Production API -> loopback route -> standalone source directory.
// Uses synthetic receipts. No model, hardware runner or external network.
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, readdir, rm, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { createServer } from 'node:http';
import { PassThrough } from 'node:stream';
import { stripVTControlCharacters } from 'node:util';
import { createCandidateValidationRoutes } from '../client-runtime/server/candidate-validation-routes.mjs';
import { assertBestCandidateExport } from '../client-runtime/best-candidate-export.mjs';
import { verifyBestCandidateDirectory } from '../tools/local-c500-tester/best-candidate-export.mjs';

const started = performance.now();
const root = await realpath(await mkdtemp(path.join(os.tmpdir(), 'best-tui-entry-')));
let server;
try {
  let fixture = process.argv[2];
  if (!fixture) {
    fixture = path.join(root, 'fixture.json');
    const generated = spawnSync(process.execPath, ['tests/best-candidate-export-test.mjs'], {
      env: { ...process.env, BEST_CANDIDATE_EXPORT_FIXTURE_OUT: fixture }, encoding: 'utf8', windowsHide: true, timeout: 15000,
    });
    assert.equal(generated.status, 0, generated.stderr || generated.stdout);
  }
  const document = JSON.parse(await readFile(fixture, 'utf8'));
  assertBestCandidateExport(document);
  const mission = { ...document.bundle.manifest.mission, status: 'paused', currentBest: document.best };
  const state = { stateVersion: 1, activeMissionId: mission.id, missions: [mission], projects: [],
    missionPaused: true, currentBest: document.best, benchmark: { status: 'idle' }, iterationStats: {},
    candidateEvaluations: [], runtimeEvents: [], auditEvents: [], agent: { status: 'completed' } };
  let noBest = false, bestReads = 0, selections = 0;
  const unexpected = () => { throw new Error('No generation or operator test is allowed in this check'); };
  const json = (response, status, dto) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(dto)); };
  const route = createCandidateValidationRoutes({ json, readJson: unexpected, workflow: {
    getBestCandidate: async id => {
      assert.equal(id, mission.id); bestReads++;
      if (noBest) throw Object.assign(new Error('没有已验收最佳候选'), { code: 'BEST_CANDIDATE_NOT_FOUND', status: 404 });
      return structuredClone(document);
    },
  } });
  let health;
  server = createServer(async (request, response) => {
    const url = new URL(request.url, 'http://127.0.0.1');
    try {
      if (request.method === 'GET' && url.pathname === '/api/health') return json(response, 200, health);
      if (request.method === 'GET' && url.pathname === '/api/state') return json(response, 200, { state });
      if (request.method === 'GET' && url.pathname === '/api/operator-tests') return json(response, 200, { tasks: [] });
      if (request.method === 'POST' && url.pathname === '/api/missions/' + mission.id + '/select') {
        selections++; return json(response, 200, { state });
      }
      if (await route({ request, response, url })) return;
      throw Object.assign(new Error('Unexpected route ' + request.method + ' ' + url.pathname), { status: 500 });
    } catch (error) { json(response, error.status || 500, { error: error.message, code: error.code }); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const port = server.address().port;
  await mkdir(path.join(root, 'runtime'));
  await writeFile(path.join(root, 'runtime', 'operator-studio.pid'), String(process.pid));
  health = { service: 'operator-studio-client-runtime', runtime: { mode: 'claude-code' },
    testBackend: { kind: 'local-c500', mock: false },
    __bridge: { runtimeContractVersion: 9, pid: process.pid, ownerPid: process.pid, port, runtimeDir: path.join(root, 'runtime') } };
  Object.assign(process.env, { LOCAL_C500_TESTER_HOME: root, LOCAL_C500_API_PORT: String(port),
    LOCAL_C500_API_URL: 'http://127.0.0.1:' + port, OPERATOR_RUNTIME_MODE: 'claude-code',
    OPERATOR_TEST_BACKEND: 'local-c500', OPERATOR_LOCAL_C500_MOCK: '0', OPERATOR_LOCAL_C500_SIMULATION: '0', OPERATOR_SIMULATION: '0' });
  for (const key of Object.keys(process.env)) if (key.startsWith('OPERATOR_EXPERIMENT_')) delete process.env[key];
  const React = (await import('react')).default;
  const { render } = await import('ink');
  const api = await import('../tools/local-c500-tester/production-api.mjs');
  const { App } = await import('../tools/local-c500-tester/app.mjs');
  const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
  const until = async (predicate, reason) => { const end = performance.now() + 4000; while (!predicate() && performance.now() < end) await pause(10); assert.ok(predicate(), reason + '\n' + stripVTControlCharacters(writesForDebug.at(-1) || '').slice(-1700)); };
  const outputs = [], writesForDebug = [];
  for (const [columns, rows] of [[110, 30], [80, 12]]) {
    const stdout = new PassThrough(), stdin = new PassThrough(), writes = [];
    Object.assign(stdout, { columns, rows, isTTY: true });
    Object.assign(stdin, { isTTY: true, setRawMode() {}, ref() {}, unref() {} });
    stdout.on('data', bytes => { writes.push(bytes.toString()); writesForDebug.push(bytes.toString()); });
    let destination;
    const app = render(React.createElement(App, { services: {
      loadTuiState: api.loadProductionState, selectMission: api.selectMission,
      exportBestCandidate: async () => { destination = await api.exportBestCandidate(); return destination; },
    } }), { stdout, stderr: stdout, stdin, exitOnCtrlC: false, patchConsole: false });
    const text = () => stripVTControlCharacters(writes.join(''));
    const send = async key => { stdin.write(key); await pause(80); };
    try {
      noBest = false;
      await until(() => text().includes('1 \u4e2a\u4efb\u52a1'), 'home loads exact Mission');
      await send('1'); await send('\r');
      await until(() => /\[B\]\s*(?:最佳)?源码/u.test(text()), 'dashboard exposes best-source action');
      await send('b');
      await until(() => !!destination, 'actual B action materializes a new directory');
      const verified = await verifyBestCandidateDirectory(destination);
      assert.equal(verified.identity.candidateId, 'A');
      assert.equal(verified.publicationGranted, false);
      assert.match(await readFile(path.join(destination, 'sources', 'run.py'), 'utf8'), /accepted original A/);
      const command = spawnSync(process.execPath, ['tools/local-c500-tester/replay-best.mjs', '--validate', destination], { encoding: 'utf8', windowsHide: true });
      assert.equal(command.status, 0, command.stderr);
      const replay = JSON.parse(command.stdout);
      assert.equal(replay.identity.manifestDigest, document.identity.manifestDigest);
      assert.equal(replay.validationOnly, true);
      await until(() => stripVTControlCharacters(writes.at(-1) || '').includes('导出位置'), 'completed export displays its saved location');
      await send('\u001b');
      await until(() => stripVTControlCharacters(writes.at(-1) || '').includes('当前步骤'), 'Esc returns from the export receipt to the original dashboard');
      const count = (await readdir(api.exportHome)).length;
      noBest = true; destination = undefined;
      await send('b');
      await until(() => text().includes('\u6ca1\u6709\u5df2\u9a8c\u6536\u6700\u4f73\u5019\u9009'), 'missing best is visible in the actual TUI');
      assert.equal(destination, undefined);
      assert.equal((await readdir(api.exportHome)).length, count, 'missing best cannot export pending or overwrite A');
      outputs.push({ columns, rows, identity: verified.identity, sourceFiles: verified.sourceFiles.length });
    } finally { const closed = app.waitUntilExit(); app.unmount(); await closed; app.cleanup(); stdin.destroy(); stdout.destroy(); }
  }
  assert.equal(bestReads, 4);
  assert.equal(selections, 2);
  console.log(JSON.stringify({ check: 'actual-best-tui-api-cli', elapsedMs: Math.round(performance.now() - started),
    viewportChecks: outputs, bestReads, modelCalls: 0, hardwareRuns: 0, externalNetworkCalls: 0 }));
} finally {
  if (server) await new Promise(resolve => server.close(resolve));
  const temp = await realpath(os.tmpdir());
  if (path.dirname(root) !== temp || !path.basename(root).startsWith('best-tui-entry-')) throw new Error('Unsafe cleanup refused');
  await rm(root, { recursive: true, force: true });
}
