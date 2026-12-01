// Real Python + existing local supervisor/serial queue + public feedback service.
// No Agent, model, GPU, network, synthetic execution receipt or fake timing.
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, rename, link } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { contentDigest, canonicalJson } from '../client-runtime/execution-package-contract.mjs';
import { createCpuExperienceVerifier } from '../client-runtime/cpu-execution-evidence.mjs';
import { createOperatorTestQueue } from '../client-runtime/operator-test-queue.mjs';
import { createRoundExperienceService } from '../client-runtime/application/round-experience-service.mjs';
import { createExperienceService } from '../client-runtime/application/experience-service.mjs';
import { emptyExperienceStore } from '../client-runtime/experience-contract.mjs';

test('actual CPU source/result/owner feeds only observed development experience', { timeout: 30_000 }, async t => {
  const root = await mkdtemp(path.join(os.tmpdir(), 'operator-cpu-evidence-'));
  const savedEnvironment = { ...process.env };
  let queue, client, native;
  try {
    Object.assign(process.env, { OPERATOR_TEST_BACKEND: 'local-c500', OPERATOR_LOCAL_CPU: '1',
      OPERATOR_HARDWARE_DISABLED: '1', OPERATOR_LOCAL_C500_DIR: path.join(root, 'tasks'), OPERATOR_RUNTIME_DIR: root });
    for (const key of ['OPERATOR_LOCAL_C500_COMMAND', 'OPERATOR_LOCAL_C500_MOCK', 'OPERATOR_LOCAL_C500_SIMULATION', 'OPERATOR_PROCESS_BOUNDARY']) delete process.env[key];
    const imported = await import('../client-runtime/local-c500-service-client.mjs?cpu-evidence=' + Date.now());
    client = imported.createLocalC500ServiceClient();
    assert.equal(imported.localC500Config.publishable, false);
    queue = createOperatorTestQueue({ serviceClient: client, filePath: path.join(root, 'queue.jsonl') });
    // Match the runner contract's measurable CPU fixture without changing output.
    const candidate = [
      'def run(inputs):',
      '    checksum = 0',
      '    for value in range(256):',
      '        checksum += value',
      '    assert checksum == 32640',
      '    return inputs',
      '',
    ].join('\n');
    const oracle = 'def reference(inputs):\n    return inputs\ndef get_test_cases():\n    return [{"name":"one","category":"normal","inputs":{"x":[1.0]}}]\ndef get_benchmark_inputs():\n    return [{"name":"primary","inputs":{"x":[2.0]}}]\n';
    const spec = { schemaVersion: 'operator-studio.test-spec/v1',
      correctness: { requestedCases: 1, requiredCategories: ['normal'], atol: 0, rtol: 0, requireNamedCases: true,
        tensors: { inputs: [{ name: 'x', dtype: 'float64', shape: ['N'] }] } },
      benchmark: { requiredProfiles: ['primary'], primaryProfile: 'primary', warmup: 0, repeats: 3,
        shapes: [{ name: 'primary', dims: { N: 1 }, inputShapes: { x: [1] } }] } };
    const semanticBinding = { semanticSnapshotId: 'semantic-cpu', semanticDigest: contentDigest('frozen CPU semantic task'),
      testSpecDigest: contentDigest(canonicalJson(spec)), oracleDigest: contentDigest(oracle), baselineDigest: contentDigest(oracle) };
    const request = { missionId: 'MIS_CPU_PROOF', workspaceId: 'MIS_CPU_PROOF', requestId: 'run-cpu-proof', purpose: 'candidate',
      operator: 'identity-cpu', candidate: { id: 'candidate-01', digest: contentDigest('original host diff'), sourceRunId: null },
      hardware: ['CPU'], metric: 'latency_p50', runPy: candidate, oracleRunPy: oracle, implementationFiles: { 'dependency.py': 'VALUE = 3\n' },
      matrix: { environments: ['CPU'], correctnessCases: 1, warmup: 0, repeats: 3, testSpec: spec }, semanticBinding,
      limits: { timeoutSeconds: 15 } };
    let queued = await queue.submit(request);
    const stopAt = Date.now() + 15_000;
    while (!['completed', 'failed', 'cancelled'].includes(queued.status) && Date.now() < stopAt) {
      await queue.process();
      queued = await queue.readTask(queued.taskId);
      await new Promise(resolve => setTimeout(resolve, 25));
    }
    assert.equal(queued.status, 'completed', JSON.stringify(queued));
    assert.equal(queued.resourceRelease.confirmed, true);
    native = queued.remoteTaskId;
    const directory = path.join(root, 'tasks', native);
    const proof = await client.verifyRecordedCpuExecution({ taskId: native });
    assert.equal(proof.verified, true, JSON.stringify({ queued, proof }));
    assert.equal(proof.evidence.executionMode, 'cpu');
    assert.equal(proof.evidence.liveHardware, false);
    const originalBytes = await readFile(path.join(directory, 'execution-input-task.json'));
    assert.equal(queued.result.environment.taskContentDigest, contentDigest(originalBytes));
    assert.notDeepEqual(await readFile(path.join(directory, 'task.json')), originalBytes, 'mutable terminal task is not the original input');
    const mission = { id: request.missionId, projectId: 'PROJ_CPU_PROOF', hardware: ['cpu'], operator: 'identity-cpu', tags: [] };
    const state = { activeMissionId: mission.id, agent: { runId: null, status: 'idle' }, runHistory: [], iterationStats: { round: 0 },
      benchmark: { status: 'complete', purpose: 'candidate', testTaskId: queued.taskId,
      remoteTaskId: native, runId: request.requestId, candidate: request.candidate, matrix: request.matrix, semanticBinding,
      result: queued.result, resourceRelease: queued.resourceRelease } };
    const verifier = createCpuExperienceVerifier({ readTask: id => queue.readTask(id), verifyRecordedCpuExecution: args => client.verifyRecordedCpuExecution(args) });
    let store = emptyExperienceStore(), count = 0;
    const experience = createExperienceService({ repository: { read: async () => structuredClone(store), transact: async fn => {
      const draft = structuredClone(store), result = fn(draft); if (result.changed) { draft.revision++; store = draft; } return structuredClone(result.result);
    } }, now: () => new Date().toISOString(), createId: () => 'cpu-observation-' + (++count) });
    const round = createRoundExperienceService({ experienceService: experience, resolveAccess: () => ({ projectId: mission.projectId, allowedProjectIds: [] }),
      verifyObservationEvidence: verifier, timers: { setTimeout, clearTimeout } });
    await t.test('public collect records actual CPU observation and retries idempotently', async () => {
      const recorded = await round.collect({ state, mission });
      assert.equal(recorded.recorded, 1, JSON.stringify(recorded));
      const item = recorded.records[0].experience;
      assert.deepEqual(item.verification, { status: 'observed', evidenceClass: 'cpu-development', publishable: false });
      assert.equal(item.evidence.hardware, 'cpu');
      assert.match(item.content, /unknown cross-run stability and causal effect/u);
      assert.equal((await round.collect({ state, mission })).existing, 1);
      assert.equal(state.agent.runId, null);
      assert.deepEqual(state.runHistory, []);
      assert.equal(state.iterationStats.round, 0);
      assert.equal(state.iterationStats.roundBudget, undefined, 'trusted CPU feedback does not invent an Agent round or clock');
      assert.equal(state.benchmark.candidate.sourceRunId, null);
    });
    const verify = () => verifier({ state, mission, observation: { evidence: queued.result.experienceEvidence } });
    const corrupt = async (name, transform) => {
      const filename = path.join(directory, name), bytes = await readFile(filename);
      try { await writeFile(filename, transform(bytes)); assert.equal((await verify()).verified, false, name); }
      finally { await writeFile(filename, bytes); }
    };
    for (const name of ['run.py', 'oracle.py', 'dependency.py']) await t.test(name + ' tampering rejects feedback', async () => {
      await corrupt(name, bytes => Buffer.concat([bytes, Buffer.from('\n# changed\n')]));
    });
    await t.test('input snapshot tampering rejects feedback', async () => corrupt('execution-input-task.json', bytes => Buffer.concat([bytes, Buffer.from(' ')])));
    await t.test('specification and execution identity tampering reject feedback', async () => {
      await corrupt('execution-input-task.json', bytes => { const v = JSON.parse(bytes); v.payload.matrix.testSpec.benchmark.repeats++; return JSON.stringify(v); });
      const altered = structuredClone(state); altered.benchmark.runId = 'other-run';
      assert.equal((await verifier({ state: altered, mission, observation: { evidence: queued.result.experienceEvidence } })).verified, false);
    });
    await t.test('raw result and environment tampering reject feedback', async () => {
      await corrupt('result.json', bytes => { const v = JSON.parse(bytes); v.benchmark[0].value *= 2; return JSON.stringify(v); });
      await corrupt('result.json', bytes => { const v = JSON.parse(bytes); v.environment.hardware.python = 'changed'; return JSON.stringify(v); });
    });
    await t.test('old input without original snapshot remains unavailable', async () => {
      const original = path.join(directory, 'execution-input-task.json');
      await rename(original, original + '.retained');
      try { assert.equal((await verify()).verified, false); } finally { await rename(original + '.retained', original); }
    });
    await t.test('unreleased or wrong owner terminal receipts reject feedback', async () => {
      await corrupt('execution-exit.json', bytes => { const v = JSON.parse(bytes); v.resourceRelease.confirmed = false; return JSON.stringify(v); });
      await corrupt('execution-exit.json', bytes => { const v = JSON.parse(bytes); v.ownerId = 'other-owner'; return JSON.stringify(v); });
    });
    await t.test('linked original input cannot supply a proof', async () => {
      const filename = path.join(directory, 'execution-input-task.json'), alias = filename + '.link';
      await link(filename, alias);
      try { assert.equal((await verify()).verified, false); } finally { await rm(alias); }
    });
    await t.test('simulation, mock and custom configuration have no host verification capability', async () => {
      for (const [key, value] of [['OPERATOR_LOCAL_C500_SIMULATION', '1'], ['OPERATOR_LOCAL_C500_MOCK', '1'], ['OPERATOR_LOCAL_C500_COMMAND', 'python arbitrary.py']]) {
        process.env[key] = value;
        try {
          const other = await import('../client-runtime/local-c500-service-client.mjs?cpu-rejected=' + key);
          assert.equal(other.createLocalC500ServiceClient().verifyRecordedCpuExecution, undefined);
        } finally { delete process.env[key]; }
      }
    });
    await t.test('CPU flag cannot admit a hardware-disabled dedicated backend', async () => {
      process.env.OPERATOR_TEST_BACKEND = 'local-metax-c500';
      try {
        const mixed = await import('../client-runtime/local-c500-service-client.mjs?cpu-mixed-disabled');
        // Labelled resolver/qualification doubles cannot create a hardware
        // process: the existing disabled guard must stop before runner spawn.
        const backend = mixed.createLocalC500ServiceClient({ packageResolver: async payload => payload,
          inspectEnvironmentFailure: async () => null });
        assert.equal(backend.verifyRecordedCpuExecution, undefined);
        const submitted = await backend.submit({ ...request, requestId: 'mixed-disabled',
          packageDigest: contentDigest('CPU admission double'), admissionId: 'cpu-double-admission' });
        const stopped = await backend.advance(submitted.taskId);
        assert.equal(stopped.status, 'failed');
        assert.equal(stopped.resourceRelease.confirmed, true);
        const raw = JSON.parse(await readFile(path.join(root, 'tasks', stopped.taskId, 'result.json'), 'utf8'));
        assert.equal(raw.error.code, 'LOCAL_C500_HARDWARE_DISABLED');
        await assert.rejects(readFile(path.join(root, 'tasks', stopped.taskId, 'execution-config.json')), { code: 'ENOENT' });
      } finally { process.env.OPERATOR_TEST_BACKEND = 'local-c500'; }
    });
    assert.equal((await verify()).verified, true, 'negative checks leave original evidence intact');
  } finally {
    if (native && client) {
      const end = await client.get(native);
      if (end.resourceRelease?.confirmed !== true) await client.cancel(native, { reason: 'cpu-test-cleanup' });
    }
    await queue?.dispose?.();
    for (const key of Object.keys(process.env)) if (!(key in savedEnvironment)) delete process.env[key];
    Object.assign(process.env, savedEnvironment);
    await rm(root, { recursive: true, force: true, maxRetries: 3, retryDelay: 50 });
  }
});
