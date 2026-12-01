import assert from 'node:assert/strict';
import { createExecutionBackendSlot } from '../client-runtime/execution-backend-slot.mjs';

let finish, barrier = false, rawPending = false, clears = 0;
const context = name => ({ preparation: { hasBarrier: async () => barrier }, tool: { name },
  hasPendingOperations: () => rawPending,
  environments: { clear() { clears++; }, resolve: async () => name },
  packages: { read: async () => name, slow: () => new Promise(resolve => { finish = () => resolve(name); }) } });
const slot = createExecutionBackendSlot({ backendId: 'A', context: context('old') });
const packages = slot.port('packages'), environments = slot.port('environments');
const pending = packages.slow();
await assert.rejects(slot.replace({ build: () => context('new'), register: async () => {} }), { code: 'OPERATOR_TEST_BACKEND_BUSY' });
finish(); assert.equal(await pending, 'old');
rawPending = true;
await assert.rejects(slot.replace({ build: () => context('new'), register: async () => {} }), { code: 'OPERATOR_TEST_BACKEND_BUSY' });
rawPending = false;
barrier = true;
await assert.rejects(slot.replace({ build: () => context('new'), register: async () => {} }), { code: 'OPERATOR_TEST_BACKEND_BUSY' });
barrier = false;
await assert.rejects(slot.replace({ build: () => context('new'), register: async () => { throw Object.assign(new Error('A busy'), { code: 'OPERATOR_TEST_BACKEND_BUSY' }); } }), { code: 'OPERATOR_TEST_BACKEND_BUSY' });
assert.equal(await packages.read(), 'old'); assert.equal(clears, 0, 'refusal preserves old qualification cache');
let completeRegister;
const swapping = slot.replace({ build: () => context('new'), register: async tool => {
  assert.equal(tool.name, 'new'); await new Promise(resolve => { completeRegister = resolve; });
} });
await new Promise(resolve => setImmediate(resolve));
await assert.rejects(packages.read(), { code: 'OPERATOR_TEST_BACKEND_BUSY' });
completeRegister(); await swapping;
assert.equal(await packages.read(), 'new'); assert.equal(await environments.resolve(), 'new'); assert.equal(clears, 1);
console.log('[execution-backend-slot] outstanding operation/preparation block only target slot; atomic complete replacement and cache clearing passed');
