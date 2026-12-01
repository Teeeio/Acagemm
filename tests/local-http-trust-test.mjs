// Integration/robustness: real isolated Runtime HTTP boundary, no model/GPU.
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtemp, readFile, readdir, rm, stat } from 'node:fs/promises';
import { request as httpRequest } from 'node:http';
import { createServer as createPortProbe, connect } from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { Readable } from 'node:stream';
import { setTimeout as sleep } from 'node:timers/promises';
import { createLocalHttpRequestValidator } from '../client-runtime/server/http.mjs';

const suiteStarted = performance.now();
let passed = 0;
const check = async (name, run) => {
  const started = performance.now();
  await run();
  passed++;
  console.log(`[local-http-trust] PASS ${name} (${Math.round(performance.now() - started)} ms)`);
};
const root = await mkdtemp(path.join(os.tmpdir(), 'operator-http-trust-'));
const repo = path.resolve(import.meta.dirname, '..');
const reservePort = async () => {
  const probe = createPortProbe();
  await new Promise((resolve, reject) => { probe.once('error', reject); probe.listen(0, '127.0.0.1', resolve); });
  const port = probe.address().port;
  await new Promise((resolve) => probe.close(resolve));
  return port;
};
let child;
let closed;
let port;
let stderr = '';
let proxy;
const send = ({ method = 'GET', route = '/api/health', headers = {}, body, incomplete = false, targetPort = port } = {}) => new Promise((resolve, reject) => {
  const request = httpRequest({ host: '127.0.0.1', port: targetPort, path: route, method, headers, agent: false });
  const deadline = setTimeout(() => request.destroy(new Error('HTTP response deadline exceeded')), 3000);
  request.on('error', (error) => { clearTimeout(deadline); reject(error); });
  request.on('response', (response) => {
    const chunks = [];
    response.on('data', (chunk) => chunks.push(chunk));
    response.on('error', (error) => { clearTimeout(deadline); reject(error); });
    response.on('end', () => {
      clearTimeout(deadline);
      try {
        const text = Buffer.concat(chunks).toString('utf8');
        resolve({ status: response.statusCode, headers: response.headers, payload: text ? JSON.parse(text) : null });
      } catch (error) { reject(error); }
      finally { request.destroy(); }
    });
  });
  if (incomplete) { request.write(body || '{'); request.flushHeaders(); }
  else request.end(body);
});
const assertHealth = async () => {
  const result = await send();
  assert.equal(result.status, 200);
  assert.equal(result.payload.service, 'operator-studio-client-runtime');
  assert.equal(result.payload.__bridge.pid, child.pid, 'same Runtime process survives');
  assert.equal(child.exitCode, null, stderr);
};
const stop = async () => {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  child.kill('SIGTERM');
  const timeout = setTimeout(() => child.kill('SIGKILL'), 3000);
  try { await closed; } finally { clearTimeout(timeout); }
};
const start = async ({ serveWeb = false, webPort } = {}) => {
  port = await reservePort();
  stderr = '';
  const env = { ...process.env };
  // Ambient production paths/providers must never leak into this test process.
  for (const key of Object.keys(env)) if (/^(OPERATOR_|LOCAL_C500_|API_PORT$|WEB_PORT$|PORT$|SERVE_WEB$)/.test(key)) delete env[key];
  Object.assign(env, {
    API_PORT: String(port), SERVE_WEB: String(serveWeb),
    OPERATOR_RUNTIME_MODE: 'reference-fixture', OPERATOR_AUTO_TICK: '0',
    OPERATOR_RUNTIME_OWNER_PID: String(process.pid), OPERATOR_HARDWARE_DISABLED: '1',
    OPERATOR_TEST_BACKEND: 'local-c500', OPERATOR_LOCAL_C500_MOCK: '1', OPERATOR_LOCAL_C500_SIMULATION: '1',
    LOCAL_C500_TESTER_HOME: root, OPERATOR_DATA_DIR: path.join(root, 'data'),
    OPERATOR_RUNTIME_DIR: path.join(root, 'runtime'), OPERATOR_BRIDGE_DIR: path.join(root, 'bridge'),
    OPERATOR_LOCAL_C500_DIR: path.join(root, 'tasks'),
    ...(webPort === undefined ? {} : { WEB_PORT: String(webPort) }),
  });
  child = spawn(process.execPath, ['client-runtime/local-server.mjs'], { cwd: repo, env, windowsHide: true, stdio: ['ignore', 'ignore', 'pipe'] });
  closed = once(child, 'close');
  child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-16000); });
  const deadline = performance.now() + 15000;
  while (performance.now() < deadline) {
    assert.equal(child.exitCode, null, stderr);
    try { await assertHealth(); return; } catch { await sleep(50); }
  }
  throw new Error('Runtime did not start: ' + stderr);
};
const createDirectory = (name, headers = {}, options = {}) => send({
  method: 'POST', route: '/api/filesystem/directories', headers,
  body: JSON.stringify({ parent: root, name }), ...options,
});
const assertRefusedWrite = async (name, headers, code, status = 403, options = {}) => {
  const statePath = path.join(root, 'data', 'mock-db.json');
  const before = await readFile(statePath, 'utf8');
  const result = await createDirectory(name, headers, options);
  assert.equal(result.status, status, JSON.stringify(result.payload));
  assert.equal(result.payload.code, code);
  assert.equal(result.payload.__bridge.pid, child.pid);
  assert.equal(result.headers['access-control-allow-origin'], undefined, 'no Origin reflection');
  assert.equal(result.headers.connection, 'close');
  await assert.rejects(stat(path.join(root, name)), { code: 'ENOENT' });
  assert.equal(await readFile(statePath, 'utf8'), before, 'refusal must not mutate Runtime state');
  await assertHealth();
};
const raw = (headers) => new Promise((resolve, reject) => {
  const socket = connect({ host: '127.0.0.1', port });
  let text = '';
  socket.setTimeout(3000, () => socket.destroy(new Error('Raw HTTP deadline exceeded')));
  socket.on('error', reject);
  socket.on('data', (chunk) => { text += chunk; });
  socket.on('end', () => resolve(text));
  socket.on('connect', () => socket.write(`GET /api/health HTTP/1.1\r\n${headers ? headers + '\r\n' : ''}Connection: close\r\n\r\n`));
});

