// P4-3: register Ascend/MUSA as *unverified* capabilities under the same
// contract, and make sure no code path can hand back a false `available`.
// The load-bearing assertion is the last one: asking for an unverified target
// must fail with its own reason and must never be substituted by the verified
// local shared-GPU environment — an NVIDIA run recorded under an Ascend name is
// worse than a refusal.
// Hardware-free: the runtime probe is a declared double and is asserted NOT to
// be called for an unverified target.
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';

import {
  CAPABILITY_UNAVAILABLE_REASONS, CAPABILITY_VERIFICATION, TARGET_CAPABILITIES,
  assertTargetCapabilityAvailable, capabilitySupportsLanguage, findTargetCapability,
  listTargetCapabilities, resolveTargetCapability, targetCapabilityAvailability,
} from '../client-runtime/target-capability-registry.mjs';
import { createSharedGpuEnvironmentResolver, SHARED_GPU_PACKAGE_ADAPTER, SHARED_GPU_PACKAGE_PORT } from '../client-runtime/local-shared-gpu-package-adapter.mjs';
import { SHARED_GPU_ENVIRONMENT_ID, SHARED_GPU_TARGET } from '../client-runtime/shared-gpu-runtime.mjs';
import { isKnownOperatorLanguage, normalizeOperatorLanguage } from '../client-runtime/operator-language.mjs';
import { createExecutionPackageStore, contentDigest } from '../client-runtime/execution-package-store.mjs';

const tempRoot = await mkdtemp(path.join(os.tmpdir(), 'target-capability-'));
let checks = 0;
const ok = (condition, message) => { assert.ok(condition, message); checks += 1; };
const rejects = async (operation, code) => {
  await assert.rejects(operation, (error) => error.code === code, `expected ${code}`);
  checks += 1;
};

const UNVERIFIED_IDS = ['ascend-npu', 'musa-mtt'];

