import assert from 'node:assert/strict';
import test from 'node:test';
import { createExecutionSettingsService } from '../client-runtime/application/execution-settings-service.mjs';

const pythonA = process.platform === 'win32' ? 'C:\\cuda-a\\python.exe' : '/cuda-a/bin/python3';
const pythonB = process.platform === 'win32' ? 'C:\\cuda-b\\python.exe' : '/cuda-b/bin/python3';
const generation = { backendId: 'generate-only', pythonExecutable: '' };
const gpu = pythonExecutable => ({ backendId: 'local-shared-gpu', pythonExecutable });
const effective = (settings, digest = 'old-digest') => ({ ...settings, hardwareDisabled: false, configurationDigest: digest });
const metadata = ({ pythonExecutable }) => ({ pythonExecutable, torch: { installed: true, cudaBuild: true },
  triton: { installed: true }, compiler: { available: true }, metadataOnly: true });
const fixture = ({ active = generation, applySettings, hardwareDisabled = false } = {}) => {
  let document = null;
  const writes = [];
  const store = { read: async () => structuredClone(document), write: async value => {
    document = structuredClone(value); writes.push(structuredClone(value));
  } };
  const service = createExecutionSettingsService({ store,
    effective: { ...effective(active), hardwareDisabled }, inspect: metadata,
    ...(applySettings ? { applySettings: settings => applySettings(settings, store) } : {}) });
  return { service, store, writes };
};
const mission = { executionMode: 'iterate', implementation: { language: 'pytorch-python' } };

test('idle save persists first and immediately projects the complete effective snapshot', async () => {
  let calls = 0;
  const { service, store } = fixture({ applySettings: async (settings, currentStore) => {
    calls += 1;
    assert.deepEqual((await currentStore.read()).settings, settings, 'application sees the already-written document');
    return { applied: true, effective: effective(settings, 'new-digest') };
  } });
  const saved = await service.save({ settings: gpu(pythonA), expectedRevision: 0 });
  assert.deepEqual(saved.effective, effective(gpu(pythonA), 'new-digest'));
  assert.deepEqual(saved.application, { status: 'applied', reason: null });
  assert.equal(saved.hotApplySupported, true);
  assert.equal(saved.restartRequired, false);
  assert.equal((await store.read()).revision, 1);
  assert.equal((await service.assertForMission(mission)).pythonExecutable, pythonA);
  await service.read(); await service.read();
  assert.equal(calls, 1, 'read and admission never apply settings');
});

test('busy save keeps the old effective environment and clocks, then explicit save can apply', async () => {
  let busy = true, calls = 0;
  const retained = { startedAt: '2026-10-26T10:00:00Z', deadline: '2026-10-26T10:10:00Z', source: 'frozen-source' };
  const before = structuredClone(retained);
  const { service, store } = fixture({ active: gpu(pythonA), applySettings: async settings => {
    calls += 1;
    return busy ? { applied: false, reason: '本机 NVIDIA GPU 仍有未释放任务。' }
      : { applied: true, effective: effective(settings, 'after-idle') };
  } });
  const pending = await service.save({ settings: gpu(pythonB), expectedRevision: 0 });
  assert.deepEqual(pending.settings, gpu(pythonB));
  assert.deepEqual(pending.effective, effective(gpu(pythonA)));
  assert.equal(pending.application.status, 'pending');
  assert.match(pending.application.reason, /未释放/);
  assert.equal(pending.restartRequired, false);
  assert.deepEqual(retained, before);
  assert.equal((await store.read()).revision, 1);
  await assert.rejects(() => service.assertForMission(mission), error => error.code === 'EXECUTION_CONFIGURATION_PENDING_APPLY');
  assert.deepEqual((await service.read()).application, pending.application);
  assert.equal(calls, 1);
  busy = false;
  const applied = await service.save({ settings: gpu(pythonB), expectedRevision: 1 });
  assert.deepEqual(applied.effective, effective(gpu(pythonB), 'after-idle'));
  assert.deepEqual(applied.application, { status: 'applied', reason: null });
  assert.equal(applied.revision, 2);
  assert.deepEqual(retained, before);
});