try {
  await start();
  await check('native TUI keeps no-Origin JSON, text/plain and empty-type writes', async () => {
    for (const [index, headers] of [{}, { 'Content-Type': 'text/plain' }, { 'Content-Type': 'application/json' }].entries()) {
      const name = `native-${index}`;
      assert.equal((await createDirectory(name, headers)).status, 201);
      assert.equal((await stat(path.join(root, name))).isDirectory(), true);
    }
    // Node fetch sends Sec-Fetch-Mode: cors but no Sec-Fetch-Site or Origin.
    const response = await fetch(`http://127.0.0.1:${port}/api/filesystem/directories`, {
      method: 'POST', body: JSON.stringify({ parent: root, name: 'node-fetch' }), signal: AbortSignal.timeout(3000),
    });
    assert.equal(response.status, 201); await response.json();
  });
  await check('trusted same-origin Web and localhost alias retain JSON writes', async () => {
    for (const host of ['127.0.0.1', 'localhost', '[::1]']) {
      const result = await createDirectory(`web-${host.replace(/[^a-z0-9]/gi, '-')}`, {
        Host: `${host}:${port}`, Origin: `http://${host}:${port}`, 'Sec-Fetch-Site': 'same-origin',
        'Content-Type': 'application/json; charset=utf-8',
      });
      assert.equal(result.status, 201, JSON.stringify(result.payload));
    }
  });
  await check('existing Vite default and 19-port fallback origins are explicit', async () => {
    for (const devPort of [5173, 5174, 5192]) {
      assert.equal((await createDirectory(`dev-${devPort}`, {
        Host: `127.0.0.1:${devPort}`, Origin: `http://127.0.0.1:${devPort}`,
        'Content-Type': 'application/json', 'Sec-Fetch-Site': 'same-origin',
      })).status, 201);
    }
    await assertRefusedWrite('outside-dev', { Origin: 'http://127.0.0.1:5193', 'Content-Type': 'application/json' }, 'REQUEST_ORIGIN_UNTRUSTED');
  });
  await check('untrusted, opaque, malformed and lookalike origins cannot write', async () => {
    for (const [index, origin] of [
      'https://untrusted.invalid', 'null', 'http://localhost.untrusted.invalid:5173',
      `http://127.0.0.1:${port}/`, `http://127.0.0.1:${port}@untrusted.invalid`,
      `http://127.0.0.1:${port} https://untrusted.invalid`, `https://127.0.0.1:${port}`, '',
    ].entries()) {
      await assertRefusedWrite(`origin-${index}`, { Origin: origin, 'Content-Type': 'text/plain' }, 'REQUEST_ORIGIN_UNTRUSTED');
    }
    // Trust refusal precedes JSON decoding, even when the JSON itself is bad.
    await assertRefusedWrite('bad-json-origin', { Origin: 'https://untrusted.invalid' }, 'REQUEST_ORIGIN_UNTRUSTED', 403, { body: '{bad' });
  });
  await check('browser forms and missing-Origin fetch metadata fail closed', async () => {
    for (const [index, type] of ['text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data; boundary=x', ''].entries()) {
      await assertRefusedWrite(`simple-${index}`, { Origin: `http://127.0.0.1:${port}`, 'Content-Type': type }, 'REQUEST_CONTENT_TYPE_UNSUPPORTED', 415);
    }
    await assertRefusedWrite('metadata-cross', { 'Sec-Fetch-Site': 'cross-site' }, 'REQUEST_ORIGIN_UNTRUSTED');
    await assertRefusedWrite('metadata-missing', { 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json' }, 'REQUEST_ORIGIN_REQUIRED');
    await assertRefusedWrite('metadata-conflict', { Origin: `http://127.0.0.1:${port}`, 'Sec-Fetch-Site': 'cross-site', 'Content-Type': 'application/json' }, 'REQUEST_ORIGIN_UNTRUSTED');
    for (const method of ['PUT', 'PATCH', 'DELETE']) {
      await assertRefusedWrite(`method-${method}`, { Origin: 'https://untrusted.invalid' }, 'REQUEST_ORIGIN_UNTRUSTED', 403, { method });
    }
  });
  await check('invalid Host no longer crashes; foreign Hosts and forwarded-header spoofing are refused', async () => {
    for (const [index, host] of ['[', 'localhost:65536', 'localhost/path', 'user@localhost', 'localhost\\evil'].entries()) {
      await assertRefusedWrite(`bad-host-${index}`, { Host: host }, 'REQUEST_HOST_INVALID', 400);
    }
    for (const [index, host] of ['untrusted.invalid', `localhost.untrusted.invalid:${port}`, `127.1:${port}`, '127.0.0.1:5193'].entries()) {
      await assertRefusedWrite(`foreign-host-${index}`, {
        Host: host, Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json',
        'X-Forwarded-Host': `127.0.0.1:${port}`, Forwarded: `host=127.0.0.1:${port}`,
      }, 'REQUEST_HOST_UNTRUSTED');
    }
    await assertRefusedWrite('origin-forwarded', {
      Origin: 'https://untrusted.invalid', 'X-Forwarded-Host': `127.0.0.1:${port}`, 'X-Forwarded-Proto': 'http',
    }, 'REQUEST_ORIGIN_UNTRUSTED');
  });
  await check('duplicate and missing Host and duplicate Origin cannot bypass validation', async () => {
    for (const [headers, code] of [
      ['', 'REQUEST_HOST_INVALID'],
      [`Host: 127.0.0.1:${port}\r\nHost: untrusted.invalid`, 'REQUEST_HOST_INVALID'],
      [`Host: 127.0.0.1:${port}\r\nOrigin: http://127.0.0.1:${port}\r\nOrigin: https://untrusted.invalid`, 'REQUEST_ORIGIN_UNTRUSTED'],
    ]) {
      const result = await raw(headers);
      assert.match(result, /^HTTP\/1\.1 (400|403) /);
      assert.ok(result.includes(`"code":"${code}"`), result);
      await assertHealth();
    }
  });
  await check('absolute-form, authority-relative and backslash request targets are refused', async () => {
    for (const [index, route] of ['http://untrusted.invalid/api/filesystem/directories', '//untrusted.invalid/api/filesystem/directories', '/\\untrusted.invalid/api/filesystem/directories'].entries()) {
      await assertRefusedWrite(`url-${index}`, {}, 'REQUEST_URL_INVALID', 400, { route });
    }
  });
  await check('rejected never-ending browser write returns immediately without body lock', async () => {
    await assertRefusedWrite('unfinished', { Origin: 'https://untrusted.invalid', 'Content-Type': 'text/plain' }, 'REQUEST_ORIGIN_UNTRUSTED', 403, { incomplete: true });
    assert.equal((await createDirectory('after-unfinished')).status, 201);
  });
  await check('read-only API, trusted OPTIONS and SSE remain live and do not save state', async () => {
    const statePath = path.join(root, 'data', 'mock-db.json');
    const before = await readFile(statePath, 'utf8');
    const state = (await send({ route: '/api/state' })).payload.state;
    assert.ok(state.activeMissionId);
    const listing = await send({ route: `/api/filesystem/directories?path=${encodeURIComponent(root)}` });
    assert.equal(listing.status, 200);
    const options = await send({ method: 'OPTIONS', headers: { Origin: `http://127.0.0.1:${port}` } });
    assert.equal(options.status, 204);
    assert.equal(options.headers['access-control-allow-origin'], undefined);
    assert.equal((await send({ headers: { Origin: 'https://untrusted.invalid' } })).payload.code, 'REQUEST_ORIGIN_UNTRUSTED');
    assert.equal((await send({ method: 'OPTIONS', headers: { Origin: 'https://untrusted.invalid' } })).status, 403);
    const controller = new AbortController();
    const timeout = setTimeout(() => controller.abort(), 3000);
    try {
      const stream = await fetch(`http://127.0.0.1:${port}/api/missions/${state.activeMissionId}/events/stream`, {
        headers: { Origin: `http://127.0.0.1:${port}` }, signal: controller.signal,
      });
      assert.equal(stream.status, 200);
      assert.match(stream.headers.get('content-type'), /^text\/event-stream/);
      const reader = stream.body.getReader();
      let events = '';
      try {
        while (!events.includes('event: state')) {
          const next = await reader.read(); assert.equal(next.done, false);
          events += new TextDecoder().decode(next.value);
        }
        assert.ok(events.includes('event: ready'));
      } finally { await reader.cancel(); }
    } finally { clearTimeout(timeout); controller.abort(); }
    assert.equal(await readFile(statePath, 'utf8'), before);
    assert.equal((await createDirectory('after-all-refusals')).status, 201);
    await assertHealth();
  });
  await stop();
  await check('custom WEB_PORT works through the actual Vite proxy configuration', async () => {
    const webPort = await reservePort();
    await start({ webPort });
    const { createServer } = await import('vite');
    proxy = await createServer({
      configFile: false, root: repo, cacheDir: path.join(root, 'vite-cache'), logLevel: 'silent',
      // Import the repository config directly: avoid Vite's on-disk bundled
      // config loader, while preserving its real Host/Origin proxy settings.
      ...(await import('../vite.config.js')).default,
      server: {
        ...(await import('../vite.config.js')).default.server,
        port: webPort, strictPort: true, hmr: false,
        proxy: { '/api': `http://127.0.0.1:${port}` },
      },
      optimizeDeps: { noDiscovery: true, include: [] },
    });
    await proxy.listen();
    assert.equal((await createDirectory('vite-proxied', {
      Origin: `http://127.0.0.1:${webPort}`, 'Sec-Fetch-Site': 'same-origin', 'Content-Type': 'application/json',
    }, { targetPort: webPort })).status, 201);
    await assertRefusedWrite('vite-untrusted', { Origin: 'https://untrusted.invalid', 'Content-Type': 'text/plain' }, 'REQUEST_ORIGIN_UNTRUSTED', 403, { targetPort: webPort });
    await proxy.close(); proxy = null;
    await stop();
  });
  await check('built-in Web serving trusts only its own listener, not development ports', async () => {
    await start({ serveWeb: true });
    assert.equal((await createDirectory('bundled-web', { Origin: `http://127.0.0.1:${port}`, 'Content-Type': 'application/json' })).status, 201);
    await assertRefusedWrite('bundled-dev-origin', { Origin: 'http://127.0.0.1:5173', 'Content-Type': 'application/json' }, 'REQUEST_ORIGIN_UNTRUSTED');
    await assertRefusedWrite('bundled-dev-host', { Host: '127.0.0.1:5173' }, 'REQUEST_HOST_UNTRUSTED');
    await stop();
  });
  await check('canonical port 80 Host and startup policy validation', async () => {
    const validate = createLocalHttpRequestValidator({ port: 80 });
    const request = Object.assign(Readable.from([]), { headers: { host: 'localhost:80' }, method: 'GET', url: '/api/health' });
    assert.equal(validate(request).origin, 'http://localhost');
    request.headers.host = 'localhost'; assert.equal(validate(request).origin, 'http://localhost');
    assert.throws(() => createLocalHttpRequestValidator({ port: 65536 }), TypeError);
    assert.throws(() => createLocalHttpRequestValidator({ port: 4173, serveWeb: false, webPort: NaN }), TypeError);
  });
  // Negative writes must never become filesystem artifacts, including through Vite.
  assert.equal((await readdir(root)).some((name) => /^(origin-|bad-host-|foreign-host-|metadata-|simple-|method-|url-)/.test(name)), false);
} finally {
  if (proxy) await proxy.close();
  await stop();
  const resolved = path.resolve(root);
  assert.equal(path.dirname(resolved), path.resolve(os.tmpdir()));
  assert.ok(path.basename(resolved).startsWith('operator-http-trust-'));
  await rm(resolved, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
}
console.log(`[local-http-trust] ${passed} groups passed; total ${Math.round(performance.now() - suiteStarted)} ms; no model/GPU; isolated Runtime removed.`);
