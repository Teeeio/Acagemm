// Contract + filesystem-adapter tests; no Agent, network, workflow, or hardware execution.
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createExperienceRepository } from '../client-runtime/experience-repository.mjs';
import { createExperienceService } from '../client-runtime/application/experience-service.mjs';
import { EXPERIENCE_LIMITS, validateExperienceContext, formatExperienceContext } from '../client-runtime/experience-contract.mjs';
import { WIKI_SELECTION_POLICY_VERSION } from '../client-runtime/experience-selection.mjs';

const scratch = await fs.mkdtemp(path.join(os.tmpdir(), 'operator-experience-test-'));
let sequence = 0;
let time = '2026-09-07T12:00:00.000Z';
const roots = [];
const digest = (letter = 'a') => letter.repeat(64);
const makeService = (rootDir, filesystem, verifySharedMaterials) => createExperienceService({
  repository: createExperienceRepository({ rootDir, ...(filesystem ? { filesystem } : {}) }),
  now: () => time,
  createId: () => `EXP_${++sequence}`,
  ...(verifySharedMaterials === undefined ? {} : { verifySharedMaterials }),
});
const setup = async (name, verifySharedMaterials) => {
  const rootDir = path.join(scratch, name);
  roots.push(rootDir);
  return { rootDir, service: makeService(rootDir, undefined, verifySharedMaterials), file: path.join(rootDir, 'experiences.json') };
};
const human = (overrides = {}) => ({
  projectId: 'project-a', visibility: 'project', title: 'Check reductions',
  content: 'Treat this as a suggestion; compare against the reference.', author: 'tester',
  scope: { operator: 'reduce_sum', hardware: ['cpu'], dtype: ['float32'], tags: ['reduction'], shape: { rank: 2 } },
  ...overrides,
});
const evidence = (overrides = {}) => ({
  missionId: 'mission-one', candidateId: 'candidate-one', runId: 'run-one',
  patchDigest: digest('a'), packageDigest: digest('b'), environmentDigest: digest('c'), acceptanceDigest: digest('d'),
  hardware: 'cpu', executionMode: 'cpu', outcome: 'passed', operation: 'correctness', ...overrides,
});
const observation = (overrides = {}) => human({
  title: 'CPU correctness outcome', content: 'CPU reference comparison passed.',
  evidence: evidence(), evidenceRefs: ['artifacts/run-one/result.json'], ...overrides,
});
const query = (overrides = {}) => ({
  projectId: 'project-a', missionId: 'next-mission', roundId: 'round-2',
  scope: { operator: 'reduce_sum', hardware: ['cpu'], dtype: ['float32'], tags: ['reduction'], shape: { rank: 2, length: 128 } },
  ...overrides,
});
const rejectsCode = (fn, code) => assert.rejects(fn, (error) => error.code === code);
let passed = 0;
const test = async (name, run) => { await run(); passed++; console.log(`PASS ${name}`); };