try {
  // --- 1. `available` is derived, never declared. -------------------------
  for (const capability of TARGET_CAPABILITIES) {
    ok(Object.isFrozen(capability) && Object.isFrozen(capability.target) && Object.isFrozen(capability.languages),
      `capability ${capability.id} must be a frozen declaration`);
    assert.equal(capability.available, capability.verification === CAPABILITY_VERIFICATION.VERIFIED);
    checks += 1;
  }
  ok(!TARGET_CAPABILITIES.some((capability) => capability.verification === CAPABILITY_VERIFICATION.UNVERIFIED && capability.available === true),
    'an unverified capability must never report available');
  ok(!TARGET_CAPABILITIES.some((capability) => capability.available && !capability.adapterId),
    'a verified capability must name the adapter that implements it');
  ok(!TARGET_CAPABILITIES.some((capability) => !capability.available && !capability.unavailableReason),
    'an unverified capability must state why it is unavailable');

  // --- 2. The NVIDIA record references the real constants. ----------------
  // The registry intentionally does not import the adapter module (the adapter
  // imports the registry), so the reference is pinned here instead.
  const gpu = resolveTargetCapability(SHARED_GPU_ENVIRONMENT_ID);
  assert.equal(gpu.adapterId, SHARED_GPU_PACKAGE_ADAPTER.id);
  // The registry keeps its own copy of the environment id and target so that a pure
  // caller (the preparation service) does not inherit the probe module's
  // node:child_process. Copies drift unless something checks them, so this is it.
  assert.equal(gpu.environmentId, SHARED_GPU_ENVIRONMENT_ID);
  assert.deepEqual(gpu.target, SHARED_GPU_TARGET);
  assert.equal(gpu.verification, CAPABILITY_VERIFICATION.VERIFIED);
  // `languages` 是**实现语言**的词汇表（operator-language 的适配器 id），不是包的语言。
  // 这一条曾经写成 `gpu.languages.includes(SHARED_GPU_PACKAGE_PORT.language)`（即 'python'），
  // 把两条轴混成了一条；等 capabilitySupportsLanguage 真被生产调用时，比较永远不成立，
  // 每个 Mission 都会被拒。这里改成核对真正的跨模块不变量：登记表声称覆盖的每一个语言
  // 都必须是适配表里真实存在的 id。
  ok(gpu.languages.length > 0 && gpu.languages.every((language) => isKnownOperatorLanguage(language)),
    'every language the registry claims must be a real operator-language adapter id');
  // 取平台真正的默认实现语言，不写死字面量：登记表必须覆盖它，否则未声明语言的 Mission
  // （也就是历史默认那批）会被自己的准入检查拒掉。
  ok(gpu.languages.includes(normalizeOperatorLanguage(undefined).id), 'the verified backend must cover the platform default implementation language');
  ok(!gpu.languages.includes(SHARED_GPU_PACKAGE_PORT.language),
    'the package bridge language is a different axis and must not be conflated with implementation-language coverage');

  // --- 3. Lookups: unregistered and unverified are different answers. -----
  assert.equal(findTargetCapability('no-such-environment'), null);
  checks += 1;
  for (const id of UNVERIFIED_IDS) {
    const availability = targetCapabilityAvailability(id);
    assert.equal(availability.registered, true);
    assert.equal(availability.available, false);
    assert.equal(availability.reason, CAPABILITY_UNAVAILABLE_REASONS.NO_TARGET_MACHINE);
    assert.equal(availability.capability.verification, CAPABILITY_VERIFICATION.UNVERIFIED);
    checks += 1;
  }
  const unknown = targetCapabilityAvailability('no-such-environment');
  assert.deepEqual({ registered: unknown.registered, available: unknown.available, reason: unknown.reason }, { registered: false, available: false, reason: 'unregistered' });
  checks += 1;
  assert.throws(() => resolveTargetCapability('no-such-environment'), (error) => error.code === 'TARGET_CAPABILITY_UNKNOWN');
  checks += 1;

  // --- 4. Assertions keep the two answers apart. --------------------------
  assert.equal(assertTargetCapabilityAvailable(SHARED_GPU_ENVIRONMENT_ID).id, gpu.id);
  checks += 1;
  for (const id of UNVERIFIED_IDS) {
    assert.throws(() => assertTargetCapabilityAvailable(id), (error) => error.code === 'TARGET_CAPABILITY_UNVERIFIED' && error.details.reason === 'no_target_machine');
    checks += 1;
  }
  assert.throws(() => assertTargetCapabilityAvailable('no-such-environment'), (error) => error.code === 'TARGET_CAPABILITY_UNKNOWN');
  checks += 1;
  ok(capabilitySupportsLanguage(SHARED_GPU_ENVIRONMENT_ID, normalizeOperatorLanguage(undefined).id), 'the verified contract must expose its language support');
  // 「支持这个语言」必须蕴含「这台机器真能跑」：未验证的后端即使名字对得上也不能回答 true。
  for (const id of UNVERIFIED_IDS) {
    ok(!capabilitySupportsLanguage(id, normalizeOperatorLanguage(undefined).id), `an unverified capability (${id}) must not report language support`);
  }
  // Implemented/installed Triton is not a static machine-verification claim.
  // The runtime must obtain its exact supervised weak qualification separately.
  ok(!capabilitySupportsLanguage(SHARED_GPU_ENVIRONMENT_ID, 'triton'), 'the verified backend must not claim a language it cannot run');

  // --- 5. The production environment resolver refuses unverified targets --
  // and never substitutes the verified one.
  let probes = 0;
  const probeDouble = async () => {
    probes += 1;
    return { environment: { id: SHARED_GPU_ENVIRONMENT_ID, digest: contentDigest('probe'), target: SHARED_GPU_TARGET, isolation: { kind: 'shared-host-gpu', enforced: false }, policy: { allowSharedHostGpu: true, packageBoundary: 'adapter-enforced' } } };
  };
  const resolver = createSharedGpuEnvironmentResolver({ probe: probeDouble, probeOptions: {} });
  for (const id of UNVERIFIED_IDS) {
    await rejects(() => resolver.resolve(id), 'PACKAGE_ENVIRONMENT_UNVERIFIED');
    await rejects(() => resolver.resolve(id, { refresh: true }), 'PACKAGE_ENVIRONMENT_UNVERIFIED');
  }
  ok(probes === 0, 'an unverified target must not start a runtime probe at all');
  const resolved = await resolver.resolve(SHARED_GPU_ENVIRONMENT_ID);
  assert.equal(resolved.id, SHARED_GPU_ENVIRONMENT_ID);
  ok(probes === 1, 'the verified target is still probed exactly once');

  // --- 6. The package boundary inherits the refusal. ----------------------
  const store = createExecutionPackageStore({
    rootDir: path.join(tempRoot, 'store'), environments: resolver,
    adapters: { [SHARED_GPU_PACKAGE_ADAPTER.id]: { ...SHARED_GPU_PACKAGE_ADAPTER, prepare: async () => ({ status: 'ready' }), verifyPreparedArtifact: async () => ({ valid: true }) } },
  });
  await rejects(() => store.assemble({
    language: 'python', adapter: SHARED_GPU_PACKAGE_ADAPTER, environmentId: 'ascend-npu',
    binding: { missionId: 'm1', workspaceId: 'w1', candidateId: 'c1', candidateDigest: contentDigest('candidate') },
    candidateEntrypoint: 'run.py', candidateFiles: { 'run.py': 'print(1)\n' },
    acceptance: { entrypoint: 'oracle.py', files: { 'oracle.py': '# oracle\n' }, testSpec: { cases: [] }, semanticDigest: contentDigest('spec') },
  }), 'PACKAGE_ENVIRONMENT_UNVERIFIED');
  ok(probes === 1, 'a package for an unverified target must not reach the runtime probe');

  // --- 7. The listing is a copy, not the registry itself. -----------------
  const listing = listTargetCapabilities();
  listing[0].available = false;
  assert.equal(resolveTargetCapability(SHARED_GPU_ENVIRONMENT_ID).available, true, 'callers must not be able to mutate the registry');
  checks += 1;
} finally {
  await rm(tempRoot, { recursive: true, force: true }).catch(() => {});
}

console.log(`[target-capability] ${checks} capability registration and unverified-refusal checks passed (probe double; no GPU, driver or network)`);
