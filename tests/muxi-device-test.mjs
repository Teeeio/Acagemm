import assert from 'node:assert/strict';
import { detectMuxiDevice, parseMuxiDevice } from '../client-runtime/muxi-device.mjs';
import { C550_STACK, assertProductionPreflight, evaluateC550Stack } from '../tools/local-c500-tester/production-api.mjs';

assert.equal(parseMuxiDevice('MetaX C550'), 'C550');
assert.equal(parseMuxiDevice('device: C500'), 'C500');
assert.equal(parseMuxiDevice('unknown accelerator'), null);

const probe = (command) => command === 'python'
  ? { status: 0, stdout: 'MetaX C550\n', stderr: '' }
  : { status: 0, stdout: 'C500', stderr: '' };
assert.deepEqual(detectMuxiDevice({}, probe), { device: 'C550', source: 'torch.cuda', detail: 'MetaX C550' });
assert.equal(detectMuxiDevice({ OPERATOR_MUXI_DEVICE: 'C500' }, probe).device, 'C500');
assert.deepEqual(detectMuxiDevice({}, () => ({ status: 1, stdout: '', stderr: '' })), { device: 'C550', source: 'release-default' });

const exactStack = evaluateC550Stack(C550_STACK);
assert.equal(exactStack.status, 'ok');
assert.ok(Object.values(exactStack.checks).every((check) => check.status === 'ok'));

const deployedStack = evaluateC550Stack({
  python: '3.12.11',
  torch: '2.8.0+metax3.3.0.2',
  triton: '3.1.0',
  maca: '3.3.0.2',
  vllm: '0.13.0',
  vllm_metax: '0.13.0+g181dc3.d20260129',
});
assert.equal(deployedStack.status, 'ok');
assert.equal(deployedStack.checks.triton.status, 'ok');
assert.equal(deployedStack.checks.maca.status, 'ok');
assert.equal(deployedStack.checks.vllm_metax.status, 'ok');
assert.match(deployedStack.checks.maca.reason, /MetaX Torch build/);

const incompatibleMacaStack = evaluateC550Stack({ ...deployedStack.actual, maca: '3.3.0.99' });
assert.equal(incompatibleMacaStack.status, 'mismatch');
assert.equal(incompatibleMacaStack.checks.maca.status, 'mismatch');

const missingMacaStack = evaluateC550Stack({ ...deployedStack.actual, maca: null });
assert.equal(missingMacaStack.status, 'ok');
assert.equal(missingMacaStack.checks.maca.status, 'inferred');

const validDoctor = {
  runtime: { runtime: { mode: 'claude-code', connected: true }, testBackend: { mock: false, liveHardware: true } },
  checks: { python: { status: 'ok' }, mxSmi: { status: 'ok' }, device: { status: 'ok', detail: 'C550 / torch.cuda' }, stack: { status: 'ok' }, cudaSmoke: { status: 'ok' } },
};
assert.equal(assertProductionPreflight(validDoctor), validDoctor);
assert.throws(() => assertProductionPreflight({ ...validDoctor, checks: { ...validDoctor.checks, device: { status: 'assumed', detail: 'C550 / release-default' } } }), /实际探测到目标 C550/);
assert.throws(() => assertProductionPreflight({ ...validDoctor, checks: { ...validDoctor.checks, device: { status: 'ok', detail: 'C500 / torch.cuda' } } }), /实际探测到目标 C550/);

for (const mode of ['claude-code', 'codex-cli']) {
  const hardwareMockDoctor = {
    executionMode: 'hardware-mock',
    runtime: { runtime: { mode, connected: true }, testBackend: { device: 'C550', mock: true, liveHardware: false } },
    checks: {},
  };
  assert.equal(assertProductionPreflight(hardwareMockDoctor), hardwareMockDoctor);
}
assert.throws(() => assertProductionPreflight({
  executionMode: 'hardware-mock',
  runtime: { runtime: { mode: 'opencode-server', connected: true }, testBackend: { device: 'C550', mock: true, liveHardware: false } },
  checks: {},
}), /缺少能力.*research/);
assert.throws(() => assertProductionPreflight({
  executionMode: 'hardware-mock',
  runtime: { runtime: { mode: 'claude-code', connected: true }, testBackend: { device: 'C550', mock: false, liveHardware: true } },
  checks: {},
}), /hardware-mock/);
assert.throws(() => assertProductionPreflight({
  executionMode: 'hardware-mock',
  runtime: { runtime: { mode: 'claude-code', connected: true }, testBackend: { device: 'C500', mock: true, liveHardware: false } },
  checks: {},
}), /设备必须是 C550/);