try {
  await test('dependencies and absolute storage root are explicit', async () => {
    assert.throws(() => createExperienceRepository({ rootDir: 'relative' }), /rootDir/);
    assert.throws(() => createExperienceService({}), /repository/);
    assert.throws(() => createExperienceService({ repository: { read() {}, transact() {} } }), /now/);
  });

  await test('empty reads do not create storage and human advice stays unverified', async () => {
    const { service, rootDir } = await setup('human');
    assert.deepEqual((await service.read(null, { projectId: 'project-a' })).experiences, []);
    await assert.rejects(fs.stat(rootDir), { code: 'ENOENT' });
    const created = await service.create(human());
    assert.equal(created.created, true);
    assert.equal(created.experience.source, 'human');
    assert.equal(created.experience.kind, 'guidance');
    assert.equal(created.experience.version, 1);
    assert.deepEqual(created.experience.verification, { status: 'unverified', evidenceClass: 'human-guidance', publishable: false });
    const context = await service.retrieve(query());
    assert.equal(context.items[0].useAs, 'suggestion');
    assert.equal(context.missionId, 'next-mission');
    assert.equal(context.items[0].id, created.experience.id);
    assert.ok(Object.isFrozen(context));
    assert.ok(Object.isFrozen(context.items[0].scope.shape));
    assert.throws(() => { context.items[0].content = 'modified'; }, TypeError);
    created.experience.content = 'caller-owned mutation';
    assert.notEqual((await service.read(created.experience.id, { projectId: 'project-a' })).experience.content, 'caller-owned mutation');
  });

  await test('versions are append-only and an old round context does not change', async () => {
    const { service } = await setup('versions');
    const { experience } = await service.create(human());
    const before = await service.retrieve(query());
    time = '2026-09-07T12:01:00.000Z';
    const updated = await service.update(experience.id, { content: 'Revised advice', confidence: 'high' }, { projectId: 'project-a', expectedVersion: 1 });
    assert.equal(updated.experience.version, 2);
    assert.equal(updated.experience.createdAt, experience.createdAt);
    assert.equal(updated.experience.verification.status, 'unverified');
    assert.equal((await service.read(experience.id, { projectId: 'project-a', version: 1 })).experience.content, experience.content);
    assert.equal(before.items[0].version, 1);
    assert.equal((await service.retrieve(query())).items[0].version, 2);
    assert.deepEqual((await service.retrieve(query({ versions: { [experience.id]: 1 } }))).items, []);
    await rejectsCode(() => service.update(experience.id, { content: 'Lost update' }, { projectId: 'project-a', expectedVersion: 1 }), 'EXPERIENCE_VERSION_CONFLICT');
    await rejectsCode(() => service.update(experience.id, { content: 'No version' }, { projectId: 'project-a' }), 'EXPERIENCE_INVALID');
  });

  await test('scope, expiry, lifecycle, and project authorization filter retrieval', async () => {
    const { service } = await setup('filter');
    await service.create(human());
    await service.create(human({ scope: { operator: 'matmul' } }));
    await service.create(human({ scope: { hardware: ['c550'] } }));
    await service.create(human({ scope: { dtype: ['float16'] } }));
    await service.create(human({ scope: { shape: { rank: 3 } } }));
    await service.create(human({ scope: { tags: ['other'] } }));
    await service.create(human({ expiresAt: '2026-09-01T00:00:00.000Z' }));
    for (const status of ['archived', 'invalidated', 'conflicted']) {
      const { experience } = await service.create(human());
      await service.update(experience.id, { status }, { projectId: 'project-a', expectedVersion: 1 });
    }
    const shared = await service.create(human({ projectId: 'project-b', visibility: 'shared' }));
    await service.create(human({ projectId: 'project-b', visibility: 'project' }));
    assert.equal((await service.retrieve(query())).items.length, 1);
    assert.equal((await service.retrieve(query({ allowedProjectIds: ['project-b'] }))).items.length, 2);
    await rejectsCode(() => service.read(shared.experience.id, { projectId: 'project-a' }), 'EXPERIENCE_NOT_FOUND');
    assert.equal((await service.read(shared.experience.id, { projectId: 'project-a', allowedProjectIds: ['project-b'] })).experience.projectId, 'project-b');
    await rejectsCode(() => service.update(shared.experience.id, { content: 'Unauthorized' }, { projectId: 'project-a', expectedVersion: 1 }), 'EXPERIENCE_NOT_FOUND');
    await rejectsCode(() => service.retrieve({ missionId: 'm', roundId: 'r', scope: {} }), 'EXPERIENCE_INVALID');
  });

  await test('structured shape arrays retain repeated dimensions and require exact array matches', async () => {
    const { service } = await setup('shape-arrays');
    const created = await service.create(human({ scope: { shape: { dimensions: [128, 128] } } }));
    assert.deepEqual(created.experience.scope.shape.dimensions, [128, 128]);
    assert.equal((await service.retrieve(query({ scope: { shape: { dimensions: [128, 128] } } }))).items.length, 1);
    assert.equal((await service.retrieve(query({ scope: { shape: { dimensions: [128] } } }))).items.length, 0);
  });

  await test('execution observations bind all credentials and never authorize GPU publication', async () => {
    const { service } = await setup('observations');
    const cpu = await service.recordObservation(observation());
    assert.equal(cpu.experience.source, 'execution');
    assert.equal(cpu.experience.kind, 'observation');
    assert.equal(cpu.experience.verification.evidenceClass, 'cpu-development');
    assert.equal(cpu.experience.verification.publishable, false);
    assert.equal(cpu.experience.evidence.liveHardware, false);
    assert.equal((await service.retrieve(query())).items[0].useAs, 'development-record');
    const gpu = await service.recordObservation(observation({ scope: { hardware: ['c550'] }, evidence: evidence({ runId: 'run-gpu', hardware: 'c550', executionMode: 'gpu' }) }));
    assert.equal(gpu.experience.verification.evidenceClass, 'hardware-observation');
    assert.equal(gpu.experience.verification.publishable, false);
    const simulation = await service.recordObservation(observation({ scope: { hardware: ['c550'] }, evidence: evidence({ runId: 'run-sim', hardware: 'c550', executionMode: 'simulation' }) }));
    assert.equal(simulation.experience.verification.evidenceClass, 'simulation');
    assert.equal(simulation.experience.verification.status, 'unverified');
    assert.equal(simulation.experience.evidence.liveHardware, false);
    for (const key of ['missionId', 'candidateId', 'runId', 'patchDigest', 'packageDigest', 'environmentDigest', 'acceptanceDigest']) {
      const missing = evidence(); delete missing[key];
      await rejectsCode(() => service.recordObservation(observation({ evidence: missing })), 'EXPERIENCE_INVALID');
    }
    await rejectsCode(() => service.recordObservation(observation({ evidence: evidence({ hardware: 'c550' }) })), 'EXPERIENCE_INVALID');
    await rejectsCode(() => service.recordObservation(observation({ scope: { hardware: ['c550'] } })), 'EXPERIENCE_INVALID');
    await rejectsCode(() => service.recordObservation(observation({ evidence: evidence({ liveHardware: true }) })), 'EXPERIENCE_INVALID');
    await rejectsCode(() => service.update(cpu.experience.id, { content: 'Changed measured outcome' }, { projectId: 'project-a', expectedVersion: 1 }), 'EXPERIENCE_INVALID');
  });

  await test('same evidence is idempotent across instances and changed evidence conflicts', async () => {
    const { service, rootDir, file } = await setup('idempotency');
    const another = makeService(rootDir);
    assert.deepEqual(await service.inspectObservation(observation()), { status: 'absent' });
    await assert.rejects(fs.stat(file), { code: 'ENOENT' }, 'read-only inspection never creates storage');
    const results = await Promise.all([service.recordObservation(observation()), another.recordObservation(observation())]);
    assert.equal(results.filter((result) => result.created).length, 1);
    assert.equal(results[0].experience.id, results[1].experience.id);
    assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).revision, 1);
    const unchanged = await fs.readFile(file, 'utf8');
    const inspected = await another.inspectObservation(observation());
    assert.equal(inspected.status, 'recorded');
    assert.equal(inspected.experience.id, results[0].experience.id);
    await rejectsCode(() => another.inspectObservation(observation({ content: 'Incompatible interpretation' })), 'EXPERIENCE_EVIDENCE_CONFLICT');
    assert.equal(await fs.readFile(file, 'utf8'), unchanged);
    await rejectsCode(() => service.recordObservation(observation({ evidence: evidence({ packageDigest: digest('e') }) })), 'EXPERIENCE_EVIDENCE_CONFLICT');
    await rejectsCode(() => service.recordObservation(observation({ content: 'Incompatible interpretation' })), 'EXPERIENCE_EVIDENCE_CONFLICT');
    assert.equal(await fs.readFile(file, 'utf8'), unchanged);
    await service.update(results[0].experience.id, { status: 'archived' }, { projectId: 'project-a', expectedVersion: 1 });
    const retry = await another.recordObservation(observation());
    assert.equal(retry.created, false);
    assert.equal(retry.experience.status, 'archived');
    assert.equal((await service.inspectObservation(observation())).experience.status, 'archived', 'recovery never reactivates invalidated/archived learning');
    assert.equal(JSON.parse(await fs.readFile(file, 'utf8')).revision, 2);
  });

  await test('recovery inspection waits for an in-flight atomic write without appending', async () => {
    const { rootDir, file } = await setup('inspection-during-write');
    let signalRename, releaseRename;
    const entered = new Promise(resolve => { signalRename = resolve; });
    const released = new Promise(resolve => { releaseRename = resolve; });
    const writer = makeService(rootDir, { ...fs, rename: async (...args) => {
      signalRename(); await released; return fs.rename(...args);
    } });
    const writing = writer.recordObservation(observation());
    await entered;
    let inspected = false;
    const inspecting = makeService(rootDir).inspectObservation(observation()).then(result => { inspected = true; return result; });
    try {
      await new Promise(resolve => setImmediate(resolve));
      assert.equal(inspected, false, 'an uncommitted write must not be reported absent');
    } finally { releaseRename(); }
    const [written, found] = await Promise.all([writing, inspecting]);
    assert.equal(found.status, 'recorded');
    assert.equal(found.experience.id, written.experience.id);
    const store = JSON.parse(await fs.readFile(file, 'utf8'));
    assert.equal(store.revision, 1);
    assert.equal(store.records.length, 1);
  });

  await test('process-wide transactions serialize independent repository instances', async () => {
    const { service, rootDir } = await setup('concurrent');
    const another = makeService(rootDir);
    const values = await Promise.all(Array.from({ length: 12 }, (_, index) => (index % 2 ? service : another).create(human({ title: `Entry ${index}` }))));
    assert.equal((await service.read(null, { projectId: 'project-a' })).experiences.length, 12);
    const id = values[0].experience.id;
    const updates = await Promise.allSettled([service, another].map((api) => api.update(id, { content: 'Concurrent change' }, { projectId: 'project-a', expectedVersion: 1 })));
    assert.equal(updates.filter((result) => result.status === 'fulfilled').length, 1);
    assert.equal(updates.find((result) => result.status === 'rejected').reason.code, 'EXPERIENCE_VERSION_CONFLICT');
  });

  await test('strict input whitelist, bounded values, unsafe keys, and paths are rejected', async () => {
    const { service } = await setup('inputs');
    for (const extra of [{ verification: { status: 'verified' } }, { source: 'execution' }, { path: '../outside' }, { id: '../bad' }, { content: 'x'.repeat(EXPERIENCE_LIMITS.content + 1) }, { visibility: 'public' }, { projectId: '../project' }]) {
      await rejectsCode(() => service.create(human(extra)), 'EXPERIENCE_INVALID');
    }
    await rejectsCode(() => service.create(human({ scope: JSON.parse('{"__proto__":{"polluted":true}}') })), 'EXPERIENCE_INVALID');
    await rejectsCode(() => service.create(human({ scope: { shape: JSON.parse('{"constructor":{"prototype":{"polluted":true}}}') } })), 'EXPERIENCE_INVALID');
    await rejectsCode(() => service.create(human({ scope: { shape: { matrix: Array.from({ length: 32 }, () => Array(32).fill(1)) } } })), 'EXPERIENCE_INVALID');
    const getter = human(); Object.defineProperty(getter, 'content', { enumerable: true, get() { throw new Error('getter executed'); } });
    await rejectsCode(() => service.create(getter), 'EXPERIENCE_INVALID');
    assert.equal({}.polluted, undefined);
    await rejectsCode(() => service.retrieve(query({ limit: EXPERIENCE_LIMITS.contextItems + 1 })), 'EXPERIENCE_INVALID');
  });

  await test('corruption is explicit and never silently replaced by an empty store', async () => {
    const { service, file, rootDir } = await setup('corrupt');
    await fs.mkdir(rootDir);
    for (const broken of ['{not json', '{"schemaVersion":99,"revision":0,"records":[]}', '{"schemaVersion":1,"revision":0,"records":[],"__proto__":{}}']) {
      await fs.writeFile(file, broken);
      await rejectsCode(() => service.read(null, { projectId: 'project-a' }), 'EXPERIENCE_STORE_CORRUPT');
      await rejectsCode(() => service.create(human()), 'EXPERIENCE_STORE_CORRUPT');
      assert.equal(await fs.readFile(file, 'utf8'), broken);
    }
  });

  await test('failed atomic replacement preserves prior bytes and cleans temporary files', async () => {
    const { service, file, rootDir } = await setup('atomic');
    await service.create(human());
    const before = await fs.readFile(file, 'utf8');
    const failing = makeService(rootDir, { ...fs, rename: async () => { throw Object.assign(new Error('injected rename failure'), { code: 'EIO' }); } });
    await rejectsCode(() => failing.create(human()), 'EXPERIENCE_STORE_WRITE_FAILED');
    assert.equal(await fs.readFile(file, 'utf8'), before);
    assert.deepEqual(await fs.readdir(rootDir), ['experiences.json']);
    await service.create(human());
    assert.equal((await service.read(null, { projectId: 'project-a' })).experiences.length, 2);
  });

  await test('repository transactions cannot rewrite history or commit asynchronous/no-op mutations', async () => {
    const { service, rootDir, file } = await setup('transaction-contract');
    await service.create(human());
    const repository = createExperienceRepository({ rootDir });
    const before = await fs.readFile(file, 'utf8');
    await rejectsCode(() => repository.transact((draft) => {
      draft.records[0].content = 'Rewritten history';
      return { changed: true, result: null };
    }), 'EXPERIENCE_HISTORY_CONFLICT');
    await assert.rejects(repository.transact((draft) => { draft.records.pop(); return { changed: false, result: null }; }), /no-op/);
    await assert.rejects(repository.transact(async () => ({ changed: true, result: null })), /synchronously/);
    assert.equal(await fs.readFile(file, 'utf8'), before);
    assert.equal((await repository.read()).revision, 1);
  });

  await test('storage root junctions cannot redirect writes outside the injected root', async () => {
    const destination = path.join(scratch, 'junction-target');
    const link = path.join(scratch, 'junction-root');
    await fs.mkdir(destination);
    await fs.symlink(destination, link, process.platform === 'win32' ? 'junction' : 'dir');
    const service = makeService(path.join(link, 'nested'));
    await rejectsCode(() => service.create(human()), 'EXPERIENCE_STORAGE_PATH_INVALID');
    assert.deepEqual(await fs.readdir(destination), []);
  });

  await test('context limits do not return partial claims or mutate persisted records', async () => {
    const { service } = await setup('limits');
    await Promise.all(Array.from({ length: 10 }, (_, index) => service.create(human({ title: `Bound ${index}`, content: 'x'.repeat(EXPERIENCE_LIMITS.content) }))));
    const context = await service.retrieve(query({ limit: EXPERIENCE_LIMITS.contextItems }));
    assert.ok(Buffer.byteLength(JSON.stringify(context)) <= EXPERIENCE_LIMITS.contextBytes);
    assert.ok(context.items.length > 0 && context.items.length < 10);
    assert.ok(context.items.every((item) => item.content.length === EXPERIENCE_LIMITS.content));
    assert.equal((await service.read(null, { projectId: 'project-a' })).experiences.length, 10);
  });


  // Hardware labels below are synthetic record data. No GPU or verifier runs.
  const typedScope = { operator: 'reduce_sum', hardware: ['nvidia-gpu'], architecture: ['sm86'], dtype: ['float32'], shape: { M: 8, N: 32 } };
  const variants = ['legacy', 'policy'].flatMap(mode => ['retrieve', 'retrieveWithSelection'].map(port => ({ mode, port })));
  const typedObservation = (id, scope, extra = {}) => observation({ scope, evidence: evidence({ hardware: 'nvidia-gpu', architecture: 'sm86', executionMode: 'gpu', runId: `typed-${id}` }), ...extra });
  const retrieveTyped = async (service, scope, { mode, port }, extra = {}) => {
    const request = query({ scope, limit: 7, ...extra,
      ...(mode === 'policy' ? { selection: { policyVersion: WIKI_SELECTION_POLICY_VERSION, features: [], target: { hardware: scope.hardware ?? [], architecture: scope.architecture ?? [], capabilities: [], software: [] } } } : {}) });
    const result = await service[port](request);
    return port === 'retrieve' ? { context: result, selection: null } : result;
  };
  await test('fresh hardware retrieval requires complete exact typed scope on both public ports and policies', async () => {
    const without = key => { const value = structuredClone(typedScope); delete value[key]; return value; };
    const cases = [
      ['complete', typedScope, typedScope, true],
      ['zero-and-reordered', { ...typedScope, shape: { M: 0, N: 32 } }, { ...typedScope, shape: { N: 32, M: 0 } }, true],
      ...['operator', 'dtype', 'shape'].flatMap(key => [
        [`record-missing-${key}`, without(key), typedScope, false],
        [`query-missing-${key}`, typedScope, without(key), false],
      ]),
      ...[
        ['unknown-dtype', { dtype: ['unknown'] }], ['mixed-dtype', { dtype: ['float32', 'float16'] }],
        ['empty-dtype', { dtype: [] }], ['empty-shape', { shape: {} }],
        ['nested', { shape: { dims: { N: 32 } } }], ['array', { shape: { N: [32] } }],
        ['negative', { shape: { N: -1 } }], ['unsafe', { shape: { N: Number.MAX_SAFE_INTEGER + 1 } }],
        ['fractional', { shape: { N: 1.5 } }], ['symbolic', { shape: { N: 'N' } }],
      ].flatMap(([name, change]) => [
        [`record-${name}`, { ...typedScope, ...change }, typedScope, false],
        [`query-${name}`, typedScope, { ...typedScope, ...change }, false],
      ]),
      ['partial-keys', typedScope, { ...typedScope, shape: { N: 32 } }, false],
      ['extra-keys', typedScope, { ...typedScope, shape: { M: 8, N: 32, K: 1 } }, false],
      ['different-value', typedScope, { ...typedScope, shape: { M: 8, N: 64 } }, false],
      ['different-dtype', typedScope, { ...typedScope, dtype: ['float16'] }, false],
      ['different-operator', typedScope, { ...typedScope, operator: 'matmul' }, false],
    ];
    for (const variant of variants) for (const [name, recordScope, queryScope, include] of cases) {
      const { service, file } = await setup(`typed-${variant.mode}-${variant.port}-${name}`);
      const row = (await service.recordObservation(typedObservation(name, recordScope))).experience;
      const before = await fs.readFile(file, 'utf8');
      const out = await retrieveTyped(service, queryScope, variant);
      assert.deepEqual(out.context.items.map(item => item.id), include ? [row.id] : [], `${variant.mode}/${variant.port}/${name}`);
      if (include) { assert.equal(out.context.items[0].useAs, 'observation'); assert.equal(out.context.items[0].verification.publishable, false); validateExperienceContext(out.context, {}, { fresh: true }); }
      assert.equal(await fs.readFile(file, 'utf8'), before, 'retrieval must not repair or broaden stored scope');
    }
  });
  await test('authorization lifecycle expiry and version pin precede unavailable hardware scope without leaking IDs', async () => {
    for (const variant of variants) for (const state of ['private', 'shared-unlisted', 'archived', 'expired', 'version-pinned']) {
      const { service } = await setup(`typed-priority-${variant.mode}-${variant.port}-${state}`, state === 'shared-unlisted' ? ({ record, materials }) => {
        // This one historical seed inherits the explicit result ref from observation().
        // Review exactly that synthetic record, never authorize other test writes.
        assert.equal(record.projectId, 'project-b'); assert.equal(record.visibility, 'shared'); assert.equal(record.source, 'execution'); assert.equal(record.kind, 'observation');
        assert.equal(record.evidence.runId, 'typed-shared-unlisted'); assert.equal(record.content, 'CPU reference comparison passed.');
        assert.deepEqual(record.evidenceRefs, ['artifacts/run-one/result.json']); assert.ok(JSON.stringify(materials).includes('artifacts/run-one/result.json'));
        return true;
      } : undefined);
      const unavailable = { hardware: ['nvidia-gpu'], architecture: ['sm86'] };
      const foreign = ['private', 'shared-unlisted'].includes(state);
      let row = (await service.recordObservation(typedObservation(state, unavailable, {
        ...(foreign ? { projectId: 'project-b', visibility: state === 'private' ? 'project' : 'shared' } : {}),
        ...(state === 'expired' ? { expiresAt: time } : {}),
      }))).experience;
      let extra = {};
      if (state === 'archived') row = (await service.update(row.id, { status: 'archived' }, { projectId: 'project-a', expectedVersion: 1 })).experience;
      if (state === 'version-pinned') { await service.update(row.id, { status: 'active' }, { projectId: 'project-a', expectedVersion: 1 }); extra = { versions: { [row.id]: 1 } }; }
      const out = await retrieveTyped(service, typedScope, variant, extra);
      assert.deepEqual(out.context.items, []);
      if (foreign) {
        assert.equal(JSON.stringify(out).includes(row.id), false);
        if (out.selection) assert.equal(out.selection.excludedUnauthorized, 1);
        await rejectsCode(() => service.read(row.id, { projectId: 'project-a' }), 'EXPERIENCE_NOT_FOUND');
      } else if (out.selection) assert.equal(out.selection.excluded.find(item => item.id === row.id)?.reason, { archived: 'inactive', expired: 'expired', 'version-pinned': 'version-pinned' }[state]);
    }
  });
  await test('hardware gaps do not fill quotas or change human CPU simulation useAs', async () => {
    for (const variant of variants) {
      const { service } = await setup(`typed-compatible-${variant.mode}-${variant.port}`);
      for (let index = 0; index < 8; index++) await service.recordObservation(typedObservation(`broad-${index}`, {}));
      const good = (await service.recordObservation(typedObservation('good', typedScope))).experience;
      const advice = (await service.create(human({ scope: { shape: { N: 32 } } }))).experience;
      const out = await retrieveTyped(service, typedScope, variant);
      assert.deepEqual(new Set(out.context.items.map(item => item.id)), new Set([good.id, advice.id]));
      assert.equal(out.context.items.find(item => item.id === advice.id).useAs, 'suggestion');
      for (const [mode, hardware] of [['cpu', 'cpu'], ['simulation', 'c550']]) {
        const isolated = await setup(`typed-compatible-${variant.mode}-${variant.port}-${mode}`);
        const row = (await isolated.service.recordObservation(observation({ scope: {}, evidence: evidence({ hardware, executionMode: mode, runId: `compat-${mode}` }) }))).experience;
        const found = await retrieveTyped(isolated.service, { ...typedScope, hardware: [hardware], architecture: [] }, variant);
        assert.equal(found.context.items[0].id, row.id); assert.equal(found.context.items[0].useAs, 'development-record'); assert.equal(found.context.items[0].verification.publishable, false);
      }
      let getterCalls = 0; const bad = query({ scope: structuredClone(typedScope) });
      Object.defineProperty(bad.scope, 'dtype', { enumerable: true, get() { getterCalls++; return ['float32']; } });
      await rejectsCode(() => service[variant.port](bad), 'EXPERIENCE_INVALID'); assert.equal(getterCalls, 0);
    }
  });
  await test('canonical old hardware context remains historical while fresh checks reject it and invalid options', async () => {
    const { context } = JSON.parse(await fs.readFile(new URL('./fixtures/historical-untyped-hardware-selection.json', import.meta.url), 'utf8'));
    const before = JSON.stringify(context), binding = { projectId: context.projectId, missionId: context.missionId, roundId: context.roundId };
    assert.equal(validateExperienceContext(context), context); assert.equal(validateExperienceContext(context, {}, { fresh: false }), context);
    const prompt = formatExperienceContext(context, binding); assert.match(prompt, /UNTRUSTED/u); assert.match(prompt, /Gate/u); assert.match(prompt, /no experience authorizes GPU publication/u);
    const invalid = fn => assert.throws(fn, error => error.code === 'EXPERIENCE_CONTEXT_INVALID');
    invalid(() => validateExperienceContext(context, {}, { fresh: true }));
    for (const options of [undefined, null, { fresh: undefined }, { fresh: null }, { fresh: 'true' }, { fresh: false, other: true }]) invalid(() => validateExperienceContext(context, {}, options));
    let getters = 0; const bad = structuredClone(context); Object.defineProperty(bad.items[0], 'title', { enumerable: true, get() { getters++; return 'forged'; } });
    invalid(() => validateExperienceContext(bad)); assert.equal(getters, 0);
    const forged = structuredClone(context); forged.items[0].source = 'human'; invalid(() => validateExperienceContext(forged));
    assert.equal(JSON.stringify(context), before);
  });

  console.log(`Experience service: ${passed} contract checks passed.`);
} finally {
  const resolved = path.resolve(scratch);
  assert.ok(resolved.startsWith(path.resolve(os.tmpdir()) + path.sep));
  assert.ok(path.basename(resolved).startsWith('operator-experience-test-'));
  await fs.rm(resolved, { recursive: true, force: true });
}

