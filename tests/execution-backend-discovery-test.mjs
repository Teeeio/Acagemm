import assert from 'node:assert/strict';
import test from 'node:test';
import { createServer } from 'node:http';
import path from 'node:path';
import { createExecutionEnvironmentInspector } from '../client-runtime/execution-environment-inspector.mjs';
import { createExecutionSettingsService } from '../client-runtime/application/execution-settings-service.mjs';
import { createExecutionSettingsRoutes } from '../client-runtime/server/execution-settings-routes.mjs';

const python = name => process.platform === 'win32' ? `C:\\environments\\${name}\\python.exe` : `/environments/${name}/bin/python`;
const cpuPython = python('cpu'), cudaPython = python('cuda'), missingPython = python('missing');
const metadata = (pythonExecutable, cuda = true, error = null) => ({ pythonExecutable, pythonVersion: '3.12.0',
  torch: { installed: true, version: cuda ? '2.6.0+cu124' : '2.6.0+cpu', cudaVersion: cuda ? '12.4' : null, cudaBuild: cuda },
  triton: { installed: false, version: null, findSpec: false, requiredFiles: {} },
  compiler: { available: false, path: null }, metadataOnly: true, error });
const deviceMetadata = { available: true, devices: [{ name: 'NVIDIA GeForce RTX 3060 Laptop GPU', driverVersion: '551.78' }], reason: null, metadataOnly: true };
const candidates = [{ label: 'PATH', pythonExecutable: cpuPython }, { label: '项目 .gpu-venv', pythonExecutable: cudaPython }];
const createFixture = ({ hardwareDisabled = false, device = deviceMetadata, suggestions = candidates, inspect } = {}) => {
  let document = null;
  const calls = { read: 0, write: 0, discover: 0, inspect: 0, device: 0 };
  const inspectionInputs = [], discoveryInputs = [];
  const service = createExecutionSettingsService({
    store: { read: async () => { calls.read++; return document; }, write: async value => { calls.write++; document = structuredClone(value); } },
    effective: { backendId: 'generate-only', pythonExecutable: '', hardwareDisabled },
    discover: async body => { calls.discover++; discoveryInputs.push(body); return structuredClone(suggestions); },
    detectDevice: async () => { calls.device++; return structuredClone(device); },
    inspect: async body => { calls.inspect++; inspectionInputs.push(body.pythonExecutable);
      return inspect ? inspect(body) : metadata(body.pythonExecutable, body.pythonExecutable !== cpuPython); } });
  return { service, calls, inspectionInputs, discoveryInputs, document: () => document };
};
const gpuBackend = value => value.backends.find(item => item.backendId === 'local-shared-gpu');
const assertOnlyMetadata = value => {
  assert.equal(value.metadataOnly, true);
  assert.deepEqual(value.backends.map(item => item.backendId), ['generate-only', 'local-shared-gpu']);
  assert.equal(Object.hasOwn(value, 'ready'), false);
  assert.equal(Object.hasOwn(value, 'publishable'), false);
  assert.equal(Object.hasOwn(value, 'liveHardware'), false);
};

test('NVIDIA discovery runs only its fixed bounded metadata query with ProgramFiles and without credentials', async () => {
  const calls = [];
  const inspector = createExecutionEnvironmentInspector({ rootDir: process.cwd(), environment: {
    SystemRoot: process.platform === 'win32' ? 'C:\\Windows' : '/windows', PATH: 'fixture-path', ProgramFiles: 'C:\\Program Files',
    OPENAI_API_KEY: 'fixture-private-key', ANTHROPIC_API_KEY: 'fixture-private-key', PRIVATE_TOKEN: 'fixture-private-key' },
    run: async (...args) => { calls.push(args); return { stdout: 'NVIDIA GeForce RTX 3060 Laptop GPU, 551.78\n' }; } });
  const result = await inspector.detectDevice();
  assert.deepEqual(result, deviceMetadata); assert.equal(calls.length, 1);
  const [command, args, options] = calls[0];
  assert.equal(command, process.platform === 'win32' ? path.join('C:\\Windows', 'System32', 'nvidia-smi.exe') : 'nvidia-smi');
  assert.deepEqual(args, ['--query-gpu=name,driver_version', '--format=csv,noheader']);
  assert.equal(options.timeout, 5000); assert.equal(options.maxBuffer, 128 * 1024);
  assert.equal(options.shell, false); assert.equal(options.windowsHide, true);
  assert.equal(options.env.ProgramFiles, 'C:\\Program Files');
  assert.ok(!JSON.stringify(options.env).includes('fixture-private-key'));
  assert.ok(!JSON.stringify(result).includes('fixture-private-key'));
  assert.deepEqual(Object.keys(result).sort(), ['available', 'devices', 'metadataOnly', 'reason']);
});

