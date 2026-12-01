import assert from 'node:assert/strict';
import { open } from 'node:fs/promises';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { assertGuidance, defaultPack, selectGuidance, verifyPack } from './verify-pack.mjs';

const canonical = value => JSON.stringify(value, function (_key, current) {
  return current && typeof current === 'object' && !Array.isArray(current)
    ? Object.fromEntries(Object.keys(current).sort().map(key => [key, current[key]])) : current;
});
const normalizedScope = scope => ({ tags: [], hardware: [], dtype: [], shape: {}, ...scope });
const projection = record => ({
  title: record.title, content: record.content, scope: normalizedScope(record.scope), author: record.author,
  confidence: record.confidence, evidenceRefs: record.evidenceRefs,
});
const sameRequest = (record, request) => canonical(projection(record)) === canonical(projection(request));
const object = value => { assert(value && typeof value === 'object' && !Array.isArray(value), 'Expected an API object'); return value; };

export async function importPack({ url, project, receipt: receiptPath, pack: packPath = defaultPack, fetchImpl = fetch }) {
  const base = new URL(url);
  assert(['http:', 'https:'].includes(base.protocol) && !base.username && !base.password && !base.search && !base.hash, 'Explicit credential-free HTTP(S) Runtime URL required');
  assert(base.pathname === '/', '--url must name the Runtime origin, without an API path');
  assert(/^[A-Za-z0-9][A-Za-z0-9_.:@-]*$/.test(project), 'Exact project id required');
  assert(typeof receiptPath === 'string' && receiptPath.length, 'Explicit new receipt path required');
  const verified = await verifyPack(packPath);
  const receipt = { schema: 'operator-studio.metax-document-import/v1', startedAt: new Date().toISOString(),
    runtimeUrl: base.origin, projectId: project, packSha256: verified.report.packSha256, status: 'preparing',
    verification: verified.report, items: [], finalReadback: null, missionStarted: false, hardwareTested: false, publishable: false };
  const handle = await open(path.resolve(receiptPath), 'wx', 0o600);
  const save = async () => {
    const bytes = Buffer.from(JSON.stringify(receipt, null, 2) + '\n');
    await handle.truncate(0); await handle.write(bytes, 0, bytes.length, 0); await handle.sync();
  };
  let pendingWrite = null;
  const request = async (method, pathname, body) => {
    const response = await fetchImpl(new URL(pathname, base), {
      method, redirect: 'error', signal: AbortSignal.timeout(15000),
      headers: { Accept: 'application/json', ...(body ? { 'Content-Type': 'application/json' } : {}) },
      ...(body ? { body: JSON.stringify(body) } : {}),
    });
    const text = await response.text();
    assert(Buffer.byteLength(text) <= 10 * 1024 * 1024, 'API response exceeds 10 MiB');
    let data;
    try { data = JSON.parse(text); } catch { throw new Error(`HTTP ${response.status}: non-JSON API response`); }
    object(data);
    assert(response.ok && data.isError !== true && !data.error, `HTTP ${response.status}: ${typeof data.error === 'string' ? data.error : data.error?.code || data.code || 'API request failed'}`);
    return { status: response.status, data };
  };
  const collection = `/api/projects/${encodeURIComponent(project)}/experiences`;
  const list = async () => {
    const result = await request('GET', collection);
    assert.equal(result.status, 200);
    assert(Array.isArray(result.data.experiences), 'Experience list missing');
    assert(Number.isSafeInteger(result.data.repositoryRevision), 'Experience repository revision missing');
    return result.data;
  };
  const match = (records, entry) => {
    const prefix = `[MetaX:${entry.key}] `;
    const matches = records.filter(record => record.title?.startsWith(prefix));
    assert(matches.length <= 1, `${entry.key}: duplicate stable keys; resolve manually`);
    return matches[0] ?? null;
  };
  const checked = (record, entry, expected = {}) => {
    object(record); assertGuidance(record);
    assert.equal(record.projectId, project);
    assert(typeof record.id === 'string' && record.id.length);
    assert(Number.isSafeInteger(record.version) && record.version >= 1);
    assert(sameRequest(record, entry.request), `${entry.key}: API content differs from the requested package`);
    if (expected.id) assert.equal(record.id, expected.id);
    if (expected.version) assert.equal(record.version, expected.version);
    return record;
  };
  try {
    await save();
    const projectsResult = await request('GET', '/api/projects');
    assert.equal(projectsResult.status, 200);
    assert(Array.isArray(projectsResult.data.projects), 'Project list missing');
    const projects = projectsResult.data.projects.filter(entry => entry.id === project);
    assert.equal(projects.length, 1, 'Exact project id must occur once in this Runtime');
    receipt.project = { id: project, name: projects[0].name ?? null, repository: projects[0].repository ?? null };
    let current = await list();
    receipt.initialRepositoryRevision = current.repositoryRevision;
    receipt.status = 'importing'; await save();
    for (const entry of verified.pack.records) {
      const existing = match(current.experiences, entry);
      if (existing) { assertGuidance(existing); assert.equal(existing.projectId, project); }
      const outcome = { key: entry.key, status: 'planned', id: existing?.id ?? null, version: existing?.version ?? null };
      receipt.items.push(outcome);
      if (existing && sameRequest(existing, entry.request)) {
        checked(existing, entry); outcome.status = 'unchanged'; await save(); continue;
      }
      pendingWrite = { key: entry.key, method: existing ? 'PATCH' : 'POST', id: existing?.id ?? null, expectedVersion: existing?.version ?? null };
      receipt.pendingWrite = pendingWrite; outcome.status = 'write-pending'; await save();
      const reply = existing
        ? await request('PATCH', `${collection}/${encodeURIComponent(existing.id)}`, { ...entry.request, expectedVersion: existing.version })
        : await request('POST', collection, entry.request);
      assert.equal(reply.status, existing ? 200 : 201);
      assert.equal(reply.data.created, !existing);
      const persisted = checked(reply.data.experience, entry, existing ? { id: existing.id, version: existing.version + 1 } : { version: 1 });
      Object.assign(outcome, { status: existing ? 'updated' : 'created', id: persisted.id, version: persisted.version, httpStatus: reply.status });
      pendingWrite = null; delete receipt.pendingWrite; await save();
      current = await list();
      checked(match(current.experiences, entry), entry, { id: persisted.id, version: persisted.version });
    }
    current = await list();
    for (const entry of verified.pack.records) {
      const saved = receipt.items.find(item => item.key === entry.key);
      const record = checked(match(current.experiences, entry), entry, saved);
      const reply = await request('GET', `${collection}/${encodeURIComponent(record.id)}`);
      assert.equal(reply.status, 200); checked(reply.data.experience, entry, saved);
    }
    const selection = selectGuidance({ schemaVersion: 1, revision: current.repositoryRevision, records: current.experiences }, { projectId: project });
    const importedIds = new Set(receipt.items.map(item => item.id));
    receipt.finalReadback = { repositoryRevision: current.repositoryRevision, recordsVerified: receipt.items.length,
      selectedPackIds: selection.context.items.filter(item => importedIds.has(item.id)).map(item => item.id),
      selectedOtherIds: selection.context.items.filter(item => !importedIds.has(item.id)).map(item => item.id),
      selectionKind: 'Read-only domain selection over GET response; not a started Mission or frozen round context.' };
    receipt.status = receipt.finalReadback.selectedPackIds.length === 4 ? 'completed' : 'completed-selection-limited';
    receipt.completedAt = new Date().toISOString(); await save(); return receipt;
  } catch (error) {
    receipt.status = pendingWrite ? 'write-outcome-unknown' : 'failed';
    receipt.error = { message: error.message, at: new Date().toISOString(), retryPolicy: 'No automatic retries. Reconcile using GET by the stable title key before another write.' };
    if (pendingWrite) receipt.pendingWrite = pendingWrite;
    await save(); throw error;
  } finally { await handle.close(); }
}

async function main(argv) {
  if (!argv.length || argv.includes('--help')) { console.log('Usage: node docs/knowledge/metax/import-pack.mjs --url http://127.0.0.1:PORT --project EXACT_ID --receipt NEW_FILE [--pack FILE]\nUses only the explicitly supplied Runtime origin. No Runtime/Mission/model/GPU is started.'); return; }
  const options = {};
  for (let i = 0; i < argv.length; i++) {
    const key = argv[i].replace(/^--/, '');
    assert(['url', 'project', 'receipt', 'pack'].includes(key) && argv[i].startsWith('--') && argv[i + 1] && !Object.hasOwn(options, key), `Unknown/duplicate/incomplete argument: ${argv[i]}`);
    options[key] = argv[++i];
  }
  assert(options.url && options.project && options.receipt, '--url, --project and --receipt are required');
  const receipt = await importPack(options);
  console.log(JSON.stringify({ status: receipt.status, projectId: receipt.projectId, items: receipt.items, finalReadback: receipt.finalReadback, receipt: path.resolve(options.receipt) }, null, 2));
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).catch(error => { console.error(`[import-pack] ${error.message}`); process.exitCode = 1; });
}