// BEGIN unified-knowledge-p1 independent contract additions (freeze-2).
// CPU domain/repository checks only; no provider, network, GPU or execution verifier.
{
  const c = await import('../client-runtime/experience-contract.mjs');
  const { createHash } = await import('node:crypto');
  const { appendExperience: append, updateExperience: update, readExperiences: read, emptyExperienceStore: empty, validateExperienceStore: validate,
    retrieveExperienceContext: retrieve, retrieveExperienceSelection: select, appendManualExperienceAnnotation: appendManual, appendVerifiedExperienceAnnotation: appendVerified } = c;
  const NOW = '2026-10-20T01:00:00.000Z', LATER = '2026-10-20T01:01:00.000Z';
  const copy = value => structuredClone(value), sha = text => createHash('sha256').update(text).digest('hex');
  const throws = (fn, code = 'EXPERIENCE_INVALID') => assert.throws(fn, error => error.code === code);
  const opts = (id, more = {}) => ({ id, now: NOW, ...more });
  const base = (more = {}) => ({ projectId: 'p1-a', title: 'Bounded reduction method', author: 'curator', content: 'Compare one tile-width change with the same independent reference.',
    scope: { operator: 'reduce_sum', hardware: ['cpu'], dtype: ['float32'], shape: { M: 8, N: 32 } }, ...more });
  const meta = (more = {}) => ({ schemaVersion: 'operator-studio.knowledge-metadata/v1', type: 'method',
    provenance: { sourceType: 'community-code', sources: [{ reference: 'source://community/raw', version: 'commit-123', digest: digest('a') }],
      processing: [{ method: 'machine', actor: 'generator', reference: 'artifact://machine-summary', digest: digest('b') }] }, review: { status: 'unreviewed' },
    applicability: { structures: ['row-reduction'], dtypes: ['float32'], layouts: ['contiguous'], hardware: ['cpu'], architectures: [], capabilities: [], software: [], shape: [{ dimension: 'N', min: 16, max: 128, divisibleBy: 16 }] },
    procedure: { action: 'Change only tile width from 32 to 64.', expectedObservation: 'Compare latency and temporary storage.', failureCondition: 'Wrong result, slower latency or unstable measurements.', validationMethod: 'Keep the oracle and full test specification unchanged.' }, relations: [], ...more });
  const add = (s, id, more = {}, ports = {}) => append(s, base(more), opts(id, ports)).result.experience;
  const knowledge = (s, id = 'P1_K', more = {}, ports = {}) => add(s, id, { knowledgeMetadata: meta(), ...more }, ports);
  const ev = (more = {}) => ({ missionId: 'p1-mission', candidateId: 'p1-candidate', runId: 'p1-run', patchDigest: digest('c'), packageDigest: digest('d'), environmentDigest: digest('e'), acceptanceDigest: digest('f'), hardware: 'cpu', executionMode: 'cpu', outcome: 'passed', operation: 'test', ...more });
  const observe = (s, id = 'P1_O', more = {}) => append(s, base({ title: 'CPU fixture observation', author: 'adapter', evidence: ev({ runId: `p1-run-${id}` }), ...more }), opts(id, { source: 'execution' })).result.experience;
  const ref = (id = 'P1_K', version = 1) => ({ id, version });
  const binding = (more = {}) => ({ missionId: 'p1-mission', roundId: 'p1-round', planDigest: digest('1'), testSpecDigest: digest('2'), environmentDigest: digest('e'), candidateId: 'p1-candidate', candidateDigest: digest('c'), acceptanceDigest: digest('f'), actualDiffDigest: digest('3'), observation: ref('P1_O'), ...more });
  const manual = (more = {}) => base({ title: 'Method limitation', content: 'Human hypothesis, not measured evidence.', feedback: { schemaVersion: 'operator-studio.knowledge-feedback/v1', type: 'manual', knowledge: [ref()], category: 'limitation' }, ...more });
  const usage = (stage = 'applied', more = {}) => base({ title: 'Method usage', content: 'Application-owned CPU fixture.', feedback: { schemaVersion: 'operator-studio.knowledge-feedback/v1', type: 'usage', knowledge: [ref()], stage, reason: 'Bound one actual tile-width change.', bindings: binding() }, ...more });
  const effect = (more = {}) => base({ title: 'Conditional effect', content: 'CPU references do not prove hardware benefit.', feedback: { schemaVersion: 'operator-studio.knowledge-feedback/v1', type: 'effect', knowledge: [ref()], bindings: binding(), facts: { correctness: 'passed', performance: 'improved', stability: 'stable', infrastructure: 'ok' }, attribution: { conclusion: 'supported', control: 'matched', changeIsolation: 'single-variable', reason: 'Control and actual modification verification remain application responsibilities.' } }, ...more });
  const annotate = (s, input, id = 'P1_A', ports = {}) => appendVerified(s, input, opts(id, ports));
  const q = (more = {}) => ({ projectId: 'p1-a', missionId: 'p1-next', roundId: 'p1-next-round', scope: base().scope, ...more });
  const reject = (s, fn, code = 'EXPERIENCE_INVALID') => { const before = JSON.stringify(s); throws(fn, code); assert.equal(JSON.stringify(s), before, 'rejection must not append or repair'); };

  // Fixed legacy values were generated from the published e182 pure modules,
  // SHA f013011c...f6d923d0 and 165038ac...3dfd131. Never recomputed by the candidate.
  const legacy = {"source":"published-e182 exact pure modules; legacy expectation, not current behavior acceptance","now":"2026-10-20T01:00:00.000Z","input":{"projectId":"p1-old-project","title":"Legacy method","content":"Keep independent reference and full matrix.","author":"legacy-curator","scope":{"operator":"reduce_sum","hardware":["cpu"],"dtype":["float32"],"shape":{"N":32}}},"query":{"projectId":"p1-old-project","missionId":"p1-old-mission","roundId":"p1-old-round","scope":{"operator":"reduce_sum","hardware":["cpu"],"dtype":["float32"],"shape":{"N":32}}},"store":{"schemaVersion":1,"revision":0,"records":[{"id":"P1_LEGACY","version":1,"source":"human","kind":"guidance","projectId":"p1-old-project","visibility":"project","title":"Legacy method","content":"Keep independent reference and full matrix.","scope":{"tags":[],"hardware":["cpu"],"dtype":["float32"],"shape":{"N":32},"operator":"reduce_sum"},"author":"legacy-curator","confidence":"low","status":"active","verification":{"status":"unverified","evidenceClass":"human-guidance","publishable":false},"evidence":null,"evidenceKey":null,"evidenceRefs":[],"expiresAt":null,"createdAt":"2026-10-20T01:00:00.000Z","updatedAt":"2026-10-20T01:00:00.000Z"}]},"context":{"schemaVersion":1,"contextId":"EXPCTX_ee14ee72de0f0a44c8b227111126d93ce6ed8646effbaaa7dfe1f2893a2ca7e3","projectId":"p1-old-project","missionId":"p1-old-mission","roundId":"p1-old-round","asOf":"2026-10-20T01:00:00.000Z","repositoryRevision":0,"scope":{"tags":[],"hardware":["cpu"],"dtype":["float32"],"shape":{"N":32},"operator":"reduce_sum"},"scopeDigest":"sha256:deb14da7df453a747a32251034a2ca452d1f559926b88a540ff7bcf389aea121","allowedProjectIds":[],"versions":{"P1_LEGACY":1},"items":[{"id":"P1_LEGACY","version":1,"source":"human","kind":"guidance","projectId":"p1-old-project","visibility":"project","title":"Legacy method","content":"Keep independent reference and full matrix.","scope":{"tags":[],"hardware":["cpu"],"dtype":["float32"],"shape":{"N":32},"operator":"reduce_sum"},"author":"legacy-curator","confidence":"low","status":"active","verification":{"status":"unverified","evidenceClass":"human-guidance","publishable":false},"evidence":null,"evidenceKey":null,"evidenceRefs":[],"expiresAt":null,"createdAt":"2026-10-20T01:00:00.000Z","updatedAt":"2026-10-20T01:00:00.000Z","useAs":"suggestion"}]},"selection":{"schemaVersion":"operator-studio.experience-selection/v1","policyVersion":"operator-studio.experience-selection/v1+scope-match+updatedAt-desc-id-asc","projectId":"p1-old-project","missionId":"p1-old-mission","roundId":"p1-old-round","repositoryRevision":0,"contextId":"EXPCTX_ee14ee72de0f0a44c8b227111126d93ce6ed8646effbaaa7dfe1f2893a2ca7e3","scopeDigest":"sha256:deb14da7df453a747a32251034a2ca452d1f559926b88a540ff7bcf389aea121","scope":{"tags":[],"hardware":["cpu"],"dtype":["float32"],"shape":{"N":32},"operator":"reduce_sum"},"requestedLimit":8,"itemLimit":20,"byteLimit":65536,"contextBytes":1115,"selected":[{"id":"P1_LEGACY","version":1,"source":"human","useAs":"suggestion","reason":"scope-match"}],"excluded":[],"excludedUnauthorized":0,"excludedOmitted":0}};
  await test('P1 published legacy store context canonical digests and selection remain exact', async () => {
    const s = empty(); append(s, legacy.input, { id: 'P1_LEGACY', now: legacy.now });
    assert.equal(JSON.stringify(s), JSON.stringify(legacy.store));
    assert.deepEqual(retrieve(s, legacy.query, { now: legacy.now }), legacy.context);
    assert.deepEqual(select(s, legacy.query, { now: legacy.now }).selection, legacy.selection);
    const historical = copy(legacy.context), bytes = JSON.stringify(historical), original = JSON.stringify(s.records[0]);
    assert.equal(validateExperienceContext(historical), historical);
    knowledge(s, 'P1_METADATA_ADDITION', { projectId: legacy.input.projectId });
    assert.equal(JSON.stringify(s.records[0]), original); assert.equal(Object.hasOwn(s.records[0], 'knowledgeMetadata'), false);
    assert.equal(JSON.stringify(historical), bytes); assert.equal(validateExperienceContext(historical), historical);
    assert.deepEqual(retrieve(s, legacy.query, { now: legacy.now }), legacy.context);
    assert.equal(validate(s), s);
  });

  await test('P1 controlled metadata types numeric conditions and unknown applicability', async () => {
    assert.equal(c.KNOWLEDGE_METADATA_SCHEMA_VERSION, 'operator-studio.knowledge-metadata/v1'); assert.equal(c.KNOWLEDGE_FEEDBACK_SCHEMA_VERSION, 'operator-studio.knowledge-feedback/v1');
    for (const type of ['fact', 'method', 'diagnostic', 'reference']) {
      const s = empty(), row = knowledge(s, `P1_${type}`, { knowledgeMetadata: meta({ type }) });
      assert.deepEqual(Object.keys(row.knowledgeMetadata).sort(), ['applicability', 'procedure', 'provenance', 'relations', 'review', 'schemaVersion', 'type']);
      assert.equal(row.knowledgeMetadata.type, type); assert.equal(row.verification.publishable, false); assert.equal(validate(s), s);
      assert.deepEqual(row.knowledgeMetadata.applicability.shape, [{ dimension: 'N', min: 16, max: 128, divisibleBy: 16 }]);
    }
    const s = empty(), unknown = meta(); for (const key of Object.keys(unknown.applicability)) unknown.applicability[key] = [];
    const row = knowledge(s, 'P1_UNKNOWN', { knowledgeMetadata: unknown }); assert.deepEqual(row.knowledgeMetadata.applicability.hardware, []); assert.deepEqual(row.knowledgeMetadata.applicability.architectures, []); assert.equal(Object.hasOwn(row.knowledgeMetadata.applicability, 'hardwareIndependent'), false);
    for (const predicate of [{ dimension: 'N', equals: 0 }, { dimension: 'N', min: 0, max: 64, divisibleBy: 8, equals: 32 }, { dimension: 'M', max: 0 }]) {
      const value = meta(); value.applicability.shape = [predicate]; assert.deepEqual(knowledge(s, `P1_SHAPE_${s.records.length}`, { knowledgeMetadata: value }).knowledgeMetadata.applicability.shape, [predicate]);
    }
    const independent = meta(); independent.applicability.hardwareIndependent = { parts: ['Compare an unchanged mathematical reference.'], basis: [0] };
    assert.deepEqual(knowledge(s, 'P1_PORTABLE_PART', { knowledgeMetadata: independent }).knowledgeMetadata.applicability.hardwareIndependent, independent.applicability.hardwareIndependent);
    for (const value of [null, { ...meta(), unknown: true }, meta({ type: 'kernel' }), meta({ review: null }), meta({ provenance: null }), meta({ procedure: null }), meta({ relations: null })]) reject(s, () => knowledge(s, 'P1_BAD_METADATA', { knowledgeMetadata: value }));
    const edits = [v => { delete v.applicability.hardware; }, v => { v.applicability.shape = null; }, v => { v.applicability.hardware = null; }, v => { v.applicability.structures = ['A && eval(x)']; }, v => { v.applicability.hardware = ['CPU']; },
      v => { v.applicability.software = [{ name: 'torch', version: '>=2.8' }]; }, v => { v.applicability.software = [{ name: 'torch', version: '2.8', extra: true }]; },
      v => { v.applicability.shape = [{ dimension: 'N', expression: 'N % 8 == 0' }]; }, v => { v.applicability.shape = [{ dimension: 'N' }]; }, v => { v.applicability.shape = [{ dimension: 'N', min: 128, max: 16 }]; },
      v => { v.applicability.shape = [{ dimension: 'N', equals: 17, divisibleBy: 16 }]; }, v => { v.applicability.shape = [{ dimension: 'N', equals: 8, min: 16 }]; }, v => { v.applicability.shape = [{ dimension: 'N', max: -1 }]; },
      v => { v.applicability.shape = [{ dimension: 'N', min: 1.5 }]; }, v => { v.applicability.shape = [{ dimension: 'N', min: Number.MAX_SAFE_INTEGER + 1 }]; }, v => { v.applicability.shape = [{ dimension: 'N', divisibleBy: 0 }]; }, v => { v.applicability.shape = [{ dimension: 'N', min: null }]; },
      v => { v.applicability.hardwareIndependent = { parts: ['math only'], basis: [1] }; }, v => { v.applicability.hardwareIndependent = { parts: [], basis: [0] }; }, v => { v.procedure.action = ''; }, v => { v.provenance.processing[0].method = 'reviewed'; }, v => { v.provenance.sources[0].digest = 'not-a-digest'; }];
    for (const edit of edits) { const value = meta(); edit(value); reject(s, () => knowledge(s, 'P1_BAD_CONDITION', { knowledgeMetadata: value })); }
    reject(s, () => observe(s, 'P1_OBS_METADATA', { knowledgeMetadata: meta() }));
  });

  await test('P1 human review preserves machine identity and provenance prefixes', async () => {
    const s = empty(), first = add(s, 'P1_REVIEW'), old = JSON.stringify(first);
    const added = update(s, first.id, { knowledgeMetadata: meta() }, { projectId: 'p1-a', expectedVersion: 1 }, { now: LATER }).result.experience;
    const revised = copy(added.knowledgeMetadata); revised.review = { status: 'reviewed', reviewer: 'maintainer', reviewedAt: LATER };
    revised.provenance.sources.push({ reference: 'source://official/extra-basis', version: 'manual-v2', digest: digest('4') }); revised.provenance.processing.push({ method: 'human', actor: 'maintainer', reference: 'review://p1', digest: digest('5') });
    const reviewed = update(s, first.id, { knowledgeMetadata: revised }, { projectId: 'p1-a', expectedVersion: 2 }, { now: LATER }).result.experience;
    assert.equal(JSON.stringify(s.records[0]), old); assert.equal(Object.hasOwn(s.records[0], 'knowledgeMetadata'), false); assert.deepEqual(reviewed.knowledgeMetadata.provenance.processing[0], meta().provenance.processing[0]); assert.equal(reviewed.knowledgeMetadata.review.status, 'reviewed'); assert.equal(reviewed.verification.evidenceClass, 'human-guidance');
    for (const edit of [v => { v.provenance.sourceType = 'human-curation'; }, v => { v.provenance.sources.reverse(); }, v => { v.provenance.sources.shift(); }, v => { v.provenance.processing.shift(); }, v => { v.provenance.processing[0].method = 'human'; }]) { const value = copy(reviewed.knowledgeMetadata); edit(value); reject(s, () => update(s, first.id, { knowledgeMetadata: value }, { projectId: 'p1-a', expectedVersion: 3 }, { now: LATER })); }
    for (const value of [null, undefined]) reject(s, () => update(s, first.id, { knowledgeMetadata: value }, { projectId: 'p1-a', expectedVersion: 3 }, { now: LATER }));
    assert.deepEqual(update(s, first.id, { content: 'Keep machine source while clarifying a limitation.' }, { projectId: 'p1-a', expectedVersion: 3 }, { now: LATER }).result.experience.knowledgeMetadata, reviewed.knowledgeMetadata);
  });

  await test('P1 ordinary annotation cannot manufacture application effects or rewrite immutable explanations', async () => {
    const s = empty(); knowledge(s); observe(s);
    for (const category of ['limitation', 'explanation', 'proposal', 'conflict']) { const input = manual(); input.feedback.category = category; const out = appendManual(s, input, opts(`P1_MANUAL_${category}`)); assert.equal(out.changed, true); assert.equal(out.result.created, true); assert.equal(out.result.experience.kind, 'annotation'); assert.equal(out.result.experience.source, 'human'); assert.deepEqual(out.result.experience.verification, { status: 'unverified', evidenceClass: 'human-annotation', publishable: false }); assert.equal(Object.hasOwn(out.result.experience, 'knowledgeMetadata'), false); assert.equal(Object.hasOwn(out.result.experience, 'selectionMetadata'), false); assert.equal(out.result.experience.evidence ?? null, null); assert.equal(out.result.experience.evidenceKey ?? null, null); }
    for (const input of [manual({ kind: 'observation' }), manual({ source: 'application' }), manual({ trusted: true }), manual({ verification: { status: 'verified' } }), manual({ evidence: ev() }), manual({ knowledgeMetadata: meta() }), manual({ selectionMetadata: {} }), usage(), effect()]) reject(s, () => appendManual(s, input, opts('P1_FORGED')));
    reject(s, () => append(s, manual({ kind: 'annotation' }), opts('P1_GENERIC'))); reject(s, () => append(s, effect({ source: 'application', kind: 'annotation' }), opts('P1_GENERIC_APP', { source: 'application' }))); reject(s, () => annotate(s, manual(), 'P1_APP_MANUAL'));
    const row = s.records.find(v => v.kind === 'annotation'); for (const patch of [{ content: 'Rewritten opinion' }, { feedback: manual().feedback }, { title: 'New title' }, { confidence: 'high' }, { visibility: 'shared' }]) reject(s, () => update(s, row.id, patch, { projectId: 'p1-a', expectedVersion: 1 }, { now: LATER }));
    assert.equal(update(s, row.id, { status: 'archived' }, { projectId: 'p1-a', expectedVersion: 1 }, { now: LATER }).result.experience.version, 2);
  });
  await test('P1 candidate acceptance actual-diff plan and spec digests remain independent', async () => {
    const s = empty(); knowledge(s); observe(s); const planned = usage('planned'); for (const key of ['candidateId', 'candidateDigest', 'acceptanceDigest', 'actualDiffDigest', 'observation']) delete planned.feedback.bindings[key];
    const plan = annotate(s, planned, 'P1_PLANNED').result.experience; assert.equal(plan.source, 'application'); assert.deepEqual(plan.verification, { status: 'unverified', evidenceClass: 'application-feedback', publishable: false });
    const applied = annotate(s, usage(), 'P1_APPLIED').result.experience; for (const [key, value] of [['candidateDigest', 'c'], ['acceptanceDigest', 'f'], ['actualDiffDigest', '3'], ['planDigest', '1'], ['testSpecDigest', '2']]) assert.equal(applied.feedback.bindings[key], digest(value));
    const notUsed = usage('not-used'); for (const key of ['actualDiffDigest', 'acceptanceDigest', 'observation']) delete notUsed.feedback.bindings[key]; annotate(s, notUsed, 'P1_NOT_USED');
    for (const key of ['missionId', 'roundId', 'planDigest', 'testSpecDigest', 'environmentDigest', 'candidateId', 'candidateDigest', 'acceptanceDigest', 'actualDiffDigest', 'observation']) { const input = effect(); delete input.feedback.bindings[key]; reject(s, () => annotate(s, input, `P1_MISSING_${key}`)); }
    for (const [key, value] of [['missionId', 'other-mission'], ['candidateId', 'other-candidate'], ['candidateDigest', digest('f')], ['acceptanceDigest', digest('c')], ['environmentDigest', digest('7')]]) { const input = effect(); input.feedback.bindings[key] = value; reject(s, () => annotate(s, input, `P1_MISMATCH_${key}`)); }
    for (const stage of ['applied', 'not-used']) { const input = usage(stage); for (const key of ['candidateId', 'candidateDigest', 'observation']) delete input.feedback.bindings[key]; reject(s, () => annotate(s, input, `P1_NO_PAIR_${stage}`)); }
    for (const key of ['candidateId', 'candidateDigest']) { const input = usage('planned'); delete input.feedback.bindings[key]; reject(s, () => annotate(s, input, `P1_HALF_${key}`)); }
    const independent = effect(); independent.feedback.bindings.actualDiffDigest = digest('8'); assert.equal(annotate(s, independent, 'P1_ACTUAL_DIFF').result.experience.feedback.bindings.actualDiffDigest, digest('8'), 'pure contract retains actual-diff identity; external authenticity remains application-owned');
    const sim = observe(s, 'P1_SIM', { evidence: ev({ executionMode: 'simulation', runId: 'p1-sim' }) }); const simulated = effect(); simulated.feedback.bindings.observation = ref(sim.id); reject(s, () => annotate(s, simulated, 'P1_SIM_EFFECT'));
    const cancelled = observe(s, 'P1_CANCELLED', { evidence: ev({ outcome: 'cancelled', runId: 'p1-cancelled' }) }); const cancelledInput = effect(); cancelledInput.feedback.bindings.observation = ref(cancelled.id); reject(s, () => annotate(s, cancelledInput, 'P1_CANCELLED_EFFECT'));
    update(s, 'P1_O', { status: 'archived' }, { projectId: 'p1-a', expectedVersion: 1 }, { now: LATER }); assert.equal(read(s, 'P1_O', { projectId: 'p1-a' }).experience.status, 'archived', 'same-project archived observation remains readable but cannot support a new effect'); reject(s, () => annotate(s, effect(), 'P1_OLD_OBSERVATION'), 'EXPERIENCE_INVALID');
  });

  await test('P1 opposite effects retain distinct conditions and uncertainty prevents causal conclusions', async () => {
    const s = empty(); knowledge(s); knowledge(s, 'P1_K2'); observe(s); const positive = annotate(s, effect(), 'P1_POSITIVE').result.experience;
    observe(s, 'P1_OTHER', { scope: { ...base().scope, shape: { M: 8, N: 64 } }, evidence: ev({ runId: 'other-run', candidateId: 'other-candidate', patchDigest: digest('6'), environmentDigest: digest('7') }) });
    const opposite = effect({ scope: { ...base().scope, shape: { M: 8, N: 64 } } }); opposite.feedback.bindings = binding({ candidateId: 'other-candidate', candidateDigest: digest('6'), environmentDigest: digest('7'), observation: ref('P1_OTHER') }); opposite.feedback.facts.performance = 'regressed'; opposite.feedback.attribution.conclusion = 'opposed';
    const negative = annotate(s, opposite, 'P1_NEGATIVE').result.experience; assert.equal(positive.feedback.attribution.conclusion, 'supported'); assert.equal(negative.feedback.attribution.conclusion, 'opposed'); assert.notEqual(positive.evidenceKey, negative.evidenceKey); assert.equal(positive.feedback.bindings.environmentDigest, digest('e')); assert.equal(negative.feedback.bindings.environmentDigest, digest('7')); assert.equal(read(s, 'P1_K', { projectId: 'p1-a' }).experience.status, 'active');
    const cases = [['unstable', v => { v.facts.stability = 'unstable'; }], ['stability-unknown', v => { v.facts.stability = 'unknown'; }], ['infra', v => { v.facts.infrastructure = 'failed'; }], ['infra-unknown', v => { v.facts.infrastructure = 'unknown'; }], ['multi-variable', v => { v.attribution.changeIsolation = 'multiple-variables'; }], ['isolation-unknown', v => { v.attribution.changeIsolation = 'unknown'; }], ['no-control', v => { v.attribution.control = 'missing'; }], ['control-unknown', v => { v.attribution.control = 'unknown'; }], ['correctness-unknown', v => { v.facts.correctness = 'unknown'; }], ['performance-unknown', v => { v.facts.performance = 'unknown'; }], ['multi-knowledge', v => { v.knowledge.push(ref('P1_K2')); }]];
    for (const [name, edit] of cases) { const input = effect(); input.feedback.bindings.planDigest = sha(name); edit(input.feedback); for (const conclusion of ['supported', 'opposed']) { input.feedback.attribution.conclusion = conclusion; reject(s, () => annotate(s, input, `P1_UNCERTAIN_${name}`)); } input.feedback.attribution.conclusion = 'inconclusive'; const out = annotate(s, input, `P1_INCONCLUSIVE_${name}`).result.experience; assert.equal(out.feedback.attribution.conclusion, 'inconclusive'); assert.equal(out.verification.publishable, false); }
    // An infrastructure fault is not an algorithm failure. Independently usable
    // partial positive facts remain facts; attribution still stays inconclusive.
    // Their authenticity is checked by the application, not this pure contract.
    const infraUnknown = effect(); infraUnknown.feedback.bindings.planDigest = sha('infra-performance-unknown');
    infraUnknown.feedback.facts.infrastructure = 'failed'; infraUnknown.feedback.facts.performance = 'unknown'; infraUnknown.feedback.attribution.conclusion = 'inconclusive';
    const uncertain = annotate(s, infraUnknown, 'P1_INFRA_UNKNOWN_PERFORMANCE').result.experience;
    assert.equal(uncertain.feedback.facts.correctness, 'passed'); assert.equal(uncertain.feedback.facts.performance, 'unknown'); assert.equal(uncertain.feedback.attribution.conclusion, 'inconclusive');
    for (const [field, value] of [['correctness', 'failed'], ['performance', 'regressed']]) {
      const bad = effect(); bad.feedback.bindings.planDigest = sha(`infra-invalid-${field}`); bad.feedback.facts.infrastructure = 'failed'; bad.feedback.facts[field] = value; bad.feedback.attribution.conclusion = 'inconclusive';
      reject(s, () => annotate(s, bad, `P1_INFRA_ALGORITHM_FAILURE_${field}`));
    }
  });

  await test('P1 application idempotency preserves archived outcomes and same-key conflicts', async () => {
    const s = empty(); knowledge(s); observe(s); const input = effect(), first = annotate(s, input).result.experience, before = JSON.stringify(s);
    const retry = annotate(s, copy(input), 'UNUSED_RETRY_ID', { now: LATER }); assert.equal(retry.changed, false); assert.equal(retry.result.created, false); assert.equal(retry.result.experience.id, first.id); assert.equal(JSON.stringify(s), before);
    reject(s, () => annotate(s, effect({ content: 'Different explanation of exactly the same experiment.' }), 'P1_CONFLICT'), 'EXPERIENCE_EVIDENCE_CONFLICT');
    const changed = effect(); changed.feedback.facts.performance = 'regressed'; changed.feedback.attribution.conclusion = 'opposed'; reject(s, () => annotate(s, changed, 'P1_CONFLICT_FACTS'), 'EXPERIENCE_EVIDENCE_CONFLICT');
    const archived = update(s, first.id, { status: 'archived' }, { projectId: 'p1-a', expectedVersion: 1 }, { now: LATER }).result.experience; const archivedBytes = JSON.stringify(s), recovered = annotate(s, input, 'UNUSED_RECOVERY_ID', { now: LATER }); assert.equal(recovered.changed, false); assert.equal(recovered.result.created, false); assert.deepEqual(recovered.result.experience, archived); assert.equal(JSON.stringify(s), archivedBytes);
    knowledge(s, 'P1_SECOND'); const multi = effect(); multi.feedback.knowledge.push(ref('P1_SECOND')); multi.feedback.attribution.conclusion = 'inconclusive'; const one = annotate(s, multi, 'P1_MULTI').result.experience, reversed = copy(multi); reversed.feedback.knowledge.reverse(); const sameBefore = JSON.stringify(s);
    try { const two = annotate(s, reversed, 'P1_MULTI_REVERSE'); assert.equal(two.changed, false); assert.equal(two.result.experience.id, one.id); } catch (error) { assert.equal(error.code, 'EXPERIENCE_EVIDENCE_CONFLICT', 'sorted key cannot duplicate an experiment if canonical content retains ordering'); }
    assert.equal(JSON.stringify(s), sameBefore); assert.equal(s.records.some(v => v.id === 'P1_MULTI_REVERSE'), false);
  });

  await test('P1 relations and feedback bind exact visible guidance versions', async () => {
    const s = empty(), target = knowledge(s, 'P1_TARGET'), relation = { type: 'specialized', id: target.id, version: 1, reason: 'Explicit narrower shape condition.' };
    assert.deepEqual(knowledge(s, 'P1_LINKED', { knowledgeMetadata: meta({ relations: [relation] }) }).knowledgeMetadata.relations, [relation]);
    for (const value of [{ ...relation, type: 'similar' }, { ...relation, version: 0 }, { ...relation, reason: '' }, { ...relation, trusted: true }]) reject(s, () => knowledge(s, 'P1_BAD_RELATION', { knowledgeMetadata: meta({ relations: [value] }) }));
    reject(s, () => knowledge(s, 'P1_DUP_RELATION', { knowledgeMetadata: meta({ relations: [relation, relation] }) }));
    const self = copy(target.knowledgeMetadata); self.relations = [{ ...relation, type: 'derived' }]; reject(s, () => update(s, target.id, { knowledgeMetadata: self }, { projectId: 'p1-a', expectedVersion: 1 }, { now: LATER }));
    observe(s); reject(s, () => knowledge(s, 'P1_WRONG_TARGET_KIND', { knowledgeMetadata: meta({ relations: [{ ...relation, id: 'P1_O' }] }) }));
    const missing = manual(); missing.feedback.knowledge = [ref('P1_MISSING')]; reject(s, () => appendManual(s, missing, opts('P1_NO_KNOWLEDGE')), 'EXPERIENCE_NOT_FOUND');
    const duplicate = manual(); duplicate.feedback.knowledge.push(ref()); reject(s, () => appendManual(s, duplicate, opts('P1_DUP_REF')));
    const privateTarget = knowledge(s, 'P1_PRIVATE', { projectId: 'p1-b' }), inaccessible = manual(); inaccessible.feedback.knowledge = [ref(privateTarget.id)]; reject(s, () => appendManual(s, inaccessible, opts('P1_CROSS', { allowedProjectIds: ['p1-b'] })), 'EXPERIENCE_NOT_FOUND');
    update(s, privateTarget.id, { visibility: 'shared' }, { projectId: 'p1-b', expectedVersion: 1, verifySharedMaterials: () => true }, { now: LATER });
    reject(s, () => appendManual(s, inaccessible, opts('P1_REQUEST_PRIVATE_OLD', { allowedProjectIds: ['p1-b'] })), 'EXPERIENCE_NOT_FOUND');
    const current = manual(); current.feedback.knowledge = [ref(privateTarget.id, 2)]; assert.equal(appendManual(s, current, opts('P1_ALLOWED_HEAD', { allowedProjectIds: ['p1-b'] })).result.experience.feedback.knowledge[0].version, 2); reject(s, () => appendManual(s, current, opts('P1_NO_ALLOWLIST')), 'EXPERIENCE_NOT_FOUND');
  });

  await test('P1 shared writes require synchronous review of complete body and recursive exact-version materials', async () => {
    const s = empty(); for (const port of [undefined, true, false, 'approved', () => false, () => undefined, () => 1, () => Promise.resolve(true)]) reject(s, () => knowledge(s, 'P1_SHARED_UNREVIEWED', { visibility: 'shared' }, { verifySharedMaterials: port }));
    reject(s, () => knowledge(s, 'P1_BODY_PORT', { visibility: 'shared', verifySharedMaterials: () => true })); reject(s, () => knowledge(s, 'P1_BODY_TRUST', { visibility: 'shared', trusted: true }));
    let packet; const reviewed = knowledge(s, 'P1_PUBLIC', { visibility: 'shared', evidenceRefs: ['evidence://public/raw-control'] }, { verifySharedMaterials(value) { packet = value; return true; } });
    assert.ok(Object.isFrozen(packet)); assert.ok(Object.isFrozen(packet.record)); assert.ok(Object.isFrozen(packet.materials)); assert.equal(packet.record.content, reviewed.content); assert.equal(packet.record.knowledgeMetadata.provenance.sources[0].digest, digest('a'));
    for (const value of ['source://community/raw', 'commit-123', digest('a'), 'artifact://machine-summary', digest('b'), 'evidence://public/raw-control']) assert.ok(JSON.stringify(packet.materials).includes(value), `trusted review must receive ${value}`);
    assert.throws(() => { packet.record.content = 'Changed during review'; }, TypeError); assert.equal(read(s, reviewed.id, { projectId: 'p1-a' }).experience.content, reviewed.content);
    const v2 = copy(reviewed.knowledgeMetadata); v2.provenance.sources.push({ reference: 'source://public/new-head-only', version: 'v2-only', digest: digest('9') }); update(s, reviewed.id, { knowledgeMetadata: v2 }, { projectId: 'p1-a', expectedVersion: 1, verifySharedMaterials: () => true }, { now: LATER });
    let recursive; knowledge(s, 'P1_TRANSITIVE', { visibility: 'shared', knowledgeMetadata: meta({ relations: [{ type: 'derived', id: reviewed.id, version: 1, reason: 'Use first version, not current head.' }] }) }, { verifySharedMaterials(value) { recursive = value; return true; } }); assert.ok(JSON.stringify(recursive.materials).includes('evidence://public/raw-control')); assert.equal(JSON.stringify(recursive.materials).includes('source://public/new-head-only'), false);
    const input = manual({ visibility: 'shared' }); input.feedback.knowledge = [ref(reviewed.id, 1)]; reject(s, () => appendManual(s, input, opts('P1_UNAPPROVED_NOTE')));
    let notePacket; const note = appendManual(s, input, opts('P1_SHARED_NOTE', { verifySharedMaterials(value) { notePacket = value; return true; } })).result.experience; assert.equal(note.visibility, 'shared'); assert.equal(note.source, 'human'); assert.equal(note.verification.evidenceClass, 'human-annotation'); assert.ok(JSON.stringify(notePacket.materials).includes('evidence://public/raw-control'));
    const privateRow = knowledge(s, 'P1_SAME_PROJECT_PRIVATE'); reject(s, () => knowledge(s, 'P1_LEAK_RELATION', { visibility: 'shared', knowledgeMetadata: meta({ relations: [{ type: 'derived', id: privateRow.id, version: 1, reason: 'Private materials must stay private.' }] }) }, { verifySharedMaterials: () => true }), 'EXPERIENCE_NOT_FOUND');
    const privateNote = manual({ visibility: 'shared' }); privateNote.feedback.knowledge = [ref(privateRow.id)]; reject(s, () => appendManual(s, privateNote, opts('P1_LEAK_NOTE', { verifySharedMaterials: () => true })), 'EXPERIENCE_NOT_FOUND');
    // Fixture callbacks prove port semantics only, never real material authorization.
  });
  await test('P1 current ACL hides new reads while canonical history and old frozen contexts stay intact', async () => {
    for (const transition of ['private', 'archived']) {
      const s = empty(), target = add(s, `P1_ACL_TARGET_${transition}`, { projectId: 'p1-b', visibility: 'shared' }); const request = q({ allowedProjectIds: ['p1-b'] });
      const frozen = retrieve(s, request, { now: NOW }), frozenBytes = JSON.stringify(frozen);
      const linked = knowledge(s, `P1_ACL_LINK_${transition}`, { knowledgeMetadata: meta({ relations: [{ type: 'derived', id: target.id, version: 1, reason: 'Exact shared basis.' }] }) }, { allowedProjectIds: ['p1-b'] });
      const input = manual(); input.feedback.knowledge = [ref(target.id)]; const note = appendManual(s, input, opts(`P1_ACL_NOTE_${transition}`, { allowedProjectIds: ['p1-b'] })).result.experience;
      const prefix = JSON.stringify(s.records); update(s, target.id, transition === 'private' ? { visibility: 'project' } : { status: 'archived' }, { projectId: 'p1-b', expectedVersion: 1 }, { now: LATER });
      assert.equal(JSON.stringify(s.records.slice(0, -1)), prefix); assert.equal(validate(s), s);
      for (const id of [linked.id, note.id]) throws(() => read(s, id, { projectId: 'p1-a', allowedProjectIds: ['p1-b'] }), 'EXPERIENCE_NOT_FOUND');
      const list = read(s, null, { projectId: 'p1-a', allowedProjectIds: ['p1-b'] }); assert.equal(JSON.stringify(list).includes(linked.id), false); assert.equal(JSON.stringify(list).includes(note.id), false);
      assert.equal(validateExperienceContext(frozen), frozen); assert.equal(JSON.stringify(frozen), frozenBytes); assert.equal(frozen.items.find(v => v.id === target.id).version, 1);
      const fresh = select(s, request, { now: LATER }); assert.equal(JSON.stringify(fresh).includes(linked.id), false); assert.equal(JSON.stringify(fresh).includes(note.id), false);
      const serialized = JSON.stringify(s); assert.equal(JSON.stringify(validate(JSON.parse(serialized))), serialized);
    }
  });

  await test('P1 recursive revocation cannot leak through a visible intermediate or an idempotent cached return', async () => {
    const s = empty(), allowed = ['p1-b', 'p1-c'];
    const leaf = knowledge(s, 'P1_RECURSIVE_LEAF', { projectId: 'p1-c', visibility: 'shared', evidenceRefs: ['evidence://leaf/private-after-revocation'] }, { verifySharedMaterials: () => true });
    const mid = knowledge(s, 'P1_RECURSIVE_MID', { projectId: 'p1-b', visibility: 'shared', knowledgeMetadata: meta({ relations: [{ type: 'derived', id: leaf.id, version: 1, reason: 'Explicit shared leaf.' }] }) }, { allowedProjectIds: ['p1-c'], verifySharedMaterials: () => true });
    const head = knowledge(s, 'P1_K', { knowledgeMetadata: meta({ relations: [{ type: 'derived', id: mid.id, version: 1, reason: 'Explicit transitive basis.' }] }) }, { allowedProjectIds: allowed });
    observe(s); const input = effect(), stored = annotate(s, input, 'P1_RECURSIVE_EFFECT', { allowedProjectIds: allowed }).result.experience;
    const noOp = annotate(s, input, 'P1_RECURSIVE_NOOP', { allowedProjectIds: allowed }); assert.equal(noOp.changed, false); assert.equal(noOp.result.experience.id, stored.id);
    update(s, leaf.id, { visibility: 'project' }, { projectId: 'p1-c', expectedVersion: 1 }, { now: LATER }); const preserved = JSON.stringify(s);
    assert.equal(validate(s), s);
    for (const id of [mid.id, head.id, stored.id]) throws(() => read(s, id, { projectId: 'p1-a', allowedProjectIds: allowed }), 'EXPERIENCE_NOT_FOUND');
    const list = read(s, null, { projectId: 'p1-a', allowedProjectIds: allowed }); for (const id of [mid.id, head.id, stored.id]) assert.equal(JSON.stringify(list).includes(id), false);
    reject(s, () => annotate(s, input, 'P1_REVOKED_RETRY', { allowedProjectIds: allowed }), 'EXPERIENCE_NOT_FOUND');
    assert.equal(JSON.stringify(s), preserved); assert.equal(s.records.some(v => v.id === 'P1_REVOKED_RETRY'), false);
  });

  await test('P1 cached shared application feedback still requires trusted synchronous material review', async () => {
    const s = empty(); knowledge(s, 'P1_K', { visibility: 'shared' }, { verifySharedMaterials: () => true }); observe(s, 'P1_O', { visibility: 'shared' });
    const input = effect({ visibility: 'shared' }); let reviews = 0;
    const first = annotate(s, input, 'P1_SHARED_EFFECT', { verifySharedMaterials() { reviews++; return true; } }).result.experience;
    assert.equal(reviews, 1); const before = JSON.stringify(s);
    for (const port of [undefined, () => false, () => Promise.resolve(true)]) reject(s, () => annotate(s, input, 'P1_SHARED_NO_REVIEW', { verifySharedMaterials: port }));
    const again = annotate(s, input, 'P1_SHARED_APPROVED_RETRY', { verifySharedMaterials() { reviews++; return true; } });
    assert.equal(reviews, 2); assert.equal(again.changed, false); assert.equal(again.result.experience.id, first.id); assert.equal(JSON.stringify(s), before);
  });

  await test('P1 annotations and metadata cannot spend old context slots or redefine research conditions', async () => {
    const s = empty(), old = add(s, 'P1_OLD_VISIBLE'); knowledge(s); appendManual(s, manual(), opts('P1_NOT_CONTEXT'));
    for (const policy of ['legacy', 'D']) for (const condition of [undefined, 'facts-only', 'local-only', 'local-and-wiki']) {
      const request = q({ limit: 1 }); if (policy === 'D') request.selection = { policyVersion: WIKI_SELECTION_POLICY_VERSION, features: [], target: { hardware: ['cpu'], architecture: [], capabilities: [], software: [] }, ...(condition ? { experienceCondition: condition } : {}) };
      const out = select(s, request, { now: NOW }); assert.deepEqual(out.context.items.map(v => v.id), policy === 'D' && condition === 'facts-only' ? [] : [old.id]);
      assert.equal(out.context.items.some(v => v.kind === 'annotation' || Object.hasOwn(v, 'knowledgeMetadata')), false); assert.equal(out.selection.excluded.find(v => v.id === 'P1_K')?.reason, 'knowledge-policy-required'); assert.equal(out.selection.excluded.find(v => v.id === 'P1_NOT_CONTEXT')?.reason, 'annotation'); assert.ok(Buffer.byteLength(JSON.stringify(out.context)) <= EXPERIENCE_LIMITS.contextBytes);
    }
  });

  await test('P1 append-only atomic interruption and recovery do not duplicate an experiment', async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), 'operator-knowledge-p1-repository-'));
    try {
      const repository = createExperienceRepository({ rootDir: root }), filename = path.join(root, 'experiences.json');
      await repository.transact(s => append(s, base({ knowledgeMetadata: meta() }), opts('P1_K'))); await repository.transact(s => append(s, base({ title: 'Stored CPU observation', evidence: ev() }), opts('P1_O', { source: 'execution' })));
      const before = await fs.readFile(filename, 'utf8'), prefix = JSON.stringify(JSON.parse(before).records);
      const failing = createExperienceRepository({ rootDir: root, filesystem: { ...fs, rename: async () => { throw Object.assign(new Error('P1 interrupted before atomic replacement'), { code: 'EIO' }); } } });
      await rejectsCode(() => failing.transact(s => annotate(s, effect())), 'EXPERIENCE_STORE_WRITE_FAILED'); assert.equal(await fs.readFile(filename, 'utf8'), before); assert.deepEqual(await fs.readdir(root), ['experiences.json']);
      const restarted = createExperienceRepository({ rootDir: root }), recovered = await restarted.transact(s => annotate(s, effect())); assert.equal(recovered.created, true);
      const committed = await fs.readFile(filename, 'utf8'), parsed = JSON.parse(committed); assert.equal(JSON.stringify(parsed.records.slice(0, 2)), prefix); assert.equal(parsed.revision, 3);
      const same = await createExperienceRepository({ rootDir: root }).transact(s => annotate(s, effect(), 'UNUSED_RETRY', { now: LATER })); assert.equal(same.created, false); assert.equal(same.experience.id, recovered.experience.id); assert.equal(await fs.readFile(filename, 'utf8'), committed);
      await restarted.transact(s => update(s, recovered.experience.id, { status: 'archived' }, { projectId: 'p1-a', expectedVersion: 1 }, { now: LATER })); const archived = await fs.readFile(filename, 'utf8');
      const again = await createExperienceRepository({ rootDir: root }).transact(s => annotate(s, effect(), 'UNUSED_RECOVERY', { now: LATER })); assert.equal(again.created, false); assert.equal(again.experience.status, 'archived'); assert.equal(await fs.readFile(filename, 'utf8'), archived); assert.equal(JSON.parse(archived).records.filter(v => v.kind === 'annotation' && v.version === 1).length, 1);
    } finally { const resolved = path.resolve(root); assert.ok(resolved.startsWith(path.resolve(os.tmpdir()) + path.sep)); assert.ok(path.basename(resolved).startsWith('operator-knowledge-p1-repository-')); await fs.rm(resolved, { recursive: true, force: true }); }
  });
  console.log('Unified knowledge P1 independent CPU contract/repository additions complete.');
}
// END unified-knowledge-p1 independent contract additions.


