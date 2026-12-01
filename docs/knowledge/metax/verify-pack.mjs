import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { appendExperience, emptyExperienceStore, EXPERIENCE_LIMITS, retrieveExperienceSelection, validateExperienceStore } from '../../../client-runtime/experience-contract.mjs';
import { WIKI_SELECTION_POLICY_VERSION } from '../../../client-runtime/experience-selection.mjs';

export const defaultPack = fileURLToPath(new URL('./experience-pack.json', import.meta.url));
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const digest = value => String(value).replace(/^sha256:/, '');
const regular = async filename => { assert((await stat(filename)).isFile(), `${filename}: regular file required`); return readFile(filename); };
const readJson = async filename => JSON.parse((await regular(filename)).toString('utf8').replace(/^\uFEFF/, ''));
const inside = async (root, relative) => {
  assert(typeof relative === 'string' && relative.length && !path.isAbsolute(relative), 'Expected a relative local source path');
  const target = await realpath(path.resolve(root, relative));
  const rel = path.relative(await realpath(root), target);
  assert(rel && !rel.startsWith(`..${path.sep}`) && rel !== '..' && !path.isAbsolute(rel), 'Source path escapes supplement');
  return target;
};

export function assertGuidance(record) {
  assert.equal(record.source, 'human');
  assert.equal(record.kind, 'guidance');
  assert.equal(record.status, 'active');
  assert.equal(record.verification?.status, 'unverified');
  assert.equal(record.verification?.evidenceClass, 'human-guidance');
  assert.equal(record.verification?.publishable, false);
  assert.equal(record.evidence, null);
  assert.equal(record.evidenceKey, null);
  assert.equal(record.selectionMetadata, undefined);
}

export function selectGuidance(store, { projectId = 'metax-document-pack-check', hardware = 'c500', operator = 'gemm', now = new Date().toISOString() } = {}) {
  return retrieveExperienceSelection(store, {
    projectId, allowedProjectIds: [projectId], missionId: 'metax-pack-offline-check', roundId: 'metax-pack-offline-check:round:1',
    scope: { operator, hardware: [hardware], tags: [], dtype: [], shape: {} },
    selection: {
      policyVersion: WIKI_SELECTION_POLICY_VERSION,
      features: [{ kind: 'structure', value: operator, basis: 'Explicit operator identity for a read-only package check.' }],
      target: { hardware: [hardware], architecture: [], capabilities: [], software: [] },
    },
  }, { now });
}