test('device errors, empty or malformed metadata and deadlines stay unavailable without leaking stderr', async () => {
  for (const result of [
    { stdout: '', stderr: 'fixture-private-key' },
    { stdout: 'fixture-private-key', stderr: 'fixture-private-key' },
    { stdout: 'NVIDIA, invalid-driver', stderr: 'fixture-private-key' },
    { stdout: 'NVIDIA, 551.78', exitCode: 1, stderr: 'fixture-private-key' },
  ]) {
    const device = await createExecutionEnvironmentInspector({ run: async () => result }).detectDevice();
    assert.equal(device.available, false); assert.deepEqual(device.devices, []); assert.equal(device.metadataOnly, true);
    assert.equal(typeof device.reason, 'string'); assert.ok(!JSON.stringify(device).includes('fixture-private-key'));
  }
  const timeout = await createExecutionEnvironmentInspector({ run: async () => {
    throw Object.assign(new Error('fixture-private-key'), { killed: true });
  } }).detectDevice();
  assert.equal(timeout.available, false); assert.match(timeout.reason, /超时/);
});

test('explicit discovery recommends CUDA over CPU, deduplicates current paths, retains Triton metadata and never saves', async () => {
  const duplicate = process.platform === 'win32' ? cpuPython.replace(/\\/gu, '/').toUpperCase() : cpuPython;
  const fixture = createFixture({ suggestions: [...candidates, { label: 'duplicate', pythonExecutable: duplicate }] });
  const read = await fixture.service.read();
  assert.equal(read.inspection, null); assert.equal(fixture.calls.inspect, 0); assert.equal(fixture.calls.device, 0);
  const result = await fixture.service.discoverBackends({ pythonExecutable: cpuPython });
  assertOnlyMetadata(result); assert.equal(result.schemaVersion, 1); assert.ok(Number.isFinite(Date.parse(result.checkedAt)));
  assert.equal(fixture.calls.discover, 2, 'GET retains its old path listing; explicit discovery calls it once more.');
  assert.deepEqual(fixture.discoveryInputs[1], { pythonExecutable: cpuPython });
  assert.deepEqual(fixture.inspectionInputs, [cpuPython, cudaPython]); assert.equal(result.environments.length, 2);
  assert.equal(result.environments[0].available, false); assert.match(result.environments[0].reason, /CPU-only/);
  assert.equal(result.environments[1].available, true); assert.equal(result.environments[1].inspection.triton.installed, false);
  assert.equal(gpuBackend(result).available, true); assert.equal(gpuBackend(result).pythonExecutable, cudaPython);
  assert.equal(result.truncated, false); assert.equal(fixture.calls.write, 0); assert.equal(fixture.document(), null);
  const save = await fixture.service.save({ settings: { backendId: 'generate-only', pythonExecutable: '' }, expectedRevision: 0 });
  assert.equal(save.revision, 1); assert.equal(fixture.calls.inspect, 2); assert.equal(fixture.calls.device, 1, 'Save does not add a discovery or device qualification.');
});

test('driver absence, CPU-only, missing Python and host disable leave GPU unavailable with an explicit reason', async () => {
  const cases = [
    [{ device: { available: false, devices: [], reason: '未检测到 NVIDIA 驱动。', metadataOnly: true } }, /驱动/],
    [{ suggestions: [candidates[0]] }, /CPU-only/],
    [{ suggestions: [] }, /Python/],
    [{ hardwareDisabled: true }, /禁用/],
  ];
  for (const [options, reason] of cases) {
    const fixture = createFixture(options), result = await fixture.service.discoverBackends({ pythonExecutable: '' });
    assertOnlyMetadata(result); assert.equal(result.backends[0].available, true);
    assert.equal(gpuBackend(result).available, false); assert.equal(gpuBackend(result).pythonExecutable, '');
    assert.match(gpuBackend(result).reason, reason); assert.equal(fixture.calls.write, 0);
    assert.ok(result.environments.every(item => item.available === false));
  }
});