const fullSimulationDoctor = {
  executionMode: 'full-simulation',
  runtime: { runtime: { mode: 'reference-fixture', connected: true }, testBackend: { device: 'C550', mock: true, liveHardware: false } },
};
assert.equal(assertProductionPreflight(fullSimulationDoctor), fullSimulationDoctor);
assert.throws(() => assertProductionPreflight({
  ...fullSimulationDoctor,
  runtime: { ...fullSimulationDoctor.runtime, testBackend: { ...fullSimulationDoctor.runtime.testBackend, device: 'C500' } },
}), /mock C550 backend/);

// The local NVIDIA backend is judged on the capability it actually claims. The
// point of this block is as much about what is NOT required as what is: the
// C550-only checks (mx-smi, the frozen C550 stack versions, the C550 smoke test)
// must not appear here, because requiring them is exactly what made the real
// local GPU unreachable from the production entry.
const sharedGpuDoctor = {
  executionMode: 'local-shared-gpu',
  runtime: { runtime: { mode: 'claude-code', connected: true }, testBackend: { kind: 'local-shared-gpu', device: 'NVIDIA GPU', mock: false, liveHardware: true, publishable: false } },
  checks: { python: { status: 'ok' }, cuda: { status: 'ok', detail: 'NVIDIA GeForce RTX 3060 Laptop GPU / sm86' } },
};
assert.equal(assertProductionPreflight(sharedGpuDoctor), sharedGpuDoctor);
// Accepted even though mx-smi, C550 stack and the C550 smoke test are absent,
// which is the whole difference from the C550 branch.
const c550ChecksAbsent = {
  ...sharedGpuDoctor,
  checks: { ...sharedGpuDoctor.checks, mxSmi: { status: 'missing' }, stack: { status: 'mismatch' }, cudaSmoke: { status: 'failed' } },
};
assert.equal(assertProductionPreflight(c550ChecksAbsent), c550ChecksAbsent);

const sharedGpuFailure = (patch, pattern) => assert.throws(
  () => assertProductionPreflight({ ...sharedGpuDoctor, ...patch }),
  pattern,
);
sharedGpuFailure({ runtime: { ...sharedGpuDoctor.runtime, testBackend: { ...sharedGpuDoctor.runtime.testBackend, mock: true } } }, /不是本机实机/);
sharedGpuFailure({ runtime: { ...sharedGpuDoctor.runtime, testBackend: { ...sharedGpuDoctor.runtime.testBackend, liveHardware: false } } }, /不是本机实机/);
sharedGpuFailure({ runtime: { ...sharedGpuDoctor.runtime, testBackend: { ...sharedGpuDoctor.runtime.testBackend, publishable: true } } }, /publishable=false/);
// Fail closed: an unmarked descriptor is not accepted as publication authority.
sharedGpuFailure({ runtime: { ...sharedGpuDoctor.runtime, testBackend: { device: 'NVIDIA GPU', mock: false, liveHardware: true } } }, /publishable=false/);
// The regression this guards: a runtime spawned without the selected backend
// reports the C550 release default and calls itself publishable, while the
// device actually executing is the local NVIDIA one.
sharedGpuFailure({
  runtime: { ...sharedGpuDoctor.runtime, testBackend: { kind: 'local-c500', device: 'C550', mock: false, liveHardware: true, executionMode: 'real-c550', publishable: true } },
}, /不是 local-shared-gpu/);
sharedGpuFailure({ checks: { ...sharedGpuDoctor.checks, python: { status: 'missing' } } }, /Python 不可用/);
sharedGpuFailure({ checks: { ...sharedGpuDoctor.checks, cuda: { status: 'failed', detail: 'CUDA unavailable' } } }, /CUDA 运行时 smoke test 未通过/);
// A disconnected agent runtime still blocks, exactly as on the C550 path.
sharedGpuFailure({ runtime: { ...sharedGpuDoctor.runtime, runtime: { mode: 'claude-code', connected: false } } }, /未连接/);
const offlineAgentDoctor = { ...sharedGpuDoctor, runtime: { ...sharedGpuDoctor.runtime, runtime: { mode: 'unavailable', connected: false } } };
assert.equal(assertProductionPreflight(offlineAgentDoctor, { requireAgent: false }), offlineAgentDoctor, 'testing a frozen artifact does not need a connected generation provider');
assert.throws(() => assertProductionPreflight({ ...offlineAgentDoctor, checks: { ...offlineAgentDoctor.checks, cuda: { status: 'failed' } } }, { requireAgent: false }), /CUDA 运行时 smoke test 未通过/, 'test-only preflight still requires the execution backend');

console.log('[muxi-device] C550 detection and production preflight passed');