export async function verifyPack(packPath = defaultPack) {
  const filename = path.resolve(packPath);
  const root = path.dirname(filename);
  const bytes = await regular(filename);
  const pack = JSON.parse(bytes.toString('utf8').replace(/^\uFEFF/, ''));
  assert.equal(pack.schema, 'operator-studio.metax-document-guidance/v1');
  assert.equal(pack.sourceManifest, 'sources/manifest.json');
  assert(Array.isArray(pack.records) && pack.records.length === 4, 'Exactly four guidance records are required');
  await Promise.all(['README.md', 'index.md'].map(async name => regular(await inside(root, name))));
  const manifestPath = await inside(root, pack.sourceManifest);
  const manifest = await readJson(manifestPath);
  assert(typeof manifest.schema === 'string' && manifest.schema.length, 'Source manifest schema is required');
  assert(Array.isArray(manifest.sources) && manifest.sources.length, 'Source manifest must contain reviewed sources');
  const sourceIds = new Set();
  let localSourcesChecked = 0;
  for (const source of manifest.sources) {
    assert(typeof source.id === 'string' && source.id.length && !sourceIds.has(source.id), 'Duplicate/missing source id');
    sourceIds.add(source.id);
    const url = new URL(source.url);
    assert(url.protocol === 'https:' && !url.username && !url.password, 'Sources must use credential-free HTTPS URLs');
    assert(Number.isFinite(Date.parse(source.retrievedAt)), `${source.id}: retrieval time required`);
    assert(/^[a-f0-9]{64}$/.test(digest(source.sha256)), `${source.id}: source SHA-256 required`);
    for (const key of ['title', 'version', 'reviewStatus']) assert(typeof source[key] === 'string' && source[key].trim(), `${source.id}: ${key} required`);
    if (source.localPath) {
      const sourceBytes = await regular(await inside(root, source.localPath));
      assert.equal(sha256(sourceBytes), digest(source.sha256), `${source.id}: local source hash mismatch`);
      localSourcesChecked++;
    }
  }
  const store = emptyExperienceStore();
  const projectId = 'metax-document-pack-check';
  const now = new Date().toISOString();
  const keys = new Set();
  const bindings = [];
  for (const entry of pack.records) {
    assert(/^[a-z0-9][a-z0-9-]{0,63}$/.test(entry.key) && !keys.has(entry.key), 'Stable unique lowercase record key required');
    keys.add(entry.key);
    const request = entry.request;
    assert(request && typeof request === 'object' && !Array.isArray(request), `${entry.key}: request object required`);
    const allowed = new Set(['title', 'content', 'scope', 'author', 'confidence', 'evidenceRefs']);
    assert(Object.keys(request).every(key => allowed.has(key)), `${entry.key}: unsupported API request field`);
    assert(request.title?.startsWith(`[MetaX:${entry.key}] `), `${entry.key}: stable title prefix required`);
    assert.equal(request.scope?.operator, 'gemm');
    assert.deepEqual(request.scope.hardware, ['c500']);
    assert.equal(Buffer.byteLength(request.content, 'utf8') <= EXPERIENCE_LIMITS.content, true, `${entry.key}: UTF-8 content exceeds conservative 8000-byte pack limit`);
    assert.equal(Buffer.byteLength(JSON.stringify(request), 'utf8') <= EXPERIENCE_LIMITS.recordBytes, true, `${entry.key}: request too large`);
    const refs = request.evidenceRefs;
    assert(Array.isArray(refs) && refs.length, `${entry.key}: source references required`);
    const matched = manifest.sources.filter(source => refs.includes(source.url) && refs.some(ref => digest(ref) === digest(source.sha256)));
    assert(matched.length, `${entry.key}: references must bind a manifest URL and its SHA-256`);
    for (const ref of refs) {
      if (/^https?:/.test(ref)) assert(manifest.sources.some(source => source.url === ref), `${entry.key}: URL not in source manifest`);
      if (/^(?:sha256:)?[a-f0-9]{64}$/.test(ref)) assert(matched.some(source => digest(source.sha256) === digest(ref)), `${entry.key}: hash lacks a referenced source URL`);
    }
    const result = appendExperience(store, { ...request, projectId }, { id: `metax-doc-${entry.key}`, now, source: 'human' });
    assertGuidance(result.result.experience);
    bindings.push({ key: entry.key, sources: matched.map(source => source.id), contentBytes: Buffer.byteLength(request.content, 'utf8') });
  }
  validateExperienceStore(store);
  const positive = selectGuidance(store, { projectId, now });
  assert.equal(positive.context.items.length, 4, 'C500 GEMM must select all four records under the real policy and byte budget');
  positive.context.items.forEach(assertGuidance);
  const negatives = [
    { hardware: 'nvidia-gpu', operator: 'gemm' },
    { hardware: 'c550', operator: 'gemm' },
    { hardware: 'c500', operator: 'softmax' },
  ].map(target => {
    const selected = selectGuidance(store, { projectId, now, ...target }).context.items.length;
    assert.equal(selected, 0, `Wrong-target guidance leak: ${JSON.stringify(target)}`);
    return { ...target, selected };
  });
  return { pack, report: {
    schema: 'operator-studio.metax-document-pack-verification/v1', verifiedAt: now, status: 'passed', packPath: filename,
    packSha256: sha256(bytes), manifestSha256: sha256(await regular(manifestPath)), records: bindings,
    positive: { hardware: 'c500', operator: 'gemm', selected: 4, renderedBytes: positive.selection.renderedBytes }, negatives,
    sourceFilesHashChecked: localSourcesChecked,
    sourceHashScope: 'Manifest linkage; only sources with localPath have their raw bytes rehashed. No network source refresh.',
    hardwareTested: false, runtimeImported: false, publishable: false,
  } };
}

async function main(argv) {
  if (!argv.length || argv.includes('--help')) { console.log('Usage: node docs/knowledge/metax/verify-pack.mjs --verify [--pack FILE]\nOffline validation only; no Runtime, network, model or GPU.'); return; }
  assert(argv.includes('--verify'), '--verify is required');
  let packPath = defaultPack;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === '--verify') continue;
    assert(argv[i] === '--pack' && argv[i + 1], `Unknown/incomplete argument: ${argv[i]}`);
    packPath = argv[++i];
  }
  console.log(JSON.stringify((await verifyPack(packPath)).report, null, 2));
}

if (process.argv[1] && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url) {
  main(process.argv.slice(2)).catch(error => { console.error(`[verify-pack] ${error.message}`); process.exitCode = 1; });
}