test('an unreadable current absolute path is shown without saving or changing active configuration', async () => {
  const fixture = createFixture({ suggestions: [], inspect: body => metadata(body.pythonExecutable, false,
    { code: 'EXECUTION_PYTHON_UNAVAILABLE', message: '解释器不存在。' }) });
  const before = await fixture.service.read(), result = await fixture.service.discoverBackends({ pythonExecutable: missingPython });
  assert.equal(result.environments.length, 1); assert.equal(result.environments[0].label, '当前选择');
  assert.equal(result.environments[0].inspection.error.code, 'EXECUTION_PYTHON_UNAVAILABLE');
  assert.equal(result.environments[0].available, false); assert.equal(gpuBackend(result).available, false);
  assert.equal(fixture.calls.write, 0); assert.equal(fixture.document(), null);
  assert.deepEqual((await fixture.service.read()).effective, before.effective);
});

test('discovery body is closed and rejects command strings before metadata or storage work', async () => {
  const fixture = createFixture();
  for (const body of [null, [], {}, { pythonExecutable: null }, { pythonExecutable: 1 },
    { pythonExecutable: '', apiKey: 'fixture-private-key' }, { pythonExecutable: 'python -c fixture-private-key' }]) {
    await assert.rejects(fixture.service.discoverBackends(body), error => error.status === 400 && !error.message.includes('fixture-private-key'));
  }
  assert.deepEqual(fixture.calls, { read: 0, write: 0, discover: 0, inspect: 0, device: 0 });
});

test('each explicit request inspects at most eight unique candidates even with concurrent refreshes', async () => {
  const suggestions = Array.from({ length: 12 }, (_, index) => ({ label: 'PATH ' + index, pythonExecutable: python('env-' + index) }));
  const fixture = createFixture({ suggestions, inspect: async body => { await Promise.resolve(); return metadata(body.pythonExecutable); } });
  const [first, second] = await Promise.all([fixture.service.discoverBackends({ pythonExecutable: '' }), fixture.service.discoverBackends({ pythonExecutable: '' })]);
  for (const result of [first, second]) {
    assertOnlyMetadata(result); assert.equal(result.environments.length, 8); assert.equal(result.truncated, true);
    assert.equal(gpuBackend(result).available, true);
  }
  assert.equal(fixture.calls.inspect, 16); assert.equal(fixture.calls.discover, 2); assert.equal(fixture.calls.device, 2);
  assert.equal(fixture.calls.write, 0); assert.equal(fixture.calls.read, 0);
});

test('real loopback route returns only availability and preserves read/inspect/save boundaries', async () => {
  const fixture = createFixture();
  const route = createExecutionSettingsRoutes({ executionSettings: fixture.service,
    readJson: async request => { let bytes = ''; for await (const chunk of request) bytes += chunk; return JSON.parse(bytes); },
    json: (response, status, body) => { response.writeHead(status, { 'content-type': 'application/json' }); response.end(JSON.stringify(body)); } });
  const server = createServer(async (request, response) => {
    try { if (!await route({ request, response, url: new URL(request.url, 'http://127.0.0.1') })) { response.writeHead(404); response.end('{}'); } }
    catch (error) { response.writeHead(error.status || 500, { 'content-type': 'application/json' }); response.end(JSON.stringify({ code: error.code, message: error.message })); }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  const request = async (suffix = '', method = 'GET', body) => {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/api/execution-settings${suffix}`, {
      method, ...(body === undefined ? {} : { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }),
      signal: AbortSignal.timeout(5000) });
    return { status: response.status, body: await response.json() };
  };
  try {
    assert.equal((await request()).status, 200); assert.equal(fixture.calls.inspect, 0); assert.equal(fixture.calls.device, 0);
    const result = await request('/discover', 'POST', { pythonExecutable: cpuPython });
    assert.equal(result.status, 200); assert.deepEqual(Object.keys(result.body), ['availability']);
    assert.equal(gpuBackend(result.body.availability).pythonExecutable, cudaPython);
    assert.equal((await request('/discover')).status, 404);
    const before = { ...fixture.calls }, rejected = await request('/discover', 'POST', { pythonExecutable: '', credential: 'fixture-private-key' });
    assert.equal(rejected.status, 400); assert.ok(!JSON.stringify(rejected.body).includes('fixture-private-key'));
    assert.deepEqual(fixture.calls, before); assert.equal(fixture.document(), null);
    const inspected = await request('/inspect', 'POST', { pythonExecutable: cudaPython });
    assert.equal(inspected.status, 200); assert.deepEqual(Object.keys(inspected.body), ['inspection']);
  } finally {
    server.closeAllConnections(); await new Promise(resolve => server.close(resolve));
  }
});
