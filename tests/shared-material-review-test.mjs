// Controlled host evidence fixtures. These tests authorize no real material.
import assert from 'node:assert/strict';
import * as fs from 'node:fs/promises';
import path from 'node:path';
import os from 'node:os';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { spawn } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import { canonicalJson, contentDigest } from '../client-runtime/execution-package-contract.mjs';
import { createSharedMaterialReview, sharingReviewRecordDigest } from '../client-runtime/shared-material-review.mjs';
import { createExperienceRepository } from '../client-runtime/experience-repository.mjs';
import { createExperienceService } from '../client-runtime/application/experience-service.mjs';
import { updateExperience } from '../client-runtime/experience-contract.mjs';
import { createExperienceApiService } from '../client-runtime/application/experience-api-service.mjs';
import { createExperienceRoutes } from '../client-runtime/server/experience-routes.mjs';

const NOW = '2026-10-20T09:00:00.000Z';
const NOW_MS = Date.parse(NOW), clone = value => structuredClone(value);
const scratchParent = await fs.realpath(os.tmpdir());
const scratch = await fs.mkdtemp(path.join(scratchParent, 'operator-material-review-'));
let passed = 0, fixtureSequence = 0;
const failures = [];
const check = async (name, run) => { try { await run(); passed++; console.log('PASS ' + name); } catch (error) { failures.push(name); console.error('FAIL ' + name + '\n' + error.stack); } };
const configError = error => error?.code === 'EXPERIENCE_MATERIAL_REVIEW_INVALID';
const rejected = async (f, run, code = 'EXPERIENCE_INVALID') => {
  const before = canonicalJson(await f.repository.read());
  await assert.rejects(run, error => error.code === code);
  assert.equal(canonicalJson(await f.repository.read()), before, 'failed admission must not change revision or history');
};