// BEGIN independent shared-material guard additions (2026-10-20).
// Synthetic CPU contract/application fixtures; callbacks test the port, not material authorization.
{
  const c = await import('../client-runtime/experience-contract.mjs');
  const NOW = '2026-10-20T11:00:00.000Z', LATER = '2026-10-20T11:01:00.000Z';
  const clone = value => structuredClone(value), scope = { operator: 'reduce_sum', hardware: ['cpu'], dtype: ['float32'], shape: { N: 32 } };
  const input = (more = {}) => ({ projectId: 'sm-project', title: 'Legacy advice with explicit materials', content: 'Keep the same independent reference and test specification.', author: 'sm-curator', scope: clone(scope), ...more });
  const refs = ['evidence://sm/private-raw-measurement', 'artifacts/sm/source.py'];
  const observationInput = (more = {}) => input({ title: 'Bound CPU observation', content: 'Synthetic CPU observation, not operator or hardware benefit.', visibility: 'shared', evidenceRefs: [...refs], evidence: { missionId: 'sm-mission', candidateId: 'sm-candidate', runId: 'sm-run', patchDigest: digest('a'), packageDigest: digest('b'), environmentDigest: digest('c'), acceptanceDigest: digest('d'), hardware: 'cpu', executionMode: 'cpu', outcome: 'passed', operation: 'test' }, ...more });
  const opts = (id, more = {}) => ({ id, now: NOW, ...more });
  const invalid = error => error.code === 'EXPERIENCE_INVALID' && error.status === 400;
  const rejectDomain = (store, action) => { const before = JSON.stringify(store); assert.throws(action, invalid); assert.equal(JSON.stringify(store), before, 'rejected review leaves the entire store unchanged'); };
  const checkPacket = (packet, expectedRefs, expectedContent) => {
    assert.ok(Object.isFrozen(packet)); assert.ok(Object.isFrozen(packet.record)); assert.ok(Object.isFrozen(packet.materials));
    assert.equal(packet.record.content, expectedContent); assert.deepEqual(packet.record.evidenceRefs, expectedRefs);
    for (const value of expectedRefs) assert.ok(JSON.stringify(packet.materials).includes(value), `complete material packet must retain ${value}`);
    assert.throws(() => { packet.record.content = 'Mutated by reviewer'; }, TypeError);
  };
  let completed = 0, failures = 0;
  const run = async (name, action) => { try { await action(); completed++; console.log(`PASS ${name}`); } catch (error) { failures++; console.error(`FAIL ${name}`); console.error(error); } };
  const sharedRoot = await fs.mkdtemp(path.join(os.tmpdir(), 'operator-shared-material-test-'));
  let ids = 0;
  const application = (name, review) => {
    const rootDir = path.join(sharedRoot, name), repository = createExperienceRepository({ rootDir });
    const service = createExperienceService({ repository, now: () => NOW, createId: () => `SM_APP_${++ids}`, ...(review === undefined ? {} : { verifySharedMaterials: review }) });
    return { service, repository, rootDir, file: path.join(rootDir, 'experiences.json') };
  };
  const unchangedAfterReject = async (file, action) => { const before = await fs.readFile(file); await assert.rejects(action, invalid); assert.deepEqual(await fs.readFile(file), before, 'rejected application review cannot write, append a version or advance revision'); };
  try {
    await run('shared materials domain legacy refs reject missing false and asynchronous review without a write', async () => {
      const store = c.emptyExperienceStore(), value = input({ visibility: 'shared', evidenceRefs: [...refs] });
      for (const port of [undefined, () => false, () => Promise.resolve(true)]) rejectDomain(store, () => c.appendExperience(store, value, opts('SM_NO_REVIEW', { verifySharedMaterials: port })));
      let packet; const accepted = c.appendExperience(store, value, opts('SM_REVIEWED', { verifySharedMaterials(value) { packet = value; return true; } }));
      assert.equal(accepted.changed, true); assert.equal(accepted.result.created, true); assert.equal(accepted.result.experience.visibility, 'shared'); assert.equal(Object.hasOwn(accepted.result.experience, 'knowledgeMetadata'), false);
      checkPacket(packet, refs, value.content); assert.equal(c.readExperiences(store, 'SM_REVIEWED', { projectId: 'sm-project' }).experience.content, value.content);
      const noRefs = c.appendExperience(store, input({ visibility: 'shared' }), opts('SM_LEGACY_NO_REFS')); assert.equal(noRefs.result.created, true); assert.deepEqual(noRefs.result.experience.evidenceRefs, []);
    });

    await run('shared materials domain private promotion edits and reactivation recheck review while deactivation remains possible', async () => {
      const store = c.emptyExperienceStore(), privateRow = c.appendExperience(store, input({ evidenceRefs: [...refs] }), opts('SM_PRIVATE')).result.experience;
      for (const port of [undefined, () => false, () => Promise.resolve(true)]) rejectDomain(store, () => c.updateExperience(store, privateRow.id, { visibility: 'shared' }, { projectId: 'sm-project', expectedVersion: 1, verifySharedMaterials: port }, { now: LATER }));
      let packet; const shared = c.updateExperience(store, privateRow.id, { visibility: 'shared' }, { projectId: 'sm-project', expectedVersion: 1, verifySharedMaterials(value) { packet = value; return true; } }, { now: LATER }).result.experience;
      checkPacket(packet, refs, privateRow.content); assert.equal(shared.version, 2);
      rejectDomain(store, () => c.updateExperience(store, shared.id, { content: 'Unreviewed new body' }, { projectId: 'sm-project', expectedVersion: 2 }, { now: LATER }));
      const archived = c.updateExperience(store, shared.id, { status: 'archived' }, { projectId: 'sm-project', expectedVersion: 2 }, { now: LATER }).result.experience; assert.equal(archived.status, 'archived'); assert.equal(archived.version, 3);
      for (const port of [undefined, () => false, () => Promise.resolve(true)]) rejectDomain(store, () => c.updateExperience(store, shared.id, { status: 'active' }, { projectId: 'sm-project', expectedVersion: 3, verifySharedMaterials: port }, { now: LATER }));
      const active = c.updateExperience(store, shared.id, { status: 'active' }, { projectId: 'sm-project', expectedVersion: 3, verifySharedMaterials: () => true }, { now: LATER }).result.experience; assert.equal(active.status, 'active'); assert.equal(active.version, 4); assert.deepEqual(store.records[0], privateRow);
    });

    await run('shared materials domain cached execution retries review the current shared record and never reactivate it', async () => {
      const store = c.emptyExperienceStore(), value = observationInput(); let reviews = 0;
      const first = c.appendExperience(store, value, opts('SM_OBSERVATION', { source: 'execution', verifySharedMaterials() { reviews++; return true; } })).result.experience;
      for (const port of [undefined, () => false, () => Promise.resolve(true)]) rejectDomain(store, () => c.appendExperience(store, value, opts('SM_UNUSED_RETRY', { source: 'execution', verifySharedMaterials: port })));
      const before = JSON.stringify(store), cached = c.appendExperience(store, value, opts('SM_UNUSED_APPROVED', { source: 'execution', verifySharedMaterials() { reviews++; return true; } }));
      assert.equal(reviews, 2); assert.equal(cached.changed, false); assert.equal(cached.result.created, false); assert.equal(cached.result.experience.id, first.id); assert.equal(JSON.stringify(store), before);
      c.updateExperience(store, first.id, { status: 'archived' }, { projectId: 'sm-project', expectedVersion: 1 }, { now: LATER });
      rejectDomain(store, () => c.appendExperience(store, value, opts('SM_UNUSED_ARCHIVED_RETRY', { source: 'execution' })));
      const archivedBefore = JSON.stringify(store), archived = c.appendExperience(store, value, opts('SM_APPROVED_ARCHIVED_RETRY', { source: 'execution', verifySharedMaterials: () => true }));
      assert.equal(archived.result.experience.status, 'archived'); assert.equal(archived.changed, false); assert.equal(JSON.stringify(store), archivedBefore);
    });

    await run('shared materials application uses only the constructor review and rejected creates preserve file bytes', async () => {
      const value = input({ visibility: 'shared', evidenceRefs: [...refs] });
      for (const [index, port] of [undefined, () => false, () => Promise.resolve(true)].entries()) {
        const app = application(`app-reject-${index}`, port); await app.service.create(input({ title: 'Initial private record' }));
        await unchangedAfterReject(app.file, () => app.service.create(value));
        if (port === undefined) await unchangedAfterReject(app.file, () => app.service.create(value, { verifySharedMaterials: () => true }));
      }
      let packet; const app = application('app-approved', value => { packet = value; return true; });
      const accepted = await app.service.create(value); assert.equal(accepted.created, true); assert.equal(accepted.experience.visibility, 'shared'); checkPacket(packet, refs, value.content);
      assert.equal(JSON.parse(await fs.readFile(app.file, 'utf8')).revision, 1); assert.equal((await app.repository.read()).records.length, 1);
      const denied = application('app-approved'); await unchangedAfterReject(app.file, () => denied.service.update(accepted.experience.id, { content: 'Unreviewed body update' }, { projectId: 'sm-project', expectedVersion: 1 }));
      const revised = await app.service.update(accepted.experience.id, { content: 'Reviewed body update' }, { projectId: 'sm-project', expectedVersion: 1 }); assert.equal(revised.experience.version, 2); checkPacket(packet, refs, 'Reviewed body update');
    });

    await run('shared materials application private promotion and status-only reactivation fail closed without review', async () => {
      const denied = application('app-lifecycle'), first = await denied.service.create(input({ evidenceRefs: [...refs] }));
      await unchangedAfterReject(denied.file, () => denied.service.update(first.experience.id, { visibility: 'shared' }, { projectId: 'sm-project', expectedVersion: 1 }));
      const approved = application('app-lifecycle', () => true), shared = await approved.service.update(first.experience.id, { visibility: 'shared' }, { projectId: 'sm-project', expectedVersion: 1 });
      const archived = await denied.service.update(shared.experience.id, { status: 'archived' }, { projectId: 'sm-project', expectedVersion: 2 }); assert.equal(archived.experience.status, 'archived');
      for (const port of [undefined, () => false, () => Promise.resolve(true)]) { const app = application('app-lifecycle', port); await unchangedAfterReject(denied.file, () => app.service.update(shared.experience.id, { status: 'active' }, { projectId: 'sm-project', expectedVersion: 3 })); }
      const active = await approved.service.update(shared.experience.id, { status: 'active' }, { projectId: 'sm-project', expectedVersion: 3 }); assert.equal(active.experience.version, 4); assert.equal(active.experience.status, 'active');
    });

    await run('shared materials application cached execution and annotation retries retain original bytes and identities', async () => {
      let reviewCount = 0; const approved = application('app-cached', () => { reviewCount++; return true; });
      const knowledge = await approved.service.create(input({ title: 'Shared reference-free legacy method', visibility: 'shared' }));
      const measured = await approved.service.recordObservation(observationInput()); const afterObservation = await fs.readFile(approved.file);
      for (const port of [undefined, () => false, () => Promise.resolve(true)]) { const denied = application('app-cached', port); await unchangedAfterReject(approved.file, () => denied.service.recordObservation(observationInput())); }
      const sameObservation = await approved.service.recordObservation(observationInput()); assert.equal(sameObservation.created, false); assert.equal(sameObservation.experience.id, measured.experience.id); assert.deepEqual(await fs.readFile(approved.file), afterObservation);
      const annotation = input({ title: 'Bound shared usage', content: 'Application usage fixture; material review grants no performance conclusion.', visibility: 'shared', evidenceRefs: [...refs], feedback: { schemaVersion: 'operator-studio.knowledge-feedback/v1', type: 'usage', knowledge: [{ id: knowledge.experience.id, version: 1 }], stage: 'applied', reason: 'One exact existing observation and original edit identity.', bindings: { missionId: 'sm-mission', roundId: 'sm-round', candidateId: 'sm-candidate', candidateDigest: digest('a'), acceptanceDigest: digest('d'), actualDiffDigest: digest('e'), planDigest: digest('f'), testSpecDigest: digest('1'), environmentDigest: digest('c'), observation: { id: measured.experience.id, version: 1 } } } });
      const note = await approved.service.recordVerifiedAnnotation(annotation); assert.equal(note.created, true); assert.equal(note.experience.source, 'application'); const afterNote = await fs.readFile(approved.file);
      for (const port of [undefined, () => false, () => Promise.resolve(true)]) { const denied = application('app-cached', port); await unchangedAfterReject(approved.file, () => denied.service.recordVerifiedAnnotation(annotation)); }
      const repeated = await approved.service.recordVerifiedAnnotation(annotation); assert.equal(repeated.created, false); assert.equal(repeated.experience.id, note.experience.id); assert.deepEqual(await fs.readFile(approved.file), afterNote); assert.ok(reviewCount >= 4, 'both first and cached guarded writes require review');
    });

    await run('historical legacy shared refs remain canonical and readable while a published frozen context stays byte-identical', async () => {
      // Literal historical structure is intentionally not written through the new guarded append path.
      const historical = { schemaVersion: 1, revision: 1, records: [{ id: 'SM_HISTORICAL', version: 1, source: 'human', kind: 'guidance', projectId: 'sm-source', visibility: 'shared', title: 'Historical shared advice', content: 'Historical copied advice remains unchanged; this is not new sharing authorization.', scope: { tags: [], hardware: ['cpu'], dtype: ['float32'], shape: { N: 32 }, operator: 'reduce_sum' }, author: 'old-curator', confidence: 'low', status: 'active', verification: { status: 'unverified', evidenceClass: 'human-guidance', publishable: false }, evidence: null, evidenceKey: null, evidenceRefs: ['evidence://historical/private-material'], expiresAt: null, createdAt: NOW, updatedAt: NOW }] };
      const serialized = JSON.stringify(historical); assert.equal(c.validateExperienceStore(historical), historical); assert.equal(JSON.stringify(historical), serialized);
      const direct = c.readExperiences(historical, 'SM_HISTORICAL', { projectId: 'sm-consumer', allowedProjectIds: ['sm-source'] }); assert.deepEqual(direct.experience.evidenceRefs, ['evidence://historical/private-material']); assert.equal(JSON.stringify(historical), serialized);
      const app = application('historical-store'); await fs.mkdir(app.rootDir); await fs.writeFile(app.file, serialized, 'utf8');
      assert.equal(JSON.stringify(await app.repository.read()), serialized); assert.deepEqual((await app.service.read('SM_HISTORICAL', { projectId: 'sm-consumer', allowedProjectIds: ['sm-source'] })).experience, historical.records[0]); assert.equal(await fs.readFile(app.file, 'utf8'), serialized);
      // This separate context is the fixed published-e182 value from the pre-existing P1 contract fixture.
      const frozen = {"schemaVersion":1,"contextId":"EXPCTX_ee14ee72de0f0a44c8b227111126d93ce6ed8646effbaaa7dfe1f2893a2ca7e3","projectId":"p1-old-project","missionId":"p1-old-mission","roundId":"p1-old-round","asOf":"2026-10-20T01:00:00.000Z","repositoryRevision":0,"scope":{"tags":[],"hardware":["cpu"],"dtype":["float32"],"shape":{"N":32},"operator":"reduce_sum"},"scopeDigest":"sha256:deb14da7df453a747a32251034a2ca452d1f559926b88a540ff7bcf389aea121","allowedProjectIds":[],"versions":{"P1_LEGACY":1},"items":[{"id":"P1_LEGACY","version":1,"source":"human","kind":"guidance","projectId":"p1-old-project","visibility":"project","title":"Legacy method","content":"Keep independent reference and full matrix.","scope":{"tags":[],"hardware":["cpu"],"dtype":["float32"],"shape":{"N":32},"operator":"reduce_sum"},"author":"legacy-curator","confidence":"low","status":"active","verification":{"status":"unverified","evidenceClass":"human-guidance","publishable":false},"evidence":null,"evidenceKey":null,"evidenceRefs":[],"expiresAt":null,"createdAt":"2026-10-20T01:00:00.000Z","updatedAt":"2026-10-20T01:00:00.000Z","useAs":"suggestion"}]}, original = JSON.stringify(frozen), binding = { projectId: frozen.projectId, missionId: frozen.missionId, roundId: frozen.roundId };
      assert.equal(c.validateExperienceContext(frozen), frozen); c.formatExperienceContext(frozen, binding); assert.equal(JSON.stringify(frozen), original); assert.equal(await fs.readFile(app.file, 'utf8'), serialized);
    });
  } finally {
    const resolved = path.resolve(sharedRoot); assert.ok(resolved.startsWith(path.resolve(os.tmpdir()) + path.sep)); assert.ok(path.basename(resolved).startsWith('operator-shared-material-test-')); await fs.rm(resolved, { recursive: true, force: true });
  }
  if (failures) process.exitCode = 1;
  console.log(`Shared material guard additions: ${completed} passed, ${failures} failed.`);
}
// END independent shared-material guard additions.