test('pending GPU selection is reported before the old generate-only backend', async () => {
  const { service } = fixture({ applySettings: async () => ({ applied: false, reason: '目标后端忙。' }) });
  await service.save({ settings: gpu(pythonA), expectedRevision: 0 });
  await assert.rejects(() => service.assertForMission(mission), error => {
    assert.equal(error.code, 'EXECUTION_CONFIGURATION_PENDING_APPLY');
    assert.match(error.message, /local-shared-gpu/);
    return true;
  });
  await service.assertForMission({ executionMode: 'generate-only' });
});

test('save serialization includes backend application before the next revision write', async () => {
  let releaseFirst, signalFirst;
  const firstApplying = new Promise(resolve => { signalFirst = resolve; });
  const wait = new Promise(resolve => { releaseFirst = resolve; });
  const order = [];
  const { service, writes } = fixture({ applySettings: async settings => {
    order.push('start-' + settings.pythonExecutable);
    if (settings.pythonExecutable === pythonA) { signalFirst(); await wait; }
    order.push('end-' + settings.pythonExecutable);
    return { applied: true, effective: effective(settings) };
  } });
  const first = service.save({ settings: gpu(pythonA), expectedRevision: 0 });
  await firstApplying;
  const second = service.save({ settings: gpu(pythonB), expectedRevision: 1 });
  await Promise.resolve();
  assert.equal(writes.length, 1);
  releaseFirst();
  await first; await second;
  assert.deepEqual(order, ['start-' + pythonA, 'end-' + pythonA, 'start-' + pythonB, 'end-' + pythonB]);
  assert.equal((await service.read()).effective.pythonExecutable, pythonB);
});

test('no application port preserves legacy DTO and pending-restart behavior', async () => {
  const { service } = fixture({ active: gpu(pythonA) });
  const saved = await service.save({ settings: gpu(pythonB), expectedRevision: 0 });
  assert.equal(Object.hasOwn(saved, 'hotApplySupported'), false);
  assert.equal(Object.hasOwn(saved, 'application'), false);
  assert.equal(saved.restartRequired, true);
  assert.deepEqual(saved.effective, effective(gpu(pythonA)));
  await assert.rejects(() => service.assertForMission(mission), error => error.code === 'EXECUTION_CONFIGURATION_PENDING_RESTART');
});

test('host hardware disable is still checked before storage or application', async () => {
  let calls = 0;
  const { service, writes } = fixture({ hardwareDisabled: true, applySettings: async () => { calls += 1; } });
  await assert.rejects(() => service.save({ settings: gpu(pythonA), expectedRevision: 0 }), error => error.code === 'EXECUTION_HARDWARE_DISABLED');
  await assert.rejects(() => service.assertForMission(mission), error => error.code === 'EXECUTION_HARDWARE_DISABLED');
  assert.equal(writes.length, 0); assert.equal(calls, 0);
});

test('unexpected application failure is thrown after persistence and read does not retry it', async () => {
  let calls = 0;
  const failure = Object.assign(new Error('fixture application failed'), { code: 'FIXTURE_CONTEXT_FAILED' });
  const { service, store } = fixture({ active: gpu(pythonA), applySettings: async () => { calls += 1; throw failure; } });
  await assert.rejects(() => service.save({ settings: gpu(pythonB), expectedRevision: 0 }), error => error === failure);
  assert.equal((await store.read()).revision, 1);
  const read = await service.read();
  assert.deepEqual(read.settings, gpu(pythonB));
  assert.deepEqual(read.effective, effective(gpu(pythonA)));
  assert.equal(read.application.status, 'pending');
  assert.equal(calls, 1);
});