async function fixture() {
  const root = path.join(scratch, String(++fixtureSequence));
  const evidenceRoot = path.join(root, 'review-evidence'), workspace = path.join(root, 'mission-workspace');
  await fs.mkdir(evidenceRoot, { recursive: true }); await fs.mkdir(workspace);
  const source = Buffer.from('Public controlled fixture: compare a single width under the same specification.\n');
  const extract = Buffer.from('Machine extraction fixture; keep original source and uncertainty.\n');
  const raw = Buffer.from('Controlled public note; not a real run or performance result.\n');
  const rights = Buffer.from('Controlled test authorship and redistribution basis; not real approval.\n');
  const descriptor = async (name, bytes) => {
    const file = path.join(evidenceRoot, name); await fs.writeFile(file, bytes, { flag: 'wx' });
    return { path: file, bytes: bytes.length, sha256: contentDigest(bytes) };
  };
  const sources = [await descriptor('source.txt', source), await descriptor('extract.txt', extract), await descriptor('note.txt', raw)];
  const rightsSnapshot = await descriptor('rights.txt', rights);
  let selected, roots = [workspace, path.join(root, 'not-created', 'future-workspaces')], clock = NOW_MS;
  const repository = createExperienceRepository({ rootDir: path.join(root, 'store') });
  const service = createExperienceService({ repository, now: () => NOW, createId: () => 'REVIEW_' + fixtureSequence,
    verifySharedMaterials: input => selected?.(input) === true });
  const metadata = { schemaVersion: 'operator-studio.knowledge-metadata/v1', type: 'method',
    provenance: { sourceType: 'community-code', sources: [{ reference: 'source://controlled/public', version: 'test-v1', digest: contentDigest(source) }],
      processing: [{ method: 'machine', actor: 'controlled-fixture', reference: 'artifact://controlled/extract', digest: contentDigest(extract) }] },
    review: { status: 'reviewed', reviewer: 'fixture-maintainer', reviewedAt: NOW },
    applicability: { structures: ['row-reduction'], dtypes: ['float32'], layouts: ['contiguous'], hardware: ['cpu'], architectures: [], capabilities: [], software: [], shape: [{ dimension: 'N', equals: 32 }] },
    procedure: { action: 'Change one width.', expectedObservation: 'Compare full correctness and matching timings.', failureCondition: 'Wrong or unstable result.', validationMethod: 'Use the same full frozen specification.' }, relations: [] };
  const created = await service.create({ projectId: 'review-a', visibility: 'project', title: 'Controlled public method', content: 'Review exact text and all originals before sharing.',
    author: 'fixture-maintainer', scope: { operator: 'reduce_sum', hardware: ['cpu'], dtype: ['float32'], shape: { N: 32 }, tags: [] },
    evidenceRefs: ['artifact://controlled/note'], knowledgeMetadata: metadata });
  let captured;
  // Capture the normalized proposed version through the actual domain guard.
  const draft = clone(await repository.read());
  assert.throws(() => updateExperience(draft, created.experience.id, { visibility: 'shared' },
    { projectId: 'review-a', expectedVersion: 1, verifySharedMaterials: input => { captured = clone(input); return false; } }, { now: NOW }), error => error.code === 'EXPERIENCE_INVALID');
  assert.ok(captured); assert.equal(captured.record.version, 2); assert.equal(captured.materials.length, 3);
  const descriptors = new Map([['source://controlled/public', sources[0]], ['artifact://controlled/extract', sources[1]], ['artifact://controlled/note', sources[2]]]);
  const packet = { record: captured.record, recordDigest: sharingReviewRecordDigest(captured.record), materials: captured.materials.map(material => ({ material,
    disclosure: 'public-original', sourceSnapshot: descriptors.get(material.reference), rightsSnapshot,
    reviewBasis: 'Exact controlled fixture authored solely for this software test.' })) };
  const manifest = { schemaVersion: 'operator-studio.shared-material-review/v1', reviewer: 'independent-fixture-host',
    reviewedAt: NOW, expiresAt: new Date(NOW_MS + 86400000).toISOString(), packets: [packet] };
  const artifactPath = path.join(evidenceRoot, 'review.json');
  const save = async (value = manifest) => { const bytes = Buffer.from(JSON.stringify(value) + '\n'); await fs.writeFile(artifactPath, bytes); return contentDigest(bytes); };
  let artifactSha256 = await save();
  const options = () => ({ artifactPath, artifactSha256, evidenceRoot, readWorkspaceRoots: () => roots, now: () => clock });
  const select = (extra = {}) => { selected = createSharedMaterialReview({ ...options(), ...extra }); return selected; };
  const useManifest = async value => { artifactSha256 = await save(value); return select(); };
  const request = clone(captured);
  const api = createExperienceApiService({ loadState: async () => ({ projects: [{ id: 'review-a' }, { id: 'review-b' }] }), experiences: service,
    resolveAccess: () => ({ allowedProjectIds: ['review-a', 'review-b'] }) });
  return { root, evidenceRoot, workspace, repository, service, api, captured, request, packet, manifest, sources, rightsSnapshot, artifactPath,
    options, save, select, useManifest, setRoots: value => { roots = value; }, setClock: value => { clock = value; }, id: created.experience.id };
}

