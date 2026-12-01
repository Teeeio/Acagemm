import assert from 'node:assert/strict';
import { resolveAgentRuntimeMode, resolveLocalC500LaunchMode, resolveMuxiDevice } from '../tools/local-c500-tester/production-api.mjs';
import { isCurrentLocalC500Runtime, LOCAL_C500_RUNTIME_CONTRACT_VERSION } from '../client-runtime/local-c500-runtime-contract.mjs';

assert.equal(resolveAgentRuntimeMode({}), 'claude-code');
assert.equal(resolveAgentRuntimeMode({ OPERATOR_RUNTIME_MODE: 'codex-cli' }), 'codex-cli');
assert.equal(resolveAgentRuntimeMode({ OPERATOR_RUNTIME_MODE: 'codex' }), 'codex-cli');
assert.equal(resolveAgentRuntimeMode({ OPERATOR_RUNTIME_MODE: ' CODEX ' }), 'codex-cli');
assert.equal(resolveMuxiDevice({}, () => ({ status: 1, stdout: '', stderr: '' })), 'C550');
assert.equal(resolveMuxiDevice({ OPERATOR_MUXI_DEVICE: 'C550' }), 'C550');

assert.deepEqual(resolveLocalC500LaunchMode({}), {
  id: 'real-c550',
  simulation: false,
  mock: false,
  sharedGpu: false,
  hardwareMock: false,
  liveHardware: true,
  publishable: true,
  scenario: null,
  label: 'real C550 hardware',
});
assert.deepEqual(resolveLocalC500LaunchMode({
  OPERATOR_LOCAL_C500_MOCK: '1',
}), {
  id: 'hardware-mock',
  simulation: false,
  mock: true,
  sharedGpu: false,
  hardwareMock: true,
  liveHardware: false,
  publishable: false,
  scenario: 'mla-three-round',
  label: 'mock hardware',
});
assert.equal(resolveLocalC500LaunchMode({ OPERATOR_MUXI_DEVICE: 'C550' }).label, 'real C550 hardware');
assert.deepEqual(resolveLocalC500LaunchMode({
  OPERATOR_LOCAL_C500_MOCK: '1',
  OPERATOR_LOCAL_C500_MOCK_SCENARIO: 'custom-scenario',
}), {
  id: 'hardware-mock',
  simulation: false,
  mock: true,
  sharedGpu: false,
  hardwareMock: true,
  liveHardware: false,
  publishable: false,
  scenario: 'custom-scenario',
  label: 'mock hardware',
});
assert.equal(resolveAgentRuntimeMode({ OPERATOR_LOCAL_C500_SIMULATION: '1', OPERATOR_RUNTIME_MODE: 'claude-code' }), 'reference-fixture');
assert.deepEqual(resolveLocalC500LaunchMode({ OPERATOR_LOCAL_C500_SIMULATION: '1' }), {
  id: 'full-simulation',
  simulation: true,
  mock: true,
  sharedGpu: false,
  hardwareMock: false,
  liveHardware: false,
  publishable: false,
  scenario: 'mla-three-round',
  label: 'full simulation',
});

// The production entry must be able to reach the real local NVIDIA backend
// without going through the E2E driver, while `tester:c500` keeps meaning C550.
assert.deepEqual(resolveLocalC500LaunchMode({ OPERATOR_TEST_BACKEND: 'local-shared-gpu' }), {
  id: 'local-shared-gpu',
  simulation: false,
  mock: false,
  sharedGpu: true,
  hardwareMock: false,
  liveHardware: true,
  publishable: false,
  scenario: null,
  label: 'local shared NVIDIA GPU (development evidence, not publishable)',
});
// The explicit switches keep their existing precedence over the backend id, so
// the two switches can never be silently reinterpreted as a GPU-backed run.
assert.equal(resolveLocalC500LaunchMode({ OPERATOR_TEST_BACKEND: 'local-shared-gpu', OPERATOR_LOCAL_C500_MOCK: '1' }).id, 'hardware-mock');
assert.equal(resolveLocalC500LaunchMode({ OPERATOR_TEST_BACKEND: 'local-shared-gpu', OPERATOR_LOCAL_C500_SIMULATION: '1' }).id, 'full-simulation');
// Selecting the C550 backend explicitly, and not selecting anything, stay identical.
assert.equal(resolveLocalC500LaunchMode({ OPERATOR_TEST_BACKEND: 'local-c500' }).id, 'real-c550');
assert.equal(resolveLocalC500LaunchMode({ OPERATOR_TEST_BACKEND: 'local-c500' }).publishable, true);
assert.equal(resolveMuxiDevice({ OPERATOR_LOCAL_C500_SIMULATION: '1' }, () => { throw new Error('hardware probe must not run'); }), 'C550');
assert.equal(resolveLocalC500LaunchMode({ OPERATOR_LOCAL_C500_MOCK: '0' }).mock, false);
assert.equal(isCurrentLocalC500Runtime({ service: 'operator-studio-client-runtime', __bridge: { runtimeContractVersion: LOCAL_C500_RUNTIME_CONTRACT_VERSION } }), true);
assert.equal(isCurrentLocalC500Runtime({ service: 'operator-studio-client-runtime', __bridge: { runtimeContractVersion: LOCAL_C500_RUNTIME_CONTRACT_VERSION - 1 } }), false);
assert.equal(isCurrentLocalC500Runtime({ service: 'operator-studio-client-runtime', __bridge: {} }), false);
assert.equal(isCurrentLocalC500Runtime({ service: 'another-service', __bridge: { runtimeContractVersion: LOCAL_C500_RUNTIME_CONTRACT_VERSION } }), false);

console.log('[local-c500-launch-mode] real hardware default and explicit simulation passed');