try {
  await check('configuration omission preserves disabled review; partial or unsafe selection refuses startup', async () => {
    assert.equal(createSharedMaterialReview(), undefined);
    for (const options of [{ artifactPath: '/missing' }, { artifactSha256: 'a'.repeat(64) },
      { artifactPath: 'relative', artifactSha256: 'a'.repeat(64), evidenceRoot: scratch, readWorkspaceRoots: () => [] },
      { artifactPath: path.join(scratch, 'missing'), artifactSha256: 'bad', evidenceRoot: scratch, readWorkspaceRoots: () => [] }]) {
      assert.throws(() => createSharedMaterialReview(options), configError);
    }
  });
  await check('review record identity excludes only timestamps, including exact id/version/content', async () => {
    const f = await fixture(), base = f.packet.record;
    const projected = clone(base); delete projected.createdAt; delete projected.updatedAt;
    assert.equal(sharingReviewRecordDigest(base), contentDigest(canonicalJson(projected)));
    const clocks = clone(base); clocks.createdAt = '2000-01-01T00:00:00.000Z'; clocks.updatedAt = '2099-01-01T00:00:00.000Z';
    assert.equal(sharingReviewRecordDigest(clocks), f.packet.recordDigest);
    for (const [key, value] of [['id', 'OTHER'], ['version', 3], ['content', 'different'], ['projectId', 'review-b'], ['visibility', 'project']]) {
      const changed = clone(base); changed[key] = value;
      if (key === 'visibility') assert.throws(() => sharingReviewRecordDigest(changed), configError);
      else assert.notEqual(sharingReviewRecordDigest(changed), f.packet.recordDigest);
    }
  });
  await check('exact independently selected packet and complete public snapshots permit service and HTTP sharing', async () => {
    const f = await fixture(); assert.equal(f.select()(f.request), true);
    const route = createExperienceRoutes({ experiences: f.api, readJson: async request => { let text = ''; for await (const part of request) text += part; return JSON.parse(text); },
      json: (response, status, payload) => { response.writeHead(status, { 'Content-Type': 'application/json' }); response.end(JSON.stringify(payload)); } });
    const server = createServer(async (request, response) => { try { if (!await route({ request, response, url: new URL(request.url, 'http://localhost') })) { response.writeHead(404); response.end(); } }
      catch (error) { response.writeHead(error.status || 400, { 'Content-Type': 'application/json' }); response.end(JSON.stringify({ error: { code: error.code } })); } });
    server.listen(0, '127.0.0.1'); await once(server, 'listening');
    try {
      const url = `http://127.0.0.1:${server.address().port}/api/projects/review-a/experiences/${f.id}`;
      const reply = await fetch(url, { method: 'PATCH', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ visibility: 'shared', expectedVersion: 1 }) });
      assert.equal(reply.status, 200); const row = (await reply.json()).experience;
      assert.equal(row.version, 2); assert.equal(row.visibility, 'shared'); assert.equal(row.verification.publishable, false);
      assert.equal(row.knowledgeMetadata.provenance.processing[0].method, 'machine');
      assert.equal((await f.api.get('review-b', f.id)).payload.experience.id, f.id);
      await rejected(f, () => f.api.update('review-a', f.id, { content: 'Unreviewed changed text', expectedVersion: 2 }));
      await rejected(f, () => f.api.update('review-a', f.id, { verifySharedMaterials: true, expectedVersion: 2 }));
      await rejected(f, () => f.api.update('review-b', f.id, { content: 'Foreign write', expectedVersion: 2 }), 'EXPERIENCE_NOT_FOUND');
      assert.equal((await f.api.get('review-a', f.id, { version: 1 })).payload.experience.visibility, 'project');
    } finally { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); }
  });
  await check('body flags, prior human review and Project allowlists cannot select a host reviewer', async () => {
    const f = await fixture();
    await rejected(f, () => f.api.update('review-a', f.id, { visibility: 'shared', expectedVersion: 1 }));
    for (const key of ['verified', 'effect', 'verifySharedMaterials', 'allowedProjectIds']) await rejected(f,
      () => f.api.update('review-a', f.id, { visibility: 'shared', expectedVersion: 1, [key]: true }));
  });
  await check('current artifact bytes and source/rights bytes are rechecked after selection', async () => {
    for (const role of ['artifact', 'source', 'rights']) {
      const f = await fixture(), reviewer = f.select(); assert.equal(reviewer(f.request), true);
      const file = role === 'artifact' ? f.artifactPath : role === 'source' ? f.sources[0].path : f.rightsSnapshot.path;
      const original = await fs.readFile(file); await fs.writeFile(file, Buffer.concat([original, Buffer.from('changed')]));
      assert.equal(reviewer(f.request), false, role); await rejected(f, () => f.api.update('review-a', f.id, { visibility: 'shared', expectedVersion: 1 }));
      await fs.writeFile(file, original); assert.equal(reviewer(f.request), true);
      await fs.unlink(file); assert.equal(reviewer(f.request), false);
    }
  });
  await check('record changes, incomplete or extra material closure cannot reuse an approved packet', async () => {
    const f = await fixture(), reviewer = f.select();
    for (const mutate of [v => { v.record.content += '!'; }, v => { v.record.version++; }, v => { v.record.id = 'other'; },
      v => { v.record.scope.shape.N = 64; }, v => { v.materials.pop(); }, v => { v.materials.push({ reference: 'private://extra' }); },
      v => { v.materials[0].version = 'changed'; }, v => { v.materials.push(clone(v.materials[0])); }]) {
      const request = clone(f.request); mutate(request); assert.equal(reviewer(request), false);
    }
  });
  await check('private, unknown and false snapshot digests remain denied even under fresh host selection', async () => {
    for (const mutate of [v => { v.packets[0].materials[0].disclosure = 'private'; }, v => { v.packets[0].materials[0].disclosure = 'unknown'; },
      v => { v.packets[0].materials[0].sourceSnapshot.sha256 = 'sha256:' + '0'.repeat(64); },
      v => { v.packets[0].materials[0].sourceSnapshot.bytes++; },
      v => { v.packets[0].materials[0].reviewBasis = ''; }]) {
      const f = await fixture(); assert.equal(f.select()(f.request), true, 'negative fixture starts from valid independent authority');
      const manifest = clone(f.manifest); mutate(manifest);
      try { const reviewer = await f.useManifest(manifest); assert.equal(reviewer(f.request), false); }
      catch (error) { assert.ok(configError(error), error.stack); }
    }
  });
  await check('expired, future, too-long or schema-expanded grants cannot authorize sharing', async () => {
    for (const mutate of [v => { v.expiresAt = new Date(NOW_MS - 1).toISOString(); }, v => { v.reviewedAt = new Date(NOW_MS + 60000).toISOString(); },
      v => { v.expiresAt = new Date(NOW_MS + 31 * 86400000).toISOString(); }, v => { v.schemaVersion = 'other'; },
      v => { v.extra = true; }, v => { v.packets[0].extra = true; }, v => { v.packets.push(clone(v.packets[0])); }]) {
      const f = await fixture(); assert.equal(f.select()(f.request), true, 'negative fixture starts from valid independent authority');
      const manifest = clone(f.manifest); mutate(manifest);
      try { const reviewer = await f.useManifest(manifest); assert.equal(reviewer(f.request), false); }
      catch (error) { assert.ok(configError(error), error.stack); }
    }
    const f = await fixture(), reviewer = f.select(); assert.equal(reviewer(f.request), true);
    f.setClock(NOW_MS + 2 * 86400000); assert.equal(reviewer(f.request), false);
  });
  await check('dynamic all-Mission Workspace exclusion and unknown catalogs fail closed', async () => {
    const f = await fixture(), reviewer = f.select(); assert.equal(reviewer(f.request), true);
    for (const roots of [[f.evidenceRoot], [f.root], [f.sources[0].path], ['relative'], null, [undefined], new Array(2)]) {
      f.setRoots(roots); assert.equal(reviewer(f.request), false);
    }
    for (const readWorkspaceRoots of [() => Promise.resolve([]), () => { throw new Error('unavailable'); }, () => ({})]) {
      const current = f.select({ readWorkspaceRoots }); assert.equal(current(f.request), false);
    }
  });
  await check('hardlinked material and artifact cannot bypass exact snapshots', async () => {
    for (const role of ['source', 'rights', 'artifact']) {
      const f = await fixture(), reviewer = f.select(), file = role === 'source' ? f.sources[0].path : role === 'rights' ? f.rightsSnapshot.path : f.artifactPath;
      await fs.link(file, path.join(f.root, 'hardlink'));
      assert.equal(reviewer(f.request), false, role);
    }
  });
  await check('real product composition reads full state beyond64MiB and excludes newly committed Mission Workspaces', async () => {
    const f = await fixture();
    const productRoot = path.join(f.root, 'product'), dataDir = path.join(productRoot, 'data');
    const runtimeDir = path.join(productRoot, 'runtime'), projectRoot = path.join(productRoot, 'registered-project');
    const evidenceRoot = path.join(runtimeDir, 'experiences', 'material-review-evidence');
    await fs.mkdir(projectRoot, { recursive: true }); await fs.mkdir(evidenceRoot, { recursive: true });
    const cwd = path.resolve(import.meta.dirname, '..');
    // No inherited operator configuration may select a device, alternate review
    // attachment or automatic Agent execution for this owned CPU-only server.
    const cleanEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^OPERATOR_/u.test(key)));
    const env = { ...cleanEnv, OPERATOR_DATA_DIR: dataDir, OPERATOR_RUNTIME_DIR: runtimeDir,
      OPERATOR_AUTO_TICK: '0', OPERATOR_RUNTIME_MODE: 'claude-code', OPERATOR_HARDWARE_DISABLED: '1',
      OPERATOR_TEST_BACKEND: 'local-c500', OPERATOR_LOCAL_C500_MOCK: '1', OPERATOR_LOCAL_C500_SIMULATION: '1',
      OPERATOR_LOCAL_C500_DIR: path.join(productRoot, 'tasks'), OPERATOR_RUNTIME_OWNER_PID: String(process.pid), SERVE_WEB: 'false' };
    const bounded = (promise, milliseconds, label) => new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(label + ' did not terminate within its original allowance.')), milliseconds);
      promise.then(value => { clearTimeout(timer); resolve(value); }, error => { clearTimeout(timer); reject(error); });
    });
    const start = (argv, childEnv = env) => {
      const child = spawn(process.execPath, argv, { cwd, env: childEnv, windowsHide: true, stdio: ['ignore', 'pipe', 'pipe'] });
      const owned = { child, stdout: '', stderr: '', error: null };
      child.stdout.on('data', bytes => { owned.stdout = (owned.stdout + bytes).slice(-65536); });
      child.stderr.on('data', bytes => { owned.stderr = (owned.stderr + bytes).slice(-65536); });
      child.on('error', error => { owned.error = error; });
      owned.closed = new Promise(resolve => child.once('close', (code, signal) => resolve({ code, signal })));
      return owned;
    };
    const stop = async owned => {
      if (!owned) return;
      let gracefulError;
      if (owned.child.exitCode === null && owned.child.signalCode === null) owned.child.kill('SIGTERM');
      try { await bounded(owned.closed, 5000, 'Owned product process'); }
      catch (error) { gracefulError = error; owned.child.kill('SIGKILL'); await bounded(owned.closed, 5000, 'Owned forced cleanup'); }
      if (owned.child.pid) assert.throws(() => process.kill(owned.child.pid, 0), error => error?.code === 'ESRCH', 'closed owned PID must no longer exist');
      if (gracefulError) throw gracefulError;
    };
    let preparation, product;
    try {
      // Only pre-start preparation uses the public state/Project domain ports.
      // The production server receives a legal empty product state with one
      // registered Project. No state file is rewritten after it starts.
      const prepareSource = `
        import {createProductState,createProject,saveState} from './client-runtime/state-store.mjs';
        import {statePath} from './client-runtime/state-snapshot-storage.mjs';
        import {readFile} from 'node:fs/promises';
        const state=createProductState();
        state.auditEvents=[{time:'00:00:00',title:'Controlled retained history for complete catalog reading',
          detail:'x'.repeat(64*1024*1024+4096),tone:'blue',icon:'Activity'}];
        const root=process.argv[1];
        const project=createProject(state,{name:'Controlled review product',repository:root,root});
        const {projects,missions,...retained}=state;
        await saveState({...retained,projects,missions});
        const snapshot=await readFile(statePath);
        process.stdout.write(JSON.stringify({projectId:project.id,missions:state.missions.length,snapshotBytes:snapshot.length,
          projectCatalogOffset:snapshot.indexOf(Buffer.from('"projects"')),missionCatalogOffset:snapshot.indexOf(Buffer.from('"missions"'))}));
      `;
      preparation = start(['--input-type=module', '-e', prepareSource, projectRoot]);
      const prepared = await bounded(preparation.closed, 15000, 'Legal seed preparation');
      assert.equal(preparation.error, null); assert.equal(prepared.code, 0, preparation.stderr);
      const seeded = JSON.parse(preparation.stdout); assert.equal(seeded.missions, 0);
      assert.ok(seeded.snapshotBytes > 64 * 1024 * 1024, 'owned legal snapshot must exceed the former64MiB limit');
      assert.ok(seeded.projectCatalogOffset > 64 * 1024 * 1024 && seeded.missionCatalogOffset > 64 * 1024 * 1024,
        'complete Project and Mission catalogs must follow the retained history, beyond the former read limit');
      const projectId = seeded.projectId; assert.equal(typeof projectId, 'string');

      const repository = createExperienceRepository({ rootDir: path.join(runtimeDir, 'experiences') });
      const preparedAt = new Date().toISOString();
      const service = createExperienceService({ repository, now: () => preparedAt, createId: () => f.id });
      const original = (await f.repository.read()).records[0];
      const input = Object.fromEntries(['title', 'content', 'scope', 'author', 'confidence', 'evidenceRefs', 'expiresAt', 'knowledgeMetadata'].map(key => [key, clone(original[key])]));
      await service.create({ ...input, projectId, visibility: 'project' });
      let proposed;
      const proposedStore = clone(await repository.read());
      assert.throws(() => updateExperience(proposedStore, f.id, { visibility: 'shared' },
        { projectId, expectedVersion: 1, verifySharedMaterials: request => { proposed = clone(request); return false; } }, { now: preparedAt }), error => error?.code === 'EXPERIENCE_INVALID');
      assert.equal(proposed.record.version, 2);
      const snapshots = new Map();
      for (const snapshot of [...f.sources, f.rightsSnapshot]) {
        const destination = path.join(evidenceRoot, path.basename(snapshot.path));
        await fs.copyFile(snapshot.path, destination, fs.constants.COPYFILE_EXCL);
        snapshots.set(snapshot.path, { ...snapshot, path: destination });
      }
      const packet = { record: proposed.record, recordDigest: sharingReviewRecordDigest(proposed.record), materials: f.packet.materials.map(entry => ({ ...clone(entry),
        sourceSnapshot: snapshots.get(entry.sourceSnapshot.path), rightsSnapshot: snapshots.get(entry.rightsSnapshot.path) })) };
      // Approval explicitly covers the later reactivation's exact version too;
      // its refusal below must not be attributable to a missing version packet.
      const reactivation = clone(packet); reactivation.record.version = 4;
      reactivation.recordDigest = sharingReviewRecordDigest(reactivation.record);
      const reviewTime = Date.now();
      const manifest = { ...clone(f.manifest), reviewedAt: new Date(reviewTime).toISOString(),
        expiresAt: new Date(reviewTime + 86400000).toISOString(), packets: [packet, reactivation] };
      const artifactPath = path.join(evidenceRoot, 'product-review.json'), bytes = Buffer.from(JSON.stringify(manifest) + '\n');
      await fs.writeFile(artifactPath, bytes, { flag: 'wx' });

      const socket = createServer(); socket.listen(0, '127.0.0.1'); await once(socket, 'listening');
      const port = socket.address().port; await new Promise(resolve => socket.close(resolve));
      const origin = `http://127.0.0.1:${port}`;
      const api = async (route, method = 'GET', body) => {
        const response = await fetch(origin + route, { method, signal: AbortSignal.timeout(4000),
          ...(body === undefined ? {} : { headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) }) });
        const text = await response.text(); return { status: response.status, body: text ? JSON.parse(text) : null };
      };
      product = start(['client-runtime/local-server.mjs'], { ...env, API_PORT: String(port),
        OPERATOR_SHARED_MATERIAL_REVIEW_FILE: artifactPath, OPERATOR_SHARED_MATERIAL_REVIEW_SHA256: contentDigest(bytes) });
      let healthy = false;
      const readyDeadline = Date.now() + 15000;
      while (Date.now() < readyDeadline) {
        assert.equal(product.error, null); assert.equal(product.child.exitCode, null, product.stderr);
        try { if ((await api('/api/health')).status === 200) { healthy = true; break; } } catch { /* bounded startup observation only */ }
        await sleep(100);
      }
      assert.equal(healthy, true, 'real product server must become ready: ' + product.stderr);
      const route = `/api/projects/${encodeURIComponent(projectId)}/experiences/${encodeURIComponent(f.id)}`;
      const shared = await api(route, 'PATCH', { visibility: 'shared', expectedVersion: 1 });
      assert.equal(shared.status, 200, JSON.stringify(shared.body));
      assert.equal(shared.body.experience.version, 2); assert.equal(shared.body.experience.visibility, 'shared');
      assert.equal(shared.body.experience.verification.publishable, false);
      const beforeForgery = await api(route); assert.equal(beforeForgery.status, 200);
      for (const key of ['verifySharedMaterials', 'artifactPath', 'artifactSha256']) {
        const forged = await api(route, 'PATCH', { expectedVersion: 2, [key]: key === 'verifySharedMaterials' ? true : artifactPath });
        assert.equal(forged.status, 400, JSON.stringify(forged.body)); assert.equal(forged.body.code, 'EXPERIENCE_INVALID');
        assert.deepEqual((await api(route)).body, beforeForgery.body, 'body authorization attempt must not change history or revision');
      }
      const archived = await api(route, 'PATCH', { expectedVersion: 2, status: 'archived' });
      assert.equal(archived.status, 200, JSON.stringify(archived.body)); assert.equal(archived.body.experience.version, 3);
      const beforeOverlap = await api(route); assert.equal(beforeOverlap.status, 200);

      // A real, newly committed Project reserves future Workspace roots. Its
      // subsequent paused Mission creates one such root inside host evidence.
      // Only production APIs mutate state after startup; no Agent/test starts.
      const overlappingProject = await api('/api/projects', 'POST', { name: 'Controlled overlapping Workspace', root: evidenceRoot, initializeGit: true });
      assert.equal(overlappingProject.status, 201, JSON.stringify(overlappingProject.body));
      const overlapId = overlappingProject.body.project.id;
      const paused = await api('/api/missions', 'POST', { projectId: overlapId, goal: 'Controlled Workspace exclusion; do not start execution.',
        hardware: ['CPU'], operator: 'reduce_sum', implementation: 'python', missionPaused: true, missionBudgetMs: 40000 });
      assert.equal(paused.status, 201, JSON.stringify(paused.body));
      const missionId = paused.body.state.activeMissionId;
      const mission = paused.body.state.missions.find(item => item.id === missionId);
      assert.equal(mission.projectId, overlapId); assert.equal(mission.missionPaused, true); assert.equal(mission.missionBudgetStartedAt, null);
      const liveMissions = await api('/api/missions'); assert.equal(liveMissions.status, 200);
      assert.ok(liveMissions.body.missions.some(item => item.id === missionId && item.missionPaused === true));
      const denied = await api(route, 'PATCH', { expectedVersion: 3, status: 'active' });
      assert.equal(denied.status, 400, JSON.stringify(denied.body)); assert.equal(denied.body.code, 'EXPERIENCE_INVALID');
      assert.deepEqual((await api(route)).body, beforeOverlap.body, 'new Workspace exclusion must deny an otherwise approved exact reactivation without a revision');
      const missionsAfter = await api('/api/missions'); assert.equal(missionsAfter.status, 200);
      const retained = missionsAfter.body.missions.find(item => item.id === missionId);
      assert.equal(retained.missionPaused, true); assert.equal(retained.missionBudgetStartedAt, null);
      assert.equal(retained.agent?.runId ?? null, null, 'the composition test must never start an Agent');
    } finally {
      const releases = await Promise.allSettled([stop(product), stop(preparation)]);
      for (const release of releases) if (release.status === 'rejected') throw release.reason;
    }
  });
  assert.equal(failures.length, 0, 'Failed independent cases: ' + failures.join(', '));
  console.log(`Shared material review: ${passed} independent contract checks passed; no real disclosure approval.`);
} finally {
  assert.ok(path.dirname(scratch) === scratchParent && path.basename(scratch).startsWith('operator-material-review-'));
  await fs.rm(scratch, { recursive: true, force: true });
}
